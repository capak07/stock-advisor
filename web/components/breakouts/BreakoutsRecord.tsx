import Link from 'next/link'
import { K, toneOf } from '@/components/ListCells'
import {
  BREAKOUT_RECORD,
  RECORD_EMPTY_LINE,
  dayLabel,
  endPct,
  highPct,
  seenLine,
  tallyLine,
  type RecordRow,
} from '@/lib/breakout-alerts'
import { etClock } from '@/lib/daytrade'
import { fmtPct, fmtPrice } from '@/lib/format'
import { tickerHref } from '@/lib/ticker'

function Pct({ value }: { value: number | null }) {
  if (value === null) return <span className="num sub">—</span>
  return <span className={`num ${toneOf(value)}`.trimEnd()}>{fmtPct(value * 100)}</span>
}

/**
 * Each earlier day's first alert: when and at what price, how high it went after the alert and its close (or the last
 * price a check saw, before the day is settled), with the tally since the first day and the five-year replay's line.
 * A list's record, not a strategy's: nothing is ordered.
 */
export function BreakoutsRecord({ rows }: { rows: RecordRow[] }) {
  const tally = tallyLine(rows)
  return (
    <section className="card card-pad enter" aria-labelledby="bo-record-h" data-testid="bo-record">
      <div className="section-head ch-head">
        <h2 id="bo-record-h">Record: each day’s first alert</h2>
      </div>
      {rows.length === 0 ? (
        <p className="sub" data-testid="bo-record-empty">
          {RECORD_EMPTY_LINE}
        </p>
      ) : (
        <table role="table" className="data-table ch-table sw-table" aria-labelledby="bo-record-h">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader">Day</th>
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
          <tbody role="rowgroup">
            {rows.map(({ day, first }) => (
              <tr role="row" key={day} data-testid="bo-record-row">
                <td role="cell">{dayLabel(day)}</td>
                <td role="rowheader" className="ch-stock">
                  <Link className="sym" href={tickerHref(first.symbol, 'stock')}>
                    {first.symbol}
                  </Link>
                </td>
                <td role="cell" className="r">
                  <K>Alert</K>
                  <span className="num">{fmtPrice(first.alertPrice, 'USD')}</span>
                  <div className="sub">{seenLine(first)}</div>
                </td>
                <td role="cell" className="r">
                  <K>High after</K>
                  <Pct value={highPct(first)} />
                  {first.highAt !== null && (highPct(first) ?? 0) > 0 && <div className="sub">{etClock(first.highAt)}</div>}
                </td>
                <td role="cell" className="r">
                  <K>Close</K>
                  <Pct value={endPct(first)} />
                  {first.close === null && <div className="sub">last seen</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="ch-small">
        {tally !== null && (
          <p className="sub" data-testid="bo-tally">
            {tally}
          </p>
        )}
        <p className="sub ch-fine" data-testid="bo-replay">
          {BREAKOUT_RECORD}
        </p>
      </div>
    </section>
  )
}
