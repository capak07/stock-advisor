# Avoid by model rank: design

**Date:** 2026-11-29. **Status:** approved by the owner 2026-11-29 (after the builder check; its two questions are answered below as my calls). Plan: `docs/superpowers/plans/2026-11-29-avoid-by-rank.md`.
**Owner request (2026-11-28):** "design the bottom 5% avoid rule and make the model stronger for picks", then "go with the best approach" for both decisions put to them.

## Why

Two checks on 2026-11-28 (scripts and outputs in `pipeline/.cache/diag/`, outside git) found:

1. **The app's Avoid and Sell rule is weak.** Today a stock is an Avoid on the Watchlist, and a Sell on My Portfolio, when its P(beat) is at or under 0.42 at its best-ratio horizon (`recommend/verdicts.py`, `portfolio/actions.py`). On 3.7 years of out-of-sample US forecasts that rule flags 17% of all stocks, the flagged ones beat the S&P 500 39% of the time against 46% for the rest, and they trail the average stock by under half a percent. Two thirds of its flags are judged at 63 or 126 sessions, where over 90% of all stocks sit under 0.42, so the flag says "most stocks lose to the index", not "this stock is bad". Those flags did no worse than average.
2. **The bottom of the model's whole-market ranking is a strong, steady warning.** Every run already ranks every scored US stock with the screener and stores each one's percentile (`screen_ranks`, spec 2026-11-15); the bottom 10% shows as the **Low model rank** badge. On the full US market over four test periods (2021-11 to 2026-10, 125 sample days, about 3,000 stocks a day):

| Screener ranking | 21 sessions, vs the average stock | 63 sessions | Beat SPY over 21 sessions | Periods below zero at 21 |
|---|---|---|---|---|
| Bottom 5% | −4.2% (t −5.2) | −10.0% | 33% | 4 of 4 |
| 5–10% (the rest of today's badge) | −1.5% (t −2.4) | −2.1% | 40% | 3 of 4 |
| All stocks | 0 | 0 | 45% | |

The spec of 2026-11-15 kept the badge apart from Avoid and worded it "not a sell signal on its own". That stays true of the 5–10% band. This design makes the bottom 5% the Avoid and Sell rule, which is what the owner asked for.

## Goals

- Avoid (Watchlist) and the model's Sell (My Portfolio) fire on a US stock's place in the whole-market ranking, not on a probability line.
- The flag is steady: it does not flip from run to run for a stock sitting on the line.
- The rule is re-checked every week on out-of-sample data, and switches itself off when the evidence is gone.
- Every card that shows an Avoid or a model Sell says why in plain words, with the latest check's own numbers.

## Non-goals

- TSX and crypto. TSX stocks get no model Avoid or Sell (the 0.42 rule never fired on TSX in any live run, and the TSX ranking's bottom does not trail reliably). Coins keep today's P rule: it was not tested.
- The pick rules, the pick policy and its backtest. A pick's early exit at `p_sell` (`grade.py`) is part of the policy the benchmark tests, and stays.
- The forecast model, the screener's recipe, the benchmark and its acceptance rule.
- A new page or list of flagged stocks. The flag shows where the badge shows today.
- The Low model rank badge's rule (bottom 10%) and its text.

## Anti-goals

- An Avoid or a model Sell explained by a probability.
- Numbers on a card that were typed into the code. They come from the latest weekly check.
- A flag that is on in one run and off in the next for the same small move in rank.
- Loosening the weekly check to keep the rule on.

## Constraints

- The owner's standing rules: branch not main, the owner pushes, no secrets in the repo, migrations applied by the owner before pushing.
- The weekly train job has 180 minutes (`tests/unit/test_benchmark_workflow.py`). The check below adds four small forest fits per market; the builder measures the added time on real data.
- Models saved before 2026-11-15 have the old binary screener. The rule applies only when the active model's screener is the forest ranker (`screener_kind == "forest_rank"`).
- TDD and the repo's usual plan and review flow.

## Approaches

**A. The screener's ranking at 5% (chosen).** The number is already computed for every scored US stock each run and stored. One ranking serves the badge and the rule, so they cannot disagree. Bottom 5%: −4.2% at 21 sessions, all four periods.

**B. The full forecast model's bottom 5%.** Slightly stronger at 21 and 63 sessions (−4.5%, −10.7%). But the full model scores only the shortlist, holdings and watched stocks, so a live percentile is not available: it needs score cut-offs stored at training, and a fixed cut-off has not been tested. It also adds a second ranking beside the badge's.

**C. Both must agree.** Strongest (−5.0% at 21 sessions, −13.4% at 63) on about 74% as many stocks. It needs everything B needs. Stocks only the screener flags are the weak part of A (−1.6% at 21 sessions), so C is the natural refinement if B's cut-offs are ever built and tested.

**D. Keep the P line, at short horizons only.** Still an absolute probability, which moves with each horizon's base rate. Rejected.

The owner chose "the best approach" after A was recommended.

## Decisions

### The flag

- Each run, for each market in `screen_rank.MARKETS` (US), a scored stock is **flagged** when its screener percentile is at or under 0.05, or when it is at or under 0.10 and the stock was flagged in the previous run. The previous run is the latest earlier run that has `screen_ranks` rows for the market (ten runs are kept). A stock that run did not score starts fresh. (Stay-until-10% is my call; the evidence is below.)
- No stock is flagged while the market's latest weekly check is off or missing, or while the active model's screener is not the forest ranker.
- Stored: `screen_ranks` gains `avoid boolean not null default false`. `low` is unchanged.
- The run computes the flags in memory beside the ranks and hands them to the verdict and holdings stages. If they cannot be computed (the previous run's flags or the check cannot be read), the market has no flags this run, the run summary says so, and the run is degraded, as other model failures are. (My call: the flags now drive a verdict, so a failure is no longer display-only.)

### Where it acts

- **Watchlist verdict, US stock.** The Buy check runs first, unchanged. Otherwise a flagged stock is `avoid`. Its first reason is the rank in words, `"model rank: bottom N% of S US stocks"` with N the percentile rounded up to a whole percent, and its details carry `{"rule": "rank", "pct": …, "scored": …}`. No horizon is named.
- **My Portfolio action, US stock.** A flagged holding gets a Sell reason with the same words, unless it qualifies as a Buy (next point). The trailing-stop and reversed-signals Sell reasons are unchanged, and Sell is still checked before Trim and Add.
- **A Buy is checked first everywhere, as today** (my call, after the builder check). A stock that qualifies as a Buy by the pick rule is never an Avoid, and a holding that qualifies as one is never sold for its rank; its card shows the stronger rank badge, so both signals are visible. This keeps the promise in `recommend/verdicts.py` and `portfolio/actions.py` that Picks, the Watchlist and My Portfolio never disagree on a Buy. The evidence agrees: screener flags the full model does not share were the weak ones (−1.6% at 21 sessions, against −5.0% when both agree), and a Buy sits at the top of the full model's ranking. Under today's rules, with live US P(beat) topping out near 0.52, the case does not occur.
- **The 0.42 line** no longer makes a US or TSX stock an Avoid or a Sell. Coins keep it.
- A stock the screener did not score (under $1, thin trading or new) has no flag, as it has no badge today.

### The weekly check

- Weekly training, for each market in `screen_rank.MARKETS`, walks the screener's recipe forward over the training folds: for each fold, the same forest `fit_final` trains for the screener (same features, target and settings), fitted on rows whose target ended before the fold, scoring the fold's rows. All four folds count: a score needs no calibration.
- The flag is applied as live applies it, along each stock's sample days (enter at 5%, stay to 10%, a missing sample day resets). Sample days are about ten sessions apart and live runs are twice a day, so the check's flagged set is a little wider than live's and its numbers a little weaker.
- Measures, at the screener's horizon (21 sessions) and at 63: each day, the flagged stocks' mean excess return minus the mean of all stocks that day, averaged over days; the same per fold; the share of flagged stocks that beat the benchmark, and the share of all stocks that did; the number of sample days.
- **On** when there are at least 30 sample days with flagged stocks, the 21-session measure is at or under −1.0%, and it is below zero in at least 3 of the 4 folds. Otherwise off, with the reason in plain words. (Thresholds are my call. On the 2026-11-15 scores the measure is −3.55%, folds −5.3, −2.4, −1.6, −4.9.)
- Stored every week whether or not the new model is promoted, because the rule belongs to the screener's recipe and the data, not to one model version: a new table `avoid_checks (market, checked_at, enabled, reason, stats jsonb)`. The live run and the web read the market's latest row.
- The weekly train report gains one line per market: on or off, the 21-session measure and the folds.

### What the owner sees

Where an Avoid or a model Sell shows, the first thing after the word is the rank sentence, then the latest check's numbers (figures below are the check's as of today; the stock line is an illustration):

```
Watchlist
  AKAN   …                                  [Avoid]
         Bottom 1% of the model's ranking of 3,651 US stocks.
         In testing, stocks flagged this way trailed the average US stock by 3.6% over a
         month and 8.3% over three months, and 35% of them beat the S&P 500 (all stocks: 45%).

My Portfolio
  Sell   AKAN · TFSA
         Bottom 1% of the model's ranking of 3,651 US stocks.   (same second sentence)
```

- The Low model rank badge has a second, stronger wording for a flagged stock (for example "Model rank: bottom 5%"), in the avoid colour, wherever the badge shows today: Ticker, Watchlist, My Portfolio, Day trade. A row whose verdict or action already says Avoid or Sell for this reason does not repeat it as a badge.
- **The Ticker page shows the flag for every flagged US stock**, watched, held or neither, with or without a forecast (my call, after the builder check). It reads `screen_ranks.avoid` from the latest published run, as the badge reads `low`. The Outlook's headline says Avoid with the rank sentence and the check's numbers; it names no judged horizon and does not present the chance to beat the market as the reason. A flagged stock without a forecast gets the same lines in the Outlook's empty state. Reason: bottom-5% stocks almost never make the screener's shortlist, so most have no forecast and no watchlist verdict; limited to watched stocks, the page would hide most flags exactly where the owner looks a stock up, from Day trade or search. This also closes a gap: today the Low model rank badge does not show on a Ticker page without a forecast, which the 2026-11-15 spec meant it to.
- With today's rankings two of the owner's stocks would be flagged: AKAN (bottom 1%) and CLRO (bottom 1%).

### Rollout

- Migration `0019`: the `avoid` column and the `avoid_checks` table, with the same access rules as `0015`. The owner applies it to the hosted database before pushing.
- After the push the owner runs `train.yml` once by hand. Until that first check is stored, the rule is off and no US stock is an Avoid or a Sell by the model.

## Evidence for stay-until-10%

- **Live, the ten runs of 2026-11-23 to 11-27** (about 3,650 US stocks scored a run, 182 in the bottom 5%): from one run to the next 95% of bottom-5% stocks stay there and 98% stay inside the bottom 10%. Of 232 stocks ever in the bottom 5% that week, 41 changed sides two or more times under a plain 5% line and 13 under stay-until-10%. The rule keeps about 202 flagged a run.
- **Backtest, same data as the table above:** the flagged set grows from 5.0% to 6.7% of stock-days and its 21-session measure goes from −4.15% to −3.55% (63 sessions: −10.0% to −8.3%), still below zero in all four periods. Stocks kept on only by the rule trailed by 1.8% over 21 sessions.

So the rule costs about a seventh of the signal and removes two thirds of the flip-flopping.

## Limits to state in the plan and the docs

- Only stocks still listed today are in the history, which most likely understates how badly the bottom did.
- Four test periods, 2021-11 to 2026-10; windows of 63 sessions overlap.
- It is odds, not a promise: about a third of flagged stocks still beat the index over a month, and a few rocket (AKAN doubled in three days in November 2026 while ranked in the bottom 1%).
- The evidence is for US stocks the screener scores. A rank is not a statement about a stock it did not score.

## Left to the builder

- Function names and signatures, where the check's code lives, and how the screener's walk-forward shares one recipe with `fit_final`.
- The exact column and table definitions in `0019`, and how many `avoid_checks` rows are kept.
- The badge's component layout and exact wording, within the rules above; test file placement.
- How the web reads the flag and the check (extending `loadLowRanks` or a new loader), and whether pages tolerate a database that does not have `0019` yet, as `isMissingScreenRanks` does for `0015`.

## Also decided on 2026-11-29: picks keep their bar

Recorded here so it is on file; nothing in this design builds it.

- The 17 algorithm, target and input variants of the 2026-11-15 study were re-scored on the top of their rankings (`pipeline/.cache/diag/variants_top.py`). Every variant's top 5% loses to SPY at 21, 63 and 126 sessions before costs. The top 5% does beat the average stock, by about 0.5% over 21 sessions in 11 of 12 test periods, but the average stock trailed SPY by 0.8% over 21 sessions in 2021–2026. Inside the 1,000, 500 or 200 most-traded stocks the top's edge disappears.
- With the eight data groups of Plans 7b–7d already tested, no free-data change is left that would make the model strong enough for picks.
- **The owner's decision:** a pick still has to beat the S&P 500 after costs. No model work for picks now. What remains is Plan 7e (dead stocks, prototype first), for honest numbers, and a retest of news and options features once about twelve months of them are stored.
