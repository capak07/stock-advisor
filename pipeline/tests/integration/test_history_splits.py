"""The run's history step finds stock splits and stores each with the closes it moves (design 2026-12-31)."""

from datetime import UTC, date, datetime, timedelta

import pandas as pd
import pytest

from advisor import history
from advisor.models import AssetRef, AssetType, DailyClose, Market, PickRow, RunKind
from advisor.portfolio.splits import Split
from advisor.store import repo
from fakes import bar

XYZ = AssetRef("XYZ", AssetType.STOCK)
BUY = date(2026, 1, 5)
SPLIT_DAY = date(2026, 1, 12)
WEEK = [date(2026, 1, d) for d in (5, 6, 7, 8, 9)]
SPLIT = (SPLIT_DAY, 0.05)  # 1-for-20


def buy(db, symbol="XYZ", *, qty=110.0, day=BUY, asset_type="stock", account="tfsa"):
    db.execute(
        "insert into lots (account, symbol, asset_type, qty, price, currency, fx_rate_cad, bought_at)"
        " values (%s, %s, %s, %s, 0.5, %s, %s, %s)",
        (account, symbol, asset_type, qty, "CAD" if account == "crypto" else "USD",
         None if account == "crypto" else 1.37, day),
    )


def sell(db, qty, day, symbol="XYZ"):
    db.execute(
        "insert into sells (account, symbol, asset_type, qty, price, currency, fx_rate_cad, sold_at)"
        " values ('tfsa', %s, 'stock', %s, 0.5, 'USD', 1.37, %s)",
        (symbol, qty, day),
    )


def store(db, close=0.5, days=WEEK, ref=XYZ):
    repo.write_daily_closes(db, [DailyClose(ref, day, close, "USD") for day in days])


def closes(db, ref=XYZ):
    return repo.stored_closes(db, [ref], date(2020, 1, 1)).get(ref, {})


def splits(db):
    return [(s.day, s.ratio, s.counted) for s in repo.load_splits(db).splits]


class Yahoo:
    """The price download: `prices` is each ticker's closes; a ticker in `refuses` fails its call."""

    def __init__(self, prices=None, refuses=()):
        self.prices = prices or {}
        self.refuses = set(refuses)
        self.asked = []

    def __call__(self, tickers, start, end):
        self.asked.append((sorted(tickers), start))
        if self.refuses & set(tickers):
            raise RuntimeError(f"no answer for {sorted(tickers)}")
        found = {t: self.prices[t] for t in tickers if t in self.prices}
        if not found:
            return None
        days = sorted({day for by_day in found.values() for day in by_day})
        columns = pd.MultiIndex.from_product([list(found), ["Open", "High", "Low", "Close", "Volume"]])
        rows = [
            [value for by_day in found.values() for value in [by_day.get(day, float("nan"))] * 4 + [100]]
            for day in days
        ]
        return pd.DataFrame(rows, index=pd.DatetimeIndex([pd.Timestamp(day) for day in days]), columns=columns)


class Listed:
    """Yahoo's split events by symbol; a symbol that isn't here was not checked."""

    def __init__(self, events=None, error=None):
        self.events = events or {}
        self.error = error
        self.asked = []

    def __call__(self, symbols, since):
        self.asked.append((sorted(symbols), since))
        if self.error is not None:
            raise self.error
        return {s: list(self.events[s]) for s in symbols if s in self.events}


def run(db, *, own=None, download=None, listed=None, today=SPLIT_DAY, stocks=("XYZ",), coins=(), alerted=()):
    """One run's history step. `own` is the run's own closes for XYZ, by day."""
    return history.record(
        db, today=today, now=datetime(today.year, today.month, today.day, 13, tzinfo=UTC), stocks=stocks,
        stock_bars={"XYZ": [bar("XYZ", day, close) for day, close in (own or {}).items()]},
        coins=coins, coin_bars={}, valet=[], download=download, http=None, splits=listed, alerted=alerted,
    )


ADJUSTED = {**dict.fromkeys(WEEK, 10.0), SPLIT_DAY: 9.5}


def test_a_split_and_its_closes_are_stored_together(db):
    buy(db)
    store(db)
    run_id = repo.create_run(db, RunKind.PRE_OPEN, date(2026, 1, 9))
    repo.write_picks(db, run_id, [PickRow(
        "XYZ", Market.US, "swing", 21, date(2026, 2, 9), 0.5, 0.45, "medium", 41.5, 3.0, 1, [], [],
        date(2026, 1, 9), 10.0,
    )])
    yahoo = Yahoo({"XYZ": ADJUSTED})
    summary = run(db, own={SPLIT_DAY: 9.5}, download=yahoo, listed=Listed({"XYZ": [SPLIT]}))

    assert splits(db) == [(SPLIT_DAY, 0.05, True)]
    assert closes(db) == ADJUSTED
    pick = db.execute("select entry_ref_price, stop from picks").fetchone()
    assert (float(pick["entry_ref_price"]), float(pick["stop"])) == pytest.approx((10.0, 9.0))
    assert summary["splits"] == ["XYZ"] and summary["rescaled"] == ["XYZ"]
    assert not {"splits_held_back", "splits_waiting", "splits_error"} & set(summary)
    assert yahoo.asked[0] == (["XYZ"], date(2025, 1, 12))  # a year back, before the buy


def test_a_split_whose_closes_cannot_be_fetched_is_held_back(db):
    # The run's own closes start after the stored ones end, so they can't show how far those moved.
    buy(db)
    store(db)
    listed = Listed({"XYZ": [SPLIT]})
    yahoo = Yahoo({"SPY": {SPLIT_DAY: 500.0}}, refuses=["XYZ"])
    first = run(db, own={SPLIT_DAY: 9.5}, download=yahoo, listed=listed)

    assert splits(db) == [] and closes(db) == dict.fromkeys(WEEK, 0.5)
    assert first["splits_held_back"] == ["XYZ"] and first["splits_error"] == "RuntimeError"
    assert "splits" not in first and "splits_waiting" not in first
    # nor does the backfill store them in the same run: XYZ was asked for once
    assert [tickers for tickers, _ in yahoo.asked] == [["XYZ"], ["SPY", "XIU.TO"]]
    assert first["backfilled"] == ["SPY"]

    second = run(db, own={SPLIT_DAY: 9.5}, download=Yahoo({"XYZ": ADJUSTED}), listed=listed)
    assert splits(db) == [(SPLIT_DAY, 0.05, True)] and closes(db) == ADJUSTED
    assert second["splits"] == ["XYZ"] and "splits_held_back" not in second


def test_a_refetch_that_leaves_the_stock_out_is_held_back_too(db):
    buy(db)
    store(db)
    summary = run(db, own={SPLIT_DAY: 9.5}, download=Yahoo(), listed=Listed({"XYZ": [SPLIT]}))
    assert summary["splits_held_back"] == ["XYZ"] and splits(db) == []
    assert closes(db) == dict.fromkeys(WEEK, 0.5)


def test_the_runs_own_closes_do_when_they_overlap(db):
    buy(db)
    store(db)
    summary = run(db, own=ADJUSTED, download=Yahoo(refuses=["XYZ"]), listed=Listed({"XYZ": [SPLIT]}))
    assert splits(db) == [(SPLIT_DAY, 0.05, True)] and closes(db) == ADJUSTED
    assert summary["splits"] == ["XYZ"] and "splits_held_back" not in summary


def test_a_stock_with_no_stored_closes_needs_no_refetch_to_agree(db):
    buy(db)
    summary = run(db, own={SPLIT_DAY: 9.5}, download=None, listed=Listed({"XYZ": [SPLIT]}))
    assert splits(db) == [(SPLIT_DAY, 0.05, True)] and closes(db) == {SPLIT_DAY: 9.5}
    assert summary["splits"] == ["XYZ"]


def test_a_split_waits_for_a_price_on_its_new_shares(db):
    # Listed before the open of its day, with Yahoo's closes still on the old shares: 5.5 new shares would
    # meet US$0.50.
    buy(db)
    store(db)
    old = dict.fromkeys(WEEK, 0.5)
    listed = Listed({"XYZ": [SPLIT]})
    morning = run(db, own=old, download=Yahoo({"XYZ": old}), listed=listed)
    assert splits(db) == [] and closes(db) == old
    assert morning["splits_held_back"] == ["XYZ"] and "splits" not in morning

    evening = run(db, own=ADJUSTED, download=Yahoo({"XYZ": ADJUSTED}), listed=listed)
    assert splits(db) == [(SPLIT_DAY, 0.05, True)] and closes(db) == ADJUSTED
    assert evening["splits"] == ["XYZ"] and "splits_held_back" not in evening


def test_the_runs_own_closes_are_checked_the_same_way(db):
    buy(db)
    store(db)
    old = dict.fromkeys(WEEK, 0.5)
    summary = run(db, own=old, download=Yahoo(refuses=["XYZ"]), listed=Listed({"XYZ": [SPLIT]}))
    assert splits(db) == [] and closes(db) == old and summary["splits_held_back"] == ["XYZ"]


def test_a_split_whose_past_closes_have_moved_is_stored_before_its_first_close(db):
    buy(db)
    store(db)
    moved = dict.fromkeys(WEEK, 10.0)
    summary = run(db, own=moved, download=Yahoo({"XYZ": moved}), listed=Listed({"XYZ": [SPLIT]}))
    assert splits(db) == [(SPLIT_DAY, 0.05, True)] and closes(db) == moved
    assert summary["splits"] == ["XYZ"] and summary["rescaled"] == ["XYZ"]


def test_with_nothing_stored_to_compare_a_split_waits_for_its_first_close(db):
    buy(db)
    summary = run(db, own=dict.fromkeys(WEEK, 0.5), listed=Listed({"XYZ": [SPLIT]}))
    assert splits(db) == [] and closes(db) == {} and summary["splits_held_back"] == ["XYZ"]


def test_a_close_on_the_splits_day_is_enough_when_yahoo_leaves_the_past_alone(db):
    # Its newest price is for new shares, so the value and the alerts are right. Later runs rescale the past.
    buy(db)
    store(db)
    raw = {**dict.fromkeys(WEEK, 0.5), SPLIT_DAY: 9.5}
    run(db, own=raw, download=Yahoo({"XYZ": raw}), listed=Listed({"XYZ": [SPLIT]}))
    assert splits(db) == [(SPLIT_DAY, 0.05, True)] and closes(db) == raw
    later = run(db, own=ADJUSTED, download=Yahoo({"XYZ": ADJUSTED}), listed=Listed({"XYZ": [SPLIT]}))
    assert closes(db) == ADJUSTED and "splits_waiting" not in later


def test_a_split_that_changes_no_count_does_not_wait(db):
    buy(db)
    store(db)
    old = dict.fromkeys(WEEK, 0.5)
    summary = run(db, own=old, download=Yahoo({"XYZ": old}), listed=Listed({"XYZ": [(SPLIT_DAY, 1.281)]}))
    assert splits(db) == [(SPLIT_DAY, 1.281, False)] and summary["splits"] == ["XYZ"]


def test_a_failed_write_leaves_neither_the_split_nor_its_closes(db, monkeypatch):
    buy(db)
    store(db)

    def lost_connection(conn, rows):
        raise RuntimeError("connection lost")

    with monkeypatch.context() as patch:
        patch.setattr(repo, "write_daily_closes", lost_connection)
        with pytest.raises(RuntimeError, match="connection lost"):
            run(db, own=ADJUSTED, download=Yahoo({"XYZ": ADJUSTED}), listed=Listed({"XYZ": [SPLIT]}))
    assert splits(db) == [] and closes(db) == dict.fromkeys(WEEK, 0.5)


def test_a_failed_or_empty_answer_removes_nothing(db):
    buy(db)
    store(db)
    yahoo = Yahoo({"XYZ": ADJUSTED})
    run(db, own=ADJUSTED, download=yahoo, listed=Listed({"XYZ": [SPLIT]}))
    stored = splits(db)
    failed = run(db, own=ADJUSTED, download=yahoo, listed=Listed(error=ValueError("bad answer for XYZ")))
    assert failed["splits_error"] == "ValueError"  # the type only: the text could name a stock
    for listed in (Listed({"XYZ": []}), Listed(), None):
        summary = run(db, own=ADJUSTED, download=yahoo, listed=listed)
        assert not {"splits", "splits_held_back", "splits_waiting", "splits_error"} & set(summary)
    assert splits(db) == stored == [(SPLIT_DAY, 0.05, True)] and closes(db) == ADJUSTED


def test_a_moved_day_keeps_the_owners_count(db):
    buy(db)
    store(db)
    yahoo = Yahoo({"XYZ": ADJUSTED})
    run(db, own=ADJUSTED, download=yahoo, listed=Listed({"XYZ": [SPLIT]}))
    db.execute("insert into split_counts (symbol, day, account, qty) values ('XYZ', %s, 'tfsa', 6)", (SPLIT_DAY,))
    later = SPLIT_DAY + timedelta(days=1)
    summary = run(db, own=ADJUSTED, download=yahoo, listed=Listed({"XYZ": [(later, 0.05)]}), today=later)

    assert summary["splits"] == ["XYZ"] and splits(db) == [(later, 0.05, True)]
    [trade] = repo.load_counted_trades(db)
    assert (trade.qty, trade.price) == pytest.approx((6.0, 55 / 6))
    assert closes(db) == ADJUSTED  # already on the new shares


def test_a_past_split_already_in_the_closes_is_not_rescaled_twice(db):
    buy(db)
    store(db, close=10.0)
    summary = run(db, own=ADJUSTED, download=Yahoo({"XYZ": ADJUSTED}), listed=Listed({"XYZ": [SPLIT]}),
                  today=SPLIT_DAY + timedelta(days=60))
    assert splits(db) == [(SPLIT_DAY, 0.05, True)] and closes(db) == ADJUSTED
    assert summary["splits"] == ["XYZ"] and summary["rescaled"] == []


def test_a_change_of_ratio_is_stored_over_the_old_one(db):
    buy(db)
    store(db)
    yahoo = Yahoo({"XYZ": ADJUSTED})
    run(db, own=ADJUSTED, download=yahoo, listed=Listed({"XYZ": [SPLIT]}))
    run(db, own=ADJUSTED, download=yahoo, listed=Listed({"XYZ": [(SPLIT_DAY, 1.281)]}))
    assert splits(db) == [(SPLIT_DAY, 1.281, False)]


@pytest.mark.parametrize("listed", [Listed({"XYZ": []}), Listed(error=RuntimeError("no")), None])
def test_an_unlisted_move_waits(db, listed):
    buy(db)
    store(db)
    assert run(db, own=ADJUSTED, listed=listed)["splits_waiting"] == ["XYZ"]


def test_a_dividends_move_does_not_wait(db):
    buy(db)
    store(db, close=10.0)
    summary = run(db, own=dict.fromkeys(WEEK, 9.7), listed=Listed({"XYZ": []}))
    assert summary["rescaled"] == ["XYZ"] and "splits_waiting" not in summary


def test_a_move_explained_by_a_split_stored_a_run_earlier_does_not_wait(db):
    buy(db)
    store(db)
    repo.write_splits(db, history.changes([], [SPLIT], "XYZ"), datetime(2026, 1, 12, 13, tzinfo=UTC))
    summary = run(db, own=ADJUSTED, listed=Listed({"XYZ": [SPLIT]}), today=SPLIT_DAY + timedelta(days=10))
    assert summary["rescaled"] == ["XYZ"] and "splits_waiting" not in summary


def test_an_old_split_does_not_explain_a_new_move(db):
    buy(db)
    store(db)
    repo.write_splits(db, history.changes([], [SPLIT], "XYZ"), datetime(2026, 1, 12, 13, tzinfo=UTC))
    summary = run(db, own=ADJUSTED, listed=Listed({"XYZ": [SPLIT]}), today=SPLIT_DAY + timedelta(days=11))
    assert summary["splits_waiting"] == ["XYZ"]


def test_which_stocks_are_asked(db):
    buy(db, "HELD", day=date(2024, 3, 1))
    buy(db, "GONE", day=date(2023, 1, 3))  # sold in full, and not in this run's stocks
    sell(db, 110, date(2023, 2, 1), "GONE")
    buy(db, "OVER", qty=10, day=date(2025, 6, 2))  # sold 50 of 10: a split nobody has recorded
    sell(db, 50, date(2025, 9, 2), "OVER")
    buy(db, "BTC", qty=1, asset_type="crypto", account="crypto")
    db.execute("insert into watchlist (symbol, asset_type) values ('SEEN', 'stock')")
    listed = Listed()
    run(db, listed=listed, stocks=("HELD", "SEEN", "ALRT", "SPY"), coins=("BTC", "ETH"),
        alerted={AssetRef("ALRT", AssetType.STOCK), AssetRef("ETH", AssetType.CRYPTO)})
    assert listed.asked == [(["ALRT", "HELD", "OVER"], date(2024, 3, 1))]


def test_stocks_bought_this_year_are_asked_a_year_back(db):
    buy(db)
    listed = Listed()
    run(db, listed=listed)
    assert listed.asked == [(["XYZ"], date(2025, 1, 12))]


def test_with_nothing_bought_and_no_alert_yahoo_is_not_asked(db):
    listed = Listed()
    run(db, listed=listed, stocks=("SPY",))
    assert listed.asked == []


def test_a_split_dated_after_today_waits_for_its_day(db):
    buy(db)
    store(db)
    later = SPLIT_DAY + timedelta(days=1)
    listed = Listed({"XYZ": [(later, 0.05)]})
    old = dict.fromkeys(WEEK, 0.5)
    before = run(db, own=old, download=Yahoo({"XYZ": old}), listed=listed)
    assert splits(db) == [] and "splits" not in before
    run(db, own=ADJUSTED, download=Yahoo({"XYZ": ADJUSTED}), listed=listed, today=later)
    assert repo.load_splits(db).splits == (Split("XYZ", later, 0.05, True),)
