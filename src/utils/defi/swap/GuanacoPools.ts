// Adapted from Selene Wallet. See LICENSE-Selene.
import { encodeDataPush, getDustThreshold, sha256 } from "@bitauth/libauth";

import type { LiquidityPool } from "./CauldronTypes";
import {
  buildPoolV0UnlockingBytecode,
  getPoolV0Fee,
  generatePoolV0LockingBytecode,
} from "./CauldronV0Template";

import { binToHex, hexToBin } from "@bitauth/libauth";
import { readResponseBytes } from "./readResponseBytes";
const DUST_RELAY_FEE = 1000n;

// Public Guanaco v1 covenant, as revealed by mainnet transaction
// 61e06aa09b048be837defd17a774beff9fab9e82c5f94458d5a231f1ad8c2101.
const feeProgram = [
  "02102796",
  "559502102796",
  "539502e80396",
  "016496",
  "02e80396",
  "529502e80396",
  "559502e80396",
];
const basisPoints = [1n, 5n, 30n, 100n, 10n, 20n, 50n];
const treasury = "76a914748e3dffdc1ab726e8d7d8d381e56034871fe62388ac";

const treasuryScript = hexToBin(treasury);
const treasuryDust = getDustThreshold(
  { lockingBytecode: treasuryScript, valueSatoshis: 0n },
  DUST_RELAY_FEE
);

export function guanacoScript(owner: string, level: number) {
  if (
    typeof owner !== "string" ||
    !/^[a-f0-9]{40}$/.test(owner) ||
    !Number.isInteger(level) ||
    !feeProgram[level]
  ) {
    throw new Error("Invalid Guanaco covenant parameters");
  }
  // The four fragments respectively encode withdrawal, pool continuity, the
  // mirrored treasury output, and the LP constant-product check.
  return hexToBin(
    [
      "746376a914",
      owner,
      "88ac67c0d1c0ce88c25288c0cdc0c788c0c6c0cc9490",
      feeProgram[level],
      "765a96c48cc09476cc5279a269cd19",
      treasury,
      "8894c0c6c0d095c0cc527994c0d395a17768",
    ].join("")
  );
}

export function poolUnlock(pool: LiquidityPool) {
  return pool.version === "0"
    ? buildPoolV0UnlockingBytecode(pool.parameters)
    : encodeDataPush(
        guanacoScript(
          binToHex(pool.parameters.withdraw_pubkey_hash),
          pool.feeLevel
        )
      );
}

function totalFee(pool: LiquidityPool, sats: bigint) {
  return pool.version === "0"
    ? getPoolV0Fee(sats)
    : (sats * basisPoints[pool.feeLevel]!) / 10000n;
}
export function retainedFee(pool: LiquidityPool, sats: bigint) {
  const fee = totalFee(pool, sats);
  return pool.version === "0" ? fee : fee - fee / 10n;
}
export function maximumGuanacoWithdrawal(
  pool: Extract<LiquidityPool, { version: "guanaco-v1" }>,
  available: bigint
) {
  // LPs retain 9/10 of the tier fee. Integer rounding changes that fee by
  // less than one satoshi, so the exact maximum is at most one step away.
  const estimate =
    (available * 100000n) / (100000n + 9n * basisPoints[pool.feeLevel]!);
  if (estimate + retainedFee(pool, estimate) > available) {
    return estimate - 1n;
  }
  const next = estimate + 1n;
  return next + retainedFee(pool, next) <= available ? next : estimate;
}

export function protocolOutput(pool: LiquidityPool, sats: bigint) {
  const share = totalFee(pool, sats) / 10n;
  return {
    lockingBytecode: treasuryScript,
    valueSatoshis: share < treasuryDust ? treasuryDust : share,
  };
}

type ApiPool = {
  protocol: string;
  version: string;
  category: string;
  owner: string;
  feeLevel: number;
  txid: string;
  vout: number;
  lockingBytecode: string;
  satoshis: string;
  tokenAmount: string;
};
function parsePool(row: ApiPool, category?: string): LiquidityPool {
  if (
    !row ||
    !((row.protocol === "guanaco" && row.version === "v1") || (row.protocol === "cauldron" && row.version === "v0")) ||
    !/^[a-f0-9]{40}$/.test(row.owner) ||
    typeof row.category !== "string" ||
    !/^[a-f0-9]{64}$/.test(row.category) ||
    (category && row.category !== category) ||
    typeof row.txid !== "string" ||
    !/^[a-f0-9]{64}$/.test(row.txid) ||
    !Number.isInteger(row.vout) ||
    row.vout < 0 ||
    row.vout > 0xffffffff ||
    typeof row.satoshis !== "string" ||
    !/^[1-9][0-9]{0,15}$/.test(row.satoshis) ||
    BigInt(row.satoshis) > 2_100_000_000_000_000n ||
    typeof row.tokenAmount !== "string" ||
    !/^[1-9][0-9]{0,18}$/.test(row.tokenAmount) ||
    BigInt(row.tokenAmount) > 0x7fffffffffffffffn
  ) {
    throw new Error("Invalid Guanaco pool");
  }
  const lock = row.protocol === "guanaco"
    ? `aa20${binToHex(sha256.hash(sha256.hash(guanacoScript(row.owner, row.feeLevel))))}87`
    : binToHex(generatePoolV0LockingBytecode({ withdraw_pubkey_hash: hexToBin(row.owner) }));
  if (lock !== row.lockingBytecode) {
    throw new Error("Guanaco pool covenant mismatch");
  }
  return {
    ...(row.protocol === "guanaco" ? {version: "guanaco-v1" as const, feeLevel: row.feeLevel} : {version: "0" as const}),
    parameters: { withdraw_pubkey_hash: hexToBin(row.owner) },
    outpoint: { txhash: hexToBin(row.txid), index: row.vout },
    output: {
      locking_bytecode: hexToBin(lock),
      amount: BigInt(row.satoshis),
      token: { token_id: row.category, amount: BigInt(row.tokenAmount) },
    },
  };
}

export async function fetchSwapPools(category: string, protocol?: "guanaco") {
  const pools: LiquidityPool[] = [];
  const params = new URLSearchParams({ limit: "1000" });
  if (protocol) params.set("protocol", protocol);
  if (category) {
    params.set("category", category);
  }
  const seen = new Set<string>();
  let hasRestarted = false;
  let total: number | undefined;
  let bytesRemaining = 16 * 1024 * 1024;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    for (;;) {
      const response = await fetch(
        `https://api.guanaco.fi/v1/pools?${params}`,
        {
          signal: controller.signal,
          credentials: "omit",
          referrerPolicy: "no-referrer",
        }
      );
      if (response.status === 409 && !hasRestarted) {
        hasRestarted = true;
        pools.length = 0;
        seen.clear();
        total = undefined;
        params.delete("snapshot");
        params.delete("offset");
        // A changed snapshot must be read again from page zero.
        continue;
      }
      if (!response.ok) {
        throw new Error(`Guanaco pool request failed: ${response.status}`);
      }
      const bytes = await readResponseBytes(
        response,
        Math.min(bytesRemaining, 2 * 1024 * 1024)
      );
      bytesRemaining -= bytes.length;
      const page = JSON.parse(new TextDecoder().decode(bytes)) as { network: unknown; state: unknown; pools: ApiPool[]; offset: number; total: number; snapshot: string };
      if (
        page.network !== "mainnet" ||
        page.state !== "live" ||
        !Array.isArray(page.pools) ||
        page.pools.length > 1000 ||
        page.offset !== pools.length ||
        (total !== undefined && page.total !== total) ||
        !Number.isSafeInteger(page.total) ||
        page.total < page.offset + page.pools.length ||
        typeof page.snapshot !== "string" ||
        !page.snapshot.length ||
        page.snapshot.length > 256 ||
        (params.has("snapshot") && page.snapshot !== params.get("snapshot"))
      ) {
        throw new Error("Invalid Guanaco snapshot");
      }
      ({ total } = page);
      page.pools.forEach((row: ApiPool) => {
        const pool = parsePool(row, category);
        const id = `${row.txid}:${row.vout}`;
        if (seen.has(id)) {
          throw new Error("Duplicate Guanaco output");
        }
        seen.add(id);
        pools.push(pool);
      });
      if (pools.length === page.total) {
        return pools;
      }
      if (!page.pools.length) {
        throw new Error("Incomplete Guanaco snapshot");
      }
      params.set("snapshot", page.snapshot);
      params.set("offset", String(pools.length));
    }
  } finally {
    clearTimeout(timeout);
  }
}
