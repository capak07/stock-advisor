import { STUDY_LINE, modelLine, testLine, type ChanceComparison, type ChanceModel, type ChanceTally } from '@/lib/chance'
import { fmtMoney } from '@/lib/format'

const usdSigned = (value: number) => fmtMoney(value, { prefix: 'US$', digits: 2, signed: true })
const toneOf = (value: number) => (value > 0 ? 'gain' : value < 0 ? 'loss' : '')

function Group({ t, label = `Top ${t.top}`, testId }: { t: ChanceTally; label?: string; testId: string }) {
  if (t.settled === 0) {
    return <li data-testid={testId}>{`${label}: no settled picks yet`}</li>
  }
  return (
    <li data-testid={testId}>
      <span className="dt-outcome">{`${label}: ${t.hits} of ${t.settled} reached +5%`}</span>
      {` · ${t.reachedMid} of ${t.settled} reached the likely high · US$100 a pick: `}
      <span className={`num ${toneOf(t.dollars)}`}>{usdSigned(t.dollars)}</span>
      {' before costs, '}
      <span className={`num ${toneOf(t.dollarsNet)}`}>{usdSigned(t.dollarsNet)}</span>
      {' after the estimated spread'}
    </li>
  )
}

/**
 * The two orders on the same mornings (those ranked by the pre-market move): each top N as listed, then the
 * model's top N. Nothing until such a morning has settled picks.
 */
function Comparison({ comparisons }: { comparisons: ChanceComparison[] }) {
  if (comparisons.length === 0) return null
  const mornings = comparisons[0].mornings
  if (mornings === 0) {
    return (
      <p className="sub" style={{ margin: '12px 0 0' }} data-testid="chance-compare-mornings">
        No settled morning ranked by the pre-market move yet.
      </p>
    )
  }
  return (
    <>
      <p className="sub" style={{ margin: '12px 0 4px' }} data-testid="chance-compare-mornings">
        {`On the same ${mornings} morning${mornings === 1 ? '' : 's'} ranked by the pre-market move:`}
      </p>
      <ul className="dt-lines" data-testid="chance-compare">
        {comparisons.flatMap((c) => [
          <Group key={`listed-${c.listed.top}`} t={c.listed} label={`Top ${c.listed.top} as listed`} testId={`chance-compare-listed-${c.listed.top}`} />,
          <Group key={`model-${c.model.top}`} t={c.model} label={`Model's top ${c.model.top}`} testId={`chance-compare-model-${c.model.top}`} />,
        ])}
      </ul>
    </>
  )
}

/**
 * The record of the settled picks by the rank stored at listing (top 3, 5 and 10, every morning since the first
 * list): how many reached +5% and their likely high, and the US$100-a-pick totals before and after the estimated
 * spread; the day the order changed (`changed`); the comparison of the pre-market order with the model's on the
 * mornings ranked by pre-market; then the newest weekly test's line (the model's order), the fixed study line and
 * the model's age (trained on, data to) when a model exists. Paper: nothing is ordered.
 */
export function ChanceRecord({
  records,
  comparisons,
  changed,
  model,
}: {
  records: ChanceTally[]
  comparisons: ChanceComparison[]
  changed: string | null
  model: ChanceModel | null
}) {
  const line = model ? testLine(model) : ''
  return (
    <section className="card card-pad enter" aria-labelledby="chance-record-h">
      <div className="section-head" style={{ marginBottom: 4 }}>
        <h2 id="chance-record-h">Record</h2>
        <span className="label">settled picks</span>
      </div>
      <ul className="dt-lines">
        {records.map((t) => (
          <Group key={t.top} t={t} testId={`chance-record-${t.top}`} />
        ))}
      </ul>
      {changed && (
        <p className="sub" style={{ margin: '8px 0 0' }} data-testid="chance-order-changed">
          {changed}
        </p>
      )}
      <Comparison comparisons={comparisons} />
      {line && (
        <p className="sub" style={{ margin: '12px 0 0' }} data-testid="chance-test-line">
          {line}
        </p>
      )}
      <p className="sub" style={{ margin: line ? '4px 0 0' : '12px 0 0' }} data-testid="chance-study-line">
        {STUDY_LINE}
      </p>
      {model && (
        <p className="sub" style={{ margin: '4px 0 0' }} data-testid="chance-model-line">
          {modelLine(model)}
        </p>
      )}
    </section>
  )
}
