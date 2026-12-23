import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { vi } from "vitest";
import { IndexedDBProvider } from "@cashonize/bch-wallet-lib/indexeddb";
import { BaseWallet, deleteNamedWallet, getNamedWalletId, namedWalletExists, saveNamedWallet } from "@cashonize/bch-wallet-lib";
import { convertStoredWallets, EncryptedStorageProvider, hasEncryptedWallets, isEncryptedRow, turnOffEncryption, turnOnEncryption } from "../src/utils/wallet/encryptedStorage";
import { changeVaultPassword, createVault, encryptionEnabled, lockVaults, unlockVault, VaultLockedError } from "../src/utils/wallet/walletVault";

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

  it("finishes a conversion that was cut short", async () => {
    await saveNamedWallet("a", walletId);
    await saveNamedWallet("b", walletId);
    await createVault(password);
    // only the first of the two rows is written
    let writes = 0;
    const real = Object.getOwnPropertyDescriptor(IndexedDBProvider.prototype, "updateWallet")!.value as IndexedDBProvider["updateWallet"];
    vi.spyOn(IndexedDBProvider.prototype, "updateWallet").mockImplementation(async function (this: IndexedDBProvider, name, id) {
      writes += 1;
      if (writes > 1) throw new Error("cut short");
      await real.call(this, name, id);
    });
    await expect(convertStoredWallets()).rejects.toThrow("cut short");
    vi.restoreAllMocks();

    expect(await getNamedWalletId("a")).toBe(walletId);
    expect(await getNamedWalletId("b")).toBe(walletId);
    await convertStoredWallets();
    expect(isEncryptedRow((await storedRow("bitcoincash", "a"))!)).toBe(true);
    expect(isEncryptedRow((await storedRow("bitcoincash", "b"))!)).toBe(true);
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

  it("finishes turning off at the next unlock when it was cut short", async () => {
    await turnOnEncryption(password);
    await saveNamedWallet("mine", walletId);
    await saveNamedWallet("mine", chipnetId, "bchtest");
    vi.spyOn(IndexedDBProvider.prototype, "updateWallet").mockRejectedValue(new Error("disk full"));
    await expect(turnOffEncryption()).rejects.toThrow("disk full");
    vi.restoreAllMocks();
    lockVaults();

    expect(await encryptionEnabled()).toBe(false);
    expect(await hasEncryptedWallets()).toBe(true);
    // a new password cannot take over while a row still needs the old one
    await expect(turnOnEncryption("another")).rejects.toBeInstanceOf(VaultLockedError);
    expect(await unlockVault(password)).toBe(true);
    await convertStoredWallets();
    expect(await hasEncryptedWallets()).toBe(false);
    expect(await storedRow("bitcoincash", "mine")).toBe(walletId);
    expect(await storedRow("bchtest", "mine")).toBe(chipnetId);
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
    lockVaults();
    await expect(turnOffEncryption()).rejects.toBeInstanceOf(VaultLockedError);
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
    await expect(b.convertStoredWallets()).rejects.toThrow("locked");
    expect(await storedRow("bitcoincash", "from b")).toBeUndefined();
    expect(await readFresh("mine", "new password")).toBe(walletId);
  });

  it("keeps every wallet readable when one tab turns encryption off while another writes", async () => {
    await Promise.allSettled([a.turnOffEncryption(), b.convertStoredWallets(), addIn(b, "from b")]);

    expect(await a.encryptionEnabled()).toBe(false);
    for (const name of ["mine", "from b"]) expect(await readFresh(name, password)).toBe(walletId);
    await a.convertStoredWallets();
    expect(await a.hasEncryptedWallets()).toBe(false);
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
  });

  it("makes one vault when two tabs turn encryption on at once", async () => {
    await a.turnOffEncryption();
    const results = await Promise.allSettled([a.turnOnEncryption("from a"), b.turnOnEncryption("from b")]);

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const winner = results[0].status === "fulfilled" ? "from a" : "from b";
    expect(await readFresh("mine", winner)).toBe(walletId);
  });

  it("does not let a password change bring back a vault replaced meanwhile", async () => {
    const replace = async () => {
      await a.turnOffEncryption();
      await a.turnOnEncryption("new password");
    };
    await Promise.allSettled([replace(), b.changeVaultPassword(password, "changed in b")]);

    expect(await readFresh("mine", "new password")).toBe(walletId);
  });

  it("opens a row that a power cut left encrypted after encryption was turned off", async () => {
    const encrypted = (await storedRow("bitcoincash", "mine"))!;
    await a.turnOffEncryption();
    const db = new IndexedDBProvider("bitcoincash");
    await db.init();
    await db.updateWallet("mine", encrypted);
    await db.close();

    expect(await readFresh("mine", password)).toBe(walletId);
  });
});
