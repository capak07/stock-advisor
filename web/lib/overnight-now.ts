/**
 * After-hours flags' overnight Price now (2026-12-21): between 8:00 PM and 4:00 AM New York time Yahoo has no trades, so
 * each flag's latest overnight trade comes from Alpaca's overnight feed (Blue Ocean's trades, about 15 minutes late on
 * the free plan), one request for every symbol asked. It needs the Alpaca keys on the server (`ALPACA_API_KEY_ID`,
 * `ALPACA_API_SECRET_KEY`); without them nothing is asked and the flags keep their last trade before 8:00 PM. The e2e
 * tests point `ALPACA_DATA_URL` at their stub. Display only; nothing is stored.
 */

import { getJson, type Fetch } from './quotes'
import { NOW_MAX, askedSymbols, type NowQuote } from './spikes-now'

/** Alpaca's market data base, or the e2e stub's. */
const dataBase = () => process.env.ALPACA_DATA_URL ?? 'https://data.alpaca.markets'

/** The Alpaca keys from the server's environment; null when either is missing. */
export function alpacaKeys(): { id: string; secret: string } | null {
  const id = process.env.ALPACA_API_KEY_ID
  const secret = process.env.ALPACA_API_SECRET_KEY
  return id && secret ? { id, secret } : null
}

/** An overnight trade's time as ISO: Alpaca writes up to nine digits of the second (a few runtimes refuse past three). */
function isoOfTrade(t: unknown): string | null {
  if (typeof t !== 'string') return null
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(t)
  if (!m) return null
  const ms = Date.parse(`${m[1]}${(m[2] ?? '').slice(0, 4)}${m[3]}`)
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

/** Alpaca's latest-trades answer (`{trades: {SYM: {p, t}}}`) as quotes marked overnight; a trade without a positive
 * price or a readable time is left out. */
export function parseOvernightLatest(body: unknown): Record<string, NowQuote> {
  const trades = (body as { trades?: unknown } | null)?.trades
  if (trades === null || typeof trades !== 'object') return {}
  const quotes: Record<string, NowQuote> = {}
  for (const [symbol, trade] of Object.entries(trades as Record<string, unknown>)) {
    const { p, t } = (trade ?? {}) as { p?: unknown; t?: unknown }
    const at = isoOfTrade(t)
    if (typeof p === 'number' && Number.isFinite(p) && p > 0 && at) quotes[symbol] = { price: p, dayHigh: null, open: null, at, overnight: true }
  }
  return quotes
}

/** What the overnight feed gave: 'off' without the keys, 'failed' when it didn't answer, else the quotes by symbol. */
export type Overnight = 'off' | 'failed' | Record<string, NowQuote>

/** The latest overnight trade of each symbol asked (the first NOW_MAX), in one request. */
export async function fetchOvernightNow(symbols: readonly string[], fetchImpl: Fetch = fetch): Promise<Overnight> {
  const keys = alpacaKeys()
  if (!keys) return 'off'
  const asked = askedSymbols(symbols)
  if (asked.length === 0) return {}
  const url = `${dataBase()}/v2/stocks/trades/latest?symbols=${asked.map(encodeURIComponent).join(',')}&feed=overnight`
  const body = await getJson(fetchImpl, url, { headers: { 'APCA-API-KEY-ID': keys.id, 'APCA-API-SECRET-KEY': keys.secret } })
  return body === null ? 'failed' : parseOvernightLatest(body)
}

/** An overnight session lasts 8 hours (8:00 PM to 4:00 AM), and the one before ended at least 16 hours earlier: a trade
 * within 8 hours of now is from tonight's. */
const SESSION_MS = 8 * 3_600_000

/**
 * Each symbol's latest trade at `now` (ISO): its overnight trade when that is from tonight's session and later than
 * Yahoo's (the last before 8:00 PM), else Yahoo's. An older overnight trade (an earlier night's) is left out.
 */
export function mergeOvernight(yahoo: Record<string, NowQuote>, overnight: Overnight, now: string): Record<string, NowQuote> {
  if (typeof overnight === 'string') return yahoo
  const since = Date.parse(now) - SESSION_MS
  const merged = { ...yahoo }
  for (const [symbol, quote] of Object.entries(overnight)) {
    const at = Date.parse(quote.at)
    const before = merged[symbol]
    if (at >= since && (!before || at > Date.parse(before.at))) merged[symbol] = quote
  }
  return merged
}

/** The Refresh's message overnight, from the merged quotes and what the overnight feed gave, for `total` shown flags. */
export function overnightMessage(quotes: Record<string, NowQuote>, overnight: Overnight, total: number): { ok: boolean; message: string } {
  const all = Object.values(quotes)
  if (all.length === 0) return { ok: false, message: "No live prices: Yahoo and the overnight feed didn't answer." }
  const asked = Math.min(total, NOW_MAX)
  const capped = total > NOW_MAX ? ` Only the first ${NOW_MAX} of ${total} were asked.` : ''
  if (overnight === 'off') return { ok: true, message: `Last prices before 8:00 PM for ${all.length} of ${asked}: overnight prices aren't connected yet.${capped}` }
  if (overnight === 'failed') return { ok: true, message: `Last prices before 8:00 PM for ${all.length} of ${asked}: the overnight feed didn't answer.${capped}` }
  const night = all.filter((q) => q.overnight).length
  if (night === 0) return { ok: true, message: `Live prices for ${all.length} of ${asked}: none has traded since 8:00 PM yet.${capped}` }
  const rest = all.length - night
  const notYet = rest > 0 ? `; ${rest} not traded since 8:00 PM` : ''
  return { ok: true, message: `Live prices for ${all.length} of ${asked}: ${night} from overnight trading, about 15 minutes late${notYet}.${capped}` }
}
