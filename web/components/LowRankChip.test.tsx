import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LowRankChip } from './LowRankChip'

const CHECK = { rel21: -0.036, rel63: -0.0832, beat21: 0.35, beatAll21: 0.45 }

const text = (html: string) => html.replace(/<[^>]+>/g, '')
const title = (html: string) => /title="([^"]*)"/.exec(html)?.[1] ?? ''

describe('LowRankChip', () => {
  it('shows an avoid flag as the strong badge, with the rank and the check as its explanation', () => {
    const html = renderToStaticMarkup(<LowRankChip flag={{ pct: 0.004, scored: 3651, avoid: true }} check={CHECK} />)
    expect(html).toContain('class="chip rank-avoid"')
    expect(text(html)).toBe('Model rank: bottom 1%')
    expect(title(html).startsWith('Bottom 1% of the model’s ranking of 3,651 US stocks. In testing,')).toBe(true)
    expect(html).toContain('aria-label="Model rank: bottom 1%. Bottom 1% of the model’s ranking')
  })

  it('shows a low flag as the Low model rank badge', () => {
    const html = renderToStaticMarkup(<LowRankChip flag={{ pct: 0.08, scored: 3651, avoid: false }} />)
    expect(html).toContain('class="chip low-rank"')
    expect(text(html)).toBe('Low model rank')
    expect(title(html)).toContain('Bottom 10% of the model’s ranking of 3,651 US stocks')
  })
})
