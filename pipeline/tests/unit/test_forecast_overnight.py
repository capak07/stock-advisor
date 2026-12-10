from datetime import UTC, date, datetime

import httpx
import pytest

from advisor.extended import overnight
from advisor.models import ET


def et(y: int, m: int, d: int, hh: int, mm: int) -> datetime:
    return datetime(y, m, d, hh, mm, tzinfo=ET)


def test_the_window_runs_from_8_pm_on_t_to_4_am_on_its_result_day():
    assert overnight.window(date(2026, 12, 9), date(2026, 12, 10)) == (et(2026, 12, 9, 20, 0), et(2026, 12, 10, 4, 0))
    # a Friday night's result day is Monday: the window holds Sunday night's session
    assert overnight.window(date(2026, 12, 4), date(2026, 12, 7)) == (et(2026, 12, 4, 20, 0), et(2026, 12, 7, 4, 0))


def test_the_highest_close_in_the_window_and_the_end_of_its_bar():
    start, end = overnight.window(date(2026, 12, 9), date(2026, 12, 10))
    # TOPP's Blue Ocean bars on Dec 9 to 10 (Alpaca, checked 2026-12-10), with bars just outside the window
    bars = [
        (et(2026, 12, 9, 19, 55), 1.5),  # after hours: not the overnight session
        (et(2026, 12, 9, 20, 0), 0.71),
        (et(2026, 12, 9, 20, 30), 0.9541),
        (et(2026, 12, 10, 3, 30), 0.899),
        (et(2026, 12, 10, 4, 0), 2.0),  # the pre-market: not the overnight session
    ]
    assert overnight.highest(bars, start, end) == (0.9541, et(2026, 12, 9, 20, 35))
    # a tie keeps the earliest bar
    tie = [(et(2026, 12, 9, 21, 0), 0.8), (et(2026, 12, 10, 1, 0), 0.8)]
    assert overnight.highest(tie, start, end) == (0.8, et(2026, 12, 9, 21, 5))
    # nothing in the window, or no bars: None
    assert overnight.highest(bars[:1] + bars[-1:], start, end) is None
    assert overnight.highest([], start, end) is None


def bars_page(symbol: str, closes: list[tuple[str, float]], token: str | None = None) -> dict:
    return {"bars": {symbol: [{"t": t, "o": c, "h": c, "l": c, "c": c, "v": 100} for t, c in closes]},
            "next_page_token": token}


def test_boats_bars_asks_alpacas_raw_blue_ocean_bars_with_the_keys_in_headers_and_follows_the_pages():
    seen: list[httpx.Request] = []
    pages = [
        bars_page("BRK.B", [("2026-12-10T01:30:00Z", 0.9541)], token="next1"),
        bars_page("TOPP", [("2026-12-10T08:30:00Z", 0.899)]),
    ]

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=pages[len(seen) - 1])

    client = httpx.Client(transport=httpx.MockTransport(answer))
    start, end = overnight.window(date(2026, 12, 9), date(2026, 12, 10))
    got = overnight.boats_bars(client, "kid", "sec", ["BRK-B", "TOPP"], start, end)
    assert got == {
        "BRK-B": [(datetime(2026, 12, 10, 1, 30, tzinfo=UTC), 0.9541)],
        "TOPP": [(datetime(2026, 12, 10, 8, 30, tzinfo=UTC), 0.899)],
    }
    first = seen[0]
    assert first.url.host == "data.alpaca.markets" and first.url.path == "/v2/stocks/bars"
    assert dict(first.url.params) == {
        "symbols": "BRK.B,TOPP", "timeframe": "5Min", "start": "2026-12-10T01:00:00Z", "end": "2026-12-10T09:00:00Z",
        "feed": "boats", "adjustment": "raw", "sort": "asc", "limit": "10000"}
    assert first.headers["APCA-API-KEY-ID"] == "kid" and first.headers["APCA-API-SECRET-KEY"] == "sec"
    assert "kid" not in str(first.url) and "sec" not in str(first.url)
    assert seen[1].url.params["page_token"] == "next1"


def test_boats_bars_raises_on_an_error_answer_and_the_summary_names_only_its_status():
    client = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(403, json={"message": "no"})))
    start, end = overnight.window(date(2026, 12, 9), date(2026, 12, 10))
    with pytest.raises(httpx.HTTPStatusError) as raised:
        overnight.boats_bars(client, "kid", "sec", ["TOPP"], start, end)
    assert overnight._error(raised.value) == "HTTP 403"
    assert overnight._error(ValueError("odd answer")) == "ValueError: odd answer"


def test_boats_bars_asks_in_batches_of_100():
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(request.url.params["symbols"])
        return httpx.Response(200, json={"bars": {}, "next_page_token": None})

    client = httpx.Client(transport=httpx.MockTransport(answer))
    start, end = overnight.window(date(2026, 12, 9), date(2026, 12, 10))
    symbols = [f"S{i:03d}" for i in range(150)]
    assert overnight.boats_bars(client, "kid", "sec", symbols, start, end) == {}
    assert [len(a.split(",")) for a in asked] == [100, 50]


def test_from_env_needs_both_keys(monkeypatch):
    monkeypatch.delenv("ALPACA_API_KEY_ID", raising=False)
    monkeypatch.delenv("ALPACA_API_SECRET_KEY", raising=False)
    assert overnight.from_env() is None
    monkeypatch.setenv("ALPACA_API_KEY_ID", "kid")
    assert overnight.from_env() is None
    monkeypatch.setenv("ALPACA_API_SECRET_KEY", "sec")
    assert callable(overnight.from_env())
