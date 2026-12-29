import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { MoversFold, MoversList } from './MoversList'
import {
  ALPACA_LINE,
  MOVER_BEST_LINE,
  MOVER_STRONG_LINE,
  NONE_LISTED_LINE,
  PARTIAL_LINE,
  REPLAY_LINE,
  TOP_MOVE_LINE,
  morningsOf,
  type MoverBuild,
  type MoverRow,
  type MoversNowResult,
} from '@/lib/movers'

// The card re-renders the page through the router when a newer list is stored (lib/movers watchNewest); rendering it
// never does.
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

/** A made-up build: Thu 2026-12-10's 7:00 list (cutoff 7:01 AM New York), 6 listed, not partial, not settled. */
const build = (over: Partial<MoverBuild> = {}): MoverBuild => ({
  day: '2026-12-10',
  slot: '07:00',
  baseDay: '2026-12-09',
  cutoff: '2026-12-10T12:01:00Z',
  universe: 5588,
  answered: 5412,
  matched: 6,
  droppedSplit: 0,
  listed: 6,
  firstTime: 6,
  partial: false,
  source: 'yahoo',
  settledAt: null,
  ...over,
})

/** A made-up stock: ZCN, first on the 7:30 list at US$0.7751 (+148.1%), last on the 8:30 list at US$0.95, open. */
const row = (over: Partial<MoverRow> = {}): MoverRow => ({
  day: '2026-12-10',
  symbol: 'ZCN',
  name: 'Zcn Holdings',
  baseClose: 0.3124,
  baseDollar: 62792.4,
  firstSlot: '07:30',
  firstRank: 1,
  firstPrice: 0.7751,
  firstPriceAt: '2026-12-10T12:30:00Z',
  firstMove: 1.4811,
  lastSlot: '08:30',
  lastRank: 1,
  lastPrice: 0.95,
  lastPriceAt: '2026-12-10T13:30:00Z',
  lastMove: 2.041,
  lastActive: 6,
  slots: ['07:30', '08:30'],
  rOpen: null,
  rHigh: null,
  rLow: null,
  rClose: null,
  highChange: null,
  closeChange: null,
  up30: null,
  up50: null,
  listedHigh: null,
  listedHighChange: null,
  listedHighAt: null,
  preHigh: null,
  preHighChange: null,
  preHighAt: null,
  pill: null,
  status: 'open',
  newsTitle: null,
  newsUrl: null,
  newsAt: null,
  newsCheckedAt: null,
  ...over,
})

/** Task 5's morning: builds at 7:00, 7:30 and 8:30 (8:00 missed); ZCN and ZNW on the 8:30 list, ZUP last on 7:30. */
const M = morningsOf(
  [
    build({ slot: '08:30', cutoff: '2026-12-10T13:31:00Z', listed: 12, firstTime: 5, droppedSplit: 1 }),
    build(),
    build({ slot: '07:30', cutoff: '2026-12-10T12:31:00Z', listed: 8, firstTime: 2 }),
  ],
  [
    row({ symbol: 'ZNW', firstSlot: '08:30', firstRank: 2, lastRank: 2, slots: ['08:30'] }),
    row({ symbol: 'ZUP', firstSlot: '07:00', lastSlot: '07:30', lastRank: 2, slots: ['07:00', '07:30'] }),
    row(),
  ],
)[0]
const AT_840 = '2026-12-10T13:40:00Z' // 8:40 AM in New York

const refresh = async (): Promise<MoversNowResult> => ({
  ok: true,
  message: 'Live prices for 0 of 0.',
  quotes: {},
  at: 0,
  updates: null,
  next: null,
  newest: null,
})

/** The text of markup, tags dropped, entities read. */
const text = (html: string): string => html.replace(/<[^>]+>/g, '').replaceAll('&#x27;', "'").replaceAll('&amp;', '&')

/** An element's inner markup by its test id (the first one). */
const byId = (html: string, testId: string): string =>
  html.match(new RegExp(`data-testid="${testId}"[^>]*>(.*?)</(td|p|span|div)>`))?.[1] ?? ''

/** Each listed row's markup, in order. */
const rowsOf = (html: string, testId = 'mv-row'): string[] => html.split(`data-testid="${testId}"`).slice(1)

/** A row's cell markup by its test id. */
const cellOf = (rowHtml: string, testId: string): string => rowHtml.match(new RegExp(`data-testid="${testId}"[^>]*>(.*?)</td>`))?.[1] ?? ''

/** The shown symbols in table order. */
const symbols = (html: string): string[] => [...html.matchAll(/class="sym"[^>]*>([^<]+)</g)].map((m) => m[1])

/** The first table's column heads, in order. */
const heads = (html: string): string[] => [...html.split('</thead>')[0].matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1])

/** A fold's summary markup. */
const summaryOf = (html: string): string => html.split('</summary>')[0]

describe('MoversList', () => {
  it('titles the newest list, says how many it lists and which lists ran', () => {
    const html = renderToStaticMarkup(<MoversList morning={M} now={AT_840} />)
    expect(html).toContain('>Thursday, Dec 10 · 8:30 AM list</h2>')
    expect(text(byId(html, 'mv-listed'))).toBe('12 listed · as of 8:31 AM · 3 of 5 lists so far')
    expect(text(byId(html, 'mv-builds'))).toBe('Lists: 7:00 · 6, 7:30 · 8 (2 new), 8:00 · not built, 8:30 · 12 (5 new)')
    expect(text(byId(html, 'mv-foot'))).toBe('Yahoo answered for 5,412 of 5,588 stocks · 1 dropped for a split · the 8:00 list was not built.')
  })

  it('shows each stock’s headline since the close, linked, or says there was none', () => {
    const news = {
      newsCheckedAt: '2026-12-10T13:36:00Z',
      newsTitle: 'Zcn wins a <big> contract',
      newsUrl: 'https://finance.yahoo.com/news/z.html',
      newsAt: '2026-12-10T13:30:00Z',
    }
    const morning = morningsOf(
      [build({ slot: '08:30', cutoff: '2026-12-10T13:31:00Z' })],
      [row(news), row({ symbol: 'ZNW', lastRank: 2, newsCheckedAt: news.newsCheckedAt }), row({ symbol: 'ZQT', lastRank: 3 })],
    )[0]
    const [zcn, znw, zqt] = rowsOf(renderToStaticMarkup(<MoversList morning={morning} now={AT_840} />))
    expect(byId(zcn, 'mv-news')).toBe(
      'News 8:30 AM · <a href="https://finance.yahoo.com/news/z.html" target="_blank" rel="noopener noreferrer">Zcn wins a &lt;big&gt; contract</a>',
    )
    expect(text(byId(znw, 'mv-news'))).toBe('No headline since the close')
    expect(zqt).not.toContain('mv-news') // never checked: no line
  })

  it('lists the stocks in the order they were first listed, numbered in that order (owner 2026-12-27)', () => {
    const m = morningsOf(
      [build({ slot: '07:30', cutoff: '2026-12-10T12:31:00Z' }), build()],
      [
        // the newer stock has the bigger move on the 7:30 list
        row({ symbol: 'ZNEW', firstSlot: '07:30', firstRank: 1, lastSlot: '07:30', lastRank: 1, slots: ['07:30'] }),
        row({ symbol: 'ZOLD', firstSlot: '07:00', firstRank: 1, lastSlot: '07:30', lastRank: 2, slots: ['07:00', '07:30'] }),
      ],
    )[0]
    const html = renderToStaticMarkup(<MoversList morning={m} now={AT_840} />)
    expect(symbols(html)).toEqual(['ZOLD', 'ZNEW'])
    expect(rowsOf(html).map((r) => text(cellOf(r, 'mv-rank')))).toEqual(['1', '2'])
  })

  it('shows the listed stocks: each one’s line, when it was first listed and its move', () => {
    const html = renderToStaticMarkup(<MoversList morning={M} now={AT_840} />)
    const listed = html.split('No longer listed')[0]
    expect(symbols(listed)).toEqual(['ZCN', 'ZNW'])
    expect(heads(html)).toEqual(['#', 'Stock', 'First listed', 'Move', 'Result'])
    const [first, second] = rowsOf(listed)
    expect(text(cellOf(first, 'mv-rank'))).toBe('1')
    expect(text(byId(first, 'mv-sub'))).toBe('Close US$0.3124 · US$63K traded yesterday · 6 of the last 6 bars traded')
    expect(text(cellOf(first, 'mv-first'))).toBe('First listed7:30 AM listUS$0.7751 · +148.1%')
    expect(text(cellOf(first, 'mv-move'))).toBe('Move+204.1%US$0.9500 · 8:30 AM')
    expect(cellOf(first, 'mv-move')).toContain('num ch-move gain')
    // the lines under a value break only between their parts, so a narrow column never scrolls sideways
    expect(cellOf(first, 'mv-move')).toContain('<div class="sub num xf-start-sub"><span>US$0.9500 ·</span> <span>8:30 AM</span></div>')
    expect(cellOf(first, 'mv-first')).toContain('<div class="sub num xf-start-sub"><span>US$0.7751 ·</span> <span>+148.1%</span></div>')
    expect(text(cellOf(second, 'mv-first'))).toBe('First listed8:30 AM listUS$0.7751 · +148.1%')
    expect(text(cellOf(second, 'mv-rank'))).toBe('2')
  })

  it('lists the stocks no longer on the newest list in their own table', () => {
    const html = renderToStaticMarkup(<MoversList morning={M} now={AT_840} />)
    expect(html).toContain('>No longer listed</h3>')
    const gone = html.split('No longer listed</h3>')[1]
    expect(gone).toContain('data-testid="mv-gone"')
    expect(symbols(gone)).toEqual(['ZUP'])
    const [zup] = rowsOf(gone, 'mv-gone-row')
    expect(text(cellOf(zup, 'mv-move'))).toBe('Move+204.1%US$0.9500 · last on the 7:30 list')
    // the price stays whole; the words may break anywhere
    expect(cellOf(zup, 'mv-move')).toContain('<div class="sub num xf-start-sub"><span>US$0.9500 ·</span> last on the 7:30 list</div>')
    // its # is a muted dash, heard as "No longer listed"
    expect(cellOf(zup, 'mv-rank')).toContain('<span aria-hidden="true">—</span><span class="sr-only">No longer listed</span>')
    expect(heads(gone)).toEqual(['#', 'Stock', 'First listed', 'Move', 'Result'])
  })

  it('adds Price now and Refresh with a refresh action while a stock is open; never once every stock is settled', () => {
    expect(renderToStaticMarkup(<MoversList morning={M} now={AT_840} />)).not.toContain('Price now')
    const live = renderToStaticMarkup(<MoversList morning={M} now={AT_840} refresh={refresh} />)
    expect(heads(live)).toEqual(['#', 'Stock', 'First listed', 'Move', 'Price now', 'Result'])
    expect(heads(live.split('No longer listed</h3>')[1])).toEqual(['#', 'Stock', 'First listed', 'Move', 'Price now', 'Result'])
    expect(live).toContain('aria-label="Refresh live prices"')
    expect(live).toContain('ch-live')
    const settled = { ...M, rows: M.rows.map((r) => ({ ...r, status: 'void' as const })) }
    const done = renderToStaticMarkup(<MoversList morning={settled} now={AT_840} refresh={refresh} />)
    expect(done).not.toContain('Price now')
    expect(done).not.toContain('Refresh live prices')
  })

  it('reads each result, from the listing (owner 2026-12-23)', () => {
    const settled = {
      status: 'settled' as const, highChange: 0.25, closeChange: 0.045, up30: true, up50: true,
      listedHigh: 1.5, listedHighChange: 0.5, listedHighAt: '2026-12-08T13:06:00Z',
    }
    const rows = [
      row({ symbol: 'ZA', lastRank: 1 }),
      row({ symbol: 'ZB', lastRank: 2, status: 'void' }),
      row({ symbol: 'ZC', lastRank: 3, status: 'no_price' }),
      row({ symbol: 'ZD', lastRank: 4, ...settled }),
      // settled without one-minute bars: the regular-session high, with no time
      row({ symbol: 'ZE', lastRank: 5, ...settled, closeChange: -0.125, up30: false, up50: false, listedHigh: null, listedHighChange: null, listedHighAt: null }),
      row({ symbol: 'ZF', lastRank: 6, ...settled, closeChange: 0, listedHigh: 1, listedHighChange: 0, listedHighAt: null }),
    ]
    const html = renderToStaticMarkup(<MoversList morning={{ ...M, rows }} now={AT_840} />)
    const cells = rowsOf(html).map((r) => cellOf(r, 'mv-result'))
    expect(cells.map(text)).toEqual([
      'ResultNot settled yet',
      'ResultVoid: split',
      'ResultNo price',
      'Resultfrom the listing: high +50.0% at 8:05 AM, close +4.5%',
      'Resultfrom the listing: high +25.0%, close −12.5%',
      'Resultfrom the listing: high 0.0%, close 0.0%',
    ])
    expect(cells[0]).toContain('<span class="sub">Not settled yet</span>')
    expect(cells[3]).toContain(
      '<div class="num xf-start-sub" data-testid="mv-listing"><span class="mv-wrap">from the listing:</span> <span class="gain">high +50.0%</span> <span class="gain">at 8:05 AM,</span> <span class="gain">close +4.5%</span></div>',
    )
    expect(cells[4]).toContain('<span class="gain">high +25.0%,</span> <span class="loss">close −12.5%</span>')
    expect(cells[5]).toContain('<span>high 0.0%,</span> <span>close 0.0%</span>')
    expect(html).not.toContain('Up 50%')
    // no open, high and close stored: no line from the open
    expect(html).not.toContain('mv-open')
    // no high from the listing to the open stored: no line for it
    expect(html).not.toContain('mv-pre')
  })

  it('adds the result from the open under the result (owner 2026-12-14)', () => {
    const gnln = { status: 'settled' as const, firstPrice: 1.15, rOpen: 1.33, rHigh: 1.74, rLow: 1.02, rClose: 1.15 }
    const rows = [
      row({ symbol: 'ZA', lastRank: 1, ...gnln, highChange: 0.513, closeChange: 0, up30: true, up50: true }),
      row({ symbol: 'ZB', lastRank: 2, ...gnln, rOpen: 1.2, rHigh: 1.31, rClose: 1.08, highChange: 0.139, closeChange: -0.061, up30: false, up50: false }),
    ]
    const html = renderToStaticMarkup(<MoversList morning={{ ...M, rows }} now={AT_840} />)
    const cells = rowsOf(html).map((r) => cellOf(r, 'mv-result'))
    expect(cells.map(text)).toEqual([
      'Resultfrom the listing: high +51.3%, close 0.0%from the open: high +30.8%, close −13.5%',
      'Resultfrom the listing: high +13.9%, close −6.1%from the open: high +9.2%, close −10.0%',
    ])
    expect(cells[0]).toContain(
      '<div class="sub num xf-start-sub" data-testid="mv-open"><span>from the open:</span> <span>high +30.8%,</span> <span>close −13.5%</span></div>',
    )
  })

  it('adds the high from the listing to the open between the two lines (owner 2026-12-28)', () => {
    const settled = {
      status: 'settled' as const, firstPrice: 1.15, rOpen: 1.33, rHigh: 1.74, rLow: 1.02, rClose: 1.15, highChange: 0.513, closeChange: 0,
      up30: true, up50: true, listedHigh: 1.74, listedHighChange: 0.513, listedHighAt: '2026-12-10T15:06:00Z',
    }
    const rows = [
      row({ symbol: 'ZA', lastRank: 1, ...settled, preHigh: 1.357, preHighChange: 0.18, preHighAt: '2026-12-10T13:43:00Z' }),
      // nothing traded between the listing and the open
      row({ symbol: 'ZB', lastRank: 2, ...settled, preHigh: 1.15, preHighChange: 0, preHighAt: null }),
      // settled without one-minute bars: no line
      row({ symbol: 'ZC', lastRank: 3, ...settled, listedHigh: null, listedHighChange: null, listedHighAt: null }),
    ]
    const html = renderToStaticMarkup(<MoversList morning={{ ...M, rows }} now={AT_840} />)
    const cells = rowsOf(html).map((r) => cellOf(r, 'mv-result'))
    expect(cells.map(text)).toEqual([
      'Resultfrom the listing: high +51.3% at 10:05 AM, close 0.0%listing to the open: high +18.0% at 8:42 AMfrom the open: high +30.8%, close −13.5%',
      'Resultfrom the listing: high +51.3% at 10:05 AM, close 0.0%listing to the open: no tradefrom the open: high +30.8%, close −13.5%',
      'Resultfrom the listing: high +51.3%, close 0.0%from the open: high +30.8%, close −13.5%',
    ])
    // muted, its label free to wrap, the high and its time each kept whole: a narrow column never scrolls sideways
    expect(cells[0]).toContain(
      '<div class="sub num xf-start-sub" data-testid="mv-pre"><span class="mv-wrap">listing to the open:</span> <span>high +18.0%</span> <span>at 8:42 AM</span></div>',
    )
    expect(cells[1]).toContain('<span class="mv-wrap">listing to the open:</span> <span>no trade</span></div>')
    expect(cells[2]).not.toContain('mv-pre')
  })

  it("shows a stock's Best or Strong pill from the morning's +5% Chance list beside its symbol (owner 2026-12-28)", () => {
    const rows = [
      row({ symbol: 'ZA', firstRank: 1, pill: 'best' }),
      row({ symbol: 'ZB', firstRank: 2, pill: 'strong' }),
      row({ symbol: 'ZC', firstRank: 3 }),
      // no longer on the newest list: its pill stays
      row({ symbol: 'ZD', firstSlot: '07:00', lastSlot: '07:30', slots: ['07:00', '07:30'], pill: 'strong' }),
    ]
    const html = renderToStaticMarkup(<MoversList morning={{ ...M, rows }} now={AT_840} />).replaceAll('&#x27;', "'")
    const [a, b, c] = rowsOf(html)
    // the +5% Chance pills' look, with this page's own tooltip
    expect(a).toContain(`>ZA</a><span class="chip ch-best" title="${MOVER_BEST_LINE}" data-testid="mv-best">Best</span>`)
    expect(b).toContain(`>ZB</a><span class="chip ch-strong" title="${MOVER_STRONG_LINE}" data-testid="mv-strong">Strong</span>`)
    // the last listed row's markup runs on into the next table: its own row only
    expect(c.split('</tr>')[0]).not.toContain('class="chip')
    const [gone] = rowsOf(html, 'mv-gone-row')
    expect(gone).toContain('data-testid="mv-strong">Strong</span>')
  })

  it('marks the three biggest moves on the newest list, beside the symbol and after a +5% Chance pill (owner 2026-12-28)', () => {
    const rows = [
      row({ symbol: 'ZA', firstRank: 1, lastMove: 0.2 }),
      row({ symbol: 'ZB', firstRank: 2, lastMove: 0.9, pill: 'strong' }),
      row({ symbol: 'ZC', firstRank: 3, lastMove: 0.5 }),
      row({ symbol: 'ZD', firstRank: 4, lastMove: 1.4 }),
      // no longer on the newest list: never marked, however big its last move
      row({ symbol: 'ZG', firstSlot: '07:00', lastSlot: '07:30', slots: ['07:00', '07:30'], lastMove: 3 }),
    ]
    const html = renderToStaticMarkup(<MoversList morning={{ ...M, rows }} now={AT_840} />).replaceAll('&#x27;', "'")
    const mark = `<span class="chip mv-top" title="${TOP_MOVE_LINE}" data-testid="mv-top-move">Top 3 move</span>`
    const [a, b, c, d] = rowsOf(html).map((r) => r.split('</tr>')[0])
    expect(a).not.toContain('mv-top-move')
    expect(b).toContain(`data-testid="mv-strong">Strong</span>${mark}`)
    expect(c).toContain(`>ZC</a>${mark}`)
    expect(d).toContain(`>ZD</a>${mark}`)
    expect(rowsOf(html, 'mv-gone-row')[0]).not.toContain('mv-top-move')
    expect(html.match(/data-testid="mv-top-move"/g)).toHaveLength(3)
  })

  it('says when the newest list has no stock, with its lists line and no table', () => {
    const none = morningsOf([build({ listed: 0, firstTime: 0, matched: 0 })], [])[0]
    const html = renderToStaticMarkup(<MoversList morning={none} now="2026-12-10T12:10:00Z" refresh={refresh} />)
    expect(text(byId(html, 'mv-none'))).toBe(NONE_LISTED_LINE)
    expect(text(byId(html, 'mv-builds'))).toBe('Lists: 7:00 · 0')
    expect(html).not.toContain('<table')
    expect(html).not.toContain('No longer listed')
    expect(html).not.toContain('Refresh live prices')
  })

  it('marks a partial list only', () => {
    const partial = { ...M, builds: M.builds.map((b) => (b.slot === '08:30' ? { ...b, partial: true } : b)) }
    expect(text(byId(renderToStaticMarkup(<MoversList morning={partial} now={AT_840} />), 'mv-partial'))).toBe(PARTIAL_LINE)
    expect(renderToStaticMarkup(<MoversList morning={M} now={AT_840} />)).not.toContain('mv-partial')
    // an earlier partial list does not mark the newest
    const early = { ...M, builds: M.builds.map((b) => (b.slot === '07:00' ? { ...b, partial: true } : b)) }
    expect(renderToStaticMarkup(<MoversList morning={early} now={AT_840} />)).not.toContain('mv-partial')
  })

  it('says when the newest list was built on Alpaca bars or replayed afterwards, and nothing for a Yahoo list', () => {
    const from = (source: MoverBuild['source']) => ({ ...M, builds: M.builds.map((b) => ({ ...b, source })) })
    expect(text(byId(renderToStaticMarkup(<MoversList morning={from('alpaca')} now={AT_840} />), 'mv-source'))).toBe(ALPACA_LINE)
    expect(text(byId(renderToStaticMarkup(<MoversList morning={from('replay')} now={AT_840} />), 'mv-source'))).toBe(REPLAY_LINE)
    expect(renderToStaticMarkup(<MoversList morning={M} now={AT_840} />)).not.toContain('mv-source')
  })
})

/** Task 5's record mornings: Mon Dec 7 and Tue Dec 8 settled, Wed Dec 9 not. */
const done = { settledAt: '2026-12-08T21:40:00Z' }
const s = (symbol: string, over: Partial<MoverRow>) => row({ symbol, status: 'settled', up30: false, up50: false, ...over })
const RECORD = morningsOf(
  [
    build({ day: '2026-12-07', settledAt: done.settledAt }),
    build({ day: '2026-12-07', slot: '07:30', settledAt: done.settledAt }),
    build({ day: '2026-12-08', listed: 0, firstTime: 0, settledAt: done.settledAt }),
    build({ day: '2026-12-08', slot: '08:00', settledAt: done.settledAt }),
    build({ day: '2026-12-09' }),
  ],
  [
    s('ZA', { day: '2026-12-07', firstSlot: '07:00', lastSlot: '07:30', baseDollar: 60_000, up30: true, up50: true, closeChange: 0.2 }),
    s('ZB', { day: '2026-12-07', firstSlot: '07:00', lastSlot: '07:30', firstRank: 2, lastRank: 2, baseDollar: 900_000, closeChange: -0.1 }),
    s('ZC', { day: '2026-12-07', firstSlot: '07:30', lastSlot: '07:30', lastRank: 3, baseDollar: null, up30: true, closeChange: 0.05 }),
    row({ symbol: 'ZV', day: '2026-12-07', firstSlot: '07:30', lastSlot: '07:30', firstRank: 2, lastRank: 4, baseDollar: 50_000, status: 'void' }),
    s('ZD', { day: '2026-12-08', firstSlot: '08:00', lastSlot: '08:00', baseDollar: 100_000, closeChange: -0.3 }),
    s('ZE', { day: '2026-12-08', firstSlot: '08:00', lastSlot: '08:00', firstRank: 2, lastRank: 2, baseDollar: 2_000_000, closeChange: -0.02 }),
    row({ symbol: 'ZF', day: '2026-12-09', firstSlot: '07:00', lastSlot: '07:00' }),
  ],
)
const LATER = '2026-12-10T13:40:00Z'

describe('MoversFold', () => {
  it('folds a settled morning to its stocks, how many rose 30% and 50%, and the median close', () => {
    const html = renderToStaticMarkup(<MoversFold morning={RECORD[2]} now={LATER} />)
    expect(text(summaryOf(html))).toBe('Monday, Dec 74 stocks · 2 up 30%+ · 1 up 50%+median close +5.0%')
    // open: its lists, the table without Price now, and the foot
    expect(text(byId(html, 'mv-builds'))).toBe('Lists: 7:00 · 6, 7:30 · 6 (6 new), 8:00 · not built, 8:30 · not built, 9:00 · not built')
    expect(symbols(html)).toEqual(['ZA', 'ZB', 'ZC', 'ZV'])
    expect(html).not.toContain('Price now')
    expect(html).toContain('data-testid="mv-foot"')
  })

  it('folds a morning not settled yet, and one with no stock', () => {
    expect(text(summaryOf(renderToStaticMarkup(<MoversFold morning={RECORD[0]} now={LATER} />)))).toBe('Wednesday, Dec 91 stock · Not settled yet')
    const none = morningsOf([build({ day: '2026-12-04', listed: 0, firstTime: 0, settledAt: done.settledAt })], [])[0]
    const html = renderToStaticMarkup(<MoversFold morning={none} now={LATER} />)
    expect(text(summaryOf(html))).toBe('Friday, Dec 4No stocks')
    expect(text(byId(html, 'mv-none'))).toBe(NONE_LISTED_LINE)
  })
})
