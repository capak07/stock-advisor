import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AfterhoursCard } from './AfterhoursCard'
import { AfterhoursFold, AfterhoursNewest } from './AfterhoursList'
import { AH_EMPTY_LINE, AH_LINE, AH_NOTES, AH_RECORD_LINE, type AhData, type AhNight, type AhRow } from '@/lib/afterhours-forecast'
import { NONE_SCORED_LINE, PARTIAL_LINE } from '@/lib/extended-forecast'
import type { NowResult } from '@/lib/spikes-now'

/** A made-up night: Mon 2026-12-07, cutoff 4:10 PM New York, built at 4:19 PM, 812 scored, open. */
const night = (over: Partial<AhNight> = {}): AhNight => ({
  day: '2026-12-07',
  cutoff: '2026-12-07T21:10:00Z',
  builtAt: '2026-12-07T21:19:00Z',
  universe: 5588,
  answered: 5412,
  inBand: 830,
  scored: 812,
  partial: false,
  settledAt: null,
  ...over,
})

/** A made-up stock: chance rank 1 at 22.5%, +31.2% at 3:30, +3.1% after hours by 4:10 at US$2.30 (US$55.4M the
 * session before, 4.2x usual), not settled. */
const row = (over: Partial<AhRow> = {}): AhRow => ({
  day: '2026-12-07',
  symbol: 'ZH1',
  name: 'Zh One Corp',
  chanceRank: 1,
  moveRank: null,
  chance: 0.225,
  p0: 2.3,
  p0At: '2026-12-07T21:10:00Z',
  tClose: 2.23,
  dayChange: 0.312,
  ahMove: 0.031,
  dollarVolume: 55_400_000,
  dollarMultiple: 4.2,
  endChange: null,
  highChange: null,
  spiked: null,
  status: 'open',
  ...over,
})

const refresh = async (): Promise<NowResult> => ({ ok: true, message: 'Live prices for 0 of 0.', quotes: {}, at: 0, updates: null, next: null })

const data = (over: Partial<AhData> = {}): AhData => ({ nights: [{ night: night(), rows: [row()] }], history: [], allNights: [], ...over })

/** The text of markup, tags dropped, entities read. */
const text = (html: string): string => html.replace(/<[^>]+>/g, '').replaceAll('&#x27;', "'").replaceAll('&amp;', '&')

/** Each table row's markup, in order. */
const rowsOf = (html: string): string[] => html.split('data-testid="ah-row"').slice(1)

/** A row's cell markup by its test id. */
const cellOf = (rowHtml: string, testId: string): string => rowHtml.match(new RegExp(`data-testid="${testId}"[^>]*>(.*?)</td>`))?.[1] ?? ''

/** The shown symbols in table order. */
const symbols = (html: string): string[] => [...html.matchAll(/class="sym"[^>]*>([^<]+)</g)].map((m) => m[1])

/** A record row's text by its test id. */
const recordText = (html: string, testId: string): string =>
  text(html.match(new RegExp(`<tr[^>]*data-testid="${testId}"[^>]*>(.*?)</tr>`))?.[1] ?? '')

/** An element's text by its test id (a p, a div or a span). */
const lineOf = (html: string, testId: string): string =>
  text(html.match(new RegExp(`data-testid="${testId}"[^>]*>(.*?)</(p|div|span)>`))?.[1] ?? '')

/** A fold's summary markup. */
const summaryOf = (html: string): string => html.split('</summary>')[0]

describe('AfterhoursCard', () => {
  it('before the first night says when it comes, and nothing else', () => {
    const html = renderToStaticMarkup(<AfterhoursCard data={{ nights: [], history: [], allNights: [] }} refresh={refresh} />)
    expect(html).toContain('data-testid="ah-card"')
    expect(html).toContain('>After-hours forecast</h2>')
    expect(html).toContain('data-testid="ah-empty"')
    expect(html).toContain(AH_EMPTY_LINE)
    expect(html).not.toContain('<table')
    expect(html).not.toContain('Notes')
    expect(html).not.toContain('Record')
  })

  it('titles the newest night, with how many it shows of those scored, the line and the card name', () => {
    const html = renderToStaticMarkup(<AfterhoursCard data={data()} />)
    expect(html).toContain('id="ah-kicker"')
    expect(html).toContain('After-hours forecast')
    expect(html).toContain('aria-labelledby="ah-kicker ah-h"')
    expect(html).toMatch(/<h2 id="ah-h">Monday, Dec 7 · after hours, 4:10 to 8 PM<\/h2>/)
    expect(lineOf(html, 'ah-scored')).toBe('1 of 812 scored · as of 4:10 PM')
    expect(lineOf(html, 'ah-line')).toBe(AH_LINE)
    // never the Pre-market card's ids or test ids (its classes are shared)
    expect(html).not.toMatch(/(id|data-testid|aria-labelledby)="[^"]*xf-/)
  })

  it('shows chance ranks 1 to 10 in order, each with both why lines, its chance and its result', () => {
    const rows = [
      ...Array.from({ length: 30 }, (_, i) => row({ symbol: `C${30 - i}`, chanceRank: 30 - i })),
      row({ symbol: 'MOVER', chanceRank: null, moveRank: 1 }),
    ]
    const html = renderToStaticMarkup(<AfterhoursCard data={data({ nights: [{ night: night(), rows }] })} />)
    expect(symbols(html)).toEqual(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10'])
    expect(rowsOf(html).map((r) => text(r.match(/class="ch-rk num">(\d+)</)?.[1] ?? ''))).toEqual(
      ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'],
    )
    const [first] = rowsOf(html)
    expect(text(cellOf(first, 'ah-why'))).toBe(
      'Day +31.2% at 3:30 · after hours +3.1% by 4:10US$2.30 at 4:10 · prior session US$55.4M traded, 4.2× usual',
    )
    expect(text(cellOf(first, 'ah-chance'))).toBe('Chance22.5%')
    expect(text(cellOf(first, 'ah-result'))).toBe('ResultNot settled yet')
    expect(lineOf(html, 'ah-foot')).toBe(
      'Built at 4:19 PM · 18 dropped for a recent split or a close that did not match · Yahoo answered for 5,412 of 5,588 stocks.',
    )
  })

  it('reads each result from the 4:10 PM price, with that price and the 7:55 change under a spike or no spike', () => {
    const results = [
      row({ symbol: 'A', status: 'settled', spiked: true, endChange: 0.123 }),
      row({ symbol: 'B', chanceRank: 2, status: 'settled', spiked: false, endChange: -0.006 }),
      row({ symbol: 'C', chanceRank: 3, status: 'no_trade', spiked: false }),
      row({ symbol: 'D', chanceRank: 4, status: 'void' }),
      row({ symbol: 'E', chanceRank: 5, status: 'no_price' }),
      row({ symbol: 'F', chanceRank: 6 }),
    ]
    const html = renderToStaticMarkup(<AfterhoursNewest night={night()} rows={results} />)
    expect(rowsOf(html).map((r) => text(cellOf(r, 'ah-result')))).toEqual([
      'ResultSpikedfrom US$2.30 at 4:10 PM · 7:55 +12.3%',
      'ResultNo spikefrom US$2.30 at 4:10 PM · 7:55 −0.6%',
      'ResultNo after-hours trade',
      'ResultVoid: split',
      'ResultNo price',
      'ResultNot settled yet',
    ])
    expect(cellOf(rowsOf(html)[0], 'ah-result')).toContain('num gain')
    expect(cellOf(rowsOf(html)[0], 'ah-result')).toContain('title="The last after-hours price against the 4:10 PM price"')
  })

  it("shows a settled spike's high over the 4:10 PM price, then that price, the 7:55 change and the high over the close", () => {
    const spike = row({ status: 'settled', spiked: true, p0: 1.23, tClose: 1.1, endChange: 0.041, highChange: 0.25 })
    const html = renderToStaticMarkup(<AfterhoursNewest night={night()} rows={[spike]} />)
    const cell = cellOf(rowsOf(html)[0], 'ah-result')
    expect(text(cell)).toBe("ResultSpiked · high +25.0%from US$1.23 at 4:10 PM · 7:55 +4.1% · high +39.8% from Dec 7's close")
    expect(cell).toContain('num gain')
    expect(cell).toContain('data-testid="ah-result-sub"')
  })

  it('adds Price now and Refresh while a shown stock is open and a refresh action is given; never once all are settled', () => {
    const plain = renderToStaticMarkup(<AfterhoursNewest night={night()} rows={[row()]} />)
    expect(plain).not.toContain('Price now')
    expect(plain).not.toContain('ah-now')
    const live = renderToStaticMarkup(<AfterhoursNewest night={night()} rows={[row()]} refresh={refresh} />)
    expect(live).toContain('>Price now</th>')
    expect(live).toContain('data-testid="ah-now"')
    expect(live).toContain('aria-label="Refresh live prices"')
    expect(live).toContain('ch-live')
    const settled = renderToStaticMarkup(
      <AfterhoursNewest
        night={night()}
        rows={[row({ status: 'settled', spiked: false, endChange: 0 }), row({ symbol: 'MOVER', chanceRank: null, moveRank: 1 })]}
        refresh={refresh}
      />,
    )
    expect(settled).not.toContain('Price now')
    expect(settled).not.toContain('Refresh live prices')
  })

  it('marks a partial night, and says when a night scored nothing', () => {
    const partial = renderToStaticMarkup(<AfterhoursNewest night={night({ partial: true })} rows={[row()]} />)
    expect(lineOf(partial, 'ah-partial')).toBe(PARTIAL_LINE)
    expect(renderToStaticMarkup(<AfterhoursNewest night={night()} rows={[row()]} />)).not.toContain(PARTIAL_LINE)
    const none = renderToStaticMarkup(<AfterhoursNewest night={night({ scored: 0, inBand: 0 })} rows={[]} refresh={refresh} />)
    expect(lineOf(none, 'ah-none-scored')).toBe(NONE_SCORED_LINE)
    expect(none).not.toContain('<table')
    expect(lineOf(none, 'ah-scored')).toBe('as of 4:10 PM')
    expect(none).not.toContain('Refresh live prices')
  })

  it("keeps the record of the model's top 10 against the biggest movers at 3:30 over settled nights", () => {
    const settledNight = night({ day: '2026-12-04', cutoff: '2026-12-04T21:10:00Z', settledAt: '2026-12-05T01:35:00Z' })
    const a = { day: '2026-12-04' }
    const history = [
      row({ ...a, symbol: 'A1', chanceRank: 1, moveRank: 2, status: 'settled', spiked: true, endChange: 0.05, highChange: 0.3 }),
      row({ ...a, symbol: 'A2', chanceRank: 2, status: 'settled', spiked: false, endChange: -0.1, highChange: -0.04 }),
      row({ ...a, symbol: 'A3', chanceRank: 3, status: 'no_trade', spiked: false }),
      row({ ...a, symbol: 'A4', chanceRank: 4, status: 'void' }),
      row({ ...a, symbol: 'A6', chanceRank: 12, moveRank: 1, status: 'settled', spiked: true, endChange: 0.3, highChange: 0.5 }),
      row({ symbol: 'OPEN', chanceRank: 1, moveRank: 1 }),
    ]
    const html = renderToStaticMarkup(<AfterhoursCard data={data({ history, allNights: [night(), settledNight] })} />)
    expect(html).toContain('>Record</h3>')
    expect(html).toContain('since the first forecast')
    expect(html).toContain('>Median at 7:55</th>')
    expect(html).toContain('>Median high</th>')
    expect(recordText(html, 'ah-record-model')).toBe('Model top 10Nights1Names3Spiked1 (33.3%)Median at 7:55−2.5%Median high+13.0%')
    expect(recordText(html, 'ah-record-movers')).toBe(
      'Biggest movers at 3:30Nights1Names2Spiked2 (100.0%)Median at 7:55+17.5%Median high+40.0%',
    )
    expect(lineOf(html, 'ah-record-line')).toBe(AH_RECORD_LINE)
    const empty = renderToStaticMarkup(<AfterhoursCard data={data()} />)
    expect(recordText(empty, 'ah-record-model')).toBe('Model top 10Nothing settled yet')
  })

  it('shows the 20-night check: counting, passed, failed', () => {
    const counting = renderToStaticMarkup(<AfterhoursCard data={data({ allNights: [night()] })} />)
    expect(lineOf(counting, 'ah-check')).toBe('Check after 20 nights: 0 of 20 so far')
    // 20 settled nights: one spike each in the model's top 10 and the movers' top 10, and one more for the model
    const days = Array.from({ length: 20 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`)
    const allNights = days.map((day) => night({ day, settledAt: `${day}T23:00:00Z` }))
    const both = days.map((day, i) => row({ day, symbol: `S${i}`, chanceRank: 1, moveRank: 1, status: 'settled', spiked: true, endChange: 0.2 }))
    const extra = row({ day: days[0], symbol: 'X', chanceRank: 2, status: 'settled', spiked: true, endChange: 0.2 })
    const passed = renderToStaticMarkup(<AfterhoursCard data={data({ allNights, history: [...both, extra] })} />)
    expect(lineOf(passed, 'ah-check')).toBe('Passed: model 21 vs movers 20 spikes')
    const failed = renderToStaticMarkup(<AfterhoursCard data={data({ allNights, history: both })} />)
    expect(lineOf(failed, 'ah-check')).toBe('Failed: model 20 vs movers 20 spikes')
  })

  it('folds the 6 nights before the newest, and the notes', () => {
    const nights = Array.from({ length: 8 }, (_, i) => ({
      night: night({ day: `2026-11-${String(30 - i).padStart(2, '0')}` }),
      rows: [row()],
    }))
    const html = renderToStaticMarkup(<AfterhoursCard data={data({ nights })} />)
    expect(html.split('data-testid="ah-earlier"')).toHaveLength(7)
    expect(text(html)).toContain('Earlier forecasts')
    expect(text(html)).toContain('top 10 · from the 4:10 PM price')
    expect(html).toContain('data-testid="ah-notes"')
    expect(AH_NOTES).toHaveLength(10)
    expect(text(html)).toContain('10 notes')
    for (const note of AH_NOTES) expect(text(html)).toContain(note)
  })
})

describe('AfterhoursFold', () => {
  const settledNight = night({ day: '2026-12-04', cutoff: '2026-12-04T21:10:00Z', settledAt: '2026-12-05T01:35:00Z' })
  const a = { day: '2026-12-04' }

  it('folds a settled night to how many of its top 10 and of its movers spiked', () => {
    const rows = [
      row({ ...a, symbol: 'A1', chanceRank: 1, moveRank: 2, status: 'settled', spiked: true, endChange: 0.05 }),
      row({ ...a, symbol: 'A2', chanceRank: 2, status: 'settled', spiked: false, endChange: -0.1 }),
      row({ ...a, symbol: 'A3', chanceRank: 3, status: 'no_trade', spiked: false }),
      row({ ...a, symbol: 'A6', chanceRank: 12, moveRank: 1, status: 'settled', spiked: false, endChange: 0.03 }),
    ]
    const html = renderToStaticMarkup(<AfterhoursFold night={settledNight} rows={rows} />)
    expect(text(summaryOf(html))).toBe('Friday, Dec 4 · after hours, 4:10 to 8 PM1 of 3 spiked · movers 1 of 2')
    // open, the same table without Price now
    expect(symbols(html)).toEqual(['A1', 'A2', 'A3'])
    expect(html).not.toContain('Price now')
  })

  it('says when a night is not settled, had nothing settled, or scored none', () => {
    expect(text(summaryOf(renderToStaticMarkup(<AfterhoursFold night={night()} rows={[row()]} />)))).toContain('Not settled yet')
    expect(text(summaryOf(renderToStaticMarkup(<AfterhoursFold night={settledNight} rows={[row({ ...a, status: 'void' })]} />)))).toContain(
      'Nothing settled',
    )
    expect(text(summaryOf(renderToStaticMarkup(<AfterhoursFold night={{ ...settledNight, scored: 0 }} rows={[]} />)))).toContain('None scored')
  })
})
