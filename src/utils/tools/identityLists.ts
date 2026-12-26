// The lists the identities feature persists, all per wallet per network and all of them ids,
// categories or txids, in one localStorage shape, and the two maps keyed by category the update
// notices keep. Nothing here knows what an authchain is.

import { appNetworks, type AppNetwork } from "src/utils/wallet/networks";
type Network = AppNetwork;

const identityListKeys = {
  // identities the wallet follows, which is what gets resolved
  categories: 'identities',
  // what the user took off the list: a decision, so it is stored rather than re-derived, or the
  // automatic detection would put back on every open what the user just removed
  dismissed: 'dismissedIdentities',
  // listed by the wallet itself and not yet seen by the user, so a coin quietly becoming
  // unspendable is not the first they hear of it
  unseen: 'unseenIdentities',
  // the listed identities held elsewhere at the last complete resolve, so that one whose authhead
  // arrives while the app is closed is told as the arrival it is on the next open
  watched: 'watchedIdentities',
  // The outpoints of the AuthKeys this wallet holds, for the dapp signing check: it has to know them
  // before the open's resolve has answered, and through one that fails
  authKeys: 'identityAuthKeys',
  // one-off cleanups already run, by name, so a later re-add by hand is not undone at the next open
  cleanups: 'identityCleanups',
} as const;

// per category: the identity as last seen, and the updates not yet marked seen
const identityMapKeys = {
  baselines: 'identityBaselines',
  updates: 'identityUpdates',
} as const;

export type IdentityMap = keyof typeof identityMapKeys;

export type IdentityList = keyof typeof identityListKeys;

function listKey(list: IdentityList, network: Network, walletName: string): string {
  return `${identityListKeys[list]}-${network}-${walletName}`;
}

function readList(key: string): string[] {
  const stored = localStorage.getItem(key);
  if (!stored) return [];
  try {
    return JSON.parse(stored) as string[];
  } catch {
    return [];
  }
}

export function loadIdentityList(list: IdentityList, network: Network, walletName: string): string[] {
  return readList(listKey(list, network, walletName));
}

// Fresh read-modify-write throughout: another tab may have written since this one loaded, so every
// change re-reads and touches only the entries in hand. Returns the list for the caller's state.
export function addToIdentityList(
  list: IdentityList,
  network: Network,
  walletName: string,
  entries: string | string[],
): string[] {
  const key = listKey(list, network, walletName);
  const stored = readList(key);
  for (const entry of Array.isArray(entries) ? entries : [entries]) {
    if (!stored.includes(entry)) stored.push(entry);
  }
  localStorage.setItem(key, JSON.stringify(stored));
  return stored;
}

export function removeFromIdentityList(
  list: IdentityList,
  network: Network,
  walletName: string,
  entry: string,
): string[] {
  const key = listKey(list, network, walletName);
  const remaining = readList(key).filter(stored => stored !== entry);
  localStorage.setItem(key, JSON.stringify(remaining));
  return remaining;
}

// A list rewritten whole from one answer, rather than edited entry by entry
export function saveIdentityList(list: IdentityList, network: Network, walletName: string, entries: string[]): string[] {
  localStorage.setItem(listKey(list, network, walletName), JSON.stringify(entries));
  return entries;
}

export function clearIdentityList(list: IdentityList, network: Network, walletName: string) {
  localStorage.removeItem(listKey(list, network, walletName));
}

function mapKey(map: IdentityMap, network: Network, walletName: string): string {
  return `${identityMapKeys[map]}-${network}-${walletName}`;
}

function readMap<T>(key: string): Record<string, T> {
  const stored = localStorage.getItem(key);
  if (!stored) return {};
  try {
    return JSON.parse(stored) as Record<string, T>;
  } catch {
    return {};
  }
}

export function loadIdentityMap<T>(map: IdentityMap, network: Network, walletName: string): Record<string, T> {
  return readMap<T>(mapKey(map, network, walletName));
}

// The same fresh read-modify-write as the lists; an undefined entry is removed
export function updateIdentityMap<T>(
  map: IdentityMap,
  network: Network,
  walletName: string,
  changes: Record<string, T | undefined>,
): Record<string, T> {
  const key = mapKey(map, network, walletName);
  const stored = readMap<T>(key);
  for (const [category, value] of Object.entries(changes)) {
    if (value === undefined) delete stored[category];
    else stored[category] = value;
  }
  localStorage.setItem(key, JSON.stringify(stored));
  return stored;
}

// Every identity list and map on every network: a future wallet created under the same name must
// not inherit the old wallet's identities
export function removeIdentityData(walletName: string) {
  for (const network of appNetworks) {
    for (const list of Object.keys(identityListKeys) as IdentityList[]) {
      clearIdentityList(list, network, walletName);
    }
    for (const map of Object.keys(identityMapKeys) as IdentityMap[]) {
      localStorage.removeItem(mapKey(map, network, walletName));
    }
  }
}
