import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MoversRecord } from './MoversRecord'
import { RECORD_LINE, RECORD_ROWS, morningsOf, type MoverBuild, type MoverRow } from '@/lib/movers'

/** A made-up build: Thu 2026-12-10's 7:00 list, 6 listed, not settled. */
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

/** A made-up stock: ZCN, first on the 7:30 list at US$0.7751, open. */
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

/** Task 5's record: Mon Dec 7 and Tue Dec 8 are settled, Wed Dec 9 is not. Tuesday's 7:00 list had no stock. */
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
    s('ZA', { day: '2026-12-07', firstSlot: '07:00', baseDollar: 60_000, up30: true, up50: true, closeChange: 0.2 }),
    s('ZB', { day: '2026-12-07', firstSlot: '07:00', firstRank: 2, baseDollar: 900_000, closeChange: -0.1 }),
    s('ZC', { day: '2026-12-07', firstSlot: '07:30', baseDollar: null, up30: true, closeChange: 0.05 }),
    row({ symbol: 'ZV', day: '2026-12-07', firstSlot: '07:30', firstRank: 2, baseDollar: 50_000, status: 'void' }),
    s('ZD', { day: '2026-12-08', firstSlot: '08:00', baseDollar: 100_000, closeChange: -0.3 }),
    s('ZE', { day: '2026-12-08', firstSlot: '08:00', firstRank: 2, baseDollar: 2_000_000, closeChange: -0.02 }),
    row({ symbol: 'ZF', day: '2026-12-09', firstSlot: '07:00' }),
  ],
)

/** The text of markup, tags dropped, entities read. */
const text = (html: string): string => html.replace(/<[^>]+>/g, '').replaceAll('&#x27;', "'").replaceAll('&amp;', '&')

/** A record row's markup by its test id. */
const rowOf = (html: string, testId: string): string => html.match(new RegExp(`<tr[^>]*data-testid="${testId}"[^>]*>(.*?)</tr>`))?.[1] ?? ''

/** A record row's label (its row header). */
const labelOf = (rowHtml: string): string => text(rowHtml.match(/<td role="rowheader"[^>]*>(.*?)<\/td>/)?.[1] ?? '')

/** A record row's values as shown, each without its phone label. */
const cellsOf = (rowHtml: string): string[] =>
  [...rowHtml.matchAll(/<td role="cell"[^>]*>(.*?)<\/td>/g)].map((m) => text(m[1].replace(/<span class="ch-k"[^>]*>[^<]*<\/span>/, '')))

describe('MoversRecord', () => {
  it('counts each group from the settled stocks of settled mornings, in order, since the first morning', () => {
    const html = renderToStaticMarkup(<MoversRecord mornings={RECORD} />)
    expect(html).toContain('>Record</h2>')
    expect(text(html)).toContain('since Dec 7')
    expect(RECORD_ROWS.map(({ testId }) => labelOf(rowOf(html, testId)))).toEqual([
      'All listed stocks',
      'Traded under US$250,000 the day before',
      'Traded US$250,000 or more the day before',
      'Top stock',
    ])
    expect(html.indexOf('mv-record-all')).toBeLessThan(html.indexOf('mv-record-thin'))
    expect(html.indexOf('mv-record-thin')).toBeLessThan(html.indexOf('mv-record-liquid'))
    expect(html.indexOf('mv-record-liquid')).toBeLessThan(html.indexOf('mv-record-top'))
    expect(cellsOf(rowOf(html, 'mv-record-all'))).toEqual(['2', '5', '2 (40.0%)', '1', '−2.0%', '2 of 5'])
    expect(cellsOf(rowOf(html, 'mv-record-thin'))).toEqual(['2', '2', '1 (50.0%)', '1', '−5.0%', '1 of 2'])
    expect(cellsOf(rowOf(html, 'mv-record-liquid'))).toEqual(['2', '2', '0 (0.0%)', '0', '−6.0%', '0 of 2'])
    expect(cellsOf(rowOf(html, 'mv-record-top'))).toEqual(['2', '2', '1 (50.0%)', '1', '−5.0%', '1 of 2'])
    // each value carries its phone label
    expect(rowOf(html, 'mv-record-all')).toContain('<span class="ch-k" aria-hidden="true">Mornings</span>')
    expect(html).toContain('data-testid="mv-record-line"')
    expect(text(html)).toContain(RECORD_LINE)
  })

  it('says when nothing is settled yet, and when settled mornings had no stock', () => {
    const open = renderToStaticMarkup(<MoversRecord mornings={[RECORD[0]]} />)
    for (const { testId } of RECORD_ROWS) expect(cellsOf(rowOf(open, testId))).toEqual(['Nothing settled yet'])
    const none = morningsOf([build({ listed: 0, firstTime: 0, settledAt: done.settledAt })], [])
    const html = renderToStaticMarkup(<MoversRecord mornings={none} />)
    for (const { testId } of RECORD_ROWS) expect(cellsOf(rowOf(html, testId))).toEqual(['No stocks on 1 morning'])
    const two = morningsOf(
      [build({ listed: 0, firstTime: 0, settledAt: done.settledAt }), build({ day: '2026-12-09', listed: 0, firstTime: 0, settledAt: done.settledAt })],
      [],
    )
    expect(cellsOf(rowOf(renderToStaticMarkup(<MoversRecord mornings={two} />), 'mv-record-all'))).toEqual(['No stocks on 2 mornings'])
  })

  it('leaves the since label out with no morning', () => {
    const html = renderToStaticMarkup(<MoversRecord mornings={[]} />)
    expect(text(html)).not.toContain('since')
    expect(cellsOf(rowOf(html, 'mv-record-all'))).toEqual(['Nothing settled yet'])
  })
})
