"""After-hours flags: Alpaca's consolidated (SIP) five-minute bars, on a faked Alpaca (`httpx.MockTransport`)."""

from datetime import UTC, datetime

import httpx
import pytest

from advisor.flags import alpaca
from advisor.flags.alpaca import SipBar
from flags_data import NIGHT, D, et

KEY_ID, SECRET = "fake-key-id", "fake-secret"  # made up: never a real key


def bars_page(symbol: str, bars: list[dict], token: str | None = None) -> dict:
    return {"bars": {symbol: [{"o": b["c"], "l": b["c"], **b} for b in bars]}, "next_page_token": token}


def test_sip_bars_asks_alpacas_raw_consolidated_bars_with_the_keys_in_headers_and_follows_the_pages():
    seen: list[httpx.Request] = []
    pages = [
        bars_page("BRK.B", [{"t": "2026-12-07T21:20:00Z", "h": 2.6, "c": 2.5, "v": 1200}], token="next1"),
        bars_page("ZAA", [{"t": "2026-12-07T21:25:00Z", "h": 3.0, "c": 2.9, "v": 500}]),
    ]

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=pages[len(seen) - 1])

    client = httpx.Client(transport=httpx.MockTransport(answer))
    start, end = NIGHT.close_at, et(D, 9, 30)
    got = alpaca.sip_bars(client, KEY_ID, SECRET, ["BRK-B", "ZAA"], start, end)
    assert got == {
        "BRK-B": [SipBar(datetime(2026, 12, 7, 21, 20, tzinfo=UTC), 2.6, 2.5, 1200.0, 2.5, None, 2.5)],
        "ZAA": [SipBar(datetime(2026, 12, 7, 21, 25, tzinfo=UTC), 3.0, 2.9, 500.0, 2.9, None, 2.9)],
    }
    first = seen[0]
    assert first.url.host == "data.alpaca.markets" and first.url.path == "/v2/stocks/bars"
    assert dict(first.url.params) == {
        "symbols": "BRK.B,ZAA", "timeframe": "5Min", "start": "2026-12-07T21:00:00Z", "end": "2026-12-08T14:30:00Z",
        "feed": "sip", "adjustment": "raw", "sort": "asc", "limit": "10000"}
    assert first.headers["APCA-API-KEY-ID"] == KEY_ID and first.headers["APCA-API-SECRET-KEY"] == SECRET
    assert KEY_ID not in str(first.url) and SECRET not in str(first.url)
    assert seen[1].url.params["page_token"] == "next1"


def test_sip_bars_reads_each_bars_low_and_vwap_and_a_missing_one_is_none():
    page = {"bars": {"ZAA": [
        {"t": "2026-12-07T21:20:00Z", "o": 2.5, "h": 2.6, "l": 2.4, "c": 2.5, "v": 1200, "vw": 2.53},
        {"t": "2026-12-07T21:25:00Z", "o": 2.5, "h": 2.7, "c": 2.6, "v": 300},  # no low, no vwap
    ]}, "next_page_token": None}
    client = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json=page)))
    [first, second] = alpaca.sip_bars(client, KEY_ID, SECRET, ["ZAA"], NIGHT.close_at, et(D, 9, 30))["ZAA"]
    assert (first.open, first.high, first.low, first.close, first.volume, first.vw) == (2.5, 2.6, 2.4, 2.5, 1200.0, 2.53)
    assert (second.low, second.vw) == (None, None)


def test_a_sip_bar_made_without_a_low_or_a_vwap_has_none():
    got = SipBar(datetime(2026, 12, 7, 21, 20, tzinfo=UTC), 2.6, 2.5, 1200.0)
    assert (got.low, got.vw) == (None, None)


def test_sip_bars_leaves_out_a_symbol_with_no_bar():
    client = httpx.Client(transport=httpx.MockTransport(
        lambda request: httpx.Response(200, json={"bars": {}, "next_page_token": None})))
    assert alpaca.sip_bars(client, KEY_ID, SECRET, ["ZAA"], NIGHT.close_at, et(D, 9, 30)) == {}


def test_sip_bars_asks_in_batches_of_100():
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(request.url.params["symbols"])
        return httpx.Response(200, json={"bars": {}, "next_page_token": None})

    client = httpx.Client(transport=httpx.MockTransport(answer))
    symbols = [f"Z{i:03d}" for i in range(150)]
    assert alpaca.sip_bars(client, KEY_ID, SECRET, symbols, NIGHT.close_at, et(D, 9, 30)) == {}
    assert [len(a.split(",")) for a in asked] == [100, 50]


def test_an_error_answer_raises_and_its_line_names_only_the_status():
    client = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(403, json={"message": "no"})))
    with pytest.raises(httpx.HTTPStatusError) as raised:
        alpaca.sip_bars(client, KEY_ID, SECRET, ["ZAA"], NIGHT.close_at, et(D, 9, 30))
    line = alpaca.error_line(raised.value)
    assert line == "HTTP 403"
    assert KEY_ID not in line and SECRET not in line
    assert alpaca.error_line(ValueError("odd answer")) == "ValueError: odd answer"


def test_from_env_needs_both_keys(monkeypatch):
    monkeypatch.delenv("ALPACA_API_KEY_ID", raising=False)
    monkeypatch.delenv("ALPACA_API_SECRET_KEY", raising=False)
    assert alpaca.from_env() is None
    monkeypatch.setenv("ALPACA_API_KEY_ID", KEY_ID)
    assert alpaca.from_env() is None
    monkeypatch.setenv("ALPACA_API_SECRET_KEY", SECRET)
    assert callable(alpaca.from_env())
    monkeypatch.delenv("ALPACA_API_KEY_ID")
    assert alpaca.from_env() is None


def test_from_env_asks_five_minute_bars_unless_told_another_size(monkeypatch):
    monkeypatch.setenv("ALPACA_API_KEY_ID", KEY_ID)
    monkeypatch.setenv("ALPACA_API_SECRET_KEY", SECRET)
    sizes: list[str] = []
    monkeypatch.setattr(alpaca, "sip_bars", lambda client, key_id, secret, symbols, start, end, timeframe: sizes.append(
        timeframe) or {})
    for fetch in (alpaca.from_env(), alpaca.from_env("1Min")):
        assert fetch is not None and fetch(["ZAA"], NIGHT.close_at, et(D, 9, 30)) == {}
    assert sizes == ["5Min", "1Min"]
