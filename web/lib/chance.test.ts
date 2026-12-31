import { describe, expect, it } from 'vitest'
import {
  BEST_HISTORY,
  BEST_LINE,
  CHANCE_LINE,
  CHANCE_STUDY,
  EMPTY_LINE,
  FALLBACK_LINE,
  HEAVY_VOLUME_LINE,
  HEAVY_VOLUME_RATIO,
  LEAD_LEVELS,
  LEAD_NOTE,
  LIKELY_HIGH_925_NOTE,
  LIKELY_HIGH_NOTE,
  MODEL_ORDER_LINE,
  MODEL_PAGE_LINE,
  ORDERED_LINE,
  REPLAYED_LINE,
  PREMARKET_ORDER_LINE,
  RUNNER_LINE,
  SHORT_SURGE_DEV,
  SHORT_SURGE_LINE,
  SHORT_SURGE_TOP,
  STRONG_HISTORY,
  STRONG_LINE,
  STUDY_LINE,
  WIDE_RANGE_LINE,
  WIDE_RANGE_MIN,
  bestOf,
  bestRecordOf,
  chanceNotice,
  comparisonOf,
  dayHighPct,
  heavyVolumeRecordOf,
  isHeavyVolume,
  isRunner,
  isShortSurge,
  isStrong,
  isWideRange,
  leadLine,
  likelyHighNote,
  likelyHighPct,
  runnerOf,
  listedRankLine,
  modelLine,
  modelOrderOf,
  modelRecordOf,
  modelRankLine,
  orderChangedLine,
  orderLine,
  orderStateOf,
  SCORE_LEVELS,
  SCORE_NOTE,
  scoreLevelOf,
  scoreLine,
  rankedByPremarket,
  recordOf,
  reachedLikelyHigh,
  shortSurgeRecordOf,
  shownRank,
  shownReading,
  strongRecordOf,
  testLine,
  threeOrdersOf,
  topLine,
  wideRangeRecordOf,
  type ChanceModel,
  type ChancePick,
  type ChanceStatus,
  type ChanceTest,
} from './chance'
import { premarketCell, type PremarketStatus } from './premarket'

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
    modelRank: null,
    premarketStatus: null,
    premarketPrice: null,
    premarketMove: null,
    premarketAt: null,
    shortRatio: null,
    shortDev: null,
    pmDollars: null,
    volRatio: null,
    pmRange: null,
    secNews: null,
    orderRank: null,
    orderPrice: null,
    orderMove: null,
    orderAt: null,
    orderReplayed: false,
    orderScore: null,
    orderHighMidPct: null,
    orderHighTenthPct: null,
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
  it('counts the top stock alone: rank 1 each morning', () => {
    const picks = [pick(1, 'hit', 5, 2), pick(2, 'miss', -10, 1.5), pick(3, 'hit', 5, 2)]
    expect(recordOf(picks, 1)).toMatchObject({ top: 1, settled: 1, hits: 1, dollars: 5, dollarsNet: 3 })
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

/** A settled pick of `day` at `rank` (shown) and `modelRank` (by chance), read before the open as `premarket`. */
const at = (
  day: string,
  rank: number,
  modelRank: number | null,
  status: ChanceStatus,
  resultPct: number | null,
  premarket: PremarketStatus | null = 'priced',
): ChancePick => ({
  ...pick(rank, status, resultPct, 1),
  id: Number(day.replaceAll('-', '')) * 100 + rank,
  day,
  modelRank,
  premarketStatus: premarket,
  premarketPrice: premarket === 'priced' ? 2.1 : null,
  premarketMove: premarket === 'priced' ? 0.05 : null,
  premarketAt: premarket === 'priced' ? `${day}T13:25:00Z` : null,
})

/** A morning of 30 open picks: the first `answered` read `priced` or `no_trades` (alternately), the rest `failed`. */
const morning = (answered: number): ChancePick[] =>
  Array.from({ length: 30 }, (_, i) =>
    at('2026-12-01', i + 1, i + 1, 'open', null, i < answered ? (i % 2 === 0 ? 'priced' : 'no_trades') : 'failed'),
  )

describe('rankedByPremarket', () => {
  it('is true when at least 80% of the pool answered (priced or no trades)', () => {
    expect(rankedByPremarket(morning(30))).toBe(true)
    expect(rankedByPremarket(morning(24))).toBe(true)
  })
  it('is false below 80%: the list fell back to the model', () => {
    expect(rankedByPremarket(morning(23))).toBe(false)
    expect(rankedByPremarket(morning(0))).toBe(false)
  })
  it('is false for rows without a status (before the pre-market reading) and for no rows', () => {
    expect(rankedByPremarket([pick(1, 'hit', 5, 1), pick(2, 'miss', -3, 1)])).toBe(false)
    expect(rankedByPremarket([])).toBe(false)
  })
})

describe('comparisonOf', () => {
  const RANKED = '2026-12-01'
  const ranked = [
    at(RANKED, 1, 4, 'hit', 5),
    at(RANKED, 2, 1, 'miss', -10, 'no_trades'),
    at(RANKED, 3, 2, 'hit', 5),
    at(RANKED, 4, 3, 'miss', -2),
    at(RANKED, 5, 5, 'open', null),
  ]
  /** A fallback morning: rank = model rank, nearly every reading failed. */
  const fallback = [
    at('2026-11-30', 1, 1, 'hit', 5, 'failed'),
    at('2026-11-30', 2, 2, 'hit', 5, 'failed'),
    at('2026-11-30', 3, 3, 'miss', -4, 'priced'),
  ]
  /** A morning from before the change: no model rank, no reading. */
  const old = [at('2026-11-27', 1, null, 'hit', 5, null), at('2026-11-27', 2, null, 'hit', 5, null)]

  it('tallies the top N as listed and by the model on the mornings ranked by the pre-market move', () => {
    expect(comparisonOf(ranked, 3)).toEqual({
      mornings: 1,
      listed: { top: 3, settled: 3, hits: 2, reachedMid: 1, dollars: 0, dollarsNet: -3 },
      model: { top: 3, settled: 3, hits: 1, reachedMid: 1, dollars: -7, dollarsNet: -10 },
    })
  })
  it('leaves fallback mornings and old rows out of both orders', () => {
    expect(comparisonOf([...ranked, ...fallback, ...old], 3)).toEqual(comparisonOf(ranked, 3))
    expect(comparisonOf([...fallback, ...old], 5)).toEqual({
      mornings: 0,
      listed: { top: 5, settled: 0, hits: 0, reachedMid: 0, dollars: 0, dollarsNet: 0 },
      model: { top: 5, settled: 0, hits: 0, reachedMid: 0, dollars: 0, dollarsNet: 0 },
    })
  })
  it('counts the same mornings for both orders', () => {
    const second = [at('2026-11-26', 1, 9, 'miss', -1), at('2026-11-26', 7, 1, 'hit', 5)]
    const both = comparisonOf([...ranked, ...second], 3)
    expect(both.mornings).toBe(2)
    expect(both.listed.settled).toBe(4) // three on Dec 1, the listed #1 on Nov 26
    expect(both.model.settled).toBe(4) // three on Dec 1, the model's #1 on Nov 26
  })
  it('keeps the as-listed record counting every morning, old and fallback ones too', () => {
    expect(recordOf([...ranked, ...fallback, ...old], 3).settled).toBe(3 + 3 + 2)
  })
})

describe('modelRankLine', () => {
  it("gives the model's rank of the 30, or nothing without one", () => {
    expect(modelRankLine(at('2026-12-01', 1, 4, 'open', null))).toBe('Model #4 of 30')
    expect(modelRankLine(pick(1, 'open', null, 1))).toBeNull()
  })
})

describe('orderChangedLine', () => {
  const onDay = (day: string, picks: ChancePick[]) =>
    picks.map((p) => ({ ...p, day, id: Number(day.replaceAll('-', '')) * 100 + p.rank }))
  it('names the first morning ranked by the pre-market move, not an earlier fallback morning', () => {
    const picks = [
      ...onDay('2026-12-01', morning(30)),
      ...onDay('2026-11-30', morning(23)), // a fallback morning: in the model's order
      at('2026-11-27', 1, null, 'hit', 5, null), // before the reading
    ]
    expect(orderChangedLine(picks)).toBe(
      "The order changed on Dec 1, 2026: earlier mornings, and mornings whose pre-market prices did not load, are in the model's order.",
    )
  })
  it('counts a pick given twice (settled and listed) once', () => {
    // 23 of 30 answered: a fallback morning, however many times its answered picks are given
    const fallback = onDay('2026-11-30', morning(23))
    expect(orderChangedLine([...fallback, ...fallback.slice(0, 23)])).toBeNull()
    expect(orderChangedLine([...fallback, ...fallback, ...onDay('2026-12-01', morning(24))])).toMatch(/on Dec 1, 2026:/)
  })
  it('gives nothing before the first morning ranked by the move', () => {
    expect(orderChangedLine([pick(1, 'hit', 5, 1)])).toBeNull()
    expect(orderChangedLine(onDay('2026-11-30', morning(0)))).toBeNull()
    expect(orderChangedLine([])).toBeNull()
  })
})

describe('orderLine', () => {
  it("says how a morning was ranked: by the pre-market move, the model's after a failed reading, or the model's with none", () => {
    expect(orderLine(morning(30))).toBe(PREMARKET_ORDER_LINE)
    expect(orderLine(morning(24))).toBe(PREMARKET_ORDER_LINE)
    expect(orderLine(morning(23))).toBe(FALLBACK_LINE)
    expect(orderLine([pick(1, 'hit', 5, 1), pick(2, 'open', null, 1)])).toBe(MODEL_ORDER_LINE)
  })
})

describe('premarketCell', () => {
  const read = (over: Partial<ChancePick>): ChancePick => ({ ...pick(1, 'open', null, 1), ...over })
  const priced = (over: Partial<ChancePick> = {}) =>
    read({ premarketStatus: 'priced', premarketPrice: 1.71, premarketMove: 0.123, premarketAt: '2026-12-01T13:25:00Z', ...over })

  it("gives a priced move, then its price and time on New York's clock", () => {
    expect(premarketCell(priced())).toEqual({ value: '+12.3%', move: 0.123, sub: 'US$1.71 · 8:25 AM' })
    expect(premarketCell(priced({ premarketMove: -0.084, premarketPrice: 0.95, premarketAt: '2026-07-01T12:24:00Z' }))).toEqual({
      value: '−8.4%',
      move: -0.084,
      sub: 'US$0.9500 · 8:24 AM',
    })
    expect(premarketCell(priced({ premarketMove: 0 }))).toEqual({ value: '0.0%', move: 0, sub: 'US$1.71 · 8:25 AM' })
  })
  it('leaves out a missing price or time', () => {
    expect(premarketCell(priced({ premarketPrice: null }))?.sub).toBe('8:25 AM')
    expect(premarketCell(priced({ premarketAt: null }))?.sub).toBe('US$1.71')
    expect(premarketCell(priced({ premarketPrice: null, premarketAt: null }))?.sub).toBeNull()
  })
  it('says no trades, or unavailable when the lookup failed or a priced row has no move', () => {
    expect(premarketCell(read({ premarketStatus: 'no_trades' }))).toEqual({ value: 'No trades', move: null, sub: 'before the open' })
    expect(premarketCell(read({ premarketStatus: 'failed' }))).toEqual({ value: 'Unavailable', move: null, sub: 'lookup failed' })
    expect(premarketCell(priced({ premarketMove: null }))).toEqual({ value: 'Unavailable', move: null, sub: 'move not known' })
  })
  it('gives nothing for a row from before the reading', () => {
    expect(premarketCell(pick(1, 'hit', 5, 1))).toBeNull()
  })
})

describe('topLine', () => {
  it("reads a morning's settled top 3, or says none settled", () => {
    expect(topLine(recordOf([pick(1, 'hit', 5, 2), pick(2, 'miss', -10, 1.5), pick(3, 'hit', 5, 2), pick(4, 'hit', 5, 1)], 3))).toEqual({
      lead: 'Top 3: ',
      count: '2 of 3',
      tail: ' reached +5%',
    })
    expect(topLine(recordOf([pick(1, 'open', null, 2), pick(2, 'no_price', null, 2)], 3))).toEqual({
      lead: 'Top 3: no settled picks',
      count: null,
      tail: '',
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

describe("likelyHighPct (owner 2026-12-28: the first stock's estimate counts its pre-market move)", () => {
  /** +5% Chance's first stock: the model says +8%, and it traded 30% up before the open. */
  const first = (over: Partial<ChancePick> = {}): ChancePick => ({
    ...pick(1, 'open', null, 2),
    premarketStatus: 'priced',
    premarketMove: 0.3,
    ...over,
  })
  it("is the model's own estimate for every stock but the list's first", () => {
    expect(likelyHighPct(first({ rank: 2 }))).toBe(8)
    expect(likelyHighPct(first({ rank: 30 }))).toBe(8)
  })
  it("adds the pre-market move on the list's first stock (the study's own table)", () => {
    expect(likelyHighPct(first())).toBeCloseTo(11.8, 1) // likely 8.0%, pm +30% -> 11.8%
    expect(likelyHighPct(first({ highMidPct: 6, premarketMove: 0.6 }))).toBeCloseTo(13.5, 1)
    expect(likelyHighPct(first({ highMidPct: 12, premarketMove: 0.1 }))).toBeCloseTo(13.7, 1)
    expect(likelyHighPct(first({ highMidPct: 10, premarketMove: 0 }))).toBeCloseTo(10.1, 1)
  })
  it('clips the move to the range the study saw', () => {
    expect(likelyHighPct(first({ premarketMove: 2.5 }))).toBe(likelyHighPct(first({ premarketMove: 0.764 })))
    expect(likelyHighPct(first({ premarketMove: -0.9 }))).toBe(likelyHighPct(first({ premarketMove: -0.305 })))
  })
  it('is never below zero', () => {
    expect(likelyHighPct(first({ highMidPct: 0, premarketMove: -0.3 }))).toBe(0)
  })
  it("keeps the model's estimate without a priced pre-market move", () => {
    expect(likelyHighPct(first({ premarketStatus: 'no_trades', premarketMove: null }))).toBe(8)
    expect(likelyHighPct(first({ premarketStatus: 'failed', premarketMove: null }))).toBe(8)
    expect(likelyHighPct(first({ premarketStatus: null, premarketMove: null }))).toBe(8)
  })
  it('is the figure made at 9:25 once the pick has one, the first stock and the rest alike (owner 2026-12-31)', () => {
    expect(likelyHighPct(first({ orderHighMidPct: 17.1 }))).toBe(17.1)
    expect(likelyHighPct(first({ rank: 2, orderHighMidPct: 17.1 }))).toBe(17.1)
    expect(likelyHighPct(first({ rank: 2, orderHighMidPct: 0 }))).toBe(0)
    // opened at 2.00, high 2.20 (+10%): over the model's +8%, under the 9:25 figure
    const settled = { ...pick(2, 'hit', 5, 2), high: 2.2 }
    expect(reachedLikelyHigh(settled)).toBe(true)
    expect(reachedLikelyHigh({ ...settled, orderHighMidPct: 17.1 })).toBe(false)
    expect(recordOf([{ ...settled, orderHighMidPct: 17.1 }], 3).reachedMid).toBe(0)
    expect(recordOf([{ ...settled, orderHighMidPct: 9.9 }], 3).reachedMid).toBe(1)
  })
  it('is what reachedLikelyHigh and the record count against', () => {
    // opened at 2.00, high 2.20 (+10%): over the model's +8%, under the first stock's +11.8%
    const settled = { ...pick(1, 'hit', 5, 2), premarketStatus: 'priced' as const, premarketMove: 0.3 }
    expect(reachedLikelyHigh(settled)).toBe(false)
    expect(reachedLikelyHigh({ ...settled, rank: 2 })).toBe(true)
    expect(recordOf([settled], 1).reachedMid).toBe(0)
    expect(recordOf([{ ...settled, high: 2.24 }], 1).reachedMid).toBe(1)
  })
})

describe('CHANCE_STUDY (owner 2026-12-28: what past mornings showed, on both pages)', () => {
  it('is the fixed text for +5% Chance', () => {
    expect(CHANCE_STUDY.listed).toEqual({
      title: 'What past mornings showed',
      label: '1,498 replayed mornings, Jan 2021 to Dec 2026 · the first stock, from the open',
      lines: [
        'Its high reached +5% above the open on 71% of mornings, +10% on 52% and +20% on 31%.',
        'It dropped 5% under the open before reaching +5% on 52% of mornings; 48% of those still reached +5% later that day.',
        'When it reached +5%, 57% did so within 5 minutes of the open and 88% within the first hour.',
        "The day's high came within 30 minutes of the open on 54% of mornings. It closed above the open on 37%; the typical close was 4% under the open.",
        'With a 5% stop and the likely high as the target: about flat before costs over 2021 to 2025, a loss over the past year, and a loss after costs in both.',
      ],
    })
  })
  it('is the fixed text for Model top 10', () => {
    expect(CHANCE_STUDY.model).toEqual({
      title: 'What past mornings showed',
      label: '1,450 replayed mornings, Jan 2021 to Dec 2026 · the first stock, from the open',
      lines: [
        'Its high reached +5% above the open on 72% of mornings, +10% on 54% and +20% on 29%.',
        'It dropped 5% under the open before reaching +5% on 50% of mornings; 47% of those still reached +5% later that day.',
        'When it reached +5%, 48% did so within 5 minutes of the open and 86% within the first hour.',
        "The day's high came within 30 minutes of the open on 48% of mornings. It closed above the open on 43%; the typical close was 2% under the open.",
        "With a 5% stop and the evening's likely high as the target: a loss before costs in 4 of the 5 years 2021 to 2025, a gain before costs over the past year, and a loss after 2% costs in every year.",
      ],
    })
  })
  it('describes past days and advises nothing', () => {
    for (const study of Object.values(CHANCE_STUDY)) {
      for (const line of study.lines) expect(line).not.toMatch(/\b(buy|sell|should|will)\b/i)
    }
  })
})

describe('the 9:25 order (2026-12-29)', () => {
  const DAY = '2027-01-05'
  /** The pick listed at `rank` before the open, the 9:25 order's `orderRank`th at US$2.40 (+20%). */
  const ordered = (rank: number, orderRank: number, over: Partial<ChancePick> = {}): ChancePick => ({
    ...at(DAY, rank, 4 - rank, 'hit', 5),
    orderRank,
    orderPrice: 2.4,
    orderMove: 0.2,
    orderAt: `${DAY}T14:25:00Z`,
    ...over,
  })
  const waiting = [at(DAY, 1, 3, 'open', null), at(DAY, 2, 1, 'open', null), at(DAY, 3, 2, 'open', null)]

  it("is the rank shown once a pick has one, else the morning's", () => {
    expect(shownRank(ordered(3, 1))).toBe(1)
    expect(shownRank(waiting[2])).toBe(3)
    expect(listedRankLine(ordered(3, 1))).toBe('Listed #1 of 30')
  })
  it('shows the 9:25 price, move and time with the order, and the 8:25 ones without it', () => {
    expect(premarketCell(shownReading(ordered(1, 2)))).toEqual({ value: '+20.0%', move: 0.2, sub: 'US$2.40 · 9:25 AM' })
    expect(premarketCell(shownReading(waiting[0]))).toEqual({ value: '+5.0%', move: 0.05, sub: 'US$2.10 · 8:25 AM' })
  })
  it('keeps the 8:25 reading of a stock the 9:25 order has no price for', () => {
    const none = { orderPrice: null, orderMove: null, orderAt: null }
    expect(premarketCell(shownReading(ordered(1, 30, none)))).toEqual({ value: '+5.0%', move: 0.05, sub: 'US$2.10 · 8:25 AM' })
    const quiet = { premarketStatus: 'no_trades', premarketPrice: null, premarketMove: null, premarketAt: null } as const
    expect(premarketCell(shownReading(ordered(1, 30, { ...none, ...quiet })))).toMatchObject({ value: 'No trades' })
  })
  it('says so when the 9:25 price of an ordered stock is a split', () => {
    expect(premarketCell(shownReading(ordered(1, 30, { orderPrice: 20, orderMove: null })))).toMatchObject({ value: 'Unavailable', sub: 'move not known' })
  })

  it("shows a morning listed in the model's order in its 9:25 order, still without the pills that need a pre-market order", () => {
    const strong = { modelRank: 1, prevChange: null, shortDev: 0.5, volRatio: 10, pmRange: 0.5, premarketMove: 0.4 }
    const listed = [ordered(1, 3, strong), ordered(2, 1, { modelRank: 2 }), ordered(3, 2, { modelRank: 3 })]
    const failed = listed.map((p, i) => (i === 0 ? p : { ...p, premarketStatus: 'failed' as const, premarketPrice: null, premarketMove: null }))
    expect([bestOf(listed), isShortSurge(listed[0], listed), isHeavyVolume(listed[0], listed), isWideRange(listed[0], listed)]).toEqual([listed[0], true, true, true])
    expect([bestOf(failed), isShortSurge(failed[0], failed), isHeavyVolume(failed[0], failed), isWideRange(failed[0], failed)]).toEqual([null, false, false, false])
    expect(failed.map(shownRank)).toEqual([3, 1, 2])
    expect(orderLine(failed, orderStateOf(failed, `${DAY}T14:26:00Z`, null))).toBe(ORDERED_LINE)
  })
  it('counts the record by the rank shown that day', () => {
    const morning = [ordered(1, 5, { status: 'miss', resultPct: -10, high: 2.02 }), ordered(5, 1)]
    expect(recordOf(morning, 1)).toMatchObject({ settled: 1, hits: 1, dollars: 5 })
    expect(recordOf(morning, 3)).toMatchObject({ settled: 1, hits: 1 })
    expect(recordOf([...morning, { ...at('2027-01-04', 1, 1, 'miss', -3) }], 1)).toMatchObject({ settled: 2, hits: 1 })
  })
  it('keeps the pills, the likely high and the comparison with the model on the pre-market order', () => {
    const top = ordered(1, 9, { premarketMove: 0.25, modelRank: 3, shortDev: 0.2, volRatio: 5, pmRange: 0.4 })
    const other = ordered(9, 1, { premarketMove: 0.02, modelRank: 1, shortDev: 0.2, volRatio: 5, pmRange: 0.4 })
    const morning = [top, other]
    expect(bestOf(morning)?.id).toBe(top.id)
    for (const has of [isShortSurge, isHeavyVolume, isWideRange]) expect([has(top, morning), has(other, morning)]).toEqual([true, false])
    expect(likelyHighPct(top)).not.toBe(top.highMidPct)
    expect(likelyHighPct(other)).toBe(other.highMidPct)
    expect(comparisonOf(morning, 3).listed.settled).toBe(1)
  })

  it('waits for the order until the open, then says it did not load', () => {
    const trained = '2027-01-02T08:00:00Z'
    expect(orderStateOf(waiting, `${DAY}T13:25:00Z`, trained)).toBe('waiting')
    expect(orderStateOf(waiting, `${DAY}T14:29:59Z`, trained)).toBe('waiting')
    expect(orderStateOf(waiting, `${DAY}T14:30:00Z`, trained)).toBe('missed')
    expect(orderStateOf(waiting, '2027-01-06T13:00:00Z', trained)).toBe('missed')
    expect(orderStateOf([...waiting.slice(1), ordered(1, 1)], `${DAY}T14:26:00Z`, trained)).toBe('ordered')
  })
  it('expects no order before a model was trained, nor on a morning from before the training', () => {
    expect(orderStateOf(waiting, `${DAY}T13:25:00Z`, null)).toBe('none')
    expect(orderStateOf(waiting, '2027-01-09T13:25:00Z', `${DAY}T20:00:00Z`)).toBe('none')
    expect(orderStateOf([], `${DAY}T13:25:00Z`, '2027-01-02T08:00:00Z')).toBe('none')
  })
  it('says how the morning is ranked in each state', () => {
    const full = morning(30)
    expect(orderLine(full, 'waiting')).toBe('Ranked by the pre-market move for now. The 9:25 order replaces it just before the open.')
    expect(orderLine(full, 'ordered')).toBe('Ranked at 9:25 by chance, pre-market move and volume together.')
    expect(ORDERED_LINE).toBe(orderLine(full, 'ordered'))
    expect(orderLine(full, 'missed')).toBe('The 9:25 order did not load today. Ranked by the pre-market move.')
    expect(orderLine(full, 'missed', false)).toBe('The 9:25 order did not load that morning. Ranked by the pre-market move.')
    expect(orderLine(full, 'none')).toBe(PREMARKET_ORDER_LINE)
  })
  it("does not say the pre-market move ranked a morning that is in the model's order", () => {
    const fallback = morning(10)
    expect(orderLine(fallback, 'waiting')).toBe(`${FALLBACK_LINE} The 9:25 order replaces it just before the open.`)
    expect(orderLine(fallback, 'missed')).toBe(`The 9:25 order did not load today. ${FALLBACK_LINE}`)
    expect(orderLine(fallback, 'ordered')).toBe(ORDERED_LINE)
  })

  it('counts the three orders on the same mornings: settled, with a 9:25 order, ranked by the pre-market move', () => {
    const big = { high: 2.6 } // +30% above the 2.00 open
    const small = { status: 'miss' as const, resultPct: -4, high: 2.06 }
    const morning = [
      ordered(1, 4, { modelRank: 2, ...small }),
      ordered(2, 1, { modelRank: 9, ...big }),
      ordered(3, 2, { modelRank: 1, high: 2.12 }),
      ordered(8, 3, { modelRank: 3, ...big }),
    ]
    const without = [at('2027-01-04', 1, 1, 'hit', 5), at('2027-01-04', 2, 2, 'hit', 5)] // no order that morning
    const fallback = [ordered(1, 1, { ...big })].map((p) => ({ ...p, id: 9, day: '2027-01-06', premarketStatus: 'failed' as const }))
    expect(threeOrdersOf([...morning, ...morning, ...without, ...fallback])).toEqual({
      mornings: 1,
      replayed: 0,
      groups: [
        {
          top: 1,
          ordered: { settled: 1, reached5: 1, reached20: 1 },
          premarket: { settled: 1, reached5: 0, reached20: 0 },
          model: { settled: 1, reached5: 1, reached20: 0 },
        },
        {
          top: 3,
          ordered: { settled: 3, reached5: 3, reached20: 2 },
          premarket: { settled: 3, reached5: 2, reached20: 1 },
          model: { settled: 3, reached5: 2, reached20: 1 },
        },
      ],
    })
  })
  it('counts a high exactly 5% and exactly 20% above the open as reached', () => {
    // 2.205 / 2.1 and 1.2 / 1 fall just under 1.05 and 1.2 in floating point
    const morning = [ordered(1, 1, { open: 2.1, high: 2.205 }), ordered(2, 2, { open: 1, high: 1.2 })]
    expect(threeOrdersOf(morning)?.groups[1].ordered).toEqual({ settled: 2, reached5: 2, reached20: 1 })
  })
  it('has no three orders before the first settled morning with one', () => {
    expect(threeOrdersOf([])).toBeNull()
    expect(threeOrdersOf([at('2027-01-04', 1, 1, 'hit', 5)])).toBeNull()
    expect(threeOrdersOf([ordered(1, 1, { status: 'open', resultPct: null, high: null })])).toBeNull()
  })

  it('names the first morning of the 9:25 order after the day the pre-market order began', () => {
    const before = [at('2026-12-02', 1, 1, 'hit', 5)]
    expect(orderChangedLine([...before, ordered(1, 1)])).toBe(
      "The order changed on Dec 2, 2026: earlier mornings, and mornings whose pre-market prices did not load, are in the model's order. From Jan 5, 2027 a morning is in its 9:25 order when that loaded.",
    )
  })
  it('says which mornings were put in the order afterwards, and never counts one as the first with it', () => {
    const before = [at('2026-12-02', 1, 1, 'hit', 5)]
    const replayed = (day: string) => ordered(1, 1, { id: Number(day.slice(-2)), day, orderReplayed: true })
    const base =
      "The order changed on Dec 2, 2026: earlier mornings, and mornings whose pre-market prices did not load, are in the model's order."
    expect(orderChangedLine([...before, replayed('2026-12-02')])).toBe(
      `${base} The morning of Dec 2, 2026 was put in the 9:25 order afterwards, by a model trained only on earlier mornings.`,
    )
    expect(orderChangedLine([...before, replayed('2026-12-29'), replayed('2026-12-02'), ordered(1, 1)])).toBe(
      `${base} From Jan 5, 2027 a morning is in its 9:25 order when that loaded. The mornings of Dec 2, 2026 to Dec 29, 2026 were put in the 9:25 order afterwards, by a model trained only on earlier mornings.`,
    )
  })
  it('says so above a list that was put in the order afterwards', () => {
    const list = [ordered(1, 2, { orderReplayed: true }), ordered(2, 1, { orderReplayed: true })]
    expect(orderLine(list, orderStateOf(list, `${DAY}T22:00:00Z`, null))).toBe(REPLAYED_LINE)
    expect(REPLAYED_LINE).toBe(
      'Put in the 9:25 order afterwards, by a model trained only on earlier mornings. That morning the page showed another order.',
    )
  })
  it("gives the first stock's 9:25 score with what past mornings at that level showed", () => {
    const list = [ordered(1, 2, { orderScore: 30 }), ordered(2, 1, { orderScore: 22.24 })]
    expect(scoreLine(list)).toBe(
      "The first stock's 9:25 score is 22.2. On 275 past mornings (2022 to Oct 2026) with a score of 21.8 to 24.9, the first stock's high reached +5% above the open on 85%, +10% on 68% and +20% on 44%. Past days, not a forecast.",
    )
    expect(scoreLine([ordered(1, 1, { orderScore: 12 })])).toContain('On 149 past mornings (2022 to Oct 2026) with a score under 15, ')
    expect(scoreLine([ordered(1, 1, { orderScore: 31.26 })])).toContain("score is 31.3. On 129 past mornings (2022 to Oct 2026) with a score of 25 or more, the first stock's high reached +5% above the open on 88%, +10% on 78% and +20% on 53%.")
  })
  it('has no score line without an order, or on a morning whose order has no score', () => {
    expect(scoreLine(waiting)).toBeNull()
    expect(scoreLine([ordered(1, 1), ordered(2, 2, { orderScore: 25 })])).toBeNull()
    expect(scoreLine([])).toBeNull()
  })
  it('puts a score in the level of the figure shown, one decimal', () => {
    const phrases = [9, 14.94, 14.96, 18.84, 18.86, 21.74, 21.76, 24.94, 24.96, 40].map((score) => scoreLevelOf(score).phrase)
    expect(phrases).toEqual([
      'under 15',
      'under 15',
      'of 15 to 18.8',
      'of 15 to 18.8',
      'of 18.9 to 21.7',
      'of 18.9 to 21.7',
      'of 21.8 to 24.9',
      'of 21.8 to 24.9',
      'of 25 or more',
      'of 25 or more',
    ])
  })
  it('keeps the score levels in order over the 1,195 studied mornings, and advises nothing', () => {
    expect(SCORE_LEVELS.map((l) => l.from)).toEqual([-Infinity, 15, 18.9, 21.8, 25])
    expect(SCORE_LEVELS.reduce((sum, l) => sum + l.mornings, 0)).toBe(1195)
    for (const l of SCORE_LEVELS) expect(l.reached5 >= l.reached10 && l.reached10 >= l.reached20).toBe(true)
    expect(SCORE_NOTE).toContain('1,195 replayed mornings')
    expect(`${SCORE_NOTE} ${scoreLine([ordered(1, 1, { orderScore: 20 })])}`).not.toMatch(/\b(buy|sell|invest|should)\b/i)
  })
  it("says how far the first stock leads the second, and how often a #1 that close went higher (owner 2026-12-31)", () => {
    const line = (first: number, second: number) => leadLine([ordered(1, 2, { orderScore: second }), ordered(2, 1, { orderScore: first })])
    expect(line(28.7, 27.1)).toBe('S2 leads S1 by 1.6 points: nearly tied. On 571 past mornings this close, the #1 went higher on 49%.')
    expect(line(28.7, 25.5)).toBe('S2 leads S1 by 3.2 points. On 398 past mornings with a lead of 2 to 5 points, the #1 went higher on 56%.')
    expect(line(28.7, 22.3)).toBe('S2 leads S1 by 6.4 points. On 226 past mornings with a lead of 5 points or more, the #1 went higher on 70%.')
    expect(line(20.04, 20)).toBe('S2 leads S1 by less than 0.1 points: nearly tied. On 571 past mornings this close, the #1 went higher on 49%.')
  })
  it('puts a lead in its band before rounding, so the line always reads right', () => {
    const line = (lead: number) => leadLine([ordered(1, 1, { orderScore: 10 + lead }), ordered(2, 2, { orderScore: 10 })])
    expect(line(2)).toContain('by 2.0 points: nearly tied. On 571 ')
    expect(line(2.04)).toContain('by 2.0 points. On 398 past mornings with a lead of 2 to 5 points')
    expect(line(5)).toContain('by 5.0 points. On 398 past mornings with a lead of 2 to 5 points')
    expect(line(5.04)).toContain('by 5.0 points. On 226 past mornings with a lead of 5 points or more')
  })
  it('has no lead line until both of the first two have a 9:25 score', () => {
    const second = ordered(2, 2, { orderScore: 20 })
    expect(leadLine([ordered(1, 1), second])).toBeNull()
    expect(leadLine([ordered(1, 1, { orderScore: 22 }), ordered(2, 2)])).toBeNull()
    expect(leadLine([ordered(1, 1, { orderScore: 22 }), ordered(3, 3, { orderScore: 20 })])).toBeNull()
    expect(leadLine(waiting)).toBeNull()
    expect(leadLine([])).toBeNull()
  })
  it('counts every studied morning in one lead band, the closest first, and advises nothing', () => {
    expect(LEAD_LEVELS.map((l) => l.upTo)).toEqual([2, 5, Infinity])
    expect(LEAD_LEVELS.reduce((sum, l) => sum + l.mornings, 0)).toBe(1195)
    expect(LEAD_NOTE).toContain('1,195 replayed mornings')
    expect(LEAD_NOTE).not.toMatch(/\b(buy|sell|invest|should)\b/i)
  })
  it("explains the likely high the list shows: the 9:25 one once a pick has it, else the evening's (owner 2026-12-31)", () => {
    const made = ordered(2, 2, { orderHighMidPct: 17.1, orderHighTenthPct: 70.3 })
    expect(likelyHighNote([ordered(1, 1), made])).toBe(LIKELY_HIGH_925_NOTE)
    expect(likelyHighNote([ordered(1, 1)])).toBe(LIKELY_HIGH_NOTE)
    expect(likelyHighNote([])).toBe(LIKELY_HIGH_NOTE)
    expect(LIKELY_HIGH_925_NOTE).toContain("On 1,195 past mornings (2022 to Oct 2026), 52% of the 9:25 order's top 10 went past the first and 13% past the second")
    expect(LIKELY_HIGH_925_NOTE).toContain('Past days, not a forecast.')
    expect(LIKELY_HIGH_925_NOTE).not.toMatch(/\b(buy|sell|invest|should)\b/i)
  })
  it('counts the mornings of the three orders that were ranked afterwards', () => {
    const replayed = ordered(1, 1, { id: 2, day: '2026-12-02', orderReplayed: true })
    expect(threeOrdersOf([ordered(1, 1), replayed])).toMatchObject({ mornings: 2, replayed: 1 })
  })
  it('has the study of its own mornings, which advises nothing', () => {
    expect(CHANCE_STUDY.ordered).toEqual({
      title: 'What past mornings showed',
      label: '232 replayed mornings of 2026 the order had not seen · from the open',
      lines: [
        "The first stock's high reached +5% above the open on 84% of mornings, +10% on 65% and +20% on 44%.",
        "On the same mornings the pre-market order's first stock: 80%, 62% and 37%. The model's own: 80%, 68% and 40%.",
        "The top 3 reached +5% on 80% of picks and +20% on 36%. The pre-market order's: 73% and 30%. The model's: 77% and 36%.",
        "Its lead over the model's own order can still be luck, and on the last 39 of those mornings the pre-market order's first stock reached +5% more often (92% against 82%).",
        'Out at +5%, or at the close without it: about zero after costs in all three orders. Past days, not a forecast; the record below is the real test.',
      ],
    })
  })
})

describe('modelOrderOf and modelRecordOf', () => {
  it("places a pick by its stored model rank, or by its rank on a morning listed in the model's order", () => {
    expect(modelOrderOf({ ...pick(9, 'open', null, 2), modelRank: 3, premarketStatus: 'priced' })).toBe(3)
    expect(modelOrderOf(pick(4, 'open', null, 2))).toBe(4) // no reading, no model rank: listed in the model's order
    expect(modelOrderOf({ ...pick(4, 'open', null, 2), premarketStatus: 'priced' })).toBeNull()
  })
  it("counts the model's own top N, wherever the picks were listed", () => {
    const day = [
      { ...pick(1, 'miss', -10, 2), modelRank: 28, premarketStatus: 'priced' as const },
      { ...pick(2, 'miss', -10, 2), modelRank: 27, premarketStatus: 'priced' as const },
      { ...pick(9, 'hit', 5, 2), modelRank: 3, premarketStatus: 'priced' as const },
      { ...pick(28, 'hit', 5, 2), modelRank: 1, premarketStatus: 'priced' as const },
      { ...pick(27, 'hit', 5, 2), modelRank: 2, premarketStatus: 'priced' as const },
    ]
    expect(modelRecordOf(day, 3)).toMatchObject({ top: 3, settled: 3, hits: 3, dollars: 15, dollarsNet: 9 })
    expect(modelRecordOf(day, 1)).toMatchObject({ top: 1, settled: 1, hits: 1, dollars: 5 }) // the model's #1, listed #28
    expect(recordOf(day, 1)).toMatchObject({ top: 1, settled: 1, hits: 0, dollars: -10 }) // the listed #1
    expect(recordOf(day, 3)).toMatchObject({ top: 3, settled: 2, hits: 0, dollars: -20 })
  })
})

describe('listedRankLine', () => {
  it('says where the pick sits on +5% Chance, only when a model rank was stored', () => {
    expect(listedRankLine({ ...pick(9, 'open', null, 2), modelRank: 3 })).toBe('Listed #9 of 30')
    expect(listedRankLine(pick(4, 'open', null, 2))).toBeNull()
  })
})

describe('dayHighPct', () => {
  it("is a settled pick's day high above its open, in percent", () => {
    expect(dayHighPct(pick(1, 'hit', 5, 2))).toBeCloseTo(10) // 2.00 to 2.20
    expect(dayHighPct(pick(2, 'miss', -10, 2))).toBeCloseTo(2.5) // 2.00 to 2.05
  })
  it('is null while open, with no price, or without an open or high', () => {
    expect(dayHighPct(pick(1, 'open', null, 2))).toBeNull()
    expect(dayHighPct(pick(1, 'no_price', null, 2))).toBeNull()
    expect(dayHighPct({ ...pick(1, 'hit', 5, 2), high: null })).toBeNull()
    expect(dayHighPct({ ...pick(1, 'hit', 5, 2), open: null })).toBeNull()
    expect(dayHighPct({ ...pick(1, 'hit', 5, 2), open: 0 })).toBeNull()
  })
})

describe('testLine', () => {
  it('reads the top 3 test with a real minus sign', () => {
    expect(testLine(model({ from: '2021-01-04', reached: 0.708, avgNetPct: -1.74 }))).toBe(
      "The model's order, in testing since 2021 on stocks still listed today: the top 3 reached +5% on 71% of picks; average after costs −1.7% a pick",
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

describe('chanceNotice', () => {
  const TODAY = '2026-12-01' // a Tuesday in New York
  const ran = (over: { day?: string; error?: string | null; skipped?: string | null } = {}) => ({
    day: TODAY,
    error: null,
    skipped: null,
    ...over,
  })

  it("says nothing when the newest list is today's", () => {
    expect(chanceNotice(TODAY, TODAY, ran())).toBeNull()
    expect(chanceNotice(TODAY, TODAY, null)).toBeNull()
  })
  it("names the newest list's day when this morning's is not stored", () => {
    const text = "This morning's list isn't stored yet. The newest list is from Monday, Nov 30."
    expect(chanceNotice('2026-11-30', TODAY, ran({ day: '2026-11-30' }))).toEqual({ failed: false, text })
    expect(chanceNotice('2026-11-30', TODAY, null)).toEqual({ failed: false, text })
    expect(chanceNotice('2026-11-30', TODAY, ran())).toEqual({ failed: false, text }) // ran, listed nothing
  })
  it("says this morning's check failed, with its error, instead", () => {
    expect(chanceNotice('2026-11-30', TODAY, ran({ error: 'RuntimeError: boom' }))).toEqual({
      failed: true,
      text: "This morning's +5% check failed: RuntimeError: boom",
    })
    expect(chanceNotice(null, TODAY, ran({ error: 'skipped: the universe did not load' }))?.text).toBe(
      "This morning's +5% check failed: skipped: the universe did not load",
    )
  })
  it("says this morning's list was skipped, with the reason", () => {
    expect(chanceNotice('2026-11-30', TODAY, ran({ skipped: 'only 7 of 10 stocks priced for 2026-11-30' }))).toEqual({
      failed: false,
      text: "This morning's list was skipped: only 7 of 10 stocks priced for 2026-11-30",
    })
  })
  it("reads an earlier morning's failure or skip as not run yet", () => {
    const earlier = ran({ day: '2026-11-30', error: 'RuntimeError: boom', skipped: 'no model yet' })
    expect(chanceNotice('2026-11-27', TODAY, earlier)?.text).toBe(
      "This morning's list isn't stored yet. The newest list is from Friday, Nov 27.",
    )
  })
  it('says nothing without any list and nothing wrong this morning (the page says "No list yet.")', () => {
    expect(chanceNotice(null, TODAY, ran())).toBeNull()
    expect(chanceNotice(null, TODAY, null)).toBeNull()
  })
})

describe('modelLine', () => {
  it("gives the model's training day in New York and its last data day", () => {
    expect(modelLine(model())).toBe('Model trained Nov 29, 2026, on data to Nov 27, 2026.')
    expect(modelLine({ ...model(), trainedAt: '2026-11-30T03:00:00Z' })).toBe(
      'Model trained Nov 29, 2026, on data to Nov 27, 2026.', // 10 p.m. on the 29th in New York
    )
  })
})

describe('copy', () => {
  it('is the fixed text', () => {
    expect(CHANCE_LINE).toBe(
      "The model's top 30 by chance, ranked by how far each traded above or below yesterday's close (about 8:25 ET), then again at 9:25 ET by chance, pre-market move and volume together. Results assume buying at the open and selling at +5% or at the close. A paper list: nothing is ordered.",
    )
    expect(STUDY_LINE).toBe(
      "Ranked by the pre-market move, in a 58-morning test (Sep 9 – Nov 30, 2026) the top 5 reached +5% on 75% of picks (the model's order: 69%); average after costs −1.28% a pick (−2.65%).",
    )
    expect(FALLBACK_LINE).toBe('Ranked by the model: pre-market prices did not load.')
    expect(MODEL_ORDER_LINE).toBe("Ranked by the model's chance.")
    expect(EMPTY_LINE).toBe('The first list appears the morning after the next training run.')
    expect(LIKELY_HIGH_NOTE).toBe(
      "Likely high is the model's middle estimate of the day's high above the open: in testing, about half went higher and half did not. For the #1 by the pre-market move it also counts that move, which came closer to the real high on 58 test mornings.",
    )
  })
  it("says the Model top 10 page's 30 stocks are the ones +5% Chance ranks again before the open", () => {
    expect(MODEL_PAGE_LINE).toBe(
      "The same model's top 10 by its own chance of reaching +5% above the open: the same 30 stocks +5% Chance ranks again before the open. Results assume buying at the open and selling at +5% or at the close. A paper list: nothing is ordered.",
    )
  })
  it('says a morning ranked by the pre-market move is the top 10 of the 30', () => {
    expect(PREMARKET_ORDER_LINE).toBe("Ranked by the pre-market move: the top 10 of the model's 30.")
  })
})

describe('bestOf (owner 2026-12-15)', () => {
  /** A morning ranked by the pre-market move whose #1 is the model's #3, priced +25% before the open. */
  const DAY = '2026-12-11'
  const morning = (over: Partial<ChancePick> = {}): ChancePick[] => [
    { ...at(DAY, 1, 3, 'hit', 5), premarketMove: 0.25, ...over },
    { ...at(DAY, 2, 1, 'miss', -3), premarketMove: 0.3 },
    { ...at(DAY, 3, 2, 'hit', 5), premarketMove: 0.1 },
  ]

  it("is the morning's #1 when it is also in the model's top 5 and was up 20% or more before the open", () => {
    expect(bestOf(morning())?.symbol).toBe('S1')
    expect(bestOf(morning({ modelRank: 5, premarketMove: 0.2 }))?.symbol).toBe('S1')
  })
  it("is nothing when the #1 is outside the model's top 5, moved less than +20%, or was not priced", () => {
    expect(bestOf(morning({ modelRank: 6 }))).toBeNull()
    expect(bestOf(morning({ modelRank: null }))).toBeNull()
    expect(bestOf(morning({ premarketMove: 0.1998 }))).toBeNull() // MOBX on Dec 10, 2026: +19.98%
    expect(bestOf(morning({ premarketStatus: 'no_trades', premarketMove: null }))).toBeNull()
  })
  it('is nothing on a morning not ranked by the pre-market move, or without a #1', () => {
    // two of three readings failed: under 80% answered, so the list fell back to the model's order
    const fallback = morning().map((p, i): ChancePick => ({ ...p, premarketStatus: i === 0 ? 'priced' : 'failed' }))
    expect(bestOf(fallback)).toBeNull()
    expect(bestOf(morning().slice(1))).toBeNull()
    expect(bestOf([])).toBeNull()
  })
})

describe('bestRecordOf', () => {
  /** Opened at 2.00: a high of 2.50 is +25%, 2.32 is +16%, 2.21 is +10.5%. */
  const best = (day: string, high: number, status: ChanceStatus = 'hit'): ChancePick => ({
    ...at(day, 1, 2, status, status === 'open' ? null : 5),
    premarketMove: 0.3,
    high: status === 'open' ? null : high,
  })
  const notBest = (day: string): ChancePick => ({ ...at(day, 1, 9, 'hit', 5), premarketMove: 0.3, high: 3 })

  it('counts each settled Best pick and how many got +10%, +15% and +20% above the open', () => {
    const picks = [best('2026-12-11', 2.5), best('2026-12-10', 2.32), best('2026-12-09', 2.21), notBest('2026-12-08')]
    expect(bestRecordOf(picks)).toEqual({ settled: 3, reached10: 3, reached15: 2, reached20: 1 })
  })
  it('leaves out open Best picks and counts a pick given twice once', () => {
    const twice = best('2026-12-11', 2.5)
    expect(bestRecordOf([twice, twice, best('2026-12-15', 0, 'open')])).toEqual({ settled: 1, reached10: 1, reached15: 1, reached20: 1 })
  })
  it('is all zeros with no Best pick', () => {
    expect(bestRecordOf([notBest('2026-12-08')])).toEqual({ settled: 0, reached10: 0, reached15: 0, reached20: 0 })
  })
  it('says what Best is and what the replay found', () => {
    expect(BEST_LINE).toContain("the #1 by the pre-market move (about 8:25 ET) when it is also in the model's top 5 and was up 20% or more then")
    expect(BEST_LINE).toContain('74%')
    // the replay sentence is shared with the movers page's pill (lib/movers MOVER_BEST_LINE)
    expect(BEST_HISTORY).toContain('74% of picks, +15% on 63% and +20% on 49%')
    expect(BEST_LINE).toBe(
      `Best: the #1 by the pre-market move (about 8:25 ET) when it is also in the model's top 5 and was up 20% or more then. ${BEST_HISTORY} The rule was found after looking at that data, so this live record is the real test.`,
    )
  })
})

describe('isStrong (owner 2026-12-15)', () => {
  /** The model's #7, listed #4, priced +25% before the open. */
  const strong = (over: Partial<ChancePick> = {}): ChancePick => ({ ...at('2026-12-11', 4, 7, 'hit', 5), premarketMove: 0.25, ...over })

  it("is a stock in the model's top 10 that was up 20% or more before the open, at any rank here", () => {
    expect(isStrong(strong())).toBe(true)
    expect(isStrong(strong({ modelRank: 10, premarketMove: 0.2 }))).toBe(true)
    expect(isStrong(strong({ rank: 22 }))).toBe(true)
  })
  it("is not a stock outside the model's top 10, under +20%, not priced, or from before the reading", () => {
    expect(isStrong(strong({ modelRank: 11 }))).toBe(false)
    expect(isStrong(strong({ modelRank: null }))).toBe(false)
    expect(isStrong(strong({ premarketMove: 0.1998 }))).toBe(false)
    expect(isStrong(strong({ premarketStatus: 'no_trades', premarketMove: null }))).toBe(false)
    expect(isStrong(strong({ premarketStatus: 'failed' }))).toBe(false)
  })
})

describe('isRunner (owner 2026-12-22)', () => {
  /** The model's #3, listed #24, up 56% the session before (BYSI on Dec 15). */
  const runner = (over: Partial<ChancePick> = {}): ChancePick => ({ ...at('2026-12-15', 24, 3, 'hit', 5), prevChange: 0.56, ...over })

  it("is a stock in the model's top 3 that was up 40% or more the day before, at any rank here", () => {
    expect(isRunner(runner())).toBe(true)
    expect(isRunner(runner({ modelRank: 3, prevChange: 0.4 }))).toBe(true)
    expect(isRunner(runner({ modelRank: 1, prevChange: 4.74 }))).toBe(true)
  })
  it("is not a stock outside the model's top 3, up under 40% the day before, or without a close before it", () => {
    expect(isRunner(runner({ modelRank: 4 }))).toBe(false)
    expect(isRunner(runner({ modelRank: 10, prevChange: 1.2 }))).toBe(false)
    expect(isRunner(runner({ prevChange: 0.3999 }))).toBe(false)
    expect(isRunner(runner({ prevChange: -0.5 }))).toBe(false)
    expect(isRunner(runner({ prevChange: null }))).toBe(false)
  })
  it("takes the model's place from the list on a morning listed in the model's order (no reading, no model rank)", () => {
    expect(isRunner(runner({ modelRank: null, premarketStatus: null, rank: 2 }))).toBe(true)
    expect(isRunner(runner({ modelRank: null, premarketStatus: null, rank: 4 }))).toBe(false)
    expect(isRunner(runner({ modelRank: null, premarketStatus: 'priced' }))).toBe(false)
  })
  it('says Runner is one stock a morning, how it is picked, what the six-year check found, that it lost money as a trade, and that it is past days', () => {
    expect(RUNNER_LINE).toContain('one stock a morning')
    expect(RUNNER_LINE).toContain("the model's top 3 that were up 40% or more the day before")
    expect(RUNNER_LINE).toContain('8-K or 6-K')
    expect(RUNNER_LINE).toContain('72 hours')
    expect(RUNNER_LINE).toContain('the better model place')
    expect(RUNNER_LINE).toContain('26%')
    expect(RUNNER_LINE).toContain('35%')
    expect(RUNNER_LINE).toContain('27% and 33%')
    expect(RUNNER_LINE).toContain('33% against 26%')
    expect(RUNNER_LINE).toContain('2% cost')
    expect(RUNNER_LINE).toContain('Past days, not a forecast.')
  })
})

describe('runnerOf (owner 2026-12-22: one Runner, by no news)', () => {
  /** A Dec 16-like morning: the model's #1 fell the day before; #2 (YAAS-like) and #3 (SVRE-like) rose 65% and 61%. */
  const morning = (over: Record<number, Partial<ChancePick>> = {}): ChancePick[] =>
    [1, 2, 3, 4, 5].map((place) => ({
      ...at('2026-12-16', place + 10, place, 'open', 0),
      id: place,
      symbol: `M${place}`,
      prevChange: place === 1 ? -0.35 : place === 2 ? 0.65 : place === 3 ? 0.61 : 0.9,
      ...over[place],
    }))
  const symbol = (m: ChancePick[]) => runnerOf(m)?.symbol ?? null

  it('is the Runner without SEC news when the others had it', () => {
    expect(symbol(morning({ 2: { secNews: true }, 3: { secNews: false } }))).toBe('M3')
  })
  it('is the better model place when several Runners had no news, or all had news', () => {
    expect(symbol(morning({ 2: { secNews: false }, 3: { secNews: false } }))).toBe('M2')
    expect(symbol(morning({ 2: { secNews: true }, 3: { secNews: true } }))).toBe('M2')
  })
  it('is the better model place on a morning without readings (rows from before the reading, or SEC down)', () => {
    expect(symbol(morning())).toBe('M2')
    expect(symbol(morning({ 3: { secNews: true } }))).toBe('M2')
  })
  it('puts a Runner known to have no news ahead of one not read', () => {
    expect(symbol(morning({ 3: { secNews: false } }))).toBe('M3')
  })
  it("is the only Runner when there is one, news or not, and nothing below the model's top 3 counts", () => {
    expect(symbol(morning({ 2: { prevChange: 0.39 }, 3: { secNews: true } }))).toBe('M3')
    expect(symbol(morning({ 4: { secNews: false } }))).toBe('M2')
  })
  it('is none on a morning without a Runner', () => {
    expect(runnerOf(morning({ 2: { prevChange: 0.1 }, 3: { prevChange: 0.39 } }))).toBeNull()
    expect(runnerOf([])).toBeNull()
  })
})

describe('strongRecordOf', () => {
  /** Opened at 2.00: a high of 2.50 is +25%, 2.32 is +16%, 2.21 is +10.5%, 2.10 is +5%. */
  const strong = (day: string, rank: number, high: number, status: ChanceStatus = 'hit'): ChancePick => ({
    ...at(day, rank, rank + 1, status, status === 'open' ? null : 5),
    premarketMove: 0.3,
    high: status === 'open' ? null : high,
  })
  const weak = (day: string): ChancePick => ({ ...at(day, 5, 12, 'hit', 5), premarketMove: 0.3, high: 3 })

  it('counts every settled Strong stock, several a morning, and how many got +10%, +15% and +20%', () => {
    const picks = [strong('2026-12-11', 1, 2.5), strong('2026-12-11', 2, 2.32), strong('2026-12-10', 1, 2.21), strong('2026-12-09', 3, 2.1), weak('2026-12-09')]
    expect(strongRecordOf(picks)).toEqual({ settled: 4, reached10: 3, reached15: 2, reached20: 1 })
  })
  it('leaves out open Strong stocks and counts a pick given twice once', () => {
    const twice = strong('2026-12-11', 1, 2.5)
    expect(strongRecordOf([twice, twice, strong('2026-12-15', 1, 0, 'open')])).toEqual({ settled: 1, reached10: 1, reached15: 1, reached20: 1 })
  })
  it('is all zeros with no Strong stock', () => {
    expect(strongRecordOf([weak('2026-12-08')])).toEqual({ settled: 0, reached10: 0, reached15: 0, reached20: 0 })
  })
  it('says what Strong is and what the check found', () => {
    expect(STRONG_LINE).toContain("any stock here in the model's top 10 that was up 20% or more at about 8:25 ET")
    expect(STRONG_LINE).toContain('43%')
    // the check's sentences are shared with the movers page's pill (lib/movers MOVER_STRONG_LINE)
    expect(STRONG_HISTORY).toContain('+10% above the open on 66%, +15% on 53% and +20% on 43%')
    expect(STRONG_HISTORY).toContain('Past days, not a forecast.')
    expect(STRONG_LINE).toBe(
      `Strong: any stock here in the model's top 10 that was up 20% or more at about 8:25 ET (Best is the strictest of them). ${STRONG_HISTORY}`,
    )
  })
})

describe('isShortSurge', () => {
  /** A morning ranked by the pre-market move (every reading priced), ranks 1 to 5; the stock at `rank` has `shortDev`. */
  const morning = (shortDev: number | null, rank = 3): ChancePick[] =>
    Array.from({ length: 5 }, (_, i) => ({
      ...at('2026-12-11', i + 1, i + 1, 'open', null),
      ...(i + 1 === rank ? { shortRatio: 0.61, shortDev } : {}),
    }))

  it('uses the spec values: 12.3 points above its average, on the top 3', () => {
    expect(SHORT_SURGE_DEV).toBe(0.123)
    expect(SHORT_SURGE_TOP).toBe(3)
  })
  it('is a top-3 stock whose short share was 12.3 points or more above its average, on a morning ranked by the move', () => {
    const third = morning(0.123)
    expect(isShortSurge(third[2], third)).toBe(true)
    const first = morning(0.4, 1)
    expect(isShortSurge(first[0], first)).toBe(true)
    const second = morning(0.2, 2)
    expect(isShortSurge(second[1], second)).toBe(true)
  })
  it('is not a stock ranked 4th or lower', () => {
    const fourth = morning(0.123, 4)
    expect(isShortSurge(fourth[3], fourth)).toBe(false)
  })
  it('is not a stock under 12.3 points above its average, or without a reading', () => {
    const under = morning(0.1229)
    expect(isShortSurge(under[2], under)).toBe(false)
    const none = morning(null)
    expect(isShortSurge(none[2], none)).toBe(false)
  })
  it('is not a stock on a morning not ranked by the pre-market move', () => {
    // four of five readings failed: under 80% answered, so the list fell back to the model's order
    const fallback = morning(0.3).map((p, i): ChancePick => ({ ...p, premarketStatus: i === 0 ? 'priced' : 'failed' }))
    expect(isShortSurge(fallback[2], fallback)).toBe(false)
    // rows from before the pre-market reading
    const old = morning(0.3).map((p): ChancePick => ({ ...p, premarketStatus: null, modelRank: null }))
    expect(isShortSurge(old[2], old)).toBe(false)
  })
})

describe('shortSurgeRecordOf', () => {
  /** A Short surge stock opened at 2.00: a high of 2.24 is +12%, 2.12 is +6%, 2.06 is +3%. */
  const surge = (day: string, rank: number, high: number, status: ChanceStatus = 'hit'): ChancePick => ({
    ...at(day, rank, rank, status, status === 'open' ? null : 5),
    high: status === 'open' ? null : high,
    shortRatio: 0.58,
    shortDev: 0.2,
  })
  /** Settled and high, but not Short surge: under 12.3 points, or ranked 4th. */
  const plain = (day: string): ChancePick => ({ ...at(day, 2, 2, 'hit', 5), high: 2.5, shortRatio: 0.4, shortDev: 0.05 })
  const fourth = (day: string): ChancePick => ({ ...at(day, 4, 4, 'hit', 5), high: 2.5, shortRatio: 0.7, shortDev: 0.3 })

  it('counts each settled Short surge stock and how many got +5% and +10% above the open', () => {
    const picks = [
      surge('2026-12-11', 1, 2.12), // +6%: reached +5% only
      surge('2026-12-11', 2, 2.24), // +12%: both
      surge('2026-12-10', 3, 2.06), // +3%: neither
      plain('2026-12-10'),
      fourth('2026-12-11'),
    ]
    expect(shortSurgeRecordOf(picks)).toEqual({ settled: 3, reached5: 2, reached10: 1 })
  })
  it('leaves out open Short surge stocks and counts a pick given twice once', () => {
    const twice = surge('2026-12-11', 1, 2.24)
    expect(shortSurgeRecordOf([twice, twice, surge('2026-12-15', 1, 0, 'open')])).toEqual({ settled: 1, reached5: 1, reached10: 1 })
  })
  it('leaves out a morning not ranked by the pre-market move', () => {
    const fallback = [surge('2026-12-11', 1, 2.24), surge('2026-12-11', 2, 2.24)].map(
      (p): ChancePick => ({ ...p, premarketStatus: 'failed' }),
    )
    expect(shortSurgeRecordOf(fallback)).toEqual({ settled: 0, reached5: 0, reached10: 0 })
  })
  it('is all zeros with no Short surge stock', () => {
    expect(shortSurgeRecordOf([plain('2026-12-08'), fourth('2026-12-08')])).toEqual({ settled: 0, reached5: 0, reached10: 0 })
  })
  it('leaves out a settled top-3 pick without a reading (a row from before Short surge)', () => {
    const old: ChancePick = { ...surge('2026-12-11', 1, 2.24), shortRatio: null, shortDev: null }
    expect(shortSurgeRecordOf([old, surge('2026-12-11', 2, 2.12)])).toEqual({ settled: 1, reached5: 1, reached10: 0 })
  })
  it('says what Short surge is and what the check found, as fixed text', () => {
    expect(SHORT_SURGE_LINE).toBe(
      "Short surge: a top-3 stock by the pre-market move whose short-sale share of yesterday's volume (FINRA) was 12 or more points above its own 20-day average. Set on 2021 to 2023 and checked on 2024 to Oct 2026 before it was built: top-3 stocks with it reached +5% above the open on 78%, those without on 66%; on the 45 mornings after, 87% vs 79%. Past days, not a forecast.",
    )
  })
})

/** Heavy volume and Wide range: the same gating as Short surge, each on its own reading. */
const PM_RULES = [
  {
    name: 'Heavy volume',
    field: 'volRatio' as const,
    at: 3.54,
    under: 3.5399,
    is: isHeavyVolume,
    recordOf: heavyVolumeRecordOf,
  },
  {
    name: 'Wide range',
    field: 'pmRange' as const,
    at: 0.268,
    under: 0.2679,
    is: isWideRange,
    recordOf: wideRangeRecordOf,
  },
]

describe('the pre-market volume and range rules', () => {
  it('use the spec values', () => {
    expect(HEAVY_VOLUME_RATIO).toBe(3.54)
    expect(WIDE_RANGE_MIN).toBe(0.268)
  })

  for (const rule of PM_RULES) {
    describe(rule.name, () => {
      /** A morning ranked by the pre-market move (every reading priced), ranks 1 to 5; the stock at `rank` has `value`. */
      const morning = (value: number | null, rank = 2): ChancePick[] =>
        Array.from({ length: 5 }, (_, i) => ({
          ...at('2026-12-11', i + 1, i + 1, 'open', null),
          ...(i + 1 === rank ? { [rule.field]: value } : {}),
        }))

      it('is a rank-2 stock at the threshold on a morning ranked by the move', () => {
        const m = morning(rule.at)
        expect(rule.is(m[1], m)).toBe(true)
        const first = morning(rule.at * 2, 1)
        expect(rule.is(first[0], first)).toBe(true)
        const third = morning(rule.at, 3)
        expect(rule.is(third[2], third)).toBe(true)
      })
      it('is not a stock just under the threshold, or without a reading', () => {
        const under = morning(rule.under)
        expect(rule.is(under[1], under)).toBe(false)
        const none = morning(null)
        expect(rule.is(none[1], none)).toBe(false)
      })
      it('is not a stock ranked 4th or lower', () => {
        const fourth = morning(rule.at * 2, 4)
        expect(rule.is(fourth[3], fourth)).toBe(false)
      })
      it('is not a stock on a morning not ranked by the pre-market move', () => {
        const fallback = morning(rule.at * 2).map((p, i): ChancePick => ({ ...p, premarketStatus: i === 0 ? 'priced' : 'failed' }))
        expect(rule.is(fallback[1], fallback)).toBe(false)
        const old = morning(rule.at * 2).map((p): ChancePick => ({ ...p, premarketStatus: null, modelRank: null }))
        expect(rule.is(old[1], old)).toBe(false)
      })
      it('does not look at the short reading (and Short surge does not look at it)', () => {
        const m = morning(rule.at).map((p): ChancePick => ({ ...p, shortDev: 0.5 }))
        expect(rule.is(m[0], m)).toBe(false)
        expect(isShortSurge(m[1], m)).toBe(true)
      })
    })

    describe(`${rule.name} record`, () => {
      /** A stock carrying the rule, opened at 2.00: a high of 2.24 is +12%, 2.12 is +6%, 2.06 is +3%. */
      const has = (day: string, rank: number, high: number, status: ChanceStatus = 'hit'): ChancePick => ({
        ...at(day, rank, rank, status, status === 'open' ? null : 5),
        high: status === 'open' ? null : high,
        [rule.field]: rule.at,
      })
      const plain = (day: string): ChancePick => ({ ...at(day, 2, 2, 'hit', 5), high: 2.5, [rule.field]: rule.under })
      const fourth = (day: string): ChancePick => ({ ...at(day, 4, 4, 'hit', 5), high: 2.5, [rule.field]: rule.at * 2 })

      it('counts a settled +6% stock in reached5 only and a +12% one in both', () => {
        const picks = [has('2026-12-11', 1, 2.12), has('2026-12-11', 2, 2.24), has('2026-12-10', 3, 2.06), plain('2026-12-10'), fourth('2026-12-11')]
        expect(rule.recordOf(picks)).toEqual({ settled: 3, reached5: 2, reached10: 1 })
      })
      it('leaves out open stocks and counts a pick given twice once', () => {
        const twice = has('2026-12-11', 1, 2.24)
        expect(rule.recordOf([twice, twice, has('2026-12-15', 1, 0, 'open')])).toEqual({ settled: 1, reached5: 1, reached10: 1 })
      })
      it('leaves out a morning not ranked by the pre-market move and rows without a reading', () => {
        const fallback = [has('2026-12-11', 1, 2.24)].map((p): ChancePick => ({ ...p, premarketStatus: 'failed' }))
        expect(rule.recordOf(fallback)).toEqual({ settled: 0, reached5: 0, reached10: 0 })
        const old: ChancePick = { ...has('2026-12-12', 1, 2.24), [rule.field]: null }
        expect(rule.recordOf([old, has('2026-12-12', 2, 2.12)])).toEqual({ settled: 1, reached5: 1, reached10: 0 })
      })
      it('is all zeros with no such stock', () => {
        expect(rule.recordOf([plain('2026-12-08'), fourth('2026-12-08')])).toEqual({ settled: 0, reached5: 0, reached10: 0 })
      })
    })
  }

  it('say what each pill is and what the check found, as the spec\'s fixed text', () => {
    expect(HEAVY_VOLUME_LINE).toBe(
      'Heavy volume: a top-3 stock by the pre-market move whose pre-market dollars traded by 8:00 were at least 3.5 times its usual full-day dollars (median of the last 20 sessions). Set on 2021 to 2023 and checked on 2024 to Oct 2026 before it was built: top-3 stocks with it reached +5% above the open on 79%, those without on 60%; on the 45 mornings after, 86% vs 73%. Most top-3 stocks carry it now. Past days, not a forecast.',
    )
    expect(WIDE_RANGE_LINE).toBe(
      'Wide range: a top-3 stock by the pre-market move whose pre-market range by 8:00 (highest high to lowest low) was at least 27% of its average pre-market price. Set on 2021 to 2023 and checked on 2024 to Oct 2026 before it was built: top-3 stocks with it reached +5% above the open on 81%, those without on 62%; on the 45 mornings after, 87% vs 75%. Past days, not a forecast.',
    )
  })
})
