// Where bch-wallet-lib keeps the wallets and the HD wallets' address caches. Apart from the rest of
// its configuration in store.ts, as the password screen reads both before the store is loaded.
import { BaseWallet, Config } from '@cashonize/bch-wallet-lib'
import { EncryptedStorageProvider } from 'src/utils/wallet/encryptedStorage'

BaseWallet.StorageProvider = EncryptedStorageProvider
// In the WalletCache database mainnet-js wrote; without it the cache would be in memory only and
// every open would rediscover the addresses
Config.UseIndexedDBCache = true
