import { Info } from 'lucide-react'
import type { Metadata } from 'next'
import { ChanceFold, ChanceList } from '@/components/chance/ChanceList'
import { ChanceRecord } from '@/components/chance/ChanceRecord'
import { ownerClient } from '@/lib/auth'
import {
  CHANCE_LINE,
  EMPTY_LINE,
  bestRecordOf,
  chanceNotice,
  comparisonOf,
  heavyVolumeRecordOf,
  orderChangedLine,
  recordOf,
  shortSurgeRecordOf,
  strongRecordOf,
  wideRangeRecordOf,
} from '@/lib/chance'
import { loadChance } from '@/lib/data/chance'
import { nyTime } from '@/lib/daytrade'
import { refreshChanceNow } from './actions'

export const metadata: Metadata = { title: '+5% Chance' }

/** The record's rows: each morning's top stock (owner 2026-12-08), then the top 3, 5 and 10. */
const GROUPS = [1, 3, 5, 10] as const
const COMPARED = [3, 5] as const

/**
 * +5% Chance: each morning before the open, the pipeline takes the model's top 30 cheap US stocks by chance of
 * reaching +5% above the open, ranks them by the pre-market move (the model's order when fewer than 80% of the
 * pre-market prices load) and stores all 30 with each one's likely high; that evening it settles each pick (else
 * the next morning).
 * The page shows one list a morning (owner 2026-12-07: the model's own top 10 beside it is gone; design in
 * docs/superpowers/specs/2026-12-07-chance-one-list-design.md): the newest list (its top 10 with each stock's live
 * price and its change since today's open, from the server action `refreshChanceNow`; the likely-high note under
 * it, once), then the record of the settled picks (top 3, 5 and 10 as listed, US$100 each, as a table; the
 * pre-market order against the model's on the same mornings, folded; the day the order changed, the newest weekly
 * test, the fixed study line and the model's age), then the 5 earlier mornings, each folded to one line (its top
 * 3 and their total after the spread) that opens to its list. Display only: nothing here places an order or links
 * to a broker. Before the first training run there is no model and no list, and the page says when the first one
 * comes. When the newest list is not today's (New York), a line under the heading says why: this morning's stage
 * failed, was skipped (and why), or has not stored a list yet (lib/chance chanceNotice).
 */
export default async function ChancePage() {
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
          <div className="label">Under $5 · ranked before the open</div>
          <h1 style={{ marginTop: 6 }}>+5% Chance</h1>
          <p className="sub">{empty ? EMPTY_LINE : CHANCE_LINE}</p>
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
            <ChanceList day={newest.day} picks={newest.picks} refresh={refreshChanceNow} note />
          ) : (
            <div className="banner info enter">
              <Info />
              <div>No list yet.</div>
            </div>
          )}
          <ChanceRecord
            records={GROUPS.map((top) => recordOf(settled, top))}
            comparisons={COMPARED.map((top) => comparisonOf(settled, top))}
            changed={orderChangedLine([...settled, ...lists.flatMap((list) => list.picks)])}
            model={model}
            best={bestRecordOf(settled)}
            strong={strongRecordOf(settled)}
            shortSurge={shortSurgeRecordOf(settled)}
            heavyVolume={heavyVolumeRecordOf(settled)}
            wideRange={wideRangeRecordOf(settled)}
          />
          {earlier.length > 0 && (
            <section className="card card-pad enter" aria-labelledby="chance-earlier-h">
              <div className="section-head ch-head">
                <h2 id="chance-earlier-h">Earlier mornings</h2>
                <span className="label">top 3 · after the spread</span>
              </div>
              {earlier.map((list) => (
                <ChanceFold key={list.day} day={list.day} picks={list.picks} />
              ))}
            </section>
          )}
        </>
      )}
    </main>
  )
}
