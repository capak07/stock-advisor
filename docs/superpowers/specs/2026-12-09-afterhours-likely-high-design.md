# After-hours forecast: likely high (design)

Owner approval: 2026-12-09 ("go, merge and push when it's ready"), on the design shown in the conversation.
Builds on: `docs/superpowers/specs/2026-12-09-afterhours-forecast-design.md` (the 4:10 PM after-hours forecast, live
since 2026-12-09) and the result layout of 2026-12-09 (each card shows the price its result runs from in its own
column, and a result column headed by that base).

## Intent

The owner asked for a "likely high" on the 4:10 PM after-hours forecast card, like the "Likely high" column on the
+5% Chance page: for each listed stock, the model's middle estimate of how high it gets that evening, so the list
says not only how likely a spike is but roughly how far a typical evening runs. Display only: nothing is ordered,
and an estimate is not a promise of any price.

## The study (local, git-ignored; pre-registered 2026-12-09)

`pipeline/.cache/diag/extended_410_likely_high_study.{py,txt}`. Target y = ln(H / P0), H = the highest five-minute
close from the 4:10 PM bar through the 7:55 PM bar, on each night's out-of-fold top 10 (stocks with a trade from
4:10 PM). M1 = linear median regression (scikit-learn `QuantileRegressor(quantile=0.5, alpha=0, solver="highs")`)
on the 16 M410 inputs plus the M410 logit, standardised, missing inputs filled with the training set's medians,
trained on the training half's top 30 of each night. PASS, thinly:

- P1: M1's mean pinball loss beat both baselines in both folds (fold A 0.02934 vs 0.03027 / 0.03024; fold B 0.02448
  vs 0.02599 / 0.02607).
- P2: pooled d +0.00118, night bootstrap 5th percentile +0.00037.
- P3: reached share 50.0% (A) and 50.6% (B).

Weak spots, said on the card's notes: the estimates are narrow (10th / 50th / 90th percentile about +2.3% / +4.9% /
+8.9% above the 4:10 price); stocks that spike reach it 98% of the time, the rest 39%; same 58 nights the model was
chosen on.

## Goals

- Each stored after-hours row gets `likely_high`: the frozen M1's estimate, a fraction above P0 (0.049 is +4.9%).
- The card shows a **Likely high** column after Chance: the estimate as a percent (`+4.9%`); once the row settles,
  under it `Reached it` (the stored high_change >= likely_high) or `Below it`; `–` when there is no estimate (rows
  built before this change, or a row the model could not estimate).
- The card's record adds how many settled names reached their likely high (same wording style as the +5% Chance
  record), and one note says what the likely high is and its weak spots.

## Non-goals / anti-goals

- No likely high on the Pre-market forecast card (no study for it).
- No change to the chance model, the list, the spike rule, the timing, the result columns or the 20-night check.
- No "target", "sell at" or price-prediction wording; never a promise. Not shown as a price target (percent only,
  as on +5% Chance).
- No retraining at run time: the model is frozen in code, like M410.

## The model, frozen

- Inputs: the 16 M410 inputs (afterhours_model's features, same order) plus the M410 logit
  (`afterhours_model.linear(features)`), infinities treated as missing, missing filled with the training set's
  medians, then standardised with the training set's means and scales.
- Training set: all 58 study nights; on each, the top 30 by the frozen M410 chance (the shipped model's ranks, as in
  the study each fold's own model ranked its half), keeping the stocks with a trade from 4:10 PM; target y as above.
- Fit once with `QuantileRegressor(quantile=0.5, alpha=0, solver="highs")` by a local training script (git-ignored,
  next to `extended_410_train.py`, reading the same cached DATA); the script prints the medians, means, scales,
  coefficients and intercept to paste into the pipeline, and writes a parity fixture (inputs and the expected
  estimate for a sample of training-set rows, including some with missing inputs).
- Live: `likely_high = exp(intercept + coef · z) − 1`, z the standardised inputs. Not clipped (a negative estimate is
  shown as it is).
- Added 2026-12-09, after the first live night (owner's choice): no estimate (a dash) for a stock well outside the
  tested range, when any input, the logit included, lies more than 10% of its range's width beyond the lowest or
  highest value on the 1,605 training stock-days. That night a stock down about 80% by 4:10 PM (the tested days went
  no lower than -53%) got +140%. The note says what the dash means.
- A unit test pins the frozen numbers' shape; a parity test checks the pipeline reproduces the script's estimates
  for the fixture rows to 1e-9.

## Storage

Migration `0029`: `alter table afterhours_forecast add column likely_high numeric;` (nullable; null = no estimate).
The build computes it for every row it stores (the 30 highest chances and the 10 biggest movers). Settling does not
change it. Go-live order: the owner applies 0029 in production first, then the branch is pushed (the new job writes
the column and the page reads it).

## Left to the builder

File layout (a new `afterhours_high` module or inside `afterhours_model`), test names, the record sentence's exact
words (matching +5% Chance's style), and the narrow-screen stacking (follow the card's existing pattern).
