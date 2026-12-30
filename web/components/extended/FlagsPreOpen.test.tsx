import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PRE_OPEN_LINE, type FlagNight, type FlagRow } from '@/lib/afterhours-flags'
import type { NowQuote, NowResult } from '@/lib/spikes-now'
import type { FlagsAnswer } from './FlagsList'

/** The last answer the page has (a server render never asks). */
const last = vi.hoisted((): { result: NowResult | null } => ({ result: null }))
vi.mock('@/components/useLiveNow', () => ({
  useLiveNow: (refresh: unknown) => ({ live: refresh !== undefined, result: last.result, pending: false, ask: () => {}, quotes: {}, asked: new Set() }),
}))
const { FlagsNewest } = await import('./FlagsList')

/** `hhmm` on New York's clock on `day`, in December (EST, UTC-5), as ISO. */
const iso = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00-05:00`).toISOString()

const night: FlagNight = {
  night: '2026-12-07',
  resultDay: '2026-12-08',
  closeAt: '2026-12-07T21:00:00Z',
  builds: 87,
  firstCutoff: '2026-12-07T21:05:00Z',
  lastCutoff: '2026-12-08T12:06:00Z',
  universe: 5584,
  answered: 5412,
  inBand: 2210,
  flagged: 1,
  droppedSplit: 0,
  partial: false,
  alpaca: true,
  settledAt: null,
}

/** ZF1: closed at US$1.25, flagged at 4:36 PM at US$1.42 (+13.6%), open. */
const row = (over: Partial<FlagRow> = {}): FlagRow => ({
  night: '2026-12-07',
  symbol: 'ZF1',
  name: 'Zf One Corp',
  base: 1.25,
  metAt: '2026-12-07T21:35:00Z',
  listedAt: '2026-12-07T21:36:20Z',
  listedPrice: 1.42,
  listedMove: 1.42 / 1.25 - 1,
  sipListedPrice: null,
  dollarsByFlag: 310_000,
  status: 'open',
  highChange: null,
  highAt: null,
  endChange: null,
  pullback: null,
  ahRange: null,
  price8pm: null,
  sharesOut: null,
  rsplit60: null,
  high8pm: null,
  end925: null,
  dayOpen: null,
  dayHigh: null,
  dayHighAt: null,
  dayClose: null,
  ...over,
})

const refresh = async (): Promise<NowResult> => ({ ok: true, message: '', quotes: {}, at: 0, updates: null, next: null })

/** An answer at `at` with ZF1 at US$1.675 (+34.0% over the close, +18.0% from the flag price) a minute before it. */
function answered(at: string, over: Partial<FlagsAnswer> = {}, quote: Partial<NowQuote> = {}) {
  const trade: NowQuote = { price: 1.675, dayHigh: null, open: null, at: new Date(Date.parse(at) - 60_000).toISOString(), ...quote }
  const answer: FlagsAnswer = { ok: true, message: 'ok', quotes: { ZF1: trade }, at: Date.parse(at), updates: 'minute', next: 60_000, asked: ['ZF1'], ...over }
  last.result = answer
}

const html = (r: FlagRow = row()) => renderToStaticMarkup(<FlagsNewest night={night} rows={[r]} refresh={refresh} />)
const text = (markup: string) => markup.replace(/<[^>]+>/g, '')
const nowCell = (markup: string) => markup.match(/data-testid="fl-now">(.*?)<\/td>/)?.[1] ?? ''

describe('the live reading before the open (2026-12-29)', () => {
  beforeEach(() => {
    last.result = null
  })

  it('marks a live flag at 9:10 AM on the result day and says how far it is over the close, under its change since the flag', () => {
    answered(iso('2026-12-08', '09:10'))
    const page = html()
    expect(text(nowCell(page))).toBe('Price nowUS$1.68+18.0%+34.0% from the close')
    expect(nowCell(page)).toMatch(/<div class="sub num[^"]*" title="The latest trade against the 4:00 PM close" data-testid="fl-now-close">/)
    expect(page).toContain(`<span class="chip fl-preopen" title="${PRE_OPEN_LINE}" data-testid="fl-pre-open">Pre-market +30%</span>`)
  })

  it('shows the line without the pill under +30%', () => {
    answered(iso('2026-12-08', '09:10'), {}, { price: 1.6 }) // +28.0% over the close
    const page = html()
    expect(text(nowCell(page))).toContain('+28.0% from the close')
    expect(page).not.toContain('fl-pre-open')
  })

  it('shows neither at 8:50 AM, at 9:30 AM or the night before', () => {
    for (const at of [iso('2026-12-08', '08:50'), iso('2026-12-08', '09:30'), iso('2026-12-07', '17:10')]) {
      answered(at)
      const page = html()
      expect(text(nowCell(page))).toBe('Price nowUS$1.68+18.0%')
      expect(page).not.toContain('fl-pre-open')
    }
  })

  it('shows neither from an overnight trade, or from prices kept when an answer failed', () => {
    const at = iso('2026-12-08', '09:10')
    answered(at, {}, { overnight: true, at: iso('2026-12-08', '03:50') })
    expect(html()).not.toMatch(/fl-pre-open|fl-now-close/)
    answered(at, { ok: false, asked: undefined })
    expect(text(nowCell(html()))).toBe('Price nowUS$1.68+18.0%')
    expect(html()).not.toMatch(/fl-pre-open|fl-now-close/)
  })

  it('stays over the close as a split left it, before the line that names the split', () => {
    // a 1-for-20 that morning: US$30 is +20.0% over US$25 (20 x US$1.25), not 24 times it
    answered(iso('2026-12-08', '09:10'), {}, { price: 30, split: { day: '2026-12-08', numerator: 1, denominator: 20 } })
    const page = html()
    expect(text(nowCell(page))).toBe('Price nowUS$30.00+5.6%+20.0% from the close' + 'after a 1-for-20 split')
    expect(page).not.toContain('fl-pre-open')
  })

  it('never marks a split or a no-price flag from its Price now', () => {
    answered(iso('2026-12-08', '09:10'))
    for (const status of ['void', 'no_price'] as const) {
      const rows = [row({ status }), row({ symbol: 'ZF2' })] // one still open, so Price now shows
      const page = renderToStaticMarkup(<FlagsNewest night={night} rows={rows} refresh={refresh} />)
      expect(page).toContain('data-testid="fl-now"')
      expect(page).not.toMatch(/fl-pre-open|fl-now-close/)
    }
  })
})
