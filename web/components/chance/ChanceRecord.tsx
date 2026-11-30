import { modelLine, testLine, type ChanceModel, type ChanceTally } from '@/lib/chance'
import { fmtMoney } from '@/lib/format'

const usdSigned = (value: number) => fmtMoney(value, { prefix: 'US$', digits: 2, signed: true })
const toneOf = (value: number) => (value > 0 ? 'gain' : value < 0 ? 'loss' : '')

function Group({ t }: { t: ChanceTally }) {
  if (t.settled === 0) {
    return <li data-testid={`chance-record-${t.top}`}>{`Top ${t.top}: no settled picks yet`}</li>
  }
  return (
    <li data-testid={`chance-record-${t.top}`}>
      <span className="dt-outcome">{`Top ${t.top}: ${t.hits} of ${t.settled} reached +5%`}</span>
      {` · ${t.reachedMid} of ${t.settled} reached the likely high · US$100 a pick: `}
      <span className={`num ${toneOf(t.dollars)}`}>{usdSigned(t.dollars)}</span>
      {' before costs, '}
      <span className={`num ${toneOf(t.dollarsNet)}`}>{usdSigned(t.dollarsNet)}</span>
      {' after the estimated spread'}
    </li>
  )
}

/**
 * The record of the settled picks by the rank stored at listing (top 3, 5 and 10): how many reached +5%
 * and their likely high, and the US$100-a-pick totals before and after the estimated spread; then the
 * newest weekly test's line and the model's age (trained on, data to) when a model exists. Paper: nothing is ordered.
 */
export function ChanceRecord({ records, model }: { records: ChanceTally[]; model: ChanceModel | null }) {
  const line = model ? testLine(model) : ''
  return (
    <section className="card card-pad enter" aria-labelledby="chance-record-h">
      <div className="section-head" style={{ marginBottom: 4 }}>
        <h2 id="chance-record-h">Record</h2>
        <span className="label">settled picks</span>
      </div>
      <ul className="dt-lines">
        {records.map((t) => (
          <Group key={t.top} t={t} />
        ))}
      </ul>
      {line && (
        <p className="sub" style={{ margin: '12px 0 0' }} data-testid="chance-test-line">
          {line}
        </p>
      )}
      {model && (
        <p className="sub" style={{ margin: line ? '4px 0 0' : '12px 0 0' }} data-testid="chance-model-line">
          {modelLine(model)}
        </p>
      )}
    </section>
  )
}
