import Link from 'next/link'
import { K, toneOf } from '@/components/ListCells'
import {
  ALL_TITLE,
  NONE_DAY_LINE,
  NONE_YET_LINE,
  byHigh,
  checkLine,
  dayLabel,
  endLabel,
  endPct,
  highPct,
  listsLine,
  seenLine,
  type BreakoutAlert,
  type BreakoutDay,
} from '@/lib/breakout-alerts'
import { etClock } from '@/lib/daytrade'
import { fmtPct, fmtPrice, fmtUsdShort } from '@/lib/format'
import { tickerHref } from '@/lib/ticker'
import { FirstMark } from './FirstMark'

const usd = (n: number) => fmtPrice(n, 'USD')

/** A change as a toned percent, or a dash before any reading. */
function Pct({ value, testId }: { value: number | null; testId?: string }) {
  if (value === null) return <span className="num sub" data-testid={testId}>—</span>
  return (
    <span className={`num ${toneOf(value)}`.trimEnd()} data-testid={testId}>
      {fmtPct(value * 100)}
    </span>
  )
}

/** The day's first alert, large: when and at what price it was seen, its move, where it was listed, the high since
 * and the last price (or the close once settled). */
function First({ a }: { a: BreakoutAlert }) {
  const high = highPct(a)
  return (
    <div className="bo-first" data-testid="bo-first">
      <div className="label">First breakout</div>
      <div className="bo-first-head">
        <Link className="sym bo-first-sym" href={tickerHref(a.symbol, 'stock')}>
          {a.symbol}
        </Link>
        <span className={`num ${toneOf(a.move)}`.trimEnd()}>{`${fmtPct(a.move * 100)} from the open`}</span>
      </div>
      <p className="sub" data-testid="bo-first-seen">
        {`${usd(a.alertPrice)} at ${seenLine(a)} · open ${usd(a.open)} · ${fmtUsdShort(a.dollars)} traded`}
      </p>
      <p className="sub" data-testid="bo-first-lists">
        {listsLine(a)}
      </p>
      <div className="bo-first-stats">
        <div>
          <div className="label">High since alert</div>
          <Pct value={high} testId="bo-first-high" />
          {a.highAfter !== null && a.highAt !== null && high !== null && high > 0 && (
            <div className="sub">{`${usd(a.highAfter)} at ${etClock(a.highAt)}`}</div>
          )}
        </div>
        <div>
          <div className="label">{endLabel(a)}</div>
          <Pct value={endPct(a)} testId="bo-first-end" />
          {(a.close ?? a.lastPrice) !== null && <div className="sub">{usd((a.close ?? a.lastPrice) as number)}</div>}
        </div>
      </div>
    </div>
  )
}

function Row({ a, n, first }: { a: BreakoutAlert; n: number; first: boolean }) {
  return (
    <tr role="row" data-testid="bo-row">
      <td role="cell" className="ch-rk num">
        {n}
      </td>
      <td role="rowheader" className="ch-stock">
        <Link className="sym" href={tickerHref(a.symbol, 'stock')}>
          {a.symbol}
        </Link>
        {first && <FirstMark />}
        <div className="sub">{listsLine(a)}</div>
      </td>
      <td role="cell" className="r">
        <K>Alert</K>
        <span className="num">{usd(a.alertPrice)}</span>
        <div className="sub">{seenLine(a)}</div>
      </td>
      <td role="cell" className="r">
        <K>Move</K>
        <span className={`num ${toneOf(a.move)}`.trimEnd()}>{fmtPct(a.move * 100)}</span>
      </td>
      <td role="cell" className="r">
        <K>High since</K>
        <Pct value={highPct(a)} />
      </td>
      <td role="cell" className="r">
        <K>{endLabel(a)}</K>
        <Pct value={endPct(a)} />
      </td>
    </tr>
  )
}

/** Alerts in the order given, numbered from 1; `first` (the day's first alert) carries its mark. */
function AlertTable({ alerts, first, labelledBy, testId }: { alerts: BreakoutAlert[]; first: BreakoutAlert; labelledBy: string; testId: string }) {
  return (
    <table role="table" className="data-table ch-table sw-table" aria-labelledby={labelledBy} data-testid={testId}>
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader">#</th>
          <th role="columnheader">Stock</th>
          <th role="columnheader" className="r">
            Alert
          </th>
          <th role="columnheader" className="r">
            Move
          </th>
          <th role="columnheader" className="r">
            High since
          </th>
          <th role="columnheader" className="r">
            Last / close
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {alerts.map((a, i) => (
          <Row key={a.symbol} a={a} n={i + 1} first={a.symbol === first.symbol} />
        ))}
      </tbody>
    </table>
  )
}

/**
 * The newest checked day: its first alert large (`alerts` comes in time order), then every alert of the day, the first
 * among them, by its high since the alert (owner 2026-12-29), and the last check's line. `live` marks a day whose
 * checks go on (the page re-reads itself every minute then).
 */
export function BreakoutsToday({ day, alerts, live }: { day: BreakoutDay; alerts: BreakoutAlert[]; live: boolean }) {
  const [first] = alerts
  return (
    <section className="card card-pad enter" aria-labelledby="bo-day-h" data-testid="bo-day">
      <div className="section-head ch-head">
        <h2 id="bo-day-h">{dayLabel(day.day)}</h2>
        {live && (
          <span className="pill" data-testid="bo-live">
            <span className="dot ok live" />
            Live
          </span>
        )}
      </div>
      {first === undefined ? (
        <p className="sub" data-testid="bo-none">
          {live ? NONE_YET_LINE : NONE_DAY_LINE}
        </p>
      ) : (
        <>
          <First a={first} />
          {alerts.length > 1 && (
            <div className="xf-part">
              <div className="section-head ch-head">
                <h3 id="bo-all-h">{ALL_TITLE}</h3>
              </div>
              <AlertTable alerts={byHigh(alerts)} first={first} labelledBy="bo-all-h" testId="bo-all" />
            </div>
          )}
        </>
      )}
      <p className="sub ch-fine" data-testid="bo-check">
        {checkLine(day)}
      </p>
    </section>
  )
}
