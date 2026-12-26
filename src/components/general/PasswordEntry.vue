<script setup lang="ts">
  // The field for the password of the encrypted wallets, the counterpart of PinEntry
  import { onMounted, ref, watch } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { caughtErrorToString } from 'src/utils/errorHandling'
  import PasswordField from './PasswordField.vue'
  const { t } = useI18n()

  const props = defineProps<{
    check: (password: string) => Promise<boolean>,
    submitLabel: string,
    cancelLabel?: string,
  }>()
  const emit = defineEmits<{ verified: [], cancel: [] }>()

  const password = ref('')
  // shown here, as the lock screen lies over the notifications
  const problem = ref<string>()
  const checking = ref(false)
  const field = ref<{ focus: () => void }>()
  watch(password, () => { problem.value = undefined })
  onMounted(() => field.value?.focus())
  defineExpose({ focus: () => field.value?.focus() })

  async function submit() {
    if (checking.value || !password.value) return
    checking.value = true
    try {
      const matches = await props.check(password.value)
      if (matches) {
        password.value = ''
        emit('verified')
      } else {
        // the typed password stays, to correct a typo in it
        problem.value = t('encryption.wrongPassword')
        field.value?.focus()
      }
    } catch (error) {
      console.error(error)
      problem.value = caughtErrorToString(error)
    } finally {
      checking.value = false
    }
  }
</script>

<template>
  <form class="password-entry" @submit.prevent="submit">
    <PasswordField ref="field" v-model="password" :label="t('encryption.password')" autocomplete="current-password" />
    <div v-if="problem" class="password-message" role="alert">{{ problem }}</div>
    <div class="password-buttons">
      <input v-if="cancelLabel" type="button" :value="cancelLabel" @click="emit('cancel')">
      <input type="submit" class="primaryButton" :value="submitLabel" :disabled="checking || !password">
    </div>
  </form>
</template>

<style scoped>
.password-entry {
  width: 100%;
  max-width: 300px;
}
.password-message {
  margin-top: 8px;
  color: red;
  font-size: smaller;
  text-align: center;
}
.password-buttons {
  display: flex;
  justify-content: center;
  gap: 10px;
  margin-top: 14px;
}
.password-buttons input {
  flex: 1;
  margin: 0;
}
</style>
