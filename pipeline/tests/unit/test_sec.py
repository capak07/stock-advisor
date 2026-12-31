import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime

import httpx
import pytest

from advisor.collectors.base import MissingCredential, PartialFetch
from advisor.collectors.sec import (
    SEC_FAILURES_TO_STOP,
    SUBMISSIONS_URL,
    TICKERS_URL,
    DocumentBudget,
    DocumentBudgetExhausted,
    Filing,
    SecEdgar,
    SecUnavailable,
    acceptance_time,
    archive_url,
    parse_filings,
    parse_tickers,
    sec_stop,
    sec_ticker,
)
from advisor.collectors.sec_events import SecEvents
from advisor.collectors.sec_insiders import SecInsiders
from advisor.models import ET
from fakes import SEC_CONTACT, fake_sec, sec_routes

AS_OF = datetime(2026, 10, 14, 12, 15, tzinfo=UTC)


def aapl_filings(fixtures_dir):
    return parse_filings(json.loads((fixtures_dir / "sec" / "submissions_AAPL_trimmed.json").read_text()))


def test_sec_tickers_use_a_hyphen_for_share_classes():
    assert sec_ticker("BRK.B") == "BRK-B"
    assert sec_ticker("aapl") == "AAPL"


def test_parse_tickers_maps_every_listed_ticker_to_its_cik(fixtures_dir):
    ciks = parse_tickers(json.loads((fixtures_dir / "sec" / "company_tickers.json").read_text()))
    assert len(ciks) == 19
    assert ciks["AAPL"] == 320193
    assert ciks["BRK-B"] == ciks["BRK-A"] == 1067983
    assert ciks["GOOG"] == ciks["GOOGL"] == 1652044


def test_secs_acceptance_time_is_utc_as_given():
    # both filings' own headers: 20261230183014 and 20260731060102, New York time
    assert acceptance_time("2026-12-30T23:30:14.000Z") == datetime(2026, 12, 30, 23, 30, 14, tzinfo=UTC)
    assert acceptance_time("2026-07-31T10:01:02.000Z") == datetime(2026, 7, 31, 10, 1, 2, tzinfo=UTC)


@pytest.mark.parametrize("raw", [None, "", "yesterday", "2026-12-30T23:30:14"])
def test_a_missing_unreadable_or_zoneless_acceptance_time_is_none(raw):
    assert acceptance_time(raw) is None


def test_parse_filings_turns_secs_parallel_arrays_into_filings(fixtures_dir):
    filings = aapl_filings(fixtures_dir)
    assert len(filings) == 30
    first = filings[0]
    assert (first.accession, first.form, first.filing_date) == (
        "0001140361-26-039158", "4", date(2026, 10, 8),
    )
    assert first.accepted_at == datetime(2026, 10, 8, 22, 30, 32, tzinfo=UTC)
    assert first.report_date == date(2026, 10, 6)
    assert (first.items, first.primary_document) == ((), "xslF345X06/form4.xml")
    earnings = next(f for f in filings if f.form == "8-K")
    assert earnings.items == ("2.02", "9.01")
    assert earnings.file_number == "001-36743"


def test_the_fixtures_times_match_the_filings_own_headers(fixtures_dir):
    """SEC's times equal each filing's <ACCEPTANCE-DATETIME>, which is New York time (read 2026-12-31)."""
    headers = {
        "submissions_AAPL_trimmed.json": ("0000320193-26-000020", datetime(2026, 7, 31, 6, 1, 2, tzinfo=ET)),
        "submissions_PFE_trimmed_13dg_self_vs_subject.json": (
            "0002100119-26-001294", datetime(2026, 5, 1, 8, 39, 25, tzinfo=ET)),
    }
    for name, (accession, accepted) in headers.items():
        filings = parse_filings(json.loads((fixtures_dir / "sec" / name).read_text()))
        assert next(f.accepted_at for f in filings if f.accession == accession) == accepted


def test_requests_carry_the_contact_user_agent(fixtures_dir):
    seen: list[httpx.Request] = []
    fake_sec(sec_routes(fixtures_dir), seen=seen).cik_for("AAPL")
    assert [r.headers["User-Agent"] for r in seen] == [SEC_CONTACT]


@pytest.mark.parametrize("user_agent", [None, "", "stock-advisor"])
def test_a_missing_or_emailless_contact_fails_before_any_request(user_agent):
    seen: list[httpx.Request] = []
    with pytest.raises(MissingCredential, match="SEC_USER_AGENT must name you and give a contact email"):
        fake_sec({}, seen=seen, user_agent=user_agent).cik_for("AAPL")
    assert seen == []


def test_the_ticker_map_and_each_companys_filings_are_fetched_once(fixtures_dir):
    seen: list[httpx.Request] = []
    sec = fake_sec(sec_routes(fixtures_dir), seen=seen)
    assert [sec.cik_for(s) for s in ("AAPL", "BRK.B", "NOPE")] == [320193, 1067983, None]
    assert len(sec.filings(320193)) == 30
    assert sec.filings(320193) is sec.filings(320193)
    assert [str(r.url) for r in seen] == [TICKERS_URL, SUBMISSIONS_URL.format(cik=320193)]


def test_documents_are_fetched_once_and_kept_on_disk(fixtures_dir, tmp_path):
    filing = aapl_filings(fixtures_dir)[0]
    first_seen: list[httpx.Request] = []
    first = fake_sec(sec_routes(fixtures_dir), documents=tmp_path, seen=first_seen)
    assert not first.has_document(filing)
    body = first.document(320193, filing)
    assert body.startswith(b"<?xml")
    assert first.has_document(filing)
    assert str(first_seen[0].url) == archive_url(320193, "0001140361-26-039158", "form4.xml")
    second_seen: list[httpx.Request] = []
    second = fake_sec(sec_routes(fixtures_dir), documents=tmp_path, seen=second_seen)
    assert second.document(320193, filing) == body
    assert second_seen == []


def test_a_document_budget_counts_only_downloads(fixtures_dir, tmp_path):
    filings = [f for f in aapl_filings(fixtures_dir) if f.form == "4"]
    sec = fake_sec(sec_routes(fixtures_dir), documents=tmp_path)
    sec.document(320193, filings[0])  # already on disk: free
    budget = DocumentBudget(sec, 1, "Form 4")
    budget.fetch(320193, filings[0])
    budget.fetch(320193, filings[1])
    with pytest.raises(DocumentBudgetExhausted, match="fetched 1 Form 4 documents this run"):
        budget.fetch(320193, filings[2])


def test_sec_stop_recognises_a_missing_contact_a_block_and_a_spent_budget():
    request = httpx.Request("GET", "https://www.sec.gov/x")
    assert sec_stop(MissingCredential("x"))
    assert sec_stop(DocumentBudgetExhausted("x"))
    assert sec_stop(httpx.HTTPStatusError("x", request=request, response=httpx.Response(403)))
    assert not sec_stop(httpx.HTTPStatusError("x", request=request, response=httpx.Response(404)))
    assert not sec_stop(ValueError("x"))


def slow_sec(routes):
    """A SecEdgar whose every answer takes 0.2 s, so threads asking together overlap."""
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        time.sleep(0.2)
        seen.append(request)
        answer = routes.get(str(request.url), 404)
        return httpx.Response(answer) if isinstance(answer, int) else httpx.Response(200, content=answer)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    return SecEdgar(client, SEC_CONTACT, sleep=lambda seconds: None), seen


def test_threads_asking_at_once_share_one_submissions_fetch(fixtures_dir):
    sec, seen = slow_sec(sec_routes(fixtures_dir))
    barrier = threading.Barrier(3)

    def ask(_):
        barrier.wait()
        assert sec.cik_for("AAPL") == 320193
        return sec.filings(320193)

    with ThreadPoolExecutor(3) as pool:
        results = list(pool.map(ask, range(3)))
    assert results[0] == results[1] == results[2]
    urls = [str(r.url) for r in seen]
    assert urls.count(TICKERS_URL) == 1
    assert urls.count(SUBMISSIONS_URL.format(cik=320193)) == 1


def test_a_failed_fetch_is_shared_by_waiters_and_retried_later(fixtures_dir):
    routes = sec_routes(fixtures_dir)
    routes[SUBMISSIONS_URL.format(cik=320193)] = 404
    sec, seen = slow_sec(routes)
    barrier = threading.Barrier(3)

    def ask(_):
        barrier.wait()
        with pytest.raises(httpx.HTTPStatusError):
            sec.filings(320193)

    with ThreadPoolExecutor(3) as pool:
        list(pool.map(ask, range(3)))
    assert len(seen) == 1
    with pytest.raises(httpx.HTTPStatusError):
        sec.filings(320193)
    assert len(seen) == 2


def test_an_sec_outage_stops_every_collector_quickly():
    seen: list[httpx.Request] = []
    sec = fake_sec({TICKERS_URL: 503}, seen=seen)
    with pytest.raises(SecUnavailable):
        SecEvents(sec).fetch(["AAPL", "PFE", "GOOGL", "JPM", "BRK.B", "MSFT", "NVDA", "AMZN"], AS_OF)
    assert len(seen) == SEC_FAILURES_TO_STOP * 4  # the sixth symbol stops before any request
    with pytest.raises(SecUnavailable):
        SecInsiders(sec).fetch(["AAPL"], AS_OF)
    assert len(seen) == SEC_FAILURES_TO_STOP * 4


def test_one_failing_company_does_not_stop_sec(fixtures_dir):
    routes = sec_routes(fixtures_dir)
    routes[SUBMISSIONS_URL.format(cik=78003)] = 503
    with pytest.raises(PartialFetch, match="PFE") as caught:
        SecEvents(fake_sec(routes)).fetch(["PFE", "AAPL"], AS_OF)
    assert [(e.form, e.filing_date) for e in caught.value.records] == [
        ("8-K/A", date(2026, 9, 1)), ("8-K", date(2026, 7, 30)),
    ]


def test_sec_stop_recognises_an_outage():
    assert sec_stop(SecUnavailable("x"))


def test_an_odd_accession_is_never_used_as_a_file_name(tmp_path):
    filing = Filing(
        accession="../escape", form="4", filing_date=date(2026, 10, 1), accepted_at=None,
        report_date=None, items=(), file_number="", primary_document="doc.xml",
    )
    routes = {str(httpx.URL(archive_url(320193, "../escape", "doc.xml"))): b"<x/>"}
    sec = fake_sec(routes, documents=tmp_path / "docs")
    assert sec.document(320193, filing) == b"<x/>"
    assert not sec.has_document(filing)
    assert list(tmp_path.rglob("*.xml")) == []


def test_a_cache_that_cannot_be_written_keeps_the_download(fixtures_dir, tmp_path):
    blocker = tmp_path / "docs"
    blocker.write_text("a file, not a folder")
    filing = aapl_filings(fixtures_dir)[0]
    body = fake_sec(sec_routes(fixtures_dir), documents=blocker).document(320193, filing)
    assert body.startswith(b"<?xml")


def test_forget_drops_a_cached_document(fixtures_dir, tmp_path):
    filing = aapl_filings(fixtures_dir)[0]
    sec = fake_sec(sec_routes(fixtures_dir), documents=tmp_path)
    sec.document(320193, filing)
    assert sec.has_document(filing)
    sec.forget(filing)
    assert not sec.has_document(filing)
    assert list(tmp_path.iterdir()) == []


def test_a_filing_without_a_document_name_costs_nothing(fixtures_dir):
    seen: list[httpx.Request] = []
    sec = fake_sec(sec_routes(fixtures_dir), seen=seen)
    real = aapl_filings(fixtures_dir)[0]
    nameless = Filing(
        accession=real.accession, form="4", filing_date=real.filing_date, accepted_at=None,
        report_date=None, items=(), file_number="", primary_document="",
    )
    budget = DocumentBudget(sec, 1, "Form 4")
    assert budget.fetch(320193, nameless) == b""
    assert seen == []
    assert budget.fetch(320193, real).startswith(b"<?xml")
