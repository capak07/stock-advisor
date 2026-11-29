import Link from 'next/link'
import type { ExitView, VerdictView } from '@/lib/data/picks'
import { fmtPct, fmtPrice } from '@/lib/format'
import type { AvoidCheck } from '@/lib/low-rank'
import type { Market } from '@/lib/portfolio/types'
import { tickerHref } from '@/lib/ticker'
import { edgeWords, verdictChip } from '@/lib/outlook'
import { verdictWhy } from '@/lib/verdicts'

/**
 * The run's verdict for every watched symbol: market, chip and a short why. A held symbol's why is My
 * Portfolio's (`loadHeldCalls`), so a Sell for the model rank gives the avoid check's numbers there; an Avoid
 * for the model rank gives the rank sentence and then the numbers of `check`, the latest check of the avoid
 * rule (`loadAvoidCheck`), as every card that shows an Avoid does (spec 2026-11-29).
 */
export function VerdictList({ verdicts, check }: { verdicts: VerdictView[]; check: AvoidCheck | null }) {
  return (
    <div className="card card-pad">
      <div className="section-head" style={{ marginBottom: 2 }}>
        <h2>Watchlist verdicts</h2>
        <Link href="/watchlist" className="sub">
          Edit
        </Link>
      </div>
      {verdicts.length === 0 ? (
        <p className="sub" style={{ margin: '10px 0 0' }}>
          Nothing watched this run. Add symbols on the Watchlist to get a verdict each run.
        </p>
      ) : (
        <div className="verdicts">
          {verdicts.map((v) => (
            <div key={`${v.assetType}:${v.symbol}`} className="verdict">
              <Link className="sym" href={tickerHref(v.symbol, v.assetType)}>
                {v.symbol}
              </Link>
              <span className="sub" style={{ gridColumn: 'auto' }}>
                {v.market ?? 'Crypto'}
              </span>
              {v.held ? (
                <span className={`chip ${v.held.group}`}>{v.held.label}</span>
              ) : (
                <span className={`chip ${verdictChip(v.verdict)}`}>{edgeWords(v.verdict)}</span>
              )}
              <span className="sub">{v.held ? v.held.why : verdictWhy(v, 'short', check)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const STYLE = { swing: 'Swing', position: 'Position' } as const

/** The picks this run told the owner to exit (Plan 4c), headed by their market; hidden when there are none. */
export function ExitEarlyCard({ market, exits }: { market: Market; exits: ExitView[] }) {
  if (exits.length === 0) return null
  return (
    <div className="card card-pad" id={`exit-early-${market.toLowerCase()}`}>
      <h2 style={{ marginBottom: 6 }}>
        Exit early <span className="sub" style={{ fontWeight: 400 }}>{market}</span>
      </h2>
      {exits.map((e) => (
        <div key={e.id} className="verdict">
          <Link className="sym" href={tickerHref(e.symbol, 'stock')}>
            {e.symbol}
          </Link>
          <span className="sub" style={{ gridColumn: 'auto' }}>
            {STYLE[e.style]} · {e.horizon}d
          </span>
          <span className="chip sell">Exit</span>
          <span className="sub">
            {e.reason === 'stop' ? 'stop hit' : 'P fell to 0.42 or below'} · exited at{' '}
            {fmtPrice(e.exitPrice, market === 'US' ? 'USD' : 'CAD')} ·{' '}
            <span className={`num ${e.ret < 0 ? 'loss' : 'gain'}`}>{fmtPct(e.ret * 100)}</span>
          </span>
        </div>
      ))}
    </div>
  )
}
