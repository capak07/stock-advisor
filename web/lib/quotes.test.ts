import { describe, expect, it } from 'vitest'
import { FxRates, PriceBook } from './portfolio/lookup'
import { growth } from './portfolio/returns'
import type { Split } from './portfolio/splits'
import {
  QUOTES_COOKIE,
  QUOTES_MAX_AGE_SECONDS,
  coingeckoUrl,
  decodeQuotes,
  encodeQuotes,
  fetchQuotes,
  parseCoingecko,
  parseYahoo,
  refreshPrices,
  withLiveClose,
  withQuotes,
  yahooUrl,
  type LiveQuote,
  type LiveQuotes,
} from './quotes'

const NOW = new Date('2026-10-28T18:14:00Z') // 2:14 PM in Toronto

const yahoo = (price: unknown, currency = 'USD', time = 1793131200) => ({
  chart: { result: [{ meta: { currency, regularMarketPrice: price, regularMarketTime: time } }] },
})

describe('parsing the sources', () => {
  it("reads Yahoo's latest regular-market price and its currency", () => {
    expect(parseYahoo(yahoo(6.18))).toEqual({ price: 6.18, currency: 'USD', at: new Date(1793131200 * 1000).toISOString() })
    expect(parseYahoo(yahoo(285.46, 'CAD'))?.currency).toBe('CAD')
    expect(parseYahoo(yahoo(0))).toBeNull()
    expect(parseYahoo(yahoo(10, 'GBp'))).toBeNull() // only USD and CAD listings are priced
    expect(parseYahoo({ chart: { result: null, error: { code: 'Not Found' } } })).toBeNull()
  })

  it('reads the latest split of the last days, on the day it opened', () => {
    const at = (day: string) => Date.parse(`${day}T14:30:00Z`) / 1000 // 9:30 AM in New York
    const body = (splits: Record<string, unknown>) => ({ chart: { result: [{ ...yahoo(10.2).chart.result[0], events: { splits } }] } })
    const listed = (day: string, numerator: unknown, denominator: unknown) => ({ [at(day)]: { date: at(day), numerator, denominator, splitRatio: '1:20' } })
    expect(parseYahoo(body(listed('2026-12-29', 1, 20)))?.split).toEqual({ day: '2026-12-29', ratio: 0.05 })
    expect(parseYahoo(body({ ...listed('2026-12-29', 1, 20), ...listed('2026-12-30', 2, 1) }))?.split).toEqual({ day: '2026-12-30', ratio: 2 })
    for (const odd of [listed('2026-12-29', 0, 20), listed('2026-12-29', 1, 0), listed('2026-12-29', 1, 1), listed('2026-12-29', 'x', 20), { x: null }, {}]) {
      expect(parseYahoo(body(odd))).toEqual(parseYahoo(yahoo(10.2)))
    }
  })

  it('asks Yahoo for one symbol, escaped', () => {
    expect(yahooUrl('RCI-B.TO')).toBe('https://query1.finance.yahoo.com/v8/finance/chart/RCI-B.TO?range=5d&interval=1d&events=split')
  })

  it("asks for a US share class by Yahoo's dash, and leaves a TSX symbol's dot", () => {
    expect(yahooUrl('BRK.B')).toBe('https://query1.finance.yahoo.com/v8/finance/chart/BRK-B?range=5d&interval=1d&events=split')
    expect(yahooUrl('RY.TO')).toContain('/RY.TO?')
  })

  it("takes CoinGecko's top-ranked coin for each ticker, in CAD, and skips a stale listing", () => {
    const rows = [
      { symbol: 'btc', market_cap_rank: 1, current_price: 113481, last_updated: '2026-10-28T18:10:00Z' },
      { symbol: 'btc', market_cap_rank: 4021, current_price: 0.01, last_updated: '2026-10-28T18:10:00Z' }, // a namesake
      { symbol: 'pol', market_cap_rank: 30, current_price: 0.31, last_updated: '2026-10-28T18:00:00Z' },
      { symbol: 'dead', market_cap_rank: 900, current_price: 1, last_updated: '2026-10-20T00:00:00Z' },
    ]
    expect(parseCoingecko(['BTC', 'MATIC', 'DEAD', 'NONE'], rows, NOW)).toEqual({
      BTC: { price: 113481, currency: 'CAD', at: '2026-10-28T18:10:00.000Z' },
      MATIC: { price: 0.31, currency: 'CAD', at: '2026-10-28T18:00:00.000Z' }, // MATIC trades as POL
    })
    expect(coingeckoUrl(['BTC', 'MATIC'])).toBe('https://api.coingecko.com/api/v3/coins/markets?vs_currency=cad&symbols=btc%2Cpol')
  })

  it('compares coin ranks as numbers, in any order, with an unranked namesake last', () => {
    const row = (rank: number | null, price: number) => ({
      symbol: 'sol', market_cap_rank: rank, current_price: price, last_updated: '2026-10-28T18:10:00Z',
    })
    // as text, 1500 sorts before 6
    for (const rows of [[row(6, 250), row(1500, 0.01)], [row(1500, 0.01), row(6, 250)], [row(null, 3), row(6, 250)], [row(6, 250), row(null, 3)]]) {
      expect(parseCoingecko(['SOL'], rows, NOW).SOL.price).toBe(250)
    }
  })
})

describe('the cookie', () => {
  const quotes: LiveQuotes = { fetchedAt: NOW.toISOString(), quotes: { 'stock:VEEA': { price: 6.18, currency: 'USD', at: NOW.toISOString() } } }

  it('round-trips, and is dropped once an hour old or malformed', () => {
    expect(decodeQuotes(encodeQuotes(quotes), NOW)).toEqual(quotes)
    const later = new Date(NOW.getTime() + (QUOTES_MAX_AGE_SECONDS + 1) * 1000)
    expect(decodeQuotes(encodeQuotes(quotes), later)).toBeNull()
    for (const text of [undefined, '', 'garbage', 'v2', 'v2!', 'v2!?', JSON.stringify(quotes)]) expect(decodeQuotes(text, NOW)).toBeNull()
  })

  it("carries a stock's split, and reads a quote kept without one", () => {
    const split: LiveQuotes = {
      ...quotes,
      quotes: { ...quotes.quotes, 'stock:XYZ': { price: 10.2, currency: 'USD', at: NOW.toISOString(), split: { day: '2026-10-28', ratio: 0.05 } } },
    }
    const text = encodeQuotes(split)
    expect(encodeURIComponent(text)).toBe(text) // nothing in it grows on the way
    expect(decodeQuotes(text, NOW)).toEqual(split)
    expect(decodeQuotes(encodeQuotes(quotes), NOW)).toEqual(quotes)
  })

  it('holds 50 assets, three of them split, in the bytes a browser keeps', () => {
    const many: LiveQuotes = {
      fetchedAt: NOW.toISOString(),
      quotes: Object.fromEntries(
        Array.from({ length: 50 }, (_, i): [string, LiveQuote] => [
          `stock:SY${100 + i}.TO`,
          { price: 123.456 + i, currency: 'CAD', at: NOW.toISOString(), ...(i < 3 ? { split: { day: '2026-10-28', ratio: 1 / 7 } } : {}) },
        ]),
      ),
    }
    expect(`${QUOTES_COOKIE}=${encodeURIComponent(encodeQuotes(many))}`.length).toBeLessThan(4096)
    expect(decodeQuotes(encodeQuotes(many), NOW)!.quotes['stock:SY100.TO'].split!.ratio).toBeCloseTo(1 / 7, 9)
  })

  it('drops a malformed quote and keeps the rest', () => {
    const good = encodeQuotes(quotes)
    for (const bad of ['sX~1~U~abc~20261028', 'sX~1~U~abc~2026~0.05', 'sX~1~U~abc~20261028~0', '', 'sX', 'sX~-1~U~abc', 'sX~1~G~abc', 'sX~1~U~', 'sX~1~U~?', 'xX~1~U~abc', 's~1~U~abc']) {
      expect(decodeQuotes(`${good}!${bad}`, NOW)).toEqual(quotes)
    }
  })

  it('keeps coins and stocks of one symbol, both currencies and tiny prices apart', () => {
    const at = '2026-10-28T18:10:05.000Z'
    const mixed: LiveQuotes = {
      fetchedAt: NOW.toISOString(),
      quotes: {
        'stock:ACH': { price: 10.5, currency: 'USD', at },
        'crypto:ACH': { price: 0.000000175, currency: 'CAD', at },
        'stock:RCI-B.TO': { price: 1234.5678, currency: 'CAD', at },
      },
    }
    expect(decodeQuotes(encodeQuotes(mixed), NOW)).toEqual(mixed)
  })

  it('holds 150 assets in the 4,096 bytes a browser keeps', () => {
    const many: LiveQuotes = {
      fetchedAt: NOW.toISOString(),
      quotes: Object.fromEntries(
        Array.from({ length: 150 }, (_, i) => [`stock:SY${100 + i}.TO`, { price: 123.456 + i, currency: 'CAD' as const, at: NOW.toISOString() }]),
      ),
    }
    expect(Object.keys(many.quotes)).toHaveLength(150)
    const sent = `${QUOTES_COOKIE}=${encodeURIComponent(encodeQuotes(many))}`
    expect(sent.length).toBeLessThanOrEqual(4096)
    expect(Object.keys(decodeQuotes(encodeQuotes(many), NOW)!.quotes)).toHaveLength(150)
  })
})

describe('withQuotes', () => {
  const book = new PriceBook(
    new Map([
      ['stock:VEEA', [{ day: '2026-10-27', close: 6.0, currency: 'USD' as const }]],
      ['stock:RY.TO', [{ day: '2026-10-28', close: 280, currency: 'CAD' as const }]],
      ['crypto:BTC', [{ day: '2026-10-27', close: 80000, currency: 'USD' as const }]],
    ]),
  )
  const live: LiveQuotes = {
    fetchedAt: NOW.toISOString(),
    quotes: {
      'stock:VEEA': { price: 6.18, currency: 'USD', at: NOW.toISOString() },
      'stock:RY.TO': { price: 285.46, currency: 'CAD', at: NOW.toISOString() },
      'crypto:BTC': { price: 113481, currency: 'CAD', at: NOW.toISOString() },
    },
  }

  it("makes each live quote the latest close, on the quote's Toronto day, replacing a stored close that day", () => {
    const out = withQuotes(book, live, [])
    expect(out.latest('stock:VEEA')).toEqual({ day: '2026-10-28', close: 6.18, currency: 'USD' })
    expect(out.latest('stock:RY.TO')).toEqual({ day: '2026-10-28', close: 285.46, currency: 'CAD' })
    expect(out.days('stock:RY.TO')).toEqual(['2026-10-28']) // replaced, not doubled
    expect(out.latest('crypto:BTC')).toEqual({ day: '2026-10-28', close: 113481, currency: 'CAD' }) // a coin's quote is in CAD
    expect(out.on('stock:VEEA', '2026-10-27')?.close).toBe(6.0) // history is untouched
  })

  it('without quotes, is the same book', () => {
    expect(withQuotes(book, null, [])).toBe(book)
  })

  describe("around a split's day", () => {
    // 1-for-20 on Oct 28; the last run stored Oct 27's close before it knew
    const SPLIT: Split = { symbol: 'XYZ', day: '2026-10-28', ratio: 0.05, counted: true }
    const quote: LiveQuote = { price: 10.2, currency: 'USD', at: NOW.toISOString(), split: { day: '2026-10-28', ratio: 0.05 } }
    const latest = (close: number | null, q: LiveQuote, splits: Split[] = [], keep?: 'book' | 'market') => {
      const stored = close === null ? [] : [{ day: '2026-10-27', close, currency: 'USD' as const }]
      return withQuotes(new PriceBook(new Map([['stock:XYZ', stored]])), { fetchedAt: NOW.toISOString(), quotes: { 'stock:XYZ': q } }, splits, keep).latest('stock:XYZ')?.close
    }

    it('puts the price back on the old shares while the stored closes are on them', () => {
      expect(latest(0.5, quote)).toBeCloseTo(0.51)
      expect(latest(0.31, quote)).toBeCloseTo(0.51) // a big move is still nearer the old shares
    })

    it('leaves it alone when the stored closes are already on the new ones', () => {
      expect(latest(10, quote)).toBe(10.2)
      expect(latest(6, quote)).toBe(10.2)
      expect(latest(null, quote)).toBe(10.2)
    })

    it('leaves it alone once the split is stored, even a few days off', () => {
      expect(latest(10, quote, [SPLIT])).toBe(10.2)
      expect(latest(0.5, quote, [{ ...SPLIT, day: '2026-10-26' }])).toBe(10.2)
      expect(latest(0.5, quote, [{ ...SPLIT, symbol: 'OTHR' }])).toBeCloseTo(0.51)
    })

    it('drops a price from before the split, which may be on either shares', () => {
      const evening = '2026-10-27T20:00:00Z'
      expect(latest(10, { price: 0.52, currency: 'USD', at: evening }, [SPLIT])).toBe(10) // refreshed before the run that stored it
      expect(latest(0.5, { ...quote, at: evening })).toBe(0.5) // listed this morning, last priced yesterday
    })

    it('leaves the price of a spin-off alone, listed or stored', () => {
      const spinOff = { day: '2026-10-28', ratio: 1.281 }
      expect(latest(13, { ...quote, split: spinOff })).toBe(10.2)
      expect(latest(13, { ...quote, split: spinOff }, [{ ...SPLIT, ...spinOff, counted: false }])).toBe(10.2)
    })

    it('keeps the market price where shares to buy are counted', () => {
      expect(latest(0.5, quote, [], 'market')).toBe(10.2)
      expect(latest(0.5, { ...quote, at: '2026-10-27T20:00:00Z' }, [], 'market')).toBe(0.5)
    })
  })
})

describe('withLiveClose', () => {
  const closes = [
    { day: '2026-10-27', close: 80000, currency: 'USD' as const },
    { day: '2026-10-28', close: 81000, currency: 'USD' as const },
  ]
  const quote = { price: 113400, currency: 'CAD' as const, at: NOW.toISOString() }

  it("ends the chart's series at the live price, in the series' own currency", () => {
    expect(withLiveClose(closes, quote, 1.4, [])).toEqual([closes[0], { day: '2026-10-28', close: 81000, currency: 'USD' }])
    const usd = withLiveClose(closes, { ...quote, price: 112000 }, 1.4, []).at(-1)
    expect(usd).toEqual({ day: '2026-10-28', close: 80000, currency: 'USD' }) // C$112,000 at 1.4
  })

  it('leaves the series alone without a quote, or without a rate to convert one', () => {
    expect(withLiveClose(closes, undefined, 1.4, [])).toBe(closes)
    expect(withLiveClose(closes, quote, null, [])).toBe(closes)
  })

  it("keeps the series on one kind of shares on a split's day", () => {
    const old = [{ day: '2026-10-26', close: 0.48, currency: 'USD' as const }, { day: '2026-10-27', close: 0.5, currency: 'USD' as const }]
    const live: LiveQuote = { price: 10.2, currency: 'USD', at: NOW.toISOString(), split: { day: '2026-10-28', ratio: 0.05 } }
    expect(withLiveClose(old, live, null, []).at(-1)!.close).toBeCloseTo(0.51)
    const stored: Split[] = [{ symbol: 'XYZ', day: '2026-10-28', ratio: 0.05, counted: true }]
    expect(withLiveClose(old, { ...live, at: '2026-10-27T20:00:00Z' }, null, stored)).toBe(old)
  })
})

describe('fetchQuotes', () => {
  it('prices each stock from Yahoo and the coins in one CoinGecko call, naming what it missed', async () => {
    const calls: string[] = []
    const fake = async (url: string) => {
      calls.push(url)
      if (url.includes('VEEA')) return Response.json(yahoo(6.18))
      if (url.includes('XRPN')) return new Response('Too Many Requests', { status: 429 })
      return Response.json([{ symbol: 'btc', market_cap_rank: 1, current_price: 113481, last_updated: '2026-10-28T18:10:00Z' }])
    }
    const out = await fetchQuotes(
      [
        { symbol: 'VEEA', assetType: 'stock' },
        { symbol: 'XRPN', assetType: 'stock' },
        { symbol: 'BTC', assetType: 'crypto' },
        { symbol: 'BONK', assetType: 'crypto' },
      ],
      fake,
      NOW,
    )
    expect(Object.keys(out.quotes.quotes).sort()).toEqual(['crypto:BTC', 'stock:VEEA'])
    expect(out.missing).toEqual(['XRPN', 'BONK'])
    expect(out.quotes.fetchedAt).toBe(NOW.toISOString())
    expect(calls.filter((c) => c.includes('coingecko'))).toHaveLength(1)
  })

  it('a network failure misses that source, never throws', async () => {
    const out = await fetchQuotes([{ symbol: 'VEEA', assetType: 'stock' }], async () => {
      throw new Error('offline')
    }, NOW)
    expect(out.missing).toEqual(['VEEA'])
  })
})

describe('refreshPrices', () => {
  const RY = { symbol: 'RY.TO', assetType: 'stock' as const }
  const at = NOW.getTime() / 1000
  const prices: Record<string, unknown> = { 'RY.TO': yahoo(286, 'CAD', at), 'XIU.TO': yahoo(45, 'CAD', at), SPY: yahoo(690, 'USD', at) }
  const fake = async (url: string) => {
    const symbol = decodeURIComponent(/chart\/([^?]+)/.exec(url)?.[1] ?? '')
    return symbol in prices ? Response.json(prices[symbol]) : new Response('Not Found', { status: 404 })
  }

  it("adds the day to the portfolio's days, so Today is today's move", async () => {
    const day = (closes: number[], currency: 'CAD' | 'USD') => closes.map((close, i) => ({ day: `2026-10-2${6 + i}`, close, currency }))
    const book = new PriceBook(
      new Map([
        ['stock:RY.TO', day([270, 280], 'CAD')],
        ['stock:XIU.TO', day([43, 44], 'CAD')],
        ['stock:SPY', day([670, 680], 'USD')],
      ]),
    )
    const buy = { side: 'buy' as const, account: 'tfsa' as const, ...RY, qty: 1, price: 270, currency: 'CAD' as const, fxRateCad: null, day: '2026-10-26', factor: 1 }
    const fresh = await refreshPrices([RY], fake, NOW)
    const live = withQuotes(book, decodeQuotes(fresh.cookie!, NOW), [])
    const g = growth([buy], live, new FxRates([{ day: '2026-10-26', usdCad: 1.4 }]))!
    expect(g.days).toEqual(['2026-10-26', '2026-10-27', '2026-10-28'])
    expect(g.gainCad.at(-1)).toBeCloseTo(6) // C$280 at the last close, C$286 live
  })

  it("counts and names only the owner's assets, not the benchmarks it also prices", async () => {
    expect(await refreshPrices([RY, RY], fake, NOW)).toMatchObject({ ok: true, message: 'Live prices for 1 of 1.' })
    const some = await refreshPrices([RY, { symbol: 'NOPE', assetType: 'stock' }], fake, NOW)
    expect(some).toMatchObject({ ok: true, message: "Live prices for 1 of 2. No answer for NOPE: those keep the last run's price." })
    const oneBenchmark = await refreshPrices([RY], async (url) => (url.includes('SPY') ? new Response('', { status: 429 }) : fake(url)), NOW)
    expect(oneBenchmark).toMatchObject({ ok: true, message: 'Live prices for 1 of 1.' }) // one is enough for the day
    // a benchmark the owner holds counts like any other
    expect(await refreshPrices([RY, { symbol: 'SPY', assetType: 'stock' }], fake, NOW)).toMatchObject({ message: 'Live prices for 2 of 2.' })
  })

  it('says Today stays at the last close when neither benchmark answered', async () => {
    const out = await refreshPrices([RY], async (url) => (url.includes('RY.TO') ? fake(url) : new Response('', { status: 429 })), NOW)
    expect(out).toMatchObject({
      ok: true,
      message: "Live prices for 1 of 1. No answer for the benchmarks, XIU.TO and SPY: Today keeps the last close's move.",
    })
  })

  it('keeps nothing when none of the assets was priced, even with the benchmarks', async () => {
    const none = await refreshPrices([{ symbol: 'NOPE', assetType: 'stock' }], fake, NOW)
    expect(none.cookie).toBeNull()
    expect(none.ok).toBe(false)
    expect(none.message).toMatch(/^No live prices/)
  })

  it('says it failed when the prices are too many for a cookie, instead of losing them in silence', async () => {
    const many = Array.from({ length: 400 }, (_, i) => ({ symbol: `S${i}.TO`, assetType: 'stock' as const }))
    const over = await refreshPrices(many, async () => Response.json(yahoo(123.45, 'CAD', at)), NOW)
    expect(over.cookie).toBeNull()
    expect(over.ok).toBe(false)
    expect(over.message).toBe("Too many assets to keep live prices for (400). Showing the last run's.")
  })
})
