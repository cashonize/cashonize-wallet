import { beforeEach, describe, expect, it, vi } from 'vitest'
import { rememberDecimals, loadRememberedDecimals, resolveTokenDecimals } from '../src/utils/tokenDecimals'
import type { BcmrTokenMetadata } from '../src/interfaces/interfaces'

const category = 'aa'.repeat(32)
const withDecimals = (decimals?: number) =>
  ({ [category]: { name: 'Token', token: { category, symbol: 'TKN', decimals } } }) as Record<string, BcmrTokenMetadata>

describe('resolveTokenDecimals', () => {
  it('reads the metadata the lookup found, a missing decimals field being 0', () => {
    expect(resolveTokenDecimals(category, withDecimals(8), { [category]: 2 }, 'found')).toBe(8)
    expect(resolveTokenDecimals(category, withDecimals(undefined), {}, 'found')).toBe(0)
  })

  // the cases a wallet reading 0 would send a token's base units for whole tokens
  it('falls back to remembered decimals when the lookup failed or the indexer no longer knows the token', () => {
    expect(resolveTokenDecimals(category, {}, { [category]: 8 }, 'failed')).toBe(8)
    expect(resolveTokenDecimals(category, {}, { [category]: 8 }, 'none')).toBe(8)
    expect(resolveTokenDecimals(category, {}, { [category]: 8 }, undefined)).toBe(8)
  })

  it('reads base units for a token the indexer has no metadata for and that was never seen with any', () => {
    expect(resolveTokenDecimals(category, {}, {}, 'none')).toBe(0)
  })

  it('knows nothing while a lookup of a token never seen is pending or has failed', () => {
    expect(resolveTokenDecimals(category, {}, {}, undefined)).toBeUndefined()
    expect(resolveTokenDecimals(category, {}, {}, 'failed')).toBeUndefined()
  })
})

describe('rememberDecimals', () => {
  let stored: Record<string, string>
  beforeEach(() => {
    stored = {}
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored[key] ?? null,
      setItem: (key: string, value: string) => { stored[key] = value },
    })
  })

  it("keeps what another tab remembered since this one loaded", () => {
    const otherCategory = 'bb'.repeat(32)
    stored['tokenDecimals-mainnet'] = JSON.stringify({ [otherCategory]: 2 })

    expect(rememberDecimals('mainnet', { [category]: 8 })).toEqual({ [otherCategory]: 2, [category]: 8 })
    expect(loadRememberedDecimals('mainnet')).toEqual({ [otherCategory]: 2, [category]: 8 })
    expect(loadRememberedDecimals('chipnet')).toEqual({})
  })

  it('reads an unreadable stored copy as nothing remembered', () => {
    stored['tokenDecimals-mainnet'] = '{not json'
    expect(loadRememberedDecimals('mainnet')).toEqual({})
  })
})
