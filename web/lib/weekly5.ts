import { addDays, longDay } from './dates'
import { nyTime } from './daytrade'
import { fmtMove, fmtPct } from './format'
import type { NowQuote } from './spikes-now'

export type Weekly5Status = 'open' | 'target' | 'stop' | 'closed' | 'no_price'

/** One stored pick: a stock on a week's list of five, followed through its 5-session plan. */
export interface Weekly5Pick {
  id: number
  /** The week's first session (E), when the pick is bought at the open. */
  weekOf: string
  /** 1-5, by the chance of +10% less the drop risk. */
  rank: number
  symbol: string
  name: string | null
  /** A fraction: 0.31 is 31%, the chance of +10% within the week. */
  pUp: number
  /** A fraction: the risk of a 7% drop within the week. */
  pDrop: number
  /** The close of the session before E. */
  prevClose: number
  /** Percent: the estimated spread cost. */
  spreadPct: number
  /** E's open; null until E's bar is read. */
  entry: number | null
  target: number | null
  stop: number | null
  /** The newest session the pick has been followed through. */
  lastDay: string | null
  lastClose: number | null
  exitDay: string | null
  exitPrice: number | null
  status: Weekly5Status
  skipReason: string | null
  /** Percent on the entry; null until settled. */
  resultPct: number | null
}

/** One group of the newest walk-forward test; any number is null when its mean ran over nothing. */
export interface Weekly5Test {
  picks: number | null
  /** A fraction of the picks that reached +10%. */
  reached: number | null
  /** A fraction of the picks stopped at −5%. */
  stopped: number | null
  avgGrossPct: number | null
  avgNetPct: number | null
  /** The average after costs of the picks that did not reach +10%. */
  missNetPct: number | null
  worstNetPct: number | null
}

export interface Weekly5Model {
  trainedAt: string
  dataTo: string
  /** The first and last day of the test data. */
  from: string
  to: string
  all: Weekly5Test
  /** The test's weeks before 2024, and from 2024. */
  older: Weekly5Test
  newer: Weekly5Test
}

/**
 * This week's earliest pre-open run whose weekly stage failed (`weekly5_error`), that crashed (`error`), or whose
 * stage listed nothing (`weekly5.skipped`): its New York day, the error and the reason. Null when there is none.
 */
export type Weekly5Check = { day: string; error: string | null; skipped: string | null } | null

export const TOP5_TITLE = "This week's top 5"

export const TOP5_LINE =
  "Established US stocks ($10 and up, $10M+ traded a day), ranked by the model's chance of rising 10% within the week minus its risk of a 7% drop. The plan: buy at Monday's open, sell at +10%, stop at −5%, or sell at Friday's close. A paper list: nothing is ordered."

export const TOP5_EMPTY = 'The first list appears the Monday after the next training run.'

export const TOP5_WAITING = "This week's list appears before Monday's open."

/** From Wednesday on, with no list and no morning run that said why. */
export const TOP5_NO_RUN = 'No list this week: no morning run stored one.'

/** The section's data failed to load (say, before its migration is applied); the rest of the page renders. */
export const TOP5_UNAVAILABLE = "This week's top 5 could not be loaded."

/** The test's two halves split here (the pipeline's CUT). */
const CUT_YEAR = 2024

/** The Monday of `today`'s ISO week: a Sunday belongs to the week before. */
export function weekStart(today: string): string {
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay() // 0 is Sunday
  return addDays(today, -((weekday + 6) % 7))
}

type Weekly5List = { weekOf: string; picks: Weekly5Pick[] }

/**
 * The newest list as this week's (`current`) when its week began on or after `today`'s Monday (a holiday
 * Monday lists on Tuesday), and the next newest as `earlier`. Before this week's list (a Sunday, or a Monday
 * before the run) the newest is last week's: it shows as `earlier`, with no current list.
 */
export function weekView(
  lists: Weekly5List[],
  today: string,
): { current: Weekly5List | null; earlier: Weekly5List | null } {
  const newest = [...lists].sort((a, b) => (a.weekOf < b.weekOf ? 1 : a.weekOf > b.weekOf ? -1 : 0))
  const [first = null, second = null] = newest
  if (first !== null && first.weekOf >= weekStart(today)) return { current: first, earlier: second }
  return { current: null, earlier: first }
}

/**
 * Why there is no list this week: the check failed (or its run crashed), or it was skipped. With no check, the
 * list is still to come on Monday and Tuesday (`today`, the New York day; a holiday Monday lists on Tuesday);
 * from Wednesday on no morning run stored one.
 */
export function noListLine(check: Weekly5Check, today: string): string {
  if (check?.error) return `No list this week: the check failed (${check.error})`
  if (check?.skipped) return `No list this week: ${check.skipped}`
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay() // 1 is Monday, 2 Tuesday
  return weekday === 1 || weekday === 2 ? TOP5_WAITING : TOP5_NO_RUN
}

/** In cents as the pipeline's plan_prices: the stop 0.95 × the price floored, the target 1.10 × it rounded half up. */
function planPrices(price: number): { target: number; stop: number } {
  const micros = Math.round(price * 1e6) // whole millionths, so the cent rounding works on exact integers
  return {
    target: Math.floor((micros * 110 + 5e5) / 1e6) / 100,
    stop: Math.floor((micros * 95) / 1e6) / 100,
  }
}

/**
 * The pick's plan: before E's open is read (the list's own morning) an indicative one from the last close
 * (`exact: false`); after, the stored target and stop.
 */
export function planOf(p: Weekly5Pick): { exact: boolean; target: number; stop: number } {
  if (p.entry !== null && p.target !== null && p.stop !== null) return { exact: true, target: p.target, stop: p.stop }
  return { exact: false, ...planPrices(p.prevClose) }
}

/** "Mon, Dec 7" */
export const weekDay = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })

/** Where the pick stands, in one line. */
export function statusLine(p: Weekly5Pick): string {
  const exit = weekDay(p.exitDay ?? p.lastDay ?? p.weekOf)
  switch (p.status) {
    case 'open':
      if (p.entry === null || p.lastClose === null) return 'Waiting for the open'
      return `Open · last close $${p.lastClose.toFixed(2)} on ${exit} (${fmtMove(p.entry, p.lastClose)} on the entry)`
    case 'target':
      return `Reached +10% on ${exit}`
    case 'stop':
      return `Stopped on ${exit}`
    case 'closed':
      return `Closed at the end, ${exit}`
    case 'no_price':
      return p.skipReason ? `No price: ${p.skipReason}` : 'No price'
  }
}

/** A settled pick's result on the entry, before costs; null while it is open or had no price. */
export const resultOf = (p: Weekly5Pick): number | null =>
  p.status === 'target' || p.status === 'stop' || p.status === 'closed' ? p.resultPct : null

/** The Since column's head: "Since Monday's open", or the week's first session in a holiday week. */
export const sinceHead = (weekOf: string): string =>
  `Since ${new Date(`${weekOf}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })}'s open`

/** A pick's move from the week's first open (its entry) to its newest price, before costs. */
export interface SinceOpen {
  /** Percent on the entry. */
  pct: number
  price: number
  /** The New York day of that price. */
  day: string
  /** The page's live price (lib/spikes-now), not the last close the pipeline read. */
  live: boolean
}

/**
 * The stock's move since the week's first open (Monday's: the entry) to the newest price there is (owner 2026-12-09): the
 * live `quote` when Yahoo priced it on or after the last close the pipeline read, else that last close. For a finished
 * pick too: the stock's move since the open, beside the plan's result. Null before the entry is read, or with no price.
 */
export function sinceOpen(p: Weekly5Pick, quote?: NowQuote): SinceOpen | null {
  const entry = p.entry
  if (entry === null || entry <= 0) return null
  const move = (price: number) => (price / entry - 1) * 100
  if (quote !== undefined) {
    const day = nyTime(quote.at).day
    if (day >= (p.lastDay ?? p.weekOf)) return { pct: move(quote.price), price: quote.price, day, live: true }
  }
  if (p.lastClose === null || p.lastDay === null) return null
  return { pct: move(p.lastClose), price: p.lastClose, day: p.lastDay, live: false }
}

export interface Weekly5Record {
  picks: number
  reached: number
  stopped: number
  closed: number
  avgGrossPct: number | null
  /** After the estimated spread. */
  avgNetPct: number | null
  /** The average after the spread of the stopped and closed picks. */
  missNetPct: number | null
}

const mean = (values: number[]): number | null =>
  values.length === 0 ? null : values.reduce((sum, v) => sum + v, 0) / values.length

/** The settled picks' record: only reached, stopped and closed picks with a result count. */
export function recordOf(settled: Weekly5Pick[]): Weekly5Record {
  const done = settled.filter(
    (p) => (p.status === 'target' || p.status === 'stop' || p.status === 'closed') && p.resultPct !== null,
  )
  const net = (p: Weekly5Pick) => (p.resultPct as number) - p.spreadPct
  return {
    picks: done.length,
    reached: done.filter((p) => p.status === 'target').length,
    stopped: done.filter((p) => p.status === 'stop').length,
    closed: done.filter((p) => p.status === 'closed').length,
    avgGrossPct: mean(done.map((p) => p.resultPct as number)),
    avgNetPct: mean(done.map(net)),
    missNetPct: mean(done.filter((p) => p.status !== 'target').map(net)),
  }
}

/** "Model trained Nov 29, 2026, on data to Nov 27, 2026." (the training day on New York's clock, as +5% Chance) */
export const modelLine = (model: Weekly5Model): string =>
  `Model trained ${longDay(nyTime(model.trainedAt).day)}, on data to ${longDay(model.dataTo)}.`

/** The newest walk-forward test in one line; empty when a number it reads is null. */
export function testLine(model: Weekly5Model): string {
  const { reached, missNetPct } = model.all
  const older = model.older.avgNetPct
  const newer = model.newer.avgNetPct
  if (reached === null || missNetPct === null || older === null || newer === null) return ''
  const from = model.from.slice(0, 4)
  const to = model.to.slice(0, 4)
  return (
    `In testing ${from}–${to} on stocks still listed today, the top 5 reached +10% on ${Math.round(reached * 100)}% ` +
    `of picks; average after costs ${fmtPct(older)} a pick (${from}–${CUT_YEAR - 1}) and ${fmtPct(newer)} ` +
    `(${CUT_YEAR}–${to}); misses averaged ${fmtPct(missNetPct)}.`
  )
}
