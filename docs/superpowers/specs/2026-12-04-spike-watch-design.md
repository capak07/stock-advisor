# Spike watch: the nightly list on its own page — design

**Status:** approved by the owner 2026-12-04 ("approved, write the build plan").

## Why

On 2026-12-04 five cheap US stocks touched +100% in one morning (EVRL, EHGO, PLAG, GOVX, JAGX), none on company news,
and none was on Runners or +5% Chance (GOVX closed at $5.41 the day before, over the +5% list's $5 cap; Runners needs
10x volume, and GOVX traded about 1x). The owner asked: "Check what's common with them and how we can catch it before
the spike." The research found the common thread: in the weeks before, almost all of them had their tradable share count
shrunk to almost nothing. GOVX did a 1-for-24 reverse split on Nov 11 (about 545,000 shares left), JAGX 1-for-25 on
Nov 24, EHGO 1-for-5 on Oct 21, SXTC 1-for-100 on Oct 26 and SPWR 1-for-35 on Nov 18; EVRL's SPAC merger left 71,359
shares in public hands. The owner then asked to "save and score the nightly list from tonight", whether it would be
visible in the app, and chose "own page" for it.

Research behind it (local only: `pipeline/.cache/diag/precursor_study.py`, `float_cross.py`, `float_snapshot.py` and
their `.txt` outputs; seven years of daily bars on today's listed stocks, then the unseen weeks 2026-11-02 to 12-03):
- Any stock priced $0.20-$20 doubles the next day 0.08% of the time over seven years, 0.19% in November 2026.
- A reverse split in the last 30 sessions plus a sign of heat: 1.95% over seven years and 3.0% in November, about 4 to
  12 names a night.
- A float under 1 million shares plus a sign of heat: 3.4% in November, about 25 names a night, holding 20 of
  November's 85 doublings. The float was a 2026-12-04 snapshot, so this one is a description, not a before-the-fact
  test.
- The typical name on either list **fell** the next day (median about -3%; about a third closed up). Nearly half of all
  doublings had no sign the night before.
- Published research agrees on the downside: reverse-split stocks fall on average, about 7% on the split day and about
  20% over the following year (Kim, Klein and Rosenfeld 2008).

So it is a watch list, not picks: it narrows about 3,500 cheap stocks to 30-50 names a morning, of which about 1 in 30
doubles. A local trial of the same rules ran on the owner's PC on 2026-12-04 (`pipeline/.cache/diag/
squeeze_watch.py`). Its Windows scheduled task was removed the same day at the owner's request (no recurring jobs on
the PC), so from launch the cloud run is the only place the list is built.

## Goals

- Every US session morning, in the pre-open run (about 8:15 ET), list the US stocks that match either rule on the
  previous session's close, with each one's reasons, ready by about 8:40 ET.
- The next morning, settle each list from the daily bars: whether each name doubled or rose 50%, and how it closed.
  Also count every stock that doubled that day, on the list or not, so the misses show.
- A page of its own, "Spike watch": today's list, an honest running record (hits, misses and the typical result), and
  the earlier lists.

## Non-goals and anti-goals

- No change to the Day trade page (the owner chose its own page, 2026-12-04), Runners, +5% Chance, the weekly top 5,
  Picks or Invest. US stocks only.
- No ranking, top 3 or best pick: no order within the list has been tested. No orders, alerts, notifications or sizing.
  (Superseded 2026-12-05 by the owner: each list is ranked by the pre-market move and shows its top 10; see `2026-12-05-spike-rank-design.md`.)
- No model and no training: the rules below are fixed.
- Anti-goal: anything that reads as a recommendation or a promise ("will spike"). The page says plainly that the
  typical name falls.
- Anti-goal: a record that leaves out the doublings the lists missed, or that counts a morning with little float data
  as a full List F morning.

## Approaches

- **A stage in the pre-open run (chosen).** The 8:15 run already loads every US stock's daily bars, has Yahoo's split
  events (`runner_splits` in `run.py`) and the 8:20 pre-market prices (`advisor.premarket.quotes_for`); Runners,
  +5% Chance and the weekly top 5 are stages there. The list lands by about 8:40, and the next morning's run settles
  it.
- An evening run after the close: rejected. It needs a new schedule and dispatch entry plus a second morning step for
  the pre-market prices, and the owner trades at the open.
- The PC trial writing into the database: rejected. It would put the database key on a PC that sleeps; the cloud run is
  reliable.

## The design

### The rules (fixed 2026-12-04; the definitions of the PC trial and the research)

J is the last US session before the run's New York date; the list's day D is the run's date. Only bars dated J or
earlier are read when listing.

- **Universe:** the US universe the run loads (`universes[Market.US]`) with a bar on J, the price as it traded on J
  (`Series.raw_close`) from $0.20 to $20, at least 25 bars, and J not a split-suspect bar (`advisor.runners.rule.
  split_days`).
- **Heat on J**, any of:
  - **up20:** J's close at least 20% above the previous close;
  - **prior100:** in the 20 sessions through J, a day whose high reached 2x the previous close, leaving out days
    `split_days` marks and, once a stock's split events are known, each split's day and the two sessions after it;
  - **run5:** J's close at least 100% above the close 5 sessions earlier, unless `split_days` marks one of those 5
    sessions (added 2026-12-04: an unrecorded consolidation, FCHL's on Dec 3, read as a +12,600% run); the 5-session
    change is then not stored either, so the page shows no figure for it;
  - **volx10:** J's volume at least 10x the average of the (up to) 50 sessions before J, with at least 20 of them.
  Heat is decided in two passes: first for the whole universe with `split_days` only, then, for the stocks that had
  heat, again with their split events (a split day can fake prior100).
- **List A:** heat, and a reverse split (ratio under 1) took effect 0 to 30 sessions before J, counted on the stock's
  own bars, from Yahoo's split events.
- **List F:** heat, and a float under 1,000,000 shares (next section).
- A stock on both lists is one row with both marks.
- **A split after J drops the stock:** a stock with heat whose Yahoo split events include one dated after J (from the
  same fetch) is left off the list, as +5% Chance drops them (`plus5.live._without_splits`). The data source may
  already apply such a split to J's close (a $0.10 stock after a 1-for-25 split reads $2.50), which would corrupt the
  price band, the heat tests and the J close; the row would be void at settling anyway. The day's row counts them.

### Float (new data)

- For each stock with heat (about 100 to 200 a morning), read Yahoo's quote summary: `floatShares`,
  `sharesOutstanding`, market value and short interest. The pipeline already depends on yfinance. The fetcher comes in
  through `RunDeps`, as `premarket` does, so tests use a fake.
- Every reading is saved (`spike_floats`, one row per stock with the day it was read). Yahoo throttles by address: the
  PC trial got "Invalid Crumb" (HTTP 401) on every symbol after about 2,000 reads on 2026-12-04. After 10 refusals in a
  row the stage stops asking. For the rest it uses a saved reading that is at most 30 days old and was read after the
  stock's last split.
- **What counts as the float:** only Yahoo's `floatShares`, as in the research. `sharesOutstanding` is stored but does
  not stand in for it. The float value is the float x J's close.
- **Each row's float source:**
  - `yahoo`;
  - `saved`;
  - `none`: Yahoo answered without a float;
  - `unknown`: no answer and no usable saved reading.
  Only `yahoo` and `saved` floats can put a stock on List F. The day's row counts, among the stocks with heat, how many
  floats came from each source.
- **Coverage:** the share of the stocks with heat whose float came from Yahoo or a saved reading. Under 80%, the day is
  marked `float_partial`:
  - its List F rows are still shown, marked as partial;
  - the day is left out of List F's record, which says how many mornings it left out;
  - List A is unaffected.
  No later run tops the list up: a list once stored never changes. A throttled cloud run should be rare, since saved
  readings cover most stocks with heat.

### Pre-open stage (`run.py`, PRE_OPEN, US universe loaded; display only)

- **Placement and guards:** runs after the weekly top 5 stage, with the same guards. A run whose universe did not load
  skips it ("skipped: the universe did not load"). A failure is recorded in the run summary and never fails or
  degrades the run. With fewer than 80% of the whole US universe priced for J, nothing is listed (as +5% Chance) but
  settling still runs. Its summary, skip reason and error go under its own keys in the run summary, which the page
  reads for its notice.
- **Listing:** one split-event fetch for the stocks with heat (the run's `splits` callable), one float pass, and one
  pre-market fetch for the listed stocks (`quotes_for`). The pre-market fetch is display only: the 8:20 move neither
  filters nor orders the list.
- **Storage:** one `spike_watch` row per listed stock and one `spike_days` row for D. A second run the same morning
  keeps the first list (insert, nothing on conflict), so a list once seen never changes.
- **Settling each listed row:** each morning, every earlier day not yet settled is settled from the bars on its day D,
  each row against its J close. (Superseded 2026-12-08 by the owner: every result is from D's open; see the addendum
  below.) The fields: D's open, high, low and close, and D's close x volume. Then:
  - **doubled:** high at least 2x J's close, with close x volume on D at least $250,000 (the research used the same
    floor);
  - **up 50%:** 1.5x, with the same floor;
  - the close change.
  A split taking effect on J-1, J or D (Yahoo's events, fetched at settle time) voids the row. A stock with no bar on D
  is `no_price` once it has a later bar or 5 sessions have passed, as in +5% Chance.
- **Whole-market count, at settle time:** every universe stock priced $0.20-$20 on J with bars on both J and D, and how
  many of them doubled on D (the same test, with splits voided). For each doubler, whether it was on List A, List F,
  both, or neither; if neither, whether it had heat or a recent split. Stored on D's `spike_days` row.
- **Time:** the stage should add about 3 minutes at most; the float pass is about a minute for 150 stocks.

**Addendum 2026-12-08 (owner): results from D's open.** The owner, verbatim: "The before open thing should have been
counted in the pre/post market hours page the spike page is only for predicted stocks expected to spike during the
market hours". So every Spike watch result is measured from D's regular-session open, not J's close: D's high and
close changes are against D's open, and doubled and up 50% are D's high at 2x and 1.5x D's open (the $250,000 floor on
D is unchanged). A D whose open is not a positive number settles `no_price` and is left out of the day's count.

- What changed: each row's result (its column now reads "From the open": Doubled, Up 50%, or its close and high), the
  record (doubled, up 50%+, median close, closed up), each earlier morning's folded line, the up-50% line ("Listed
  stocks that rose 50% or more from the open") and the whole-market doublers line ("Across all cheap stocks, N doubled
  from the open on M mornings"), including which stocks count as doublers and each one's stored high and close.
- Unchanged: the lists, the heat rules, the ranking by the pre-market move, the void rule, and Price now (which already
  shows the change since today's open). Moves before the open are Pre & after hours' to count.
- The stored `spike_watch` rows and `spike_days` counts were recounted from the open once, by the controller (a
  one-off data update, not the pipeline's settle).
- The case that prompted it: TWG, listed Mon 2026-12-07. J (Fri) closed 1.70, D opened 2.825, high 3.38, close 2.23.
  Against J's close the page read "Up 50%, close +31.2%"; from the open it was high +19.6%, close -21.1%.

### Database (migration 0025)

- `spike_watch`, one row per listed stock and day, unique on (day, symbol):
  - identity: id, day (D), symbol, name, on_a, on_f;
  - J's numbers: j_close, j_change, run5_change, volume_x, dollar_volume;
  - heat signs: up20, prior100, run5, volx10;
  - split: split_day, split_ratio, sessions_since_split;
  - float: float_shares, float_source (yahoo | saved | none | unknown), float_value, short_pct;
  - pre-market: premarket_status, premarket_price, premarket_move, premarket_at;
  - settle: d_open, d_high, d_low, d_close, d_dollar, doubled, up50, status (open | settled | void | no_price);
  - created_at.
- `spike_days`, one row per D:
  - day, j_day;
  - counts: priced, heat, on_a, on_f, listed, dropped_split (stocks with heat left off for a split after J);
  - float sources: float_yahoo, float_saved, float_none, float_unknown, float_partial (coverage under 80%);
  - settle: settled_at, priced_d, up50_count, doubled (jsonb: symbol, high and close against J's close, which list;
    from D's open since 2026-12-08, see the addendum above).
- `spike_floats`: symbol (primary key), float_shares, shares_out, market_cap, short_pct, read_on.
- Row-level security and grants as for the +5% tables: the owner reads, the pipeline writes. Rows older than 2 years
  are pruned, as the other lists do.

### Web: its own page (the owner, 2026-12-04: "own page")

- **Page:** "Spike watch" at `/spikes`, in the navigation after +5% Chance (under More on a phone), lucide icon
  `Flame`.
- **Head:**
  - label: "Under $20 · listed before the open";
  - fixed line: "Cheap US stocks whose tradable shares just shrank (a recent reverse split, or a float under 1 million
    shares) and that showed heat yesterday. About 1 in 30 doubles the next day, and the typical one falls. A watch
    list, not picks: nothing is ordered.";
  - a notice when today's list is missing (the check failed, was skipped and why, or isn't stored yet), as +5% Chance
    does (`chanceNotice`).
- **Today's list,** one compact row per stock:
  - symbol (linking to its ticker page) and name;
  - which list it's on: A, F or both;
  - the reasons: yesterday's change, the 5-session change, volume x, the split (sessions ago and ratio) and the float
    (shares, dollar value and source);
  - the 8:20 pre-market move;
  - **Now:** the latest price, its change from J's close and the day's high so far. These are fetched on demand by a
    Refresh button on the page, from Yahoo's chart endpoint, one request per listed stock, as the top bar's Refresh
    does (`web/lib/quotes.ts`; the owner's 2026-10-28 decision: live prices on demand). Blank until refreshed.
  (Superseded 2026-12-05 by the owner: each list is ranked by the pre-market move and shows its top 10; see `2026-12-05-spike-rank-design.md`.)
  Order: stocks on both lists first, then by smallest float value, with stocks without a float last. A note says the
  order is not a ranking. A coverage line under the list: "Float known for N of M stocks with heat (Yahoo X, saved
  Y)", and on a partial morning: "Too few floats this morning: List F is partial and left out of its record."
- **Record since the first list,** settled rows only (void and no-price rows left out):
  - for List A, List F and either: names, mornings, doubled the next day (count and %), up 50% or more, the median next
    close, and the share that closed up;
  - across all cheap stocks: how many doubled, and how many of those were on a list the night before;
  - for List F, how many partial mornings it left out.
  Beside it, the research line: "In the research, about 2 to 3 in 100 of these doubled the next day, and the typical
  one fell about 3%."
- **Earlier lists:** the 5 most recent days, each stock with its result: doubled, up 50%, or its close.
- **Notes (limits):**
  - the float is Yahoo's and can lag a split, and a saved reading up to 30 days old stands in when Yahoo refuses;
  - new listings join only after 25 sessions (EVRL, 8 sessions old on 2026-12-04, could not have been listed);
  - prices are split-adjusted daily bars;
  - the research had no delisted stocks, which flatters it;
  - the Day trade scan skips stocks under $1 and thinly traded ones, so it rarely covers these: on 2026-12-04 it had 2
    of the 48 names on the night's list, so this page does not use it.

## Constraints

- Display only. The stage never fails or degrades the pre-open run and writes only its own tables.
- Public data only, through the pipeline's collectors or an injected fetcher; no secrets in the repo.
- The owner applies the migration and pushes; the work lives on a branch. Web tests run from PowerShell, and the web
  app's Next.js differs from older versions (`web/AGENTS.md`).
- No push alerts or notifications.

## Left to the builder

Module, column and component names; how the page sits within the app's existing glass style; how the record groups on
a phone; and the test layout.

## Calls made without asking (for the owner to check)

1. The name "Spike watch" and the route `/spikes`, after +5% Chance in the menu.
2. Both lists shown together, with a stock on both shown once. Order: both lists first, then smallest float value, with
   a note that it is not a ranking.
3. A Now column with live prices on demand (a Refresh button), instead of breakouts from the Day trade scan. The scan
   covered only 2 of the 48 names on 2026-12-04, and EHGO and SXTC were not among them. The Day trade page is
   unchanged.
4. The $0.20-$20 price band and at least 25 sessions of history, as in the research, so brand-new listings wait 25
   sessions.
5. Float from Yahoo's `floatShares` only, with a saved reading up to 30 days old when Yahoo refuses, and the source
   shown on each row.
6. A morning with floats for under 80% of the stocks with heat is partial: shown, but left out of List F's record.
7. A stock with a split dated after J is left off the list, as +5% Chance does.
8. The 8:20 pre-market move shown but not used to filter or order. (Superseded 2026-12-05 by the owner: each list is ranked by the pre-market move and shows its top 10; see `2026-12-05-spike-rank-design.md`.)
9. Settled the next morning from daily bars, not live.
10. The PC trial's nights are not imported, since they use a different universe and build time. The PC task was
    removed on 2026-12-04 at the owner's request ("I don't want it on pc, it won't be running all the time"); its
    record stays as the trial's.
11. A list once stored for a morning is never replaced or topped up by a re-run.
