import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { TickerForecast } from '@/lib/data/ticker'
import type { AvoidCheck, RankFlag } from '@/lib/low-rank'
import type { Verdict } from '@/lib/verdicts'
import { ForecastProvider } from './ForecastCard'
import { OutlookCard, PhoneOutlook } from './OutlookCard'

const forecast = (over: Partial<TickerForecast> = {}): TickerForecast => ({
  benchmark: 'SPY',
  span: 'trading days',
  horizons: [
    { horizon: 5, q10: -0.03, q50: 0.002, q90: 0.034, pBeat: 0.506 },
    { horizon: 21, q10: -0.09, q50: 0.005, q90: 0.104, pBeat: 0.52 },
    { horizon: 63, q10: -0.16, q50: 0.019, q90: 0.222, pBeat: 0.53 },
  ],
  advice: null,
  pastPicks: [],
  ...over,
})

const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'")

const render = (
  f: TickerForecast | null,
  {
    verdict = null,
    judgedAt = null,
    start = 21,
    coin = false,
    rank,
    check,
  }: {
    verdict?: Verdict | null
    judgedAt?: number | null
    start?: number
    coin?: boolean
    rank?: RankFlag
    check?: AvoidCheck | null
  } = {},
) =>
  renderToStaticMarkup(
    <ForecastProvider forecast={f} initialHorizon={start}>
      <PhoneOutlook
        verdict={verdict}
        judgedAt={judgedAt}
        coin={coin}
        avoid={rank?.avoid === true && verdict !== 'buy' ? rank : null}
        check={check}
      />
      <OutlookCard
        verdict={verdict}
        judgedAt={judgedAt}
        price={364.18}
        currency="USD"
        coin={coin}
        rank={rank}
        check={check}
        emptyText="No forecast yet."
      />
    </ForecastProvider>,
  )

const FLAG = { pct: 0.004, scored: 3651, avoid: true }
const CHECK = { rel21: -0.036, rel63: -0.0832, beat21: 0.35, beatAll21: 0.45 }

describe('OutlookCard', () => {
  it('reads a Hold or no verdict as no clear edge in words, with the chance as a number', () => {
    for (const verdict of ['hold', null] as const) {
      const out = text(render(forecast(), { verdict }))
      expect(out).toContain('No clear edge')
      expect(out).toContain('52%chance to beat the market over 21 trading days')
      expect(out).toContain('A coin flip is 50%. Picks need 58%.')
      expect(out).toContain('Likely range at 21 trading days')
      expect(out).not.toMatch(/[▲▼↑↓]/) // no big arrows
    }
  })

  it('names a Buy or an Avoid, at the selected horizon', () => {
    expect(text(render(forecast(), { verdict: 'buy', judgedAt: 21 }))).toContain('Buy')
    const avoid = text(render(forecast(), { verdict: 'avoid', judgedAt: 63, start: 63 }))
    expect(avoid).toContain('Avoid')
    expect(avoid).toContain('53%chance to beat the market over 63 trading days')
    expect(avoid).not.toContain('The verdict is for')
  })

  it('says which horizon the verdict is for when another is shown', () => {
    expect(text(render(forecast(), { verdict: 'avoid', judgedAt: 63, start: 21 }))).toContain('The verdict is for 63 trading days.')
  })

  it('shows the likely range as prices from the last price, with each percent', () => {
    const out = text(render(forecast()))
    expect(out).toContain('Low (q10)US$331.40−9.0%')
    expect(out).toContain('MedianUS$366.00+0.5%')
    expect(out).toContain('High (q90)US$402.05+10.4%')
    expect(out).toContain('The circle is the last price, US$364.18. If SPY is flat')
  })

  it('lists only the forecast horizons in the control, the selected one first chosen', () => {
    const html = render(forecast({ horizons: forecast().horizons.slice(1) }), { start: 63 })
    expect(html).toContain('aria-label="Forecast horizon in trading days"')
    expect(html.match(/role="tab"/g)).toHaveLength(2)
    expect(html).toMatch(/aria-selected="true"[^>]*>63d</)
  })

  it('compares a coin with its benchmark and leaves out the picks bar', () => {
    const out = text(render(forecast({ benchmark: 'BTC', span: 'days' }), { coin: true }))
    expect(out).toContain('52%chance to beat BTC over 21 days')
    expect(out).toContain('A coin flip is 50%.')
    expect(out).not.toContain('Picks need')
  })

  it('puts the outlook in one line for a phone', () => {
    expect(text(render(forecast(), { verdict: 'hold' }))).toContain('Outlook (21 trading days): no clear edge. 52% chance to beat the market.')
    expect(text(render(forecast(), { verdict: 'avoid', judgedAt: 63, start: 63 }))).toContain(
      'Outlook (63 trading days): Avoid. 53% chance to beat the market.',
    )
  })

  it("pairs the phone line's verdict with the horizon it was judged at, not the selected one", () => {
    const out = text(render(forecast(), { verdict: 'avoid', judgedAt: 63, start: 21 }))
    expect(out).toContain('Outlook (63 trading days): Avoid. 52% chance to beat the market over 21 trading days.')
    expect(out).not.toContain('Outlook (21 trading days)')
    // without a verdict there is nothing judged: the line takes the selected horizon
    expect(text(render(forecast(), { verdict: null, judgedAt: 63, start: 21 }))).toContain(
      'Outlook (21 trading days): no clear edge. 52% chance to beat the market.',
    )
  })

  it('says when a forecast appears, or that this run had none', () => {
    const none = text(render(null))
    expect(none).toContain('No forecast yet.')
    expect(none).not.toContain('chance to beat')
    expect(text(render(forecast({ horizons: [] })))).toContain('No forecast this run. Its earlier picks are under Past picks.')
  })

  it('says Avoid by rank for a flagged stock without a verdict, with the rank and the check', () => {
    const html = render(forecast(), { rank: FLAG, check: CHECK })
    const out = text(html)
    expect(out).toContain('Outlook: Avoid. Bottom 1% of the model’s ranking of 3,651 US stocks. In testing,')
    expect(html).toMatch(/data-testid="rank-avoid">Bottom 1% of the model’s ranking of 3,651 US stocks\. In testing,/)
    expect(out).not.toContain('The verdict is for')
  })

  it("gives a rank Avoid's phone line the rank sentence and the check, with no horizon and no chance to beat", () => {
    // a rank Avoid is explained by its rank, never by a probability, even one over 50%; it was judged at no
    // horizon, so the line is the same whichever horizon the Outlook control is on
    const RANK = 'Bottom 1% of the model’s ranking of 3,651 US stocks.'
    const SAID = `Outlook: Avoid. ${RANK} In testing, stocks flagged this way trailed the average US stock by 3.6% over a month`
    for (const [verdict, judgedAt, start] of [
      [null, null, 21],
      [null, null, 63],
      ['hold', 63, 5],
      ['avoid', 63, 63],
    ] as const) {
      const line = text(
        renderToStaticMarkup(
          <ForecastProvider forecast={forecast()} initialHorizon={start}>
            <PhoneOutlook verdict={verdict} judgedAt={judgedAt} coin={false} avoid={FLAG} check={CHECK} />
          </ForecastProvider>,
        ),
      )
      expect(line.startsWith(SAID)).toBe(true)
      expect(line).not.toMatch(/trading days|chance to beat/)
    }
    const unchecked = renderToStaticMarkup(
      <ForecastProvider forecast={forecast()} initialHorizon={21}>
        <PhoneOutlook verdict={null} judgedAt={null} coin={false} avoid={FLAG} />
      </ForecastProvider>,
    )
    expect(text(unchecked)).toBe(`Outlook: Avoid. ${RANK}`)
  })

  it('keeps a Buy and shows the rank badge beside it', () => {
    const out = text(render(forecast(), { verdict: 'buy', judgedAt: 21, rank: FLAG }))
    expect(out).toContain('Buy')
    expect(out).toContain('Model rank: bottom 1%')
  })

  it('says Avoid by rank without a forecast too', () => {
    const out = text(render(null, { rank: FLAG, check: CHECK }))
    expect(out).toContain('Avoid')
    expect(out).toContain('Bottom 1% of the model’s ranking of 3,651 US stocks.')
    expect(out).toContain('No forecast yet.')
    // the phone line too: a rank Avoid does not need a forecast
    expect(out).toContain('Outlook: Avoid. Bottom 1% of the model’s ranking of 3,651 US stocks.')
  })

  it('shows the Low model rank badge without a forecast', () => {
    expect(text(render(null, { rank: { pct: 0.08, scored: 3651, avoid: false } }))).toContain('Low model rank')
  })
})
