'use client'

import { ChevronRight, RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { K, toneOf } from '@/components/ListCells'
import { CloseLine } from '@/components/extended/CloseLine'
import { StartPrice } from '@/components/extended/StartPrice'
import { useLiveNow, type RefreshNow } from '@/components/useLiveNow'
import {
  AH_LINE,
  AH_RESULT_LABEL,
  afterHoursOver,
  afterhoursNow,
  ahFootLine,
  ahResultCell,
  ahResultOf,
  ahTitle,
  ahWhyLines,
  likelyHighText,
  p0Cell,
  reachedLikelyHigh,
  type AhNight,
  type AhRow,
} from '@/lib/afterhours-forecast'
import { NONE_SCORED_LINE, PARTIAL_LINE, chanceText, inRecord, nightTally, scoredLabel, shownRows } from '@/lib/extended-forecast'
import { fmtPct, fmtPrice } from '@/lib/format'
import { nowStatus, type NowQuote } from '@/lib/spikes-now'
import { tickerHref } from '@/lib/ticker'

/** The live prices for the Price now column: the quotes, the symbols asked, whether after hours is over, the night's
 * day, and when the server answered (ISO). */
interface Now {
  quotes: Record<string, NowQuote>
  asked: Set<string>
  over: boolean
  day: string
  at: string
}

/**
 * A row's result from the 4:10 PM price (P0), its column's head naming P0, as Spike watch's: "Spiked" or "No spike",
 * over the high from P0 (its tooltip the high from T's close, as a broker shows it) and the 7:55 change; or why it has
 * none.
 */
function Result({ row }: { row: AhRow }) {
  const cell = ahResultCell(row)
  if (cell === null) return <span className="sub">{AH_RESULT_LABEL[ahResultOf(row).kind]}</span>
  return (
    <>
      <span className={cell.spiked ? 'num gain' : 'num'}>{cell.word}</span>
      {cell.high !== null && (
        <div className="sub num" title={cell.highTitle ?? undefined} data-testid="ah-result-high">
          {cell.high}
        </div>
      )}
      {cell.end !== null && cell.endChange !== null && (
        <div className={`sub num ${toneOf(cell.endChange)}`.trimEnd()} title="The last after-hours price against the 4:10 PM price">
          {cell.end}
        </div>
      )}
    </>
  )
}

/**
 * The Price now cell (lib/afterhours-forecast afterhoursNow): blank until the first prices arrive; "After hours over"
 * from 8:00 PM New York time (nothing asked of Yahoo); then the latest trade over its change from the close as a broker
 * shows it ("+12.0% after hours", components/extended/CloseLine) and its change from the 4:10 PM price, "No trade since
 * 4:10 PM", or "No live price" for a stock Yahoo didn't price.
 */
function PriceNow({ row, now }: { row: AhRow; now: Now }) {
  const cell = afterhoursNow(row, now.quotes[row.symbol], { asked: now.asked.has(row.symbol), over: now.over, day: now.day })
  switch (cell.kind) {
    case 'blank':
      return null
    case 'over':
      return <span className="sub">After hours over</span>
    case 'none':
      return <span className="sub">No live price</span>
    case 'no_trade_yet':
      return <span className="sub">No trade since 4:10 PM</span>
    case 'price':
      return (
        <>
          <span className="num">{fmtPrice(cell.price, 'USD')}</span>
          <CloseLine quote={now.quotes[row.symbol]} at={now.at} testId="ah-now-close" />
          <div className={`sub num ${toneOf(cell.change)}`.trimEnd()} title="Since the 4:10 PM price" data-testid="ah-now-since">
            {`${fmtPct(cell.change * 100)} since 4:10`}
          </div>
        </>
      )
  }
}

function Row({ row, now }: { row: AhRow; now: Now | null }) {
  const [why1, why2] = ahWhyLines(row)
  const reached = reachedLikelyHigh(row)
  return (
    <tr role="row" data-testid="ah-row">
      <td role="cell" className="ch-rk num">
        {row.chanceRank}
      </td>
      <td role="rowheader" className="ch-stock">
        <Link className="sym" href={tickerHref(row.symbol, 'stock')}>
          {row.symbol}
        </Link>
        {row.name && <div className="sub ch-name">{row.name}</div>}
      </td>
      <td role="cell" className="sw-why" data-testid="ah-why">
        <div className="sw-why1">{why1}</div>
        <div className="sub">{why2}</div>
      </td>
      {/* the chance sits where the lists' move does (ch-pre), beside the stock in the stacked layout */}
      <td role="cell" className="ch-pre r" data-testid="ah-chance">
        <K>Chance</K>
        <span className="num ch-move">{chanceText(row.chance)}</span>
      </td>
      {/* the likely high from P0, as +5% Chance's (components/chance/ChanceList); once settled, whether the high got to
          it */}
      <td role="cell" className="ch-high r" data-testid="ah-high">
        <K>Likely high</K>
        <span className={row.likelyHigh === null ? 'num sub' : 'num'}>{likelyHighText(row)}</span>
        {reached !== null && <div className="sub">{reached ? 'Reached it' : 'Below it'}</div>}
      </td>
      {/* P0 over its New York time (4:00, 4:05 or 4:10 PM) and its change from T's close: known from the build, so an
          open row shows it too */}
      <td role="cell" className="xf-start r" data-testid="ah-p0">
        <K>4:10 PM price</K>
        <StartPrice cell={p0Cell(row)} />
      </td>
      {now && (
        <td role="cell" className="ch-now r" data-testid="ah-now">
          <K>Price now</K>
          <PriceNow row={row} now={now} />
        </td>
      )}
      <td role="cell" className="ch-result r" data-testid="ah-result">
        <K>From 4:10 PM</K>
        <Result row={row} />
      </td>
    </tr>
  )
}

/**
 * A night's table: its 10 highest chances in chance-rank order, each with its likely high, the 4:10 PM price and the
 * result from it, with `now` (the newest night, while its stocks are not all settled) a Price now column between them.
 * The Pre-market forecast's markup and styles (components/extended/ForecastList): where it has less room than its
 * columns need, each row becomes a stacked block, each value under its label (K).
 */
function AfterhoursTable({ shown, labelledBy, now }: { shown: AhRow[]; labelledBy: string; now: Now | null }) {
  return (
    <div className="dt-scroll ch-scroll">
      <table role="table" className={`data-table ch-table sw-table xf-table ah-table${now ? ' ch-live' : ''}`} aria-labelledby={labelledBy}>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">#</th>
            <th role="columnheader">Stock</th>
            <th role="columnheader">Why</th>
            <th role="columnheader" className="r">
              Chance
            </th>
            <th role="columnheader" className="r">
              Likely high
            </th>
            <th role="columnheader" className="r">
              4:10 PM price
            </th>
            {now && (
              <th role="columnheader" className="r">
                Price now
              </th>
            )}
            <th role="columnheader" className="r">
              From 4:10 PM
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {shown.map((row) => (
            <Row key={row.symbol} row={row} now={now} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Under a night: that it scored nothing (when so), the quiet foot line with its built time and, on a partial night,
 * the partial line. */
function Foot({ night, shown }: { night: AhNight; shown: number }) {
  return (
    <>
      {shown === 0 && (
        <p className="sub sw-empty" data-testid="ah-none-scored">
          {NONE_SCORED_LINE}
        </p>
      )}
      <p className="sub sw-foot" data-testid="ah-foot">
        {ahFootLine(night)}
      </p>
      {night.partial && (
        <p className="sw-partial" data-testid="ah-partial">
          {PARTIAL_LINE}
        </p>
      )}
    </>
  )
}

/**
 * The newest night, the top of the After-hours forecast card: the day and its after-hours session, how many it shows of
 * those scored as of 4:10 PM, the line, the 10 highest chances (each stock's place, symbol and name; why: its day change
 * at 3:30 and after-hours move by 4:10, its 4:10 PM price and the prior session's dollar volume with its multiple of the
 * usual; the chance; the likely high from the 4:10 PM price and, once settled, whether the high reached it; the 4:10 PM
 * price and the result from it) and the foot line. While its stocks are not all settled, with `refresh` (the page
 * passes the server action `refreshAfterhoursNow`), a Price now column: each stock's latest trade and its change from
 * the 4:10 PM price, asked when the page opens, every minute to 8:00 PM New York time and on Refresh
 * (components/useLiveNow); from 8:00 PM "After hours over", with nothing asked of Yahoo and no Refresh. Display only:
 * nothing is ordered.
 */
export function AfterhoursNewest({ night, rows, refresh }: { night: AhNight; rows: AhRow[]; refresh?: RefreshNow }) {
  const shown = shownRows(rows)
  const open = shown.some((r) => r.status === 'open')
  const { live, result, pending, ask, quotes, asked } = useLiveNow(
    open ? refresh : undefined,
    shown.map((r) => r.symbol),
    night.day,
  )
  const at = new Date(result?.at ?? 0).toISOString()
  // from 8:00 PM on the night's day the action asks nothing of Yahoo; its answer's time says so
  const over = result !== null && afterHoursOver(at, night.day)
  return (
    <>
      <div className="section-head ch-head">
        <div className="xf-title">
          <div className="label" id="ah-kicker">
            After-hours forecast
          </div>
          <h2 id="ah-h">{ahTitle(night)}</h2>
        </div>
        <div className="ch-head-r">
          <span className="label" data-testid="ah-scored">
            {scoredLabel(night, shown.length)}
          </span>
          {live && !over && (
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
      <p className="sub ch-order" data-testid="ah-line">
        {AH_LINE}
      </p>
      {result && (
        <p className="sub ch-now-status" data-testid="ah-now-status" role="status">
          {over ? result.message : nowStatus(result)}
        </p>
      )}
      {shown.length > 0 && (
        <AfterhoursTable shown={shown} labelledBy="ah-h" now={live ? { quotes, asked, over, day: night.day, at } : null} />
      )}
      <Foot night={night} shown={shown.length} />
    </>
  )
}

/**
 * An earlier night, folded (closed) to one line: the day, how many of its 10 highest chances spiked and how many of its
 * movers at 3:30 did (lib/extended-forecast nightTally: "3 of 10 spiked · movers 2 of 10"), once it is in the record
 * (inRecord: none of those rows open); or that it is not settled yet, had nothing settled, or scored none. Open, the
 * same table without Price now, and its foot line.
 */
export function AfterhoursFold({ night, rows }: { night: AhNight; rows: AhRow[] }) {
  const id = `ah-${night.day}-h`
  const shown = shownRows(rows)
  const model = nightTally(rows, 'model')
  const movers = nightTally(rows, 'movers')
  return (
    <details className="ch-fold" data-testid="ah-earlier">
      <summary>
        <ChevronRight className="chev" aria-hidden />
        <span className="ch-fold-day" id={id}>
          {ahTitle(night)}
        </span>
        <span className="ch-fold-top">
          {shown.length === 0 ? (
            'None scored'
          ) : !inRecord(night, rows) ? (
            'Not settled yet'
          ) : model.names === 0 ? (
            'Nothing settled'
          ) : (
            <>
              <b>{model.spiked}</b>
              {` of ${model.names} spiked`}
              {movers.names > 0 && (
                <>
                  {' · movers '}
                  <b>{movers.spiked}</b>
                  {` of ${movers.names}`}
                </>
              )}
            </>
          )}
        </span>
      </summary>
      <div className="ch-fold-body">
        {shown.length > 0 && <AfterhoursTable shown={shown} labelledBy={id} now={null} />}
        <Foot night={night} shown={shown.length} />
      </div>
    </details>
  )
}
