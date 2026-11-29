import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { VerdictList } from './VerdictList'
import type { VerdictView } from '@/lib/data/picks'

const CHECK = { rel21: -0.036, rel63: -0.0832, beat21: 0.35, beatAll21: 0.45 }
const RANK = 'Bottom 1% of the model’s ranking of 3,712 US stocks.'
const CHECK_SENTENCE =
  'In testing, stocks flagged this way trailed the average US stock by 3.6% over a month and 8.3% over three months, ' +
  'and 35% of them beat the S&amp;P 500 (all stocks: 45%).'

const rankAvoid: VerdictView = {
  symbol: 'AKAN',
  assetType: 'stock',
  market: 'US',
  verdict: 'avoid',
  reasons: ['model rank: bottom 1% of 3,712 US stocks'],
  details: { rule: 'rank', pct: 0.004, scored: 3712, market_picks_enabled: false },
  held: null,
}
const buy: VerdictView = {
  symbol: 'AAPL',
  assetType: 'stock',
  market: 'US',
  verdict: 'buy',
  reasons: ['P(beat SPY) 0.64 over 10 trading days'],
  details: { style: 'swing', horizon_days: 10, exit_by: '2026-10-30', rank: 1 },
  held: null,
}

describe('VerdictList', () => {
  it("gives a rank Avoid the rank sentence first, then the latest check's numbers", () => {
    const html = renderToStaticMarkup(<VerdictList verdicts={[rankAvoid, buy]} check={CHECK} />)
    expect(html).toContain('>Avoid</span>')
    expect(html).toContain(`${RANK} ${CHECK_SENTENCE}`)
    expect(html).not.toContain('Model rank: bottom 1%')
    // other verdicts keep the short form
    expect(html).toContain('Swing · ~10 trading days · exit by Oct 30 · 64%')
  })

  it('gives the rank sentence alone when no check is stored', () => {
    const html = renderToStaticMarkup(<VerdictList verdicts={[rankAvoid]} check={null} />)
    expect(html).toContain(`<span class="sub">${RANK}</span>`)
  })
})
