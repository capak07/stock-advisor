import { describe, expect, it, vi } from 'vitest'
import type { Supabase } from '../supabase/server'

vi.mock('server-only', () => ({}))
const { loadForecast } = await import('./extended-forecast')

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

const NIGHT = {
  day: '2026-12-07',
  result_day: '2026-12-08',
  cutoff: '2026-12-08T01:00:00+00:00',
  universe: 5588,
  answered: 5412,
  in_band: 830,
  scored: 812,
  partial: false,
  settled_at: null,
}

/** As PostgREST sends it: numerics as strings. */
const ROW = {
  day: '2026-12-07',
  symbol: 'ZF1',
  name: 'Zf One Corp',
  chance_rank: 1,
  move_rank: null,
  chance: '0.225',
  t_close: '2.23',
  day_change: '0.312',
  dollar_volume: '55400000',
  dollar_multiple: null,
  ah_move: '0.183',
  ah_bars: 12,
  r_price: null,
  r_at: null,
  end_change: null,
  high_change: null,
  spiked: null,
  status: 'open',
}

describe('loadForecast', () => {
  it('is null when the tables are missing (migration 0027 not applied yet)', async () => {
    const { client } = fakeClient({
      extended_forecast_days: [{ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.extended_forecast_days' in the schema cache" } }],
    })
    await expect(loadForecast(client)).resolves.toBeNull()
  })

  it('throws any other error', async () => {
    const { client } = fakeClient({
      extended_forecast_days: [{ data: null, error: { code: '42501', message: 'permission denied for table extended_forecast_days' } }],
    })
    await expect(loadForecast(client)).rejects.toThrow('permission denied for table extended_forecast_days')
  })

  it('is empty before the first forecast, without reading the rows', async () => {
    const { client, calls } = fakeClient({ extended_forecast_days: [{ data: [], error: null }] })
    await expect(loadForecast(client)).resolves.toEqual({ nights: [], history: [], allNights: [] })
    expect(calls.some((c) => c.table === 'extended_forecast')).toBe(false)
  })

  it("reads each night's top 10 and movers, never the raw chance, and groups them by night", async () => {
    const other = { ...ROW, day: '2026-12-04', symbol: 'ZF9', status: 'settled', end_change: '0.0018', high_change: '0.2062' }
    const { client, calls } = fakeClient({
      extended_forecast_days: [
        { data: [NIGHT, { ...NIGHT, day: '2026-12-04', result_day: '2026-12-07', settled_at: '2026-12-08T00:35:00+00:00' }], error: null },
        { data: [NIGHT, { ...NIGHT, day: '2026-12-04', result_day: '2026-12-07', settled_at: '2026-12-08T00:35:00+00:00' }], error: null },
      ],
      extended_forecast: [{ data: [ROW, other], error: null }],
    })
    const forecast = await loadForecast(client)
    expect(forecast?.nights.map((n) => [n.night.day, n.rows.map((r) => r.symbol)])).toEqual([
      ['2026-12-07', ['ZF1']],
      ['2026-12-04', ['ZF9']],
    ])
    expect(forecast?.nights[0].rows[0]).toMatchObject({ chance: 0.225, tClose: 2.23, dollarVolume: 55_400_000, dollarMultiple: null, ahBars: 12 })
    expect(forecast?.nights[0].rows[0].highChange).toBeNull()
    expect(forecast?.nights[1].rows[0]).toMatchObject({ endChange: 0.0018, highChange: 0.2062, status: 'settled' })
    expect(forecast?.history).toHaveLength(2)
    // every night, marked settled or not: the record counts a night once its top 10 and movers are settled
    expect(forecast?.allNights.map((n) => [n.day, n.settledAt])).toEqual([
      ['2026-12-07', null],
      ['2026-12-04', '2026-12-08T00:35:00+00:00'],
    ])
    expect(calls.some((c) => c.table === 'extended_forecast_days' && String(c.args[0]) === 'settled_at')).toBe(false)
    const select = calls.find((c) => c.table === 'extended_forecast' && c.method === 'select')
    expect(String(select?.args[0])).not.toContain('raw_chance')
    expect(String(select?.args[0])).toContain('end_change, high_change')
    expect(calls.find((c) => c.table === 'extended_forecast' && c.method === 'or')?.args[0]).toBe('chance_rank.lte.10,move_rank.not.is.null')
  })
})
