<script setup lang="ts">
  import { ref, watch } from 'vue';
  import { useStore } from 'src/stores/store'
  import { useSettingsStore } from 'src/stores/settingsStore'
  import type { DialogInfo } from 'src/interfaces/interfaces'
  import { copyToClipboard } from 'src/utils/utils';
  import { useI18n } from 'vue-i18n'
  const store = useStore()
  const settingsStore = useSettingsStore()
  const { t } = useI18n()
  const emit = defineEmits(['closeDialog']);

  const showDialog = ref(true);

  defineProps<{
    alertInfo: DialogInfo,
  }>()

  watch(showDialog, () => {
    if(!showDialog.value) emit('closeDialog')
  })
</script>

<template>
  <q-dialog v-model="showDialog" >
    <q-card style="width: 500px" class="alertDialog">

      <q-card-section class="row items-center q-pb-none">
        <div class="text-h6">{{ alertInfo.title ?? t('alertDialog.transactionSent') }}</div>
        <q-space />
        <q-btn icon="close" :color="settingsStore.darkMode? 'white':'black'" flat round dense v-close-popup />
      </q-card-section>

      <q-card-section class="q-pt-none">
        {{ alertInfo.message }} <br><br>
        <button type="button" class="plain-button" @click="copyToClipboard(alertInfo.txid)">
          {{ t('alertDialog.txId') }}
          <span style="color: var(--color-grey)">{{ alertInfo.txid.slice(0, 20) + "..." + alertInfo.txid.slice(-10) }}</span>
          <img alt="" class="copyIcon icon" src="images/copyGrey.svg">
        </button>
        <template v-if="!alertInfo.hideExplorerLink">
          <br><br>
          <a :href="store.explorerTxUrl(alertInfo.txid)" target="_blank">{{ t('alertDialog.linkExplorer') }}</a>
          <button type="button" class="plain-button" :aria-label="t('common.actions.copyExplorerLink')" @click="copyToClipboard(store.explorerTxUrl(alertInfo.txid))">
            <img alt="" class="copyIcon icon" :src="settingsStore.darkMode? 'images/copyGrey.svg':'images/copy.svg'">
          </button>
        </template>
      </q-card-section>
      <br>
    </q-card>
  </q-dialog>
</template>

<style scoped>
  body.dark .alertDialog {
    background-color: var(--bg-color);
  }
</style>