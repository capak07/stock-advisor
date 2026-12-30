import Link from 'next/link'
import { K, toneOf } from '@/components/ListCells'
import {
  ALL_TITLE,
  HIGH_SO_FAR,
  LIVE_LINE,
  LIVE_TITLE,
  NONE_DAY_LINE,
  NONE_YET_LINE,
  PRICE_NOW,
  checkLine,
  dayLabel,
  dayList,
  endLabel,
  endPct,
  highPct,
  lastAsOf,
  listsLine,
  seenLine,
  smallFloatLine,
  type BreakoutAlert,
  type BreakoutDay,
} from '@/lib/breakout-alerts'
import { etClock } from '@/lib/daytrade'
import { fmtPct, fmtPrice, fmtUsdShort } from '@/lib/format'
import { tickerHref } from '@/lib/ticker'
import { FirstMark } from './FirstMark'
import { SmallFloatMark } from './SmallFloatMark'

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

/** The day's first alert, large: when and at what price it was seen, its move, where it was listed, its small float
 * when it has one, the high since and the last price (the price now while the day's checks go on, `asOf` its time when
 * it is old; the close once settled). */
function First({ a, live, asOf }: { a: BreakoutAlert; live: boolean; asOf: string | null }) {
  const high = highPct(a)
  const end = a.close ?? a.lastPrice
  const smallFloat = smallFloatLine(a)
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
      {smallFloat !== null && (
        <p className="sub" data-testid="bo-first-float">
          {smallFloat}
        </p>
      )}
      <div className="bo-first-stats">
        <div>
          <div className="label">High since alert</div>
          <Pct value={high} testId="bo-first-high" />
          {a.highAfter !== null && a.highAt !== null && high !== null && high > 0 && (
            <div className="sub">{`${usd(a.highAfter)} at ${etClock(a.highAt)}`}</div>
          )}
        </div>
        <div>
          <div className="label">{endLabel(a, live)}</div>
          <Pct value={endPct(a)} testId="bo-first-end" />
          {end !== null && <div className="sub">{`${usd(end)}${asOf === null ? '' : ` · as of ${asOf}`}`}</div>}
        </div>
      </div>
    </div>
  )
}

/** The live table's Price now: the last check's price over its change since the alert, and its time when it is old. */
function PriceNow({ a, asOf }: { a: BreakoutAlert; asOf: string | null }) {
  const change = endPct(a)
  if (a.lastPrice === null || change === null) return <span className="num sub">—</span>
  return (
    <>
      <span className="num">{usd(a.lastPrice)}</span>
      <div className={`sub num ${toneOf(change)}`.trimEnd()}>{`${fmtPct(change * 100)} since alert`}</div>
      {asOf !== null && <div className="sub">{`as of ${asOf}`}</div>}
    </>
  )
}

/** A row of the day's table: with `live` (the day's checks go on) the high so far and the price now, `asOf` its time
 * when it is old; else the high since the alert and the last price or the close. */
function Row({ a, n, first, live, asOf }: { a: BreakoutAlert; n: number; first: boolean; live: boolean; asOf: string | null }) {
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
        <SmallFloatMark a={a} />
        <div className="sub">{listsLine(a)}</div>
      </td>
      <td role="cell" className="bo-alert r">
        <K>Alert</K>
        <span className="num">{usd(a.alertPrice)}</span>
        <div className="sub">{seenLine(a)}</div>
      </td>
      <td role="cell" className="bo-move r">
        <K>Move</K>
        <span className={`num ${toneOf(a.move)}`.trimEnd()}>{fmtPct(a.move * 100)}</span>
      </td>
      <td role="cell" className="bo-high r">
        <K>{live ? HIGH_SO_FAR : 'High since'}</K>
        <Pct value={highPct(a)} />
      </td>
      <td role="cell" className="bo-end r">
        <K>{endLabel(a, live)}</K>
        {live ? <PriceNow a={a} asOf={asOf} /> : <Pct value={endPct(a)} />}
      </td>
    </tr>
  )
}

/** Alerts in the order given, numbered from 1; `first` (the day's first alert) carries its mark. With `live` the last
 * two columns are the high so far and the price now (`lastCheckAt` tells an old price from a fresh one). Where it has
 * less room than its columns need (a phone), each alert becomes a stacked block, each value under its label (K), as
 * the other lists do (styles/pages.css, `.ch-table.bo-table`); the roles keep the table's semantics then. */
function AlertTable({
  alerts,
  first,
  live,
  lastCheckAt,
  labelledBy,
  testId,
}: {
  alerts: BreakoutAlert[]
  first: BreakoutAlert
  live: boolean
  lastCheckAt: string
  labelledBy: string
  testId: string
}) {
  return (
    <div className="dt-scroll ch-scroll">
      <table role="table" className="data-table ch-table bo-table" aria-labelledby={labelledBy} data-testid={testId}>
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
              {live ? HIGH_SO_FAR : 'High since'}
            </th>
            <th role="columnheader" className="r">
              {live ? PRICE_NOW : 'Last / close'}
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {alerts.map((a, i) => (
            <Row
              key={a.symbol}
              a={a}
              n={i + 1}
              first={a.symbol === first.symbol}
              live={live}
              asOf={live ? lastAsOf(a, lastCheckAt) : null}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * The newest checked day: its first alert large (`alerts` comes in time order), then every alert of the day, the first
 * among them, and the last check's line. `live` marks a day whose checks go on (the page re-reads itself every minute
 * then): its alerts stay in the order they came, a new one added below, each with its high so far and its price now
 * (the last check's). Once the day is over they are listed by the high since the alert (owner 2026-12-29).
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
          <First a={first} live={live} asOf={live ? lastAsOf(first, day.lastCheckAt) : null} />
          {alerts.length > 1 && (
            <div className="xf-part">
              <div className="section-head ch-head">
                <h3 id="bo-all-h">{live ? LIVE_TITLE : ALL_TITLE}</h3>
              </div>
              {live && (
                <p className="sub ch-order" data-testid="bo-live-line">
                  {LIVE_LINE}
                </p>
              )}
              <AlertTable
                alerts={dayList(alerts, live)}
                first={first}
                live={live}
                lastCheckAt={day.lastCheckAt}
                labelledBy="bo-all-h"
                testId="bo-all"
              />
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
