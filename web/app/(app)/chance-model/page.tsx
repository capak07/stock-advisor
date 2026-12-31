import { Info } from 'lucide-react'
import type { Metadata } from 'next'
import { ChanceFold, ChanceList } from '@/components/chance/ChanceList'
import { ChanceRecord } from '@/components/chance/ChanceRecord'
import { ownerClient } from '@/lib/auth'
import { EMPTY_LINE, MODEL_PAGE_LINE, chanceNotice, comparisonOf, modelRecordOf } from '@/lib/chance'
import { loadChance } from '@/lib/data/chance'
import { nyTime } from '@/lib/daytrade'
import { refreshSpikeNow } from '../spikes/actions'

export const metadata: Metadata = { title: 'Model top 10' }

/** The record's rows: the model's own #1 each morning ("Top stock", owner 2026-12-11, as +5% Chance), then its top 3, 5
 * and 10. */
const GROUPS = [1, 3, 5, 10] as const
const COMPARED = [3, 5] as const

/**
 * Model top 10 (owner 2026-12-07, after a morning when the model's own top 3 all reached +5% and the pre-market
 * order's top 3 did not: "create a new page below the +5% chance show the model's top 10 like the 5% chance page"):
 * the same stored +5% picks as +5% Chance, in the model's own order by chance instead of the pre-market move
 * (lib/chance modelOrderOf). The newest morning's top 10 with each stock's live price and its change since today's
 * open (Spike watch's `refreshSpikeNow` lookup, without +5% Chance's breakouts), its place on +5% Chance and a Runner pill
 * on a top-3 stock that rose 40% or more the day before (owner 2026-12-22, lib/chance isRunner); the record of the model's settled top stock
 * alone and its top 3, 5 and 10 (US$100 each), with the model's order against the pre-market order on the same mornings, folded; the 10
 * earlier mornings, each folded to its top 3. Display only: nothing here places an order or links to a broker.
 * Before the first training run there is no model and no list, and the page says when the first one comes; when the
 * newest list is not today's (New York), a line under the heading says why (lib/chance chanceNotice).
 */
export default async function ChanceModelPage() {
  const supabase = await ownerClient()
  if (!supabase) return null // the layout is showing the not-the-owner notice
  const today = nyTime(new Date().toISOString()).day
  const { lists, settled, model, lastCheck } = await loadChance(supabase)
  const empty = model === null && lists.length === 0
  const [newest, ...earlier] = lists
  const notice = empty ? null : chanceNotice(newest?.day ?? null, today, lastCheck)

  return (
    <main className="page ch-page">
      <div className="page-head enter">
        <div style={{ minWidth: 0 }}>
          <div className="label">Under $5 · the model&apos;s own order</div>
          <h1 style={{ marginTop: 6 }}>Model top 10</h1>
          <p className="sub">{empty ? EMPTY_LINE : MODEL_PAGE_LINE}</p>
          {notice && (
            <p className="dt-status" data-testid="chance-notice">
              <span className={`dot ${notice.failed ? 'failed' : 'skipped'}`} />
              <span>{notice.text}</span>
            </p>
          )}
        </div>
      </div>
      {!empty && (
        <>
          {newest ? (
            <ChanceList day={newest.day} picks={newest.picks} order="model" refresh={refreshSpikeNow} note />
          ) : (
            <div className="banner info enter">
              <Info />
              <div>No list yet.</div>
            </div>
          )}
          <ChanceRecord
            records={GROUPS.map((top) => modelRecordOf(settled, top))}
            comparisons={COMPARED.map((top) => comparisonOf(settled, top))}
            changed={null}
            model={model}
            order="model"
          />
          {earlier.length > 0 && (
            <section className="card card-pad enter" aria-labelledby="chance-earlier-h">
              <div className="section-head ch-head">
                <h2 id="chance-earlier-h">Earlier mornings</h2>
                <span className="label">top 3 · after the spread</span>
              </div>
              {earlier.map((list) => (
                <ChanceFold key={list.day} day={list.day} picks={list.picks} order="model" />
              ))}
            </section>
          )}
        </>
      )}
    </main>
  )
}
