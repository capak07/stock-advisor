import { describe, expect, it, vi } from 'vitest'
import type { Supabase } from '../supabase/server'

vi.mock('server-only', () => ({}))
const { loadChance } = await import('./chance')

type Answer = { data: unknown; error: { code?: string; message: string } | null }

/**
 * A stand-in for the Supabase client: each `from(table)` answers the next of that table's answers, whatever the
 * filters, and records the calls made on it.
 */
function fakeClient(answers: Record<string, Answer[]>) {
  const calls: { table: string; method: string; args: unknown[] }[] = []
  const client = {
    from(table: string) {
      const answer = answers[table]?.shift() ?? { data: [], error: null }
      const builder: object = new Proxy(
        {},
        {
          get(_, method: string) {
            if (method === 'then') return (resolve: (a: Answer) => unknown) => resolve(answer)
            return (...args: unknown[]) => {
              calls.push({ table, method, args })
              return builder
            }
          },
        },
      )
      return builder
    },
  }
  return { client: client as unknown as Supabase, calls }
}

/** As PostgREST sends it: numerics as strings. */
const ROW = {
  id: 7,
  day: '2026-12-11',
  rank: 2,
  symbol: 'ZSRG',
  name: null,
  chance: '0.71',
  high_mid_pct: '9.2',
  prev_close: '1.36',
  prev_change: '0.153',
  spread_pct: '2.1',
  open: '2',
  high: '2.24',
  close: '2.05',
  status: 'hit',
  result_pct: '5',
  model_rank: 4,
  premarket_status: 'priced',
  premarket_price: '1.71',
  premarket_move: '0.25',
  premarket_at: '2026-12-11T13:25:00+00:00',
  short_ratio: '0.6123',
  short_dev: '0.1874',
  pm_dollars: '412345.5',
  vol_ratio: '4.21',
  pm_range: '0.3125',
  sec_news: false,
}

describe('loadChance', () => {
  it("selects each pick's short-volume reading and gives numbers, or null without one", async () => {
    const unread = { ...ROW, id: 8, rank: 3, symbol: 'ZNRD', short_ratio: null, short_dev: null }
    const { client, calls } = fakeClient({
      plus5_picks: [
        { data: [ROW, unread], error: null },
        { data: [ROW, unread], error: null },
      ],
    })
    const data = await loadChance(client)
    expect(data.lists[0].picks.map((p) => [p.symbol, p.shortRatio, p.shortDev])).toEqual([
      ['ZSRG', 0.6123, 0.1874],
      ['ZNRD', null, null],
    ])
    expect(data.settled.map((p) => [p.shortRatio, p.shortDev])).toEqual([
      [0.6123, 0.1874],
      [null, null],
    ])
    const selects = calls.filter((c) => c.table === 'plus5_picks' && c.method === 'select').map((c) => String(c.args[0]))
    expect(selects).toHaveLength(2)
    expect(selects.every((s) => s.includes('short_ratio, short_dev') && !s.includes('*'))).toBe(true)
  })

  it("selects each pick's pre-market volume and range readings and gives numbers, or null without them", async () => {
    // a row from before migration 0038 sends the columns as null
    const old = { ...ROW, id: 8, rank: 3, symbol: 'ZOLD', pm_dollars: null, vol_ratio: null, pm_range: null }
    const { client, calls } = fakeClient({
      plus5_picks: [
        { data: [ROW, old], error: null },
        { data: [ROW, old], error: null },
      ],
    })
    const data = await loadChance(client)
    expect(data.lists[0].picks.map((p) => [p.symbol, p.pmDollars, p.volRatio, p.pmRange])).toEqual([
      ['ZSRG', 412345.5, 4.21, 0.3125],
      ['ZOLD', null, null, null],
    ])
    expect(data.settled.map((p) => [p.pmDollars, p.volRatio, p.pmRange])).toEqual([
      [412345.5, 4.21, 0.3125],
      [null, null, null],
    ])
    const selects = calls.filter((c) => c.table === 'plus5_picks' && c.method === 'select').map((c) => String(c.args[0]))
    expect(selects).toHaveLength(2)
    expect(selects.every((s) => s.includes('pm_dollars, vol_ratio, pm_range'))).toBe(true)
  })

  it("selects each pick's SEC news reading as true, false, or null when it was not read", async () => {
    // below the model's top 3, SEC down, or a row from before migration 0039: null
    const news = { ...ROW, id: 9, rank: 2, symbol: 'ZNWS', sec_news: true }
    const unread = { ...ROW, id: 10, rank: 3, symbol: 'ZUNR', sec_news: null }
    const { client, calls } = fakeClient({
      plus5_picks: [
        { data: [ROW, news, unread], error: null },
        { data: [ROW, news, unread], error: null },
      ],
    })
    const data = await loadChance(client)
    expect(data.lists[0].picks.map((p) => [p.symbol, p.secNews])).toEqual([
      ['ZSRG', false],
      ['ZNWS', true],
      ['ZUNR', null],
    ])
    expect(data.settled.map((p) => p.secNews)).toEqual([false, true, null])
    const selects = calls.filter((c) => c.table === 'plus5_picks' && c.method === 'select').map((c) => String(c.args[0]))
    expect(selects.every((s) => s.includes('pm_range, sec_news'))).toBe(true)
  })
})
