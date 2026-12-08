<script setup lang="ts">
  // A note rather than an error under a recipient field, since sending to yourself is fine
  import { computed } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { useStore } from 'src/stores/store'
  import { isOwnAddress } from 'src/utils/payments/recipientAddress'

  const props = defineProps<{ address: string }>()
  const store = useStore()
  const { t } = useI18n()

  const show = computed(() => isOwnAddress(props.address, store.wallet.networkPrefix, store.ownsAddress));
</script>

<template>
  <div v-if="show" class="ownAddressNote">{{ t('addressConverter.ownAddress') }}</div>
</template>

<style scoped>
.ownAddressNote {
  color: var(--color-primary);
  margin: 4px 0 8px;
}
</style>
