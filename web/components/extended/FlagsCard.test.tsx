import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FlagsCard } from './FlagsCard'
import { FlagsNewest, answeredSymbols, askFlags, flagNowOf, flagsUpdates, linePieces, type FlagsAnswer } from './FlagsList'
import {
  EIGHT_PM_LINE,
  FLAGS_EMPTY_LINE,
  FLAGS_LINE,
  FLAGS_NONE_LINE,
  FLAGS_NOTES,
  FLAGS_PARTIAL_LINE,
  FLAGS_RECORD_LINE,
  FLAGS_STUDY_LINES,
  FLAGS_STUDY_TITLE,
  FLAGS_TITLE,
  FLAG_WIDE_RANGE_LINE,
  PRE_OPEN_LINE,
  PULLED_BACK_LINE,
  flagCheckLine,
  flagCheckOf,
  flagsFootLine,
  type FlagNight,
  type FlagResult,
  type FlagRow,
  type FlagsData,
} from '@/lib/afterhours-flags'
import { addDays } from '@/lib/dates'
import { askedSymbols, type NowQuote, type NowResult } from '@/lib/spikes-now'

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
  end925: null,
  dayOpen: null,
  dayHigh: null,
  dayHighAt: null,
  dayClose: null,
  ...over,
})

/** A settled flag as the record reads it. */
const result = (over: Partial<FlagResult> = {}): FlagResult => ({
  night: '2026-12-07',
  listedPrice: 1.42,
  sipListedPrice: null,
  dollarsByFlag: 310_000,
  highChange: 0.25,
  endChange: -0.05,
  pullback: null,
  ahRange: null,
  metAt: '2026-12-07T21:35:00Z',
  base: 1.25,
  price8pm: null,
  sharesOut: null,
  rsplit60: null,
  high8pm: null,
  end925: null,
  dayOpen: null,
  dayHigh: null,
  dayHighAt: null,
  dayClose: null,
  ...over,
})

const refresh = async (): Promise<NowResult> => ({ ok: true, message: 'Live prices for 0 of 0.', quotes: {}, at: 0, updates: null, next: null })

const data = (over: Partial<FlagsData> = {}): FlagsData => ({
  nights: [{ night: night(), rows: [row()] }],
  settled: [],
  allNights: [night()],
  ...over,
})

/** The text of markup, tags dropped, entities read. */
const text = (html: string): string =>
  html.replace(/<[^>]+>/g, '').replaceAll('&#x27;', "'").replaceAll('&quot;', '"').replaceAll('&amp;', '&')

/** Each table row's markup, in order. */
const rowsOf = (html: string): string[] => html.split('data-testid="fl-row"').slice(1)

/** A row's cell markup by its test id. */
const cellOf = (rowHtml: string, testId: string): string => rowHtml.match(new RegExp(`data-testid="${testId}"[^>]*>(.*?)</td>`))?.[1] ?? ''

/** The first table's column heads, in order. */
const heads = (html: string): string[] =>
  [...html.split('</thead>')[0].matchAll(/<th[^>]*>(.*?)<\/th>/g)].map((m) => text(m[1]))

/** A record row's text by its test id. */
const recordText = (html: string, testId: string): string =>
  text(html.match(new RegExp(`<tr[^>]*data-testid="${testId}"[^>]*>(.*?)</tr>`))?.[1] ?? '')

/** An element's text by its test id (a p, a div or a span). */
const lineOf = (html: string, testId: string): string =>
  text(html.match(new RegExp(`data-testid="${testId}"[^>]*>(.*?)</(p|div|span)>`))?.[1] ?? '')

/** Each fold's summary text, in order. */
const summaries = (html: string): string[] => [...html.matchAll(/<summary>(.*?)<\/summary>/g)].map((m) => text(m[1]))

describe('FlagsCard', () => {
  it('before the first night says when the list starts, with no table', () => {
    const html = renderToStaticMarkup(<FlagsCard data={{ nights: [], settled: [], allNights: [] }} />)
    expect(html).toContain(FLAGS_EMPTY_LINE)
    expect(html).not.toContain('<table')
    expect(html).toContain('data-testid="fl-card"')
    expect(html).toContain(`>${FLAGS_TITLE}</h2>`)
    expect(html).toContain('data-testid="fl-empty"')
    expect(html).not.toContain('Notes')
    expect(html).not.toContain('Record')
  })

  it('lists every flag in the order given, thin ones dimmed and never hidden', () => {
    const rows = [row({ symbol: 'ZF3', dollarsByFlag: null }), row({ symbol: 'ZF2', dollarsByFlag: 42_000 }), row({ symbol: 'ZF1', dollarsByFlag: 310_000 })]
    const html = renderToStaticMarkup(<FlagsCard data={{ nights: [{ night: night(), rows }], settled: [], allNights: [night()] }} />)
    expect([...html.matchAll(/class="sym"[^>]*>(\w+)</g)].map((m) => m[1])).toEqual(['ZF3', 'ZF2', 'ZF1'])
    expect(html.match(/data-testid="fl-row"/g)).toHaveLength(3)
    expect(html.match(/fl-thin/g)).toHaveLength(1)
    // read as text: the record line's quotes ("All flags") are escaped in the markup
    for (const t of ['checking', 'thin · US$42K', 'US$310K', 'US$1.42', '+13.6%', '4:36 PM', FLAGS_LINE, FLAGS_RECORD_LINE]) expect(text(html)).toContain(t)
    expect(html).not.toContain('vs close')
    expect(html).toContain('Night of Monday, Dec 7 · last check')
    expect(html).not.toContain('Price now') // no refresh action given
    // the thin row is the second, by its class
    expect(rowsOf(html).map((r) => r.includes('fl-thin'))).toEqual([false, true, false])
    expect(html).toMatch(/<h2 id="fl-h">After-hours flags<\/h2>/)
    expect(lineOf(html, 'fl-head')).toBe('Night of Monday, Dec 7 · last check 6:41 PM · 3 flags')
    expect(heads(html)).toEqual(['Stock', 'Up at flag', 'Flagged', 'Flag price', 'Traded by flag', 'Result (after 9:30 AM)'])
    const [first] = rowsOf(html)
    expect(text(cellOf(first, 'fl-up'))).toBe('Up at flag+13.6%')
    expect(text(cellOf(first, 'fl-at'))).toBe('Flagged4:36 PM')
    expect(text(cellOf(first, 'fl-flag'))).toBe('Flag priceUS$1.42')
    expect(text(cellOf(first, 'fl-traded'))).toBe('Traded by flagchecking')
    expect(text(cellOf(first, 'fl-result'))).toBe('Result (after 9:30 AM)—')
    expect(lineOf(html, 'fl-foot')).toBe(flagsFootLine(night()))
    expect(html).toContain('Zf One Corp')
    expect(html).not.toContain('data-testid="fl-partial"')
    // display only: a sort, with no rank column and no orders
    expect(html).not.toMatch(/\b(buy|sell|should|will)\b/i)
    expect(html).not.toContain('ch-rk')
  })

  it('shows what the test year showed in its own box above the newest night\'s list, once', () => {
    const rows = [row({ symbol: 'ZF1' })]
    const earlier = night({ night: '2026-12-04', resultDay: '2026-12-07' })
    const html = renderToStaticMarkup(<FlagsCard data={data({ nights: [{ night: night(), rows }, { night: earlier, rows }], allNights: [night(), earlier] })} />)
    expect(html.match(/data-testid="fl-study"/g)).toHaveLength(1)
    const box = html.indexOf('data-testid="fl-study"')
    expect(box).toBeGreaterThan(html.indexOf('data-testid="fl-line"'))
    expect(box).toBeLessThan(html.indexOf('<table'))
    expect(html).toMatch(new RegExp(`<h3 id="fl-study-h">${FLAGS_STUDY_TITLE}</h3>`))
    for (const line of FLAGS_STUDY_LINES) expect(text(html)).toContain(line)
    // with no flag yet the box is still there
    const none = renderToStaticMarkup(<FlagsCard data={data({ nights: [{ night: night(), rows: [] }] })} />)
    expect(none).toContain('data-testid="fl-study"')
  })

  it('says "not checked" on a night without the dollars read', () => {
    const html = renderToStaticMarkup(<FlagsCard data={data({ nights: [{ night: night({ alpaca: false }), rows: [row()] }] })} />)
    expect(text(cellOf(rowsOf(html)[0], 'fl-traded'))).toBe('Traded by flagnot checked')
  })

  it('adds Price now and Refresh while a flag is open and a refresh action is given; never once all are settled', () => {
    const open = [row({ symbol: 'ZF2' }), row({ status: 'settled', highChange: 0.3, endChange: 0.01 })]
    const html = renderToStaticMarkup(<FlagsCard data={data({ nights: [{ night: night(), rows: open }] })} refresh={refresh} />)
    expect(heads(html)).toEqual(['Stock', 'Up at flag', 'Flagged', 'Flag price', 'Traded by flag', 'Price now', 'Result (after 9:30 AM)'])
    expect(html).toContain('ch-live')
    expect(html).toContain('Refresh live prices')
    expect(html.match(/data-testid="fl-now"/g)).toHaveLength(2)
    // nothing asked before the first answer: the cells are empty, never "No live price"
    for (const r of rowsOf(html)) expect(text(cellOf(r, 'fl-now'))).toBe('Price now')
    expect(html).not.toContain('No live price')
    expect(html).not.toContain('data-testid="fl-now-status"')

    const settled = [row({ status: 'settled', highChange: 0.3, endChange: 0.01 }), row({ symbol: 'ZF2', status: 'void' })]
    const done = renderToStaticMarkup(<FlagsCard data={data({ nights: [{ night: night(), rows: settled }] })} refresh={refresh} />)
    expect(done).not.toContain('Price now')
    expect(done).not.toContain('Refresh')
    expect(done).not.toContain('ch-live')
    expect(done).not.toContain('data-testid="fl-now"')
  })

  it('shows a settled night: High and 9:25 from the flag price, "split, not counted" and "No price"', () => {
    const rows = [
      row({ symbol: 'ZA', status: 'settled', highChange: 0.312, highAt: '2026-12-08T12:06:00Z', endChange: -0.08, dollarsByFlag: 310_000 }),
      row({ symbol: 'ZB', status: 'settled', highChange: -0.02, endChange: 0.041, dollarsByFlag: 42_000 }),
      row({ symbol: 'ZC', status: 'void' }),
      row({ symbol: 'ZD', status: 'no_price' }),
      row({ symbol: 'ZE' }),
    ]
    const html = renderToStaticMarkup(<FlagsCard data={data({ nights: [{ night: night(), rows }] })} />)
    expect(rowsOf(html).map((r) => text(cellOf(r, 'fl-result')))).toEqual([
      'Result (after 9:30 AM)High +31.2% at 7:05 AM · 9:25 −8.0%from US$1.42 at 4:36 PM',
      'Result (after 9:30 AM)High −2.0% · 9:25 +4.1%from US$1.42 at 4:36 PM',
      'Result (after 9:30 AM)split, not counted',
      'Result (after 9:30 AM)No price',
      'Result (after 9:30 AM)—',
    ])
    // toned by the 9:25 AM change from the flag price
    const [a, b] = rowsOf(html)
    expect(cellOf(a, 'fl-result')).toContain('loss')
    expect(cellOf(b, 'fl-result')).toContain('gain')
  })

  it('says no stock has met the rule on a night with no flag, and marks a partial night', () => {
    const html = renderToStaticMarkup(<FlagsCard data={data({ nights: [{ night: night({ partial: true }), rows: [] }] })} refresh={refresh} />)
    expect(lineOf(html, 'fl-none')).toBe(FLAGS_NONE_LINE)
    expect(lineOf(html, 'fl-partial')).toBe(FLAGS_PARTIAL_LINE)
    expect(lineOf(html, 'fl-head')).toBe('Night of Monday, Dec 7 · last check 6:41 PM · 0 flags')
    expect(html).not.toContain('data-testid="fl-row"')
    expect(html).not.toContain('dt-scroll')
    expect(html).not.toContain('Refresh')
    expect(lineOf(html, 'fl-foot')).toBe(flagsFootLine(night({ partial: true })))
  })

  it('keeps the record of all, not-thin and thin flags, and "Nothing settled yet" without any', () => {
    const settled = [
      result({ night: '2026-12-04', dollarsByFlag: 310_000, highChange: 0.25, endChange: -0.05 }),
      result({ dollarsByFlag: 42_000, highChange: 0.6, endChange: 0.1 }),
      result({ dollarsByFlag: null, highChange: 0.05, endChange: -0.1 }),
    ]
    const html = renderToStaticMarkup(<FlagsCard data={data({ settled })} />)
    expect(html).toContain('data-testid="fl-record"')
    expect(html).toContain('class="ch-rec xf-rec"')
    expect(lineOf(html, 'fl-record-label')).toBe('since Dec 4 · 2 nights')
    expect(recordText(html, 'fl-record-all')).toBe(
      'All flagsFlags3Reached +20%2 of 3Reached +50%1 of 3Median high+25.0%Median 9:25−5.0%',
    )
    expect(recordText(html, 'fl-record-notthin')).toBe(
      'Not thinFlags1Reached +20%1 of 1Reached +50%0 of 1Median high+25.0%Median 9:25−5.0%',
    )
    expect(recordText(html, 'fl-record-thin')).toBe('ThinFlags1Reached +20%1 of 1Reached +50%1 of 1Median high+60.0%Median 9:25+10.0%')
    expect(lineOf(html, 'fl-record-line')).toBe(FLAGS_RECORD_LINE)
    // the group column's hidden head names the groups, not a second "Flags"
    expect(heads(html.split('data-testid="fl-record"')[1])).toEqual(['Group', 'Flags', 'Reached +20%', 'Reached +50%', 'Median high', 'Median 9:25'])

    const none = renderToStaticMarkup(<FlagsCard data={data()} />)
    for (const id of ['fl-record-all', 'fl-record-notthin', 'fl-record-thin']) expect(recordText(none, id)).toMatch(/Nothing settled yet$/)
    expect(lineOf(none, 'fl-record-label')).toBe('no night settled yet')
  })

  it('shows the check: counting, passed, failed', () => {
    const counting = renderToStaticMarkup(<FlagsCard data={data()} />)
    expect(lineOf(counting, 'fl-check')).toBe('Check after 20 nights: 0 of 20 so far')

    const days = Array.from({ length: 20 }, (_, i) => addDays('2026-12-01', i))
    const allNights = days.map((d) => night({ night: d, resultDay: addDays(d, 1), firstCutoff: iso(d, '16:05'), settledAt: iso(addDays(d, 1), '09:51') }))
    const passing = [
      result({ night: days[0], dollarsByFlag: 310_000, highChange: 0.3 }),
      result({ night: days[1], dollarsByFlag: 200_000, highChange: 0.05 }),
      result({ night: days[2], dollarsByFlag: 42_000, highChange: 0.1 }),
    ]
    const passed = renderToStaticMarkup(<FlagsCard data={data({ allNights, settled: passing })} />)
    expect(lineOf(passed, 'fl-check')).toBe(flagCheckLine(flagCheckOf(allNights, passing)))
    expect(lineOf(passed, 'fl-check')).toMatch(/^Passed after 20 nights: /)

    const failing = passing.map((r) => ({ ...r, highChange: 0.05 }))
    const failed = renderToStaticMarkup(<FlagsCard data={data({ allNights, settled: failing })} />)
    expect(lineOf(failed, 'fl-check')).toBe(flagCheckLine(flagCheckOf(allNights, failing)))
    expect(lineOf(failed, 'fl-check')).toMatch(/^Failed after 20 nights: .*The list is under review\./)
  })

  it('folds the 6 nights before the newest with their tallies, and the notes', () => {
    const days = ['2026-12-07', '2026-12-04', '2026-12-03', '2026-12-02', '2026-12-01', '2026-11-30', '2026-11-27', '2026-11-26']
    const settledRows = (day: string) => [
      row({ night: day, symbol: 'ZA', status: 'settled', highChange: 0.25, endChange: -0.05 }),
      row({ night: day, symbol: 'ZB', status: 'settled', highChange: 0.05, endChange: -0.1 }),
      row({ night: day, symbol: 'ZC', status: 'void' }),
    ]
    const nights = days.map((day, i) => {
      const n = night({ night: day, resultDay: addDays(day, 1), settledAt: i === 2 ? null : iso(addDays(day, 1), '09:51') })
      const rows = i === 3 ? [] : i === 2 ? [row({ night: day })] : settledRows(day)
      return { night: n, rows }
    })
    const html = renderToStaticMarkup(<FlagsCard data={data({ nights })} refresh={refresh} />)
    expect(html.match(/data-testid="fl-earlier"/g)).toHaveLength(6)
    const folds = summaries(html).slice(0, 6)
    expect(folds).toEqual([
      'Friday, Dec 42 flags · 1 reached +20%',
      'Thursday, Dec 3Not settled yet',
      'Wednesday, Dec 2No flags',
      'Tuesday, Dec 12 flags · 1 reached +20%',
      'Monday, Nov 302 flags · 1 reached +20%',
      'Friday, Nov 272 flags · 1 reached +20%',
    ])
    expect(html).not.toContain('Thursday, Nov 26')
    // open, the same table without Price now, and its foot line
    const fold = html.split('data-testid="fl-earlier"')[1]
    expect(fold).toContain('data-testid="fl-row"')
    expect(fold).not.toContain('Price now')
    expect(fold).toContain(flagsFootLine(nights[1].night))
    // the notes, folded
    const notes = html.split('data-testid="fl-notes"')[1]
    expect(notes).toContain('<details')
    for (const note of FLAGS_NOTES) expect(text(notes)).toContain(note)
  })

  it('prices only the first 60 of 75 flags as shown: the rest have an empty Price now', () => {
    const rows = Array.from({ length: 75 }, (_, i) => row({ symbol: `ZN${75 - i}` }))
    const html = renderToStaticMarkup(<FlagsNewest night={night()} rows={rows} refresh={refresh} />)
    expect(rowsOf(html)).toHaveLength(75)
    const cells = rowsOf(html).map((r) => text(cellOf(r, 'fl-now')))
    expect(cells).toHaveLength(75)
    expect(cells.every((c) => c === 'Price now')).toBe(true)
    expect(html).not.toContain('No live price')
  })
})

describe('Price now on a page left open', () => {
  /** A made-up quote: the latest trade at 4:39 PM New York. */
  const quote = (price: number): NowQuote => ({ price, dayHigh: null, open: null, at: iso('2026-12-07', '16:39') })
  /** An answer at 4:40 PM New York (after ZF1's 4:36 PM listing), every minute, asked for `asked`. */
  const answer = (over: Partial<FlagsAnswer> = {}): FlagsAnswer => ({
    ok: true,
    message: 'Live prices for 1 of 1, pre- and after-hours included.',
    quotes: {},
    at: Date.parse(iso('2026-12-07', '16:40')),
    updates: 'minute',
    next: 60_000,
    asked: ['ZF1'],
    ...over,
  })

  it('asks for the night and its result day, and carries the symbols asked with the answer: the first 60 as shown', async () => {
    const calls: [string[], string, string][] = []
    const action = async (symbols: string[], n: string, d: string): Promise<NowResult> => {
      calls.push([symbols, n, d])
      return { ok: true, message: 'ok', quotes: {}, at: 0, updates: 'minute', next: 60_000 }
    }
    const symbols = Array.from({ length: 75 }, (_, i) => `ZN${75 - i}`)
    const got: FlagsAnswer = await askFlags(action, night())(symbols, '2026-12-07')
    expect(calls).toEqual([[symbols, '2026-12-07', '2026-12-08']])
    expect(got.asked).toEqual(askedSymbols(symbols))
    expect(got.asked).toHaveLength(60)
    expect(got.message).toBe('ok')
  })

  it('covers only the symbols the last answer was asked for; a failed answer made on the page, those with a price', () => {
    expect([...answeredSymbols(null)]).toEqual([])
    expect([...answeredSymbols(answer({ asked: ['ZF1', 'ZF2'] }))]).toEqual(['ZF1', 'ZF2'])
    const failed: FlagsAnswer = { ok: false, message: 'Live prices could not load.', quotes: { ZF2: quote(1.5) }, at: 0, updates: 'minute', next: 60_000 }
    expect([...answeredSymbols(failed)]).toEqual(['ZF2'])
  })

  it('leaves a flag the last answer did not cover empty, never "No live price", though it was listed before the answer', () => {
    // ZNEW: listed at 4:36 PM (the build's start), stored after the 4:40 PM answer, brought in by the re-read
    const fresh = row({ symbol: 'ZNEW' })
    expect(Date.parse(fresh.listedAt)).toBeLessThan(answer().at)
    expect(flagNowOf(fresh, answer())).toEqual({ kind: 'blank' })
    // a covered flag Yahoo didn't price reads "No live price"; one it priced, its change from the flag price
    expect(flagNowOf(row(), answer())).toEqual({ kind: 'none' })
    expect(flagNowOf(row(), answer({ quotes: { ZF1: quote(1.562) } }))).toMatchObject({ kind: 'price', price: 1.562 })
    // nothing before the first answer
    expect(flagNowOf(row(), null)).toEqual({ kind: 'blank' })
  })

  it('prices only the first 60 of 75 as shown: the last 15 stay empty', () => {
    const rows = Array.from({ length: 75 }, (_, i) => row({ symbol: `ZN${75 - i}` }))
    const last = answer({ asked: askedSymbols(rows.map((r) => r.symbol)) })
    const cells = rows.map((r) => flagNowOf(r, last).kind)
    expect(cells.slice(0, 60)).toEqual(Array(60).fill('none'))
    expect(cells.slice(60)).toEqual(Array(15).fill('blank'))
  })

  it('reads a failed answer with no schedule as unpriced, never as the 9:30 AM open', () => {
    const refused = answer({ ok: false, message: 'Only the owner can refresh prices.', updates: null, next: null, asked: ['ZF1'] })
    expect(flagsUpdates(refused)).toBe('minute')
    expect(flagNowOf(row(), refused)).toEqual({ kind: 'none' })
    const over = answer({ message: 'Price now ended at the 9:30 AM open.', updates: null, next: null })
    expect(flagsUpdates(over)).toBeNull()
    expect(flagNowOf(row(), over)).toEqual({ kind: 'over' })
    expect(flagNowOf(row(), answer({ updates: 'early' }))).toEqual({ kind: 'wait' })
  })
})

describe('the Pulled back and Wide range pills and records (2026-12-19)', () => {
  /** A row's pills' test ids, in order. */
  const pillsOf = (rowHtml: string): string[] => [...rowHtml.matchAll(/data-testid="(fl-pulled-back|fl-wide-range)"/g)].map((m) => m[1])

  it('marks the flags with each reading over its line beside the symbol, thin ones too, with the fixed text as the tooltip', () => {
    const rows = [
      row({ symbol: 'ZP1', dollarsByFlag: 310_000, pullback: 0.85, ahRange: 0.4 }),
      row({ symbol: 'ZP2', dollarsByFlag: 42_000, pullback: 0.914, ahRange: 0.313 }), // thin, both on the line
      row({ symbol: 'ZP3', dollarsByFlag: 310_000, pullback: 0.95, ahRange: 0.2 }),
      row({ symbol: 'ZP4', dollarsByFlag: 310_000, pullback: null, ahRange: null }), // before 0038, or no bar by the flag
      row({ symbol: 'ZP5', dollarsByFlag: 310_000, pullback: 0.95, ahRange: 0.5 }),
      row({ symbol: 'ZP6', dollarsByFlag: 310_000, pullback: 0.6, ahRange: null }),
    ]
    const html = renderToStaticMarkup(<FlagsCard data={data({ nights: [{ night: night(), rows }] })} />)
    expect(rowsOf(html).map(pillsOf)).toEqual([
      ['fl-pulled-back', 'fl-wide-range'],
      ['fl-pulled-back', 'fl-wide-range'],
      [],
      [],
      ['fl-wide-range'],
      ['fl-pulled-back'],
    ])
    const [first, thin] = rowsOf(html)
    expect(thin).toContain('fl-thin')
    // beside the symbol, before the name, in the stock's cell
    const stock = cellOf(first, 'fl-stock')
    expect(stock.indexOf('ZP1</a>')).toBeLessThan(stock.indexOf('data-testid="fl-pulled-back"'))
    expect(stock.indexOf('data-testid="fl-wide-range"')).toBeLessThan(stock.indexOf('Zf One Corp'))
    expect(text(first.match(/<span[^>]*data-testid="fl-pulled-back"[^>]*>(.*?)<\/span>/)?.[1] ?? '')).toBe('Pulled back')
    expect(text(first.match(/<span[^>]*data-testid="fl-wide-range"[^>]*>(.*?)<\/span>/)?.[1] ?? '')).toBe('Wide range')
    expect(text(first.match(/title="([^"]*)"[^>]*data-testid="fl-pulled-back"/)?.[1] ?? '')).toBe(PULLED_BACK_LINE)
    expect(text(first.match(/title="([^"]*)"[^>]*data-testid="fl-wide-range"/)?.[1] ?? '')).toBe(FLAG_WIDE_RANGE_LINE)
    // their own classes: never Short surge's, Heavy volume's or +5% Chance's Wide range
    expect(first).toContain('chip fl-pulled')
    expect(first).toContain('chip fl-wide')
    expect(html).not.toMatch(/ch-(surge|heavy|wide)\b/)
    expect(html).not.toMatch(/\b(buy|sell|should|will)\b/i)
  })

  it('marks an earlier night\'s flags too', () => {
    const earlier = night({ night: '2026-12-04', resultDay: '2026-12-07', settledAt: iso('2026-12-07', '09:51') })
    const html = renderToStaticMarkup(
      <FlagsCard
        data={data({
          nights: [
            { night: night(), rows: [row()] },
            { night: earlier, rows: [row({ night: '2026-12-04', status: 'settled', highChange: 0.3, endChange: 0, pullback: 0.8, ahRange: 0.5 })] },
          ],
        })}
      />,
    )
    const fold = html.split('data-testid="fl-earlier"')[1]
    expect(pillsOf(fold)).toEqual(['fl-pulled-back', 'fl-wide-range'])
  })

  it('says each record under the record table: settled flags with the pill reaching +20%, against the others with a reading', () => {
    const settled = [
      result({ pullback: 0.85, ahRange: 0.4, highChange: 0.25 }),
      result({ pullback: 0.9, ahRange: 0.1, highChange: 0.05 }),
      result({ pullback: 0.95, ahRange: 0.35, highChange: 0.3 }),
      result({ pullback: 0.99, ahRange: 0.2, highChange: 0.1 }),
      result({ pullback: null, ahRange: null, highChange: 0.9 }), // no reading: on neither side
    ]
    const html = renderToStaticMarkup(<FlagsCard data={data({ settled })} />)
    expect(lineOf(html, 'fl-pulled-back-record')).toBe('Pulled back: 1 of 2 reached +20%; others: 1 of 2')
    expect(lineOf(html, 'fl-wide-range-record')).toBe('Wide range: 2 of 2 reached +20%; others: 0 of 2')
    // with the record: after its table, Pulled back first, then the small print with each pill's fixed text
    const record = html.split('data-testid="fl-record"')[1]
    expect(record.indexOf('</table>')).toBeLessThan(record.indexOf('fl-pulled-back-record'))
    expect(record.indexOf('fl-pulled-back-record')).toBeLessThan(record.indexOf('fl-wide-range-record'))
    expect(lineOf(html, 'fl-pulled-back-line')).toBe(PULLED_BACK_LINE)
    expect(lineOf(html, 'fl-wide-range-line')).toBe(FLAG_WIDE_RANGE_LINE)
    expect(record.indexOf('fl-record-line')).toBeLessThan(record.indexOf('fl-pulled-back-line'))

    const none = renderToStaticMarkup(<FlagsCard data={data()} />)
    expect(lineOf(none, 'fl-pulled-back-record')).toBe('Pulled back: none settled yet')
    expect(lineOf(none, 'fl-wide-range-record')).toBe('Wide range: none settled yet')
  })
})

describe('the 8 PM pill, its line and its record (2026-12-28)', () => {
  /** US$2.40 at 8:00 PM over a US$1.10 close, with 1.2 million shares: a pill flag. */
  const eight = { base: 1.1, price8pm: 2.4, sharesOut: 1_200_000, rsplit60: false }
  /** A row's test ids with a tooltip: its pills, in order. */
  const pillsOf = (rowHtml: string): string[] => [...rowHtml.matchAll(/<span class="chip[^>]*data-testid="([^"]*)"/g)].map((m) => m[1])

  it('marks a pill flag after the other pills, with its tooltip and the 8:00 PM line under the name; no other flag', () => {
    const rows = [
      row({ symbol: 'ZE1', ...eight, pullback: 0.85, ahRange: 0.4 }),
      row({ symbol: 'ZE2', ...eight, status: 'settled', highChange: 0.9, endChange: 0.1, high8pm: 3.15, dollarsByFlag: 42_000 }),
      row({ symbol: 'ZE3', ...eight, sharesOut: 40_000_000 }), // up 40% at 8:00 PM, neither few shares nor a split
      row({ symbol: 'ZE4', ahRange: 0.4 }), // no 8:00 PM reading
    ]
    const html = renderToStaticMarkup(<FlagsCard data={data({ nights: [{ night: night(), rows }] })} />)
    expect(rowsOf(html).map(pillsOf)).toEqual([['fl-pulled-back', 'fl-wide-range', 'fl-eight-pm'], ['fl-eight-pm'], [], ['fl-wide-range']])
    const [first, second, third, fourth] = rowsOf(html)
    const pill = first.match(/<span class="chip fl-eight" title="([^"]*)" data-testid="fl-eight-pm">(.*?)<\/span>/)
    expect(text(pill?.[1] ?? '')).toBe(EIGHT_PM_LINE)
    expect(pill?.[2]).toBe('8 PM')
    // under the name, in the stock's cell
    const stock = cellOf(first, 'fl-stock')
    expect(stock.indexOf('Zf One Corp')).toBeLessThan(stock.indexOf('data-testid="fl-eight-line"'))
    expect(stock).toContain('<div class="sub fl-eight-line" data-testid="fl-eight-line">')
    expect(lineOf(first, 'fl-eight-line')).toBe('8:00 PM: US$2.40, +118.2% over the close')
    expect(lineOf(second, 'fl-eight-line')).toBe('8:00 PM: US$2.40, +118.2% over the close · high after it +31.3%')
    for (const r of [third, fourth]) expect(cellOf(r, 'fl-stock')).not.toContain('fl-eight')
    expect(html).not.toMatch(/\b(buy|sell|should|will)\b/i)
  })

  it('says its record right after Wide range\'s, and its fixed text after the other pills\'', () => {
    const settled = [
      result({ ...eight, high8pm: 3 }),
      result({ ...eight, high8pm: 2.5 }),
      result({ ...eight, sharesOut: 40_000_000, high8pm: 2.4 }),
      result({ ...eight, high8pm: null }), // no high after 8:00 PM: on neither side
    ]
    const html = renderToStaticMarkup(<FlagsCard data={data({ settled })} />)
    expect(lineOf(html, 'fl-eight-pm-record')).toBe('8 PM: 1 of 2 reached +20% above the 8:00 PM price; others up 40%: 0 of 1')
    expect(html).toMatch(/data-testid="fl-wide-range-record">[^<]*<\/p><p class="sub fl-pill-rec" data-testid="fl-eight-pm-record">/)
    expect(lineOf(html, 'fl-eight-pm-line')).toBe(EIGHT_PM_LINE)
    expect(html).toMatch(/data-testid="fl-wide-range-line">[^<]*<\/p><p class="sub ch-fine" data-testid="fl-eight-pm-line">/)

    const none = renderToStaticMarkup(<FlagsCard data={data()} />)
    expect(lineOf(none, 'fl-eight-pm-record')).toBe('8 PM: none settled yet')
  })
})

describe('the Pre-market +30% pill, the day from the open and its record (2026-12-29)', () => {
  const settled = { status: 'settled' as const, highChange: 0.3, endChange: -0.04, base: 1 }
  const day = { dayOpen: 1.25, dayHigh: 1.765, dayHighAt: iso('2026-12-08', '10:15'), dayClose: 1.1 }
  const pillsOf = (rowHtml: string): string[] => [...rowHtml.matchAll(/<span class="chip[^>]*data-testid="([^"]*)"/g)].map((m) => m[1])

  it('marks a settled flag 30% over the close at 9:25 AM, last of the pills, and never one under it, unsettled or uncounted', () => {
    const rows = [
      row({ symbol: 'ZQ1', ...settled, end925: 1.3, ahRange: 0.4, price8pm: 1.5, sharesOut: 1_000_000 }),
      row({ symbol: 'ZQ2', ...settled, end925: 1.29 }),
      row({ symbol: 'ZQ3', base: 1, end925: 1.5 }),
      row({ symbol: 'ZQ4', ...settled, status: 'void', end925: 1.5, ...day }),
      row({ symbol: 'ZQ5', ...settled, status: 'no_price', end925: 1.5, ...day }),
    ]
    const html = renderToStaticMarkup(<FlagsCard data={data({ nights: [{ night: night(), rows }] })} />)
    expect(rowsOf(html).map(pillsOf)).toEqual([['fl-wide-range', 'fl-eight-pm', 'fl-pre-open'], [], [], [], []])
    const pill = rowsOf(html)[0].match(/<span class="chip fl-preopen" title="([^"]*)" data-testid="fl-pre-open">(.*?)<\/span>/)
    expect(text(pill?.[1] ?? '')).toBe(PRE_OPEN_LINE)
    expect(pill?.[2]).toBe('Pre-market +30%')
    for (const r of rowsOf(html).slice(2)) expect(r.split('</tr>')[0]).not.toMatch(/fl-pre-open|fl-day-line/)
    expect(html).not.toMatch(/\b(buy|sell|should|will)\b/i)
  })

  it('says the 9:25 AM price over the close and the day from the open under the result, each once stored', () => {
    const rows = [row({ symbol: 'ZQ1', ...settled, end925: 1.34, ...day }), row({ symbol: 'ZQ2', ...settled, end925: 0.95 }), row({ symbol: 'ZQ3', ...settled, ...day })]
    const html = renderToStaticMarkup(<FlagsCard data={data({ nights: [{ night: night(), rows }] })} />)
    const [both, reading, dayOnly] = rowsOf(html).map((r) => cellOf(r, 'fl-result'))
    expect(text(both)).toBe(
      'Result (after 9:30 AM)High +30.0% · 9:25 −4.0%from US$1.42 at 4:36 PM9:25 AM +34.0% from the closeFrom the open: high +41.2% at 10:10 AM · close −12.0%',
    )
    expect(both).toContain('<div class="sub" data-testid="fl-pre-open-line">')
    // breaks only between its pieces, so a phone column never scrolls sideways
    expect(both).toMatch(/<div class="sub xf-start-sub" data-testid="fl-day-line"><span>From the open:<\/span> <span>high \+41\.2%<\/span> <span>at 10:10 AM ·<\/span> <span>close −12\.0%<\/span><\/div>/)
    expect(text(reading)).toMatch(/at 4:36 PM9:25 AM −5\.0% from the close$/)
    expect(text(dayOnly)).toMatch(/at 4:36 PMFrom the open: high \+41\.2% at 10:10 AM · close −12\.0%$/)
  })

  it("says its record right after the 8 PM pill's", () => {
    const counted = [
      result({ base: 1, end925: 1.34, ...day }),
      result({ base: 1, end925: 1.5, ...day, dayHigh: 1.3 }),
      result({ base: 1, end925: 1.1, ...day }),
      result({ base: 1, end925: 1.1 }), // no day result yet: on neither side
    ]
    const html = renderToStaticMarkup(<FlagsCard data={data({ settled: counted })} />)
    expect(lineOf(html, 'fl-pre-open-record')).toBe('Pre-market +30%: 1 of 2 reached +20% above the open that day; the others, 1 of 1.')
    expect(html).toMatch(/data-testid="fl-eight-pm-record">[^<]*<\/p><p class="sub fl-pill-rec" data-testid="fl-pre-open-record">/)
    const none = renderToStaticMarkup(<FlagsCard data={data()} />)
    expect(lineOf(none, 'fl-pre-open-record')).toBe('Pre-market +30%: no day result stored yet.')
  })

  it("says its fixed text after the 8 PM pill's, for a phone without tooltips", () => {
    const html = renderToStaticMarkup(<FlagsCard data={data()} />)
    expect(lineOf(html, 'fl-pre-open-about')).toBe(PRE_OPEN_LINE)
    expect(html).toMatch(/data-testid="fl-eight-pm-line">[^<]*<\/p><p class="sub ch-fine" data-testid="fl-pre-open-about">/)
  })

  it('shows a settled flag without a reading or a day result as before', () => {
    const html = renderToStaticMarkup(<FlagsCard data={data({ nights: [{ night: night(), rows: [row(settled)] }] })} />)
    expect(text(cellOf(rowsOf(html)[0], 'fl-result'))).toBe('Result (after 9:30 AM)High +30.0% · 9:25 −4.0%from US$1.42 at 4:36 PM')
    expect(rowsOf(html)[0].split('</tr>')[0]).not.toMatch(/fl-pre-open|fl-day-line|fl-now-close/)
  })
})

describe('linePieces', () => {
  it('breaks a result between its parts and before the high\'s time, so a phone column never scrolls sideways', () => {
    expect(linePieces('High −1.2% at Mon 9:25 AM · 9:25 −12.3%')).toEqual(['High −1.2%', 'at Mon 9:25 AM ·', '9:25 −12.3%'])
    expect(linePieces('High 0.0% · 9:25 +5.0%')).toEqual(['High 0.0% ·', '9:25 +5.0%'])
    expect(linePieces('From the open: high +1.0% · close 0.0%')).toEqual(['From the open:', 'high +1.0% ·', 'close 0.0%'])
  })
})
