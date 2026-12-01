import 'server-only'
import type { Supabase } from '../supabase/server'
import {
  weekStart,
  type Weekly5Check,
  type Weekly5Model,
  type Weekly5Pick,
  type Weekly5Status,
  type Weekly5Test,
} from '../weekly5'
import { must } from './fetch'

/** The lists the page shows: this week's and last week's. */
const LIST_WEEKS = 2
/** Five picks a week at most, so this many rows always cover the newest LIST_WEEKS weeks. */
const LIST_ROWS = LIST_WEEKS * 5
/** Settled picks the record reads, newest first: about four years of five a week. */
const SETTLED_ROWS = 1000

export interface Weekly5Data {
  /** The newest two weeks' lists, newest first, each by rank. */
  lists: { weekOf: string; picks: Weekly5Pick[] }[]
  /** Up to 1000 settled (target, stop or closed) picks, newest first. */
  settled: Weekly5Pick[]
  /** The newest walk-forward test; null before the first training run. */
  model: Weekly5Model | null
  /** This week's earliest pre-open run whose weekly stage failed or listed nothing, or that crashed; null when there is none. */
  check: Weekly5Check
}

const num = (value: unknown): number | null => {
  if (value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

type PickDb = {
  id: number
  week_of: string
  rank: number
  symbol: string
  name: string | null
  p_up: unknown
  p_drop: unknown
  prev_close: unknown
  spread_pct: unknown
  entry: unknown
  target: unknown
  stop: unknown
  last_day: string | null
  last_close: unknown
  exit_day: string | null
  exit_price: unknown
  status: Weekly5Status
  skip_reason: string | null
  result_pct: unknown
}

type TestDb = {
  picks?: unknown
  reached?: unknown
  stopped?: unknown
  avg_gross_pct?: unknown
  avg_net_pct?: unknown
  miss_net_pct?: unknown
  worst_net_pct?: unknown
}

type ModelDb = {
  trained_at: string
  data_to: string
  backtest: { from?: string; to?: string; all?: TestDb; older?: TestDb; newer?: TestDb } | null
}

const PICK_COLUMNS =
  'id, week_of, rank, symbol, name, p_up, p_drop, prev_close, spread_pct, entry, target, stop, last_day, last_close, exit_day, exit_price, status, skip_reason, result_pct'

const toPick = (r: PickDb): Weekly5Pick => ({
  id: r.id,
  weekOf: r.week_of,
  rank: r.rank,
  symbol: r.symbol,
  name: r.name,
  pUp: Number(r.p_up),
  pDrop: Number(r.p_drop),
  prevClose: Number(r.prev_close),
  spreadPct: Number(r.spread_pct),
  entry: num(r.entry),
  target: num(r.target),
  stop: num(r.stop),
  lastDay: r.last_day ?? null,
  lastClose: num(r.last_close),
  exitDay: r.exit_day ?? null,
  exitPrice: num(r.exit_price),
  status: r.status,
  skipReason: r.skip_reason ?? null,
  resultPct: num(r.result_pct),
})

const toTest = (t: TestDb | undefined): Weekly5Test => ({
  picks: num(t?.picks),
  reached: num(t?.reached),
  stopped: num(t?.stopped),
  avgGrossPct: num(t?.avg_gross_pct),
  avgNetPct: num(t?.avg_net_pct),
  missNetPct: num(t?.miss_net_pct),
  worstNetPct: num(t?.worst_net_pct),
})

const toModel = (m: ModelDb): Weekly5Model => ({
  trainedAt: m.trained_at,
  dataTo: m.data_to,
  from: m.backtest?.from ?? '',
  to: m.backtest?.to ?? '',
  all: toTest(m.backtest?.all),
  older: toTest(m.backtest?.older),
  newer: toTest(m.backtest?.newer),
})

/**
 * This week's top 5: the newest two weeks' lists, the settled record, the newest walk-forward test and this
 * week's earliest pre-open run that crashed (`summary.error`) or whose weekly stage failed or was skipped (read
 * as the +5% Chance loader reads its check). `today` is the New York day. The model columns (`up_model`,
 * `drop_model`) are large text and are never selected.
 */
export async function loadWeekly5(supabase: Supabase, today: string): Promise<Weekly5Data> {
  const [listRows, settledRows, modelRows, checkRows] = await Promise.all([
    supabase
      .from('weekly5_picks')
      .select(PICK_COLUMNS)
      .order('week_of', { ascending: false })
      .order('rank')
      .limit(LIST_ROWS),
    supabase
      .from('weekly5_picks')
      .select(PICK_COLUMNS)
      .in('status', ['target', 'stop', 'closed'])
      .order('week_of', { ascending: false })
      .order('rank')
      .limit(SETTLED_ROWS),
    supabase
      .from('weekly5_models')
      .select('trained_at, data_to, backtest')
      .order('trained_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(1),
    supabase
      .from('runs')
      .select(
        'et_date, weekly5_error:summary->>weekly5_error, run_error:summary->>error, weekly5_skipped:summary->weekly5->>skipped',
      )
      .eq('kind', 'pre_open')
      .gte('et_date', weekStart(today))
      .or('summary->weekly5->>skipped.not.is.null,summary->>weekly5_error.not.is.null,summary->>error.not.is.null')
      .order('et_date')
      .order('id')
      .limit(1),
  ])
  const lists: Weekly5Data['lists'] = []
  for (const row of must(listRows) as PickDb[]) {
    const last = lists[lists.length - 1]
    if (last && last.weekOf === row.week_of) last.picks.push(toPick(row))
    else if (lists.length < LIST_WEEKS) lists.push({ weekOf: row.week_of, picks: [toPick(row)] })
  }
  const model = (must(modelRows) as ModelDb[])[0]
  const check = (
    must(checkRows) as {
      et_date: string
      weekly5_error: string | null
      run_error: string | null
      weekly5_skipped: string | null
    }[]
  )[0]
  return {
    lists,
    settled: (must(settledRows) as PickDb[]).map(toPick),
    model: model ? toModel(model) : null,
    check: check
      ? {
          day: check.et_date,
          error: check.weekly5_error ?? check.run_error ?? null,
          skipped: check.weekly5_skipped ?? null,
        }
      : null,
  }
}
