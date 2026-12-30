/**
 * After-hours flags (owner 2026-12-17): a display-only live list, first on Pre & after hours. Every five minutes from
 * 4:05 to 8:00 PM, then from 4:00 to 7:00 AM New York time, the pipeline (advisor/flags) flags the cheap US stocks
 * that held 10% or more over T's 4:00 PM close, the first five-minute bar they did, and stores each once a night at the
 * price the list first showed (the flag price). The card shows the newest night's flags in the order they were flagged,
 * each new one at the bottom (`sortFlags`, owner 2026-12-22), under a box of what the test year showed by flag time and
 * pill (`FLAGS_STUDY_LINES`), with the move over the close at the flag ("Up at flag"), the dollars traded by the flag
 * (thin under US$100,000, marked, never hidden), Price now from the flag price until the 9:30 AM open, and once settled
 * from 9:50 AM on D the highest one-minute high from the first whole minute after the flag to the open and the 9:25 AM
 * price, both from the flag price, with the 9:25 AM price over the close (live from 9:00 AM under Price now, marked at
 * +30%) and, after D's close, the day's high and close from the 9:30 AM open; then the record of settled flags, the check
 * after 20 nights, the earlier nights and the notes. A flag is a
 * rule match, not a recommendation: the order is a sort, with no rank, score or chance, and nothing places an order.
 * Specs: docs/superpowers/specs/2026-12-17-afterhours-flags-design.md, 2026-12-29-flags-pre-open-design.md
 */

import { etClock, nyTime } from './daytrade'
import { addDays, daysBetween, shortDay } from './dates'
import { overnightClock } from './extended-forecast'
import { fmtPct, fmtPrice, fmtUsdShort } from './format'
import { AUTO_EVERY, type NowQuote, type NowResult, type Updates } from './spikes-now'

/** open: not settled yet; void: split, never counted; no_price: no result after 5 sessions, never counted. */
export type FlagStatus = 'open' | 'settled' | 'void' | 'no_price'

/** One night (`afterhours_flag_nights`): T, the next session D, and the latest build's counts. */
export interface FlagNight {
  /** T: moves are measured from its regular close. */
  night: string
  /** D: the next session (days later after a Friday or a holiday). */
  resultDay: string
  /** T's close used (ISO): 4:00 PM New York, 1:00 PM on an early close. */
  closeAt: string
  /** Scans stored for the night. */
  builds: number
  /** The first build's cutoff (ISO): the night counts toward the check when it is by 4:35 PM. */
  firstCutoff: string
  /** The latest build's cutoff (ISO): "last check". */
  lastCutoff: string
  universe: number
  answered: number
  inBand: number
  flagged: number
  /** Kept off for a split or an unchecked +300%. */
  droppedSplit: number
  /** The latest build answered for under 80%. */
  partial: boolean
  /** The latest build had Alpaca's keys: without them the dollars are never read ("not checked"). */
  alpaca: boolean
  /** Set once none of the night's flags is open. */
  settledAt: string | null
}

/**
 * One flag (`afterhours_flags`): a stock flagged once a night, stored by the build that first listed it and never
 * moved. Fractions: listedMove, highChange and endChange (0.32 is +32%), the last two from the flag price.
 */
export interface FlagRow {
  night: string
  symbol: string
  name: string | null
  /** T's regular close: shown, never the start of a result. */
  base: number
  /** The end of the met bar (ISO). */
  metAt: string
  /** The cutoff of the build that first listed it (ISO), and its last trade then: the flag price. */
  listedAt: string
  listedPrice: number
  /** The flag price over the close. */
  listedMove: number
  /** Alpaca's consolidated close at the listing: a cross-check only (null when not read or not known). */
  sipListedPrice: number | null
  /** US$ traded from the close through the met bar (Alpaca); null until read, or without Alpaca's keys. */
  dollarsByFlag: number | null
  status: FlagStatus
  /** The highest one-minute high from the first whole minute after the listing to D's 9:30 AM open, over the flag price
   * (it may be negative). Rows settled before 2026-12-22 counted the five-minute bar in progress at the listing. */
  highChange: number | null
  /** The end of the one-minute bar with that high (ISO); null when no bar followed the listing (the high is then the
   * flag price) and while open. */
  highAt: string | null
  /** The 9:25 AM price over the flag price. */
  endChange: number | null
  /** The last consolidated five-minute close by the flag over the highest guarded high since the close (0038); null
   * without a bar complete by the flag, and on rows from before it. */
  pullback: number | null
  /** The range since the close (highest guarded high minus lowest low, bars complete by the flag) over the VWAP since
   * the close (0038); null with fewer than 2 bars, and on rows from before it. */
  ahRange: number | null
  /** The price at 8:00 PM (0044): the last consolidated five-minute close before it; null when not read. */
  price8pm: number | null
  /** Shares outstanding (Yahoo's), read only for a flag 40% or more over the close at 8:00 PM; null when not known. */
  sharesOut: number | null
  /** A reverse split in the last 60 trading days, read as the shares are; null when not known. */
  rsplit60: boolean | null
  /** The highest one-minute high from 8:00 PM to D's 9:30 AM open, set by the settle; null before, or without a trade. */
  high8pm: number | null
  /** The 9:25 AM price: the last trade before D's open (the flag price without one), set by the settle. */
  end925: number | null
  /** D's regular session (0048): its 9:30 AM open, its highest five-minute high and its close; null until read after D's
   * close, and for a stock without a trade that session. */
  dayOpen: number | null
  dayHigh: number | null
  dayClose: number | null
  /** The end of the five-minute bar with that high (ISO). */
  dayHighAt: string | null
}

/** A settled flag, as the record and the check read it. */
export type FlagResult = Pick<
  FlagRow,
  | 'night'
  | 'listedPrice'
  | 'sipListedPrice'
  | 'dollarsByFlag'
  | 'highChange'
  | 'endChange'
  | 'pullback'
  | 'ahRange'
  | 'metAt'
  | 'base'
  | 'price8pm'
  | 'sharesOut'
  | 'rsplit60'
  | 'high8pm'
  | 'end925'
  | 'dayOpen'
  | 'dayHigh'
  | 'dayHighAt'
  | 'dayClose'
>

/** What the card reads (lib/data/afterhours-flags.ts loadFlags). Newest night first; `rows` in `sortFlags` order. */
export interface FlagsData {
  /** The newest nights, each with its flags. */
  nights: { night: FlagNight; rows: FlagRow[] }[]
  /** Every settled flag: the record and the check count these. */
  settled: FlagResult[]
  /** Every night, marked settled or not. */
  allNights: FlagNight[]
}

/** Thin: under this many US$ traded between the close and the flag. */
export const FLAG_THIN_BELOW = 100_000
/** The record's +20% and +50% from the flag price. */
export const FLAG_UP20 = 0.2
export const FLAG_UP50 = 0.5
/** The check runs over the first this many counted nights. */
export const FLAG_CHECK_NIGHTS = 20
/** The check's bar: this share of the not-thin flags reaching +20%. */
export const FLAG_CHECK_MIN = 0.2
/** A night counts toward the check when its first check was by 4:35 PM New York (minutes after midnight). */
export const FLAG_CHECK_BY = 16 * 60 + 35
/** The cross-check: the flag price and the consolidated price more than this far apart. */
export const FLAG_PRICE_GAP = 0.02
/** Pulled back (2026-12-19): the flag's pullback at this or under. */
export const FLAG_PULLBACK_MAX = 0.914
/** Wide range (2026-12-19): the flag's range since the close at this or more. */
export const FLAG_WIDE_RANGE_MIN = 0.313
/** 8 PM (2026-12-28): the 8:00 PM price at least this far over the close. */
export const EIGHT_PM_MOVE_MIN = 0.4
/** 8 PM: this many shares outstanding or fewer, or a reverse split in the last 60 trading days. */
export const EIGHT_PM_SHARES_MAX = 5_000_000
/** 8 PM: the rule met on the night's own day by 7:45 PM New York (minutes after midnight). */
export const EIGHT_PM_FLAG_BY = 19 * 60 + 45
/** Pre-market +30% (2026-12-29): the price before the open at least this far over the 4:00 PM close. */
export const PRE_OPEN_MIN = 0.3
/** The live reading starts at 9:00 AM New York on the result day (minutes after midnight). */
export const PRE_OPEN_FROM = 9 * 60

/** The server action that prices a night's flags (Task 6), for the first `NOW_MAX` symbols as shown. */
export type RefreshFlagsNow = (symbols: string[], night: string, resultDay: string) => Promise<NowResult>

export const FLAGS_TITLE = 'After-hours flags'
export const FLAGS_LINE =
  'Cheap US stocks that held 10% or more over the 4:00 PM close, flagged the first five-minute bar they did (4:05 to 8:00 PM, then 4:00 to 7:00 AM New York time). A flag is a rule match, not a recommendation. Tested on a year of nights. Results count from the flag price. Listed in the order they were flagged: each new flag is added at the bottom.'
export const FLAGS_EMPTY_LINE = 'The first list starts at 4:05 PM New York time on a trading day.'
export const FLAGS_NONE_LINE = 'No stock has met the rule yet.'
export const FLAGS_PARTIAL_LINE = 'Yahoo answered for fewer than 80% of the stocks at the last check: a flag may be missing or late.'
export const FLAGS_OVER_LINE = 'Price now ended at the 9:30 AM open.'
export const FLAGS_RECORD_LINE =
  'Settled flags only, from the flag price: the highest one-minute high from the first full minute after the flag to the 9:30 AM open, and the 9:25 AM price (the last trade before the open). A stock that split is not counted, and neither is one with no price. Thin: under US$100,000 traded between the close and the flag; "All flags" also counts the flags whose dollars were never read. Past days, not a forecast.'
/** The Pulled back pill's tooltip and fixed text (spec 2026-12-19-volume-and-pullback-pills-design.md). */
export const PULLED_BACK_LINE =
  "Pulled back: the flag price was at least 8.6% under the stock's highest five-minute high since the close. In the test such flags reached +20% above the flag price on 36%, the others on 19%; on 6 later nights, 25% vs 19%. Past days, not a forecast."
/** The flags' Wide range pill's tooltip and fixed text (the same spec). */
export const FLAG_WIDE_RANGE_LINE =
  "Wide range: from the close to the flag, the stock's range (highest five-minute high to lowest low) was at least 31% of its average price since the close. In the test such flags reached +20% above the flag price on 40%, the others on 18%; on 6 later nights, 30% vs 17%. Past days, not a forecast."
/** The 8 PM pill's name, and its tooltip and fixed text (2026-12-28). */
export const EIGHT_PM_LABEL = '8 PM'
export const EIGHT_PM_LINE =
  '8 PM: flagged by 7:45 PM, 40% or more over the 4:00 PM close at 8:00 PM, and either 5 million shares or fewer outstanding or a reverse split in the last 60 trading days. On 235 nights of 2025 such stocks reached +20% above the 8:00 PM price before the open on 56%, against 43% of the other stocks up 40% at 8:00 PM; their typical 9:25 AM price was 13% under it. Past days, not a forecast.'
/** The Pre-market +30% pill's name, and its tooltip and fixed text (2026-12-29). */
export const PRE_OPEN_LABEL = 'Pre-market +30%'
export const PRE_OPEN_LINE =
  'Pre-market +30%: the last trade before the open was 30% or more above the 4:00 PM close (live from 9:00 AM New York time, then fixed at the 9:25 AM price). On a year of nights (Dec 2025 to Dec 2026, 8,278 flags), 40% of such flags reached +20% above the 9:30 AM open that day, against 17% of the others; they were ahead in each of the five quarters (30% to 47%, against 13% to 18%). Their typical close was 8% under the open, against 1% under for the others. Past days, not a forecast.'
export const FLAGS_NOTES: readonly string[] = [
  'The rule: a five-minute close 10% or more over the 4:00 PM close, on at least 2 of the last 3 traded bars, from the 5th traded bar after the close on. A stock is flagged once a night and stays listed whatever it does next.',
  'Flagged is when the list first showed the stock, and the flag price is its last trade then. Results count from that price, never from the close, and the high only from the first full minute after the flag: a trade before the flag never counts.',
  'Tested on 250 nights (Dec 2025 to Dec 2026). On the second half, 23.5% of flags reached +20% from the flag price and 8.9% reached +50%; the typical high was +6% and the typical 9:25 AM price 8% under the flag price. Most flags fade.',
  'Thin flags did worse in the test: 12.5% reached +20%, against 28.4% of the rest. They are marked, not hidden: a thin flag can still run. The dollars come from consolidated bars that arrive about 16 minutes late, so a new flag says "checking" first.',
  "The 8 PM pill marks a stock flagged by 7:45 PM that was 40% or more over the 4:00 PM close at 8:00 PM, with either 5 million shares or fewer outstanding or a reverse split in the last 60 trading days. It appears from about 8:15 PM. The share counts are Yahoo's and can be out of date after a share sale. In the test, selling at +20% above the 8:00 PM price, or else at 9:25 AM, lost money after costs.",
  'The Pre-market +30% pill marks a flag whose last trade before the open was 30% or more over the 4:00 PM close: live from 9:00 AM New York time, then fixed at the 9:25 AM price once the flag is settled. Between the 9:30 AM open and the 9:51 AM settle it is not shown. "From the open" is the regular session’s high and close over its 9:30 AM open, stored after the close. It is a mark, not a pick: in the test such flags ran higher from the open and also closed lower.',
  'The list caught 43% of the big movers of that half (up 50% or more from the close to the pre-market high) with at least half of the move still ahead. Nothing here says which flag is one of them: there is no rank, score or chance.',
  'The rows are in the order the stocks were flagged, each new flag added at the bottom; flags first shown at the same check are sorted by "Up at flag", biggest first. The order is a sort, not a rank, score or chance.',
  'Unlike the movers lists removed on Dec 9, this rule was tested on a year of nights, it flags the first moment a stock qualifies, and its record counts from the flag price.',
  'No flags from 8:00 PM to 4:00 AM, when Yahoo has no trades, or after 7:00 AM, when Pre-market movers starts. After a 1:00 PM close the list starts after 3:00 PM in winter and after 4:00 PM in summer.',
  'The check after 20 nights is the test on new days: at least 20% of the flags that are not thin reaching +20% from the flag price, and a larger share than the thin ones. A night counts when its first check was by 4:35 PM.',
]

/**
 * The box above the newest night's list (owner 2026-12-22): what the test year (250 nights, the flag_order study's
 * 7,840 flags) showed by flag time, by pill and by the move at the flag, each as the share reaching +20% above the flag
 * price (the high after the flag); the pills' figures are their spec's (2026-12-19), and the 8 PM pill's are from a test
 * of its own, over 2025 and from the 8:00 PM price (2026-12-28); the price before the open is a separate count
 * over 258 nights, judged from the 9:30 AM open (2026-12-29). Past days, not a forecast.
 */
export const FLAGS_STUDY_TITLE = 'What the test year showed'
export const FLAGS_STUDY_LABEL = '250 nights, Dec 2025 to Dec 2026 · reached +20% above the flag price'
export const FLAGS_STUDY_LINES: readonly string[] = [
  'By flag time: flagged 4:05 to 5 PM, 31% reached +20% above the flag price; 5 to 6 PM, 27%; 6 to 8 PM, 21%; 4 to 7 AM, 16% to 18%. The early evening led in both halves of the year.',
  'By pill: Wide range 40%, against 18% without it (30% against 17% on 6 later nights); Pulled back 36%, against 19% (25% against 19% later).',
  '8 PM pill (a separate test, 235 nights of 2025): 56% reached +20% above the 8:00 PM price before the open, against 43% of the other stocks up 40% at 8:00 PM; 75% reached +10% and 24% reached +50%; their typical 9:25 AM price was 13% under the 8:00 PM price.',
  'Up 22% or more at the flag: 39%, against 18%, in both halves; but their typical 9:25 AM price was 18% under the flag price, against 7% under.',
  'Thin flags (under US$100,000 traded by the flag) did worst: 13%, against 26% for the rest.',
  'By the price before the open (a separate count: 258 nights, 8,278 flags, the 9:25 AM price against the 4:00 PM close, judged from the 9:30 AM open): the share that reached +20% above the open that day was 51% for flags up 60% or more; 33% for up 30% to 60%; 26% for up 15% to 30%; 15% for up 5% to 15%; 14% for within 5%; 22% for down 5% or more. The further up before the open, the lower the close: those up 60% or more typically closed 12% under the open.',
  'All flags: 22% reached +20% and 8% reached +50%; the typical 9:25 AM price was 7% under the flag price. In the test no look time or simple exit made money after a 2% round trip. Past days, not a forecast.',
]

/** Floating-point slack for the record's thresholds (a high of exactly +20% counts). */
const EPS = 1e-9

/** Thin: dollars read and under US$100,000; not thin: read and at least that; unread is neither. */
const isThin = (r: Pick<FlagRow, 'dollarsByFlag'>): boolean => r.dollarsByFlag !== null && r.dollarsByFlag < FLAG_THIN_BELOW
const isNotThin = (r: Pick<FlagRow, 'dollarsByFlag'>): boolean => r.dollarsByFlag !== null && r.dollarsByFlag >= FLAG_THIN_BELOW

/** "Monday" */
const weekdayOf = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'UTC' })

const plural = (n: number, one: string): string => `${n.toLocaleString('en-CA')} ${one}${n === 1 ? '' : 's'}`

// ---------- The head and the cells ----------

/** "Night of Monday, Dec 7 · last check 6:41 PM · 23 flags" (New York's date and clock). */
export const flagsHeadLabel = (night: FlagNight, flags: number): string =>
  `Night of ${weekdayOf(night.night)}, ${shortDay(night.night)} · last check ${etClock(night.lastCutoff)} · ${plural(flags, 'flag')}`

/** The flag price: "US$1.42". */
export const flagPriceCell = (row: FlagRow): string => fmtPrice(row.listedPrice, 'USD')

/** Up at flag, the flag price over the close: "+13.6%". */
export const flagUpCell = (row: FlagRow): string => fmtPct(row.listedMove * 100)

/**
 * The card's one order (owner 2026-12-22): by flag time, oldest first, so a new flag lands at the bottom; flags first
 * shown at the same check by the move over the close at the flag, biggest first, then the symbol. A sort, not a rank,
 * score or chance. Returns a new list.
 */
export const sortFlags = (rows: readonly FlagRow[]): FlagRow[] =>
  [...rows].sort(
    (a, b) =>
      Date.parse(a.listedAt) - Date.parse(b.listedAt) ||
      b.listedMove - a.listedMove ||
      (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0),
  )

/** A thin value floored to whole thousands (whole dollars under US$1,000), so 99,600 never reads "US$100K". */
const thinFloor = (dollars: number): number => (dollars >= 1_000 ? Math.floor(dollars / 1_000) * 1_000 : Math.floor(dollars))

/**
 * Traded by flag: "US$310K"; under US$100,000 "thin · US$42K", floored (US$0 when Alpaca had nothing); not read yet
 * "checking" on a night with Alpaca's keys, "not checked" on one without; never read on a split or no-price flag (the
 * pipeline no longer asks for those) "not read".
 */
export function tradedCell(
  row: FlagRow,
  night: FlagNight,
): { kind: 'traded' | 'thin' | 'checking' | 'not_checked'; text: string } {
  if (row.dollarsByFlag === null) {
    if (row.status === 'void' || row.status === 'no_price') return { kind: 'not_checked', text: 'not read' }
    return night.alpaca ? { kind: 'checking', text: 'checking' } : { kind: 'not_checked', text: 'not checked' }
  }
  return isThin(row) ? { kind: 'thin', text: `thin · ${fmtUsdShort(thinFloor(row.dollarsByFlag))}` } : { kind: 'traded', text: fmtUsdShort(row.dollarsByFlag) }
}

/** A flag's Result cell. */
export type FlagResultCell =
  | { kind: 'open' }
  | { kind: 'void' | 'no_price'; text: string }
  | { kind: 'settled'; text: string; from: string; endChange: number }

/**
 * When the high came (owner 2026-12-21): " at 5:35 PM", the minute it traded in (the start of its one-minute bar, stored
 * as the bar's end), New York time, with the weekday when it is neither on the night nor the day after (" at Mon 7:05
 * AM" for a Friday night's flag); empty without a bar after the listing.
 */
const highClock = (row: Pick<FlagRow, 'highAt' | 'night'>): string =>
  row.highAt === null ? '' : ` at ${overnightClock(new Date(Date.parse(row.highAt) - MINUTE_MS).toISOString(), row.night)}`

/**
 * Once settled, "High +31.2% at 5:35 PM · 9:25 −8.0%" from the flag price (the high may be under it; its time is
 * `highClock`'s), over "from US$1.42 at 4:36 PM"; a split "split, not counted"; no result "No price" (as is a settled
 * row missing either change, which the settle never stores); open, nothing yet.
 */
export function flagResultCell(row: FlagRow): FlagResultCell {
  if (row.status === 'open') return { kind: 'open' }
  if (row.status === 'void') return { kind: 'void', text: 'split, not counted' }
  if (row.status === 'no_price' || row.highChange === null || row.endChange === null) return { kind: 'no_price', text: 'No price' }
  return {
    kind: 'settled',
    text: `High ${fmtPct(row.highChange * 100)}${highClock(row)} · 9:25 ${fmtPct(row.endChange * 100)}`,
    from: `from ${fmtPrice(row.listedPrice, 'USD')} at ${etClock(row.listedAt)}`,
    endChange: row.endChange,
  }
}

/** "Last check 6:41 PM · 31 checks · 5,412 of 5,584 stocks answered · 2,210 in the price band", and " · 2 left out for a
 * split" when any were. */
export function flagsFootLine(night: FlagNight): string {
  const n = (v: number) => v.toLocaleString('en-CA')
  const line = `Last check ${etClock(night.lastCutoff)} · ${plural(night.builds, 'check')} · ${n(night.answered)} of ${n(night.universe)} stocks answered · ${n(night.inBand)} in the price band`
  return night.droppedSplit > 0 ? `${line} · ${n(night.droppedSplit)} left out for a split` : line
}

// ---------- Price now ----------

/** What a flag's Price now cell shows. */
export type FlagNow =
  /** blank: not asked (older than the newest 60, or flagged after the last answer); wait: no trading (a weekend or a
   * holiday between the night and its result day), nothing asked; over: from the 9:30 AM open; none: no price for it;
   * no_trade: no trade since the flag's bar began. */
  | { kind: 'blank' | 'wait' | 'over' | 'none' | 'no_trade' }
  /** The latest trade, and its change from the flag price; an overnight one (8:00 PM to 4:00 AM) carries its time.
   * `split` ("1-for-20") when the stock split between its flag and that trade: the change is then from the flag price
   * as the split left it (20 times higher after a 1-for-20). */
  | { kind: 'price'; price: number; change: number; overnightAt?: string; split?: string }

/** Five minutes, in ms: New York is a whole number of hours from UTC, so its five-minute bars start on UTC's. */
const BAR_MS = 5 * 60_000
/** The settle's bar (2026-12-22): one minute, in ms. */
const MINUTE_MS = 60_000

/**
 * A flag's Price now: not asked, blank; while no session trades ('early'), wait; from the open (no updates), over; no
 * quote, blank for a flag stored after the answer (until the next one) and none otherwise; a latest trade from before
 * the start of the five-minute bar in progress at the listing, no trade; else the latest trade and its change from the
 * flag price, with its time when it is an overnight trade (lib/overnight-now.ts). When Yahoo dates a split after the
 * flag's day and the trade is on or after the split's day (2026-12-29: JEM's 1-for-20 showed +1,653%), the flag price
 * is first moved by the split and the cell names it. An overnight trade is never moved: its quote is Alpaca's, and
 * Yahoo's chart of the night's own day names no split yet.
 */
export function flagNow(row: FlagRow, quote: NowQuote | undefined, o: { asked: boolean; updates: Updates; answeredAt: number }): FlagNow {
  if (!o.asked) return { kind: 'blank' }
  if (o.updates === 'early') return { kind: 'wait' }
  if (o.updates === null) return { kind: 'over' }
  if (!quote) return Date.parse(row.listedAt) > o.answeredAt ? { kind: 'blank' } : { kind: 'none' }
  const barStart = Math.floor(Date.parse(row.listedAt) / BAR_MS) * BAR_MS
  if (Date.parse(quote.at) < barStart) return { kind: 'no_trade' }
  const split = quote.split
  if (split && nyTime(row.listedAt).day < split.day && nyTime(quote.at).day >= split.day) {
    const flagPrice = (row.listedPrice * split.denominator) / split.numerator
    return { kind: 'price', price: quote.price, change: quote.price / flagPrice - 1, split: `${split.numerator}-for-${split.denominator}` }
  }
  const price = { kind: 'price' as const, price: quote.price, change: quote.price / row.listedPrice - 1 }
  return quote.overnight ? { ...price, overnightAt: quote.at } : price
}

/** New York's clock, in minutes after midnight. */
const EARLY_START = 4 * 60
const SESSION_OPEN = 9 * 60 + 30
const WINDOW_END = 20 * 60
/** When no session trades, the page asks this long after the next one starts, in ms. */
const AFTER_START = 5_000
/** When no session trades (a weekend or a holiday), the page looks again at least every hour without asking Yahoo. */
const HOURLY = 3_600_000

/** Overnight trading (Blue Ocean, 8:00 PM to 4:00 AM) runs on Sunday to Thursday evenings. */
const tradesOvernight = (day: string): boolean => new Date(`${day}T12:00:00Z`).getUTCDay() <= 4

/** Whether `now` (ISO) is in the overnight hours, 8:00 PM to before 4:00 AM New York time. */
export function isOvernightNow(now: string): boolean {
  const { minutes } = nyTime(now)
  return minutes >= WINDOW_END || minutes < EARLY_START
}

/** The evening whose overnight session holds a New York moment: that day from 8:00 PM, the day before until 4:00 AM;
 * null from 4:00 AM to 8:00 PM. */
const overnightEvening = (t: { day: string; minutes: number }): string | null =>
  t.minutes >= WINDOW_END ? t.day : t.minutes < EARLY_START ? addDays(t.day, -1) : null

/** The evening the next overnight session starts, from a New York moment, for the night `night` and its result day:
 * the first Sunday-to-Thursday evening from then, on or after the night and before the result day. */
function nextOvernight(night: string, resultDay: string, t: { day: string; minutes: number }): string | null {
  for (let day = t.minutes < WINDOW_END ? t.day : addDays(t.day, 1); day < resultDay; day = addDays(day, 1)) {
    if (day >= night && tradesOvernight(day)) return day
  }
  return null
}

/**
 * When Price now updates on its own, at `now` (ISO) for the night of `night` with result day `resultDay`, on New York's
 * clock: every minute on `night` before 8:00 PM (Yahoo), in the overnight sessions between them (8:00 PM to 4:00 AM,
 * Sunday to Thursday evenings: Alpaca, lib/overnight-now.ts) and on `resultDay` from 4:00 to before 9:30 AM (Yahoo);
 * from the open never; any other time from `night` to `resultDay` (a Friday night and the weekend, or a holiday) 'early',
 * looked at again when the next overnight session starts or within the hour; before `night` or after `resultDay` never.
 */
export function flagsNowSchedule(night: string, resultDay: string, now: string): { updates: Updates; next: number | null } {
  const t = nyTime(now)
  if (t.day < night || t.day > resultDay) return { updates: null, next: null }
  if (t.day === resultDay && t.minutes >= SESSION_OPEN) return { updates: null, next: null }
  const minute = { updates: 'minute' as const, next: AUTO_EVERY }
  if (t.day === night && t.minutes < WINDOW_END) return minute
  if (t.day === resultDay && t.minutes >= EARLY_START) return minute
  const evening = overnightEvening(t)
  if (evening !== null && evening >= night && evening < resultDay && tradesOvernight(evening)) return minute
  const start = nextOvernight(night, resultDay, t)
  if (start === null) return { updates: 'early', next: HOURLY }
  const clock = new Date(now)
  const sinceMinute = clock.getUTCSeconds() * 1000 + clock.getUTCMilliseconds()
  const until = (daysBetween(t.day, start) * 1440 + WINDOW_END - t.minutes) * 60_000 - sinceMinute + AFTER_START
  return { updates: 'early', next: Math.min(HOURLY, until) }
}

/** The next overnight session's evening at `now` (flagsNowSchedule's wait), else the result day's 4:00 AM. */
function waitStart(night: string, resultDay: string, now: string): { day: string; clock: string } {
  const start = nextOvernight(night, resultDay, nyTime(now))
  return start === null ? { day: resultDay, clock: '4:00 AM' } : { day: start, clock: '8:00 PM' }
}

/** The wait line while no session trades: "No live prices until 8:00 PM New York time on Sunday, Dec 20." */
export function flagsWaitLine(night: string, resultDay: string, now: string): string {
  const { day, clock } = waitStart(night, resultDay, now)
  return `No live prices until ${clock} New York time on ${weekdayOf(day)}, ${shortDay(day)}.`
}

/** A Price now cell while no session trades: "From Sun 8:00 PM". */
export function flagsWaitCell(night: string, resultDay: string, now: string): string {
  const { day, clock } = waitStart(night, resultDay, now)
  return `From ${weekdayOf(day).slice(0, 3)} ${clock}`
}

/** The windows the card re-reads the stored list in, each minute: the builds' (the last starts at 8:06 PM and 7:06 AM)
 * with a few minutes after the last (the evening's runs to 8:35 PM: the 8 PM pill's reading is stored by the 8:16 PM
 * run, or the 8:21 PM one when the 7:55 PM bar is late), and the 9:51 AM settle's, so a page left open shows the
 * results. */
const REREAD = [
  [16 * 60, 20 * 60 + 35],
  [4 * 60, 7 * 60 + 15],
  [9 * 60 + 50, 10 * 60 + 5],
] as const

/** Whether the open page re-reads the stored list: Monday to Friday, New York time 4:00 PM to before 8:35 PM, 4:00 to
 * before 7:15 AM, or 9:50 to before 10:05 AM. */
export function flagsRereadOpen(now: string): boolean {
  const t = nyTime(now)
  if (t.weekday === 'Sat' || t.weekday === 'Sun') return false
  return REREAD.some(([from, to]) => t.minutes >= from && t.minutes < to)
}

// ---------- The record ----------

/** A group of settled flags: how many, how many reached +20% and +50% from the flag price, and the medians of the high
 * and the 9:25 AM price (null without any). */
export interface FlagTally {
  flags: number
  up20: number
  up50: number
  medianHigh: number | null
  median925: number | null
}

const median = (values: number[]): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const reached = (r: Pick<FlagResult, 'highChange'>, bar: number): boolean => r.highChange !== null && r.highChange >= bar - EPS

const known = (values: (number | null)[]): number[] => values.filter((v): v is number => v !== null)

function tally(results: Pick<FlagResult, 'highChange' | 'endChange'>[]): FlagTally {
  return {
    flags: results.length,
    up20: results.filter((r) => reached(r, FLAG_UP20)).length,
    up50: results.filter((r) => reached(r, FLAG_UP50)).length,
    medianHigh: median(known(results.map((r) => r.highChange))),
    median925: median(known(results.map((r) => r.endChange))),
  }
}

/**
 * The record, over every settled flag: all of them (with those whose dollars were never read), the not-thin and the
 * thin ones; the distinct nights among them and the earliest (null without any).
 */
export function flagRecord(settled: FlagResult[]): { all: FlagTally; notThin: FlagTally; thin: FlagTally; nights: number; since: string | null } {
  const nights = [...new Set(settled.map((r) => r.night))].sort()
  return {
    all: tally(settled),
    notThin: tally(settled.filter(isNotThin)),
    thin: tally(settled.filter(isThin)),
    nights: nights.length,
    since: nights[0] ?? null,
  }
}

/** One night's line in the record: its settled flags only. */
export const flagNightTally = (rows: FlagRow[]): FlagTally => tally(rows.filter((r) => r.status === 'settled'))

// ---------- Pulled back and Wide range (2026-12-19) ----------

/** Pulled back: the flag price at least 8.6% under the highest five-minute high since the close; never without a
 * reading. A rule match, not a recommendation. */
export const isPulledBack = (r: Pick<FlagRow, 'pullback'>): boolean => r.pullback !== null && r.pullback <= FLAG_PULLBACK_MAX

/** Wide range: the range since the close at least 31.3% of the VWAP since the close; never without a reading. */
export const isFlagWideRange = (r: Pick<FlagRow, 'ahRange'>): boolean => r.ahRange !== null && r.ahRange >= FLAG_WIDE_RANGE_MIN

/** A pill's record: the settled flags with it and how many reached +20% from the flag price, against the other settled
 * flags with the reading. */
export interface FlagPillTally {
  with: number
  withUp20: number
  others: number
  othersUp20: number
}

/**
 * A pill's record over `rows` (the settled flags, as `flagRecord` counts them: splits and no-price flags are never
 * among them): `has` says whether a row carries the pill, or null when it has no reading, and those rows are on
 * neither side. +20% as the record's (`FLAG_UP20`, a high of exactly +20% counts), from the flag price unless `hit`
 * says otherwise.
 */
export function flagPillRecordOf(
  rows: FlagResult[],
  has: (r: FlagResult) => boolean | null,
  hit: (r: FlagResult) => boolean = (r) => reached(r, FLAG_UP20),
): FlagPillTally {
  const t: FlagPillTally = { with: 0, withUp20: 0, others: 0, othersUp20: 0 }
  for (const r of rows) {
    const mark = has(r)
    if (mark === null) continue
    const up = hit(r) ? 1 : 0
    if (mark) {
      t.with += 1
      t.withUp20 += up
    } else {
      t.others += 1
      t.othersUp20 += up
    }
  }
  return t
}

/** Pulled back's record: the settled flags with a pullback reading. */
export const pulledBackRecordOf = (settled: FlagResult[]): FlagPillTally =>
  flagPillRecordOf(settled, (r) => (r.pullback === null ? null : isPulledBack(r)))

/** Wide range's record: the settled flags with a range reading. */
export const flagWideRangeRecordOf = (settled: FlagResult[]): FlagPillTally =>
  flagPillRecordOf(settled, (r) => (r.ahRange === null ? null : isFlagWideRange(r)))

/** "Pulled back: 2 of 3 reached +20%; others: 1 of 2"; "Pulled back: none settled yet" before any settled flag has a
 * reading (the +5% records' wording). */
export const flagPillRecordLine = (label: string, t: FlagPillTally): string => {
  if (t.with + t.others === 0) return `${label}: none settled yet`
  const n = (v: number) => v.toLocaleString('en-CA')
  return `${label}: ${n(t.withUp20)} of ${n(t.with)} reached +${Math.round(FLAG_UP20 * 100)}%; others: ${n(t.othersUp20)} of ${n(t.others)}`
}

// ---------- 8 PM (2026-12-28) ----------

/** What the 8 PM rule reads of a flag. */
type EightPm = Pick<FlagRow, 'night' | 'metAt' | 'base' | 'price8pm' | 'sharesOut' | 'rsplit60'>

/**
 * The 8 PM rule on a flag met on the night's own day by 7:45 PM New York whose 8:00 PM price was at least 40% over the
 * close: true (the pill) with 5,000,000 shares outstanding or fewer or a reverse split in the last 60 trading days,
 * false (the others up 40%) with neither. Null, on neither side, for any other flag, and with neither reading known.
 */
export function eightPmMark(r: EightPm): boolean | null {
  if (r.price8pm === null || !(r.base > 0) || r.price8pm / r.base - 1 < EIGHT_PM_MOVE_MIN - EPS) return null
  const met = nyTime(r.metAt)
  if (met.day !== r.night || met.minutes > EIGHT_PM_FLAG_BY) return null
  if (r.rsplit60 === true || (r.sharesOut !== null && r.sharesOut <= EIGHT_PM_SHARES_MAX)) return true
  return r.sharesOut === null && r.rsplit60 === null ? null : false
}

/** Whether a flag carries the 8 PM pill. A rule match, not a recommendation. */
export const isEightPm = (r: EightPm): boolean => eightPmMark(r) === true

/** Under a pill flag's name: "8:00 PM: US$2.40, +118.2% over the close", and once settled " · high after it +31.3%",
 * from the 8:00 PM price; null for any other flag. */
export function eightPmLine(row: FlagRow): string | null {
  if (row.price8pm === null || !isEightPm(row)) return null
  const line = `8:00 PM: ${fmtPrice(row.price8pm, 'USD')}, ${fmtPct((row.price8pm / row.base - 1) * 100)} over the close`
  return row.high8pm === null ? line : `${line} · high after it ${fmtPct((row.high8pm / row.price8pm - 1) * 100)}`
}

/** The 8 PM pill's record: the settled flags with it against the others up 40% at 8:00 PM, each reaching +20% above the
 * 8:00 PM price (never the flag price) by the open; one without a high after 8:00 PM is on neither side. */
export const eightPmRecordOf = (settled: FlagResult[]): FlagPillTally =>
  flagPillRecordOf(
    settled,
    (r) => (r.high8pm === null ? null : eightPmMark(r)),
    (r) => r.high8pm !== null && r.price8pm !== null && r.high8pm / r.price8pm - 1 >= FLAG_UP20 - EPS,
  )

/** "8 PM: 2 of 3 reached +20% above the 8:00 PM price; others up 40%: 1 of 4"; "8 PM: none settled yet" with no flag on
 * either side. */
export const eightPmRecordLine = (t: FlagPillTally): string => {
  if (t.with + t.others === 0) return `${EIGHT_PM_LABEL}: none settled yet`
  const n = (v: number) => v.toLocaleString('en-CA')
  const pct = (v: number) => Math.round(v * 100)
  return `${EIGHT_PM_LABEL}: ${n(t.withUp20)} of ${n(t.with)} reached +${pct(FLAG_UP20)}% above the 8:00 PM price; others up ${pct(EIGHT_PM_MOVE_MIN)}%: ${n(t.othersUp20)} of ${n(t.others)}`
}

// ---------- Before the open, and the day from the open (2026-12-29) ----------

/** `hit` of `of`. */
export type Share = { hit: number; of: number }

/** The 9:25 AM price over the 4:00 PM close, minus one; null without either. */
const overClose = (r: Pick<FlagRow, 'end925' | 'base'>): number | null =>
  r.end925 === null || !(r.base > 0) ? null : r.end925 / r.base - 1

/** The stored reading: the 9:25 AM price over the 4:00 PM close, minus one; null unless settled with both. */
export const preOpenStored = (row: Pick<FlagRow, 'status' | 'end925' | 'base'>): number | null =>
  row.status === 'settled' ? overClose(row) : null

/**
 * The live reading from a Price now cell: only a `price` cell that is not an overnight trade, answered (`at`, ISO) on the
 * result day from 9:00 AM to before 9:30 AM New York: the latest trade over the close, minus one. It is the cell's change
 * from the flag price times the flag price's own move over the close, so it stays right after a split (the change is
 * already from the flag price as the split left it).
 */
export function preOpenLive(row: Pick<FlagRow, 'listedMove'>, cell: FlagNow, at: string, resultDay: string): number | null {
  if (cell.kind !== 'price' || cell.overnightAt !== undefined) return null
  const t = nyTime(at)
  if (t.day !== resultDay || t.minutes < PRE_OPEN_FROM || t.minutes >= SESSION_OPEN) return null
  return (1 + cell.change) * (1 + row.listedMove) - 1
}

/** Whether a reading carries the Pre-market +30% pill (exactly +30% does). A rule match, not a recommendation. */
export const isPreOpen = (move: number | null): boolean => move !== null && move >= PRE_OPEN_MIN - EPS

/** The stored reading in words: "9:25 AM +34.0% from the close" (it may be under it: "−5.1% from the close"). */
export const preOpenResultLine = (move: number): string => `9:25 AM ${fmtPct(move * 100)} from the close`

/** What the day's result reads of a flag. */
type Day = Pick<FlagRow, 'dayOpen' | 'dayHigh' | 'dayHighAt' | 'dayClose'>

/** The day's result from the 9:30 AM open: the regular session's high and close over it, minus one, and the end of the
 * high's bar; null unless the open is over 0 and both are known. */
export function dayResult(row: Day): { high: number; highAt: string | null; close: number } | null {
  if (row.dayOpen === null || !(row.dayOpen > 0) || row.dayHigh === null || row.dayClose === null) return null
  return { high: row.dayHigh / row.dayOpen - 1, highAt: row.dayHighAt, close: row.dayClose / row.dayOpen - 1 }
}

/** "From the open: high +41.2% at 10:10 AM · close −12.0%": the time is when the high's five-minute bar began (it is stored
 * as the bar's end), New York time; null without a day result. */
export function dayResultLine(row: Day): string | null {
  const day = dayResult(row)
  if (day === null) return null
  const at = day.highAt === null ? '' : ` at ${etClock(new Date(Date.parse(day.highAt) - BAR_MS).toISOString())}`
  return `From the open: high ${fmtPct(day.high * 100)}${at} · close ${fmtPct(day.close * 100)}`
}

/** The Pre-market +30% pill's record: the settled flags with a stored reading and a day result, with the pill and
 * without, each reaching +20% above the 9:30 AM open that day (never above the flag price). */
export function preOpenRecordOf(settled: FlagResult[]): { pill: Share; others: Share } {
  const t = flagPillRecordOf(
    settled,
    (r) => {
      const move = overClose(r)
      return move === null || dayResult(r) === null ? null : isPreOpen(move)
    },
    (r) => (dayResult(r)?.high ?? -1) >= FLAG_UP20 - EPS,
  )
  return { pill: { hit: t.withUp20, of: t.with }, others: { hit: t.othersUp20, of: t.others } }
}

/** "Pre-market +30%: 12 of 31 reached +20% above the open that day; the others, 40 of 250."; with no flag on either side
 * "Pre-market +30%: no day result stored yet." */
export function preOpenRecordLine(t: { pill: Share; others: Share }): string {
  if (t.pill.of + t.others.of === 0) return `${PRE_OPEN_LABEL}: no day result stored yet.`
  const share = (s: Share) => `${s.hit.toLocaleString('en-CA')} of ${s.of.toLocaleString('en-CA')}`
  return `${PRE_OPEN_LABEL}: ${share(t.pill)} reached +${Math.round(FLAG_UP20 * 100)}% above the open that day; the others, ${share(t.others)}.`
}

// ---------- The check after 20 nights ----------

/** Until 20 nights are counted, how many are; then the settled flags over them (`flags`, read or not), the not-thin and
 * thin shares reaching +20%, and the cross-check. */
export type FlagCheck =
  | { kind: 'counting'; done: number }
  | { kind: 'passed' | 'failed'; flags: number; notThin: Share; thin: Share; apart: Share }

/** A night counts once settled when its first check was on the night's New York day by 4:35 PM. */
const counts = (n: FlagNight): boolean => {
  if (n.settledAt === null) return false
  const t = nyTime(n.firstCutoff)
  return t.day === n.night && t.minutes <= FLAG_CHECK_BY
}

const shareOf = (rows: FlagResult[]): Share => ({ hit: rows.filter((r) => reached(r, FLAG_UP20)).length, of: rows.length })

/**
 * The test on new days, over the settled flags of the first 20 counted nights (by date): passed when at least 20% of
 * the not-thin flags reached +20% from the flag price and, if any flag was thin, a larger share than the thin ones;
 * else failed (as when no flag had its dollars read). `apart`: among the flags with a consolidated price, those more
 * than 2% from the flag price. Later nights never count.
 */
export function flagCheckOf(allNights: FlagNight[], settled: FlagResult[]): FlagCheck {
  const first = allNights
    .filter(counts)
    .sort((a, b) => (a.night < b.night ? -1 : a.night > b.night ? 1 : 0))
    .slice(0, FLAG_CHECK_NIGHTS)
  if (first.length < FLAG_CHECK_NIGHTS) return { kind: 'counting', done: first.length }
  const days = new Set(first.map((n) => n.night))
  const rows = settled.filter((r) => days.has(r.night))
  const notThin = shareOf(rows.filter(isNotThin))
  const thin = shareOf(rows.filter(isThin))
  const priced = rows.filter((r): r is FlagResult & { sipListedPrice: number } => r.sipListedPrice !== null)
  const apart = {
    hit: priced.filter((r) => Math.abs(r.listedPrice / r.sipListedPrice - 1) > FLAG_PRICE_GAP + EPS).length,
    of: priced.length,
  }
  const rate = (s: Share) => s.hit / s.of
  const passed = notThin.of > 0 && rate(notThin) >= FLAG_CHECK_MIN - EPS && (thin.of === 0 || rate(notThin) > rate(thin))
  return { kind: passed ? 'passed' : 'failed', flags: rows.length, notThin, thin, apart }
}

/** "27.1%" */
const pctOf = (s: Share): string => `${((s.hit / s.of) * 100).toFixed(1)}%`

/**
 * "Check after 20 nights: 7 of 20 so far"; then "Passed after 20 nights: 27.1% of the flags that were not thin reached
 * +20% from the flag price (130 of 480; the bar was 20%), thin 12.0% (24 of 200). Flag price and consolidated price were
 * more than 2% apart on 14 of 650. Past days, not a forecast."; failed the same, with "The list is under review."
 * Without a not-thin flag the line says why: no flag settled, none with its dollars read, or every one thin.
 */
export function flagCheckLine(check: FlagCheck): string {
  if (check.kind === 'counting') return `Check after ${FLAG_CHECK_NIGHTS} nights: ${check.done} of ${FLAG_CHECK_NIGHTS} so far`
  const { notThin, thin, apart } = check
  const bar = `${Math.round(FLAG_CHECK_MIN * 100)}%`
  const thinPart = thin.of === 0 ? 'no thin flags' : `thin ${pctOf(thin)} (${thin.hit} of ${thin.of})`
  const result =
    check.flags === 0
      ? 'no flag was settled.'
      : notThin.of > 0
        ? `${pctOf(notThin)} of the flags that were not thin reached +${Math.round(FLAG_UP20 * 100)}% from the flag price (${notThin.hit} of ${notThin.of}; the bar was ${bar}), ${thinPart}.`
        : thin.of > 0
          ? `no flag that was not thin, ${thinPart}.`
          : 'no flag had its dollars read.'
  const gap = `${Math.round(FLAG_PRICE_GAP * 100)}%`
  const cross =
    apart.of === 0
      ? 'No consolidated price was read.'
      : `Flag price and consolidated price were more than ${gap} apart on ${apart.hit} of ${apart.of}.`
  const review = check.kind === 'failed' ? ' The list is under review.' : ''
  return `${check.kind === 'passed' ? 'Passed' : 'Failed'} after ${FLAG_CHECK_NIGHTS} nights: ${result} ${cross}${review} Past days, not a forecast.`
}

// ---------- Missing tables and columns ----------

/** Migration 0048 not applied yet: a "missing column" error naming one of the day's columns. The page then shows the
 * flags without the day's result. */
export function isMissingDay(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  return code === '42703' && typeof message === 'string' && /\bday_(open|high|close)/.test(message)
}

/**
 * Migration 0035 not applied yet: a Postgres or PostgREST "missing table" error naming the flags' tables. The page then
 * shows the rest as before, without the card.
 */
export function isMissingFlags(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  return (code === '42P01' || code === 'PGRST205') && typeof message === 'string' && message.includes('afterhours_flag')
}
