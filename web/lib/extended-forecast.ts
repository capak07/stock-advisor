/**
 * Pre-market forecast (owner 2026-12-08): a display-only card at the top of Pre & after hours. After 8 PM New York time
 * on a trading day T the pipeline (advisor/extended/forecast.py) scores the cheap US stocks by a model of T's
 * after-hours trading and stores the 30 highest chances and the 10 biggest after-hours movers; once the next session's
 * (T+1's) pre-market is over it settles each from the first pre-market trade (R): spiked when 2 of 3 traded five-minute
 * bars after R closed 10% or more above it. The card shows the 10 highest chances, the record of those against the
 * movers, the earlier nights folded and the notes. A forecast, not a promise: nothing is ordered. The rows and the
 * record's medians show the high and the 9:25 price from the 8 PM price (owner 2026-12-10), the spike count still from R;
 * the high counts the overnight session too (8 PM to 4 AM, Blue Ocean's bars through Alpaca, stored by the job).
 * Specs: docs/superpowers/specs/2026-12-08-premarket-forecast-design.md,
 * docs/superpowers/specs/2026-12-10-forecast-results-from-close-design.md,
 * docs/superpowers/specs/2026-12-10-forecast-overnight-high-design.md
 */

import { etClock, nyTime } from './daytrade'
import { addDays, shortDay } from './dates'
import { fmtPct, fmtPrice, fmtUsdShort } from './format'
import type { NowQuote } from './spikes-now'

export type ForecastStatus = 'open' | 'settled' | 'no_trade' | 'void' | 'no_price'

/** One night (`extended_forecast_days`): T, the session whose pre-market settles it, and the counts behind it. */
export interface ForecastNight {
  /** T: the session whose after-hours trading the model reads. */
  day: string
  /** T+1: the session whose pre-market settles it (the next session, so a Friday night's is Monday). */
  resultDay: string
  /** 8:00 PM New York time on T (ISO): the bars used end with the 7:55 bar. */
  cutoff: string
  universe: number
  answered: number
  inBand: number
  scored: number
  partial: boolean
  settledAt: string | null
}

/**
 * One stored stock of a night (`extended_forecast`): in the 30 highest chances (`chanceRank`), the 10 biggest
 * after-hours movers (`moveRank`) or both. Fractions: dayChange, ahMove, endChange and highChange (0.32 is +32%);
 * chance 0-1, the calibrated one (the model's raw chance is never read).
 */
export interface ForecastRow {
  day: string
  symbol: string
  name: string | null
  chanceRank: number | null
  moveRank: number | null
  chance: number
  /** T's close and its change on the session before. */
  tClose: number
  dayChange: number | null
  /** T's dollar volume, and its multiple of the median of the 20 sessions through T (null when unknown). */
  dollarVolume: number
  dollarMultiple: number | null
  /** The last after-hours close by 7:55 PM over T's close (null: no after-hours trade), and the bars that traded. */
  ahMove: number | null
  ahBars: number
  /** That last after-hours close and the end of its bar: the 8 PM price (null: no after-hours trade). */
  ahPrice: number | null
  ahAt: string | null
  /** R: the first pre-market trade on the result day (a bar's close) and the end of its bar; stored at settle. */
  rPrice: number | null
  rAt: string | null
  /** The last pre-market close through the 9:25 bar over R. */
  endChange: number | null
  /** The highest pre-market close from R's bar through the 9:25 bar over R. */
  highChange: number | null
  /** The highest five-minute close of the overnight session (8 PM on T to 4 AM on the result day; Blue Ocean's trades,
   * read through Alpaca) and the end of its bar; null: no overnight trade, or not checked yet. */
  overnightHigh: number | null
  overnightHighAt: string | null
  spiked: boolean | null
  status: ForecastStatus
}

/** A night with its stored stocks (its 10 highest chances and its movers), as the card shows it. */
export interface ForecastNightRows {
  night: ForecastNight
  rows: ForecastRow[]
}

/** What the card reads (lib/data/extended-forecast.ts loadForecast). */
export interface ForecastData {
  /** The newest nights, newest first, each with its 10 highest chances and its movers. */
  nights: ForecastNightRows[]
  /** Every night's 10 highest chances and 10 biggest after-hours movers, of any status: the record counts these. */
  history: ForecastRow[]
  /** Every night, newest first, marked settled or not: the record counts those `inRecord`. */
  allNights: ForecastNight[]
}

/** How many of a night's highest chances the card shows, and how many movers the record compares them with. */
export const TOP = 10

export const FORECAST_LINE =
  "Cheap US stocks most likely to spike in the next pre-market, by a model of tonight's after-hours trading: the 10 highest chances, built after 8 PM. A spike: 2 of 3 traded five-minute bars 10% or more above the first pre-market trade. A forecast, not a promise; nothing is ordered."

export const EMPTY_LINE = 'The first forecast is built after 8 PM New York time on a trading day.'

export const NONE_SCORED_LINE = 'No stock could be scored that night.'

export const PARTIAL_LINE = 'Yahoo answered for fewer than 80% of the stocks: this forecast is partial.'

export const RECORD_LINE =
  'Settled nights only. Spiked counts spikes from the first pre-market trade, as the chance does. A stock with no pre-market trade counts as no spike; one that split that morning is left out, and so is one Yahoo never priced. Median at 9:25: the last pre-market price against the 8 PM price, over the names that traded before the open. Median high: the highest five-minute close from 8 PM on, overnight included, against the 8 PM price, over the same names.'

/** The card's limits, one line each (the design's notes and the calibration check). */
export const NOTES: readonly string[] = [
  'Tested on 58 nights (Sep 15 to Dec 4, 2026), each half trained on the other: 26 in 100 of the top 10 spiked, against 19 in 100 of the biggest after-hours movers; in one half only just (65 to 63).',
  "Its top 3 did no better than the movers' top 3 (24 against 30 in 100): its edge was in picks 4 to 10.",
  'A spike is not a gain: the typical top-10 stock was 0.6% below its first pre-market trade at 9:25 AM.',
  'The chance is for a spike counted from the first pre-market trade, because about 30 in 100 spikes counted from 8 PM had already happened by then.',
  'The rows show the high and the 9:25 price from the 8 PM price: the last after-hours trade by 8 PM, or the close when there was none. The high is the highest five-minute close from 8 PM through the 9:25 bar: overnight, 8 PM to 4 AM, on Blue Ocean (the overnight market, read through Alpaca), then in the pre-market. A time beside the high means it came overnight; other overnight markets can trade a little differently.',
  "The chance is the model's, adjusted on the test nights.",
  'In the test, the chance shown for the top 3 ran about 5 points high (about 29 in 100 shown, 24 spiked) and for picks 4 to 10 about 5 points low (about 22 shown, 27 spiked); the highest chance it shows is 40%.',
  "60 days of Yahoo data and today's stock list (no delisted stocks), which flatters it.",
]

/** "Tuesday" */
const weekdayOf = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'UTC' })

/** The card's title, from New York dates: "Monday, Dec 7 · for Tuesday's pre-market" (a Friday night's is Monday's). */
export const forecastTitle = (night: ForecastNight): string =>
  `${weekdayOf(night.day)}, ${shortDay(night.day)} · for ${weekdayOf(night.resultDay)}'s pre-market`

/** The label beside it: "10 of 812 scored · as of 8:00 PM", "4 scored · as of 8:00 PM", or the time alone. */
export function scoredLabel(night: Pick<ForecastNight, 'cutoff' | 'scored'>, shown: number): string {
  const asOf = `as of ${etClock(night.cutoff)}`
  if (shown === 0) return asOf
  return `${shown < night.scored ? `${shown} of ${night.scored.toLocaleString('en-US')}` : shown} scored · ${asOf}`
}

/** The Price now line before the result day's pre-market: "Price now starts at 4:00 AM New York time on Tuesday." */
export const waitLine = (resultDay: string): string => `Price now starts at 4:00 AM New York time on ${weekdayOf(resultDay)}.`

/** A night's 10 highest chances in their stored order (chance_rank 1-10; ranks 11-30 and movers feed only the record). */
export const shownRows = <T extends Pick<ForecastRow, 'chanceRank'>>(rows: T[]): T[] =>
  rows
    .filter((r): r is T & { chanceRank: number } => r.chanceRank !== null && r.chanceRank <= TOP)
    .sort((a, b) => a.chanceRank - b.chanceRank)

/** The chance as shown: the calibrated chance in percent, one decimal ("22.5%"). */
export const chanceText = (chance: number): string => `${(chance * 100).toFixed(1)}%`

/**
 * Why, line 1: the after-hours move and its five-minute bars traded by 8 PM ("+18.3% · 12 five-minute bars traded"),
 * or that it did not trade after hours.
 */
export function afterHoursLine(row: ForecastRow): string {
  if (row.ahMove === null || row.ahBars === 0) return 'no trade by 8 PM'
  return `${fmtPct(row.ahMove * 100)} · ${row.ahBars} five-minute ${row.ahBars === 1 ? 'bar' : 'bars'} traded`
}

/**
 * Why, line 2: T's close, its day change and its dollar volume with its multiple of the usual; a missing part is left
 * out. "Close US$2.23 · day +31.2% · US$55.4M traded, 4.2× usual"
 */
export function closeLine(row: ForecastRow): string {
  const traded = `${fmtUsdShort(row.dollarVolume)} traded`
  const parts: (string | null)[] = [
    `Close ${fmtPrice(row.tClose, 'USD')}`,
    row.dayChange === null ? null : `day ${fmtPct(row.dayChange * 100)}`,
    row.dollarMultiple === null ? traded : `${traded}, ${row.dollarMultiple.toFixed(1)}× usual`,
  ]
  return parts.filter((p) => p !== null).join(' · ')
}

/** A row's result, as the Result column reads it. */
export type ForecastResult =
  | { kind: 'spiked' | 'no_spike'; end: number | null }
  | { kind: 'no_trade' | 'void' | 'no_price' | 'open' }

export function resultOf(row: ForecastRow): ForecastResult {
  if (row.status === 'settled') return { kind: row.spiked ? 'spiked' : 'no_spike', end: row.endChange }
  return { kind: row.status }
}

export const RESULT_LABEL: Record<ForecastResult['kind'], string> = {
  spiked: 'Spiked',
  no_spike: 'No spike',
  no_trade: 'No pre-market trade',
  void: 'Void: split',
  no_price: 'No price',
  open: 'Not settled yet',
}

/** "9:25 +4.1%": the last pre-market price against the 8 PM price. */
export const endLine = (end: number): string => `9:25 ${fmtPct(end * 100)}`

/**
 * A stored change re-based, as a broker shows it: the price it was stored from (`start`: R here, P0 on the After-hours
 * forecast) raised by the change, against `base` (the 8 PM price here, T's close there), a fraction; null when a part
 * is unknown or a price is not positive.
 */
export const rebase = (start: number | null, change: number | null, base: number): number | null =>
  start === null || change === null || !(start > 0) || !(base > 0) ? null : (start * (1 + change)) / base - 1

/** The 8 PM price the rows run from: the last after-hours trade by 8 PM, or T's close without one. */
export const eightPm = (row: Pick<ForecastRow, 'ahPrice' | 'tClose'>): number =>
  row.ahPrice !== null && row.ahPrice > 0 ? row.ahPrice : row.tClose

/**
 * The column of the price a result runs from (8 PM price here, 4:10 PM price on the After-hours forecast), as Spike
 * watch's Pre-market: the price, over its New York time and its change from T's close ("6:55 PM · +84.7% from close").
 */
export interface StartCell {
  /** "US$0.5421" */
  price: string
  /** "4:05 AM": the end of its bar; null when unknown. */
  at: string | null
  /** "+35.9% from close"; null without T's close. */
  change: string | null
}

/** The start price's cell: `start` at `at` (ISO, the end of its bar), against T's close. */
export const startCell = (start: number, at: string | null, tClose: number): StartCell => ({
  price: fmtPrice(start, 'USD'),
  at: at === null ? null : etClock(at),
  change: tClose > 0 ? `${fmtPct((start / tClose - 1) * 100)} from close` : null,
})

/**
 * A row's 8 PM price cell: the last after-hours trade by 8 PM over its New York time and its change from T's close;
 * without one, T's close, so marked. Known from the build, so every row has one.
 */
export const eightPmCell = (row: ForecastRow): StartCell =>
  row.ahPrice !== null && row.ahPrice > 0
    ? startCell(row.ahPrice, row.ahAt, row.tClose)
    : { price: fmtPrice(row.tClose, 'USD'), at: null, change: 'close · no after-hours trade' }

/**
 * A settled result as its column reads it down, the column's head naming the price it runs from (as Spike watch's
 * "From the open"): the high and the end change against that price, each left out when unknown. No spike word (owner
 * 2026-12-10): the record still counts spikes, as the chance predicts them.
 */
export interface SettledCell {
  /** "high +9.7%": the highest close against the base. */
  high: string | null
  /** "9:25 −12.3%" (`endText`), and the change it is toned by. */
  end: string | null
  endChange: number | null
}

/** A settled row's cell: its high and end, stored from `start` (R, or P0 on the After-hours forecast), against `base`. */
export function settledCell(
  s: { start: number | null; end: number | null; high: number | null; base: number },
  endText: (end: number) => string,
): SettledCell {
  const high = rebase(s.start, s.high, s.base)
  const end = rebase(s.start, s.end, s.base)
  return {
    high: high === null ? null : `high ${fmtPct(high * 100)}`,
    end: end === null ? null : endText(end),
    endChange: end,
  }
}

/**
 * The high from 8 PM, as a price: the higher of the overnight high and the pre-market high (R raised by the stored high),
 * with the end of the overnight bar when that one is higher (a tie is the pre-market's); null with neither.
 */
export function highFromEightPm(
  row: Pick<ForecastRow, 'rPrice' | 'highChange' | 'overnightHigh' | 'overnightHighAt'>,
): { price: number; overnightAt: string | null } | null {
  const pre = row.rPrice !== null && row.rPrice > 0 && row.highChange !== null ? row.rPrice * (1 + row.highChange) : null
  const night = row.overnightHigh !== null && row.overnightHigh > 0 ? row.overnightHigh : null
  if (night !== null && (pre === null || night > pre)) return { price: night, overnightAt: row.overnightHighAt }
  return pre === null ? null : { price: pre, overnightAt: null }
}

/** "8:35 PM", New York time; with the weekday ("Sun 9:05 PM") when it is neither on T nor the day after (a weekend). */
export function overnightClock(at: string, day: string): string {
  const t = nyTime(at)
  return t.day === day || t.day === addDays(day, 1) ? etClock(at) : `${t.weekday} ${etClock(at)}`
}

/** A row's From 8 PM cell once settled: the high from 8 PM, overnight included, with its time when it came overnight
 * ("high +34.8% · 8:35 PM"), then the 9:25 change; null for the other results, which show their label. */
export function resultCell(row: ForecastRow): SettledCell | null {
  if (row.status !== 'settled') return null
  const base = eightPm(row)
  const cell = settledCell({ start: row.rPrice, end: row.endChange, high: null, base }, endLine)
  const high = highFromEightPm(row)
  if (high === null || !(base > 0)) return cell
  const at = high.overnightAt === null ? '' : ` · ${overnightClock(high.overnightAt, row.day)}`
  return { ...cell, high: `high ${fmtPct((high.price / base - 1) * 100)}${at}` }
}

/** The quiet line under a night: the stocks in the band dropped before scoring, and how many Yahoo answered. */
export function footLine(night: Pick<ForecastNight, 'inBand' | 'scored' | 'answered' | 'universe'>): string {
  const dropped = Math.max(0, night.inBand - night.scored)
  const parts = [
    dropped > 0 ? `${dropped.toLocaleString('en-US')} dropped for a recent split or a close that did not match` : null,
    `Yahoo answered for ${night.answered.toLocaleString('en-US')} of ${night.universe.toLocaleString('en-US')} stocks`,
  ].filter((p): p is string => p !== null)
  const line = `${parts.join(' · ')}.`
  return line.charAt(0).toUpperCase() + line.slice(1)
}

// ---------- Price now ----------

/** Pre-market opens at 4:00 AM and ends at the 9:30 AM open, New York time (minutes after midnight). */
const PRE_OPEN = 4 * 60
const SESSION_OPEN = 9 * 60 + 30

/** `at` (ISO) is `minutes` after midnight New York time on `resultDay`, or a later day. */
const fromMinute = (at: string, resultDay: string, minutes: number): boolean => {
  const t = nyTime(at)
  return t.day > resultDay || (t.day === resultDay && t.minutes >= minutes)
}

/** The trade at `at` (ISO) is from 4:00 AM New York time on `resultDay` or later. */
export const sincePremarketOpen = (at: string, resultDay: string): boolean => fromMinute(at, resultDay, PRE_OPEN)

/** At `at` (ISO) the result day's pre-market is over: from 9:30 AM New York time on `resultDay`, or a later day. */
export const premarketOver = (at: string, resultDay: string): boolean => fromMinute(at, resultDay, SESSION_OPEN)

/** What a Price now cell shows. */
export type ForecastNow =
  /** Not asked (before the first answer, or past the stocks asked): an empty cell. */
  | { kind: 'blank' }
  /** Before 4:00 AM on the result day: nothing live, a dash. */
  | { kind: 'wait' }
  /** Yahoo didn't price it. */
  | { kind: 'none' }
  /** Its latest trade is from before 4:00 AM on the result day, and the pre-market is not over: "No pre-market trade yet". */
  | { kind: 'no_trade_yet' }
  /** ... and the pre-market is over (from 9:30 AM on the result day): "No pre-market trade". */
  | { kind: 'no_trade' }
  /** The latest trade, and its change from the 8 PM price (`eightPm`). */
  | { kind: 'price'; price: number; change: number | null }

/**
 * A row's Price now from its live quote, answered at `at` (ISO, the server's time): the latest trade from 4:00 AM on
 * `resultDay`, and its change from the 8 PM price (`eightPm`). Without a trade since 4:00 AM, no pre-market trade yet,
 * or none at all once the pre-market is over (9:30 AM).
 */
export function forecastNow(
  row: ForecastRow,
  quote: NowQuote | undefined,
  { asked, waiting, resultDay, at }: { asked: boolean; waiting: boolean; resultDay: string; at: string },
): ForecastNow {
  if (!asked) return { kind: 'blank' }
  if (waiting) return { kind: 'wait' }
  if (!quote) return { kind: 'none' }
  if (!sincePremarketOpen(quote.at, resultDay)) return { kind: premarketOver(at, resultDay) ? 'no_trade' : 'no_trade_yet' }
  const base = eightPm(row)
  return { kind: 'price', price: quote.price, change: base > 0 ? quote.price / base - 1 : null }
}

// ---------- The record ----------

export type RecordGroup = 'model' | 'movers'

/** What the record reads of a row and of a night: the After-hours forecast's rows and nights (lib/afterhours-forecast)
 * have these too. */
export type TallyRow = Pick<ForecastRow, 'day' | 'chanceRank' | 'moveRank' | 'status' | 'spiked' | 'endChange' | 'highChange'>
export type TallyNight = Pick<ForecastNight, 'day' | 'settledAt'>

const inGroup = (row: TallyRow, group: RecordGroup): boolean =>
  group === 'model' ? row.chanceRank !== null && row.chanceRank <= TOP : row.moveRank !== null && row.moveRank <= TOP

/** A name the record counts: settled (spiked or not) or with no pre-market trade (not a spike); void and no price are out. */
const counted = (row: TallyRow): boolean => row.status === 'settled' || row.status === 'no_trade'

const median = (values: number[]): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** One record row, or one night's half of a fold line. */
export interface ForecastTally {
  /** Settled nights counted, one that scored nothing included. */
  nights: number
  /** Names counted: settled and no pre-market trade (void and no price left out). */
  names: number
  spiked: number
  /** The median end change (as the rows read it: `fromEightPm`, or the After-hours forecast's `fromClose`), a fraction,
   * over the names that traded; null with none. */
  median: number | null
  /** How many names that median covers. */
  traded: number
  /** The median high, on the same base, over the settled names with one; null with none. */
  medianHigh: number | null
}

/** A row as the record reads it: its 9:25 change and its high (overnight included) against the 8 PM price, as the rows
 * show them. */
export function fromEightPm(row: ForecastRow): ForecastRow {
  const base = eightPm(row)
  const high = highFromEightPm(row)
  return {
    ...row,
    endChange: rebase(row.rPrice, row.endChange, base),
    highChange: high === null || !(base > 0) ? null : high.price / base - 1,
  }
}

function tallyRows(rows: TallyRow[], nights: number): ForecastTally {
  const names = rows.filter(counted)
  const ends = names.filter((r) => r.status === 'settled' && r.endChange !== null).map((r) => r.endChange as number)
  const highs = names.filter((r) => r.status === 'settled' && r.highChange !== null).map((r) => r.highChange as number)
  return {
    nights,
    names: names.length,
    spiked: names.filter((r) => r.spiked === true).length,
    median: median(ends),
    traded: ends.length,
    medianHigh: median(highs),
  }
}

/**
 * A night is in the record once none of the rows the record uses (its chance ranks 1-10 and move ranks 1-10) is open:
 * a stock ranked 11-30 that waits for a price does not hold it back. A night with none of those rows (it scored
 * nothing) once the pipeline marks it settled.
 */
export function inRecord(night: TallyNight, rows: TallyRow[]): boolean {
  if (night.settledAt !== null) return true
  const used = rows.filter((r) => r.day === night.day && (inGroup(r, 'model') || inGroup(r, 'movers')))
  return used.length > 0 && used.every((r) => r.status !== 'open')
}

/**
 * A record row since the first forecast: the model's top 10 (chance_rank 1-10) or the 10 biggest after-hours movers
 * (move_rank 1-10, whatever their chance), over the nights in the record (`inRecord`) only.
 */
export function tallyOf(rows: TallyRow[], nights: TallyNight[], group: RecordGroup): ForecastTally {
  const byNight = new Map<string, TallyRow[]>()
  for (const r of rows) {
    const same = byNight.get(r.day)
    if (same) same.push(r)
    else byNight.set(r.day, [r])
  }
  const recorded = nights.filter((n) => inRecord(n, byNight.get(n.day) ?? []))
  const days = new Set(recorded.map((n) => n.day))
  return tallyRows(
    rows.filter((r) => days.has(r.day) && inGroup(r, group)),
    recorded.length,
  )
}

/** One night's model top 10 and its movers, for its folded line. */
export const nightTally = (rows: TallyRow[], group: RecordGroup): ForecastTally =>
  tallyRows(
    rows.filter((r) => inGroup(r, group)),
    1,
  )

/** "(30.0%)": the share of the names counted. */
export const shareOf = (t: ForecastTally): string => `(${((t.spiked / t.names) * 100).toFixed(1)}%)`

// ---------- Missing tables ----------

/**
 * Migration 0027 not applied yet: a Postgres or PostgREST "missing table" error naming the forecast's tables. The page
 * then shows the lists as before, without the card.
 */
export function isMissingForecast(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  return (code === '42P01' || code === 'PGRST205') && typeof message === 'string' && message.includes('extended_forecast')
}
