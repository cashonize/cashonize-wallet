<script setup lang="ts">
  import { computed, ref } from 'vue';
  import { useStore } from 'src/stores/store'
  import { useQuasar } from 'quasar'
  import { useSettingsStore } from 'src/stores/settingsStore';
  import { useWindowSize } from 'src/utils/composables'
  import { type TransactionHistoryItem } from '@cashonize/bch-wallet-lib';
  import { type BcmrNftMetadata, type BcmrTokenMetadata } from 'src/interfaces/interfaces';
  import DialogNftIcon from '../tokenItems/dialogNftIcon.vue';
  import TokenIcon from '../general/TokenIcon.vue';
  import InfoPopup from '../general/InfoPopup.vue';
  import TxNoteField from '../general/TxNoteField.vue';
  import { formatDecimal, formatFixed } from 'src/utils/numberFormat';
  import { formatReadableDate, formatRelativeTime, satsToBch, formatBchAmount, formatFiatAmount, formatNumber, formatTokenAmount, tokenChangeChips } from 'src/utils/utils';
  import { feeRate, isBelowRelayFee, minRelayFeeRate } from 'src/utils/history/txFeeRate';
  import { useI18n } from 'vue-i18n'

  const store = useStore()
  const settingsStore = useSettingsStore()
  const $q = useQuasar()
  const { t } = useI18n()

  const { width } = useWindowSize();
  const isMobilePhone = computed(() => width.value < 480)

  const showDialog = ref(true);

  const props = defineProps<{
    historyItem: TransactionHistoryItem,
  }>();
  const isCoinbase = computed(() => props.historyItem.inputs[0]?.address === "coinbase");

  const emit = defineEmits(['hide']);

  function copyToClipboard(copyText: string|undefined){
    if(!copyText) return
    void navigator.clipboard.writeText(copyText);
    $q.notify({
      message: t('transactionDialog.copied'),
      icon: 'info',
      timeout : 1000,
      color: "grey-6"
    })
  }


  const tokenMetadata = ref(undefined as undefined | BcmrTokenMetadata | BcmrNftMetadata);

  const bchDisplayUnit = computed(() => {
    return store.network === "mainnet" ? "BCH" : "tBCH";
  });

  // A transaction in the current tip block has 1 confirmation. Undefined until the first block
  // header arrives, and at least 1, since a history refresh can report a block before the header does
  const confirmations = computed(() => {
    if (store.currentBlockHeight === undefined) return undefined;
    return Math.max(1, store.currentBlockHeight - props.historyItem.blockHeight + 1);
  });

  // Below the relay fee the exact rate is what matters, and a single decimal would
  // round a rate like 0.96 up to a reassuring 1.0
  const feeRateText = computed(() => {
    const rate = feeRate(props.historyItem);
    return formatFixed(rate, rate < minRelayFeeRate ? 2 : 1);
  });

  function tokenAmountDisplay(amount: bigint, category: string) {
    return formatTokenAmount(amount, store.bcmrRegistries?.[category]?.token.decimals);
  }

  // The fiat fee is cosmetic here (unlike the dapp signing dialogs), so it uses the rate the store
  // already holds rather than have the dialog wait on a rate fetch before it opens.
  // Rounded to 2 decimals, so a zero result means the real value is below 0.005
  const feeText = computed(() => {
    const feeSats = formatDecimal(props.historyItem.fee);
    if (store.exchangeRate === undefined) return t('transactionDialog.feeSats', { sats: feeSats });
    const feeIncurrency = Number((satsToBch(props.historyItem.fee) * store.exchangeRate).toFixed(2));
    let feeFiat = formatFiatAmount(feeIncurrency, settingsStore.currency);
    if (feeIncurrency === 0) feeFiat = `< ${formatFiatAmount(0.01, settingsStore.currency)}`;
    return t('transactionDialog.feeSatsWithFiat', { fiat: feeFiat, sats: feeSats });
  });

  // Opens the token's full-size image, so it does nothing while token images are disabled
  const loadTokenMetadata = async (category: string, commitment: string | undefined) => {
    if (settingsStore.disableTokenIcons) return;
    if (!store.bcmrRegistries?.[category]) {
      $q.notify({
        message: t('transactionDialog.unknownToken'),
        icon: 'info',
        timeout : 1000,
        color: "grey-6"
      });
      return;
    }

    if (commitment === undefined) {
      tokenMetadata.value = store.bcmrRegistries[category];
      return;
    }

    if (!store.bcmrRegistries[category].nfts?.[commitment]) {
      await store.fetchNftMetadata(category, commitment);
    }
    // a wallet switch or indexer change during the lookup replaces the registries
    tokenMetadata.value = store.bcmrRegistries[category]?.nfts?.[commitment];
  }
</script>

<template>
  <q-dialog v-model="showDialog" transition-show="scale" transition-hide="scale" @hide="emit('hide')">
    <q-card class="dialogCard">
      <div v-if="tokenMetadata && (tokenMetadata.uris?.image || tokenMetadata.uris?.icon)">
        <DialogNftIcon
          :srcNftImage="tokenMetadata.uris?.image ? tokenMetadata.uris.image : (tokenMetadata.uris.icon as string)"
          :nftName="tokenMetadata.name"
          @close-dialog="() => tokenMetadata = undefined"
        />
      </div>

      <fieldset class="dialogFieldset">
        <legend style="font-size: large;">{{ t('transactionDialog.title') }}</legend>

        <div style="display: flex; flex-direction: column; gap: 1rem">
          <div>
            {{ isMobilePhone? t('transactionDialog.txIdShort') : t('transactionDialog.txIdFull') }}
            <button type="button" class="plain-button" @click="() => copyToClipboard(historyItem.hash)">
              <span style="color: var(--color-grey);">{{ historyItem.hash.slice(0, 12) + "..." + historyItem.hash.slice(52) }}</span>
              <img alt="" class="copyIcon" src="images/copyGrey.svg">
            </button>
          </div>
          <div>
            <a :href="store.explorerTxUrl(historyItem.hash)" target="_blank" style="display: inline-block;">
              {{ t('transactionDialog.linkToExplorer') }}
            </a>
            <button type="button" class="plain-button" :aria-label="t('common.actions.copyExplorerLink')" @click="() => copyToClipboard(store.explorerTxUrl(historyItem.hash))">
              <img alt="" class="copyIcon" src="images/copyGrey.svg" style="vertical-align: text-bottom;">
            </button>
          </div>
          <div>
            {{ t('transactionDialog.status') }}
              <span v-if="historyItem.timestamp === undefined">
                {{ t('transactionDialog.unconfirmed') }}
                <!-- electrum reports height -1 for mempool transactions spending unconfirmed inputs -->
                <InfoPopup v-if="historyItem.blockHeight < 0">
                  <template #trigger>
                    <span class="warning-badge">{{ t('history.unconfirmedChain') }}</span>
                  </template>
                  {{ t('history.unconfirmedChainTooltip') }}
                </InfoPopup>
                <InfoPopup v-if="isBelowRelayFee(historyItem)">
                  <template #trigger>
                    <span class="warning-badge">{{ t('history.lowFee') }}</span>
                  </template>
                  {{ t('history.lowFeeTooltip') }}
                </InfoPopup>
              </span>
              <!-- under the customary 6 confirmations, show progress toward finality -->
              <span v-else-if="confirmations !== undefined && confirmations < 6">{{ t('transactionDialog.confirmationsProgress', { count: confirmations, block: formatDecimal(historyItem.blockHeight) }) }}
              </span>
              <span v-else-if="confirmations !== undefined">{{ t('transactionDialog.confirmations', { count: confirmations, block: formatDecimal(historyItem.blockHeight) }) }}
              </span>
          </div>
          <div v-if="historyItem.timestamp">
            {{ t('transactionDialog.date') }}
              <span>{{ formatReadableDate(historyItem.timestamp) }} ({{ formatRelativeTime(historyItem.timestamp) }})</span>
          </div>
          <div>
            {{ t('transactionDialog.balanceChange') }}
              <span class="balanceChange" :class="historyItem.valueChange < 0 ? 'negative' : 'positive'">
                {{ formatBchAmount(historyItem.valueChange, true, 8) }} {{ bchDisplayUnit }}
              </span>
              <span class="balanceChangeFiat" v-if="store.exchangeRate !== undefined">
                ({{ `${historyItem.valueChange > 0 ? '+' : ''}` + formatFiatAmount(store.exchangeRate * historyItem.valueChange / 100_000_000, settingsStore.currency) }})
              </span>
            <div class="tokenChanges" v-if="historyItem.tokenAmountChanges.length">
              <div class="token-chip" v-for="chip in tokenChangeChips(historyItem, store.bcmrRegistries)" :key="chip.key">
                <template v-if="store.metadataLookups.has(chip.category)">
                  <TokenIcon
                    :token-id="chip.category"
                    :icon-url="!settingsStore.disableTokenIcons ? store.tokenIconUrl(chip.category) : undefined"
                    :size="20"
                  />
                  <span class="chip-value" :class="chip.negative ? 'negative' : 'positive'">{{ chip.amountText }}</span>
                  <span class="chip-symbol">{{ chip.symbol }}</span>
                </template>
                <template v-else>
                  <span class="chip-icon-placeholder" style="width: 20px; height: 20px;"></span>
                  <span class="placeholder-bar" style="width: 7em;"></span>
                </template>
              </div>
            </div>
          </div>
          <TxNoteField :txid="historyItem.hash" />
        </div>

        <details class="txDetailsCollapse">
          <summary>{{ t('transactionDialog.fullDetails') }}</summary>

          <div style="display: flex; flex-direction: column; gap: 1rem; margin-top: 1rem;">
            <div>
              {{ t('transactionDialog.size') }}
                <span>{{ t('transactionDialog.sizeValue', { bytes: formatDecimal(historyItem.size) }) }}</span>
            </div>
            <div v-if="!isCoinbase">
              {{ t('transactionDialog.fee') }}
                <span>{{ feeText }} (<span :class="{ 'low-fee-rate': isBelowRelayFee(historyItem) }">{{ t('transactionDialog.feeRate', { rate: feeRateText }) }}</span>)</span>
            </div>
            <div v-else>
              {{ t('transactionDialog.feesCollected') }}
                <span>{{ feeText }}</span>
            </div>
          </div>

        <fieldset style="max-height: 200px; overflow: scroll; margin-top: 1rem;">
          <legend style="font-size: medium;">{{ t('transactionDialog.inputs') }}</legend>
          <div v-for="(input, index) in historyItem.inputs" :key="index" class="input" :class="settingsStore.darkMode ? 'dark' : ''">
            <span>{{ index }}: </span>
            <span class="break" :class="store.walletHasAddress(input.address) ? 'thisWalletTag' : ''">{{ isCoinbase ? t('transactionDialog.coinbase') : input.address.split(":")[1] }}</span>
            <div style="margin-left: 25px;">
              <div v-if="!input.token || input.value > 10_000">{{ formatNumber(satsToBch(input.value), 8) }} {{ bchDisplayUnit }}</div>
              <component :is="settingsStore.disableTokenIcons ? 'span' : 'button'" v-if="input.token" :type="settingsStore.disableTokenIcons ? undefined : 'button'" class="plain-button" @click="loadTokenMetadata(input.token!.category, input.token?.nft?.commitment)">
                <span v-if="input.token.amount > 0n"> {{ " " + tokenAmountDisplay(input.token.amount, input.token.category) }}</span>
                <span> {{ " " + (store.bcmrRegistries?.[input.token.category]?.token?.symbol ?? input.token.category.slice(0, 8)) }}</span>
                <span v-if="input.token?.nft"> NFT</span>
                <TokenIcon
                  style="margin-left: 0.5rem; vertical-align: sub;"
                  :token-id="input.token.category"
                  :icon-url="!settingsStore.disableTokenIcons ? store.tokenIconUrl(input.token.category) : undefined"
                  :size="20"
                />
              </component>
            </div>
          </div>
        </fieldset>

        <fieldset style="max-height: 200px; overflow: scroll; margin-top: 1rem;">
          <legend style="font-size: medium;">{{ t('transactionDialog.outputs') }}</legend>
          <div v-for="(output, index) in historyItem.outputs" :key="index" class="output" :class="settingsStore.darkMode ? 'dark' : ''">
            <span v-if="output.value === 0" class="break">{{ index }}: {{ output.address }}</span>
            <span v-else>{{ index }}: <span class="break" :class="store.walletHasAddress(output.address) ? 'thisWalletTag' : ''">{{ output.address.split(":")[1] }}</span></span>
            <div style="margin-left: 25px;">
              <div v-if="!output.token || output.value > 10_000">{{ formatNumber(satsToBch(output.value), 8) }} {{ bchDisplayUnit }}</div>
              <component :is="settingsStore.disableTokenIcons ? 'span' : 'button'" v-if="output.token" :type="settingsStore.disableTokenIcons ? undefined : 'button'" class="plain-button" @click="loadTokenMetadata(output.token!.category, output.token?.nft?.commitment)">
                <span v-if="output.token.amount > 0n"> {{ " " + tokenAmountDisplay(output.token.amount, output.token.category) }}</span>
                <span> {{ " " + (store.bcmrRegistries?.[output.token.category]?.token?.symbol ?? output.token.category.slice(0, 8)) }}</span>
                <span v-if="output.token?.nft"> NFT</span>
                <TokenIcon
                  style="margin-left: 0.5rem; vertical-align: sub;"
                  :token-id="output.token.category"
                  :icon-url="!settingsStore.disableTokenIcons ? store.tokenIconUrl(output.token.category) : undefined"
                  :size="20"
                />
              </component>
            </div>
          </div>
        </fieldset>

        </details>

      </fieldset>
    </q-card>
  </q-dialog>
</template>

<style scoped>
  .dialogFieldset{
    padding: 3rem;
    width: 500px;
    max-width: 100%;
  }
  .input:nth-child(odd) {
    background-color: var(--color-background-soft);
  }
  .output:nth-child(odd) {
    background-color: var(--color-background-soft);
  }
  .input.dark:nth-child(odd) {
    background-color: #232326;
  }
  .output.dark:nth-child(odd) {
    background-color: #232326;
  }
  .break {
    word-break: break-all;
  }
  /* the balance change amount uses the same colors and token chips as the history list rows */
  .balanceChange {
    font-family: monospace;
  }
  .balanceChangeFiat {
    opacity: 0.75;
  }
  .tokenChanges {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
  }
  .token-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 1px solid var(--surface-line-strong);
    background-color: var(--surface-subtle);
    border-radius: 14px;
    padding: 2px 10px 2px 4px;
    font-size: 0.85em;
  }
  .chip-value {
    font-family: monospace;
    white-space: nowrap;
  }
  .chip-symbol {
    word-break: break-word;
  }
  .positive {
    color: var(--color-primary);
  }
  .negative {
    color: rgb(188, 30, 30);
  }
  body.dark .negative {
    color: #ef9a9a;
  }
  .txDetailsCollapse {
    margin-top: 1rem;
  }
  .txDetailsCollapse summary {
    display: list-item;
    cursor: pointer;
  }
  .thisWalletTag{
    color: hsla(160, 100%, 37%, 1)
  }
  /* same amber pill as the history rows, the info popup carries the explanation */
  .warning-badge {
    display: inline-block;
    margin-left: 2px;
    padding: 0 7px;
    border-radius: 9px;
    font-size: 0.8em;
    font-weight: 600;
    vertical-align: middle;
    background-color: rgba(230, 162, 60, 0.18);
    color: #e6a23c;
  }
  /* the rate itself is tinted when it sits below what nodes relay by default */
  .low-fee-rate {
    color: #e6a23c;
    font-weight: 600;
  }

  @media only screen and (max-width: 450px) {
    .dialogFieldset{
      padding: 2rem; 
    }
  }
</style>