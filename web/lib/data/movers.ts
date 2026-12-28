import 'server-only'
import type { PremarketStatus } from '../premarket'
import {
  EARLIER,
  isMissingMovers,
  morningsOf,
  pillsOf,
  type MoverBuild,
  type MoverListKey,
  type MoverPick,
  type MoverPill,
  type MoverRow,
  type MoverSlot,
  type MoverSource,
  type MoverStatus,
  type MoversData,
} from '../movers'
import type { Supabase } from '../supabase/server'
import { fetchAll, must } from './fetch'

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

/** One `plus5_picks` row, as the pills read it (lib/movers pillsOf). */
type PickDb = {
  day: string
  rank: number
  symbol: string
  model_rank: number | null
  premarket_status: PremarketStatus | null
  premarket_move: unknown
}

const PICK_COLUMNS = 'day, rank, symbol, model_rank, premarket_status, premarket_move'

const toPick = (p: PickDb): MoverPick => ({
  day: p.day,
  symbol: p.symbol,
  rank: p.rank,
  modelRank: p.model_rank ?? null,
  premarketStatus: p.premarket_status ?? null,
  premarketMove: num(p.premarket_move),
})

/**
 * The +5% Chance picks of the mornings the page shows (the newest and the EARLIER before it), for their pills: 30 a
 * morning at most, so one page of rows. Nothing is asked with no morning.
 */
async function loadPicks(supabase: Supabase, builds: readonly MoverBuild[]): Promise<MoverPick[]> {
  const days = [...new Set(builds.map((b) => b.day))].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)).slice(0, 1 + EARLIER)
  if (days.length === 0) return []
  return (must(await supabase.from('plus5_picks').select(PICK_COLUMNS).in('day', days)) as PickDb[]).map(toPick)
}

const toRow = (r: RowDb, pill: MoverPill | null): MoverRow => ({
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
  pill,
  status: r.status,
  newsTitle: r.news_title ?? null,
  newsUrl: r.news_url ?? null,
  newsAt: r.news_at ?? null,
  newsCheckedAt: r.news_checked_at ?? null,
})

/**
 * The Pre-market movers page: every morning stored, newest first, with its builds and stocks (the record counts every
 * settled morning), each stock of a shown morning with its pill on that morning's +5% Chance list (owner 2026-12-28;
 * those picks are read once the builds name the mornings, while the stocks are still loading). Null when the tables
 * are missing (migration 0030 not applied yet): the page then says the lists are not set up yet. Any other error
 * throws, and the page says so.
 */
export async function loadMovers(supabase: Supabase): Promise<MoversData | null> {
  const first = await supabase.from('premarket_mover_builds').select('day').limit(1)
  if (first.error) {
    if (isMissingMovers(first.error)) return null
    throw new Error(first.error.message)
  }
  if ((first.data ?? []).length === 0) return { mornings: [] }
  const listed = async () => {
    const builds = (
      (await fetchAll((from, to) =>
        supabase
          .from('premarket_mover_builds')
          .select(BUILD_COLUMNS)
          .order('day', { ascending: false })
          .order('slot')
          .range(from, to),
      )) as BuildDb[]
    ).map(toBuild)
    return { builds, pills: pillsOf(await loadPicks(supabase, builds)) }
  }
  const [{ builds, pills }, rows] = await Promise.all([
    listed(),
    fetchAll((from, to) =>
      supabase
        .from('premarket_movers')
        .select(ROW_COLUMNS)
        .order('day', { ascending: false })
        .order('symbol')
        .range(from, to),
    ),
  ])
  return { mornings: morningsOf(builds, (rows as RowDb[]).map((r) => toRow(r, pills[r.day]?.[r.symbol] ?? null))) }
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
