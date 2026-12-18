"""Pre & after hours: reading Yahoo's spark answer.

The two fixtures are real Yahoo answers taken 2026-12-07 after hours (8:10 PM ET for the 2-day one): ten symbols
asked with range=1d and three with range=2d, both `interval=5m&includePrePost=true`.
"""

import json
import math
from datetime import date, datetime, time
from urllib.parse import parse_qs, urlsplit

import pytest

from advisor.daytrade.bars import HttpError, YahooClient
from advisor.extended.scan import (
    QUERY,
    STOP_AFTER,
    Reading,
    last_trade_bar,
    post_window,
    pre_window,
    reading,
    yahoo_scan,
)
from advisor.models import ET

J = date(2026, 12, 7)  # Monday
D = date(2026, 12, 8)  # Tuesday
POST_CUTOFF = datetime(2026, 12, 7, 19, 30, tzinfo=ET)


def _at(day: date, hh: int, mm: int, ss: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, ss, tzinfo=ET)


def _fixture(fixtures_dir, name: str) -> dict[str, dict]:
    answer = json.loads((fixtures_dir / "extended" / name).read_text(encoding="utf-8"))
    return {item["symbol"]: item["response"][0] for item in answer["spark"]["result"]}


def _resp(bars=(), *, base=2.0, base_at=None, prev=1.8, volume=1_000_000, name="Acme Corp", short=None,
          day: date = D) -> dict:
    """One symbol's response in Yahoo's spark shape: bars are (day, hh, mm[, ss], close) or (hh, mm[, ss], close)
    on `day`."""
    meta: dict = {"symbol": "ACME", "range": "2d", "dataGranularity": "5m"}
    if base is not None:
        meta["regularMarketPrice"] = base
    stamp = base_at if base_at is not None else _at(J, 16, 0, 1)
    if stamp is not False:
        meta["regularMarketTime"] = int(stamp.timestamp())
    if prev is not None:
        meta["previousClose"] = prev
    if volume is not None:
        meta["regularMarketVolume"] = volume
    if name is not None:
        meta["longName"] = name
    if short is not None:
        meta["shortName"] = short
    stamps, closes = [], []
    for bar in bars:
        on = bar[0] if isinstance(bar[0], date) else day
        parts = bar[1:] if isinstance(bar[0], date) else bar
        stamps.append(int(_at(on, *parts[:-1]).timestamp()))
        closes.append(parts[-1])
    return {"meta": meta, "timestamp": stamps, "indicators": {"quote": [{"close": closes}]}}


def _pre(cutoff: datetime) -> object:
    return pre_window(D, cutoff)


# --- the real after-hours answer ---


def test_the_after_hours_answer_gives_each_stocks_base_and_its_last_complete_bar_by_7_30(fixtures_dir):
    answers = _fixture(fixtures_dir, "spark-1d-post-2026-12-07.json")
    window = post_window(J, POST_CUTOFF)
    got = {symbol: reading(resp, J, window) for symbol, resp in answers.items()}
    assert len(got) == 10 and all(r is not None for r in got.values())
    assert got["TWG"] == Reading(
        base_close=2.23, base_at=_at(J, 16, 0, 0), prev_close=1.7, volume=24858513.0,
        name="Top Wealth Group Holding Limited", price=2.7403, price_at=_at(J, 19, 30), active=42,
        recent=(2.6758, 2.6697, 2.7403),  # the 19:15, 19:20 and 19:25 bars
    )
    assert got["FGL"].price == 1.06 and got["FGL"].price_at == _at(J, 19, 30) and got["FGL"].base_close == 0.883
    # SOS last traded at 16:50: its price is that bar's close, timed at the bar's end
    assert (got["SOS"].price, got["SOS"].price_at, got["SOS"].active) == (3.2565, _at(J, 16, 55), 8)
    assert (got["NCI"].price, got["NCI"].price_at, got["NCI"].active) == (4.03, _at(J, 18, 55), 3)
    # after a 4 PM close, 16:00-19:30 is 42 five-minute bars: the most a stock can have by the cutoff that day
    assert max(r.active for r in got.values()) == 42
    assert got["NCI"].recent == (4.05, 4.09, 4.03)  # 16:00, 17:15 and 18:50: the last three that traded


def test_bars_after_the_cutoff_and_the_live_tick_are_not_read(fixtures_dir):
    resp = _fixture(fixtures_dir, "spark-1d-post-2026-12-07.json")["TWG"]
    at_8 = reading(resp, J, post_window(J, _at(J, 20, 10)))
    # by 8:10 PM the 19:55 bar is complete; the 19:59:59 live tick (2.97) is off the grid and never read
    assert (at_8.price, at_8.price_at, at_8.active) == (2.91, _at(J, 20, 0), 48)


def test_the_two_day_answer_reads_the_same_and_leaves_the_day_before_out(fixtures_dir):
    one_day = _fixture(fixtures_dir, "spark-1d-post-2026-12-07.json")
    two_days = _fixture(fixtures_dir, "spark-2d-post-2026-12-07.json")
    window = post_window(J, POST_CUTOFF)
    assert set(two_days) == {"AAPL", "STEM", "TWG"}
    for symbol, resp in two_days.items():
        assert reading(resp, J, window) == reading(one_day[symbol], J, window)


# --- the base ---


def test_no_base_unless_the_regular_market_time_is_on_j():
    window = _pre(_at(D, 8, 20))
    bars = [(8, 0, 2.5), (8, 5, 2.6), (8, 10, 2.7)]
    assert reading(_resp(bars), J, window) is not None
    # an answer timed on another day (a stale quote, or the regular session already open) has no base
    assert reading(_resp(bars, base_at=_at(date(2026, 12, 4), 16, 0)), J, window) is None
    assert reading(_resp(bars, base_at=_at(D, 9, 30, 5)), J, window) is None
    assert reading(_resp(bars, base_at=False), J, window) is None


@pytest.mark.parametrize("base", [None, 0, -1.0, math.nan, "2.0"])
def test_no_base_without_a_usable_close(base):
    assert reading(_resp([(8, 0, 2.5)], base=base), J, _pre(_at(D, 8, 20))) is None


def test_the_base_time_is_read_in_new_york():
    # 16:00:01 ET on J is 21:00:01 UTC; 23:30 ET on J is 04:30 UTC the next day and still J in New York
    got = reading(_resp([], base_at=_at(J, 23, 30)), J, _pre(_at(D, 8, 20)))
    assert got is not None and got.base_at == _at(J, 23, 30)


def test_previous_close_volume_and_name_are_optional():
    got = reading(_resp([], prev=None, volume=None, name=None, short="ACME SHORT"), J, _pre(_at(D, 8, 20)))
    assert (got.prev_close, got.volume, got.name) == (None, None, "ACME SHORT")
    got = reading(_resp([], prev=0, volume=-5, name=None), J, _pre(_at(D, 8, 20)))
    assert (got.prev_close, got.volume, got.name) == (None, None, None)


# --- the pre-market window, the grid and bars still forming ---


def test_the_last_complete_premarket_bar_is_the_price():
    bars = [(4, 0, 2.1), (8, 5, 2.4), (8, 10, 2.5), (8, 15, 2.6), (8, 16, 40, 2.65)]
    got = reading(_resp(bars), J, _pre(_at(D, 8, 17)))
    # 8:15 is still forming at 8:17 and 8:16:40 is the live tick: the 8:10 bar is the last complete one
    assert (got.price, got.price_at, got.active) == (2.5, _at(D, 8, 15), 3)
    assert got.recent == (2.1, 2.4, 2.5)


def test_recent_holds_the_last_three_traded_closes_oldest_first():
    bars = [(8, 20, 2.8), (6, 0, 2.2), (8, 10, 2.6), (7, 0, 2.4), (8, 15, None)]  # out of order, one without a trade
    got = reading(_resp(bars), J, _pre(_at(D, 8, 30)))
    assert (got.recent, got.price, got.active) == ((2.4, 2.6, 2.8), 2.8, 4)
    assert reading(_resp([(8, 5, 2.5)]), J, _pre(_at(D, 8, 30))).recent == (2.5,)


def test_a_bar_complete_exactly_at_the_cutoff_counts():
    got = reading(_resp([(8, 10, 2.5), (8, 15, 2.6)]), J, _pre(_at(D, 8, 20)))
    assert (got.price, got.price_at, got.active) == (2.6, _at(D, 8, 20), 2)


def test_bars_off_the_grid_are_not_read():
    got = reading(_resp([(8, 5, 2.5), (8, 7, 3.0), (8, 10, 30, 3.1)]), J, _pre(_at(D, 8, 30)))
    assert (got.price, got.active) == (2.5, 1)


def test_the_latest_trade_off_the_grid_names_its_bar_once_the_bar_has_ended():
    resp = _resp([(8, 5, 2.5), (8, 12, 30, 3.1)])
    assert last_trade_bar(resp, _pre(_at(D, 8, 14, 59))) == {}
    assert last_trade_bar(resp, _pre(_at(D, 8, 15))) == {_at(D, 8, 10): 3.1}
    assert reading(resp, J, _pre(_at(D, 8, 15))).price == 2.5  # the lists' own readings do not use it


def test_no_latest_trade_bar_on_the_grid_out_of_the_window_or_without_a_trade():
    assert last_trade_bar(_resp([(8, 5, 2.5), (8, 10, 2.6)]), _pre(_at(D, 8, 30))) == {}
    assert last_trade_bar(_resp([(8, 5, 2.5), (9, 31, 10, 2.6)]), _pre(_at(D, 9, 45))) == {}
    assert last_trade_bar(_resp([(J, 19, 58, 10, 2.6)]), _pre(_at(D, 8, 30))) == {}
    assert last_trade_bar(_resp([]), _pre(_at(D, 8, 30))) == {}


def test_the_latest_trade_is_the_last_entry_with_a_price():
    resp = _resp([(8, 2, 30, 9.9), (8, 5, 2.5), (8, 12, 30, 3.1), (8, 15, None)])
    assert last_trade_bar(resp, _pre(_at(D, 8, 30))) == {_at(D, 8, 10): 3.1}


def test_only_the_session_on_the_session_day_is_read():
    bars = [
        (J, 16, 5, 2.2), (J, 19, 55, 2.3),  # J's after hours: not D's pre-market
        (D, 3, 55, 2.4),  # before 4:00
        (D, 4, 0, 2.5), (D, 9, 25, 2.6),
        (D, 9, 30, 2.9), (D, 9, 35, 3.0),  # the regular session
    ]
    got = reading(_resp(bars), J, _pre(_at(D, 9, 45)))
    assert (got.price, got.price_at, got.active) == (2.6, _at(D, 9, 30), 2)


def test_null_closes_are_no_trade():
    got = reading(_resp([(8, 5, 2.5), (8, 10, None), (8, 15, math.nan)]), J, _pre(_at(D, 8, 30)))
    assert (got.price, got.price_at, got.active) == (2.5, _at(D, 8, 10), 1)


def test_no_trade_in_the_session_still_has_a_base():
    got = reading(_resp([(8, 15, 2.6)]), J, _pre(_at(D, 8, 17)))  # only a forming bar
    assert got == Reading(2.0, _at(J, 16, 0, 1), 1.8, 1_000_000.0, "Acme Corp", None, None, 0)


def test_closes_not_lined_up_with_their_times_give_no_price():
    resp = _resp([(8, 5, 2.5)])
    resp["indicators"]["quote"][0]["close"] = [2.5, 2.6]
    got = reading(resp, J, _pre(_at(D, 8, 30)))
    assert got is not None and (got.price, got.active) == (None, 0)


def test_the_after_hours_window_starts_at_the_days_close():
    early = date(2026, 11, 27)  # the day after Thanksgiving: the close is 1:00 PM
    bars = [(early, 12, 55, 2.0), (early, 13, 0, 2.2), (early, 16, 0, 2.4)]
    got = reading(_resp(bars, base_at=_at(early, 13, 0)), early,
                  post_window(early, _at(early, 19, 30), close=time(13, 0)))
    assert (got.price, got.active) == (2.4, 2)
    assert post_window(J, POST_CUTOFF).start == _at(J, 16, 0)
    assert post_window(J, POST_CUTOFF).end == _at(J, 20, 0)
    assert (_pre(_at(D, 8, 20)).start, _pre(_at(D, 8, 20)).end) == (_at(D, 4, 0), _at(D, 9, 30))


# --- the fetch ---


class Yahoo:
    """A fake spark endpoint answering each asked Yahoo symbol from `responses`; the URLs it saw are kept."""

    def __init__(self, responses: dict[str, dict], fail_if=None) -> None:
        self.responses = responses
        self.fail_if = fail_if
        self.urls: list[str] = []

    @staticmethod
    def asked(url: str) -> list[str]:
        return parse_qs(urlsplit(url).query)["symbols"][0].split(",")

    def __call__(self, url: str) -> str:
        self.urls.append(url)
        symbols = self.asked(url)
        if self.fail_if and self.fail_if(symbols):
            raise HttpError(503)
        result = [{"symbol": s, "response": [self.responses[s]]} for s in symbols if s in self.responses]
        return json.dumps({"spark": {"result": result, "error": None}})


def _client(yahoo, sleeps: list | None = None) -> YahooClient:
    return YahooClient(get=yahoo, sleep=(sleeps.append if sleeps is not None else (lambda s: None)))


def test_the_scan_asks_twenty_symbols_a_request_for_two_days_with_extended_hours():
    symbols = [f"S{i:02d}" for i in range(45)]
    yahoo = Yahoo({s: _resp() for s in symbols})
    sleeps: list[float] = []
    got = yahoo_scan(_client(yahoo, sleeps), symbols)
    assert [len(yahoo.asked(u)) for u in yahoo.urls] == [20, 20, 5]
    for url in yahoo.urls:
        assert url.startswith("https://query2.finance.yahoo.com/v7/finance/spark?")
        q = parse_qs(urlsplit(url).query)
        assert (q["range"], q["interval"], q["includePrePost"]) == (["2d"], ["5m"], ["true"])
    assert QUERY == "range=2d&interval=5m&includePrePost=true"
    assert sleeps == [0.3, 0.3]
    assert sorted(got.answers) == symbols and got.failed == 0 and not got.stopped


def test_the_forecast_settle_asks_the_same_way_with_its_own_range():
    yahoo = Yahoo({"ACME": _resp()})
    got = yahoo_scan(_client(yahoo), ["ACME"], "range=7d&interval=5m&includePrePost=true")
    q = parse_qs(urlsplit(yahoo.urls[0]).query)
    assert (q["symbols"], q["range"], q["interval"], q["includePrePost"]) == (["ACME"], ["7d"], ["5m"], ["true"])
    assert set(got.answers) == {"ACME"}


def test_the_scan_maps_share_classes_to_yahoo_and_back_and_leaves_out_what_yahoo_left_out():
    yahoo = Yahoo({"BRK-B": _resp(), "ACME": _resp()})
    got = yahoo_scan(_client(yahoo), ["BRK.B", "ACME", "GONE"])
    assert yahoo.asked(yahoo.urls[0]) == ["BRK-B", "ACME", "GONE"]
    assert set(got.answers) == {"BRK.B", "ACME"}


def test_a_failed_request_leaves_its_symbols_out_and_the_next_still_asks():
    symbols = [f"S{i:02d}" for i in range(25)]
    yahoo = Yahoo({s: _resp() for s in symbols}, fail_if=lambda asked: "S00" in asked)
    got = yahoo_scan(_client(yahoo), symbols)
    assert sorted(got.answers) == symbols[20:]
    assert (got.failed, got.stopped) == (1, False)


def test_an_answer_not_in_spark_shape_fails_its_request():
    got = yahoo_scan(_client(lambda url: "<html>busy</html>"), ["ACME"])
    assert (got.answers, got.failed) == ({}, 1)


def test_the_scan_stops_after_so_many_failed_requests_in_a_row():
    symbols = [f"S{i:03d}" for i in range(20 * (STOP_AFTER + 5))]
    yahoo = Yahoo({}, fail_if=lambda asked: True)
    got = yahoo_scan(_client(yahoo), symbols)
    # each failed request is tried on both hosts, so count the requests by their first symbol
    assert len({yahoo.asked(u)[0] for u in yahoo.urls}) == STOP_AFTER
    assert (got.answers, got.failed, got.stopped) == ({}, STOP_AFTER, True)
