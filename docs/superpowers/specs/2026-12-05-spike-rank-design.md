# Spike watch: ranked by the pre-market move, top 10 shown (design)

Date: 2026-12-05. The owner's request: "The list should be ranked and only top 10 should be shown, those top 10 should
include all the stocks that crossed 50% mark". This design was approved on 2026-12-05 ("yes build it,
subagent-driven"), including the production write in point 6. It amends `2026-12-04-spike-watch-design.md`: that
spec's "no ranking" non-goal and its call 8 are replaced.

## Why

Each morning's list has 20 to 51 stocks, which is too many to watch at the open. The stocks that rise 50% are spread
all through it: the old order (both lists first, then the smallest float) put 16 of the month's 48 in the top 10,
which is no better than chance. The owner wants a short list that holds them.

## What the study found

The study is in `pipeline/.cache/diag/spikes_rank_study.txt` (git-ignored). It covers the replayed month: 22 mornings
from 2026-11-04 to 12-04 and 659 listed stock-days, of which 48 rose 50% and 20 doubled. Each morning's list was
ranked using only what was known by about 8:20 AM:

| Order | +50% stocks in the top 10 | Doublers in the top 10 |
|---|---|---|
| Pre-market move at 8:20, biggest first | 38 of 48 | 16 of 20 |
| Most dollars traded on J | 27 | 14 |
| Highest short % of float | 26 | 10 |
| Old order (both lists, then smallest float) | 16 | 8 |
| Random order (expected) | about 16 | about 6.5 |

- **Mornings fully covered:** the pre-market top 10 held all of a morning's +50% stocks on 10 of the 20 mornings
  that had one.
- **Misses:** the stocks it missed moved only after the open, for example RETO on Nov 30 and GOVX on Dec 4.
- **From the open:** much of the rise comes before the open. Measured from the opening price, 7% of the top 10 rose
  50% or more, against 3% of the rest. The typical top-10 stock closed about 2.5% below its open; the typical one of
  the rest closed 1% below.

## Goals

- **Ranked lists:** each list, today's and the earlier ones, is ranked by the pre-market move and shows only its top
  10. A line says how many more stocks matched.
- **Honest record:** the record counts only the top 10 each morning showed. It also says how many of the listed +50%
  stocks, and of the whole market's doublers, were in that top 10, so the owner can see how often the ranking holds
  them.
- **Honest copy:** the page says that much of the rise comes before the open, and that from the open the typical
  stock falls.

## Non-goals

- No change to the pipeline, the lists' rules, the database schema or any other page.
- No orders, alerts, sizing or "best pick" wording. The ranking is a sort order, not a prediction.

## Approaches

- **Rank in the web from the stored pre-market move (chosen).**
  - The morning run already stores each listed stock's pre-market reading (`premarket_status`, `premarket_move`,
    `premarket_at`).
  - It needs no migration and no pipeline change.
  - Every stored list ranks the same way, and the change can be live for Monday's list.
- **A rank column written by the pipeline (rejected).** It needs a migration the owner applies by hand and a pipeline
  change, for a sort the web can do from stored fields. Those fields never change after listing.
- **Another order from the study (rejected).** Dollars traded, short % and volume each put 25 to 27 of the 48 in the
  top 10, against 38 for the pre-market move.

## Design

1. **Order.**
   - First, stocks with a pre-market move (status `priced` with a move), biggest move first.
   - Then every other stock (no pre-market trade, price unavailable, or no reading) in the old order: both lists
     first, then the smallest float value, no float last, then by symbol.
   - Ties in the move use the old order.
   - The stored fields never change after listing, so a list ranks the same way every time it is shown.
2. **Top 10.**
   - Each list shows its first 10 rows.
   - Under the table, when more matched: "N more stocks matched the rules."
   - The label beside an earlier list's date still says how many were listed.
   - Today's Refresh asks only for the 10 stocks shown.
3. **Order note.**
   - Under today's list, when it is ranked, a note says so and how the rest follow.
   - When no stock on the list has a move (the pre-market fetch failed, or nothing traded), the list keeps the old
     order and a note says so. An earlier list that fell back gets the same note.
   - When the pre-market lookup failed for some stocks on a ranked list, a line says how many ("The pre-market
     lookup failed for K of N stocks, so they were not ranked."). Stocks with no pre-market trades are not counted
     there.
4. **Record.**
   - Each settled morning's top 10 comes from ranking all that morning's rows, whatever their later status, because
     that is what the page showed that morning.
   - The List A, List F and either-list lines count only those top-10 rows.
   - Two lines say how many of the listed stocks that rose 50% or more were in that morning's top 10, and how many of
     the whole market's doublers.
   - The research line says plainly that its figures cover all the stocks matching the rules.
5. **Copy.**
   - The head line says the page shows the 10 with the biggest pre-market moves. It also says that much of the rise
     often comes before the open, and that from the open the typical stock falls.
   - Two new notes: the ranking was tested on one month with rebuilt pre-market prices; and the from-open numbers
     above.
6. **Replayed lists.** This is a production write. The owner approved it, and the controller runs it, never a
   subagent.
   - **What changes:** the 659 replayed rows (2026-11-04 to 12-04) have no pre-market reading. The study's reading is
     written into them.
   - **Move:** the close of the last 5-minute bar that starts on D before 9:30 and ends by 8:20 ET, over J's close.
     Both come from Yahoo's split-adjusted data, so the ratio holds across later splits.
   - **Price, time and status:** the price is the row's stored J close × (1 + move), and the time is the bar's end.
     The status is `no_trades` when there is no such bar, and `failed` when there is no data.
   - **Safety:** only rows with no reading are touched. It runs in one transaction, after a dry run.

## Left to the builder

Function and constant names, the test layout, and where the new lines sit in the cards.

## Calls made (for the owner to check)

1. When a list has no pre-market prices, it falls back to the old order, and a line says so.
2. The record gets a line for the listed +50% stocks in the top 10, beside the doublers line. That line is the
   owner's own test of the ranking.
3. The record counts the top 10 only. The research figure for whole lists stays as one line, for comparison.
4. The replayed lists use the study's 8:20 cutoff. Live mornings use the time the run fetches, which each row shows.
