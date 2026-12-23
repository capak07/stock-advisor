import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BREAKOUT_RECORD, NONE_DAY_LINE, NONE_YET_LINE, recordRows, type BreakoutAlert, type BreakoutDay } from '@/lib/breakout-alerts'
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

describe('BreakoutsToday', () => {
  it('shows the first alert large, the next two, the later alerts and the last check', () => {
    const alerts = ['EZGO', 'JUNS', 'CPHI', 'NCI'].map((symbol, i) =>
      alert({ symbol, seenAt: `2026-12-22T14:${37 + i}:05+00:00` }),
    )
    const html = renderToStaticMarkup(<BreakoutsToday day={day()} alerts={alerts} live />)
    expect(part(html, 'bo-first-seen')).toContain('US$2.95 at 9:37 AM · open US$2.46 · US$8.0M traded')
    expect(part(html, 'bo-first-lists')).toContain('Spike watch / Flag')
    expect(part(html, 'bo-first-high')).toContain('+100.0%')
    expect(text(html)).toContain('US$5.90 at 12:45 PM')
    expect(text(html)).toContain('+19.9% from the open')
    expect(part(html, 'bo-first-end')).toContain('+80.0%')
    expect(links(html)).toEqual(['EZGO', 'JUNS', 'CPHI', 'NCI'])
    expect(html.indexOf('data-testid="bo-next"')).toBeLessThan(html.indexOf('>JUNS<'))
    expect(html.indexOf('data-testid="bo-later"')).toBeLessThan(html.indexOf('>NCI<'))
    expect(html.indexOf('data-testid="bo-later"')).toBeGreaterThan(html.indexOf('>CPHI<'))
    expect(html).toContain('data-testid="bo-live"')
    expect(part(html, 'bo-check')).toContain('Last check 10:41 AM')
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

  it('lists each earlier day’s first five alerts under the day, ranked, with the tally of all of them', () => {
    const data = {
      days: [day({ day: '2026-12-21' })],
      alerts: [1, 2, 3, 4, 5, 6].map((i) =>
        alert({
          day: '2026-12-21',
          symbol: `S${i}`,
          seenAt: `2026-12-21T14:4${i}:00+00:00`,
          listed: i !== 2,
          lists: i === 2 ? null : `Movers #${i}`,
          close: 2.5,
        }),
      ),
    }
    const html = renderToStaticMarkup(<BreakoutsRecord rows={recordRows(data, '2026-12-22')} />)
    expect(html).toContain('first 5 alerts')
    expect(part(html, 'bo-record-day')).toContain('Mon, Dec 21')
    expect(html.split('data-testid="bo-record-row"').length - 1).toBe(5)
    for (const bit of ['S1', 'S5', 'Movers #1', 'Not on a morning list', '9:45 AM']) expect(html).toContain(bit)
    expect(html).not.toContain('S6')
    expect(part(html, 'bo-tally-all')).toContain('5 of 5 reached +20%')
  })

  it('says when the record starts with nothing yet', () => {
    const html = renderToStaticMarkup(<BreakoutsRecord rows={[]} />)
    expect(html).toContain('bo-record-empty')
    expect(html).not.toContain('bo-tally')
  })
})
