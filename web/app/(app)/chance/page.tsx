import { Info } from 'lucide-react'
import type { Metadata } from 'next'
import { ChanceMorning } from '@/components/chance/ChanceList'
import { ChanceRecord } from '@/components/chance/ChanceRecord'
import { ownerClient } from '@/lib/auth'
import { CHANCE_LINE, EMPTY_LINE, chanceNotice, comparisonOf, orderChangedLine, recordOf } from '@/lib/chance'
import { loadChance } from '@/lib/data/chance'
import { nyTime } from '@/lib/daytrade'

export const metadata: Metadata = { title: '+5% Chance' }

const GROUPS = [3, 5, 10] as const
const COMPARED = [3, 5] as const

/**
 * +5% Chance: each morning before the open, the pipeline takes the model's top 30 cheap US stocks by chance of
 * reaching +5% above the open, ranks them by the pre-market move (the model's order when fewer than 80% of the
 * pre-market prices load) and stores all 30 with each one's likely high; the next morning it settles each pick.
 * The page shows the newest list (its top 10), the record of the settled picks (top 3, 5 and 10 as listed,
 * US$100 each; the day the order changed; the pre-market order against the model's on the same mornings), the
 * newest weekly test and the fixed study line, and the 5 earlier lists; the likely-high note shows once, under
 * the newest list. A morning ranked by the pre-market move also shows the model's top 10 by chance beside its
 * list, under the same heading (components/chance ChanceMorning), so a top pick of the model's that the move
 * ranked low is not hidden. Display only: nothing here places an order or links to a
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
            <ChanceMorning day={newest.day} picks={newest.picks} note />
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
          />
          {earlier.map((list) => (
            <ChanceMorning key={list.day} day={list.day} picks={list.picks} />
          ))}
        </>
      )}
    </main>
  )
}
