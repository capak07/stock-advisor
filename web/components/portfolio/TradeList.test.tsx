import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { FxRates } from '@/lib/portfolio/lookup'
import { countTrades, NO_SPLITS, type StockSplits } from '@/lib/portfolio/splits'
import { tradeList } from '@/lib/portfolio/trade-list'
import type { RecordedTrade } from '@/lib/portfolio/types'
import { TradeList } from './TradeList'

vi.mock('@/app/(app)/splits', () => ({ correctCount: vi.fn(), clearCount: vi.fn() }))
vi.mock('@/app/(app)/trades', () => ({ addBuy: vi.fn(), addSell: vi.fn(), updateTrade: vi.fn(), deleteTrade: vi.fn() }))
vi.mock('@/app/(app)/import', () => ({}))

const FX = new FxRates([{ day: '2026-01-02', usdCad: 1.4 }])
const SPLIT: StockSplits = { splits: [{ symbol: 'XYZ', day: '2026-01-12', ratio: 0.05, counted: true }], counts: [] }
const trade = (over: Partial<RecordedTrade>): RecordedTrade => ({
  id: 1,
  side: 'buy',
  account: 'tfsa',
  symbol: 'XYZ',
  assetType: 'stock',
  qty: 110,
  price: 0.5,
  currency: 'USD',
  fxRateCad: 1.4,
  day: '2026-01-05',
  notes: null,
  ...over,
})
const render = (typed: RecordedTrade[], splits: StockSplits) =>
  renderToStaticMarkup(
    <TradeList lines={tradeList(typed, splits, FX)} events={countTrades(typed, splits).events} rates={[]} splits={splits.splits} today="2026-02-02" />,
  )

describe('TradeList', () => {
  it('keeps a trade from before a split as typed, with what it counts as in small print', () => {
    const html = render([trade({}), trade({ id: 2, qty: 4, price: 9, day: '2026-01-20' })], SPLIT)
    const [, , after, split, before] = html.split('<tr')
    expect(after).toContain('US$9.00')
    expect(after).not.toContain('counts as')
    expect(split).toContain('1-for-20 split on Jan 12: 110 shares became 5.5.')
    expect(split).toContain('Jan 12, 2026')
    expect(split).toContain('TFSA')
    expect(split).toContain('Correct the count')
    expect(before).toContain('US$0.5000')
    expect(before).toContain('counts as 5.5 @ US$10.00')
  })

  it('counts only the trades as recorded', () => {
    expect(render([trade({})], SPLIT)).toContain('1 recorded · newest first')
    expect(render([trade({})], NO_SPLITS)).not.toContain('split')
  })
})
