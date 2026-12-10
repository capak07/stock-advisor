import 'server-only'
import { TOP, isMissingForecast, type ForecastData, type ForecastNight, type ForecastRow, type ForecastStatus } from '../extended-forecast'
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
  result_day: string
  cutoff: string
  universe: number
  answered: number
  in_band: number
  scored: number
  partial: boolean
  settled_at: string | null
}

type RowDb = {
  day: string
  symbol: string
  name: string | null
  chance_rank: number | null
  move_rank: number | null
  chance: unknown
  t_close: unknown
  day_change: unknown
  dollar_volume: unknown
  dollar_multiple: unknown
  ah_move: unknown
  ah_bars: number
  ah_price: unknown
  ah_at: string | null
  r_price: unknown
  r_at: string | null
  end_change: unknown
  high_change: unknown
  overnight_high: unknown
  overnight_high_at: string | null
  spiked: boolean | null
  status: ForecastStatus
}

const NIGHT_COLUMNS = 'day, result_day, cutoff, universe, answered, in_band, scored, partial, settled_at'

/** Never `raw_chance`: the card shows the calibrated chance only. */
const ROW_COLUMNS =
  'day, symbol, name, chance_rank, move_rank, chance, t_close, day_change, dollar_volume, dollar_multiple, ah_move, ah_bars, ah_price, ah_at, r_price, r_at, end_change, high_change, overnight_high, overnight_high_at, spiked, status'

/** The rows the card and its record read: a night's 10 highest chances and its movers (ranks 11-30 alone are left out). */
const SHOWN_OR_MOVER = `chance_rank.lte.${TOP},move_rank.not.is.null`

const toNight = (d: NightDb): ForecastNight => ({
  day: d.day,
  resultDay: d.result_day,
  cutoff: d.cutoff,
  universe: int(d.universe),
  answered: int(d.answered),
  inBand: int(d.in_band),
  scored: int(d.scored),
  partial: d.partial,
  settledAt: d.settled_at ?? null,
})

const toRow = (r: RowDb): ForecastRow => ({
  day: r.day,
  symbol: r.symbol,
  name: r.name,
  chanceRank: r.chance_rank ?? null,
  moveRank: r.move_rank ?? null,
  chance: num(r.chance) ?? 0,
  tClose: num(r.t_close) ?? 0,
  dayChange: num(r.day_change),
  dollarVolume: num(r.dollar_volume) ?? 0,
  dollarMultiple: num(r.dollar_multiple),
  ahMove: num(r.ah_move),
  ahBars: int(r.ah_bars),
  ahPrice: num(r.ah_price),
  ahAt: r.ah_at ?? null,
  rPrice: num(r.r_price),
  rAt: r.r_at ?? null,
  endChange: num(r.end_change),
  highChange: num(r.high_change),
  overnightHigh: num(r.overnight_high),
  overnightHighAt: r.overnight_high_at ?? null,
  spiked: r.spiked ?? null,
  status: r.status,
})

/**
 * The Pre-market forecast card: the newest 7 nights with their rows, and every night's top 10 and movers with every
 * night for the record (it counts a night once none of those rows is open: lib/extended-forecast inRecord). Null when
 * the tables are missing (migration 0027 not applied yet): the page then shows the lists as before. Any other error
 * throws, and the page says so.
 */
export async function loadForecast(supabase: Supabase): Promise<ForecastData | null> {
  const newest = await supabase.from('extended_forecast_days').select(NIGHT_COLUMNS).order('day', { ascending: false }).limit(NIGHTS)
  if (newest.error) {
    if (isMissingForecast(newest.error)) return null
    throw new Error(newest.error.message)
  }
  const nights = (newest.data as NightDb[]).map(toNight)
  if (nights.length === 0) return { nights: [], history: [], allNights: [] }
  const [historyRows, everyNight] = await Promise.all([
    fetchAll((from, to) =>
      supabase
        .from('extended_forecast')
        .select(ROW_COLUMNS)
        .or(SHOWN_OR_MOVER)
        .order('day', { ascending: false })
        .order('symbol')
        .range(from, to),
    ),
    fetchAll((from, to) =>
      supabase.from('extended_forecast_days').select(NIGHT_COLUMNS).order('day', { ascending: false }).range(from, to),
    ),
  ])
  const history = (historyRows as RowDb[]).map(toRow)
  const byNight = new Map<string, ForecastRow[]>(nights.map((n) => [n.day, []]))
  for (const r of history) byNight.get(r.day)?.push(r)
  return {
    nights: nights.map((night) => ({ night, rows: byNight.get(night.day) ?? [] })),
    history,
    allNights: (everyNight as NightDb[]).map(toNight),
  }
}
