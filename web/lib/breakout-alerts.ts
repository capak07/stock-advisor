/**
 * Breakouts (owner 2026-12-22): the day's breakout alerts, checked about every minute of the regular session by the
 * pipeline (pipeline/src/advisor/breakouts), the first one emailed. A stock on one of the morning's lists (+5% Chance,
 * Spike watch, Pre-market movers, the night before's after-hours flags) alerts at 20% or more above its open with
 * US$300K traded; any other stock at 30% or more above its open and 25% over the last close with US$1M traded, at
 * US$0.30 or more. Each stock alerts once a day, at the price the check saw; the results count from that price. The
 * page leads with the day's first alert, then lists every alert of the day: while the day's checks go on, in the order
 * they came (a new one added below) with each one's price now, the last check's; once the day is over, by the high
 * since the alert, highest first (owner 2026-12-29). The record lists every alert of each earlier day by its high.
 * An alert whose float was worth under US$5M at the last close is marked "Small float" (owner 2026-12-29; its float is
 * read once, at the alert), and the record counts those alerts beside the others with a reading.
 * Display only: rule matches, not picks; nothing is ordered.
 */
import { etClock, nyTime } from './daytrade'
import { shortDay } from './dates'

export interface BreakoutAlert {
  day: string
  symbol: string
  /** The check that first saw it over its bar: the alert's time. */
  seenAt: string
  /** The end of the first one-minute bar that closed over its level (can be before the check, or never). */
  crossedAt: string | null
  listed: boolean
  /** Where it was listed: "+5% #3 / Model #2 / Spike watch / Movers #7 / Flag". */
  lists: string | null
  open: number
  prevClose: number | null
  /** The price the check saw: every result counts from it. */
  alertPrice: number
  /** alertPrice over open, minus one. */
  move: number
  dollars: number
  highAfter: number | null
  highAt: string | null
  lastPrice: number | null
  lastAt: string | null
  /** The session's last close, once settled. */
  close: number | null
  settledAt: string | null
  /** The float (shares free to trade), read once at the alert; null when not known. */
  floatShares: number | null
  /** What the float was worth at the last close, in US dollars; null without a float or a last close. */
  floatValue: number | null
  /** yahoo: read at the alert; saved: a reading at most 30 days old; none: Yahoo has no float; unknown: no answer; null
   * until read, and on an alert stored before the readings existed. */
  floatSource: 'yahoo' | 'saved' | 'none' | 'unknown' | null
}

export interface BreakoutDay {
  day: string
  firstCheckAt: string
  lastCheckAt: string
  checks: number
  watched: number
  movers: number
  answered: number
  asked: number
  note: string | null
}

export interface BreakoutsData {
  /** Newest first. */
  days: BreakoutDay[]
  /** Every alert of those days, in each day's order (alertOrder). */
  alerts: BreakoutAlert[]
}

export const TITLE = 'Breakouts'
export const HEAD_LABEL = 'Market hours · checked every minute'
export const PAGE_LINE =
  'The first stocks to break out each day: a stock on one of the morning lists 20% or more above its open with US$300K traded, or any other stock 30% or more above its open and 25% over the last close with US$1M traded. The first one is emailed.'
/** The five-year replay of the same rule (BREAKOUT_RECORD in pipeline/src/advisor/alerts.py). */
export const BREAKOUT_RECORD =
  "In a five-year replay of this rule (2021 to Dec 2026), the day's first alert reached +20% above its alert price on 41% of days (median high +15%); held to the close it lost money on average."
export const NOT_SET_UP_LINE = 'Breakouts are not set up yet.'
export const EMPTY_LINE = 'The first check comes at 9:30 AM New York time on the next trading day.'
export const NONE_YET_LINE = 'No breakout yet.'
export const NONE_DAY_LINE = 'No stock broke out.'
export const RECORD_EMPTY_LINE = 'The record starts once a day with a breakout has passed.'
/** Over the day's table once the day is over: every alert, the first one among them. */
export const ALL_TITLE = 'Every alert, highest since its alert first'
/** Over the day's table while its checks go on, and the line under it. */
export const LIVE_TITLE = 'Every alert, in the order it came'
export const LIVE_LINE = 'A new alert is added below. Once the day is over, the list is sorted by the high since the alert.'
/** The live table's last two columns: the running high and the last check's price. */
export const HIGH_SO_FAR = 'High so far'
export const PRICE_NOW = 'Price now'
export const RECORD_TITLE = 'Record: each day’s alerts, highest first'
/** The mark on the day's first alert in a table sorted by the high. */
export const FIRST_ALERT = 'First alert'
export const FIRST_ALERT_LINE = 'The first stock to break out that day: the one emailed.'
/** A float worth under this at the last close is a small float (SMALL_FLOAT_USD in pipeline/src/advisor/alerts.py). */
export const SMALL_FLOAT_USD = 5_000_000
export const SMALL_FLOAT = 'Small float'
/** The replay behind the mark (SMALL_FLOAT_RECORD in pipeline/src/advisor/alerts.py). */
export const SMALL_FLOAT_RECORD =
  'In a replay of Oct 1 to Dec 21 2026 (828 alerts with a float reading), alerts with a float worth under US$5M at the last close reached +20% above the alert price on 38%, the others on 22%; they also closed lower (typically 6% under the alert price, against 3% under). Past days, not a forecast.'
/** In the mark's tooltip when Yahoo did not answer at the alert. */
export const SAVED_FLOAT_LINE = 'The float is a saved reading, at most 30 days old at the alert.'
/** The record shows this many days. */
export const RECORD_DAYS = 30
/** A high after the alert of +20% or more (a float's 0.19999... counts). */
const UP20 = 0.2 - 1e-9
/** A last price read more than this long before the day's last check is shown with its time, in ms. */
const OLD_AFTER = 3 * 60_000
export const NOTES = [
  'Each check reads Yahoo’s last price and the day’s volume for half the list stocks (each list stock every two minutes), every stock Alpaca lists as up 25% or more, and every stock already alerted.',
  'An alert’s time and price are the check’s: what could be acted on. “First bar close” says when a one-minute bar first closed over the level, when that was earlier.',
  'High since alert counts the one-minute highs from the minute after the alert. The next morning each day is read again from Alpaca’s consolidated one-minute bars, and the close is filled in.',
  'While the day’s checks go on, its alerts are listed in the order they came, a new one added below. Price now is the last check’s price, about a minute old, with its change since the alert; its time is shown when it is more than three minutes older than the last check (a paused stock has no new trades).',
  'Once the day is over, and in the record, the alerts are listed by the high since the alert, highest first; an alert with no reading yet comes last. “First alert” marks the day’s first one.',
  'Each stock alerts once a day; a later, higher move by the same stock is not a new alert.',
  'The morning job checks from 9:30 AM to 12:38 PM and the afternoon job from 12:38 PM to the close, so a stock that breaks out in the minutes between can be seen a few minutes late.',
  '“Small float” marks an alert whose float (the shares free to trade) was worth under US$5M at the last close. The float is Yahoo’s count, read once at the alert, and can be out of date after a share sale or a split; alerts from before the reading existed have none.',
  'Rule matches, not recommendations. Past days, not a forecast. Nothing is ordered.',
]

/** A day's alerts in the page's order: seen first, then the earlier first bar close, then symbol. */
export function alertOrder(a: BreakoutAlert, b: BreakoutAlert): number {
  if (a.seenAt !== b.seenAt) return Date.parse(a.seenAt) - Date.parse(b.seenAt)
  if (a.crossedAt !== b.crossedAt) {
    if (a.crossedAt === null) return 1
    if (b.crossedAt === null) return -1
    return Date.parse(a.crossedAt) - Date.parse(b.crossedAt)
  }
  return a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0
}

/** The alerts of `day`, in order. */
export const alertsOf = (data: BreakoutsData, day: string): BreakoutAlert[] =>
  data.alerts.filter((a) => a.day === day).sort(alertOrder)

/** The high after the alert over the alert price, minus one; null before any reading. */
export const highPct = (a: BreakoutAlert): number | null => (a.highAfter === null ? null : a.highAfter / a.alertPrice - 1)

/** Alerts by the high since the alert as a percent of the alert price, highest first; an alert with no reading yet
 * comes last, and equal highs stay in the page's time order. A new list: the one given is left as it was. */
export function byHigh(alerts: readonly BreakoutAlert[]): BreakoutAlert[] {
  return [...alerts].sort((a, b) => {
    const ha = highPct(a)
    const hb = highPct(b)
    if (ha !== hb) {
      if (ha === null) return 1
      if (hb === null) return -1
      return hb - ha
    }
    return alertOrder(a, b)
  })
}

/** The day's list: while its checks go on (`live`), in the order the alerts came, so a new one is added below; once the
 * day is over, by the high since the alert (byHigh). A new list: the one given is left as it was. */
export const dayList = (alerts: readonly BreakoutAlert[], live: boolean): BreakoutAlert[] =>
  live ? [...alerts].sort(alertOrder) : byHigh(alerts)

/** The close (settled) or else the last price a check saw, over the alert price, minus one. */
export function endPct(a: BreakoutAlert): number | null {
  const end = a.close ?? a.lastPrice
  return end === null ? null : end / a.alertPrice - 1
}

/** "Close" once settled with a close, else "Last": "Price now" while the day's checks go on (`live`). */
export const endLabel = (a: BreakoutAlert, live = false): string => (a.close !== null ? 'Close' : live ? PRICE_NOW : 'Last')

/** The time of an alert's last price ("10:06 AM") when it was read more than three minutes before the day's last
 * check (no newer trade: a paused stock, or Yahoo gave no answer); null when it is fresh or there is none. */
export function lastAsOf(a: BreakoutAlert, lastCheckAt: string): string | null {
  if (a.lastAt === null || Date.parse(lastCheckAt) - Date.parse(a.lastAt) <= OLD_AFTER) return null
  return etClock(a.lastAt)
}

/** "9:37 AM" and, when a bar closed over the level more than a minute before the check, " · first bar close 9:33 AM". */
export function seenLine(a: BreakoutAlert): string {
  const seen = etClock(a.seenAt)
  if (a.crossedAt === null || Date.parse(a.seenAt) - Date.parse(a.crossedAt) <= 60_000) return seen
  return `${seen} · first bar close ${etClock(a.crossedAt)}`
}

/** Where it was listed, or that it was on none of the morning lists. */
export const listsLine = (a: BreakoutAlert): string => (a.listed && a.lists ? a.lists : 'Not on a morning list')

/** An alert whose float was worth under SMALL_FLOAT_USD at the last close. */
export const isSmallFloat = (a: BreakoutAlert): boolean => a.floatValue !== null && a.floatValue < SMALL_FLOAT_USD

/** "1.2B", "3.1M", "812.4K", "950": one decimal from a thousand up, cut and never rounded up, so a float worth just
 * under the limit does not read as the limit; as the email writes it. */
function cut(value: number): string {
  const n = Number(value.toFixed(6)) // a product's last-digit noise (2,099,999.9999999998) is not cut to 2.0M
  for (const [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) {
    if (n >= size) return `${(Math.floor(n / (size / 10)) / 10).toFixed(1)}${unit}`
  }
  return String(Math.floor(n))
}

/** "Small float: about 1.2M shares free to trade, worth US$3.1M at the last close."; null for any other alert. */
export function smallFloatLine(a: BreakoutAlert): string | null {
  if (!isSmallFloat(a) || a.floatShares === null || a.floatValue === null) return null
  return `Small float: about ${cut(a.floatShares)} shares free to trade, worth US$${cut(a.floatValue)} at the last close.`
}

const weekday = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'short', timeZone: 'UTC' })

/** "Tue, Dec 22" */
export const dayLabel = (day: string): string => `${weekday(day)}, ${shortDay(day)}`

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "Last check 10:41 AM · 84 list stocks · 12 Alpaca movers · Yahoo answered 50 of 52" and the last check's problem. */
export function checkLine(d: BreakoutDay): string {
  const parts = [
    `Last check ${etClock(d.lastCheckAt)}`,
    plural(d.watched, 'list stock'),
    plural(d.movers, 'Alpaca mover'),
    `Yahoo answered ${d.answered} of ${d.asked}`,
  ]
  return parts.join(' · ') + (d.note ? ` · ${d.note}` : '')
}

/** True while the day's checks go on: a weekday in New York from 9:25 AM to 4:05 PM. */
export function isLiveNow(now: string): boolean {
  const t = nyTime(now)
  return t.weekday !== 'Sat' && t.weekday !== 'Sun' && t.minutes >= 9 * 60 + 25 && t.minutes < 16 * 60 + 5
}

export interface RecordRow {
  day: string
  /** The day's first alert by time. */
  first: BreakoutAlert
  /** Every alert of the day by its high since the alert (byHigh), `first` among them. */
  alerts: BreakoutAlert[]
}

/** The days before `today` with a breakout, newest first, each with every alert by its high (at most RECORD_DAYS days). */
export function recordRows(data: BreakoutsData, today: string): RecordRow[] {
  const rows: RecordRow[] = []
  for (const d of data.days) {
    if (d.day >= today) continue
    const alerts = alertsOf(data, d.day)
    if (alerts.length > 0) rows.push({ day: d.day, first: alerts[0], alerts: byHigh(alerts) })
    if (rows.length === RECORD_DAYS) break
  }
  return rows
}

const median = (xs: readonly number[]): number | null => {
  const s = [...xs].sort((a, b) => a - b)
  if (s.length === 0) return null
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

/** "+12%" or "−3%": a fraction as a whole percent with its sign. */
const wholePct = (x: number): string => `${Math.round(x * 100) >= 0 ? '+' : '−'}${Math.abs(Math.round(x * 100))}%`

export interface RecordTally {
  days: number
  /** First alerts whose high after reached +20% over the alert price. */
  up20: number
  medianHigh: number | null
}

export function recordTally(rows: readonly RecordRow[]): RecordTally {
  const highs = rows.map((r) => highPct(r.first)).filter((h): h is number => h !== null)
  return { days: rows.length, up20: highs.filter((h) => h >= UP20).length, medianHigh: median(highs) }
}

/** "Since Dec 23, the first alert's high reached +20% on 3 of 5 days; median high +18%." */
export function tallyLine(rows: readonly RecordRow[]): string | null {
  if (rows.length === 0) return null
  const t = recordTally(rows)
  const since = shortDay(rows[rows.length - 1].day)
  const mid = t.medianHigh === null ? '' : `; median high ${wholePct(t.medianHigh)}`
  return `Since ${since}, the first alert’s high reached +20% on ${t.up20} of ${plural(t.days, 'day')}${mid}.`
}

/** "Every alert: 31 of 95 reached +20% after the alert; median high +10%." (every alert the record shows, with a
 * high read). */
export function alertsTallyLine(rows: readonly RecordRow[]): string | null {
  const highs = rows.flatMap((r) => r.alerts.map(highPct)).filter((h): h is number => h !== null)
  if (highs.length === 0) return null
  const mid = median(highs)
  return `Every alert: ${highs.filter((h) => h >= UP20).length} of ${highs.length} reached +20% after the alert${mid === null ? '' : `; median high ${wholePct(mid)}`}.`
}

/** "Small float: 9 of 21 reached +20% after the alert; the others with a float reading, 14 of 60." (every alert the
 * record shows, with a float reading and a high read). Null without a small float among them; the sentence ends after
 * the small floats when no other alert has a reading. */
export function smallFloatTallyLine(rows: readonly RecordRow[]): string | null {
  const read = rows.flatMap((r) => r.alerts).filter((a) => a.floatValue !== null && highPct(a) !== null)
  const small = read.filter(isSmallFloat)
  const others = read.filter((a) => !isSmallFloat(a))
  if (small.length === 0) return null
  const count = (alerts: readonly BreakoutAlert[]) => `${alerts.filter((a) => (highPct(a) ?? 0) >= UP20).length} of ${alerts.length}`
  const rest = others.length === 0 ? '' : `; the others with a float reading, ${count(others)}`
  return `Small float: ${count(small)} reached +20% after the alert${rest}.`
}

/** Migration 0047 not applied yet: a "missing column" error naming one of the float columns. */
export function isMissingFloats(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  return code === '42703' && typeof message === 'string' && message.includes('float_')
}

/** Migration 0040 not applied yet: a "missing table" error naming the Breakouts tables. */
export function isMissingBreakouts(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  return (code === '42P01' || code === 'PGRST205') && typeof message === 'string' && message.includes('breakout_')
}
