import { fmtPct } from '@/lib/format'
import {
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

/**
 * "List A: 3 names on 2 mornings · 2 doubled the next day (66.7%) · 2 up 50% or more · median next close +50.0% ·
 * 2 of 3 closed up"; "List A: no names on 1 morning"; "List A: nothing settled yet".
 */
export function tallyLine(label: string, t: SpikeTally): string {
  if (t.mornings === 0) return `${label}: nothing settled yet`
  if (t.names === 0) return `${label}: no names on ${plural(t.mornings, 'morning')}`
  const parts = [
    `${label}: ${plural(t.names, 'name')} on ${plural(t.mornings, 'morning')}`,
    `${t.doubled} doubled the next day (${((t.doubled / t.names) * 100).toFixed(1)}%)`,
    `${t.up50} up 50% or more`,
    t.medianClose === null ? null : `median next close ${fmtPct(t.medianClose * 100)}`,
    `${t.closedUp} of ${t.names} closed up`,
  ]
  return parts.filter((p) => p !== null).join(' · ')
}

const LISTS = [
  { list: 'A', label: 'List A', testId: 'spike-record-a' },
  { list: 'F', label: 'List F', testId: 'spike-record-f' },
  { list: 'either', label: 'Either list', testId: 'spike-record-either' },
] as const

/**
 * The record since the first list, over the top 10 each morning showed (lib/spikes topOfEachDay, ranked from all that
 * morning's `rows`, of any status), from settled rows on settled mornings only (void and no-price rows left out,
 * lib/spikes tallyOf): for List A, List F and either list, the names and mornings, how many doubled the next day,
 * rose 50% or more, the median next close against J's close and how many closed up; how many partial mornings List
 * F leaves out; then the listed stocks that rose 50% or more and how many were in the top 10, every cheap stock that
 * doubled and how many of those were listed and in the top 10 (the misses), and the research line beside it. A
 * watch list's record, not a strategy's: nothing is ordered.
 */
export function SpikeRecord({ rows, days }: { rows: SpikeRow[]; days: SpikeDay[] }) {
  const top = topOfEachDay(rows)
  const partial = partialMornings(days)
  return (
    <section className="card card-pad enter" aria-labelledby="spike-record-h" data-testid="spike-record">
      <div className="section-head" style={{ marginBottom: 4 }}>
        <h2 id="spike-record-h">Record</h2>
        <span className="label">top 10 each morning, since the first list</span>
      </div>
      <ul className="dt-lines">
        {LISTS.map(({ list, label, testId }) => (
          <li key={list} data-testid={testId}>
            {tallyLine(label, tallyOf(top, days, list))}
          </li>
        ))}
      </ul>
      {partial > 0 && (
        <p className="sub" style={{ margin: '8px 0 0' }} data-testid="spike-partial">
          {`List F leaves out ${plural(partial, 'partial morning')} (too few floats).`}
        </p>
      )}
      <p className="sub" style={{ margin: '12px 0 0' }} data-testid="spike-up50">
        {up50Line(days, rows)}
      </p>
      <p className="sub" style={{ margin: '4px 0 0' }} data-testid="spike-misses">
        {missesLine(days, rows)}
      </p>
      <p className="sub" style={{ margin: '4px 0 0' }} data-testid="spike-research">
        {RESEARCH_LINE}
      </p>
    </section>
  )
}
