import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchOvernightNow, mergeOvernight, overnightMessage, parseOvernightLatest } from './overnight-now'
import type { NowQuote } from './spikes-now'

const yahoo = (price: number, at: string): NowQuote => ({ price, dayHigh: null, open: null, at })
const night = (price: number, at: string): NowQuote => ({ price, dayHigh: null, open: null, at, overnight: true })

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('the overnight answer', () => {
  it('reads each latest trade, its time cut to the millisecond', () => {
    const body = {
      trades: {
        ENSC: { p: 0.31, t: '2026-12-22T02:03:17.123456789Z', s: 2200 },
        VBIO: { p: 1.87, t: '2026-12-22T02:10:06Z' },
        BAD1: { p: 0, t: '2026-12-22T02:10:06Z' },
        BAD2: { p: 1.2, t: 'yesterday' },
        BAD3: null,
      },
    }
    expect(parseOvernightLatest(body)).toEqual({
      ENSC: night(0.31, '2026-12-22T02:03:17.123Z'),
      VBIO: night(1.87, '2026-12-22T02:10:06.000Z'),
    })
    expect(parseOvernightLatest(null)).toEqual({})
    expect(parseOvernightLatest({ trades: null })).toEqual({})
  })
})

describe('the overnight fetch', () => {
  const ok = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }))

  it('asks nothing without the Alpaca keys', async () => {
    vi.stubEnv('ALPACA_API_KEY_ID', '')
    vi.stubEnv('ALPACA_API_SECRET_KEY', '')
    const fetchImpl = ok({ trades: {} })
    expect(await fetchOvernightNow(['ENSC'], fetchImpl)).toBe('off')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('asks the overnight feed once for every symbol, with the keys', async () => {
    vi.stubEnv('ALPACA_API_KEY_ID', 'key-id')
    vi.stubEnv('ALPACA_API_SECRET_KEY', 'key-secret')
    vi.stubEnv('ALPACA_DATA_URL', 'http://stub')
    const fetchImpl = ok({ trades: { ENSC: { p: 0.31, t: '2026-12-22T02:03:17Z' } } })
    expect(await fetchOvernightNow(['ENSC', 'BRK.B', 'ENSC'], fetchImpl)).toEqual({ ENSC: night(0.31, '2026-12-22T02:03:17.000Z') })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://stub/v2/stocks/trades/latest?symbols=ENSC,BRK.B&feed=overnight')
    expect(init.headers).toEqual({ 'APCA-API-KEY-ID': 'key-id', 'APCA-API-SECRET-KEY': 'key-secret' })
  })

  it('says when the feed did not answer', async () => {
    vi.stubEnv('ALPACA_API_KEY_ID', 'key-id')
    vi.stubEnv('ALPACA_API_SECRET_KEY', 'key-secret')
    const refused = vi.fn(async () => new Response('', { status: 403 }))
    expect(await fetchOvernightNow(['ENSC'], refused)).toBe('failed')
  })
})

describe('the merge', () => {
  const now = '2026-12-22T02:30:00Z' // Monday 9:30 PM New York time

  it("takes tonight's overnight trade when it is later than Yahoo's last", () => {
    const y = { ENSC: yahoo(0.42, '2026-12-22T00:55:00Z'), VBIO: yahoo(1.52, '2026-12-22T00:50:00Z') }
    const o = { ENSC: night(0.31, '2026-12-22T02:03:17Z'), CGEM: night(10.2, '2026-12-22T02:06:38Z') }
    expect(mergeOvernight(y, o, now)).toEqual({ ENSC: o.ENSC, VBIO: y.VBIO, CGEM: o.CGEM })
  })

  it("leaves out an earlier night's trade", () => {
    const y = { CIRC: yahoo(0.26, '2026-12-22T00:55:00Z') }
    const o = { CIRC: night(0.26, '2026-12-16T02:07:28Z'), VNTG: night(0.54, '2026-12-21T01:12:45Z') }
    expect(mergeOvernight(y, o, now)).toEqual({ CIRC: y.CIRC })
  })

  it("keeps Yahoo's alone when the feed is off or failed", () => {
    const y = { ENSC: yahoo(0.42, '2026-12-22T00:55:00Z') }
    expect(mergeOvernight(y, 'off', now)).toEqual(y)
    expect(mergeOvernight(y, 'failed', now)).toEqual(y)
  })
})

describe('the overnight message', () => {
  const y = yahoo(0.42, '2026-12-22T00:55:00Z')
  const o = night(0.31, '2026-12-22T02:03:17Z')

  it.each([
    [{ A: o, B: o, C: y }, {}, 3, 'Live prices for 3 of 3: 2 from overnight trading, about 15 minutes late; 1 not traded since 8:00 PM.'],
    [{ A: o, B: o }, {}, 2, 'Live prices for 2 of 2: 2 from overnight trading, about 15 minutes late.'],
    [{ A: y }, {}, 2, 'Live prices for 1 of 2: none has traded since 8:00 PM yet.'],
    [{ A: y }, 'off', 1, "Last prices before 8:00 PM for 1 of 1: overnight prices aren't connected yet."],
    [{ A: y }, 'failed', 1, "Last prices before 8:00 PM for 1 of 1: the overnight feed didn't answer."],
    [{ A: o }, {}, 61, 'Live prices for 1 of 60: 1 from overnight trading, about 15 minutes late. Only the first 60 of 61 were asked.'],
  ] as const)('says what it priced (%#)', (quotes, overnight, total, message) => {
    expect(overnightMessage(quotes, overnight, total)).toEqual({ ok: true, message })
  })

  it('fails with nothing priced', () => {
    expect(overnightMessage({}, {}, 3)).toEqual({ ok: false, message: "No live prices: Yahoo and the overnight feed didn't answer." })
  })
})
