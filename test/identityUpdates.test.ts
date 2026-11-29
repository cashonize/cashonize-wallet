import { describe, expect, it } from 'vitest'
import { baselineOf, chosenUpdates, updatesBetween, updateTypeOf } from '../src/utils/tools/identityUpdates'
import type { IdentityState } from '../src/utils/tools/authchainIdentity'

const category = 'ab'.repeat(32)
const lockA = '76a914' + '11'.repeat(20) + '88ac'
const lockB = '76a914' + '22'.repeat(20) + '88ac'

function watched(authhead: string, overrides: Partial<IdentityState> = {}, token?: { amount: bigint, capability?: 'none' | 'mutable' | 'minting' }): IdentityState {
  return {
    category,
    authheadTxid: authhead,
    status: 'notHeld',
    identityOutput: {
      lockingBytecode: lockA,
      satoshis: 1000n,
      ...(token ? { token: {
        category, amount: token.amount,
        ...(token.capability ? { nft: { capability: token.capability, commitment: '' } } : {}),
      } } : {}),
    },
    ...overrides,
  }
}

describe('identity update notices', () => {
  it('has nothing to compare for an identity this wallet holds', () => {
    expect(baselineOf(watched('aa'.repeat(32), { status: 'held' }), 1)).toBeUndefined()
    expect(baselineOf(watched('aa'.repeat(32), { status: 'heldViaKey' }), 1)).toBeUndefined()
  })

  it('reports nothing while the authhead has not moved', () => {
    const before = baselineOf(watched('aa'.repeat(32), {}, { amount: 500n }), 1)!
    const after = baselineOf(watched('aa'.repeat(32), {}, { amount: 500n }), 2)!
    expect(updatesBetween(before, after, watched('aa'.repeat(32)), 2)).toEqual([])
  })

  // an HD wallet sends its own operations to a fresh address, so a move that comes with a
  // publication or a reserve change is not told as a transfer
  it('tells a publication and a reserve change apart, the move they came with not a transfer', () => {
    const before = baselineOf(watched('aa'.repeat(32), { publication: { hash: 'dd'.repeat(32), uris: [] } }, { amount: 500n }), 1)!
    const moved = watched('bb'.repeat(32), {
      identityOutput: { lockingBytecode: lockB, satoshis: 1000n, token: { category, amount: 300n } },
      publication: { hash: 'cc'.repeat(32), uris: ['example.com'], timestamp: 1700000000 },
    })
    const updates = updatesBetween(before, baselineOf(moved, 2)!, moved, 2)
    expect(updates.map(update => update.kind)).toEqual(['metadata', 'reserve'])
    expect(updates[0]).toMatchObject({ publishedAt: 1700000000, from: 'dd'.repeat(32), to: 'cc'.repeat(32), moved: true })
    expect(updates[1]).toMatchObject({ from: '500', to: '300' })
    expect(updates.map(updateTypeOf)).toEqual(['metadata', 'reserve'])
  })

  // a takeover looks the same on chain as its holder's own operation: the kinds chosen must not
  // filter the move away with the update it rode on
  it('keeps a move told whatever kinds are chosen', () => {
    const change = [
      { kind: 'metadata' as const, detectedAt: 2, to: 'cc'.repeat(32), moved: true as const },
      { kind: 'reserve' as const, detectedAt: 2, from: '500', to: '300' },
    ]
    expect(chosenUpdates(change, ['reserve'])).toEqual([{ ...change[1], moved: true }])
    expect(chosenUpdates(change, ['transfer'])).toEqual([{ kind: 'transfer', detectedAt: 2 }])
    expect(chosenUpdates(change, ['metadata', 'reserve'])).toEqual(change)
  })

  it('tells a move and nothing else as a transfer', () => {
    const before = baselineOf(watched('aa'.repeat(32), {}, { amount: 500n }), 1)!
    const moved = watched('bb'.repeat(32), {
      identityOutput: { lockingBytecode: lockB, satoshis: 1000n, token: { category, amount: 500n } },
    })
    expect(updatesBetween(before, baselineOf(moved, 2)!, moved, 2).map(update => update.kind)).toEqual(['transfer'])
  })

  it('reads a burn as the end of the identity, among the transfers', () => {
    const before = baselineOf(watched('aa'.repeat(32)), 1)!
    const burned = watched('bb'.repeat(32), { status: 'burned', identityOutput: { lockingBytecode: '6a', satoshis: 0n } })
    const [update] = updatesBetween(before, baselineOf(burned, 2)!, burned, 2)
    expect(update?.kind).toBe('burned')
    expect(updateTypeOf(update!)).toBe('transfer')
  })

  // an immutable NFT's capability is 'none', which must not read as no NFT at all
  it('tells no NFT apart from an immutable one', () => {
    const before = baselineOf(watched('aa'.repeat(32), {}, { amount: 0n }), 1)!
    const minted = watched('bb'.repeat(32), {}, { amount: 0n, capability: 'none' })
    expect(updatesBetween(before, baselineOf(minted, 2)!, minted, 2)).toEqual([
      { kind: 'nft', detectedAt: 2, from: '', to: 'none' },
    ])
  })

  // tokens of another category riding on the identity output are not its reserve
  it('counts only the identity\'s own category as its reserve', () => {
    const other = watched('aa'.repeat(32), {
      identityOutput: { lockingBytecode: lockA, satoshis: 1000n, token: { category: 'cd'.repeat(32), amount: 900n } },
    })
    expect(baselineOf(other, 1)?.reserve).toBe('0')
  })
})
