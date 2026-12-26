<script setup lang="ts">
  // Turning the encryption of the stored wallets on and off and changing its password
  import BackRow from 'src/components/general/BackRow.vue'
  import MenuRow from 'src/components/general/MenuRow.vue'
  import InfoPopup from 'src/components/general/InfoPopup.vue'
  import PasswordField from 'src/components/general/PasswordField.vue'
  import { computed, nextTick, onDeactivated, ref, watch } from 'vue'
  import { Notify } from 'quasar'
  import { useI18n } from 'vue-i18n'
  import { useStore } from 'src/stores/store'
  import { menuSectionViewBase } from 'src/stores/constants'
  import { useAppLockStore } from 'src/stores/appLockStore'
  import { useEncryptionStore } from 'src/stores/encryptionStore'
  import { useSettingsStore } from 'src/stores/settingsStore'
  import { isStrongPassword, passwordMinLength } from 'src/utils/wallet/walletVault'
  import { displayAndLogError } from 'src/utils/errorHandling'
  const store = useStore()
  const appLock = useAppLockStore()
  const encryption = useEncryptionStore()
  const settingsStore = useSettingsStore()
  const { t } = useI18n()

  const notBackedUp = computed(() => store.availableWallets
    .map(wallet => wallet.name)
    .filter(name => settingsStore.getBackupStatus(name) === 'none'))
  function openBackup() {
    // the backup page is section 1 of the menu page
    store.changeView(menuSectionViewBase + 1)
  }

  const currentPassword = ref('')
  const newPassword = ref('')
  const repeatPassword = ref('')
  const acceptedLoss = ref(false)
  const changing = ref(false)
  const busy = ref(false)

  const passwordError = computed(() => {
    if (newPassword.value && !isStrongPassword(newPassword.value)) return t('encryption.passwordRule', { min: passwordMinLength })
    if (repeatPassword.value && repeatPassword.value !== newPassword.value) return t('encryption.passwordMismatch')
    return undefined
  })
  const canSave = computed(() => {
    if (busy.value || !isStrongPassword(newPassword.value) || repeatPassword.value !== newPassword.value) return false
    if (changing.value) return currentPassword.value !== ''
    return notBackedUp.value.length === 0 || acceptedLoss.value
  })

  function resetForm() {
    currentPassword.value = ''
    newPassword.value = ''
    repeatPassword.value = ''
    acceptedLoss.value = false
    changing.value = false
  }
  // the page is kept alive: no typed password stays behind when it is left or the app locks
  onDeactivated(resetForm)
  watch([() => appLock.locked, () => encryption.enabled], resetForm)

  // One at a time, as each rewrites the stored wallets or their key
  async function run(action: () => Promise<string | undefined>) {
    if (busy.value) return
    busy.value = true
    try {
      const done = await action()
      if (!done) return
      resetForm()
      Notify.create({ type: 'positive', message: done })
    } catch (error) {
      displayAndLogError(error)
    } finally {
      busy.value = false
    }
  }

  const turnOn = () => run(async () => {
    // it adds a password only its maker knows, so not for whoever holds the unlocked device
    if (!await appLock.confirmPin(false)) return undefined
    await encryption.turnOn(newPassword.value)
    return t('encryption.turnedOn')
  })
  const changePassword = () => run(async () => {
    if (await encryption.changePassword(currentPassword.value, newPassword.value)) return t('encryption.passwordChanged')
    throw new Error(t('encryption.wrongPassword'))
  })
  const turnOff = () => run(async () => {
    if (!await appLock.confirmPassword()) return undefined
    await encryption.turnOff()
    return t('encryption.turnedOff')
  })
  const currentField = ref<{ focus: () => void }>()
  async function startChange() {
    changing.value = true
    await nextTick()
    currentField.value?.focus()
  }
  function save() {
    if (!canSave.value) return
    void (changing.value ? changePassword() : turnOn())
  }
</script>

<template>
  <fieldset class="item" style="padding-bottom: 20px;">
    <legend>{{ t('encryption.title') }}</legend>
    <BackRow @click="store.goBack()" />

    <div class="encryption">
      <div class="encryption-head">
        <div class="encryption-state">{{ encryption.enabled ? t('encryption.isOn') : t('encryption.description') }}</div>
        <InfoPopup><div style="max-width: 300px;">{{ t('encryption.limits') }}</div></InfoPopup>
      </div>
      <p>{{ t('encryption.whenAsked') }}</p>

      <div v-if="encryption.enabled && !changing" class="encryption-box encryption-rows">
        <MenuRow icon="edit" :label="t('encryption.changePassword')" @click="startChange()" />
        <MenuRow icon="lock_open" :label="t('encryption.turnOff')" @click="turnOff()" />
      </div>

      <template v-else>
        <template v-if="!changing && notBackedUp.length">
          <div class="warning-box encryption-warning">
            <q-icon name="warning" size="20px" class="warning-box-icon" />
            <div>{{ t('encryption.notBackedUp', { wallets: notBackedUp.join(', ') }) }}</div>
          </div>
          <div v-if="notBackedUp.includes(store.activeWalletName)" class="encryption-box encryption-rows" style="margin-bottom: 16px;">
            <MenuRow icon="key" :label="t('appLock.backUpNow')" @click="openBackup()" />
          </div>
        </template>

        <form class="encryption-box encryption-form" @submit.prevent="save">
          <PasswordField v-if="changing" ref="currentField" v-model="currentPassword" :label="t('encryption.currentPassword')" autocomplete="current-password" />
          <PasswordField v-model="newPassword" :label="changing ? t('encryption.newPassword') : t('encryption.choosePassword')" autocomplete="new-password" />
          <PasswordField v-model="repeatPassword" :label="t('encryption.repeatPassword')" autocomplete="new-password" />
          <div class="encryption-hint" :class="{ error: passwordError }">{{ passwordError ?? t('encryption.passwordRule', { min: passwordMinLength }) }}</div>
          <label v-if="!changing && notBackedUp.length" class="encryption-accept">
            <input v-model="acceptedLoss" type="checkbox"> {{ t('encryption.acceptLoss') }}
          </label>
          <div class="encryption-buttons">
            <input type="submit" class="primaryButton" :value="changing ? t('encryption.changePassword') : t('encryption.turnOn')" :disabled="!canSave">
            <input v-if="changing" type="button" class="button" :value="t('appLock.cancel')" @click="resetForm()">
          </div>
        </form>
      </template>

      <div class="encryption-notes">
        <p>{{ t('encryption.cannotReset') }}</p>
        <p>{{ t('encryption.olderCopies') }}</p>
      </div>
    </div>
  </fieldset>
</template>

<style scoped>
.encryption {
  max-width: 560px;
}
.encryption-head {
  display: flex;
  align-items: center;
  gap: 14px;
  margin: 4px 0 10px;
}
.encryption-state {
  flex: 1;
  font-size: 1.15em;
  font-weight: 600;
}
.encryption-box {
  border: 1px solid var(--surface-line);
  border-radius: 8px;
}
.encryption-rows {
  overflow: hidden;
}
.encryption-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
}
/* in the text colour rather than orange on an orange tint */
.encryption-warning {
  margin-bottom: 8px;
  color: var(--font-color);
}
.encryption-warning .q-icon {
  color: orange;
}
.encryption-hint {
  color: grey;
  font-size: smaller;
}
.encryption-hint.error {
  color: red;
}
.encryption-accept {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.encryption-accept input {
  flex: none;
  margin-top: 5px;
}
.encryption-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.encryption-buttons input {
  margin: 0;
}
.encryption-notes {
  margin-top: 16px;
  color: grey;
  font-size: smaller;
}
</style>
