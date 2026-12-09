/**
 * Pre & after hours: what is left of the movers lists (owner 2026-12-07: the cheap US stocks trading at least 10% above
 * the last regular close, after hours as of 7:30 PM New York time and pre-market as of the morning job), which the
 * owner removed from the page on 2026-12-09. Their past rows stay in the database: the row shapes below are the e2e
 * tests' seeds (e2e/db.ts). And the Price now's change from the close (`fromCloseLine`), which both forecasts show
 * (components/extended/CloseLine). Spec: docs/superpowers/specs/2026-12-07-extended-hours-design.md
 */

import { nyTime } from './daytrade'
import { fmtPct } from './format'
import type { NowQuote } from './spikes-now'

type ExtendedSession = 'pre' | 'post'
type ExtendedStatus = 'open' | 'settled' | 'void' | 'no_price'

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
