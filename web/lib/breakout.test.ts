import { describe, expect, it } from 'vitest'
import { asksBreakouts, breakoutLabel, breakoutOf, fetchBreakouts } from './breakout'

const DAY = '2026-12-21' // a Monday; New York is UTC-5 in December
/** Epoch seconds of `hm` (New York) on `day`. */
const at = (hm: string, day = DAY) => Date.parse(`${day}T${hm}:00-05:00`) / 1000
const iso = (hm: string, day = DAY) => new Date(at(hm, day) * 1000).toISOString()

/** Yahoo's 5-minute chart from [start, high, close] bars (null: no trades in that bar). */
function chart(bars: [string, number | null, number | null][], day = DAY) {
  return {
    chart: {
      result: [
        {
          meta: { currency: 'USD' },
          timestamp: bars.map(([hm]) => at(hm, day)),
          indicators: { quote: [{ high: bars.map((b) => b[1]), close: bars.map((b) => b[2]) }] },
        },
      ],
    },
  }
}

/** A morning whose first 15 minutes top out at 1.15, then the 10:10 bar closes at 1.22. */
const MORNING: [string, number | null, number | null][] = [
  ['09:30', 1.1, 1.05],
  ['09:35', 1.15, 1.12],
  ['09:40', 1.12, 1.08],
  ['09:45', 1.16, 1.14], // a wick above the range high is not a breakout
  ['09:50', 1.17, 1.15], // a close at the range high is not above it
  ['09:55', 1.14, 1.1],
  ['10:00', 1.13, 1.11],
  ['10:05', 1.15, 1.13],
  ['10:10', 1.24, 1.22],
  ['10:15', 1.3, 1.28],
]

describe('breakoutOf', () => {
  it("is the first completed bar from 9:45 that closes above the first 15 minutes' high: its close, at its close time", () => {
    expect(breakoutOf(chart(MORNING), DAY, iso('10:30'))).toEqual({ price: 1.22, at: iso('10:15') })
  })

  it('never counts a bar that has not closed yet', () => {
    expect(breakoutOf(chart(MORNING), DAY, iso('10:14'))).toBeNull()
    expect(breakoutOf(chart(MORNING), DAY, iso('10:15'))).toEqual({ price: 1.22, at: iso('10:15') })
  })

  it('builds the range from the range bars that traded', () => {
    const quiet = MORNING.map((b): [string, number | null, number | null] => (b[0] === '09:35' ? ['09:35', null, null] : b))
    // without the 9:35 bar the range high is 1.12, so the 9:45 bar's 1.14 is above it
    expect(breakoutOf(chart(quiet), DAY, iso('10:30'))).toEqual({ price: 1.14, at: iso('09:50') })
  })

  it('has none when no range bar traded', () => {
    const late = MORNING.filter(([hm]) => hm >= '09:45')
    expect(breakoutOf(chart(late), DAY, iso('10:30'))).toBeNull()
  })

  it("has none from another day's bars", () => {
    expect(breakoutOf(chart(MORNING, '2026-12-18'), DAY, iso('10:30'))).toBeNull()
  })

  it('stops at the 3:25 PM bar (closing 3:30)', () => {
    const range: [string, number | null, number | null][] = MORNING.slice(0, 3)
    expect(breakoutOf(chart([...range, ['15:25', 1.3, 1.2]]), DAY, iso('16:00'))).toEqual({ price: 1.2, at: iso('15:30') })
    expect(breakoutOf(chart([...range, ['15:30', 1.3, 1.2]]), DAY, iso('16:00'))).toBeNull()
  })

  it("skips Yahoo's live tick, off the 5-minute grid", () => {
    const body = chart(MORNING.slice(0, 3))
    const result = body.chart.result[0]
    result.timestamp.push(at('09:47') + 13)
    result.indicators.quote[0].high.push(1.3)
    result.indicators.quote[0].close.push(1.3)
    expect(breakoutOf(body, DAY, iso('10:30'))).toBeNull()
  })

  it('has none for an answer that is not a chart', () => {
    expect(breakoutOf(null, DAY, iso('10:30'))).toBeNull()
    expect(breakoutOf({ chart: { result: null } }, DAY, iso('10:30'))).toBeNull()
  })
})

describe('asksBreakouts', () => {
  it("asks on the list's day from 9:50 AM, once the first bar after the range can have closed", () => {
    expect(asksBreakouts(DAY, iso('09:49'))).toBe(false)
    expect(asksBreakouts(DAY, iso('09:50'))).toBe(true)
    expect(asksBreakouts(DAY, iso('17:00'))).toBe(true)
  })

  it("never asks on another day than the list's", () => {
    expect(asksBreakouts('2026-12-18', iso('10:30'))).toBe(false)
  })
})

describe('breakoutLabel', () => {
  it("says when it broke out on New York's clock and at what price", () => {
    expect(breakoutLabel({ price: 1.22, at: iso('10:15') })).toBe('Breaking out 10:15 · US$1.22')
    expect(breakoutLabel({ price: 0.7731, at: iso('13:05') })).toBe('Breaking out 1:05 · US$0.7731')
  })
})

describe('fetchBreakouts', () => {
  it("asks each stock's 5-minute chart once and keeps the ones that broke out", async () => {
    const asked: string[] = []
    const fake = async (url: string) => {
      asked.push(url)
      if (url.includes('/ZZAA?')) return Response.json(chart(MORNING))
      if (url.includes('/ZZBB?')) return Response.json(chart(MORNING.slice(0, 5)))
      return new Response('Too Many Requests', { status: 429 })
    }
    const out = await fetchBreakouts(['ZZAA', 'ZZBB', 'ZZCC'], DAY, iso('10:30'), fake)
    expect(out).toEqual({ ZZAA: { price: 1.22, at: iso('10:15') } })
    expect(asked).toHaveLength(3)
    expect(asked.every((u) => u.includes('range=1d&interval=5m'))).toBe(true)
  })
})
