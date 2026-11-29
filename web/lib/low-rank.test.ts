import { describe, expect, it } from 'vitest'
import {
  avoidLabel,
  avoidWhy,
  checkSentence,
  isMissingAvoidChecks,
  isMissingScreenRanks,
  LOW_RANK_LABEL,
  lowRankWhy,
  parseAvoidReason,
  rankPercent,
  rankSentence,
} from './low-rank'

const CHECK = { rel21: -0.036, rel63: -0.0832, beat21: 0.35, beatAll21: 0.45 }

describe('low model rank', () => {
  it('names the flag apart from the Avoid verdict', () => {
    expect(LOW_RANK_LABEL).toBe('Low model rank')
    expect(LOW_RANK_LABEL.toLowerCase()).not.toContain('avoid')
  })

  it('explains the flag with the size of the ranking and what testing showed', () => {
    const why = lowRankWhy(3712)
    expect(why).toContain('Bottom 10% of the model’s ranking of 3,712 US stocks')
    expect(why).toContain('about 3% over a month and 6% over three months')
    expect(why).toContain('not a sell signal on its own')
  })

  it('reads a missing table (migration 0015 not applied) as no flags, and nothing else', () => {
    expect(isMissingScreenRanks({ code: '42P01', message: 'relation "public.screen_ranks" does not exist' })).toBe(true)
    expect(isMissingScreenRanks({ code: 'PGRST205', message: "Could not find the table 'public.screen_ranks' in the schema cache" })).toBe(true)
    expect(isMissingScreenRanks({ code: '42501', message: 'permission denied for table screen_ranks' })).toBe(false)
    expect(isMissingScreenRanks(null)).toBe(false)
  })
})

describe('avoid by model rank', () => {
  it('rounds the rank up to a whole percent', () => {
    expect([rankPercent(0.05), rankPercent(0.0731), rankPercent(0.0001)]).toEqual([5, 8, 1])
  })

  it('rounds as the pipeline does, absorbing float noise', () => {
    // 0.07 * 100 is 7.000000000000001: the pipeline rounds to 6 places first, so this is 7, not 8
    expect([rankPercent(0.07), rankPercent(0.1), rankPercent(0.0000001)]).toEqual([7, 10, 1])
  })

  it('words the rank and the check', () => {
    expect(avoidLabel(0.004)).toBe('Model rank: bottom 1%')
    expect(rankSentence(0.004, 3651)).toBe('Bottom 1% of the model’s ranking of 3,651 US stocks.')
    expect(checkSentence(CHECK)).toBe(
      'In testing, stocks flagged this way trailed the average US stock by 3.6% over a month and 8.3% over three months, and 35% of them beat the S&P 500 (all stocks: 45%).')
    expect(checkSentence({ ...CHECK, rel63: null })).toBe(
      'In testing, stocks flagged this way trailed the average US stock by 3.6% over a month, and 35% of them beat the S&P 500 (all stocks: 45%).')
    expect(avoidWhy({ pct: 0.004, scored: 3651 }, null)).toBe('Bottom 1% of the model’s ranking of 3,651 US stocks.')
  })

  it('puts the rank sentence before the check', () => {
    expect(avoidWhy({ pct: 0.004, scored: 3651 }, CHECK)).toBe(
      `Bottom 1% of the model’s ranking of 3,651 US stocks. ${checkSentence(CHECK)}`)
  })

  it('leaves out the three-month clause unless that measure is below zero', () => {
    const oneMonth = checkSentence({ ...CHECK, rel63: null })
    expect(checkSentence({ ...CHECK, rel63: 0.004 })).toBe(oneMonth)
    expect(checkSentence({ ...CHECK, rel63: 0 })).toBe(oneMonth)
  })

  it('does not say trailed when the one-month measure is not below the average', () => {
    expect(checkSentence({ ...CHECK, rel21: 0.012, rel63: null })).toBe(
      'In testing, stocks flagged this way beat the average US stock by 1.2% over a month, and 35% of them beat the S&P 500 (all stocks: 45%).')
  })

  it("reads the pipeline's reason", () => {
    expect(parseAvoidReason('model rank: bottom 1% of 3,712 US stocks')).toEqual({ pct: 0.01, scored: 3712 })
    expect(parseAvoidReason('P(beat SPY) 0.40 over 21 trading days')).toBeNull()
  })

  it('treats a database without migration 0019 as no flags', () => {
    expect(isMissingScreenRanks({ code: '42703', message: 'column screen_ranks.avoid does not exist' })).toBe(true)
    expect(isMissingAvoidChecks({ code: 'PGRST205', message: "Could not find the table 'public.avoid_checks' in the schema cache" })).toBe(true)
    expect(isMissingAvoidChecks({ code: '42501', message: 'permission denied for table avoid_checks' })).toBe(false)
  })
})
