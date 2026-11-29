'use client'

import { Info, Scale } from 'lucide-react'
import { LowRankChip } from '@/components/LowRankChip'
import { PICK_BAR } from '@/components/picks/BestChance'
import { RangeBar } from '@/components/picks/RangeBar'
import { Tabs } from '@/components/Tabs'
import { useForecast } from '@/components/ticker/ForecastCard'
import { fmtPct, fmtPrice } from '@/lib/format'
import { type AvoidCheck, avoidWhy, type RankFlag } from '@/lib/low-rank'
import { edgeWords } from '@/lib/outlook'
import type { Currency } from '@/lib/portfolio/types'
import type { Verdict } from '@/lib/verdicts'

const chance = (p: number) => `${Math.round(p * 100)}%`

/**
 * The stock page's Outlook (spec §7.7, ticker_2.html): the run's verdict in words as the headline ("No clear
 * edge" for a Hold or no verdict), the chance of beating the market as a number at the selected horizon, the
 * horizon control (only the horizons the run forecast), the picks' bar, and the likely price range there if
 * the benchmark is flat. `judgedAt` is the horizon the verdict was judged at. Without a forecast it says when
 * one appears (`emptyText`).
 *
 * A stock flagged avoid by model rank reads Avoid unless the run says Buy (spec 2026-11-29): the rank sentence
 * and the check's numbers follow the headline, with no judged horizon, with or without a forecast. Otherwise a
 * rank flag is the badge beside the headline, also without a forecast.
 */
export function OutlookCard({
  verdict,
  judgedAt,
  price,
  currency,
  coin,
  rank,
  check,
  emptyText,
}: {
  verdict: Verdict | null
  judgedAt: number | null
  /** The last price, in `currency`; null before the first close. */
  price: number | null
  currency: Currency
  coin: boolean
  /** The latest run's model rank flag (Low model rank, or avoid), when it flagged this stock. */
  rank?: RankFlag
  /** The latest check of the avoid rule, for a stock flagged avoid; null before the first check. */
  check?: AvoidCheck | null
  emptyText: string
}) {
  const f = useForecast()
  const head = (
    <h2 id="outlook-h">
      <Scale aria-hidden="true" />
      Outlook
    </h2>
  )
  const rankAvoid = rank?.avoid === true && verdict !== 'buy'
  const edge = (words: string | null) => (
    <div className="edge-line">
      {words !== null && (
        <span className="headline-edge" data-testid="edge">
          {words}
        </span>
      )}
      {rank && !rankAvoid && <LowRankChip flag={rank} check={check} />}
    </div>
  )
  const why = rank && rankAvoid && (
    <p className="sub small" style={{ margin: '0 0 8px' }} data-testid="rank-avoid">
      {avoidWhy(rank, check ?? null)}
    </p>
  )
  if (!f || !f.row) {
    return (
      <section className="card card-pad enter t-outlook" id="outlook" aria-labelledby="outlook-h">
        <div className="section-head">{head}</div>
        {rankAvoid ? edge('Avoid') : rank && edge(null)}
        {why}
        {f ? (
          <p className="sub" style={{ margin: 0 }}>
            No forecast this run. Its earlier picks are under Past picks.
          </p>
        ) : (
          <div className="banner info">
            <Info />
            <div>{emptyText}</div>
          </div>
        )}
      </section>
    )
  }
  const { row, forecast } = f
  const span = forecast.span
  const bench = forecast.benchmark
  const n = row.horizon
  const at = (q: number) => (price === null ? null : fmtPrice(price * (1 + q), currency))
  const scale = [
    { label: 'Low (q10)', q: row.q10 },
    { label: 'Median', q: row.q50 },
    { label: 'High (q90)', q: row.q90 },
  ]
  return (
    <section className="card card-pad enter t-outlook" id="outlook" aria-labelledby="outlook-h">
      <div className="section-head">
        {head}
        <Tabs
          className="seg"
          items={forecast.horizons.map((h) => ({ value: String(h.horizon), label: `${h.horizon}d` }))}
          value={String(n)}
          onChange={(v) => f.setHorizon(Number(v))}
          label={`Forecast horizon in ${span}`}
        />
      </div>
      {edge(rankAvoid ? 'Avoid' : edgeWords(verdict))}
      {why}
      {!rankAvoid && verdict !== null && judgedAt !== null && judgedAt !== n && (
        <p className="sub small" style={{ margin: '0 0 4px' }}>
          The verdict is for {judgedAt} {span}.
        </p>
      )}
      <div className="chance" data-testid="chance">
        <span className="num">{chance(row.pBeat)}</span>
        <span className="sub">
          chance to beat {coin ? bench : 'the market'} over {n} {span}
        </span>
      </div>
      <p className="sub small" style={{ margin: '8px 0 0' }}>
        A coin flip is 50%.{coin ? '' : ` Picks need ${PICK_BAR}.`}
      </p>
      <div className="outlook-range">
        <span className="label">
          Likely range at {n} {span}
        </span>
        <RangeBar q10={row.q10} q50={row.q50} q90={row.q90} benchmark={bench} />
        <div className="scale">
          {scale.map((s) => (
            <div key={s.label}>
              <span className="label">{s.label}</span>
              <b>{at(s.q) ?? fmtPct(s.q * 100)}</b>
              {price !== null && <span className="num sub">{fmtPct(s.q * 100)}</span>}
            </div>
          ))}
        </div>
        <p className="sub small" style={{ margin: '10px 0 0' }}>
          {price !== null && <>The circle is the last price, {fmtPrice(price, currency)}. </>}
          If {bench} is flat, the price should land inside the range about 8 times in 10.
        </p>
        {forecast.advice?.basis && (
          <p className="sub small" style={{ margin: '6px 0 0' }}>
            {forecast.advice.basis}
          </p>
        )}
      </div>
    </section>
  )
}

/**
 * On a phone, under the price: the outlook in one line, linking to the Outlook card. Nothing without a forecast.
 * The verdict is paired with the horizon it was judged at (`judgedAt`), not the one the Outlook control is on;
 * when they differ, the chance names its own horizon.
 *
 * An Avoid by model rank (`avoid`, the stock's rank flag when it reads Avoid) was judged at no horizon and is never
 * explained by a probability (spec 2026-11-29): the line names no horizon, whatever the Outlook control is on, and
 * the first thing after the word is the rank sentence, then the numbers of `check`, the latest check of the avoid
 * rule, as in the Outlook card. It shows with or without a forecast, as the card does.
 */
export function PhoneOutlook({
  verdict,
  judgedAt,
  coin,
  avoid = null,
  check = null,
}: {
  verdict: Verdict | null
  judgedAt: number | null
  coin: boolean
  avoid?: { pct: number; scored: number } | null
  check?: AvoidCheck | null
}) {
  const f = useForecast()
  if (avoid) {
    return (
      <a className="phone-outlook" href="#outlook">
        <Scale aria-hidden="true" />
        <span>
          <b>Outlook: Avoid.</b> <span className="sub">{avoidWhy(avoid, check)}</span>
        </span>
      </a>
    )
  }
  if (!f || !f.row) return null
  const words = edgeWords(verdict)
  const { span } = f.forecast
  const n = f.row.horizon
  const judged = verdict !== null && judgedAt !== null ? judgedAt : n
  return (
    <a className="phone-outlook" href="#outlook">
      <Scale aria-hidden="true" />
      <span>
        <b>
          Outlook ({judged} {span}): {words === 'No clear edge' ? 'no clear edge' : words}.
        </b>{' '}
        <span className="sub">
          {chance(f.row.pBeat)} chance to beat {coin ? f.forecast.benchmark : 'the market'}
          {judged !== n && ` over ${n} ${span}`}.
        </span>
      </span>
    </a>
  )
}
