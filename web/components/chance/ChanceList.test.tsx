import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { NowPrices } from '@/components/ListCells'
import { BREAKOUT_LINE } from '@/lib/breakout'
import type { NowQuote, NowResult } from '@/lib/spikes-now'
import { BreakoutPill, ChanceFold, ChanceList } from './ChanceList'
import {
  CHANCE_STUDY,
  FALLBACK_LINE,
  HEAVY_VOLUME_LINE,
  LIKELY_HIGH_925_NOTE,
  LIKELY_HIGH_NOTE,
  MODEL_ORDER_LINE,
  MODEL_TOP_LINE,
  ORDERED_LINE,
  PREMARKET_ORDER_LINE,
  RUNNER_LINE,
  SHORT_SURGE_LINE,
  WIDE_RANGE_LINE,
  leadLine,
  scoreLine,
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

/** Text as rendered (its apostrophes escaped). */
const esc = (text: string) => text.replaceAll("'", '&#x27;')
const count = (html: string, text: string) => html.split(text).length - 1
/** The rows of a list, each from its <tr> to the next. */
const rowsOf = (html: string): string[] => html.split('<tr role="row" data-testid="chance-pick">').slice(1)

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
    expect(html).toContain('+9.2%')
    expect(rowsOf(html)[0]).toContain('Reached it')
  })

  it('says a miss stayed below its likely high, and shows the previous close and its move', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[miss]} />)
    expect(html).toContain('Below it')
    expect(html).not.toContain('Reached it')
    expect(html).toContain('US$1.36')
    expect(html).toContain('+15.3%')
    expect(html).toContain('64%')
  })

  it('leaves the likely-high outcome out until a pick settles', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[open, noPrice]} />)
    expect(html).not.toContain('Reached it')
    expect(html).not.toContain('Below it')
  })

  it('heads the list with its day and the stake, and links each symbol', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[open]} />)
    expect(html).toContain('Tuesday, Dec 1')
    expect(html).toContain('US$100 at the open each')
    expect(html).toContain('href="/ticker/MULN"')
    expect(html).toContain('Akanda Corp.')
  })

  it('heads its columns, the pre-market move second after the stock', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[open]} />)
    const heads = [...html.matchAll(/<th(?:\s[^>]*)?>(.*?)<\/th>/g)].map((m) => m[1])
    expect(heads).toEqual(['#', 'Stock', 'Pre-market', 'Chance of +5%', 'Likely high', 'Previous close', 'Result'])
    // explicit roles keep it a table for screen readers once the phone layout turns its rows into grids
    expect(html).toContain('<table role="table" class="data-table ch-table"')
    expect(html.match(/<th[\s>]/g)).toHaveLength(7)
    expect(html.match(/<th role="columnheader"/g)).toHaveLength(7)
    expect(html.match(/<td[\s>]/g)).toHaveLength(7)
    expect(html.match(/<td role="cell"/g)).toHaveLength(7)
  })

  it('shows the top 10 of a 30-pick morning in rank order, each with its pre-market move and model rank', () => {
    const picks = morning()
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} />)
    const rows = rowsOf(html)
    expect(rows).toHaveLength(10)
    rows.forEach((row, i) => expect(row).toContain(`>${picks[i].symbol}<`))
    expect(html).not.toContain(`>${picks[10].symbol}<`)
    expect(rows[0]).toContain('+12.3%')
    expect(rows[0]).toContain('US$1.50 · 8:25 AM')
    expect(rows[1]).toContain('No trades')
    expect(rows[1]).toContain('before the open')
    expect(rows[0]).toContain('Model #30 of 30')
    expect(rows[9]).toContain('Model #21 of 30')
    expect(html).not.toContain('Model #20 of 30')
    expect(html).toContain(esc(PREMARKET_ORDER_LINE))
    expect(html).not.toContain(FALLBACK_LINE)
  })

  describe('with the 9:25 order', () => {
    /** The morning turned round by the 9:25 order: ZQ30 first at US$2.40 (+20%), ZQ1 last. */
    const ordered = (): ChancePick[] =>
      morning().map((p) => ({ ...p, orderRank: 31 - p.rank, orderPrice: 2.4, orderMove: 0.2, orderAt: '2026-12-01T14:25:00Z' }))

    it('shows the top 10 by it, with the 9:25 price, move and time', () => {
      const picks = ordered()
      const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} state="ordered" />)
      const rows = rowsOf(html)
      expect(rows).toHaveLength(10)
      rows.forEach((row, i) => {
        expect(row).toContain(`>${picks[29 - i].symbol}<`)
        expect(row).toContain(`<td role="cell" class="ch-rk num">${i + 1}</td>`)
        expect(row).toContain('US$2.40 · 9:25 AM')
      })
      expect(html).toContain(ORDERED_LINE)
      expect(html).not.toContain('8:25 AM')
    })
    it("shows the first stock's 9:25 score and what past mornings at that level showed, on +5% Chance only", () => {
      const picks = ordered().map((p) => ({ ...p, orderScore: p.orderRank === 1 ? 26.04 : 14 }))
      const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} state="ordered" />)
      expect(html).toContain('data-testid="chance-score-line"')
      expect(html).toContain(esc(scoreLine(picks)!))
      expect(html).toContain('9:25 score is 26.0. On 129 past mornings')
      // after the order line and before the table
      expect(html.indexOf('chance-order-line')).toBeLessThan(html.indexOf('chance-score-line'))
      expect(html.indexOf('chance-score-line')).toBeLessThan(html.indexOf('<table'))
      expect(renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={picks} state="ordered" />)).toContain(esc(scoreLine(picks)!))
      // never on the Model top 10 page, and not for an order stored without scores
      expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} order="model" />)).not.toContain('chance-score-line')
      expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={ordered()} state="ordered" />)).not.toContain('chance-score-line')
      expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} state="waiting" />)).not.toContain('chance-score-line')
    })
    it('says under the score how far the first stock leads the second, on +5% Chance only (owner 2026-12-31)', () => {
      const picks = ordered().map((p) => ({ ...p, orderScore: p.orderRank === 1 ? 28.7 : p.orderRank === 2 ? 27.1 : 14 }))
      const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} state="ordered" />)
      expect(html).toContain('data-testid="chance-lead-line"')
      expect(html).toContain(`${picks[29].symbol} leads ${picks[28].symbol} by 1.6 points: nearly tied. On 571 past mornings this close`)
      // after the score and before the table
      expect(html.indexOf('chance-score-line')).toBeLessThan(html.indexOf('chance-lead-line'))
      expect(html.indexOf('chance-lead-line')).toBeLessThan(html.indexOf('<table'))
      expect(renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={picks} state="ordered" />)).toContain(esc(leadLine(picks)!))
      // never on the Model top 10 page, and not for an order stored without scores
      expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} order="model" />)).not.toContain('chance-lead-line')
      expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={ordered()} state="ordered" />)).not.toContain('chance-lead-line')
    })
    describe('with the likely high made at 9:25 (owner 2026-12-31)', () => {
      /** The same morning, every stock with a likely high of +17.1% and +70.3% as the level 1 in 10 go past. */
      const made = () => ordered().map((p) => ({ ...p, orderHighMidPct: 17.14, orderHighTenthPct: 70.3 }))

      it('shows it with the level 1 in 10 go past under it, and its own note, on both pages', () => {
        for (const order of ['listed', 'model'] as const) {
          const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={made()} state="ordered" order={order} note />)
          const rows = rowsOf(html)
          expect(rows).toHaveLength(10)
          for (const row of rows) {
            expect(row).toContain('<span class="num">+17.1%</span>')
            expect(row).toMatch(/data-testid="chance-high-tenth">1 in 10 go past <span class="num">\+70%<\/span></)
            expect(row).not.toContain('+9.2%')
          }
          expect(html).toContain(esc(LIKELY_HIGH_925_NOTE))
          expect(html).not.toContain(esc(LIKELY_HIGH_NOTE))
        }
      })
      it("keeps the evening's figure, without a second one, for a stock that got none", () => {
        const picks = made().map((p) => (p.orderRank === 2 ? { ...p, orderHighMidPct: null, orderHighTenthPct: null } : p))
        const rows = rowsOf(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} state="ordered" />))
        expect(rows[1]).toContain('<span class="num">+9.2%</span>')
        expect(rows.map((row) => row.includes('chance-high-tenth'))).toEqual(rows.map((_, i) => i !== 1))
      })
      it('says once settled whether the high got to it, before the second figure', () => {
        const settled = made().map((p): ChancePick => ({ ...p, status: 'hit', resultPct: 5, open: 2, high: p.orderRank === 1 ? 2.4 : 2.3, close: 2.05 }))
        const rows = rowsOf(renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={settled} state="ordered" />))
        expect(rows[0]).toContain('Reached it') // +20% on +17.1%
        expect(rows[1]).toContain('Below it') // +15%
        expect(rows[0].indexOf('Reached it')).toBeLessThan(rows[0].indexOf('1 in 10 go past'))
      })
    })
    it("shows its own study box, and the pre-market order's until then", () => {
      const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={ordered()} state="ordered" />)
      for (const line of CHANCE_STUDY.ordered.lines) expect(html).toContain(esc(line))
      expect(html).not.toContain(esc(CHANCE_STUDY.listed.lines[0]))
      expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} state="waiting" />)).toContain(esc(CHANCE_STUDY.listed.lines[0]))
    })
    it('says the list waits for it, and that it did not load, today or on an earlier morning', () => {
      const line = (state: 'waiting' | 'missed', today?: boolean) =>
        renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} state={state} today={today} />)
      expect(line('waiting')).toContain('Ranked by the pre-market move for now. The 9:25 order replaces it just before the open.')
      expect(line('missed')).toContain('The 9:25 order did not load today. Ranked by the pre-market move.')
      expect(line('missed', false)).toContain('The 9:25 order did not load that morning.')
      expect(renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={morning()} state="missed" />)).toContain('did not load that morning.')
    })
    it('folds an earlier morning by it', () => {
      const settled = ordered().map((p): ChancePick => ({ ...p, open: 2, high: 2.3, close: 2.05, ...(p.rank >= 28 ? { status: 'hit', resultPct: 5 } : { status: 'miss', resultPct: -5 }) }))
      const html = renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={settled} state="ordered" />)
      expect(html).toContain('Top 3: <b>3 of 3</b> reached +5%')
      expect(html).toContain(ORDERED_LINE)
    })
    it("keeps the Best pill on the pre-market #1, wherever the 9:25 order puts it", () => {
      const picks = ordered().map((p) => (p.rank === 1 ? { ...p, modelRank: 3, premarketMove: 0.3, orderRank: 7 } : p.rank === 24 ? { ...p, orderRank: 30 } : p))
      const rows = rowsOf(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} state="ordered" />))
      expect(rows.map((row) => row.includes('data-testid="chance-best"'))).toEqual(rows.map((_, i) => i === 6))
    })
    it('leaves the Model top 10 page as it was, but for the rank shown on +5% Chance', () => {
      const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={ordered()} order="model" />)
      const rows = rowsOf(html)
      expect(rows[0]).toContain('Listed #1 of 30') // the model's #1 is the 9:25 order's too, though #30 by the move
      expect(html).toContain('8:25 AM')
      expect(html).not.toContain('9:25 AM')
      expect(html).toContain(esc(MODEL_TOP_LINE))
      expect(html).toContain(esc(CHANCE_STUDY.model.lines[0]))
    })
  })

  it('colours the pre-market move by its sign', () => {
    const down = pick({ premarketStatus: 'priced', premarketPrice: 1.2, premarketMove: -0.084, premarketAt: '2026-12-01T13:24:00Z' })
    expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning().slice(0, 1)} />)).toMatch(/class="num ch-move gain">\+12\.3%</)
    expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[down]} />)).toMatch(/class="num ch-move loss">−8\.4%</)
  })

  it('draws the top 3 and top 5 lines after ranks 3 and 5, and only before more rows', () => {
    const picks = morning()
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} />)
    expect(count(html, 'class="ch-cut"')).toBe(2)
    const three = html.indexOf('>Top 3<')
    const five = html.indexOf('>Top 5<')
    expect(three).toBeGreaterThan(html.indexOf(`>${picks[2].symbol}<`))
    expect(three).toBeLessThan(html.indexOf(`>${picks[3].symbol}<`))
    expect(five).toBeGreaterThan(html.indexOf(`>${picks[4].symbol}<`))
    expect(five).toBeLessThan(html.indexOf(`>${picks[5].symbol}<`))
    // a line is a reading aid, hidden from screen readers, which hear the rank in each row
    expect(html).toContain('<tr class="ch-cut" aria-hidden="true">')
    expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks.slice(0, 3)} />)).not.toContain('ch-cut')
    expect(count(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks.slice(0, 4)} />), 'class="ch-cut"')).toBe(1)
  })

  it('labels each value for the phone layout, hidden from screen readers (the column heads name them)', () => {
    const row = rowsOf(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning().slice(0, 1)} />))[0]
    for (const label of ['Pre-market', 'Chance of +5%', 'Likely high', 'Previous close', 'Result']) {
      expect(row).toContain(`<span class="ch-k" aria-hidden="true">${label}</span>`)
    }
  })

  it('ends with the likely-high note only when asked, so the page shows it once', () => {
    const note = esc(LIKELY_HIGH_NOTE)
    const page = renderToStaticMarkup(
      <>
        <ChanceList day="2026-12-01" picks={[open]} note />
        <ChanceFold day="2026-11-30" picks={[hit]} />
        <ChanceFold day="2026-11-27" picks={[miss]} />
      </>,
    )
    expect(count(page, note)).toBe(1)
    expect(page.indexOf(note)).toBeLessThan(page.indexOf('Monday, Nov 30'))
    expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[open]} />)).not.toContain(note)
  })

  it('says the list fell back to the model when fewer than 80% of the morning answered', () => {
    const fallback = morning(23).map((p) => ({ ...p, rank: p.modelRank ?? p.rank }))
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={fallback} />)
    expect(html).toContain(FALLBACK_LINE)
    expect(html).not.toContain(esc(PREMARKET_ORDER_LINE))
    expect(html).toContain('Unavailable')
    expect(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning(24)} />)).not.toContain(FALLBACK_LINE)
  })

  it("says a morning with no pre-market reading is in the model's order, with a dash for its pre-market and no model rank", () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-11-27" picks={[hit, miss, open]} />)
    expect(html).toContain(esc(MODEL_ORDER_LINE))
    expect(html).not.toContain('Model #')
    expect(html).not.toContain('No trades')
    expect(html).not.toContain('Unavailable')
    expect(rowsOf(html)).toHaveLength(3)
    // the dash is for the eye; a screen reader hears "No reading"
    for (const row of rowsOf(html))
      expect(row).toContain(
        'data-testid="chance-premarket"><span class="ch-k" aria-hidden="true">Pre-market</span><span class="num sub"><span aria-hidden="true">—</span><span class="sr-only">No reading</span></span>',
      )
  })

  it('shows how high the day went above the open under every settled pick, whether it reached +5% or not', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={[hit, miss, open, noPrice]} />)
    const rowOf = (symbol: string) => rowsOf(html).find((row) => row.includes(symbol)) ?? ''
    expect(rowOf('JAGX')).toContain('data-testid="chance-day-high"')
    expect(rowOf('JAGX')).toContain('high +15.0%') // opened 2.00, high 2.30
    expect(rowOf('SNDL')).toContain('data-testid="chance-day-high"')
    expect(rowOf('SNDL')).toContain('high +4.0%') // opened 2.00, high 2.08, closed 1.80: -10.0%
    expect(rowOf('MULN')).not.toContain('chance-day-high') // open: not settled yet
    expect(rowOf('GNS')).not.toContain('chance-day-high') // no price
  })

  it('adds a Price now column before the result, and a Refresh button, only when given live prices', () => {
    const refresh = async (): Promise<NowResult> => ({ ok: true, message: '', quotes: {}, at: 0, updates: null, next: null })
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} refresh={refresh} />)
    const heads = [...html.matchAll(/<th(?:\s[^>]*)?>(.*?)<\/th>/g)].map((m) => m[1])
    expect(heads).toEqual(['#', 'Stock', 'Pre-market', 'Chance of +5%', 'Likely high', 'Previous close', 'Price now', 'Result'])
    expect(html).toContain('class="data-table ch-table ch-live"')
    expect(count(html, 'data-testid="chance-now"')).toBe(10)
    expect(html.match(/<td colspan="8">/gi)).toHaveLength(2) // the two cut lines span all eight
    expect(html).toContain('aria-label="Refresh live prices"')
    // before the first answer the cells are blank but for their phone label, and no status line shows
    expect(rowsOf(html)[0]).toContain('data-testid="chance-now"><span class="ch-k" aria-hidden="true">Price now</span></td>')
    expect(html).not.toContain('chance-now-status')

    const plain = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} />)
    expect(plain).not.toContain('Price now')
    expect(plain).not.toContain('Refresh')
    expect(plain.match(/<td colspan="7">/gi)).toHaveLength(2)
  })

  it("no longer shows the model's own list beside the morning", () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} note />)
    expect(html).not.toContain('chance-model-list')
    expect(html).not.toContain('Listed #')
    expect(count(html, 'data-testid="chance-list"')).toBe(1)
  })
})

describe("the first stock's likely high (owner 2026-12-28)", () => {
  it('counts the pre-market move on the first row only', () => {
    // morning(): the model says +9.2% for every stock; the first traded 12.3% up before the open
    const rows = rowsOf(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} />))
    expect(rows[0]).toContain('<span class="num">+10.8%</span>')
    expect(rows[0]).not.toContain('+9.2%')
    expect(rows[1]).toContain('<span class="num">+9.2%</span>')
  })

  it('judges a settled first stock against the number shown', () => {
    // opened at 2.00, high 2.20 (+10%): over the model's +9.2%, under the +10.8% shown
    const picks = morning().map((p) => (p.rank === 1 ? { ...p, status: 'hit' as const, resultPct: 5, open: 2, high: 2.2, close: 2.1 } : p))
    const rows = rowsOf(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} />))
    expect(rows[0]).toContain('Below it')
  })

  it('shows the same number for that stock on the Model top 10 page', () => {
    const picks = morning().map((p) => (p.rank === 1 ? { ...p, modelRank: 1 } : p.rank === 30 ? { ...p, modelRank: 30 } : p))
    const rows = rowsOf(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} order="model" />))
    expect(rows[0]).toContain('Listed #1 of 30')
    expect(rows[0]).toContain('<span class="num">+10.8%</span>')
    expect(rows[1]).toContain('<span class="num">+9.2%</span>')
  })
})

describe('what past mornings showed (owner 2026-12-28)', () => {
  it('stands in its own box between the order line and the newest list, once', () => {
    const html = renderToStaticMarkup(
      <>
        <ChanceList day="2026-12-01" picks={morning()} note />
        <ChanceFold day="2026-11-30" picks={[hit]} />
      </>,
    )
    expect(html.match(/data-testid="chance-study"/g)).toHaveLength(1)
    const box = html.indexOf('data-testid="chance-study"')
    expect(box).toBeGreaterThan(html.indexOf('data-testid="chance-order-line"'))
    expect(box).toBeLessThan(html.indexOf('<table'))
    expect(html).toContain(`<h3 id="chance-study-h">${CHANCE_STUDY.listed.title}</h3>`)
    expect(html).toContain(`<span class="label">${CHANCE_STUDY.listed.label}</span>`)
    for (const line of CHANCE_STUDY.listed.lines) expect(html).toContain(`<li>${esc(line)}</li>`)
    expect(html).not.toContain(esc(CHANCE_STUDY.model.lines[0]))
  })

  it("shows the Model top 10 page's own numbers in the model's order", () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} order="model" />)
    expect(html).toContain(`<span class="label">${CHANCE_STUDY.model.label}</span>`)
    for (const line of CHANCE_STUDY.model.lines) expect(html).toContain(`<li>${esc(line)}</li>`)
    expect(html).not.toContain(esc(CHANCE_STUDY.listed.lines[0]))
  })
})

describe("ChanceList in the model's order (Model top 10)", () => {
  it("shows the model's own top 10 by its rank, each with its place on +5% Chance", () => {
    // morning(): rank r is the model's (31 - r)th, so the model's top 10 are listed #30 down to #21
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} order="model" />)
    const rows = rowsOf(html)
    expect(rows).toHaveLength(10)
    expect(rows[0]).toContain('<td role="cell" class="ch-rk num">1</td>')
    expect(rows[0]).toContain('>ZQE30<')
    expect(rows[0]).toContain('Listed #30 of 30')
    expect(rows[9]).toContain('<td role="cell" class="ch-rk num">10</td>')
    expect(rows[9]).toContain('Listed #21 of 30')
    expect(html).not.toContain('Model #')
    expect(html).toContain(esc(MODEL_TOP_LINE))
    expect(html).not.toContain(esc(PREMARKET_ORDER_LINE))
    // the top 3 and top 5 lines follow the model's places 3 and 5
    expect(count(html, 'class="ch-cut"')).toBe(2)
    expect(html.indexOf('>Top 3<')).toBeGreaterThan(html.indexOf('Listed #28 of 30'))
    expect(html.indexOf('>Top 3<')).toBeLessThan(html.indexOf('Listed #27 of 30'))
  })

  it("on a morning listed in the model's order (no model rank stored), keeps that order and shows no listed place", () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-11-27" picks={[hit, miss, open]} order="model" />)
    expect(rowsOf(html)).toHaveLength(3)
    expect(rowsOf(html)[0]).toContain('>JAGX<')
    expect(html).not.toContain('Listed #')
  })

  it("folds an earlier morning to the model's top 3", () => {
    // listed #1 and #2 missed; the model's top 3 (listed #30, #29, #28) all reached +5%
    const picks = morning().map((p) =>
      p.rank <= 2 ? { ...p, status: 'miss' as const, resultPct: -10 } : p.rank >= 28 ? { ...p, status: 'hit' as const, resultPct: 5 } : p,
    )
    const summary = (order?: 'model') => {
      const html = renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={picks} order={order} />)
      return html.slice(html.indexOf('<summary'), html.indexOf('</summary>'))
    }
    expect(summary('model')).toContain('Top 3: <b>3 of 3</b> reached +5%')
    expect(summary()).toContain('Top 3: <b>0 of 2</b> reached +5%')
  })
})

describe('ChanceFold', () => {
  it('folds an earlier morning to one line: its day, its top 3 (the count stands out) and their total after the spread', () => {
    // a settled hit at rank 4 counts in neither the line nor the total
    const fourth = pick({ id: 5, rank: 4, symbol: 'CTXR', status: 'hit', resultPct: 5, open: 2, high: 2.2, close: 2.1 })
    const html = renderToStaticMarkup(<ChanceFold day="2026-11-30" picks={[hit, miss, open, fourth]} />)
    expect(html).toMatch(/^<details class="ch-fold" data-testid="chance-earlier">/) // closed: no open attribute
    const summary = html.slice(html.indexOf('<summary'), html.indexOf('</summary>'))
    expect(summary).toContain('Monday, Nov 30')
    expect(summary).toContain('Top 3: <b>1 of 2</b> reached +5%')
    // 5 - 2.1 and -10 - 2.1 on US$100 each
    expect(summary).toContain('after the spread')
    expect(summary).toMatch(/class="num loss">−US\$9\.20</)
  })

  it('opens to the same list as the newest morning, with its order line', () => {
    const html = renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={morning()} />)
    const body = html.slice(html.indexOf('</summary>'))
    expect(rowsOf(body)).toHaveLength(10)
    expect(body).toContain(esc(PREMARKET_ORDER_LINE))
    expect(body).toContain('Model #30 of 30')
    expect(count(body, 'class="ch-cut"')).toBe(2)
    expect(body).not.toContain(esc(LIKELY_HIGH_NOTE))
  })

  it('names its table by its day', () => {
    const html = renderToStaticMarkup(<ChanceFold day="2026-11-30" picks={[hit]} />)
    expect(html).toContain('id="chance-2026-11-30-h"')
    expect(html).toContain('aria-labelledby="chance-2026-11-30-h"')
  })

  it('says when none of its top 3 settled, with no total', () => {
    const html = renderToStaticMarkup(<ChanceFold day="2026-11-30" picks={[open, noPrice]} />)
    const summary = html.slice(html.indexOf('<summary'), html.indexOf('</summary>'))
    expect(summary).toContain('Top 3: no settled picks')
    expect(summary).not.toContain('US$')
  })
})

describe('the Best pill (owner 2026-12-15)', () => {
  /** The made-up morning with its #1 made the model's #2, priced +25% before the open: a Best pick. */
  const bestMorning = () => morning().map((p) => (p.rank === 1 ? { ...p, modelRank: 2, premarketMove: 0.25 } : p))
  const pills = (html: string) => html.match(/data-testid="chance-best"/g) ?? []

  it("puts one Best pill beside the #1 when it is in the model's top 5 and was up 20% or more before the open", () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={bestMorning()} />)
    expect(pills(html)).toHaveLength(1)
    expect(html).toMatch(/<a [^>]*>ZQB1<\/a><span [^>]*data-testid="chance-best"[^>]*>Best<\/span>/)
  })
  it('shows no pill when the #1 misses the rule, nor on the Model top 10 page', () => {
    expect(pills(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} />))).toHaveLength(0)
    expect(pills(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={bestMorning()} order="model" />))).toHaveLength(0)
  })
  it("marks an earlier morning's Best pick on its folded line and in its table", () => {
    const html = renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={bestMorning()} />)
    expect(pills(html)).toHaveLength(1)
    expect(html).toMatch(/data-testid="chance-fold-best"[^>]*>Best ZQB1</)
    expect(renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={morning()} />)).not.toContain('chance-fold-best')
  })
})

describe('the Strong pill (owner 2026-12-15)', () => {
  /** The made-up morning with #3 the model's #4 at +30% and #5 the model's #9 at +21%: two Strong stocks. */
  const STRONG: Record<number, Partial<ChancePick>> = { 3: { modelRank: 4, premarketMove: 0.3 }, 5: { modelRank: 9, premarketMove: 0.21 } }
  const strongMorning = (extra: Record<number, Partial<ChancePick>> = {}) =>
    morning().map((p) => ({ ...p, ...STRONG[p.rank], ...extra[p.rank] }))
  const pills = (html: string) => html.match(/data-testid="chance-strong"/g) ?? []

  it("puts a Strong pill beside every stock in the model's top 10 that was up 20% or more before the open", () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={strongMorning()} />)
    expect(pills(html)).toHaveLength(2)
    expect(html).toMatch(/<a [^>]*>ZQD3<\/a><span [^>]*data-testid="chance-strong"[^>]*>Strong<\/span>/)
    expect(html).toMatch(/<a [^>]*>ZQF5<\/a><span [^>]*data-testid="chance-strong"[^>]*>Strong<\/span>/)
  })
  it('shows only Best on a Best stock, none on a plain morning, and none on the Model top 10 page', () => {
    const withBest = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={strongMorning({ 1: { modelRank: 2, premarketMove: 0.4 } })} />)
    expect(pills(withBest)).toHaveLength(2)
    expect(withBest).toMatch(/<a [^>]*>ZQB1<\/a><span [^>]*data-testid="chance-best"[^>]*>Best<\/span>/)
    expect(pills(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} />))).toHaveLength(0)
    expect(pills(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={strongMorning()} order="model" />))).toHaveLength(0)
  })
  it("names an earlier morning's Strong stocks other than Best on its folded line", () => {
    const html = renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={strongMorning({ 1: { modelRank: 2, premarketMove: 0.4 } })} />)
    expect(html).toMatch(/data-testid="chance-fold-best"[^>]*>Best ZQB1</)
    expect(html).toMatch(/data-testid="chance-fold-strong"[^>]*>Strong ZQD3 ZQF5</)
    expect(renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={morning()} />)).not.toContain('chance-fold-strong')
  })
})

describe('the Runner pill (owner 2026-12-22)', () => {
  /** A 30-pick morning where the model's #2 (listed #29) rose 111% the day before, its #3 (listed #28) 39%, and its #5
   * (listed #26) 80%; every other pick rose 15.3%. */
  const runnerMorning = () =>
    morning().map((p) =>
      p.modelRank === 2 ? { ...p, prevChange: 1.11 } : p.modelRank === 3 ? { ...p, prevChange: 0.39 } : p.modelRank === 5 ? { ...p, prevChange: 0.8 } : p,
    )
  const pills = (html: string) => html.match(/data-testid="chance-runner"/g) ?? []

  it("puts a Runner pill beside each stock in the model's top 3 that was up 40% or more the day before, on the Model top 10 page", () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={runnerMorning()} order="model" />)
    expect(pills(html)).toHaveLength(1)
    expect(html).toMatch(/<a [^>]*>ZQD29<\/a><span [^>]*data-testid="chance-runner"[^>]*>Runner<\/span>/)
    expect(html).toContain(`title="${esc(RUNNER_LINE)}"`)
  })
  it('shows none on +5% Chance, and none on a morning without a 40% riser', () => {
    expect(pills(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={runnerMorning()} />))).toHaveLength(0)
    expect(pills(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} order="model" />))).toHaveLength(0)
  })
  it("marks an earlier morning's Runner stocks in its opened table on the Model top 10 page", () => {
    const html = renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={runnerMorning()} order="model" />)
    expect(pills(html)).toHaveLength(1)
  })
  it('shows one Runner a morning: of two, the one without SEC news, else the better model place', () => {
    // the model's #1 (listed #30, ZQE30) also rose 70%: two Runners, #1 and #2
    const two = (news: Record<number, boolean | null>) =>
      runnerMorning().map((p) => (p.modelRank === 1 ? { ...p, prevChange: 0.7 } : p)).map((p) => ({ ...p, secNews: news[p.modelRank ?? 0] ?? null }))
    const runnerAfter = (symbol: string) => new RegExp(`<a [^>]*>${symbol}</a><span [^>]*data-testid="chance-runner"`)
    const noNews = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={two({ 1: true, 2: false })} order="model" />)
    expect(pills(noNews)).toHaveLength(1)
    expect(noNews).toMatch(runnerAfter('ZQD29'))
    const unread = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={two({})} order="model" />)
    expect(pills(unread)).toHaveLength(1)
    expect(unread).toMatch(runnerAfter('ZQE30'))
  })
})

describe('the Short surge pill (2026-12-19)', () => {
  /** The made-up morning with short-sale readings: #2 at +0.20 (ZQC2), #3 just at the bar (+0.123, ZQD3), #1 just
   * under it (+0.122) and #5 at +0.20 but below the top 3 (ZQF5). */
  const DEV: Record<number, number> = { 1: 0.122, 2: 0.2, 3: 0.123, 5: 0.2 }
  const surgeMorning = (extra: Record<number, Partial<ChancePick>> = {}) =>
    morning().map((p) => ({ ...p, shortDev: DEV[p.rank] ?? null, ...extra[p.rank] }))
  const pills = (html: string) => html.match(/data-testid="chance-short-surge"/g) ?? []
  const pillAfter = (symbol: string, before = '') =>
    new RegExp(`<a [^>]*>${symbol}</a>${before}<span [^>]*data-testid="chance-short-surge"[^>]*>Short surge</span>`)

  it('puts a Short surge pill beside each top-3 stock 12.3 points or more above its short-sale average, its tooltip saying what it is', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={surgeMorning()} />)
    expect(pills(html)).toHaveLength(2)
    expect(html).toMatch(pillAfter('ZQC2'))
    expect(html).toMatch(pillAfter('ZQD3'))
    expect(html).not.toMatch(pillAfter('ZQB1')) // just under the bar
    expect(html).not.toMatch(pillAfter('ZQF5')) // ranked 5th
    expect(html).toContain(`class="chip ch-surge" title="${esc(SHORT_SURGE_LINE)}" data-testid="chance-short-surge"`)
  })

  it('sits beside a Best or a Strong pill on the same stock', () => {
    // #1 the model's #2 at +40% (Best), #3 the model's #4 at +30% (Strong), both with a reading of +0.20
    const picks = surgeMorning({ 1: { modelRank: 2, premarketMove: 0.4, shortDev: 0.2 }, 3: { modelRank: 4, premarketMove: 0.3, shortDev: 0.2 } })
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={picks} />)
    expect(pills(html)).toHaveLength(3)
    expect(html).toMatch(pillAfter('ZQB1', '<span [^>]*data-testid="chance-best"[^>]*>Best</span>'))
    expect(html).toMatch(pillAfter('ZQD3', '<span [^>]*data-testid="chance-strong"[^>]*>Strong</span>'))
    expect(html).toMatch(pillAfter('ZQC2'))
  })

  it("shows none without a reading, on a morning in the model's order, or on the Model top 10 page", () => {
    expect(pills(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} />))).toHaveLength(0)
    // a fallback morning (fewer than 80% answered, ranked by the model) with every stock far above its average
    const fallback = morning(23).map((p) => ({ ...p, rank: p.modelRank ?? p.rank, shortDev: 0.3 }))
    expect(pills(renderToStaticMarkup(<ChanceList day="2026-12-01" picks={fallback} />))).toHaveLength(0)
    // on Model top 10 the listed #2 is the model's #1 (shown first) and still carries no pill
    const swapped = surgeMorning({ 2: { modelRank: 1 }, 30: { modelRank: 29 } })
    const model = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={swapped} order="model" />)
    expect(rowsOf(model)[0]).toContain('>ZQC2<')
    expect(pills(model)).toHaveLength(0)
  })

  it("marks an earlier morning's Short surge stocks in its opened table", () => {
    const html = renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={surgeMorning()} />)
    expect(pills(html.slice(html.indexOf('</summary>')))).toHaveLength(2)
  })
})

describe('the Heavy volume and Wide range pills (2026-12-19)', () => {
  /** The made-up morning with readings: #1 has both, #2 Heavy volume only (range just under the bar), #3 Wide range
   * only (ratio just under the bar), #5 both but below the top 3. */
  const READ: Record<number, Partial<ChancePick>> = {
    1: { volRatio: 5, pmRange: 0.4 },
    2: { volRatio: 3.54, pmRange: 0.2679 },
    3: { volRatio: 3.5399, pmRange: 0.268 },
    5: { volRatio: 5, pmRange: 0.4 },
  }
  const readMorning = (extra: Record<number, Partial<ChancePick>> = {}) => morning().map((p) => ({ ...p, ...READ[p.rank], ...extra[p.rank] }))
  const heavy = (html: string) => html.match(/data-testid="chance-heavy-volume"/g) ?? []
  const wide = (html: string) => html.match(/data-testid="chance-wide-range"/g) ?? []
  const heavyPill = '<span [^>]*data-testid="chance-heavy-volume"[^>]*>Heavy volume</span>'
  const widePill = '<span [^>]*data-testid="chance-wide-range"[^>]*>Wide range</span>'
  const surgePill = '<span [^>]*data-testid="chance-short-surge"[^>]*>Short surge</span>'
  const after = (symbol: string, pills: string) => new RegExp(`<a [^>]*>${symbol}</a>${pills}`)

  it('puts each pill beside the top-3 stocks at or over its bar, their tooltips saying what they are', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={readMorning()} />)
    expect(heavy(html)).toHaveLength(2)
    expect(wide(html)).toHaveLength(2)
    expect(html).toMatch(after('ZQB1', heavyPill + widePill))
    expect(html).toMatch(after('ZQC2', `${heavyPill}(?!<span [^>]*chance-wide-range)`))
    expect(html).toMatch(after('ZQD3', widePill))
    expect(rowsOf(html)[4]).not.toContain('chance-heavy-volume') // ranked 5th
    expect(rowsOf(html)[4]).not.toContain('chance-wide-range')
    expect(html).toContain(`class="chip ch-heavy" title="${esc(HEAVY_VOLUME_LINE)}" data-testid="chance-heavy-volume"`)
    expect(html).toContain(`class="chip ch-wide" title="${esc(WIDE_RANGE_LINE)}" data-testid="chance-wide-range"`)
  })

  it('sits after Short surge when several hold, in the order Short surge, Heavy volume, Wide range', () => {
    const html = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={readMorning({ 1: { shortDev: 0.2 } })} />)
    expect(html).toMatch(after('ZQB1', surgePill + heavyPill + widePill))
  })

  it("shows neither without readings, on a morning in the model's order, or on the Model top 10 page", () => {
    const plain = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={morning()} />)
    expect(heavy(plain)).toHaveLength(0)
    expect(wide(plain)).toHaveLength(0)
    const fallback = morning(23).map((p) => ({ ...p, rank: p.modelRank ?? p.rank, volRatio: 9, pmRange: 0.9 }))
    const fell = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={fallback} />)
    expect(heavy(fell)).toHaveLength(0)
    expect(wide(fell)).toHaveLength(0)
    const model = renderToStaticMarkup(<ChanceList day="2026-12-01" picks={readMorning({ 1: { modelRank: 1 }, 30: { modelRank: 30 } })} order="model" />)
    expect(heavy(model)).toHaveLength(0)
    expect(wide(model)).toHaveLength(0)
  })

  it("marks an earlier morning's stocks in its opened table", () => {
    const html = renderToStaticMarkup(<ChanceFold day="2026-12-01" picks={readMorning()} />)
    const body = html.slice(html.indexOf('</summary>'))
    expect(heavy(body)).toHaveLength(2)
    expect(wide(body)).toHaveLength(2)
  })
})

describe('the Breaking out pill (owner 2026-12-21)', () => {
  const day = '2026-12-21'
  const quote = (over: Partial<NowQuote> = {}): NowQuote => ({ price: 1.4, dayHigh: 1.5, open: 1.0, at: '2026-12-21T16:00:00Z', ...over })
  const now = (quotes: Record<string, NowQuote>, asked: string[] = Object.keys(quotes)): NowPrices => ({ quotes, asked: new Set(asked), day })
  const breakout = { price: 1.22, at: '2026-12-21T15:15:00Z' } // 10:15 AM New York
  const pill = (node: React.ReactNode) => renderToStaticMarkup(<div>{node}</div>)

  it('says when the stock broke out and at what price, its tooltip saying what a breakout is', () => {
    const html = pill(<BreakoutPill symbol="CSAI" now={now({ CSAI: quote({ breakout }) })} />)
    expect(html).toContain('class="chip ch-breakout"')
    expect(html).toContain('data-testid="chance-breakout"')
    expect(html).toContain('>Breaking out 10:15 · US$1.22</span>')
    expect(html).toContain(`title="${esc(BREAKOUT_LINE)}"`)
  })

  it('shows nothing before live prices, for a stock not asked, without a breakout, or on a quote from before the list day', () => {
    expect(pill(<BreakoutPill symbol="CSAI" now={null} />)).toBe('<div></div>')
    expect(pill(<BreakoutPill symbol="CSAI" now={now({ CSAI: quote({ breakout }) }, [])} />)).toBe('<div></div>')
    expect(pill(<BreakoutPill symbol="CSAI" now={now({ CSAI: quote() })} />)).toBe('<div></div>')
    const stale = quote({ breakout, at: '2026-12-18T21:00:00Z' })
    expect(pill(<BreakoutPill symbol="CSAI" now={now({ CSAI: stale })} />)).toBe('<div></div>')
  })

  it('says in its tooltip how often it led anywhere, that half the list breaks out, and that it is past days', () => {
    expect(BREAKOUT_LINE).toContain('19%')
    expect(BREAKOUT_LINE).toContain('half')
    expect(BREAKOUT_LINE).toMatch(/Past days, not a forecast\.$/)
  })
})
