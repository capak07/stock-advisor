'use client'

import Link from 'next/link'
import { toneOf } from '@/components/ListCells'
import { useLiveNow, type RefreshNow } from '@/components/useLiveNow'
import { fmtPct } from '@/lib/format'
import type { NowQuote } from '@/lib/spikes-now'
import { tickerHref } from '@/lib/ticker'
import { planOf, resultOf, sinceHead, sinceOpen, statusLine, weekDay, type Weekly5Pick } from '@/lib/weekly5'

/** A fraction as a whole percent: 0.31 is "31%". */
const pct = (fraction: number) => `${Math.round(fraction * 100)}%`
const usd = (value: number) => `$${value.toFixed(2)}`

/** The stored plan once bought; before E's open, the indicative one from the last close. */
function planText(p: Weekly5Pick): string {
  const plan = planOf(p)
  return plan.exact
    ? `Target ${usd(plan.target)} · Stop ${usd(plan.stop)}`
    : `Target about ${usd(plan.target)} · stop about ${usd(plan.stop)}, from the last close`
}

/** The move since the week's first open (lib/weekly5 sinceOpen) over the price it is measured to; a dash before the entry. */
function Since({ p, quote, today }: { p: Weekly5Pick; quote: NowQuote | undefined; today: string }) {
  const since = sinceOpen(p, quote)
  if (since === null)
    return (
      <span className="num sub">
        <span aria-hidden="true">—</span>
        <span className="sr-only">{p.entry === null && p.status === 'open' ? 'Not bought yet' : 'No price'}</span>
      </span>
    )
  return (
    <>
      <span className={`num ${toneOf(since.pct)}`.trimEnd()}>{fmtPct(since.pct)}</span>
      <div className="sub num">
        {since.live && since.day === today
          ? `${usd(since.price)} now`
          : `last close ${usd(since.price)} on ${weekDay(since.day)}`}
      </div>
    </>
  )
}

function Row({ p, quote, today }: { p: Weekly5Pick; quote: NowQuote | undefined; today: string }) {
  const result = resultOf(p)
  return (
    <tr data-testid="weekly5-pick">
      <td className="num">{p.rank}</td>
      <td>
        <Link className="sym" href={tickerHref(p.symbol, 'stock')}>
          {p.symbol}
        </Link>
        {p.name && <div className="sub">{p.name}</div>}
      </td>
      <td>
        <span className="num">{`Chance of +10%: ${pct(p.pUp)}`}</span>
        <div className="sub num">{`Drop risk: ${pct(p.pDrop)}`}</div>
      </td>
      <td className="dt-wrap">
        <span className="num">{planText(p)}</span>
      </td>
      <td className="dt-wrap">
        <span>{statusLine(p)}</span>
        {result !== null && <div className={`sub num ${toneOf(result)}`}>{`${fmtPct(result)} before costs`}</div>}
      </td>
      <td data-testid="weekly5-since">
        <Since p={p} quote={quote} today={today} />
      </td>
    </tr>
  )
}

/**
 * This week's list as a table, by rank, with each pick's move since the week's first open (owner 2026-12-09). With
 * `refresh` (the page passes the server action `refreshWeeklyNow`), that move is from the live price of the bought picks,
 * asked when the page opens and every minute of `today`'s session while the tab is in view (components/useLiveNow), never
 * stored; until it comes, or without one, from the last close the pipeline read. No Refresh button: display only.
 */
export function CurrentList({
  weekOf,
  picks,
  today,
  refresh,
}: {
  weekOf: string
  picks: Weekly5Pick[]
  today: string
  refresh?: RefreshNow
}) {
  const { quotes } = useLiveNow(
    refresh,
    picks.filter((p) => p.entry !== null).map((p) => p.symbol),
    today,
  )
  return (
    <div className="dt-scroll">
      <table className="data-table dt-table" aria-labelledby="weekly5-h">
        <thead>
          <tr>
            <th>#</th>
            <th>Stock</th>
            <th>Chance</th>
            <th>Plan</th>
            <th>Status</th>
            <th title="The stock's move from the week's first open (the entry) to its latest price, before costs">
              {sinceHead(weekOf)}
            </th>
          </tr>
        </thead>
        <tbody>
          {picks.map((p) => (
            <Row key={p.id} p={p} quote={quotes[p.symbol]} today={today} />
          ))}
        </tbody>
      </table>
    </div>
  )
}
