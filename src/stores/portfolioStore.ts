// The DeFi positions the portfolio view shows: Cauldron pools, Badgers.cash locks, TapSwap listings
// and hodl contracts. None of them is a coin the wallet holds, so they are looked up from the wallet's
// keys and history, only when the portfolio view asks, reaching back to the main store for both.

import { defineStore } from "pinia"
import { ref } from 'vue'
import { HDWallet, GAP_SIZE, DEPOSIT_BRANCH, CHANGE_BRANCH } from "@cashonize/bch-wallet-lib"
import { binToHex } from "@bitauth/libauth"
import { useStore } from "./store"
import { useSettingsStore } from "./settingsStore"
import type { BcmrTokenMetadata, TokenList } from "src/interfaces/interfaces"
import {
  fetchTokenMetadata as fetchTokenMetadataFromIndexer,
  fetchNftMetadata as fetchNftMetadataFromIndexer,
} from "./storeUtils"
import { isFreshLookup } from "src/utils/cacheUtils"
import { sharedRun } from "src/utils/concurrency"
import { outpointOf } from "src/utils/wallet/reservedUtxos"
import { fetchCauldronPools, cauldronChainPublicKeyHashes, publicKeyHashFromAddress, type CauldronPool } from "src/utils/defi/cauldronPools"
import { fetchBadgerLocks, type BadgerLock } from "src/utils/defi/badgersStake"
import { listingsFromHistory, fetchActiveListings, type TapswapListing } from "src/utils/defi/tapswapListings"
import { hodlContractsFromHistory, fetchHodlContractStates, type HodlContract } from "src/utils/defi/hodlContracts"
import type { ScannedTransaction } from "src/utils/history/transactionIndex"
import { i18n } from "src/boot/i18n"
const { t } = i18n.global

export const usePortfolioStore = defineStore('portfolio', () => {
  const mainStore = useStore()
  const settingsStore = useSettingsStore()
  const tokenMetadataIndexer = () => settingsStore.tokenMetadataIndexer[mainStore.network]

  // Cauldron liquidity pools owned by the wallet, null until the portfolio view looks them up
  const cauldronPools = ref<CauldronPool[] | null>(null);
  // BCH locked in the Badgers.cash contract, null until the portfolio view looks it up
  const badgerLocks = ref<BadgerLock[] | null>(null);
  // Assets listed for sale on TapSwap, null until the portfolio view looks them up
  const tapswapListings = ref<TapswapListing[] | null>(null);
  // Metadata of the listed assets. They are not held by the wallet, so like the dapp dialogs'
  // unverified metadata this lives in its own object rather than in bcmrRegistries.
  const tapswapRegistries = ref<Record<string, BcmrTokenMetadata>>({});
  // BCH locked in hodl contracts, null until the portfolio view looks it up
  const hodlContracts = ref<HodlContract[] | null>(null);
  // Why the last TapSwap and hodl lookup failed, shown inline in the portfolio view
  const announcedAssetsError = ref<string | undefined>(undefined);

  function resetWalletState() {
    cauldronPools.value = null;
    badgerLocks.value = null;
    tapswapListings.value = null;
    tapswapRegistries.value = {};
    hodlContracts.value = null;
    announcedAssetsError.value = undefined;
  }

  // The public key hashes that could own a Cauldron pool. On the wallet's own receive and change
  // chains an address that owns a pool signed the transaction creating it, so it has history and
  // addresses without history can be skipped. The dapp chain has no such history to go by: the
  // wallet never spends from it itself, so a fixed window of its addresses is checked.
  function walletPublicKeyHashes() {
    const activeWallet = mainStore.wallet;
    if (!(activeWallet instanceof HDWallet)) {
      const publicKeyHash = publicKeyHashFromAddress(activeWallet.getDepositAddress());
      return publicKeyHash ? [publicKeyHash] : [];
    }
    const publicKeyHashes: string[] = [];
    for (const branch of [DEPOSIT_BRANCH, CHANGE_BRANCH]) {
      const rawHistory = activeWallet.rawHistory.get(branch) ?? [];
      const lastIndex = (activeWallet.indices.get(branch) ?? 0) + GAP_SIZE;
      for (let i = 0; i <= lastIndex; i++) {
        if (!rawHistory[i]?.length) continue;
        const publicKeyHash = binToHex(activeWallet.walletCache.getByIndex(i, branch).publicKeyHash);
        publicKeyHashes.push(publicKeyHash);
      }
    }
    publicKeyHashes.push(...cauldronChainPublicKeyHashes(activeWallet.xPub, GAP_SIZE));
    return publicKeyHashes;
  }

  // a revisit within a minute, for the same wallet, addresses and coins, reuses the last lookup
  const DEFI_LOOKUP_TTL_MS = 60_000;
  let cauldronPoolsLookup: { key: string, at: number } | undefined;
  let badgerLocksLookup: { key: string, at: number } | undefined;
  let announcedAssetsLookup: { key: string, at: number } | undefined;
  function defiLookupKey(ownerPkhs: string[]) {
    const coins = (mainStore.walletUtxos ?? []).map(outpointOf).sort();
    return `${mainStore.currentInitializationNumber()}:${ownerPkhs.join()}:${coins.join()}`;
  }

  // Find the Cauldron liquidity pools the wallet owns. Pools are not held as a token or an NFT,
  // they live at the pool contract address derived from the owner's public key hash, so this is
  // a UTXO lookup per wallet address. Only the portfolio view shows them, so it drives the fetch.
  async function fetchWalletCauldronPools() {
    // the portfolio view can ask before the wallet is set, the retry comes with the token list
    if (!mainStore._wallet) return;
    try {
      const ownerPkhs = walletPublicKeyHashes();
      const lookupKey = defiLookupKey(ownerPkhs);
      if (cauldronPools.value && isFreshLookup(cauldronPoolsLookup, lookupKey, DEFI_LOOKUP_TTL_MS)) return;
      const initialization = mainStore.currentInitializationNumber();
      const pools = await fetchCauldronPools(mainStore.wallet.provider, ownerPkhs, mainStore.wallet.networkPrefix);
      if (mainStore.walletSwitchedSince(initialization)) return;
      cauldronPools.value = pools;
      cauldronPoolsLookup = { key: lookupKey, at: Date.now() };

      // the token in a pool does not have to be held by the wallet, so its metadata can be missing
      const poolTokens: TokenList = [];
      for (const pool of pools) {
        const metadataAlreadyFetched = mainStore.bcmrRegistries?.[pool.tokenId] !== undefined
          || poolTokens.some(poolToken => poolToken.category === pool.tokenId);
        if (!metadataAlreadyFetched) poolTokens.push({ category: pool.tokenId, amount: pool.tokenAmount });
      }
      if (poolTokens.length) await mainStore.fetchTokenMetadata(poolTokens, false);
    } catch (error) {
      // swallowed so the portfolio still gets to fetch its prices, without which every token
      // would show up as unpriced; the empty list also lets the view render instead of waiting
      console.error("Failed to look up Cauldron pools:", error);
      cauldronPools.value ??= [];
    }
  }

  // Find the BCH the wallet has locked in the Badgers.cash contract. The wallet holds nothing
  // that represents a lock, they all sit at the contract address with the owner in their
  // commitment, so this is one lookup there. Only the portfolio view shows them, so it drives
  // the fetch. The contract is mainnet only, on chipnet there is nothing to look up.
  async function fetchWalletBadgerLocks() {
    // the portfolio view can ask before the wallet is set, the retry comes with the token list
    if (!mainStore._wallet) return;
    if (mainStore.network !== 'mainnet') {
      badgerLocks.value = [];
      return;
    }
    try {
      const ownerPkhs = walletPublicKeyHashes();
      const lookupKey = defiLookupKey(ownerPkhs);
      if (badgerLocks.value && isFreshLookup(badgerLocksLookup, lookupKey, DEFI_LOOKUP_TTL_MS)) return;
      const initialization = mainStore.currentInitializationNumber();
      const locks = await fetchBadgerLocks(mainStore.wallet.provider, ownerPkhs);
      if (mainStore.walletSwitchedSince(initialization)) return;
      badgerLocks.value = locks;
      badgerLocksLookup = { key: lookupKey, at: Date.now() };
    } catch (error) {
      // swallowed like the Cauldron lookup, so one unreachable request does not keep the
      // portfolio from rendering everything else
      console.error("Failed to look up Badgers.cash locks:", error);
      badgerLocks.value ??= [];
    }
  }

  // Find the wallet's TapSwap listings and hodl contracts. Both are held by contracts, so the
  // wallet holds nothing that represents them, and both are announced by an OP_RETURN on a
  // transaction the wallet funded, so both are read off the wallet's own transactions. Only the
  // portfolio view shows them, so it drives the fetch. Both protocols are mainnet only. Each is
  // null while its first lookup runs, and the two land independently. The view does not wait on
  // it, so a call during a run joins that run, keeping an older run from landing after a newer one.
  const announcedAssets = sharedRun(lookUpAnnouncedAssets, () => mainStore.currentInitializationNumber());
  function fetchWalletAnnouncedAssets() {
    return announcedAssets.run({ again: true });
  }
  async function lookUpAnnouncedAssets() {
    if (!mainStore._wallet) return;
    if (mainStore.network !== 'mainnet') {
      tapswapListings.value = [];
      hodlContracts.value = [];
      return;
    }
    // after a failure both are looked up anew, and show as loading again until they land
    if (announcedAssetsError.value) {
      tapswapListings.value = null;
      hodlContracts.value = null;
    }
    announcedAssetsError.value = undefined;
    const initialization = mainStore.currentInitializationNumber();

    async function lookUpListings(announcements: ScannedTransaction[], ownerPkhs: string[]) {
      const listings = await fetchActiveListings(mainStore.wallet.provider, listingsFromHistory(announcements, ownerPkhs, mainStore.wallet.networkPrefix));
      if (mainStore.walletSwitchedSince(initialization)) return;
      tapswapListings.value = listings;
      // names and icons fill in after the rows: nothing waits on them
      void fetchListingMetadata(listings);
    }
    async function lookUpHodlContracts(announcements: ScannedTransaction[], ownerPkhs: string[]) {
      const contracts = await fetchHodlContractStates(mainStore.wallet.provider, hodlContractsFromHistory(announcements, ownerPkhs));
      if (mainStore.walletSwitchedSince(initialization)) return;
      hodlContracts.value = contracts;
    }
    // NFT listings fetch their NFT-specific metadata (name, icon), which carries the collection
    // metadata with it; fungible listings fetch the category metadata. The fetches merge into
    // tapswapRegistries in place.
    async function fetchListingMetadata(listings: TapswapListing[]) {
      const fetches: Promise<unknown>[] = [];
      // several listings of one token or NFT ask once, now that the fetches no longer wait on each other
      const requested = new Set<string>();
      for (const listing of listings) {
        const key = `${listing.category}:${listing.commitment ?? 'fungible'}`;
        if (requested.has(key)) continue;
        requested.add(key);
        if (listing.commitment !== undefined) {
          if (tapswapRegistries.value[listing.category]?.nfts?.[listing.commitment]) continue;
          fetches.push(fetchNftMetadataFromIndexer(listing.category, listing.commitment, tokenMetadataIndexer(), tapswapRegistries.value));
          continue;
        }
        if (tapswapRegistries.value[listing.category]) continue;
        fetches.push(fetchTokenMetadataFromIndexer(
          [{ category: listing.category, amount: listing.tokenAmount }], false, tokenMetadataIndexer(), tapswapRegistries.value
        ));
      }
      const results = await Promise.allSettled(fetches);
      for (const result of results) {
        if (result.status === 'rejected') console.error("Failed to fetch TapSwap listing metadata:", result.reason);
      }
    }

    try {
      const ownerPkhs = walletPublicKeyHashes();
      const lookupKey = defiLookupKey(ownerPkhs);
      // after a failure both are null again, so a failed lookup is never reused
      const landed = tapswapListings.value && hodlContracts.value;
      if (landed && isFreshLookup(announcedAssetsLookup, lookupKey, DEFI_LOOKUP_TTL_MS)) return;
      const { announcements } = await mainStore.indexedTransactions();
      if (mainStore.walletSwitchedSince(initialization)) return;
      await Promise.all([
        lookUpListings(announcements, ownerPkhs),
        lookUpHodlContracts(announcements, ownerPkhs),
      ]);
      if (!mainStore.walletSwitchedSince(initialization)) announcedAssetsLookup = { key: lookupKey, at: Date.now() };
    } catch (error) {
      // shown inline in the portfolio view rather than toasted: this fetch re-runs on
      // every portfolio entry, so an unreachable server would toast on each visit
      console.error("Failed to look up TapSwap listings and hodl contracts:", error);
      // a lookup cut off by a wallet switch is no failure of the wallet now open
      if (mainStore.walletSwitchedSince(initialization)) return;
      announcedAssetsError.value = t('portfolio.announcedAssetsLoadingFailed');
      tapswapListings.value ??= [];
      hodlContracts.value ??= [];
    }
  }

  return {
    cauldronPools,
    badgerLocks,
    tapswapListings,
    tapswapRegistries,
    hodlContracts,
    announcedAssetsError,
    resetWalletState,
    fetchWalletCauldronPools,
    fetchWalletBadgerLocks,
    fetchWalletAnnouncedAssets,
  }
})
