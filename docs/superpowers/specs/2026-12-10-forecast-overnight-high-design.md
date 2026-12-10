# Pre-market forecast: the overnight high (design, short)

Date: 2026-12-10. Approved by the owner in conversation. Follows
[forecast results from the close](2026-12-10-forecast-results-from-close-design.md).

## Intent

The Pre-market forecast's rows show the high "From 8 PM", but the high came only from Yahoo's pre-market bars (4:00 AM
on), and Yahoo has no trades between 8 PM and 4 AM. US stocks now trade overnight, and a cheap stock can make its
whole move there. On the night of Dec 9 for Dec 10, TOPP's 8 PM price was US$0.708. Its highest overnight
five-minute close was US$0.9541, in the bar ending 8:35 PM: +34.8%. The row could not show that.

## Goals

1. **Collect.** When the job settles a night, it reads each settled or no-trade stock's overnight five-minute bars,
   8 PM on T to 4 AM on the result day. It stores the highest close and the end of its bar. A weekend in between holds
   only Sunday night's session.
2. **Show.** The "From 8 PM" high is the higher of the overnight high and the pre-market high. When the overnight one
   is higher (a tie goes to the pre-market), the line carries its New York time: "high +34.8% · 8:35 PM". The weekday
   is added when the bar is neither on T nor the day after ("Sun 9:05 PM", a Friday's night). The 9:25 line is unchanged.
3. **Record.** The median high uses the same combined high, on settled names only. The spike count and the chance are
   unchanged: both still count from the first pre-market trade.
4. **Backfill.** Every stored night already settled is due on the first run, because none has been checked.
5. The notes and the record's explanation say where the overnight high comes from.

## Approaches

- **Blue Ocean (BOATS) bars through Alpaca's free market-data plan (chosen).** Blue Ocean is the overnight market most
  overnight trading goes through. Alpaca's free plan serves its history 15 minutes delayed with `feed=boats`, so a
  settle at 7:35 PM the next day reads the whole night. TOPP's BOATS bars for Dec 9 to 10 give the numbers above.
- **SIP overnight bars.** These have no trades in the 8 PM to 9 PM maintenance hour, so they miss part of the night.
- **Yahoo.** It has no overnight trades.

## Design

- **Migration 0031** adds `overnight_high`, `overnight_high_at` and `overnight_checked_at` to `extended_forecast`.
  A high and its time come together, and a high is always checked.
- **Pipeline** (`advisor/extended/overnight.py`, called by the forecast job after the settle and build):
  - One request per night, in batches of 100 symbols, paged. Class shares are spelled with a dot for Alpaca.
  - A row with no overnight trade is stored as checked with no high.
  - A failed request is named under `overnight_error` and that night's rows wait for the next run.
  - Without the keys, the summary says `overnight_skipped`. Before 0031 is applied it says so too. Neither is a failure.
  - Any other error is `overnight_failed`, and the job exits 1.
  - Only void, no-price and open rows are never asked.
- **Workflow.** The pre-market forecast step gets `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY` from the
  repository's secrets. No other step sees them.
- **Web.** The loader reads the two new columns. `highFromEightPm` picks the higher price, and `resultCell` and
  `fromEightPm` use it.

## Calls made (the owner can correct them)

- The bar's time shown is its end (8:30 PM bar → 8:35 PM), as the rest of the page shows bar times.
- The overnight high is checked once. A night's bars are not re-read later.
- Other overnight markets can trade a little differently from Blue Ocean. The notes say so.

## Owner's steps

1. Apply `supabase/migrations/0031_forecast_overnight_high.sql` before the web change is live, because the card reads
   the new columns.
2. Add the repository secrets `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY`.
