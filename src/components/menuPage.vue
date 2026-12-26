<script setup lang="ts">
  import { appNetworks, walletDbName, type AppNetwork } from 'src/utils/wallet/networks'
  import EmojiItem from './general/emojiItem.vue'
  import InfoPopup from './general/InfoPopup.vue'
  import MenuRow from './general/MenuRow.vue'
  import { CurrencyShortNames, type Currency } from 'src/interfaces/interfaces'
  import BackRow from './general/BackRow.vue'
  import backupWallet from './wallets/backupWallet.vue'
  import walletsOverview from './wallets/walletsOverview.vue'
  import LanguageSelector from './general/LanguageSelector.vue'
  import ThemeSelect from './general/ThemeSelect.vue'
  import { computed, ref, watch } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { useStore } from '../stores/store'
  import { menuSectionViewBase } from '../stores/constants'
  import { useIdentitiesStore } from '../stores/identitiesStore'
  import { useAppLockStore } from '../stores/appLockStore'
  import { useEncryptionStore } from '../stores/encryptionStore'
  import { vaultDbName } from 'src/utils/wallet/walletVault'
  import { useSettingsStore, removeSettingsMenuKeys } from '../stores/settingsStore'
  import { useWalletconnectStore } from '../stores/walletconnectStore'
  import { useCashconnectStore } from '../stores/cashconnectStore'
  import { useWizardconnectStore } from '../stores/wizardconnectStore'
  import { getElectrumCacheSize, clearElectrumCache } from "src/utils/cacheUtils";
  import { removeAllTransactionIndexes } from "src/utils/history/transactionIndex";
  import { removeAllCashConnectSessions } from "src/utils/dapp/ccSessionStore";
  import { displayAndLogError } from "src/utils/errorHandling";
  import { chaingraphGraphqlUrl, electrumWssUrl, formatFiatAmount } from 'src/utils/utils'
  import { formatDecimal, formatFixed, numberFormats } from 'src/utils/numberFormat'
  import { curatedElectrumServers } from 'src/utils/wallet/electrumServers'
  import { queryBlockHeight } from 'src/queryChainGraph'
  import { confirmDialog } from 'src/utils/txHelpers'
  import { chipnetCopyState, tiedChipnetCopy, type ChipnetCopyState } from 'src/utils/wallet/tiedWallets'
  import { maxWallets } from 'src/utils/wallet/walletUtils'
  import { Notify } from 'quasar'
  import { useWindowSize, addressesNavTabMinWidth } from 'src/utils/composables'
  const store = useStore()
  const identitiesStore = useIdentitiesStore()
  const appLock = useAppLockStore()
  const encryption = useEncryptionStore()
  // missing on a page served over plain http
  const canEncrypt = window.isSecureContext
  const settingsStore = useSettingsStore()
  const walletconnectStore = useWalletconnectStore()
  const cashconnectStore = useCashconnectStore()
  const wizardconnectStore = useWizardconnectStore()
  const { t } = useI18n()
  const { width } = useWindowSize();
  const isMobile = computed(() => width.value < 480)

  const isBrowser = import.meta.env.QUASAR_SPA_MODE;
  const isDesktop = import.meta.env.QUASAR_ELECTRON_MODE;
  const isCapacitor = import.meta.env.QUASAR_CAPACITOR_MODE;
  const applicationVersion = import.meta.env.version

  // Which page under the menu page shows, 0 for the page itself. Each is a view of its own, so the
  // browser's and the phone's back button lead up a level, as the back row does.
  type MenuSection = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
  const settingsSection = computed(() => {
    const view = store.displayView ?? 0;
    return (view >= menuSectionViewBase ? view - menuSectionViewBase : 0) as MenuSection;
  });
  const openSection = (section: MenuSection) => store.changeView(menuSectionViewBase + section);
  const sectionTitleKeys = ['nav.menu', 'settings.menu.backupWallet', 'settings.menu.userOptions',
    'settings.menu.advancedSettings', 'settings.menu.developerSettings', 'settings.menu.manageWallets',
    'settings.menu.localization', 'settings.menu.tokenSettings', 'settings.menu.dataAndStorage',
    'settings.menu.appearance', 'settings.title', 'settings.menu.tools'] as const;
  const sectionTitle = computed(() => t(sectionTitleKeys[settingsSection.value]));
  const walletTools = [
    { view: 7, name: 'utxoManagement', icon: 'layers', hdOnly: false },
    { view: 8, name: 'sweepPrivateKey', icon: 'cleaning_services', hdOnly: false },
    { view: 16, name: 'transferAllAssets', icon: 'send', hdOnly: false },
    { view: 6, name: 'createTokens', icon: 'add_circle', hdOnly: false },
    { view: 18, name: 'flipstarter', icon: 'volunteer_activism', hdOnly: false },
    { view: 13, name: 'signVerifyMessage', icon: 'draw', hdOnly: false },
    { view: 15, name: 'exportXpub', icon: 'ios_share', hdOnly: true },
    { view: 20, name: 'addressConverter', icon: 'swap_horiz', hdOnly: false },
  ] as const;
  const settingsSections = [
    { section: 2, name: 'userOptions', icon: 'tune' },
    { section: 9, name: 'appearance', icon: 'palette' },
    { section: 7, name: 'tokenSettings', icon: 'sym_o_toll' },
    { section: 6, name: 'localization', icon: 'language' },
    { section: 3, name: 'advancedSettings', icon: 'dns' },
    { section: 8, name: 'dataAndStorage', icon: 'folder' },
    { section: 4, name: 'developerSettings', icon: 'code' },
  ] as const;
  const isHdWallet = computed(() => settingsStore.getWalletType(store.activeWalletName) === 'hd');
  const indexedDbCacheSizeMB = ref(undefined as undefined | number);
  const localStorageSizeMB = ref(undefined as undefined | number);
  
  // basic settings
  const selectedCurrency = ref(settingsStore.currency);
  const currencies = Object.keys(CurrencyShortNames) as Currency[];
  const selectedUnit = ref(settingsStore.bchUnit);
  const qrAnimation = ref(settingsStore.qrAnimation);
  const dateFormat = ref(settingsStore.dateFormat);
  const selectedNumberFormat = ref(settingsStore.numberFormat);
  const selectedExplorer = ref(store.explorerUrl);
  // user options
  const confirmBeforeSending = ref(settingsStore.confirmBeforeSending);
  const selectedShowSwap = ref(settingsStore.showCauldronSwap);
  const selectedShowCauldronFTValue = ref(settingsStore.showCauldronFTValue);
  const selectedAllowDappIdentitySpends = ref(settingsStore.allowDappIdentitySpends);
  const selectedTokenBurn = ref(settingsStore.tokenBurn);
  const enableQrScan = ref(settingsStore.qrScan);
  const dappActivityInNav = ref(settingsStore.dappActivityInNav);
  const addressesInNav = ref(settingsStore.addressesInNav);
  const bottomNavOnMobile = ref(settingsStore.bottomNavOnMobile);
  const primaryBalance = ref(settingsStore.primaryBalance);
  const greenActionButtons = ref(settingsStore.greenActionButtons);
  // advanced settings, for the active network's options: opening a wallet of another network
  // leaves this view, so the network is the same for as long as it is open
  const activeNetwork = store.network;
  const selectedElectrumMode = ref(settingsStore.electrumMode[activeNetwork]);
  const predefinedElectrumServers = curatedElectrumServers[activeNetwork];
  const storedElectrumServer = settingsStore.electrumServer[activeNetwork];
  const isCustomElectrumServer = !predefinedElectrumServers.includes(storedElectrumServer);
  const selectedElectrumServer = ref(isCustomElectrumServer ? "custom" : storedElectrumServer);
  const customElectrumServer = ref(isCustomElectrumServer ? storedElectrumServer : "127.0.0.1");
  function isLocalServer(serverInput: string) {
    // The custom server may carry a ":port" suffix, the check is about the host
    const host = serverInput.trim().split(":")[0] ?? "";
    return host === "localhost" || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  }
  const isLocalElectrumServer = computed(() => isLocalServer(customElectrumServer.value));
  // the first entry is labeled as the default, keep it in sync with settingsStore
  const predefinedIpfsGateways = [
    "https://ipfs.filebase.io/ipfs/",
    "https://ipfs.pat.mn/ipfs/",
    "https://ipfs.io/ipfs/",
    "https://dweb.link/ipfs/"
  ];
  const storedIpfsGateway = settingsStore.ipfsGateway;
  const isCustomIpfsGateway = !predefinedIpfsGateways.includes(storedIpfsGateway);
  const selectedIpfsGateway = ref(isCustomIpfsGateway ? "custom" : storedIpfsGateway);
  const customIpfsGateway = ref(isCustomIpfsGateway ? storedIpfsGateway : "http://localhost:8080/ipfs/");
  // Per network like electrum, the first entry the default. A network without one has "" (none)
  // as its default, and a custom instance or indexer can still be set.
  const predefinedChaingraphs: Record<AppNetwork, string[]> = {
    mainnet: ["https://gql.chaingraph.pat.mn/v1/graphql"],
    chipnet: [],
    testnet4: [],
  };
  const storedChaingraph = settingsStore.chaingraph[activeNetwork];
  const isCustomChaingraph = storedChaingraph !== "" && !predefinedChaingraphs[activeNetwork].includes(storedChaingraph);
  const selectedChaingraph = ref(isCustomChaingraph ? "custom" : storedChaingraph);
  const customChaingraph = ref(isCustomChaingraph ? storedChaingraph : "");
  const predefinedCauldronIndexers: Record<AppNetwork, string[]> = {
    mainnet: ["https://indexer.riften.net", "https://indexer.cauldron.quest"],
    chipnet: ["https://indexer-chipnet.riften.net"],
    testnet4: [],
  };
  const storedCauldronIndexer = settingsStore.cauldronIndexer[activeNetwork];
  const isCustomCauldronIndexer = storedCauldronIndexer !== "" && !predefinedCauldronIndexers[activeNetwork].includes(storedCauldronIndexer);
  const selectedCauldronIndexer = ref(isCustomCauldronIndexer ? "custom" : storedCauldronIndexer);
  const customCauldronIndexer = ref(isCustomCauldronIndexer ? storedCauldronIndexer : "");
  const predefinedTokenMetadataIndexers: Record<AppNetwork, string[]> = {
    mainnet: ["https://bcmr.paytaca.com/api"],
    chipnet: ["https://bcmr-chipnet.paytaca.com/api"],
    testnet4: [],
  };
  const storedTokenMetadataIndexer = settingsStore.tokenMetadataIndexer[activeNetwork];
  const isCustomTokenMetadataIndexer = storedTokenMetadataIndexer !== "" && !predefinedTokenMetadataIndexers[activeNetwork].includes(storedTokenMetadataIndexer);
  const selectedTokenMetadataIndexer = ref(isCustomTokenMetadataIndexer ? "custom" : storedTokenMetadataIndexer);
  const customTokenMetadataIndexer = ref(isCustomTokenMetadataIndexer ? storedTokenMetadataIndexer : "");
  const explorerOptions: Record<AppNetwork, { url: string; label: string }[]> = {
    mainnet: [
      { url: "https://blockchair.com/bitcoin-cash/transaction", label: "Blockchair" },
      { url: "https://explorer.salemkode.com/tx", label: "SalemKode explorer" },
      { url: "https://bchexplorer.info/tx", label: "bchexplorer.info by Paytaca" },
      { url: "https://blockbook.pat.mn/tx", label: "BlockBook Pat" },
      { url: "https://3xpl.com/bitcoin-cash/transaction", label: "3xpl" },
      { url: "https://bchexplorer.cash/tx", label: "bchexplorer.cash by Melroy" },
      { url: "https://explorer.selene.cash/tx", label: "Selene explorer" },
      { url: "https://blockexplorer.cash/mainnet/tx", label: "blockexplorer.cash" },
      { url: "https://explorer.bch.ninja/tx", label: "explorer.bch.ninja (no Token Metadata)" },
      { url: "https://bch.loping.net/tx", label: "bch.loping.net (no Token Metadata)" },
      { url: "https://explorer.coinex.com/bch/tx", label: "CoinEx explorer (no CashTokens support)" },
    ],
    chipnet: [
      { url: "https://chipnet.bch.ninja/tx", label: "chipnet.bch.ninja" },
      { url: "https://chipnet.imaginary.cash/tx", label: "chipnet.imaginary.cash" },
      { url: "https://chipnet.chaingraph.cash/tx", label: "chipnet.chaingraph.cash" },
      { url: "https://chipnet.bchexplorer.info/tx", label: "chipnet.bchexplorer.info" },
      { url: "https://explorer.selene.cash/tx?network=chipnet", label: "Selene explorer" },
      { url: "https://blockexplorer.cash/chipnet/tx", label: "blockexplorer.cash" },
      { url: "https://bchexplorer.cash/chipnet/tx", label: "bchexplorer.cash by Melroy" },
    ],
    testnet4: [
      { url: "https://tbch4.loping.net/tx", label: "tbch4.loping.net" },
      { url: "https://testnet4.imaginary.cash/tx", label: "testnet4.imaginary.cash" },
      { url: "https://blockexplorer.cash/testnet4/tx", label: "blockexplorer.cash" },
      { url: "https://bchexplorer.cash/testnet4/tx", label: "bchexplorer.cash by Melroy" },
    ],
  };
  const selectedExchangeRateProvider = ref(settingsStore.exchangeRateProvider);
  // developer options
  const enableMintNfts = ref(settingsStore.mintNfts);
  const enableNonTokenIdentities = ref(settingsStore.nonTokenIdentities);
  const disableTokenIcons = ref(settingsStore.disableTokenIcons);
  const strictWcSchema = ref(settingsStore.strictWcSchema);
  const showPrivateKeyWif = ref(settingsStore.showPrivateKeyWif);

  const utxosWithBchAndTokens = computed(() => {
    return store.walletUtxos?.filter(utxo => utxo.token?.category && utxo.satoshis > 100_000n);
  });

  // The active wallet's chipnet copy, when it is from the time every wallet got one, and what
  // checking its chipnet history found
  const tiedCopyId = ref<string | undefined>();
  const tiedCopyCheck = ref<'unchecked' | 'checking' | ChipnetCopyState | 'failed'>('unchecked');
  const tiedCopyRemovable = computed(() => tiedCopyCheck.value === 'unused' || tiedCopyCheck.value === 'empty');
  // Whether the active wallet's name also has a row on the other network: an older wallet's copy,
  // or a chipnet wallet of another seed that early versions made under the same name
  const activeOnBothNetworks = computed(() => {
    const walletInfo = store.availableWallets.find(w => w.name === store.activeWalletName);
    return walletInfo !== undefined && walletInfo.networks.includes('mainnet') && walletInfo.networks.includes('chipnet');
  });
  const otherNetwork = computed(() => store.network === 'mainnet' ? 'chipnet' : 'mainnet');
  // whether the lookup for the open wallet has answered, so the hint never guesses "other keys"
  const tiedCopyLoaded = ref(false);
  async function loadTiedCopy() {
    const walletName = store.activeWalletName;
    tiedCopyCheck.value = 'unchecked';
    tiedCopyLoaded.value = false;
    let chipnetId: string | undefined;
    try {
      chipnetId = await tiedChipnetCopy(walletName);
    } catch (error) {
      console.error(error);
      return;
    }
    // a lookup for a wallet switched away from meanwhile is dropped
    if (store.activeWalletName !== walletName) return;
    tiedCopyId.value = chipnetId;
    tiedCopyLoaded.value = true;
  }
  watch([settingsSection, () => store.activeWalletName], ([section]) => {
    if (section === 4) void loadTiedCopy();
  });

  const isPwaMode = window.matchMedia('(display-mode: standalone)').matches;
  const platformString = isBrowser ? (isPwaMode ? 'installed web app' : 'browser') : (isCapacitor ? 'app' : 'application');


  function getHostname(url: string) {
    return new URL(url).hostname;
  }

  async function calculateIndexedDBSizeMB() {
    const totalSize = await getElectrumCacheSize();
    return totalSize / (1024 ** 2); // Convert to MB
  }

  function calculateLocalStorageSizeMB() {
    let totalSize = 0;

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith('cachedFetch-')) {
        const value = localStorage.getItem(key);
        // Value is multiplied by 2 due to data being stored in `utf-16` format, which requires twice the space.
        if (value) totalSize += (key.length * 2) + (value.length * 2);
      }
    }
    return totalSize / (1024 ** 2); // Convert to MB
  }

  async function loadCacheSizes() {
    indexedDbCacheSizeMB.value = await calculateIndexedDBSizeMB();
    localStorageSizeMB.value = calculateLocalStorageSizeMB()
  };

  // Measured when the 'data and storage' submenu opens rather than on every visit to Settings, as
  // it reads the whole electrum cache
  watch(settingsSection, (section) => { if (section === 8) void loadCacheSizes(); }, { immediate: true });

  // store watches settingsStore.currency and refetches the exchange rate automatically
  function changeCurrency(){
    settingsStore.currency = selectedCurrency.value;
    localStorage.setItem("currency", selectedCurrency.value);
    store.changeView(1);
  }
  function changeUnit(){
    settingsStore.bchUnit = selectedUnit.value;
    localStorage.setItem("unit", selectedUnit.value);
    store.changeView(1)
  }
  function changeQrAnimation(){
    settingsStore.qrAnimation = qrAnimation.value;
    localStorage.setItem("qrAnimation", qrAnimation.value);
    settingsStore.hasPlayedAnimation = false;
    store.changeView(1)
  }
  function changeDateFormat(){
    settingsStore.dateFormat = dateFormat.value;
    localStorage.setItem("dateFormat", dateFormat.value);
  }
  function changeNumberFormat(){
    settingsStore.numberFormat = selectedNumberFormat.value;
    localStorage.setItem("numberFormat", selectedNumberFormat.value);
  }
  function changeBlockExplorer(){
    settingsStore.setExplorer(activeNetwork, selectedExplorer.value);
  }
  // Changing the mode resets wallet state and triggers a full wallet reinitialization, as a server change does
  async function changeElectrumMode(){
    if(!store._wallet) throw new Error('No wallet set in global store');
    const mode = selectedElectrumMode.value;
    store.changeView(1)
    // Only reset electrum state, keep WC/CC sessions alive
    await store.resetWalletState({ resetDappConnections: false })
    // preferred falls back on the curated list, which a custom server never mixes into: it starts
    // from the list's first server instead
    const curated = curatedElectrumServers[activeNetwork];
    if (mode === "preferred" && !curated.includes(settingsStore.electrumServer[activeNetwork])) {
      settingsStore.chooseElectrumServer(activeNetwork, curated[0]!);
      selectedElectrumServer.value = curated[0]!;
    }
    settingsStore.setElectrumMode(activeNetwork, mode);
    await store.selectElectrumProvider(store._wallet.network)
    // fire-and-forget promise does not wait on full wallet initialization
    void store.initializeWallet();
  }
  // Changing electrum servers resets wallet state and triggers a full wallet reinitialization
  async function changeElectrumServer(){
    if (selectedElectrumServer.value === "custom") return;
    if(!store._wallet) throw new Error('No wallet set in global store');
    store.changeView(1)
    // Only reset electrum state, keep WC/CC sessions alive
    await store.resetWalletState({ resetDappConnections: false })
    settingsStore.chooseElectrumServer(activeNetwork, selectedElectrumServer.value);
    await store.selectElectrumProvider(store._wallet.network)
    // fire-and-forget promise does not wait on full wallet initialization
    void store.initializeWallet();
  }
  // Changing electrum servers resets wallet state and triggers a full wallet reinitialization
  async function saveCustomElectrumServer(){
    // server operators publish full urls like wss://fulcrum.pat.mn:443, strip a pasted scheme
    // and trailing slash so the stored value is always host or host:port
    const trimmedServer = customElectrumServer.value.trim().replace(/^(wss?|https?):\/\//i, "").replace(/\/+$/, "");
    if (!trimmedServer) return;
    if(!store._wallet) throw new Error('No wallet set in global store');
    // an address the library refuses changes nothing, rather than leaving the wallet reset
    try {
      await store.validateElectrumServer(activeNetwork, trimmedServer);
    } catch {
      displayAndLogError(new Error(t('settings.advanced.electrumInvalidUrl')));
      return;
    }
    store.changeView(1)
    // Only reset electrum state, keep WC/CC sessions alive
    await store.resetWalletState({ resetDappConnections: false })
    settingsStore.chooseElectrumServer(activeNetwork, trimmedServer);
    customElectrumServer.value = trimmedServer;
    await store.selectElectrumProvider(store._wallet.network)
    // fire-and-forget promise does not wait on full wallet initialization
    void store.initializeWallet();
  }
  function changeIpfsGateway(){
    if (selectedIpfsGateway.value === "custom") return;
    settingsStore.ipfsGateway = selectedIpfsGateway.value;
    localStorage.setItem("ipfsGateway", selectedIpfsGateway.value);
  }
  function saveCustomIpfsGateway(){
    const trimmedGateway = customIpfsGateway.value.trim();
    if (!trimmedGateway) return;
    settingsStore.ipfsGateway = trimmedGateway;
    localStorage.setItem("ipfsGateway", trimmedGateway);
  }
  function changeChaingraph(){
    if (selectedChaingraph.value === "custom") return;
    settingsStore.setChaingraph(activeNetwork, selectedChaingraph.value);
  }
  const verifyingCustomChaingraph = ref(false);
  async function saveCustomChaingraph(){
    const trimmedChaingraph = customChaingraph.value.trim();
    if (!trimmedChaingraph || verifyingCustomChaingraph.value) return;
    let normalizedChaingraph: string;
    try {
      normalizedChaingraph = chaingraphGraphqlUrl(trimmedChaingraph);
    } catch {
      displayAndLogError(new Error(t('settings.advanced.chaingraphInvalidUrl')));
      return;
    }
    customChaingraph.value = normalizedChaingraph;
    // check the server actually answers Chaingraph queries before applying it
    verifyingCustomChaingraph.value = true;
    try {
      await queryBlockHeight(normalizedChaingraph);
    } catch (error) {
      displayAndLogError(error);
      return;
    } finally {
      verifyingCustomChaingraph.value = false;
    }
    settingsStore.setChaingraph(activeNetwork, normalizedChaingraph);
  }
  function changeCauldronIndexer(){
    if (selectedCauldronIndexer.value === "custom") return;
    applyCauldronIndexer(selectedCauldronIndexer.value);
  }
  function saveCustomCauldronIndexer(){
    // the price fetch appends /cauldron/... paths, so strip any trailing slash
    let trimmedIndexer = customCauldronIndexer.value.trim().replace(/\/+$/, "");
    if (!trimmedIndexer) return;
    // without a scheme the value would be used as a path on the app's own origin
    if (!/^https?:\/\//i.test(trimmedIndexer)) trimmedIndexer = `https://${trimmedIndexer}`;
    customCauldronIndexer.value = trimmedIndexer;
    applyCauldronIndexer(trimmedIndexer);
  }
  function applyCauldronIndexer(indexerUrl: string){
    settingsStore.setCauldronIndexer(activeNetwork, indexerUrl);
    void store.fetchCauldronPricesForTokens();
  }
  function changeTokenMetadataIndexer(){
    if (selectedTokenMetadataIndexer.value === "custom") return;
    applyTokenMetadataIndexer(selectedTokenMetadataIndexer.value);
  }
  function saveCustomTokenMetadataIndexer(){
    // the store appends /tokens/... paths, so strip any trailing slash
    let trimmedIndexer = customTokenMetadataIndexer.value.trim().replace(/\/+$/, "");
    if (!trimmedIndexer) return;
    // without a scheme the value would be used as a path on the app's own origin
    if (!/^https?:\/\//i.test(trimmedIndexer)) trimmedIndexer = `https://${trimmedIndexer}`;
    customTokenMetadataIndexer.value = trimmedIndexer;
    applyTokenMetadataIndexer(trimmedIndexer);
  }
  function applyTokenMetadataIndexer(indexerUrl: string){
    settingsStore.setTokenMetadataIndexer(activeNetwork, indexerUrl);
    store.reloadTokenMetadata();
  }
  function changeExchangeRateProvider(){
    settingsStore.exchangeRateProvider = selectedExchangeRateProvider.value;
    settingsStore.configureExchangeRateProvider(selectedExchangeRateProvider.value);
    localStorage.setItem("exchangeRateProvider", selectedExchangeRateProvider.value);
  }
  function toggleConfirmBeforeSending(){
    localStorage.setItem("confirmBeforeSending", confirmBeforeSending.value? "true" : "false");
    settingsStore.confirmBeforeSending = confirmBeforeSending.value;
  }
  function toggleShowSwap(){
    localStorage.setItem("showCauldronSwap", selectedShowSwap.value? "true" : "false");
    settingsStore.showCauldronSwap = selectedShowSwap.value;
  }
  function toggleAllowDappIdentitySpends(){
    localStorage.setItem("allowDappIdentitySpends", selectedAllowDappIdentitySpends.value ? "true" : "false");
    settingsStore.allowDappIdentitySpends = selectedAllowDappIdentitySpends.value;
  }
  function toggleShowCauldronFTValue(){
    localStorage.setItem("showCauldronFTValue", selectedShowCauldronFTValue.value? "true" : "false");
    settingsStore.showCauldronFTValue = selectedShowCauldronFTValue.value;
    if (selectedShowCauldronFTValue.value) {
      void store.fetchCauldronPricesForTokens();
    }
  }
  function changeTokenBurn(){
    settingsStore.tokenBurn = selectedTokenBurn.value;
  }
  function changeQrScan(){
    localStorage.setItem("qrScan", enableQrScan.value? "true" : "false");
    settingsStore.qrScan = enableQrScan.value;
  }
  function toggleAddressesInNav(){
    localStorage.setItem("addressesInNav", addressesInNav.value? "true" : "false");
    settingsStore.addressesInNav = addressesInNav.value;
  }
  function toggleDappActivityInNav(){
    localStorage.setItem("dappActivityInNav", dappActivityInNav.value? "true" : "false");
    settingsStore.dappActivityInNav = dappActivityInNav.value;
  }
  function toggleGreenActionButtons(){
    localStorage.setItem("greenActionButtons", greenActionButtons.value? "true" : "false");
    settingsStore.greenActionButtons = greenActionButtons.value;
  }
  function changePrimaryBalance(){
    localStorage.setItem("primaryBalance", primaryBalance.value);
    settingsStore.primaryBalance = primaryBalance.value;
  }
  function toggleBottomNavOnMobile(){
    localStorage.setItem("bottomNavOnMobile", bottomNavOnMobile.value? "true" : "false");
    settingsStore.bottomNavOnMobile = bottomNavOnMobile.value;
  }
  async function confirmDeleteWallets(){
    let text = t('settings.advanced.deleteAllWalletsConfirm', { platform: platformString });
    if (isPwaMode) {
      text = t('settings.advanced.deleteAllWalletsPwaWarning', { platform: platformString });
    }
    const confirmed = await confirmDialog(
      t('settings.advanced.deleteAllWalletsTitle'),
      text,
      t('settings.advanced.deleteAllButton'),
      'red'
    )
    if (confirmed) {
      // TODO: see if we need 'resetWalletState' to cancel subscriptions, etc.

      // the library's databases: wallet keys, electrum cache, HD wallet address/UTXO cache
      for (const network of appNetworks) indexedDB.deleteDatabase(walletDbName(network));
      indexedDB.deleteDatabase("ElectrumNetworkProviderCache");
      indexedDB.deleteDatabase("WalletCache");
      indexedDB.deleteDatabase(vaultDbName);

      // WalletConnect session database
      indexedDB.deleteDatabase("WALLET_CONNECT_V2_INDEXED_DB");

      // CashConnect session databases left by older versions (named "cashconnect-{publicKey}");
      // the sessions now live in localStorage
      if (indexedDB.databases) {
        const dbs = await indexedDB.databases();
        for (const db of dbs) {
          if (db.name?.startsWith("cashconnect-")) indexedDB.deleteDatabase(db.name);
        }
      }

      // Wipe all localStorage for privacy (includes preferences, dApp history, wallet names, etc.)
      localStorage.clear();

      // TODO: see if we can reset the state without force-reloading
      location.reload();
    }
  }
  async function clearHistoryCache(){
    await clearElectrumCache();
    removeAllTransactionIndexes();
    indexedDbCacheSizeMB.value = await calculateIndexedDBSizeMB();
  }
  function clearMetadataCache(){
    Object.keys(localStorage).forEach(key => {
      if (key.startsWith('cachedFetch')) localStorage.removeItem(key);
    });
    localStorageSizeMB.value = calculateLocalStorageSizeMB();
  }
  async function resetSettings(){
    const confirmed = await confirmDialog(
      t('settings.advanced.resetSettingsTitle'),
      t('settings.advanced.resetSettingsConfirm'),
      t('settings.advanced.resetSettingsButton'),
      'red'
    )
    if (!confirmed) return;
    removeSettingsMenuKeys();
    location.reload();
  }
  async function clearDappConnections(){
    // Best-effort graceful disconnect so connected dApps are notified the session ended.
    // Bounded by a timeout: the IndexedDB wipe below is the source of truth, so we never
    // want an unreachable relay to block clearing a corrupted session state.
    // WizardConnect's sessions are forgotten up front, where no race can skip it; it does not say
    // when its courtesy disconnect went out, so a live session waits out the whole timeout
    const wizHadSessions = wizardconnectStore.forgetAllSessions();
    const disconnectWalletConnect = (async () => {
      try {
        const wcSessions = walletconnectStore.web3wallet?.getActiveSessions() ?? {};
        await Promise.allSettled(
          Object.keys(wcSessions).map(topic => walletconnectStore.deleteSession(topic))
        );
      } catch (error) {
        console.error("Failed to disconnect WalletConnect sessions:", error);
      }
    })();
    const disconnectCashConnect = (async () => {
      try {
        await cashconnectStore.cashConnectWallet?.disconnectAllSessions();
      } catch (error) {
        console.error("Failed to disconnect CashConnect sessions:", error);
      }
    })();
    const timeout = new Promise(resolve => setTimeout(resolve, 3000));
    if (wizHadSessions) await timeout;
    else await Promise.race([Promise.all([disconnectWalletConnect, disconnectCashConnect]), timeout]);

    // Wipe WalletKit's database. WalletKit keeps it open, so the delete is finalized on the
    // reload below (same pattern as confirmDeleteWallets).
    indexedDB.deleteDatabase("WALLET_CONNECT_V2_INDEXED_DB");
    // after the race: the disconnect above may not finish, and reaches only the active network's sessions
    removeAllCashConnectSessions();
    // the CashConnect databases older versions left
    if (indexedDB.databases) {
      const dbs = await indexedDB.databases();
      for (const db of dbs) {
        if (db.name?.startsWith("cashconnect-")) indexedDB.deleteDatabase(db.name);
      }
    }
    location.reload();
  }

  // A wallet name with rows on both networks opens on mainnet from the wallet list, unless switched
  // to from chipnet; this opens the other one. Any other wallet is on one network, reached by
  // opening it from the wallet list.
  async function openOtherSide(){
    if (store.removingChipnetCopy) return;
    settingsStore.hasPlayedAnimation = false;
    await store.changeNetwork(otherNetwork.value);
  }
  function addDevWallet(){
    if (store.availableWallets.length >= maxWallets) {
      Notify.create({ message: t('walletsOverview.walletLimitReached', { max: maxWallets }), icon: 'info', color: "grey-6" });
      return;
    }
    store.addWalletNetwork = 'chipnet';
    store.changeView(9);
  }
  async function checkChipnetCopy(){
    const chipnetId = tiedCopyId.value;
    if (!chipnetId || store.removingChipnetCopy) return;
    tiedCopyCheck.value = 'checking';
    let result: ChipnetCopyState | 'failed';
    try {
      result = await chipnetCopyState(chipnetId);
    } catch (error) {
      console.error(error);
      result = 'failed';
    }
    // another wallet opened meanwhile has a check of its own
    if (tiedCopyId.value === chipnetId) tiedCopyCheck.value = result;
  }
  async function removeChipnetCopy(){
    const walletName = store.activeWalletName;
    const chipnetId = tiedCopyId.value;
    if (!chipnetId || !tiedCopyRemovable.value) return;
    const confirmed = await confirmDialog(
      t('settings.developer.removeChipnetCopyTitle'),
      t('settings.developer.removeChipnetCopyConfirm', { name: walletName }),
      t('settings.developer.removeChipnetCopy')
    );
    if (!confirmed || store.removingChipnetCopy) return;
    let removed: boolean;
    try {
      removed = await store.removeChipnetCopy(walletName, chipnetId);
    } catch (error) {
      displayAndLogError(error);
      await loadTiedCopy();
      return;
    }
    await loadTiedCopy();
    if (!removed) return;
    Notify.create({ message: t('settings.developer.chipnetCopyRemoved', { name: walletName }), icon: 'info', color: "grey-6" });
  }
  function changeMintNfts(){
    localStorage.setItem("mintNfts", enableMintNfts.value? "true" : "false");
    settingsStore.mintNfts = enableMintNfts.value;
  }
  function changeNonTokenIdentities(){
    localStorage.setItem("nonTokenIdentities", enableNonTokenIdentities.value ? "true" : "false");
    settingsStore.nonTokenIdentities = enableNonTokenIdentities.value;
  }
  function changeDisableTokenIcons(){
    localStorage.setItem("disableTokenIcons", disableTokenIcons.value ? "true" : "false");
    settingsStore.disableTokenIcons = disableTokenIcons.value;
  }
  function changeStrictWcSchema(){
    localStorage.setItem("strictWcSchema", strictWcSchema.value ? "true" : "false");
    settingsStore.strictWcSchema = strictWcSchema.value;
  }
  function changeShowPrivateKeyWif(){
    localStorage.setItem("showPrivateKeyWif", showPrivateKeyWif.value ? "true" : "false");
    settingsStore.showPrivateKeyWif = showPrivateKeyWif.value;
  }

</script>

<template>
  <fieldset class="item">
    <legend>{{ sectionTitle }}</legend>
    <BackRow v-if="settingsSection != 0" @click="store.goBack()" />

    <backupWallet v-if="settingsSection == 1" />
    <div v-else-if="settingsSection == 2">
      <div style="margin-bottom: 15px;">
        {{ t('settings.userOptions.confirmPayments') }}
        <InfoPopup style="margin-right: 6px;">
          <div style="max-width: 300px;">{{ t('settings.userOptions.confirmPaymentsHint') }}</div>
        </InfoPopup>
        <q-toggle v-model="confirmBeforeSending" @update:model-value="toggleConfirmBeforeSending" dense />
      </div>

      <div v-if="!isCapacitor" style="margin-bottom: 15px;">
        {{ t('settings.userOptions.enableQrScan') }}
        <InfoPopup style="margin-right: 6px;">
          <div style="max-width: 300px;">{{ t('settings.userOptions.enableQrScanHint') }}</div>
        </InfoPopup>
        <q-toggle v-model="enableQrScan" @update:model-value="changeQrScan()" dense />
      </div>

      <div style="margin-bottom: 15px;">
        <label for="selectUnit">{{ t('settings.userOptions.selectUnit') }}</label>
        <select v-model="selectedUnit" @change="changeUnit()">
          <option value="bch">{{ t('settings.userOptions.bchUnit') }}</option>
          <option value="sat">{{ t('settings.userOptions.satUnit') }}</option>
        </select>
      </div>

      <div style="margin-bottom: 15px;">
        <label for="selectExplorer">{{ t('settings.userOptions.blockExplorer') }}</label>
        <select v-model="selectedExplorer" @change="changeBlockExplorer()">
          <option v-for="explorer in explorerOptions[activeNetwork]" :key="explorer.url" :value="explorer.url">{{ explorer.label }}</option>
        </select>
      </div>
    </div>
    <div v-else-if="settingsSection == 9">
      <div style="font-weight: 600; margin: 0 0 15px;">{{ t('settings.userOptions.themeHeading') }}</div>

      <ThemeSelect style="margin-bottom: 15px;" />

      <div style="font-weight: 600; margin: 25px 0 15px;">{{ t('settings.userOptions.walletPageHeading') }}</div>

      <div style="margin-bottom: 15px;">
        <label for="selectPrimaryBalance">{{ t('settings.userOptions.primaryBalance') }}</label>
        <select id="selectPrimaryBalance" v-model="primaryBalance" @change="changePrimaryBalance()">
          <option value="bch">BCH</option>
          <option value="fiat">{{ CurrencyShortNames[settingsStore.currency] }}</option>
        </select>
      </div>

      <div style="margin-bottom: 15px;">
        {{ t('settings.userOptions.greenActionButtons') }} <q-toggle v-model="greenActionButtons" @update:model-value="toggleGreenActionButtons" dense />
      </div>

      <div style="font-weight: 600; margin: 25px 0 15px;">{{ t('settings.userOptions.navigationHeading') }}</div>

      <div style="margin-bottom: 15px;">
        {{ t('settings.userOptions.addressesInNav') }}
        <InfoPopup style="margin-right: 6px;">
          <div style="max-width: 300px;">{{ t('settings.userOptions.addressesInNavHint') }}</div>
        </InfoPopup>
        <q-toggle v-model="addressesInNav" @update:model-value="toggleAddressesInNav" dense />
      </div>

      <div style="margin-bottom: 15px;">
        {{ t('settings.userOptions.dappActivityInNav') }} <q-toggle v-model="dappActivityInNav" @update:model-value="toggleDappActivityInNav" dense />
      </div>

      <div style="margin-bottom: 15px;">
        {{ t('settings.userOptions.bottomNavOnMobile') }} <q-toggle v-model="bottomNavOnMobile" @update:model-value="toggleBottomNavOnMobile" dense />
      </div>

      <div style="font-weight: 600; margin: 25px 0 15px;">{{ t('settings.userOptions.qrHeading') }}</div>

      <div style="margin-bottom: 15px;">
        <label for="selectQrAnimation">{{ t('settings.userOptions.qrAnimation') }}</label>
        <select v-model="qrAnimation" @change="changeQrAnimation()">
          <option value="MaterializeIn">MaterializeIn</option>
          <option value="FadeInTopDown">FadeInTopDown</option>
          <option value="FadeInCenterOut">FadeInCenterOut</option>
          <option value="RadialRipple">RadialRipple</option>
          <option value="RadialRippleIn">RadialRippleIn</option>
          <option value="None">None</option>
        </select>
      </div>
    </div>
    <div v-else-if="settingsSection == 7">
      <div style="margin-bottom: 15px;">
        {{ t('settings.userOptions.showCauldronFTValue') }}
        <InfoPopup style="margin-right: 6px;">
          <div style="max-width: 300px;">{{ t('settings.userOptions.showCauldronFTValueHint') }}</div>
          <div class="info-popup-note">{{ t('settings.userOptions.showCauldronFTValuePortfolioNote') }}</div>
        </InfoPopup>
        <q-toggle v-model="selectedShowCauldronFTValue" @update:model-value="toggleShowCauldronFTValue" dense />
      </div>

      <div style="margin-bottom: 15px;">
        {{ t('settings.userOptions.showCauldronSwap') }} <q-toggle v-model="selectedShowSwap" @update:model-value="toggleShowSwap" dense />
      </div>

      <div style="margin-bottom: 15px;">
        {{ t('settings.userOptions.disableTokenIcons') }}
        <InfoPopup style="margin-right: 6px;">
          <div style="max-width: 300px;">{{ t('settings.userOptions.disableTokenIconsHint') }}</div>
        </InfoPopup>
        <q-toggle v-model="disableTokenIcons" @update:model-value="changeDisableTokenIcons()" dense />
      </div>

      <div style="margin-bottom: 15px;">
        {{ t('settings.userOptions.enableTokenBurn') }} <q-toggle v-model="selectedTokenBurn" @update:model-value="changeTokenBurn()" dense />
      </div>

      <div style="font-weight: 600; margin: 25px 0 15px;">{{ t('settings.userOptions.identitiesHeading') }}</div>

      <div style="margin-bottom: 15px;">
        {{ t('settings.userOptions.allowDappIdentitySpends') }}
        <InfoPopup style="margin-right: 6px;">
          <div style="max-width: 300px;">{{ t('settings.userOptions.allowDappIdentitySpendsHint') }}</div>
        </InfoPopup>
        <q-toggle v-model="selectedAllowDappIdentitySpends" @update:model-value="toggleAllowDappIdentitySpends" dense />
      </div>
    </div>
    <div v-else-if="settingsSection == 3" style="padding-bottom: 15px;">
      <div style="margin-top:15px">
        <label>{{ t('settings.advanced.electrumServerOn', { network: activeNetwork }) }}</label> <InfoPopup>
          <div style="max-width: 300px;">{{ t('settings.advanced.electrumHint') }} {{ t('settings.advanced.electrumModeHint') }}</div>
        </InfoPopup>
        <select v-model="selectedElectrumMode" @change="changeElectrumMode()">
          <option value="automatic">{{ t('settings.advanced.electrumModeAutomatic') }}</option>
          <option value="preferred">{{ t('settings.advanced.electrumModePreferred') }}</option>
          <option value="single">{{ t('settings.advanced.electrumModeSingle') }}</option>
        </select>
        <select v-if="selectedElectrumMode !== 'automatic'" v-model="selectedElectrumServer" @change="changeElectrumServer()" style="margin-top: 8px;">
          <option v-for="(server, index) in predefinedElectrumServers" :key="server" :value="server">
            {{ server }}{{ index === 0 ? ' ' + t('settings.advanced.default') : '' }}
          </option>
          <option v-if="selectedElectrumMode === 'single'" value="custom">{{ t('settings.advanced.custom') }}</option>
        </select>
        <div v-if="store.electrumServerInUse[activeNetwork]" style="font-size: smaller; color: grey;">
          {{ t('settings.advanced.electrumInUse', { server: store.electrumServerInUse[activeNetwork] }) }}
          <button type="button" class="plain-button action-link" @click="store.changeView(24)">{{ t('networkStatus.title') }} →</button>
        </div>
        <div v-if="selectedElectrumMode === 'single' && selectedElectrumServer === 'custom'" style="margin-top: 8px;">
          <input
            v-model="customElectrumServer"
            @blur="saveCustomElectrumServer()"
            @keyup.enter="saveCustomElectrumServer()"
            type="text"
            :placeholder="t('settings.advanced.electrumCustomPlaceholder')"
            style="width: 100%;"
          >
          <div style="font-size: smaller; color: grey;">
            {{ t('settings.advanced.electrumCustomHint') }}
            <span v-if="isLocalElectrumServer && isBrowser">
              <i18n-t keypath="settings.advanced.electrumSelfSignedBrowser" tag="span">
                <template #link>
                  <a :href="electrumWssUrl(customElectrumServer.trim()).replace('wss://', 'https://')" target="_blank">{{ t('settings.advanced.electrumSelfSignedVisit') }}</a>
                </template>
              </i18n-t>
            </span>
            <span v-if="isLocalElectrumServer && !isBrowser">
              {{ t('settings.advanced.electrumSelfSignedApp') }}
            </span>
          </div>
        </div>
      </div>

      <div style="margin-top:15px">
        <label>{{ t('settings.advanced.ipfsGateway') }}</label> <InfoPopup>
          <div style="max-width: 300px;">{{ t('settings.advanced.ipfsGatewayHint') }}</div>
        </InfoPopup>
        <select v-model="selectedIpfsGateway" @change="changeIpfsGateway()">
          <option v-for="(gateway, index) in predefinedIpfsGateways" :key="gateway" :value="gateway">
            {{ getHostname(gateway) }}{{ index === 0 ? ' ' + t('settings.advanced.default') : '' }}
          </option>
          <option value="custom">{{ t('settings.advanced.custom') }}</option>
        </select>
        <div v-if="selectedIpfsGateway === 'custom'" style="margin-top: 8px;">
          <input
            v-model="customIpfsGateway"
            @blur="saveCustomIpfsGateway()"
            @keyup.enter="saveCustomIpfsGateway()"
            type="text"
            style="width: 100%;"
          >
        </div>
      </div>

      <div style="margin-top:15px">
        <label for="selectExchangeRate">{{ t('settings.advanced.exchangeRate') }}</label>
        <select v-model="selectedExchangeRateProvider" @change="changeExchangeRateProvider()">
          <option value="default">{{ t('settings.advanced.exchangeRateDefault') }}</option>
          <option value="bitpay">BitPay</option>
          <option value="coingecko">CoinGecko</option>
          <option value="coinbase">Coinbase</option>
        </select>
      </div>

      <div style="margin-top:15px">
        <label>{{ t('settings.advanced.chaingraph') }}</label> <InfoPopup>
          <div style="max-width: 300px;">{{ t('settings.advanced.chaingraphHint') }}</div>
        </InfoPopup>
        <select v-model="selectedChaingraph" @change="changeChaingraph()">
          <option v-if="predefinedChaingraphs[activeNetwork].length === 0" value="">{{ t('settings.advanced.chaingraphNone') }} {{ t('settings.advanced.default') }}</option>
          <option v-for="(chaingraphUrl, index) in predefinedChaingraphs[activeNetwork]" :key="chaingraphUrl" :value="chaingraphUrl">
            {{ getHostname(chaingraphUrl) }}{{ index === 0 ? ' ' + t('settings.advanced.default') : '' }}
          </option>
          <option value="custom">{{ t('settings.advanced.custom') }}</option>
        </select>
        <div v-if="selectedChaingraph === 'custom'" style="margin-top: 8px;">
          <input
            v-model="customChaingraph"
            @blur="saveCustomChaingraph()"
            @keyup.enter="saveCustomChaingraph()"
            type="text"
            :placeholder="t('settings.advanced.chaingraphCustomPlaceholder')"
            style="width: 100%;"
          >
          <div style="font-size: smaller; color: grey;">
            <template v-if="verifyingCustomChaingraph">
              {{ t('settings.advanced.chaingraphChecking') }} <q-spinner-dots size="1em" />
            </template>
            <template v-else>
              {{ t('settings.advanced.chaingraphCustomHint') }}
            </template>
          </div>
        </div>
      </div>

      <div style="margin-top:15px">
        <label>{{ t('settings.advanced.cauldronIndexer') }}</label> <InfoPopup>
          <div style="max-width: 300px;">{{ t('settings.advanced.cauldronIndexerHint') }}</div>
        </InfoPopup>
        <select v-model="selectedCauldronIndexer" @change="changeCauldronIndexer()">
          <option v-if="predefinedCauldronIndexers[activeNetwork].length === 0" value="">{{ t('settings.advanced.cauldronIndexerNone') }} {{ t('settings.advanced.default') }}</option>
          <option v-for="(indexer, index) in predefinedCauldronIndexers[activeNetwork]" :key="indexer" :value="indexer">
            {{ getHostname(indexer) }}{{ index === 0 ? ' ' + t('settings.advanced.default') : '' }}
          </option>
          <option value="custom">{{ t('settings.advanced.custom') }}</option>
        </select>
        <div v-if="selectedCauldronIndexer === 'custom'" style="margin-top: 8px;">
          <input
            v-model="customCauldronIndexer"
            @blur="saveCustomCauldronIndexer()"
            @keyup.enter="saveCustomCauldronIndexer()"
            type="text"
            :placeholder="t('settings.advanced.cauldronIndexerCustomPlaceholder')"
            style="width: 100%;"
          >
        </div>
      </div>

      <div style="margin-top:15px">
        <label>{{ t('settings.advanced.tokenMetadataIndexer') }}</label> <InfoPopup>
          <div style="max-width: 300px;">{{ t('settings.advanced.tokenMetadataIndexerHint') }}</div>
        </InfoPopup>
        <select v-model="selectedTokenMetadataIndexer" @change="changeTokenMetadataIndexer()">
          <option v-if="predefinedTokenMetadataIndexers[activeNetwork].length === 0" value="">{{ t('settings.advanced.tokenMetadataIndexerNone') }} {{ t('settings.advanced.default') }}</option>
          <option v-for="(indexer, index) in predefinedTokenMetadataIndexers[activeNetwork]" :key="indexer" :value="indexer">
            {{ getHostname(indexer) }}{{ index === 0 ? ' ' + t('settings.advanced.default') : '' }}
          </option>
          <option value="custom">{{ t('settings.advanced.custom') }}</option>
        </select>
        <div v-if="selectedTokenMetadataIndexer === 'custom'" style="margin-top: 8px;">
          <input
            v-model="customTokenMetadataIndexer"
            @blur="saveCustomTokenMetadataIndexer()"
            @keyup.enter="saveCustomTokenMetadataIndexer()"
            type="text"
            :placeholder="t('settings.advanced.tokenMetadataIndexerCustomPlaceholder')"
            style="width: 100%;"
          >
        </div>
      </div>

    </div>
    <div v-else-if="settingsSection == 8">
      <div style="margin-bottom: 15px">
        {{ isMobile ? t('settings.advanced.clearHistoryCache') : t('settings.advanced.clearHistoryCacheFrom', { platform: platformString }) }}
        <span v-if="indexedDbCacheSizeMB != undefined" class="nowrap">({{ formatFixed(indexedDbCacheSizeMB, 2) }} MB)</span>
        <div style="font-size: smaller; color: grey;">{{ t('settings.advanced.clearHistoryCacheHint') }}</div>
        <input @click="clearHistoryCache()" type="button" :value="t('settings.advanced.clearHistoryCacheButton')" class="button" style="display: block;">
      </div>

      <div style="margin-top:15px; margin-bottom: 15px">
        {{ isMobile ? t('settings.advanced.clearMetadataCache') : t('settings.advanced.clearMetadataCacheFrom', { platform: platformString }) }}
        <span v-if="localStorageSizeMB != undefined" class="nowrap">({{ formatFixed(localStorageSizeMB, 2) }} MB)</span>
        <div style="font-size: smaller; color: grey;">{{ t('settings.advanced.clearMetadataCacheHint') }}</div>
        <input @click="clearMetadataCache()" type="button" :value="t('settings.advanced.clearMetadataCacheButton')" class="button" style="display: block;">
      </div>

      <div style="margin-top:15px; margin-bottom: 15px">
        {{ t('settings.advanced.clearDappConnections') }}
        <input @click="clearDappConnections()" type="button" :value="t('settings.advanced.clearDappConnectionsButton')" class="button" style="display: block;">
      </div>
      <div style="margin-top:15px; margin-bottom: 15px">
        {{ t('settings.advanced.resetSettings') }}
        <input @click="resetSettings()" type="button" :value="t('settings.advanced.resetSettingsButton')" class="button" style="display: block;">
      </div>
      <!-- last: the only action here that deletes the wallets themselves -->
      <div style="margin-top:15px; margin-bottom: 15px">
        {{ t('settings.advanced.deleteAllWallets', { platform: platformString }) }}
        <div style="font-size: smaller; color: grey;">
          {{ t('settings.advanced.deleteSingleWalletNote', { page: t('settings.menu.manageWallets') }) }}
        </div>
        <div v-if="isPwaMode" style="color: red">
          {{ t('settings.advanced.pwaDeleteWarning') }}
        </div>
        <div v-if="!isPwaMode && settingsStore.hasInstalledPWA" style="color: red">
          {{ t('settings.advanced.browserDeleteWarning') }}
        </div>
        <input @click="confirmDeleteWallets()" type="button" :value="t('settings.advanced.deleteAllWalletsButton')" class="button error" style="display: block;">
      </div>
    </div>
    <div v-else-if="settingsSection == 4">
      <div>
        <button type="button" class="plain-button" @click="addDevWallet()">{{ t('settings.developer.addDevWallet') }}</button>
        <div style="font-size: smaller; color: grey;">
          {{ t('settings.developer.addDevWalletHint') }}
        </div>
      </div>

      <div v-if="activeOnBothNetworks" style="margin-top:15px">
        <label>{{ t('settings.developer.alsoOnNetwork', { network: otherNetwork }) }}</label>
        <div v-if="tiedCopyLoaded" style="font-size: smaller; color: grey;">
          <i18n-t :keypath="tiedCopyId ? 'settings.developer.sameKeysHint' : 'settings.developer.otherKeysHint'" tag="span">
            <template #name><span class="wallet-name-styled">{{ store.activeWalletName }}</span></template>
          </i18n-t>
        </div>
        <div style="display: flex; flex-wrap: wrap; gap: 10px; margin-top: 8px;">
          <input @click="openOtherSide()" :disabled="store.removingChipnetCopy" type="button" :value="t('settings.developer.openOnNetwork', { network: otherNetwork })" class="button">
          <!-- the row's gap spaces the buttons, not chota's margin on a following button -->
          <input v-if="tiedCopyId && !tiedCopyRemovable" @click="checkChipnetCopy()" :disabled="tiedCopyCheck === 'checking' || store.removingChipnetCopy" type="button" :value="t('settings.developer.checkChipnetCopy')" class="button" style="margin-left: 0;">
        </div>
        <template v-if="tiedCopyId">
          <div v-if="tiedCopyCheck === 'checking'" style="margin-top: 8px;">{{ t('settings.developer.checkingChipnetCopy') }}</div>
          <div v-else-if="tiedCopyCheck === 'holdsCoins'" style="margin-top: 8px;">
            <i18n-t keypath="settings.developer.chipnetCopyHoldsCoins" tag="span"><template #name><span class="wallet-name-styled">{{ store.activeWalletName }}</span></template></i18n-t>
          </div>
          <div v-else-if="tiedCopyCheck === 'failed'" style="margin-top: 8px; color: red;">{{ t('settings.developer.chipnetCopyCheckFailed') }}</div>
          <div v-else-if="tiedCopyRemovable" style="margin-top: 8px;">
            <i18n-t :keypath="tiedCopyCheck === 'unused' ? 'settings.developer.chipnetCopyUnused' : 'settings.developer.chipnetCopyEmpty'" tag="span"><template #name><span class="wallet-name-styled">{{ store.activeWalletName }}</span></template></i18n-t>
            <input @click="removeChipnetCopy()" :disabled="store.removingChipnetCopy" type="button" :value="t('settings.developer.removeChipnetCopy')" class="button" style="display: block; margin-top: 8px;">
          </div>
        </template>
      </div>

      <div style="font-weight: 600; margin: 20px 0 15px;">{{ t('settings.developer.developerFeaturesHeading') }}</div>
      <div style="margin-bottom: 15px;">
        {{ t('settings.developer.strictWcSchema') }}
        <InfoPopup style="margin-right: 6px;">
          <div>{{ t('settings.developer.strictWcSchemaHint') }}</div>
        </InfoPopup>
        <q-toggle v-model="strictWcSchema" @update:model-value="changeStrictWcSchema()" dense />
      </div>

      <div style="margin-bottom: 15px;">
        {{ t('settings.developer.enableMintNfts') }}
        <InfoPopup style="margin-right: 6px;">
          <div>{{ t('settings.developer.enableMintNftsHint') }}</div>
        </InfoPopup>
        <q-toggle v-model="enableMintNfts" @update:model-value="changeMintNfts()" dense />
      </div>

      <div style="margin-bottom: 15px;">
        {{ t('settings.developer.nonTokenIdentities') }}
        <InfoPopup style="margin-right: 6px;">
          <div>{{ t('settings.developer.nonTokenIdentitiesHint') }}</div>
        </InfoPopup>
        <q-toggle v-model="enableNonTokenIdentities" @update:model-value="changeNonTokenIdentities()" dense />
      </div>

      <div style="margin-bottom: 15px;">
        {{ t('settings.developer.showPrivateKeyWif') }}
        <InfoPopup style="margin-right: 6px;">
          <div>{{ t('settings.developer.showPrivateKeyWifHint') }}</div>
        </InfoPopup>
        <q-toggle v-model="showPrivateKeyWif" @update:model-value="changeShowPrivateKeyWif()" dense />
      </div>
    </div>
    <div v-else-if="settingsSection == 5">
      <walletsOverview />
    </div>
    <div v-else-if="settingsSection == 6">
      <div style="margin-bottom:15px;">
        <label>{{ t('settings.localization.language') }}</label>
        <LanguageSelector />
      </div>

      <div style="margin-bottom:15px">
        <label for="selectCurrency">{{ t('settings.localization.currency') }}</label>
        <select v-model="selectedCurrency" @change="changeCurrency()">
          <option v-for="currency in currencies" :key="currency" :value="currency">{{ t(`onboarding.preferences.currency.${currency}`) }}</option>
        </select>
      </div>

      <div style="margin-bottom: 15px;">
        <label for="dateFormat">{{ t('settings.localization.dateFormat') }}</label>
        <select v-model="dateFormat" @change="changeDateFormat()">
          <option value="DD/MM/YY">DD/MM/YY</option>
          <option value="MM/DD/YY">MM/DD/YY</option>
          <option value="YY-MM-DD">YY-MM-DD</option>
        </select>
      </div>

      <div style="margin-bottom: 15px;">
        <label for="numberFormat">{{ t('settings.localization.numberFormat') }}</label>
        <select id="numberFormat" v-model="selectedNumberFormat" @change="changeNumberFormat()">
          <!-- each format shown by example, as Intl writes it, rather than by a country -->
          <!-- the desktop app only ever reports en-US, so it has no system default to follow -->
          <option v-for="format in numberFormats.filter(format => !(isDesktop && format === 'auto'))" :key="format" :value="format">
            <template v-if="format === 'auto'">{{ t('settings.localization.numberFormatAuto', { example: formatDecimal(1234567.89, {}, format) }) }}</template>
            <template v-else>{{ formatDecimal(1234567.89, {}, format) }}</template>
          </option>
        </select>
      </div>
    </div>
    <!-- the settings menu: what each section holds is said under its name, as the names alone do not -->
    <div v-else-if="settingsSection == 10" class="menu-groups">
      <div class="menu-group menu-rows">
        <MenuRow v-for="section in settingsSections" :key="section.section" :icon="section.icon" :label="t(`settings.menu.${section.name}`)"
          :description="t(`settings.menu.${section.name}Description`)" @click="openSection(section.section)" />
      </div>
    </div>
    <!-- the wallet tools, each with what it is for -->
    <div v-else-if="settingsSection == 11" class="menu-groups">
      <div class="menu-group menu-rows">
        <template v-for="tool in walletTools" :key="tool.name">
          <MenuRow v-if="!tool.hdOnly || isHdWallet" :icon="tool.icon" :label="t(`settings.menu.${tool.name}`)"
            :description="t(`settings.menu.${tool.name}Description`)" @click="store.changeView(tool.view)">
            <span v-if="tool.name === 'utxoManagement' && utxosWithBchAndTokens?.length" style="color: orange">{{ t('settings.menu.important') }}</span>
          </MenuRow>
        </template>
      </div>
    </div>
    <!-- settingsSection === 0: the menu page -->
    <div v-else class="menu-groups">
      <div class="menu-group">
        <div class="menu-heading">
          {{ t('settings.currentWallet') }} <span class="wallet-name-styled">{{ store.activeWalletName }}</span>
        </div>
        <div class="menu-rows">
          <MenuRow icon="key" :label="t('settings.menu.backupWallet')" @click="openSection(1)">
            <span v-if="settingsStore.getBackupStatus(store.activeWalletName) === 'none'" style="color: var(--color-primary)">{{ t('settings.menu.important') }}</span>
          </MenuRow>
          <MenuRow icon="sym_o_account_balance_wallet" :label="t('settings.menu.manageWallets')" @click="openSection(5)">
            <span class="description">{{ store.availableWallets.length }} {{ store.availableWallets.length === 1 ? t('common.wallet') : t('common.wallets') }}</span>
          </MenuRow>
          <MenuRow icon="lock" :label="t('appLock.title')" @click="store.changeView(22)">
            <span class="description">{{ appLock.enabled ? t('appLock.on') : t('appLock.off') }}</span>
          </MenuRow>
          <MenuRow v-if="canEncrypt" icon="enhanced_encryption" :label="t('encryption.title')" @click="store.changeView(26)">
            <span class="description">{{ encryption.enabled ? t('appLock.on') : t('appLock.off') }}</span>
          </MenuRow>
        </div>
      </div>

      <div class="menu-group menu-rows">
        <!-- an HD wallet's addresses, here unless the layout settings make the page a tab -->
        <MenuRow v-if="isHdWallet && !(settingsStore.addressesInNav && width > addressesNavTabMinWidth)" icon="view_list" :label="t('settings.menu.hdAddresses')" @click="store.changeView(10)" />
        <!-- only where the coins have a price -->
        <MenuRow v-if="store.network === 'mainnet'" icon="sym_o_monitoring" :label="t('settings.menu.priceChart')" @click="store.changeView(25)">
          <span v-if="store.exchangeRate !== undefined" class="description">{{ formatFiatAmount(store.exchangeRate, settingsStore.currency) }}</span>
        </MenuRow>
        <!-- on the menu itself with its counts. Named for tokens, unless the developer option for
             identities that are not tokens makes it the general page -->
        <MenuRow icon="verified" :label="settingsStore.nonTokenIdentities ? t('settings.menu.identities') : t('settings.menu.tokenIdentities')" @click="store.changeView(19)">
          <span v-if="identitiesStore.unseenIdentities.length" class="description">{{ t('settings.menu.newCount', identitiesStore.unseenIdentities.length) }}</span>
          <span v-if="identitiesStore.unseenUpdateCount" class="description">{{ t('settings.menu.updatesCount', identitiesStore.unseenUpdateCount) }}</span>
        </MenuRow>
        <MenuRow icon="build" :label="t('settings.menu.tools')" @click="openSection(11)">
          <span v-if="utxosWithBchAndTokens?.length" style="color: orange">{{ t('settings.menu.important') }}</span>
        </MenuRow>
        <MenuRow icon="settings" :label="t('settings.title')" @click="openSection(10)" />
      </div>

      <div class="menu-group">
        <div class="menu-rows">
          <MenuRow icon="lan" :label="t('networkStatus.title')" @click="store.changeView(24)">
            <span v-if="store.currentBlockHeight !== undefined" class="description">{{ t('networkStatus.block', { height: formatDecimal(store.currentBlockHeight) }) }}</span>
          </MenuRow>
          <MenuRow icon="help_outline" :label="t('settings.menu.faq')" @click="store.changeView(21)" />
          <MenuRow icon="info_outline" :label="t('settings.menu.aboutCashonize')" @click="store.changeView(11)" />
        </div>
        <div class="description" style="margin-top: 12px; font-size: smaller;">
          <div v-if="!isBrowser">
            {{ t('settings.version', { version: applicationVersion }) }}
            <span v-if="isDesktop && store.latestGithubRelease && store.latestGithubRelease == 'v'+applicationVersion">{{ t('settings.latest') }}</span>
            <span v-if="isDesktop && store.latestGithubRelease && store.latestGithubRelease !== 'v'+applicationVersion">
              <i18n-t keypath="settings.latestRelease" tag="span">
                <template #version>
                  <a href="https://github.com/cashonize/cashonize-wallet/releases/latest" target="_blank">{{store.latestGithubRelease}}</a>
                </template>
              </i18n-t>
            </span>
          </div>
          <a style="color: inherit; cursor: pointer;" href="https://x.com/GeukensMathieu" target="_blank">
            <i18n-t keypath="settings.madeWith" tag="span">
              <template #heart>
                <EmojiItem emoji="💚" :sizePx="16" style="vertical-align: sub;" />
              </template>
            </i18n-t>
          </a>
        </div>
      </div>
    </div>
  </fieldset>
</template>

<style scoped>
/* one column, kept narrow enough that a label and its chevron read as one row */
.menu-groups {
  max-width: 560px;
}
.menu-group {
  margin-bottom: 22px;
}
.menu-heading {
  margin: 4px 0 14px 2px;
  font-weight: 600;
}
.menu-rows {
  border: 1px solid var(--surface-line);
  border-radius: 8px;
  overflow: hidden;
}
.nowrap {
  white-space: nowrap;
}
</style>
