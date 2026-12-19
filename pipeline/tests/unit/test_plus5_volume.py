from datetime import UTC, date, datetime, time, timedelta

import httpx
import pytest

from advisor.models import ET
from advisor.plus5 import volume
from advisor.plus5.volume import Bar

T = date(2026, 12, 17)
LIST_DAY = date(2026, 12, 18)
AT_815 = datetime.combine(LIST_DAY, time(8, 15), tzinfo=ET)
AT_930 = datetime.combine(LIST_DAY, time(9, 30), tzinfo=ET)


def five(hh: int, mm: int, o=1.0, h=1.0, low=1.0, c=1.0, v=100.0, vw=1.0) -> Bar:
    return Bar(datetime.combine(LIST_DAY, time(hh, mm), tzinfo=ET), o, h, low, c, v, vw)


def daily(day: date, dollars: float) -> Bar:
    # Alpaca stamps a daily bar at New York midnight (sent in UTC); price 1.0, so volume = dollars
    start = datetime.combine(day, time(0, 0), tzinfo=ET).astimezone(UTC)
    return Bar(start, 1.0, 1.0, 1.0, 1.0, dollars, 1.0)


def dailies(n: int, dollars: float = 1000.0) -> list[Bar]:
    return [daily(T - timedelta(days=i), dollars) for i in range(n - 1, -1, -1)]


def fields(five_bars, daily_bars, now=AT_815, symbol="ZAAA"):
    return volume.volume_fields(T, LIST_DAY, [symbol], {symbol: five_bars}, {symbol: daily_bars}, now)[symbol]


def test_price_uses_vw_else_close():
    assert volume.bar_price(five(7, 0, c=1.2, vw=1.5)) == 1.5
    assert volume.bar_price(five(7, 0, c=1.2, vw=0.0)) == 1.2


def test_pm_counts_only_bars_ending_by_the_end():
    bars = [
        five(3, 55, v=5000.0),  # starts before 4:00 AM
        five(7, 0, low=0.1, h=5.0, v=0.0),  # no volume: never counts, not even for the range
        five(7, 45, h=1.1, low=0.9),
        five(7, 50),  # ends 7:55, by 8:15 - 16 min = 7:59
        five(7, 55, v=1000.0),  # ends 8:00, after 7:59
    ]
    pm, _, rng = fields(bars, [], now=AT_815)
    assert pm == pytest.approx(200.0)
    assert rng == pytest.approx(0.2)

    late = [five(7, 55), five(8, 0, v=1000.0)]  # by 9:30 the end is 8:00: 7:55 ends there, 8:00 does not
    pm, _, rng = fields(late, [], now=AT_930)
    assert pm == pytest.approx(100.0)
    assert rng is None

    at_820 = datetime.combine(LIST_DAY, time(8, 20), tzinfo=ET)  # 8:20 - 16 min = 8:04, after the 8:00 end
    pm, _, _ = fields(late, [], now=at_820)
    assert pm == pytest.approx(100.0)  # 7:55 counts, 8:00 does not


def test_ratio_is_pm_over_median_of_20():
    days = [*dailies(25), daily(LIST_DAY, 1_000_000.0)]
    pm, ratio, _ = fields([five(7, 0, v=4000.0)], days)
    assert pm == pytest.approx(4000.0)
    assert ratio == pytest.approx(4.0)


def test_ratio_reads_no_daily_bar_after_t():
    # 9 bars dated <= T and one on the list day: with that bar 10 would count and the ratio would be 4.0
    assert fields([five(7, 0, v=4000.0)], [*dailies(9), daily(LIST_DAY, 1000.0)])[1] is None
    # 20 bars dated <= T at $1,000 and 15 later at $1: counted, the later ones would move the median to $1
    later = [daily(LIST_DAY + timedelta(days=i), 1.0) for i in range(15)]
    assert fields([five(7, 0, v=4000.0)], [*dailies(20), *later])[1] == pytest.approx(4.0)


def test_ratio_uses_the_last_20():
    older = [daily(T - timedelta(days=i), 1.0) for i in range(24, 19, -1)]  # 5 older days at $1
    recent = [daily(T - timedelta(days=i), 1000.0 if i % 2 else 3000.0) for i in range(19, -1, -1)]
    _, ratio, _ = fields([five(7, 0, v=4000.0)], [*older, *recent])
    assert ratio == pytest.approx(2.0)  # median of the last 20 is $2,000 (of all 25 it would be $1,000)


def test_ratio_needs_ten_daily_bars():
    pm, ratio, _ = fields([five(7, 0, v=4000.0)], dailies(9))
    assert pm == pytest.approx(4000.0)
    assert ratio is None
    assert fields([five(7, 0, v=4000.0)], dailies(10))[1] == pytest.approx(4.0)


def test_zero_median_gives_none():
    pm, ratio, _ = fields([five(7, 0, v=4000.0)], dailies(20, dollars=0.0))
    assert pm == pytest.approx(4000.0)
    assert ratio is None


def test_no_pm_bars_with_a_median_gives_zero_ratio():
    assert fields([], dailies(20)) == (0.0, 0.0, None)


def test_range_over_vwap():
    bars = [five(7, 0, o=1.0, h=1.2, low=0.9, c=1.1, v=100.0, vw=1.0),
            five(7, 5, o=1.1, h=1.3, low=1.0, c=1.2, v=100.0, vw=1.2)]
    assert fields(bars, [])[2] == pytest.approx((1.3 - 0.9) / 1.1, abs=1e-9)


def test_range_guards_a_bad_high():
    bars = [five(7, 0, o=1.0, h=5.0, low=0.9, c=1.1, v=100.0, vw=1.0),
            five(7, 5, o=1.0, h=1.05, low=1.0, c=1.0, v=100.0, vw=1.0)]
    assert fields(bars, [])[2] == pytest.approx((1.1 - 0.9) / 1.0, abs=1e-9)


def test_range_needs_two_bars():
    pm, _, rng = fields([five(7, 0, h=1.5, low=0.5)], [])
    assert pm == pytest.approx(100.0)
    assert rng is None


def test_unknown_symbol_gives_zero_and_nones():
    out = volume.volume_fields(T, LIST_DAY, ["ZAAA", "ZBBB"], {}, {}, AT_815)
    assert out == {"ZAAA": (0.0, None, None), "ZBBB": (0.0, None, None)}


# --- the requests -------------------------------------------------------------------------------------------------

KEY_ID, SECRET = "ZKEYIDTEST", "ZSECRETTEST"


@pytest.fixture
def keys(monkeypatch):
    monkeypatch.setenv("ALPACA_API_KEY_ID", KEY_ID)
    monkeypatch.setenv("ALPACA_API_SECRET_KEY", SECRET)


def client_of(handler) -> httpx.Client:
    return httpx.Client(transport=httpx.MockTransport(handler))


def wire(start: datetime, v: float, vw: float = 1.0) -> dict:
    t = start.astimezone(UTC).isoformat().replace("+00:00", "Z")
    return {"t": t, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": v, "n": 1, "vw": vw}


def test_readings_without_keys(monkeypatch):
    monkeypatch.delenv("ALPACA_API_KEY_ID", raising=False)
    monkeypatch.setenv("ALPACA_API_SECRET_KEY", SECRET)

    def handler(request):
        raise AssertionError("no request without both keys")

    assert volume.readings(T, LIST_DAY, ["ZAAA"], AT_815, client_of(handler)) == ({}, "no Alpaca keys")


def test_readings_never_raises(keys):
    def handler(request):
        raise httpx.ConnectError("connection refused", request=request)

    out, reason = volume.readings(T, LIST_DAY, ["ZAAA"], AT_815, client_of(handler))
    assert out == {}
    assert reason and "ConnectError" in reason
    assert KEY_ID not in reason and SECRET not in reason


def test_readings_names_only_the_status_of_an_error_answer(keys):
    out, reason = volume.readings(
        T, LIST_DAY, ["ZAAA"], AT_815, client_of(lambda request: httpx.Response(403, json={"message": "no"})))
    assert (out, reason) == ({}, "HTTP 403")


def test_readings_asks_up_to_the_end_and_computes(keys):
    seen: list[httpx.Request] = []

    def handler(request):
        seen.append(request)
        if request.url.params["timeframe"] == "5Min":
            bars = [wire(datetime.combine(LIST_DAY, time(7, 0), tzinfo=ET), 4000.0)]
        else:
            bars = [wire(datetime.combine(T - timedelta(days=i), time(0, 0), tzinfo=ET), 1000.0) for i in range(20)]
        return httpx.Response(200, json={"bars": {"ZAAA": bars}, "next_page_token": None})

    out, error = volume.readings(T, LIST_DAY, {"ZAAA", "ZBBB"}, AT_815, client_of(handler))
    assert error is None
    pm, ratio, rng = out["ZAAA"]
    assert (pm, ratio, rng) == (pytest.approx(4000.0), pytest.approx(4.0), None)  # one bar: no range
    assert out["ZBBB"] == (0.0, None, None)
    first, second = seen
    assert first.url.params["timeframe"] == "5Min"
    assert first.url.params["start"] == "2026-12-18T09:00:00Z"  # 4:00 AM New York
    assert first.url.params["end"] == "2026-12-18T12:59:00Z"  # 8:15 - 16 min = 7:59 AM New York
    assert second.url.params["timeframe"] == "1Day"
    assert second.url.params["start"] == "2026-11-03T05:00:00Z"  # list day - 45 days, New York midnight
    assert second.url.params["end"] == "2026-12-18T04:59:00Z"  # T 11:59 PM New York
    for request in seen:
        assert request.url.params["symbols"] == "ZAAA,ZBBB"
        assert request.url.params["feed"] == "sip"
        assert request.url.params["adjustment"] == "raw"
        assert request.headers["APCA-API-KEY-ID"] == KEY_ID
        assert KEY_ID not in str(request.url) and SECRET not in str(request.url)


def test_readings_before_four_asks_only_daily_bars(keys):
    seen: list[str] = []

    def handler(request):
        seen.append(request.url.params["timeframe"])
        bars = [wire(datetime.combine(T - timedelta(days=i), time(0, 0), tzinfo=ET), 1000.0) for i in range(20)]
        return httpx.Response(200, json={"bars": {"ZAAA": bars}})

    early = datetime.combine(LIST_DAY, time(4, 10), tzinfo=ET)  # end 3:54 AM: not after 4:00
    out, error = volume.readings(T, LIST_DAY, ["ZAAA"], early, client_of(handler))
    assert seen == ["1Day"]
    assert (out, error) == ({"ZAAA": (0.0, 0.0, None)}, None)


def test_fetch_follows_pages_and_batches():
    symbols = [f"Z{i:03d}" for i in range(149)] + ["ZCL-B"]
    calls: list[dict] = []

    def handler(request):
        params = dict(request.url.params)
        calls.append(params)
        asked = params["symbols"].split(",")
        start = datetime(2026, 12, 18, 12, 0, tzinfo=UTC)
        if asked[0] == "Z000" and "page_token" not in params:
            return httpx.Response(200, json={"bars": {"Z000": [wire(start, 10.0)]}, "next_page_token": "p2"})
        if asked[0] == "Z000":
            return httpx.Response(200, json={"bars": {"Z000": [wire(start + timedelta(minutes=5), 20.0)],
                                                      "Z001": []}})
        return httpx.Response(200, json={"bars": {"ZCL.B": [wire(start, 30.0, vw=0.0)]}})

    start = datetime.combine(LIST_DAY, time(4, 0), tzinfo=ET)
    end = datetime.combine(LIST_DAY, time(7, 59), tzinfo=ET)
    out = volume.fetch_bars(client_of(handler), KEY_ID, SECRET, symbols, "5Min", start, end)
    assert len(calls) == 3
    assert [len(c["symbols"].split(",")) for c in calls] == [100, 100, 50]
    assert calls[1]["page_token"] == "p2"
    assert "ZCL.B" in calls[2]["symbols"]
    assert all(c["timeframe"] == "5Min" and c["limit"] == str(volume.PAGE_LIMIT) for c in calls)
    assert set(out) == {"Z000", "ZCL-B"}
    assert [b.volume for b in out["Z000"]] == [10.0, 20.0]
    [cl] = out["ZCL-B"]
    assert cl == Bar(datetime(2026, 12, 18, 12, 0, tzinfo=UTC), 1.0, 1.0, 1.0, 1.0, 30.0, 0.0)


def test_fetch_raises_on_too_many_pages(monkeypatch):
    monkeypatch.setattr(volume, "MAX_PAGES", 2)

    def handler(request):
        return httpx.Response(200, json={"bars": {}, "next_page_token": "again"})

    start = datetime.combine(LIST_DAY, time(4, 0), tzinfo=ET)
    with pytest.raises(RuntimeError):
        volume.fetch_bars(client_of(handler), KEY_ID, SECRET, ["ZAAA"], "5Min", start, start + timedelta(hours=1))
