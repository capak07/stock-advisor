"""The 9:25 order's daily inputs, as of a session D's close: shared by its training and the pre-open run.

A hundred numbers a stock: the +5% model's 19 features, 56 more from the stock's own bars (STOCK), 15 about how all
the stocks in the +5% universe did on D and the weeks before it (MARKET), the list day's weekday, and where 9 of the
stock's numbers place it among D's candidates. No input reads back more than 251 of a stock's bars: the pre-open run
loads 400 calendar days and training eight years, and both must give the same numbers. One exception: `in_universe`
reads the price of the day in training and the split-adjusted price in the pre-open run, so a stock that reverse split
in the last 20 sessions can count on other days in MARKET's means (up to 5% off, the same for the day's 30). A value that cannot be computed is
NaN, never infinite, except a count of bars or days since something, which stops at its cap: LightGBM reads a missing
value as 0 where training saw none missing, and 0 would say "today".
"""

from collections.abc import Iterable, Mapping, Sequence
from datetime import date

import numpy as np
import pandas as pd

from advisor.plus5.features import FEATURES, TARGET, _log_positive, _ratio, in_universe
from advisor.runners.rule import Series, _close_pos
from advisor.schedule import previous_sessions

STOCK = [
    "ret_2", "ret_3", "ret_10", "ret_60", "ret_120", "ret_250", "dist_hi250", "dist_lo20", "dist_lo250", "volat_5",
    "volat_60", "range_5", "range_20", "range_60", "range_x20", "vol_x250", "log_dvol_20", "dvol_x20", "touch5_5",
    "touch5_60", "touch10_20", "touch20_20", "touch10_60", "up_open_5", "up_open_60", "up_open_max20", "up_open_0",
    "down_open_0", "oc_0", "oc_5", "gap_20", "gap_abs_20", "gap_up5_20", "wick_up", "wick_dn", "open_pos", "up_days_5",
    "streak", "since_runner", "since_up30", "max_r1_5", "max_r1_20", "max_r1_60", "min_r1_20", "since_hi250", "age",
    "rsplit_days", "ret_1_l1", "ret_1_l2", "vol_x50_l1", "close_pos_l1", "up_open_l1", "range_l1", "px_x20", "px_x50",
    "px_x200",
]
_MARKET_DAY = ["mkt_n", "mkt_t5", "mkt_t20", "mkt_upo", "mkt_r1", "mkt_runner", "mkt_oc"]
_MARKET_MEANS = ["mkt_t5", "mkt_t20", "mkt_upo", "mkt_runner"]  # each also as its mean over 5 and 20 sessions
MARKET = [*_MARKET_DAY, *(f"{name}_{n}" for name in _MARKET_MEANS for n in (5, 20))]
RANKED = ["ret_1", "vol_x50", "range_pct", "touch5_20", "log_dollar_vol", "up_open_20", "volat_20", "ret_5",
          "up_open_0"]
EXTRA = [*STOCK, *MARKET, "dow", *(f"rk_{name}" for name in RANKED)]
DAILY = [*FEATURES, *EXTRA]

YEAR = 250  # bars
RUNNER_CAP = 200  # a runner's own test reads the 50 bars before it, so 200 bars back is as far as YEAR bars show
RSPLIT_CAP = 400  # calendar days
MARKET_SESSIONS = 20


def _since(flag: np.ndarray, cap: int) -> np.ndarray:
    """Bars since the last True at or before each bar (0 = this bar), at most `cap`; `cap` with none."""
    at = np.arange(len(flag))
    last = np.maximum.accumulate(np.where(flag, at, -1))
    return np.minimum(np.where(last >= 0, at - last, cap), cap).astype(float)


def _since_high(high: np.ndarray, window: int, min_bars: int) -> np.ndarray:
    """Bars since the highest high of the last `window` bars (the latest of equals); `window` under `min_bars` bars."""
    n = len(high)
    padded = np.concatenate([np.full(window - 1, -np.inf), np.where(np.isnan(high), -np.inf, high)])
    windows = np.lib.stride_tricks.sliding_window_view(padded, window)
    since = np.argmax(windows[:, ::-1], axis=1).astype(float)  # reversed, the first highest is the latest
    since[:min(n, min_bars - 1)] = window
    return since


def _since_split(days: Sequence[date], reverse_splits: Sequence[date]) -> np.ndarray:
    """Calendar days since the last reverse split on or before each bar, at most RSPLIT_CAP; RSPLIT_CAP with none."""
    if not reverse_splits:
        return np.full(len(days), float(RSPLIT_CAP))
    bars, splits = np.array(days, dtype="datetime64[D]"), np.array(reverse_splits, dtype="datetime64[D]")
    k = np.searchsorted(splits, bars, side="right") - 1
    ago = (bars - splits[np.maximum(k, 0)]).astype(float)
    return np.minimum(np.where(k >= 0, ago, RSPLIT_CAP), RSPLIT_CAP)


def reverse_split_days(events: Iterable[tuple[date, float]]) -> list[date]:
    """The days of the reverse splits (a ratio under 1) among a stock's (day, ratio) split events, oldest first."""
    return sorted(day for day, ratio in events if 0 < ratio < 1)


def up_open(s: Series) -> pd.Series:
    """Each bar's high above its open; missing on a bar with a zero price."""
    o, h, lo, c = (pd.Series(x, dtype=float) for x in (s.open, s.high, s.low, s.close))
    return (h / o - 1).where((o > 0) & (h > 0) & (lo > 0) & (c > 0))


def stock_inputs(s: Series, reverse_splits: Sequence[date]) -> dict[str, np.ndarray]:
    """One float32 array per name in STOCK, one value per bar, as of each bar's close. `reverse_splits`: the days of
    the stock's reverse splits, oldest first; none known counts as none."""
    c, o, h, lo, v = (pd.Series(x, dtype=float) for x in (s.close, s.open, s.high, s.low, s.volume))
    n = len(c)
    with np.errstate(all="ignore"):
        r1 = _ratio(c, c.shift(1)) - 1
        ok = (o > 0) & (h > 0) & (lo > 0) & (c > 0)
        up, oc = up_open(s), (c / o - 1).where(ok)
        spread = _ratio(h, lo) - 1
        avg50 = v.rolling(50).mean().shift(1)
        dollars = c * v
        gap = _ratio(o, c.shift(1)) - 1

        def touch(multiple: float) -> pd.Series:
            return (h >= multiple * o).astype(float).where(ok)

        t5, t10, t20 = touch(TARGET), touch(1.10), touch(1.20)
        sign = pd.Series(np.sign(r1.fillna(0.0).to_numpy()))
        same = (sign != sign.shift()).cumsum()
        hi_250 = h.rolling(YEAR, min_periods=60).max()
        span = (h - lo).to_numpy()
        out = {
            "ret_2": _ratio(c, c.shift(2)) - 1, "ret_3": _ratio(c, c.shift(3)) - 1, "ret_10": _ratio(c, c.shift(10)) - 1,
            "ret_60": _ratio(c, c.shift(60)) - 1, "ret_120": _ratio(c, c.shift(120)) - 1,
            "ret_250": _ratio(c, c.shift(YEAR)) - 1,
            "dist_hi250": _ratio(c, hi_250) - 1, "dist_lo20": _ratio(c, lo.rolling(20).min()) - 1,
            "dist_lo250": _ratio(c, lo.rolling(YEAR, min_periods=60).min()) - 1,
            "volat_5": r1.rolling(5).std(), "volat_60": r1.rolling(60).std(),
            "range_5": spread.rolling(5).mean(), "range_20": spread.rolling(20).mean(),
            "range_60": spread.rolling(60).mean(), "range_x20": _ratio(spread, spread.rolling(20).mean().shift(1)),
            "vol_x250": _ratio(v, v.rolling(YEAR, min_periods=60).mean().shift(1)),
            "log_dvol_20": _log_positive(dollars.rolling(20).mean().to_numpy()),
            "dvol_x20": _ratio(dollars, dollars.rolling(20).mean().shift(1)),
            "touch5_5": t5.rolling(5).mean(), "touch5_60": t5.rolling(60).mean(),
            "touch10_20": t10.rolling(20).mean(), "touch20_20": t20.rolling(20).mean(),
            "touch10_60": t10.rolling(60).mean(),
            "up_open_5": up.rolling(5).mean(), "up_open_60": up.rolling(60).mean(),
            "up_open_max20": up.rolling(20, min_periods=5).max(),
            "up_open_0": up, "down_open_0": (lo / o - 1).where(ok), "oc_0": oc, "oc_5": oc.rolling(5).mean(),
            "gap_20": gap.rolling(20).mean(), "gap_abs_20": gap.abs().rolling(20).mean(),
            "gap_up5_20": (gap >= 0.05).astype(float).rolling(20, min_periods=1).sum(),
            "wick_up": _ratio(h - c, c), "wick_dn": _ratio(c - lo, c),
            "open_pos": np.divide((o - lo).to_numpy(), span, out=np.full(n, 0.5), where=span > 0),
            "up_days_5": (r1 > 0).astype(float).rolling(5).sum(),
            "streak": sign * (sign.groupby(same).cumcount() + 1),  # +3: a third close up in a row, -2: a second down
            "since_runner": _since(((avg50 > 0) & (v >= 10 * avg50) & (r1 >= 0.30)).to_numpy(), RUNNER_CAP),
            "since_up30": _since((r1 >= 0.30).to_numpy(), YEAR),
            "max_r1_5": r1.rolling(5).max(), "max_r1_20": r1.rolling(20).max(), "max_r1_60": r1.rolling(60).max(),
            "min_r1_20": r1.rolling(20).min(),
            "since_hi250": _since_high(h.to_numpy(), YEAR, 60),
            "age": np.minimum(np.arange(n), YEAR), "rsplit_days": _since_split(s.days, reverse_splits),
            "ret_1_l1": r1.shift(1), "ret_1_l2": r1.shift(2), "vol_x50_l1": _ratio(v, avg50).shift(1),
            "close_pos_l1": pd.Series(_close_pos(s.high, s.low, s.close)).shift(1), "up_open_l1": up.shift(1),
            "range_l1": spread.shift(1),
            "px_x20": _ratio(c, c.rolling(20).mean()) - 1, "px_x50": _ratio(c, c.rolling(50).mean()) - 1,
            "px_x200": _ratio(c, c.rolling(200, min_periods=100).mean()) - 1,
        }
    return {name: np.asarray(out[name], dtype=np.float32) for name in STOCK}


def market_days(series: Mapping[str, Series], sessions: Sequence[date]) -> pd.DataFrame:
    """MARKET for each of `sessions` (consecutive market days) with a bar in the +5% universe, indexed by its position:
    how many stocks, the share that reached +5% and +20% over the open, their mean high and close over it, their
    middle change, the share of runners, and 5- and 20-session means of four of them (from 1 and 5 sessions on)."""
    sess = np.array(sessions, dtype="datetime64[D]")
    parts = []
    for s in series.values():
        days = np.array(s.days, dtype="datetime64[D]")
        at = np.searchsorted(sess, days)
        known = at < len(sess)
        known[known] = sess[at[known]] == days[known]
        o, h, c, v = (np.asarray(x, dtype=float) for x in (s.open, s.high, s.close, s.volume))
        k = np.flatnonzero(in_universe(s) & known & (o > 0))
        if not len(k):
            continue
        with np.errstate(all="ignore"):
            r1 = np.r_[np.nan, c[1:] / c[:-1] - 1]
            avg50 = pd.Series(v).rolling(50).mean().shift(1).to_numpy()
            runner = (avg50 > 0) & (v >= 10 * avg50) & (r1 >= 0.30)
            parts.append(pd.DataFrame({
                "session": at[k], "t5": (h >= TARGET * o)[k].astype(float), "t20": (h >= 1.20 * o)[k].astype(float),
                "upo": h[k] / o[k] - 1, "r1": r1[k], "runner": runner[k].astype(float), "oc": c[k] / o[k] - 1}))
    if not parts:
        return pd.DataFrame(columns=MARKET, dtype=float)
    out = pd.concat(parts, ignore_index=True).groupby("session").agg(
        mkt_n=("t5", "size"), mkt_t5=("t5", "mean"), mkt_t20=("t20", "mean"), mkt_upo=("upo", "mean"),
        mkt_r1=("r1", "median"), mkt_runner=("runner", "mean"), mkt_oc=("oc", "mean")).sort_index().astype(float)
    for name in _MARKET_MEANS:
        out[f"{name}_5"] = out[name].rolling(5, min_periods=1).mean()
        out[f"{name}_20"] = out[name].rolling(MARKET_SESSIONS, min_periods=5).mean()
    return out[MARKET]


def day_ranks(rows: pd.DataFrame) -> pd.DataFrame:
    """rk_*: where each row's RANKED values place it among its `session`'s rows, as the share at or below it."""
    return rows.groupby("session")[RANKED].rank(pct=True).add_prefix("rk_")


def pool_inputs(
    series: Mapping[str, Series], candidates: Sequence[str], x: np.ndarray, names: Sequence[str],
    pool: Sequence[str], d: date, today: date, splits: Mapping[str, Sequence[tuple[date, float]]],
) -> dict[str, dict[str, float | None]]:
    """DAILY for each `pool` stock as of session `d`, for the list day `today`; None where there is no value.

    `candidates` are D's stocks in the +5% universe, `x` their features in `names` order. `series` holds the
    universe's bars up to D, `splits` the known split events of the pool; a stock without any counts as never split.
    """
    frame = pd.DataFrame(x, columns=list(names)).assign(
        session=0, up_open_0=[float(up_open(series[symbol]).iloc[-1]) for symbol in candidates])
    ranks = day_ranks(frame)
    market = market_days(series, previous_sessions(d, MARKET_SESSIONS))
    today_market = market.iloc[-1].to_dict() if len(market) else dict.fromkeys(MARKET, np.nan)
    place = {symbol: k for k, symbol in enumerate(candidates)}
    out = {}
    for symbol in pool:
        k = place[symbol]
        own = stock_inputs(series[symbol], reverse_split_days(splits.get(symbol, ())))
        values = {**frame.iloc[k].to_dict(), **{name: own[name][-1] for name in STOCK}, **today_market,
                  "dow": today.weekday(), **ranks.iloc[k].to_dict()}
        out[symbol] = {name: _stored(values[name]) for name in DAILY}
    return out


def _stored(value: float) -> float | None:
    """The value as the model reads it (float32, 9 digits give it back exactly); None when missing."""
    value = np.float32(value)
    return float(f"{value:.9g}") if np.isfinite(value) else None
