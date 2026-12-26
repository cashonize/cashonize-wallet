// Everything the wallet knows about the identities it follows: which ones are listed, where each
// one's authhead sits now, what its published metadata serves, and the AuthKeys and guards around it.
// Split out of the main store the way the dapp-connection stores are, reaching back to it for the
// wallet, its coins and the reservations - because holding a coin back is the main store's job,
// and deciding which coin that is, is this one's.

import { defineStore } from "pinia"
import type { Utxo } from "@cashonize/bch-wallet-lib"
import { computed, ref, watch } from 'vue'
import { useStore } from "./store"
import { useSettingsStore } from "./settingsStore"
import {
  resolveIdentities,
  authheadBatchSize,
  fetchAuthchainLinks,
  findPublication,
  type AuthchainBackends,
  describeChainLinks,
  identityBehindAuthKey,
  type IdentityState,
  type IdentityStatus,
  type MetadataPublication,
  type DescribedLink,
} from "src/utils/tools/authchainIdentity"
import {
  loadIdentityList,
  addToIdentityList,
  removeFromIdentityList,
  saveIdentityList,
  clearIdentityList,
  loadIdentityMap,
  updateIdentityMap,
} from "src/utils/tools/identityLists"
import { baselineOf, chosenUpdates, updatesBetween, type IdentityBaseline, type IdentityUpdate } from "src/utils/tools/identityUpdates"
import { checkPublicationUri, fetchVerifiedRegistry, registryAuthbases, tokenMetadataOf, type PublicationUriStatus } from "src/utils/tools/registryFile"
import { contractStateIdentities, detectIdentities, type DetectedIdentity } from "src/utils/tools/identityDetection"
import { checkReservedInputs, frozenAddressInputs, type SignedInput, type SignedOutput, type SignedSourceOutput } from "src/utils/dapp/reservedInputs"
import type { ScannedTransaction } from "src/utils/history/transactionIndex"
import { outpointOf, type Outpoint } from "src/utils/wallet/reservedUtxos"
import { isAuthKey, STUDIO_KEY_COMMITMENT } from "src/utils/tools/authGuard"
import { truncateHash } from "src/utils/utils"
import { mapConcurrent } from "src/utils/concurrency"
import { i18n } from 'src/boot/i18n'
import type { AppNetwork } from 'src/utils/wallet/networks'
import type { CardAction } from 'src/components/identities/identityActions'
const { t } = i18n.global


// How an identity the wallet holds back unasked came to be its own: made with these keys, held
// through its AuthKey, its coin found here, or a watched one arrived. The dialog reads the arrival
// for its title and the AuthKey for what it says is held back.
export type FoundSource = 'made' | 'key' | 'held' | 'arrived';

export const useIdentitiesStore = defineStore('identities', () => {
  const mainStore = useStore()
  const settingsStore = useSettingsStore()

  // The identities the wallet follows, by authbase: the ones it holds and the ones it only
  // watches, tokens or not. Only the categories persist; where each authhead sits now is
  // rebuilt from Chaingraph or the electrum walk every time (see utils/tools/authchainIdentity.ts).
  const identityCategories = ref([] as string[]);
  // Categories the user took off the list, which the automatic detection must not put back
  const dismissedIdentities = ref([] as string[]);
  // Listed by the wallet itself and not yet seen: what the marker on the wallet tools entry is
  // for, and what marks the cards as found automatically on the visit that clears it
  const unseenIdentities = ref([] as string[]);
  // The listed identities held elsewhere at the last complete resolve. Kept so that a watched
  // identity whose authhead, or whose AuthKey, arrives while the app is closed is told as the arrival
  // it is; the resolve is the only writer and the only reader.
  const watchedIdentities = ref([] as string[]);
  // The AuthKeys this wallet holds, by outpoint. Not held back, as no ordinary send picks an NFT it
  // was not told to; kept for what a dapp asks for, which signs one away only when it comes back.
  const authKeyOutpoints = ref([] as Outpoint[]);
  // The wallet's own transactions that carried a metadata publication, read off the same walk, so
  // the history can tell a metadata update from the wallet's other identity operations
  const identityPublicationTxids = ref([] as string[]);
  const identities = ref(undefined as (IdentityState[] | undefined));
  // what changed per identity held elsewhere since last seen, until marked seen
  const identityUpdates = ref({} as Record<string, IdentityUpdate[]>);
  // The identity of every token this wallet holds, followed passively: not listed, not reserved,
  // never news. What it is for is noticing an authhead arriving here, which promotes the identity
  // to the list.
  const followedTokenIdentities = ref(undefined as (IdentityState[] | undefined));
  // how far the lookup of the held tokens is, while it takes more than one batch
  const followProgress = ref(undefined as ({ done: number, total: number } | undefined));
  // the open's lookup stopped at the cap, so the list is short of the held tokens until a visit's
  const followedPartial = ref(false);
  // a first open on a wallet holding hundreds of categories does a bounded amount of work
  const followedPerOpenCap = 100;
  // when each held category's lookup last answered, so a visit queued behind the open's lookup
  // asks only what that one left out
  let followedAnsweredAt = new Map<string, number>();
  // What each listed identity's published registry locations actually serve, keyed by category.
  // Kept beside the identities rather than on them: resolution reads the chain, this reads the
  // hosting, and one can be present without the other.
  const publicationChecks = ref({} as Record<string, PublicationUriStatus[]>);
  // a count, since a newly listed identity's check can run beside the page visit's
  const publicationChecksInFlight = ref(0);
  const publicationChecksRunning = computed(() => publicationChecksInFlight.value > 0);
  // One resolve at a time: a pass writes the identities list and the 'auth' reservations derived
  // from it whole, so two overlapping passes would undo each other's result. A pass asked for
  // while one runs waits its turn rather than being dropped: an add, or the resolve after the
  // page's own operation, must happen however long the follow tier's lookups take.
  let resolveQueue: Promise<unknown> = Promise.resolve();
  function withResolveLock<T>(pass: () => Promise<T>): Promise<T> {
    const run = resolveQueue.then(pass);
    resolveQueue = run.catch(() => undefined);
    return run;
  }

  // The persisted lists are per wallet per network, so every write names the pair
  const walletKey = () => [mainStore.network, mainStore.wallet.name] as const;
  // authority over the identity, directly or through its AuthKey
  const heldStatuses: IdentityStatus[] = ['held', 'heldViaKey'];
  const listCategory = (category: string) => {
    identityCategories.value = addToIdentityList('categories', ...walletKey(), category);
  };

  // Called when a wallet becomes the active one: the lists are its own, and everything derived
  // from the chain starts empty rather than carrying the last wallet's answers.
  function loadForWallet(network: AppNetwork, walletName: string) {
    identityCategories.value = loadIdentityList('categories', network, walletName);
    dismissedIdentities.value = loadIdentityList('dismissed', network, walletName);
    unseenIdentities.value = loadIdentityList('unseen', network, walletName);
    watchedIdentities.value = loadIdentityList('watched', network, walletName);
    authKeyOutpoints.value = loadIdentityList('authKeys', network, walletName);
    identityUpdates.value = loadIdentityMap<IdentityUpdate[]>('updates', network, walletName);
    identities.value = undefined;
    followedTokenIdentities.value = undefined;
    followProgress.value = undefined;
    followedPartial.value = false;
    followedAnsweredAt = new Map();
    identityPublicationTxids.value = [];
    announcement.value = undefined;
    openCheckError.value = undefined;
    publicationChecks.value = {};
    publicationsTried = [];
    publishedMetadataFetches.clear();
    publishedLookedUp = [];
    identityHistories.value = {};
    // a pass still running belongs to the last wallet and writes nothing more; it must not hold
    // this wallet's first resolve back
    resolveQueue = Promise.resolve();
  }

  // Identities these keys made, found in the walk rather than asked for. This is the one place
  // the wallet lists something the user did not: the creator whose authhead sits here as an
  // anonymous coin is exactly the one who never opens the page, and an ordinary send spends it.
  // Deliberately amends the rule that only listed identities are reserved: the walk is evidence,
  // not a guess, and the coin is an authhead.
  function listDetectedIdentities(detected: DetectedIdentity[]) {
    const heldOutputZeroUtxos = (mainStore.walletUtxos ?? []).filter(utxo => utxo.vout === 0);
    const found = detected.filter(identity => heldOutputZeroUtxos.some(utxo => utxo.txid === identity.authheadTxid));
    const listed: string[] = [];
    for (const identity of found) {
      // a chain the markers cannot name is not listed: a non-token identity is listed by the
      // user adding its authbase, on each device
      if (!identity.category) continue;
      if (dismissedIdentities.value.includes(identity.category)) continue;
      if (identityCategories.value.includes(identity.category)) continue;
      listCategory(identity.category);
      listed.push(identity.category);
    }
    // news, cleared by the next visit
    if (listed.length) unseenIdentities.value = addToIdentityList('unseen', ...walletKey(), listed);
    return listed;
  }

  // What the wallet listed without being asked, for the dialog that names each and says how it
  // came to be this wallet's. Set after the resolve, so the dialog can say what each carries;
  // announcements close together accumulate into the one dialog the wallet page opens.
  const announcement = ref<{ ids: string[]; sources: Record<string, FoundSource> } | undefined>(undefined);
  function announceFound(found: Record<string, FoundSource>) {
    const ids = Object.keys(found);
    if (!ids.length) return;
    const pending = announcement.value ?? { ids: [], sources: {} };
    announcement.value = {
      ids: [...pending.ids, ...ids.filter(id => !pending.ids.includes(id))],
      sources: { ...pending.sources, ...found },
    };
  }
  // what the dialog says, taken and cleared in one step
  function takeAnnouncement() {
    const pending = announcement.value;
    announcement.value = undefined;
    return pending;
  }
  // a Learn more elsewhere opens the page on its learn text; the page takes the request on its visit
  let learnRequested = false;
  function requestLearn() { learnRequested = true; }
  function takeLearnRequest() {
    const requested = learnRequested;
    learnRequested = false;
    return requested;
  }
  // The token list points at one identity's card rather than at the page: an AuthKey row is a
  // pointer to what the identities page already does, so it lands where the work happens.
  const cardRequested = ref<{ category: string; action?: CardAction } | undefined>(undefined);
  function requestIdentityCard(category: string, action?: CardAction) { cardRequested.value = { category, ...(action ? { action } : {}) }; }
  function takeCardRequest() {
    const requested = cardRequested.value;
    cardRequested.value = undefined;
    return requested;
  }

  // The registries of what is about to be shown, fetched so a dialog or the page can name it. A
  // fetch that fails leaves the id standing in for the name, which is honest, so it never throws.
  async function fetchMetadataFor(categories: string[]) {
    await fetchIndexedMetadata(categories);
    await fetchPublishedMetadata(categories);
  }

  async function fetchIndexedMetadata(categories: string[]) {
    const missing = categories
      .filter(category => identityCategories.value.includes(category) && !mainStore.bcmrRegistries?.[category])
      .map(category => ({ category, amount: 0n }));
    if (!missing.length) return;
    try {
      await mainStore.fetchTokenMetadata(missing, false);
    } catch (error) {
      console.error("Failed to fetch metadata for identities:", error);
    }
  }

  // The metadata of a token read from the file its identity publishes, once that hashes to what the
  // chain commits to, for when the indexer has no answer
  const publishedMetadataFetches = new Map<string, Promise<void>>();
  function readPublishedMetadata(category: string, publication: MetadataPublication): Promise<void> {
    const running = publishedMetadataFetches.get(category);
    if (running) return running;
    const registries = mainStore.bcmrRegistries;
    const fetching = (async () => {
      const verifiedRegistry = await fetchVerifiedRegistry(publication.uris, publication.hash, settingsStore.ipfsGateway);
      const metadata = verifiedRegistry === undefined ? undefined : tokenMetadataOf(verifiedRegistry, category);
      // the registries were replaced meanwhile, by a wallet or an indexer switch, or answered
      if (!metadata || registries !== mainStore.bcmrRegistries || registries[category]) return;
      registries[category] = metadata;
      mainStore.rememberTokenDecimals({ [category]: metadata.token.decimals ?? 0 });
    })().finally(() => publishedMetadataFetches.delete(category));
    publishedMetadataFetches.set(category, fetching);
    return fetching;
  }

  // The identities this wallet controls, whatever the indexer said: it can be hours of blocks behind
  // a token its creator is looking at, and then answers that there is none
  async function fetchPublishedMetadata(categories: string[]) {
    await Promise.all((identities.value ?? []).map(async ({ category, status, publication }) => {
      if (!publication || !categories.includes(category) || !heldStatuses.includes(status)) return;
      if (!mainStore.bcmrRegistries[category]) await readPublishedMetadata(category, publication);
    }));
  }

  // The other held tokens, when there is no indexer to ask or it gave no usable answer. Not when it
  // answered that it has none: most such tokens have no metadata, and each would be looked up on
  // chain at every open. Bounded, as an indexer being down leaves every token of the wallet to this.
  const publishedPerPassCap = 100;
  const publishedConcurrency = 6;
  // once per wallet load, unless the lookup itself failed
  let publishedLookedUp: string[] = [];
  async function fetchPublishedMetadataOfTokens(categories: string[]) {
    const registries = mainStore.bcmrRegistries;
    const heldCategories = new Set((mainStore.walletUtxos ?? []).map(utxo => utxo.token?.category));
    const toLookUp = [...new Set(categories)]
      .filter(category => heldCategories.has(category) && !registries[category] && !publishedLookedUp.includes(category))
      .slice(0, publishedPerPassCap);
    if (!toLookUp.length) return;
    publishedLookedUp.push(...toLookUp);
    // the electrum walk only where no Chaingraph instance is configured, as for the followed tokens
    const resolved = await resolveIdentities(toLookUp, authchainBackends(!mainStore.chaingraph), [], undefined, false);
    if (registries !== mainStore.bcmrRegistries) return;
    const unresolved = resolved.filter(identity => identity.status === 'unresolved').map(identity => identity.category);
    publishedLookedUp = publishedLookedUp.filter(category => !unresolved.includes(category));
    await mapConcurrent(resolved, publishedConcurrency, async ({ category, publication }) => {
      if (publication && registries === mainStore.bcmrRegistries) await readPublishedMetadata(category, publication);
    });
  }

  // A publication whose identity output carries no token, an identity received by transfer say,
  // is named by the registry it commits to. The file is trusted for nothing: the hash proves its
  // bytes and the forward resolve proves the match. Only this wallet's own publications are
  // fetched, so the host reached is one the user published to.
  const namedPerRegistryCap = 20;
  // once per wallet load, so a file no location serves is not asked for at every open
  let publicationsTried: string[] = [];
  async function nameFromPublications(detected: DetectedIdentity[]): Promise<DetectedIdentity[]> {
    const heldOutputZeroTxids = (mainStore.walletUtxos ?? []).filter(utxo => utxo.vout === 0).map(utxo => utxo.txid);
    // nothing to match against, so nothing to fetch
    if (!heldOutputZeroTxids.length) return [];
    const listed = identities.value ?? [];
    const unnamed = detected.filter(identity =>
      !identity.category && identity.publicationOutputs?.length && !publicationsTried.includes(identity.authheadTxid)
      && !listed.some(known => known.authheadTxid === identity.authheadTxid || known.recentLinks?.includes(identity.authheadTxid))
    );
    const named: DetectedIdentity[] = [];
    for (const identity of unnamed) {
      publicationsTried.push(identity.authheadTxid);
      const publication = findPublication(identity.publicationOutputs ?? []);
      if (!publication) continue;
      const verifiedRegistry = await fetchVerifiedRegistry(publication.uris, publication.hash, settingsStore.ipfsGateway);
      if (verifiedRegistry === undefined) continue;
      const authbases = registryAuthbases(verifiedRegistry)
        .filter(authbase => !identityCategories.value.includes(authbase) && !dismissedIdentities.value.includes(authbase))
        .slice(0, namedPerRegistryCap);
      if (!authbases.length) continue;
      // Chaingraph alone, like the followed tokens: chains nobody asked for are not walked at open
      const resolved = await resolveIdentities(authbases, authchainBackends(false), mainStore.walletUtxos ?? [], extraKeyCategories, false);
      // any held coin, not the publication's own output: the identity may have moved since. A file
      // naming several identities held here names one of them, see the docs' future items
      const match = resolved.find(candidate => candidate.authheadTxid !== undefined && heldOutputZeroTxids.includes(candidate.authheadTxid));
      if (match?.authheadTxid) named.push({ authheadTxid: match.authheadTxid, category: match.category, marker: 'publication' });
    }
    return named;
  }

  // What v0.14.1's detection held back that the walk now stops short of, a prediction market's
  // payouts in the main, released the way Remove releases them. Once per wallet per network, after
  // a resolve that answered for every identity, so an identity the user adds back by hand stays.
  // It reads the full history straight from the library, as it needs what the wallet received,
  // so only while it is owed and without touching the history view.
  async function releaseContractStateIdentities() {
    const cleanup = 'contractState';
    if (loadIdentityList('cleanups', ...walletKey()).includes(cleanup)) return;
    // undefined until a resolve has run, which says nothing about what is listed
    const listed = identities.value;
    if (!listed || listed.some(identity => identity.status === 'unresolved')) return;
    const initializationAtStart = mainStore.currentInitializationNumber();
    const held = listed.flatMap(identity =>
      identity.authUtxo && identity.authheadTxid ? [{ category: identity.category, authheadTxid: identity.authheadTxid }] : []
    );
    const history = held.length ? await mainStore.wallet.getHistory({ count: -1 }) : [];
    if (mainStore.walletSwitchedSince(initializationAtStart)) return;
    if (identities.value?.some(identity => identity.status === 'unresolved')) return;
    for (const category of contractStateIdentities(history, held)) {
      if (mainStore.walletSwitchedSince(initializationAtStart)) return;
      unseenIdentities.value = removeFromIdentityList('unseen', ...walletKey(), category);
      await removeIdentity(category);
    }
    if (mainStore.walletSwitchedSince(initializationAtStart)) return;
    addToIdentityList('cleanups', ...walletKey(), cleanup);
  }

  // Protection first, so it never waits on naming; the announcement last, so it has names to say
  async function detectWalletIdentities(transactions: ScannedTransaction[], historyTxids?: ReadonlySet<string>) {
    const initializationAtStart = mainStore.currentInitializationNumber();
    const detected = detectIdentities(transactions, historyTxids);
    if (mainStore.walletSwitchedSince(initializationAtStart)) return;
    identityPublicationTxids.value = detected.publicationTxids;
    const unseenBefore = unseenIdentities.value;
    if (listDetectedIdentities(detected.identities).length) await refreshIdentities();
    // the chains the markers could not name, named from their files after the rest is held back
    const named = await nameFromPublications(detected.identities);
    if (mainStore.walletSwitchedSince(initializationAtStart)) return;
    if (listDetectedIdentities(named).length) await refreshIdentities();
    // what this pass added to the unseen list
    const categoriesToAnnounce = unseenIdentities.value.filter(id => !unseenBefore.includes(id));
    if (!categoriesToAnnounce.length) return;
    await fetchMetadataFor(categoriesToAnnounce);
    if (mainStore.walletSwitchedSince(initializationAtStart)) return;
    const foundIdentitiesMap = Object.fromEntries(categoriesToAnnounce.map(id => [id, 'made' as const]));
    announceFound(foundIdentitiesMap);
  }

  // Where the chains are looked up, as the wallet is configured now. The electrum walk stands in
  // for Chaingraph where an answer is owed, and for the followed tokens only on a network with no
  // instance configured: those are many and nobody asked for them, so an instance that is down
  // is reported as an outage rather than walked around at every open until it is back.
  function authchainBackends(withElectrum = true): AuthchainBackends {
    return {
      chaingraphUrl: mainStore.chaingraph,
      ...(withElectrum ? { provider: mainStore.wallet.provider } : {}),
      prefix: mainStore.wallet.networkPrefix,
    };
  }

  // An identity's own history, which is the chain itself: what each link did, and the reserve
  // read down the list, which is the issuance schedule. One query, and only when a card asks for
  // it: this is the one identity query that grows with a chain's length. Keyed by the authhead
  // the chain was fetched at, so once the authhead moves the entry is simply not the one asked for.
  const identityHistories = ref({} as Record<string, DescribedLink[]>);

  async function fetchIdentityHistory(identity: IdentityState) {
    const authhead = identity.authheadTxid;
    if (!authhead || identityHistories.value[authhead]) return;
    const links = await fetchAuthchainLinks(identity.category, authchainBackends());
    identityHistories.value = {
      ...identityHistories.value,
      [authhead]: describeChainLinks(links),
    };
  }

  // The page has been opened, so what it found on its own is no longer news
  function markIdentitiesSeen() {
    const unseen = unseenIdentities.value;
    clearIdentityList('unseen', ...walletKey());
    unseenIdentities.value = [];
    return unseen;
  }

  // Which AuthKey opens an identity's covenant, beyond its own category: an identity that adopted a
  // guard after its genesis names its AuthKey in the registry, and the indexer's copy carries that
  function extraKeyCategories(category: string): string[] {
    const authNft = mainStore.bcmrRegistries?.[category]?.extensions?.authNft;
    if (typeof authNft !== 'string' || !/^[0-9a-f]{64}$/i.test(authNft)) return [];
    return [authNft.toLowerCase()];
  }

  // Earlier versions listed an AuthKey's own category, which names nothing and publishes nothing.
  // The listing is corrected to the identity that AuthKey guards, quietly: what is on the list does
  // not change, only which of the two categories names it.
  async function relistAuthKeysAsIdentities(resolved: IdentityState[]): Promise<IdentityState[]> {
    const swaps = resolved.flatMap(identity => {
      const guarded = identityBehindAuthKey(identity);
      return guarded ? [{ key: identity.category, guarded }] : [];
    });
    if (!swaps.length) return resolved;
    const toResolve: string[] = [];
    for (const swap of swaps) {
      identityCategories.value = removeFromIdentityList('categories', ...walletKey(), swap.key);
      unseenIdentities.value = removeFromIdentityList('unseen', ...walletKey(), swap.key);
      if (dismissedIdentities.value.includes(swap.guarded)) continue;
      if (!identityCategories.value.includes(swap.guarded)) listCategory(swap.guarded);
      if (!toResolve.includes(swap.guarded)) toResolve.push(swap.guarded);
    }
    const corrected = toResolve.length
      ? await resolveIdentities(toResolve, authchainBackends(), mainStore.walletUtxos ?? [], extraKeyCategories)
      : [];
    const replaced = swaps.map(swap => swap.key);
    return [...resolved.filter(identity => !replaced.includes(identity.category)), ...corrected];
  }

  // The followed tokens' identities count while following is on, from when it was last turned on
  function noticesSince(followed: boolean) {
    if (!followed) return settingsStore.identityNotificationsSince;
    return Math.max(settingsStore.identityNotificationsSince, settingsStore.identityNotificationsFollowedSince);
  }

  // A first sighting, or one recorded before the notices were last turned on, is only recorded.
  // The caller has checked the wallet did not switch.
  function trackIdentityUpdates(resolvedStates: IdentityState[], followed: boolean) {
    if (!settingsStore.identityNotificationTypes.length) return;
    if (followed && !settingsStore.followTokenIdentities) return;
    const since = noticesSince(followed);
    const now = Date.now();
    const stored = loadIdentityMap<IdentityBaseline>('baselines', ...walletKey());
    const baselines: Record<string, IdentityBaseline | undefined> = {};
    const found: Record<string, IdentityUpdate[]> = {};
    for (const identity of resolvedStates) {
      // removed while the pass ran
      if (!followed && !identityCategories.value.includes(identity.category)) continue;
      const current = baselineOf(identity, now, mainStore.bcmrRegistries?.[identity.category]?.token?.decimals);
      // one held here changes by this wallet's hand: once it is elsewhere again, it starts over
      // rather than reporting this wallet's own operations as news
      if (!current) {
        if (heldStatuses.includes(identity.status) && stored[identity.category]) baselines[identity.category] = undefined;
        continue;
      }
      baselines[identity.category] = current;
      const before = stored[identity.category];
      if (!before || before.seenAt < since) continue;
      const updates = chosenUpdates(updatesBetween(before, current, identity, now), settingsStore.identityNotificationTypes);
      if (updates.length) found[identity.category] = [...(identityUpdates.value[identity.category] ?? []), ...updates];
    }
    if (Object.keys(baselines).length) updateIdentityMap('baselines', ...walletKey(), baselines);
    if (Object.keys(found).length) identityUpdates.value = updateIdentityMap('updates', ...walletKey(), found);
  }

  // Only what the current settings ask for: the kinds chosen, found since the notices were turned on
  const unseenUpdates = computed(() => {
    if (!settingsStore.identityNotificationTypes.length) return {};
    const shown = (identities.value ?? []).filter(isWatched).map(identity => ({ identity, followed: false }));
    if (settingsStore.followTokenIdentities) {
      shown.push(...(followedTokenIdentities.value ?? []).map(identity => ({ identity, followed: true })));
    }
    const unseen: Record<string, IdentityUpdate[]> = {};
    for (const { identity, followed } of shown) {
      const since = noticesSince(followed);
      const found = (identityUpdates.value[identity.category] ?? []).filter(update => update.detectedAt >= since);
      const updates = chosenUpdates(found, settingsStore.identityNotificationTypes);
      if (updates.length) unseen[identity.category] = updates;
    }
    return unseen;
  });
  const unseenUpdateCount = computed(() => Object.values(unseenUpdates.value).reduce((total, updates) => total + updates.length, 0));

  // Held elsewhere, or burned; one that did not resolve this time stays where the last complete
  // resolve put it, so an outage does not move the watched ones among the owned
  function isWatched(identity: IdentityState) {
    if (identity.status === 'unresolved') return watchedIdentities.value.includes(identity.category);
    return identity.status === 'notHeld' || identity.status === 'burned';
  }

  function markUpdatesSeen(category: string) {
    identityUpdates.value = updateIdentityMap<IdentityUpdate[]>('updates', ...walletKey(), { [category]: undefined });
  }

  function recordIdentityStates() {
    trackIdentityUpdates(identities.value ?? [], false);
    trackIdentityUpdates(followedTokenIdentities.value ?? [], true);
  }

  function atOwnAddress(identity: IdentityState) {
    return !!identity.identityOutput && mainStore.ownsLockingBytecode(identity.identityOutput.lockingBytecode);
  }

  // Re-resolved rather than restored: an authhead moves to a new outpoint whenever the metadata is
  // updated elsewhere. One owner for both the list and the 'auth' reservations rewritten from it.
  // Returns the identities that were watched at the last complete resolve and are now held here,
  // for the caller to announce; the coin usually arrives while the app is closed. An incomplete
  // resolve says nothing about where anything is, so it leaves that record alone.
  async function resolveListedIdentities(): Promise<string[]> {
    const newlyHeldIdentities: string[] = [];
    const currentUtxos = mainStore.walletUtxos;
    if (!currentUtxos) return newlyHeldIdentities;
    if (!identityCategories.value.length) {
      identities.value = [];
      // a complete resolve of nothing: nothing is watched, and the sync still runs, clearing an
      // 'auth' reservation left behind by an identity no longer listed
      watchedIdentities.value = saveIdentityList('watched', ...walletKey(), []);
      recordAuthKeys([]);
      await syncAuthReservations([]);
      return newlyHeldIdentities;
    }
    const initializationAtStart = mainStore.currentInitializationNumber();
    let resolved = await resolveIdentities(
      identityCategories.value, authchainBackends(), currentUtxos, extraKeyCategories
    );
    if (mainStore.walletSwitchedSince(initializationAtStart)) return newlyHeldIdentities;
    resolved = await relistAuthKeysAsIdentities(resolved);
    if (mainStore.walletSwitchedSince(initializationAtStart)) return newlyHeldIdentities;
    trackIdentityUpdates(resolved, false);
    if (!resolved.some(identity => identity.status === 'unresolved')) {
      for (const identity of resolved) {
        if (heldStatuses.includes(identity.status) && watchedIdentities.value.includes(identity.category)) newlyHeldIdentities.push(identity.category);
      }
      // Chaingraph or the wallet's own coins can be behind right after an operation made here, which
      // reads as held elsewhere while the output sits at this wallet's address: such an identity
      // stays as it was, or its next resolve would tell it as an arrival
      const watched = resolved
        .filter(identity => identity.status === 'notHeld')
        .filter(identity => !atOwnAddress(identity) || watchedIdentities.value.includes(identity.category))
        .map(identity => identity.category);
      watchedIdentities.value = saveIdentityList('watched', ...walletKey(), watched);
    }
    // the checks answer for one publication, by position in its locations: once the publication
    // changed, they would land on the new locations, so they go until the next check runs
    const checks = { ...publicationChecks.value };
    for (const identity of resolved) {
      const previous = identities.value?.find(listed => listed.category === identity.category);
      if (previous?.publication?.hash !== identity.publication?.hash) delete checks[identity.category];
    }
    publicationChecks.value = checks;
    // an identity added while this pass ran keeps the state it was added with until the next pass
    const resolvedCategories = resolved.map(identity => identity.category);
    const addedMeanwhile = (identities.value ?? []).filter(
      listed => identityCategories.value.includes(listed.category) && !resolvedCategories.includes(listed.category)
    );
    identities.value = [...resolved, ...addedMeanwhile];
    recordAuthKeys(identities.value);
    await syncAuthReservations(resolved);
    return newlyHeldIdentities;
  }

  // A watched identity found held is announced here, so every path that resolves tells the user
  // the same way; a caller inside a locked pass calls resolveListedIdentities itself
  async function refreshIdentities() {
    const newlyHeldIdentities = await withResolveLock(resolveListedIdentities);
    // every listed identity, not only the newly held: a watched identity's token is not in the
    // wallet, so nothing else fetches the name its card is known by
    await fetchIndexedMetadata(identityCategories.value);
    // a spend waits for this refresh, so only an announcement waits for a publisher's host
    const published = fetchPublishedMetadata(identityCategories.value);
    if (!newlyHeldIdentities.length) return;
    await published;
    const foundIdentitiesMap = Object.fromEntries(newlyHeldIdentities.map(id => [id, 'arrived' as const]));
    announceFound(foundIdentitiesMap);
  }

  // A resolve adds keys and never forgets one the wallet still holds, as with the reservations: an
  // answer from behind the chain names no key, and the dApp check would stop knowing it. Only
  // removing the identity does.
  function recordAuthKeys(listed: IdentityState[]) {
    const outpoints = listed.flatMap(identity => identity.authKeyUtxo ? [outpointOf(identity.authKeyUtxo)] : []);
    if (listed.length) {
      const heldOutpoints = (mainStore.walletUtxos ?? []).map(outpointOf);
      outpoints.push(...authKeyOutpoints.value.filter(outpoint => heldOutpoints.includes(outpoint)));
    }
    authKeyOutpoints.value = saveIdentityList('authKeys', ...walletKey(), [...new Set(outpoints)]);
  }

  // Holds back every authhead this wallet has. A resolve adds protection and never releases a
  // coin the wallet still holds: a held authhead stays the authhead until spent, and Chaingraph
  // can be behind the wallet's own transaction. Nothing is released while an identity is
  // unresolved either. Every write checks for a wallet switch first.
  async function syncAuthReservations(resolved: IdentityState[]) {
    const initializationAtStart = mainStore.currentInitializationNumber();
    const authOutpoints = resolved.flatMap(identity => identity.authUtxo ? [outpointOf(identity.authUtxo)] : []);
    // A reservation already made for another reason is left alone: the coin is held back either
    // way, and rewriting the reason would take it away from whatever made it. A frozen address is
    // no such reason, its hold ends when it is unfrozen, so only the stored reservations count.
    const toReserve = authOutpoints.filter(outpoint => !mainStore.storedReservations[outpoint]);
    if (mainStore.walletSwitchedSince(initializationAtStart)) return;
    if (toReserve.length) await mainStore.reserveOutpoints(toReserve, 'auth');
    // earlier versions held the AuthKeys back too
    const heldBackKeys = authKeyOutpoints.value.filter(
      outpoint => mainStore.storedReservations[outpoint] === 'auth' && !authOutpoints.includes(outpoint)
    );
    for (const outpoint of heldBackKeys) {
      if (mainStore.walletSwitchedSince(initializationAtStart)) return;
      await mainStore.dropReservation(outpoint);
    }
    if (resolved.some(identity => identity.status === 'unresolved')) return;
    // Never dropped: the coins above, the coins the wallet holds, and every resolved identity's
    // output, whether the wallet's coins show it yet or not: its own view can trail the
    // transaction it just made
    const kept = [
      ...authOutpoints,
      ...(mainStore.walletUtxos ?? []).map(outpointOf),
      ...resolved.flatMap(identity => identity.authheadTxid ? [`${identity.authheadTxid}:0`] : []),
    ];
    for (const [outpoint, reason] of Object.entries(mainStore.storedReservations)) {
      if (reason !== 'auth') continue;
      if (kept.includes(outpoint)) continue;
      if (mainStore.walletSwitchedSince(initializationAtStart)) return;
      await mainStore.dropReservation(outpoint);
    }
  }

  // Every category failing the same way is the server being down, not a hundred separate
  // answers; the one reason is what the caller should show
  function outageReason(resolved: IdentityState[]) {
    if (!resolved.length || !resolved.every(identity => identity.status === 'unresolved')) return undefined;
    return resolved[0]?.unresolvedReason;
  }

  // The identities the resolved AuthKeys guard, resolved in their turn; the covenant is recognised
  // from the AuthKey this wallet holds. A chain that names itself is kept as it resolved.
  async function resolveBehindAuthKeys(resolvedTokenIdentities: IdentityState[], withElectrum: boolean): Promise<IdentityState[]> {
    const keptIdentities: IdentityState[] = [];
    const guardedCategories: string[] = [];
    for (const identity of resolvedTokenIdentities) {
      const guarded = identityBehindAuthKey(identity);
      if (!guarded) {
        keptIdentities.push(identity);
        continue;
      }
      if (dismissedIdentities.value.includes(guarded) || identityCategories.value.includes(guarded)) continue;
      if (!guardedCategories.includes(guarded)) guardedCategories.push(guarded);
    }
    // a batch carrying both an AuthKey and its identity's own token resolved that identity already
    const missing = guardedCategories.filter(category => !keptIdentities.some(identity => identity.category === category));
    if (!missing.length) return keptIdentities;
    const resolvedGuardedIdentities = await resolveIdentities(
      missing, authchainBackends(withElectrum), mainStore.walletUtxos ?? [], extraKeyCategories, false
    );
    return [...keptIdentities, ...resolvedGuardedIdentities];
  }

  // The identities of the tokens this wallet holds, followed. Resolving only what was never looked
  // up would leave the group half filled until the page's visit, since the states are not persisted.
  // Nothing is listed or reserved here except an identity whose authhead, or whose AuthKey, turns
  // out to be in this wallet, which is listed and announced.
  // A visit passes when it started, and what has answered since is not asked again.
  async function followTokenIdentities(scope: 'open' | 'all' | 'keys', answeredSince?: number) {
    const initializationAtStart = mainStore.currentInitializationNumber();
    const found = await withResolveLock(async (): Promise<Record<string, FoundSource> | undefined> => {
      const currentUtxos = mainStore.walletUtxos;
      if (!currentUtxos || mainStore.walletSwitchedSince(initializationAtStart)) return;
      // a category holding fungibles and NFTs has an entry for each in the token list
      const tokenCategories = [...new Set((mainStore.tokenList ?? []).map(token => token.category))];
      const heldTokenCategories = tokenCategories
        .filter(category => !identityCategories.value.includes(category) && !dismissedIdentities.value.includes(category));
      // Which of them to ask: every held category on a visit, up to the cap at open, and with
      // following off only the categories a held NFT of a Studio AuthKey's shape belongs to, so an
      // AuthKey handed to this wallet is recognised whatever the setting says: with
      // following on, the keys go first, ahead of the cap.
      const keyCategories = heldTokenCategories.filter(category => currentUtxos.some(utxo => isAuthKey(utxo, category, STUDIO_KEY_COMMITMENT)));
      let categoriesToResolve = [...keyCategories, ...heldTokenCategories.filter(category => !keyCategories.includes(category))];
      // the count runs against every held category, so the open's lookup and the visit's after it
      // read as one: the visit's starts where the open's ended
      let alreadyAnswered = 0;
      let total = heldTokenCategories.length;
      // with the update notices on, every held token is checked at open: they were asked for, and a
      // notice that waits for a page visit past the cap is one the user does not get
      const capped = scope === 'open' && !settingsStore.identityNotificationTypes.length;
      if (capped) categoriesToResolve = categoriesToResolve.slice(0, followedPerOpenCap);
      // a list emptied meanwhile, the setting turned off and on, holds no answers to skip for
      if (scope === 'all' && answeredSince !== undefined && followedTokenIdentities.value) {
        categoriesToResolve = heldTokenCategories.filter(category => (followedAnsweredAt.get(category) ?? 0) < answeredSince);
        alreadyAnswered = heldTokenCategories.length - categoriesToResolve.length;
      }
      if (scope === 'keys') {
        categoriesToResolve = keyCategories;
        total = categoriesToResolve.length;
      }
      const withElectrum = scope === 'keys' || !mainStore.chaingraph;
      let resolved: IdentityState[] = [];
      let answeredCategories: string[] = [];
      let outage: string | undefined;
      if (categoriesToResolve.length) {
        let onProgress: ((done: number) => void) | undefined;
        if (total > authheadBatchSize) {
          // a pass of the last wallet runs on beside this wallet's, so it writes no progress
          onProgress = (done) => {
            if (!mainStore.walletSwitchedSince(initializationAtStart)) followProgress.value = { done: alreadyAnswered + done, total };
          };
          onProgress(0);
        }
        try {
          resolved = await resolveIdentities(categoriesToResolve, authchainBackends(withElectrum), currentUtxos, extraKeyCategories, false, onProgress);
        } finally {
          if (!mainStore.walletSwitchedSince(initializationAtStart)) followProgress.value = undefined;
        }
        // the outage is Chaingraph's answer, before a key is asked again over electrum below
        outage = outageReason(resolved);
        const unresolvedKeys = withElectrum ? [] : resolved
          .filter(identity => identity.status === 'unresolved' && keyCategories.includes(identity.category))
          .map(identity => identity.category);
        if (unresolvedKeys.length && !mainStore.walletSwitchedSince(initializationAtStart)) {
          const retried = await resolveIdentities(unresolvedKeys, authchainBackends(true), currentUtxos, extraKeyCategories, false);
          resolved = resolved.map(identity => retried.find(answer => answer.category === identity.category) ?? identity);
        }
        // the categories asked, before an AuthKey's gives way to the identity it guards
        answeredCategories = resolved.filter(identity => identity.status !== 'unresolved').map(identity => identity.category);
        // An AuthKey's chain ends at the authhead of the identity it guards, so what was asked
        // about was the AuthKey and what comes back names the identity: it is that identity, with
        // its own metadata, that belongs on the list. In every scope, since a held AuthKey is a
        // held token category like any other and reaches the ordinary batch when following is on,
        // and with electrum as the fallback: those identities are few, and each this wallet's.
        resolved = await resolveBehindAuthKeys(resolved, true);
      }
      if (mainStore.walletSwitchedSince(initializationAtStart)) return;
      if (outage && scope === 'open') openCheckError.value = outage;
      // what was not asked this time keeps its last answer, as long as the token is still held
      const next = (followedTokenIdentities.value ?? []).filter(
        identity => heldTokenCategories.includes(identity.category) && !categoriesToResolve.includes(identity.category)
      );
      const foundTokenIdentitiesMap: Record<string, FoundSource> = {};
      for (const identity of resolved) {
        if (identity.status === 'unresolved' || !identity.authheadTxid) {
          const previous = followedTokenIdentities.value?.find(known => known.category === identity.category);
          if (previous) next.push(previous);
          continue;
        }
        // an identity whose output, or whose AuthKey, is here is this wallet's to look after
        if (heldStatuses.includes(identity.status)) {
          listCategory(identity.category);
          foundTokenIdentitiesMap[identity.category] = identity.status === 'heldViaKey' ? 'key' : 'held';
          continue;
        }
        next.push(identity);
      }
      if (mainStore.walletSwitchedSince(initializationAtStart)) return;
      followedTokenIdentities.value = next;
      // an arrived AuthKey is looked up beside what following holds, and says nothing about the rest
      if (scope !== 'keys' || !settingsStore.followTokenIdentities) {
        followedPartial.value = scope === 'open' && categoriesToResolve.length < heldTokenCategories.length;
      }
      const answeredAt = Date.now();
      for (const category of answeredCategories) followedAnsweredAt.set(category, answeredAt);
      if (scope !== 'keys') trackIdentityUpdates(resolved.filter(identity => next.includes(identity)), true);
      const foundTokenIdentities = Object.keys(foundTokenIdentitiesMap);
      if (!foundTokenIdentities.length) return;
      unseenIdentities.value = addToIdentityList('unseen', ...walletKey(), foundTokenIdentities);
      // the same resolve can find a watched identity arrived, which is told with the found tokens
      const newlyHeldIdentities = await resolveListedIdentities();
      const foundWatchedIdentitiesMap = Object.fromEntries(newlyHeldIdentities.map(id => [id, 'arrived' as const]));
      return { ...foundTokenIdentitiesMap, ...foundWatchedIdentitiesMap };
    });
    if (!found) return;
    // outside the lock: a name can come from a publisher's host, which no spend should wait for
    await fetchMetadataFor(Object.keys(found));
    if (mainStore.walletSwitchedSince(initializationAtStart)) return;
    announceFound(found);
  }

  // The setting turned on: the lookups start now rather than on the page's next visit, and the
  // page says they are running until they are done rather than showing the keys-only answer
  async function startFollowingTokenIdentities() {
    const initializationAtStart = mainStore.currentInitializationNumber();
    followedTokenIdentities.value = undefined;
    // the update notices for these start over too, rather than reporting what happened while off
    const since = Date.now();
    localStorage.setItem("identityNotificationsFollowedSince", String(since));
    settingsStore.identityNotificationsFollowedSince = since;
    try {
      // The held tokens are what is looked up, so a wallet still loading them is waited for:
      // asked now, it would answer that it holds none, and the page would show an empty result.
      // A failed load ends the wait too, leaving the lookup to the open that a retry runs, and so
      // does following turned off meanwhile.
      const tokensLoaded = () => !!mainStore.walletUtxos && !!mainStore.tokenList;
      if (!tokensLoaded() && !mainStore.walletInitFailed) {
        await new Promise<void>((resolve) => {
          const stop = watch(() => tokensLoaded() || mainStore.walletInitFailed || !settingsStore.followTokenIdentities, (settled) => {
            if (!settled) return;
            stop();
            resolve();
          });
        });
      }
      // a wallet switched to, or an initialization retried, runs its own lookup at open
      if (mainStore.walletSwitchedSince(initializationAtStart) || !tokensLoaded()) return;
      // turned off again meanwhile: the token list is not sent anywhere
      if (!settingsStore.followTokenIdentities) return;
      await followTokenIdentities('all');
    } catch (error) {
      console.error("Failed to look up the identities of the held tokens:", error);
      followedTokenIdentities.value ??= [];
    }
  }

  // What went wrong in a pass the wallet ran on its own at open, shown on the page where the
  // result would be rather than toasted on every open; cleared by the next pass that runs
  const openCheckError = ref<string | undefined>(undefined);

  // Outside the wallet's own failure path: a lookup failing here, an electrum server refusing a
  // guard address say, must not flag a wallet that did load, so it is reported where the
  // identities are. The resolve comes before the detection, which lists against it.
  async function runChecksOnOpen() {
    const initializationAtStart = mainStore.currentInitializationNumber();
    openCheckError.value = undefined;
    try {
      await refreshIdentities();
      const indexed = await mainStore.indexedTransactions();
      if (mainStore.walletSwitchedSince(initializationAtStart)) return;
      // the one-time cleanup loads the full history, and its failing must not keep detection, which
      // does not need it, from holding back what it finds
      await releaseContractStateIdentities().catch(error => console.error("Failed to release contract-held identities:", error));
      await detectWalletIdentities(indexed.identityChain, indexed.historyTxids);
      await followTokenIdentities(settingsStore.followTokenIdentities ? 'open' : 'keys');
    } catch (error) {
      console.error("Failed to look up the wallet's identities:", error);
      if (mainStore.walletSwitchedSince(initializationAtStart)) return;
      openCheckError.value = error instanceof Error ? error.message : String(error);
    }
  }

  // An AuthKey reaching the wallet while it is open, one a creation in CashTokens Studio just minted
  // say, or one coming back from an operation there on a new outpoint. Chaingraph can be behind the
  // electrum server that reported the coin, so a key it does not place yet is asked about again; an
  // NFT that only looks like a key never is placed, which the few tries bound.
  const arrivedKeyRetriesMs = [3_000, 15_000, 60_000];
  async function checkArrivedAuthKeys(added: Utxo[]) {
    const initializationAtStart = mainStore.currentInitializationNumber();
    const keyCategories = added.flatMap(utxo => {
      const category = utxo.token?.category;
      return category && isAuthKey(utxo, category, STUDIO_KEY_COMMITMENT) ? [category] : [];
    });
    if (!keyCategories.length) return;
    const placed = () => keyCategories.every(category => identitiesGuardedByKey(category).length > 0);
    try {
      for (const retryAfterMs of [...arrivedKeyRetriesMs, undefined]) {
        await refreshIdentities();
        if (mainStore.walletSwitchedSince(initializationAtStart)) return;
        if (!placed()) await followTokenIdentities('keys');
        if (retryAfterMs === undefined || placed()) return;
        await new Promise(resolve => setTimeout(resolve, retryAfterMs));
        if (mainStore.walletSwitchedSince(initializationAtStart)) return;
      }
    } catch (error) {
      console.error("Failed to look up the identity of an arrived AuthKey:", error);
    }
  }

  // Fetches every listed identity's published locations and compares what they serve against the
  // hash on chain. Only ever on the user opening the page: it asks every location of every listed
  // identity, which is not something to do quietly in the background on every wallet start.
  // Narrowed to the given categories for an identity listed during the visit.
  async function checkPublications(categories?: string[]) {
    const identitiesWithPublication = identities.value?.filter(identity =>
      identity.publication && (!categories || categories.includes(identity.category))
    ) ?? [];
    if (!identitiesWithPublication.length) return;
    publicationChecksInFlight.value++;
    try {
      const initializationAtStart = mainStore.currentInitializationNumber();
      const checked = await Promise.all(identitiesWithPublication.map(async identity => {
        const publication = identity.publication!;
        const checks = await Promise.all(publication.uris.map(
          uri => checkPublicationUri(uri, publication.hash, settingsStore.ipfsGateway)
        ));
        return [identity.category, checks] as const;
      }));
      if (mainStore.walletSwitchedSince(initializationAtStart)) return;
      publicationChecks.value = { ...publicationChecks.value, ...Object.fromEntries(checked) };
    } finally {
      publicationChecksInFlight.value--;
    }
  }

  // The identities an AuthKey of this category guards, so the token list can render a key as what
  // it is rather than as an NFT with no metadata. Empty for anything that is not a confirmed AuthKey.
  function identitiesGuardedByKey(keyCategory: string) {
    return identities.value?.filter(
      identity => identity.authKeyUtxo?.token?.category === keyCategory
    ) ?? [];
  }

  // The card a token's info can open for its category: the listed identity, the one an AuthKey
  // guards, or a followed one while the followed list is shown. None means it is not here yet.
  function identityCardFor(category: string): { category: string, followed: boolean } | undefined {
    if (identityCategories.value.includes(category)) return { category, followed: false };
    const guarded = identitiesGuardedByKey(category)[0];
    if (guarded) return { category: guarded.category, followed: false };
    const followed = followedTokenIdentities.value?.some(identity => identity.category === category);
    if (settingsStore.followTokenIdentities && followed) return { category, followed: true };
    return undefined;
  }

  // The identity of a token this wallet holds the authority over, directly or through an AuthKey, so
  // the token list can say so beside the token and point here. Nothing for a watched identity.
  function heldIdentityOf(category: string) {
    const identity = identities.value?.find(identity => identity.category === category);
    if (!identity) return undefined;
    return heldStatuses.includes(identity.status) ? identity : undefined;
  }

  // What the token list says beside such a token. Holding the identity's UTXO and holding its
  // AuthKey are both control, and which one it is belongs on the card rather than in a row; so
  // does the reserve, which the row's balance already leaves out.
  function heldIdentityLine(category: string): string | undefined {
    return heldIdentityOf(category) ? t('tokenItem.identity.held') : undefined;
  }

  // What the dapp signing paths ask before refusing a request that spends a held back coin: the
  // identity coins are named here, and the rule itself lives in utils/dapp/reservedInputs.ts.
  // The source outputs catch a coin on a frozen address that the wallet's coin list has not seen yet.
  function checkDappReservedInputs(
    inputs: readonly SignedInput[],
    outputs: readonly SignedOutput[],
    sourceOutputs: readonly SignedSourceOutput[] = [],
  ) {
    const listed = identities.value ?? [];
    const authheads = listed.flatMap(identity => identity.authUtxo ? [outpointOf(identity.authUtxo)] : []);
    const reservedUtxos = { ...mainStore.reservedUtxos };
    for (const outpoint of frozenAddressInputs(inputs, sourceOutputs, mainStore.frozenLockingBytecodes)) {
      reservedUtxos[outpoint] ??= 'address';
    }
    return checkReservedInputs(inputs, outputs, {
      reservedUtxos,
      walletUtxos: mainStore.walletUtxos ?? [],
      identityKeys: authKeyOutpoints.value,
      authheads,
      allowIdentitySpends: settingsStore.allowDappIdentitySpends,
      ownsOutput: output => mainStore.ownsLockingBytecode(output.lockingBytecode),
    });
  }

  // What a dapp refusal or approval calls an identity coin: the identity's name, its category
  // failing that, and the unnamed label for a coin no listed identity accounts for
  function identityNameAt(outpoint: Outpoint): string {
    const identity = (identities.value ?? []).find(
      listed => listed.authUtxo && outpointOf(listed.authUtxo) === outpoint
    );
    if (!identity) return t('identities.unnamedIdentity');
    return mainStore.bcmrRegistries?.[identity.category]?.name ?? truncateHash(identity.category);
  }

  // Where an identity the user is about to add sits, before it is listed: the page says whether
  // it is held here, guarded, or somebody else's, and lists it on the user's word. An AuthKey's
  // category pasted here names the identity it guards, which is what gets listed.
  async function inspectCategory(category: string): Promise<IdentityState> {
    const [found] = await resolveIdentities(
      [category], authchainBackends(), mainStore.walletUtxos ?? [], extraKeyCategories, false
    );
    if (!found) return { category, status: 'unresolved' };
    const guarded = identityBehindAuthKey(found);
    if (!guarded) return found;
    const [identity] = await resolveIdentities(
      [guarded], authchainBackends(), mainStore.walletUtxos ?? [], extraKeyCategories, false
    );
    return identity ?? found;
  }

  // Listed and shown from the resolve the confirm was read from, so the card is there when the
  // dialog closes and its coin is held back from that answer; the pass this queues re-resolves
  // everything in its turn, behind whatever lookups are running, without the add waiting on it.
  async function addIdentity(category: string, found: IdentityState) {
    // adding by hand undoes a dismissal: the user changed their mind, which is the whole point
    dismissedIdentities.value = removeFromIdentityList('dismissed', ...walletKey(), category);
    listCategory(category);
    identities.value = [...(identities.value ?? []).filter(listed => listed.category !== category), found];
    recordAuthKeys(identities.value);
    if (found.authUtxo && !mainStore.storedReservations[outpointOf(found.authUtxo)]) {
      await mainStore.reserveOutpoints([outpointOf(found.authUtxo)], 'auth');
    }
    refreshIdentities().catch(error => console.error("Failed to resolve the added identity:", error));
  }

  // An identity this wallet just created, token or not: its authhead is output 0 of the
  // transaction, so the coin is held back straight away rather than when Chaingraph or this
  // wallet's own view catches up. The resolve after it is a lookup that can fail, and the
  // identity is listed and held back whether or not it does: a failure is not the caller's.
  async function listCreatedIdentity(category: string, authheadTxId: string) {
    dismissedIdentities.value = removeFromIdentityList('dismissed', ...walletKey(), category);
    listCategory(category);
    const outpoint = `${authheadTxId}:0`;
    if (!mainStore.storedReservations[outpoint]) await mainStore.reserveOutpoints([outpoint], 'auth');
    try {
      // the resolve reads the wallet's coins, which must include the one just made
      await mainStore.updateWalletUtxos();
      await refreshIdentities();
    } catch (error) {
      console.error("Failed to resolve the created identity:", error);
    }
  }

  // A removal is remembered, so the automatic detection does not put the identity back on the
  // next wallet open. Not after a transfer: the user gave the identity away rather than took it
  // off the list, and should it ever come back here, it is to be held back again like any find.
  // Removing releases the coin the identity's state names, and an unresolved state names none: it
  // waits for the identity to resolve, unless it was watched and so holds no coin here
  function canRemove(identity: IdentityState) {
    return identity.status !== 'unresolved' || watchedIdentities.value.includes(identity.category);
  }

  async function removeIdentity(category: string, reason: 'dismissed' | 'transferred' = 'dismissed') {
    const listed = identities.value?.find(identity => identity.category === category);
    if (reason === 'dismissed' && listed && !canRemove(listed)) throw new Error(t('identities.remove.unresolved'));
    if (reason === 'dismissed') {
      dismissedIdentities.value = addToIdentityList('dismissed', ...walletKey(), category);
    }
    const removed = identities.value?.find(identity => identity.category === category);
    identityCategories.value = removeFromIdentityList('categories', ...walletKey(), category);
    identities.value = identities.value?.filter(identity => identity.category !== category);
    identityUpdates.value = updateIdentityMap<IdentityUpdate[]>('updates', ...walletKey(), { [category]: undefined });
    updateIdentityMap<IdentityBaseline>('baselines', ...walletKey(), { [category]: undefined });
    const removedKey = removed?.authKeyUtxo && outpointOf(removed.authKeyUtxo);
    authKeyOutpoints.value = authKeyOutpoints.value.filter(outpoint => outpoint !== removedKey);
    recordAuthKeys(identities.value ?? []);
    if (!removed?.authUtxo) return;
    const outpoint = outpointOf(removed.authUtxo);
    if (mainStore.reservedUtxos[outpoint] === 'auth') await mainStore.dropReservation(outpoint);
  }

  return {
    identityCategories,
    authKeyOutpoints,
    unseenUpdates,
    unseenUpdateCount,
    isWatched,
    markUpdatesSeen,
    recordIdentityStates,
    unseenIdentities,
    announcement,
    takeAnnouncement,
    requestLearn,
    takeLearnRequest,
    cardRequested,
    requestIdentityCard,
    takeCardRequest,
    identityCardFor,
    identityPublicationTxids,
    identities,
    followedTokenIdentities,
    followProgress,
    followedPartial,
    publicationChecks,
    publicationChecksRunning,
    identityHistories,
    loadForWallet,
    refreshIdentities,
    followTokenIdentities,
    startFollowingTokenIdentities,
    openCheckError,
    runChecksOnOpen,
    checkArrivedAuthKeys,
    fetchIndexedMetadata,
    fetchPublishedMetadataOfTokens,
    detectWalletIdentities, // only runChecksOnOpen calls it; exposed so the tests can hand it a walk

    identitiesGuardedByKey,
    heldIdentityOf,
    heldIdentityLine,
    checkDappReservedInputs,
    identityNameAt,
    inspectCategory,
    checkPublications,
    fetchIdentityHistory,
    markIdentitiesSeen,
    addIdentity,
    listCreatedIdentity,
    canRemove,
    removeIdentity,
  }
})
