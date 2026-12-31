import 'server-only'
import type { ChanceCheck, ChanceModel, ChancePick, ChanceStatus, ChanceTest } from '../chance'
import type { PremarketStatus } from '../premarket'
import type { Supabase } from '../supabase/server'
import { fetchAll, must } from './fetch'

/**
 * The newest lists the page shows: the newest and the 20 mornings before it, about a month (owner 2026-12-31: "last 10
 * mornings", then the week of Dec 7 as well).
 */
const LIST_DAYS = 21
/** Thirty picks a day at most (ten before the pre-market reading), so this many rows always cover the newest LIST_DAYS days. */
const LIST_ROWS = LIST_DAYS * 30
/** Settled picks the record reads, newest first: about 500 mornings of 30 picks. */
const SETTLED_ROWS = 15000

export interface ChanceData {
  /** The newest days' lists, newest first, each by the morning run's rank: all the day's picks (up to 30; the page shows 10). */
  lists: { day: string; picks: ChancePick[] }[]
  /** Up to 15000 settled (hit or miss) picks, newest first. */
  settled: ChancePick[]
  /** The newest weekly test; null before the first training run. */
  model: ChanceModel | null
  /** The latest pre-open run's +5% stage: its New York day, its error and its skip reason. Null before the first. */
  lastCheck: ChanceCheck
  /**
   * When the first 9:25 order model kept was trained; null before one is. Mornings after it are due an order
   * (lib/chance orderStateOf).
   */
  orderTrainedAt: string | null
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
  model_rank: number | null
  premarket_status: PremarketStatus | null
  premarket_price: unknown
  premarket_move: unknown
  premarket_at: string | null
  short_ratio: unknown
  short_dev: unknown
  pm_dollars: unknown
  vol_ratio: unknown
  pm_range: unknown
  sec_news: boolean | null
  order_rank: number | null
  order_price: unknown
  order_move: unknown
  order_at: string | null
  order_replayed: boolean
  order_score: unknown
  order_high_mid_pct: unknown
  order_high_tenth_pct: unknown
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
  'id, day, rank, symbol, name, chance, high_mid_pct, prev_close, prev_change, spread_pct, open, high, close, status, result_pct, model_rank, premarket_status, premarket_price, premarket_move, premarket_at, short_ratio, short_dev, pm_dollars, vol_ratio, pm_range, sec_news, order_rank, order_price, order_move, order_at, order_replayed, order_score, order_high_mid_pct, order_high_tenth_pct'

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
  modelRank: r.model_rank ?? null,
  premarketStatus: r.premarket_status ?? null,
  premarketPrice: num(r.premarket_price),
  premarketMove: num(r.premarket_move),
  premarketAt: r.premarket_at ?? null,
  shortRatio: num(r.short_ratio),
  shortDev: num(r.short_dev),
  pmDollars: num(r.pm_dollars),
  volRatio: num(r.vol_ratio),
  pmRange: num(r.pm_range),
  secNews: r.sec_news ?? null,
  orderRank: r.order_rank ?? null,
  orderPrice: num(r.order_price),
  orderMove: num(r.order_move),
  orderAt: r.order_at ?? null,
  orderReplayed: r.order_replayed ?? false,
  orderScore: num(r.order_score),
  orderHighMidPct: num(r.order_high_mid_pct),
  orderHighTenthPct: num(r.order_high_tenth_pct),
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
 * The +5% Chance page: the newest days' lists, the settled record, the newest weekly test, the latest pre-open run's
 * +5% stage (read as the Runners loader reads its check) and when the first 9:25 order model kept was trained. The
 * model columns (`model`, `high_model`) and the picks' `order_inputs` are large and are never selected.
 */
export async function loadChance(supabase: Supabase): Promise<ChanceData> {
  const [listRows, settledRows, modelRows, checkRows, orderModelRows] = await Promise.all([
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
    supabase
      .from('runs')
      .select('et_date, plus5_error:summary->>plus5_error, plus5_skipped:summary->plus5->>skipped')
      .eq('kind', 'pre_open')
      .or('summary->plus5.not.is.null,summary->plus5_error.not.is.null')
      .order('id', { ascending: false })
      .limit(1),
    supabase.from('plus5_order_models').select('trained_at').order('trained_at').limit(1),
  ])
  const lists: ChanceData['lists'] = []
  for (const row of must(listRows) as PickDb[]) {
    const last = lists[lists.length - 1]
    if (last && last.day === row.day) last.picks.push(toPick(row))
    else if (lists.length < LIST_DAYS) lists.push({ day: row.day, picks: [toPick(row)] })
  }
  const model = (must(modelRows) as ModelDb[])[0]
  const check = (must(checkRows) as { et_date: string; plus5_error: string | null; plus5_skipped: string | null }[])[0]
  return {
    lists,
    settled: (settledRows as PickDb[]).slice(0, SETTLED_ROWS).map(toPick),
    model: model ? toModel(model) : null,
    orderTrainedAt: (must(orderModelRows) as { trained_at: string }[])[0]?.trained_at ?? null,
    lastCheck: check ? { day: check.et_date, error: check.plus5_error ?? null, skipped: check.plus5_skipped ?? null } : null,
  }
}
