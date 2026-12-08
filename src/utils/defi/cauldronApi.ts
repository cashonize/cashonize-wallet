import { CauldronValueLockedSchema } from "../zodValidation";
import { cachedFetch, HttpStatusError } from "../cacheUtils";
import { mapConcurrent } from "../concurrency";
import { useSettingsStore } from "src/stores/settingsStore";
import type { AppNetwork } from "src/utils/wallet/networks";

// Minimum pool liquidity for a price to be used. Test network pools are orders of
// magnitude smaller than mainnet ones, so mainnet's 1 BCH would reject them all
const MIN_LIQUIDITY_SATS_MAINNET = 100_000_000; // 1 BCH
const MIN_LIQUIDITY_SATS_TEST_NETWORK = 1_000_000; // 0.01 tBCH
const CAULDRON_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const LOOKUP_CONCURRENCY = 10;
// When the indexer last said a token is not on Cauldron (404), by request URL. cachedFetch keeps
// only answers that are ok, and most tokens a wallet holds are not on Cauldron
const notOnCauldron = new Map<string, number>();

export interface CauldronPriceData {
  satoshis: number;
  tokenAmount: number;
  hasSufficientLiquidity: boolean;
}

// Whether the network has a Cauldron indexer set: by default mainnet and chipnet
export function cauldronAvailableOn(network: AppNetwork): boolean {
  return useSettingsStore().cauldronIndexer[network] !== "";
}

// Fetch prices for multiple tokens; none on a network without a Cauldron indexer
export async function fetchCauldronPrices(
  tokenIds: string[],
  network: AppNetwork
): Promise<Record<string, CauldronPriceData>> {
  const results: Record<string, CauldronPriceData> = {};
  if (!cauldronAvailableOn(network)) return results;
  const indexerUrl = useSettingsStore().cauldronIndexer[network];
  let minLiquiditySats = MIN_LIQUIDITY_SATS_TEST_NETWORK;
  if (network === 'mainnet') minLiquiditySats = MIN_LIQUIDITY_SATS_MAINNET;

  async function lookUpPrice(tokenId: string) {
    const url = `${indexerUrl}/cauldron/valuelocked/${tokenId}`;
    const notListedAt = notOnCauldron.get(url);
    if (notListedAt !== undefined && Date.now() - notListedAt < CAULDRON_CACHE_TTL_MS) return { tokenId, data: null };
    try {
      const response = await cachedFetch(url, CAULDRON_CACHE_TTL_MS);
      const json: unknown = await response.json();
      const parsed = CauldronValueLockedSchema.safeParse(json);
      if (!parsed.success) {
        console.error(`Cauldron validation error for ${tokenId}:`, parsed.error);
        return { tokenId, data: null };
      }
      return { tokenId, data: parsed.data };
    } catch (error) {
      if (error instanceof HttpStatusError && error.status === 404) {
        notOnCauldron.set(url, Date.now());
      } else {
        console.error(`Cauldron fetch error for ${tokenId}:`, error);
      }
      return { tokenId, data: null };
    }
  }

  const responses = await mapConcurrent(tokenIds, LOOKUP_CONCURRENCY, lookUpPrice);

  for (const { tokenId, data } of responses) {
    if (data) {
      results[tokenId] = {
        satoshis: data.satoshis,
        tokenAmount: data.token_amount,
        hasSufficientLiquidity: data.satoshis >= minLiquiditySats
      };
    }
  }

  return results;
}

// Calculate fiat value of user's fungible token holdings from Cauldron price data
// Clamps as a maximum to the pool's BCH amount to avoid overstating value due to limited liquidity
// Note: slippage/price impact is ignored as it varies with trade size
export function calculateTokenFiatValue(
  userAmount: bigint,
  poolInfo: CauldronPriceData,
  bchExchangeRate: number
): number | null {
  if (!poolInfo.hasSufficientLiquidity || poolInfo.tokenAmount === 0) return null;
  const poolPrice = poolInfo.satoshis / poolInfo.tokenAmount;
  const tokenBchValue = Number(userAmount) * poolPrice;

  const totalSats = Math.min(tokenBchValue, poolInfo.satoshis);
  const totalBch = totalSats / 1e8;
  const fiatValueTokens = totalBch * bchExchangeRate;
  return fiatValueTokens;
}
