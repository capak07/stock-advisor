'use client'

import { ChevronRight, Info, RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { K, Premarket, PriceNow, dayTitle, toneOf, type NowPrices } from '@/components/ListCells'
import { useLiveNow, type RefreshNow } from '@/components/useLiveNow'
import { BREAKOUT_LINE, breakoutLabel } from '@/lib/breakout'
import {
  BEST_LINE,
  CHANCE_STUDY,
  HEAVY_VOLUME_LINE,
  HIGH_TENTH_NOTE,
  LEAD_NOTE,
  MODEL_TOP_LINE,
  RUNNER_LINE,
  SCORE_NOTE,
  SHORT_SURGE_LINE,
  STRONG_LINE,
  WIDE_RANGE_LINE,
  bestOf,
  dayHighPct,
  isHeavyVolume,
  runnerOf,
  isShortSurge,
  isStrong,
  isWideRange,
  leadLine,
  likelyHighNote,
  likelyHighPct,
  listedRankLine,
  modelOrderOf,
  modelRankLine,
  modelRecordOf,
  orderLine,
  reachedLikelyHigh,
  recordOf,
  scoreLine,
  shownRank,
  shownReading,
  topLine,
  type ChanceOrder,
  type ChancePick,
  type OrderState,
} from '@/lib/chance'
import { fmtMoney, fmtPct, fmtPrice } from '@/lib/format'
import { nowStatus, tradedSince } from '@/lib/spikes-now'
import { tickerHref } from '@/lib/ticker'

const usdSigned = (value: number) => fmtMoney(value, { prefix: 'US$', digits: 2, signed: true })

/** The picks a list shows: the top 10 of the day's 30. */
const SHOWN = 10

/** The faint lines drawn after these ranks, matching the record's top 3 and top 5. */
const CUTS = [3, 5]

const placeOf = (order: ChanceOrder) => (order === 'model' ? modelOrderOf : shownRank)

/** A morning's top 10 in `order`, each with its place in it. */
const shownOf = (picks: ChancePick[], order: ChanceOrder) => {
  const place = placeOf(order)
  return picks
    .map((p) => ({ p, place: place(p) }))
    .filter((r): r is { p: ChancePick; place: number } => r.place !== null && r.place <= SHOWN)
    .sort((a, b) => a.place - b.place)
}

/**
 * The result on US$100 at the open: what a settled pick did, or why it has no result. Every settled pick also shows
 * how high the day went above the open ("high +8.6%"): one that reached +5% (owner 2026-12-07) and one that did not
 * (owner 2026-12-09).
 */
function Result({ p }: { p: ChancePick }) {
  if (p.status === 'open') return <span className="sub">Not settled yet</span>
  if (p.status === 'no_price' || p.resultPct === null) return <span className="sub">No price</span>
  const tone = toneOf(p.resultPct)
  const high = dayHighPct(p) // null unless settled
  return (
    <>
      <span className={`num ${tone}`}>{p.status === 'hit' ? 'Reached +5%' : fmtPct(p.resultPct)}</span>
      <div className={`sub num ${tone}`}>{usdSigned(p.resultPct)}</div>
      {high !== null && (
        <div className="sub num" data-testid="chance-day-high" title="The day's high above the open">
          {`high ${fmtPct(high)}`}
        </div>
      )}
    </>
  )
}

/** The Best pill (owner 2026-12-15, lib/chance bestOf): beside the symbol; its tooltip says what Best is. */
const BestPill = () => (
  <span className="chip ch-best" title={BEST_LINE} data-testid="chance-best">
    Best
  </span>
)

/** The Strong pill (owner 2026-12-15, lib/chance isStrong): beside the symbol of any Strong stock that is not Best. */
const StrongPill = () => (
  <span className="chip ch-strong" title={STRONG_LINE} data-testid="chance-strong">
    Strong
  </span>
)

/** The Runner pill (owner 2026-12-22, lib/chance runnerOf): one a morning, beside the symbol, on the Model top 10 page only. */
const RunnerPill = () => (
  <span className="chip ch-runner" title={RUNNER_LINE} data-testid="chance-runner">
    Runner
  </span>
)

/** The Short surge pill (2026-12-19, lib/chance isShortSurge): after any Best or Strong pill on the same stock. */
const ShortSurgePill = () => (
  <span className="chip ch-surge" title={SHORT_SURGE_LINE} data-testid="chance-short-surge">
    Short surge
  </span>
)

/** The Heavy volume pill (2026-12-19, lib/chance isHeavyVolume): after any Short surge pill on the same stock. */
const HeavyVolumePill = () => (
  <span className="chip ch-heavy" title={HEAVY_VOLUME_LINE} data-testid="chance-heavy-volume">
    Heavy volume
  </span>
)

/** The Wide range pill (2026-12-19, lib/chance isWideRange): last of the pills on the same stock. */
const WideRangePill = () => (
  <span className="chip ch-wide" title={WIDE_RANGE_LINE} data-testid="chance-wide-range">
    Wide range
  </span>
)

/**
 * The Breaking out pill (owner 2026-12-21, lib/breakout.ts): today's opening-range breakout of a listed stock, from the
 * live prices (`refreshChanceNow`), last of the pills; nothing before the first answer, for a stock not asked, or on a
 * quote from before the list's day. Never stored, so never on an earlier morning.
 */
export function BreakoutPill({ symbol, now }: { symbol: string; now: NowPrices | null }) {
  if (!now?.asked.has(symbol)) return null
  const quote = now.quotes[symbol]
  if (!quote?.breakout || !tradedSince(quote, now.day)) return null
  return (
    <span className="chip ch-breakout" title={BREAKOUT_LINE} data-testid="chance-breakout">
      {breakoutLabel(quote.breakout)}
    </span>
  )
}

function Row({
  p,
  place,
  order,
  now,
  best,
  strong,
  surge,
  heavy,
  wide,
  runner,
}: {
  p: ChancePick
  place: number
  order: ChanceOrder
  now: NowPrices | null
  best: boolean
  strong: boolean
  surge: boolean
  heavy: boolean
  wide: boolean
  runner: boolean
}) {
  const mid = reachedLikelyHigh(p)
  // under the chance, where the pick sits in the other order
  const other = order === 'model' ? listedRankLine(p) : modelRankLine(p)
  return (
    <tr role="row" data-testid="chance-pick">
      <td role="cell" className="ch-rk num">
        {place}
      </td>
      <td role="cell" className="ch-stock">
        <Link className="sym" href={tickerHref(p.symbol, 'stock')}>
          {p.symbol}
        </Link>
        {runner && <RunnerPill />}
        {best ? <BestPill /> : strong && <StrongPill />}
        {surge && <ShortSurgePill />}
        {heavy && <HeavyVolumePill />}
        {wide && <WideRangePill />}
        {order === 'listed' && <BreakoutPill symbol={p.symbol} now={now} />}
        {p.name && <div className="sub ch-name">{p.name}</div>}
      </td>
      <td role="cell" className="ch-pre r" data-testid="chance-premarket">
        <K>Pre-market</K>
        <Premarket p={order === 'listed' ? shownReading(p) : p} />
      </td>
      <td role="cell" className="ch-chance r">
        <K>Chance of +5%</K>
        <span className="num">{`${Math.round(p.chance * 100)}%`}</span>
        {other && (
          <div className="sub" data-testid={order === 'model' ? 'chance-listed-rank' : 'chance-model-rank'}>
            {other}
          </div>
        )}
      </td>
      <td role="cell" className="ch-high r">
        <K>Likely high</K>
        <span className="num">{fmtPct(likelyHighPct(p))}</span>
        {mid !== null && <div className="sub">{mid ? 'Reached it' : 'Below it'}</div>}
        {p.orderHighTenthPct !== null && (
          <div className="sub" title={HIGH_TENTH_NOTE} data-testid="chance-high-tenth">
            1 in 10 go past <span className="num">{fmtPct(p.orderHighTenthPct, 0)}</span>
          </div>
        )}
      </td>
      <td role="cell" className="ch-prev r">
        <K>Previous close</K>
        <span className="num">{fmtPrice(p.prevClose, 'USD')}</span>
        {p.prevChange !== null && <div className={`sub num ${toneOf(p.prevChange)}`}>{fmtPct(p.prevChange * 100)}</div>}
      </td>
      {now && (
        <td role="cell" className="ch-now r" data-testid="chance-now">
          <K>Price now</K>
          <PriceNow symbol={p.symbol} now={now} />
        </td>
      )}
      <td role="cell" className="ch-result r">
        <K>Result</K>
        <Result p={p} />
      </td>
    </tr>
  )
}

/** The faint "Top 3" / "Top 5" line between two rows: a reading aid, hidden from screen readers (each row says its rank). */
const Cut = ({ top, cols }: { top: number; cols: number }) => (
  <tr className="ch-cut" aria-hidden="true">
    <td colSpan={cols}>
      <div className="ch-cut-line">
        <span>{`Top ${top}`}</span>
      </div>
    </td>
  </tr>
)

/**
 * A morning's table: its top 10 by rank, with a line after ranks 3 and 5 when more rows follow, and with `now` (today's
 * list) a Price now column before the result. Where the table has less room than its columns need (styles/pages.css,
 * a container query) each row becomes a stacked block, each value under its label (K). The explicit roles keep the
 * table's semantics for screen readers once CSS turns its rows into grids.
 */
function PickTable({
  picks,
  order,
  labelledBy,
  now = null,
}: {
  picks: ChancePick[]
  order: ChanceOrder
  labelledBy: string
  now?: NowPrices | null
}) {
  const rows = shownOf(picks, order)
  // Best, Strong, Short surge, Heavy volume and Wide range are +5% Chance's own marks, so never on the Model top 10
  // page; a Best stock shows only Best of the first two, and the top-3 pills follow either, in that order. Runner is
  // the Model top 10 page's own mark (owner 2026-12-22), so never on +5% Chance
  const best = order === 'listed' ? bestOf(picks) : null
  const runner = order === 'model' ? runnerOf(picks) : null
  const last = rows.at(-1)?.place ?? 0
  const cols = now ? 8 : 7
  return (
    <div className="dt-scroll ch-scroll">
      <table role="table" className={`data-table ch-table${now ? ' ch-live' : ''}`} aria-labelledby={labelledBy}>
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
            {now && (
              <th role="columnheader" className="r">
                Price now
              </th>
            )}
            <th role="columnheader" className="r">
              Result
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.flatMap(({ p, place }) => [
            <Row
              key={p.id}
              p={p}
              place={place}
              order={order}
              now={now}
              best={best?.id === p.id}
              strong={order === 'listed' && isStrong(p)}
              surge={order === 'listed' && isShortSurge(p, picks)}
              heavy={order === 'listed' && isHeavyVolume(p, picks)}
              wide={order === 'listed' && isWideRange(p, picks)}
              runner={runner?.id === p.id}
            />,
            ...(CUTS.includes(place) && last > place ? [<Cut key={`cut-${place}`} top={place} cols={cols} />] : []),
          ])}
        </tbody>
      </table>
    </div>
  )
}

/** How the morning is ranked (lib/chance orderLine); in the model's order, always by its chance. */
const OrderLine = ({ picks, order, state, today }: { picks: ChancePick[]; order: ChanceOrder; state: OrderState; today: boolean }) => (
  <p className="sub ch-order" data-testid="chance-order-line">
    {order === 'model' ? MODEL_TOP_LINE : orderLine(picks, state, today)}
  </p>
)

/**
 * The first stock's 9:25 score and what past mornings at that level showed (owner 2026-12-29, lib/chance scoreLine),
 * then how far it leads the second and how often a #1 with such a lead went higher (owner 2026-12-31, leadLine): under
 * the order line of a +5% Chance morning in its 9:25 order; never on the Model top 10 page, which keeps its own order.
 * Display only.
 */
function ScoreLines({ picks, order }: { picks: ChancePick[]; order: ChanceOrder }) {
  if (order !== 'listed') return null
  const lines = [
    { id: 'chance-score-line', text: scoreLine(picks), note: SCORE_NOTE },
    { id: 'chance-lead-line', text: leadLine(picks), note: LEAD_NOTE },
  ]
  return lines.map(
    ({ id, text, note }) =>
      text !== null && (
        <p key={id} className="sub ch-score" title={note} data-testid={id}>
          {text}
        </p>
      ),
  )
}

/**
 * What past mornings showed for the page's first stock (owner 2026-12-28): its own box between the order line and the
 * newest list, never part of the table (lib/chance CHANCE_STUDY, by the order shown). Past days, not a forecast.
 */
function Study({ of }: { of: keyof typeof CHANCE_STUDY }) {
  const study = CHANCE_STUDY[of]
  return (
    <aside className="fl-study ch-study" aria-labelledby="chance-study-h" data-testid="chance-study">
      <div className="fl-study-head">
        <h3 id="chance-study-h">{study.title}</h3>
        <span className="label">{study.label}</span>
      </div>
      <ul className="fl-study-list">
        {study.lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </aside>
  )
}

/**
 * The newest morning's list, a card: its day and the stake, how it was ranked, and the top 10 with each pick's
 * pre-market move (its own column: the list is ranked by it) over its price and time, the model's chance of
 * reaching +5% above the open over its rank of the 30 ("Model #4 of 30"), its likely high (lib/chance likelyHighPct;
 * once settled, whether the high got there; and, when it was made at 9:25, the level 1 in 10 such stocks go past), the
 * previous close and its move, and, once settled, what US$100 at the open did (with how high the day went above the
 * open). With `refresh` (the page passes the server action
 * `refreshChanceNow`), a Price now column and a Refresh button (owner 2026-12-07): each stock's live price and its
 * change since today's open, asked when the page opens, every minute in the list day's session while the tab is in
 * view (from the open when the page opened before it) and on Refresh, never stored (components/useLiveNow). With
 * `note`, the likely-high note follows (the page shows it once). With `order` 'model' (the Model top 10 page), the
 * top 10 is the model's own by chance, each with its place on +5% Chance ("Listed #9 of 30") under the chance.
 * `state` is where the morning's 9:25 order stands (lib/chance orderStateOf) and `today` whether the morning is today's:
 * with the order, the ranks, the pre-market column and the study box are that order's, and a line under the order
 * line gives the first stock's 9:25 score with what past mornings at that level showed, and its lead over the second.
 * Display only: nothing is ordered.
 */
export function ChanceList({
  day,
  picks,
  order = 'listed',
  state = 'none',
  today = true,
  refresh,
  note = false,
}: {
  day: string
  picks: ChancePick[]
  order?: ChanceOrder
  state?: OrderState
  today?: boolean
  refresh?: RefreshNow
  note?: boolean
}) {
  const id = `chance-${day}-h`
  const { live, result, pending, ask, quotes, asked } = useLiveNow(
    refresh,
    shownOf(picks, order).map(({ p }) => p.symbol),
    day,
  )
  return (
    <section className="card card-pad enter" aria-labelledby={id} data-testid="chance-list">
      <div className="section-head ch-head">
        <h2 id={id}>{dayTitle(day)}</h2>
        <div className="ch-head-r">
          <span className="label">US$100 at the open each</span>
          {live && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-label={pending ? 'Refreshing live prices' : 'Refresh live prices'}
              disabled={pending}
              onClick={ask}
            >
              <RefreshCw className={pending ? 'sw-spin' : undefined} />
              Refresh
            </button>
          )}
        </div>
      </div>
      <OrderLine picks={picks} order={order} state={state} today={today} />
      <ScoreLines picks={picks} order={order} />
      {result && (
        <p className="sub ch-now-status" data-testid="chance-now-status" role="status">
          {nowStatus(result)}
        </p>
      )}
      <Study of={order === 'listed' && state === 'ordered' ? 'ordered' : order} />
      <PickTable picks={picks} order={order} labelledBy={id} now={live ? { quotes, asked, day } : null} />
      {note && (
        <p className="sub ch-note" data-testid="chance-note">
          <Info aria-hidden />
          <span>{likelyHighNote(picks)}</span>
        </p>
      )}
    </section>
  )
}

/**
 * An earlier morning, folded (closed) to one line: its day, how many of its settled top 3 (in `order`) reached +5% and
 * their total after the estimated spread on US$100 each; open, its order line and the same table as the newest list.
 * Display only: nothing is ordered.
 */
export function ChanceFold({
  day,
  picks,
  order = 'listed',
  state = 'none',
}: {
  day: string
  picks: ChancePick[]
  order?: ChanceOrder
  state?: OrderState
}) {
  const id = `chance-${day}-h`
  const top = order === 'model' ? modelRecordOf(picks, 3) : recordOf(picks, 3)
  const line = topLine(top)
  const best = order === 'listed' ? bestOf(picks) : null
  // the morning's shown Strong stocks other than Best, in the list's order
  const strong = order === 'listed' ? shownOf(picks, order).filter(({ p }) => isStrong(p) && p.id !== best?.id) : []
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
        {best && (
          <span className="chip ch-best" title={BEST_LINE} data-testid="chance-fold-best">
            {`Best ${best.symbol}`}
          </span>
        )}
        {strong.length > 0 && (
          <span className="chip ch-strong" title={STRONG_LINE} data-testid="chance-fold-strong">
            {`Strong ${strong.map(({ p }) => p.symbol).join(' ')}`}
          </span>
        )}
        {top.settled > 0 && (
          <span className="ch-fold-net">
            <span className="ch-fold-lbl">after the spread </span>
            <span className={`num ${toneOf(top.dollarsNet)}`}>{usdSigned(top.dollarsNet)}</span>
          </span>
        )}
      </summary>
      <div className="ch-fold-body">
        <OrderLine picks={picks} order={order} state={state} today={false} />
        <ScoreLines picks={picks} order={order} />
        <PickTable picks={picks} order={order} labelledBy={id} />
      </div>
    </details>
  )
}
