'use client'

import { useEffect, useEffectEvent, useState, useTransition } from 'react'
import { AUTO_EVERY, askedSymbols, type NowQuote, type NowResult } from '@/lib/spikes-now'

/** The server action that prices a list's stocks (Spike watch's `refreshSpikeNow`, +5% Chance's `refreshChanceNow`). */
export type RefreshNow = (symbols: string[], day: string) => Promise<NowResult>

export interface LiveNow {
  /** A `refresh` was given and the list shows stocks: the page shows the live column and its Refresh button. */
  live: boolean
  /** The last answer; null until the first. */
  result: NowResult | null
  /** An answer is on its way (the Refresh button waits). */
  pending: boolean
  /** Asks now (the Refresh button). */
  ask: () => void
  /** The live quotes by symbol (none before the first answer). */
  quotes: Record<string, NowQuote>
  /** The symbols asked, once the first answer is in (the first `NOW_MAX` shown): a shown stock outside it has no cell. */
  asked: Set<string>
}

/**
 * A list's live prices (lib/spikes-now.ts), for the `symbols` it shows on its `day`: asked when the page opens, again
 * when the last answer says (`next`: every minute in the list day's session, at the 9:30 AM open before it) while the
 * tab is in view, at once when the tab comes back into view while the updates go on, and on `ask` (Refresh); never
 * while an answer is pending. A failed request keeps the prices already shown and tries again in a minute, unless the
 * last answer said the updates were over. Nothing is stored. Without `refresh`, or with nothing shown, it never asks.
 */
export function useLiveNow(refresh: RefreshNow | undefined, symbols: string[], day: string): LiveNow {
  const [result, setResult] = useState<NowResult | null>(null)
  const [pending, start] = useTransition()
  const live = refresh !== undefined && symbols.length > 0
  const ask = () =>
    start(async () => {
      if (!refresh) return
      let answer: NowResult
      try {
        answer = await refresh(symbols, day)
      } catch {
        // the action itself failed (the network, the server, a deploy): say so, keep the prices already shown and try
        // again in a minute, unless the last answer said the updates were over
        answer = {
          ok: false,
          message: 'Live prices could not load.',
          quotes: result?.quotes ?? {},
          at: Date.now(),
          updates: result?.updates ?? null,
          next: result !== null && result.next === null ? null : AUTO_EVERY,
        }
      }
      start(() => setResult(answer))
    })
  const askNow = useEffectEvent(() => {
    if (!pending) ask()
  })
  useEffect(() => {
    if (live) askNow()
  }, [live])
  const next = live ? (result?.next ?? null) : null
  const answeredAt = result?.at
  useEffect(() => {
    if (next === null || pending) return
    const visible = () => document.visibilityState === 'visible'
    const id = window.setTimeout(() => {
      if (visible()) askNow()
    }, next)
    const onShow = () => {
      if (visible()) askNow()
    }
    document.addEventListener('visibilitychange', onShow)
    return () => {
      window.clearTimeout(id)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [next, pending, answeredAt])
  return {
    live,
    result,
    pending,
    ask,
    quotes: result?.quotes ?? {},
    asked: new Set(result !== null ? askedSymbols(symbols) : []),
  }
}
