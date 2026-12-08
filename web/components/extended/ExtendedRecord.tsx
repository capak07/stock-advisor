import { K, toneOf } from '@/components/ListCells'
import { RECORD_LINE, tallyOf, type ExtendedDay, type ExtendedRow, type ExtendedTally } from '@/lib/extended'
import { fmtPct } from '@/lib/format'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const GROUPS = [
  { group: 'pre', label: 'Pre-market', testId: 'ext-record-pre' },
  { group: 'post', label: 'After hours', testId: 'ext-record-post' },
  { group: 'both', label: 'Both', testId: 'ext-record-both' },
] as const

/** The data columns after the group's name. */
const COLS = 6

/**
 * One group's row: its settled lists and names, how many rose 30% (and the share) and 50% or more on the next regular
 * session, the median close against the listing price and how many closed above it; or that nothing is settled yet,
 * or that its lists had no names.
 */
function Row({ label, testId, t }: { label: string; testId: string; t: ExtendedTally }) {
  const empty = t.lists === 0 ? 'Nothing settled yet' : t.names === 0 ? `No names on ${plural(t.lists, 'list')}` : null
  if (empty !== null) {
    return (
      <tr role="row" data-testid={testId}>
        <td role="rowheader">{label}</td>
        <td role="cell" colSpan={COLS} className="sub">
          {empty}
        </td>
      </tr>
    )
  }
  return (
    <tr role="row" data-testid={testId}>
      <td role="rowheader">{label}</td>
      <td role="cell">
        <K>Lists</K>
        <span className="num">{t.lists}</span>
      </td>
      <td role="cell">
        <K>Names</K>
        <span className="num">{t.names}</span>
      </td>
      <td role="cell">
        <K>Up 30%+</K>
        <span className="num">{t.up30}</span>{' '}
        <span className="ch-of">{`(${((t.up30 / t.names) * 100).toFixed(1)}%)`}</span>
      </td>
      <td role="cell">
        <K>Up 50%+</K>
        <span className="num">{t.up50}</span>
      </td>
      <td role="cell">
        <K>Median close</K>
        {t.medianClose === null ? (
          <span className="num sub">—</span>
        ) : (
          <span className={`num ${toneOf(t.medianClose)}`.trimEnd()}>{fmtPct(t.medianClose * 100)}</span>
        )}
      </td>
      <td role="cell">
        <K>Closed up</K>
        <span className="num">{t.closedUp}</span> <span className="ch-of">{`of ${t.names}`}</span>
      </td>
    </tr>
  )
}

/**
 * The record since the first list, a small table as on Spike watch: over each list's top 10 (`rows`, any status), from
 * settled rows of settled lists only (lib/extended tallyOf), for pre-market, after hours and both: the lists and names,
 * how many rose 30% and 50% or more on the next regular session, the median close against the listing price and how
 * many closed above it. A list's record, not a strategy's: nothing is ordered.
 */
export function ExtendedRecord({ rows, days }: { rows: ExtendedRow[]; days: ExtendedDay[] }) {
  return (
    <section className="card card-pad enter" aria-labelledby="ext-record-h" data-testid="ext-record">
      <div className="section-head ch-head">
        <h2 id="ext-record-h">Record</h2>
        <span className="label">top 10 each list, since the first list</span>
      </div>
      <table role="table" className="ch-rec sw-rec" aria-labelledby="ext-record-h">
        <colgroup>
          <col className="ch-rec-grp" />
          {Array.from({ length: COLS }, (_, i) => (
            <col key={i} />
          ))}
        </colgroup>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">
              <span className="sr-only">Session</span>
            </th>
            <th role="columnheader">Lists</th>
            <th role="columnheader">Names</th>
            <th role="columnheader">Up 30%+</th>
            <th role="columnheader">Up 50%+</th>
            <th role="columnheader">Median close</th>
            <th role="columnheader">Closed up</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {GROUPS.map(({ group, label, testId }) => (
            <Row key={group} label={label} testId={testId} t={tallyOf(rows, days, group)} />
          ))}
        </tbody>
      </table>
      <div className="ch-small">
        <p className="sub ch-fine" data-testid="ext-record-line">
          {RECORD_LINE}
        </p>
      </div>
    </section>
  )
}
