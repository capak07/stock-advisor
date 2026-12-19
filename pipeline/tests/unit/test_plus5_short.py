from datetime import date, timedelta

import httpx
import pytest

from advisor.plus5 import short

HEADER = "Date|Symbol|ShortVolume|ShortExemptVolume|TotalVolume|Market"
T = date(2026, 12, 17)
LOOKBACK = [T - timedelta(days=i) for i in range(30, 10, -1)]  # 20 made-up days before T


@pytest.fixture(autouse=True)
def no_wait(monkeypatch):
    monkeypatch.setattr(short, "_sleep", lambda seconds: None)


def client_of(handler) -> httpx.Client:
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_parse_file_keeps_only_asked_symbols():
    text = "\n".join([
        HEADER,
        "20261217|ZAAA|300|0|1000|B,Q,N",
        "20261217|ZBBB|100|0|5000|B,Q,N",
        "20261217|ZCCC|not a number|0|1000|B,Q,N",
        "garbage",
        "",
    ])
    assert short.parse_file(text, {"ZAAA", "ZCCC", "ZDDD"}) == {"ZAAA": (300.0, 1000.0)}


def test_parse_file_reads_fractional_volumes():
    text = f"{HEADER}\n20261217|ZAAA|1079482.278810|214|2411484.203594|B,Q,N\n"
    assert short.parse_file(text, {"ZAAA"}) == {"ZAAA": (1079482.278810, 2411484.203594)}


def test_ratio_needs_10000_shares():
    data = {T: {"ZAAA": (5000.0, 9999.0)}} | {d: {"ZAAA": (3000.0, 10000.0)} for d in LOOKBACK}
    assert short.short_fields(T, {"ZAAA"}, data, LOOKBACK) == {"ZAAA": (None, None)}


def test_dev_is_ratio_minus_lookback_mean():
    data = {T: {"ZAAA": (50000.0, 100000.0)}} | {d: {"ZAAA": (30000.0, 100000.0)} for d in LOOKBACK}
    ratio, dev = short.short_fields(T, {"ZAAA"}, data, LOOKBACK)["ZAAA"]
    assert ratio == pytest.approx(0.5, abs=1e-9)
    assert dev == pytest.approx(0.2, abs=1e-9)


def test_dev_skips_lookback_days_without_a_value():
    data = {T: {"ZAAA": (50000.0, 100000.0)}}
    for i, d in enumerate(LOOKBACK):
        if i < 10:
            data[d] = {"ZAAA": (20000.0, 100000.0)}
        elif i < 15:
            data[d] = {"ZAAA": (1000.0, 5000.0)}  # under 10,000 shares: no value
        # the last 5 days: no file at all
    ratio, dev = short.short_fields(T, {"ZAAA"}, data, LOOKBACK)["ZAAA"]
    assert ratio == pytest.approx(0.5)
    assert dev == pytest.approx(0.3)


def test_dev_needs_ten_lookback_values():
    data = {T: {"ZAAA": (50000.0, 100000.0)}} | {d: {"ZAAA": (30000.0, 100000.0)} for d in LOOKBACK[:9]}
    ratio, dev = short.short_fields(T, {"ZAAA"}, data, LOOKBACK)["ZAAA"]
    assert ratio == pytest.approx(0.5)
    assert dev is None


def test_missing_t_file_gives_none():
    data = {d: {"ZAAA": (30000.0, 100000.0)} for d in LOOKBACK}
    assert short.short_fields(T, {"ZAAA"}, data, LOOKBACK) == {"ZAAA": (None, None)}


def test_symbol_absent_from_t_file_gives_none():
    data = {T: {"ZBBB": (50000.0, 100000.0)}} | {d: {"ZAAA": (30000.0, 100000.0)} for d in LOOKBACK}
    assert short.short_fields(T, {"ZAAA"}, data, LOOKBACK)["ZAAA"] == (None, None)


def test_fetch_leaves_out_404_and_html_days():
    good, missing, forbidden, html = date(2026, 12, 17), date(2026, 12, 16), date(2026, 12, 15), date(2026, 12, 14)
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        url = str(request.url)
        if url == short.URL.format(good):
            return httpx.Response(200, text=f"{HEADER}\n20261217|ZAAA|300|0|20000|B,Q,N\n")
        if url == short.URL.format(missing):
            return httpx.Response(404, text="not found")
        if url == short.URL.format(forbidden):
            return httpx.Response(403, text="<Error>AccessDenied</Error>")
        return httpx.Response(200, text="<html><body>Maintenance</body></html>")

    data, notes = short.fetch_short_volume([good, missing, forbidden, html], {"ZAAA"}, client_of(handler))
    assert data == {good: {"ZAAA": (300.0, 20000.0)}}
    assert notes == []
    assert len(seen) == 4  # a 403/404/HTML day is not retried
    assert all(r.headers["User-Agent"] == short.USER_AGENT for r in seen)


def test_fetch_retries_then_notes_a_failing_day():
    good, flaky, down = date(2026, 12, 17), date(2026, 12, 16), date(2026, 12, 15)
    calls = {good: 0, flaky: 0, down: 0}
    by_url = {short.URL.format(d): d for d in calls}

    def handler(request: httpx.Request) -> httpx.Response:
        day = by_url[str(request.url)]
        calls[day] += 1
        if day == flaky and calls[day] == 1:
            raise httpx.ReadTimeout("slow", request=request)
        if day == down:
            return httpx.Response(503, text="busy")
        return httpx.Response(200, text=f"{HEADER}\n20261217|ZAAA|300|0|20000|B,Q,N\n")

    data, notes = short.fetch_short_volume([good, flaky, down], {"ZAAA"}, client_of(handler))
    assert set(data) == {good, flaky}
    assert calls == {good: 1, flaky: 2, down: 3}  # 2 retries
    assert len(notes) == 1 and notes[0].startswith("2026-12-15") and "503" in notes[0]


def test_fetch_retries_then_notes_a_request_error_on_one_day():  # a bad body or a redirect loop, not a dead line
    good, bad = date(2026, 12, 17), date(2026, 12, 16)
    calls = {good: 0, bad: 0}
    by_url = {short.URL.format(d): d for d in calls}

    def handler(request: httpx.Request) -> httpx.Response:
        day = by_url[str(request.url)]
        calls[day] += 1
        if day == bad:
            raise httpx.DecodingError("bad gzip", request=request)
        return httpx.Response(200, text=f"{HEADER}\n20261217|ZAAA|300|0|20000|B,Q,N\n")

    data, notes = short.fetch_short_volume([good, bad], {"ZAAA"}, client_of(handler))
    assert data == {good: {"ZAAA": (300.0, 20000.0)}}  # the other day is kept
    assert calls == {good: 1, bad: 3}  # 2 retries
    assert notes == ["2026-12-16: DecodingError"]


def test_readings_uses_t_and_the_20_sessions_before_it():
    t = date(2026, 12, 17)  # a Thursday session
    asked = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(str(request.url))
        if str(request.url) == short.URL.format(t):
            return httpx.Response(200, text=f"{HEADER}\n20261217|ZAAA|50000|0|100000|B,Q,N\n")
        return httpx.Response(200, text=f"{HEADER}\n20261201|ZAAA|30000|0|100000|B,Q,N\n")

    fields, error = short.readings(t, {"ZAAA", "ZBBB"}, client_of(handler))
    assert error is None
    assert len(asked) == 21 and len(set(asked)) == 21
    assert short.URL.format(t) in asked
    assert short.URL.format(date(2026, 12, 18)) not in asked
    assert short.URL.format(date(2026, 11, 26)) not in asked  # Thanksgiving is no session
    assert short.URL.format(date(2026, 11, 18)) in asked  # the 20th session before T
    assert short.URL.format(date(2026, 11, 17)) not in asked
    ratio, dev = fields["ZAAA"]
    assert ratio == pytest.approx(0.5) and dev == pytest.approx(0.2)
    assert fields["ZBBB"] == (None, None)


def test_readings_names_failing_days_but_keeps_the_rest():
    t = date(2026, 12, 17)

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == short.URL.format(date(2026, 12, 1)):
            return httpx.Response(500, text="oops")
        return httpx.Response(200, text=f"{HEADER}\n20261217|ZAAA|50000|0|100000|B,Q,N\n")

    fields, error = short.readings(t, {"ZAAA"}, client_of(handler))
    assert fields["ZAAA"][0] == pytest.approx(0.5)
    assert error is not None and "2026-12-01" in error


@pytest.mark.parametrize(("status", "body"), [
    (403, "<Error>AccessDenied</Error>"),  # FINRA blocks the client, or T's file is late
    (200, "<html><body>Maintenance</body></html>"),  # a maintenance page in place of the file
], ids=["403", "html"])
def test_readings_names_t_when_its_file_is_missing(status, body):
    t = date(2026, 12, 17)
    fields, error = short.readings(t, {"ZAAA"}, client_of(lambda request: httpx.Response(status, text=body)))
    assert error == "2026-12-17: no file"
    assert fields.get("ZAAA", (None, None)) == (None, None)


def test_readings_keeps_missing_look_back_days_silent():  # holidays are routine
    t = date(2026, 12, 17)

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == short.URL.format(t):
            return httpx.Response(200, text=f"{HEADER}\n20261217|ZAAA|50000|0|100000|B,Q,N\n")
        return httpx.Response(404, text="not found")

    fields, error = short.readings(t, {"ZAAA"}, client_of(handler))
    assert error is None
    ratio, dev = fields["ZAAA"]
    assert ratio == pytest.approx(0.5) and dev is None


def test_readings_names_a_failing_t_once():
    t = date(2026, 12, 17)

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == short.URL.format(t):
            return httpx.Response(500, text="oops")
        return httpx.Response(200, text=f"{HEADER}\n20261201|ZAAA|30000|0|100000|B,Q,N\n")

    fields, error = short.readings(t, {"ZAAA"}, client_of(handler))
    assert error == "2026-12-17: HTTP 500"  # no second note saying T has no file
    assert fields["ZAAA"] == (None, None)


def test_readings_never_raises():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route", request=request)

    fields, error = short.readings(date(2026, 12, 17), {"ZAAA"}, client_of(handler))
    assert fields == {}
    assert error


def test_readings_never_raises_on_an_unexpected_error():
    def handler(request: httpx.Request) -> httpx.Response:
        raise RuntimeError("boom")

    fields, error = short.readings(date(2026, 12, 17), {"ZAAA"}, client_of(handler))
    assert fields == {}
    assert "boom" in error
