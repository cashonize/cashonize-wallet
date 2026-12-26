// The password that encrypts the stored wallets. It is asked when the app starts; after that the
// app lock takes over (appLockStore), with the password in place of a PIN that is not set.
import { ref } from 'vue'
import { defineStore } from 'pinia'
import { displayAndLogError } from 'src/utils/errorHandling'
import 'src/utils/wallet/libraryStorage'
import {
  encryptStoredWallets, hasEncryptedWallets, turnOffEncryption, turnOnEncryption,
} from 'src/utils/wallet/encryptedStorage'
import {
  changeVaultPassword, encryptionEnabled, unlockVault, VaultLockedError, WalletConversionError,
} from 'src/utils/wallet/walletVault'

export const useEncryptionStore = defineStore('encryption', () => {
  const enabled = ref(false)
  // the password was given since the app started
  const opened = ref(false)
  // wallets that cannot be opened, and those among them that an earlier password opens
  const unreadable = ref<string[]>([])
  const needEarlierPassword = ref<string[]>([])

  // Also on while an encrypted wallet is left after turning off, as that one still needs the password
  async function load() {
    enabled.value = await encryptionEnabled() || await hasEncryptedWallets()
  }

  // Finishes a conversion that was cut short. A wallet that fails does not keep the others closed.
  async function encryptRemaining() {
    unreadable.value = []
    needEarlierPassword.value = []
    try {
      await encryptStoredWallets()
    } catch (error) {
      if (error instanceof WalletConversionError) {
        // one still in plaintext failed to be saved, and opens all the same
        const failed = error.failed.filter(({ readable }) => !readable)
        unreadable.value = failed.map(({ wallet }) => wallet)
        needEarlierPassword.value = failed
          .filter(({ error: cause }) => cause instanceof VaultLockedError)
          .map(({ wallet }) => wallet)
      }
      if (needEarlierPassword.value.length === 0) displayAndLogError(error)
    }
  }

  async function checkPassword(password: string) {
    return await unlockVault(password)
  }

  async function unlock(password: string) {
    if (!await unlockVault(password)) return false
    if (!opened.value) await encryptRemaining()
    opened.value = true
    return true
  }

  async function unlockEarlier(password: string) {
    const before = needEarlierPassword.value.length
    // false for an earlier password, which does load its key
    await unlockVault(password)
    await encryptRemaining()
    return needEarlierPassword.value.length < before
  }

  async function turnOn(password: string) {
    try {
      await turnOnEncryption(password)
    } finally {
      await load()
      opened.value = enabled.value
    }
  }

  async function turnOff() {
    try {
      await turnOffEncryption()
    } finally {
      await load()
    }
  }

  return {
    enabled, opened, unreadable, needEarlierPassword,
    load, checkPassword, unlock, unlockEarlier, turnOn, turnOff, changePassword: changeVaultPassword,
  }
})
