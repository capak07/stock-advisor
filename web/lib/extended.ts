/**
 * Pre & after hours (owner 2026-12-07): a display-only list of the cheap US stocks moving sharply in an extended session.
 * Twice a trading day the pipeline (advisor/extended) lists the stocks trading at least 10% above the last regular close:
 * after hours as of 7:30 PM New York time, and pre-market as of the morning job (about 8:25 AM). Each list is settled on
 * its next regular session, from the listing price. A list of moves already happening, not a forecast: nothing is
 * ordered. Spec: docs/superpowers/specs/2026-12-07-extended-hours-design.md
 */

import { etClock, nyTime } from './daytrade'
import { fmtPct, fmtPrice, fmtUsdShort } from './format'
import type { NowQuote } from './spikes-now'

export type ExtendedSession = 'pre' | 'post'
export type ExtendedStatus = 'open' | 'settled' | 'void' | 'no_price'

/** One list: its session day and session (the key), the counts behind it, and when it was settled. */
export interface ExtendedDay {
  sessionDay: string
  session: ExtendedSession
  /** J: the regular session whose close the moves are measured from. */
  baseDay: string
  /** The regular session that settles the list. */
  resultDay: string
  /** The snapshot time (ISO): the prices are the last trades by then. */
  cutoff: string
  universe: number
  answered: number
  inBand: number
  matched: number
  droppedSplit: number
  partial: boolean
  settledAt: string | null
}

/** One listed stock. Fractions: baseChange, move, highChange and closeChange (0.32 is +32%). */
export interface ExtendedRow {
  sessionDay: string
  session: ExtendedSession
  rank: number
  symbol: string
  name: string | null
  baseClose: number
  baseChange: number | null
  baseDollar: number | null
  /** The listing price: the last trade in the session by the cutoff. */
  price: number
  move: number
  priceAt: string
  /** Five-minute bars in the session with a trade by the cutoff. */
  active: number
  rOpen: number | null
  rHigh: number | null
  rLow: number | null
  rClose: number | null
  highChange: number | null
  closeChange: number | null
  up30: boolean | null
  up50: boolean | null
  status: ExtendedStatus
}

/** A list with its stocks, as the page shows it. */
export interface ExtendedList {
  day: ExtendedDay
  rows: ExtendedRow[]
}

/** How many stocks each list shows. */
export const TOP = 10

/** The record's rows. */
export type RecordGroup = ExtendedSession | 'both'

export const SESSION_LABEL: Record<ExtendedSession, string> = { pre: 'Pre-market', post: 'After hours' }

export const EXTENDED_LINE =
  'Cheap US stocks trading at least 10% above the last close before the open or after the close: the 10 biggest moves, listed twice a trading day. Moves already happening, not a forecast; nothing is ordered.'

export const EMPTY_LINE = 'The first list appears after the next US close (7:30 PM New York time) or before the next open.'

export const EMPTY_LIST_LINE = 'No stock was 10% or more above its close with enough trades.'

export const PARTIAL_LINE = 'Yahoo answered for fewer than 80% of the stocks: this list is partial.'

export const RECORD_LINE = "From the listing price to the next regular session's high and close."

/** The page's limits, one line each. */
export const NOTES: readonly string[] = [
  'Listed: US stocks that closed between US$0.20 and US$20 with at least US$250,000 traded that day, now 10% or more above that close, with trades in at least 3 five-minute bars of the session and 2 of the last 3 traded bars 10% or more above it. After hours is listed as of 7:30 PM New York time; pre-market when the morning job runs, about 8:25 AM (never after 9:15).',
  "The price is Yahoo's last trade in a finished five-minute bar by the listing time; Price now is Yahoo's latest trade, pre- and after-hours included, with its change from the close as a broker shows it (after hours from that day's close, pre-market from the last close, during the day from the previous close) and since the listing price.",
  'Yahoo gives no pre- or after-hours volume, so the five-minute bars with a trade stand in for it.',
  "Results run from the listing price to the next regular session's high and close; a stock that split in between is void.",
  'Pre- and after-hours trading is thin: a few shares can move the price a long way, and spreads are wide.',
  'A list of moves already happening, not a forecast, and not tested on past lists: the record starts with the first list. Nothing is ordered.',
]

/** Most recent first: by session day, then after hours before pre-market of the same day (it comes later). */
export function byNewest(a: ExtendedDay, b: ExtendedDay): number {
  if (a.sessionDay !== b.sessionDay) return a.sessionDay < b.sessionDay ? 1 : -1
  if (a.session === b.session) return 0
  return a.session === 'post' ? -1 : 1
}

/** A list's stocks in their stored order (biggest move first). A new array. */
export const rankRows = (rows: ExtendedRow[]): ExtendedRow[] => [...rows].sort((a, b) => a.rank - b.rank)

/** Each list's top 10, from every row of every list. */
export function topOfEachList(rows: ExtendedRow[]): ExtendedRow[] {
  return rows.filter((r) => r.rank <= TOP)
}

/** The matched stocks a list could show: the pipeline counts a stock dropped for a split among the matched. */
export const listable = (day: ExtendedDay): number => Math.max(0, day.matched - day.droppedSplit)

/** "10 of 23 listed" or "4 listed". */
export const listedLabel = (shown: number, matched: number): string =>
  shown < matched ? `${shown} of ${matched} listed` : `${shown} listed`

/** The list's time: "as of 7:30 PM". */
export const asOfLabel = (day: ExtendedDay): string => `as of ${etClock(day.cutoff)}`

type CloseSession = NonNullable<NowQuote['fromClose']>['session']

/** A broker's words for a change from the close, by the session of the trade, and what it is measured from. */
const CLOSE_WORDS: Record<CloseSession, { words: string; title: string }> = {
  pre: { words: 'pre-market', title: 'From the last close' },
  day: { words: 'today', title: 'From the previous close' },
  post: { words: 'after hours', title: "From the day's close" },
}

/**
 * Under a Price now (owner 2026-12-08: "like on wealthsimple I see 39% after hours"): the latest trade's change from
 * the close a broker measures it from (lib/extended-now.ts `fromClose`), in its words: "+39.2% after hours",
 * "+8.0% pre-market", "−3.1% today"; a regular-session trade from a day before `today` (New York's, when given)
 * names its day: "+6.1% on Tue". Null when Yahoo gave no such close.
 */
export function fromCloseLine(quote: NowQuote, today?: string): { change: number; text: string; title: string } | null {
  const from = quote.fromClose
  if (!from || !(from.close > 0)) return null
  const change = quote.price / from.close - 1
  const { title } = CLOSE_WORDS[from.session]
  const traded = nyTime(quote.at)
  const words =
    from.session === 'day' && today !== undefined && traded.day < today ? `on ${traded.weekday}` : CLOSE_WORDS[from.session].words
  return { change, text: `${fmtPct(change * 100)} ${words}`, title }
}

/** Why listed, line 1: the session (bold on the page) and how many five-minute bars traded. */
export const slotsLine = (row: ExtendedRow): string =>
  `${row.active} five-minute ${row.active === 1 ? 'bar' : 'bars'} traded`

/**
 * Why listed, line 2: J's close, its change and its dollar volume; a missing part is left out.
 * "Close US$2.23 · day +31.2% · US$55.4M traded"
 */
export function baseLine(row: ExtendedRow): string {
  const parts: (string | null)[] = [
    `Close ${fmtPrice(row.baseClose, 'USD')}`,
    row.baseChange === null ? null : `day ${fmtPct(row.baseChange * 100)}`,
    row.baseDollar === null ? null : `${fmtUsdShort(row.baseDollar)} traded`,
  ]
  return parts.filter((p) => p !== null).join(' · ')
}

/** The Move column: the move, and under it the listing price and its time. */
export const moveSub = (row: ExtendedRow): string => `${fmtPrice(row.price, 'USD')} · ${etClock(row.priceAt)}`

/**
 * The quiet line under a list: how many more stocks matched past the top 10, how many were dropped for a split, and how
 * many of the universe Yahoo answered. "13 more stocks matched · 2 dropped for a split · Yahoo answered for 5,412 of
 * 5,588 stocks."
 */
export function footLine(day: ExtendedDay, shown: number): string {
  const more = listable(day) - shown
  const parts = [
    more > 0 ? `${more} more ${more === 1 ? 'stock' : 'stocks'} matched` : null,
    day.droppedSplit > 0 ? `${day.droppedSplit} dropped for a split` : null,
    `Yahoo answered for ${day.answered.toLocaleString('en-US')} of ${day.universe.toLocaleString('en-US')} stocks`,
  ].filter((p): p is string => p !== null)
  const line = `${parts.join(' · ')}.`
  return line.charAt(0).toUpperCase() + line.slice(1)
}

const median = (values: number[]): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** One record row: the lists counted, their settled names, how many rose 30% and 50% and the closes. */
export interface ExtendedTally {
  /** Settled lists counted, an empty one included. */
  lists: number
  /** Settled rows counted (void and no-price left out). */
  names: number
  up30: number
  up50: number
  /** The median close against the listing price, a fraction; null with no names. */
  medianClose: number | null
  /** Names that closed above the listing price. */
  closedUp: number
}

/**
 * A record row: over each list's top 10 (`topOfEachList`), settled rows of settled lists only, for one session or both.
 */
export function tallyOf(rows: ExtendedRow[], days: ExtendedDay[], group: RecordGroup): ExtendedTally {
  const inGroup = (session: ExtendedSession) => group === 'both' || group === session
  const settled = days.filter((d) => d.settledAt !== null && inGroup(d.session))
  const keys = new Set(settled.map((d) => `${d.sessionDay}|${d.session}`))
  const names = topOfEachList(rows).filter((r) => r.status === 'settled' && keys.has(`${r.sessionDay}|${r.session}`))
  const closes = names.map((r) => r.closeChange).filter((c): c is number => c !== null)
  return {
    lists: settled.length,
    names: names.length,
    up30: names.filter((r) => r.up30 === true).length,
    up50: names.filter((r) => r.up50 === true).length,
    medianClose: median(closes),
    closedUp: closes.filter((c) => c > 0).length,
  }
}

/** One list's settled top 10 (ranks 1 to 10, as the record counts), for its folded line. */
export interface ListTally {
  settled: number
  up30: number
  up50: number
  medianClose: number | null
}

export function listTally(rows: ExtendedRow[]): ListTally {
  const top = topOfEachList(rows).filter((r) => r.status === 'settled')
  return {
    settled: top.length,
    up30: top.filter((r) => r.up30 === true).length,
    up50: top.filter((r) => r.up50 === true).length,
    medianClose: median(top.map((r) => r.closeChange).filter((c): c is number => c !== null)),
  }
}
