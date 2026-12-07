import { cachedFetch } from "src/utils/cacheUtils";
import type { Utxo } from "@cashonize/bch-wallet-lib";
import type { BcmrTokenMetadata, TokenList } from "src/interfaces/interfaces";
import { getAllNftTokenBalances, getFungibleTokenBalances, getTokenUtxos } from "src/utils/utils";
import { outpointOf, spendableFromUtxos, type ReservedUtxos } from "src/utils/wallet/reservedUtxos";
import { BcmrIndexerResponseSchema } from "src/utils/zodValidation";
import { parseNft, type NftParseInfo, type ParseResult } from "src/parsing/nftParsing"
import { utxoToLibauthOutput } from "src/parsing/utxoConverter"
import { invokeExtensions } from "src/parsing/extensions/index"
import { createElectrumAdapter } from "src/parsing/electrumAdapter"
import type { IdentitySnapshot } from "src/parsing/bcmr-v2.schema"
import { honeyBadgersTypeKey } from "src/parsing/honeyBadgers"
import { mapConcurrent } from "src/utils/concurrency";

const NFT_LOOKUP_CONCURRENCY = 8;

// A fungible entry says what the wallet can spend of a category and, apart from it, what its held
// back coins carry: the list shows the whole holding, the way the wallet page shows its balance
// and its held back part, and a send is measured against the spendable part alone. Of the held
// back part, what rides on an identity's UTXO is the reserve, supply never issued, which the
// portfolio leaves out of a total. A category held back entirely is listed with nothing to spend.
// An NFT is not a balance, so a held back one is still listed, and refused when a send names it.
export function tokenListFromUtxos(walletUtxos: Utxo[], reservedUtxos: ReservedUtxos = {}) {
  const tokenUtxos = getTokenUtxos(walletUtxos);
  const heldBalances = getFungibleTokenBalances(tokenUtxos);
  const spendableBalances = getFungibleTokenBalances(spendableFromUtxos(tokenUtxos, reservedUtxos));
  const reserveBalances = getFungibleTokenBalances(tokenUtxos.filter(utxo => reservedUtxos[outpointOf(utxo)] === 'auth'));
  const nftsResult = getAllNftTokenBalances(tokenUtxos);
  const arrayTokens: TokenList = [];
  for (const category of Object.keys(heldBalances)) {
    const held = heldBalances[category] ?? 0n;
    if (!held) continue; // should never happen
    const amount = spendableBalances[category] ?? 0n;
    const heldBack = held - amount;
    const inReserve = reserveBalances[category] ?? 0n;
    arrayTokens.push({
      category,
      amount,
      ...(heldBack ? { heldBack } : {}),
      ...(inReserve ? { inReserve } : {}),
    });
  }
  for (const category of Object.keys(nftsResult)) {
    // a fungible-only coin of the category is no NFT, and would show as one with an empty commitment
    const utxosNftCategory = tokenUtxos.filter((val) => val.token?.category === category && val.token.nft);
    arrayTokens.push({ category, nfts: utxosNftCategory });
  }
  return arrayTokens
}

// The indexer answers a lookup with either a token's metadata or an error field, both on an
// otherwise successful response, so every reply is schema-checked and then checked for that
// field. Returns undefined for a reply that is neither, having logged which of the two it was.
export async function parseIndexerResponse(response: Response) {
  // undefined cannot come out of a JSON body, so it marks one that did not parse: a host that
  // answers every path with its own page, a mistyped custom indexer URL say
  const jsonResponse: unknown = await response.json().catch(() => undefined);
  if (jsonResponse === undefined) {
    console.error(`BCMR indexer response is not JSON for URL ${response.url}`);
    return undefined;
  }
  const parseResult = BcmrIndexerResponseSchema.safeParse(jsonResponse);
  if (!parseResult.success) {
    console.error(`BCMR indexer response validation error for URL ${response.url}: ${parseResult.error.message}`);
    return undefined;
  }
  if ('error' in parseResult.data) {
    console.error(`Indexer error for URL ${response.url}: ${parseResult.data.error}`);
    return undefined;
  }
  return parseResult.data;
}

// The token metadata endpoints. The indexer indexes token identities only, keyed by category, so
// this is not a way to name a non-token identity: the identities page reads those from their own
// registries.
export async function fetchTokenMetadata(
  tokenList: TokenList,
  fetchNftInfo: boolean,
  tokenMetadataIndexer: string,
  bcmrRegistries: Record<string, BcmrTokenMetadata>
) {
  // no indexer on the network (testnet4): tokens show without metadata
  if (!tokenMetadataIndexer) return bcmrRegistries;
  const categoryUrls: string[] = [];
  const nftUrls: string[] = [];
  // the commitments each NFT lookup answers for, by its URL
  const commitmentsByUrl = new Map<string, string[]>();
  for (const item of tokenList) {
    if('nfts' in item && (fetchNftInfo || Object.keys(item.nfts).length == 1)) {
      const listCommitments = item.nfts.map(nftItem => nftItem.token?.nft?.commitment ?? "")
      const uniqueCommitments = new Set(listCommitments);
      for(const nftCommitment of uniqueCommitments) {
        if (bcmrRegistries[item.category]?.nfts?.[nftCommitment]) continue;
        const url = nftMetadataUrl(tokenMetadataIndexer, item.category, nftCommitment);
        const commitments = commitmentsByUrl.get(url);
        if (commitments) {
          commitments.push(nftCommitment);
          continue;
        }
        commitmentsByUrl.set(url, [nftCommitment]);
        nftUrls.push(url);
      }
    } else {
      categoryUrls.push(`${tokenMetadataIndexer}/tokens/${item.category}/`);
    }
  }
  // A failed lookup only leaves its token or NFT without metadata. A collection can hold hundreds
  // of commitments, each its own request, so those lookups are capped; the category lookups the
  // wallet's opening load waits on are not
  const lookUp = (url: string) => cachedFetch(url).catch(() => undefined);
  const [categoryResponses, nftResponses] = await Promise.all([
    Promise.all(categoryUrls.map(lookUp)),
    mapConcurrent(nftUrls, NFT_LOOKUP_CONCURRENCY, lookUp),
  ]);
  const responses = [...categoryResponses, ...nftResponses];
  const registries = bcmrRegistries;
  for(const response of responses) {
    if(response?.status == 200) {
      // Invalid metadata is skipped without a user-facing toast: metadata is cosmetic
      // enrichment fetched in the background, and the token displays with the
      // category-hex fallback either way
      const tokenInfoResult = await parseIndexerResponse(response);
      if (!tokenInfoResult) continue;
      const tokenId = tokenInfoResult.token?.category
      if(tokenInfoResult.type_metadata) {
        if(!registries[tokenId]) registries[tokenId] = tokenInfoResult;
        if(!registries[tokenId]?.nfts) registries[tokenId].nfts = {}
        for (const commitment of commitmentsByUrl.get(response.url) ?? []) {
          registries[tokenId].nfts[commitment] = tokenInfoResult.type_metadata
        }
      } else {
        if(!registries[tokenId]) registries[tokenId] = tokenInfoResult;
      }
    }
  }
  return registries;
}

// The lookup of an NFT's metadata, by its commitment, or by the type a HoneyBadgers NFT is
// listed under, as no commitment of theirs matches one (see honeyBadgers.ts)
function nftMetadataUrl(tokenMetadataIndexer: string, category: string, commitment: string) {
  const typeKey = honeyBadgersTypeKey(category, commitment) ?? commitment;
  return `${tokenMetadataIndexer}/tokens/${category}/${typeKey || "empty"}/`;
}

export async function fetchNftMetadata(
  category: string,
  commitment: string,
  tokenMetadataIndexer: string,
  bcmrRegistries: Record<string, BcmrTokenMetadata>
) {
  if (!tokenMetadataIndexer) return bcmrRegistries;
  const res = await cachedFetch(nftMetadataUrl(tokenMetadataIndexer, category, commitment));
  if (res.status !== 200) return bcmrRegistries;
  const tokenInfoResult = await parseIndexerResponse(res);
  if (!tokenInfoResult) return bcmrRegistries;
  const tokenId = tokenInfoResult.token?.category;
  const registries = bcmrRegistries;
  if (tokenInfoResult.type_metadata) {
    if (!registries[tokenId]) registries[tokenId] = tokenInfoResult;
    if (!registries[tokenId]?.nfts) registries[tokenId].nfts = {};
    registries[tokenId].nfts[commitment] = tokenInfoResult.type_metadata;
  } else {
    if (!registries[tokenId]) registries[tokenId] = tokenInfoResult;
  }
  return registries;
}

export async function parseNftCommitment(
  utxo: Utxo,
  metadata: BcmrTokenMetadata | undefined,
  provider: Parameters<typeof createElectrumAdapter>[0],
  networkPrefix: string,
): Promise<ParseResult | undefined> {
  if (!metadata?.token.nfts?.parse || metadata.nft_type !== 'parsable') return undefined;

  const parse = metadata.token.nfts.parse;
  if (!('bytecode' in parse)) return undefined;

  const parseInfo: NftParseInfo = {
    bytecode: parse.bytecode,
    types: parse.types,
    fields: metadata.token.nfts.fields,
  };

  let libauthOutput = utxoToLibauthOutput(utxo);

  // If the metadata has extensions, invoke them to modify the UTXO before parsing
  if (metadata.extensions) {
    try {
      const identitySnapshot: IdentitySnapshot = {
        name: metadata.name,
        extensions: metadata.extensions,
      };
      const electrumClient = createElectrumAdapter(provider);
      libauthOutput = await invokeExtensions(
        libauthOutput,
        identitySnapshot,
        electrumClient,
        networkPrefix,
      );
    } catch (error) {
      console.error("Extension invocation failed, parsing unmodified UTXO:", error);
    }
  }

  return parseNft(libauthOutput, parseInfo);
}
