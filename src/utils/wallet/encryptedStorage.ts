// The library's wallet storage with the wallet ids, which hold the seed phrases, encrypted. Names
// stay readable, for the wallet list while locked, and so do rows not encrypted yet.
import { binToHex, hexToBin } from '@bitauth/libauth'
import type { WalletDbEntryI } from '@cashonize/bch-wallet-lib'
import { IndexedDBProvider } from '@cashonize/bch-wallet-lib/indexeddb'
import { appNetworks, walletDbName } from 'src/utils/wallet/networks'
import {
  activeVaultKey, decryptBytes, encryptBytes, retireVault, unlockedKey, type VaultKey, createVault,
} from 'src/utils/wallet/walletVault'

// `enc1:<key id>:<iv and ciphertext in hex>`; no wallet id of the library starts this way
const rowPrefix = 'enc1'

export function isEncryptedRow(storedId: string): boolean {
  return storedId.startsWith(`${rowPrefix}:`)
}

// A row decrypts only under its own name in its own database
const rowContext = (dbName: string, name: string) => ['cashonize-wallet', '1', dbName, name]

async function encryptRow({ keyId, key }: VaultKey, dbName: string, name: string, walletId: string): Promise<string> {
  const encrypted = await encryptBytes(key, new TextEncoder().encode(walletId), rowContext(dbName, name))
  return `${rowPrefix}:${keyId}:${binToHex(encrypted)}`
}

async function decryptRow(dbName: string, name: string, storedId: string): Promise<string> {
  if (!isEncryptedRow(storedId)) return storedId
  const [, keyId = '', encrypted = ''] = storedId.split(':')
  const walletId = await decryptBytes(unlockedKey(keyId), hexToBin(encrypted), rowContext(dbName, name))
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
    const vaultKey = await activeVaultKey()
    if (!vaultKey) return walletId
    return await encryptRow(vaultKey, this.dbName, name, walletId)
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
    return { name, wallet: await decryptRow(this.dbName, name, row.wallet) }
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

async function convertRows(
  needsConverting: (storedId: string) => boolean,
  convert: (dbName: string, name: string, storedId: string) => Promise<string>,
): Promise<void> {
  for (const dbName of appNetworks.map(walletDbName)) {
    const rows = new IndexedDBProvider(dbName)
    await rows.init()
    try {
      for (const { name, wallet } of await rows.getWallets()) {
        if (!needsConverting(wallet)) continue
        const converted = await convert(dbName, name, wallet)
        // the row again, right before it is replaced: another tab may have changed or deleted it
        const current = await rows.getWallet(name)
        if (current?.wallet !== wallet) throw new Error(`The stored wallet '${name}' changed meanwhile`)
        await rows.updateWallet(name, converted)
      }
    } finally {
      await rows.close()
    }
  }
}

// Whether the password is needed, which it can still be after encryption was turned off: a
// conversion cut short leaves encrypted rows behind
export async function hasEncryptedWallets(): Promise<boolean> {
  for (const dbName of appNetworks.map(walletDbName)) {
    const rows = new IndexedDBProvider(dbName)
    await rows.init()
    try {
      const wallets = await rows.getWallets()
      if (wallets.some(({ wallet }) => isEncryptedRow(wallet))) return true
    } finally {
      await rows.close()
    }
  }
  return false
}

// Brings every row in line with encryption being on or off. Run it after each unlock, to finish a
// conversion that was cut short.
export async function convertStoredWallets(): Promise<void> {
  const vaultKey = await activeVaultKey()
  if (!vaultKey) {
    await convertRows(isEncryptedRow, decryptRow)
    return
  }
  await convertRows(storedId => !isEncryptedRow(storedId), async (dbName, name, walletId) => {
    const storedId = await encryptRow(vaultKey, dbName, name, walletId)
    const reopened = await decryptRow(dbName, name, storedId)
    if (reopened !== walletId) throw new Error(`The wallet '${name}' could not be encrypted`)
    return storedId
  })
}

// Converts first as well: a row still encrypted with a retired key needs that key's password
export async function turnOnEncryption(password: string): Promise<void> {
  await convertStoredWallets()
  await createVault(password)
  await convertStoredWallets()
}

export async function turnOffEncryption(): Promise<void> {
  // while locked this fails here, with encryption still on
  await activeVaultKey()
  await retireVault()
  await convertStoredWallets()
}
