/**
 * The day trade tab's pure parts: share sizing, freshness, the status line and the text of a signal.
 * The pipeline (advisor/daytrade) finds, replays, ranks and tracks the signals; this only shows them.
 * Times are New York's (the same clock as Toronto's).
 */
import { fmtMoney, fmtPrice } from './format'

export type DayStatus = 'waiting' | 'scanning' | 'done' | 'failed' | 'closed'
export type SignalStatus = 'open' | 'target' | 'stop' | 'flat'
export type DaytradeMarket = 'US' | 'TSX'

/** A `daytrade_days` row. */
export interface DayRow {
  day: string
  status: DayStatus
  cycles: number
  lastUpdate: string | null
  scanned: number | null
  usable: number | null
  candidates: number | null
  error: string | null
}

/** A step the pipeline could not run for this signal (too little history, a failed chart). */
export interface Skipped {
  skipped: string
}

/** The 10,000 replays of the rest of the day (fractions of the replays). */
export interface ReplayStats {
  replays: number
  target_first: number
  stop_first: number
  neither: number
  green: number
  avg_r: number
  sessions: number
}

/** The same rule on each of the stock's past full sessions. */
export interface HistoryStats {
  sessions: number
  fired: number
  target: number
  stop: number
  neither: number
  avg_r: number
}

export interface Headline {
  title: string
  url: string
  published_at: string
  outlet: string
}

/** A `daytrade_signals` row. */
export interface Signal {
  id: number
  day: string
  symbol: string
  market: DaytradeMarket
  name: string | null
  triggerAt: string
  entry: number
  orHigh: number
  orLow: number
  stop: number
  target: number
  /** When the signal must be closed: its market's flat-by that day (12:55 PM on a 1:00 PM close). */
  flatBy: string
  volumeX: number
  costPct: number
  costR: number
  replay: ReplayStats | Skipped
  history: HistoryStats | Skipped
  netReplayR: number | null
  netHistoryR: number | null
  eligible: boolean
  rank: number | null
  /** The best top-3 place it ever had today; kept when a better signal displaces it. */
  bestRank: number | null
  /** Its place (1–3) in the skill's top 3: the day's strongest breakouts, frozen when found. */
  skillRank: number | null
  headlines: Headline[]
  status: SignalStatus
  lastPrice: number | null
  lastAt: string | null
  exitAt: string | null
  exitPrice: number | null
  grossR: number | null
  netR: number | null
}

export const BEFORE_RANGE = 'Before 9:50 AM: the opening range is still forming.'
export const MARKET_CLOSED = 'Market closed today.'
export const LATE_LINE = 'Late: the price has moved since the signal; entering now is a different trade.'
export const SKILL_TITLE = "The skill's top 3"
export const SKILL_SUB = 'The strongest volume-confirmed US breakouts at 10:00 AM ET, by how far the price is above the range high. Before your costs.'
export const COSTS_TITLE = 'Top 3 after your costs'
export const TRACK_LABEL = "Paper: what each list's trades would have done."
export const PASSED_TITLE = 'Not picked'
export const PASSED_SUB = 'Not picked: every other breakout the job followed on those days, in neither list. If it keeps beating the lists, the ranking is not helping.'
export const NO_RECORD = 'No finished day-trade signals yet.'
export const NO_SIGNALS = 'No signals yet today.'
export const LATE_SHARES = "Shares are sized from the signal's entry and stop."
/** The Notes card: what the costs are, the rule, and its limits (`NOTES`). The rule is the pipeline's (advisor/daytrade/rule.py). */
export const NOTE_COSTS = [
  'US stocks: your USD conversion fee both ways plus the spread, as set in Settings. TSX stocks: the spread.',
  'Each signal shows its cost in R: the round-trip cost divided by the distance from entry to stop. The trade must gain more than that to pay.',
] as const
export const NOTE_RULES = [
  "Long only. The opening range is the first 15 minutes; the entry is the first 5-minute bar that closes above its high on at least 1.5× the opening range's average volume.",
  'A 5-minute bar with no trades (a halt or a quiet start) leaves the range to the bars that traded. Stocks from $1; under $5 the entry bar also needs 500,000 shares traded so far that day.',
  'The stop is the middle of the opening range; the target is 2R above the entry.',
  'No new entries in the last 30 minutes; flat 5 minutes before the close (3:55 PM, or 12:55 PM on a 1:00 PM close).',
  'Shares are sized so the loss at the stop fits your max loss per trade, set in Settings.',
] as const
export const NOTES = [
  'Not financial advice. Nothing is ordered: you place trades yourself.',
  'Frequent day trading in a TFSA can be treated as a business, which makes the gains taxable (not tax advice).',
  "Yahoo's free 5-minute bars can lag a few minutes.",
] as const
export const noTradeLine = (n: number) =>
  n === 0 ? NO_SIGNALS : `No signal today has a positive record after costs (${n} signals checked).`

/** The pipeline's eligibility floor (advisor/daytrade/score.py MIN_FIRED). */
export const MIN_FIRED = 20
const FRESH_MS = 10 * 60_000
const BAR_MIN = 5
const OPEN = 9 * 60 + 30
const FIRST_CYCLE = 9 * 60 + 50
/** The last bar a day's cycles run for (3:55 PM; a 1:00 PM close ends sooner and the day goes done). */
const LAST_BAR = 15 * 60 + 55
/** The page stops refreshing itself after this, whatever the day's status (a dead job leaves it scanning). */
const LIVE_UNTIL = 16 * 60 + 5

const nyParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
})

/** A moment on New York's clock: its date, weekday and minutes after midnight. */
export function nyTime(iso: string): { day: string; weekday: string; minutes: number } {
  const parts = nyParts.formatToParts(new Date(iso))
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ''
  return {
    day: `${get('year')}-${get('month')}-${get('day')}`,
    weekday: get('weekday'),
    minutes: (Number(get('hour')) % 24) * 60 + Number(get('minute')),
  }
}

/** Minutes after midnight as "10:35 AM" (a plain space: ICU's narrow one varies by Node version). */
const clockOf = (minutes: number): string => {
  const h = Math.floor(minutes / 60) % 24
  const m = minutes % 60
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

/** "10:35 AM" on New York's clock. */
export const etClock = (iso: string): string => clockOf(nyTime(iso).minutes)

const isWeekend = (weekday: string) => weekday === 'Sat' || weekday === 'Sun'

/**
 * Shares sized so the loss at the stop fits the max loss per trade: floor(max loss in the stock's
 * currency / risk a share), a US max loss converted at USD/CAD. Null when even one share risks more,
 * or a US stock has no rate.
 */
export function shares(
  maxLossCad: number,
  risk: number,
  market: DaytradeMarket,
  usdCad: number | null,
): { shares: number; riskCad: number } | null {
  if (!(risk > 0) || !(maxLossCad > 0)) return null
  const rate = market === 'US' ? usdCad : 1
  if (rate === null || !(rate > 0)) return null
  // the epsilon keeps 0.7 / 0.1 (6.999…) at 7
  const n = Math.floor(maxLossCad / rate / risk + 1e-9)
  if (n < 1) return null
  return { shares: n, riskCad: n * risk * rate }
}

const moneyLimit = (cad: number) => fmtMoney(cad, { digits: Number.isInteger(cad) ? 0 : 2 })

/** "≈ 22 shares (risking ≈ C$49 at the stop)", or why there are none. */
export function sharesLine(maxLossCad: number, risk: number, market: DaytradeMarket, usdCad: number | null): string {
  if (market === 'US' && (usdCad === null || !(usdCad > 0))) return 'No USD/CAD rate yet.'
  const s = shares(maxLossCad, risk, market, usdCad)
  if (s === null) return `Even one share risks more than your ${moneyLimit(maxLossCad)} limit.`
  return `≈ ${s.shares.toLocaleString('en-CA')} ${s.shares === 1 ? 'share' : 'shares'} (risking ≈ ${fmtMoney(s.riskCad)} at the stop)`
}

/** Fresh for 10 minutes after the trigger bar closes. */
export const isFresh = (triggerAt: string, now: string): boolean => Date.parse(now) - Date.parse(triggerAt) <= FRESH_MS

/** The line at the top of the page for today's row (or none) at `now`. */
export function statusLine(day: DayRow | null, now: string): string {
  const t = nyTime(now)
  if (day?.status === 'closed') return MARKET_CLOSED
  if (day === null || day.status === 'waiting') {
    if (isWeekend(t.weekday)) return MARKET_CLOSED
    if (t.minutes < FIRST_CYCLE) return BEFORE_RANGE
    return day === null ? 'No scan has run yet today.' : 'Waiting for the first scan.'
  }
  const last = day.lastUpdate === null ? null : `last update ${etClock(day.lastUpdate)} ET`
  if (day.status === 'failed') return `Today's scan failed: ${day.error ?? 'no reason given'} · ${last ?? 'no update yet today'}`
  if (day.status === 'done') return last === null ? 'Done for today' : `Done for today · ${last}`
  // scanning: the next cycle runs after the next 5-minute bar closes, up to the last bar
  if (last === null) return 'Scanning'
  const at = nyTime(day.lastUpdate!).minutes
  const next = at - (at % BAR_MIN) + BAR_MIN
  return next <= LAST_BAR ? `Scanning · ${last} · next ~${clockOf(next).replace(/ [AP]M$/, '')}` : `Scanning · ${last}`
}

/**
 * Refresh the page while the day is waiting, scanning or after a failed cycle, and, with no row yet,
 * on a weekday from 9:30 AM (the morning job writes it). Never after 4:05 PM, whatever the status.
 */
export function isLive(day: DayRow | null, now: string): boolean {
  const t = nyTime(now)
  if (t.minutes >= LIVE_UNTIL) return false
  if (day === null) return !isWeekend(t.weekday) && t.minutes >= OPEN
  return day.status === 'waiting' || day.status === 'scanning' || day.status === 'failed'
}

const MINUS = '−'

/** "+0.53R", "−0.12R", "0.00R" */
export const fmtR = (r: number): string => {
  const text = Math.abs(r).toFixed(2)
  const sign = Number(text) === 0 ? '' : r > 0 ? '+' : MINUS
  return `${sign}${text}R`
}

/** A fraction as a whole percent: "34%". */
export const fmtShare = (fraction: number): string => `${Math.round(fraction * 100)}%`

/** A price in the stock's own currency: "US$67.65", "C$150.00". */
export const priceOf = (value: number, market: DaytradeMarket): string => fmtPrice(value, market === 'US' ? 'USD' : 'CAD')

/** A market's currency sign: a level tile carries it in its label ("Entry US$"), as a pick card does. */
export const curOf = (market: DaytradeMarket): string => (market === 'US' ? 'US$' : 'C$')

/** A price without its currency sign, for a tile labelled with it: "1,234.56", one unbroken figure. */
export const barePrice = (value: number, market: DaytradeMarket): string => priceOf(value, market).replace(curOf(market), '')

export const isSkipped = (stats: object): stats is Skipped => 'skipped' in stats

/**
 * A replay skipped because the stock has too little 5-minute history ("only 9 full past session(s); need at
 * least 20"): the "No replay" group. A replay skipped for another reason (a failed history fetch, no bars after
 * the entry) is not in it.
 */
export const tooLittleHistory = (skipped: string | null | undefined): boolean =>
  typeof skipped === 'string' && /only \d+ full past session/.test(skipped)

/** "This rule on TGTX's last 55 sessions: fired 37 times, 5 target, 20 stop; average −0.12R before costs" */
export function historyLine(symbol: string, h: HistoryStats | Skipped): string {
  if (isSkipped(h)) return `No history: ${h.skipped}`
  return `This rule on ${symbol}'s last ${h.sessions} sessions: fired ${h.fired} times, ${h.target} target, ${h.stop} stop; average ${fmtR(h.avg_r)} before costs`
}

/** "Cost 3.10% round trip = 0.53R" */
export const costLine = (costPct: number, costR: number): string => `Cost ${costPct.toFixed(2)}% round trip = ${costR.toFixed(2)}R`

/** "10,000 replays: target first 34% · stop first 52% · neither 14% · green at close 48%" */
export function oddsLine(r: ReplayStats | Skipped): string {
  if (isSkipped(r)) return `No replay: ${r.skipped}`
  return `${r.replays.toLocaleString('en-CA')} replays: target first ${fmtShare(r.target_first)} · stop first ${fmtShare(r.stop_first)} · neither ${fmtShare(r.neither)} · green at close ${fmtShare(r.green)}`
}

/** " · +2.00R before costs, +0.64R after", or the one R value there is. */
function resultR(s: Signal): string {
  if (s.grossR !== null && s.netR !== null) return ` · ${fmtR(s.grossR)} before costs, ${fmtR(s.netR)} after`
  if (s.grossR !== null) return ` · ${fmtR(s.grossR)} before costs`
  if (s.netR !== null) return ` · ${fmtR(s.netR)} after costs`
  return ''
}
const exitText = (s: Signal) =>
  `${s.exitAt === null ? '' : ` ${etClock(s.exitAt)}`}${s.exitPrice === null ? '' : ` (${priceOf(s.exitPrice, s.market)})`}`

/** Where the tracked signal stands: open with its last price, or how it ended and its R before and after costs. */
export function outcomeLine(s: Signal): string {
  switch (s.status) {
    case 'open':
      return s.lastPrice === null || s.lastAt === null
        ? 'Open: no price since the signal yet'
        : `Open · last ${priceOf(s.lastPrice, s.market)} at ${etClock(s.lastAt)}`
    case 'target':
      return `Target hit${s.exitAt === null ? '' : ' at'}${exitText(s)}${resultR(s)}`
    case 'stop':
      return `Stopped out${s.exitAt === null ? '' : ' at'}${exitText(s)}${resultR(s)}`
    case 'flat':
      return `Flat at close${exitText(s)}${resultR(s)}`
  }
}

/** What a card leads with: a finished signal's R after costs and its exit, or an open one's R so far and last price. */
export interface Answer {
  /** "+0.77R after costs", "+0.52R so far", "Open" */
  big: string
  tone: 'gain' | 'loss' | null
  /** "Sold US$14.28 at 3:55 PM", "Last US$14.20 at 1:05 PM" */
  note: string
}

/** The card's answer for a signal (owner request 2026-11-25: lead with the result, the rest under Details). */
export function answerOf(s: Signal): Answer {
  if (s.status === 'open') {
    if (s.lastPrice === null || s.lastAt === null) return { big: 'Open', tone: null, note: 'No price since the signal yet' }
    const r = s.entry > s.stop ? (s.lastPrice - s.entry) / (s.entry - s.stop) : 0
    return { big: `${fmtR(r)} so far`, tone: rTone(r), note: `Last ${priceOf(s.lastPrice, s.market)} at ${etClock(s.lastAt)}` }
  }
  const r = s.netR ?? s.grossR
  const big = r === null ? statusChip(s, false).label : `${fmtR(r)} ${s.netR === null ? 'before' : 'after'} costs`
  const sold = s.exitPrice === null ? null : `Sold ${priceOf(s.exitPrice, s.market)}${s.exitAt === null ? '' : ` at ${etClock(s.exitAt)}`}`
  return { big, tone: rTone(r), note: sold ?? '' }
}

/** Breakout strength: how far the trigger bar closed above the opening-range high, in percent. */
export const strengthPct = (s: Signal): number => (s.entry / s.orHigh - 1) * 100

/**
 * "+0.92% above the range high". The trigger compares the raw close with the raw range high, but the
 * entry is stored to the cent, so a close a hair above the high can show 0.00% or less: that reads
 * "Just above the range high".
 */
export function strengthLine(s: Signal): string {
  const text = strengthPct(s).toFixed(2)
  return Number(text) > 0 ? `+${text}% above the range high` : 'Just above the range high'
}

/** "Opening range US$64.60–US$67.50 · flat by 3:55 PM" */
export const rangeLine = (s: Signal): string =>
  `Opening range ${priceOf(s.orLow, s.market)}–${priceOf(s.orHigh, s.market)} · flat by ${etClock(s.flatBy)}`

export type ChipTone = 'triggered' | 'waiting' | 'target' | 'stopped' | 'neutral'

const ENDED: Record<Exclude<SignalStatus, 'open'>, { label: string; tone: ChipTone }> = {
  target: { label: 'Target hit', tone: 'target' },
  stop: { label: 'Stopped out', tone: 'stopped' },
  flat: { label: 'Flat at close', tone: 'neutral' },
}

/**
 * A signal's status chip, the same words and glass chip on the Day trade page and Today: an open one
 * is Fresh (10 minutes after its trigger bar) or Late, then how it ended.
 */
export function statusChip(s: Pick<Signal, 'status'>, fresh: boolean): { label: string; tone: ChipTone } {
  if (s.status !== 'open') return ENDED[s.status]
  return fresh ? { label: 'Fresh', tone: 'triggered' } : { label: 'Late', tone: 'waiting' }
}

/** A day that has run a cycle (scanning, done, or failed after an update): it says so when nothing made a top 3. */
export const hasRun = (day: DayRow | null): boolean =>
  day !== null && (day.status === 'scanning' || day.status === 'done' || (day.status === 'failed' && day.lastUpdate !== null))

/** An R value's colour as shown to two decimals: gain, loss, or none at 0.00R. */
export const rTone = (r: number | null): 'gain' | 'loss' | null => {
  const shown = r === null ? 0 : Number(r.toFixed(2))
  return shown > 0 ? 'gain' : shown < 0 ? 'loss' : null
}

/** The skill's top 3 in rank order (any eligibility, any after-costs place); a missing rank (before migration 0014) is no rank. */
export const skillSignals = (list: readonly Signal[]): Signal[] =>
  list.filter((s) => s.skillRank != null).sort((a, b) => a.skillRank! - b.skillRank!)

/** Under the skill's title when its list is empty: no signals yet, or signals none of which is ranked yet. */
export const skillEmptyLine = (signals: number): string => (signals === 0 ? NO_SIGNALS : "The skill's ranking is set at 10:00 AM ET.")

/** The top 3 by rank, then the eligible ones, then by net history R (missing last), then the earliest. */
export function orderSignals(list: readonly Signal[]): Signal[] {
  const key = (s: Signal) => [s.rank ?? 99, s.eligible ? 0 : 1, -(s.netHistoryR ?? -Infinity)]
  return [...list].sort((a, b) => {
    const ka = key(a)
    const kb = key(b)
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i]
    return a.triggerAt.localeCompare(b.triggerAt) || a.symbol.localeCompare(b.symbol)
  })
}

/** Why a signal is (or is not) one of the top 3, in the pipeline's order of checks. */
export function whyNotTop3(s: Signal): string {
  if (s.rank !== null) return `Top 3 (#${s.rank})`
  if (s.eligible) return 'Ranked below the top 3'
  if (isSkipped(s.history)) return `Not enough history: ${s.history.skipped}`
  if (isSkipped(s.replay)) return `No replay: ${s.replay.skipped}`
  if (s.history.fired < MIN_FIRED || s.netHistoryR === null) return `Fired only ${s.history.fired} times in its history (needs ${MIN_FIRED})`
  if (s.netHistoryR <= 0) return `History is ${fmtR(s.netHistoryR)} after costs`
  if (s.netReplayR !== null && s.netReplayR <= 0) return `Replays are ${fmtR(s.netReplayR)} after costs`
  return 'Not eligible'
}

export interface RecordSummary {
  /** Finished trading days counted (at most 20 or 60). */
  days: number
  count: number
  target: number
  stop: number
  flat: number
  /** Average R before costs; null with no finished trade (or none with a gross R). */
  avgGrossR: number | null
  avgNetR: number | null
  sumNetR: number
}

/** A list's record over the last 20 and 60 finished days. */
export interface ListRecord {
  last20: RecordSummary
  last60: RecordSummary
}

/**
 * Both lists' records: the skill's top 3 (`skill_rank` set) and the after-costs top 3 (`best_rank` set),
 * and every other signal followed on those days (`passed`: in neither list), to compare them with.
 */
export interface TrackRecordData {
  skill: ListRecord
  /** The skill's top 3 split by replay (owner 2026-12-01): whether the "OMH-type" picks beat the rest. */
  skillNoReplay: ListRecord
  skillReplay: ListRecord
  costs: ListRecord
  passed: ListRecord
}

export interface RecordRow {
  day: string
  status: SignalStatus
  grossR: number | null
  netR: number | null
  skillRank: number | null
  bestRank: number | null
  /** The replay was skipped for too little 5-minute history (tooLittleHistory); absent counts as replayed. */
  noReplay?: boolean
  /** The replay was skipped for another reason (a failed history fetch): in neither replay row. */
  otherSkip?: boolean
}

export const NO_REPLAY_ROW = 'No replay (under 20 days of history)'
export const WITH_REPLAY_ROW = 'With a replay'
export const NO_REPLAY_NOTE =
  'No replay: the stock had fewer than 20 full days of 5-minute history, so its 10,000 replays could not run.'
export const NO_REPLAY_CHIP = 'No replay'

/**
 * The signals of one finished day with the same outcome, lists and replay state, summed: a row of the daytrade_record
 * view (migration 0033), or one signal (recordGroup).
 */
export interface RecordGroup {
  day: string
  status: SignalStatus
  /** In the skill's top 3; null when unknown (no skill rank field before migration 0014): never "not picked". */
  skill: boolean | null
  /** Shown in the after-costs top 3 that day. */
  best: boolean
  noReplay: boolean
  otherSkip: boolean
  count: number
  /** How many have a gross R, and its sum; the same after costs. */
  grossN: number
  grossSum: number
  netN: number
  netSum: number
}

/** One signal as a group of one. */
export const recordGroup = (r: RecordRow): RecordGroup => ({
  day: r.day,
  status: r.status,
  skill: r.skillRank === undefined ? null : r.skillRank !== null,
  best: r.bestRank !== null,
  noReplay: r.noReplay === true,
  otherSkip: r.otherSkip === true,
  count: 1,
  grossN: r.grossR === null ? 0 : 1,
  grossSum: r.grossR ?? 0,
  netN: r.netR === null ? 0 : 1,
  netSum: r.netR ?? 0,
})

/** Finished signals only: an open one on a finished day (never finalized) counts nowhere. */
function summarize(groups: readonly RecordGroup[], days: readonly string[]): RecordSummary {
  const within = new Set(days)
  const mine = groups.filter((g) => within.has(g.day) && g.status !== 'open')
  const total = (of: (g: RecordGroup) => number): number => mine.reduce((sum, g) => sum + of(g), 0)
  const ended = (status: SignalStatus): number => total((g) => (g.status === status ? g.count : 0))
  const grossN = total((g) => g.grossN)
  const netN = total((g) => g.netN)
  const netSum = total((g) => g.netSum)
  return {
    days: days.length,
    count: total((g) => g.count),
    target: ended('target'),
    stop: ended('stop'),
    flat: ended('flat'),
    avgGrossR: grossN ? total((g) => g.grossSum) / grossN : null,
    avgNetR: netN ? netSum / netN : null,
    sumNetR: netSum,
  }
}

/** Finished days the record needs before it stops calling itself short: the longer window full. */
const FULL_RECORD = 60

/**
 * Says plainly that the record is too short to judge while the 60-day window is not full; null before
 * the first finished day (recordEmptyLine shows) and once it is.
 */
export function shortRecordLine(record: TrackRecordData): string | null {
  const days = record.costs.last60.days
  if (days === 0 || days >= FULL_RECORD) return null
  return `A short record: ${days} finished trading ${days === 1 ? 'day' : 'days'}. That is too few to say either list works, so treat it as a trial.`
}

/** The line in place of the track record before the first finished day; null once there is one (a list with no finished trade shows a dash row). */
export const recordEmptyLine = (t: RecordSummary): string | null => (t.days === 0 ? NO_RECORD : null)

const windows = (groups: readonly RecordGroup[], doneDays: readonly string[]): ListRecord => ({
  last20: summarize(groups, doneDays.slice(0, 20)),
  last60: summarize(groups, doneDays.slice(0, 60)),
})

/**
 * Each list's outcomes over the last 20 and 60 finished days (`doneDays` newest first), from summed groups; a
 * signal in both lists counts in both. A group of unknown skill (migration 0014 not applied) may hold skill
 * picks, so it never counts as not picked.
 */
export function recordFromGroups(groups: readonly RecordGroup[], doneDays: readonly string[]): TrackRecordData {
  const skill = groups.filter((g) => g.skill === true)
  return {
    skill: windows(skill, doneDays),
    skillNoReplay: windows(skill.filter((g) => g.noReplay), doneDays),
    skillReplay: windows(skill.filter((g) => !g.noReplay && !g.otherSkip), doneDays),
    costs: windows(groups.filter((g) => g.best), doneDays),
    passed: windows(groups.filter((g) => g.skill === false && !g.best), doneDays),
  }
}

/** The same record from every signal. */
export const trackRecord = (rows: readonly RecordRow[], doneDays: readonly string[]): TrackRecordData =>
  recordFromGroups(rows.map(recordGroup), doneDays)

/** The daytrade_record view is missing (migration 0033 not applied yet): PostgREST's PGRST205 or Postgres' 42P01. */
export function isMissingRecordView(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const { message } = error as { message?: unknown }
  return (
    typeof message === 'string' &&
    message.includes('daytrade_record') &&
    (message.includes('schema cache') || message.includes('does not exist'))
  )
}
