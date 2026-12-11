import { assertSuccess, cashAddressToLockingBytecode, createVirtualMachineBch2026, encodeDataPush, encodeTransaction, getDustThreshold, hexToBin, type Input, type Output, type Transaction } from '@bitauth/libauth'
import type { Utxo } from '@cashonize/bch-wallet-lib'
import type { WalletType } from 'src/interfaces/interfaces'
import { sessionSigningKeys } from 'src/utils/dapp/wcSigning'
import { signInput } from 'src/utils/dapp/signInput'
import { buildPoolLegs } from './CauldronTransactionBuilder'
import type { TradeResult } from './CauldronTypes'

const script = (address: string) => assertSuccess(cashAddressToLockingBytecode(address)).bytecode
const dust = (output: Output) => getDustThreshold(output, 1000n)

export function prepareSwap(trade: TradeResult, coins: Utxo[], address: string) {
  const { poolInputs, poolOutputs, protocolOutputs, feeOutput } = buildPoolLegs(trade.entries)
  const first = trade.entries[0]!
  const category = first.pool.output.token.token_id
  const buying = first.supply_token_id === 'BCH'
  const lockingBytecode = script(address)
  const selected: Utxo[] = []
  const recipients: Output[] = []
  if (buying) {
    const output = {lockingBytecode, valueSatoshis: 0n, token: {category: hexToBin(category), amount: trade.summary.demand}}
    output.valueSatoshis = dust(output)
    recipients.push(output)
  } else {
    let amount = 0n
    for (const coin of coins) {
      if (!coin.token || coin.token.category !== category || coin.token.nft) continue
      selected.push(coin)
      amount += coin.token.amount
      if (amount >= trade.summary.supply) break
    }
    if (amount < trade.summary.supply) throw new Error('Insufficient spendable token balance')
    if (amount > trade.summary.supply) {
      const output = {lockingBytecode, valueSatoshis: 0n, token: {category: hexToBin(category), amount: amount - trade.summary.supply}}
      output.valueSatoshis = dust(output)
      recipients.push(output)
    }
  }
  const change = {lockingBytecode, valueSatoshis: 0n}
  const outputs = [...poolOutputs, ...recipients, ...(feeOutput ? [feeOutput] : []), change, ...protocolOutputs]
  const baseInputs = poolInputs.map(p => p.input)
  const sourceOutputs: Output[] = poolInputs.map(p => p.sourceOutput)
  const inputs: Input[] = [...baseInputs]
  const transaction: Transaction = {inputs, outputs, version: 2, locktime: 0}
  let remainder = sourceOutputs.reduce((s,o) => s + o.valueSatoshis, 0n) - outputs.reduce((s,o) => s + o.valueSatoshis, 0n)
  function append(coin: Utxo) {
    sourceOutputs.push({ lockingBytecode: script(coin.address), valueSatoshis: coin.satoshis, ...(coin.token ? {token: {category: hexToBin(category), amount: coin.token.amount}} : {}) })
    inputs.push({outpointTransactionHash: hexToBin(coin.txid), outpointIndex: coin.vout, sequenceNumber: 0xffffffff, unlockingBytecode: new Uint8Array(100)})
    remainder += coin.satoshis
  }
  selected.forEach(append)
  const funding = coins.filter(c => !c.token).sort((a,b) => a.satoshis > b.satoshis ? -1 : a.satoshis < b.satoshis ? 1 : 0)
  let fee = BigInt(encodeTransaction(transaction).length)
  for (const coin of funding) {
    if (selected.length && remainder >= fee + dust(change)) break
    selected.push(coin)
    append(coin)
    fee = BigInt(encodeTransaction(transaction).length)
  }
  if (!selected.length || remainder < fee + dust(change)) throw new Error('Insufficient spendable BCH for this swap, network fee and change')
  const serviceFees = protocolOutputs.reduce((sum, output) => sum + output.valueSatoshis, feeOutput?.valueSatoshis ?? 0n)
  if (!buying && trade.summary.demand <= fee + serviceFees) throw new Error('The BCH proceeds do not cover the swap fees')
  change.valueSatoshis = remainder - fee
  return {transaction, sourceOutputs, selected, fee, poolCount: poolInputs.length, address, created: Date.now()}
}

export function signReviewedSwap(plan: ReturnType<typeof prepareSwap>, wallet: WalletType, available: Utxo[]) {
  if (wallet.network !== 'mainnet' || !wallet.hasAddress(plan.address) || Date.now() - plan.created > 60_000) throw new Error('Quote expired. Review a new quote.')
  const transaction = {...plan.transaction, inputs: plan.transaction.inputs.map(input => ({...input}))}
  plan.selected.forEach((coin, offset) => {
    if (!available.some(c => c.txid === coin.txid && c.vout === coin.vout && c.address === coin.address && c.satoshis === coin.satoshis && c.token?.amount === coin.token?.amount && c.token?.category === coin.token?.category && !c.token?.nft)) throw new Error('Spendable balance changed. Review a new quote.')
    const inputIndex = plan.poolCount + offset
    const {privateKey, pubkeyCompressed} = sessionSigningKeys(wallet, coin.address)
    const signature = signInput({transaction, sourceOutputs: plan.sourceOutputs, inputIndex}, plan.sourceOutputs[inputIndex]!.lockingBytecode, privateKey)
    transaction.inputs[inputIndex]!.unlockingBytecode = Uint8Array.from([...encodeDataPush(signature), ...encodeDataPush(pubkeyCompressed)])
  })
  const verified = createVirtualMachineBch2026().verify({transaction, sourceOutputs: plan.sourceOutputs})
  if (verified !== true) throw new Error(`Swap transaction failed local verification: ${verified}`)
  const bytes = encodeTransaction(transaction)
  if (BigInt(bytes.length) !== plan.fee) throw new Error('Network fee changed. Review a new quote.')
  return bytes
}
