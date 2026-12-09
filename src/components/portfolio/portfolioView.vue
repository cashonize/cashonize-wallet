<script setup lang="ts">
  import { ref, computed, watch, onActivated, onDeactivated } from 'vue'
  import type { Utxo } from '@cashonize/bch-wallet-lib'
  import { useStore } from 'src/stores/store'
  import { usePortfolioStore } from 'src/stores/portfolioStore'
  import { useSettingsStore } from 'src/stores/settingsStore'
  import { useI18n } from 'vue-i18n'
  import { convert } from '@cashonize/bch-wallet-lib'
  import { CurrencyShortNames } from 'src/interfaces/interfaces'
  import { calculateTokenFiatValue } from 'src/utils/defi/cauldronApi'
  import { formatFixed } from 'src/utils/numberFormat'
  import { ringChartSize, ringPercent, ringSegmentPath } from 'src/utils/ringChart'
  import { formatFiatAmount, formatNumber, formatReadableDate, formatTimeUntil, formatTokenAmount, gatewayUrl, satsToBch } from 'src/utils/utils'
  import { EMERALD_DAO_CATEGORY, parseEmeraldKeycard } from 'src/utils/defi/emeraldDao'
  import { BADGERCOIN_CATEGORY } from 'src/utils/defi/badgersStake'
  import type { TapswapListing } from 'src/utils/defi/tapswapListings'
  import { LOCKTIME_TIMESTAMP_THRESHOLD } from 'src/utils/defi/hodlContracts'
  import { extractDominantIconColor, colorDistance, clampColorLightness } from 'src/utils/icons/iconColorUtils'
  import { sharedRun } from 'src/utils/concurrency'
  import TokenIcon from '../general/TokenIcon.vue'
  import InfoPopup from '../general/InfoPopup.vue'
  import BackRow from '../general/BackRow.vue'
  import loanKeyItem from './loanKeyItem.vue'
  import stakingReceiptItem from './stakingReceiptItem.vue'
  import cauldronPoolItem from './cauldronPoolItem.vue'
  import emeraldKeycardItem from './emeraldKeycardItem.vue'
  import badgerLocksItem from './badgerLocksItem.vue'
  import hodlLockItem from './hodlLockItem.vue'
  const store = useStore()
  const portfolioStore = usePortfolioStore()
  const settingsStore = useSettingsStore()
  const { t, locale } = useI18n()

  // number of individually colored chart segments, all further assets group into 'Other'
  const MAX_SEGMENTS = 4
  // Width of the gap between chart segments, in pixels. Three is the least that leaves a pixel of
  // pure background in a slanted gap on a standard-density screen.
  const SEGMENT_GAP = 3
  // smallest arc a segment is drawn at, in percent of the circle: a thinner one is a hairline
  // against its neighbour and reads as a blurred edge, not as a holding
  const MIN_SEGMENT_LENGTH = 1

  // Chart colors: BCH always keeps the brand green; token segments prefer their
  // icon's dominant color and fall back to the fixed palette when the icon has no
  // dominant hue or it sits too close to an already-assigned color. The fixed
  // palettes are validated for contrast and colorblind separation on their surface.
  // Icon colors are only clamped away from the surface lightness (not too light on
  // the light surface, not too dark on the dark one) so they keep resembling the icon.
  const CHART_COLORS = {
    light: { bch: '#0ac18f', fallbacks: ['#2563eb', '#f59e0b', '#8b5cf6'], other: '#747681', minL: 0.3, maxL: 0.8 },
    dark: { bch: '#0a9e75', fallbacks: ['#2563eb', '#c17d08', '#8b5cf6'], other: '#8a8d96', minL: 0.55, maxL: 0.95 }
  }
  // minimum perceptual distance between chart colors (OKLab distance x100)
  const MIN_COLOR_DISTANCE = 15

  // shared color for all ParyonUSD loan segments, loans don't get individual colors
  const LOAN_COLOR = '#a231c1'

  // ParyonUSD staking receipt category and shared segment color
  const PARYON_STAKING_CATEGORY = '7708645a7f30e97003573d9322202960a560a87527bef3666a30044a0dfdfa81'
  const STAKING_COLOR = '#378df5'

  // shared color for all Cauldron liquidity pool segments
  const POOL_COLOR = '#d6336c'

  // Shared color for all Emerald DAO keycard segments. Every green light enough for the dark
  // surface and dark enough for the light one sits too close to the BCH green, so the keycard
  // green is picked per theme: a deep green on the light surface, and on the dark surface the
  // green of the keycard icon itself, which the deeper BCH green there leaves room for.
  const KEYCARD_COLORS = { light: '#006c00', dark: '#15de5a' }

  // shared color for the Badgers.cash locked BCH segment
  const BADGERS_COLOR = '#f08c00'
  // shared color for the hodl contract locked BCH segments
  const HODL_COLOR = '#20c5f8'
  // blocks BCH aims for per day, for turning a wait in blocks into a rough number of days
  const BLOCKS_PER_DAY = 144
  const keycardColor = computed(() => settingsStore.darkMode ? KEYCARD_COLORS.dark : KEYCARD_COLORS.light)

  // holdings below this share of the total collapse into the 'small balances' section
  const SMALL_SHARE_THRESHOLD = 0.001

  const displayUnit = ref<'currency' | 'bch'>('currency')
  const showSmallBalances = ref(false)
  const showUnpriced = ref(false)
  const showTapswapListings = ref(false)
  // Everything the wallet holds counts, except supply that was never issued: an identity's
  // reserve priced at the pool is a fiction, and selling it would empty the pool. A frozen or
  // pledged coin is an ordinary holding the user chose to protect, and counts.
  const includeReserves = ref(false)
  // an unpriced reserve never reaches the total, so the toggle only shows when one has a price
  const hasPricedReserves = computed(() => (store.tokenList ?? []).some(token => {
    if (!('amount' in token) || !token.inReserve) return false
    const poolInfo = store.cauldronPrices?.[token.category]
    return poolInfo !== undefined && calculateTokenFiatValue(token.inReserve, poolInfo, 1) !== null
  }))
  // a first lookup or a retry after a failure, not a silent refresh of rows already shown; each
  // part shows as loading in its own place until it lands
  const announcedAssetsLoading = ref(false)
  const checkingHodlContracts = computed(() => announcedAssetsLoading.value && portfolioStore.hodlContracts === null)
  const checkingTapswapListings = computed(() => announcedAssetsLoading.value && portfolioStore.tapswapListings === null)
  // chipnet balances are shown in the mainnet BCH price here just like on the wallet
  // page, marked with the same 't' prefix on the unit and currency names
  const bchUnitName = computed(() => store.network === 'mainnet' ? 'BCH' : 'tBCH')
  const currencyName = computed(() => {
    return (store.network === 'mainnet' ? '' : 't') + CurrencyShortNames[settingsStore.currency]
  })
  // fall back to BCH display while no exchange rate is available
  const effectiveUnit = computed(() => store.exchangeRate === undefined ? 'bch' : displayUnit.value)

  // Load the wallet's DeFi positions and prices; 'force' bypasses the fiat-value display
  // setting since the user explicitly opened the portfolio (the price fetches are cached
  // for 5 minutes). A load asked for while one runs is run again after it, never alongside.
  const portfolioLoad = sharedRun(loadPortfolioData)
  async function loadPortfolioData() {
    // unawaited: waiting on the transaction index should not hold up the view's loading gate.
    // The spinners only accompany the first lookup and retries after a failure;
    // re-entries with data on screen refresh silently behind the rows already shown.
    if (portfolioStore.tapswapListings === null || portfolioStore.hodlContracts === null || portfolioStore.announcedAssetsError) {
      announcedAssetsLoading.value = true
    }
    void portfolioStore.fetchWalletAnnouncedAssets().finally(() => {
      announcedAssetsLoading.value = false
    })
    // independent lookups, so the slowest sets the time rather than their sum
    await Promise.all([
      portfolioStore.fetchWalletCauldronPools(),
      portfolioStore.fetchWalletBadgerLocks(),
      store.fetchCauldronPricesForTokens(true),
    ])
    // a pool can hold a token the wallet does not, which needs a price of its own; the held
    // tokens' prices come from cache on this second pass
    const prices = store.cauldronPrices ?? {}
    if (portfolioStore.cauldronPools?.some(pool => !(pool.tokenId in prices))) {
      await store.fetchCauldronPricesForTokens(true)
    }
  }
  // The view is kept alive: onActivated covers entering it, so watching the token list while
  // another view is shown only scans for pools nobody looks at, which re-entry redoes anyway.
  // Pool contents change without the token list moving, so the watch never kept those fresh.
  const isActive = ref(false)
  onActivated(() => {
    isActive.value = true
    void portfolioLoad.run({ again: true })
  })
  onDeactivated(() => { isActive.value = false })
  // the token list is replaced only when its tokens changed; with the balance it moves when this
  // wallet creates or withdraws a pool (tokens) or a Badgers lock (BCH only)
  watch([() => store.tokenList, () => store.balance], () => {
    if (isActive.value) void portfolioLoad.run({ again: true })
  })

  interface PricedAsset {
    category?: string  // undefined for the BCH entry
    name: string
    symbol: string | undefined
    amountDisplay: string
    bchValue: number
  }
  interface UnpricedAsset {
    category: string
    name: string
    symbol: string | undefined
    amountDisplay: string
  }

  // undefined while the wallet balance or the token list has not loaded yet. Valued the way the
  // BCH balance is: everything held, a coin held back from spending included
  const assets = computed(() => {
    if (store.balance === undefined || store.allTokenList === null) return undefined

    const bchBalance = Number(store.balance) / 100_000_000
    const bchEntry: PricedAsset = {
      name: 'Bitcoin Cash',
      symbol: bchUnitName.value,
      amountDisplay: formatNumber(bchBalance, 8),
      bchValue: bchBalance
    }

    const pricedTokens: PricedAsset[] = []
    const unpriced: UnpricedAsset[] = []
    for (const token of store.tokenList ?? []) {
      if (!('amount' in token)) continue
      const holding = token.amount + (token.heldBack ?? 0n)
      const amount = includeReserves.value ? holding : holding - (token.inReserve ?? 0n)
      if (!amount) continue
      const metadata = store.bcmrRegistries?.[token.category]
      const name = metadata?.name ?? token.category.slice(0, 8) + '...'
      const symbol = metadata?.token?.symbol
      const amountDisplay = formatTokenAmount(amount, metadata?.token?.decimals)

      const poolInfo = store.cauldronPrices?.[token.category]
      const bchValue = poolInfo ? calculateTokenFiatValue(amount, poolInfo, 1) : null
      if (bchValue !== null) {
        pricedTokens.push({ category: token.category, name, symbol, amountDisplay, bchValue })
      } else {
        unpriced.push({ category: token.category, name, symbol, amountDisplay })
      }
    }
    pricedTokens.sort((a, b) => b.bchValue - a.bchValue)

    // BCH is pinned first so it always gets the primary green segment color
    return { priced: [bchEntry, ...pricedTokens], unpriced }
  })

  // loans with a positive net value (collateral minus debt) count towards the
  // total and the chart; an underwater loan only shows in the loans section
  const chartedLoans = computed(() => {
    return loanKeyNfts.value
      .map(loan => ({ ...loan, netBch: loanState(loan.utxo)?.netBch ?? 0 }))
      .filter(loan => loan.netBch > 0)
  })

  // Cauldron liquidity pools the wallet owns. Both sides of a pool are still the user's funds,
  // the tokens in it are valued like held tokens are
  interface PoolAsset {
    id: string
    category: string
    name: string
    bchDisplay: string
    tokenDisplay: string
    bchValue: number
  }
  const poolAssets = computed<PoolAsset[]>(() => {
    return (portfolioStore.cauldronPools ?? []).map(pool => {
      const metadata = store.bcmrRegistries?.[pool.tokenId]
      const symbol = metadata?.token?.symbol
      const poolBch = satsToBch(pool.satoshis)
      const priceInfo = store.cauldronPrices?.[pool.tokenId]
      const tokenBchValue = priceInfo ? calculateTokenFiatValue(pool.tokenAmount, priceInfo, 1) : null
      // a pool holds the same value on both sides at its own price, so where the Cauldron price
      // is missing the BCH side is the closest estimate of what the tokens in it are worth. The
      // liquidity minimum that leaves a held token unpriced therefore does not apply to pools.
      return {
        id: `${pool.txid}:${pool.vout}`,
        category: pool.tokenId,
        name: metadata?.name ?? pool.tokenId.slice(0, 8) + '...',
        bchDisplay: formatNumber(poolBch, 5) + ' ' + bchUnitName.value,
        tokenDisplay: formatTokenAmount(pool.tokenAmount, metadata?.token?.decimals) + (symbol ? ' ' + symbol : ''),
        bchValue: poolBch + (tokenBchValue ?? poolBch)
      }
    })
  })

  // Emerald DAO keycards. The BCH backing a keycard was written onto the keycard itself when
  // the DAO minted it, so the value takes no lookup and no price
  interface KeycardAsset {
    id: string
    name: string
    serial: number
    bchValue: number
  }
  const keycardAssets = computed<KeycardAsset[]>(() => {
    const keycards: KeycardAsset[] = []
    const name = store.bcmrRegistries?.[EMERALD_DAO_CATEGORY]?.name ?? 'Emerald DAO'
    for (const token of store.tokenList ?? []) {
      if (!('nfts' in token) || token.category !== EMERALD_DAO_CATEGORY) continue
      for (const utxo of token.nfts) {
        const keycard = parseEmeraldKeycard(utxo.token?.nft?.commitment)
        if (!keycard) continue
        keycards.push({
          id: nftUtxoId(utxo), name, serial: keycard.serial, bchValue: satsToBch(keycard.satoshis)
        })
      }
    }
    return keycards
  })

  // BCH locked in the Badgers.cash contract, one row per lock. Each lock opens at its own block,
  // which is the part worth seeing, so they are not merged. The BCH is the wallet's and comes
  // back to it, so it counts towards the total even while it is locked
  const badgerLocks = computed(() => {
    return (portfolioStore.badgerLocks ?? []).map(lock => ({
      id: `${lock.txid}:${lock.vout}`,
      bchValue: satsToBch(lock.satoshis),
      confirmedAtHeight: lock.confirmedAtHeight,
      stakeBlocks: lock.stakeBlocks
    }))
  })

  // BCH locked in hodl contracts, one row per contract, each opening at its own absolute
  // locktime. Like the Badgers locks the BCH is the wallet's and comes back to it, so it
  // counts towards the total
  const hodlLocks = computed(() => {
    return (portfolioStore.hodlContracts ?? []).map(contract => ({
      id: contract.scriptHash,
      bchValue: satsToBch(contract.satoshis),
      locktime: contract.locktime
    }))
  })

  // A hodl locktime is a block height counted against the chain tip, or a unix timestamp
  // counted against the clock. The line stays objective (blocks left, or relative time); the
  // date, estimated at 10 minutes per block for heights, shows on hover.
  function hodlUnlockDisplay(lock: { locktime: number }) {
    if (lock.locktime >= LOCKTIME_TIMESTAMP_THRESHOLD) {
      if (lock.locktime * 1000 <= Date.now()) return { text: t('portfolio.unlockable'), date: undefined }
      return {
        text: t('portfolio.unlocksOn', { date: formatTimeUntil(lock.locktime, locale.value) }),
        date: formatReadableDate(lock.locktime)
      }
    }
    if (store.currentBlockHeight === undefined) return undefined
    const blocksLeft = lock.locktime - store.currentBlockHeight
    if (blocksLeft <= 0) return { text: t('portfolio.unlockable'), date: undefined }
    const unlockTimestamp = Math.floor(Date.now() / 1000) + blocksLeft * 600
    return {
      text: t('portfolio.unlocksInBlocks', blocksLeft) + ` (${formatTimeUntil(unlockTimestamp, locale.value)})`,
      date: formatReadableDate(unlockTimestamp)
    }
  }

  // How long until a lock opens. A short wait is counted in blocks: rounding a lock that opens
  // within the hour up to a day would be wrong.
  function lockUnlockDisplay(lock: { confirmedAtHeight: number | undefined, stakeBlocks: number }) {
    if (store.currentBlockHeight === undefined) return undefined
    // a lock still in the mempool has no height to count from yet, and is near certain to make
    // the next block, which is close enough for a wait shown to the block
    const confirmedAt = lock.confirmedAtHeight ?? store.currentBlockHeight + 1
    const blocksLeft = confirmedAt + lock.stakeBlocks - store.currentBlockHeight
    if (blocksLeft <= 0) return t('portfolio.unlockable')
    if (blocksLeft < BLOCKS_PER_DAY) return t('portfolio.unlocksInBlocks', blocksLeft)
    return t('portfolio.unlocksIn', Math.ceil(blocksLeft / BLOCKS_PER_DAY))
  }

  const totalBchValue = computed(() => {
    if (!assets.value) return undefined
    const pricedTotal = assets.value.priced.reduce((sum, asset) => sum + asset.bchValue, 0)
    const poolsTotal = poolAssets.value.reduce((sum, pool) => sum + pool.bchValue, 0)
    const keycardsTotal = keycardAssets.value.reduce((sum, keycard) => sum + keycard.bchValue, 0)
    const badgersTotal = badgerLocks.value.reduce((sum, lock) => sum + lock.bchValue, 0)
    const hodlTotal = hodlLocks.value.reduce((sum, lock) => sum + lock.bchValue, 0)
    const loansTotal = chartedLoans.value.reduce((sum, loan) => sum + loan.netBch, 0)
    let stakingTotal = 0
    if (includeStaking.value) {
      stakingTotal = stakingReceiptNfts.value.reduce(
        (sum, receipt) => sum + Math.max(stakingState(receipt.utxo)?.stakeBch ?? 0, 0), 0
      )
    }
    return pricedTotal + poolsTotal + keycardsTotal + badgersTotal + hodlTotal + loansTotal + stakingTotal
  })

  // split the priced list for display while keeping the original index, since
  // the chart segment colors are assigned by position in the full priced list;
  // BCH is always shown in the main list no matter how small its share
  const pricedWithIndex = computed(() => {
    return (assets.value?.priced ?? []).map((asset, index) => ({ asset, index }))
  })
  interface AssetRow { kind: 'asset', asset: PricedAsset, index: number, value: number }
  interface PoolRow { kind: 'pool', pool: PoolAsset, value: number }
  interface KeycardRow { kind: 'keycard', keycard: KeycardAsset, value: number }
  interface BadgersRow {
    kind: 'badgers'
    lock: { id: string, confirmedAtHeight: number | undefined, stakeBlocks: number }
    value: number
  }
  interface HodlRow { kind: 'hodl', lock: { id: string, locktime: number }, value: number }
  interface LoanRow { kind: 'loan', loan: { category: string, utxo: Utxo, name: string }, value: number }
  interface StakingRow { kind: 'staking', receipt: { category: string, utxo: Utxo, name: string }, value: number }
  type DisplayRow = AssetRow | PoolRow | KeycardRow | BadgersRow | HodlRow | LoanRow | StakingRow

  // priced assets, pools, keycards, loans and staking receipts merged and sorted big to small
  // for display; an underwater loan sorts with value 0 but stays visible in the main list
  const displayRows = computed<DisplayRow[]>(() => {
    const assetRows: DisplayRow[] = pricedWithIndex.value.map(({ asset, index }) => (
      { kind: 'asset', asset, index, value: asset.bchValue }
    ))
    const poolRows: DisplayRow[] = poolAssets.value.map(pool => (
      { kind: 'pool', pool, value: pool.bchValue }
    ))
    const keycardRows: DisplayRow[] = keycardAssets.value.map(keycard => (
      { kind: 'keycard', keycard, value: keycard.bchValue }
    ))
    const badgerRows: DisplayRow[] = badgerLocks.value.map(lock => (
      { kind: 'badgers', lock, value: lock.bchValue }
    ))
    const hodlRows: DisplayRow[] = hodlLocks.value.map(lock => (
      { kind: 'hodl', lock, value: lock.bchValue }
    ))
    const loanRows: DisplayRow[] = loanKeyNfts.value.map(loan => (
      { kind: 'loan', loan, value: Math.max(loanState(loan.utxo)?.netBch ?? 0, 0) }
    ))
    const stakingRows: DisplayRow[] = stakingReceiptNfts.value.map(receipt => (
      { kind: 'staking', receipt, value: stakingState(receipt.utxo)?.stakeBch ?? 0 }
    ))
    return [...assetRows, ...poolRows, ...keycardRows, ...badgerRows, ...hodlRows, ...loanRows, ...stakingRows]
      .sort((a, b) => b.value - a.value)
  })

  // BCH, pools, keycards, loans and staking receipts always show in the main list,
  // small token holdings collapse
  const mainRows = computed(() => {
    return displayRows.value.filter(row =>
      row.kind !== 'asset' || row.index === 0 || assetShare(row.value) >= SMALL_SHARE_THRESHOLD
    )
  })
  const smallAssetRows = computed(() => {
    return displayRows.value.filter((row): row is AssetRow =>
      row.kind === 'asset' && row.index !== 0 && assetShare(row.value) < SMALL_SHARE_THRESHOLD
    )
  })

  // What the chart and the list call a position, and the color both give it. Positions that share
  // both are one kind: one arc in the chart, one group in the list.
  type PositionRow = Exclude<DisplayRow, AssetRow>
  function positionLabel(row: PositionRow) {
    if (row.kind === 'pool') return row.pool.name
    if (row.kind === 'keycard') return row.keycard.name
    if (row.kind === 'badgers') return t('portfolio.badgersStake')
    if (row.kind === 'hodl') return t('portfolio.hodlContract')
    if (row.kind === 'loan') return row.loan.name
    return row.receipt.name
  }
  function positionColor(row: PositionRow) {
    if (row.kind === 'pool') return POOL_COLOR
    if (row.kind === 'keycard') return keycardColor.value
    if (row.kind === 'badgers') return BADGERS_COLOR
    if (row.kind === 'hodl') return HODL_COLOR
    if (row.kind === 'loan') return LOAN_COLOR
    return STAKING_COLOR
  }
  // the token whose icon stands for the kind, none for BCH itself
  function positionIconCategory(row: PositionRow) {
    if (row.kind === 'pool') return row.pool.category
    if (row.kind === 'keycard') return EMERALD_DAO_CATEGORY
    if (row.kind === 'badgers') return BADGERCOIN_CATEGORY
    if (row.kind === 'hodl') return undefined
    if (row.kind === 'loan') return row.loan.category
    return row.receipt.category
  }

  // The main list as entries: a row on its own, or the positions of one kind under a header with
  // their sum, sorted by that sum. Stakes left out of the total stay loose rows, with no sum to show.
  interface ListEntry {
    key: string, rows: DisplayRow[], value: number
    group?: { label: string, color: string, iconCategory: string | undefined }
  }
  const mainEntries = computed<ListEntry[]>(() => {
    const entries: ListEntry[] = []
    const groups = new Map<string, ListEntry>()
    for (const row of mainRows.value) {
      const grouped = row.kind !== 'asset' && (row.kind !== 'staking' || includeStaking.value)
      if (!grouped) {
        entries.push({ key: rowKey(row), rows: [row], value: row.value })
        continue
      }
      const label = positionLabel(row)
      const key = `${row.kind}:${label}`
      const group = groups.get(key)
      if (group) {
        group.rows.push(row)
        group.value += row.value
        continue
      }
      const entry: ListEntry = { key, rows: [row], value: row.value, group: { label, color: positionColor(row), iconCategory: positionIconCategory(row) } }
      groups.set(key, entry)
      entries.push(entry)
    }
    // a kind with one position is that position's row
    for (const entry of entries) if (entry.rows.length === 1) delete entry.group
    return entries.sort((a, b) => b.value - a.value)
  })
  // a long group starts folded to its header, so it does not push the rest off the page
  const MAX_OPEN_GROUP = 3
  const groupsOpened = ref<Record<string, boolean>>({})
  function isGroupOpen(entry: ListEntry) {
    return groupsOpened.value[entry.key] ?? entry.rows.length <= MAX_OPEN_GROUP
  }
  function toggleGroup(entry: ListEntry) {
    groupsOpened.value[entry.key] = !isGroupOpen(entry)
  }

  function rowKey(row: DisplayRow) {
    if (row.kind === 'asset') return row.asset.category ?? 'bch'
    if (row.kind === 'pool') return row.pool.id
    if (row.kind === 'keycard') return row.keycard.id
    if (row.kind === 'badgers') return row.lock.id
    if (row.kind === 'hodl') return row.lock.id
    return nftUtxoId(row.kind === 'loan' ? row.loan.utxo : row.receipt.utxo)
  }

  // ParyonUSD loan key NFTs are listed with the priced assets, showing both
  // collateral and debt, and are charted by their net value
  const loanKeyNfts = computed(() => {
    const loans: { category: string, utxo: Utxo, name: string }[] = []
    for (const token of store.tokenList ?? []) {
      if (!('nfts' in token)) continue
      const metadata = store.bcmrRegistries?.[token.category]
      const extensions = metadata?.extensions
      if (!extensions?.paryonusd) continue
      // only owner loan keys (minting capability) control a loan, management keys don't
      for (const utxo of token.nfts) {
        if (utxo.token?.nft?.capability !== 'minting') continue
        loans.push({ category: token.category, utxo, name: metadata?.name ?? token.category.slice(0, 8) + '...' })
      }
    }
    return loans
  })

  interface LoanState {
    collateralDisplay: string | undefined  // always in BCH, as formatted by the NFT parser
    debtDisplay: string | undefined
    netBch: number | undefined             // collateral minus debt, for the value column
  }
  const loanStates = ref<Record<string, LoanState>>({})

  function nftUtxoId(utxo: Utxo) {
    return `${utxo.txid}:${utxo.vout}`
  }
  function loanState(utxo: Utxo) {
    return loanStates.value[nftUtxoId(utxo)]
  }
  function loanNetDisplay(utxo: Utxo) {
    const netBch = loanState(utxo)?.netBch
    if (netBch === undefined) return undefined
    return formatBchValue(netBch)
  }
  function loanShareDisplay(utxo: Utxo) {
    const netBch = loanState(utxo)?.netBch
    if (netBch === undefined || netBch <= 0) return undefined
    return formatShare(assetShare(netBch))
  }

  // Loan state lives on-chain and is fetched through the paryonusd BCMR extension.
  // Parsed as soon as the loan keys are known since the net values feed the chart
  watch(loanKeyNfts, (loans) => {
    for (const loan of loans) {
      const utxoId = nftUtxoId(loan.utxo)
      if (loanStates.value[utxoId]) continue
      void store.parseNftCommitment(loan.category, loan.utxo).then(async result => {
        const namedFields = (result?.success ? result.namedFields : undefined) ?? []
        const findField = (word: string) =>
          namedFields.find(field => field.name?.toLowerCase().includes(word))
        const collateralParsed = findField('collateral')?.parsedValue
        const debtParsed = findField('debt')?.parsedValue

        // net position value: collateral (BCH) minus debt (PUSD, treated as USD)
        let netBch: number | undefined
        if (collateralParsed?.type === 'number' && debtParsed?.type === 'number') {
          try {
            const collateralBch = Number(collateralParsed.value) / (10 ** (collateralParsed.decimals ?? 0))
            const debtUsd = Number(debtParsed.value) / (10 ** (debtParsed.decimals ?? 0))
            const debtBch = await convert(debtUsd, 'usd', 'bch')
            netBch = collateralBch - Number(debtBch)
          } catch {
            // exchange rate unavailable, leave the net value out
          }
        }
        loanStates.value = {
          ...loanStates.value,
          [utxoId]: { collateralDisplay: collateralParsed?.formatted, debtDisplay: debtParsed?.formatted, netBch }
        }
      })
    }
  }, { immediate: true })

  // ParyonUSD staking receipts. The commitment records the amount staked at an
  // epoch, but the live stake can have been reduced since, so their value is an
  // estimate, excluded from the chart and total unless the user opts in
  const includeStaking = ref(false)

  const stakingReceiptNfts = computed(() => {
    const receipts: { category: string, utxo: Utxo, name: string }[] = []
    for (const token of store.tokenList ?? []) {
      if (!('nfts' in token) || token.category !== PARYON_STAKING_CATEGORY) continue
      const metadata = store.bcmrRegistries?.[token.category]
      for (const utxo of token.nfts) {
        receipts.push({ category: token.category, utxo, name: metadata?.name ?? 'ParyonUSD Staking Receipt' })
      }
    }
    return receipts
  })

  interface StakingState {
    stakedDisplay: string | undefined
    epochDisplay: string | undefined
    stakeBch: number | undefined  // estimated, used for sorting and the value column
  }
  const stakingStates = ref<Record<string, StakingState>>({})

  function stakingState(utxo: Utxo) {
    return stakingStates.value[nftUtxoId(utxo)]
  }
  function stakingValueDisplay(utxo: Utxo) {
    const stakeBch = stakingState(utxo)?.stakeBch
    if (stakeBch === undefined) return undefined
    return formatBchValue(stakeBch)
  }
  function stakingShareDisplay(utxo: Utxo) {
    const stakeBch = stakingState(utxo)?.stakeBch
    if (!includeStaking.value || stakeBch === undefined || stakeBch <= 0) return undefined
    return formatShare(assetShare(stakeBch))
  }

  // receipt commitments parse locally (no extension), so this is cheap
  watch(stakingReceiptNfts, (receipts) => {
    for (const receipt of receipts) {
      const utxoId = nftUtxoId(receipt.utxo)
      if (stakingStates.value[utxoId]) continue
      // receipts are detected by category before the BCMR metadata has loaded;
      // parsing needs the metadata's parse info, so skip without recording a
      // result and let a later pass retry once the registries are in
      if (!store.bcmrRegistries?.[receipt.category]) continue
      void store.parseNftCommitment(receipt.category, receipt.utxo).then(async result => {
        const namedFields = (result?.success ? result.namedFields : undefined) ?? []
        const stakedParsed = namedFields.find(field => field.fieldId === 'amountStakedReceipt')?.parsedValue
        const epochParsed = namedFields.find(field => field.fieldId === 'epochReceipt')?.parsedValue

        // estimated value: the staked PUSD amount, treated as USD
        let stakeBch: number | undefined
        if (stakedParsed?.type === 'number') {
          try {
            const stakedUsd = Number(stakedParsed.value) / (10 ** (stakedParsed.decimals ?? 0))
            stakeBch = Number(await convert(stakedUsd, 'usd', 'bch'))
          } catch {
            // exchange rate unavailable, leave the estimated value out
          }
        }
        stakingStates.value = {
          ...stakingStates.value,
          [utxoId]: { stakedDisplay: stakedParsed?.formatted, epochDisplay: epochParsed?.formatted, stakeBch }
        }
      })
    }
  }, { immediate: true })

  // Row data for one TapSwap listing. An NFT row shows the NFT's own name and icon, with the
  // collection name and commitment filling in when it has no metadata of its own; a fungible
  // row shows its amount.
  function tapswapListingRow(listing: TapswapListing) {
    const metadata = portfolioStore.tapswapRegistries[listing.category]
    const collectionName = metadata?.name ?? listing.category.slice(0, 8) + '...'
    const nftMetadata = listing.commitment !== undefined ? metadata?.nfts?.[listing.commitment] : undefined

    let name = collectionName
    let detailDisplay
    if (listing.commitment !== undefined) {
      detailDisplay = '#' + listing.commitment
      const nftName = nftMetadata?.name
      if (nftName && nftName !== collectionName) {
        name = nftName
        detailDisplay = undefined
      }
    } else {
      detailDisplay = formatTokenAmount(listing.tokenAmount, metadata?.token?.decimals)
      const symbol = metadata?.token?.symbol
      if (symbol) detailDisplay += ' ' + symbol
    }

    // listed assets are not in the wallet's registries, so the icon resolves from the
    // listing metadata directly instead of through store.tokenIconUrl
    const iconUri = nftMetadata?.uris?.icon ?? metadata?.uris?.icon
    const iconUrl = iconUri ? gatewayUrl(iconUri, settingsStore.ipfsGateway) : undefined

    // the asking price is a term of the listing, so it always shows in BCH, with the
    // fiat value alongside
    const priceBch = satsToBch(listing.priceSats)
    let priceDisplay = formatNumber(priceBch, 5) + ' ' + bchUnitName.value
    if (store.exchangeRate !== undefined) {
      priceDisplay += ` (${formatFiatAmount(priceBch * store.exchangeRate, settingsStore.currency)})`
    }

    return {
      id: `${listing.txid}:0`,
      category: listing.category,
      collectionName,
      name,
      detailDisplay,
      iconUrl,
      priceDisplay
    }
  }

  // Assets listed for sale on TapSwap. The listing contract holds them until they sell or the
  // listing is cancelled, so they are shown in their own collapsed section with the asking
  // price, and stay out of the chart and the total like other NFTs.
  const tapswapRows = computed(() => {
    const rows = (portfolioStore.tapswapListings ?? []).map(tapswapListingRow)
    // keep each collection's listings together, collections in name order
    rows.sort((a, b) => {
      if (a.collectionName !== b.collectionName) return a.collectionName.localeCompare(b.collectionName)
      return a.category.localeCompare(b.category)
    })
    return rows
  })

  const hasFungibleTokens = computed(() => (store.tokenList ?? []).some(token => 'amount' in token))

  // Safety valve for the loading gate: a hanging icon fetch or a wedged electrum
  // request would otherwise keep the view loading forever, so after a generous
  // timeout the page renders with whatever has settled (missing icon colors fall
  // back to the palette, unresolved loan and staking rows keep their spinners)
  const READY_TIMEOUT_MS = 10_000
  const readyTimeoutElapsed = ref(false)
  setTimeout(() => { readyTimeoutElapsed.value = true }, READY_TIMEOUT_MS)

  // True once metadata, prices and the icon colors for the colored segments have all
  // settled. The chart is held in a loading state until then, so it appears in its
  // final form instead of visibly repainting as async data arrives.
  const portfolioReady = computed(() => {
    if (!assets.value) return false
    if (readyTimeoutElapsed.value) return true
    // any token needs the BCMR registries: fungible display data and the
    // loan/staking detection both come from the metadata
    if ((store.tokenList?.length ?? 0) > 0 && !store.tokenMetadataLoaded) return false
    if (hasFungibleTokens.value && store.cauldronPrices === null) return false
    // pools are looked up on entering the view and add to the total and the chart
    if (portfolioStore.cauldronPools === null) return false
    // locked BCH adds to the total and the chart, so wait for the lookup
    if (portfolioStore.badgerLocks === null) return false
    if (!settingsStore.disableTokenIcons) {
      // without fungible tokens this loop only sees the BCH entry and no-ops
      for (const { asset } of pricedWithIndex.value.slice(0, MAX_SEGMENTS)) {
        if (!asset.category) continue
        const url = store.tokenIconUrl(asset.category)
        if (url && !(asset.category in iconColors.value)) return false
      }
    }
    // loan net values feed the chart and total, so wait for their on-chain state too
    if (loanKeyNfts.value.some(loan => !loanState(loan.utxo))) return false
    if (stakingReceiptNfts.value.some(receipt => !stakingState(receipt.utxo))) return false
    return true
  })

  const iconColors = ref<Record<string, string | null>>({})
  const pendingIconExtractions = new Set<string>()

  // extract dominant icon colors for the assets that get their own chart segment
  watch(() => pricedWithIndex.value.slice(0, MAX_SEGMENTS), (topAssets) => {
    if (settingsStore.disableTokenIcons) return
    for (const { asset } of topAssets) {
      const category = asset.category
      if (!category || category in iconColors.value || pendingIconExtractions.has(category)) continue
      // tokenIconUrl is undefined until the BCMR metadata has loaded; skip without
      // recording a result so a later pass retries once the registries are in
      const url = store.tokenIconUrl(category)
      if (!url) continue
      pendingIconExtractions.add(category)
      void extractDominantIconColor(url).then(color => {
        pendingIconExtractions.delete(category)
        iconColors.value = { ...iconColors.value, [category]: color }
      })
    }
  }, { immediate: true })

  // Assign chart colors in holding-size order so that on a conflict the larger
  // holding keeps its color and the smaller one falls back to the palette
  const segmentColors = computed<string[]>(() => {
    const theme = settingsStore.darkMode ? CHART_COLORS.dark : CHART_COLORS.light
    const assigned = [theme.bch, theme.other]
    const isDistinct = (color: string) => assigned.every(existing => colorDistance(color, existing) >= MIN_COLOR_DISTANCE)

    const colors: string[] = []
    for (const { asset, index } of pricedWithIndex.value.slice(0, MAX_SEGMENTS)) {
      if (index === 0) {
        colors.push(theme.bch)
        continue
      }
      const candidates: string[] = []
      const iconColor = asset.category ? iconColors.value[asset.category] : null
      if (iconColor) candidates.push(clampColorLightness(iconColor, theme.minL, theme.maxL))
      candidates.push(...theme.fallbacks)
      const lastResort = theme.fallbacks[(index - 1) % theme.fallbacks.length] ?? theme.other
      const chosen = candidates.find(isDistinct) ?? lastResort
      assigned.push(chosen)
      colors.push(chosen)
    }
    return colors
  })

  const otherColor = computed(() => (settingsStore.darkMode ? CHART_COLORS.dark : CHART_COLORS.light).other)

  function segmentColorAt(index: number) {
    return segmentColors.value[index] ?? otherColor.value
  }

  function assetShare(bchValue: number) {
    if (!totalBchValue.value) return 0
    return bchValue / totalBchValue.value
  }

  function formatShare(share: number) {
    if (share > 0 && share < 0.001) return `<${formatFixed(0.1, 1)}%`
    return formatFixed(share * 100, 1) + '%'
  }

  function formatBchValue(bchValue: number, maxDecimals = 5) {
    if (effectiveUnit.value === 'currency' && store.exchangeRate !== undefined) {
      return formatFiatAmount(bchValue * store.exchangeRate, settingsStore.currency)
    }
    return formatNumber(bchValue, maxDecimals) + ' ' + bchUnitName.value
  }

  // the chart's centre line: a decimal fewer than the rows, and set smaller when it would not fit
  // inside the ring at full size
  const totalDisplay = computed(() => formatBchValue(totalBchValue.value ?? 0, 4))

  // Custom hover tooltip for the chart, positioned relative to the donut wrapper
  const donutWrapRef = ref<HTMLElement | null>(null)
  const hoveredSegmentIndex = ref<number | null>(null)
  const tooltipPosition = ref({ x: 0, y: 0 })

  const hoveredSegment = computed(() => {
    if (hoveredSegmentIndex.value === null) return undefined
    return chartSegments.value[hoveredSegmentIndex.value]
  })

  function moveSegmentTooltip(event: MouseEvent, index: number) {
    hoveredSegmentIndex.value = index
    const wrapRect = donutWrapRef.value?.getBoundingClientRect()
    if (!wrapRect) return
    tooltipPosition.value = { x: event.clientX - wrapRect.left, y: event.clientY - wrapRect.top }
  }

  // Chart segments as slices of a circle of 100, each drawn as its own shape.
  // Drawn in the list's order so the slices visually map to its entries, with the
  // 'Other' bucket (tokens beyond the individually colored ones) at the end.
  // Positions that share a name and a color draw as one arc, as they are one group in the list:
  // five keycards as five slivers of one green read as a smear, not as five positions.
  const chartSegments = computed(() => {
    const total = totalBchValue.value
    if (!assets.value || !total) return []

    const segments: { label: string, bchValue: number, color: string, count: number }[] = []
    const addPosition = (label: string, bchValue: number, color: string) => {
      const sameKind = segments.find(segment => segment.label === label && segment.color === color)
      if (!sameKind) {
        segments.push({ label, bchValue, color, count: 1 })
        return
      }
      sameKind.bchValue += bchValue
      sameKind.count++
    }
    let otherValue = 0
    for (const row of [...mainEntries.value.flatMap(entry => entry.rows), ...smallAssetRows.value]) {
      if (row.kind === 'asset') {
        // an asset gets its own slice only when it shows in the main list (BCH
        // always, tokens above the small-balance threshold) and is within the
        // color budget; everything else folds into 'Other' with the small balances
        const hasOwnSegment = row.index < MAX_SEGMENTS
          && (row.index === 0 || assetShare(row.value) >= SMALL_SHARE_THRESHOLD)
        if (hasOwnSegment) {
          segments.push({ label: row.asset.name, bchValue: row.asset.bchValue, color: segmentColorAt(row.index), count: 1 })
        } else {
          otherValue += row.asset.bchValue
        }
      } else if (row.value > 0 && (row.kind !== 'staking' || includeStaking.value)) {
        addPosition(positionLabel(row), row.value, positionColor(row))
      }
    }
    if (otherValue > 0) segments.push({ label: t('portfolio.other'), bchValue: otherValue, color: otherColor.value, count: 1 })

    const shown = segments.filter(segment => segment.bchValue > 0)
    const gap = shown.length > 1 ? SEGMENT_GAP : 0
    // Every slice has room for its smallest arc and the gap beside it. What the small ones are
    // given comes off the largest, where it does not show; the tooltip keeps the true share.
    const minSlice = MIN_SEGMENT_LENGTH + ringPercent(gap)
    const slices = shown.map(segment => Math.max((segment.bchValue / total) * 100, minSlice))
    const largest = slices.indexOf(Math.max(...slices))
    const given = slices.reduce((sum, slice) => sum + slice, 0) - 100
    slices[largest] = Math.max(slices[largest]! - given, minSlice)
    let cumulative = 0
    return shown.map((segment, index) => {
      const slice = slices[index]!
      const result = {
        ...segment,
        share: segment.bchValue / total,
        path: ringSegmentPath(cumulative, cumulative + slice, gap)
      }
      cumulative += slice
      return result
    })
  })
</script>

<template>
  <fieldset class="item" style="padding-bottom: 2.5rem;">
    <legend>{{ t('portfolio.title') }}</legend>

    <div class="top-row">
      <!-- the row spaces itself, so the back row's own bottom margin is dropped -->
      <BackRow style="margin-bottom: 0;" @click="store.changeView(1)" />
      <div class="unit-toggle">
        <button
          type="button"
          :class="{ active: effectiveUnit === 'currency' }"
          :aria-pressed="effectiveUnit === 'currency'"
          :disabled="store.exchangeRate === undefined"
          @click="displayUnit = 'currency'"
        >{{ currencyName }}</button>
        <button type="button" :class="{ active: effectiveUnit === 'bch' }" :aria-pressed="effectiveUnit === 'bch'" @click="displayUnit = 'bch'">{{ bchUnitName }}</button>
      </div>
    </div>

    <div class="page-description">
      {{ t('portfolio.description') }}
      <InfoPopup>
        <div style="max-width: 300px;">
          <div>{{ t('portfolio.pricesInfo') }}</div>
          <div class="info-popup-note">{{ t('portfolio.nftsExcluded') }}</div>
        </div>
      </InfoPopup>
    </div>

    <!-- the page is amounts from top to bottom, so with balances hidden it says so instead -->
    <div v-if="settingsStore.hideBalances" class="page-note">
      {{ t('wallet.balancesHidden') }}
      <button type="button" class="button" style="display: block; margin: 12px auto 0;" @click="settingsStore.setHideBalances(false)">
        {{ t('wallet.showBalances') }}
      </button>
    </div>
    <div v-else-if="!assets || !portfolioReady" style="text-align: center;">
      <template v-if="store.walletInitFailed">{{ t('portfolio.loadingFailed') }}</template>
      <template v-else>{{ t('portfolio.loading') }} <q-spinner-dots size="1.2em" /></template>
    </div>

    <div v-else-if="!totalBchValue && !assets.unpriced.length" class="page-note">
      {{ t('portfolio.noAssets') }}
    </div>

    <template v-else>
      <div class="donut-wrap" ref="donutWrapRef">
        <svg :viewBox="`0 0 ${ringChartSize} ${ringChartSize}`" aria-hidden="true">
          <path
            v-for="(segment, index) in chartSegments"
            :key="index"
            :d="segment.path"
            fill="currentColor"
            :class="{ hovered: hoveredSegmentIndex === index }"
            :style="{ color: segment.color }"
            @mousemove="moveSegmentTooltip($event, index)"
            @mouseleave="hoveredSegmentIndex = null"
          />
        </svg>
        <div
          v-if="hoveredSegment"
          class="chart-tooltip"
          :style="{ left: `${tooltipPosition.x}px`, top: `${tooltipPosition.y}px` }"
        >
          <div class="chart-tooltip-title">
            <span class="chart-tooltip-dot" :style="{ backgroundColor: hoveredSegment.color }"></span>
            {{ hoveredSegment.label }}<template v-if="hoveredSegment.count > 1"> ×{{ hoveredSegment.count }}</template>
          </div>
          <div>{{ formatBchValue(hoveredSegment.bchValue) }} ({{ formatShare(hoveredSegment.share) }})</div>
        </div>
        <div class="donut-center">
          <div class="donut-center-label">{{ t('portfolio.totalValue') }}</div>
          <div class="donut-center-amount" :class="{ long: totalDisplay.length > 11 }">{{ totalDisplay }}</div>
        </div>
      </div>
      <!-- hodl locks count towards the total, so the total says while they may still arrive -->
      <div v-if="checkingHodlContracts" class="include-staking">
        {{ t('portfolio.checkingHodlContracts') }} <q-spinner-dots size="1.2em" />
      </div>

      <div v-if="hasPricedReserves" class="include-staking">
        {{ t('portfolio.includeReserves') }} <q-toggle v-model="includeReserves" dense />
      </div>
      <div v-if="stakingReceiptNfts.length" class="include-staking">
        {{ t('portfolio.includeStaked') }} <q-toggle v-model="includeStaking" dense />
      </div>

      <div class="asset-list">
        <div v-for="entry in mainEntries" :key="entry.key" class="asset-entry">
          <button
            v-if="entry.group" type="button" class="plain-button asset-row group-header" :class="{ folded: !isGroupOpen(entry) }"
            :aria-expanded="isGroupOpen(entry)" @click="toggleGroup(entry)"
          >
            <span class="dot" :style="{ color: entry.group.color }"></span>
            <TokenIcon
              v-if="entry.group.iconCategory"
              :token-id="entry.group.iconCategory"
              :icon-url="!settingsStore.disableTokenIcons ? store.tokenIconUrl(entry.group.iconCategory) : undefined"
              :size="32"
            />
            <img v-else src="images/bch-icon.svg" class="bch-icon">
            <span class="asset-name">
              <span>
                {{ entry.group.label }}
                <q-icon name="expand_more" size="20px" class="chevron group-chevron" :class="{ open: isGroupOpen(entry) }" />
              </span>
              <span class="sub">{{ t('portfolio.groupCount', { count: entry.rows.length }) }}</span>
            </span>
            <span class="asset-value">
              <span>{{ formatBchValue(entry.value) }}</span>
              <span class="sub">{{ formatShare(assetShare(entry.value)) }}</span>
            </span>
          </button>
          <div
            v-if="!entry.group || isGroupOpen(entry)" class="entry-rows" :class="{ 'group-rows': entry.group }"
            :style="entry.group ? { borderLeftColor: entry.group.color } : undefined"
          >
            <template v-for="row in entry.rows" :key="rowKey(row)">
              <div v-if="row.kind === 'asset'" class="asset-row">
                <span class="dot" :style="{ color: segmentColorAt(row.index) }"></span>
                <img v-if="!row.asset.category" src="images/bch-icon.svg" class="bch-icon">
                <TokenIcon
                  v-else
                  :token-id="row.asset.category"
                  :icon-url="!settingsStore.disableTokenIcons ? store.tokenIconUrl(row.asset.category) : undefined"
                  :size="32"
                />
                <div class="asset-name">
                  <div>{{ row.asset.name }}</div>
                  <div class="sub">{{ row.asset.amountDisplay }} {{ row.asset.symbol }}</div>
                </div>
                <div class="asset-value">
                  <div>{{ formatBchValue(row.asset.bchValue) }}</div>
                  <div class="sub">{{ formatShare(assetShare(row.asset.bchValue)) }}</div>
                </div>
              </div>
              <cauldronPoolItem
                v-else-if="row.kind === 'pool'"
                :category="row.pool.category"
                :name="row.pool.name"
                :dot-color="POOL_COLOR"
                :bch-display="row.pool.bchDisplay"
                :token-display="row.pool.tokenDisplay"
                :value-display="formatBchValue(row.pool.bchValue)"
                :share-display="row.pool.bchValue > 0 ? formatShare(assetShare(row.pool.bchValue)) : undefined"
              />
              <emeraldKeycardItem
                v-else-if="row.kind === 'keycard'"
                :name="row.keycard.name"
                :dot-color="keycardColor"
                :serial="row.keycard.serial"
                :value-display="formatBchValue(row.keycard.bchValue)"
                :share-display="row.keycard.bchValue > 0 ? formatShare(assetShare(row.keycard.bchValue)) : undefined"
              />
              <badgerLocksItem
                v-else-if="row.kind === 'badgers'"
                :dot-color="BADGERS_COLOR"
                :unlock-display="lockUnlockDisplay(row.lock)"
                :value-display="formatBchValue(row.value)"
                :share-display="row.value > 0 ? formatShare(assetShare(row.value)) : undefined"
              />
              <hodlLockItem
                v-else-if="row.kind === 'hodl'"
                :dot-color="HODL_COLOR"
                :bch-display="formatNumber(row.value, 5) + ' ' + bchUnitName"
                :unlock="hodlUnlockDisplay(row.lock)"
                :value-display="formatBchValue(row.value)"
                :share-display="row.value > 0 ? formatShare(assetShare(row.value)) : undefined"
              />
              <loanKeyItem
                v-else-if="row.kind === 'loan'"
                :category="row.loan.category"
                :name="row.loan.name"
                :dot-color="LOAN_COLOR"
                :state="loanState(row.loan.utxo)"
                :net-value-display="loanNetDisplay(row.loan.utxo)"
                :share-display="loanShareDisplay(row.loan.utxo)"
              />
              <stakingReceiptItem
                v-else
                :category="row.receipt.category"
                :name="row.receipt.name"
                :dot-color="includeStaking ? STAKING_COLOR : undefined"
                :state="stakingState(row.receipt.utxo)"
                :estimated-value-display="stakingValueDisplay(row.receipt.utxo)"
                :share-display="stakingShareDisplay(row.receipt.utxo)"
              />
            </template>
          </div>
        </div>
      </div>

      <template v-if="smallAssetRows.length">
        <button type="button" class="plain-button section-label collapsible" :aria-expanded="showSmallBalances" @click="showSmallBalances = !showSmallBalances">
          <q-icon name="expand_more" class="chevron" :class="{ open: showSmallBalances }" />
          {{ t('portfolio.smallBalances', { count: smallAssetRows.length }) }}
        </button>
        <div v-if="showSmallBalances" class="asset-list">
          <div v-for="{ asset } in smallAssetRows" :key="asset.category ?? 'bch'" class="asset-row">
            <span class="dot" :style="{ color: otherColor }"></span>
            <TokenIcon
              v-if="asset.category"
              :token-id="asset.category"
              :icon-url="!settingsStore.disableTokenIcons ? store.tokenIconUrl(asset.category) : undefined"
              :size="32"
            />
            <div class="asset-name">
              <div>{{ asset.name }}</div>
              <div class="sub">{{ asset.amountDisplay }} {{ asset.symbol }}</div>
            </div>
            <div class="asset-value">
              <div>{{ formatBchValue(asset.bchValue) }}</div>
              <div class="sub">{{ formatShare(assetShare(asset.bchValue)) }}</div>
            </div>
          </div>
        </div>
      </template>

      <template v-if="assets.unpriced.length">
        <button type="button" class="plain-button section-label collapsible" :aria-expanded="showUnpriced" @click="showUnpriced = !showUnpriced">
          <q-icon name="expand_more" class="chevron" :class="{ open: showUnpriced }" />
          {{ t('portfolio.noPriceData', { count: assets.unpriced.length }) }}
        </button>
        <div v-if="showUnpriced" class="asset-list">
          <div v-for="asset in assets.unpriced" :key="asset.category" class="asset-row">
            <span class="dot"></span>
            <TokenIcon
              :token-id="asset.category"
              :icon-url="!settingsStore.disableTokenIcons ? store.tokenIconUrl(asset.category) : undefined"
              :size="32"
            />
            <div class="asset-name">
              <div>{{ asset.name }}</div>
              <div class="sub">{{ asset.amountDisplay }} {{ asset.symbol }}</div>
            </div>
            <div class="asset-value"></div>
          </div>
        </div>
      </template>

      <div v-if="!announcedAssetsLoading && portfolioStore.announcedAssetsError" class="section-label">
        {{ portfolioStore.announcedAssetsError }}
      </div>

      <div v-if="checkingTapswapListings" class="section-label">
        {{ t('portfolio.checkingTapswapListings') }} <q-spinner-dots size="1.2em" />
      </div>

      <template v-if="tapswapRows.length">
        <div class="section-label">
          <button type="button" class="plain-button" :aria-expanded="showTapswapListings" @click="showTapswapListings = !showTapswapListings">
            <q-icon name="expand_more" class="chevron" :class="{ open: showTapswapListings }" />
            {{ t('portfolio.tapswapListings', { count: tapswapRows.length }) }}
          </button>
          <InfoPopup>
            <div style="max-width: 260px;">{{ t('portfolio.tapswapInfo') }}</div>
          </InfoPopup>
        </div>
        <div v-if="showTapswapListings" class="asset-list">
          <div v-for="row in tapswapRows" :key="row.id" class="asset-row">
            <span class="dot"></span>
            <TokenIcon
              :token-id="row.category"
              :icon-url="!settingsStore.disableTokenIcons ? row.iconUrl : undefined"
              :size="32"
            />
            <div class="asset-name">
              <div>{{ row.name }}</div>
              <div v-if="row.detailDisplay" class="sub">{{ row.detailDisplay }}</div>
              <div class="sub">{{ t('portfolio.askingPrice') }}: {{ row.priceDisplay }}</div>
            </div>
            <div class="asset-value"></div>
          </div>
          <i18n-t keypath="portfolio.manageListings" tag="div" class="manage-listings-note">
            <template #link>
              <a href="https://tapswap.cash" target="_blank" rel="noopener" class="manage-listings-link">TapSwap.cash</a>
            </template>
          </i18n-t>
        </div>
      </template>

    </template>
  </fieldset>
</template>

<style scoped>
.top-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 15px;
}

.unit-toggle {
  display: flex;
  border: 1px solid var(--color-lightGrey);
  border-radius: 999px;
  overflow: hidden;
}
/* unselected segments need a raised surface on the black background */
body.dark .unit-toggle button:not(.active) {
  background-color: var(--bg-secondary-color);
}
.unit-toggle button {
  margin: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  padding: 4px 14px;
  font-size: 0.9em;
  color: var(--font-color);
  cursor: pointer;
}
.unit-toggle button.active {
  background-color: var(--color-primary);
  color: white;
}
.unit-toggle button:disabled {
  opacity: 0.4;
  cursor: default;
}

.page-description {
  text-align: center;
  margin-bottom: 15px;
}
.page-note {
  text-align: center;
  color: grey;
  margin: 20px 0;
}

.donut-wrap {
  position: relative;
  width: min(261px, 70vw);
  margin: 10px auto 20px;
}
.donut-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}
.donut-center-label {
  font-size: 0.85em;
  color: grey;
}
.donut-center-amount {
  font-size: 1.6em;
  font-weight: 600;
  line-height: 1.3;
}
.donut-center-amount.long {
  font-size: 1.25em;
}

/* The other slices dim under a hovered one. Not a slice that grows: its edge would move out from
   under the pointer, and it would flicker between hovered and not. */
.donut-wrap svg path {
  transition: opacity 0.15s;
}
.donut-wrap svg:has(path.hovered) path:not(.hovered) {
  opacity: 0.45;
}

/* cursor-following tooltip, styled like the app's info popups */
.chart-tooltip {
  position: absolute;
  transform: translate(-50%, calc(-100% - 12px));
  background: #2d2d33;
  color: #f5f5f5;
  font-size: 13px;
  padding: 6px 12px;
  border-radius: 6px;
  white-space: nowrap;
  pointer-events: none;
  z-index: 10;
}
.chart-tooltip-title {
  font-weight: 600;
}
.chart-tooltip-dot {
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  margin-right: 4px;
}

.include-staking {
  text-align: center;
  margin-bottom: 15px;
}

.asset-list {
  max-width: 40rem;
  margin: 0 auto;
}
/* :deep() so the shared row styling also reaches rows rendered by loanKeyItem */
.asset-list :deep(.asset-row) {
  display: grid;
  grid-template-columns: 12px 32px 1fr auto;
  gap: 12px;
  align-items: center;
  padding: 8px 0;
  border-bottom: 1px solid rgba(128, 128, 128, 0.15);
}
.asset-list > .asset-row:last-child,
.asset-list > .asset-entry:last-child > .entry-rows > .asset-row:last-child,
.asset-list > .asset-entry:last-child > .group-header.folded {
  border-bottom: none;
}
/* the positions of one kind under their header: set in from it, along a line in the kind's color
   that starts under the header's dot */
.group-header {
  width: 100%;
  cursor: pointer;
  user-select: none;
}
.group-header .asset-name > span,
.group-header .asset-value > span {
  display: block;
}
.group-chevron {
  opacity: 0.6;
}
.group-rows {
  margin-left: 5px;
  padding-left: 15px;
  border-left: 2px solid transparent;
}
.asset-list :deep(.dot) {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background-color: currentColor;
  color: transparent;
}
.bch-icon {
  width: 32px;
  height: 32px;
}
.asset-list :deep(.asset-name) {
  min-width: 0;
  overflow-wrap: anywhere;
}
.asset-list :deep(.asset-value) {
  text-align: right;
  white-space: nowrap;
}
.asset-list :deep(.sub) {
  font-size: 0.85em;
  color: grey;
}
.section-label {
  max-width: 40rem;
  margin: 20px auto 5px;
  font-size: 0.85em;
  color: grey;
}
.manage-listings-note {
  text-align: center;
  color: grey;
  font-size: 14px;
  margin-top: 15px;
}
.manage-listings-link {
  color: var(--color-primary);
  text-decoration: none;
}
.manage-listings-link:hover {
  text-decoration: underline;
}
.section-label.collapsible {
  display: block;
  width: 100%;
  cursor: pointer;
  user-select: none;
}
.chevron {
  transform: rotate(-90deg);
  transition: transform 0.2s;
  vertical-align: -0.2em;
}
.chevron.open {
  transform: rotate(0deg);
}

</style>
