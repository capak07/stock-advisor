import Link from 'next/link'
import { K, toneOf } from '@/components/ListCells'
import {
  BREAKOUT_RECORD,
  RECORD_EMPTY_LINE,
  RECORD_TITLE,
  SMALL_FLOAT_RECORD,
  alertsTallyLine,
  dayLabel,
  endPct,
  highPct,
  listsLine,
  seenLine,
  smallFloatTallyLine,
  tallyLine,
  type BreakoutAlert,
  type RecordRow,
} from '@/lib/breakout-alerts'
import { etClock } from '@/lib/daytrade'
import { fmtPct, fmtPrice } from '@/lib/format'
import { tickerHref } from '@/lib/ticker'
import { FirstMark } from './FirstMark'
import { SmallFloatMark } from './SmallFloatMark'

/** The columns of an alert's row. */
const COLS = 5

function Pct({ value }: { value: number | null }) {
  if (value === null) return <span className="num sub">—</span>
  return <span className={`num ${toneOf(value)}`.trimEnd()}>{fmtPct(value * 100)}</span>
}

function AlertRow({ a, n, first }: { a: BreakoutAlert; n: number; first: boolean }) {
  const high = highPct(a)
  return (
    <tr role="row" data-testid="bo-record-row">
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
        <span className="num">{fmtPrice(a.alertPrice, 'USD')}</span>
        <div className="sub">{seenLine(a)}</div>
      </td>
      <td role="cell" className="bo-high r">
        <K>High after</K>
        <Pct value={high} />
        {a.highAt !== null && (high ?? 0) > 0 && <div className="sub">{etClock(a.highAt)}</div>}
      </td>
      <td role="cell" className="bo-end r">
        <K>Close</K>
        <Pct value={endPct(a)} />
        {a.close === null && <div className="sub">last seen</div>}
      </td>
    </tr>
  )
}

/**
 * Every alert of each earlier day, under the day, by its high after the alert, highest first (owner 2026-12-29), the
 * day's first alert marked: when and at what price, how high each went after its alert and its close (or the last price
 * a check saw, before the day is settled), with the tally of the first alerts since the first day, the tally of every
 * alert shown, the small floats' beside the others with a float reading (once there is a small float, with that replay's
 * line) and the five-year replay's line. On a phone each alert is a stacked block, as in the day's table. A
 * list's record, not a strategy's: nothing is ordered.
 */
export function BreakoutsRecord({ rows }: { rows: RecordRow[] }) {
  const tally = tallyLine(rows)
  const tallyAll = alertsTallyLine(rows)
  const tallyFloat = smallFloatTallyLine(rows)
  return (
    <section className="card card-pad enter" aria-labelledby="bo-record-h" data-testid="bo-record">
      <div className="section-head ch-head">
        <h2 id="bo-record-h">{RECORD_TITLE}</h2>
      </div>
      {rows.length === 0 ? (
        <p className="sub" data-testid="bo-record-empty">
          {RECORD_EMPTY_LINE}
        </p>
      ) : (
        <div className="dt-scroll ch-scroll">
          <table role="table" className="data-table ch-table bo-table bo-rec" aria-labelledby="bo-record-h">
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader">#</th>
                <th role="columnheader">Stock</th>
                <th role="columnheader" className="r">
                  Alert
                </th>
                <th role="columnheader" className="r">
                  High after
                </th>
                <th role="columnheader" className="r">
                  Close
                </th>
              </tr>
            </thead>
            {rows.map(({ day, first, alerts }) => (
              <tbody role="rowgroup" key={day}>
                <tr role="row" className="bo-rec-day" data-testid="bo-record-day">
                  <th role="rowheader" scope="rowgroup" colSpan={COLS}>
                    {dayLabel(day)}
                  </th>
                </tr>
                {alerts.map((a, i) => (
                  <AlertRow key={a.symbol} a={a} n={i + 1} first={a.symbol === first.symbol} />
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
      <div className="ch-small">
        {tally !== null && (
          <p className="sub" data-testid="bo-tally">
            {tally}
          </p>
        )}
        {tallyAll !== null && (
          <p className="sub" data-testid="bo-tally-all">
            {tallyAll}
          </p>
        )}
        {tallyFloat !== null && (
          <>
            <p className="sub" data-testid="bo-tally-float">
              {tallyFloat}
            </p>
            <p className="sub ch-fine" data-testid="bo-float-replay">
              {SMALL_FLOAT_RECORD}
            </p>
          </>
        )}
        <p className="sub ch-fine" data-testid="bo-replay">
          {BREAKOUT_RECORD}
        </p>
      </div>
    </section>
  )
}
