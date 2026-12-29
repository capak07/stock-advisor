import { ChevronRight, TriangleAlert } from 'lucide-react'
import type { Metadata } from 'next'
import { BreakoutsRecord } from '@/components/breakouts/BreakoutsRecord'
import { BreakoutsToday } from '@/components/breakouts/BreakoutsToday'
import { AutoRefresh } from '@/components/daytrade/AutoRefresh'
import { ownerClient } from '@/lib/auth'
import {
  EMPTY_LINE,
  HEAD_LABEL,
  NOTES,
  NOT_SET_UP_LINE,
  PAGE_LINE,
  TITLE,
  alertsOf,
  isLiveNow,
  recordRows,
  type BreakoutsData,
} from '@/lib/breakout-alerts'
import { serverNow } from '@/lib/data/clock'
import { loadBreakouts } from '@/lib/data/breakout-alerts'
import { nyTime } from '@/lib/daytrade'

export const metadata: Metadata = { title: TITLE }

function Notes() {
  return (
    <section className="card card-pad enter" aria-labelledby="bo-notes-h" data-testid="bo-notes">
      <details className="ch-fold sw-notes">
        <summary>
          <ChevronRight className="chev" aria-hidden />
          <h2 id="bo-notes-h">Notes</h2>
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

function LineCard({ line, testId }: { line: string; testId: string }) {
  return (
    <section className="card card-pad enter" data-testid={testId}>
      <p className="sub">{line}</p>
    </section>
  )
}

/**
 * Breakouts (owner 2026-12-22, lib/breakout-alerts.ts): the newest checked day with its first alert large and every
 * alert (in the order it came with its price now while the day's checks go on; by its high since the alert once the
 * day is over), then the record of every alert of each earlier day by its high. While the day's checks go on the page
 * re-reads itself every minute (AutoRefresh). Before migration 0040 is applied it says Breakouts are not set up yet;
 * with nothing stored, when the first check comes; if the alerts cannot be read, it says so instead of failing.
 * Display only: rule matches, not picks; nothing is ordered.
 */
export default async function BreakoutsPage() {
  const supabase = await ownerClient()
  if (!supabase) return null // the layout is showing the not-the-owner notice
  let data: BreakoutsData | null = null
  let error: string | null = null
  try {
    data = await loadBreakouts(supabase)
  } catch (e) {
    error = (e instanceof Error ? e.message : String(e)).slice(0, 200)
  }
  const now = await serverNow()
  const today = nyTime(now).day
  const newest = data?.days[0]
  const live = isLiveNow(now) && (newest === undefined || newest.day === today)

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
        <div className="banner warn enter" role="alert" data-testid="bo-error">
          <TriangleAlert />
          <div>{`Breakouts could not load: ${error}`}</div>
        </div>
      )}
      {error === null && data === null && <LineCard line={NOT_SET_UP_LINE} testId="bo-not-set-up" />}
      {data !== null && newest === undefined && <LineCard line={EMPTY_LINE} testId="bo-empty" />}
      {data !== null && newest !== undefined && (
        <>
          <BreakoutsToday day={newest} alerts={alertsOf(data, newest.day)} live={live && newest.day === today} />
          <BreakoutsRecord rows={recordRows(data, newest.day === today ? today : newest.day)} />
          <Notes />
        </>
      )}
      {live && <AutoRefresh />}
    </main>
  )
}
