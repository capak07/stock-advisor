import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WeeklyTop5 } from './WeeklyTop5'
import type { Weekly5Data } from '@/lib/data/weekly5'
import type { NowResult } from '@/lib/spikes-now'
import {
  TOP5_EMPTY,
  TOP5_LINE,
  TOP5_NO_RUN,
  TOP5_TITLE,
  TOP5_UNAVAILABLE,
  TOP5_WAITING,
  type Weekly5Model,
  type Weekly5Pick,
  type Weekly5Test,
} from '@/lib/weekly5'

/** As React renders it: an apostrophe is escaped. */
const esc = (text: string) => text.replaceAll("'", '&#x27;')

/** Tuesday of the week of Dec 7, 2026; last week began Mon, Nov 30. */
const TODAY = '2026-12-08'
const THIS_WEEK = '2026-12-07'
const LAST_WEEK = '2026-11-30'

let nextId = 1
/** A made-up pick listed for the week of Dec 7 at a $50 close: not yet bought. */
const pick = (over: Partial<Weekly5Pick> = {}): Weekly5Pick => ({
  id: nextId++,
  weekOf: THIS_WEEK,
  rank: 1,
  symbol: 'AAA',
  name: 'Aaa Corp',
  pUp: 0.31,
  pDrop: 0.12,
  prevClose: 50,
  spreadPct: 0.2,
  entry: null,
  target: null,
  stop: null,
  lastDay: null,
  lastClose: null,
  exitDay: null,
  exitPrice: null,
  status: 'open',
  skipReason: null,
  resultPct: null,
  ...over,
})

/** Bought at 51.00 on the week's Monday: the stored plan is 56.10 and 48.45. */
const bought = (over: Partial<Weekly5Pick> = {}): Weekly5Pick =>
  pick({ entry: 51, target: 56.1, stop: 48.45, lastDay: THIS_WEEK, lastClose: 52.53, ...over })

const SYMBOLS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']
const thisWeek = (): Weekly5Pick[] => SYMBOLS.map((symbol, i) => bought({ rank: i + 1, symbol, name: `${symbol} Inc` }))

/** Last week's five, settled: two reached +10%, two stopped, one closed at the end. */
const lastWeek = (): Weekly5Pick[] =>
  (['target', 'target', 'stop', 'stop', 'closed'] as const).map((status, i) =>
    bought({
      weekOf: LAST_WEEK,
      rank: i + 1,
      symbol: `L${SYMBOLS[i]}`,
      status,
      exitDay: '2026-12-02',
      lastDay: '2026-12-02',
      resultPct: status === 'target' ? 10 : status === 'stop' ? -5 : 2.4,
    }),
  )

const test5 = (over: Partial<Weekly5Test> = {}): Weekly5Test => ({
  picks: 1500,
  reached: 0.24,
  stopped: 0.41,
  avgGrossPct: 0.8,
  avgNetPct: 0.6,
  missNetPct: -1.9,
  worstNetPct: -32,
  ...over,
})

const model: Weekly5Model = {
  trainedAt: '2026-12-05T10:00:00Z',
  dataTo: '2026-12-04',
  from: '2021-01-04',
  to: '2026-11-23',
  all: test5(),
  older: test5({ avgNetPct: 0.4 }),
  newer: test5({ avgNetPct: 0.9 }),
}

const TEST_LINE =
  'In testing 2021–2026 on stocks still listed today, the top 5 reached +10% on 24% of picks; average after costs +0.4% a pick (2021–2023) and +0.9% (2024–2026); misses averaged −1.9%.'

const data = (over: Partial<Weekly5Data> = {}): Weekly5Data => ({ lists: [], settled: [], model: null, check: null, ...over })
const render = (d: Weekly5Data | null, today = TODAY) => renderToStaticMarkup(<WeeklyTop5 data={d} today={today} />)
const rows = (html: string) => html.match(/data-testid="weekly5-pick"/g)?.length ?? 0

describe('WeeklyTop5', () => {
  it('before the first training run says when the first list comes', () => {
    const html = render(data())
    expect(html).toContain('data-testid="weekly5"')
    expect(html).toContain(esc(TOP5_TITLE))
    expect(html).toContain(TOP5_EMPTY)
    expect(html).not.toContain(esc(TOP5_LINE))
    expect(rows(html)).toBe(0)
    expect(html).not.toContain('No finished picks yet.')
  })

  it("shows this week's 5 in rank order with each one's chance, drop risk, plan and status", () => {
    const html = render(data({ model, lists: [{ weekOf: THIS_WEEK, picks: thisWeek() }] }))
    expect(html).toContain(esc(TOP5_LINE))
    expect(html).not.toContain(TOP5_EMPTY)
    expect(rows(html)).toBe(5)
    const at = SYMBOLS.map((s) => html.indexOf(`>${s}<`))
    expect(at.every((i) => i > 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(html).toContain('Chance of +10%: 31%')
    expect(html).toContain('Drop risk: 12%')
    expect(html).toContain('Target $56.10 · Stop $48.45')
    expect(html).toContain('Open · last close $52.53 on Mon, Dec 7 (+3.0% on the entry)')
    expect(html).toContain('AAA Inc')
  })

  it("shows each pick's move since Monday's open, from the last close the pipeline read", () => {
    const picks = [bought(), bought({ rank: 2, symbol: 'BBB', lastClose: 49.98 }), pick({ rank: 3, symbol: 'CCC' })]
    const html = render(data({ lists: [{ weekOf: THIS_WEEK, picks }] }))
    expect(html).toContain(`>${esc("Since Monday's open")}</th>`)
    expect(html).toContain('<span class="num gain">+3.0%</span><div class="sub num">last close $52.53 on Mon, Dec 7</div>')
    expect(html).toContain('<span class="num loss">−2.0%</span><div class="sub num">last close $49.98 on Mon, Dec 7</div>')
    // not bought yet: a dash
    expect(html).toContain('<span class="sr-only">Not bought yet</span>')
    expect(html.match(/data-testid="weekly5-since"/g)?.length).toBe(3)
  })

  it("names the week's first session in a holiday week", () => {
    const html = render(data({ lists: [{ weekOf: '2026-12-08', picks: [bought({ weekOf: '2026-12-08', lastDay: '2026-12-08' })] }] }))
    expect(html).toContain(`>${esc("Since Tuesday's open")}</th>`)
  })

  it('shows a finished pick’s move since the open beside its result', () => {
    const done = bought({ status: 'stop', exitDay: '2026-12-08', lastDay: '2026-12-08', lastClose: 47.94, resultPct: -5 })
    const html = render(data({ lists: [{ weekOf: THIS_WEEK, picks: [done] }], settled: [done] }))
    expect(html).toContain('−5.0% before costs')
    expect(html).toContain('<span class="num loss">−6.0%</span><div class="sub num">last close $47.94 on Tue, Dec 8</div>')
  })

  it('asks for live prices without a Refresh button (display only)', () => {
    const refresh = async (): Promise<NowResult> => ({ ok: true, message: '', quotes: {}, at: 0, updates: null, next: null })
    const html = renderToStaticMarkup(
      <WeeklyTop5 data={data({ lists: [{ weekOf: THIS_WEEK, picks: thisWeek() }] })} today={TODAY} refresh={refresh} />,
    )
    expect(rows(html)).toBe(5)
    expect(html).not.toContain('<button')
    expect(html).toContain('last close $52.53 on Mon, Dec 7')
  })

  it('before the entry shows the plan from the last close', () => {
    const html = render(data({ lists: [{ weekOf: THIS_WEEK, picks: [pick()] }] }))
    expect(html).toContain('Target about $55.00 · stop about $47.50, from the last close')
    expect(html).toContain('Waiting for the open')
  })

  it('shows a settled pick’s result before costs', () => {
    const done = bought({ status: 'target', exitDay: '2026-12-09', lastDay: '2026-12-09', resultPct: 10 })
    const html = render(data({ lists: [{ weekOf: THIS_WEEK, picks: [done] }], settled: [done] }))
    expect(html).toContain('Reached +10% on Wed, Dec 9')
    expect(html).toContain('+10.0% before costs')
  })

  it('with no list this week says why, and shows last week as the earlier week', () => {
    const check = { day: '2026-12-07', error: null, skipped: 'only 3 of 7 stocks priced for 2026-12-04' }
    const html = render(data({ model, lists: [{ weekOf: LAST_WEEK, picks: lastWeek() }], check }))
    expect(html).toContain('No list this week: only 3 of 7 stocks priced for 2026-12-04')
    expect(rows(html)).toBe(0)
    const head = html.indexOf('Week of Mon, Nov 30')
    expect(head).toBeGreaterThan(0)
    expect(html.indexOf('Reached +10% on Wed, Dec 2')).toBeGreaterThan(head)
    expect(html.indexOf('Stopped on Wed, Dec 2')).toBeGreaterThan(head)
    expect(html.indexOf('Closed at the end, Wed, Dec 2')).toBeGreaterThan(head)
  })

  it('with no list yet and no check says the list is still to come', () => {
    const html = render(data({ model, lists: [{ weekOf: LAST_WEEK, picks: lastWeek() }] }))
    expect(html).toContain(esc(TOP5_WAITING))
  })

  it('from Wednesday with no list and no check says no morning run stored one', () => {
    const html = render(data({ model, lists: [{ weekOf: LAST_WEEK, picks: lastWeek() }] }), '2026-12-09')
    expect(html).toContain(TOP5_NO_RUN)
    expect(html).not.toContain(esc(TOP5_WAITING))
  })

  it('when the section could not be loaded shows the title and one line', () => {
    const html = render(null)
    expect(html).toContain('data-testid="weekly5"')
    expect(html).toContain(esc(TOP5_TITLE))
    expect(html).toContain(esc(TOP5_UNAVAILABLE))
    expect(html).not.toContain(esc(TOP5_LINE))
    expect(html).not.toContain(TOP5_EMPTY)
    expect(html).not.toContain('data-testid="weekly5-record"')
    expect(rows(html)).toBe(0)
  })

  it("shows the earlier week under this week's list", () => {
    const html = render(
      data({ model, lists: [{ weekOf: THIS_WEEK, picks: thisWeek() }, { weekOf: LAST_WEEK, picks: lastWeek() }] }),
    )
    expect(rows(html)).toBe(5)
    const head = html.indexOf('Week of Mon, Nov 30')
    expect(head).toBeGreaterThan(html.lastIndexOf('data-testid="weekly5-pick"'))
    expect(html.indexOf('LAAA')).toBeGreaterThan(head)
  })

  it('keeps the record of the finished picks', () => {
    const settled = lastWeek()
    const html = render(data({ model, lists: [{ weekOf: LAST_WEEK, picks: settled }], settled }))
    expect(html).toContain('5 finished picks: 2 reached +10%')
    expect(html).toContain('2 stopped')
    expect(html).toContain('1 closed at the end')
    // (10 + 10 − 5 − 5 + 2.4) / 5 = 2.48 before costs; less the 0.2% spread, 2.28
    expect(html).toContain('+2.5% a pick before costs')
    expect(html).toContain('+2.3% after costs')
    // the misses after costs: (−5.2 − 5.2 + 2.2) / 3
    expect(html).toContain('Misses averaged −2.7% after costs')
    expect(html).not.toContain('No finished picks yet.')
  })

  it('says when no pick has finished yet', () => {
    const html = render(data({ model, lists: [{ weekOf: THIS_WEEK, picks: thisWeek() }] }))
    expect(html).toContain('No finished picks yet.')
  })

  it("shows the newest test's line when a model exists", () => {
    const list = [{ weekOf: THIS_WEEK, picks: thisWeek() }]
    expect(render(data({ model, lists: list }))).toContain(TEST_LINE)
    expect(render(data({ lists: list }))).not.toContain('In testing')
  })

  it("shows the model's training date under the test line when a model exists", () => {
    const list = [{ weekOf: THIS_WEEK, picks: thisWeek() }]
    const html = render(data({ model, lists: list }))
    const line = 'Model trained Dec 5, 2026, on data to Dec 4, 2026.'
    expect(html).toContain('data-testid="weekly5-model-line"')
    expect(html.indexOf(line)).toBeGreaterThan(html.indexOf(TEST_LINE))
    expect(render(data({ lists: list }))).not.toContain('Model trained')
  })
})
