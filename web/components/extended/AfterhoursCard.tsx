import { ChevronRight } from 'lucide-react'
import { K, toneOf } from '@/components/ListCells'
import type { RefreshNow } from '@/components/useLiveNow'
import {
  AH_EMPTY_LINE,
  AH_NOTES,
  AH_RECORD_LINE,
  checkLine,
  checkOf,
  countedFromLine,
  fromClose,
  likelyHighTally,
  liveNights,
  recordLabel,
  type AhData,
} from '@/lib/afterhours-forecast'
import { shareOf, tallyOf, type ForecastTally, type RecordGroup } from '@/lib/extended-forecast'
import { fmtPct } from '@/lib/format'
import { AfterhoursFold, AfterhoursNewest } from './AfterhoursList'

/** The earlier nights shown under the record, each folded. */
const EARLIER = 6

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const GROUPS: { group: RecordGroup; label: string; testId: string }[] = [
  { group: 'model', label: 'Model top 10', testId: 'ah-record-model' },
  { group: 'movers', label: 'Biggest movers at 3:30', testId: 'ah-record-movers' },
]

/** The data columns after the group's name. */
const COLS = 6

/** One group's row: its settled nights and names, how many spiked (and the share), the medians at 7:55 and of the
 * high, from P0, and how many of the names with a likely high and a high reached it (`high`). */
function RecordRow({
  label,
  testId,
  t,
  high,
}: {
  label: string
  testId: string
  t: ForecastTally
  high: { reached: number; names: number }
}) {
  const empty = t.nights === 0 ? 'Nothing settled yet' : t.names === 0 ? `No names on ${plural(t.nights, 'night')}` : null
  if (empty !== null) {
    return (
      <tr role="row" data-testid={testId}>
        <td role="rowheader">{label}</td>
        <td role="cell" colSpan={COLS} className="sub">
          {empty}
        </td>
      </tr>
    )
  }
  return (
    <tr role="row" data-testid={testId}>
      <td role="rowheader">{label}</td>
      <td role="cell">
        <K>Nights</K>
        <span className="num">{t.nights}</span>
      </td>
      <td role="cell">
        <K>Names</K>
        <span className="num">{t.names}</span>
      </td>
      <td role="cell">
        <K>Spiked</K>
        <span className="num">{t.spiked}</span> <span className="ch-of">{shareOf(t)}</span>
      </td>
      <td role="cell">
        <K>Median at 7:55</K>
        {t.median === null ? (
          <span className="num sub">—</span>
        ) : (
          <span className={`num ${toneOf(t.median)}`.trimEnd()}>{fmtPct(t.median * 100)}</span>
        )}
      </td>
      <td role="cell">
        <K>Median high</K>
        {t.medianHigh === null ? (
          <span className="num sub">—</span>
        ) : (
          <span className={`num ${toneOf(t.medianHigh)}`.trimEnd()}>{fmtPct(t.medianHigh * 100)}</span>
        )}
      </td>
      <td role="cell">
        <K>Reached likely high</K>
        {high.names === 0 ? (
          <span className="num sub">—</span>
        ) : (
          <>
            <span className="num">{high.reached}</span> <span className="ch-of">{`of ${high.names}`}</span>
          </>
        )}
      </td>
    </tr>
  )
}

/**
 * The record of the live model's nights (lib/afterhours-forecast liveNights: those built by the newest night's model), as
 * the Pre-market forecast's (components/extended/ForecastCard; lib/extended-forecast tallyOf): the model's top 10 against
 * the 10 biggest movers at 3:30 PM of the same nights, over settled nights only (a night once none of its top 10 and
 * movers is open: lib/extended-forecast inRecord): the nights and names, how many spiked and their share, the median
 * 7:55 PM change and median high from the 4:00 PM close (lib/afterhours-forecast fromClose) over the names that traded
 * from 4:10 PM on, and how many reached
 * their likely high (lib/afterhours-forecast likelyHighTally; the line under it says what is counted). Under it, the
 * check on the first 20 of those nights (lib/afterhours-forecast checkOf) and, when earlier nights are left out, from
 * when it counts (countedFromLine). Its label is "since the first forecast" while every night is the live model's.
 */
function Record({ data }: { data: AhData }) {
  const nights = liveNights(data.allNights)
  const days = new Set(nights.map((n) => n.day))
  const history = data.history.filter((r) => days.has(r.day))
  const counted = countedFromLine(data.allNights)
  return (
    <div className="xf-part" data-testid="ah-record">
      <div className="section-head ch-head">
        <h3 id="ah-record-h">Record</h3>
        <span className="label">{recordLabel(data.allNights)}</span>
      </div>
      <table role="table" className="ch-rec xf-rec" aria-labelledby="ah-kicker ah-record-h">
        <colgroup>
          <col className="ch-rec-grp" />
          {Array.from({ length: COLS }, (_, i) => (
            <col key={i} />
          ))}
        </colgroup>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">
              <span className="sr-only">List</span>
            </th>
            <th role="columnheader">Nights</th>
            <th role="columnheader">Names</th>
            <th role="columnheader">Spiked</th>
            <th role="columnheader">Median at 7:55</th>
            <th role="columnheader">Median high</th>
            <th role="columnheader">Reached likely high</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {GROUPS.map(({ group, label, testId }) => (
            <RecordRow
              key={group}
              label={label}
              testId={testId}
              t={tallyOf(history.map(fromClose), nights, group)}
              high={likelyHighTally(history, nights, group)}
            />
          ))}
        </tbody>
      </table>
      <div className="ch-small">
        <p className="sub ch-fine" data-testid="ah-record-line">
          {AH_RECORD_LINE}
        </p>
        <p className="sub ch-fine" data-testid="ah-check">
          {checkLine(checkOf(nights, history))}
        </p>
        {counted !== null && (
          <p className="sub ch-fine" data-testid="ah-counted">
            {counted}
          </p>
        )}
      </div>
    </div>
  )
}

/** The forecast's limits, folded, as the page's notes: the heading is the fold's button. */
function Notes() {
  return (
    <div className="xf-part" data-testid="ah-notes">
      <details className="ch-fold sw-notes">
        <summary>
          <ChevronRight className="chev" aria-hidden />
          <h3 id="ah-notes-h">Notes</h3>
          <span className="ch-fold-top">{`${AH_NOTES.length} notes`}</span>
        </summary>
        <ul className="dt-notes">
          {AH_NOTES.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </details>
    </div>
  )
}

/**
 * The After-hours forecast (owner 2026-12-09), the first card on Pre & after hours: the newest night (its 10 highest
 * chances with a Price now from 4:10 to 8:00 PM while they are open, components/extended/AfterhoursList), the record of
 * the live model's nights against the biggest movers at 3:30 PM with the 20-night check, the 6 nights before it folded,
 * and the notes folded. Before the first night, one line says when it comes. The Pre-market forecast card's markup and
 * styles (components/extended/ForecastCard), its ids and test ids `ah-`. A forecast, not a promise: nothing is ordered.
 */
export function AfterhoursCard({ data, refresh }: { data: AhData; refresh?: RefreshNow }) {
  const [newest, ...earlier] = data.nights
  if (!newest) {
    return (
      <section className="card card-pad enter" aria-labelledby="ah-h" data-testid="ah-card">
        <div className="section-head ch-head">
          <h2 id="ah-h">After-hours forecast</h2>
        </div>
        <p className="sub sw-empty" data-testid="ah-empty">
          {AH_EMPTY_LINE}
        </p>
      </section>
    )
  }
  return (
    <section className="card card-pad enter" aria-labelledby="ah-kicker ah-h" data-testid="ah-card">
      <AfterhoursNewest key={newest.night.day} night={newest.night} rows={newest.rows} refresh={refresh} />
      <Record data={data} />
      {earlier.length > 0 && (
        <div className="xf-part">
          <div className="section-head ch-head">
            <h3 id="ah-earlier-h">Earlier forecasts</h3>
            <span className="label">top 10 · from the 4 PM close</span>
          </div>
          {earlier.slice(0, EARLIER).map(({ night, rows }) => (
            <AfterhoursFold key={night.day} night={night} rows={rows} />
          ))}
        </div>
      )}
      <Notes />
    </section>
  )
}
