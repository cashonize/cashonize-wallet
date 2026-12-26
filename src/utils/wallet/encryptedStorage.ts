// The library's wallet storage with the wallet ids, which hold the seed phrases, encrypted. Names
// stay readable, for the wallet list while locked, and so do rows not encrypted yet.
import { binToHex, hexToBin } from '@bitauth/libauth'
import { removeCachedPrivateKeys, type WalletDbEntryI } from '@cashonize/bch-wallet-lib'
import { IndexedDBProvider } from '@cashonize/bch-wallet-lib/indexeddb'
import { appNetworks, walletDbName } from 'src/utils/wallet/networks'
import {
  activeVaultKey, createVault, decryptBytes, encryptBytes, encryptionEnabled, NewerFormatError, retireVault, unlockVault,
  vaultKey, WalletConversionError, type FailedWallet, type VaultKey,
} from 'src/utils/wallet/walletVault'

// `enc1:<key id>:<iv and ciphertext in hex>`; no wallet id of the library starts this way
const rowPrefix = 'enc1'

// In a later format too, which must never be taken for plaintext
export function isEncryptedRow(storedId: string): boolean {
  return /^enc\d+:/.test(storedId)
}

// A row decrypts only under its own name in its own database
const rowContext = (dbName: string, name: string) => ['cashonize-wallet', '1', dbName, name]

async function encryptRow({ keyId, key }: VaultKey, dbName: string, name: string, walletId: string): Promise<string> {
  const encrypted = await encryptBytes(key, new TextEncoder().encode(walletId), rowContext(dbName, name))
  return `${rowPrefix}:${keyId}:${binToHex(encrypted)}`
}

async function decryptRow(dbName: string, name: string, storedId: string): Promise<string> {
  if (!isEncryptedRow(storedId)) return storedId
  const [prefix, keyId = '', encrypted = ''] = storedId.split(':')
  if (prefix !== rowPrefix) throw new NewerFormatError()
  const key = await vaultKey(keyId)
  const walletId = await decryptBytes(key, hexToBin(encrypted), rowContext(dbName, name))
  return new TextDecoder().decode(walletId)
}

export class EncryptedStorageProvider {
  private readonly rows: IndexedDBProvider

  constructor(private readonly dbName: string) {
    this.rows = new IndexedDBProvider(dbName)
  }

  async init() {
    await this.rows.init()
    return this
  }

  async close() {
    await this.rows.close()
    return this
  }

  // Asks the vault itself rather than a flag in memory: with encryption turned on in another
  // tab, this one fails as locked instead of storing a seed phrase in plaintext
  private async toStore(name: string, walletId: string): Promise<string> {
    return await this.closeOnFailure(async () => {
      const activeKey = await activeVaultKey()
      if (!activeKey) return walletId
      return await encryptRow(activeKey, this.dbName, name, walletId)
    })
  }

  // The library closes the connection only after a success, and an open one blocks deleting the
  // database
  private async closeOnFailure<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action()
    } catch (error) {
      await this.close()
      throw error
    }
  }

  async addWallet(name: string, walletId: string): Promise<boolean> {
    const storedId = await this.toStore(name, walletId)
    return await this.rows.addWallet(name, storedId)
  }

  async updateWallet(name: string, walletId: string): Promise<void> {
    const storedId = await this.toStore(name, walletId)
    await this.rows.updateWallet(name, storedId)
  }

  async getWallet(name: string): Promise<WalletDbEntryI | undefined> {
    const row = await this.rows.getWallet(name)
    if (!row) return undefined
    const wallet = await this.closeOnFailure(() => decryptRow(this.dbName, name, row.wallet))
    return { name, wallet }
  }

  async getWallets(): Promise<WalletDbEntryI[]> {
    const rows = await this.rows.getWallets()
    return await Promise.all(rows.map(async ({ name, wallet }) => (
      { name, wallet: await decryptRow(this.dbName, name, wallet) }
    )))
  }

  async walletExists(name: string): Promise<boolean> {
    return await this.rows.walletExists(name)
  }

  async deleteWallet(name: string): Promise<void> {
    await this.rows.deleteWallet(name)
  }
}

function rowLabel(dbName: string, name: string): string {
  const network = appNetworks.find(appNetwork => walletDbName(appNetwork) === dbName)
  return network === 'mainnet' ? name : `${name} (${network})`
}

// Converts every row it can, and names the ones it could not at the end
async function convertRows(
  needsConverting: (storedId: string) => boolean,
  convert: (dbName: string, name: string, storedId: string) => Promise<string>,
): Promise<void> {
  const failed: FailedWallet[] = []
  for (const dbName of appNetworks.map(walletDbName)) {
    const rows = new IndexedDBProvider(dbName)
    await rows.init()
    try {
      for (const { name, wallet } of await rows.getWallets()) {
        if (!needsConverting(wallet)) continue
        try {
          const converted = await convert(dbName, name, wallet)
          // another tab may have deleted, replaced or converted it meanwhile
          const current = await rows.getWallet(name)
          if (!current || !needsConverting(current.wallet)) continue
          if (current.wallet !== wallet) throw new Error('The stored wallet changed meanwhile')
          await rows.updateWallet(name, converted)
          // the library reports a write before it is committed, which can still fail
          const written = await rows.getWallet(name)
          if (written?.wallet === wallet) throw new Error('The wallet was not saved')
        } catch (error) {
          failed.push({ wallet: name, dbName, label: rowLabel(dbName, name), error })
        }
      }
    } finally {
      await rows.close()
    }
  }
  if (failed.length) throw new WalletConversionError(failed)
}

async function storedRows(): Promise<{ dbName: string, name: string, wallet: string }[]> {
  const stored = []
  for (const dbName of appNetworks.map(walletDbName)) {
    const rows = new IndexedDBProvider(dbName)
    await rows.init()
    try {
      const wallets = await rows.getWallets()
      stored.push(...wallets.map(({ name, wallet }) => ({ dbName, name, wallet })))
    } finally {
      await rows.close()
    }
  }
  return stored
}

export async function hasEncryptedWallets(): Promise<boolean> {
  const rows = await storedRows()
  return rows.some(({ wallet }) => isEncryptedRow(wallet))
}

// The wallets that do not open with the keys unlocked now
export async function unreadableWallets(): Promise<FailedWallet[]> {
  const failed: FailedWallet[] = []
  for (const { dbName, name, wallet } of await storedRows()) {
    try {
      await decryptRow(dbName, name, wallet)
    } catch (error) {
      failed.push({ wallet: name, dbName, label: rowLabel(dbName, name), error })
    }
  }
  return failed
}

// For a wallet the library cannot delete, as it reads the row first. False when the row is not
// encrypted, or opens: then deleting it failed for another reason.
export async function deleteUnreadableWallet(name: string, dbName: string): Promise<boolean> {
  const rows = new IndexedDBProvider(dbName)
  await rows.init()
  try {
    const row = await rows.getWallet(name)
    if (!row || !isEncryptedRow(row.wallet)) return false
    const readable = await decryptRow(dbName, name, row.wallet).then(() => true, () => false)
    if (readable) return false
    await rows.deleteWallet(name)
    return true
  } finally {
    await rows.close()
  }
}

// Encrypts what is not encrypted with the active key, and removes the private keys older versions
// cached. Run it after each unlock: it finishes a conversion that was cut short.
export async function encryptStoredWallets(): Promise<void> {
  const activeKey = await activeVaultKey()
  if (!activeKey) return
  const underActiveKey = `${rowPrefix}:${activeKey.keyId}:`
  try {
    await convertRows(storedId => !storedId.startsWith(underActiveKey), async (dbName, name, storedId) => {
      const walletId = await decryptRow(dbName, name, storedId)
      return await encryptRow(activeKey, dbName, name, walletId)
    })
  } finally {
    await removeCachedPrivateKeys()
  }
  // another tab turned encryption off meanwhile, and may have missed what was encrypted here
  if (!await encryptionEnabled()) await convertRows(isEncryptedRow, decryptRow)
}

// Can be called again after a failure, with the same password: encryption is already on by then
export async function turnOnEncryption(password: string): Promise<void> {
  if (!await encryptionEnabled()) {
    await createVault(password)
  } else if (!await unlockVault(password)) {
    throw new Error('Encryption is already on with another password')
  }
  await encryptStoredWallets()
}

// Encryption stays on until every wallet is decrypted, so one cut short is undone at the next unlock
export async function turnOffEncryption(): Promise<void> {
  try {
    await convertRows(isEncryptedRow, decryptRow)
  } catch (error) {
    // still on: what was decrypted is encrypted again, by the next unlock if this fails too
    await encryptStoredWallets().catch(() => undefined)
    throw error
  }
  await retireVault()
  // what another tab added meanwhile
  await convertRows(isEncryptedRow, decryptRow)
}
