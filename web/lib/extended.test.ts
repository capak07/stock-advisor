import { describe, expect, it } from 'vitest'
import type { NowQuote } from './spikes-now'
import {
  asOfLabel,
  baseLine,
  byNewest,
  fromCloseLine,
  footLine,
  listTally,
  listable,
  listedLabel,
  moveSub,
  rankRows,
  slotsLine,
  tallyOf,
  topOfEachList,
  type ExtendedDay,
  type ExtendedRow,
} from './extended'

/** A made-up after-hours list of Mon 2026-12-07 (cutoff 7:30 PM New York, 00:30 UTC the next day), not settled. */
const day = (over: Partial<ExtendedDay> = {}): ExtendedDay => ({
  sessionDay: '2026-12-07',
  session: 'post',
  baseDay: '2026-12-07',
  resultDay: '2026-12-08',
  cutoff: '2026-12-08T00:30:00Z',
  universe: 5588,
  answered: 5412,
  inBand: 2100,
  matched: 23,
  droppedSplit: 0,
  partial: false,
  settledAt: null,
  ...over,
})

/** A made-up listed stock: closed at US$2.23 (+31.2%), US$2.97 at 7:25 PM (+33.2%), 18 bars traded, not settled. */
const row = (over: Partial<ExtendedRow> = {}): ExtendedRow => ({
  sessionDay: '2026-12-07',
  session: 'post',
  rank: 1,
  symbol: 'ZX1',
  name: 'Zx One Corp',
  baseClose: 2.23,
  baseChange: 0.312,
  baseDollar: 55_400_000,
  price: 2.97,
  move: 0.332,
  priceAt: '2026-12-08T00:25:00Z',
  active: 18,
  rOpen: null,
  rHigh: null,
  rLow: null,
  rClose: null,
  highChange: null,
  closeChange: null,
  up30: null,
  up50: null,
  status: 'open',
  ...over,
})

const settled = (over: Partial<ExtendedRow>): ExtendedRow =>
  row({ status: 'settled', highChange: 0.1, closeChange: -0.05, up30: false, up50: false, ...over })

describe('byNewest', () => {
  it('puts the later session day first, and a day after hours before its pre-market', () => {
    const lists = [
      day({ sessionDay: '2026-12-04', session: 'post' }),
      day({ sessionDay: '2026-12-07', session: 'pre' }),
      day({ sessionDay: '2026-12-07', session: 'post' }),
    ]
    expect([...lists].sort(byNewest).map((d) => `${d.sessionDay} ${d.session}`)).toEqual([
      '2026-12-07 post',
      '2026-12-07 pre',
      '2026-12-04 post',
    ])
  })
})

describe('the list lines', () => {
  it('says how many of the matched it shows', () => {
    expect(listedLabel(10, 23)).toBe('10 of 23 listed')
    expect(listedLabel(4, 4)).toBe('4 listed')
  })

  it("gives the list's time in New York", () => {
    expect(asOfLabel(day())).toBe('as of 7:30 PM')
    expect(asOfLabel(day({ session: 'pre', cutoff: '2026-12-07T13:20:00Z' }))).toBe('as of 8:20 AM')
  })

  it('counts the five-minute bars traded, one in the singular', () => {
    expect(slotsLine(row())).toBe('18 five-minute bars traded')
    expect(slotsLine(row({ active: 1 }))).toBe('1 five-minute bar traded')
  })

  it("reads the last close's price, change and dollar volume, leaving out a missing part", () => {
    expect(baseLine(row())).toBe('Close US$2.23 · day +31.2% · US$55.4M traded')
    expect(baseLine(row({ baseChange: null, baseDollar: 812_000 }))).toBe('Close US$2.23 · US$812K traded')
    expect(baseLine(row({ baseChange: -0.04, baseDollar: null }))).toBe('Close US$2.23 · day −4.0%')
  })

  it('puts the listing price and its New York time under the move', () => {
    expect(moveSub(row())).toBe('US$2.97 · 7:25 PM')
    expect(moveSub(row({ price: 0.4512, priceAt: '2026-12-07T13:15:00Z' }))).toBe('US$0.4512 · 8:15 AM')
  })

  it('says how many more matched and what Yahoo answered', () => {
    expect(footLine(day(), 10)).toBe('13 more stocks matched · Yahoo answered for 5,412 of 5,588 stocks.')
    expect(footLine(day({ matched: 11 }), 10)).toBe('1 more stock matched · Yahoo answered for 5,412 of 5,588 stocks.')
    expect(footLine(day({ matched: 4 }), 4)).toBe('Yahoo answered for 5,412 of 5,588 stocks.')
    // the pipeline counts a stock dropped for a split among the matched: it is neither shown nor "more"
    expect(footLine(day({ matched: 13, droppedSplit: 2 }), 10)).toBe(
      '1 more stock matched · 2 dropped for a split · Yahoo answered for 5,412 of 5,588 stocks.',
    )
    expect(footLine(day({ matched: 2, droppedSplit: 2 }), 0)).toBe('2 dropped for a split · Yahoo answered for 5,412 of 5,588 stocks.')
  })

  it('counts the stocks a list could show without the ones dropped for a split', () => {
    expect(listable(day({ matched: 23, droppedSplit: 3 }))).toBe(20)
    expect(listable(day({ matched: 0, droppedSplit: 0 }))).toBe(0)
  })
})

describe('rankRows and topOfEachList', () => {
  it('orders by rank without changing the input', () => {
    const rows = [row({ rank: 3, symbol: 'C' }), row({ rank: 1, symbol: 'A' }), row({ rank: 2, symbol: 'B' })]
    expect(rankRows(rows).map((r) => r.symbol)).toEqual(['A', 'B', 'C'])
    expect(rows.map((r) => r.symbol)).toEqual(['C', 'A', 'B'])
  })

  it('keeps ranks 1 to 10 only', () => {
    const rows = Array.from({ length: 12 }, (_, i) => row({ rank: i + 1, symbol: `S${i + 1}` }))
    expect(topOfEachList(rows).map((r) => r.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })
})

describe('tallyOf', () => {
  const pre = day({ sessionDay: '2026-12-07', session: 'pre', settledAt: '2026-12-07T21:30:00Z' })
  const post = day({ sessionDay: '2026-12-04', session: 'post', settledAt: '2026-12-07T21:30:00Z' })
  const open = day({ sessionDay: '2026-12-07', session: 'post', settledAt: null })
  const rows = [
    settled({ sessionDay: '2026-12-07', session: 'pre', symbol: 'P1', up30: true, up50: true, closeChange: 0.2 }),
    settled({ sessionDay: '2026-12-07', session: 'pre', symbol: 'P2', rank: 2, up30: true, closeChange: -0.1 }),
    row({ sessionDay: '2026-12-07', session: 'pre', symbol: 'P3', rank: 3, status: 'void' }),
    settled({ sessionDay: '2026-12-07', session: 'pre', symbol: 'P11', rank: 11, up30: true, up50: true, closeChange: 0.9 }),
    settled({ sessionDay: '2026-12-04', session: 'post', symbol: 'Q1', closeChange: 0.04 }),
    row({ sessionDay: '2026-12-07', session: 'post', symbol: 'R1' }),
  ]

  it('counts the settled top 10 of settled pre-market lists', () => {
    expect(tallyOf(rows, [pre, post, open], 'pre')).toEqual({
      lists: 1,
      names: 2,
      up30: 2,
      up50: 1,
      medianClose: 0.05,
      closedUp: 1,
    })
  })

  it('counts after hours apart, and both together', () => {
    expect(tallyOf(rows, [pre, post, open], 'post')).toMatchObject({ lists: 1, names: 1, up30: 0, medianClose: 0.04 })
    expect(tallyOf(rows, [pre, post, open], 'both')).toMatchObject({ lists: 2, names: 3, up30: 2, up50: 1, closedUp: 2 })
  })

  it('has no median without names, and counts a settled list that matched nothing', () => {
    const empty = day({ sessionDay: '2026-12-03', session: 'post', matched: 0, settledAt: '2026-12-04T21:30:00Z' })
    expect(tallyOf([], [empty], 'post')).toEqual({ lists: 1, names: 0, up30: 0, up50: 0, medianClose: null, closedUp: 0 })
  })
})

describe('listTally', () => {
  it("tallies a list's settled top 10", () => {
    const rows = [
      settled({ symbol: 'A', up30: true, up50: true, closeChange: 0.3 }),
      settled({ symbol: 'B', rank: 2, up30: true, closeChange: 0.1 }),
      settled({ symbol: 'C', rank: 3, closeChange: -0.2 }),
      row({ symbol: 'D', rank: 4, status: 'no_price' }),
      settled({ symbol: 'K', rank: 11, up30: true, up50: true, closeChange: 1 }),
    ]
    expect(listTally(rows)).toEqual({ settled: 3, up30: 2, up50: 1, medianClose: 0.1 })
  })
})

describe('fromCloseLine', () => {
  const quote = (fromClose?: { close: number; session: 'pre' | 'day' | 'post' }): NowQuote => ({
    price: 0.5553,
    dayHigh: null,
    open: null,
    at: '2026-12-09T00:55:00Z',
    ...(fromClose ? { fromClose } : {}),
  })

  it("measures the latest trade from its close, in a broker's words for the session", () => {
    const after = fromCloseLine(quote({ close: 0.399, session: 'post' }))
    expect(after?.text).toBe('+39.2% after hours')
    expect(after?.change).toBeCloseTo(0.5553 / 0.399 - 1, 10)
    expect(after?.title).toBe("From the day's close")
    expect(fromCloseLine(quote({ close: 0.617, session: 'pre' }))).toMatchObject({ text: '\u221210.0% pre-market', title: 'From the last close' })
    expect(fromCloseLine(quote({ close: 0.5553, session: 'day' }))).toMatchObject({ change: 0, text: '0.0% today', title: 'From the previous close' })
  })

  it('gives none without a close', () => {
    expect(fromCloseLine(quote())).toBeNull()
  })

  it("names the day of a regular-session trade from a day before today, New York time", () => {
    // the quote's trade is Tue 2026-12-08, 10:00 AM New York; a day's session that is not today's is named
    const tue = { ...quote({ close: 0.5, session: 'day' }), at: '2026-12-08T15:00:00Z' }
    expect(fromCloseLine(tue, '2026-12-08')?.text).toBe('+11.1% today')
    expect(fromCloseLine(tue, '2026-12-09')?.text).toBe('+11.1% on Tue')
    expect(fromCloseLine(tue)?.text).toBe('+11.1% today')
    // the extended sessions keep their names
    expect(fromCloseLine(quote({ close: 0.5, session: 'post' }), '2026-12-09')?.text).toBe('+11.1% after hours')
  })
})
