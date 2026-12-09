'use client'

import { ChevronRight, RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { K, toneOf } from '@/components/ListCells'
import { CloseLine } from '@/components/extended/CloseLine'
import { StartPrice } from '@/components/extended/StartPrice'
import { useLiveNow, type RefreshNow } from '@/components/useLiveNow'
import {
  FORECAST_LINE,
  NONE_SCORED_LINE,
  PARTIAL_LINE,
  RESULT_LABEL,
  afterHoursLine,
  chanceText,
  closeLine,
  firstTradeCell,
  footLine,
  forecastNow,
  forecastTitle,
  inRecord,
  nightTally,
  resultCell,
  resultOf,
  scoredLabel,
  shownRows,
  type ForecastNight,
  type ForecastRow,
} from '@/lib/extended-forecast'
import { fmtPct, fmtPrice } from '@/lib/format'
import { nowStatus, type NowQuote } from '@/lib/spikes-now'
import { tickerHref } from '@/lib/ticker'

/** The live prices for the Price now column: the quotes, the symbols asked, whether they wait for 4:00 AM, the day,
 * and when the server answered (ISO). */
interface Now {
  quotes: Record<string, NowQuote>
  asked: Set<string>
  waiting: boolean
  resultDay: string
  at: string
}

/**
 * The First trade cell (components/extended/StartPrice): the first pre-market trade (R) over its New York time and its
 * change from T's close; a muted dash until R is stored (it is, once settled).
 */
function FirstTrade({ row }: { row: ForecastRow }) {
  const cell = firstTradeCell(row)
  return cell === null ? <span className="num sub">–</span> : <StartPrice cell={cell} />
}

/**
 * A row's result from the first pre-market trade (R), its column's head naming R, as Spike watch's: "Spiked" or "No
 * spike", over the high from R (its tooltip the high from T's close, as a broker shows it) and the 9:25 change; or why
 * it has none.
 */
function Result({ row }: { row: ForecastRow }) {
  const cell = resultCell(row)
  if (cell === null) return <span className="sub">{RESULT_LABEL[resultOf(row).kind]}</span>
  return (
    <>
      <span className={cell.spiked ? 'num gain' : 'num'}>{cell.word}</span>
      {cell.high !== null && (
        <div className="sub num" title={cell.highTitle ?? undefined} data-testid="xf-result-high">
          {cell.high}
        </div>
      )}
      {cell.end !== null && cell.endChange !== null && (
        <div className={`sub num ${toneOf(cell.endChange)}`.trimEnd()} title="The last pre-market price against the first pre-market trade">
          {cell.end}
        </div>
      )}
    </>
  )
}

/**
 * The Price now cell (lib/extended-forecast forecastNow): blank until the first prices arrive; a dash before 4:00 AM on
 * the result day; then the latest trade over its change from the close as a broker shows it ("+8.0% pre-market",
 * components/extended/CloseLine) and its change from the first pre-market trade when that is known, "No pre-market
 * trade yet" ("No pre-market trade" from 9:30 AM), or "No live price" for a stock Yahoo didn't price.
 */
function PriceNow({ row, now }: { row: ForecastRow; now: Now }) {
  const cell = forecastNow(row, now.quotes[row.symbol], {
    asked: now.asked.has(row.symbol),
    waiting: now.waiting,
    resultDay: now.resultDay,
    at: now.at,
  })
  switch (cell.kind) {
    case 'blank':
      return null
    case 'wait':
      return (
        <span className="num sub">
          <span aria-hidden="true">—</span>
          <span className="sr-only">From 4:00 AM</span>
        </span>
      )
    case 'none':
      return <span className="sub">No live price</span>
    case 'no_trade_yet':
      return <span className="sub">No pre-market trade yet</span>
    case 'no_trade':
      return <span className="sub">No pre-market trade</span>
    case 'price':
      return (
        <>
          <span className="num">{fmtPrice(cell.price, 'USD')}</span>
          <CloseLine quote={now.quotes[row.symbol]} at={now.at} testId="xf-now-close" />
          {cell.change !== null && (
            <div className={`sub num ${toneOf(cell.change)}`.trimEnd()} title="Since the first pre-market trade" data-testid="xf-now-since">
              {`${fmtPct(cell.change * 100)} since first trade`}
            </div>
          )}
        </>
      )
  }
}

function Row({ row, now }: { row: ForecastRow; now: Now | null }) {
  return (
    <tr role="row" data-testid="xf-row">
      <td role="cell" className="ch-rk num">
        {row.chanceRank}
      </td>
      <td role="rowheader" className="ch-stock">
        <Link className="sym" href={tickerHref(row.symbol, 'stock')}>
          {row.symbol}
        </Link>
        {row.name && <div className="sub ch-name">{row.name}</div>}
      </td>
      <td role="cell" className="sw-why" data-testid="xf-why">
        <div className="sw-why1">
          <b>After hours</b>
          {` · ${afterHoursLine(row)}`}
        </div>
        <div className="sub">{closeLine(row)}</div>
      </td>
      {/* the chance sits where the lists' move does (ch-pre), beside the stock in the stacked layout */}
      <td role="cell" className="ch-pre r" data-testid="xf-chance">
        <K>Chance</K>
        <span className="num ch-move">{chanceText(row.chance)}</span>
      </td>
      <td role="cell" className="xf-start r" data-testid="xf-first">
        <K>First trade</K>
        <FirstTrade row={row} />
      </td>
      {now && (
        <td role="cell" className="ch-now r" data-testid="xf-now">
          <K>Price now</K>
          <PriceNow row={row} now={now} />
        </td>
      )}
      <td role="cell" className="ch-result r" data-testid="xf-result">
        <K>From the first trade</K>
        <Result row={row} />
      </td>
    </tr>
  )
}

/**
 * A night's table: its 10 highest chances in chance-rank order, the first pre-market trade and the result from it,
 * with `now` (the newest night, while its stocks are not all settled) a Price now column between them. The lists'
 * markup and styles (styles/pages.css `.ch-table.sw-table`, `.xf-table` for the start column): where it has less room
 * than its columns need, each row becomes a stacked block, each value under its label (K).
 */
function ForecastTable({ shown, labelledBy, now }: { shown: ForecastRow[]; labelledBy: string; now: Now | null }) {
  return (
    <div className="dt-scroll ch-scroll">
      <table role="table" className={`data-table ch-table sw-table xf-table${now ? ' ch-live' : ''}`} aria-labelledby={labelledBy}>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">#</th>
            <th role="columnheader">Stock</th>
            <th role="columnheader">Why</th>
            <th role="columnheader" className="r">
              Chance
            </th>
            <th role="columnheader" className="r">
              First trade
            </th>
            {now && (
              <th role="columnheader" className="r">
                Price now
              </th>
            )}
            <th role="columnheader" className="r">
              From the first trade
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

/** Under a night: that it scored nothing (when so), the quiet foot line and, on a partial night, the partial line. */
function Foot({ night, shown }: { night: ForecastNight; shown: number }) {
  return (
    <>
      {shown === 0 && (
        <p className="sub sw-empty" data-testid="xf-none-scored">
          {NONE_SCORED_LINE}
        </p>
      )}
      <p className="sub sw-foot" data-testid="xf-foot">
        {footLine(night)}
      </p>
      {night.partial && (
        <p className="sw-partial" data-testid="xf-partial">
          {PARTIAL_LINE}
        </p>
      )}
    </>
  )
}

/**
 * The newest night, the top of the Pre-market forecast card: the night and the morning it is for, how many it shows of
 * those scored and its time, the line, the 10 highest chances (each stock's place, symbol and name, why: its
 * after-hours move and bars traded over T's close, day change and dollar volume with its multiple of the usual; the
 * chance; the first pre-market trade and the result from it) and the foot line. While its stocks are not all settled,
 * with `refresh` (the page passes the server action `refreshForecastNow`), a Price now column: from 4:00 AM New York
 * time on the result day each stock's latest trade and its change from the first pre-market trade, asked when the page
 * opens, every minute to 8:00 PM and on Refresh (components/useLiveNow); before 4:00 AM a dash and the time it starts.
 * Display only: nothing is ordered.
 */
export function ForecastNewest({ night, rows, refresh }: { night: ForecastNight; rows: ForecastRow[]; refresh?: RefreshNow }) {
  const shown = shownRows(rows)
  const open = shown.some((r) => r.status === 'open')
  const { live, result, pending, ask, quotes, asked } = useLiveNow(
    open ? refresh : undefined,
    shown.map((r) => r.symbol),
    night.resultDay,
  )
  // the action asks nothing of Yahoo before 4:00 AM on the result day; it says so with 'early'
  const waiting = result?.updates === 'early'
  return (
    <>
      <div className="section-head ch-head">
        <div className="xf-title">
          <div className="label" id="xf-kicker">
            Pre-market forecast
          </div>
          <h2 id="xf-h">{forecastTitle(night)}</h2>
        </div>
        <div className="ch-head-r">
          <span className="label" data-testid="xf-scored">
            {scoredLabel(night, shown.length)}
          </span>
          {live && !waiting && (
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
      <p className="sub ch-order" data-testid="xf-line">
        {FORECAST_LINE}
      </p>
      {result && (
        <p className="sub ch-now-status" data-testid="xf-now-status" role="status">
          {waiting ? result.message : nowStatus(result)}
        </p>
      )}
      {shown.length > 0 && (
        <ForecastTable
          shown={shown}
          labelledBy="xf-h"
          now={live ? { quotes, asked, waiting, resultDay: night.resultDay, at: new Date(result?.at ?? 0).toISOString() } : null}
        />
      )}
      <Foot night={night} shown={shown.length} />
    </>
  )
}

/**
 * An earlier night, folded (closed) to one line: the night and its morning, how many of its 10 highest chances spiked
 * and how many of its movers did (lib/extended-forecast nightTally: "3 of 10 spiked · movers 2 of 10"), once it is in
 * the record (inRecord: none of those rows open); or that it is not settled yet, had nothing settled, or scored none.
 * Open, the same table without Price now, and its foot line.
 */
export function ForecastFold({ night, rows }: { night: ForecastNight; rows: ForecastRow[] }) {
  const id = `xf-${night.day}-h`
  const shown = shownRows(rows)
  const model = nightTally(rows, 'model')
  const movers = nightTally(rows, 'movers')
  return (
    <details className="ch-fold" data-testid="xf-earlier">
      <summary>
        <ChevronRight className="chev" aria-hidden />
        <span className="ch-fold-day" id={id}>
          {forecastTitle(night)}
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
        {shown.length > 0 && <ForecastTable shown={shown} labelledBy={id} now={null} />}
        <Foot night={night} shown={shown.length} />
      </div>
    </details>
  )
}
