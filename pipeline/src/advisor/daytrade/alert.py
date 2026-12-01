"""The Day trade #1 alert: one ntfy push a day with the skill's #1 (owner 2026-12-01).

The skill's top 3 is set from 10:00 ET (cycle.SKILL_AT). After each cycle the job calls `maybe_alert`: the day's
#1, not yet sent, goes out as one push; the day row then records when and which stock, so no later cycle or job
sends it again. A failed send is retried at the next cycle; nothing here ever fails a cycle.

`python -m advisor.daytrade.alert --test` sends a test push (the "alert test" workflow), to check the setup.
The topic comes only from the NTFY_TOPIC environment variable (a GitHub secret): ntfy's topic name is its password.
"""

import argparse
import json
import os
import re
import sys
import urllib.request
from collections.abc import Callable, Mapping
from datetime import date, datetime
from typing import Any

import psycopg

from advisor.models import ET
from advisor.store import repo

NTFY_SERVER = "https://ntfy.sh"
TIMEOUT = 15  # seconds
PRIORITY = 4  # ntfy "high": shows as a heads-up notification
TAGS = ["chart_with_upwards_trend"]
DISCLAIMER = "A rule match; nothing is ordered."
MINUS = "−"

Notify = Callable[[Mapping[str, Any]], None]
Log = Callable[[str], None]


class AlertError(Exception):
    """ntfy did not accept the message."""


def price(x: Any) -> str:
    """$5.97; under $1 up to 4 decimals, at least 2 ($0.46, $0.4639)."""
    v = float(x)
    if abs(v) >= 1:
        return f"${v:,.2f}"
    text = f"{v:.4f}".rstrip("0")
    whole, _, frac = text.partition(".")
    return f"${whole}.{frac.ljust(2, '0')}"


def clock(t: datetime) -> str:
    """9:50, 3:55: New York time, 12-hour, no AM/PM."""
    et = t.astimezone(ET)
    return f"{et.hour % 12 or 12}:{et.minute:02d}"


def signed_r(r: Any) -> str:
    """+0.53R, −0.12R, 0.00R: as the web's fmtR."""
    v = float(r)
    text = f"{abs(v):.2f}"
    sign = "" if float(text) == 0 else "+" if v > 0 else MINUS
    return f"{sign}{text}R"


def _multiple(entry: float, stop: float, target: float) -> str:
    k = (target - entry) / (entry - stop) if entry > stop else 0.0
    k = round(k, 1)
    return f"{k:g}R"


_SESSIONS = re.compile(r"only (\d+) full past session")


def _replay_part(row: Mapping[str, Any]) -> str:
    rep = row.get("replay") or {}
    if isinstance(rep, Mapping) and "skipped" in rep:
        m = _SESSIONS.search(str(rep["skipped"]))
        if m:
            n = int(m.group(1))
            return f"No replay: {n} {'day' if n == 1 else 'days'} of history"
        return "No replay"
    if row.get("net_replay_r") is not None:
        return f"Replays: {signed_r(row['net_replay_r'])} after costs"
    return "No replay"


def _where_now(row: Mapping[str, Any]) -> str:
    status = row.get("status")
    exit_at = row.get("exit_at")
    when = f" at {clock(exit_at)}" if exit_at is not None else ""
    if status == "target":
        return f"reached the target{when}"
    if status == "stop":
        return f"stopped out{when}"
    if status == "flat":
        return f"closed flat{when}"
    last = row.get("last_price")
    return f"now {price(last if last is not None else row['entry'])}"


def click_url(app_url: str | None) -> str | None:
    return f"{app_url.rstrip('/')}/daytrade" if app_url else None


def message_for(row: Mapping[str, Any], app_url: str | None) -> dict[str, Any]:
    """The push for the day's #1: a title and three lines (see the design, 2026-12-01)."""
    entry, stop, target = float(row["entry"]), float(row["stop"]), float(row["target"])
    first = (
        f"Broke out {clock(row['trigger_at'])} at {price(entry)} · {_where_now(row)} · "
        f"stop {price(stop)} · target {price(target)} ({_multiple(entry, stop, target)})"
    )
    second = f"Flat by {clock(row['flat_by'])} · {_replay_part(row)}"
    msg: dict[str, Any] = {"title": f"Day trade #1: {row['symbol']}", "message": f"{first}\n{second}\n{DISCLAIMER}"}
    url = click_url(app_url)
    if url:
        msg["click"] = url
    return msg


def ntfy(topic: str, server: str = NTFY_SERVER, opener: Callable[..., Any] = urllib.request.urlopen) -> Notify:
    """A sender for `topic`: JSON published to the server root, so the topic stays out of every URL and log."""
    url = server.rstrip("/") + "/"

    def send(msg: Mapping[str, Any]) -> None:
        body = {"topic": topic, "priority": PRIORITY, "tags": TAGS, **msg}
        req = urllib.request.Request(
            url,
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": "stock-advisor/1.0"},
            method="POST",
        )
        with opener(req, timeout=TIMEOUT) as r:
            status = getattr(r, "status", 200)
        if not 200 <= status < 300:
            raise AlertError(f"ntfy answered HTTP {status}")

    return send


def maybe_alert(
    conn: psycopg.Connection,
    day: date,
    notify: Notify | None,
    app_url: str | None,
    now: datetime,
    log: Log = print,
) -> bool:
    """Send the day's #1 if it is set and not sent yet. True only when a push went out (even if recording it
    failed: the caller then keeps it from going out again)."""
    if notify is None:
        return False
    d = repo.daytrade_day(conn, day)
    if d is None or d.get("alert_sent_at") is not None:
        return False
    first = next((r for r in repo.daytrade_signals_for(conn, day) if r.get("skill_rank") == 1), None)
    if first is None:
        return False
    try:
        notify(message_for(first, app_url))
    except Exception as e:  # noqa: BLE001 - retried at the next cycle
        log(f"#1 alert not sent: {type(e).__name__}: {e}")
        return False
    log(f"#1 alert sent: {first['symbol']}")
    try:
        repo.update_daytrade_day(conn, day, alert_sent_at=now, alert_symbol=first["symbol"])
    except Exception as e:  # noqa: BLE001 - e.g. migration 0021 not applied yet
        log(f"#1 alert sent but not recorded: {type(e).__name__}: {e}")
    return True


def setup_message(app_url: str | None) -> dict[str, Any]:
    msg: dict[str, Any] = {
        "title": "Stock Advisor test alert",
        "message": f"Day trade #1 alerts arrive here, about 10:00 AM ET on trading days.\n{DISCLAIMER}",
    }
    url = click_url(app_url)
    if url:
        msg["click"] = url
    return msg


def main(
    argv: list[str] | None = None,
    *,
    opener: Callable[..., Any] = urllib.request.urlopen,
    env: Mapping[str, str] | None = None,
) -> int:
    p = argparse.ArgumentParser(prog="python -m advisor.daytrade.alert", description="Send a test #1 alert.")
    p.add_argument("--test", action="store_true", required=True, help="send a test push to NTFY_TOPIC")
    p.parse_args(argv)
    env = os.environ if env is None else env
    topic = (env.get("NTFY_TOPIC") or "").strip()
    if not topic:
        print("No NTFY_TOPIC: add it as a repository secret (Settings > Secrets and variables > Actions), then run again.")
        return 1
    server = (env.get("NTFY_SERVER") or "").strip() or NTFY_SERVER
    try:
        ntfy(topic, server, opener)(setup_message((env.get("APP_URL") or "").strip() or None))
    except Exception as e:  # noqa: BLE001 - said plainly; the workflow fails
        print(f"The test alert was not sent: {type(e).__name__}: {e}")
        return 1
    print("Test alert sent: it should be on your phone now.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
