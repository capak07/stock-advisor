# Spike watch: evening float readings (design)

Date: 2026-12-07. The owner asked for this on 2026-12-07 ("yes do both": log why Yahoo refused, and design an evening
GitHub job that saves fresh floats) and chose approach B below ("go with B").

## Why

- **The first live morning had no List F.** On Mon 2026-12-07 the 8:15 AM run's float pass got "Yahoo refused 10
  stocks in a row; stopped after 10 of 132" in seven seconds. No float was known, so List F was empty and the page
  missed POAS (+77% before the open), JEM, UZX, OMH, MSS and CHSN.
- **The cause is unknown.** Two probe runs on GitHub (branch `float-probe`) read 20 of 20 floats every time: cold,
  after 2,000 and after 7,000 stocks' daily bars, and after a split-check-sized download. The first 15 stocks of that
  morning's hot list all answer from the owner's PC. So it is not a block on GitHub and not a throttle after heavy
  use; it may have been a passing Yahoo fault at 8:24 AM. A separate change logs why each refusal happened.
- **The fallback is thin.** The stage already falls back to a saved reading (`spike_floats`) up to 30 days old.
  3,400 readings from the PC, read 2026-12-04, were loaded on 2026-12-07. They expire around 2027-01-03, and a stock
  new to the hot list has none.

The owner wants List F not to depend on one Yahoo answer at 8:24 AM, and the saved readings to stay fresh.

## Goals

- **An evening job.** After each US session, a GitHub Actions job reads Yahoo's float for every stock that will be
  checked for List F the next morning and saves it in `spike_floats`.
- **The morning stays as it is.** It still asks Yahoo first and falls back to the saved reading, which is now from
  the evening before.

## Non-goals

- No change to the morning stage, the lists' rules, the schema, the web or the record.
- No new data source and no job on the owner's PC.
- No `runs` row and nothing on a page: the job's log and `spike_floats.read_on` show whether it worked.

## Anti-goals

- The job never writes `spike_watch` or `spike_days`.
- It never replaces a saved float with a reading that has no float (the stage's own rule).
- It never touches the morning run's Actions cache.

## Approaches

- **A. Every stock in the $0.20 to $20 band each evening (about 3,200).** Simple and covers anything, but about
  3,200 Yahoo lookups a night, far past the 20 the probe proved; a throttle would save only part of it.
- **B. Only the next morning's hot stocks (80 to 150 a night; chosen).** The job runs the morning's own first pass
  (in the universe on J, heat on J) on the day's final bars and reads just those floats. It keeps Yahoo's float
  traffic at the scale the probe proved and cannot drift from the morning's rules, at the cost of the same daily-bar
  download the morning does (about 8 minutes; Actions minutes are free for this public repository).
- **C. A rolling refresh (a fifth of the band a night, plus the day's hot stocks).** More moving parts for little
  over B.

## Design

1. **Schedule.** A new workflow, `.github/workflows/spike-floats.yml`, on a weekday cron at 22:30 UTC (5:30 PM EST,
   6:30 PM EDT) and by hand. GitHub often starts scheduled runs hours late; that is fine here, because a reading
   saved any time before the 8:15 AM run helps. Its own concurrency group; the only secret is `DATABASE_URL`.
2. **Which session.** J is the latest US session whose close (4:00 PM ET, or 1:00 PM on an early close) was at least
   30 minutes before the job started, so J's daily bar is final. A late start after midnight still reads J, the
   previous evening's session; a start on a day with no session reads the last one again, which is harmless.
3. **Which stocks.** The US universe is the active US stocks in the `symbols` table, which each morning run writes.
   Their daily bars come from the run's own price fetch, over the same history window the morning uses. The
   listing's first pass (`_hot` in `spikes/live.py`: last bar on J, in the universe on J, heat on J) picks the stocks
   to read. There is no split check: it only removes stocks, and reading a few extra is harmless. With fewer than
   80% of the universe priced for J (the stage's MIN_PRICED), nothing is read and the job fails. The fetch goes to
   the bars collector without the run's source tracker, so it writes no source-health rows (there is no `runs` row
   for it to belong to), and bars dated after J are cut, as the morning does.
4. **Reading.** The stage's lookup, `yahoo_floats`, with a 600-second time budget in place of the morning's 120
   (the evening has time) and the same 0.15-second pause. When it stops early (10 refusals in a row, or the budget),
   the job waits 5 minutes and asks once more for the stocks with no answer. The lookup tells the job whether it
   stopped early; what the morning stage gets back from it does not change.
5. **Saving.** The stage's rule (`_to_save`) through `repo.save_floats`, in one transaction, after all reading:
   a fresh reading replaces the saved one unless it has no float and the saved one has. `read_on` is the job's New
   York date. The morning's rules for a saved reading are unchanged: at most 30 days old, and taken after the stock's
   latest split. A stock that split on J itself is therefore not helped by that evening's reading (it is dated J,
   not after J); that is kept, because Yahoo's float often lags a split, and the morning voids such rows anyway.
6. **Log and exit.** One summary line: J, the universe size and how many were priced for J, the stocks with heat,
   how many were asked, answered with a float, answered without one and refused, and how many were saved. The
   refusal reasons come from the separate logging change. The job exits non-zero, so GitHub marks it failed, when
   fewer than 80% of the universe was priced or fewer than half of the stocks with heat got an answer after the
   retry. It saves what it got before it exits, so a failed evening still keeps every answer.

## Constraints

- Python in `pipeline/`, the existing code and dependencies; public Yahoo data only.
- Tests run on the local test database; no test touches production or the network.
- Nothing places an order or sends an alert.

## Left to the builder

- The module and entry point (for example `advisor/spikes/evening.py`, run as `python -m advisor.spikes.evening`).
- How `_hot`, `_to_save` and the run's price fetch and history window are shared (made public, or moved to a shared
  place) without changing the morning's behaviour.
- How the 600-second budget reaches `yahoo_floats` (for example a `budget` parameter defaulting to FLOAT_BUDGET).
- The test layout, with fakes for the bars, the clock and the Yahoo lookup.

## Calls made (for the owner to check)

1. The job reads the first pass's hot stocks (no split check), a few more than the morning keeps.
2. A GitHub cron with no Supabase dispatch, because a late start still helps.
3. A 600-second budget and one retry after 5 minutes.
4. The universe comes from the `symbols` table the morning run writes, not a fresh universe download.
5. The job fails visibly when fewer than half of the hot stocks get an answer.
6. No `runs` row and no page change.
7. A stock that split on J keeps the morning's strict rule: the evening's reading, dated J, does not count for it.
8. The evening's price fetch writes no source-health rows.
