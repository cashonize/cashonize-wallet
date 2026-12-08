import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as CacheUtils from 'src/utils/cacheUtils'

const { cachedFetch } = vi.hoisted(() => ({ cachedFetch: vi.fn() }))

vi.mock('src/stores/settingsStore', () => ({
  useSettingsStore: () => ({ cauldronIndexer: { mainnet: 'https://cauldron.example' } }),
}))
vi.mock('src/utils/cacheUtils', async (importOriginal) => ({
  ...(await importOriginal<typeof CacheUtils>()),
  cachedFetch,
}))

import { fetchCauldronPrices } from 'src/utils/defi/cauldronApi'
import { HttpStatusError } from 'src/utils/cacheUtils'

const listed = 'aa'.repeat(32)
const notListed = 'bb'.repeat(32)

describe('fetchCauldronPrices', () => {
  afterEach(() => {
    vi.useRealTimers()
    cachedFetch.mockReset()
  })

  it('does not ask again about a token not on Cauldron until the cache period has passed', async () => {
    vi.useFakeTimers()
    cachedFetch.mockImplementation((url: string) => {
      if (url.endsWith(notListed)) return Promise.reject(new HttpStatusError(url, 404, 'Not Found'))
      return Promise.resolve(new Response(JSON.stringify({ satoshis: 200_000_000, token_amount: 1000 })))
    })

    const first = await fetchCauldronPrices([listed, notListed], 'mainnet')
    expect(Object.keys(first)).toEqual([listed])
    expect(cachedFetch).toHaveBeenCalledTimes(2)

    await fetchCauldronPrices([listed, notListed], 'mainnet')
    expect(cachedFetch).toHaveBeenCalledTimes(3)
    expect(cachedFetch.mock.calls.filter(([url]) => String(url).endsWith(notListed))).toHaveLength(1)

    vi.advanceTimersByTime(5 * 60 * 1000)
    await fetchCauldronPrices([notListed], 'mainnet')
    expect(cachedFetch).toHaveBeenCalledTimes(4)
  })

  it('keeps asking about a token whose lookup failed for another reason', async () => {
    cachedFetch.mockRejectedValue(new HttpStatusError('x', 503, 'Service Unavailable'))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const other = 'cc'.repeat(32)
    await fetchCauldronPrices([other], 'mainnet')
    await fetchCauldronPrices([other], 'mainnet')
    expect(cachedFetch).toHaveBeenCalledTimes(2)
  })
})
