'use client'

import { ChevronRight, RefreshCw } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Fragment, startTransition, useEffect, useEffectEvent, useRef } from 'react'
import { K, dayTitle, toneOf } from '@/components/ListCells'
import { CloseLine } from '@/components/extended/CloseLine'
import { useLiveNow } from '@/components/useLiveNow'
import { fmtPct, fmtPrice } from '@/lib/format'
import {
  NONE_LISTED_LINE,
  NO_NEWS_LINE,
  PARTIAL_LINE,
  PILL_LABEL,
  PILL_LINE,
  TOP_MOVE_LABEL,
  TOP_MOVE_LINE,
  buildsLine,
  cardTitle,
  firstListed,
  footLine,
  goneRows,
  headLabel,
  listKey,
  listedRows,
  listsMayChange,
  morningSummary,
  moveSub,
  moverNews,
  moverNow,
  newestBuild,
  sourceLine,
  resultCell,
  stockSub,
  topMoves,
  watchNewest,
  type MoverMorning,
  type MoverPill,
  type MoverRow,
  type MoversRefresh,
} from '@/lib/movers'
import { nowStatus, type NowQuote } from '@/lib/spikes-now'
import { tickerHref } from '@/lib/ticker'

/** The live prices for the Price now column: the quotes, the symbols asked, and when the server answered (ISO). */
interface Now {
  quotes: Record<string, NowQuote>
  asked: Set<string>
  at: string
}

/** Under the stock: its newest headline since the previous close, "No headline since the close", or nothing when never checked. */
function NewsLine({ row }: { row: MoverRow }) {
  const news = moverNews(row)
  if (news === null) return null
  return (
    <div className="sub mv-news" data-testid="mv-news">
      {news.kind === 'none' ? (
        NO_NEWS_LINE
      ) : (
        <>
          News {news.when} ·{' '}
          {news.url ? (
            <a href={news.url} target="_blank" rel="noopener noreferrer">
              {news.title}
            </a>
          ) : (
            news.title
          )}
        </>
      )}
    </div>
  )
}

/** The same day from the regular open (lib/movers fromOpen), a muted line under the result that breaks only between its
 * parts ("from the open:", "high +30.8%,", "close −13.5%"), as SubLine does, so a narrow column never scrolls sideways. */
function FromOpen({ line }: { line: string | null }) {
  if (line === null) return null
  const parts = line.split(/(?<=[:,]) /)
  return (
    <div className="sub num xf-start-sub" data-testid="mv-open">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && ' '}
          <span>{part}</span>
        </Fragment>
      ))}
    </div>
  )
}

/** The high between the listing and the 9:30 AM open (lib/movers preOpen), a muted line under the result: its label
 * free to wrap, the high and its time (or "no trade") each kept whole, so a narrow column never scrolls sideways. */
function PreOpen({ line }: { line: string | null }) {
  if (line === null) return null
  const [label, ...parts] = line.split(/(?<=:) | (?=at )/)
  return (
    <div className="sub num xf-start-sub" data-testid="mv-pre">
      <span className="mv-wrap">{label}</span>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {' '}
          <span>{part}</span>
        </Fragment>
      ))}
    </div>
  )
}

/** A row's result (lib/movers resultCell): a muted text until settled; then the line from the listing, its high, the
 * high's time and the close each toned and kept whole, and the label free to wrap, so a phone's narrow column breaks
 * between them and never scrolls sideways; then the line from the listing to the open, then the line from the open. */
function Result({ row }: { row: MoverRow }) {
  const cell = resultCell(row)
  if (cell.kind === 'text') return <span className="sub">{cell.text}</span>
  const highTone = cell.highChange === null ? undefined : toneOf(cell.highChange) || undefined
  const [high, highAt] = cell.high === null ? [null, undefined] : cell.high.split(' at ')
  return (
    <>
      <div className="num xf-start-sub" data-testid="mv-listing">
        <span className="mv-wrap">from the listing:</span>
        {high !== null && (
          <>
            {' '}
            <span className={highTone}>{highAt === undefined ? `${high},` : high}</span>
            {highAt !== undefined && (
              <>
                {' '}
                <span className={highTone}>{`at ${highAt},`}</span>
              </>
            )}
          </>
        )}{' '}
        <span className={toneOf(cell.closeChange) || undefined}>{cell.close}</span>
      </div>
      <PreOpen line={cell.pre} />
      <FromOpen line={cell.open} />
    </>
  )
}

/**
 * The Price now cell (lib/movers moverNow): blank until the first prices arrive and for a stock not asked; "No live
 * price" for a stock Yahoo didn't price; "No trade since listed" for a quote older than the listing's own bar; else the
 * latest trade (pre- and after-hours included) over its change from the close as a broker shows it
 * (components/extended/CloseLine) and its change since the first-listed price.
 */
function PriceNow({ row, now }: { row: MoverRow; now: Now }) {
  const cell = moverNow(row, now.quotes[row.symbol], now.asked.has(row.symbol))
  switch (cell.kind) {
    case 'blank':
      return null
    case 'none':
      return <span className="sub">No live price</span>
    case 'stale':
      return <span className="sub">No trade since listed</span>
    case 'price':
      return (
        <>
          <span className="num">{fmtPrice(cell.price, 'USD')}</span>
          <CloseLine quote={now.quotes[row.symbol]} at={now.at} testId="mv-now-close" />
          <div className={`sub num ${toneOf(cell.since)}`.trimEnd()} title="Since the first-listed price" data-testid="mv-now-since">
            {`${fmtPct(cell.since * 100)} since first listed`}
          </div>
        </>
      )
  }
}

/**
 * A line under a value ("US$0.7751 · +148.1%", "US$0.9500 · 8:30 AM") that breaks only between its parts (the
 * forecasts' `xf-start-sub`, styles/pages.css), so a narrow column never scrolls sideways. With `wordsLast` ("US$0.9500 ·
 * last on the 7:30 list") its last part is words and may break anywhere.
 */
function SubLine({ line, wordsLast = false }: { line: string; wordsLast?: boolean }) {
  const parts = line.split(' · ')
  const last = parts.length - 1
  return (
    <div className="sub num xf-start-sub">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && ' '}
          {i === last && wordsLast ? part : <span>{i < last ? `${part} ·` : part}</span>}
        </Fragment>
      ))}
    </div>
  )
}

/**
 * A stock's pill on the morning's +5% Chance list (owner 2026-12-28, lib/movers pillsOf), beside its symbol: that
 * page's Best and Strong pills (styles/pages.css `.ch-best`, `.ch-strong`), with this page's tooltip.
 */
const Pill = ({ pill }: { pill: MoverPill }) => (
  <span className={`chip ch-${pill}`} title={PILL_LINE[pill]} data-testid={`mv-${pill}`}>
    {PILL_LABEL[pill]}
  </span>
)

/** The mark on the newest list's three biggest moves (owner 2026-12-28, lib/movers topMoves), after any +5% Chance pill. */
const TopMove = () => (
  <span className="chip mv-top" title={TOP_MOVE_LINE} data-testid="mv-top-move">
    {TOP_MOVE_LABEL}
  </span>
)

/** One stock's row; `place` is its place in the table, from 1 (the order is lib/movers listedRows: by first listing);
 * `top` marks one of the newest list's three biggest moves. */
function Row({ row, place, listed, top, now }: { row: MoverRow; place: number; listed: boolean; top: boolean; now: Now | null }) {
  const first = firstListed(row)
  return (
    <tr role="row" data-testid={listed ? 'mv-row' : 'mv-gone-row'}>
      <td role="cell" className="ch-rk num" data-testid="mv-rank">
        {listed ? (
          place
        ) : (
          <span className="num sub">
            <span aria-hidden="true">—</span>
            <span className="sr-only">No longer listed</span>
          </span>
        )}
      </td>
      <td role="rowheader" className="ch-stock">
        <Link className="sym" href={tickerHref(row.symbol, 'stock')}>
          {row.symbol}
        </Link>
        {row.pill && <Pill pill={row.pill} />}
        {top && <TopMove />}
        {row.name && <div className="sub ch-name">{row.name}</div>}
        <div className="sub" data-testid="mv-sub">
          {stockSub(row)}
        </div>
        <NewsLine row={row} />
      </td>
      <td role="cell" className="xf-start r" data-testid="mv-first">
        <K>First listed</K>
        <span className="num">{first.list}</span>
        <SubLine line={first.sub} />
      </td>
      <td role="cell" className="ch-pre r" data-testid="mv-move">
        <K>Move</K>
        <span className={`num ch-move ${toneOf(row.lastMove)}`.trimEnd()}>{fmtPct(row.lastMove * 100)}</span>
        <SubLine line={moveSub(row, listed)} wordsLast={!listed} />
      </td>
      {now && (
        <td role="cell" className="ch-now r" data-testid="mv-now">
          <K>Price now</K>
          <PriceNow row={row} now={now} />
        </td>
      )}
      <td role="cell" className="ch-result r" data-testid="mv-result">
        <K>Result</K>
        <Result row={row} />
      </td>
    </tr>
  )
}

/**
 * A table of a morning's stocks, in the order given (the order they were first listed, each new one at the bottom):
 * the newest list's (`listed`), numbered in that order, or those no longer on it. With
 * `now` (the newest morning, while a stock is open), a Price now column before the result. The lists' markup and
 * styles (styles/pages.css `.ch-table.sw-table`, `.xf-table` for the First listed column): where it has less room than
 * its columns need, each row becomes a stacked block, each value under its label (K).
 */
function MoversTable({
  shown,
  listed,
  labelledBy,
  now,
  testId,
  top,
}: {
  shown: MoverRow[]
  listed: boolean
  labelledBy: string
  now: Now | null
  testId?: string
  top?: ReadonlySet<string>
}) {
  return (
    <div className="dt-scroll ch-scroll">
      <table
        role="table"
        className={`data-table ch-table sw-table xf-table${now ? ' ch-live' : ''}`}
        aria-labelledby={labelledBy}
        data-testid={testId}
      >
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">#</th>
            <th role="columnheader">Stock</th>
            <th role="columnheader" className="r">
              First listed
            </th>
            <th role="columnheader" className="r">
              Move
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
          {shown.map((row, i) => (
            <Row key={row.symbol} row={row} place={i + 1} listed={listed} top={top?.has(row.symbol) ?? false} now={now} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** A morning's lists line, its two tables (or that nothing matched on its newest list), its foot line and, when its
 * newest list is partial, the partial line; when that list was not built on Yahoo's live bars, the line that says so. */
function Body({ morning, now, live, labelledBy }: { morning: MoverMorning; now: string; live: Now | null; labelledBy: string }) {
  const listed = listedRows(morning)
  const gone = goneRows(morning)
  const source = sourceLine(morning)
  const goneId = `mv-${morning.day}-gone-h`
  return (
    <>
      <p className="sub ch-order" data-testid="mv-builds">
        {`Lists: ${buildsLine(morning, now)}`}
      </p>
      {listed.length > 0 ? (
        <MoversTable shown={listed} listed labelledBy={labelledBy} now={live} top={topMoves(morning)} />
      ) : (
        <p className="sub sw-empty" data-testid="mv-none">
          {NONE_LISTED_LINE}
        </p>
      )}
      {gone.length > 0 && (
        <div className="xf-part">
          <div className="section-head ch-head">
            <h3 id={goneId}>No longer listed</h3>
          </div>
          <MoversTable shown={gone} listed={false} labelledBy={goneId} now={live} testId="mv-gone" />
        </div>
      )}
      <p className="sub sw-foot" data-testid="mv-foot">
        {footLine(morning, now)}
      </p>
      {newestBuild(morning).partial && (
        <p className="sw-partial" data-testid="mv-partial">
          {PARTIAL_LINE}
        </p>
      )}
      {source !== null && (
        <p className="sw-partial" data-testid="mv-source">
          {source}
        </p>
      )}
    </>
  )
}

const idOf = (morning: MoverMorning) => `mv-${morning.day}-h`

/** How often, in ms, the page asks for the newest list when no live price is asked (lib/movers listsMayChange). */
const NEWEST_EVERY = 60_000

/**
 * The newest morning, a card: its day and newest list, how many that list holds, its time and how many lists ran (at
 * `now`, the server's time, ISO); the lists line; the stocks on the newest list in the order they were first listed
 * (owner 2026-12-27: each new one at the bottom), each with its line
 * (the close, US$ traded and bars traded), when it was first listed (that list, its price and move), its move on the
 * newest list and its result from the first-listed price; then the stocks no longer listed; then the foot line. While
 * any stock of the morning is open, with `refresh` (the page passes the server action `refreshMoversNow`), a Price now
 * column and a Refresh button: each stock's latest trade, pre- and after-hours included, and its change since the
 * first-listed price, asked when the page opens, every minute from 4:00 AM to 8:00 PM New York time that day and on
 * Refresh, never stored (components/useLiveNow).
 * The page is a server render, so each answer also names the newest list stored, and when that is another list than
 * this card's the page re-renders from the server (`router.refresh`); a Refresh click always re-renders it. When no
 * live price is asked (no stock open, or the prices' updates are over), the page asks for the newest list alone every
 * minute while the tab is in view, from 7:00 to 9:30 AM New York time on a weekday (lib/movers listsMayChange).
 * Display only: nothing is ordered.
 */
export function MoversList({ morning, now, refresh }: { morning: MoverMorning; now: string; refresh?: MoversRefresh }) {
  const id = idOf(morning)
  const open = morning.rows.some((r) => r.status === 'open')
  const symbols = [...listedRows(morning), ...goneRows(morning)].map((r) => r.symbol)
  const router = useRouter()
  const clicked = useRef(false)
  const takeClick = () => {
    const was = clicked.current
    clicked.current = false
    return was
  }
  const shown = listKey(morning)
  const watched: MoversRefresh | undefined =
    refresh && ((wanted, day) => watchNewest(refresh, shown, () => router.refresh(), takeClick)(wanted, day))
  const { live, result, pending, ask, quotes, asked } = useLiveNow(open ? watched : undefined, symbols, morning.day)
  const onRefresh = () => {
    clicked.current = true
    ask()
  }

  // no live price is asked: ask for the newest list alone, every minute and when the tab comes back into view
  const polling = refresh !== undefined && !(live && result !== null && result.next !== null)
  const look = useEffectEvent(() => {
    if (!watched || document.visibilityState !== 'visible' || !listsMayChange(morning.day, new Date().toISOString())) return
    startTransition(async () => {
      try {
        await watched([], morning.day)
      } catch {
        // the network or the server: the next minute asks again
      }
    })
  })
  useEffect(() => {
    if (!polling) return
    const timer = window.setInterval(() => look(), NEWEST_EVERY)
    const onShow = () => look()
    document.addEventListener('visibilitychange', onShow)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [polling])

  return (
    <section className="card card-pad enter" aria-labelledby={id} data-testid="mv-list">
      <div className="section-head ch-head">
        <h2 id={id}>{cardTitle(morning)}</h2>
        <div className="ch-head-r">
          <span className="label" data-testid="mv-listed">
            {headLabel(morning, now)}
          </span>
          {live && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-label={pending ? 'Refreshing live prices' : 'Refresh live prices'}
              disabled={pending}
              onClick={onRefresh}
            >
              <RefreshCw className={pending ? 'sw-spin' : undefined} />
              Refresh
            </button>
          )}
        </div>
      </div>
      {result && (
        <p className="sub ch-now-status" data-testid="mv-now-status" role="status">
          {nowStatus(result)}
        </p>
      )}
      <Body
        morning={morning}
        now={now}
        live={live ? { quotes, asked, at: new Date(result?.at ?? 0).toISOString() } : null}
        labelledBy={id}
      />
    </section>
  )
}

/** "4 stocks", "1 stock" */
const stocks = (n: number) => `${n} ${n === 1 ? 'stock' : 'stocks'}`

/**
 * An earlier morning, folded (closed) to one line (lib/movers morningSummary): its day; its stocks and how many rose
 * 30% and 50% or more from the first-listed price, with their median close, once settled; or that it is not settled
 * yet, or had no stock. Open, its lists line, the two tables without Price now, and its foot line (at `now`).
 */
export function MoversFold({ morning, now }: { morning: MoverMorning; now: string }) {
  const id = idOf(morning)
  const sum = morningSummary(morning)
  return (
    <details className="ch-fold" data-testid="mv-earlier">
      <summary>
        <ChevronRight className="chev" aria-hidden />
        <span className="ch-fold-day" id={id}>
          {dayTitle(morning.day)}
        </span>
        <span className="ch-fold-top">
          {sum.stocks === 0 ? (
            'No stocks'
          ) : !sum.settled ? (
            `${stocks(sum.stocks)} · Not settled yet`
          ) : (
            <>
              {`${stocks(sum.stocks)} · `}
              <b>{sum.up30}</b>
              {' up 30%+ · '}
              <b>{sum.up50}</b>
              {' up 50%+'}
            </>
          )}
        </span>
        {sum.stocks > 0 && sum.settled && sum.medianClose !== null && (
          <span className="ch-fold-net">
            <span className="ch-fold-lbl">median close </span>
            <span className={`num ${toneOf(sum.medianClose)}`.trimEnd()}>{fmtPct(sum.medianClose * 100)}</span>
          </span>
        )}
      </summary>
      <div className="ch-fold-body">
        <Body morning={morning} now={now} live={null} labelledBy={id} />
      </div>
    </details>
  )
}
