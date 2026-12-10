import { describe, expect, it, vi } from 'vitest'
import type { Supabase } from '../supabase/server'

vi.mock('server-only', () => ({}))
const { loadAfterhours } = await import('./afterhours-forecast')

type Answer = { data: unknown; error: { code?: string; message: string } | null }

/**
 * A stand-in for the Supabase client (as lib/data/extended-forecast.test.ts's): each `from(table)` answers the next of
 * that table's answers, whatever the filters, and records the calls made on it, numbered by query.
 */
function fakeClient(answers: Record<string, Answer[]>) {
  const calls: { query: number; table: string; method: string; args: unknown[] }[] = []
  const queries: { query: number; table: string }[] = []
  const client = {
    from(table: string) {
      const query = queries.length
      queries.push({ query, table })
      const answer = answers[table]?.shift() ?? { data: [], error: null }
      const builder: object = new Proxy(
        {},
        {
          get(_, method: string) {
            if (method === 'then') return (resolve: (a: Answer) => unknown) => resolve(answer)
            return (...args: unknown[]) => {
              calls.push({ query, table, method, args })
              return builder
            }
          },
        },
      )
      return builder
    },
  }
  return { client: client as unknown as Supabase, calls, queries }
}

const NIGHT = {
  day: '2026-12-09',
  cutoff: '2026-12-09T21:10:00+00:00',
  built_at: '2026-12-09T21:19:00+00:00',
  universe: 5588,
  answered: 5412,
  in_band: 830,
  scored: 812,
  partial: false,
  settled_at: null,
  model_version: 'm410-2026-12-10',
}

/** As PostgREST sends it: numerics as strings. */
const ROW = {
  day: '2026-12-09',
  symbol: 'ZA1',
  name: 'Za One Corp',
  chance_rank: 1,
  move_rank: null,
  chance: '0.225',
  likely_high: '0.049',
  p0: '2.3',
  p0_at: '2026-12-09T21:10:00+00:00',
  t_close: '2.23',
  day_change: '0.312',
  ah_move: null,
  dollar_volume: '55400000',
  dollar_multiple: '4.2',
  end_change: null,
  high_change: null,
  spiked: null,
  status: 'open',
}

describe('loadAfterhours', () => {
  it('is null when the tables are missing (migration 0028 not applied yet)', async () => {
    const { client } = fakeClient({
      afterhours_forecast_days: [
        { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.afterhours_forecast_days' in the schema cache" } },
      ],
    })
    await expect(loadAfterhours(client)).resolves.toBeNull()
  })

  it('throws any other error', async () => {
    const { client } = fakeClient({
      afterhours_forecast_days: [{ data: null, error: { code: '42501', message: 'permission denied for table afterhours_forecast_days' } }],
    })
    await expect(loadAfterhours(client)).rejects.toThrow('permission denied for table afterhours_forecast_days')
  })

  it('is empty before the first night, without reading the rows', async () => {
    const { client, calls } = fakeClient({ afterhours_forecast_days: [{ data: [], error: null }] })
    await expect(loadAfterhours(client)).resolves.toEqual({ nights: [], history: [], allNights: [] })
    expect(calls.some((c) => c.table === 'afterhours_forecast')).toBe(false)
    expect(calls).toContainEqual(expect.objectContaining({ table: 'afterhours_forecast_days', method: 'eq', args: ['missed', false] }))
  })

  it("reads each night's top 10 and movers, never the raw chance or a missed night, and groups them by night", async () => {
    const earlier = { ...NIGHT, day: '2026-12-08', cutoff: '2026-12-08T21:10:00+00:00', settled_at: '2026-12-09T01:35:00+00:00' }
    const other = {
      ...ROW,
      day: '2026-12-08',
      symbol: 'ZA9',
      // built before the likely high was stored
      likely_high: null,
      ah_move: '0.031',
      status: 'settled',
      spiked: true,
      end_change: '0.041',
      high_change: '0.25',
    }
    const { client, calls, queries } = fakeClient({
      afterhours_forecast_days: [
        { data: [NIGHT, earlier], error: null },
        { data: [NIGHT, earlier], error: null },
      ],
      afterhours_forecast: [{ data: [ROW, other], error: null }],
    })
    const forecast = await loadAfterhours(client)
    expect(forecast?.nights.map((n) => [n.night.day, n.rows.map((r) => r.symbol)])).toEqual([
      ['2026-12-09', ['ZA1']],
      ['2026-12-08', ['ZA9']],
    ])
    expect(forecast?.nights[0].night).toEqual({
      day: '2026-12-09',
      cutoff: '2026-12-09T21:10:00+00:00',
      builtAt: '2026-12-09T21:19:00+00:00',
      universe: 5588,
      answered: 5412,
      inBand: 830,
      scored: 812,
      partial: false,
      settledAt: null,
      modelVersion: 'm410-2026-12-10',
    })
    expect(forecast?.nights[0].rows[0]).toEqual({
      day: '2026-12-09',
      symbol: 'ZA1',
      name: 'Za One Corp',
      chanceRank: 1,
      moveRank: null,
      chance: 0.225,
      likelyHigh: 0.049,
      p0: 2.3,
      p0At: '2026-12-09T21:10:00+00:00',
      tClose: 2.23,
      dayChange: 0.312,
      ahMove: null,
      dollarVolume: 55_400_000,
      dollarMultiple: 4.2,
      endChange: null,
      highChange: null,
      spiked: null,
      status: 'open',
    })
    expect(forecast?.nights[1].rows[0]).toMatchObject({ ahMove: 0.031, endChange: 0.041, highChange: 0.25, status: 'settled' })
    expect(forecast?.nights[1].rows[0]).toMatchObject({ likelyHigh: null })
    expect(forecast?.history).toHaveLength(2)
    expect(forecast?.allNights.map((n) => [n.day, n.settledAt])).toEqual([
      ['2026-12-09', null],
      ['2026-12-08', '2026-12-09T01:35:00+00:00'],
    ])

    // every query on the nights filters out the missed markers, and reads the model that built each night
    const nightQueries = queries.filter((q) => q.table === 'afterhours_forecast_days')
    expect(nightQueries).toHaveLength(2)
    for (const q of nightQueries) {
      expect(calls.filter((c) => c.query === q.query && c.method === 'eq').map((c) => c.args)).toContainEqual(['missed', false])
      expect(String(calls.find((c) => c.query === q.query && c.method === 'select')?.args[0])).toContain('model_version')
    }
    const select = calls.find((c) => c.table === 'afterhours_forecast' && c.method === 'select')
    expect(String(select?.args[0])).not.toContain('raw_chance')
    expect(String(select?.args[0])).toContain('end_change, high_change')
    expect(String(select?.args[0])).toContain('likely_high')
    expect(calls.find((c) => c.table === 'afterhours_forecast' && c.method === 'or')?.args[0]).toBe('chance_rank.lte.10,move_rank.not.is.null')
  })
})
