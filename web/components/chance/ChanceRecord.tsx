import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import {
  BEST_LINE,
  HEAVY_VOLUME_LINE,
  SHORT_SURGE_LINE,
  STRONG_LINE,
  STUDY_LINE,
  WIDE_RANGE_LINE,
  modelLine,
  testLine,
  type BestTally,
  type ChanceComparison,
  type ChanceModel,
  type ChanceOrder,
  type ChanceTally,
  type PillTally,
  type ShortSurgeTally,
  type StrongTally,
} from '@/lib/chance'
import { fmtMoney } from '@/lib/format'

const usdSigned = (value: number) => fmtMoney(value, { prefix: 'US$', digits: 2, signed: true })
const toneOf = (value: number) => (value > 0 ? 'gain' : value < 0 ? 'loss' : '')

/** A value's label in the phone layout (each row a small grid); screen readers hear the column head instead. */
const K = ({ children }: { children: string }) => (
  <span className="ch-k" aria-hidden="true">
    {children}
  </span>
)

/** One group's row: how many reached +5% and their likely high, and the US$100-a-pick totals before and after costs. */
function Row({ t, label, testId }: { t: ChanceTally; label: string; testId: string }) {
  if (t.settled === 0) {
    return (
      <tr role="row" data-testid={testId}>
        <td role="rowheader">{label}</td>
        <td role="cell" colSpan={4} className="sub">
          No settled picks yet
        </td>
      </tr>
    )
  }
  return (
    <tr role="row" data-testid={testId}>
      <td role="rowheader">{label}</td>
      <td role="cell">
        <K>Reached +5%</K>
        <span className="num">{t.hits}</span> <span className="ch-of">{`of ${t.settled}`}</span>
      </td>
      <td role="cell">
        <K>Reached likely high</K>
        <span className="num">{t.reachedMid}</span> <span className="ch-of">{`of ${t.settled}`}</span>
      </td>
      <td role="cell">
        <K>Before costs</K>
        <span className={`num ${toneOf(t.dollars)}`.trimEnd()}>{usdSigned(t.dollars)}</span>
      </td>
      <td role="cell">
        <K>After the spread</K>
        <span className={`num ${toneOf(t.dollarsNet)}`.trimEnd()}>{usdSigned(t.dollarsNet)}</span>
      </td>
    </tr>
  )
}

/**
 * The record's table: `first` names its first column for screen readers (visually blank). The explicit roles keep
 * its semantics once the phone layout turns its rows into grids; each row's label is its row header.
 */
function Table({ id, first, label, children }: { id: string; first: string; label: string; children: ReactNode }) {
  return (
    <table role="table" className="ch-rec" id={id} aria-label={label}>
      <colgroup>
        <col className="ch-rec-grp" />
        <col />
        <col />
        <col />
        <col />
      </colgroup>
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader">
            <span className="sr-only">{first}</span>
          </th>
          <th role="columnheader">Reached +5%</th>
          <th role="columnheader">Reached likely high</th>
          <th role="columnheader">Before costs</th>
          <th role="columnheader">After the spread</th>
        </tr>
      </thead>
      <tbody role="rowgroup">{children}</tbody>
    </table>
  )
}

/**
 * The two orders on the same mornings (those ranked by the pre-market move), folded and closed: the page's own order
 * first (on +5% Chance each top N as listed, then the model's top N; on Model top 10 the model's, then the pre-market
 * order's). Until such a morning has settled picks, one line says so.
 */
function Comparison({ comparisons, order }: { comparisons: ChanceComparison[]; order: ChanceOrder }) {
  if (comparisons.length === 0) return null
  const mornings = comparisons[0].mornings
  if (mornings === 0) {
    return (
      <p className="sub ch-fine" data-testid="chance-compare-mornings">
        No settled morning ranked by the pre-market move yet.
      </p>
    )
  }
  return (
    <details className="ch-fold ch-compare">
      <summary>
        <ChevronRight className="chev" aria-hidden />
        <span data-testid="chance-compare-mornings">
          {order === 'model' ? 'Against the pre-market order ' : "Against the model's own order "}
          <span className="sub">{`· the same ${mornings} morning${mornings === 1 ? '' : 's'} ranked by the pre-market move`}</span>
        </span>
      </summary>
      <div className="ch-fold-body">
        <Table id="chance-compare-table" first="Order" label="The pre-market order against the model's order">
          {comparisons.flatMap((c) => {
            const listed = (
              <Row
                key={`listed-${c.listed.top}`}
                t={c.listed}
                label={order === 'model' ? `Pre-market top ${c.listed.top}` : `Top ${c.listed.top} as listed`}
                testId={`chance-compare-listed-${c.listed.top}`}
              />
            )
            const model = (
              <Row key={`model-${c.model.top}`} t={c.model} label={`Model's top ${c.model.top}`} testId={`chance-compare-model-${c.model.top}`} />
            )
            return order === 'model' ? [model, listed] : [listed, model]
          })}
        </Table>
      </div>
    </details>
  )
}

/**
 * The record of the settled picks by the rank stored at listing (the top stock alone, as "Top stock" (owner
 * 2026-12-08), and the top 3, 5 and 10, every morning since the first list), as a small table: how many reached +5% and their likely high, and the US$100-a-pick totals before and
 * after the estimated spread. Under it, folded, the pre-market order against the model's on the same mornings; then
 * the small print: the day the order changed (`changed`), the newest weekly test's line (the model's order), the
 * fixed study line and the model's age (trained on, data to) when a model exists. With `order` 'model' (the Model top
 * 10 page) the records are the model's own top N and the comparison is against the pre-market order. Paper: nothing
 * is ordered.
 */
export function ChanceRecord({
  records,
  comparisons,
  changed,
  model,
  order = 'listed',
  best,
  strong,
  shortSurge,
  heavyVolume,
  wideRange,
}: {
  records: ChanceTally[]
  comparisons: ChanceComparison[]
  changed: string | null
  model: ChanceModel | null
  order?: ChanceOrder
  /** +5% Chance's Best picks (lib/chance bestRecordOf); the Model top 10 page passes none. */
  best?: BestTally
  /** +5% Chance's Strong stocks (lib/chance strongRecordOf); the Model top 10 page passes none. */
  strong?: StrongTally
  /** +5% Chance's Short surge stocks (lib/chance shortSurgeRecordOf); the Model top 10 page passes none. */
  shortSurge?: ShortSurgeTally
  /** +5% Chance's Heavy volume stocks (lib/chance heavyVolumeRecordOf); the Model top 10 page passes none. */
  heavyVolume?: PillTally
  /** +5% Chance's Wide range stocks (lib/chance wideRangeRecordOf); the Model top 10 page passes none. */
  wideRange?: PillTally
}) {
  const line = model ? testLine(model) : ''
  return (
    <section className="card card-pad enter" aria-labelledby="chance-record-h">
      <div className="section-head ch-head">
        <h2 id="chance-record-h">Record</h2>
        <span className="label">settled picks · US$100 each</span>
      </div>
      <Table id="chance-record-table" first="Group" label="Record of the settled picks">
        {records.map((t) => (
          <Row key={t.top} t={t} label={t.top === 1 ? 'Top stock' : `Top ${t.top}`} testId={`chance-record-${t.top}`} />
        ))}
      </Table>
      {best && (
        <p className="sub ch-best-rec" data-testid="chance-best-record">
          {best.settled === 0
            ? 'Best: none settled yet'
            : `Best: ${best.settled} settled · high +10% on ${best.reached10} · +15% on ${best.reached15} · +20% on ${best.reached20}`}
        </p>
      )}
      {strong && (
        <p className="sub ch-strong-rec" data-testid="chance-strong-record">
          {strong.settled === 0
            ? 'Strong: none settled yet'
            : `Strong: ${strong.settled} settled · high +10% on ${strong.reached10} · +15% on ${strong.reached15} · +20% on ${strong.reached20}`}
        </p>
      )}
      {shortSurge && (
        <p className="sub ch-surge-rec" data-testid="chance-short-surge-record">
          {shortSurge.settled === 0
            ? 'Short surge: none settled yet'
            : `Short surge: ${shortSurge.settled} settled · high +5% on ${shortSurge.reached5} · +10% on ${shortSurge.reached10}`}
        </p>
      )}
      {heavyVolume && (
        <p className="sub ch-heavy-rec" data-testid="chance-heavy-volume-record">
          {heavyVolume.settled === 0
            ? 'Heavy volume: none settled yet'
            : `Heavy volume: ${heavyVolume.settled} settled · high +5% on ${heavyVolume.reached5} · +10% on ${heavyVolume.reached10}`}
        </p>
      )}
      {wideRange && (
        <p className="sub ch-wide-rec" data-testid="chance-wide-range-record">
          {wideRange.settled === 0
            ? 'Wide range: none settled yet'
            : `Wide range: ${wideRange.settled} settled · high +5% on ${wideRange.reached5} · +10% on ${wideRange.reached10}`}
        </p>
      )}
      <Comparison comparisons={comparisons} order={order} />
      <div className="ch-small">
        {changed && (
          <p className="sub ch-fine" data-testid="chance-order-changed">
            {changed}
          </p>
        )}
        {line && (
          <p className="sub ch-fine" data-testid="chance-test-line">
            {line}
          </p>
        )}
        {best && (
          <p className="sub ch-fine" data-testid="chance-best-line">
            {BEST_LINE}
          </p>
        )}
        {strong && (
          <p className="sub ch-fine" data-testid="chance-strong-line">
            {STRONG_LINE}
          </p>
        )}
        {shortSurge && (
          <p className="sub ch-fine" data-testid="chance-short-surge-line">
            {SHORT_SURGE_LINE}
          </p>
        )}
        {heavyVolume && (
          <p className="sub ch-fine" data-testid="chance-heavy-volume-line">
            {HEAVY_VOLUME_LINE}
          </p>
        )}
        {wideRange && (
          <p className="sub ch-fine" data-testid="chance-wide-range-line">
            {WIDE_RANGE_LINE}
          </p>
        )}
        <p className="sub ch-fine" data-testid="chance-study-line">
          {STUDY_LINE}
        </p>
        {model && (
          <p className="sub ch-fine" data-testid="chance-model-line">
            {modelLine(model)}
          </p>
        )}
      </div>
    </section>
  )
}
