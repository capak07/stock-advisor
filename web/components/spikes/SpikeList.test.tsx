import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { NowCell, SpikeList } from './SpikeList'
import { EMPTY_DAY_LINE, PARTIAL_LINE, RANK_NOTE, UNRANKED_NOTE, coverageLine, reasonsLine, type SpikeDay, type SpikeRow } from '@/lib/spikes'
import { NOW_MAX, type NowResult } from '@/lib/spikes-now'

/** A made-up List A stock listed on 2026-12-03 after +32.3% on Dec 2 (close US$2.00), not settled. */
const row = (over: Partial<SpikeRow> = {}): SpikeRow => ({
  id: 1,
  day: '2026-12-03',
  jDay: '2026-12-02',
  symbol: 'ZS1',
  name: 'Zs One Corp',
  onA: true,
  onF: false,
  jClose: 2,
  jChange: 0.323,
  run5Change: 0.81,
  volumeX: 12.4,
  dollarVolume: 1_500_000,
  up20: true,
  prior100: false,
  run5: false,
  volx10: true,
  splitDay: '2026-11-11',
  splitRatio: 1 / 24,
  sessionsSinceSplit: 15,
  floatShares: 520_000,
  floatSource: 'yahoo',
  floatValue: 1_040_000,
  shortPct: null,
  premarketStatus: null,
  premarketPrice: null,
  premarketMove: null,
  premarketAt: null,
  dOpen: null,
  dHigh: null,
  dLow: null,
  dClose: null,
  dDollar: null,
  highChange: null,
  closeChange: null,
  doubled: null,
  up50: null,
  status: 'open',
  ...over,
})

const day = (over: Partial<SpikeDay> = {}): SpikeDay => ({
  day: '2026-12-03',
  jDay: '2026-12-02',
  priced: 5000,
  heat: 40,
  onA: 3,
  onF: 2,
  listed: 4,
  droppedSplit: 0,
  floatYahoo: 30,
  floatSaved: 6,
  floatNone: 2,
  floatUnknown: 2,
  floatPartial: false,
  settledAt: null,
  pricedD: null,
  up50Count: null,
  doubled: null,
  ...over,
})

const refresh = async (): Promise<NowResult> => ({ ok: true, message: 'Live prices for 0 of 0.', quotes: {}, at: 0, updates: null, next: null })

/** The listed symbols in the order the table shows them. */
const symbols = (html: string): string[] => [...html.matchAll(/class="sym"[^>]*>([^<]+)</g)].map((m) => m[1])

/** Each row's markup, in order. */
const rowsOf = (html: string): string[] => html.split('data-testid="spike-row"').slice(1)

describe('SpikeList', () => {
  it('puts a stock with a pre-market move first, then both lists, then the smallest float, with each row its mark, reasons and pre-market line', () => {
    const rows = [
      row({ id: 1, symbol: 'ZS1', floatValue: 1_040_000 }),
      row({ id: 2, symbol: 'ZS2', onF: true, floatValue: 3_000_000 }),
      row({ id: 3, symbol: 'ZS3', onA: false, onF: true, floatValue: 500_000, splitRatio: null, sessionsSinceSplit: null }),
      row({
        id: 4,
        symbol: 'ZS4',
        floatValue: null,
        floatShares: null,
        floatSource: 'unknown',
        premarketStatus: 'priced',
        premarketPrice: 2.25,
        premarketMove: 0.123,
        premarketAt: '2026-12-03T13:20:00Z',
      }),
    ]
    const html = renderToStaticMarkup(<SpikeList day={day()} rows={rows} />)
    expect(symbols(html)).toEqual(['ZS4', 'ZS2', 'ZS3', 'ZS1'])
    const shown = rowsOf(html)
    expect(shown[0]).toContain('Pre-market +12.3% at 8:20 AM')
    expect(shown[1]).toContain('Both lists')
    expect(shown[2]).toContain('List F')
    expect(shown[3]).toContain('List A')
    expect(shown[3]).toContain(reasonsLine(rows[0]))
    expect(shown[3]).toContain('Zs One Corp')
    expect(shown[3]).toContain('href="/ticker/ZS1"')
    expect(html).toContain(coverageLine(day()))
    expect(html).not.toContain(PARTIAL_LINE)
    expect(html).not.toContain(EMPTY_DAY_LINE)
  })

  const ranked = (n: number): SpikeRow[] =>
    Array.from({ length: n }, (_, i) =>
      row({ id: i + 1, symbol: `ZR${String(i).padStart(2, '0')}`, premarketStatus: 'priced', premarketMove: i / 100 }))

  it('ranks by the pre-market move and shows only the top 10, with how many more matched', () => {
    const html = renderToStaticMarkup(<SpikeList day={day({ listed: 12 })} rows={ranked(12)} />)
    expect(symbols(html)).toEqual(['ZR11', 'ZR10', 'ZR09', 'ZR08', 'ZR07', 'ZR06', 'ZR05', 'ZR04', 'ZR03', 'ZR02'])
    expect(html).toContain('data-testid="spike-more"')
    expect(html).toContain('2 more stocks matched the rules.')
  })

  it('shows a list of 10 whole with no more line, and says 1 more for 11 (Review Focus 3)', () => {
    const ten = renderToStaticMarkup(<SpikeList day={day({ listed: 10 })} rows={ranked(10)} />)
    expect(symbols(ten)).toHaveLength(10)
    expect(ten).not.toContain('data-testid="spike-more"')
    const eleven = renderToStaticMarkup(<SpikeList day={day({ listed: 11 })} rows={ranked(11)} />)
    expect(symbols(eleven)).toHaveLength(10)
    expect(eleven).toContain('1 more stock matched the rules.')
  })

  it("says today's list is ranked, or that it keeps the usual order with no pre-market prices (Review Focus 1)", () => {
    const priced = [row({ symbol: 'ZP1', premarketStatus: 'priced', premarketMove: 0.3 }), row({ id: 2, symbol: 'ZP2', premarketStatus: 'no_trades' })]
    expect(renderToStaticMarkup(<SpikeList day={day()} rows={priced} note />)).toContain(RANK_NOTE)
    const none = [row({ symbol: 'ZP1', premarketStatus: 'failed' }), row({ id: 2, symbol: 'ZP2' })]
    const html = renderToStaticMarkup(<SpikeList day={day()} rows={none} note />)
    expect(html).toContain(UNRANKED_NOTE)
    expect(html).not.toContain(RANK_NOTE)
  })

  it('notes an earlier list only when it kept the usual order', () => {
    const priced = renderToStaticMarkup(<SpikeList day={day()} rows={[row({ premarketStatus: 'priced', premarketMove: 0.3 })]} />)
    expect(priced).not.toContain('data-testid="spike-order-note"')
    const none = renderToStaticMarkup(<SpikeList day={day()} rows={[row({ premarketStatus: 'no_trades' })]} />)
    expect(none).toContain(UNRANKED_NOTE)
  })

  it("says how many stocks a ranked list could not price, on today's list and an earlier one", () => {
    const rows = [
      ...Array.from({ length: 8 }, (_, i) => row({ id: i + 1, symbol: `ZP${i}`, premarketStatus: 'priced', premarketMove: (i + 1) / 100 })),
      ...Array.from({ length: 3 }, (_, i) => row({ id: 9 + i, symbol: `ZF${i}`, premarketStatus: 'failed' })),
      row({ id: 12, symbol: 'ZN0', premarketStatus: 'no_trades' }),
    ]
    const unpriced = 'The pre-market lookup failed for 3 of 12 stocks, so they were not ranked.'
    const today = renderToStaticMarkup(<SpikeList day={day({ listed: 12 })} rows={rows} note />)
    // the 8 priced first, biggest move first, then 2 more in the usual order (same list and float: by symbol)
    expect(symbols(today)).toEqual(['ZP7', 'ZP6', 'ZP5', 'ZP4', 'ZP3', 'ZP2', 'ZP1', 'ZP0', 'ZF0', 'ZF1'])
    expect(today).toContain('2 more stocks matched the rules.')
    expect(today).toContain(RANK_NOTE)
    expect(today).toContain(unpriced)
    const earlier = renderToStaticMarkup(<SpikeList day={day({ listed: 12 })} rows={rows} />)
    expect(earlier).not.toContain('data-testid="spike-order-note"')
    expect(earlier).toContain(unpriced)
  })

  it('leaves the unpriced line out when only no-trade stocks are unranked, and on a list that kept the usual order', () => {
    const noTrades = [row({ symbol: 'ZP1', premarketStatus: 'priced', premarketMove: 0.3 }), row({ id: 2, symbol: 'ZN1', premarketStatus: 'no_trades' })]
    expect(renderToStaticMarkup(<SpikeList day={day()} rows={noTrades} note />)).not.toContain('data-testid="spike-unpriced"')
    const failed = [row({ symbol: 'ZF1', premarketStatus: 'failed' }), row({ id: 2, symbol: 'ZF2', premarketStatus: 'failed' })]
    const html = renderToStaticMarkup(<SpikeList day={day()} rows={failed} note />)
    expect(html).toContain(UNRANKED_NOTE)
    expect(html).not.toContain('data-testid="spike-unpriced"')
  })

  it('has a Now cell for each of the 10 shown only', () => {
    const html = renderToStaticMarkup(<SpikeList day={day({ listed: 12 })} rows={ranked(12)} refresh={refresh} />)
    expect([...html.matchAll(/data-testid="spike-now"/g)]).toHaveLength(10)
  })

  it('says no stock matched on a morning that listed none', () => {
    const html = renderToStaticMarkup(<SpikeList day={day({ listed: 0, onA: 0, onF: 0 })} rows={[]} note refresh={refresh} />)
    expect(html).toContain(EMPTY_DAY_LINE)
    expect(html).not.toContain('data-testid="spike-row"')
    expect(html).not.toContain('<table')
    expect(html).not.toContain('data-testid="spike-order-note"')
    expect(html).not.toContain('Refresh')
    expect(html).toContain(coverageLine(day()))
  })

  it('says List F is partial on a partial morning, and not that nothing matched (Review Focus 1)', () => {
    const partial = day({ floatYahoo: 0, floatSaved: 0, floatUnknown: 40, floatNone: 0, floatPartial: true })
    const listed = renderToStaticMarkup(<SpikeList day={partial} rows={[row()]} />)
    expect(listed).toContain(PARTIAL_LINE)
    const empty = renderToStaticMarkup(<SpikeList day={{ ...partial, listed: 0 }} rows={[]} />)
    expect(empty).toContain(PARTIAL_LINE)
    expect(empty).not.toContain(EMPTY_DAY_LINE)
  })

  it('has no Now column or Refresh button without a refresh function', () => {
    const html = renderToStaticMarkup(<SpikeList day={day()} rows={[row()]} />)
    expect(html).not.toContain('data-testid="spike-now"')
    expect(html).not.toContain('>Now<')
    expect(html).not.toContain('Refresh')
  })

  it('with a refresh function, has a Now column, blank until the first prices arrive, and a Refresh button', () => {
    const html = renderToStaticMarkup(<SpikeList day={day()} rows={[row(), row({ id: 2, symbol: 'ZS2' })]} refresh={refresh} />)
    expect(html).toContain('>Now<')
    expect(html).toMatch(/<button[^>]*>.*Refresh/)
    const cells = [...html.matchAll(/data-testid="spike-now"[^>]*>(.*?)<\/td>/g)].map((m) => m[1])
    expect(cells).toEqual(['', ''])
  })

  it("shows each row's result: doubled, up 50%, its close, not settled, no price or void", () => {
    const rows = [
      row({ id: 1, symbol: 'ZS1', status: 'settled', doubled: true, up50: true, highChange: 1.2, closeChange: 0.6 }),
      row({ id: 2, symbol: 'ZS2', status: 'settled', doubled: false, up50: true, highChange: 0.55, closeChange: 0.2 }),
      row({ id: 3, symbol: 'ZS3', status: 'settled', doubled: false, up50: false, highChange: 0.1, closeChange: -0.031 }),
      row({ id: 4, symbol: 'ZS4' }),
      row({ id: 5, symbol: 'ZS5', status: 'no_price' }),
      row({ id: 6, symbol: 'ZS6', status: 'void' }),
    ].map((r, i) => ({ ...r, floatValue: 1_000_000 + i }))
    const shown = rowsOf(renderToStaticMarkup(<SpikeList day={day()} rows={rows} />))
    expect(shown[0]).toContain('Doubled')
    expect(shown[0]).toContain('close +60.0%')
    expect(shown[1]).toContain('Up 50%')
    expect(shown[2]).toContain('−3.1%')
    expect(shown[2]).toContain('high +10.0%')
    expect(shown[3]).toContain('Not settled yet')
    expect(shown[4]).toContain('No price')
    expect(shown[5]).toContain('Void: split')
  })
})

describe('NowCell', () => {
  const table = (cell: React.ReactNode) => renderToStaticMarkup(<table><tbody><tr>{cell}</tr></tbody></table>)

  it('is blank before a refresh', () => {
    expect(table(<NowCell row={row()} day="2026-12-03" quote={undefined} asked={false} />)).toMatch(/data-testid="spike-now"[^>]*><\/td>/)
  })

  it(`stays blank after a refresh for a stock past the first ${NOW_MAX}, which was not asked`, () => {
    const quote = { price: 2.5, dayHigh: 3.1, open: 2.2, at: '2026-12-03T15:00:00Z' }
    const html = table(<NowCell row={row()} day="2026-12-03" quote={quote} asked={false} />)
    expect(html).toMatch(/data-testid="spike-now"[^>]*><\/td>/)
    expect(html).not.toContain('No live price')
  })

  it("shows the price, its change from today's open and from J's close, and the day's high so far", () => {
    const quote = { price: 2.5, dayHigh: 3.1, open: 2.2, at: '2026-12-03T15:00:00Z' }
    const html = table(<NowCell row={row()} day="2026-12-03" quote={quote} asked />)
    const lines = [...html.matchAll(/<(?:span|div)[^>]*>([^<]+)</g)].map((m) => m[1])
    // J's close is US$2.00; 2.50 / 2.20 − 1 = +13.6% since the open
    expect(lines).toEqual(['US$2.50', 'open +13.6%', 'close +25.0%', 'high US$3.10'])
  })

  it('shows a fall from the open as a loss, and leaves the open line out when Yahoo gave no open', () => {
    const down = table(<NowCell row={row()} day="2026-12-03" quote={{ price: 2.5, dayHigh: 3.1, open: 2.8, at: '2026-12-03T15:00:00Z' }} asked />)
    expect(down).toMatch(/class="sub num loss"[^>]*>open −10\.7%</)
    const none = table(<NowCell row={row()} day="2026-12-03" quote={{ price: 2.5, dayHigh: 3.1, open: null, at: '2026-12-03T15:00:00Z' }} asked />)
    expect(none).not.toContain('open')
    expect(none).toContain('close +25.0%')
  })

  it('says when Yahoo had no price for the stock', () => {
    expect(table(<NowCell row={row()} day="2026-12-03" quote={undefined} asked />)).toContain('No live price')
  })

  it("says the stock has not traded yet today when the quote is from before the list's day", () => {
    // before the 9:30 AM open Yahoo still shows the last session's close: Dec 2 at 4:00 PM New York
    const html = table(<NowCell row={row()} day="2026-12-03" quote={{ price: 2.5, dayHigh: 3.1, open: 2.2, at: '2026-12-02T21:00:00Z' }} asked />)
    expect(html).toContain('No trades yet today')
    expect(html).not.toContain('US$2.50')
    expect(html).not.toContain('+25.0%')
    expect(html).not.toContain('open')
    expect(html).not.toContain('high')
  })
})
