import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Premarket, PriceNow, dayTitle, type NowPrices } from './ListCells'
import type { NowQuote } from '@/lib/spikes-now'

const at = '2026-12-03T15:00:00Z' // 10:00 AM New York on the list's day
const quote = (over: Partial<NowQuote> = {}): NowQuote => ({ price: 2.5, dayHigh: 3.1, open: 2.2, at, ...over })
const now = (quotes: Record<string, NowQuote>, asked: string[] = Object.keys(quotes)): NowPrices => ({
  quotes,
  asked: new Set(asked),
  day: '2026-12-03',
})
const html = (node: React.ReactNode) => renderToStaticMarkup(<div>{node}</div>)

describe('PriceNow', () => {
  it('shows the live price over its change since the open, coloured', () => {
    const up = html(<PriceNow symbol="ZS1" now={now({ ZS1: quote() })} />)
    expect(up).toBe(
      '<div><span class="num">US$2.50</span><div class="sub num gain" title="Since today&#x27;s 9:30 AM open">+13.6% since open</div></div>',
    )
    expect(html(<PriceNow symbol="ZS1" now={now({ ZS1: quote({ open: 2.8 }) })} />)).toContain('class="sub num loss"')
    expect(html(<PriceNow symbol="ZS1" now={now({ ZS1: quote({ open: 2.5 }) })} />)).toContain('class="sub num" title')
  })

  it('shows only the price when Yahoo gave no open', () => {
    expect(html(<PriceNow symbol="ZS1" now={now({ ZS1: quote({ open: null }) })} />)).toBe('<div><span class="num">US$2.50</span></div>')
  })

  it('is blank for a stock not asked, says when Yahoo had no price, and when it has not traded on the list day', () => {
    expect(html(<PriceNow symbol="ZS1" now={now({}, [])} />)).toBe('<div></div>')
    expect(html(<PriceNow symbol="ZS1" now={now({}, ['ZS1'])} />)).toContain('No live price')
    // before the 9:30 AM open Yahoo still shows the last session's close: Dec 2 at 4:00 PM New York
    const stale = html(<PriceNow symbol="ZS1" now={now({ ZS1: quote({ at: '2026-12-02T21:00:00Z' }) })} />)
    expect(stale).toContain('No trades yet today')
    expect(stale).not.toContain('US$2.50')
  })
})

describe('Premarket', () => {
  const reading = { premarketStatus: 'priced' as const, premarketMove: 0.123, premarketPrice: 1.71, premarketAt: '2026-12-01T13:25:00Z' }

  it('shows the move, coloured, over its price and time', () => {
    expect(html(<Premarket p={reading} />)).toBe(
      '<div><span class="num ch-move gain">+12.3%</span><div class="sub num">US$1.71 · 8:25 AM</div></div>',
    )
  })

  it('says why there is no move, and dashes a row from before the reading', () => {
    expect(html(<Premarket p={{ ...reading, premarketStatus: 'no_trades' }} />)).toBe(
      '<div><span class="sub ch-none">No trades</span><div class="sub">before the open</div></div>',
    )
    const dash = html(<Premarket p={{ ...reading, premarketStatus: null }} />)
    expect(dash).toContain('<span aria-hidden="true">—</span><span class="sr-only">No reading</span>')
  })
})

describe('dayTitle', () => {
  it('names the weekday and the date', () => {
    expect(dayTitle('2026-12-04')).toBe('Friday, Dec 4')
  })
})
