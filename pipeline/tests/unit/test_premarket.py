import json
import logging
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlsplit

import pytest

from advisor.daytrade.bars import HttpError, YahooClient
from advisor.flags.alpaca import SipBar
from advisor.models import ET
from advisor.premarket import FAILED, PROBE, Quote, quotes_for, with_fallback, yahoo_premarket

DAY = (2026, 12, 1)


def _at(hh: int, mm: int, ss: int = 0, day: tuple[int, int, int] = DAY) -> datetime:
    return datetime(*day, hh, mm, ss, tzinfo=ET)


def _item(sym: str, bars, prev=10.0, chart_prev=9.0, day=DAY) -> dict:
    """One symbol's spark answer in Yahoo's shape: bars are (hh, mm[, ss], close)."""
    meta: dict = {"symbol": sym, "dataGranularity": "5m", "range": "1d", "hasPrePostMarketData": True}
    if prev is not None:
        meta["previousClose"] = prev
    if chart_prev is not None:
        meta["chartPreviousClose"] = chart_prev
    stamps = [int(_at(*b[:-1], day=day).timestamp()) for b in bars]
    closes = [b[-1] for b in bars]
    return {
        "symbol": sym,
        "response": [{"meta": meta, "timestamp": stamps, "indicators": {"quote": [{"close": closes}]}}],
    }


def _spark(items) -> str:
    return json.dumps({"spark": {"result": list(items), "error": None}})


class Yahoo:
    """A fake spark endpoint: answers each asked symbol from `items`; the URLs it saw are kept."""

    def __init__(self, items=None, fail_if=None) -> None:
        self.items = items or {}
        self.fail_if = fail_if
        self.urls: list[str] = []

    def asked(self, url: str) -> list[str]:
        return parse_qs(urlsplit(url).query)["symbols"][0].split(",")

    def __call__(self, url: str) -> str:
        self.urls.append(url)
        syms = self.asked(url)
        if self.fail_if and self.fail_if(syms):
            raise HttpError(503)
        return _spark(self.items[s] for s in syms if s in self.items)


def _fetch(yahoo, now, sleeps=None):
    client = YahooClient(get=yahoo, sleep=(sleeps.append if sleeps is not None else (lambda s: None)))
    return yahoo_premarket(client, lambda: now)


def test_last_complete_premarket_bar_priced():
    bars = [(4, 0, 9.5), (8, 5, 10.0), (8, 10, 11.0), (8, 15, 12.0), (8, 16, 40, 12.5)]
    got = _fetch(Yahoo({"ABC": _item("ABC", bars)}), _at(8, 17))(["ABC"])
    # 8:15 is still forming at 8:17 and 8:16:40 is the live tick: the 8:10 bar is the last complete one
    assert got == {"ABC": Quote("priced", 11.0, None, _at(8, 15))}
    assert got["ABC"].move is None  # the move is the caller's, from its own previous close (quotes_for)


def test_regular_session_bars_ignored():
    bars = [(9, 20, 11.0), (9, 25, 11.5), (9, 30, 13.0), (9, 35, 14.0)]
    got = _fetch(Yahoo({"ABC": _item("ABC", bars)}), _at(9, 42))(["ABC"])
    assert got["ABC"] == Quote("priced", 11.5, None, _at(9, 30))


def test_a_bar_complete_exactly_at_the_fetch_counts():
    got = _fetch(Yahoo({"ABC": _item("ABC", [(8, 10, 11.0), (8, 15, 12.0)])}), _at(8, 20))(["ABC"])
    assert got["ABC"].price == 12.0


def test_null_closes_skipped():
    got = _fetch(Yahoo({"ABC": _item("ABC", [(8, 5, 11.0), (8, 10, None)])}), _at(8, 30))(["ABC"])
    assert got["ABC"].price == 11.0


def test_no_premarket_bars_is_no_trades():
    items = {
        "EMPTY": _item("EMPTY", []),
        "NULLS": _item("NULLS", [(8, 5, None), (8, 10, None)]),
        "LATE": _item("LATE", [(8, 15, 12.0)]),  # only a forming bar
        "OLD": _item("OLD", [(8, 5, 11.0), (16, 5, 11.2)], day=(2026, 11, 30)),  # yesterday's bars
    }
    got = _fetch(Yahoo(items), _at(8, 17))(list(items))
    assert {s: q.status for s, q in got.items()} == dict.fromkeys(items, "no_trades")
    assert all(q.price is None and q.at is None and q.move is None for q in got.values())
    assert got["EMPTY"].prev_close is None  # the caller supplies the previous close


def test_symbol_missing_from_the_answer_failed():
    yahoo = Yahoo({"ABC": _item("ABC", [(8, 5, 11.0)])})
    got = _fetch(yahoo, _at(8, 17))(["ABC", "GONE"])
    assert got["ABC"].status == "priced"
    assert got["GONE"] == Quote("failed", None, None, None)
    assert got["GONE"].move is None


def test_failed_batch_leaves_the_other_batch_fine(caplog):
    syms = [f"S{i:02d}" for i in range(25)]
    yahoo = Yahoo({s: _item(s, [(8, 5, 11.0)]) for s in syms}, fail_if=lambda asked: "S00" in asked)
    with caplog.at_level(logging.WARNING, logger="advisor.premarket"):
        got = _fetch(yahoo, _at(8, 17))(syms)
    assert [got[s].status for s in syms] == ["failed"] * 20 + ["priced"] * 5
    # the failed batch is logged once, with its symbols and Yahoo's error, so a bad morning can be traced
    [rec] = caplog.records
    assert rec.levelno == logging.WARNING
    assert ",".join(syms[:20]) in rec.getMessage() and "HTTP 503" in rec.getMessage()
    assert "S20" not in rec.getMessage()


def test_an_answer_not_in_spark_shape_fails_its_batch():
    got = _fetch(lambda url: "<html>busy</html>", _at(8, 17))(["ABC"])
    assert got == {"ABC": Quote("failed", None, None, None)}


def test_45_symbols_take_3_requests():
    syms = [f"S{i:02d}" for i in range(45)]
    yahoo = Yahoo({s: _item(s, [(8, 5, 11.0)]) for s in syms})
    sleeps: list[float] = []
    got = _fetch(yahoo, _at(8, 17), sleeps)(syms)
    assert len(yahoo.urls) == 3
    assert [len(yahoo.asked(u)) for u in yahoo.urls] == [20, 20, 5]
    assert sorted(s for u in yahoo.urls for s in yahoo.asked(u)) == syms
    for u in yahoo.urls:
        assert u.startswith("https://query2.finance.yahoo.com/v7/finance/spark?")
        q = parse_qs(urlsplit(u).query)
        assert (q["range"], q["interval"], q["includePrePost"]) == (["1d"], ["5m"], ["true"])
    assert sleeps == [0.3, 0.3]  # the client's pause between requests
    assert all(q.status == "priced" for q in got.values()) and len(got) == 45


def test_the_fetcher_leaves_the_previous_close_to_the_caller():
    """Before the open Yahoo's previousClose is the close two sessions back (owner report 2026-12-02: AMBR's read
    $0.643, not the day before's $1.43), so the fetcher reads no previous close and gives no move."""
    items = {"AMBR": _item("AMBR", [(8, 15, 1.18)], prev=0.643, chart_prev=0.643)}
    got = _fetch(Yahoo(items), _at(8, 22))(["AMBR"])["AMBR"]
    assert (got.status, got.price, got.prev_close, got.move) == ("priced", 1.18, None, None)


def test_falling_price_gives_a_negative_move():
    fetch = _fetch(Yahoo({"ABC": _item("ABC", [(8, 5, 9.0)])}), _at(8, 17))
    assert quotes_for(fetch, ["ABC"], {"ABC": 10.0})[0][0].move == pytest.approx(-0.10)


def test_share_class_asked_in_yahoo_form_keyed_as_given():
    yahoo = Yahoo({"BRK-B": _item("BRK-B", [(8, 5, 11.0)])})
    got = _fetch(yahoo, _at(8, 17))(["BRK.B"])
    assert yahoo.asked(yahoo.urls[0]) == ["BRK-B"]
    assert list(got) == ["BRK.B"] and got["BRK.B"].status == "priced"


def test_utc_clock_read_in_new_york_time():
    bars = [(8, 5, 11.0), (8, 10, 12.0)]
    now_utc = _at(8, 17).astimezone(UTC)
    got = _fetch(Yahoo({"ABC": _item("ABC", bars)}), now_utc)(["ABC"])
    assert got["ABC"].price == 12.0


def test_unexpected_exception_fails_all_without_raising(caplog):
    def boom(url: str) -> str:
        raise RuntimeError("a bug")

    with caplog.at_level(logging.WARNING, logger="advisor.premarket"):
        got = _fetch(boom, _at(8, 17))(["ABC", "BRK.B"])
    assert got == {"ABC": Quote("failed", None, None, None), "BRK.B": Quote("failed", None, None, None)}
    [rec] = caplog.records  # the exception is kept for diagnosis, nothing raised
    assert rec.levelno == logging.WARNING and "2 symbols" in rec.getMessage()
    assert rec.exc_info is not None and isinstance(rec.exc_info[1], RuntimeError)


def test_no_symbols_no_request():
    yahoo = Yahoo()
    assert _fetch(yahoo, _at(8, 17))([]) == {}
    assert yahoo.urls == []


def test_one_odd_symbol_fails_alone_and_is_logged(caplog):
    odd = _item("ODD", [(8, 5, 11.0)])
    odd["response"][0]["indicators"]["quote"] = [None]  # `quote: [null]`: _quote cannot read it
    yahoo = Yahoo({"ABC": _item("ABC", [(8, 5, 11.0)]), "ODD": odd})
    with caplog.at_level(logging.WARNING, logger="advisor.premarket"):
        got = _fetch(yahoo, _at(8, 17))(["ABC", "ODD"])
    assert got == {"ABC": Quote("priced", 11.0, None, _at(8, 10)), "ODD": FAILED}
    [rec] = caplog.records
    assert rec.levelno == logging.WARNING and "ODD" in rec.getMessage() and rec.exc_info is not None


def test_quotes_for_keeps_the_order_and_coerces_anything_but_a_quote_to_failed():
    priced = Quote("priced", 1.2, 1.0, _at(8, 20))
    got = quotes_for(lambda symbols: {"A": priced, "B": None, "C": "oops"}, ["A", "B", "C", "D"], {"A": 1.0})
    assert got == ([priced, FAILED, FAILED, FAILED], None)  # D left out


def test_quotes_for_a_raising_fetcher_fails_every_symbol_with_its_error():
    def boom(symbols):
        raise RuntimeError("Yahoo fell over")

    assert quotes_for(boom, ["A", "B"], {}) == ([FAILED, FAILED], "RuntimeError: Yahoo fell over")
    assert quotes_for(lambda symbols: ["not", "a", "dict"], ["A"], {})[0] == [FAILED]


def test_quotes_for_measures_each_move_from_the_close_it_is_given():
    """Owner report 2026-12-02: AMBR read +83.6% before the open, against Yahoo's close two sessions back ($0.643);
    against the day before's close ($1.43) it was -17.5%."""
    at = _at(8, 20)
    yahoo_like = {"AMBR": Quote("priced", 1.18, 0.643, at), "NOCLOSE": Quote("priced", 2.0, 1.0, at),
                  "QUIET": Quote("no_trades", prev_close=0.5)}
    got, error = quotes_for(lambda symbols: yahoo_like, ["AMBR", "NOCLOSE", "QUIET"], {"AMBR": 1.43, "QUIET": 1.0})
    assert error is None
    assert got[0].prev_close == 1.43 and got[0].move == pytest.approx(1.18 / 1.43 - 1)
    assert (got[1].status, got[1].price, got[1].prev_close, got[1].move) == ("priced", 2.0, None, None)  # no close
    assert got[2].status == "no_trades" and got[2].move is None


def test_a_close_that_is_not_a_number_gives_no_move():
    at = _at(8, 20)
    got, _ = quotes_for(lambda symbols: {"X": Quote("priced", 1.2, None, at)}, ["X"], {"X": float("nan")})
    assert got[0].price == 1.2 and got[0].move is None


# --- a morning when Yahoo sends no pre-market bars: Alpaca's bars instead ---

PROBE_BLANK = {s: _item(s, []) for s in PROBE}
PROBE_LIVE = {s: _item(s, [(8, 5, 200.0)]) for s in PROBE}


def _bar(hh: int, mm: int, close: float, ss: int = 0, day: tuple[int, int, int] = DAY) -> SipBar:
    """One of Alpaca's five-minute bars, its start in UTC as Alpaca gives it."""
    return SipBar(_at(hh, mm, ss, day=day).astimezone(UTC), close, close, 1000.0)


class Sip:
    """A fake Alpaca bars fetch: answers each asked symbol from `bars`; the requests it saw are kept."""

    def __init__(self, bars=None, error: Exception | None = None) -> None:
        self.bars = bars or {}
        self.error = error
        self.calls: list[tuple] = []

    def __call__(self, symbols, start, end):
        self.calls.append((list(symbols), start, end))
        if self.error is not None:
            raise self.error
        return {s: self.bars[s] for s in symbols if s in self.bars}


def _both(yahoo, sip, now):
    return with_fallback(_fetch(yahoo, now), sip, lambda: now)


def test_the_probe_is_five_stocks_that_trade_in_every_premarket():
    assert PROBE == ("AAPL", "AMZN", "MSFT", "NVDA", "TSLA")


def test_a_morning_without_yahoos_premarket_bars_is_priced_from_alpacas(caplog):
    """2026-12-24, an early close: Yahoo answered for every stock with no pre-market bar, so the +5% Chance list
    read `priced 0, no_trades 30` and Spike watch `priced 0, no_trades 43`."""
    yahoo = Yahoo({"ABC": _item("ABC", []), "QUIET": _item("QUIET", []), **PROBE_BLANK})
    sip = Sip({"ABC": [_bar(7, 50, 11.0), _bar(7, 55, 12.0), _bar(8, 0, 13.0)]})
    with caplog.at_level(logging.WARNING, logger="advisor.premarket"):
        got = _both(yahoo, sip, _at(8, 17))(["QUIET", "ABC"])
    # Alpaca's free bars are 15 minutes late: at 8:17 the bars are asked to 8:01, and the 7:55 bar is the last complete
    assert got == {"QUIET": Quote("no_trades"), "ABC": Quote("priced", 12.0, None, _at(8, 0))}
    assert list(got) == ["QUIET", "ABC"]
    assert sip.calls == [(["ABC", "QUIET"], _at(4, 0), _at(8, 1))]
    [rec] = caplog.records  # said once, so the morning can be traced
    assert rec.levelno == logging.WARNING
    assert "no pre-market bars" in rec.getMessage() and "1 of 2" in rec.getMessage() and "08:01" in rec.getMessage()


def test_the_alpaca_price_takes_its_move_from_the_callers_close():
    yahoo = Yahoo({"ABC": _item("ABC", []), **PROBE_BLANK})
    fetch = _both(yahoo, Sip({"ABC": [_bar(7, 55, 12.0)]}), _at(8, 17))
    [quote], error = quotes_for(fetch, ["ABC"], {"ABC": 10.0})
    assert error is None and quote.move == pytest.approx(0.20)


def test_on_a_normal_morning_a_quiet_stock_stays_no_trades():
    """The +5% Chance order was tested with a stock without a pre-market trade counted as no move."""
    yahoo = Yahoo({"ABC": _item("ABC", [(8, 5, 11.0)]), "QUIET": _item("QUIET", []), **PROBE_LIVE})
    sip = Sip({"QUIET": [_bar(7, 55, 5.0)]})
    got = _both(yahoo, sip, _at(8, 17))(["ABC", "QUIET"])
    assert got == {"ABC": Quote("priced", 11.0, None, _at(8, 10)), "QUIET": Quote("no_trades")}
    assert sip.calls == []


def test_one_probe_stock_with_a_bar_is_a_normal_morning():
    items = {"QUIET": _item("QUIET", []), **PROBE_BLANK, "NVDA": _item("NVDA", [(8, 5, 200.0)])}
    sip = Sip({"QUIET": [_bar(7, 55, 5.0)]})
    assert _both(Yahoo(items), sip, _at(8, 17))(["QUIET"]) == {"QUIET": Quote("no_trades")}
    assert sip.calls == []


def test_fewer_than_three_probe_answers_decide_nothing():
    items = {"QUIET": _item("QUIET", []), "AAPL": _item("AAPL", []), "TSLA": _item("TSLA", [])}
    sip = Sip({"QUIET": [_bar(7, 55, 5.0)]})
    assert _both(Yahoo(items), sip, _at(8, 17))(["QUIET"]) == {"QUIET": Quote("no_trades")}
    assert sip.calls == []


def test_three_blank_probe_answers_are_enough():
    items = {"QUIET": _item("QUIET", []), "AAPL": _item("AAPL", []), "MSFT": _item("MSFT", []),
             "TSLA": _item("TSLA", [])}
    got = _both(Yahoo(items), Sip({"QUIET": [_bar(7, 55, 5.0)]}), _at(8, 17))(["QUIET"])
    assert got["QUIET"] == Quote("priced", 5.0, None, _at(8, 0))


def test_with_every_stock_priced_the_probe_is_not_asked():
    yahoo = Yahoo({"ABC": _item("ABC", [(8, 5, 11.0)]), **PROBE_BLANK})
    sip = Sip()
    assert _both(yahoo, sip, _at(8, 17))(["ABC"])["ABC"].status == "priced"
    assert len(yahoo.urls) == 1 and sip.calls == []


def test_without_alpacas_keys_the_quotes_are_yahoos_alone():
    yahoo = Yahoo({"QUIET": _item("QUIET", []), **PROBE_BLANK})
    assert _both(yahoo, None, _at(8, 17))(["QUIET"]) == {"QUIET": Quote("no_trades")}
    assert len(yahoo.urls) == 1  # no probe either


def test_a_stock_yahoo_did_not_answer_for_stays_failed():
    yahoo = Yahoo({"ABC": _item("ABC", []), **PROBE_BLANK})
    sip = Sip({"ABC": [_bar(7, 55, 12.0)], "GONE": [_bar(7, 55, 3.0)]})
    got = _both(yahoo, sip, _at(8, 17))(["ABC", "GONE"])
    assert got == {"ABC": Quote("priced", 12.0, None, _at(8, 0)), "GONE": FAILED}
    assert sip.calls[0][0] == ["ABC"]


def test_alpacas_bars_are_read_as_yahoos_are():
    """Today's, before 9:30, on the five-minute grid, complete 16 minutes ago, with a price."""
    yahoo = Yahoo({"ABC": _item("ABC", []), **PROBE_BLANK})
    bars = [_bar(16, 5, 9.0, day=(2026, 11, 30)), _bar(7, 40, 10.0), _bar(7, 45, 0.0), _bar(7, 47, 30.0, ss=30),
            _bar(8, 0, 13.0)]
    got = _both(yahoo, Sip({"ABC": bars}), _at(8, 17))(["ABC"])
    assert got["ABC"] == Quote("priced", 10.0, None, _at(7, 45))


def test_a_stock_with_no_usable_alpaca_bar_stays_no_trades():
    yahoo = Yahoo({"ABC": _item("ABC", []), **PROBE_BLANK})
    got = _both(yahoo, Sip({"ABC": [_bar(8, 0, 13.0)]}), _at(8, 17))(["ABC"])  # still inside the 16 minutes
    assert got == {"ABC": Quote("no_trades")}


def test_a_late_run_reads_alpacas_bars_to_the_open_only():
    regular = {s: _item(s, [(9, 30, 200.0)]) for s in PROBE}  # only regular-session bars: still no pre-market
    yahoo = Yahoo({"ABC": _item("ABC", [(9, 30, 13.0)]), **regular})
    sip = Sip({"ABC": [_bar(9, 25, 11.5), _bar(9, 30, 13.0)]})
    got = _both(yahoo, sip, _at(10, 2))(["ABC"])
    assert got["ABC"] == Quote("priced", 11.5, None, _at(9, 30))
    assert sip.calls[0][1:] == (_at(4, 0), _at(9, 30))


@pytest.mark.parametrize(("hh", "mm", "asked"), [(4, 20, False), (4, 21, True)])
def test_nothing_is_asked_before_alpacas_first_bar_can_be_complete(hh, mm, asked):
    yahoo = Yahoo({"ABC": _item("ABC", []), **PROBE_BLANK})
    sip = Sip({"ABC": [_bar(4, 0, 12.0)]})
    got = _both(yahoo, sip, _at(hh, mm))(["ABC"])
    assert (got["ABC"].status == "priced") is asked and bool(sip.calls) is asked
    assert len(yahoo.urls) == (2 if asked else 1)  # too early: not even the probe


def test_a_failed_alpaca_request_leaves_yahoos_quotes_and_is_logged(caplog):
    yahoo = Yahoo({"ABC": _item("ABC", []), **PROBE_BLANK})
    sip = Sip(error=RuntimeError("Alpaca fell over"))
    with caplog.at_level(logging.WARNING, logger="advisor.premarket"):
        got = _both(yahoo, sip, _at(8, 17))(["ABC"])
    assert got == {"ABC": Quote("no_trades")}
    [rec] = caplog.records
    assert rec.levelno == logging.WARNING and "RuntimeError: Alpaca fell over" in rec.getMessage()


def test_an_alpaca_answer_not_understood_leaves_yahoos_quotes_without_raising(caplog):
    yahoo = Yahoo({"ABC": _item("ABC", []), **PROBE_BLANK})
    with caplog.at_level(logging.WARNING, logger="advisor.premarket"):
        got = _both(yahoo, Sip({"ABC": ["not a bar"]}), _at(8, 17))(["ABC"])
    assert got == {"ABC": Quote("no_trades")}
    assert len(caplog.records) == 1 and caplog.records[0].exc_info is not None


def test_a_share_class_is_asked_of_alpaca_as_given():
    yahoo = Yahoo({"BRK-B": _item("BRK-B", []), **PROBE_BLANK})
    sip = Sip({"BRK.B": [_bar(7, 55, 480.0)]})
    got = _both(yahoo, sip, _at(8, 17))(["BRK.B"])
    assert sip.calls[0][0] == ["BRK.B"] and got == {"BRK.B": Quote("priced", 480.0, None, _at(8, 0))}


def test_the_fallback_reads_a_utc_clock_in_new_york_time():
    yahoo = Yahoo({"ABC": _item("ABC", []), **PROBE_BLANK})
    sip = Sip({"ABC": [_bar(7, 55, 12.0)]})
    now_utc = _at(8, 17).astimezone(UTC)
    got = with_fallback(_fetch(yahoo, now_utc), sip, lambda: now_utc)(["ABC"])
    assert got["ABC"] == Quote("priced", 12.0, None, _at(8, 0)) and sip.calls[0][1:] == (_at(4, 0), _at(8, 1))
