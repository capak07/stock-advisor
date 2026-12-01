import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChanceList } from './ChanceList'
import { FALLBACK_LINE, LIKELY_HIGH_NOTE, MODEL_ORDER_LINE, type ChancePick } from '@/lib/chance'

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
  modelRank: null,
  premarketStatus: null,
  premarketPrice: null,
  premarketMove: null,
  premarketAt: null,
  ...over,
})

/** A morning of 30 made-up picks ranked by the pre-market move: rank r is the model's (31 - r)th; the first
 * `answered` read priced (+12.3% at 8:25 AM on the first, less after), then no trades on rank 2, the rest failed. */
const morning = (answered = 30): ChancePick[] =>
  Array.from({ length: 30 }, (_, i) => {
    const rank = i + 1
    const status = i >= answered ? 'failed' : rank === 2 ? 'no_trades' : 'priced'
    return pick({
      id: 100 + rank,
      rank,
      modelRank: 31 - rank,
      symbol: `ZQ${String.fromCharCode(64 + (rank % 26) + 1)}${rank}`,
      name: null,
      premarketStatus: status,
      premarketPrice: status === 'priced' ? 1.5 : null,
      premarketMove: status === 'priced' ? 0.123 - i / 100 : null,
      premarketAt: status === 'priced' ? '2026-12-01T13:25:00Z' : null,
    })
  })

/** The no-reading line as rendered (its apostrophe escaped). */
const MODEL_LINE = MODEL_ORDER_LINE.replaceAll("'", '&#x27;')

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

  it('heads the list with its day and links each symbol', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[open]} />)
    expect(html).toContain('Tuesday, Dec 1')
    expect(html).toContain('href="/ticker/MULN"')
    expect(html).toContain('Akanda Corp.')
  })

  it('ends with the likely-high note only when asked, so a page of several lists shows it once', () => {
    const note = LIKELY_HIGH_NOTE.replaceAll("'", '&#x27;')
    const page = renderToStaticMarkup(
      <>
        <ChanceList day="2026-12-01" picks={[open]} note />
        <ChanceList day="2026-11-30" picks={[hit]} />
        <ChanceList day="2026-11-27" picks={[miss]} />
      </>,
    )
    expect(page.split(note).length - 1).toBe(1)
    expect(page.indexOf(note)).toBeLessThan(page.indexOf('Monday, Nov 30'))
    expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[open]} />)).not.toContain(note)
  })

  it('shows the top 10 of a 30-pick morning in rank order, each with its pre-market line and model rank', () => {
    const picks = morning()
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} />)
    expect(html.split('data-testid="chance-pick"').length - 1).toBe(10)
    const at = picks.slice(0, 10).map((p) => html.indexOf(`>${p.symbol}<`))
    expect(at.every((i) => i > 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(html).not.toContain(`>${picks[10].symbol}<`)
    expect(html).toContain('Pre-market +12.3% at 8:25 AM')
    expect(html).toContain('No pre-market trades')
    expect(html).toContain('Model #30 of 30')
    expect(html).toContain('Model #21 of 30')
    expect(html).not.toContain('Model #20 of 30')
    expect(html).not.toContain(FALLBACK_LINE)
    expect(html).not.toContain('data-testid="chance-order-line"')
  })

  it('says the list fell back to the model when fewer than 80% of the morning answered', () => {
    const fallback = morning(23).map((p) => ({ ...p, rank: p.modelRank ?? p.rank }))
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={fallback} />)
    expect(html).toContain(FALLBACK_LINE)
    expect(html).not.toContain(MODEL_LINE)
    expect(html).toContain('Pre-market price unavailable')
    expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning(24)} />)).not.toContain(FALLBACK_LINE)
  })

  it("says a morning with no pre-market reading is in the model's order, with no pre-market line or model rank", () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-11-27" picks={[hit, miss, open]} />)
    expect(html).toContain(MODEL_LINE)
    expect(html).not.toContain('Pre-market')
    expect(html).not.toContain('Model #')
    expect(html).not.toContain(FALLBACK_LINE)
  })
})
