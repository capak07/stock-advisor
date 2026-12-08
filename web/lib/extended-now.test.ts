import { describe, expect, it } from 'vitest'
import { extendedMessage, extendedSchedule, fetchExtendedNow, parseExtendedNow } from './extended-now'
import { AUTO_EVERY, nowStatus, type NowQuote } from './spikes-now'

/** Mon 2026-12-07 on New York's clock (EST, UTC-5). */
const at = (clock: string, date = '2026-12-07') => new Date(`${date}T${clock}-05:00`).toISOString()

describe('extendedSchedule', () => {
  const minute = { updates: 'minute', next: AUTO_EVERY }
  const never = { updates: null, next: null }

  it('asks every minute from 4:00 AM to before 8:00 PM on a weekday, up to the result day', () => {
    expect(extendedSchedule('2026-12-08', at('04:00:00'))).toEqual(minute)
    expect(extendedSchedule('2026-12-08', at('19:59:00'))).toEqual(minute)
    expect(extendedSchedule('2026-12-07', at('12:00:00'))).toEqual(minute)
  })

  it('before 4:00 AM on a weekday, asks again 5 seconds after 4:00', () => {
    expect(extendedSchedule('2026-12-08', at('03:59:00'))).toEqual({ updates: 'early', next: 65_000 })
    expect(extendedSchedule('2026-12-08', at('03:00:30'))).toEqual({ updates: 'early', next: 3_600_000 - 30_000 + 5_000 })
    expect(nowStatus({ ok: true, message: 'Live prices for 1 of 1.', quotes: {}, at: Date.parse(at('03:00:30')), updates: 'early', next: 1 })).toBe(
      'Live prices for 1 of 1. 3:00 AM New York time. Updates every minute from 4:00 AM.',
    )
  })

  it('stops after 8:00 PM, on a weekend and once the result day is past', () => {
    expect(extendedSchedule('2026-12-08', at('20:00:00'))).toEqual(never)
    expect(extendedSchedule('2026-12-07', at('10:00:00', '2026-12-08'))).toEqual(never)
    expect(extendedSchedule('2026-12-07', at('10:00:00', '2026-12-05'))).toEqual(never) // a Saturday
  })
})

/** Yahoo's 5-minute chart answer: bars at `stamps` (seconds) with `closes` (null: no trade), made-up values. */
const chart = (stamps: number[], closes: (number | null)[], meta: Record<string, unknown> = {}) => ({
  chart: {
    result: [
      {
        meta: { currency: 'USD', regularMarketPrice: 2.23, regularMarketTime: 1_796_677_200, ...meta },
        timestamp: stamps,
        indicators: { quote: [{ close: closes }] },
      },
    ],
    error: null,
  },
})

/** 7:20, 7:25 and 7:30 PM New York on Mon 2026-12-07. */
const T = [1_796_689_200, 1_796_689_500, 1_796_689_800]

describe('parseExtendedNow', () => {
  it('takes the last bar that traded, pre- and after-hours included', () => {
    expect(parseExtendedNow(chart(T, [2.9, 2.97, null]))).toEqual({
      price: 2.97,
      dayHigh: null,
      open: null,
      at: new Date(T[1] * 1000).toISOString(),
    })
  })

  it("falls back to the regular session's price with no traded bar", () => {
    expect(parseExtendedNow(chart(T, [null, null, null]))?.price).toBe(2.23)
    expect(parseExtendedNow(chart([], []))?.price).toBe(2.23)
  })

  it('refuses anything but a positive US$ price', () => {
    expect(parseExtendedNow(chart(T, [1, 2, 3], { currency: 'CAD' }))).toBeNull()
    expect(parseExtendedNow(chart([], [], { regularMarketPrice: 0 }))).toBeNull()
    expect(parseExtendedNow({ chart: { result: null } })).toBeNull()
    expect(parseExtendedNow(null)).toBeNull()
  })
})

describe('extendedMessage', () => {
  const q: NowQuote = { price: 1, dayHigh: null, open: null, at: at('19:30:00') }

  it('counts the stocks priced', () => {
    expect(extendedMessage({ A: q, B: q }, 3)).toEqual({ ok: true, message: 'Live prices for 2 of 3, pre- and after-hours included.' })
  })

  it("says when Yahoo didn't answer", () => {
    expect(extendedMessage({}, 3)).toEqual({ ok: false, message: "No live prices: Yahoo didn't answer." })
  })
})

describe('fetchExtendedNow', () => {
  it('asks the 5-minute chart with the extended sessions, and leaves out a stock Yahoo did not price', async () => {
    const urls: string[] = []
    const fake = async (url: string) => {
      urls.push(url)
      const body = url.includes('/BRK-B?') ? chart(T, [410, 411, 412]) : { chart: { result: null } }
      return new Response(JSON.stringify(body), { status: 200 })
    }
    const quotes = await fetchExtendedNow(['BRK.B', 'NOPE'], fake)
    expect(Object.keys(quotes)).toEqual(['BRK.B'])
    expect(quotes['BRK.B'].price).toBe(412)
    expect(urls).toHaveLength(2)
    expect(urls[0]).toMatch(/\/BRK-B\?range=1d&interval=5m&includePrePost=true$/)
  })
})
