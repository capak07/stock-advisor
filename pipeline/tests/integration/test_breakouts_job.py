"""The Breakouts job against a real database: each stock stored once a day at the check that first saw it, the alerted
stocks' highs followed, the first breakout emailed once, the earlier days settled from Alpaca's minute bars, the
morning's lists read, and the start window."""

import json
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import pytest

from advisor import alerts
from advisor.breakouts import floats, job, rule, store
from advisor.breakouts.rule import MinuteBar, Quote
from advisor.flags.alpaca import SipBar
from advisor.models import ET
from advisor.spikes.floats import FloatPass, FloatReading
from advisor.store import repo

D = date(2026, 12, 22)  # a Tuesday
PREV = date(2026, 12, 21)


def et(hh: int, mm: int, ss: int = 0, day: date = D) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, ss, tzinfo=ET)


class Mail:
    def __init__(self, fail=False):
        self.sent: list[tuple[str, str]] = []
        self.fail = fail

    def __call__(self, subject, body):
        if self.fail:
            raise OSError("smtp down")
        self.sent.append((subject, body))


class Market:
    """Yahoo as the job sees it: each symbol's quote, changed by the test between checks."""

    def __init__(self):
        self.quotes: dict[str, Quote] = {}
        self.asked: list[list[str]] = []
        self._batch: list[str] = []

    def set(self, symbol, price, volume, *, open_=1.0, prev=0.9, at=None, bars=()):
        self.quotes[symbol] = Quote(symbol, open_, price, at or et(9, 31), volume, prev, tuple(bars))

    def fetch(self, symbol, day):
        assert day == D
        self._batch.append(symbol)
        return self.quotes.get(symbol)


def lists(db, day=D):
    db.execute("insert into plus5_picks (day, rank, symbol, chance, high_mid_pct, prev_close, spread_pct, model_rank)"
               " values (%s, 1, 'LIST', 0.7, 8.5, 1.0, 2.0, 3)", (day,))


def check(db, market, now, watched=None, movers=None):
    watched = {"LIST": "+5% #1 / Model #3"} if watched is None else watched
    return job.run_check(db, D, now, watched, sorted(watched), market.fetch, movers, lambda line: None)


def test_a_check_stores_each_stock_once_at_the_check_that_first_saw_it(db):
    m = Market()
    m.set("LIST", 1.25, 300_000, bars=[MinuteBar(et(9, 30), 1.1, 1.05), MinuteBar(et(9, 31), 1.26, 1.22)])
    m.set("OTHR", 1.35, 900_000)  # +35% but $1.2M traded: off a list it needs 25% over the close too, 1.35/0.9 ok
    m.set("QUIET", 1.10, 9_000_000)
    out = check(db, m, et(9, 33, 5), movers=lambda: ["OTHR", "QUIET"])
    assert out["new"] == ["LIST", "OTHR"] and out["asked"] == 3 and out["answered"] == 3
    rows = {r["symbol"]: r for r in store.alerts_on(db, D)}
    lst = rows["LIST"]
    assert (lst["seen_at"], lst["crossed_at"], lst["listed"], lst["lists"]) == (et(9, 33, 5), et(9, 32), True,
                                                                               "+5% #1 / Model #3")
    assert (lst["open"], lst["alert_price"], lst["high_after"], lst["last_price"]) == (1, Decimal("1.25"),
                                                                                       Decimal("1.25"), Decimal("1.25"))
    assert float(lst["move"]) == pytest.approx(0.25) and float(lst["dollars"]) == pytest.approx(375_000)
    assert rows["OTHR"]["listed"] is False and rows["OTHR"]["lists"] is None
    m.set("LIST", 1.60, 900_000)
    assert check(db, m, et(9, 34, 5))["new"] == []  # once a day: never moved, never stored again
    assert store.alerts_on(db, D)[0]["seen_at"] == et(9, 33, 5)
    [day] = db.execute("select * from breakout_days").fetchall()
    assert (day["first_check_at"], day["last_check_at"], day["checks"], day["watched"], day["movers"]) == (
        et(9, 33, 5), et(9, 34, 5), 2, 1, 0)  # the last check's counts: it asked no movers


def test_the_page_order_is_seen_then_the_earlier_bar_close(db):
    m = Market()
    m.set("LATE", 1.3, 1_000_000, bars=[MinuteBar(et(9, 31), 1.3, 1.25)])
    m.set("EARLY", 1.3, 1_000_000, bars=[MinuteBar(et(9, 30), 1.3, 1.25)])
    check(db, m, et(9, 36), watched={"LATE": "Flag", "EARLY": "Flag"})
    m.set("NEXT", 1.3, 1_000_000)
    check(db, m, et(9, 37), watched={"LATE": "Flag", "EARLY": "Flag", "NEXT": "Flag"})
    assert [r["symbol"] for r in store.alerts_on(db, D)] == ["EARLY", "LATE", "NEXT"]


def test_an_alerted_stock_s_high_is_followed_and_never_lowered(db):
    m = Market()
    m.set("LIST", 1.25, 300_000)
    check(db, m, et(9, 33, 5))
    m.set("LIST", 1.40, 900_000, at=et(9, 40, 2),
          bars=[MinuteBar(et(9, 33), 1.9, 1.3), MinuteBar(et(9, 35), 1.55, 1.5), MinuteBar(et(9, 39), 1.5, 1.4)])
    check(db, m, et(9, 40, 5))
    r = store.alerts_on(db, D)[0]
    # the 9:33 bar's 1.90 is in the alert's own minute; 1.55 in the 9:35 bar is the high after
    assert (r["high_after"], r["high_at"], r["last_price"], r["last_at"]) == (Decimal("1.55"), et(9, 36),
                                                                              Decimal("1.4"), et(9, 40, 2))
    m.set("LIST", 1.10, 950_000, at=et(9, 50, 1), bars=[MinuteBar(et(9, 49), 1.2, 1.1)])
    check(db, m, et(9, 50, 5))
    r = store.alerts_on(db, D)[0]
    assert (r["high_after"], r["high_at"], r["last_price"]) == (Decimal("1.55"), et(9, 36), Decimal("1.1"))


def test_a_check_with_no_answer_says_so_and_failing_movers_leave_the_list_stocks_checked(db):
    m = Market()

    def broken():
        raise OSError("down")

    out = check(db, m, et(9, 35), movers=broken)
    assert out["answered"] == 0 and "Alpaca movers: OSError" in out["note"] and "Yahoo answered none of 1" in out["note"]
    assert db.execute("select note from breakout_days").fetchone()["note"] == out["note"]


def run(db, market, *, start, end_at, mail=None, sip=None, movers=None, **more):
    """run_job on a fake clock that moves on with each sleep."""
    clock = {"now": start}

    def sleep(s):
        clock["now"] += timedelta(seconds=s)

    win = (et(9, 30), end_at)
    return job.run_job(db, "morning", win, clock=lambda: clock["now"], sleep=sleep, fetch=market.fetch,
                       movers=movers, sip=sip, mail=mail, app_url="https://app.example",
                       **{"log": lambda line: None, **more})


def test_the_job_waits_for_the_first_bar_checks_each_minute_and_emails_the_first_breakout_once(db):
    lists(db)
    m = Market()
    m.set("LIST", 1.25, 300_000, bars=[MinuteBar(et(9, 30), 1.25, 1.22)])
    mail = Mail()
    out = run(db, m, start=et(9, 20), end_at=et(9, 34), mail=mail)
    assert out["checks"] == 4 and out["alerts"] == 1 and out["emailed"] == "LIST"
    assert db.execute("select first_check_at from breakout_days").fetchone()["first_check_at"] == et(9, 30, 45)
    [(subject, body)] = mail.sent
    assert subject == "First breakout: LIST +25% from the open at 9:30"
    assert "LIST is today's first breakout: $1.25 at 9:30 ET, +25% from the open ($1.00), $0.4M traded." in body
    assert "On: +5% #1 / Model #3." in body and alerts.BREAKOUT_RECORD in body
    assert "https://app.example/breakouts" in body and alerts.FOOTER in body
    run(db, m, start=et(9, 34), end_at=et(9, 36), mail=mail)  # a later run sends nothing more
    assert len(mail.sent) == 1


def test_a_failed_email_is_tried_again_at_the_next_check(db):
    lists(db)
    m = Market()
    m.set("LIST", 1.25, 300_000)
    out = run(db, m, start=et(9, 31), end_at=et(9, 33), mail=Mail(fail=True))
    assert "smtp down" in out["email_error"]
    mail = Mail()
    run(db, m, start=et(9, 33), end_at=et(9, 34, 30), mail=mail)
    assert len(mail.sent) == 1


def test_a_late_first_check_says_when_a_bar_first_closed_over_the_level():
    r = {"symbol": "LIST", "move": 0.3, "seen_at": et(9, 40, 5), "crossed_at": et(9, 33), "listed": False,
         "lists": None, "alert_price": 1.3, "open": 1.0, "dollars": 2_000_000}
    subject, body = alerts.breakout_message(r, None)
    assert "Not on any of the morning's lists." in body
    assert "A one-minute bar first closed over its level at 9:33, before this check." in body
    _, soon = alerts.breakout_message({**r, "crossed_at": et(9, 38)}, None)
    assert "before this check" not in soon


def test_the_morning_lists_are_read_with_the_night_before_s_flags(db):
    lists(db)
    db.execute("insert into spike_watch (day, j_day, symbol, on_a, on_f, j_close, j_change, run5_change, volume_x,"
               " dollar_volume, up20, prior100, run5, volx10, float_source) values"
               " (%s, %s, 'SPK', true, false, 1, 0.3, 0.5, 12, 100000, true, false, true, true, 'none')", (D, PREV))
    for night, symbol in ((PREV, "FLG"), (date(2026, 12, 18), "OLD")):  # Monday's night is Friday's for Monday
        close = et(16, 0, day=night)
        db.execute("insert into afterhours_flag_nights (night, result_day, close_at, first_cutoff, last_cutoff,"
                   " universe, answered, in_band, flagged) values (%s, %s, %s, %s, %s, 10, 10, 5, 1)",
                   (night, night + timedelta(days=1), close, close, close))
        db.execute("insert into afterhours_flags (night, symbol, base, met_at, met_price, met_bars, listed_at,"
                   " listed_price, listed_move) values (%s, %s, 1, %s, 1.1, 5, %s, 1.1, 0.1)",
                   (night, symbol, close, close))
    got = store.morning_lists(db, D)
    assert [r["symbol"] for r in got["plus5"]] == ["LIST"] and got["spikes"] == ["SPK"]
    assert got["movers"] == [] and got["flags"] == ["FLG"]
    assert store.morning_lists(db, PREV)["flags"] == ["OLD"]


def test_a_plus5_stock_is_labelled_by_the_rank_its_page_shows(db):
    db.cursor().executemany(
        "insert into plus5_picks (day, rank, symbol, chance, high_mid_pct, prev_close, spread_pct, model_rank, order_rank)"
        " values (%s, %s, %s, 0.7, 8.5, 1.0, 2.0, %s, %s)",
        [(PREV, 1, "AAA", 12, None), (PREV, 2, "BBB", 2, None), (D, 1, "AAA", 12, 2), (D, 2, "BBB", 2, 1)])
    assert rule.labels(**store.morning_lists(db, PREV)) == {"AAA": "+5% #1", "BBB": "+5% #2 / Model #2"}
    assert rule.labels(**store.morning_lists(db, D)) == {"BBB": "+5% #1 / Model #2", "AAA": "+5% #2"}


def passed(symbols, shares):
    """A float pass that asked every symbol and got `shares` for each."""
    return FloatPass({s: FloatReading(shares, 5e6, None, None, D) for s in symbols}, len(symbols), None)


def answer(shares):
    """A float lookup that answers every symbol with `shares`, and what it was asked."""
    asked = []

    def lookup(symbols):
        asked.append(list(symbols))
        return passed(symbols, shares)

    return lookup, asked


FLOAT = ("float_shares", "float_source", "float_value", "float_at")


def test_a_new_alert_s_float_is_stored_in_the_same_check_before_the_email_is_built(db):
    lists(db)
    m = Market()
    m.set("LIST", 1.25, 300_000)
    lookup, asked = answer(2_000_000.0)
    seen_by_the_email = []

    def mail(subject, body):
        assert "Small float: about 2.0M shares free to trade, worth US$1.8M at the last close." in body
        seen_by_the_email.append(db.execute("select float_source from breakout_alerts").fetchone()["float_source"])

    out = run(db, m, start=et(9, 31), end_at=et(9, 34), mail=mail, float_lookup=lookup)
    assert out["floats"] == 1 and out["checks"] == 3 and seen_by_the_email == ["yahoo"]
    r = store.alerts_on(db, D)[0]
    assert tuple(r[c] for c in FLOAT) == (Decimal("2000000"), "yahoo", Decimal("1800000"), et(9, 31))
    assert asked == [["LIST"]]  # read once: the later checks never ask again
    again, asked_again = answer(9.0)
    run(db, m, start=et(9, 34), end_at=et(9, 36), float_lookup=again)  # nor does a restart
    assert asked_again == [] and tuple(store.alerts_on(db, D)[0][c] for c in FLOAT)[0] == Decimal("2000000")


def test_a_float_lookup_that_raises_never_stops_the_checks_the_alert_or_the_email(db):
    lists(db)
    m = Market()
    m.set("LIST", 1.25, 300_000)
    repo.save_floats(db, [{"symbol": "LIST", "float_shares": 3_000_000, "read_on": date(2026, 12, 10)}])
    asked, logged, mail = [], [], Mail()

    def broken(symbols):
        asked.append(list(symbols))
        raise RuntimeError("x" * 500)

    out = run(db, m, start=et(9, 31), end_at=et(9, 36), mail=mail, float_lookup=broken, log=logged.append)
    assert out["checks"] == 5 and out["alerts"] == 1 and out["emailed"] == "LIST" and len(mail.sent) == 1
    errors = [json.loads(line)["float_error"] for line in logged if "float_error" in line]
    assert asked == [["LIST"]] * 3 and len(errors) == 3  # asked again twice, then the saved reading is used
    assert all(e.startswith("RuntimeError: xxx") and len(e) == job.NOTE_CHARS for e in errors)
    r = store.alerts_on(db, D)[0]
    assert (r["float_shares"], r["float_source"], r["float_value"]) == (Decimal("3000000"), "saved", Decimal("2700000"))
    assert out["floats"] == 1


def three_alerts(db):
    """LIST (the day's first alert: its bar closed over the level first), then MOV1 and MOV2."""
    lists(db)
    m = Market()
    m.set("LIST", 1.25, 300_000, bars=[MinuteBar(et(9, 30), 1.25, 1.22)])
    m.set("MOV1", 1.35, 900_000)
    m.set("MOV2", 1.35, 900_000)
    return m


def test_the_email_waits_for_the_first_alert_s_float_only_and_the_others_are_read_after_it(db):
    m = three_alerts(db)
    events = []

    def lookup(symbols):
        events.append(list(symbols))
        return passed(symbols, 2_000_000.0)

    def mail(subject, body):
        assert subject.startswith("First breakout: LIST") and "Small float: about 2.0M shares" in body
        read = [r["symbol"] for r in store.alerts_on(db, D) if r["float_source"] is not None]
        events.append(f"email, read by then: {read}")

    out = run(db, m, start=et(9, 31), end_at=et(9, 33), mail=mail, float_lookup=lookup, movers=lambda: ["MOV1", "MOV2"])
    assert events == [["LIST"], "email, read by then: ['LIST']", ["MOV1", "MOV2"]]
    assert out["floats"] == 3 and out["checks"] == 2


@pytest.mark.parametrize("error", [TimeoutError("timed out after 5 s"), None])
def test_a_first_alert_without_an_answer_still_sends_the_email_and_is_asked_once_a_check(db, error):
    m = three_alerts(db)
    events, logged = [], []

    def lookup(symbols):
        events.append(list(symbols))
        if "LIST" in symbols:
            if error is not None:
                raise error
            return FloatPass({}, len(symbols), None)
        return passed(symbols, 2_000_000.0)

    out = run(db, m, start=et(9, 31), end_at=et(9, 36), mail=lambda subject, body: events.append("email"),
              float_lookup=lookup, movers=lambda: ["MOV1", "MOV2"], log=logged.append)
    # one ask a check for LIST, so its third is the third check's: then `unknown`, and nothing is asked again
    assert events == [["LIST"], "email", ["MOV1", "MOV2"], ["LIST"], ["LIST"]]
    assert out["emailed"] == "LIST" and out["checks"] == 5 and out["floats"] == 3
    assert {r["symbol"]: r["float_source"] for r in store.alerts_on(db, D)} == {
        "LIST": "unknown", "MOV1": "yahoo", "MOV2": "yahoo"}
    said = [json.loads(line)["float_error"] for line in logged if "float_error" in line]
    assert said == (["TimeoutError: timed out after 5 s"] * 3 if error is not None else [])


def test_a_float_that_cannot_be_stored_never_stops_the_checks_either(db, monkeypatch):
    lists(db)
    m = Market()
    m.set("LIST", 1.25, 300_000)
    logged, mail = [], Mail()

    def broken(*args, **kw):
        raise OSError("the write failed")

    monkeypatch.setattr(store, "set_float", broken)
    out = run(db, m, start=et(9, 31), end_at=et(9, 33), mail=mail, float_lookup=answer(2e6)[0], log=logged.append)
    assert out["checks"] == 2 and out["floats"] == 0 and len(mail.sent) == 1
    assert [json.loads(line) for line in logged if "float_error" in line] == [
        {"float_error": "OSError: the write failed"}] * 2


def test_without_a_float_lookup_the_job_reads_no_float(db):
    lists(db)
    m = Market()
    m.set("LIST", 1.25, 300_000)
    out = run(db, m, start=et(9, 31), end_at=et(9, 33))
    assert "floats" not in out and [store.alerts_on(db, D)[0][c] for c in FLOAT] == [None] * 4


def test_the_command_reads_floats_only_once_migration_0047_is_applied(db, monkeypatch, capsys):
    lists(db)
    m = Market()
    m.set("LIST", 1.25, 300_000)
    lookup, asked = answer(2_000_000.0)
    monkeypatch.setattr(floats, "yahoo_lookup", lambda: lookup)

    class Conn:
        def __enter__(self):
            return db

        def __exit__(self, *exc):
            return False

    monkeypatch.setattr(job, "connect", lambda url: Conn())
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")

    def main(start):
        clock = {"now": start}

        def sleep(s):
            clock["now"] += timedelta(seconds=max(s, 1800))  # a few checks to the window's end

        assert job.main(["--job", "morning"], clock=lambda: clock["now"], sleep=sleep, fetch=m.fetch, env={}) == 0
        return json.loads(capsys.readouterr().out.splitlines()[-1])

    db.execute("alter table breakout_alerts drop column float_shares, drop column float_source,"
               " drop column float_value, drop column float_at")
    out = main(et(9, 31))
    assert out["floats_skipped"] == "apply migration 0047" and "floats" not in out and out["alerts"] == 1
    assert asked == []
    db.execute((Path(__file__).parents[3] / "supabase/migrations/0047_breakout_float.sql").read_text(encoding="utf-8"))
    out = main(et(9, 31))
    assert out["floats"] == 1 and "floats_skipped" not in out and asked == [["LIST"]]


def settle_rows(db):
    m = Market()
    m.set("LIST", 1.25, 300_000, at=et(10, 0, day=PREV))
    store.insert_alert(db, {
        "day": PREV, "symbol": "LIST", "seen_at": et(10, 0, 5, PREV), "crossed_at": None, "listed": True,
        "lists": "+5% #1", "open": 1.0, "prev_close": 0.9, "alert_price": 1.25, "move": 0.25, "dollars": 375_000,
        "high_after": 1.3, "high_at": et(10, 5, day=PREV), "last_price": 1.2, "last_at": et(15, 59, day=PREV),
    })
    store.insert_alert(db, {
        "day": PREV, "symbol": "GONE", "seen_at": et(11, 0, 5, PREV), "crossed_at": None, "listed": False,
        "lists": None, "open": 1.0, "prev_close": 0.9, "alert_price": 1.3, "move": 0.3, "dollars": 2_000_000,
        "high_after": 1.45, "high_at": et(11, 30, day=PREV), "last_price": 1.4, "last_at": et(15, 59, day=PREV),
    })


def test_earlier_days_are_settled_from_alpaca_s_minute_bars_before_the_first_check(db):
    settle_rows(db)
    asked = []

    def sip(symbols, start, end):
        asked.append((list(symbols), start, end))
        utc = lambda t: t.astimezone(UTC)  # noqa: E731
        return {"LIST": [SipBar(utc(et(10, 0, day=PREV)), 1.9, 1.3, 1000), SipBar(utc(et(10, 1, day=PREV)), 1.6, 1.5, 1000),
                         SipBar(utc(et(15, 59, day=PREV)), 1.2, 1.15, 1000)]}

    out = run(db, Market(), start=et(9, 25), end_at=et(9, 26), sip=sip)
    assert out["settled"] == 2 and asked == [(["GONE", "LIST"], et(9, 30, day=PREV), et(16, 0, day=PREV))]
    rows = {r["symbol"]: r for r in db.execute("select * from breakout_alerts").fetchall()}
    lst = rows["LIST"]
    assert (lst["high_after"], lst["high_at"], lst["close"]) == (Decimal("1.6"), et(10, 2, day=PREV), Decimal("1.15"))
    gone = rows["GONE"]  # no bars at Alpaca: what the checks saw stays
    assert (gone["high_after"], gone["high_at"], gone["close"]) == (Decimal("1.45"), et(11, 30, day=PREV), None)
    assert lst["settled_at"] is not None and gone["settled_at"] is not None
    store.track(db, PREV, "LIST", 9.9, et(12, 0, day=PREV), 9.9, et(12, 0, day=PREV))  # a settled row never moves
    assert db.execute("select high_after from breakout_alerts where symbol='LIST'").fetchone()["high_after"] == Decimal("1.6")


def test_without_alpaca_s_keys_nothing_is_settled_and_a_failed_request_is_said(db):
    settle_rows(db)
    assert run(db, Market(), start=et(9, 25), end_at=et(9, 26))["settle_skipped"] == "no Alpaca keys"

    def broken(symbols, start, end):
        raise OSError("down")

    out = run(db, Market(), start=et(9, 25), end_at=et(9, 26), sip=broken)
    assert out["settled"] == 0 and "OSError" in out["settle_error"]
    assert db.execute("select count(*) as n from breakout_alerts where settled_at is null").fetchone()["n"] == 2


def test_a_check_that_keeps_failing_stops_the_run(db):
    lists(db)
    calls = []

    def broken(symbol, day):
        calls.append(symbol)
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        job.run_job(db, "morning", (et(9, 30), et(10, 30)), clock=lambda: et(9, 31), sleep=lambda s: None,
                    fetch=broken, movers=lambda: ["LIST"], sip=None, mail=None, app_url=None, log=lambda line: None)
    assert calls == ["LIST"] * job.CHECK_FAILURES


@pytest.mark.parametrize(("job_name", "now", "refused"), [
    ("morning", et(9, 9), True),  # more than 20 minutes early: the other daylight-saving start
    ("morning", et(9, 10), False),
    ("morning", et(12, 37), False),
    ("morning", et(12, 38), True),
    ("afternoon", et(12, 40), False),
    ("afternoon", et(16, 0), True),
])
def test_the_start_window(job_name, now, refused):
    win = job.window(job_name, D)
    assert win is not None
    assert (job.check_start(job_name, now, win) is not None) is refused


def test_no_window_on_a_holiday_and_an_early_close_cuts_the_afternoon():
    assert job.window("morning", date(2026, 12, 25)) is None
    assert job.window("afternoon", date(2026, 12, 24)) == (et(12, 38, day=date(2026, 12, 24)),
                                                            et(13, 0, day=date(2026, 12, 24)))
