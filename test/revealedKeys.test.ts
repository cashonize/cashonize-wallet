import { describe, expect, it } from 'vitest'
import {
  binToHex, cashAddressToLockingBytecode, encodeTransaction, hashTransaction, hexToBin,
  type TransactionCommon,
} from '@bitauth/libauth'
import type { Utxo } from '@cashonize/bch-wallet-lib'
import { keyRevealedByCoins, spendsFromAddress } from '../src/utils/wallet/revealedKeys'

const address = 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a'
const otherAddress = 'bitcoincash:qr95sy3j9xwd2ap32xkykttr4cvcu7as4y0qverfuy'
const lockingOf = (cashAddress: string) => {
  const locking = cashAddressToLockingBytecode(cashAddress)
  if (typeof locking === 'string') throw new Error(locking)
  return locking.bytecode
}
const coin = (txid: string, vout = 0) => ({ txid, vout, satoshis: 1000n, address }) as Utxo

const outside = 'ee'.repeat(32)
const transaction = (spends: [string, number][], paysTo: string[]): TransactionCommon => ({
  version: 2,
  locktime: 0,
  inputs: spends.map(([txid, vout]) => ({
    outpointTransactionHash: hexToBin(txid), outpointIndex: vout, sequenceNumber: 0, unlockingBytecode: new Uint8Array(),
  })),
  outputs: paysTo.map(cashAddress => ({ lockingBytecode: lockingOf(cashAddress), valueSatoshis: 1000n })),
})
const txidOf = (tx: TransactionCommon) => hashTransaction(encodeTransaction(tx))
const providerOf = (transactions: TransactionCommon[]) => ({
  getRawTransactions: (hashes: string[]) => Promise.resolve(new Map(
    transactions.map(tx => [txidOf(tx), binToHex(encodeTransaction(tx))] as const).filter(([txid]) => hashes.includes(txid))
  )),
})

describe('keyRevealedByCoins', () => {
  it('leaves an address that only received hidden', () => {
    expect(keyRevealedByCoins([], [])).toBe(false)
    expect(keyRevealedByCoins(['a1'], [coin('a1')])).toBe(false)
  })

  it('takes a transaction with no coin left on the address for a spend', () => {
    // received and spent again, and a spend that returned change next to the coin it left
    expect(keyRevealedByCoins(['a1', 'b2'], [])).toBe(true)
    expect(keyRevealedByCoins(['a1', 'b2', 'c3'], [coin('b2'), coin('c3')])).toBe(true)
  })

  // two payments, or a payment of two outputs with one spent back to the address
  it('does not decide where every transaction still has a coin on the address', () => {
    expect(keyRevealedByCoins(['a1', 'b2'], [coin('a1'), coin('b2')])).toBeUndefined()
  })
})

describe('spendsFromAddress', () => {
  it('finds no spend in two separate payments', async () => {
    const first = transaction([[outside, 0]], [address])
    const second = transaction([[outside, 1]], [address])
    const txids = [first, second].map(txidOf)
    expect(await spendsFromAddress(providerOf([first, second]), address, txids)).toBe(false)
  })

  // what the coins cannot show: the payment left a second coin, and the spend paid the address back
  it('finds the spend of one of two outputs that returns to the address', async () => {
    const payment = transaction([[outside, 0]], [address, address])
    const spend = transaction([[txidOf(payment), 1]], [address])
    const txids = [payment, spend].map(txidOf)
    expect(await spendsFromAddress(providerOf([payment, spend]), address, txids)).toBe(true)
  })

  // another address of the wallet paid this one out of a transaction that paid both
  it('does not count the spend of an output that paid another address', async () => {
    const payment = transaction([[outside, 0]], [address, otherAddress])
    const fromOther = transaction([[txidOf(payment), 1]], [address])
    const txids = [payment, fromOther].map(txidOf)
    expect(await spendsFromAddress(providerOf([payment, fromOther]), address, txids)).toBe(false)
  })

  it('fails rather than answer without every transaction', async () => {
    const payment = transaction([[outside, 0]], [address])
    await expect(spendsFromAddress(providerOf([]), address, [txidOf(payment)])).rejects.toThrow()
  })
})
