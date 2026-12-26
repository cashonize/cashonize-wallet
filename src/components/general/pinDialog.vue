<script setup lang="ts">
  // The app lock's PIN, or the password of the encrypted wallets, asked before something sensitive:
  // OK once it was right
  import { useDialogPluginComponent } from 'quasar'
  import { useI18n } from 'vue-i18n'
  import { useAppLockStore } from 'src/stores/appLockStore'
  import { unlockVault } from 'src/utils/wallet/walletVault'
  import PinEntry from './PinEntry.vue'
  import PasswordEntry from './PasswordEntry.vue'
  const appLock = useAppLockStore()
  const { t } = useI18n()

  defineProps<{ askPassword?: boolean }>()
  defineEmits([
    ...useDialogPluginComponent.emits
  ])
  const { dialogRef, onDialogHide, onDialogOK, onDialogCancel } = useDialogPluginComponent()
</script>

<template>
  <q-dialog ref="dialogRef" persistent @hide="onDialogHide">
    <q-card class="pin-dialog">
      <q-card-section class="q-pb-none">
        <div class="text-h6">{{ askPassword ? t('encryption.confirmTitle') : t('appLock.confirmTitle') }}</div>
      </q-card-section>
      <q-card-section class="pin-dialog-body">
        <PasswordEntry
          v-if="askPassword" :check="unlockVault" :submit-label="t('appLock.confirmButton')" :cancel-label="t('appLock.cancel')"
          @verified="onDialogOK" @cancel="onDialogCancel"
        />
        <PinEntry v-else :check="appLock.checkPin" :submit-label="t('appLock.confirmButton')" cancellable @verified="onDialogOK" @cancel="onDialogCancel" />
      </q-card-section>
    </q-card>
  </q-dialog>
</template>

<style scoped>
.pin-dialog {
  width: 320px;
  max-width: 90vw;
}
body.dark .pin-dialog {
  border: 1px solid var(--surface-line);
  background-color: var(--bg-color);
  color: var(--font-color);
}
.pin-dialog-body {
  display: flex;
  justify-content: center;
}
</style>
