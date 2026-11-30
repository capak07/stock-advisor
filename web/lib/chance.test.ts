import { describe, expect, it } from 'vitest'
import {
  CHANCE_LINE,
  EMPTY_LINE,
  LIKELY_HIGH_NOTE,
  recordOf,
  reachedLikelyHigh,
  testLine,
  type ChanceModel,
  type ChancePick,
  type ChanceStatus,
  type ChanceTest,
} from './chance'

/** A pick opened at 2.00 with a likely high of +8% (2.16); the highs by rank: 2.20, 2.05, 2.12, then 2.30. */
const HIGHS: Record<number, number> = { 1: 2.2, 2: 2.05, 3: 2.12 }
const pick = (rank: number, status: ChanceStatus, resultPct: number | null, spreadPct: number): ChancePick => {
  const settled = status === 'hit' || status === 'miss'
  return {
    id: rank,
    day: '2026-11-27',
    rank,
    symbol: `S${rank}`,
    name: null,
    chance: 0.7,
    highMidPct: 8,
    prevClose: 1.9,
    prevChange: 0.1,
    spreadPct,
    open: status === 'no_price' ? null : 2,
    high: settled ? (HIGHS[rank] ?? 2.3) : null,
    close: settled ? 2.1 : null,
    status,
    resultPct,
  }
}

const test = (over: Partial<ChanceTest> = {}): ChanceTest => ({
  picks: 100,
  reached: 0.5,
  avgGrossPct: 0,
  avgNetPct: -1,
  missAvgPct: -5,
  avgMidPct: 7,
  reachedMid: 0.5,
  ...over,
})

const model = (top3: Partial<ChanceTest> & { from?: string } = {}): ChanceModel => {
  const { from = '2021-01-04', ...rest } = top3
  return {
    trainedAt: '2026-11-29T06:00:00Z',
    dataTo: '2026-11-27',
    from,
    top: { '1': test(), '3': test(rest), '5': test(), '10': test() },
  }
}

describe('recordOf', () => {
  it('counts the top N settled picks and their $100 results', () => {
    const picks = [pick(1, 'hit', 5, 2), pick(2, 'miss', -10, 1.5), pick(3, 'hit', 5, 2), pick(4, 'hit', 5, 1)]
    expect(recordOf(picks, 3)).toEqual({ top: 3, settled: 3, hits: 2, reachedMid: 1, dollars: 0, dollarsNet: -5.5 })
  })
  it('ignores open and no_price rows', () => {
    expect(recordOf([pick(1, 'open', null, 2), pick(2, 'no_price', null, 2)], 5)).toEqual({
      top: 5,
      settled: 0,
      hits: 0,
      reachedMid: 0,
      dollars: 0,
      dollarsNet: 0,
    })
  })
})

describe('reachedLikelyHigh', () => {
  it('is true when the high got to the likely high, false when it stayed below', () => {
    expect(reachedLikelyHigh(pick(1, 'hit', 5, 2))).toBe(true)
    expect(reachedLikelyHigh(pick(2, 'miss', -10, 2))).toBe(false)
  })
  it('is null while open, with no price, or without an open or high', () => {
    expect(reachedLikelyHigh(pick(1, 'open', null, 2))).toBeNull()
    expect(reachedLikelyHigh(pick(1, 'no_price', null, 2))).toBeNull()
    expect(reachedLikelyHigh({ ...pick(1, 'hit', 5, 2), high: null })).toBeNull()
    expect(reachedLikelyHigh({ ...pick(1, 'hit', 5, 2), open: null })).toBeNull()
  })
})

describe('testLine', () => {
  it('reads the top 3 test with a real minus sign', () => {
    expect(testLine(model({ from: '2021-01-04', reached: 0.708, avgNetPct: -1.74 }))).toBe(
      'In testing since 2021 on stocks still listed today, the top 3 reached +5% on 71% of picks; average after costs −1.7% a pick',
    )
  })
  it('signs a gain', () => {
    expect(testLine(model({ reached: 0.5, avgNetPct: 0.4 }))).toContain('average after costs +0.4% a pick')
  })
  it('gives no line when the top 3 reached or avgNetPct is null', () => {
    expect(testLine(model({ reached: null }))).toBe('')
    expect(testLine(model({ avgNetPct: null }))).toBe('')
  })
})

describe('copy', () => {
  it('is the fixed text', () => {
    expect(CHANCE_LINE).toBe(
      "Ranked by the model's chance of reaching +5% above the open. Results assume buying at the open and selling at +5% or at the close. A paper list: nothing is ordered.",
    )
    expect(EMPTY_LINE).toBe('The first list appears the morning after the next training run.')
    expect(LIKELY_HIGH_NOTE).toBe(
      "Likely high is the model's middle estimate of the day's high above the open: in testing, about half went higher and half did not.",
    )
  })
})
