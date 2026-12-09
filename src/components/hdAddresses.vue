<script setup lang="ts">
  import { ref, computed, onActivated, onDeactivated, watch, watchEffect } from 'vue';
  import { copyToClipboard, satsToBch, formatFiatAmount, formatNumber } from 'src/utils/utils';
  import { useStore } from 'src/stores/store'
  import { useSettingsStore } from 'src/stores/settingsStore';
  import { useI18n } from 'vue-i18n'
  import { CHANGE_BRANCH, DEPOSIT_BRANCH, HDWallet } from '@cashonize/bch-wallet-lib';
  import { useWindowSize, addressesNavTabMinWidth } from 'src/utils/composables'
  import BackRow from 'src/components/general/BackRow.vue'
  import { confirmDialog } from 'src/utils/txHelpers'
  import { maxAddressLabelLength } from 'src/utils/wallet/addressManagement'
  import { addressRowMatches, addressSearchFrom, buildAddressRows, tokenCategoryCount, type AddressRow } from 'src/utils/wallet/addressRows'
  import { keyRevealedByCoins, spendsFromAddress } from 'src/utils/wallet/revealedKeys'
  import InfoPopup from 'src/components/general/InfoPopup.vue'
  import AddressTokenChips from 'src/components/general/AddressTokenChips.vue'
  import InlineTextEdit from 'src/components/general/InlineTextEdit.vue'
  import CharCounter from 'src/components/general/CharCounter.vue'
  import QrCode from 'src/components/general/qrCode.vue'
  import QrFullscreenDialog from 'src/components/general/qrFullscreenDialog.vue'

  const store = useStore()
  const settingsStore = useSettingsStore()
  const { t } = useI18n()

  const { width } = useWindowSize();
  const isMobile = computed(() => width.value < 480);

  const receivingAddresses = ref<AddressRow[]>([]);
  const changeAddresses = ref<AddressRow[]>([]);
  const selectedChain = ref("receiving" as "receiving" | "change");
  const showOptions = ref(false);
  const hideZeroBalances = ref(false);
  const showTokenAddresses = ref(false);
  const showRevealedKeys = ref(false);
  const collapsedGroups = ref({ pinned: false, unused: false, used: false });
  const showQrDialog = ref(false);
  const qrDialogRow = ref<AddressRow | null>(null);
  const qrDialogTokenAddress = ref(false);
  const showFullscreenQr = ref(false);
  const expandedTokensKey = ref<string | null>(null);
  const showLabelDialog = ref(false);
  const labelDialogRow = ref<AddressRow | null>(null);
  const labelDraft = ref("");

  // A click outside an open row menu closes it on the press, and its release then lands on a row
  // as a click: that one is the dismissal, not a wish to copy the row's address
  const menuClosedAt = ref(0);
  function copyRowAddress(row: AddressRow) {
    if (Date.now() - menuClosedAt.value < 500) return;
    copyToClipboard(displayAddress(row));
  }

  function isPinned(row: AddressRow): boolean {
    return store.pinnedAddresses.includes(row.address);
  }

  function togglePin(row: AddressRow) {
    if (isPinned(row)) store.unpinAddress(row.address);
    else store.pinAddress(row.address);
  }

  function isMarked(row: AddressRow): boolean {
    return store.addressMarks.includes(row.address);
  }

  // Marking is for an address that was handed out and not yet paid to
  function canMark(row: AddressRow): boolean {
    return selectedChain.value === "receiving" && row.txCount === 0 && !isMarked(row);
  }

  function isFrozen(row: AddressRow): boolean {
    return store.frozenAddresses.includes(row.address);
  }

  // An unused change address is known only to the wallet, so there is nothing to freeze it for,
  // and the next transaction's change would land in the freeze. One frozen already can be unfrozen.
  function canToggleFreeze(row: AddressRow): boolean {
    if (isFrozen(row)) return true;
    return selectedChain.value === "receiving" || row.txCount > 0;
  }

  // Freezing changes what the wallet reports as spendable, so it says so before it happens
  async function toggleFreeze(row: AddressRow) {
    if (isFrozen(row)) {
      await store.unfreezeAddress(row.address);
      return;
    }
    const confirmed = await confirmDialog(
      t('addressManagement.freeze.title'),
      t('addressManagement.freeze.message'),
      t('addressManagement.freeze.button')
    );
    if (confirmed) await store.freezeAddress(row.address);
  }

  function labelFor(row: AddressRow): string | undefined {
    return store.addressLabels[row.address];
  }

  function openLabelDialog(row: AddressRow) {
    labelDialogRow.value = row;
    labelDraft.value = labelFor(row) ?? "";
    showLabelDialog.value = true;
  }

  // The label autosaves on dialog close (enter, escape or backdrop click)
  function saveLabel() {
    const row = labelDialogRow.value;
    if (!row) return;
    store.setAddressLabel(row.address, labelDraft.value);
  }

  function toggleGroup(key: "pinned" | "unused" | "used") {
    collapsedGroups.value[key] = !collapsedGroups.value[key];
  }

  function hasTokens(row: AddressRow): boolean {
    return row.utxos.some(utxo => utxo.token);
  }

  function isTokensExpanded(row: AddressRow): boolean {
    return expandedTokensKey.value === selectedChain.value + row.index;
  }

  function toggleTokens(row: AddressRow) {
    const key = selectedChain.value + row.index;
    expandedTokensKey.value = expandedTokensKey.value === key ? null : key;
  }

  function openQrDialog(row: AddressRow) {
    qrDialogRow.value = row;
    qrDialogTokenAddress.value = showTokenAddresses.value;
    showQrDialog.value = true;
  }

  function openHistory(row: AddressRow) {
    store.pendingHistorySearch = row.address;
    store.changeView(3);
  }

  function openUtxos(row: AddressRow) {
    store.pendingUtxoSearch = row.address;
    store.changeView(7);
  }

  const qrDialogAddress = computed(() => {
    const row = qrDialogRow.value;
    if (!row) return "";
    return qrDialogTokenAddress.value ? row.tokenAddress : row.address;
  });

  const bchDisplayUnit = computed(() => {
    return store.network === "mainnet" ? "BCH" : "tBCH";
  });

  function applyBalanceFilter(rows: AddressRow[]) {
    if (!hideZeroBalances.value) return rows;
    return rows.filter(row => row.balance > 0n);
  }

  // The search of a long list. It reads only while its field shows, so a query typed on one tab
  // does not go on filtering a shorter one that has no field to clear it in.
  const searchQuery = ref("");
  const searchShown = computed(() => {
    const rows = selectedChain.value === "receiving" ? receivingAddresses.value : changeAddresses.value;
    return applyBalanceFilter(rows).length >= addressSearchFrom;
  });
  const searching = computed(() => searchShown.value && searchQuery.value.trim() !== "");
  const tokenText = (category: string) => {
    const metadata = store.bcmrRegistries?.[category];
    return metadata ? `${metadata.name} ${metadata.token.symbol}` : "";
  };
  function applyFilters(rows: AddressRow[]) {
    const shown = applyBalanceFilter(rows);
    if (!searching.value) return shown;
    return shown.filter(row => addressRowMatches(row, searchQuery.value, store.addressLabels[row.address], tokenText));
  }

  // Addresses the user marked as used or froze are grouped under used: they are no longer handed out
  const isSkipped = (row: AddressRow) => isMarked(row) || isFrozen(row);
  // A pinned address is listed in its own group only, whether or not it has been paid to yet
  const pinnedReceivingAddresses = computed(() => applyFilters(receivingAddresses.value.filter(isPinned)));
  const unpinnedReceivingAddresses = computed(() => receivingAddresses.value.filter(row => !isPinned(row)));
  const usedReceivingAddresses = computed(() => applyFilters(unpinnedReceivingAddresses.value.filter(row => row.txCount > 0 || isSkipped(row))));
  const unusedReceivingAddresses = computed(() => applyFilters(unpinnedReceivingAddresses.value.filter(row => row.txCount === 0 && !isSkipped(row))));
  const usedChangeAddresses = computed(() => applyFilters(changeAddresses.value.filter(row => row.txCount > 0)));
  const unusedChangeAddresses = computed(() => applyFilters(changeAddresses.value.filter(row => row.txCount === 0)));

  const filteredReceivingCount = computed(() => {
    return pinnedReceivingAddresses.value.length + usedReceivingAddresses.value.length + unusedReceivingAddresses.value.length;
  });
  const filteredChangeCount = computed(() => usedChangeAddresses.value.length + unusedChangeAddresses.value.length);

  // Pinned addresses on top, they are the ones the user comes back for. Then the fresh ones:
  // handing out an unused address is the main use of this page
  const addressGroups = computed(() => {
    const isReceiving = selectedChain.value === "receiving";
    const unused = isReceiving ? unusedReceivingAddresses.value : unusedChangeAddresses.value;
    const used = isReceiving ? usedReceivingAddresses.value : usedChangeAddresses.value;
    const groups: { key: "pinned" | "unused" | "used"; label: string; rows: AddressRow[] }[] = [];
    const pinned = pinnedReceivingAddresses.value;
    if (isReceiving && pinned.length) groups.push({ key: "pinned", label: t('hdAddresses.pinnedAddresses'), rows: pinned });
    if (unused.length) groups.push({ key: "unused", label: t('hdAddresses.unusedAddresses'), rows: unused });
    if (used.length) groups.push({ key: "used", label: t('hdAddresses.usedAddresses'), rows: used });
    return groups;
  });

  // Which addresses have spent, and so shown their public key (utils/wallet/revealedKeys.ts).
  // The few addresses whose coins leave it open are answered from their transactions. An answer
  // is kept under the history it was read from, so a later transaction leaves it open again.
  const revealedByTransactions = ref<Record<string, boolean>>({});
  const revealCheckFailed = ref(false);
  const historyKey = (row: AddressRow) => `${row.address}:${row.historyTxids.join()}`;
  function keyRevealed(row: AddressRow): boolean | undefined {
    return keyRevealedByCoins(row.historyTxids, row.utxos) ?? revealedByTransactions.value[historyKey(row)];
  }
  const allAddresses = computed(() => [...receivingAddresses.value, ...changeAddresses.value]);
  const revealUndecided = computed(() => allAddresses.value.some(row => keyRevealed(row) === undefined));
  // the answer the option is turned on for: the coins still on a revealed key, over both tabs
  const holdsOnRevealedKey = (row: AddressRow) => row.utxos.length > 0 && keyRevealed(row) === true;
  const revealedHolding = computed(() => allAddresses.value.filter(holdsOnRevealedKey));
  const revealedHoldingBalance = computed(() => revealedHolding.value.reduce((sum, row) => sum + row.balance, 0n));
  const revealedHoldingReceiving = computed(() => receivingAddresses.value.filter(holdsOnRevealedKey).length);

  // Answers that arrive after the addresses changed again are dropped
  let latestRevealCheck = 0;
  async function checkUndecidedAddresses() {
    const check = ++latestRevealCheck;
    revealCheckFailed.value = false;
    try {
      const hdWallet = store.wallet;
      const answers: Record<string, boolean> = {};
      for (const row of allAddresses.value) {
        if (keyRevealedByCoins(row.historyTxids, row.utxos) !== undefined) continue;
        answers[historyKey(row)] = await spendsFromAddress(hdWallet.provider, row.address, row.historyTxids);
      }
      if (check !== latestRevealCheck) return;
      revealedByTransactions.value = answers;
    } catch (error) {
      if (check !== latestRevealCheck) return;
      console.error("Failed to check for revealed public keys:", error);
      revealCheckFailed.value = true;
    }
  }
  // the view is kept alive, so the transactions are read only while it is the one shown, and
  // only while the option asks for them
  const pageShown = ref(false);
  onActivated(() => { pageShown.value = true; });
  onDeactivated(() => { pageShown.value = false; });
  watch([showRevealedKeys, pageShown, allAddresses], () => {
    if (showRevealedKeys.value && pageShown.value) void checkUndecidedAddresses();
  });

  // the why and the limits of the check are an FAQ answer, too long for a popup
  function openRevealedKeysFaq() {
    store.pendingFaqQuestion = 'revealedKeys';
    store.changeView(21);
  }

  function displayAddress(row: AddressRow) {
    return showTokenAddresses.value ? row.tokenAddress : row.address;
  }

  // The address the wallet page QR currently hands out. Compared by address rather than
  // index so the tag follows the wallet page even when it falls back to the wallet's own
  // deposit address, which is not always the address at the deposit branch's index.
  function isCurrentAddress(row: AddressRow): boolean {
    return selectedChain.value === "receiving" && row.address === store.currentDepositAddress;
  }

  // On desktop show the address prefix (bitcoincash: / bchtest:), it makes the
  // format explicit and recognizable; mobile only has room for the truncated body
  function truncateAddress(address: string) {
    const [prefix, body = ""] = address.split(':');
    if (isMobile.value) return body.slice(0, 8) + '...' + body.slice(-6);
    return prefix + ':' + body.slice(0, 8) + '...' + body.slice(-8);
  }
  // A phone's row cuts the start of the address in css, to the room the row has, and always
  // shows the end
  const addressTailLength = 6;
  function addressBody(address: string) {
    return address.split(':')[1] ?? address;
  }

  // Rebuild when walletUtxos changes (triggers on balance/address updates)
  watchEffect(() => {
    // Access walletUtxos to establish reactive dependency
    void store.walletUtxos;
    const hdWallet = store.wallet;
    // wallet can briefly be non-HD mid wallet-switch
    // KeepAlive preserves this HD-only view, so its watchEffect can rerun after setWallet()
    // swaps in a single-address wallet but before changeView(1) navigates away.
    if (!(hdWallet instanceof HDWallet)) return;
    receivingAddresses.value = buildAddressRows(hdWallet, DEPOSIT_BRANCH, store.reservedUtxos);
    changeAddresses.value = buildAddressRows(hdWallet, CHANGE_BRANCH, store.reservedUtxos);
  });
</script>

<template>
  <fieldset class="item" style="padding-bottom: 1.5rem;">
    <legend>{{ t('hdAddresses.title') }}</legend>
    <!-- opened from the menu page unless the layout settings make it a tab -->
    <BackRow v-if="!(settingsStore.addressesInNav && width > addressesNavTabMinWidth)" @click="store.goBack()" />

    <div class="control-row">
      <div class="type-filter">
        <button :class="{ active: selectedChain === 'receiving' }" @click="selectedChain = 'receiving'">
          {{ t('hdAddresses.receiving') }} ({{ filteredReceivingCount }})
        </button>
        <button :class="{ active: selectedChain === 'change' }" @click="selectedChain = 'change'">
          {{ t('hdAddresses.change') }} ({{ filteredChangeCount }})
        </button>
      </div>
      <input
        v-if="searchShown" v-model="searchQuery" class="address-search" :placeholder="t('hdAddresses.searchPlaceholder')"
        autocomplete="off" autocapitalize="none" spellcheck="false"
      >
      <button type="button" class="options-toggle plain-button" :class="{ active: showOptions, 'after-search': searchShown }" :title="t('hdAddresses.options')" :aria-label="t('hdAddresses.options')" :aria-expanded="showOptions" @click="showOptions = !showOptions">
        <q-icon name="tune" size="22px" />
      </button>
    </div>

    <div v-if="showOptions" class="options-panel">
      <div class="option-item">
        {{ t('hdAddresses.hideZeroBalances') }} <q-toggle v-model="hideZeroBalances" dense />
      </div>
      <div class="option-item">
        {{ t('hdAddresses.showTokenAddresses') }} <q-toggle v-model="showTokenAddresses" dense />
      </div>
      <div class="option-item">
        {{ t('hdAddresses.showRevealedKeys') }} <q-toggle v-model="showRevealedKeys" dense />
      </div>
    </div>

    <div class="intro">
      <div>
        {{ t('hdAddresses.intro') }}
        <InfoPopup>
          <div style="max-width: 320px;">
            <div>{{ t('hdAddresses.infoReceivingChange') }}</div>
            <div class="info-popup-note">{{ t('hdAddresses.infoPrivacyNote') }}</div>
          </div>
        </InfoPopup>
      </div>
      <!-- marking only applies to receiving addresses, and is explained once it is in use -->
      <div v-if="store.addressMarks.length && selectedChain === 'receiving'">
        {{ t('addressManagement.markingIntro') }}
        <InfoPopup>
          <div style="max-width: 320px;">
            <div>{{ t('addressManagement.markedInfo') }}</div>
            <div class="info-popup-note">{{ t('addressManagement.unmarkInfo') }}</div>
          </div>
        </InfoPopup>
      </div>
    </div>

    <!-- no "none" while an address is undecided, and a total says when it is not yet complete -->
    <div v-if="showRevealedKeys" class="info-box revealed-box">
      <div>
        <template v-if="revealedHolding.length">
          <span class="revealed-warning">{{ t('hdAddresses.revealedHolding', { count: revealedHolding.length }) }}</span>
          <span class="mono">{{ ' ' + formatNumber(satsToBch(revealedHoldingBalance), 8) + ' ' + bchDisplayUnit + ' ' }}</span>
        </template>
        <template v-else-if="revealCheckFailed">{{ t('hdAddresses.revealedCheckFailed') }}</template>
        <template v-else-if="revealUndecided">{{ t('hdAddresses.revealedChecking') }}</template>
        <template v-else>{{ t('hdAddresses.revealedNone') }}</template>
        <InfoPopup>
          <div style="max-width: 320px;">{{ t('hdAddresses.revealedInfo') }}</div>
        </InfoPopup>
        <div v-if="revealedHolding.length" class="revealed-split">
          {{ t('hdAddresses.revealedSplit', {
            receiving: revealedHoldingReceiving, receivingTab: t('hdAddresses.receiving'),
            change: revealedHolding.length - revealedHoldingReceiving, changeTab: t('hdAddresses.change'),
          }) }}
        </div>
        <div v-if="revealedHolding.length && revealCheckFailed">{{ t('hdAddresses.revealedCheckFailed') }}</div>
        <div v-else-if="revealedHolding.length && revealUndecided">{{ t('hdAddresses.revealedChecking') }}</div>
        <div>
          <button type="button" class="plain-button action-link" @click="openRevealedKeysFaq">{{ t('hdAddresses.revealedFaq') }} →</button>
        </div>
      </div>
    </div>

    <div v-if="!addressGroups.length" class="description">{{ searching ? t('hdAddresses.noMatch') : t('hdAddresses.noAddresses') }}</div>

    <template v-for="group in addressGroups" :key="group.key">
      <button type="button" class="plain-button group-header" :aria-expanded="!collapsedGroups[group.key] || searching" @click="toggleGroup(group.key)">
        {{ group.label }} ({{ group.rows.length }})
        <q-icon name="expand_more" class="chevron" :class="{ collapsed: collapsedGroups[group.key] }" />
      </button>
      <template v-if="!collapsedGroups[group.key] || searching">
        <template v-for="row in group.rows" :key="row.index">
          <div
            class="address-item"
            :class="{ current: isCurrentAddress(row), expanded: isTokensExpanded(row) }"
            :title="displayAddress(row)"
            @click="copyRowAddress(row)"
          >
            <div class="index-badge mono">{{ row.index }}</div>
            <div class="address-info">
              <button type="button" class="plain-button address-text mono" @click.stop="copyRowAddress(row)">
                <span v-if="isMobile" class="address-fit">
                  <span class="address-head">{{ addressBody(displayAddress(row)).slice(0, -addressTailLength) }}</span>
                  <span>{{ addressBody(displayAddress(row)).slice(-addressTailLength) }}</span>
                </span>
                <template v-else>{{ truncateAddress(displayAddress(row)) }}</template>
                <img class="copyIcon" src="images/copyGrey.svg">
              </button>
              <div class="address-sub">
                <span class="mono">{{ formatNumber(satsToBch(row.spendableBalance), 8) }} {{ bchDisplayUnit }}</span>
                <template v-if="row.reservedBalance">{{ ' ' + t('hdAddresses.available') }}</template>
                <span v-if="row.spendableBalance && store.exchangeRate !== undefined">
                  {{ ' (' + formatFiatAmount(satsToBch(row.spendableBalance) * store.exchangeRate, settingsStore.currency) + ')' }}
                </span>
                <span class="dim">{{ ' · ' + t('hdAddresses.txCount', { count: row.txCount }) }}</span>
                <!-- the tags sit after the details rather than the address, which leaves the
                     address line to the address and the row's actions -->
                <span v-if="isCurrentAddress(row)" class="current-tag mono">{{ t('hdAddresses.currentTag') }}</span>
                <!-- both tags can show at once: with no fresh address left the wallet falls
                     back to handing out an address that was already marked as used -->
                <span v-if="isMarked(row)" class="marked-tag mono">{{ t('addressManagement.markedTag') }}</span>
                <InfoPopup v-if="isFrozen(row)" @click.stop>
                  <template #trigger><span class="frozen-tag mono">{{ t('addressManagement.frozenTag') }}</span></template>
                  <div style="max-width: 300px;">{{ t('addressManagement.frozenTagInfo') }}</div>
                </InfoPopup>
                <!-- a caution only where coins are still on the key, otherwise a plain fact -->
                <InfoPopup v-if="showRevealedKeys && keyRevealed(row)" @click.stop>
                  <template #trigger><span class="revealed-tag mono" :class="{ holding: row.utxos.length > 0 }">{{ t('hdAddresses.revealedTag') }}</span></template>
                  <div style="max-width: 300px;">{{ t('hdAddresses.revealedTagInfo') }}</div>
                </InfoPopup>
              </div>
              <div v-if="row.reservedBalance" class="reserved-line" @click.stop>
                <InfoPopup>
                  <template #trigger>
                    <span class="reserved-badge">
                      <q-icon name="lock" size="13px" />
                      {{ t('hdAddresses.reservedAmount', { amount: formatNumber(satsToBch(row.reservedBalance), 8) + ' ' + bchDisplayUnit }) }}
                    </span>
                  </template>
                  <div style="max-width: 300px;">{{ t('hdAddresses.reservedDappWarning') }}</div>
                  <div class="info-popup-note" style="max-width: 300px;">{{ t('hdAddresses.reservedWhere') }}</div>
                </InfoPopup>
              </div>
            </div>
            <!-- labels edit inline in the empty middle of the row, the hint appears on hover;
                 on narrow screens the label drops to its own line under the address -->
            <InlineTextEdit
              class="label-inline"
              :value="labelFor(row)"
              :hint="t('addressManagement.labelPlaceholder')"
              :max-length="maxAddressLabelLength"
              @save="(label) => store.setAddressLabel(row.address, label)"
            />
            <div class="card-buttons">
              <button
                v-if="hasTokens(row)"
                type="button"
                class="plain-button tokens-button"
                :title="t('hdAddresses.tokenCount', tokenCategoryCount(row))"
                :aria-label="t('hdAddresses.tokenCount', tokenCategoryCount(row))"
                :aria-expanded="isTokensExpanded(row)"
                @click.stop="toggleTokens(row)"
              >
                <q-icon name="expand_more" class="chevron" :class="{ open: isTokensExpanded(row) }" size="22px" />
              </button>
              <!-- what is done to an address now and then sits behind one button -->
              <button type="button" class="plain-button menu-button" aria-haspopup="menu" :title="t('addressManagement.moreActions')" :aria-label="t('addressManagement.moreActions')" @click.stop>
                <q-icon name="more_vert" size="22px" />
                <q-menu anchor="bottom right" self="top right" @before-hide="menuClosedAt = Date.now()">
                  <q-list dense class="address-menu">
                    <q-item v-if="row.txCount > 0" clickable v-close-popup @click="openHistory(row)">
                      <q-item-section side><q-icon name="history" size="20px" /></q-item-section>
                      <q-item-section>{{ t('hdAddresses.showHistory') }}</q-item-section>
                    </q-item>
                    <q-item v-if="row.utxos.length" clickable v-close-popup @click="openUtxos(row)">
                      <q-item-section side><q-icon name="layers" size="20px" /></q-item-section>
                      <q-item-section>{{ t('hdAddresses.showUtxos') }}</q-item-section>
                    </q-item>
                    <q-item clickable v-close-popup @click="openLabelDialog(row)">
                      <q-item-section side><q-icon name="edit" size="20px" /></q-item-section>
                      <q-item-section>{{ t('addressManagement.editLabel') }}</q-item-section>
                    </q-item>
                    <q-item v-if="canMark(row)" clickable v-close-popup @click="store.markAddressUsed(row.address)">
                      <q-item-section side><q-icon name="archive" size="20px" /></q-item-section>
                      <q-item-section>{{ t('addressManagement.markAddressUsed') }}</q-item-section>
                    </q-item>
                    <q-item v-if="isMarked(row)" clickable v-close-popup @click="store.unmarkAddressUsed(row.address)">
                      <q-item-section side><q-icon name="unarchive" size="20px" /></q-item-section>
                      <q-item-section>{{ t('addressManagement.unmarkAddressUsed') }}</q-item-section>
                    </q-item>
                    <q-item v-if="canToggleFreeze(row)" clickable v-close-popup @click="toggleFreeze(row)">
                      <q-item-section side><q-icon name="ac_unit" size="20px" :class="{ 'frozen-icon': isFrozen(row) }" /></q-item-section>
                      <q-item-section>{{ isFrozen(row) ? t('addressManagement.unfreezeAddress') : t('addressManagement.freezeAddress') }}</q-item-section>
                    </q-item>
                    <q-item v-if="selectedChain === 'receiving'" clickable v-close-popup @click="togglePin(row)">
                      <q-item-section side><q-icon name="push_pin" size="20px" :class="{ 'pinned-icon': isPinned(row) }" /></q-item-section>
                      <q-item-section>{{ isPinned(row) ? t('addressManagement.unpinAddress') : t('addressManagement.pinAddress') }}</q-item-section>
                    </q-item>
                  </q-list>
                </q-menu>
              </button>
              <button type="button" class="plain-button qr-button" :title="t('hdAddresses.showQrCode')" :aria-label="t('hdAddresses.showQrCode')" @click.stop="openQrDialog(row)">
                <q-icon name="qr_code_2" size="22px" />
              </button>
            </div>
          </div>
          <AddressTokenChips v-if="isTokensExpanded(row)" :utxos="row.utxos" />
        </template>
      </template>
    </template>
  </fieldset>

  <q-dialog v-model="showQrDialog" transition-show="scale" transition-hide="scale">
    <q-card class="qr-card">
      <button type="button" class="enlarge-qr" :title="t('qrCode.enlarge')" :aria-label="t('qrCode.enlarge')" @click="showFullscreenQr = true">
        <q-icon name="open_in_full" size="20px" />
      </button>
      <div class="qr-frame">
        <QrCode :contents="qrDialogAddress" :label="qrDialogTokenAddress ? t('qrCode.tokenAddress') : t('qrCode.bchAddress')" class="qr-code" @click="copyToClipboard(qrDialogAddress)">
          <img :src="qrDialogTokenAddress ? 'images/tokenicon.svg' : 'images/bch-icon.svg'" alt="" />
        </QrCode>
      </div>
      <!-- no address label here: this dialog is held out to whoever scans the code,
           and labels are written for yourself, not for the payer to read -->
      <button type="button" class="plain-button full-address mono" @click="copyToClipboard(qrDialogAddress)">
        {{ qrDialogAddress }}
        <img class="copyIcon" src="images/copyGrey.svg">
      </button>
      <button type="button" class="plain-button switch-address" @click="qrDialogTokenAddress = !qrDialogTokenAddress">
        <span class="switchAddressButton" :class="{ flipped: qrDialogTokenAddress }"><q-icon name="swap_horiz" /></span>
        {{ qrDialogTokenAddress ? t('hdAddresses.changeToRegularAddress') : t('hdAddresses.changeToTokenAddress') }}
      </button>
    </q-card>
  </q-dialog>

  <QrFullscreenDialog
    v-model="showFullscreenQr"
    :contents="qrDialogAddress"
    :label="qrDialogTokenAddress ? t('qrCode.tokenAddress') : t('qrCode.bchAddress')"
    :icon-src="qrDialogTokenAddress ? 'images/tokenicon.svg' : 'images/bch-icon.svg'"
    :caption="undefined"
    :address="qrDialogAddress"
  />

  <q-dialog v-model="showLabelDialog" @hide="saveLabel" transition-show="scale" transition-hide="scale">
    <q-card class="label-card">
      <div class="label-title">{{ t('addressManagement.editLabel') }}</div>
      <div v-if="labelDialogRow" class="label-address mono">{{ truncateAddress(labelDialogRow.address) }}</div>
      <label class="labelField">
        <input
          v-model="labelDraft"
          type="text"
          :placeholder="t('addressManagement.labelPlaceholder')"
          :maxlength="maxAddressLabelLength"
          autocomplete="off"
          spellcheck="false"
          @keyup.enter="showLabelDialog = false"
        >
        <CharCounter :length="labelDraft.length" :max-length="maxAddressLabelLength" />
        <q-icon name="edit" size="16px" class="labelIcon" />
      </label>
    </q-card>
  </q-dialog>
</template>

<style scoped>
.intro {
  margin: 10px 0;
}

/* the marking line reads as its own statement, not a continuation of the overview */
.intro > div + div {
  margin-top: 6px;
}

.control-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 10px 12px;
  margin: 10px 0;
}

/* the shared toggle styles are in app.css; here it also takes the row's trailing space, which the
   search field before it takes instead when there is one */
.options-toggle {
  margin-left: auto;
}
.options-toggle.after-search {
  margin-left: 0;
}
/* at the far end of its row, on a line of its own where the view is narrow */
.address-search {
  width: 200px;
  margin: 0 0 0 auto;
  padding: 4px 10px;
}
/* on a phone the field takes a line of its own, sharing it with the options toggle; a basis this
   wide is what keeps it from fitting next to the tabs */
@media (max-width: 480px) {
  .address-search {
    flex: 1 1 60%;
    width: auto;
    min-width: 0;
    margin-left: 0;
  }
}

.description {
  opacity: 0.6;
  margin: 5px 0 10px 0;
}

.group-header {
  display: block;
  width: calc(100% - 4px);
  text-align: left;
  text-transform: uppercase;
  font-size: 0.8em;
  font-weight: 600;
  letter-spacing: 0.06em;
  opacity: 0.6;
  margin: 14px 2px 6px;
  cursor: pointer;
  user-select: none;
}

.group-header .chevron {
  vertical-align: -0.2em;
  transition: transform 0.2s;
}

.group-header .chevron.collapsed {
  transform: rotate(-90deg);
}

.address-item {
  display: flex;
  align-items: center;
  gap: 12px;
  border: 1px solid var(--surface-line);
  background-color: var(--surface-faint);
  border-radius: 12px;
  padding: 8px 14px;
  margin-bottom: 6px;
  font-size: 0.85em;
  cursor: pointer;
  transition: background-color 0.2s;
}

.address-item:hover {
  background-color: var(--surface-strong);
}

/* the whole card is the copy target, so pressing it anywhere plays the copy effect */
.address-item:active .copyIcon {
  transform: scale(1.2);
}

.address-item.current {
  border-color: rgba(10, 193, 143, 0.5);
}

.current-tag {
  background-color: rgba(10, 193, 143, 0.15);
  color: var(--color-primary);
  border-radius: 10px;
  padding: 0 8px;
  margin-left: 6px;
  white-space: nowrap;
}

.frozen-tag {
  background-color: rgba(61, 155, 233, 0.15);
  color: var(--color-frozen);
  border-radius: 10px;
  padding: 0 8px;
  margin-left: 6px;
  white-space: nowrap;
}

.revealed-tag.holding {
  background-color: rgba(230, 162, 60, 0.15);
  color: #e6a23c;
  opacity: 1;
}
.revealed-warning {
  color: #e6a23c;
}
.revealed-box {
  margin: 10px 0;
}
.revealed-split {
  font-size: smaller;
  opacity: 0.65;
}

.marked-tag,
.revealed-tag {
  background-color: var(--surface-strong);
  opacity: 0.8;
  border-radius: 10px;
  padding: 0 8px;
  margin-left: 6px;
  white-space: nowrap;
}

.label-inline {
  flex: 1;
  /* enlarge the click target without growing the row */
  padding: 10px 8px;
  margin: -10px 0;
}

/* rows without a label reveal the hint on hover */
.address-item:hover :deep(.inline-edit-hint) {
  opacity: 0.55;
}

.index-badge {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--surface-strong);
}

.card-buttons {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.qr-button,
.tokens-button,
.menu-button {
  display: inline-flex;
  align-items: center;
  opacity: 0.6;
}

.qr-button:hover,
.tokens-button:hover,
.menu-button:hover {
  opacity: 1;
}

.address-menu {
  min-width: 200px;
}
/* an action that would undo a state shows the icon in that state's colour */
.frozen-icon {
  color: var(--color-frozen);
}
.pinned-icon {
  color: var(--color-primary);
}

.tokens-button .chevron {
  transition: transform 0.2s;
}

.tokens-button .chevron.open {
  transform: rotate(180deg);
}

/* the expanded card connects to its token panel below */
.address-item.expanded {
  border-radius: 12px 12px 0 0;
  margin-bottom: 0;
}

.address-info {
  min-width: 0;
}

.address-text {
  display: flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
}
/* an address cut in its middle: a few characters more than the fixed cut where the row has the
   room, fewer where its actions need it */
.address-fit {
  display: flex;
  min-width: 0;
  max-width: 20ch;
}
.address-head {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* the balance shows at full strength, only the trailing details are secondary */
.address-sub .dim {
  opacity: 0.65;
}

/* the frozen tag's blue: both are coins this wallet holds back */
.reserved-line {
  margin-top: 3px;
}

.reserved-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background-color: rgba(61, 155, 233, 0.15);
  color: var(--color-frozen);
  border-radius: 10px;
  padding: 1px 8px;
}

.mono {
  font-family: monospace;
}

.qr-card {
  padding: 1.5rem;
  background-color: #fff;
}
/* the shared look is in app.css; here it sits in the card's corner */
.enlarge-qr {
  position: absolute;
  top: 0;
  right: 0;
}
body.dark .qr-card {
  background-color: var(--bg-color);
}

/* size, background and dark mode crop are shared with the wallet page, see app.css */
.qr-frame {
  margin: 0 auto;
}

.switch-address {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 8px;
  font-size: 0.8em;
  opacity: 0.75;
  cursor: pointer;
  user-select: none;
}

.switchAddressButton {
  transition: transform 0.3s;
}

/* wide enough that the last line of the address still has room for the copy icon,
   which otherwise drops onto a line of its own */
.full-address {
  display: block;
  width: 100%;
  max-width: 280px;
  margin-top: 1rem;
  text-align: center;
  word-break: break-all;
  cursor: pointer;
}

.label-card {
  padding: 1.5rem;
  width: 320px;
  max-width: 90vw;
  background-color: #fff;
}
body.dark .label-card {
  background-color: var(--bg-color);
}

.label-title {
  font-weight: 600;
  margin-bottom: 4px;
}

.label-address {
  font-size: 0.85em;
  opacity: 0.65;
  margin-bottom: 12px;
}

.labelField {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--surface-line-strong);
  border-radius: 8px;
  background-color: var(--surface-faint);
  transition: border-color 0.2s;
  cursor: text;
}

.labelField:focus-within {
  border-color: var(--color-primary);
}

.labelField input {
  flex: 1;
  min-width: 0;
  width: auto;
  border: none;
  background: transparent;
  margin: 0;
  padding: 0;
}

.labelIcon {
  flex: none;
  opacity: 0.55;
}

@media only screen and (max-width: 750px) {
  /* the label gets its own full-width line under the address; it must stay shrinkable
     or its min-content width would stretch the fieldset past the viewport */
  .address-item {
    flex-wrap: wrap;
  }
  .label-inline {
    flex: 0 1 100%;
    order: 4;
  }
  /* no hover on touch screens, adding labels happens in the label dialog */
  .label-inline.inline-edit-add {
    display: none;
  }
}

@media only screen and (max-width: 600px) {
  .type-filter button {
    padding: 4px 12px;
    font-size: 0.85em;
  }
  .address-item {
    padding: 8px 10px;
  }
}

@media only screen and (max-width: 480px) {
  /* the address takes what the actions leave of the line, and is cut to fit it */
  .address-info {
    flex: 1 1 0;
  }
  .card-buttons {
    flex: none;
  }
}
</style>
