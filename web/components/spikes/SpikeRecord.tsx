import { K, toneOf } from '@/components/ListCells'
import { fmtMoney, fmtPct } from '@/lib/format'
import {
  PLAN15_LINE,
  RESEARCH_LINE,
  missesLine,
  partialMornings,
  tallyOf,
  topOfEachDay,
  up50Line,
  type SpikeDay,
  type SpikeRow,
  type SpikeTally,
} from '@/lib/spikes'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const LISTS = [
  { list: 'A', label: 'List A', testId: 'spike-record-a' },
  { list: 'F', label: 'List F', testId: 'spike-record-f' },
  { list: 'either', label: 'Either list', testId: 'spike-record-either' },
] as const

/** The data columns after the list's name. */
const COLS = 8

/** A share of `names`, as "(66.7%)". */
const shareOf = (n: number, names: number): string => `(${((n / names) * 100).toFixed(1)}%)`

/** US$100 at the plan's mean result, signed: "+US$3.33". */
const usd = (fraction: number): string => fmtMoney(fraction * 100, { prefix: 'US$', digits: 2, signed: true })

/**
 * One list's row: its names and mornings, how many doubled from the open (and the share), rose 50% or more from it, the
 * median close from the open, how many closed above it, how many reached +15% above it (and the share) and the +15%
 * plan on US$100 (owner 2026-12-09); or that nothing is settled yet, or that its mornings had no names.
 */
function Row({ label, testId, t }: { label: string; testId: string; t: SpikeTally }) {
  const empty = t.mornings === 0 ? 'Nothing settled yet' : t.names === 0 ? `No names on ${plural(t.mornings, 'morning')}` : null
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
        <K>Names</K>
        <span className="num">{t.names}</span>
      </td>
      <td role="cell">
        <K>Mornings</K>
        <span className="num">{t.mornings}</span>
      </td>
      <td role="cell">
        <K>Doubled</K>
        <span className="num">{t.doubled}</span>{' '}
        <span className="ch-of">{shareOf(t.doubled, t.names)}</span>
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
      <td role="cell">
        <K>Reached +15%</K>
        <span className="num">{t.up15}</span> <span className="ch-of">{shareOf(t.up15, t.names)}</span>
      </td>
      <td role="cell">
        <K>+15% plan per US$100</K>
        {t.plan15 === null ? (
          <span className="num sub">—</span>
        ) : (
          <span className={`num ${toneOf(t.plan15)}`.trimEnd()}>{usd(t.plan15)}</span>
        )}
      </td>
    </tr>
  )
}

/**
 * The record since the first list (owner 2026-12-07: a small table, as on +5% Chance), over the top 10 each morning
 * showed (lib/spikes topOfEachDay, ranked from all that morning's `rows`, of any status), from settled rows on settled
 * mornings only (void and no-price rows left out, lib/spikes tallyOf), every result from the listing day's open (owner
 * 2026-12-08): for each morning's top stock alone ("Top stock", tallied as either list; owner 2026-12-09), List A,
 * List F and either list, the names and mornings, how many doubled, rose 50% or more, the median close, how many
 * closed above the open, how many reached +15% above it and the +15% plan on US$100. Under it, the plan's line; how many
 * partial mornings List F leaves out; the listed
 * stocks that rose 50% or more and how many were in the top 10; every cheap stock that doubled and how many of those
 * were listed and in the top 10 (the misses); and the research line. A watch list's record, not a strategy's: nothing
 * is ordered.
 */
export function SpikeRecord({ rows, days }: { rows: SpikeRow[]; days: SpikeDay[] }) {
  const top = topOfEachDay(rows)
  const partial = partialMornings(days)
  return (
    <section className="card card-pad enter" aria-labelledby="spike-record-h" data-testid="spike-record">
      <div className="section-head ch-head">
        <h2 id="spike-record-h">Record</h2>
        <span className="label">top 10 each morning, from the open, since the first list</span>
      </div>
      <table role="table" className="ch-rec sw-rec" aria-labelledby="spike-record-h">
        <colgroup>
          <col className="ch-rec-grp" />
          {Array.from({ length: COLS }, (_, i) => (
            <col key={i} />
          ))}
        </colgroup>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">
              <span className="sr-only">List</span>
            </th>
            <th role="columnheader">Names</th>
            <th role="columnheader">Mornings</th>
            <th role="columnheader">Doubled</th>
            <th role="columnheader">Up 50%+</th>
            <th role="columnheader">Median close</th>
            <th role="columnheader">Closed up</th>
            <th role="columnheader">Reached +15%</th>
            <th role="columnheader">+15% plan per US$100</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          <Row label="Top stock" testId="spike-record-top" t={tallyOf(topOfEachDay(rows, 1), days, 'either')} />
          {LISTS.map(({ list, label, testId }) => (
            <Row key={list} label={label} testId={testId} t={tallyOf(top, days, list)} />
          ))}
        </tbody>
      </table>
      <div className="ch-small">
        {partial > 0 && (
          <p className="sw-partial" data-testid="spike-partial">
            {`List F leaves out ${plural(partial, 'partial morning')} (too few floats).`}
          </p>
        )}
        <p className="sub ch-fine" data-testid="spike-plan15">
          {PLAN15_LINE}
        </p>
        <p className="sub ch-fine" data-testid="spike-up50">
          {up50Line(days, rows)}
        </p>
        <p className="sub ch-fine" data-testid="spike-misses">
          {missesLine(days, rows)}
        </p>
        <p className="sub ch-fine" data-testid="spike-research">
          {RESEARCH_LINE}
        </p>
      </div>
    </section>
  )
}
