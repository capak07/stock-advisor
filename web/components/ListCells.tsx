import { shortDay } from '@/lib/dates'
import { fmtPct, fmtPrice } from '@/lib/format'
import { premarketCell, type PremarketReading } from '@/lib/premarket'
import { tradedSince, type NowQuote } from '@/lib/spikes-now'

/**
 * The cells the morning lists share (+5% Chance, Model top 10 and Spike watch; owner 2026-12-07, "like the 5% chance
 * and model top 10 pages"): the day's title, a value's phone label, the pre-market move and the live Price now.
 */

export const toneOf = (value: number) => (value > 0 ? 'gain' : value < 0 ? 'loss' : '')

/** "Tuesday, Dec 1" */
export const dayTitle = (day: string) =>
  `${new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'UTC' })}, ${shortDay(day)}`

/** Today's live prices for the Price now column (components/useLiveNow): the quotes, the symbols asked and the list's day. */
export interface NowPrices {
  quotes: Record<string, NowQuote>
  asked: Set<string>
  day: string
}

/** A value's label in the phone layout (each row a stacked block); screen readers hear the column head instead. */
export const K = ({ children }: { children: string }) => (
  <span className="ch-k" aria-hidden="true">
    {children}
  </span>
)

/**
 * The Price now cell: the live price over its change since today's 9:30 AM open (when Yahoo gave the open). Blank until
 * the first prices arrive and for a stock not asked; then "No live price" for a stock Yahoo didn't price, and "No
 * trades yet today" for a quote from before the list's day (before the open Yahoo still shows the last session).
 */
export function PriceNow({ symbol, now }: { symbol: string; now: NowPrices }) {
  if (!now.asked.has(symbol)) return null
  const quote = now.quotes[symbol]
  if (!quote) return <span className="sub">No live price</span>
  if (!tradedSince(quote, now.day)) return <span className="sub">No trades yet today</span>
  const fromOpen = quote.open !== null ? quote.price / quote.open - 1 : null
  return (
    <>
      <span className="num">{fmtPrice(quote.price, 'USD')}</span>
      {fromOpen !== null && (
        <div className={`sub num ${toneOf(fromOpen)}`.trimEnd()} title="Since today's 9:30 AM open">
          {`${fmtPct(fromOpen * 100)} since open`}
        </div>
      )}
    </>
  )
}

/** The pre-market column: the move (coloured) over its price and time, why there is none, or a dash before the reading. */
export function Premarket({ p }: { p: PremarketReading & { premarketPrice: number | null } }) {
  const cell = premarketCell(p)
  if (cell === null)
    return (
      <span className="num sub">
        <span aria-hidden="true">—</span>
        <span className="sr-only">No reading</span>
      </span>
    )
  return (
    <>
      <span className={cell.move === null ? 'sub ch-none' : `num ch-move ${toneOf(cell.move)}`.trimEnd()}>{cell.value}</span>
      {cell.sub && <div className={cell.move === null ? 'sub' : 'sub num'}>{cell.sub}</div>}
    </>
  )
}
