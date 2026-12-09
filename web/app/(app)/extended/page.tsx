import { ChevronRight, TriangleAlert } from 'lucide-react'
import type { Metadata } from 'next'
import { AfterhoursCard } from '@/components/extended/AfterhoursCard'
import { ExtendedFold, ExtendedList } from '@/components/extended/ExtendedList'
import { ExtendedRecord } from '@/components/extended/ExtendedRecord'
import { ForecastCard } from '@/components/extended/ForecastCard'
import { AH_PAGE_LINE } from '@/lib/afterhours-forecast'
import { ownerClient } from '@/lib/auth'
import { loadAfterhours } from '@/lib/data/afterhours-forecast'
import { loadExtended } from '@/lib/data/extended'
import { loadForecast } from '@/lib/data/extended-forecast'
import { EMPTY_LINE, EXTENDED_LINE, NOTES } from '@/lib/extended'
import { PAGE_LINE } from '@/lib/extended-forecast'
import { refreshAfterhoursNow, refreshExtendedNow, refreshForecastNow } from './actions'

export const metadata: Metadata = { title: 'Pre & after hours' }

/** The earlier lists shown under the record, each folded. */
const EARLIER = 6

/** The page's limits, folded, as on Spike watch: the heading is the fold's button, so it is reached and read as one. */
function Notes() {
  return (
    <section className="card card-pad enter" aria-labelledby="ext-notes-h" data-testid="ext-notes">
      <details className="ch-fold sw-notes">
        <summary>
          <ChevronRight className="chev" aria-hidden />
          <h2 id="ext-notes-h">Notes</h2>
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

/** A load's value, or its error's message (cut to 200 characters) to show instead of failing. */
const settle = <T,>(load: Promise<T>): Promise<{ value: T; error: null } | { value: null; error: string }> =>
  load.then(
    (value) => ({ value, error: null }),
    (e: unknown) => ({ value: null, error: (e instanceof Error ? e.message : String(e)).slice(0, 200) }),
  )

/**
 * Pre & after hours (owner 2026-12-07: "the same list as the spike page but for pre/post market hours ... it should
 * follow the same layout"): twice a trading day the pipeline (advisor/extended) lists the cheap US stocks trading at
 * least 10% above the last regular close, after hours as of 7:30 PM New York time and pre-market as of the morning
 * job, and settles each list on its next regular session from the listing price. Laid out as Spike watch: the newest
 * list with a Price now (the server action `refreshExtendedNow`), the record since the first list, the 6 earlier lists
 * folded, and the notes folded. If the tables cannot be read (migration 0026 not applied yet), it says so instead of
 * failing. Moves already happening, not a forecast: nothing is ordered.
 *
 * Above the lists, the Pre-market forecast (owner 2026-12-08; components/extended/ForecastCard): after 8 PM on a
 * trading day, the cheap US stocks a model gives the highest chance to spike in the next pre-market, with its own
 * Price now (`refreshForecastNow`), record, earlier nights and notes. Until migration 0027 is applied (its tables are
 * missing) the page is as it was without it; any other error is said in its own banner, and the lists still show.
 *
 * Above it, first on the page, the After-hours forecast (owner 2026-12-09; components/extended/AfterhoursCard): from
 * 4:10 PM on a trading day, the cheap US stocks a model gives the highest chance to spike in that evening's after
 * hours, with its own Price now to 8:00 PM (`refreshAfterhoursNow`), record against the movers at 3:30 PM, 20-night
 * check, earlier nights and notes. Until migration 0028 is applied (its tables are missing) the page is as it was
 * without it; any other error is said in its own banner where the card would be, and the rest still shows.
 */
export default async function ExtendedPage() {
  const supabase = await ownerClient()
  if (!supabase) return null // the layout is showing the not-the-owner notice
  const [extended, forecastLoad, afterhoursLoad] = await Promise.all([
    settle(loadExtended(supabase)),
    settle(loadForecast(supabase)),
    settle(loadAfterhours(supabase)),
  ])
  const { value: data, error } = extended
  // null with no error: the forecast's tables are missing (migration 0027 not applied yet)
  const { value: forecast, error: forecastError } = forecastLoad
  // null with no error: the after-hours forecast's tables are missing (migration 0028 not applied yet)
  const { value: afterhours, error: afterhoursError } = afterhoursLoad
  const lists = data?.lists ?? []
  const [newest, ...earlier] = lists
  // the forecasts first, the lists below them moves already happening; without a forecast's tables, the line without it
  const line = data && lists.length === 0 ? EMPTY_LINE : afterhours ? AH_PAGE_LINE : forecast ? PAGE_LINE : EXTENDED_LINE

  return (
    <main className="page ch-page">
      <div className="page-head enter">
        <div style={{ minWidth: 0 }}>
          <div className="label">Under $20 · moving before the open and after the close</div>
          <h1 style={{ marginTop: 6 }}>Pre &amp; after hours</h1>
          <p className="sub">{line}</p>
        </div>
      </div>
      {afterhoursError !== null && (
        <div className="banner warn enter" role="alert" data-testid="ah-error">
          <TriangleAlert />
          <div>{`The after-hours forecast could not load: ${afterhoursError}`}</div>
        </div>
      )}
      {afterhours && <AfterhoursCard data={afterhours} refresh={refreshAfterhoursNow} />}
      {forecastError !== null && (
        <div className="banner warn enter" role="alert" data-testid="xf-error">
          <TriangleAlert />
          <div>{`The pre-market forecast could not load: ${forecastError}`}</div>
        </div>
      )}
      {forecast && <ForecastCard data={forecast} refresh={refreshForecastNow} />}
      {error !== null && (
        <div className="banner warn enter" role="alert" data-testid="ext-error">
          <TriangleAlert />
          <div>{`Pre & after hours could not load: ${error}`}</div>
        </div>
      )}
      {data && newest && (
        <>
          <ExtendedList
            key={`${newest.day.sessionDay}-${newest.day.session}`}
            day={newest.day}
            rows={newest.rows}
            refresh={refreshExtendedNow}
          />
          <ExtendedRecord rows={data.history} days={data.days} />
          {earlier.length > 0 && (
            <section className="card card-pad enter" aria-labelledby="ext-earlier-h">
              <div className="section-head ch-head">
                <h2 id="ext-earlier-h">Earlier lists</h2>
                <span className="label">top 10 · next session against the listing price</span>
              </div>
              {earlier.slice(0, EARLIER).map((list) => (
                <ExtendedFold key={`${list.day.sessionDay}-${list.day.session}`} day={list.day} rows={list.rows} />
              ))}
            </section>
          )}
        </>
      )}
      <Notes />
    </main>
  )
}
