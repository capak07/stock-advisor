import { longDay } from './dates'
import { nyTime } from './daytrade'
import { fmtPct } from './format'
import type { PremarketStatus } from './premarket'

export type ChanceStatus = 'open' | 'hit' | 'miss' | 'no_price'

/** One stored pick: a stock on the morning list of the day's most likely +5% movers. */
export interface ChancePick {
  id: number
  day: string
  /**
   * The order shown, 1-30: by the pre-market move, biggest first; the model's order (by chance) on a fallback
   * morning and on rows from before the pre-market reading.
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
  "The model's top 30 by chance, ranked by how far each traded above or below yesterday's close before the open (about 8:25 ET). Results assume buying at the open and selling at +5% or at the close. A paper list: nothing is ordered."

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

export const EMPTY_LINE = 'The first list appears the morning after the next training run.'

/** The Model top 10 page's intro (owner 2026-12-07: the model's own top 10 on a page of its own, after +5% Chance). */
export const MODEL_PAGE_LINE =
  "The same model's top 10 by its own chance of reaching +5% above the open, without the pre-market re-ranking: the same 30 stocks +5% Chance ranks by the pre-market move. Results assume buying at the open and selling at +5% or at the close. A paper list: nothing is ordered."

/** Over each morning on the Model top 10 page. */
export const MODEL_TOP_LINE = "Ranked by the model's chance: its top 10 of 30."

export const LIKELY_HIGH_NOTE =
  "Likely high is the model's middle estimate of the day's high above the open: in testing, about half went higher and half did not. For +5% Chance's first stock it also counts the pre-market move, which came closer to the real high on 58 test mornings."

/**
 * The first stock's likely high (owner 2026-12-28, from the 2026-12-08 study): ln(1 + high) = A + B ln(1 + the
 * model's estimate) + C x the pre-market move, the move clipped to [MOVE_MIN, MOVE_MAX] (the study's 1st and 99th
 * percentiles). A median regression fitted on 58 mornings (Sep 9 to Nov 30, 2026), where on the list's first stock
 * it came closer to the real high than the model's own estimate in both halves (about half reached it; the model's
 * own was reached on 69%). Display only: the study found no higher sell target that did better than +5%.
 */
const FIRST_HIGH = { A: -0.0097, B: 1.1119, C: 0.1194, MOVE_MIN: -0.305, MOVE_MAX: 0.764 } as const

/**
 * The likely high shown for a pick, in percent above the open: the model's own estimate, and on +5% Chance's first
 * stock (rank 1 with a priced pre-market move) the estimate that also counts the move (FIRST_HIGH), never below 0.
 * The same pick shows the same number on the Model top 10 page.
 */
export function likelyHighPct(
  p: Pick<ChancePick, 'rank' | 'highMidPct' | 'premarketStatus' | 'premarketMove'>,
): number {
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
 * Past days, not a forecast, and nothing here advises a trade.
 */
export const CHANCE_STUDY: Record<ChanceOrder, ChanceStudy> = {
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
      'With a 5% stop and the likely high as the target: a loss before costs in 4 of the 5 years 2021 to 2025, a gain before costs over the past year, and a loss after 2% costs in every year.',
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

/**
 * The settled picks ranked in the top N as listed (by `rank`), counted and summed at $100 each: every morning
 * since the first list, whatever its order.
 */
export const recordOf = (picks: ChancePick[], top: 1 | 3 | 5 | 10): ChanceTally => tallyOf(picks, top, (p) => p.rank)

/**
 * Which order a list follows: 'listed', +5% Chance's (the stored rank: the pre-market move, or the model's order on a
 * fallback morning); 'model', the model's own order by chance (the Model top 10 page, `modelOrderOf`).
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
 * The line saying how a morning's list was ranked: PREMARKET_ORDER_LINE when by the pre-market move,
 * FALLBACK_LINE when its pre-market prices did not load (readings, fewer than 80% answered), MODEL_ORDER_LINE when
 * its rows carry no reading at all (from before the reading began).
 */
export function orderLine(picks: ChancePick[]): string {
  if (rankedByPremarket(picks)) return PREMARKET_ORDER_LINE
  return picks.some((p) => p.premarketStatus !== null) ? FALLBACK_LINE : MODEL_ORDER_LINE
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

/** The two orders' top N on the same mornings: as listed (by the pre-market move) and the model's. */
export interface ChanceComparison {
  /** The mornings ranked by the pre-market move among the picks given. */
  mornings: number
  listed: ChanceTally
  model: ChanceTally
}

/**
 * The top N as listed (`rank`) against the model's top N (`modelRank`), both from the same mornings: those
 * ranked by the pre-market move. Fallback mornings and rows from before the reading are in neither.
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
export const BEST_LINE = `Best: the #1 here when it is also in the model's top 5 and was up 20% or more before the open. ${BEST_HISTORY} The rule was found after looking at that data, so this live record is the real test.`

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
export const STRONG_LINE = `Strong: any stock here in the model's top 10 that was up 20% or more before the open (Best is the strictest of them). ${STRONG_HISTORY}`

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

/** Short surge's ranks: the top 3 as listed (by the pre-market move). */
export const SHORT_SURGE_TOP = 3

/** Under the record and in the Short surge pill's tooltip: what Short surge is, the check that set it, and its limit. */
export const SHORT_SURGE_LINE =
  "Short surge: a top-3 stock whose short-sale share of yesterday's volume (FINRA) was 12 or more points above its own 20-day average. Set on 2021 to 2023 and checked on 2024 to Oct 2026 before it was built: top-3 stocks with it reached +5% above the open on 78%, those without on 66%; on the 45 mornings after, 87% vs 79%. Past days, not a forecast."

/**
 * A Short surge stock (2026-12-19): on a morning ranked by the pre-market move (`rankedByPremarket` over `morning`, its
 * day's picks), ranked 1, 2 or 3 here, with a short-sale share 12.3 points or more above its own 20-session average.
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
  'Heavy volume: a top-3 stock whose pre-market dollars traded by 8:00 were at least 3.5 times its usual full-day dollars (median of the last 20 sessions). Set on 2021 to 2023 and checked on 2024 to Oct 2026 before it was built: top-3 stocks with it reached +5% above the open on 79%, those without on 60%; on the 45 mornings after, 86% vs 73%. Most top-3 stocks carry it now. Past days, not a forecast.'

/** Under the record and in the Wide range pill's tooltip: what Wide range is and the check that set it. */
export const WIDE_RANGE_LINE =
  'Wide range: a top-3 stock whose pre-market range by 8:00 (highest high to lowest low) was at least 27% of its average pre-market price. Set on 2021 to 2023 and checked on 2024 to Oct 2026 before it was built: top-3 stocks with it reached +5% above the open on 81%, those without on 62%; on the 45 mornings after, 87% vs 75%. Past days, not a forecast.'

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

/** "Listed #9 of 30": where the Model top 10 page's pick sits on +5% Chance; null on a morning listed in the model's
 * order (no model rank stored), where the two are the same. */
export const listedRankLine = (p: ChancePick): string | null => (p.modelRank === null ? null : `Listed #${p.rank} of 30`)

/**
 * The day the order changed (the first morning ranked by the pre-market move; a fallback morning is in the
 * model's order, so it is not that day) in one line; null before it. `picks` may hold a pick twice (the settled
 * picks and the lists overlap): each is counted once, by `id`.
 */
export function orderChangedLine(picks: ChancePick[]): string | null {
  let first: string | null = null
  for (const [day, morning] of byDay(picks)) if (rankedByPremarket(morning) && (first === null || day < first)) first = day
  if (first === null) return null
  return `The order changed on ${longDay(first)}: earlier mornings, and mornings whose pre-market prices did not load, are in the model's order.`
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
