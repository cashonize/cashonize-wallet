import { DefaultProvider, Wallet } from '@cashonize/bch-wallet-lib'
import { encodePrivateKeyWif, generatePrivateKey } from '@bitauth/libauth'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { prepareSwap, signReviewedSwap } from 'src/utils/defi/swap/nativeSwap'
import { fetchSwapPools } from 'src/utils/defi/swap/GuanacoPools'
import { BelowOneSatoshi, quoteTrade } from 'src/utils/defi/swap/CauldronExchange'
import argPools from './fixtures/argSwapPools.json'
import snapshot from './fixtures/mixedSwapPools.json'

let wallet: Wallet
const category = snapshot.pools[0]!.category
const servers = DefaultProvider.servers.mainnet
beforeAll(async () => {
  DefaultProvider.servers.mainnet = ['wss://127.0.0.1:1']
  wallet = await Wallet.fromWIF(encodePrivateKeyWif(generatePrivateKey(), 'mainnet'))
  await wallet.stop()
})
afterAll(() => { if (servers === undefined) delete DefaultProvider.servers.mainnet; else DefaultProvider.servers.mainnet = servers; vi.unstubAllGlobals() })

it.each([true,false])('locally verifies a funded swap (buying=%s)', async buying => {
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(snapshot)))
  const pools = await fetchSwapPools(category)
  const trade = quoteTrade({pools, supplyCategory:buying ? 'BCH' : category, demandCategory:buying ? category : 'BCH', amount:buying ? 100000n : 600000n, feePerByte:1n, target:'supply'})
  const address = wallet.getDepositAddress()
  const coins = [{txid:'11'.repeat(32), vout:0, address, satoshis:164076n}, {txid:'22'.repeat(32), vout:0, address, satoshis:1000n, token:{category, amount:1000000n}}]
  const plan = prepareSwap(trade, coins, address)
  expect(signReviewedSwap(plan,wallet,coins).length).toBe(Number(plan.fee))
  expect(() => signReviewedSwap(plan,wallet,[])).toThrow()
})

it('validates both pool contracts in one transaction when the route splits', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(snapshot)))
  const pools = await fetchSwapPools(category)
  const address = wallet.getDepositAddress()
  const coins = [{txid:'33'.repeat(32),vout:0,address,satoshis:5000000n}]
  for (const amount of [150000n, 500000n, 1000000n, 3000000n]) {
    const trade = quoteTrade({pools, supplyCategory:'BCH', demandCategory:category, amount, target:'supply', feePerByte:1n})
    if (new Set(trade.entries.map(e => e.pool.version)).size < 2) continue
    const plan = prepareSwap(trade, coins, address)
    expect(signReviewedSwap(plan, wallet, coins).length).toBe(Number(plan.fee))
    return
  }
  throw new Error('Expected a mixed route for this fixture')
})

it('verifies the ARG mixed quote with two wallet inputs', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(argPools)))
  const id = argPools.pools[0]!.category
  const trade = quoteTrade({pools:await fetchSwapPools(id),supplyCategory:'BCH',demandCategory:id,amount:100000n,target:'supply',feePerByte:1n})
  const address = wallet.getDepositAddress()
  const coins = [98710n,62963n].map((satoshis,i) => ({address,satoshis,txid:(i ? '11':'22').repeat(32),vout:1}))
  const plan = prepareSwap(trade,coins,address)
  expect(new Set(trade.entries.map(e => e.pool.version)).size).toBe(2)
  expect(signReviewedSwap(plan,wallet,coins).length).toBe(Number(plan.fee))
})

it('refuses a sale whose proceeds would be consumed by fees', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(snapshot)))
  const pools = await fetchSwapPools(category)
  const trade = quoteTrade({ pools, supplyCategory:category, demandCategory:'BCH', amount:1000n, target:'supply', feePerByte:1n })
  const address = wallet.getDepositAddress()
  const coins = [
    { address, txid:'aa'.repeat(32), vout:0, satoshis:10000n },
    { address, txid:'bb'.repeat(32), vout:0, satoshis:1000n, token:{category,amount:1000n} },
  ]
  expect(() => prepareSwap(trade,coins,address)).toThrow('proceeds do not cover')
})

it('rejects a pool whose covenant does not match the indexed parameters', async () => {
  const page = structuredClone(snapshot)
  page.pools[0]!.owner = '00'.repeat(20)
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(page)))
  await expect(fetchSwapPools(category)).rejects.toThrow('covenant mismatch')
})

it('explains why the remaining 0.00036694 ARG cannot be swapped for BCH', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(argPools)))
  const id = argPools.pools[0]!.category
  const pools = await fetchSwapPools(id)
  expect(() => quoteTrade({pools, supplyCategory:id, demandCategory:'BCH', amount:36694n, target:'supply', feePerByte:1n}))
    .toThrow(BelowOneSatoshi)
})
