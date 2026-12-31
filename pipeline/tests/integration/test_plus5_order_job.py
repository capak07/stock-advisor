"""The 9:25 job on a clock of its own: Tuesday 2026-12-29, after Monday's session."""
import json
from datetime import date, datetime, timedelta

import httpx
import numpy as np
import psycopg
import pytest

from advisor.daytrade.bars import YahooClient, YahooError
from advisor.flags.alpaca import SipBar
from advisor.models import ET
from advisor.plus5 import order_job
from advisor.plus5.order import INPUTS, fit, fit_highs
from advisor.plus5.order_inputs import DAILY
from advisor.plus5.order_job import run_job, wait_for_start, yahoo_tail
from advisor.store import repo

D, E = date(2026, 12, 28), date(2026, 12, 29)
SYMBOLS = [f"S{k:02d}" for k in range(1, 31)]


def at(hhmmss, day=E):
    parts = [int(x) for x in hhmmss.split(":")] + [0]
    return datetime(day.year, day.month, day.day, *parts[:3], tzinfo=ET)


class Clock:
    """A New York clock that only sleeping (and what a fake answer costs) moves."""

    def __init__(self, start):
        self.now = at(start) if isinstance(start, str) else start
        self.slept = []

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.slept.append(seconds)
        self.now += timedelta(seconds=seconds)


def bar(day, hhmm, close, volume=1000.0):
    return SipBar(at(hhmm, day), close, close, volume, close, close, close)


def alpaca(price=lambda k: 2.0 + k / 100, quiet=()):
    """Stock k closed at $2.00 on Monday and last traded at `price(k)` at 9:05; the stocks in `quiet` have no bars."""
    asked = []

    def sip(symbols, start, end):
        asked.append((list(symbols), start, end))
        return {s: [bar(D, "15:55", 2.0), bar(E, "9:05", price(int(s[1:])))] for s in symbols if s not in quiet}

    sip.asked = asked
    return sip


def yahoo(price=None):
    """Yahoo's closes at 9:20: `price(k)`, or no bar without one."""
    asked = []

    def tail(symbols, day, now):
        asked.append((list(symbols), day, now))
        got = {} if price is None else {s: [(at("9:20"), price(int(s[1:])))] for s in symbols}
        return got, None

    tail.asked = asked
    return tail


def store_list(db, inputs=True, count=30, **over):
    values = {name: 0.5 for name in DAILY} | {"log_dollar_vol": 15.0, "ret_250": None}
    repo.insert_plus5_picks(db, [
        {"day": E, "rank": 31 - k, "model_rank": k, "symbol": f"S{k:02d}", "chance": 0.9 - k / 100, "high_mid_pct": 8.0,
         "prev_close": 2.0, "spread_pct": 1.0, "order_inputs": values if inputs else None, **over}
        for k in range(1, count + 1)])


def store_model(db, **over):
    repo.insert_plus5_order_model(db, {
        "data_to": D, "settings": {"inputs": INPUTS}, "model": "[]", "backtest": {}, **over})


@pytest.fixture
def by_move(monkeypatch):
    """A model that scores a stock by its pre-market move; none counts as -1."""
    monkeypatch.setattr(order_job, "load", lambda text: lambda x: np.nan_to_num(x[:, INPUTS.index("pm_move")], nan=-1))


def job(db, clock, sip=None, tail=None):
    return run_job(db, clock=clock, sleep=clock.sleep, sip=sip or alpaca(), tail=tail or yahoo())


def picks(db):
    return repo.plus5_picks_on(db, E)


@pytest.mark.parametrize("start", ["9:10", "9:20:20", "9:24:59", "9:25:05", "9:28"])
def test_it_waits_for_five_past_nine_twenty_five(start):
    clock = Clock(start)
    assert wait_for_start(clock, clock.sleep) is None
    assert clock.now == max(at(start), at("9:25:05"))


@pytest.mark.parametrize("start", [
    at("8:20"), at("9:09:59"), at("9:30"), at("10:20"), at("9:20", date(2026, 12, 25)), at("9:20", date(2026, 12, 26))])
def test_a_start_at_another_time_or_without_a_session_does_nothing(start):
    clock = Clock(start)
    assert "nothing is due" in wait_for_start(clock, clock.sleep) and clock.slept == []


def test_the_list_is_ordered_and_the_pre_market_order_stays(db, by_move):
    store_list(db)
    store_model(db)
    clock, sip, tail = Clock("9:25:05"), alpaca(), yahoo(lambda k: 2.4 if k == 7 else 2.0 + k / 100)
    got = job(db, clock, sip, tail)
    assert got == {"day": "2026-12-29", "ordered": 30, "answered": 30, "yahoo": 30, "splits": 0, "highs": 0}
    rows = sorted(picks(db), key=lambda r: r["order_rank"])
    assert [r["symbol"] for r in rows] == ["S07", *[s for s in reversed(SYMBOLS) if s != "S07"]]
    first = rows[0]
    assert (float(first["order_price"]), float(first["order_move"]), first["order_at"]) == (
        2.4, pytest.approx(0.2), at("9:25"))
    assert float(first["order_score"]) == pytest.approx(0.2)
    assert [r["rank"] for r in picks(db)] == list(range(1, 31))
    [(symbols, start, end)] = sip.asked
    assert (sorted(symbols), start, end) == (SYMBOLS, at("12:00", D), at("9:05"))  # only bars 15 minutes old
    assert tail.asked[0][1] == E


def test_a_real_model_reads_the_chance_the_stored_inputs_and_the_morning(db):
    rng = np.random.default_rng(1)
    x = rng.uniform(0, 1, size=(2000, len(INPUTS)))
    y = 40 * x[:, INPUTS.index("chance")]
    store_list(db)
    store_model(db, model=fit(x, y, rounds=60), high_model=fit_highs(x, y, rounds=60))
    got = job(db, Clock("9:25:05"))
    assert (got["ordered"], got["highs"]) == (30, 30)
    rows = sorted(picks(db), key=lambda r: r["order_rank"])
    assert {r["symbol"] for r in rows[:10]} & set(SYMBOLS[:12]) == {r["symbol"] for r in rows[:10]}  # the best chances
    for r in rows:  # chances of 60% to 89%: a high of 24% to 36%
        assert 20 < float(r["order_high_mid_pct"]) <= float(r["order_high_tenth_pct"]) < 40


@pytest.fixture
def highs_by_move(monkeypatch):
    """Likely highs of 100 and 300 times a stock's pre-market move; none counts as +5%."""
    def load_highs(text):
        def highs(x):
            move = np.nan_to_num(x[:, INPUTS.index("pm_move")], nan=0.05)
            return np.column_stack([100 * move, 300 * move])
        return highs

    monkeypatch.setattr(order_job, "load_highs", load_highs)


def highs_of(row):
    return [None if row[c] is None else round(float(row[c]), 6) for c in ("order_high_mid_pct", "order_high_tenth_pct")]


def test_every_stock_gets_its_likely_highs_from_the_nine_twenty_five_inputs(db, by_move, highs_by_move):
    store_list(db)
    store_model(db, high_model="levels")

    def sip(symbols, start, end):
        return {s: [bar(D, "15:55", 2.0)] + ([] if s == "S30" else [bar(E, "9:05", 2.0 + int(s[1:]) / 100)])
                for s in symbols}

    got = job(db, Clock("9:25:05"), sip, yahoo())
    assert (got["ordered"], got["highs"]) == (30, 30) and "highs_error" not in got
    by_symbol = {r["symbol"]: r for r in picks(db)}
    assert highs_of(by_symbol["S20"]) == [10.0, 30.0]
    assert highs_of(by_symbol["S30"]) == [5.0, 15.0]  # no pre-market trade: made from the daily inputs
    assert {float(r["high_mid_pct"]) for r in picks(db)} == {8.0}  # the evening's own figure stays


def test_a_splits_price_gives_no_likely_high(db, by_move, highs_by_move):
    store_list(db)
    store_model(db, high_model="levels")
    got = job(db, Clock("9:25:05"), alpaca(lambda k: 20.0 if k == 3 else 2.1))
    by_symbol = {r["symbol"]: r for r in picks(db)}
    assert (got["splits"], got["highs"]) == (1, 29)
    assert highs_of(by_symbol["S03"]) == [None, None] and highs_of(by_symbol["S04"]) == [5.0, 15.0]


@pytest.mark.parametrize("text", ["not json", '{"0.5": []}', '{"0.5": [], "0.9": []}'])
def test_likely_highs_that_cannot_be_read_never_hold_up_the_order(db, by_move, text):
    store_list(db)
    store_model(db, high_model=text)
    got = job(db, Clock("9:25:05"))
    assert (got["ordered"], got["highs"]) == (30, 0) and got["highs_error"]
    assert {r["order_rank"] for r in picks(db)} == set(range(1, 31))
    assert [highs_of(r) for r in picks(db)] == [[None, None]] * 30


@pytest.mark.parametrize("bad", [np.nan, np.inf])
def test_a_likely_high_that_is_no_number_never_holds_up_the_order(db, by_move, monkeypatch, bad):
    monkeypatch.setattr(order_job, "load_highs", lambda text: lambda x: np.full((len(x), 2), bad))
    store_list(db)
    store_model(db, high_model="levels")
    got = job(db, Clock("9:25:05"))
    assert (got["ordered"], got["highs"]) == (30, 0) and "not finite" in got["highs_error"]
    assert [highs_of(r) for r in picks(db)] == [[None, None]] * 30


def test_without_the_likely_high_columns_the_order_is_still_stored(db, by_move):
    """Migration 0049 not applied: no model can hold likely highs, and the order needs none of its columns."""
    db.execute("alter table plus5_order_models drop column high_model")
    db.execute("alter table plus5_picks drop column order_high_mid_pct, drop column order_high_tenth_pct")
    store_list(db)
    db.execute("insert into plus5_order_models (data_to, settings, model, backtest) values (%s, %s, '[]', '{}')",
               (D, json.dumps({"inputs": INPUTS})))
    got = job(db, Clock("9:25:05"))
    assert (got["ordered"], got["highs"]) == (30, 0) and "highs_error" not in got
    assert {r["order_rank"] for r in picks(db)} == set(range(1, 31))


def test_a_second_start_changes_nothing_and_asks_nothing(db, by_move):
    store_list(db)
    store_model(db)
    job(db, Clock("9:25:05"))
    before, sip = picks(db), alpaca(lambda k: 3.0 - k / 100)
    assert job(db, Clock("9:26"), sip) == {"day": "2026-12-29", "skipped": "the list has its 9:25 order"}
    assert picks(db) == before and sip.asked == []


def test_it_looks_again_for_a_late_list(db, by_move):
    store_model(db)
    clock = Clock("9:25:05")
    waited = clock.sleep

    def sleep(seconds):
        waited(seconds)
        if clock.now >= at("9:27") and not picks(db):
            store_list(db)

    got = run_job(db, clock=clock, sleep=sleep, sip=alpaca(), tail=yahoo())
    assert got["ordered"] == 30 and at("9:27") <= clock.now < at("9:27:30")


def test_without_a_list_by_nine_twenty_nine_it_gives_up(db, by_move):
    store_model(db)
    clock = Clock("9:25:05")
    got = job(db, clock)
    assert got == {"day": "2026-12-29", "failed": "no list stored yet"}
    assert at("9:28:45") <= clock.now <= at("9:29:15")


def test_alpaca_failing_once_is_asked_again(db, by_move):
    store_list(db)
    store_model(db)
    good, tries = alpaca(), []

    def sip(*args):
        tries.append(args)
        if len(tries) == 1:
            raise httpx.ConnectTimeout("slow")
        return good(*args)

    assert job(db, Clock("9:25:05"), sip)["ordered"] == 30 and len(tries) == 2


def test_with_alpaca_down_no_order_is_written_and_no_key_is_named(db, by_move):
    store_list(db)
    store_model(db)
    request = httpx.Request("GET", "https://data.alpaca.markets/v2/stocks/bars", headers={"APCA-API-SECRET-KEY": "hush"})

    def sip(*args):
        raise httpx.HTTPStatusError("denied hush", request=request, response=httpx.Response(403, request=request))

    clock, tail = Clock("9:25:05"), yahoo()
    got = job(db, clock, sip, tail)
    assert got["failed"].startswith("Alpaca did not answer: ") and "403" in got["failed"] and "hush" not in str(got)
    assert clock.now < at("9:29:30") and tail.asked == []
    assert {r["order_rank"] for r in picks(db)} == {None}


def test_an_answer_that_comes_after_the_open_is_not_written(db, by_move):
    store_list(db)
    store_model(db)
    clock, good = Clock("9:28:50"), alpaca()

    def slow(*args):
        clock.now += timedelta(seconds=70)
        return good(*args)

    assert job(db, clock, slow) == {"day": "2026-12-29", "failed": "the market had opened"}
    assert {r["order_rank"] for r in picks(db)} == {None}


def test_with_yahoo_down_it_orders_by_alpacas_prices_and_says_so(db, by_move):
    store_list(db)
    store_model(db)
    got = job(db, Clock("9:25:05"), tail=lambda *args: ({}, "Yahoo answered HTTP 500"))
    assert (got["ordered"], got["yahoo"], got["yahoo_error"]) == (30, 0, "Yahoo answered HTTP 500")
    first = min(picks(db), key=lambda r: r["order_rank"])
    assert (first["symbol"], first["order_at"]) == ("S30", at("9:10"))


@pytest.mark.parametrize("quiet, ordered", [(6, True), (7, False)])
def test_eighty_percent_of_the_list_must_be_answered(db, by_move, quiet, ordered):
    store_list(db)
    store_model(db)
    got = job(db, Clock("9:25:05"), alpaca(quiet=SYMBOLS[:quiet]))
    if ordered:
        assert (got["ordered"], got["answered"]) == (30, 24)
    else:
        assert got["failed"] == "Alpaca has Monday's bars for only 23 of 30 stocks"
        assert {r["order_rank"] for r in picks(db)} == {None}


def test_a_stock_without_a_pre_market_trade_keeps_its_place_without_a_price(db, by_move):
    store_list(db)
    store_model(db)

    def sip(symbols, start, end):
        return {s: [bar(D, "15:55", 2.0)] + ([] if s == "S30" else [bar(E, "9:05", 2.1)]) for s in symbols}

    job(db, Clock("9:25:05"), sip)
    last = max(picks(db), key=lambda r: r["order_rank"])
    assert (last["symbol"], last["order_price"], last["order_move"], last["order_at"]) == ("S30", None, None, None)


def test_a_morning_without_any_pre_market_price_gets_no_order(db, by_move):
    store_list(db)
    store_model(db)
    got = job(db, Clock("9:25:05"), lambda symbols, start, end: {s: [bar(D, "15:55", 2.0)] for s in symbols})
    assert got["failed"] == "no stock has a pre-market price"
    assert {r["order_rank"] for r in picks(db)} == {None}


def test_a_split_goes_last_without_a_move(db, by_move):
    store_list(db)
    store_model(db)
    got = job(db, Clock("9:25:05"), alpaca(lambda k: 20.0 if k == 3 else 2.1))
    last = max(picks(db), key=lambda r: r["order_rank"])
    assert got["splits"] == 1
    assert (last["symbol"], float(last["order_price"]), last["order_move"]) == ("S03", 20.0, None)


def test_a_stock_that_ran_past_four_times_before_the_open_keeps_its_place_and_its_move(db, by_move):
    """A real run trades its way up; only a price that jumped there overnight is a split (above)."""
    store_list(db)
    store_model(db)

    def sip(symbols, start, end):
        ran = {"S03": [bar(E, "4:00", 2.2), bar(E, "7:00", 5.0), bar(E, "9:05", 8.9)]}
        return {s: [bar(D, "15:55", 2.0), *ran.get(s, [bar(E, "9:05", 2.1)])] for s in symbols}

    got = job(db, Clock("9:25:05"), sip)
    first = min(picks(db), key=lambda r: r["order_rank"])
    assert got["splits"] == 0
    assert (first["symbol"], float(first["order_price"]), float(first["order_move"])) == ("S03", 8.9, pytest.approx(3.45))


def test_a_list_without_its_daily_inputs_gets_no_order(db, by_move):
    store_list(db, inputs=False)
    store_model(db)
    sip = alpaca()
    assert job(db, Clock("9:25:05"), sip) == {
        "day": "2026-12-29", "failed": "the morning run stored no daily inputs for 30 of 30 stocks"}
    assert sip.asked == []


def test_without_a_model_nothing_is_due(db):
    store_list(db)
    assert job(db, Clock("9:25:05")) == {"day": "2026-12-29", "skipped": "no 9:25 order trained yet"}


def test_a_model_of_other_inputs_is_not_used(db, by_move):
    store_list(db)
    store_model(db, settings={"inputs": INPUTS[:-1]})
    assert job(db, Clock("9:25:05"))["failed"] == "the stored 9:25 order reads other inputs than this code"


def spark(closes_by_symbol):
    """A Yahoo spark answer: each symbol's (time, close) pairs."""
    return json.dumps({"spark": {"result": [
        {"symbol": s, "response": [{"meta": {"symbol": s}, "timestamp": [int(t.timestamp()) for t, _ in points],
                                    "indicators": {"quote": [{"close": [c for _, c in points]}]}}]}
        for s, points in closes_by_symbol.items()]}})


def test_yahoos_tail_is_the_whole_bars_from_nine_ten_to_nine_twenty_five():
    points = [(at("9:05"), 1.0), (at("9:10"), 1.1), (at("9:15"), None), (at("9:20"), 1.2), (at("9:24:40"), 9.0),
              (at("9:25"), 1.3), (at("9:10", D), 8.0)]
    asked = []

    def get(url):
        asked.append(url)
        return spark({"BRK-B": points, "AAA": points[:1]})

    got, error = yahoo_tail(YahooClient(get=get, sleep=lambda s: None), ["BRK.B", "AAA", "ZZZ"], E, at("9:25:05"))
    assert got == {"BRK.B": [(at("9:10"), 1.1), (at("9:20"), 1.2)]} and error is None
    assert len(asked) == 1 and "BRK-B" in asked[0] and "includePrePost=true" in asked[0]
    early, _ = yahoo_tail(YahooClient(get=get, sleep=lambda s: None), ["BRK.B"], E, at("9:24:00"))
    assert early == {"BRK.B": [(at("9:10"), 1.1)]}  # the 9:20 bar is still forming


def test_yahoos_tail_keeps_what_one_batch_gave_and_names_the_error():
    def get(url):
        if "S01" not in url:
            raise YahooError("Yahoo answered HTTP 500 for /v7/finance/spark")
        return spark({s: [(at("9:20"), 2.5)] for s in SYMBOLS[:20]})

    got, error = yahoo_tail(YahooClient(get=get, sleep=lambda s: None), SYMBOLS, E, at("9:25:05"))
    assert len(got) == 20 and error == "Yahoo answered HTTP 500 for /v7/finance/spark"
    got, error = yahoo_tail(YahooClient(get=lambda url: spark({}), sleep=lambda s: None), SYMBOLS, E, at("9:25:05"))
    assert (got, error) == ({}, "Yahoo sent no price after 9:10")


def test_main_fails_only_when_a_due_morning_got_no_order(monkeypatch, capsys):
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    monkeypatch.setattr(order_job, "wait_for_start", lambda clock, sleep: "nothing is due")
    monkeypatch.setattr(order_job, "connect", lambda url: pytest.fail("no connection is needed"))
    assert order_job.main([]) == 0
    assert json.loads(capsys.readouterr().out) == {"skipped": "nothing is due"}

    class Conn:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    monkeypatch.setattr(order_job, "wait_for_start", lambda clock, sleep: None)
    monkeypatch.setattr(order_job, "connect", lambda url: Conn())
    monkeypatch.setattr(order_job, "from_env", lambda: None)
    assert order_job.main([]) == 1 and json.loads(capsys.readouterr().out) == {"failed": "no Alpaca keys"}
    monkeypatch.setattr(order_job, "from_env", lambda: alpaca())
    for summary, code in (({"ordered": 30}, 0), ({"skipped": "x"}, 0), ({"failed": "x"}, 1)):
        monkeypatch.setattr(order_job, "run_job", lambda conn, got=summary, **kw: got)
        assert order_job.main([]) == code
        capsys.readouterr()

    def missing(conn, **kw):
        raise psycopg.errors.UndefinedTable("plus5_order_models")

    monkeypatch.setattr(order_job, "run_job", missing)
    assert order_job.main([]) == 0
    assert json.loads(capsys.readouterr().out)["skipped"] == "tables or columns missing: apply migration 0046"
