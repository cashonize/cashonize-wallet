import { describe, expect, it, vi } from 'vitest'

import { fetchNftMetadata, fetchTokenMetadata, parseIndexerResponse } from '../src/stores/storeUtils'
import type { BcmrTokenMetadata } from '../src/interfaces/interfaces'
import { cachedFetch, HttpStatusError } from '../src/utils/cacheUtils'
import type * as CacheUtils from '../src/utils/cacheUtils'

vi.mock('../src/utils/cacheUtils', async (importOriginal) => ({
  ...await importOriginal<typeof CacheUtils>(),
  cachedFetch: vi.fn(),
}))

const category = '0123456789abcdef'.repeat(4)

describe('parseIndexerResponse', () => {
  it('reads a token reply', async () => {
    const body = { name: 'Token', description: '', token: { category, symbol: 'TKN' } }
    const response = new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

    const parsed = await parseIndexerResponse(response)

    expect(parsed && 'metadata' in parsed && parsed.metadata.token.category).toBe(category)
  })

  // a custom indexer URL pointing at a host that answers every path with its own page: the
  // reply is a 200 that is not JSON, and the wallet init awaits this
  it('returns undefined for a reply that is not JSON', async () => {
    const response = new Response('<!doctype html><html><body>Not found</body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })

    await expect(parseIndexerResponse(response)).resolves.toBeUndefined()
  })

  it("reads the indexer's own error reply as no metadata", async () => {
    const response = new Response(JSON.stringify({ category, error: 'no valid metadata found' }), { status: 200 })

    await expect(parseIndexerResponse(response)).resolves.toEqual({ none: true, category })
  })
})

// Every metadata fetch fills the store's one registries object, so this rule is what keeps them
// from undoing each other: a category is added only when missing, and an NFT's answer goes into
// the category's nfts map
describe('filling one registries object', () => {
  const indexer = 'https://indexer.test/api'
  const commitment = '01'
  vi.mocked(cachedFetch).mockImplementation((url: string) => {
    const isNftLookup = url.endsWith(`/${commitment}/`)
    const body = {
      name: 'Collection', description: '', uris: {}, token: { category, symbol: 'COL' },
      ...(isNftLookup && { type_metadata: { name: 'Item #1', description: '' } }),
    }
    const response = new Response(JSON.stringify(body), { status: 200 })
    Object.defineProperty(response, 'url', { value: url })
    return Promise.resolve(response)
  })

  it("keeps an NFT's metadata when the category's own answer lands after it", async () => {
    const registries: Record<string, BcmrTokenMetadata> = {}
    await fetchNftMetadata(category, commitment, indexer, registries)
    await fetchTokenMetadata([{ category, amount: 0n }], false, indexer, registries)
    expect(registries[category]?.nfts?.[commitment]?.name).toBe('Item #1')
  })

  it("adds an NFT's metadata to a category that is already there", async () => {
    const registries: Record<string, BcmrTokenMetadata> = {}
    await fetchTokenMetadata([{ category, amount: 0n }], false, indexer, registries)
    await fetchNftMetadata(category, commitment, indexer, registries)
    expect(registries[category]?.nfts?.[commitment]?.name).toBe('Item #1')
  })
})

// What a lookup came back with decides whether a typed amount of the token can be read at all, so
// an answer that cannot be relied on must never pass for "no metadata"
describe('what each lookup came back with', () => {
  const indexer = 'https://indexer.test/api'
  const other = 'fedcba9876543210'.repeat(4)
  const tokenReply = (forCategory: string, extra: object = {}) =>
    new Response(JSON.stringify({ name: 'Token', token: { category: forCategory, symbol: 'TKN', decimals: 2 }, ...extra }), { status: 200 })
  const lookupsFor = async (reply: () => Promise<Response>) => {
    vi.mocked(cachedFetch).mockImplementation(reply)
    const registries: Record<string, BcmrTokenMetadata> = {}
    const lookups = await fetchTokenMetadata([{ category, amount: 1n }], false, indexer, registries)
    return { lookup: lookups.get(category), registries }
  }

  it('found, with the metadata kept', async () => {
    const { lookup, registries } = await lookupsFor(() => Promise.resolve(tokenReply(category)))
    expect(lookup).toBe('found')
    expect(registries[category]?.token.decimals).toBe(2)
  })

  it("none, for the indexer's 404 or its error reply about this category", async () => {
    const notFound = new HttpStatusError('url', 404, 'Not Found', JSON.stringify({ error: 'category not found' }))
    expect((await lookupsFor(() => Promise.reject(notFound))).lookup).toBe('none')
    const errorReply = new Response(JSON.stringify({ category, error: 'no valid metadata found' }), { status: 200 })
    expect((await lookupsFor(() => Promise.resolve(errorReply))).lookup).toBe('none')
  })

  // a mistyped custom indexer URL: the host's own 404 page says nothing about the token
  it("failed, for a 404 that is not the indexer's, or an error reply about another token", async () => {
    const hostNotFound = new HttpStatusError('url', 404, 'Not Found', '<!doctype html><title>Not Found</title>')
    expect((await lookupsFor(() => Promise.reject(hostNotFound))).lookup).toBe('failed')
    const otherErrorReply = new Response(JSON.stringify({ category: other, error: 'no valid metadata found' }), { status: 200 })
    expect((await lookupsFor(() => Promise.resolve(otherErrorReply))).lookup).toBe('failed')
  })

  it('takes the best answer for a category looked up by its own URL and by an NFT', async () => {
    vi.mocked(cachedFetch).mockImplementation((url: string) => url.endsWith('/01/')
      ? Promise.resolve(tokenReply(category, { type_metadata: { name: 'Item #1' } }))
      : Promise.reject(new TypeError('fetch failed')))
    const nft = { token: { category, nft: { commitment: '01', capability: 'none' } } }
    const lookups = await fetchTokenMetadata([{ category, amount: 1n }, { category, nfts: [nft] } as never], true, indexer, {})
    expect(lookups.get(category)).toBe('found')
  })

  it('failed, for an unreachable indexer, a server error or a reply that is not one', async () => {
    expect((await lookupsFor(() => Promise.reject(new TypeError('fetch failed')))).lookup).toBe('failed')
    expect((await lookupsFor(() => Promise.reject(new HttpStatusError('url', 502, 'Bad Gateway')))).lookup).toBe('failed')
    expect((await lookupsFor(() => Promise.resolve(new Response('<html></html>', { status: 200 })))).lookup).toBe('failed')
  })

  // a retry would otherwise get the rejected copy back from the cache for days
  it('failed, with nothing kept and the cached copy dropped, for a reply about another token', async () => {
    const removeItem = vi.spyOn(localStorage, 'removeItem')
    const { lookup, registries } = await lookupsFor(() => Promise.resolve(tokenReply(other)))
    expect(lookup).toBe('failed')
    expect(registries).toEqual({})
    expect(removeItem).toHaveBeenCalledWith(expect.stringMatching(/^cachedFetch-/))
  })

  it('none for every token on a network without an indexer', async () => {
    const lookups = await fetchTokenMetadata([{ category, amount: 1n }], false, '', {})
    expect(lookups.get(category)).toBe('none')
  })

  // a redirect leaves the response at another URL than the one asked for
  it("keeps an NFT's metadata under its commitment whatever URL the reply came from", async () => {
    vi.mocked(cachedFetch).mockImplementation(() => {
      const response = tokenReply(category, { type_metadata: { name: 'Item #1' } })
      Object.defineProperty(response, 'url', { value: 'https://elsewhere.test/redirected' })
      return Promise.resolve(response)
    })
    const registries: Record<string, BcmrTokenMetadata> = {}
    const nft = { token: { category, nft: { commitment: '01', capability: 'none' } } }
    await fetchTokenMetadata([{ category, nfts: [nft] } as never], true, indexer, registries)
    expect(registries[category]?.nfts?.['01']?.name).toBe('Item #1')
  })

  it("leaves an NFT without metadata, rather than rejecting, when its lookup fails", async () => {
    vi.mocked(cachedFetch).mockRejectedValue(new TypeError('fetch failed'))
    const registries: Record<string, BcmrTokenMetadata> = {}
    await expect(fetchNftMetadata(category, '01', indexer, registries)).resolves.toEqual({})
  })
})
