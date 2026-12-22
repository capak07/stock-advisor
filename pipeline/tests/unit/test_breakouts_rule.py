"""The Breakouts rule: the two bars, the first bar close over the level, the high after the alert, Yahoo's chart answer,
the list labels and Alpaca's movers."""

import json
from datetime import date, datetime, timedelta

import pytest

from advisor.breakouts import rule
from advisor.breakouts.rule import MinuteBar, Quote
from advisor.models import ET

D = date(2026, 12, 22)


def et(hh: int, mm: int, ss: int = 0) -> datetime:
    return datetime(2026, 12, 22, hh, mm, ss, tzinfo=ET)


def quote(price: float, volume: float, *, open_: float = 1.0, prev: float | None = 0.9, bars=()) -> Quote:
    return Quote("ABC", open_, price, et(10, 0), volume, prev, tuple(bars))


def test_a_list_stock_breaks_out_at_20_percent_over_the_open_with_300k_traded():
    now = et(10, 0, 30)
    assert rule.hit(quote(1.19, 1_000_000), True, now) is None  # +19%
    assert rule.hit(quote(1.20, 249_000), True, now) is None  # $298,800 traded
    h = rule.hit(quote(1.20, 250_000), True, now)
    assert h is not None and h.listed and h.move == pytest.approx(0.20) and h.dollars == pytest.approx(300_000)


def test_another_stock_needs_30_percent_25_over_the_close_1m_traded_and_30_cents():
    now = et(10, 0, 30)
    assert rule.hit(quote(1.29, 5_000_000), False, now) is None  # +29% over the open
    assert rule.hit(quote(1.30, 760_000), False, now) is None  # $988,000 traded
    assert rule.hit(quote(1.30, 1_000_000, prev=1.05), False, now) is None  # +23.8% over the close
    assert rule.hit(quote(1.30, 1_000_000, prev=None), False, now) is None  # no close to compare
    assert rule.hit(quote(0.26, 5_000_000, open_=0.2, prev=0.2), False, now) is None  # under $0.30
    h = rule.hit(quote(1.30, 1_000_000, prev=1.04), False, now)
    assert h is not None and not h.listed and h.move == pytest.approx(0.30)


def test_crossed_is_the_end_of_the_first_complete_bar_that_closed_over_the_level():
    bars = [MinuteBar(et(9, 30), 1.25, 1.10), MinuteBar(et(9, 31), 1.30, 1.21), MinuteBar(et(9, 32), 1.4, 1.35)]
    assert rule.crossed(bars, 1.0, 0.20, et(9, 33)) == et(9, 32)  # the 9:31 bar, a wick at 9:30 does not count
    assert rule.crossed(bars, 1.0, 0.30, et(9, 33)) == et(9, 33)
    assert rule.crossed(bars, 1.0, 0.30, et(9, 32, 59)) is None  # the 9:32 bar is not complete yet
    h = rule.hit(quote(1.3, 1_000_000, bars=bars), True, et(9, 33, 10))
    assert h is not None and h.crossed_at == et(9, 32)


def test_the_high_after_counts_from_the_minute_after_the_alert_and_never_under_the_alert_price():
    seen = et(9, 40, 20)
    bars = [MinuteBar(et(9, 40), 2.0, 1.3), MinuteBar(et(9, 41), 1.5, 1.4), MinuteBar(et(9, 45), 1.7, 1.6)]
    assert rule.high_after(bars, seen, 1.25) == (1.7, et(9, 46))  # the 9:40 bar's 2.00 came before the alert
    assert rule.high_after(bars[:1], seen, 1.25) == (1.25, seen)
    assert rule.high_after(bars, seen, 1.25, stored=(1.9, et(9, 43))) == (1.9, et(9, 43))
    assert rule.high_after(bars, seen, 1.25, last=(1.8, et(9, 47, 5))) == (1.8, et(9, 47, 5))
    assert rule.high_after(bars, seen, 1.25, last=(9.9, et(9, 40, 0))) == (1.7, et(9, 46))  # traded before the alert


AT = et(10, 5)


def chart(*, price=1.5, at=AT, volume=400_000, prev=1.1, stamps=(), opens=(), highs=(), closes=()) -> str:
    return json.dumps({"chart": {"result": [{
        "meta": {"regularMarketPrice": price, "regularMarketTime": int(at.timestamp()),
                 "regularMarketVolume": volume, "chartPreviousClose": prev},
        "timestamp": [int(t.timestamp()) for t in stamps],
        "indicators": {"quote": [{"open": list(opens), "high": list(highs), "close": list(closes)}]},
    }], "error": None}})


def test_a_chart_answer_reads_the_first_minute_open_the_meta_and_the_session_bars():
    text = chart(stamps=(et(9, 29), et(9, 30), et(9, 31), et(9, 32)), opens=(0.9, 1.0, None, 1.2),
                 highs=(0.95, 1.1, None, 1.3), closes=(0.92, 1.05, None, 1.25))
    q = rule.parse_chart(text, "ABC", D)
    assert q is not None
    assert (q.open, q.price, q.at, q.volume, q.prev_close) == (1.0, 1.5, et(10, 5), 400_000, 1.1)
    assert [b.start for b in q.bars] == [et(9, 30), et(9, 32)]  # pre-market and empty minutes dropped


def test_a_chart_answer_with_no_trade_today_or_no_session_bar_is_none():
    stamps = (et(9, 30),)
    assert rule.parse_chart(chart(at=et(10, 5) - timedelta(days=1), stamps=stamps, opens=(1,), highs=(1,),
                                  closes=(1,)), "ABC", D) is None
    assert rule.parse_chart(chart(stamps=(et(9, 29),), opens=(1,), highs=(1,), closes=(1,)), "ABC", D) is None
    assert rule.parse_chart("not json", "ABC", D) is None
    assert rule.parse_chart(json.dumps({"chart": {"result": None, "error": {"code": "Not Found"}}}), "ABC", D) is None


def test_an_early_close_drops_the_bars_after_it():
    text = chart(stamps=(et(12, 59), et(13, 0)), opens=(1, 1), highs=(1, 2), closes=(1, 2))
    q = rule.parse_chart(text, "ABC", D, close=et(13, 0).time())
    assert q is not None and [b.start for b in q.bars] == [et(12, 59)]


def test_labels_name_each_list_in_order_and_the_model_top_10_only():
    got = rule.labels(
        plus5=[{"rank": 3, "symbol": "AAA", "model_rank": 2}, {"rank": 1, "symbol": "BBB", "model_rank": 14}],
        spikes=["AAA", "CCC"],
        movers=[{"symbol": "CCC", "last_rank": 7}, {"symbol": "DDD", "last_rank": None}],
        flags=["AAA"],
    )
    assert got == {"BBB": "+5% #1", "AAA": "+5% #3 / Model #2 / Spike watch / Flag",
                   "CCC": "Spike watch / Movers #7", "DDD": "Movers"}


def test_movers_keep_common_tickers_up_25_percent_at_30_cents():
    gainers = [
        {"symbol": "AAAA", "percent_change": 40.0, "price": 2.0},
        {"symbol": "BBBW", "percent_change": 90.0, "price": 1.0},  # 4 letters: a W is just a letter
        {"symbol": "CCCCW", "percent_change": 90.0, "price": 1.0},  # a warrant
        {"symbol": "BRK.B", "percent_change": 30.0, "price": 9.0},
        {"symbol": "DDDD", "percent_change": 24.9, "price": 2.0},
        {"symbol": "EEEE", "percent_change": 60.0, "price": 0.29},
        {"symbol": "FFFF", "percent_change": None, "price": 1.0},
    ]
    assert rule.mover_symbols(gainers) == ["AAAA", "BBBW"]
