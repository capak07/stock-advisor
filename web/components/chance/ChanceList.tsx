'use client'

import { ChevronRight, Info, RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { useLiveNow, type RefreshNow } from '@/components/useLiveNow'
import { shortDay } from '@/lib/dates'
import {
  LIKELY_HIGH_NOTE,
  MODEL_TOP_LINE,
  dayHighPct,
  listedRankLine,
  modelOrderOf,
  modelRankLine,
  modelRecordOf,
  orderLine,
  premarketCell,
  reachedLikelyHigh,
  recordOf,
  topLine,
  type ChanceOrder,
  type ChancePick,
} from '@/lib/chance'
import { fmtMoney, fmtPct, fmtPrice } from '@/lib/format'
import { nowStatus, tradedSince, type NowQuote } from '@/lib/spikes-now'
import { tickerHref } from '@/lib/ticker'

const usdSigned = (value: number) => fmtMoney(value, { prefix: 'US$', digits: 2, signed: true })
const toneOf = (value: number) => (value > 0 ? 'gain' : value < 0 ? 'loss' : '')

/** "Tuesday, Dec 1" */
const dayTitle = (day: string) =>
  `${new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'UTC' })}, ${shortDay(day)}`

/** The picks a list shows: the top 10 of the day's 30. */
const SHOWN = 10

/** The faint lines drawn after these ranks, matching the record's top 3 and top 5. */
const CUTS = [3, 5]

const placeOf = (order: ChanceOrder) => (order === 'model' ? modelOrderOf : (p: ChancePick) => p.rank)

/** A morning's top 10 in `order`, each with its place in it. */
const shownOf = (picks: ChancePick[], order: ChanceOrder) => {
  const place = placeOf(order)
  return picks
    .map((p) => ({ p, place: place(p) }))
    .filter((r): r is { p: ChancePick; place: number } => r.place !== null && r.place <= SHOWN)
    .sort((a, b) => a.place - b.place)
}

/** Today's live prices for the Price now column (components/useLiveNow): the quotes, the symbols asked and the list's day. */
interface Now {
  quotes: Record<string, NowQuote>
  asked: Set<string>
  day: string
}

/** A value's label in the phone layout (each pick a stacked block); screen readers hear the column head instead. */
const K = ({ children }: { children: string }) => (
  <span className="ch-k" aria-hidden="true">
    {children}
  </span>
)

/**
 * The result on US$100 at the open: what a settled pick did, or why it has no result. A pick that reached +5% also
 * shows how high the day went above the open ("high +8.6%"; owner 2026-12-07).
 */
function Result({ p }: { p: ChancePick }) {
  if (p.status === 'open') return <span className="sub">Not settled yet</span>
  if (p.status === 'no_price' || p.resultPct === null) return <span className="sub">No price</span>
  const tone = toneOf(p.resultPct)
  const high = p.status === 'hit' ? dayHighPct(p) : null
  return (
    <>
      <span className={`num ${tone}`}>{p.status === 'hit' ? 'Reached +5%' : fmtPct(p.resultPct)}</span>
      <div className={`sub num ${tone}`}>{usdSigned(p.resultPct)}</div>
      {high !== null && (
        <div className="sub num" data-testid="chance-day-high" title="The day's high above the open">
          {`high ${fmtPct(high)}`}
        </div>
      )}
    </>
  )
}

/**
 * The Price now cell: the live price over its change since today's 9:30 AM open (when Yahoo gave the open). Blank until
 * the first prices arrive and for a stock not asked; then "No live price" for a stock Yahoo didn't price, and "No
 * trades yet today" for a quote from before the list's day (before the open Yahoo still shows the last session).
 */
function PriceNow({ symbol, now }: { symbol: string; now: Now }) {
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
function Premarket({ p }: { p: ChancePick }) {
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

function Row({ p, place, order, now }: { p: ChancePick; place: number; order: ChanceOrder; now: Now | null }) {
  const mid = reachedLikelyHigh(p)
  // under the chance, where the pick sits in the other order
  const other = order === 'model' ? listedRankLine(p) : modelRankLine(p)
  return (
    <tr role="row" data-testid="chance-pick">
      <td role="cell" className="ch-rk num">
        {place}
      </td>
      <td role="cell" className="ch-stock">
        <Link className="sym" href={tickerHref(p.symbol, 'stock')}>
          {p.symbol}
        </Link>
        {p.name && <div className="sub ch-name">{p.name}</div>}
      </td>
      <td role="cell" className="ch-pre r" data-testid="chance-premarket">
        <K>Pre-market</K>
        <Premarket p={p} />
      </td>
      <td role="cell" className="ch-chance r">
        <K>Chance of +5%</K>
        <span className="num">{`${Math.round(p.chance * 100)}%`}</span>
        {other && (
          <div className="sub" data-testid={order === 'model' ? 'chance-listed-rank' : 'chance-model-rank'}>
            {other}
          </div>
        )}
      </td>
      <td role="cell" className="ch-high r">
        <K>Likely high</K>
        <span className="num">{fmtPct(p.highMidPct)}</span>
        {mid !== null && <div className="sub">{mid ? 'Reached it' : 'Below it'}</div>}
      </td>
      <td role="cell" className="ch-prev r">
        <K>Previous close</K>
        <span className="num">{fmtPrice(p.prevClose, 'USD')}</span>
        {p.prevChange !== null && <div className={`sub num ${toneOf(p.prevChange)}`}>{fmtPct(p.prevChange * 100)}</div>}
      </td>
      {now && (
        <td role="cell" className="ch-now r" data-testid="chance-now">
          <K>Price now</K>
          <PriceNow symbol={p.symbol} now={now} />
        </td>
      )}
      <td role="cell" className="ch-result r">
        <K>Result</K>
        <Result p={p} />
      </td>
    </tr>
  )
}

/** The faint "Top 3" / "Top 5" line between two rows: a reading aid, hidden from screen readers (each row says its rank). */
const Cut = ({ top, cols }: { top: number; cols: number }) => (
  <tr className="ch-cut" aria-hidden="true">
    <td colSpan={cols}>
      <div className="ch-cut-line">
        <span>{`Top ${top}`}</span>
      </div>
    </td>
  </tr>
)

/**
 * A morning's table: its top 10 by rank, with a line after ranks 3 and 5 when more rows follow, and with `now` (today's
 * list) a Price now column before the result. Where the table has less room than its columns need (styles/pages.css,
 * a container query) each row becomes a stacked block, each value under its label (K). The explicit roles keep the
 * table's semantics for screen readers once CSS turns its rows into grids.
 */
function PickTable({
  picks,
  order,
  labelledBy,
  now = null,
}: {
  picks: ChancePick[]
  order: ChanceOrder
  labelledBy: string
  now?: Now | null
}) {
  const rows = shownOf(picks, order)
  const last = rows.at(-1)?.place ?? 0
  const cols = now ? 8 : 7
  return (
    <div className="dt-scroll ch-scroll">
      <table role="table" className={`data-table ch-table${now ? ' ch-live' : ''}`} aria-labelledby={labelledBy}>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">#</th>
            <th role="columnheader">Stock</th>
            <th role="columnheader" className="r">
              Pre-market
            </th>
            <th role="columnheader" className="r">
              Chance of +5%
            </th>
            <th role="columnheader" className="r">
              Likely high
            </th>
            <th role="columnheader" className="r">
              Previous close
            </th>
            {now && (
              <th role="columnheader" className="r">
                Price now
              </th>
            )}
            <th role="columnheader" className="r">
              Result
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.flatMap(({ p, place }) => [
            <Row key={p.id} p={p} place={place} order={order} now={now} />,
            ...(CUTS.includes(place) && last > place ? [<Cut key={`cut-${place}`} top={place} cols={cols} />] : []),
          ])}
        </tbody>
      </table>
    </div>
  )
}

/** How the morning was ranked (lib/chance orderLine); in the model's order, always by its chance. */
const OrderLine = ({ picks, order }: { picks: ChancePick[]; order: ChanceOrder }) => (
  <p className="sub ch-order" data-testid="chance-order-line">
    {order === 'model' ? MODEL_TOP_LINE : orderLine(picks)}
  </p>
)

/**
 * The newest morning's list, a card: its day and the stake, how it was ranked, and the top 10 with each pick's
 * pre-market move (its own column: the list is ranked by it) over its price and time, the model's chance of
 * reaching +5% above the open over its rank of the 30 ("Model #4 of 30"), its likely high (and, once settled,
 * whether the high got there), the previous close and its move, and, once settled, what US$100 at the open did
 * (with how high the day went when it reached +5%). With `refresh` (the page passes the server action
 * `refreshChanceNow`), a Price now column and a Refresh button (owner 2026-12-07): each stock's live price and its
 * change since today's open, asked when the page opens, every minute in the list day's session while the tab is in
 * view (from the open when the page opened before it) and on Refresh, never stored (components/useLiveNow). With
 * `note`, the likely-high note follows (the page shows it once). With `order` 'model' (the Model top 10 page), the
 * top 10 is the model's own by chance, each with its place on +5% Chance ("Listed #9 of 30") under the chance.
 * Display only: nothing is ordered.
 */
export function ChanceList({
  day,
  picks,
  order = 'listed',
  refresh,
  note = false,
}: {
  day: string
  picks: ChancePick[]
  order?: ChanceOrder
  refresh?: RefreshNow
  note?: boolean
}) {
  const id = `chance-${day}-h`
  const { live, result, pending, ask, quotes, asked } = useLiveNow(
    refresh,
    shownOf(picks, order).map(({ p }) => p.symbol),
    day,
  )
  return (
    <section className="card card-pad enter" aria-labelledby={id} data-testid="chance-list">
      <div className="section-head ch-head">
        <h2 id={id}>{dayTitle(day)}</h2>
        <div className="ch-head-r">
          <span className="label">US$100 at the open each</span>
          {live && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-label={pending ? 'Refreshing live prices' : 'Refresh live prices'}
              disabled={pending}
              onClick={ask}
            >
              <RefreshCw className={pending ? 'sw-spin' : undefined} />
              Refresh
            </button>
          )}
        </div>
      </div>
      <OrderLine picks={picks} order={order} />
      {result && (
        <p className="sub ch-now-status" data-testid="chance-now-status" role="status">
          {nowStatus(result)}
        </p>
      )}
      <PickTable picks={picks} order={order} labelledBy={id} now={live ? { quotes, asked, day } : null} />
      {note && (
        <p className="sub ch-note" data-testid="chance-note">
          <Info aria-hidden />
          <span>{LIKELY_HIGH_NOTE}</span>
        </p>
      )}
    </section>
  )
}

/**
 * An earlier morning, folded (closed) to one line: its day, how many of its settled top 3 (in `order`) reached +5% and
 * their total after the estimated spread on US$100 each; open, its order line and the same table as the newest list.
 * Display only: nothing is ordered.
 */
export function ChanceFold({ day, picks, order = 'listed' }: { day: string; picks: ChancePick[]; order?: ChanceOrder }) {
  const id = `chance-${day}-h`
  const top = order === 'model' ? modelRecordOf(picks, 3) : recordOf(picks, 3)
  const line = topLine(top)
  return (
    <details className="ch-fold" data-testid="chance-earlier">
      <summary>
        <ChevronRight className="chev" aria-hidden />
        <span className="ch-fold-day" id={id}>
          {dayTitle(day)}
        </span>
        <span className="ch-fold-top">
          {line.lead}
          {line.count && <b>{line.count}</b>}
          {line.tail}
        </span>
        {top.settled > 0 && (
          <span className="ch-fold-net">
            <span className="ch-fold-lbl">after the spread </span>
            <span className={`num ${toneOf(top.dollarsNet)}`}>{usdSigned(top.dollarsNet)}</span>
          </span>
        )}
      </summary>
      <div className="ch-fold-body">
        <OrderLine picks={picks} order={order} />
        <PickTable picks={picks} order={order} labelledBy={id} />
      </div>
    </details>
  )
}
