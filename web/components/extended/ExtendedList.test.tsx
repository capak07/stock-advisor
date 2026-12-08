import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ExtendedFold, ExtendedList } from './ExtendedList'
import { EMPTY_LIST_LINE, PARTIAL_LINE, type ExtendedDay, type ExtendedRow } from '@/lib/extended'
import type { NowResult } from '@/lib/spikes-now'

/** A made-up after-hours list of Mon 2026-12-07 (cutoff 7:30 PM New York), not settled. */
const day = (over: Partial<ExtendedDay> = {}): ExtendedDay => ({
  sessionDay: '2026-12-07',
  session: 'post',
  baseDay: '2026-12-07',
  resultDay: '2026-12-08',
  cutoff: '2026-12-08T00:30:00Z',
  universe: 5588,
  answered: 5412,
  inBand: 2100,
  matched: 23,
  droppedSplit: 0,
  partial: false,
  settledAt: null,
  ...over,
})

/** A made-up listed stock: closed at US$2.23 (+31.2%), US$2.97 at 7:25 PM (+33.2%), 18 bars traded, not settled. */
const row = (over: Partial<ExtendedRow> = {}): ExtendedRow => ({
  sessionDay: '2026-12-07',
  session: 'post',
  rank: 1,
  symbol: 'ZX1',
  name: 'Zx One Corp',
  baseClose: 2.23,
  baseChange: 0.312,
  baseDollar: 55_400_000,
  price: 2.97,
  move: 0.332,
  priceAt: '2026-12-08T00:25:00Z',
  active: 18,
  rOpen: null,
  rHigh: null,
  rLow: null,
  rClose: null,
  highChange: null,
  closeChange: null,
  up30: null,
  up50: null,
  status: 'open',
  ...over,
})

const refresh = async (): Promise<NowResult> => ({ ok: true, message: 'Live prices for 0 of 0.', quotes: {}, at: 0, updates: null, next: null })

/** The listed symbols in the order the table shows them. */
const symbols = (html: string): string[] => [...html.matchAll(/class="sym"[^>]*>([^<]+)</g)].map((m) => m[1])

/** Each row's markup, in order. */
const rowsOf = (html: string): string[] => html.split('data-testid="ext-row"').slice(1)

/** A row's cell markup by its test id. */
const cellOf = (rowHtml: string, testId: string): string =>
  rowHtml.match(new RegExp(`data-testid="${testId}"[^>]*>(.*?)</td>`))?.[1] ?? ''

/** The text of markup, tags dropped. */
const text = (html: string): string => html.replace(/<[^>]+>/g, '')

/** A fold's summary markup. */
const summaryOf = (html: string): string => html.split('</summary>')[0]

describe('ExtendedList', () => {
  it('titles the list by its day and session, with how many it shows and its time', () => {
    const html = renderToStaticMarkup(<ExtendedList day={day()} rows={[row()]} />)
    expect(html).toContain('Monday, Dec 7 · After hours')
    expect(text(html)).toContain('1 of 23 listed · as of 7:30 PM')
    const pre = renderToStaticMarkup(
      <ExtendedList day={day({ session: 'pre', cutoff: '2026-12-07T13:20:00Z', resultDay: '2026-12-07', matched: 1 })} rows={[row({ session: 'pre' })]} />,
    )
    expect(pre).toContain('Monday, Dec 7 · Pre-market')
    expect(text(pre)).toContain('1 listed · as of 8:20 AM')
  })

  it('shows the top 10 by rank', () => {
    const rows = Array.from({ length: 12 }, (_, i) => row({ rank: 12 - i, symbol: `S${12 - i}` }))
    const html = renderToStaticMarkup(<ExtendedList day={day()} rows={rows} />)
    expect(symbols(html)).toEqual(['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10'])
  })

  it('says why each stock is listed and its move over the listing price and time', () => {
    const [r] = rowsOf(renderToStaticMarkup(<ExtendedList day={day()} rows={[row()]} />))
    expect(text(cellOf(r, 'ext-why'))).toBe('After hours · 18 five-minute bars tradedClose US$2.23 · day +31.2% · US$55.4M traded')
    expect(cellOf(r, 'ext-why')).toContain('<b>After hours</b>')
    expect(text(cellOf(r, 'ext-move'))).toBe('Move+33.2%US$2.97 · 7:25 PM')
    expect(cellOf(r, 'ext-move')).toContain('ch-move gain')
  })

  it('reads each result from the listing price', () => {
    const results = [
      row({ symbol: 'A', status: 'settled', up30: true, up50: true, highChange: 0.62, closeChange: 0.21 }),
      row({ symbol: 'B', rank: 2, status: 'settled', up30: true, up50: false, highChange: 0.35, closeChange: -0.08 }),
      row({ symbol: 'C', rank: 3, status: 'settled', up30: false, up50: false, highChange: 0.04, closeChange: -0.12 }),
      row({ symbol: 'D', rank: 4, status: 'void' }),
      row({ symbol: 'E', rank: 5, status: 'no_price' }),
      row({ symbol: 'F', rank: 6 }),
    ]
    const cells = rowsOf(renderToStaticMarkup(<ExtendedList day={day()} rows={results} />)).map((r) => text(cellOf(r, 'ext-result')))
    expect(cells).toEqual([
      'ResultUp 50%close +21.0%',
      'ResultUp 30%close −8.0%',
      'Result−12.0%high +4.0%',
      'ResultVoid: split',
      'ResultNo price',
      'ResultNot settled yet',
    ])
  })

  it('adds the Price now column and Refresh only with a refresh action', () => {
    const plain = renderToStaticMarkup(<ExtendedList day={day()} rows={[row()]} />)
    expect(plain).not.toContain('Price now')
    expect(plain).not.toContain('Refresh live prices')
    const live = renderToStaticMarkup(<ExtendedList day={day()} rows={[row()]} refresh={refresh} />)
    expect(live).toContain('>Price now</th>')
    expect(live).toContain('aria-label="Refresh live prices"')
    expect(live).toContain('ch-live')
  })

  it('says how many more matched, and marks a partial list', () => {
    const html = renderToStaticMarkup(<ExtendedList day={day({ partial: true })} rows={[row()]} />)
    expect(text(html)).toContain('22 more stocks matched · Yahoo answered for 5,412 of 5,588 stocks.')
    expect(html).toContain(PARTIAL_LINE)
    expect(renderToStaticMarkup(<ExtendedList day={day()} rows={[row()]} />)).not.toContain(PARTIAL_LINE)
  })

  it('leaves the stocks dropped for a split out of the listed count', () => {
    const html = renderToStaticMarkup(<ExtendedList day={day({ matched: 23, droppedSplit: 3 })} rows={[row()]} />)
    expect(text(html)).toContain('1 of 20 listed · as of 7:30 PM')
    expect(text(html)).toContain('19 more stocks matched · 3 dropped for a split')
  })

  it('says when nothing matched, with no table', () => {
    const html = renderToStaticMarkup(<ExtendedList day={day({ matched: 0 })} rows={[]} refresh={refresh} />)
    expect(html).toContain(EMPTY_LIST_LINE)
    expect(html).not.toContain('<table')
    expect(text(html)).toContain('as of 7:30 PM')
    expect(text(html)).not.toContain('listed ·')
  })
})

describe('ExtendedFold', () => {
  const settledDay = day({ settledAt: '2026-12-08T21:30:00Z' })

  it('folds a settled list to its counts and median close', () => {
    const rows = [
      row({ symbol: 'A', status: 'settled', up30: true, up50: true, closeChange: 0.21 }),
      row({ symbol: 'B', rank: 2, status: 'settled', up30: true, up50: false, closeChange: -0.08 }),
      row({ symbol: 'C', rank: 3, status: 'settled', up30: false, up50: false, closeChange: -0.12 }),
    ]
    const summary = text(summaryOf(renderToStaticMarkup(<ExtendedFold day={settledDay} rows={rows} />)))
    expect(summary).toBe('Monday, Dec 7 · After hours2 up 30%+ · 1 up 50%+median close −8.0%')
  })

  it('says when a list is not settled, had nothing settled, or matched nothing', () => {
    expect(text(summaryOf(renderToStaticMarkup(<ExtendedFold day={day()} rows={[row()]} />)))).toContain('Not settled yet')
    expect(text(summaryOf(renderToStaticMarkup(<ExtendedFold day={settledDay} rows={[row({ status: 'void' })]} />)))).toContain(
      'Nothing settled',
    )
    expect(text(summaryOf(renderToStaticMarkup(<ExtendedFold day={{ ...settledDay, matched: 0 }} rows={[]} />)))).toContain('None matched')
    expect(text(summaryOf(renderToStaticMarkup(<ExtendedFold day={{ ...settledDay, matched: 1, droppedSplit: 1 }} rows={[]} />)))).toContain(
      'None listed',
    )
  })

  it('opens to the same table without Price now', () => {
    const html = renderToStaticMarkup(<ExtendedFold day={settledDay} rows={[row()]} />)
    expect(html).toContain('data-testid="ext-row"')
    expect(html).not.toContain('Price now')
  })
})
