"""The weekly out-of-sample check of the avoid rule (spec 2026-11-29, "The weekly check").

The screener's recipe walks forward over the training folds: each fold's forest trains on rows whose
target ended before the fold and scores every row in it. The flag is applied as a live run applies
it (enter in the bottom 5%, stay until the bottom tenth, a missing sample day resets), and the
flagged stocks are measured against all stocks day by day. The rule is on only while they trail.

The check's sample days are about ten sessions apart, while live runs twice a day, so the check's
flagged set is a little wider than live's and its numbers a little weaker.
"""

import math
from collections.abc import Mapping, Sequence

import numpy as np
import pandas as pd

from advisor.model.dataset import MarketData
from advisor.model.train import (
    Fold,
    TrainConfig,
    _garch_column,
    fit_screener,
    fold_garch,
    screener_garch_horizon,
    screener_recipe,
    training_rows,
)
from advisor.screen_rank import flagged

MEASURE_HORIZONS = (21, 63)
MIN_DAYS = 30
MAX_REL = -0.01
MIN_FOLDS_BELOW = 3
TARGETS = [f"y_{h}" for h in MEASURE_HORIZONS]
COLUMNS = ["day", "symbol", "fold", "pct", *TARGETS]


def screener_scores(data: MarketData, folds: Sequence[Fold], config: TrainConfig, garch: bool) -> pd.DataFrame:
    """Each fold's rows scored by a screener trained before it, and each score's percentile within
    its day (as a live run ranks). Every row in the fold is scored, whether or not its target is known."""
    features, horizon = screener_recipe(data, config.horizons, garch)
    rows = data.rows
    parts = []
    for k, fold in enumerate(folds):
        train = training_rows(rows, data.calendar, horizon, fold.start)
        test = rows[(rows["day"] >= fold.start) & (rows["day"] < fold.end)]
        if train.empty or test.empty:
            continue
        if garch:
            _, vols = fold_garch(data, fold.start, config.horizons)
            at = screener_garch_horizon(config.horizons)
            train = train.assign(garch_vol=_garch_column(vols, train, at))
            test = test.assign(garch_vol=_garch_column(vols, test, at))
        screener = fit_screener(train, features, horizon, config.params)
        score = pd.Series(screener.predict(test[features]), index=test.index)
        pct = score.groupby(test["day"]).rank(method="average", pct=True)
        parts.append(test[["day", "symbol"]].assign(fold=k, pct=pct).join(test[TARGETS]))
    if not parts:
        return pd.DataFrame(columns=COLUMNS)
    return pd.concat(parts, ignore_index=True)[COLUMNS]


def flags_along_days(scores: pd.DataFrame) -> pd.Series:
    """Each row's avoid flag, walking each symbol's rows in day order. A symbol keeps its flag from the
    previous sample day (the sorted distinct days of `scores`); one not scored on that day starts fresh."""
    days = pd.Index(np.sort(scores["day"].unique()))
    position = days.get_indexer(scores["day"])
    codes, _ = pd.factorize(scores["symbol"])
    pct = scores["pct"].to_numpy(dtype=float)
    out = np.zeros(len(scores), dtype=bool)
    last_code, last_position, was = -1, -2, False
    for i in np.lexsort((position, codes)):
        follows = codes[i] == last_code and position[i] == last_position + 1
        out[i] = flagged(pct[i], was and follows)
        last_code, last_position, was = codes[i], position[i], out[i]
    return pd.Series(out, index=scores.index)


def _plain(value: float) -> float | None:
    return None if value is None or math.isnan(value) else float(value)


def _relative(scores: pd.DataFrame, flags: pd.Series, horizon: int) -> pd.Series:
    """Per sample day with a flagged stock whose target is known: the flagged stocks' mean target minus
    the mean of every stock's known target that day."""
    target = scores[f"y_{horizon}"]
    known = target.notna()
    everyone = target[known].groupby(scores.loc[known, "day"]).mean()
    chosen = known & flags
    picked = target[chosen].groupby(scores.loc[chosen, "day"]).mean()
    return picked - everyone.reindex(picked.index)


def measure(scores: pd.DataFrame, flags: pd.Series, folds: int) -> dict:
    """The flagged stocks against all stocks, day by day; plain numbers, None where nothing was measured."""
    horizon, longer = MEASURE_HORIZONS
    flags = flags.astype(bool)
    rel = _relative(scores, flags, horizon)
    rel_longer = _relative(scores, flags, longer)
    fold_of = scores.groupby("day")["fold"].first()
    by_fold = rel.groupby(fold_of.reindex(rel.index)).mean()
    target = scores[f"y_{horizon}"]
    known = target.notna()
    beat = target > 0
    return {
        "horizon": horizon,
        "days": len(rel),
        "flagged_share": _plain(flags[known].mean()) if known.any() else None,
        f"rel_{horizon}": _plain(rel.mean()) if len(rel) else None,
        f"rel_{longer}": _plain(rel_longer.mean()) if len(rel_longer) else None,
        f"folds_{horizon}": [_plain(by_fold[k]) if k in by_fold.index else None for k in range(folds)],
        f"beat_{horizon}": _plain(beat[known & flags].mean()) if (known & flags).any() else None,
        f"beat_all_{horizon}": _plain(beat[known].mean()) if known.any() else None,
    }


def decide(stats: Mapping) -> tuple[bool, str]:
    """On or off, with the first failing reason, or the reason it is on."""
    h = stats["horizon"]
    rel, by_fold = stats[f"rel_{h}"], stats[f"folds_{h}"]
    if stats["days"] < MIN_DAYS:
        return False, f"only {stats['days']} sample days with flagged stocks (needs {MIN_DAYS})"
    if rel > MAX_REL:  # a day with a flagged stock has a measure, so 30 days have one
        return False, f"flagged stocks did {rel:+.1%} against the average over {h} sessions (needs {MAX_REL:.1%} or lower)"
    below, n = sum(1 for r in by_fold if r is not None and r < 0), len(by_fold)
    if below < MIN_FOLDS_BELOW:
        return False, f"flagged stocks were below the average in only {below} of {n} test periods (needs {MIN_FOLDS_BELOW})"
    return True, f"flagged stocks trailed the average by {-rel:.1%} over {h} sessions, below it in {below} of {n} test periods"


def run_check(
    data: MarketData, folds: Sequence[Fold], config: TrainConfig, garch: bool
) -> tuple[bool, str, dict]:
    """The weekly check: the walk-forward scores, the flags along them, the measure and the decision."""
    scores = screener_scores(data, folds, config, garch)
    stats = measure(scores, flags_along_days(scores), len(folds))
    enabled, reason = decide(stats)
    return enabled, reason, stats
