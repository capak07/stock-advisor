import { describe, expect, it } from 'vitest'
import { NOW_MAX, fetchNow, parseNow } from './spikes-now'

/** Yahoo's chart answer for a stock at `price`, with the day's high so far (left out when null); made-up values. */
const chart = (price: number, dayHigh: number | null = price * 1.2) => ({
  chart: {
    result: [
      {
        meta: {
          currency: 'USD',
          symbol: 'ZZAA',
          regularMarketPrice: price,
          regularMarketDayHigh: dayHigh ?? undefined,
          regularMarketTime: 1_780_000_000,
        },
      },
    ],
    error: null,
  },
})

describe('parseNow', () => {
  it('reads the price, the day high and the time', () => {
    expect(parseNow(chart(3.45, 4.1))).toEqual({ price: 3.45, dayHigh: 4.1, at: new Date(1_780_000_000 * 1000).toISOString() })
  })

  it('keeps a price without a day high', () => {
    expect(parseNow(chart(3.45, null))).toMatchObject({ price: 3.45, dayHigh: null })
  })

  it('is null without a price, or for a price not in US dollars', () => {
    const noPrice = chart(3.45)
    delete (noPrice.chart.result[0].meta as Partial<typeof noPrice.chart.result[0]['meta']>).regularMarketPrice
    expect(parseNow(noPrice)).toBeNull()
    expect(parseNow({ chart: { result: null, error: { code: 'Not Found' } } })).toBeNull()
    expect(parseNow(null)).toBeNull()
    const cad = chart(3.45)
    cad.chart.result[0].meta.currency = 'CAD'
    expect(parseNow(cad)).toBeNull()
  })
})

describe('fetchNow', () => {
  it('prices the symbols Yahoo answers for and names the rest', async () => {
    const fake = async (url: string) => {
      if (url.includes('/ZZAA?')) return Response.json(chart(1.5))
      if (url.includes('/ZZBB?')) return Response.json(chart(0.82, 0.9))
      return new Response('Too Many Requests', { status: 429 })
    }
    const out = await fetchNow(['ZZAA', 'ZZBB', 'ZZCC'], fake)
    expect(Object.keys(out.quotes).sort()).toEqual(['ZZAA', 'ZZBB'])
    expect(out.quotes.ZZBB).toMatchObject({ price: 0.82, dayHigh: 0.9 })
    expect(out.missing).toEqual(['ZZCC'])
  })

  it(`asks for the first ${NOW_MAX} symbols only, at most 6 at a time`, async () => {
    expect(NOW_MAX).toBe(60)
    const asked: string[] = []
    let inFlight = 0
    let most = 0
    const fake = async (url: string) => {
      asked.push(url)
      inFlight += 1
      most = Math.max(most, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 1))
      inFlight -= 1
      return Response.json(chart(2))
    }
    const symbols = Array.from({ length: 70 }, (_, i) => `ZQ${String(i).padStart(2, '0')}`)
    const out = await fetchNow(symbols, fake)
    expect(asked).toHaveLength(60)
    expect(Object.keys(out.quotes)).toHaveLength(60)
    expect(out.quotes.ZQ59).toBeDefined()
    expect(out.quotes.ZQ60).toBeUndefined()
    expect(out.missing).toEqual([])
    expect(most).toBeLessThanOrEqual(6)
  })

  it("asks the chart base YAHOO_CHART_URL names (the e2e stub), a class share's dot as a dash", async () => {
    const before = process.env.YAHOO_CHART_URL
    process.env.YAHOO_CHART_URL = 'http://127.0.0.1:9/chart'
    try {
      const asked: string[] = []
      await fetchNow(['ZZAA', 'ZZ.B'], async (url: string) => {
        asked.push(url)
        return Response.json(chart(2))
      })
      expect(asked).toEqual(['http://127.0.0.1:9/chart/ZZAA?range=1d&interval=1d', 'http://127.0.0.1:9/chart/ZZ-B?range=1d&interval=1d'])
    } finally {
      if (before === undefined) delete process.env.YAHOO_CHART_URL
      else process.env.YAHOO_CHART_URL = before
    }
  })

  it('asks once per symbol and never throws when fetch does', async () => {
    let calls = 0
    const out = await fetchNow(['ZZAA', 'ZZAA'], async () => {
      calls += 1
      throw new Error('offline')
    })
    expect(calls).toBe(1)
    expect(out).toEqual({ quotes: {}, missing: ['ZZAA'] })
  })
})
