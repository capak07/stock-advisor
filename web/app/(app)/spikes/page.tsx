import { ChevronRight, TriangleAlert } from 'lucide-react'
import type { Metadata } from 'next'
import { SpikeFold, SpikeList } from '@/components/spikes/SpikeList'
import { SpikeRecord } from '@/components/spikes/SpikeRecord'
import { ownerClient } from '@/lib/auth'
import { loadSpikes, type SpikesData } from '@/lib/data/spikes'
import { nyTime } from '@/lib/daytrade'
import { EMPTY_LINE, NOTES, SPIKES_LINE, spikesNotice } from '@/lib/spikes'
import { refreshSpikeNow } from './actions'

export const metadata: Metadata = { title: 'Spike watch' }

/** The earlier mornings shown under the record, each folded. */
const EARLIER = 5

/** The page's limits, folded (owner 2026-12-07): the heading is the fold's button, so it is reached and read as one. */
function Notes() {
  return (
    <section className="card card-pad enter" aria-labelledby="spike-notes-h" data-testid="spike-notes">
      <details className="ch-fold sw-notes">
        <summary>
          <ChevronRight className="chev" aria-hidden />
          <h2 id="spike-notes-h">Notes</h2>
          <span className="ch-fold-top">{`${NOTES.length} notes`}</span>
        </summary>
        <ul className="dt-notes">
          {NOTES.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </details>
    </section>
  )
}

/**
 * Spike watch (owner 2026-12-04): each morning before the open, the pipeline lists the cheap US stocks whose tradable
 * shares just shrank (a recent reverse split, List A, or a float under a million shares, List F) and that showed heat
 * on the last session, and settles each list that evening (else the next morning), every result from the listing
 * day's open (owner 2026-12-08). Each list is ranked by the pre-market move and shows its top 10 (owner 2026-12-05). Laid out like +5%
 * Chance and Model top 10 (owner 2026-12-07): the newest list with a simple Price now (the server action `refreshSpikeNow`: when the page opens, every minute during the list day's
 * session, and on its Refresh), the record since the first list as a small table, the 5 earlier mornings each folded
 * to one line, and the notes folded. When the newest list is not today's (New York), a line under the heading says why
 * (lib/spikes spikesNotice). If the tables cannot be read (migration 0025 not applied yet), it says so instead of
 * failing (Ruling R8). Display only: nothing is ordered.
 */
export default async function SpikesPage() {
  const supabase = await ownerClient()
  if (!supabase) return null // the layout is showing the not-the-owner notice
  const today = nyTime(new Date().toISOString()).day
  let data: SpikesData | null = null
  let error: string | null = null
  try {
    data = await loadSpikes(supabase)
  } catch (e) {
    error = (e instanceof Error ? e.message : String(e)).slice(0, 200)
  }
  const lists = data?.lists ?? []
  const [newest, ...earlier] = lists
  const notice = data ? spikesNotice(newest?.day.day ?? null, today, data.lastCheck) : null

  return (
    <main className="page ch-page">
      <div className="page-head enter">
        <div style={{ minWidth: 0 }}>
          <div className="label">Under $20 · listed before the open</div>
          <h1 style={{ marginTop: 6 }}>Spike watch</h1>
          <p className="sub">{data && lists.length === 0 ? EMPTY_LINE : SPIKES_LINE}</p>
          {notice && (
            <p className="dt-status" data-testid="spike-notice">
              <span className={`dot ${notice.failed ? 'failed' : 'skipped'}`} />
              <span>{notice.text}</span>
            </p>
          )}
        </div>
      </div>
      {error !== null && (
        <div className="banner warn enter" role="alert" data-testid="spike-error">
          <TriangleAlert />
          <div>{`Spike watch could not load: ${error}`}</div>
        </div>
      )}
      {data && newest && (
        <>
          <SpikeList day={newest.day} rows={newest.rows} refresh={refreshSpikeNow} note />
          <SpikeRecord rows={data.history} days={data.days} />
          {earlier.length > 0 && (
            <section className="card card-pad enter" aria-labelledby="spike-earlier-h">
              <div className="section-head ch-head">
                <h2 id="spike-earlier-h">Earlier mornings</h2>
                <span className="label">top 10 · from the open</span>
              </div>
              {earlier.slice(0, EARLIER).map((list) => (
                <SpikeFold key={list.day.day} day={list.day} rows={list.rows} />
              ))}
            </section>
          )}
        </>
      )}
      <Notes />
    </main>
  )
}
