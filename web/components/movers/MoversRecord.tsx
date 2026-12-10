import { K, toneOf } from '@/components/ListCells'
import { fmtPct } from '@/lib/format'
import { RECORD_LINE, RECORD_ROWS, recordOf, sinceLabel, type MoverMorning, type MoverTally } from '@/lib/movers'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The data columns after the group's name. */
const COLS = 6

/**
 * One group's row: its settled mornings and stocks, how many rose 30% (and the share) and 50% or more from the
 * first-listed price, the median close against it and how many closed above it; or that nothing is settled yet, or
 * that its settled mornings had no stock.
 */
function Row({ label, testId, t }: { label: string; testId: string; t: MoverTally }) {
  const empty = t.mornings === 0 ? 'Nothing settled yet' : t.stocks === 0 ? `No stocks on ${plural(t.mornings, 'morning')}` : null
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
        <K>Mornings</K>
        <span className="num">{t.mornings}</span>
      </td>
      <td role="cell">
        <K>Stocks</K>
        <span className="num">{t.stocks}</span>
      </td>
      <td role="cell">
        <K>Up 30%+</K>
        <span className="num">{t.up30}</span>{' '}
        <span className="ch-of">{`(${((t.up30 / t.stocks) * 100).toFixed(1)}%)`}</span>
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
        <span className="num">{t.closedUp}</span> <span className="ch-of">{`of ${t.stocks}`}</span>
      </td>
    </tr>
  )
}

/**
 * The record since the first morning stored, a small table as on Spike watch (lib/movers recordOf): from the settled
 * stocks of settled mornings, each counted once a morning from its first-listed price, for all listed stocks, those
 * that traded under or over US$250,000 the day before, and each morning's top stock: the mornings and stocks, how many
 * rose 30% and 50% or more on the regular session, the median close and how many closed above that price. A list's
 * record, not a strategy's: nothing is ordered.
 */
export function MoversRecord({ mornings }: { mornings: MoverMorning[] }) {
  const since = sinceLabel(mornings)
  return (
    <section className="card card-pad enter" aria-labelledby="mv-record-h" data-testid="mv-record">
      <div className="section-head ch-head">
        <h2 id="mv-record-h">Record</h2>
        {since !== null && <span className="label">{since}</span>}
      </div>
      <table role="table" className="ch-rec sw-rec" aria-labelledby="mv-record-h">
        <colgroup>
          <col className="ch-rec-grp" />
          {Array.from({ length: COLS }, (_, i) => (
            <col key={i} />
          ))}
        </colgroup>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">
              <span className="sr-only">Stocks counted</span>
            </th>
            <th role="columnheader">Mornings</th>
            <th role="columnheader">Stocks</th>
            <th role="columnheader">Up 30%+</th>
            <th role="columnheader">Up 50%+</th>
            <th role="columnheader">Median close</th>
            <th role="columnheader">Closed up</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {RECORD_ROWS.map(({ group, label, testId }) => (
            <Row key={group} label={label} testId={testId} t={recordOf(mornings, group)} />
          ))}
        </tbody>
      </table>
      <div className="ch-small">
        <p className="sub ch-fine" data-testid="mv-record-line">
          {RECORD_LINE}
        </p>
      </div>
    </section>
  )
}
