'use client'

import { ChevronRight, RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { Fragment } from 'react'
import { K, dayTitle, toneOf } from '@/components/ListCells'
import { useLiveNow, type RefreshNow } from '@/components/useLiveNow'
import {
  EIGHT_PM_LABEL,
  EIGHT_PM_LINE,
  FLAGS_LINE,
  FLAGS_NONE_LINE,
  FLAGS_PARTIAL_LINE,
  FLAGS_STUDY_LABEL,
  FLAGS_STUDY_LINES,
  FLAGS_STUDY_TITLE,
  FLAGS_TITLE,
  FLAG_WIDE_RANGE_LINE,
  PRE_OPEN_LABEL,
  PRE_OPEN_LINE,
  PULLED_BACK_LINE,
  dayResultLine,
  eightPmLine,
  flagNightTally,
  flagNow,
  flagPriceCell,
  flagResultCell,
  flagUpCell,
  flagsFootLine,
  flagsHeadLabel,
  flagsWaitCell,
  isFlagWideRange,
  isPreOpen,
  isPulledBack,
  preOpenLive,
  preOpenResultLine,
  preOpenStored,
  tradedCell,
  type FlagNight,
  type FlagNow,
  type FlagRow,
  type RefreshFlagsNow,
} from '@/lib/afterhours-flags'
import { etClock } from '@/lib/daytrade'
import { fmtPct, fmtPrice } from '@/lib/format'
import { askedSymbols, nowStatus, type NowResult, type Updates } from '@/lib/spikes-now'
import { tickerHref } from '@/lib/ticker'

/** An answer for the flags' Price now: the action's, with the symbols it was asked for (askFlags). An answer made on
 * the page when the action itself failed (components/useLiveNow) has none. */
export type FlagsAnswer = NowResult & { asked?: readonly string[] }

/**
 * The page's refresh for a night: the action `refresh` for the night and its result day, its answer carrying the
 * symbols asked (the first 60 given, newest first, as the action asks them: lib/spikes-now askedSymbols), so they land with the
 * answer.
 */
export const askFlags =
  (refresh: RefreshFlagsNow, night: Pick<FlagNight, 'night' | 'resultDay'>): RefreshNow =>
  async (wanted) => {
    const answer = await refresh(wanted, night.night, night.resultDay)
    return { ...answer, asked: askedSymbols(wanted) } satisfies FlagsAnswer
  }

/**
 * The symbols the last answer covers: those it was asked for; for an answer made on the page when the action failed,
 * those with a price kept. Never the rows the page shows now: a flag the re-read brought in after the answer is not in
 * it, so its Price now stays empty until the next answer (not "No live price"). None before the first answer.
 */
export function answeredSymbols(result: FlagsAnswer | null): Set<string> {
  if (result === null) return new Set()
  return new Set(result.asked ?? Object.keys(result.quotes))
}

/** How the prices update, from the last answer; a failed answer with none (the action failed before any answer said,
 * or refused) is not the 9:30 AM open: its cells read as unpriced, never "Ended at 9:30 AM". */
export function flagsUpdates(result: NowResult | null): Updates {
  if (result === null) return null
  return !result.ok && result.updates === null ? 'minute' : result.updates
}

/** A flag's Price now from the last answer (lib/afterhours-flags flagNow): empty before the first answer and for a flag
 * the answer did not cover. */
export function flagNowOf(row: FlagRow, result: FlagsAnswer | null, asked: Set<string> = answeredSymbols(result)): FlagNow {
  if (result === null) return { kind: 'blank' }
  return flagNow(row, result.quotes[row.symbol], { asked: asked.has(row.symbol), updates: flagsUpdates(result), answeredAt: result.at })
}

/** A flag's live reading before the open (lib/afterhours-flags preOpenLive), over the close: only while it is open (never a
 * split or a no-price flag), and never from the prices kept when an answer failed. */
function preOpenNowOf(row: FlagRow, night: FlagNight, { result, asked }: Now): number | null {
  if (row.status !== 'open' || result === null || !result.ok) return null
  return preOpenLive(row, flagNowOf(row, result, asked), new Date(result.at).toISOString(), night.resultDay)
}

/** The Price now column's answer, while it shows: the last one (null before the first), the symbols it covers and,
 * while no session trades, when prices start again ("From Sun 8:00 PM"). */
interface Now {
  result: FlagsAnswer | null
  asked: Set<string>
  wait: string
}

/** A line's unbreakable pieces: its parts ("High +31.2% ·" / "9:25 −8.0%"), a part with a time split before it
 * ("High +31.2%" / "at Mon 7:05 AM ·") and one with a label after it ("From the open:" / "high +41.2%"). */
export function linePieces(text: string): string[] {
  const parts = text.split(' · ')
  return parts.flatMap((part, i) => {
    const dot = i < parts.length - 1 ? ' ·' : ''
    const at = part.indexOf(' at ')
    const label = part.indexOf(': ')
    const [head, ...time] = at < 0 ? [`${part}${dot}`] : [part.slice(0, at), `${part.slice(at + 1)}${dot}`]
    return label < 0 ? [head, ...time] : [head.slice(0, label + 1), head.slice(label + 2), ...time]
  })
}

/** A line that breaks only between its pieces (linePieces), so a narrow column never scrolls sideways (styles/pages.css
 * `.xf-start-sub`). */
function Parts({ text, className, testId }: { text: string; className: string; testId?: string }) {
  return (
    <div className={className} data-testid={testId}>
      {linePieces(text).map((piece, i) => (
        <Fragment key={i}>
          {i > 0 && ' '}
          <span>{piece}</span>
        </Fragment>
      ))}
    </div>
  )
}

/**
 * The Price now cell (lib/afterhours-flags flagNow): empty until asked (before the first answer, older than the newest 60
 * flags, or flagged after the last answer); while no session trades (a weekend or a holiday) when it starts ("From Sun
 * 8:00 PM"), nothing asked; "Ended at 9:30 AM" from the open; "No live price" for a stock nothing priced; "No trade since
 * the flag"; else the latest trade over its change from the flag price, an overnight one with its time in the tooltip;
 * after a split since the flag, the change is from the flag price as the split left it, and a line says so. With
 * `preOpen`, the live reading before the open (preOpenNowOf), one more line: the latest trade over the 4:00 PM close.
 */
function PriceNow({ row, now, preOpen }: { row: FlagRow; now: Now; preOpen: number | null }) {
  const cell = flagNowOf(row, now.result, now.asked)
  switch (cell.kind) {
    case 'blank':
      return null
    case 'wait':
      return <span className="sub">{now.wait}</span>
    case 'over':
      return <span className="sub">Ended at 9:30 AM</span>
    case 'none':
      return <span className="sub">No live price</span>
    case 'no_trade':
      return <span className="sub">No trade since the flag</span>
    case 'price':
      return (
        <>
          <span className="num" title={cell.overnightAt ? `An overnight trade at ${etClock(cell.overnightAt)}, about 15 minutes late` : undefined}>
            {fmtPrice(cell.price, 'USD')}
          </span>
          <div
            className={`sub num ${toneOf(cell.change)}`.trimEnd()}
            title={cell.split ? `The latest trade against the flag price after the ${cell.split} split` : 'The latest trade against the flag price'}
          >
            {fmtPct(cell.change * 100)}
          </div>
          {preOpen !== null && (
            <div className="sub num xf-start-sub" title="The latest trade against the 4:00 PM close" data-testid="fl-now-close">
              <span>{fmtPct(preOpen * 100)}</span> <span>over the close</span>
            </div>
          )}
          {cell.split && (
            <div className="sub" data-testid="fl-now-split">
              after a {cell.split} split
            </div>
          )}
        </>
      )
  }
}

/** The result from the flag price, once settled (lib/afterhours-flags flagResultCell): the high and the 9:25 AM price,
 * toned by the 9:25 AM change, over the flag price and its time, then the 9:25 AM price over the close and, once stored,
 * the day's high and close from the 9:30 AM open; a split or no price says so; open, a dash. */
function Result({ row }: { row: FlagRow }) {
  const cell = flagResultCell(row)
  const preOpen = preOpenStored(row)
  const day = dayResultLine(row)
  switch (cell.kind) {
    case 'open':
      return <span className="num sub">—</span>
    case 'void':
    case 'no_price':
      return <span className="sub">{cell.text}</span>
    case 'settled':
      return (
        <>
          <Parts text={cell.text} className={`num xf-start-sub ${toneOf(cell.endChange)}`.trimEnd()} />
          <div className="sub">{cell.from}</div>
          {preOpen !== null && (
            <div className="sub" data-testid="fl-pre-open-line">
              {preOpenResultLine(preOpen)}
            </div>
          )}
          {day !== null && <Parts text={day} className="sub xf-start-sub" testId="fl-day-line" />}
        </>
      )
  }
}

/** The Pulled back pill (2026-12-19, lib/afterhours-flags isPulledBack): first of the pills beside the symbol. */
const PulledBackPill = () => (
  <span className="chip fl-pulled" title={PULLED_BACK_LINE} data-testid="fl-pulled-back">
    Pulled back
  </span>
)

/** The flags' Wide range pill (2026-12-19, lib/afterhours-flags isFlagWideRange): after any Pulled back pill. */
const WideRangePill = () => (
  <span className="chip fl-wide" title={FLAG_WIDE_RANGE_LINE} data-testid="fl-wide-range">
    Wide range
  </span>
)

/** The 8 PM pill (2026-12-28, lib/afterhours-flags isEightPm): after any Pulled back and Wide range pill. */
const EightPmPill = () => (
  <span className="chip fl-eight" title={EIGHT_PM_LINE} data-testid="fl-eight-pm">
    {EIGHT_PM_LABEL}
  </span>
)

/** The Pre-market +30% pill (2026-12-29, lib/afterhours-flags isPreOpen): last of the pills. */
const PreOpenPill = () => (
  <span className="chip fl-preopen" title={PRE_OPEN_LINE} data-testid="fl-pre-open">
    {PRE_OPEN_LABEL}
  </span>
)

function Row({ row, night, now }: { row: FlagRow; night: FlagNight; now: Now | null }) {
  const traded = tradedCell(row, night)
  const preOpenNow = now === null ? null : preOpenNowOf(row, night, now)
  const eight = eightPmLine(row) // null without the 8 PM pill
  return (
    <tr role="row" data-testid="fl-row" className={traded.kind === 'thin' ? 'fl-thin' : undefined}>
      <td role="rowheader" className="ch-stock" data-testid="fl-stock">
        <Link className="sym" href={tickerHref(row.symbol, 'stock')}>
          {row.symbol}
        </Link>
        {isPulledBack(row) && <PulledBackPill />}
        {isFlagWideRange(row) && <WideRangePill />}
        {eight !== null && <EightPmPill />}
        {isPreOpen(preOpenNow ?? preOpenStored(row)) && <PreOpenPill />}
        {row.name && <div className="sub ch-name">{row.name}</div>}
        {eight !== null && (
          <div className="sub fl-eight-line" data-testid="fl-eight-line">
            {eight}
          </div>
        )}
      </td>
      <td role="cell" className="fl-up r" data-testid="fl-up">
        <K>Up at flag</K>
        <span className="num">{flagUpCell(row)}</span>
      </td>
      <td role="cell" className="fl-at" data-testid="fl-at">
        <K>Flagged</K>
        <span className="num">{etClock(row.listedAt)}</span>
      </td>
      <td role="cell" className="fl-flag r" data-testid="fl-flag">
        <K>Flag price</K>
        <span className="num">{flagPriceCell(row)}</span>
      </td>
      <td role="cell" className="fl-traded r" data-testid="fl-traded">
        <K>Traded by flag</K>
        <span className={traded.kind === 'traded' ? 'num' : 'num sub'}>{traded.text}</span>
      </td>
      {now && (
        <td role="cell" className="ch-now r" data-testid="fl-now">
          <K>Price now</K>
          <PriceNow row={row} now={now} preOpen={preOpenNow} />
        </td>
      )}
      <td role="cell" className="ch-result r" data-testid="fl-result">
        <K>Result (after 9:30 AM)</K>
        <Result row={row} />
      </td>
    </tr>
  )
}

/**
 * A night's table: every flag in the order given (the loader's: lib/afterhours-flags sortFlags, by flag time, each new
 * flag at the bottom), its move in "Up at flag" after the stock, thin ones dimmed (class `fl-thin`), never hidden, and the
 * Pulled back, Wide range, 8 PM and Pre-market +30% pills beside the symbol (thin flags too), an 8 PM flag's 8:00 PM
 * price under its name; with `now` (the newest night, while a flag is open) a Price now column before the
 * result. The forecasts' markup and styles
 * (components/extended/AfterhoursList): where it has less room than its columns need, each row becomes a stacked block,
 * each value under its label (K). No rank column: the order is a sort, not a rank.
 */
function FlagsTable({ night, rows, labelledBy, now }: { night: FlagNight; rows: FlagRow[]; labelledBy: string; now: Now | null }) {
  return (
    <div className="dt-scroll ch-scroll">
      <table role="table" className={`data-table ch-table fl-table${now ? ' ch-live' : ''}`} aria-labelledby={labelledBy}>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">Stock</th>
            <th role="columnheader" className="r">
              Up at flag
            </th>
            <th role="columnheader">Flagged</th>
            <th role="columnheader" className="r">
              Flag price
            </th>
            <th role="columnheader" className="r">
              Traded by flag
            </th>
            {now && (
              <th role="columnheader" className="r">
                Price now
              </th>
            )}
            <th role="columnheader" className="r">
              Result (after 9:30 AM)
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => (
            <Row key={row.symbol} row={row} night={night} now={now} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Under a night: that no stock has met the rule (when so), the foot line and, on a partial night, the partial line. */
function Foot({ night, flags }: { night: FlagNight; flags: number }) {
  return (
    <>
      {flags === 0 && (
        <p className="sub sw-empty" data-testid="fl-none">
          {FLAGS_NONE_LINE}
        </p>
      )}
      <p className="sub sw-foot" data-testid="fl-foot">
        {flagsFootLine(night)}
      </p>
      {night.partial && (
        <p className="sw-partial" data-testid="fl-partial">
          {FLAGS_PARTIAL_LINE}
        </p>
      )}
    </>
  )
}

/**
 * What the test year showed (owner 2026-12-22): its own box between the line and the list, never part of the table:
 * the share of flags reaching +20% above the flag price by flag time, by pill, by the move at the flag and for thin
 * flags (lib/afterhours-flags FLAGS_STUDY_LINES). Past days, not a forecast.
 */
function Study() {
  return (
    <aside className="fl-study" aria-labelledby="fl-study-h" data-testid="fl-study">
      <div className="fl-study-head">
        <h3 id="fl-study-h">{FLAGS_STUDY_TITLE}</h3>
        <span className="label">{FLAGS_STUDY_LABEL}</span>
      </div>
      <ul className="fl-study-list">
        {FLAGS_STUDY_LINES.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </aside>
  )
}

/**
 * The newest night, the top of the After-hours flags card: the title, the night with its last check and how many flags,
 * the line, the box of what the test year showed (`Study`), every flag in the order given, oldest flag first and each
 * new one at the bottom (the stock; its move over the close at the
 * flag; when the list first showed it; the flag price; the dollars traded by the flag, thin under US$100,000; the result
 * from the flag price once settled) and the foot line. While a flag is open, with `refresh` (the page passes the server
 * action `refreshFlagsNow`), a Price now column for the newest 60 flags (asked newest first, so a night of more than 60
 * keeps the newest priced): each one's latest trade and its change
 * from the flag price, asked when the page opens, every minute in the night's windows and on Refresh
 * (components/useLiveNow; lib/afterhours-flags flagsNowSchedule), overnight trades from 8:00 PM to 4:00 AM (about 15
 * minutes late); while no session trades nothing is asked, and from the 9:30 AM open Price now ends. The card keys it by the night, so a new night starts with fresh prices.
 * Display only: nothing places an order.
 */
export function FlagsNewest({ night, rows, refresh }: { night: FlagNight; rows: FlagRow[]; refresh?: RefreshFlagsNow }) {
  const open = rows.some((r) => r.status === 'open')
  const symbols = rows.map((r) => r.symbol).reverse() // newest first: the action asks the first 60
  const { live, result, pending, ask } = useLiveNow(open && refresh ? askFlags(refresh, night) : undefined, symbols, night.night)
  const answer: FlagsAnswer | null = result
  const over = answer !== null && flagsUpdates(answer) === null
  const wait = answer ? flagsWaitCell(night.night, night.resultDay, new Date(answer.at).toISOString()) : ''
  return (
    <>
      <div className="section-head ch-head">
        <h2 id="fl-h">{FLAGS_TITLE}</h2>
        <div className="ch-head-r">
          <span className="label" data-testid="fl-head">
            {flagsHeadLabel(night, rows.length)}
          </span>
          {live && !over && (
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
      <p className="sub ch-order" data-testid="fl-line">
        {FLAGS_LINE}
      </p>
      <Study />
      {result && (
        <p className="sub ch-now-status" data-testid="fl-now-status" role="status">
          {result.updates === 'minute' ? nowStatus(result) : result.message}
        </p>
      )}
      {rows.length > 0 && (
        <FlagsTable night={night} rows={rows} labelledBy="fl-h" now={live ? { result: answer, asked: answeredSymbols(answer), wait } : null} />
      )}
      <Foot night={night} flags={rows.length} />
    </>
  )
}

/**
 * An earlier night, folded (closed) to one line: the night and, once settled, its settled flags and how many reached
 * +20% from the flag price (lib/afterhours-flags flagNightTally: "23 flags · 5 reached +20%"); "Not settled yet" before;
 * "No flags" with none. Open, the same table without Price now, and its foot line.
 */
export function FlagsFold({ night, rows }: { night: FlagNight; rows: FlagRow[] }) {
  const id = `fl-${night.night}-h`
  const tally = flagNightTally(rows)
  const top =
    rows.length === 0
      ? 'No flags'
      : night.settledAt === null
        ? 'Not settled yet'
        : `${tally.flags.toLocaleString('en-CA')} ${tally.flags === 1 ? 'flag' : 'flags'} · ${tally.up20.toLocaleString('en-CA')} reached +20%`
  return (
    <details className="ch-fold" data-testid="fl-earlier">
      <summary>
        <ChevronRight className="chev" aria-hidden />
        <span className="ch-fold-day" id={id}>
          {dayTitle(night.night)}
        </span>
        <span className="ch-fold-top">{top}</span>
      </summary>
      <div className="ch-fold-body">
        {rows.length > 0 && <FlagsTable night={night} rows={rows} labelledBy={id} now={null} />}
        <Foot night={night} flags={rows.length} />
      </div>
    </details>
  )
}
