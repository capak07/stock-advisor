"""Email alerts: the account from the environment, the sender, and the text of each email."""

from datetime import UTC, datetime
from decimal import Decimal

import pytest

from advisor import alerts

ENV = {
    "SMTP_HOST": "smtp.example.com",
    "SMTP_PORT": "587",
    "SMTP_USER": "me@example.com",
    "SMTP_PASSWORD": "app-password",
    "ALERT_EMAIL_TO": "phone@example.com",
}


class FakeSMTP:
    made: list["FakeSMTP"] = []

    def __init__(self, host, port, timeout, **kwargs):
        self.host, self.port, self.timeout = host, port, timeout
        self.calls: list = []
        FakeSMTP.made.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def starttls(self, **kwargs):
        self.calls.append("starttls")

    def login(self, user, password):
        self.calls.append(("login", user, password))

    def send_message(self, msg):
        self.calls.append(("send", msg["From"], msg["To"], msg["Subject"], msg.get_content()))


class FakeSMTPLib:
    SMTP = FakeSMTP
    SMTP_SSL = FakeSMTP


@pytest.fixture(autouse=True)
def _reset():
    FakeSMTP.made = []


def test_alerts_are_off_without_every_secret():
    assert alerts.mailer_from_env({}) is None
    for name in ("SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "ALERT_EMAIL_TO"):
        assert alerts.mailer_from_env({**ENV, name: " "}) is None
    assert alerts.missing_settings({**ENV, "SMTP_PASSWORD": ""}) == ["SMTP_PASSWORD"]


def test_starttls_on_587_and_a_blank_port_means_587():
    send = alerts.mailer_from_env({**ENV, "SMTP_PORT": ""}, smtp=FakeSMTPLib)
    send("Subject line", "Body\n")
    (s,) = FakeSMTP.made
    assert (s.host, s.port, s.timeout) == ("smtp.example.com", 587, alerts.TIMEOUT)
    assert s.calls[0] == "starttls"
    assert s.calls[1] == ("login", "me@example.com", "app-password")
    assert s.calls[2] == ("send", "me@example.com", "phone@example.com", "Subject line", "Body\n")


def test_tls_from_the_start_on_465():
    send = alerts.mailer_from_env({**ENV, "SMTP_PORT": "465"}, smtp=FakeSMTPLib)
    send("S", "B\n")
    (s,) = FakeSMTP.made
    assert s.port == 465
    assert "starttls" not in s.calls


def pick(symbol, rank, model_rank, move, price="4.84", at="2026-12-16T13:20:00Z"):
    return {
        "symbol": symbol, "rank": rank, "model_rank": model_rank, "premarket_status": "priced",
        "premarket_move": Decimal(move), "premarket_price": Decimal(price),
        "premarket_at": datetime.fromisoformat(at.replace("Z", "+00:00")),
    }


def test_the_plus5_email():
    found = [("Best", pick("YAAS", 1, 2, "0.24")), ("Strong", pick("STAK", 3, 10, "0.36", price="1.12"))]
    subject, body = alerts.plus5_message(found, "https://example.app/")
    assert subject == "+5% Chance: Best YAAS · Strong STAK"
    assert body.splitlines() == [
        "Best: YAAS · #1 on the list · model #2 · up +24% before the open ($4.84 at 8:20)",
        "Strong: STAK · #3 on the list · model #10 · up +36% before the open ($1.12 at 8:20)",
        "",
        alerts.BEST_RECORD,
        alerts.STRONG_RECORD,
        "",
        "https://example.app/chance",
        alerts.FOOTER,
    ]


def test_the_plus5_email_groups_labels_and_skips_a_missing_link_and_price():
    found = [("Strong", pick("AAA", 2, 4, "0.2")), ("Strong", {**pick("BBB", 5, 9, "0.31"), "premarket_price": None})]
    subject, body = alerts.plus5_message(found, None)
    assert subject == "+5% Chance: Strong AAA BBB"
    lines = body.splitlines()
    assert lines[1] == "Strong: BBB · #5 on the list · model #9 · up +31% before the open"
    assert alerts.BEST_RECORD not in lines
    assert not any(line.startswith("http") for line in lines)
    assert lines[-1] == alerts.FOOTER


def signal(symbol, entry, stop, target, **over):
    return {
        "symbol": symbol, "market": "US", "entry": Decimal(entry), "stop": Decimal(stop), "target": Decimal(target),
        "trigger_at": datetime(2026, 12, 16, 14, 50, tzinfo=UTC), "flat_by": datetime(2026, 12, 16, 20, 55, tzinfo=UTC),
        "skill_rank": None, "rank": None, **over,
    }


def test_the_day_trade_email_for_one_stock():
    subject, body = alerts.daytrade_message([signal("SKIL", "2.84", "2.10", "4.41", skill_rank=2)], "https://example.app")
    assert subject == "Day trade: SKIL target +55%"
    assert body.splitlines() == [
        "SKIL broke out 9:50 at $2.84 · stop $2.10 · target $4.41 (+55%) · flat by 3:55 · The skill's #2",
        "",
        "https://example.app/daytrade",
        alerts.FOOTER,
    ]


def test_the_day_trade_email_for_several_names_each_list():
    rows = [
        signal("AAA", "1.00", "0.80", "1.60", rank=1),
        signal("BBB", "0.4639", "0.30", "0.80"),
        signal("CCC", "5.00", "3.00", "9.00", market="TSX"),
    ]
    subject, body = alerts.daytrade_message(rows, None)
    assert subject == "Day trade: targets over +50%: AAA +60% · BBB +72% · CCC +80%"
    lines = body.splitlines()
    assert lines[0].endswith("· Top 3 after your costs #1")
    assert lines[1] == "BBB broke out 9:50 at $0.4639 · stop $0.30 · target $0.80 (+72%) · flat by 3:55 · Not picked"
    assert lines[2].startswith("CCC (TSX) broke out")


def test_target_over_50_percent_is_strictly_more():
    assert alerts.big_target(signal("A", "2.00", "1.50", "3.01"))
    assert not alerts.big_target(signal("A", "2.00", "1.50", "3.00"))


def test_the_test_command_says_what_is_missing_and_fails(capsys):
    assert alerts.main(["--test"], env={**ENV, "SMTP_HOST": ""}) == 1
    out = capsys.readouterr().out
    assert "SMTP_HOST" in out
    assert "app-password" not in out


def test_the_test_command_sends_one_email(capsys):
    sent = []
    assert alerts.main(["--test"], env={**ENV, "APP_URL": "https://example.app"}, send=lambda s, b: sent.append((s, b))) == 0
    ((subject, body),) = sent
    assert subject == "stock-advisor: alert test"
    assert "https://example.app" in body
    assert body.rstrip().endswith(alerts.FOOTER)
