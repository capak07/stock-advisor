# Chance of +5%: a daily ranked list on its own page — design

**Status:** draft for the owner's approval, 2026-11-30.

## Why

The owner day-trades cheap US stocks: buy before the open, put a limit sell at +5%, and leave. They asked the
app to show, each morning, the stocks most likely to reach +5% that day, ranked by that chance. In their words:
"leave [the trading decision] to me, your job is to make the app show these stocks and rank them on chances of
reaching that mark; even if 3 of 5 hit it, it's still a win."

Research on 2026-11-30 built and tested exactly this ranking (`pipeline/.cache/diag/day5_model.{py,txt}`, local
only). A LightGBM model scores every cheap stock-day on the chance that the next session's high reaches +5% above
its open. Walk-forward 2021-2026: its top pick reached +5% on 70-75% of days (an average cheap stock: 25%), but
the misses fell 10-15% by the close, so buying at the open and selling at +5% or the close averaged -1.4% to
-2.4% a pick after the estimated spread (about 0 before costs). The owner has seen these numbers and decides
what to trade. The app shows the list, the chances and an honest record, not advice.

## Goals

- Each morning before the open (the pre-open run, about 8:20 ET), rank the day's candidates by their chance of
  reaching +5% above the open, and show the top 10 with that chance.
- After each session, record what every listed stock did: reached +5% above the open or not; if not, its close
  against the open; what $100 bought at the open would have made (sold at +5%, else at the close).
- A running record on the page: for the top 3, top 5 and top 10, how many hit +5% and the $100 total, before
  costs and after the estimated spread, next to what the weekly test of the same model found.
- Retrain weekly on the newest training data, so the chances stay current.
- Beside each chance, a **likely high** (added by the owner, 2026-11-30): the model's middle estimate of how far
  above the open the stock's high gets that day, so the owner can pick a sell level (for example +7% when the
  likely high is +10%). The record shows how often the high really reached it.

## Non-goals and anti-goals

- No orders, alerts or sizing. Not part of Top Picks, Picks, Invest, Runners or the holdings advice.
- No intraday tracking (when in the day +5% came) and no pre-market prices: the daily data has neither.
- Anti-goal: wording that reads as a recommendation or a promise ("will rise", "buy"). It is a ranked list
  with its record.
- Anti-goal: test numbers on the page that differ from the model actually shipped.

## Approaches

- **A. The tested daily model, run in the pre-open run (chosen).** The same features, label, universe and
  settings as the research; the pre-open run already downloads 400 days of daily bars for every US stock (as
  Runners uses them), so scoring needs no new data source. The weekly training job trains it and tests it.
- **B. Rank only the Runners signals.** Rejected: there are 0-5 a day and often none, so most mornings would have
  no list.
- **C. An intraday model on 5-minute bars.** Rejected: Yahoo keeps only 60 days of 5-minute bars, too few to test,
  and nothing was tested this way.

## The design

### The model (moves from the research script into `pipeline/src/advisor/plus5/`)

- **Universe** (stock-day D): US common stock, the price as it traded (Series.raw_close) $0.50-$5, and
  close x volume on D >= $1M.
- **Features as of D's close** (bar counts are the stock's own bars; a window with too few bars is missing):
  - `ret_1`, `ret_5`, `ret_20`: close / close 1, 5, 20 bars earlier - 1
  - `vol_x50`, `vol_x5`: volume / mean volume of the 50 (5) bars before D
  - `close_pos`: where the close sits in D's range (0 at the low, 1 at the high, 1 when flat; `rule._close_pos`)
  - `range_pct`: high / low - 1; `gap_pct`: open / previous close - 1
  - `dist_hi20`, `dist_hi50`: close / the highest high of the 20 (50) bars through D - 1
  - `volat_20`: standard deviation of the 20 daily returns through D
  - `log_close`: log of the price as it traded; `log_dollar_vol`: log of close x volume
  - `runner_days_20`: bars in the 20 before D with volume >= 10x its 50-bar average and a change >= 30%
  - `up30_days_20`: bars in the 20 before D with a change >= 30%
  - `touch5_20`, `up_open_20`, `down_open_20`, `oc_20`: over the 20 bars through D, the share whose high
    reached 1.05 x their open, and the average high / open - 1, low / open - 1 and close / open - 1
  - The research also used `rev_splits_730` (reverse splits in the last 730 days); it is dropped, because the
    pre-open run has no split history for hundreds of stocks.
- **Label:** the next session's high >= 1.05 x its open. Training rows need that next session's bar, with no
  suspected unrecorded split on it (`rule.split_days`).
- **LightGBM:** binary, num_leaves 31, learning_rate 0.05, 300 rounds, min_data_in_leaf 200,
  feature_fraction 0.8, no bagging, seed 19, deterministic.
- **Likely high:** a second LightGBM model on the same rows and features, objective `quantile` with alpha 0.5
  (the median), target the next session's (high / open - 1) x 100, otherwise the same settings. Its prediction,
  floored at 0, is the likely high in percent. It is new (the research did not test it), so the weekly test
  reports how often the real high reached it; a well-made median lands near 50%.
- The research code (`pipeline/.cache/diag/day5_model.py`, `picks_model.py`, local only) is the reference. The
  shipped feature set's own walk-forward is the new baseline; as a sanity check, its top-1 share that reached +5%
  should land within 5 points of the research's (70.5% older, 74.7% newer). Further off than that: stop and
  report before shipping, since it would point to a bug, not to the dropped feature.
- **Prices.** Training uses the build's adjusted bars with the price as it traded rebuilt from later splits
  (`Series.raw_close`, as `runners/backtest.load_series`); live uses the pre-open run's bars, where D's own close
  is the price as it traded (adjusting only rewrites bars before a later split). So the $0.50-$5 band and
  `log_close` mean the same thing in both; the other features are ratios of adjusted bars in both. The one
  exception: when a split takes effect on the list's day and the data source has already applied it by the
  pre-open run, D's close arrives rescaled (a $0.10 stock after a 1-for-25 split reads $2.50), a row training
  never has. Those stocks are left out: the stage asks the run's split source once about its top 30 by chance
  and drops any with a split dated after D (a failed check lists as before and is named in the summary).
- **Universe membership.** The live list is the pre-open run's US universe as is: it comes from the same
  `symbols` source as the training build, which keeps only common stock (ETFs, funds, warrants, units and notes are
  dropped at collection).

### Weekly job (training workflow, after the Runners backtest; never fails the training job)

- Reads the training build's US prices (as `runners/weekly.py` does), builds the universe rows, trains on all of
  them, and runs the research's walk-forward (each year from 2021 trained only on earlier rows) on the same
  feature set.
- Stores one row in a new table: the model as text, when trained, the data's last day, the settings, and the
  walk-forward record for the top 1, 3, 5 and 10 a day: picks, share that reached +5%, average result before
  costs, average after the estimated spread (Corwin-Schultz, as `runners/cost.py`), the misses' average close,
  the average likely high, and the share whose real high reached its likely high. Both models are stored.
  The newest row is the one used.
- The same code runs as a command (`python -m advisor.plus5.weekly --data DIR`), so the first model row comes
  from one hand-started run of the training workflow; until then the page shows an empty state ("The first list
  appears the morning after the next training run").

### Pre-open stage (`run.py`, PRE_OPEN, US universe loaded; display only)

- D = the last US session before the run's date. From the bars already fetched (bars dated D or earlier only),
  compute the features for the universe on D and score them with the newest model.
- Store the top 10 for today: rank, symbol, name, chance, likely high, D's close, D's change, the estimated
  spread. The ranking stays by the chance of +5%. `day` is
  the session the list is for (the run's New York date); a run on a date that is not a US session lists nothing.
  A second run the same morning keeps the first list (insert, nothing on conflict), so a list once seen never
  changes; settling still runs.
- Settle earlier unsettled rows from the bars: for a row listed for day E, once E's bar exists, store E's open,
  high and close, whether high >= 1.05 x open, and the result (+5%, else close / open - 1). A stock with no bar on
  E is marked "no price" and leaves the record.
- No model row, or a failure: the stage is skipped and named in the run summary; the run carries on (as Runners).
- Too few prices: the stage counts the universe stocks whose last bar is D. With fewer than 80% of the universe
  priced for D (a throttled fetch returns part of it), nothing is listed, settling still runs, and the summary
  says `skipped: only N of M stocks priced for D` with both counts; a later run that morning with full prices
  then lists.

### Database (migration 0020)

- `plus5_models`: id, trained_at, data_to, settings jsonb, model text, high_model text, backtest jsonb.
- `plus5_picks`: id, day, rank (1-10), symbol, name, chance, high_mid_pct (the likely high, percent), prev_close,
  prev_change, spread_pct, open, high, close, status (open | hit | miss | no_price), result_pct, created_at;
  unique (day, symbol).
- Row-level security and grants as the runner tables: the owner reads, the pipeline writes.
- Rows older than 2 years are pruned, as Runners prunes.

### Web (its own page; the owner, 2026-11-30: not on the Runners or Day trade pages)

- **A new page, "+5% Chance"** at `/chance`, in the navigation right after Runners (on a phone, under More, as
  Runners is), with a `Target` icon from lucide-react.
- **"Chance of +5% today":** the top 10 in rank order: symbol and name, chance (%), likely high ("Likely high
  +9.2%"), yesterday's close and move. Once a day is settled, each row shows "Reached +5%" or its close result,
  the $100 result, and whether the high reached the likely high. A note under the list: "Likely high is the
  model's middle estimate of the day's high above the open: in testing, about half went higher and half did not."
- **Record:** for the top 3, top 5 and top 10, the hit count ("7 of 10 reached +5%") and the $100 total, before
  costs and after the estimated spread, since the first list. Groups use the rank stored when the stock was
  listed; only settled rows (hit or miss) count, so open and "no price" rows are left out. Each group also shows
  how many reached their likely high ("5 of 10 reached the likely high"). Beside it, one line
  from the newest weekly test: "In testing since 2021 on stocks still listed today, the top 3 reached +5% on N% of
  picks; average after costs X% a pick" (the build has no delisted stocks, which flatters cheap stocks).
- **The fixed line under the title:** "Ranked by the model's chance of reaching +5% above the open. Results assume
  buying at the open and selling at +5% or at the close. A paper list: nothing is ordered."

## Constraints

- The pipeline writes only its own tables; the weekly job and the pre-open stage must never fail their parent
  job or run.
- The owner applies the migration and pushes; the work lives on a branch.
- No secrets in the repo; Yahoo and other sources only through the pipeline's existing collectors.

## Left to the builder

Module and component names, how the section sits among the page's existing sections, and test layout.

## Calls made without asking (for the owner to check)

1. Top 10 shown; the record groups the top 3, 5 and 10.
2. Results use the official open, because the data has no pre-market prices.
3. `rev_splits_730` dropped from the tested features; the weekly test runs on the shipped feature set, so the
   numbers shown always match the model in use.
4. Its own page, "+5% Chance" at /chance, after Runners in the menu (the owner asked for a page of its own).
5. Results are settled the next morning, not live during the day.
6. The first model comes from one hand-started training run; the page shows an empty state until then.
7. The shipped model's own test is the baseline; a top-1 hit rate more than 5 points off the research stops the
   build for a look.
8. The test line on the page says "on stocks still listed today".
9. A list once stored for a morning is never replaced by a re-run.
