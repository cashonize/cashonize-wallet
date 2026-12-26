<script setup lang="ts">
  // One identity: what it is, where it lives, what it published, and the operations on it, all of
  // them the same spend of the authhead. Closed, it shows its states; open, the details and the
  // actions. Which form is open and what is running are the page's, handed to every card.
  import { computed, inject, ref, watch } from 'vue'
  import OwnAddressNote from 'src/components/general/OwnAddressNote.vue'
  import { identityActionStateKey, runIdentityAction, type CardAction, type Outcome } from './identityActions'
  import identityHistory from './identityHistory.vue'
  import { useStore } from 'src/stores/store'
  import { useIdentitiesStore } from 'src/stores/identitiesStore'
  import { useSettingsStore } from 'src/stores/settingsStore'
  import { useI18n } from 'vue-i18n'
  import { useWindowSize } from 'src/utils/composables'
  import InfoPopup from 'src/components/general/InfoPopup.vue'
  import TokenIcon from 'src/components/general/TokenIcon.vue'
  import publicationLocations from './publicationLocations.vue'
  import type { IdentityUpdate } from 'src/utils/tools/identityUpdates'
  import { useQuasar } from 'quasar'
  import { HDWallet } from '@cashonize/bch-wallet-lib'
  import { toTokenAddress } from 'src/utils/addressValidation'
  import HdAddressSelectDialog from 'src/components/general/hdAddressSelectDialog.vue'
  import {
    copyToClipboard,
    formatBch,
    formatRelativeTime,
    truncateHashForWidth,
    formatTokenAmountFromBigInt,
    formatTokenAmountWithSymbol,
    parseTokenAmountToBigInt,
  } from 'src/utils/utils'
  import { formatDecimal, toTypedAmount } from 'src/utils/numberFormat'
  import { confirmDialog, notifySending } from 'src/utils/txHelpers'
  import { validateRecipientAddress, validateTokenRecipientAddress } from 'src/utils/payments/recipientAddress'
  import {
    CASHTOKENS_STUDIO_URL,
    filledLocations,
    identityUtxoOf,
    identityOutput,
    locationBudgetLeft,
    reserveAddOutputs,
    transferOutputs,
    publicationOutput,
    type IdentityState,
  } from 'src/utils/tools/authchainIdentity'
  import {
    BCMR_GENERATOR_URL,
    BCMR_SCHEMA_URL,
    diffRegistries,
    fetchCandidateRegistry,
    fetchPublishedRegistry,
    isSupportedLocation,
    registryUrlOf,
    summarizeRegistry,
    type PublicationUriStatus,
    type RegistrySummary,
  } from 'src/utils/tools/registryFile'
  import { hexToBin, lockingBytecodeToCashAddress } from '@bitauth/libauth'
  import { TokenSendRequest } from '@cashonize/bch-wallet-lib'
  import { outpointOf } from 'src/utils/wallet/reservedUtxos'
  import { maxTokenSupply } from 'src/utils/tools/tokenCreation'

  const props = defineProps<{
    identity: IdentityState,
    removable: boolean, // a followed identity is not listed, so there is nothing to remove it from
    expanded: boolean,
    foundAutomatically: boolean,
    checkingPublication: boolean, // the page's check of the listed identities' publications is due or running
    updates?: IdentityUpdate[] | undefined, // what changed since last seen, while the update notices are on
  }>()
  const emit = defineEmits<{ toggle: [] }>()
  const actionState = inject(identityActionStateKey)
  if (!actionState) throw new Error('identityCard is used outside the identities page')
  const { openAction, runningAction } = actionState

  const store = useStore()
  const identitiesStore = useIdentitiesStore()
  const settingsStore = useSettingsStore()
  const { t } = useI18n()

  const bchOf = (satoshis: bigint) => formatBch(satoshis, store.network);
  const { width } = useWindowSize();
  const shortHash = (hash: string) => truncateHashForWidth(hash, width.value);
  const identityMetadata = computed(() => store.bcmrRegistries?.[props.identity.category]);
  const identityName = computed(() => identityMetadata.value?.name);
  const identityIconUrl = computed(() => {
    if (settingsStore.disableTokenIcons) return undefined;
    return store.tokenIconUrl(props.identity.category);
  });

  // the token list narrows itself to a pending search on arrival, the way a token request opens it
  function openInTokenList(category: string) {
    store.pendingTokenSearch = category;
    store.changeView(2);
  }

  // Where the identity output sits, as the chain has it: an address when the locking bytecode has
  // one, the raw script otherwise. A guarded identity's is its covenant address, in the token-aware
  // form since the output carries a token. A burned one sits nowhere, which its status says.
  const location = computed((): { kind: 'address' | 'script'; text: string } | undefined => {
    const lockingBytecode = props.identity.identityOutput?.lockingBytecode;
    if (!lockingBytecode || props.identity.status === 'burned') return undefined;
    const decoded = lockingBytecodeToCashAddress({
      bytecode: hexToBin(lockingBytecode),
      prefix: store.wallet.networkPrefix,
      tokenSupport: props.identity.guardedBy !== undefined,
    });
    if (typeof decoded === 'string') return { kind: 'script', text: lockingBytecode };
    return { kind: 'address', text: decoded.address };
  });

  // what the identity output holds in BCH: the coin's own word when it is here, the chain's otherwise
  const identityValue = computed(() => identityUtxoOf(props.identity)?.satoshis);

  // What the identity output carries alongside the authority to update the metadata: a token
  // supply held back from circulation, an NFT that mints the category's tokens, or both at once
  const carries = computed(() => {
    const token = identityUtxoOf(props.identity)?.token;
    if (!token) return undefined;
    const lines: string[] = [];
    // A genesis of the largest amount a category can hold is the AuthGuard standard's mark for a
    // supply with no ceiling, which Studio mints for every token: the reserve is then nineteen
    // digits on every card, so it is named rather than counted
    if (props.identity.genesisSupply === maxTokenSupply) {
      lines.push(t('identities.reserve.supplyOpenEnded'));
    } else if (token.amount) {
      const amount = formatTokenAmountWithSymbol(token.amount, amountMetadata.value);
      lines.push(t('identities.reserve.supply', { amount }));
    }
    if (token.nft?.capability === 'minting') lines.push(t('identities.reserve.mintingNft'));
    // a guarded identity's plain NFT is the reserve marker riding on the covenant output, which
    // is nothing the holder acts on; the AuthKey line above names the NFT that matters
    else if (token.nft && !props.identity.guardedBy) lines.push(t('identities.reserve.nft'));
    return lines;
  });
  const carriesLine = computed(() => carries.value?.join(' · '));
  // What has left an uncapped reserve, which is the issuance so far: a fact about the token
  // rather than about the output, so it has its own line and stays out of the transfer's summary
  const issuedLine = computed(() => {
    const token = identityUtxoOf(props.identity)?.token;
    if (!token || props.identity.genesisSupply !== maxTokenSupply) return undefined;
    const issued = maxTokenSupply - token.amount;
    if (issued <= 0n) return undefined;
    return t('identities.reserve.issued', { amount: formatTokenAmountWithSymbol(issued, amountMetadata.value) });
  });

  // When the latest publication was mined: the chain's date, unlike the registry's own timestamp,
  // absolute like the history's dates, with the relative time on hover for freshness at a glance
  const publicationDate = computed(() => {
    const timestamp = props.identity.publication?.timestamp;
    return timestamp ? new Date(timestamp * 1000).toLocaleDateString() : t('identities.publication.unconfirmed');
  });
  const publicationTimeAgo = computed(() => {
    const timestamp = props.identity.publication?.timestamp;
    return timestamp ? formatRelativeTime(timestamp) : undefined;
  });

  // The fungible supply the genesis made, which the reserve is read against and which never
  // changes: a fact about the token rather than the output, so it shows once the card is open
  const genesisSupplyLine = computed(() => {
    const supply = props.identity.genesisSupply;
    if (!supply) return undefined;
    if (supply === maxTokenSupply) return t('identities.reserve.genesisSupplyOpenEnded');
    const amount = formatTokenAmountWithSymbol(supply, amountMetadata.value);
    return t('identities.reserve.genesisSupply', { amount });
  });

  const tokenDecimals = computed(() => store.getTokenDecimals(props.identity.category));
  // amounts are shown in the decimals the forms read them in, remembered ones included
  const amountMetadata = computed(() => ({ token: { decimals: tokenDecimals.value, symbol: identityMetadata.value?.token?.symbol } }));
  // only the identity's own category is its reserve: output 0 can carry any token
  const reserve = computed(() => {
    const token = identityUtxoOf(props.identity)?.token;
    return token?.category === props.identity.category ? token.amount ?? 0n : 0n;
  });
  // the typed form for the Max button, since an amount field takes no grouping; every amount the
  // card only shows is grouped and carries its symbol
  const reserveInput = computed(() => {
    if (tokenDecimals.value === undefined) return "";
    return toTypedAmount(formatTokenAmountFromBigInt(reserve.value, tokenDecimals.value));
  });
  const reserveDisplay = computed(() => formatTokenAmountWithSymbol(reserve.value, amountMetadata.value));

  // each amount read in the decimals it was shown in then, which a publication between can change
  const reserveAmount = (amount: string | undefined, decimals: number | undefined) => {
    const metadata = identityMetadata.value;
    const shownIn = decimals === undefined || !metadata ? metadata : { ...metadata, token: { ...metadata.token, decimals } };
    return formatTokenAmountWithSymbol(BigInt(amount ?? '0'), shownIn);
  };
  function updateLine(update: IdentityUpdate) {
    if (update.kind === 'reserve') {
      const from = reserveAmount(update.from, update.fromDecimals);
      const to = reserveAmount(update.to, update.toDecimals);
      return t('identities.updates.reserve', { from, to });
    }
    if (update.kind === 'nft') {
      return t('identities.updates.nft', {
        from: t(`identities.updates.nftKind.${update.from || 'absent'}`),
        to: t(`identities.updates.nftKind.${update.to || 'absent'}`),
      });
    }
    if (update.kind === 'metadata') {
      // found while it waited in the mempool: dated once the resolve has it mined
      const publication = props.identity.publication;
      const publishedAt = update.publishedAt ?? (publication?.hash === update.to ? publication?.timestamp : undefined);
      if (!publishedAt) return t('identities.updates.metadataUnconfirmed');
      return t('identities.updates.metadata', { date: new Date(publishedAt * 1000).toLocaleDateString() });
    }
    return t(`identities.updates.${update.kind}`);
  }

  // An IPFS CID cannot serve content other than its own, so a mismatch there says something
  // different from an edited file at an HTTPS location
  function uriStatusText(uri: string, status: PublicationUriStatus) {
    if (status !== 'changed') return t(`identities.publication.status.${status}`);
    return uri.startsWith('ipfs://')
      ? t('identities.publication.status.changedIpfs')
      : t('identities.publication.status.changed');
  }

  // A location as a kind and a short form, the full one being the link: a CID read by no one in
  // full, and the host being what says who serves an HTTPS file. Another scheme, which another
  // wallet can publish, is shown as published.
  function locationDisplay(uri: string) {
    if (!isSupportedLocation(uri)) return { kind: undefined, shortUri: uri };
    const kind = uri.startsWith('ipfs://') ? 'IPFS' : 'HTTPS';
    const location = uri.replace(/^(ipfs|https):\/\//, '');
    const slash = location.indexOf('/');
    let head = location;
    let tail = '';
    if (slash !== -1) {
      head = location.slice(0, slash);
      tail = slash === location.length - 1 ? '/' : '/...';
    }
    // a malformed location's first part can be shorter than the truncated form
    const shortHead = shortHash(head);
    if (kind === 'IPFS' && shortHead.length < head.length) head = shortHead;
    return { kind, shortUri: head + tail };
  }

  // One row per published location: the location as published, where it is actually fetched from,
  // and what fetching it found once the check has run. A closed card shows the badges, an open one the rows.
  const publicationRows = computed(() => {
    const statuses = identitiesStore.publicationChecks[props.identity.category];
    return (props.identity.publication?.uris ?? []).map((uri, index) => {
      const status = statuses?.[index];
      return {
        uri,
        ...locationDisplay(uri),
        url: registryUrlOf(uri, settingsStore.ipfsGateway),
        status,
        statusText: status ? uriStatusText(uri, status) : undefined,
      };
    });
  });

  // One publication is one file at several locations, so the closed card says one thing about it
  // rather than a badge each: what the publisher has to act on outranks what only reports. A
  // restricted gateway sits on every Studio publication and can never verify, so it is not
  // counted at all, and is the answer only when there is nothing else to say.
  const summaryOrder: PublicationUriStatus[] = ['changed', 'verified', 'unreachable'];
  const publicationSummary = computed(() => {
    const rows = publicationRows.value.filter(row => row.status);
    if (!rows.length) return undefined;
    const reachable = rows.filter(row => row.status !== 'restricted');
    const status = summaryOrder.find(candidate => reachable.some(row => row.status === candidate)) ?? 'restricted';
    return { status, text: t(`identities.publication.summary.${status}`) };
  });

  // Held in the badge's place until the check answers, so the card does not grow when it does;
  // a followed identity's publication is never checked, so it holds no place
  const publicationPending = computed(() =>
    props.removable && !!props.identity.publication && !publicationSummary.value && props.checkingPublication
  );

  // A location that did not answer may answer next time, and a restricted gateway is not the
  // publication's problem: neither is the publisher's to act on, so neither reads as a fault.
  function badgeTone(status: PublicationUriStatus) {
    return status === 'verified' || status === 'changed' ? status : 'muted';
  }

  // A location serving something other than what was published is not just a warning on an
  // identity this wallet can act on: it is the state the publish flow exists to resolve
  const hasDrifted = computed(() => {
    if (!props.identity.authUtxo) return false;
    return (identitiesStore.publicationChecks[props.identity.category] ?? []).some(status => status === 'changed');
  });

  // The forms, one open at a time across the list, which is why which one is open is the page's
  const isOpen = (action: CardAction) =>
    openAction.value?.category === props.identity.category && openAction.value.action === action;
  // The three panels in the action row open one at a time on a card: a form closes the history,
  // and the history closes this card's form. Only the forms are exclusive across the list.
  function toggleAction(action: CardAction) {
    historyOpen.value = false;
    openAction.value = isOpen(action) ? undefined : { category: props.identity.category, action };
  }

  const publishUris = ref<string[]>([]);
  const currentRegistry = ref<RegistrySummary | undefined>(undefined);
  const issueAmount = ref("");
  const issueDestination = ref("");
  const $q = useQuasar();
  const isHdWallet = computed(() => store._wallet instanceof HDWallet);
  function pickIssueDestination() {
    if (!isHdWallet.value) {
      issueDestination.value = store.currentTokenDepositAddress;
      return;
    }
    $q.dialog({
      component: HdAddressSelectDialog,
      componentProps: {
        title: t('requestPayment.selectAddress'),
        hint: t('identities.reserve.issue.selectAddressHint'),
        allowChangeAddresses: false,
      },
    }).onOk((address: string) => {
      issueDestination.value = toTokenAddress(address);
    });
  }
  const addToReserveAmount = ref("");
  const destination = ref("");
  const keyDestination = ref("");
  // whether a transfer takes the reserve and minting NFT with it; staying is the default
  const transferTokensAlong = ref(false);

  // A form opens fresh, whether this card opened it or the page landed on it
  watch(() => (openAction.value?.category === props.identity.category ? openAction.value.action : undefined), async action => {
    if (!action) return;
    const publication = props.identity.publication;
    // the common update changes what the locations serve, not the locations themselves; a CID
    // is the content, so its slot is left open for the new one
    publishUris.value = publication?.uris.length
      ? publication.uris.map(uri => uri.startsWith("ipfs://") ? "" : uri)
      : [""];
    issueAmount.value = "";
    issueDestination.value = "";
    addToReserveAmount.value = "";
    destination.value = "";
    keyDestination.value = "";
    transferTokensAlong.value = false;
    currentRegistry.value = undefined;
    if (action === 'issue' || action === 'addToReserve') store.retryTokenMetadata(props.identity.category);
    if (action !== 'publish' || !publication) return;
    // read what is published now, so the update can say what it changes
    const published = await fetchPublishedRegistry(publication.uris, settingsStore.ipfsGateway);
    if (!published || !isOpen('publish')) return;
    currentRegistry.value = summarizeRegistry(published, props.identity.category);
  }, { immediate: true });

  const filledUris = computed(() => filledLocations(publishUris.value));
  const publicationBytesLeft = computed(() => locationBudgetLeft(filledUris.value));

  const busy = computed(() => runningAction.value !== undefined);
  async function runAction(action: CardAction, operate: () => Promise<Outcome | void>) {
    await runIdentityAction(runningAction, action, operate, () => { openAction.value = undefined; });
  }

  // Everything the publisher should see before signing: the wallet fetched what the locations
  // serve now, hashed it, and reads out of it what holders will be told changed.
  function publishConfirmMessage(candidateSummary: RegistrySummary, hash: string, uris: string[]) {
    const lines = [t('identities.publish.confirm.message', { hash })];
    lines.push(...uris);
    if (hash === props.identity.publication?.hash) lines.push(t('identities.publish.confirm.sameFile'));
    if (currentRegistry.value) {
      const diff = diffRegistries(currentRegistry.value, candidateSummary);
      for (const change of diff.changed) {
        lines.push(t('identities.publish.confirm.changed', {
          field: t(`identities.publish.fields.${change.field}`),
          from: change.from || t('identities.publish.confirm.empty'),
          to: change.to || t('identities.publish.confirm.empty'),
        }));
      }
      if (diff.droppedSnapshots.length) {
        lines.push(t('identities.publish.confirm.droppedSnapshots', diff.droppedSnapshots.length));
      }
    }
    return lines.join('\n');
  }

  async function publishUpdate() {
    const authUtxo = props.identity.authUtxo;
    if (!authUtxo) return;
    await runAction('publish', async () => {
      // the locations stay editable during the fetch, so the hash is published
      // with the ones it was fetched from
      const uris = [...filledUris.value];
      if (!uris.length) throw new Error(t('identities.publish.errors.noUris'));
      if (publicationBytesLeft.value < 0) throw new Error(t('identities.publish.errors.tooLarge'));
      const candidate = await fetchCandidateRegistry(uris, settingsStore.ipfsGateway);
      const candidateSummary = summarizeRegistry(candidate.content, props.identity.category);
      if (!candidateSummary) throw new Error(t('identities.publish.errors.noIdentity'));

      const confirmed = await confirmDialog(
        t('identities.publish.confirm.title'),
        publishConfirmMessage(candidateSummary, candidate.hash, uris),
        t('identities.publish.confirm.button')
      );
      if (!confirmed) return;

      notifySending();
      const { txId } = await store.spend.spendAuthUtxo(authUtxo, [
        identityOutput(authUtxo, store.walletAddresses()),
        publicationOutput(candidate.hash, uris),
      ]);
      return { txId, message: t('identities.publish.done'), title: t('identities.publish.doneTitle') };
    });
  }

  async function issueFromReserve() {
    const authUtxo = props.identity.authUtxo;
    if (!authUtxo?.token) return;
    await runAction('issue', async () => {
      const decimals = tokenDecimals.value;
      if (decimals === undefined) throw new Error(t('tokenItem.errors.decimalsUnknown'));
      const amount = parseTokenAmountToBigInt(issueAmount.value, decimals);
      if (amount > reserve.value) throw new Error(t('identities.reserve.errors.overReserve'));
      const address = validateTokenRecipientAddress(issueDestination.value, store.wallet.networkPrefix);
      const confirmed = await confirmDialog(
        t('identities.reserve.issue.confirmTitle'),
        t('identities.reserve.issue.confirmMessage', { amount: formatTokenAmountWithSymbol(amount, amountMetadata.value), address }),
        t('identities.reserve.issue.confirmButton')
      );
      if (!confirmed) return;
      notifySending();
      // issuing the whole reserve leaves nothing for a token output to carry, which the identity
      // output turns into the emptied layout on its own
      const { txId } = await store.spend.spendAuthUtxo(authUtxo, [
        identityOutput(authUtxo, store.walletAddresses(), reserve.value - amount),
        new TokenSendRequest({ cashaddr: address, category: props.identity.category, amount }),
      ]);
      return { txId, message: t('identities.reserve.issue.done', { address }), title: t('identities.reserve.issue.doneTitle') };
    });
  }

  async function addToReserve() {
    const authUtxo = props.identity.authUtxo;
    if (!authUtxo?.token) return;
    await runAction('addToReserve', async () => {
      const decimals = tokenDecimals.value;
      if (decimals === undefined) throw new Error(t('tokenItem.errors.decimalsUnknown'));
      const amount = parseTokenAmountToBigInt(addToReserveAmount.value, decimals);
      // fungible coins only: one carrying an NFT beside its amount is not what the reserve takes in
      const categoryUtxos = (store.spendableUtxos ?? []).filter(
        utxo => utxo.token?.category === props.identity.category && utxo.token.amount && !utxo.token.nft
      );
      const available = categoryUtxos.reduce((total, utxo) => total + (utxo.token?.amount ?? 0n), 0n);
      if (amount > available) throw new Error(t('identities.reserve.errors.overBalance'));
      const confirmed = await confirmDialog(
        t('identities.reserve.add.confirmTitle'),
        t('identities.reserve.add.confirmMessage', { amount: formatTokenAmountWithSymbol(amount, amountMetadata.value) }),
        t('identities.reserve.add.confirmButton')
      );
      if (!confirmed) return;
      notifySending();
      const { txId } = await store.spend.spendAuthUtxo(
        authUtxo,
        reserveAddOutputs(authUtxo, store.walletAddresses(), amount),
        categoryUtxos,
      );
      return { txId, message: t('identities.reserve.add.done'), title: t('identities.reserve.add.doneTitle') };
    });
  }

  // The authchain continues at output 0 of the destination. A BCH-only authhead goes as one UTXO
  // (recipient gets it minus the fee); one carrying tokens needs a second output for what stays.
  async function transferIdentity() {
    const authUtxo = props.identity.authUtxo;
    if (!authUtxo) return;
    await runAction('transfer', async () => {
      const tokensGoAlong = Boolean(authUtxo.token) && transferTokensAlong.value;
      const address = tokensGoAlong
        ? validateTokenRecipientAddress(destination.value, store.wallet.networkPrefix)
        : validateRecipientAddress(destination.value, store.wallet.networkPrefix);
      const details = { amount: bchOf(authUtxo.satoshis), address, carries: carriesLine.value };
      let confirmMessage = t('identities.transfer.confirmMessage', details);
      if (authUtxo.token) {
        confirmMessage = tokensGoAlong
          ? t('identities.transfer.confirmMessageAlong', details)
          : t('identities.transfer.confirmMessageKeep', details);
      }
      const confirmed = await confirmDialog(
        t('identities.transfer.confirmTitle'), confirmMessage, t('identities.transfer.confirmButton')
      );
      if (!confirmed) return;
      notifySending();
      const { txId } = authUtxo.token
        ? await store.spend.spendAuthUtxo(authUtxo, transferOutputs(authUtxo, address, store.walletAddresses(), tokensGoAlong))
        : await store.spend.sendUtxo(authUtxo, address);
      // A transfer to one of this wallet's own addresses is a key rotation: the identity stays
      // listed and its new UTXO held back. To anyone else, it is now theirs to update. Decided by
      // the destination rather than by the wallet's view, which can trail its own broadcast.
      if (txId !== undefined && store.ownsAddress(address)) {
        await identitiesStore.listCreatedIdentity(props.identity.category, txId);
      } else {
        await identitiesStore.removeIdentity(props.identity.category, 'transferred');
      }
      return { txId, message: t('identities.transfer.done', { address }), title: t('identities.transfer.doneTitle') };
    });
  }

  // The AuthKey is an ordinary NFT and moves as one; what makes this different is what goes with it.
  async function transferKey() {
    const authKeyUtxo = props.identity.authKeyUtxo;
    const key = authKeyUtxo?.token;
    const nft = key?.nft;
    if (!authKeyUtxo || !key || !nft) return;
    await runAction('transferKey', async () => {
      const address = validateTokenRecipientAddress(keyDestination.value, store.wallet.networkPrefix);
      store.checkTokenUtxosSpendable([authKeyUtxo]);
      const guardedByKey = (identitiesStore.identities ?? []).filter(
        listed => listed.authKeyUtxo && outpointOf(listed.authKeyUtxo) === outpointOf(authKeyUtxo)
      );
      const confirmed = await confirmDialog(
        t('identities.key.confirmTitle'),
        t('identities.key.confirmMessage', { count: guardedByKey.length, address }),
        t('identities.key.confirmButton'),
        'red'
      );
      if (!confirmed) return;
      notifySending();
      const { txId } = await store.spend.send([
        new TokenSendRequest({
          cashaddr: address,
          category: key.category,
          amount: 0n,
          nft: { commitment: nft.commitment, capability: nft.capability },
        }),
      ], [authKeyUtxo], async () => {
        await store.updateWalletUtxos();
        await identitiesStore.refreshIdentities();
      });
      return { txId, message: t('identities.key.done', { address }), title: t('identities.key.doneTitle') };
    });
  }

  // Removing a held identity releases its UTXO to coin selection, so the confirm is red the way
  // the AuthKey transfer's is; removing a watched one only stops watching it
  async function removeIdentity() {
    await runAction('remove', async () => {
      const held = props.identity.status === 'held';
      const confirmed = await confirmDialog(
        t('identities.remove.title'),
        held ? t('identities.remove.messageHeld') : t('identities.remove.message'),
        t('identities.remove.button'),
        held ? 'red' : 'primary'
      );
      if (confirmed) await identitiesStore.removeIdentity(props.identity.category);
    });
  }

  // Why the wallet listed this without being asked. An identity in a covenant reached the list
  // through the AuthKey this wallet holds, which is the whole of what is here of it.
  const foundHelp = computed(() => props.identity.status === 'heldViaKey'
    ? t('identities.detected.foundViaKeyHelp')
    : t('identities.detected.foundAutomaticallyHelp'));

  // The history is a view among the card's actions, opened and closed the way the token item's
  // info panel is. Closing the card closes it.
  const historyOpen = ref(false);
  watch(() => props.expanded, expanded => {
    if (!expanded) historyOpen.value = false;
  });
  function toggleHistory() {
    historyOpen.value = !historyOpen.value;
    if (historyOpen.value && openAction.value?.category === props.identity.category) openAction.value = undefined;
  }
  // the label carries the chain's length when the resolve already holds it
  const historyLabel = computed(() => {
    const length = props.identity.chainLength;
    return length ? t('identities.history.actionCount', { count: length }) : t('identities.history.action');
  });
</script>

<template>
  <div class="section identity-card">
    <div class="identity-header">
      <TokenIcon :token-id="identity.category" :icon-url="identityIconUrl" :size="40" />
      <div class="identity-title">
        <div>
          {{ identityName ?? t('identities.unnamedIdentity') }}
          <InfoPopup v-if="foundAutomatically" class="badge-popup">
            <template #trigger>
              <span class="identity-badge">{{ t('identities.detected.foundAutomatically') }}</span>
            </template>
            <div style="max-width: 300px;">{{ foundHelp }}</div>
          </InfoPopup>
        </div>
        <!-- the copy region is the hash alone, so a tap that misses it lands on nothing -->
        <div class="identity-authbase">
          <span class="description">{{ t('identities.authbaseLabel') }}</span>
          <button type="button" class="plain-button copy-target" :title="identity.category" @click="copyToClipboard(identity.category)">
            <span class="mono">{{ shortHash(identity.category) }}<img class="copyIcon" src="images/copyGrey.svg"></span>
          </button>
        </div>
      </div>
      <span class="identity-state">
        <InfoPopup>
          <template #trigger>
            <span class="identity-status info-popup-text-trigger" :class="identity.status">
              <q-icon v-if="identity.authUtxo" name="lock" size="15px" />
              {{ t('identities.status.' + identity.status) }}
            </span>
          </template>
          <div style="max-width: 300px;">{{ t('identities.statusHelp.' + identity.status) }}</div>
          <div v-if="identity.unresolvedReason" class="info-popup-note" style="max-width: 300px;">
            {{ identity.unresolvedReason }} {{ t('identities.unresolvedHint') }}
          </div>
        </InfoPopup>
      </span>
      <button type="button" class="plain-button chevron" :aria-expanded="expanded" :aria-label="t('identities.details')" @click="emit('toggle')">
        <q-icon name="expand_more" class="chevron-icon" :class="{ open: expanded }" />
      </button>
    </div>

    <div v-if="carriesLine">{{ carriesLine }}</div>
    <div v-if="issuedLine">{{ issuedLine }}</div>
    <div v-if="!expanded && (updates?.length || publicationPending || publicationSummary)" class="publication-badge-row">
      <button v-if="updates?.length" type="button" class="plain-button publication-badge update-badge" @click="emit('toggle')">
        {{ t('identities.updates.badge', updates.length) }}
      </button>
      <span v-if="publicationPending" class="publication-badge muted checking">{{ t('identities.publication.checking') }}</span>
      <InfoPopup v-else-if="publicationSummary">
        <template #trigger>
          <span class="publication-badge" :class="badgeTone(publicationSummary.status)">{{ publicationSummary.text }}</span>
        </template>
        <div style="max-width: 300px;">{{ t('identities.publication.statusHelp.' + publicationSummary.status) }}</div>
      </InfoPopup>
    </div>

    <template v-if="expanded">
    <div v-if="updates?.length" class="section update-list">
      <div>{{ t('identities.updates.title') }}</div>
      <ul>
        <li v-for="(update, index) in updates" :key="index">
          {{ updateLine(update) }}
          <div v-if="update.moved" class="description">{{ t('identities.updates.alsoMoved') }}</div>
        </li>
      </ul>
      <button type="button" class="mark-seen" @click="identitiesStore.markUpdatesSeen(identity.category)">
        {{ t('identities.updates.markSeen') }}
      </button>
    </div>
    <div v-if="genesisSupplyLine">
      {{ genesisSupplyLine }}
      <InfoPopup v-if="identity.genesisSupply === maxTokenSupply">
        <div style="max-width: 300px;">{{ t('identities.reserve.openEndedHelp', { max: formatDecimal(maxTokenSupply) }) }}</div>
      </InfoPopup>
    </div>
    <button
      v-if="identity.authheadTxid"
      type="button"
      class="plain-button copy-target"
      :title="`${identity.authheadTxid}:0`"
      @click="copyToClipboard(`${identity.authheadTxid}:0`)"
    >
      <span class="description">{{ t('identities.authheadLabel') }}</span>
      <span class="mono">{{ shortHash(identity.authheadTxid) }}:0<img class="copyIcon" src="images/copyGrey.svg"></span>
    </button>
    <div v-if="identityValue !== undefined">
      {{ t('identities.authheadAmount', { amount: bchOf(identityValue) }) }}
    </div>
    <div v-if="location" class="location-line">
      <span class="description">
        {{ t(location.kind === 'script' ? 'identities.locationScriptLabel' : 'identities.locationLabel') }}
        <InfoPopup v-if="identity.guardedBy">
          <div style="max-width: 300px;">{{ t('identities.key.guardHelp') }}</div>
        </InfoPopup>
      </span>
      <button type="button" class="plain-button copy-target mono" :title="location.text" @click="copyToClipboard(location.text)">
        {{ shortHash(location.text) }}<img class="copyIcon" src="images/copyGrey.svg">
      </button>
    </div>
    <!-- shown whether or not the AuthKey is here: a watched identity's says which NFT would give control -->
    <button
      v-if="identity.guardedBy"
      type="button"
      class="plain-button copy-target"
      :title="identity.guardedBy"
      @click="copyToClipboard(identity.guardedBy)"
    >
      <span class="description">{{ t('identities.key.categoryLabel') }}</span>
      <span class="mono">{{ shortHash(identity.guardedBy) }}<img class="copyIcon" src="images/copyGrey.svg"></span>
    </button>

    <div class="section">
      <div>
        {{ t('identities.publication.title') }}
        <span v-if="identity.publication" class="description" :title="publicationTimeAgo">· {{ publicationDate }}</span>
      </div>
      <div v-if="!identity.publication" class="info-box" style="margin-top: 6px;">
        <img class="warning-box-icon" :src="settingsStore.darkMode ? 'images/infoLightGrey.svg' : 'images/info.svg'" width="20" height="20">
        <div>{{ t('identities.publication.none') }}</div>
      </div>
      <template v-else>
        <div class="publication-locations">
          <div v-for="row in publicationRows" :key="row.uri" class="publication-uri">
            <span v-if="row.kind" class="location-kind">{{ row.kind }}</span>
            <!-- the link opens the location, so copying the full one shortened here is the icon's -->
            <span>
              <a :href="row.url" target="_blank" class="mono" :title="row.uri">{{ row.shortUri }}</a>
              <button type="button" class="plain-button" :title="t('identities.publication.copyLocation')" :aria-label="t('identities.publication.copyLocation')" @click="copyToClipboard(row.uri)">
                <img class="copyIcon" src="images/copyGrey.svg" alt="">
              </button>
            </span>
            <InfoPopup v-if="row.status">
              <template #trigger>
                <span class="publication-badge" :class="badgeTone(row.status)">{{ row.statusText }}</span>
              </template>
              <div style="max-width: 300px;">{{ t('identities.publication.statusHelp.' + row.status) }}</div>
              <div v-if="row.status === 'changed'" class="info-popup-note" style="max-width: 300px;">
                {{ t('identities.publication.statusHelp.changedNote') }}
              </div>
            </InfoPopup>
            <span v-else-if="removable && checkingPublication" class="publication-badge muted checking">{{ t('identities.publication.checking') }}</span>
          </div>
        </div>
        <button type="button" class="plain-button copy-target" :title="identity.publication.hash" @click="copyToClipboard(identity.publication.hash)">
          <span class="description">{{ t('identities.publication.hash') }}</span>
          <span class="mono">{{ shortHash(identity.publication.hash) }}<img class="copyIcon" src="images/copyGrey.svg"></span>
        </button>
        <div v-if="hasDrifted" class="description" style="margin-top: 6px;">
          <i18n-t keypath="identities.publication.driftedPrompt" tag="span">
            <template #link>
              <button type="button" class="plain-button action-link" @click="toggleAction('publish')">{{ t('identities.publication.driftedLink') }}</button>
            </template>
          </i18n-t>
        </div>
      </template>
    </div>

    <!-- the menu stays on the first line whatever the actions wrap to -->
    <div class="actionBar identity-action-row">
      <div class="identity-actions">
        <template v-if="identity.authUtxo">
          <button type="button" class="plain-button" :aria-expanded="isOpen('publish')" @click="toggleAction('publish')">
            <img class="icon" :src="settingsStore.darkMode? 'images/publishLightGrey.svg' : 'images/publish.svg'">
            {{ t('identities.publish.action') }}
          </button>
          <!-- a reserve needs fungible supply, which the genesis decides, not what the wallet holds today -->
          <button v-if="identity.fungibleSupply && reserve > 0n" type="button" class="plain-button" :aria-expanded="isOpen('issue')" @click="toggleAction('issue')">
            <img class="icon" :src="settingsStore.darkMode? 'images/minus-square-lightGrey.svg' : 'images/minus-square.svg'">
            {{ t('identities.reserve.issue.action') }}
          </button>
          <button type="button" class="plain-button" :aria-expanded="isOpen('transfer')" @click="toggleAction('transfer')">
            <img class="icon" :src="settingsStore.darkMode? 'images/sendLightGrey.svg' : 'images/send.svg'">
            {{ t('identities.transfer.action') }}
          </button>
        </template>
        <template v-if="identity.status === 'heldViaKey' && CASHTOKENS_STUDIO_URL[store.network]">
          <a :href="CASHTOKENS_STUDIO_URL[store.network]" target="_blank" style="white-space: nowrap;">
            <!-- a material glyph is padded inside its 24 unit box, so it needs the larger size to
                 draw level with the Feather icons beside it -->
            <q-icon name="open_in_new" size="20px" />
            {{ t('identities.key.manageOnStudio') }}
          </a>
          <button type="button" class="plain-button" :aria-expanded="isOpen('transferKey')" @click="toggleAction('transferKey')">
            <img class="icon" :src="settingsStore.darkMode? 'images/sendLightGrey.svg' : 'images/send.svg'">
            {{ t('identities.key.action') }}
          </button>
        </template>
        <button type="button" class="plain-button" :aria-expanded="historyOpen" @click="toggleHistory()">
          <q-icon name="history" size="20px" />
          {{ historyLabel }}
        </button>
      </div>
      <button type="button" class="plain-button identity-menu-trigger" aria-haspopup="menu" :aria-label="t('addressManagement.moreActions')">
        <q-icon name="more_vert" size="22px" />
        <q-menu anchor="bottom right" self="top right">
          <q-list dense>
            <q-item
              v-if="identity.authUtxo?.token?.category === identity.category && identity.fungibleSupply"
              clickable
              v-close-popup
              @click="toggleAction('addToReserve')"
            >
              <q-item-section avatar><q-icon name="add_circle" size="18px" /></q-item-section>
              <q-item-section>{{ t('identities.reserve.add.action') }}</q-item-section>
            </q-item>
            <!-- the token's row is where minting and sending happen; the row links back here -->
            <q-item v-if="identity.authUtxo?.token" clickable v-close-popup @click="openInTokenList(identity.category)">
              <q-item-section avatar><q-icon name="view_list" size="18px" /></q-item-section>
              <q-item-section>{{ t('identities.reserve.tokenListLink') }}</q-item-section>
            </q-item>
            <q-item clickable v-close-popup :href="`https://tokenexplorer.cash/?tokenId=${identity.category}`" target="_blank">
              <q-item-section avatar><q-icon name="open_in_new" size="18px" /></q-item-section>
              <q-item-section>{{ t('tokenItem.info.seeDetailsOnExplorer') }}</q-item-section>
            </q-item>
            <!-- an identity held through an AuthKey comes back from it on the next resolve, so the AuthKey is transferred instead -->
            <q-item
              v-if="removable && identity.status !== 'heldViaKey'"
              clickable
              :disable="!identitiesStore.canRemove(identity)"
              v-close-popup="identitiesStore.canRemove(identity)"
              @click="removeIdentity()"
            >
              <q-item-section avatar><q-icon name="delete" size="18px" /></q-item-section>
              <q-item-section>
                <q-item-label>{{ t('identities.remove.button') }}</q-item-label>
                <q-item-label v-if="!identitiesStore.canRemove(identity)" caption>{{ t('identities.remove.unresolved') }}</q-item-label>
              </q-item-section>
            </q-item>
          </q-list>
        </q-menu>
      </button>
    </div>

    <div v-if="isOpen('publish')" class="section">
      <ol class="walkthrough">
        <li>
          <q-icon name="edit" size="18px" />
          <i18n-t v-if="identity.isToken === false" keypath="identities.publish.steps.authorAdvanced" tag="span">
            <template #generator>
              <a :href="BCMR_GENERATOR_URL" target="_blank">BCMR generator</a>
            </template>
          </i18n-t>
          <i18n-t v-else keypath="identities.publish.steps.author" tag="span">
            <template #generator>
              <a :href="BCMR_GENERATOR_URL" target="_blank">BCMR generator</a>
            </template>
          </i18n-t>
          <InfoPopup>
            <div style="max-width: 300px;">
              <i18n-t keypath="identities.publish.generatorHelp" tag="span">
                <template #schema>
                  <a :href="BCMR_SCHEMA_URL" target="_blank">{{ t('identities.publish.generatorHelpSchema') }}</a>
                </template>
              </i18n-t>
            </div>
          </InfoPopup>
        </li>
        <li>
          <q-icon name="archive" size="18px" />
          <span>{{ t('identities.publish.steps.host') }}</span>
        </li>
        <li>
          <q-icon name="send" size="18px" />
          <span>{{ t('identities.publish.steps.publish') }}</span>
        </li>
      </ol>
      <div class="description" style="margin-top: 4px;">{{ t('identities.publish.locationsHint') }}</div>
      <publicationLocations v-model="publishUris" />
      <input
        @click="publishUpdate()"
        type="button"
        class="primaryButton"
        :value="runningAction === 'publish' ? t('identities.publish.publishingButton') : t('identities.publish.button')"
        :disabled="busy || !filledUris.length || publicationBytesLeft < 0"
        style="margin-top: 10px;"
      >
    </div>

    <div v-if="isOpen('issue')" class="section">
      <div class="description">{{ t('identities.reserve.issue.hint', { amount: reserveDisplay }) }}</div>
      <div v-if="tokenDecimals === undefined" style="color: red;">{{ t('tokenItem.errors.decimalsUnknown') }}</div>
      <div class="issue-amount">
        <input v-model="issueAmount" inputmode="decimal" :placeholder="t('identities.reserve.issue.amountPlaceholder')">
        <button @click="issueAmount = reserveInput">{{ t('tokenItem.actions.max') }}</button>
      </div>
      <div class="issue-amount">
        <input v-model="issueDestination" :placeholder="t('identities.reserve.issue.destinationPlaceholder')">
        <button
          type="button"
          class="pick-address"
          :title="isHdWallet ? t('requestPayment.selectAddress') : t('identities.reserve.issue.ownAddress')"
          :aria-label="isHdWallet ? t('requestPayment.selectAddress') : t('identities.reserve.issue.ownAddress')"
          @click="pickIssueDestination()"
        >
          <q-icon name="expand_more" size="20px" />
        </button>
      </div>
      <input
        @click="issueFromReserve()"
        type="button"
        class="primaryButton"
        :value="runningAction === 'issue' ? t('identities.reserve.issue.issuingButton') : t('identities.reserve.issue.button')"
        :disabled="busy || !issueAmount || !issueDestination"
        style="margin-top: 10px;"
      >
    </div>

    <div v-if="isOpen('addToReserve')" class="section">
      <div class="description">{{ t('identities.reserve.add.hint') }}</div>
      <div v-if="tokenDecimals === undefined" style="color: red;">{{ t('tokenItem.errors.decimalsUnknown') }}</div>
      <div class="input-with-button">
        <input v-model="addToReserveAmount" inputmode="decimal" :placeholder="t('identities.reserve.add.amountPlaceholder')">
      </div>
      <input
        @click="addToReserve()"
        type="button"
        class="primaryButton"
        :value="runningAction === 'addToReserve' ? t('identities.reserve.add.addingButton') : t('identities.reserve.add.button')"
        :disabled="busy || !addToReserveAmount"
        style="margin-top: 10px;"
      >
    </div>

    <div v-if="isOpen('transfer')" class="section">
      <div class="description">{{ t('identities.transfer.hint') }}</div>
      <template v-if="identity.authUtxo?.token">
        <label :for="`carried-${identity.category}`" style="display: block; margin-top: 8px;">
          {{ t('identities.transfer.carriedLabel', { carries: carriesLine }) }}
        </label>
        <select :id="`carried-${identity.category}`" v-model="transferTokensAlong">
          <option :value="false">{{ t('identities.transfer.carriedStays') }}</option>
          <option :value="true">{{ t('identities.transfer.carriedGoes') }}</option>
        </select>
      </template>
      <div class="input-with-button">
        <input v-model="destination" :placeholder="t('identities.transfer.destinationPlaceholder')" autocomplete="off" autocapitalize="none" spellcheck="false">
        <input
          @click="transferIdentity()"
          type="button"
          :value="runningAction === 'transfer' ? t('identities.transfer.transferringButton') : t('identities.transfer.button')"
          :disabled="busy || !destination"
        >
      </div>
      <OwnAddressNote :address="destination" />
    </div>

    <div v-if="identity.status === 'heldViaKey'" class="section">
      <div>
        {{ t('identities.key.what') }}
        <button v-if="identity.guardedBy" type="button" class="plain-button action-link" @click="openInTokenList(identity.guardedBy)">
          {{ t('identities.key.viewInTokenList') }}
        </button>
      </div>
      <div class="description" style="margin-top: 6px;">{{ t('identities.key.manageHint') }}</div>
      <div v-if="isOpen('transferKey')" style="margin-top: 10px;">
        <div class="description">{{ t('identities.key.hint') }}</div>
        <div class="input-with-button">
          <input v-model="keyDestination" :placeholder="t('identities.key.destinationPlaceholder')" autocomplete="off" autocapitalize="none" spellcheck="false">
          <input
            @click="transferKey()"
            type="button"
            :value="runningAction === 'transferKey' ? t('identities.key.transferringButton') : t('identities.key.button')"
            :disabled="busy || !keyDestination"
          >
        </div>
        <OwnAddressNote :address="keyDestination" />
      </div>
    </div>

    <identityHistory v-if="historyOpen" :identity="identity" />
    </template>
  </div>
</template>

<style scoped>
.identity-header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.identity-title {
  min-width: 0;
}
.identity-authbase {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.identity-state {
  margin-left: auto;
  flex: none;
}
/* the chevron alone toggles the card, padded into a tap target without moving from where the
   bare icon sat, so the header's popups and copy icon do not compete with it */
.chevron {
  flex: none;
  padding: 8px;
  margin: -8px;
  cursor: pointer;
}
.chevron-icon {
  transition: transform 0.2s;
}
/* a phone has no room for the state beside the title, so it goes under it, indented past
   the icon, with the chevron staying on the title's line */
@media only screen and (max-width: 600px) {
  .identity-header {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    row-gap: 4px;
  }
  .identity-header > :first-child {
    grid-row: 1 / span 2;
  }
  .identity-state {
    grid-column: 2;
    justify-self: start;
    margin-left: 0;
  }
  .chevron {
    grid-row: 1;
    grid-column: 3;
  }
}
.chevron-icon.open {
  transform: rotate(180deg);
}
.identity-status {
  color: grey;
}
.identity-status.held,
.identity-status.heldViaKey {
  color: var(--font-color);
}
.identity-status.notHeld,
.identity-status.burned {
  color: grey;
}
.identity-status.unresolved {
  color: orange;
}
.publication-badge-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 6px;
}
/* A long location wraps its badge onto its own line, so the space between two locations has to
   be larger than the space a wrap leaves inside one, or the badge reads as the next one's. */
.publication-locations {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 12px;
}
.publication-uri {
  display: flex;
  align-items: center;
  gap: 2px 8px;
  flex-wrap: wrap;
}
/* a published location can be one long word */
.publication-uri a {
  overflow-wrap: anywhere;
}
/* the protocol, a label in front of the location rather than part of it */
.location-kind {
  font-size: 0.8em;
  color: grey;
  min-width: 3.6em;
}
.publication-badge {
  font-size: 0.85em;
  padding: 1px 8px;
  border-radius: 10px;
  border: 1px solid currentColor;
}
/* filled, where the status pills are outlined: news to look at, not a state */
.update-badge {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: white;
  font-weight: 600;
  cursor: pointer;
}
/* a small action closing the list, not one the full button size fits */
.mark-seen {
  margin: 0;
  padding: 6px 14px;
  font-size: 0.9em;
}
.update-list ul {
  margin: 4px 0 6px 1.2em;
  padding: 0;
}
.publication-badge.verified {
  color: var(--color-primary);
}
.publication-badge.changed {
  color: orange;
}
.publication-badge.unreachable {
  color: var(--color-error);
}
/* the loading pill, pulsing like the placeholder bars of the wallet's recent activity */
.publication-badge.checking {
  animation: placeholderBarPulse 1.4s ease-in-out infinite;
}
@media (prefers-reduced-motion: reduce) {
  .publication-badge.checking {
    animation: none;
  }
}
/* a location that did not answer while another serves the file, and a restricted gateway: a note
   about that location rather than something wrong with the publication */
.publication-badge.muted {
  color: grey;
}
.identity-action-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
/* the gap spaces the actions instead of the action bar's margins, so a wrapped row starts flush
   left like the first, and the rows sit apart enough to tap */
.identity-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 20px;
  flex: 1 1 auto;
  min-width: 0;
}
.identity-actions > button,
.identity-actions > a {
  margin: 0;
  white-space: nowrap;
}
@media only screen and (max-width: 570px) {
  .identity-actions {
    column-gap: 10px;
  }
}
.actionBar .icon {
  width: 18px;
  height: 18px;
}
/* the guarded identity's Studio link is one of the card's actions, so it sits in the bar like
   the ones beside it rather than as a link in running text */
.identity-action-row a {
  color: inherit;
  text-decoration: none;
}
.identity-menu-trigger {
  cursor: pointer;
  flex: none;
  margin: 0;
}
/* a copy line whose label holds a popup: laid out like .copy-target, copied by its value alone */
.location-line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.pick-address {
  flex: none;
  margin: 0;
  padding: 0 12px;
}
.issue-amount {
  display: flex;
  gap: 10px;
  margin-top: 6px;
}
.issue-amount input {
  flex: 1 1 auto;
  margin: 0;
}
.walkthrough {
  color: grey;
}
.walkthrough li .q-icon {
  flex: none;
  align-self: center;
}
</style>
