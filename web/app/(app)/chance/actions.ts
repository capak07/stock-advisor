'use server'

import type { NowResult } from '@/lib/spikes-now'
import { refreshSpikeNow } from '../spikes/actions'

/**
 * +5% Chance's live prices for today's list (its Price now column: the price and its change from today's open): the
 * same owner-only Yahoo lookup and schedule as Spike watch's Now column (lib/spikes-now.ts), for the stocks the list
 * shows. Nothing is stored.
 */
export async function refreshChanceNow(symbols: string[], day: string): Promise<NowResult> {
  return refreshSpikeNow(symbols, day)
}
