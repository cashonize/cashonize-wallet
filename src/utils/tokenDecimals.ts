// The decimals of every token whose metadata has loaded, per network and for all wallets, standing in
// when a later lookup comes back without them (docs/token-metadata.md)

import type { BcmrTokenMetadata } from "src/interfaces/interfaces";
import type { MetadataLookup } from "src/stores/storeUtils";
import type { AppNetwork } from "src/utils/wallet/networks";
import { isQuotaExceededError } from "src/utils/errorHandling";

const storageKey = (network: AppNetwork) => `tokenDecimals-${network}`;

export function loadRememberedDecimals(network: AppNetwork): Record<string, number> {
  try {
    const stored = localStorage.getItem(storageKey(network));
    return stored ? JSON.parse(stored) as Record<string, number> : {};
  } catch {
    return {};
  }
}

// Another tab may have remembered tokens since this one loaded, so the stored copy is read again
// and only these entries change. Returns the merged copy.
export function rememberDecimals(network: AppNetwork, entries: Record<string, number>): Record<string, number> {
  const merged = { ...loadRememberedDecimals(network), ...entries };
  try {
    localStorage.setItem(storageKey(network), JSON.stringify(merged));
  } catch (error) {
    // a full localStorage keeps them for this session only
    if (!isQuotaExceededError(error)) throw error;
  }
  return merged;
}

// What a typed amount of the token is read with, undefined when that is not known
export function resolveTokenDecimals(
  category: string,
  registries: Record<string, BcmrTokenMetadata>,
  remembered: Record<string, number>,
  lookup: MetadataLookup | undefined,
): number | undefined {
  const metadata = registries[category];
  if (metadata) return metadata.token.decimals ?? 0;
  const known = remembered[category];
  if (known !== undefined) return known;
  if (lookup === 'none') return 0;
  return undefined;
}
