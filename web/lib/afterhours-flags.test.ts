import { describe, expect, it } from 'vitest'
import { AH_PAGE_LINE } from './afterhours-forecast'
import {
  EIGHT_PM_FLAG_BY,
  EIGHT_PM_LABEL,
  EIGHT_PM_LINE,
  EIGHT_PM_MOVE_MIN,
  EIGHT_PM_SHARES_MAX,
  FLAGS_EMPTY_LINE,
  FLAGS_LINE,
  FLAGS_NONE_LINE,
  FLAGS_NOTES,
  FLAGS_STUDY_LABEL,
  FLAGS_STUDY_LINES,
  FLAGS_STUDY_TITLE,
  FLAGS_OVER_LINE,
  FLAGS_PARTIAL_LINE,
  FLAGS_RECORD_LINE,
  FLAGS_TITLE,
  FLAG_CHECK_BY,
  FLAG_CHECK_MIN,
  FLAG_CHECK_NIGHTS,
  FLAG_PRICE_GAP,
  FLAG_PULLBACK_MAX,
  FLAG_THIN_BELOW,
  FLAG_UP20,
  FLAG_UP50,
  FLAG_WIDE_RANGE_LINE,
  FLAG_WIDE_RANGE_MIN,
  PRE_OPEN_FROM,
  PRE_OPEN_LABEL,
  PRE_OPEN_LINE,
  PRE_OPEN_MIN,
  PULLED_BACK_LINE,
  dayResult,
  dayResultLine,
  eightPmLine,
  eightPmMark,
  eightPmRecordLine,
  eightPmRecordOf,
  flagCheckLine,
  flagCheckOf,
  flagNightTally,
  flagNow,
  flagPillRecordLine,
  flagPillRecordOf,
  flagPriceCell,
  flagRecord,
  flagWideRangeRecordOf,
  isEightPm,
  isFlagWideRange,
  isPreOpen,
  isPulledBack,
  preOpenLive,
  preOpenRecordLine,
  preOpenRecordOf,
  preOpenResultLine,
  preOpenStored,
  pulledBackRecordOf,
  flagResultCell,
  flagUpCell,
  flagsFootLine,
  flagsHeadLabel,
  flagsNowSchedule,
  flagsRereadOpen,
  flagsWaitCell,
  flagsWaitLine,
  isMissingDay,
  isMissingFlags,
  isOvernightNow,
  sortFlags,
  tradedCell,
  type FlagNight,
  type FlagNow,
  type FlagResult,
  type FlagRow,
} from './afterhours-flags'
import { addDays } from './dates'

/** `hhmm` on New York's clock on `day`, in December (EST, UTC-5), as ISO. */
const iso = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00-05:00`).toISOString()

/** A made-up night: Mon 2026-12-07, result day Tue 2026-12-08, first check 4:05 PM, last 6:41 PM, with Alpaca. */
const night = (over: Partial<FlagNight> = {}): FlagNight => ({
  night: '2026-12-07',
  resultDay: '2026-12-08',
  closeAt: '2026-12-07T21:00:00Z',
  builds: 31,
  firstCutoff: '2026-12-07T21:05:00Z',
  lastCutoff: '2026-12-07T23:41:00Z',
  universe: 5584,
  answered: 5412,
  inBand: 2210,
  flagged: 23,
  droppedSplit: 0,
  partial: false,
  alpaca: true,
  settledAt: null,
  ...over,
})

/** The result day's session and the 9:25 AM price, not stored (0048). */
const NO_DAY = { end925: null, dayOpen: null, dayHigh: null, dayHighAt: null, dayClose: null }

/** A settled flag's fields the records of this file's tests leave alone: the 8 PM readings, never read (0044), and the
 * day's (0048). */
const NO_EIGHT = { metAt: '2026-12-07T21:35:00Z', base: 1, price8pm: null, sharesOut: null, rsplit60: null, high8pm: null, ...NO_DAY }

/** A made-up flag: ZF1, closed at US$1.25, met at the 4:30 PM bar, listed at 4:36 PM at US$1.42 (+13.6%), open. */
const row = (over: Partial<FlagRow> = {}): FlagRow => ({
  night: '2026-12-07',
  symbol: 'ZF1',
  name: 'Zf One Corp',
  base: 1.25,
  metAt: '2026-12-07T21:35:00Z',
  listedAt: '2026-12-07T21:36:20Z',
  listedPrice: 1.42,
  listedMove: 0.136,
  sipListedPrice: null,
  dollarsByFlag: null,
  status: 'open',
  highChange: null,
  highAt: null,
  endChange: null,
  pullback: null,
  ahRange: null,
  price8pm: null,
  sharesOut: null,
  rsplit60: null,
  high8pm: null,
  ...NO_DAY,
  ...over,
})

describe('the numbers and the copy', () => {
  it('pins the numbers', () => {
    expect([FLAG_THIN_BELOW, FLAG_UP20, FLAG_UP50, FLAG_CHECK_NIGHTS, FLAG_CHECK_MIN, FLAG_CHECK_BY, FLAG_PRICE_GAP]).toEqual([
      100_000, 0.2, 0.5, 20, 0.2, 995, 0.02,
    ])
  })

  it('keeps the lines of the design', () => {
    expect(FLAGS_TITLE).toBe('After-hours flags')
    expect(FLAGS_LINE).toBe(
      'Cheap US stocks that held 10% or more over the 4:00 PM close, flagged the first five-minute bar they did (4:05 to 8:00 PM, then 4:00 to 7:00 AM New York time). A flag is a rule match, not a recommendation. Tested on a year of nights. Results count from the flag price. Listed in the order they were flagged: each new flag is added at the bottom.',
    )
    expect(FLAGS_EMPTY_LINE).toBe('The first list starts at 4:05 PM New York time on a trading day.')
    expect(FLAGS_NONE_LINE).toBe('No stock has met the rule yet.')
    expect(FLAGS_PARTIAL_LINE).toBe('Yahoo answered for fewer than 80% of the stocks at the last check: a flag may be missing or late.')
    expect(FLAGS_OVER_LINE).toBe('Price now ended at the 9:30 AM open.')
    expect(FLAGS_RECORD_LINE).toBe(
      'Settled flags only, from the flag price: the highest one-minute high from the first full minute after the flag to the 9:30 AM open, and the 9:25 AM price (the last trade before the open). A stock that split is not counted, and neither is one with no price. Thin: under US$100,000 traded between the close and the flag; "All flags" also counts the flags whose dollars were never read. Past days, not a forecast.',
    )
    expect(FLAGS_NOTES).toHaveLength(11)
    expect(FLAGS_NOTES[0]).toMatch(/^The rule: a five-minute close 10% or more over the 4:00 PM close/)
    expect(FLAGS_NOTES[6]).toMatch(/^The list caught 43% of the big movers of that half /)
    expect(FLAGS_NOTES[6]).toMatch(/ Nothing here says which flag is one of them: there is no rank, score or chance\.$/)
    expect(FLAGS_NOTES[1]).toBe(
      'Flagged is when the list first showed the stock, and the flag price is its last trade then. Results count from that price, never from the close, and the high only from the first full minute after the flag: a trade before the flag never counts.',
    )
    expect(FLAGS_NOTES[7]).toBe(
      'The rows are in the order the stocks were flagged, each new flag added at the bottom; flags first shown at the same check are sorted by "Up at flag", biggest first. The order is a sort, not a rank, score or chance.',
    )
    expect(FLAGS_STUDY_TITLE).toBe('What the test year showed')
    expect(FLAGS_STUDY_LABEL).toBe('250 nights, Dec 2025 to Dec 2026 · reached +20% above the flag price')
    expect(FLAGS_STUDY_LINES).toEqual([
      'By flag time: flagged 4:05 to 5 PM, 31% reached +20% above the flag price; 5 to 6 PM, 27%; 6 to 8 PM, 21%; 4 to 7 AM, 16% to 18%. The early evening led in both halves of the year.',
      'By pill: Wide range 40%, against 18% without it (30% against 17% on 6 later nights); Pulled back 36%, against 19% (25% against 19% later).',
      '8 PM pill (a separate test, 235 nights of 2025): 56% reached +20% above the 8:00 PM price before the open, against 43% of the other stocks up 40% at 8:00 PM; 75% reached +10% and 24% reached +50%; their typical 9:25 AM price was 13% under the 8:00 PM price.',
      'Up 22% or more at the flag: 39%, against 18%, in both halves; but their typical 9:25 AM price was 18% under the flag price, against 7% under.',
      'Thin flags (under US$100,000 traded by the flag) did worst: 13%, against 26% for the rest.',
      'By the price before the open (a separate count: 258 nights, 8,278 flags, the 9:25 AM price against the 4:00 PM close, judged from the 9:30 AM open): the share that reached +20% above the open that day was 51% for flags up 60% or more; 33% for up 30% to 60%; 26% for up 15% to 30%; 15% for up 5% to 15%; 14% for within 5%; 22% for down 5% or more. The further up before the open, the lower the close: those up 60% or more typically closed 12% under the open.',
      'All flags: 22% reached +20% and 8% reached +50%; the typical 9:25 AM price was 7% under the flag price. In the test no look time or simple exit made money after a 2% round trip. Past days, not a forecast.',
    ])
    expect(FLAGS_NOTES[9]).toBe(
      'No flags from 8:00 PM to 4:00 AM, when Yahoo has no trades, or after 7:00 AM, when Pre-market movers starts. After a 1:00 PM close the list starts after 3:00 PM in winter and after 4:00 PM in summer.',
    )
    expect(FLAGS_NOTES[10]).toBe(
      'The check after 20 nights is the test on new days: at least 20% of the flags that are not thin reaching +20% from the flag price, and a larger share than the thin ones. A night counts when its first check was by 4:35 PM.',
    )
  })

  it('never advises or promises', () => {
    for (const line of [...FLAGS_NOTES, ...FLAGS_STUDY_LINES, PRE_OPEN_LINE, FLAGS_LINE, FLAGS_RECORD_LINE, AH_PAGE_LINE]) expect(line).not.toMatch(/\b(buy|sell|should|will)\b/i)
  })
})

describe('the cells', () => {
  it('labels the night, the flag price and the traded dollars', () => {
    expect(flagsHeadLabel(night({ lastCutoff: '2026-12-07T23:41:00Z' }), 23)).toBe('Night of Monday, Dec 7 · last check 6:41 PM · 23 flags')
    expect(flagsHeadLabel(night(), 1)).toMatch(/ · 1 flag$/)
    expect(flagPriceCell(row())).toBe('US$1.42')
    expect(flagUpCell(row())).toBe('+13.6%')
    expect(flagUpCell(row({ listedMove: 0.4 }))).toBe('+40.0%')
    expect(tradedCell(row({ dollarsByFlag: 310_000 }), night())).toEqual({ kind: 'traded', text: 'US$310K' })
    expect(tradedCell(row({ dollarsByFlag: 100_000 }), night()).kind).toBe('traded')
    expect(tradedCell(row({ dollarsByFlag: 99_999.99 }), night()).kind).toBe('thin')
    expect(tradedCell(row({ dollarsByFlag: 42_000 }), night())).toEqual({ kind: 'thin', text: 'thin · US$42K' })
    expect(tradedCell(row({ dollarsByFlag: 0 }), night())).toEqual({ kind: 'thin', text: 'thin · US$0' })
    // a thin value is floored to whole thousands: never "thin · US$100K"; not thin is rounded as before
    expect(tradedCell(row({ dollarsByFlag: 99_600 }), night())).toEqual({ kind: 'thin', text: 'thin · US$99K' })
    expect(tradedCell(row({ dollarsByFlag: 99_999 }), night())).toEqual({ kind: 'thin', text: 'thin · US$99K' })
    expect(tradedCell(row({ dollarsByFlag: 42_600 }), night())).toEqual({ kind: 'thin', text: 'thin · US$42K' })
    expect(tradedCell(row({ dollarsByFlag: 310_600 }), night())).toEqual({ kind: 'traded', text: 'US$311K' })
    expect(tradedCell(row(), night({ alpaca: true }))).toEqual({ kind: 'checking', text: 'checking' })
    expect(tradedCell(row(), night({ alpaca: false }))).toEqual({ kind: 'not_checked', text: 'not checked' })
  })

  it('says "not read" for a split or no-price flag whose dollars were never read, never "checking" for ever', () => {
    for (const status of ['void', 'no_price'] as const) {
      expect(tradedCell(row({ status }), night({ alpaca: true }))).toEqual({ kind: 'not_checked', text: 'not read' })
      expect(tradedCell(row({ status }), night({ alpaca: false }))).toEqual({ kind: 'not_checked', text: 'not read' })
      // read before the split or the give-up: shown as read
      expect(tradedCell(row({ status, dollarsByFlag: 42_000 }), night())).toEqual({ kind: 'thin', text: 'thin · US$42K' })
    }
    // a settled flag with a price still has its dollars read by a later run
    expect(tradedCell(row({ status: 'settled', highChange: 0.1, endChange: -0.1 }), night())).toEqual({ kind: 'checking', text: 'checking' })
  })

  it('reads a result from the flag price', () => {
    expect(flagResultCell(row())).toEqual({ kind: 'open' })
    expect(flagResultCell(row({ status: 'settled', highChange: 0.312, endChange: -0.08 }))).toEqual({
      kind: 'settled',
      text: 'High +31.2% · 9:25 −8.0%',
      from: 'from US$1.42 at 4:36 PM',
      endChange: -0.08,
    })
    expect(flagResultCell(row({ status: 'void' }))).toEqual({ kind: 'void', text: 'split, not counted' })
    expect(flagResultCell(row({ status: 'no_price' }))).toEqual({ kind: 'no_price', text: 'No price' })
  })

  it('shows a high under the flag price with its minus sign, and a flat one unsigned', () => {
    // every high after the listing under the flag price
    expect(flagResultCell(row({ status: 'settled', highChange: -0.02, endChange: -0.08 }))).toMatchObject({
      kind: 'settled',
      text: 'High −2.0% · 9:25 −8.0%',
    })
    // no bar after the listing: the high is the flag price
    expect(flagResultCell(row({ status: 'settled', highChange: 0, endChange: 0.05 }))).toMatchObject({ text: 'High 0.0% · 9:25 +5.0%' })
  })

  it('says when the high came: the minute it traded in (the start of its one-minute bar), with the weekday past the next day', () => {
    const settled = { status: 'settled' as const, highChange: 0.312, endChange: -0.08 }
    // the 5:35 PM minute (stored as its bar's end, 5:36 PM) on the night itself
    expect(flagResultCell(row({ ...settled, highAt: iso('2026-12-07', '17:36') }))).toMatchObject({ text: 'High +31.2% at 5:35 PM · 9:25 −8.0%' })
    // the next morning's 7:05 AM minute
    expect(flagResultCell(row({ ...settled, highAt: iso('2026-12-08', '07:06') }))).toMatchObject({ text: 'High +31.2% at 7:05 AM · 9:25 −8.0%' })
    // a Friday night's flag: Sunday overnight and Monday morning name the day
    const friday = { ...settled, night: '2026-12-04' }
    expect(flagResultCell(row({ ...friday, highAt: iso('2026-12-06', '21:06') }))).toMatchObject({ text: 'High +31.2% at Sun 9:05 PM · 9:25 −8.0%' })
    expect(flagResultCell(row({ ...friday, highAt: iso('2026-12-07', '07:06') }))).toMatchObject({ text: 'High +31.2% at Mon 7:05 AM · 9:25 −8.0%' })
    // no bar after the listing: the high is the flag price, with no time
    expect(flagResultCell(row({ status: 'settled', highChange: 0, highAt: null, endChange: 0 }))).toMatchObject({ text: 'High 0.0% · 9:25 0.0%' })
  })

  it('says how the night was read, and the stocks left out for a split', () => {
    expect(flagsFootLine(night())).toBe('Last check 6:41 PM · 31 checks · 5,412 of 5,584 stocks answered · 2,210 in the price band')
    expect(flagsFootLine(night({ droppedSplit: 2 }))).toBe(
      'Last check 6:41 PM · 31 checks · 5,412 of 5,584 stocks answered · 2,210 in the price band · 2 left out for a split',
    )
  })
})

describe('Price now', () => {
  it('prices a flag from the flag price, and only with a trade since it', () => {
    const o = { asked: true, updates: 'minute' as const, answeredAt: Date.parse('2026-12-07T22:02:00Z') }
    const quote = (at: string) => ({ price: 1.61, dayHigh: null, open: null, at })
    expect(flagNow(row(), quote('2026-12-07T21:35:00Z'), o)).toEqual({ kind: 'price', price: 1.61, change: 1.61 / 1.42 - 1 })
    expect(flagNow(row(), quote('2026-12-07T21:30:00Z'), o)).toEqual({ kind: 'no_trade' }) // the met bar: before the flag
    expect(flagNow(row(), undefined, o)).toEqual({ kind: 'none' })
    expect(flagNow(row({ listedAt: '2026-12-07T22:06:10Z' }), undefined, o)).toEqual({ kind: 'blank' }) // newer than the answer
    expect(flagNow(row(), quote('2026-12-07T21:35:00Z'), { ...o, asked: false })).toEqual({ kind: 'blank' }) // past the first 60 shown
    expect(flagNow(row(), undefined, { ...o, updates: 'early' })).toEqual({ kind: 'wait' })
    expect(flagNow(row(), undefined, { ...o, updates: null })).toEqual({ kind: 'over' })
  })

  it('carries the time of an overnight trade', () => {
    const o = { asked: true, updates: 'minute' as const, answeredAt: Date.parse('2026-12-08T02:30:00Z') }
    const quote = { price: 1.5, dayHigh: null, open: null, at: '2026-12-08T02:10:00.000Z', overnight: true as const }
    expect(flagNow(row(), quote, o)).toEqual({ kind: 'price', price: 1.5, change: 1.5 / 1.42 - 1, overnightAt: '2026-12-08T02:10:00.000Z' })
  })

  it('measures from the flag price after a split, when the stock split after its flag (JEM, 2026-12-29)', () => {
    // flagged Monday evening at US$0.3354; a 1-for-20 reverse split on Tuesday; the first trade since, 8:00 AM, at US$5.88
    const flagged = row({ night: '2026-12-28', listedAt: iso('2026-12-28', '17:31'), listedPrice: 0.3354, base: 0.2476 })
    const o = { asked: true, updates: 'minute' as const, answeredAt: Date.parse(iso('2026-12-29', '08:06')) }
    const split = { day: '2026-12-29', numerator: 1, denominator: 20 }
    const quote = { price: 5.88, dayHigh: null, open: null, at: iso('2026-12-29', '08:00'), split }
    const cell = flagNow(flagged, quote, o)
    expect(cell).toMatchObject({ kind: 'price', price: 5.88, split: '1-for-20' })
    expect(cell.kind === 'price' && cell.change).toBeCloseTo(5.88 / (0.3354 * 20) - 1, 10) // −12.3%, not +1,653%
    // a 3-for-1 split: one old share is three, so the flag price is a third
    const forward = flagNow(flagged, { ...quote, price: 0.12, split: { ...split, numerator: 3, denominator: 1 } }, o)
    expect(forward).toMatchObject({ kind: 'price', split: '3-for-1' })
    expect(forward.kind === 'price' && forward.change).toBeCloseTo(0.12 / (0.3354 / 3) - 1, 10)
  })

  it('leaves the flag price alone when the split is not between the flag and the trade', () => {
    const o = { asked: true, updates: 'minute' as const, answeredAt: Date.parse(iso('2026-12-29', '08:06')) }
    const split = { day: '2026-12-29', numerator: 1, denominator: 20 }
    const plain = (r: FlagRow, at: string) => flagNow(r, { price: 5.88, dayHigh: null, open: null, at, split }, o)
    // flagged on the split's own morning: its flag price is already a post-split price
    const morning = row({ night: '2026-12-28', listedAt: iso('2026-12-29', '08:02'), listedPrice: 5.6 })
    expect(plain(morning, iso('2026-12-29', '08:05'))).toEqual({ kind: 'price', price: 5.88, change: 5.88 / 5.6 - 1 })
    // a split dated on the night's own day (before the flag): the flag price is post-split too
    const evening = row({ night: '2026-12-29', listedAt: iso('2026-12-29', '17:31'), listedPrice: 5.6 })
    expect(plain(evening, iso('2026-12-29', '17:35'))).toEqual({ kind: 'price', price: 5.88, change: 5.88 / 5.6 - 1 })
  })

  it.each([
    ['2026-12-07', '2026-12-08', iso('2026-12-07', '17:02'), 'minute', 60_000],
    ['2026-12-07', '2026-12-08', iso('2026-12-07', '20:00'), 'minute', 60_000], // Monday night: overnight trades
    ['2026-12-07', '2026-12-08', iso('2026-12-07', '23:30'), 'minute', 60_000],
    ['2026-12-07', '2026-12-08', '2026-12-08T08:58:30Z', 'minute', 60_000], // 3:58:30 AM
    ['2026-12-07', '2026-12-08', iso('2026-12-08', '04:00'), 'minute', 60_000],
    ['2026-12-07', '2026-12-08', iso('2026-12-08', '09:29'), 'minute', 60_000],
    ['2026-12-07', '2026-12-08', iso('2026-12-08', '09:30'), null, null],
    ['2026-12-07', '2026-12-08', iso('2026-12-09', '05:00'), null, null],
    ['2026-12-07', '2026-12-08', iso('2026-12-07', '15:00'), 'minute', 60_000], // the night's day, before 8:00 PM
    ['2026-12-07', '2026-12-08', iso('2026-12-06', '23:00'), null, null], // before the night
    ['2026-12-04', '2026-12-07', iso('2026-12-04', '19:59'), 'minute', 60_000], // Friday before 8:00 PM
    ['2026-12-04', '2026-12-07', iso('2026-12-04', '20:00'), 'early', 3_600_000], // Friday night: no overnight trading
    ['2026-12-04', '2026-12-07', iso('2026-12-05', '02:00'), 'early', 3_600_000],
    ['2026-12-04', '2026-12-07', iso('2026-12-05', '12:00'), 'early', 3_600_000], // Saturday: nothing is asked
    ['2026-12-04', '2026-12-07', iso('2026-12-06', '19:30'), 'early', 1_805_000], // Sunday 7:30 PM: at 8:00:05
    ['2026-12-04', '2026-12-07', '2026-12-07T00:59:30Z', 'early', 35_000], // Sunday 7:59:30 PM
    ['2026-12-04', '2026-12-07', iso('2026-12-06', '20:00'), 'minute', 60_000], // Sunday night: overnight trades
    ['2026-12-04', '2026-12-07', iso('2026-12-07', '00:30'), 'minute', 60_000], // Monday 12:30 AM
    ['2026-11-25', '2026-11-27', iso('2026-11-26', '12:00'), 'early', 3_600_000], // Thanksgiving day
    ['2026-11-25', '2026-11-27', iso('2026-11-26', '21:00'), 'minute', 60_000], // Thanksgiving night
    ['2026-12-04', '2026-12-07', iso('2026-12-07', '05:00'), 'minute', 60_000],
  ])('schedules Price now for the night of %s (result day %s) at %s', (n, d, now, updates, next) => {
    expect(flagsNowSchedule(n, d, now)).toEqual({ updates, next })
  })

  it.each([
    ['15:59', false],
    ['16:00', true],
    ['20:34', true],
    ['20:35', false],
    ['03:59', false],
    ['04:00', true],
    ['07:14', true],
    ['07:15', false],
    ['09:49', false],
    ['09:50', true],
    ['10:04', true],
    ['10:05', false],
  ])('re-reads the list at %s on a weekday: %s', (hhmm, open) => {
    expect(flagsRereadOpen(iso('2026-12-07', hhmm))).toBe(open)
    expect(flagsRereadOpen(iso('2026-12-11', hhmm))).toBe(open) // Friday
    expect(flagsRereadOpen(iso('2026-12-05', hhmm))).toBe(false) // Saturday
    expect(flagsRereadOpen(iso('2026-12-06', hhmm))).toBe(false) // Sunday
  })
})

describe('the order', () => {
  it('sorts by flag time, oldest first, so a new flag lands at the bottom; at the same check by the move at the flag, then the symbol', () => {
    const earlierBig = row({ symbol: 'ZB', listedAt: '2026-12-07T21:36:20Z', listedMove: 0.3 })
    const laterSmall = row({ symbol: 'ZA', listedAt: '2026-12-07T23:10:20Z', listedMove: 0.12 })
    const tieOld = row({ symbol: 'ZC', listedAt: '2026-12-07T22:00:20Z', listedMove: 0.2 })
    const tieNew = row({ symbol: 'ZD', listedAt: '2026-12-07T22:30:20Z', listedMove: 0.2 })
    const sameTime5 = row({ symbol: 'ZF5', listedAt: '2026-12-08T09:06:20Z', listedMove: 0.15 })
    const sameTime4 = row({ symbol: 'ZF4', listedAt: '2026-12-08T09:06:20Z', listedMove: 0.15 })
    const sameTimeBig = row({ symbol: 'ZE', listedAt: '2026-12-08T09:06:20Z', listedMove: 0.4 })
    const given = [laterSmall, tieOld, sameTime5, earlierBig, sameTimeBig, tieNew, sameTime4]
    expect(sortFlags(given).map((r) => r.symbol)).toEqual(['ZB', 'ZC', 'ZD', 'ZA', 'ZE', 'ZF4', 'ZF5'])
    // a new list: the one given keeps its order
    expect(given.map((r) => r.symbol)).toEqual(['ZA', 'ZC', 'ZF5', 'ZB', 'ZE', 'ZD', 'ZF4'])
    expect(sortFlags([])).toEqual([])
  })
})

describe('the wait line', () => {
  const SUNDAY = 'No live prices until 8:00 PM New York time on Sunday, Dec 20.'

  it.each([
    ['2026-12-18', '2026-12-21', iso('2026-12-18', '21:00'), SUNDAY, 'From Sun 8:00 PM'], // Friday 9 PM
    ['2026-12-18', '2026-12-21', iso('2026-12-19', '12:00'), SUNDAY, 'From Sun 8:00 PM'], // Saturday noon
    ['2026-12-18', '2026-12-21', iso('2026-12-20', '19:00'), SUNDAY, 'From Sun 8:00 PM'], // Sunday 7 PM
    ['2026-11-25', '2026-11-27', iso('2026-11-26', '12:00'), 'No live prices until 8:00 PM New York time on Thursday, Nov 26.', 'From Thu 8:00 PM'],
  ])('waits for the night of %s (result day %s) at %s', (n, d, now, line, cell) => {
    expect(flagsNowSchedule(n, d, now).updates).toBe('early')
    expect(flagsWaitLine(n, d, now)).toBe(line)
    expect(flagsWaitCell(n, d, now)).toBe(cell)
  })

  it.each([
    ['19:59', false],
    ['20:00', true],
    ['03:59', true],
    ['04:00', false],
  ])('knows the overnight hours: %s is %s', (hhmm, overnight) => {
    expect(isOvernightNow(iso('2026-12-07', hhmm))).toBe(overnight)
  })
})

describe('the record', () => {
  const s = (night: string, highChange: number, endChange: number, dollarsByFlag: number | null): FlagResult => ({
    night,
    highChange,
    endChange,
    dollarsByFlag,
    listedPrice: 1,
    sipListedPrice: null,
    pullback: null,
    ahRange: null,
    ...NO_EIGHT,
  })

  it('keeps a record of all, not-thin and thin flags, and says nothing is settled without one', () => {
    const rec = flagRecord([
      s('2026-12-07', 0.2, -0.1, 250_000),
      s('2026-12-07', 0.55, 0.3, 100_000),
      s('2026-12-08', 0.05, -0.2, 99_999),
      s('2026-12-08', 0.19, -0.3, null),
    ])
    expect(rec.all).toMatchObject({ flags: 4, up20: 2, up50: 1 })
    expect(rec.all.medianHigh).toBeCloseTo(0.195, 10)
    expect(rec.all.median925).toBeCloseTo(-0.15, 10)
    expect(rec.notThin).toMatchObject({ flags: 2, up20: 2, up50: 1 })
    expect(rec.notThin.medianHigh).toBeCloseTo(0.375, 10)
    expect(rec.notThin.median925).toBeCloseTo(0.1, 10)
    expect(rec.thin).toEqual({ flags: 1, up20: 0, up50: 0, medianHigh: 0.05, median925: -0.2 })
    expect([rec.nights, rec.since]).toEqual([2, '2026-12-07'])
    expect(flagRecord([]).all).toEqual({ flags: 0, up20: 0, up50: 0, medianHigh: null, median925: null })
    expect([flagRecord([]).nights, flagRecord([]).since]).toEqual([0, null])
  })

  it('counts +20% and +50% with a floating-point margin', () => {
    const rec = flagRecord([s('2026-12-07', 1.2 / 1 - 1, 0, 200_000), s('2026-12-07', 1.5 / 1 - 1, 0, 200_000)])
    expect(rec.all).toMatchObject({ up20: 2, up50: 1 })
  })

  it("tallies a night's settled flags only", () => {
    const tally = flagNightTally([
      row({ status: 'settled', highChange: 0.6, endChange: 0.1 }),
      row({ symbol: 'ZF2', status: 'settled', highChange: 0.1, endChange: -0.3 }),
      row({ symbol: 'ZF3', status: 'void' }),
      row({ symbol: 'ZF4' }),
    ])
    expect(tally).toMatchObject({ flags: 2, up20: 1, up50: 1 })
    expect(tally.medianHigh).toBeCloseTo(0.35, 10)
    expect(tally.median925).toBeCloseTo(-0.1, 10)
    expect(flagNightTally([row()])).toEqual({ flags: 0, up20: 0, up50: 0, medianHigh: null, median925: null })
  })
})

describe('Pulled back and Wide range (2026-12-19)', () => {
  const s = (over: Partial<FlagResult> = {}): FlagResult => ({
    night: '2026-12-07',
    listedPrice: 1,
    sipListedPrice: null,
    dollarsByFlag: 200_000,
    highChange: 0.1,
    endChange: -0.1,
    pullback: null,
    ahRange: null,
    ...NO_EIGHT,
    ...over,
  })

  it('pins the numbers and the copy of the design', () => {
    expect([FLAG_PULLBACK_MAX, FLAG_WIDE_RANGE_MIN]).toEqual([0.914, 0.313])
    expect(PULLED_BACK_LINE).toBe(
      "Pulled back: the flag price was at least 8.6% under the stock's highest five-minute high since the close. In the test such flags reached +20% above the flag price on 36%, the others on 19%; on 6 later nights, 25% vs 19%. Past days, not a forecast.",
    )
    expect(FLAG_WIDE_RANGE_LINE).toBe(
      "Wide range: from the close to the flag, the stock's range (highest five-minute high to lowest low) was at least 31% of its average price since the close. In the test such flags reached +20% above the flag price on 40%, the others on 18%; on 6 later nights, 30% vs 17%. Past days, not a forecast.",
    )
    for (const line of [PULLED_BACK_LINE, FLAG_WIDE_RANGE_LINE]) expect(line).not.toMatch(/\b(buy|sell|should|will)\b/i)
  })

  it('marks a flag pulled back at 0.914 of its high or under, never without a reading', () => {
    expect(isPulledBack({ pullback: 0.914 })).toBe(true)
    expect(isPulledBack({ pullback: 0.5 })).toBe(true)
    expect(isPulledBack({ pullback: 0.9141 })).toBe(false)
    expect(isPulledBack({ pullback: 1 })).toBe(false)
    expect(isPulledBack({ pullback: null })).toBe(false)
  })

  it('marks a wide range at 0.313 of the price or more, never without a reading', () => {
    expect(isFlagWideRange({ ahRange: 0.313 })).toBe(true)
    expect(isFlagWideRange({ ahRange: 1.2 })).toBe(true)
    expect(isFlagWideRange({ ahRange: 0.3129 })).toBe(false)
    expect(isFlagWideRange({ ahRange: 0 })).toBe(false)
    expect(isFlagWideRange({ ahRange: null })).toBe(false)
  })

  it('counts the settled flags with the pill against the others with a reading, skipping those without one', () => {
    const rows = [
      s({ pullback: 0.85, highChange: 0.25 }),
      s({ pullback: 0.9, highChange: 1.2 / 1 - 1 }), // exactly +20%, with a floating-point margin
      s({ pullback: 0.7, highChange: 0.05 }),
      s({ pullback: 0.95, highChange: 0.3 }),
      s({ pullback: 0.99, highChange: 0.1 }),
      s({ pullback: null, highChange: 0.9 }), // no reading: on neither side
      s({ pullback: null, highChange: 0.05 }),
    ]
    expect(pulledBackRecordOf(rows)).toEqual({ with: 3, withUp20: 2, others: 2, othersUp20: 1 })
    expect(flagPillRecordOf(rows, (r) => (r.pullback === null ? null : isPulledBack(r)))).toEqual(pulledBackRecordOf(rows))
    // a high under the flag price never counts as +20%
    expect(pulledBackRecordOf([s({ pullback: 0.8, highChange: -0.05 })])).toEqual({ with: 1, withUp20: 0, others: 0, othersUp20: 0 })
    expect(pulledBackRecordOf([])).toEqual({ with: 0, withUp20: 0, others: 0, othersUp20: 0 })
  })

  it('counts Wide range on its own reading only', () => {
    const rows = [
      s({ ahRange: 0.4, highChange: 0.5 }),
      s({ ahRange: 0.313, highChange: 0.1 }),
      s({ ahRange: 0.2, highChange: 0.2 }),
      s({ ahRange: null, pullback: 0.5, highChange: 0.6 }),
    ]
    expect(flagWideRangeRecordOf(rows)).toEqual({ with: 2, withUp20: 1, others: 1, othersUp20: 1 })
    // the old rows (before 0038) carry no reading: not counted
    expect(flagWideRangeRecordOf([s(), s()])).toEqual({ with: 0, withUp20: 0, others: 0, othersUp20: 0 })
  })

  it('says each record in one line', () => {
    expect(flagPillRecordLine('Pulled back', { with: 3, withUp20: 2, others: 2, othersUp20: 1 })).toBe(
      'Pulled back: 2 of 3 reached +20%; others: 1 of 2',
    )
    expect(flagPillRecordLine('Wide range', { with: 1_200, withUp20: 480, others: 0, othersUp20: 0 })).toBe(
      'Wide range: 480 of 1,200 reached +20%; others: 0 of 0',
    )
    // before any settled flag has a reading: the +5% records' empty wording, not "0 of 0"
    expect(flagPillRecordLine('Pulled back', { with: 0, withUp20: 0, others: 0, othersUp20: 0 })).toBe('Pulled back: none settled yet')
    expect(flagPillRecordLine('Wide range', { with: 0, withUp20: 0, others: 0, othersUp20: 0 })).toBe('Wide range: none settled yet')
  })
})

describe('8 PM (2026-12-28)', () => {
  /** A made-up pill flag: closed at US$1.10, met at 5:05 PM on Mon Dec 7, US$2.40 at 8:00 PM, 1.2 million shares. */
  const e = (over: Partial<FlagRow> = {}): FlagRow =>
    row({ base: 1.1, metAt: iso('2026-12-07', '17:05'), price8pm: 2.4, sharesOut: 1_200_000, rsplit60: false, ...over })

  it('pins the numbers and the copy of the design', () => {
    expect([EIGHT_PM_MOVE_MIN, EIGHT_PM_SHARES_MAX, EIGHT_PM_FLAG_BY]).toEqual([0.4, 5_000_000, 1185])
    expect(EIGHT_PM_LABEL).toBe('8 PM')
    expect(EIGHT_PM_LINE).toBe(
      '8 PM: flagged by 7:45 PM, 40% or more over the 4:00 PM close at 8:00 PM, and either 5 million shares or fewer outstanding or a reverse split in the last 60 trading days. On 235 nights of 2025 such stocks reached +20% above the 8:00 PM price before the open on 56%, against 43% of the other stocks up 40% at 8:00 PM; their typical 9:25 AM price was 13% under it. Past days, not a forecast.',
    )
    expect(EIGHT_PM_LINE).not.toMatch(/\b(buy|sell|should|will)\b/i)
    const note = FLAGS_NOTES[4]
    expect(FLAGS_NOTES[3]).toMatch(/^Thin flags did worse/)
    for (const part of [/^The 8 PM pill /, /7:45 PM/, /40% or more/, /5 million shares or fewer/, /60 trading days/, /about 8:15 PM/, /Yahoo's/, /out of date after a share sale/, /\+20%/, /9:25 AM/, /lost money after costs/])
      expect(note).toMatch(part)
  })

  it("needs a flag met on the night's own day by 7:45 PM New York time", () => {
    expect(isEightPm(e())).toBe(true)
    expect(isEightPm(e({ metAt: iso('2026-12-07', '19:45') }))).toBe(true)
    for (const metAt of [iso('2026-12-07', '19:50'), iso('2026-12-08', '04:30'), iso('2026-12-08', '16:30')]) {
      expect(isEightPm(e({ metAt }))).toBe(false)
      expect(eightPmMark(e({ metAt }))).toBeNull()
      expect(eightPmMark(e({ metAt, sharesOut: 90_000_000 }))).toBeNull()
    }
    // New York's clock in summer too: 7:45 PM is 23:45 UTC
    expect(isEightPm(e({ night: '2026-07-06', metAt: '2026-07-06T23:45:00Z' }))).toBe(true)
    expect(isEightPm(e({ night: '2026-07-06', metAt: '2026-07-06T23:50:00Z' }))).toBe(false)
  })

  it('needs the 8:00 PM price at 40% over the close or more; without one, never', () => {
    expect(isEightPm(e({ base: 1.25, price8pm: 1.75 }))).toBe(true) // exactly +40%
    expect(isEightPm(e({ base: 1.1, price8pm: 1.54 }))).toBe(true) // exactly +40%, under it in floating point
    expect(eightPmMark(e({ base: 1.25, price8pm: 1.74 }))).toBeNull()
    expect(isEightPm(e({ price8pm: null }))).toBe(false)
    expect(eightPmMark(e({ price8pm: null }))).toBeNull()
    expect(eightPmMark(e({ base: 0 }))).toBeNull() // no close to count from: never a pill
  })

  it('needs 5,000,000 shares or fewer, or a reverse split; the others up 40% need a reading', () => {
    expect(eightPmMark(e({ sharesOut: 5_000_000 }))).toBe(true)
    expect(eightPmMark(e({ sharesOut: 5_000_001 }))).toBe(false)
    expect(eightPmMark(e({ sharesOut: 5_000_001, rsplit60: null }))).toBe(false)
    expect(eightPmMark(e({ sharesOut: 5_000_001, rsplit60: true }))).toBe(true)
    expect(eightPmMark(e({ sharesOut: null, rsplit60: true }))).toBe(true)
    expect(eightPmMark(e({ sharesOut: 1_000_000, rsplit60: null }))).toBe(true)
    // unknown shares: not a pill; one of the others only when the split was read
    expect(eightPmMark(e({ sharesOut: null, rsplit60: false }))).toBe(false)
    expect(isEightPm(e({ sharesOut: null, rsplit60: false }))).toBe(false)
    expect(eightPmMark(e({ sharesOut: null, rsplit60: null }))).toBeNull()
    expect(isEightPm(e({ sharesOut: null, rsplit60: null }))).toBe(false)
  })

  it('says the 8:00 PM price, and the high after it once known, for a pill flag only', () => {
    expect(eightPmLine(e())).toBe('8:00 PM: US$2.40, +118.2% over the close')
    expect(eightPmLine(e({ high8pm: 3.15 }))).toBe('8:00 PM: US$2.40, +118.2% over the close · high after it +31.3%')
    expect(eightPmLine(e({ high8pm: 2.28 }))).toBe('8:00 PM: US$2.40, +118.2% over the close · high after it −5.0%')
    expect(eightPmLine(e({ sharesOut: 9_000_000 }))).toBeNull()
    expect(eightPmLine(row())).toBeNull()
  })

  it('counts the settled pill flags reaching +20% above the 8:00 PM price against the others up 40%', () => {
    const big = { sharesOut: 40_000_000 }
    const settled: FlagResult[] = [
      e({ high8pm: 2.88 }), // exactly +20%
      e({ high8pm: 3.6 }),
      e({ high8pm: 2.5, highChange: 0.9 }), // the hit is from the 8:00 PM price, never the flag price
      e({ ...big, high8pm: 3 }),
      e({ ...big, high8pm: 2.4 }),
      e({ ...big, high8pm: 2.6 }),
      e({ ...big, high8pm: 2.1 }),
      e({ high8pm: null, highChange: 0.9 }), // no high after 8:00 PM: on neither side
      e({ ...big, high8pm: null }),
      e({ price8pm: 1.2, high8pm: 3 }), // under +40% at 8:00 PM
      e({ sharesOut: null, rsplit60: null, high8pm: 3 }), // neither reading
    ]
    expect(eightPmRecordOf(settled)).toEqual({ with: 3, withUp20: 2, others: 4, othersUp20: 1 })
    expect(eightPmRecordLine(eightPmRecordOf(settled))).toBe('8 PM: 2 of 3 reached +20% above the 8:00 PM price; others up 40%: 1 of 4')
    expect(eightPmRecordLine(eightPmRecordOf([]))).toBe('8 PM: none settled yet')
    expect(eightPmRecordLine(eightPmRecordOf([e({ high8pm: null })]))).toBe('8 PM: none settled yet')
  })
})

describe('Pre-market +30% and the day from the open (2026-12-29)', () => {
  /** A settled flag closed at US$1.00, at US$1.34 at 9:25 AM; its day opened at US$1.25, high in the 10:10 AM bar. */
  const s = (over: Partial<FlagRow> = {}): FlagRow =>
    row({
      base: 1,
      status: 'settled',
      highChange: 0.2,
      endChange: 0.1,
      end925: 1.34,
      dayOpen: 1.25,
      dayHigh: 1.765,
      dayHighAt: iso('2026-12-08', '10:15'),
      dayClose: 1.1,
      ...over,
    })
  const price = (change: number, over: object = {}): FlagNow => ({ kind: 'price', price: 1, change, ...over })

  it('pins the numbers and the copy of the design', () => {
    expect([PRE_OPEN_MIN, PRE_OPEN_FROM]).toEqual([0.3, 540])
    expect(PRE_OPEN_LABEL).toBe('Pre-market +30%')
    expect(PRE_OPEN_LINE).toBe(
      'Pre-market +30%: the last trade before the open was 30% or more above the 4:00 PM close (live from 9:00 AM New York time, then fixed at the 9:25 AM price). On a year of nights (Dec 2025 to Dec 2026, 8,278 flags), 40% of such flags reached +20% above the 9:30 AM open that day, against 17% of the others; they were ahead in each of the five quarters (30% to 47%, against 13% to 18%). Their typical close was 8% under the open, against 1% under for the others. Past days, not a forecast.',
    )
    expect(FLAGS_NOTES[5]).toBe(
      'The Pre-market +30% pill marks a flag whose last trade before the open was 30% or more over the 4:00 PM close: live from 9:00 AM New York time, then fixed at the 9:25 AM price once the flag is settled. Between the 9:30 AM open and the 9:51 AM settle it is not shown. "From the open" is the regular session’s high and close over its 9:30 AM open, stored after the close. It is a mark, not a pick: in the test such flags ran higher from the open and also closed lower.',
    )
  })

  it('reads the stored 9:25 AM price over the close, only once settled', () => {
    expect(preOpenStored(s())).toBeCloseTo(0.34, 10)
    expect(preOpenStored(s({ end925: 0.9 }))).toBeCloseTo(-0.1, 10)
    for (const status of ['open', 'void', 'no_price'] as const) expect(preOpenStored(s({ status }))).toBeNull()
    expect(preOpenStored(s({ end925: null }))).toBeNull()
    expect(preOpenStored(s({ base: 0 }))).toBeNull()
  })

  it('marks +30% exactly, not +29.99%, and never without a reading', () => {
    expect(isPreOpen(0.3)).toBe(true)
    expect(isPreOpen(preOpenStored(s({ base: 1.1, end925: 1.43 })))).toBe(true) // exactly +30%, a hair off in floating point
    expect(isPreOpen(1.3 / 1 - 1)).toBe(true)
    expect(isPreOpen(0.2999)).toBe(false)
    expect(isPreOpen(null)).toBe(false)
  })

  it('reads the latest trade over the close from Price now, from 9:00 to before 9:30 AM on the result day only', () => {
    const flag = { listedMove: 0.136 }
    const live = (at: string, cell: FlagNow = price(0.2)) => preOpenLive(flag, cell, at, '2026-12-08')
    for (const at of ['09:00', '09:29']) expect(live(iso('2026-12-08', at))).toBeCloseTo(1.2 * 1.136 - 1, 10)
    for (const at of ['04:00', '08:59', '09:30', '10:00', '21:10']) expect(live(iso('2026-12-08', at))).toBeNull()
    expect(live(iso('2026-12-07', '21:10'))).toBeNull() // the night before
    expect(live(iso('2026-12-07', '09:10'))).toBeNull() // the same clock on another day
    // New York's clock in summer too: 9:00 AM is 13:00 UTC
    expect(preOpenLive(flag, price(0.2), '2026-07-07T13:00:00Z', '2026-07-07')).not.toBeNull()
    expect(preOpenLive(flag, price(0.2), '2026-07-07T12:59:00Z', '2026-07-07')).toBeNull()
  })

  it('never reads an overnight trade or a cell without a price', () => {
    const at = iso('2026-12-08', '09:10')
    expect(preOpenLive({ listedMove: 0.5 }, price(0.2, { overnightAt: iso('2026-12-08', '03:50') }), at, '2026-12-08')).toBeNull()
    for (const kind of ['blank', 'wait', 'over', 'none', 'no_trade'] as const)
      expect(preOpenLive({ listedMove: 0.5 }, { kind }, at, '2026-12-08')).toBeNull()
  })

  it('stays over the close as a split left it (JEM, 2026-12-29)', () => {
    // closed at US$0.2476, flagged at US$0.3354; a 1-for-20 reverse split that morning; US$5.88 is +18.7% over US$4.952
    const flagged = row({ night: '2026-12-28', listedAt: iso('2026-12-28', '17:31'), listedPrice: 0.3354, base: 0.2476, listedMove: 0.3354 / 0.2476 - 1 })
    const at = iso('2026-12-29', '09:06')
    const split = { day: '2026-12-29', numerator: 1, denominator: 20 }
    const cell = flagNow(flagged, { price: 5.88, dayHigh: null, open: null, at: iso('2026-12-29', '09:05'), split }, { asked: true, updates: 'minute', answeredAt: Date.parse(at) })
    expect(cell).toMatchObject({ kind: 'price', split: '1-for-20' })
    const move = preOpenLive(flagged, cell, at, '2026-12-29')
    expect(move).toBeCloseTo(5.88 / (0.2476 * 20) - 1, 10)
    expect(isPreOpen(move)).toBe(false)
  })

  it('says the stored reading in one line', () => {
    expect(preOpenResultLine(0.34)).toBe('9:25 AM +34.0% from the close')
    expect(preOpenResultLine(-0.051)).toBe('9:25 AM −5.1% from the close')
  })

  it("reads the day's result from the open, with the start of the high's five-minute bar as its time", () => {
    const day = dayResult(s())
    expect(day?.high).toBeCloseTo(0.412, 10)
    expect(day?.close).toBeCloseTo(-0.12, 10)
    expect(day?.highAt).toBe(iso('2026-12-08', '10:15'))
    expect(dayResultLine(s())).toBe('From the open: high +41.2% at 10:10 AM · close −12.0%')
    expect(dayResultLine(s({ dayHighAt: null }))).toBe('From the open: high +41.2% · close −12.0%')
    for (const over of [{ dayOpen: 0 }, { dayOpen: null }, { dayHigh: null }, { dayClose: null }]) {
      expect(dayResult(s(over))).toBeNull()
      expect(dayResultLine(s(over))).toBeNull()
    }
  })

  it('counts the marked flags reaching +20% above the open against the others', () => {
    const settled: FlagResult[] = [
      s({ dayHigh: 1.5 }), // exactly +20%
      s({ dayHigh: 1.49 }),
      s({ end925: 1.3, dayHigh: 2 }), // exactly +30% before the open
      s({ end925: 1.29, dayHigh: 1.6 }),
      s({ end925: 0.9, dayHigh: 1.3, highChange: 0.9 }), // from the open, never from the flag price
      s({ end925: null, dayHigh: 2 }), // no reading: on neither side
      s({ dayOpen: null, dayHigh: null, dayClose: null }), // no day result: on neither side
      s({ end925: 1.1, dayOpen: null }),
    ]
    expect(preOpenRecordOf(settled)).toEqual({ pill: { hit: 2, of: 3 }, others: { hit: 1, of: 2 } })
    expect(preOpenRecordLine(preOpenRecordOf(settled))).toBe(
      'Pre-market +30%: 2 of 3 reached +20% above the open that day; the others, 1 of 2.',
    )
    expect(preOpenRecordLine({ pill: { hit: 12, of: 31 }, others: { hit: 400, of: 2_500 } })).toBe(
      'Pre-market +30%: 12 of 31 reached +20% above the open that day; the others, 400 of 2,500.',
    )
    expect(preOpenRecordLine(preOpenRecordOf([]))).toBe('Pre-market +30%: no day result stored yet.')
    expect(preOpenRecordLine(preOpenRecordOf([s({ dayOpen: null })]))).toBe('Pre-market +30%: no day result stored yet.')
  })

  it('knows a missing day column (0048 not applied), and only that', () => {
    for (const c of ['day_open', 'day_high', 'day_high_at', 'day_close'])
      expect(isMissingDay({ code: '42703', message: `column afterhours_flags.${c} does not exist` })).toBe(true)
    expect(isMissingDay({ code: '42703', message: 'column afterhours_flags.high_8pm does not exist' })).toBe(false)
    expect(isMissingDay({ code: '42703', message: 'column afterhours_flag_nights.result_day does not exist' })).toBe(false)
    expect(isMissingDay({ code: '42501', message: 'permission denied for day_open' })).toBe(false)
    expect(isMissingDay(null)).toBe(false)
  })
})

describe('the check after 20 nights', () => {
  const FIRST = '2026-11-02'

  /** `n` counted nights from Mon Nov 2 (all EST): settled, first check at 4:05 PM New York. */
  const counted = (n: number, over: (i: number) => Partial<FlagNight> = () => ({})): FlagNight[] =>
    Array.from({ length: n }, (_, i) => {
      const day = addDays(FIRST, i)
      return night({
        night: day,
        resultDay: addDays(day, 1),
        firstCutoff: iso(day, '16:05'),
        settledAt: `${addDays(day, 1)}T14:51:00Z`,
        ...over(i),
      })
    })

  /** `count` settled flags on the first night, each with the given high and dollars. */
  const flags = (count: number, highChange: number, dollarsByFlag: number | null, night = FIRST): FlagResult[] =>
    Array.from({ length: count }, () => ({ night, highChange, endChange: -0.1, dollarsByFlag, listedPrice: 1, sipListedPrice: null, pullback: null, ahRange: null, ...NO_EIGHT }))

  it('counts 7 of 20 until 20 counted nights are settled', () => {
    const check = flagCheckOf(counted(7), flags(5, 0.3, 200_000))
    expect(check).toEqual({ kind: 'counting', done: 7 })
    expect(flagCheckLine(check)).toBe('Check after 20 nights: 7 of 20 so far')
  })

  it('leaves out a night whose first check was at 4:36 PM, and one not settled', () => {
    const nights = counted(21, (i) => {
      if (i === 3) return { firstCutoff: iso(addDays(FIRST, i), '16:36') }
      if (i === 20) return { settledAt: null }
      return {}
    })
    expect(flagCheckOf(nights, flags(5, 0.3, 200_000))).toEqual({ kind: 'counting', done: 19 })
    // 4:35 PM is in time; a first check the next morning is not on the night's day
    const edge = counted(20, (i) => (i === 0 ? { firstCutoff: iso(FIRST, '16:35') } : {}))
    expect(flagCheckOf(edge, []).kind).not.toBe('counting')
    const morning = counted(20, (i) => (i === 0 ? { firstCutoff: iso(addDays(FIRST, 1), '04:05') } : {}))
    expect(flagCheckOf(morning, [])).toEqual({ kind: 'counting', done: 19 })
  })

  it('passes at exactly 20% of not-thin flags when the thin share is lower', () => {
    const settled = [...flags(1, 0.2, 100_000), ...flags(4, 0.1, 500_000), ...flags(5, 0.1, 50_000)]
    expect(flagCheckOf(counted(20), settled)).toEqual({
      kind: 'passed',
      flags: 10,
      notThin: { hit: 1, of: 5 },
      thin: { hit: 0, of: 5 },
      apart: { hit: 0, of: 0 },
    })
  })

  it('fails at 19%, and when the thin share is as high', () => {
    const at19 = [...flags(19, 0.3, 200_000), ...flags(81, 0.1, 200_000)]
    expect(flagCheckOf(counted(20), at19)).toMatchObject({ kind: 'failed', notThin: { hit: 19, of: 100 }, thin: { hit: 0, of: 0 } })
    const asHigh = [...flags(1, 0.3, 200_000), ...flags(4, 0.1, 200_000), ...flags(1, 0.3, 10_000), ...flags(4, 0.1, 10_000)]
    expect(flagCheckOf(counted(20), asHigh)).toMatchObject({ kind: 'failed', notThin: { hit: 1, of: 5 }, thin: { hit: 1, of: 5 } })
  })

  it('passes without any thin flag on the bar alone', () => {
    const settled = [...flags(1, 0.25, 200_000), ...flags(4, 0.1, 200_000)]
    expect(flagCheckOf(counted(20), settled)).toMatchObject({ kind: 'passed', notThin: { hit: 1, of: 5 }, thin: { hit: 0, of: 0 } })
  })

  it('fails when no flag had its dollars read', () => {
    expect(flagCheckOf(counted(20), flags(5, 0.6, null))).toMatchObject({
      kind: 'failed',
      notThin: { hit: 0, of: 0 },
      thin: { hit: 0, of: 0 },
    })
  })

  it('counts prices more than 2% apart', () => {
    const at = (listedPrice: number, sipListedPrice: number | null): FlagResult => ({
      night: FIRST,
      highChange: 0.3,
      endChange: 0,
      dollarsByFlag: 200_000,
      listedPrice,
      sipListedPrice,
      pullback: null,
      ahRange: null,
      ...NO_EIGHT,
    })
    const check = flagCheckOf(counted(20), [at(1.021, 1.0), at(1.02, 1.0), at(0.979, 1.0), at(1.5, null)])
    expect(check).toMatchObject({ kind: 'passed', apart: { hit: 2, of: 3 } })
  })

  it('ignores the 21st night', () => {
    const last = addDays(FIRST, 20)
    const settled = [...flags(1, 0.3, 200_000), ...flags(4, 0.1, 200_000), ...flags(10, 0.1, 200_000, last)]
    expect(flagCheckOf(counted(21), settled)).toMatchObject({ kind: 'passed', notThin: { hit: 1, of: 5 } })
    // in any order given
    expect(flagCheckOf(counted(21).reverse(), settled)).toMatchObject({ kind: 'passed', notThin: { hit: 1, of: 5 } })
  })

  it('says the outcome in one line', () => {
    const shares = { flags: 680, notThin: { hit: 130, of: 480 }, thin: { hit: 24, of: 200 }, apart: { hit: 14, of: 650 } }
    expect(flagCheckLine({ kind: 'passed', ...shares })).toBe(
      'Passed after 20 nights: 27.1% of the flags that were not thin reached +20% from the flag price (130 of 480; the bar was 20%), thin 12.0% (24 of 200). Flag price and consolidated price were more than 2% apart on 14 of 650. Past days, not a forecast.',
    )
    expect(flagCheckLine({ kind: 'failed', ...shares })).toBe(
      'Failed after 20 nights: 27.1% of the flags that were not thin reached +20% from the flag price (130 of 480; the bar was 20%), thin 12.0% (24 of 200). Flag price and consolidated price were more than 2% apart on 14 of 650. The list is under review. Past days, not a forecast.',
    )
  })

  it('says so when no flag was thin, none had its dollars read, or no consolidated price was read', () => {
    const none = { hit: 0, of: 0 }
    expect(flagCheckLine({ kind: 'passed', flags: 5, notThin: { hit: 1, of: 5 }, thin: none, apart: none })).toBe(
      'Passed after 20 nights: 20.0% of the flags that were not thin reached +20% from the flag price (1 of 5; the bar was 20%), no thin flags. No consolidated price was read. Past days, not a forecast.',
    )
    expect(flagCheckLine({ kind: 'failed', flags: 5, notThin: none, thin: none, apart: none })).toBe(
      'Failed after 20 nights: no flag had its dollars read. No consolidated price was read. The list is under review. Past days, not a forecast.',
    )
  })

  it('names the real reason when every flag was thin, or none was settled', () => {
    // Alpaca answered but had no consolidated bars: every flag stored at US$0, so every flag is thin
    const allThin = flagCheckOf(counted(20), flags(5, 0.3, 0))
    expect(allThin).toEqual({ kind: 'failed', flags: 5, notThin: { hit: 0, of: 0 }, thin: { hit: 5, of: 5 }, apart: { hit: 0, of: 0 } })
    expect(flagCheckLine(allThin)).toBe(
      'Failed after 20 nights: no flag that was not thin, thin 100.0% (5 of 5). No consolidated price was read. The list is under review. Past days, not a forecast.',
    )
    // 20 counted nights without a settled flag
    const unsettled = flagCheckOf(counted(20), [])
    expect(unsettled).toMatchObject({ kind: 'failed', flags: 0 })
    expect(flagCheckLine(unsettled)).toBe(
      'Failed after 20 nights: no flag was settled. No consolidated price was read. The list is under review. Past days, not a forecast.',
    )
    // dollars never read, flags settled
    expect(flagCheckLine(flagCheckOf(counted(20), flags(5, 0.3, null)))).toMatch(/^Failed after 20 nights: no flag had its dollars read\. /)
    for (const check of [allThin, unsettled]) expect(flagCheckLine(check)).not.toMatch(/\b(buy|sell|should|will)\b/i)
  })
})

describe('missing tables', () => {
  it("knows the flags' missing tables, and only those", () => {
    expect(isMissingFlags({ code: 'PGRST205', message: "Could not find the table 'public.afterhours_flag_nights'" })).toBe(true)
    expect(isMissingFlags({ code: '42P01', message: 'relation "afterhours_flags" does not exist' })).toBe(true)
    expect(isMissingFlags({ code: '42501', message: 'permission denied for table afterhours_flags' })).toBe(false)
    expect(isMissingFlags({ code: 'PGRST205', message: "Could not find the table 'public.afterhours_forecast_days'" })).toBe(false)
    expect(isMissingFlags(null)).toBe(false)
    expect(isMissingFlags('afterhours_flags')).toBe(false)
  })
})
