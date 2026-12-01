# This week's top 5 on the Picks page — design

**Status:** draft for the owner's approval, 2026-12-01.

## Why

The owner's definition of a Pick (2026-12-01): an established stock like POWL that doesn't jump 5% in a day but can
rise 10-15% in a week; +5% Chance is strictly the day trade. They asked for "only top 5 or top 3 that should not
make me worry about the misses", and, after seeing the research, "build the calm top 5 on picks page".

Research behind it (`pipeline/.cache/diag/{bigmove,steady,calm}_study.{py,txt}`, local only; walk-forward 2021-2026
on the cached build, today's listed stocks only):
- A model finds POWL-type stocks that reach +10% within a week far more often than chance (top 5: 46-49% against
  9% for all such stocks), but ranked by that chance alone the misses fall about 10-14% and the group loses 0.8-2.7%
  a pick after costs.
- Ranking by the chance of +10% minus the chance of a 7% drop, with a stop at -5% (version D), keeps misses small
  (average -4.4% older, -3.6% newer; worst week about -25% instead of -85%) and is about break-even: -0.69% a pick
  after costs in 2021-2023, -0.00% in 2024-2026. It reaches +10% on about a quarter of picks. It did not pass the
  bar (profit after costs in both halves); the owner decides what to trade, so the app shows the list and an honest
  record.

## Goals

- Every Monday before the open (the pre-open run, about 8:15 ET; the first US session of a week when Monday is a
  holiday), list 5 established US stocks ranked by the model's chance of +10% within the week minus its chance of a
  7% drop, with each one's plan: buy at that session's open, sell at +10%, stop at -5%, else sell at the close of the
  5th session.
- Track each pick through its week from daily bars and record how it ended (target, stop, or closed at the end) and
  its result before and after the estimated spread.
- On the Picks page, a "This week's top 5" section: the list, the plan, each pick's status, a running record since the
  first list, and the shipped model's own walk-forward test line.
- Retrain weekly, so the scores stay current.

## Non-goals and anti-goals

- No orders, alerts or sizing. No pre-market data (not tested for this list). No change to the existing gated Picks
  (the "beats the S&P 500" picks), Top Picks, Invest, Runners, +5% Chance or Day trade.
- Anti-goal: wording that reads as a recommendation or a promise ("will rise"). It is a ranked paper list with its
  record.
- Anti-goal: test numbers on the page that differ from the model actually shipped (the test line comes from the
  weekly job's walk-forward of that model, not from the research text).

## Approaches

- **Mirror +5% Chance (chosen).** The Saturday training job trains and tests two models and stores them; Monday's
  pre-open stage lists and tracks; own tables; a new Picks-page section. Reuses the proven shapes (weekly job, stage,
  RLS, record).
- List on Saturday right after training: rejected, Monday's pre-open run has the freshest prices and the split check,
  and keeps one listing path.
- Reuse the existing `picks` tables and gate: rejected, those mean "beats the S&P 500 after costs" and mixing the two
  would muddle both records.

## The design

### The model (`pipeline/src/advisor/weekly5/`, names left to the builder)

- **Universe on D** (the last US session before the list's Monday): US common stock, the price as it traded on D
  (`Series.raw_close`) >= $10, the 20-bar average of close x volume through D >= $10M, at least 250 bars of history.
- **Features as of D's close:** the 19 of +5% Chance (`advisor.plus5.features.features`) plus `ret_60`, `ret_120`
  (close / close k bars earlier - 1), `dist_hi250` (close / highest high of the 250 bars through D - 1, at least 120
  bars), `volat_60` (standard deviation of 60 daily returns).
- **Two LightGBM binary models**, the study's settings (num_leaves 31, learning_rate 0.05, 300 rounds,
  min_data_in_leaf 200, feature_fraction 0.8, no bagging, seed 19, deterministic):
  - UP: the week's trade reached +10% (no stop) within the 5 bars from E (E = the list's Monday session);
  - DROP: a low at or under E's open x 0.93 at any time in those 5 bars.
  Training rows are weekly decision days only (the last session of each calendar week), each stock-week whose 5 bars
  exist without a suspected unrecorded split (`rule.split_days`).
- **Score:** P(UP) - P(DROP); the top 5 (ties: symbol A-Z).

### Weekly job (training workflow, after the +5% step; never fails the training job)

- Builds the rows from the training build, trains both models on all rows, and runs the walk-forward of the study
  (each test year from 2021 trained only on weeks that ended before it) with the shipped settings and plan (stop -5%,
  target +10%, 5 bars), top 5 a week.
- Stores one row: both models as text, when trained, the data's last day, the settings, and the walk-forward record
  for the top 5 (picks, share that reached +10%, share stopped, average result before and after costs, misses'
  average, worst pick) for the older (before 2024) and newer parts. The newest row is used; the newest 4 are kept.
- A command (`python -m advisor.<module>.weekly --data DIR`) for one hand-started first run.
- **Sanity check against the research:** on the same build, the shipped walk-forward's top 5 should reach +10% within
  5 points of the research (26% older, 25% newer) and average within 0.5 points a pick after costs (−0.69%, −0.00%).
  Further off: stop and report before shipping (a bug, not the data).

### Pre-open stage (`run.py`, PRE_OPEN, US universe loaded; display only)

- On the first US session of a calendar week only: D = the last US session before it. From the bars already fetched
  (dated D or earlier), score the universe on D with the newest model, drop any stock with a split dated after D
  (the run's split source, as +5% Chance), and store the top 5 for this week: rank, symbol, name, P(UP), P(DROP),
  D's close, the estimated spread (Corwin-Schultz as +5% Chance, but clamped to 0.10%-10%: these are liquid stocks).
  One list a week: a second run never replaces it.
- **On Monday** (before E's bar exists) a pick shows its plan in percent, with indicative prices from D's close
  ("target about $X, stop about $Y, from Friday's close"); from the first settle on, the exact entry, target and stop.
  Each settle also stores the pick's last day and last close, so an open pick shows where it stands.
- **A split inside the week** (a split event dated after D from the run's split source, or a suspected unrecorded
  split per `rule.split_days` on any bar from E on): the pick is closed as `no_price` with the reason "split in the
  week", as Runners holds and gives up on split bars; it leaves the record, like any `no_price` pick.
- **A skipped Monday** (no model, under 80% priced, or a failure in every pre-open run that day): no list that
  week; the section says "No list this week" with the reason. There is no Tuesday catch-up (its D would differ from
  the weeks the model trained on).
- Every pre-open run: settle the open picks from the bars, as Runners tracks: the entry is E's open; then bar by bar
  from E: an open at or under the stop fills at that open; a low at or under the stop fills at the stop; an open at
  or above the target fills at that open; a high at or above the target fills at the target; a bar touching both
  counts as the stop; after the 5th bar (E counted as the 1st), the close of that bar. No bar on E within 5 sessions:
  `no_price`. Store entry, exit day, exit price, status (`open` | `target` | `stop` | `closed` | `no_price`) and the
  result % (exit / entry - 1). The stop is entry x 0.95 floored to the cent; the target entry x 1.10 rounded to the
  cent.
- No model row, or fewer than 80% of the universe priced for D: list nothing (settling still runs) and say why in the
  run summary; a failure is named in the summary and never fails the run (as +5% Chance and Runners).

### Database (migration 0024)

- A models table: id, trained_at, data_to, settings jsonb, up_model text, drop_model text, backtest jsonb.
- A picks table: id, week_of (E), rank 1-5, symbol, name, p_up, p_drop, prev_close, spread_pct, entry, target, stop,
  last_day, last_close, exit_day, exit_price, status, skip_reason, result_pct, created_at; unique (week_of, symbol)
  and (week_of, rank).
- Row-level security and grants as the +5% tables: the owner reads, the pipeline writes. Rows older than 2 years are
  pruned.

### Web (Picks page)

- A new section at the top of the Picks page, **"This week's top 5"**, above the existing picks (which stay as they
  are).
- The fixed line under its title: "Established US stocks ($10 and up, $10M+ traded a day), ranked by the model's
  chance of rising 10% within the week minus its risk of a 7% drop. The plan: buy at Monday's open, sell at +10%,
  stop at −5%, or sell at Friday's close. A paper list: nothing is ordered."
- Each of the 5: symbol and name, "Chance of +10%: 31%", "Drop risk: 12%", the plan (entry once known, target, stop),
  and its status (open with the last close, reached the target, stopped, or closed at the end) with the result.
- The record since the first list: picks, how many reached +10%, were stopped, or closed at the end; the average
  result before and after costs; the misses' average after costs. `no_price` picks are left out (as +5% Chance).
  **Costs:** one estimated spread a pick (result % − spread %), as +5% Chance and the research.
- Under this week's list, **last week's top 5** with how each ended, so a finished week stays visible after the new
  list lands on Monday.
- The test line from the newest model row: "In testing 2021–2026 on stocks still listed today, the top 5 reached
  +10% on N% of picks; average after costs X% a pick (2021–2023) and Y% (2024–2026); misses averaged Z%."
- Empty state before the first model: "The first list appears the Monday after the next training run."

## Constraints

- The pipeline writes only its own tables; the weekly job and the stage never fail their parent job or run.
- The owner applies the migration and says when to merge and push; the work lives on a branch.
- No secrets; Yahoo only through the pipeline's existing collectors. No trade data in any outside request.

## Left to the builder

Module and component names, how the section sits on the page, test layout.

## Calls made without asking (for the owner to check)

1. Version D from the study (drop-risk ranking with a -5% stop), top 5, +10% target, 5 bars; not top 3 (top 3
   behaved like top 5, slightly worse).
2. Listed on the first US session of each week; tracked from daily bars (the plan's fills are judged on daily
   highs and lows, as Runners).
3. The page's test line comes from the shipped model's own walk-forward, not the research text.
4. The cost estimate is clamped at 0.10%, not the app's 1% floor for cheap stocks.
5. The existing gated picks stay; the new section sits above them.
6. Monday shows the plan in percent with indicative prices from Friday's close; exact prices from Tuesday.
7. A split inside the week closes the pick as "no price" and keeps it out of the record.
8. A Monday with no list stays empty ("No list this week" and why); no Tuesday catch-up.
9. One spread a pick is the cost; the misses' average is after costs; `no_price` picks are left out of the record.
10. Last week's finished top 5 stays visible under the new week's list.
11. The first walk-forward must land within 5 points (hit rate) and 0.5 points (average) of the research, or the
    build stops for a look.
