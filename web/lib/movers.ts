/**
 * Pre-market movers (owner 2026-12-10): a display-only page of the US stocks that closed between US$0.20 and US$20 the
 * session before and trade 10% or more above that close before the open. Each trading morning the pipeline
 * (advisor/movers) builds up to 25 lists, every five minutes from 7:00 to 9:00 AM New York time (owner 2026-12-11
 * from 8:35, 2026-12-18 from 7:00), keeps each stock's first-listed price for good, and settles each stock on that day's
 * regular-session high and close. Each build also reads each listed stock's newest Yahoo Finance headline since the
 * previous close. Rule matches, not picks, and not a forecast: nothing is ordered.
 * Spec: docs/superpowers/specs/2026-12-10-premarket-movers-design.md, docs/superpowers/specs/2026-12-11-movers-5min-news-design.md
 */

import { BEST_HISTORY, STRONG_HISTORY, bestOf, isStrong, type PillPick } from './chance'
import { etClock, nyTime } from './daytrade'
import { shortDay } from './dates'
import { fmtPct, fmtPrice, fmtUsdShort } from './format'
import type { NowQuote, NowResult } from './spikes-now'

export const SLOTS = [
  '07:00', '07:05', '07:10', '07:15', '07:20', '07:25', '07:30', '07:35', '07:40', '07:45', '07:50', '07:55',
  '08:00', '08:05', '08:10', '08:15', '08:20', '08:25', '08:30', '08:35', '08:40', '08:45', '08:50', '08:55',
  '09:00',
] as const
export type MoverSlot = (typeof SLOTS)[number]
export type MoverStatus = 'open' | 'settled' | 'void' | 'no_price'
/**
 * Where a build's pre-market bars came from: Yahoo live; Alpaca's consolidated bars, about 15 minutes late, on a
 * morning when Yahoo sent none; or a replay written afterwards from the bars Yahoo held later (never shown live).
 */
export type MoverSource = 'yahoo' | 'alpaca' | 'replay'

/** One build (`premarket_mover_builds`): a slot's list and the counts behind it. */
export interface MoverBuild {
  /** The session day, New York. */
  day: string
  slot: MoverSlot
  /** The session before: moves are measured from its close. */
  baseDay: string
  /** When the scan started (ISO): prices are the last trades in bars complete by then. */
  cutoff: string
  universe: number
  answered: number
  /** Passed the rule, before the split drop and the cap of 30. */
  matched: number
  droppedSplit: number
  listed: number
  /** Of those listed, how many were first listed on this build. */
  firstTime: number
  partial: boolean
  source: MoverSource
  /** Set on every build of the day once none of its stocks is open. */
  settledAt: string | null
}

/** One stock on one morning (`premarket_movers`). Moves and changes are fractions: 1.48 is +148%. */
export interface MoverRow {
  day: string
  symbol: string
  name: string | null
  /** The previous regular close. */
  baseClose: number
  /** US$ traded the session before; null when Yahoo gave no volume. Shown, never a rule. */
  baseDollar: number | null
  /** The build that first listed it, and its rank, price and move then: kept for good. */
  firstSlot: MoverSlot
  firstRank: number
  firstPrice: number
  firstPriceAt: string
  firstMove: number
  /** The newest build that listed it. */
  lastSlot: MoverSlot
  lastRank: number
  lastPrice: number
  /** The end of the five-minute bar the last price came from (ISO). */
  lastPriceAt: string
  lastMove: number
  /** Of the last 6 five-minute bars at that build, how many had a trade. */
  lastActive: number
  /** Every build that listed it, in order. */
  slots: MoverSlot[]
  rOpen: number | null
  rHigh: number | null
  rLow: number | null
  rClose: number | null
  /** The regular session's high over the first-listed price, minus one. */
  highChange: number | null
  closeChange: number | null
  /** Whether the high reached 30% / 50% over the first-listed price: the high from the listing when stored. */
  up30: boolean | null
  up50: boolean | null
  /** The highest trade from the first full minute after the list first showed the stock to the day's close,
   * pre-market included (one-minute bars; owner 2026-12-23), and its change over the first-listed price. Null until
   * settled, and for a row settled without one-minute bars. */
  listedHigh: number | null
  listedHighChange: number | null
  /** The end of that high's one-minute bar (ISO); null when nothing traded after the listing. */
  listedHighAt: string | null
  /** The highest trade from that same first minute to the last minute before the 9:30 AM open (owner 2026-12-28),
   * and its change over the first-listed price; the first-listed price itself, and 0, when nothing traded in
   * between. Null until settled, and for a row settled without one-minute bars. Shown only: up30 and up50 do not
   * read it. */
  preHigh: number | null
  preHighChange: number | null
  /** The end of that high's one-minute bar (ISO); null when nothing traded between the listing and the open. */
  preHighAt: string | null
  /**
   * Its pill on the morning's +5% Chance list (`pillsOf`); null with none, for a stock not on that list, and until
   * that list is built (about 8:25 AM New York time).
   */
  pill: MoverPill | null
  status: MoverStatus
  /** The newest Yahoo Finance headline published since the previous close, as of the latest check; null without one. */
  newsTitle: string | null
  newsUrl: string | null
  /** When that headline was published (ISO). */
  newsAt: string | null
  /** The latest headline check (ISO); null when no build has checked this stock. */
  newsCheckedAt: string | null
}

/** One morning: at least one build, in slot order, and every stock listed that morning. */
export interface MoverMorning {
  day: string
  builds: MoverBuild[]
  rows: MoverRow[]
}

/** Every morning stored, newest first. */
export interface MoversData {
  mornings: MoverMorning[]
}

export const HEAD_LABEL = 'Under $20 · up 10% or more before the open'
export const TITLE = 'Pre-market movers'
export const PAGE_LINE =
  "US stocks trading 10% or more above yesterday's close before the open, whatever they traded yesterday. Listed every five minutes from 7:00 to 9:00 AM New York time. In the order the stocks were first listed: each new one is added at the bottom. Rule matches, not picks; nothing is ordered."
export const EMPTY_LINE = 'The first list comes at 7:00 AM New York time on the next trading day.'
export const NOT_SET_UP_LINE = 'The lists are not set up yet.'
export const NONE_LISTED_LINE = 'No stock matched on this list.'
export const NO_NEWS_LINE = 'No headline since the close'
export const PARTIAL_LINE = 'Yahoo answered for fewer than 80% of the stocks: this list is partial.'
export const ALPACA_LINE =
  "Yahoo sent no pre-market prices for this list, so it was built on Alpaca's, which run about 15 minutes late: its prices are as of the time shown, not the list's own time."
export const REPLAY_LINE =
  'Yahoo sent no pre-market prices that morning, so these lists were not shown live. They were replayed afterwards from the prices Yahoo holds now, and are left out of the record.'
export const RECORD_LINE =
  "Counted from each stock's price when it first made the list: its high from then to that day's close, pre-market included, and that day's close. A stock counts once a morning."
/** The record's dollar rows split at this many US$ traded the session before. */
export const THIN_BELOW = 250_000
/** The earlier mornings shown, folded, under the newest. */
export const EARLIER = 6

export const NOTES = [
  "Listed: US stocks that closed between US$0.20 and US$20 the session before and now trade 10% or more above that close, with a trade in at least 5 of the last 6 five-minute bars and 2 of the last 3 traded bars 10% or more above it. Each list keeps the 30 biggest moves. Lists are built every five minutes from 7:00 to 9:00 AM New York time, and arrive a few minutes later; a list not built before the next list's time is never built afterwards.",
  'The rows are in the order the stocks were first listed, each new one added at the bottom; stocks first listed on the same list are in the order of their moves on it, biggest first. # counts the rows. The order is a sort, not a rank, score or chance.',
  "The price is Yahoo's last trade in a finished five-minute bar when the list was built. Yahoo can be a little late.",
  'Yahoo gives no pre-market volume, so the five-minute bars with a trade stand in for it.',
  'There is no dollar floor, so some of these stocks are very thin: the price shown may be hard to get, and spreads can be wide.',
  "News: the newest Yahoo Finance headline for the stock published since the previous close, read when a list is built. It is not checked, and it may not be why the stock is moving. The list itself never reads the news.",
  "Results run from the price when a stock first made a list: the highest trade from the first full minute after the list showed it to the 4:00 PM close, pre-market included, with the minute it traded, and the day's close. Under them, the highest trade from the listing to the 9:30 AM open, then the day's high and close from the 9:30 AM open. A stock that split in between is void.",
  "Best and Strong beside a stock are its pills on the morning's +5% Chance list, which is built about 8:25 AM New York time: no stock carries one before then. They are read from that list's own pre-market move, not from the moves shown here.",
  'Top 3 move marks the three biggest moves on the newest list, whatever their place on the page; a list of three stocks or fewer carries no mark. It follows each new list. In a replay of the 9:00 AM lists these stocks reached +20% above the open more often than the rest of the list, and closed lower more often.',
  'Display only. A list of moves already happening, not a forecast. Nothing is ordered.',
] as const

/** A stock's pill on the morning's +5% Chance list (owner 2026-12-28): Best, or Strong when it is not the Best. */
export type MoverPill = 'best' | 'strong'

/** One +5% Chance pick, as the pills read it. */
export type MoverPick = PillPick & { day: string; symbol: string }

export const PILL_LABEL: Record<MoverPill, string> = { best: 'Best', strong: 'Strong' }

/** The Best pill's tooltip on this page: +5% Chance's rule (lib/chance BEST_LINE), named as that list's, and its replay. */
export const MOVER_BEST_LINE = `Best: the #1 by the pre-market move on the morning's +5% Chance list when it is also in the model's top 5 and was up 20% or more before the open on that list. ${BEST_HISTORY} The rule was found after looking at that data. Past days, not a forecast.`

/** The Strong pill's tooltip on this page: +5% Chance's rule (lib/chance STRONG_LINE), named as that list's, and its check. */
export const MOVER_STRONG_LINE = `Strong: a stock on the morning's +5% Chance list in the model's top 10 that was up 20% or more before the open on that list (Best is the strictest of them). ${STRONG_HISTORY}`

export const PILL_LINE: Record<MoverPill, string> = { best: MOVER_BEST_LINE, strong: MOVER_STRONG_LINE }

/**
 * The pills of +5% Chance picks (owner 2026-12-28), by day then symbol: each morning's Best pick (lib/chance `bestOf`)
 * and its other Strong stocks (`isStrong`), as that page marks them. A morning with neither has no entry. The moves
 * read are that list's own, taken when it was built, not this page's.
 */
export function pillsOf(picks: readonly MoverPick[]): Record<string, Record<string, MoverPill>> {
  const byDay = new Map<string, MoverPick[]>()
  for (const p of picks) byDay.set(p.day, [...(byDay.get(p.day) ?? []), p])
  const pills: Record<string, Record<string, MoverPill>> = {}
  for (const [day, morning] of byDay) {
    const best = bestOf(morning)
    for (const p of morning) {
      const pill: MoverPill | null = p === best ? 'best' : isStrong(p) ? 'strong' : null
      if (pill !== null) (pills[day] ??= {})[p.symbol] = pill
    }
  }
  return pills
}

const slotIndex = (slot: string): number => SLOTS.indexOf(slot as MoverSlot)

/** How many of the newest list's biggest moves carry the mark. */
const TOP_MOVES = 3

export const TOP_MOVE_LABEL = 'Top 3 move'

/**
 * The mark's tooltip (owner 2026-12-28): the 2026-12-28 replay of the 9:00 AM lists, their three biggest moves against
 * the rest of the list, by the high from the 9:30 open. Past days, not a forecast.
 */
export const TOP_MOVE_LINE =
  'Top 3 move: one of the three biggest moves on the newest list. In a replay of the 9:00 AM lists, 42% of them reached +20% above the open in 2025 and 2026, against 24% of the rest of the list (34% against 22% in 2022 to 2024), and they closed lower more often. Past days, not a forecast.'

/** The five-minute lists from 8:35 began on this day (owner 2026-12-11); the mornings before it had the five half-hour lists. */
export const FIVE_MINUTE_FROM = '2026-12-14'
/** The five-minute lists from 7:00 began on this day (owner 2026-12-18); before it, 7:00, 7:30, 8:00 and 8:30 came first. */
export const EVERY_FIVE_FROM = '2026-12-21'
const HALF_HOURS: readonly MoverSlot[] = ['07:00', '07:30', '08:00', '08:30', '09:00']
const FIVES_FROM_835: readonly MoverSlot[] = ['07:00', '07:30', '08:00', '08:30', '08:35', '08:40', '08:45', '08:50', '08:55', '09:00']

/** The lists a morning was meant to have. */
export const slotsOf = (day: string): readonly MoverSlot[] =>
  day < FIVE_MINUTE_FROM ? HALF_HOURS : day < EVERY_FIVE_FROM ? FIVES_FROM_835 : SLOTS

/** Minutes after midnight in New York: "07:30" is 450. */
const slotMinutes = (slot: MoverSlot): number => Number(slot.slice(0, 2)) * 60 + Number(slot.slice(3))

/** A slot is open until the next slot's time on its morning; the 9:00 slot until 9:15. */
const slotEnd = (slots: readonly MoverSlot[], slot: MoverSlot): number => {
  const next = slots[slots.indexOf(slot) + 1]
  return next === undefined ? 9 * 60 + 15 : slotMinutes(next)
}

/** No build starts from 9:15 AM: the morning is over then. */
const MORNING_OVER = 9 * 60 + 15

/**
 * A build started late in its slot is stored a few minutes after the slot's end, so a slot's list counts as not built
 * only this many minutes after that end (the 7:00 list from 7:40, the 9:00 list from 9:25).
 */
const STORE_GRACE = 10

/** The mornings, newest first, each with its builds in slot order and its stocks. Stocks of a day with no build are left out. */
export function morningsOf(builds: readonly MoverBuild[], rows: readonly MoverRow[]): MoverMorning[] {
  const byDay = new Map<string, MoverMorning>()
  for (const b of builds) {
    const morning = byDay.get(b.day) ?? { day: b.day, builds: [], rows: [] }
    morning.builds.push(b)
    byDay.set(b.day, morning)
  }
  for (const r of rows) byDay.get(r.day)?.rows.push(r)
  const mornings = [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
  for (const m of mornings) m.builds.sort((a, b) => slotIndex(a.slot) - slotIndex(b.slot))
  return mornings
}

export const newestBuild = (m: MoverMorning): MoverBuild => m.builds[m.builds.length - 1]

/**
 * The page's one order (owner 2026-12-27): by the list that first listed the stock, the earliest first, so a new stock
 * lands at the bottom; stocks first listed on the same list by their rank on it (their moves then, biggest first),
 * then the symbol. A sort, not a rank, score or chance.
 */
const byFirstListed = (a: MoverRow, b: MoverRow): number =>
  slotIndex(a.firstSlot) - slotIndex(b.firstSlot) || a.firstRank - b.firstRank || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0)

/** The stocks on the newest list, in the order they were first listed. */
export const listedRows = (m: MoverMorning): MoverRow[] => {
  const slot = newestBuild(m).slot
  return m.rows.filter((r) => r.lastSlot === slot).sort(byFirstListed)
}

/**
 * The symbols that carry the "Top 3 move" mark (owner 2026-12-28): the three biggest moves on the newest list (ties by
 * the earlier listing), since the page's order no longer shows them (it is by first listing). None on a list of three
 * stocks or fewer, where every stock would carry it. A stock no longer on the newest list is never marked.
 */
export const topMoves = (m: MoverMorning): ReadonlySet<string> => {
  if (m.builds.length === 0) return new Set()
  const listed = listedRows(m)
  if (listed.length <= TOP_MOVES) return new Set()
  // a stable sort of the first-listed order: equal moves keep the earlier listing first
  return new Set([...listed].sort((a, b) => b.lastMove - a.lastMove).slice(0, TOP_MOVES).map((r) => r.symbol))
}

/** The stocks no longer on the newest list, in the order they were first listed. */
export const goneRows = (m: MoverMorning): MoverRow[] => {
  const slot = newestBuild(m).slot
  return m.rows.filter((r) => r.lastSlot !== slot).sort(byFirstListed)
}

/** "7:30" */
export const slotClock = (slot: MoverSlot): string => `${Number(slot.slice(0, 2))}:${slot.slice(3)}`

/** "7:30 AM list" */
export const slotList = (slot: MoverSlot): string => `${slotClock(slot)} AM list`

const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'America/New_York' })

/** "Thursday" for "2026-12-10" (noon UTC is the same day in New York). */
const weekdayOf = (day: string): string => weekday.format(new Date(`${day}T12:00:00Z`))

/** "Thursday, Dec 10 · 8:30 AM list" */
export const cardTitle = (m: MoverMorning): string => `${weekdayOf(m.day)}, ${shortDay(m.day)} · ${slotList(newestBuild(m).slot)}`

/** Whether `now` is at or past `minutes` after midnight New York time on the morning's day, or on a later day. */
const isPast = (m: MoverMorning, now: string, minutes: number): boolean => {
  const t = nyTime(now)
  return t.day > m.day || (t.day === m.day && t.minutes >= minutes)
}

/** Whether no list of the morning can still arrive: from 9:25 AM New York time (9:15 and the store grace). */
const isOver = (m: MoverMorning, now: string): boolean => isPast(m, now, MORNING_OVER + STORE_GRACE)

/**
 * The slots with no build that will never get one: a later slot has a build, or New York's time at `now` is at least
 * ten minutes past the slot's end on the morning's day (STORE_GRACE), or on a later day.
 */
export function missedSlots(m: MoverMorning, now: string): MoverSlot[] {
  const built = new Set<string>(m.builds.map((b) => b.slot))
  const newest = slotIndex(newestBuild(m).slot)
  const slots = slotsOf(m.day)
  return slots.filter((slot) => {
    if (built.has(slot)) return false
    if (slotIndex(slot) < newest) return true
    return isPast(m, now, slotEnd(slots, slot) + STORE_GRACE)
  })
}

/** "12 listed · as of 8:31 AM · 3 of 10 lists so far" ("so far" until 9:25 AM, while the 9:00 list may still come). */
export const headLabel = (m: MoverMorning, now: string): string => {
  const newest = newestBuild(m)
  const so = isOver(m, now) ? '' : ' so far'
  return `${newest.listed} listed · as of ${etClock(newest.cutoff)} · ${m.builds.length} of ${slotsOf(m.day).length} lists${so}`
}

/** "7:00 · 6, 7:30 · 8 (2 new), 8:00 · not built": the built and missed slots; slots still to come are left out. */
export function buildsLine(m: MoverMorning, now: string): string {
  const missed = new Set<string>(missedSlots(m, now))
  const first = m.builds[0]
  const parts: string[] = []
  for (const slot of slotsOf(m.day)) {
    const b = m.builds.find((x) => x.slot === slot)
    if (b) {
      const fresh = b !== first && b.firstTime > 0 ? ` (${b.firstTime} new)` : ''
      parts.push(`${slotClock(slot)} · ${b.listed}${fresh}`)
    } else if (missed.has(slot)) {
      parts.push(`${slotClock(slot)} · not built`)
    }
  }
  return parts.join(', ')
}

/** What to say under a list not built on Yahoo's live bars (its newest build decides); null for a Yahoo list. */
export const sourceLine = (m: MoverMorning): string | null => {
  const { source } = newestBuild(m)
  return source === 'alpaca' ? ALPACA_LINE : source === 'replay' ? REPLAY_LINE : null
}

/** "7:00", "7:00 and 8:00", "7:00, 8:00 and 9:00" */
const andList = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`

/** "Yahoo answered for 5,412 of 5,588 stocks · 1 dropped for a split · the 8:00 list was not built." */
export function footLine(m: MoverMorning, now: string): string {
  const newest = newestBuild(m)
  const parts = [`Yahoo answered for ${newest.answered.toLocaleString('en-US')} of ${newest.universe.toLocaleString('en-US')} stocks`]
  if (newest.droppedSplit > 0) parts.push(`${newest.droppedSplit} dropped for a split`)
  const missed = missedSlots(m, now)
  if (missed.length > 0) {
    const clocks = andList(missed.map(slotClock))
    parts.push(missed.length === 1 ? `the ${clocks} list was not built` : `the ${clocks} lists were not built`)
  }
  return `${parts.join(' · ')}.`
}

const usd = (value: number): string => fmtPrice(value, 'USD')

/** Fractions as percents: 1.4811 is "+148.1%". */
const pct = (fraction: number): string => fmtPct(fraction * 100)

/** "Close US$0.3124 · US$63K traded yesterday · 6 of the last 6 bars traded"; no dollar part without a volume. */
export const stockSub = (row: MoverRow): string =>
  [
    `Close ${usd(row.baseClose)}`,
    ...(row.baseDollar === null ? [] : [`${fmtUsdShort(row.baseDollar)} traded yesterday`]),
    `${row.lastActive} of the last 6 bars traded`,
  ].join(' · ')

/** "7:30 AM list", with "US$0.7751 · +148.1%" under it. */
export const firstListed = (row: MoverRow): { list: string; sub: string } => ({
  list: slotList(row.firstSlot),
  sub: `${usd(row.firstPrice)} · ${pct(row.firstMove)}`,
})

/** Under the move: "US$0.9500 · 8:30 AM" on the newest list; "US$0.9500 · last on the 7:30 list" when no longer on it. */
export const moveSub = (row: MoverRow, listed: boolean): string =>
  listed ? `${usd(row.lastPrice)} · ${etClock(row.lastPriceAt)}` : `${usd(row.lastPrice)} · last on the ${slotClock(row.lastSlot)} list`

export type MoverNews = { kind: 'headline'; when: string; title: string; url: string | null } | { kind: 'none' }

/**
 * The news line under a stock: its newest headline since the previous close, with when it was published ("8:30 AM", or
 * "Wed 5:10 PM" before the morning's day); 'none' when a build checked and Yahoo had none; null when never checked.
 * The link is kept only for a web address.
 */
export function moverNews(row: MoverRow): MoverNews | null {
  if (row.newsCheckedAt === null) return null
  if (row.newsAt === null || row.newsTitle === null) return { kind: 'none' }
  const t = nyTime(row.newsAt)
  const when = t.day === row.day ? etClock(row.newsAt) : `${t.weekday} ${etClock(row.newsAt)}`
  const url = row.newsUrl !== null && /^https?:\/\//i.test(row.newsUrl) ? row.newsUrl : null
  return { kind: 'headline', when, title: row.newsTitle, url }
}

export type ResultCell =
  | { kind: 'text'; text: 'Not settled yet' | 'No price' | 'Void: split' }
  | {
      kind: 'settled'
      high: string | null
      highChange: number | null
      close: string
      closeChange: number
      pre: string | null
      open: string | null
    }

/**
 * The same day measured from the regular open instead of the first-listed price (owner 2026-12-14: a big move is
 * judged by its high from the open): "from the open: high +30.8%, close −13.5%". Null until settled, or without the
 * day's open, high and close.
 */
export function fromOpen(row: MoverRow): string | null {
  if (row.status !== 'settled' || row.rOpen === null || row.rHigh === null || row.rClose === null || !(row.rOpen > 0)) return null
  return `from the open: high ${pct(row.rHigh / row.rOpen - 1)}, close ${pct(row.rClose / row.rOpen - 1)}`
}

const MINUTE_MS = 60_000

/** "8:05 AM": the minute a high traded, from its one-minute bar's end (ISO) less a minute. */
const tradedAt = (barEnd: string): string => etClock(new Date(Date.parse(barEnd) - MINUTE_MS).toISOString())

/**
 * "high +62.0% at 8:05 AM": the high from the listing at the minute it traded (its one-minute bar's end, less a
 * minute), without a time when nothing traded after the listing; for a row settled without one-minute bars, the
 * regular-session high without a time. Null without either.
 */
function listingHigh(row: MoverRow): { text: string; change: number } | null {
  if (row.listedHighChange !== null) {
    const at = row.listedHighAt === null ? '' : ` at ${tradedAt(row.listedHighAt)}`
    return { text: `high ${pct(row.listedHighChange)}${at}`, change: row.listedHighChange }
  }
  return row.highChange === null ? null : { text: `high ${pct(row.highChange)}`, change: row.highChange }
}

/**
 * The high between the listing and the 9:30 AM open, from the first-listed price (owner 2026-12-28): "listing to the
 * open: high +18.0% at 8:42 AM", at the minute it traded; "listing to the open: no trade" when nothing traded in
 * between. Null until settled, and for a row settled without one-minute bars.
 */
export function preOpen(row: MoverRow): string | null {
  if (row.status !== 'settled' || row.preHighChange === null) return null
  if (row.preHighAt === null) return 'listing to the open: no trade'
  return `listing to the open: high ${pct(row.preHighChange)} at ${tradedAt(row.preHighAt)}`
}

/**
 * The Result cell: a text until settled; then the line from the listing ("from the listing: high +62.0% at 8:05 AM,
 * close −35.5%", both from the first-listed price), with the line from the listing to the open under it when that
 * high is stored, then the line from the open when the day's prices are stored (owner 2026-12-23: the "Up 50%" word
 * read as confusing).
 */
export function resultCell(row: MoverRow): ResultCell {
  if (row.status === 'open') return { kind: 'text', text: 'Not settled yet' }
  if (row.status === 'void') return { kind: 'text', text: 'Void: split' }
  if (row.status === 'no_price' || row.closeChange === null) return { kind: 'text', text: 'No price' }
  const high = listingHigh(row)
  return {
    kind: 'settled',
    high: high?.text ?? null,
    highChange: high?.change ?? null,
    close: `close ${pct(row.closeChange)}`,
    closeChange: row.closeChange,
    pre: preOpen(row),
    open: fromOpen(row),
  }
}

export type MoverNow = { kind: 'blank' | 'none' | 'stale' } | { kind: 'price'; price: number; since: number }

/** Yahoo's `at` is a bar's start and `lastPriceAt` its end: a quote more than this before the listing is older than it. */
const STALE_MS = 5 * 60_000

/**
 * Price now: blank until asked; "No live price" (none) without a quote; "No trade since listed" (stale) for a quote
 * older than the listing's own bar; otherwise the price and its change since first listed.
 */
export function moverNow(row: MoverRow, quote: NowQuote | undefined, asked: boolean): MoverNow {
  if (!asked) return { kind: 'blank' }
  if (!quote) return { kind: 'none' }
  if (Date.parse(quote.at) < Date.parse(row.lastPriceAt) - STALE_MS) return { kind: 'stale' }
  return { kind: 'price', price: quote.price, since: quote.price / row.firstPrice - 1 }
}

export type RecordGroup = 'all' | 'thin' | 'liquid' | 'top'

export const RECORD_ROWS: readonly { group: RecordGroup; label: string; testId: string }[] = [
  { group: 'all', label: 'All listed stocks', testId: 'mv-record-all' },
  { group: 'thin', label: 'Traded under US$250,000 the day before', testId: 'mv-record-thin' },
  { group: 'liquid', label: 'Traded US$250,000 or more the day before', testId: 'mv-record-liquid' },
  { group: 'top', label: 'Top stock', testId: 'mv-record-top' },
]

export interface MoverTally {
  /** Settled mornings: the same in every row. */
  mornings: number
  stocks: number
  up30: number
  up50: number
  medianClose: number | null
  closedUp: number
}

/** A morning is settled once every build has `settledAt`. */
export const isSettled = (m: MoverMorning): boolean => m.builds.every((b) => b.settledAt !== null)

/** The stocks with a result: settled and with a close (void and no-price stocks are left out). */
const counted = (rows: readonly MoverRow[]): (MoverRow & { closeChange: number })[] =>
  rows.filter((r): r is MoverRow & { closeChange: number } => r.status === 'settled' && r.closeChange !== null)

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** The morning's top stock: rank 1 on the earliest list that first listed any of its stocks. Picked before any result. */
const topRow = (m: MoverMorning): MoverRow | undefined => {
  if (m.rows.length === 0) return undefined
  const earliest = Math.min(...m.rows.map((r) => slotIndex(r.firstSlot)))
  return m.rows.find((r) => slotIndex(r.firstSlot) === earliest && r.firstRank === 1)
}

const inGroup = (m: MoverMorning, group: RecordGroup): MoverRow[] => {
  switch (group) {
    case 'all':
      return m.rows
    case 'thin':
      return m.rows.filter((r) => r.baseDollar !== null && r.baseDollar < THIN_BELOW)
    case 'liquid':
      return m.rows.filter((r) => r.baseDollar !== null && r.baseDollar >= THIN_BELOW)
    case 'top': {
      const top = topRow(m)
      return top ? [top] : []
    }
  }
}

/** A morning whose lists were replayed afterwards: never shown live, so never in the record. */
const isReplay = (m: MoverMorning): boolean => m.builds.some((b) => b.source === 'replay')

/** One record row: the settled stocks of the settled mornings in the group (a replayed morning is left out). */
export function recordOf(mornings: readonly MoverMorning[], group: RecordGroup): MoverTally {
  const settled = mornings.filter((m) => isSettled(m) && !isReplay(m))
  const rows = settled.flatMap((m) => counted(inGroup(m, group)))
  return {
    mornings: settled.length,
    stocks: rows.length,
    up30: rows.filter((r) => r.up30 === true).length,
    up50: rows.filter((r) => r.up50 === true).length,
    medianClose: median(rows.map((r) => r.closeChange)),
    closedUp: rows.filter((r) => r.closeChange > 0).length,
  }
}

/** "since Dec 7": the first morning stored; null with none. */
export const sinceLabel = (mornings: readonly MoverMorning[]): string | null => {
  if (mornings.length === 0) return null
  const first = mornings.reduce((a, b) => (b.day < a ? b.day : a), mornings[0].day)
  return `since ${shortDay(first)}`
}

/** An earlier morning folded: every stock listed, and the counts and median over the settled ones. */
export function morningSummary(m: MoverMorning): {
  stocks: number
  settled: boolean
  up30: number
  up50: number
  medianClose: number | null
} {
  const rows = counted(m.rows)
  return {
    stocks: m.rows.length,
    settled: isSettled(m),
    up30: rows.filter((r) => r.up30 === true).length,
    up50: rows.filter((r) => r.up50 === true).length,
    medianClose: median(rows.map((r) => r.closeChange)),
  }
}

/** A stored list: its day and slot. */
export interface MoverListKey {
  day: string
  slot: string
}

/** The live-price action's answer (app/(app)/movers/actions.ts): the prices, and the newest list stored (null: none read). */
export type MoversNowResult = NowResult & { newest: MoverListKey | null }

/** The live-price action: the prices of `symbols` (none: only the newest list) for the morning of `day`. */
export type MoversRefresh = (symbols: string[], day: string) => Promise<MoversNowResult>

/** The list a page shows: the morning's day and its newest build's slot. */
export const listKey = (m: MoverMorning): MoverListKey => ({ day: m.day, slot: newestBuild(m).slot })

/** Whether the newest list stored is another list than the one shown. Nothing read (null) never is. */
export const isOtherList = (shown: MoverListKey, newest: MoverListKey | null): boolean =>
  newest !== null && (newest.day !== shown.day || newest.slot !== shown.slot)

/**
 * The live-price action, watched: after each answer `reload` (the router's refresh: the page re-renders from the
 * server) runs when the answer names another newest list than `shown`, and always when `takeClick` says this ask came
 * from a Refresh click, even if the action failed. The answer, or the failure, goes on unchanged.
 */
export function watchNewest(refresh: MoversRefresh, shown: MoverListKey, reload: () => void, takeClick: () => boolean): MoversRefresh {
  return async (symbols, day) => {
    const clicked = takeClick()
    let newest: MoverListKey | null = null
    try {
      const answer = await refresh(symbols, day)
      newest = answer.newest
      return answer
    } finally {
      if (clicked || isOtherList(shown, newest)) reload()
    }
  }
}

/** 7:00 AM and 9:30 AM, in minutes after midnight: a new list can be stored between them. */
const LISTS_FROM = 7 * 60
const LISTS_UNTIL = 9 * 60 + 30

/**
 * Whether a newer list than the morning of `day` can be stored at `now` (ISO): 7:00 to 9:30 AM New York time on a
 * weekday, that day or a later one (a tab left open overnight). The page then asks for the newest list every minute
 * when no live price is asked.
 */
export function listsMayChange(day: string, now: string): boolean {
  const t = nyTime(now)
  return t.day >= day && t.weekday !== 'Sat' && t.weekday !== 'Sun' && t.minutes >= LISTS_FROM && t.minutes < LISTS_UNTIL
}

/** The tables are missing (migration 0030 not applied yet): the page says the lists are not set up yet. */
export function isMissingMovers(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  return (code === '42P01' || code === 'PGRST205') && typeof message === 'string' && message.includes('premarket_mover')
}
