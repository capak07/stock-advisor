/**
 * Stock splits counted in the trades (design 2026-12-31); mirrors the pipeline's portfolio/splits.py, and
 * testdata/stock_splits.json holds the cases both must pass.
 *
 * Trades are stored as they were typed. Yahoo's closes are always on today's shares, so `countTrades` puts a
 * trade's quantity and price on them too. Quantity times price never changes, so nothing after it (average
 * cost, value, returns) needs to know about splits.
 */

import { shortDay } from '../dates'
import { inOrder, positionKey, QTY_EPSILON } from './ledger'
import type { Account, CountedTrade, Position, Trade } from './types'

/** A stock's split. The ratio is new shares per old one: 0.05 is 1-for-20. */
export interface Split {
  symbol: string
  /** The first day on the new shares. */
  day: string
  ratio: number
  /** False for what Yahoo lists as a split but usually isn't one (a spin-off). */
  counted: boolean
}

/** What the owner says one account holds right after a split. */
export interface SplitCount {
  symbol: string
  day: string
  account: Account
  qty: number
}

export interface StockSplits {
  splits: readonly Split[]
  counts: readonly SplitCount[]
}

export const NO_SPLITS: StockSplits = { splits: [], counts: [] }

/** A split of something one account held. */
export interface SplitEvent extends Split {
  account: Account
  /** Held right before it, in the shares of that day. */
  before: number
  /** Held right after it: the owner's count, else what the ratio makes of `before`. */
  after: number
  /** What the ratio alone makes of `before`; `before` itself for a split that isn't counted. */
  yahoo: number
  /** The owner's own count is used. */
  corrected: boolean
  /** Shares after per share before. */
  factor: number
}

/** 11-for-10 is a plain ratio; 1,281-for-1,000 is a spin-off Yahoo lists as a split. */
const PLAIN_RATIO_TO = 10

/** The ratio as `whole` for `part`, with `part` from 1 to 10; null when no such pair is within `tolerance`. */
function plainRatio(ratio: number, tolerance: number): { whole: number; part: number } | null {
  for (let part = 1; part <= PLAIN_RATIO_TO; part++) {
    const whole = Math.round(ratio * part)
    if (whole > part && Math.abs((ratio * part) / whole - 1) <= tolerance) return { whole, part }
  }
  return null
}

/**
 * Whether a listed split changes the share count without the owner saying so. Below 1 always: fewer shares is
 * never a spin-off. Above 1 only a plain ratio, since Yahoo also lists spin-offs and special dividends as odd ones.
 */
export function countsByItself(ratio: number): boolean {
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio === 1) return false
  return ratio < 1 || plainRatio(ratio, 0.001) !== null
}

/** What one position holds after these trades, counted as the ledger counts them. */
function heldOf(trades: readonly Trade[]): number {
  let qty = 0
  for (const t of inOrder(trades)) {
    qty += t.side === 'buy' ? t.qty : -t.qty
    if (qty <= QTY_EPSILON) qty = 0
  }
  return qty
}

/**
 * The trades in today's shares, in the order given, and the splits of what was held. Coins, and trades on or
 * after a split's day, are as they were typed.
 */
export function countTrades<T extends Trade>(trades: readonly T[], found: StockSplits): { trades: CountedTrade<T>[]; events: SplitEvent[] } {
  const counted = trades.map((t): CountedTrade<T> => ({ ...t, factor: 1 }))
  const events: SplitEvent[] = []
  if (found.splits.length === 0) return { trades: counted, events }

  const bySymbol = new Map<string, Split[]>()
  for (const split of [...found.splits].sort((a, b) => (a.day < b.day ? -1 : 1))) {
    bySymbol.set(split.symbol, [...(bySymbol.get(split.symbol) ?? []), split])
  }
  const positions = new Map<string, CountedTrade<T>[]>()
  for (const t of counted) {
    if (t.assetType !== 'stock' || !bySymbol.has(t.symbol)) continue
    const key = positionKey(t)
    const group = positions.get(key)
    if (group) group.push(t)
    else positions.set(key, [t])
  }
  for (const group of positions.values()) {
    const { account, symbol } = group[0]
    for (const split of bySymbol.get(symbol)!) {
      const earlier = group.filter((t) => t.day < split.day)
      const before = heldOf(earlier)
      const own = before > 0 ? found.counts.find((c) => c.account === account && c.symbol === symbol && c.day === split.day) : undefined
      const listed = split.counted ? split.ratio : 1
      const factor = own ? own.qty / before : listed
      for (const t of earlier) {
        t.qty *= factor
        t.price /= factor
        t.factor *= factor
      }
      if (before > 0) {
        events.push({ ...split, account, before, after: before * factor, yahoo: before * listed, corrected: own !== undefined, factor })
      }
    }
  }
  return { trades: counted, events }
}

/** A position's splits since it was opened: the ones that changed what is held now. */
export const splitsOf = (events: readonly SplitEvent[], p: Pick<Position, 'account' | 'assetType' | 'symbol' | 'openedOn'>): SplitEvent[] =>
  p.assetType === 'stock' ? events.filter((e) => e.account === p.account && e.symbol === p.symbol && e.day > p.openedOn) : []

/** Today's shares per share of `day`, from one position's splits. */
export const factorAfter = (events: readonly SplitEvent[], day: string): number =>
  events.reduce((factor, e) => (e.day > day ? factor * e.factor : factor), 1)

/**
 * "1-for-20", "3-for-2", or an odd ratio as it is: "1-for-2.285", "1,281-for-1,000". Closer than `countsByItself`
 * asks: a name must not round 1-for-2.285 to 7-for-16.
 */
export function splitName(ratio: number): string {
  const plain = plainRatio(ratio < 1 ? 1 / ratio : ratio, 0.0001)
  const n = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 3 })
  if (ratio < 1) return plain ? `${n(plain.part)}-for-${n(plain.whole)}` : `1-for-${n(1 / ratio)}`
  return plain ? `${n(plain.whole)}-for-${n(plain.part)}` : `${n(Math.round(ratio * 1000))}-for-1,000`
}

/** What a trade form says under a day from before a split; null when no counted split comes after that day. */
export function splitHint(splits: readonly (Split & { factor?: number })[], symbol: string, day: string): string | null {
  if (day === '') return null
  const later = splits
    // a position's own splits know what they did; Yahoo's list only says whether it counts
    .filter((s) => s.symbol === symbol && s.day > day && (s.factor === undefined ? s.counted : s.factor !== 1))
    .sort((a, b) => (a.day < b.day ? -1 : 1))
  if (later.length === 0) return null
  const names = later.map((s) => `the ${splitName(s.ratio)} split on ${shortDay(s.day)}`).join(' and ')
  return `Type this trade as it was on that day. T${names.slice(1)} ${later.length === 1 ? 'is' : 'are'} counted for you.`
}
