import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { Notify } from "quasar";
import { createPinia, setActivePinia } from "pinia";
import { deleteNamedWallet, getNamedWalletId, saveNamedWallet } from "@cashonize/bch-wallet-lib";
import { IndexedDBProvider } from "@cashonize/bch-wallet-lib/indexeddb";
import { useEncryptionStore } from "../src/stores/encryptionStore";
import { useAppLockStore } from "../src/stores/appLockStore";
import { deleteUnreadableWallet } from "../src/utils/wallet/encryptedStorage";
import { lockVaults, VaultKeyMissingError } from "../src/utils/wallet/walletVault";

vi.mock("quasar", () => ({ Notify: { create: vi.fn() }, Dialog: { create: vi.fn() } }));

const mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const walletId = `hd:mainnet:${mnemonic}:m/44'/145'/0':0:0`;
const password = "correct horse battery";

// what a reload leaves: the storage, but no key and no store
function restart() {
  lockVaults();
  setActivePinia(createPinia());
}

async function writeRow(name: string, storedId: string, dbName = "bitcoincash") {
  const db = new IndexedDBProvider(dbName);
  await db.init();
  if (await db.getWallet(name)) await db.updateWallet(name, storedId);
  else await db.addWallet(name, storedId);
  await db.close();
}
async function readRow(name: string) {
  const db = new IndexedDBProvider("bitcoincash");
  await db.init();
  const row = await db.getWallet(name);
  await db.close();
  return row?.wallet;
}

const shownErrors = () => vi.mocked(Notify.create).mock.calls.map(([options]) => (options as { message: string }).message);

describe("the encryption store", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    localStorage.clear();
    vi.mocked(Notify.create).mockClear();
    restart();
  });

  it("asks for the password after a restart, and encrypts what was left in plaintext", async () => {
    await saveNamedWallet("mine", walletId);
    await useEncryptionStore().turnOn(password);
    await writeRow("left over", walletId);

    restart();
    const encryption = useEncryptionStore();
    await encryption.load();
    expect(encryption.enabled).toBe(true);
    expect(encryption.opened).toBe(false);
    expect(await encryption.unlock("wrong password")).toBe(false);
    expect(encryption.opened).toBe(false);
    expect(await encryption.unlock(password)).toBe(true);
    expect(await getNamedWalletId("mine")).toBe(walletId);
    expect(await readRow("left over")).toMatch(/^enc1:/);
  });

  it("asks for the earlier password of a wallet that still needs it", async () => {
    const encryption = useEncryptionStore();
    await saveNamedWallet("mine", walletId);
    await encryption.turnOn("the earlier password");
    const underEarlierKey = (await readRow("mine"))!;
    await encryption.turnOff();
    await encryption.turnOn(password);
    // as another tab would have written it
    await writeRow("mine", underEarlierKey);

    restart();
    const reopened = useEncryptionStore();
    await reopened.load();
    expect(await reopened.unlock(password)).toBe(true);
    expect(reopened.needEarlierPassword).toEqual(["mine"]);
    expect(await reopened.unlockEarlier("not that one")).toBe(false);
    // skipped: it can still be recovered, so nothing may suggest deleting it
    reopened.reportProblems();
    expect(shownErrors()).toEqual([expect.stringContaining("earlier password: mine")]);
    await expect(reopened.turnOff()).rejects.toThrow("earlier password: mine");
    expect(await reopened.unlockEarlier("the earlier password")).toBe(true);
    expect(reopened.unreadable).toEqual([]);

    restart();
    expect(await useEncryptionStore().unlock(password)).toBe(true);
    expect(await getNamedWalletId("mine")).toBe(walletId);
  });

  // under the current key, so no conversion touches it, and startup would load it all the same
  it("knows a damaged wallet from the ones that open", async () => {
    await saveNamedWallet("mine", walletId);
    await saveNamedWallet("broken", walletId);
    await useEncryptionStore().turnOn(password);
    const row = (await readRow("broken"))!;
    await writeRow("broken", row.slice(0, -2) + (row.endsWith("00") ? "11" : "00"));

    restart();
    const encryption = useEncryptionStore();
    await encryption.unlock(password);
    expect(encryption.canOpen("mine", "mainnet")).toBe(true);
    expect(encryption.canOpen("broken", "mainnet")).toBe(false);
    expect(encryption.needEarlierPassword).toEqual([]);

    await expect(encryption.turnOff()).rejects.toThrow("still on");
    expect(encryption.enabled).toBe(true);
  });

  it("opens the app when an encrypted wallet is left with encryption off, decrypting nothing by itself", async () => {
    const encryption = useEncryptionStore();
    await saveNamedWallet("mine", walletId);
    await encryption.turnOn(password);
    const encrypted = (await readRow("mine"))!;
    await encryption.turnOff();
    await writeRow("mine", encrypted);

    restart();
    const reopened = useEncryptionStore();
    await reopened.load();
    expect(reopened.enabled).toBe(true);
    expect(await reopened.unlock(password)).toBe(true);
    expect(reopened.canOpen("mine", "mainnet")).toBe(true);
    expect(await readRow("mine")).toBe(encrypted);
    await reopened.turnOff();
    expect(reopened.enabled).toBe(false);
    expect(await readRow("mine")).toBe(walletId);
  });

  // deleting the wallet would take its good mainnet row along
  it("names the network of a damaged chipnet copy, whose mainnet wallet opens", async () => {
    await saveNamedWallet("mine", walletId);
    await useEncryptionStore().turnOn(password);
    await writeRow("mine", (await readRow("mine"))!, "bchtest");
    restart();
    const encryption = useEncryptionStore();
    await encryption.unlock(password);
    encryption.reportProblems();
    expect(encryption.canOpen("mine", "mainnet")).toBe(true);
    expect(encryption.canOpen("mine", "chipnet")).toBe(false);
    expect(shownErrors()).toEqual([expect.stringContaining("Could not open: mine (chipnet).")]);
  });

  it("reports a wallet that opens but could not be encrypted", async () => {
    await useEncryptionStore().turnOn(password);
    await writeRow("mine", walletId);
    restart();
    const encryption = useEncryptionStore();
    vi.spyOn(IndexedDBProvider.prototype, "updateWallet").mockRejectedValue(new Error("disk full"));
    expect(await encryption.unlock(password)).toBe(true);
    encryption.reportProblems();
    expect(encryption.canOpen("mine", "mainnet")).toBe(true);
    expect(shownErrors()).toEqual([expect.stringContaining("Not converted yet: mine")]);
  });

  it("says that the keys are gone, rather than that every password is wrong", async () => {
    await writeRow("mine", "enc1:0011223344556677:00");
    await expect(useEncryptionStore().unlock(password)).rejects.toBeInstanceOf(VaultKeyMissingError);
  });

  it("locks the app without a PIN, where the password takes its place", async () => {
    const appLock = useAppLockStore();
    appLock.lock();
    expect(appLock.locked).toBe(false);
    await useEncryptionStore().turnOn(password);
    appLock.lock();
    expect(appLock.locked).toBe(true);
  });

  it("deletes a wallet whose key is gone, but not one that opens", async () => {
    await useEncryptionStore().turnOn(password);
    await saveNamedWallet("opens", walletId);
    await saveNamedWallet("broken", walletId);
    await writeRow("broken", "enc1:0011223344556677:00");
    await expect(deleteNamedWallet("broken")).rejects.toThrow();
    expect(await deleteUnreadableWallet("broken", "bitcoincash")).toBe(true);
    expect(await readRow("broken")).toBeUndefined();
    expect(await deleteUnreadableWallet("opens", "bitcoincash")).toBe(false);
    expect(await getNamedWalletId("opens")).toBe(walletId);
  });
});
