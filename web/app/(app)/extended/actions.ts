'use server'

import { AH_OVER_LINE } from '@/lib/afterhours-forecast'
import { ownerClient } from '@/lib/auth'
import { serverNow } from '@/lib/data/clock'
import { waitLine } from '@/lib/extended-forecast'
import { afterhoursSchedule, extendedMessage, fetchExtendedNow, forecastSchedule } from '@/lib/extended-now'
import { askedSymbols, isListDay, type NowResult } from '@/lib/spikes-now'

/** A listed symbol as the pipeline stores it; anything else sent to these actions is dropped. */
const SYMBOL = /^[A-Z0-9][A-Z0-9.-]{0,9}$/

/**
 * The Pre-market forecast's live prices: the latest trade of the forecast's shown stocks (never more than 60), pre- and
 * after-hours included, from Yahoo (lib/extended-now.ts). `day` is the forecast's result day (its T+1). Before 4:00 AM
 * New York time on that day nothing is asked of Yahoo: the answer says when Price now starts and when to ask again
 * (`forecastSchedule` at the server's time, which the browser tests pin: lib/data/clock.ts). From 4:00 AM, the latest
 * trade, pre-market included, every minute to 8:00 PM. The answer's `at` is the server's time too: from 9:30 AM on the
 * result day a stock without a pre-market trade has none (not "yet"), and a regular-session trade from before its day
 * names that day (CloseLine). Nothing is stored.
 */
export async function refreshForecastNow(symbols: string[], day: string): Promise<NowResult> {
  const supabase = await ownerClient()
  const none = { quotes: {}, at: Date.now(), updates: null, next: null }
  if (!supabase) return { ok: false, message: 'Only the owner can refresh prices.', ...none }
  if (!isListDay(day)) return { ok: false, message: 'No forecast day to price.', ...none }
  const wanted = [...new Set((Array.isArray(symbols) ? symbols : []).filter((s) => typeof s === 'string' && SYMBOL.test(s)))]
  if (wanted.length === 0) return { ok: false, message: 'No forecast stocks to price.', ...none }

  const asked = await serverNow()
  const schedule = forecastSchedule(day, asked)
  if (schedule.updates === 'early') return { ok: true, message: waitLine(day), quotes: {}, at: Date.parse(asked), ...schedule }
  const quotes = await fetchExtendedNow(askedSymbols(wanted))
  return { ...extendedMessage(quotes, wanted.length), quotes, at: Date.parse(await serverNow()), ...schedule }
}

/**
 * The After-hours forecast's live prices (2026-12-09): the same fetch for the forecast's shown stocks (never more than
 * 60). `day` is the night's day (T). From its 4:10 PM build to 8:00 PM New York time on T, the latest trade, after
 * hours included, every minute (`afterhoursSchedule` at the server's time, which the browser tests pin); from 8:00 PM
 * (or a later day) after hours is over: nothing is asked of Yahoo and the answer says so. Nothing is stored.
 */
export async function refreshAfterhoursNow(symbols: string[], day: string): Promise<NowResult> {
  const supabase = await ownerClient()
  const none = { quotes: {}, at: Date.now(), updates: null, next: null }
  if (!supabase) return { ok: false, message: 'Only the owner can refresh prices.', ...none }
  if (!isListDay(day)) return { ok: false, message: 'No forecast day to price.', ...none }
  const wanted = [...new Set((Array.isArray(symbols) ? symbols : []).filter((s) => typeof s === 'string' && SYMBOL.test(s)))]
  if (wanted.length === 0) return { ok: false, message: 'No forecast stocks to price.', ...none }

  const asked = await serverNow()
  const schedule = afterhoursSchedule(day, asked)
  if (schedule.updates === null) return { ok: true, message: AH_OVER_LINE, quotes: {}, at: Date.parse(asked), ...schedule }
  const quotes = await fetchExtendedNow(askedSymbols(wanted))
  return { ...extendedMessage(quotes, wanted.length), quotes, at: Date.parse(await serverNow()), ...schedule }
}
