import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChanceList, ChanceMorning } from './ChanceList'
import {
  FALLBACK_LINE,
  LIKELY_HIGH_NOTE,
  MODEL_ORDER_LINE,
  MODEL_ORDER_TITLE,
  PREMARKET_ORDER_TITLE,
  type ChancePick,
} from '@/lib/chance'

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

/**
 * `morning()` with the two orders far apart as on the owner's mornings: the model's #2 is listed #25 (and the
 * model's #6, the reverse's #25, is listed #29), hidden from the top 10 as listed. The model's #2 reached +5%.
 */
const buried = (): ChancePick[] =>
  morning().map((p) => {
    if (p.rank === 29) return { ...p, modelRank: 6 }
    if (p.rank !== 25) return p
    return { ...p, modelRank: 2, status: 'hit', resultPct: 5, open: 2, high: 2.3, close: 2.05 }
  })

/** The section `testId` opens, up to the next list's (or the end). */
const section = (html: string, testId: string): string => {
  const from = html.indexOf(`data-testid="${testId}"`)
  const next = html.indexOf('data-testid="chance-model-list"', from + 1)
  return html.slice(from, testId === 'chance-list' && next > 0 ? next : undefined)
}

/** The rows of a table section by their testid, each from its <tr> to the next. */
const rowsOf = (html: string, testId: string): string[] => html.split(`<tr data-testid="${testId}">`).slice(1)

describe('ChanceMorning', () => {
  const MODEL_TITLE = MODEL_ORDER_TITLE.replaceAll("'", '&#x27;')
  const NOTE = LIKELY_HIGH_NOTE.replaceAll("'", '&#x27;')
  const count = (html: string, text: string) => html.split(text).length - 1

  it('shows a morning with both orders as two lists under one heading: as listed, then by the model', () => {
    const html = renderToStaticMarkup(<ChanceMorning day="2026-12-01" picks={buried()} />)
    expect(count(html, 'data-testid="chance-list"')).toBe(1)
    expect(count(html, 'data-testid="chance-model-list"')).toBe(1)
    expect(html.indexOf('data-testid="chance-list"')).toBeLessThan(html.indexOf('data-testid="chance-model-list"'))
    expect(count(html, 'Tuesday, Dec 1')).toBe(1)
    expect(count(html, 'US$100 at the open each')).toBe(1)
    expect(section(html, 'chance-list')).toContain(PREMARKET_ORDER_TITLE)
    expect(section(html, 'chance-model-list')).toContain(MODEL_TITLE)
    expect(html).not.toContain('data-testid="chance-order-line"')
  })

  it("lists the model's top 10 in its order, each saying where the pre-market order put it", () => {
    const picks = buried()
    const html = renderToStaticMarkup(<ChanceMorning day="2026-12-01" picks={picks} />)
    const rows = rowsOf(section(html, 'chance-model-list'), 'chance-model-pick')
    expect(rows).toHaveLength(10)
    expect(rows.map((row) => /^<td class="num">(\d+)<\/td>/.exec(row)?.[1])).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
    const second = picks.find((p) => p.modelRank === 2)!
    expect(second.rank).toBe(25)
    expect(rows[1]).toContain(`>${second.symbol}<`)
    expect(rows[1]).toContain('<div class="sub" data-testid="chance-listed-rank">Listed #25 of 30</div>')
    expect(rows[0]).toContain('Listed #30 of 30')
    expect(rows[5]).toContain('Listed #29 of 30')
    // every other cell as in the list as ranked: the chance, likely high, previous close, pre-market line and result
    expect(rows[1]).toContain('71%')
    expect(rows[1]).toContain('Likely high +9.2%')
    expect(rows[1]).toContain('Reached the likely high')
    expect(rows[1]).toContain('US$1.36')
    expect(rows[1]).toContain('+15.3%')
    expect(rows[1]).toContain('Pre-market −11.7% at 8:25 AM')
    expect(rows[1]).toContain('Reached +5%')
    expect(rows[1]).toContain('+US$5.00')
    expect(rows[0]).toContain('Not settled yet')
    expect(rows.join('')).not.toContain('Model #')
  })

  it('keeps the list as ranked as it was: its top 10 by rank, without the model\'s #2', () => {
    const picks = buried()
    const html = renderToStaticMarkup(<ChanceMorning day="2026-12-01" picks={picks} />)
    const listed = section(html, 'chance-list')
    const rows = rowsOf(listed, 'chance-pick')
    expect(rows).toHaveLength(10)
    expect(rows.map((row) => /^<td class="num">(\d+)<\/td>/.exec(row)?.[1])).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
    expect(listed).toContain('Model #30 of 30')
    expect(listed).not.toContain(`>${picks[24].symbol}<`)
    expect(listed).not.toContain('chance-model-pick')
    expect(listed).not.toContain('Listed #')
  })

  it('shows a fallback morning and a morning with no reading as the one list, exactly as before', () => {
    const fallback = morning(23).map((p) => ({ ...p, rank: p.modelRank ?? p.rank }))
    const single = renderToStaticMarkup(<ChanceMorning day="2026-12-01" picks={fallback} note />)
    expect(single).toBe(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={fallback} note />))
    expect(single).not.toContain('chance-model-list')
    const old = renderToStaticMarkup(<ChanceMorning day="2026-11-27" picks={[hit, miss, open]} />)
    expect(old).toBe(renderToStaticMarkup(<ChanceList day="2026-11-27" picks={[hit, miss, open]} />))
    expect(old).not.toContain('chance-model-list')
  })

  it('ends with the likely-high note only when asked, once under both lists', () => {
    const page = renderToStaticMarkup(
      <>
        <ChanceMorning day="2026-12-01" picks={buried()} note />
        <ChanceMorning day="2026-11-30" picks={buried().map((p) => ({ ...p, id: p.id + 100, day: '2026-11-30' }))} />
      </>,
    )
    expect(count(page, NOTE)).toBe(1)
    expect(page.indexOf(NOTE)).toBeGreaterThan(page.indexOf('data-testid="chance-model-list"'))
    expect(page.indexOf(NOTE)).toBeLessThan(page.indexOf('Monday, Nov 30'))
    expect(renderToStaticMarkup(<ChanceMorning day="2026-12-01" picks={buried()} />)).not.toContain(NOTE)
  })
})
