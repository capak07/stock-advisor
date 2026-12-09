from datetime import date, timedelta
from decimal import Decimal

import pytest

from advisor.spikes import floats
from advisor.spikes.floats import (
    FLOAT_BUDGET,
    PARTIAL_BELOW,
    PROBE_CHARS,
    REFUSALS,
    SAVED_DAYS,
    FloatPass,
    FloatReading,
    YahooSummary,
    coverage,
    reading_of,
    resolve,
    yahoo_float_pass,
    yahoo_floats,
)

TODAY = date(2026, 12, 4)


def _today() -> date:
    return TODAY


def _no_sleep(_: float) -> None:
    return None


def test_constants():
    assert (SAVED_DAYS, REFUSALS, PARTIAL_BELOW, FLOAT_BUDGET) == (30, 10, 0.80, 120.0)


def test_yahoo_floats_keeps_answers_and_skips_refusals():
    def info(symbol: str):
        if symbol == "FNUC":
            return {"floatShares": 495741, "sharesOutstanding": 2408778}
        if symbol == "X":
            return {}
        raise RuntimeError("Invalid Crumb")

    lookup = yahoo_floats(info=info, today=_today, sleep=_no_sleep)
    got = lookup(["FNUC", "X", "Y"])

    assert list(got) == ["FNUC"]
    assert got["FNUC"] == FloatReading(
        float_shares=495741.0, shares_out=2408778.0, market_cap=None, short_pct=None, read_on=TODAY
    )
    assert got["FNUC"].read_on == _today()


def test_yahoo_floats_reads_market_cap_and_short_pct():
    def info(_: str):
        return {"floatShares": 1e6, "sharesOutstanding": 2e6, "marketCap": 5e6, "shortPercentOfFloat": 0.12}

    got = yahoo_floats(info=info, today=_today, sleep=_no_sleep)(["ABC"])

    assert got["ABC"] == FloatReading(1e6, 2e6, 5e6, 0.12, TODAY)


def test_yahoo_floats_keeps_shares_out_without_a_float():
    got = yahoo_floats(info=lambda _: {"sharesOutstanding": 2e6}, today=_today, sleep=_no_sleep)(["ABC"])

    assert got["ABC"].float_shares is None
    assert got["ABC"].shares_out == 2e6


def test_yahoo_floats_stops_after_ten_refusals_in_a_row(caplog):
    calls: list[str] = []

    def refuse(symbol: str):
        calls.append(symbol)
        return {}

    symbols = [f"S{i}" for i in range(12)]
    with caplog.at_level("WARNING"):
        got = yahoo_floats(info=refuse, today=_today, sleep=_no_sleep)(symbols)

    assert got == {}
    assert len(calls) == 10
    assert len([r for r in caplog.records if r.levelname == "WARNING"]) == 1

    calls.clear()

    def ninth_answers(symbol: str):
        calls.append(symbol)
        if len(calls) == 9:
            return {"floatShares": 1e6}
        raise RuntimeError("Invalid Crumb")

    symbols = [f"S{i}" for i in range(25)]
    got = yahoo_floats(info=ninth_answers, today=_today, sleep=_no_sleep)(symbols)

    assert list(got) == ["S8"]
    assert len(calls) == 19  # 8 refusals, the answer, then 10 refusals in a row


def _warnings(caplog) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.levelname == "WARNING"]


def test_the_stop_after_ten_refusals_says_why_the_first_and_last_were_refused(caplog):
    # 2026-12-07: the run's float pass stopped after 10 refusals and the log never said why
    def refuse(symbol: str):
        if symbol == "S9":
            return {"trailingPegRatio": None}  # a rate-limited Yahoo answers with a nearly empty dict
        raise RuntimeError("401 Client Error: Unauthorized: Invalid Crumb")

    with caplog.at_level("WARNING"):
        yahoo_floats(info=refuse, today=_today, sleep=_no_sleep)([f"S{i}" for i in range(12)])

    assert _warnings(caplog) == [
        "spike floats: Yahoo refused 10 stocks in a row; stopped after 10 of 12; "
        "first S0: RuntimeError: 401 Client Error: Unauthorized: Invalid Crumb; "
        "last S9: an answer with no usable floatShares or sharesOutstanding (1 key: trailingPegRatio)"]


def _refuse_all(symbol: str):
    return {"trailingPegRatio": None}


LAST_OF_TEN = (
    "spike floats: Yahoo refused 10 stocks in a row; stopped after 10 of 12; "
    "first S0: an answer with no usable floatShares or sharesOutstanding (1 key: trailingPegRatio); "
    "last S9: an answer with no usable floatShares or sharesOutstanding (1 key: trailingPegRatio)"
)


def test_a_stop_on_refusals_names_yahoos_own_answer_for_the_last_refused_stock(caplog):
    # 2026-12-09: the evening job was refused twice on GitHub, and yfinance hides Yahoo's HTTP error
    probed = []

    def probe(symbol: str) -> str:
        probed.append(symbol)
        return 'HTTP 401 {"finance":{"error":{"code":"Unauthorized","description":"Invalid Crumb"}}}'

    with caplog.at_level("WARNING"):
        got = yahoo_float_pass(info=_refuse_all, today=_today, sleep=_no_sleep, probe=probe)([f"S{i}" for i in range(12)])

    assert got.stopped == "refusals" and probed == ["S9"]
    assert _warnings(caplog) == [
        LAST_OF_TEN
        + '; Yahoo\'s answer for S9: HTTP 401 {"finance":{"error":{"code":"Unauthorized","description":"Invalid Crumb"}}}'
    ]


def test_a_probe_that_fails_is_named_and_the_pass_still_stops(caplog):
    def probe(symbol: str) -> str:
        raise RuntimeError("connection reset")

    with caplog.at_level("WARNING"):
        got = yahoo_float_pass(info=_refuse_all, today=_today, sleep=_no_sleep, probe=probe)([f"S{i}" for i in range(12)])

    assert got.stopped == "refusals" and got.asked == 10
    assert _warnings(caplog) == [LAST_OF_TEN + "; Yahoo's answer for S9 could not be read: RuntimeError: connection reset"]


def test_yahoos_answer_is_cut_to_three_hundred_characters(caplog):
    with caplog.at_level("WARNING"):
        yahoo_float_pass(info=_refuse_all, today=_today, sleep=_no_sleep, probe=lambda s: "x" * 1000)(
            [f"S{i}" for i in range(12)]
        )

    [message] = _warnings(caplog)
    assert PROBE_CHARS == 300
    assert message == LAST_OF_TEN + "; Yahoo's answer for S9: " + "x" * PROBE_CHARS


def test_no_probe_without_a_stop_on_refusals(caplog):
    probed = []
    answers = {"S1": {"trailingPegRatio": None}}

    def info(symbol: str):
        return answers.get(symbol, {"floatShares": 5e6})

    with caplog.at_level("WARNING"):
        yahoo_float_pass(info=info, today=_today, sleep=_no_sleep, probe=lambda s: probed.append(s) or "")(["S0", "S1", "S2"])
    assert probed == []


def test_the_real_pass_probes_yahoo_and_an_injected_reader_does_not(monkeypatch, caplog):
    probed = []
    monkeypatch.setattr(floats, "_yahoo_info", _refuse_all)
    monkeypatch.setattr(floats, "_yahoo_probe", lambda symbol: probed.append(symbol) or "HTTP 403")
    with caplog.at_level("WARNING"):
        yahoo_float_pass(today=_today, sleep=_no_sleep)([f"S{i}" for i in range(12)])
        yahoo_float_pass(info=_refuse_all, today=_today, sleep=_no_sleep)([f"S{i}" for i in range(12)])
    assert probed == ["S9"]
    assert _warnings(caplog) == [LAST_OF_TEN + "; Yahoo's answer for S9: HTTP 403", LAST_OF_TEN]


def test_the_yahoo_probe_reads_quote_summary_and_names_the_status_and_body():
    asked = []

    class Response:
        status_code = 401
        text = '{"finance":\n  {"error": "Invalid Crumb"}}'

    def get(url, params):
        asked.append((url, params))
        return Response()

    assert floats._yahoo_probe("BRK.B", get=get) == 'HTTP 401 {"finance": {"error": "Invalid Crumb"}}'
    [(url, params)] = asked
    assert url.endswith("/v10/finance/quoteSummary/BRK-B")
    assert params["modules"] == "defaultKeyStatistics" and params["symbol"] == "BRK-B"


def test_a_pass_with_scattered_refusals_logs_how_many_and_the_first_reason(caplog):
    def info(symbol: str):
        if symbol == "B":
            return {}
        if symbol == "C":
            raise ValueError("x" * 300)
        return {"floatShares": 1e6}

    with caplog.at_level("WARNING"):
        got = yahoo_floats(info=info, today=_today, sleep=_no_sleep)(["A", "B", "C", "D"])

    assert list(got) == ["A", "D"]
    assert _warnings(caplog) == [
        "spike floats: Yahoo refused 2 of 4 stocks; first B: an answer with no usable floatShares or sharesOutstanding "
        "(0 keys)"]


def test_a_refusal_reason_is_cut_to_two_hundred_characters(caplog):
    with caplog.at_level("WARNING"):
        yahoo_floats(info=lambda s: {"floatShares": 1e6} if s == "A" else {f"k{i:03d}": i for i in range(100)},
                     today=_today, sleep=_no_sleep)(["A", "LONG"])

    [message] = _warnings(caplog)
    note = message.split("; first ", 1)[1]
    assert note.startswith("LONG: an answer with no usable floatShares or sharesOutstanding (100 keys: k000, k001, k002")
    assert len(note) == 200


def test_a_pass_without_refusals_logs_nothing(caplog):
    with caplog.at_level("WARNING"):
        yahoo_floats(info=lambda _: {"sharesOutstanding": 2e6}, today=_today, sleep=_no_sleep)(["A", "B"])

    assert _warnings(caplog) == []


def test_yahoo_floats_stops_asking_once_its_time_budget_is_spent(caplog):
    now = [0.0]
    calls: list[str] = []

    def slow(symbol: str):  # each read takes 50 seconds on the fake clock
        calls.append(symbol)
        now[0] += 50.0
        return {"floatShares": 1e6}

    symbols = [f"S{i}" for i in range(6)]
    with caplog.at_level("WARNING"):
        got = yahoo_floats(info=slow, today=_today, sleep=_no_sleep, clock=lambda: now[0])(symbols)

    assert calls == ["S0", "S1", "S2"]  # 100 seconds after two reads is within the budget; 150 is not
    assert list(got) == ["S0", "S1", "S2"]  # the readings already fetched are kept
    warnings = [r.getMessage() for r in caplog.records if r.levelname == "WARNING"]
    assert warnings == ["spike floats: the 120 s time budget is spent; stopped after 3 of 6"]


def test_a_float_pass_that_runs_to_the_end_has_not_stopped():
    def info(symbol: str):
        return {} if symbol == "X" else {"floatShares": 1e6}

    got = yahoo_float_pass(info=info, today=_today, sleep=_no_sleep)(["A", "X", "B"])

    assert isinstance(got, FloatPass)
    assert (list(got.found), got.asked, got.stopped) == (["A", "B"], 3, None)


def test_a_float_pass_says_it_stopped_on_refusals():
    got = yahoo_float_pass(info=lambda _: {}, today=_today, sleep=_no_sleep)([f"S{i}" for i in range(12)])

    assert (got.found, got.asked, got.stopped) == ({}, REFUSALS, "refusals")


def test_a_float_pass_with_a_600_second_budget_says_it_stopped_on_it(caplog):
    now = [0.0]

    def slow(symbol: str):  # each read takes 50 seconds on the fake clock
        now[0] += 50.0
        return {"floatShares": 1e6}

    with caplog.at_level("WARNING"):
        got = yahoo_float_pass(info=slow, today=_today, sleep=_no_sleep, clock=lambda: now[0], budget=600.0)(
            [f"S{i}" for i in range(14)])

    assert (len(got.found), got.asked, got.stopped) == (13, 13, "budget")  # 600 s after 12 reads; 650 is over
    assert _warnings(caplog) == ["spike floats: the 600 s time budget is spent; stopped after 13 of 14"]


def test_yahoo_floats_counts_a_malformed_answer_as_a_refusal():
    def info(symbol: str):
        return ["not", "a", "dict"] if symbol == "BAD" else {"floatShares": 1e6}

    got = yahoo_floats(info=info, today=_today, sleep=_no_sleep)(["A", "BAD", "C"])

    assert list(got) == ["A", "C"]

    calls: list[str] = []

    def malformed(symbol: str):
        calls.append(symbol)
        return 42

    assert yahoo_floats(info=malformed, today=_today, sleep=_no_sleep)([f"S{i}" for i in range(12)]) == {}
    assert len(calls) == REFUSALS


def test_yahoo_floats_pauses_between_reads():
    pauses: list[float] = []
    yahoo_floats(info=lambda _: {"floatShares": 1.0}, today=_today, pause=0.5, sleep=pauses.append)(["A", "B", "C"])

    assert pauses == [0.5, 0.5]


def _reading(read_on: date, float_shares: float | None = 1e6) -> FloatReading:
    return FloatReading(float_shares=float_shares, shares_out=2e6, market_cap=None, short_pct=None, read_on=read_on)


def test_resolve_prefers_yahoo_then_a_saved_reading():
    fresh = _reading(TODAY)
    old30 = _reading(TODAY - timedelta(days=30))
    old31 = _reading(TODAY - timedelta(days=31))

    assert resolve("A", {"A": fresh}, {"A": old30}, None, TODAY) == (fresh, "yahoo")
    assert resolve("A", {}, {"A": old30}, None, TODAY) == (old30, "saved")
    assert resolve("A", {}, {"A": old31}, None, TODAY) == (None, "unknown")
    assert resolve("A", {}, {"A": old30}, old30.read_on, TODAY) == (None, "unknown")
    assert resolve("A", {}, {"A": old30}, old30.read_on + timedelta(days=5), TODAY) == (None, "unknown")
    assert resolve("A", {}, {}, None, TODAY) == (None, "unknown")

    no_float = _reading(TODAY, float_shares=None)
    assert resolve("A", {"A": no_float}, {"A": old30}, None, TODAY) == (no_float, "none")


def test_resolve_keeps_a_saved_reading_after_a_split_and_marks_one_without_a_float():
    saved = _reading(TODAY - timedelta(days=3))
    assert resolve("A", {}, {"A": saved}, saved.read_on - timedelta(days=1), TODAY) == (saved, "saved")

    saved_no_float = _reading(TODAY - timedelta(days=3), float_shares=None)
    assert resolve("A", {}, {"A": saved_no_float}, None, TODAY) == (saved_no_float, "none")


def test_coverage_counts_yahoo_and_saved():
    assert coverage(["yahoo", "saved", "none", "unknown"]) == 0.5
    assert coverage([]) == 1.0


def test_reading_of_converts_decimals_and_keeps_nulls():
    row = {
        "symbol": "FNUC",
        "float_shares": Decimal("495741"),
        "shares_out": Decimal("2408778"),
        "market_cap": None,
        "short_pct": Decimal("0.125"),
        "read_on": date(2026, 12, 1),
    }

    got = reading_of(row)

    assert got == FloatReading(495741.0, 2408778.0, None, 0.125, date(2026, 12, 1))
    assert isinstance(got.float_shares, float)


@pytest.mark.parametrize("value", ["Infinity", "n/a", float("nan")])
def test_yahoo_floats_ignores_values_that_are_not_numbers(value):
    got = yahoo_floats(
        info=lambda _: {"floatShares": 1e6, "sharesOutstanding": 2e6, "marketCap": value},
        today=_today,
        sleep=_no_sleep,
    )(["A"])

    assert got["A"].market_cap is None


@pytest.mark.parametrize("value", [0, -5.0])
def test_yahoo_floats_counts_a_float_that_is_not_positive_as_no_float(value):
    def info(symbol: str):
        return {"floatShares": value, "sharesOutstanding": 2e6} if symbol == "OUT" else {"floatShares": value}

    got = yahoo_floats(info=info, today=_today, sleep=_no_sleep)(["OUT", "BARE"])

    assert list(got) == ["OUT"]  # without shares out it is a refusal
    assert (got["OUT"].float_shares, got["OUT"].shares_out) == (None, 2e6)


def test_resolve_counts_a_float_that_is_not_positive_as_no_float():
    saved = _reading(TODAY - timedelta(days=3))
    zero = _reading(TODAY, float_shares=0.0)
    assert resolve("A", {"A": zero}, {"A": saved}, None, TODAY) == (_reading(TODAY, float_shares=None), "none")

    refused = FloatReading(float_shares=-1.0, shares_out=None, market_cap=None, short_pct=None, read_on=TODAY)
    assert resolve("A", {"A": refused}, {"A": saved}, None, TODAY) == (saved, "saved")
    assert resolve("A", {"A": refused}, {}, None, TODAY) == (None, "unknown")

    saved_zero = _reading(TODAY - timedelta(days=3), float_shares=0.0)
    assert resolve("A", {}, {"A": saved_zero}, None, TODAY) == (
        _reading(TODAY - timedelta(days=3), float_shares=None), "none")


def test_reading_of_counts_a_zero_float_as_none():
    row = {"float_shares": Decimal("0"), "shares_out": Decimal("2"), "read_on": date(2026, 12, 1)}
    assert reading_of(row).float_shares is None


class _Answer:
    def __init__(self, status_code: int, text: str) -> None:
        self.status_code, self.text = status_code, text


SUMMARY = (
    '{"quoteSummary": {"result": [{"defaultKeyStatistics": {"floatShares": 1500000, "sharesOutstanding": 2000000,'
    ' "shortPercentOfFloat": 0.12, "impliedSharesOutstanding": {}},'
    ' "summaryDetail": {"marketCap": {"raw": 30000000, "fmt": "30M"}}}], "error": null}}'
)


def _own_yahoo(summary: _Answer, crumb: _Answer | None = None, asked: list | None = None):
    """A `get` for YahooSummary: the cookie page (a 404, as fc.yahoo.com answers), the crumb, then `summary`."""
    answers = {
        floats.COOKIE_URL: _Answer(404, "no page"),
        floats.CRUMB_URL: crumb or _Answer(200, "c.egF7qV8fo"),
        floats.QUOTE_SUMMARY_URL: summary,
    }

    def get(url, params):
        if asked is not None:
            asked.append((url, dict(params)))
        return next(answer for prefix, answer in answers.items() if url.startswith(prefix))

    return get


def test_an_own_session_fetches_a_cookie_then_a_crumb_and_reads_quote_summary_with_it():
    asked = []
    reader = YahooSummary.open(get=_own_yahoo(_Answer(200, SUMMARY), asked=asked))
    assert reader.info("BRK.B") == {"floatShares": 1500000, "sharesOutstanding": 2000000, "shortPercentOfFloat": 0.12,
                                    "impliedSharesOutstanding": None, "marketCap": 30000000}
    assert [url for url, _ in asked] == [floats.COOKIE_URL, floats.CRUMB_URL, f"{floats.QUOTE_SUMMARY_URL}/BRK-B"]
    assert asked[2][1] == {"modules": "defaultKeyStatistics,summaryDetail", "formatted": "false", "symbol": "BRK-B",
                           "crumb": "c.egF7qV8fo"}


def test_a_pass_through_an_own_session_reads_the_float_its_shares_its_cap_and_its_short_share():
    reader = YahooSummary.open(get=_own_yahoo(_Answer(200, SUMMARY)))
    found = yahoo_float_pass(info=reader.info, today=_today, sleep=_no_sleep)(["AAA"]).found
    assert found == {"AAA": FloatReading(1500000.0, 2000000.0, 30000000.0, 0.12, TODAY)}


@pytest.mark.parametrize(("status", "body", "said"), [
    (429, "Too Many Requests\r\n", "HTTP 429 Too Many Requests"),
    (200, "", "HTTP 200"),
    (200, "<html><body>consent</body></html>", "HTTP 200 <html><body>consent</body></html>"),
])
def test_no_crumb_fails_the_open_and_names_yahoos_answer(status, body, said):
    with pytest.raises(RuntimeError) as refused:
        YahooSummary.open(get=_own_yahoo(_Answer(200, SUMMARY), crumb=_Answer(status, body)))
    assert str(refused.value) == f"no crumb: {said}"


def test_a_read_yahoo_refuses_raises_with_its_answer_and_the_probe_names_it():
    body = '{"finance":\n {"error": "Invalid Crumb"}}' + " more" * 100
    reader = YahooSummary.open(get=_own_yahoo(_Answer(401, body)))
    with pytest.raises(RuntimeError) as refused:
        reader.info("AAA")
    assert str(refused.value).startswith('HTTP 401 {"finance": {"error": "Invalid Crumb"}} more')
    assert len(str(refused.value)) == PROBE_CHARS
    assert reader.probe("AAA").startswith('HTTP 401 {"finance": {"error": "Invalid Crumb"}} more')


def test_a_summary_with_no_result_is_an_empty_answer():
    reader = YahooSummary.open(get=_own_yahoo(_Answer(200, '{"quoteSummary": {"result": null, "error": null}}')))
    assert reader.info("AAA") == {}
