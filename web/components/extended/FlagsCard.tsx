import { ChevronRight } from 'lucide-react'
import { K, toneOf } from '@/components/ListCells'
import {
  EIGHT_PM_LINE,
  FLAGS_EMPTY_LINE,
  FLAGS_NOTES,
  FLAGS_RECORD_LINE,
  FLAGS_TITLE,
  FLAG_WIDE_RANGE_LINE,
  PRE_OPEN_LINE,
  PULLED_BACK_LINE,
  eightPmRecordLine,
  eightPmRecordOf,
  flagCheckLine,
  flagCheckOf,
  flagPillRecordLine,
  flagRecord,
  flagWideRangeRecordOf,
  preOpenRecordLine,
  preOpenRecordOf,
  pulledBackRecordOf,
  type FlagTally,
  type FlagsData,
  type RefreshFlagsNow,
} from '@/lib/afterhours-flags'
import { shortDay } from '@/lib/dates'
import { fmtPct } from '@/lib/format'
import { FlagsFold, FlagsNewest } from './FlagsList'

/** The earlier nights shown under the record, each folded. */
const EARLIER = 6

/** The data columns after the group's name. */
const COLS = 5

const plural = (n: number, one: string) => `${n.toLocaleString('en-CA')} ${n === 1 ? one : `${one}s`}`

/** A median from the flag price, toned; a dash without one. */
function Median({ value }: { value: number | null }) {
  if (value === null) return <span className="num sub">—</span>
  return <span className={`num ${toneOf(value)}`.trimEnd()}>{fmtPct(value * 100)}</span>
}

/** One group's row: its settled flags, how many reached +20% and +50% from the flag price (of how many), and the
 * medians of the high and the 9:25 AM price; "Nothing settled yet" across without a flag. */
function RecordRow({ label, testId, t }: { label: string; testId: string; t: FlagTally }) {
  if (t.flags === 0) {
    return (
      <tr role="row" data-testid={testId}>
        <td role="rowheader">{label}</td>
        <td role="cell" colSpan={COLS} className="sub">
          Nothing settled yet
        </td>
      </tr>
    )
  }
  const of = `of ${t.flags.toLocaleString('en-CA')}`
  return (
    <tr role="row" data-testid={testId}>
      <td role="rowheader">{label}</td>
      <td role="cell">
        <K>Flags</K>
        <span className="num">{t.flags.toLocaleString('en-CA')}</span>
      </td>
      <td role="cell">
        <K>Reached +20%</K>
        <span className="num">{t.up20.toLocaleString('en-CA')}</span> <span className="ch-of">{of}</span>
      </td>
      <td role="cell">
        <K>Reached +50%</K>
        <span className="num">{t.up50.toLocaleString('en-CA')}</span> <span className="ch-of">{of}</span>
      </td>
      <td role="cell">
        <K>Median high</K>
        <Median value={t.medianHigh} />
      </td>
      <td role="cell">
        <K>Median 9:25</K>
        <Median value={t.median925} />
      </td>
    </tr>
  )
}

/**
 * The record of every settled flag (lib/afterhours-flags flagRecord), from the flag price: all flags (those whose
 * dollars were never read included), the not-thin and the thin ones, each with how many reached +20% and +50% and the
 * medians of the high through the 9:25 AM bar and of the 9:25 AM price. Under it, one line per pill (2026-12-19): the
 * settled flags with Pulled back, then with Wide range, reaching +20% against the other settled flags with that reading
 * (pulledBackRecordOf, flagWideRangeRecordOf), then with 8 PM (2026-12-28), from the 8:00 PM price against the others up
 * 40% then (eightPmRecordOf), then with Pre-market +30% (2026-12-29), from the 9:30 AM open against the others with a day
 * result (preOpenRecordOf); then what is counted, each pill's fixed text and the check after 20
 * nights (flagCheckOf, flagCheckLine).
 */
function Record({ data }: { data: FlagsData }) {
  const record = flagRecord(data.settled)
  const label = record.since === null ? 'no night settled yet' : `since ${shortDay(record.since)} · ${plural(record.nights, 'night')}`
  return (
    <div className="xf-part" data-testid="fl-record">
      <div className="section-head ch-head">
        <h3 id="fl-record-h">Record</h3>
        <span className="label" data-testid="fl-record-label">
          {label}
        </span>
      </div>
      <table role="table" className="ch-rec xf-rec" aria-labelledby="fl-h fl-record-h">
        <colgroup>
          <col className="ch-rec-grp" />
          {Array.from({ length: COLS }, (_, i) => (
            <col key={i} />
          ))}
        </colgroup>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">
              <span className="sr-only">Group</span>
            </th>
            <th role="columnheader">Flags</th>
            <th role="columnheader">Reached +20%</th>
            <th role="columnheader">Reached +50%</th>
            <th role="columnheader">Median high</th>
            <th role="columnheader">Median 9:25</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          <RecordRow label="All flags" testId="fl-record-all" t={record.all} />
          <RecordRow label="Not thin" testId="fl-record-notthin" t={record.notThin} />
          <RecordRow label="Thin" testId="fl-record-thin" t={record.thin} />
        </tbody>
      </table>
      <p className="sub fl-pill-rec" data-testid="fl-pulled-back-record">
        {flagPillRecordLine('Pulled back', pulledBackRecordOf(data.settled))}
      </p>
      <p className="sub fl-pill-rec" data-testid="fl-wide-range-record">
        {flagPillRecordLine('Wide range', flagWideRangeRecordOf(data.settled))}
      </p>
      <p className="sub fl-pill-rec" data-testid="fl-eight-pm-record">
        {eightPmRecordLine(eightPmRecordOf(data.settled))}
      </p>
      <p className="sub fl-pill-rec" data-testid="fl-pre-open-record">
        {preOpenRecordLine(preOpenRecordOf(data.settled))}
      </p>
      <div className="ch-small">
        <p className="sub ch-fine" data-testid="fl-record-line">
          {FLAGS_RECORD_LINE}
        </p>
        <p className="sub ch-fine" data-testid="fl-pulled-back-line">
          {PULLED_BACK_LINE}
        </p>
        <p className="sub ch-fine" data-testid="fl-wide-range-line">
          {FLAG_WIDE_RANGE_LINE}
        </p>
        <p className="sub ch-fine" data-testid="fl-eight-pm-line">
          {EIGHT_PM_LINE}
        </p>
        <p className="sub ch-fine" data-testid="fl-pre-open-about">
          {PRE_OPEN_LINE}
        </p>
        <p className="sub ch-fine" data-testid="fl-check">
          {flagCheckLine(flagCheckOf(data.allNights, data.settled))}
        </p>
      </div>
    </div>
  )
}

/** The list's rule, test and limits, folded, as the page's notes: the heading is the fold's button. */
function Notes() {
  return (
    <div className="xf-part" data-testid="fl-notes">
      <details className="ch-fold sw-notes">
        <summary>
          <ChevronRight className="chev" aria-hidden />
          <h3 id="fl-notes-h">Notes</h3>
          <span className="ch-fold-top">{`${FLAGS_NOTES.length} notes`}</span>
        </summary>
        <ul className="dt-notes">
          {FLAGS_NOTES.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </details>
    </div>
  )
}

/**
 * After-hours flags (owner 2026-12-17), the first card on Pre & after hours: what the test year showed, in its own box,
 * then the newest night's flags in the order they were flagged, each new one at the bottom (as loaded:
 * lib/afterhours-flags sortFlags), with a Price now from the flag price while
 * a flag is open (components/extended/FlagsList), the record of settled flags with the check after 20 nights, the 6
 * nights before it folded, and the notes folded. Before the first night, one line says when the list starts. The
 * After-hours forecast card's markup and styles (components/extended/AfterhoursCard), its ids and test ids `fl-`. A flag
 * is a rule match, not a recommendation: the order is a sort, with no rank, score or chance, and nothing places an
 * order.
 */
export function FlagsCard({ data, refresh }: { data: FlagsData; refresh?: RefreshFlagsNow }) {
  const [newest, ...earlier] = data.nights
  if (!newest) {
    return (
      <section className="card card-pad enter" aria-labelledby="fl-h" data-testid="fl-card">
        <div className="section-head ch-head">
          <h2 id="fl-h">{FLAGS_TITLE}</h2>
        </div>
        <p className="sub sw-empty" data-testid="fl-empty">
          {FLAGS_EMPTY_LINE}
        </p>
      </section>
    )
  }
  return (
    <section className="card card-pad enter" aria-labelledby="fl-h" data-testid="fl-card">
      <FlagsNewest key={newest.night.night} night={newest.night} rows={newest.rows} refresh={refresh} />
      <Record data={data} />
      {earlier.length > 0 && (
        <div className="xf-part">
          <div className="section-head ch-head">
            <h3 id="fl-earlier-h">Earlier nights</h3>
            <span className="label">settled flags · from the flag price</span>
          </div>
          {earlier.slice(0, EARLIER).map(({ night, rows }) => (
            <FlagsFold key={night.night} night={night} rows={rows} />
          ))}
        </div>
      )}
      <Notes />
    </section>
  )
}
