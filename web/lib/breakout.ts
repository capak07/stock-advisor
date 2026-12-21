/**
 * +5% Chance's Breaking out pill (owner 2026-12-21: "add the breaking out pill", live on the page): a listed stock's
 * opening-range breakout today, read from Yahoo's 5-minute chart each time the page prices the list (lib/spikes-now.ts,
 * every minute in the session). The rule is the Day trade page's (pipeline daytrade/cycle.py) without its price and
 * volume filters, as the 2026-12-21 breakout test read it: the range is the first 15 minutes (the 9:30, 9:35 and 9:40
 * bars that traded), and the breakout is the first completed bar starting 9:45 AM to 3:25 PM whose CLOSE is above the
 * range's high; its time is that bar's close time and its price that close. Display only; nothing is stored, so the
 * pill shows only on the list's day.
 */

import { nyTime } from './daytrade'
import { fmtPrice } from './format'
import { getJson, type Fetch } from './quotes'
import { HEADERS, barsUrl } from './spikes-now'

export interface Breakout {
  /** The breakout bar's close. */
  price: number
  /** When that bar closed (ISO). */
  at: string
}

/** The pill's tooltip: the rule and what the 2026-12-21 test found for the page's top 10. */
export const BREAKOUT_LINE =
  "Breaking out: the first 5-minute bar from 9:45 AM to 3:25 PM that closed above the high of the first 15 minutes (the 9:30, 9:35 and 9:40 bars); the time is when that bar closed and the price its close. On 70 mornings (Sep to Dec 2026), top-10 stocks that broke out went on to +20% above that price on 19%, stocks off the list on under 1%. But about half the list breaks out most days, 60% fell back to the middle of the first 15 minutes' range first, and the median close was 2.4% under that price. Past days, not a forecast."

/** A bar's length, in seconds. */
const BAR = 300
/** The range bars start 9:30 to 9:40 AM; breakout bars start 9:45 AM to 3:25 PM (New York, minutes after midnight). */
const RANGE_START = 9 * 60 + 30
const AFTER_RANGE = 9 * 60 + 45
const LAST_START = 15 * 60 + 25
/** The first breakout bar (9:45 AM) closes at 9:50. */
const FIRST_CLOSE = AFTER_RANGE + 5
/** Requests in flight at once. */
const AT_ONCE = 6

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

interface Bar {
  stamp: number
  minutes: number
  high: unknown
  close: unknown
}

/**
 * The breakout in Yahoo's 5-minute chart `body` on the list's `day`, counting only bars complete at `now` (ISO), or
 * null: no range bar traded, no close above its high yet, or not a chart.
 */
export function breakoutOf(body: unknown, day: string, now: string): Breakout | null {
  const result = (body as { chart?: { result?: unknown[] | null } } | null)?.chart?.result?.[0] as
    | { timestamp?: unknown; indicators?: { quote?: { high?: unknown; close?: unknown }[] } }
    | undefined
  const stamps = Array.isArray(result?.timestamp) ? result.timestamp : []
  const quote = result?.indicators?.quote?.[0]
  const highs = Array.isArray(quote?.high) ? quote.high : []
  const closes = Array.isArray(quote?.close) ? quote.close : []
  const until = Date.parse(now) / 1000
  const bars: Bar[] = []
  stamps.forEach((stamp, i) => {
    // a bar on the 5-minute grid (never Yahoo's live tick), complete by now, on the list's day
    if (typeof stamp !== 'number' || stamp % BAR !== 0 || stamp + BAR > until) return
    const t = nyTime(new Date(stamp * 1000).toISOString())
    if (t.day === day) bars.push({ stamp, minutes: t.minutes, high: highs[i], close: closes[i] })
  })
  bars.sort((a, b) => a.stamp - b.stamp)
  const range = bars.filter((b) => b.minutes >= RANGE_START && b.minutes < AFTER_RANGE).map((b) => b.high).filter(positive)
  if (range.length === 0) return null
  const high = Math.max(...range)
  const hit = bars.find((b) => b.minutes >= AFTER_RANGE && b.minutes <= LAST_START && positive(b.close) && b.close > high)
  return hit ? { price: hit.close as number, at: new Date((hit.stamp + BAR) * 1000).toISOString() } : null
}

/** Whether the page's pricing at `now` (ISO) also asks for breakouts: on the list's `day`, from 9:50 AM. */
export function asksBreakouts(day: string, now: string): boolean {
  const t = nyTime(now)
  return t.day === day && t.minutes >= FIRST_CLOSE
}

/** The pill's text: "Breaking out 10:15 · US$1.22", the time on New York's clock without AM/PM (it is 9:50 AM to 3:30 PM). */
export function breakoutLabel(b: Breakout): string {
  const minutes = nyTime(b.at).minutes
  const h = Math.floor(minutes / 60) % 12 || 12
  return `Breaking out ${h}:${String(minutes % 60).padStart(2, '0')} · ${fmtPrice(b.price, 'USD')}`
}

/** The breakouts of `symbols` on `day` at `now`, one 5-minute chart each, 6 at a time; a stock Yahoo fails is left out. */
export async function fetchBreakouts(
  symbols: readonly string[],
  day: string,
  now: string,
  fetchImpl: Fetch = fetch,
): Promise<Record<string, Breakout>> {
  const out: Record<string, Breakout> = {}
  for (let i = 0; i < symbols.length; i += AT_ONCE) {
    const batch = symbols.slice(i, i + AT_ONCE)
    const answers = await Promise.all(batch.map(async (s) => breakoutOf(await getJson(fetchImpl, barsUrl(s), HEADERS), day, now)))
    batch.forEach((s, k) => {
      const b = answers[k]
      if (b) out[s] = b
    })
  }
  return out
}
