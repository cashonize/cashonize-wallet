<script setup lang="ts">
  import BackRow from 'src/components/general/BackRow.vue'
  import { computed, onActivated, provide, ref, watch } from 'vue'
  import type { Utxo } from '@cashonize/bch-wallet-lib'
  import { useStore } from 'src/stores/store'
  import { useIdentitiesStore } from 'src/stores/identitiesStore'
  import { useSettingsStore } from 'src/stores/settingsStore'
  import { useI18n } from 'vue-i18n'
  import InfoPopup from 'src/components/general/InfoPopup.vue'
  import TokenIcon from 'src/components/general/TokenIcon.vue'
  import { formatDecimal } from 'src/utils/numberFormat'
  import genesisInputPicker from './genesisInputPicker.vue'
  import identityCard from './identityCard.vue'
  import { identityActionStateKey, runIdentityAction, type CardAction, type OpenAction, type Outcome } from './identityActions'
  import { preparedUtxoValue, stepLabel } from 'src/utils/tools/tokenCreation'
  import { formatBch, truncateHash } from 'src/utils/utils'
  import { displayAndLogError } from 'src/utils/errorHandling'
  import { confirmDialog } from 'src/utils/txHelpers'
  import { CASHTOKENS_STUDIO_URL, type IdentityState } from 'src/utils/tools/authchainIdentity'
  import { identityUpdateTypes, type IdentityUpdateType } from 'src/utils/tools/identityUpdates'
  import { BCMR_GENERATOR_URL, BCMR_SCHEMA_URL, BCMR_EXAMPLES_URL, BCMR_DOCS_URL } from 'src/utils/tools/registryFile'
  import { Notify } from 'quasar'

  const store = useStore()
  const identitiesStore = useIdentitiesStore()
  const settingsStore = useSettingsStore()
  const { t } = useI18n()

  // Two things happen on this page: looking after the identities that are here, and getting one
  // onto it. Only the first is why anyone opens it, so adding by authbase waits behind a button at
  // a list's end, and making a new one is a tab of its own, last.
  type Mode = 'owned' | 'watched' | 'create' | 'learn';
  const mode = ref<Mode>('watched');
  const listMode = computed(() => mode.value === 'owned' || mode.value === 'watched');
  // adding by authbase is one form for both tabs: the lookup says which tab the identity is for
  const addOpen = ref(false);
  function showTab(tab: 'owned' | 'watched') {
    mode.value = tab;
    addOpen.value = false;
  }

  const categoryInput = ref("");
  // What the wallet listed on its own and the user has not seen. Taken on opening the page and
  // cleared there, so the cards carry the mark for the visit that answers for it.
  const foundAutomatically = ref<string[]>([]);
  // A card shows what it is when closed and what can be done with it when open, one at a time:
  // the details and every operation standing open on every card was the page's real weight.
  const expandedIdentity = ref<string | undefined>(undefined);
  function toggleCard(category: string) {
    expandedIdentity.value = expandedIdentity.value === category ? undefined : category;
  }

  // One form open at a time across the whole list, and one operation in flight across the page,
  // the page's own actions included; the cards read and write both
  const openAction = ref<OpenAction | undefined>(undefined);
  const runningAction = ref<string | undefined>(undefined);
  provide(identityActionStateKey, { openAction, runningAction });
  const busy = computed(() => runningAction.value !== undefined);
  async function runAction(action: 'add' | 'addUtxo' | 'remove', operate: () => Promise<Outcome | void>) {
    await runIdentityAction(runningAction, action, operate);
  }

  const bchOf = (satoshis: bigint) => formatBch(satoshis, store.network);
  const identities = computed(() => identitiesStore.identities ?? []);
  const identityName = (category: string) => store.bcmrRegistries?.[category]?.name;

  // Three lists: what this wallet holds, what the user chose to watch for somebody else, and the
  // identities of the tokens it holds, followed passively. Neither of the last two counts among
  // this wallet's. The followed group also shows while its lookups run, and never once the
  // following is turned off, whatever it last found.
  // turning it on starts the lookups, whose result is the list below
  function toggleFollowTokenIdentities(follow: boolean) {
    localStorage.setItem("followTokenIdentities", follow ? "true" : "false");
    settingsStore.followTokenIdentities = follow;
    if (follow) void identitiesStore.startFollowingTokenIdentities();
  }

  const tokenGroupShown = computed(() => {
    if (!settingsStore.followTokenIdentities) return false;
    return identitiesStore.followedTokenIdentities === undefined || identitiesStore.followedTokenIdentities.length > 0;
  });
  // A token's link to watch its identity waits on the lookup, so the identity it asked for stands
  // in the watched list, counted, until the lookup lists it or fails
  const pendingWatch = ref<string | undefined>(undefined);
  const watchedCount = (listed: number) => listed + (pendingWatch.value ? 1 : 0);
  // a burned identity is nobody's now, so it is listed with the watched ones
  const identityGroups = computed(() => [
    { key: 'held' as const, identities: identities.value.filter(identity => !identitiesStore.isWatched(identity)) },
    { key: 'watched' as const, identities: identities.value.filter(identity => identitiesStore.isWatched(identity)) },
    { key: 'tokens' as const, identities: identitiesStore.followedTokenIdentities ?? [] },
  ].filter((group) => {
    if (group.key === 'tokens') return tokenGroupShown.value;
    return group.identities.length > 0 || (group.key === 'watched' && !!pendingWatch.value);
  }));
  const shownGroups = computed(() => identityGroups.value.filter(group => (group.key === 'held') === (mode.value === 'owned')));
  const watchedGroup = computed(() => shownGroups.value.find(group => group.key === 'watched'));
  const heldGroup = computed(() => shownGroups.value.find(group => group.key === 'held'));
  // what the tab lists, with the way to add to it after its own identities, before the followed
  const listGroups = computed(() => {
    if (!identitiesStore.identities) return [];
    const add = { key: 'add' as const, identities: [] as IdentityState[] };
    const own = shownGroups.value.filter(group => group.key !== 'tokens');
    const followed = shownGroups.value.filter(group => group.key === 'tokens');
    return [...own, add, ...followed];
  });
  // Learn more returns to the tab it was opened from
  const lastTab = ref<'owned' | 'watched'>('watched');
  watch(mode, (current) => {
    if (current === 'owned' || current === 'watched') lastTab.value = current;
  });
  function openAddDialog() {
    addOpen.value = true;
  }
  const tabEmpty = computed(() => !shownGroups.value.length);
  // the followed group is folded, so its updates are counted on its heading
  const followedUpdateCount = computed(() => (identitiesStore.followedTokenIdentities ?? [])
    .reduce((total, identity) => total + (identitiesStore.unseenUpdates[identity.category]?.length ?? 0), 0));

  const showNoticeOptions = ref(false);
  const noticesOn = computed(() => settingsStore.identityNotificationTypes.length > 0);
  function setNoticeType(type: IdentityUpdateType, on: boolean) {
    const turningOn = !noticesOn.value && on;
    const types = identityUpdateTypes.filter(known => known === type ? on : settingsStore.identityNotificationTypes.includes(known));
    localStorage.setItem("identityNotificationTypes", JSON.stringify(types));
    settingsStore.identityNotificationTypes = types;
    // turned on, they start from the identities as they are now, not from the next resolve
    if (!turningOn) return;
    const since = Date.now();
    localStorage.setItem("identityNotificationsSince", String(since));
    settingsStore.identityNotificationsSince = since;
    identitiesStore.recordIdentityStates();
  }

  // A wallet opening on a dozen identities it found for itself would carry the same pill a dozen
  // times, so the group says it once instead. The pills stay for a mixed group, where they are
  // the only thing saying which ones are new.
  const heldAllFound = computed(() => {
    const held = identityGroups.value.find(group => group.key === 'held')?.identities ?? [];
    return held.length > 1 && held.every(identity => foundAutomatically.value.includes(identity.category));
  });
  function showsFoundPill(groupKey: string, category: string) {
    if (groupKey === 'held' && heldAllFound.value) return false;
    return foundAutomatically.value.includes(category);
  }

  // The third tier follows the identities of the tokens this wallet holds, passively: folded,
  // since nobody is actively watching them, and on unless turned off in the settings
  const showTokenIdentities = ref(false);
  // A long followed list is opened to look one token up, so it gets a search: by the token's
  // name, its symbol or its id, which also finds one whose metadata has not loaded
  const followSearchFrom = 10;
  const followSearch = ref('');
  const shownTokenIdentities = computed(() => {
    const followed = identitiesStore.followedTokenIdentities ?? [];
    const query = followSearch.value.toLowerCase().trim();
    if (!query) return followed;
    return followed.filter((identity) => {
      const metadata = store.bcmrRegistries?.[identity.category];
      return identity.category.includes(query)
        || metadata?.name.toLowerCase().includes(query)
        || metadata?.token.symbol.toLowerCase().includes(query);
    });
  });
  // the chain drawn out, folded the same way: the prose above says what it is without it
  const showChain = ref(false);
  // A made-up token's card as the page would show it, built from the card's own words: its
  // history, and what changed since a look taken after the genesis and the first publication
  const showExample = ref(false);
  const xampl = (amount: number) => `${formatDecimal(amount)} XAMPL`;
  const exampleDate = (month: number, day: number) => new Date(2025, month - 1, day).toLocaleDateString();
  const exampleHistory = computed(() => [
    { kind: 'genesis', date: exampleDate(3, 2), detail: t('identities.history.reserveUp', { amount: xampl(1_000_000) }) },
    { kind: 'publication', date: exampleDate(3, 2), detail: '' },
    { kind: 'issued', date: exampleDate(6, 18), detail: t('identities.history.reserveDown', { amount: xampl(100_000) }) },
    { kind: 'publication', date: exampleDate(9, 9), detail: '' },
    { kind: 'transfer', date: exampleDate(11, 21), detail: '' },
  ]);
  const exampleUpdates = computed(() => [
    t('identities.updates.metadata', { date: exampleDate(9, 9) }),
    t('identities.updates.reserve', { from: xampl(1_000_000), to: xampl(900_000) }),
    t('identities.updates.transfer'),
  ]);

  // From the listed categories rather than the resolved states: a watched identity's token is not
  // in the wallet, so nothing else fetches the name its card is known by. The indexer only: the page
  // waits for this, and a name from a publisher's host fills in behind the refresh.
  async function fetchMissingMetadata() {
    await identitiesStore.fetchIndexedMetadata(identitiesStore.identityCategories);
  }

  // Re-resolving on every visit is the point of the page: the authhead moves whenever the identity's
  // metadata is updated elsewhere, and the reservations are rewritten from what comes back
  // A visit looks up every held token again, the list showing meanwhile and the heading saying
  // so; only a list the open's cap left short waits for it
  const lookingUpFollowed = ref(false);
  // a card's publication check is due from the visit's start, though it runs only at the end; a
  // count, since a visit can start while the last one's reload still runs
  const reloadsRunning = ref(0);
  const followProgressText = computed(() => {
    const progress = identitiesStore.followProgress;
    return progress ? t('identities.follow.progress', progress) : '';
  });
  const reloading = computed(() => reloadsRunning.value > 0);
  async function reloadIdentities() {
    const visitStarted = Date.now();
    reloadsRunning.value++;
    try {
      // the names first: the cards are up already, and a name the wallet open failed to fetch
      // would otherwise wait on Chaingraph
      await fetchMissingMetadata();
      await identitiesStore.refreshIdentities();
      // the identities of every held token, all of them on a visit rather than the new ones at
      // open, less what a lookup answered since the visit started; with following off, those of
      // the held NFTs shaped like a key
      lookingUpFollowed.value = true;
      await identitiesStore.followTokenIdentities(settingsStore.followTokenIdentities ? 'all' : 'keys', visitStarted)
        .finally(() => { lookingUpFollowed.value = false; });
      // after the resolving, which is what says where each publication is
      await identitiesStore.checkPublications();
    } catch (error) {
      displayAndLogError(error);
    } finally {
      reloadsRunning.value--;
    }
  }

  onActivated(() => {
    // every way in leads here to look at an identity, including the notification trail; the
    // found dialog's Learn more leads to the learn text, and the token list to one card
    // The page opens on the identities followed, where a token holder's are, and never moves on its
    // own once shown; only what the wallet just found for itself, which it controls, opens the other
    addOpen.value = false;
    foundAutomatically.value = identitiesStore.markIdentitiesSeen();
    mode.value = 'watched';
    if (foundAutomatically.value.length) mode.value = 'owned';
    // the watch on the mode sees only the last of these, so the way back is set here
    lastTab.value = mode.value;
    if (identitiesStore.takeLearnRequest()) mode.value = 'learn';
    const requested = identitiesStore.takeCardRequest();
    if (requested) openRequestedCard(requested.category, requested.action);
    void reloadIdentities();
  });
  // Asked for while the page is already open, by the dialog on an identity found meanwhile: nothing
  // activates it then. Sync, so that a request made on the way here is still left to the activation.
  watch(() => identitiesStore.cardRequested, (requested) => {
    if (!requested || store.displayView !== 19) return;
    identitiesStore.takeCardRequest();
    openRequestedCard(requested.category, requested.action);
  }, { flush: 'sync' });
  // The view is kept alive across navigation, so a different wallet's form input must not linger
  watch(() => store._wallet, () => {
    categoryInput.value = "";
    openAction.value = undefined;
    showTokenIdentities.value = false;
    pickedUtxo.value = undefined;
    pendingWatch.value = undefined;
  });

  // The confirm says what was found and where it is, so the name comes first: a fetch that fails
  // leaves the id standing in for the name
  async function fetchMetadata(category: string) {
    if (store.bcmrRegistries?.[category]) return;
    try {
      await store.fetchTokenMetadata([{ category, amount: 0n }], false);
    } catch (error) {
      console.error("Failed to fetch metadata before adding:", error);
    }
  }

  // A token's info hands over its category rather than the input field: the same confirm, then the
  // card it led to, which for an AuthKey is the identity it guards, listed already or not
  async function addIdentity(requested?: string) {
    // one action at a time: a request arriving while another runs would be dropped unseen
    if (requested && busy.value) {
      Notify.create({ type: 'warning', message: t('identities.errors.busy') });
      return;
    }
    await runAction('add', async () => {
      if (requested) pendingWatch.value = requested;
      // the lookup is judged against this wallet's coins, so it is not listed in another
      const initializationAtStart = store.currentInitializationNumber();
      const category = (requested ?? categoryInput.value).trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/i.test(category)) throw new Error(t('identities.errors.invalidCategory'));
      if (identitiesStore.identityCategories.includes(category)) throw new Error(t('identities.errors.alreadyListed'));
      // fetched before the lookup, which reads the key an identity that adopted a guard names there
      await fetchMetadata(category);
      const found = await identitiesStore.inspectCategory(category);
      if (store.walletSwitchedSince(initializationAtStart)) return;
      if (found.status === 'unresolved') throw new Error(t('identities.add.errors.nothingFound'));
      // an AuthKey's category resolves to the identity it guards, which is the one to name and list
      if (identitiesStore.identityCategories.includes(found.category)) {
        if (requested) return openCard(found.category);
        throw new Error(t('identities.errors.alreadyListed'));
      }
      if (found.category !== category) await fetchMetadata(found.category);
      const name = identityName(found.category) ?? truncateHash(found.category);
      const summary: string[] = [];
      if (found.guardedBy) {
        summary.push(t('identities.add.found.guarded', { name }));
        summary.push(t(found.status === 'heldViaKey' ? 'identities.add.found.keyHeld' : 'identities.add.found.keyWatched'));
      } else {
        summary.push(t(found.status === 'held' ? 'identities.add.found.held' : 'identities.add.found.watched', { name }));
      }
      // Watching is what the token's link said it would do, so only holding a coin back, which it
      // did not say, is asked
      const holdsBack = found.status === 'held' || found.status === 'heldViaKey';
      // the add dialog gives way to the confirm rather than stacking under it
      addOpen.value = false;
      if (!requested || holdsBack) {
        const confirmed = await confirmDialog(
          t('identities.add.found.title'),
          summary.join('\n'),
          t('identities.add.found.button')
        );
        if (!confirmed) return;
      }
      if (store.walletSwitchedSince(initializationAtStart)) return;
      await identitiesStore.addIdentity(found.category, found);
      pendingWatch.value = undefined;
      identitiesStore.checkPublications([found.category]).catch(displayAndLogError);
      await fetchMissingMetadata();
      // the form closes on the card it added, on the tab it belongs to
      if (!requested) categoryInput.value = "";
      openCard(found.category);
    }).finally(() => { if (requested) pendingWatch.value = undefined; });
  }

  // A new identity that is not a token starts from any UTXO at output 0, picked or prepared the
  // way the create page picks a genesis input: its txid is the id and the UTXO its authhead. Two
  // steps, the pick closing to one line before the add, so what is about to be listed is read
  // before it is.
  const pickedUtxo = ref<Utxo | undefined>(undefined);
  const pickStepOpen = ref(true);
  const addStepTitle = (title: 'pick' | 'add') => t(`identities.create.steps.${title}`);
  async function addIdentityFromUtxo() {
    await runAction('addUtxo', async () => {
      const picked = pickedUtxo.value;
      if (!picked) return;
      if (identitiesStore.identityCategories.includes(picked.txid)) throw new Error(t('identities.errors.alreadyListed'));
      const confirmed = await confirmDialog(
        t('identities.create.confirmTitle'),
        t('identities.create.confirmMessage', { outpoint: `${truncateHash(picked.txid)}:0`, amount: bchOf(picked.satoshis) }),
        t('identities.create.confirmButton')
      );
      if (!confirmed) return;
      await identitiesStore.listCreatedIdentity(picked.txid, picked.txid);
      pickedUtxo.value = undefined;
      // The add ends where the naming begins: on the new card with its publish form open, since
      // the steps that give the identity a name are acted on there, not on a step that closes
      Notify.create({ type: 'positive', message: t('identities.create.doneTitle') });
      openCard(picked.txid, 'publish');
    });
  }

  // The token list asks for a card by category: one that is here opens, a followed one in its
  // unfolded group, and any other is looked up to be watched
  function openRequestedCard(category: string, action?: CardAction) {
    const card = identitiesStore.identityCardFor(category);
    // its pending row stands on the watched tab until the lookup says where it belongs
    if (!card) {
      showTab('watched');
      return void addIdentity(category);
    }
    if (card.followed) {
      showTokenIdentities.value = true;
      followSearch.value = '';
    }
    openCard(card.category, card.category === category ? action : undefined);
  }

  // Lands on one card with one of its forms open, for a hand-over to what comes next; a card that
  // did not resolve has no form to open and is shown as it is
  function openCard(category: string, action?: CardAction) {
    const identity = identities.value.find(listed => listed.category === category);
    const watched = !identity || identitiesStore.isWatched(identity);
    showTab(watched ? 'watched' : 'owned');
    expandedIdentity.value = category;
    if (!action) return;
    const opens = action === 'transferKey' ? identity?.authKeyUtxo : identity?.authUtxo;
    if (opens) openAction.value = { category, action };
  }

</script>

<template>
  <fieldset class="item" style="padding-bottom: 20px;">
    <legend>{{ settingsStore.nonTokenIdentities ? t('identities.title') : t('identities.tokenTitle') }}</legend>
    <BackRow @click="store.goBack()" />

    <div class="page-head">
      <div>{{ settingsStore.nonTokenIdentities ? t('identities.description') : t('identities.tokenDescription') }}</div>
      <button v-if="mode !== 'learn'" type="button" class="plain-button page-nav" @click="mode = 'learn'">{{ t('identities.learn.link') }}</button>
      <button v-else type="button" class="plain-button page-nav" @click="mode = lastTab">← {{ t('identities.learn.back') }}</button>
    </div>

    <template v-if="mode === 'learn'">
    <div class="section">
      <b>{{ t('identities.learn.title') }}</b>
      <div style="margin-top: 12px;">
        <b>{{ t('identities.learn.whatLead') }}</b> {{ t('identities.learn.what') }}
      </div>
      <!-- what an identity is, made concrete before the paragraphs on how it is held -->
      <button type="button" class="plain-button chain-head" :aria-expanded="showExample" @click="showExample = !showExample">
        <span>{{ t('identities.learn.exampleToggle') }}</span>
        <q-icon name="expand_more" class="chevron" :class="{ open: showExample }" />
      </button>
      <div v-if="showExample" class="learn-example">
        <div>{{ t('identities.learn.exampleIntro') }}</div>
        <div class="identity-card example-card">
          <div class="example-token">
            <span class="example-icon" aria-hidden="true">EX</span>
            <b>XAMPL</b>
          </div>
          <div class="example-section">
            <div>{{ t('identities.updates.title') }}</div>
            <ul>
              <li v-for="update in exampleUpdates" :key="update">{{ update }}</li>
            </ul>
          </div>
          <div class="example-section">
            <div>{{ t('identities.history.title') }}</div>
            <div v-for="(link, index) in exampleHistory" :key="index" class="example-link">
              <span class="description">{{ link.date }}</span>
              <span class="chain-kind" :class="link.kind">{{ t(`identities.history.kind.${link.kind}`) }}</span>
              <span>{{ link.detail }}</span>
            </div>
          </div>
        </div>
      </div>
      <div style="margin-top: 12px;">
        <b>{{ t('identities.learn.holdingLead') }}</b> {{ t('identities.learn.holding') }}
      </div>
      <!-- The chain itself, the picture of the paragraph above. Its terms are the spec's and stand
           untranslated, as they do in the rest of this page. -->
      <button type="button" class="plain-button chain-head" :aria-expanded="showChain" @click="showChain = !showChain">
        <span>{{ t('identities.learn.chainToggle') }}</span>
        <q-icon name="expand_more" class="chevron" :class="{ open: showChain }" />
      </button>
      <figure v-if="showChain" class="chain-figure">
        <svg viewBox="0 0 560 132" role="img" :aria-label="t('identities.learn.chainCaption')">
          <!-- the transactions, and the outputs of each that are not the identity's -->
          <g fill="none" stroke="currentColor" stroke-opacity="0.4">
            <rect x="6" y="34" width="150" height="64" rx="8" />
            <rect x="197" y="34" width="150" height="64" rx="8" />
            <rect x="388" y="34" width="150" height="64" rx="8" />
            <rect x="110" y="68" width="40" height="16" rx="8" />
            <rect x="301" y="68" width="40" height="16" rx="8" />
            <rect x="492" y="68" width="40" height="16" rx="8" />
          </g>
          <g fill="currentColor" fill-opacity="0.5" font-size="10" text-anchor="middle">
            <text x="130" y="80">1</text>
            <text x="321" y="80">1</text>
            <text x="512" y="80">1</text>
          </g>
          <g fill="currentColor" font-size="12">
            <text x="18" y="71">Authbase</text>
            <text x="209" y="71">…</text>
            <text x="400" y="71">Authhead</text>
          </g>
          <!-- output 0 of each, and the chain that runs through them -->
          <g class="chain-live">
            <g fill="none" stroke="currentColor">
              <rect x="110" y="42" width="40" height="16" rx="8" />
              <rect x="301" y="42" width="40" height="16" rx="8" />
              <rect x="492" y="42" width="40" height="16" rx="8" />
              <path d="M156 50h29" />
              <path d="M347 50h29" />
              <path d="M532 50h16v58" />
            </g>
            <g fill="currentColor" font-size="10" text-anchor="middle">
              <polygon points="185,46 193,50 185,54" />
              <polygon points="376,46 384,50 376,54" />
              <text x="130" y="54">0</text>
              <text x="321" y="54">0</text>
              <text x="512" y="54">0</text>
            </g>
            <text x="548" y="122" fill="currentColor" font-size="11" text-anchor="end">
              {{ t('identities.learn.chainUtxo') }}
            </text>
          </g>
        </svg>
        <figcaption class="description">{{ t('identities.learn.chainCaption') }}</figcaption>
      </figure>
      <div style="margin-top: 12px;">
        <b>{{ t('identities.learn.custodyLead') }}</b> {{ t('identities.learn.custody') }}
      </div>
      <div class="info-box" style="margin-top: 12px;">
        <img class="warning-box-icon" :src="settingsStore.darkMode ? 'images/infoLightGrey.svg' : 'images/info.svg'" width="20" height="20">
        <!-- the lead and the sentence share a line: a line break between elements is dropped, a space is kept -->
        <div>
          <b>{{ t('identities.learn.readMoreLead') }}</b> <i18n-t keypath="identities.learn.readMore" tag="span">
            <template #registries>
              <a :href="BCMR_DOCS_URL" target="_blank">{{ t('identities.learn.registriesLink') }}</a>
            </template>
            <template #studio>
              <a v-if="CASHTOKENS_STUDIO_URL[store.network]" :href="CASHTOKENS_STUDIO_URL[store.network]" target="_blank">CashTokens Studio</a><span v-else>CashTokens Studio</span>
            </template>
          </i18n-t>
        </div>
      </div>
    </div>
    </template>

    <div v-if="mode !== 'learn'" class="type-filter" style="margin-top: 12px;">
      <button type="button" :class="{ active: mode === 'watched' }" :aria-pressed="mode === 'watched'" @click="showTab('watched')">
        <span class="label-full">{{ t('identities.modes.watched') }}</span>
        <span class="label-short">{{ t('identities.modes.watchedShort') }}</span>
        <span v-if="identitiesStore.unseenUpdateCount" class="mode-count">{{ identitiesStore.unseenUpdateCount }}</span>
      </button>
      <button type="button" :class="{ active: mode === 'owned' }" :aria-pressed="mode === 'owned'" @click="showTab('owned')">
        <span class="label-full">{{ t('identities.modes.owned') }}</span>
        <span class="label-short">{{ t('identities.modes.ownedShort') }}</span>
      </button>
      <!-- an identity that is not a token is new ground, so the way in is behind a user option -->
      <button v-if="settingsStore.nonTokenIdentities" type="button" :class="{ active: mode === 'create' }" :aria-pressed="mode === 'create'" @click="mode = 'create'">
        <span class="label-full">{{ t('identities.modes.create') }}</span>
        <span class="label-short">{{ t('identities.modes.createShort') }}</span>
      </button>
    </div>

    <template v-if="mode === 'create'">
    <div class="section">
      <div v-if="pickStepOpen"><b>{{ t('identities.create.newLead') }}</b> {{ t('identities.create.newWhat') }}</div>
      <div class="description" :style="pickStepOpen ? 'margin-top: 6px;' : ''">
        <b>{{ t('identities.create.cautionLead') }}</b> {{ t('identities.create.caution') }}
      </div>
      <div v-if="pickStepOpen" class="info-box" style="margin-top: 12px;">
        <img class="warning-box-icon" :src="settingsStore.darkMode ? 'images/infoLightGrey.svg' : 'images/info.svg'" width="20" height="20">
        <div>
          <b>{{ t('identities.create.tokenLead') }}</b> <i18n-t keypath="identities.create.tokenPointer" tag="span">
            <template #link>
              <button type="button" class="plain-button action-link" @click="() => store.changeView(6)">{{ t('identities.create.tokenPointerLink') }}</button>
            </template>
          </i18n-t>
        </div>
      </div>
    </div>

    <genesisInputPicker
      v-model="pickedUtxo"
      v-model:open="pickStepOpen"
      :step-label="stepLabel(1, 2, addStepTitle('pick'))"
      :picked-label="t('identities.create.pickedId')"
      :explainer="t('identities.create.pick')"
      :prepare-message="t('identities.create.prepareMessage', { amount: bchOf(preparedUtxoValue) })"
      smallest-first
    >
      <div class="step-label" style="margin-top: 12px;">{{ stepLabel(2, 2, addStepTitle('add')) }}</div>
    </genesisInputPicker>
    <div v-if="!pickStepOpen" class="section">
      <div class="step-label open">{{ stepLabel(2, 2, addStepTitle('add')) }}</div>
      <div style="margin-top: 6px;"><b>{{ t('identities.create.lead') }}</b> {{ t('identities.create.outcome') }}</div>
      <input
        @click="addIdentityFromUtxo()"
        type="button"
        class="primaryButton"
        :value="runningAction === 'addUtxo' ? t('identities.create.creatingButton') : t('identities.create.button')"
        :disabled="busy"
        style="margin-top: 12px;"
      >
      <div class="description" style="margin-top: 6px;">
        <b>{{ t('identities.create.registryLead') }}</b> <i18n-t keypath="identities.create.registry" tag="span">
          <template #generator>
            <a :href="BCMR_GENERATOR_URL" target="_blank">BCMR generator</a>
          </template>
          <template #schema>
            <a :href="BCMR_SCHEMA_URL" target="_blank">{{ t('identities.publish.generatorHelpSchema') }}</a>
          </template>
          <template #examples>
            <a :href="BCMR_EXAMPLES_URL" target="_blank">{{ t('identities.publish.examplesLink') }}</a>
          </template>
        </i18n-t>
        <InfoPopup>
          <div style="max-width: 300px;">{{ t('identities.create.registryNote') }}</div>
        </InfoPopup>
      </div>
    </div>
    </template>

    <div v-if="listMode" class="section">
      <div v-if="identitiesStore.openCheckError" class="warning-box" style="margin-bottom: 10px;">
        <q-icon name="warning" size="20px" class="warning-box-icon" />
        <div>{{ t('identities.openCheckFailed', { reason: identitiesStore.openCheckError }) }}</div>
      </div>
      <div v-if="!store.chaingraph" class="warning-box" style="margin-bottom: 10px;">
        <q-icon name="warning" size="20px" class="warning-box-icon" />
        <div>{{ t('identities.chaingraphNotConfigured', { network: store.network }) }}</div>
      </div>
      <div v-if="mode === 'owned' && heldGroup" class="section">
        {{ t('identities.ownedCount', heldGroup.identities.length) }}
        <InfoPopup v-if="heldAllFound">
          <template #trigger>
            <span class="identity-badge">{{ t('identities.detected.allFoundAutomatically') }}</span>
          </template>
          <div style="max-width: 300px;">{{ t('identities.detected.allFoundAutomaticallyHelp') }}</div>
        </InfoPopup>
      </div>
      <template v-if="mode === 'watched'">
        <!-- the tab's heading shares its line with the options of its update notices -->
        <div class="section list-head">
          <span class="list-head-title">
            <template v-if="watchedGroup">{{ t('identities.watchedHeader', watchedCount(watchedGroup.identities.length)) }}</template>
          </span>
          <!-- the notices' state is the way to their options, at the end of the line -->
          <button type="button" class="options-toggle plain-button notice-toggle" :class="{ active: showNoticeOptions }" :aria-expanded="showNoticeOptions" @click="showNoticeOptions = !showNoticeOptions">
            {{ noticesOn ? t('identities.notices.on') : t('identities.notices.off') }}
            <q-icon name="tune" size="22px" />
          </button>
        </div>
        <div v-if="showNoticeOptions" class="options-panel">
          <div class="notice-hint">
            {{ t('identities.notices.lead') }}
            <InfoPopup>
              <div style="max-width: 300px;">{{ t('identities.notices.hint') }}</div>
            </InfoPopup>
          </div>
          <div v-for="type in identityUpdateTypes" :key="type" class="option-item">
            {{ t(`identities.notices.types.${type}`) }}
            <InfoPopup>
              <div style="max-width: 300px;">{{ t(`identities.notices.typeHelp.${type}`) }}</div>
            </InfoPopup>
            <q-toggle :model-value="settingsStore.identityNotificationTypes.includes(type)" @update:model-value="(on: boolean) => setNoticeType(type, on)" dense />
          </div>
        </div>
      </template>
      <div v-if="!identitiesStore.identities" class="description">{{ mode === 'owned' ? t('identities.resolvingOwned') : t('identities.resolvingWatched') }} <q-spinner-dots size="1.2em" /></div>
      <div v-else-if="tabEmpty" class="description">
        <template v-if="mode === 'owned'">{{ t('identities.emptyOwned') }}</template>
        <!-- the same whether following is on or not: what the switch below does is said below it -->
        <template v-else>{{ t('identities.emptyWatched') }}</template>
      </div>

      <template v-for="group in listGroups" :key="group.key">
      <!-- the tab's own list ends in the way to add to it; the followed list below is not added
           to by hand -->
      <div v-if="group.key === 'add'" class="section add-buttons">
        <button type="button" @click="openAddDialog()">
          <q-icon name="add" size="18px" />
          {{ mode === 'owned' ? t('identities.add.missing') : t('identities.add.follow') }}
        </button>
      </div>
      <div v-else-if="group.key === 'tokens'" class="section">
        <div class="follow-option">
          {{ t('settings.userOptions.followTokenIdentities') }}
          <InfoPopup style="margin-right: 6px;">
            <div style="max-width: 300px;">{{ t('settings.userOptions.followTokenIdentitiesHint') }}</div>
          </InfoPopup>
          <q-toggle :model-value="settingsStore.followTokenIdentities" @update:model-value="toggleFollowTokenIdentities" dense />
        </div>
        <!-- a list the open's lookup left short waits for the visit's rather than showing a count still growing -->
        <div v-if="identitiesStore.followedTokenIdentities === undefined && store.walletInitFailed" class="description">{{ t('tokens.loadingFailed') }}</div>
        <div v-else-if="identitiesStore.followedTokenIdentities === undefined || (reloading && identitiesStore.followedPartial)" class="description">{{ t('identities.follow.resolving') }} <q-spinner-dots size="1.2em" /><span v-if="identitiesStore.followProgress" class="follow-progress">{{ followProgressText }}</span></div>
        <div v-else class="follow-row">
          <button type="button" class="plain-button follow-head" :aria-expanded="showTokenIdentities" @click="showTokenIdentities = !showTokenIdentities">
            <span>{{ t('identities.follow.header', group.identities.length) }}</span>
            <span v-if="followedUpdateCount" class="mode-count">{{ followedUpdateCount }}</span>
            <q-icon name="expand_more" class="chevron" :class="{ open: showTokenIdentities }" />
            <q-spinner-dots v-if="lookingUpFollowed" size="1.2em" style="margin-left: 6px;" />
          </button>
          <input
            v-if="showTokenIdentities && group.identities.length > followSearchFrom"
            v-model="followSearch" class="follow-search" :placeholder="t('identities.follow.searchPlaceholder')"
            autocomplete="off" autocapitalize="none" spellcheck="false"
          >
        </div>
        <div v-if="showTokenIdentities && followSearch.trim() && !shownTokenIdentities.length" class="description" style="margin-top: 8px;">
          {{ t('identities.follow.noMatch') }}
        </div>
      </div>
      <identityCard
        v-for="identity in (group.key !== 'tokens' ? group.identities : showTokenIdentities ? shownTokenIdentities : [])"
        :key="identity.category"
        :identity="identity"
        :removable="group.key !== 'tokens'"
        :expanded="expandedIdentity === identity.category"
        :found-automatically="showsFoundPill(group.key, identity.category)"
        :checking-publication="reloading || identitiesStore.publicationChecksRunning"
        :updates="identitiesStore.unseenUpdates[identity.category]"
        @toggle="toggleCard(identity.category)"
      />
      <div v-if="group.key === 'watched' && pendingWatch" class="pending-watch">
        <TokenIcon :token-id="pendingWatch" :icon-url="settingsStore.disableTokenIcons ? undefined : store.tokenIconUrl(pendingWatch)" :size="40" />
        <span>{{ t('identities.watchPending', { name: identityName(pendingWatch) ?? truncateHash(pendingWatch) }) }}</span>
        <q-spinner-dots size="1.2em" />
      </div>
      </template>
      <!-- The option sits where its list shows: above the followed identities once there are
           any, and here while there are none or the following is off -->
      <div v-if="mode === 'watched' && !tokenGroupShown" class="section">
        <div class="follow-option">
          {{ t('settings.userOptions.followTokenIdentities') }}
          <InfoPopup style="margin-right: 6px;">
            <div style="max-width: 300px;">{{ t('settings.userOptions.followTokenIdentitiesHint') }}</div>
          </InfoPopup>
          <q-toggle :model-value="settingsStore.followTokenIdentities" @update:model-value="toggleFollowTokenIdentities" dense />
        </div>
        <!-- a lookup that found none last time runs again on the visit, with no group to show it -->
        <div v-if="settingsStore.followTokenIdentities && lookingUpFollowed" class="description">
          {{ t('identities.follow.resolving') }} <q-spinner-dots size="1.2em" /><span v-if="identitiesStore.followProgress" class="follow-progress">{{ followProgressText }}</span>
        </div>
        <div v-else-if="settingsStore.followTokenIdentities && identitiesStore.followedTokenIdentities?.length === 0" class="description">
          {{ store.tokenList?.length ? t('identities.follow.none') : t('identities.follow.noTokens') }}
        </div>
      </div>
    </div>
    <q-dialog v-model="addOpen" transition-show="scale" transition-hide="scale">
      <q-card class="dialogCard">
        <fieldset class="dialogFieldset add-dialog">
          <legend>{{ mode === 'owned' ? t('identities.add.missing') : t('identities.add.follow') }}</legend>
          <div>{{ mode === 'owned' ? t('identities.add.missingIntro') : t('identities.add.followIntro') }}</div>
          <div class="input-with-button" style="margin-top: 12px;">
            <input v-model="categoryInput" :placeholder="t('identities.add.placeholder')" @keyup.enter="addIdentity()">
            <input
              @click="addIdentity()"
              type="button"
              class="primaryButton"
              :value="runningAction === 'add' ? t('identities.add.addingButton') : t('identities.add.button')"
              :disabled="busy || !categoryInput"
            >
          </div>
          <div class="description" style="margin-top: 6px;">
            <b>{{ t('identities.add.authbaseLead') }}</b> {{ t('identities.add.authbase') }}
            <InfoPopup>
              <div style="max-width: 300px;">{{ t('identities.add.keyNote') }}</div>
            </InfoPopup>
          </div>
        </fieldset>
      </q-card>
    </q-dialog>
  </fieldset>
</template>

<style scoped>
.list-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.list-head-title {
  flex: 1;
  min-width: 0;
}
.notice-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
/* on a phone the heading and the notices each take a line of their own, the heading first */
@media only screen and (max-width: 500px) {
  .list-head {
    flex-direction: column;
    align-items: stretch;
  }
  .notice-toggle {
    align-self: flex-end;
  }
}
/* the hint heads the panel, on a line of its own */
.notice-hint {
  flex-basis: 100%;
}
/* adding is a small action at the end of a list, not one the full button size fits */
.add-buttons {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.add-buttons button {
  margin: 0;
  padding: 6px 14px;
  font-size: 0.9em;
}
.add-buttons .q-icon {
  vertical-align: -0.25em;
}
.add-dialog {
  padding: 2rem;
  width: 550px;
  max-width: 100%;
}
.add-dialog legend {
  font-size: large;
}
.mode-count {
  margin-left: 4px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--color-primary);
  color: white;
  font-size: 0.8em;
}
/* on the active tab, which is the brand colour itself */
.type-filter button.active .mode-count {
  background: white;
  color: var(--color-primary);
}
/* the tabs say it in full where there is room, and in a word on a phone */
.label-short {
  display: none;
}
@media only screen and (max-width: 500px) {
  .type-filter button {
    padding: 4px 12px;
    font-size: 0.85em;
  }
  .label-full {
    display: none;
  }
  .label-short {
    display: inline;
  }
}
/* the count's gap from the spinner, the same in each place it shows */
.follow-progress {
  margin-left: 6px;
}
.pending-watch {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}
/* the description on the left and the way into Learn on the right; on a phone the link
   takes its own line under the description instead */
.page-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 10px;
}
@media only screen and (max-width: 600px) {
  .page-head {
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
  }
}
/* the cards carry their own padding, so on a phone the page's fieldset gives up most of
   its own, the way the history page does */
@media only screen and (max-width: 500px) {
  fieldset {
    padding: 0.5rem 1rem;
  }
  legend {
    margin-left: 0.5rem;
  }
}
.learn-example {
  margin-top: 8px;
}
/* the example token's icon, drawn rather than fetched: a plain disc with its initials */
.example-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--color-primary);
  color: white;
  font-size: 0.7em;
  font-weight: 700;
  letter-spacing: 0.02em;
}
.example-token {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.example-card {
  margin-top: 8px;
}
.example-section {
  margin-top: 12px;
}
.example-section ul {
  margin: 4px 0 0 1.2em;
  padding: 0;
}
/* date, pill, detail, the way the card's history lays them out */
.example-link {
  display: grid;
  grid-template-columns: max-content max-content 1fr;
  gap: 4px 12px;
  align-items: center;
  margin-top: 6px;
}
.example-link .chain-kind {
  justify-self: start;
}
.chain-head {
  cursor: pointer;
  margin-top: 12px;
}
/* the chain drawn across the fieldset, scaling with it: the drawing carries no fixed sizes, so
   strokes and labels grow with the boxes rather than the picture stretching */
.chain-figure {
  margin: 8px 0 0;
}
.chain-figure svg {
  display: block;
  width: 100%;
  height: auto;
}
/* the identity's own output and the chain through it, told from the rest the way the standard's
   own figure tells them apart */
.chain-figure .chain-live {
  color: var(--color-primary);
}
.chain-figure figcaption {
  margin-top: 6px;
  font-size: 0.9em;
}
.page-nav {
  cursor: pointer;
  white-space: nowrap;
}
.page-nav:hover {
  text-decoration: underline;
}
.follow-head {
  cursor: pointer;
}
/* the list's heading with its search at the far end, on a line of its own where the page is narrow */
.follow-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.follow-search {
  width: 200px;
  margin: 0 0 0 auto;
  padding: 4px 10px;
}
@media (max-width: 480px) {
  .follow-search {
    flex-basis: 100%;
    width: 100%;
  }
}
/* above the list it turns on */
.follow-option + .follow-row, .follow-option + .description {
  margin-top: 10px;
}
/* sized and dropped like the info icon beside it, rather than centred on the line box */
.follow-head .chevron {
  font-size: 1.1em;
  vertical-align: -0.2em;
  margin-left: 4px;
}
.chevron {
  transition: transform 0.2s;
}
.chevron.open {
  transform: rotate(180deg);
}
</style>
