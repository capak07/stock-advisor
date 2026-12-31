import { buildLedger, positionKey, tradeCad } from './ledger'
import type { FxRates } from './lookup'
import { countTrades, type SplitCount, type SplitEvent, type StockSplits } from './splits'
import type { Account, AssetType, Currency, RecordedTrade, Trade } from './types'

/** One row of the History page's trade list (Plan 5c), as it was typed. */
export interface TradeLine {
  /** `buy:12` or `sell:3`: ids are only unique within their table. */
  key: string
  id: number
  side: 'buy' | 'sell'
  day: string
  account: Account
  symbol: string
  assetType: AssetType
  qty: number
  price: number
  /** What it is in today's shares, for a trade from before a split; null when that is the same. */
  countsAs: { qty: number; price: number } | null
  currency: Currency
  /** CAD per USD, when the trade stored one. */
  fxRateCad: number | null
  /** In CAD at the trade's own rate (or the Bank of Canada's for old USD trades); null if unknown. */
  amountCad: number | null
  /** Deleting this buy would leave a later sell with more than was held. */
  strandsSells: boolean
  /** A buy's note; sells have none. */
  notes: string | null
}

/**
 * Whether an edited buy now names a different asset: another symbol, or the same symbol as another
 * kind (a coin moved into a stock account). Such an edit is checked against the stock lists again,
 * and loses its link to the pick it came from.
 */
export function buyChangedAsset(current: RecordedTrade, next: { symbol: string; assetType: AssetType }): boolean {
  return next.symbol !== current.symbol || next.assetType !== current.assetType
}

/** Problems in `after` that `before` didn't already have, so an edit can be refused for what it breaks. */
export function addedProblems(before: readonly string[], after: readonly string[]): string[] {
  const left = new Map<string, number>()
  for (const problem of before) left.set(problem, (left.get(problem) ?? 0) + 1)
  const added: string[] = []
  for (const problem of after) {
    const n = left.get(problem) ?? 0
    if (n > 0) left.set(problem, n - 1)
    else added.push(problem)
  }
  return added
}

/** What the ledger can't apply of these trades as typed. */
const problemsOf = (typed: readonly Trade[], splits: StockSplits, fx: FxRates): string[] => buildLedger(countTrades(typed, splits).trades, fx).problems

/**
 * The book with one stored trade replaced. Refuses a missing row, and an edit that would make the
 * ledger drop or shorten a trade it previously counted. The splits are counted again after it: the owner's own
 * count of a split stays, whatever was held before it.
 */
export function replaceTrade(
  typed: readonly RecordedTrade[],
  next: RecordedTrade,
  splits: StockSplits,
  fx: FxRates,
): { ok: true } | { error: string } {
  const index = typed.findIndex((t) => t.side === next.side && t.id === next.id)
  if (index < 0) return { error: `That ${next.side} was already gone.` }
  const updated = typed.map((t, i) => (i === index ? next : t))
  const added = addedProblems(problemsOf(typed, splits, fx), problemsOf(updated, splits, fx))
  if (added.length > 0) return { error: added[0] }
  return { ok: true }
}

/**
 * What these new trades would break: a sell of more than was held on its own day (a backdated one can pass the
 * check against what is held today), or a later sell left with less than it sold.
 */
export function problemsOfAdding(typed: readonly Trade[], added: readonly Trade[], splits: StockSplits, fx: FxRates): string[] {
  return addedProblems(problemsOf(typed, splits, fx), problemsOf([...typed, ...added], splits, fx))
}

/**
 * What other counts of these splits would break: a later sell left with less than it sold. Only when there is
 * more wrong than before, so a count that makes an older problem smaller goes through.
 */
export function problemsOfCounting(typed: readonly Trade[], splits: StockSplits, counts: readonly SplitCount[], fx: FxRates): string[] {
  const before = problemsOf(typed, splits, fx)
  const after = problemsOf(typed, { ...splits, counts }, fx)
  return after.length > before.length ? addedProblems(before, after) : []
}

/**
 * Every trade, newest first (a day's sells before its buys, the reverse of the ledger's order).
 * A buy that later sells depend on is marked, so Delete can say what it would break.
 */
export function tradeList(typed: readonly RecordedTrade[], splits: StockSplits, fx: FxRates): TradeLine[] {
  // Removing a buy only changes its own position's ledger, so each buy is checked against the
  // other trades of its position alone.
  const byPosition = new Map<string, RecordedTrade[]>()
  for (const t of typed) {
    const key = positionKey(t)
    const group = byPosition.get(key) ?? []
    group.push(t)
    byPosition.set(key, group)
  }
  const stranding = new Set<RecordedTrade>()
  for (const group of byPosition.values()) {
    const own = { ...splits, splits: splits.splits.filter((s) => s.symbol === group[0].symbol) }
    const problems = problemsOf(group, own, fx).length
    for (const t of group) {
      if (t.side !== 'buy') continue
      const without = group.filter((other) => other !== t)
      if (problemsOf(without, own, fx).length > problems) stranding.add(t)
    }
  }
  const { trades: counted } = countTrades(typed, splits)
  const lines = typed.map(
    (t, i): TradeLine => ({
      key: `${t.side}:${t.id}`,
      id: t.id,
      side: t.side,
      day: t.day,
      account: t.account,
      symbol: t.symbol,
      assetType: t.assetType,
      qty: t.qty,
      price: t.price,
      countsAs: counted[i].factor === 1 ? null : { qty: counted[i].qty, price: counted[i].price },
      currency: t.currency,
      fxRateCad: t.fxRateCad,
      amountCad: tradeCad(t, fx),
      strandsSells: stranding.has(t),
      notes: t.notes,
    }),
  )
  return lines.sort((a, b) => {
    if (a.day !== b.day) return a.day < b.day ? 1 : -1
    if (a.side !== b.side) return a.side === 'sell' ? -1 : 1
    return b.id - a.id
  })
}

/**
 * History's rows: the trades with each split under its day's trades, which are already in new shares, and over
 * the earlier ones it changed.
 */
export function historyLines(lines: readonly TradeLine[], events: readonly SplitEvent[]): (TradeLine | SplitEvent)[] {
  const rows: (TradeLine | SplitEvent)[] = []
  const left = [...events].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
  for (const line of lines) {
    while (left.length > 0 && left[0].day > line.day) rows.push(left.shift()!)
    rows.push(line)
  }
  return [...rows, ...left]
}

/** History's rows down to its `count`th trade. */
export function latestLines(rows: readonly (TradeLine | SplitEvent)[], count: number): (TradeLine | SplitEvent)[] {
  let trades = 0
  const end = rows.findIndex((row) => 'side' in row && ++trades === count)
  return end < 0 ? [...rows] : rows.slice(0, end + 1)
}
