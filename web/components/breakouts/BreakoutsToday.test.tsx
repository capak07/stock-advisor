import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  ALL_TITLE,
  BREAKOUT_RECORD,
  FIRST_ALERT,
  HIGH_SO_FAR,
  LIVE_LINE,
  LIVE_TITLE,
  NONE_DAY_LINE,
  NONE_YET_LINE,
  PRICE_NOW,
  RECORD_TITLE,
  SMALL_FLOAT,
  SMALL_FLOAT_RECORD,
  recordRows,
  type BreakoutAlert,
  type BreakoutDay,
} from '@/lib/breakout-alerts'
import { BreakoutsRecord } from './BreakoutsRecord'
import { BreakoutsToday } from './BreakoutsToday'

/** A made-up alert: EZGO seen 9:37 AM Tue 2026-12-22 at US$2.95 (New York is UTC-5). */
const alert = (over: Partial<BreakoutAlert> = {}): BreakoutAlert => ({
  day: '2026-12-22',
  symbol: 'EZGO',
  seenAt: '2026-12-22T14:37:05+00:00',
  crossedAt: null,
  listed: true,
  lists: 'Spike watch / Flag',
  open: 2.46,
  prevClose: 2.4,
  alertPrice: 2.95,
  move: 0.199,
  dollars: 8_000_000,
  highAfter: 5.9,
  highAt: '2026-12-22T17:45:00+00:00',
  lastPrice: 5.31,
  lastAt: '2026-12-22T19:00:00+00:00',
  close: null,
  settledAt: null,
  floatShares: null,
  floatValue: null,
  floatSource: null,
  ...over,
})

const day = (over: Partial<BreakoutDay> = {}): BreakoutDay => ({
  day: '2026-12-22',
  firstCheckAt: '2026-12-22T14:30:45+00:00',
  lastCheckAt: '2026-12-22T15:41:10+00:00',
  checks: 70,
  watched: 84,
  movers: 12,
  answered: 50,
  asked: 52,
  note: null,
  ...over,
})

/** A float of 1.2M shares worth US$3.1M at the last close, and one worth US$20M. */
const SMALL = { floatShares: 1_200_000, floatValue: 3_120_000, floatSource: 'yahoo' as const }
const LARGE = { floatShares: 9_000_000, floatValue: 20_000_000, floatSource: 'yahoo' as const }
const SMALL_LINE = 'Small float: about 1.2M shares free to trade, worth US$3.1M at the last close.'

/** The markup's text, tags gone and spaces folded. */
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
/** The text inside the element carrying `testId` (its first closing tag of the same name ends it). */
function part(html: string, testId: string): string {
  const start = html.indexOf(`data-testid="${testId}"`)
  expect(start).toBeGreaterThan(-1)
  const open = html.lastIndexOf('<', start)
  const tag = html.slice(open + 1).match(/^[a-z0-9]+/)![0]
  const end = html.indexOf(`</${tag}>`, start)
  return text(html.slice(open, end))
}
const links = (html: string) => [...html.matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map((m) => m[1])
/** Each row carrying `testId`: the markup inside it. */
const rowsOf = (html: string, testId: string) =>
  html
    .split(`data-testid="${testId}"`)
    .slice(1)
    .map((r) => r.slice(r.indexOf('>') + 1).split('</tr>')[0])

describe('BreakoutsToday', () => {
  const highs: Record<string, number | null> = { EZGO: 5.9, JUNS: 4.0, CPHI: 7.0, NCI: null }
  /** Four alerts a minute apart from 9:37 AM; JUNS's last price is from 10:36 AM, five minutes before the last check. */
  const four = () =>
    ['EZGO', 'JUNS', 'CPHI', 'NCI'].map((symbol, i) =>
      alert({
        symbol,
        seenAt: `2026-12-22T14:${37 + i}:05+00:00`,
        highAfter: highs[symbol],
        lastAt: symbol === 'JUNS' ? '2026-12-22T15:36:00+00:00' : '2026-12-22T15:41:00+00:00',
      }),
    )

  it('while the day’s checks go on, shows the first alert large, then every alert in the order it came with its price now', () => {
    const html = renderToStaticMarkup(<BreakoutsToday day={day()} alerts={four()} live />)
    expect(part(html, 'bo-first-seen')).toContain('US$2.95 at 9:37 AM · open US$2.46 · US$8.0M traded')
    expect(part(html, 'bo-first-lists')).toContain('Spike watch / Flag')
    expect(part(html, 'bo-first-high')).toContain('+100.0%')
    expect(text(html)).toContain('US$5.90 at 12:45 PM')
    expect(text(html)).toContain('+19.9% from the open')
    expect(part(html, 'bo-first-end')).toContain('+80.0%')
    expect(html).toContain(`<div class="label">${PRICE_NOW}</div>`)
    // the first alert leads; the table under it has every alert in the order it came, whatever its high
    expect(links(html)).toEqual(['EZGO', 'EZGO', 'JUNS', 'CPHI', 'NCI'])
    expect(html).toContain(LIVE_TITLE)
    expect(html).toContain(LIVE_LINE)
    expect(html).not.toContain(ALL_TITLE)
    const heads = part(html, 'bo-all')
    expect(heads).toContain(HIGH_SO_FAR)
    expect(heads).toContain(PRICE_NOW)
    expect(html).not.toContain('Last / close')
    const rows = rowsOf(html, 'bo-row')
    expect(rows).toHaveLength(4)
    expect(rows.map((r) => text(r).trim().split(' ')[0])).toEqual(['1', '2', '3', '4'])
    expect(rows[0]).toContain(`data-testid="bo-first-mark">${FIRST_ALERT}<`)
    expect(html.match(/data-testid="bo-first-mark"/g)).toHaveLength(1)
    // each row: the last check's price and its change since the alert; its time only when it is old
    for (const r of rows) expect(text(r)).toContain('US$5.31 +80.0% since alert')
    expect(text(rows[1])).toContain('as of 10:36 AM')
    expect(html.match(/as of /g)).toHaveLength(1)
    expect(html).toContain('data-testid="bo-live"')
    expect(part(html, 'bo-check')).toContain('Last check 10:41 AM')
  })

  it('once the day is over, lists every alert by its high since the alert, the first alert marked', () => {
    const html = renderToStaticMarkup(<BreakoutsToday day={day()} alerts={four()} live={false} />)
    expect(links(html)).toEqual(['EZGO', 'CPHI', 'EZGO', 'JUNS', 'NCI'])
    expect(html).toContain(ALL_TITLE)
    expect(html).not.toContain(LIVE_TITLE)
    expect(html).not.toContain(LIVE_LINE)
    const heads = part(html, 'bo-all')
    expect(heads).toContain('High since')
    expect(heads).toContain('Last / close')
    expect(html).not.toContain(PRICE_NOW)
    expect(html).not.toContain(HIGH_SO_FAR)
    expect(html).not.toContain('as of ')
    expect(html).toContain('<div class="label">Last</div>')
    const rows = rowsOf(html, 'bo-row')
    expect(rows.map((r) => text(r).trim().split(' ')[0])).toEqual(['1', '2', '3', '4'])
    expect(rows[1]).toContain(`data-testid="bo-first-mark">${FIRST_ALERT}<`)
    expect(html.match(/data-testid="bo-first-mark"/g)).toHaveLength(1)
    expect(html).not.toContain('bo-next')
    expect(html).not.toContain('bo-later')
    expect(html).not.toContain('bo-live')
  })

  it('gives the day’s table the lists’ phone layout: a scroll container, and each value cell its place', () => {
    for (const live of [true, false]) {
      const html = renderToStaticMarkup(<BreakoutsToday day={day()} alerts={four()} live={live} />)
      expect(html).toMatch(/<div class="dt-scroll ch-scroll"><table [^>]*class="data-table ch-table bo-table"[^>]*data-testid="bo-all"/)
      const row = rowsOf(html, 'bo-row')[0]
      for (const cls of ['ch-rk', 'ch-stock', 'bo-alert', 'bo-move', 'bo-high', 'bo-end'])
        expect(row).toMatch(new RegExp(`class="[^"]*\\b${cls}\\b`))
    }
  })

  it('marks the alerts with a small float, live or not, and gives the first alert its line', () => {
    for (const live of [true, false]) {
      const [ezgo, juns, cphi, nci] = four()
      const alerts = [{ ...ezgo, ...SMALL }, { ...juns, ...LARGE }, { ...cphi, ...SMALL, floatSource: 'saved' as const }, nci]
      const html = renderToStaticMarkup(<BreakoutsToday day={day()} alerts={alerts} live={live} />)
      const rows = Object.fromEntries(rowsOf(html, 'bo-row').map((r) => [links(r)[0], r]))
      expect(rows.EZGO).toContain(`title="${SMALL_LINE} ${SMALL_FLOAT_RECORD}" data-testid="bo-small-float">${SMALL_FLOAT}<`)
      expect(rows.EZGO.indexOf('bo-first-mark')).toBeLessThan(rows.EZGO.indexOf('bo-small-float'))
      expect(rows.CPHI).toContain('data-testid="bo-small-float"')
      expect(rows.CPHI).toContain('a saved reading')
      expect(rows.EZGO).not.toContain('a saved reading')
      expect(rows.JUNS).not.toContain('bo-small-float')
      expect(rows.NCI).not.toContain('bo-small-float')
      expect(part(html, 'bo-first-float')).toContain(SMALL_LINE)
    }
  })

  it('gives a first alert without a small float no line and no mark', () => {
    for (const over of [{}, LARGE]) {
      const html = renderToStaticMarkup(<BreakoutsToday day={day()} alerts={[alert(over), alert({ symbol: 'JUNS' })]} live />)
      expect(html).not.toContain('bo-first-float')
      expect(html).not.toContain('bo-small-float')
    }
  })

  it('says no breakout yet while live, and none for a past day', () => {
    expect(part(renderToStaticMarkup(<BreakoutsToday day={day()} alerts={[]} live />), 'bo-none')).toContain(NONE_YET_LINE)
    const past = renderToStaticMarkup(<BreakoutsToday day={day()} alerts={[]} live={false} />)
    expect(part(past, 'bo-none')).toContain(NONE_DAY_LINE)
    expect(past).not.toContain('bo-live')
  })
})

describe('BreakoutsRecord', () => {
  it('lists each earlier day’s first alert with its high after and close, the tally and the replay line', () => {
    const data = {
      days: [day({ day: '2026-12-21' })],
      alerts: [alert({ day: '2026-12-21', symbol: 'BGLC', seenAt: '2026-12-21T14:45:05+00:00', close: 2.5 })],
    }
    const html = renderToStaticMarkup(<BreakoutsRecord rows={recordRows(data, '2026-12-22')} />)
    expect(part(html, 'bo-record-day')).toContain('Mon, Dec 21')
    const row = part(html, 'bo-record-row')
    for (const bit of ['BGLC', 'US$2.95', '9:45 AM', '+100.0%', '−15.3%']) expect(row).toContain(bit)
    expect(part(html, 'bo-tally')).toContain('reached +20% on 1 of 1 day')
    expect(part(html, 'bo-replay')).toContain(BREAKOUT_RECORD.replace("'", '&#x27;'))
  })

  it('lists every alert of each earlier day under the day, highest first, the first alert marked, with the tally of all', () => {
    const data = {
      days: [day({ day: '2026-12-21' })],
      alerts: [1, 2, 3, 4, 5, 6].map((i) =>
        alert({
          day: '2026-12-21',
          symbol: `S${i}`,
          seenAt: `2026-12-21T14:4${i}:00+00:00`,
          highAfter: 3.5 + i / 10, // S1 +22% ... S6 +39%
          listed: i !== 2,
          lists: i === 2 ? null : `Movers #${i}`,
          close: 2.5,
        }),
      ),
    }
    const html = renderToStaticMarkup(<BreakoutsRecord rows={recordRows(data, '2026-12-22')} />)
    expect(html).toContain(RECORD_TITLE)
    expect(html).not.toContain('first 5 alerts')
    expect(part(html, 'bo-record-day')).toContain('Mon, Dec 21')
    const rows = rowsOf(html, 'bo-record-row')
    expect(rows).toHaveLength(6)
    expect(links(html)).toEqual(['S6', 'S5', 'S4', 'S3', 'S2', 'S1'])
    expect(rows.map((r) => text(r).trim().split(' ')[0])).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(rows[5]).toContain(`data-testid="bo-first-mark">${FIRST_ALERT}<`)
    expect(html.match(/data-testid="bo-first-mark"/g)).toHaveLength(1)
    for (const bit of ['Movers #1', 'Not on a morning list', '9:45 AM']) expect(html).toContain(bit)
    expect(part(html, 'bo-tally-all')).toContain('6 of 6 reached +20%')
  })

  it('marks the small floats and counts them beside the others with a reading, with the replay’s line', () => {
    const on = (symbol: string, over: Partial<BreakoutAlert>) => alert({ day: '2026-12-21', symbol, close: 2.5, ...over })
    const data = { days: [day({ day: '2026-12-21' })], alerts: [on('S1', SMALL), on('L1', { ...LARGE, highAfter: 3 }), on('OLD', {})] }
    const html = renderToStaticMarkup(<BreakoutsRecord rows={recordRows(data, '2026-12-22')} />)
    const rows = Object.fromEntries(rowsOf(html, 'bo-record-row').map((r) => [links(r)[0], r]))
    expect(rows.S1).toContain('data-testid="bo-small-float"')
    expect(rows.L1).not.toContain('bo-small-float')
    expect(rows.OLD).not.toContain('bo-small-float')
    expect(part(html, 'bo-tally-float')).toContain(
      'Small float: 1 of 1 reached +20% after the alert; the others with a float reading, 0 of 1.',
    )
    expect(html).toContain(`<p class="sub ch-fine" data-testid="bo-float-replay">${SMALL_FLOAT_RECORD}</p>`)
  })

  it('leaves the small-float lines out while no alert has a reading', () => {
    const data = { days: [day({ day: '2026-12-21' })], alerts: [alert({ day: '2026-12-21', close: 2.5 })] }
    const html = renderToStaticMarkup(<BreakoutsRecord rows={recordRows(data, '2026-12-22')} />)
    expect(html).not.toContain('bo-tally-float')
    expect(html).not.toContain(SMALL_FLOAT_RECORD)
  })

  it('gives the record the same phone layout', () => {
    const data = { days: [day({ day: '2026-12-21' })], alerts: [alert({ day: '2026-12-21', close: 2.5 })] }
    const html = renderToStaticMarkup(<BreakoutsRecord rows={recordRows(data, '2026-12-22')} />)
    expect(html).toMatch(/<div class="dt-scroll ch-scroll"><table [^>]*class="data-table ch-table bo-table bo-rec"/)
    const row = rowsOf(html, 'bo-record-row')[0]
    for (const cls of ['ch-rk', 'ch-stock', 'bo-alert', 'bo-high', 'bo-end']) expect(row).toMatch(new RegExp(`class="[^"]*\\b${cls}\\b`))
  })

  it('says when the record starts with nothing yet', () => {
    const html = renderToStaticMarkup(<BreakoutsRecord rows={[]} />)
    expect(html).toContain('bo-record-empty')
    expect(html).not.toContain('bo-tally')
  })
})
