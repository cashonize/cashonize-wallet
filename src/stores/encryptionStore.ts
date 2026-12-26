// The password that encrypts the stored wallets. It is asked when the app starts; after that the
// app lock takes over (appLockStore), with the password in place of a PIN that is not set.
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { displayAndLogError } from 'src/utils/errorHandling'
import 'src/utils/wallet/libraryStorage'
import {
  encryptStoredWallets, hasEncryptedWallets, turnOffEncryption, turnOnEncryption, unreadableWallets,
} from 'src/utils/wallet/encryptedStorage'
import {
  changeVaultPassword, encryptionEnabled, unlockVault, VaultLockedError, WalletConversionError,
  walletNames, type FailedWallet,
} from 'src/utils/wallet/walletVault'
import { walletDbName, type AppNetwork } from 'src/utils/wallet/networks'
import { i18n } from 'src/boot/i18n'
const { t } = i18n.global

export const useEncryptionStore = defineStore('encryption', () => {
  const enabled = ref(false)
  // the password was given since the app started
  const opened = ref(false)
  // the wallets the password does not open, and those among them that an earlier one does
  const unreadable = ref<FailedWallet[]>([])
  // not lost, so never with the advice to delete them
  function earlierPasswordMessage(wallets: string[]) {
    return t('encryption.errors.earlierPassword', { wallets: wallets.join(', ') })
  }
  const needEarlierPassword = computed(() => walletNames(
    unreadable.value.filter(({ error }) => error instanceof VaultLockedError)
  ))
  function canOpen(walletName: string, network: AppNetwork) {
    return !unreadable.value.some(({ wallet, dbName }) => wallet === walletName && dbName === walletDbName(network))
  }

  // Also on while an encrypted wallet is left after turning off, as that one still needs the password
  async function load() {
    enabled.value = await encryptionEnabled() || await hasEncryptedWallets()
  }

  // Finishes a conversion that was cut short, then looks which wallets open: one that does not must
  // not keep the others closed
  let conversionError: unknown
  async function encryptRemaining() {
    conversionError = undefined
    try {
      await encryptStoredWallets()
    } catch (error) {
      conversionError = error
    }
    unreadable.value = await unreadableWallets()
  }

  // For once the lock screen is gone, as it lies over the notifications
  function reportProblems() {
    const earlier = needEarlierPassword.value
    if (earlier.length > 0) displayAndLogError(new Error(earlierPasswordMessage(earlier)))
    const damaged = walletNames(unreadable.value).filter(name => !earlier.includes(name))
    if (damaged.length > 0) {
      displayAndLogError(new Error(t('encryption.errors.unreadable', { wallets: damaged.join(', ') })))
    }
    // the rest of what was not converted opens, but is still stored in plaintext
    if (conversionError instanceof WalletConversionError) {
      const inPlaintext = conversionError.failed.filter(({ wallet, dbName }) => (
        !unreadable.value.some(other => other.wallet === wallet && other.dbName === dbName)
      ))
      if (inPlaintext.length > 0) displayAndLogError(new WalletConversionError(inPlaintext))
    } else if (conversionError) {
      displayAndLogError(conversionError)
    }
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
    await load()
    if (enabled.value) throw new Error(t('encryption.errors.alreadyOn'))
    try {
      await turnOnEncryption(password)
      enabled.value = true
      opened.value = true
    } catch (error) {
      await load()
      opened.value = enabled.value && await unlockVault(password)
      // another tab was first, with a password of its own
      if (enabled.value && !opened.value) throw new Error(t('encryption.errors.alreadyOn'), { cause: error })
      throw error
    }
  }

  async function turnOff() {
    try {
      await turnOffEncryption()
    } catch (error) {
      if (!(error instanceof WalletConversionError)) throw error
      const locked = error.failed.filter(({ error: cause }) => cause instanceof VaultLockedError)
      const message = locked.length > 0
        ? earlierPasswordMessage(walletNames(locked))
        : t('encryption.errors.stillOn', { wallets: walletNames(error.failed).join(', ') })
      throw new Error(message, { cause: error })
    } finally {
      await load()
    }
  }

  return {
    enabled, opened, unreadable, needEarlierPassword,
    canOpen, reportProblems, load, unlock, unlockEarlier, turnOn, turnOff, changePassword: changeVaultPassword,
  }
})
