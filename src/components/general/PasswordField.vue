<script setup lang="ts">
  // A labelled password input with a button that shows what was typed
  import { ref, useId } from 'vue'
  import { useI18n } from 'vue-i18n'
  const { t } = useI18n()

  defineProps<{ label: string, autocomplete: 'current-password' | 'new-password' }>()
  const password = defineModel<string>({ required: true })
  const shown = ref(false)
  const input = ref<HTMLInputElement>()
  const id = useId()
  defineExpose({ focus: () => input.value?.focus() })
</script>

<template>
  <div>
    <label :for="id" class="field-label">{{ label }}</label>
    <div class="field">
      <input
        :id="id" ref="input" v-model="password" class="field-input" :type="shown ? 'text' : 'password'"
        :autocomplete="autocomplete" autocapitalize="off" spellcheck="false"
      >
      <button
        type="button" class="plain-button field-toggle" :aria-pressed="shown" :aria-label="t('encryption.showPassword')"
        @click="shown = !shown"
      >
        <q-icon :name="shown ? 'sym_o_visibility_off' : 'sym_o_visibility'" size="20px" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.field-label {
  display: block;
  font-size: smaller;
}
.field {
  position: relative;
}
.field-input {
  width: 100%;
  margin: 0;
  padding-right: 44px;
}
.field-toggle {
  position: absolute;
  top: 0;
  right: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 100%;
}
</style>
