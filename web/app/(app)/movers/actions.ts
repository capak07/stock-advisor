'use server'

import { ownerClient } from '@/lib/auth'
import { serverNow } from '@/lib/data/clock'
import { extendedMessage, extendedSchedule, fetchExtendedNow } from '@/lib/extended-now'
import { askedSymbols, isListDay, type NowResult } from '@/lib/spikes-now'

/** A listed symbol as the pipeline stores it; anything else sent to this action is dropped. */
const SYMBOL = /^[A-Z0-9][A-Z0-9.-]{0,9}$/

/**
 * Pre-market movers' live prices: the latest trade of the morning's stocks the page shows (never more than 60), pre-
 * and after-hours included, from Yahoo (lib/extended-now.ts). `day` is the morning's day: the page asks again every
 * minute from 4:00 AM to 8:00 PM New York time that day and never after it (`extendedSchedule` at the server's time,
 * which the browser tests pin: lib/data/clock.ts). The answer's time is the server's too: a regular-session trade from
 * before its day names that day (CloseLine). Nothing is stored.
 */
export async function refreshMoversNow(symbols: string[], day: string): Promise<NowResult> {
  const supabase = await ownerClient()
  const none = { quotes: {}, at: Date.now(), updates: null, next: null }
  if (!supabase) return { ok: false, message: 'Only the owner can refresh prices.', ...none }
  if (!isListDay(day)) return { ok: false, message: 'No list day to price.', ...none }
  const wanted = [...new Set((Array.isArray(symbols) ? symbols : []).filter((s) => typeof s === 'string' && SYMBOL.test(s)))]
  if (wanted.length === 0) return { ok: false, message: 'No listed stocks to price.', ...none }

  const quotes = await fetchExtendedNow(askedSymbols(wanted))
  const answered = await serverNow()
  const schedule = extendedSchedule(day, answered)
  return { ...extendedMessage(quotes, wanted.length), quotes, at: Date.parse(answered), ...schedule }
}
