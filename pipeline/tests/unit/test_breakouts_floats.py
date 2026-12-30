"""The Breakouts float reading, with fakes only (no network, no database): what an alert's float is worth, which source
a reading gets, how often an alert is asked again, and the Yahoo session kept for a run."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest

from advisor.breakouts import floats, store
from advisor.spikes.floats import FloatPass, FloatReading

D = date(2026, 12, 30)
NOW = datetime(2026, 12, 30, 14, 33, 5, tzinfo=UTC)  # 9:33 in New York


def reading(shares: float | None, shares_out: float | None = 5e6, read_on: date = D) -> FloatReading:
    return FloatReading(float_shares=shares, shares_out=shares_out, market_cap=None, short_pct=None, read_on=read_on)


class Table:
    """The day's alerts as the store has them: symbol -> last close, and the readings written."""

    def __init__(self, monkeypatch, closes):
        self.closes = dict(closes)
        self.written: dict[str, tuple] = {}
        monkeypatch.setattr(store, "without_float", self.without_float)
        monkeypatch.setattr(store, "set_float", self.set_float)

    def without_float(self, conn, day):
        assert day == D
        return [{"symbol": s, "prev_close": c} for s, c in self.closes.items() if s not in self.written]

    def set_float(self, conn, day, symbol, *, shares, source, value, at):
        assert day == D and symbol not in self.written
        self.written[symbol] = (shares, source, value, at)


class Yahoo:
    """A lookup that records what it was given; `answers` is changed by the test between checks. It asks the first
    `reach` symbols only, as one whose time budget is spent."""

    def __init__(self, answers=None, error=None, reach=None):
        self.reach = reach
        self.answers = answers or {}
        self.error = error
        self.asked: list[list[str]] = []

    def __call__(self, symbols):
        self.asked.append(list(symbols))
        if self.error is not None:
            raise self.error
        asked = list(symbols)[:self.reach]
        found = {s: self.answers[s] for s in asked if s in self.answers}
        return FloatPass(found, len(asked), None if len(asked) == len(symbols) else "budget")


def none_saved(symbols):
    return {}


@pytest.mark.parametrize(("shares", "close", "value"), [
    (2_000_000.0, 1.5, 3_000_000.0),
    (2_000_000.0, Decimal("1.5"), 3_000_000.0),  # the database's numeric
    (None, 1.5, None),
    (2_000_000.0, None, None),
    (0.0, 1.5, None),
    (-1.0, 1.5, None),
    (2_000_000.0, 0, None),
    (2_000_000.0, -1.0, None),
])
def test_a_float_is_worth_its_shares_at_the_last_close_when_both_are_known(shares, close, value):
    assert floats.float_value(shares, close) == value


def test_yahoo_s_answers_are_stored_with_a_float_or_as_none(monkeypatch):
    t = Table(monkeypatch, {"AAA": Decimal("1.5"), "NOFL": 2.0, "ZERO": 2.0, "NOCL": None})
    yahoo = Yahoo({"AAA": reading(2e6), "NOFL": reading(None), "ZERO": reading(0.0), "NOCL": reading(1e6)})
    assert floats.fill(None, D, NOW, yahoo, {}, none_saved) == {"floats": 4}
    assert t.written == {
        "AAA": (2e6, "yahoo", 3e6, NOW),
        "NOFL": (None, "none", None, NOW),
        "ZERO": (None, "none", None, NOW),  # a float of 0 is no float
        "NOCL": (1e6, "yahoo", None, NOW),  # no last close: a float, no value
    }


def test_a_row_already_read_is_never_asked_again(monkeypatch):
    t = Table(monkeypatch, {"AAA": 1.0})
    yahoo = Yahoo({"AAA": reading(2e6)})
    tries: dict[str, int] = {}
    floats.fill(None, D, NOW, yahoo, tries, none_saved)
    t.closes["BBB"] = 1.0
    floats.fill(None, D, NOW, yahoo, tries, none_saved)
    assert yahoo.asked == [["AAA"], ["BBB"]]
    yahoo.answers["BBB"] = reading(3e6)
    floats.fill(None, D, NOW, yahoo, tries, none_saved)
    assert floats.fill(None, D, NOW, yahoo, tries, none_saved) == {"floats": 0}
    assert yahoo.asked == [["AAA"], ["BBB"], ["BBB"]]  # nothing unread: Yahoo is not asked at all


def test_no_answer_is_asked_again_and_the_third_time_a_saved_reading_is_used(monkeypatch):
    t = Table(monkeypatch, {"FRESH": 1.0, "LIMIT": 1.0, "OLD": 1.0, "NEVER": 1.0, "NOFL": 1.0})
    saved = {
        "FRESH": reading(2e6, read_on=D - timedelta(days=3)),
        "LIMIT": reading(3e6, read_on=D - timedelta(days=30)),
        "OLD": reading(4e6, read_on=D - timedelta(days=31)),
        "NOFL": reading(None, read_on=D - timedelta(days=3)),
    }
    asked_saved = []

    def saved_of(symbols):
        asked_saved.append(list(symbols))
        return saved

    yahoo, tries = Yahoo({"NEVER": reading(None, None)}), {}  # NEVER: a refusal (neither a float nor shares out)
    for _ in range(floats.FLOAT_TRIES - 1):
        assert floats.fill(None, D, NOW, yahoo, tries, saved_of) == {"floats": 0}
    assert t.written == {} and asked_saved == []
    assert floats.fill(None, D, NOW, yahoo, tries, saved_of) == {"floats": 5}
    assert {s: w[:3] for s, w in t.written.items()} == {
        "FRESH": (2e6, "saved", 2e6), "LIMIT": (3e6, "saved", 3e6), "OLD": (None, "unknown", None),
        "NEVER": (None, "unknown", None), "NOFL": (None, "none", None),
    }
    assert len(yahoo.asked) == 3 and asked_saved == [["FRESH", "LIMIT", "OLD", "NEVER", "NOFL"]]


def test_the_saved_reading_s_age_is_counted_on_new_york_s_calendar(monkeypatch):
    t = Table(monkeypatch, {"AAA": 1.0})
    saved = lambda symbols: {"AAA": reading(2e6, read_on=D - timedelta(days=30))}  # noqa: E731
    late = datetime(2026, 12, 31, 2, 0, tzinfo=UTC)  # still Dec 30 in New York
    floats.fill(None, D, late, Yahoo(), {"AAA": floats.FLOAT_TRIES - 1}, saved)
    assert t.written["AAA"][1] == "saved"


def test_a_lookup_that_raises_writes_nothing_says_so_and_counts_the_try(monkeypatch):
    t = Table(monkeypatch, {"AAA": 1.0})
    yahoo, tries = Yahoo(error=RuntimeError("no crumb: HTTP 429")), {}
    out = floats.fill(None, D, NOW, yahoo, tries, none_saved)
    assert out == {"floats": 0, "float_error": "RuntimeError: no crumb: HTTP 429"}
    assert t.written == {} and tries == {"AAA": 1}
    floats.fill(None, D, NOW, yahoo, tries, none_saved)
    out = floats.fill(None, D, NOW, yahoo, tries, none_saved)
    assert out["floats"] == 1 and "float_error" in out and t.written["AAA"][1] == "unknown"


def test_a_check_asks_for_eight_alerts_at_most_and_the_rest_wait_for_the_next(monkeypatch):
    symbols = [f"S{i:02d}" for i in range(12)]
    t = Table(monkeypatch, dict.fromkeys(symbols, 1.0))
    yahoo, tries = Yahoo({s: reading(2e6) for s in symbols}), {}
    assert floats.FLOATS_A_CHECK == 8
    assert floats.fill(None, D, NOW, yahoo, tries, none_saved) == {"floats": 8}
    assert yahoo.asked == [symbols[:8]] and list(tries) == symbols[:8]  # a waiting alert's tries are not raised
    assert list(t.written) == symbols[:8]
    assert floats.fill(None, D, NOW, yahoo, tries, none_saved) == {"floats": 4}
    assert yahoo.asked[1] == symbols[8:] and tries == dict.fromkeys(symbols, 1)


def test_an_alert_the_lookup_never_reached_keeps_its_tries_and_is_asked_at_the_next_check(monkeypatch):
    symbols = [f"S{i}" for i in range(8)]
    t = Table(monkeypatch, dict.fromkeys(symbols, 1.0))
    yahoo, tries = Yahoo({s: reading(2e6) for s in symbols}, reach=4), {}
    tries.update(dict.fromkeys(symbols[4:], floats.FLOAT_TRIES - 1))  # one more try would be their last
    assert floats.fill(None, D, NOW, yahoo, tries, none_saved) == {"floats": 4}
    assert list(t.written) == symbols[:4]  # the others are not stored as unknown: they were never asked
    assert tries == dict.fromkeys(symbols[:4], 1) | dict.fromkeys(symbols[4:], floats.FLOAT_TRIES - 1)
    assert floats.fill(None, D, NOW, yahoo, tries, none_saved) == {"floats": 4}
    assert yahoo.asked[1] == symbols[4:] and {w[1] for w in t.written.values()} == {"yahoo"}


def test_one_alert_can_be_read_alone_and_then_left_out_of_the_check_s_other_reads(monkeypatch):
    symbols = [f"S{i:02d}" for i in range(12)]
    t = Table(monkeypatch, dict.fromkeys(symbols, 1.0))
    yahoo, tries = Yahoo({s: reading(2e6) for s in symbols[1:]}), {}  # no answer for the first
    assert floats.fill(None, D, NOW, yahoo, tries, none_saved, only="S00") == {"floats": 0}
    assert floats.fill(None, D, NOW, yahoo, tries, none_saved, skip="S00") == {"floats": 8}
    assert yahoo.asked == [["S00"], symbols[1:9]] and tries == dict.fromkeys(symbols[:9], 1)
    t.written["S00"] = (None, "none", None, NOW)
    assert floats.fill(None, D, NOW, yahoo, tries, none_saved, only="S00") == {"floats": 0}  # read: not asked
    assert len(yahoo.asked) == 2


def test_a_failed_saved_read_keeps_what_yahoo_answered(monkeypatch):
    t = Table(monkeypatch, {"GONE": 1.0, "AAA": 1.0})

    def broken(symbols):
        raise OSError("down")

    with pytest.raises(OSError):
        floats.fill(None, D, NOW, Yahoo({"AAA": reading(2e6)}), {"GONE": 2}, broken)
    assert list(t.written) == ["AAA"]


class Summary:
    def info(self, symbol):
        if symbol == "BAD":
            raise RuntimeError("HTTP 404")
        return {"floatShares": 2e6, "sharesOutstanding": 5e6}


def test_the_yahoo_session_is_opened_at_the_first_read_and_kept():
    opened = []

    def opener():
        opened.append(1)
        return Summary()

    lookup = floats.yahoo_lookup(opener)
    assert opened == []
    assert {s: r.float_shares for s, r in lookup(["AAA", "BAD"]).found.items()} == {"AAA": 2e6}  # answered symbols only
    assert set(lookup(["BBB"]).found) == {"BBB"} and lookup(["AAA", "BAD"]).asked == 2
    assert opened == [1]


def test_a_session_that_fails_to_open_is_tried_again_at_the_next_read():
    tries = []

    def opener():
        tries.append(1)
        if len(tries) == 1:
            raise RuntimeError("no crumb")
        return Summary()

    lookup = floats.yahoo_lookup(opener)
    with pytest.raises(RuntimeError, match="no crumb"):
        lookup(["AAA"])
    assert set(lookup(["AAA"]).found) == {"AAA"} and set(lookup(["AAA"]).found) == {"AAA"} and len(tries) == 2


def test_a_session_that_answers_nothing_is_replaced_at_the_next_read_and_one_that_answers_is_kept():
    opened = []

    def opener():
        opened.append(1)
        return Summary()

    lookup = floats.yahoo_lookup(opener)
    got = lambda symbols: set(lookup(symbols).found)  # noqa: E731
    assert got([]) == set() and got(["AAA", "BAD"]) == {"AAA"} and got(["AAA"]) == {"AAA"}
    assert len(opened) == 1  # one refusal among answers, or nothing asked, is not a dead session
    assert got(["BAD"]) == set() and len(opened) == 1
    assert got(["AAA"]) == {"AAA"} and len(opened) == 2
    assert got(["AAA"]) == {"AAA"} and len(opened) == 2


def test_a_read_that_raises_drops_the_session_too(monkeypatch):
    opened, fail = [], [True]
    real = floats.yahoo_float_pass

    def broken(**kw):
        if fail.pop() if fail else False:
            raise OSError("the session broke")
        return real(**kw)

    monkeypatch.setattr(floats, "yahoo_float_pass", broken)
    lookup = floats.yahoo_lookup(lambda: opened.append(1) or Summary())
    with pytest.raises(OSError, match="broke"):
        lookup(["AAA"])
    assert lookup(["AAA"]).found.keys() == {"AAA"} and len(opened) == 2


def test_the_job_s_own_yahoo_session_gives_each_request_five_seconds(monkeypatch):
    from curl_cffi import requests as curl

    calls = []

    class Answer:
        def __init__(self, text):
            self.status_code, self.text = 200, text

    class Session:
        def __init__(self, **kw):
            assert kw == {"impersonate": "chrome"}

        def get(self, url, **kw):
            calls.append((url.split("?")[0].rsplit("/", 1)[-1], kw["timeout"]))
            if url.endswith("getcrumb"):
                return Answer("crumb")
            return Answer('{"quoteSummary": {"result": [{"defaultKeyStatistics": {"floatShares": {"raw": 2000000}}}]}}')

    monkeypatch.setattr(curl, "Session", Session)
    assert floats.yahoo_lookup()(["AAA"]).found["AAA"].float_shares == 2e6
    # what the first-breakout email can wait for: the session's two requests and one read
    assert calls == [("fc.yahoo.com", 5.0), ("getcrumb", 5.0), ("AAA", 5.0)]
