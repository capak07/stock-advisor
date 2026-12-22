/**
 * Spike watch (owner 2026-12-04): a display-only watch list of cheap US stocks whose tradable shares just shrank (a
 * recent reverse split, List A, or a float under a million shares, List F) and that showed heat on the last session
 * (J). The pipeline lists them before the open (advisor/spikes) and settles each day that evening
 * (advisor/spikes/evening), else the next morning. Each list is ranked by the pre-market move and shows its top 10 (owner 2026-12-05). Every result counts the listing day's regular
 * session only, from its open (owner 2026-12-08): a move before the open is Pre & after hours'. Nothing is ordered or
 * sized.
 */

import { fmtPct, fmtPrice, fmtUsdShort } from './format'
import type { PremarketReading } from './premarket'

export type FloatSource = 'yahoo' | 'saved' | 'none' | 'unknown'
export type SpikeStatus = 'open' | 'settled' | 'void' | 'no_price'

/**
 * One listed stock on one morning (a `spike_watch` row). Changes are fractions (0.32 is +32%), `volumeX` a multiple
 * of the usual volume, dollar amounts in US dollars. The `d*` fields, the changes and the marks are null until settled.
 */
export interface SpikeRow extends PremarketReading {
  id: number
  /** The listing day (D). */
  day: string
  /** The session the heat is measured on (J). */
  jDay: string
  symbol: string
  name: string | null
  /** List A: a recent reverse split. */
  onA: boolean
  /** List F: a float under a million shares. */
  onF: boolean
  jClose: number | null
  jChange: number | null
  run5Change: number | null
  volumeX: number | null
  dollarVolume: number | null
  up20: boolean
  prior100: boolean
  run5: boolean
  volx10: boolean
  splitDay: string | null
  /** As Yahoo's events give it: 0.04 is 1-for-25. */
  splitRatio: number | null
  /** Sessions from the split's first bar to J; 0 when the split took effect on J. */
  sessionsSinceSplit: number | null
  floatShares: number | null
  floatSource: FloatSource
  /** The float's value at J's close. */
  floatValue: number | null
  shortPct: number | null
  premarketPrice: number | null
  dOpen: number | null
  dHigh: number | null
  dLow: number | null
  dClose: number | null
  /** D's close times its volume. */
  dDollar: number | null
  /** D's high from D's open. */
  highChange: number | null
  /** D's close from D's open. */
  closeChange: number | null
  doubled: boolean | null
  up50: boolean | null
  status: SpikeStatus
}

/**
 * A stock that doubled from the open on a listing day, across all cheap stocks; `high` and `close` are fractions from
 * D's open.
 */
export interface SpikeDoubler {
  symbol: string
  high: number
  close: number
  /** Which list it was on the night before; if neither, whether it had heat or a recent split. */
  on: 'A+F' | 'A' | 'F' | 'heat' | 'split' | 'none'
}

/** One listing morning (a `spike_days` row). The settle fields are null until the day's whole-market count is in. */
export interface SpikeDay {
  day: string
  jDay: string
  /** Universe stocks priced on J. */
  priced: number
  /** Of those, the ones with heat. */
  heat: number
  onA: number
  onF: number
  listed: number
  /** Stocks with heat left off for a split dated after J. */
  droppedSplit: number
  floatYahoo: number
  floatSaved: number
  floatNone: number
  floatUnknown: number
  /** Floats known for under 80% of the stocks with heat: List F is shown but left out of its record. */
  floatPartial: boolean
  settledAt: string | null
  pricedD: number | null
  up50Count: number | null
  doubled: SpikeDoubler[] | null
}

/**
 * The latest pre-open run's spike stage: its New York day, its error (`spikes_error`) and why it listed nothing
 * (`spikes.skipped`). Null before the first.
 */
export type SpikeCheck = { day: string; error: string | null; skipped: string | null } | null

/** One list's settled record since the first list. */
export interface SpikeTally {
  /** Settled rows counted. */
  names: number
  /** Settled mornings counted (partial ones left out for List F). */
  mornings: number
  doubled: number
  up50: number
  /** The median of D's close from D's open, a fraction; null with no names. */
  medianClose: number | null
  /** Names whose close on D was above D's open. */
  closedUp: number
  /** Names whose high on D reached PLAN_TARGET (+15%) above D's open (owner 2026-12-09). */
  up15: number
  /** The +15% plan's mean result per name, a fraction: PLAN_TARGET when the high reached it, else D's close from D's
   * open; names with no result left out; null with none to count. */
  plan15: number | null
}

/** The +15% plan's sell target above the open (owner 2026-12-09). */
export const PLAN_TARGET = 0.15

export const PLAN15_LINE =
  '+15% plan: US$100 bought at each name’s open and sold at +15% above it, or at the close when the high never got there; the average per name, before costs (the spread at the open on these cheap stocks can be 2% or more). A paper plan: nothing is ordered.'

export const SPIKES_LINE =
  'Cheap US stocks whose tradable shares just shrank (a recent reverse split, or a float under 1 million shares) and that showed heat yesterday: the 10 with the biggest pre-market moves. Results count the regular session only, from the open; moves before the open belong on Pre-market movers. A watch list, not picks: nothing is ordered.'

export const RESEARCH_LINE =
  'Over the month replayed (Nov 4 to Dec 7, 2026), 10 of the 629 stocks matching the rules doubled from the open, and the typical one closed 1.5% below its open.'

export const RANK_NOTE =
  'Ranked by the pre-market move, biggest first. Stocks without a pre-market price come after: both lists first, then the smallest float.'

export const UNRANKED_NOTE =
  'No pre-market prices for this list, so it keeps the usual order: both lists first, then the smallest float.'

export const PARTIAL_LINE = 'Too few floats this morning: List F is partial and left out of its record.'

export const EMPTY_DAY_LINE = 'No stock matched either list this morning.'

export const EMPTY_LINE = 'The first list appears before the next US open.'

/** The page's limits, one line each. */
export const NOTES: readonly string[] = [
  "Float is Yahoo's figure and can lag a split. When Yahoo refuses, a saved reading up to 30 days old stands in, marked saved in the list.",
  'New listings join after 25 sessions of history.',
  "Prices are daily bars adjusted for splits. Results run from the listing day's open to its high and close, and are filled in that evening, or the next morning at the latest.",
  "The ranking was tested on one month only (Nov 4 to Dec 4, 2026), with pre-market prices rebuilt from Yahoo's 5-minute bars; that month's lists are ranked the same way here.",
  "Moves before the open don't count here; they belong on Pre-market movers. In the month the ranking was tested, 7 in 100 of the top 10 rose 50% or more from the open (3 in 100 of the rest), and the typical one closed about 2.5% below its open.",
  'The research and the replay had no delisted stocks, which flatters them.',
  'The Day trade scan skips stocks under $1 and thinly traded ones, so it rarely covers these; this page does not use it.',
]

/** How many stocks each list shows: its top 10 by `rankRows`. */
export const TOP = 10

const both = (r: SpikeRow): boolean => r.onA && r.onF

/** The old order: stocks on both lists first, then the smallest float value, stocks without a float last, then symbol. */
const byOldOrder = (a: SpikeRow, b: SpikeRow): number => {
  if (both(a) !== both(b)) return both(a) ? -1 : 1
  if (a.floatValue !== b.floatValue) {
    if (a.floatValue === null) return 1
    if (b.floatValue === null) return -1
    return a.floatValue - b.floatValue
  }
  return a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0
}

/** The old order (`byOldOrder`), not a ranking: stocks on both lists first, then the smallest float. A new array. */
export function orderRows(rows: SpikeRow[]): SpikeRow[] {
  return [...rows].sort(byOldOrder)
}

/** A priced 8:20 reading with a move; a flat move of 0 counts (Review Focus 2). */
export const hasPremarketMove = (row: SpikeRow): boolean => row.premarketStatus === 'priced' && row.premarketMove !== null

/**
 * The pre-market lookup gave the row no move: it failed, came back priced without a move, or never ran. A stock with no
 * pre-market trades was looked up and is not counted.
 */
export const lookupFailed = (row: SpikeRow): boolean => !hasPremarketMove(row) && row.premarketStatus !== 'no_trades'

/**
 * The list's ranking: stocks with a pre-market move first, the biggest move first; then the rest in the old order
 * (`byOldOrder`), which also breaks ties in the move. With no move at all, the old order. A new array.
 */
export function rankRows(rows: SpikeRow[]): SpikeRow[] {
  const moveOf = (r: SpikeRow): number | null => (hasPremarketMove(r) ? r.premarketMove : null)
  return [...rows].sort((a, b) => {
    const moveA = moveOf(a)
    const moveB = moveOf(b)
    if ((moveA === null) !== (moveB === null)) return moveA === null ? 1 : -1
    if (moveA !== null && moveB !== null && moveA !== moveB) return moveB - moveA
    return byOldOrder(a, b)
  })
}

/**
 * Each morning's top 10 as the page showed it: that day's rows, of any status, ranked by `rankRows` and cut to the
 * first `n` (`TOP` by default; 1 for the top stock alone), so a top stock voided later keeps its place and the next is
 * not promoted (Review Focus 4). Days in the order they first appear in `rows`. A new array.
 */
export function topOfEachDay(rows: SpikeRow[], n: number = TOP): SpikeRow[] {
  const byDay = new Map<string, SpikeRow[]>()
  for (const r of rows) {
    const dayRows = byDay.get(r.day)
    if (dayRows) dayRows.push(r)
    else byDay.set(r.day, [r])
  }
  return [...byDay.values()].flatMap((dayRows) => rankRows(dayRows).slice(0, n))
}

/** A stock on a morning, as a key: "2026-12-04 ZS1". */
const dayKey = (day: string, symbol: string): string => `${day} ${symbol}`

/** The keys (`dayKey`) of each morning's top 10 in `rows`. */
const topKeys = (rows: SpikeRow[]): Set<string> => new Set(topOfEachDay(rows).map((r) => dayKey(r.day, r.symbol)))

/** The list card's label: "10 of 48 listed" when it shows fewer than it listed, else "4 listed". */
export const listedLabel = (shown: number, listed: number): string =>
  shown < listed ? `${shown} of ${listed} listed` : `${listed} listed`

/** "Both lists", "List A" or "List F". */
export const listMark = (row: SpikeRow): string => (both(row) ? 'Both lists' : row.onA ? 'List A' : 'List F')

/** Shares in millions: "0.52M", "12.3M"; under 10,000, in thousands: "8K". */
const fmtShares = (n: number): string => {
  if (n < 10_000) return `${Math.round(n / 1_000)}K`
  if (n < 10_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  return `${(n / 1_000_000_000).toFixed(1)}B`
}

/** "split 1-for-24, 15 sessions ago", "split 1-for-25, yesterday", "split 1-for-25"; null for a ratio it cannot read. */
function splitPart(row: SpikeRow): string | null {
  if (row.splitRatio === null || row.splitRatio <= 0 || row.splitRatio >= 1) return null
  const ratio = `split 1-for-${Math.round(1 / row.splitRatio)}`
  const k = row.sessionsSinceSplit
  if (k === null) return ratio
  if (k === 0) return `${ratio}, yesterday`
  return `${ratio}, ${k} ${k === 1 ? 'session' : 'sessions'} ago`
}

/** Why a stock is listed, line 1: its list and why its tradable shares shrank. */
export interface ShrankLine {
  /** "List A", "List F" or "Both lists". */
  list: string
  /** A List A row's reverse split: "split 1-for-24, 15 sessions ago"; null on List F alone or when unreadable. */
  split: string | null
  /** A List F row's float: "float 0.52M", "no float from Yahoo" or "float unknown"; null on List A alone. */
  float: string | null
  /** The float is a saved reading (Yahoo refused this morning): the list marks it "saved". */
  saved: boolean
  /** The float's dollar value at J's close, "US$1.2M", for its tooltip; null without one. */
  floatValue: string | null
}

/**
 * Line 1 of Why listed (owner 2026-12-07): the list, then what shrank the stock's tradable shares: a List A row's
 * reverse split, a List F row's float (whether it is a saved reading, and its dollar value), both on both lists.
 */
export function shrankLine(row: SpikeRow): ShrankLine {
  const shares = row.floatSource === 'yahoo' || row.floatSource === 'saved' ? row.floatShares : null
  const float = !row.onF
    ? null
    : shares !== null
      ? `float ${fmtShares(shares)}`
      : row.floatSource === 'none'
        ? 'no float from Yahoo'
        : 'float unknown'
  const known = float !== null && shares !== null
  return {
    list: listMark(row),
    split: row.onA ? splitPart(row) : null,
    float,
    saved: known && row.floatSource === 'saved',
    floatValue: known && row.floatValue !== null ? fmtUsdShort(row.floatValue) : null,
  }
}

/**
 * Line 2 of Why listed, the heat: J's close, its change, the 5-session change and volume × the usual; a missing part is
 * left out. "Close US$2.31 · yesterday +32.3% · 5 sessions +81.0% · volume 12.4×"
 */
export function heatLine(row: SpikeRow): string {
  const parts: (string | null)[] = [
    row.jClose === null ? null : `Close ${fmtPrice(row.jClose, 'USD')}`,
    row.jChange === null ? null : `yesterday ${fmtPct(row.jChange * 100)}`,
    row.run5Change === null ? null : `5 sessions ${fmtPct(row.run5Change * 100)}`,
    row.volumeX === null ? null : `volume ${row.volumeX.toFixed(1)}×`,
  ]
  return parts.filter((p) => p !== null).join(' · ')
}

/**
 * The quiet line under a list: how many more stocks matched past the top 10 (`more`), the morning's float coverage,
 * and on a ranked list how many of its `total` stocks the pre-market lookup failed for (`unpriced`); zeros left out.
 * "38 more stocks matched the rules · float known for 126 of 137 stocks with heat (Yahoo 0, saved 126) · the
 * pre-market lookup failed for 3 of 48 stocks, so they were not ranked."
 */
export function footLine(day: SpikeDay, more: number, unpriced: number, total: number): string {
  const parts = [
    more > 0 ? `${more} more ${more === 1 ? 'stock' : 'stocks'} matched the rules` : null,
    `float known for ${day.floatYahoo + day.floatSaved} of ${day.heat} stocks with heat (Yahoo ${day.floatYahoo}, saved ${day.floatSaved})`,
    unpriced > 0
      ? `the pre-market lookup failed for ${unpriced} of ${total} stocks, so ${unpriced === 1 ? 'it was' : 'they were'} not ranked`
      : null,
  ].filter((p): p is string => p !== null)
  const line = `${parts.join(' · ')}.`
  return line.charAt(0).toUpperCase() + line.slice(1)
}

const settledDays = (days: SpikeDay[]): SpikeDay[] => days.filter((d) => d.settledAt !== null)

const median = (values: number[]): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * A list's record: settled rows only (open, void and no-price rows left out), from settled days only, so the names
 * and the mornings cover the same days; each name's result is from its listing day's open. The record passes
 * `topOfEachDay(rows)`, so only each morning's top 10 count. List F, and the F part of either, leave out partial days
 * (`floatPartial`): a stock on both lists still counts in either through List A. Mornings are the settled days
 * counted, an empty morning included; partial ones are left out for List F.
 */
export function tallyOf(rows: SpikeRow[], days: SpikeDay[], list: 'A' | 'F' | 'either'): SpikeTally {
  const counted = settledDays(days)
  const partial = new Map(counted.map((d) => [d.day, d.floatPartial]))
  const fCounts = (r: SpikeRow) => r.onF && partial.get(r.day) === false
  const inList = (r: SpikeRow): boolean => (list === 'A' ? r.onA : list === 'F' ? fCounts(r) : r.onA || fCounts(r))
  const names = rows.filter((r) => r.status === 'settled' && partial.has(r.day) && inList(r))
  const closes = names.map((r) => r.closeChange).filter((c): c is number => c !== null)
  // a high of exactly +15% counts: 2.30 / 2.00 - 1 is 0.1499... in floating point
  const reached = (r: SpikeRow): boolean => r.highChange !== null && r.highChange >= PLAN_TARGET - 1e-9
  const plan = names
    .map((r) => (reached(r) ? PLAN_TARGET : r.closeChange))
    .filter((p): p is number => p !== null)
  return {
    names: names.length,
    mornings: list === 'F' ? counted.filter((d) => !d.floatPartial).length : counted.length,
    doubled: names.filter((r) => r.doubled === true).length,
    up50: names.filter((r) => r.up50 === true).length,
    medianClose: median(closes),
    closedUp: closes.filter((c) => c > 0).length,
    up15: names.filter(reached).length,
    plan15: plan.length ? plan.reduce((a, b) => a + b, 0) / plan.length : null,
  }
}

/** One morning's settled top 10, for its folded line. */
export interface MorningTally {
  settled: number
  doubled: number
  up50: number
  /** The median of D's close from D's open, a fraction; null with nothing settled. */
  medianClose: number | null
}

/**
 * A morning's folded line (owner 2026-12-07): of the top 10 it showed (`rankRows`, any status), the settled ones, how
 * many doubled and how many rose 50% or more from the open, and their median close from the open.
 */
export function morningTally(rows: SpikeRow[]): MorningTally {
  const top = rankRows(rows)
    .slice(0, TOP)
    .filter((r) => r.status === 'settled')
  return {
    settled: top.length,
    doubled: top.filter((r) => r.doubled === true).length,
    up50: top.filter((r) => r.up50 === true).length,
    medianClose: median(top.map((r) => r.closeChange).filter((c): c is number => c !== null)),
  }
}

/** The settled mornings left out of List F's record for too few floats. */
export const partialMornings = (days: SpikeDay[]): number => settledDays(days).filter((d) => d.floatPartial).length

const LISTED: ReadonlySet<SpikeDoubler['on']> = new Set(['A+F', 'A', 'F'])

/**
 * Every cheap stock that doubled from the open on the settled mornings, how many were on a list the night before, and
 * how many of those were in that morning's top 10 (`rows` is every row of those days, of any status): "Across all
 * cheap stocks, 5 doubled from the open on 2 mornings; on a list the night before: 1; in that morning's top 10: 1."
 */
export function missesLine(days: SpikeDay[], rows: SpikeRow[]): string {
  const counted = settledDays(days)
  const doublers = counted.flatMap((d) => (d.doubled ?? []).map((doubler) => ({ day: d.day, ...doubler })))
  const listed = doublers.filter((d) => LISTED.has(d.on))
  const top = topKeys(rows)
  const inTop = listed.filter((d) => top.has(dayKey(d.day, d.symbol))).length
  const m = counted.length
  return `Across all cheap stocks, ${doublers.length} doubled from the open on ${m} ${m === 1 ? 'morning' : 'mornings'}; on a list the night before: ${listed.length}; in that morning's top 10: ${inTop}.`
}

/**
 * The listed stocks that rose 50% or more from the open on their listing day (settled rows on settled days), and how
 * many of them were in that morning's top 10 (`rows` is every row, of any status). Partial mornings count: leaving
 * them out is List F's tally's rule alone. "Listed stocks that rose 50% or more from the open: 48; in that morning's
 * top 10: 38."
 */
export function up50Line(days: SpikeDay[], rows: SpikeRow[]): string {
  const settledOn = new Set(settledDays(days).map((d) => d.day))
  const up50 = rows.filter((r) => r.status === 'settled' && settledOn.has(r.day) && r.up50 === true)
  const top = topKeys(rows)
  const inTop = up50.filter((r) => top.has(dayKey(r.day, r.symbol))).length
  return `Listed stocks that rose 50% or more from the open: ${up50.length}; in that morning's top 10: ${inTop}.`
}

/** "Thursday, Dec 3", as the +5% Chance notice writes the day. */
const listDay = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' })

/**
 * What the page says when the newest list is not `today`'s (New York): this morning's stage failed, or it was skipped
 * and why, or else the list is not stored yet and which day the newest is from. Null when the newest list is today's,
 * or when there is no list and nothing went wrong this morning. As `chanceNotice` (lib/chance.ts).
 */
export function spikesNotice(newestDay: string | null, today: string, check: SpikeCheck): { failed: boolean; text: string } | null {
  if (newestDay === today) return null
  const thisMorning = check !== null && check.day === today ? check : null
  if (thisMorning?.error) return { failed: true, text: `This morning's spike check failed: ${thisMorning.error}` }
  if (thisMorning?.skipped) return { failed: false, text: `This morning's list was skipped: ${thisMorning.skipped}` }
  if (newestDay === null) return null
  return { failed: false, text: `This morning's list isn't stored yet. The newest list is from ${listDay(newestDay)}.` }
}
