import { describe, expect, it } from 'vitest'
import { heldCalls, type HeldActionLike, isRankVerdict, verdictHorizon, verdictWhy } from './verdicts'

const buy = {
  verdict: 'buy' as const,
  market: 'US' as const,
  reasons: ['P(beat SPY) 0.64 over 10 trading days', 'expected 2.4% against 3.1% round-trip costs'],
  details: { style: 'swing', horizon_days: 10, exit_by: '2026-10-30', rank: 1, market_picks_enabled: true },
}

const RANK_REASON = 'model rank: bottom 1% of 3,712 US stocks'
const rankAvoid = {
  verdict: 'avoid' as const,
  market: 'US' as const,
  reasons: [RANK_REASON],
  details: { rule: 'rank', pct: 0.004, scored: 3712, market_picks_enabled: false },
}
const CHECK = { rel21: -0.036, rel63: -0.0832, beat21: 0.35, beatAll21: 0.45 }
const CHECK_SENTENCE =
  'In testing, stocks flagged this way trailed the average US stock by 3.6% over a month and 8.3% over three months, ' +
  'and 35% of them beat the S&P 500 (all stocks: 45%).'

describe('verdictWhy', () => {
  it("gives a Buy's style, hold and odds, and its rank among today's picks", () => {
    expect(verdictWhy(buy, 'long', null)).toBe(
      "Swing · hold ~10 trading days · exit by Oct 30 · 64% to beat SPY · also today's #1 US pick",
    )
    expect(verdictWhy(buy, 'short', null)).toBe('Swing · ~10 trading days · exit by Oct 30 · 64%')
  })

  it("keeps a TSX Buy's filings note with its reasons", () => {
    const note = 'Price and sector only: TSX stocks have no company filings in this model, so weigh this call accordingly.'
    const tsx = {
      ...buy,
      market: 'TSX' as const,
      reasons: [...buy.reasons, note],
      details: { ...buy.details, rank: undefined, basis: note },
    }
    expect(verdictWhy(tsx, 'long', null)).toContain(note)
    expect(verdictWhy(tsx, 'short', null)).not.toContain(note)
  })

  it('says a held Buy is held instead of a rank', () => {
    const held = { ...buy, details: { style: 'position', horizon_days: 63, exit_by: '2027-01-19', held: true } }
    expect(verdictWhy(held, 'long', null)).toBe('Position · hold ~3 months · exit by Jan 19 · 64% to beat SPY · you hold it')
  })

  it("gives a Hold's or Avoid's reasons, and says when the market's picks are off", () => {
    const hold = {
      verdict: 'hold' as const,
      market: 'TSX' as const,
      reasons: ["doesn't qualify as a buy", 'P(beat XIU.TO) 0.54 is under 0.58 at every horizon'],
      details: { market_picks_enabled: false },
    }
    expect(verdictWhy(hold, 'long', null)).toBe(
      "doesn't qualify as a buy; P(beat XIU.TO) 0.54 is under 0.58 at every horizon · picks off for TSX this run",
    )
    expect(verdictWhy({ verdict: 'hold', market: null, reasons: ['no crypto model yet'], details: {} }, 'short', null)).toBe(
      'no crypto model yet',
    )
  })

  it("gives a rank Avoid the rank sentence and the check's numbers, in the short form too", () => {
    expect(verdictWhy(rankAvoid, 'long', CHECK)).toBe(`Bottom 1% of the model’s ranking of 3,712 US stocks. ${CHECK_SENTENCE}`)
    expect(verdictWhy(rankAvoid, 'long', null)).toBe('Bottom 1% of the model’s ranking of 3,712 US stocks.')
    // the Picks sidebar's short form: every card that shows an Avoid gives the rank sentence, then the check
    // no "picks off" suffix: the rank does not depend on the market's picks
    expect(verdictWhy(rankAvoid, 'short', CHECK)).toBe(`Bottom 1% of the model’s ranking of 3,712 US stocks. ${CHECK_SENTENCE}`)
  })
})

describe('isRankVerdict', () => {
  it('is true for an Avoid made by the model rank only', () => {
    expect(isRankVerdict(rankAvoid)).toBe(true)
    expect(isRankVerdict({ verdict: 'avoid', details: { horizon: 21 } })).toBe(false)
    expect(isRankVerdict({ verdict: 'hold', details: { rule: 'rank' } })).toBe(false)
  })
})

const action = (over: Partial<HeldActionLike>): HeldActionLike => ({
  account: 'tfsa',
  symbol: 'XRPN',
  assetType: 'stock',
  action: 'hold',
  review: false,
  reasons: ['no rule fired'],
  horizonDays: null,
  exitBy: null,
  ...over,
})

describe('heldCalls', () => {
  it("gives a held symbol My Portfolio's action and its card sentence", () => {
    const calls = heldCalls([action({ action: 'sell', reasons: ['closed at 14.71, under its trailing stop 31.35'] })], null)
    expect(calls.get('stock:XRPN')).toEqual({
      group: 'sell',
      label: 'Sell',
      why: 'You hold it · Closed at 14.71, under its trailing stop 31.35',
      rank: false,
    })
  })

  it('takes the most urgent action across accounts and says the others differ', () => {
    const calls = heldCalls([
      action({ account: 'tfsa', action: 'hold', horizonDays: 21, exitBy: '2026-11-30', reasons: ['no rule fired'] }),
      action({ account: 'non_registered', action: 'trim', reasons: ['up 40% and its 21-day momentum is at the 12th percentile'] }),
    ], null)
    expect(calls.get('stock:XRPN')).toEqual({
      group: 'trim',
      label: 'Trim',
      why: 'You hold it · Up 40% and its 21-day momentum is at the 12th percentile · other accounts differ, see Portfolio',
      rank: false,
    })
  })

  it('says nothing about other accounts when they agree', () => {
    const sell = { action: 'sell' as const, reasons: ['P(beat SPY) 0.40 over 21 trading days'] }
    const calls = heldCalls([action({ account: 'tfsa', ...sell }), action({ account: 'rrsp', ...sell })], null)
    expect(calls.get('stock:XRPN')?.why).toBe('You hold it · P(beat SPY) 0.40 over 21 trading days')
  })

  it('shows a flagged Hold as Review with its review reasons, and a plain Hold with its hold', () => {
    const calls = heldCalls([
      action({ symbol: 'KEEL.TO', review: true, reasons: ['no rule fired', 'earnings on Nov 5'] }),
      action({ symbol: 'VEEA', horizonDays: 21, exitBy: '2026-11-30' }),
    ], null)
    expect(calls.get('stock:KEEL.TO')).toEqual({ group: 'review', label: 'Review', why: 'You hold it · Earnings on Nov 5', rank: false })
    expect(calls.get('stock:VEEA')).toEqual({ group: 'hold', label: 'Hold', why: 'You hold it · hold ~21 days · exit by Nov 30', rank: false })
  })

  it("gives a Hold with an exit plan its range, sell-at and re-check date", () => {
    const exitPlan = {
      assetType: 'stock' as const,
      status: 'pass' as const,
      basis: 'volatility' as const,
      horizon: 21,
      recheckBy: '2026-12-19',
      low: 4.2,
      mid: 5.05,
      high: 6.1,
      sellAt: 5.6,
      pTouch: 0.33,
      pStopFirst: 0.22,
      pUp: 0.55,
      breakeven: 1.9,
      pBreakeven: 0.3,
      drift: null,
      costPrice: 4.75,
    }
    const calls = heldCalls([action({ symbol: 'VEEA', horizonDays: 21, exitBy: '2026-11-30', exitPlan })], null)
    expect(calls.get('stock:VEEA')?.why).toBe(
      'You hold it · hold ~21 trading days · range US$4.20–6.10 · sell at US$5.60 · re-check Dec 19',
    )
    const tsx = heldCalls([action({ symbol: 'KEEL.TO', horizonDays: 21, exitBy: '2026-11-30', exitPlan })], null)
    expect(tsx.get('stock:KEEL.TO')?.why).toContain('range C$4.20–6.10')
    // an unvalidated plan's numbers carry the cue (R17)
    const unvalidated = heldCalls([action({ symbol: 'VEEA', exitPlan: { ...exitPlan, status: 'unvalidated' as const } })], null)
    expect(unvalidated.get('stock:VEEA')?.why).toBe(
      'You hold it · hold ~21 trading days · range US$4.20–6.10 · sell at US$5.60 · re-check Dec 19 · not validated yet',
    )
    // a passed plan has none
    expect(calls.get('stock:VEEA')?.why).not.toContain('not validated')
    // an unvalidated plan whose numbers are not shown (no range) has none either
    const bare = { ...exitPlan, status: 'unvalidated' as const, low: null, mid: null, high: null }
    const noRange = heldCalls([action({ symbol: 'VEEA', horizonDays: 21, exitBy: '2026-11-30', exitPlan: bare })], null)
    expect(noRange.get('stock:VEEA')?.why).toBe('You hold it · hold ~21 days · exit by Nov 30')
  })

  it('marks a Sell made for the model rank, which says the rank in its why', () => {
    const calls = heldCalls([action({ action: 'sell', reasons: [RANK_REASON] })], null)
    expect(calls.get('stock:XRPN')).toEqual({
      group: 'sell',
      label: 'Sell',
      why: 'You hold it · Bottom 1% of the model’s ranking of 3,712 US stocks.',
      rank: true,
    })
    // closed under its trailing stop too: the stop leads, so the rank is not in the why
    const stop = heldCalls([action({ action: 'sell', reasons: ['closed at 14.71, under its trailing stop 31.35', RANK_REASON] })], null)
    expect(stop.get('stock:XRPN')?.rank).toBe(false)
  })

  it("gives a Sell for the model rank the rank sentence and then the check's numbers", () => {
    const calls = heldCalls([action({ action: 'sell', reasons: [RANK_REASON] })], CHECK)
    expect(calls.get('stock:XRPN')?.why).toBe(`You hold it · Bottom 1% of the model’s ranking of 3,712 US stocks. ${CHECK_SENTENCE}`)
    // a trailing-stop Sell is unchanged by the check
    const stop = heldCalls([action({ action: 'sell', reasons: ['closed at 14.71, under its trailing stop 31.35'] })], CHECK)
    expect(stop.get('stock:XRPN')?.why).toBe('You hold it · Closed at 14.71, under its trailing stop 31.35')
  })

  it('keeps a coin and a stock with the same ticker apart', () => {
    const calls = heldCalls([
      action({ symbol: 'LINK', assetType: 'crypto', action: 'sell', reasons: ['closed at 9.10, under its trailing stop 10.00'] }),
    ], null)
    expect(calls.get('crypto:LINK')?.label).toBe('Sell')
    expect(calls.has('stock:LINK')).toBe(false)
  })
})

describe('verdictHorizon', () => {
  it("takes a Buy's horizon_days, a Hold's horizon, or the horizon an Avoid's reason names", () => {
    expect(verdictHorizon(buy)).toBe(10)
    expect(verdictHorizon({ reasons: ["doesn't qualify as a buy", 'P(beat SPY) 0.47 is under 0.58 at every horizon'], details: { horizon: 63, p_beat: 0.47 } })).toBe(63)
    expect(verdictHorizon({ reasons: ['P(beat XIU.TO) 0.38 over 5 trading days'], details: {} })).toBe(5)
  })

  it('is null when the verdict names no horizon', () => {
    expect(verdictHorizon({ reasons: ['No coin model yet'], details: {} })).toBeNull()
    expect(verdictHorizon({ reasons: [], details: { horizon_days: 0, horizon: 'soon' } })).toBeNull()
    expect(verdictHorizon(rankAvoid)).toBeNull()
  })
})
