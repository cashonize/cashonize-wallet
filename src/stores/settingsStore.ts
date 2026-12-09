import { useWindowSize } from "src/utils/composables";
import { Config } from "@cashonize/bch-wallet-lib";
import { defineStore } from "pinia"
import { ref } from 'vue'
import { BitpayRatesSchema, CoinGeckoRatesSchema, CoinbaseRatesSchema } from "src/utils/zodValidation";
import { numberFormat, isNumberFormat } from "src/utils/numberFormat";
import type { QRCodeAnimationName, DateFormat, ExchangeRateProvider, Currency } from "src/interfaces/interfaces";
import { CurrencySymbols } from "src/interfaces/interfaces";
import { defaultWalletName } from "./constants";
import { storedElectrumMode, type ElectrumServerMode } from "src/utils/wallet/electrumServers";
import { appNetworks, type AppNetwork } from "src/utils/wallet/networks";
import { i18n } from 'src/boot/i18n'
import { identityUpdateTypes, type IdentityUpdateType } from "src/utils/tools/identityUpdates";
const { t } = i18n.global

// The per-network options: each network's default and storage key. Mainnet and chipnet keep the
// keys they had before a third network, so a stored choice carries over; the electrum, electrum
// mode and Chaingraph keys were per network by name already.
const defaultExplorers: Record<AppNetwork, string> = {
  mainnet: "https://blockchair.com/bitcoin-cash/transaction",
  chipnet: "https://chipnet.chaingraph.cash/tx",
  testnet4: "https://tbch4.loping.net/tx",
};
const explorerKeys: Record<AppNetwork, string> = {
  mainnet: "explorerMainnet",
  chipnet: "explorerChipnet",
  testnet4: "explorer-testnet4",
};
const defaultElectrumServers: Record<AppNetwork, string> = {
  mainnet: "electrum.imaginary.cash",
  chipnet: "chipnet.imaginary.cash",
  testnet4: "testnet4.imaginary.cash",
};
// One Chaingraph instance per network: some instances index several chains behind one endpoint
// and some serve one chain each, so the setting names an endpoint per network. No public
// instance serves chipnet or testnet4 reliably yet: "" is none, and identities use electrum.
const defaultChaingraphs: Record<AppNetwork, string> = {
  mainnet: "https://gql.chaingraph.pat.mn/v1/graphql",
  chipnet: "",
  testnet4: "",
};
// The Cauldron DEX's indexer per network: Riften Labs runs one for mainnet and one for chipnet,
// and testnet4 has none, "" turning token prices off there. Mainnet keeps the key it always had.
const defaultCauldronIndexers: Record<AppNetwork, string> = {
  mainnet: "https://indexer.riften.net",
  chipnet: "https://indexer-chipnet.riften.net",
  testnet4: "",
};
const cauldronIndexerKeys: Record<AppNetwork, string> = {
  mainnet: "cauldronIndexer",
  chipnet: "cauldronIndexer-chipnet",
  testnet4: "cauldronIndexer-testnet4",
};
// The token metadata endpoints: a BCMR indexer that indexes token identities only, keyed by
// category. Not a way to name a non-token identity, which the identities page reads from its own
// registry. Stored under the old "bcmrIndexer*" keys, which a user never sees. Testnet4 has none,
// "" turning token metadata off.
const defaultTokenMetadataIndexers: Record<AppNetwork, string> = {
  mainnet: "https://bcmr.paytaca.com/api",
  chipnet: "https://bcmr-chipnet.paytaca.com/api",
  testnet4: "",
};
const tokenMetadataIndexerKeys: Record<AppNetwork, string> = {
  mainnet: "bcmrIndexerMainnet",
  chipnet: "bcmrIndexerChipnet",
  testnet4: "bcmrIndexer-testnet4",
};
// The default must serve the content directly with CORS headers: a redirect hop without them
// breaks reads that need them, like the canvas pixel read behind the portfolio chart's icon colors.
const defaultIpfsGateway = "https://ipfs.filebase.io/ipfs/";

// The storage keys of the options on the settings pages. A missing key reads as the default,
// as on a fresh install, so removing these resets the settings. The language and the active
// network are kept, and what the store keeps besides is state rather than an option, like the
// wallet type in walletMetadata. A new option belongs here, read by the store at startup.
export const settingsMenuKeys = [
  // user options
  "darkMode", "confirmBeforeSending", "qrScan", "unit", "explorerMainnet", "explorerChipnet", "explorer-testnet4", "qrAnimation",
  "dappActivityInNav", "bottomNavOnMobile", "addressesInNav", "primaryBalance", "greenActionButtons",
  // token settings
  "showCauldronFTValue", "showCauldronSwap", "disableTokenIcons", "followTokenIdentities",
  "allowDappIdentitySpends",
  // localization, except the language: reset to one the user cannot read, they could not find
  // their way back to the setting
  "currency", "dateFormat", "numberFormat",
  // advanced settings
  "electrum-mainnet", "electrum-chipnet", "electrum-testnet4", "electrumMode-mainnet", "electrumMode-chipnet",
  "electrumMode-testnet4", "chaingraph-mainnet", "chaingraph-chipnet", "chaingraph-testnet4", "cauldronIndexer",
  "cauldronIndexer-chipnet", "cauldronIndexer-testnet4",
  "bcmrIndexerMainnet", "bcmrIndexerChipnet", "bcmrIndexer-testnet4", "ipfsGateway", "exchangeRateProvider",
  // developer settings
  "mintNfts", "nonTokenIdentities", "strictWcSchema", "showPrivateKeyWif",
] as const;

export type ThemeMode = 'system' | 'light' | 'dim' | 'dark';

export type BackupStatus = 'verified' | 'imported' | 'dismissed' | 'none';

// The app reloads afterwards: the servers are applied before the first wallet is constructed
export function removeSettingsMenuKeys() {
  for (const key of settingsMenuKeys) localStorage.removeItem(key);
}

const { width,height } = useWindowSize();
const isDesktop = import.meta.env.QUASAR_ELECTRON_MODE;
const isCapacitor = import.meta.env.QUASAR_CAPACITOR_MODE;
const isMobileDevice = width.value / height.value < 1.5

export const useSettingsStore = defineStore('settingsStore', () => {
  // Settings in settings menu
  const locale = ref("en");
  const currency = ref<Currency>("usd");
  const bchUnit = ref("bch" as ("bch" | "sat"));
  const explorer = ref<Record<AppNetwork, string>>({ ...defaultExplorers });
  const electrumServer = ref<Record<AppNetwork, string>>({ ...defaultElectrumServers });
  const electrumMode = ref({
    mainnet: storedElectrumMode("mainnet"),
    chipnet: storedElectrumMode("chipnet"),
    testnet4: storedElectrumMode("testnet4"),
  } as Record<AppNetwork, ElectrumServerMode>);
  const chaingraph = ref<Record<AppNetwork, string>>({ ...defaultChaingraphs });
  const cauldronIndexer = ref<Record<AppNetwork, string>>({ ...defaultCauldronIndexers });
  const tokenMetadataIndexer = ref<Record<AppNetwork, string>>({ ...defaultTokenMetadataIndexers });
  const ipfsGateway = ref(defaultIpfsGateway);
  const darkMode  = ref(false);
  const tokenBurn = ref(false);
  const showCauldronSwap = ref(false);
  const showCauldronFTValue = ref(true);
  const qrScan = ref(true);
  // the rear camera the user picked in the scanner. Phones with several rear lenses give
  // 'environment' to whichever one the browser lists first, which can be a telephoto or a
  // macro that cannot focus on a QR code held at arm's length, so the choice has to stick.
  const qrScannerCameraId = ref("");
  const qrAnimation = ref("MaterializeIn" as QRCodeAnimationName | 'None')
  // the dapp activity log opens from the dapp sessions; this adds its icon to the top nav as well
  const dappActivityInNav = ref(false);
  // an HD wallet's Addresses page as a tab of the top nav; without it the page opens from the menu page
  const addressesInNav = ref(false);
  // the main tabs in a bar at the bottom of the screen, within thumb reach, on narrow screens only;
  // on by default in the Android app, where tablets keep the top nav by being wider
  const bottomNavOnMobile = ref(Boolean(isCapacitor));
  // the wallet page's Receive, Scan and Send in the accent green rather than outlined
  const greenActionButtons = ref(localStorage.getItem("greenActionButtons") == "true");
  // What the wallet holds shows as dots, for a screenshot or a look over the shoulder. Switched
  // on the wallet page's balance rather than in the settings, and a matter of display only:
  // amounts to check before acting, a send's confirmation for one, still show.
  const hideBalances = ref(localStorage.getItem("hideBalances") == "true");
  // which of the wallet page's two balance lines is the large one: the BCH amount, which is what
  // the wallet holds and what the rest of the page counts in, or its value in the currency
  const primaryBalance = ref<'fiat' | 'bch'>('bch');
  const dateFormat = ref<DateFormat>("DD/MM/YY");
  const confirmBeforeSending = ref(true);
  const exchangeRateProvider = ref<ExchangeRateProvider>("default");
  // The identities of the tokens the wallet holds, followed passively. Off by default: the lookups
  // cost the Chaingraph instance a request at every wallet open, and send the token list there as
  // a set, for a notice only the holder of an identity ever receives.
  const followTokenIdentities = ref(false);
  // whether a dapp transaction may spend an identity UTXO this wallet holds; off, it is refused
  // the way a pledged coin is, since no dapp builds such a transaction yet and an accident is final
  const allowDappIdentitySpends = ref(false);
  // The identities page's update notices, read here since the resolve at wallet open needs them.
  // No kind chosen is the notices off; a sighting recorded before `since` is a new start.
  const identityNotificationTypes = ref<IdentityUpdateType[]>([]);
  const identityNotificationsFollowedSince = ref(0);
  const identityNotificationsSince = ref(0);
  // developer settings
  const mintNfts = ref(false);
  // whether the identities page offers to add an identity that is not a token; off, since the
  // spec's non-token identities have no users yet and the entry is easily taken for token creation
  const nonTokenIdentities = ref(false);
  const disableTokenIcons = ref(false);
  const strictWcSchema = ref(false);
  const showPrivateKeyWif = ref(false);
  // history settings
  const showFiatValueHistory = ref(true);
  // Balance after each transaction in the history, hidden by default like in payment apps
  const showBalanceInHistory = ref(false);
  // token list settings
  type TokenDisplayFilter = 'all' | 'default' | 'favoritesOnly' | 'hiddenOnly';
  const tokenDisplayFilter = ref<TokenDisplayFilter>('default');
  const showTokenVisibilityToggle = ref(false);
  const featuredTokens = ref([] as string[]);
  const hiddenTokens = ref([] as string[]);
  
  // other remembered state
  const hasPlayedAnimation = ref(false as boolean)
  const hasInstalledPWA = ref(false as boolean);
  // Per-wallet backup status: 'verified' (passed backup test), 'imported' (restored via seed),
  // 'dismissed' (a development wallet's reminder turned off: it holds no real funds), 'none' (needs backup)
  // Stored in localStorage as JSON: { "walletName": "verified", ... }
  const walletBackupStatus = ref<Record<string, BackupStatus>>({})

  // Per-wallet metadata (creation date, etc.)
  // Stored in localStorage as JSON: { "walletName": { createdAt: "2025-01-16T..." }, ... }
  interface WalletMetadata {
    createdAt?: string; // ISO date string
    walletType?: 'single' | 'hd';
    // until when (ms) the wallet page's backup reminder stays hidden after "remind me later"
    backupReminderSnoozedUntil?: number;
  }
  const walletMetadata = ref<Record<string, WalletMetadata>>({})

  // read local storage for stored settings
  const readLocale = localStorage.getItem("locale");
  if(readLocale) locale.value = readLocale;

  const readCurrency = localStorage.getItem("currency");
  if(readCurrency && readCurrency in CurrencySymbols) {
    currency.value = readCurrency as Currency;
  }

  const readUnit = localStorage.getItem("unit");
  if(readUnit && (readUnit=="bch" || readUnit=="sat")) bchUnit.value = readUnit;

  // Load per-wallet backup status and migrate from old 'seedBackedUp' key if needed
  const readWalletBackupStatus = localStorage.getItem("walletBackupStatus");
  if (readWalletBackupStatus) {
    try {
      walletBackupStatus.value = JSON.parse(readWalletBackupStatus) as Record<string, BackupStatus>;
    } catch { /* ignore parse errors */ }
  }
  // Migration: convert old global 'seedBackedUp' to per-wallet status for defaultWalletName 'mywallet'
  const oldSeedBackedUp = localStorage.getItem("seedBackedUp");
  if (oldSeedBackedUp === "true" && !walletBackupStatus.value[defaultWalletName]) {
    walletBackupStatus.value[defaultWalletName] = "verified";
    localStorage.setItem("walletBackupStatus", JSON.stringify(walletBackupStatus.value));
    localStorage.removeItem("seedBackedUp");
  } else if (oldSeedBackedUp !== null) {
    // Clean up old key even if it was "false"
    localStorage.removeItem("seedBackedUp");
  }

  // Load per-wallet metadata
  const readWalletMetadata = localStorage.getItem("walletMetadata");
  if (readWalletMetadata) {
    try {
      walletMetadata.value = JSON.parse(readWalletMetadata) as Record<string, WalletMetadata>;
    } catch { /* ignore parse errors */ }
  }

  const readFiatValueHistory = localStorage.getItem("fiatValueHistory");
  if(readFiatValueHistory) showFiatValueHistory.value = readFiatValueHistory == "true";

  const readShowBalanceInHistory = localStorage.getItem("showBalanceInHistory");
  if(readShowBalanceInHistory) showBalanceInHistory.value = readShowBalanceInHistory == "true";
  // Migration: the setting was previously stored inverted as 'hideBalanceColumn'
  const oldHideBalanceColumn = localStorage.getItem("hideBalanceColumn");
  if (oldHideBalanceColumn !== null) {
    if (readShowBalanceInHistory === null) {
      showBalanceInHistory.value = oldHideBalanceColumn !== "true";
      localStorage.setItem("showBalanceInHistory", showBalanceInHistory.value ? "true" : "false");
    }
    localStorage.removeItem("hideBalanceColumn");
  }

  const readQrScan = localStorage.getItem("qrScan");
  if(!readQrScan && (isDesktop || !isMobileDevice)) qrScan.value = false;
  if(readQrScan) qrScan.value = readQrScan == "true";

  const readQrScannerCameraId = localStorage.getItem("qrScannerCameraId");
  if(readQrScannerCameraId) qrScannerCameraId.value = readQrScannerCameraId;

  const readMintNfts = localStorage.getItem("mintNfts");
  if(readMintNfts) mintNfts.value = readMintNfts == "true";

  const readQrAnimation = localStorage.getItem("qrAnimation");
  if(readQrAnimation) qrAnimation.value = readQrAnimation as QRCodeAnimationName | 'None';

  // Migration: marking addresses as used was an option, and with it off the marks made earlier
  // were kept but ignored. Marks now always apply, so those are dropped rather than brought back.
  const oldEnableAddressMarking = localStorage.getItem("enableAddressMarking");
  if (oldEnableAddressMarking !== null) {
    if (oldEnableAddressMarking !== "true") {
      Object.keys(localStorage)
        .filter(key => key.startsWith("addressMarks-"))
        .forEach(key => localStorage.removeItem(key));
    }
    localStorage.removeItem("enableAddressMarking");
  }

  const readAddressesInNav = localStorage.getItem("addressesInNav");
  if(readAddressesInNav) addressesInNav.value = readAddressesInNav == "true";

  const readDappActivityInNav = localStorage.getItem("dappActivityInNav");
  if(readDappActivityInNav) dappActivityInNav.value = readDappActivityInNav == "true";

  if(localStorage.getItem("primaryBalance") == "fiat") primaryBalance.value = "fiat";

  const readBottomNavOnMobile = localStorage.getItem("bottomNavOnMobile");
  if(readBottomNavOnMobile) bottomNavOnMobile.value = readBottomNavOnMobile == "true";

  // "true" and "false" from when the setting was a toggle, "dim" for the softer dark theme since
  const readDarkMode = localStorage.getItem("darkMode");
  if(readDarkMode == "true" || readDarkMode == "dim"){
    document.body.classList.add("dark");
    darkMode.value = true;
  }
  if(readDarkMode == "dim") document.body.classList.add("dim");
  const systemDarkMode = window.matchMedia("(prefers-color-scheme: dark)")
  if(readDarkMode == null && systemDarkMode.matches){
    document.body.classList.add("dark");
    darkMode.value = true;
  }
  // The theme the user chose: light, dim, dark, or the system's, which is no stored value at all,
  // so a wallet that never chose keeps following the system as it always did. Dim is the dark
  // theme on softer colours, so everything that asks for darkMode holds for it too.
  const storedThemes: Record<string, ThemeMode> = { true: 'dark', false: 'light', dim: 'dim' };
  const themeMode = ref<ThemeMode>(storedThemes[readDarkMode ?? ''] ?? 'system');
  function applyTheme() {
    darkMode.value = themeMode.value === 'system' ? systemDarkMode.matches : themeMode.value !== 'light';
    document.body.classList.toggle("dark", darkMode.value);
    document.body.classList.toggle("dim", themeMode.value === 'dim');
  }
  function setThemeMode(mode: ThemeMode) {
    themeMode.value = mode;
    const stored = Object.keys(storedThemes).find(value => storedThemes[value] === mode);
    if (stored) localStorage.setItem("darkMode", stored);
    else localStorage.removeItem("darkMode");
    applyTheme();
  }
  // following the system means following it when it changes, at dusk say
  systemDarkMode.addEventListener('change', () => {
    if (themeMode.value === 'system') applyTheme();
  });

  const readShowSwap = localStorage.getItem("showCauldronSwap");
  if(readShowSwap == "true"){
    showCauldronSwap.value = true;
  }

  const readShowCauldronFTValue = localStorage.getItem("showCauldronFTValue");
  if(readShowCauldronFTValue) showCauldronFTValue.value = readShowCauldronFTValue == "true";

  const readFeaturedTokens = localStorage.getItem("featuredTokens");
  if(readFeaturedTokens) {
    featuredTokens.value = JSON.parse(readFeaturedTokens) as string[];
  }

  const readHiddenTokens = localStorage.getItem("hiddenTokens");
  if(readHiddenTokens) {
    try {
      hiddenTokens.value = JSON.parse(readHiddenTokens) as string[];
    } catch { /* ignore parse errors */ }
  }

  const readTokenDisplayFilter = localStorage.getItem("tokenDisplayFilter");
  // TypeScript can't infer type narrowing from .includes(), so cast is needed
  if(readTokenDisplayFilter && ['all', 'default', 'favoritesOnly', 'hiddenOnly'].includes(readTokenDisplayFilter)) {
    tokenDisplayFilter.value = readTokenDisplayFilter as TokenDisplayFilter;
  }

  const readHasInstalledPWA = localStorage.getItem("pwaInstalled");
  if(readHasInstalledPWA == "true") hasInstalledPWA.value = true
  // add event listener for pwa app installed, this will trigger on the pwa side
  window.addEventListener('appinstalled', () => {
    localStorage.setItem('pwaInstalled', 'true');
    hasInstalledPWA.value = true
    alert(t('settings.advanced.pwaInstalledNotice'));
  });

  for (const network of appNetworks) {
    const readElectrum = localStorage.getItem(`electrum-${network}`);
    if (readElectrum) electrumServer.value[network] = readElectrum;
    const readExplorer = localStorage.getItem(explorerKeys[network]);
    if (readExplorer) explorer.value[network] = readExplorer;
    const readTokenMetadataIndexer = localStorage.getItem(tokenMetadataIndexerKeys[network]);
    if (readTokenMetadataIndexer) tokenMetadataIndexer.value[network] = readTokenMetadataIndexer;
    const readCauldronIndexer = localStorage.getItem(cauldronIndexerKeys[network]);
    if (readCauldronIndexer) cauldronIndexer.value[network] = readCauldronIndexer;
  }

  function setElectrumMode(network: AppNetwork, mode: ElectrumServerMode) {
    electrumMode.value[network] = mode;
    localStorage.setItem(`electrumMode-${network}`, mode);
  }
  // The server the preferred and single modes start from; automatic ignores it
  function chooseElectrumServer(network: AppNetwork, server: string) {
    electrumServer.value[network] = server;
    localStorage.setItem(`electrum-${network}`, server);
  }
  function setExplorer(network: AppNetwork, explorerUrl: string) {
    explorer.value[network] = explorerUrl;
    localStorage.setItem(explorerKeys[network], explorerUrl);
  }
  // "" is no instance
  function setChaingraph(network: AppNetwork, chaingraphUrl: string) {
    chaingraph.value[network] = chaingraphUrl;
    localStorage.setItem(`chaingraph-${network}`, chaingraphUrl);
  }
  // "" is no indexer, which turns Cauldron token prices off
  function setCauldronIndexer(network: AppNetwork, indexerUrl: string) {
    cauldronIndexer.value[network] = indexerUrl;
    localStorage.setItem(cauldronIndexerKeys[network], indexerUrl);
  }
  // "" is no indexer, which turns token metadata off
  function setTokenMetadataIndexer(network: AppNetwork, indexerUrl: string) {
    tokenMetadataIndexer.value[network] = indexerUrl;
    localStorage.setItem(tokenMetadataIndexerKeys[network], indexerUrl);
  }

  // the setting was one URL for both networks; that key becomes the mainnet one. Written back
  // under the new key before the old one goes: nothing else persists this setting on its own, so
  // dropping the old key without it would lose a custom instance on the next load.
  const readChaingraphMainnet = localStorage.getItem("chaingraph-mainnet") ?? localStorage.getItem("chaingraph") ?? "";
  if (readChaingraphMainnet) {
    chaingraph.value.mainnet = readChaingraphMainnet;
    localStorage.setItem("chaingraph-mainnet", readChaingraphMainnet);
  }
  localStorage.removeItem("chaingraph");
  // a test network's "" is a choice, of no instance
  for (const network of appNetworks.filter(network => network !== 'mainnet')) {
    const readChaingraph = localStorage.getItem(`chaingraph-${network}`);
    if (readChaingraph !== null) chaingraph.value[network] = readChaingraph;
  }

  
  const readIpfsGateway = localStorage.getItem("ipfsGateway") ?? "";
  if(readIpfsGateway) ipfsGateway.value = readIpfsGateway


  // The "authchains" developer option this setting replaces resolved every held token's chain for
  // the same people, so its value carries over, written under the new key before the old one goes,
  // since nothing else persists this setting on its own. A choice already made under the new key wins.
  const readFollowTokenIdentities = localStorage.getItem("followTokenIdentities") ?? localStorage.getItem("authchains");
  if (readFollowTokenIdentities) {
    followTokenIdentities.value = readFollowTokenIdentities == "true";
    localStorage.setItem("followTokenIdentities", readFollowTokenIdentities);
  }
  localStorage.removeItem("authchains");
  const readAllowDappIdentitySpends = localStorage.getItem("allowDappIdentitySpends");
  if (readAllowDappIdentitySpends) allowDappIdentitySpends.value = readAllowDappIdentitySpends == "true";
  identityNotificationsSince.value = Number(localStorage.getItem("identityNotificationsSince") ?? 0) || 0;
  identityNotificationsFollowedSince.value = Number(localStorage.getItem("identityNotificationsFollowedSince") ?? 0) || 0;
  const readIdentityNotificationTypes = localStorage.getItem("identityNotificationTypes");
  if (readIdentityNotificationTypes) {
    try {
      const parsed = JSON.parse(readIdentityNotificationTypes) as IdentityUpdateType[];
      identityNotificationTypes.value = identityUpdateTypes.filter(type => parsed.includes(type));
    } catch {
      // a corrupt value reads as the default
    }
  }
  const readNonTokenIdentities = localStorage.getItem("nonTokenIdentities");
  if (readNonTokenIdentities) nonTokenIdentities.value = readNonTokenIdentities == "true";

  const readDateFormat = localStorage.getItem("dateFormat");
  if(readDateFormat && (readDateFormat=="DD/MM/YY" || readDateFormat=="MM/DD/YY" || readDateFormat=="YY-MM-DD")) {
    dateFormat.value = readDateFormat;
  }

  const readNumberFormat = localStorage.getItem("numberFormat");
  if (readNumberFormat && isNumberFormat(readNumberFormat)) numberFormat.value = readNumberFormat;

  const readConfirmBeforeSending = localStorage.getItem("confirmBeforeSending");
  if(readConfirmBeforeSending) confirmBeforeSending.value = readConfirmBeforeSending == "true";

  const readDisableTokenIcons = localStorage.getItem("disableTokenIcons");
  if(readDisableTokenIcons) disableTokenIcons.value = readDisableTokenIcons === "true";

  const readStrictWcSchema = localStorage.getItem("strictWcSchema");
  if(readStrictWcSchema) strictWcSchema.value = readStrictWcSchema === "true";

  const readShowPrivateKeyWif = localStorage.getItem("showPrivateKeyWif");
  if(readShowPrivateKeyWif) showPrivateKeyWif.value = readShowPrivateKeyWif === "true";

  // --- Exchange rate provider configuration ---

  // the same bound the library's built-in rate sources use
  const EXCHANGE_RATE_TIMEOUT_MS = 5_000;

  async function fetchRates(url: string, provider: string): Promise<unknown> {
    const response = await fetch(url, { signal: AbortSignal.timeout(EXCHANGE_RATE_TIMEOUT_MS) });
    if (!response.ok) throw Error(t('exchangeRate.errors.requestFailed', { provider, status: response.status }));
    return response.json();
  }

  const BITPAY_RATES_API = "https://bitpay.com/rates/BCH";

  async function getExchangeRateBitpay(symbol: string): Promise<number> {
    const json = await fetchRates(BITPAY_RATES_API, 'BitPay');
    const parseResult = BitpayRatesSchema.safeParse(json);
    if (!parseResult.success) {
      console.error(`BitPay rates response validation error: ${parseResult.error.message}`);
      throw Error(t('exchangeRate.errors.validationError', { provider: 'BitPay' }));
    }
    const normalizedSymbol = symbol.toLowerCase();
    const match = parseResult.data.data.find(rate => rate.code.toLowerCase() === normalizedSymbol);
    if (match) {
      return match.rate;
    }
    throw Error(t('exchangeRate.errors.currencyNotSupported', { symbol }));
  }

  const COINGECKO_RATES_API = "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin-cash&vs_currencies=";

  async function getExchangeRateCoinGecko(symbol: string): Promise<number> {
    const normalizedSymbol = symbol.toLowerCase();
    const json = await fetchRates(COINGECKO_RATES_API + normalizedSymbol, 'CoinGecko');
    const parseResult = CoinGeckoRatesSchema.safeParse(json);
    if (!parseResult.success) {
      console.error(`CoinGecko rates response validation error: ${parseResult.error.message}`);
      throw Error(t('exchangeRate.errors.validationError', { provider: 'CoinGecko' }));
    }
    const rate = parseResult.data["bitcoin-cash"][normalizedSymbol];
    if (rate !== undefined) {
      return rate;
    }
    throw Error(t('exchangeRate.errors.currencyNotSupported', { symbol }));
  }

  const COINBASE_RATES_API = "https://api.coinbase.com/v2/exchange-rates?currency=BCH";

  async function getExchangeRateCoinbase(symbol: string): Promise<number> {
    const json = await fetchRates(COINBASE_RATES_API, 'Coinbase');
    const parseResult = CoinbaseRatesSchema.safeParse(json);
    if (!parseResult.success) {
      console.error(`Coinbase rates response validation error: ${parseResult.error.message}`);
      throw Error(t('exchangeRate.errors.validationError', { provider: 'Coinbase' }));
    }
    const normalizedSymbol = symbol.toUpperCase();
    const rate = parseResult.data.data.rates[normalizedSymbol];
    if (rate !== undefined) {
      return parseFloat(rate);
    }
    throw Error(t('exchangeRate.errors.currencyNotSupported', { symbol }));
  }

  function configureExchangeRateProvider(provider: ExchangeRateProvider) {
    if (provider === "bitpay") {
      Config.GetExchangeRateFn = getExchangeRateBitpay;
    } else if (provider === "coingecko") {
      Config.GetExchangeRateFn = getExchangeRateCoinGecko;
    } else if (provider === "coinbase") {
      Config.GetExchangeRateFn = getExchangeRateCoinbase;
    } else {
      // "default" - use the library's default behavior
      Config.GetExchangeRateFn = undefined;
    }
  }

  const readExchangeRateProvider = localStorage.getItem("exchangeRateProvider");
  const validProviders = ["default", "bitpay", "coingecko", "coinbase"];
  if (readExchangeRateProvider && validProviders.includes(readExchangeRateProvider)) {
    exchangeRateProvider.value = readExchangeRateProvider as ExchangeRateProvider;
  }
  configureExchangeRateProvider(exchangeRateProvider.value);

  // --- Auto-approve session logic ---

  interface ForeverAutoApproveSessionReq {
    mode: "forever" 
  }
  interface TimeAutoApproveSessionReq {
    mode: "time",
    timestamp: number | null,
  }
  interface CountAutoApproveSessionReq {
    mode: "count",
    requests: number | null,
  }
  type AutoApproveSessionReq = ForeverAutoApproveSessionReq | TimeAutoApproveSessionReq | CountAutoApproveSessionReq;

  function getAutoApproveState(topic: string) {
    const state = JSON.parse(localStorage.getItem("auto-approve") || "{}") as Record<string, AutoApproveSessionReq>;
    return state?.[topic] ?? null;
  }

  function setAutoApproveState(
    topic: string,
    newState: AutoApproveSessionReq | null
  ) {
    const state = JSON.parse(localStorage.getItem("auto-approve") || "{}") as Record<string, AutoApproveSessionReq>;
  
    if (!newState) {
      delete state[topic];
    } else {
      state[topic] = newState;
    }
  
    localStorage.setItem("auto-approve", JSON.stringify(state));
  }
  

  function clearAutoApproveState(topic: string) {
    setAutoApproveState(topic, null);
  }

  function decrementAutoApproveRequest(topic: string): number | null {
    const current = getAutoApproveState(topic);
    if(!current || current.mode != 'count' || typeof current.requests !== "number"){
      throw new Error("Invalid auto-approve state");
    }

    current.requests = Math.max(0, current.requests - 1);
    setAutoApproveState(topic, current);

    return current.requests;
  }

  function isAutoApproveValid(topic: string): boolean {
    const current = getAutoApproveState(topic);
    if (!current) return false;

    if (current.mode === "forever") return true;

    const now = Date.now();
    const isTimeValid = Boolean(current.mode === "time" && current.timestamp && now < current.timestamp);
    const hasRequestsLeft = Boolean(current.mode === "count" && current.requests && current.requests > 0);

    return isTimeValid || hasRequestsLeft;
  }


  removeOldCacheData();

  // Helper functions for per-wallet backup status
  function getBackupStatus(walletName: string): BackupStatus {
    return walletBackupStatus.value[walletName] || 'none';
  }

  function setBackupStatus(walletName: string, status: BackupStatus) {
    if (status === 'none') {
      delete walletBackupStatus.value[walletName];
    } else {
      walletBackupStatus.value[walletName] = status;
    }
    localStorage.setItem("walletBackupStatus", JSON.stringify(walletBackupStatus.value));
  }

  function clearBackupStatus(walletName: string) {
    delete walletBackupStatus.value[walletName];
    localStorage.setItem("walletBackupStatus", JSON.stringify(walletBackupStatus.value));
  }

  // Helper functions for per-wallet metadata
  function getWalletMetadata(walletName: string): WalletMetadata {
    return walletMetadata.value[walletName] || {};
  }

  function setWalletCreatedAt(walletName: string, date: Date = new Date()) {
    if (!walletMetadata.value[walletName]) {
      walletMetadata.value[walletName] = {};
    }
    walletMetadata.value[walletName].createdAt = date.toISOString();
    localStorage.setItem("walletMetadata", JSON.stringify(walletMetadata.value));
  }

  function setHideBalances(hide: boolean) {
    hideBalances.value = hide;
    localStorage.setItem("hideBalances", hide ? "true" : "false");
  }

  function getWalletType(walletName: string): 'single' | 'hd' {
    return walletMetadata.value[walletName]?.walletType || 'single';
  }

  function setWalletType(walletName: string, type: 'single' | 'hd') {
    if (!walletMetadata.value[walletName]) {
      walletMetadata.value[walletName] = {};
    }
    walletMetadata.value[walletName].walletType = type;
    localStorage.setItem("walletMetadata", JSON.stringify(walletMetadata.value));
  }

  function snoozeBackupReminder(walletName: string, until: number) {
    if (!walletMetadata.value[walletName]) {
      walletMetadata.value[walletName] = {};
    }
    walletMetadata.value[walletName].backupReminderSnoozedUntil = until;
    localStorage.setItem("walletMetadata", JSON.stringify(walletMetadata.value));
  }

  function clearWalletMetadata(walletName: string) {
    delete walletMetadata.value[walletName];
    localStorage.setItem("walletMetadata", JSON.stringify(walletMetadata.value));
  }

  // A new wallet can take the name of a deleted one, and both the backup status and the wallet
  // metadata are stored under that name, so the old wallet's have to go before the new one
  // writes its own
  function clearWalletSettings(walletName: string) {
    clearBackupStatus(walletName);
    clearWalletMetadata(walletName);
  }

  function removeOldCacheData(){
    // remove tx- and header- keys from localStorage
    Object.keys(localStorage).forEach(key => {
      if (key.startsWith('tx-') || key.startsWith('header-')) localStorage.removeItem(key);
    });
  }

  return {
    locale,
    currency,
    bchUnit,
    explorer,
    electrumServer,
    electrumMode,
    setElectrumMode,
    chooseElectrumServer,
    setExplorer,
    setChaingraph,
    setTokenMetadataIndexer,
    setCauldronIndexer,
    chaingraph,
    cauldronIndexer,
    tokenMetadataIndexer,
    ipfsGateway,
    darkMode,
    themeMode,
    setThemeMode,
    showFiatValueHistory,
    showBalanceInHistory,
    tokenBurn,
    showCauldronSwap,
    showCauldronFTValue,
    qrScan,
    qrScannerCameraId,
    qrAnimation,
    dappActivityInNav,
    addressesInNav,
    bottomNavOnMobile,
    primaryBalance,
    greenActionButtons,
    hideBalances,
    setHideBalances,
    hasPlayedAnimation,
    featuredTokens,
    hiddenTokens,
    tokenDisplayFilter,
    showTokenVisibilityToggle,
    hasInstalledPWA,
    getBackupStatus,
    setBackupStatus,
    getWalletMetadata,
    snoozeBackupReminder,
    setWalletCreatedAt,
    getWalletType,
    setWalletType,
    clearWalletSettings,
    mintNfts,
    followTokenIdentities,
    allowDappIdentitySpends,
    identityNotificationTypes,
    identityNotificationsSince,
    identityNotificationsFollowedSince,
    nonTokenIdentities,
    strictWcSchema,
    showPrivateKeyWif,
    dateFormat,
    numberFormat,
    confirmBeforeSending,
    disableTokenIcons,
    exchangeRateProvider,
    configureExchangeRateProvider,
    getAutoApproveState,
    setAutoApproveState,
    clearAutoApproveState,
    decrementAutoApproveRequest,
    isAutoApproveValid  }
})
