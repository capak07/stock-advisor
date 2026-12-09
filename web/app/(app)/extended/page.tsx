import { TriangleAlert } from 'lucide-react'
import type { Metadata } from 'next'
import { AfterhoursCard } from '@/components/extended/AfterhoursCard'
import { ForecastCard } from '@/components/extended/ForecastCard'
import { AH_PAGE_LINE } from '@/lib/afterhours-forecast'
import { ownerClient } from '@/lib/auth'
import { loadAfterhours } from '@/lib/data/afterhours-forecast'
import { loadForecast } from '@/lib/data/extended-forecast'
import { refreshAfterhoursNow, refreshForecastNow } from './actions'

export const metadata: Metadata = { title: 'Pre & after hours' }

/** A load's value, or its error's message (cut to 200 characters) to show instead of failing. */
const settle = <T,>(load: Promise<T>): Promise<{ value: T; error: null } | { value: null; error: string }> =>
  load.then(
    (value) => ({ value, error: null }),
    (e: unknown) => ({ value: null, error: (e instanceof Error ? e.message : String(e)).slice(0, 200) }),
  )

/**
 * Pre & after hours (owner 2026-12-07): two forecasts of the cheap US stocks most likely to spike outside the regular
 * session, and nothing else. Nothing is ordered.
 *
 * First, the After-hours forecast (owner 2026-12-09; components/extended/AfterhoursCard): from 4:10 PM on a trading
 * day, the cheap US stocks a model gives the highest chance to spike in that evening's after hours, with its own Price
 * now to 8:00 PM (`refreshAfterhoursNow`), record against the movers at 3:30 PM, 20-night check, earlier nights and
 * notes. Under it, the Pre-market forecast (owner 2026-12-08; components/extended/ForecastCard): after 8 PM on a
 * trading day, the cheap US stocks a model gives the highest chance to spike in the next pre-market, with its own Price
 * now (`refreshForecastNow`), record, earlier nights and notes.
 *
 * Each card is left out while its tables are missing (its migration, 0028 or 0027, not applied yet); any other error
 * is said in its own banner where the card would be, and the other card still shows. The page's line is the same
 * whatever is stored.
 *
 * The lists of stocks already trading 10% or more above the last close, pre-market and after hours, with their record
 * and earlier lists (owner 2026-12-07), were removed by the owner on 2026-12-09: moves already happening, untested,
 * and partly repeating the forecasts. Their past rows stay in the database.
 */
export default async function ExtendedPage() {
  const supabase = await ownerClient()
  if (!supabase) return null // the layout is showing the not-the-owner notice
  const [forecastLoad, afterhoursLoad] = await Promise.all([
    settle(loadForecast(supabase)),
    settle(loadAfterhours(supabase)),
  ])
  // null with no error: the forecast's tables are missing (migration 0027 not applied yet)
  const { value: forecast, error: forecastError } = forecastLoad
  // null with no error: the after-hours forecast's tables are missing (migration 0028 not applied yet)
  const { value: afterhours, error: afterhoursError } = afterhoursLoad

  return (
    <main className="page ch-page">
      <div className="page-head enter">
        <div style={{ minWidth: 0 }}>
          <div className="label">Under $20 · moving before the open and after the close</div>
          <h1 style={{ marginTop: 6 }}>Pre &amp; after hours</h1>
          <p className="sub">{AH_PAGE_LINE}</p>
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
    </main>
  )
}
