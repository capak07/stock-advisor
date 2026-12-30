"""Email alerts to the owner's own inbox (owner 2026-12-16; docs/superpowers/specs/2026-12-16-email-alerts-design.md).

Two alerts:

- `plus5_email`: after the morning run stores the +5% Chance list, the shown stocks that carry the Best or Strong
  pill (advisor.plus5.pills).
- `daytrade_email`: after each Day trade cycle, the day's signals whose target is more than +50% above the entry and
  that are still open. One that goes out more than 15 minutes after its breakout says it is late, with the last price
  (owner 2026-12-21: DOGZ broke out 10:25 but was found 12:13, after its target, and the email went at 12:17).
- `breakout_email`: the day's first breakout (advisor.breakouts, owner 2026-12-22), once the Breakouts job stores it.

Each stock goes out at most once a day per alert: `email_alerts` records what was sent, and a send that fails is not
recorded, so the next cycle tries again. Callers catch every error: an email never fails a run or a job.

The mail account comes only from the environment (GitHub secrets): SMTP_HOST, SMTP_PORT (465: TLS from the start;
anything else: STARTTLS; blank: 587), SMTP_USER, SMTP_PASSWORD and ALERT_EMAIL_TO. With any of them missing, alerts
are off. APP_URL (a repository variable) adds a link to the page. `python -m advisor.alerts --test` sends a test
email (the "alert test" workflow).
"""

import argparse
import os
import smtplib
import ssl
import sys
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from email.message import EmailMessage
from typing import Any

import psycopg

from advisor.models import ET
from advisor.plus5.pills import pills
from advisor.store import repo

TIMEOUT = 20  # seconds
DEFAULT_PORT = 587
SSL_PORT = 465
REQUIRED = ("SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "ALERT_EMAIL_TO")
TARGET_OVER = 0.5  # a Day trade target more than +50% above the entry
LATE = timedelta(minutes=15)  # a Day trade email sent this long after the breakout bar closed says it is late
FOOTER = "Rule matches, not recommendations. Past days, not a forecast."
# The five-year replay behind the Breakouts email (2021 to Dec 2026, the same rule; BREAKOUT_RECORD in web/lib/breakouts.ts).
BREAKOUT_RECORD = (
    "In a five-year replay of this rule (2021 to Dec 2026), the day's first alert reached +20% above its alert price "
    "on 41% of days (median high +15%); held to the close it lost money on average."
)
# A float worth under this at the last close is a small float; its record is a replay's (both also in
# web/lib/breakout-alerts.ts).
SMALL_FLOAT_USD = 5_000_000
SMALL_FLOAT_RECORD = (
    "In a replay of Oct 1 to Dec 21 2026 (828 alerts with a float reading), alerts with a float worth under US$5M at "
    "the last close reached +20% above the alert price on 38%, the others on 22%; they also closed lower (typically 6% "
    "under the alert price, against 3% under). Past days, not a forecast."
)
BREAKOUT_LATE = timedelta(minutes=3)  # a first bar close over the level this much before the check is said in the email
# The records behind the pills, from BEST_LINE and STRONG_LINE in web/lib/chance.ts.
BEST_RECORD = (
    "Best: in a six-year replay (2021 to Oct 2026) the high reached +20% above the open on 49% of picks; "
    "the rule was found after looking at that data."
)
STRONG_RECORD = (
    "Strong: checked on 2024 to Oct 2026 before it was built, the high reached +20% above the open on 43%."
)

Send = Callable[[str, str], None]
Log = Callable[[str], None]
Row = Mapping[str, Any]


def missing_settings(env: Mapping[str, str]) -> list[str]:
    """The names of the required settings that are blank or absent (never their values)."""
    return [name for name in REQUIRED if not (env.get(name) or "").strip()]


def smtp_sender(host: str, port: int, user: str, password: str, to: str, smtp: Any = smtplib) -> Send:
    """A plain-text sender through the owner's own mail account."""

    def send(subject: str, body: str) -> None:
        msg = EmailMessage()
        msg["From"], msg["To"], msg["Subject"] = user, to, subject
        msg.set_content(body)
        context = ssl.create_default_context()
        if port == SSL_PORT:
            with smtp.SMTP_SSL(host, port, timeout=TIMEOUT, context=context) as s:
                s.login(user, password)
                s.send_message(msg)
        else:
            with smtp.SMTP(host, port, timeout=TIMEOUT) as s:
                s.starttls(context=context)
                s.login(user, password)
                s.send_message(msg)

    return send


def mailer_from_env(env: Mapping[str, str], smtp: Any = smtplib) -> Send | None:
    """The sender from the environment, or None (alerts off) when a required setting is missing."""
    if missing_settings(env):
        return None
    port = (env.get("SMTP_PORT") or "").strip()
    return smtp_sender(
        env["SMTP_HOST"].strip(), int(port) if port else DEFAULT_PORT, env["SMTP_USER"].strip(),
        env["SMTP_PASSWORD"], env["ALERT_EMAIL_TO"].strip(), smtp,
    )


def app_url_from_env(env: Mapping[str, str]) -> str | None:
    return (env.get("APP_URL") or "").strip() or None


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


def pct(x: float) -> str:
    return f"{x * 100:+.0f}%"


def _link(app_url: str | None, page: str) -> list[str]:
    return [f"{app_url.rstrip('/')}/{page}"] if app_url else []


def plus5_message(found: Sequence[tuple[str, Row]], app_url: str | None) -> tuple[str, str]:
    """The +5% Chance email: one line per pill stock, the records behind the pills, the link and the footer."""
    groups: dict[str, list[str]] = {}
    for label, r in found:
        groups.setdefault(label, []).append(r["symbol"])
    subject = "+5% Chance: " + " · ".join(f"{label} {' '.join(syms)}" for label, syms in groups.items())
    lines = []
    for label, r in found:
        line = (
            f"{label}: {r['symbol']} · #{r['rank']} on the list · model #{r['model_rank']}"
            f" · up {pct(float(r['premarket_move']))} before the open"
        )
        if r.get("premarket_price") is not None and r.get("premarket_at") is not None:
            line += f" ({price(r['premarket_price'])} at {clock(r['premarket_at'])})"
        lines.append(line)
    records = [text for label, text in (("Best", BEST_RECORD), ("Strong", STRONG_RECORD)) if label in groups]
    body = [*lines, "", *records, "", *_link(app_url, "chance"), FOOTER]
    return subject, "\n".join(body) + "\n"


def target_pct(r: Row) -> float:
    return float(r["target"]) / float(r["entry"]) - 1


def big_target(r: Row) -> bool:
    return target_pct(r) > TARGET_OVER


def to_email(rows: Sequence[Row]) -> list[Row]:
    """The signals worth an email: a target over +50% and still open. One that already hit its stop or target (found
    late: stage 2 charts only the busiest stocks each cycle, so a thin one can be confirmed long after its breakout)
    has nothing left to act on."""
    return [r for r in rows if big_target(r) and r.get("status", "open") == "open"]


def late_by(r: Row, now: datetime) -> int | None:
    """Whole minutes from the breakout bar's close (trigger_at) to `now` when that is more than LATE, else None."""
    gap = now - r["trigger_at"]
    return int(gap.total_seconds() // 60) if gap > LATE else None


def _late_note(r: Row, minutes: int, now: datetime) -> str:
    note = f" · late: sent {clock(now)}, {minutes} min after the breakout"
    if r.get("last_price") is not None:
        last = float(r["last_price"])
        note += f", last {price(last)} ({pct(last / float(r['entry']) - 1)})"
    return note


def _list_of(r: Row) -> str:
    if r.get("skill_rank") is not None:
        return f"The skill's #{r['skill_rank']}"
    if r.get("rank") is not None:
        return f"Top 3 after your costs #{r['rank']}"
    return "Not picked"


def daytrade_message(rows: Sequence[Row], app_url: str | None, now: datetime | None = None) -> tuple[str, str]:
    """The Day trade email: one line per stock with its breakout, stop, target, flat-by time and list. With `now` (when
    it goes out), a stock sent more than LATE after its breakout is marked late, with the minutes and its last price."""
    lates = [late_by(r, now) if now is not None else None for r in rows]
    if len(rows) == 1:
        late = " (late)" if lates[0] is not None else ""
        subject = f"Day trade{late}: {rows[0]['symbol']} target {pct(target_pct(rows[0]))}"
    else:
        subject = "Day trade: targets over +50%: " + " · ".join(
            f"{r['symbol']} {pct(target_pct(r))}{' (late)' if m is not None else ''}"
            for r, m in zip(rows, lates, strict=True)
        )
    lines = [
        f"{r['symbol']}{' (TSX)' if r.get('market') == 'TSX' else ''} broke out {clock(r['trigger_at'])}"
        f" at {price(r['entry'])} · stop {price(r['stop'])} · target {price(r['target'])} ({pct(target_pct(r))})"
        f" · flat by {clock(r['flat_by'])} · {_list_of(r)}"
        + (_late_note(r, m, now) if m is not None and now is not None else "")
        for r, m in zip(rows, lates, strict=True)
    ]
    body = [*lines, "", *_link(app_url, "daytrade"), FOOTER]
    return subject, "\n".join(body) + "\n"


def send_once(
    conn: psycopg.Connection,
    day: date,
    kind: str,
    items: Mapping[str, Any],
    compose: Callable[[list[Any]], tuple[str, str]],
    send: Send,
    sent_here: set[str] | None = None,
) -> list[str]:
    """Email the items (by key) not yet sent today for `kind`, in one email; record them once it went out. The keys
    sent, in order. `sent_here` remembers what this job sent, so a failed record never sends a stock twice."""
    already = repo.email_alerts_sent(conn, day, kind) | (sent_here or set())
    new = [key for key in items if key not in already]
    if not new:
        return []
    subject, body = compose([items[key] for key in new])
    send(subject, body)
    if sent_here is not None:
        sent_here.update(new)
    repo.record_email_alerts(conn, day, kind, new)
    return new


def plus5_email(conn: psycopg.Connection, day: date, send: Send, app_url: str | None) -> dict[str, Any]:
    """The morning's Best and Strong stocks, emailed once: {"sent": [...]}, or {"error": "..."}. Never raises."""
    try:
        found = {r["symbol"]: (label, r) for label, r in pills(repo.plus5_picks_on(conn, day))}
        sent = send_once(conn, day, "plus5", found, lambda chosen: plus5_message(chosen, app_url), send)
        return {"sent": sent}
    except Exception as exc:  # noqa: BLE001 - an email never fails the run
        return {"error": f"{type(exc).__name__}: {exc}"[:200]}


def daytrade_email(
    conn: psycopg.Connection,
    day: date,
    send: Send,
    app_url: str | None,
    sent_here: set[str] | None = None,
    now: datetime | None = None,
) -> list[str]:
    """Today's open Day trade signals with a target over +50% not emailed yet (to_email), in one email: the keys sent
    ("US:SKIL"). `now` (the job's clock; default the wall clock) marks one sent more than LATE after its breakout as
    late. Raises on a failure; the job catches it."""
    at = now if now is not None else datetime.now(UTC)
    items = {f"{r['market']}:{r['symbol']}": r for r in to_email(repo.daytrade_signals_for(conn, day))}
    return send_once(
        conn, day, "daytrade", items, lambda chosen: daytrade_message(chosen, app_url, at), send, sent_here
    )


def _cut(x: float) -> str:
    """1.2B, 3.1M, 812.4K, 950: one decimal from a thousand up, cut and never rounded up, so a float worth just under
    SMALL_FLOAT_USD does not read as the limit."""
    n = round(x, 6)  # a product's last-digit noise (2,099,999.9999999998) is not cut to 2.0M
    for size, unit in ((10**9, "B"), (10**6, "M"), (10**3, "K")):
        if n >= size:
            tenths = int(n / (size // 10))
            return f"{tenths // 10}.{tenths % 10}{unit}"
    return str(int(n))


def small_float_line(r: Row) -> str | None:
    """The line for an alert whose float was worth under SMALL_FLOAT_USD at the last close; None for any other alert
    and for one without a reading."""
    shares, value = r.get("float_shares"), r.get("float_value")
    if shares is None or value is None or float(value) >= SMALL_FLOAT_USD:
        return None
    return (
        f"Small float: about {_cut(float(shares))} shares free to trade, worth US${_cut(float(value))} at the last"
        " close."
    )


def breakout_message(r: Row, app_url: str | None) -> tuple[str, str]:
    """The Breakouts email: the day's first breakout, where it was listed, when a bar first closed over its level when
    that was more than BREAKOUT_LATE before the check, its small float when it has one (with that record), the replay's
    record, the link and the footer."""
    move = float(r["move"])
    subject = f"First breakout: {r['symbol']} {pct(move)} from the open at {clock(r['seen_at'])}"
    where = f"On: {r['lists']}." if r.get("listed") and r.get("lists") else "Not on any of the morning's lists."
    line = (
        f"{r['symbol']} is today's first breakout: {price(r['alert_price'])} at {clock(r['seen_at'])} ET,"
        f" {pct(move)} from the open ({price(r['open'])}), ${float(r['dollars']) / 1e6:.1f}M traded. {where}"
    )
    lines = [line]
    crossed = r.get("crossed_at")
    if crossed is not None and r["seen_at"] - crossed > BREAKOUT_LATE:
        lines.append(f"A one-minute bar first closed over its level at {clock(crossed)}, before this check.")
    records = [BREAKOUT_RECORD]
    small = small_float_line(r)
    if small is not None:
        lines.append(small)
        records.insert(0, SMALL_FLOAT_RECORD)
    body = [*lines, "", *records, "", *_link(app_url, "breakouts"), FOOTER]
    return subject, "\n".join(body) + "\n"


def breakout_email(
    conn: psycopg.Connection, day: date, first: Row | None, send: Send, app_url: str | None,
    sent_here: set[str] | None = None,
) -> list[str]:
    """The day's first breakout (`first`, the job's first stored alert), emailed once: the key sent ([symbol]) or [].
    Raises on a failure; the job catches it."""
    if first is None:
        return []
    return send_once(
        conn, day, "breakout", {first["symbol"]: first}, lambda chosen: breakout_message(chosen[0], app_url), send,
        sent_here,
    )


def check_message(app_url: str | None) -> tuple[str, str]:
    body = [
        "This is a test of the stock-advisor email alerts. If it reached your phone, they are set up.",
        "",
        "Alerts come when the morning +5% Chance list has a Best or Strong stock, when the Day trade list shows "
        "a stock whose target is more than +50% above its entry, and at the day's first breakout.",
        "",
        *_link(app_url, ""),
        FOOTER,
    ]
    return "stock-advisor: alert test", "\n".join(body) + "\n"


def main(argv: list[str] | None = None, env: Mapping[str, str] | None = None, send: Send | None = None) -> int:
    parser = argparse.ArgumentParser(prog="advisor.alerts")
    parser.add_argument("--test", action="store_true", required=True, help="send one test email")
    parser.parse_args(argv)
    env = os.environ if env is None else env
    if send is None:
        missing = missing_settings(env)
        if missing:
            print(f"Email alerts are off: missing {', '.join(missing)} (add them as GitHub secrets).")
            return 1
        send = mailer_from_env(env)
        assert send is not None
    subject, body = check_message(app_url_from_env(env))
    try:
        send(subject, body)
    except Exception as exc:  # noqa: BLE001 - said plainly, and the workflow fails visibly
        print(f"The test email failed: {type(exc).__name__}: {exc}")
        return 1
    print("Sent a test email.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
