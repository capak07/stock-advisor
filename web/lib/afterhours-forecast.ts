/**
 * After-hours forecast (owner 2026-12-09): a display-only card first on Pre & after hours. From 4:10 PM New York time
 * on a full session day T the pipeline (advisor/extended/afterhours.py) scores the cheap US stocks by a model of T's
 * trading and the first ten minutes after the close, and stores the 30 highest chances and the 10 biggest movers at
 * 3:30 PM; from 8:30 PM it settles each from the price by 4:10 (P0): spiked when 2 of 3 traded five-minute bars from
 * 4:10 PM through the 7:55 PM bar closed 10% or more above it. The card shows the 10 highest chances, the record of
 * those against the movers, the 20-night check, the earlier nights folded and the notes. It shares the Pre-market
 * forecast's record and label code (lib/extended-forecast.ts). Each stock also has its likely high: the model's
 * middle estimate of its after-hours high from P0 (advisor/extended/afterhours_high.py), stored with the night. A
 * forecast, not a promise: nothing is ordered. The record and the check count only the nights of the model that built
 * the newest night (liveNights): the nights before the list's rules last changed are left out of them, and the card
 * says so. The rows, the likely high and the record's medians are shown from T's 4:00 PM close (owner 2026-12-10), the
 * spike count still from P0.
 * Spec: docs/superpowers/specs/2026-12-09-afterhours-forecast-design.md, for the likely high
 * docs/superpowers/specs/2026-12-09-afterhours-likely-high-design.md, for the day's own volume and the live
 * model's nights docs/superpowers/specs/2026-12-10-afterhours-sameday-volume-design.md and, for the close as the
 * rows' base, docs/superpowers/specs/2026-12-10-forecast-results-from-close-design.md
 */

import { etClock, nyTime } from './daytrade'
import { shortDay } from './dates'
import {
  TOP,
  footLine,
  inRecord,
  rebase,
  settledCell,
  startCell,
  type ForecastStatus,
  type RecordGroup,
  type SettledCell,
  type StartCell,
} from './extended-forecast'
import { fmtPct, fmtPrice, fmtUsdShort } from './format'
import type { NowQuote } from './spikes-now'

/** One night (`afterhours_forecast_days`, a missed marker never loaded): T and the counts behind it. */
export interface AhNight {
  /** T: a session with a 4:00 PM close. */
  day: string
  /** 4:10 PM New York time on T (ISO): no bar starting at or after it was read. */
  cutoff: string
  /** When the forecast was stored (ISO). */
  builtAt: string
  universe: number
  answered: number
  inBand: number
  scored: number
  partial: boolean
  settledAt: string | null
  /** The model that built the night (`model_version`): the record and the check count the newest night's only. */
  modelVersion: string
}

/**
 * One stored stock of a night (`afterhours_forecast`): in the 30 highest chances (`chanceRank`), the 10 biggest movers
 * at 3:30 PM (`moveRank`) or both. Fractions: likelyHigh, dayChange, ahMove, endChange and highChange (0.32 is +32%);
 * chance 0-1, the calibrated one (the model's raw chance is never read).
 */
export interface AhRow {
  day: string
  symbol: string
  name: string | null
  chanceRank: number | null
  moveRank: number | null
  chance: number
  /** The model's middle estimate of the high over P0, stored at the build (it may be negative); null: no estimate (a
   * row built before it was stored, or one the model could not estimate). */
  likelyHigh: number | null
  /** P0: the price by 4:10 PM, and the end of its bar (or T's 4:00 PM close). */
  p0: number
  p0At: string
  tClose: number
  /** The last close by 3:30 PM over T-1's close (null when unknown). */
  dayChange: number | null
  /** P0 over T's close (null: no after-hours trade by 4:10). */
  ahMove: number | null
  /** T-1's dollar volume, and its multiple of the median of the 20 sessions through T-1 (null when unknown). Under
   * US$250K (AH_DOLLAR_MIN; it may be 0) the stock is in on the day's volume: it qualified on T's own session. */
  dollarVolume: number
  dollarMultiple: number | null
  /** The last after-hours close through the 7:55 PM bar over P0. */
  endChange: number | null
  /** The highest close from the 4:10 PM bar through the 7:55 PM bar over P0 (P0 is not one of them). */
  highChange: number | null
  spiked: boolean | null
  status: ForecastStatus
}

/** What the card reads (lib/data/afterhours-forecast.ts loadAfterhours). Newest first; missed markers never loaded. */
export interface AhData {
  /** The newest nights, each with its 10 highest chances and its movers. */
  nights: { night: AhNight; rows: AhRow[] }[]
  /** Every night's 10 highest chances and 10 biggest movers, of any status: the record and the check count these. */
  history: AhRow[]
  /** Every night, marked settled or not. */
  allNights: AhNight[]
}

export const AH_LINE =
  "Cheap US stocks most likely to spike in after hours, by a model of the day's trading and the first ten minutes after the close: the 10 highest chances. A spike: 2 of 3 traded five-minute bars 10% or more above the 4:10 PM price, by 8 PM. A forecast, not a promise; nothing is ordered."

/** The After-hours flags page's one line, always shown: the page is the live After-hours flags list (lib/afterhours-flags.ts)
 * and the two forecasts (the movers lists were removed 2026-12-09). */
export const AH_PAGE_LINE =
  'A live after-hours list and two forecasts: from the close the cheap US stocks holding 10% over it, from 4:10 PM those most likely to spike in after hours, and after 8 PM those most likely to spike in the next pre-market. Nothing is ordered.'

export const AH_EMPTY_LINE = 'The first forecast is built at 4:10 PM New York time on a trading day.'

/** Price now from 8:00 PM New York time on T: after hours is over, nothing is asked of Yahoo. */
export const AH_OVER_LINE = 'After hours over.'

export const AH_RECORD_LINE =
  'Settled nights only. Spiked counts spikes from the 4:10 PM price, as the chance does. A stock with no trade from 4:10 PM on counts as no spike; one that split is left out, and so is one Yahoo never priced. Median at 7:55: the last after-hours price against the 4:00 PM close, over the names that traded from 4:10 PM on. Median high: the highest close from 4:10 PM on against the 4:00 PM close, over the same names. Reached likely high: the names whose high got to their likely high, over the names that have both.'

/** A stock qualifies with this much traded (US$) the session before, or in the day's own regular session. */
export const AH_DOLLAR_MIN = 250_000

/** What the likely high is and its weak spots (the re-run likely-high study's numbers, on the retrained model). */
export const AH_LIKELY_HIGH_NOTE =
  "Likely high is the model's middle estimate of the high, made from the 4:10 PM price and shown from the 4:00 PM close: in testing, about half went higher and half did not. The estimates are narrow: from the 4:10 PM price, 8 in 10 were between +3.3% and +11.0%, the middle one +6.5%. Stocks that spiked reached theirs 96 in 100 times, the rest 34 in 100. Tested on the same 58 days the model was chosen on. A dash means no estimate, as for a stock whose numbers were well outside those of the tested days. An estimate, not a promise of any price."

/** What qualifies a stock, and that the second way was added on the same 58 days (the day's-volume spec). */
export const AH_RULE_NOTE =
  'A stock qualifies with US$250K traded the session before, or in the day\'s own regular session ("in on the day\'s volume" under Why). The second way was added in December 2026 after a test on the same 58 days, not a new sample; the check after 20 nights started again with it.'

/**
 * The card's limits, one line each (the retrained model's numbers: the day's-volume spec, "The retrain's numbers"),
 * the likely high's after the high's, the rule's after the test's.
 */
export const AH_NOTES: readonly string[] = [
  'Tested on 58 days (Sep 15 to Dec 7, 2026; the 1 PM close on Nov 27 left out), each half trained on the other: 25 in 100 of the top 10 spiked (143 of 580), against 20 in 100 of the biggest movers at 3:30 (118 of 580) and fewer than 1 in 100 of all the stocks scored.',
  'The lead over the 3:30 movers is modest: 84 spikes against 74 in one half and 59 against 44 in the other, of 290 names each.',
  'By place, picks 1 to 3 spiked 34 in 100 times and picks 4 to 10 21 in 100.',
  'A spike is not a gain. On a spike, the highest five-minute close after 4:10 PM was typically 19% above the 4:10 PM price; over all top-10 stocks, 6.7%. That is the best price seen, not one anyone could be sure to get.',
  'The rows show the high and the 7:55 price from the 4:00 PM close. The high is the highest five-minute close from 4:10 PM through the 7:55 PM bar; a move between 4:00 and 4:10 PM, before the list, is not in it.',
  AH_LIKELY_HIGH_NOTE,
  'The test that confirmed the model re-used the same 58 days it was found on, not a new sample. The check after 20 nights is the test on new days.',
  AH_RULE_NOTE,
  "The chance is the model's, adjusted on the test days.",
  "60 days of Yahoo data and today's stock list (no delisted stocks), which flatters it.",
  'No list on a day the market closes at 1 PM. A list that cannot be finished by 4:45 PM is not shown.',
]

/** The check runs over the first this many nights built. */
export const CHECK_NIGHTS = 20

/** "Wednesday" */
const weekdayOf = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'UTC' })

/** The card's title, from New York's date: "Wednesday, Dec 9 · after hours, 4:10 to 8 PM". */
export const ahTitle = (night: AhNight): string => `${weekdayOf(night.day)}, ${shortDay(night.day)} · after hours, 4:10 to 8 PM`

const capitalized = (line: string): string => line.charAt(0).toUpperCase() + line.slice(1)

/**
 * Why, two lines: the day's change at 3:30 and the after-hours move by 4:10 ("Day +31.2% at 3:30 · after hours +3.1%
 * by 4:10"), then the 4:10 price and the prior session's dollar volume with its multiple of the usual ("US$2.30 at
 * 4:10 · prior session US$55.4M traded, 4.2× usual"); an unknown part is left out. Under US$250K the session before
 * (AH_DOLLAR_MIN) the stock is in on the day's volume, and the second line ends "· in on the day's volume".
 */
export function ahWhyLines(row: AhRow): [string, string] {
  const first = [
    row.dayChange === null ? null : `day ${fmtPct(row.dayChange * 100)} at 3:30`,
    row.ahMove === null ? 'no after-hours trade by 4:10' : `after hours ${fmtPct(row.ahMove * 100)} by 4:10`,
  ].filter((p): p is string => p !== null)
  const traded = `prior session ${fmtUsdShort(row.dollarVolume)} traded`
  const volume = row.dollarMultiple === null ? traded : `${traded}, ${row.dollarMultiple.toFixed(1)}× usual`
  const sameDay = row.dollarVolume < AH_DOLLAR_MIN ? " · in on the day's volume" : ''
  return [capitalized(first.join(' · ')), `${fmtPrice(row.p0, 'USD')} at 4:10 · ${volume}${sameDay}`]
}

/** The quiet line under a night: "Built at 4:19 PM · " and the Pre-market forecast's line (dropped, answered). */
export const ahFootLine = (night: AhNight): string => `Built at ${etClock(night.builtAt)} · ${footLine(night)}`

/** A row's result, as the Result column reads it. */
export type AhResult = { kind: 'spiked' | 'no_spike'; end: number | null } | { kind: 'no_trade' | 'void' | 'no_price' | 'open' }

export function ahResultOf(row: AhRow): AhResult {
  if (row.status === 'settled') return { kind: row.spiked ? 'spiked' : 'no_spike', end: row.endChange }
  return { kind: row.status }
}

export const AH_RESULT_LABEL: Record<AhResult['kind'], string> = {
  spiked: 'Spiked',
  no_spike: 'No spike',
  no_trade: 'No after-hours trade',
  void: 'Void: split',
  no_price: 'No price',
  open: 'Not settled yet',
}

/** "7:55 +4.1%": the last after-hours price against the 4:00 PM close. */
export const ahEndLine = (end: number): string => `7:55 ${fmtPct(end * 100)}`

/** A row's 4:10 PM price cell (lib/extended-forecast startCell): P0 is known from the build, so every row has one. */
export const p0Cell = (row: AhRow): StartCell => startCell(row.p0, row.p0At, row.tClose)

/** A row's From the 4 PM close cell once settled (lib/extended-forecast settledCell); null for the other results. */
export const ahResultCell = (row: AhRow): SettledCell | null =>
  row.status !== 'settled'
    ? null
    : settledCell({ start: row.p0, end: row.endChange, high: row.highChange, base: row.tClose }, ahEndLine)

/** A row as the record's medians read it: its 7:55 change and high against the 4:00 PM close, as the rows show them
 * (the likely high and the spike stay as stored: `reachedLikelyHigh` compares them on P0). */
export const fromClose = (row: AhRow): AhRow => ({
  ...row,
  endChange: rebase(row.p0, row.endChange, row.tClose),
  highChange: rebase(row.p0, row.highChange, row.tClose),
})

// ---------- Price now ----------

/** 4:10 PM and 8:00 PM New York time (minutes after midnight): the forecast's price, and the end of after hours. */
const FROM_P0 = 16 * 60 + 10
const AFTER_HOURS_END = 20 * 60

/** At `at` (ISO) after hours is over: from 8:00 PM New York time on `day`, or a later day. */
export const afterHoursOver = (at: string, day: string): boolean => {
  const t = nyTime(at)
  return t.day > day || (t.day === day && t.minutes >= AFTER_HOURS_END)
}

/** What a Price now cell shows. */
export type AhNow =
  /** blank: not asked (an empty cell); over: from 8:00 PM ("After hours over", nothing asked of Yahoo); none: Yahoo
   * didn't price it; no_trade_yet: its latest trade is from before 4:10 PM on the day. */
  | { kind: 'blank' | 'over' | 'none' | 'no_trade_yet' }
  /** The latest trade, and its change from the 4:10 PM price. */
  | { kind: 'price'; price: number; change: number }

/**
 * A row's Price now from its live quote: not asked, blank; after hours over (8:00 PM), over; no quote, none; a latest
 * trade from before 4:10 PM New York time on `day` (its bar's start), no trade yet; else the latest trade and its
 * change from P0.
 */
export function afterhoursNow(row: AhRow, quote: NowQuote | undefined, o: { asked: boolean; over: boolean; day: string }): AhNow {
  if (!o.asked) return { kind: 'blank' }
  if (o.over) return { kind: 'over' }
  if (!quote) return { kind: 'none' }
  const t = nyTime(quote.at)
  if (t.day !== o.day || t.minutes < FROM_P0) return { kind: 'no_trade_yet' }
  return { kind: 'price', price: quote.price, change: quote.price / row.p0 - 1 }
}

// ---------- The record's rows ----------

/** In a top 10: a chance rank or move rank 1 to 10. */
const inTop = (rank: number | null): boolean => rank !== null && rank <= TOP

/** The rows of each night, by its day. */
function rowsByNight(rows: AhRow[]): Map<string, AhRow[]> {
  const byNight = new Map<string, AhRow[]>()
  for (const r of rows) {
    const same = byNight.get(r.day)
    if (same) same.push(r)
    else byNight.set(r.day, [r])
  }
  return byNight
}

// ---------- The likely high ----------

/** "+4.9%": the likely high (stored over the 4:10 PM price) against the 4:00 PM close, as the row's high is shown (it
 * may be negative); "—" without one. */
export const likelyHighText = (row: Pick<AhRow, 'likelyHigh' | 'p0' | 'tClose'>): string => {
  const shown = rebase(row.p0, row.likelyHigh, row.tClose)
  return shown === null ? '—' : fmtPct(shown * 100)
}

/** Once settled, whether the stored high (over P0) got to the likely high; null when not settled or either is
 * unknown. */
export function reachedLikelyHigh(row: AhRow): boolean | null {
  if (row.status !== 'settled' || row.likelyHigh === null || row.highChange === null) return null
  return row.highChange >= row.likelyHigh
}

/**
 * The record's Reached likely high for a group (the model's top 10 or the 10 biggest movers at 3:30), over the nights in
 * the record (lib/extended-forecast inRecord): the names that have both a likely high and a settled high, and how many
 * of them reached it.
 */
export function likelyHighTally(rows: AhRow[], nights: AhNight[], group: RecordGroup): { reached: number; names: number } {
  const byNight = rowsByNight(rows)
  const days = new Set(nights.filter((n) => inRecord(n, byNight.get(n.day) ?? [])).map((n) => n.day))
  const marks = rows
    .filter((r) => days.has(r.day) && inTop(group === 'model' ? r.chanceRank : r.moveRank))
    .map(reachedLikelyHigh)
    .filter((m): m is boolean => m !== null)
  return { reached: marks.filter((m) => m).length, names: marks.length }
}

// ---------- The live model ----------

/** The nights built by the model of the night with the latest day, in the order given; none without nights. */
export function liveNights(nights: AhNight[]): AhNight[] {
  if (nights.length === 0) return []
  const newest = nights.reduce((a, b) => (b.day > a.day ? b : a))
  return nights.filter((n) => n.modelVersion === newest.modelVersion)
}

/** The live model's earliest night, when earlier nights are left out (null when every night is live). */
function firstLive(nights: AhNight[]): { first: AhNight; left: number } | null {
  const live = liveNights(nights)
  if (live.length === nights.length) return null
  const first = live.reduce((a, b) => (b.day < a.day ? b : a))
  return { first, left: nights.length - live.length }
}

/** The record's label: "since the first forecast" when every night is live, else "since Dec 11" (the first live night). */
export function recordLabel(nights: AhNight[]): string {
  const from = firstLive(nights)
  return from === null ? 'since the first forecast' : `since ${shortDay(from.first.day)}`
}

/** Under the check when earlier nights are left out: from when the record counts, and how many nights it leaves out. */
export function countedFromLine(nights: AhNight[]): string | null {
  const from = firstLive(nights)
  if (from === null) return null
  const n = from.left
  return `Counted from ${shortDay(from.first.day)}, when the list's rules last changed: ${n} earlier ${n === 1 ? 'night is' : 'nights are'} left out.`
}

// ---------- The 20-night check ----------

/** Until the first 20 nights are all in the record, how many are; then the spikes of each top 10 over them. */
export type AhCheck = { kind: 'counting'; done: number } | { kind: 'passed' | 'failed'; model: number; movers: number }

/**
 * The check on new days: over the first 20 nights built (by day), once each is in the record (`inRecord`: none of its
 * chance ranks 1-10 and move ranks 1-10 open, or marked settled), the spikes among the model's top 10 (chance ranks
 * 1-10) against those among the 10 biggest movers at 3:30 (move ranks 1-10). Passed only when the model caught more:
 * a tie fails. Later nights never count.
 */
export function checkOf(nights: AhNight[], rows: AhRow[]): AhCheck {
  const first = [...nights].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)).slice(0, CHECK_NIGHTS)
  const byNight = rowsByNight(rows)
  const done = first.filter((n) => inRecord(n, byNight.get(n.day) ?? [])).length
  if (first.length < CHECK_NIGHTS || done < CHECK_NIGHTS) return { kind: 'counting', done }
  const caught = first.flatMap((n) => byNight.get(n.day) ?? []).filter((r) => r.spiked === true)
  const model = caught.filter((r) => inTop(r.chanceRank)).length
  const movers = caught.filter((r) => inTop(r.moveRank)).length
  return { kind: model > movers ? 'passed' : 'failed', model, movers }
}

/** "Check after 20 nights: 7 of 20 so far", "Passed: model 41 vs movers 33 spikes", "Failed: ...". */
export const checkLine = (check: AhCheck): string =>
  check.kind === 'counting'
    ? `Check after ${CHECK_NIGHTS} nights: ${check.done} of ${CHECK_NIGHTS} so far`
    : `${check.kind === 'passed' ? 'Passed' : 'Failed'}: model ${check.model} vs movers ${check.movers} spikes`

// ---------- Missing tables ----------

/**
 * Migration 0028 not applied yet: a Postgres or PostgREST "missing table" error naming this forecast's tables. The page
 * then shows the rest as before, without the card.
 */
export function isMissingAfterhours(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  return (code === '42P01' || code === 'PGRST205') && typeof message === 'string' && message.includes('afterhours_forecast')
}
