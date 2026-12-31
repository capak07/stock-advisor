import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { countTrades, countsByItself, factorAfter, NO_SPLITS, splitHint, splitName, type Split, type SplitEvent, type StockSplits } from './splits'
import type { Account, AssetType, Trade } from './types'

type TradeCase = [side: 'buy' | 'sell', account: Account, symbol: string, assetType: AssetType, day: string, qty: number, price: number]
interface Book {
  name: string
  splits: [symbol: string, day: string, ratio: number, counted: boolean][]
  counts: [symbol: string, day: string, account: Account, qty: number][]
  trades: TradeCase[]
  counted: [qty: number, price: number][]
  held: Record<string, number>
  events: Pick<SplitEvent, 'account' | 'symbol' | 'day' | 'before' | 'after' | 'yahoo' | 'corrected'>[]
}
// The pipeline's portfolio/splits.py passes the same file. Read, not imported, so a build of web/ alone never needs it.
const CASES = JSON.parse(readFileSync(new URL('../../../testdata/stock_splits.json', import.meta.url), 'utf8')) as {
  ratios: [number, boolean][]
  books: Book[]
}

const splitsOf = (book: Pick<Book, 'splits' | 'counts'>): StockSplits => ({
  splits: book.splits.map(([symbol, day, ratio, counted]) => ({ symbol, day, ratio, counted })),
  counts: book.counts.map(([symbol, day, account, qty]) => ({ symbol, day, account, qty })),
})
const tradesOf = (book: Pick<Book, 'trades'>): Trade[] =>
  book.trades.map(([side, account, symbol, assetType, day, qty, price]) => ({
    side, account, symbol, assetType, day, qty, price, currency: 'USD', fxRateCad: 1.4,
  }))
const SPLIT: Split = { symbol: 'XYZ', day: '2026-01-12', ratio: 0.05, counted: true }
const DAY_5: TradeCase = ['buy', 'tfsa', 'XYZ', 'stock', '2026-01-05', 110, 0.5]

describe('countTrades', () => {
  it.each(CASES.books.map((book) => [book.name, book] as const))('%s', (_, book) => {
    const typed = tradesOf(book)
    const { trades, events } = countTrades(typed, splitsOf(book))
    expect(trades).toHaveLength(book.counted.length)
    trades.forEach((t, i) => {
      expect(t.qty).toBeCloseTo(book.counted[i][0], 9)
      expect(t.price).toBeCloseTo(book.counted[i][1], 9)
      expect(t.qty).toBeCloseTo(typed[i].qty * t.factor, 9)
      expect(t.qty * t.price).toBeCloseTo(typed[i].qty * typed[i].price, 9) // what was paid never changes
    })
    expect(events).toHaveLength(book.events.length)
    events.forEach((e, i) => {
      const { before, after, yahoo, ...rest } = book.events[i]
      expect(e).toMatchObject(rest)
      expect([e.before, e.after, e.yahoo]).toEqual([before, after, yahoo].map((n) => expect.closeTo(n, 9)))
      expect(e.before * e.factor).toBeCloseTo(e.after, 9)
    })
  })

  it('leaves the typed trades alone and keeps their other fields', () => {
    const typed = [{ ...tradesOf({ trades: [DAY_5] })[0], id: 7 }]
    const { trades } = countTrades(typed, { splits: [SPLIT], counts: [] })
    expect(trades[0]).toMatchObject({ id: 7, qty: 5.5, price: 10, factor: 0.05 })
    expect(typed[0]).toMatchObject({ qty: 110, price: 0.5 })
    expect(countTrades(typed, NO_SPLITS)).toEqual({ trades: [{ ...typed[0], factor: 1 }], events: [] })
  })
})

describe('countsByItself', () => {
  it.each([...CASES.ratios, [NaN, false], [Infinity, false]] as [number, boolean][])('%s: %s', (ratio, counts) => {
    expect(countsByItself(ratio)).toBe(counts)
  })
})

describe('factorAfter', () => {
  const { events } = countTrades(tradesOf({ trades: [DAY_5] }), {
    splits: [SPLIT, { symbol: 'XYZ', day: '2026-06-01', ratio: 2, counted: true }],
    counts: [],
  })
  it('is what a share typed on a day is in today’s shares', () => {
    expect(factorAfter(events, '2026-01-11')).toBeCloseTo(0.1)
    expect(factorAfter(events, '2026-01-12')).toBe(2) // the split's own day is already on the new shares
    expect(factorAfter(events, '2026-06-01')).toBe(1)
    expect(factorAfter([], '2026-01-01')).toBe(1)
  })
})

describe('splitName', () => {
  it.each([
    [0.05, '1-for-20'],
    [1.5, '3-for-2'],
    [0.43763, '1-for-2.285'],
    [1.281, '1,281-for-1,000'],
    [10, '10-for-1'],
    [1 / 7, '1-for-7'],
    [2 / 3, '2-for-3'],
    [0.0005, '1-for-2,000'],
  ])('%s is %s', (ratio, name) => expect(splitName(ratio)).toBe(name))
})

describe('splitHint', () => {
  const later: Split = { symbol: 'XYZ', day: '2026-06-01', ratio: 2, counted: true }
  const spinOff: Split = { symbol: 'XYZ', day: '2026-07-01', ratio: 1.281, counted: false }
  it('says which splits a trade typed for a day is counted through', () => {
    expect(splitHint([SPLIT], 'XYZ', '2026-01-05')).toBe(
      'Type this trade as it was on that day. The 1-for-20 split on Jan 12 is counted for you.',
    )
    expect(splitHint([later, SPLIT, spinOff], 'XYZ', '2026-01-05')).toBe(
      'Type this trade as it was on that day. The 1-for-20 split on Jan 12 and the 2-for-1 split on Jun 1 are counted for you.',
    )
  })
  it('is null on or after the split, for another stock, and for what is not counted', () => {
    expect(splitHint([SPLIT], 'XYZ', '2026-01-12')).toBeNull()
    expect(splitHint([SPLIT], 'OTHR', '2026-01-05')).toBeNull()
    expect(splitHint([spinOff], 'XYZ', '2026-01-05')).toBeNull()
    expect(splitHint([SPLIT], 'XYZ', '')).toBeNull()
  })
})
