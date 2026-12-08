import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ExtendedRecord } from './ExtendedRecord'
import { RECORD_LINE, type ExtendedDay, type ExtendedRow } from '@/lib/extended'

const day = (over: Partial<ExtendedDay>): ExtendedDay => ({
  sessionDay: '2026-12-07',
  session: 'pre',
  baseDay: '2026-12-04',
  resultDay: '2026-12-07',
  cutoff: '2026-12-07T13:20:00Z',
  universe: 5588,
  answered: 5412,
  inBand: 2100,
  matched: 3,
  droppedSplit: 0,
  partial: false,
  settledAt: '2026-12-07T21:30:00Z',
  ...over,
})

const row = (over: Partial<ExtendedRow>): ExtendedRow => ({
  sessionDay: '2026-12-07',
  session: 'pre',
  rank: 1,
  symbol: 'ZX1',
  name: null,
  baseClose: 2,
  baseChange: null,
  baseDollar: null,
  price: 2.4,
  move: 0.2,
  priceAt: '2026-12-07T13:15:00Z',
  active: 9,
  rOpen: null,
  rHigh: null,
  rLow: null,
  rClose: null,
  highChange: 0.1,
  closeChange: -0.05,
  up30: false,
  up50: false,
  status: 'settled',
  ...over,
})

/** A record row's markup by its test id, tags dropped. */
const rowText = (html: string, testId: string): string =>
  (html.match(new RegExp(`<tr[^>]*data-testid="${testId}"[^>]*>(.*?)</tr>`))?.[1] ?? '').replace(/<[^>]+>/g, '')

describe('ExtendedRecord', () => {
  it('tallies pre-market, after hours and both from settled lists', () => {
    const days = [day({}), day({ sessionDay: '2026-12-04', session: 'post', resultDay: '2026-12-07' })]
    const rows = [
      row({ symbol: 'A', up30: true, up50: true, closeChange: 0.2 }),
      row({ symbol: 'B', rank: 2, up30: true, closeChange: 0.1 }),
      row({ sessionDay: '2026-12-04', session: 'post', symbol: 'C', closeChange: -0.3 }),
    ]
    const html = renderToStaticMarkup(<ExtendedRecord rows={rows} days={days} />)
    expect(rowText(html, 'ext-record-pre')).toBe('Pre-marketLists1Names2Up 30%+2 (100.0%)Up 50%+1Median close+15.0%Closed up2 of 2')
    expect(rowText(html, 'ext-record-post')).toBe('After hoursLists1Names1Up 30%+0 (0.0%)Up 50%+0Median close−30.0%Closed up0 of 1')
    expect(rowText(html, 'ext-record-both')).toBe('BothLists2Names3Up 30%+2 (66.7%)Up 50%+1Median close+10.0%Closed up2 of 3')
    expect(html).toContain(RECORD_LINE.replace("'", '&#x27;'))
  })

  it('says when nothing is settled yet, or the settled lists had no names', () => {
    const html = renderToStaticMarkup(<ExtendedRecord rows={[]} days={[day({ matched: 0 })]} />)
    expect(rowText(html, 'ext-record-pre')).toBe('Pre-marketNo names on 1 list')
    expect(rowText(html, 'ext-record-post')).toBe('After hoursNothing settled yet')
  })
})
