import { describe, expect, it } from 'vitest'
import {
  NOTES,
  SLOTS,
  buildsLine,
  cardTitle,
  firstListed,
  footLine,
  goneRows,
  headLabel,
  isMissingMovers,
  isSettled,
  listedRows,
  missedSlots,
  morningSummary,
  morningsOf,
  moveSub,
  moverNow,
  newestBuild,
  recordOf,
  resultCell,
  sinceLabel,
  stockSub,
  type MoverBuild,
  type MoverRow,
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
  status: 'open',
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

  it('writes the foot line', () => {
    expect(footLine(M, AT_840)).toBe('Yahoo answered for 5,412 of 5,588 stocks · 1 dropped for a split · the 8:00 list was not built.')
    expect(footLine(M, AT_924)).toBe('Yahoo answered for 5,412 of 5,588 stocks · 1 dropped for a split · the 8:00 list was not built.')
    expect(footLine(M, AT_925)).toBe(
      'Yahoo answered for 5,412 of 5,588 stocks · 1 dropped for a split · the 8:00 and 9:00 lists were not built.',
    )
    const full = morningsOf(
      SLOTS.map((slot) => build({ slot })),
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

  it('writes each result', () => {
    expect(resultCell(row())).toEqual({ kind: 'text', text: 'Not settled yet' })
    expect(resultCell(row({ status: 'void' }))).toEqual({ kind: 'text', text: 'Void: split' })
    expect(resultCell(row({ status: 'no_price' }))).toEqual({ kind: 'text', text: 'No price' })
    const settled = { status: 'settled' as const, highChange: 0.5, closeChange: 0.0417, up30: true, up50: true }
    expect(resultCell(row(settled))).toEqual({ kind: 'up', word: 'Up 50%', close: 'close +4.2%', closeChange: 0.0417 })
    expect(resultCell(row({ ...settled, highChange: 0.31, up50: false }))).toMatchObject({ kind: 'up', word: 'Up 30%' })
    expect(resultCell(row({ ...settled, highChange: 0.25, closeChange: -0.125, up30: false, up50: false }))).toEqual({
      kind: 'close',
      close: 'close −12.5%',
      closeChange: -0.125,
      high: 'high +25.0%',
    })
    expect(resultCell(row({ status: 'settled' }))).toEqual({ kind: 'text', text: 'No price' })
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

  it('knows a missing table from any other error, and has six notes', () => {
    expect(isMissingMovers({ code: 'PGRST205', message: "Could not find the table 'public.premarket_mover_builds' in the schema cache" })).toBe(
      true,
    )
    expect(isMissingMovers({ code: '42P01', message: 'relation "premarket_movers" does not exist' })).toBe(true)
    expect(isMissingMovers({ code: '42501', message: 'permission denied for table premarket_mover_builds' })).toBe(false)
    expect(isMissingMovers(null)).toBe(false)
    expect(NOTES).toHaveLength(6)
    // one phrase from each note, in its place: a dropped or swapped note fails
    const phrases = [
      'Each list keeps the 30 biggest moves.',
      'Yahoo can be a little late.',
      'Yahoo gives no pre-market volume',
      'There is no dollar floor',
      'A stock that split in between is void.',
      'Display only. A list of moves already happening, not a forecast.',
    ]
    phrases.forEach((phrase, i) => expect(NOTES[i]).toContain(phrase))
  })
})
