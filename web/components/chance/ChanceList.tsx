import { ChevronRight, Info } from 'lucide-react'
import Link from 'next/link'
import { shortDay } from '@/lib/dates'
import {
  LIKELY_HIGH_NOTE,
  modelRankLine,
  orderLine,
  premarketCell,
  reachedLikelyHigh,
  recordOf,
  topLine,
  type ChancePick,
} from '@/lib/chance'
import { fmtMoney, fmtPct, fmtPrice } from '@/lib/format'
import { tickerHref } from '@/lib/ticker'

const usdSigned = (value: number) => fmtMoney(value, { prefix: 'US$', digits: 2, signed: true })
const toneOf = (value: number) => (value > 0 ? 'gain' : value < 0 ? 'loss' : '')

/** "Tuesday, Dec 1" */
const dayTitle = (day: string) =>
  `${new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'UTC' })}, ${shortDay(day)}`

/** The picks a list shows: the top 10 of the day's 30. */
const SHOWN = 10

/** The faint lines drawn after these ranks, matching the record's top 3 and top 5. */
const CUTS = [3, 5]

/** A value's label in the phone layout (each pick a stacked block); screen readers hear the column head instead. */
const K = ({ children }: { children: string }) => (
  <span className="ch-k" aria-hidden="true">
    {children}
  </span>
)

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

/** The pre-market column: the move (coloured) over its price and time, why there is none, or a dash before the reading. */
function Premarket({ p }: { p: ChancePick }) {
  const cell = premarketCell(p)
  if (cell === null)
    return (
      <span className="num sub">
        <span aria-hidden="true">—</span>
        <span className="sr-only">No reading</span>
      </span>
    )
  return (
    <>
      <span className={cell.move === null ? 'sub ch-none' : `num ch-move ${toneOf(cell.move)}`.trimEnd()}>{cell.value}</span>
      {cell.sub && <div className={cell.move === null ? 'sub' : 'sub num'}>{cell.sub}</div>}
    </>
  )
}

function Row({ p }: { p: ChancePick }) {
  const mid = reachedLikelyHigh(p)
  const model = modelRankLine(p)
  return (
    <tr role="row" data-testid="chance-pick">
      <td role="cell" className="ch-rk num">
        {p.rank}
      </td>
      <td role="cell" className="ch-stock">
        <Link className="sym" href={tickerHref(p.symbol, 'stock')}>
          {p.symbol}
        </Link>
        {p.name && <div className="sub ch-name">{p.name}</div>}
      </td>
      <td role="cell" className="ch-pre r" data-testid="chance-premarket">
        <K>Pre-market</K>
        <Premarket p={p} />
      </td>
      <td role="cell" className="ch-chance r">
        <K>Chance of +5%</K>
        <span className="num">{`${Math.round(p.chance * 100)}%`}</span>
        {model && (
          <div className="sub" data-testid="chance-model-rank">
            {model}
          </div>
        )}
      </td>
      <td role="cell" className="ch-high r">
        <K>Likely high</K>
        <span className="num">{fmtPct(p.highMidPct)}</span>
        {mid !== null && <div className="sub">{mid ? 'Reached it' : 'Below it'}</div>}
      </td>
      <td role="cell" className="ch-prev r">
        <K>Previous close</K>
        <span className="num">{fmtPrice(p.prevClose, 'USD')}</span>
        {p.prevChange !== null && <div className={`sub num ${toneOf(p.prevChange)}`}>{fmtPct(p.prevChange * 100)}</div>}
      </td>
      <td role="cell" className="ch-result r">
        <K>Result</K>
        <Result p={p} />
      </td>
    </tr>
  )
}

/** The faint "Top 3" / "Top 5" line between two rows: a reading aid, hidden from screen readers (each row says its rank). */
const Cut = ({ top }: { top: number }) => (
  <tr className="ch-cut" aria-hidden="true">
    <td colSpan={7}>
      <div className="ch-cut-line">
        <span>{`Top ${top}`}</span>
      </div>
    </td>
  </tr>
)

/**
 * A morning's table: its top 10 by rank, with a line after ranks 3 and 5 when more rows follow. Below 768px each
 * row becomes a stacked block (styles/pages.css .ch-table), each value under its label (K). The explicit roles keep
 * the table's semantics for screen readers once CSS turns its rows into grids.
 */
function PickTable({ picks, labelledBy }: { picks: ChancePick[]; labelledBy: string }) {
  const rows = picks.filter((p) => p.rank <= SHOWN).sort((a, b) => a.rank - b.rank)
  const last = rows.at(-1)?.rank ?? 0
  return (
    <div className="dt-scroll">
      <table role="table" className="data-table ch-table" aria-labelledby={labelledBy}>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">#</th>
            <th role="columnheader">Stock</th>
            <th role="columnheader" className="r">
              Pre-market
            </th>
            <th role="columnheader" className="r">
              Chance of +5%
            </th>
            <th role="columnheader" className="r">
              Likely high
            </th>
            <th role="columnheader" className="r">
              Previous close
            </th>
            <th role="columnheader" className="r">
              Result
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.flatMap((p) => [
            <Row key={p.id} p={p} />,
            ...(CUTS.includes(p.rank) && last > p.rank ? [<Cut key={`cut-${p.rank}`} top={p.rank} />] : []),
          ])}
        </tbody>
      </table>
    </div>
  )
}

/** How the morning was ranked (lib/chance orderLine). */
const OrderLine = ({ picks }: { picks: ChancePick[] }) => (
  <p className="sub ch-order" data-testid="chance-order-line">
    {orderLine(picks)}
  </p>
)

/**
 * The newest morning's list, a card: its day and the stake, how it was ranked, and the top 10 with each pick's
 * pre-market move (its own column: the list is ranked by it) over its price and time, the model's chance of
 * reaching +5% above the open over its rank of the 30 ("Model #4 of 30"), its likely high (and, once settled,
 * whether the high got there), the previous close and its move, and, once settled, what US$100 at the open did.
 * With `note`, the likely-high note follows (the page shows it once). Display only: nothing is ordered.
 */
export function ChanceList({ day, picks, note = false }: { day: string; picks: ChancePick[]; note?: boolean }) {
  const id = `chance-${day}-h`
  return (
    <section className="card card-pad enter" aria-labelledby={id} data-testid="chance-list">
      <div className="section-head ch-head">
        <h2 id={id}>{dayTitle(day)}</h2>
        <span className="label">US$100 at the open each</span>
      </div>
      <OrderLine picks={picks} />
      <PickTable picks={picks} labelledBy={id} />
      {note && (
        <p className="sub ch-note" data-testid="chance-note">
          <Info aria-hidden />
          <span>{LIKELY_HIGH_NOTE}</span>
        </p>
      )}
    </section>
  )
}

/**
 * An earlier morning, folded (closed) to one line: its day, how many of its settled top 3 reached +5% and their
 * total after the estimated spread on US$100 each; open, its order line and the same table as the newest list.
 * Display only: nothing is ordered.
 */
export function ChanceFold({ day, picks }: { day: string; picks: ChancePick[] }) {
  const id = `chance-${day}-h`
  const top = recordOf(picks, 3)
  const line = topLine(top)
  return (
    <details className="ch-fold" data-testid="chance-earlier">
      <summary>
        <ChevronRight className="chev" aria-hidden />
        <span className="ch-fold-day" id={id}>
          {dayTitle(day)}
        </span>
        <span className="ch-fold-top">
          {line.lead}
          {line.count && <b>{line.count}</b>}
          {line.tail}
        </span>
        {top.settled > 0 && (
          <span className="ch-fold-net">
            <span className="ch-fold-lbl">after the spread </span>
            <span className={`num ${toneOf(top.dollarsNet)}`}>{usdSigned(top.dollarsNet)}</span>
          </span>
        )}
      </summary>
      <div className="ch-fold-body">
        <OrderLine picks={picks} />
        <PickTable picks={picks} labelledBy={id} />
      </div>
    </details>
  )
}
