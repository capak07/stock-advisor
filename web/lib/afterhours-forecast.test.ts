import { describe, expect, it } from 'vitest'
import {
  AH_DOLLAR_MIN,
  AH_EMPTY_LINE,
  AH_LIKELY_HIGH_NOTE,
  AH_LINE,
  AH_NOTES,
  AH_OVER_LINE,
  AH_PAGE_LINE,
  AH_RECORD_LINE,
  AH_RESULT_LABEL,
  AH_RULE_NOTE,
  CHECK_NIGHTS,
  afterHoursOver,
  afterhoursNow,
  ahEndLine,
  ahFootLine,
  ahResultCell,
  ahResultOf,
  ahTitle,
  ahWhyLines,
  checkLine,
  checkOf,
  countedFromLine,
  fromClose,
  isMissingAfterhours,
  likelyHighTally,
  likelyHighText,
  liveNights,
  p0Cell,
  reachedLikelyHigh,
  recordLabel,
  type AhNight,
  type AhRow,
} from './afterhours-forecast'
import { nightTally, scoredLabel, tallyOf } from './extended-forecast'
import type { NowQuote } from './spikes-now'

/** New York's clock (EST, UTC-5) on Wed 2026-12-09 or `date`. */
const at = (clock: string, date = '2026-12-09') => new Date(`${date}T${clock}-05:00`).toISOString()

/** A made-up night: Wed 2026-12-09, cutoff 4:10 PM New York, built at 4:19 PM, 812 scored, open. */
const night = (over: Partial<AhNight> = {}): AhNight => ({
  day: '2026-12-09',
  cutoff: '2026-12-09T21:10:00Z',
  builtAt: '2026-12-09T21:19:00Z',
  universe: 5588,
  answered: 5412,
  inBand: 830,
  scored: 812,
  partial: false,
  settledAt: null,
  modelVersion: 'm410-2026-12-10',
  ...over,
})

/** A made-up stock: chance rank 1 at 22.5% (likely high +4.9%), +31.2% at 3:30, +3.1% after hours by 4:10 at US$2.30
 * (US$55.4M the session before, 4.2x usual), not settled. */
const row = (over: Partial<AhRow> = {}): AhRow => ({
  day: '2026-12-09',
  symbol: 'ZA1',
  name: 'Za One Corp',
  chanceRank: 1,
  moveRank: null,
  chance: 0.225,
  likelyHigh: 0.049,
  p0: 2.3,
  p0At: '2026-12-09T21:10:00Z',
  tClose: 2.23,
  dayChange: 0.312,
  ahMove: 0.031,
  dollarVolume: 55_400_000,
  dollarMultiple: 4.2,
  endChange: null,
  highChange: null,
  spiked: null,
  status: 'open',
  ...over,
})

describe('the copy', () => {
  it('keeps the lines of the design', () => {
    expect(AH_LINE).toBe(
      "Cheap US stocks most likely to spike in after hours, by a model of the day's trading and the first ten minutes after the close: the 10 highest chances. A spike: 2 of 3 traded five-minute bars 10% or more above the 4:10 PM price, by 8 PM. A forecast, not a promise; nothing is ordered.",
    )
    // the live flags list and the two forecasts: the movers lists were removed by the owner on 2026-12-09
    expect(AH_PAGE_LINE).toBe(
      'A live after-hours list and two forecasts: from the close the cheap US stocks holding 10% over it, from 4:10 PM those most likely to spike in after hours, and after 8 PM those most likely to spike in the next pre-market. Nothing is ordered.',
    )
    expect(AH_EMPTY_LINE).toBe('The first forecast is built at 4:10 PM New York time on a trading day.')
    expect(AH_OVER_LINE).toBe('After hours over.')
    expect(AH_RECORD_LINE).toBe(
      'Settled nights only. Spiked counts spikes from the 4:10 PM price, as the chance does. A stock with no trade from 4:10 PM on counts as no spike; one that split is left out, and so is one Yahoo never priced. Median at 7:55: the last after-hours price against the 4:00 PM close, over the names that traded from 4:10 PM on. Median high: the highest close from 4:10 PM on against the 4:00 PM close, over the same names. Reached likely high: the names whose high got to their likely high, over the names that have both.',
    )
    expect(CHECK_NIGHTS).toBe(20)
  })

  it("has eleven notes, the retrained model's numbers, the likely high's and the rule's, and never advises or promises", () => {
    expect(AH_NOTES).toEqual([
      'Tested on 58 days (Sep 15 to Dec 7, 2026; the 1 PM close on Nov 27 left out), each half trained on the other: 25 in 100 of the top 10 spiked (143 of 580), against 20 in 100 of the biggest movers at 3:30 (118 of 580) and fewer than 1 in 100 of all the stocks scored.',
      'The lead over the 3:30 movers is modest: 84 spikes against 74 in one half and 59 against 44 in the other, of 290 names each.',
      'By place, picks 1 to 3 spiked 34 in 100 times and picks 4 to 10 21 in 100.',
      'A spike is not a gain. On a spike, the highest five-minute close after 4:10 PM was typically 19% above the 4:10 PM price; over all top-10 stocks, 6.7%. That is the best price seen, not one anyone could be sure to get.',
      'The rows show the high and the 7:55 price from the 4:00 PM close. The high is the highest five-minute close from 4:10 PM through the 7:55 PM bar; a move between 4:00 and 4:10 PM, before the list, is not in it.',
      AH_LIKELY_HIGH_NOTE,
      'The test that confirmed the model re-used the same 58 days it was found on, not a new sample. The check after 20 nights is the test on new days.',
      AH_RULE_NOTE,
      "The chance is the model's, adjusted on the test days.",
      "60 days of Yahoo data and today's stock list (no delisted stocks), which flatters it.",
      'No list on a day the market closes at 1 PM. A list that cannot be finished by 4:45 PM is not shown.',
    ])
    expect(AH_NOTES).toHaveLength(11)
    expect(AH_LIKELY_HIGH_NOTE).toBe(
      "Likely high is the model's middle estimate of the high, made from the 4:10 PM price and shown from the 4:00 PM close: in testing, about half went higher and half did not. The estimates are narrow: from the 4:10 PM price, 8 in 10 were between +3.3% and +11.0%, the middle one +6.5%. Stocks that spiked reached theirs 96 in 100 times, the rest 34 in 100. Tested on the same 58 days the model was chosen on. A dash means no estimate, as for a stock whose numbers were well outside those of the tested days. An estimate, not a promise of any price.",
    )
    expect(AH_RULE_NOTE).toBe(
      'A stock qualifies with US$250K traded the session before, or in the day\'s own regular session ("in on the day\'s volume" under Why). The second way was added in December 2026 after a test on the same 58 days, not a new sample; the check after 20 nights started again with it.',
    )
    expect(AH_LIKELY_HIGH_NOTE).not.toMatch(/\b(buy|sell|should|will|target)\b/i)
    for (const line of [...AH_NOTES, AH_LINE, AH_PAGE_LINE]) expect(line).not.toMatch(/\b(buy|sell|should|will)\b/i)
  })
})

describe('the title and label', () => {
  it('names the day and the session, from New York dates', () => {
    expect(ahTitle(night())).toBe('Wednesday, Dec 9 · after hours, 4:10 to 8 PM')
    expect(ahTitle(night({ day: '2026-12-04' }))).toBe('Friday, Dec 4 · after hours, 4:10 to 8 PM')
  })

  it('reads "as of 4:10 PM" in winter and in summer', () => {
    expect(scoredLabel(night(), 10)).toBe('10 of 812 scored · as of 4:10 PM')
    expect(scoredLabel(night({ cutoff: '2026-12-07T21:10:00Z' }), 10)).toBe('10 of 812 scored · as of 4:10 PM')
    expect(scoredLabel(night({ cutoff: '2026-07-06T20:10:00Z' }), 10)).toBe('10 of 812 scored · as of 4:10 PM')
  })
})

describe('the cells', () => {
  it('says why: the day at 3:30 and the after-hours move by 4:10, then the 4:10 price and the dollar volume', () => {
    expect(ahWhyLines(row())).toEqual([
      'Day +31.2% at 3:30 · after hours +3.1% by 4:10',
      'US$2.30 at 4:10 · prior session US$55.4M traded, 4.2× usual',
    ])
    // no after-hours trade by 4:10
    expect(ahWhyLines(row({ ahMove: null }))[0]).toBe('Day +31.2% at 3:30 · no after-hours trade by 4:10')
    // an unknown day change leaves its part out
    expect(ahWhyLines(row({ dayChange: null }))[0]).toBe('After hours +3.1% by 4:10')
    expect(ahWhyLines(row({ dayChange: null, ahMove: null }))[0]).toBe('No after-hours trade by 4:10')
    // an unknown multiple leaves its part out
    expect(ahWhyLines(row({ dollarMultiple: null }))[1]).toBe('US$2.30 at 4:10 · prior session US$55.4M traded')
    // under US$250K the session before: it can only be in on the day's own volume
    expect(ahWhyLines(row({ dollarVolume: 62_000, dollarMultiple: 0.3 }))[1]).toBe(
      "US$2.30 at 4:10 · prior session US$62K traded, 0.3× usual · in on the day's volume",
    )
    expect(ahWhyLines(row({ dollarVolume: 0, dollarMultiple: 0 }))[1]).toBe(
      "US$2.30 at 4:10 · prior session US$0 traded, 0.0× usual · in on the day's volume",
    )
    expect(ahWhyLines(row({ dollarVolume: 249_999, dollarMultiple: null }))[1]).toBe(
      "US$2.30 at 4:10 · prior session US$250K traded · in on the day's volume",
    )
    expect(ahWhyLines(row({ dollarVolume: 250_000, dollarMultiple: null }))[1]).toBe('US$2.30 at 4:10 · prior session US$250K traded')
    expect(AH_DOLLAR_MIN).toBe(250_000)
  })

  it('says when it was built, how many were dropped and how many Yahoo answered', () => {
    expect(ahFootLine(night())).toBe(
      'Built at 4:19 PM · 18 dropped for a recent split or a close that did not match · Yahoo answered for 5,412 of 5,588 stocks.',
    )
    expect(ahFootLine(night({ inBand: 812 }))).toBe('Built at 4:19 PM · Yahoo answered for 5,412 of 5,588 stocks.')
  })

  it('reads each result from the 4:10 PM price', () => {
    const labels = [
      row({ status: 'settled', spiked: true, endChange: 0.041 }),
      row({ status: 'settled', spiked: false, endChange: -0.006 }),
      row({ status: 'no_trade', spiked: false }),
      row({ status: 'void' }),
      row({ status: 'no_price' }),
      row(),
    ].map((r) => AH_RESULT_LABEL[ahResultOf(r).kind])
    expect(labels).toEqual(['Spiked', 'No spike', 'No after-hours trade', 'Void: split', 'No price', 'Not settled yet'])
    expect(ahResultOf(row({ status: 'settled', spiked: true, endChange: 0.041 }))).toEqual({ kind: 'spiked', end: 0.041 })
    expect(ahResultOf(row({ status: 'settled', spiked: false, endChange: null }))).toEqual({ kind: 'no_spike', end: null })
    expect(ahResultOf(row({ status: 'no_trade', spiked: false }))).toEqual({ kind: 'no_trade' })
    expect(ahEndLine(0.041)).toBe('7:55 +4.1%')
    expect(ahEndLine(-0.006)).toBe('7:55 −0.6%')
  })

  it('shows the 4:10 PM price, its New York time and its change from the close, on every row', () => {
    // P0 over T's close: 2.30 / 2.23; it is known from the build, so an open row shows it too
    expect(p0Cell(row())).toEqual({ price: 'US$2.30', at: '4:10 PM', change: '+3.1% from close' })
    expect(p0Cell(row({ p0: 1.23, tClose: 1.1, p0At: '2026-12-09T21:05:00Z' }))).toEqual({ price: 'US$1.23', at: '4:05 PM', change: '+11.8% from close' })
    // P0 is T's 4:00 PM close when nothing traded by 4:10
    expect(p0Cell(row({ p0: 2.23, p0At: '2026-12-09T21:00:00Z', ahMove: null }))).toEqual({ price: 'US$2.23', at: '4:00 PM', change: '0.0% from close' })
    for (const status of ['settled', 'no_trade', 'void', 'no_price'] as const) {
      expect(p0Cell(row({ status }))).toEqual({ price: 'US$2.30', at: '4:10 PM', change: '+3.1% from close' })
    }
  })

  it("reads a settled result down from T's 4:00 PM close, with no word: the high, then the 7:55 change", () => {
    // stored over P0; shown over the 1.10 close: the high 1.23 x 1.25 = 1.5375, the 7:55 price 1.23 x 1.041 = 1.28043
    const spike = row({ status: 'settled', spiked: true, p0: 1.23, tClose: 1.1, endChange: 0.041, highChange: 0.25 })
    const cell = ahResultCell(spike)
    expect(cell).toMatchObject({ high: 'high +39.8%', end: '7:55 +16.4%' })
    expect(Object.keys(cell ?? {}).sort()).toEqual(['end', 'endChange', 'high'])
    expect(cell?.endChange).toBeCloseTo(1.28043 / 1.1 - 1, 12)
    // no spike reads the same way: 2.30 x 1.008 and 2.30 x 0.994 over the 2.23 close
    const flat = row({ status: 'settled', spiked: false, endChange: -0.006, highChange: 0.008 })
    expect(ahResultCell(flat)).toMatchObject({ high: 'high +4.0%', end: '7:55 +2.5%' })
    // P0 is not one of the closes, so the high can be under the close: 2.30 x 0.95 over 2.23
    expect(ahResultCell(row({ status: 'settled', spiked: false, endChange: -0.08, highChange: -0.05 }))?.high).toBe('high −2.0%')
    // P0 is T's 4:00 PM close when nothing traded by 4:10: shown as stored
    const atClose = row({
      status: 'settled',
      spiked: false,
      p0: 2.23,
      p0At: '2026-12-09T21:00:00Z',
      ahMove: null,
      endChange: 0.01,
      highChange: 0.03,
    })
    expect(ahResultCell(atClose)).toMatchObject({ high: 'high +3.0%', end: '7:55 +1.0%' })
  })

  it('leaves out each line of a result it has no value for, and reads only settled results', () => {
    const spike = row({ status: 'settled', spiked: true, p0: 1.23, tClose: 1.1, endChange: 0.041, highChange: 0.25 })
    expect(ahResultCell({ ...spike, highChange: null })).toMatchObject({ high: null, end: '7:55 +16.4%' })
    expect(ahResultCell({ ...spike, endChange: null, highChange: null })).toEqual({ high: null, end: null, endChange: null })
    for (const status of ['no_trade', 'void', 'no_price', 'open'] as const) {
      expect(ahResultCell({ ...spike, status, spiked: status === 'no_trade' ? false : null })).toBeNull()
    }
  })
})

describe('Price now', () => {
  const quote = (over: Partial<NowQuote> = {}): NowQuote => ({ price: 2.5, dayHigh: null, open: null, at: at('16:30:00'), ...over })
  const live = { asked: true, over: false, day: '2026-12-09' }

  it('is over from 8:00 PM New York time on the day, and on any later day', () => {
    expect(afterHoursOver(at('19:59:00'), '2026-12-09')).toBe(false)
    expect(afterHoursOver(at('20:00:00'), '2026-12-09')).toBe(true)
    expect(afterHoursOver(at('09:00:00', '2026-12-10'), '2026-12-09')).toBe(true)
    expect(afterHoursOver(at('16:10:00'), '2026-12-09')).toBe(false)
  })

  it('is blank until asked, and over after 8 PM without a quote', () => {
    expect(afterhoursNow(row(), quote(), { ...live, asked: false })).toEqual({ kind: 'blank' })
    expect(afterhoursNow(row(), quote(), { ...live, over: true })).toEqual({ kind: 'over' })
    expect(afterhoursNow(row(), undefined, { ...live, over: true })).toEqual({ kind: 'over' })
  })

  it("says when Yahoo didn't price it, or it has no trade from 4:10 PM yet", () => {
    expect(afterhoursNow(row(), undefined, live)).toEqual({ kind: 'none' })
    expect(afterhoursNow(row(), quote({ at: at('16:05:00') }), live)).toEqual({ kind: 'no_trade_yet' })
    expect(afterhoursNow(row(), quote({ at: at('19:55:00', '2026-12-08') }), live)).toEqual({ kind: 'no_trade_yet' })
  })

  it('shows the latest trade from 4:10 PM and its change from the 4:10 price', () => {
    expect(afterhoursNow(row({ p0: 2 }), quote({ at: at('16:10:00') }), live)).toEqual({ kind: 'price', price: 2.5, change: 0.25 })
    const later = afterhoursNow(row(), quote({ price: 2.6, at: at('19:55:00') }), live)
    expect(later.kind === 'price' && later.change).toBeCloseTo(2.6 / 2.3 - 1, 12)
  })
})

/** `n` made-up night days, oldest first, a day apart from Oct 1, 2026. */
const daysOf = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10))

/** Settled rows of `day` that spiked: `model` at chance ranks 1.., `movers` at move ranks 1.. (no chance rank). */
const spikesOf = (day: string, model: number, movers: number): AhRow[] => [
  ...Array.from({ length: model }, (_, i) =>
    row({ day, symbol: `M${i + 1}`, chanceRank: i + 1, status: 'settled', spiked: true, endChange: 0.05 }),
  ),
  ...Array.from({ length: movers }, (_, i) =>
    row({ day, symbol: `V${i + 1}`, chanceRank: null, moveRank: i + 1, status: 'settled', spiked: true, endChange: 0.05 }),
  ),
]

/** `total` spikes spread over the nights, 10 a night at most, the first nights first. */
const spread = (total: number, i: number): number => Math.min(10, Math.max(0, total - 10 * i))

/** Settled nights, newest first as the loader gives them, with `model` and `movers` spikes in all. */
function settledNights(n: number, model: number, movers: number): { nights: AhNight[]; rows: AhRow[] } {
  const days = daysOf(n)
  return {
    nights: days.map((day) => night({ day, settledAt: `${day}T23:35:00Z` })).reverse(),
    rows: days.flatMap((day, i) => spikesOf(day, spread(model, i), spread(movers, i))),
  }
}

describe('the 20-night check', () => {
  it('counts the first 20 nights in the record until all are', () => {
    // 9 nights: 7 settled, 2 still open (one with an open row, one with none stored yet)
    const days = daysOf(9)
    const nights = days.map((day, i) => night({ day, settledAt: i < 7 ? `${day}T23:35:00Z` : null }))
    const rows = [...spikesOf(days[0], 1, 1), row({ day: days[7], chanceRank: 1 })]
    expect(checkOf(nights, rows)).toEqual({ kind: 'counting', done: 7 })
    expect(checkLine(checkOf(nights, rows))).toBe('Check after 20 nights: 7 of 20 so far')
  })

  it('waits on an open night among the first 20, though more nights exist', () => {
    const { nights, rows } = settledNights(25, 41, 33)
    const third = daysOf(25)[2]
    const held = nights.map((n) => (n.day === third ? { ...n, settledAt: null } : n))
    const open = [...rows, row({ day: third, symbol: 'OPEN', chanceRank: 1, moveRank: null, status: 'open' })]
    expect(checkOf(held, open)).toEqual({ kind: 'counting', done: 19 })
  })

  it("passes when the model's top 10 caught more spikes than the movers'", () => {
    const { nights, rows } = settledNights(20, 41, 33)
    // a spike outside both top 10s, and top-10 names that did not spike, do not count
    const more = [
      row({ day: daysOf(20)[0], symbol: 'X12', chanceRank: 12, status: 'settled', spiked: true, endChange: 0.2 }),
      row({ day: daysOf(20)[19], symbol: 'N1', chanceRank: 1, status: 'settled', spiked: false, endChange: 0 }),
      row({ day: daysOf(20)[19], symbol: 'N2', chanceRank: null, moveRank: 1, status: 'no_trade', spiked: false }),
    ]
    const check = checkOf(nights, [...rows, ...more])
    expect(check).toEqual({ kind: 'passed', model: 41, movers: 33 })
    expect(checkLine(check)).toBe('Passed: model 41 vs movers 33 spikes')
  })

  it('fails on a tie and when behind', () => {
    const tie = settledNights(20, 33, 33)
    expect(checkOf(tie.nights, tie.rows)).toEqual({ kind: 'failed', model: 33, movers: 33 })
    expect(checkLine(checkOf(tie.nights, tie.rows))).toBe('Failed: model 33 vs movers 33 spikes')
    const behind = settledNights(20, 30, 33)
    expect(checkOf(behind.nights, behind.rows)).toEqual({ kind: 'failed', model: 30, movers: 33 })
  })

  it("leaves a 21st night's spikes out", () => {
    const { nights, rows } = settledNights(20, 33, 33)
    const day21 = '2026-12-01'
    const later = [night({ day: day21, settledAt: `${day21}T23:35:00Z` }), ...nights]
    const check = checkOf(later, [...rows, ...spikesOf(day21, 10, 0)])
    expect(check).toEqual({ kind: 'failed', model: 33, movers: 33 })
  })

  it('counts a night with no rows once it is marked settled', () => {
    const days = daysOf(20)
    const nights = days.map((day) => night({ day, settledAt: day === days[5] ? null : `${day}T23:35:00Z` }))
    const rows = days.filter((d) => d !== days[5]).flatMap((day) => spikesOf(day, 1, 0))
    expect(checkOf(nights, rows)).toEqual({ kind: 'counting', done: 19 })
    const marked = nights.map((n) => ({ ...n, settledAt: n.settledAt ?? `${n.day}T23:35:00Z` }))
    expect(checkOf(marked, rows)).toEqual({ kind: 'passed', model: 19, movers: 0 })
  })
})

describe('the record', () => {
  it("tallies the after-hours rows with the Pre-market forecast's functions", () => {
    const settled = night({ settledAt: '2026-12-10T01:35:00Z' })
    const rows = [
      row({ symbol: 'A1', chanceRank: 1, moveRank: 2, status: 'settled', spiked: true, endChange: 0.05, highChange: 0.3 }),
      row({ symbol: 'A2', chanceRank: 2, status: 'settled', spiked: false, endChange: -0.1, highChange: -0.04 }),
      row({ symbol: 'A3', chanceRank: 3, status: 'no_trade', spiked: false }),
      row({ symbol: 'A4', chanceRank: 4, status: 'void', highChange: 0.9 }),
      row({ symbol: 'A6', chanceRank: 12, moveRank: 1, status: 'settled', spiked: true, endChange: 0.3, highChange: 0.5 }),
    ]
    const model = tallyOf(rows, [settled], 'model')
    expect(model).toMatchObject({ nights: 1, names: 3, spiked: 1, traded: 2 })
    expect(model.median).toBeCloseTo(-0.025, 12)
    // the median high over P0, over the same names: A1 and A2 (void out)
    expect(model.medianHigh).toBeCloseTo(0.13, 12)
    const movers = tallyOf(rows, [settled], 'movers')
    expect(movers).toMatchObject({ nights: 1, names: 2, spiked: 2, traded: 2 })
    expect(movers.median).toBeCloseTo(0.175, 12)
    expect(movers.medianHigh).toBeCloseTo(0.4, 12)
    expect(nightTally(rows, 'model')).toMatchObject({ names: 3, spiked: 1 })
  })

  it("reads its medians from T's 4:00 PM close, as the rows show them, and its spikes as stored", () => {
    const settled = night({ settledAt: '2026-12-10T01:35:00Z' })
    const rows = [
      row({ symbol: 'A1', chanceRank: 1, status: 'settled', spiked: true, endChange: 0.05, highChange: 0.3 }),
      row({ symbol: 'A2', chanceRank: 2, status: 'settled', spiked: false, endChange: -0.1, highChange: -0.04 }),
      row({ symbol: 'A3', chanceRank: 3, status: 'no_trade', spiked: false }),
    ]
    const model = tallyOf(rows.map(fromClose), [settled], 'model')
    expect(model).toMatchObject({ nights: 1, names: 3, spiked: 1, traded: 2 })
    // P0 2.30 over the 2.23 close: the middle of 2.30 x 1.05 and 2.30 x 0.90, then of 2.30 x 1.30 and 2.30 x 0.96
    expect(model.median).toBeCloseTo((2.3 * 0.975) / 2.23 - 1, 12)
    expect(model.medianHigh).toBeCloseTo((2.3 * 1.13) / 2.23 - 1, 12)
    // a row with no result stays without one; the likely high is not moved
    expect(fromClose(rows[2])).toMatchObject({ endChange: null, highChange: null, likelyHigh: 0.049, spiked: false })
  })
})

describe('the likely high', () => {
  const settled = (over: Partial<AhRow>) => row({ status: 'settled', spiked: false, highChange: 0.05, ...over })

  it("reads against T's 4:00 PM close, as the row's high, or a dash without one", () => {
    // stored over P0 2.30; shown over the 2.23 close: 2.30 x 1.049 and 2.30 x 0.988
    expect(likelyHighText(row())).toBe('+8.2%')
    expect(likelyHighText(row({ likelyHigh: -0.012 }))).toBe('+1.9%')
    // P0 is the close when nothing traded by 4:10: shown as stored, and it may be negative
    expect(likelyHighText(row({ p0: 2.23, likelyHigh: -0.012 }))).toBe('−1.2%')
    expect(likelyHighText(row({ likelyHigh: null }))).toBe('—')
  })

  it('is reached when the stored high got to it, and unknown without both', () => {
    expect(reachedLikelyHigh(settled({}))).toBe(true)
    expect(reachedLikelyHigh(settled({ highChange: 0.049 }))).toBe(true)
    expect(reachedLikelyHigh(settled({ highChange: 0.048 }))).toBe(false)
    expect(reachedLikelyHigh(settled({ likelyHigh: -0.012, highChange: -0.005 }))).toBe(true)
    expect(reachedLikelyHigh(settled({ likelyHigh: null }))).toBeNull()
    expect(reachedLikelyHigh(settled({ highChange: null }))).toBeNull()
    expect(reachedLikelyHigh(row({ highChange: 0.9 }))).toBeNull() // open
    for (const status of ['no_trade', 'void', 'no_price'] as const) expect(reachedLikelyHigh(row({ status, highChange: 0.9 }))).toBeNull()
  })

  it('is counted over the settled nights, per list, leaving out rows without an estimate or a high', () => {
    const done = night({ day: '2026-12-04', settledAt: '2026-12-05T01:35:00Z' })
    const a = { day: '2026-12-04' }
    const rows = [
      settled({ ...a, symbol: 'A1', chanceRank: 1, moveRank: 2, highChange: 0.3 }),
      settled({ ...a, symbol: 'A2', chanceRank: 2, highChange: 0.01 }),
      settled({ ...a, symbol: 'A3', chanceRank: 3, likelyHigh: null, highChange: 0.5 }), // built before the column
      row({ ...a, symbol: 'A4', chanceRank: 4, status: 'no_trade', spiked: false }),
      settled({ ...a, symbol: 'A5', chanceRank: 11, moveRank: 1, highChange: 0.2 }),
      settled({ symbol: 'B1', chanceRank: 1, highChange: 0.9 }), // Wednesday's night is not in the record yet:
      row({ symbol: 'B2', chanceRank: 2 }), // this one is still open
    ]
    const nights = [night(), done]
    expect(likelyHighTally(rows, nights, 'model')).toEqual({ reached: 1, names: 2 })
    expect(likelyHighTally(rows, nights, 'movers')).toEqual({ reached: 2, names: 2 })
    expect(likelyHighTally([], nights, 'model')).toEqual({ reached: 0, names: 0 })
  })
})

describe('the live model', () => {
  const old = (day: string) => night({ day, modelVersion: 'm410-2026-12-09', settledAt: `${day}T23:35:00Z` })
  const live = (day: string) => night({ day, settledAt: `${day}T23:35:00Z` })
  const mixed = [old('2026-12-09'), live('2026-12-14'), old('2026-12-10'), live('2026-12-11')]

  it("keeps the nights built by the newest night's model, in the order given", () => {
    expect(liveNights(mixed).map((n) => n.day)).toEqual(['2026-12-14', '2026-12-11'])
    expect(liveNights([old('2026-12-09'), old('2026-12-10')])).toHaveLength(2)
    expect(liveNights([])).toEqual([])
  })

  it('says from when it counts, only when earlier nights are left out', () => {
    expect(recordLabel(mixed)).toBe('since Dec 11')
    expect(countedFromLine(mixed)).toBe("Counted from Dec 11, when the list's rules last changed: 2 earlier nights are left out.")
    expect(countedFromLine([live('2026-12-11'), old('2026-12-10')])).toBe(
      "Counted from Dec 11, when the list's rules last changed: 1 earlier night is left out.",
    )
    for (const same of [[live('2026-12-11'), live('2026-12-14')], [old('2026-12-09')], []]) {
      expect(recordLabel(same)).toBe('since the first forecast')
      expect(countedFromLine(same)).toBeNull()
    }
  })
})

describe('isMissingAfterhours', () => {
  it("knows the missing-table error of the after-hours forecast's tables, and nothing else", () => {
    expect(isMissingAfterhours({ code: 'PGRST205', message: "Could not find the table 'public.afterhours_forecast_days' in the schema cache" })).toBe(true)
    expect(isMissingAfterhours({ code: '42P01', message: 'relation "public.afterhours_forecast_days" does not exist' })).toBe(true)
    expect(isMissingAfterhours({ code: '42501', message: 'permission denied for table afterhours_forecast_days' })).toBe(false)
    expect(isMissingAfterhours({ code: 'PGRST205', message: "Could not find the table 'public.extended_forecast_days' in the schema cache" })).toBe(false)
    expect(isMissingAfterhours(null)).toBe(false)
  })
})
