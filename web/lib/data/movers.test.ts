import { describe, expect, it, vi } from 'vitest'
import type { Supabase } from '../supabase/server'

vi.mock('server-only', () => ({}))
const { loadMovers, loadNewestList } = await import('./movers')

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

/** As PostgREST sends it. */
const BUILD = {
  day: '2026-12-10',
  slot: '07:30',
  base_day: '2026-12-09',
  cutoff: '2026-12-10T12:31:00+00:00',
  universe: 5588,
  answered: 5412,
  matched: 9,
  dropped_split: 1,
  listed: 8,
  first_time: 8,
  partial: false,
  source: 'yahoo',
  settled_at: null,
}

/** As PostgREST sends it: numerics as strings. */
const ROW = {
  day: '2026-12-10',
  symbol: 'ZCN',
  name: 'Zcn Holdings',
  base_close: '0.3124',
  base_dollar: null,
  first_slot: '07:30',
  first_rank: 1,
  first_price: '0.7751',
  first_price_at: '2026-12-10T12:30:00+00:00',
  first_move: '1.4811',
  last_slot: '08:30',
  last_rank: 2,
  last_price: '0.95',
  last_price_at: '2026-12-10T13:30:00+00:00',
  last_move: '2.041',
  last_active: 6,
  slots: ['07:30', '08:30'],
  r_open: null,
  r_high: null,
  r_low: null,
  r_close: null,
  high_change: null,
  close_change: null,
  up30: null,
  up50: null,
  listed_high: null,
  listed_high_change: null,
  listed_high_at: null,
  pre_high: null,
  pre_high_change: null,
  pre_high_at: null,
  status: 'open',
  news_title: 'Zcn wins a contract',
  news_url: 'https://finance.yahoo.com/news/z.html',
  news_at: '2026-12-10T13:30:00+00:00',
  news_checked_at: '2026-12-10T13:36:00+00:00',
}

describe('loadMovers', () => {
  it('is null when the tables are missing (migration 0030 not applied yet), without reading the stocks', async () => {
    const { client, calls } = fakeClient({
      premarket_mover_builds: [
        { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.premarket_mover_builds' in the schema cache" } },
      ],
    })
    await expect(loadMovers(client)).resolves.toBeNull()
    expect(calls.some((c) => c.table === 'premarket_movers')).toBe(false)
    expect(calls.some((c) => c.table === 'plus5_picks')).toBe(false)
  })

  it('throws any other error', async () => {
    const { client } = fakeClient({
      premarket_mover_builds: [{ data: null, error: { code: '42501', message: 'permission denied for table premarket_mover_builds' } }],
    })
    await expect(loadMovers(client)).rejects.toThrow('permission denied for table premarket_mover_builds')
  })

  it('is empty before the first list', async () => {
    const { client } = fakeClient({ premarket_mover_builds: [{ data: [], error: null }] })
    await expect(loadMovers(client)).resolves.toEqual({ mornings: [] })
  })

  it("reads where a build's bars came from, and takes anything else as Yahoo", async () => {
    const sources = async (source: unknown) => {
      const { client } = fakeClient({
        premarket_mover_builds: [
          { data: [{ day: '2026-12-10' }], error: null },
          { data: [{ ...BUILD, source }], error: null },
        ],
        premarket_movers: [{ data: [], error: null }],
      })
      return (await loadMovers(client))!.mornings[0].builds[0].source
    }
    expect(await sources('alpaca')).toBe('alpaca')
    expect(await sources('replay')).toBe('replay')
    expect(await sources('yahoo')).toBe('yahoo')
    expect(await sources(undefined)).toBe('yahoo')
    expect(await sources('guess')).toBe('yahoo')
  })

  it('reads every build and every stock, with numbers for numerics, into mornings', async () => {
    const { client, calls } = fakeClient({
      premarket_mover_builds: [
        { data: [{ day: '2026-12-10' }], error: null },
        { data: [BUILD], error: null },
      ],
      premarket_movers: [{ data: [ROW], error: null }],
    })
    const movers = await loadMovers(client)
    expect(movers?.mornings).toHaveLength(1)
    const [morning] = movers!.mornings
    expect(morning.day).toBe('2026-12-10')
    expect(morning.builds).toEqual([
      {
        day: '2026-12-10',
        slot: '07:30',
        baseDay: '2026-12-09',
        cutoff: '2026-12-10T12:31:00+00:00',
        universe: 5588,
        answered: 5412,
        matched: 9,
        droppedSplit: 1,
        listed: 8,
        firstTime: 8,
        partial: false,
        source: 'yahoo',
        settledAt: null,
      },
    ])
    expect(morning.rows).toEqual([
      {
        day: '2026-12-10',
        symbol: 'ZCN',
        name: 'Zcn Holdings',
        baseClose: 0.3124,
        baseDollar: null,
        firstSlot: '07:30',
        firstRank: 1,
        firstPrice: 0.7751,
        firstPriceAt: '2026-12-10T12:30:00+00:00',
        firstMove: 1.4811,
        lastSlot: '08:30',
        lastRank: 2,
        lastPrice: 0.95,
        lastPriceAt: '2026-12-10T13:30:00+00:00',
        lastMove: 2.041,
        lastActive: 6,
        slots: ['07:30', '08:30'],
        rOpen: null,
        rHigh: null,
        rLow: null,
        rClose: null,
        highChange: null,
        closeChange: null,
        up30: null,
        up50: null,
        listedHigh: null,
        listedHighChange: null,
        listedHighAt: null,
        preHigh: null,
        preHighChange: null,
        preHighAt: null,
        pill: null,
        status: 'open',
        newsTitle: 'Zcn wins a contract',
        newsUrl: 'https://finance.yahoo.com/news/z.html',
        newsAt: '2026-12-10T13:30:00+00:00',
        newsCheckedAt: '2026-12-10T13:36:00+00:00',
      },
    ])
    // explicit column lists, never `*`
    const selects = calls.filter((c) => c.method === 'select').map((c) => String(c.args[0]))
    expect(selects.every((s) => !s.includes('*'))).toBe(true)
    expect(selects.some((s) => s.includes('dropped_split'))).toBe(true)
    expect(selects.some((s) => s.includes('partial, source, settled_at'))).toBe(true)
    expect(selects.some((s) => s.includes('close_change'))).toBe(true)
    expect(selects.some((s) => s.includes('news_title, news_url, news_at, news_checked_at'))).toBe(true)
    expect(selects.some((s) => s.includes('listed_high, listed_high_change, listed_high_at'))).toBe(true)
    expect(selects.some((s) => s.includes('pre_high, pre_high_change, pre_high_at'))).toBe(true)
  })

  it("marks each stock with its pill on the morning's +5% Chance list (owner 2026-12-28)", async () => {
    const pick = (symbol: string, rank: number, model_rank: number, premarket_move: string) => ({
      day: '2026-12-10',
      rank,
      symbol,
      model_rank,
      premarket_status: 'priced',
      premarket_move,
    })
    const { client, calls } = fakeClient({
      premarket_mover_builds: [
        { data: [{ day: '2026-12-10' }], error: null },
        { data: [BUILD], error: null },
      ],
      premarket_movers: [{ data: [ROW, { ...ROW, symbol: 'ZST' }, { ...ROW, symbol: 'ZNO' }], error: null }],
      // ZZZ is on +5% Chance only
      plus5_picks: [{ data: [pick('ZCN', 1, 2, '0.9000'), pick('ZST', 2, 8, '0.3000'), pick('ZNO', 3, 20, '0.2500'), pick('ZZZ', 4, 1, '0.5000')], error: null }],
    })
    const movers = await loadMovers(client)
    expect(movers!.mornings[0].rows.map((r) => [r.symbol, r.pill])).toEqual([
      ['ZCN', 'best'],
      ['ZST', 'strong'],
      ['ZNO', null],
    ])
    expect(calls.filter((c) => c.table === 'plus5_picks').map((c) => [c.method, c.args])).toEqual([
      ['select', ['day, rank, symbol, model_rank, premarket_status, premarket_move']],
      ['in', ['day', ['2026-12-10']]],
    ])
  })

  it('reads the +5% Chance picks of the mornings the page shows only: the newest and the six before it', async () => {
    const days = ['2026-12-10', '2026-12-09', '2026-12-08', '2026-12-07', '2026-12-04', '2026-12-03', '2026-12-02', '2026-12-01']
    const { client, calls } = fakeClient({
      premarket_mover_builds: [
        { data: [{ day: '2026-12-10' }], error: null },
        { data: days.flatMap((day) => [{ ...BUILD, day }, { ...BUILD, day, slot: '08:00' }]), error: null },
      ],
      premarket_movers: [{ data: [], error: null }],
    })
    await loadMovers(client)
    expect(calls.filter((c) => c.table === 'plus5_picks' && c.method === 'in').map((c) => c.args)).toEqual([['day', days.slice(0, 7)]])
  })

  it('throws when the +5% Chance picks cannot be read', async () => {
    const { client } = fakeClient({
      premarket_mover_builds: [
        { data: [{ day: '2026-12-10' }], error: null },
        { data: [BUILD], error: null },
      ],
      premarket_movers: [{ data: [ROW], error: null }],
      plus5_picks: [{ data: null, error: { code: '42501', message: 'permission denied for table plus5_picks' } }],
    })
    await expect(loadMovers(client)).rejects.toThrow('permission denied for table plus5_picks')
  })

  it('gives numbers for a settled stock', async () => {
    const settled = {
      ...ROW,
      base_dollar: '62792.4',
      r_open: '0.81',
      r_high: '1.2',
      r_low: '0.7',
      r_close: '0.8',
      high_change: '0.5482',
      close_change: '0.0321',
      up30: true,
      up50: true,
      listed_high: '1.5',
      listed_high_change: '0.9352',
      listed_high_at: '2026-12-10T13:06:00+00:00',
      pre_high: '0.9146',
      pre_high_change: '0.18',
      pre_high_at: '2026-12-10T13:43:00+00:00',
      status: 'settled',
    }
    const { client } = fakeClient({
      premarket_mover_builds: [
        { data: [{ day: '2026-12-10' }], error: null },
        { data: [{ ...BUILD, settled_at: '2026-12-10T21:40:00+00:00' }], error: null },
      ],
      premarket_movers: [{ data: [settled], error: null }],
    })
    const movers = await loadMovers(client)
    expect(movers?.mornings[0].builds[0].settledAt).toBe('2026-12-10T21:40:00+00:00')
    expect(movers?.mornings[0].rows[0]).toMatchObject({
      baseDollar: 62792.4,
      rOpen: 0.81,
      rHigh: 1.2,
      rLow: 0.7,
      rClose: 0.8,
      highChange: 0.5482,
      closeChange: 0.0321,
      up30: true,
      up50: true,
      listedHigh: 1.5,
      listedHighChange: 0.9352,
      listedHighAt: '2026-12-10T13:06:00+00:00',
      preHigh: 0.9146,
      preHighChange: 0.18,
      preHighAt: '2026-12-10T13:43:00+00:00',
      status: 'settled',
    })
  })
})

describe('loadNewestList', () => {
  it('reads one row, the newest day and slot, with its two columns', async () => {
    const { client, calls } = fakeClient({ premarket_mover_builds: [{ data: [{ day: '2026-12-10', slot: '08:00' }], error: null }] })
    await expect(loadNewestList(client)).resolves.toEqual({ day: '2026-12-10', slot: '08:00' })
    expect(calls.map((c) => [c.method, c.args])).toEqual([
      ['select', ['day, slot']],
      ['order', ['day', { ascending: false }]],
      ['order', ['slot', { ascending: false }]],
      ['limit', [1]],
    ])
  })

  it('is null with no row, a missing table or any other error: the page then stays as it is', async () => {
    const { client } = fakeClient({
      premarket_mover_builds: [
        { data: [], error: null },
        { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.premarket_mover_builds' in the schema cache" } },
        { data: null, error: { code: '42501', message: 'permission denied for table premarket_mover_builds' } },
      ],
    })
    await expect(loadNewestList(client)).resolves.toBeNull()
    await expect(loadNewestList(client)).resolves.toBeNull()
    await expect(loadNewestList(client)).resolves.toBeNull()
  })
})
