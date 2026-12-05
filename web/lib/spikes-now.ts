/**
 * Spike watch's Now column: the latest price and the day's high so far for the listed stocks, fetched on demand by
 * the page's Refresh (the owner's 2026-10-28 decision: live prices on demand), one Yahoo chart request per stock, as
 * the top bar's Refresh does (lib/quotes.ts), from the chart base the 1D charts use (lib/intraday.ts chartBase, so the
 * e2e tests reach their Yahoo stub). Display only; nothing is stored.
 *
 * Until the 9:30 AM open Yahoo's chart still shows the last regular session (its price, high and time), so a quote is
 * compared with the list's day (`tradedSince`): one from before it has no trades yet today (Ruling R12).
 */

import { nyTime } from './daytrade'
import { chartBase } from './intraday'
import { getJson, type Fetch } from './quotes'

/** The most stocks one Refresh asks for. */
export const NOW_MAX = 60
/** Requests in flight at once. */
const AT_ONCE = 6

export interface NowQuote {
  price: number
  /** The regular session's high so far; null when Yahoo leaves it out. */
  dayHigh: number | null
  /** When Yahoo last priced it (ISO). */
  at: string
}

/** What the page's Refresh gets back (the server action `refreshSpikeNow`). */
export interface NowResult {
  ok: boolean
  message: string
  /** By symbol. */
  quotes: Record<string, NowQuote>
  at: number
}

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

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

/** Yahoo's latest regular-market price and day high, or null for anything but a positive US$ price. */
export function parseNow(body: unknown): NowQuote | null {
  const meta = (body as { chart?: { result?: { meta?: Record<string, unknown> }[] | null } } | null)?.chart?.result?.[0]?.meta
  if (!meta || !positive(meta.regularMarketPrice) || meta.currency !== 'USD') return null
  const time = typeof meta.regularMarketTime === 'number' ? new Date(meta.regularMarketTime * 1000) : new Date()
  return {
    price: meta.regularMarketPrice,
    dayHigh: positive(meta.regularMarketDayHigh) ? meta.regularMarketDayHigh : null,
    at: time.toISOString(),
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
        return parseNow(await getJson(fetchImpl, nowUrl(symbol), { headers: { 'User-Agent': 'Mozilla/5.0 (stock-advisor)' } }))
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
