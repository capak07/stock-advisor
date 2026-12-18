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

## Every five minutes from 7:00 (added 2026-12-18, owner: "yes do it and push")

Why: OMSW on Fri 2026-12-18 sat near +6% until 7:10 AM, started moving at 7:15 and met the rule at the 7:35 build's
bars, but the next list was 8:00 (US$0.81 against about US$0.61 at 7:35). The lists now run every five minutes from
7:00 to 9:00 AM New York time: 25 a morning. Same rule, same top 30; only the build times change, so a stock can only
be listed earlier, never later.

A replay on a year of mornings (2025-12-11 to 2026-12-09, Alpaca SIP five-minute bars, the movers rule without the
top-30 cap; descriptive, past mornings, not a forecast): of the 2,275 stocks that ran +50% or more from the close to
the pre-market high, the five-minute builds list 444 earlier (1.8 a morning, a median 10 minutes earlier), 33 of them
never on the old lists by 9:00. For the 411 on both, a median 40% of the move was still ahead at the new listing
against 30% at the old one, and the high after it was a median +23% from the list price against +17%. A stock first
listed after 7:00 still had a median 36% of its move ahead: the list shows moves already happening.

- `advisor.movers.job.SLOTS`: 07:00 to 09:00 every five minutes. Migration 0036 widens the slot check to match.
- `movers-dispatch-build-5min` becomes `6,11,16,21,26,36,41,46,51,56 11-13 * * 1-5` (the minutes between the half
  hours, both DST offsets); the half-hour line and the 9:01 line stay.
- Web: `slotsOf(day)` gives the ten lists from `FIVE_MINUTE_FROM` and all 25 from `EVERY_FIVE_FROM` (Mon 2026-12-21).
