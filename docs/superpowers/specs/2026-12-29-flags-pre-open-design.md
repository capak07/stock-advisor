# After-hours flags: the reading before the open (design, 2026-12-29)

## Why

The flags page lists about 30 stocks a night and says nothing about which of them matter at the next open. A study
of a year of nights (2026-12-28: 8,278 replayed flags on 258 nights, Dec 2025 to Dec 2026) asked which flags became
the next day's movers, judged by the regular session's high over its 9:30 AM open. Nothing known at 8:00 PM told
them apart, and no way of picking the one best flag beat taking the biggest pre-market mover. One plain fact did
sort them, the same way in both halves of the year and in every quarter: how far the stock still was over the
4:00 PM close just before the open (the 9:25 AM price over the close).

| 9:25 AM price over the 4:00 PM close | flags | reached +20% above the open | reached +50% | typical close against the open |
| --- | --- | --- | --- | --- |
| down 5% or more | 1,028 | 22% | 3% | +1% |
| within 5% | 2,915 | 14% | 2% | 0% |
| up 5% to 15% | 2,449 | 15% | 4% | −2% |
| up 15% to 30% | 1,074 | 26% | 7% | −3% |
| up 30% to 60% | 485 | 33% | 12% | −6% |
| up 60% or more | 327 | 51% | 20% | −12% |

Up 30% or more: 40% of 812 reached +20% above the open, against 17% of the other 7,466 (30% to 47% against 13% to
18% in each of the five quarters). Their median close was 8% under the 9:30 AM open; the others' was 1% under. That is
as good as the trained score the study also tested (42% against 17%), so the plain rule is built and no model. Money:
buying such flags at the open lost after costs; they run higher and close lower. So this is a mark and a set of past
odds, not a pick.

## What is built

1. **The reading**: a flag's price before the open over the 4:00 PM close. Live from 9:00 AM New York time on the
   result day (from the page's own Price now), then fixed at the stored 9:25 AM price once the flag is settled.
2. **The mark**: `Pre-market +30%` beside the symbol when the reading is 30% or more.
3. **The day's result**: for every settled flag, the regular session's open, high (with its time) and close, stored
   after the close, shown as "From the open: high +41.2% at 10:12 AM · close −12.0%".
4. **The record**: how the marked flags did from the open against the others, on the stored nights.
5. The study's table as one line in the page's "What the test year showed" box.

Display only. Nothing here places an order, and nothing says what a price will do.

## Non-goals

- No rank, score, order change or email. The list keeps its order (by flag time).
- No pick of one flag (tested, failed) and nothing at 8:00 PM (tested, failed).
- No new schedule: the day's result is read by the job's existing evening runs.

## Data (migration 0048)

`afterhours_flags` gains five nullable columns, written once per flag after the result day's close:

| column | meaning |
| --- | --- |
| `day_open` numeric | the open of the result day's first regular five-minute bar |
| `day_high` numeric | the highest five-minute high from the 9:30 AM open to the close, each high guarded as in the settle (the first bar's by its own open too), and never under the open |
| `day_high_at` timestamptz | the end of the bar with that high |
| `day_close` numeric | the close of the session's last five-minute bar |
| `day_at` timestamptz | when the reading was written (also set, with the rest null, when the stock had no bar) |

The reading itself needs no column: once settled it is `end_925 / base - 1`, both already stored.

## The job

A new step `fill_day` after the 8:00 PM readings and before the build: for the newest nights (at most 3 a run) whose
result day's close is at least `alpaca.LAG` old, every settled flag without `day_at` is read from Alpaca's
consolidated five-minute bars of the result day's regular session (one request a night). A failed request leaves
that night for a later run; without Alpaca's keys the step is skipped; before migration 0048 it is skipped and says
so. The first runs after it ships also read the earlier nights, three a run.

## The page

- The mark beside the symbol, after the other pills, on the newest night and the earlier ones.
- While live (9:00 to 9:30 AM), a line under Price now: the latest trade against the 4:00 PM close.
- Once settled, two lines under the result: the 9:25 AM price over the close, and the day's result from the open
  once it is stored.
- The record gains one line: the marked flags that reached +20% above the open, against the others.
- Between the 9:30 AM open and the 9:51 AM settle there is no reading (Price now has ended and the 9:25 AM price is
  not stored yet). Said in the notes.
- Before migration 0048 is applied the page loads as it does today.

## Approaches considered

1. **A plain rule from stored prices (chosen).** The same lift as the trained score, nothing to train or retrain,
   and the page can say exactly what it means.
2. The trained score (42% against 17%): a model to store, retrain and explain for no gain over the plain rule.
3. A stored 9:25 AM reading from a new job run before the open: closes the 21-minute gap, but needs a new schedule
   line and a live price source for one number the page already has.

## Risks

- The table is a description on replayed flags, not a pre-registered test of the 30% line; the study's
  pre-registered facts (the pre-market high, the night's high, the overnight high, each in its top third) passed in
  both test quarters and point the same way. The record's own line is the live check.
- The live reading before 9:25 AM is not the 9:25 AM price; the mark can change until the settle fixes it.
- The page overlaps Pre-market movers: a flag this far up is usually listed there too.
