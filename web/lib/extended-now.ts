/**
 * Pre & after hours' Price now: each shown stock's latest trade, pre- and after-hours included, one Yahoo chart request
 * per stock (5-minute bars with the extended sessions), from the chart base the 1D charts use (lib/intraday.ts
 * chartBase, so the e2e tests reach their Yahoo stub). The page asks when it opens, on its Refresh, and every minute
 * from 4:00 AM to 8:00 PM New York time on weekdays while the list is live (its result session is today or later),
 * from 4:00 AM when it opened before it.
 * It reuses Spike watch's quote shape and hook (lib/spikes-now.ts, components/useLiveNow). Display only; nothing is
 * stored. Spec: docs/superpowers/specs/2026-12-07-extended-hours-design.md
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

/** The Refresh's message, from the quotes of the stocks asked, for a list of `total` shown stocks. */
export function extendedMessage(quotes: Record<string, NowQuote>, total: number): { ok: boolean; message: string } {
  const got = Object.keys(quotes).length
  if (got === 0) return { ok: false, message: "No live prices: Yahoo didn't answer." }
  const capped = total > NOW_MAX ? ` Only the first ${NOW_MAX} of ${total} were asked.` : ''
  return { ok: true, message: `Live prices for ${got} of ${Math.min(total, NOW_MAX)}, pre- and after-hours included.${capped}` }
}

/** Yahoo's 5-minute chart for one stock with the extended sessions. Yahoo writes a class share's dot as a dash. */
const nowUrl = (symbol: string): string =>
  `${chartBase()}/${encodeURIComponent(symbol.replaceAll('.', '-'))}?range=1d&interval=5m&includePrePost=true`

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

interface ChartResult {
  meta?: Record<string, unknown>
  timestamp?: unknown
  indicators?: { quote?: { close?: unknown }[] }
}

/**
 * The latest trade from Yahoo's answer: the close of the last 5-minute bar that traded (any session), else the regular
 * session's price; null for anything but a positive US$ price. `at` is that bar's start (or Yahoo's regular-market
 * time). The day high and the open are left out: this page measures from the listing price.
 */
export function parseExtendedNow(body: unknown): NowQuote | null {
  const result = (body as { chart?: { result?: ChartResult[] | null } } | null)?.chart?.result?.[0]
  const meta = result?.meta
  if (!result || !meta || meta.currency !== 'USD') return null
  const stamps = Array.isArray(result.timestamp) ? result.timestamp : []
  const closes = result.indicators?.quote?.[0]?.close
  if (Array.isArray(closes)) {
    for (let i = Math.min(stamps.length, closes.length) - 1; i >= 0; i--) {
      const stamp = stamps[i]
      const close = closes[i]
      if (typeof stamp === 'number' && positive(close)) {
        return { price: close, dayHigh: null, open: null, at: new Date(stamp * 1000).toISOString() }
      }
    }
  }
  if (!positive(meta.regularMarketPrice)) return null
  const at = typeof meta.regularMarketTime === 'number' ? new Date(meta.regularMarketTime * 1000) : new Date()
  return { price: meta.regularMarketPrice, dayHigh: null, open: null, at: at.toISOString() }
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
