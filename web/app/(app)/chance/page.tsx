import { Info } from 'lucide-react'
import type { Metadata } from 'next'
import { ChanceList } from '@/components/chance/ChanceList'
import { ChanceRecord } from '@/components/chance/ChanceRecord'
import { ownerClient } from '@/lib/auth'
import { CHANCE_LINE, EMPTY_LINE, chanceNotice, recordOf } from '@/lib/chance'
import { loadChance } from '@/lib/data/chance'
import { nyTime } from '@/lib/daytrade'

export const metadata: Metadata = { title: '+5% Chance' }

const GROUPS = [3, 5, 10] as const

/**
 * +5% Chance: each morning before the open, the pipeline ranks the cheap US stocks by the model's chance of
 * reaching +5% above the open and stores the top 10 with each one's likely high; the next morning it settles
 * each pick. The page shows the newest list, the record of the settled picks (top 3, 5 and 10, US$100 each),
 * the newest weekly test, and the 5 earlier lists; the likely-high note shows once, under the newest list. Display only: nothing here places an order or links to a
 * broker. Before the first training run there is no model and no list, and the page says when the first one comes.
 * When the newest list is not today's (New York), a line under the heading says why: this morning's stage failed,
 * was skipped (and why), or has not stored a list yet (lib/chance chanceNotice).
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
    <main className="page">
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
            <ChanceList day={newest.day} picks={newest.picks} note />
          ) : (
            <div className="banner info enter">
              <Info />
              <div>No list yet.</div>
            </div>
          )}
          <ChanceRecord records={GROUPS.map((top) => recordOf(settled, top))} model={model} />
          {earlier.map((list) => (
            <ChanceList key={list.day} day={list.day} picks={list.picks} />
          ))}
        </>
      )}
    </main>
  )
}
