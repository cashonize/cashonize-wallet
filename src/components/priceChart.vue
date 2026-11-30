<script setup lang="ts">
  // The BCH price over a day to a year, read-only. The series is CoinGecko's whichever exchange
  // rate provider is set, so the price here can differ a little from the rate the balance uses.
  import { computed, ref, watch, onActivated, onDeactivated } from 'vue'
  import { useI18n } from 'vue-i18n'
  import BackRow from 'src/components/general/BackRow.vue'
  import { useStore } from 'src/stores/store'
  import { useSettingsStore } from 'src/stores/settingsStore'
  import { CurrencyShortNames } from 'src/interfaces/interfaces'
  import { formatFiatAmount, formatTimestamp, formatRelativeTime } from 'src/utils/utils'
  import { formatDecimal } from 'src/utils/numberFormat'
  import { lineChartSize, lineChartCoordinates, linePath, areaPath, nearestIndex } from 'src/utils/lineChart'
  import {
    priceRanges, fetchPriceHistory, cachedPriceHistory, PRICE_HISTORY_TTL_MS,
    type PriceRange, type PriceHistory,
  } from 'src/utils/priceHistory'

  const store = useStore()
  const settingsStore = useSettingsStore()
  const { t } = useI18n()

  const range = ref<PriceRange>('1M');
  const history = ref<PriceHistory | undefined>(undefined);
  const loading = ref(false);
  const failed = ref(false);

  // A series that arrives after the range or the currency changed again is dropped
  let latestLoad = 0;
  async function loadHistory() {
    const load = ++latestLoad;
    const currency = settingsStore.currency;
    // a failed update keeps the last series on screen, marked as stale
    history.value = cachedPriceHistory(currency, range.value);
    loading.value = true;
    try {
      const fetched = await fetchPriceHistory(currency, range.value);
      if (load !== latestLoad) return;
      history.value = fetched;
      failed.value = false;
    } catch (error) {
      if (load !== latestLoad) return;
      console.error("Failed to fetch price history:", error);
      failed.value = true;
    } finally {
      if (load === latestLoad) loading.value = false;
    }
  }

  // the view is kept alive, so it fetches only while it is the one shown
  let refreshing: ReturnType<typeof setInterval> | undefined;
  let active = false;
  onActivated(() => {
    active = true;
    void loadHistory();
    refreshing = setInterval(() => void loadHistory(), PRICE_HISTORY_TTL_MS);
  });
  onDeactivated(() => {
    active = false;
    clearInterval(refreshing);
    hoveredIndex.value = undefined;
  });
  watch([range, () => settingsStore.currency], () => {
    hoveredIndex.value = undefined;
    if (active) void loadHistory();
  });

  const points = computed(() => history.value?.points ?? []);
  const coordinates = computed(() => lineChartCoordinates(points.value));
  const line = computed(() => linePath(coordinates.value));
  const area = computed(() => areaPath(coordinates.value));

  const hoveredIndex = ref<number | undefined>(undefined);
  function onPointerMove(event: PointerEvent) {
    if (!coordinates.value.length) return;
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const share = Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1);
    hoveredIndex.value = nearestIndex(coordinates.value, share * lineChartSize);
  }
  const hoveredPoint = computed(() => hoveredIndex.value === undefined ? undefined : points.value[hoveredIndex.value]);
  const marker = computed(() => {
    const coordinate = hoveredIndex.value === undefined ? undefined : coordinates.value[hoveredIndex.value];
    if (!coordinate) return undefined;
    return { left: `${coordinate.x / lineChartSize * 100}%`, top: `${coordinate.y / lineChartSize * 100}%` };
  });

  // The headline follows the pointer: the price there, and the change from the start up to it
  const shownPoint = computed(() => hoveredPoint.value ?? points.value.at(-1));
  const formatPrice = (price: number) => formatFiatAmount(price, settingsStore.currency);
  const change = computed(() => {
    const first = points.value[0];
    if (!first || !shownPoint.value) return undefined;
    return shownPoint.value.price / first.price - 1;
  });
  const changeText = computed(() => {
    if (change.value === undefined) return '';
    return formatDecimal(change.value, { style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero' });
  });
  const direction = computed(() => {
    const first = points.value[0], last = points.value.at(-1);
    if (!first || !last || last.price === first.price) return 'flat';
    return last.price > first.price ? 'up' : 'down';
  });
  const changeDirection = computed(() => {
    if (!change.value) return 'flat';
    return change.value > 0 ? 'up' : 'down';
  });

  const lowHigh = computed(() => {
    if (!points.value.length) return undefined;
    const prices = points.value.map(point => point.price);
    return { low: Math.min(...prices), high: Math.max(...prices) };
  });

  // the year is daily points, where a time of day says nothing
  const formatPointTime = (time: number) =>
    formatTimestamp(Math.floor(time / 1000), settingsStore.dateFormat, range.value === '1Y');
  const shownTime = computed(() => {
    if (hoveredPoint.value) return formatPointTime(hoveredPoint.value.time);
    return t(`priceChart.rangeLabels.${range.value}`);
  });

  const staleSince = computed(() => {
    if (!failed.value || !history.value) return undefined;
    return formatRelativeTime(Math.floor(history.value.fetchedAt / 1000));
  });

  const chartLabel = computed(() => {
    const first = points.value[0], last = points.value.at(-1);
    if (!first || !last) return t('priceChart.title');
    return t('priceChart.chartLabel', {
      range: t(`priceChart.rangeLabels.${range.value}`), from: formatPrice(first.price), to: formatPrice(last.price),
    });
  });
</script>

<template>
  <fieldset class="item" style="padding-bottom: 20px;">
    <legend>{{ t('priceChart.title') }}</legend>
    <BackRow @click="store.goBack()" />

    <div class="priceHeader">
      <div>
        <div class="priceNow">
          <template v-if="shownPoint">{{ formatPrice(shownPoint.price) }}</template>
          <template v-else>&nbsp;</template>
        </div>
        <div class="priceChange">
          <span v-if="shownPoint" :class="changeDirection">{{ changeText }}</span>
          <span class="description">{{ shownTime }}</span>
        </div>
      </div>
      <div class="type-filter">
        <button
          v-for="option in priceRanges" :key="option" type="button"
          :class="{ active: range === option }" :aria-pressed="range === option"
          :aria-label="t(`priceChart.rangeLabels.${option}`)" @click="range = option"
        >
          {{ t(`priceChart.ranges.${option}`) }}
        </button>
      </div>
    </div>

    <div
      class="chartWrap" :class="[direction, { stale: failed, refreshing: loading && points.length }]"
      @pointermove="onPointerMove" @pointerdown="onPointerMove" @pointerleave="hoveredIndex = undefined"
      @pointercancel="hoveredIndex = undefined"
    >
      <svg
        v-if="points.length" :viewBox="`0 0 ${lineChartSize} ${lineChartSize}`" preserveAspectRatio="none"
        role="img" :aria-label="chartLabel"
      >
        <defs>
          <linearGradient id="priceChartFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="currentColor" stop-opacity="0.28" />
            <stop offset="1" stop-color="currentColor" stop-opacity="0" />
          </linearGradient>
        </defs>
        <path :d="area" fill="url(#priceChartFill)" />
        <path :d="line" class="chartLine" />
      </svg>
      <template v-if="marker">
        <div class="chartCrosshair" :style="{ left: marker.left }"></div>
        <div class="chartMarker" :style="marker"></div>
      </template>
      <div v-if="!points.length" class="chartEmpty">
        <template v-if="failed">
          <div>{{ t('priceChart.failed') }}</div>
          <button type="button" class="plain-button action-link" :disabled="loading" @click="loadHistory()">
            {{ t('priceChart.retry') }}
          </button>
        </template>
        <div v-else class="description">{{ t('priceChart.loading') }}</div>
      </div>
    </div>

    <div v-if="points.length" class="chartAxis description">
      <span>{{ formatPointTime(points[0]!.time) }}</span>
      <span>{{ formatPointTime(points.at(-1)!.time) }}</span>
    </div>

    <dl v-if="lowHigh" class="priceStats">
      <dt>{{ t('priceChart.low') }}</dt>
      <dd>{{ formatPrice(lowHigh.low) }}</dd>
      <dt>{{ t('priceChart.high') }}</dt>
      <dd>{{ formatPrice(lowHigh.high) }}</dd>
    </dl>

    <div v-if="staleSince" class="warning-box" style="margin-top: 14px;">
      {{ t('priceChart.failed') }} {{ t('priceChart.staleSince', { age: staleSince }) }}
    </div>

    <div class="description" style="margin-top: 14px; font-size: smaller;">
      {{ t('priceChart.source', { currency: CurrencyShortNames[settingsStore.currency] }) }}
    </div>
  </fieldset>
</template>

<style scoped>
.priceHeader {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.priceNow {
  font-size: 2em;
  font-weight: 600;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}
.priceChange {
  display: flex;
  gap: 8px;
  font-variant-numeric: tabular-nums;
}
.up {
  color: var(--color-primary);
}
.down {
  color: var(--color-error);
}
.flat {
  color: var(--color-grey);
}
.type-filter button {
  padding: 4px 14px;
}

.chartWrap {
  position: relative;
  height: 240px;
  /* a finger moving sideways reads the chart, moving up or down scrolls the page */
  touch-action: pan-y;
  cursor: crosshair;
  transition: opacity 0.2s;
}
.chartWrap.stale,
.chartWrap.refreshing {
  opacity: 0.55;
}
.chartWrap svg {
  display: block;
  width: 100%;
  height: 100%;
}
.chartLine {
  fill: none;
  stroke: currentColor;
  stroke-width: 2px;
  stroke-linejoin: round;
  stroke-linecap: round;
  /* the svg is stretched to its box, the line keeps its width */
  vector-effect: non-scaling-stroke;
}
.chartCrosshair {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--surface-line-strong);
  pointer-events: none;
}
.chartMarker {
  position: absolute;
  width: 10px;
  height: 10px;
  margin: -5px 0 0 -5px;
  border-radius: 50%;
  background: currentColor;
  border: 2px solid var(--bg-color);
  pointer-events: none;
}
.chartEmpty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--font-color);
  cursor: default;
}
.chartAxis {
  display: flex;
  justify-content: space-between;
  margin-top: 4px;
  font-size: smaller;
}
.priceStats {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 14px;
  margin: 14px 0 0;
  font-variant-numeric: tabular-nums;
}
.priceStats dt {
  color: var(--color-grey);
  font-weight: normal;
}
.priceStats dd {
  margin: 0;
}
</style>
