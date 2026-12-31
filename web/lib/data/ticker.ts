import 'server-only'
import { addDays, todayInToronto } from '../dates'
import { ACTION_KINDS, type ActionKind } from '../portfolio/actions'
import { parseExitPlan, type ExitPlan } from '../portfolio/exit-plan'
import { buildLedger } from '../portfolio/ledger'
import type { FxRates } from '../portfolio/lookup'
import type { Split } from '../portfolio/splits'
import { assetKey, type Account, type AssetType, type Close, type Currency, type Market, type Position } from '../portfolio/types'
import type { Run } from '../runs'
import { isValidSymbol, marketOf } from '../symbols'
import type { Supabase } from '../supabase/server'
import { withLiveClose } from '../quotes'
import { headlineSince } from '../ticker'
import { verdictHorizon, type Verdict } from '../verdicts'
import { fetchAll, must } from './fetch'
import { liveQuotes } from './quotes'
import type { Catalyst, Factor, Style } from './picks'
import { loadBook, loadFx, type AssetRef } from './portfolio'
import { lastPublishedRun } from './runs'
import { isListedStock } from './symbols'

/** A year of trading days and the close before it, with room for holidays. */
const HISTORY_DAYS = 400
const MAX_HEADLINES = 200

export interface Headline {
  id: number
  publishedAt: string
  outlet: string
  url: string
  title: string
  sentiment: number | null
}

/** The news features the latest published run computed for this asset (Plan 2f). */
export interface NewsStats {
  stories: number
  outlets: number
  sentiment: number | null
  trend: number | null
}

/** One usable horizon of the latest published run's forecast: excess-return quantiles and P(beat). */
export interface ForecastHorizon {
  horizon: number
  q10: number
  q50: number
  q90: number
  pBeat: number
}

/** An earlier pick of this stock, with its graded outcome once Plan 4c's grading has one. */
export interface PastPick {
  id: number
  day: string
  style: Style
  horizon: number
  /** P(beat) at the pick's horizon in the run that picked it; null if that row is gone. */
  pBeat: number | null
  exitBy: string
  status: 'open' | 'exited_early' | 'graded'
  outcome: { ret: number; benchRet: number; excess: number; beat: boolean; hitStop: boolean; exitReason: string } | null
}

export interface TickerForecast {
  benchmark: string
  /** A stock's horizon is trading days; a coin's is calendar days. */
  span: 'trading days' | 'days'
  /** Ascending; empty when the latest run didn't forecast this asset (a stock may still have past picks). */
  horizons: ForecastHorizon[]
  /** Stage 8's explanation at the stock's representative horizon (`features_live.features.advice`). */
  advice: { horizon: number; topFactors: Factor[]; catalysts: Catalyst[]; cost: number | null; basis: string | null } | null
  /** The last 10 picks of this stock across published runs, newest first. */
  pastPicks: PastPick[]
}

/** The latest published run's call on this asset, the stock page's Outlook headline (spec §7.7). */
export interface OutlookVerdict {
  verdict: Verdict
  /** The horizon it was judged at (`verdictHorizon`); null when it names none. */
  horizon: number | null
}

export interface TickerData {
  name: string | null
  /** Null for a coin. */
  market: Market | null
  exchange: string | null
  closes: Close[]
  fx: FxRates
  /** The last 48 hours' headlines, newest first. */
  headlines: Headline[]
  news: { stats: NewsStats; run: Run } | null
  watched: boolean
  /** In the active stock lists or the stored coin list, so it can be watched. */
  watchable: boolean
  positions: Position[]
  /** The stock's stored splits; none for a coin. */
  splits: readonly Split[]
  /** Null when this asset has neither a forecast nor, for a stock, past picks. */
  forecast: TickerForecast | null
  /** From the run the forecast comes from; null when that run gave none. */
  verdict: OutlookVerdict | null
}

/**
 * The asset a symbol in the address means when the link doesn't say: a symbol only one asset type
 * allows, else a listed stock, else a coin the pipeline prices, else a stock.
 */
export async function resolveAssetType(supabase: Supabase, symbol: string): Promise<AssetType | null> {
  const stock = isValidSymbol(symbol, 'stock')
  const coin = isValidSymbol(symbol, 'crypto')
  if (!stock || !coin) return stock ? 'stock' : coin ? 'crypto' : null
  if (await isListedStock(supabase, symbol)) return 'stock'
  const priced = must(
    await supabase.from('daily_closes').select('symbol').eq('asset_type', 'crypto').eq('symbol', symbol).limit(1),
  ) as unknown[]
  return priced.length > 0 ? 'crypto' : 'stock'
}

const toNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

/** Everything the Ticker page shows for one asset. */
export async function loadTicker(supabase: Supabase, ref: AssetRef): Promise<TickerData> {
  const since = addDays(todayInToronto(), -HISTORY_DAYS)
  // the headlines follow the run whose counts are shown, so the run comes first
  const run = await lastPublishedRun(supabase)
  const newsSince = headlineSince(run, new Date())
  const [info, closes, fx, headlines, watch, { trades, splits }] = await Promise.all([
    supabase.from('symbols').select('name, market, exchange, active').eq('asset_type', ref.assetType).eq('symbol', ref.symbol).limit(1),
    fetchAll((from, to) =>
      supabase
        .from('daily_closes')
        .select('day, close, currency')
        .eq('asset_type', ref.assetType)
        .eq('symbol', ref.symbol)
        .gte('day', since)
        .order('day')
        .range(from, to),
    ),
    loadFx(supabase),
    supabase
      .from('news_items')
      .select('id, published_at, outlet, url, title, sentiment')
      .eq('asset_type', ref.assetType)
      .eq('symbol', ref.symbol)
      .gte('published_at', newsSince)
      .order('published_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(MAX_HEADLINES),
    supabase.from('watchlist').select('symbol').eq('asset_type', ref.assetType).eq('symbol', ref.symbol).limit(1),
    loadBook(supabase, ref),
  ])
  const live = await liveQuotes()

  const features = run
    ? (must(
        await supabase
          .from('features_live')
          .select('features')
          .eq('run_id', run.id)
          .eq('asset_type', ref.assetType)
          .eq('symbol', ref.symbol)
          .limit(1),
      ) as { features: Record<string, unknown> }[])
    : []
  const f = features[0]?.features
  const [forecast, verdict] = await Promise.all([
    loadForecast(supabase, ref.symbol, ref.assetType, run, f),
    run ? loadVerdict(supabase, ref, run.id) : null,
  ])
  const stories = toNumber(f?.news_stories_48h)
  const listed = (must(info) as { name: string; market: Market | null; exchange: string; active: boolean }[])[0]
  // A coin's row only says it's in the coin list; its name and exchange aren't shown.
  const stock = ref.assetType === 'stock' ? listed : undefined

  return {
    name: stock?.name ?? null,
    market: ref.assetType === 'crypto' ? null : (stock?.market ?? marketOf(ref.symbol)),
    exchange: stock?.exchange ?? null,
    // a Refresh's live price ends the chart, in the series' own currency (lib/quotes.ts)
    closes: [
      ...withLiveClose(
        (closes as { day: string; close: string | number; currency: Currency }[]).map((c) => ({
          day: c.day,
          close: Number(c.close),
          currency: c.currency,
        })),
        live?.quotes[assetKey(ref.assetType, ref.symbol)],
        fx.latest()?.usdCad ?? null,
        splits.splits,
      ),
    ],
    fx,
    headlines: (
      must(headlines) as {
        id: number
        published_at: string
        outlet: string
        url: string
        title: string
        sentiment: number | null
      }[]
    ).map((h) => ({ id: h.id, publishedAt: h.published_at, outlet: h.outlet, url: h.url, title: h.title, sentiment: h.sentiment })),
    news:
      run && stories !== null
        ? {
            run,
            stats: {
              stories,
              outlets: toNumber(f?.news_outlets_48h) ?? 0,
              sentiment: toNumber(f?.news_sentiment_mean),
              trend: toNumber(f?.news_sentiment_trend),
            },
          }
        : null,
    watched: (must(watch) as unknown[]).length > 0,
    watchable: listed?.active === true,
    positions: buildLedger(trades, fx).positions,
    splits: splits.splits,
    forecast,
    verdict,
  }
}

/**
 * A run's call on one asset: its watchlist verdict (a watched symbol), else, for a stock that run
 * picked, a Buy at the pick's horizon, so the Outlook never calls a pick "No clear edge". Null otherwise.
 */
async function loadVerdict(supabase: Supabase, ref: AssetRef, runId: number): Promise<OutlookVerdict | null> {
  const [said, picked] = await Promise.all([
    supabase
      .from('watchlist_verdicts')
      .select('verdict, reasons, details')
      .eq('run_id', runId)
      .eq('asset_type', ref.assetType)
      .eq('symbol', ref.symbol)
      .limit(1),
    ref.assetType === 'stock'
      ? supabase.from('picks').select('horizon_days').eq('run_id', runId).eq('asset_type', 'stock').eq('symbol', ref.symbol).limit(1)
      : null,
  ])
  const v = (must(said) as { verdict: Verdict; reasons: string[] | null; details: Record<string, unknown> | null }[])[0]
  if (v) return { verdict: v.verdict, horizon: verdictHorizon({ reasons: v.reasons ?? [], details: v.details ?? {} }) }
  const pick = picked ? (must(picked) as { horizon_days: number }[])[0] : undefined
  return pick ? { verdict: 'buy', horizon: pick.horizon_days } : null
}

/** One account's exit plan for a held asset, from the newest published run's actions. */
export interface HeldPlan {
  account: Account
  /** The run's action for it; null for one this page doesn't know (then no sell-at price is shown). */
  action: ActionKind | null
  /** The run flagged it for a review (shown as a Review chip beside the action, as on My Portfolio). */
  review: boolean
  /** Null for a row stored before plans existed, or one that can't be read. */
  exitPlan: ExitPlan | null
  /** The close the plan was built on, in the asset's own currency. */
  refPrice: number | null
}

/**
 * The newest published run's action rows for this asset, one per account that holds it, with each
 * exit plan (exit plan spec §7). Empty before the first run with actions or when that run didn't act on it.
 */
export async function loadHeldAction(supabase: Supabase, symbol: string, assetType: AssetType): Promise<HeldPlan[]> {
  const newest = must(
    await supabase
      .from('holding_actions')
      .select('run_id, runs!inner(published)')
      .eq('runs.published', true)
      .order('run_id', { ascending: false })
      .limit(1),
  ) as { run_id: number }[]
  if (newest.length === 0) return []
  const rows = must(
    await supabase
      .from('holding_actions')
      .select('account, action, review, exit_plan, ref_price')
      .eq('run_id', newest[0].run_id)
      .eq('symbol', symbol)
      .eq('asset_type', assetType)
      .order('account'),
  ) as { account: Account; action: string; review: boolean | null; exit_plan: unknown; ref_price: string | number | null }[]
  return rows.map((r) => {
    const ref = r.ref_price === null ? null : Number(r.ref_price)
    return {
      account: r.account,
      action: ACTION_KINDS.find((k) => k === r.action) ?? null,
      review: r.review === true,
      exitPlan: parseExitPlan(r.exit_plan, assetType),
      refPrice: ref !== null && Number.isFinite(ref) ? ref : null,
    }
  })
}

/** A forecast, and for a stock its explanation and past picks (Plan 4b). Coins are never picks. */
async function loadForecast(
  supabase: Supabase,
  symbol: string,
  assetType: AssetType,
  run: Run | null,
  features: Record<string, unknown> | undefined,
): Promise<TickerForecast | null> {
  const stock = assetType === 'stock'
  const [current, picked] = await Promise.all([
    run
      ? supabase
          .from('predictions')
          .select('horizon_days, q10, q50, q90, p_beat, benchmark')
          .eq('run_id', run.id)
          .eq('asset_type', assetType)
          .eq('symbol', symbol)
          .order('horizon_days')
      : null,
    stock
      ? supabase
          .from('picks')
          .select('id, run_id, style, horizon_days, exit_by, status, runs!inner(et_date, published), pick_outcomes(ret, bench_ret, excess, beat, hit_stop, exit_reason)')
          .eq('symbol', symbol)
          .eq('asset_type', 'stock')
          .eq('runs.published', true)
          .order('id', { ascending: false })
          .limit(10)
      : null,
  ])
  const rows = (current ? must(current) : []) as {
    horizon_days: number
    q10: number
    q50: number
    q90: number
    p_beat: number
    benchmark: string
  }[]
  // supabase-js types embedded rows as lists; many-to-one and one-to-one embeds arrive as one object
  const pastRows = (picked ? must(picked) : []) as unknown as {
    id: number
    run_id: number
    style: Style
    horizon_days: number
    exit_by: string
    status: PastPick['status']
    runs: { et_date: string }
    pick_outcomes: { ret: number; bench_ret: number; excess: number; beat: boolean; hit_stop: boolean; exit_reason: string } | null
  }[]
  if (rows.length === 0 && pastRows.length === 0) return null

  const runIds = [...new Set(pastRows.map((p) => p.run_id))]
  const thenRows = (
    runIds.length === 0
      ? []
      : must(
          await supabase
            .from('predictions')
            .select('run_id, horizon_days, p_beat')
            .eq('symbol', symbol)
            .eq('asset_type', assetType)
            .in('run_id', runIds),
        )
  ) as { run_id: number; horizon_days: number; p_beat: number }[]
  const pThen = new Map(thenRows.map((r) => [`${r.run_id}:${r.horizon_days}`, Number(r.p_beat)]))

  const advice = (features?.advice ?? null) as {
    horizon?: number
    top_factors?: { feature: string; contribution: number }[]
    catalysts?: Catalyst[]
    round_trip_cost?: number
    basis?: unknown
  } | null
  const value = (feature: string) => toNumber(features?.[feature]) ?? undefined

  return {
    benchmark: rows[0]?.benchmark ?? (assetType === 'crypto' ? 'BTC' : symbol.endsWith('.TO') ? 'XIU.TO' : 'SPY'),
    span: assetType === 'crypto' ? 'days' : 'trading days',
    horizons: rows.map((r) => ({
      horizon: r.horizon_days,
      q10: Number(r.q10),
      q50: Number(r.q50),
      q90: Number(r.q90),
      pBeat: Number(r.p_beat),
    })),
    advice:
      advice && typeof advice.horizon === 'number'
        ? {
            horizon: advice.horizon,
            topFactors: (advice.top_factors ?? []).map((t) => ({
              feature: t.feature,
              contribution: Number(t.contribution),
              value: value(t.feature),
            })),
            catalysts: advice.catalysts ?? [],
            cost: toNumber(advice.round_trip_cost),
            basis: typeof advice.basis === 'string' ? advice.basis : null,
          }
        : null,
    pastPicks: pastRows.map((p) => ({
      id: p.id,
      day: p.runs.et_date,
      style: p.style,
      horizon: p.horizon_days,
      pBeat: pThen.get(`${p.run_id}:${p.horizon_days}`) ?? null,
      exitBy: p.exit_by,
      status: p.status,
      outcome: p.pick_outcomes
        ? {
            ret: Number(p.pick_outcomes.ret),
            benchRet: Number(p.pick_outcomes.bench_ret),
            excess: Number(p.pick_outcomes.excess),
            beat: p.pick_outcomes.beat,
            hitStop: p.pick_outcomes.hit_stop,
            exitReason: p.pick_outcomes.exit_reason,
          }
        : null,
    })),
  }
}
