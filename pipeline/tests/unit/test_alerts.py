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


def test_only_open_signals_with_a_big_target_are_emailed():
    rows = [
        signal("OPEN", "2.00", "1.50", "3.20", status="open"),
        signal("HIT", "0.77", "0.53", "1.25", status="target"),  # DOGZ 2026-12-21: found after its target
        signal("STOP", "3.58", "2.33", "6.08", status="stop"),
        signal("SMALL", "10.00", "9.70", "10.60", status="open"),
    ]
    assert [r["symbol"] for r in alerts.to_email(rows)] == ["OPEN"]


def test_an_email_long_after_the_breakout_says_late_and_shows_the_last_price():
    dogz = signal(
        "DOGZ", "0.77", "0.53", "1.25", trigger_at=datetime(2026, 12, 21, 15, 25, tzinfo=UTC),
        flat_by=datetime(2026, 12, 21, 20, 55, tzinfo=UTC), last_price=Decimal("1.17"),
    )
    subject, body = alerts.daytrade_message([dogz], None, now=datetime(2026, 12, 21, 17, 17, tzinfo=UTC))
    assert subject == "Day trade (late): DOGZ target +62%"
    assert body.splitlines()[0] == (
        "DOGZ broke out 10:25 at $0.77 · stop $0.53 · target $1.25 (+62%) · flat by 3:55 · Not picked"
        " · late: sent 12:17, 112 min after the breakout, last $1.17 (+52%)"
    )


def test_an_email_within_15_minutes_of_the_breakout_is_on_time():
    tvgn = signal("TVGN", "3.58", "2.33", "6.08", trigger_at=datetime(2026, 12, 21, 14, 55, tzinfo=UTC))
    for now in (datetime(2026, 12, 21, 14, 57, 32, tzinfo=UTC), datetime(2026, 12, 21, 15, 10, tzinfo=UTC)):
        subject, body = alerts.daytrade_message([tvgn], None, now=now)
        assert subject == "Day trade: TVGN target +70%"
        assert "late" not in body


def test_several_names_mark_only_the_late_ones():
    at = datetime(2026, 12, 21, 17, 0, tzinfo=UTC)
    rows = [
        signal("AAA", "1.00", "0.80", "1.60", trigger_at=at),
        signal("DOGZ", "0.77", "0.53", "1.25", trigger_at=datetime(2026, 12, 21, 15, 0, tzinfo=UTC)),
    ]
    subject, body = alerts.daytrade_message(rows, None, now=datetime(2026, 12, 21, 17, 1, tzinfo=UTC))
    assert subject == "Day trade: targets over +50%: AAA +60% · DOGZ +62% (late)"
    lines = body.splitlines()
    assert "late" not in lines[0]
    assert lines[1].endswith(" · late: sent 12:01, 121 min after the breakout")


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


BREAKOUT = {
    "symbol": "LIST", "move": 0.25, "seen_at": datetime(2026, 12, 30, 14, 33, 5, tzinfo=UTC), "crossed_at": None,
    "listed": True, "lists": "Flag", "alert_price": Decimal("1.25"), "open": Decimal("1.00"),
    "dollars": Decimal("375000"), "prev_close": Decimal("2.6"),
}


def test_a_small_float_first_breakout_says_so_with_its_record():
    r = {**BREAKOUT, "float_shares": Decimal("1190000"), "float_value": Decimal("3094000"), "float_source": "yahoo"}
    subject, body = alerts.breakout_message(r, "https://example.app")
    assert (subject, body.splitlines()[0]) == (
        alerts.breakout_message(BREAKOUT, None)[0], alerts.breakout_message(BREAKOUT, None)[1].splitlines()[0])
    assert body.splitlines()[1:] == [
        "Small float: about 1.1M shares free to trade, worth US$3.0M at the last close.", "",
        alerts.SMALL_FLOAT_RECORD, alerts.BREAKOUT_RECORD, "", "https://example.app/breakouts", alerts.FOOTER,
    ]
    assert alerts.SMALL_FLOAT_RECORD == (
        "In a replay of Oct 1 to Dec 21 2026 (828 alerts with a float reading), alerts with a float worth under US$5M at "
        "the last close reached +20% above the alert price on 38%, the others on 22%; they also closed lower (typically "
        "6% under the alert price, against 3% under). Past days, not a forecast."
    )


def test_the_small_float_line_cuts_its_numbers_so_it_never_prints_the_limit():
    def line(shares, value):
        r = {**BREAKOUT, "float_shares": shares, "float_value": value}
        return alerts.breakout_message(r, None)[1].splitlines()[1]

    assert line(812_400, 640_000) == (
        "Small float: about 812.4K shares free to trade, worth US$640.0K at the last close.")
    assert line(1_200_000_000, 4_999_999) == (
        "Small float: about 1.2B shares free to trade, worth US$4.9M at the last close.")
    assert "worth US$4.9M" in line(1_000_000, 4_970_000)
    assert line(999_960, 950) == "Small float: about 999.9K shares free to trade, worth US$950 at the last close."
    assert "worth US$2.1M" in line(3_000_000, 2_099_999.9999999998)  # 2.1M with a float's noise is not cut to 2.0M
    assert "about 3.1M shares" in line(3_100_000, 3_100_000.0) and "worth US$3.1M" in line(1, 3_100_000.0)


def test_a_breakout_without_a_small_float_reads_as_it_always_did():
    plain = alerts.breakout_message(BREAKOUT, None)  # a row without the float columns
    assert "float" not in plain[1]
    for shares, value in ((None, None), (Decimal("2000000"), None), (Decimal("2000000"), Decimal("5000000"))):
        assert alerts.breakout_message({**BREAKOUT, "float_shares": shares, "float_value": value}, None) == plain
