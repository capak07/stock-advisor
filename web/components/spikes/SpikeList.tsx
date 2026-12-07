'use client'

import { RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useEffectEvent, useState, useTransition } from 'react'
import { shortDay } from '@/lib/dates'
import { fmtPct, fmtPrice } from '@/lib/format'
import { premarketLine } from '@/lib/premarket'
import {
  EMPTY_DAY_LINE,
  PARTIAL_LINE,
  RANK_NOTE,
  TOP,
  UNRANKED_NOTE,
  coverageLine,
  hasPremarketMove,
  listMark,
  lookupFailed,
  moreLine,
  rankRows,
  reasonsLine,
  unpricedLine,
  type SpikeDay,
  type SpikeRow,
} from '@/lib/spikes'
import { AUTO_EVERY, askedSymbols, nowStatus, tradedSince, type NowQuote, type NowResult } from '@/lib/spikes-now'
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
 * The Now cell: the live price, its change from today's open (when Yahoo gave the open) and from J's close, and the
 * day's high so far. Blank until the first prices arrive and for a stock not asked (`asked`: the stocks shown); then
 * "No live price" for a stock Yahoo didn't price, and "No trades yet today" for a quote from before the list's `day`
 * (before the open Yahoo still shows the last session, Ruling R12).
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
  const fromOpen = quote.open !== null ? quote.price / quote.open - 1 : null
  const change = row.jClose !== null && row.jClose > 0 ? quote.price / row.jClose - 1 : null
  return (
    <td className="r" data-testid="spike-now">
      <span className="num">{fmtPrice(quote.price, 'USD')}</span>
      {fromOpen !== null && (
        <div className={`sub num ${toneOf(fromOpen)}`} title="Since today's 9:30 AM open">{`open ${fmtPct(fromOpen * 100)}`}</div>
      )}
      {change !== null && (
        <div className={`sub num ${toneOf(change)}`} title="Since J's close">{`close ${fmtPct(change * 100)}`}</div>
      )}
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
 * One morning's list, ranked by the pre-market move (`rankRows`: the biggest move first, then the stocks without one in
 * the old order, both lists first and then the smallest float), its top `TOP` shown: each stock's symbol and name, its
 * list, why it is listed (J's close, the changes, volume, the split and the float), the 8:20 pre-market reading and
 * its next-day result. Under it, how many more matched, the day's float coverage and, on a partial morning, that List
 * F is partial. Then the order note: with `note` (today's list), that the list is ranked, or that with no pre-market
 * prices it keeps the usual order; without, only the latter (Review Focus 1). Last, on a ranked list (today's or
 * earlier), how many stocks the pre-market lookup failed for (`lookupFailed`; stocks with no pre-market trades are not
 * counted), since those were never ranked; a list that kept the usual order has `UNRANKED_NOTE` instead. A morning that
 * listed nothing says so (unless it was partial: then List F could not be checked, and the page says that instead).
 *
 * With `refresh` (the page passes the server action `refreshSpikeNow`, Ruling R3), a Now column and a Refresh button:
 * the live price, its change from today's open and from J's close, and the day's high so far, fetched when the page
 * opens, every minute during the list day's regular session while the tab is in view (from the open when the page
 * opened before it; owner 2026-12-07), and on Refresh, never stored; only the stocks shown are asked, and a quote from before the list's day has no trades yet
 * today. Display only: nothing is ordered.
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
  const shown = rankRows(rows).slice(0, TOP)
  const more = rows.length - shown.length
  const ranked = rows.some(hasPremarketMove)
  const orderNote = shown.length === 0 ? null : ranked ? (note ? RANK_NOTE : null) : UNRANKED_NOTE
  const unpriced = ranked ? rows.filter(lookupFailed).length : 0
  const [result, setResult] = useState<NowResult | null>(null)
  const [pending, start] = useTransition()
  const live = refresh !== undefined && shown.length > 0
  const ask = () =>
    start(async () => {
      if (!refresh) return
      let answer: NowResult
      try {
        answer = await refresh(shown.map((r) => r.symbol), day.day)
      } catch {
        // the action itself failed (the network, the server, a deploy): say so, keep the prices already shown and try
        // again in a minute, unless the last answer said the updates were over
        answer = {
          ok: false,
          message: 'Live prices could not load.',
          quotes: result?.quotes ?? {},
          at: Date.now(),
          updates: result?.updates ?? null,
          next: result !== null && result.next === null ? null : AUTO_EVERY,
        }
      }
      start(() => setResult(answer))
    })
  // The first prices as soon as the page opens; then again when the last answer says (`next`: every minute in the list
  // day's session, at the open before it) if the tab is in view, and at once when it comes back into view while the
  // updates go on. Never while an answer is pending (a Refresh press included).
  const askNow = useEffectEvent(() => {
    if (!pending) ask()
  })
  useEffect(() => {
    if (live) askNow()
  }, [live])
  const next = live ? (result?.next ?? null) : null
  const answeredAt = result?.at
  useEffect(() => {
    if (next === null || pending) return
    const visible = () => document.visibilityState === 'visible'
    const id = window.setTimeout(() => {
      if (visible()) askNow()
    }, next)
    const onShow = () => {
      if (visible()) askNow()
    }
    document.addEventListener('visibilitychange', onShow)
    return () => {
      window.clearTimeout(id)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [next, pending, answeredAt])
  const now = live
    ? { quotes: result?.quotes ?? {}, asked: new Set(result !== null ? askedSymbols(shown.map((r) => r.symbol)) : []) }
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
          {nowStatus(result)}
        </p>
      )}
      {shown.length > 0 ? (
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
              {shown.map((row) => (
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
      {more > 0 && (
        <p className="sub" style={{ margin: '8px 0 0' }} data-testid="spike-more">
          {moreLine(more)}
        </p>
      )}
      <p className="sub" style={{ margin: '12px 0 0' }} data-testid="spike-coverage">
        {coverageLine(day)}
      </p>
      {day.floatPartial && (
        <p className="sub" style={{ margin: '4px 0 0' }} data-testid="spike-partial-day">
          {PARTIAL_LINE}
        </p>
      )}
      {orderNote && (
        <p className="sub" style={{ margin: '4px 0 0' }} data-testid="spike-order-note">
          {orderNote}
        </p>
      )}
      {unpriced > 0 && (
        <p className="sub" style={{ margin: '4px 0 0' }} data-testid="spike-unpriced">
          {unpricedLine(unpriced, rows.length)}
        </p>
      )}
    </section>
  )
}
