# Pre & after hours — design

Owner, 2026-12-07: "Add a new page that gives the same list as the spike page but for pre/post market hours that are
gonna spike it should follow the same layout. Don't ask me any questions and I approve all the plans and everything,
Build it and push it". Every call below not quoted from the owner is mine (marked **Call**), made without questions as
asked.

## Intent

The owner wants to see, during pre-market and after-hours trading, the cheap US stocks that are spiking, in a list laid
out like Spike watch, and to see afterwards what those stocks did. Display only: nothing is ordered.

**Anti-goal:** the page must not claim to predict. "Gonna spike" becomes: stocks already moving sharply in an extended
session, listed at a fixed time, with an honest record of what the next regular session did from the listing price.
No wording on the page says a stock will rise.

## Approaches considered

1. **A stored list built by a pipeline job twice a day, settled the next regular session (chosen).** It matches Spike
   watch's layout: today's list, a record, earlier lists folded, notes. It needs two new tables and a job.
2. **A live scan from the page.** There would be no storage, so no record and no earlier lists, which breaks "the same
   layout". It also means scanning ~5,600 stocks (280 Yahoo requests) from a web request each time the page opens.
3. **Only Spike watch's own stocks, re-ranked by their extended-hours move.** Cheap, but it misses every stock spiking
   outside Spike watch's narrow rules (split or float under 1M plus heat), which is most extended-hours spikes.

## The lists

Two lists a US trading day (**Call**):

| List | Session day | Base (J) | Snapshot (cutoff) | Result session |
|---|---|---|---|---|
| `post` (After hours) | J, a session | J's regular close | 7:30 PM ET on J | the next session after J |
| `pre` (Pre-market) | D, a session | the session before D | when the morning job runs, 8:00-9:30 AM ET on D (normally about 8:20) | D |

### Who is listed (Call)

- **Universe:** the active US stocks in `symbols` (`repo.daytrade_listings`, `Market.US`), about 5,600.
- **Scan:** one Yahoo spark pass, 20 symbols a request, `range=2d&interval=5m&includePrePost=true`.
  - **Base:**
    - `meta.regularMarketPrice` is J's close, used only when `meta.regularMarketTime`'s New York date is J; otherwise the stock has no base.
    - `meta.previousClose` is the close before J, so `base_change` = close ÷ previousClose − 1.
    - `meta.regularMarketVolume` × close is J's dollar volume.
    - `meta.longName` or `shortName` is the name.
    - Checked 2026-12-07 evening: these fields hold J's close (regularMarketTime 16:00 on J) and the previous close. The pre-market answer is not checked live yet. The regularMarketTime guard keeps a wrong answer out: it lists nothing rather than a fake move.
  - **Price:** the close of the last 5-minute bar that has a trade, lies in the session (pre 4:00-9:30, post 16:00-20:00 ET, on the session day), starts on the 5-minute grid and is complete at the cutoff. `price_at` = that bar's end.
  - **Activity:** `active` = the session's bars with a trade by the cutoff (0-66; more after an early close, whose after-hours session starts at 1:00 PM). Yahoo gives every extended-hours bar volume 0 (all 228,940 bars checked 2026-12-07), so bars with a trade stand in for volume.
- **Rules to be listed:**
  - **In the band:** J's close is $0.20-$20.00, Spike watch's band. J's dollar volume is at least $250,000.
  - **Matched:** move = price ÷ J's close − 1 ≥ +10%, `active` ≥ 3, and at least 2 of the last 3 traded bars closed at +10% or more over J's close, so one stray print can't list a stock (review finding, 2026-12-07: the bars right after the close are ordinary trades, so `active` alone did not stop it).
- **Split check:** a matched stock with a split dated after J and on or before the result session is dropped (`dropped_split`). The split fetcher is the run's (`run.runner_splits`). A failed split fetch drops nothing and is named in the summary. A move of +300% or more is kept only when the split check answered for that stock with no split (a reverse split effective on the listing morning may not be in Yahoo's events yet); otherwise it is dropped and counted in `dropped_split`.
- **Stored:**
  - the top 30 matched by move (ties: symbol A-Z), ranks 1-30;
  - the day row counts the universe, the answered, the in-band and all matched.
- **Partial:** a list is `partial` when Yahoo answered for fewer than 80% of the universe. It is still stored, and the page says so.

### When each list is built (Call)

`python -m advisor.extended.job`, run by `.github/workflows/extended.yml`. Each run first settles, then builds whatever list is due:

- **pre:** today (ET) is a session and 8:00 ≤ now < 9:15 ET, and there is no pre list for today. The cutoff is now.
- **post:** J = the latest session whose 19:30 ET is at or before now, and now is before 9:15 ET on the next session's morning, and there is no post list for J. The cutoff is 19:30 ET on J.
  - A late run still builds the same list from the 5-minute bars, as long as it starts before the next open.
  - Early-close days need nothing special: their after-hours session ends at 5 PM, and the 7:30 cutoff includes all of it.
- No list is built from 9:15 AM on the next session's morning, and a scan that ends at or after the 9:30 open writes nothing (`failed`): stocks that have opened lose their base, so such a list would be silently incomplete (review finding, 2026-12-07).
- A list already stored is never rebuilt (idempotent). Two triggers at once are serialised by the workflow's concurrency group.

### Settle (Call)

- **When:** 30 minutes after the result session's close.
- **Data:** each open row gets that session's open, high, low and close from Yahoo daily bars (`YFinanceBars`, only the open rows' symbols).
- **Changes:** `high_change` = high ÷ price − 1 and `close_change` = close ÷ price − 1, both from the listing price. `up30` = high ≥ 1.30 × price; `up50` = high ≥ 1.50 × price.
- **Statuses:**
  - `settled`;
  - `void`: a split dated after J and on or before the result session;
  - `no_price`: still no bar 5 sessions after the result session.
- The day row's `settled_at` is set when no row is left open.

### Job summary and failures

- The job prints one JSON line, with keys including `built`, `settled`, `universe`, `answered`, `matched`, `partial` and `skipped`.
- **Exit 0** when:
  - nothing is due;
  - the tables don't exist yet (`{"skipped": "tables missing: apply migration 0026"}`), so runs triggered before the owner applies the migration are not red;
  - it built or settled.
- **Exit 1** only on an unexpected error.
- **Nothing is written** when Yahoo answered for fewer than 20% of the universe. That is a failed scan, named in the summary, exit 1.

### Triggers (Call)

GitHub creates this repo's scheduled runs hours late (health: 8-13.5 hours late every day of the last four).

- **Pre-market without any new setup:** `workflow_run` on the `run` workflow completing. The pre-open run is dispatched on time at 8:15 ET by the existing pg_cron, so this list is on time.
- **After hours on time:** needs `supabase/manual/extended_dispatch_cron.sql`, pasted once by the owner. It is the same pattern and the same Vault token as `run_dispatch_cron.sql`. It dispatches `extended.yml` at 8:25 AM ET and at 7:35 PM ET, with both DST offsets (and at 8:10 PM ET, with a retry at 9:10 PM ET, for the Pre-market forecast, `2026-12-08-premarket-forecast-design.md`).
- **Backstop:** GitHub crons at the same times. A late post run still builds the right list before the next open.

## Tables (migration 0026_extended_hours.sql)

```sql
create table extended_days (
  session_day date not null,
  session text not null check (session in ('pre', 'post')),
  base_day date not null,          -- J
  result_day date not null,        -- the regular session that settles the list
  cutoff timestamptz not null,
  universe int not null,
  answered int not null,
  in_band int not null,
  matched int not null,
  dropped_split int not null default 0,
  partial boolean not null default false,
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (session_day, session)
);
create table extended_watch (
  id bigint generated always as identity primary key,
  session_day date not null,
  session text not null check (session in ('pre', 'post')),
  rank int not null check (rank between 1 and 30),
  symbol text not null,
  name text,
  base_close numeric not null,
  base_change numeric,             -- fraction: J's change
  base_dollar numeric,             -- US$: J's dollar volume
  price numeric not null,          -- the listing price
  move numeric not null,           -- fraction: price over J's close, minus one
  price_at timestamptz not null,
  active int not null,             -- 5-minute bars with a trade in the session by the cutoff
  r_open numeric, r_high numeric, r_low numeric, r_close numeric,
  high_change numeric,             -- fraction: the result session's high over the listing price, minus one
  close_change numeric,
  up30 boolean,
  up50 boolean,
  status text not null default 'open' check (status in ('open', 'settled', 'void', 'no_price')),
  created_at timestamptz not null default now(),
  unique (session_day, session, symbol),
  unique (session_day, session, rank),
  foreign key (session_day, session) references extended_days (session_day, session) on delete cascade
);
```

RLS, policies and grants are as in 0025: `owner_read` for authenticated via `public.is_owner()`; `pipeline_write` for `pipeline_rw`; select, insert, update and delete granted to `pipeline_rw`.

## The page (`/extended`, nav "Pre & after hours", group `more`, after Spike watch)

It reuses Spike watch's markup and the `.ch-*` / `.sw-*` styles.

**Head**
- Label: "Under $20 · moving before the open and after the close".
- Title: "Pre & after hours".
- One line under it.
- **Call:** no notice for a late or missing list; the list's own "as of" time shows how old it is.
- An error banner when the tables can't be read: "Pre & after hours could not load: …", the R8 pattern.

**The newest list, a card**
- **Heading:** "Tuesday, Dec 8 · Pre-market" or "Monday, Dec 7 · After hours".
- **Right side:** "10 of 23 listed · as of 7:30 PM" and Refresh.
- **Live-price status line.**
- **Table:** #, Stock, Why listed, Move, Price now, Result.
  - **Why listed:** first line "**After hours** · 18 five-minute bars traded" (the session in bold). Second line, muted: "Close US$2.23 · day +31.2% · US$55.4M traded".
  - **Move:** "+33.2%", with "US$2.97 · 7:30 PM" under it.
  - **Price now:** the latest trade, pre- and after-hours included, with "+X% since listed" under it.
  - **Result**, from the listing price:
    - "Up 50%" or "Up 30%" with "close ±x%" under it;
    - otherwise "close ±x%" with "high +x%" under it;
    - or "Not settled yet", "No price", "Void: split".
- **Foot line:** "N more stocks matched · M dropped for a split · Yahoo answered for X of U stocks", plus an amber partial line when partial. `matched` counts the stocks dropped for a split, so the page shows "10 of (matched − dropped_split) listed" (**Call**).

**Record, a small table**
- Rows: Pre-market, After hours, Both.
- Columns: Lists, Names, Up 30%+, Up 50%+, Median close, Closed up.
- It covers each list's top 10 (ranks 1-10; the folds count the same), settled rows of settled lists only.
- Fine print: "From the listing price to the next regular session's high and close."

**Earlier lists**
- The 6 before the newest, each folded.
- The summary reads: the day · the session, then "**n** up 30%+ · **m** up 50%+" and "median close ±x%". Or "Not settled yet", "Nothing settled", "None matched".

**Notes, folded**
1. what is listed and when;
2. the price is Yahoo's last 5-minute bar;
3. Yahoo has no extended-hours volume, so five-minute bars traded stand in for it;
4. results run from the listing price;
5. thin trading moves prices on few shares;
6. display only, not a forecast, nothing is ordered.

**Live prices (`refreshExtendedNow`, `lib/extended-now.ts`)**
- One Yahoo chart request per shown stock, 6 at a time, at most 60: `range=1d&interval=5m&includePrePost=true`.
- The price is the last bar with a trade (any session), else `meta.regularMarketPrice`. A quote older than the listing price's bar shows "No trade since listed" rather than a change.
- Auto-refresh every minute from 4:00 AM to 8:00 PM ET on weekdays while the list is live (its result day is today or later, New York), starting at 4:00 AM when the page was opened before it; otherwise on Refresh only.
- It reuses `components/useLiveNow`; the `day` it passes is the list's result day.

## Not built

- Pre-market volume: Yahoo has none.
- A forecast in these lists. The Pre-market forecast is its own list and job (`2026-12-08-premarket-forecast-design.md`).
- Alerts.
- Lists before the first job run: no backfill.
- Ranking by anything but the move.

## Owner's one-time step

Paste `supabase/migrations/0026_extended_hours.sql` and then `supabase/manual/extended_dispatch_cron.sql` into the Supabase SQL editor. Until then:
- the page shows its "could not load" banner;
- the job exits 0 with `skipped`.
