<script setup lang="ts">
import { computed, ref, shallowRef, watch, onBeforeUnmount, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import TokenIcon from '../general/TokenIcon.vue'
import { useSettingsStore } from 'src/stores/settingsStore'
import { gatewayUrl } from 'src/utils/utils'
import { loadTokenCatalog, type MarketToken } from 'src/utils/defi/swap/tokenCatalog'
import { useStore } from 'src/stores/store'
import { fetchSwapPools } from 'src/utils/defi/swap/GuanacoPools'
import { BelowOneSatoshi, quoteTrade } from 'src/utils/defi/swap/CauldronExchange'
import { getTradeServiceFee } from 'src/utils/defi/swap/CauldronTransactionBuilder'
import { prepareSwap, signReviewedSwap } from 'src/utils/defi/swap/nativeSwap'
import { formatTokenAmount as format, formatTokenAmountFromBigInt, parseTokenAmountToBigInt as parse } from 'src/utils/utils'
import { toTypedAmount } from 'src/utils/numberFormat'

const props = defineProps<{initialCategory: string}>()
const emit = defineEmits<{close: []}>()
const store = useStore()
const settings = useSettingsStore()
const { t } = useI18n()
const category = ref(props.initialCategory)
const buying = ref(!props.initialCategory)
const amount = ref('')
const tokens = shallowRef<MarketToken[]>([])
const picking = ref(false)
const loading = ref(false)
const catalogWarning = ref('')
const query = ref('')
const limit = ref(50)
const metadata = computed(() => store.bcmrRegistries[category.value])
const selected = computed(() => tokens.value.find(t => t.id === category.value))
function symbolOf(id: string, token?: MarketToken) {
  return store.bcmrRegistries[id]?.token.symbol || token?.symbol || id.slice(0,8)
}
function iconOf(id: string, token?: MarketToken) {
  if (settings.disableTokenIcons) return
  const uri = store.tokenIconUrl(id) || (token?.icon && gatewayUrl(token.icon,settings.ipfsGateway))
  return uri?.startsWith('https://') ? uri : undefined
}
const symbol = computed(() => symbolOf(category.value,selected.value))
const balance = computed(() => (store.spendableUtxos ?? []).reduce((sum,c) =>
  sum + (buying.value ? (!c.token ? c.satoshis : 0n) : c.token?.category === category.value && !c.token.nft ? c.token.amount : 0n),0n))
const decimals = computed(() => buying.value ? 8 : store.getTokenDecimals(category.value))
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  return tokens.value.filter(t => !q || [t.id, symbolOf(t.id,t), store.bcmrRegistries[t.id]?.name || t.name].some(v=>v.toLowerCase().includes(q)))
})
async function load() {
  if (loading.value) return
  loading.value = true
  try {
    const data = await loadTokenCatalog()
    tokens.value = data.tokens
    catalogWarning.value = data.warning
    if (!category.value && data.tokens.length) category.value = data.tokens[0]!.id
  } finally { loading.value = false }
}
onMounted(load)
function pick(id:string) { if (category.value !== id) {category.value=id; amount.value=''} picking.value=false }
watch(query, () => {limit.value=50})
const busy = ref(false)
const error = ref('')
const txid = ref('')
let revision = 0
let expiry: ReturnType<typeof setTimeout> | undefined
const reviewed = shallowRef<{
  plan: ReturnType<typeof prepareSwap>, trade: ReturnType<typeof quoteTrade>, decimals: number, wallet: typeof store.wallet
} | null>(null)
watch([amount, category, buying, () => store.wallet, () => store.network], () => {
  revision++
  reviewed.value = null
  error.value = ''
}, {flush:'sync'})
onBeforeUnmount(() => { revision++; clearTimeout(expiry) })
watch(category, id => { if (/^[0-9a-f]{64}$/.test(id)) store.retryTokenMetadata(id) }, {immediate:true})
async function review() {
  if (busy.value) return
  const current = ++revision
  reviewed.value = null
  busy.value = true
  error.value = ''
  try {
    const id = category.value
    if (!/^[a-f0-9]{64}$/.test(id) || store.network !== 'mainnet') throw new Error('Select a mainnet token category')
    const wallet = store.wallet
    const [pools] = await Promise.all([fetchSwapPools(id), metadata.value ? Promise.resolve() : store.fetchTokenMetadata([{category:id, amount:0n}], false)])
    if (current !== revision) return
    const decimals = store.getTokenDecimals(id)
    if (decimals === undefined) throw new Error('Token decimals unavailable. Try again when metadata has loaded.')
    const quantity = parse(amount.value, buying.value ? 8 : decimals)
    if (quantity > balance.value) throw new Error(t('wallet.errors.insufficientFunds'))
    const trade = quoteTrade({supplyCategory: buying.value ? 'BCH' : id, demandCategory: buying.value ? id : 'BCH', target:'supply', amount: quantity, pools, feePerByte:1n})
    const plan = prepareSwap(trade, store.spendableUtxos ?? [], wallet.getDepositAddress())
    reviewed.value = {plan, trade, decimals, wallet}
    clearTimeout(expiry)
    expiry = setTimeout(() => {
      if (reviewed.value?.plan === plan) { reviewed.value = null; error.value = t('nativeSwap.expired') }
    }, 60_000)
  } catch (e) { if (current === revision) error.value = e instanceof BelowOneSatoshi ? t('nativeSwap.belowSatoshi') : String(e instanceof Error ? e.message : e) }
  finally { busy.value = false }
}
async function confirm() {
  const quote = reviewed.value
  if (!quote || busy.value || quote.wallet !== store.wallet) return
  busy.value = true
  reviewed.value = null
  try {
    const bytes = signReviewedSwap(quote.plan, store.wallet, store.spendableUtxos ?? [])
    txid.value = await quote.wallet.submitTransaction(bytes)
  } catch(e) { error.value = String(e instanceof Error ? e.message : e) }
  finally { busy.value = false }
}
const split = computed(() => {
  if (!reviewed.value) return 0
  const {entries} = reviewed.value.trade
  const sums = [true, false].map(g => entries.filter(e => (e.pool.version === 'guanaco-v1') === g).reduce((s,e) => s + (buying.value ? e.supply : e.demand), 0n))
  const total = sums[0]! + sums[1]!
  return Number((sums[0]! * 10000n + total / 2n) / total) / 100
})
</script>
<template>
  <q-dialog :model-value="true" :persistent="busy" @hide="emit('close')">
    <q-card class="swap-panel">
      <header><h2>{{ picking ? t('nativeSwap.choose') : $t('tokenItem.actions.swap') }}</h2>
        <q-btn flat round dense :icon="picking ? 'arrow_back' : 'close'" :aria-label="picking ? 'Back' : 'Close'" :disable="busy" @click="picking ? picking=false : emit('close')" /></header>
      <template v-if="picking">
        <input v-model="query" autofocus class="search" aria-label="Search tokens" :placeholder="t('nativeSwap.search')" />
        <p v-if="loading">{{ t('nativeSwap.loading') }}</p>
        <div v-if="catalogWarning">{{ catalogWarning }} · {{ t('nativeSwap.unavailable') }} <button @click="load">{{ t('nativeSwap.retry') }}</button></div>
        <div class="markets">
          <button v-for="token in filtered.slice(0,limit)" :key="token.id" class="market" @click="pick(token.id)">
            <TokenIcon :token-id="token.id" :icon-url="iconOf(token.id,token)" />
            <span><strong>{{ store.bcmrRegistries[token.id]?.name || token.name || symbolOf(token.id,token) }}</strong><small>{{ symbolOf(token.id,token) }} · {{ token.id.slice(0,6) }}…{{ token.id.slice(-6) }}</small></span>
            <small>{{ format(token.sats,8) }} BCH</small>
          </button>
          <button v-if="filtered.length>limit" class="more" @click="limit+=50">{{ t('nativeSwap.more') }}</button>
          <p v-if="!loading && !filtered.length">{{ t('nativeSwap.empty') }}</p>
        </div>
      </template>
      <template v-else-if="!txid">
        <div v-for="side in ['pay','receive']" :key="side" class="side">
          <q-btn v-if="side==='receive'" class="reverse" round dense icon="swap_vert" :aria-label="t('nativeSwap.reverse')" :disable="busy" @click="buying=!buying;amount=''" />
          <small>{{ side==='pay' ? t('nativeSwap.pay') : t('nativeSwap.receive') }}</small>
          <div class="line">
            <input v-if="side==='pay'" v-model="amount" class="quantity" inputmode="decimal" placeholder="0" :aria-label="t('nativeSwap.amount')" :disabled="busy" />
            <strong v-else class="quantity">{{ reviewed ? format(reviewed.trade.summary.demand,buying ? reviewed.decimals : 8) : '—' }}</strong>
            <span v-if="(side==='pay')===buying" class="asset"><img src="images/bch-icon.svg" alt="" /> BCH</span>
            <button v-else class="asset" :disabled="busy" :aria-label="t('nativeSwap.choose')" @click="picking=true;query='';limit=50">
              <TokenIcon v-if="category" :key="category" :token-id="category" :icon-url="iconOf(category,selected)" :size="24" />{{ symbol || 'Token' }} <q-icon name="expand_more" /></button>
          </div>
          <small v-if="side==='pay' && decimals!==undefined" class="available">{{ t('nativeSwap.balance') }} {{ format(balance,decimals) }} {{ buying ? 'BCH' : symbol }}
            <button v-if="!buying && balance>0n" :disabled="busy" @click="amount=toTypedAmount(formatTokenAmountFromBigInt(balance,decimals))">{{ t('nativeSwap.max') }}</button></small>
        </div>
        <div v-if="reviewed" class="quote">
          <div class="labels"><span>Guanaco <b>{{ split }}%</b></span><span>Cauldron <b>{{ +(100-split).toFixed(2) }}%</b></span></div>
          <div class="bar"><i :style="{width:split+'%'}"/></div>
          <div class="labels"><span>{{ t('nativeSwap.traded') }}</span>{{ format(reviewed.trade.summary.supply,buying ? 8 : reviewed.decimals) }} {{ buying ? 'BCH' : symbol }}</div>
          <div class="labels"><span>{{ t('nativeSwap.dexFees') }}</span>{{ format(getTradeServiceFee(reviewed.trade.entries),8) }} BCH</div>
          <div class="labels"><span>{{ t('nativeSwap.networkFee') }}</span>{{ format(reviewed.plan.fee,8) }} BCH</div>
        </div>
        <p v-if="error" role="alert">{{ error }}</p>
        <q-btn v-if="reviewed" class="action" unelevated color="primary" :label="t('nativeSwap.sign')" @click="confirm" />
        <q-btn v-else class="action" unelevated color="primary" :label="t('nativeSwap.review')" :disable="!category || !amount" :loading="busy" @click="review" />
      </template>
      <p v-else>{{ t('nativeSwap.broadcast') }} · {{ txid }}</p>
    </q-card>
  </q-dialog>
</template>
<style scoped>
.swap-panel {--edge:color-mix(in srgb,var(--font-color) 16%,transparent);--soft:color-mix(in srgb,var(--font-color) 6%,var(--bg-color));padding:20px;width:min(440px,94vw);border:1px solid var(--edge);border-radius:20px;background:var(--bg-color);color:var(--font-color);overflow-wrap:anywhere}
header,.line,.labels,.market,.asset,.available {display:flex;align-items:center;justify-content:space-between;gap:8px}
header {margin-bottom:16px} h2 {font:inherit;font-size:24px;font-weight:650;margin:0}
.side {position:relative;background:var(--soft);border:1px solid var(--edge);border-radius:15px;padding:16px;margin-bottom:7px}
.side small,.quote span,.market small {opacity:.75}.line {margin:6px 0}.quantity,input.quantity {min-width:0;width:100%;font:inherit;font-weight:600;font-size:28px;padding:0;border:0;background:transparent;color:inherit}
.asset,.reverse,.available button {background:var(--bg-color);border:1px solid var(--edge);color:inherit}
.asset {padding:6px 10px;border-radius:20px;white-space:nowrap;font-weight:600;flex-shrink:0;max-width:58%;overflow:hidden}
.asset img {width:24px;height:24px}.reverse {position:absolute;left:50%;top:-22px;transform:translateX(-50%);z-index:1}
.available {justify-content:flex-start}.available button {padding:2px 8px;border-radius:8px}
.quote {font-size:13px;padding:12px 1px}.labels {margin:4px 0}.bar {height:6px;border-radius:8px;background:#8b78ff;overflow:hidden;margin:6px 0 14px}.bar i {display:block;height:100%;background:#ff29b5}
.action {width:100%;border-radius:12px;margin-top:10px}.search {width:100%;margin-bottom:8px}.markets {max-height:55vh;overflow:auto}.market {text-align:left;width:100%;color:inherit;background:transparent;border:0;border-bottom:1px solid var(--edge);padding:10px 2px}.market span {min-width:0}.market span:nth-child(2) {flex:1}.market small {display:block;font-size:11px}.market:hover {background:var(--soft)}
</style>
