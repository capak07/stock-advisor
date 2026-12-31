/**
 * Live prices on demand (owner decision 2026-10-28): the top bar's Refresh fetches the current price
 * of every held and watched asset, keyless, and keeps them in a private cookie for an hour. Values,
 * P/L and share counts then use them; forecasts and actions stay from the last pipeline run.
 * - Stocks: Yahoo's chart endpoint, one request each (regular-market price, USD or CAD).
 * - Coins: CoinGecko's /coins/markets in CAD, one request, the top-ranked coin per ticker, as the
 *   pipeline's coingecko collector does (pipeline/src/advisor/collectors/coingecko.py).
 */

import { addDays, daysBetween, todayInToronto } from './dates'
import type { PriceBook } from './portfolio/lookup'
import { BENCHMARK_SYMBOLS } from './portfolio/returns'
import { countsByItself, type Split } from './portfolio/splits'
import { assetKey, type AssetType, type Close, type Currency } from './portfolio/types'
import { yahooStock } from './symbols'

export const QUOTES_COOKIE = 'live_quotes'
export const QUOTES_MAX_AGE_SECONDS = 60 * 60
/** Browsers drop, without a word, a cookie whose name and value pass 4,096 bytes. */
const MAX_COOKIE_BYTES = 4096
const REQUEST_TIMEOUT_MS = 8000
/** A CoinGecko quote not updated for a day is a dead listing (as in the pipeline). */
const MAX_COIN_QUOTE_AGE_MS = 24 * 60 * 60 * 1000
/** Polygon's MATIC trades as POL (pipeline/src/advisor/collectors/coins.py RENAMED). */
const RENAMED: Record<string, string> = { MATIC: 'POL' }
export const listedAs = (symbol: string) => RENAMED[symbol] ?? symbol

export interface LiveQuote {
  price: number
  /** A stock's own currency; coins are quoted in CAD, as Wealthsimple trades them. */
  currency: Currency
  /** When the source last priced it (ISO). */
  at: string
  /** A stock's latest split of the last days, which no run may have stored yet. */
  split?: { day: string; ratio: number }
}

export interface LiveQuotes {
  fetchedAt: string
  /** By `assetKey(assetType, symbol)`. */
  quotes: Record<string, LiveQuote>
}

export const yahooUrl = (symbol: string): string =>
  `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooStock(symbol))}?range=5d&interval=1d&events=split`

export const coingeckoUrl = (symbols: readonly string[]): string =>
  `https://api.coingecko.com/api/v3/coins/markets?vs_currency=cad&symbols=${encodeURIComponent(
    [...new Set(symbols.map((s) => listedAs(s).toLowerCase()))].join(','),
  )}`

const isCurrency = (c: unknown): c is Currency => c === 'USD' || c === 'CAD'
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

/** The latest of Yahoo's split events, by its opening time that day; undefined without a real one. */
function latestSplit(events: unknown): LiveQuote['split'] {
  let latest: { date: number; ratio: number } | undefined
  for (const event of Object.values((events ?? {}) as Record<string, { date?: unknown; numerator?: unknown; denominator?: unknown } | null>)) {
    if (!event || !positive(event.date) || !positive(event.numerator) || !positive(event.denominator)) continue
    const ratio = event.numerator / event.denominator
    if (ratio !== 1 && (!latest || event.date > latest.date)) latest = { date: event.date, ratio }
  }
  return latest && { day: todayInToronto(new Date(latest.date * 1000)), ratio: latest.ratio }
}

/** Yahoo's latest regular-market price, or null for anything but a positive USD or CAD price. */
export function parseYahoo(body: unknown): LiveQuote | null {
  const result = (body as { chart?: { result?: { meta?: Record<string, unknown>; events?: { splits?: unknown } }[] | null } })?.chart?.result?.[0]
  const meta = result?.meta
  if (!meta || !positive(meta.regularMarketPrice) || !isCurrency(meta.currency)) return null
  const time = typeof meta.regularMarketTime === 'number' ? new Date(meta.regularMarketTime * 1000) : new Date()
  const split = latestSplit(result?.events?.splits)
  return { price: meta.regularMarketPrice, currency: meta.currency, at: time.toISOString(), ...(split && { split }) }
}

/** Each requested coin's CAD price from CoinGecko's rows: the top-ranked coin per ticker, if updated in the last day. */
export function parseCoingecko(symbols: readonly string[], rows: unknown, now: Date): Record<string, LiveQuote> {
  const rank = (r: Record<string, unknown>): number => (typeof r.market_cap_rank === 'number' ? r.market_cap_rank : Infinity)
  const best = new Map<string, Record<string, unknown>>()
  for (const row of Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []) {
    const ticker = String(row.symbol ?? '').toUpperCase()
    const held = best.get(ticker)
    if (!held || rank(row) < rank(held)) best.set(ticker, row)
  }
  const out: Record<string, LiveQuote> = {}
  for (const symbol of symbols) {
    const row = best.get(listedAs(symbol))
    if (!row || !positive(row.current_price) || typeof row.last_updated !== 'string') continue
    const updated = new Date(row.last_updated)
    if (Number.isNaN(updated.getTime()) || now.getTime() - updated.getTime() > MAX_COIN_QUOTE_AGE_MS) continue
    out[symbol] = { price: row.current_price, currency: 'CAD', at: updated.toISOString() }
  }
  return out
}

/**
 * The cookie's text: `v2!<fetched at>!sRY.TO~285.46~C~<priced at>!cBTC~…`, with times in base-36 seconds. About 25
 * bytes an asset, all of them characters a cookie keeps as they are, so some 160 assets fit; as JSON, 30 did. A stock
 * that split in the last days has two fields more, `~20261028~0.05`.
 */
const COOKIE_VERSION = 'v2'
const TYPE_LETTER: Record<AssetType, string> = { stock: 's', crypto: 'c' }
const TYPE_OF: Record<string, AssetType | undefined> = { s: 'stock', c: 'crypto' }
const CURRENCY_OF: Record<string, Currency | undefined> = { U: 'USD', C: 'CAD' }

const toStamp = (iso: string): string => Math.floor(Date.parse(iso) / 1000).toString(36)
const fromStamp = (text: string | undefined): string | null => {
  const at = new Date(/^[0-9a-z]{1,7}$/.test(text ?? '') ? parseInt(text!, 36) * 1000 : NaN)
  return Number.isNaN(at.getTime()) ? null : at.toISOString()
}

export function encodeQuotes({ fetchedAt, quotes }: LiveQuotes): string {
  const rows = Object.entries(quotes).map(([key, q]) => {
    const [assetType, symbol] = key.split(':') as [AssetType, string]
    const split = q.split ? [q.split.day.replaceAll('-', ''), Number(q.split.ratio.toPrecision(10))] : []
    return [TYPE_LETTER[assetType] + symbol, Number(q.price.toPrecision(10)), q.currency[0], toStamp(q.at), ...split].join('~')
  })
  return [COOKIE_VERSION, toStamp(fetchedAt), ...rows].join('!')
}

/** The cookie's quotes, or null when missing, malformed or over an hour old; a malformed quote is dropped. */
export function decodeQuotes(text: string | undefined, now: Date): LiveQuotes | null {
  const [version, stamp, ...rows] = (text ?? '').split('!')
  const fetchedAt = version === COOKIE_VERSION ? fromStamp(stamp) : null
  if (fetchedAt === null || now.getTime() - Date.parse(fetchedAt) > QUOTES_MAX_AGE_SECONDS * 1000) return null
  const quotes: Record<string, LiveQuote> = {}
  for (const row of rows) {
    const [asset, priceText, letter, pricedAt, splitDay, splitRatio] = row.split('~')
    const [assetType, symbol] = [TYPE_OF[asset.charAt(0)], asset.slice(1)]
    const [price, currency, at] = [Number(priceText), CURRENCY_OF[letter], fromStamp(pricedAt)]
    const [, y, m, d] = /^(\d{4})(\d{2})(\d{2})$/.exec(splitDay ?? '') ?? []
    const split = y ? { day: `${y}-${m}-${d}`, ratio: Number(splitRatio) } : undefined
    if (splitDay !== undefined && !(split && positive(split.ratio))) continue
    if (assetType && symbol && positive(price) && currency && at !== null) {
      quotes[assetKey(assetType, symbol)] = { price, currency, at, ...(split && { split }) }
    }
  }
  return { fetchedAt, quotes }
}

/** Yahoo can move a split's day a little; the same ratio this close is the same split (pipeline portfolio/splits.py). */
const SAME_SPLIT_DAYS = 10

/**
 * A stock's live price on the shares its stored closes are on, around a split (design 2026-12-31).
 * - A price from before a split's day is dropped: the closes may already be on the new shares.
 * - On the split's day the price is on the new shares, and the closes stay on the old ones until a run stores the
 *   split. Then the price is put back on the old ones, so the holding's value is right all day. The last close before
 *   the split tells which shares the closes are on: a run also rescales those of a stock whose split it doesn't store.
 */
function onStoredShares(quote: LiveQuote, splits: readonly Split[], closeBefore: (day: string) => number | null): number | null {
  const day = todayInToronto(new Date(quote.at))
  const own = quote.split
  if (splits.some((s) => s.day > day) || (own && own.day > day)) return null
  if (!own || !countsByItself(own.ratio)) return quote.price
  const stored = splits.some((s) => Math.abs(daysBetween(s.day, own.day)) <= SAME_SPLIT_DAYS && Math.abs(s.ratio / own.ratio - 1) <= 0.001)
  const before = stored ? null : closeBefore(own.day)
  if (before === null) return quote.price
  const old = quote.price * own.ratio
  return Math.abs(Math.log(before / old)) < Math.abs(Math.log(before / quote.price)) ? old : quote.price
}

/**
 * The book with each live quote as its asset's latest close, on the quote's Toronto day. Where shares to buy are
 * counted (`keep` is 'market', the Invest page) the price stays what the market asks, whatever the closes are on.
 */
export function withQuotes(book: PriceBook, live: LiveQuotes | null, splits: readonly Split[], keep: 'book' | 'market' = 'book'): PriceBook {
  if (!live) return book
  const latest = new Map<string, Close>()
  for (const [key, q] of Object.entries(live.quotes)) {
    const own = splits.filter((s) => assetKey('stock', s.symbol) === key)
    const price = onStoredShares(q, own, (day) => (keep === 'market' ? null : (book.on(key, addDays(day, -1))?.close ?? null)))
    if (price !== null) latest.set(key, { day: todayInToronto(new Date(q.at)), close: price, currency: q.currency })
  }
  return book.withLatest(latest)
}

/**
 * A price series ending at the live quote, on the quote's Toronto day. A quote in the other currency
 * (a coin's CAD quote on its USD Coinbase history) is converted at `usdCad`; without one, no change. `splits` are the
 * asset's own stored ones.
 */
export function withLiveClose(closes: readonly Close[], quote: LiveQuote | undefined, usdCad: number | null, splits: readonly Split[]): readonly Close[] {
  if (!quote || closes.length === 0) return closes
  const currency = closes[closes.length - 1].currency
  const live = onStoredShares(quote, splits, (day) => closes.findLast((c) => c.day < day)?.close ?? null)
  if (live === null) return closes
  const price = quote.currency === currency ? live : usdCad ? (currency === 'USD' ? live / usdCad : live * usdCad) : null
  if (price === null) return closes
  const day = todayInToronto(new Date(quote.at))
  return [...closes.filter((c) => c.day < day), { day, close: price, currency }]
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

export async function getJson(fetchImpl: Fetch, url: string, init: RequestInit = {}): Promise<unknown | null> {
  try {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), cache: 'no-store' })
    return response.ok ? await response.json() : null
  } catch {
    return null // a source that doesn't answer leaves its assets on the last run's prices
  }
}

/** Live quotes for these assets, and the symbols no source priced. Never throws. */
export async function fetchQuotes(
  assets: readonly { symbol: string; assetType: AssetType }[],
  fetchImpl: Fetch = fetch,
  now: Date = new Date(),
): Promise<{ quotes: LiveQuotes; missing: string[] }> {
  const stocks = [...new Set(assets.filter((a) => a.assetType === 'stock').map((a) => a.symbol))]
  const coins = [...new Set(assets.filter((a) => a.assetType === 'crypto').map((a) => a.symbol))]
  const [stockQuotes, coinRows] = await Promise.all([
    Promise.all(
      stocks.map(async (s) => [s, parseYahoo(await getJson(fetchImpl, yahooUrl(s), { headers: { 'User-Agent': 'Mozilla/5.0 (stock-advisor)' } }))] as const),
    ),
    coins.length ? getJson(fetchImpl, coingeckoUrl(coins)) : null,
  ])
  const coinQuotes = coins.length ? parseCoingecko(coins, coinRows, now) : {}
  const quotes: Record<string, LiveQuote> = {}
  const missing: string[] = []
  for (const [s, q] of stockQuotes) {
    if (q) quotes[assetKey('stock', s)] = q
    else missing.push(s)
  }
  for (const s of coins) {
    if (coinQuotes[s]) quotes[assetKey('crypto', s)] = coinQuotes[s]
    else missing.push(s)
  }
  return { quotes: { fetchedAt: now.toISOString(), quotes }, missing }
}

/**
 * A Refresh's answer: the message to show, and the cookie to keep, or null to leave the last one alone. The two
 * benchmarks are priced as well: returns are measured on their trading days, so without a live one a live portfolio
 * value has no day to land on and Today shows the last close's move. They are counted and named only when they are
 * among the assets, or when neither answered.
 */
export async function refreshPrices(
  assets: readonly { symbol: string; assetType: AssetType }[],
  fetchImpl: Fetch = fetch,
  now: Date = new Date(),
): Promise<{ ok: boolean; message: string; cookie: string | null }> {
  const benchmarks = Object.values(BENCHMARK_SYMBOLS).map((symbol) => ({ symbol, assetType: 'stock' as const }))
  const { quotes } = await fetchQuotes([...assets, ...benchmarks], fetchImpl, now)
  const asked = new Map(assets.map((a) => [assetKey(a.assetType, a.symbol), a.symbol]))
  const missing = [...asked].filter(([key]) => !(key in quotes.quotes)).map(([, symbol]) => symbol)
  const priced = asked.size - missing.length
  if (priced === 0) return { ok: false, message: "No live prices: Yahoo and CoinGecko didn't answer. Showing the last run's.", cookie: null }

  const cookie = encodeQuotes(quotes)
  if (`${QUOTES_COOKIE}=${encodeURIComponent(cookie)}`.length > MAX_COOKIE_BYTES) {
    return { ok: false, message: `Too many assets to keep live prices for (${asked.size}). Showing the last run's.`, cookie: null }
  }
  const notes = [
    ...(missing.length ? [` No answer for ${missing.join(', ')}: those keep the last run's price.`] : []),
    // one live benchmark is enough to give the day
    ...(benchmarks.some((b) => assetKey(b.assetType, b.symbol) in quotes.quotes)
      ? []
      : [` No answer for the benchmarks, ${benchmarks.map((b) => b.symbol).join(' and ')}: Today keeps the last close's move.`]),
  ]
  return { ok: true, message: `Live prices for ${priced} of ${asked.size}.${notes.join('')}`, cookie }
}
