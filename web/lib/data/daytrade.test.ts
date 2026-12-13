import { describe, expect, it, vi } from 'vitest'
import type { Supabase } from '../supabase/server'

vi.mock('server-only', () => ({}))
const { loadDaytrade, loadDaytradeToday } = await import('./daytrade')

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
      calls.push({ table, method: 'from', args: [] })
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

const TODAY = '2026-12-11'
const DONE = ['2026-12-10', '2026-12-09']
const SETTINGS = { daytrade_max_loss_cad: 50, usd_fx_fee_pct: 1.5, crypto_fee_pct: 0.5, tfsa_round_trips_warn: 3, tfsa_short_hold_share_warn: 0.3 }

/** One summed row of the daytrade_record view, as PostgREST sends it (numeric sums arrive as numbers). */
const group = (over: Record<string, unknown> = {}) => ({
  day: DONE[0],
  status: 'stop',
  skill: false,
  best: false,
  no_replay: false,
  other_skip: false,
  signals: 900,
  gross_n: 900,
  gross_sum: -900,
  net_n: 900,
  net_sum: -990,
  ...over,
})

const tables = (calls: { table: string; method: string }[]) => calls.filter((c) => c.method === 'from').map((c) => c.table)

describe('loadDaytradeToday (the Today page)', () => {
  it("reads today's row and signals only, never the track record", async () => {
    const { client, calls } = fakeClient({
      daytrade_days: [{ data: [{ day: TODAY, status: 'scanning', cycles: 2, last_update: null, scanned: 1, usable: 1, candidates: 0, error: null }], error: null }],
    })
    const today = await loadDaytradeToday(client, TODAY)
    expect(today.day?.status).toBe('scanning')
    expect(today.signals).toEqual([])
    expect(tables(calls).sort()).toEqual(['daytrade_days', 'daytrade_signals'])
  })
})

describe('loadDaytrade (the Day trade page)', () => {
  it('reads the track record summed by the daytrade_record view, over the finished days', async () => {
    const { client, calls } = fakeClient({
      daytrade_days: [{ data: [], error: null }, { data: DONE.map((day) => ({ day })), error: null }],
      settings: [{ data: SETTINGS, error: null }],
      daytrade_record: [
        { data: [group(), group({ status: 'target', skill: true, signals: 1, gross_n: 1, gross_sum: 2, net_n: 1, net_sum: 1.9 })], error: null },
      ],
    })
    const data = await loadDaytrade(client, TODAY)
    expect(data.record.passed.last20).toMatchObject({ days: 2, count: 900, stop: 900, avgGrossR: -1, avgNetR: -1.1, sumNetR: -990 })
    expect(data.record.skill.last20).toMatchObject({ count: 1, target: 1, avgNetR: 1.9 })
    expect(calls).toContainEqual({ table: 'daytrade_record', method: 'in', args: ['day', DONE] })
    // today's signals only: the record does not read every signal
    expect(tables(calls).filter((t) => t === 'daytrade_signals')).toHaveLength(1)
  })

  it('reads every signal instead while the view is missing (migration 0033 not applied yet)', async () => {
    const { client } = fakeClient({
      daytrade_days: [{ data: [], error: null }, { data: DONE.map((day) => ({ day })), error: null }],
      settings: [{ data: SETTINGS, error: null }],
      daytrade_record: [{ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.daytrade_record' in the schema cache" } }],
      daytrade_signals: [
        { data: [], error: null }, // today's
        {
          data: [
            { day: DONE[0], status: 'stop', gross_r: -1, net_r: -1.1, skill_rank: null, best_rank: null, skipped: null },
            { day: DONE[1], status: 'target', gross_r: 2, net_r: 1.9, skill_rank: 1, best_rank: null, skipped: null },
          ],
          error: null,
        },
      ],
    })
    const data = await loadDaytrade(client, TODAY)
    expect(data.record.passed.last20).toMatchObject({ count: 1, stop: 1 })
    expect(data.record.skill.last20).toMatchObject({ count: 1, target: 1 })
  })

  it('throws any other error from the view', async () => {
    const { client } = fakeClient({
      daytrade_days: [{ data: [], error: null }, { data: DONE.map((day) => ({ day })), error: null }],
      settings: [{ data: SETTINGS, error: null }],
      daytrade_record: [{ data: null, error: { message: 'JWT expired' } }],
    })
    await expect(loadDaytrade(client, TODAY)).rejects.toThrow('JWT expired')
  })

  it('skips the record before the first finished day', async () => {
    const { client, calls } = fakeClient({ settings: [{ data: SETTINGS, error: null }] })
    const data = await loadDaytrade(client, TODAY)
    expect(data.record.costs.last60.days).toBe(0)
    expect(tables(calls)).not.toContain('daytrade_record')
  })
})
