import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ForecastCard } from './ForecastCard'
import { ForecastFold, ForecastNewest } from './ForecastList'
import {
  EMPTY_LINE,
  FORECAST_LINE,
  NONE_SCORED_LINE,
  NOTES,
  PARTIAL_LINE,
  RECORD_LINE,
  type ForecastData,
  type ForecastNight,
  type ForecastRow,
} from '@/lib/extended-forecast'
import type { NowResult } from '@/lib/spikes-now'

/** A made-up night: Mon 2026-12-07 for Tuesday's pre-market (cutoff 8:00 PM New York), 812 scored, open. */
const night = (over: Partial<ForecastNight> = {}): ForecastNight => ({
  day: '2026-12-07',
  resultDay: '2026-12-08',
  cutoff: '2026-12-08T01:00:00Z',
  universe: 5588,
  answered: 5412,
  inBand: 830,
  scored: 812,
  partial: false,
  settledAt: null,
  ...over,
})

/** A made-up stock: chance rank 1 at 22.5%, closed at US$2.23, +18.3% after hours on 12 bars, not settled. */
const row = (over: Partial<ForecastRow> = {}): ForecastRow => ({
  day: '2026-12-07',
  symbol: 'ZF1',
  name: 'Zf One Corp',
  chanceRank: 1,
  moveRank: null,
  chance: 0.225,
  tClose: 2.23,
  dayChange: 0.312,
  dollarVolume: 55_400_000,
  dollarMultiple: 4.2,
  ahMove: 0.183,
  ahBars: 12,
  rPrice: null,
  rAt: null,
  endChange: null,
  highChange: null,
  spiked: null,
  status: 'open',
  ...over,
})

const refresh = async (): Promise<NowResult> => ({ ok: true, message: 'Live prices for 0 of 0.', quotes: {}, at: 0, updates: null, next: null })

const data = (over: Partial<ForecastData> = {}): ForecastData => ({ nights: [{ night: night(), rows: [row()] }], history: [], allNights: [], ...over })

/** The text of markup, tags dropped, entities read. */
const text = (html: string): string => html.replace(/<[^>]+>/g, '').replaceAll('&#x27;', "'").replaceAll('&amp;', '&')

/** Each table row's markup, in order. */
const rowsOf = (html: string): string[] => html.split('data-testid="xf-row"').slice(1)

/** A row's cell markup by its test id. */
const cellOf = (rowHtml: string, testId: string): string => rowHtml.match(new RegExp(`data-testid="${testId}"[^>]*>(.*?)</td>`))?.[1] ?? ''

/** The shown symbols in table order. */
const symbols = (html: string): string[] => [...html.matchAll(/class="sym"[^>]*>([^<]+)</g)].map((m) => m[1])

/** A record row's text by its test id. */
const recordText = (html: string, testId: string): string =>
  text(html.match(new RegExp(`<tr[^>]*data-testid="${testId}"[^>]*>(.*?)</tr>`))?.[1] ?? '')

/** A fold's summary markup. */
const summaryOf = (html: string): string => html.split('</summary>')[0]

describe('ForecastCard', () => {
  it('before the first forecast says when it comes, and nothing else', () => {
    const html = renderToStaticMarkup(<ForecastCard data={{ nights: [], history: [], allNights: [] }} refresh={refresh} />)
    expect(html).toContain('>Pre-market forecast</h2>')
    expect(html).toContain(EMPTY_LINE)
    expect(html).not.toContain('<table')
    expect(html).not.toContain('Notes')
  })

  it('titles the night and its morning, with how many it shows of those scored, the line and the card name', () => {
    const html = renderToStaticMarkup(<ForecastCard data={data()} />)
    expect(text(html)).toContain("Monday, Dec 7 · for Tuesday's pre-market")
    expect(text(html)).toContain('1 of 812 scored · as of 8:00 PM')
    expect(html).toContain('Pre-market forecast')
    expect(html).toContain('aria-labelledby="xf-kicker xf-h"')
    expect(text(html)).toContain(FORECAST_LINE)
  })

  it('shows chance ranks 1 to 10 in order, each with why, its chance and its result', () => {
    const rows = [
      ...Array.from({ length: 12 }, (_, i) => row({ symbol: `C${12 - i}`, chanceRank: 12 - i })),
      row({ symbol: 'MOVER', chanceRank: null, moveRank: 1 }),
    ]
    const html = renderToStaticMarkup(<ForecastCard data={data({ nights: [{ night: night(), rows }] })} />)
    expect(symbols(html)).toEqual(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10'])
    const [first] = rowsOf(html)
    expect(text(cellOf(first, 'xf-why'))).toBe('After hours · +18.3% · 12 five-minute bars tradedClose US$2.23 · day +31.2% · US$55.4M traded, 4.2× usual')
    expect(text(cellOf(first, 'xf-chance'))).toBe('Chance22.5%')
    expect(text(cellOf(first, 'xf-result'))).toBe('ResultNot settled yet')
  })

  it('reads each result from the first pre-market trade', () => {
    const results = [
      row({ symbol: 'A', status: 'settled', spiked: true, endChange: 0.041 }),
      row({ symbol: 'B', chanceRank: 2, status: 'settled', spiked: false, endChange: -0.006 }),
      row({ symbol: 'C', chanceRank: 3, status: 'no_trade', spiked: false }),
      row({ symbol: 'D', chanceRank: 4, status: 'void' }),
      row({ symbol: 'E', chanceRank: 5, status: 'no_price' }),
      row({ symbol: 'F', chanceRank: 6 }),
    ]
    const html = renderToStaticMarkup(<ForecastNewest night={night()} rows={results} />)
    expect(rowsOf(html).map((r) => text(cellOf(r, 'xf-result')))).toEqual([
      'ResultSpiked9:25 +4.1%',
      'ResultNo spike9:25 −0.6%',
      'ResultNo pre-market trade',
      'ResultVoid: split',
      'ResultNo price',
      'ResultNot settled yet',
    ])
    expect(cellOf(rowsOf(html)[0], 'xf-result')).toContain('num gain')
  })

  it("shows a settled spike's high over the first trade, then where it runs from, the 9:25 change and the high over the close", () => {
    // a real settled row's numbers (the night of Tue 2026-12-08, a made-up symbol)
    const spike = row({
      day: '2026-12-08',
      symbol: 'ZAU',
      tClose: 0.399,
      rPrice: 0.5421,
      rAt: '2026-12-09T09:05:00Z',
      endChange: 0.00184467810367095,
      highChange: 0.206235011990408,
      spiked: true,
      status: 'settled',
    })
    const html = renderToStaticMarkup(
      <ForecastNewest night={night({ day: '2026-12-08', resultDay: '2026-12-09', cutoff: '2026-12-09T01:00:00Z' })} rows={[spike]} />,
    )
    const cell = cellOf(rowsOf(html)[0], 'xf-result')
    expect(text(cell)).toBe("ResultSpiked · high +20.6%from US$0.5421 at 4:05 AM · 9:25 +0.2% · high +63.9% from Dec 8's close")
    expect(cell).toContain('num gain')
    expect(cell).toContain('data-testid="xf-result-sub"')
    expect(cell).toContain('title="The last pre-market price against the first pre-market trade"')
  })

  it('adds Price now and Refresh while a shown stock is open and a refresh action is given; never once all are settled', () => {
    const plain = renderToStaticMarkup(<ForecastNewest night={night()} rows={[row()]} />)
    expect(plain).not.toContain('Price now')
    const live = renderToStaticMarkup(<ForecastNewest night={night()} rows={[row()]} refresh={refresh} />)
    expect(live).toContain('>Price now</th>')
    expect(live).toContain('aria-label="Refresh live prices"')
    expect(live).toContain('ch-live')
    const settled = renderToStaticMarkup(
      <ForecastNewest night={night()} rows={[row({ status: 'settled', spiked: false, endChange: 0 }), row({ symbol: 'MOVER', chanceRank: null, moveRank: 1 })]} refresh={refresh} />,
    )
    expect(settled).not.toContain('Price now')
    expect(settled).not.toContain('Refresh live prices')
  })

  it('marks a partial night, says how many were dropped, and says when a night scored nothing', () => {
    const partial = renderToStaticMarkup(<ForecastNewest night={night({ partial: true })} rows={[row()]} />)
    expect(partial).toContain(PARTIAL_LINE)
    expect(text(partial)).toContain('18 dropped for a recent split or a close that did not match · Yahoo answered for 5,412 of 5,588 stocks.')
    expect(renderToStaticMarkup(<ForecastNewest night={night()} rows={[row()]} />)).not.toContain(PARTIAL_LINE)
    const none = renderToStaticMarkup(<ForecastNewest night={night({ scored: 0, inBand: 0 })} rows={[]} refresh={refresh} />)
    expect(none).toContain(NONE_SCORED_LINE)
    expect(none).not.toContain('<table')
    expect(text(none)).toContain('as of 8:00 PM')
    expect(none).not.toContain('Refresh live prices')
  })

  it("keeps the record of the model's top 10 against the biggest after-hours movers over settled nights", () => {
    const settledNight = night({ day: '2026-12-04', resultDay: '2026-12-07', settledAt: '2026-12-08T00:35:00Z' })
    const a = { day: '2026-12-04' }
    const history = [
      row({ ...a, symbol: 'A1', chanceRank: 1, moveRank: 2, status: 'settled', spiked: true, endChange: 0.05, highChange: 0.3 }),
      row({ ...a, symbol: 'A2', chanceRank: 2, status: 'settled', spiked: false, endChange: -0.1, highChange: 0.02 }),
      row({ ...a, symbol: 'A3', chanceRank: 3, status: 'no_trade', spiked: false }),
      row({ ...a, symbol: 'A4', chanceRank: 4, status: 'void' }),
      row({ ...a, symbol: 'A6', chanceRank: 12, moveRank: 1, status: 'settled', spiked: true, endChange: 0.3, highChange: 0.6 }),
      row({ symbol: 'OPEN', chanceRank: 1, moveRank: 1 }),
    ]
    const html = renderToStaticMarkup(<ForecastCard data={data({ history, allNights: [night(), settledNight] })} />)
    expect(html).toContain('>Median high</th>')
    expect(recordText(html, 'xf-record-model')).toBe('Model top 10Nights1Names3Spiked1 (33.3%)Median at 9:25−2.5%Median high+16.0%')
    expect(recordText(html, 'xf-record-movers')).toBe(
      'Biggest after-hours moversNights1Names2Spiked2 (100.0%)Median at 9:25+17.5%Median high+45.0%',
    )
    // settled names with no high stored: a dash, as the median at 9:25 shows none
    const noHigh = renderToStaticMarkup(
      <ForecastCard data={data({ history: history.map((r) => ({ ...r, highChange: null })), allNights: [night(), settledNight] })} />,
    )
    expect(recordText(noHigh, 'xf-record-model')).toBe('Model top 10Nights1Names3Spiked1 (33.3%)Median at 9:25−2.5%Median high—')
    expect(text(html)).toContain(RECORD_LINE)
    const empty = renderToStaticMarkup(<ForecastCard data={data()} />)
    expect(recordText(empty, 'xf-record-model')).toBe('Model top 10Nothing settled yet')
    const noNames = renderToStaticMarkup(<ForecastCard data={data({ allNights: [settledNight] })} />)
    expect(recordText(noNames, 'xf-record-movers')).toBe('Biggest after-hours moversNo names on 1 night')
  })

  it('folds the 6 nights before the newest, and the notes', () => {
    const nights = Array.from({ length: 8 }, (_, i) => ({
      night: night({ day: `2026-11-${String(30 - i).padStart(2, '0')}`, resultDay: '2026-12-01' }),
      rows: [row()],
    }))
    const html = renderToStaticMarkup(<ForecastCard data={data({ nights })} />)
    expect(html.split('data-testid="xf-earlier"')).toHaveLength(7)
    expect(text(html)).toContain('Earlier forecasts')
    expect(text(html)).toContain(`${NOTES.length} notes`)
    for (const note of NOTES) expect(text(html)).toContain(note)
  })
})

describe('ForecastFold', () => {
  const settledNight = night({ day: '2026-12-04', resultDay: '2026-12-07', settledAt: '2026-12-08T00:35:00Z' })
  const a = { day: '2026-12-04' }

  it('folds a settled night to how many of its top 10 and of its movers spiked', () => {
    const rows = [
      row({ ...a, symbol: 'A1', chanceRank: 1, moveRank: 2, status: 'settled', spiked: true, endChange: 0.05 }),
      row({ ...a, symbol: 'A2', chanceRank: 2, status: 'settled', spiked: false, endChange: -0.1 }),
      row({ ...a, symbol: 'A3', chanceRank: 3, status: 'no_trade', spiked: false }),
      row({ ...a, symbol: 'A6', chanceRank: 12, moveRank: 1, status: 'settled', spiked: false, endChange: 0.03 }),
    ]
    const html = renderToStaticMarkup(<ForecastFold night={settledNight} rows={rows} />)
    expect(text(summaryOf(html))).toBe("Friday, Dec 4 · for Monday's pre-market1 of 3 spiked · movers 1 of 2")
    // open, the same table without Price now
    expect(symbols(html)).toEqual(['A1', 'A2', 'A3'])
    expect(html).not.toContain('Price now')
  })

  it('folds a night once its top 10 and movers are settled, before the night itself is marked settled', () => {
    const rows = [
      row({ ...a, symbol: 'A1', chanceRank: 1, moveRank: 2, status: 'settled', spiked: true, endChange: 0.05 }),
      row({ ...a, symbol: 'A6', chanceRank: 12, moveRank: 1, status: 'settled', spiked: false, endChange: 0.03 }),
    ]
    const html = renderToStaticMarkup(<ForecastFold night={{ ...settledNight, settledAt: null }} rows={rows} />)
    expect(text(summaryOf(html))).toBe("Friday, Dec 4 · for Monday's pre-market1 of 1 spiked · movers 1 of 2")
  })

  it('says when a night is not settled, had nothing settled, or scored none', () => {
    expect(text(summaryOf(renderToStaticMarkup(<ForecastFold night={night()} rows={[row()]} />)))).toContain('Not settled yet')
    expect(text(summaryOf(renderToStaticMarkup(<ForecastFold night={settledNight} rows={[row({ ...a, status: 'void' })]} />)))).toContain(
      'Nothing settled',
    )
    expect(text(summaryOf(renderToStaticMarkup(<ForecastFold night={{ ...settledNight, scored: 0 }} rows={[]} />)))).toContain('None scored')
  })
})
