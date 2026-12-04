'use client'

import { RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { useState, useTransition } from 'react'
import { etClock } from '@/lib/daytrade'
import { shortDay } from '@/lib/dates'
import { fmtPct, fmtPrice } from '@/lib/format'
import { premarketLine } from '@/lib/premarket'
import {
  EMPTY_DAY_LINE,
  ORDER_NOTE,
  PARTIAL_LINE,
  coverageLine,
  listMark,
  orderRows,
  reasonsLine,
  type SpikeDay,
  type SpikeRow,
} from '@/lib/spikes'
import { askedSymbols, tradedSince, type NowQuote, type NowResult } from '@/lib/spikes-now'
import { tickerHref } from '@/lib/ticker'

const toneOf = (value: number) => (value > 0 ? 'gain' : value < 0 ? 'loss' : '')

/** "Thursday, Dec 3" */
const dayTitle = (day: string) =>
  `${new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'UTC' })}, ${shortDay(day)}`

/** A row's next-day result: doubled, up 50% or its close against J's close; or why it has none. */
function Result({ row }: { row: SpikeRow }) {
  if (row.status === 'open') return <span className="sub">Not settled yet</span>
  if (row.status === 'void') return <span className="sub">Void: split</span>
  if (row.status === 'no_price' || row.closeChange === null) return <span className="sub">No price</span>
  const close = fmtPct(row.closeChange * 100)
  if (row.doubled || row.up50) {
    return (
      <>
        <span className="num gain">{row.doubled ? 'Doubled' : 'Up 50%'}</span>
        <div className={`sub num ${toneOf(row.closeChange)}`}>{`close ${close}`}</div>
      </>
    )
  }
  return (
    <>
      <span className={`num ${toneOf(row.closeChange)}`}>{close}</span>
      {row.highChange !== null && <div className="sub num">{`high ${fmtPct(row.highChange * 100)}`}</div>}
    </>
  )
}

/**
 * The Now cell: the live price, its change from J's close and the day's high so far. Blank until the list's Refresh
 * is pressed and the stock was asked (`asked`: the first 60 in list order); then "No live price" for a stock Yahoo
 * didn't price, and "No trades yet today" for a quote from before the list's `day` (before the open Yahoo still shows
 * the last session, Ruling R12).
 */
export function NowCell({ row, day, quote, asked }: { row: SpikeRow; day: string; quote: NowQuote | undefined; asked: boolean }) {
  if (!quote || !asked) {
    return (
      <td className="r" data-testid="spike-now">
        {asked ? <span className="sub">No live price</span> : null}
      </td>
    )
  }
  if (!tradedSince(quote, day)) {
    return (
      <td className="r" data-testid="spike-now">
        <span className="sub">No trades yet today</span>
      </td>
    )
  }
  const change = row.jClose !== null && row.jClose > 0 ? quote.price / row.jClose - 1 : null
  return (
    <td className="r" data-testid="spike-now">
      <span className="num">{fmtPrice(quote.price, 'USD')}</span>
      {change !== null && <div className={`sub num ${toneOf(change)}`}>{fmtPct(change * 100)}</div>}
      {quote.dayHigh !== null && <div className="sub num">{`high ${fmtPrice(quote.dayHigh, 'USD')}`}</div>}
    </td>
  )
}

function Row({ row, day, now }: { row: SpikeRow; day: string; now: { quotes: Record<string, NowQuote>; asked: Set<string> } | null }) {
  const premarket = premarketLine(row)
  const premarketTone = row.premarketStatus === 'priced' && row.premarketMove !== null ? toneOf(row.premarketMove) : ''
  return (
    <tr data-testid="spike-row">
      <td>
        <Link className="sym" href={tickerHref(row.symbol, 'stock')}>
          {row.symbol}
        </Link>
        {row.name && <div className="sub">{row.name}</div>}
      </td>
      <td>
        <span className="pill">{listMark(row)}</span>
      </td>
      <td className="dt-wrap sw-why">
        {row.jClose !== null && <span className="num">{`Close ${fmtPrice(row.jClose, 'USD')}`}</span>}
        <div className="sub">{reasonsLine(row)}</div>
      </td>
      <td className="r">
        {premarket ? <span className={`sub num ${premarketTone}`}>{premarket}</span> : <span className="sub">—</span>}
      </td>
      {now && <NowCell row={row} day={day} quote={now.quotes[row.symbol]} asked={now.asked.has(row.symbol)} />}
      <td className="r">
        <Result row={row} />
      </td>
    </tr>
  )
}

/**
 * One morning's list, in the display order (`orderRows`: both lists first, then the smallest float; not a ranking):
 * each stock's symbol and name, its list, why it is listed (J's close, the changes, volume, the split and the
 * float), the 8:20 pre-market reading and its next-day result. Under it, the day's float coverage and, on a partial
 * morning, that List F is partial; with `note`, that the order is not a ranking. A morning that listed nothing says
 * so (unless it was partial: then List F could not be checked, and the page says that instead, Review Focus 1).
 *
 * With `refresh` (the page passes the server action `refreshSpikeNow`, Ruling R3), a Now column and a Refresh button:
 * the live price, its change from J's close and the day's high so far, fetched on demand and never stored; the first
 * 60 stocks in list order are asked, and a quote from before the list's day has no trades yet today. Display only:
 * nothing is ordered.
 */
export function SpikeList({
  day,
  rows,
  refresh,
  note = false,
}: {
  day: SpikeDay
  rows: SpikeRow[]
  refresh?: (symbols: string[], day: string) => Promise<NowResult>
  note?: boolean
}) {
  const id = `spike-${day.day}-h`
  const ordered = orderRows(rows)
  const [result, setResult] = useState<NowResult | null>(null)
  const [pending, start] = useTransition()
  const live = refresh !== undefined && ordered.length > 0
  const ask = () =>
    start(async () => {
      if (!refresh) return
      let next: NowResult
      try {
        next = await refresh(ordered.map((r) => r.symbol), day.day)
      } catch {
        // the action itself failed (the network, the server): say so and keep the prices already shown
        next = { ok: false, message: 'Live prices could not load.', quotes: result?.quotes ?? {}, at: Date.now() }
      }
      start(() => setResult(next))
    })
  const now = live
    ? { quotes: result?.quotes ?? {}, asked: new Set(result !== null ? askedSymbols(ordered.map((r) => r.symbol)) : []) }
    : null

  return (
    <section className="card card-pad enter" aria-labelledby={id} data-testid="spike-list">
      <div className="section-head" style={{ marginBottom: 4 }}>
        <h2 id={id}>{dayTitle(day.day)}</h2>
        {live ? (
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
        ) : (
          <span className="label">{`${day.listed} listed`}</span>
        )}
      </div>
      {result && (
        <p className="sub" style={{ margin: '0 0 8px' }} data-testid="spike-now-status" role="status">
          {`${result.message} ${etClock(new Date(result.at).toISOString())} New York time.`}
        </p>
      )}
      {ordered.length > 0 ? (
        <div className="dt-scroll">
          <table className="data-table dt-table" aria-labelledby={id}>
            <thead>
              <tr>
                <th>Stock</th>
                <th>List</th>
                <th>Why listed</th>
                <th className="r">Pre-market</th>
                {now && <th className="r">Now</th>}
                <th className="r">Result</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((row) => (
                <Row key={`${row.day}-${row.symbol}`} row={row} day={day.day} now={now} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        !day.floatPartial && (
          <p className="sub" style={{ margin: '4px 0 0' }} data-testid="spike-empty-day">
            {EMPTY_DAY_LINE}
          </p>
        )
      )}
      <p className="sub" style={{ margin: '12px 0 0' }} data-testid="spike-coverage">
        {coverageLine(day)}
      </p>
      {day.floatPartial && (
        <p className="sub" style={{ margin: '4px 0 0' }} data-testid="spike-partial-day">
          {PARTIAL_LINE}
        </p>
      )}
      {note && ordered.length > 0 && (
        <p className="sub" style={{ margin: '4px 0 0' }} data-testid="spike-order-note">
          {ORDER_NOTE}
        </p>
      )}
    </section>
  )
}
