import { describe, expect, it } from 'vitest'
import { afterhoursSchedule, extendedMessage, extendedSchedule, fetchExtendedNow, forecastSchedule, parseExtendedNow } from './extended-now'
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

describe('forecastSchedule (the Pre-market forecast, result day Tue 2026-12-08)', () => {
  const minute = { updates: 'minute', next: AUTO_EVERY }
  const never = { updates: null, next: null }

  it('waits before 4:00 AM on the result day: hourly on a day before it, then 5 seconds after 4:00', () => {
    expect(forecastSchedule('2026-12-08', at('21:00:00'))).toEqual({ updates: 'early', next: 3_600_000 })
    expect(forecastSchedule('2026-12-08', at('23:59:00'))).toEqual({ updates: 'early', next: 3_600_000 })
    expect(forecastSchedule('2026-12-08', at('03:30:00', '2026-12-08'))).toEqual({ updates: 'early', next: 30 * 60_000 + 5_000 })
    // a Friday night is for Monday: through the weekend it waits too
    expect(forecastSchedule('2026-12-07', at('21:00:00', '2026-12-04'))).toEqual({ updates: 'early', next: 3_600_000 })
    expect(forecastSchedule('2026-12-07', at('12:00:00', '2026-12-05'))).toEqual({ updates: 'early', next: 3_600_000 })
  })

  it('asks every minute from 4:00 AM to before 8:00 PM on the result day, then never', () => {
    expect(forecastSchedule('2026-12-08', at('04:00:00', '2026-12-08'))).toEqual(minute)
    expect(forecastSchedule('2026-12-08', at('19:59:00', '2026-12-08'))).toEqual(minute)
    expect(forecastSchedule('2026-12-08', at('20:00:00', '2026-12-08'))).toEqual(never)
    expect(forecastSchedule('2026-12-08', at('09:00:00', '2026-12-09'))).toEqual(never)
  })
})

describe('afterhoursSchedule (the After-hours forecast of Mon 2026-12-07)', () => {
  const minute = { updates: 'minute', next: AUTO_EVERY }
  const never = { updates: null, next: null }

  it('asks every minute on the day until before 8:00 PM', () => {
    expect(afterhoursSchedule('2026-12-07', at('16:12:00'))).toEqual(minute)
    expect(afterhoursSchedule('2026-12-07', at('19:59:00'))).toEqual(minute)
  })

  it('never from 8:00 PM, nor the next day', () => {
    expect(afterhoursSchedule('2026-12-07', at('20:00:00'))).toEqual(never)
    expect(afterhoursSchedule('2026-12-07', at('09:00:00', '2026-12-08'))).toEqual(never)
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
    // Yahoo's regular-market time is the 4:00 PM close of the same Monday: the bar is measured from that close
    expect(parseExtendedNow(chart(T, [2.9, 2.97, null]))).toEqual({
      price: 2.97,
      dayHigh: null,
      open: null,
      at: new Date(T[1] * 1000).toISOString(),
      fromClose: { close: 2.23, session: 'post' },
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

  /** Epoch seconds of New York's clock (EST) on Tue 2026-12-08 or `date`. */
  const s = (clock: string, date = '2026-12-08') => Date.parse(`${date}T${clock}-05:00`) / 1000

  it("also gives the day's first traded pre-market bar, its close and its bar's end (the forecast's R)", () => {
    // 3:55 AM is before the pre-market, 4:00 did not trade, 4:12:13 is Yahoo's live tick (off the 5-minute grid)
    const stamps = [s('03:55:00'), s('04:00:00'), s('04:05:00'), s('04:10:00'), s('04:12:13')]
    const q = parseExtendedNow(chart(stamps, [1.9, null, 2, 2.1, 2.2]))
    expect(q?.price).toBe(2.2)
    expect(q?.firstPremarket).toEqual({ price: 2, at: new Date(`2026-12-08T04:10:00-05:00`).toISOString() })
  })

  it('gives no first pre-market bar when the day has none: only regular bars, only a live tick, or another day', () => {
    const regular = parseExtendedNow(chart([s('09:30:00'), s('09:35:00')], [3, 3.1]))
    expect(regular?.price).toBe(3.1)
    expect(regular && 'firstPremarket' in regular).toBe(false)
    expect(parseExtendedNow(chart([s('04:02:13')], [2]))?.firstPremarket).toBeUndefined()
    // yesterday's pre-market does not count for a latest bar of today
    expect(parseExtendedNow(chart([s('04:05:00', '2026-12-07'), s('10:00:00')], [2, 3]))?.firstPremarket).toBeUndefined()
    // nor with no traded bar (the regular session's price)
    expect(parseExtendedNow(chart([s('04:05:00')], [null]))?.firstPremarket).toBeUndefined()
  })

  /** The chart with Yahoo's split events: `splits` as Yahoo keys them, by their time in seconds. */
  const withSplits = (stamps: number[], closes: (number | null)[], splits: unknown) => {
    const body = chart(stamps, closes)
    return { chart: { ...body.chart, result: [{ ...body.chart.result[0], events: { splits } }] } }
  }

  it("names the chart day's split: its New York day and Yahoo's ratio (1-for-20 is 1 over 20)", () => {
    // a 1-for-20 reverse split dated at the 9:30 AM open, read at 8:05 AM: the pre-market trade is already post-split
    const split = { date: s('09:30:00'), numerator: 1, denominator: 20, splitRatio: '1:20' }
    const q = parseExtendedNow(withSplits([s('08:00:00'), s('08:05:00')], [5.7, 5.88], { [String(split.date)]: split }))
    expect(q?.price).toBe(5.88)
    expect(q?.split).toEqual({ day: '2026-12-08', numerator: 1, denominator: 20 })
    // with no traded bar too (the regular session's price)
    expect(parseExtendedNow(withSplits([], [], { a: split }))?.split).toEqual({ day: '2026-12-08', numerator: 1, denominator: 20 })
  })

  it('takes the latest of several splits, and none from an answer without a usable one', () => {
    const early = { date: s('09:30:00', '2026-12-07'), numerator: 2, denominator: 1 }
    const late = { date: s('09:30:00'), numerator: 1, denominator: 5 }
    expect(parseExtendedNow(withSplits([s('08:05:00')], [3], { a: late, b: early }))?.split).toEqual({ day: '2026-12-08', numerator: 1, denominator: 5 })
    const plain = parseExtendedNow(chart([s('08:05:00')], [3]))
    expect(plain && 'split' in plain).toBe(false)
    for (const bad of [{}, null, [], { a: { date: s('09:30:00'), numerator: 0, denominator: 20 } }, { a: { date: 'x', numerator: 1, denominator: 20 } }, { a: { date: s('09:30:00'), numerator: 1 } }]) {
      const q = parseExtendedNow(withSplits([s('08:05:00')], [3], bad))
      expect(q && 'split' in q).toBe(false)
    }
  })
})

describe('parseExtendedNow: the close the latest trade is measured from, as a broker shows it', () => {
  /** Epoch seconds of New York's clock (EST) on Tue 2026-12-08 or `date`. */
  const s = (clock: string, date = '2026-12-08') => Date.parse(`${date}T${clock}-05:00`) / 1000
  /** Yahoo's regular-market time after Tuesday's close: one second past 4:00 PM. */
  const closed = s('16:00:01')

  it("after the close, from that day's close: after hours", () => {
    const body = chart([s('19:50:00'), s('19:55:00')], [0.55, 0.5553], { regularMarketPrice: 0.399, regularMarketTime: closed, chartPreviousClose: 0.227 })
    expect(parseExtendedNow(body)?.fromClose).toEqual({ close: 0.399, session: 'post' })
    // the first after-hours bar starts at 4:00 PM, a second before Yahoo's regular-market time
    const first = chart([s('16:00:00')], [0.42], { regularMarketPrice: 0.399, regularMarketTime: closed })
    expect(parseExtendedNow(first)?.fromClose).toEqual({ close: 0.399, session: 'post' })
  })

  it('before the open, from the last close: pre-market', () => {
    const body = chart([s('08:00:00', '2026-12-09')], [0.6], { regularMarketPrice: 0.399, regularMarketTime: closed, chartPreviousClose: 0.227 })
    expect(parseExtendedNow(body)?.fromClose).toEqual({ close: 0.399, session: 'pre' })
  })

  it('during the day, from the close before it: today', () => {
    const body = chart([s('10:00:00')], [0.45], { regularMarketPrice: 0.45, regularMarketTime: s('10:04:00'), chartPreviousClose: 0.227 })
    expect(parseExtendedNow(body)?.fromClose).toEqual({ close: 0.227, session: 'day' })
    expect(parseExtendedNow(chart([s('15:55:00')], [0.45], { previousClose: 0.3 }))?.fromClose).toEqual({ close: 0.3, session: 'day' })
  })

  it("takes the day's hours from Yahoo's trading period when it is that day's: on a 1:00 PM close, 1:30 PM is after hours", () => {
    const day = '2026-11-27' // the day after Thanksgiving: the regular session ends at 1:00 PM
    const meta = { regularMarketPrice: 1.8, regularMarketTime: s('13:00:01', day), chartPreviousClose: 1.5 }
    const period = (date: string) => ({ regular: { start: s('09:30:00', date), end: s('13:00:00', date) } })
    expect(parseExtendedNow(chart([s('13:30:00', day)], [2], { ...meta, currentTradingPeriod: period(day) }))?.fromClose).toEqual({
      close: 1.8,
      session: 'post',
    })
    // another day's trading period is not this bar's: the usual 9:30 AM to 4:00 PM
    expect(parseExtendedNow(chart([s('13:30:00', day)], [2], { ...meta, currentTradingPeriod: period('2026-11-30') }))?.fromClose).toEqual({
      close: 1.5,
      session: 'day',
    })
  })

  it('gives none when Yahoo leaves the close out or its time does not fit the session', () => {
    // during the day with no previous close
    expect(parseExtendedNow(chart([s('10:00:00')], [3], { regularMarketTime: s('10:04:00') }))?.fromClose).toBeUndefined()
    // after hours, a regular-market time of another day is not that day's close
    expect(parseExtendedNow(chart([s('17:00:00')], [3], { regularMarketTime: s('16:00:01', '2026-12-07') }))?.fromClose).toBeUndefined()
    // before the open, a regular-market time of the same day is not the last close
    expect(parseExtendedNow(chart([s('08:00:00')], [3], { regularMarketTime: s('09:31:00') }))?.fromClose).toBeUndefined()
    // no regular-market time, or no positive close
    expect(parseExtendedNow(chart([s('17:00:00')], [3], { regularMarketTime: undefined }))?.fromClose).toBeUndefined()
    expect(parseExtendedNow(chart([s('10:00:00')], [3], { chartPreviousClose: 0 }))?.fromClose).toBeUndefined()
    // with no traded bar, the price is Yahoo's regular-market price: no change to show
    expect(parseExtendedNow(chart([s('17:00:00')], [null], { regularMarketTime: closed }))?.fromClose).toBeUndefined()
  })

  it('splits the sessions at 9:30 AM and 4:00 PM to the second', () => {
    const meta = { regularMarketPrice: 2, regularMarketTime: s('16:00:01', '2026-12-07'), chartPreviousClose: 1.8 }
    expect(parseExtendedNow(chart([s('09:25:00')], [2.1], meta))?.fromClose).toEqual({ close: 2, session: 'pre' })
    expect(parseExtendedNow(chart([s('09:29:59')], [2.1], meta))?.fromClose).toEqual({ close: 2, session: 'pre' })
    expect(parseExtendedNow(chart([s('09:30:00')], [2.1], meta))?.fromClose).toEqual({ close: 1.8, session: 'day' })
    expect(parseExtendedNow(chart([s('15:59:59')], [2.1], meta))?.fromClose).toEqual({ close: 1.8, session: 'day' })
  })

  it("reads the 4:00 PM bar at the day's close as the closing print, not an after-hours trade", () => {
    const meta = { regularMarketPrice: 2.4, regularMarketTime: closed, chartPreviousClose: 2 }
    expect(parseExtendedNow(chart([s('16:00:00')], [2.4], meta))?.fromClose).toEqual({ close: 2, session: 'day' })
    expect(parseExtendedNow(chart([s('16:00:00')], [2.5], meta))?.fromClose).toEqual({ close: 2.4, session: 'post' })
  })

  it("takes the day's hours from the chart's own trading periods first, in either of Yahoo's shapes", () => {
    const day = '2026-11-27'
    const meta = { regularMarketPrice: 1.8, regularMarketTime: s('13:00:01', day), chartPreviousClose: 1.5 }
    const own = { start: s('09:30:00', day), end: s('13:00:00', day) }
    const later = { regular: { start: s('09:30:00', '2026-11-30'), end: s('16:00:00', '2026-11-30') } }
    // with the extended sessions Yahoo gives {pre, regular, post}; the current period has already rolled to Monday
    const withPrePost = { tradingPeriods: { pre: [[]], regular: [[own]], post: [[]] }, currentTradingPeriod: later }
    expect(parseExtendedNow(chart([s('13:30:00', day)], [2], { ...meta, ...withPrePost }))?.fromClose).toEqual({ close: 1.8, session: 'post' })
    expect(parseExtendedNow(chart([s('12:55:00', day)], [2], { ...meta, ...withPrePost }))?.fromClose).toEqual({ close: 1.5, session: 'day' })
    // without them, a list of days
    expect(parseExtendedNow(chart([s('13:30:00', day)], [2], { ...meta, tradingPeriods: [[own]] }))?.fromClose).toEqual({ close: 1.8, session: 'post' })
  })

  it('reads New York time in summer (EDT) too', () => {
    const edt = (clock: string) => Date.parse(`2026-07-08T${clock}-04:00`) / 1000
    const meta = { regularMarketPrice: 5, regularMarketTime: edt('16:00:01'), chartPreviousClose: 4 }
    expect(parseExtendedNow(chart([edt('16:30:00')], [6], meta))?.fromClose).toEqual({ close: 5, session: 'post' })
    expect(parseExtendedNow(chart([edt('15:30:00')], [6], meta))?.fromClose).toEqual({ close: 4, session: 'day' })
  })

  it("on Monday's pre-market, from Friday's close", () => {
    const meta = { regularMarketPrice: 3, regularMarketTime: s('16:00:01', '2026-12-04'), chartPreviousClose: 3 }
    expect(parseExtendedNow(chart([s('08:00:00', '2026-12-07')], [3.3], meta))?.fromClose).toEqual({ close: 3, session: 'pre' })
  })

  it("during the day, takes Yahoo's previous close when the chart's is missing or not positive", () => {
    expect(parseExtendedNow(chart([s('10:00:00')], [3], { chartPreviousClose: 0, previousClose: 2.5 }))?.fromClose).toEqual({
      close: 2.5,
      session: 'day',
    })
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
  it('asks the 5-minute chart with the extended sessions and its splits, and leaves out a stock Yahoo did not price', async () => {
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
    expect(urls[0]).toMatch(/\/BRK-B\?range=1d&interval=5m&includePrePost=true&events=split$/)
  })
})
