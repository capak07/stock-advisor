from datetime import date

import numpy as np
import pandas as pd
import pytest

from advisor.plus5 import live
from advisor.plus5 import model as m
from advisor.plus5.features import FEATURES, HIT_PCT
from advisor.plus5.model import (
    HIGH_PARAMS,
    PARAMS,
    TOPS,
    likely_high,
    train,
    train_high,
    training_rows,
    walk_forward,
)
from advisor.runners.backtest import cutoff_of
from advisor.runners.rule import Series

SESSIONS = [date(2026, 1, 5), date(2026, 1, 6), date(2026, 1, 7)]
SESSIONS_2019_2022 = [d.date() for d in pd.bdate_range("2019-01-01", "2022-12-31")]


def bars(days, opens, highs, lows, closes, volumes) -> Series:
    c = np.asarray(closes, dtype=float)
    return Series(days=tuple(days), open=np.asarray(opens, dtype=float), high=np.asarray(highs, dtype=float),
                  low=np.asarray(lows, dtype=float), close=c, volume=np.asarray(volumes, dtype=float),
                  raw_close=c.copy())


def two_day_series(next_open: float, next_high: float, next_close: float, day_close: float = 2.0) -> Series:
    """D: a $2 stock trading $2M (in the universe); E: the next session as given."""
    return bars(SESSIONS[:2], opens=[2.0, next_open], highs=[2.0, next_high],
                lows=[2.0, min(next_open, next_close)], closes=[day_close, next_close], volumes=[1e6, 1e6])


def series_with_a_missing_session() -> Series:
    return bars([SESSIONS[0], SESSIONS[2]], opens=[2.0, 2.0], highs=[2.0, 2.2], lows=[2.0, 1.9],
                closes=[2.0, 2.0], volumes=[1e6, 1e6])


def series_whose_next_bar_is_a_split() -> Series:
    """E opens at more than twice D's close on a tenth of the usual volume: a suspected unrecorded split."""
    return bars(SESSIONS[:2], opens=[2.0, 4.5], highs=[2.0, 4.8], lows=[2.0, 4.4], closes=[2.0, 4.6],
                volumes=[1e6, 1e5])


def synthetic_rows(years: tuple[int, ...], per_day: int, seed: int) -> pd.DataFrame:
    """training_rows-shaped rows: label = f0 > 0.5 with noise, high_pct = 4 + 6 * f0 with noise."""
    rng = np.random.default_rng(seed)
    idx = [k for k, d in enumerate(SESSIONS_2019_2022) if d.year in years]
    session = np.repeat(np.asarray(idx), per_day)
    n = len(session)
    x = rng.uniform(0, 1, (n, len(FEATURES))).astype(np.float32)
    f0 = x[:, 0].astype(float)
    label = (f0 + rng.normal(0, 0.1, n) > 0.5).astype(np.int8)
    out = pd.DataFrame(x, columns=FEATURES)
    out.insert(0, "symbol", [f"S{k:02d}" for k in range(per_day)] * len(idx))
    out.insert(1, "day", np.asarray(SESSIONS_2019_2022, dtype=object)[session])
    out.insert(2, "session", session)
    out["label"] = label
    out["result_pct"] = np.where(label == 1, 5.0, rng.normal(-8, 3, n))
    out["high_pct"] = 4 + 6 * f0 + rng.normal(0, 1, n)
    out["spread_pct"] = rng.uniform(0.5, 2.0, n)
    return out


def n_test_days(rows: pd.DataFrame, first_year: int = 2021) -> int:
    return int(rows.loc[[d.year >= first_year for d in rows["day"]], "session"].nunique())


def test_a_row_needs_the_next_session_and_labels_its_high_against_its_open():
    rows = training_rows({"AAA": two_day_series(next_open=2.0, next_high=2.1, next_close=1.9)}, SESSIONS)
    [row] = rows.to_dict("records")
    assert row["label"] == 1 and row["result_pct"] == 5.0  # exactly, as the live stage settles a hit
    assert row["symbol"] == "AAA" and row["day"] == SESSIONS[0] and row["session"] == 0
    assert row["high_pct"] == pytest.approx(5.0)


def test_training_and_the_live_stage_share_one_hit_result():
    assert HIT_PCT == 5.0 and m.HIT_PCT is HIT_PCT and live.HIT_PCT is HIT_PCT


def test_a_miss_records_the_close_against_the_open():
    rows = training_rows({"AAA": two_day_series(next_open=2.0, next_high=2.09, next_close=1.8)}, SESSIONS)
    assert rows["label"].tolist() == [0] and rows["result_pct"].tolist() == pytest.approx([-10.0])
    assert rows["high_pct"].tolist() == pytest.approx([4.5])


def test_a_gap_in_sessions_or_a_split_suspect_next_bar_is_not_a_row():
    assert training_rows({"AAA": series_with_a_missing_session()}, SESSIONS).empty
    assert training_rows({"AAA": series_whose_next_bar_is_a_split()}, SESSIONS).empty


def test_a_day_outside_the_universe_or_a_next_bar_without_an_open_is_not_a_row():
    assert training_rows({"AAA": two_day_series(2.0, 2.1, 1.9, day_close=6.0)}, SESSIONS).empty
    assert training_rows({"AAA": two_day_series(0.0, 2.1, 1.9)}, SESSIONS).empty


def test_rows_hold_the_features_the_label_the_result_and_the_spread_in_order():
    rows = training_rows({"BBB": two_day_series(2.0, 2.1, 1.9), "AAA": two_day_series(2.0, 2.0, 1.9)}, SESSIONS)
    assert list(rows.columns) == ["symbol", "day", "session", *FEATURES, "label", "result_pct", "high_pct",
                                  "spread_pct"]
    assert rows["symbol"].tolist() == ["BBB", "AAA"] and rows["label"].dtype == np.int8
    assert all(rows[f].dtype == np.float32 for f in FEATURES)
    assert rows["spread_pct"].tolist() == pytest.approx([1.0, 1.0])  # the spread floor: no earlier pairs


def test_params_are_the_global_constraints_and_the_high_model_is_the_median():
    assert PARAMS == {"objective": "binary", "num_leaves": 31, "learning_rate": 0.05, "min_data_in_leaf": 200,
                      "feature_fraction": 0.8, "bagging_fraction": 1.0, "bagging_freq": 0, "seed": 19,
                      "deterministic": True, "force_row_wise": True, "verbose": -1}
    assert HIGH_PARAMS == {**PARAMS, "objective": "quantile", "alpha": 0.5}
    assert m.ROUNDS == 300 and m.FIRST_TEST_YEAR == 2021 and TOPS == (1, 3, 5, 10)


def test_training_is_deterministic():
    rows = synthetic_rows(years=(2019,), per_day=12, seed=7)
    assert train(rows, rounds=5).model_to_string() == train(rows, rounds=5).model_to_string()
    assert train_high(rows, rounds=5).model_to_string() == train_high(rows, rounds=5).model_to_string()


def test_walk_forward_trains_only_on_earlier_years_and_pools_the_top_k():
    rows = synthetic_rows(years=(2019, 2020, 2021, 2022), per_day=12, seed=19)   # feature f0 predicts the label
    got = walk_forward(rows, SESSIONS_2019_2022, rounds=5)
    assert got["from"].startswith("2021") and set(got["top"]) == {"1", "3", "5", "10"}
    assert got["to"] == "2022-12-30" and got["cutoff"] == cutoff_of(SESSIONS_2019_2022).isoformat()
    assert got["top"]["3"]["picks"] == 3 * n_test_days(rows)
    assert got["top"]["1"]["reached"] > got["top"]["10"]["reached"]   # the informative feature ranks first
    assert 0 <= got["top"]["3"]["reached_mid"] <= 1 and got["top"]["3"]["avg_mid_pct"] >= 0


def test_walk_forward_cuts_training_at_the_next_session_before_the_test_year(monkeypatch):
    rows = synthetic_rows(years=(2020, 2021, 2022), per_day=12, seed=3)
    seen = []

    class Flat:
        def predict(self, x):
            return np.zeros(len(x))

    def fake(rows_in, rounds=m.ROUNDS):
        seen.append(rows_in)
        return Flat()

    monkeypatch.setattr(m, "train", fake)
    monkeypatch.setattr(m, "train_high", fake)
    walk_forward(rows, SESSIONS_2019_2022, rounds=5)
    first_2021 = next(k for k, d in enumerate(SESSIONS_2019_2022) if d.year == 2021)
    first_2022 = next(k for k, d in enumerate(SESSIONS_2019_2022) if d.year == 2022)
    assert len(seen) == 4  # two test years, both models each
    assert (seen[0]["session"] + 1 < first_2021).all() and seen[0]["session"].max() == first_2021 - 2
    assert (seen[2]["session"] + 1 < first_2022).all() and seen[2]["session"].max() == first_2022 - 2


def test_walk_forward_ranks_ties_by_symbol_and_scores_the_picks(monkeypatch):
    rows = synthetic_rows(years=(2020, 2021), per_day=12, seed=5)

    class Flat:
        def predict(self, x):
            return np.full(len(x), 2.0)

    monkeypatch.setattr(m, "train", lambda r, rounds=m.ROUNDS: Flat())
    monkeypatch.setattr(m, "train_high", lambda r, rounds=m.ROUNDS: Flat())
    got = walk_forward(rows, SESSIONS_2019_2022, rounds=5)
    in_2021 = np.array([d.year == 2021 for d in rows["day"]])
    picks = rows[in_2021 & rows["symbol"].isin(["S00", "S01", "S02"]).to_numpy()]
    t3 = got["top"]["3"]
    assert t3["picks"] == len(picks)
    assert t3["reached"] == pytest.approx(picks["label"].mean())
    assert t3["avg_gross_pct"] == pytest.approx(picks["result_pct"].mean())
    assert t3["avg_net_pct"] == pytest.approx((picks["result_pct"] - picks["spread_pct"]).mean())
    assert t3["miss_avg_pct"] == pytest.approx(picks.loc[picks["label"] == 0, "result_pct"].mean())
    assert t3["avg_mid_pct"] == pytest.approx(2.0)
    assert t3["reached_mid"] == pytest.approx((picks["high_pct"] >= 2.0).mean())
    cut = cutoff_of(SESSIONS_2019_2022)
    older = picks[[d < cut for d in picks["day"]]]
    newer = picks[[d >= cut for d in picks["day"]]]
    assert t3["reached_older"] == pytest.approx(older["label"].mean())
    assert t3["reached_newer"] == pytest.approx(newer["label"].mean())


def test_the_high_model_learns_the_median_high():
    rows = synthetic_rows(years=(2019, 2020), per_day=12, seed=19)   # high_pct = 4 + 6 * f0 with noise
    got = likely_high(train_high(rows, rounds=50).predict(rows[FEATURES].to_numpy(np.float32)))
    assert (got >= 0).all() and abs(np.median(got) - rows["high_pct"].median()) < 1.0


def test_likely_high_is_floored_at_zero():
    assert likely_high(np.array([-1.5, 0.0, 3.2])).tolist() == [0.0, 0.0, 3.2]
