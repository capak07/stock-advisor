'use server'

import { FLAGS_OVER_LINE, flagsNowSchedule, flagsWaitLine, isOvernightNow } from '@/lib/afterhours-flags'
import { AH_OVER_LINE } from '@/lib/afterhours-forecast'
import { ownerClient } from '@/lib/auth'
import { serverNow } from '@/lib/data/clock'
import { waitLine } from '@/lib/extended-forecast'
import { afterhoursSchedule, extendedMessage, fetchExtendedNow, forecastSchedule } from '@/lib/extended-now'
import { fetchOvernightNow, mergeOvernight, overnightMessage } from '@/lib/overnight-now'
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

/**
 * After-hours flags' live prices (2026-12-17): the same fetch for a night's flags (never more than 60, the first as
 * shown: the card sends them in its order, biggest move at the flag first). `night` is T and `resultDay` its next session D. On New York's
 * clock (`flagsNowSchedule` at the server's time, which the browser tests pin): every minute on T before 8:00 PM and on D
 * from 4:00 to before 9:30 AM from Yahoo; in the overnight sessions between them (8:00 PM to 4:00 AM, 2026-12-21) every
 * minute too, each flag's later trade of Yahoo's last and Alpaca's overnight feed (lib/overnight-now.ts, about 15 minutes
 * late; without the Alpaca keys Yahoo's alone, the last before 8:00 PM); when no session trades (a Friday night and the
 * weekend, or a holiday) nothing is asked and the answer says when it starts again (`flagsWaitLine`); from D's 9:30 AM
 * open Price now ends, with nothing asked. Nothing is stored.
 */
export async function refreshFlagsNow(symbols: string[], night: string, resultDay: string): Promise<NowResult> {
  const supabase = await ownerClient()
  const none = { quotes: {}, at: Date.now(), updates: null, next: null }
  if (!supabase) return { ok: false, message: 'Only the owner can refresh prices.', ...none }
  if (!isListDay(night) || !isListDay(resultDay) || resultDay <= night) return { ok: false, message: 'No flagged night to price.', ...none }
  const wanted = [...new Set((Array.isArray(symbols) ? symbols : []).filter((s) => typeof s === 'string' && SYMBOL.test(s)))]
  if (wanted.length === 0) return { ok: false, message: 'No flagged stocks to price.', ...none }

  const asked = await serverNow()
  const schedule = flagsNowSchedule(night, resultDay, asked)
  if (schedule.updates === 'early') return { ok: true, message: flagsWaitLine(night, resultDay, asked), quotes: {}, at: Date.parse(asked), ...schedule }
  if (schedule.updates === null) return { ok: true, message: FLAGS_OVER_LINE, quotes: {}, at: Date.parse(asked), ...schedule }
  if (!isOvernightNow(asked)) {
    const quotes = await fetchExtendedNow(askedSymbols(wanted))
    return { ...extendedMessage(quotes, wanted.length), quotes, at: Date.parse(await serverNow()), ...schedule }
  }
  const [yahoo, overnight] = await Promise.all([fetchExtendedNow(askedSymbols(wanted)), fetchOvernightNow(wanted)])
  const at = await serverNow()
  const quotes = mergeOvernight(yahoo, overnight, at)
  return { ...overnightMessage(quotes, overnight, wanted.length), quotes, at: Date.parse(at), ...schedule }
}
