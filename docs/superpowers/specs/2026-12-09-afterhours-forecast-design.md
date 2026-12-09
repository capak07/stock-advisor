# After-hours forecast (design, 2026-12-09)

## Why

The owner (2026-12-09): The broker's after-hours session runs 4:00 to 8:00 PM ET, and they want a list of the stocks
likely to spike in it before it happens, as the Pre-market forecast does for the morning: "build the post market hour
list during market hours so we have the list before 4pm". The 3:30 PM version had failed (2026-12-08). After a news
study, the owner: "So build it at 4:10 if the study comes good", so the list can see the 4:00-4:05 PM press releases.
Then "yes write the design" once the 4:10 model passed its confirmation test.

## The research (pre-registered, local only in `pipeline/.cache/diag/`)

- `extended_predict_study`: L1, a 3:30 PM model for that evening's after-hours counted from the close, FAILED (one fold
  33 vs the plain movers list's 36).
- `extended_news_study` (Yahoo per-stock headlines, 3,292 stocks, 49,727 headlines): about 80% of spikes had no
  company headline before the move; headline features did not help the 3:30 or the 8 PM model; a live "fresh
  headline" trigger passed its test but is noisy (about 230 triggers a day, about 3 spike). Its part D, a list built at
  4:10 PM with spikes counted from the 4:10 price, passed, but the same model WITHOUT headlines did better.
- `extended_410_confirm`: that headline-free model (M410) on all 112,515 stock-days of 58 days (2026-09-15 to 12-07,
  the early close 11-27 left out), each half trained on the other. Top-10 spikes a fold: M410 64 and 40; the plain
  biggest movers at 3:30 54 and 32; the plain biggest movers at 4:10 16 and 19; Brier skill +0.078 and +0.053; above
  random's 95th percentile in both. Out of fold its top 10 spiked 104 of 580 (17.9%), the 3:30 movers 86 (14.8%), an
  average stock 0.43%; ranks 1-3 31.0%, 4-10 12.3%, 11-30 6.7%. On a spike the median highest close after 4:10 was
  +20.0% above the 4:10 price; over all top-10 names +4.8% (a best seen, not a price anyone could be sure to get).
- Caveats carried onto the page: the confirmation re-used the same 58 days (not a new sample); the lead over the plain
  3:30 list is modest (10 and 8 spikes in 290 names a half); the 4:10 move itself adds little (L1's inputs do most of
  the work); 60 days of Yahoo data and today's stock list (no delisted stocks), which flatters it.

## Approaches

1. **A model at 4:10 PM (chosen by the owner).** M410: the only version that passed, judged against both plain lists.
2. A plain list of the day's biggest movers at 3:30 PM with its record (no model). Simpler and available before 4 PM,
   but it caught fewer spikes (14.8% vs 17.9% of the top 10); it is kept as the comparison list and the 20-day check.
3. A live "fresh headline" watch. Passed its own test but about 1.4 in 100 triggered stocks spike, 230 a day; not
   built.

## Goals, non-goals, anti-goals

- Goal: by about 4:15 PM on each US session day, the 10 stocks with the highest chance of a spike between 4:10 and
  8:00 PM, with the chance, why, the price now, and the result once after hours is over; a running record against the
  plain 3:30 list.
- Goal: a pre-set check on new days. After the first 20 complete nights, the model's top 10 must have caught MORE
  spikes than the plain 3:30 movers' top 10 over those nights (a tie fails). The card shows the check's state; on a
  fail Claude tells the owner, and the card comes off the page on the owner's word.
- Non-goals: no headlines in the model (they did not help); no alerts, orders or sizing; the existing lists and the
  Pre-market forecast stay as they are; no list on early-close days (after hours starts at 1 PM; none tested).
- Anti-goals: wording that reads as advice or a promise; test numbers on the page that differ from the shipped model;
  a list built late passing as a 4:10 forecast.

## What gets built

### The forecast (pipeline, `advisor.extended`, a new module beside `forecast.py`)

- **Due:** on a full US session day T (a 4:00 PM close), from 4:10 PM New York time, once per T. Built from T's
  5-minute bars through the 4:05 PM bar (a bar starting at or after 4:10 is never read) and daily bars through T-1.
  The scan starts no earlier than 4:11 PM, so Yahoo has closed the 4:05 bar. A build that would end at or after
  4:45 PM writes nothing (the list would arrive too far into the session it forecasts); the card shows the time each
  forecast was built. [My call, after the builder check.]
- **Exit codes** [my call]: past 4:45 PM the night is simply missed: later runs find nothing due, exit 0, and their
  summary names the missed night once. A build that started inside the window and failed (too few answers, no daily
  bars, ran past 4:45) writes nothing and exits 1, as the Pre-market forecast does.
- **Universe** (the study's part D rules, live): the active US stocks of the extended scan answered on T (Yahoo's
  `regularMarketTime` on T); a regular-session trade by the 3:25 bar; T-1 daily dollar volume >= $250K; the price by
  4:10 = the last traded close of T's 4:00 and 4:05 PM bars, else T's close, in $0.20-$20; no split event from T-5
  through T; T-1's daily close and T-1's last regular 5-minute close within 15%, and T's close (the scan's
  `regularMarketPrice`) and T's last regular 5-minute close within 15%.
- **Features and model:** the study's L1 features as computed for 3:30 PM (the docstring of
  `extended_predict_study.py`, "L1 and L3") plus ah_move_410 = log(price by 4:10 / T's close), 0 with no after-hours
  trade by 4:10, WITHOUT `earn` (it needs an outside calendar each day and its weight was near 0). The L1 features
  read T's bars through the 3:25 PM bar only, exactly as the study; only P0, ah_move_410 and the 15% check on T's
  close read later. Same transforms,
  missing values filled with the training medians, standardized, logistic regression C=1. Trained on all 58 days.
  Before shipping, the out-of-fold check is re-run without `earn` and must still pass the confirmation bar (beats both
  plain lists in both folds, Brier skill > 0, above random's 95th percentile), else stop and report. The chance shown
  is calibrated by isotonic regression on the pooled out-of-fold predictions (as the Pre-market forecast). The
  calibration's top steps are merged until the top step holds at least 20 out-of-fold stock-days, so no shown chance
  rests on one sample; here the top step is 55.0% on 20 stock-days with 11 spikes (controller ruling, 2026-12-09).
  Constants (feature order, medians, means, s.d.s, weights, intercept, calibration, training window, version) live
  in the repo as one small module; the training script stays local in `.cache/diag`. Parity checks before shipping:
  the module reproduces the training script's chances, and the live feature code reproduces the study's features for
  cached days.
- **Training data** (cannot be fetched again: Yahoo keeps about 60 days of 5-minute bars and the 58 days start
  2026-09-15): the study's cache was copied on 2026-12-09 to a folder outside the repo (the plan's `DATA`; the
  dispatch prompt gives it; 450 MB, outside any synced folder and the temporary folders; the canonical copy), with
  the daily pickle `pipeline/.cache/diag/spikes_recount_frames_2026-12-08.pkl`. The training and parity scripts read
  from there.
- **Stored:** the top 30 by chance (`chance_rank` 1-30) and the plain 3:30 movers' top 10 (`move_rank` 1-10: the
  biggest change from T-1's close to the last close by 3:30, ties by symbol), one row per stock in either, each with
  the price by 4:10 (P0) and its time; and one row for the night (counts, model version, built time).
- **Result, settled once T's after hours is over** (any job run from 8:30 PM on T; in practice the forecast's 9:10 PM
  dispatch, else the next runs): spiked = some 3 consecutive traded bars from the 4:10
  bar through the 7:55 bar include at least 2 closes >= 1.10 x P0; end = the last after-hours close through 7:55 and its
  change from P0; the highest after-hours close's change from P0. No trade from 4:10 on: `no_trade` (a non-spike). A
  split event dated after T, known by the settle: `void`. No readable answer: the row waits; no answer for 5 sessions:
  `no_price`. A failed settle never stops a build; it is named in the run's summary and fails the run after the build.
- **Schedule:** `supabase/manual/extended_dispatch_cron.sql` gains dispatches at `'10 20,21 * * 1-5'` and
  `'25 20,21 * * 1-5'` UTC (4:10 and a 4:25 retry in both DST offsets; the off-offset runs at 3:10/3:25 or 5:10/5:25 PM
  find nothing due); the extended workflow gains the same backstop crons and a step that runs the new job. The job
  works out what is due; a stored night is never rebuilt.
- **The 20-night check in the pipeline too** [my call]: when the 20th night completes, the run's summary states the
  check's result (model N vs movers M spikes, passed or failed) once; the card shows it from then on.
- **Migration 0028:** a night table and a row table shaped like 0027's, under their own names (not 0027's), RLS
  owner_read and pipeline_write as in 0026/0027. Until it is applied the job skips this forecast and says so.

### The card (web, `/extended`)

- Placed first on the page, above the Pre-market forecast card (in a trading day it is built first: 4:10 PM, then
  8 PM).
- Title: the day and session ("Wednesday, Dec 9 · after hours, 4:10 to 8 PM"); label "10 of N scored · as of
  4:10 PM".
- Line: "Cheap US stocks most likely to spike in after hours, by a model of the day's trading and the first ten minutes
  after the close: the 10 highest chances. A spike: 2 of 3 traded five-minute bars 10% or more above the 4:10 PM price,
  by 8 PM. A forecast, not a promise; nothing is ordered."
- Columns: #, Stock, Why (day change at 3:30, after-hours move by 4:10, price at 4:10, yesterday's dollar volume and
  its multiple of the usual), Chance (calibrated, one decimal), Price now (from 4:10 to 8 PM on T, refreshed like the
  lists: the latest trade, its change from the 4:10 price, and the existing change-from-close line; after 8 PM "After
  hours over"), Result ("Spiked" with "7:55 +x%"; "No spike" with "7:55 x%"; "No after-hours trade"; "Void: split";
  "Not settled yet").
- Record: "Model top 10" and "Biggest movers at 3:30" (move_rank 1-10): nights, names, spiked (count and %), median
  at 7:55 PM from the 4:10 price, since the first forecast; a night counts once none of its chance ranks 1-10 and move
  ranks 1-10 is open. Under it the 20-day check: "Check after 20 nights: x of 20 so far" until complete, then "Passed:
  model N vs movers M spikes" or "Failed: model N vs movers M spikes".
- Earlier forecasts: the 6 before, folded ("3 of 10 spiked · movers 2 of 10").
- Notes, folded: the research numbers and caveats above, in plain words.

## Left to the builder

Module, table and column names; the store functions; the exact copy beyond the lines above; how the card shares code
with the Pre-market forecast card; test layout. Everything else above is decided.
