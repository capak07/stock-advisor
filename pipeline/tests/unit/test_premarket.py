import json
import logging
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlsplit

import pytest

from advisor.daytrade.bars import HttpError, YahooClient
from advisor.models import ET
from advisor.premarket import FAILED, Quote, quotes_for, yahoo_premarket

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
