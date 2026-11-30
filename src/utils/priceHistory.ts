// The BCH price over time. Always CoinGecko, the only exchange rate provider of the settings that
// serves a history without an API key: 365 days back at most, at an interval it picks itself.
import { PriceHistorySchema } from "src/utils/zodValidation";
import type { Currency } from "src/interfaces/interfaces";

const COINGECKO_MARKET_CHART_API = "https://api.coingecko.com/api/v3/coins/bitcoin-cash/market_chart";
const PRICE_HISTORY_TIMEOUT_MS = 15_000;
export const PRICE_HISTORY_TTL_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// The keyless tier allows only a handful of calls a minute per IP, shared with the exchange rate,
// so the week is cut from the month's series (both hourly) rather than fetched.
const rangeSources = {
  "1D": { fetchDays: 1, days: 1 },
  "1W": { fetchDays: 30, days: 7 },
  "1M": { fetchDays: 30, days: 30 },
  "1Y": { fetchDays: 365, days: 365 },
} as const;
export type PriceRange = keyof typeof rangeSources;
export const priceRanges = Object.keys(rangeSources) as PriceRange[];

export interface PricePoint { time: number, price: number } // time in milliseconds
export interface PriceHistory { points: PricePoint[], fetchedAt: number }

export class PriceHistoryError extends Error {}

const cache = new Map<string, PriceHistory>();

// however old, for showing while a newer one is fetched or fails
export function cachedPriceHistory(currency: Currency, range: PriceRange): PriceHistory | undefined {
  const { fetchDays, days } = rangeSources[range];
  const fetched = cache.get(`${currency}:${fetchDays}`);
  const last = fetched?.points.at(-1);
  if (!fetched || !last || fetchDays === days) return fetched;
  const start = last.time - days * DAY_MS;
  return { ...fetched, points: fetched.points.filter(point => point.time >= start) };
}

export async function fetchPriceHistory(currency: Currency, range: PriceRange): Promise<PriceHistory> {
  const { fetchDays } = rangeSources[range];
  const cached = cache.get(`${currency}:${fetchDays}`);
  if (cached && Date.now() - cached.fetchedAt < PRICE_HISTORY_TTL_MS) return cachedPriceHistory(currency, range)!;

  const url = `${COINGECKO_MARKET_CHART_API}?vs_currency=${currency}&days=${fetchDays}`;
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(PRICE_HISTORY_TIMEOUT_MS) });
  } catch (error) {
    // also what a rate limit looks like in a browser: the 429 carries no CORS header
    throw new PriceHistoryError("Price history request failed", { cause: error });
  }
  if (!response.ok) throw new PriceHistoryError(`Price history request failed: ${response.status}`);

  let json: unknown;
  try {
    json = await response.json();
  } catch (error) {
    throw new PriceHistoryError("Price history response is not JSON", { cause: error });
  }
  const parseResult = PriceHistorySchema.safeParse(json);
  if (!parseResult.success) throw new PriceHistoryError(`Price history validation error: ${parseResult.error.message}`);

  const points = parseResult.data.prices.map(([time, price]) => ({ time, price }));
  cache.set(`${currency}:${fetchDays}`, { points, fetchedAt: Date.now() });
  return cachedPriceHistory(currency, range)!;
}
