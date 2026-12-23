import contextlib
from datetime import UTC, date, datetime

import pandas as pd
import pytest

from advisor.collectors.base import DeadlineExceeded, PartialFetch
from advisor.collectors.yfinance_bars import YFinanceBars, day_fill, parse_frame, to_yahoo
from advisor.flags.alpaca import SipBar

AS_OF = datetime(2026, 10, 14, 19, 15, tzinfo=UTC)
NAN = float("nan")
FIELDS = ["Open", "High", "Low", "Close", "Volume"]


def two_ticker_frame() -> pd.DataFrame:
    index = pd.DatetimeIndex([pd.Timestamp("2026-10-12"), pd.Timestamp("2026-10-13")])
    columns = pd.MultiIndex.from_product([["AAPL", "BRK-B"], FIELDS])
    values = [
        [10, 11, 9, 10.5, 1000, NAN, NAN, NAN, NAN, NAN],
        [10.5, 12, 10, 11.5, 2000, 400, 410, 395, 405, 3000],
    ]
    return pd.DataFrame(values, index=index, columns=columns)


def test_to_yahoo_converts_share_class_separator():
    assert to_yahoo("BRK.B") == "BRK-B"
    assert to_yahoo("AAPL") == "AAPL"


def test_fetch_round_trips_share_class_symbols_and_skips_empty_rows():
    calls = []

    def fake_download(tickers, start, end):
        calls.append((tickers, start, end))
        return two_ticker_frame()

    bars = YFinanceBars(download=fake_download).fetch(["BRK.B", "AAPL"], AS_OF)

    assert calls == [(["AAPL", "BRK-B"], date(2025, 9, 9), date(2026, 10, 15))]
    assert [(b.symbol, b.day, b.close, b.source) for b in bars] == [
        ("AAPL", date(2026, 10, 12), 10.5, "yfinance"),
        ("AAPL", date(2026, 10, 13), 11.5, "yfinance"),
        ("BRK.B", date(2026, 10, 13), 405.0, "yfinance"),
    ]


def test_parse_frame_accepts_single_level_columns_for_one_ticker():
    frame = pd.DataFrame(
        [[1.0, 1.2, 0.9, 1.1, 500]],
        index=pd.DatetimeIndex([pd.Timestamp("2026-10-13")]),
        columns=FIELDS,
    )
    bars = parse_frame(frame, {"AAPL": "AAPL"})
    assert [(b.symbol, b.close) for b in bars] == [("AAPL", 1.1)]


def test_parse_frame_handles_empty_frames():
    assert parse_frame(pd.DataFrame(), {"AAPL": "AAPL"}) == []


def test_fetch_raises_when_five_or_more_symbols_all_come_back_empty():
    collector = YFinanceBars(download=lambda tickers, start, end: pd.DataFrame())
    with pytest.raises(RuntimeError, match="yfinance returned no bars for 5 symbols"):
        collector.fetch(["A", "B", "C", "D", "E"], AS_OF)


def test_fetch_allows_empty_results_for_fewer_than_five_symbols():
    collector = YFinanceBars(download=lambda tickers, start, end: pd.DataFrame())
    assert collector.fetch(["A", "B"], AS_OF) == []


def test_to_yahoo_leaves_tsx_symbols_in_yahoos_form():
    assert to_yahoo("RY.TO") == "RY.TO"
    assert to_yahoo("RCI-B.TO") == "RCI-B.TO"


def test_yahoo_is_the_core_price_source_with_a_tsx_canary():
    collector = YFinanceBars()
    assert collector.core is True
    assert "RY.TO" in collector.canary


def test_fetch_reports_partial_when_a_whole_download_comes_back_empty(monkeypatch):
    monkeypatch.setattr("advisor.collectors.yfinance_bars.SYMBOLS_PER_DOWNLOAD", 5)

    def fake_download(tickers, start, end):  # Yahoo throttles the second download silently
        return two_ticker_frame() if "AAPL" in tickers else pd.DataFrame()

    symbols = ["AAPL", "BRK.B", "C", "D", "E", "F", "G", "H", "I", "J"]
    with pytest.raises(PartialFetch, match="1 of 2 Yahoo downloads returned no bars") as caught:
        YFinanceBars(download=fake_download).fetch(symbols, AS_OF)
    assert {b.symbol for b in caught.value.records} == {"AAPL", "BRK.B"}


def test_fetch_stops_after_three_consecutive_empty_downloads(monkeypatch):
    monkeypatch.setattr("advisor.collectors.yfinance_bars.SYMBOLS_PER_DOWNLOAD", 5)
    calls = []

    def fake_download(tickers, start, end):  # Yahoo answers the first download, then refuses
        calls.append(tickers)
        return two_ticker_frame() if len(calls) == 1 else pd.DataFrame()

    symbols = ["AAPL", "BRK.B"] + [f"S{i:02d}" for i in range(28)]
    with pytest.raises(PartialFetch, match="stopped after 3 consecutive empty Yahoo downloads; "
                       "2 of 6 not tried") as caught:
        YFinanceBars(download=fake_download).fetch(symbols, AS_OF)
    assert len(calls) == 4
    assert {b.symbol for b in caught.value.records} == {"AAPL", "BRK.B"}


def test_fetch_stopping_with_no_bars_at_all_raises_runtime_error(monkeypatch):
    monkeypatch.setattr("advisor.collectors.yfinance_bars.SYMBOLS_PER_DOWNLOAD", 5)
    calls = []

    def fake_download(tickers, start, end):
        calls.append(tickers)
        return pd.DataFrame()

    symbols = [f"S{i:02d}" for i in range(30)]
    with pytest.raises(RuntimeError, match="stopped after 3 consecutive empty Yahoo downloads; "
                       "3 of 6 not tried"):
        YFinanceBars(download=fake_download).fetch(symbols, AS_OF)
    assert len(calls) == 3


def test_fetch_stops_at_the_run_deadline_with_what_it_has(monkeypatch):
    monkeypatch.setattr("advisor.collectors.yfinance_bars.SYMBOLS_PER_DOWNLOAD", 5)
    lefts = iter([60.0, 0.0])  # time left before the first and the second download
    monkeypatch.setattr("advisor.collectors.yfinance_bars.time_left", lambda: next(lefts))
    calls = []

    def fake_download(tickers, start, end):
        calls.append(tickers)
        return two_ticker_frame()

    symbols = ["AAPL", "BRK.B", "C", "D", "E", "F", "G", "H", "I", "J"]
    with pytest.raises(PartialFetch, match="run time budget exhausted; 1 of 2 not tried") as caught:
        YFinanceBars(download=fake_download).fetch(symbols, AS_OF)
    assert len(calls) == 1
    assert {b.symbol for b in caught.value.records} == {"AAPL", "BRK.B"}


def test_fetch_past_the_deadline_before_any_download_raises(monkeypatch):
    monkeypatch.setattr("advisor.collectors.yfinance_bars.time_left", lambda: 0.0)

    def must_not_download(tickers, start, end):
        raise AssertionError("downloaded past the deadline")

    with pytest.raises(DeadlineExceeded, match="run time budget exhausted; 1 of 1 not tried"):
        YFinanceBars(download=must_not_download).fetch(["AAPL"], AS_OF)


def test_bars_reach_back_far_enough_for_the_models_features():
    asked = []

    def download(tickers, start, end):
        asked.append(start)
        return pd.DataFrame()

    with contextlib.suppress(Exception):  # an empty answer may raise; only the window matters here
        YFinanceBars(download=download).fetch(["AAPL", "MSFT"], datetime(2026, 10, 26, 13, tzinfo=UTC))
    assert asked == [date(2025, 9, 21)]  # 400 days before 2026-10-26 ET


# Yahoo's daily bar on the last session sometimes comes back with its volume but no open, high, low or close, even the
# next morning (Dec 15 on 2026-12-16, Dec 22 on 2026-12-23: every stock, AAPL included), so the +5% and Spike lists
# skipped. Such a bar on a past session takes that session's prices from a fill (Alpaca's daily bars) and keeps
# Yahoo's volume.
def blank_frame(*, blank_volume: float = 2000.0) -> pd.DataFrame:
    index = pd.DatetimeIndex([pd.Timestamp("2026-10-12"), pd.Timestamp("2026-10-13")])
    columns = pd.MultiIndex.from_product([["AAPL", "BRK-B", "RY.TO"], FIELDS])
    values = [
        [10, 11, 9, 10.5, 1000, 400, 410, 395, 405, 3000, 80, 81, 79, 80.5, 500],
        [NAN, NAN, NAN, NAN, blank_volume, NAN, NAN, NAN, NAN, 3100, NAN, NAN, NAN, NAN, 600],
    ]
    return pd.DataFrame(values, index=index, columns=columns)


def day_bar(close: float, *, open_: float | None = 10.4, low: float | None = 10.0) -> SipBar:
    return SipBar(datetime(2026, 10, 13, 4, 0, tzinfo=UTC), 12.0, close, 2100.0, low, None, open_)


def test_a_blank_bar_on_a_past_session_takes_its_prices_from_the_fill_and_keeps_yahoos_volume():
    asked = []

    def fill(symbols, day):
        asked.append((list(symbols), day))
        return {"AAPL": day_bar(11.5), "BRK.B": day_bar(406.0, open_=404.0, low=401.0)}

    collector = YFinanceBars(download=lambda tickers, start, end: blank_frame(), fill=fill)
    bars = collector.fetch(["AAPL", "BRK.B", "RY.TO"], AS_OF)
    assert asked == [(["AAPL", "BRK.B"], date(2026, 10, 13))]  # US stocks only: Alpaca has no TSX
    on_13 = {(b.symbol, b.open, b.high, b.low, b.close, b.volume, b.source) for b in bars if b.day == date(2026, 10, 13)}
    assert on_13 == {
        ("AAPL", 10.4, 12.0, 10.0, 11.5, 2000.0, "alpaca"),
        ("BRK.B", 404.0, 12.0, 401.0, 406.0, 3100.0, "alpaca"),
    }
    assert (collector.filled, collector.fill_error) == (2, None)


def test_a_bar_without_a_volume_either_is_no_bar_and_is_not_filled():
    asked = []
    collector = YFinanceBars(download=lambda tickers, start, end: blank_frame(blank_volume=NAN),
                             fill=lambda symbols, day: asked.append(list(symbols)) or {})
    bars = collector.fetch(["AAPL"], AS_OF)
    assert asked == []  # AAPL's blank bar has no volume; BRK-B and RY.TO were not asked
    assert [b.day for b in bars if b.symbol == "AAPL"] == [date(2026, 10, 12)]


def test_todays_bar_is_never_filled_it_is_still_trading():
    asked = []
    collector = YFinanceBars(download=lambda tickers, start, end: blank_frame(),
                             fill=lambda symbols, day: asked.append(day) or {})
    collector.fetch(["AAPL"], datetime(2026, 10, 13, 19, 15, tzinfo=UTC))  # 3:15 PM ET on the 13th
    assert asked == []


def test_a_stock_the_fill_does_not_have_or_gives_no_open_or_low_stays_out():
    collector = YFinanceBars(download=lambda tickers, start, end: blank_frame(),
                             fill=lambda symbols, day: {"BRK.B": day_bar(406.0, open_=None)})
    bars = collector.fetch(["AAPL", "BRK.B"], AS_OF)
    assert [(b.symbol, b.day) for b in bars] == [("AAPL", date(2026, 10, 12)), ("BRK.B", date(2026, 10, 12))]
    assert collector.filled == 0


def test_a_failed_fill_leaves_the_blank_bars_out_and_names_the_error():
    def fill(symbols, day):
        raise RuntimeError("alpaca down")

    collector = YFinanceBars(download=lambda tickers, start, end: blank_frame(), fill=fill)
    bars = collector.fetch(["AAPL", "BRK.B"], AS_OF)
    assert {b.day for b in bars} == {date(2026, 10, 12)}
    assert (collector.filled, collector.fill_error) == (0, "RuntimeError: alpaca down")


def test_without_a_fill_a_blank_bar_is_left_out_as_before():
    collector = YFinanceBars(download=lambda tickers, start, end: blank_frame())
    assert {b.day for b in collector.fetch(["AAPL", "BRK.B"], AS_OF)} == {date(2026, 10, 12)}
    assert (collector.filled, collector.fill_error) == (0, None)


def test_day_fill_asks_alpacas_daily_bars_for_the_whole_et_day_and_keeps_that_days_bar():
    asked = []

    def fetch(symbols, start, end):
        asked.append((list(symbols), start, end))
        return {"AAPL": [day_bar(11.5)], "ZED": [SipBar(datetime(2026, 10, 14, 4, 0, tzinfo=UTC), 2.0, 1.9, 9.0, 1.8,
                                                         None, 1.85)]}

    assert day_fill(None) is None
    got = day_fill(fetch)(["AAPL", "ZED"], date(2026, 10, 13))
    assert asked == [(["AAPL", "ZED"], datetime(2026, 10, 13, 4, 0, tzinfo=UTC), datetime(2026, 10, 14, 4, 0, tzinfo=UTC))]
    assert got == {"AAPL": day_bar(11.5)}  # ZED's bar is the 14th's: not the day asked
