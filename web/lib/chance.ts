import { longDay } from './dates'
import { etClock, nyTime } from './daytrade'
import { fmtPct, fmtPrice } from './format'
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
  top: 3 | 5 | 10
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
  "Likely high is the model's middle estimate of the day's high above the open: in testing, about half went higher and half did not."

/** Whether the day's high got to the likely high; null while open or with no price. */
export function reachedLikelyHigh(p: ChancePick): boolean | null {
  if ((p.status !== 'hit' && p.status !== 'miss') || p.open === null || p.high === null) return null
  return p.high >= p.open * (1 + p.highMidPct / 100)
}

/** A settled pick's day high above its open, in percent (the "high +8.6%" under a hit); null before it settles or
 * without both prices. */
export function dayHighPct(p: ChancePick): number | null {
  if ((p.status !== 'hit' && p.status !== 'miss') || p.open === null || p.high === null || p.open <= 0) return null
  return (p.high / p.open - 1) * 100
}

/** The settled picks whose `rankOf` is in the top N (hit or miss only), counted and summed at $100 each. */
function tallyOf(picks: ChancePick[], top: 3 | 5 | 10, rankOf: (p: ChancePick) => number | null): ChanceTally {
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
export const recordOf = (picks: ChancePick[], top: 3 | 5 | 10): ChanceTally => tallyOf(picks, top, (p) => p.rank)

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
export const modelRecordOf = (picks: ChancePick[], top: 3 | 5 | 10): ChanceTally => tallyOf(picks, top, modelOrderOf)

/** The share of the pool that must answer (`priced` or `no_trades`) for the list to be ranked by the move. */
const MIN_ANSWERED = 0.8

/**
 * Whether one morning's picks were ranked by the pre-market move: they carry readings and at least 80% of them
 * answered (the pipeline's rule, advisor/plus5/live MIN_ANSWERED). False on a fallback morning (the model's
 * order) and on rows from before the reading. Given only a morning's settled picks, the share is of those.
 */
export function rankedByPremarket(picks: ChancePick[]): boolean {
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

/** A pick's pre-market column: the value (its move, or why there is none) and the line under it. */
export interface PremarketCell {
  value: string
  /** The move as a fraction, for its colour; null without one. */
  move: number | null
  sub: string | null
}

/**
 * The pre-market column: a priced move ("+12.3%") over its price and time on New York's clock ("US$1.71 · 8:25
 * AM", either left out when missing); "No trades" over "before the open"; "Unavailable" over "lookup failed"
 * when the lookup failed, or over "move not known" when a priced row has no move. Null on rows from before the reading.
 */
export function premarketCell(p: ChancePick): PremarketCell | null {
  switch (p.premarketStatus) {
    case null:
      return null
    case 'no_trades':
      return { value: 'No trades', move: null, sub: 'before the open' }
    case 'failed':
      return { value: 'Unavailable', move: null, sub: 'lookup failed' }
    case 'priced': {
      if (p.premarketMove === null) return { value: 'Unavailable', move: null, sub: 'move not known' }
      const parts = [
        p.premarketPrice === null ? null : fmtPrice(p.premarketPrice, 'USD'),
        p.premarketAt === null ? null : etClock(p.premarketAt),
      ].filter((part): part is string => part !== null)
      return { value: fmtPct(p.premarketMove * 100), move: p.premarketMove, sub: parts.length ? parts.join(' · ') : null }
    }
  }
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
