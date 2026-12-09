import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SpikeRecord } from './SpikeRecord'
import { PLAN15_LINE, RESEARCH_LINE, type SpikeDay, type SpikeDoubler, type SpikeRow } from '@/lib/spikes'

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

/** A settled made-up row: D's open US$2.00 (J's close too), its close `close` from that open. */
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
  const m = html.match(new RegExp(`data-testid="${id}"[^>]*>(.*?)</p>`))
  return m ? m[1].replace(/<[^>]+>/g, '').replaceAll('&#x27;', "'") : ''
}

/** A record row's cells as text, the phone labels (aria-hidden) left out. */
const cells = (html: string, id: string): string[] => {
  const tr = html.match(new RegExp(`<tr[^>]*data-testid="${id}"[^>]*>(.*?)</tr>`))?.[1] ?? ''
  return [...tr.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) =>
    m[1].replace(/<span class="ch-k" aria-hidden="true">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ''),
  )
}

describe('SpikeRecord', () => {
  const html = renderToStaticMarkup(<SpikeRecord rows={rows} days={days} />)

  it('is a table: names, mornings, doubled, up 50%+, median close, closed up, reached +15% and the +15% plan, with explicit roles', () => {
    const heads = [...html.matchAll(/<th role="columnheader"[^>]*>(.*?)<\/th>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''))
    expect(heads).toEqual(['List', 'Names', 'Mornings', 'Doubled', 'Up 50%+', 'Median close', 'Closed up', 'Reached +15%', '+15% plan per US$100'])
    expect(html).toMatch(/<table role="table" class="ch-rec sw-rec" aria-labelledby="spike-record-h"/)
    expect([...html.matchAll(/role="rowheader"/g)]).toHaveLength(4)
  })

  it("starts with each morning's top stock alone, tallied as either list (owner 2026-12-09)", () => {
    const order = [...html.matchAll(/<tr role="row" data-testid="(spike-record-[a-z]+)"/g)].map((m) => m[1])
    expect(order).toEqual(['spike-record-top', 'spike-record-a', 'spike-record-f', 'spike-record-either'])
    // Dec 2's #1 is ZS4 (on both lists first), closed -20%; Dec 1's is ZS2, doubled and closed +50%
    expect(cells(html, 'spike-record-top')).toEqual(['Top stock', '2', '2', '1 (50.0%)', '1', '+15.0%', '1 of 2', '1 (50.0%)', '−US$2.50'])
  })

  it('tallies List A over every settled morning', () => {
    expect(cells(html, 'spike-record-a')).toEqual(['List A', '3', '2', '2 (66.7%)', '2', '+50.0%', '2 of 3', '2 (66.7%)', '+US$3.33'])
  })

  it('tallies List F without the partial morning', () => {
    expect(cells(html, 'spike-record-f')).toEqual(['List F', '2', '1', '0 (0.0%)', '1', '−5.0%', '1 of 2', '0 (0.0%)', '−US$5.00'])
    expect(line(html, 'spike-partial')).toBe('List F leaves out 1 partial morning (too few floats).')
  })

  it('tallies either list, a stock on both counting through List A on a partial morning', () => {
    expect(cells(html, 'spike-record-either')).toEqual(['Either list', '4', '2', '2 (50.0%)', '3', '+30.0%', '3 of 4', '2 (50.0%)', '+US$5.00'])
  })

  it('colours the median close by its sign', () => {
    expect(html).toMatch(/data-testid="spike-record-a".*?<span class="num gain">\+50\.0%</)
    expect(html).toMatch(/data-testid="spike-record-f".*?<span class="num loss">−5\.0%</)
  })

  it('colours the +15% plan by its sign and says how it is counted', () => {
    expect(html).toMatch(/data-testid="spike-record-a".*?<span class="num gain">\+US\$3\.33</)
    expect(html).toMatch(/data-testid="spike-record-top".*?<span class="num loss">−US\$2\.50</)
    expect(line(html, 'spike-plan15')).toBe(PLAN15_LINE)
  })

  it('labels the record as the top 10 each morning', () => {
    expect(html).toContain('top 10 each morning, from the open, since the first list')
  })

  it('counts the listed +50% stocks and the misses across all cheap stocks, and shows the research line', () => {
    expect(line(html, 'spike-up50')).toBe("Listed stocks that rose 50% or more from the open: 3; in that morning's top 10: 3.")
    expect(line(html, 'spike-misses')).toBe(
      "Across all cheap stocks, 4 doubled from the open on 2 mornings; on a list the night before: 2; in that morning's top 10: 2.",
    )
    expect(line(html, 'spike-research')).toBe(RESEARCH_LINE)
  })

  it('before any settled morning, says nothing is settled and leaves out the partial line', () => {
    const empty = renderToStaticMarkup(<SpikeRecord rows={[]} days={[]} />)
    expect(cells(empty, 'spike-record-top')).toEqual(['Top stock', 'Nothing settled yet'])
    expect(cells(empty, 'spike-record-a')).toEqual(['List A', 'Nothing settled yet'])
    expect(cells(empty, 'spike-record-either')).toEqual(['Either list', 'Nothing settled yet'])
    expect(empty).toMatch(/<td role="cell" colSpan="8"|<td role="cell" colspan="8"/)
    expect(empty).not.toContain('data-testid="spike-partial"')
    expect(line(empty, 'spike-up50')).toBe("Listed stocks that rose 50% or more from the open: 0; in that morning's top 10: 0.")
    expect(line(empty, 'spike-misses')).toBe(
      "Across all cheap stocks, 0 doubled from the open on 0 mornings; on a list the night before: 0; in that morning's top 10: 0.",
    )
  })

  it('says a settled morning with no names had none', () => {
    const quiet = renderToStaticMarkup(<SpikeRecord rows={[]} days={[day('2026-12-02', { listed: 0 })]} />)
    expect(cells(quiet, 'spike-record-a')).toEqual(['List A', 'No names on 1 morning'])
    const two = renderToStaticMarkup(<SpikeRecord rows={[]} days={[day('2026-12-02', { listed: 0 }), day('2026-12-01', { listed: 0 })]} />)
    expect(cells(two, 'spike-record-a')).toEqual(['List A', 'No names on 2 mornings'])
  })

  it('counts only the top 10 each morning showed (Review Focus 5)', () => {
    const many = [
      ...Array.from({ length: 10 }, (_, i) => ({ ...settled('2026-12-02', `ZT${i}`, 'A', 0.1), premarketStatus: 'priced' as const, premarketMove: 0.3 - i / 100 })),
      settled('2026-12-02', 'ZLATE', 'A', 0.6, true),
    ]
    const html = renderToStaticMarkup(<SpikeRecord rows={many} days={[day('2026-12-02', { doubled: [doubler('ZLATE', 'A')] })]} />)
    expect(cells(html, 'spike-record-a')).toEqual(['List A', '10', '1', '0 (0.0%)', '0', '+10.0%', '10 of 10', '0 (0.0%)', '+US$10.00'])
    expect(cells(html, 'spike-record-top')).toEqual(['Top stock', '1', '1', '0 (0.0%)', '0', '+10.0%', '1 of 1', '0 (0.0%)', '+US$10.00'])
    expect(line(html, 'spike-up50')).toBe("Listed stocks that rose 50% or more from the open: 1; in that morning's top 10: 0.")
    expect(line(html, 'spike-misses')).toBe(
      "Across all cheap stocks, 1 doubled from the open on 1 morning; on a list the night before: 1; in that morning's top 10: 0.",
    )
  })
})
