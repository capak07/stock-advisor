# Pre-market price in the morning lists (+5% Chance and Runners) — design

**Status:** draft for the owner's approval, 2026-12-01.

## Why

Both morning lists are built at the pre-open run (starts 8:15 ET) from daily bars alone. By then most cheap stocks
have traded pre-market, and on 2026-12-01 that told a story the lists could not see: JEM had doubled before its run;
DOGZ, +5% Chance's #1, traded under its close all pre-market and missed until midday.

The owner asked whether the lists should use more data. A study tested the one same-day input available before the
open, the pre-market price at 8:20 ET against the previous close, on the last 58 mornings (Yahoo keeps 60 days of
pre-market bars), with pass bars fixed in advance (`pipeline/.cache/diag/premarket_study.{py,txt}`, local only):

- **+5% Chance.** The model's top 30, re-ranked by the 8:20 move (variant G): the top 5 reached +5% on 75% of
  picks (the model's order: 69%), averaging −1.28% a pick after costs (−2.65%); it beat the model's order in both
  halves of the window. The top 3: 82% reached +5%, −0.21% a pick after costs. The top 10 barely changed.
- **Runners.** Signals not trading below the signal day's close at 8:20 averaged −0.12R after costs (all signals:
  −0.31R), better in both halves; 63% of signals were already below that close at 8:20 (−0.42R).

Both stay negative on average after costs; the sample is short. The owner decides what to trade ("leave that to
me, your job is to make the app show these stocks and rank them"), so the app shows the better order and the
pre-market facts, and keeps a live record that keeps testing the idea.

## Goals

- **+5% Chance (owner's choice A, 2026-12-01):** the list's order becomes the tested one: the model's top 30 by
  chance (after the split check), ranked by their pre-market move from the previous close; the top 10 shown. Each
  pick shows its pre-market move and time, the model's chance, the model's rank (out of 30) and the likely high.
- **Runners (owner, 2026-12-01: "go with your Runners proposal"):** each new signal shows its pre-market move; a
  signal trading below the signal day's close is marked **"Fading before the open"** and listed after the others.
  Nothing is hidden.
- **Live records that test the idea:**
  - +5% Chance records all 30 of the pool each morning, so the page can set the list as shown (by pre-market)
    beside the model's own order (its top 3 and top 5 by chance), from the same mornings.
  - The Runners record splits fading signals from the rest.
- Honest wording: the fixed line under the +5% title says how the list is ordered; one line gives the 58-morning
  study's numbers, labelled as a one-off test; the weekly model test line stays and is labelled as the model's order.

## Non-goals and anti-goals

- No change to the +5% model, its features, its weekly training or its walk-forward; no change to the Runners
  rule, its backtest or its plan (entry at the open, stop, target, hold).
- No pre-market data in training (there are only 60 days of it).
- No orders, no alerts.
- Anti-goals:
  - a pre-market failure that empties a list (the list falls back to the model's order and says so);
  - wording that reads as advice;
  - test numbers on the page that do not match the order shown (each test line names the order it tested).

## Approaches

- **One pre-market fetcher handed to both stages (chosen).** Like the split check today (`runner_splits` in
  `run.py`, passed as `splits=`): `run.py` builds one fetcher and passes it to `runners_stage` and `plus5_stage`;
  each asks it for its own symbols (Runners: the day's new signals; +5%: the pool of 30). One code path, one error
  surface, a fake in tests.
- A fetch in `run.py` before the stages: rejected, the +5% pool is only known after the model has scored.
- A second, later run (about 9:00 ET) to re-rank: rejected, the list would appear later and a new schedule would
  need keeping, for little gain over about 8:25.

## The design

### The pre-market fetcher (pipeline)

- Yahoo's spark endpoint, the one the day-trade scan already uses: 5-minute closes for the day with pre/post
  (`range=1d&interval=5m&includePrePost=true`), 20 symbols a request. A probe on 2026-12-01 returned pre-market
  bars from 4:00 for DOGZ, GLXG and AAPL, and each answer's meta carries the previous regular close.
- For each symbol: the close of the last bar before 9:30 that is complete at the fetch time; its time; and the
  answer's previous close. The move is that price over the previous close, minus one (both on the same unadjusted
  scale).
- Each symbol ends in one of three states, stored as `premarket_status`:
  - `priced`: a price, its time and the move;
  - `no_trades`: Yahoo answered, with no pre-market bar;
  - `failed`: its batch errored or Yahoo left it out.
  The fetcher never raises into a stage.

### +5% Chance stage

- As today up to the split check, with `CHECKED` raised from 30 to 40, so the pool is always fully checked: the pool
  is the first 30 by chance after dropping the stocks with a split after D (backfilled from below, as the study
  did). `model_rank` is 1-30 within the pool.
- Fetch pre-market prices for the pool. Rank by the move, highest first; `no_trades` counts as 0 (as tested); ties
  go to the model's order. Store all 30 rows: `rank` (1-30, the order shown), `model_rank` (1-30), and the
  pre-market status, price, move and time.
- **Fetch failed** (fewer than 80% of the pool answered, `priced` or `no_trades`; the same 80% bar the stage uses
  for daily prices): rank by the model as today (`rank` = `model_rank`), store each row's status as it came, and
  name `premarket_error` in the summary. The page tells such a morning from its rows (most `failed`) and says the
  order is the model's.
- A `failed` stock on a morning that did not fall back counts as 0, like `no_trades`, but stays marked `failed`.
- Settling, pruning and the one-list-a-morning guard stay as they are (30 rows a day are settled from the bars the
  run already fetched).

### Runners stage

- After the day's ignitions are found and before they are stored, fetch pre-market prices for those symbols and
  store, with each new signal, the pre-market status, price, move and time. Fading = `priced` with a move below 0.
  `no_trades` shows "No pre-market trades"; `failed` shows "Pre-market price unavailable"; neither is fading.
- Tracking, warnings and the plan are unchanged. The fields are written once: when the signal is stored on a US
  session morning, or, for a signal stored on a morning with no US session (only the TSX open), on the next US
  session morning, its entry morning (final review, 2026-12-01). An existing reading is never overwritten.

### Database (migration 0023)

- `plus5_picks`:
  - `rank` allows 1-30;
  - new `model_rank int` (1-30, unique per day where set);
  - `premarket_status text` (`priced`, `no_trades`, `failed`), `premarket_price numeric`, `premarket_move numeric`
    (a fraction, 0.123 is +12.3%), `premarket_at timestamptz`.
  - Existing rows keep these null (their rank was the model's).
- `runner_signals`: new `premarket_status`, `premarket_price`, `premarket_move`, `premarket_at`.
- Row-level security and grants as the tables have.

### Web

- **+5% Chance page:**
  - **The list:** the top 10 by `rank`. Each row adds "Pre-market +12.3% at 8:25" (or "No pre-market trades")
    and "Model #4 of 30" beside the chance and the likely high. A morning whose fetch failed shows the model's
    order and one line: "Ranked by the model: pre-market prices did not load this morning."
  - **The fixed line:** "The model's top 30 by chance, ranked by how far each traded above or below yesterday's
    close before the open (about 8:25 ET). Results assume buying at the open and selling at +5% or at the close.
    A paper list: nothing is ordered."
  - **Test lines:**
    - The weekly test line stays, now saying it tested the model's order.
    - A second line gives the study: "Ranked by the pre-market move, in a 58-morning test (Sep 9 – Nov 30, 2026)
      the top 5 reached +5% on 75% of picks (the model's order: 69%); average after costs −1.28% a pick
      (−2.65%)."
  - **The record:**
    - The top 3, 5 and 10 as listed, as today, since the first list: what was actually shown each morning. The
      days before this change and fallback mornings were in the model's order, and the record says the order
      changed on its start date.
    - New beside them, a comparison from the mornings ranked by pre-market only (a stored pool and no fallback):
      the top 3 and top 5 as listed against the model's top 3 and top 5 by `model_rank`, on those same mornings.
    - The loader reads up to 30 rows a day (today it caps at 10 a day).
- **Runners page:**
  - A signal's card shows its pre-market move ("Pre-market −8.4% at 8:24") and, when fading, a "Fading before the
    open" chip; the fact stays with the signal on its waiting card and its open card, and as a mark in the finished
    list. Only today's new (waiting) signals are sorted, fading ones last.
  - The record adds "Fading before the open" and "Not fading" rows, in the same 20- and 60-session windows and for
    the same live rule version as its existing rows, from the signals with `priced` status. They show from the first
    such signal; the record's existing short-record wording covers small counts.

## Constraints

- Both stages are display-only; a failure in either never fails or degrades the run (as today: `plus5_error`,
  `runners_error`).
- Yahoo only through the pipeline's existing client and pacing; no secrets.
- The owner applies migration 0023 before the code reaches `main` (the stages write the new columns; without them
  each stage fails into its error field and lists nothing that morning).
- Commits on a branch; the owner says when to merge and push.

## Left to the builder

Module and function names; how the fetcher batches, paces and parses; component layout and the exact chip style;
test layout.

## Calls made without asking (for the owner to check)

1. The pre-market price is the last complete 5-minute bar before 9:30 at the stage's run time (about 8:25 ET), not
   exactly 8:20 as tested.
2. A stock with no pre-market trade ranks as a 0% move (as tested); on Runners it is "No pre-market trades", not
   fading.
3. All 30 of the +5% pool are stored and settled each morning, so the live record can compare the two orders; the
   page shows the top 10.
4. The 58-morning study's numbers are shown as fixed text with their dates; they are not recomputed.
5. If fewer than 80% of the +5% pool get a pre-market answer, the list falls back to the model's order and says so.
6. The Runners "fading" mark sorts and labels; it does not hide a signal or change its plan.
7. A pre-market fetch failure is stored apart from "no pre-market trades" (`premarket_status`), so neither the
   order nor the record mistakes one for the other.
8. The split check covers the top 40 by chance, so all 30 of the pool are checked.
9. A stored list never changes during the day (one list a morning, as today).
