'use server'

import { ownerClient } from '@/lib/auth'
import { NOW_MAX, fetchNow, type NowResult } from '@/lib/spikes-now'

/** A listed symbol as the pipeline stores it; anything else sent to this action is dropped. */
const SYMBOL = /^[A-Z0-9][A-Z0-9.-]{0,9}$/

/**
 * Spike watch's Refresh: the latest price and day high of the listed stocks (the first 60), from Yahoo, for the
 * page's Now column only (lib/spikes-now.ts). Nothing is stored. The result type lives in lib/spikes-now.ts, so
 * components type their `refresh` prop without importing this server code (Ruling R3).
 */
export async function refreshSpikeNow(symbols: string[]): Promise<NowResult> {
  const supabase = await ownerClient()
  if (!supabase) return { ok: false, message: 'Only the owner can refresh prices.', quotes: {}, at: Date.now() }
  const wanted = [...new Set((Array.isArray(symbols) ? symbols : []).filter((s) => typeof s === 'string' && SYMBOL.test(s)))]
  if (wanted.length === 0) return { ok: false, message: 'No listed stocks to price.', quotes: {}, at: Date.now() }

  const { quotes } = await fetchNow(wanted.slice(0, NOW_MAX))
  const priced = Object.keys(quotes).length
  if (priced === 0) return { ok: false, message: "No live prices: Yahoo didn't answer.", quotes: {}, at: Date.now() }
  return { ok: true, message: `Live prices for ${priced} of ${wanted.length}.`, quotes, at: Date.now() }
}
