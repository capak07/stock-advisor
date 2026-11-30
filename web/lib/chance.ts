import { longDay } from './dates'
import { nyTime } from './daytrade'
import { fmtPct } from './format'

export type ChanceStatus = 'open' | 'hit' | 'miss' | 'no_price'

/** One stored pick: a stock on the morning list of the day's most likely +5% movers. */
export interface ChancePick {
  id: number
  day: string
  /** 1 is the highest chance. */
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
  "Ranked by the model's chance of reaching +5% above the open. Results assume buying at the open and selling at +5% or at the close. A paper list: nothing is ordered."

export const EMPTY_LINE = 'The first list appears the morning after the next training run.'

export const LIKELY_HIGH_NOTE =
  "Likely high is the model's middle estimate of the day's high above the open: in testing, about half went higher and half did not."

/** Whether the day's high got to the likely high; null while open or with no price. */
export function reachedLikelyHigh(p: ChancePick): boolean | null {
  if ((p.status !== 'hit' && p.status !== 'miss') || p.open === null || p.high === null) return null
  return p.high >= p.open * (1 + p.highMidPct / 100)
}

/** The settled picks ranked in the top N (hit or miss only), counted and summed at $100 each. */
export function recordOf(picks: ChancePick[], top: 3 | 5 | 10): ChanceTally {
  const tally: ChanceTally = { top, settled: 0, hits: 0, reachedMid: 0, dollars: 0, dollarsNet: 0 }
  for (const p of picks) {
    if (p.rank > top || (p.status !== 'hit' && p.status !== 'miss') || p.resultPct === null) continue
    tally.settled += 1
    if (p.status === 'hit') tally.hits += 1
    if (reachedLikelyHigh(p) === true) tally.reachedMid += 1
    tally.dollars += p.resultPct
    tally.dollarsNet += p.resultPct - p.spreadPct
  }
  return tally
}

/** The newest test's top 3 in one line; empty when the test has no top 3 result. */
export function testLine(model: ChanceModel): string {
  const { reached, avgNetPct } = model.top['3']
  if (reached === null || avgNetPct === null) return ''
  return (
    `In testing since ${model.from.slice(0, 4)} on stocks still listed today, the top 3 reached +5% on ` +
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
