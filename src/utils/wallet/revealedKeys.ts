// Whether an address's public key is public. A P2PKH address commits to the hash of its key, and
// the key itself is in the first transaction that spends from the address: from then on the hash
// no longer shields the coins still on it or arriving later. Only spends in the address's own
// history are seen here, so "revealed" is certain and "not revealed" is not: a signed message, a
// pledge, a shared xpub or the same keys used elsewhere reveal a key without one.

import { binsAreEqual, binToHex, cashAddressToLockingBytecode, decodeTransaction, hexToBin } from "@bitauth/libauth";
import type { Utxo } from "@cashonize/bch-wallet-lib";

// What the address's history and its coins settle without reading a transaction, undefined where
// they do not. Every transaction of the history paid the address or spent from it, so one with no
// coin left here is a spend or paid a coin since spent. Where each still has a coin here, a spend
// takes two of them: the one that paid the spent coin and the one that spent it.
export function keyRevealedByCoins(historyTxids: string[], utxos: Utxo[]): boolean | undefined {
  const coinTxids = new Set(utxos.map(utxo => utxo.txid));
  if (historyTxids.some(txid => !coinTxids.has(txid))) return true;
  if (historyTxids.length < 2) return false;
  return undefined;
}

interface RawTransactionSource {
  getRawTransactions(hashes: string[]): Promise<Map<string, string>>;
}

// The undecided case of keyRevealedByCoins: whether one transaction of the address's history
// spends an output another one paid to the address
export async function spendsFromAddress(
  provider: RawTransactionSource, address: string, historyTxids: string[]
): Promise<boolean> {
  const locking = cashAddressToLockingBytecode(address);
  if (typeof locking === "string") throw new Error(`Not an address: ${locking}`);
  const rawTransactions = await provider.getRawTransactions(historyTxids);
  const transactions = historyTxids.map(txid => {
    const hex = rawTransactions.get(txid);
    if (hex === undefined) throw new Error(`Transaction ${txid} was not returned`);
    const transaction = decodeTransaction(hexToBin(hex));
    if (typeof transaction === "string") throw new Error(`Transaction ${txid} does not decode: ${transaction}`);
    return transaction;
  });
  const byTxid = new Map(historyTxids.map((txid, index) => [txid, transactions[index]]));
  for (const transaction of transactions) {
    for (const input of transaction.inputs) {
      const spent = byTxid.get(binToHex(input.outpointTransactionHash))?.outputs[input.outpointIndex];
      if (spent && binsAreEqual(spent.lockingBytecode, locking.bytecode)) return true;
    }
  }
  return false;
}
