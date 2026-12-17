import { describe, expect, it } from 'vitest'
import {
  AUTO_EVERY,
  NOW_MAX,
  askedSymbols,
  autoSchedule,
  fetchNow,
  isListDay,
  nowMessage,
  nowStatus,
  parseNow,
  tradedSince,
  type NowQuote,
} from './spikes-now'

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

/** 9:30 AM New York on the day of `chart`'s price (Thu 2026-05-28, priced at 4:26 PM), and the day before. */
const SAME_DAY = 1_779_975_000
const DAY_BEFORE = SAME_DAY - 86_400

/** `chart` with one daily bar opening at `open` (null as Yahoo sometimes sends it), stamped `stamp`. */
const withBar = (price: number, open: number | null, stamp = SAME_DAY) => ({
  chart: {
    result: [{ ...chart(price).chart.result[0], timestamp: [stamp], indicators: { quote: [{ open: [open] }] } }],
    error: null,
  },
})

/** `withBar` with the day's low and high in the meta, as Yahoo sends them. */
const carried = (price: number, open: number, dayLow: number, dayHigh: number) => {
  const body = withBar(price, open)
  Object.assign(body.chart.result[0].meta, { regularMarketDayLow: dayLow, regularMarketDayHigh: dayHigh })
  return body
}

/** Yahoo's 5-minute chart of the same day: bars from 9:30 AM opening at `opens`. */
const fiveMinute = (opens: number[], stamp = SAME_DAY) => ({
  chart: {
    result: [{ ...chart(3.9).chart.result[0], timestamp: opens.map((_, i) => stamp + i * 300), indicators: { quote: [{ open: opens }] } }],
    error: null,
  },
})

describe('parseNow', () => {
  it('reads the price, the day high and the time, with no open when there is no bar', () => {
    expect(parseNow(chart(3.45, 4.1))).toEqual({
      price: 3.45,
      dayHigh: 4.1,
      open: null,
      at: new Date(1_780_000_000 * 1000).toISOString(),
    })
  })

  it("reads today's open from the day's bar", () => {
    expect(parseNow(withBar(3.45, 3.1))).toMatchObject({ price: 3.45, open: 3.1 })
  })

  it('has no open when the bar has none, a non-positive one, or is from another New York day than the price', () => {
    expect(parseNow(withBar(3.45, null))).toMatchObject({ price: 3.45, open: null })
    expect(parseNow(withBar(3.45, 0))).toMatchObject({ price: 3.45, open: null })
    expect(parseNow(withBar(3.45, 3.1, DAY_BEFORE))).toMatchObject({ price: 3.45, open: null })
  })

  it("drops an open outside the day's low and high: Yahoo carried the day before's open into today's bar", () => {
    // SKIL 2026-12-17 9:35 AM: today's bar opened at 1.99 (Dec 16's open) under the day's low of 3.72
    expect(parseNow(carried(3.9, 1.99, 3.72, 4.62))).toMatchObject({ price: 3.9, open: null })
    expect(parseNow(carried(3.9, 5.1, 3.72, 4.62))).toMatchObject({ price: 3.9, open: null })
    expect(parseNow(carried(3.9, 3.78, 3.72, 4.62))).toMatchObject({ price: 3.9, open: 3.78 })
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

  it("takes a carried-over open from the day's first five-minute bar instead, asking once more for that stock only", async () => {
    const asked: string[] = []
    const fake = async (url: string) => {
      asked.push(url)
      if (url.includes('/ZZAA?') && url.includes('interval=1d')) return Response.json(carried(3.9, 1.99, 3.72, 4.62))
      if (url.includes('/ZZAA?') && url.includes('interval=5m')) return Response.json(fiveMinute([3.78, 3.84]))
      if (url.includes('/ZZBB?')) return Response.json(carried(1.2, 1.1, 1.05, 1.3))
      return new Response('Not Found', { status: 404 })
    }
    const out = await fetchNow(['ZZAA', 'ZZBB'], fake)
    expect(out.quotes.ZZAA).toMatchObject({ price: 3.9, open: 3.78 })
    expect(out.quotes.ZZBB).toMatchObject({ price: 1.2, open: 1.1 })
    expect(asked.filter((u) => u.includes('interval=5m'))).toHaveLength(1)
  })

  it('leaves the open out when the five-minute bars are from another day or Yahoo fails', async () => {
    const fake = async (url: string) => {
      if (url.includes('interval=1d')) return Response.json(carried(3.9, 1.99, 3.72, 4.62))
      if (url.includes('/ZZAA?')) return Response.json(fiveMinute([3.78], DAY_BEFORE))
      return new Response('Too Many Requests', { status: 429 })
    }
    const out = await fetchNow(['ZZAA', 'ZZBB'], fake)
    expect(out.quotes.ZZAA).toMatchObject({ price: 3.9, open: null })
    expect(out.quotes.ZZBB).toMatchObject({ price: 3.9, open: null })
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

/** A quote at `at` (made-up price). */
const at = (iso: string): NowQuote => ({ price: 1.45, dayHigh: 1.5, open: 1.4, at: iso })

describe('tradedSince', () => {
  // the list of Monday 2026-12-07: before the open, Yahoo's chart still shows Friday's regular session
  it("counts a quote from before the list's New York day as not traded yet, across a weekend", () => {
    expect(tradedSince(at('2026-12-04T21:00:00Z'), '2026-12-07')).toBe(false) // Friday 4:00 PM New York
    expect(tradedSince(at('2026-12-07T03:00:00Z'), '2026-12-07')).toBe(false) // Sunday 10:00 PM New York
  })

  it("counts a quote from the list's day or later as now", () => {
    expect(tradedSince(at('2026-12-07T05:00:00Z'), '2026-12-07')).toBe(true) // Monday 12:00 AM New York
    expect(tradedSince(at('2026-12-07T14:31:00Z'), '2026-12-07')).toBe(true) // Monday 9:31 AM
    expect(tradedSince(at('2026-12-08T15:00:00Z'), '2026-12-07')).toBe(true) // Tuesday
  })
})

describe('nowMessage', () => {
  const today = at('2026-12-07T15:00:00Z')
  const friday = at('2026-12-04T21:00:00Z')

  it('counts the live prices of the stocks asked', () => {
    expect(nowMessage({ ZZAA: today, ZZBB: today }, '2026-12-07', 3)).toEqual({ ok: true, message: 'Live prices for 2 of 3.' })
  })

  it('says how many have not traded yet today', () => {
    expect(nowMessage({ ZZAA: today, ZZBB: friday, ZZCC: friday }, '2026-12-07', 4)).toEqual({
      ok: true,
      message: 'Live prices for 1 of 4; 2 not traded yet today.',
    })
  })

  it('says live prices start at the open when none has traded yet today', () => {
    expect(nowMessage({ ZZAA: friday }, '2026-12-07', 1)).toEqual({
      ok: true,
      message: 'No trades yet today: live prices start at the 9:30 AM open.',
    })
  })

  it("says Yahoo didn't answer when there are no quotes at all", () => {
    expect(nowMessage({}, '2026-12-07', 2)).toEqual({ ok: false, message: "No live prices: Yahoo didn't answer." })
    expect(nowMessage({}, '2026-12-07', 61)).toEqual({ ok: false, message: "No live prices: Yahoo didn't answer." })
  })

  it(`says only the first ${NOW_MAX} were asked on a longer list`, () => {
    expect(nowMessage({ ZZAA: today }, '2026-12-07', 61)).toEqual({
      ok: true,
      message: 'Live prices for 1 of 60. Only the first 60 of 61 were asked.',
    })
    expect(nowMessage({ ZZAA: today, ZZBB: friday }, '2026-12-07', 75).message).toBe(
      'Live prices for 1 of 60; 1 not traded yet today. Only the first 60 of 75 were asked.',
    )
    expect(nowMessage({ ZZAA: friday }, '2026-12-07', 61).message).toBe(
      'No trades yet today: live prices start at the 9:30 AM open. Only the first 60 of 61 were asked.',
    )
    expect(nowMessage({ ZZAA: today }, '2026-12-07', 60).message).toBe('Live prices for 1 of 60.')
  })
})

describe('autoSchedule', () => {
  // the list of Monday 2026-12-07 (EST: New York is UTC-5)
  it("asks every minute during the regular session of the list's day, from 9:30 AM to before 4:00 PM New York", () => {
    const minute = { updates: 'minute', next: AUTO_EVERY }
    expect(autoSchedule('2026-12-07', '2026-12-07T14:30:00Z')).toEqual(minute) // 9:30 AM
    expect(autoSchedule('2026-12-07', '2026-12-07T20:59:59Z')).toEqual(minute) // 3:59:59 PM
    expect(AUTO_EVERY).toBe(60_000)
  })

  it("before the open on the list's day, asks again 5 seconds after 9:30 AM", () => {
    expect(autoSchedule('2026-12-07', '2026-12-07T13:24:00Z')).toEqual({ updates: 'open', next: (66 * 60 + 5) * 1000 }) // 8:24 AM
    expect(autoSchedule('2026-12-07', '2026-12-07T14:29:59.500Z')).toEqual({ updates: 'open', next: 5_500 }) // 9:29:59.5 AM
  })

  it("stops at 4:00 PM, on any other day, and on a weekend even when it is the list's day", () => {
    const none = { updates: null, next: null }
    expect(autoSchedule('2026-12-07', '2026-12-07T21:00:00Z')).toEqual(none) // 4:00 PM
    expect(autoSchedule('2026-12-04', '2026-12-07T16:00:00Z')).toEqual(none) // Friday's list on Monday at 11:00 AM
    expect(autoSchedule('2026-12-04', '2026-12-07T13:00:00Z')).toEqual(none) // Friday's list on Monday before the open
    expect(autoSchedule('2026-12-07', '2026-12-08T16:00:00Z')).toEqual(none) // the next day
    expect(autoSchedule('2026-12-05', '2026-12-05T13:00:00Z')).toEqual(none) // a Saturday morning
  })
})

describe('nowStatus', () => {
  const result = { ok: true, message: 'Live prices for 9 of 10.', quotes: {}, at: Date.parse('2026-12-07T17:31:00Z') }

  it('is the message and the New York time of the prices', () => {
    expect(nowStatus({ ...result, updates: null, next: null })).toBe('Live prices for 9 of 10. 12:31 PM New York time.')
  })

  it('says the prices update every minute while they do, and from the open before it', () => {
    expect(nowStatus({ ...result, updates: 'minute', next: AUTO_EVERY })).toBe(
      'Live prices for 9 of 10. 12:31 PM New York time. Updates every minute.',
    )
    expect(nowStatus({ ...result, updates: 'open', next: 5_000 })).toBe(
      'Live prices for 9 of 10. 12:31 PM New York time. Updates every minute from the 9:30 AM open.',
    )
  })
})

describe('askedSymbols', () => {
  it(`is the first ${NOW_MAX} distinct symbols in list order`, () => {
    const symbols = Array.from({ length: 61 }, (_, i) => `ZQ${String(i).padStart(2, '0')}`)
    expect(askedSymbols(symbols)).toEqual(symbols.slice(0, 60))
    expect(askedSymbols(['ZZBB', 'ZZAA', 'ZZBB'])).toEqual(['ZZBB', 'ZZAA'])
  })
})

describe('isListDay', () => {
  it('takes an ISO date only', () => {
    expect(isListDay('2026-12-07')).toBe(true)
    for (const bad of ['2026-12-7', '2026-02-30', '2026-12-07T00:00:00Z', '', 'today', 20261207, null]) {
      expect(isListDay(bad)).toBe(false)
    }
  })
})
