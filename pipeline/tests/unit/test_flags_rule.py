"""After-hours flags: the rule (2 of the last 3 traded bars +10% over T's close, from the 5th bar on), on made-up
Yahoo answers and on the stored real answer of 2026-12-07 after hours."""

import json
from datetime import date, time

import pytest

from advisor.extended.rule import CONFIRM, CONFIRM_OF, MOVE_MIN
from advisor.flags import rule
from advisor.flags.rule import Flag, Night, Seen, flag, in_band, met_index, seen
from advisor.spikes.rule import PRICE_MAX, PRICE_MIN
from flags_data import NIGHT, D, T, answer, et, every5


def test_the_rules_numbers():
    assert (rule.BARS_MIN, rule.LAST_BAR, rule.PRE_END) == (5, time(6, 55), time(7, 0))
    assert (MOVE_MIN, CONFIRM, CONFIRM_OF, PRICE_MIN, PRICE_MAX) == (0.10, 2, 3, 0.20, 20.0)


@pytest.mark.parametrize(("closes", "k"), [
    ([1.2, 1.2, 1.2, 1.2], None),               # four traded bars: not yet
    ([1.2, 1.2, 1.2, 1.2, 1.2], 4),             # the 5th traded bar is the first that can meet it
    ([1.0, 1.0, 1.0, 1.0, 1.1], None),          # one bar up: 1 of the last 3
    ([1.0, 1.0, 1.0, 1.1, 1.1], 4),             # exactly +10%, 2 of the last 3
    ([1.0, 1.0, 1.2, 1.2, 1.0], None),          # 2 of the last 3 up, but the bar itself is not
    ([1.0, 1.0, 1.0, 1.0, 1.2, 1.0, 1.2], 6),   # up, down, up
    ([1.2] * 6 + [1.0] * 3, 4),                 # the first bar that meets it, whatever comes after
])
def test_the_first_bar_that_meets_the_rule(closes, k):
    assert met_index(1.0, closes) == k


def test_an_exact_ten_percent_counts_despite_floating_point():
    assert 1.21 / 1.1 - 1 < 0.10 and met_index(1.1, [1.21] * 5) == 4


def test_window_bars_run_from_the_close_to_8_pm_then_from_4_am_to_the_6_55_bar():
    resp = answer(2.0, [(T, 15, 55, 2.5), (T, 16, 0, 2.1), (T, 19, 55, 2.2), (T, 20, 0, 2.6),
                        (D, 3, 55, 2.7), (D, 4, 0, 2.3), (D, 6, 55, 2.4), (D, 7, 0, 2.8)])
    assert seen(resp, NIGHT, et(D, 7, 1)) == Seen(2.0, "Synthetic", (
        (et(T, 16, 0), 2.1), (et(T, 19, 55), 2.2), (et(D, 4, 0), 2.3), (et(D, 6, 55), 2.4)))


def test_a_bar_still_forming_at_the_cutoff_is_not_read():
    resp = answer(2.0, every5(T, (16, 0), (16, 20), 2.5))
    assert len(seen(resp, NIGHT, et(T, 16, 24, 59)).bars) == 4 and len(seen(resp, NIGHT, et(T, 16, 25)).bars) == 5


def test_no_base_unless_yahoos_close_is_dated_the_night():
    assert seen(answer(2.0, every5(T, (16, 0), (16, 20), 2.5), base_day=date(2026, 12, 4)), NIGHT, et(T, 17, 0)) is None


def test_on_an_early_close_the_window_opens_at_1_pm():
    early = Night(date(2026, 11, 27), date(2026, 11, 30), time(13, 0))
    resp = answer(2.0, [(early.night, 12, 55, 2.5), (early.night, 13, 30, 2.6)], base_day=early.night)
    assert seen(resp, early, et(early.night, 16, 6)).bars == ((et(early.night, 13, 30), 2.6),)


def test_a_flag_keeps_its_met_bar_and_takes_its_price_from_the_last_trade_at_the_cutoff():
    bars = [*every5(T, (16, 0), (16, 15), 2.0), (T, 16, 20, 2.3), (T, 16, 25, 2.4), (T, 16, 30, 2.1)]
    on_time = flag(seen(answer(2.0, bars), NIGHT, et(T, 16, 31)))  # the 4:25 bar is the last complete one
    assert on_time == Flag(2.0, "Synthetic", et(T, 16, 30), 2.4, 6, 2.4, pytest.approx(0.2))
    late = flag(seen(answer(2.0, bars), NIGHT, et(T, 16, 36)))     # a missed build: listed a bar later
    assert (late.met_at, late.met_price, late.met_bars) == (et(T, 16, 30), 2.4, 6)
    assert (late.listed_price, late.listed_move) == (2.1, pytest.approx(0.05))


@pytest.mark.parametrize(("base", "listed"), [(0.19, False), (0.20, True), (20.0, True), (20.01, False)])
def test_only_a_close_from_20_cents_to_20_dollars_is_in_the_band(base, listed):
    s = seen(answer(base, every5(T, (16, 0), (16, 20), base * 1.5)), NIGHT, et(T, 16, 26))
    assert in_band(s) is listed and (flag(s) is not None) is listed


def test_the_stored_night_of_dec_7_replays_to_the_flags_the_rule_says(fixtures_dir):
    raw = json.loads((fixtures_dir / "extended" / "spark-1d-post-2026-12-07.json").read_text(encoding="utf-8"))
    answers = {item["symbol"]: item["response"][0] for item in raw["spark"]["result"]}

    def at(hh, mm):
        found = {s: flag(seen(resp, NIGHT, et(T, hh, mm))) for s, resp in answers.items()}
        return {s: (f.met_at, f.met_price, f.met_bars, f.listed_price) for s, f in found.items() if f}

    assert at(16, 34) == {}
    assert at(16, 36) == {"FGL": (et(T, 16, 35), 1.2901, 7, 1.2901)}
    assert at(17, 1) == {"FGL": (et(T, 16, 35), 1.2901, 7, 1.2297), "TWG": (et(T, 16, 40), 2.4802, 8, 2.4806)}
    assert at(20, 1) == {"FGL": (et(T, 16, 35), 1.2901, 7, 1.12), "TWG": (et(T, 16, 40), 2.4802, 8, 2.91),
                         "LICN": (et(T, 18, 10), 1.95, 20, 1.85)}
