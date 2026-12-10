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
  modelVersion: 'm410-2026-12-10',
  ...over,
})

/** A made-up stock: chance rank 1 at 22.5% (likely high +4.9%), +31.2% at 3:30, +3.1% after hours by 4:10 at US$2.30
 * (US$55.4M the session before, 4.2x usual), not settled. */
const row = (over: Partial<AhRow> = {}): AhRow => ({
  day: '2026-12-07',
  symbol: 'ZH1',
  name: 'Zh One Corp',
  chanceRank: 1,
  moveRank: null,
  chance: 0.225,
  likelyHigh: 0.049,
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
const text = (html: string): string =>
  html.replace(/<[^>]+>/g, '').replaceAll('&#x27;', "'").replaceAll('&quot;', '"').replaceAll('&amp;', '&')

/** Each table row's markup, in order. */
const rowsOf = (html: string): string[] => html.split('data-testid="ah-row"').slice(1)

/** A row's cell markup by its test id. */
const cellOf = (rowHtml: string, testId: string): string => rowHtml.match(new RegExp(`data-testid="${testId}"[^>]*>(.*?)</td>`))?.[1] ?? ''

/** The shown symbols in table order. */
const symbols = (html: string): string[] => [...html.matchAll(/class="sym"[^>]*>([^<]+)</g)].map((m) => m[1])

/** The first table's column heads, in order. */
const heads = (html: string): string[] => [...html.split('</thead>')[0].matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1])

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

  it('shows chance ranks 1 to 10 in order, each with both why lines, its chance, its 4:10 PM price and its result', () => {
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
    expect(heads(html)).toEqual(['#', 'Stock', 'Why', 'Chance', 'Likely high', '4:10 PM price', 'From the 4 PM close'])
    // the likely high over the close: 2.30 x 1.049 over 2.23
    expect(text(cellOf(first, 'ah-high'))).toBe('Likely high+8.2%')
    // the 4:10 PM price is known from the build, so an open row shows it
    expect(text(cellOf(first, 'ah-p0'))).toBe('4:10 PM priceUS$2.304:10 PM · +3.1% from close')
    expect(text(cellOf(first, 'ah-result'))).toBe('From the 4 PM closeNot settled yet')
    expect(lineOf(html, 'ah-foot')).toBe(
      'Built at 4:19 PM · 18 dropped for a recent split or a close that did not match · Yahoo answered for 5,412 of 5,588 stocks.',
    )
  })

  it("reads each result from T's 4:00 PM close, with no spike word", () => {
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
      // 2.30 x 1.123 and 2.30 x 0.994 over the 2.23 close
      'From the 4 PM close7:55 +15.8%',
      'From the 4 PM close7:55 +2.5%',
      'From the 4 PM closeNo after-hours trade',
      'From the 4 PM closeVoid: split',
      'From the 4 PM closeNo price',
      'From the 4 PM closeNot settled yet',
    ])
    // the 4:10 PM price on every row, whatever its result
    expect(rowsOf(html).map((r) => text(cellOf(r, 'ah-p0')))).toEqual(Array(6).fill('4:10 PM priceUS$2.304:10 PM · +3.1% from close'))
    expect(cellOf(rowsOf(html)[0], 'ah-result')).toContain('num gain')
    expect(cellOf(rowsOf(html)[0], 'ah-result')).toContain('title="The last after-hours price against the 4:00 PM close"')
    // a settled row with nothing to show (no 7:55 price stored): a dash, never a word
    const bare = renderToStaticMarkup(<AfterhoursNewest night={night()} rows={[row({ status: 'settled', spiked: true })]} />)
    expect(text(cellOf(rowsOf(bare)[0], 'ah-result'))).toBe('From the 4 PM close—')
  })

  it('shows a settled stock: the 4:10 PM price and its change from the close, then the high and 7:55 from the close', () => {
    const spike = row({ status: 'settled', spiked: true, p0: 1.23, tClose: 1.1, endChange: 0.041, highChange: 0.25 })
    // P0 is T's 4:00 PM close when nothing traded by 4:10
    const atClose = row({
      symbol: 'ZH2',
      chanceRank: 2,
      status: 'settled',
      spiked: false,
      p0: 2.23,
      p0At: '2026-12-07T21:00:00Z',
      ahMove: null,
      endChange: -0.02,
      highChange: 0.008,
    })
    const html = renderToStaticMarkup(<AfterhoursNewest night={night()} rows={[spike, atClose]} />)
    expect(heads(html)).toEqual(['#', 'Stock', 'Why', 'Chance', 'Likely high', '4:10 PM price', 'From the 4 PM close'])
    const [a, b] = rowsOf(html)
    expect(text(cellOf(a, 'ah-p0'))).toBe('4:10 PM priceUS$1.234:10 PM · +11.8% from close')
    // the line under the price breaks only between its time and its change
    expect(cellOf(a, 'ah-p0')).toContain('<div class="sub num xf-start-sub"><span>4:10 PM ·</span> <span>+11.8% from close</span></div>')
    // stored over P0, shown over the 1.10 close: 1.23 x 1.25 and 1.23 x 1.041
    expect(text(cellOf(a, 'ah-result'))).toBe('From the 4 PM closehigh +39.8%7:55 +16.4%')
    const cell = cellOf(a, 'ah-result')
    expect(cell).toContain('<div class="num" data-testid="ah-result-high">high +39.8%</div>')
    expect(text(cellOf(b, 'ah-p0'))).toBe('4:10 PM priceUS$2.234:00 PM · 0.0% from close')
    expect(text(cellOf(b, 'ah-result'))).toBe('From the 4 PM closehigh +0.8%7:55 −2.0%')
    expect(cellOf(b, 'ah-result')).toContain('<div class="sub num loss"')
    // no spike word, no tooltip on the high, nothing of the old one-line detail
    for (const r of [a, b]) {
      expect(text(cellOf(r, 'ah-result'))).not.toMatch(/Spiked|No spike/)
      expect(cellOf(r, 'ah-result')).not.toContain('&#x27;s close')
    }
    expect(html).not.toContain('ah-result-sub')
    expect(text(html)).not.toContain('from US$')
  })

  it('shows each likely high from the 4:00 PM close, and once settled whether the high reached it', () => {
    const highs = [
      row({ symbol: 'A', status: 'settled', spiked: true, highChange: 0.25 }),
      row({ symbol: 'B', chanceRank: 2, status: 'settled', spiked: false, highChange: 0.02 }),
      // built before the likely high was stored
      row({ symbol: 'C', chanceRank: 3, status: 'settled', spiked: true, likelyHigh: null, highChange: 0.25 }),
      row({ symbol: 'D', chanceRank: 4, status: 'no_trade', spiked: false }),
      row({ symbol: 'E', chanceRank: 5, status: 'settled', spiked: false, likelyHigh: -0.012, highChange: -0.012 }),
      row({ symbol: 'F', chanceRank: 6 }),
    ]
    const html = renderToStaticMarkup(<AfterhoursNewest night={night()} rows={highs} />)
    expect(rowsOf(html).map((r) => text(cellOf(r, 'ah-high')))).toEqual([
      // 2.30 x 1.049 and 2.30 x 0.988 over the 2.23 close; reached is judged on the stored values, over P0
      'Likely high+8.2%Reached it',
      'Likely high+8.2%Below it',
      'Likely high—',
      'Likely high+8.2%',
      'Likely high+1.9%Reached it',
      'Likely high+8.2%',
    ])
    // the card's dash for a missing value
    expect(cellOf(rowsOf(html)[2], 'ah-high')).toContain('<span class="num sub">—</span>')
  })

  it('adds Price now and Refresh while a shown stock is open and a refresh action is given; never once all are settled', () => {
    const plain = renderToStaticMarkup(<AfterhoursNewest night={night()} rows={[row()]} />)
    expect(plain).not.toContain('Price now')
    expect(plain).not.toContain('ah-now')
    const live = renderToStaticMarkup(<AfterhoursNewest night={night()} rows={[row()]} refresh={refresh} />)
    expect(live).toContain('>Price now</th>')
    expect(heads(live)).toEqual(['#', 'Stock', 'Why', 'Chance', 'Likely high', '4:10 PM price', 'Price now', 'From the 4 PM close'])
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

  it("keeps the record of the model's top 10 against the biggest movers at 3:30 over settled nights, from the close", () => {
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
    expect(html).toContain('>Reached likely high</th>')
    // the medians over the 2.23 close (P0 2.30): the model's A1 and A2 at 7:55 +8.3% and −7.2%, highs +34.1% and −1.0%;
    // the movers' A1 and A6 +8.3% and +34.1%, highs +34.1% and +54.7%. Reached likely high: A1 (+30.0% over P0) of A1
    // and A2 (−4.0%); the movers' A1 and A6 both
    expect(recordText(html, 'ah-record-model')).toBe(
      'Model top 10Nights1Names3Spiked1 (33.3%)Median at 7:55+0.6%Median high+16.5%Reached likely high1 of 2',
    )
    expect(recordText(html, 'ah-record-movers')).toBe(
      'Biggest movers at 3:30Nights1Names2Spiked2 (100.0%)Median at 7:55+21.2%Median high+44.4%Reached likely high2 of 2',
    )
    expect(lineOf(html, 'ah-record-line')).toBe(AH_RECORD_LINE)
    // nights built before the likely high was stored: nothing to count
    const before = history.map((r) => ({ ...r, likelyHigh: null }))
    const unknown = renderToStaticMarkup(<AfterhoursCard data={data({ history: before, allNights: [night(), settledNight] })} />)
    expect(recordText(unknown, 'ah-record-model')).toMatch(/Reached likely high—$/)
    const empty = renderToStaticMarkup(<AfterhoursCard data={data()} />)
    expect(recordText(empty, 'ah-record-model')).toBe('Model top 10Nothing settled yet')
  })

  it('counts the record and the check over the live model only, and says so', () => {
    const settled = (day: string, modelVersion?: string) =>
      night({ day, cutoff: `${day}T21:10:00Z`, settledAt: `${day}T23:35:00Z`, ...(modelVersion ? { modelVersion } : {}) })
    const spike = (day: string, symbol: string) =>
      row({ day, symbol, chanceRank: 1, moveRank: 1, status: 'settled', spiked: true, endChange: 0.05, highChange: 0.3 })
    const allNights = [night(), settled('2026-12-04'), settled('2026-12-03', 'm410-2026-12-09'), settled('2026-12-02', 'm410-2026-12-09')]
    const history = [spike('2026-12-04', 'N1'), spike('2026-12-03', 'O1'), spike('2026-12-02', 'O2')]
    const html = renderToStaticMarkup(<AfterhoursCard data={data({ history, allNights })} />)
    expect(recordText(html, 'ah-record-model')).toMatch(/^Model top 10Nights1Names1Spiked1 \(100\.0%\)/)
    expect(recordText(html, 'ah-record-movers')).toMatch(/^Biggest movers at 3:30Nights1Names1Spiked1 /)
    expect(html).toContain('since Dec 4')
    expect(html).not.toContain('since the first forecast')
    expect(lineOf(html, 'ah-check')).toBe('Check after 20 nights: 1 of 20 so far')
    expect(lineOf(html, 'ah-counted')).toBe("Counted from Dec 4, when the list's rules last changed: 2 earlier nights are left out.")
    // one model only: as before
    const one = renderToStaticMarkup(<AfterhoursCard data={data({ history: history.slice(0, 1), allNights: allNights.slice(0, 2) })} />)
    expect(one).toContain('since the first forecast')
    expect(one).not.toContain('data-testid="ah-counted"')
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
    expect(text(html)).toContain('top 10 · from the 4 PM close')
    expect(html).toContain('data-testid="ah-notes"')
    expect(AH_NOTES).toHaveLength(11)
    expect(text(html)).toContain('11 notes')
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
