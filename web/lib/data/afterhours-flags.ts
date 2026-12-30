import 'server-only'
import { isMissingDay, isMissingFlags, sortFlags, type FlagNight, type FlagResult, type FlagRow, type FlagStatus, type FlagsData } from '../afterhours-flags'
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
  night: string
  result_day: string
  close_at: string
  builds: number
  first_cutoff: string
  last_cutoff: string
  universe: number
  answered: number
  in_band: number
  flagged: number
  dropped_split: number
  partial: boolean
  alpaca: boolean
  settled_at: string | null
}

type RowDb = {
  night: string
  symbol: string
  name: string | null
  base: unknown
  met_at: string
  listed_at: string
  listed_price: unknown
  listed_move: unknown
  sip_listed_price: unknown
  dollars_by_flag: unknown
  status: FlagStatus
  high_change: unknown
  high_at: string | null
  end_change: unknown
  pullback: unknown
  ah_range: unknown
  price_8pm: unknown
  shares_out: unknown
  rsplit_60: boolean | null
  high_8pm: unknown
  end_925: unknown
  /** The day's columns (0048): absent while the migration is not applied. */
  day_open?: unknown
  day_high?: unknown
  day_high_at?: string | null
  day_close?: unknown
}

type ResultDb = Pick<
  RowDb,
  | 'night'
  | 'listed_price'
  | 'sip_listed_price'
  | 'dollars_by_flag'
  | 'high_change'
  | 'end_change'
  | 'pullback'
  | 'ah_range'
  | 'met_at'
  | 'base'
  | 'price_8pm'
  | 'shares_out'
  | 'rsplit_60'
  | 'high_8pm'
  | 'end_925'
  | 'day_open'
  | 'day_high'
  | 'day_high_at'
  | 'day_close'
>

const NIGHT_COLUMNS =
  'night, result_day, close_at, builds, first_cutoff, last_cutoff, universe, answered, in_band, flagged, dropped_split, partial, alpaca, settled_at'

/** The result day's session (0048), read with the columns below; left out while the migration is not applied. */
const DAY_COLUMNS = 'day_open, day_high, day_high_at, day_close'

/** What a row shows: never the met price, the high's price, or when the dollars, the 8:00 PM reading or the day were read; the
 * high's time since 2026-12-21. */
const ROW_COLUMNS =
  'night, symbol, name, base, met_at, listed_at, listed_price, listed_move, sip_listed_price, dollars_by_flag, status, high_change, high_at, end_change, pullback, ah_range, price_8pm, shares_out, rsplit_60, high_8pm, end_925'

/** What the record, the check and the pills' records read of a settled flag. */
const RESULT_COLUMNS =
  'night, listed_price, sip_listed_price, dollars_by_flag, high_change, end_change, pullback, ah_range, met_at, base, price_8pm, shares_out, rsplit_60, high_8pm, end_925'

const toNight = (d: NightDb): FlagNight => ({
  night: d.night,
  resultDay: d.result_day,
  closeAt: d.close_at,
  builds: int(d.builds),
  firstCutoff: d.first_cutoff,
  lastCutoff: d.last_cutoff,
  universe: int(d.universe),
  answered: int(d.answered),
  inBand: int(d.in_band),
  flagged: int(d.flagged),
  droppedSplit: int(d.dropped_split),
  partial: d.partial,
  alpaca: d.alpaca,
  settledAt: d.settled_at ?? null,
})

const toResult = (r: ResultDb): FlagResult => ({
  night: r.night,
  listedPrice: num(r.listed_price) ?? 0,
  sipListedPrice: num(r.sip_listed_price),
  dollarsByFlag: num(r.dollars_by_flag),
  highChange: num(r.high_change),
  endChange: num(r.end_change),
  pullback: num(r.pullback),
  ahRange: num(r.ah_range),
  metAt: r.met_at,
  base: num(r.base) ?? 0,
  price8pm: num(r.price_8pm),
  sharesOut: num(r.shares_out),
  rsplit60: r.rsplit_60 ?? null,
  high8pm: num(r.high_8pm),
  end925: num(r.end_925),
  dayOpen: num(r.day_open),
  dayHigh: num(r.day_high),
  dayHighAt: r.day_high_at ?? null,
  dayClose: num(r.day_close),
})

const toRow = (r: RowDb): FlagRow => ({
  night: r.night,
  symbol: r.symbol,
  name: r.name,
  base: num(r.base) ?? 0,
  metAt: r.met_at,
  listedAt: r.listed_at,
  listedPrice: num(r.listed_price) ?? 0,
  listedMove: num(r.listed_move) ?? 0,
  sipListedPrice: num(r.sip_listed_price),
  dollarsByFlag: num(r.dollars_by_flag),
  status: r.status,
  highChange: num(r.high_change),
  highAt: r.high_at ?? null,
  endChange: num(r.end_change),
  pullback: num(r.pullback),
  ahRange: num(r.ah_range),
  price8pm: num(r.price_8pm),
  sharesOut: num(r.shares_out),
  rsplit60: r.rsplit_60 ?? null,
  high8pm: num(r.high_8pm),
  end925: num(r.end_925),
  dayOpen: num(r.day_open),
  dayHigh: num(r.day_high),
  dayHighAt: r.day_high_at ?? null,
  dayClose: num(r.day_close),
})

type FlagsAnswer = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>

/** Every row of a flags query with `columns` and the day's; without the day's when the database lacks them (migration
 * 0048 not applied yet). Any other error throws. */
async function fetchWithDay(columns: string, page: (columns: string, from: number, to: number) => FlagsAnswer): Promise<unknown[]> {
  let dayMissing = false
  const read = (wanted: string) =>
    fetchAll<unknown>(async (from, to) => {
      const answer = await page(wanted, from, to)
      if (isMissingDay(answer.error)) dayMissing = true
      return answer
    })
  return read(`${columns}, ${DAY_COLUMNS}`).catch((error: unknown) => {
    if (!dayMissing) throw error
    return read(columns)
  })
}

/**
 * The After-hours flags card: the newest 7 nights with their flags (in lib/afterhours-flags sortFlags order: the move at
 * the flag, biggest first; the query's order only pages them), every settled flag for the record and every night for
 * the 20-night check, each read in full a page at a time. Null when the tables are missing (migration 0035 not applied
 * yet): the page then shows the rest as before. Before migration 0048 the flags load without the day's result. Any other
 * error throws.
 */
export async function loadFlags(supabase: Supabase): Promise<FlagsData | null> {
  const newest = await supabase.from('afterhours_flag_nights').select(NIGHT_COLUMNS).order('night', { ascending: false }).limit(NIGHTS)
  if (newest.error) {
    if (isMissingFlags(newest.error)) return null
    throw new Error(newest.error.message)
  }
  const nights = (newest.data as NightDb[]).map(toNight)
  if (nights.length === 0) return { nights: [], settled: [], allNights: [] }
  const [rows, settled, everyNight] = await Promise.all([
    fetchWithDay(ROW_COLUMNS, (columns, from, to) =>
      supabase
        .from('afterhours_flags')
        .select(columns)
        .in('night', nights.map((n) => n.night))
        .order('night', { ascending: false })
        .order('symbol')
        .range(from, to),
    ),
    fetchWithDay(RESULT_COLUMNS, (columns, from, to) =>
      supabase
        .from('afterhours_flags')
        .select(columns)
        .eq('status', 'settled')
        .order('night', { ascending: false })
        .order('symbol')
        .range(from, to),
    ),
    fetchAll((from, to) =>
      supabase.from('afterhours_flag_nights').select(NIGHT_COLUMNS).order('night', { ascending: false }).range(from, to),
    ),
  ])
  const byNight = new Map<string, FlagRow[]>(nights.map((n) => [n.night, []]))
  for (const r of (rows as RowDb[]).map(toRow)) byNight.get(r.night)?.push(r)
  return {
    nights: nights.map((night) => ({ night, rows: sortFlags(byNight.get(night.night) ?? []) })),
    settled: (settled as ResultDb[]).map(toResult),
    allNights: (everyNight as NightDb[]).map(toNight),
  }
}
