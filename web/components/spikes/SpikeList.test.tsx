import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SpikeFold, SpikeList } from './SpikeList'
import { EMPTY_DAY_LINE, PARTIAL_LINE, RANK_NOTE, UNRANKED_NOTE, type SpikeDay, type SpikeRow } from '@/lib/spikes'
import type { NowResult } from '@/lib/spikes-now'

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

const COVERAGE = 'float known for 36 of 40 stocks with heat (Yahoo 30, saved 6)'

const refresh = async (): Promise<NowResult> => ({ ok: true, message: 'Live prices for 0 of 0.', quotes: {}, at: 0, updates: null, next: null })

/** The listed symbols in the order the table shows them. */
const symbols = (html: string): string[] => [...html.matchAll(/class="sym"[^>]*>([^<]+)</g)].map((m) => m[1])

/** Each row's markup, in order. */
const rowsOf = (html: string): string[] => html.split('data-testid="spike-row"').slice(1)

/** A row's pre-market cell markup. */
const premarketOf = (rowHtml: string): string => rowHtml.match(/data-testid="spike-premarket"[^>]*>(.*?)<\/td>/)?.[1] ?? ''

/** A fold's summary markup only (not its open body, which repeats some of the same words). */
const summaryOf = (html: string): string => html.split('</summary>')[0]

/** The text of the element carrying `testId` (its first text run). */
const textOf = (html: string, testId: string): string | null =>
  html.match(new RegExp(`data-testid="${testId}"[^>]*>([^<]*)<`))?.[1] ?? null

const ranked = (n: number): SpikeRow[] =>
  Array.from({ length: n }, (_, i) =>
    row({ id: i + 1, symbol: `ZR${String(i).padStart(2, '0')}`, premarketStatus: 'priced', premarketMove: i / 100 }))

describe('SpikeList', () => {
  it('ranks a stock with a pre-market move first, then both lists, then the smallest float, each row with its place, why it is listed and its pre-market move', () => {
    const rows = [
      row({ id: 1, symbol: 'ZS1', floatValue: 1_040_000 }),
      row({ id: 2, symbol: 'ZS2', onF: true, floatValue: 3_000_000, floatSource: 'saved' }),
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
    expect(shown.map((r) => r.match(/class="ch-rk num"[^>]*>(\d+)</)?.[1])).toEqual(['1', '2', '3', '4'])
    // the move over its price and time, coloured
    expect(shown[0]).toMatch(/class="num ch-move gain"[^>]*>\+12\.3%</)
    expect(shown[0]).toContain('US$2.25 · 8:20 AM')
    // line 1: the list and what shrank its shares; a saved float is marked and its value is in the tooltip
    expect(shown[1]).toMatch(/<b>Both lists<\/b> · split 1-for-24, 15 sessions ago · <span title="Float value US\$3\.0M at yesterday&#x27;s close">float 0\.52M<\/span><span class="sw-saved"> saved<\/span>/)
    expect(shown[2]).toMatch(/<b>List F<\/b> · <span[^>]*>float 0\.52M<\/span><\/div>/)
    expect(shown[3]).toMatch(/<b>List A<\/b> · split 1-for-24, 15 sessions ago<\/div>/)
    // line 2: the heat
    expect(shown[3]).toContain('Close US$2.00 · yesterday +32.3% · 5 sessions +81.0% · volume 12.4×')
    expect(shown[3]).toContain('Zs One Corp')
    expect(shown[3]).toContain('href="/ticker/ZS1"')
    // the 3 without a reading were never ranked
    expect(textOf(html, 'spike-foot')).toBe(
      `${COVERAGE.charAt(0).toUpperCase()}${COVERAGE.slice(1)} · the pre-market lookup failed for 3 of 4 stocks, so they were not ranked.`,
    )
    expect(html).not.toContain(PARTIAL_LINE)
    expect(html).not.toContain(EMPTY_DAY_LINE)
  })

  it('shows only the top 10, says how many of how many are listed, and how many more matched', () => {
    const html = renderToStaticMarkup(<SpikeList day={day({ listed: 12 })} rows={ranked(12)} />)
    expect(symbols(html)).toEqual(['ZR11', 'ZR10', 'ZR09', 'ZR08', 'ZR07', 'ZR06', 'ZR05', 'ZR04', 'ZR03', 'ZR02'])
    expect(html).toContain('>10 of 12 listed<')
    expect(textOf(html, 'spike-foot')).toBe(`2 more stocks matched the rules · ${COVERAGE}.`)
  })

  it('shows a list of 10 whole with no more line, and says 1 more for 11 (Review Focus 3)', () => {
    const ten = renderToStaticMarkup(<SpikeList day={day({ listed: 10 })} rows={ranked(10)} />)
    expect(symbols(ten)).toHaveLength(10)
    expect(ten).toContain('>10 listed<')
    expect(textOf(ten, 'spike-foot')).not.toContain('more')
    const eleven = renderToStaticMarkup(<SpikeList day={day({ listed: 11 })} rows={ranked(11)} />)
    expect(symbols(eleven)).toHaveLength(10)
    expect(textOf(eleven, 'spike-foot')).toContain('1 more stock matched the rules · ')
  })

  it("says today's list is ranked, or that it keeps the usual order with no pre-market prices (Review Focus 1)", () => {
    const priced = [row({ symbol: 'ZP1', premarketStatus: 'priced', premarketMove: 0.3 }), row({ id: 2, symbol: 'ZP2', premarketStatus: 'no_trades' })]
    expect(textOf(renderToStaticMarkup(<SpikeList day={day()} rows={priced} note />), 'spike-order-note')).toBe(RANK_NOTE)
    const none = [row({ symbol: 'ZP1', premarketStatus: 'failed' }), row({ id: 2, symbol: 'ZP2' })]
    const html = renderToStaticMarkup(<SpikeList day={day()} rows={none} note />)
    expect(textOf(html, 'spike-order-note')).toBe(UNRANKED_NOTE)
    expect(html).not.toContain(RANK_NOTE)
  })

  it('says how many stocks a ranked list could not price, in its foot line', () => {
    const rows = [
      ...Array.from({ length: 8 }, (_, i) => row({ id: i + 1, symbol: `ZP${i}`, premarketStatus: 'priced', premarketMove: (i + 1) / 100 })),
      ...Array.from({ length: 3 }, (_, i) => row({ id: 9 + i, symbol: `ZF${i}`, premarketStatus: 'failed' })),
      row({ id: 12, symbol: 'ZN0', premarketStatus: 'no_trades' }),
    ]
    const html = renderToStaticMarkup(<SpikeList day={day({ listed: 12 })} rows={rows} note />)
    // the 8 priced first, biggest move first, then 2 more in the usual order (same list and float: by symbol)
    expect(symbols(html)).toEqual(['ZP7', 'ZP6', 'ZP5', 'ZP4', 'ZP3', 'ZP2', 'ZP1', 'ZP0', 'ZF0', 'ZF1'])
    expect(textOf(html, 'spike-foot')).toBe(
      `2 more stocks matched the rules · ${COVERAGE} · the pre-market lookup failed for 3 of 12 stocks, so they were not ranked.`,
    )
    // a failed lookup reads as unavailable in its own pre-market cell; a priced one does not
    const shown = rowsOf(html)
    expect(premarketOf(shown[8])).toContain('Unavailable')
    expect(premarketOf(shown[8])).toContain('lookup failed')
    expect(premarketOf(shown[0])).not.toContain('lookup failed')
  })

  it('leaves the unpriced count out when only no-trade stocks are unranked, and on a list that kept the usual order', () => {
    const noTrades = [row({ symbol: 'ZP1', premarketStatus: 'priced', premarketMove: 0.3 }), row({ id: 2, symbol: 'ZN1', premarketStatus: 'no_trades' })]
    expect(textOf(renderToStaticMarkup(<SpikeList day={day()} rows={noTrades} note />), 'spike-foot')).not.toContain('lookup failed')
    const failed = [row({ symbol: 'ZF1', premarketStatus: 'failed' }), row({ id: 2, symbol: 'ZF2', premarketStatus: 'failed' })]
    const html = renderToStaticMarkup(<SpikeList day={day()} rows={failed} note />)
    expect(textOf(html, 'spike-order-note')).toBe(UNRANKED_NOTE)
    expect(textOf(html, 'spike-foot')).not.toContain('lookup failed')
  })

  it('has a Price now cell for each of the 10 shown only, before the result', () => {
    const html = renderToStaticMarkup(<SpikeList day={day({ listed: 12 })} rows={ranked(12)} refresh={refresh} />)
    expect([...html.matchAll(/data-testid="spike-now"/g)]).toHaveLength(10)
    const heads = [...html.matchAll(/role="columnheader"[^>]*>([^<]*)</g)].map((m) => m[1])
    expect(heads).toEqual(['#', 'Stock', 'Why listed', 'Pre-market', 'Price now', 'From the open'])
  })

  it('says no stock matched on a morning that listed none, still with the float coverage', () => {
    const html = renderToStaticMarkup(<SpikeList day={day({ listed: 0, onA: 0, onF: 0 })} rows={[]} note refresh={refresh} />)
    expect(html).toContain(EMPTY_DAY_LINE)
    expect(html).not.toContain('data-testid="spike-row"')
    expect(html).not.toContain('<table')
    expect(html).not.toContain('data-testid="spike-order-note"')
    expect(html).not.toContain('Refresh')
    expect(html).not.toContain(' listed<')
    expect(textOf(html, 'spike-foot')).toBe(`${COVERAGE.charAt(0).toUpperCase()}${COVERAGE.slice(1)}.`)
  })

  it('says List F is partial on a partial morning, and not that nothing matched (Review Focus 1)', () => {
    const partial = day({ floatYahoo: 0, floatSaved: 0, floatUnknown: 40, floatNone: 0, floatPartial: true })
    const listed = renderToStaticMarkup(<SpikeList day={partial} rows={[row()]} />)
    expect(textOf(listed, 'spike-partial-day')).toBe(PARTIAL_LINE)
    const empty = renderToStaticMarkup(<SpikeList day={{ ...partial, listed: 0 }} rows={[]} />)
    expect(empty).toContain(PARTIAL_LINE)
    expect(empty).not.toContain(EMPTY_DAY_LINE)
  })

  it('has no Price now column or Refresh button without a refresh function', () => {
    const html = renderToStaticMarkup(<SpikeList day={day()} rows={[row()]} />)
    expect(html).not.toContain('data-testid="spike-now"')
    expect(html).not.toContain('Price now')
    expect(html).not.toContain('Refresh')
  })

  it('with a refresh function, has a Price now column, blank until the first prices arrive, and a Refresh button', () => {
    const html = renderToStaticMarkup(<SpikeList day={day()} rows={[row(), row({ id: 2, symbol: 'ZS2' })]} refresh={refresh} />)
    expect(html).toMatch(/<button[^>]*aria-label="Refresh live prices"[^>]*>.*Refresh/)
    const cells = [...html.matchAll(/data-testid="spike-now"[^>]*>(.*?)<\/td>/g)].map((m) => m[1])
    expect(cells).toEqual(['<span class="ch-k" aria-hidden="true">Price now</span>', '<span class="ch-k" aria-hidden="true">Price now</span>'])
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
    // stacked on a narrow card, each result sits under its label: results count from the listing day's open
    for (const r of shown) expect(r).toContain('<span class="ch-k" aria-hidden="true">From the open</span>')
    expect(shown[0]).toContain('Doubled')
    expect(shown[0]).toContain('close +60.0%')
    expect(shown[1]).toContain('Up 50%')
    expect(shown[2]).toContain('−3.1%')
    expect(shown[2]).toContain('high +10.0%')
    expect(shown[3]).toContain('Not settled yet')
    expect(shown[4]).toContain('No price')
    expect(shown[5]).toContain('Void: split')
  })

  it('keeps table semantics for screen readers: explicit roles, the stock as the row header', () => {
    const html = renderToStaticMarkup(<SpikeList day={day()} rows={[row()]} refresh={refresh} />)
    expect(html).toMatch(/<table role="table"[^>]*aria-labelledby="spike-2026-12-03-h"/)
    expect([...html.matchAll(/role="rowgroup"/g)]).toHaveLength(2)
    expect(html).toContain('role="rowheader"')
    expect(html).toContain('id="spike-2026-12-03-h"')
  })
})

describe('SpikeFold', () => {
  const settled = (over: Partial<SpikeRow>): SpikeRow => row({ status: 'settled', doubled: false, up50: false, closeChange: 0, ...over })

  it('folds a settled morning to its day, how many doubled and rose 50%, and the median close; open, its table without Price now', () => {
    const rows = [
      settled({ id: 1, symbol: 'ZA', premarketStatus: 'priced', premarketMove: 0.3, doubled: true, up50: true, closeChange: 0.6 }),
      settled({ id: 2, symbol: 'ZB', premarketStatus: 'priced', premarketMove: 0.2, up50: true, closeChange: 0.1 }),
      settled({ id: 3, symbol: 'ZC', premarketStatus: 'priced', premarketMove: 0.1, closeChange: -0.2 }),
    ]
    const html = renderToStaticMarkup(<SpikeFold day={day({ settledAt: '2026-12-04T13:20:00Z', listed: 3 })} rows={rows} />)
    expect(html).toMatch(/^<details class="ch-fold" data-testid="spike-earlier">/)
    expect(html).toContain('Thursday, Dec 3')
    expect(html).toMatch(/<b>1<\/b> doubled · <b>2<\/b> up 50%\+/)
    expect(html).toMatch(/median close <\/span><span class="num gain">\+10\.0%</)
    expect(symbols(html)).toEqual(['ZA', 'ZB', 'ZC'])
    expect(html).not.toContain('Price now')
    expect(html).not.toContain('Refresh')
    expect(textOf(html, 'spike-foot')).toBe(`${COVERAGE.charAt(0).toUpperCase()}${COVERAGE.slice(1)}.`)
  })

  it('says a morning is not settled yet, settled with nothing to count, or listed nothing', () => {
    // each state is checked in the summary alone: the open body repeats some of the same words
    const open = renderToStaticMarkup(<SpikeFold day={day()} rows={[row()]} />)
    expect(summaryOf(open)).toContain('Not settled yet')
    const voided = renderToStaticMarkup(<SpikeFold day={day({ settledAt: '2026-12-04T13:20:00Z' })} rows={[row({ status: 'void' })]} />)
    expect(summaryOf(voided)).toContain('Nothing settled')
    expect(voided).not.toContain('median close')
    const empty = renderToStaticMarkup(<SpikeFold day={day({ settledAt: '2026-12-04T13:20:00Z', listed: 0 })} rows={[]} />)
    expect(summaryOf(empty)).toContain('No stock matched')
    expect(empty).toContain(EMPTY_DAY_LINE)
    // a partial morning that listed none could not check List F: it says so, not that nothing matched
    const partial = renderToStaticMarkup(
      <SpikeFold day={day({ settledAt: '2026-12-04T13:20:00Z', listed: 0, floatPartial: true })} rows={[]} />,
    )
    expect(summaryOf(partial)).toContain('None listed · List F partial')
    expect(partial).not.toContain('No stock matched')
    expect(partial).toContain(PARTIAL_LINE)
  })

  it('notes an earlier list only when it kept the usual order', () => {
    const priced = renderToStaticMarkup(<SpikeFold day={day()} rows={[row({ premarketStatus: 'priced', premarketMove: 0.3 })]} />)
    expect(priced).not.toContain('data-testid="spike-order-note"')
    const none = renderToStaticMarkup(<SpikeFold day={day()} rows={[row({ premarketStatus: 'no_trades' })]} />)
    expect(textOf(none, 'spike-order-note')).toBe(UNRANKED_NOTE)
  })
})
