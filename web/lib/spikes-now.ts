/**
 * Spike watch's Now column: the latest price, today's open and the day's high so far for the listed stocks, one Yahoo
 * chart request per stock, as the top bar's Refresh does (lib/quotes.ts), from the chart base the 1D charts use
 * (lib/intraday.ts chartBase, so the e2e tests reach their Yahoo stub). The page asks when it opens, again every minute
 * during the list day's regular session while the tab is in view, from the open when it opened before it
 * (`autoSchedule`, owner 2026-12-07: "automatic"; until then, the 2026-10-28 decision was live prices on demand), and on
 * its Refresh. Display only; nothing is stored.
 *
 * Until the 9:30 AM open Yahoo's chart still shows the last regular session (its price, high and time), so a quote is
 * compared with the list's day (`tradedSince`): one from before it has no trades yet today (Ruling R12).
 */

import type { Breakout } from './breakout'
import { etClock, nyTime } from './daytrade'
import { chartBase } from './intraday'
import { getJson, type Fetch } from './quotes'

/** The most stocks one Refresh asks for. */
export const NOW_MAX = 60
/** Requests in flight at once. */
const AT_ONCE = 6
/** How often the page asks again during the session, in ms. */
export const AUTO_EVERY = 60_000
/** The regular session on New York's clock, in minutes after midnight: 9:30 AM to 4:00 PM. */
const SESSION_OPEN = 9 * 60 + 30
const SESSION_CLOSE = 16 * 60

export interface NowQuote {
  price: number
  /** The regular session's high so far; null when Yahoo leaves it out. */
  dayHigh: number | null
  /** The regular session's open, from the day's bar; null when Yahoo leaves it out or the bar is another day's. */
  open: number | null
  /** When Yahoo last priced it (ISO). */
  at: string
  /**
   * Pre & after hours only (lib/extended-now.ts): the first traded pre-market bar (4:00 AM on) of the latest bar's New
   * York day, its close and its bar's end (ISO), as the forecast's R; absent when the chart has none.
   */
  firstPremarket?: { price: number; at: string }
  /**
   * Pre & after hours only (lib/extended-now.ts): the close the latest trade is measured from, as a broker shows it, by
   * the session of that trade: after hours from that day's close, pre-market from the last close, during the day from
   * the close before it; absent when Yahoo leaves that close out (lib/extended.ts closeLine).
   */
  fromClose?: { close: number; session: 'pre' | 'day' | 'post' }
  /** +5% Chance only (lib/breakout.ts, `refreshChanceNow`): today's opening-range breakout, once there is one. */
  breakout?: Breakout
  /** After-hours flags only (lib/overnight-now.ts): an overnight trade (8:00 PM to 4:00 AM), about 15 minutes late. */
  overnight?: true
  /**
   * Pre & after hours only (lib/extended-now.ts): the stock split Yahoo dates in the chart's day, the latest of them:
   * its New York day and its ratio as Yahoo writes it (a 1-for-20 reverse split is numerator 1, denominator 20: a
   * price from before it is 20 times higher after). Absent with none.
   */
  split?: { day: string; numerator: number; denominator: number }
}

/** What the page's Refresh gets back (the server action `refreshSpikeNow`). */
export interface NowResult {
  ok: boolean
  message: string
  /** By symbol. */
  quotes: Record<string, NowQuote>
  at: number
  /** How the prices update on their own (`autoSchedule` at the server's time). */
  updates: Updates
  /** In ms, when the page asks again on its own; null: it does not. */
  next: number | null
}

/** 'minute': every minute in the list day's session; 'open': from the open, before it; 'early': from 4:00 AM, before it
 * (Pre & after hours, lib/extended-now.ts); null: not on their own. */
export type Updates = 'minute' | 'open' | 'early' | null

/** Before the open, the page asks this long after 9:30 AM, in ms. */
const AFTER_OPEN = 5_000

/**
 * When the page asks again on its own, at `now` (ISO) for the list of `day`: on the list's day, a weekday, every minute
 * from 9:30 AM to before 4:00 PM New York, and before 9:30 AM, at the open (5 seconds after it); otherwise never (the
 * list is another day's, or the session is over). On a 1:00 PM early close it keeps asking until 4:00 PM; the price
 * just stops changing.
 */
export function autoSchedule(day: string, now: string): { updates: Updates; next: number | null } {
  const t = nyTime(now)
  if (t.day !== day || t.weekday === 'Sat' || t.weekday === 'Sun' || t.minutes >= SESSION_CLOSE) return { updates: null, next: null }
  if (t.minutes >= SESSION_OPEN) return { updates: 'minute', next: AUTO_EVERY }
  const clock = new Date(now) // New York is a whole number of hours from UTC: its seconds are UTC's
  const sinceMinute = clock.getUTCSeconds() * 1000 + clock.getUTCMilliseconds()
  return { updates: 'open', next: (SESSION_OPEN - t.minutes) * 60_000 - sinceMinute + AFTER_OPEN }
}

const UPDATES_LINE: Record<'minute' | 'open' | 'early', string> = {
  minute: ' Updates every minute.',
  open: ' Updates every minute from the 9:30 AM open.',
  early: ' Updates every minute from 4:00 AM.',
}

/** The line over the list after an answer: its message, the New York time, and how it updates itself. */
export const nowStatus = (result: NowResult): string =>
  `${result.message} ${etClock(new Date(result.at).toISOString())} New York time.${result.updates ? UPDATES_LINE[result.updates] : ''}`

/** The symbols one Refresh asks for: the first `NOW_MAX` distinct ones, in list order. */
export const askedSymbols = (symbols: readonly string[]): string[] => [...new Set(symbols)].slice(0, NOW_MAX)

/** A list's day as the action takes it: an ISO date (YYYY-MM-DD) that exists. */
export function isListDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const parsed = new Date(`${day}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day
}

/** The quote is from the list's New York day or later (it has traded today); one from before it has not. */
export const tradedSince = (quote: NowQuote, day: string): boolean => nyTime(quote.at).day >= day

/**
 * The Refresh's message, from the quotes of the stocks asked and the list's day, for a list of `total` stocks (of
 * which the first `NOW_MAX` were asked).
 */
export function nowMessage(quotes: Record<string, NowQuote>, day: string, total: number): { ok: boolean; message: string } {
  const all = Object.values(quotes)
  if (all.length === 0) return { ok: false, message: "No live prices: Yahoo didn't answer." }
  const asked = Math.min(total, NOW_MAX)
  const traded = all.filter((q) => tradedSince(q, day)).length
  const waiting = all.length - traded
  const capped = total > NOW_MAX ? ` Only the first ${NOW_MAX} of ${total} were asked.` : ''
  if (traded === 0) return { ok: true, message: `No trades yet today: live prices start at the 9:30 AM open.${capped}` }
  const notYet = waiting > 0 ? `; ${waiting} not traded yet today` : ''
  return { ok: true, message: `Live prices for ${traded} of ${asked}${notYet}.${capped}` }
}

/** Yahoo's daily chart for one stock, from the chart base `YAHOO_CHART_URL` names (the e2e stub) or Yahoo's. Yahoo writes
 * a class share's dot as a dash (BRK.B is BRK-B). */
const nowUrl = (symbol: string): string =>
  `${chartBase()}/${encodeURIComponent(symbol.replaceAll('.', '-'))}?range=1d&interval=1d`

/** The same stock's 5-minute chart of the day, asked only when the day bar's open was carried over (fetchNow). */
export const barsUrl = (symbol: string): string =>
  `${chartBase()}/${encodeURIComponent(symbol.replaceAll('.', '-'))}?range=1d&interval=5m`

export const HEADERS = { headers: { 'User-Agent': 'Mozilla/5.0 (stock-advisor)' } }

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

interface ChartResult {
  meta?: Record<string, unknown>
  timestamp?: unknown
  indicators?: { quote?: { open?: unknown }[] }
}

/** The open of the answer's last daily bar when that bar is from `at`'s New York day (the day priced), else null. */
function dailyOpen(result: ChartResult, at: string): number | null {
  const stamps = Array.isArray(result.timestamp) ? result.timestamp : []
  const opens = result.indicators?.quote?.[0]?.open
  const stamp = stamps.at(-1)
  const open = Array.isArray(opens) ? opens.at(-1) : undefined
  if (typeof stamp !== 'number' || !positive(open)) return null
  return nyTime(new Date(stamp * 1000).toISOString()).day === nyTime(at).day ? open : null
}

/** An open below the day's low or above its high (where Yahoo gives them) cannot be the day's: Yahoo sometimes carries
 * the day before's open into today's bar (SKIL 2026-12-17: 1.99, Dec 16's open, under a low of 3.72). */
function outsideDay(open: number, meta: Record<string, unknown>): boolean {
  const low = meta.regularMarketDayLow
  const high = meta.regularMarketDayHigh
  return (positive(low) && open < low * (1 - 1e-6)) || (positive(high) && open > high * (1 + 1e-6))
}

/** The day bar's open when it is the priced day's and inside its low and high, else null. */
function openOf(result: ChartResult, meta: Record<string, unknown>, at: string): number | null {
  const open = dailyOpen(result, at)
  return open !== null && !outsideDay(open, meta) ? open : null
}

/** Whether the answer's day bar has an open that `openOf` dropped for being outside the day (worth a second ask). */
function carriedOpen(body: unknown): boolean {
  const result = (body as { chart?: { result?: ChartResult[] | null } } | null)?.chart?.result?.[0]
  const meta = result?.meta
  if (!result || !meta || typeof meta.regularMarketTime !== 'number') return false
  const open = dailyOpen(result, new Date(meta.regularMarketTime * 1000).toISOString())
  return open !== null && outsideDay(open, meta)
}

/** The open of the first five-minute bar on `at`'s New York day in Yahoo's intraday chart, else null. */
export function firstBarOpen(body: unknown, at: string): number | null {
  const result = (body as { chart?: { result?: ChartResult[] | null } } | null)?.chart?.result?.[0]
  const stamps = Array.isArray(result?.timestamp) ? result.timestamp : []
  const opens = result?.indicators?.quote?.[0]?.open
  if (!Array.isArray(opens)) return null
  const day = nyTime(at).day
  for (let i = 0; i < stamps.length; i += 1) {
    const stamp = stamps[i]
    if (typeof stamp === 'number' && nyTime(new Date(stamp * 1000).toISOString()).day === day && positive(opens[i]))
      return opens[i]
  }
  return null
}

/** Yahoo's latest regular-market price, day high and open, or null for anything but a positive US$ price. */
export function parseNow(body: unknown): NowQuote | null {
  const result = (body as { chart?: { result?: ChartResult[] | null } } | null)?.chart?.result?.[0]
  const meta = result?.meta
  if (!result || !meta || !positive(meta.regularMarketPrice) || meta.currency !== 'USD') return null
  const time = typeof meta.regularMarketTime === 'number' ? new Date(meta.regularMarketTime * 1000) : new Date()
  const at = time.toISOString()
  return {
    price: meta.regularMarketPrice,
    dayHigh: positive(meta.regularMarketDayHigh) ? meta.regularMarketDayHigh : null,
    open: openOf(result, meta, at),
    at,
  }
}

/**
 * The live quote of each of the first `NOW_MAX` symbols (each asked once, 6 at a time), and the ones Yahoo didn't
 * price. Never throws.
 */
export async function fetchNow(
  symbols: readonly string[],
  fetchImpl: Fetch = fetch,
): Promise<{ quotes: Record<string, NowQuote>; missing: string[] }> {
  const asked = askedSymbols(symbols)
  const quotes: Record<string, NowQuote> = {}
  const missing: string[] = []
  for (let i = 0; i < asked.length; i += AT_ONCE) {
    const batch = asked.slice(i, i + AT_ONCE)
    const answers = await Promise.all(
      batch.map(async (symbol) => {
        const body = await getJson(fetchImpl, nowUrl(symbol), HEADERS)
        const quote = parseNow(body)
        // a carried-over open: today's real one is the first five-minute bar's (one more ask, for this stock only)
        if (quote && carriedOpen(body)) quote.open = firstBarOpen(await getJson(fetchImpl, barsUrl(symbol), HEADERS), quote.at)
        return quote
      }),
    )
    batch.forEach((symbol, k) => {
      const quote = answers[k]
      if (quote) quotes[symbol] = quote
      else missing.push(symbol)
    })
  }
  return { quotes, missing }
}
