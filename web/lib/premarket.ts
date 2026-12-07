import { etClock } from './daytrade'
import { fmtPct, fmtPrice } from './format'

/**
 * A stock's reading before the open, as the pipeline stores it (advisor/premarket): `priced` (a price, its move
 * on yesterday's close and the bar's time came back), `no_trades` (Yahoo answered; nothing traded yet) or
 * `failed` (the lookup failed). Rows stored before the reading existed have none.
 */
export type PremarketStatus = 'priced' | 'no_trades' | 'failed'

/** The fields a +5% pick and a Runners signal share for their pre-market reading. */
export interface PremarketReading {
  premarketStatus: PremarketStatus | null
  /** A fraction: 0.123 is +12.3%, on yesterday's close. */
  premarketMove: number | null
  /** The priced bar's end time. */
  premarketAt: string | null
}

/**
 * "Pre-market +12.3% at 8:25 AM" (New York's clock), "No pre-market trades" or "Pre-market price unavailable";
 * null without a reading. A priced row missing its move reads as unavailable; one missing its time leaves it out.
 */
export function premarketLine(p: PremarketReading): string | null {
  switch (p.premarketStatus) {
    case null:
      return null
    case 'no_trades':
      return 'No pre-market trades'
    case 'failed':
      return 'Pre-market price unavailable'
    case 'priced': {
      if (p.premarketMove === null) return 'Pre-market price unavailable'
      const move = `Pre-market ${fmtPct(p.premarketMove * 100)}`
      return p.premarketAt === null ? move : `${move} at ${etClock(p.premarketAt)}`
    }
  }
}

/** A list's pre-market column (+5% Chance, Model top 10, Spike watch): the value (its move, or why there is none) and the line under it. */
export interface PremarketCell {
  value: string
  /** The move as a fraction, for its colour; null without one. */
  move: number | null
  sub: string | null
}

/**
 * The pre-market column: a priced move ("+12.3%") over its price and time on New York's clock ("US$1.71 · 8:25
 * AM", either left out when missing); "No trades" over "before the open"; "Unavailable" over "lookup failed"
 * when the lookup failed, or over "move not known" when a priced row has no move. Null on rows from before the reading.
 */
export function premarketCell(p: PremarketReading & { premarketPrice: number | null }): PremarketCell | null {
  switch (p.premarketStatus) {
    case null:
      return null
    case 'no_trades':
      return { value: 'No trades', move: null, sub: 'before the open' }
    case 'failed':
      return { value: 'Unavailable', move: null, sub: 'lookup failed' }
    case 'priced': {
      if (p.premarketMove === null) return { value: 'Unavailable', move: null, sub: 'move not known' }
      const parts = [
        p.premarketPrice === null ? null : fmtPrice(p.premarketPrice, 'USD'),
        p.premarketAt === null ? null : etClock(p.premarketAt),
      ].filter((part): part is string => part !== null)
      return { value: fmtPct(p.premarketMove * 100), move: p.premarketMove, sub: parts.length ? parts.join(' · ') : null }
    }
  }
}
