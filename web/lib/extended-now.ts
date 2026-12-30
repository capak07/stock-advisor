/**
 * Pre & after hours' Price now: each shown stock's latest trade, pre- and after-hours included, one Yahoo chart request
 * per stock (5-minute bars with the extended sessions), from the chart base the 1D charts use (lib/intraday.ts
 * chartBase, so the e2e tests reach their Yahoo stub). It was built for the movers lists (removed by the owner on
 * 2026-12-09), whose schedule the Pre-market forecast still uses (`extendedSchedule`): every minute from 4:00 AM to
 * 8:00 PM New York time on weekdays up to a result day, from 4:00 AM when the page opened before it.
 * It reuses Spike watch's quote shape and hook (lib/spikes-now.ts, components/useLiveNow). Display only; nothing is
 * stored. Spec: docs/superpowers/specs/2026-12-07-extended-hours-design.md
 *
 * The Pre-market forecast's Price now (2026-12-08) is the same fetch for its 10 stocks, from 4:00 AM on the forecast's
 * result day (`forecastSchedule`); the quote also carries the chart's first pre-market trade, its R until it settles.
 * The After-hours forecast's (2026-12-09) is the same fetch again, from its 4:10 PM build to 8:00 PM (`afterhoursSchedule`).
 */

import { nyTime } from './daytrade'
import { chartBase } from './intraday'
import { getJson, type Fetch } from './quotes'
import { AUTO_EVERY, NOW_MAX, askedSymbols, type NowQuote, type Updates } from './spikes-now'

/** Requests in flight at once. */
const AT_ONCE = 6
/** Pre-market opens at 4:00 AM and after hours ends at 8:00 PM, New York time (minutes after midnight). */
const EXTENDED_OPEN = 4 * 60
const EXTENDED_CLOSE = 20 * 60

/** Before 4:00 AM, the page asks this long after it, in ms. */
const AFTER_START = 5_000

/**
 * When the page asks again on its own, at `now` (ISO), for a list settled on `resultDay`, while today is on or before
 * the result day and a weekday: every minute from 4:00 AM to before 8:00 PM New York time, and before 4:00 AM at 4:00
 * (5 seconds after it); otherwise never (the list is settled, it is a weekend, or after hours is over). A holiday
 * weekday keeps asking; the price just stops changing.
 */
export function extendedSchedule(resultDay: string, now: string): { updates: Updates; next: number | null } {
  const t = nyTime(now)
  if (t.day > resultDay || t.weekday === 'Sat' || t.weekday === 'Sun' || t.minutes >= EXTENDED_CLOSE) return { updates: null, next: null }
  if (t.minutes >= EXTENDED_OPEN) return { updates: 'minute', next: AUTO_EVERY }
  const clock = new Date(now) // New York is a whole number of hours from UTC: its seconds are UTC's
  const sinceMinute = clock.getUTCSeconds() * 1000 + clock.getUTCMilliseconds()
  return { updates: 'early', next: (EXTENDED_OPEN - t.minutes) * 60_000 - sinceMinute + AFTER_START }
}

/** On a day before the forecast's result day, how long the page waits before asking again, in ms: an hour (4:00 AM is
 * at least 4 hours off, a weekend days; asking again is cheap, as nothing is asked of Yahoo then). */
const WAIT_DAY_BEFORE = 3_600_000

/**
 * The Pre-market forecast's Price now, at `now` (ISO), for a forecast settled on `resultDay` (its T+1): before 4:00 AM
 * New York time on that day 'early' (the action asks nothing of Yahoo; the page shows a dash): on a day before it, it
 * asks again in an hour, and on the day itself 5 seconds after 4:00 AM; then (`extendedSchedule`) every minute to
 * before 8:00 PM and after that never; after the result day, never (the latest trade is asked once, while
 * the forecast's stocks are not all settled).
 */
export function forecastSchedule(resultDay: string, now: string): { updates: Updates; next: number | null } {
  if (nyTime(now).day >= resultDay) return extendedSchedule(resultDay, now)
  return { updates: 'early', next: WAIT_DAY_BEFORE }
}

/**
 * The After-hours forecast's Price now (2026-12-09), at `now` (ISO), for the forecast of New York `day` (built from
 * 4:10 PM): every minute on that day before 8:00 PM, when after hours ends; otherwise never.
 */
export function afterhoursSchedule(day: string, now: string): { updates: Updates; next: number | null } {
  const t = nyTime(now)
  if (t.day === day && t.minutes < EXTENDED_CLOSE) return { updates: 'minute', next: AUTO_EVERY }
  return { updates: null, next: null }
}

/** The Refresh's message, from the quotes of the stocks asked, for a list of `total` shown stocks. */
export function extendedMessage(quotes: Record<string, NowQuote>, total: number): { ok: boolean; message: string } {
  const got = Object.keys(quotes).length
  if (got === 0) return { ok: false, message: "No live prices: Yahoo didn't answer." }
  const capped = total > NOW_MAX ? ` Only the first ${NOW_MAX} of ${total} were asked.` : ''
  return { ok: true, message: `Live prices for ${got} of ${Math.min(total, NOW_MAX)}, pre- and after-hours included.${capped}` }
}

/** Yahoo's 5-minute chart for one stock with the extended sessions and the day's split events. Yahoo writes a class
 * share's dot as a dash. */
const nowUrl = (symbol: string): string =>
  `${chartBase()}/${encodeURIComponent(symbol.replaceAll('.', '-'))}?range=1d&interval=5m&includePrePost=true&events=split`

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

interface ChartResult {
  meta?: Record<string, unknown>
  timestamp?: unknown
  indicators?: { quote?: { close?: unknown }[] }
  events?: { splits?: unknown }
}

/** A five-minute bar in seconds; the regular session runs 9:30 AM to 4:00 PM New York time (minutes after midnight). */
const BAR_S = 300
const SESSION_OPEN = 9 * 60 + 30
const SESSION_CLOSE = 16 * 60

const isoOf = (seconds: number): string => new Date(seconds * 1000).toISOString()

interface Period {
  start: number
  end: number
}

const isPeriod = (p: unknown): p is Period => {
  const { start, end } = (p ?? {}) as { start?: unknown; end?: unknown }
  return typeof start === 'number' && typeof end === 'number' && end > start
}

/**
 * The regular-session periods in Yahoo's answer: the chart's own days' first (`tradingPeriods`: `{pre, regular,
 * post}` with the extended sessions, else a list of days), then the current one (`currentTradingPeriod.regular`,
 * which can already be the next day's).
 */
function periodsOf(meta: Record<string, unknown>): Period[] {
  const listed = meta.tradingPeriods
  const regular = Array.isArray(listed) ? listed : (listed as { regular?: unknown } | undefined)?.regular
  const days = Array.isArray(regular) ? regular.flatMap((d: unknown) => (Array.isArray(d) ? d : [d])) : []
  const current = (meta.currentTradingPeriod as { regular?: unknown } | undefined)?.regular
  return [...days, current].filter(isPeriod)
}

/**
 * The regular session's hours on New York `day`, in minutes after midnight: Yahoo's period of that day (a 1:00 PM
 * early close included), else 9:30 AM to 4:00 PM.
 */
function regularHours(meta: Record<string, unknown>, day: string): { open: number; close: number } {
  const period = periodsOf(meta).find((p) => nyTime(isoOf(p.start)).day === day)
  if (period) return { open: nyTime(isoOf(period.start)).minutes, close: nyTime(isoOf(period.end)).minutes }
  return { open: SESSION_OPEN, close: SESSION_CLOSE }
}

/**
 * The close a trade at `stamp` (its bar's start, in seconds) at `traded` is measured from, as a broker shows it, by
 * its session: after the regular session, Yahoo's regular-market price when its time is that same day (the day's
 * close); before it, the regular-market price when its time is an earlier day (the last close); during it, and for
 * the bar starting at the close at the close's own price (the closing print, no after-hours trade yet), the previous
 * close. Null when Yahoo leaves that close out or its time does not fit.
 */
function closeOf(meta: Record<string, unknown>, stamp: number, traded: number): NowQuote['fromClose'] | null {
  const bar = nyTime(isoOf(stamp))
  const hours = regularHours(meta, bar.day)
  const closingPrint = bar.minutes === hours.close && traded === meta.regularMarketPrice
  if ((bar.minutes >= hours.open && bar.minutes < hours.close) || closingPrint) {
    const previous = [meta.chartPreviousClose, meta.previousClose].find(positive)
    return previous !== undefined ? { close: previous, session: 'day' } : null
  }
  const price = meta.regularMarketPrice
  const time = meta.regularMarketTime
  if (!positive(price) || typeof time !== 'number') return null
  const closeDay = nyTime(isoOf(time)).day
  if (bar.minutes >= hours.close) return closeDay === bar.day ? { close: price, session: 'post' } : null
  return closeDay < bar.day ? { close: price, session: 'pre' } : null
}

/**
 * The first traded pre-market bar of New York's `day` (4:00 AM to before the 9:30 AM open), as the pipeline's
 * forecast reads R: a bar on the 5-minute grid (Yahoo's live tick is not one) with a positive close; its close and its
 * bar's end. Null when there is none.
 */
function firstPremarketOf(stamps: unknown[], closes: unknown[], day: string): { price: number; at: string } | null {
  for (let i = 0; i < Math.min(stamps.length, closes.length); i++) {
    const stamp = stamps[i]
    const close = closes[i]
    if (typeof stamp !== 'number' || !positive(close) || stamp % BAR_S !== 0) continue
    const t = nyTime(new Date(stamp * 1000).toISOString())
    if (t.day === day && t.minutes >= EXTENDED_OPEN && t.minutes < SESSION_OPEN) {
      return { price: close, at: new Date((stamp + BAR_S) * 1000).toISOString() }
    }
  }
  return null
}

/**
 * The chart's latest split event (Yahoo keys them by their time; a split is dated at its day's 9:30 AM open, and the
 * pre-market trades of that day are already post-split): its New York day and Yahoo's ratio. Null with none, or none
 * with a time and two positive numbers.
 */
function splitOf(result: ChartResult): NowQuote['split'] | null {
  const splits = result.events?.splits
  if (!splits || typeof splits !== 'object') return null
  let latest: { date: number; numerator: number; denominator: number } | null = null
  for (const event of Object.values(splits as Record<string, unknown>)) {
    const { date, numerator, denominator } = (event ?? {}) as { date?: unknown; numerator?: unknown; denominator?: unknown }
    if (typeof date !== 'number' || !Number.isFinite(date) || !positive(numerator) || !positive(denominator)) continue
    if (!latest || date > latest.date) latest = { date, numerator, denominator }
  }
  return latest ? { day: nyTime(isoOf(latest.date)).day, numerator: latest.numerator, denominator: latest.denominator } : null
}

/**
 * The latest trade from Yahoo's answer: the close of the last 5-minute bar that traded (any session), else the regular
 * session's price; null for anything but a positive US$ price. `at` is that bar's start (or Yahoo's regular-market
 * time). The day high and the open are left out: this page measures from the listing price. With a traded bar, also
 * the first traded pre-market bar of that bar's New York day (`firstPremarket`, the Pre-market forecast's R) when the
 * chart has one, and the close a broker measures that trade from (`fromClose`, owner 2026-12-08: "like on wealthsimple
 * I see 39% after hours") when Yahoo gives it. Either way, the chart day's split when Yahoo dates one (`split`).
 */
export function parseExtendedNow(body: unknown): NowQuote | null {
  const result = (body as { chart?: { result?: ChartResult[] | null } } | null)?.chart?.result?.[0]
  const meta = result?.meta
  if (!result || !meta || meta.currency !== 'USD') return null
  const split = splitOf(result)
  const stamps = Array.isArray(result.timestamp) ? result.timestamp : []
  const closes = result.indicators?.quote?.[0]?.close
  if (Array.isArray(closes)) {
    for (let i = Math.min(stamps.length, closes.length) - 1; i >= 0; i--) {
      const stamp = stamps[i]
      const close = closes[i]
      if (typeof stamp === 'number' && positive(close)) {
        const at = isoOf(stamp)
        const first = firstPremarketOf(stamps, closes, nyTime(at).day)
        const fromClose = closeOf(meta, stamp, close)
        return {
          price: close,
          dayHigh: null,
          open: null,
          at,
          ...(first ? { firstPremarket: first } : {}),
          ...(fromClose ? { fromClose } : {}),
          ...(split ? { split } : {}),
        }
      }
    }
  }
  if (!positive(meta.regularMarketPrice)) return null
  const at = typeof meta.regularMarketTime === 'number' ? new Date(meta.regularMarketTime * 1000) : new Date()
  return { price: meta.regularMarketPrice, dayHigh: null, open: null, at: at.toISOString(), ...(split ? { split } : {}) }
}

/** The latest trade of each of the first `NOW_MAX` symbols (each asked once, 6 at a time). Never throws. */
export async function fetchExtendedNow(
  symbols: readonly string[],
  fetchImpl: Fetch = fetch,
): Promise<Record<string, NowQuote>> {
  const asked = askedSymbols(symbols)
  const quotes: Record<string, NowQuote> = {}
  for (let i = 0; i < asked.length; i += AT_ONCE) {
    const batch = asked.slice(i, i + AT_ONCE)
    const answers = await Promise.all(
      batch.map(async (symbol) =>
        parseExtendedNow(await getJson(fetchImpl, nowUrl(symbol), { headers: { 'User-Agent': 'Mozilla/5.0 (stock-advisor)' } })),
      ),
    )
    batch.forEach((symbol, k) => {
      const quote = answers[k]
      if (quote) quotes[symbol] = quote
    })
  }
  return quotes
}
