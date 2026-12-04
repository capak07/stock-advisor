import Link from 'next/link'
import { shortDay } from '@/lib/dates'
import {
  LIKELY_HIGH_NOTE,
  MODEL_ORDER_TITLE,
  PREMARKET_ORDER_TITLE,
  hasBothOrders,
  listedLine,
  modelOrderLine,
  modelRankLine,
  modelTop,
  reachedLikelyHigh,
  type ChancePick,
} from '@/lib/chance'
import { fmtMoney, fmtPct, fmtPrice } from '@/lib/format'
import { premarketLine } from '@/lib/premarket'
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

/** The picks a list shows: the top 10 of the day's 30. */
const SHOWN = 10

/**
 * The order a table is in: as listed (by `rank`; under each chance, the model's rank) or the model's (by
 * `modelRank`; under each chance, where the list as ranked put the pick, of the morning's `count` picks).
 */
type Order = { by: 'listed' } | { by: 'model'; count: number }

const LISTED: Order = { by: 'listed' }

function Row({ p, order }: { p: ChancePick; order: Order }) {
  const mid = reachedLikelyHigh(p)
  const byModel = order.by === 'model'
  const other = order.by === 'model' ? listedLine(p, order.count) : modelRankLine(p)
  const premarket = premarketLine(p)
  const premarketTone = p.premarketStatus === 'priced' && p.premarketMove !== null ? toneOf(p.premarketMove) : ''
  return (
    <tr data-testid={byModel ? 'chance-model-pick' : 'chance-pick'}>
      <td className="num">{byModel ? p.modelRank : p.rank}</td>
      <td>
        <Link className="sym" href={tickerHref(p.symbol, 'stock')}>
          {p.symbol}
        </Link>
        {p.name && <div className="sub">{p.name}</div>}
      </td>
      <td className="r">
        <span className="num">{`${Math.round(p.chance * 100)}%`}</span>
        {other && (
          <div className="sub" data-testid={byModel ? 'chance-listed-rank' : 'chance-model-rank'}>
            {other}
          </div>
        )}
      </td>
      <td>
        <span className="num">{`Likely high ${fmtPct(p.highMidPct)}`}</span>
        {mid !== null && <div className="sub">{mid ? 'Reached the likely high' : 'Below the likely high'}</div>}
      </td>
      <td className="r">
        <span className="num">{fmtPrice(p.prevClose, 'USD')}</span>
        {p.prevChange !== null && <div className={`sub num ${toneOf(p.prevChange)}`}>{fmtPct(p.prevChange * 100)}</div>}
        {premarket && (
          <div className={`sub num ${premarketTone}`} data-testid="chance-premarket">
            {premarket}
          </div>
        )}
      </td>
      <td className="r">
        <Result p={p} />
      </td>
    </tr>
  )
}

/** One order's table of the rows given, named by the element(s) `labelledBy` lists. */
function Table({ rows, order, labelledBy }: { rows: ChancePick[]; order: Order; labelledBy: string }) {
  return (
    <div className="dt-scroll">
      <table className="data-table dt-table" aria-labelledby={labelledBy}>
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
          {rows.map((p) => (
            <Row key={p.id} p={p} order={order} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** A morning's heading: its day and the stake. */
function DayHead({ id, day }: { id: string; day: string }) {
  return (
    <div className="section-head" style={{ marginBottom: 4 }}>
      <h2 id={id}>{dayTitle(day)}</h2>
      <span className="label">US$100 at the open each</span>
    </div>
  )
}

/** The likely-high note: the page shows it once, under the newest morning's list or lists. */
function Note() {
  return (
    <p className="sub" style={{ margin: '12px 0 0' }} data-testid="chance-note">
      {LIKELY_HIGH_NOTE}
    </p>
  )
}

/**
 * One morning's list: given the day's picks by rank (up to 30), the top 10 with the model's chance of reaching
 * +5% above the open and its rank by chance ("Model #4 of 30"), its likely high, the previous close and its move,
 * the pre-market move, and, once settled, what US$100 at the open did. A list not ranked by the pre-market move
 * says it is in the model's order (lib/chance modelOrderLine): a morning whose pre-market prices did not load (it
 * has readings, fewer than 80% answered) says they did not load; a morning with no reading at all (from before the
 * reading began) says "Ranked by the model's chance." and its rows show no pre-market line or model rank. With
 * `note`, the likely-high note follows the table (the page shows it once, under the newest list). Display only:
 * nothing is ordered.
 */
export function ChanceList({ day, picks, note = false }: { day: string; picks: ChancePick[]; note?: boolean }) {
  const id = `chance-${day}-h`
  const order = modelOrderLine(picks)
  return (
    <section className="card card-pad enter" aria-labelledby={id} data-testid="chance-list">
      <DayHead id={id} day={day} />
      {order && (
        <p className="sub" style={{ margin: '0 0 8px' }} data-testid="chance-order-line">
          {order}
        </p>
      )}
      <Table rows={picks.filter((p) => p.rank <= SHOWN)} order={LISTED} labelledBy={id} />
      {note && <Note />}
    </section>
  )
}

/**
 * One morning on the page. When its picks are in both orders (lib/chance hasBothOrders: the list was ranked by the
 * pre-market move), two lists under the one heading, side by side on a wide screen and stacked on a narrow one:
 * the list as ranked, as ChanceList shows it (`chance-list`), and the model's top 10 by chance
 * (`chance-model-list`), whose # is the model's rank and whose line under each chance says where the list as ranked
 * put the stock ("Listed #25 of 30"): a top pick of the model's that the pre-market move ranked low still shows.
 * Otherwise (a fallback morning, or a list from before the pre-market reading: one order) the one list, exactly as
 * ChanceList. With `note`, the likely-high note follows, once. Display only: nothing is ordered.
 */
export function ChanceMorning({ day, picks, note = false }: { day: string; picks: ChancePick[]; note?: boolean }) {
  if (!hasBothOrders(picks)) return <ChanceList day={day} picks={picks} note={note} />
  const id = `chance-${day}-h`
  const listed = `chance-${day}-listed-h`
  const model = `chance-${day}-model-h`
  return (
    <section className="card card-pad enter" aria-labelledby={id} data-testid="chance-morning">
      <DayHead id={id} day={day} />
      <div className="ch-two">
        <section aria-labelledby={`${id} ${listed}`} data-testid="chance-list">
          <h3 id={listed} className="ch-order">
            {PREMARKET_ORDER_TITLE}
          </h3>
          <Table rows={picks.filter((p) => p.rank <= SHOWN)} order={LISTED} labelledBy={`${id} ${listed}`} />
        </section>
        <section aria-labelledby={`${id} ${model}`} data-testid="chance-model-list">
          <h3 id={model} className="ch-order">
            {MODEL_ORDER_TITLE}
          </h3>
          <Table rows={modelTop(picks, SHOWN)} order={{ by: 'model', count: picks.length }} labelledBy={`${id} ${model}`} />
        </section>
      </div>
      {note && <Note />}
    </section>
  )
}
