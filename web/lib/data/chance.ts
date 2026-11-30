import 'server-only'
import type { ChanceModel, ChancePick, ChanceStatus, ChanceTest } from '../chance'
import type { Supabase } from '../supabase/server'
import { fetchAll, must } from './fetch'

/** The newest lists the page shows. */
const LIST_DAYS = 6
/** Ten picks a day at most, so this many rows always cover the newest LIST_DAYS days. */
const LIST_ROWS = LIST_DAYS * 10
/** Settled picks the record reads, newest first. */
const SETTLED_ROWS = 5000

export interface ChanceData {
  /** The newest days' lists, newest first, each by rank. */
  lists: { day: string; picks: ChancePick[] }[]
  /** Up to 5000 settled (hit or miss) picks, newest first. */
  settled: ChancePick[]
  /** The newest weekly test; null before the first training run. */
  model: ChanceModel | null
}

const num = (value: unknown): number | null => {
  if (value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

type PickDb = {
  id: number
  day: string
  rank: number
  symbol: string
  name: string | null
  chance: unknown
  high_mid_pct: unknown
  prev_close: unknown
  prev_change: unknown
  spread_pct: unknown
  open: unknown
  high: unknown
  close: unknown
  status: ChanceStatus
  result_pct: unknown
}

type TestDb = {
  picks?: unknown
  reached?: unknown
  avg_gross_pct?: unknown
  avg_net_pct?: unknown
  miss_avg_pct?: unknown
  avg_mid_pct?: unknown
  reached_mid?: unknown
}

type ModelDb = {
  trained_at: string
  data_to: string
  backtest: { from?: string; top?: Record<string, TestDb | undefined> } | null
}

const PICK_COLUMNS =
  'id, day, rank, symbol, name, chance, high_mid_pct, prev_close, prev_change, spread_pct, open, high, close, status, result_pct'

const toPick = (r: PickDb): ChancePick => ({
  id: r.id,
  day: r.day,
  rank: r.rank,
  symbol: r.symbol,
  name: r.name,
  chance: Number(r.chance),
  highMidPct: Number(r.high_mid_pct),
  prevClose: Number(r.prev_close),
  prevChange: num(r.prev_change),
  spreadPct: Number(r.spread_pct),
  open: num(r.open),
  high: num(r.high),
  close: num(r.close),
  status: r.status,
  resultPct: num(r.result_pct),
})

const toTest = (t: TestDb | undefined): ChanceTest => ({
  picks: num(t?.picks),
  reached: num(t?.reached),
  avgGrossPct: num(t?.avg_gross_pct),
  avgNetPct: num(t?.avg_net_pct),
  missAvgPct: num(t?.miss_avg_pct),
  avgMidPct: num(t?.avg_mid_pct),
  reachedMid: num(t?.reached_mid),
})

const toModel = (m: ModelDb): ChanceModel => ({
  trainedAt: m.trained_at,
  dataTo: m.data_to,
  from: m.backtest?.from ?? '',
  top: {
    '1': toTest(m.backtest?.top?.['1']),
    '3': toTest(m.backtest?.top?.['3']),
    '5': toTest(m.backtest?.top?.['5']),
    '10': toTest(m.backtest?.top?.['10']),
  },
})

/**
 * The +5% Chance page: the newest days' lists, the settled record and the newest weekly test. The
 * model columns (`model`, `high_model`) are large text and are never selected.
 */
export async function loadChance(supabase: Supabase): Promise<ChanceData> {
  const [listRows, settledRows, modelRows] = await Promise.all([
    supabase
      .from('plus5_picks')
      .select(PICK_COLUMNS)
      .order('day', { ascending: false })
      .order('rank')
      .limit(LIST_ROWS),
    fetchAll((from, to) =>
      supabase
        .from('plus5_picks')
        .select(PICK_COLUMNS)
        .in('status', ['hit', 'miss'])
        .order('day', { ascending: false })
        .order('rank')
        .range(from, to),
    ),
    supabase
      .from('plus5_models')
      .select('trained_at, data_to, backtest')
      .order('trained_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(1),
  ])
  const lists: ChanceData['lists'] = []
  for (const row of must(listRows) as PickDb[]) {
    const last = lists[lists.length - 1]
    if (last && last.day === row.day) last.picks.push(toPick(row))
    else if (lists.length < LIST_DAYS) lists.push({ day: row.day, picks: [toPick(row)] })
  }
  const model = (must(modelRows) as ModelDb[])[0]
  return {
    lists,
    settled: (settledRows as PickDb[]).slice(0, SETTLED_ROWS).map(toPick),
    model: model ? toModel(model) : null,
  }
}
