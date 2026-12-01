import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RunnersRecord } from './RunnersRecord'
import type { Runner } from '@/lib/runners'

/** A closed runner signalled on 2026-11-13 under rule `ruleVersion`. */
const closed = (ruleVersion: number, status: Runner['status'], netR: number | null): Runner => ({
  id: 1,
  signalDay: '2026-11-13',
  symbol: 'AKAN',
  name: 'Akanda Corp.',
  ruleVersion,
  changePct: 102.38,
  volumeX: 77.2,
  dollarVolume: 121_326_960,
  closePos: 0.651,
  signalClose: 1.36,
  signalLow: 0.66,
  spreadPct: 2,
  costR: 0.08,
  warnings: [],
  warningsChecked: true,
  premarketStatus: null,
  premarketPrice: null,
  premarketMove: null,
  premarketAt: null,
  status,
  skipReason: null,
  entryDay: '2026-11-16',
  entry: 1.92,
  stop: 1.44,
  target: 2.88,
  holdBy: '2026-11-30',
  lastDay: '2026-11-18',
  lastClose: 2.5,
  exitDay: '2026-11-18',
  exitPrice: 2.88,
  grossR: netR,
  netR,
})

describe('RunnersRecord', () => {
  it('counts only the live rule version and says how many earlier ones it left out', () => {
    const rows = [closed(1, 'target', 1.9), closed(0, 'stop', -1.1), closed(0, 'target', 1.9), closed(0, 'skipped', null)]
    const text = renderToStaticMarkup(<RunnersRecord closed={rows} version={1} today="2026-11-24" />)
    expect(text).toContain('rule version 1')
    // one trade of version 1: +1.90R, not the three of both versions
    expect(text).toMatch(/Last 20 sessions<\/td><td class="r num">\+1\.90R<\/td><td class="r num">1<\/td>/)
    expect(text).toContain('2 finished runners under earlier rule versions are not counted.')
    expect(renderToStaticMarkup(<RunnersRecord closed={rows.slice(0, 1)} version={1} today="2026-11-24" />)).not.toContain('earlier rule versions')
  })

  it('says one finished runner in the singular', () => {
    const text = renderToStaticMarkup(<RunnersRecord closed={[closed(0, 'stop', -1.1)]} version={1} today="2026-11-24" />)
    expect(text).toContain('1 finished runner under earlier rule versions is not counted.')
    expect(text).toContain('No finished runners yet.')
  })

  describe('split by the pre-market reading', () => {
    /** A settled signal of version 1 on `signalDay` with its pre-market reading. */
    const read = (
      status: Runner['status'],
      netR: number | null,
      premarketStatus: Runner['premarketStatus'],
      premarketMove: number | null,
      signalDay = '2026-11-13',
      ruleVersion = 1,
    ): Runner => ({
      ...closed(ruleVersion, status, netR),
      signalDay,
      premarketStatus,
      premarketPrice: premarketMove === null ? null : 1.36 * (1 + premarketMove),
      premarketMove,
      premarketAt: premarketMove === null ? null : `${signalDay}T13:25:00Z`,
    })

    /** The text of each cell of the row with test id `id`; null without the row. */
    const cells = (html: string, id: string): string[] | null => {
      const row = html.match(new RegExp(`<tr[^>]*data-testid="${id}"[^>]*>(.*?)</tr>`))
      return row ? [...row[1].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((c) => c[1]) : null
    }

    const rows = [
      read('target', 1.9, 'priced', -0.05), // fading, both windows
      read('stop', -1.1, 'priced', -0.2, '2026-10-01'), // fading, the 60-session window only
      read('stop', -1, 'priced', 0.03), // not fading
      read('target', 2, 'priced', 0), // not fading: level with the close
      read('skipped', null, 'priced', 0.08), // not fading, skipped
      read('target', 1.9, 'no_trades', null), // in neither
      read('stop', -1, 'failed', null), // in neither
      read('target', 1.9, null, null), // from before the reading: in neither
      read('stop', -1, 'priced', -0.1, '2026-11-13', 0), // an earlier version: left out
    ]

    it("adds fading and not-fading rows under each window, from the live version's priced signals", () => {
      const html = renderToStaticMarkup(<RunnersRecord closed={rows} version={1} today="2026-11-24" />)
      const order = [...html.matchAll(/data-testid="(runners-record-[^"]+)"/g)].map((m) => m[1])
      expect(order).toEqual([
        'runners-record-20',
        'runners-record-20-fading',
        'runners-record-20-not-fading',
        'runners-record-60',
        'runners-record-60-fading',
        'runners-record-60-not-fading',
      ])
      expect(cells(html, 'runners-record-20')).toEqual(['Last 20 sessions', '+0.95R', '6', '4 / 2 / 0', '1', '+1.90R', '+5.70R'])
      expect(cells(html, 'runners-record-20-fading')).toEqual(['Fading before the open', '+1.90R', '1', '1 / 0 / 0', '0', '+1.90R', '+1.90R'])
      expect(cells(html, 'runners-record-20-not-fading')).toEqual(['Not fading', '+0.50R', '2', '1 / 1 / 0', '1', '+0.50R', '+1.00R'])
      expect(cells(html, 'runners-record-60-fading')).toEqual(['Fading before the open', '+0.40R', '2', '1 / 1 / 0', '0', '+0.40R', '+0.80R'])
      expect(cells(html, 'runners-record-60-not-fading')).toEqual(['Not fading', '+0.50R', '2', '1 / 1 / 0', '1', '+0.50R', '+1.00R'])
    })

    it('shows a window with no fading signal as empty', () => {
      const html = renderToStaticMarkup(<RunnersRecord closed={rows.slice(1, 4)} version={1} today="2026-11-24" />)
      expect(cells(html, 'runners-record-20-fading')).toEqual(['Fading before the open', '—', '0', '—', '0', '—', '—'])
      expect(cells(html, 'runners-record-60-fading')?.slice(0, 3)).toEqual(['Fading before the open', '−1.10R', '1'])
    })

    it('has no split rows before the first priced signal of the live version', () => {
      const unpriced = [read('target', 1.9, 'no_trades', null), read('stop', -1, 'failed', null), read('target', 1.9, null, null)]
      const earlier = read('stop', -1, 'priced', -0.1, '2026-11-13', 0)
      const html = renderToStaticMarkup(<RunnersRecord closed={[...unpriced, earlier]} version={1} today="2026-11-24" />)
      expect(cells(html, 'runners-record-20')).not.toBeNull()
      expect(html).not.toContain('Fading before the open')
      expect(html).not.toContain('Not fading')
    })
  })
})
