'use server'

import { ownerClient } from '@/lib/auth'
import { askedSymbols, fetchNow, isListDay, nowMessage, type NowResult } from '@/lib/spikes-now'

/** A listed symbol as the pipeline stores it; anything else sent to this action is dropped. */
const SYMBOL = /^[A-Z0-9][A-Z0-9.-]{0,9}$/

/**
 * Spike watch's Refresh: the latest price and day high of the listed stocks (the stocks the list shows: its top 10,
 * never more than 60), from Yahoo, for the page's Now column only (lib/spikes-now.ts). `day` is the list's day: a
 * quote from before it has no trades yet today, and the message says so (`nowMessage`, Ruling R12). Nothing is
 * stored. The result type lives in lib/spikes-now.ts, so components type their `refresh` prop without importing this
 * server code (Ruling R3).
 */
export async function refreshSpikeNow(symbols: string[], day: string): Promise<NowResult> {
  const supabase = await ownerClient()
  if (!supabase) return { ok: false, message: 'Only the owner can refresh prices.', quotes: {}, at: Date.now() }
  if (!isListDay(day)) return { ok: false, message: 'No list day to price.', quotes: {}, at: Date.now() }
  const wanted = [...new Set((Array.isArray(symbols) ? symbols : []).filter((s) => typeof s === 'string' && SYMBOL.test(s)))]
  if (wanted.length === 0) return { ok: false, message: 'No listed stocks to price.', quotes: {}, at: Date.now() }

  const { quotes } = await fetchNow(askedSymbols(wanted))
  return { ...nowMessage(quotes, day, wanted.length), quotes, at: Date.now() }
}
