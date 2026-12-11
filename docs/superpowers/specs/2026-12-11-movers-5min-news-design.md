# Pre-market movers: five-minute lists and a news line (2026-12-11)

## Why

GNLN on Thu 2026-12-11 had news at 8:30 AM ET and jumped in the same five-minute bar. Under the list's rule (a trade
in 5 of the last 6 bars, 2 of the last 3 traded bars +10% or more) the earliest it could match was 8:55, and the next
list after 8:30 was 9:00. The owner asked for both: more lists between 8:30 and 9:00, and a note on each listed stock
saying what news there is. Owner's word: "Both", then "Yes" to building them on a branch.

## What changes

1. **Five more lists**: 8:35, 8:40, 8:45, 8:50 and 8:55 AM New York time, on top of 7:00, 7:30, 8:00, 8:30 and 9:00.
   Same rule, same top 30, same "a slot is open until the next slot's time; a missed slot is never built later".
   A new pg_cron line starts the workflow at :36, :41, :46, :51 and :56 past 12 and 13 UTC (both DST offsets).
2. **A news line under each listed stock**: the newest Yahoo Finance headline for the stock published after the
   previous regular close and before the check, with its time and a link. "No headline since the close" when Yahoo
   had none. No line when no build checked the stock (a failed or slow feed, or a morning before this change).

## Non-goals

- The rule never reads the news. A headline does not add, drop or re-rank a stock.
- No likely high, no forecast, no "why it moves" judgement: the line is the headline as Yahoo publishes it.
- No SEC filings, no second news source.

## Approaches

- **Every five minutes from 8:35 (chosen).** Catches a stock like GNLN at 8:55 instead of 9:00, costs five more
  GitHub runs a morning. Every 10 minutes (8:40, 8:50) would have listed GNLN no sooner than 9:00 either.
- **Every five minutes all morning.** Rejected: 25 runs a morning for the hours where the half-hour lists already
  catch the early movers.
- **News read by the job and stored (chosen)** vs read by the page on load: storing keeps the page fast, shows the
  same headline to every visit, and records what was known when the list was built.

## How

- `advisor.daytrade.news.latest_between(get, symbol, since, until)`: newest headline in the window, None when none,
  raises when the feed failed, so "no headline" and "not checked" stay apart.
- `advisor.movers.job.check_news`: 8 feeds at once, a 40-second budget; a stock whose feed failed or was slow is left
  unchecked and keeps what is stored. Only `http(s)` links are kept; titles are cut at 300 characters.
- `premarket_movers` gains `news_title`, `news_url`, `news_at`, `news_checked_at` (migration 0032, which also widens
  the slot check to the ten slots). A stored headline is replaced only by a newer one; `news_checked_at` keeps the
  latest check.
- Web: `slotsOf(day)` gives a morning's lists: the five half-hour lists before `FIVE_MINUTE_FROM` (Mon 2026-12-14),
  all ten from then, so earlier mornings do not show five "not built" lists that never existed. `moverNews(row)` makes
  the line; the link opens in a new tab and is shown only for a web address.

## Rollout (owner)

1. Apply `supabase/migrations/0032_movers_5min_news.sql` in production before the push: the page reads the new columns
   and the job's 8:35 to 8:55 builds need the wider slot check.
2. Push.
3. Paste the `movers-dispatch-build-5min` line from `supabase/manual/movers_dispatch_cron.sql` in the SQL editor.

If the first five-minute morning is later than Mon 2026-12-14, the mornings in between show the five-minute lists as
"not built", which is true: nothing built them.
