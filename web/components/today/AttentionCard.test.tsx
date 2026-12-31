import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AttentionCard } from './AttentionCard'
import type { ActionKind, HoldingAction } from '@/lib/portfolio/actions'
import type { HoldingRow } from '@/lib/portfolio/view'

const holding = (symbol: string, kind: ActionKind, reasons: string[], gainPct: number, review = false): HoldingRow => ({
  key: `tfsa:stock:${symbol}`,
  account: 'tfsa',
  symbol,
  name: null,
  market: 'TSX',
  valueCad: 100,
  gainCad: gainPct,
  gainPct,
  action: { account: 'tfsa', symbol, assetType: 'stock', action: kind, review, reasons, warnings: [] } as unknown as HoldingAction,
  notes: [],
  priceMove: null,
  today: null, splits: [],
})

describe('AttentionCard', () => {
  it('says nothing needs attention when nothing does (Review Focus 1)', () => {
    const html = renderToStaticMarkup(<AttentionCard items={[]} onHold={0} warnings={[]} asOf={null} check={null} />)
    expect(html).toContain('Nothing needs your attention')
    expect(html).not.toContain('on Hold')
  })

  it('shows each item with its chip, symbol, reason and P/L, then the Holds and the warnings', () => {
    const html = renderToStaticMarkup(
      <AttentionCard
        items={[holding('SHOP.TO', 'sell', ['closed below its stop'], -6.1), holding('T.TO', 'hold', ['steady', 'takeover bid'], 31.8, true)]}
        onHold={5}
        warnings={[{ title: 'TFSA round trips', detail: 'TFSA: 4 round trips this year.' }]}
        asOf="Fri 3:15 PM"
        check={null}
      />,
    )
    expect(html).toContain('chip sell')
    expect(html).toContain('SHOP.TO')
    expect(html).toContain('Closed below its stop')
    expect(html).toContain('−6.1%')
    expect(html).toContain('chip review')
    expect(html).toContain('Takeover bid')
    expect(html).toContain('5 more on Hold')
    expect(html).toContain('href="/portfolio"')
    expect(html).toContain('TFSA: 4 round trips this year.')
    expect(html).not.toContain('Nothing needs your attention')
  })

  it("gives a Sell for the model rank the rank sentence, then the latest check's numbers", () => {
    const check = { rel21: -0.036, rel63: -0.0832, beat21: 0.35, beatAll21: 0.45 }
    const html = renderToStaticMarkup(
      <AttentionCard
        items={[{ ...holding('AKAN', 'sell', ['model rank: bottom 1% of 3,651 US stocks'], -12.4), market: 'US' }]}
        onHold={0}
        warnings={[]}
        asOf={null}
        check={check}
      />,
    )
    const rank = 'Bottom 1% of the model’s ranking of 3,651 US stocks.'
    const tested =
      'In testing, stocks flagged this way trailed the average US stock by 3.6% over a month and 8.3% over three months, ' +
      'and 35% of them beat the S&amp;P 500 (all stocks: 45%).'
    // `wrap`: the reason wraps on screen rather than ending in an ellipsis (pinned in e2e/today.spec.ts)
    expect(html).toContain(`<div class="name wrap">${rank} ${tested}</div>`)
  })

  it('shows the warnings even when nothing needs action', () => {
    const html = renderToStaticMarkup(
      <AttentionCard items={[]} onHold={2} warnings={[{ title: 'A trade was left out', detail: 'A sell of 5 X has no buy.' }]} asOf={null} check={null} />,
    )
    expect(html).toContain('Nothing needs your attention')
    expect(html).toContain('2 on Hold')
    expect(html).toContain('A sell of 5 X has no buy.')
  })
})
