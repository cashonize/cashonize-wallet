<script setup lang="ts">
  import walletOnboardingView from 'src/components/walletOnboarding.vue'
  import addWalletView from 'src/components/wallets/addWallet.vue'
  import bchWalletView from 'src/components/bchWallet.vue'
  import myTokensView from 'src/components/myTokens.vue'
  import historyView from 'src/components/history/txHistory.vue'
  import menuPage from 'src/components/menuPage.vue'
  import DappActivityButton from 'src/components/history/dappActivityButton.vue'
  import HeaderLogo from 'src/components/general/headerLogo.vue'
  import MainNav from 'src/components/general/mainNav.vue'
  import connectDappView from 'src/components/connectDapp.vue'
  import createTokensView from 'src/components/identities/createTokens.vue'
  import utxoManagement from 'src/components/tools/utxoManagement.vue'
  import sweepPrivateKey from 'src/components/tools/sweepPrivateKey.vue'
  import signVerifyMessageView from 'src/components/tools/signVerifyMessage.vue'
  import exportXpubView from 'src/components/tools/exportXpub.vue'
  import transferAllAssetsView from 'src/components/tools/transferAllAssets.vue'
  import flipstarterView from 'src/components/tools/flipstarterPledge.vue'
  import identitiesView from 'src/components/identities/identitiesPage.vue'
  import addressConverterView from 'src/components/tools/addressConverter.vue'
  import faqPageView from 'src/components/faqPage.vue'
  import appLockView from 'src/components/settings/appLock.vue'
  import receivePaymentView from 'src/components/receivePayment.vue'
  import sendPaymentView from 'src/components/sendPayment.vue'
  import hdAddressesView from 'src/components/hdAddresses.vue'
  import aboutCashonizeView from 'src/components/aboutCashonize.vue'
  import networkStatusView from 'src/components/networkStatus.vue'
  import priceChartView from 'src/components/priceChart.vue'
  import portfolioView from 'src/components/portfolio/portfolioView.vue'
  import { defineComponent, ref, computed, watch, watchEffect, nextTick, onMounted } from 'vue'
  import { storeToRefs } from 'pinia'
  import { waitForInitialized } from 'src/utils/utils'
  import { preloadIcons } from 'src/utils/icons/preloadIcons'
  import { namedWalletExists } from '@cashonize/bch-wallet-lib'
  import { getAllWalletsWithNetworkInfo } from 'src/utils/wallet/dbUtils'
  import { appNetworks, storedAppNetwork, walletDbName, type AppNetwork } from 'src/utils/wallet/networks'
  import { isDappConnectionUri } from 'src/utils/dapp/dappUri'
  import { routeScannedCode } from 'src/utils/scanRouting'
  import { useStore } from 'src/stores/store'
  import { menuSectionViewBase } from 'src/stores/constants'
  import { useIdentitiesStore } from 'src/stores/identitiesStore'
  import { useSettingsStore } from 'src/stores/settingsStore'
  import { Dialog } from 'quasar'
  import IdentitiesFoundDialog from 'src/components/general/identitiesFoundDialog.vue'
  import AndroidBackupNoticeDialog from 'src/components/general/androidBackupNoticeDialog.vue'
  import { takeAndroidBackupNotice, dismissAndroidBackupNotice } from 'src/utils/androidBackupNotice'
  const store = useStore()
  const identitiesStore = useIdentitiesStore()
  const settingsStore = useSettingsStore()
  import { useWindowSize, addressesNavTabMinWidth } from 'src/utils/composables'
  const { width } = useWindowSize();
  import { useQuasar } from 'quasar'
  const $q = useQuasar()
  import { useI18n } from 'vue-i18n'
  const { t } = useI18n()

  // Below the width where Addresses leaves the nav, so the bottom bar holds five tabs
  const navAtBottom = computed(() =>
    !!store.displayView && settingsStore.bottomNavOnMobile && width.value <= addressesNavTabMinWidth
  );
  // the notifies are mounted outside the page, they keep clear of the bar through the body class
  watchEffect(() => document.body.classList.toggle('bottom-nav', navAtBottom.value));

  const props = defineProps<{
    uri: string | undefined
  }>()

  // deliberately also runs during onboarding: creating a wallet switches to the wallet
  // view in the same session, so the preloaded icons are needed moments later
  onMounted(() => preloadIcons());

  const dappUriUrlParam = ref(undefined as undefined|string);
  const bchSendRequest = ref(undefined as undefined|string);
  const wifToSweep = ref(undefined as undefined|string);

  // The currentView and its viewSpecificProps are computed based on 'store.displayView'
  // and passed to a dynamic component wrapped in KeepAlive to preserve state.
  // KeepAlive stays mounted permanently so the views are cached regardless of navigation.
  // The menu page re-renders on navigation, a placeholder component used for the KeepAlive
  const emptyView = defineComponent({ render: () => null })
  // the menu page and the pages under it, which the menuPage component renders all of
  const onMenuPage = computed(() => store.displayView === 5 || (store.displayView ?? 0) >= menuSectionViewBase);
  const currentView = computed(() => {
    if (onMenuPage.value) return emptyView;
    switch (store.displayView) {
      case 1: return bchWalletView;
      case 2: return myTokensView;
      case 3: return historyView;
      case 4: return connectDappView;
      case 6: return createTokensView;
      case 7: return utxoManagement;
      case 8: return sweepPrivateKey;
      case 9: return addWalletView;
      case 10: return hdAddressesView;
      case 11: return aboutCashonizeView;
      case 12: return portfolioView;
      case 13: return signVerifyMessageView;
      case 15: return exportXpubView;
      case 16: return transferAllAssetsView;
      case 17: return receivePaymentView;
      case 18: return flipstarterView;
      case 19: return identitiesView;
      case 20: return addressConverterView;
      case 21: return faqPageView;
      case 22: return appLockView;
      case 23: return sendPaymentView;
      case 24: return networkStatusView;
      case 25: return priceChartView;
      default: return walletOnboardingView; // undefined or 0 shows onboarding
    }
  });

  const viewSpecificProps = computed(() => {
    if (!store._wallet) return {};

    switch (store.displayView) {
      case 1: return { onScanned: openScannedCode };
      case 4: return { dappUriUrlParam: dappUriUrlParam.value };
      case 8: return { wif: wifToSweep.value };
      case 23: return { bchSendRequest: bchSendRequest.value };
      default: return {};
    }
  });
  
  // check if named wallet already exists in indexedDB
  // we use a dbUtil and avoid 'WalletClass.namedExists' which instantiates a wallet + provider
  let walletToLoad = store.activeWalletName;
  let walletNetworks: AppNetwork[] = [];
  for (const network of appNetworks) {
    if (await namedWalletExists(walletToLoad, walletDbName(network))) walletNetworks.push(network);
  }
  let walletExists = walletNetworks.length > 0;

  // If active wallet doesn't exist somehow, try to fall back to any existing wallet
  if (!walletExists) {
    const allWallets = await getAllWalletsWithNetworkInfo();
    const fallbackWallet = allWallets[0];
    if (fallbackWallet) {
      walletToLoad = fallbackWallet.name;
      walletNetworks = fallbackWallet.networks;
      walletExists = true;
      // Update stored active wallet name
      store.activeWalletName = walletToLoad;
      localStorage.setItem('activeWalletName', walletToLoad);
    }
  }

  if(walletExists){
    // initialise wallet on configured network
    let readNetwork = storedAppNetwork();
    // if the wallet is not on the stored network (a wallet on one network, or the fallback
    // wallet), correct the stored network instead of loading a missing wallet
    if (!walletNetworks.includes(readNetwork)) {
      readNetwork = walletNetworks[0]!;
      localStorage.setItem('network', readNetwork);
    }
    const initWallet = await store.loadExistingWallet(walletToLoad, readNetwork);
    await store.setWallet(initWallet);
    store.changeView(1);
    // fire-and-forget promise does not wait on full wallet initialization
    void store.initializeWallet();
    // Refresh the list of available wallets
    void store.refreshAvailableWallets();
  }

  if (import.meta.env.QUASAR_CAPACITOR_MODE && takeAndroidBackupNotice(walletExists, Date.now())) {
    Dialog.create({ component: AndroidBackupNoticeDialog }).onOk(() => dismissAndroidBackupNotice());
  }
  // If no wallet exists, displayView stays undefined and onboarding is shown
  
  // check if session request in URL params passed through props
  if(props?.uri && isDappConnectionUri(props.uri)){
    if(walletExists){
      dappUriUrlParam.value = props.uri
      // Wait for the dapp connection stores to finish their init attempt (success or failure)
      // before switching to the connect view, so pairing there can proceed or error naturally
      const { dappConnectionStoresInitDone } = storeToRefs(store);
      await waitForInitialized(dappConnectionStoresInitDone);
      store.changeView(4);
    } else {
      $q.notify({
        message: t('common.errors.needToInitializeWallet'),
        icon: 'warning',
        color: "grey-7"
      })
    }
  }
  // check if BCH send request is passed through props
  if(props?.uri?.startsWith('bitcoincash:')){
    if(walletExists){
      bchSendRequest.value = props.uri
      store.changeView(23);
    } else {
      $q.notify({
        message: t('common.errors.needToInitializeWallet'),
        icon: 'warning',
        color: "grey-7"
      })
    }
  }
  // check if sweep request is passed through props
  if(props?.uri?.startsWith('bch-wif:')){
    if(walletExists){
      wifToSweep.value = props.uri
      store.changeView(8);
    } else {
      $q.notify({
        message: t('common.errors.needToInitializeWallet'),
        icon: 'warning',
        color: "grey-7"
      })
    }
  }

  watch(props, () => {
    // check live wallet state, not the setup-time walletExists: a wallet may have been created via onboarding since
    if(!store._wallet) return
    // check if session request in URL params passed through props
    if(props?.uri && isDappConnectionUri(props.uri)){
      dappUriUrlParam.value = props.uri
      store.changeView(4);
    }
    // check if BCH send request is passed through props
    if(props?.uri?.startsWith('bitcoincash:')){
      bchSendRequest.value = props.uri
      store.changeView(23);
    }
    // check if sweep request is passed through props
    if(props?.uri?.startsWith('bch-wif:')){
      wifToSweep.value = props.uri
      store.changeView(8);
    }
  })

  // A code from the general scanner goes to the page that takes it, the way a deep link does.
  // The page reads it from its prop, which only reaches a view while it is the one shown: so the
  // view is opened first, and the prop emptied before it is set, for a code scanned twice to count.
  async function openScannedCode(content: string) {
    const route = routeScannedCode(content, store.network, store.wallet.networkPrefix);
    if ('error' in route) return;
    const targets = {
      send: { uri: bchSendRequest, view: 23 },
      connect: { uri: dappUriUrlParam, view: 4 },
      sweep: { uri: wifToSweep, view: 8 },
    };
    const target = targets[route.page];
    store.changeView(target.view);
    target.uri.value = undefined;
    await nextTick();
    target.uri.value = content;
  }

  // The store says what to announce; the dialog is opened here and the request cleared. The
  // passes at open announce one after another, so the dialog waits a moment and says them all.
  let announcementTimer: ReturnType<typeof setTimeout> | undefined;
  watch(() => identitiesStore.announcement, (pending) => {
    if (!pending || announcementTimer) return;
    announcementTimer = setTimeout(() => {
      announcementTimer = undefined;
      const taken = identitiesStore.takeAnnouncement();
      if (!taken?.ids.length) return;
      Dialog.create({ component: IdentitiesFoundDialog, componentProps: { ids: taken.ids, sources: taken.sources } })
        .onOk((payload: { learn: boolean }) => {
          if (payload.learn) identitiesStore.requestLearn();
          store.changeView(19);
        });
    }, 500);
  });
</script>

<template>
  <header>
    <HeaderLogo />
    <div v-if="navAtBottom && settingsStore.dappActivityInNav" class="header-dapp-activity">
      <DappActivityButton icon-only />
    </div>
    <MainNav v-if="store.displayView && !navAtBottom" position="top" />
  </header>
  <main style="margin: 20px auto; max-width: 78rem;">
    <KeepAlive>
      <component :is="currentView" v-bind="viewSpecificProps"/>
    </KeepAlive>
    <menuPage v-if="onMenuPage" />
  </main>
  <MainNav v-if="navAtBottom" position="bottom" />
</template>

<style scoped>
header {
  position: relative;
}
/* the header keeps the dApp activity icon when the tabs move to the bottom */
.header-dapp-activity {
  position: absolute;
  top: calc(15px + var(--safe-area-inset-top, 0px));
  right: 12px;
}
</style>
