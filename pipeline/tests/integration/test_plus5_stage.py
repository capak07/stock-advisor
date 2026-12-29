import threading
import time
from datetime import UTC, date, datetime, timedelta

import httpx
import lightgbm as lgb
import numpy as np
import pytest

from advisor.models import ET, DailyBar
from advisor.plus5 import live, news, short
from advisor.plus5.features import FEATURES, features
from advisor.plus5.live import plus5_stage
from advisor.plus5.order_inputs import DAILY
from advisor.premarket import Quote
from advisor.runners.rule import series_of
from advisor.store import repo
from fakes import info

NOW = datetime(2026, 12, 1, 13, 20, tzinfo=UTC)  # Tuesday 8:20 a.m. in New York: D is Mon 2026-11-30
D = date(2026, 11, 30)
TODAY = date(2026, 12, 1)
# The biggest one-day gain ranks first; a fall scores 0, since a stored chance is between 0 and 1.
BY_RET_1 = lambda x: np.clip(x[:, FEATURES.index("ret_1")], 0, 1)  # noqa: E731
SHORT_HEADER = "Date|Symbol|ShortVolume|ShortExemptVolume|TotalVolume|Market"


def client_of(handler) -> httpx.Client:
    return httpx.Client(transport=httpx.MockTransport(handler))


@pytest.fixture(autouse=True)
def finra_offline(monkeypatch):
    """No stage test reaches FINRA or waits between its retries: a run without a short client finds every file
    empty (the header alone), so no stock has a reading and the summary names no error."""
    real = live.readings
    empty_files = client_of(lambda request: httpx.Response(200, text=f"{SHORT_HEADER}\n"))
    monkeypatch.setattr(live, "readings",
                        lambda t, symbols, client=None: real(t, symbols, empty_files if client is None else client))
    monkeypatch.setattr(short, "_sleep", lambda seconds: None)


@pytest.fixture(autouse=True)
def alpaca_offline(monkeypatch):
    """No stage test reaches Alpaca: without the keys the volume reading answers "no Alpaca keys" and asks nothing.
    A test that needs the reading sets fake keys (`alpaca_keys`) and passes a `volume_client`."""
    monkeypatch.delenv("ALPACA_API_KEY_ID", raising=False)
    monkeypatch.delenv("ALPACA_API_SECRET_KEY", raising=False)


@pytest.fixture(autouse=True)
def sec_offline(monkeypatch):
    """No stage test reaches SEC: without SEC_USER_AGENT the news reading answers "no SEC_USER_AGENT" and asks
    nothing. A test that needs the reading sets one (`sec_contact`) and passes a `news_client`."""
    monkeypatch.delenv("SEC_USER_AGENT", raising=False)


def cheap_bars(symbol: str = "X", last_day: date = D, n: int = 60, price: float = 2.0,
               volume: float = 1_000_000.0, last_change: float = 0.0) -> list[DailyBar]:
    """n weekdays ending `last_day` at `price` on `volume` shares; the last close moves by `last_change`."""
    days = []
    day = last_day
    while len(days) < n:
        if day.weekday() < 5:
            days.append(day)
        day -= timedelta(days=1)
    days.reverse()
    bars = [DailyBar(symbol=symbol, day=d, open=price, high=price * 1.02, low=price * 0.98, close=price,
                     volume=volume, source="yfinance") for d in days]
    close = price * (1 + last_change)
    last = bars[-1]
    bars[-1] = DailyBar(symbol=symbol, day=last.day, open=price, high=max(price, close) * 1.02,
                        low=min(price, close) * 0.98, close=close, volume=volume, source="yfinance")
    return bars


def infos(bars) -> list:
    return [info(symbol) for symbol in bars]


def with_bar(bars: list[DailyBar], day: date, open: float, high: float, low: float, close: float) -> list[DailyBar]:
    return [*bars, DailyBar(symbol=bars[-1].symbol, day=day, open=open, high=high, low=low, close=close,
                            volume=1_000_000.0, source="yfinance")]


def picks(db, day: date = TODAY) -> list[dict]:
    return db.execute("select * from plus5_picks where day = %s order by rank", (day,)).fetchall()


def test_without_a_fetcher_the_top_thirty_are_stored_in_chance_order(db):
    bars = {f"S{k:02d}": cheap_bars(f"S{k:02d}", last_day=D, last_change=k / 100) for k in range(32)}
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    assert got == {"scored": 32, "listed": 30, "settled": 0, "no_price": 0, "priced": 32, "universe": 32,
                   "volume_skipped": "no Alpaca keys", "news_skipped": "no SEC_USER_AGENT"}
    rows = picks(db)
    assert [r["symbol"] for r in rows] == [f"S{k:02d}" for k in range(31, 1, -1)]
    assert [r["rank"] for r in rows] == list(range(1, 31))
    assert [r["model_rank"] for r in rows] == list(range(1, 31))  # no fetcher: shown in the model's order
    assert {(r["premarket_status"], r["premarket_price"], r["premarket_move"], r["premarket_at"]) for r in rows} == {
        (None, None, None, None)}
    top = rows[0]
    assert (top["name"], top["status"], float(top["high_mid_pct"])) == (info("S31").name, "open", 0.0)
    assert float(top["chance"]) == pytest.approx(0.31, abs=1e-6)
    assert float(top["prev_close"]) == pytest.approx(2.62)
    assert float(top["prev_change"]) == pytest.approx(0.31)
    assert float(top["spread_pct"]) > 0


def test_ties_rank_by_symbol(db):
    bars = {s: cheap_bars(s) for s in ("CCC", "AAA", "BBB")}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    assert [r["symbol"] for r in picks(db)] == ["AAA", "BBB", "CCC"]


def test_running_the_same_morning_twice_keeps_the_first_list(db):
    bars = {f"S{k:02d}": cheap_bars(f"S{k:02d}", last_change=k / 100) for k in range(12)}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    before = picks(db)
    reversed_order = lambda x: 1 - BY_RET_1(x)  # noqa: E731 - a second run that would rank them the other way
    got = plus5_stage(db, bars, infos(bars), NOW + timedelta(minutes=30), scorer=reversed_order)
    assert got["listed"] == 0
    assert picks(db) == before


def test_fewer_than_thirty_candidates_lists_them_all(db):
    bars = {f"S{k}": cheap_bars(f"S{k}", last_change=k / 100) for k in range(4)}
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    assert (got["scored"], got["listed"]) == (4, 4)
    assert [(r["rank"], r["symbol"]) for r in picks(db)] == [(1, "S3"), (2, "S2"), (3, "S1"), (4, "S0")]


def test_a_stock_without_a_bar_on_d_is_not_listed(db):
    bars = {f"LIVE{k}": cheap_bars(f"LIVE{k}") for k in range(4)}
    bars["STALE"] = cheap_bars("STALE", last_day=date(2026, 11, 27), last_change=0.5)
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)  # 4 of 5 priced: exactly MIN_PRICED lists
    assert (got["scored"], got["listed"], got["priced"], got["universe"]) == (4, 4, 4, 5)
    assert "skipped" not in got
    assert [r["symbol"] for r in picks(db)] == [f"LIVE{k}" for k in range(4)]


def test_a_morning_with_most_prices_missing_lists_nothing_and_a_later_run_lists(db):
    bars = {f"S{k}": cheap_bars(f"S{k}", last_change=k / 100) for k in range(10)}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    full = {s: with_bar(b, TODAY, 2.0, 2.0, 1.9, 1.9) for s, b in bars.items()}
    partial = {s: full[s] if s in ("S0", "S1", "S2", "S3", "S4", "S5", "S6") else b for s, b in bars.items()}
    wed = NOW + timedelta(days=1)  # D = Tue 12-01: 7 of 10 have its bar (a throttled fetch)
    got = plus5_stage(db, partial, infos(partial), wed, scorer=BY_RET_1)
    assert got == {"scored": 0, "listed": 0, "settled": 7, "no_price": 0, "priced": 7, "universe": 10,
                   "skipped": "only 7 of 10 stocks priced for 2026-12-01"}
    assert not repo.plus5_listed(db, date(2026, 12, 2))
    assert [r["symbol"] for r in repo.unsettled_plus5_picks(db)] == ["S9", "S8", "S7"]  # settled as they came

    got = plus5_stage(db, full, infos(full), wed + timedelta(minutes=40), scorer=BY_RET_1)  # the retry: full prices
    assert got == {"scored": 10, "listed": 10, "settled": 3, "no_price": 0, "priced": 10, "universe": 10,
                   "volume_skipped": "no Alpaca keys", "news_skipped": "no SEC_USER_AGENT"}
    assert len(picks(db, date(2026, 12, 2))) == 10


def test_a_bar_dated_today_is_not_read(db):
    early = with_bar(cheap_bars("EARLY"), TODAY, 2.0, 3.0, 2.0, 3.0)  # today's bar, in the run before the open
    got = plus5_stage(db, {"EARLY": early}, [info("EARLY")], NOW, scorer=BY_RET_1)
    assert got["listed"] == 1
    [row] = picks(db)
    assert float(row["prev_close"]) == 2.0 and float(row["chance"]) == 0.0  # D's bar, not today's


def test_a_stock_outside_the_price_band_or_under_a_million_traded_is_not_listed(db):
    bars = {
        "OK": cheap_bars("OK"),
        "DEAR": cheap_bars("DEAR", price=5.5),
        "PENNY": cheap_bars("PENNY", price=0.4, volume=5_000_000.0),
        "THIN": cheap_bars("THIN", volume=400_000.0),  # $800,000 traded on D
    }
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    assert (got["scored"], got["listed"]) == (1, 1)
    assert [r["symbol"] for r in picks(db)] == ["OK"]


def test_a_symbol_outside_the_universe_is_not_listed(db):
    bars = {"IN": cheap_bars("IN"), "OUT": cheap_bars("OUT", last_change=0.5)}
    got = plus5_stage(db, bars, [info("IN")], NOW, scorer=BY_RET_1)
    assert got["scored"] == 1 and [r["symbol"] for r in picks(db)] == ["IN"]


def test_a_young_stock_with_missing_features_still_scores(db):
    bars = {"YOUNG": cheap_bars("YOUNG", n=25, last_change=0.1)}
    seen = []

    def scorer(x):
        seen.append(x)
        return BY_RET_1(x)

    got = plus5_stage(db, bars, infos(bars), NOW, scorer=scorer)
    assert (got["scored"], got["listed"]) == (1, 1)
    assert np.isnan(seen[0][0, FEATURES.index("dist_hi50")])  # 25 bars: the 50-bar features are missing
    assert [r["symbol"] for r in picks(db)] == ["YOUNG"]


def test_the_next_morning_settles_a_hit_and_a_miss(db):
    bars = {"HIT": cheap_bars("HIT", last_change=0.02), "MISS": cheap_bars("MISS", last_change=0.01)}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    after = {
        "HIT": with_bar(bars["HIT"], TODAY, 2.00, 2.10, 1.95, 2.02),
        "MISS": with_bar(bars["MISS"], TODAY, 2.00, 2.05, 1.75, 1.80),
    }
    got = plus5_stage(db, after, infos(after), NOW + timedelta(days=1), scorer=BY_RET_1)
    assert (got["settled"], got["no_price"]) == (2, 0)
    hit, miss = picks(db)
    assert (hit["symbol"], hit["status"], float(hit["result_pct"])) == ("HIT", "hit", 5.0)
    assert (float(hit["open"]), float(hit["high"]), float(hit["close"])) == (2.00, 2.10, 2.02)
    assert (miss["symbol"], miss["status"]) == ("MISS", "miss")
    assert float(miss["result_pct"]) == pytest.approx(-10.0)
    assert (float(miss["open"]), float(miss["high"]), float(miss["close"])) == (2.00, 2.05, 1.80)
    assert repo.unsettled_plus5_picks(db) == [*picks(db, date(2026, 12, 2))]  # only the 12-02 list is open


def test_a_listed_stock_with_no_bar_that_day_is_no_price(db):  # halted on E, trading again on the day after
    bars = {"HALT": cheap_bars("HALT", last_change=0.02), "LIVE": cheap_bars("LIVE")}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    wed = date(2026, 12, 2)
    after = {"HALT": with_bar(bars["HALT"], wed, 2.0, 2.0, 1.9, 1.9),  # no bar on Tue 12-01
             "LIVE": with_bar(with_bar(bars["LIVE"], TODAY, 2.0, 2.0, 1.9, 1.9), wed, 1.9, 1.9, 1.9, 1.9)}
    got = plus5_stage(db, after, infos(after), NOW + timedelta(days=2), scorer=BY_RET_1)
    assert (got["settled"], got["no_price"]) == (1, 1)
    halt = next(r for r in picks(db) if r["symbol"] == "HALT")
    assert (halt["status"], halt["open"], halt["result_pct"]) == ("no_price", None, None)


def test_a_stock_missing_from_the_next_mornings_prices_stays_open(db):
    bars = {"GONE": cheap_bars("GONE", last_change=0.02), "LIVE": cheap_bars("LIVE")}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    after = {"LIVE": with_bar(bars["LIVE"], TODAY, 2.0, 2.0, 1.9, 1.9)}  # GONE's fetch failed this run
    got = plus5_stage(db, after, infos(after), NOW + timedelta(days=1), scorer=BY_RET_1)
    assert (got["settled"], got["no_price"]) == (1, 0)
    assert next(r for r in picks(db) if r["symbol"] == "GONE")["status"] == "open"


def test_a_stock_whose_bars_stop_before_its_day_stays_open(db):  # its last bar is D-1: E's bar may still come
    bars = {"SLOW": cheap_bars("SLOW", last_change=0.02)}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    got = plus5_stage(db, bars, infos(bars), NOW + timedelta(days=1), scorer=BY_RET_1)
    assert (got["settled"], got["no_price"]) == (0, 0)
    assert picks(db)[0]["status"] == "open"


def test_a_pick_missed_by_one_run_is_settled_when_its_bar_arrives(db):
    bars = {"GONE": cheap_bars("GONE", last_change=0.02)}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    plus5_stage(db, {}, [], NOW + timedelta(days=1), scorer=BY_RET_1)  # GONE's fetch failed
    back = {"GONE": with_bar(with_bar(bars["GONE"], TODAY, 2.0, 2.2, 2.0, 2.1), date(2026, 12, 2), 2.1, 2.1, 2.1, 2.1)}
    got = plus5_stage(db, back, infos(back), NOW + timedelta(days=2), scorer=BY_RET_1)
    assert (got["settled"], got["no_price"]) == (1, 0)
    row = picks(db)[0]
    assert (row["status"], float(row["result_pct"]), float(row["open"])) == ("hit", 5.0, 2.0)


def test_a_pick_without_prices_for_5_sessions_is_no_price(db):
    bars = {"GONE": cheap_bars("GONE", last_change=0.02)}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    # Tue 12-01's 5th session after is Tue 12-08: Tuesday's run (D = Mon 12-07, 4 sessions) still waits
    got = plus5_stage(db, {}, [], datetime(2026, 12, 8, 13, 20, tzinfo=UTC), scorer=BY_RET_1)
    assert (got["no_price"], picks(db)[0]["status"]) == (0, "open")
    got = plus5_stage(db, {}, [], datetime(2026, 12, 9, 13, 20, tzinfo=UTC), scorer=BY_RET_1)
    assert (got["no_price"], picks(db)[0]["status"]) == (1, "no_price")


def test_todays_list_is_not_settled_by_the_same_morning(db):
    bars = {"A": cheap_bars("A")}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    got = plus5_stage(db, bars, infos(bars), NOW + timedelta(hours=1), scorer=BY_RET_1)
    assert (got["settled"], got["no_price"]) == (0, 0)
    assert picks(db)[0]["status"] == "open"


def test_a_holiday_run_lists_nothing_but_settles(db):
    bars = {"A": cheap_bars("A"), "B": cheap_bars("B")}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    later = {s: cheap_bars(s, last_day=date(2026, 12, 24)) for s in bars}  # bars through Thu 12-24
    christmas = datetime(2026, 12, 25, 13, 20, tzinfo=UTC)
    got = plus5_stage(db, later, infos(later), christmas, scorer=BY_RET_1)
    assert got["listed"] == 0 and got["settled"] > 0
    assert not repo.plus5_listed(db, date(2026, 12, 25))
    assert {r["status"] for r in picks(db)} == {"miss"}


def test_with_no_model_the_stage_is_skipped_but_settles(db):
    bars = {"A": cheap_bars("A")}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    after = {"A": with_bar(bars["A"], TODAY, 2.0, 2.2, 2.0, 2.1)}
    got = plus5_stage(db, after, infos(after), NOW + timedelta(days=1))
    assert got == {"skipped": "no model yet"}
    assert picks(db)[0]["status"] == "hit"
    assert not repo.plus5_listed(db, date(2026, 12, 2))


def test_the_stored_models_score_the_list(db):
    rng = np.random.default_rng(3)
    x = rng.normal(size=(400, len(FEATURES))).astype(np.float32)
    params = {"num_leaves": 4, "min_data_in_leaf": 20, "verbose": -1, "seed": 1}
    chance = lgb.train({**params, "objective": "binary"}, lgb.Dataset(x, label=(x[:, 0] > 0).astype(int)), 5)
    high = lgb.train({**params, "objective": "regression"}, lgb.Dataset(x, label=x[:, 0] * 10), 5)
    repo.insert_plus5_model(db, {"data_to": D, "settings": {"features": FEATURES}, "model": chance.model_to_string(),
                                 "high_model": high.model_to_string(), "backtest": {}})
    bars = {f"S{k}": cheap_bars(f"S{k}", last_change=(k - 2) / 5) for k in range(5)}
    got = plus5_stage(db, bars, infos(bars), NOW)
    assert (got["scored"], got["listed"]) == (5, 5)
    rows = picks(db)
    chances = [float(r["chance"]) for r in rows]
    assert all(0 <= c <= 1 for c in chances) and chances == sorted(chances, reverse=True)
    assert all(float(r["high_mid_pct"]) >= 0 for r in rows)
    by = {r["symbol"]: float(r["chance"]) for r in rows}
    assert by["S4"] > by["S0"] and by["S3"] > by["S1"]  # under this model a one-day gain has the higher chance
    assert float(next(r for r in rows if r["symbol"] == "S4")["high_mid_pct"]) > 0


def ten_by_gain(n: int = 12) -> dict[str, list[DailyBar]]:
    """S00 .. S{n-1}: the higher the number, the bigger D's gain, so the higher the chance."""
    return {f"S{k:02d}": cheap_bars(f"S{k:02d}", last_change=k / 100) for k in range(n)}


def test_a_stock_with_a_split_after_d_is_left_out_and_the_pool_backfills(db):
    bars = ten_by_gain(45)
    asked = []

    def splits(symbols):
        asked.append(list(symbols))
        return {s: [] for s in symbols} | {"S44": [(TODAY, 0.04)], "S30": [(date(2026, 12, 2), 0.1)],
                                           "S06": [(TODAY, 0.1)]}  # S06: 39th by chance, checked though not pooled

    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, splits=splits)
    assert asked == [[f"S{k:02d}" for k in range(44, 4, -1)]]  # the top 40 by chance, asked once
    assert (got["scored"], got["listed"]) == (45, 30) and "splits_error" not in got
    rows = picks(db)
    pool = [f"S{k:02d}" for k in range(43, 12, -1) if k != 30]  # S44 and S30 out; S14 and S13 backfill
    assert [r["symbol"] for r in rows] == pool
    assert [r["rank"] for r in rows] == list(range(1, 31))
    assert [r["model_rank"] for r in rows] == list(range(1, 31))


def test_a_split_on_or_before_d_keeps_the_stock(db):
    bars = ten_by_gain()
    splits = lambda symbols: {"S11": [(D, 0.04)], "S10": [(date(2026, 11, 2), 2.0)]}  # noqa: E731
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, splits=splits)
    assert [r["symbol"] for r in picks(db)] == [f"S{k:02d}" for k in range(11, -1, -1)]


def test_a_failed_split_check_lists_as_before_and_is_named(db):
    def splits(symbols):
        raise RuntimeError("Yahoo said no " + "x" * 300)

    bars = ten_by_gain()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, splits=splits)
    assert got["splits_error"] == f"RuntimeError: Yahoo said no {'x' * 300}"[:200]
    assert got["listed"] == 12
    assert [r["symbol"] for r in picks(db)] == [f"S{k:02d}" for k in range(11, -1, -1)]


AT = datetime(2026, 12, 1, 8, 25, tzinfo=ET)


def premarket_of(moves: dict[str, float | str], asked: list | None = None):
    """A fetcher for `ten_by_gain` stocks: each symbol in `moves` priced at that move from its own D close
    (S{k}: $2.00 x (1 + k/100)), or the status given ('no_trades', 'failed'); a symbol not in `moves` is priced
    flat; a symbol named 'missing' is left out. Each answer carries $2.00 as Yahoo's previous close: the close
    before D, as Yahoo answers before the open (owner report 2026-12-02), which the stage must not measure from."""

    def fetch(symbols):
        if asked is not None:
            asked.append(list(symbols))
        out = {}
        for s in symbols:
            got = moves.get(s, 0.0)
            if got == "missing":
                continue
            d_close = 2.0 * (1 + int(s[1:]) / 100)
            if got == "no_trades":
                out[s] = Quote("no_trades", prev_close=2.0)
            elif got == "failed":
                out[s] = Quote("failed")
            else:
                out[s] = Quote("priced", d_close * (1 + got), 2.0, AT)
        return out

    return fetch


def test_the_pool_is_ranked_by_the_premarket_move_and_all_thirty_are_stored(db):
    bars = ten_by_gain(32)  # the pool is S31 .. S02, S31 the model's first
    asked = []
    moves = {"S05": 0.20, "S10": 0.05, "S20": -0.10, "S03": "no_trades", "S04": "failed", "S29": "missing"}
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, premarket=premarket_of(moves, asked))
    model = [f"S{k:02d}" for k in range(31, 1, -1)]
    assert asked == [model]  # the pool, in the model's order, asked once
    assert got["listed"] == 30 and "premarket_error" not in got
    assert got["premarket"] == {"priced": 27, "no_trades": 1, "failed": 2}  # S29 left out counts as failed
    rows = picks(db)
    # up first, then the flat, no-trade and failed ones in the model's order, then the one down
    flat = [s for s in model if s not in ("S05", "S10", "S20")]
    assert [r["symbol"] for r in rows] == ["S05", "S10", *flat, "S20"]
    assert [r["rank"] for r in rows] == list(range(1, 31))
    assert {r["symbol"]: r["model_rank"] for r in rows} == {s: k for k, s in enumerate(model, start=1)}
    by = {r["symbol"]: r for r in rows}
    up = by["S05"]
    assert (up["premarket_status"], float(up["premarket_price"]), up["premarket_at"]) == (
        "priced", pytest.approx(2.1 * 1.2), AT)  # S05's D close is $2.10
    assert float(up["premarket_move"]) == pytest.approx(0.20)
    assert (by["S03"]["premarket_status"], by["S03"]["premarket_price"], by["S03"]["premarket_move"]) == (
        "no_trades", None, None)
    assert [by[s]["premarket_status"] for s in ("S04", "S29")] == ["failed", "failed"]
    assert by["S04"]["premarket_at"] is None
    assert float(by["S20"]["premarket_move"]) == pytest.approx(-0.10)


def test_exactly_eighty_percent_answered_still_ranks_by_the_move(db):
    bars = ten_by_gain(30)
    moves = {f"S{k:02d}": "failed" for k in range(6)} | {"S10": 0.3}  # 24 of 30 answered
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, premarket=premarket_of(moves))
    assert got["premarket"] == {"priced": 24, "no_trades": 0, "failed": 6} and "premarket_error" not in got
    assert picks(db)[0]["symbol"] == "S10"


def test_fewer_than_eighty_percent_answered_falls_back_to_the_models_order(db):
    bars = ten_by_gain(30)
    moves = {f"S{k:02d}": "failed" for k in range(9)} | {"S10": 0.3, "S12": "no_trades"}  # 21 of 30 answered
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, premarket=premarket_of(moves))
    assert got["premarket_error"] == "only 21 of 30 answered"
    assert got["premarket"] == {"priced": 20, "no_trades": 1, "failed": 9}
    assert got["listed"] == 30
    rows = picks(db)
    assert [r["symbol"] for r in rows] == [f"S{k:02d}" for k in range(29, -1, -1)]
    assert [r["rank"] for r in rows] == [r["model_rank"] for r in rows] == list(range(1, 31))
    by = {r["symbol"]: r for r in rows}  # each row keeps what was fetched: the page tells the morning from them
    assert (by["S10"]["premarket_status"], float(by["S10"]["premarket_move"])) == ("priced", pytest.approx(0.3))
    assert by["S12"]["premarket_status"] == "no_trades"
    assert {by[f"S{k:02d}"]["premarket_status"] for k in range(9)} == {"failed"}


def test_a_fetcher_that_raises_falls_back_and_the_stage_still_lists(db):
    def premarket(symbols):
        raise RuntimeError("Yahoo fell over " + "x" * 300)

    bars = ten_by_gain(12)
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, premarket=premarket)
    assert got["premarket_error"] == f"RuntimeError: Yahoo fell over {'x' * 300}"[:200]
    assert got["premarket"] == {"priced": 0, "no_trades": 0, "failed": 12}
    assert got["listed"] == 12
    rows = picks(db)
    assert [r["symbol"] for r in rows] == [f"S{k:02d}" for k in range(11, -1, -1)]
    assert [r["rank"] for r in rows] == [r["model_rank"] for r in rows]
    assert {r["premarket_status"] for r in rows} == {"failed"}


def test_a_second_run_the_same_morning_asks_nothing_and_stores_nothing_new(db):
    bars = ten_by_gain(32)
    asked = []
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, premarket=premarket_of({"S05": 0.2}, asked))
    before = picks(db)
    got = plus5_stage(db, bars, infos(bars), NOW + timedelta(minutes=30), scorer=BY_RET_1,
                      premarket=premarket_of({"S20": 0.9}, asked))
    assert got["listed"] == 0 and "premarket" not in got and "premarket_error" not in got
    assert len(asked) == 1
    assert picks(db) == before and len(before) == 30


def test_the_next_morning_settles_all_thirty(db):
    bars = ten_by_gain(30)
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, premarket=premarket_of({"S05": 0.2}))
    after = {s: with_bar(b, TODAY, 2.0, 2.2, 1.9, 2.1) for s, b in bars.items()}
    got = plus5_stage(db, after, infos(after), NOW + timedelta(days=1), scorer=BY_RET_1)
    assert (got["settled"], got["no_price"]) == (30, 0)
    assert {r["status"] for r in picks(db)} == {"hit"}


def test_a_shortfall_in_the_stored_rows_is_named(db, monkeypatch):
    stored = repo.insert_plus5_picks
    monkeypatch.setattr(repo, "insert_plus5_picks", lambda conn, rows: stored(conn, rows[:-2]))  # 2 clash
    bars = ten_by_gain(30)
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    assert (got["listed"], got["store_error"]) == (28, "stored 28 of 30 rows")
    assert len(picks(db)) == 28


def test_no_split_check_runs_when_nothing_is_listed(db):
    def splits(symbols):
        raise AssertionError("not asked")

    bars = ten_by_gain()
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    got = plus5_stage(db, bars, infos(bars), NOW + timedelta(minutes=30), scorer=BY_RET_1, splits=splits)
    assert got["listed"] == 0 and "splits_error" not in got  # already listed this morning


def test_the_stored_models_feature_order_is_the_scoring_order(db):
    # ret_1 and vol_x50 swap places; the model reads column 3, ret_1 in the stored order. Under FEATURES order
    # column 3 is vol_x50, 1.0 for every stock here, so scoring in the wrong order would rank by symbol alone.
    order = list(FEATURES)
    order[0], order[3] = order[3], order[0]
    rng = np.random.default_rng(5)
    x = rng.normal(0, 0.2, size=(600, len(order))).astype(np.float32)
    params = {"num_leaves": 4, "min_data_in_leaf": 20, "verbose": -1, "seed": 1}
    chance = lgb.train({**params, "objective": "binary"}, lgb.Dataset(x, label=(x[:, 3] > 0).astype(int)), 20)
    high = lgb.train({**params, "objective": "regression"}, lgb.Dataset(x, label=x[:, 3] * 10), 5)
    repo.insert_plus5_model(db, {"data_to": D, "settings": {"features": order}, "model": chance.model_to_string(),
                                 "high_model": high.model_to_string(), "backtest": {}})
    bars = {f"S{k}": cheap_bars(f"S{k}", last_change=(k - 2) / 10) for k in range(5)}  # S4 gains most
    plus5_stage(db, bars, infos(bars), NOW)

    def expected(names):
        x = np.array([[features(series_of(b))[n][-1] for n in names] for b in bars.values()], dtype=np.float32)
        p = chance.predict(x)
        return sorted(bars, key=lambda s: (-p[list(bars).index(s)], s)), dict(zip(bars, p, strict=True))

    right, right_p = expected(order)
    wrong, _ = expected(FEATURES)
    assert right != wrong  # the test can tell the two orders apart
    rows = picks(db)
    assert [r["symbol"] for r in rows] == right
    assert {r["symbol"]: float(r["chance"]) for r in rows} == pytest.approx(right_p)


def test_old_lists_are_pruned(db):
    old = date(2024, 11, 1)
    repo.insert_plus5_picks(db, [{"day": old, "rank": 1, "symbol": "OLD", "chance": 0.5, "high_mid_pct": 1.0,
                                  "prev_close": 2.0, "spread_pct": 1.0}])
    db.execute("update plus5_picks set status = 'hit' where day = %s", (old,))
    plus5_stage(db, {}, [], NOW, scorer=BY_RET_1)
    assert not repo.plus5_listed(db, old)


def z_bars() -> dict[str, list[DailyBar]]:
    """ZAAA, ZBBB, ZCCC, in that order by chance (ZAAA has the biggest gain on D)."""
    return {s: cheap_bars(s, last_change=k / 100) for k, s in enumerate(("ZCCC", "ZBBB", "ZAAA"))}


def finra(asked: list | None = None, down: date | None = None) -> httpx.Client:
    """FINRA's daily files: on D ZAAA is 50% short and ZBBB 40% (each of 100,000 shares); on every other day ZAAA
    is 30% short and ZBBB is missing; ZCCC is in no file. The day `down` answers HTTP 500."""

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if asked is not None:
            asked.append(url)
        if down is not None and url == short.URL.format(down):
            return httpx.Response(500, text="busy")
        if url == short.URL.format(D):
            return httpx.Response(200, text=f"{SHORT_HEADER}\n20261130|ZAAA|50000|0|100000|B,Q,N\n"
                                            "20261130|ZBBB|40000|0|100000|B,Q,N\n")
        return httpx.Response(200, text=f"{SHORT_HEADER}\n20261102|ZAAA|30000|0|100000|B,Q,N\n")

    return client_of(handler)


def test_stage_stores_short_readings(db):
    asked = []
    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, short_client=finra(asked))
    assert got["listed"] == 3 and "short_error" not in got
    assert len(asked) == 21  # D and the 20 sessions before it
    assert short.URL.format(D) in asked and short.URL.format(TODAY) not in asked  # T is D, not the list day
    by = {r["symbol"]: r for r in picks(db)}
    assert float(by["ZAAA"]["short_ratio"]) == pytest.approx(0.5)
    assert float(by["ZAAA"]["short_dev"]) == pytest.approx(0.2)
    assert float(by["ZBBB"]["short_ratio"]) == pytest.approx(0.4)
    assert by["ZBBB"]["short_dev"] is None  # no look-back values
    assert (by["ZCCC"]["short_ratio"], by["ZCCC"]["short_dev"]) == (None, None)


def test_stage_lists_when_finra_fails(db):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route", request=request)

    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, short_client=client_of(handler))
    assert got["listed"] == 3
    assert f"{D.isoformat()}: ConnectError" in got["short_error"]
    rows = picks(db)
    assert [r["symbol"] for r in rows] == ["ZAAA", "ZBBB", "ZCCC"]
    assert {(r["short_ratio"], r["short_dev"]) for r in rows} == {(None, None)}


def test_a_failed_finra_day_is_named_and_the_rows_keep_what_came_back(db):
    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, short_client=finra(down=date(2026, 11, 25)))
    assert got["short_error"] == "2026-11-25: HTTP 500"
    by = {r["symbol"]: r for r in picks(db)}
    assert float(by["ZAAA"]["short_ratio"]) == pytest.approx(0.5)
    assert float(by["ZAAA"]["short_dev"]) == pytest.approx(0.2)  # 19 look-back values are enough


def test_a_missing_finra_file_for_d_is_named_and_the_rows_are_stored_null(db):
    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == short.URL.format(D):  # D's file late, or FINRA blocking the client
            return httpx.Response(403, text="<Error>AccessDenied</Error>")
        return httpx.Response(200, text=f"{SHORT_HEADER}\n20261102|ZAAA|30000|0|100000|B,Q,N\n")

    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, short_client=client_of(handler))
    assert got["short_error"] == f"{D.isoformat()}: no file"
    assert got["listed"] == 3
    assert {(r["short_ratio"], r["short_dev"]) for r in picks(db)} == {(None, None)}


def test_a_long_short_error_is_cut_to_200_characters(db):
    def handler(request: httpx.Request) -> httpx.Response:
        raise RuntimeError("FINRA fell over " + "x" * 300)

    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, short_client=client_of(handler))
    assert got["short_error"] == f"RuntimeError: FINRA fell over {'x' * 300}"[:200]
    assert got["listed"] == 3


def test_a_slow_finra_is_given_up_on_and_the_stage_still_lists(db, monkeypatch):
    monkeypatch.setattr(live, "SHORT_BUDGET_S", 0.2)
    release = threading.Event()

    def handler(request: httpx.Request) -> httpx.Response:
        release.wait(10)  # held until the stage has given up
        return httpx.Response(404)

    bars = z_bars()
    try:
        got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, short_client=client_of(handler))
    finally:
        release.set()  # the abandoned fetch then finishes at once
    assert got["short_error"] == "short volume timed out after 0.2s"
    assert got["listed"] == 3
    assert {(r["short_ratio"], r["short_dev"]) for r in picks(db)} == {(None, None)}


def test_no_short_volume_is_fetched_when_nothing_is_listed(db):
    asked = []
    bars = z_bars()
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    got = plus5_stage(db, bars, infos(bars), NOW + timedelta(minutes=30), scorer=BY_RET_1,
                      short_client=finra(asked))
    assert got["listed"] == 0 and "short_error" not in got  # already listed this morning
    assert asked == []


# --- the pre-market volume readings (Alpaca) ----------------------------------------------------------------------

ALPACA_KEY_ID, ALPACA_SECRET = "ZKEYIDTEST", "ZSECRETTEST"


@pytest.fixture
def alpaca_keys(monkeypatch):
    monkeypatch.setenv("ALPACA_API_KEY_ID", ALPACA_KEY_ID)
    monkeypatch.setenv("ALPACA_API_SECRET_KEY", ALPACA_SECRET)


def alpaca_bar(start: datetime, o: float, h: float, low: float, c: float, v: float, vw: float) -> dict:
    t = start.astimezone(UTC).isoformat().replace("+00:00", "Z")
    return {"t": t, "o": o, "h": h, "l": low, "c": c, "v": v, "n": 1, "vw": vw}


def alpaca_daily(n: int, shares: float = 500.0) -> list[dict]:
    """n daily bars dated D and the days before it, each $1,000 traded (shares x vw $2.00)."""
    return [alpaca_bar(datetime.combine(D - timedelta(days=i), datetime.min.time(), tzinfo=ET),
                       2.0, 2.0, 2.0, 2.0, shares, 2.0) for i in range(n)]


def alpaca(asked: list | None = None) -> httpx.Client:
    """Alpaca's bars for the list day TODAY: ZAAA two five-minute bars (7:00, 7:05) and 20 daily bars; ZBBB one
    five-minute bar and 9 daily bars; ZCCC none."""

    def handler(request: httpx.Request) -> httpx.Response:
        if asked is not None:
            asked.append(request)
        if request.url.params["timeframe"] == "5Min":
            bars = {
                "ZAAA": [alpaca_bar(datetime(2026, 12, 1, 7, 0, tzinfo=ET), 2.0, 2.2, 1.9, 2.1, 1000.0, 2.0),
                         alpaca_bar(datetime(2026, 12, 1, 7, 5, tzinfo=ET), 2.1, 2.4, 2.0, 2.3, 1000.0, 2.2)],
                "ZBBB": [alpaca_bar(datetime(2026, 12, 1, 7, 30, tzinfo=ET), 2.0, 2.0, 2.0, 2.0, 500.0, 2.0)],
            }
        else:
            bars = {"ZAAA": alpaca_daily(20), "ZBBB": alpaca_daily(9)}
        return httpx.Response(200, json={"bars": bars, "next_page_token": None})

    return client_of(handler)


def volume_of(row: dict) -> tuple:
    return tuple(None if row[k] is None else float(row[k]) for k in ("pm_dollars", "vol_ratio", "pm_range"))


def test_stage_stores_volume_readings(db, alpaca_keys):
    asked = []
    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, volume_client=alpaca(asked), clock=lambda: NOW)
    assert got["listed"] == 3
    assert "volume_error" not in got and "volume_skipped" not in got and "short_error" not in got
    by = {r["symbol"]: r for r in picks(db)}
    # ZAAA: $2,000 + $2,200 by 8:00; median $1,000; range (2.4 - 1.9) / VWAP 2.1
    assert volume_of(by["ZAAA"]) == (pytest.approx(4200.0), pytest.approx(4.2), pytest.approx(0.5 / 2.1))
    assert volume_of(by["ZBBB"]) == (pytest.approx(1000.0), None, None)  # 9 daily bars, one five-minute bar
    assert volume_of(by["ZCCC"]) == (0.0, None, None)  # Alpaca knows no bar of it
    five, daily = asked
    assert five.url.params["symbols"] == daily.url.params["symbols"] == "ZAAA,ZBBB,ZCCC"
    assert five.url.params["start"] == "2026-12-01T09:00:00Z"  # the list day's 4:00 AM New York
    assert five.url.params["end"] == "2026-12-01T13:00:00Z"  # 8:00 AM New York (the clock's 8:20 - 16 min is later)
    assert daily.url.params["end"] == "2026-12-01T04:59:00Z"  # T is D (Mon 11-30), 11:59 PM New York


def test_stage_reads_volume_at_the_clock_when_read_not_at_the_runs_start(db, alpaca_keys):
    asked, events = [], []
    started = datetime(2026, 12, 1, 8, 15, tzinfo=ET)  # the run's start: 8:15 - 16 min = 7:59 would drop 7:55

    def clock() -> datetime:
        events.append("clock")
        return datetime(2026, 12, 1, 8, 20, tzinfo=ET)  # the moment the reading is taken

    def premarket(symbols):
        events.append("premarket")
        return {}

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        if request.url.params["timeframe"] == "5Min":
            bars = {"ZAAA": [alpaca_bar(datetime(2026, 12, 1, 7, 55, tzinfo=ET), 2.0, 2.0, 2.0, 2.0, 1000.0, 2.0)]}
        else:
            bars = {"ZAAA": alpaca_daily(20)}
        return httpx.Response(200, json={"bars": bars, "next_page_token": None})

    bars = z_bars()
    plus5_stage(db, bars, infos(bars), started.astimezone(UTC), scorer=BY_RET_1, premarket=premarket,
                volume_client=client_of(handler), clock=clock)
    assert events == ["premarket", "clock"]  # the clock is read at the reading, after the earlier fetches
    assert asked[0].url.params["end"] == "2026-12-01T13:00:00Z"  # 8:00 AM New York, not 7:59
    by = {r["symbol"]: r for r in picks(db)}
    assert float(by["ZAAA"]["pm_dollars"]) == pytest.approx(2000.0)  # the 7:55 bar counts


def test_stage_lists_when_alpaca_fails(db, alpaca_keys):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route", request=request)

    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, volume_client=client_of(handler))
    assert got["listed"] == 3
    assert "ConnectError" in got["volume_error"] and "volume_skipped" not in got
    assert ALPACA_KEY_ID not in got["volume_error"] and ALPACA_SECRET not in got["volume_error"]
    rows = picks(db)
    assert [r["symbol"] for r in rows] == ["ZAAA", "ZBBB", "ZCCC"]
    assert {volume_of(r) for r in rows} == {(None, None, None)}


def test_a_long_volume_error_is_cut_to_200_characters(db, alpaca_keys):
    def handler(request: httpx.Request) -> httpx.Response:
        raise RuntimeError("Alpaca fell over " + "x" * 300)

    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, volume_client=client_of(handler))
    assert got["volume_error"] == f"RuntimeError: Alpaca fell over {'x' * 300}"[:200]
    assert got["listed"] == 3


def test_stage_without_alpaca_keys(db):
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("nothing is asked without the keys")

    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, volume_client=client_of(handler))
    assert got["volume_skipped"] == "no Alpaca keys" and "volume_error" not in got
    assert got["listed"] == 3
    assert {volume_of(r) for r in picks(db)} == {(None, None, None)}


def test_stage_volume_timeout(db, monkeypatch, alpaca_keys):
    monkeypatch.setattr(live, "SHORT_BUDGET_S", 0.5)
    release = threading.Event()

    def handler(request: httpx.Request) -> httpx.Response:
        release.wait(10)  # held until the stage has given up
        return httpx.Response(200, json={"bars": {}})

    bars = z_bars()
    try:
        got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, volume_client=client_of(handler))
    finally:
        release.set()  # the abandoned fetch then finishes at once
    assert got["volume_error"] == "pre-market volume timed out after 0.5s"
    assert "short_error" not in got  # FINRA answered in time
    assert got["listed"] == 3
    assert {volume_of(r) for r in picks(db)} == {(None, None, None)}


def test_slow_finra_and_slow_alpaca_share_one_budget(db, monkeypatch, alpaca_keys):
    monkeypatch.setattr(live, "SHORT_BUDGET_S", 1.0)
    release = threading.Event()
    began: dict[str, float] = {}
    deadlines: list[float] = []
    waited = live._waited

    def held(name: str):
        def handler(request: httpx.Request) -> httpx.Response:
            began.setdefault(name, time.monotonic())
            release.wait(10)
            return httpx.Response(404)

        return client_of(handler)

    def spy(future, deadline, late):
        deadlines.append(deadline)
        return waited(future, deadline, late)

    monkeypatch.setattr(live, "_waited", spy)
    bars = z_bars()
    try:
        got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, short_client=held("finra"),
                          volume_client=held("alpaca"), clock=lambda: NOW)
    finally:
        release.set()
    assert got["short_error"] == "short volume timed out after 1.0s"
    assert got["volume_error"] == "pre-market volume timed out after 1.0s"
    assert got["listed"] == 3
    assert set(began) == {"finra", "alpaca"}
    assert abs(began["finra"] - began["alpaca"]) < 0.5  # the two readings started together, side by side
    assert len(deadlines) == 3 and len(set(deadlines)) == 1  # one deadline for all three readings, not one each


def test_a_reading_that_raises_is_named_and_the_stage_still_lists(db, monkeypatch):
    def short_boom(*args, **kwargs):
        raise ValueError("FINRA parse broke " + "x" * 300)

    def volume_boom(*args, **kwargs):
        raise RuntimeError("Alpaca parse broke")

    monkeypatch.setattr(live, "readings", short_boom)
    monkeypatch.setattr(live, "volume_readings", volume_boom)
    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    assert got["short_error"] == f"ValueError: FINRA parse broke {'x' * 300}"[:200]
    assert got["volume_error"] == "RuntimeError: Alpaca parse broke"
    assert got["listed"] == 3
    assert {(r["short_ratio"], r["short_dev"]) for r in picks(db)} == {(None, None)}
    assert {volume_of(r) for r in picks(db)} == {(None, None, None)}


def test_no_volume_is_fetched_when_nothing_is_listed(db, alpaca_keys):
    asked = []
    bars = z_bars()
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, volume_client=alpaca())
    got = plus5_stage(db, bars, infos(bars), NOW + timedelta(minutes=30), scorer=BY_RET_1,
                      volume_client=alpaca(asked))
    assert got["listed"] == 0 and "volume_error" not in got and "volume_skipped" not in got
    assert asked == []


SEC_UA = "stock-research-script research@example.com"


@pytest.fixture
def sec_contact(monkeypatch):
    monkeypatch.setenv("SEC_USER_AGENT", SEC_UA)


def sec(asked: list | None = None, filed: dict[str, str] | None = None) -> httpx.Client:
    """SEC: S00 .. S11 are companies 1 .. 12; each symbol in `filed` has an 8-K accepted at that UTC time."""
    filed = filed or {}

    def handler(request: httpx.Request) -> httpx.Response:
        if asked is not None:
            asked.append(request)
        if request.url.path.endswith("company_tickers.json"):
            return httpx.Response(200, json={str(k): {"cik_str": k + 1, "ticker": f"S{k:02d}", "title": "x"}
                                             for k in range(12)})
        symbol = f"S{int(request.url.path.rsplit('CIK', 1)[1].removesuffix('.json')) - 1:02d}"
        rows = [("8-K", filed[symbol])] if symbol in filed else []
        return httpx.Response(200, json={"filings": {"recent": {"form": [f for f, _ in rows],
                                                                "acceptanceDateTime": [a for _, a in rows]}}})

    return client_of(handler)


def test_stage_stores_sec_news_for_the_models_top_3_only(db, sec_contact):
    asked = []
    bars = ten_by_gain()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, clock=lambda: NOW,
                      news_client=sec(asked, {"S11": "2026-11-29T21:00:00Z", "S09": "2026-11-20T12:00:00Z",
                                              "S08": "2026-11-30T12:00:00Z"}))
    assert got["listed"] == 12 and "news_error" not in got and "news_skipped" not in got
    by = {r["symbol"]: r for r in picks(db)}
    assert [by[s]["model_rank"] for s in ("S11", "S10", "S09")] == [1, 2, 3]
    # S11 filed 40 hours before the reading; S09's 8-K is 11 days old; S08 (4th) filed but is not read
    assert (by["S11"]["sec_news"], by["S10"]["sec_news"], by["S09"]["sec_news"]) == (True, False, False)
    assert {by[s]["sec_news"] for s in by if by[s]["model_rank"] > 3} == {None}
    paths = sorted(r.url.path for r in asked if "submissions" in r.url.path)
    assert paths == ["/submissions/CIK0000000010.json", "/submissions/CIK0000000011.json",
                     "/submissions/CIK0000000012.json"]
    assert all(r.headers["User-Agent"] == SEC_UA for r in asked)


def test_the_news_window_ends_at_the_clock_when_read(db, sec_contact):
    bars = ten_by_gain()
    later = NOW + timedelta(hours=2)  # the 8-K at 14:00Z came after the run's start but before the reading
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, clock=lambda: later,
                news_client=sec(filed={"S11": "2026-12-01T14:00:00Z"}))
    assert {r["symbol"]: r["sec_news"] for r in picks(db) if r["model_rank"] == 1} == {"S11": True}


def test_stage_without_a_sec_contact_reads_no_news(db):
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("nothing is asked without SEC_USER_AGENT")

    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, news_client=client_of(handler))
    assert got["news_skipped"] == "no SEC_USER_AGENT" and "news_error" not in got
    assert got["listed"] == 3
    assert {r["sec_news"] for r in picks(db)} == {None}


def test_a_failed_news_reading_is_named_and_the_stage_still_lists(db, sec_contact):
    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1,
                      news_client=client_of(lambda request: httpx.Response(403)))
    assert got["news_error"] == "SEC answered 403 for the ticker list"
    assert got["listed"] == 3
    assert {r["sec_news"] for r in picks(db)} == {None}


def test_stage_news_timeout(db, monkeypatch, sec_contact):
    monkeypatch.setattr(live, "SHORT_BUDGET_S", 0.5)
    release = threading.Event()

    def handler(request: httpx.Request) -> httpx.Response:
        release.wait(10)
        return httpx.Response(404)

    bars = z_bars()
    try:
        got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, news_client=client_of(handler))
    finally:
        release.set()
    assert got["news_error"] == "SEC news timed out after 0.5s"
    assert got["listed"] == 3
    assert {r["sec_news"] for r in picks(db)} == {None}


def test_a_news_reading_that_raises_is_named(db, monkeypatch):
    def boom(*args, **kwargs):
        raise RuntimeError("SEC parse broke")

    monkeypatch.setattr(live, "news_readings", boom)
    bars = z_bars()
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    assert got["news_error"] == "RuntimeError: SEC parse broke"
    assert got["listed"] == 3


def test_no_news_is_fetched_when_nothing_is_listed(db, sec_contact):
    asked = []
    bars = z_bars()
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1, news_client=sec())
    got = plus5_stage(db, bars, infos(bars), NOW + timedelta(minutes=30), scorer=BY_RET_1, news_client=sec(asked))
    assert got["listed"] == 0 and "news_error" not in got
    assert asked == []
    assert news.TOP == 3


# --- the 9:25 order's daily inputs ---


def test_each_stored_stock_carries_the_orders_daily_inputs(db):
    bars = {f"S{k:02d}": cheap_bars(f"S{k:02d}", last_change=k / 100) for k in range(12)}
    bars["OUT"] = cheap_bars("OUT", last_change=0.9)  # priced, but not in the universe: not in the market's day
    asked = []

    def splits(symbols):
        asked.append(list(symbols))
        return {s: [(date(2026, 11, 20), 0.1)] if s == "S11" else [] for s in symbols}

    got = plus5_stage(db, bars, infos({s: b for s, b in bars.items() if s != "OUT"}), NOW, scorer=BY_RET_1,
                      splits=splits)
    assert "order_inputs_error" not in got and len(asked) == 1  # one split fetch serves both checks
    rows = picks(db)
    assert len(rows) == 12 and all(sorted(r["order_inputs"]) == sorted(DAILY) for r in rows)
    top = rows[0]["order_inputs"]
    assert rows[0]["symbol"] == "S11"
    assert (top["ret_1"], top["mkt_n"], top["dow"], top["rsplit_days"], top["age"]) == (
        pytest.approx(0.11, abs=1e-6), 12, TODAY.weekday(), 10, 59)
    assert top["rk_ret_1"] == 1.0 and top["ret_250"] is None
    assert rows[1]["order_inputs"]["rsplit_days"] == 400


def test_a_failure_in_the_orders_inputs_stores_the_list_without_them(db, monkeypatch):
    def broken(*args):
        raise RuntimeError("x" * 300)

    monkeypatch.setattr(live, "pool_inputs", broken)
    bars = {f"S{k}": cheap_bars(f"S{k}", last_change=k / 100) for k in range(4)}
    got = plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    assert got["listed"] == 4
    assert got["order_inputs_error"].startswith("RuntimeError: xxx") and len(got["order_inputs_error"]) == 200
    assert [r["order_inputs"] for r in picks(db)] == [None] * 4


def test_the_orders_inputs_are_kept_thirty_days(db):
    row = {"rank": 1, "chance": 0.5, "high_mid_pct": 5.0, "prev_close": 2.0, "spread_pct": 1.0, "order_inputs": {"a": 1}}
    old, kept = TODAY - timedelta(days=31), TODAY - timedelta(days=30)
    repo.insert_plus5_picks(db, [{**row, "day": old, "symbol": "OLD"}, {**row, "day": kept, "symbol": "KEPT"}])
    bars = {"S": cheap_bars("S")}
    plus5_stage(db, bars, infos(bars), NOW, scorer=BY_RET_1)
    assert picks(db, old)[0]["order_inputs"] is None and picks(db, kept)[0]["order_inputs"] == {"a": 1}
