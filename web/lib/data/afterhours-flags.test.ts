import { describe, expect, it, vi } from 'vitest'
import type { Supabase } from '../supabase/server'

vi.mock('server-only', () => ({}))
const { loadFlags } = await import('./afterhours-flags')

type Answer = { data: unknown; error: { code?: string; message: string } | null }

/**
 * A stand-in for the Supabase client (as lib/data/afterhours-forecast.test.ts's): each `from(table)` answers the next
 * of that table's answers, whatever the filters, and records the calls made on it, numbered by query.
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
  night: '2026-12-08',
  result_day: '2026-12-09',
  close_at: '2026-12-08T21:00:00+00:00',
  builds: 31,
  first_cutoff: '2026-12-08T21:05:00+00:00',
  last_cutoff: '2026-12-08T23:41:00+00:00',
  universe: 5584,
  answered: 5412,
  in_band: 2210,
  flagged: 2,
  dropped_split: 1,
  partial: false,
  alpaca: true,
  settled_at: null,
}

const EARLIER = {
  ...NIGHT,
  night: '2026-12-07',
  result_day: '2026-12-08',
  close_at: '2026-12-07T21:00:00+00:00',
  first_cutoff: '2026-12-07T21:05:00+00:00',
  last_cutoff: '2026-12-08T12:00:00+00:00',
  flagged: 1,
  dropped_split: 0,
  settled_at: '2026-12-08T14:51:00+00:00',
}

/** As PostgREST sends it: numerics as strings. */
const ROW = {
  night: '2026-12-08',
  symbol: 'ZF2',
  name: 'Zf Two Corp',
  base: '1.25',
  met_at: '2026-12-08T22:10:00+00:00',
  listed_at: '2026-12-08T22:11:20+00:00',
  listed_price: '1.42',
  listed_move: '0.136',
  sip_listed_price: null,
  dollars_by_flag: null,
  status: 'open',
  high_change: null,
  high_at: null,
  end_change: null,
  pullback: null,
  ah_range: null,
  price_8pm: null,
  shares_out: null,
  rsplit_60: null,
  high_8pm: null,
  end_925: null,
  day_open: null,
  day_high: null,
  day_high_at: null,
  day_close: null,
}

/** Flagged earlier than ROW, at a bigger move: shown above it. */
const OLDER = { ...ROW, symbol: 'ZF1', name: null, met_at: '2026-12-08T21:35:00+00:00', listed_at: '2026-12-08T21:36:20+00:00', listed_move: '0.25' }

const SETTLED_ROW = {
  ...ROW,
  night: '2026-12-07',
  symbol: 'ZF9',
  sip_listed_price: '1.41',
  dollars_by_flag: '310000.5',
  status: 'settled',
  high_change: '-0.02',
  high_at: '2026-12-07T22:40:00+00:00',
  end_change: '-0.08',
  pullback: '0.85',
  ah_range: '0.4',
  price_8pm: '2.4',
  shares_out: '1200000',
  rsplit_60: false,
  high_8pm: '3.15',
  end_925: '1.3064',
  day_open: '1.31',
  day_high: '1.85',
  day_high_at: '2026-12-08T15:15:00+00:00',
  day_close: '1.15',
}

/** The settled query's columns only. */
const RESULT = {
  night: '2026-12-07',
  listed_price: '1.42',
  sip_listed_price: '1.41',
  dollars_by_flag: '310000.5',
  high_change: '-0.02',
  end_change: '-0.08',
  pullback: '0.9',
  ah_range: null,
  met_at: '2026-12-07T22:10:00+00:00',
  base: '1.1',
  price_8pm: '2.4',
  shares_out: null,
  rsplit_60: true,
  high_8pm: '3.15',
  end_925: '1.3064',
  day_open: '1.31',
  day_high: '1.85',
  day_high_at: '2026-12-08T15:15:00+00:00',
  day_close: '1.15',
}

describe('loadFlags', () => {
  it('returns null when the tables are missing (migration 0035 not applied yet)', async () => {
    const { client } = fakeClient({
      afterhours_flag_nights: [
        { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.afterhours_flag_nights' in the schema cache" } },
      ],
    })
    await expect(loadFlags(client)).resolves.toBeNull()
  })

  it('throws any other error', async () => {
    const { client } = fakeClient({
      afterhours_flag_nights: [{ data: null, error: { code: '42501', message: 'permission denied for table afterhours_flag_nights' } }],
    })
    await expect(loadFlags(client)).rejects.toThrow('permission denied for table afterhours_flag_nights')
  })

  it('returns three empty lists before the first night and asks nothing more', async () => {
    const { client, queries } = fakeClient({ afterhours_flag_nights: [{ data: [], error: null }] })
    await expect(loadFlags(client)).resolves.toEqual({ nights: [], settled: [], allNights: [] })
    expect(queries).toEqual([{ query: 0, table: 'afterhours_flag_nights' }])
  })

  it('reads the newest 7 nights with their flags by the move at the flag, every settled flag and every night', async () => {
    const { client, calls, queries } = fakeClient({
      afterhours_flag_nights: [
        { data: [NIGHT, EARLIER], error: null },
        { data: [NIGHT, EARLIER], error: null },
      ],
      afterhours_flags: [
        { data: [ROW, OLDER, SETTLED_ROW], error: null },
        { data: [RESULT], error: null },
      ],
    })
    const flags = await loadFlags(client)

    // the earlier flag with the bigger move first (lib/afterhours-flags sortFlags), whatever order the rows came in
    expect(flags?.nights.map((n) => [n.night.night, n.rows.map((r) => r.symbol)])).toEqual([
      ['2026-12-08', ['ZF1', 'ZF2']],
      ['2026-12-07', ['ZF9']],
    ])
    expect(flags?.nights[0].night).toEqual({
      night: '2026-12-08',
      resultDay: '2026-12-09',
      closeAt: '2026-12-08T21:00:00+00:00',
      builds: 31,
      firstCutoff: '2026-12-08T21:05:00+00:00',
      lastCutoff: '2026-12-08T23:41:00+00:00',
      universe: 5584,
      answered: 5412,
      inBand: 2210,
      flagged: 2,
      droppedSplit: 1,
      partial: false,
      alpaca: true,
      settledAt: null,
    })
    expect(flags?.nights[0].rows[1]).toEqual({
      night: '2026-12-08',
      symbol: 'ZF2',
      name: 'Zf Two Corp',
      base: 1.25,
      metAt: '2026-12-08T22:10:00+00:00',
      listedAt: '2026-12-08T22:11:20+00:00',
      listedPrice: 1.42,
      listedMove: 0.136,
      sipListedPrice: null,
      dollarsByFlag: null,
      status: 'open',
      highChange: null,
      highAt: null,
      endChange: null,
      pullback: null,
      ahRange: null,
      price8pm: null,
      sharesOut: null,
      rsplit60: null,
      high8pm: null,
      end925: null,
      dayOpen: null,
      dayHigh: null,
      dayHighAt: null,
      dayClose: null,
    })
    expect(flags?.nights[0].rows[0].name).toBeNull()
    expect(flags?.nights[1].rows[0]).toMatchObject({
      sipListedPrice: 1.41,
      dollarsByFlag: 310_000.5,
      status: 'settled',
      highChange: -0.02,
      highAt: '2026-12-07T22:40:00+00:00',
      endChange: -0.08,
      pullback: 0.85,
      ahRange: 0.4,
      price8pm: 2.4,
      sharesOut: 1_200_000,
      rsplit60: false,
      high8pm: 3.15,
      end925: 1.3064,
      dayOpen: 1.31,
      dayHigh: 1.85,
      dayHighAt: '2026-12-08T15:15:00+00:00',
      dayClose: 1.15,
    })
    expect(flags?.settled).toEqual([
      {
        night: '2026-12-07',
        listedPrice: 1.42,
        sipListedPrice: 1.41,
        dollarsByFlag: 310_000.5,
        highChange: -0.02,
        endChange: -0.08,
        pullback: 0.9,
        ahRange: null,
        metAt: '2026-12-07T22:10:00+00:00',
        base: 1.1,
        price8pm: 2.4,
        sharesOut: null,
        rsplit60: true,
        high8pm: 3.15,
        end925: 1.3064,
        dayOpen: 1.31,
        dayHigh: 1.85,
        dayHighAt: '2026-12-08T15:15:00+00:00',
        dayClose: 1.15,
      },
    ])
    expect(flags?.allNights.map((n) => [n.night, n.settledAt])).toEqual([
      ['2026-12-08', null],
      ['2026-12-07', '2026-12-08T14:51:00+00:00'],
    ])

    // the newest 7 nights, newest first
    const of = (q: number, method: string) => calls.filter((c) => c.query === q && c.method === method).map((c) => c.args)
    expect(queries.map((q) => q.table)).toEqual(['afterhours_flag_nights', 'afterhours_flags', 'afterhours_flags', 'afterhours_flag_nights'])
    expect(of(0, 'order')).toEqual([['night', { ascending: false }]])
    expect(of(0, 'limit')).toEqual([[7]])
    // those nights' rows, paged in a fixed order (the card's order is sortFlags')
    expect(of(1, 'in')).toEqual([['night', ['2026-12-08', '2026-12-07']]])
    expect(of(1, 'order')).toEqual([['night', { ascending: false }], ['symbol']])
    expect(String(of(1, 'select')[0][0])).toContain('dollars_by_flag')
    expect(String(of(1, 'select')[0][0])).toContain('high_change, high_at, end_change')
    expect(String(of(1, 'select')[0][0])).toMatch(/, pullback, ah_range, price_8pm, shares_out, rsplit_60, high_8pm, end_925, day_open, day_high, day_high_at, day_close$/)
    expect(of(1, 'range')).toEqual([[0, 999]])
    // every settled flag, as the record reads it
    expect(of(2, 'eq')).toEqual([['status', 'settled']])
    expect(of(2, 'select')).toEqual([
      ['night, listed_price, sip_listed_price, dollars_by_flag, high_change, end_change, pullback, ah_range, met_at, base, price_8pm, shares_out, rsplit_60, high_8pm, end_925, day_open, day_high, day_high_at, day_close'],
    ])
    expect(of(2, 'order')).toEqual([['night', { ascending: false }], ['symbol']])
    expect(of(2, 'range')).toEqual([[0, 999]])
    // every night, paged
    expect(of(3, 'order')).toEqual([['night', { ascending: false }]])
    expect(of(3, 'range')).toEqual([[0, 999]])
  })

  it("reads the flags without the day's columns while they are missing (migration 0048 not applied yet)", async () => {
    const missing = { data: null, error: { code: '42703', message: 'column afterhours_flags.day_open does not exist' } }
    const without = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('day_')))
    const { client, calls } = fakeClient({
      afterhours_flag_nights: [
        { data: [EARLIER], error: null },
        { data: [EARLIER], error: null },
      ],
      afterhours_flags: [missing, missing, { data: [without(SETTLED_ROW)], error: null }, { data: [without(RESULT)], error: null }],
    })
    const flags = await loadFlags(client)
    const none = { end925: 1.3064, dayOpen: null, dayHigh: null, dayHighAt: null, dayClose: null }
    expect(flags?.nights[0].rows).toHaveLength(1)
    expect(flags?.nights[0].rows[0]).toMatchObject({ symbol: 'ZF9', highChange: -0.02, high8pm: 3.15, ...none })
    expect(flags?.settled).toHaveLength(1)
    expect(flags?.settled[0]).toMatchObject({ highChange: -0.02, high8pm: 3.15, ...none })
    const selects = calls.filter((c) => c.table === 'afterhours_flags' && c.method === 'select').map((c) => String(c.args[0]))
    expect(selects.map((columns) => /day_/.test(columns))).toEqual([true, true, false, false])
    expect(selects.every((columns) => columns.includes('end_925'))).toBe(true)
  })

  it('throws any other error of the flags, asked once', async () => {
    for (const error of [{ code: '42703', message: 'column afterhours_flags.high_8pm does not exist' }, { code: '42501', message: 'permission denied' }]) {
      const { client, calls } = fakeClient({
        afterhours_flag_nights: [{ data: [EARLIER], error: null }],
        afterhours_flags: [{ data: null, error }],
      })
      await expect(loadFlags(client)).rejects.toThrow(error.message)
      expect(calls.filter((c) => c.table === 'afterhours_flags' && c.method === 'select')).toHaveLength(2) // the rows and the record's
    }
  })
})
