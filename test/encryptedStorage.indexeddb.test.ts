import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { vi } from "vitest";
import { IndexedDBProvider } from "@cashonize/bch-wallet-lib/indexeddb";
import { BaseWallet, Config, deleteNamedWallet, getNamedWalletId, namedWalletExists, saveNamedWallet } from "@cashonize/bch-wallet-lib";
import { encryptStoredWallets, EncryptedStorageProvider, isEncryptedRow, turnOffEncryption, turnOnEncryption } from "../src/utils/wallet/encryptedStorage";
import { changeVaultPassword, createVault, encryptionEnabled, lockVaults, NewerFormatError, unlockVault, vaultDbName, VaultKeyMissingError, VaultLockedError } from "../src/utils/wallet/walletVault";

// Against a real IndexedDB implementation and through the library's own functions, as the app
// stores and opens wallets

const mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const walletId = `hd:mainnet:${mnemonic}:m/44'/145'/0':0:0`;
const chipnetId = `seed:testnet:${mnemonic}:m/44'/145'/0'/0/0`;
const password = "correct horse battery";

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  BaseWallet.StorageProvider = EncryptedStorageProvider;
  lockVaults();
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function storedRow(dbName: string, name: string) {
  const db = new IndexedDBProvider(dbName);
  await db.init();
  const row = await db.getWallet(name);
  await db.close();
  return row?.wallet;
}

describe("encrypted wallet storage", () => {
  it("stores plaintext while there is no vault, as before", async () => {
    await saveNamedWallet("mine", walletId);
    expect(await storedRow("bitcoincash", "mine")).toBe(walletId);
    expect(await getNamedWalletId("mine")).toBe(walletId);
  });

  it("encrypts the wallets of every network, and the ones added later", async () => {
    await saveNamedWallet("mine", walletId);
    await saveNamedWallet("mine", chipnetId, "bchtest");
    await turnOnEncryption(password);
    await saveNamedWallet("later", walletId);

    for (const [dbName, name] of [["bitcoincash", "mine"], ["bchtest", "mine"], ["bitcoincash", "later"]] as const) {
      const stored = await storedRow(dbName, name);
      expect(stored).toMatch(/^enc1:[0-9a-f]{16}:/);
      expect(stored).not.toContain("abandon");
    }
    expect(await getNamedWalletId("mine")).toBe(walletId);
    expect(await getNamedWalletId("mine", "bchtest")).toBe(chipnetId);
    expect(await getNamedWalletId("later")).toBe(walletId);
  });

  it("while locked, knows the names but neither opens, stores nor deletes a wallet", async () => {
    await saveNamedWallet("mine", walletId);
    await turnOnEncryption(password);
    lockVaults();

    expect(await namedWalletExists("mine")).toBe(true);
    await expect(getNamedWalletId("mine")).rejects.toBeInstanceOf(VaultLockedError);
    await expect(saveNamedWallet("new", walletId)).rejects.toBeInstanceOf(VaultLockedError);
    await expect(deleteNamedWallet("mine")).rejects.toBeInstanceOf(VaultLockedError);
    expect(await storedRow("bitcoincash", "new")).toBeUndefined();
    expect(isEncryptedRow((await storedRow("bitcoincash", "mine"))!)).toBe(true);

    expect(await unlockVault("wrong")).toBe(false);
    await expect(getNamedWalletId("mine")).rejects.toBeInstanceOf(VaultLockedError);
    expect(await unlockVault(password)).toBe(true);
    expect(await getNamedWalletId("mine")).toBe(walletId);
  });

  it("changes the password without touching a wallet", async () => {
    await saveNamedWallet("mine", walletId);
    await turnOnEncryption(password);
    const stored = await storedRow("bitcoincash", "mine");

    expect(await changeVaultPassword("wrong", "new password")).toBe(false);
    expect(await changeVaultPassword(password, "new password")).toBe(true);
    lockVaults();

    expect(await unlockVault(password)).toBe(false);
    expect(await unlockVault("new password")).toBe(true);
    expect(await storedRow("bitcoincash", "mine")).toBe(stored);
    expect(await getNamedWalletId("mine")).toBe(walletId);
  });

  it("converts the wallets it can, names the others, and finishes at the next unlock", async () => {
    for (const name of ["a", "b", "c"]) await saveNamedWallet(name, walletId);
    const update = Object.getOwnPropertyDescriptor(IndexedDBProvider.prototype, "updateWallet")!.value as IndexedDBProvider["updateWallet"];
    vi.spyOn(IndexedDBProvider.prototype, "updateWallet").mockImplementation(async function (this: IndexedDBProvider, name, id) {
      if (name === "a") throw new Error("disk full");
      // reported as written, but never committed
      if (name === "b") return;
      await update.call(this, name, id);
    });
    await expect(turnOnEncryption(password)).rejects.toThrow("Not converted: a, b");
    vi.restoreAllMocks();
    expect(isEncryptedRow((await storedRow("bitcoincash", "c"))!)).toBe(true);
    expect(await getNamedWalletId("a")).toBe(walletId);

    await expect(turnOnEncryption("another password")).rejects.toThrow("already on");
    await turnOnEncryption(password);
    for (const name of ["a", "b", "c"]) {
      expect(isEncryptedRow((await storedRow("bitcoincash", name))!)).toBe(true);
      expect(await getNamedWalletId(name)).toBe(walletId);
    }
  });

  it("removes the private keys an older version cached for a wallet that is not opened", async () => {
    Config.UseIndexedDBCache = true;
    const cache = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("WalletCache", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("WalletCache");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("could not open the cache"));
    });
    const store = () => cache.transaction("WalletCache", "readwrite").objectStore("WalletCache");
    store().put('{"walletCache":{"id-0-false":{"privateKey":"11"}},"indexCache":{}}', "walletCache-id");
    await turnOnEncryption(password);

    const record = await new Promise((resolve) => {
      const request = store().get("walletCache-id");
      request.onsuccess = () => resolve(request.result);
    });
    cache.close();
    Config.UseIndexedDBCache = false;
    expect(record).toContain("id-0-false");
    expect(record).not.toContain("privateKey");
  });

  it("refuses what a newer version encrypted, rather than taking it for plaintext or a wrong password", async () => {
    await turnOnEncryption(password);
    const db = new IndexedDBProvider("bitcoincash");
    await db.init();
    await db.addWallet("newer", "enc2:something");
    await db.close();

    await expect(getNamedWalletId("newer")).rejects.toBeInstanceOf(NewerFormatError);
    await expect(encryptStoredWallets()).rejects.toThrow("Not converted: newer");
    expect(await storedRow("bitcoincash", "newer")).toBe("enc2:something");

    const vault = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(vaultDbName, 1);
      request.onsuccess = () => resolve(request.result);
    });
    const records = vault.transaction("keys", "readwrite").objectStore("keys");
    await new Promise<void>((resolve) => {
      records.put({ keyId: "later", version: 2, active: false }).onsuccess = () => resolve();
    });
    vault.close();
    await expect(unlockVault(password)).rejects.toBeInstanceOf(NewerFormatError);
  });

  it("says that a key is gone, rather than that the wallet is locked", async () => {
    await turnOnEncryption(password);
    await saveNamedWallet("mine", walletId);
    await new Promise<void>((resolve) => {
      indexedDB.deleteDatabase(vaultDbName).onsuccess = () => resolve();
    });
    lockVaults();
    await expect(getNamedWalletId("mine")).rejects.toBeInstanceOf(VaultKeyMissingError);
  });

  it("does not block deleting the database after a read or write while locked", async () => {
    await turnOnEncryption(password);
    await saveNamedWallet("mine", walletId);
    lockVaults();
    await expect(getNamedWalletId("mine")).rejects.toBeInstanceOf(VaultLockedError);
    await expect(saveNamedWallet("new", walletId)).rejects.toBeInstanceOf(VaultLockedError);

    const outcome = await new Promise<string>((resolve) => {
      const request = indexedDB.deleteDatabase("bitcoincash");
      request.onsuccess = () => resolve("deleted");
      request.onblocked = () => resolve("blocked");
    });
    expect(outcome).toBe("deleted");
  });

  it("leaves a wallet alone that another tab replaced meanwhile", async () => {
    await saveNamedWallet("mine", walletId);
    const read = Object.getOwnPropertyDescriptor(IndexedDBProvider.prototype, "getWallet")!.value as IndexedDBProvider["getWallet"];
    vi.spyOn(IndexedDBProvider.prototype, "getWallet").mockImplementationOnce(async function (this: IndexedDBProvider, name) {
      await this.updateWallet(name, "another wallet");
      return await read.call(this, name);
    });
    await expect(turnOnEncryption(password)).rejects.toThrow("Not converted: mine");
    expect(await storedRow("bitcoincash", "mine")).toBe("another wallet");
  });

  it("leaves nothing encrypted when another tab turns encryption off while this one encrypts", async () => {
    await saveNamedWallet("mine", walletId);
    const update = Object.getOwnPropertyDescriptor(IndexedDBProvider.prototype, "updateWallet")!.value as IndexedDBProvider["updateWallet"];
    vi.spyOn(IndexedDBProvider.prototype, "updateWallet").mockImplementationOnce(async function (this: IndexedDBProvider, name, id) {
      await turnOffEncryption();
      await update.call(this, name, id);
    });
    await turnOnEncryption(password);
    expect(await encryptionEnabled()).toBe(false);
    expect(await storedRow("bitcoincash", "mine")).toBe(walletId);
  });

  it("also decrypts a wallet added while encryption is being turned off", async () => {
    await turnOnEncryption(password);
    await saveNamedWallet("mine", walletId);
    const update = Object.getOwnPropertyDescriptor(IndexedDBProvider.prototype, "updateWallet")!.value as IndexedDBProvider["updateWallet"];
    vi.spyOn(IndexedDBProvider.prototype, "updateWallet").mockImplementationOnce(async function (this: IndexedDBProvider, name, id) {
      await update.call(this, name, id);
      await saveNamedWallet("late", walletId);
      expect(isEncryptedRow((await storedRow("bitcoincash", "late"))!)).toBe(true);
    });
    await turnOffEncryption();
    expect(await storedRow("bitcoincash", "late")).toBe(walletId);
  });

  it("does not open a row copied to another name or network", async () => {
    await createVault(password);
    await saveNamedWallet("mine", walletId);
    const stored = (await storedRow("bitcoincash", "mine"))!;
    for (const [dbName, name] of [["bitcoincash", "other"], ["bchtest", "mine"]] as const) {
      const db = new IndexedDBProvider(dbName);
      await db.init();
      await db.addWallet(name, stored);
      await db.close();
      await expect(getNamedWalletId(name, dbName)).rejects.toThrow();
    }
  });

  it("never replaces a vault, which wallets may depend on", async () => {
    await createVault(password);
    await saveNamedWallet("mine", walletId);
    await expect(createVault("another")).rejects.toThrow();
    lockVaults();
    expect(await unlockVault(password)).toBe(true);
    expect(await getNamedWalletId("mine")).toBe(walletId);
  });

  it("stays on when a wallet cannot be decrypted, and encrypts the others again", async () => {
    await turnOnEncryption(password);
    await saveNamedWallet("a", walletId);
    await saveNamedWallet("b", walletId);
    const update = Object.getOwnPropertyDescriptor(IndexedDBProvider.prototype, "updateWallet")!.value as IndexedDBProvider["updateWallet"];
    vi.spyOn(IndexedDBProvider.prototype, "updateWallet").mockImplementation(async function (this: IndexedDBProvider, name, id) {
      if (name === "b") throw new Error("disk full");
      await update.call(this, name, id);
    });
    await expect(turnOffEncryption()).rejects.toThrow("Not converted: b");
    vi.restoreAllMocks();
    expect(await encryptionEnabled()).toBe(true);
    expect(isEncryptedRow((await storedRow("bitcoincash", "a"))!)).toBe(true);
    await turnOffEncryption();
    expect(await encryptionEnabled()).toBe(false);
    expect(await storedRow("bitcoincash", "a")).toBe(walletId);
    expect(await storedRow("bitcoincash", "b")).toBe(walletId);
  });

  it("refuses the password from before encryption was turned off and on again", async () => {
    await turnOnEncryption(password);
    await saveNamedWallet("mine", walletId);
    await turnOffEncryption();
    await turnOnEncryption("new password");
    lockVaults();

    expect(await unlockVault(password)).toBe(false);
    await expect(getNamedWalletId("mine")).rejects.toBeInstanceOf(VaultLockedError);
    expect(await unlockVault("new password")).toBe(true);
    expect(await getNamedWalletId("mine")).toBe(walletId);
  });

  it("stays on when it is turned off while locked", async () => {
    await turnOnEncryption(password);
    await saveNamedWallet("mine", walletId);
    lockVaults();
    await expect(turnOffEncryption()).rejects.toThrow("Not converted: mine");
    expect(await encryptionEnabled()).toBe(true);
  });
});

// A tab shares IndexedDB with the others but has its own copy of the modules, and so
// its own unlocked keys
async function openTab() {
  vi.resetModules();
  const vault = await import("../src/utils/wallet/walletVault");
  const storage = await import("../src/utils/wallet/encryptedStorage");
  return { ...vault, ...storage };
}
type Tab = Awaited<ReturnType<typeof openTab>>;

async function addIn(tab: Tab, name: string) {
  const db = new tab.EncryptedStorageProvider("bitcoincash");
  await db.init();
  try {
    return await db.addWallet(name, walletId);
  } finally {
    await db.close();
  }
}

// what a freshly loaded app reads with the password, whether encryption ended up on or off
async function readFresh(name: string, withPassword: string) {
  const tab = await openTab();
  await tab.unlockVault(withPassword);
  const db = new tab.EncryptedStorageProvider("bitcoincash");
  await db.init();
  try {
    return (await db.getWallet(name))?.wallet;
  } finally {
    await db.close();
  }
}

describe("encrypted wallet storage across two tabs", () => {
  let a: Tab;
  let b: Tab;
  beforeEach(async () => {
    a = await openTab();
    b = await openTab();
    await a.createVault(password);
    await addIn(a, "mine");
    await b.unlockVault(password);
  });

  it("does not encrypt with the key of a vault turned off and on again elsewhere", async () => {
    await a.turnOffEncryption();
    await a.turnOnEncryption("new password");

    await expect(addIn(b, "from b")).rejects.toThrow("locked");
    await expect(b.encryptStoredWallets()).rejects.toThrow("locked");
    expect(await storedRow("bitcoincash", "from b")).toBeUndefined();
    expect(await readFresh("mine", "new password")).toBe(walletId);
  });

  it("still opens a row another tab writes with a key that was just retired", async () => {
    // b has read the active key when a turns encryption off, and writes only after that
    const db = new IndexedDBProvider("bitcoincash");
    await db.init();
    await addIn(b, "from b");
    const written = (await storedRow("bitcoincash", "from b"))!;
    await a.turnOffEncryption();
    await db.updateWallet("from b", written);
    await db.close();

    expect(await readFresh("from b", password)).toBe(walletId);
    // and it moves to the current key once both are unlocked
    await a.turnOnEncryption("new password");
    expect(await readFresh("from b", "new password")).toBe(walletId);
  });

  it("does not turn encryption back on by a password change that was under way", async () => {
    // a turns it off while b derives the key of the new password
    const deriveKey = crypto.subtle.deriveKey.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "deriveKey").mockImplementationOnce(async (...args) => {
      await a.turnOffEncryption();
      return await deriveKey(...args);
    });
    await expect(b.changeVaultPassword(password, "changed in b")).rejects.toThrow();

    expect(await a.encryptionEnabled()).toBe(false);
  });
});
