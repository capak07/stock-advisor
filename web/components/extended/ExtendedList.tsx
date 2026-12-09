'use client'

import { ChevronRight, RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { K, dayTitle, toneOf } from '@/components/ListCells'
import { CloseLine } from '@/components/extended/CloseLine'
import { useLiveNow, type RefreshNow } from '@/components/useLiveNow'
import {
  EMPTY_LIST_LINE,
  PARTIAL_LINE,
  SESSION_LABEL,
  TOP,
  asOfLabel,
  baseLine,
  footLine,
  listTally,
  listable,
  listedLabel,
  moveSub,
  rankRows,
  slotsLine,
  type ExtendedDay,
  type ExtendedRow,
} from '@/lib/extended'
import { fmtPct, fmtPrice } from '@/lib/format'
import { nowStatus, type NowQuote } from '@/lib/spikes-now'
import { tickerHref } from '@/lib/ticker'

/** Today's live prices for the Price now column: the quotes and the symbols asked. */
interface Now {
  quotes: Record<string, NowQuote>
  asked: Set<string>
  /** When the prices were answered (ISO). */
  at: string
}

/** A list's heading: "Monday, Dec 7 · After hours". */
export const listTitle = (day: ExtendedDay): string => `${dayTitle(day.sessionDay)} · ${SESSION_LABEL[day.session]}`

/** A row's result on the next regular session, from the listing price: up 50%, up 30% or its close; or why it has none. */
function Result({ row }: { row: ExtendedRow }) {
  if (row.status === 'open') return <span className="sub">Not settled yet</span>
  if (row.status === 'void') return <span className="sub">Void: split</span>
  if (row.status === 'no_price' || row.closeChange === null) return <span className="sub">No price</span>
  const close = fmtPct(row.closeChange * 100)
  if (row.up50 || row.up30) {
    return (
      <>
        <span className="num gain">{row.up50 ? 'Up 50%' : 'Up 30%'}</span>
        <div className={`sub num ${toneOf(row.closeChange)}`.trimEnd()}>{`close ${close}`}</div>
      </>
    )
  }
  return (
    <>
      <span className={`num ${toneOf(row.closeChange)}`.trimEnd()}>{close}</span>
      {row.highChange !== null && <div className="sub num">{`high ${fmtPct(row.highChange * 100)}`}</div>}
    </>
  )
}

/** Five minutes in ms: a quote's `at` is its bar's start, the listing's `priceAt` its bar's end. */
const BAR_MS = 5 * 60_000

/**
 * The Price now cell: the latest trade (pre- and after-hours included) over its change from the close as a broker shows
 * it ("+39.2% after hours", components/extended/CloseLine) and its change since the listing price. Blank until the
 * first prices arrive and for a stock not asked; "No live price" for a stock Yahoo didn't price; "No trade since
 * listed" for a quote older than the listing price's bar (Yahoo's regular close, before the next pre-market trade),
 * which would otherwise read as a move.
 */
function PriceNow({ row, now }: { row: ExtendedRow; now: Now }) {
  if (!now.asked.has(row.symbol)) return null
  const quote = now.quotes[row.symbol]
  if (!quote) return <span className="sub">No live price</span>
  if (Date.parse(quote.at) < Date.parse(row.priceAt) - BAR_MS) return <span className="sub">No trade since listed</span>
  const since = row.price > 0 ? quote.price / row.price - 1 : null
  return (
    <>
      <span className="num">{fmtPrice(quote.price, 'USD')}</span>
      <CloseLine quote={quote} at={now.at} testId="ext-now-close" />
      {since !== null && (
        <div className={`sub num ${toneOf(since)}`.trimEnd()} title="Since the listing price" data-testid="ext-now-since">
          {`${fmtPct(since * 100)} since listed`}
        </div>
      )}
    </>
  )
}

function Row({ row, place, now }: { row: ExtendedRow; place: number; now: Now | null }) {
  return (
    <tr role="row" data-testid="ext-row">
      <td role="cell" className="ch-rk num">
        {place}
      </td>
      <td role="rowheader" className="ch-stock">
        <Link className="sym" href={tickerHref(row.symbol, 'stock')}>
          {row.symbol}
        </Link>
        {row.name && <div className="sub ch-name">{row.name}</div>}
      </td>
      <td role="cell" className="sw-why" data-testid="ext-why">
        <div className="sw-why1">
          <b>{SESSION_LABEL[row.session]}</b>
          {` · ${slotsLine(row)}`}
        </div>
        <div className="sub">{baseLine(row)}</div>
      </td>
      <td role="cell" className="ch-pre r" data-testid="ext-move">
        <K>Move</K>
        <span className={`num ch-move ${toneOf(row.move)}`.trimEnd()}>{fmtPct(row.move * 100)}</span>
        <div className="sub num">{moveSub(row)}</div>
      </td>
      {now && (
        <td role="cell" className="ch-now r" data-testid="ext-now">
          <K>Price now</K>
          <PriceNow row={row} now={now} />
        </td>
      )}
      <td role="cell" className="ch-result r" data-testid="ext-result">
        <K>Result</K>
        <Result row={row} />
      </td>
    </tr>
  )
}

/**
 * A list's table: its top 10 in rank order (biggest move first), with `now` (the newest list) a Price now column before
 * the result. Spike watch's markup and styles (styles/pages.css `.ch-table.sw-table`): where it has less room than its
 * columns need, each row becomes a stacked block, each value under its label (K); the explicit roles keep the table's
 * semantics for screen readers once CSS turns its rows into grids.
 */
function ExtendedTable({ shown, labelledBy, now }: { shown: ExtendedRow[]; labelledBy: string; now: Now | null }) {
  return (
    <div className="dt-scroll ch-scroll">
      <table role="table" className={`data-table ch-table sw-table${now ? ' ch-live' : ''}`} aria-labelledby={labelledBy}>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">#</th>
            <th role="columnheader">Stock</th>
            <th role="columnheader">Why listed</th>
            <th role="columnheader" className="r">
              Move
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
          {shown.map((row, i) => (
            <Row key={row.symbol} row={row} place={i + 1} now={now} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Under a list: that nothing matched (when so; one whose matched stocks were all dropped for a split says so in the
 * foot line), the quiet foot line and, on a partial list, the amber partial line. */
function Foot({ day, shown }: { day: ExtendedDay; shown: number }) {
  return (
    <>
      {day.matched === 0 && (
        <p className="sub sw-empty" data-testid="ext-empty-list">
          {EMPTY_LIST_LINE}
        </p>
      )}
      <p className="sub sw-foot" data-testid="ext-foot">
        {footLine(day, shown)}
      </p>
      {day.partial && (
        <p className="sw-partial" data-testid="ext-partial">
          {PARTIAL_LINE}
        </p>
      )}
    </>
  )
}

const idOf = (day: ExtendedDay) => `ext-${day.sessionDay}-${day.session}-h`

/**
 * The newest list, a card, laid out as Spike watch's (owner 2026-12-07: "it should follow the same layout"): its day
 * and session, its time and how many of the matched it shows, then each stock's place, symbol and name, why it is
 * listed (the session and its five-minute bars traded, over the last regular session's close, change and dollar
 * volume), its move over the listing price and time, and its result on the next regular session; under it the foot
 * line. With `refresh` (the page passes the server action `refreshExtendedNow`), a Price now column and a Refresh
 * button: each stock's latest trade and its change since the listing price, asked when the page opens, every minute
 * from 4:00 AM to 8:00 PM New York time on weekdays while the list is live and on Refresh, never stored
 * (components/useLiveNow). Display only: nothing is ordered.
 */
export function ExtendedList({ day, rows, refresh }: { day: ExtendedDay; rows: ExtendedRow[]; refresh?: RefreshNow }) {
  const id = idOf(day)
  const shown = rankRows(rows).slice(0, TOP)
  const { live, result, pending, ask, quotes, asked } = useLiveNow(
    refresh,
    shown.map((r) => r.symbol),
    day.resultDay,
  )
  return (
    <section className="card card-pad enter" aria-labelledby={id} data-testid="ext-list">
      <div className="section-head ch-head">
        <h2 id={id}>{listTitle(day)}</h2>
        <div className="ch-head-r">
          <span className="label" data-testid="ext-listed">
            {shown.length > 0 ? `${listedLabel(shown.length, listable(day))} · ${asOfLabel(day)}` : asOfLabel(day)}
          </span>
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
      {result && (
        <p className="sub ch-now-status" data-testid="ext-now-status" role="status">
          {nowStatus(result)}
        </p>
      )}
      {shown.length > 0 && <ExtendedTable shown={shown} labelledBy={id} now={live ? { quotes, asked, at: new Date(result?.at ?? 0).toISOString() } : null} />}
      <Foot day={day} shown={shown.length} />
    </section>
  )
}

/**
 * An earlier list, folded (closed) to one line, as Spike watch's earlier mornings: its day and session, how many of its
 * settled top 10 rose 30% and 50% or more, and their median close against the listing price (lib/extended listTally);
 * or that it is not settled yet, had nothing settled, matched no stock, or listed none (all dropped for a split). Open, the same table as the newest list
 * without Price now, and its foot line. Display only: nothing is ordered.
 */
export function ExtendedFold({ day, rows }: { day: ExtendedDay; rows: ExtendedRow[] }) {
  const id = idOf(day)
  const shown = rankRows(rows).slice(0, TOP)
  const tally = listTally(rows)
  return (
    <details className="ch-fold" data-testid="ext-earlier">
      <summary>
        <ChevronRight className="chev" aria-hidden />
        <span className="ch-fold-day" id={id}>
          {listTitle(day)}
        </span>
        <span className="ch-fold-top">
          {shown.length === 0 ? (
            day.matched === 0 ? 'None matched' : 'None listed'
          ) : day.settledAt === null ? (
            'Not settled yet'
          ) : tally.settled === 0 ? (
            'Nothing settled'
          ) : (
            <>
              <b>{tally.up30}</b>
              {' up 30%+ · '}
              <b>{tally.up50}</b>
              {' up 50%+'}
            </>
          )}
        </span>
        {day.settledAt !== null && tally.medianClose !== null && (
          <span className="ch-fold-net">
            <span className="ch-fold-lbl">median close </span>
            <span className={`num ${toneOf(tally.medianClose)}`.trimEnd()}>{fmtPct(tally.medianClose * 100)}</span>
          </span>
        )}
      </summary>
      <div className="ch-fold-body">
        {shown.length > 0 && <ExtendedTable shown={shown} labelledBy={id} now={null} />}
        <Foot day={day} shown={shown.length} />
      </div>
    </details>
  )
}
