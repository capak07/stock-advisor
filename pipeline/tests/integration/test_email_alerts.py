"""Email alerts against the database: each stock once a day per alert, the morning run's +5% email and the Day trade
job's email for targets over +50%."""

from datetime import UTC, date, datetime, time, timedelta

import pytest

from advisor import alerts, run
from advisor.collectors.cache import DiskCache
from advisor.daytrade import cycle
from advisor.daytrade.cycle import run_job
from advisor.models import ET, Market, RunKind, RunStatus
from advisor.run import RunDeps, execute_run
from advisor.store import repo
from fakes import fake_price_collectors

DAY = date(2026, 12, 16)


class Mail:
    def __init__(self, fail=False):
        self.sent: list[tuple[str, str]] = []
        self.fail = fail

    def __call__(self, subject, body):
        if self.fail:
            raise OSError("smtp down")
        self.sent.append((subject, body))


def pick(rank, symbol, model_rank, move, day=DAY):
    return {
        "day": day, "rank": rank, "symbol": symbol, "chance": 0.7, "high_mid_pct": 8.5, "prev_close": 1.0,
        "spread_pct": 2.0, "model_rank": model_rank, "premarket_status": "priced", "premarket_price": 1.0 + move,
        "premarket_move": move, "premarket_at": datetime(2026, 12, 16, 13, 20, tzinfo=UTC),
    }


def morning(day=DAY):
    """YAAS is Best (#1, model #2, +24%), STAK Strong (#3, model #10, +36%), the rest quiet."""
    rows = [pick(1, "YAAS", 2, 0.24, day), pick(2, "BIG", 30, 0.4, day), pick(3, "STAK", 10, 0.36, day)]
    return rows + [pick(r, f"Q{r}", 10 + r, 0.01, day) for r in range(4, 11)]


def test_the_plus5_email_names_best_and_strong_and_goes_out_once_a_day(db):
    repo.insert_plus5_picks(db, morning())
    mail = Mail()
    assert alerts.plus5_email(db, DAY, mail, "https://example.app") == {"sent": ["YAAS", "STAK"]}
    ((subject, body),) = mail.sent
    assert subject == "+5% Chance: Best YAAS · Strong STAK"
    assert "https://example.app/chance" in body
    assert alerts.plus5_email(db, DAY, mail, None) == {"sent": []}  # a re-run that morning
    assert len(mail.sent) == 1


def test_no_plus5_email_on_a_quiet_morning_or_before_the_list(db):
    mail = Mail()
    assert alerts.plus5_email(db, DAY, mail, None) == {"sent": []}
    repo.insert_plus5_picks(db, [pick(r, f"Q{r}", r, 0.07) for r in range(1, 11)])
    assert alerts.plus5_email(db, DAY, mail, None) == {"sent": []}
    assert mail.sent == []


def test_a_failed_send_is_named_and_not_recorded_so_it_can_go_again(db):
    repo.insert_plus5_picks(db, morning())
    assert alerts.plus5_email(db, DAY, Mail(fail=True), None) == {"error": "OSError: smtp down"}
    mail = Mail()
    assert alerts.plus5_email(db, DAY, mail, None) == {"sent": ["YAAS", "STAK"]}


def signal(symbol, entry, stop, target, day=DAY, market="US"):
    return {
        "day": day, "symbol": symbol, "market": market, "name": symbol + " Inc",
        "trigger_at": datetime(2026, 12, 16, 14, 50, tzinfo=UTC), "entry": entry, "or_high": entry * 0.99,
        "or_low": stop, "stop": stop, "target": target, "volume_x": 2.0, "cost_pct": 0.2, "cost_r": 0.07,
        "replay": {"p": 1}, "history": {"n": 2}, "net_replay_r": 0.3, "net_history_r": None,
        "eligible": True, "headlines": [], "flat_by": datetime(2026, 12, 16, 20, 55, tzinfo=UTC),
    }


def _day_row(db, day=DAY):
    repo.start_daytrade_day(db, day, "scanning")


ON_TIME = datetime(2026, 12, 16, 14, 52, tzinfo=UTC)  # 2 minutes after signal()'s 9:50 breakout


def test_a_signal_that_already_hit_its_target_or_stop_is_not_emailed(db):
    _day_row(db)
    repo.upsert_daytrade_signal(db, signal("HIT", 0.77, 0.53, 1.25))
    repo.upsert_daytrade_signal(db, signal("STOP", 3.58, 2.33, 6.08))
    db.execute("update daytrade_signals set status = 'target' where symbol = 'HIT'")
    db.execute("update daytrade_signals set status = 'stop' where symbol = 'STOP'")
    mail = Mail()
    assert alerts.daytrade_email(db, DAY, mail, None, now=ON_TIME) == []
    assert mail.sent == []


def test_a_signal_emailed_long_after_its_breakout_is_marked_late(db):
    _day_row(db)
    repo.upsert_daytrade_signal(db, signal("DOGZ", 0.77, 0.53, 1.25))
    db.execute("update daytrade_signals set last_price = 1.17 where symbol = 'DOGZ'")
    mail = Mail()
    later = datetime(2026, 12, 16, 16, 42, tzinfo=UTC)  # 11:42, 112 minutes after the 9:50 breakout
    assert alerts.daytrade_email(db, DAY, mail, None, now=later) == ["US:DOGZ"]
    ((subject, body),) = mail.sent
    assert subject == "Day trade (late): DOGZ target +62%"
    assert "late: sent 11:42, 112 min after the breakout, last $1.17 (+52%)" in body


def test_the_day_trade_email_sends_each_big_target_once(db):
    _day_row(db)
    repo.upsert_daytrade_signal(db, signal("BIG", 2.0, 1.5, 3.2))  # +60%
    repo.upsert_daytrade_signal(db, signal("SMALL", 10.0, 9.7, 10.6))  # +6%
    mail = Mail()
    assert alerts.daytrade_email(db, DAY, mail, None, now=ON_TIME) == ["US:BIG"]
    assert mail.sent[0][0] == "Day trade: BIG target +60%"
    repo.upsert_daytrade_signal(db, signal("NEW", 1.0, 0.8, 1.55))  # +55%, found by a later cycle
    assert alerts.daytrade_email(db, DAY, mail, None, now=ON_TIME) == ["US:NEW"]
    assert alerts.daytrade_email(db, DAY, mail, None, now=ON_TIME) == []
    assert [s for s, _ in mail.sent] == ["Day trade: BIG target +60%", "Day trade: NEW target +55%"]


def test_a_stock_sent_by_this_job_is_not_sent_again_even_if_the_record_failed(db, monkeypatch):
    _day_row(db)
    repo.upsert_daytrade_signal(db, signal("BIG", 2.0, 1.5, 3.2))
    monkeypatch.setattr(repo, "record_email_alerts", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("db down")))
    mail, here = Mail(), set()
    with pytest.raises(RuntimeError):
        alerts.daytrade_email(db, DAY, mail, None, sent_here=here, now=ON_TIME)
    assert here == {"US:BIG"}
    assert alerts.daytrade_email(db, DAY, mail, None, sent_here=here, now=ON_TIME) == []
    assert len(mail.sent) == 1


class SimClock:
    def __init__(self, start):
        self.t = start

    def now(self):
        return self.t

    def sleep(self, seconds):
        self.t += timedelta(seconds=seconds)


def _fake_cycle(rows):
    def run_cycle(conn, client, listings, now, **kwargs):
        for row in rows:
            repo.upsert_daytrade_signal(conn, row)
        return {"ok": True, "candidates": [], "new": 0, "tracked": 0, "errors": 0, "charted": {}}

    return run_cycle


def test_the_day_trade_job_emails_a_big_target_once(db, monkeypatch):
    monkeypatch.setattr(cycle, "run_cycle", _fake_cycle([signal("BIG", 2.0, 1.5, 3.2), signal("SMALL", 10.0, 9.7, 10.6)]))
    clock, mail = SimClock(datetime.combine(DAY, time(9, 35), tzinfo=ET)), Mail()
    out = run_job(db, None, [], "morning", clock=clock.now, sleep=clock.sleep, news_get=lambda u: "", mail=mail)
    assert len(out["cycles"]) > 1
    assert [s for s, _ in mail.sent] == ["Day trade: BIG target +60%"]


def test_a_failing_email_never_stops_the_day_trade_job(db, monkeypatch):
    monkeypatch.setattr(cycle, "run_cycle", _fake_cycle([signal("BIG", 2.0, 1.5, 3.2)]))
    clock, logs = SimClock(datetime.combine(DAY, time(9, 35), tzinfo=ET)), []
    out = run_job(
        db, None, [], "morning", clock=clock.now, sleep=clock.sleep, news_get=lambda u: "", log=logs.append,
        mail=Mail(fail=True),
    )
    assert out["cycles"][-1]["ok"]
    assert any(line.startswith("email alert failed: OSError: smtp down") for line in logs)


# The run tests use test_run's morning, whose fake prices are fresh.
NOW = datetime(2026, 10, 14, 12, 15, tzinfo=UTC)
RUN_DAY = date(2026, 10, 14)
SMALL = {Market.US: 3, Market.TSX: 2}


def _deps(db, tmp_path, mail):
    return RunDeps(db, DiskCache(tmp_path), fake_price_collectors(["AAA", "BBB", "CCC"], ["RY.TO", "TD.TO"]),
                   mail=mail, app_url="https://example.app")


def test_the_morning_run_emails_the_pills_after_the_list_is_stored(db, tmp_path, monkeypatch):
    def plus5(conn, *args, **kwargs):
        repo.insert_plus5_picks(conn, morning(RUN_DAY))
        return {"listed": 10}

    monkeypatch.setattr(run, "plus5_stage", plus5)
    mail = Mail()
    outcome = execute_run(_deps(db, tmp_path, mail), RunKind.PRE_OPEN, NOW, min_universe=SMALL)
    assert outcome.status is RunStatus.SUCCESS
    assert outcome.summary["plus5_alert"] == {"sent": ["YAAS", "STAK"]}
    assert [s for s, _ in mail.sent] == ["+5% Chance: Best YAAS · Strong STAK"]


def test_the_morning_run_without_email_settings_has_no_alert_key(db, tmp_path, monkeypatch):
    monkeypatch.setattr(run, "plus5_stage", lambda conn, *a, **k: repo.insert_plus5_picks(conn, morning(RUN_DAY)) and {})
    outcome = execute_run(_deps(db, tmp_path, None), RunKind.PRE_OPEN, NOW, min_universe=SMALL)
    assert "plus5_alert" not in outcome.summary
