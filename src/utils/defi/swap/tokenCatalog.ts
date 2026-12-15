import { z } from 'zod'
import { fetchSwapPools } from './GuanacoPools'
import { readResponseBytes } from './readResponseBytes'

export interface MarketToken { id: string; name: string; symbol: string; icon?: string | undefined; sats: bigint }
const row = z.object({
  token_id: z.string().regex(/^[0-9a-f]{64}$/), display_name: z.string().nullish(),
  display_symbol: z.string().nullish(), tvl_sats: z.union([z.number(), z.string()]).nullish(),
  tvl_tokens: z.union([z.number(), z.string()]).nullish(),
  bcmr: z.object({uris:z.object({icon:z.string().nullish()}).nullish()}).nullish()
})

async function cauldronMarkets() {
  const markets = new Map<string, MarketToken>()
  const signal = AbortSignal.timeout(15000)
  for (let offset = 0; offset < 10000; offset += 250) {
    const res = await fetch(`https://indexer.riften.net/cauldron/tokens/list_cached?limit=250&offset=${offset}&by=name&order=asc`, {signal, credentials:'omit', referrerPolicy:'no-referrer'})
    if (!res.ok) throw new Error('Cauldron market list unavailable')
    const page = z.array(z.unknown()).max(250).parse(JSON.parse(new TextDecoder().decode(await readResponseBytes(res, 3*1024*1024))))
    for (const item of page) {
      const parsed = row.safeParse(item)
      if (!parsed.success) continue
      const t = parsed.data
      const sats = Number(t.tvl_sats)
      if (!Number.isSafeInteger(sats) || sats <= 0 || !(Number(t.tvl_tokens) > 0)) continue
      markets.set(t.token_id,{id:t.token_id,name:t.display_name?.trim() || '',symbol:t.display_symbol?.trim() || '',icon:t.bcmr?.uris?.icon ?? undefined,sats:BigInt(sats)})
    }
    if (page.length < 250) return markets
  }
  throw new Error('Market list exceeds size limit')
}

export async function loadTokenCatalog() {
  const [v1, v0] = await Promise.allSettled([fetchSwapPools('', 'guanaco'), cauldronMarkets()])
  const markets = v0.status === 'fulfilled' ? v0.value : new Map<string,MarketToken>()
  if (v1.status === 'fulfilled') for (const pool of v1.value) {
    if (pool.version !== 'guanaco-v1') continue
    const id = pool.output.token.token_id
    const token = markets.get(id) ?? {id,name:'',symbol:'',sats:0n}
    token.sats += pool.output.amount
    markets.set(id,token)
  }
  return {tokens:[...markets.values()].sort((a,b) => a.sats === b.sats ? a.id.localeCompare(b.id) : a.sats > b.sats ? -1 : 1),
    warning:[v1.status === 'rejected' && 'Guanaco', v0.status === 'rejected' && 'Cauldron'].filter(Boolean).join(' + ')}
}
