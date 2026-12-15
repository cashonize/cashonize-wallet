// Adapted from Selene Wallet. See LICENSE-Selene.
import {
  getDustThreshold,
  type Output,
} from "@bitauth/libauth";

import type { PoolTrade } from "./CauldronTypes";
import {
  cauldronFeeLockingBytecode,
  cauldronServiceFee,
} from "./CauldronV0Template";
import {
  poolUnlock,
  protocolOutput,
  retainedFee,
} from "./GuanacoPools";
import { hexToBin, type Input } from "@bitauth/libauth";
const DUST_RELAY_FEE = 1000n;
type TransactionAssemblyInput = { input: Input; sourceOutput: Output };
export function getCauldronFeeOutput(
  poolTrades: Array<PoolTrade>
): Output | null {
  const tradedSats = poolTrades
    .filter((trade) => trade.pool.version === "0")
    .reduce(
      (sum, trade) =>
        sum + (trade.supply_token_id === "BCH" ? trade.supply : trade.demand),
      0n
    );
  const valueSatoshis = cauldronServiceFee(tradedSats);
  return valueSatoshis > 0n
    ? { lockingBytecode: cauldronFeeLockingBytecode, valueSatoshis }
    : null;
}

export function getTradeServiceFee(entries: PoolTrade[]) {
  return (
    (getCauldronFeeOutput(entries)?.valueSatoshis ?? 0n) +
    entries.reduce(
      (sum, leg) =>
        sum +
        (leg.pool.version === "guanaco-v1"
          ? protocolOutput(
              leg.pool,
              leg.supply_token_id === "BCH" ? leg.supply : leg.demand
            ).valueSatoshis
          : 0n),
      0n
    )
  );
}

export function buildPoolLegs(poolTrades: PoolTrade[]) {
  const poolInputs: Array<TransactionAssemblyInput> = [];
  const poolOutputs: Array<Output> = [];

  const protocolOutputs: Output[] = [];
  // A v1 pool at input i requires its fee output at output count - 1 - i.
  const orderedTrades = [
    ...poolTrades.filter((t) => t.pool.version === "guanaco-v1"),
    ...poolTrades.filter((t) => t.pool.version === "0"),
  ];
  orderedTrades.forEach((trade) => {
    const { pool } = trade;
    const tokenId = pool.output.token.token_id;

    if (trade.supply <= 0n || trade.demand <= 0n || trade.trade_fee < 0n) {
      throw new Error("pool trade amounts are invalid");
    }
    if (
      trade.supply_token_id === "BCH"
        ? trade.demand_token_id !== tokenId
        : trade.supply_token_id !== tokenId || trade.demand_token_id !== "BCH"
    ) {
      throw new Error(
        "pool trade token category does not match its pool"
      );
    }

    const initialBch = pool.output.amount;
    const initialTokens = pool.output.token.amount;
    const nextBch =
      initialBch +
      (trade.supply_token_id === "BCH" ? trade.supply : -trade.demand);
    const nextTokens =
      initialTokens +
      (trade.supply_token_id === "BCH" ? -trade.demand : trade.supply);
    const invariant = initialBch * initialTokens;
    const delta =
      nextBch > initialBch ? nextBch - initialBch : initialBch - nextBch;
    if (pool.version === "guanaco-v1") {
      if (trade.trade_fee !== retainedFee(pool, delta)) {
        throw new Error("Invalid Guanaco pool fee");
      }
      protocolOutputs.push(protocolOutput(pool, delta));
    }
    const effectiveNextBch = nextBch - trade.trade_fee;

    if (
      nextBch < 1n ||
      nextTokens < 1n ||
      effectiveNextBch * nextTokens < invariant
    ) {
      throw new Error(
        "pool trade does not preserve the Cauldron invariant"
      );
    }

    const category = hexToBin(tokenId);
    const poolOutput: Output = {
      lockingBytecode: pool.output.locking_bytecode,
      valueSatoshis: nextBch,
      token: { category, amount: nextTokens },
    };
    // Withdrawing one more satoshi can cross a fee boundary. Test the fee
    // of that alternative output, and retain the pool's required dust value.
    const reducedBchDelta = nextBch - 1n - initialBch;
    const reducedBchFee = retainedFee(
      pool,
      reducedBchDelta < 0n ? -reducedBchDelta : reducedBchDelta
    );
    if (
      (nextBch > getDustThreshold(poolOutput, DUST_RELAY_FEE) &&
        (nextBch - 1n - reducedBchFee) * nextTokens >= invariant) ||
      effectiveNextBch * (nextTokens - 1n) >= invariant
    ) {
      throw new Error(
        "pool trade leaves avoidable value in the pool"
      );
    }

    const sourceOutput: Output = {
      lockingBytecode: pool.output.locking_bytecode,
      valueSatoshis: initialBch,
      token: { category, amount: initialTokens },
    };
    const unlockingBytecode = poolUnlock(pool);

    poolInputs.push({
      input: {
        outpointTransactionHash: pool.outpoint.txhash,
        outpointIndex: pool.outpoint.index,
        sequenceNumber: 0,
        unlockingBytecode,
      },
      sourceOutput,
    });
    poolOutputs.push(poolOutput);
  });

  return {poolInputs, poolOutputs, protocolOutputs: protocolOutputs.reverse(), feeOutput: getCauldronFeeOutput(poolTrades)};
}
