import type { Page, Request } from '@playwright/test'
import postgres, { type JSONValue } from 'postgres'
import { addDays, todayInToronto } from '../lib/dates'
import { nyTime } from '../lib/daytrade'
import type { FlagNight, FlagRow } from '../lib/afterhours-flags'
import type { AhNight, AhRow } from '../lib/afterhours-forecast'
import type { ChancePick } from '../lib/chance'
import type { ExtendedDay, ExtendedRow } from '../lib/extended'
import type { ForecastNight, ForecastRow } from '../lib/extended-forecast'
import type { MoverBuild, MoverRow, MoverSlot } from '../lib/movers'
import type { SpikeDay, SpikeRow } from '../lib/spikes'
import { weekStart, type Weekly5Pick } from '../lib/weekly5'
import type { Backtest, BacktestReport, Runner } from '../lib/runners'
import { localStack } from './stack'

const DB_URL = localStack().DB_URL
// These helpers truncate tables: refuse anything but a database on this machine.
if (!/@(127\.0\.0\.1|localhost):/.test(DB_URL)) throw new Error(`Refusing to seed a database that isn't local: ${DB_URL}`)

/** Direct SQL on the local stack's database, as its superuser, for seeding and checking. */
export const sql = postgres(DB_URL, { onnotice: () => {} })

/** Everything the owner or a run writes, emptied between tests. Users and app_config stay. */
export async function resetData() {
  // runs cascades to source_health, features_live, predictions, picks, verdicts and screen ranks; models to model_files
  await sql`truncate lots, sells, watchlist, runs, daily_closes, fx_rates, symbols, news_items, sources, models,
            filings, financial_quarters, earnings_reports, insider_trades, price_alerts, daytrade_days, daytrade_signals, screen_ranks,
            avoid_checks, runner_signals, runner_backtests, runner_rules, plus5_models, plus5_order_models, plus5_picks, weekly5_models, weekly5_picks,
            spike_watch, spike_days, spike_floats, extended_watch, extended_days, extended_forecast, extended_forecast_days,
            afterhours_forecast, afterhours_forecast_days, premarket_movers, premarket_mover_builds,
            afterhours_flags, afterhours_flag_nights, stock_splits, split_counts
            restart identity cascade`
  await sql`update settings set usd_fx_fee_pct = 1.5, crypto_fee_pct = 2.0, tfsa_round_trips_warn = 24,
            tfsa_short_hold_share_warn = 0.5,
            daytrade_max_loss_cad = 50, daytrade_spread_pct = 0.10, runners_max_loss_cad = 50, marginal_tax_pct = null, updated_at = now() where id = 1`
}

export const today = () => todayInToronto()
export const daysAgo = (n: number) => addDays(today(), -n)

/** Weekdays from `from` to yesterday. */
export function weekdays(from: string): string[] {
  const days: string[] = []
  for (let day = from; day < today(); day = addDays(day, 1)) {
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay()
    if (weekday !== 0 && weekday !== 6) days.push(day)
  }
  return days
}

export async function seedSymbols(rows: { symbol: string; market: 'US' | 'TSX'; name: string }[]) {
  for (const r of rows) {
    await sql`insert into symbols (symbol, asset_type, market, name, exchange)
              values (${r.symbol}, 'stock', ${r.market}, ${r.name}, ${r.market === 'TSX' ? 'TSX' : 'NYSE'})`
  }
}

/** Coins in the stored coin list, as the pipeline's daily CoinGecko refresh writes them. */
export async function seedCoins(rows: { symbol: string; name: string; marketCap: number }[]) {
  for (const r of rows) {
    await sql`insert into symbols (symbol, asset_type, name, exchange, market_cap)
              values (${r.symbol}, 'crypto', ${r.name}, 'CoinGecko', ${r.marketCap})`
  }
}

/** A close for every day, rising by `step` a day from `start`. */
export async function seedCloses(
  symbol: string,
  assetType: 'stock' | 'crypto',
  currency: 'USD' | 'CAD',
  days: string[],
  start: number,
  step: number,
) {
  const rows = days.map((day, i) => ({ symbol, asset_type: assetType, day, close: start + step * i, currency }))
  if (rows.length) await sql`insert into daily_closes ${sql(rows)}`
}

export async function seedFx(days: string[], usdCad = 1.37) {
  const rows = days.map((day) => ({ day, usd_cad: usdCad }))
  if (rows.length) await sql`insert into fx_rates ${sql(rows)}`
}

export async function seedLot(lot: {
  account: string
  symbol: string
  asset_type: 'stock' | 'crypto'
  qty: number
  price: number
  currency: 'USD' | 'CAD'
  fx_rate_cad?: number | null
  bought_at: string
}) {
  await sql`insert into lots ${sql({ fx_rate_cad: null, ...lot })}`
}

export async function seedSell(sell: {
  account: string
  symbol: string
  asset_type: 'stock' | 'crypto'
  qty: number
  price: number
  currency: 'USD' | 'CAD'
  /** Required for a USD sell. */
  fx_rate_cad?: number
  sold_at: string
}) {
  await sql`insert into sells ${sql({ fx_rate_cad: null, ...sell })}`
}

export async function seedRun(run: {
  kind: 'pre_open' | 'pre_close' | 'early_close'
  status: 'success' | 'degraded' | 'failed' | 'running'
  published: boolean
  finished: string
  summary?: JSONValue
}) {
  const finished = new Date(run.finished)
  const [row] = await sql`insert into runs (kind, et_date, started_at, finished_at, status, published, sources_ok, sources_total, summary)
            values (${run.kind}, ${todayInToronto(finished)}, ${new Date(finished.getTime() - 15 * 60_000)}, ${finished},
                    ${run.status}, ${run.published}, 30, 33, ${sql.json(run.summary ?? {})}) returning id`
  return row.id as number
}

/** A split a run stored: `ratio` is new shares per old one, 0.05 for 1-for-20. `counted` is false for a spin-off. */
export async function seedSplit(split: { symbol: string; day: string; ratio: number; counted?: boolean }) {
  await sql`insert into stock_splits ${sql({ counted: true, ...split })}`
}

/** A run's action for one holding, as the pipeline's portfolio stage writes it. */
export async function seedHoldingAction(
  runId: number,
  row: {
    account: string
    symbol: string
    asset_type: 'stock' | 'crypto'
    action: 'sell' | 'trim' | 'add' | 'hold'
    review?: boolean
    reasons: string[]
    warnings?: string[]
    trailing_stop?: number | null
    q10?: number | null
    q50?: number | null
    q90?: number | null
    horizon_days?: number | null
    exit_by?: string | null
    risk_level?: 'low' | 'medium' | 'high' | 'very_high' | null
    ref_price?: number | null
    /** The stored plan, snake_case as the pipeline writes it (migration 0016); null when omitted. */
    exit_plan?: Record<string, unknown> | null
  },
) {
  const { reasons, warnings = [], exit_plan = null, ...rest } = row
  await sql`insert into holding_actions ${sql({
    run_id: runId,
    review: false,
    ref_price: null,
    trailing_stop: null,
    q10: null,
    q50: null,
    q90: null,
    horizon_days: null,
    exit_by: null,
    risk_level: null,
    ...rest,
    reasons: sql.json(reasons),
    warnings: sql.json(warnings),
    exit_plan: exit_plan === null ? null : sql.json(exit_plan as JSONValue),
  })}`
}

/** A small registry like the pipeline's: US-only filings, a source for both markets, a coin source. */
export const SOURCES = [
  { name: 'yfinance_bars', category: 'prices', core: true, cadence: 'per_run', asset_types: ['stock'], markets: ['TSX', 'US'] },
  { name: 'google_news', category: 'news', core: true, cadence: 'per_run', asset_types: ['crypto', 'stock'], markets: ['TSX', 'US'] },
  { name: 'sec_form4', category: 'fundamentals', core: false, cadence: 'daily', asset_types: ['stock'], markets: ['US'] },
  { name: 'sec_8k', category: 'catalysts', core: false, cadence: 'daily', asset_types: ['stock'], markets: ['US'] },
  { name: 'coingecko', category: 'prices', core: true, cadence: 'per_run', asset_types: ['crypto'], markets: [] },
]

export async function seedSources() {
  await sql`insert into sources ${sql(SOURCES, 'name', 'category', 'core', 'cadence', 'asset_types', 'markets')}`
}

/** Health rows for a run, or for a daily check when `runId` is null. */
export async function seedHealth(
  runId: number | null,
  attemptedAt: string,
  rows: { source: string; status: string; latency_ms?: number; records?: number; error?: string; consecutive_failures?: number }[],
) {
  for (const r of rows) {
    await sql`insert into source_health ${sql({
      run_id: runId,
      context: runId === null ? 'health' : 'run',
      latency_ms: 100,
      records: 10,
      error: null,
      consecutive_failures: 0,
      attempted_at: attemptedAt,
      ...r,
    })}`
  }
}

export async function seedNews(
  rows: { symbol: string; asset_type: 'stock' | 'crypto'; hoursAgo: number; outlet: string; url: string; title: string; sentiment: number | null }[],
) {
  for (const [i, { hoursAgo, ...r }] of rows.entries()) {
    await sql`insert into news_items ${sql({
      ...r,
      published_at: new Date(Date.now() - hoursAgo * 3_600_000),
      cluster_id: `story-${i}`,
      story_key: `key-${i}`,
    })}`
  }
}

export async function seedFeatures(runId: number, symbol: string, assetType: 'stock' | 'crypto', features: JSONValue) {
  await sql`insert into features_live (run_id, symbol, asset_type, features, as_of)
            values (${runId}, ${symbol}, ${assetType}, ${sql.json(features)}, now())`
}

/** A market's active model, with its backtest gate in `metrics` (picks_enabled, picks_reason). */
export async function seedModel(kind: 'stock_us' | 'stock_tsx', metrics: JSONValue) {
  await sql`insert into models (version, kind, trained_at, metrics, active)
            values (${`${kind}-test`}, ${kind}, now(), ${sql.json(metrics)}, true)`
}

/** A run's forecast for one asset at one horizon. A coin is judged against BTC, and BTC against SPY. */
export async function seedPrediction(
  runId: number,
  symbol: string,
  horizon: number,
  q: { q10: number; q50: number; q90: number; p: number },
  asset: 'stock' | 'crypto' = 'stock',
) {
  const benchmark =
    asset === 'crypto' ? (symbol === 'BTC' ? 'SPY' : 'BTC') : symbol.endsWith('.TO') ? 'XIU.TO' : 'SPY'
  await sql`insert into predictions (run_id, symbol, asset_type, horizon_days, q10, q50, q90, p_beat, benchmark, model_version)
            values (${runId}, ${symbol}, ${asset}, ${horizon}, ${q.q10}, ${q.q50}, ${q.q90}, ${q.p}, ${benchmark}, 'test')`
}

/** A pick as stage 8 writes it; returns its id. */
export async function seedPick(
  runId: number,
  pick: {
    symbol: string
    market: 'US' | 'TSX'
    style: 'swing' | 'position'
    horizon: number
    rank: number
    exitBy: string
    entry: number
    stop: number
    riskLevel: 'low' | 'medium' | 'high' | 'very_high'
    maxPct: number
    topFactors?: { feature: string; contribution: number }[]
    catalysts?: JSONValue[]
    status?: 'open' | 'exited_early' | 'graded'
  },
) {
  const [row] = await sql`insert into picks ${sql({
    run_id: runId,
    symbol: pick.symbol,
    asset_type: 'stock',
    market: pick.market,
    style: pick.style,
    horizon_days: pick.horizon,
    exit_by: pick.exitBy,
    entry_ref_price: pick.entry,
    stop: pick.stop,
    risk_level: pick.riskLevel,
    risk_score: 50,
    max_position_pct: pick.maxPct,
    rank: pick.rank,
    top_factors: sql.json(pick.topFactors ?? []),
    catalysts: sql.json(pick.catalysts ?? []),
    status: pick.status ?? 'open',
  })} returning id`
  return Number(row.id) // a bigint arrives as a string
}

/** A pick's graded outcome; `gradedAt` decides which run's grading wrote it. */
export async function seedOutcome(
  pickId: number,
  o: { exitPrice: number; exitReason: string; ret: number; benchRet: number; beat: boolean; hitStop?: boolean; gradedAt?: Date },
) {
  await sql`insert into pick_outcomes ${sql({
    pick_id: pickId,
    exit_price: o.exitPrice,
    exit_reason: o.exitReason,
    ret: o.ret,
    ret_net_of_fx: o.ret,
    bench_ret: o.benchRet,
    excess: o.ret - o.benchRet,
    beat: o.beat,
    hit_stop: o.hitStop ?? false,
    graded_at: o.gradedAt ?? new Date(),
  })}`
}

export async function seedVerdict(
  runId: number,
  v: { symbol: string; assetType: 'stock' | 'crypto'; verdict: 'buy' | 'hold' | 'avoid'; reasons: string[]; details?: JSONValue },
) {
  await sql`insert into watchlist_verdicts (run_id, symbol, asset_type, verdict, reasons, details)
            values (${runId}, ${v.symbol}, ${v.assetType}, ${v.verdict}, ${sql.json(v.reasons)}, ${sql.json(v.details ?? {})})`
}

/** A run's model ranks of US stocks, as the pipeline writes them: Low model rank is the bottom tenth. */
export async function seedScreenRanks(runId: number, rows: { symbol: string; pct: number; avoid?: boolean; scored: number }[]) {
  const ranks = rows.map((r) => ({ run_id: runId, symbol: r.symbol, market: 'US', pct: r.pct, low: r.pct <= 0.1, avoid: r.avoid ?? false, scored: r.scored }))
  if (ranks.length) await sql`insert into screen_ranks ${sql(ranks)}`
}

/** The latest weekly check of the avoid rule for US stocks; `stats` as the pipeline stores them (rel_21, beat_21…). */
export async function seedAvoidCheck({ enabled = true, stats }: { enabled?: boolean; stats: JSONValue }) {
  const reason = enabled ? 'flagged stocks trailed the average' : 'flagged stocks did not trail the average'
  await sql`insert into avoid_checks (market, checked_at, enabled, reason, stats)
            values ('US', ${new Date()}, ${enabled}, ${reason}, ${sql.json(stats)})`
}

/** RY.TO and AAPL in the TFSA, ETH in the crypto account (part sold at a loss 5 days ago). */
export async function seedPortfolio() {
  const days = weekdays(daysAgo(60))
  const allDays = Array.from({ length: 61 }, (_, i) => daysAgo(60 - i)).filter((d) => d < daysAgo(0))
  await seedSymbols([
    { symbol: 'RY.TO', market: 'TSX', name: 'Royal Bank of Canada' },
    { symbol: 'AAPL', market: 'US', name: 'Apple Inc.' },
  ])
  await seedCoins([{ symbol: 'ETH', name: 'Ethereum', marketCap: 4.1e11 }])
  await seedFx(days, 1.4)
  await seedCloses('XIU.TO', 'stock', 'CAD', days, 40, 0.05)
  await seedCloses('SPY', 'stock', 'USD', days, 500, 0.5)
  await seedCloses('RY.TO', 'stock', 'CAD', days, 170, 0.25)
  await seedCloses('AAPL', 'stock', 'USD', days, 200, 0.5)
  await seedCloses('ETH', 'crypto', 'USD', allDays, 3000, -5)
  await seedLot({ account: 'tfsa', symbol: 'RY.TO', asset_type: 'stock', qty: 10, price: 170, currency: 'CAD', bought_at: days[0] })
  await seedLot({ account: 'tfsa', symbol: 'AAPL', asset_type: 'stock', qty: 5, price: 200, currency: 'USD', fx_rate_cad: 1.4, bought_at: days[0] })
  await seedLot({ account: 'crypto', symbol: 'ETH', asset_type: 'crypto', qty: 2, price: 4200, currency: 'CAD', bought_at: days[0] })
  await seedSell({ account: 'crypto', symbol: 'ETH', asset_type: 'crypto', qty: 1, price: 3900, currency: 'CAD', sold_at: daysAgo(5) })
}

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000)

/** An 8-K (or other form) as the pipeline's filings stage writes it, stored `addedHoursAgo` (default: when filed). */
export async function seedFiling(f: {
  accession: string
  symbol: string
  hoursAgo: number
  addedHoursAgo?: number
  items: string[]
  form?: string
  url?: string
}) {
  await sql`insert into filings (accession, symbol, form, filed_at, report_date, items, url, added_at)
            values (${f.accession}, ${f.symbol}, ${f.form ?? '8-K'}, ${hoursAgo(f.hoursAgo)}, null,
                    ${f.items}, ${f.url ?? `https://www.sec.gov/Archives/edgar/data/${f.accession}.htm`},
                    ${hoursAgo(f.addedHoursAgo ?? f.hoursAgo)})`
}

/** One quarter's financials; the period runs three months to `periodEnd`. */
export async function seedQuarter(q: {
  symbol: string
  periodEnd: string
  fiscalPeriod?: string | null
  revenue: number | null
  grossProfit?: number | null
  operatingIncome?: number | null
  netIncome?: number | null
  epsDiluted?: number | null
  form?: string
  filed?: string
  derived?: boolean
}) {
  const start = addDays(q.periodEnd, -89)
  await sql`insert into financial_quarters (symbol, period_start, period_end, fiscal_year, fiscal_period, revenue, gross_profit,
              operating_income, net_income, eps_diluted, form, filed, accession, derived)
            values (${q.symbol}, ${start}, ${q.periodEnd}, ${Number(q.periodEnd.slice(0, 4))}, ${q.fiscalPeriod ?? null}, ${q.revenue},
                    ${q.grossProfit ?? null}, ${q.operatingIncome ?? null}, ${q.netIncome ?? null}, ${q.epsDiluted ?? null},
                    ${q.form ?? '10-Q'}, ${q.filed ?? q.periodEnd}, ${`q-${q.symbol}-${q.periodEnd}`}, ${q.derived ?? false})`
}

/** An earnings report `daysFromNow` days away (negative: past, with actual EPS and surprise). */
export async function seedEarnings(e: {
  symbol: string
  daysFromNow: number
  epsEstimate?: number | null
  epsActual?: number | null
  surprisePct?: number | null
}) {
  const at = new Date(Date.now() + e.daysFromNow * 86_400_000)
  await sql`insert into earnings_reports (symbol, report_date, report_at, eps_estimate, eps_actual, surprise_pct)
            values (${e.symbol}, ${todayInToronto(at)}, ${at}, ${e.epsEstimate ?? null}, ${e.epsActual ?? null}, ${e.surprisePct ?? null})`
}

/** An insider open-market buy (P) or sell (S) from a Form 4, stored `addedHoursAgo` (default: when filed). */
export async function seedInsider(t: {
  accession: string
  symbol: string
  hoursAgo: number
  addedHoursAgo?: number
  owner: string
  role: string
  code: 'P' | 'S'
  shares: number
  price: number | null
  planned?: boolean
}) {
  const filed = hoursAgo(t.hoursAgo)
  await sql`insert into insider_trades (accession, line, symbol, filed_at, trade_date, owner, role, code, shares, price, value, planned, added_at)
            values (${t.accession}, 0, ${t.symbol}, ${filed}, ${todayInToronto(filed)}, ${t.owner}, ${t.role}, ${t.code}, ${t.shares},
                    ${t.price}, ${t.price === null ? null : t.shares * t.price}, ${t.planned ?? false}, ${hoursAgo(t.addedHoursAgo ?? t.hoursAgo)})`
}

/** A price alert; `hit` marks it crossed at that price. */
export async function seedAlert(a: {
  symbol: string
  assetType?: 'stock' | 'crypto'
  direction: 'above' | 'below'
  level: number
  note?: string | null
  /** When it was set; now when omitted. */
  createdAt?: Date
  hit?: { hoursAgo: number; price: number }
  dismissed?: boolean
}) {
  await sql`insert into price_alerts (symbol, asset_type, direction, level, note, created_at, hit_at, hit_price, dismissed_at)
            values (${a.symbol}, ${a.assetType ?? 'stock'}, ${a.direction}, ${a.level}, ${a.note ?? null}, ${a.createdAt ?? new Date()},
                    ${a.hit ? new Date(Date.now() - a.hit.hoursAgo * 3_600_000) : null}, ${a.hit?.price ?? null},
                    ${a.dismissed ? new Date() : null})`
}

/** A day of the day-trade tab, as the pipeline's job writes it. `day` defaults to today (New York). */
export async function seedDaytradeDay(d: {
  day?: string
  status: 'waiting' | 'scanning' | 'done' | 'failed' | 'closed'
  lastUpdate?: Date | null
  error?: string | null
  cycles?: number
}) {
  await sql`insert into daytrade_days (day, status, cycles, last_update, scanned, usable, candidates, error)
            values (${d.day ?? today()}, ${d.status}, ${d.cycles ?? 1}, ${d.lastUpdate ?? null}, 5000, 4200, 40,
                    ${d.error ?? null})`
}

export const REPLAY = { replays: 10000, target_first: 0.341, stop_first: 0.52, neither: 0.139, green: 0.48, avg_r: 0.4, close_p05: 1, close_p50: 2, close_p95: 3, sessions: 55 }
export const HISTORY = { sessions: 55, fired: 37, target: 5, stop: 20, neither: 12, avg_r: 1.6 }

/**
 * Moves the page's installed clock on `minutes` minutes a minute at a time, letting the page's requests of each minute
 * (a re-read's `router.refresh`, a Price now ask) finish in real time before the next: as a page left open lives
 * through them. One long `page.clock.runFor` fires a minute timer 60 times in a fraction of a second instead, which no
 * page sees: on Pre & after hours the flags card's re-read then stacks 60 refreshes, React gives up on the suspended
 * page (error #482: the shell suspended more than 100 times without a commit) and the error page replaces it.
 */
export async function passMinutes(page: Page, minutes: number) {
  let open = 0
  const isPage = (r: Request) => r.headers()['rsc'] !== undefined || r.headers()['next-action'] !== undefined
  const begin = (r: Request) => {
    if (isPage(r)) open += 1
  }
  const end = (r: Request) => {
    if (isPage(r)) open -= 1
  }
  page.on('request', begin)
  page.on('requestfinished', end)
  page.on('requestfailed', end)
  try {
    for (let i = 0; i < minutes; i += 1) {
      await page.clock.runFor(60_000)
      // a request the minute started is announced a moment later: settle twice
      for (let settle = 0; settle < 2; settle += 1) {
        await page.waitForTimeout(50)
        while (open > 0) await page.waitForTimeout(20)
      }
    }
  } finally {
    page.off('request', begin)
    page.off('requestfinished', end)
    page.off('requestfailed', end)
  }
}

/** `hhmm` on New York's clock on `day` (EST or EDT, whichever that day has). */
export function nyAt(day: string, hhmm: string): Date {
  for (const offset of ['-05:00', '-04:00']) {
    const d = new Date(`${day}T${hhmm}:00${offset}`)
    const t = nyTime(d.toISOString())
    if (t.day === day && t.minutes === Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))) return d
  }
  throw new Error(`no ${hhmm} on ${day} in New York`)
}

/** One signal of a day-trade day (the day row must exist). Prices and R as the pipeline stores them;
 * flat-by defaults to 3:55 PM that day, best_rank to the rank, the range high to 0.10 under the entry
 * and gross R to net R + 0.1. */
export async function seedDaytradeSignal(s: {
  day?: string
  symbol: string
  market?: 'US' | 'TSX'
  name?: string | null
  triggerAt: Date
  entry: number
  orHigh?: number
  stop: number
  costPct?: number
  costR?: number
  replay?: JSONValue
  history?: JSONValue
  netReplayR?: number | null
  netHistoryR?: number | null
  eligible?: boolean
  rank?: number | null
  bestRank?: number | null
  skillRank?: number | null
  flatBy?: Date
  headlines?: { title: string; url: string; published_at: string; outlet: string }[]
  status?: 'open' | 'target' | 'stop' | 'flat'
  lastPrice?: number | null
  lastAt?: Date | null
  exitAt?: Date | null
  exitPrice?: number | null
  grossR?: number | null
  netR?: number | null
}) {
  const risk = s.entry - s.stop
  await sql`insert into daytrade_signals ${sql({
    day: s.day ?? today(),
    symbol: s.symbol,
    market: s.market ?? 'US',
    name: s.name ?? null,
    trigger_at: s.triggerAt,
    entry: s.entry,
    or_high: s.orHigh ?? s.entry - 0.1,
    or_low: s.stop - risk,
    stop: s.stop,
    target: Number((s.entry + 2 * risk).toFixed(2)),
    flat_by: s.flatBy ?? nyAt(s.day ?? today(), '15:55'),
    volume_x: 2.1,
    cost_pct: s.costPct ?? 3.1,
    cost_r: s.costR ?? ((s.costPct ?? 3.1) / 100) * (s.entry / risk),
    replay: sql.json(s.replay ?? REPLAY),
    history: sql.json(s.history ?? HISTORY),
    net_replay_r: s.netReplayR === undefined ? 0.2 : s.netReplayR,
    net_history_r: s.netHistoryR === undefined ? 0.3 : s.netHistoryR,
    eligible: s.eligible ?? true,
    rank: s.rank ?? null,
    best_rank: s.bestRank === undefined ? (s.rank ?? null) : s.bestRank,
    skill_rank: s.skillRank ?? null,
    headlines: sql.json(s.headlines ?? []),
    status: s.status ?? 'open',
    last_price: s.lastPrice ?? null,
    last_at: s.lastAt ?? null,
    exit_at: s.exitAt ?? null,
    exit_price: s.exitPrice ?? null,
    gross_r: s.grossR !== undefined ? s.grossR : s.netR === undefined || s.netR === null ? null : s.netR + 0.1,
    net_r: s.netR ?? null,
  })}`
}

/** The latest weekday before today. */
export function lastWeekday(): string {
  let day = daysAgo(1)
  while ([0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay())) day = addDays(day, -1)
  return day
}

/** One `runner_signals` row. Defaults: AKAN's ignition, waiting for the open, on the latest weekday before today
 * (close US$1.36, stop US$1.02, target US$2.04, spread 2% = 0.08R, filings checked, no warnings), with no pre-market
 * reading (a signal from before 0023). */
export async function seedRunner(over: Partial<Runner> = {}) {
  const r: Runner = {
    id: 0,
    signalDay: lastWeekday(),
    symbol: 'AKAN',
    name: 'Akanda Corp.',
    ruleVersion: 0,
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
    status: 'waiting',
    skipReason: null,
    entryDay: null,
    entry: null,
    stop: 1.02,
    target: 2.04,
    holdBy: addDays(over.signalDay ?? lastWeekday(), 17),
    lastDay: null,
    lastClose: null,
    exitDay: null,
    exitPrice: null,
    grossR: null,
    netR: null,
    premarketStatus: null,
    premarketPrice: null,
    premarketMove: null,
    premarketAt: null,
    ...over,
  }
  await sql`insert into runner_signals ${sql({
    signal_day: r.signalDay,
    symbol: r.symbol,
    name: r.name,
    rule_version: r.ruleVersion,
    change_pct: r.changePct,
    volume_x: r.volumeX,
    dollar_volume: r.dollarVolume,
    close_pos: r.closePos,
    signal_close: r.signalClose,
    signal_low: r.signalLow,
    spread_pct: r.spreadPct,
    warnings: sql.json(r.warnings as unknown as JSONValue),
    warnings_checked: r.warningsChecked,
    status: r.status,
    skip_reason: r.skipReason,
    entry_day: r.entryDay,
    entry: r.entry,
    stop: r.stop,
    target: r.target,
    hold_by: r.holdBy,
    cost_r: r.costR,
    last_day: r.lastDay,
    last_close: r.lastClose,
    exit_day: r.exitDay,
    exit_price: r.exitPrice,
    gross_r: r.grossR,
    net_r: r.netR,
    premarket_status: r.premarketStatus,
    premarket_price: r.premarketPrice,
    premarket_move: r.premarketMove,
    premarket_at: r.premarketAt,
  })}`
}

/** A frozen rule, live, as the weekly backtest stores it. */
export async function seedRunnerRule(version: number, settings: JSONValue = { volume_x: 10, min_change: 0.2 }) {
  await sql`insert into runner_rules (version, settings, live) values (${version}, ${sql.json(settings)}, true)`
}

/** One part of a backtest report, as the pipeline stores it. */
export const runnerReport = (over: Partial<BacktestReport> = {}): BacktestReport => ({
  signals: 300,
  skipped_gap: 12,
  skipped_other: 0,
  target: 90,
  stop: 160,
  held: 50,
  avg_net_r: 0.1,
  median_net_r: -0.2,
  lost_over_1r: 0.06,
  worst: [],
  ...over,
})

/** One weekly backtest. Defaults: rule version 1 frozen, the search picking the same rule, 15 variations tried. */
export async function seedRunnerBacktest(over: Partial<Backtest> = {}) {
  const frozen = { older: runnerReport(), newer: runnerReport({ signals: 120, avg_net_r: 0.2 }) }
  const b: Backtest = {
    ranAt: new Date().toISOString(),
    dataFrom: '2018-11-01',
    dataTo: daysAgo(3),
    cutoff: '2024-03-01',
    variantsTried: 15,
    ruleVersion: 1,
    frozen,
    pick: { name: 'starting values', note: null, ...frozen },
    ...over,
  }
  await sql`insert into runner_backtests ${sql({
    ran_at: b.ranAt,
    data_from: b.dataFrom,
    data_to: b.dataTo,
    cutoff: b.cutoff,
    variants_tried: b.variantsTried,
    rule_version: b.ruleVersion,
    frozen: b.frozen === null ? null : sql.json(b.frozen as unknown as JSONValue),
    pick: sql.json(b.pick as unknown as JSONValue),
  })}`
}

/** One group of a +5% weekly test, as the pipeline stores it (snake case; fractions and percents). */
const PLUS5_TEST = { picks: 1200, reached: 0.62, avg_gross_pct: 0.8, avg_net_pct: -0.4, miss_avg_pct: -6.1, avg_mid_pct: 8.4, reached_mid: 0.5 }

/** A trained +5% model with its weekly test. Defaults: trained an hour ago on data to 3 days ago, tested since 2021. */
export async function seedPlus5Model(over: { trainedAt?: string; dataTo?: string; backtest?: JSONValue } = {}) {
  const backtest = over.backtest ?? {
    from: '2021-01-04',
    top: { '1': PLUS5_TEST, '3': PLUS5_TEST, '5': PLUS5_TEST, '10': PLUS5_TEST },
  }
  await sql`insert into plus5_models ${sql({
    trained_at: over.trainedAt ?? new Date(Date.now() - 3_600_000).toISOString(),
    data_to: over.dataTo ?? daysAgo(3),
    settings: sql.json({ rounds: 300 }),
    model: 'model',
    high_model: 'high model',
    backtest: sql.json(backtest),
  })}`
}

/** A trained 9:25 order model (its text made up), by default trained 2 days ago: today's list is due an order. */
export async function seedPlus5OrderModel(trainedAt = new Date(Date.now() - 2 * 86_400_000).toISOString()) {
  await sql`insert into plus5_order_models ${sql({
    trained_at: trainedAt,
    data_to: daysAgo(3),
    settings: sql.json({ inputs: ['chance'] }),
    model: '[]',
    backtest: sql.json({}),
  })}`
}

/** One `plus5_picks` row. Defaults: AKAN, ranked 1st today with a 71% chance and a likely high of +9.2%, not settled
 * (previous close US$1.36, +15.3%; spread 2.1%), with no model rank or pre-market reading (a row from before 0023)
 * and no short-volume reading (0037), pre-market volume and range reading (0038), 9:25 order (0046) or 9:25 likely high (0049).
 * A hit or miss gets an open of 2.00 and a high that reached +5% (and the likely high) on a hit, unless given. */
export async function seedPlus5Pick(over: Partial<ChancePick> = {}) {
  const status = over.status ?? 'open'
  const settled = status === 'hit' || status === 'miss'
  const p: ChancePick = {
    id: 0,
    day: today(),
    rank: 1,
    symbol: 'AKAN',
    name: 'Akanda Corp.',
    chance: 0.71,
    highMidPct: 9.2,
    prevClose: 1.36,
    prevChange: 0.153,
    spreadPct: 2.1,
    open: settled ? 2 : null,
    high: settled ? (status === 'hit' ? 2.2 : 2.06) : null,
    close: settled ? (status === 'hit' ? 2.1 : 1.9) : null,
    status,
    resultPct: settled ? (status === 'hit' ? 5 : -5) : null,
    modelRank: null,
    premarketStatus: null,
    premarketPrice: null,
    premarketMove: null,
    premarketAt: null,
    shortRatio: null,
    shortDev: null,
    pmDollars: null,
    volRatio: null,
    pmRange: null,
    secNews: null,
    orderRank: null,
    orderPrice: null,
    orderMove: null,
    orderAt: null,
    orderReplayed: false,
    orderScore: null,
    orderHighMidPct: null,
    orderHighTenthPct: null,
    ...over,
  }
  await sql`insert into plus5_picks ${sql({
    day: p.day,
    rank: p.rank,
    symbol: p.symbol,
    name: p.name,
    chance: p.chance,
    high_mid_pct: p.highMidPct,
    prev_close: p.prevClose,
    prev_change: p.prevChange,
    spread_pct: p.spreadPct,
    open: p.open,
    high: p.high,
    close: p.close,
    status: p.status,
    result_pct: p.resultPct,
    model_rank: p.modelRank,
    premarket_status: p.premarketStatus,
    premarket_price: p.premarketPrice,
    premarket_move: p.premarketMove,
    premarket_at: p.premarketAt,
    short_ratio: p.shortRatio,
    short_dev: p.shortDev,
    pm_dollars: p.pmDollars,
    vol_ratio: p.volRatio,
    pm_range: p.pmRange,
    sec_news: p.secNews,
    order_rank: p.orderRank,
    order_price: p.orderPrice,
    order_move: p.orderMove,
    order_at: p.orderAt,
    order_replayed: p.orderReplayed,
    order_score: p.orderScore,
    order_high_mid_pct: p.orderHighMidPct,
    order_high_tenth_pct: p.orderHighTenthPct,
  })}`
}

/** One group of a weekly top 5 walk-forward test, as the pipeline stores it (snake case; fractions and percents). */
const WEEKLY5_TEST = { picks: 1500, reached: 0.24, stopped: 0.41, avg_gross_pct: 0.8, avg_net_pct: 0.6, miss_net_pct: -1.9, worst_net_pct: -32 }

/** A trained weekly top 5 model with its walk-forward test. Defaults: trained an hour ago on data to 3 days ago,
 * tested 2021-01-04 to 2026-11-23, an average after costs of +0.4% a pick before 2024 and +0.9% from it. */
export async function seedWeekly5Model(over: { trainedAt?: string; dataTo?: string; backtest?: JSONValue } = {}) {
  const backtest = over.backtest ?? {
    from: '2021-01-04',
    to: '2026-11-23',
    cut: '2024-01-01',
    all: WEEKLY5_TEST,
    older: { ...WEEKLY5_TEST, avg_net_pct: 0.4 },
    newer: { ...WEEKLY5_TEST, avg_net_pct: 0.9 },
  }
  await sql`insert into weekly5_models ${sql({
    trained_at: over.trainedAt ?? new Date(Date.now() - 3_600_000).toISOString(),
    data_to: over.dataTo ?? daysAgo(3),
    settings: sql.json({ rounds: 300 }),
    up_model: 'up model',
    drop_model: 'drop model',
    backtest: sql.json(backtest),
  })}`
}

/** One `weekly5_picks` row. Defaults: AAA (a made-up stock), ranked 1st on this week's list (its Monday) with a 31%
 * chance of +10% and a 12% drop risk, listed at a US$50.00 close with a 0.2% spread, not yet bought. */
export async function seedWeekly5Pick(over: Partial<Weekly5Pick> = {}) {
  const p: Weekly5Pick = {
    id: 0,
    weekOf: weekStart(today()),
    rank: 1,
    symbol: 'AAA',
    name: 'Aaa Corp',
    pUp: 0.31,
    pDrop: 0.12,
    prevClose: 50,
    spreadPct: 0.2,
    entry: null,
    target: null,
    stop: null,
    lastDay: null,
    lastClose: null,
    exitDay: null,
    exitPrice: null,
    status: 'open',
    skipReason: null,
    resultPct: null,
    ...over,
  }
  await sql`insert into weekly5_picks ${sql({
    week_of: p.weekOf,
    rank: p.rank,
    symbol: p.symbol,
    name: p.name,
    p_up: p.pUp,
    p_drop: p.pDrop,
    prev_close: p.prevClose,
    spread_pct: p.spreadPct,
    entry: p.entry,
    target: p.target,
    stop: p.stop,
    last_day: p.lastDay,
    last_close: p.lastClose,
    exit_day: p.exitDay,
    exit_price: p.exitPrice,
    status: p.status,
    skip_reason: p.skipReason,
    result_pct: p.resultPct,
  })}`
}

/** One `spike_days` row (a listing morning). Defaults: today, J yesterday, 40 of 5,000 priced stocks with heat, two
 * listed (one on each list), floats known for 36 of them (Yahoo 30, saved 6), not partial and not settled. */
export async function seedSpikeDay(over: Partial<SpikeDay> = {}) {
  const d: SpikeDay = {
    day: today(),
    jDay: daysAgo(1),
    priced: 5000,
    heat: 40,
    onA: 1,
    onF: 1,
    listed: 2,
    droppedSplit: 0,
    floatYahoo: 30,
    floatSaved: 6,
    floatNone: 2,
    floatUnknown: 2,
    floatPartial: false,
    settledAt: null,
    pricedD: null,
    up50Count: null,
    doubled: null,
    ...over,
  }
  await sql`insert into spike_days ${sql({
    day: d.day,
    j_day: d.jDay,
    priced: d.priced,
    heat: d.heat,
    on_a: d.onA,
    on_f: d.onF,
    listed: d.listed,
    dropped_split: d.droppedSplit,
    float_yahoo: d.floatYahoo,
    float_saved: d.floatSaved,
    float_none: d.floatNone,
    float_unknown: d.floatUnknown,
    float_partial: d.floatPartial,
    settled_at: d.settledAt,
    priced_d: d.pricedD,
    up50_count: d.up50Count,
    doubled: d.doubled === null ? null : sql.json(d.doubled as unknown as JSONValue),
  })}`
}

/** One `spike_watch` row. Defaults: ZS1 (a made-up stock) on List A today, +32.3% yesterday to a US$2.00 close after a
 * 1-for-24 split 15 sessions earlier, a Yahoo float of 0.52M shares (US$1.04M), no pre-market reading, not settled. */
export async function seedSpikeRow(over: Partial<SpikeRow> = {}) {
  const r: SpikeRow = {
    id: 0,
    day: today(),
    jDay: daysAgo(1),
    symbol: 'ZS1',
    name: 'Zs One Corp',
    onA: true,
    onF: false,
    jClose: 2,
    jChange: 0.323,
    run5Change: 0.81,
    volumeX: 12.4,
    dollarVolume: 1_500_000,
    up20: true,
    prior100: false,
    run5: false,
    volx10: true,
    splitDay: daysAgo(21),
    splitRatio: 1 / 24,
    sessionsSinceSplit: 15,
    floatShares: 520_000,
    floatSource: 'yahoo',
    floatValue: 1_040_000,
    shortPct: null,
    premarketStatus: null,
    premarketPrice: null,
    premarketMove: null,
    premarketAt: null,
    dOpen: null,
    dHigh: null,
    dLow: null,
    dClose: null,
    dDollar: null,
    highChange: null,
    closeChange: null,
    doubled: null,
    up50: null,
    status: 'open',
    ...over,
  }
  await sql`insert into spike_watch ${sql({
    day: r.day,
    j_day: r.jDay,
    symbol: r.symbol,
    name: r.name,
    on_a: r.onA,
    on_f: r.onF,
    j_close: r.jClose,
    j_change: r.jChange,
    run5_change: r.run5Change,
    volume_x: r.volumeX,
    dollar_volume: r.dollarVolume,
    up20: r.up20,
    prior100: r.prior100,
    run5: r.run5,
    volx10: r.volx10,
    split_day: r.splitDay,
    split_ratio: r.splitRatio,
    sessions_since_split: r.sessionsSinceSplit,
    float_shares: r.floatShares,
    float_source: r.floatSource,
    float_value: r.floatValue,
    short_pct: r.shortPct,
    premarket_status: r.premarketStatus,
    premarket_price: r.premarketPrice,
    premarket_move: r.premarketMove,
    premarket_at: r.premarketAt,
    d_open: r.dOpen,
    d_high: r.dHigh,
    d_low: r.dLow,
    d_close: r.dClose,
    d_dollar: r.dDollar,
    high_change: r.highChange,
    close_change: r.closeChange,
    doubled: r.doubled,
    up50: r.up50,
    status: r.status,
  })}`
}

/** One `extended_days` row (a Pre & after hours list). Defaults: Mon 2026-12-07's after-hours list (cutoff 7:30 PM New
 * York), settled on Tue Dec 8, 2 of 5,412 answered stocks matched, not settled. */
export async function seedExtendedDay(over: Partial<ExtendedDay> = {}) {
  const d: ExtendedDay = {
    sessionDay: '2026-12-07',
    session: 'post',
    baseDay: '2026-12-07',
    resultDay: '2026-12-08',
    cutoff: '2026-12-08T00:30:00Z',
    universe: 5588,
    answered: 5412,
    inBand: 2100,
    matched: 2,
    droppedSplit: 0,
    partial: false,
    settledAt: null,
    ...over,
  }
  await sql`insert into extended_days ${sql({
    session_day: d.sessionDay,
    session: d.session,
    base_day: d.baseDay,
    result_day: d.resultDay,
    cutoff: d.cutoff,
    universe: d.universe,
    answered: d.answered,
    in_band: d.inBand,
    matched: d.matched,
    dropped_split: d.droppedSplit,
    partial: d.partial,
    settled_at: d.settledAt,
  })}`
}

/** One `extended_watch` row. Defaults: ZX1 (a made-up stock), rank 1 on Mon 2026-12-07's after-hours list: closed at
 * US$2.00 (+31.2%, US$55.4M traded), US$2.50 at 7:25 PM (+25.0%), 18 five-minute bars traded, not settled. */
export async function seedExtendedRow(over: Partial<ExtendedRow> = {}) {
  const r: ExtendedRow = {
    sessionDay: '2026-12-07',
    session: 'post',
    rank: 1,
    symbol: 'ZX1',
    name: 'Zx One Corp',
    baseClose: 2,
    baseChange: 0.312,
    baseDollar: 55_400_000,
    price: 2.5,
    move: 0.25,
    priceAt: '2026-12-08T00:25:00Z',
    active: 18,
    rOpen: null,
    rHigh: null,
    rLow: null,
    rClose: null,
    highChange: null,
    closeChange: null,
    up30: null,
    up50: null,
    status: 'open',
    ...over,
  }
  await sql`insert into extended_watch ${sql({
    session_day: r.sessionDay,
    session: r.session,
    rank: r.rank,
    symbol: r.symbol,
    name: r.name,
    base_close: r.baseClose,
    base_change: r.baseChange,
    base_dollar: r.baseDollar,
    price: r.price,
    move: r.move,
    price_at: r.priceAt,
    active: r.active,
    r_open: r.rOpen,
    r_high: r.rHigh,
    r_low: r.rLow,
    r_close: r.rClose,
    high_change: r.highChange,
    close_change: r.closeChange,
    up30: r.up30,
    up50: r.up50,
    status: r.status,
  })}`
}

/** One `extended_forecast_days` row (a Pre-market forecast night). Defaults: Mon 2026-12-07's night for Tuesday's
 * pre-market (cutoff 8:00 PM New York), 812 of 5,412 answered stocks scored (830 in the band), not partial, not
 * settled. */
export async function seedForecastNight(over: Partial<ForecastNight> = {}) {
  const n: ForecastNight = {
    day: '2026-12-07',
    resultDay: '2026-12-08',
    cutoff: '2026-12-08T01:00:00Z',
    universe: 5588,
    answered: 5412,
    inBand: 830,
    scored: 812,
    partial: false,
    settledAt: null,
    ...over,
  }
  await sql`insert into extended_forecast_days ${sql({
    day: n.day,
    result_day: n.resultDay,
    cutoff: n.cutoff,
    universe: n.universe,
    answered: n.answered,
    in_band: n.inBand,
    scored: n.scored,
    partial: n.partial,
    model_version: 'l2-test',
    settled_at: n.settledAt,
  })}`
}

/** One `extended_forecast` row. Defaults: ZF1 (a made-up stock), chance rank 1 on Mon 2026-12-07's night at 22.5% (the
 * model's own 30.1%, never shown): closed at US$2.23 (+31.2%, US$55.4M traded, 4.2x usual), +18.3% after hours on 12
 * five-minute bars (its 8 PM price US$2.6381, the 7:55 PM bar), not settled, no overnight high (one given is stored as
 * checked at the 7:35 PM settle). */
export async function seedForecastRow(over: Partial<ForecastRow> & { rawChance?: number } = {}) {
  const r: ForecastRow & { rawChance: number } = {
    day: '2026-12-07',
    symbol: 'ZF1',
    name: 'Zf One Corp',
    chanceRank: 1,
    moveRank: null,
    chance: 0.225,
    rawChance: 0.301,
    tClose: 2.23,
    dayChange: 0.312,
    dollarVolume: 55_400_000,
    dollarMultiple: 4.2,
    ahMove: 0.183,
    ahBars: 12,
    ahPrice: 2.6381,
    ahAt: '2026-12-08T00:55:00Z',
    rPrice: null,
    rAt: null,
    endChange: null,
    highChange: null,
    overnightHigh: null,
    overnightHighAt: null,
    spiked: null,
    status: 'open',
    ...over,
  }
  await sql`insert into extended_forecast ${sql({
    day: r.day,
    symbol: r.symbol,
    name: r.name,
    chance_rank: r.chanceRank,
    move_rank: r.moveRank,
    chance: r.chance,
    raw_chance: r.rawChance,
    t_close: r.tClose,
    day_change: r.dayChange,
    dollar_volume: r.dollarVolume,
    dollar_multiple: r.dollarMultiple,
    ah_move: r.ahMove,
    ah_bars: r.ahBars,
    ah_price: r.ahPrice,
    ah_at: r.ahAt,
    r_price: r.rPrice,
    r_at: r.rAt,
    end_change: r.endChange,
    high_change: r.highChange,
    overnight_high: r.overnightHigh,
    overnight_high_at: r.overnightHighAt,
    overnight_checked_at: r.overnightHigh === null ? null : '2026-12-08T23:35:00Z',
    spiked: r.spiked,
    status: r.status,
  })}`
}

/** One `afterhours_forecast_days` row (an After-hours forecast night). Defaults: Mon 2026-12-07 (cutoff 4:10 PM New York,
 * built at 4:19 PM), 812 of 5,412 answered stocks scored (830 in the band), not partial, not settled, built by the model
 * `m410-test` (`modelVersion`, stored as `model_version`: the record and the check count the newest night's model only).
 * `missed`: a marker for a night not built by 4:45 PM (no stocks), never shown. */
export async function seedAhNight(over: Partial<AhNight> & { missed?: boolean } = {}) {
  const n: AhNight & { missed: boolean } = {
    day: '2026-12-07',
    cutoff: '2026-12-07T21:10:00Z',
    builtAt: '2026-12-07T21:19:00Z',
    universe: 5588,
    answered: 5412,
    inBand: 830,
    scored: 812,
    partial: false,
    settledAt: null,
    modelVersion: 'm410-test',
    missed: false,
    ...over,
  }
  await sql`insert into afterhours_forecast_days ${sql({
    day: n.day,
    cutoff: n.cutoff,
    built_at: n.builtAt,
    universe: n.universe,
    answered: n.answered,
    in_band: n.inBand,
    scored: n.scored,
    partial: n.partial,
    missed: n.missed,
    model_version: n.modelVersion,
    settled_at: n.settledAt,
  })}`
}

/** One `afterhours_forecast` row. Defaults: ZH1 (a made-up stock), chance rank 1 on Mon 2026-12-07's night at 22.5% (the
 * model's own 30.1%, never shown) with a likely high of +4.9% (`likely_high` 0.049): US$2.30 by 4:10 PM (closed at
 * US$2.23, +31.2% at 3:30, +3.1% after hours by 4:10), US$55.4M traded the session before (4.2x usual), not settled. */
export async function seedAhRow(over: Partial<AhRow> & { rawChance?: number } = {}) {
  const r: AhRow & { rawChance: number } = {
    day: '2026-12-07',
    symbol: 'ZH1',
    name: 'Zh One Corp',
    chanceRank: 1,
    moveRank: null,
    chance: 0.225,
    rawChance: 0.301,
    likelyHigh: 0.049,
    p0: 2.3,
    p0At: '2026-12-07T21:10:00Z',
    tClose: 2.23,
    dayChange: 0.312,
    ahMove: 0.031,
    dollarVolume: 55_400_000,
    dollarMultiple: 4.2,
    endChange: null,
    highChange: null,
    spiked: null,
    status: 'open',
    ...over,
  }
  await sql`insert into afterhours_forecast ${sql({
    day: r.day,
    symbol: r.symbol,
    name: r.name,
    chance_rank: r.chanceRank,
    move_rank: r.moveRank,
    chance: r.chance,
    raw_chance: r.rawChance,
    likely_high: r.likelyHigh,
    p0: r.p0,
    p0_at: r.p0At,
    t_close: r.tClose,
    day_change: r.dayChange,
    ah_move: r.ahMove,
    dollar_volume: r.dollarVolume,
    dollar_multiple: r.dollarMultiple,
    end_change: r.endChange,
    high_change: r.highChange,
    spiked: r.spiked,
    status: r.status,
  })}`
}

/** One `afterhours_flag_nights` row (an After-hours flags night). Defaults: Mon 2026-11-23's night (the Yahoo stub trades
 * a symbol starting AH from 4:00 to 5:00 PM that day), result day Tue 2026-11-24, close at 4:00 PM New York, 8 builds
 * from the 4:06 PM cutoff to the 5:01 PM one, 5,412 of 5,584 stocks answered, 2,210 in the band, 1 flagged, none left
 * out for a split, Alpaca's keys there, not partial, not settled. */
export async function seedFlagNight(over: Partial<FlagNight> = {}) {
  const n: FlagNight = {
    night: '2026-11-23',
    resultDay: '2026-11-24',
    closeAt: '2026-11-23T21:00:00Z',
    builds: 8,
    firstCutoff: '2026-11-23T21:06:20Z',
    lastCutoff: '2026-11-23T22:01:20Z',
    universe: 5584,
    answered: 5412,
    inBand: 2210,
    flagged: 1,
    droppedSplit: 0,
    partial: false,
    alpaca: true,
    settledAt: null,
    ...over,
  }
  await sql`insert into afterhours_flag_nights ${sql({
    night: n.night,
    result_day: n.resultDay,
    close_at: n.closeAt,
    builds: n.builds,
    first_cutoff: n.firstCutoff,
    last_cutoff: n.lastCutoff,
    universe: n.universe,
    answered: n.answered,
    in_band: n.inBand,
    flagged: n.flagged,
    dropped_split: n.droppedSplit,
    partial: n.partial,
    alpaca: n.alpaca,
    settled_at: n.settledAt,
  })}`
}

/** One `afterhours_flags` row (its night must be seeded before it). Defaults: AH01, "Ah One Corp", on Mon 2026-11-23's
 * night: closed at US$95, met the rule on the bar ending 4:35 PM New York (its close US$104.50, 6 traded bars), listed
 * at the 4:36:20 PM cutoff at US$105 (+10.5% over the close), US$310,000 traded by the flag (read 16 minutes after the
 * bar), open, with no pullback or after-hours range reading (0038), no 8:00 PM reading (0044) and no
 * day's result (0048). The met bar ends 80 seconds before the listing
 * unless given. A settled row stores the high and the 9:25 AM price its changes imply (from the flag price), the high on
 * 9:25 AM minute (stored as its one-minute bar's end, 9:26 AM) unless `highAt` is given, settled at 9:51 AM New York the next day. */
export async function seedFlag(over: Partial<FlagRow> & { metPrice?: number; metBars?: number } = {}) {
  const listedAt = over.listedAt ?? '2026-11-23T21:36:20Z'
  const r: FlagRow & { metPrice: number; metBars: number } = {
    night: '2026-11-23',
    symbol: 'AH01',
    name: 'Ah One Corp',
    base: 95,
    metAt: new Date(Date.parse(listedAt) - 80_000).toISOString(),
    metPrice: 104.5,
    metBars: 6,
    listedAt,
    listedPrice: 105,
    listedMove: 0.1053,
    sipListedPrice: null,
    dollarsByFlag: 310_000,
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
    ...over,
  }
  const resultDay = addDays(r.night, 1)
  const after = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000).toISOString()
  await sql`insert into afterhours_flags ${sql({
    night: r.night,
    symbol: r.symbol,
    name: r.name,
    base: r.base,
    met_at: r.metAt,
    met_price: r.metPrice,
    met_bars: r.metBars,
    listed_at: r.listedAt,
    listed_price: r.listedPrice,
    listed_move: r.listedMove,
    sip_listed_price: r.sipListedPrice,
    dollars_by_flag: r.dollarsByFlag,
    dollars_at: r.dollarsByFlag === null ? null : after(r.metAt, 16),
    status: r.status,
    high: r.highChange === null ? null : r.listedPrice * (1 + r.highChange),
    high_at: r.highChange === null ? null : (r.highAt ?? nyAt(resultDay, '09:26').toISOString()),
    high_change: r.highChange,
    end_925: r.end925 ?? (r.endChange === null ? null : r.listedPrice * (1 + r.endChange)),
    end_change: r.endChange,
    settled_at: r.status === 'open' ? null : nyAt(resultDay, '09:51').toISOString(),
    pullback: r.pullback,
    ah_range: r.ahRange,
    price_8pm: r.price8pm,
    shares_out: r.sharesOut,
    rsplit_60: r.rsplit60,
    eight_at: r.price8pm === null ? null : nyAt(r.night, '20:16').toISOString(),
    high_8pm: r.high8pm,
    day_open: r.dayOpen,
    day_high: r.dayHigh,
    day_high_at: r.dayHighAt,
    day_close: r.dayClose,
    day_at: r.dayOpen === null ? null : nyAt(resultDay, '16:21').toISOString(),
  })}`
}

/** `slot` plus `minutes` on New York's clock ("07:00" plus 1 is "07:01"). */
const slotPlus = (slot: MoverSlot, minutes: number): string => {
  const total = Number(slot.slice(0, 2)) * 60 + Number(slot.slice(3)) + minutes
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/** One `premarket_mover_builds` row (a Pre-market movers list). Defaults: Mon 2026-11-23's 7:00 list (the Yahoo stub's
 * bars are that day's; the base day Friday 2026-11-20), cutoff one minute after the slot in New York time, 5,412 of
 * 5,588 stocks answered, 1 matched and listed, 1 first listed on it, nothing dropped, not partial, built on Yahoo's
 * bars, not settled. */
export async function seedMoverBuild(over: Partial<MoverBuild> = {}) {
  const day = over.day ?? '2026-11-23'
  const slot = over.slot ?? '07:00'
  const b: MoverBuild = {
    day,
    slot,
    baseDay: '2026-11-20',
    cutoff: nyAt(day, slotPlus(slot, 1)).toISOString(),
    universe: 5588,
    answered: 5412,
    matched: 1,
    droppedSplit: 0,
    listed: 1,
    firstTime: 1,
    partial: false,
    source: 'yahoo',
    settledAt: null,
    ...over,
  }
  await sql`insert into premarket_mover_builds ${sql({
    day: b.day,
    slot: b.slot,
    base_day: b.baseDay,
    cutoff: b.cutoff,
    universe: b.universe,
    answered: b.answered,
    matched: b.matched,
    dropped_split: b.droppedSplit,
    listed: b.listed,
    first_time: b.firstTime,
    partial: b.partial,
    source: b.source,
    settled_at: b.settledAt,
  })}`
}

/** One `premarket_movers` row (its first build must be seeded before it). Defaults: ZM1 (a made-up stock), "Zm One Corp",
 * on Mon 2026-11-23: closed at US$80 the session before with US$60,000 traded; first and last on the 7:00 list at rank
 * 1, at US$100 (+25%) at 7:00 AM New York time with 6 of the last 6 bars traded; `slots` the first slot alone; open, no
 * result. The last slot, rank, price, move and price time default to the first ones; each price time to its slot's
 * time that day. */
export async function seedMover(over: Partial<MoverRow> = {}) {
  const day = over.day ?? '2026-11-23'
  const firstSlot = over.firstSlot ?? '07:00'
  const lastSlot = over.lastSlot ?? firstSlot
  const firstRank = over.firstRank ?? 1
  const firstPrice = over.firstPrice ?? 100
  const firstMove = over.firstMove ?? 0.25
  const r: MoverRow = {
    day,
    symbol: 'ZM1',
    name: 'Zm One Corp',
    baseClose: 80,
    baseDollar: 60_000,
    firstSlot,
    firstRank,
    firstPrice,
    firstPriceAt: nyAt(day, firstSlot).toISOString(),
    firstMove,
    lastSlot,
    lastRank: firstRank,
    lastPrice: firstPrice,
    lastPriceAt: nyAt(day, lastSlot).toISOString(),
    lastMove: firstMove,
    lastActive: 6,
    slots: [firstSlot],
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
    newsTitle: null,
    newsUrl: null,
    newsAt: null,
    newsCheckedAt: null,
    ...over,
  }
  await sql`insert into premarket_movers ${sql({
    day: r.day,
    symbol: r.symbol,
    name: r.name,
    base_close: r.baseClose,
    base_dollar: r.baseDollar,
    first_slot: r.firstSlot,
    first_rank: r.firstRank,
    first_price: r.firstPrice,
    first_price_at: r.firstPriceAt,
    first_move: r.firstMove,
    last_slot: r.lastSlot,
    last_rank: r.lastRank,
    last_price: r.lastPrice,
    last_price_at: r.lastPriceAt,
    last_move: r.lastMove,
    last_active: r.lastActive,
    slots: r.slots,
    r_open: r.rOpen,
    r_high: r.rHigh,
    r_low: r.rLow,
    r_close: r.rClose,
    high_change: r.highChange,
    close_change: r.closeChange,
    up30: r.up30,
    up50: r.up50,
    listed_high: r.listedHigh,
    listed_high_change: r.listedHighChange,
    listed_high_at: r.listedHighAt,
    pre_high: r.preHigh,
    pre_high_change: r.preHighChange,
    pre_high_at: r.preHighAt,
    status: r.status,
    news_title: r.newsTitle,
    news_url: r.newsUrl,
    news_at: r.newsAt,
    news_checked_at: r.newsCheckedAt,
  })}`
}
