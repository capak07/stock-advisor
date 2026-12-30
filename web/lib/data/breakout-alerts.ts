import 'server-only'
import {
  RECORD_DAYS,
  alertOrder,
  isMissingBreakouts,
  isMissingFloats,
  type BreakoutAlert,
  type BreakoutDay,
  type BreakoutsData,
} from '../breakout-alerts'
import type { Supabase } from '../supabase/server'
import { fetchAll } from './fetch'

/** Today and the record's days. */
const DAYS = RECORD_DAYS + 1

const num = (value: unknown): number | null => {
  if (value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

type DayDb = {
  day: string
  first_check_at: string
  last_check_at: string
  checks: number
  watched: number
  movers: number
  answered: number
  asked: number
  note: string | null
}

type AlertDb = {
  day: string
  symbol: string
  seen_at: string
  crossed_at: string | null
  listed: boolean
  lists: string | null
  open: unknown
  prev_close: unknown
  alert_price: unknown
  move: unknown
  dollars: unknown
  high_after: unknown
  high_at: string | null
  last_price: unknown
  last_at: string | null
  close: unknown
  settled_at: string | null
  /** Absent before migration 0047. */
  float_shares?: unknown
  float_source?: BreakoutAlert['floatSource']
  float_value?: unknown
}

const DAY_COLUMNS = 'day, first_check_at, last_check_at, checks, watched, movers, answered, asked, note'
const ALERT_COLUMNS =
  'day, symbol, seen_at, crossed_at, listed, lists, open, prev_close, alert_price, move, dollars, high_after, high_at, last_price, last_at, close, settled_at'
const FLOAT_COLUMNS = 'float_shares, float_source, float_value'

const toDay = (d: DayDb): BreakoutDay => ({
  day: d.day,
  firstCheckAt: d.first_check_at,
  lastCheckAt: d.last_check_at,
  checks: num(d.checks) ?? 0,
  watched: num(d.watched) ?? 0,
  movers: num(d.movers) ?? 0,
  answered: num(d.answered) ?? 0,
  asked: num(d.asked) ?? 0,
  note: d.note ?? null,
})

const toAlert = (r: AlertDb): BreakoutAlert => ({
  day: r.day,
  symbol: r.symbol,
  seenAt: r.seen_at,
  crossedAt: r.crossed_at ?? null,
  listed: r.listed,
  lists: r.lists ?? null,
  open: num(r.open) ?? 0,
  prevClose: num(r.prev_close),
  alertPrice: num(r.alert_price) ?? 0,
  move: num(r.move) ?? 0,
  dollars: num(r.dollars) ?? 0,
  highAfter: num(r.high_after),
  highAt: r.high_at ?? null,
  lastPrice: num(r.last_price),
  lastAt: r.last_at ?? null,
  close: num(r.close),
  settledAt: r.settled_at ?? null,
  floatShares: num(r.float_shares),
  floatValue: num(r.float_value),
  floatSource: r.float_source ?? null,
})

/**
 * The Breakouts page: the newest checked days (today and the record's) and every alert of them, read in full a page
 * at a time. Null when the tables are missing (migration 0040 not applied yet); without the float readings when their
 * columns are (migration 0047). Any other error throws.
 */
export async function loadBreakouts(supabase: Supabase): Promise<BreakoutsData | null> {
  const newest = await supabase.from('breakout_days').select(DAY_COLUMNS).order('day', { ascending: false }).limit(DAYS)
  if (newest.error) {
    if (isMissingBreakouts(newest.error)) return null
    throw new Error(newest.error.message)
  }
  const days = (newest.data as DayDb[]).map(toDay)
  if (days.length === 0) return { days: [], alerts: [] }
  let floatsMissing = false
  const read = (columns: string) =>
    fetchAll<unknown>(async (from, to) => {
      const answer = await supabase
        .from('breakout_alerts')
        .select(columns)
        .in('day', days.map((d) => d.day))
        .order('day', { ascending: false })
        .order('seen_at')
        .order('symbol')
        .range(from, to)
      if (isMissingFloats(answer.error)) floatsMissing = true
      return answer
    })
  const rows = await read(`${ALERT_COLUMNS}, ${FLOAT_COLUMNS}`).catch((error: unknown) => {
    if (!floatsMissing) throw error
    return read(ALERT_COLUMNS)
  })
  return { days, alerts: (rows as AlertDb[]).map(toAlert).sort((a, b) => (a.day === b.day ? alertOrder(a, b) : a.day < b.day ? 1 : -1)) }
}
