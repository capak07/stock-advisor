# +5% Chance: the likely high made at 9:25, and how close the top two are (design, 2026-12-31)

Owner, on 2026-12-31: "if wnw was at 1 ... how can we make it 1st and it's likely high was also very less", then "yes
build both, apply the migration and push but first show me how the list would look like" (shown the same day).

## Why
WNW was #2 that morning, 1.6 points behind the #1, and up 76% before the open. Its likely high read +10.5%, because that
figure is made the evening before from daily bars only: it cannot see the pre-market. Only the pre-market #1 got a
correction for its move.

Tests written down before they ran (2026-12-31), on 1,195 replayed mornings of 2022 to Oct 8, 2026, each year read by
models of the years before it:

- **Likely high.** The 9:25 order's own inputs, fitted to the middle of the day's high instead of its mean, came closer
  to the real high than the page's figure in every year (0.05 to 0.10 points a stock). On 2025 to 2026, stocks up 20% or
  more at 9:25 that were not the pre-market #1 showed +8.2% while half of them passed +14.7%; the new figure showed
  +15.0%. The same fit at the 90% level gives what only the biggest days go past.
- **Putting the right one first.** Four ways to pick the big one of the top two all failed. When they are close, nothing
  tested tells them apart, so the page says so instead.

| Lead of the #1 (9:25 score) | Mornings | The #1 went higher |
|---|---|---|
| 2 points or less | 571 | 49% |
| 2 to 5 points | 398 | 56% |
| 5 points or more | 226 | 70% |

"Went higher": its day's high above the open was the bigger of the two.

## What the owner sees
- From 9:25, every stock's likely high is the new figure, with "1 in 10 go past +70%" in small print under it. The Model
  top 10 page shows the same two figures for the same stock.
- A line under the 9:25 score: "VIVK leads WNW by 1.6 points: nearly tied. On 571 past mornings this close, the #1 went
  higher on 49%." Without "nearly tied" when the lead is over 2 points.
- The note under the list says what the two figures are and how often past days went past them: of the 11,950 stocks in
  the top 10 of those mornings, 52% went past the likely high and 13% past the second figure.
- Before 9:25, on a morning without the 9:25 order and on every morning stored before this, the likely high is the old
  one and the second figure is not shown.

## Not changed
The order, the pills, the emails, the 30 stocks and every other list. The likely high is not a sell target: selling the
#1 there did no better than selling at +5% or at the close.

## Approaches
1. **Two more fits on the order's own inputs, stored with the order's model (chosen).** One training, one job, no new data.
2. The evening's figure plus a formula on the pre-market move. Simpler, but it just missed its bar.
3. A new model with its own inputs. Nothing suggests it would do better, and it is another thing to keep right.

## Build
- `advisor/plus5/order.py`: `fit_highs` and `load_highs`. LightGBM's quantile objective at 0.5 and 0.9, the order's
  inputs, settings, five seeds and 300 rounds, on the real high above the open in percent, not capped at +50%. The five
  are averaged, never below 0, and the second figure is never below the first.
- `order_train.py` fits them after the order's model and stores both in one row. The order's training runs on the first
  Saturday of a month, so the first live morning is Monday, January 4, 2027.
- `order_job.py` stores both figures with the order. A model without them, or an error in them, leaves them empty and
  never holds up the order. A split's price gets none.
- Migration `0049_plus5_order_high.sql`: `plus5_order_models.high_model`, `plus5_picks.order_high_mid_pct` and
  `order_high_tenth_pct`, all nullable. Apply it before deploying: the pages name the new columns.
- `web/lib/chance.ts`: `likelyHighPct` returns the 9:25 figure when there is one. "Reached it", the record's "Reached
  likely high" and the Model top 10 page follow it.

## When it is judged
With the 9:25 order's own review, after 60 live mornings (about the end of March 2027). On the top 10 of those mornings
about half should have gone past the likely high (43% to 60%) and under 20% past the second figure. Outside that, the page
goes back to the old figure.
