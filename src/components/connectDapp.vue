<script setup lang="ts">
  import { dappsAvailableOn } from 'src/utils/wallet/networks'
  import { ref, computed, watch } from 'vue'
  import { useQuasar } from 'quasar';
  import { storeToRefs } from 'pinia';
  import { useI18n } from 'vue-i18n'
  import { useStore } from 'src/stores/store'
  import { menuSectionViewBase } from 'src/stores/constants'
  import { useWalletconnectStore } from 'src/stores/walletconnectStore'
  import { useCashconnectStore } from 'src/stores/cashconnectStore';
  import { useWizardconnectStore } from 'src/stores/wizardconnectStore';
  import { waitForInitialized } from 'src/utils/utils'
  import { confirmDialog } from 'src/utils/txHelpers'
  import { isWalletConnectUri, isCashConnectUri, isWizardConnectUri, isScannableDappUri } from 'src/utils/dapp/dappUri';
  import QrCodeDialog from './qr/qrCodeScanDialog.vue';
  import QrScanButton from './qr/qrScanButton.vue';

  // Components.
  import WCSessions from 'src/components/walletconnect/WCSessions.vue'
  import CCSessions from 'src/components/cashconnect/CCSessions.vue'
  import WizSessions from 'src/components/wizardconnect/WizSessions.vue'
  import DappActivityButton from 'src/components/history/dappActivityButton.vue'
  import InfoPopup from 'src/components/general/InfoPopup.vue'
  import { useSettingsStore } from 'src/stores/settingsStore';
  import { caughtErrorToString } from 'src/utils/errorHandling';

  const $q = useQuasar();
  const store = useStore()
  const settingsStore = useSettingsStore();
  const { t } = useI18n()

  const walletconnectStore = useWalletconnectStore()
  // Note: web3wallet starts off undefined, so we want the reactive reference.
  const { web3wallet } = storeToRefs(walletconnectStore)
  const cashconnectStore = useCashconnectStore();
  const wizardconnectStore = useWizardconnectStore();

  // Props.
  const props = defineProps<{
    dappUriUrlParam: string | undefined
  }>()

  // State.
  const dappUriInput = ref("");
  const showQrCodeDialog = ref(false);

  // Single shared empty state for the unified sessions box (the per-method
  // sections in the child components hide themselves when empty)
  const hasNoSessions = computed(() =>
    !Object.keys(walletconnectStore.activeSessions ?? {}).length &&
    !Object.keys(cashconnectStore.sessions).length &&
    !Object.keys(wizardconnectStore.connections).length
  );

  // WizardConnect requires an HD wallet (see wizardconnectStore.pair)
  const isHdWallet = computed(() => settingsStore.getWalletType(store.activeWalletName) === 'hd');

  // the relays' inits have no timeout of their own, so a hung one would keep a pairing waiting for good
  const DAPP_INIT_TIMEOUT_MS = 20_000;
  const connecting = ref(false);

  // Shared connect path for all entry points (URL param / deep link, URI input, QR scan).
  // Returns whether pairing succeeded; errors are surfaced as error notifications.
  async function pairDapp(dappUri: string): Promise<boolean> {
    // a link arriving meanwhile is kept in the field, to connect with once this one is done
    if (connecting.value) {
      dappUriInput.value = dappUri;
      return false;
    }
    connecting.value = true;
    try {
      // Wait for the dapp connection stores to finish their init attempt (success or failure);
      // pairing a protocol whose init failed will error below and surface a notification
      const { dappConnectionStoresInitDone } = storeToRefs(store);
      await Promise.race([
        waitForInitialized(dappConnectionStoresInitDone),
        new Promise((_, reject) => setTimeout(() => reject(new Error(t('dapp.errors.relayTimeout'))), DAPP_INIT_TIMEOUT_MS)),
      ]);

      // If the URI begins with "wc:" (walletconnect)...
      if(isWalletConnectUri(dappUri)) {
        if(!web3wallet.value) throw new Error(t('walletConnect.errors.notInitialized'));
        await web3wallet.value.core.pairing.pair({ uri: dappUri });
      }

      // Otherwise, if the URI begins with "bch-cc-v1:" (cashconnect v1)...
      else if (isCashConnectUri(dappUri)) {
        await cashconnectStore.pair(dappUri);
      }

      // Otherwise, if the URI begins with "wiz:" (wizardconnect)...
      else if (isWizardConnectUri(dappUri)) {
        // a single-address wallet is told where to convert instead of the error pairing would give;
        // the URI goes in the input from a scan or deep link too, so after converting only Connect
        // has to be pressed again
        if (!isHdWallet.value && dappsAvailableOn(store.network)) {
          dappUriInput.value = dappUri;
          connecting.value = false;
          await offerConversionForWizardConnect();
          return false;
        }
        await wizardconnectStore.pair(dappUri);
      }

      // Otherwise, if it does not match CC, WC or WIZ, throw an error.
      else {
        throw new Error(t('dapp.errors.invalidUri'));
      }

      return true;
    } catch(error) {
      const errorMessage = caughtErrorToString(error)
      console.error(errorMessage)
      // kept in the field, so trying again is a press of Connect, also for a deep link or a scan
      dappUriInput.value = dappUri;
      $q.notify({
        message: errorMessage,
        icon: 'warning',
        color: 'negative'
      })
      return false;
    } finally {
      connecting.value = false;
    }
  }

  // explains the limit and leads to Manage wallets, where converting is its own decision
  async function offerConversionForWizardConnect() {
    const goToManageWallets = await confirmDialog(
      t('dapp.wizardConnectNeedsHd.title'),
      t('dapp.wizardConnectNeedsHd.message'),
      t('dapp.wizardConnectNeedsHd.goButton')
    );
    if (!goToManageWallets) return;
    // Manage wallets is section 5 of the menu page
    store.changeView(menuSectionViewBase + 5);
  }

  // Handle Props.
  function isSessionRequest(uri: string): boolean {
    const isSigningRequest = uri.includes("?requestId=");
    return !isSigningRequest;
  }

  async function checkDappUriUrlParam(){
    const dappUriUrlParam = props.dappUriUrlParam;
    if(!dappUriUrlParam) return;
    // A WalletConnect URI with ?requestId= is a signing request for an existing session
    // (delivered over the relay) — pairing again with the already-used URI would throw
    if(isWalletConnectUri(dappUriUrlParam) && !isSessionRequest(dappUriUrlParam)) return;
    await pairDapp(dappUriUrlParam);
  }
  void checkDappUriUrlParam()
  watch(props, async() => {
    await checkDappUriUrlParam()
  })

  // Handle URI input field & QR scans.
  async function connectDappUriInput(dappUri: string) {
    const paired = await pairDapp(dappUri);
    // Keep the input on failure so the URI can be inspected or corrected
    if(paired) dappUriInput.value = '';
  }

  const qrDecode = async (content: string) => {
    await connectDappUriInput(content)
  }
  const qrFilter = (content: string) => isScannableDappUri(content) || t('dapp.errors.notValidUri')
</script>

<template>
    <fieldset class="item" style="padding-bottom: 1.5rem;">
      <legend>{{ t('dapp.title') }}</legend>
      <div v-if="!dappsAvailableOn(store.network)" style="margin-bottom: 10px; color: grey;">
        {{ t('dapp.unavailableOnNetwork', { network: store.network }) }}
      </div>
      <div style="margin-bottom: 10px;">
        {{ t('dapp.connectText') }}
        <!-- WizardConnect requires an HD wallet, so the listed connection methods depend on the wallet type -->
        <InfoPopup>
          <div>{{ t(isHdWallet ? 'dapp.supportedMethods' : 'dapp.supportedMethodsSingleAddress') }}</div>
          <div v-if="!isHdWallet" class="info-popup-note">{{ t('dapp.supportedMethodsNote') }}</div>
        </InfoPopup>
      </div>
      <div style="display: flex; gap: 0.5rem; ">
        <input @keyup.enter="() => connectDappUriInput(dappUriInput)" v-model="dappUriInput" :placeholder="t('dapp.uriPlaceholder')" :disabled="connecting" style="margin-bottom: 10px;">
        <QrScanButton style="height: 43px;" :disabled="connecting" @click="showQrCodeDialog = true" />
      </div>
      <div style="display: flex; flex-wrap: wrap; justify-content: center; gap: 2rem; margin-bottom: 5px">
        <input @click="() => connectDappUriInput(dappUriInput)" type="button" class="primaryButton" :value="t('dapp.connectButton')" :disabled="connecting">
      </div>
      <div v-if="connecting" class="dapp-connecting">
        {{ t('dapp.connecting') }} <q-spinner-dots size="16px" />
      </div>
    </fieldset>

    <fieldset class="item sessions-fieldset">
      <legend>{{ t('dapp.sessionsTitle') }}</legend>
      <div class="sessions-body">
        <DappActivityButton class="sessions-activity-button" />
        <WCSessions />
        <CCSessions />
        <WizSessions />
        <div v-if="hasNoSessions" class="sessions-empty">{{ t('dapp.noActiveSessions') }}</div>
      </div>
    </fieldset>

    <i18n-t keypath="dapp.exploreDapps" tag="div" class="explore-dapps-note">
      <template #link>
        <a href="https://tokenaut.cash/dapps" target="_blank" rel="noopener" class="explore-dapps-link">Tokenaut.cash</a>
      </template>
    </i18n-t>

    <div v-if="showQrCodeDialog">
      <QrCodeDialog @hide="() => showQrCodeDialog = false" @decode="qrDecode" :filter="qrFilter"/>
    </div>
</template>

<style>
.dapp-connecting {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 10px;
  color: grey;
}
  /* Shared heading style for the per-method sections rendered by the child components */
  .sessions-section-heading {
    font-weight: 600;
    margin: 8px 0 2px;
  }
  /* a fieldset does not shrink below its content's widest unbreakable string by default, so a long
     dapp url or name would push it past the screen edge on a phone */
  .sessions-fieldset {
    min-width: 0;
    padding-bottom: 12px;
  }
  /* flow-root keeps the first heading's top margin inside, where the button's offset matches it */
  .sessions-body {
    position: relative;
    display: flow-root;
  }
  /* the activity log's entry point, on the first protocol heading's line: the heading's top
     margin and the session rows' padding line it up with both */
  .sessions-activity-button {
    position: absolute;
    top: 8px;
    right: 7px;
  }
  /* on the first heading's line, like the button beside it */
  .sessions-empty {
    padding: 8px 16px 4px;
  }
  /* on small phones the heading and the button overlap, so the button takes its own line above */
  @media only screen and (max-width: 450px) {
    .sessions-activity-button {
      position: static;
      display: block;
      text-align: right;
    }
    /* the button's own line already spaces it from the legend */
    .sessions-empty {
      padding-top: 0;
    }
  }
  /* Styled like the about-page note on the onboarding page */
  .explore-dapps-note {
    text-align: center;
    color: grey;
    font-size: 14px;
    margin-top: 15px;
  }
  .explore-dapps-link {
    color: var(--color-primary);
    text-decoration: none;
  }
  .explore-dapps-link:hover {
    text-decoration: underline;
  }
</style>
