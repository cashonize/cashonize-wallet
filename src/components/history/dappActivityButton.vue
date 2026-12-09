<script setup lang="ts">
  // Opens the log of what this wallet signed for dapps (see utils/dapp/dappActivity.ts), with a
  // count of what arrived since it was last opened. Labelled on the dapp sessions; icon-only in the
  // top nav, where the user can opt in to it.
  import { computed, reactive, ref } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { useStore } from 'src/stores/store'
  import { useSettingsStore } from 'src/stores/settingsStore'
  import { copyToClipboard, formatReadableDate } from 'src/utils/utils'
  import { confirmDialog } from 'src/utils/txHelpers'
  import type { DappActivityEntry } from 'src/utils/dapp/dappActivity'

  const props = withDefaults(defineProps<{ iconOnly?: boolean }>(), { iconOnly: false })

  const store = useStore()
  const settingsStore = useSettingsStore()
  const { t } = useI18n()

  const showDialog = ref(false);
  // icons that would not load show the fallback, like a session's own would
  const failedIcons = reactive(new Set<string>());
  const pageSize = 20;
  const shownCount = ref(pageSize);
  const shownEntries = computed(() => store.dappActivity.slice(0, shownCount.value));

  // A signed-only transaction is the dapp's to broadcast; the wallet history is what shows it did
  function isOnChain(entry: DappActivityEntry) {
    if (entry.outcome === 'sent') return true;
    return entry.outcome === 'signed' && entry.txid !== undefined && store.walletTxids.has(entry.txid);
  }

  function shortTxid(txid: string) {
    return txid.slice(0, 8) + '…' + txid.slice(-8);
  }

  function openLog() {
    shownCount.value = pageSize;
    showDialog.value = true;
    store.markDappActivitySeen();
  }

  // Asked first since the history reads the dapp names on its badges and in its search from the
  // log; not a red confirm, as the transactions themselves stay
  async function clearLog() {
    const confirmed = await confirmDialog(
      t('dappActivity.clearTitle'), t('dappActivity.clearMessage'), t('dappActivity.clear')
    );
    if (confirmed) store.clearActiveDappActivity();
  }
</script>

<template>
  <span>
    <button v-if="props.iconOnly" type="button" class="plain-button activity-trigger" :aria-label="t('dappActivity.title')" aria-haspopup="dialog" @click="openLog">
      <q-icon name="receipt_long" size="20px" />
      <span v-if="store.unseenDappActivityCount" class="notification-count activity-count-corner">{{ store.unseenDappActivityCount }}</span>
    </button>
    <button v-else type="button" class="plain-button activity-trigger activity-link" aria-haspopup="dialog" @click="openLog">
      <q-icon name="receipt_long" size="18px" />
      {{ t('dappActivity.title') }}
      <span v-if="store.unseenDappActivityCount" class="notification-count">{{ store.unseenDappActivityCount }}</span>
    </button>

    <q-dialog v-model="showDialog">
      <q-card style="width: 500px" class="activityDialog">
        <q-card-section class="row items-center q-pb-none">
          <div class="text-h6">{{ t('dappActivity.title') }}</div>
          <q-space />
          <q-btn icon="close" :color="settingsStore.darkMode ? 'white' : 'black'" flat round dense v-close-popup />
        </q-card-section>

        <q-card-section>
          <div v-if="!store.dappActivity.length">{{ t('dappActivity.empty') }}</div>
          <div v-for="entry in shownEntries" :key="`${entry.time}-${entry.txid ?? entry.outcome}`" class="activity-entry">
            <img v-if="entry.dappIcon && !failedIcons.has(entry.dappIcon)" :src="entry.dappIcon" alt="" class="activity-icon" @error="failedIcons.add(entry.dappIcon)">
            <div v-else class="activity-icon activity-icon-fallback"></div>
            <div class="activity-text">
              <div class="activity-row">
                <span class="activity-title">
                  {{ entry.dappName }}<template v-if="entry.userPrompt"> · <span class="activity-prompt">{{ entry.userPrompt }}</span></template>
                </span>
                <span class="activity-time">{{ formatReadableDate(Math.floor(entry.time / 1000)) }}</span>
              </div>
              <div class="activity-row activity-detail">
                <span :class="{ failed: entry.outcome === 'broadcastFailed' }">
                  {{ t(`dappActivity.outcome.${entry.outcome}`) }}<template v-if="entry.outcome === 'signed' && !isOnChain(entry)">, {{ t('dappActivity.notSeenOnChain') }}</template>
                </span>
                <a v-if="entry.txid && isOnChain(entry)" :href="store.explorerTxUrl(entry.txid)" target="_blank" rel="noopener" class="activity-txid">
                  {{ shortTxid(entry.txid) }}
                </a>
                <button v-else-if="entry.txid" type="button" class="plain-button activity-txid" @click="copyToClipboard(entry.txid)">
                  {{ shortTxid(entry.txid) }}
                </button>
              </div>
            </div>
          </div>
          <div class="activity-actions" v-if="store.dappActivity.length">
            <button v-if="store.dappActivity.length > shownCount" type="button" class="plain-button activity-action" @click="shownCount += pageSize">
              {{ t('dappActivity.showMore') }}
            </button>
            <button type="button" class="button clear-button" @click="clearLog">{{ t('dappActivity.clear') }}</button>
          </div>
        </q-card-section>
      </q-card>
    </q-dialog>
  </span>
</template>

<style scoped>
.activity-trigger {
  position: relative;
  cursor: pointer;
  user-select: none;
}
.activity-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--color-grey);
}
.activity-count-corner {
  position: absolute;
  top: -6px;
  right: -12px;
}
body.dark .activityDialog {
  background-color: var(--bg-color);
}
.activity-entry {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 0;
  border-bottom: 1px solid var(--color-lightGrey);
}
/* the height of an entry's two lines; rounded like the session icons */
.activity-icon {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 8px;
  object-fit: cover;
}
.activity-icon-fallback {
  background-color: var(--color-lightGrey);
}
.activity-text {
  flex: 1;
  min-width: 0;
}
.activity-entry:last-of-type {
  border-bottom: none;
}
.activity-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}
.activity-title {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.activity-prompt {
  font-weight: normal;
}
.activity-time,
.activity-detail {
  color: var(--color-grey);
  font-size: smaller;
}
.activity-time,
.activity-txid {
  white-space: nowrap;
}
.failed {
  color: var(--color-error);
}
.activity-actions {
  display: flex;
  align-items: center;
  margin-top: 12px;
}
.activity-action {
  cursor: pointer;
  color: var(--color-primary);
}
/* secondary like the settings' clear buttons, sized down for the dialog */
.clear-button {
  margin-left: auto;
  padding: 0.75rem 1.5rem;
}
</style>
