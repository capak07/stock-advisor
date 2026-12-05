import 'server-only'
import type { PremarketStatus } from '../premarket'
import type { FloatSource, SpikeCheck, SpikeDay, SpikeDoubler, SpikeRow, SpikeStatus } from '../spikes'
import type { Supabase } from '../supabase/server'
import { fetchAll, must } from './fetch'

/** The newest lists the page shows: today's and the 5 before it. */
const LIST_DAYS = 6

export interface SpikesData {
  /** The newest days' lists, newest first, each with its day and all its rows (unordered: the page orders them). */
  lists: { day: SpikeDay; rows: SpikeRow[] }[]
  /** Every row, of any status, newest first (by day, then symbol): the record ranks each morning's top 10 from it. */
  history: SpikeRow[]
  /** Every settled day (its whole-market count in), newest first. */
  days: SpikeDay[]
  /** The latest pre-open run's spike stage: its New York day, its error and its skip reason. Null before the first. */
  lastCheck: SpikeCheck
}

const num = (value: unknown): number | null => {
  if (value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

const int = (value: unknown): number => num(value) ?? 0

type RowDb = {
  id: number
  day: string
  j_day: string
  symbol: string
  name: string | null
  on_a: boolean
  on_f: boolean
  j_close: unknown
  j_change: unknown
  run5_change: unknown
  volume_x: unknown
  dollar_volume: unknown
  up20: boolean
  prior100: boolean
  run5: boolean
  volx10: boolean
  split_day: string | null
  split_ratio: unknown
  sessions_since_split: number | null
  float_shares: unknown
  float_source: FloatSource
  float_value: unknown
  short_pct: unknown
  premarket_status: PremarketStatus | null
  premarket_price: unknown
  premarket_move: unknown
  premarket_at: string | null
  d_open: unknown
  d_high: unknown
  d_low: unknown
  d_close: unknown
  d_dollar: unknown
  high_change: unknown
  close_change: unknown
  doubled: boolean | null
  up50: boolean | null
  status: SpikeStatus
}

type DayDb = {
  day: string
  j_day: string
  priced: number
  heat: number
  on_a: number
  on_f: number
  listed: number
  dropped_split: number
  float_yahoo: number
  float_saved: number
  float_none: number
  float_unknown: number
  float_partial: boolean
  settled_at: string | null
  priced_d: number | null
  up50_count: number | null
  doubled: unknown
}

const ROW_COLUMNS =
  'id, day, j_day, symbol, name, on_a, on_f, j_close, j_change, run5_change, volume_x, dollar_volume, up20, prior100, run5, volx10, split_day, split_ratio, sessions_since_split, float_shares, float_source, float_value, short_pct, premarket_status, premarket_price, premarket_move, premarket_at, d_open, d_high, d_low, d_close, d_dollar, high_change, close_change, doubled, up50, status'

const DAY_COLUMNS =
  'day, j_day, priced, heat, on_a, on_f, listed, dropped_split, float_yahoo, float_saved, float_none, float_unknown, float_partial, settled_at, priced_d, up50_count, doubled'

const toRow = (r: RowDb): SpikeRow => ({
  id: r.id,
  day: r.day,
  jDay: r.j_day,
  symbol: r.symbol,
  name: r.name,
  onA: r.on_a,
  onF: r.on_f,
  jClose: num(r.j_close),
  jChange: num(r.j_change),
  run5Change: num(r.run5_change),
  volumeX: num(r.volume_x),
  dollarVolume: num(r.dollar_volume),
  up20: r.up20,
  prior100: r.prior100,
  run5: r.run5,
  volx10: r.volx10,
  splitDay: r.split_day ?? null,
  splitRatio: num(r.split_ratio),
  sessionsSinceSplit: num(r.sessions_since_split),
  floatShares: num(r.float_shares),
  floatSource: r.float_source,
  floatValue: num(r.float_value),
  shortPct: num(r.short_pct),
  premarketStatus: r.premarket_status ?? null,
  premarketPrice: num(r.premarket_price),
  premarketMove: num(r.premarket_move),
  premarketAt: r.premarket_at ?? null,
  dOpen: num(r.d_open),
  dHigh: num(r.d_high),
  dLow: num(r.d_low),
  dClose: num(r.d_close),
  dDollar: num(r.d_dollar),
  highChange: num(r.high_change),
  closeChange: num(r.close_change),
  doubled: r.doubled ?? null,
  up50: r.up50 ?? null,
  status: r.status,
})

const ON: ReadonlySet<string> = new Set(['A+F', 'A', 'F', 'heat', 'split', 'none'])

/** The stored doublers; an entry without a symbol, finite numbers or a known mark is dropped. */
function toDoublers(value: unknown): SpikeDoubler[] | null {
  if (!Array.isArray(value)) return null
  const out: SpikeDoubler[] = []
  for (const d of value as Record<string, unknown>[]) {
    const high = num(d?.high)
    const close = num(d?.close)
    if (typeof d?.symbol !== 'string' || high === null || close === null || typeof d.on !== 'string' || !ON.has(d.on)) continue
    out.push({ symbol: d.symbol, high, close, on: d.on as SpikeDoubler['on'] })
  }
  return out
}

const toDay = (d: DayDb): SpikeDay => ({
  day: d.day,
  jDay: d.j_day,
  priced: int(d.priced),
  heat: int(d.heat),
  onA: int(d.on_a),
  onF: int(d.on_f),
  listed: int(d.listed),
  droppedSplit: int(d.dropped_split),
  floatYahoo: int(d.float_yahoo),
  floatSaved: int(d.float_saved),
  floatNone: int(d.float_none),
  floatUnknown: int(d.float_unknown),
  floatPartial: d.float_partial,
  settledAt: d.settled_at ?? null,
  pricedD: num(d.priced_d),
  up50Count: num(d.up50_count),
  doubled: toDoublers(d.doubled),
})

/**
 * The Spike watch page: the newest 6 mornings with their rows (a morning that listed nothing has none), every row
 * (of any status, so each morning's top 10 is ranked as the page showed it) and every settled day for the record, and
 * the latest pre-open run's spike stage (read as the +5% Chance loader reads its check).
 */
export async function loadSpikes(supabase: Supabase): Promise<SpikesData> {
  const [newestDays, historyRows, settledDays, checkRows] = await Promise.all([
    supabase.from('spike_days').select(DAY_COLUMNS).order('day', { ascending: false }).limit(LIST_DAYS),
    fetchAll((from, to) =>
      supabase
        .from('spike_watch')
        .select(ROW_COLUMNS)
        .order('day', { ascending: false })
        .order('symbol')
        .range(from, to),
    ),
    fetchAll((from, to) =>
      supabase
        .from('spike_days')
        .select(DAY_COLUMNS)
        .not('settled_at', 'is', null)
        .order('day', { ascending: false })
        .range(from, to),
    ),
    supabase
      .from('runs')
      .select('et_date, spikes_error:summary->>spikes_error, spikes_skipped:summary->spikes->>skipped')
      .eq('kind', 'pre_open')
      .or('summary->spikes.not.is.null,summary->spikes_error.not.is.null')
      .order('id', { ascending: false })
      .limit(1),
  ])
  const newest = (must(newestDays) as DayDb[]).map(toDay)
  const listRows = newest.length
    ? (await fetchAll((from, to) =>
        supabase
          .from('spike_watch')
          .select(ROW_COLUMNS)
          .in(
            'day',
            newest.map((d) => d.day),
          )
          .order('day', { ascending: false })
          .order('symbol')
          .range(from, to),
      )) as RowDb[]
    : []
  const rowsByDay = new Map<string, SpikeRow[]>(newest.map((d) => [d.day, []]))
  for (const r of listRows) rowsByDay.get(r.day)?.push(toRow(r))
  const check = (must(checkRows) as { et_date: string; spikes_error: string | null; spikes_skipped: string | null }[])[0]
  return {
    lists: newest.map((day) => ({ day, rows: rowsByDay.get(day.day) ?? [] })),
    history: (historyRows as RowDb[]).map(toRow),
    days: (settledDays as DayDb[]).map(toDay),
    lastCheck: check ? { day: check.et_date, error: check.spikes_error ?? null, skipped: check.spikes_skipped ?? null } : null,
  }
}
