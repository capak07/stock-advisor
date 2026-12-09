'use server'

import type { NowResult } from '@/lib/spikes-now'
import { refreshSpikeNow } from '../spikes/actions'

/**
 * This week's top 5's live prices (the Since Monday's open column, components/picks/WeeklyList): Spike watch's lookup
 * (`refreshSpikeNow`: owner only, at most 60 symbols, nothing stored), for the bought picks on `day`, the New York day.
 */
export async function refreshWeeklyNow(symbols: string[], day: string): Promise<NowResult> {
  return refreshSpikeNow(symbols, day)
}
