import 'server-only'
import { TOP, type ExtendedDay, type ExtendedList, type ExtendedRow, type ExtendedSession, type ExtendedStatus } from '../extended'
import type { Supabase } from '../supabase/server'
import { fetchAll, must } from './fetch'

/** The newest lists the page shows: the newest and the 6 before it. */
const LISTS = 7

export interface ExtendedData {
  /** The newest lists, newest first (by session day, after hours before pre-market), each with all its rows. */
  lists: ExtendedList[]
  /** Every list's top 10, of any status: the record counts these. */
  history: ExtendedRow[]
  /** Every settled list, newest first. */
  days: ExtendedDay[]
}

const num = (value: unknown): number | null => {
  if (value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

const int = (value: unknown): number => num(value) ?? 0

type DayDb = {
  session_day: string
  session: ExtendedSession
  base_day: string
  result_day: string
  cutoff: string
  universe: number
  answered: number
  in_band: number
  matched: number
  dropped_split: number
  partial: boolean
  settled_at: string | null
}

type RowDb = {
  session_day: string
  session: ExtendedSession
  rank: number
  symbol: string
  name: string | null
  base_close: unknown
  base_change: unknown
  base_dollar: unknown
  price: unknown
  move: unknown
  price_at: string
  active: number
  r_open: unknown
  r_high: unknown
  r_low: unknown
  r_close: unknown
  high_change: unknown
  close_change: unknown
  up30: boolean | null
  up50: boolean | null
  status: ExtendedStatus
}

const DAY_COLUMNS =
  'session_day, session, base_day, result_day, cutoff, universe, answered, in_band, matched, dropped_split, partial, settled_at'

const ROW_COLUMNS =
  'session_day, session, rank, symbol, name, base_close, base_change, base_dollar, price, move, price_at, active, r_open, r_high, r_low, r_close, high_change, close_change, up30, up50, status'

const toDay = (d: DayDb): ExtendedDay => ({
  sessionDay: d.session_day,
  session: d.session,
  baseDay: d.base_day,
  resultDay: d.result_day,
  cutoff: d.cutoff,
  universe: int(d.universe),
  answered: int(d.answered),
  inBand: int(d.in_band),
  matched: int(d.matched),
  droppedSplit: int(d.dropped_split),
  partial: d.partial,
  settledAt: d.settled_at ?? null,
})

const toRow = (r: RowDb): ExtendedRow => ({
  sessionDay: r.session_day,
  session: r.session,
  rank: r.rank,
  symbol: r.symbol,
  name: r.name,
  baseClose: num(r.base_close) ?? 0,
  baseChange: num(r.base_change),
  baseDollar: num(r.base_dollar),
  price: num(r.price) ?? 0,
  move: num(r.move) ?? 0,
  priceAt: r.price_at,
  active: int(r.active),
  rOpen: num(r.r_open),
  rHigh: num(r.r_high),
  rLow: num(r.r_low),
  rClose: num(r.r_close),
  highChange: num(r.high_change),
  closeChange: num(r.close_change),
  up30: r.up30 ?? null,
  up50: r.up50 ?? null,
  status: r.status,
})

const keyOf = (sessionDay: string, session: ExtendedSession) => `${sessionDay}|${session}`

/**
 * The Pre & after hours page: the newest 7 lists with their rows (a list that matched nothing has none), every list's
 * top 10 and every settled list for the record. A table that cannot be read (migration 0026 not applied) throws, and
 * the page says so.
 */
export async function loadExtended(supabase: Supabase): Promise<ExtendedData> {
  const [newestDays, historyRows, settledDays] = await Promise.all([
    // 'post' sorts before 'pre': a day's after-hours list comes before its pre-market one, as it is the later
    supabase
      .from('extended_days')
      .select(DAY_COLUMNS)
      .order('session_day', { ascending: false })
      .order('session')
      .limit(LISTS),
    fetchAll((from, to) =>
      supabase
        .from('extended_watch')
        .select(ROW_COLUMNS)
        .lte('rank', TOP)
        .order('session_day', { ascending: false })
        .order('session')
        .order('rank')
        .range(from, to),
    ),
    fetchAll((from, to) =>
      supabase
        .from('extended_days')
        .select(DAY_COLUMNS)
        .not('settled_at', 'is', null)
        .order('session_day', { ascending: false })
        .order('session')
        .range(from, to),
    ),
  ])
  const newest = (must(newestDays) as DayDb[]).map(toDay)
  const listRows = newest.length
    ? ((await fetchAll((from, to) =>
        supabase
          .from('extended_watch')
          .select(ROW_COLUMNS)
          .in('session_day', [...new Set(newest.map((d) => d.sessionDay))])
          .order('session_day', { ascending: false })
          .order('session')
          .order('rank')
          .range(from, to),
      )) as RowDb[])
    : []
  const rowsByList = new Map<string, ExtendedRow[]>(newest.map((d) => [keyOf(d.sessionDay, d.session), []]))
  for (const r of listRows) rowsByList.get(keyOf(r.session_day, r.session))?.push(toRow(r))
  return {
    lists: newest.map((day) => ({ day, rows: rowsByList.get(keyOf(day.sessionDay, day.session)) ?? [] })),
    history: (historyRows as RowDb[]).map(toRow),
    days: (settledDays as DayDb[]).map(toDay),
  }
}
