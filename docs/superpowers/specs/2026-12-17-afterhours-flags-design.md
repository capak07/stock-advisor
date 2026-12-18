# After-hours flags (design, 2026-12-17)

A live list on the Pre & after hours page that flags a cheap US stock the first time it holds 10% over the 4:00 PM
close, checked every five minutes from the close to 8:00 PM and again from 4:00 to 7:00 AM, with what each flag did
by 9:25 AM counted from the price when the page first showed it. Display only: the rows are sorted by the move over
the close at the flag, biggest first (a sort, not a rank, score or chance), nothing places an order, and a flag is a
rule match, not a recommendation.

Parts marked **Owner** are the owner's decisions and are binding. Parts marked **Designer's call** are mine, each with
its reason, and can be changed before the plan is written.

## Intent and why

The Pre-market movers list counts a stock's move from yesterday's close, but most of that move is gone before any
list can show it. For the 7:00 AM movers #1 on 1,223 past mornings, a median 42% of the move from the close to the
pre-market high happened before the stock's first pre-market trade (news after the close, traded after hours or
jumping at 4:00 AM), 34% between 4:00 and 7:00 AM, and only 17% after the list. In 2025-26 the 7:00 #1 was already
up 50% or more before 4:00 AM on 44% of mornings.

The owner (2026-12-17): "Find the best way to catch most of the move then if not the whole move", then "yes write
the design" for a live after-hours list on the Pre & after hours page.

So the list answers two questions:

1. Which cheap stocks just started moving after the close (or before 7:00 AM), while most of a big move may still be
   ahead?
2. Looking back, what did those stocks do by 9:25 AM, counted from the price when the page first showed them?

## The evidence (past days, not a forecast)

A pre-registered study on a year of Alpaca consolidated (SIP) five-minute bars, 250 nights from 2025-12-11 to
2026-12-09, stocks with a previous close of US$0.20 to US$20, nights with a split between the two sessions dropped.
A "big mover" rose 50% or more from the 4:00 PM close to its pre-market high with at least US$100,000 traded in the
pre-market (8 to 10 a night). "Caught" means flagged with at least half of the move (in log terms) still ahead.

The rule picked on the first half of the year (+10% over the close, US$100,000 traded since the close, 2 of the last
3 bars above, watched from 4:05 PM to 9:25 AM) passed the pre-set check on the second half: caught 50% of big movers
vs 10% for the Pre-market movers page, and 24% of its flags reached +20% from the flag price vs 15%.

The live list cannot use that rule as is (see Constraints: no after-hours volume on Yahoo). The rule chosen below was
then measured on the same data; these are descriptions after the check, not a second pre-registered test:

| Second half of the year, 134 nights | Flags a night | Reached +20% | Reached +50% | Median high | Median 9:25 price |
|---|---|---|---|---|---|
| All flags (the rule below) | 34.2 | 23.5% | 8.9% | +6% | -8% |
| Not thin (US$100,000+ traded by the flag) | 23.5 | 28.4% | 10.3% | +8% | -8% |
| Thin | 10.6 | 12.5% | 5.9% | +1% | -9% |

The list caught 43% of the second half's big movers (41% over the whole year). Over the whole year, flags made from
4:05 to 5:00 PM left a big mover a median 61% of its move, flags from 7:00 to 9:25 AM only 33% (why the list stops at
7:00, below). The 7:00 AM movers #1 was flagged the evening before on 156 of 250 nights, and from that flag price
rose a median +71% to its pre-market high, against +13% from the 7:00 list price. That number is hindsight: the #1
is one of about 15 evening flags, and nothing here says which.

Most flags fade: the typical flag's high is single digits and its 9:25 price is below the flag price.

## Goals, non-goals, anti-goals

**Goals**

- A flag appears on the page within a few minutes of the five-minute bar that met the rule.
- Each row shows when the stock was flagged, the price then, how much it had traded by the flag (or "thin"), its
  price now, and after 9:30 AM what it did by 9:25 counted from the flag price.
- A record over all nights so far, for all flags and for the not-thin ones, and a pre-set check after 20 nights.

**Non-goals**

- No ranking, score or chance. The study tested no order; rows were listed by flag time until the owner chose a sort
  by the move at the flag (2026-12-17, below).
- No flags from 8:00 PM to 4:00 AM. Yahoo has no trades then, and Alpaca's overnight bars are 15 minutes delayed.
- No alerts (email or phone) in this design. They can be a later change once the list has a record.
- No backfill of nights before the first live build.
- No change to any other list, model or page.

**Anti-goals** (a failure even if it works)

- A result counted from a price the page never showed. Results start from the price at the build that first listed
  the stock, never from an earlier bar found late.
- A result counted from yesterday's close. The close is shown for reference only.
- Hiding thin flags. They are marked, not removed: a thin flag can still run.
- Coming back as the lists the owner removed on 2026-12-09 ("moves already happening, untested"). The difference is
  stated on the card: this rule was tested on a year of nights, it flags the first moment a stock qualifies, and its
  record counts from the flag price.

## Constraints

- **Yahoo gives no extended-hours volume.** Yahoo is the app's live source for after-hours and pre-market prices
  (`advisor/extended/scan.py`), but every extended-hours bar comes back with volume 0, from the spark and the chart
  endpoints alike (checked again 2026-12-17 on OPTT, EUDA, SKIL and TSLA). So the tested US$100,000 rule cannot be
  read from Yahoo.
- **Alpaca's free plan serves consolidated bars 15 minutes late** (a request whose end is less than about 15 minutes
  ago is refused). The app already uses it for overnight highs (`advisor/extended/overnight.py`), with
  `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY` set as GitHub secrets.
- **GitHub's own schedules arrive hours late here**, so the job is started by pg_cron calling GitHub's dispatch API,
  as the Pre-market movers job is (`supabase/manual/movers_dispatch_cron.sql`). A full scan of the 5,584-stock
  universe takes about two minutes (the movers' five-minute builds, 2026-12-17), so a five-minute cadence fits.
- The repo is public: no keys, no machine paths, no account details in code, docs or commits.
- The owner applies migrations and pastes the cron SQL; the owner pushes.

## Approaches

**List window (Owner, 2026-12-17: "Evening + 4-7 AM").** Three windows were measured (second half of the year, the
tested rule):

| Window | Flags a night | Caught | Reached +20% |
|---|---|---|---|
| Evening only, 4:05-8:00 PM | 16.5 | 28% | 30% |
| **Evening + 4:00-7:00 AM (chosen)** | 26.2 | 41% | 28% |
| Through 9:25 AM, as tested | 38.5 | 50% | 24% |

Evening + 4:00-7:00 AM keeps most of the catch and stops when the Pre-market movers page starts at 7:00, so the two
do not repeat each other; flags after 7:00 had little of the move left.

**Volume (Owner, 2026-12-17: "B: Yahoo + Alpaca thin mark").** Three ways were measured (second half, chosen window):

| | Flags a night | Caught | Reached +20% | When a flag shows |
|---|---|---|---|---|
| A. Yahoo only, no dollar floor (5+ traded bars since the close) | 34 | 43% | 24% | minutes after its bar |
| **B. A, plus Alpaca's delayed dollars marking flags under US$100,000 "thin" (chosen)** | 34 (23.5 not thin) | 43% | 24% (28% not thin) | minutes; the mark ~16-20 minutes later |
| C. Alpaca only, the exact tested rule | 26 | 33% | 26% | 15-20 minutes after its bar |

B is as fast as A, and the mark separates the flags that did worse.

**Plumbing (Designer's call): one short GitHub run every five minutes,** each starting fresh, as the movers job does.
A missed run only delays a flag by five minutes, and the record cannot be flattered by it (results start at the
listing build). A single long-running loop was rejected: one crash would lose the rest of the evening.

## The rule (Owner: the tested shape; Designer's call: the exact live form)

A **night** is a US trading session T and the next session D. Its **base** is T's regular close, Yahoo's
`meta.regularMarketPrice` used only when its date is T (the movers' base, `traded_reading`). Band: base US$0.20 to
US$20 (`PRICE_MIN`, `PRICE_MAX`).

The **window bars** are the five-minute bars with a trade, on the five-minute grid and complete at the build's
cutoff, that start in T's after hours (T's close, 4:00 PM or 1:00 PM on an early close, to 8:00 PM) or in D's
pre-market from 4:00 AM, in time order across both sessions. The last window bar is D's 6:55 AM bar (it ends at
7:00).

**The latest trade (added 2026-12-18, after the first live night).** Yahoo carries a stock's latest trade as the
answer's last entry, stamped with the trade's own time, and puts that trade's bar on the five-minute grid only once
a newer trade arrives or some minutes later. Read from the grid alone, a quiet stock was listed 10 to 16 minutes
after its met bar (one stock 8 hours, at the next 4:00 AM). So once the bar that holds the latest trade has ended,
that trade counts as the bar's close; where the grid has the bar, the grid's value is used. A bar still forming at
the cutoff is not read, as before.

A stock **meets the rule at bar k** when all hold:

- bar k's close is at least 1.10 times the base (with the existing `TOLERANCE`);
- at least 2 of the last 3 window bars up to and including k closed at least 1.10 times the base;
- k is at least the 5th window bar with a trade (the stand-in for the tested dollar floor; one traded bar can be a
  stray print).

The first bar that meets the rule is the stock's **met bar** (its end `met_at`, its close `met_price`). A stock is
flagged once per night and stays on the night's list whatever it does next.

**Listing.** A build lists every in-band stock whose met bar is complete at its cutoff and that is not listed yet.
The row's `listed_at` is the build's cutoff and its `listed_price` is the stock's last traded close at that cutoff.
On a build that runs on time these are the met bar's end and close; after a missed build they are later, and the
results count from `listed_price` (the anti-goal above). Both are stored.

**Splits** (Designer's call, the movers' guard in `advisor/movers/job.py`): each build asks the split check for the
stocks it would list. A stock with a split dated after T and on or before D is not listed, because D's pre-market
bars are then on another basis and a reverse split looks like a huge move. So is one up `MOVE_CHECK` (+300%) or more
that the check did not answer for; a later build lists it once the check answers. The night row counts the stocks
dropped. A flag whose split only shows up later is void at the settle: shown as "split, not counted", never
counted.

**Early closes** (Designer's call): on an early close the window opens at the close (1:00 PM), but the builds still
start with the 4:05 PM schedule. That is two or three days a year, not worth dated cron lines. A stock that met the
rule between 1:00 and 4:00 PM is listed by the first build with that build's time and price, so its results count
from there. The next early close is Thu 2026-12-24.

## The thin mark (Owner: B; Designer's call: the exact form)

`dollars_by_flag` is the sum of close times volume of the stock's Alpaca consolidated five-minute bars that start in
the window (T's close to 8:00 PM, then D's 4:00 AM on) up to and including the met bar, as the study summed them
(the first bar can hold the closing auction's print; the study counted it the same way). It is asked once `met_at`
is at least 16 minutes in the past, by each build until it is stored, and is then fixed.

A row is **thin** when `dollars_by_flag` is under US$100,000; until it is stored the row says "checking"; without
Alpaca's keys every row says "not checked" and the job's summary says so. The mark counts only what traded by the
flag, so the record's thin and not-thin groups use nothing a viewer could not have known at the flag.

## Results and settle (Designer's call: the study's measures)

From 9:50 AM on D (Alpaca serves D's 9:25 bar from about 9:45), each open row of night T gets, from Alpaca's
consolidated five-minute bars:

- `high`: the highest five-minute high on the bars from the one in progress at the listing build's cutoff through D's
  9:25 bar (on a build that runs on time, the bar right after the met bar, as in the study), a bar's
  high counted as its close when it is more than twice both its close and the previous bar's close (the study's
  bad-print guard); `high_change` = high / `listed_price` - 1, and the bar's end `high_at`;
- `end_925`: the close of the last bar at or before D's 9:25 bar; `end_change` = end_925 / `listed_price` - 1.

A row with no bar after its listing through 9:25 keeps `high` = `listed_price` and `end_925` = its last close. A row
still open `GIVE_UP` (5) sessions after D is `no_price`: shown, never counted. A night is settled once none of its
rows is open. Alpaca's bars are used, not Yahoo's, so the live record measures what the study measured; without
Alpaca's keys rows stay open (until `no_price`) and the summary says so. A failed request leaves its rows open for
the next run.

`sip_listed_price` (Designer's call, a cross-check only): Alpaca's close of the last bar complete at the listing
cutoff, read with the dollars. Results still count from `listed_price`, the price the page showed, but Yahoo's
after-hours bars and the consolidated ones can differ for thin stocks, and the study used consolidated bars for both
ends. The 20-night check says how often the two prices differ by more than 2%.

**What the record counts** (Designer's call): settled rows only (not void, not `no_price`). "All flags" includes rows
whose dollars were never read; the thin and not-thin lines count only rows with `dollars_by_flag` stored. A night
counts toward the 20-night check when its first build was at or before 4:35 PM and it is settled; a night that
started later, such as a first live night that begins at 6 PM, is shown but not counted.

## The page (Designer's call, within the existing card style)

The card goes first on Pre & after hours, above the After-hours forecast: it is the part that changes every five
minutes. The page's line becomes "A live after-hours list and two forecasts: ...".

```
After-hours flags                                        Night of Thu Dec 17 · last check 6:41 PM · 23 flags
Cheap US stocks that held +10% over the 4 PM close, flagged the first five-minute bar they did (4:05-8:00 PM,
then 4:00-7:00 AM). Tested on a year of nights. Results count from the flag price. Sorted by how far each stock was
up over the close when flagged, biggest first: a sort, not a chance.

Stock          Up at flag  Flagged    Flag price   Traded by flag     Price now           Result (after 9:30 AM)
OPTT  Ocean…   +14%        4:35 PM    $1.42        $310K              $1.61  +13%         —
EFGH  Efg…     +12%        6:40 PM    $3.10        checking           $3.12   +1%         —
ABCD  Abc…     +11%        5:10 PM    $0.88        thin · $42K        $0.85   -3%         —

Record (since <first night>, N nights): all flags  +20% x of y · +50% … · median high … · median 9:25 …
                                 not thin   +20% …                 thin   +20% …
Check after 20 nights: …
Earlier nights ▸                                                                      Notes ▸
```

- Rows sorted by the move over the close at the flag ("Up at flag", its own column after the stock), biggest first;
  a tie by the newer flag, then the symbol. Thin rows are dimmed and say "thin", never hidden.
- Owner, 2026-12-17: sort by the move over the close at the flag, biggest first. A pre-registered order study's
  pre-set pick (low price and not thin) failed (28.9% against 20.2% reaching +20%, 40% needed); the move at the flag
  was a descriptive near miss (about 4 in 10 against under 2 in 10, with a lower 9:25 AM price), so it is shown as a
  sort and its own column, with no rank, score, chance or pill.
- Price now: the existing live fetch for these stocks (`lib/extended-now.ts`), every minute while the window is open
  and until 9:30 AM, change shown from the flag price. It asks for at most `NOW_MAX` (60) stocks, the first as shown
  (biggest move at the flag first); on a busier night the rows after them show no live price. An open page adds up to
  60 Yahoo requests a minute, as the forecast cards already do.
- After the settle the Result column reads "High +X% · 9:25 -Y%" with the flag price and time under it, as the
  forecast cards do; void rows say "split, not counted".
- The card shows the latest night with a build: tonight's from the first build, last night's (with results) during
  the day.
- While the page is open in the window, the card re-reads the stored list each minute so new flags appear without a
  reload.
- The card is left out while its tables are missing (migration not applied), like the other two cards; any other
  error shows in its own banner and the other cards still show.

## Data (migration 0035)

Two tables, owner-readable like the other Pre & after hours tables:

- the night: night (T) as key, D, the close time used, number of builds, first and last cutoff, the latest build's
  universe / answered / in-band / flagged counts and a partial mark (fewer answered than `PARTIAL_BELOW`), whether
  Alpaca was available, settled_at;
- the flag: night and symbol as key, name, base, `met_at`, `met_price`, `listed_at`, `listed_price`, `sip_listed_price`,
  move at listing, window bars by the met bar, `dollars_by_flag` and when it was read, status (open, settled, void,
  no_price), `high`, `high_at`, `high_change`, `end_925`, `end_change`, settled_at.

Exact column names, types and indexes are the builder's, following `0030_premarket_movers.sql`.

## The job and its schedule

`python -m advisor.<package>.job` (the package name is the builder's), one JSON summary line, exit codes as the movers
job (0 when nothing is due, when it built or settled, and while the tables are missing; 1 on a failed scan). Each run,
in this order:

1. settle every night whose D is past 9:50 AM New York time (Alpaca);
2. fill `dollars_by_flag` for rows whose `met_at` is at least 16 minutes past (Alpaca);
3. if the window is open (from T's close plus 5 minutes to 8:10 PM, or 4:00 to 7:10 AM on D), scan the US universe
   (`repo.daytrade_listings`) with the existing Yahoo spark pass (`yahoo_scan`, two days, pre- and post-market bars),
   find met bars, store new flags and update the night row, in one transaction.

A scan with fewer answered than `FAILED_BELOW` writes nothing (a later run tries again); a scan that ends after the
window still stores the flags whose met bar was inside it. No build on a day without a session.

`.github/workflows/afterhours-flags.yml`: dispatch only, its own concurrency group, no cancel-in-progress, secrets
`DATABASE_URL`, `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY`.

`supabase/manual/afterhours_flags_dispatch_cron.sql` (the owner pastes it, like the movers file): starts at minute
1, 6, 11, ... past each hour that covers 4:00-8:10 PM and 4:00-7:10 AM New York time in both DST offsets, plus a
settle start at 9:51 AM and a retry at 10:51 AM. The job judges every start on New York time, so a start an hour off
does nothing. That is about 100 starts a day, half of them idle; the repo is public, so the runs cost nothing.

**Yahoo load (Designer's note).** About 87 full scans a day of about 280 spark requests each. If Yahoo starts refusing
(the scan's existing stop after 10 failures in a row), the first remedy is to scan only the night's in-band symbols
after the first build of the night; the builder may do that from the start.

## Checks

- **Before the push:** a replay of one past night from stored Yahoo-shaped bars gives the flags the rule says; a
  missed build lists a stock with a later `listed_at` and price; a split dated D keeps a stock off the list, and one
  found only at the settle voids it; on an early close a 1:30 PM met bar is listed by the 4:05 PM build at that
  build's price.
- **First live night:** the GitHub keys return `feed=sip` bars (the overnight code only asks `feed=boats`; the study
  used the same free plan's consolidated bars); builds every five minutes from 4:05 PM; flags appear one to four
  minutes after their bar's
  end; `dollars_by_flag` filled 16 to 25 minutes after `met_at`; the 9:51 AM run settles the night; every row's
  `listed_at` minus `met_at` is under ten minutes.
- **After 20 nights (pre-set):** the not-thin flags' share reaching +20% from the flag price is at least 20% (the study
  had 28.4% on the second half and 26.1% over the year), and higher than the thin flags'. If not, the card says so and
  the list is reviewed with the owner. The check also reports how often `listed_price` and `sip_listed_price` differ
  by more than 2%. Past days, not a forecast.

## Left to the builder

Package, module and column names; how the rule's reading reuses `advisor/extended/scan.py` and
`advisor/movers/rule.py`; how Alpaca requests are batched (the overnight module's pattern); the card's components and
tests; the e2e stub's after-hours answers; whether later scans of a night ask only the in-band symbols.
