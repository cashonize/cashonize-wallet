<script setup lang="ts">
  // The password of the encrypted wallets asked before something sensitive: OK once it was right
  import { useDialogPluginComponent } from 'quasar'
  import { useI18n } from 'vue-i18n'
  import { useEncryptionStore } from 'src/stores/encryptionStore'
  import PasswordEntry from './PasswordEntry.vue'
  const encryption = useEncryptionStore()
  const { t } = useI18n()

  defineEmits([
    ...useDialogPluginComponent.emits
  ])
  const { dialogRef, onDialogHide, onDialogOK, onDialogCancel } = useDialogPluginComponent()
</script>

<template>
  <q-dialog ref="dialogRef" persistent @hide="onDialogHide">
    <q-card class="password-dialog">
      <q-card-section class="q-pb-none">
        <div class="text-h6">{{ t('encryption.confirmTitle') }}</div>
      </q-card-section>
      <q-card-section class="password-dialog-body">
        <PasswordEntry
          :check="encryption.checkPassword" :submit-label="t('appLock.confirmButton')" :cancel-label="t('appLock.cancel')"
          @verified="onDialogOK" @cancel="onDialogCancel"
        />
      </q-card-section>
    </q-card>
  </q-dialog>
</template>

<style scoped>
.password-dialog {
  width: 340px;
  max-width: 90vw;
}
body.dark .password-dialog {
  border: 1px solid var(--surface-line);
  background-color: var(--bg-color);
  color: var(--font-color);
}
.password-dialog-body {
  display: flex;
  justify-content: center;
}
</style>
