import { describe, expect, it } from 'vitest'
import {
  EMPTY_LINE,
  FORECAST_LINE,
  NOTES,
  RECORD_LINE,
  RESULT_LABEL,
  afterHoursLine,
  chanceText,
  closeLine,
  eightPm,
  eightPmCell,
  endLine,
  footLine,
  forecastNow,
  forecastTitle,
  fromEightPm,
  highFromEightPm,
  inRecord,
  isMissingForecast,
  nightTally,
  rebase,
  overnightClock,
  resultCell,
  resultOf,
  scoredLabel,
  shareOf,
  shownRows,
  sincePremarketOpen,
  tallyOf,
  waitLine,
  type ForecastNight,
  type ForecastRow,
} from './extended-forecast'
import type { NowQuote } from './spikes-now'

/** A made-up night: Mon 2026-12-07 for Tuesday's pre-market (cutoff 8:00 PM New York, 01:00 UTC), 812 scored, open. */
const night = (over: Partial<ForecastNight> = {}): ForecastNight => ({
  day: '2026-12-07',
  resultDay: '2026-12-08',
  cutoff: '2026-12-08T01:00:00Z',
  universe: 5588,
  answered: 5412,
  inBand: 830,
  scored: 812,
  partial: false,
  settledAt: null,
  ...over,
})

/** A made-up stock: chance rank 1 at 22.5%, closed at US$2.23 (+31.2%, US$55.4M, 4.2x usual), +18.3% after hours on
 * 12 bars (US$2.6381 in the bar ending 7:55 PM), not settled. */
const row = (over: Partial<ForecastRow> = {}): ForecastRow => ({
  day: '2026-12-07',
  symbol: 'ZF1',
  name: 'Zf One Corp',
  chanceRank: 1,
  moveRank: null,
  chance: 0.225,
  tClose: 2.23,
  dayChange: 0.312,
  dollarVolume: 55_400_000,
  dollarMultiple: 4.2,
  ahMove: 0.183,
  ahBars: 12,
  ahPrice: 2.6381,
  ahAt: '2026-12-08T00:55:00Z',
  rPrice: null,
  rAt: null,
  endChange: null,
  highChange: null,
  overnightHigh: null,
  overnightHighAt: null,
  spiked: null,
  status: 'open',
  ...over,
})

/** A real settled row's numbers (the night of Tue 2026-12-08, a made-up symbol): closed at US$0.399, no after-hours
 * trade, first pre-market trade US$0.5421 in the bar ending 4:05 AM New York time, +0.2% at 9:25, high +20.6% over
 * that trade. */
const realSpike = (over: Partial<ForecastRow> = {}): ForecastRow =>
  row({
    day: '2026-12-08',
    symbol: 'ZAU',
    tClose: 0.399,
    ahMove: null,
    ahBars: 0,
    ahPrice: null,
    ahAt: null,
    rPrice: 0.5421,
    rAt: '2026-12-09T09:05:00Z',
    endChange: 0.00184467810367095,
    highChange: 0.206235011990408,
    spiked: true,
    status: 'settled',
    ...over,
  })

/** A no spike of the same night (a made-up symbol): closed at US$0.871, first pre-market trade US$0.8536 in the bar
 * ending 4:15 AM, −3.3% at 9:25, high +0.8% over that trade. */
const realFlat = (over: Partial<ForecastRow> = {}): ForecastRow =>
  realSpike({ symbol: 'ZFC', tClose: 0.871, rPrice: 0.8536, rAt: '2026-12-09T09:15:00Z', endChange: -0.033, highChange: 0.008, spiked: false, ...over })

/** The night of Wed 2026-12-09 for Dec 10 (a made-up symbol, TOPP's numbers): closed at US$0.429, last after-hours
 * trade US$0.7923 in the bar ending 6:55 PM, first pre-market trade US$0.869 (4:05 AM), never above it, −20.1% from it
 * at 9:25: from the 8 PM price, high +9.7% and 9:25 −12.3%. */
const gapped = (over: Partial<ForecastRow> = {}): ForecastRow =>
  row({
    day: '2026-12-09',
    symbol: 'ZTP',
    tClose: 0.429,
    ahMove: 0.8468531468531468,
    ahBars: 36,
    ahPrice: 0.7923,
    ahAt: '2026-12-09T23:55:00Z',
    rPrice: 0.869,
    rAt: '2026-12-10T09:05:00Z',
    endChange: -0.200690448791715,
    highChange: 0,
    spiked: false,
    status: 'settled',
    ...over,
  })

describe('the title and label', () => {
  it("names the night and the morning it is for, from New York dates", () => {
    expect(forecastTitle(night())).toBe("Monday, Dec 7 · for Tuesday's pre-market")
    // a Friday night is for Monday; a night before a holiday for the session after it
    expect(forecastTitle(night({ day: '2026-12-04', resultDay: '2026-12-07' }))).toBe("Friday, Dec 4 · for Monday's pre-market")
    expect(forecastTitle(night({ day: '2026-11-25', resultDay: '2026-11-27' }))).toBe("Wednesday, Nov 25 · for Friday's pre-market")
  })

  it('says how many of those scored it shows, and its time', () => {
    expect(scoredLabel(night(), 10)).toBe('10 of 812 scored · as of 8:00 PM')
    expect(scoredLabel(night({ scored: 1234 }), 10)).toBe('10 of 1,234 scored · as of 8:00 PM')
    expect(scoredLabel(night({ scored: 4 }), 4)).toBe('4 scored · as of 8:00 PM')
    expect(scoredLabel(night({ scored: 0 }), 0)).toBe('as of 8:00 PM')
    // summer time: 8:00 PM EDT is 00:00 UTC
    expect(scoredLabel(night({ cutoff: '2026-09-16T00:00:00Z' }), 10)).toBe('10 of 812 scored · as of 8:00 PM')
  })

  it('keeps the copy of the design', () => {
    expect(FORECAST_LINE).toBe(
      "Cheap US stocks most likely to spike in the next pre-market, by a model of tonight's after-hours trading: the 10 highest chances, built after 8 PM. A spike: 2 of 3 traded five-minute bars 10% or more above the first pre-market trade. A forecast, not a promise; nothing is ordered.",
    )
    expect(EMPTY_LINE).toBe('The first forecast is built after 8 PM New York time on a trading day.')
    expect(waitLine('2026-12-08')).toBe('Price now starts at 4:00 AM New York time on Tuesday.')
    expect(RECORD_LINE).toContain('Spiked counts spikes from the first pre-market trade, as the chance does.')
    expect(RECORD_LINE).toContain(
      'Median at 9:25: the last pre-market price against the 8 PM price, over the names that traded before the open. Median high: the highest five-minute close from 8 PM on, overnight included, against the 8 PM price, over the same names.',
    )
  })

  it("has the design's notes and the calibration note, and never promises", () => {
    expect(NOTES).toHaveLength(8)
    expect(NOTES[0]).toContain('58 nights (Sep 15 to Dec 4, 2026)')
    expect(NOTES).toContain(
      'In the test, the chance shown for the top 3 ran about 5 points high (about 29 in 100 shown, 24 spiked) and for picks 4 to 10 about 5 points low (about 22 shown, 27 spiked); the highest chance it shows is 40%.',
    )
    // the rows show the high and the 9:25 price from the 8 PM price (owner 2026-12-10); the high counts the overnight
    // session, Blue Ocean's bars read through Alpaca (pipeline extended/overnight.py)
    expect(NOTES).toContain(
      'The rows show the high and the 9:25 price from the 8 PM price: the last after-hours trade by 8 PM, or the close when there was none. The high is the highest five-minute close from 8 PM through the 9:25 bar: overnight, 8 PM to 4 AM, on Blue Ocean (the overnight market, read through Alpaca), then in the pre-market. A time beside the high means it came overnight; other overnight markets can trade a little differently.',
    )
    expect(NOTES).toContain(
      'The chance is for a spike counted from the first pre-market trade, because about 30 in 100 spikes counted from 8 PM had already happened by then.',
    )
    expect(NOTES.filter((note) => note.includes('tooltip'))).toHaveLength(0)
    for (const line of [...NOTES, FORECAST_LINE]) expect(line).not.toMatch(/\b(buy|sell)\b/i)
  })
})

describe('the shown rows', () => {
  it("shows chance ranks 1 to 10 by chance rank; ranks 11 to 30 and the movers alone only feed the record", () => {
    const rows = [
      ...Array.from({ length: 12 }, (_, i) => row({ symbol: `C${12 - i}`, chanceRank: 12 - i })),
      row({ symbol: 'M1', chanceRank: null, moveRank: 1 }),
    ]
    expect(shownRows(rows).map((r) => r.symbol)).toEqual(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10'])
  })
})

describe('the cells', () => {
  it('shows the calibrated chance with one decimal', () => {
    expect(chanceText(0.225)).toBe('22.5%')
    expect(chanceText(0.4)).toBe('40.0%')
    expect(chanceText(0.000485)).toBe('0.0%')
  })

  it("says why: the after-hours move and bars, then T's close, day change and dollar volume with its multiple", () => {
    expect(afterHoursLine(row())).toBe('+18.3% · 12 five-minute bars traded')
    expect(afterHoursLine(row({ ahMove: -0.02, ahBars: 1 }))).toBe('−2.0% · 1 five-minute bar traded')
    expect(afterHoursLine(row({ ahMove: null, ahBars: 0 }))).toBe('no trade by 8 PM')
    expect(closeLine(row())).toBe('Close US$2.23 · day +31.2% · US$55.4M traded, 4.2× usual')
    expect(closeLine(row({ dayChange: null, dollarMultiple: null, tClose: 0.4512 }))).toBe('Close US$0.4512 · US$55.4M traded')
  })

  it('reads each result from the first pre-market trade', () => {
    const labels = [
      row({ status: 'settled', spiked: true, endChange: 0.041 }),
      row({ status: 'settled', spiked: false, endChange: -0.006 }),
      row({ status: 'no_trade', spiked: false }),
      row({ status: 'void' }),
      row({ status: 'no_price' }),
      row(),
    ].map((r) => RESULT_LABEL[resultOf(r).kind])
    expect(labels).toEqual(['Spiked', 'No spike', 'No pre-market trade', 'Void: split', 'No price', 'Not settled yet'])
    expect(resultOf(row({ status: 'settled', spiked: true, endChange: 0.041 }))).toEqual({ kind: 'spiked', end: 0.041 })
    expect(endLine(0.041)).toBe('9:25 +4.1%')
    expect(endLine(-0.006)).toBe('9:25 −0.6%')
  })

  it('re-bases a stored change: the price it was stored from, raised by it, against another price', () => {
    // TOPP on Dec 10: never above its first pre-market trade (0.869), which was 9.7% above the 8 PM price (0.7923)
    expect(rebase(0.869, 0, 0.7923)).toBeCloseTo(0.09680676511422437, 12)
    expect(rebase(0.869, -0.200690448791715, 0.7923)).toBeCloseTo(-0.12331187681433842, 12)
    expect(rebase(null, 0.1, 1)).toBeNull()
    expect(rebase(1, null, 1)).toBeNull()
    expect(rebase(0, 0.1, 1)).toBeNull()
    expect(rebase(1, 0.1, 0)).toBeNull()
  })

  it('runs from the 8 PM price: the last after-hours trade by 8 PM, else the close', () => {
    expect(eightPm(gapped())).toBe(0.7923)
    expect(eightPm(realSpike())).toBe(0.399)
    expect(eightPm(gapped({ ahPrice: 0 }))).toBe(0.429)
  })

  it('shows the 8 PM price, its New York time and its change from the close; the close without an after-hours trade', () => {
    // 0.7923 / 0.429: +84.7%
    expect(eightPmCell(gapped())).toEqual({ price: 'US$0.7923', at: '6:55 PM', change: '+84.7% from close' })
    expect(eightPmCell(gapped({ ahAt: null }))).toEqual({ price: 'US$0.7923', at: null, change: '+84.7% from close' })
    expect(eightPmCell(realSpike())).toEqual({ price: 'US$0.3990', at: null, change: 'close · no after-hours trade' })
    // known from the build: an open row has it too
    expect(eightPmCell(row())).toEqual({ price: 'US$2.64', at: '7:55 PM', change: '+18.3% from close' })
  })

  it('reads a settled result down from the 8 PM price: the high, then the 9:25 change, no spike word', () => {
    expect(resultCell(gapped())).toEqual({ high: 'high +9.7%', end: '9:25 −12.3%', endChange: expect.closeTo(-0.12331187681433842, 12) })
    // no after-hours trade: from the close (0.5421 x 1.2062 over 0.399; 0.8536 x 1.008 over 0.871)
    expect(resultCell(realSpike())).toEqual({ high: 'high +63.9%', end: '9:25 +36.1%', endChange: expect.closeTo(0.36115288220551367, 12) })
    expect(resultCell(realFlat())).toEqual({ high: 'high −1.2%', end: '9:25 −5.2%', endChange: expect.closeTo(-0.05231779563719863, 12) })
  })

  it('leaves out each line of a result it has no value for, and reads only settled results', () => {
    expect(resultCell(gapped({ highChange: null }))).toMatchObject({ high: null, end: '9:25 −12.3%' })
    expect(resultCell(gapped({ endChange: null }))).toEqual({ high: 'high +9.7%', end: null, endChange: null })
    // no R: nothing to re-base
    expect(resultCell(gapped({ rPrice: null, rAt: null }))).toEqual({ high: null, end: null, endChange: null })
    for (const status of ['no_trade', 'void', 'no_price', 'open'] as const) {
      expect(resultCell(gapped({ status, spiked: status === 'no_trade' ? false : null }))).toBeNull()
    }
  })

  it('counts the overnight high in the high from 8 PM, with the time of its bar when it came overnight', () => {
    // TOPP's night: Blue Ocean's highest five-minute close US$0.9541 in the bar ending 8:35 PM, above the pre-market's
    // US$0.869 (R, never passed): 0.9541 / 0.7923
    const overnight = { overnightHigh: 0.9541, overnightHighAt: '2026-12-10T01:35:00Z' }
    expect(highFromEightPm(gapped(overnight))).toEqual({ price: 0.9541, overnightAt: '2026-12-10T01:35:00Z' })
    expect(resultCell(gapped(overnight))).toEqual({
      high: 'high +20.4% · 8:35 PM',
      end: '9:25 −12.3%',
      endChange: expect.closeTo(-0.12331187681433842, 12),
    })
    // after midnight: the time alone
    expect(resultCell(gapped({ ...overnight, overnightHighAt: '2026-12-10T08:35:00Z' }))?.high).toBe('high +20.4% · 3:35 AM')
    // a tie or a lower overnight high: the pre-market's high, no time
    for (const overnightHigh of [0.869, 0.85]) {
      expect(highFromEightPm(gapped({ ...overnight, overnightHigh }))).toEqual({ price: 0.869, overnightAt: null })
      expect(resultCell(gapped({ ...overnight, overnightHigh }))?.high).toBe('high +9.7%')
    }
    // no overnight trade, or not checked yet: the pre-market's
    expect(highFromEightPm(gapped())).toEqual({ price: 0.869, overnightAt: null })
    // no pre-market high stored: the overnight one alone
    expect(resultCell(gapped({ ...overnight, highChange: null }))?.high).toBe('high +20.4% · 8:35 PM')
    expect(highFromEightPm(gapped({ highChange: null }))).toBeNull()
  })

  it("names the weekday of an overnight high that is neither on the night nor the day after (a Friday's Sunday night)", () => {
    // Fri 2026-12-04 for Monday: Sunday 9:05 PM and Monday 1:05 AM New York time
    expect(overnightClock('2026-12-07T02:05:00Z', '2026-12-04')).toBe('Sun 9:05 PM')
    expect(overnightClock('2026-12-07T06:05:00Z', '2026-12-04')).toBe('Mon 1:05 AM')
    // a weekday night: 8:35 PM on the night, 3:35 AM the day after
    expect(overnightClock('2026-12-10T01:35:00Z', '2026-12-09')).toBe('8:35 PM')
    expect(overnightClock('2026-12-10T08:35:00Z', '2026-12-09')).toBe('3:35 AM')
  })

  it('says how many were dropped before scoring and how many Yahoo answered', () => {
    expect(footLine(night())).toBe('18 dropped for a recent split or a close that did not match · Yahoo answered for 5,412 of 5,588 stocks.')
    expect(footLine(night({ inBand: 812 }))).toBe('Yahoo answered for 5,412 of 5,588 stocks.')
  })
})

describe('Price now', () => {
  /** New York's clock (EST, UTC-5) on Tue 2026-12-08 or `date`. */
  const at = (clock: string, date = '2026-12-08') => new Date(`${date}T${clock}-05:00`).toISOString()
  const quote = (over: Partial<NowQuote> = {}): NowQuote => ({ price: 2.5, dayHigh: null, open: null, at: at('05:10:00'), ...over })
  /** Answered at 5:10 AM on the result day. */
  const live = { asked: true, waiting: false, resultDay: '2026-12-08', at: at('05:10:00') }

  it('counts a trade from 4:00 AM on the result day', () => {
    expect(sincePremarketOpen(at('04:00:00'), '2026-12-08')).toBe(true)
    expect(sincePremarketOpen(at('03:59:00'), '2026-12-08')).toBe(false)
    expect(sincePremarketOpen(at('19:55:00', '2026-12-07'), '2026-12-08')).toBe(false)
    expect(sincePremarketOpen(at('09:00:00', '2026-12-09'), '2026-12-08')).toBe(true)
  })

  it('is blank until asked, and a dash before 4:00 AM on the result day', () => {
    expect(forecastNow(row(), quote(), { ...live, asked: false })).toEqual({ kind: 'blank' })
    expect(forecastNow(row(), undefined, { ...live, waiting: true })).toEqual({ kind: 'wait' })
  })

  it("says when Yahoo didn't price it, or it has no pre-market trade yet", () => {
    expect(forecastNow(row(), undefined, live)).toEqual({ kind: 'none' })
    // the latest trade is the evening before: no pre-market trade yet
    expect(forecastNow(row(), quote({ at: at('19:55:00', '2026-12-07') }), live)).toEqual({ kind: 'no_trade_yet' })
  })

  it('from 9:30 AM on the result day, a stock with no pre-market trade has none', () => {
    const evening = quote({ at: at('19:55:00', '2026-12-07') })
    expect(forecastNow(row(), evening, { ...live, at: at('09:29:59') })).toEqual({ kind: 'no_trade_yet' })
    expect(forecastNow(row(), evening, { ...live, at: at('09:30:00') })).toEqual({ kind: 'no_trade' })
    expect(forecastNow(row(), evening, { ...live, at: at('08:00:00', '2026-12-09') })).toEqual({ kind: 'no_trade' })
  })

  it('shows the latest trade and its change from the 8 PM price, whatever the first pre-market trade', () => {
    const first = { price: 2, at: at('04:05:00') }
    expect(forecastNow(row(), quote({ firstPremarket: first }), live)).toEqual({ kind: 'price', price: 2.5, change: expect.closeTo(2.5 / 2.6381 - 1, 12) })
    const stored = forecastNow(row({ rPrice: 2.4, status: 'settled' }), quote(), live)
    expect(stored.kind === 'price' && stored.change).toBeCloseTo(2.5 / 2.6381 - 1, 12)
    // no after-hours trade: from the close
    const fromClose = forecastNow(row({ ahPrice: null, ahAt: null, ahMove: null, ahBars: 0 }), quote(), live)
    expect(fromClose.kind === 'price' && fromClose.change).toBeCloseTo(2.5 / 2.23 - 1, 12)
    // nothing to measure from: only the latest trade
    expect(forecastNow(row({ ahPrice: null, tClose: 0 }), quote(), live)).toEqual({ kind: 'price', price: 2.5, change: null })
  })
})

describe('the record', () => {
  const settledA = night({ day: '2026-12-04', resultDay: '2026-12-07', settledAt: '2026-12-08T00:35:00Z' })
  const settledB = night({ day: '2026-12-03', resultDay: '2026-12-04', settledAt: '2026-12-05T00:35:00Z' })
  const open = night()
  const a = { day: '2026-12-04' }
  const rows = [
    row({ ...a, symbol: 'A1', chanceRank: 1, moveRank: 2, status: 'settled', spiked: true, endChange: 0.05 }),
    row({ ...a, symbol: 'A2', chanceRank: 2, status: 'settled', spiked: false, endChange: -0.1 }),
    row({ ...a, symbol: 'A3', chanceRank: 3, status: 'no_trade', spiked: false }),
    row({ ...a, symbol: 'A4', chanceRank: 4, status: 'void' }),
    row({ ...a, symbol: 'A5', chanceRank: 5, status: 'no_price' }),
    // a mover with a chance rank past 10 counts for the movers only; a mover outside the 30 too
    row({ ...a, symbol: 'A6', chanceRank: 12, moveRank: 1, status: 'settled', spiked: true, endChange: 0.3 }),
    row({ ...a, symbol: 'A7', chanceRank: null, moveRank: 3, status: 'settled', spiked: false, endChange: 0.5 }),
    row({ day: '2026-12-03', symbol: 'B1', chanceRank: 1, status: 'settled', spiked: true, endChange: 0.2 }),
    // an open night is not counted
    row({ symbol: 'C1', chanceRank: 1, moveRank: 1 }),
  ]
  const nights = [open, settledA, settledB]

  it("tallies the model's top 10 over settled nights: void and no price out, no pre-market trade a non-spike", () => {
    // names A1, A2, A3, B1; spiked A1, B1; median 9:25 over A1, A2, B1 (A3 had no trade)
    expect(tallyOf(rows, nights, 'model')).toEqual({ nights: 2, names: 4, spiked: 2, median: 0.05, traded: 3, medianHigh: null })
  })

  it('tallies the movers by move rank, whatever their chance', () => {
    expect(tallyOf(rows, nights, 'movers')).toEqual({ nights: 2, names: 3, spiked: 2, median: 0.3, traded: 3, medianHigh: null })
  })

  it('takes the middle two for an even count, and is empty before the first settled night', () => {
    const even = tallyOf(rows.slice(0, 2), [settledA], 'model')
    expect(even.median).toBeCloseTo(-0.025, 12)
    expect(tallyOf(rows, [open], 'model')).toEqual({ nights: 0, names: 0, spiked: 0, median: null, traded: 0, medianHigh: null })
    expect(shareOf({ nights: 2, names: 4, spiked: 2, median: null, traded: 0, medianHigh: null })).toBe('(50.0%)')
  })

  it('takes the median high over R from the settled names with a high, beside the median at 9:25', () => {
    const b = { day: '2026-12-03' }
    const highs = [
      row({ ...a, symbol: 'H1', chanceRank: 1, moveRank: 1, status: 'settled', spiked: true, endChange: 0.05, highChange: 0.3 }),
      row({ ...a, symbol: 'H2', chanceRank: 2, status: 'settled', spiked: false, endChange: -0.1, highChange: 0.02 }),
      // settled with no high stored: in the median at 9:25, not in the median high
      row({ ...a, symbol: 'H3', chanceRank: 3, status: 'settled', spiked: false, endChange: 0, highChange: null }),
      row({ ...a, symbol: 'H4', chanceRank: 4, status: 'no_trade', spiked: false }),
      row({ ...a, symbol: 'H5', chanceRank: 5, status: 'void', highChange: 0.9 }),
      row({ ...b, symbol: 'H6', chanceRank: 1, moveRank: 2, status: 'settled', spiked: true, endChange: 0.2, highChange: 0.25 }),
      // an open night's high is not counted
      row({ symbol: 'H7', chanceRank: 1, moveRank: 1, highChange: 2 }),
    ]
    // median 9:25 over H1, H2, H3, H6; median high over H1, H2, H6
    expect(tallyOf(highs, nights, 'model')).toEqual({
      nights: 2,
      names: 5,
      spiked: 2,
      median: 0.025,
      traded: 4,
      medianHigh: 0.25,
    })
    // an even count takes the middle two: H1 and H6
    expect(tallyOf(highs, nights, 'movers').medianHigh).toBeCloseTo(0.275, 12)
    expect(nightTally(highs.filter((r) => r.day === '2026-12-04'), 'model').medianHigh).toBeCloseTo(0.16, 12)
  })

  it('counts a night once none of its top 10 and movers is open: its ranks 11 to 30 do not hold it back', () => {
    // the night itself is not marked settled: its 27th, halted since, waits for a price
    const waiting = night({ day: '2026-12-02', resultDay: '2026-12-03' })
    const w = { day: '2026-12-02' }
    const more = [
      row({ ...w, symbol: 'W1', chanceRank: 1, status: 'settled', spiked: true, endChange: 0.15 }),
      row({ ...w, symbol: 'W2', chanceRank: 27, status: 'open' }),
      row({ ...w, symbol: 'W3', chanceRank: null, moveRank: 1, status: 'no_trade', spiked: false }),
    ]
    const every = [...nights, waiting]
    // none of these rows has a high stored
    const noHigh = { medianHigh: null }
    expect(tallyOf([...rows, ...more], every, 'model')).toEqual({ nights: 3, names: 5, spiked: 3, median: 0.1, traded: 4, ...noHigh })
    expect(tallyOf([...rows, ...more], every, 'movers')).toEqual({ nights: 3, names: 4, spiked: 2, median: 0.3, traded: 3, ...noHigh })
    expect(inRecord(waiting, more)).toBe(true)
    // one of its movers still open: out of the record, as a night with nothing stored until it is marked settled
    const moverOpen = [...more.slice(0, 2), row({ ...w, symbol: 'W3', chanceRank: null, moveRank: 1 })]
    expect(tallyOf([...rows, ...moverOpen], every, 'model').nights).toBe(2)
    expect(inRecord(waiting, moverOpen)).toBe(false)
    expect(inRecord(waiting, [])).toBe(false)
    expect(inRecord(settledA, [])).toBe(true)
  })

  it("tallies one night's two lists for its folded line", () => {
    const nightA = rows.filter((r) => r.day === '2026-12-04')
    expect(nightTally(nightA, 'model')).toMatchObject({ names: 3, spiked: 1 })
    expect(nightTally(nightA, 'movers')).toMatchObject({ names: 3, spiked: 2 })
  })
})

describe('isMissingForecast', () => {
  it("knows the missing-table error of the forecast's tables, and nothing else", () => {
    expect(isMissingForecast({ code: 'PGRST205', message: "Could not find the table 'public.extended_forecast_days' in the schema cache" })).toBe(true)
    expect(isMissingForecast({ code: '42P01', message: 'relation "public.extended_forecast" does not exist' })).toBe(true)
    expect(isMissingForecast({ code: '42P01', message: 'relation "public.extended_days" does not exist' })).toBe(false)
    expect(isMissingForecast({ code: '42501', message: 'permission denied for table extended_forecast_days' })).toBe(false)
    expect(isMissingForecast(null)).toBe(false)
  })
})

describe("the record's medians", () => {
  it('reads each row from the 8 PM price, as the rows show it, and keeps its spike as stored', () => {
    const read = fromEightPm(gapped())
    expect(read.highChange).toBeCloseTo(0.09680676511422437, 12)
    expect(read.endChange).toBeCloseTo(-0.12331187681433842, 12)
    expect(read).toMatchObject({ symbol: 'ZTP', spiked: false, status: 'settled', rPrice: 0.869 })
    // no R (no pre-market trade, not settled): no median values
    expect(fromEightPm(gapped({ status: 'no_trade', rPrice: null, endChange: null, highChange: null }))).toMatchObject({ endChange: null, highChange: null })
    // the medians over two settled names of a settled night
    const settled = night({ day: '2026-12-09', resultDay: '2026-12-10', settledAt: '2026-12-10T15:05:00Z' })
    const rows = [gapped(), gapped({ symbol: 'ZT2', chanceRank: 2, rPrice: 1, endChange: 0.1, highChange: 0.2, ahPrice: 1 })].map(fromEightPm)
    const t = tallyOf(rows, [settled], 'model')
    expect(t).toMatchObject({ nights: 1, names: 2, spiked: 0, traded: 2 })
    expect(t.median).toBeCloseTo((-0.12331187681433842 + 0.1) / 2, 12)
    expect(t.medianHigh).toBeCloseTo((0.09680676511422437 + 0.2) / 2, 12)
  })

  it('counts an overnight high above the pre-market one in the median high, as the row shows it, on settled names only', () => {
    const overnight = { overnightHigh: 0.9541, overnightHighAt: '2026-12-10T01:35:00Z' }
    expect(fromEightPm(gapped(overnight)).highChange).toBeCloseTo(0.20421557490849418, 12)
    const settled = night({ day: '2026-12-09', resultDay: '2026-12-10', settledAt: '2026-12-10T15:05:00Z' })
    const rows = [
      gapped(overnight),
      gapped({ symbol: 'ZT2', chanceRank: 2, rPrice: 1, endChange: 0.1, highChange: 0.2, ahPrice: 1 }),
      // no pre-market trade: an overnight high alone is not a median value
      gapped({ symbol: 'ZT3', chanceRank: 3, status: 'no_trade', rPrice: null, rAt: null, endChange: null, highChange: null, ...overnight }),
    ].map(fromEightPm)
    const t = tallyOf(rows, [settled], 'model')
    expect(t).toMatchObject({ nights: 1, names: 3, spiked: 0, traded: 2 })
    expect(t.medianHigh).toBeCloseTo((0.20421557490849418 + 0.2) / 2, 12)
  })
})
