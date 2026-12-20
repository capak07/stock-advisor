import { describe, expect, it } from 'vitest'
import {
  EMPTY_DAY_LINE,
  EMPTY_LINE,
  NOTES,
  PARTIAL_LINE,
  RANK_NOTE,
  RESEARCH_LINE,
  SPIKES_LINE,
  TOP,
  UNRANKED_NOTE,
  footLine,
  hasPremarketMove,
  heatLine,
  listMark,
  listedLabel,
  lookupFailed,
  missesLine,
  morningTally,
  orderRows,
  partialMornings,
  rankRows,
  shrankLine,
  spikesNotice,
  tallyOf,
  topOfEachDay,
  up50Line,
  type SpikeDay,
  type SpikeRow,
} from './spikes'

/** A listed stock on Dec 4 (J = Dec 3), List A only, no float, nothing settled; made-up symbols. */
const row = (over: Partial<SpikeRow> = {}): SpikeRow => ({
  id: 1,
  day: '2026-12-04',
  jDay: '2026-12-03',
  symbol: 'ZZAA',
  name: 'Zeta Alpha Corp',
  onA: true,
  onF: false,
  jClose: 2.0,
  jChange: 0.25,
  run5Change: 0.4,
  volumeX: 3.2,
  dollarVolume: 1_500_000,
  up20: true,
  prior100: false,
  run5: false,
  volx10: false,
  splitDay: '2026-11-12',
  splitRatio: 0.1,
  sessionsSinceSplit: 15,
  floatShares: null,
  floatSource: 'unknown',
  floatValue: null,
  shortPct: null,
  premarketStatus: null,
  premarketPrice: null,
  premarketMove: null,
  premarketAt: null,
  dOpen: null,
  dHigh: null,
  dLow: null,
  dClose: null,
  dDollar: null,
  highChange: null,
  closeChange: null,
  doubled: null,
  up50: null,
  status: 'open',
  ...over,
})

const day = (over: Partial<SpikeDay> = {}): SpikeDay => ({
  day: '2026-12-04',
  jDay: '2026-12-03',
  priced: 5000,
  heat: 137,
  onA: 20,
  onF: 30,
  listed: 48,
  droppedSplit: 0,
  floatYahoo: 0,
  floatSaved: 126,
  floatNone: 3,
  floatUnknown: 8,
  floatPartial: false,
  settledAt: '2026-12-05T13:20:00Z',
  pricedD: 4900,
  up50Count: 12,
  doubled: [],
  ...over,
})

const settled = (over: Partial<SpikeRow>): SpikeRow =>
  row({ status: 'settled', doubled: false, up50: false, closeChange: 0, ...over })

describe('copy', () => {
  it('is the fixed page copy', () => {
    expect(SPIKES_LINE).toBe(
      'Cheap US stocks whose tradable shares just shrank (a recent reverse split, or a float under 1 million shares) and that showed heat yesterday: the 10 with the biggest pre-market moves. Results count the regular session only, from the open; moves before the open belong on Pre & after hours. A watch list, not picks: nothing is ordered.',
    )
    expect(RESEARCH_LINE).toBe(
      'Over the month replayed (Nov 4 to Dec 7, 2026), 10 of the 629 stocks matching the rules doubled from the open, and the typical one closed 1.5% below its open.',
    )
    expect(RANK_NOTE).toBe(
      'Ranked by the pre-market move, biggest first. Stocks without a pre-market price come after: both lists first, then the smallest float.',
    )
    expect(UNRANKED_NOTE).toBe('No pre-market prices for this list, so it keeps the usual order: both lists first, then the smallest float.')
    expect(PARTIAL_LINE).toBe('Too few floats this morning: List F is partial and left out of its record.')
    expect(EMPTY_DAY_LINE).toBe('No stock matched either list this morning.')
    expect(EMPTY_LINE).toBe('The first list appears before the next US open.')
    expect(NOTES).toEqual([
      "Float is Yahoo's figure and can lag a split. When Yahoo refuses, a saved reading up to 30 days old stands in, marked saved in the list.",
      'New listings join after 25 sessions of history.',
      "Prices are daily bars adjusted for splits. Results run from the listing day's open to its high and close, and are filled in that evening, or the next morning at the latest.",
      "The ranking was tested on one month only (Nov 4 to Dec 4, 2026), with pre-market prices rebuilt from Yahoo's 5-minute bars; that month's lists are ranked the same way here.",
      "Moves before the open don't count here; they belong on Pre & after hours. In the month the ranking was tested, 7 in 100 of the top 10 rose 50% or more from the open (3 in 100 of the rest), and the typical one closed about 2.5% below its open.",
      'The research and the replay had no delisted stocks, which flatters them.',
      'The Day trade scan skips stocks under $1 and thinly traded ones, so it rarely covers these; this page does not use it.',
    ])
  })
})

describe('orderRows', () => {
  it('puts both-lists rows first, then the smallest float value, rows without a float last, ties by symbol', () => {
    const rows = [
      row({ symbol: 'ZNOF', onA: true, onF: false, floatValue: null }),
      row({ symbol: 'ZBIG', onA: false, onF: true, floatValue: 1_800_000 }),
      row({ symbol: 'ZBTH', onA: true, onF: true, floatValue: 900_000 }),
      row({ symbol: 'ZSML', onA: false, onF: true, floatValue: 300_000 }),
      row({ symbol: 'ZABT', onA: true, onF: true, floatValue: 900_000 }),
      row({ symbol: 'ZANF', onA: true, onF: false, floatValue: null }),
      row({ symbol: 'ZTIE', onA: true, onF: false, floatValue: 300_000 }),
    ]
    expect(orderRows(rows).map((r) => r.symbol)).toEqual(['ZABT', 'ZBTH', 'ZSML', 'ZTIE', 'ZBIG', 'ZANF', 'ZNOF'])
  })

  it('leaves the given array alone', () => {
    const rows = [row({ symbol: 'ZB' }), row({ symbol: 'ZA' })]
    orderRows(rows)
    expect(rows.map((r) => r.symbol)).toEqual(['ZB', 'ZA'])
  })
})

describe('hasPremarketMove', () => {
  it('needs a priced reading with a move; a flat move of 0 counts (Review Focus 2)', () => {
    expect(hasPremarketMove(row({ premarketStatus: 'priced', premarketMove: 0 }))).toBe(true)
    expect(hasPremarketMove(row({ premarketStatus: 'priced', premarketMove: null }))).toBe(false)
    expect(hasPremarketMove(row({ premarketStatus: 'no_trades' }))).toBe(false)
    expect(hasPremarketMove(row({ premarketStatus: 'failed' }))).toBe(false)
    expect(hasPremarketMove(row())).toBe(false)
  })
})

describe('rankRows', () => {
  it('puts stocks with a pre-market move first, biggest first, then the rest in the old order', () => {
    const rows = [
      row({ symbol: 'ZNOT', premarketStatus: 'no_trades' }),
      row({ symbol: 'ZDWN', premarketStatus: 'priced', premarketMove: -0.05 }),
      row({ symbol: 'ZBTH', onF: true, floatValue: 900_000, premarketStatus: 'failed' }),
      row({ symbol: 'ZUP1', premarketStatus: 'priced', premarketMove: 0.12 }),
      row({ symbol: 'ZNUL' }),
      row({ symbol: 'ZUP2', premarketStatus: 'priced', premarketMove: 0.83 }),
      row({ symbol: 'ZPNM', premarketStatus: 'priced', premarketMove: null }),
    ]
    expect(rankRows(rows).map((r) => r.symbol)).toEqual(['ZUP2', 'ZUP1', 'ZDWN', 'ZBTH', 'ZNOT', 'ZNUL', 'ZPNM'])
  })

  it('breaks a tie in the move by the old order', () => {
    const rows = [
      row({ symbol: 'ZTB', premarketStatus: 'priced', premarketMove: 0.2, floatValue: 2_000_000 }),
      row({ symbol: 'ZTA', premarketStatus: 'priced', premarketMove: 0.2, floatValue: 1_000_000 }),
      row({ symbol: 'ZTC', onF: true, premarketStatus: 'priced', premarketMove: 0.2, floatValue: 3_000_000 }),
    ]
    expect(rankRows(rows).map((r) => r.symbol)).toEqual(['ZTC', 'ZTA', 'ZTB'])
  })

  it('keeps the old order when no stock has a pre-market move (Review Focus 1)', () => {
    const rows = [
      row({ symbol: 'ZB', floatValue: 2_000_000, premarketStatus: 'failed' }),
      row({ symbol: 'ZA', floatValue: 1_000_000, premarketStatus: 'no_trades' }),
      row({ symbol: 'ZC', floatValue: 500_000 }),
    ]
    expect(rankRows(rows).map((r) => r.symbol)).toEqual(['ZC', 'ZA', 'ZB'])
  })

  it('ranks a move of exactly 0 between the rises and the falls, ahead of a stock without one (Review Focus 2)', () => {
    const rows = [
      row({ symbol: 'ZNEG', premarketStatus: 'priced', premarketMove: -0.01 }),
      row({ symbol: 'ZZER', premarketStatus: 'priced', premarketMove: 0 }),
      row({ symbol: 'ZNOT', premarketStatus: 'no_trades' }),
      row({ symbol: 'ZPOS', premarketStatus: 'priced', premarketMove: 0.01 }),
    ]
    expect(rankRows(rows).map((r) => r.symbol)).toEqual(['ZPOS', 'ZZER', 'ZNEG', 'ZNOT'])
  })

  it('leaves the given array alone', () => {
    const rows = [row({ symbol: 'ZB' }), row({ symbol: 'ZA', premarketStatus: 'priced', premarketMove: 0.1 })]
    rankRows(rows)
    expect(rows.map((r) => r.symbol)).toEqual(['ZB', 'ZA'])
  })
})

describe('lookupFailed', () => {
  it('is true for a failed lookup, a priced reading with no move and no reading; false for no trades and a move of 0', () => {
    expect(lookupFailed(row({ premarketStatus: 'failed' }))).toBe(true)
    expect(lookupFailed(row({ premarketStatus: 'priced', premarketMove: null }))).toBe(true)
    expect(lookupFailed(row())).toBe(true)
    expect(lookupFailed(row({ premarketStatus: 'no_trades' }))).toBe(false)
    expect(lookupFailed(row({ premarketStatus: 'priced', premarketMove: 0 }))).toBe(false)
  })
})

describe('listedLabel', () => {
  it('says how many of the listed stocks are shown', () => {
    expect(TOP).toBe(10)
    expect(listedLabel(10, 48)).toBe('10 of 48 listed')
    expect(listedLabel(4, 4)).toBe('4 listed')
    expect(listedLabel(1, 1)).toBe('1 listed')
  })
})

describe('listMark', () => {
  it('names the list', () => {
    expect(listMark(row({ onA: true, onF: true }))).toBe('Both lists')
    expect(listMark(row({ onA: true, onF: false }))).toBe('List A')
    expect(listMark(row({ onA: false, onF: true }))).toBe('List F')
  })
})

describe('shrankLine', () => {
  it('gives a List A row its split and no float', () => {
    const line = shrankLine(row({ splitRatio: 1 / 24, sessionsSinceSplit: 15, floatShares: 520_000, floatSource: 'yahoo', floatValue: 1_201_200 }))
    expect(line).toEqual({ list: 'List A', split: 'split 1-for-24, 15 sessions ago', float: null, saved: false, floatValue: null })
  })

  it('gives a List F row its float, its dollar value and no split', () => {
    const line = shrankLine(
      row({ onA: false, onF: true, splitRatio: null, sessionsSinceSplit: null, floatShares: 520_000, floatSource: 'yahoo', floatValue: 1_201_200 }),
    )
    expect(line).toEqual({ list: 'List F', split: null, float: 'float 0.52M', saved: false, floatValue: 'US$1.2M' })
  })

  it('gives a row on both lists the split and the float, and marks a saved float', () => {
    const line = shrankLine(
      row({ onF: true, splitRatio: 0.1, sessionsSinceSplit: 2, floatShares: 760_000, floatSource: 'saved', floatValue: 95_000 }),
    )
    expect(line).toEqual({ list: 'Both lists', split: 'split 1-for-10, 2 sessions ago', float: 'float 0.76M', saved: true, floatValue: 'US$95K' })
  })

  it('counts one session and a split on yesterday', () => {
    expect(shrankLine(row({ splitRatio: 0.04, sessionsSinceSplit: 1 })).split).toBe('split 1-for-25, 1 session ago')
    expect(shrankLine(row({ splitRatio: 0.04, sessionsSinceSplit: 0 })).split).toBe('split 1-for-25, yesterday')
    expect(shrankLine(row({ splitRatio: 0.04, sessionsSinceSplit: null })).split).toBe('split 1-for-25')
  })

  it('leaves out a split it cannot read, and says when a List F float is missing', () => {
    expect(shrankLine(row({ splitRatio: null })).split).toBeNull()
    expect(shrankLine(row({ splitRatio: 2 })).split).toBeNull()
    const none = shrankLine(row({ onA: false, onF: true, floatSource: 'none' }))
    expect(none).toEqual({ list: 'List F', split: null, float: 'no float from Yahoo', saved: false, floatValue: null })
    expect(shrankLine(row({ onA: false, onF: true, floatSource: 'unknown' })).float).toBe('float unknown')
  })

  it('writes a tiny float in thousands', () => {
    expect(shrankLine(row({ onF: true, floatShares: 8_000, floatSource: 'yahoo', floatValue: 800 })).float).toBe('float 8K')
  })
})

describe('heatLine', () => {
  it("reads yesterday's close, its change, the 5-session change and the volume", () => {
    expect(heatLine(row({ jClose: 2.31, jChange: 0.323, run5Change: 0.81, volumeX: 12.4 }))).toBe(
      'Close US$2.31 · yesterday +32.3% · 5 sessions +81.0% · volume 12.4×',
    )
  })

  it('leaves out what is missing', () => {
    expect(heatLine(row({ jClose: null, run5Change: null, volumeX: null, jChange: -0.05 }))).toBe('yesterday −5.0%')
  })
})

describe('footLine', () => {
  it('reads how many more matched, the float coverage and the unpriced stocks in one line', () => {
    expect(footLine(day({ heat: 137, floatYahoo: 0, floatSaved: 126 }), 38, 3, 48)).toBe(
      '38 more stocks matched the rules · float known for 126 of 137 stocks with heat (Yahoo 0, saved 126) · the pre-market lookup failed for 3 of 48 stocks, so they were not ranked.',
    )
  })

  it('says 1 more and 1 unpriced in the singular, and leaves out zeros', () => {
    expect(footLine(day({ heat: 40, floatYahoo: 30, floatSaved: 6 }), 1, 1, 11)).toBe(
      '1 more stock matched the rules · float known for 36 of 40 stocks with heat (Yahoo 30, saved 6) · the pre-market lookup failed for 1 of 11 stocks, so it was not ranked.',
    )
    expect(footLine(day({ heat: 40, floatYahoo: 30, floatSaved: 6 }), 0, 0, 4)).toBe(
      'Float known for 36 of 40 stocks with heat (Yahoo 30, saved 6).',
    )
  })
})

describe('morningTally', () => {
  it("counts the settled stocks of the morning's top 10: doubled, up 50% and the median close", () => {
    const rows = [
      settled({ symbol: 'ZA', premarketStatus: 'priced', premarketMove: 0.3, doubled: true, up50: true, closeChange: 0.6 }),
      settled({ symbol: 'ZB', premarketStatus: 'priced', premarketMove: 0.2, up50: true, closeChange: 0.1 }),
      settled({ symbol: 'ZC', premarketStatus: 'priced', premarketMove: 0.1, closeChange: -0.2 }),
      row({ symbol: 'ZV', premarketStatus: 'priced', premarketMove: 0.05, status: 'void' }),
    ]
    expect(morningTally(rows)).toEqual({ settled: 3, doubled: 1, up50: 2, medianClose: 0.1 })
  })

  it('counts only the top 10 the morning showed, and nothing settled as no median', () => {
    const top = Array.from({ length: 10 }, (_, i) =>
      settled({ symbol: `ZT${i}`, premarketStatus: 'priced', premarketMove: 0.5 - i / 100, closeChange: 0 }))
    const eleventh = settled({ symbol: 'ZX', doubled: true, up50: true, closeChange: 1 })
    expect(morningTally([...top, eleventh])).toEqual({ settled: 10, doubled: 0, up50: 0, medianClose: 0 })
    expect(morningTally([row({ status: 'open' })])).toEqual({ settled: 0, doubled: 0, up50: 0, medianClose: null })
  })
})

describe('tallyOf', () => {
  const days = [
    day({ day: '2026-12-01', floatPartial: false }),
    day({ day: '2026-12-02', floatPartial: true }),
    day({ day: '2026-12-03', floatPartial: false }),
  ]

  it('counts the names whose high reached +15% above the open, and the +15% plan: +15% when reached, else the close (owner 2026-12-09)', () => {
    const rows = [
      settled({ day: '2026-12-01', symbol: 'ZH1', highChange: 0.4, closeChange: -0.3 }), // reached: +15%, not its close
      settled({ day: '2026-12-01', symbol: 'ZH2', highChange: 2.3 / 2 - 1, closeChange: 0.02 }), // 2.00 to 2.30: reached
      settled({ day: '2026-12-01', symbol: 'ZH3', highChange: 0.149, closeChange: -0.2 }), // just short: its close
      settled({ day: '2026-12-01', symbol: 'ZH4', highChange: null, closeChange: null }), // no result: out of the plan
    ]
    const t = tallyOf(rows, days, 'A')
    expect(t.names).toBe(4)
    expect(t.up15).toBe(2)
    expect(t.plan15).toBeCloseTo((0.15 + 0.15 - 0.2) / 3)
  })

  it('counts settled rows only: open, void and no_price are left out (Review Focus 3)', () => {
    const rows = [
      settled({ day: '2026-12-01', symbol: 'ZS1', closeChange: -0.1 }),
      row({ day: '2026-12-01', symbol: 'ZOP', status: 'open' }),
      row({ day: '2026-12-01', symbol: 'ZVD', status: 'void', doubled: true, closeChange: 1.2 }),
      row({ day: '2026-12-01', symbol: 'ZNP', status: 'no_price' }),
    ]
    expect(tallyOf(rows, days, 'A')).toEqual({ names: 1, mornings: 3, doubled: 0, up50: 0, medianClose: -0.1, closedUp: 0, up15: 0, plan15: -0.1 })
  })

  it("leaves a partial day's F rows out of F but keeps its A rows in either", () => {
    const rows = [
      settled({ day: '2026-12-01', symbol: 'ZF1', onA: false, onF: true, doubled: true, up50: true, closeChange: 0.3 }),
      settled({ day: '2026-12-02', symbol: 'ZF2', onA: false, onF: true, closeChange: -0.2 }),
      settled({ day: '2026-12-02', symbol: 'ZA2', onA: true, onF: false, up50: true, closeChange: 0 }),
      settled({ day: '2026-12-02', symbol: 'ZB2', onA: true, onF: true, closeChange: -0.1 }),
      settled({ day: '2026-12-03', symbol: 'ZA3', onA: true, onF: false, closeChange: 0.1 }),
    ]
    expect(tallyOf(rows, days, 'F')).toEqual({ names: 1, mornings: 2, doubled: 1, up50: 1, medianClose: 0.3, closedUp: 1, up15: 0, plan15: 0.3 })
    expect(tallyOf(rows, days, 'A')).toEqual({ names: 3, mornings: 3, doubled: 0, up50: 1, medianClose: 0, closedUp: 1, up15: 0, plan15: 0 })
    const either = tallyOf(rows, days, 'either')
    expect(either.names).toBe(4)
    expect(either.mornings).toBe(3)
    expect(either.doubled).toBe(1)
    expect(either.up50).toBe(2)
    expect(either.closedUp).toBe(2)
  })

  it('takes the median of the next closes: [−0.1, 0.0, 0.3] is 0.0, and an even count averages the middle two', () => {
    const three = [-0.1, 0.0, 0.3].map((c, i) => settled({ day: '2026-12-01', symbol: `ZM${i}`, closeChange: c }))
    expect(tallyOf(three, days, 'A').medianClose).toBe(0)
    const four = [0.3, -0.1, 0.1, -0.3].map((c, i) => settled({ day: '2026-12-01', symbol: `ZM${i}`, closeChange: c }))
    expect(tallyOf(four, days, 'A').medianClose).toBeCloseTo(0)
  })

  it('reads nothing as no median and counts the mornings alone', () => {
    expect(tallyOf([], days, 'either')).toEqual({ names: 0, mornings: 3, doubled: 0, up50: 0, medianClose: null, closedUp: 0, up15: 0, plan15: null })
  })

  it('counts only settled days, and only rows of those days', () => {
    const waiting = [...days, day({ day: '2026-12-04', settledAt: null })]
    const rows = [settled({ day: '2026-12-04', symbol: 'ZW', doubled: true }), settled({ day: '2026-12-03', symbol: 'ZD' })]
    expect(tallyOf(rows, waiting, 'A')).toMatchObject({ names: 1, mornings: 3, doubled: 0 })
  })
})

describe('partialMornings', () => {
  it('counts the settled partial mornings', () => {
    const days = [day({ day: '2026-12-01', floatPartial: true }), day({ day: '2026-12-02' }), day({ day: '2026-12-03', floatPartial: true, settledAt: null })]
    expect(partialMornings(days)).toBe(1)
  })
})

describe('missesLine', () => {
  it('counts every doubler and those on a list the night before', () => {
    const days = [
      day({
        day: '2026-12-02',
        doubled: [
          { symbol: 'ZD1', high: 1.4, close: 0.5, on: 'A' },
          { symbol: 'ZD2', high: 1.1, close: 0.2, on: 'heat' },
          { symbol: 'ZD3', high: 1.0, close: -0.1, on: 'none' },
        ],
      }),
      day({
        day: '2026-12-03',
        doubled: [
          { symbol: 'ZD4', high: 2.0, close: 0.9, on: 'split' },
          { symbol: 'ZD5', high: 1.2, close: 0.3, on: 'heat' },
        ],
      }),
    ]
    const rows = [settled({ day: '2026-12-02', symbol: 'ZD1', doubled: true, up50: true })]
    expect(missesLine(days, rows)).toBe(
      "Across all cheap stocks, 5 doubled from the open on 2 mornings; on a list the night before: 1; in that morning's top 10: 1.",
    )
  })

  it('says morning for one, and counts A+F and F as listed', () => {
    const days = [
      day({
        doubled: [
          { symbol: 'ZD1', high: 1.4, close: 0.5, on: 'A+F' },
          { symbol: 'ZD2', high: 1.1, close: 0.2, on: 'F' },
        ],
      }),
    ]
    expect(missesLine(days, [])).toBe(
      "Across all cheap stocks, 2 doubled from the open on 1 morning; on a list the night before: 2; in that morning's top 10: 0.",
    )
  })

  it('leaves out days not settled yet', () => {
    const days = [day({ doubled: [] }), day({ day: '2026-12-05', settledAt: null, doubled: null })]
    expect(missesLine(days, [])).toBe(
      "Across all cheap stocks, 0 doubled from the open on 1 morning; on a list the night before: 0; in that morning's top 10: 0.",
    )
  })
})

describe('topOfEachDay', () => {
  it("keeps each morning's first 10 by rank, a top stock voided later keeping its place (Review Focus 4)", () => {
    const first = Array.from({ length: 11 }, (_, i) =>
      settled({ day: '2026-12-01', symbol: `ZT${String(i).padStart(2, '0')}`, premarketStatus: 'priced', premarketMove: (20 - i) / 100 }))
    first[0] = { ...first[0], status: 'void' }
    const top = topOfEachDay([...first, settled({ day: '2026-12-02', symbol: 'ZOTH' })])
    expect(top.filter((r) => r.day === '2026-12-01').map((r) => r.symbol)).toEqual(
      ['ZT00', 'ZT01', 'ZT02', 'ZT03', 'ZT04', 'ZT05', 'ZT06', 'ZT07', 'ZT08', 'ZT09'])
    expect(top.filter((r) => r.day === '2026-12-02').map((r) => r.symbol)).toEqual(['ZOTH'])
  })

  it("keeps each morning's top stock alone with 1, a voided one keeping its place (the second is not promoted)", () => {
    const first = Array.from({ length: 3 }, (_, i) =>
      settled({ day: '2026-12-01', symbol: `ZT${i}`, premarketStatus: 'priced', premarketMove: (20 - i) / 100 }))
    first[0] = { ...first[0], status: 'void' }
    const top = topOfEachDay([...first, settled({ day: '2026-12-02', symbol: 'ZOTH' })], 1)
    expect(top.map((r) => [r.day, r.symbol, r.status])).toEqual([['2026-12-01', 'ZT0', 'void'], ['2026-12-02', 'ZOTH', 'settled']])
  })
})

describe('up50Line', () => {
  it('counts the listed stocks that rose 50% or more on settled days, and those in the top 10', () => {
    const days = [day({ day: '2026-12-03' }), day({ day: '2026-12-04', settledAt: null })]
    const rows = [
      settled({ day: '2026-12-03', symbol: 'ZU1', up50: true }),
      settled({ day: '2026-12-03', symbol: 'ZU2', up50: true, doubled: true }),
      settled({ day: '2026-12-03', symbol: 'ZU3' }),
      row({ day: '2026-12-03', symbol: 'ZU4', status: 'void', up50: true }),
      settled({ day: '2026-12-04', symbol: 'ZU5', up50: true }),
    ]
    expect(up50Line(days, rows)).toBe("Listed stocks that rose 50% or more from the open: 2; in that morning's top 10: 2.")
  })

  it("counts a listed stock outside that morning's top 10 as listed, not in the top 10 (Review Focus 5)", () => {
    const rows = [
      ...Array.from({ length: 10 }, (_, i) => settled({ day: '2026-12-04', symbol: `ZT${i}`, premarketStatus: 'priced', premarketMove: 0.1 })),
      settled({ day: '2026-12-04', symbol: 'ZLATE', doubled: true, up50: true }),
    ]
    const days = [day({ doubled: [{ symbol: 'ZLATE', high: 1.5, close: 0.4, on: 'A' }] })]
    expect(up50Line(days, rows)).toBe("Listed stocks that rose 50% or more from the open: 1; in that morning's top 10: 0.")
    expect(missesLine(days, rows)).toBe(
      "Across all cheap stocks, 1 doubled from the open on 1 morning; on a list the night before: 1; in that morning's top 10: 0.",
    )
  })
})

describe('spikesNotice', () => {
  const today = '2026-12-04'

  it("is null when the newest list is today's", () => {
    expect(spikesNotice(today, today, { day: today, error: 'RuntimeError: boom', skipped: null })).toBeNull()
  })

  it("says this morning's check failed", () => {
    expect(spikesNotice('2026-12-03', today, { day: today, error: 'RuntimeError: boom', skipped: null })).toEqual({
      failed: true,
      text: "This morning's spike check failed: RuntimeError: boom",
    })
  })

  it("says this morning's list was skipped and why", () => {
    expect(spikesNotice('2026-12-03', today, { day: today, error: null, skipped: 'split check failed: TimeoutError' })).toEqual({
      failed: false,
      text: "This morning's list was skipped: split check failed: TimeoutError",
    })
  })

  it("says this morning's list isn't stored yet, and an earlier morning's failure reads the same", () => {
    const text = "This morning's list isn't stored yet. The newest list is from Thursday, Dec 3."
    expect(spikesNotice('2026-12-03', today, null)).toEqual({ failed: false, text })
    expect(spikesNotice('2026-12-03', today, { day: '2026-12-03', error: 'old', skipped: null })).toEqual({ failed: false, text })
  })

  it('is null with no list and nothing wrong this morning', () => {
    expect(spikesNotice(null, today, null)).toBeNull()
  })
})
