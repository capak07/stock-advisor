import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChanceList } from './ChanceList'
import { ChanceRecord } from './ChanceRecord'
import type { ChanceModel, ChancePick, ChanceTally, ChanceTest } from '@/lib/chance'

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
  ...over,
})

describe('ChanceRecord', () => {
  it('reads each group and the test line', () => {
    const html = renderToStaticMarkup(
      <ChanceRecord records={[{ top: 3, settled: 3, hits: 2, reachedMid: 1, dollars: 0, dollarsNet: -5.5 }]} model={model} />,
    )
    expect(html).toContain('Top 3: 2 of 3 reached +5%')
    expect(html).toContain('1 of 3 reached the likely high')
    expect(html).toContain('−US$5.50')
    expect(html).toContain('In testing since 2021 on stocks still listed today')
    expect(html).toContain('Model trained Nov 29, 2026, on data to Nov 27, 2026.')
  })

  it('shows the $100 totals before and after costs for every group', () => {
    const html = renderToStaticMarkup(
      <ChanceRecord
        records={[tally(), tally({ top: 5, settled: 5, hits: 3, reachedMid: 2, dollars: 7.25, dollarsNet: 1.5 }), tally({ top: 10, settled: 0, hits: 0, reachedMid: 0, dollars: 0, dollarsNet: 0 })]}
        model={model}
      />,
    )
    expect(html).toContain('Top 5: 3 of 5 reached +5%')
    expect(html).toContain('+US$7.25')
    expect(html).toContain('+US$1.50')
    expect(html).toContain('Top 10: no settled picks yet')
  })

  it('leaves the test line out without a model or without test numbers', () => {
    expect(renderToStaticMarkup(<ChanceRecord records={[tally()]} model={null} />)).not.toContain('In testing')
    expect(renderToStaticMarkup(<ChanceRecord records={[tally()]} model={null} />)).not.toContain('Model trained')
    const blank: ChanceModel = { ...model, top: { ...model.top, '3': test({ reached: null, avgNetPct: null }) } }
    expect(renderToStaticMarkup(<ChanceRecord records={[tally()]} model={blank} />)).not.toContain('In testing')
  })

  it('never says buy, will rise or recommend', () => {
    const html = (
      renderToStaticMarkup(<ChanceRecord records={[tally(), tally({ top: 5 }), tally({ top: 10, settled: 0 })]} model={model} />) +
      renderToStaticMarkup(
        <ChanceList
          day="2026-12-01"
          picks={[
            pick(),
            pick({ id: 2, rank: 2, symbol: 'SNDL', status: 'miss', resultPct: -8.4, high: 2.1 }),
            pick({ id: 3, rank: 3, symbol: 'MULN', status: 'open', open: null, high: null, close: null, resultPct: null }),
            pick({ id: 4, rank: 4, symbol: 'GNS', status: 'no_price', open: null, high: null, close: null, resultPct: null }),
          ]}
        />,
      )
    ).toLowerCase()
    for (const word of ['buy', 'will rise', 'recommend']) expect(html).not.toContain(word)
  })
})
