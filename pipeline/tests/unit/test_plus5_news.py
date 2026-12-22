from datetime import UTC, datetime

import httpx
import pytest

from advisor.plus5 import news
from advisor.plus5.news import NO_CONTACT, had_news, readings

NOW = datetime(2026, 12, 16, 13, 20, tzinfo=UTC)  # Wed 8:20 a.m. in New York
UA = "stock-research-script research@example.com"
TICKERS = {"0": {"cik_str": 1111, "ticker": "ZAAA", "title": "A"},
           "1": {"cik_str": 2222, "ticker": "ZBBB", "title": "B"},
           "2": {"cik_str": 3333, "ticker": "ZC-W", "title": "C"}}


def filings(*rows: tuple[str, str]) -> dict:
    """A submissions payload whose recent filings are (form, acceptanceDateTime) rows."""
    return {"filings": {"recent": {"form": [f for f, _ in rows], "acceptanceDateTime": [a for _, a in rows]}}}


@pytest.fixture
def contact(monkeypatch):
    monkeypatch.setenv("SEC_USER_AGENT", UA)


def sec(submissions: dict[int, httpx.Response], asked: list | None = None) -> httpx.Client:
    def handler(request: httpx.Request) -> httpx.Response:
        if asked is not None:
            asked.append(request)
        if request.url.path == "/files/company_tickers.json":
            return httpx.Response(200, json=TICKERS)
        cik = int(request.url.path.rsplit("CIK", 1)[1].removesuffix(".json"))
        return submissions.get(cik, httpx.Response(404))

    return httpx.Client(transport=httpx.MockTransport(handler))


def test_an_8k_inside_72_hours_is_news():
    assert had_news(filings(("8-K", "2026-12-14T21:15:39.000Z")), NOW)


@pytest.mark.parametrize("form", ["8-K", "8-K/A", "6-K", "6-K/A"])
def test_every_announcement_form_counts(form):
    assert had_news(filings((form, "2026-12-15T12:00:00.000Z")), NOW)


@pytest.mark.parametrize("form", ["10-Q", "S-1", "424B4", "4", "SC 13G", "DEF 14A"])
def test_other_forms_are_not_news(form):
    assert not had_news(filings((form, "2026-12-15T12:00:00.000Z")), NOW)


def test_the_window_is_72_hours_before_the_reading():
    # 72 hours before 13:20Z Wed is 13:20Z Sun: the edge itself is out, a second later is in
    assert not had_news(filings(("8-K", "2026-12-13T13:20:00.000Z")), NOW)
    assert had_news(filings(("8-K", "2026-12-13T13:20:01.000Z")), NOW)


def test_a_filing_after_the_reading_is_not_counted():
    assert not had_news(filings(("8-K", "2026-12-16T13:20:01.000Z")), NOW)
    assert had_news(filings(("8-K", "2026-12-16T13:20:00.000Z")), NOW)


def test_the_acceptance_time_is_read_as_utc():
    # SEC gives acceptanceDateTime in true UTC with a Z (ESYN's 8-K: accepted 4:15:39 PM New York = 21:15:39Z);
    # read as New York time it would be 5 hours later and wrongly fall inside a window ending at 18:00Z.
    assert not had_news(filings(("8-K", "2026-12-12T20:00:00.000Z")), datetime(2026, 12, 15, 21, 0, tzinfo=UTC))


def test_no_filings_or_a_bad_row_is_no_news():
    assert not had_news({}, NOW)
    assert not had_news(filings(), NOW)
    assert not had_news(filings(("8-K", ""), ("8-K", "not a time")), NOW)


def test_readings_answer_per_symbol(contact):
    asked = []
    client = sec({1111: httpx.Response(200, json=filings(("8-K", "2026-12-15T12:00:00.000Z"))),
                  2222: httpx.Response(200, json=filings(("10-Q", "2026-12-15T12:00:00.000Z")))}, asked)
    got, error = readings(["ZAAA", "ZBBB"], NOW, client)
    assert got == {"ZAAA": True, "ZBBB": False}
    assert error is None
    assert all(r.headers["User-Agent"] == UA for r in asked)
    assert [r.url.path for r in asked][1:] == ["/submissions/CIK0000001111.json", "/submissions/CIK0000002222.json"]


def test_a_share_class_uses_secs_hyphen(contact):
    client = sec({3333: httpx.Response(200, json=filings(("6-K", "2026-12-15T12:00:00.000Z")))})
    assert readings(["ZC.W"], NOW, client) == ({"ZC.W": True}, None)


def test_a_symbol_sec_does_not_know_is_left_out_and_named(contact):
    client = sec({1111: httpx.Response(200, json=filings())})
    got, error = readings(["ZAAA", "ZQQQ"], NOW, client)
    assert got == {"ZAAA": False}
    assert error == "no SEC company for ZQQQ"


def test_a_failed_submissions_answer_is_left_out_and_named(contact):
    client = sec({1111: httpx.Response(503), 2222: httpx.Response(200, json=filings())})
    got, error = readings(["ZAAA", "ZBBB"], NOW, client)
    assert got == {"ZBBB": False}
    assert error == "SEC answered 503 for ZAAA"


def test_without_a_contact_nothing_is_asked(monkeypatch):
    monkeypatch.delenv("SEC_USER_AGENT", raising=False)
    asked = []
    assert readings(["ZAAA"], NOW, sec({}, asked)) == ({}, NO_CONTACT)
    monkeypatch.setenv("SEC_USER_AGENT", "no email here")
    assert readings(["ZAAA"], NOW, sec({}, asked)) == ({}, NO_CONTACT)
    assert asked == []


def test_no_symbols_asks_nothing(contact):
    asked = []
    assert readings([], NOW, sec({}, asked)) == ({}, None)
    assert asked == []


def test_readings_never_raise(contact):
    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down")

    got, error = readings(["ZAAA"], NOW, httpx.Client(transport=httpx.MockTransport(broken)))
    assert got == {}
    assert error == "ConnectError: down"


def test_the_ticker_list_failing_is_named(contact):
    client = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(403)))
    assert readings(["ZAAA"], NOW, client) == ({}, "SEC answered 403 for the ticker list")


def test_the_reading_has_its_own_client_by_default(contact, monkeypatch):
    made = []

    class Fake(httpx.Client):
        def __init__(self, **kwargs):
            made.append(kwargs)
            super().__init__(transport=httpx.MockTransport(lambda request: httpx.Response(
                200, json=TICKERS if "tickers" in request.url.path else filings())))

    monkeypatch.setattr(news.httpx, "Client", Fake)
    assert readings(["ZAAA"], NOW) == ({"ZAAA": False}, None)
    assert made == [{"timeout": news.TIMEOUT}]
