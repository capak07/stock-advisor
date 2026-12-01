import Link from 'next/link'
import type { Weekly5Data } from '@/lib/data/weekly5'
import { fmtPct } from '@/lib/format'
import { tickerHref } from '@/lib/ticker'
import {
  TOP5_EMPTY,
  TOP5_LINE,
  TOP5_TITLE,
  TOP5_UNAVAILABLE,
  modelLine,
  noListLine,
  planOf,
  recordOf,
  statusLine,
  testLine,
  weekDay,
  weekView,
  type Weekly5Check,
  type Weekly5Model,
  type Weekly5Pick,
} from '@/lib/weekly5'

const toneOf = (value: number) => (value > 0 ? 'gain' : value < 0 ? 'loss' : '')
/** A fraction as a whole percent: 0.31 is "31%". */
const pct = (fraction: number) => `${Math.round(fraction * 100)}%`
const usd = (value: number) => `$${value.toFixed(2)}`

/** The stored plan once bought; before E's open, the indicative one from the last close. */
function planText(p: Weekly5Pick): string {
  const plan = planOf(p)
  return plan.exact
    ? `Target ${usd(plan.target)} · Stop ${usd(plan.stop)}`
    : `Target about ${usd(plan.target)} · stop about ${usd(plan.stop)}, from the last close`
}

/** A settled pick's result on the entry, before costs; null while it is open or had no price. */
const resultOf = (p: Weekly5Pick): number | null =>
  p.status === 'target' || p.status === 'stop' || p.status === 'closed' ? p.resultPct : null

function Row({ p }: { p: Weekly5Pick }) {
  const result = resultOf(p)
  return (
    <tr data-testid="weekly5-pick">
      <td className="num">{p.rank}</td>
      <td>
        <Link className="sym" href={tickerHref(p.symbol, 'stock')}>
          {p.symbol}
        </Link>
        {p.name && <div className="sub">{p.name}</div>}
      </td>
      <td>
        <span className="num">{`Chance of +10%: ${pct(p.pUp)}`}</span>
        <div className="sub num">{`Drop risk: ${pct(p.pDrop)}`}</div>
      </td>
      <td className="dt-wrap">
        <span className="num">{planText(p)}</span>
      </td>
      <td className="dt-wrap">
        <span>{statusLine(p)}</span>
        {result !== null && <div className={`sub num ${toneOf(result)}`}>{`${fmtPct(result)} before costs`}</div>}
      </td>
    </tr>
  )
}

/** This week's list as a table, by rank. */
function CurrentList({ picks }: { picks: Weekly5Pick[] }) {
  return (
    <div className="dt-scroll">
      <table className="data-table dt-table" aria-labelledby="weekly5-h">
        <thead>
          <tr>
            <th>#</th>
            <th>Stock</th>
            <th>Chance</th>
            <th>Plan</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {picks.map((p) => (
            <Row key={p.id} p={p} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Why there is no list this week (the check failed, or was skipped, or no run stored one), or that it is still to come. */
function NoList({ check, today }: { check: Weekly5Check; today: string }) {
  const dot = check?.error ? 'failed' : check?.skipped ? 'skipped' : null
  return (
    <p className="dt-status" style={{ margin: 0 }} data-testid="weekly5-no-list">
      {dot && <span className={`dot ${dot}`} />}
      <span>{noListLine(check, today)}</span>
    </p>
  )
}

/** The settled picks' record (lib/weekly5 recordOf), then the newest walk-forward test's line and its training date. */
function Record({ settled, model }: { settled: Weekly5Pick[]; model: Weekly5Model | null }) {
  const r = recordOf(settled)
  const line = model ? testLine(model) : ''
  return (
    <div className="dt-note-block" style={{ marginTop: 12 }} data-testid="weekly5-record">
      <div className="section-head" style={{ marginBottom: 6 }}>
        <h3>Record</h3>
        <span className="label">finished picks</span>
      </div>
      {r.picks === 0 ? (
        <p className="sub" style={{ margin: 0 }}>
          No finished picks yet.
        </p>
      ) : (
        <ul className="dt-lines">
          <li>
            <span className="dt-outcome">{`${r.picks} finished pick${r.picks === 1 ? '' : 's'}: ${r.reached} reached +10%`}</span>
            {` · ${r.stopped} stopped · ${r.closed} closed at the end`}
          </li>
          {r.avgGrossPct !== null && r.avgNetPct !== null && (
            <li>{`Average ${fmtPct(r.avgGrossPct)} a pick before costs, ${fmtPct(r.avgNetPct)} after costs`}</li>
          )}
          {r.missNetPct !== null && <li>{`Misses averaged ${fmtPct(r.missNetPct)} after costs`}</li>}
        </ul>
      )}
      {line && (
        <p className="sub" style={{ margin: '10px 0 0' }} data-testid="weekly5-test-line">
          {line}
        </p>
      )}
      {model && (
        <p className="sub" style={{ margin: '6px 0 0' }} data-testid="weekly5-model-line">
          {modelLine(model)}
        </p>
      )}
    </div>
  )
}

/** The week before this one, each pick in one line. */
function EarlierWeek({ weekOf, picks }: { weekOf: string; picks: Weekly5Pick[] }) {
  return (
    <div className="dt-note-block" data-testid="weekly5-earlier">
      <div className="section-head" style={{ marginBottom: 6 }}>
        <h3>{`Week of ${weekDay(weekOf)}`}</h3>
      </div>
      <ul className="dt-lines">
        {picks.map((p) => {
          const result = resultOf(p)
          return (
            <li key={p.id}>
              <span className="dt-outcome">{p.symbol}</span>
              {` · ${statusLine(p)}`}
              {result !== null && ` · ${fmtPct(result)} before costs`}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/**
 * This week's top 5, at the top of the Picks page: the five established US stocks the model ranks highest for
 * rising 10% within the week less its risk of a 7% drop, each with its chance, drop risk, plan (from the last
 * close until Monday's open is read) and where it stands; or why there is no list this week. Then the record of
 * the finished picks with the newest test's line, and the week before. Before the first training run (no model,
 * no list) it says when the first list comes; when its data could not be loaded (`data` null), the title and
 * one line. `today` is the New York day. Display only: nothing is ordered.
 */
export function WeeklyTop5({ data, today }: { data: Weekly5Data | null; today: string }) {
  if (data === null) {
    return (
      <section className="card card-pad enter" aria-labelledby="weekly5-h" data-testid="weekly5">
        <div className="section-head" style={{ marginBottom: 4 }}>
          <h2 id="weekly5-h">{TOP5_TITLE}</h2>
        </div>
        <p className="sub" style={{ margin: 0 }} data-testid="weekly5-unavailable">
          {TOP5_UNAVAILABLE}
        </p>
      </section>
    )
  }
  const empty = data.model === null && data.lists.length === 0
  const { current, earlier } = weekView(data.lists, today)
  return (
    <section className="card card-pad enter" aria-labelledby="weekly5-h" data-testid="weekly5">
      <div className="section-head" style={{ marginBottom: 4 }}>
        <h2 id="weekly5-h">{TOP5_TITLE}</h2>
        {current && <span className="label">{`Week of ${weekDay(current.weekOf)}`}</span>}
      </div>
      <p className="sub" style={{ margin: empty ? 0 : '0 0 10px' }}>
        {empty ? TOP5_EMPTY : TOP5_LINE}
      </p>
      {!empty && (
        <>
          {current ? <CurrentList picks={current.picks} /> : <NoList check={data.check} today={today} />}
          <Record settled={data.settled} model={data.model} />
          {earlier && <EarlierWeek weekOf={earlier.weekOf} picks={earlier.picks} />}
        </>
      )}
    </section>
  )
}
