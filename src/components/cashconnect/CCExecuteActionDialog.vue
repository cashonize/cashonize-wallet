<script setup lang="ts">
import { computed, ref } from 'vue';
import { useDialogPluginComponent } from 'quasar'
import { encodeExtendedJson } from '@cashconnect-js/core/primitives';
import { type TemplateSegment, type UTXOSnapshot, type UTXOBalanceChanges } from '@cashconnect-js/core/templates';
import { type ExecuteActionRequest, type ExecuteActionResponse } from '@cashconnect-js/nostr';
import { type WalletSession, formatSegment, formatOraclePrice, formatOracleNumeratorUnitCode, formatOracleDenominatorUnitCode, calculateBalanceChanges } from '@cashconnect-js/nostr/wallet';
import { convertToCurrency, formatFiatAmount, formatTokenAmount, sanitizeUrl } from 'src/utils/utils';
import { binToHex } from "@bitauth/libauth";
import { useStore } from 'src/stores/store';
import { useSettingsStore } from 'src/stores/settingsStore';
import { caughtErrorToString } from 'src/utils/errorHandling';
import { type BcmrTokenResponse } from 'src/utils/zodValidation';
import { useI18n } from 'vue-i18n';
import { useAppLockStore } from 'src/stores/appLockStore';
const { t } = useI18n()
import CCExpansionItem from './CCExpansionItem.vue';
import InfoPopup from 'src/components/general/InfoPopup.vue';

const store = useStore()
const settingsStore = useSettingsStore()

const props = defineProps<{
  session: WalletSession,
  request: ExecuteActionRequest,
  response: ExecuteActionResponse,
}>()

defineEmits([
  ...useDialogPluginComponent.emits
])

const { dialogRef, onDialogHide, onDialogOK, onDialogCancel } = useDialogPluginComponent()

// approving is a spend, so the app lock's PIN is asked first; backing out leaves the request open
async function approve() {
  if (await useAppLockStore().confirmPin()) onDialogOK()
}

const safeUrl = sanitizeUrl(props.session.dapp.url);
const exchangeRate = computed(() => store.exchangeRate);

//-----------------------------------------------------------------------------
// Wallet Balance
//-----------------------------------------------------------------------------

// Calculate Balance Changes.
const balanceChanges: UTXOBalanceChanges = calculateBalanceChanges(props.response.utxos, (utxo) => store.ownsLockingBytecode(utxo.lockingBytecode));

// Helper to detect whether Wallet Balance has changed.
const hasBalanceChanges =
  balanceChanges.bch !== 0n ||
  Object.values(balanceChanges.tokens).some(
    (tokenChange) => tokenChange.amount !== 0n || tokenChange.nftsConsumed.length > 0 || tokenChange.nftsEmitted.length > 0
  );

//-----------------------------------------------------------------------------
// Tokens
//-----------------------------------------------------------------------------

// State to store fetched token info from BCMR.
const tokens = ref<{ [categoryId: string]: BcmrTokenResponse }>({});

function getTokenName(categoryId: string | number) {
  // NOTE: This is a remote payload, so we wrap in a try/catch for graceful failure.
  try {
    const tokenInfo = tokens.value[categoryId];

    if(!tokenInfo) {
      return categoryId;
    }

    return tokenInfo.name || t('cashConnect.executeAction.unknownToken');
  } catch(error) {
    const errorMessage= caughtErrorToString(error)
    console.error(errorMessage);

    return categoryId;
  }
}

async function fetchAndSetTokenInfo(tokenId: string) {
  try {
    const tokenInfo = await store.fetchTokenInfo(tokenId);
    tokens.value[tokenId] = tokenInfo;
  } catch(error) {
    const errorMessage = caughtErrorToString(error)
    console.error(errorMessage);
  }
}

const allowedTokens = props.session.allowedTokens ?? [];

// fire-and-forget promises
for (const tokenId of new Set([...allowedTokens, ...Object.keys(balanceChanges.tokens)])) {
  void fetchAndSetTokenInfo(tokenId);
}

// Which NFT a balance row is about: the snapshots in nftsConsumed/nftsEmitted always carry
// one, but the type leaves it optional, so fall back to an empty detail rather than fail.
function nftDetail(snapshot: UTXOSnapshot): string {
  const nft = snapshot.token?.nft;
  if(!nft) return '';
  const commitment = nft.commitment.length ? binToHex(nft.commitment) : '';
  return commitment ? `${nft.capability}: ${commitment}` : nft.capability;
}

//-----------------------------------------------------------------------------
// Formatting Utils
//-----------------------------------------------------------------------------

function formatSegmentCustom(segment: TemplateSegment) {
  // Over-ride segment types that need dynamic data.
  if(typeof segment === 'object') {
    switch (segment.type) {
      // NOTE: These utilities are provided as a convenience and use hard-coded GP Oracle Data.
      //       Ideally, in future, wallets will store Oracles directly.
      // NOTE: We cannot have Actions provide Metadata directly yet as GP does not support an OPERATOR_SIGNATURE metadata type yet.
      //       See: https://gitlab.com/GeneralProtocols/priceoracle/relay-server/-/issues/182#note_2691853526
      //       The implication here would be that someone could provide metadata for an untrusted Oracle Public Key.
      case 'priceOracle.priceValue': return formatOraclePrice(segment);
      case 'priceOracle.numeratorUnitCode': return formatOracleNumeratorUnitCode(segment);
      case 'priceOracle.denominatorUnitCode': return formatOracleDenominatorUnitCode(segment);
    }
  }

  // Fallback to CashConnect default.
  return formatSegment(segment);
}

// A balance change with its sign spaced off, as base units in the given decimals
function signedAmount(baseUnits: bigint, decimals: number | undefined): string {
  const formatted = formatTokenAmount(baseUnits < 0n ? -baseUnits : baseUnits, decimals);
  if (baseUnits === 0n) return formatted;
  return baseUnits > 0n ? `+ ${formatted}` : `- ${formatted}`;
};
</script>

<template>
  <q-dialog ref="dialogRef" @hide="onDialogHide" transition-show="scale" persistent>
    <q-card class="dialogCard">
      <fieldset class="cc-modal-fieldset">
        <legend class="cc-modal-fieldset-legend">
          <template v-if="response.meta?.title">
            <span v-for="(segment, i) in response.meta?.title" :key="i">
              {{ formatSegmentCustom(segment) }}
            </span>
          </template>
          <template v-else>
            {{ t('cashConnect.executeAction.untitledAction') }}
          </template>
        </legend>

        <!-- Origin -->
        <q-item>
          <q-item-section avatar>
            <q-img :src="session.dapp.icon ?? ''" style="max-width:64px; max-height:64px;" />
          </q-item-section>
          <q-item-section>
            <q-item-label>{{ session.dapp.name }}</q-item-label>
            <q-item-label>
              <a v-if="safeUrl" :href="safeUrl" target="_blank">{{ session.dapp.url }}</a>
              <span v-else style="color: var(--color-error);">{{ t('common.unsafeUrl') }}</span>
            </q-item-label>
          </q-item-section>
        </q-item>

        <hr style="margin-top:1em; margin-bottom: 1em" />

        <div class="wrapping-pre" style="font-size: medium;">
          <template v-if="response.meta?.description">
            <template v-for="(segment, i) in response.meta?.description" :key="i">
              <span v-if="typeof segment === 'string'">{{ segment }}</span>
              <span v-else class="green" style="font-weight:bold">{{ formatSegmentCustom(segment) }}</span>
            </template>
          </template>
          <template v-else>
            {{ t('cashConnect.executeAction.noDescription') }}
          </template>
        </div>

        <hr style="margin-top:1em; margin-bottom: 1em" />

        <template v-if="hasBalanceChanges">
          <div class="cc-modal-heading" style="margin-top: 1rem;">{{ t('cashConnect.executeAction.balanceChange') }}</div>
          <div>
            {{ signedAmount(balanceChanges.bch, 8) + ' BCH ' }}
            <template v-if="exchangeRate">
              ({{ formatFiatAmount(convertToCurrency(balanceChanges.bch, exchangeRate), settingsStore.currency) }})
            </template>
          </div>
          <div v-for="(tokenChange, category) of balanceChanges.tokens" :key="category">
            <div v-if="tokenChange.amount !== 0n">
              <span>{{ signedAmount(tokenChange.amount, tokens[category]?.token?.decimals) }} <InfoPopup><template #trigger><span class="info-popup-text-trigger">{{ getTokenName(category) }}</span></template><span style="overflow-wrap: anywhere">{{ category }}</span></InfoPopup></span>
            </div>
            <div v-for="(nft, index) of tokenChange.nftsConsumed" :key="'consumed-' + category + '-' + index">
              <span>- <InfoPopup><template #trigger><span class="info-popup-text-trigger">{{ getTokenName(category) }} NFT</span></template><span style="overflow-wrap: anywhere">{{ nftDetail(nft) }}</span></InfoPopup></span>
            </div>
            <div v-for="(nft, index) of tokenChange.nftsEmitted" :key="'emitted-' + category + '-' + index">
              <span>+ <InfoPopup><template #trigger><span class="info-popup-text-trigger">{{ getTokenName(category) }} NFT</span></template><span style="overflow-wrap: anywhere">{{ nftDetail(nft) }}</span></InfoPopup></span>
            </div>
          </div>

          <hr style="margin-top:1em; margin-bottom: 1em" />
        </template>

        <q-expansion-item :label="t('cashConnect.executeAction.advanced')">
          <!-- NOTE: The "content-inset-level" property pushes these too far in, so we pad manually. -->
          <div class="q-pl-md">
            <CCExpansionItem :title="t('cashConnect.executeAction.inputParameters')" :caption="t('cashConnect.executeAction.inputParametersCaption')">
              <pre class="wrapping-pre">{{ encodeExtendedJson(request.params, 2) }}</pre>
            </CCExpansionItem>

            <!-- NOTE: Eventually we will show Instructions/Resolutions too, but the payload for this is still WIP. -->

            <CCExpansionItem :title="t('cashConnect.executeAction.returnedData')" :caption="t('cashConnect.executeAction.returnedDataCaption')">
              <pre class="wrapping-pre">{{ encodeExtendedJson({ data: response.data, transactions: response.transactions }, 2) }}</pre>
            </CCExpansionItem>
          </div>
        </q-expansion-item>

        <hr style="margin-top: 1rem;"/>

        <!-- Approve/Reject Buttons -->
        <div style="margin: 2rem 0; display: flex; gap: 1rem;" class="justify-center">
          <input type="button" class="primaryButton" :value="t('cashConnect.executeAction.approveButton')" @click="approve()">
          <input type="button" :value="t('cashConnect.executeAction.rejectButton')" @click="onDialogCancel">
        </div>
      </fieldset>
    </q-card>
  </q-dialog>
</template>

<style scoped>
  .break-hex-string {
    word-wrap: break-word;      /* Legacy name */
    overflow-wrap: break-word;  /* Modern name (same property) */
    word-break: break-all;      /* Forces breaks at any character */
  }
  .wrapping-pre {
    white-space: pre-wrap;       /* CSS3 standard */
    word-wrap: break-word !important;       /* For older browsers */
    overflow-wrap: break-word !important;   /* Modern property */
    word-break: break-word;
    font-size: x-small;
  }
</style>
