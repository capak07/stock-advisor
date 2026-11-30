import Link from 'next/link'
import { shortDay } from '@/lib/dates'
import { LIKELY_HIGH_NOTE, reachedLikelyHigh, type ChancePick } from '@/lib/chance'
import { fmtMoney, fmtPct, fmtPrice } from '@/lib/format'
import { tickerHref } from '@/lib/ticker'

const usdSigned = (value: number) => fmtMoney(value, { prefix: 'US$', digits: 2, signed: true })
const toneOf = (value: number) => (value > 0 ? 'gain' : value < 0 ? 'loss' : '')

/** "Tuesday, Dec 1" */
const dayTitle = (day: string) =>
  `${new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'UTC' })}, ${shortDay(day)}`

/** The result on US$100 at the open: what a settled pick did, or why it has no result. */
function Result({ p }: { p: ChancePick }) {
  if (p.status === 'open') return <span className="sub">Not settled yet</span>
  if (p.status === 'no_price' || p.resultPct === null) return <span className="sub">No price</span>
  const tone = toneOf(p.resultPct)
  return (
    <>
      <span className={`num ${tone}`}>{p.status === 'hit' ? 'Reached +5%' : fmtPct(p.resultPct)}</span>
      <div className={`sub num ${tone}`}>{usdSigned(p.resultPct)}</div>
    </>
  )
}

function Row({ p }: { p: ChancePick }) {
  const mid = reachedLikelyHigh(p)
  return (
    <tr data-testid="chance-pick">
      <td className="num">{p.rank}</td>
      <td>
        <Link className="sym" href={tickerHref(p.symbol, 'stock')}>
          {p.symbol}
        </Link>
        {p.name && <div className="sub">{p.name}</div>}
      </td>
      <td className="r num">{`${Math.round(p.chance * 100)}%`}</td>
      <td>
        <span className="num">{`Likely high ${fmtPct(p.highMidPct)}`}</span>
        {mid !== null && <div className="sub">{mid ? 'Reached the likely high' : 'Below the likely high'}</div>}
      </td>
      <td className="r">
        <span className="num">{fmtPrice(p.prevClose, 'USD')}</span>
        {p.prevChange !== null && <div className={`sub num ${toneOf(p.prevChange)}`}>{fmtPct(p.prevChange * 100)}</div>}
      </td>
      <td className="r">
        <Result p={p} />
      </td>
    </tr>
  )
}

/**
 * One morning's list: the picks by rank with the model's chance of reaching +5% above the open, its
 * likely high, the previous close and its move, and, once settled, what US$100 at the open did. With `note`,
 * the likely-high note follows the table (the page shows it once, under the newest list). Display only:
 * nothing is ordered.
 */
export function ChanceList({ day, picks, note = false }: { day: string; picks: ChancePick[]; note?: boolean }) {
  const id = `chance-${day}-h`
  return (
    <section className="card card-pad enter" aria-labelledby={id} data-testid="chance-list">
      <div className="section-head" style={{ marginBottom: 4 }}>
        <h2 id={id}>{dayTitle(day)}</h2>
        <span className="label">US$100 at the open each</span>
      </div>
      <div className="dt-scroll">
        <table className="data-table dt-table" aria-labelledby={id}>
          <thead>
            <tr>
              <th>#</th>
              <th>Stock</th>
              <th className="r">Chance of +5%</th>
              <th>Day&apos;s high</th>
              <th className="r">Previous close</th>
              <th className="r">Result</th>
            </tr>
          </thead>
          <tbody>
            {picks.map((p) => (
              <Row key={p.id} p={p} />
            ))}
          </tbody>
        </table>
      </div>
      {note && (
        <p className="sub" style={{ margin: '12px 0 0' }} data-testid="chance-note">
          {LIKELY_HIGH_NOTE}
        </p>
      )}
    </section>
  )
}
