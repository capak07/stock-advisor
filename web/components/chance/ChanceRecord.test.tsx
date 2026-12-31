import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChanceList } from './ChanceList'
import { ChanceRecord } from './ChanceRecord'
import {
  HEAVY_VOLUME_LINE,
  SHORT_SURGE_LINE,
  STUDY_LINE,
  WIDE_RANGE_LINE,
  type ChanceComparison,
  type ChanceModel,
  type ChancePick,
  type ChanceTally,
  type ChanceTest,
  type ShortSurgeTally,
  type ThreeOrders,
} from '@/lib/chance'

const test = (over: Partial<ChanceTest> = {}): ChanceTest => ({
  picks: 1200,
  reached: 0.62,
  avgGrossPct: 0.8,
  avgNetPct: -0.4,
  missAvgPct: -6.1,
  avgMidPct: 8.4,
  reachedMid: 0.5,
  ...over,
})

const model: ChanceModel = {
  trainedAt: '2026-11-29T06:00:00Z',
  dataTo: '2026-11-27',
  from: '2021-01-04',
  top: { '1': test(), '3': test(), '5': test(), '10': test() },
}

const tally = (over: Partial<ChanceTally> = {}): ChanceTally => ({
  top: 3,
  settled: 3,
  hits: 2,
  reachedMid: 1,
  dollars: 0,
  dollarsNet: -5.5,
  ...over,
})

const pick = (over: Partial<ChancePick> = {}): ChancePick => ({
  id: 1,
  day: '2026-12-01',
  rank: 1,
  symbol: 'AKAN',
  name: 'Akanda Corp.',
  chance: 0.71,
  highMidPct: 9.2,
  prevClose: 1.36,
  prevChange: 0.153,
  spreadPct: 2.1,
  open: 2,
  high: 2.3,
  close: 2.05,
  status: 'hit',
  resultPct: 5,
  modelRank: null,
  premarketStatus: null,
  premarketPrice: null,
  premarketMove: null,
  premarketAt: null,
  shortRatio: null,
  shortDev: null,
  pmDollars: null,
  volRatio: null,
  pmRange: null,
  secNews: null,
  orderRank: null,
  orderPrice: null,
  orderMove: null,
  orderScore: null,
  orderHighMidPct: null,
  orderHighTenthPct: null,
  orderAt: null,
  orderReplayed: false,
  ...over,
})

const compare = (top: 3 | 5, mornings: number, listed: Partial<ChanceTally>, model: Partial<ChanceTally>): ChanceComparison => ({
  mornings,
  listed: tally({ top, ...listed }),
  model: tally({ top, ...model }),
})

/** A table row's cells as read (the phone labels left out), by the row's testid. */
const cellsOf = (html: string, testId: string): string[] => {
  const from = html.indexOf(`data-testid="${testId}"`)
  expect(from).toBeGreaterThan(-1)
  return html
    .slice(from, html.indexOf('</tr>', from))
    .split('<td')
    .slice(1)
    .map((cell) =>
      cell
        .replace(/^[^>]*>/, '')
        .replace(/<span class="ch-k"[^>]*>.*?<\/span>/g, '')
        .replace(/<[^>]+>/g, '')
        .replaceAll('&#x27;', "'")
        .trim(),
    )
}

/** A table's column heads, in order. */
const headsOf = (html: string, id: string): string[] => {
  const from = html.indexOf(`id="${id}"`)
  const head = html.slice(from, html.indexOf('</thead>', from))
  return [...head.matchAll(/<th(?:\s[^>]*)?>(.*?)<\/th>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''))
}

describe('ChanceRecord', () => {
  it('reads each group as a row of a table, and the test line', () => {
    const html = renderToStaticMarkup(
      <ChanceRecord comparisons={[]} changed={null} records={[{ top: 3, settled: 3, hits: 2, reachedMid: 1, dollars: 0, dollarsNet: -5.5 }]} model={model} />,
    )
    expect(headsOf(html, 'chance-record-table')).toEqual(['Group', 'Reached +5%', 'Reached likely high', 'Before costs', 'After the spread'])
    expect(cellsOf(html, 'chance-record-3')).toEqual(['Top 3', '2 of 3', '1 of 3', 'US$0.00', '−US$5.50'])
    // explicit roles keep it a table once the phone layout turns its rows into grids; each row's label heads it
    expect(html).toContain('<table role="table" class="ch-rec" id="chance-record-table"')
    expect(html).toContain('<tr role="row" data-testid="chance-record-3"><td role="rowheader">Top 3</td><td role="cell">')
    expect(html).toContain('US$100 each')
    expect(html).toContain("The model&#x27;s order, in testing since 2021 on stocks still listed today: the top 3")
    expect(html).toContain('Model trained Nov 29, 2026, on data to Nov 27, 2026.')
  })

  it('shows the $100 totals before and after costs for every group', () => {
    const html = renderToStaticMarkup(
      <ChanceRecord
        comparisons={[]}
        changed={null}
        records={[tally(), tally({ top: 5, settled: 5, hits: 3, reachedMid: 2, dollars: 7.25, dollarsNet: 1.5 }), tally({ top: 10, settled: 0, hits: 0, reachedMid: 0, dollars: 0, dollarsNet: 0 })]}
        model={model}
      />,
    )
    expect(cellsOf(html, 'chance-record-5')).toEqual(['Top 5', '3 of 5', '2 of 5', '+US$7.25', '+US$1.50'])
    expect(cellsOf(html, 'chance-record-10')).toEqual(['Top 10', 'No settled picks yet'])
  })

  it('names the top-1 group "Top stock"', () => {
    const html = renderToStaticMarkup(
      <ChanceRecord comparisons={[]} changed={null} records={[tally({ top: 1, settled: 2, hits: 1, reachedMid: 1, dollars: 3.5, dollarsNet: 1.25 }), tally()]} model={null} />,
    )
    expect(cellsOf(html, 'chance-record-1')).toEqual(['Top stock', '1 of 2', '1 of 2', '+US$3.50', '+US$1.25'])
    expect(html.indexOf('chance-record-1')).toBeLessThan(html.indexOf('chance-record-3')) // first, above the top 3
  })

  it('leaves the test line out without a model or without test numbers', () => {
    expect(renderToStaticMarkup(<ChanceRecord comparisons={[]} changed={null} records={[tally()]} model={null} />)).not.toContain('in testing')
    expect(renderToStaticMarkup(<ChanceRecord comparisons={[]} changed={null} records={[tally()]} model={null} />)).not.toContain('Model trained')
    const blank: ChanceModel = { ...model, top: { ...model.top, '3': test({ reached: null, avgNetPct: null }) } }
    expect(renderToStaticMarkup(<ChanceRecord comparisons={[]} changed={null} records={[tally()]} model={blank} />)).not.toContain('in testing')
  })

  it('never says buy, will rise or recommend', () => {
    const html = (
      renderToStaticMarkup(
        <ChanceRecord
          comparisons={[compare(3, 2, {}, {}), compare(5, 2, {}, {})]}
          changed="The order changed on Dec 1, 2026."
          records={[tally(), tally({ top: 5 }), tally({ top: 10, settled: 0 })]}
          model={model}
        />,
      ) +
      renderToStaticMarkup(
        <ChanceList
          day="2026-12-01"
          picks={[
            pick(),
            pick({ id: 2, rank: 2, symbol: 'SNDL', status: 'miss', resultPct: -8.4, high: 2.1 }),
            pick({ id: 3, rank: 3, symbol: 'MULN', status: 'open', open: null, high: null, close: null, resultPct: null }),
            pick({ id: 4, rank: 4, symbol: 'GNS', status: 'no_price', open: null, high: null, close: null, resultPct: null }),
            pick({ id: 5, rank: 5, symbol: 'ZQX', modelRank: 4, premarketStatus: 'priced', premarketMove: 0.05, premarketAt: '2026-12-01T13:25:00Z' }),
          ]}
        />,
      )
    ).toLowerCase()
    for (const word of ['buy', 'will rise', 'recommend']) expect(html).not.toContain(word)
  })

  it('gives the study line, with or without a model', () => {
    const study = STUDY_LINE.replaceAll("'", '&#x27;')
    expect(renderToStaticMarkup(<ChanceRecord comparisons={[]} changed={null} records={[tally()]} model={model} />)).toContain(study)
    expect(renderToStaticMarkup(<ChanceRecord comparisons={[]} changed={null} records={[tally()]} model={null} />)).toContain(study)
  })

  it('says when the order changed', () => {
    const changed = "The order changed on Dec 1, 2026: earlier mornings, and mornings whose pre-market prices did not load, are in the model's order."
    const html = renderToStaticMarkup(<ChanceRecord comparisons={[]} changed={changed} records={[tally()]} model={model} />)
    expect(html).toContain(changed.replaceAll("'", '&#x27;'))
  })

  it("folds the pre-market order's top 3 and 5 against the model's on the same mornings, closed", () => {
    const comparisons = [
      compare(3, 2, { settled: 6, hits: 4, dollars: 3, dollarsNet: -1.5 }, { settled: 6, hits: 2, dollars: -9, dollarsNet: -14 }),
      compare(5, 2, { settled: 10, hits: 6 }, { settled: 10, hits: 5 }),
    ]
    const html = renderToStaticMarkup(<ChanceRecord comparisons={comparisons} changed={null} records={[tally()]} model={model} />)
    expect(html).toContain('<details class="ch-fold ch-compare">') // closed: no open attribute
    const summary = html.slice(html.indexOf('<summary'), html.indexOf('</summary>'))
    expect(summary).toContain('The pre-market order against the model&#x27;s own')
    expect(summary).toContain('the same 2 mornings ranked by the pre-market move')
    expect(headsOf(html, 'chance-compare-table')).toEqual(['Order', 'Reached +5%', 'Reached likely high', 'Before costs', 'After the spread'])
    expect(cellsOf(html, 'chance-compare-listed-3')).toEqual(['Pre-market top 3', '4 of 6', '1 of 6', '+US$3.00', '−US$1.50'])
    expect(cellsOf(html, 'chance-compare-model-3')).toEqual(["Model's top 3", '2 of 6', '1 of 6', '−US$9.00', '−US$14.00'])
    expect(cellsOf(html, 'chance-compare-listed-5')[0]).toBe('Pre-market top 5')
    expect(cellsOf(html, 'chance-compare-listed-5')[1]).toBe('6 of 10')
    expect(cellsOf(html, 'chance-compare-model-5')[1]).toBe('5 of 10')
  })

  it("on Model top 10, compares the model's order against the pre-market order, the model's rows first", () => {
    const comparisons = [compare(3, 2, { settled: 6, hits: 4, dollars: 3, dollarsNet: -1.5 }, { settled: 6, hits: 2, dollars: -9, dollarsNet: -14 })]
    const html = renderToStaticMarkup(<ChanceRecord comparisons={comparisons} changed={null} records={[tally()]} model={model} order="model" />)
    const summary = html.slice(html.indexOf('<summary'), html.indexOf('</summary>'))
    expect(summary).toContain('Against the pre-market order')
    expect(summary).not.toContain('own order')
    expect(cellsOf(html, 'chance-compare-model-3')).toEqual(["Model's top 3", '2 of 6', '1 of 6', '−US$9.00', '−US$14.00'])
    expect(cellsOf(html, 'chance-compare-listed-3')).toEqual(['Pre-market top 3', '4 of 6', '1 of 6', '+US$3.00', '−US$1.50'])
    expect(html.indexOf('chance-compare-model-3')).toBeLessThan(html.indexOf('chance-compare-listed-3'))
  })

  it('says one morning in the singular, and when no morning ranked by the pre-market move has settled', () => {
    const one = [compare(3, 1, {}, {})]
    expect(renderToStaticMarkup(<ChanceRecord comparisons={one} changed={null} records={[tally()]} model={model} />)).toContain(
      'the same 1 morning ranked by the pre-market move',
    )
    const none = [compare(3, 0, { settled: 0, hits: 0 }, { settled: 0, hits: 0 })]
    const html = renderToStaticMarkup(<ChanceRecord comparisons={none} changed={null} records={[tally()]} model={model} />)
    expect(html).toContain('No settled morning ranked by the pre-market move yet.')
    expect(html).not.toContain('<details')
    expect(html).not.toContain('Pre-market top')
  })
})

describe('the three orders (2026-12-29)', () => {
  const three = (mornings: number, replayed = 0): ThreeOrders => ({
    mornings,
    replayed,
    groups: [
      { top: 1, ordered: { settled: 2, reached5: 2, reached20: 1 }, premarket: { settled: 2, reached5: 1, reached20: 0 }, model: { settled: 1, reached5: 1, reached20: 1 } },
      { top: 3, ordered: { settled: 6, reached5: 5, reached20: 2 }, premarket: { settled: 6, reached5: 4, reached20: 1 }, model: { settled: 5, reached5: 3, reached20: 2 } },
    ],
  })
  const render = (orders?: ThreeOrders | null) =>
    renderToStaticMarkup(<ChanceRecord comparisons={[]} changed={null} records={[tally()]} model={null} threeOrders={orders} />)

  it('folds the 9:25 order beside the two others on the same mornings: +5% and +20%, the top stock then the top 3', () => {
    const html = render(three(2))
    expect(html).toContain('<details class="ch-fold ch-compare">') // closed
    expect(html.replace(/<[^>]+>/g, '')).toContain('The 9:25 order against the two others · the same 2 mornings')
    expect(headsOf(html, 'chance-orders-table')).toEqual(['Order', 'Reached +5%', 'Reached +20%'])
    expect(cellsOf(html, 'chance-orders-ordered-1')).toEqual(['9:25 top stock', '2 of 2', '1 of 2'])
    expect(cellsOf(html, 'chance-orders-premarket-1')).toEqual(['Pre-market top stock', '1 of 2', '0 of 2'])
    expect(cellsOf(html, 'chance-orders-model-1')).toEqual(["Model's top stock", '1 of 1', '1 of 1'])
    expect(cellsOf(html, 'chance-orders-ordered-3')).toEqual(['9:25 top 3', '5 of 6', '2 of 6'])
    expect(cellsOf(html, 'chance-orders-premarket-3')).toEqual(['Pre-market top 3', '4 of 6', '1 of 6'])
    expect(cellsOf(html, 'chance-orders-model-3')).toEqual(["Model's top 3", '3 of 5', '2 of 5'])
  })
  it('says how many of the mornings were ranked afterwards', () => {
    const summary = (orders: ThreeOrders) => render(orders).replace(/<[^>]+>/g, '')
    expect(summary(three(19, 19))).toContain('the same 19 mornings, all ranked afterwards')
    expect(summary(three(25, 19))).toContain('the same 25 mornings, 19 of them ranked afterwards')
    expect(summary(three(2))).not.toContain('afterwards')
  })
  it('says one morning in the singular, and nothing before the first or on the Model top 10 page', () => {
    expect(render(three(1)).replace(/<[^>]+>/g, '')).toContain('the same 1 morning')
    for (const none of [render(null), render()]) expect(none).not.toContain('chance-orders')
  })
})

describe('the Best record (owner 2026-12-15)', () => {
  const render = (best?: { settled: number; reached10: number; reached15: number; reached20: number }) =>
    renderToStaticMarkup(<ChanceRecord comparisons={[]} changed={null} records={[tally()]} model={null} best={best} />)

  it('says how many settled Best picks got +10%, +15% and +20% above the open, and what Best is', () => {
    const html = render({ settled: 4, reached10: 3, reached15: 2, reached20: 1 })
    const line = html.match(/data-testid="chance-best-record"[^>]*>(.*?)<\/p>/)?.[1].replace(/<[^>]+>/g, '')
    expect(line).toBe('Best: 4 settled · high +10% on 3 · +15% on 2 · +20% on 1')
    expect(html).toContain('data-testid="chance-best-line"')
  })
  it('says no Best pick has settled yet', () => {
    expect(render({ settled: 0, reached10: 0, reached15: 0, reached20: 0 })).toMatch(/data-testid="chance-best-record"[^>]*>Best: none settled yet</)
  })
  it('leaves Best out without `best` (the Model top 10 page)', () => {
    expect(render()).not.toContain('chance-best')
  })
})

describe('the Strong record (owner 2026-12-15)', () => {
  const render = (strong?: { settled: number; reached10: number; reached15: number; reached20: number }) =>
    renderToStaticMarkup(<ChanceRecord comparisons={[]} changed={null} records={[tally()]} model={null} strong={strong} />)

  it('says how many settled Strong stocks got +10%, +15% and +20% above the open, and what Strong is', () => {
    const html = render({ settled: 9, reached10: 6, reached15: 5, reached20: 4 })
    const line = html.match(/data-testid="chance-strong-record"[^>]*>(.*?)<\/p>/)?.[1].replace(/<[^>]+>/g, '')
    expect(line).toBe('Strong: 9 settled · high +10% on 6 · +15% on 5 · +20% on 4')
    expect(html).toContain('data-testid="chance-strong-line"')
  })
  it('says no Strong stock has settled yet', () => {
    expect(render({ settled: 0, reached10: 0, reached15: 0, reached20: 0 })).toMatch(/data-testid="chance-strong-record"[^>]*>Strong: none settled yet</)
  })
  it('leaves Strong out without `strong` (the Model top 10 page)', () => {
    expect(render()).not.toContain('chance-strong')
  })
})

describe('the Short surge record (2026-12-19)', () => {
  const STRONG = { settled: 9, reached10: 6, reached15: 5, reached20: 4 }
  const render = (shortSurge?: ShortSurgeTally) =>
    renderToStaticMarkup(<ChanceRecord comparisons={[]} changed={null} records={[tally()]} model={null} strong={STRONG} shortSurge={shortSurge} />)

  it('says how many settled Short surge stocks got +5% and +10% above the open, under the Strong line, and what Short surge is', () => {
    const html = render({ settled: 5, reached5: 4, reached10: 2 })
    const line = html.match(/data-testid="chance-short-surge-record"[^>]*>(.*?)<\/p>/)?.[1].replace(/<[^>]+>/g, '')
    expect(line).toBe('Short surge: 5 settled · high +5% on 4 · +10% on 2')
    expect(html.indexOf('chance-short-surge-record')).toBeGreaterThan(html.indexOf('chance-strong-record'))
    expect(html).toMatch(/<p class="sub ch-surge-rec" data-testid="chance-short-surge-record">/)
    const fine = html.match(/data-testid="chance-short-surge-line"[^>]*>(.*?)<\/p>/)?.[1].replaceAll('&#x27;', "'")
    expect(fine).toBe(SHORT_SURGE_LINE)
  })
  it('says no Short surge stock has settled yet', () => {
    expect(render({ settled: 0, reached5: 0, reached10: 0 })).toMatch(
      /data-testid="chance-short-surge-record"[^>]*>Short surge: none settled yet</,
    )
  })
  it('leaves Short surge out without `shortSurge` (the Model top 10 page)', () => {
    expect(render()).not.toContain('chance-short-surge')
  })
})


describe('the Heavy volume and Wide range records (2026-12-19)', () => {
  const SURGE = { settled: 5, reached5: 4, reached10: 2 }
  const render = (heavyVolume?: ShortSurgeTally, wideRange?: ShortSurgeTally) =>
    renderToStaticMarkup(
      <ChanceRecord comparisons={[]} changed={null} records={[tally()]} model={null} shortSurge={SURGE} heavyVolume={heavyVolume} wideRange={wideRange} />,
    )
  const text = (html: string, testId: string) =>
    html.match(new RegExp(`data-testid="${testId}"[^>]*>(.*?)</p>`))?.[1].replace(/<[^>]+>/g, '').replaceAll('&#x27;', "'")

  it('says how many settled stocks with each pill got +5% and +10% above the open, after the Short surge line, and what each is', () => {
    const html = render({ settled: 7, reached5: 6, reached10: 3 }, { settled: 4, reached5: 3, reached10: 1 })
    expect(text(html, 'chance-heavy-volume-record')).toBe('Heavy volume: 7 settled · high +5% on 6 · +10% on 3')
    expect(text(html, 'chance-wide-range-record')).toBe('Wide range: 4 settled · high +5% on 3 · +10% on 1')
    const surge = html.indexOf('chance-short-surge-record')
    expect(html.indexOf('chance-heavy-volume-record')).toBeGreaterThan(surge)
    expect(html.indexOf('chance-wide-range-record')).toBeGreaterThan(html.indexOf('chance-heavy-volume-record'))
    expect(text(html, 'chance-heavy-volume-line')).toBe(HEAVY_VOLUME_LINE)
    expect(text(html, 'chance-wide-range-line')).toBe(WIDE_RANGE_LINE)
  })
  it('says none has settled yet', () => {
    const html = render({ settled: 0, reached5: 0, reached10: 0 }, { settled: 0, reached5: 0, reached10: 0 })
    expect(text(html, 'chance-heavy-volume-record')).toBe('Heavy volume: none settled yet')
    expect(text(html, 'chance-wide-range-record')).toBe('Wide range: none settled yet')
  })
  it('leaves both out when not given (the Model top 10 page)', () => {
    const html = render()
    expect(html).not.toContain('chance-heavy-volume')
    expect(html).not.toContain('chance-wide-range')
  })
})
