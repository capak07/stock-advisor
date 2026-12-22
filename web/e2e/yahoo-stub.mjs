// A stand-in for Yahoo's chart endpoint (lib/intraday.ts, lib/runners-live.ts), so the browser tests never call Yahoo.
// 5-minute bars: every symbol gets the same morning, Mon 2026-11-23 from 9:30 to 10:30 New York time, 13 bars rising
// from 100 to 112 after a previous close of 100; a `.TO` stock or a `-CAD` coin is in CAD, anything else in USD.
// Daily bars (`interval=1d`, the runners): the 30 weekdays up to the last one before today in Toronto, each opening at
// 1.40 (high 1.50, low 1.30, close 1.45), in USD, with the latest price 1.45 and the day's high 1.50 (Spike watch's
// Now). So a runner signal on the last weekday has no bar after it yet, and
// one on the weekday before has exactly one, closed. NOPE fails. A symbol starting AH (Pre & after hours' Price now)
// trades after hours instead: the same 13 bars from 4:00 to 5:00 PM that day, after a close of 100 (Yahoo's
// regular-market price, at 4:00 PM) and a previous close of 90.
// It also stands in for Alpaca's overnight latest trades (lib/overnight-now.ts, `/v2/stocks/trades/latest`), refused
// without the key headers: AH01 traded at US$120 at 8:10 PM New York time that Monday night and AH03 at US$99 at
// 8:12 PM; ZH02's latest overnight trade is a week older (US$9); any other symbol has none.
import { createServer } from 'node:http'

const OPEN = 1795444200 // 2026-11-23 9:30 New York time
const CLOSE = OPEN + 390 * 60
const DAY_MS = 86_400_000

/** The 30 weekdays before today in Toronto, oldest first, as epoch seconds at 15:00 UTC (inside the New York day). */
function weekdayStamps() {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })
  const stamps = []
  for (let t = Date.parse(`${today}T12:00:00Z`) - DAY_MS; stamps.length < 30; t -= DAY_MS) {
    const weekday = new Date(t).getUTCDay()
    if (weekday !== 0 && weekday !== 6) stamps.unshift(Math.floor(t / 1000) + 3 * 3600) // 15:00 UTC: the New York day
  }
  return stamps
}

function daily() {
  const times = weekdayStamps()
  const bars = (v) => times.map(() => v)
  return {
    chart: {
      result: [
        {
          meta: { currency: 'USD', regularMarketTime: times.at(-1) + 6 * 3600, regularMarketPrice: 1.45, regularMarketDayHigh: 1.5 },
          timestamp: times,
          indicators: { quote: [{ open: bars(1.4), high: bars(1.5), low: bars(1.3), close: bars(1.45) }] },
        },
      ],
    },
  }
}

const OVERNIGHT = {
  AH01: { p: 120, t: '2026-11-24T01:10:00.123456789Z', s: 100 },
  AH03: { p: 99, t: '2026-11-24T01:12:00Z', s: 100 },
  ZH02: { p: 9, t: '2026-11-17T02:00:00Z', s: 100 },
}

/** Alpaca's latest overnight trades for the symbols asked; a 403 without the key headers. */
function overnight(req, res, url) {
  if (!req.headers['apca-api-key-id'] || !req.headers['apca-api-secret-key'] || url.searchParams.get('feed') !== 'overnight') {
    res.statusCode = 403
    return res.end()
  }
  const asked = (url.searchParams.get('symbols') ?? '').split(',')
  const trades = Object.fromEntries(asked.filter((s) => s in OVERNIGHT).map((s) => [s, OVERNIGHT[s]]))
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ trades }))
}

createServer((req, res) => {
  const url = new URL(req.url, 'http://stub')
  if (url.pathname === '/v2/stocks/trades/latest') return overnight(req, res, url)
  const symbol = decodeURIComponent(new URL(req.url, 'http://stub').pathname.split('/').pop() ?? '')
  if (symbol === 'health') return res.end('ok')
  if (symbol === 'NOPE') {
    res.statusCode = 500
    return res.end()
  }
  if (new URL(req.url, 'http://stub').searchParams.get('interval') === '1d') {
    res.setHeader('content-type', 'application/json')
    return res.end(JSON.stringify(daily()))
  }
  const after = symbol.startsWith('AH')
  const times = Array.from({ length: 13 }, (_, i) => (after ? CLOSE : OPEN) + i * 300)
  const body = {
    chart: {
      result: [
        {
          meta: {
            currency: /\.TO$|-CAD$/.test(symbol) ? 'CAD' : 'USD',
            chartPreviousClose: after ? 90 : 100,
            tradingPeriods: [[{ start: OPEN, end: CLOSE }]],
            ...(after ? { regularMarketPrice: 100, regularMarketTime: CLOSE } : {}),
          },
          timestamp: times,
          indicators: { quote: [{ close: times.map((_, i) => 100 + i) }] },
        },
      ],
    },
  }
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}).listen(3101, '127.0.0.1')
