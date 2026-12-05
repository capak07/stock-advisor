import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SpikeRecord } from './SpikeRecord'
import { RESEARCH_LINE, type SpikeDay, type SpikeDoubler, type SpikeRow } from '@/lib/spikes'

const day = (d: string, over: Partial<SpikeDay> = {}): SpikeDay => ({
  day: d,
  jDay: '2026-11-27',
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
  settledAt: `${d}T14:00:00Z`,
  pricedD: 4900,
  up50Count: 3,
  doubled: [],
  ...over,
})

/** A settled made-up row: J's close US$2.00, its next close `close` against it. */
const settled = (d: string, symbol: string, on: 'A' | 'F' | 'both', close: number, doubled = false, up50 = doubled): SpikeRow => ({
  id: 0,
  day: d,
  jDay: '2026-11-27',
  symbol,
  name: null,
  onA: on !== 'F',
  onF: on !== 'A',
  jClose: 2,
  jChange: 0.3,
  run5Change: null,
  volumeX: null,
  dollarVolume: 1_000_000,
  up20: true,
  prior100: false,
  run5: false,
  volx10: false,
  splitDay: null,
  splitRatio: null,
  sessionsSinceSplit: null,
  floatShares: null,
  floatSource: 'unknown',
  floatValue: null,
  shortPct: null,
  premarketStatus: null,
  premarketPrice: null,
  premarketMove: null,
  premarketAt: null,
  dOpen: 2,
  dHigh: doubled ? 4.4 : 2.2,
  dLow: 1.8,
  dClose: 2 * (1 + close),
  dDollar: 500_000,
  highChange: doubled ? 1.2 : 0.1,
  closeChange: close,
  doubled,
  up50,
  status: 'settled',
})

const doubler = (symbol: string, on: SpikeDoubler['on']): SpikeDoubler => ({ symbol, high: 1.2, close: 0.5, on })

// Dec 2: a full morning; Dec 1: a partial one (too few floats), so List F leaves it out.
const days = [
  day('2026-12-02', { doubled: [doubler('ZS1', 'A'), doubler('ZQX', 'none'), doubler('ZQY', 'heat')] }),
  day('2026-12-01', { floatPartial: true, doubled: [doubler('ZS2', 'A+F')] }),
]
const rows = [
  settled('2026-12-02', 'ZS1', 'A', 0.6, true),
  settled('2026-12-02', 'ZS3', 'F', 0.1, false, true),
  settled('2026-12-02', 'ZS4', 'both', -0.2),
  settled('2026-12-01', 'ZS2', 'both', 0.5, true),
  settled('2026-12-01', 'ZS5', 'F', -0.1),
]

/** The text of the element with this test id, its apostrophes decoded. */
const line = (html: string, id: string): string => {
  const m = html.match(new RegExp(`data-testid="${id}"[^>]*>(.*?)</(li|p)>`))
  return m ? m[1].replace(/<[^>]+>/g, '').replaceAll('&#x27;', "'") : ''
}

describe('SpikeRecord', () => {
  const html = renderToStaticMarkup(<SpikeRecord rows={rows} days={days} />)

  it('tallies List A over every settled morning', () => {
    expect(line(html, 'spike-record-a')).toBe(
      'List A: 3 names on 2 mornings · 2 doubled the next day (66.7%) · 2 up 50% or more · median next close +50.0% · 2 of 3 closed up',
    )
  })

  it('tallies List F without the partial morning', () => {
    expect(line(html, 'spike-record-f')).toBe(
      'List F: 2 names on 1 morning · 0 doubled the next day (0.0%) · 1 up 50% or more · median next close −5.0% · 1 of 2 closed up',
    )
    expect(line(html, 'spike-partial')).toBe('List F leaves out 1 partial morning (too few floats).')
  })

  it('tallies either list, a stock on both counting through List A on a partial morning', () => {
    expect(line(html, 'spike-record-either')).toBe(
      'Either list: 4 names on 2 mornings · 2 doubled the next day (50.0%) · 3 up 50% or more · median next close +30.0% · 3 of 4 closed up',
    )
  })

  it('labels the record as the top 10 each morning', () => {
    expect(html).toContain('top 10 each morning, since the first list')
  })

  it('counts the listed +50% stocks and the misses across all cheap stocks, and shows the research line', () => {
    expect(line(html, 'spike-up50')).toBe("Listed stocks that rose 50% or more the next day: 3; in that morning's top 10: 3.")
    expect(line(html, 'spike-misses')).toBe(
      "Across all cheap stocks, 4 doubled on 2 mornings; on a list the night before: 2; in that morning's top 10: 2.",
    )
    expect(line(html, 'spike-research')).toBe(RESEARCH_LINE)
  })

  it('before any settled morning, says nothing is settled and leaves out the partial line', () => {
    const empty = renderToStaticMarkup(<SpikeRecord rows={[]} days={[]} />)
    expect(line(empty, 'spike-record-a')).toBe('List A: nothing settled yet')
    expect(line(empty, 'spike-record-either')).toBe('Either list: nothing settled yet')
    expect(empty).not.toContain('data-testid="spike-partial"')
    expect(line(empty, 'spike-up50')).toBe("Listed stocks that rose 50% or more the next day: 0; in that morning's top 10: 0.")
    expect(line(empty, 'spike-misses')).toBe(
      "Across all cheap stocks, 0 doubled on 0 mornings; on a list the night before: 0; in that morning's top 10: 0.",
    )
  })

  it('says a settled morning with no names had none', () => {
    const quiet = renderToStaticMarkup(<SpikeRecord rows={[]} days={[day('2026-12-02', { listed: 0 })]} />)
    expect(line(quiet, 'spike-record-a')).toBe('List A: no names on 1 morning')
  })

  it('counts only the top 10 each morning showed (Review Focus 5)', () => {
    const many = [
      ...Array.from({ length: 10 }, (_, i) => ({ ...settled('2026-12-02', `ZT${i}`, 'A', 0.1), premarketStatus: 'priced' as const, premarketMove: 0.3 - i / 100 })),
      settled('2026-12-02', 'ZLATE', 'A', 0.6, true),
    ]
    const html = renderToStaticMarkup(<SpikeRecord rows={many} days={[day('2026-12-02', { doubled: [doubler('ZLATE', 'A')] })]} />)
    expect(line(html, 'spike-record-a')).toBe(
      'List A: 10 names on 1 morning · 0 doubled the next day (0.0%) · 0 up 50% or more · median next close +10.0% · 10 of 10 closed up',
    )
    expect(line(html, 'spike-up50')).toBe("Listed stocks that rose 50% or more the next day: 1; in that morning's top 10: 0.")
    expect(line(html, 'spike-misses')).toBe(
      "Across all cheap stocks, 1 doubled on 1 morning; on a list the night before: 1; in that morning's top 10: 0.",
    )
  })
})
