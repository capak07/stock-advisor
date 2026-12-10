'use server'

import { ownerClient } from '@/lib/auth'
import { serverNow } from '@/lib/data/clock'
import { loadNewestList } from '@/lib/data/movers'
import { extendedMessage, extendedSchedule, fetchExtendedNow } from '@/lib/extended-now'
import type { MoversNowResult } from '@/lib/movers'
import { askedSymbols, isListDay } from '@/lib/spikes-now'

/** A listed symbol as the pipeline stores it; anything else sent to this action is dropped. */
const SYMBOL = /^[A-Z0-9][A-Z0-9.-]{0,9}$/

/**
 * Pre-market movers' live prices: the latest trade of the morning's stocks the page shows (never more than 60), pre-
 * and after-hours included, from Yahoo (lib/extended-now.ts). `day` is the morning's day: the page asks again every
 * minute from 4:00 AM to 8:00 PM New York time that day and never after it (`extendedSchedule` at the server's time,
 * which the browser tests pin: lib/data/clock.ts). The answer's time is the server's too: a regular-session trade from
 * before its day names that day (CloseLine). Every answer to the owner also names the newest list stored (`newest`,
 * one row: lib/data/movers loadNewestList), so a page showing an older list re-renders (components/movers/MoversList);
 * with no symbols the action only reads that. Nothing is stored.
 */
export async function refreshMoversNow(symbols: string[], day: string): Promise<MoversNowResult> {
  const supabase = await ownerClient()
  const none = { quotes: {}, at: Date.now(), updates: null, next: null, newest: null }
  if (!supabase) return { ok: false, message: 'Only the owner can refresh prices.', ...none }
  if (!isListDay(day)) return { ok: false, message: 'No list day to price.', ...none }
  const wanted = [...new Set((Array.isArray(symbols) ? symbols : []).filter((s) => typeof s === 'string' && SYMBOL.test(s)))]
  if (wanted.length === 0) return { ok: false, message: 'No listed stocks to price.', ...none, newest: await loadNewestList(supabase) }

  const [quotes, newest] = await Promise.all([fetchExtendedNow(askedSymbols(wanted)), loadNewestList(supabase)])
  const answered = await serverNow()
  const schedule = extendedSchedule(day, answered)
  return { ...extendedMessage(quotes, wanted.length), quotes, at: Date.parse(answered), ...schedule, newest }
}
