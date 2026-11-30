import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChanceList } from './ChanceList'
import { LIKELY_HIGH_NOTE, type ChancePick } from '@/lib/chance'

/** A pick on 2026-12-01 opened at 2.00 with a likely high of +9.2% (2.184), still open. */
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
  open: null,
  high: null,
  close: null,
  status: 'open',
  resultPct: null,
  ...over,
})

const hit = pick({ id: 1, rank: 1, symbol: 'JAGX', status: 'hit', resultPct: 5, open: 2, high: 2.3, close: 2.05 })
const miss = pick({ id: 2, rank: 2, symbol: 'SNDL', name: null, chance: 0.64, status: 'miss', resultPct: -10, open: 2, high: 2.08, close: 1.8 })
const open = pick({ id: 3, rank: 3, symbol: 'MULN', chance: 0.6 })
const noPrice = pick({ id: 4, rank: 4, symbol: 'GNS', chance: 0.55, status: 'no_price', prevChange: null })

describe('ChanceList', () => {
  it('shows a hit, a miss, an open and a no_price row', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[hit, miss, open, noPrice]} />)
    expect(html).toContain('Reached +5%')
    expect(html).toContain('+US$5.00')
    expect(html).toContain('−10.0%')
    expect(html).toContain('−US$10.00')
    expect(html).toContain('Not settled yet')
    expect(html).toContain('No price')
    expect(html).toContain('71%')
    expect(html).toContain('Likely high +9.2%')
    expect(html).toContain('Reached the likely high')
  })

  it('says a miss stayed below its likely high, and shows the previous close and its move', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[miss]} />)
    expect(html).toContain('Below the likely high')
    expect(html).not.toContain('Reached the likely high')
    expect(html).toContain('US$1.36')
    expect(html).toContain('+15.3%')
    expect(html).toContain('64%')
  })

  it('leaves the likely-high outcome out until a pick settles', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[open, noPrice]} />)
    expect(html).not.toContain('Reached the likely high')
    expect(html).not.toContain('Below the likely high')
  })

  it('heads the list with its day, links each symbol and ends with the likely-high note', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[open]} />)
    expect(html).toContain('Tuesday, Dec 1')
    expect(html).toContain('href="/ticker/MULN"')
    expect(html).toContain('Akanda Corp.')
    expect(html).toContain(LIKELY_HIGH_NOTE.replaceAll("'", '&#x27;'))
  })
})
