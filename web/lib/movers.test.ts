import { describe, expect, it, vi } from 'vitest'
import { BEST_HISTORY, STRONG_HISTORY } from './chance'
import {
  ALPACA_LINE,
  REPLAY_LINE,
  sourceLine,
  EVERY_FIVE_FROM,
  FIVE_MINUTE_FROM,
  MOVER_BEST_LINE,
  MOVER_STRONG_LINE,
  NOTES,
  PAGE_LINE,
  PILL_LABEL,
  PILL_LINE,
  SLOTS,
  TOP_MOVE_LABEL,
  TOP_MOVE_LINE,
  buildsLine,
  cardTitle,
  firstListed,
  footLine,
  goneRows,
  headLabel,
  isMissingMovers,
  isOtherList,
  isSettled,
  listKey,
  listedRows,
  listsMayChange,
  missedSlots,
  morningSummary,
  morningsOf,
  moveSub,
  moverNews,
  moverNow,
  newestBuild,
  pillsOf,
  recordOf,
  resultCell,
  fromOpen,
  preOpen,
  sinceLabel,
  slotsOf,
  stockSub,
  topMoves,
  watchNewest,
  type MoverBuild,
  type MoverListKey,
  type MoverPick,
  type MoverRow,
  type MoversNowResult,
} from './movers'

const build = (over: Partial<MoverBuild> = {}): MoverBuild => ({
  day: '2026-12-10',
  slot: '07:00',
  baseDay: '2026-12-09',
  cutoff: '2026-12-10T12:01:00Z',
  universe: 5588,
  answered: 5412,
  matched: 6,
  droppedSplit: 0,
  listed: 6,
  firstTime: 6,
  partial: false,
  source: 'yahoo',
  settledAt: null,
  ...over,
})

const row = (over: Partial<MoverRow> = {}): MoverRow => ({
  day: '2026-12-10',
  symbol: 'ZCN',
  name: 'Zcn Holdings',
  baseClose: 0.3124,
  baseDollar: 62792.4,
  firstSlot: '07:30',
  firstRank: 1,
  firstPrice: 0.7751,
  firstPriceAt: '2026-12-10T12:30:00Z',
  firstMove: 1.4811,
  lastSlot: '08:30',
  lastRank: 1,
  lastPrice: 0.95,
  lastPriceAt: '2026-12-10T13:30:00Z',
  lastMove: 2.041,
  lastActive: 6,
  slots: ['07:30', '08:30'],
  rOpen: null,
  rHigh: null,
  rLow: null,
  rClose: null,
  highChange: null,
  closeChange: null,
  up30: null,
  up50: null,
  listedHigh: null,
  listedHighChange: null,
  listedHighAt: null,
  preHigh: null,
  preHighChange: null,
  preHighAt: null,
  pill: null,
  status: 'open',
  newsTitle: null,
  newsUrl: null,
  newsAt: null,
  newsCheckedAt: null,
  ...over,
})

const M = morningsOf(
  [
    build({ slot: '08:30', cutoff: '2026-12-10T13:31:00Z', listed: 12, firstTime: 5, droppedSplit: 1 }),
    build(),
    build({ slot: '07:30', cutoff: '2026-12-10T12:31:00Z', listed: 8, firstTime: 2 }),
  ],
  [
    row({ symbol: 'ZNW', firstSlot: '08:30', firstRank: 2, lastRank: 2, slots: ['08:30'] }),
    row({ symbol: 'ZUP', firstSlot: '07:00', lastSlot: '07:30', lastRank: 2, slots: ['07:00', '07:30'] }),
    row(),
  ],
)[0]
const AT_840 = '2026-12-10T13:40:00Z' // 8:40 AM in New York
const AT_924 = '2026-12-10T14:24:00Z'
const AT_925 = '2026-12-10T14:25:00Z'

describe('a morning', () => {
  it('groups a morning: builds in slot order, the newest list, and the stocks no longer on it', () => {
    expect(M.builds.map((b) => b.slot)).toEqual(['07:00', '07:30', '08:30'])
    expect(newestBuild(M).slot).toBe('08:30')
    expect(listedRows(M).map((r) => r.symbol)).toEqual(['ZCN', 'ZNW'])
    expect(goneRows(M).map((r) => r.symbol)).toEqual(['ZUP'])
    const two = morningsOf([build({ day: '2026-12-09' }), build()], [row()])
    expect(two.map((m) => [m.day, m.rows.length])).toEqual([
      ['2026-12-10', 1],
      ['2026-12-09', 0],
    ])
  })

  it('orders both tables by when each stock was first listed, a new one at the bottom (owner 2026-12-27)', () => {
    const m = morningsOf(
      [build({ slot: '08:30' }), build(), build({ slot: '07:30' })],
      [
        // on the 8:30 list the newest stock has the biggest move, and the two 7:00 stocks have swapped places
        row({ symbol: 'ZNEW', firstSlot: '08:30', firstRank: 1, lastRank: 1 }),
        row({ symbol: 'ZMID', firstSlot: '07:30', firstRank: 3, lastRank: 2 }),
        row({ symbol: 'ZB', firstSlot: '07:00', firstRank: 2, lastRank: 3 }),
        row({ symbol: 'ZA', firstSlot: '07:00', firstRank: 1, lastRank: 4 }),
        // no longer listed: ZG1 dropped last, ZG2 was listed first
        row({ symbol: 'ZG1', firstSlot: '07:30', firstRank: 1, lastSlot: '07:30', lastRank: 1 }),
        row({ symbol: 'ZG2', firstSlot: '07:00', firstRank: 3, lastSlot: '07:00', lastRank: 3 }),
      ],
    )[0]
    // stocks first listed on the same list keep the order of their moves on it, biggest first
    expect(listedRows(m).map((r) => r.symbol)).toEqual(['ZA', 'ZB', 'ZMID', 'ZNEW'])
    expect(goneRows(m).map((r) => r.symbol)).toEqual(['ZG2', 'ZG1'])
    expect(PAGE_LINE).toContain('In the order the stocks were first listed: each new one is added at the bottom.')
  })

  it('says which lists ran', () => {
    expect(cardTitle(M)).toBe('Thursday, Dec 10 · 8:30 AM list')
    expect(headLabel(M, AT_840)).toBe('12 listed · as of 8:31 AM · 3 of 5 lists so far')
    // the 9:00 slot ends at 9:15, and its list may still be stored for ten minutes after: "so far" until 9:25
    expect(headLabel(M, AT_924)).toBe('12 listed · as of 8:31 AM · 3 of 5 lists so far')
    expect(headLabel(M, AT_925)).toBe('12 listed · as of 8:31 AM · 3 of 5 lists')
    expect(buildsLine(M, AT_840)).toBe('7:00 · 6, 7:30 · 8 (2 new), 8:00 · not built, 8:30 · 12 (5 new)')
    expect(buildsLine(M, AT_924)).toBe('7:00 · 6, 7:30 · 8 (2 new), 8:00 · not built, 8:30 · 12 (5 new)')
    expect(buildsLine(M, AT_925)).toBe('7:00 · 6, 7:30 · 8 (2 new), 8:00 · not built, 8:30 · 12 (5 new), 9:00 · not built')
    expect(missedSlots(M, AT_840)).toEqual(['08:00'])
    // a slot counts as missed ten minutes after its end: a build started late in its slot is stored a little after it
    const early = morningsOf([build(), build({ slot: '07:30', firstTime: 0 })], [])[0]
    expect(missedSlots(early, '2026-12-10T13:30:00Z')).toEqual([]) // 8:30 AM: the 8:00 slot has just ended
    expect(missedSlots(early, '2026-12-10T13:39:00Z')).toEqual([]) // 8:39 AM: its build may still be storing
    expect(missedSlots(early, '2026-12-10T13:40:00Z')).toEqual(['08:00'])
    expect(missedSlots(early, '2026-12-11T05:00:00Z')).toEqual(['08:00', '08:30', '09:00'])
    expect(buildsLine(early, '2026-12-10T13:29:00Z')).toBe('7:00 · 6, 7:30 · 6') // nothing new at 7:30
    const late = morningsOf([build({ slot: '07:30' })], [])[0]
    expect(buildsLine(late, '2026-12-10T12:40:00Z')).toBe('7:00 · not built, 7:30 · 6') // the first stored build
  })

  it('has the five-minute lists from 8:35 on the mornings from Mon Dec 14, and only the half hours before', () => {
    expect(slotsOf('2026-12-11')).toEqual(['07:00', '07:30', '08:00', '08:30', '09:00'])
    expect(slotsOf(FIVE_MINUTE_FROM)).toEqual(['07:00', '07:30', '08:00', '08:30', '08:35', '08:40', '08:45', '08:50', '08:55', '09:00'])
    expect(slotsOf('2026-12-18')).toEqual(slotsOf(FIVE_MINUTE_FROM))
    const day = '2026-12-14' // Monday: 8:30 AM is 13:30 UTC
    const fives = morningsOf(
      [
        build({ day, baseDay: '2026-12-11', slot: '08:30', cutoff: '2026-12-14T13:31:00Z' }),
        build({ day, baseDay: '2026-12-11', slot: '08:35', cutoff: '2026-12-14T13:36:00Z', firstTime: 1 }),
      ],
      [],
    )[0]
    expect(headLabel(fives, '2026-12-14T13:40:00Z')).toBe('6 listed · as of 8:36 AM · 2 of 10 lists so far')
    // the 8:40 list (open until 8:45) is missed ten minutes after its end, from 8:55
    expect(missedSlots(fives, '2026-12-14T13:54:00Z')).toEqual(['07:00', '07:30', '08:00'])
    expect(missedSlots(fives, '2026-12-14T13:55:00Z')).toEqual(['07:00', '07:30', '08:00', '08:40'])
    expect(buildsLine(fives, '2026-12-14T13:55:00Z')).toBe(
      '7:00 · not built, 7:30 · not built, 8:00 · not built, 8:30 · 6, 8:35 · 6 (1 new), 8:40 · not built',
    )
    expect(footLine(fives, '2026-12-14T14:25:00Z')).toBe(
      'Yahoo answered for 5,412 of 5,588 stocks · the 7:00, 7:30, 8:00, 8:40, 8:45, 8:50, 8:55 and 9:00 lists were not built.',
    )
  })

  it('has a list every five minutes from 7:00 on the mornings from Mon Dec 21', () => {
    expect(slotsOf(EVERY_FIVE_FROM)).toEqual(SLOTS)
    expect(SLOTS).toHaveLength(25)
    expect(SLOTS.slice(0, 4)).toEqual(['07:00', '07:05', '07:10', '07:15'])
    expect(SLOTS.slice(-3)).toEqual(['08:50', '08:55', '09:00'])
    const day = '2026-12-21' // Monday: 7:00 AM is 12:00 UTC
    const m = morningsOf(
      [
        build({ day, baseDay: '2026-12-18', slot: '07:00', cutoff: '2026-12-21T12:01:00Z' }),
        build({ day, baseDay: '2026-12-18', slot: '07:35', cutoff: '2026-12-21T12:36:00Z', listed: 7, firstTime: 1 }),
      ],
      [],
    )[0]
    expect(headLabel(m, '2026-12-21T12:40:00Z')).toBe('7 listed · as of 7:36 AM · 2 of 25 lists so far')
    // the lists between are missed, as is the 7:40 list (open until 7:45) ten minutes after its end, from 7:55
    expect(missedSlots(m, '2026-12-21T12:54:00Z')).toEqual(['07:05', '07:10', '07:15', '07:20', '07:25', '07:30'])
    expect(missedSlots(m, '2026-12-21T12:55:00Z')).toEqual(['07:05', '07:10', '07:15', '07:20', '07:25', '07:30', '07:40'])
    expect(buildsLine(m, '2026-12-21T12:41:00Z')).toBe(
      '7:00 · 6, 7:05 · not built, 7:10 · not built, 7:15 · not built, 7:20 · not built, 7:25 · not built, 7:30 · not built, 7:35 · 7 (1 new)',
    )
  })

  it('writes the foot line', () => {
    expect(footLine(M, AT_840)).toBe('Yahoo answered for 5,412 of 5,588 stocks · 1 dropped for a split · the 8:00 list was not built.')
    expect(footLine(M, AT_924)).toBe('Yahoo answered for 5,412 of 5,588 stocks · 1 dropped for a split · the 8:00 list was not built.')
    expect(footLine(M, AT_925)).toBe(
      'Yahoo answered for 5,412 of 5,588 stocks · 1 dropped for a split · the 8:00 and 9:00 lists were not built.',
    )
    const full = morningsOf(
      slotsOf('2026-12-10').map((slot) => build({ slot })),
      [],
    )[0]
    expect(footLine(full, AT_925)).toBe('Yahoo answered for 5,412 of 5,588 stocks.')
  })

  it('writes a stock’s cells', () => {
    expect(stockSub(row())).toBe('Close US$0.3124 · US$63K traded yesterday · 6 of the last 6 bars traded')
    expect(stockSub(row({ baseDollar: null, lastActive: 5 }))).toBe('Close US$0.3124 · 5 of the last 6 bars traded')
    expect(firstListed(row())).toEqual({ list: '7:30 AM list', sub: 'US$0.7751 · +148.1%' })
    expect(moveSub(row(), true)).toBe('US$0.9500 · 8:30 AM')
    expect(moveSub(row({ lastSlot: '07:30' }), false)).toBe('US$0.9500 · last on the 7:30 list')
  })

  it('writes the news line: the headline and when, none since the close, or nothing when never checked', () => {
    expect(moverNews(row())).toBeNull()
    const checked = { newsCheckedAt: '2026-12-10T13:36:00Z' }
    expect(moverNews(row(checked))).toEqual({ kind: 'none' })
    const news = { ...checked, newsTitle: 'Zcn wins a contract', newsUrl: 'https://finance.yahoo.com/news/z.html' }
    expect(moverNews(row({ ...news, newsAt: '2026-12-10T13:30:00Z' }))).toEqual({
      kind: 'headline',
      when: '8:30 AM',
      title: 'Zcn wins a contract',
      url: 'https://finance.yahoo.com/news/z.html',
    })
    // published the evening before: the weekday says so
    expect(moverNews(row({ ...news, newsAt: '2026-12-09T22:10:00Z' }))).toMatchObject({ when: 'Wed 5:10 PM' })
    // only a web address is linked
    expect(moverNews(row({ ...news, newsAt: '2026-12-10T13:30:00Z', newsUrl: 'javascript:alert(1)' }))).toMatchObject({ url: null })
  })

  it('writes each result', () => {
    expect(resultCell(row())).toEqual({ kind: 'text', text: 'Not settled yet' })
    expect(resultCell(row({ status: 'void' }))).toEqual({ kind: 'text', text: 'Void: split' })
    expect(resultCell(row({ status: 'no_price' }))).toEqual({ kind: 'text', text: 'No price' })
    // the high from the listing, at the minute it traded: its one-minute bar ended 8:06 AM New York time
    const settled = {
      status: 'settled' as const, highChange: 0.25, closeChange: -0.355, up30: true, up50: true,
      listedHigh: 1.62, listedHighChange: 0.62, listedHighAt: '2026-12-08T13:06:00Z',
    }
    expect(resultCell(row(settled))).toEqual({
      kind: 'settled', high: 'high +62.0% at 8:05 AM', highChange: 0.62, close: 'close −35.5%', closeChange: -0.355, pre: null, open: null,
    })
    // nothing traded after the listing: the high stays the listed price, with no time
    expect(resultCell(row({ ...settled, listedHigh: 1, listedHighChange: 0, listedHighAt: null }))).toMatchObject({ high: 'high 0.0%', highChange: 0 })
    // settled without one-minute bars: the regular-session high, with no time
    expect(resultCell(row({ ...settled, listedHigh: null, listedHighChange: null, listedHighAt: null }))).toMatchObject({
      high: 'high +25.0%', highChange: 0.25,
    })
    expect(resultCell(row({ status: 'settled', closeChange: 0.1 }))).toMatchObject({ high: null, highChange: null, close: 'close +10.0%' })
    expect(resultCell(row({ status: 'settled' }))).toEqual({ kind: 'text', text: 'No price' })
  })

  it('adds the result from the open (owner 2026-12-14)', () => {
    // GNLN on Fri 2026-12-11: first listed at US$1.15 (9:00), opened US$1.33, high US$1.74, closed US$1.15
    const gnln = { status: 'settled' as const, firstPrice: 1.15, rOpen: 1.33, rHigh: 1.74, rLow: 1.02, rClose: 1.15 }
    const up = row({ ...gnln, highChange: 0.513, closeChange: 0, up30: true, up50: true })
    expect(fromOpen(up)).toBe('from the open: high +30.8%, close −13.5%')
    expect(resultCell(up)).toMatchObject({ kind: 'settled', high: 'high +51.3%', open: 'from the open: high +30.8%, close −13.5%' })
    const down = row({ ...gnln, rOpen: 1.2, rHigh: 1.31, rClose: 1.08, highChange: 0.139, closeChange: -0.061, up30: false, up50: false })
    expect(resultCell(down)).toMatchObject({ kind: 'settled', open: 'from the open: high +9.2%, close −10.0%' })
    // without a full open, high and close (or with a zero open) there is no line
    expect(fromOpen(row({ ...gnln, rOpen: null }))).toBeNull()
    expect(fromOpen(row({ ...gnln, rHigh: null }))).toBeNull()
    expect(fromOpen(row({ ...gnln, rClose: null }))).toBeNull()
    expect(fromOpen(row({ ...gnln, rOpen: 0 }))).toBeNull()
    // never for a stock not settled, void or without a price
    expect(fromOpen(row({ ...gnln, status: 'open' }))).toBeNull()
    expect(fromOpen(row({ ...gnln, status: 'void' }))).toBeNull()
    expect(resultCell(row({ ...gnln, status: 'void' }))).toEqual({ kind: 'text', text: 'Void: split' })
  })

  it('adds the high from the listing to the open (owner 2026-12-28)', () => {
    const settled = {
      status: 'settled' as const, highChange: 0.25, closeChange: -0.355, up30: true, up50: true,
      listedHigh: 1.62, listedHighChange: 0.62, listedHighAt: '2026-12-08T15:06:00Z',
    }
    // the highest trade before the 9:30 AM open, at the minute it traded: its one-minute bar ended 8:43 AM New York time
    const before = row({ ...settled, preHigh: 0.9146, preHighChange: 0.18, preHighAt: '2026-12-08T13:43:00Z' })
    expect(preOpen(before)).toBe('listing to the open: high +18.0% at 8:42 AM')
    expect(resultCell(before)).toMatchObject({
      kind: 'settled', high: 'high +62.0% at 10:05 AM', pre: 'listing to the open: high +18.0% at 8:42 AM',
    })
    // a high under the first-listed price is shown as it traded
    expect(preOpen(row({ ...settled, preHigh: 0.7, preHighChange: -0.097, preHighAt: '2026-12-08T13:43:00Z' }))).toBe(
      'listing to the open: high −9.7% at 8:42 AM',
    )
    // nothing traded between the listing and the open
    expect(preOpen(row({ ...settled, preHigh: 0.7751, preHighChange: 0, preHighAt: null }))).toBe('listing to the open: no trade')
    // settled without one-minute bars: no line
    expect(preOpen(row(settled))).toBeNull()
    expect(resultCell(row(settled))).toMatchObject({ pre: null })
    // never for a stock not settled, or void
    const stored = { preHigh: 0.9146, preHighChange: 0.18, preHighAt: '2026-12-08T13:43:00Z' }
    expect(preOpen(row(stored))).toBeNull()
    expect(preOpen(row({ ...stored, status: 'void' }))).toBeNull()
  })

  it('prices a stock now from its first-listed price, and not from a quote older than its listing', () => {
    const quote = (at: string, price = 0.95) => ({ price, dayHigh: null, open: null, at })
    expect(moverNow(row(), undefined, false)).toEqual({ kind: 'blank' })
    expect(moverNow(row(), undefined, true)).toEqual({ kind: 'none' })
    expect(moverNow(row(), quote('2026-12-09T20:55:00Z'), true)).toEqual({ kind: 'stale' }) // yesterday's close
    expect(moverNow(row(), quote('2026-12-10T13:25:00Z'), true)).toMatchObject({ kind: 'price', price: 0.95 }) // the listing's own bar
    const now = moverNow(row(), quote('2026-12-10T14:40:00Z', 1.2), true)
    expect(now).toMatchObject({ kind: 'price', price: 1.2 })
    expect(now.kind === 'price' && now.since).toBeCloseTo(1.2 / 0.7751 - 1)
  })
})

/** Mon Dec 7 and Tue Dec 8 are settled, Wed Dec 9 is not. Tuesday's 7:00 list had no stock. */
const done = { settledAt: '2026-12-08T21:40:00Z' }
const s = (symbol: string, over: Partial<MoverRow>) => row({ symbol, status: 'settled', up30: false, up50: false, ...over })
const RECORD = morningsOf(
  [
    build({ day: '2026-12-07', settledAt: done.settledAt }),
    build({ day: '2026-12-07', slot: '07:30', settledAt: done.settledAt }),
    build({ day: '2026-12-08', listed: 0, firstTime: 0, settledAt: done.settledAt }),
    build({ day: '2026-12-08', slot: '08:00', settledAt: done.settledAt }),
    build({ day: '2026-12-09' }),
  ],
  [
    s('ZA', { day: '2026-12-07', firstSlot: '07:00', baseDollar: 60_000, up30: true, up50: true, closeChange: 0.2 }),
    s('ZB', { day: '2026-12-07', firstSlot: '07:00', firstRank: 2, baseDollar: 900_000, closeChange: -0.1 }),
    s('ZC', { day: '2026-12-07', firstSlot: '07:30', baseDollar: null, up30: true, closeChange: 0.05 }),
    row({ symbol: 'ZV', day: '2026-12-07', firstSlot: '07:30', firstRank: 2, baseDollar: 50_000, status: 'void' }),
    s('ZD', { day: '2026-12-08', firstSlot: '08:00', baseDollar: 100_000, closeChange: -0.3 }),
    s('ZE', { day: '2026-12-08', firstSlot: '08:00', firstRank: 2, baseDollar: 2_000_000, closeChange: -0.02 }),
    row({ symbol: 'ZF', day: '2026-12-09', firstSlot: '07:00' }),
  ],
)

describe('the record and earlier mornings', () => {
  it('counts the record from settled stocks of settled mornings', () => {
    expect(recordOf(RECORD, 'all')).toMatchObject({ mornings: 2, stocks: 5, up30: 2, up50: 1, closedUp: 2 })
    expect(recordOf(RECORD, 'all').medianClose).toBeCloseTo(-0.02)
    expect(recordOf(RECORD, 'thin')).toMatchObject({ mornings: 2, stocks: 2, up30: 1, up50: 1, closedUp: 1 }) // ZA, ZD
    expect(recordOf(RECORD, 'thin').medianClose).toBeCloseTo(-0.05)
    expect(recordOf(RECORD, 'liquid')).toMatchObject({ mornings: 2, stocks: 2, up30: 0, up50: 0, closedUp: 0 }) // ZB, ZE
    expect(recordOf(RECORD, 'liquid').medianClose).toBeCloseTo(-0.06)
    // the top stock is rank 1 on each morning's first list that has a stock: ZA at 7:00, ZD at 8:00
    expect(recordOf(RECORD, 'top')).toMatchObject({ mornings: 2, stocks: 2, up30: 1, up50: 1, closedUp: 1 })
    expect(sinceLabel(RECORD)).toBe('since Dec 7')
    expect(recordOf([], 'all')).toEqual({ mornings: 0, stocks: 0, up30: 0, up50: 0, medianClose: null, closedUp: 0 })
    expect(sinceLabel([])).toBeNull()
  })

  it('leaves a replayed morning out of the record: its lists were never shown live', () => {
    const replayed = morningsOf(
      [
        build({ day: '2026-12-07', settledAt: done.settledAt }),
        build({ day: '2026-12-08', source: 'replay', settledAt: done.settledAt }),
        build({ day: '2026-12-08', slot: '07:05', source: 'replay', settledAt: done.settledAt }),
      ],
      [
        s('ZA', { day: '2026-12-07', firstSlot: '07:00', up30: true, closeChange: 0.2 }),
        s('ZR', { day: '2026-12-08', firstSlot: '07:00', up30: true, up50: true, closeChange: 0.9 }),
      ],
    )
    expect(recordOf(replayed, 'all')).toMatchObject({ mornings: 1, stocks: 1, up30: 1, up50: 0 })
    expect(recordOf(replayed, 'top')).toMatchObject({ mornings: 1, stocks: 1 })
    expect(morningSummary(replayed[0])).toMatchObject({ stocks: 1, settled: true, up30: 1, up50: 1 }) // still shown
  })

  it('says where a list came from when it was not Yahoo live', () => {
    const live = morningsOf([build(), build({ slot: '07:05' })], [])[0]
    expect(sourceLine(live)).toBeNull()
    const late = morningsOf([build(), build({ slot: '07:05', source: 'alpaca' })], [])[0]
    expect(sourceLine(late)).toBe(ALPACA_LINE)
    // the newest list decides: an earlier Alpaca list under a Yahoo one says nothing
    expect(sourceLine(morningsOf([build({ source: 'alpaca' }), build({ slot: '07:05' })], [])[0])).toBeNull()
    const replayed = morningsOf([build({ source: 'replay' }), build({ slot: '07:05', source: 'replay' })], [])[0]
    expect(sourceLine(replayed)).toBe(REPLAY_LINE)
    expect(ALPACA_LINE).toContain('15 minutes')
    expect(REPLAY_LINE).toContain('not shown live')
  })

  it('sums up an earlier morning, and one with no stock', () => {
    expect(RECORD.map((m) => [m.day, isSettled(m)])).toEqual([
      ['2026-12-09', false],
      ['2026-12-08', true],
      ['2026-12-07', true],
    ])
    expect(morningSummary(RECORD[2])).toEqual({ stocks: 4, settled: true, up30: 2, up50: 1, medianClose: 0.05 })
    expect(morningSummary(RECORD[0])).toMatchObject({ stocks: 1, settled: false })
    const none = morningsOf([build({ listed: 0, firstTime: 0, settledAt: done.settledAt })], [])
    expect(morningSummary(none[0])).toEqual({ stocks: 0, settled: true, up30: 0, up50: 0, medianClose: null })
    expect(recordOf(none, 'all')).toMatchObject({ mornings: 1, stocks: 0 })
    expect(listedRows(none[0])).toEqual([])
  })

  it('knows a missing table from any other error, and has ten notes', () => {
    expect(isMissingMovers({ code: 'PGRST205', message: "Could not find the table 'public.premarket_mover_builds' in the schema cache" })).toBe(
      true,
    )
    expect(isMissingMovers({ code: '42P01', message: 'relation "premarket_movers" does not exist' })).toBe(true)
    expect(isMissingMovers({ code: '42501', message: 'permission denied for table premarket_mover_builds' })).toBe(false)
    expect(isMissingMovers(null)).toBe(false)
    expect(NOTES).toHaveLength(10)
    // one phrase from each note, in its place: a dropped or swapped note fails
    const phrases = [
      'Each list keeps the 30 biggest moves.',
      'The order is a sort, not a rank, score or chance.',
      'Yahoo can be a little late.',
      'Yahoo gives no pre-market volume',
      'There is no dollar floor',
      'The list itself never reads the news.',
      'A stock that split in between is void.',
      "Best and Strong beside a stock are its pills on the morning's +5% Chance list",
      'Top 3 move marks the three biggest moves on the newest list',
      'Display only. A list of moves already happening, not a forecast.',
    ]
    phrases.forEach((phrase, i) => expect(NOTES[i]).toContain(phrase))
    expect(NOTES[6]).toContain('the highest trade from the listing to the 9:30 AM open')
  })
})

describe('topMoves (owner 2026-12-28: the three biggest moves on the newest list)', () => {
  /** A morning with lists at 7:00 and 8:30; a stock is on the newest (8:30) list unless it says otherwise. */
  const morning = (rows: MoverRow[]) => morningsOf([build({ slot: '07:00' }), build({ slot: '08:30' })], rows)[0]
  const five = [
    row({ symbol: 'ZA', firstSlot: '07:00', firstRank: 1, lastMove: 0.2 }),
    row({ symbol: 'ZB', firstSlot: '07:00', firstRank: 2, lastMove: 0.9 }),
    row({ symbol: 'ZC', firstSlot: '07:30', firstRank: 1, lastMove: 0.5 }),
    row({ symbol: 'ZD', firstSlot: '08:30', firstRank: 1, lastMove: 1.4 }),
    row({ symbol: 'ZE', firstSlot: '08:30', firstRank: 2, lastMove: 0.3 }),
  ]
  it('names the three biggest moves on the newest list, wherever they sit on the page', () => {
    expect([...topMoves(morning(five))].sort()).toEqual(['ZB', 'ZC', 'ZD'])
  })
  it('leaves out a stock no longer on the newest list, however big its last move', () => {
    const gone = row({ symbol: 'ZG', firstSlot: '07:00', firstRank: 3, lastSlot: '07:00', slots: ['07:00'], lastMove: 3 })
    expect([...topMoves(morning([...five, gone]))].sort()).toEqual(['ZB', 'ZC', 'ZD'])
  })
  it('breaks a tie by the earlier listing', () => {
    const tied = five.map((r) => (r.symbol === 'ZE' ? { ...r, lastMove: 0.5 } : r))
    expect([...topMoves(morning(tied))].sort()).toEqual(['ZB', 'ZC', 'ZD'])
  })
  it('marks nothing on a list of three stocks or fewer: every stock would carry it', () => {
    expect(topMoves(morning(five.slice(0, 3))).size).toBe(0)
    expect(topMoves(morning([])).size).toBe(0)
    expect(topMoves(morning(five.slice(0, 4))).size).toBe(3)
  })
  it('has its fixed label and tooltip', () => {
    expect(TOP_MOVE_LABEL).toBe('Top 3 move')
    expect(TOP_MOVE_LINE).toBe(
      'Top 3 move: one of the three biggest moves on the newest list. In a replay of the 9:00 AM lists, 42% of them reached +20% above the open in 2025 and 2026, against 24% of the rest of the list (34% against 22% in 2022 to 2024), and they closed lower more often. Past days, not a forecast.',
    )
  })
})

describe('pillsOf (owner 2026-12-28)', () => {
  /** A +5% Chance pick as the pills read it. Default: ZA, #1 on Dec 10, the model's #2, up 90% before the open. */
  const pick = (over: Partial<MoverPick> = {}): MoverPick => ({
    day: '2026-12-10',
    symbol: 'ZA',
    rank: 1,
    modelRank: 2,
    premarketStatus: 'priced',
    premarketMove: 0.9,
    ...over,
  })
  /** A morning ranked by the pre-market move: ZA (Best), ZB (Strong), ZC outside the model's top 10, ZD up 19.98%. */
  const morning = (day = '2026-12-10'): MoverPick[] => [
    pick({ day }),
    pick({ day, symbol: 'ZB', rank: 2, modelRank: 8, premarketMove: 0.3 }),
    pick({ day, symbol: 'ZC', rank: 3, modelRank: 20, premarketMove: 0.25 }),
    pick({ day, symbol: 'ZD', rank: 4, modelRank: 4, premarketMove: 0.1998 }),
  ]

  it("marks a morning's Best pick and its other Strong stocks, by day and symbol", () => {
    expect(pillsOf(morning())).toEqual({ '2026-12-10': { ZA: 'best', ZB: 'strong' } })
  })

  it('keeps each morning apart', () => {
    // Dec 11: the #1 is outside the model's top 5, so it is Strong, not Best
    const next = morning('2026-12-11').map((p) => (p.symbol === 'ZA' ? { ...p, modelRank: 6 } : p))
    expect(pillsOf([...next, ...morning()])).toEqual({
      '2026-12-10': { ZA: 'best', ZB: 'strong' },
      '2026-12-11': { ZA: 'strong', ZB: 'strong' },
    })
  })

  it('has no Best on a morning not ranked by the pre-market move, and no pill without readings', () => {
    // fewer than 80% answered: that list fell back to the model's order
    const fallback = morning().map((p, i) => (i > 0 ? { ...p, premarketStatus: 'failed' as const, premarketMove: null } : p))
    expect(pillsOf(fallback)).toEqual({ '2026-12-10': { ZA: 'strong' } })
    const before = morning().map((p) => ({ ...p, modelRank: null, premarketStatus: null, premarketMove: null }))
    expect(pillsOf(before)).toEqual({})
    expect(pillsOf([])).toEqual({})
  })

  it("says in each pill's tooltip that it is the +5% Chance pill, with that page's history", () => {
    expect(MOVER_BEST_LINE).toContain("Best: the #1 by the pre-market move on the morning's +5% Chance list")
    expect(MOVER_BEST_LINE).toContain(BEST_HISTORY)
    expect(MOVER_BEST_LINE).toContain('Past days, not a forecast.')
    expect(MOVER_STRONG_LINE).toContain("Strong: a stock on the morning's +5% Chance list")
    expect(MOVER_STRONG_LINE).toContain(STRONG_HISTORY)
    // "here" on +5% Chance means that page
    expect(MOVER_BEST_LINE).not.toContain(' here')
    expect(MOVER_STRONG_LINE).not.toContain(' here')
    expect(PILL_LABEL).toEqual({ best: 'Best', strong: 'Strong' })
    expect(PILL_LINE).toEqual({ best: MOVER_BEST_LINE, strong: MOVER_STRONG_LINE })
  })
})

describe('the newest list', () => {
  const shown: MoverListKey = { day: '2026-12-10', slot: '07:00' }
  const answer = (newest: MoverListKey | null): MoversNowResult => ({
    ok: false,
    message: 'No listed stocks to price.',
    quotes: {},
    at: 0,
    updates: null,
    next: null,
    newest,
  })

  it('keys the shown list by its day and newest slot, and tells another newest list from it', () => {
    expect(listKey(M)).toEqual({ day: '2026-12-10', slot: '08:30' })
    expect(isOtherList(shown, { day: '2026-12-10', slot: '07:00' })).toBe(false)
    expect(isOtherList(shown, { day: '2026-12-10', slot: '07:30' })).toBe(true)
    expect(isOtherList(shown, { day: '2026-12-11', slot: '07:00' })).toBe(true)
    expect(isOtherList(shown, null)).toBe(false) // nothing read (no table, no row, an error): keep the page
  })

  it('re-renders the page when the action names a newer list, and always after a Refresh click', async () => {
    let clicked = false
    const reload = vi.fn()
    const takeClick = () => {
      const was = clicked
      clicked = false
      return was
    }
    const ask = async (newest: MoverListKey | null) => {
      const refresh = vi.fn(async () => answer(newest))
      const got = await watchNewest(refresh, shown, reload, takeClick)(['ZCN'], '2026-12-10')
      expect(refresh).toHaveBeenCalledWith(['ZCN'], '2026-12-10')
      expect(got.newest).toEqual(newest) // the answer goes on to the live prices unchanged
    }

    await ask({ day: '2026-12-10', slot: '07:00' })
    await ask(null)
    expect(reload).not.toHaveBeenCalled()
    await ask({ day: '2026-12-10', slot: '07:30' })
    expect(reload).toHaveBeenCalledTimes(1)
    clicked = true
    await ask({ day: '2026-12-10', slot: '07:00' }) // the same list, but a click: the page reloads anyway, once
    expect(reload).toHaveBeenCalledTimes(2)
    await ask({ day: '2026-12-10', slot: '07:00' })
    expect(reload).toHaveBeenCalledTimes(2)

    // a click whose action fails still reloads the page, and the failure goes on to the live prices
    clicked = true
    const failing = watchNewest(async () => Promise.reject(new Error('offline')), shown, reload, takeClick)
    await expect(failing([], '2026-12-10')).rejects.toThrow('offline')
    expect(reload).toHaveBeenCalledTimes(3)
  })

  it('looks for a newer list between 7:00 and 9:30 AM New York time on a weekday, from the shown morning on', () => {
    const day = '2026-12-10'
    expect(listsMayChange(day, '2026-12-10T11:59:00Z')).toBe(false) // 6:59 AM
    expect(listsMayChange(day, '2026-12-10T12:00:00Z')).toBe(true) // 7:00 AM
    expect(listsMayChange(day, '2026-12-10T14:29:00Z')).toBe(true) // 9:29 AM
    expect(listsMayChange(day, '2026-12-10T14:30:00Z')).toBe(false) // 9:30 AM
    expect(listsMayChange(day, '2026-12-11T12:30:00Z')).toBe(true) // Friday 7:30 AM: a tab left open overnight
    expect(listsMayChange(day, '2026-12-12T12:30:00Z')).toBe(false) // Saturday
    expect(listsMayChange(day, '2026-12-09T12:30:00Z')).toBe(false) // a day before the shown morning
    expect(listsMayChange('2026-07-01', '2026-07-01T11:00:00Z')).toBe(true) // 7:00 AM EDT
  })
})
