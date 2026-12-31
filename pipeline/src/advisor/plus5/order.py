"""The 9:25 order's model: a stock's pre-market inputs, the fit, and the order its scores give.

The order re-ranks the +5% list's 30 stocks just before the open by the day's high it expects above the open, from the
+5% model's chance, the 100 daily inputs of `advisor.plus5.order_inputs` and the 26 here. The same inputs give each
stock's likely high (`fit_highs`). Training and the 9:25 job share all of them.

A morning is read as the job can read it live: prices from five-minute closes up to 9:25 AM New York time (Alpaca's to
9:10, then Yahoo's), and traded dollars from Alpaca's bars before 9:10, as its free plan answers 15 minutes late.
"""

import json
import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from datetime import time as dtime

import lightgbm as lgb
import numpy as np

from advisor.daytrade.rule import Session
from advisor.flags.alpaca import SipBar
from advisor.models import ET
from advisor.plus5.order_inputs import DAILY

MORNING = ["pm_move", "pm_hi", "pm_lo", "pm_pull", "l_pm_dollars", "pm_x_day", "pm_last30", "pm_at7", "pm_first",
           "pm_late_share", "pm_open_move", "pm_vs_ah", "pm_n", "ah_move", "ah_hi", "ah_lo", "l_ah_dollars",
           "ah_x_day", "ah_n", "aft_move", "aft_x_day", "lt_move", "l_lt_dollars", "lt_n", "lt_share", "lt_x_day"]
INPUTS = ["chance", *DAILY, *MORNING]

BARS_FROM = dtime(12, 0)  # the afternoon before: `aft_*` start here
PRE_START, DOLLAR_CUT, PRICE_CUT = dtime(4, 0), dtime(9, 10), dtime(9, 25)  # bars that start before the cuts
SEVEN, LATE = dtime(7, 0), dtime(8, 15)
BAR = timedelta(minutes=5)
LAST = timedelta(minutes=30)
SPLIT_X = 4.0  # a split's price is over this many times the last close, or under one over it,
JUMP_X = 2.0  # and jumped there overnight: its first pre-market price is this far from the evening's last

PARAMS = {"objective": "regression", "num_leaves": 15, "learning_rate": 0.03, "min_data_in_leaf": 100,
          "feature_fraction": 0.8, "bagging_fraction": 1.0, "bagging_freq": 0, "deterministic": True,
          "force_row_wise": True, "verbose": -1}
SEEDS = (19, 20, 21, 22, 23)
ROUNDS = 300
HIGH_CAP = 50.0  # percent: a day's high counts up to this in the order's score
# The likely highs, by the share of such stocks that stay under each: the middle (half go past it), and what only one in
# ten goes past. On the real highs, never capped.
HIGH_LEVELS = (0.5, 0.9)

Score = Callable[[np.ndarray], np.ndarray]


@dataclass(frozen=True)
class Morning:
    """A stock's MORNING values (NaN where there is none), and its last pre-market price: `price`, `move` from the last
    regular close and `at`, the end of its five minutes, all None when it did not trade. `split`: the price is a
    split's (`is_split`), its move none to rank by. `answered` is False when the session before has no bar: the source
    did not answer for the stock, and nothing can be measured."""

    values: Mapping[str, float]
    answered: bool
    price: float | None = None
    move: float | None = None
    at: datetime | None = None
    split: bool = False


def morning_inputs(
    prev: Session, day: date, bars: Sequence[SipBar], tail: Sequence[tuple[datetime, float]], day_dollars: float,
) -> Morning:
    """One stock's morning of `day`, after the session `prev`. `bars` are Alpaca's five-minute bars from noon of `prev`
    on, `tail` later (start, close) pairs for the prices alone, `day_dollars` the dollars `prev` traded."""
    seen = sorted({b.start.astimezone(ET): b for b in bars}.items())
    regular = [b for t, b in seen if datetime.combine(prev.day, BARS_FROM, tzinfo=ET) <= t < prev.close]
    after = [b for t, b in seen if prev.close <= t and t.date() == prev.day]

    def when(at: dtime) -> datetime:
        return datetime.combine(day, at, tzinfo=ET)

    traded = [(t, b.close * b.volume) for t, b in seen if when(PRE_START) <= t < when(DOLLAR_CUT)]
    opens = {t: b.open for t, b in seen}
    price = {**{t.astimezone(ET): close for t, close in tail}, **{t: b.close for t, b in seen}}
    pre = [(t, price[t]) for t in sorted(price) if when(PRE_START) <= t < when(PRICE_CUT)]

    v = dict.fromkeys(MORNING, math.nan)
    v.update(pm_n=len(traded), ah_n=len(after))
    if not regular:
        return Morning(v, answered=False)
    ref = regular[-1].close

    def dollars(prefix: str, total: float) -> None:
        v[f"l_{prefix}_dollars"], v[f"{prefix}_x_day"] = math.log1p(total), total / day_dollars

    v.update(aft_move=_change(ref, regular[0].open), aft_x_day=_dollars(regular) / day_dollars)
    if after:
        closes = [b.close for b in after]
        v.update(ah_move=closes[-1] / ref - 1, ah_hi=max(closes) / ref - 1, ah_lo=min(closes) / ref - 1)
        dollars("ah", _dollars(after))
    if not pre:
        return Morning(v, answered=True)
    closes = [c for _, c in pre]
    first, last = pre[0], pre[-1]
    opened, evening = opens.get(first[0]) or first[1], after[-1].close if after else ref
    total = sum(x for _, x in traded)
    late = [x for t, x in traded if t >= when(LATE)]
    v.update(
        pm_move=last[1] / ref - 1, pm_hi=max(closes) / ref - 1, pm_lo=min(closes) / ref - 1,
        pm_pull=last[1] / max(closes) - 1, pm_last30=_change(last[1], _before(pre, when(PRICE_CUT) - LAST)),
        pm_at7=_change(_before(pre, when(SEVEN)), ref), pm_first=(first[0] - when(PRE_START)).total_seconds() / 60,
        pm_late_share=_share(sum(x for t, x in traded if t >= when(SEVEN)), total),
        pm_open_move=_change(opened, ref), pm_vs_ah=last[1] / evening - 1,
        lt_move=_change(last[1], _before(pre, when(LATE))), lt_n=len(late), lt_share=_share(sum(late), total))
    dollars("pm", total)
    dollars("lt", sum(late))
    return Morning(v, answered=True, price=last[1], move=v["pm_move"], at=last[0] + BAR,
                   split=is_split(last[1] / ref, opened / evening))


def _before(prices: Sequence[tuple[datetime, float]], cut: datetime) -> float | None:
    """The last price of a bar that starts before `cut`; None without one."""
    return next((close for t, close in reversed(prices) if t < cut), None)


def _change(price: float | None, base: float | None) -> float:
    return price / base - 1 if price is not None and base else math.nan


def _share(part: float, total: float) -> float:
    return part / total if total > 0 else 0.0


def _dollars(bars: Sequence[SipBar]) -> float:
    return sum(b.close * b.volume for b in bars)


def is_split(now: float, overnight: float) -> bool:
    """True for a split the raw prices do not adjust for, never a move to rank by. `now` is the pre-market price over
    the last close, `overnight` the first pre-market price over the evening's last. A split's price is far from the
    close and got there in one jump overnight (3.5 to 50 times, on the 29 recorded among the past mornings' 40 stocks);
    a stock that ran past four times opened near the evening's last price (0.5 to 1.2 times) and traded its way up."""
    return not 1 / SPLIT_X <= now <= SPLIT_X and not 1 / JUMP_X <= overnight <= JUMP_X


def fit(x: np.ndarray, high_pct: np.ndarray, rounds: int = ROUNDS) -> str:
    """Five models of the day's high above the open (percent, 0 to HIGH_CAP), one per seed, as a JSON list of
    LightGBM's own texts. `x` holds INPUTS, in order."""
    return json.dumps(_five(x, np.clip(np.asarray(high_pct, dtype=float), 0.0, HIGH_CAP), rounds))


def load(text: str) -> Score:
    """The scorer of a `fit` text: the mean of its models' predictions."""
    return _mean(json.loads(text))


def fit_highs(x: np.ndarray, high_pct: np.ndarray, rounds: int = ROUNDS) -> str:
    """The likely-high models: five for each of HIGH_LEVELS, fitted as the order's but to that level of the day's high
    above the open (percent, not capped), as a JSON object of LightGBM's own texts by level."""
    y = np.asarray(high_pct, dtype=float)
    return json.dumps({str(level): _five(x, y, rounds, objective="quantile", alpha=level) for level in HIGH_LEVELS})


def load_highs(text: str) -> Score:
    """The likely highs of a `fit_highs` text: a column for each of HIGH_LEVELS, in percent above the open, never under
    0 and never under the level before."""
    models = json.loads(text)
    levels = [_mean(models[str(level)]) for level in HIGH_LEVELS]
    return lambda x: np.maximum.accumulate(np.maximum([level(x) for level in levels], 0.0), axis=0).T


def _five(x: np.ndarray, y: np.ndarray, rounds: int, **objective: str | float) -> list[str]:
    texts = []
    for seed in SEEDS:
        data = lgb.Dataset(np.asarray(x, dtype=np.float32), label=y, feature_name=INPUTS)
        texts.append(lgb.train({**PARAMS, **objective, "seed": seed}, data, num_boost_round=rounds).model_to_string())
    return texts


def _mean(texts: Sequence[str]) -> Score:
    models = [lgb.Booster(model_str=one) for one in texts]
    return lambda x: np.mean([m.predict(np.asarray(x, dtype=np.float32)) for m in models], axis=0)


def ranked(model_ranks: Sequence[int], scores: Sequence[float], splits: Sequence[bool]) -> list[int]:
    """The rows' positions, best first: by score, ties by model rank, a split after all the others."""
    return sorted(range(len(scores)), key=lambda i: (splits[i], -scores[i], model_ranks[i]))
