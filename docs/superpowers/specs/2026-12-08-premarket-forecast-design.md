# Pre-market forecast (design, 2026-12-08)

## Why

The owner (2026-12-08): stocks "spike right after market hours till 8-9 pm and then some spike early after 7am till
the market open", and asked to research two designs and "go with the best way": (1) a list before the close for
after-hours spikes plus a list after 9 PM for next-morning pre-market spikes, or (2) one list in market hours for spikes
from the close to the next open. Earlier the same day: "I wanted it like prediction just like the other pages" (the Pre &
after hours page lists moves already happening).

## The research (pre-registered; `pipeline/.cache/diag/extended_predict_study.{py,txt}`, local only)

58 nights (2026-09-15 to 12-04), 5,565 stocks' Yahoo 5-minute bars with pre/post, a logistic model, time-half folds
both ways, pass = the model's top 10 beat the plain list's top 10, Brier skill > 0 and above random's 95th percentile,
in both folds.

- L1 (3:30 PM -> that evening's after-hours, from the close): FAIL (fold B 33 vs 36).
- L3, option 2 (3:30 PM -> close to the next open, from the close): FAIL (fold B 51 vs 62).
- **L2 (after 8 PM -> the next pre-market, from the first pre-market trade): PASS** (85 vs 49, 65 vs 63). Out of fold
  the top 10 spiked 25.9% (150 of 580) against 19.3% for the 10 biggest after-hours movers; AUC 0.85 vs 0.54. Ranks 1-3
  24.1% (movers 29.9%), ranks 4-10 26.6% (movers 14.8%). Raw chances run high (top 10: 34.8% predicted, 25.9% actual).
  After a hit the median at 9:25 AM is +9.4%; over all top-10 names -0.6%. At +20% it fails. 30% of spikes counted
  from the 8 PM price had happened by the first pre-market trade (an overnight gap), so results count from that trade.

Under the pre-registered decision, only L2 is built.

## What gets built

A **Pre-market forecast** card at the top of the Pre & after hours page (`/extended`), above the existing lists, which
stay as they are (moves already happening, not a forecast).

### The forecast (pipeline, `advisor.extended`)

- **Due:** on a US session day T from 8:05 PM New York time until 4:00 AM on T+1 (the next session day), once per T.
  Built from bars through 8:00 PM on T (the 7:55 bar). A build that would end at or after 4:00 AM on T+1 writes nothing
  (the pre-market has begun).
- **Universe:** the active US stocks (as the extended job's scan) whose T close (un-adjusted) is $0.20-$20 with T
  dollar volume >= $250K, minus any with a split event from T-5 through T, minus any whose daily close and last regular
  5-minute close differ by more than 15% (as the study).
- **Features and model:** the study's L2 features exactly (its docstring, "L2:" under Features), without `earn`
  (weight near 0, and it needs an outside calendar each night): day_chg, ah_move, ah_high, ah_n, ah_fade, last_hour,
  log_price, log_dv, rel_dv, chg_5d, vol_20, rsplit_30. Same transforms (log ratios, log(1 + count)), missing values
  filled with the training medians, standardized with the training means and s.d.s, logistic regression C=1. The
  shipped model is trained on all 58 nights; its out-of-fold check is re-run without `earn` first and must still pass
  the same bar (else stop and report). The chance shown is calibrated: isotonic regression (increasing, clipped at
  both ends) fitted on the pooled out-of-fold predictions; Platt scaling, tried first, showed the top 3 far above
  what they did (41% vs 24%), so it was replaced (2026-12-08). Constants (feature order, medians, means, s.d.s,
  weights, intercept, calibration, training window, version) live in the repo as one small module; the training
  script stays local in `.cache/diag`.
- **Stored:** the top 30 by chance (`chance_rank` 1-30) and the 10 biggest after-hours movers (`move_rank` 1-10, the
  study's baseline order: last after-hours close by 7:55 PM vs T's close, no post trade last, ties by symbol), one row
  per stock in either; and one row for the night (counts, cutoff, model version).
- **Result, settled once T+1's pre-market is over** (the next job run from 10:00 AM on T+1: 30 minutes after the
  9:30 open, the grace the lists give the close, so a late print that revises the 9:25 bar is in; in practice the
  7:35 PM run): R = the close of the first traded pre-market bar on T+1 (4:00 AM on) and its time; spiked = some 3
  consecutive traded bars after it, through the 9:25 bar, include at least 2 closes >= 1.10 x R; end = the last
  pre-market close through 9:25 and its change from R; the highest pre-market close's change from R. No pre-market
  trade on T+1: `no_trade` (a non-spike). A split event on T+1: `void`. No answer from Yahoo for 5 sessions:
  `no_price`. An answer with fewer closes than timestamps, or one the settle cannot read (logged by stock), is no
  answer: the row waits. A settle that fails never stops that night's build: it is named in the run's summary and
  fails the run (exit 1) after the build.
- **Schedule:** the extended workflow gains backstop crons at 8:10 PM ET (both DST offsets), and
  `supabase/manual/extended_dispatch_cron.sql` gains an 8:10 PM ET dispatch with an on-time retry at 9:10 PM ET
  (`'10 0,1,2 * * 2-6'` UTC: 8:10, 9:10 and 10:10 PM EDT; 7:10, nothing due, 8:10 and 9:10 PM EST). The job already
  works out what is due.
- **Migration 0027:** `extended_forecast_days` and `extended_forecast`, RLS owner_read and pipeline_write as in 0026.
  Until it is applied the job skips the forecast and says so; the movers lists keep working.

### The card (web)

- Title: the night and the morning it is for ("Tuesday, Dec 8 · for Wednesday's pre-market"); label "10 of N scored ·
  as of 8:00 PM".
- Line: "Cheap US stocks most likely to spike in the next pre-market, by a model of tonight's after-hours trading: the
  10 highest chances, built after 8 PM. A spike: 2 of 3 traded five-minute bars 10% or more above the first pre-market
  trade. A forecast, not a promise; nothing is ordered."
- Columns: #, Stock, Why (after-hours bars traded, after-hours move, T close, day change, dollar volume and its multiple
  of the usual), Chance (calibrated, one decimal), Price now (from 4:00 AM on T+1 while the forecast is live: the latest
  trade and its change from the first pre-market trade, or "No pre-market trade yet"; from 9:30 AM on T+1 "No
  pre-market trade"), Result ("Spiked" with "9:25 +x%"; "No spike" with "9:25 x%"; "No pre-market trade"; "Void:
  split"; "Not settled yet").
- Record: "Model top 10" and "Biggest after-hours movers" (the stored move_rank 1-10): nights, names, spiked (count and
  %), median at 9:25 from R. Since the first forecast. A night counts once none of its chance ranks 1-10 and move
  ranks 1-10 is open; a stock ranked 11-30 still waiting does not hold it back (the earlier nights' fold lines alike).
- Earlier forecasts: the 6 before, folded ("3 of 10 spiked · movers 2 of 10").
- Notes, folded: tested on 58 nights (Sep 15 to Dec 4, 2026), each half trained on the other: 26 in 100 of the top 10
  spiked, against 19 in 100 of the biggest after-hours movers; in one half only just (65 to 63); its top 3 did no better
  than the movers' top 3 (24 against 30 in 100), its edge was in picks 4 to 10; a spike is not a gain (the typical
  top-10 stock was 0.6% below its first pre-market trade at 9:25 AM); results run from the first pre-market trade
  because about 30 in 100 spikes counted from 8 PM had already happened by then; the chance is the model's, adjusted on
  the test nights; 60 days of Yahoo data and today's stock list (no delisted stocks), which flatters it.
- The page's line under the title changes from "Moves already happening, not a forecast" to say the forecast is first
  and the lists below are moves already happening.

## Not built

L1 and option 2 (L3) failed and are not built. Nothing is ordered, sized or alerted.
