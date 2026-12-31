/** The portfolio's inputs, as the dashboard reads them from Supabase (spec §7, §8). */

export type Account = 'tfsa' | 'rrsp' | 'fhsa' | 'non_registered' | 'crypto'
export type AssetType = 'stock' | 'crypto'
export type Currency = 'CAD' | 'USD'
export type Market = 'US' | 'TSX'

export const ACCOUNTS: readonly Account[] = ['tfsa', 'rrsp', 'fhsa', 'non_registered', 'crypto']
export const ACCOUNT_LABELS: Record<Account, string> = {
  tfsa: 'TFSA',
  rrsp: 'RRSP',
  fhsa: 'FHSA',
  non_registered: 'Non-registered',
  crypto: 'Crypto',
}
/** Accounts whose gains are taxed (spec §7.5); the others are sheltered. */
export const TAXABLE: ReadonlySet<Account> = new Set(['crypto', 'non_registered'])

/** The share of a capital gain that is taxed (spec §7.5). */
export const INCLUSION_RATE = 0.5

/** A buy (a `lots` row) or a sell (a `sells` row). Days are ISO dates, `YYYY-MM-DD`. */
export interface Trade {
  side: 'buy' | 'sell'
  account: Account
  symbol: string
  assetType: AssetType
  qty: number
  price: number
  currency: Currency
  /** CAD per USD for a USD trade; null for CAD trades and for USD trades from before spec rev 2. */
  fxRateCad: number | null
  day: string
}

/**
 * A trade with its stock's splits counted: quantity and price in today's shares, as Yahoo's closes are. Only
 * `countTrades` (lib/portfolio/splits.ts) makes one, so whatever values trades can't be given them as typed.
 */
export type CountedTrade<T extends Trade = Trade> = T & {
  /** Today's shares per share typed. */
  factor: number
}

/** A trade as stored: its row id in `lots` or `sells`, for the trade list's Edit and Delete. */
export interface RecordedTrade extends Trade {
  id: number
  /** A buy's note; sells have none. */
  notes: string | null
}

/** One stored daily close (`daily_closes`). */
export interface Close {
  day: string
  close: number
  currency: Currency
}

/** The key an asset's closes are stored under. */
export const assetKey = (assetType: AssetType, symbol: string): string => `${assetType}:${symbol}`

/** A held asset in one account, at average cost (adjusted cost base) in CAD. */
export interface Position {
  account: Account
  symbol: string
  assetType: AssetType
  qty: number
  costCad: number
  /** The day the position last went from nothing held to something held. */
  openedOn: string
}

/** A sell's result at average cost, in CAD. */
export interface Sale {
  account: Account
  symbol: string
  assetType: AssetType
  day: string
  qty: number
  proceedsCad: number
  costCad: number
  gainCad: number
  /** Days since the position was opened. */
  heldDays: number
}
