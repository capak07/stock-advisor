import { etClock } from './daytrade'
import { fmtPct } from './format'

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
