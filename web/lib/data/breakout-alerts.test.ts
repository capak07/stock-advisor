import { describe, expect, it, vi } from 'vitest'
import type { Supabase } from '../supabase/server'

vi.mock('server-only', () => ({}))
const { loadBreakouts } = await import('./breakout-alerts')

type Answer = { data: unknown; error: { code?: string; message: string } | null }

/** Each `from(table)` answers the next of that table's answers, whatever the filters, and records the calls. */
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

const DAY = {
  day: '2026-12-22',
  first_check_at: '2026-12-22T14:30:45+00:00',
  last_check_at: '2026-12-22T15:41:10+00:00',
  checks: 70,
  watched: 84,
  movers: 12,
  answered: 50,
  asked: 52,
  note: null,
}

/** As PostgREST sends it: numerics as strings. */
const ROW = {
  day: '2026-12-22',
  symbol: 'EZGO',
  seen_at: '2026-12-22T14:37:05+00:00',
  crossed_at: null,
  listed: true,
  lists: 'Spike watch',
  open: '2.46',
  prev_close: '2.4',
  alert_price: '2.95',
  move: '0.199',
  dollars: '8000000',
  high_after: '5.9',
  high_at: '2026-12-22T17:45:00+00:00',
  last_price: '5.31',
  last_at: '2026-12-22T19:00:00+00:00',
  close: null,
  settled_at: null,
  float_shares: '1190000',
  float_source: 'yahoo',
  float_value: '2856000',
}

describe('loadBreakouts', () => {
  it('reads the newest days and their alerts, numerics as numbers', async () => {
    const { client, calls } = fakeClient({
      breakout_days: [{ data: [DAY, { ...DAY, day: '2026-12-21' }], error: null }],
      breakout_alerts: [{ data: [ROW, { ...ROW, day: '2026-12-21', symbol: 'BGLC' }], error: null }],
    })
    const data = await loadBreakouts(client)
    expect(data?.days.map((d) => d.day)).toEqual(['2026-12-22', '2026-12-21'])
    expect(data?.alerts.map((a) => [a.day, a.symbol])).toEqual([
      ['2026-12-22', 'EZGO'],
      ['2026-12-21', 'BGLC'],
    ])
    const [ezgo] = data!.alerts
    expect([ezgo.alertPrice, ezgo.open, ezgo.highAfter, ezgo.close, ezgo.crossedAt]).toEqual([2.95, 2.46, 5.9, null, null])
    expect(calls.find((c) => c.table === 'breakout_alerts' && c.method === 'in')?.args).toEqual([
      'day',
      ['2026-12-22', '2026-12-21'],
    ])
  })

  it('reads each alert’s float, and none for an alert stored before the readings existed', async () => {
    const { client, calls } = fakeClient({
      breakout_days: [{ data: [DAY], error: null }],
      breakout_alerts: [
        { data: [ROW, { ...ROW, symbol: 'OLD', float_shares: null, float_source: null, float_value: null }], error: null },
      ],
    })
    const data = await loadBreakouts(client)
    expect(data?.alerts.map((a) => [a.symbol, a.floatShares, a.floatValue, a.floatSource])).toEqual([
      ['EZGO', 1_190_000, 2_856_000, 'yahoo'],
      ['OLD', null, null, null],
    ])
    expect(calls.filter((c) => c.table === 'breakout_alerts' && c.method === 'select')).toHaveLength(1)
  })

  it('loads without the floats before migration 0047, and throws any other error of the alerts', async () => {
    const { float_shares: _s, float_source: _o, float_value: _v, ...before } = ROW
    void [_s, _o, _v]
    const missing = { code: '42703', message: 'column breakout_alerts.float_shares does not exist' }
    const { client, calls } = fakeClient({
      breakout_days: [{ data: [DAY], error: null }],
      breakout_alerts: [
        { data: null, error: missing },
        { data: [before], error: null },
      ],
    })
    const data = await loadBreakouts(client)
    expect(data?.alerts.map((a) => [a.symbol, a.alertPrice, a.floatShares, a.floatValue, a.floatSource])).toEqual([
      ['EZGO', 2.95, null, null, null],
    ])
    const selects = calls.filter((c) => c.table === 'breakout_alerts' && c.method === 'select').map((c) => String(c.args[0]))
    expect(selects).toHaveLength(2)
    expect(selects[0]).toContain('float_shares, float_source, float_value')
    expect(selects[1]).not.toContain('float_')
    for (const error of [{ code: '42703', message: 'column breakout_alerts.lists does not exist' }, { code: '500', message: 'boom' }]) {
      const broken = fakeClient({ breakout_days: [{ data: [DAY], error: null }], breakout_alerts: [{ data: null, error }] })
      await expect(loadBreakouts(broken.client)).rejects.toThrow(error.message)
    }
  })

  it('is null before migration 0040 and throws any other error', async () => {
    const missing = fakeClient({ breakout_days: [{ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.breakout_days'" } }] })
    expect(await loadBreakouts(missing.client)).toBeNull()
    const broken = fakeClient({ breakout_days: [{ data: null, error: { code: '500', message: 'boom' } }] })
    await expect(loadBreakouts(broken.client)).rejects.toThrow('boom')
  })

  it('reads no alerts when no day is checked yet', async () => {
    const { client, calls } = fakeClient({ breakout_days: [{ data: [], error: null }] })
    expect(await loadBreakouts(client)).toEqual({ days: [], alerts: [] })
    expect(calls.some((c) => c.table === 'breakout_alerts')).toBe(false)
  })
})
