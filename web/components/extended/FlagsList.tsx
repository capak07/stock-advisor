'use client'

import { ChevronRight, RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { Fragment } from 'react'
import { K, dayTitle, toneOf } from '@/components/ListCells'
import { useLiveNow } from '@/components/useLiveNow'
import {
  FLAGS_LINE,
  FLAGS_NONE_LINE,
  FLAGS_PARTIAL_LINE,
  FLAGS_TITLE,
  flagNightTally,
  flagNow,
  flagPriceCell,
  flagResultCell,
  flagsFootLine,
  flagsHeadLabel,
  tradedCell,
  type FlagNight,
  type FlagRow,
  type RefreshFlagsNow,
} from '@/lib/afterhours-flags'
import { etClock } from '@/lib/daytrade'
import { fmtPct, fmtPrice } from '@/lib/format'
import { nowStatus, type NowQuote, type Updates } from '@/lib/spikes-now'
import { tickerHref } from '@/lib/ticker'

/** The live prices for the Price now column: the quotes, the symbols asked, how the prices update and when the server
 * answered (ms). */
interface Now {
  quotes: Record<string, NowQuote>
  asked: Set<string>
  updates: Updates
  at: number
}

/** A line that breaks only between its parts ("High +31.2% ·" / "9:25 −8.0%"), so a narrow column never scrolls
 * sideways (styles/pages.css `.xf-start-sub`). */
function Parts({ text, className }: { text: string; className: string }) {
  const parts = text.split(' · ')
  return (
    <div className={className}>
      {parts.map((part, i) =>
        i < parts.length - 1 ? (
          <Fragment key={i}>
            <span>{`${part} ·`}</span>{' '}
          </Fragment>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </div>
  )
}

/**
 * The Price now cell (lib/afterhours-flags flagNow): empty until asked (before the first answer, past the newest 60, or
 * flagged after the last answer); "From 4:00 AM" between 8:00 PM and 4:00 AM, nothing asked of Yahoo; "Ended at 9:30
 * AM" from the open; "No live price" for a stock Yahoo didn't price; "No trade since the flag"; else the latest trade
 * over its change from the flag price.
 */
function PriceNow({ row, now }: { row: FlagRow; now: Now }) {
  const cell = flagNow(row, now.quotes[row.symbol], { asked: now.asked.has(row.symbol), updates: now.updates, answeredAt: now.at })
  switch (cell.kind) {
    case 'blank':
      return null
    case 'wait':
      return <span className="sub">From 4:00 AM</span>
    case 'over':
      return <span className="sub">Ended at 9:30 AM</span>
    case 'none':
      return <span className="sub">No live price</span>
    case 'no_trade':
      return <span className="sub">No trade since the flag</span>
    case 'price':
      return (
        <>
          <span className="num">{fmtPrice(cell.price, 'USD')}</span>
          <div className={`sub num ${toneOf(cell.change)}`.trimEnd()} title="The latest trade against the flag price">
            {fmtPct(cell.change * 100)}
          </div>
        </>
      )
  }
}

/** The result from the flag price, once settled (lib/afterhours-flags flagResultCell): the high and the 9:25 AM price,
 * toned by the 9:25 AM change, over the flag price and its time; a split or no price says so; open, a dash. */
function Result({ row }: { row: FlagRow }) {
  const cell = flagResultCell(row)
  switch (cell.kind) {
    case 'open':
      return <span className="num sub">—</span>
    case 'void':
    case 'no_price':
      return <span className="sub">{cell.text}</span>
    case 'settled':
      return (
        <>
          <Parts text={cell.text} className={`num xf-start-sub ${toneOf(cell.endChange)}`.trimEnd()} />
          <div className="sub">{cell.from}</div>
        </>
      )
  }
}

function Row({ row, night, now }: { row: FlagRow; night: FlagNight; now: Now | null }) {
  const flag = flagPriceCell(row)
  const traded = tradedCell(row, night)
  return (
    <tr role="row" data-testid="fl-row" className={traded.kind === 'thin' ? 'fl-thin' : undefined}>
      <td role="rowheader" className="ch-stock">
        <Link className="sym" href={tickerHref(row.symbol, 'stock')}>
          {row.symbol}
        </Link>
        {row.name && <div className="sub ch-name">{row.name}</div>}
      </td>
      <td role="cell" className="fl-at" data-testid="fl-at">
        <K>Flagged</K>
        <span className="num">{etClock(row.listedAt)}</span>
      </td>
      <td role="cell" className="fl-flag r" data-testid="fl-flag">
        <K>Flag price</K>
        <span className="num">{flag.price}</span>
        <div className="sub">{flag.change}</div>
      </td>
      <td role="cell" className="fl-traded r" data-testid="fl-traded">
        <K>Traded by flag</K>
        <span className={traded.kind === 'traded' ? 'num' : 'num sub'}>{traded.text}</span>
      </td>
      {now && (
        <td role="cell" className="ch-now r" data-testid="fl-now">
          <K>Price now</K>
          <PriceNow row={row} now={now} />
        </td>
      )}
      <td role="cell" className="ch-result r" data-testid="fl-result">
        <K>Result (after 9:30 AM)</K>
        <Result row={row} />
      </td>
    </tr>
  )
}

/**
 * A night's table: every flag in the order given (newest flag first), thin ones dimmed (class `fl-thin`), never hidden;
 * with `now` (the newest night, while a flag is open) a Price now column before the result. The forecasts' markup and
 * styles (components/extended/AfterhoursList): where it has less room than its columns need, each row becomes a stacked
 * block, each value under its label (K). No rank column: the rows are in time order.
 */
function FlagsTable({ night, rows, labelledBy, now }: { night: FlagNight; rows: FlagRow[]; labelledBy: string; now: Now | null }) {
  return (
    <div className="dt-scroll ch-scroll">
      <table role="table" className={`data-table ch-table fl-table${now ? ' ch-live' : ''}`} aria-labelledby={labelledBy}>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">Stock</th>
            <th role="columnheader">Flagged</th>
            <th role="columnheader" className="r">
              Flag price
            </th>
            <th role="columnheader" className="r">
              Traded by flag
            </th>
            {now && (
              <th role="columnheader" className="r">
                Price now
              </th>
            )}
            <th role="columnheader" className="r">
              Result (after 9:30 AM)
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => (
            <Row key={row.symbol} row={row} night={night} now={now} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Under a night: that no stock has met the rule (when so), the foot line and, on a partial night, the partial line. */
function Foot({ night, flags }: { night: FlagNight; flags: number }) {
  return (
    <>
      {flags === 0 && (
        <p className="sub sw-empty" data-testid="fl-none">
          {FLAGS_NONE_LINE}
        </p>
      )}
      <p className="sub sw-foot" data-testid="fl-foot">
        {flagsFootLine(night)}
      </p>
      {night.partial && (
        <p className="sw-partial" data-testid="fl-partial">
          {FLAGS_PARTIAL_LINE}
        </p>
      )}
    </>
  )
}

/**
 * The newest night, the top of the After-hours flags card: the title, the night with its last check and how many flags,
 * the line, every flag newest first (the stock; when the list first showed it; the flag price over its move from the
 * close; the dollars traded by the flag, thin under US$100,000; the result from the flag price once settled) and the
 * foot line. While a flag is open, with `refresh` (the page passes the server action `refreshFlagsNow`), a Price now
 * column for the newest 60 flags: each one's latest trade and its change from the flag price, asked when the page opens,
 * every minute in the night's windows and on Refresh (components/useLiveNow; lib/afterhours-flags flagsNowSchedule);
 * between 8:00 PM and 4:00 AM nothing is asked of Yahoo, and from the 9:30 AM open Price now ends. The card keys it by
 * the night, so a new night starts with fresh prices. Display only: nothing is ordered.
 */
export function FlagsNewest({ night, rows, refresh }: { night: FlagNight; rows: FlagRow[]; refresh?: RefreshFlagsNow }) {
  const open = rows.some((r) => r.status === 'open')
  const symbols = rows.map((r) => r.symbol)
  const { live, result, pending, ask, quotes, asked } = useLiveNow(
    open && refresh ? (wanted) => refresh(wanted, night.night, night.resultDay) : undefined,
    symbols,
    night.night,
  )
  // a failed answer with no schedule (the action failed before any answer said one, or refused) is not the open: its
  // cells read as unpriced, never "Ended at 9:30 AM"
  const failedEarly = result !== null && !result.ok && result.updates === null
  const updates: Updates = failedEarly ? 'minute' : (result?.updates ?? null)
  const over = result !== null && updates === null
  return (
    <>
      <div className="section-head ch-head">
        <h2 id="fl-h">{FLAGS_TITLE}</h2>
        <div className="ch-head-r">
          <span className="label" data-testid="fl-head">
            {flagsHeadLabel(night, rows.length)}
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
      <p className="sub ch-order" data-testid="fl-line">
        {FLAGS_LINE}
      </p>
      {result && (
        <p className="sub ch-now-status" data-testid="fl-now-status" role="status">
          {result.updates === 'minute' ? nowStatus(result) : result.message}
        </p>
      )}
      {rows.length > 0 && (
        <FlagsTable night={night} rows={rows} labelledBy="fl-h" now={live ? { quotes, asked, updates, at: result?.at ?? 0 } : null} />
      )}
      <Foot night={night} flags={rows.length} />
    </>
  )
}

/**
 * An earlier night, folded (closed) to one line: the night and, once settled, its settled flags and how many reached
 * +20% from the flag price (lib/afterhours-flags flagNightTally: "23 flags · 5 reached +20%"); "Not settled yet" before;
 * "No flags" with none. Open, the same table without Price now, and its foot line.
 */
export function FlagsFold({ night, rows }: { night: FlagNight; rows: FlagRow[] }) {
  const id = `fl-${night.night}-h`
  const tally = flagNightTally(rows)
  const top =
    rows.length === 0
      ? 'No flags'
      : night.settledAt === null
        ? 'Not settled yet'
        : `${tally.flags.toLocaleString('en-CA')} ${tally.flags === 1 ? 'flag' : 'flags'} · ${tally.up20.toLocaleString('en-CA')} reached +20%`
  return (
    <details className="ch-fold" data-testid="fl-earlier">
      <summary>
        <ChevronRight className="chev" aria-hidden />
        <span className="ch-fold-day" id={id}>
          {dayTitle(night.night)}
        </span>
        <span className="ch-fold-top">{top}</span>
      </summary>
      <div className="ch-fold-body">
        {rows.length > 0 && <FlagsTable night={night} rows={rows} labelledBy={id} now={null} />}
        <Foot night={night} flags={rows.length} />
      </div>
    </details>
  )
}
