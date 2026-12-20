import contextlib
import json
from datetime import UTC, date, datetime, timedelta

import pytest

from advisor.daytrade.scan import Listing
from advisor.models import DailyBar, Market
from advisor.spikes import evening
from advisor.spikes.evening import EVENING_BUDGET, evening_floats, evening_j
from advisor.spikes.floats import FloatPass

J = date(2026, 12, 3)
EVENING = datetime(2026, 12, 3, 22, 30, tzinfo=UTC)  # Thursday 5:30 PM EST: J is Thu 2026-12-03


@pytest.mark.parametrize(("now", "j"), [
    (datetime(2026, 12, 7, 22, 30, tzinfo=UTC), date(2026, 12, 7)),   # Mon 5:30 PM EST
    (datetime(2026, 12, 7, 21, 30, tzinfo=UTC), date(2026, 12, 7)),   # 4:30 PM: 30 minutes after the close
    (datetime(2026, 12, 7, 21, 29, tzinfo=UTC), date(2026, 12, 4)),   # 4:29 PM: Friday's session
    (datetime(2026, 12, 8, 5, 30, tzinfo=UTC), date(2026, 12, 7)),    # Tue 0:30 AM: Monday's session
    (datetime(2026, 12, 5, 15, 0, tzinfo=UTC), date(2026, 12, 4)),    # Saturday: Friday's session again
    (datetime(2026, 11, 27, 18, 30, tzinfo=UTC), date(2026, 11, 27)),  # 1:30 PM after a 1:00 PM early close
    (datetime(2026, 11, 27, 18, 29, tzinfo=UTC), date(2026, 11, 25)),  # before it: Wednesday (Thanksgiving shut)
])
def test_j_is_the_latest_session_closed_at_least_thirty_minutes_ago(now, j):
    assert evening_j(now) == j


@pytest.mark.parametrize(("summary", "code"), [
    ({"saved": 1}, 0), ({"saved": 0, "failed": "x"}, 1), ({"saved": 1, "settle_error": "RuntimeError: x"}, 1)])
def test_main_prints_one_json_line_and_fails_on_a_failed_summary_or_settle(monkeypatch, capsys, summary, code):
    given: list[dict] = []
    monkeypatch.setattr(evening, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(evening, "evening_floats", lambda conn, now_utc, **kwargs: given.append(kwargs) or summary)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert evening.main() == code
    out = capsys.readouterr().out
    assert len(out.splitlines()) == 1
    assert json.loads(out) == summary
    assert [list(kwargs) for kwargs in given] == [["splits"]] and callable(given[0]["splits"])  # Yahoo's split events


def _hot_bars(symbol: str) -> list[DailyBar]:
    """60 weekdays at $2.00 on 1M shares ending J, the last close up 32% (heat)."""
    days, day = [], J
    while len(days) < 60:
        if day.weekday() < 5:
            days.append(day)
        day -= timedelta(days=1)
    bars = [DailyBar(symbol=symbol, day=d, open=2.0, high=2.04, low=1.96, close=2.0, volume=1_000_000.0,
                     source="yfinance") for d in reversed(days)]
    bars[-1] = DailyBar(symbol=symbol, day=J, open=2.0, high=2.7, low=1.96, close=2.64, volume=1_000_000.0,
                        source="yfinance")
    return bars


class _Conn:
    def transaction(self):
        return contextlib.nullcontext()


class _Reader:  # stands in for YahooSummary: an own session whose crumb comes
    def info(self, symbol):
        return {}

    def probe(self, symbol):
        return "HTTP 200"


def _defaults(monkeypatch, open_reader):
    """The job with its defaults faked: (its summary, each event in order, each pass's arguments, each list asked)."""
    events, passes, asked = [], [], []

    class Bars:  # stands in for YFinanceBars
        def fetch(self, symbols, as_of):
            events.append(("bars", list(symbols), as_of))
            return _hot_bars("HOT")

    class Summary:  # stands in for YahooSummary
        @staticmethod
        def open():
            events.append("crumb")
            return open_reader()

    def float_pass(**kwargs):  # stands in for yahoo_float_pass
        passes.append(kwargs)
        def read(symbols):
            asked.append(list(symbols))
            events.append("floats")
            return FloatPass({}, len(symbols), None)

        return read

    monkeypatch.setattr(evening, "YFinanceBars", Bars)
    monkeypatch.setattr(evening, "YahooSummary", Summary)
    monkeypatch.setattr(evening, "yahoo_float_pass", float_pass)
    monkeypatch.setattr(evening.repo, "daytrade_listings", lambda conn: [Listing("HOT", Market.US)])
    monkeypatch.setattr(evening.repo, "saved_floats", lambda conn, symbols: {})
    monkeypatch.setattr(evening.repo, "save_floats", lambda conn, rows: None)
    def settle(conn, series, universe, j_day, splits, fetch, now_utc):  # stands in for settle_lists
        events.append(("settle", sorted(series), list(universe), j_day))
        return {"plus5": {}, "spikes": {}}

    monkeypatch.setattr(evening, "settle_lists", settle)
    return evening_floats(_Conn(), EVENING), events, passes, asked


def test_the_defaults_fetch_an_own_crumb_before_the_yahoo_bars_and_read_with_it_for_600_seconds(monkeypatch):
    reader = _Reader()
    got, events, passes, asked = _defaults(monkeypatch, lambda: reader)
    # the crumb before the bar download, whose 404s churn yfinance's; the settle from those bars, after the floats
    assert events == ["crumb", ("bars", ["HOT"], EVENING), "floats", ("settle", ["HOT"], ["HOT"], J)]
    assert passes == [{"info": reader.info, "probe": reader.probe, "budget": EVENING_BUDGET}]
    assert EVENING_BUDGET == 600.0  # no `today`: the New York date
    assert asked == [["HOT"]] and got["heat"] == 1 and "crumb_error" not in got


def test_without_an_own_crumb_the_pass_reads_through_yfinance_and_the_summary_says_why(monkeypatch):
    def refused():
        raise RuntimeError("no crumb: HTTP 429 Too Many Requests")

    got, events, passes, asked = _defaults(monkeypatch, refused)
    assert events == ["crumb", ("bars", ["HOT"], EVENING), "floats", ("settle", ["HOT"], ["HOT"], J)]
    assert passes == [{"budget": EVENING_BUDGET}]
    assert got["crumb_error"] == "RuntimeError: no crumb: HTTP 429 Too Many Requests"
    assert asked == [["HOT"]] and got["heat"] == 1
