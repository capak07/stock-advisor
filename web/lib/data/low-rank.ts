import 'server-only'
import { type AvoidCheck, isMissingAvoidChecks, isMissingScreenRanks, type RankFlag } from '../low-rank'
import { isValidSymbol, marketOf } from '../symbols'
import type { Supabase } from '../supabase/server'
import { lastPublishedRun } from './runs'

/**
 * The US stocks among `symbols` flagged in the latest published run (Low model rank, and avoid within it),
 * each with its percentile and how many stocks that run ranked. Empty before the first flagged run or
 * before migrations 0015 and 0019.
 */
export async function loadRankFlags(supabase: Supabase, symbols: readonly string[]): Promise<Map<string, RankFlag>> {
  const us = [...new Set(symbols)].filter((s) => isValidSymbol(s, 'stock') && marketOf(s) === 'US')
  if (us.length === 0) return new Map()
  const run = await lastPublishedRun(supabase)
  if (!run) return new Map()
  const { data, error } = await supabase
    .from('screen_ranks')
    .select('symbol, pct, scored, avoid')
    .eq('run_id', run.id)
    .eq('low', true)
    .in('symbol', us)
  if (error) {
    if (isMissingScreenRanks(error)) return new Map()
    throw new Error(error.message)
  }
  return new Map(
    (data as ({ symbol: string } & RankFlag)[]).map((r) => [r.symbol, { pct: r.pct, scored: r.scored, avoid: r.avoid }]),
  )
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)

/**
 * The newest weekly check of the avoid rule for US stocks, on or off. Null before migration 0019 or the first
 * check, or when the check measured nothing (a failed check stores `{}`): a card then shows the rank alone.
 */
export async function loadAvoidCheck(supabase: Supabase): Promise<AvoidCheck | null> {
  const { data, error } = await supabase
    .from('avoid_checks')
    .select('stats')
    .eq('market', 'US')
    .order('checked_at', { ascending: false })
    .limit(1)
  if (error) {
    if (isMissingAvoidChecks(error)) return null
    throw new Error(error.message)
  }
  const stats = (data as { stats: Record<string, unknown> | null }[])[0]?.stats ?? {}
  const { rel_21: rel21, rel_63: rel63, beat_21: beat21, beat_all_21: beatAll21 } = stats
  if (!finite(rel21) || !finite(beat21) || !finite(beatAll21)) return null
  return { rel21, rel63: finite(rel63) ? rel63 : null, beat21, beatAll21 }
}
