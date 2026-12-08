import { cachedFetch, dropCachedFetch, HttpStatusError } from "src/utils/cacheUtils";
import type { Utxo } from "@cashonize/bch-wallet-lib";
import type { BcmrTokenMetadata, TokenList } from "src/interfaces/interfaces";
import { getAllNftTokenBalances, getFungibleTokenBalances, getTokenUtxos } from "src/utils/utils";
import { outpointOf, spendableFromUtxos, type ReservedUtxos } from "src/utils/wallet/reservedUtxos";
import { BcmrIndexerResponseSchema, type BcmrTokenResponse } from "src/utils/zodValidation";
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

// What a lookup said about a category's metadata; only found and none say what its decimals are
// (docs/token-metadata.md)
export type MetadataLookup = 'found' | 'none' | 'failed';

// none carries the category the indexer named in its error reply, when it named one
type IndexerReply = { metadata: BcmrTokenResponse } | { none: true, category?: string } | undefined;
type MetadataLookupReply = { lookup: MetadataLookup, reply: IndexerReply };

// A reply is the indexer's metadata or its error reply, anything else undefined, having logged what
// it was; a 404 is read by the caller.
export async function parseIndexerResponse(response: Response): Promise<IndexerReply> {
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
  if ('error' in parseResult.data) return { none: true, category: parseResult.data.category };
  return { metadata: parseResult.data };
}

async function lookUp(url: string, category: string): Promise<MetadataLookupReply> {
  let reply: IndexerReply;
  try {
    reply = await parseIndexerResponse(await cachedFetch(url));
  } catch (error) {
    if (error instanceof HttpStatusError && error.status === 404) reply = indexerErrorReply(error.body);
    else console.error(`BCMR indexer lookup failed for URL ${url}:`, error);
  }
  const lookup = lookupOf(reply, category);
  // a cached reply the wallet rejects would otherwise answer every retry for days
  if (lookup === 'failed') dropCachedFetch(url);
  return { lookup, reply };
}

// The indexer's 404 for a category it does not know carries its JSON error reply, without the
// category; a host's 404 page, a mistyped custom indexer URL say, is no answer about the token
function indexerErrorReply(body: string | undefined): IndexerReply {
  try {
    const parsed: unknown = JSON.parse(body ?? '');
    if (typeof parsed !== 'object' || parsed === null || !('error' in parsed) || typeof parsed.error !== 'string') return undefined;
    return 'category' in parsed && typeof parsed.category === 'string' ? { none: true, category: parsed.category } : { none: true };
  } catch {
    return undefined;
  }
}

// A reply is kept for the category it was asked for only, so an indexer answering with another
// token cannot set that token's metadata, nor say it has none
function lookupOf(reply: IndexerReply, category: string): MetadataLookup {
  if (!reply) return 'failed';
  if ('none' in reply) return reply.category === undefined || reply.category === category ? 'none' : 'failed';
  if (reply.metadata.token.category !== category) {
    console.error(`BCMR indexer answered a lookup for ${category} with ${reply.metadata.token.category}`);
    return 'failed';
  }
  return 'found';
}

// A category can be looked up by its own URL and by its NFTs', and the best of the answers counts
const LOOKUP_RANK: Record<MetadataLookup, number> = { failed: 0, none: 1, found: 2 };
function record(lookups: Map<string, MetadataLookup>, category: string, lookup: MetadataLookup) {
  const recorded = lookups.get(category);
  if (!recorded || LOOKUP_RANK[lookup] > LOOKUP_RANK[recorded]) lookups.set(category, lookup);
}

// Every fetch fills the store's one registries object, so a category is added only when missing and
// an NFT's answer goes into the category's nfts map, keeping fetches from undoing each other
function addMetadata(registries: Record<string, BcmrTokenMetadata>, metadata: BcmrTokenResponse, commitments: string[]) {
  const category = metadata.token.category;
  registries[category] ??= metadata;
  if (!metadata.type_metadata) return;
  const nfts = registries[category].nfts ??= {};
  for (const commitment of commitments) nfts[commitment] = metadata.type_metadata;
}

// The token metadata endpoints. The indexer indexes token identities only, keyed by category, so
// this is not a way to name a non-token identity: the identities page reads those from their own
// registries. Fills the registries and returns what each category's lookup said.
export async function fetchTokenMetadata(
  tokenList: TokenList,
  fetchNftInfo: boolean,
  tokenMetadataIndexer: string,
  bcmrRegistries: Record<string, BcmrTokenMetadata>
) {
  const lookups = new Map<string, MetadataLookup>();
  // no indexer on the network (testnet4): there is no metadata to find, amounts are base units
  if (!tokenMetadataIndexer) {
    for (const item of tokenList) lookups.set(item.category, 'none');
    return lookups;
  }
  const categoryUrls = new Map<string, string>();
  // the category and the commitments each NFT lookup answers for, by its URL
  const nftLookups = new Map<string, { category: string, commitments: string[] }>();
  for (const item of tokenList) {
    if('nfts' in item && (fetchNftInfo || Object.keys(item.nfts).length == 1)) {
      const listCommitments = item.nfts.map(nftItem => nftItem.token?.nft?.commitment ?? "")
      for(const nftCommitment of new Set(listCommitments)) {
        if (bcmrRegistries[item.category]?.nfts?.[nftCommitment]) continue;
        const url = nftMetadataUrl(tokenMetadataIndexer, item.category, nftCommitment);
        const nftLookup = nftLookups.get(url);
        if (nftLookup) nftLookup.commitments.push(nftCommitment);
        else nftLookups.set(url, { category: item.category, commitments: [nftCommitment] });
      }
    } else {
      categoryUrls.set(`${tokenMetadataIndexer}/tokens/${item.category}/`, item.category);
    }
  }
  // A collection can hold hundreds of commitments, each its own request, so those lookups are
  // capped; the category lookups the wallet's opening load waits on are not
  const [categoryReplies, nftReplies] = await Promise.all([
    Promise.all([...categoryUrls].map(async ([url, category]) => ({ category, commitments: [], ...await lookUp(url, category) }))),
    mapConcurrent([...nftLookups], NFT_LOOKUP_CONCURRENCY, async ([url, nftLookup]) => ({ ...nftLookup, ...await lookUp(url, nftLookup.category) })),
  ]);
  for (const { category, commitments, lookup, reply } of [...categoryReplies, ...nftReplies]) {
    record(lookups, category, lookup);
    if (lookup === 'found' && reply && 'metadata' in reply) addMetadata(bcmrRegistries, reply.metadata, commitments);
  }
  // a category with nothing left to look up, its NFTs already known, keeps what it had
  for (const item of tokenList) {
    if (!lookups.has(item.category) && bcmrRegistries[item.category]) lookups.set(item.category, 'found');
  }
  return lookups;
}

// The lookup of an NFT's metadata, by its commitment, or by the type a HoneyBadgers NFT is
// listed under, as no commitment of theirs matches one (see honeyBadgers.ts)
function nftMetadataUrl(tokenMetadataIndexer: string, category: string, commitment: string) {
  const typeKey = honeyBadgersTypeKey(category, commitment) ?? commitment;
  return `${tokenMetadataIndexer}/tokens/${category}/${typeKey || "empty"}/`;
}

// One NFT's metadata, for a view that shows it; a failed lookup leaves the NFT without
export async function fetchNftMetadata(
  category: string,
  commitment: string,
  tokenMetadataIndexer: string,
  bcmrRegistries: Record<string, BcmrTokenMetadata>
) {
  if (!tokenMetadataIndexer) return bcmrRegistries;
  const { lookup, reply } = await lookUp(nftMetadataUrl(tokenMetadataIndexer, category, commitment), category);
  if (lookup === 'found' && reply && 'metadata' in reply) addMetadata(bcmrRegistries, reply.metadata, [commitment]);
  return bcmrRegistries;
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
