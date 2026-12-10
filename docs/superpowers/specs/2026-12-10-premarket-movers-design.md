# Pre-market movers (design, 2026-12-10)

A new page that lists the cheap US stocks already up 10% or more before the open, built five times each trading
morning, with a record of what each stock did that day. Display only: nothing is ordered.

Parts marked **Owner** are the owner's decisions and are binding. Parts marked **Designer's call** are mine, each with
its reason. They can be changed before the plan is written.

## Intent and why

On Thursday 2026-12-10, CNEY went from $0.37 at 6:55 AM New York time to $0.95 by 7:15 AM, and traded about $1.20 to
$1.58 in the regular session. No news was found. It was on none of the app's lists. Every list needs at least $250,000
traded on the PREVIOUS session, and CNEY traded only about $60,000 on Dec 9.

The owner (2026-12-10): "bring back the movers list for pre-market into a new page and keep a record".

So the page answers two questions:

1. Which cheap stocks are moving right now in the pre-market, whatever they traded yesterday?
2. Looking back, what did those stocks do in the regular session, counted from the price when the page first showed
   them?

## Goals, non-goals, anti-goals

**Goals**

- Five lists each US trading morning, at 7:00, 7:30, 8:00, 8:30 and 9:00 AM New York time. Each arrives a few minutes
  after its time.
- A stock gets on a list by TODAY's pre-market trading. Yesterday's dollar volume is shown but is not a rule.
- The page shows the newest list and, for each stock, when it first appeared that morning and its price then.
- A record: for every stock listed, did the day's regular-session high reach +30% or +50% over its first-listed
  price, and where did it close.
- CNEY on 2026-12-10 must be listed by the 7:30 list. The check below shows it is.

**Non-goals**

- No after-hours movers list. The owner asked for the pre-market only.
- No backfill of mornings before the first live build.
- No alerts, orders or position sizes.
- No pre-market volume. Yahoo does not give it (see Constraints).
- No change to the Pre & after hours page or its two forecast cards.

**Anti-goals**

- No prediction, no likely high, no chance, no buy or sell wording. The page lists rule matches. It says so, and it
  says nothing is ordered.
- No tuning of the rule on results. The numbers below set list sizes only. The live record will show how the stocks do.
- Ideas already tested and failed are not brought back here: a likely high for the old movers lists, and the 7 AM
  re-rank of the pre-market forecast.
- A record that flatters itself. Every stock is counted from the price at the time the page first showed it, never
  from an earlier or lower price.

## Constraints

- **Yahoo has no pre-market volume.** Every pre-market bar has volume 0, on 1-minute and 5-minute bars, for AAPL too.
  The quote has no pre-market volume field either (checked live 2026-12-10). So "is it really trading" can only be
  read from which 5-minute bars have a trade.
- **Free data only.** Yahoo's public endpoints, as the old job uses. No new paid source.
- **The base is lost at the open.** From 9:30 AM Yahoo's quote moves to today's session, so yesterday's close can no
  longer be read from it. A scan must end before 9:30.
- **No recurring job on the owner's PC.** It is not always on. Builds run on GitHub Actions.
- **GitHub's own schedules start hours late** for this repo. On-time starts come from pg_cron in Supabase calling
  GitHub's dispatch API, as the other jobs do.
- **The owner applies migrations** and pastes the pg_cron file. Until then the job must skip quietly.
- **Display only.** Nothing in the app places an order.
- **The repo is public.** No account details, emails, tokens or machine paths in it.

## Approaches considered

1. **New tables and a new job that reuses the old scan code (Owner's pick).** Two new tables in migration 0030. The
   old `extended_days` and `extended_watch` stay untouched. The new job imports the old job's Yahoo scan, reading,
   split check and settle maths.
2. **Reuse the old tables.** Add new session values for the five builds. Rejected by the owner. It would also mix two
   rules in one record (the old lists had the $250,000 floor), need the old tables' checks and keys changed, and keep
   one row per stock per build when the page needs one row per stock per day.
3. **A live scan from the page.** No storage, so no record and no "first appeared". It would also mean about 280
   Yahoo requests each time the page opens. Not considered further.

## The decided parts

### Who is listed (Owner)

- A stock qualifies on today's pre-market trading, whatever it traded yesterday.
- It must be up 10% or more over the previous regular close.
- It must have traded in most of the recent pre-market 5-minute bars. The exact numbers are my call (below).
- **No dollar floor.** Thin stocks can slip in. The owner accepted that; the record will show how they do.
- The universe is the same active US stock list the old job asks (about 5,600 stocks): the `symbols` table through
  `repo.daytrade_listings`, active US stocks only. Checked 2026-12-10 (read-only): it held 5,588 active US stocks,
  the same count as the local check's list, and CNEY was in it. A stock listed for the first time that morning is
  missing until the `run` workflow refreshes `symbols`; that is accepted (rare, and the old list had the same gap).

### How often (Owner)

- Five builds each trading morning: 7:00, 7:30, 8:00, 8:30 and 9:00 AM New York time.
- The page shows the newest list. For each stock it shows when it first appeared.

### Storage (Owner)

- New tables just for this page, in one new migration, 0030. The owner applies it.
- One table has a row per build. The other has one row per stock per day: when it first appeared, its price then, and
  the day's result.
- The old job's scan code is reused where it fits.

### The record (proposed to the owner, not objected to)

- Each stock is measured from its price when it first made the list.
- Did the regular-session high that day reach +30% or +50% over that price?
- Where did it close, as a change from that price?
- This is how the old list settled (`up30`, `up50`, `high_change`, `close_change`).

## The local check (2026-12-10)

A one-off check with public Yahoo data, run locally. No database was used. Its scripts are not in the repo.

- **Data:** one polite pass of Yahoo's spark endpoint, 5 days of 5-minute closes with pre-market bars, for 5,588 US
  stocks (today's Nasdaq Trader lists through the app's own filter). 280 requests with pauses; none failed. Then
  daily bars and split events for the 187 stocks anywhere near the rule.
- **Replay:** the four mornings Dec 7, 8, 9 and 10, at cutoffs of exactly 7:00, 7:30, 8:00, 8:30 and 9:00. The base
  is the official close of the session before. About 5,400 stocks had a base each morning.

**List sizes with the rule chosen below** (5 of the last 6 bars traded). Each cell is "listed (first time on a list)".

| Morning | 7:00 | 7:30 | 8:00 | 8:30 | 9:00 | Stocks that morning | Of them under $250K the day before |
|---|---|---|---|---|---|---|---|
| Mon Dec 7 | 6 (6) | 12 (7) | 11 (2) | 11 (0) | 14 (4) | 19 | 7 |
| Tue Dec 8 | 10 (10) | 14 (5) | 16 (2) | 14 (0) | 17 (4) | 21 | 8 |
| Wed Dec 9 | 10 (10) | 11 (2) | 11 (2) | 11 (2) | 12 (2) | 18 | 5 |
| Thu Dec 10 | 6 (6) | 8 (2) | 12 (5) | 12 (2) | 13 (2) | 17 | 4 |

- The largest list was 17 stocks. The cap of 30 was never reached.
- One stock was dropped for a split dated that morning (Dec 7, the 8:30 list). No stock was up 300% or more.
- The last column is the stocks the old $250,000 floor would have hidden: 24 of 75 over the four mornings. CNEY is
  one. TOPP on Dec 9 is another (up 38% at 7:00 after about $62,000 the day before).

**How strict should "most of the recent bars" be?** Stocks listed per morning, Dec 7 to 10:

| Rule (bars with a trade, of the last 6) | Dec 7 | Dec 8 | Dec 9 | Dec 10 |
|---|---|---|---|---|
| 3 of 6 | 24 | 29 | 23 | 20 |
| 4 of 6 | 19 | 24 | 23 | 19 |
| **5 of 6 (chosen)** | 19 | 21 | 18 | 17 |
| 6 of 6 | 14 | 20 | 15 | 15 |

- 6 of 6 lists 11 fewer stocks than 5 of 6 over the four mornings, and first lists 3 others at a later build.
- 4 of 6 lists 10 more stocks, and first lists 5 others at an earlier build.
- The old rule (3 traded bars at any time since 4:00 AM), without its dollar floor, would list about 26 to 37 stocks a
  morning.

**CNEY on 2026-12-10**

- Dec 9 close: $0.3124. About $63,000 traded that day.
- Its first pre-market trade was in the 6:55 bar. Every 5-minute bar after it had a trade.
- **7:00 list: not listed.** Only one bar had traded (up 19.5%). No sensible activity rule lists a stock on one bar.
- **7:30 list: listed.** 6 of the last 6 bars traded, 7 in all. Price $0.7751 at 7:30, up 148%. It qualifies under
  every rule in the table above.
- It stays listed at 8:00, 8:30 and 9:00.

**A first look at results (not a test).** Three settled mornings, Dec 7 to 9, 58 stocks, each from its first-listed
price to Yahoo's daily high and close: 9 reached +30% (16%), 4 reached +50%, 13 closed above their first-listed price,
and the median close was 11% below it. The 20 thin stocks: 4 reached +30%, median close 9% below. This is three days and
today's stock list. It is here so nobody expects the record to look good. No choice in this design rests on it.

## My calls

### 1. The activity rule: a trade in at least 5 of the last 6 five-minute bars (Designer's call)

- "The last 6 bars" are the six 5-minute bars most recently complete at the build's cutoff. At an on-time 7:30 build
  they are the bars from 7:00 to 7:25.
- At least 5 of them must have a trade.
- *Reason:* it is the owner's "6 of the last 6" with one empty bar allowed. A thin stock that is really running often
  skips a bar. And a move that starts up to five minutes after one build still makes the next build. Under 6 of 6, had
  CNEY's first trade come at 7:05 it would have waited for the 8:00 list.

### 2. The other rule parts stay as the old list had them (Designer's call)

- **Move:** the last traded bar's close is at least 10% over the previous regular close (`MOVE_MIN` 0.10).
- **Confirm:** at least 2 of the last 3 traded bars closed at least 10% up. *Reason:* one stray print cannot list a
  stock. This guard came from a review finding on the old list.
- **Split guards:** a stock with a split dated after the previous session, up to today, is dropped. A move of +300%
  or more is listed only when the split check answered for that stock. *Reason:* a reverse split on the listing
  morning looks like a huge move and may not be in Yahoo's events yet.
- **Price band:** the previous close is $0.20 to $20. *Reason:* this is the app's cheap-stock band (Spike watch's). In
  the check, 0 to 6 stocks above $20 would have matched per build (earnings gaps on bigger names), and 0 to 2 under
  $0.20.
- **Base:** Yahoo's quote, used only when its date is the previous session. A stock that did not trade yesterday has
  no base and is not listed. *Reason:* it lists nothing rather than a false move.
- **No dollar floor** (Owner). Yesterday's dollar volume is stored and shown, so a thin stock is plain to see.

### 3. Cap and order: the top 30 by move (Designer's call)

- Each build keeps the 30 biggest moves, biggest first, ties by symbol A to Z.
- *Reason:* the check never came near 30, so on a normal morning nothing is cut. The cap only bounds a wild morning.
  Ordering by move is the old list's order and makes no claim about what comes next.

### 4. The cutoff is when the scan starts, not the build's clock time (Designer's call)

- Each build belongs to a slot: 7:00, 7:30, 8:00, 8:30 or 9:00.
- A slot is open from its time until the next slot's time. The 9:00 slot is open until 9:15.
- A run builds the open slot if it is not stored yet. Its prices are the last trades in bars complete when its scan
  starts. The page shows that time ("as of 7:01 AM").
- *Reason:* a build that starts late then shows fresh prices, and a stock's first-listed price is a price from the
  minute the page first had it. The record stays honest.
- A scan takes a few minutes (the check's own pass took about four). So a list is on the page about five minutes after
  its slot time.

### 5. Late and missed builds (Designer's call)

- **Late:** a run that starts late in its slot still builds that slot, with its real "as of" time.
- **Missed:** a slot with no build by the next slot's time is never built later. *Reason:* building it afterwards from
  old bars would give stocks a first-listed price the page never showed at that time.
- **The page says which builds ran**, for example "4 of 5 lists so far" and "The 8:00 list was not built."
- **Stored once:** a slot already stored is never rebuilt. An extra start does nothing.
- **Too close to the open:** no build starts from 9:15. A scan that ends at or after 9:30 writes nothing and fails,
  as the old job does.
- **Yahoo trouble:** fewer than 20% of stocks answered: nothing is written and the run fails. Fewer than 80%: the
  list is stored and marked partial, and the page says so. These are the old job's limits.
- **Before migration 0030:** the job exits 0 and says it skipped. The page says the lists are not set up yet.
- **No retry dispatch inside a slot** (scheduling only, no job rule). A failed build stores nothing, so an extra or
  manual start while its slot is still open builds it as usual; there is no failed-attempt marker. Otherwise the
  next build is at most 30 minutes away. *(Controller's call after the builder check: simplest, and a manual
  re-run can recover a slot.)*

### 6. "First appeared" (Designer's call)

- A stock's row for the day is written the first time it is on a build's list. It keeps that build's slot, rank,
  price, price time and move for good.
- Later builds update only its newest slot, rank, price and move, and add the slot to its list of builds.
- **Dropped off and came back:** it keeps its first time and first price. *Reason:* the record must count from the
  first moment the page showed it. The list of builds shows the gap.
- A stock that matched the rule but ranked below 30 has not appeared. Its first appearance is the first build that
  lists it.

### 7. Stocks no longer on the newest list (Designer's call)

- They stay on the page for the day, in a quieter group under the newest list: "No longer listed".
- Each shows when it first appeared, the last list it was on, its price now and, later, its result.
- *Reason:* the owner asked to keep a record. After the open the page should show the whole morning, not only the
  9:00 list. A stock that fell back under +10% is part of the story.

### 8. When the day settles (Designer's call)

- **When:** from 30 minutes after the regular close (4:30 PM; 1:30 PM on an early-close day). An evening start at
  4:35 PM New York time does it. Every morning run also settles first, as a backstop.
- **How:** as the old job. Yahoo's daily bar for the day gives the regular session's open, high, low and close.
  From the first-listed price: `high_change`, `close_change`, `up30` (high at least 1.30 times), `up50` (1.50 times).
- **Statuses:** `settled`; `void` when a split is dated after the previous session (the daily bar is then adjusted
  and the first price is not); `no_price` when the stock has no daily bar for that day, decided once a later bar exists
  or five sessions have passed.
- A morning is settled once none of its stocks is open.
- *Reason:* the owner sees results the same evening, with no extra job on the PC.

### 9. The record's layout (Designer's call)

A small table, like the other pages' records.

- **Rows:**
  - All listed stocks.
  - Traded under US$250,000 the day before.
  - Traded US$250,000 or more the day before.
  - Top stock: rank 1 on each morning's first list that has a stock.
- **Columns:** Mornings, Stocks, Up 30%+, Up 50%+, Median close, Closed up.
- **Label:** "since" and the first morning stored, read from the data. For example "since Dec 14".
- **Line under it:** "Counted from each stock's price when it first made the list to that day's regular-session high
  and close. A stock counts once a morning."
- Only settled stocks of settled mornings count. Void and no-price stocks are left out.
- *Reasons:* the two middle rows answer the owner's open question directly: how do the thin stocks do. The Top stock
  row is picked at the first list, so it does not look ahead. (Picking the top stock at 9:00 and counting from its
  7:00 price would.)
- Not in the first version: rows by the build a stock first appeared on. The data is stored, so they can be added.

### 10. Where the page sits and its name (Designer's call)

- **Name:** "Pre-market movers". **Route:** `/movers`.
- **Nav:** right after "Pre & after hours", in the same More group. Not a phone tab.
- **No link from Pre & after hours.** That page is not touched at all. The two sit next to each other in the nav.
- *Reason:* it is the owner's wording, and it keeps "moves already happening" apart from the two forecasts.

### 11. The page (Designer's call)

It matches the look of Pre & after hours and Spike watch: the same cold, dark, low-colour cards, tables and folds
(`.ch-*`, `.sw-*`). No new colours.

**Head**

- Label: "Under $20 · up 10% or more before the open".
- Title: "Pre-market movers".
- Line: "US stocks trading 10% or more above yesterday's close before the open, whatever they traded yesterday.
  Listed at 7:00, 7:30, 8:00, 8:30 and 9:00 AM New York time. Rule matches, not picks; nothing is ordered."

**The morning's card**

- Heading: "Thursday, Dec 10 · 8:30 AM list".
- Right side: "12 listed · as of 8:31 AM · 4 of 5 lists so far", and Refresh.
- A small line of the five builds, each with its count: "7:00 · 6", "7:30 · 8 (2 new)", and "not built" for a missed
  one.
- Table columns: #, Stock, First listed, Move, Price now, Result.
  - **Stock:** symbol and name. Under it, muted: "Close US$0.31 · US$63K traded yesterday · 6 of the last 6 bars
    traded".
  - **First listed:** "7:30 AM list", with "US$0.78 · +148%" under it.
  - **Move:** the move on the newest list, with its price and bar time under it.
  - **Price now:** the latest trade, with its change since first listed. The same live-price parts as the forecast
    cards.
  - **Result:** "Up 50%" or "Up 30%" with "close ±x%" under it; otherwise "close ±x%" with "high +x%" under it; or
    "Not settled yet", "No price", "Void: split".
- Under the table: the "No longer listed" group (call 7), then one foot line with the counts ("Yahoo answered for X of
  U stocks", "M dropped for a split", and the partial warning when it applies).

**Record** (call 9).

**Earlier mornings**

- The 6 before the newest, each folded. Summary: the day, "n stocks", "a up 30%+ · b up 50%+", "median close ±x%",
  or "Not settled yet".

**Notes, folded**

1. What is listed, and when.
2. The price is Yahoo's last 5-minute bar. Yahoo can be a little late.
3. Yahoo has no pre-market volume. Bars with a trade stand in for it.
4. There is no dollar floor. Some stocks are very thin: the price shown may be hard to get, and spreads can be wide.
5. Results run from the first-listed price to the regular session's high and close.
6. Display only. Not a forecast. Nothing is ordered.

**Empty states**

- Before the first list of a morning, the card shows the last morning, as stored.
- Before any list at all: "The first list comes at 7:00 AM New York time on the next trading day."

### 12. Scheduling (Designer's call)

- **A new workflow** for this job only, started by `workflow_dispatch`. No `schedule` trigger. *Reason:* GitHub's own
  schedules arrive hours late here, and a late pre-market build is no use. The day trade workflow does the same.
- **A new pg_cron file** under `supabase/manual/`, pasted once by the owner. Same pattern and same Vault token as the
  other dispatch files.
  - Builds: one minute past each slot, so the bar ending on the slot time is closed. pg_cron runs in UTC, so each
    time is scheduled for both DST offsets.
  - Settle: 4:35 PM New York time, both offsets, with a later retry.
- **The job works in New York time** and decides for itself what is due. A start in the wrong hour (the other DST
  offset), on a holiday, or outside 7:00 to 9:15 builds nothing and exits 0.
- **One run at a time** (a concurrency group, `cancel-in-progress: false`). GitHub keeps only one pending run, so
  a newer pending start can replace an older one; correctness rests on the job's own "what is due" check, not on
  the workflow.
- **It does not ride on the existing `extended` workflow.** *Reason:* that workflow's two forecast jobs would then
  start five more times each morning for nothing.

### 13. Yahoo load (Designer's call)

- Each build is one spark pass: about 280 requests, with the old client's pauses. Five builds are about 1,400 requests
  a morning. The old pre-market list did 280.
- *Reason for accepting it:* any stock can start moving between builds, so each build must ask every stock. The old
  client already backs off on a refusal and stops after 10 failed requests in a row.

### 14. Tables (Designer's call on the shape; names can change in the plan)

Migration `0030_premarket_movers.sql`. RLS, policies and grants copy 0026: `owner_read` for `authenticated` through
`public.is_owner()`, `pipeline_write` for `pipeline_rw`, and select, insert, update and delete granted to
`pipeline_rw`.

```sql
create table premarket_mover_builds (
  day date not null,               -- the session day, New York
  slot text not null check (slot in ('07:00', '07:30', '08:00', '08:30', '09:00')),
  base_day date not null,          -- the session before: moves are measured from its close
  cutoff timestamptz not null,     -- when the scan started: prices are the last trades by then
  universe int not null,           -- active US stocks asked
  answered int not null,           -- of those, answered with a close on base_day
  matched int not null,            -- passed the rule, before the split drop and the cap
  dropped_split int not null default 0,
  listed int not null,             -- on this build's list (at most 30)
  first_time int not null,         -- of those, first listed on this build
  partial boolean not null default false,
  settled_at timestamptz,          -- set on all the day's builds once none of the day's stocks is open
  created_at timestamptz not null default now(),
  primary key (day, slot)
);

create table premarket_movers (
  id bigint generated always as identity primary key,
  day date not null,
  symbol text not null,
  name text,
  base_close numeric not null,     -- the previous regular close
  base_dollar numeric,             -- US$ traded on base_day: shown, never a rule
  first_slot text not null,        -- the build that first listed it; never changed
  first_rank int not null check (first_rank between 1 and 30),
  first_price numeric not null,    -- the record counts from this
  first_price_at timestamptz not null,
  first_move numeric not null,     -- fraction: 1.48 is +148%
  last_slot text not null,         -- the newest build that listed it
  last_rank int not null check (last_rank between 1 and 30),
  last_price numeric not null,
  last_price_at timestamptz not null,
  last_move numeric not null,
  last_active int not null,        -- of the last 6 five-minute bars at that build, how many had a trade
  slots text[] not null,           -- every build that listed it, in order
  r_open numeric, r_high numeric, r_low numeric, r_close numeric,
  high_change numeric,             -- fraction: the regular session's high over first_price, minus one
  close_change numeric,
  up30 boolean,
  up50 boolean,
  status text not null default 'open' check (status in ('open', 'settled', 'void', 'no_price')),
  created_at timestamptz not null default now(),
  unique (day, symbol),
  foreign key (day, first_slot) references premarket_mover_builds (day, slot) on delete cascade
);
```

- A build is stored in one transaction: its build row, then its stocks (new rows, or the "last" fields of rows
  already there).
- The page's newest list is the rows whose `last_slot` is the newest build, by `last_rank`. The rest of the day's
  rows are "No longer listed".

## What is left to the plan

- Module, function and file names, and the test layout.
- How the old scan's reading carries "how many of the last 6 bars traded". It must leave the old job and its tests
  unchanged.
- The store functions and the exact SQL of the upsert.
- The workflow file, the pg_cron file's exact lines for both DST offsets, and the job's summary line and exit codes.
- The web parts: data loader, components, how much is shared with the forecast cards, live prices, the nav entry and
  its icon, and all copy beyond the lines above.
- Tests to cover at least: the slot edges (6:59, 7:00, 7:29, 7:30, 9:14, 9:15) in both DST offsets; a late build; a
  missed slot; a stock that drops off and returns; a stored slot not rebuilt; the 5-of-6 rule at a late cutoff; each
  settle status; the record's rows, with the Top stock row.
- A live check on the first morning: compare the stored rows with Yahoo's bars before saying it works. The
  pre-market quote's base has not been checked live for this job.
- The owner's one-time steps, in order: apply migration 0030, then paste the pg_cron file.
