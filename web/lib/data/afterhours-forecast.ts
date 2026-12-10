import 'server-only'
import { isMissingAfterhours, type AhData, type AhNight, type AhRow } from '../afterhours-forecast'
import { TOP, type ForecastStatus } from '../extended-forecast'
import type { Supabase } from '../supabase/server'
import { fetchAll } from './fetch'

/** The nights the card shows: the newest and the 6 before it. */
const NIGHTS = 7

const num = (value: unknown): number | null => {
  if (value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

const int = (value: unknown): number => num(value) ?? 0

type NightDb = {
  day: string
  cutoff: string
  built_at: string
  universe: number
  answered: number
  in_band: number
  scored: number
  partial: boolean
  settled_at: string | null
  model_version: string
}

type RowDb = {
  day: string
  symbol: string
  name: string | null
  chance_rank: number | null
  move_rank: number | null
  chance: unknown
  likely_high: unknown
  p0: unknown
  p0_at: string
  t_close: unknown
  day_change: unknown
  ah_move: unknown
  dollar_volume: unknown
  dollar_multiple: unknown
  end_change: unknown
  high_change: unknown
  spiked: boolean | null
  status: ForecastStatus
}

const NIGHT_COLUMNS = 'day, cutoff, built_at, universe, answered, in_band, scored, partial, settled_at, model_version'

/** Never `raw_chance`: the card shows the calibrated chance only. `likely_high` (migration 0029) is null without an
 * estimate. */
const ROW_COLUMNS =
  'day, symbol, name, chance_rank, move_rank, chance, likely_high, p0, p0_at, t_close, day_change, ah_move, dollar_volume, dollar_multiple, end_change, high_change, spiked, status'

/** The rows the card and its record read: a night's 10 highest chances and its movers (ranks 11-30 alone are left out). */
const SHOWN_OR_MOVER = `chance_rank.lte.${TOP},move_rank.not.is.null`

const toNight = (d: NightDb): AhNight => ({
  day: d.day,
  cutoff: d.cutoff,
  builtAt: d.built_at,
  universe: int(d.universe),
  answered: int(d.answered),
  inBand: int(d.in_band),
  scored: int(d.scored),
  partial: d.partial,
  settledAt: d.settled_at ?? null,
  modelVersion: d.model_version,
})

const toRow = (r: RowDb): AhRow => ({
  day: r.day,
  symbol: r.symbol,
  name: r.name,
  chanceRank: r.chance_rank ?? null,
  moveRank: r.move_rank ?? null,
  chance: num(r.chance) ?? 0,
  likelyHigh: num(r.likely_high),
  p0: num(r.p0) ?? 0,
  p0At: r.p0_at,
  tClose: num(r.t_close) ?? 0,
  dayChange: num(r.day_change),
  ahMove: num(r.ah_move),
  dollarVolume: num(r.dollar_volume) ?? 0,
  dollarMultiple: num(r.dollar_multiple),
  endChange: num(r.end_change),
  highChange: num(r.high_change),
  spiked: r.spiked ?? null,
  status: r.status,
})

/**
 * The After-hours forecast card, as the Pre-market forecast's (lib/data/extended-forecast.ts loadForecast): the newest
 * 7 nights with their rows, and every night's top 10 and movers with every night for the record and the 20-night
 * check. A missed night (`missed`: not built by 4:45 PM, a marker with no stocks) is never read. Null when the tables
 * are missing (migration 0028 not applied yet): the page then shows the rest as before. Any other error throws.
 */
export async function loadAfterhours(supabase: Supabase): Promise<AhData | null> {
  const newest = await supabase
    .from('afterhours_forecast_days')
    .select(NIGHT_COLUMNS)
    .eq('missed', false)
    .order('day', { ascending: false })
    .limit(NIGHTS)
  if (newest.error) {
    if (isMissingAfterhours(newest.error)) return null
    throw new Error(newest.error.message)
  }
  const nights = (newest.data as NightDb[]).map(toNight)
  if (nights.length === 0) return { nights: [], history: [], allNights: [] }
  const [historyRows, everyNight] = await Promise.all([
    fetchAll((from, to) =>
      supabase
        .from('afterhours_forecast')
        .select(ROW_COLUMNS)
        .or(SHOWN_OR_MOVER)
        .order('day', { ascending: false })
        .order('symbol')
        .range(from, to),
    ),
    fetchAll((from, to) =>
      supabase
        .from('afterhours_forecast_days')
        .select(NIGHT_COLUMNS)
        .eq('missed', false)
        .order('day', { ascending: false })
        .range(from, to),
    ),
  ])
  const history = (historyRows as RowDb[]).map(toRow)
  const byNight = new Map<string, AhRow[]>(nights.map((n) => [n.day, []]))
  for (const r of history) byNight.get(r.day)?.push(r)
  return {
    nights: nights.map((night) => ({ night, rows: byNight.get(night.day) ?? [] })),
    history,
    allNights: (everyNight as NightDb[]).map(toNight),
  }
}
