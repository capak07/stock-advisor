import gzip
import json
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path

from advisor.daytrade.bars import Bar, SparkSeries, YahooClient, YahooError, _parse_chart
from advisor.daytrade.scan import Listing, scan
from advisor.models import ET, Market

FIX = Path(__file__).parent.parent / "fixtures" / "daytrade"
NOW = datetime(2026, 10, 19, 10, 15, tzinfo=ET)


class FakeClient(YahooClient):
    """Answers from parsed charts, keyed by Yahoo symbol; spark gives closes and day volume."""

    def __init__(self, charts: dict[str, list[Bar]], spark: dict | None = None) -> None:
        self.charts = charts
        self.spark = spark
        self.asked: list[str] = []
        self.chart_calls: list[str] = []
        self.events: list[str] = []

    def wait(self) -> None:
        self.events.append("wait")

    def spark_series(self, symbols, rng, interval):
        self.asked += list(symbols)
        self.events.append("spark")
        if self.spark is not None:
            return {s: self.spark[s] for s in symbols if s in self.spark}
        return {
            s: SparkSeries([(b.start, b.close) for b in self.charts[s]], sum(b.volume for b in self.charts[s]))
            for s in symbols
            if s in self.charts
        }

    def chart(self, symbol, rng, interval):
        self.chart_calls.append(symbol)
        self.events.append("chart")
        if symbol not in self.charts:
            raise YahooError("no data")
        return self.charts[symbol]


def _shift(bars, day):
    return [replace(b, start=b.start.replace(year=day.year, month=day.month, day=day.day)) for b in bars]


def _wall():
    doc = json.loads(gzip.open(FIX / "wall5m-2026-10-19.json.gz", "rt", encoding="utf-8").read())
    charts = {}
    for sym, d in doc.items():
        try:
            charts[sym] = _parse_chart(json.dumps(d), sym)
        except YahooError:
            pass
    listings = [Listing(s, Market.US, None) for s in doc]
    return FakeClient(charts), listings


def test_skill_result_on_the_wall():
    client, listings = _wall()
    r = scan(client, listings, NOW, min_price=0, min_volume_x=0, cheap_min_shares=0)
    # 231 usable and 95 candidates under the old every-slot rule; PARA (4 post-range bars missing)
    # now counts, as in the skill since 2026-11-23, and is a candidate but no signal.
    assert (r.scanned, r.usable) == (233, 232)
    assert len(r.found) == 42
    assert len(r.candidates) == 96
    assert r.errors == 1  # SQ has no data
    tsla = next(f for f in r.found if f.listing.symbol == "TSLA")
    assert tsla.trigger.at == datetime(2026, 10, 19, 10, 15, tzinfo=ET)
    assert tsla.trigger.entry == 364.18
    assert round(tsla.rng.high, 2) == 362.18


def test_default_floors_give_42():
    # US$1, plus 500K shares under US$5 (owner 2026-11-25). The old US$5 floor gave 41: AMC
    # (US$2.97, millions of shares) now counts, and PARA (US$0.56, 14K shares) is still out.
    client, listings = _wall()
    r = scan(client, listings, NOW, min_volume_x=0)
    assert len(r.found) == 42
    assert "AMC" in {f.listing.symbol for f in r.found}
    assert "PARA" not in {c.symbol for c in r.candidates}


def test_default_volume_filter():
    client, listings = _wall()
    r = scan(client, listings, NOW, min_price=0)
    assert 0 < len(r.found) < 42
    assert all(f.trigger.volume_x >= 1.5 for f in r.found)


def test_yahoo_symbol_round_trip():
    client, _ = _wall()
    charts = {"BRK-B": client.charts["TSLA"]}
    fake = FakeClient(charts)
    r = scan(fake, [Listing("BRK.B", Market.US, "Berkshire")], NOW, min_price=0, min_volume_x=0)
    assert fake.asked == ["BRK-B"]
    assert [f.listing.symbol for f in r.found] == ["BRK.B"]
    assert r.candidates[0].name == "Berkshire"


def _flat(day, closes, vols, top=None):
    """9:30 to 10:10 bars (9 bars) with the given closes/volume; range closes at 10.0, later at `closes`."""
    out = []
    for k, c in enumerate(closes):
        t0 = datetime(day.year, day.month, day.day, 9, 30, tzinfo=ET) + timedelta(minutes=5 * k)
        out.append(Bar(t0, c, c + 0.01, c - 0.01, c, vols))
    return out


def test_max_confirm_picks_the_most_traded():
    day = NOW.date()
    base = [10.0] * 3 + [10.5] * 6
    mk = lambda px, v: _flat(day, [c * px / 10 for c in base], v)  # noqa: E731
    charts = {"THIN": mk(400, 1000), "BUSY": mk(30, 900_000), "MID": mk(50, 50_000), "TIE": mk(50, 50_000)}
    fake = FakeClient(charts)
    ls = [Listing(s, Market.US) for s in charts]
    r = scan(fake, ls, NOW, min_volume_x=0, max_confirm=2)
    assert [c.symbol for c in r.candidates] == ["BUSY", "MID", "TIE", "THIN"]
    assert fake.chart_calls == ["BUSY", "MID"]
    assert sorted(f.listing.symbol for f in r.found) == ["BUSY", "MID"]


def test_pauses_between_requests():
    client, _ = _wall()
    day = NOW.date()
    base = [10.0] * 3 + [10.5] * 6
    charts = {f"S{i}": _flat(day, base, 1000) for i in range(25)}
    fake = FakeClient(charts)
    scan(fake, [Listing(s, Market.US) for s in charts], NOW, min_volume_x=0, max_confirm=3)
    assert fake.events == ["spark", "wait", "spark", "chart", "wait", "chart", "wait", "chart"]


def test_tsx_holiday_while_nyse_open_and_the_reverse():
    client, _ = _wall()
    for day, only in ((datetime(2026, 10, 12).date(), "AAPL"), (datetime(2026, 11, 26).date(), "SHOP.TO")):
        bars = _shift(client.charts["TSLA"], day)
        fake = FakeClient({"AAPL": bars, "SHOP.TO": bars})
        now = datetime(day.year, day.month, day.day, 10, 15, tzinfo=ET)
        ls = [Listing("AAPL", Market.US), Listing("SHOP.TO", Market.TSX)]
        r = scan(fake, ls, now, min_price=0, min_volume_x=0)
        assert fake.asked == [only], day
        assert [f.listing.symbol for f in r.found] == [only]
        assert r.scanned == 1


def test_a_range_missing_a_bar_is_usable_and_built_from_the_bars_that_traded():
    # BNAI (halted 9:40-9:50) and FCUV (no trade at 9:40) on 2026-11-25: no bar is no trades.
    client, _ = _wall()
    bars = [b for b in client.charts["TSLA"] if b.start.minute != 35 or b.start.hour != 9]
    r = scan(FakeClient({"TSLA": bars}), [Listing("TSLA", Market.US)], NOW, min_price=0, min_volume_x=0)
    assert (r.scanned, r.usable, r.errors, r.unusable) == (1, 1, 0, 0)
    traded = [b for b in bars if b.start.hour == 9 and b.start.minute in (30, 40)]
    assert [f.rng.high for f in r.found] == [max(b.high for b in traded)]


def test_a_chart_with_no_range_bar_is_unusable():
    client, _ = _wall()
    bars = [b for b in client.charts["TSLA"] if b.start.astimezone(ET) >= NOW.replace(hour=9, minute=45)]
    r = scan(FakeClient({"TSLA": bars}), [Listing("TSLA", Market.US)], NOW, min_price=0, min_volume_x=0)
    assert (r.scanned, r.usable, r.found, r.candidates) == (1, 0, [], [])


def _cheap_day(price: float, volume: float) -> list[Bar]:
    """9:30 to 10:10 at `price`: the range closes at it, later bars 5% above, `volume` shares each."""
    return _flat(NOW.date(), [price] * 3 + [price * 1.05] * 6, volume)


def test_the_price_floor_is_1():
    charts = {"PENNY": _cheap_day(0.95, 1_000_000), "DOLLAR": _cheap_day(1.0, 1_000_000)}
    r = scan(FakeClient(charts), [Listing(s, Market.US) for s in charts], NOW, min_volume_x=0)
    assert [f.listing.symbol for f in r.found] == ["DOLLAR"]


def test_a_stock_under_5_needs_500k_shares_traded_unless_it_closed_at_5_or_more():
    # 9 bars: 50K shares each is 450K for the day, 60K each is 540K.
    charts = {
        "THIN": _cheap_day(3.0, 50_000),
        "BUSY": _cheap_day(3.0, 60_000),
        "FIVE": _cheap_day(5.0, 50_000),  # every bar at 5 or more: no share floor
    }
    r = scan(FakeClient(charts), [Listing(s, Market.US) for s in charts], NOW, min_volume_x=0)
    assert sorted(c.symbol for c in r.candidates) == ["BUSY", "FIVE"]
    found = {f.listing.symbol: f.trigger.bar.start.astimezone(ET).strftime("%H:%M") for f in r.found}
    # BUSY passes 500K shares on its 9th bar (10:10), so that is its first bar to count
    assert found == {"BUSY": "10:10", "FIVE": "09:45"}


def test_spark_live_tick_and_in_progress_bar_are_ignored():
    client, _ = _wall()
    bars = [b for b in client.charts["TSLA"] if b.start < NOW]
    pts = [(b.start, b.close) for b in bars]
    pts.append((NOW.replace(minute=10, second=7), 999.0))  # live tick off the grid
    pts.append((NOW, 999.0))  # the 10:15 bar is still in progress at the cutoff
    fake = FakeClient({"TSLA": client.charts["TSLA"]}, spark={"TSLA": SparkSeries(pts, 1.0)})
    r = scan(fake, [Listing("TSLA", Market.US)], NOW, min_price=0, min_volume_x=0)
    assert r.usable == 1
    assert r.found[0].trigger.entry == 364.18  # chart, not the 999 points


def test_empty_spark_answer_counts_errors():
    client, listings = _wall()
    r = scan(FakeClient(client.charts, spark={}), listings[:4], NOW)
    assert (r.scanned, r.usable, r.errors, r.found) == (0, 0, 4, [])


def test_a_halt_after_the_range_keeps_the_chart_and_finds_the_signal():
    # OTLY and CUE on 2026-11-23: Yahoo had no bar during a volatility halt (OTLY 9:55, CUE 10:55),
    # and the old every-bar rule dropped the whole chart. A gap after the range is no trades, not bad data.
    client, _ = _wall()
    holey = [b for b in client.charts["TSLA"] if not (b.start.hour == 9 and b.start.minute == 55)]
    r = scan(FakeClient({"TSLA": holey}), [Listing("TSLA", Market.US)], NOW, min_price=0, min_volume_x=0)
    assert (r.usable, r.unusable) == (1, 0)
    assert [(f.trigger.entry, f.trigger.at.astimezone(ET).strftime("%H:%M")) for f in r.found] == [(364.18, "10:15")]


def test_a_range_with_no_bar_after_it_is_unusable():
    client, _ = _wall()
    rng = [b for b in client.charts["TSLA"] if b.start.astimezone(ET) < NOW.replace(hour=9, minute=45)]
    r = scan(FakeClient({"TSLA": rng}), [Listing("TSLA", Market.US)], NOW, min_price=0, min_volume_x=0)
    assert (r.scanned, r.usable, r.found) == (1, 0, [])


def test_unusable_stage2_chart_is_not_an_error():
    client, _ = _wall()
    full = client.charts["TSLA"]
    holey = [b for b in full if b.start.astimezone(ET) >= NOW.replace(hour=9, minute=45)]  # no range bar
    fake = FakeClient({"TSLA": holey}, spark={"TSLA": SparkSeries([(b.start, b.close) for b in full], 5.0)})
    r = scan(fake, [Listing("TSLA", Market.US)], NOW, min_price=0, min_volume_x=0)
    assert (r.errors, r.unusable, r.found) == (0, 1, [])
    assert len(r.candidates) == 1


def test_failed_spark_batch_counts_errors():
    class Broken(FakeClient):
        def spark_series(self, symbols, rng, interval):
            raise YahooError("down")

    client, listings = _wall()
    r = scan(Broken(client.charts), listings[:3], NOW)
    assert (r.errors, r.scanned, r.found) == (3, 0, [])


def test_gives_up_after_five_failed_batches_in_a_row():
    class Broken(FakeClient):
        def spark_series(self, symbols, rng, interval):
            self.asked.append("batch")
            raise YahooError("down")

    client, _ = _wall()
    fake = Broken(client.charts)
    ls = [Listing(f"S{i}", Market.US) for i in range(200)]
    r = scan(fake, ls, NOW)
    assert fake.asked == ["batch"] * 5
    assert (r.errors, r.scanned, r.found) == (200, 0, [])


def test_candidates_past_the_cap_are_charted_in_later_cycles_and_never_twice_without_a_breakout():
    # Five candidates that close at the range's top close (10.00) but never above its high (10.01).
    day = NOW.date()
    closes = [10.0] * 14  # 9:30 to 10:35
    charts = {f"S{i}": _flat(day, closes, 1000 + i) for i in range(5)}
    fake = FakeClient(charts)
    ls = [Listing(s, Market.US) for s in charts]
    memory = None
    calls = []
    for k in range(4):
        fake.chart_calls = []
        r = scan(fake, ls, NOW + timedelta(minutes=5 * k), min_volume_x=0, max_confirm=2, charted=memory)
        assert len(r.candidates) == 5
        calls.append(fake.chart_calls)
        memory = r.charted
    # Most traded first, at most 2 a cycle; each charted once, then left until a bar closes above its high.
    assert calls == [["S4", "S3"], ["S2", "S1"], ["S0"], []]
    assert memory["S0"] == (10.01, datetime(2026, 10, 19, 10, 25, tzinfo=ET))


def test_a_charted_candidate_is_charted_again_only_when_a_new_bar_closes_above_its_range_high():
    day = NOW.date()
    flat = [10.0] * 3 + [10.0] * 6  # 9:30 to 10:10, never above the range high 10.01
    charts = {
        "UP": _flat(day, flat + [10.5, 10.5], 1000),  # the 10:15 bar closes above the range high
        "FLAT": _flat(day, flat + [10.0, 10.0], 1000),  # new bars, all under it
        # Closed above the high at 9:45 on thin volume (no trigger); its new bars are under it.
        "OLD": _flat(day, [10.0] * 3 + [10.5] + [10.0] * 7, 1000),
    }
    fake = FakeClient(charts)
    ls = [Listing(s, Market.US) for s in charts]
    r1 = scan(fake, ls, NOW, min_volume_x=1.5)
    assert sorted(fake.chart_calls) == ["FLAT", "OLD", "UP"]
    assert r1.found == []
    assert r1.charted["UP"] == (10.01, datetime(2026, 10, 19, 10, 10, tzinfo=ET))

    fake.chart_calls = []
    r2 = scan(fake, ls, NOW + timedelta(minutes=5), min_volume_x=0, charted=r1.charted)
    assert fake.chart_calls == ["UP"]
    assert [f.listing.symbol for f in r2.found] == ["UP"]
    assert r2.charted["FLAT"] == (10.01, datetime(2026, 10, 19, 10, 15, tzinfo=ET))


class ChartsDown(FakeClient):
    def chart(self, symbol, rng, interval):
        self.chart_calls.append(symbol)
        raise YahooError("Yahoo answered HTTP 429 for /v8/finance/chart")


def test_stage_two_gives_up_after_five_failed_charts_in_a_row():
    day = NOW.date()
    base = [10.0] * 3 + [10.5] * 6
    charts = {f"S{i}": _flat(day, base, 1000 + i) for i in range(8)}
    fake = ChartsDown(charts)
    r = scan(fake, [Listing(s, Market.US) for s in charts], NOW, min_volume_x=0)
    assert fake.chart_calls == ["S7", "S6", "S5", "S4", "S3"]
    assert (r.errors, r.confirm, r.confirm_failed, r.found) == (8, 8, 8, [])
    assert r.charted == {}  # nothing charted: all are tried again next cycle


def test_a_chart_that_works_restarts_the_failure_count():
    day = NOW.date()
    base = [10.0] * 3 + [10.5] * 6

    class Flaky(FakeClient):
        def chart(self, symbol, rng, interval):
            self.chart_calls.append(symbol)
            if symbol in ("S9", "S7", "S6", "S5", "S4"):
                raise YahooError("down")
            return self.charts[symbol]

    charts = {f"S{i}": _flat(day, base, 1000 + i) for i in range(10)}
    fake = Flaky(charts)
    r = scan(fake, [Listing(s, Market.US) for s in charts], NOW, min_volume_x=0)
    # S9 fails, S8 works (the streak restarts), then S7..S4 fail: four in a row, so S3..S0 are charted.
    assert fake.chart_calls == [f"S{i}" for i in range(9, -1, -1)]
    assert (r.errors, r.confirm, r.confirm_failed) == (5, 10, 5)
    assert len(r.found) == 5


def test_a_spark_column_longer_than_its_timestamps_is_counted_not_raised():
    def item(sym, n_close):
        quote = {"close": [10.0] * n_close, "volume": [5, 5]}
        return {"symbol": sym, "response": [{"timestamp": [1792416600, 1792416900], "indicators": {"quote": [quote]}}]}

    doc = {"spark": {"result": [item("OK", 2), item("BAD", 3)], "error": None}}
    client = YahooClient(get=lambda url: json.dumps(doc), sleep=lambda s: None)
    r = scan(client, [Listing("OK", Market.US), Listing("BAD", Market.US)], NOW)
    assert (r.scanned, r.errors) == (1, 1)


def test_when_re_charts_exceed_the_cap_the_oldest_checked_go_first_and_new_ones_still_get_charted():
    # R0-R2 keep closing above their range high (10.01) on thin volume: never a trigger, so each is
    # a re-chart every cycle. N is never charted and the least traded. The cap is 2.
    day = NOW.date()
    up = [10.0] * 3 + [10.5] * 11  # 9:30 to 10:35
    charts = {f"R{i}": _flat(day, up, 1000 + i) for i in range(3)}
    fake = FakeClient(charts)
    r = scan(fake, [Listing(s, Market.US) for s in charts], NOW, min_volume_x=100)
    assert sorted(fake.chart_calls) == ["R0", "R1", "R2"]
    memory = r.charted

    fake.charts["N"] = _flat(day, up, 500)
    ls = [Listing(s, Market.US) for s in fake.charts]
    calls = []
    for k in range(1, 4):
        fake.chart_calls = []
        r = scan(fake, ls, NOW + timedelta(minutes=5 * k), min_volume_x=100, max_confirm=2, charted=memory)
        calls.append(fake.chart_calls)
        memory = r.charted
    # Re-checks and the never-charted each get half the cap; re-checks go oldest checked first, then
    # most traded: everyone takes a turn.
    assert calls == [["R2", "N"], ["R1", "R0"], ["R2", "N"]]


def test_a_charted_stock_that_breaks_out_is_re_checked_at_once_even_with_many_never_charted_waiting():
    # R was charted with no breakout; then its new bar closes above its range high while five
    # never-charted, more traded stocks wait. With a cap of 2, R must still be charted this cycle.
    day = NOW.date()
    quiet = [10.0] * 14
    fake = FakeClient({"R": _flat(day, quiet, 100)})
    r = scan(fake, [Listing("R", Market.US)], NOW, min_volume_x=100)
    memory = r.charted
    up = [10.0] * 3 + [10.5] * 12
    fake.charts = {"R": _flat(day, up, 100), **{f"N{i}": _flat(day, up, 5000 + i) for i in range(5)}}
    fake.chart_calls = []
    scan(fake, [Listing(s, Market.US) for s in fake.charts], NOW + timedelta(minutes=5), min_volume_x=100,
         max_confirm=2, charted=memory)
    assert fake.chart_calls == ["R", "N4"]


def _day_bars(closes, volumes) -> list[Bar]:
    """Bars from 9:30 on NOW's day with the given closes and shares, highs and lows a cent around the close."""
    day = NOW.date()
    out = []
    for k, (c, v) in enumerate(zip(closes, volumes, strict=True)):
        t0 = datetime(day.year, day.month, day.day, 9, 30, tzinfo=ET) + timedelta(minutes=5 * k)
        out.append(Bar(t0, c, c + 0.01, c - 0.01, c, v))
    return out


def test_a_cheap_stock_above_its_range_but_short_of_shares_is_watched_not_charted():
    # BDAI 2026-12-28: above its range at the 9:50 full scan on 45K shares, then 1.2M shares in one bar. It was not a
    # candidate at 9:50, so the two cycles after it never read it: stored 10:08, emailed 10:09 for a 9:55 breakout.
    charts = {
        "THIN": _cheap_day(3.0, 50_000),  # 5% above its range, 450K shares: under the 500K floor
        "BELOW": _day_bars([3.0] * 3 + [3.2] + [2.9] * 5, [50_000] * 9),  # was above; its last close is under it
        "PENNY": _cheap_day(0.9, 50_000),  # under the US$1 price floor
        "BUSY": _cheap_day(3.0, 60_000),  # 540K shares: a candidate, charted
    }
    fake = FakeClient(charts)
    r = scan(fake, [Listing(s, Market.US) for s in charts], NOW, min_volume_x=0)
    assert [c.symbol for c in r.candidates] == ["BUSY"]
    assert [w.symbol for w in r.watch] == ["THIN"]
    assert fake.chart_calls == ["BUSY"]


def test_the_watch_keeps_the_stocks_furthest_above_their_range_under_its_cap():
    def thin(up: float) -> list[Bar]:
        return _day_bars([2.0] * 3 + [2.0 * (1 + up)] * 6, [1000] * 9)

    charts = {"A": thin(0.05), "B": thin(0.30), "C": thin(0.10), "D": thin(0.10)}
    r = scan(FakeClient(charts), [Listing(s, Market.US) for s in charts], NOW, watch_max=3)
    assert [w.symbol for w in r.watch] == ["B", "C", "D"]  # a tie goes by symbol
    assert r.candidates == []


def test_a_candidate_whose_target_would_be_emailed_is_charted_before_busier_ones():
    # The email goes to a target more than 50% above the entry: twice the entry's distance from the range's middle.
    # WIDE's range closes run 1.34 to 1.68 (middle 1.51) and it is at 2.54: a target near +81%. Under a cap it is
    # charted first, though the others have traded more dollars.
    charts = {
        "BUSY1": _day_bars([30.0] * 3 + [30.5] * 6, [900_000] * 9),
        "BUSY2": _day_bars([50.0] * 3 + [50.5] * 6, [800_000] * 9),
        "WIDE": _day_bars([1.34, 1.37, 1.68, 1.98, 2.54, 2.54, 2.54, 2.54, 2.54], [500, 100, 10_000, 33_000, 1_200_000] + [1000] * 4),
    }
    fake = FakeClient(charts)
    r = scan(fake, [Listing(s, Market.US) for s in charts], NOW, max_confirm=2)
    assert fake.chart_calls == ["WIDE", "BUSY2"]
    # the order of the candidates themselves does not change: most traded first
    assert [c.symbol for c in r.candidates] == ["BUSY2", "BUSY1", "WIDE"]
    assert [f.listing.symbol for f in r.found] == ["WIDE"]
    assert r.found[0].trigger.at == datetime(2026, 10, 19, 9, 55, tzinfo=ET)
