import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { createPinia, setActivePinia } from "pinia";
import { deleteNamedWallet, getNamedWalletId, saveNamedWallet } from "@cashonize/bch-wallet-lib";
import { IndexedDBProvider } from "@cashonize/bch-wallet-lib/indexeddb";
import { useEncryptionStore } from "../src/stores/encryptionStore";
import { useAppLockStore } from "../src/stores/appLockStore";
import { deleteUnreadableWallet } from "../src/utils/wallet/encryptedStorage";
import { lockVaults } from "../src/utils/wallet/walletVault";

const mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const walletId = `hd:mainnet:${mnemonic}:m/44'/145'/0':0:0`;
const password = "correct horse battery";

// what a reload leaves: the storage, but no key and no store
function restart() {
  lockVaults();
  setActivePinia(createPinia());
}

async function writeRow(name: string, storedId: string) {
  const db = new IndexedDBProvider("bitcoincash");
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

describe("the encryption store", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    localStorage.clear();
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
    expect(await reopened.unlockEarlier("the earlier password")).toBe(true);
    expect(reopened.unreadable).toEqual([]);

    restart();
    expect(await useEncryptionStore().unlock(password)).toBe(true);
    expect(await getNamedWalletId("mine")).toBe(walletId);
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
