<script setup lang="ts">
  // The status column every UTXO list shares: what is holding a coin back, or the marker and the
  // trigger for the actions on a coin nothing is. One copy so the two lists cannot drift apart.
  // The actions menu itself stays with the row, which is what opens it, and the actions belong to
  // the page, so this only says which ones it offers.
  import { computed } from 'vue'
  import type { Utxo } from '@cashonize/bch-wallet-lib'
  import InfoPopup from 'src/components/general/InfoPopup.vue'
  import { isFeatureReservation, outpointOf } from 'src/utils/wallet/reservedUtxos'
  import { useStore } from 'src/stores/store'
  import { useI18n } from 'vue-i18n'

  const store = useStore()
  const { t } = useI18n()

  // The token lists put their coins on two lines and carry their own menu, so there the state
  // shows only when there is one: a coin nothing holds back says nothing at all.
  const props = defineProps<{ utxo: Utxo, compact?: boolean }>()

  const reason = computed(() => store.reservedUtxos[outpointOf(props.utxo)])
  const heldByFeature = computed(() => isFeatureReservation(reason.value))
  const frozen = computed(() => reason.value === 'manual')

  // a coin on a frozen address is frozen too, but released with its address rather than here
  const frozenWithAddress = computed(() => reason.value === 'address')

  const releaseText = computed(() => {
    if (reason.value === 'auth') return t('utxoManagement.markers.reservedAuthRelease')
    if (frozenWithAddress.value) return t('utxoManagement.markers.frozenAddressRelease')
    return t('utxoManagement.markers.reservedRelease')
  })
  // what holds the coin, said on the row itself; how to release it is the popup on the labels
  const reasonLabel = computed(() => {
    if (reason.value === 'auth') return t('utxoManagement.markers.reasonAuth')
    if (frozenWithAddress.value) return t('utxoManagement.markers.reasonAddress')
    return t('utxoManagement.markers.reasonPledge')
  })
  const stateLabel = computed(() => {
    if (frozen.value) return t('utxoManagement.markers.frozenShort')
    return t('utxoManagement.markers.availableShort')
  })
</script>

<template>
  <component :is="compact ? 'span' : 'div'" :class="compact ? 'held-state-compact' : 'cell held-cell'">
    <span v-if="!compact" class="cell-label">{{ t('utxoManagement.tableHeaders.status') }}</span>
    <InfoPopup v-if="heldByFeature">
      <template #trigger>
        <span class="held-states">
          <span class="held-state held-pill">
            <q-icon :name="frozenWithAddress ? 'ac_unit' : 'lock'" size="15px" class="held-marker" />
            <span class="held-label">{{ frozenWithAddress ? t('utxoManagement.markers.frozenShort') : t('utxoManagement.markers.reservedShort') }}</span>
          </span>
          <span class="held-reason">{{ reasonLabel }}</span>
        </span>
      </template>
      <div style="max-width: 300px;">{{ releaseText }}</div>
    </InfoPopup>
    <template v-else-if="!compact || frozen">
      <span class="held-state" :class="{ 'held-pill': frozen }">
        <q-icon v-if="frozen" name="ac_unit" size="17px" class="held-marker frozen" :title="t('utxoManagement.markers.frozen')" />
        <span class="held-label">{{ stateLabel }}</span>
      </span>
      <!-- a button so the keyboard reaches the actions too: its click goes on to the row, which opens them -->
      <button v-if="!compact" type="button" class="plain-button held-action actions-trigger" aria-haspopup="menu" :aria-label="t('utxoManagement.moreActions')">
        <span class="cell-label">{{ t('utxoManagement.tableHeaders.action') }}</span>
        <q-icon name="more_vert" size="18px" />
      </button>
    </template>
  </component>
</template>
