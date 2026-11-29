/**
 * The short "why" beside a watchlist verdict (spec §6.5), on Today's Picks and the Watchlist.
 * A Buy's details are its pick's (style, horizon_days, exit_by, rank when picked); its P(beat)
 * is in the first reason, "P(beat SPY) 0.64 over 10 trading days" (pipeline recommend/verdicts.py).
 */

import { holdText } from './advice'
import { type AvoidCheck, avoidLabel, avoidWhy } from './low-rank'
import {
  ACTION_LABELS,
  actionGroup,
  cardReason,
  holdShowsPlan,
  type HoldingAction,
  holdText as holdingHoldText,
  soldForRank,
} from './portfolio/actions'
import { assetCurrency } from './portfolio/exit-plan'
import { assetKey } from './portfolio/types'

export type Verdict = 'buy' | 'hold' | 'avoid'

export interface VerdictLike {
  verdict: Verdict
  market: 'US' | 'TSX' | null
  reasons: readonly string[]
  details: Record<string, unknown>
}

export const VERDICT_LABEL: Record<Verdict, string> = { buy: 'Buy', hold: 'Hold', avoid: 'Avoid' }

const P_BEAT = /^P\(beat (\S+)\) (\d*\.?\d+)/

const int = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null)

const OVER_DAYS = /over (\d+) trading days/

/**
 * The horizon a verdict was judged at: a Buy's `horizon_days`, a Hold's `horizon` (its best-ratio
 * horizon), else the N in an Avoid's "P(beat …) 0.38 over N trading days" (pipeline recommend/verdicts.py);
 * null when it names none (a coin without a model).
 */
export function verdictHorizon(v: Pick<VerdictLike, 'reasons' | 'details'>): number | null {
  const said = OVER_DAYS.exec(v.reasons[0] ?? '')
  return int(v.details.horizon_days) ?? int(v.details.horizon) ?? (said ? int(Number(said[1])) : null)
}

/** An Avoid made by the model rank (spec 2026-11-29): its details are `{rule: 'rank', pct, scored}`. */
export function isRankVerdict(v: Pick<VerdictLike, 'verdict' | 'details'>): boolean {
  return v.verdict === 'avoid' && v.details.rule === 'rank'
}

/**
 * Long, for the Watchlist: "Swing · hold ~10 trading days · exit by Oct 30 · 64% to beat SPY · also today's #1 US pick".
 * Short, for the picks sidebar: "Swing · ~10 trading days · exit by Oct 30 · 64%".
 * A Hold or Avoid gives its reasons, and says when its market's picks are off this run. An Avoid by the model
 * rank gives the rank in words and the latest check's numbers (long), or the badge's words (short); the rank
 * does not depend on the market's picks, so it never says they are off. `check` is the latest check of the
 * avoid rule (`loadAvoidCheck`); a caller that shows only the short form passes null.
 */
export function verdictWhy(v: VerdictLike, form: 'long' | 'short', check: AvoidCheck | null): string {
  const d = v.details
  if (isRankVerdict(v)) {
    const rank = { pct: d.pct as number, scored: d.scored as number }
    return form === 'long' ? avoidWhy(rank, check) : avoidLabel(rank.pct)
  }
  const horizon = int(d.horizon_days) ?? int(d.horizon)
  const style = d.style === 'swing' ? 'Swing' : d.style === 'position' ? 'Position' : null
  const exitBy = typeof d.exit_by === 'string' ? d.exit_by : null
  const odds = P_BEAT.exec(v.reasons[0] ?? '')
  if (v.verdict === 'buy' && style && horizon && exitBy && odds) {
    const p = `${Math.round(Number(odds[2]) * 100)}%`
    if (form === 'short') return `${style} · ${holdText(horizon, exitBy)} · ${p}`
    const rank = int(d.rank)
    const extra = rank !== null && v.market ? ` · also today's #${rank} ${v.market} pick` : d.held === true ? ' · you hold it' : ''
    const note = form === 'long' && v.reasons.length > 2 ? ` · ${v.reasons.slice(2).join('; ')}` : ''
    return `${style} · hold ${holdText(horizon, exitBy)} · ${p} to beat ${odds[1]}${extra}${note}`
  }
  const off = v.market && d.market_picks_enabled === false ? ` · picks off for ${v.market} this run` : ''
  return `${v.reasons.join('; ')}${off}`
}

/** What a held symbol's call reads from a run's `holding_actions`. */
export type HeldActionLike = Pick<
  HoldingAction,
  'account' | 'symbol' | 'assetType' | 'action' | 'review' | 'reasons' | 'horizonDays' | 'exitBy'
> & { exitPlan?: HoldingAction['exitPlan'] }

/** My Portfolio's group: a Hold or Add with a review flag is Review there. */
export type HeldGroup = 'sell' | 'trim' | 'review' | 'add' | 'hold'

/** A held symbol's call on the Watchlist and the Picks sidebar: My Portfolio's action, not a buy verdict. */
export interface HeldCall {
  group: HeldGroup
  label: string
  why: string
  /** A Sell made for the model rank (its first reason), so its why already says the rank. */
  rank: boolean
}

const URGENCY: readonly HeldGroup[] = ['sell', 'trim', 'review', 'add', 'hold']

/** A plain Hold's text; when it shows an unvalidated plan's numbers, it says so (R17). */
function holdWhy(a: HeldActionLike): string {
  const text = holdingHoldText(a, assetCurrency(a.assetType, a.symbol))
  return holdShowsPlan(a.exitPlan) && a.exitPlan.status === 'unvalidated' ? `${text} · not validated yet` : text
}

/**
 * Each held symbol's call by asset key, so a watched symbol you hold says what My Portfolio says.
 * Held in several accounts, it takes the most urgent action (Sell, Trim, Review, Add, Hold) and says
 * when the other accounts' actions differ. A Sell for the model rank gives the rank sentence and then the
 * numbers of `check`, the latest check of the avoid rule (`loadAvoidCheck`).
 */
export function heldCalls(actions: readonly HeldActionLike[], check: AvoidCheck | null): Map<string, HeldCall> {
  const found = new Map<string, { call: HeldCall; groups: Set<HeldGroup> }>()
  for (const a of actions) {
    const group: HeldGroup = actionGroup(a) ?? 'hold'
    const call = {
      group,
      label: group === 'review' ? 'Review' : ACTION_LABELS[a.action],
      why: group === 'hold' ? holdWhy(a) : cardReason(a, check),
      rank: soldForRank(a),
    }
    const key = assetKey(a.assetType, a.symbol)
    const seen = found.get(key)
    if (!seen) found.set(key, { call, groups: new Set([group]) })
    else {
      seen.groups.add(group)
      if (URGENCY.indexOf(group) < URGENCY.indexOf(seen.call.group)) seen.call = call
    }
  }
  return new Map(
    [...found].map(([key, { call, groups }]) => [
      key,
      { ...call, why: `You hold it · ${call.why}${groups.size > 1 ? ' · other accounts differ, see Portfolio' : ''}` },
    ]),
  )
}
