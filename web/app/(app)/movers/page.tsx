import { ChevronRight, TriangleAlert } from 'lucide-react'
import type { Metadata } from 'next'
import { MoversFold, MoversList } from '@/components/movers/MoversList'
import { MoversRecord } from '@/components/movers/MoversRecord'
import { ownerClient } from '@/lib/auth'
import { serverNow } from '@/lib/data/clock'
import { loadMovers } from '@/lib/data/movers'
import { EARLIER, EMPTY_LINE, HEAD_LABEL, NOTES, NOT_SET_UP_LINE, PAGE_LINE, TITLE, listKey, type MoversData } from '@/lib/movers'
import { refreshMoversNow } from './actions'

export const metadata: Metadata = { title: TITLE }

/** The page's limits, folded: the heading is the fold's button, so it is reached and read as one. */
function Notes() {
  return (
    <section className="card card-pad enter" aria-labelledby="mv-notes-h" data-testid="mv-notes">
      <details className="ch-fold sw-notes">
        <summary>
          <ChevronRight className="chev" aria-hidden />
          <h2 id="mv-notes-h">Notes</h2>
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

/** One card holding a single line: the lists are not set up yet, or nothing is stored yet. */
function LineCard({ line, testId }: { line: string; testId: string }) {
  return (
    <section className="card card-pad enter" data-testid={testId}>
      <p className="sub">{line}</p>
    </section>
  )
}

/**
 * Pre-market movers (owner 2026-12-10): each trading morning the pipeline lists the US stocks that closed between
 * US$0.20 and US$20 the session before and trade 10% or more above that close before the open, every five minutes
 * from 7:00 to 9:00 AM New York time, each with its newest Yahoo headline since the close, keeping
 * each stock's first-listed price for good, and settles each on that day's regular-session high and close
 * (lib/movers.ts). Laid out as Spike watch: the head, then the newest morning with a
 * live Price now while any of its stocks is open (the server action `refreshMoversNow`), the record since the first
 * morning, the earlier mornings each folded to one line, and the notes folded. An open page shows a newer list once
 * one is stored: the live-price action names the newest list and the card re-renders the page from the server when it
 * is another one (components/movers/MoversList). Before migration 0030 is applied the page says the lists are not set
 * up yet; with nothing stored, when the first list comes; if the lists cannot be read, it says so instead of failing.
 * A stock that is Best or Strong on the morning's +5% Chance list carries that pill beside its symbol (owner 2026-12-28,
 * lib/movers pillsOf): from about 8:25 AM New York time, when that list is built.
 * Display only: rule matches, not picks; nothing is ordered.
 */
export default async function MoversPage() {
  const supabase = await ownerClient()
  if (!supabase) return null // the layout is showing the not-the-owner notice
  let data: MoversData | null = null
  let error: string | null = null
  try {
    data = await loadMovers(supabase)
  } catch (e) {
    error = (e instanceof Error ? e.message : String(e)).slice(0, 200)
  }
  const now = await serverNow()
  const [newest, ...earlier] = data?.mornings ?? []

  return (
    <main className="page ch-page">
      <div className="page-head enter">
        <div style={{ minWidth: 0 }}>
          <div className="label">{HEAD_LABEL}</div>
          <h1 style={{ marginTop: 6 }}>{TITLE}</h1>
          <p className="sub">{PAGE_LINE}</p>
        </div>
      </div>
      {error !== null && (
        <div className="banner warn enter" role="alert" data-testid="mv-error">
          <TriangleAlert />
          <div>{`Pre-market movers could not load: ${error}`}</div>
        </div>
      )}
      {error === null && data === null && <LineCard line={NOT_SET_UP_LINE} testId="mv-not-set-up" />}
      {data !== null && newest === undefined && <LineCard line={EMPTY_LINE} testId="mv-empty" />}
      {data !== null && newest !== undefined && (
        <>
          {/* keyed by its list: a newer list (MoversList re-renders the page when one is stored) starts afresh, and its
              stocks are priced at once */}
          <MoversList key={`${listKey(newest).day} ${listKey(newest).slot}`} morning={newest} now={now} refresh={refreshMoversNow} />
          <MoversRecord mornings={data.mornings} />
          {earlier.length > 0 && (
            <section className="card card-pad enter" aria-labelledby="mv-earlier-h">
              <div className="section-head ch-head">
                <h2 id="mv-earlier-h">Earlier mornings</h2>
              </div>
              {earlier.slice(0, EARLIER).map((morning) => (
                <MoversFold key={morning.day} morning={morning} now={now} />
              ))}
            </section>
          )}
          <Notes />
        </>
      )}
    </main>
  )
}
