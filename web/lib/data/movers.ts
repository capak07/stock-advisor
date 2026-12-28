import 'server-only'
import {
  isMissingMovers,
  morningsOf,
  type MoverBuild,
  type MoverListKey,
  type MoverRow,
  type MoverSlot,
  type MoverSource,
  type MoverStatus,
  type MoversData,
} from '../movers'
import type { Supabase } from '../supabase/server'
import { fetchAll } from './fetch'

const num = (value: unknown): number | null => {
  if (value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

const int = (value: unknown): number => num(value) ?? 0

type BuildDb = {
  day: string
  slot: MoverSlot
  base_day: string
  cutoff: string
  universe: number
  answered: number
  matched: number
  dropped_split: number
  listed: number
  first_time: number
  partial: boolean
  source: unknown
  settled_at: string | null
}

type RowDb = {
  day: string
  symbol: string
  name: string | null
  base_close: unknown
  base_dollar: unknown
  first_slot: MoverSlot
  first_rank: number
  first_price: unknown
  first_price_at: string
  first_move: unknown
  last_slot: MoverSlot
  last_rank: number
  last_price: unknown
  last_price_at: string
  last_move: unknown
  last_active: number
  slots: MoverSlot[]
  r_open: unknown
  r_high: unknown
  r_low: unknown
  r_close: unknown
  high_change: unknown
  listed_high: unknown
  listed_high_change: unknown
  listed_high_at: string | null
  pre_high: unknown
  pre_high_change: unknown
  pre_high_at: string | null
  close_change: unknown
  up30: boolean | null
  up50: boolean | null
  status: MoverStatus
  news_title: string | null
  news_url: string | null
  news_at: string | null
  news_checked_at: string | null
}

const BUILD_COLUMNS = 'day, slot, base_day, cutoff, universe, answered, matched, dropped_split, listed, first_time, partial, source, settled_at'

/** The build's source (migration 0042); anything else is read as Yahoo, the only source before it. */
const toSource = (value: unknown): MoverSource => (value === 'alpaca' || value === 'replay' ? value : 'yahoo')

const ROW_COLUMNS =
  'day, symbol, name, base_close, base_dollar, first_slot, first_rank, first_price, first_price_at, first_move, last_slot, last_rank, last_price, last_price_at, last_move, last_active, slots, r_open, r_high, r_low, r_close, high_change, close_change, up30, up50, listed_high, listed_high_change, listed_high_at, pre_high, pre_high_change, pre_high_at, status, news_title, news_url, news_at, news_checked_at'

const toBuild = (b: BuildDb): MoverBuild => ({
  day: b.day,
  slot: b.slot,
  baseDay: b.base_day,
  cutoff: b.cutoff,
  universe: int(b.universe),
  answered: int(b.answered),
  matched: int(b.matched),
  droppedSplit: int(b.dropped_split),
  listed: int(b.listed),
  firstTime: int(b.first_time),
  partial: b.partial,
  source: toSource(b.source),
  settledAt: b.settled_at ?? null,
})

const toRow = (r: RowDb): MoverRow => ({
  day: r.day,
  symbol: r.symbol,
  name: r.name ?? null,
  baseClose: num(r.base_close) ?? 0,
  baseDollar: num(r.base_dollar),
  firstSlot: r.first_slot,
  firstRank: int(r.first_rank),
  firstPrice: num(r.first_price) ?? 0,
  firstPriceAt: r.first_price_at,
  firstMove: num(r.first_move) ?? 0,
  lastSlot: r.last_slot,
  lastRank: int(r.last_rank),
  lastPrice: num(r.last_price) ?? 0,
  lastPriceAt: r.last_price_at,
  lastMove: num(r.last_move) ?? 0,
  lastActive: int(r.last_active),
  slots: r.slots ?? [],
  rOpen: num(r.r_open),
  rHigh: num(r.r_high),
  rLow: num(r.r_low),
  rClose: num(r.r_close),
  highChange: num(r.high_change),
  closeChange: num(r.close_change),
  up30: r.up30 ?? null,
  up50: r.up50 ?? null,
  listedHigh: num(r.listed_high),
  listedHighChange: num(r.listed_high_change),
  listedHighAt: r.listed_high_at ?? null,
  preHigh: num(r.pre_high),
  preHighChange: num(r.pre_high_change),
  preHighAt: r.pre_high_at ?? null,
  status: r.status,
  newsTitle: r.news_title ?? null,
  newsUrl: r.news_url ?? null,
  newsAt: r.news_at ?? null,
  newsCheckedAt: r.news_checked_at ?? null,
})

/**
 * The Pre-market movers page: every morning stored, newest first, with its builds and stocks (the record counts every
 * settled morning). Null when the tables are missing (migration 0030 not applied yet): the page then says the lists
 * are not set up yet. Any other error throws, and the page says so.
 */
export async function loadMovers(supabase: Supabase): Promise<MoversData | null> {
  const first = await supabase.from('premarket_mover_builds').select('day').limit(1)
  if (first.error) {
    if (isMissingMovers(first.error)) return null
    throw new Error(first.error.message)
  }
  if ((first.data ?? []).length === 0) return { mornings: [] }
  const [builds, rows] = await Promise.all([
    fetchAll((from, to) =>
      supabase
        .from('premarket_mover_builds')
        .select(BUILD_COLUMNS)
        .order('day', { ascending: false })
        .order('slot')
        .range(from, to),
    ),
    fetchAll((from, to) =>
      supabase
        .from('premarket_movers')
        .select(ROW_COLUMNS)
        .order('day', { ascending: false })
        .order('symbol')
        .range(from, to),
    ),
  ])
  return { mornings: morningsOf((builds as BuildDb[]).map(toBuild), (rows as RowDb[]).map(toRow)) }
}

/**
 * The newest list stored, for the live-price action: one row of `premarket_mover_builds`, its day and slot. Null with
 * no row, a missing table or any error: the page then stays as it is.
 */
export async function loadNewestList(supabase: Supabase): Promise<MoverListKey | null> {
  const { data, error } = await supabase
    .from('premarket_mover_builds')
    .select('day, slot')
    .order('day', { ascending: false })
    .order('slot', { ascending: false })
    .limit(1)
  const row = (data as { day: string; slot: string }[] | null)?.[0]
  return error || !row ? null : { day: row.day, slot: row.slot }
}
