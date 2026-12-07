import contextlib
import json
from datetime import UTC, date, datetime

import pytest

from advisor.spikes import evening
from advisor.spikes.evening import evening_j


@pytest.mark.parametrize(("now", "j"), [
    (datetime(2026, 12, 7, 22, 30, tzinfo=UTC), date(2026, 12, 7)),   # Mon 5:30 PM EST
    (datetime(2026, 12, 7, 21, 30, tzinfo=UTC), date(2026, 12, 7)),   # 4:30 PM: 30 minutes after the close
    (datetime(2026, 12, 7, 21, 29, tzinfo=UTC), date(2026, 12, 4)),   # 4:29 PM: Friday's session
    (datetime(2026, 12, 8, 5, 30, tzinfo=UTC), date(2026, 12, 7)),    # Tue 0:30 AM: Monday's session
    (datetime(2026, 12, 5, 15, 0, tzinfo=UTC), date(2026, 12, 4)),    # Saturday: Friday's session again
    (datetime(2026, 11, 27, 18, 30, tzinfo=UTC), date(2026, 11, 27)),  # 1:30 PM after a 1:00 PM early close
    (datetime(2026, 11, 27, 18, 29, tzinfo=UTC), date(2026, 11, 25)),  # before it: Wednesday (Thanksgiving shut)
])
def test_j_is_the_latest_session_closed_at_least_thirty_minutes_ago(now, j):
    assert evening_j(now) == j


@pytest.mark.parametrize(("summary", "code"), [({"saved": 1}, 0), ({"saved": 0, "failed": "x"}, 1)])
def test_main_prints_one_json_line_and_fails_on_a_failed_summary(monkeypatch, capsys, summary, code):
    monkeypatch.setattr(evening, "connect", lambda url: contextlib.nullcontext(object()))
    monkeypatch.setattr(evening, "evening_floats", lambda conn, now_utc: summary)
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    assert evening.main() == code
    out = capsys.readouterr().out
    assert len(out.splitlines()) == 1
    assert json.loads(out) == summary
