'use server'

import { asksBreakouts, fetchBreakouts } from '@/lib/breakout'
import { serverNow } from '@/lib/data/clock'
import { tradedSince, type NowResult } from '@/lib/spikes-now'
import { refreshSpikeNow } from '../spikes/actions'

/**
 * +5% Chance's live prices for today's list (its Price now column: the price and its change from today's open): the
 * same owner-only Yahoo lookup and schedule as Spike watch's Now column (lib/spikes-now.ts), for the stocks the list
 * shows. On the list's day from 9:50 AM each stock that has traded today also gets its opening-range breakout, once
 * it has one, for the Breaking out pill (owner 2026-12-21, lib/breakout.ts: one more Yahoo chart per stock). Nothing
 * is stored.
 */
export async function refreshChanceNow(symbols: string[], day: string): Promise<NowResult> {
  const result = await refreshSpikeNow(symbols, day)
  const now = await serverNow()
  if (!result.ok || !asksBreakouts(day, now)) return result
  const traded = Object.keys(result.quotes).filter((s) => tradedSince(result.quotes[s], day))
  const breakouts = await fetchBreakouts(traded, day, now)
  for (const [symbol, breakout] of Object.entries(breakouts)) result.quotes[symbol].breakout = breakout
  return result
}
