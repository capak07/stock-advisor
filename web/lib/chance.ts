import { longDay } from './dates'
import { nyTime } from './daytrade'
import { fmtPct } from './format'
import type { PremarketReading, PremarketStatus } from './premarket'

export type ChanceStatus = 'open' | 'hit' | 'miss' | 'no_price'

/** One stored pick: a stock on the morning list of the day's most likely +5% movers. */
export interface ChancePick {
  id: number
  day: string
  /**
   * The morning run's order, 1-30: by the pre-market move, biggest first; the model's order (by chance) on a fallback
   * morning and on rows from before the pre-market reading. Shown until the day has its 9:25 order (`shownRank`); the
   * pills and the likely high always read this one.
   */
  rank: number
  symbol: string
  name: string | null
  /** A fraction: 0.71 is 71%. */
  chance: number
  /** Percent: the model's middle estimate of the day's high above the open. */
  highMidPct: number
  prevClose: number
  /** A fraction: 0.153 is +15.3%; null without a close before it. */
  prevChange: number | null
  /** Percent: the estimated spread cost. */
  spreadPct: number
  open: number | null
  high: number | null
  close: number | null
  status: ChanceStatus
  /** Percent on the open: 5.0 for a hit, else the close against the open; null until settled. */
  resultPct: number | null
  /** The model's order, 1-30 (1 is the highest chance); null on rows from before the pre-market reading. */
  modelRank: number | null
  /** How the reading before the open came back; null on rows from before it. */
  premarketStatus: PremarketStatus | null
  premarketPrice: number | null
  /** A fraction: 0.123 is +12.3%, on the previous close. */
  premarketMove: number | null
  /** The priced bar's end time. */
  premarketAt: string | null
  /**
   * A fraction: 0.61 is 61%. The stock's short-sale share of volume (FINRA) on the session before the list day; null
   * when it was not read, under 10,000 shares traded, and on rows from before the reading.
   */
  shortRatio: number | null
  /**
   * A fraction: 0.123 is 12.3 points. `shortRatio` minus its mean over the 20 sessions before; null without at least
   * 10 of them, or without `shortRatio`.
   */
  shortDev: number | null
  /**
   * US dollars traded before the open on the list day (Alpaca SIP five-minute bars from 4:00 AM ET, closed by 8:20 AM
   * or 16 minutes before the run); null when not read, and on rows from before the reading.
   */
  pmDollars: number | null
  /** `pmDollars` over the stock's median full-day dollars of the last 20 sessions to T; null without at least 10. */
  volRatio: number | null
  /**
   * A fraction: 0.268 is 26.8%. The pre-market range (highest guarded high to lowest low) over the pre-market VWAP;
   * null with fewer than 2 bars.
   */
  pmRange: number | null
  /**
   * Whether the stock filed an 8-K or 6-K (or an amendment) with the SEC in the 72 hours before the list; read for the
   * model's top 3 only (owner 2026-12-22, for `runnerOf`). Null when not read: below the top 3, SEC gave no answer, or
   * a row from before the reading.
   */
  secNews: boolean | null
  /** The 9:25 order's place, 1-30 (advisor/plus5/order_job); null on a day without one. */
  orderRank: number | null
  /** The last pre-market price by 9:25; null without an order or a pre-market trade. */
  orderPrice: number | null
  /** A fraction, on the previous close; null too when the price is a split's. */
  orderMove: number | null
  /** The end time of that price's bar. */
  orderAt: string | null
  /** Whether the morning was put in this order afterwards; the page showed another one before the open. */
  orderReplayed: boolean
  /**
   * What the 9:25 order ranks by: its model's estimate of the day's high above the open, in percent (0 to 50); null
   * without an order.
   */
  orderScore: number | null
  /**
   * Percent: the middle of the day's high above the open, made at 9:25 on the order's own inputs, so it counts the
   * pre-market trading (owner 2026-12-31). The likely high shown once a pick has it (`likelyHighPct`); null without an
   * order or its models, when the 9:25 price is a split's, and on rows from before migration 0049.
   */
  orderHighMidPct: number | null
  /** Percent: the level above the open about 1 in 10 such stocks go past, made with `orderHighMidPct`, never under it. */
  orderHighTenthPct: number | null
}

/** One top-N group of the newest weekly test; any number is null when its mean ran over nothing. */
export interface ChanceTest {
  picks: number | null
  /** A fraction of the picks that reached +5%. */
  reached: number | null
  avgGrossPct: number | null
  avgNetPct: number | null
  missAvgPct: number | null
  avgMidPct: number | null
  /** A fraction of the picks that reached their likely high. */
  reachedMid: number | null
}

export interface ChanceModel {
  trainedAt: string
  dataTo: string
  /** The first day of the test data. */
  from: string
  top: Record<'1' | '3' | '5' | '10', ChanceTest>
}

/** A top-N group's settled record; every pick is $100 at the open, so a percent is dollars. */
export interface ChanceTally {
  /** The group: 1 is each morning's top stock alone. */
  top: 1 | 3 | 5 | 10
  settled: number
  hits: number
  /** Settled picks whose high got to the likely high. */
  reachedMid: number
  /** The results before costs, in dollars. */
  dollars: number
  /** The results after the estimated spread, in dollars. */
  dollarsNet: number
}

export const CHANCE_LINE =
  "The model's top 30 by chance, ranked by how far each traded above or below yesterday's close (about 8:25 ET), then again at 9:25 ET by chance, pre-market move and volume together. Results assume buying at the open and selling at +5% or at the close. A paper list: nothing is ordered."

/** The 58-morning study of the pre-market order, as fixed text: it is not recomputed. */
export const STUDY_LINE =
  "Ranked by the pre-market move, in a 58-morning test (Sep 9 – Nov 30, 2026) the top 5 reached +5% on 75% of picks (the model's order: 69%); average after costs −1.28% a pick (−2.65%)."

export const FALLBACK_LINE = 'Ranked by the model: pre-market prices did not load.'

/** Under a morning with no pre-market reading at all (from before the reading began): its list is the model's order. */
export const MODEL_ORDER_LINE = "Ranked by the model's chance."

/**
 * Over a morning's list ranked by the pre-market move. No time: the intro says "about 8:25 ET" and each row gives
 * its reading's time.
 */
export const PREMARKET_ORDER_LINE = "Ranked by the pre-market move: the top 10 of the model's 30."

/** Over a morning in its 9:25 order. */
export const ORDERED_LINE = 'Ranked at 9:25 by chance, pre-market move and volume together.'

export const REPLAYED_LINE =
  'Put in the 9:25 order afterwards, by a model trained only on earlier mornings. That morning the page showed another order.'

export const EMPTY_LINE = 'The first list appears the morning after the next training run.'

/** The Model top 10 page's intro (owner 2026-12-07: the model's own top 10 on a page of its own, after +5% Chance). */
export const MODEL_PAGE_LINE =
  "The same model's top 10 by its own chance of reaching +5% above the open: the same 30 stocks +5% Chance ranks again before the open. Results assume buying at the open and selling at +5% or at the close. A paper list: nothing is ordered."

/** Over each morning on the Model top 10 page. */
export const MODEL_TOP_LINE = "Ranked by the model's chance: its top 10 of 30."

export const LIKELY_HIGH_NOTE =
  "Likely high is the model's middle estimate of the day's high above the open: in testing, about half went higher and half did not. For the #1 by the pre-market move it also counts that move, which came closer to the real high on 58 test mornings."

/**
 * The same note over a list whose likely highs were made at 9:25 (owner 2026-12-31, design 2026-12-31-chance-925-high):
 * 1,195 replayed mornings, each year read by models of the years before it.
 */
export const LIKELY_HIGH_925_NOTE =
  "Likely high is made again at 9:25 with the pre-market trading counted: about half of such stocks go past it, and about 1 in 10 past the second figure. On 1,195 past mornings (2022 to Oct 2026), 52% of the 9:25 order's top 10 went past the first and 13% past the second; for its first stock, selling there did no better than selling at +5%. Past days, not a forecast. Mornings without the second figure show the older estimate."

/** What the second figure is: its tooltip. */
export const HIGH_TENTH_NOTE =
  'The level above the open that about 1 in 10 such stocks go past, made at 9:25 with the pre-market trading counted.'

/** The likely-high note for a morning's list: the 9:25 one once any of its picks has that figure. */
export const likelyHighNote = (picks: readonly Pick<ChancePick, 'orderHighMidPct'>[]): string =>
  picks.some((p) => p.orderHighMidPct !== null) ? LIKELY_HIGH_925_NOTE : LIKELY_HIGH_NOTE

/**
 * The first stock's likely high (owner 2026-12-28, from the 2026-12-08 study): ln(1 + high) = A + B ln(1 + the
 * model's estimate) + C x the pre-market move, the move clipped to [MOVE_MIN, MOVE_MAX] (the study's 1st and 99th
 * percentiles). A median regression fitted on 58 mornings (Sep 9 to Nov 30, 2026), where on the list's first stock
 * it came closer to the real high than the model's own estimate in both halves (about half reached it; the model's
 * own was reached on 69%). Display only: the study found no higher sell target that did better than +5%.
 */
const FIRST_HIGH = { A: -0.0097, B: 1.1119, C: 0.1194, MOVE_MIN: -0.305, MOVE_MAX: 0.764 } as const

/**
 * The likely high shown for a pick, in percent above the open: the one made at 9:25 once it has one (owner
 * 2026-12-31). Without it, the model's own estimate, and on +5% Chance's first stock (rank 1 with a priced pre-market
 * move) the estimate that also counts the move (FIRST_HIGH), never below 0. The same pick shows the same number on the
 * Model top 10 page.
 */
export function likelyHighPct(
  p: Pick<ChancePick, 'rank' | 'highMidPct' | 'premarketStatus' | 'premarketMove' | 'orderHighMidPct'>,
): number {
  if (p.orderHighMidPct !== null) return p.orderHighMidPct
  if (p.rank !== 1 || p.premarketStatus !== 'priced' || p.premarketMove === null) return p.highMidPct
  const move = Math.min(Math.max(p.premarketMove, FIRST_HIGH.MOVE_MIN), FIRST_HIGH.MOVE_MAX)
  const log = FIRST_HIGH.A + FIRST_HIGH.B * Math.log1p(p.highMidPct / 100) + FIRST_HIGH.C * move
  return Math.max(Math.expm1(log) * 100, 0)
}

/** Whether the day's high got to the likely high shown (`likelyHighPct`); null while open or with no price. */
export function reachedLikelyHigh(p: ChancePick): boolean | null {
  if ((p.status !== 'hit' && p.status !== 'miss') || p.open === null || p.high === null) return null
  return p.high >= p.open * (1 + likelyHighPct(p) / 100)
}

/** A page's "what past mornings showed" box: its heading, what the numbers cover, and the lines. */
export interface ChanceStudy {
  title: string
  label: string
  lines: readonly string[]
}

/**
 * What past mornings showed for each page's first stock (owner 2026-12-28), from the open on one-minute bars: the
 * replayed lists of Jan 2021 to Dec 2026 (the walk-forward model, ranked by the pre-market move for +5% Chance and by
 * the chance for Model top 10). The last line is the 2026-12-28 test of a 5% stop with the likely high as the target.
 * `ordered` is +5% Chance's box over a morning in its 9:25 order: that order's 2026-12-29 study, on the mornings it was
 * not trained or chosen on (2026 to Oct 8 and Nov 2 to Dec 28). Past days, not a forecast, and nothing here advises a
 * trade.
 */
export const CHANCE_STUDY: Record<ChanceOrder | 'ordered', ChanceStudy> = {
  ordered: {
    title: 'What past mornings showed',
    label: '232 replayed mornings of 2026 the order had not seen · from the open',
    lines: [
      "The first stock's high reached +5% above the open on 84% of mornings, +10% on 65% and +20% on 44%.",
      "On the same mornings the pre-market order's first stock: 80%, 62% and 37%. The model's own: 80%, 68% and 40%.",
      "The top 3 reached +5% on 80% of picks and +20% on 36%. The pre-market order's: 73% and 30%. The model's: 77% and 36%.",
      "Its lead over the model's own order can still be luck, and on the last 39 of those mornings the pre-market order's first stock reached +5% more often (92% against 82%).",
      'Out at +5%, or at the close without it: about zero after costs in all three orders. Past days, not a forecast; the record below is the real test.',
    ],
  },
  listed: {
    title: 'What past mornings showed',
    label: '1,498 replayed mornings, Jan 2021 to Dec 2026 · the first stock, from the open',
    lines: [
      'Its high reached +5% above the open on 71% of mornings, +10% on 52% and +20% on 31%.',
      'It dropped 5% under the open before reaching +5% on 52% of mornings; 48% of those still reached +5% later that day.',
      'When it reached +5%, 57% did so within 5 minutes of the open and 88% within the first hour.',
      "The day's high came within 30 minutes of the open on 54% of mornings. It closed above the open on 37%; the typical close was 4% under the open.",
      'With a 5% stop and the likely high as the target: about flat before costs over 2021 to 2025, a loss over the past year, and a loss after costs in both.',
    ],
  },
  model: {
    title: 'What past mornings showed',
    label: '1,450 replayed mornings, Jan 2021 to Dec 2026 · the first stock, from the open',
    lines: [
      'Its high reached +5% above the open on 72% of mornings, +10% on 54% and +20% on 29%.',
      'It dropped 5% under the open before reaching +5% on 50% of mornings; 47% of those still reached +5% later that day.',
      'When it reached +5%, 48% did so within 5 minutes of the open and 86% within the first hour.',
      "The day's high came within 30 minutes of the open on 48% of mornings. It closed above the open on 43%; the typical close was 2% under the open.",
      "With a 5% stop and the evening's likely high as the target: a loss before costs in 4 of the 5 years 2021 to 2025, a gain before costs over the past year, and a loss after 2% costs in every year.",
    ],
  },
}

/** A settled pick's day high above its open, in percent (the "high +8.6%" under a hit); null before it settles or
 * without both prices. */
export function dayHighPct(p: ChancePick): number | null {
  if ((p.status !== 'hit' && p.status !== 'miss') || p.open === null || p.high === null || p.open <= 0) return null
  return (p.high / p.open - 1) * 100
}

/** The settled picks whose `rankOf` is in the top N (hit or miss only), counted and summed at $100 each. */
function tallyOf(picks: ChancePick[], top: 1 | 3 | 5 | 10, rankOf: (p: ChancePick) => number | null): ChanceTally {
  const tally: ChanceTally = { top, settled: 0, hits: 0, reachedMid: 0, dollars: 0, dollarsNet: 0 }
  for (const p of picks) {
    const rank = rankOf(p)
    if (rank === null || rank > top || (p.status !== 'hit' && p.status !== 'miss') || p.resultPct === null) continue
    tally.settled += 1
    if (p.status === 'hit') tally.hits += 1
    if (reachedLikelyHigh(p) === true) tally.reachedMid += 1
    tally.dollars += p.resultPct
    tally.dollarsNet += p.resultPct - p.spreadPct
  }
  return tally
}

/** The rank +5% Chance shows: the 9:25 order's once the day has one, else the morning run's. */
export const shownRank = (p: Pick<ChancePick, 'rank' | 'orderRank'>): number => p.orderRank ?? p.rank

/**
 * The pre-market reading +5% Chance shows: the 9:25 order's price, move and time (a price without a move is a split's,
 * "move not known"). The morning run's without an order, or when the order has no price for the stock.
 */
export function shownReading(p: ChancePick): PremarketReading & { premarketPrice: number | null } {
  if (p.orderRank === null || p.orderPrice === null) return p
  return {
    premarketStatus: 'priced',
    premarketPrice: p.orderPrice,
    premarketMove: p.orderMove,
    premarketAt: p.orderAt,
  }
}

/**
 * The settled picks ranked in the top N as +5% Chance showed them (`shownRank`), counted and summed at $100 each: every
 * morning since the first list, whatever its order.
 */
export const recordOf = (picks: ChancePick[], top: 1 | 3 | 5 | 10): ChanceTally => tallyOf(picks, top, shownRank)

/**
 * Which order a list follows: 'listed', +5% Chance's (`shownRank`: the 9:25 order; until it is stored, and on a morning
 * without one, the pre-market move, or the model's order on a fallback morning); 'model', the model's own order by
 * chance (the Model top 10 page, `modelOrderOf`).
 */
export type ChanceOrder = 'listed' | 'model'

/**
 * A pick's place in the model's own order (by chance): its stored model rank, or, on a morning from before the
 * pre-market reading (listed in the model's order: Dec 1, 2026 and earlier), its rank. Null for a pick that has
 * neither.
 */
export const modelOrderOf = (p: ChancePick): number | null => p.modelRank ?? (p.premarketStatus === null ? p.rank : null)

/** The settled picks in the model's own top N (`modelOrderOf`), counted and summed at $100 each: every morning since
 * the first list. */
export const modelRecordOf = (picks: ChancePick[], top: 1 | 3 | 5 | 10): ChanceTally => tallyOf(picks, top, modelOrderOf)

/** The share of the pool that must answer (`priced` or `no_trades`) for the list to be ranked by the move. */
const MIN_ANSWERED = 0.8

/**
 * Whether one morning's picks were ranked by the pre-market move: they carry readings and at least 80% of them
 * answered (the pipeline's rule, advisor/plus5/live MIN_ANSWERED). False on a fallback morning (the model's
 * order) and on rows from before the reading. Given only a morning's settled picks, the share is of those.
 */
export function rankedByPremarket(picks: readonly Pick<ChancePick, 'premarketStatus'>[]): boolean {
  const read = picks.filter((p) => p.premarketStatus !== null)
  if (read.length === 0) return false
  const answered = read.filter((p) => p.premarketStatus === 'priced' || p.premarketStatus === 'no_trades').length
  return answered >= MIN_ANSWERED * read.length
}

/**
 * Where a morning's 9:25 order stands: 'ordered'; 'waiting' for it until the 9:30 open; 'missed' after that; 'none'
 * when none was due (no order model yet, or a morning from before the first was trained).
 */
export type OrderState = 'ordered' | 'waiting' | 'missed' | 'none'

/** 9:30 AM, in minutes on New York's clock. */
const OPEN_AT = 9 * 60 + 30

/** One morning's `OrderState` at `nowIso`; `trainedAt` is when the first 9:25 order model kept was trained. */
export function orderStateOf(picks: ChancePick[], nowIso: string, trainedAt: string | null): OrderState {
  if (picks.some((p) => p.orderRank !== null)) return 'ordered'
  const day = picks[0]?.day
  if (day === undefined || trainedAt === null || nyTime(trainedAt).day >= day) return 'none'
  const now = nyTime(nowIso)
  return now.day < day || (now.day === day && now.minutes < OPEN_AT) ? 'waiting' : 'missed'
}

/**
 * The line saying how a morning's list is ranked. In its 9:25 order: ORDERED_LINE. Without one (`state` 'none'):
 * PREMARKET_ORDER_LINE when by the pre-market move, FALLBACK_LINE when its pre-market prices did not load (readings,
 * fewer than 80% answered), MODEL_ORDER_LINE when its rows carry no reading at all (from before the reading began).
 * While the order is due ('waiting') or did not come ('missed') the line says so as well; `today` is whether the
 * morning is today's.
 */
export function orderLine(picks: ChancePick[], state: OrderState = 'none', today = true): string {
  if (state === 'ordered') return picks.some((p) => p.orderReplayed) ? REPLAYED_LINE : ORDERED_LINE
  const byMove = rankedByPremarket(picks)
  if (state === 'waiting')
    return `${byMove ? 'Ranked by the pre-market move for now.' : FALLBACK_LINE} The 9:25 order replaces it just before the open.`
  if (state === 'missed')
    return `The 9:25 order did not load ${today ? 'today' : 'that morning'}. ${byMove ? 'Ranked by the pre-market move.' : FALLBACK_LINE}`
  if (byMove) return PREMARKET_ORDER_LINE
  return picks.some((p) => p.premarketStatus !== null) ? FALLBACK_LINE : MODEL_ORDER_LINE
}

/** A band of the first stock's 9:25 score, with how the first stock's past mornings in it went. */
export interface ScoreLevel {
  /** The band's lowest score, as shown (one decimal); the next band's `from` ends it. */
  from: number
  /** How the band reads after "with a score ". */
  phrase: string
  mornings: number
  /** The percent of those mornings whose high reached +5%, +10% and +20% above the open. */
  reached5: number
  reached10: number
  reached20: number
}

/**
 * How the 9:25 order's first stock did by its score (owner 2026-12-29): the 1,195 replayed mornings of Jan 4, 2022 to
 * Oct 8, 2026, each year ranked by a model of the mornings before it; the day's high above the open. The bands are the
 * 2026-12-29 study's (18.9 and 21.8 were the 2022 to 2024 median and upper quartile of the first stock's score) and
 * read alike in 2022 to 2024 and in 2025 to 2026. Display only: nothing here advises a trade.
 */
export const SCORE_LEVELS: readonly ScoreLevel[] = [
  { from: -Infinity, phrase: 'under 15', mornings: 149, reached5: 66, reached10: 43, reached20: 15 },
  { from: 15, phrase: 'of 15 to 18.8', mornings: 322, reached5: 72, reached10: 52, reached20: 30 },
  { from: 18.9, phrase: 'of 18.9 to 21.7', mornings: 320, reached5: 83, reached10: 64, reached20: 44 },
  { from: 21.8, phrase: 'of 21.8 to 24.9', mornings: 275, reached5: 85, reached10: 68, reached20: 44 },
  { from: 25, phrase: 'of 25 or more', mornings: 129, reached5: 88, reached10: 78, reached20: 53 },
]

/** What the score is and where its past mornings come from: the score line's tooltip. */
export const SCORE_NOTE =
  "The score is what the 9:25 order ranks by: its estimate of the day's high above the open, from the chance, the pre-market move and volume. The past mornings are 1,195 replayed mornings, Jan 2022 to Oct 2026, each ranked by a model of the mornings before it. A newly trained model can shift the scores a little."

const oneDecimal = (value: number) => Math.round(value * 10) / 10

/** The band a score falls in, by the figure shown (one decimal). */
export function scoreLevelOf(score: number): ScoreLevel {
  const shown = oneDecimal(score)
  return SCORE_LEVELS.findLast((level) => shown >= level.from) ?? SCORE_LEVELS[0]
}

/**
 * The first stock's 9:25 score and what past mornings at that level showed (owner 2026-12-29); null on a morning
 * without the 9:25 order, or whose order was stored without a score.
 */
export function scoreLine(picks: ChancePick[]): string | null {
  const score = picks.find((p) => p.orderRank === 1)?.orderScore ?? null
  if (score === null) return null
  const level = scoreLevelOf(score)
  return `The first stock's 9:25 score is ${oneDecimal(score).toFixed(1)}. On ${level.mornings} past mornings (2022 to Oct 2026) with a score ${level.phrase}, the first stock's high reached +5% above the open on ${level.reached5}%, +10% on ${level.reached10}% and +20% on ${level.reached20}%. Past days, not a forecast.`
}

/** A band of the first stock's lead over the second, with how those mornings went. */
export interface LeadLevel {
  /** The band's widest lead, in points of the 9:25 score and before rounding; the next band starts above it. */
  upTo: number
  /** Whether the line calls the two nearly tied. */
  tied: boolean
  /** How the band reads after "past mornings ". */
  phrase: string
  mornings: number
  /** The percent of those mornings on which the first stock's high above the open was the bigger of the two. */
  higher: number
}

/**
 * How often the 9:25 order's first stock went higher than its second, by the gap between their scores (owner
 * 2026-12-31): the 1,195 replayed mornings of SCORE_LEVELS. Up to 2 points it was about even in every year (45% to 53%),
 * and nothing tested told the two apart (design 2026-12-31-chance-925-high). Display only: nothing here advises a trade.
 */
export const LEAD_LEVELS: readonly LeadLevel[] = [
  { upTo: 2, tied: true, phrase: 'this close', mornings: 571, higher: 49 },
  { upTo: 5, tied: false, phrase: 'with a lead of 2 to 5 points', mornings: 398, higher: 56 },
  { upTo: Infinity, tied: false, phrase: 'with a lead of 5 points or more', mornings: 226, higher: 70 },
]

/** What the lead is and where its past mornings come from: the lead line's tooltip. */
export const LEAD_NOTE =
  "The lead is the gap between the first two stocks' 9:25 scores. Went higher: its day's high above the open was the bigger of the two. The past mornings are the same 1,195 replayed mornings as the score's, Jan 2022 to Oct 2026."

/**
 * How far the first stock leads the second in the 9:25 order, and how often a #1 with such a lead went higher (owner
 * 2026-12-31); null until both have a score.
 */
export function leadLine(picks: ChancePick[]): string | null {
  const first = picks.find((p) => p.orderRank === 1)
  const second = picks.find((p) => p.orderRank === 2)
  if (!first || !second || first.orderScore === null || second.orderScore === null) return null
  const lead = first.orderScore - second.orderScore
  const level = LEAD_LEVELS.find((l) => lead <= l.upTo) ?? LEAD_LEVELS[LEAD_LEVELS.length - 1]
  const points = oneDecimal(lead) > 0 ? oneDecimal(lead).toFixed(1) : 'less than 0.1'
  return `${first.symbol} leads ${second.symbol} by ${points} points${level.tied ? ': nearly tied' : ''}. On ${level.mornings} past mornings ${level.phrase}, the #1 went higher on ${level.higher}%.`
}

/** A folded morning's line, in parts so the count can stand out: "Top 3: " "2 of 3" " reached +5%". */
export interface TopLine {
  lead: string
  /** Null with nothing settled: the lead then reads "Top 3: no settled picks". */
  count: string | null
  tail: string
}

export function topLine(t: ChanceTally): TopLine {
  if (t.settled === 0) return { lead: `Top ${t.top}: no settled picks`, count: null, tail: '' }
  return { lead: `Top ${t.top}: `, count: `${t.hits} of ${t.settled}`, tail: ' reached +5%' }
}

/** Picks grouped by morning, each pick once (by `id`): the same pick can come from two sources. */
function byDay(picks: ChancePick[]): Map<string, ChancePick[]> {
  const seen = new Set<number>()
  const days = new Map<string, ChancePick[]>()
  for (const p of picks) {
    if (seen.has(p.id)) continue
    seen.add(p.id)
    const day = days.get(p.day)
    if (day) day.push(p)
    else days.set(p.day, [p])
  }
  return days
}

/** The two orders' top N on the same mornings: by the pre-market move (`listed`) and the model's. */
export interface ChanceComparison {
  /** The mornings ranked by the pre-market move among the picks given. */
  mornings: number
  listed: ChanceTally
  model: ChanceTally
}

/**
 * The top N by the pre-market move (`rank`) against the model's top N (`modelRank`), both from the same mornings:
 * those the morning run ranked by the move, whatever the 9:25 order did after. Fallback mornings and rows from before
 * the reading are in neither.
 */
export function comparisonOf(picks: ChancePick[], top: 3 | 5): ChanceComparison {
  const ranked = [...byDay(picks).values()].filter(rankedByPremarket)
  const rows = ranked.flat()
  return {
    mornings: ranked.length,
    listed: tallyOf(rows, top, (p) => p.rank),
    model: tallyOf(rows, top, (p) => p.modelRank),
  }
}

/** One order's settled picks: how many, and how many got +5% and +20% above the open (their day high). */
export interface OrderTally {
  settled: number
  reached5: number
  reached20: number
}

/** The 9:25 order beside the two it was made from, on the same mornings: each one's top stock and top 3. */
export interface ThreeOrders {
  mornings: number
  /** How many of the mornings were put in the 9:25 order afterwards. */
  replayed: number
  groups: { top: 1 | 3; ordered: OrderTally; premarket: OrderTally; model: OrderTally }[]
}

/**
 * The three orders on the settled mornings that have all of them: a 9:25 order, and a morning run's order by the
 * pre-market move (`rankedByPremarket`). Null before the first. The 9:25 order is judged on this after 60 mornings
 * ranked before the open (not `orderReplayed`): it stays if its top 3 reached +5% at least as often as the pre-market
 * order's.
 */
export function threeOrdersOf(picks: ChancePick[]): ThreeOrders | null {
  const mornings = [...byDay(picks).values()]
    .filter((morning) => rankedByPremarket(morning) && morning.some((p) => p.orderRank !== null))
    .map((morning) => morning.filter((p) => dayHighPct(p) !== null))
    .filter((settled) => settled.length > 0)
  if (mornings.length === 0) return null
  const rows = mornings.flat()
  const tally = (top: number, rankOf: (p: ChancePick) => number | null): OrderTally => {
    const own = rows.filter((p) => (rankOf(p) ?? Infinity) <= top)
    return {
      settled: own.length,
      reached5: own.filter((p) => p.status === 'hit').length,
      reached20: own.filter((p) => dayHighPct(p)! >= 20 - 1e-9).length, // 1.2 / 1 is just under 1.2 in floating point
    }
  }
  return {
    mornings: mornings.length,
    replayed: mornings.filter((morning) => morning.some((p) => p.orderReplayed)).length,
    groups: ([1, 3] as const).map((top) => ({
      top,
      ordered: tally(top, (p) => p.orderRank),
      premarket: tally(top, (p) => p.rank),
      model: tally(top, (p) => p.modelRank),
    })),
  }
}

/** Best's pre-market move: +20% or more on the previous close (a fraction, as `premarketMove`). */
export const BEST_MOVE = 0.2

/** Best's model rank: in the model's top 5. */
export const BEST_MODEL_TOP = 5

/** What a pick's Best and Strong tests read (`bestOf`, `isStrong`): the movers page reads these four alone. */
export type PillPick = Pick<ChancePick, 'rank' | 'modelRank' | 'premarketStatus' | 'premarketMove'>

/** The replay that found Best, as a sentence: in the Best pill's tooltip here and on the movers page (lib/movers). */
export const BEST_HISTORY =
  'In a six-year replay (2021 to Oct 2026, about one morning in six) its high reached +10% above the open on 74% of picks, +15% on 63% and +20% on 49%.'

/** Under the record and in the Best pill's tooltip: what Best is, the replay that found it, and its limit. */
export const BEST_LINE = `Best: the #1 by the pre-market move (about 8:25 ET) when it is also in the model's top 5 and was up 20% or more then. ${BEST_HISTORY} The rule was found after looking at that data, so this live record is the real test.`

/**
 * A morning's Best pick (owner 2026-12-15): its #1 by the pre-market move, on a morning ranked by it
 * (`rankedByPremarket`), when that pick is also in the model's top 5 and its priced pre-market move is +20% or more.
 * Null otherwise: a fallback morning, rows from before the reading, or a #1 that misses either test.
 */
export function bestOf<P extends PillPick>(morning: readonly P[]): P | null {
  if (!rankedByPremarket(morning)) return null
  const top = morning.find((p) => p.rank === 1)
  if (!top || top.modelRank === null || top.modelRank > BEST_MODEL_TOP) return null
  if (top.premarketStatus !== 'priced' || top.premarketMove === null || !(top.premarketMove >= BEST_MOVE)) return null
  return top
}

/** The settled Best picks and how many of them got +10%, +15% and +20% above the open (their day high). */
export interface BestTally {
  settled: number
  reached10: number
  reached15: number
  reached20: number
}

/**
 * The Best picks' record (owner 2026-12-15: only the high counts): every morning among `picks` (each pick once, by
 * `id`), its Best pick (`bestOf`) when settled, and how many got +10%, +15% and +20% above the open (`dayHighPct`).
 */
export function bestRecordOf(picks: ChancePick[]): BestTally {
  const tally: BestTally = { settled: 0, reached10: 0, reached15: 0, reached20: 0 }
  for (const morning of byDay(picks).values()) {
    const best = bestOf(morning)
    const high = best ? dayHighPct(best) : null
    if (high === null) continue
    tally.settled += 1
    if (high >= 10) tally.reached10 += 1
    if (high >= 15) tally.reached15 += 1
    if (high >= 20) tally.reached20 += 1
  }
  return tally
}

/** Strong's pre-market move: +20% or more on the previous close (a fraction, as `premarketMove`). */
export const STRONG_MOVE = 0.2

/** Strong's model rank: in the model's top 10. */
export const STRONG_MODEL_TOP = 10

/** The check that tested Strong and its limit: in the Strong pill's tooltip here and on the movers page (lib/movers). */
export const STRONG_HISTORY =
  "The rule was set on 2021 to 2023 and checked on 2024 to Oct 2026 before it was built: there its stocks' high reached +10% above the open on 66%, +15% on 53% and +20% on 43% (41% to 46% in every year; the whole list of 30: 17%). Past days, not a forecast."

/** Under the record and in the Strong pill's tooltip: what Strong is, the replay that tested it, and its limit. */
export const STRONG_LINE = `Strong: any stock here in the model's top 10 that was up 20% or more at about 8:25 ET (Best is the strictest of them). ${STRONG_HISTORY}`

/**
 * A Strong stock (owner 2026-12-15): in the model's top 10 with a priced pre-market move of +20% or more. Per stock,
 * on any morning and at any rank here (the page's order does not matter); rows from before the pre-market reading
 * have no model rank, so never.
 */
export function isStrong(p: PillPick): boolean {
  if (p.modelRank === null || p.modelRank > STRONG_MODEL_TOP) return false
  return p.premarketStatus === 'priced' && p.premarketMove !== null && p.premarketMove >= STRONG_MOVE
}

/** Runner's previous-day move: up 40% or more on the close before (a fraction, as `prevChange`). */
export const RUNNER_PREV = 0.4

/** Runner's model place: in the model's top 3 (`modelOrderOf`; owner 2026-12-22: below it the moves were weaker). */
export const RUNNER_MODEL_TOP = 3

/** In the Runner pill's tooltip (Model top 10): what Runner is, how the one is picked, the check behind it, and its limit. */
export const RUNNER_LINE =
  "Runner: one stock a morning. Of the model's top 3 that were up 40% or more the day before, the one that filed no company announcement with the SEC (an 8-K or 6-K) in the 72 hours before the list; if several did not, or all did, the better model place. Checked on 2021 to Oct 2026: its high reached +20% above the open on 26% (2021 to 2023) and 35% (2024 to Oct 2026), against 27% and 33% for all Runners; of the model's top 3, stocks without such news 33% against 26% with it (2024 to Oct 2026). Most still fade: buying at the open and selling at +20% (else at the close) lost about 0.6% a trade after a 2% cost (all Runners 1.4%). Past days, not a forecast."

/**
 * A Runner (owner 2026-12-22, after BYSI, SVRE, SKIL, WIMI, EUDA and DOGZ): in the model's top 3 (`modelOrderOf`: its
 * stored rank, or the list's on a morning listed in the model's order) and up 40% or more the session before. Per
 * stock, at any place on +5% Chance; never without a close before it.
 */
export function isRunner(p: ChancePick): boolean {
  const place = modelOrderOf(p)
  if (place === null || place > RUNNER_MODEL_TOP) return false
  return p.prevChange !== null && p.prevChange >= RUNNER_PREV
}

/**
 * The morning's one Runner (owner 2026-12-22: "we want one runner"): of its `isRunner` stocks, the one known to have
 * filed no 8-K or 6-K in the 72 hours before the list (`secNews` false); among several such, or when none is (news, or
 * not read), the better model place. None without a Runner.
 */
export function runnerOf(morning: ChancePick[]): ChancePick | null {
  const key = (p: ChancePick) => [p.secNews === false ? 0 : 1, modelOrderOf(p) ?? Infinity]
  const runners = morning.filter(isRunner).map((p) => ({ p, k: key(p) }))
  runners.sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1])
  return runners[0]?.p ?? null
}

/** The settled Strong stocks and how many of them got +10%, +15% and +20% above the open (their day high). */
export type StrongTally = BestTally

/**
 * The Strong stocks' record: every pick among `picks` (each once, by `id`) that is Strong (`isStrong`) and settled,
 * and how many got +10%, +15% and +20% above the open (`dayHighPct`). A morning can hold several.
 */
export function strongRecordOf(picks: ChancePick[]): StrongTally {
  const tally: StrongTally = { settled: 0, reached10: 0, reached15: 0, reached20: 0 }
  for (const morning of byDay(picks).values())
    for (const p of morning) {
      const high = isStrong(p) ? dayHighPct(p) : null
      if (high === null) continue
      tally.settled += 1
      if (high >= 10) tally.reached10 += 1
      if (high >= 15) tally.reached15 += 1
      if (high >= 20) tally.reached20 += 1
    }
  return tally
}

/** Short surge's reading: the short-sale share 12.3 points or more above its 20-session average (a fraction, as
 * `shortDev`). */
export const SHORT_SURGE_DEV = 0.123

/** Short surge's ranks: the top 3 by the pre-market move (`rank`, whatever the 9:25 order did after). */
export const SHORT_SURGE_TOP = 3

/** Under the record and in the Short surge pill's tooltip: what Short surge is, the check that set it, and its limit. */
export const SHORT_SURGE_LINE =
  "Short surge: a top-3 stock by the pre-market move whose short-sale share of yesterday's volume (FINRA) was 12 or more points above its own 20-day average. Set on 2021 to 2023 and checked on 2024 to Oct 2026 before it was built: top-3 stocks with it reached +5% above the open on 78%, those without on 66%; on the 45 mornings after, 87% vs 79%. Past days, not a forecast."

/**
 * A Short surge stock (2026-12-19): on a morning ranked by the pre-market move (`rankedByPremarket` over `morning`, its
 * day's picks), ranked 1, 2 or 3 by it, with a short-sale share 12.3 points or more above its own 20-session average.
 * It can carry Best or Strong too. Never on a fallback morning, on rows from before the pre-market reading, or
 * without a reading.
 */
export function isShortSurge(p: ChancePick, morning: ChancePick[]): boolean {
  if (p.rank > SHORT_SURGE_TOP || p.shortDev === null || !(p.shortDev >= SHORT_SURGE_DEV)) return false
  return rankedByPremarket(morning)
}

/** The settled stocks carrying a top-3 pill (Short surge, Heavy volume, Wide range) and how many of them got +5% and
 * +10% above the open (their day high). */
export type PillTally = { settled: number; reached5: number; reached10: number }

/** The settled Short surge stocks and how many of them got +5% and +10% above the open (their day high). */
export type ShortSurgeTally = PillTally

/**
 * A top-3 pill's record: every morning among `picks` (each pick once, by `id`), each of its stocks that `has` the pill
 * (against that morning) when settled, and how many got +5% and +10% above the open (`dayHighPct`).
 */
function pillRecordOf(picks: ChancePick[], has: (p: ChancePick, morning: ChancePick[]) => boolean): PillTally {
  const tally: PillTally = { settled: 0, reached5: 0, reached10: 0 }
  for (const morning of byDay(picks).values())
    for (const p of morning) {
      const high = has(p, morning) ? dayHighPct(p) : null
      if (high === null) continue
      tally.settled += 1
      if (high >= 5) tally.reached5 += 1
      if (high >= 10) tally.reached10 += 1
    }
  return tally
}

/**
 * The Short surge stocks' record: every morning among `picks` (each pick once, by `id`), each of its Short surge stocks
 * (`isShortSurge` against that morning) when settled, and how many got +5% and +10% above the open (`dayHighPct`).
 * A morning can hold up to three.
 */
export const shortSurgeRecordOf = (picks: ChancePick[]): ShortSurgeTally => pillRecordOf(picks, isShortSurge)

/** Heavy volume's reading: pre-market dollars 3.54 or more times the stock's median full-day dollars (`volRatio`). */
export const HEAVY_VOLUME_RATIO = 3.54

/** Wide range's reading: a pre-market range 26.8% or more of the pre-market VWAP (a fraction, as `pmRange`). */
export const WIDE_RANGE_MIN = 0.268

/** Under the record and in the Heavy volume pill's tooltip: what Heavy volume is, the check that set it, and its limit. */
export const HEAVY_VOLUME_LINE =
  'Heavy volume: a top-3 stock by the pre-market move whose pre-market dollars traded by 8:00 were at least 3.5 times its usual full-day dollars (median of the last 20 sessions). Set on 2021 to 2023 and checked on 2024 to Oct 2026 before it was built: top-3 stocks with it reached +5% above the open on 79%, those without on 60%; on the 45 mornings after, 86% vs 73%. Most top-3 stocks carry it now. Past days, not a forecast.'

/** Under the record and in the Wide range pill's tooltip: what Wide range is and the check that set it. */
export const WIDE_RANGE_LINE =
  'Wide range: a top-3 stock by the pre-market move whose pre-market range by 8:00 (highest high to lowest low) was at least 27% of its average pre-market price. Set on 2021 to 2023 and checked on 2024 to Oct 2026 before it was built: top-3 stocks with it reached +5% above the open on 81%, those without on 62%; on the 45 mornings after, 87% vs 75%. Past days, not a forecast.'

/**
 * A Heavy volume stock (2026-12-19): the same gating as Short surge (ranked 1, 2 or 3 on a morning ranked by the
 * pre-market move), with pre-market dollars 3.54 or more times its median full-day dollars. Never without a reading.
 */
export function isHeavyVolume(p: ChancePick, morning: ChancePick[]): boolean {
  if (p.rank > SHORT_SURGE_TOP || p.volRatio === null || !(p.volRatio >= HEAVY_VOLUME_RATIO)) return false
  return rankedByPremarket(morning)
}

/**
 * A Wide range stock (2026-12-19): the same gating as Short surge (ranked 1, 2 or 3 on a morning ranked by the
 * pre-market move), with a pre-market range 26.8% or more of its pre-market VWAP. Never without a reading.
 */
export function isWideRange(p: ChancePick, morning: ChancePick[]): boolean {
  if (p.rank > SHORT_SURGE_TOP || p.pmRange === null || !(p.pmRange >= WIDE_RANGE_MIN)) return false
  return rankedByPremarket(morning)
}

/** The Heavy volume stocks' record, counted as Short surge's (`pillRecordOf`). */
export const heavyVolumeRecordOf = (picks: ChancePick[]): PillTally => pillRecordOf(picks, isHeavyVolume)

/** The Wide range stocks' record, counted as Short surge's (`pillRecordOf`). */
export const wideRangeRecordOf = (picks: ChancePick[]): PillTally => pillRecordOf(picks, isWideRange)

/** "Model #4 of 30"; null on rows from before the pre-market reading. */
export const modelRankLine = (p: ChancePick): string | null =>
  p.modelRank === null ? null : `Model #${p.modelRank} of 30`

/** "Listed #9 of 30": where the Model top 10 page's pick sits on +5% Chance (the rank shown there); null on a
 * morning listed in the model's order (no model rank stored), where the two are the same. */
export const listedRankLine = (p: ChancePick): string | null => (p.modelRank === null ? null : `Listed #${shownRank(p)} of 30`)

/**
 * The days the order changed: the first morning ranked by the pre-market move (a fallback morning is in the
 * model's order, so it is not that day), null before it, then the first morning whose 9:25 order was there before the
 * open, and the mornings put in it afterwards. `picks` may hold a pick twice (the settled picks and the lists overlap):
 * each is counted once, by `id`.
 */
export function orderChangedLine(picks: ChancePick[]): string | null {
  let first: string | null = null
  let ordered: string | null = null
  const replayed: string[] = []
  for (const [day, morning] of byDay(picks)) {
    if (rankedByPremarket(morning) && (first === null || day < first)) first = day
    if (morning.some((p) => p.orderReplayed)) replayed.push(day)
    else if (morning.some((p) => p.orderRank !== null) && (ordered === null || day < ordered)) ordered = day
  }
  if (first === null) return null
  const line = `The order changed on ${longDay(first)}: earlier mornings, and mornings whose pre-market prices did not load, are in the model's order.`
  const live = ordered === null ? '' : ` From ${longDay(ordered)} a morning is in its 9:25 order when that loaded.`
  if (replayed.length === 0) return line + live
  replayed.sort()
  const [from, to] = [longDay(replayed[0]), longDay(replayed[replayed.length - 1])]
  const which = replayed.length === 1 ? `The morning of ${from} was` : `The mornings of ${from} to ${to} were`
  return `${line}${live} ${which} put in the 9:25 order afterwards, by a model trained only on earlier mornings.`
}

/** The newest test's top 3 (the model's order) in one line; empty when the test has no top 3 result. */
export function testLine(model: ChanceModel): string {
  const { reached, avgNetPct } = model.top['3']
  if (reached === null || avgNetPct === null) return ''
  return (
    `The model's order, in testing since ${model.from.slice(0, 4)} on stocks still listed today: the top 3 reached +5% on ` +
    `${Math.round(reached * 100)}% of picks; average after costs ${fmtPct(avgNetPct)} a pick`
  )
}

/** "Model trained Nov 29, 2026, on data to Nov 27, 2026." (the training day on New York's clock) */
export const modelLine = (model: ChanceModel): string =>
  `Model trained ${longDay(nyTime(model.trainedAt).day)}, on data to ${longDay(model.dataTo)}.`

/**
 * The latest pre-open run's +5% stage: its New York day, its error (`plus5_error`) and why it listed nothing
 * (`plus5.skipped`). Null before the first.
 */
export type ChanceCheck = { day: string; error: string | null; skipped: string | null } | null

/** "Monday, Nov 30" */
const listDay = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' })

/**
 * What the page says when the newest list is not `today`'s (New York): this morning's stage failed, or it was
 * skipped and why, or else the list is not stored yet and which day the newest is from. Null when the newest
 * list is today's, or when there is no list and nothing went wrong this morning (the page says "No list yet.").
 * A failure or skip on an earlier morning reads as this morning's not stored yet.
 */
export function chanceNotice(newestDay: string | null, today: string, check: ChanceCheck): { failed: boolean; text: string } | null {
  if (newestDay === today) return null
  const thisMorning = check !== null && check.day === today ? check : null
  if (thisMorning?.error) return { failed: true, text: `This morning's +5% check failed: ${thisMorning.error}` }
  if (thisMorning?.skipped) return { failed: false, text: `This morning's list was skipped: ${thisMorning.skipped}` }
  if (newestDay === null) return null
  return { failed: false, text: `This morning's list isn't stored yet. The newest list is from ${listDay(newestDay)}.` }
}
