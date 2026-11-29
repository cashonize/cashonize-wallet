<script setup lang="ts">
  // An identity's history, which is the chain itself: what each link did and how the reserve
  // moved. Fetched when opened, since it is the one identity query that grows with the chain.
  import { computed, onMounted, ref } from 'vue'
  import { displayAndLogError } from 'src/utils/errorHandling'
  import { useStore } from 'src/stores/store'
  import { useIdentitiesStore } from 'src/stores/identitiesStore'
  import { useI18n } from 'vue-i18n'
  import { formatTokenAmountWithSymbol } from 'src/utils/utils'
  import { maxTokenSupply } from 'src/utils/tools/tokenCreation'
  import type { IdentityState, DescribedLink } from 'src/utils/tools/authchainIdentity'

  const props = defineProps<{ identity: IdentityState }>()
  const store = useStore()
  const identitiesStore = useIdentitiesStore()
  const { t } = useI18n()

  const loading = ref(false)
  // The chain as fetched at this authhead; nothing to show until it is resolved
  const history = computed(() => {
    const authhead = props.identity.authheadTxid
    return authhead ? identitiesStore.identityHistories[authhead] : undefined
  })
  // How long an identity has stood, once its history says
  const establishedYear = computed(() => {
    const since = history.value?.[0]?.timestamp
    return since ? new Date(since * 1000).getFullYear() : undefined
  })

  onMounted(async () => {
    if (history.value) return
    loading.value = true
    try {
      await identitiesStore.fetchIdentityHistory(props.identity)
    } catch (error) {
      displayAndLogError(error)
    } finally {
      loading.value = false
    }
  })

  // Told by the wallet's own history: the links made here, and the ones made elsewhere with the
  // same keys, which is the half an explorer cannot show
  function madeByThisWallet(hash: string) {
    return store.walletTxids.has(hash)
  }
  // What the pill says. A plain operation is named by what the reserve did, which is the only
  // thing such a link changes that the chain can show.
  function pillKindOf(link: DescribedLink) {
    // the authbase is "pre-genesis" only when a genesis follows: a non-token identity has none
    if (link.kind === 'authbase' && history.value?.[1]?.kind !== 'genesis') return 'authbaseNoGenesis'
    if (link.kind !== 'operation') return link.kind
    if (link.reserveDelta < 0n) return 'issued'
    if (link.reserveDelta > 0n) return 'reserved'
    return 'operation'
  }
  function reserveDeltaText(link: DescribedLink) {
    const size = link.reserveDelta < 0n ? -link.reserveDelta : link.reserveDelta
    // the largest amount a category can hold is the AuthGuard mark for a supply with no ceiling,
    // said in the card's words rather than as nineteen digits
    let amount = formatTokenAmountWithSymbol(size, store.bcmrRegistries?.[props.identity.category])
    if (size === maxTokenSupply) amount = t('identities.history.openEndedSupply')
    if (link.reserveDelta > 0n) return t('identities.history.reserveUp', { amount })
    return t('identities.history.reserveDown', { amount })
  }
  function linkDate(timestamp?: number) {
    if (!timestamp) return undefined
    return new Date(timestamp * 1000).toLocaleDateString()
  }
</script>

<template>
  <div class="section">
    <div>
      {{ t('identities.history.title') }}
      <span v-if="establishedYear" class="description">
        · {{ t('identities.established.since', { year: establishedYear }) }}
      </span>
    </div>
    <div v-if="loading" class="description">{{ t('identities.history.loading') }}</div>
    <div v-for="link in history ?? []" :key="link.hash" class="chain-link">
      <span class="description chain-date">{{ linkDate(link.timestamp) }}</span>
      <span class="chain-kinds">
        <!-- a burn that did nothing else is told by its marker alone -->
        <span v-if="!(link.burned && pillKindOf(link) === 'operation')" class="chain-kind" :class="pillKindOf(link)">
          {{ t('identities.history.kind.' + pillKindOf(link)) }}
        </span>
        <span v-if="link.burned" class="chain-kind burned">{{ t('identities.history.kind.burned') }}</span>
      </span>
      <span class="chain-detail">
        <span v-if="link.kind === 'mint'">{{ t('identities.history.minted', link.minted ?? 0) }}</span>
        <span v-if="link.reserveDelta">{{ reserveDeltaText(link) }}</span>
        <span v-if="link.publication && link.kind !== 'publication'">{{ t('identities.history.publishedToo') }}</span>
        <span v-if="madeByThisWallet(link.hash)" class="identity-badge">{{ t('identities.history.madeHere') }}</span>
      </span>
      <a :href="store.explorerTxUrl(link.hash)" target="_blank" class="chain-explorer-link">
        {{ t('identities.history.viewTransaction') }}
      </a>
    </div>
  </div>
</template>

<style scoped>
/* date, pill, detail, link: a chronology reads from the date, the pills line up as labels,
   the detail wraps within its column, and the link keeps its place at the end of every row */
.chain-link {
  display: grid;
  grid-template-columns: max-content max-content 1fr max-content;
  gap: 4px 12px;
  align-items: center;
  margin-top: 6px;
}
.chain-kinds {
  display: flex;
  gap: 6px;
  justify-self: start;
}
.chain-detail {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
}
.chain-date {
  white-space: nowrap;
}
.chain-explorer-link {
  white-space: nowrap;
  text-decoration: none;
}
/* narrow: the date and the pill on one line, the detail and the link on the next */
@media (max-width: 500px) {
  .chain-link {
    grid-template-columns: max-content 1fr;
  }
  .chain-detail {
    grid-column: 1 / -1;
  }
  .chain-explorer-link {
    grid-column: 1 / -1;
  }
}
</style>
