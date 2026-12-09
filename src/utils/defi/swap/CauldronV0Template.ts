// Adapted from Selene Wallet. See LICENSE-Selene.
import {
  assertSuccess,
  cashAddressToLockingBytecode,
  getDustThreshold,
  importWalletTemplate,
  type WalletTemplate,
  walletTemplateToCompilerBCH,
} from "@bitauth/libauth";

const DUST_RELAY_FEE = 1000n;

export const cauldronFeeLockingBytecode = assertSuccess(
  cashAddressToLockingBytecode(
    "bitcoincash:qrg92twmfsqt6wj3lp39yfavjh5x2lza9sxzwrw9v2"
  )
).bytecode;
const cauldronFeeDust = getDustThreshold(
  { lockingBytecode: cauldronFeeLockingBytecode, valueSatoshis: 0n },
  DUST_RELAY_FEE
);

export function cauldronServiceFee(volume: bigint) {
  const fee = (volume * 3n) / 1000n;
  return fee >= cauldronFeeDust ? fee : 0n;
}

export type PoolV0Parameters = { withdraw_pubkey_hash: Uint8Array };

export const POOL_V0_FEE_NUMERATOR = 3n;
export const POOL_V0_FEE_DENOMINATOR = 1000n;

export const getPoolV0Fee = (amount: bigint) =>
  (amount * POOL_V0_FEE_NUMERATOR) / POOL_V0_FEE_DENOMINATOR;

export const cauldronV0Template: WalletTemplate = {
  $schema: "https://libauth.org/schemas/wallet-template-v0.schema.json",
  name: "Cauldron V0",
  description:
    "Cauldron V0 constant-product micro-pool contract from the Riften Labs whitepaper.",
  supported: ["BCH_2023_05"],
  entities: {
    owner: {
      name: "Pool Owner",
      scripts: ["lock", "trade", "withdraw"],
      variables: {
        key: { name: "Owner Key", type: "Key" },
        withdraw_public_key_hash: {
          name: "Withdrawal Public Key Hash",
          type: "AddressData",
        },
      },
    },
  },
  scripts: {
    lock: {
      name: "Cauldron V0 Pool",
      lockingType: "p2sh32",
      script: `
        OP_DEPTH
        OP_IF
          OP_DUP
          OP_HASH160
          <withdraw_public_key_hash>
          OP_EQUALVERIFY
          OP_CHECKSIG
        OP_ELSE
          OP_INPUTINDEX
          OP_OUTPUTTOKENCATEGORY
          OP_INPUTINDEX
          OP_UTXOTOKENCATEGORY
          OP_EQUALVERIFY

          OP_TXVERSION
          <2>
          OP_EQUALVERIFY

          OP_INPUTINDEX
          OP_OUTPUTBYTECODE
          OP_INPUTINDEX
          OP_UTXOBYTECODE
          OP_EQUALVERIFY

          OP_INPUTINDEX
          OP_UTXOVALUE
          OP_INPUTINDEX
          OP_UTXOTOKENAMOUNT
          OP_MUL

          OP_INPUTINDEX
          OP_UTXOVALUE
          OP_INPUTINDEX
          OP_OUTPUTVALUE
          OP_SUB
          OP_ABS
          <${POOL_V0_FEE_NUMERATOR}>
          OP_MUL
          <${POOL_V0_FEE_DENOMINATOR}>
          OP_DIV

          OP_INPUTINDEX
          OP_OUTPUTVALUE
          OP_SWAP
          OP_SUB
          OP_INPUTINDEX
          OP_OUTPUTTOKENAMOUNT
          OP_MUL

          OP_SWAP
          OP_GREATERTHANOREQUAL
        OP_ENDIF
      `,
    },
    trade: {
      name: "Trade",
      script: "",
      unlocks: "lock",
    },
    withdraw: {
      name: "Withdraw",
      script: `
        <key.schnorr_signature.all_outputs>
        <key.public_key>
      `,
      unlocks: "lock",
    },
  },
};

export const cauldronV0Compiler = walletTemplateToCompilerBCH(
  assertSuccess(importWalletTemplate(cauldronV0Template))
);

export function buildPoolV0UnlockingBytecode({
  withdraw_pubkey_hash: withdrawPublicKeyHash,
}: PoolV0Parameters) {
  if (withdrawPublicKeyHash.length !== 20) {
    throw new Error("Pool withdraw public key hash must be 20 bytes");
  }
  const result = cauldronV0Compiler.generateBytecode({
    data: { bytecode: { withdraw_public_key_hash: withdrawPublicKeyHash } },
    scriptId: "trade",
  });
  if (!result.success) {
    throw new Error(`Failed to compile Cauldron V0 trade: ${result.errors.map(error => error.error).join(', ')}`);
  }
  return result.bytecode;
}

export function generatePoolV0LockingBytecode({
  withdraw_pubkey_hash: withdrawPublicKeyHash,
}: PoolV0Parameters) {
  if (withdrawPublicKeyHash.length !== 20) {
    throw new Error("Pool withdraw public key hash must be 20 bytes");
  }
  const result = cauldronV0Compiler.generateBytecode({
    data: { bytecode: { withdraw_public_key_hash: withdrawPublicKeyHash } },
    scriptId: "lock",
  });
  if (!result.success) {
    throw new Error(`Failed to compile Cauldron V0 pool: ${result.errors.map(error => error.error).join(', ')}`);
  }
  return result.bytecode;
}
