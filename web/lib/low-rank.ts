/**
 * Low model rank (spec 2026-11-15): a US stock in the bottom tenth of the latest run's screener
 * scores. It covers every scored US stock and is not a sell signal on its own.
 *
 * Avoid by model rank (spec 2026-11-29): a stock in the bottom 5% of that ranking (it stays flagged up
 * to 10%) is flagged `avoid`, which makes it an Avoid or a Sell; the weekly check's numbers explain it.
 */

export const LOW_RANK_LABEL = 'Low model rank'

/** A US stock's flag in the latest run: its percentile, how many stocks the run ranked, and the avoid flag. */
export interface RankFlag {
  pct: number
  scored: number
  avoid: boolean
}

/** The latest weekly check of the avoid rule, as fractions: excess return against the average US stock, beat shares. */
export interface AvoidCheck {
  rel21: number
  /** Null when the check measured nothing at 63 sessions. */
  rel63: number | null
  beat21: number
  beatAll21: number
}

/** The flag's tooltip and plain explanation; `scored` is how many US stocks the run ranked. */
export function lowRankWhy(scored: number): string {
  return (
    `Bottom 10% of the model’s ranking of ${count(scored)} US stocks in the latest run. ` +
    'In testing (2021–2026), stocks here trailed the average stock by about 3% over a month and 6% over three months, ' +
    'and more often fell sharply. It is not a sell signal on its own.'
  )
}

const count = (n: number) => n.toLocaleString('en-CA')

/**
 * The percentile as a whole percent, rounded up (7.31% is "bottom 8%"), never below 1, as the pipeline's
 * `rank_percent` does: rounding to 6 places first absorbs float noise such as 0.07 * 100.
 */
export function rankPercent(pct: number): number {
  return Math.max(1, Math.ceil(Number((pct * 100).toFixed(6))))
}

/** The strong badge's text. */
export function avoidLabel(pct: number): string {
  return `Model rank: bottom ${rankPercent(pct)}%`
}

/** The rank in words, the first thing after an Avoid or a model Sell. */
export function rankSentence(pct: number, scored: number): string {
  return `Bottom ${rankPercent(pct)}% of the model’s ranking of ${count(scored)} US stocks.`
}

const tenths = (x: number) => `${Math.abs(x * 100).toFixed(1)}%`
const whole = (x: number) => `${Math.round(x * 100)}%`
const against = (rel: number) => (rel < 0 ? 'trailed' : 'beat')

/**
 * The latest check's numbers in words. A one-month measure not below the average says "beat", never
 * "trailed". The three-month clause appears only when the 63-session measure is below zero.
 */
export function checkSentence(check: AvoidCheck): string {
  const { rel21, rel63 } = check
  let average = `${against(rel21)} the average US stock by ${tenths(rel21)} over a month`
  if (rel63 !== null && rel63 < 0) {
    const same = against(rel63) === against(rel21)
    average += same
      ? ` and ${tenths(rel63)} over three months`
      : ` and ${against(rel63)} it by ${tenths(rel63)} over three months`
  }
  return (
    `In testing, stocks flagged this way ${average}, ` +
    `and ${whole(check.beat21)} of them beat the S&P 500 (all stocks: ${whole(check.beatAll21)}).`
  )
}

/** The flag explained: the rank sentence, then the check's when one is stored. */
export function avoidWhy(rank: { pct: number; scored: number }, check: AvoidCheck | null): string {
  const sentence = rankSentence(rank.pct, rank.scored)
  return check === null ? sentence : `${sentence} ${checkSentence(check)}`
}

const AVOID_REASON = /^model rank: bottom (\d+)% of ([\d,]+) US stocks$/

/** The pipeline's rank reason ("model rank: bottom N% of S US stocks") read back; null for any other reason. */
export function parseAvoidReason(reason: string): { pct: number; scored: number } | null {
  const m = AVOID_REASON.exec(reason)
  if (!m) return null
  return { pct: Number(m[1]) / 100, scored: Number(m[2].replaceAll(',', '')) }
}

/** A Postgres or PostgREST "missing table" (or, with `column`, "missing column") error that names `name`. */
function isMissing(error: unknown, name: string, column = false): boolean {
  if (error === null || typeof error !== 'object') return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  const named = typeof message === 'string' && message.includes(name)
  return (code === '42P01' || code === 'PGRST205' || (column && code === '42703')) && named
}

/**
 * Migration 0015 not applied yet (the table is missing), or 0019 not yet (the `avoid` column is missing):
 * no flags rather than an error.
 */
export function isMissingScreenRanks(error: unknown): boolean {
  return isMissing(error, 'screen_ranks', true)
}

/** Migration 0019 not applied yet: the `avoid_checks` table is missing, so there is no check rather than an error. */
export function isMissingAvoidChecks(error: unknown): boolean {
  return isMissing(error, 'avoid_checks')
}
