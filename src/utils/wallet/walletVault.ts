// The keys that encrypt the stored wallets. A random data key encrypts the wallet rows and the
// password encrypts that data key, so changing the password rewrites no wallet.
// Turning encryption off retires a key but never deletes it, as another browser tab may still write
// a row with it. In IndexedDB because a write there can be waited for until it is on disk.
import { binToHex, hexToBin } from '@bitauth/libauth'

export const vaultDbName = 'cashonize-vault'
const storeName = 'keys'
const passwordIterations = 600_000

// Whoever copies the storage can try passwords without limit, so a PIN is not enough
export const passwordMinLength = 12
export function isStrongPassword(password: string): boolean {
  return password.length >= passwordMinLength && !/^\d+$/.test(password)
}

interface VaultRecord {
  keyId: string
  version: 1
  // the one new rows are encrypted with; the others are kept in case a row still needs them
  active: boolean
  kdf: 'PBKDF2-SHA256'
  iterations: number
  salt: string
  wrappedKey: string
}

export class VaultLockedError extends Error {
  override name = 'VaultLockedError'
  constructor() { super('The wallets are encrypted and locked') }
}

export class VaultKeyMissingError extends Error {
  override name = 'VaultKeyMissingError'
  constructor() { super('The key this wallet is encrypted with is gone') }
}

// Told apart from a wrong password and from plaintext, so a later format can be introduced safely
export class NewerFormatError extends Error {
  override name = 'NewerFormatError'
  constructor() { super('Encrypted by a newer version of the app') }
}

export interface FailedWallet {
  wallet: string
  dbName: string
  // the name to show, with the network unless it is mainnet: an older wallet has a row on two
  label: string
  error: unknown
}

export function walletNames(failed: FailedWallet[]): string[] {
  return failed.map(({ label }) => label)
}

export class WalletConversionError extends Error {
  override name = 'WalletConversionError'
  constructor(readonly failed: FailedWallet[]) {
    super(`Not converted: ${walletNames(failed).join(', ')}`)
  }
}

export interface VaultKey { keyId: string, key: CryptoKey }

// by key id
const unlockedKeys = new Map<string, CryptoKey>()

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(vaultDbName, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'keyId' })
    request.onsuccess = () => {
      // makes way for a delete of all wallets, which would otherwise wait on this connection
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = () => reject(request.error ?? new Error('Could not open the vault'))
  })
}

// Resolves once the transaction is complete, and with 'strict' durability that is on disk
async function vaultTransaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openVaultDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(storeName, mode, { durability: 'strict' })
      const request = run(transaction.objectStore(storeName))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error ?? new Error('The vault was not changed'))
    })
  } finally {
    db.close()
  }
}

async function readRecords(): Promise<VaultRecord[]> {
  const records = await vaultTransaction('readonly', store => store.getAll() as IDBRequest<VaultRecord[]>)
  // as strings: the types only allow what this version writes
  const known = records.every(({ version, kdf }) => `${version} ${kdf}` === '1 PBKDF2-SHA256')
  if (!known) throw new NewerFormatError()
  return records
}

async function activeRecord(): Promise<VaultRecord | undefined> {
  const records = await readRecords()
  return records.find(record => record.active)
}

// Writes the record only if `allowed` accepts the ones stored, both in one transaction, as another
// tab may have changed them since they were read
async function writeRecord(record: VaultRecord, allowed: (stored: VaultRecord[]) => boolean): Promise<void> {
  await vaultTransaction('readwrite', (store) => {
    const request = store.getAll() as IDBRequest<VaultRecord[]>
    request.onsuccess = () => {
      if (allowed(request.result)) store.put(record)
      else store.transaction.abort()
    }
    return request
  })
}

// The context is authenticated along, so a ciphertext copied elsewhere does not decrypt there
export async function encryptBytes(key: CryptoKey, data: Uint8Array, context: string[]): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const additionalData = new TextEncoder().encode(JSON.stringify(context))
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, data as BufferSource)
  return new Uint8Array([...iv, ...new Uint8Array(encrypted)])
}

export async function decryptBytes(key: CryptoKey, encrypted: Uint8Array, context: string[]): Promise<Uint8Array> {
  const iv = encrypted.slice(0, 12)
  const additionalData = new TextEncoder().encode(JSON.stringify(context))
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, encrypted.slice(12))
  return new Uint8Array(data)
}

async function passwordKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  // normalized, as keyboards differ in how they compose an accented letter
  const passwordBytes = new TextEncoder().encode(password.normalize('NFKC'))
  const material = await crypto.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveKey'])
  return await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  )
}

const wrapContext = (keyId: string) => ['cashonize-vault', '1', keyId]

async function wrapDataKey(keyId: string, dataKey: Uint8Array, password: string): Promise<VaultRecord> {
  if (!password) throw new Error('The password is empty')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const wrappingKey = await passwordKey(password, salt, passwordIterations)
  const wrappedKey = await encryptBytes(wrappingKey, dataKey, wrapContext(keyId))
  return {
    keyId, version: 1, active: true, kdf: 'PBKDF2-SHA256', iterations: passwordIterations,
    salt: binToHex(salt), wrappedKey: binToHex(wrappedKey),
  }
}

// Undefined for a wrong password or a damaged record, which AES-GCM cannot tell apart
async function unwrapDataKey(record: VaultRecord, password: string): Promise<Uint8Array | undefined> {
  const wrappingKey = await passwordKey(password, hexToBin(record.salt), record.iterations)
  try {
    return await decryptBytes(wrappingKey, hexToBin(record.wrappedKey), wrapContext(record.keyId))
  } catch (error) {
    if (error instanceof DOMException && error.name === 'OperationError') return undefined
    throw error
  }
}

async function importDataKey(dataKey: Uint8Array): Promise<CryptoKey> {
  return await crypto.subtle.importKey('raw', dataKey as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function encryptionEnabled(): Promise<boolean> {
  const record = await activeRecord()
  return record !== undefined
}

// Opens the stored record before it resolves, so nothing is encrypted with a key that was not kept
export async function createVault(password: string): Promise<void> {
  const keyId = binToHex(crypto.getRandomValues(new Uint8Array(8)))
  const record = await wrapDataKey(keyId, crypto.getRandomValues(new Uint8Array(32)), password)
  await writeRecord(record, stored => !stored.some(({ active }) => active))
  await unlockVault(password)
  if (!unlockedKeys.has(keyId)) throw new Error('The stored vault does not open')
}

// Unlocks retired keys too, as a row may still need one, but while encryption is on only the
// current password returns true: an old one must not pass the app's lock
export async function unlockVault(password: string): Promise<boolean> {
  const records = await readRecords()
  if (records.length === 0) throw new VaultKeyMissingError()
  const encryptionOn = records.some(({ active }) => active)
  let opened = false
  for (const record of records) {
    const dataKey = await unwrapDataKey(record, password)
    if (!dataKey) continue
    unlockedKeys.set(record.keyId, await importDataKey(dataKey))
    if (record.active || !encryptionOn) opened = true
  }
  return opened
}

export function lockVaults(): void {
  unlockedKeys.clear()
}

export async function changeVaultPassword(oldPassword: string, newPassword: string): Promise<boolean> {
  const record = await activeRecord()
  if (!record) throw new Error('The wallets are not encrypted')
  const dataKey = await unwrapDataKey(record, oldPassword)
  if (!dataKey) return false
  const newRecord = await wrapDataKey(record.keyId, dataKey, newPassword)
  await writeRecord(newRecord, stored => stored.some(({ active, wrappedKey }) => active && wrappedKey === record.wrappedKey))
  return true
}

// The key new rows are encrypted with, undefined while encryption is off
export async function activeVaultKey(): Promise<VaultKey | undefined> {
  const record = await activeRecord()
  if (!record) return undefined
  return { keyId: record.keyId, key: await vaultKey(record.keyId) }
}

export async function retireVault(): Promise<void> {
  const record = await activeRecord()
  if (!record) return
  await writeRecord({ ...record, active: false }, stored => (
    stored.some(({ active, wrappedKey }) => active && wrappedKey === record.wrappedKey)
  ))
}

export async function vaultKey(keyId: string): Promise<CryptoKey> {
  const key = unlockedKeys.get(keyId)
  if (key) return key
  const records = await readRecords()
  if (records.some(record => record.keyId === keyId)) throw new VaultLockedError()
  throw new VaultKeyMissingError()
}
