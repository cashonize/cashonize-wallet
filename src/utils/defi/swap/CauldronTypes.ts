// Adapted from Selene Wallet. See LICENSE-Selene.
import type { PoolV0Parameters } from "./CauldronV0Template";



export type Fraction = { numerator: bigint; denominator: bigint };

export type TradeSummary = {
  demand: bigint;
  supply: bigint;
  trade_fee: bigint;
  rate: Fraction;
};

export type PoolV0 = {
  version: "0";
  parameters: PoolV0Parameters;
  outpoint: { txhash: Uint8Array; index: number };
  output: {
    locking_bytecode: Uint8Array;
    amount: bigint;
    token: { token_id: string; amount: bigint };
  };
};

export type LiquidityPool =
  | PoolV0
  | (Omit<PoolV0, "version"> & { version: "guanaco-v1"; feeLevel: number });

export type PoolTrade = {
  pool: LiquidityPool;
  demand_token_id: string;
  supply_token_id: string;
  demand: bigint;
  supply: bigint;
  trade_fee: bigint;
};

export type TradeResult = { entries: PoolTrade[]; summary: TradeSummary };

export type CauldronTradeRequest = {
  amount: bigint;
  demandCategory: string;
  supplyCategory: string;
  target: "supply" | "demand";
};
