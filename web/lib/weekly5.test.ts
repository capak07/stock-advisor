import { describe, expect, it } from 'vitest'
import {
  TOP5_EMPTY,
  TOP5_LINE,
  TOP5_NO_RUN,
  TOP5_TITLE,
  TOP5_UNAVAILABLE,
  TOP5_WAITING,
  modelLine,
  noListLine,
  planOf,
  recordOf,
  sinceOpen,
  statusLine,
  testLine,
  weekStart,
  weekView,
  type Weekly5Model,
  type Weekly5Pick,
  type Weekly5Status,
  type Weekly5Test,
} from './weekly5'
import type { NowQuote } from './spikes-now'

let nextId = 1
/** A pick listed for the week of Dec 7, 2026 at a $50 close: not yet bought. */
const pick = (over: Partial<Weekly5Pick> = {}): Weekly5Pick => ({
  id: nextId++,
  weekOf: '2026-12-07',
  rank: 1,
  symbol: 'AAA',
  name: 'Aaa Corp',
  pUp: 0.31,
  pDrop: 0.12,
  prevClose: 50,
  spreadPct: 0.2,
  entry: null,
  target: null,
  stop: null,
  lastDay: null,
  lastClose: null,
  exitDay: null,
  exitPrice: null,
  status: 'open',
  skipReason: null,
  resultPct: null,
  ...over,
})

/** Bought at 51.00 on Monday Dec 7: the stored plan is 56.10 and 48.45. */
const bought = (over: Partial<Weekly5Pick> = {}): Weekly5Pick =>
  pick({ entry: 51, target: 56.1, stop: 48.45, lastDay: '2026-12-07', lastClose: 52.53, ...over })

const settled = (status: Weekly5Status, resultPct: number | null, spreadPct = 0.2): Weekly5Pick =>
  bought({ status, resultPct, spreadPct, exitDay: '2026-12-09', lastDay: '2026-12-09' })

const rec = (over: Partial<Weekly5Test> = {}): Weekly5Test => ({
  picks: 1000,
  reached: 0.25,
  stopped: 0.4,
  avgGrossPct: 0,
  avgNetPct: -0.5,
  missNetPct: -4,
  worstNetPct: -30,
  ...over,
})

const model = (over: Partial<Weekly5Model> = {}): Weekly5Model => ({
  trainedAt: '2026-11-28T10:00:00Z',
  dataTo: '2026-11-27',
  from: '2021-01-08',
  to: '2026-10-23',
  all: rec({ reached: 0.25, missNetPct: -4.0 }),
  older: rec({ avgNetPct: -0.69 }),
  newer: rec({ avgNetPct: -0.004 }),
  ...over,
})

describe('copy', () => {
  it('is the exact page text', () => {
    expect(TOP5_TITLE).toBe("This week's top 5")
    expect(TOP5_LINE).toBe(
      "Established US stocks ($10 and up, $10M+ traded a day), ranked by the model's chance of rising 10% within the week minus its risk of a 7% drop. The plan: buy at Monday's open, sell at +10%, stop at −5%, or sell at Friday's close. A paper list: nothing is ordered.",
    )
    expect(TOP5_EMPTY).toBe('The first list appears the Monday after the next training run.')
    expect(TOP5_WAITING).toBe("This week's list appears before Monday's open.")
    expect(TOP5_UNAVAILABLE).toBe("This week's top 5 could not be loaded.")
  })
})

describe('weekStart', () => {
  it("gives the Monday of the day's ISO week", () => {
    expect(weekStart('2026-12-09')).toBe('2026-12-07') // a Wednesday
    expect(weekStart('2026-12-07')).toBe('2026-12-07') // the Monday itself
    expect(weekStart('2026-12-06')).toBe('2026-11-30') // a Sunday ends the week before
    expect(weekStart('2027-01-01')).toBe('2026-12-28') // across a year
  })
})

describe('weekView', () => {
  const list = (weekOf: string) => ({ weekOf, picks: [pick({ weekOf })] })

  it("shows this week's list as current and last week's as earlier", () => {
    const view = weekView([list('2026-12-07'), list('2026-11-30')], '2026-12-07')
    expect(view.current?.weekOf).toBe('2026-12-07')
    expect(view.earlier?.weekOf).toBe('2026-11-30')
  })
  it("shows last week's list as earlier on a Monday before this week's is stored", () => {
    const last = list('2026-11-30')
    expect(weekView([last], '2026-12-07')).toEqual({ current: null, earlier: last })
    expect(weekView([list('2026-11-30')], '2026-12-06').current?.weekOf).toBe('2026-11-30') // Sunday: still its week
  })
  it("takes a holiday Monday's Tuesday list as the week's", () => {
    expect(weekView([list('2026-01-20')], '2026-01-22').current?.weekOf).toBe('2026-01-20')
  })
  it('gives neither before the first list, and orders the lists newest first', () => {
    expect(weekView([], '2026-12-07')).toEqual({ current: null, earlier: null })
    const view = weekView([list('2026-11-30'), list('2026-12-07')], '2026-12-08')
    expect(view.current?.weekOf).toBe('2026-12-07')
    expect(view.earlier?.weekOf).toBe('2026-11-30')
  })
})

describe('noListLine', () => {
  const WED = '2026-12-09'
  it("names the failed check's error", () => {
    expect(noListLine({ day: '2026-12-07', error: 'RuntimeError: boom', skipped: null }, WED)).toBe(
      'No list this week: the check failed (RuntimeError: boom)',
    )
  })
  it("names a crashed morning run's error the same way (the loader reads it as the check's error)", () => {
    expect(noListLine({ day: '2026-12-07', error: 'OperationalError: connection lost', skipped: null }, '2026-12-07')).toBe(
      'No list this week: the check failed (OperationalError: connection lost)',
    )
  })
  it('gives the reason it was skipped', () => {
    expect(noListLine({ day: '2026-12-07', error: null, skipped: 'no model yet' }, WED)).toBe('No list this week: no model yet')
    expect(
      noListLine({ day: '2026-12-07', error: null, skipped: 'only 3 of 7 stocks priced for 2026-12-04' }, WED),
    ).toBe('No list this week: only 3 of 7 stocks priced for 2026-12-04')
    expect(noListLine({ day: '2026-12-07', error: null, skipped: 'no stock qualified' }, WED)).toBe(
      'No list this week: no stock qualified',
    )
  })
  it('waits for the run on Monday and Tuesday (a holiday Monday lists on Tuesday) when nothing went wrong yet', () => {
    expect(noListLine(null, '2026-12-07')).toBe(TOP5_WAITING) // Monday
    expect(noListLine(null, '2026-12-08')).toBe(TOP5_WAITING) // Tuesday
  })
  it('from Wednesday on says no morning run stored a list', () => {
    expect(TOP5_NO_RUN).toBe('No list this week: no morning run stored one.')
    expect(noListLine(null, '2026-12-09')).toBe(TOP5_NO_RUN) // Wednesday
    expect(noListLine(null, '2026-12-11')).toBe(TOP5_NO_RUN) // Friday
    expect(noListLine(null, '2026-12-13')).toBe(TOP5_NO_RUN) // Sunday ends the week
  })
})

describe('planOf', () => {
  it("is indicative from the last close before the entry (the list's own morning)", () => {
    expect(planOf(pick({ prevClose: 50 }))).toEqual({ exact: false, target: 55, stop: 47.5 })
  })
  it('rounds to cents as the pipeline does: the stop down, the target half up', () => {
    expect(planOf(pick({ prevClose: 10.1 }))).toEqual({ exact: false, target: 11.11, stop: 9.59 })
    expect(planOf(pick({ prevClose: 33.33 }))).toEqual({ exact: false, target: 36.66, stop: 31.66 })
  })
  it('is the stored plan once bought', () => {
    expect(planOf(bought())).toEqual({ exact: true, target: 56.1, stop: 48.45 })
  })
})

describe('statusLine', () => {
  it('reads each status', () => {
    expect(statusLine(pick())).toBe('Waiting for the open')
    expect(statusLine(bought())).toBe('Open · last close $52.53 on Mon, Dec 7 (+3.0% on the entry)')
    expect(statusLine(bought({ lastDay: '2026-12-10', lastClose: 53.6 }))).toBe(
      'Open · last close $53.60 on Thu, Dec 10 (+5.1% on the entry)',
    )
    expect(statusLine(bought({ lastClose: 49.98 }))).toBe('Open · last close $49.98 on Mon, Dec 7 (−2.0% on the entry)')
    expect(statusLine(settled('target', 10))).toBe('Reached +10% on Wed, Dec 9')
    expect(statusLine(settled('stop', -5))).toBe('Stopped on Wed, Dec 9')
    expect(statusLine(settled('closed', 1))).toBe('Closed at the end, Wed, Dec 9')
    expect(statusLine(pick({ status: 'no_price', skipReason: 'split in the week' }))).toBe(
      'No price: split in the week',
    )
  })
})

/** A live quote priced at `at` (ISO). */
const quote = (price: number, at: string): NowQuote => ({ price, dayHigh: null, open: null, at })

describe('sinceOpen', () => {
  it('is null before the entry is read', () => {
    expect(sinceOpen(pick())).toBeNull()
    expect(sinceOpen(pick(), quote(52, '2026-12-08T15:00:00Z'))).toBeNull()
  })
  it('measures the last close the pipeline read on the entry without a live price', () => {
    const since = sinceOpen(bought())
    expect(since).toMatchObject({ price: 52.53, day: '2026-12-07', live: false })
    expect(since!.pct).toBeCloseTo(3, 9)
  })
  it('measures a live price from the last close’s day or later on the entry', () => {
    // 10:00 AM New York on Tue, Dec 8
    const since = sinceOpen(bought(), quote(48.45, '2026-12-08T15:00:00Z'))
    expect(since).toMatchObject({ price: 48.45, day: '2026-12-08', live: true })
    expect(since!.pct).toBeCloseTo(-5, 9)
    expect(sinceOpen(bought(), quote(53, '2026-12-07T21:00:00Z'))).toMatchObject({ price: 53, day: '2026-12-07', live: true })
  })
  it('ignores a live price older than the last close', () => {
    // Friday's close, the week before
    expect(sinceOpen(bought(), quote(40, '2026-12-04T21:00:00Z'))).toMatchObject({ price: 52.53, live: false })
    expect(sinceOpen(bought({ lastDay: '2026-12-09' }), quote(40, '2026-12-08T21:00:00Z'))).toMatchObject({ price: 52.53, live: false })
  })
  it('is the stock’s move for a finished pick too, not the plan’s result', () => {
    const since = sinceOpen(settled('target', 10), quote(57.12, '2026-12-10T15:00:00Z'))
    expect(since).toMatchObject({ price: 57.12, day: '2026-12-10', live: true })
    expect(since!.pct).toBeCloseTo(12, 9)
  })
  it('is null with an entry but no price at all', () => {
    expect(sinceOpen(bought({ lastClose: null, lastDay: null }))).toBeNull()
  })
})

describe('recordOf', () => {
  it('counts the settled picks and averages their results after the spread', () => {
    const picks = [
      settled('target', 10),
      settled('stop', -5),
      settled('closed', 1),
      pick({ status: 'no_price', skipReason: 'no price on the first day' }),
      bought(),
    ]
    const r = recordOf(picks)
    expect({ picks: r.picks, reached: r.reached, stopped: r.stopped, closed: r.closed }).toEqual({
      picks: 3,
      reached: 1,
      stopped: 1,
      closed: 1,
    })
    expect(r.avgGrossPct).toBeCloseTo(2, 10)
    expect(r.avgNetPct).toBeCloseTo(1.8, 10)
    expect(r.missNetPct).toBeCloseTo(-2.2, 10)
  })
  it('gives no averages before a settled pick, and no miss average without a miss', () => {
    expect(recordOf([bought()])).toEqual({
      picks: 0,
      reached: 0,
      stopped: 0,
      closed: 0,
      avgGrossPct: null,
      avgNetPct: null,
      missNetPct: null,
    })
    expect(recordOf([settled('target', 10)]).missNetPct).toBeNull()
  })
  it('skips a settled pick without a result', () => {
    expect(recordOf([settled('closed', null)]).picks).toBe(0)
  })
})

describe('testLine', () => {
  it('reads the walk-forward test with a real minus sign', () => {
    expect(testLine(model())).toBe(
      'In testing 2021–2026 on stocks still listed today, the top 5 reached +10% on 25% of picks; average after costs −0.7% a pick (2021–2023) and 0.0% (2024–2026); misses averaged −4.0%.',
    )
  })
  it('signs a gain', () => {
    expect(testLine(model({ newer: rec({ avgNetPct: 0.42 }) }))).toContain('and +0.4% (2024–2026)')
  })
  it('gives no line when a number it reads is null', () => {
    expect(testLine(model({ all: rec({ reached: null }) }))).toBe('')
    expect(testLine(model({ older: rec({ avgNetPct: null }) }))).toBe('')
    expect(testLine(model({ newer: rec({ avgNetPct: null }) }))).toBe('')
    expect(testLine(model({ all: rec({ missNetPct: null }) }))).toBe('')
  })
})

describe('modelLine', () => {
  it("gives the training day on New York's clock and the data's last day", () => {
    expect(modelLine(model({ trainedAt: '2026-11-29T10:00:00Z', dataTo: '2026-11-27' }))).toBe(
      'Model trained Nov 29, 2026, on data to Nov 27, 2026.',
    )
    // 1:30 a.m. UTC on the 29th is still the 28th in New York
    expect(modelLine(model({ trainedAt: '2026-11-29T01:30:00Z', dataTo: '2026-11-27' }))).toBe(
      'Model trained Nov 28, 2026, on data to Nov 27, 2026.',
    )
  })
})
