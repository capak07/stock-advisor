import json
import urllib.error
from datetime import date, datetime, time
from decimal import Decimal

import pytest

from advisor.daytrade import alert
from advisor.models import ET

DAY = date(2026, 12, 1)


def at(h, m):
    return datetime.combine(DAY, time(h, m), tzinfo=ET)


def row(**over):
    base = {
        "symbol": "OMH",
        "trigger_at": at(9, 50),
        "entry": Decimal("5.97"),
        "stop": Decimal("4.89"),
        "target": Decimal("8.13"),
        "flat_by": at(15, 55),
        "status": "open",
        "last_price": Decimal("6.40"),
        "last_at": at(10, 0),
        "exit_at": None,
        "exit_price": None,
        "replay": {"skipped": "only 9 full past session(s); need at least 20"},
        "net_replay_r": None,
        "skill_rank": 1,
    }
    return {**base, **over}


def test_the_push_for_an_open_number_one_with_no_replay():
    msg = alert.message_for(row(), "https://advisor.example.app/")
    assert msg["title"] == "Day trade #1: OMH"
    assert msg["message"] == (
        "Broke out 9:50 at $5.97 · now $6.40 · stop $4.89 · target $8.13 (2R)\n"
        "Flat by 3:55 · No replay: 9 days of history\n"
        "A rule match; nothing is ordered."
    )
    assert msg["click"] == "https://advisor.example.app/daytrade"


def test_with_no_price_yet_the_entry_stands_in_and_no_app_url_means_no_click():
    msg = alert.message_for(row(last_price=None, last_at=None), None)
    assert "now $5.97" in msg["message"]
    assert "click" not in msg


def test_a_number_one_that_already_ended_says_so():
    hit = alert.message_for(row(status="target", exit_at=at(9, 58), exit_price=Decimal("8.13")), None)
    assert "Broke out 9:50 at $5.97 · reached the target at 9:58 · stop $4.89" in hit["message"]
    assert "now" not in hit["message"]
    stopped = alert.message_for(row(status="stop", exit_at=at(10, 5), exit_price=Decimal("4.89")), None)
    assert "stopped out at 10:05" in stopped["message"]


def test_with_a_replay_it_gives_the_replays_r_after_costs():
    msg = alert.message_for(row(replay={"replays": 10000}, net_replay_r=Decimal("-0.21")), None)
    assert "Flat by 3:55 · Replays: −0.21R after costs" in msg["message"]
    up = alert.message_for(row(replay={"replays": 10000}, net_replay_r=Decimal("0.1")), None)
    assert "Replays: +0.10R after costs" in up["message"]
    assert alert.signed_r(-0.001) == "0.00R"  # as the web's fmtR: no sign on a zero
    assert alert.signed_r(0) == "0.00R"


def test_one_day_of_history_and_an_odd_skip_reason():
    one = alert.message_for(row(replay={"skipped": "only 1 full past session(s); need at least 20"}), None)
    assert "No replay: 1 day of history" in one["message"]
    odd = alert.message_for(row(replay={"skipped": "no bars left to replay after the entry"}), None)
    assert "Flat by 3:55 · No replay\n" in odd["message"]


def test_prices_under_a_dollar_keep_up_to_four_decimals():
    assert alert.price(Decimal("0.46")) == "$0.46"
    assert alert.price(0.4639) == "$0.4639"
    assert alert.price(0.5) == "$0.50"
    assert alert.price(1234.5) == "$1,234.50"
    msg = alert.message_for(row(entry=Decimal("0.46"), stop=Decimal("0.42"), target=Decimal("0.54"),
                                last_price=Decimal("0.4639")), None)
    assert "Broke out 9:50 at $0.46 · now $0.4639 · stop $0.42 · target $0.54 (2R)" in msg["message"]


def test_afternoon_times_are_twelve_hour():
    msg = alert.message_for(row(trigger_at=at(13, 5), flat_by=at(12, 55)), None)
    assert "Broke out 1:05 at" in msg["message"]
    assert "Flat by 12:55" in msg["message"]


class FakeResponse:
    def __init__(self, status=200):
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class Opener:
    def __init__(self, status=200, error=None):
        self.status, self.error, self.requests = status, error, []

    def __call__(self, req, timeout=None):
        self.requests.append((req, timeout))
        if self.error:
            raise self.error
        return FakeResponse(self.status)


def test_ntfy_publishes_json_to_the_server_root_so_the_topic_stays_out_of_the_url():
    opener = Opener()
    alert.ntfy("secret-topic-123", "https://ntfy.example/", opener)({"title": "T", "message": "M", "click": "https://x/daytrade"})
    (req, timeout), = opener.requests
    assert req.full_url == "https://ntfy.example/"
    assert "secret-topic-123" not in req.full_url
    assert req.get_method() == "POST"
    assert req.get_header("Content-type") == "application/json"
    assert timeout == alert.TIMEOUT
    body = json.loads(req.data.decode("utf-8"))
    assert body == {"topic": "secret-topic-123", "priority": 4, "tags": ["chart_with_upwards_trend"],
                    "title": "T", "message": "M", "click": "https://x/daytrade"}


def test_ntfy_raises_when_the_server_refuses():
    with pytest.raises(alert.AlertError):
        alert.ntfy("t", opener=Opener(status=503))({"title": "T", "message": "M"})
    boom = urllib.error.HTTPError("https://ntfy.sh/", 500, "Internal Server Error", {}, None)
    with pytest.raises(urllib.error.HTTPError):
        alert.ntfy("t", opener=Opener(error=boom))({"title": "T", "message": "M"})


def test_the_test_command_needs_a_topic(capsys):
    assert alert.main(["--test"], opener=Opener(), env={}) == 1
    assert "No NTFY_TOPIC" in capsys.readouterr().out


def test_the_test_command_sends_one_push(capsys):
    opener = Opener()
    env = {"NTFY_TOPIC": "  my-topic  ", "APP_URL": "https://advisor.example.app"}
    assert alert.main(["--test"], opener=opener, env=env) == 0
    assert "Test alert sent" in capsys.readouterr().out
    (req, _), = opener.requests
    assert req.full_url == "https://ntfy.sh/"
    body = json.loads(req.data.decode("utf-8"))
    assert body["topic"] == "my-topic"
    assert body["title"] == "Stock Advisor test alert"
    assert body["click"] == "https://advisor.example.app/daytrade"


def test_the_test_command_fails_plainly_when_ntfy_refuses(capsys):
    assert alert.main(["--test"], opener=Opener(status=500), env={"NTFY_TOPIC": "zz-secret-topic"}) == 1
    out = capsys.readouterr().out
    assert "The test alert was not sent" in out
    assert "zz-secret-topic" not in out  # the topic is a password: never printed
