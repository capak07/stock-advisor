'use client'

import { ChevronRight, RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { K, Premarket, PriceNow, dayTitle, toneOf, type NowPrices } from '@/components/ListCells'
import { useLiveNow, type RefreshNow } from '@/components/useLiveNow'
import { fmtPct } from '@/lib/format'
import {
  EMPTY_DAY_LINE,
  PARTIAL_LINE,
  RANK_NOTE,
  TOP,
  UNRANKED_NOTE,
  footLine,
  hasPremarketMove,
  heatLine,
  listedLabel,
  lookupFailed,
  morningTally,
  rankRows,
  shrankLine,
  type SpikeDay,
  type SpikeRow,
} from '@/lib/spikes'
import { nowStatus } from '@/lib/spikes-now'
import { tickerHref } from '@/lib/ticker'

/** A row's result from the listing day's open: doubled, up 50% or its close from the open; or why it has none. */
function Result({ row }: { row: SpikeRow }) {
  if (row.status === 'open') return <span className="sub">Not settled yet</span>
  if (row.status === 'void') return <span className="sub">Void: split</span>
  if (row.status === 'no_price' || row.closeChange === null) return <span className="sub">No price</span>
  const close = fmtPct(row.closeChange * 100)
  if (row.doubled || row.up50) {
    return (
      <>
        <span className="num gain">{row.doubled ? 'Doubled' : 'Up 50%'}</span>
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

/**
 * Why listed, two lines (owner 2026-12-07): the list and what shrank the stock's tradable shares (a List A row's split,
 * a List F row's float, marked "saved" for a saved reading, its dollar value in the tooltip); then the heat, muted.
 */
function Why({ row }: { row: SpikeRow }) {
  const line = shrankLine(row)
  return (
    <>
      <div className="sw-why1">
        <b>{line.list}</b>
        {line.split && ` · ${line.split}`}
        {line.float && (
          <>
            {' · '}
            <span title={line.floatValue ? `Float value ${line.floatValue} at yesterday's close` : undefined}>{line.float}</span>
            {line.saved && <span className="sw-saved"> saved</span>}
          </>
        )}
      </div>
      <div className="sub">{heatLine(row)}</div>
    </>
  )
}

function Row({ row, place, now }: { row: SpikeRow; place: number; now: NowPrices | null }) {
  return (
    <tr role="row" data-testid="spike-row">
      <td role="cell" className="ch-rk num">
        {place}
      </td>
      <td role="rowheader" className="ch-stock">
        <Link className="sym" href={tickerHref(row.symbol, 'stock')}>
          {row.symbol}
        </Link>
        {row.name && <div className="sub ch-name">{row.name}</div>}
      </td>
      <td role="cell" className="sw-why" data-testid="spike-why">
        <Why row={row} />
      </td>
      <td role="cell" className="ch-pre r" data-testid="spike-premarket">
        <K>Pre-market</K>
        <Premarket p={row} />
      </td>
      {now && (
        <td role="cell" className="ch-now r" data-testid="spike-now">
          <K>Price now</K>
          <PriceNow symbol={row.symbol} now={now} />
        </td>
      )}
      <td role="cell" className="ch-result r">
        <K>From the open</K>
        <Result row={row} />
      </td>
    </tr>
  )
}

/**
 * A morning's table: its shown stocks in rank order, with `now` (today's list) a Price now column before the result.
 * It shares +5% Chance's list styles (styles/pages.css, `.ch-table`); where it has less room than its columns need,
 * each row becomes a stacked block (a container query), each value under its label (K). The explicit roles keep the
 * table's semantics for screen readers once CSS turns its rows into grids.
 */
function SpikeTable({ shown, labelledBy, now }: { shown: SpikeRow[]; labelledBy: string; now: NowPrices | null }) {
  return (
    <div className="dt-scroll ch-scroll">
      <table role="table" className={`data-table ch-table sw-table${now ? ' ch-live' : ''}`} aria-labelledby={labelledBy}>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">#</th>
            <th role="columnheader">Stock</th>
            <th role="columnheader">Why listed</th>
            <th role="columnheader" className="r">
              Pre-market
            </th>
            {now && (
              <th role="columnheader" className="r">
                Price now
              </th>
            )}
            <th role="columnheader" className="r">
              From the open
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {shown.map((row, i) => (
            <Row key={`${row.day}-${row.symbol}`} row={row} place={i + 1} now={now} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * A morning's list, worked out once: the top `TOP` by `rankRows`, whether any stock had a pre-market move (else the
 * list keeps the usual order), the order note (with `note`, today's list, that it is ranked or keeps the usual order;
 * without, only the latter: Review Focus 1) and, on a ranked list, how many stocks the pre-market lookup failed for
 * (`lookupFailed`; stocks with no pre-market trades are not counted), since those were never ranked.
 */
function morningOf(rows: SpikeRow[], note: boolean) {
  const shown = rankRows(rows).slice(0, TOP)
  const ranked = rows.some(hasPremarketMove)
  return {
    shown,
    orderNote: shown.length === 0 ? null : ranked ? (note ? RANK_NOTE : null) : UNRANKED_NOTE,
    unpriced: ranked ? rows.filter(lookupFailed).length : 0,
  }
}

const OrderNote = ({ text }: { text: string | null }) =>
  text === null ? null : (
    <p className="sub ch-order" data-testid="spike-order-note">
      {text}
    </p>
  )

/**
 * Under a list: one quiet line (lib/spikes footLine: how many more matched, the float coverage, the unpriced count);
 * on a partial morning, that List F is partial, with its amber dot; a morning that listed nothing says so above it
 * (unless it was partial: then List F could not be checked, and the partial line says that instead).
 */
function Foot({ day, rows, shown, unpriced }: { day: SpikeDay; rows: SpikeRow[]; shown: number; unpriced: number }) {
  return (
    <>
      {rows.length === 0 && !day.floatPartial && (
        <p className="sub sw-empty" data-testid="spike-empty-day">
          {EMPTY_DAY_LINE}
        </p>
      )}
      <p className="sub sw-foot" data-testid="spike-foot">
        {footLine(day, rows.length - shown, unpriced, rows.length)}
      </p>
      {day.floatPartial && (
        <p className="sw-partial" data-testid="spike-partial-day">
          {PARTIAL_LINE}
        </p>
      )}
    </>
  )
}

/**
 * The newest morning's list, a card (owner 2026-12-07: "show clear list and the price now column to be simple like
 * the 5% chance and model top 10 pages"): its day, how many of the listed it shows, the order note, then each stock's
 * place, symbol and name, why it is listed (lib/spikes shrankLine over heatLine), the 8:20 pre-market move over its
 * price and time, and its result from the listing day's open (owner 2026-12-08); under it the foot line. With
 * `refresh` (the page passes the server action `refreshSpikeNow`), a Price now column and a Refresh button: each stock's live price and its change since today's
 * open, asked when the page opens, every minute in the list day's session while the tab is in view (from the open when
 * the page opened before it) and on Refresh, never stored (components/useLiveNow); only the stocks shown are asked.
 * Display only: nothing is ordered.
 */
export function SpikeList({
  day,
  rows,
  refresh,
  note = false,
}: {
  day: SpikeDay
  rows: SpikeRow[]
  refresh?: RefreshNow
  note?: boolean
}) {
  const id = `spike-${day.day}-h`
  const { shown, orderNote, unpriced } = morningOf(rows, note)
  const { live, result, pending, ask, quotes, asked } = useLiveNow(
    refresh,
    shown.map((r) => r.symbol),
    day.day,
  )

  return (
    <section className="card card-pad enter" aria-labelledby={id} data-testid="spike-list">
      <div className="section-head ch-head">
        <h2 id={id}>{dayTitle(day.day)}</h2>
        <div className="ch-head-r">
          {rows.length > 0 && <span className="label">{listedLabel(shown.length, rows.length)}</span>}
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
      <OrderNote text={orderNote} />
      {result && (
        <p className="sub ch-now-status" data-testid="spike-now-status" role="status">
          {nowStatus(result)}
        </p>
      )}
      {shown.length > 0 && <SpikeTable shown={shown} labelledBy={id} now={live ? { quotes, asked, day: day.day } : null} />}
      <Foot day={day} rows={rows} shown={shown.length} unpriced={unpriced} />
    </section>
  )
}

/**
 * An earlier morning, folded (closed) to one line (owner 2026-12-07): its day, how many of its settled top 10 doubled
 * and rose 50% or more from the open, and their median close from the open (lib/spikes morningTally); or that it is
 * not settled yet, had nothing settled, or listed no stock (on a partial morning, that List F could not be checked).
 * Open, the order note when it kept the usual order, the same table as the newest list without Price now, and its foot
 * line. Display only: nothing is ordered.
 */
export function SpikeFold({ day, rows }: { day: SpikeDay; rows: SpikeRow[] }) {
  const id = `spike-${day.day}-h`
  const { shown, orderNote, unpriced } = morningOf(rows, false)
  const tally = morningTally(rows)
  return (
    <details className="ch-fold" data-testid="spike-earlier">
      <summary>
        <ChevronRight className="chev" aria-hidden />
        <span className="ch-fold-day" id={id}>
          {dayTitle(day.day)}
        </span>
        <span className="ch-fold-top">
          {rows.length === 0 ? (
            day.floatPartial ? (
              'None listed · List F partial'
            ) : (
              'No stock matched'
            )
          ) : day.settledAt === null ? (
            'Not settled yet'
          ) : tally.settled === 0 ? (
            'Nothing settled'
          ) : (
            <>
              <b>{tally.doubled}</b>
              {' doubled · '}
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
        <OrderNote text={orderNote} />
        {shown.length > 0 && <SpikeTable shown={shown} labelledBy={id} now={null} />}
        <Foot day={day} rows={rows} shown={shown.length} unpriced={unpriced} />
      </div>
    </details>
  )
}
