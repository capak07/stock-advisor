# +5% Chance: the 9:25 order (design, 2026-12-29)

Owner: "improve the model itself ... Perform a very high research on beating the current model and making the lists
better", then "yes design the 9:25 order for the 5% chance page". Approved 2026-12-29 ("yes approve the design, write the
plan and build it").

## Why
The page takes the model's 30 stocks and sorts them by one number, the pre-market move. On 2026-12-29 that put RFL
(model #4, -5.8% before the open) at #23, and it then ran 45% from the open.

A pre-registered study (2026-12-29) tried about 25 replacements of the daily model; all three finalists lost to it on
2026. A second model that re-orders the same 30 stocks from everything known at 9:25 AM passed its bar on 2026, one of
three finalists. On 232 mornings it had not seen (2026 to Oct 8, and Nov 2 to Dec 28):

| Order | Top stock +5% | Top stock +20% | Top 3 +5% | Top 3 +20% |
|---|---|---|---|---|
| Pre-market move (the page now) | 80% | 37% | 73% | 30% |
| The model's chance (Model top 10) | 80% | 40% | 77% | 36% |
| 9:25 order | 84% | 44% | 80% | 36% |

Limits: its lead over the model's own order for the top stock can still be luck. On the last 39 of those mornings the
page's own #1 did better (92% against 82%). Buying at the open and selling at +5% or the close is about zero after
costs in every order. The live record is the real test.
A simpler version with 47 inputs was then checked on 2026 too and missed the bar (top stock +20% on 40.1%, needed 42.7%).

## Goal / non-goals
- Goal: from 9:25 AM ET the +5% Chance page shows its top 10 by the new order, with the old order kept and graded
  beside it on the same mornings.
- Non-goals: no change to the daily model, the 30 stocks, the Model top 10 page, the pills' rules, the morning email,
  or any other list. No new email. Nothing places an order.
- Anti-goals: never lose or delay the morning list; never write an order at or after the 9:30 open.

## Approaches
1. **Replace the page's order at 9:25, keep the old one recorded (chosen).** One list to read; the record compares both.
2. Keep the page as it is and add a "9:25 rank" beside each stock. Two rankings on one page, and it leaves the
   question of which #1 open.
3. Record it silently for about 60 mornings, then switch. Safest, but three months pass before it helps.

## What the owner sees
- About 8:25: the list as today, with "Ranked by the pre-market move for now. The 9:25 order replaces it just before
  the open."
- About 9:26: the same page in the new order, with "Ranked at 9:25 by chance, pre-market move and volume together." On
  past mornings about 6 of the 10 shown stocks changed. An open page updates by itself.
- Each row's pre-market price and move are the 9:25 ones, with their time.
- Pills keep the 8:25 list they were tested on. Every Best stock and 99.6% of Strong ones were in the new top 10
  (Best: 97% in its top 3). Their lines say "the #1 by the pre-market move" where they now say "the #1 here".
- The likely high's extra for the pre-market #1 stays with that stock.
- Record: "Top stock", "Top 3", "Top 5" and "Top 10" follow the order the page showed that day. The folded comparison
  shows the 9:25 order, the pre-market order and the model's order on the same mornings, with +5% and +20% counts.
- If the 9:25 run fails, the old order stays: "The 9:25 order did not load today. Ranked by the pre-market move."
- Breakouts' "+5% #3" label uses the rank the page shows.

## The order (exact values)
- Pool: the day's stored 30. Score: the mean of five LightGBM regressions (seeds 19 to 23, 300 rounds, 15 leaves,
  learning rate 0.03, min 100 a leaf, feature fraction 0.8) of the day's high over the open in percent, capped to 0-50.
  Highest first; ties by the model's rank.
- 127 inputs: the model's chance; its 19 inputs; 81 more from daily bars to the last close (returns, ranges, streaks,
  the market's day, ranks within the day); 26 from the afternoon, after-hours and pre-market. `age` is capped
  at 250 sessions, since the morning run loads 400 calendar days (the split check already reads three years).
- Prices: Alpaca's consolidated 5-minute closes for bars starting before 9:10, then Yahoo's for 9:10 to 9:25. Dollars:
  Alpaca only, bars starting before 9:10 (its free data is 15 minutes late). On the last 39 mornings this gave the
  study's top stock on 95% and its top 3 on 97%.
- A split goes last: a price more than 4 times or under a quarter of the last close that jumped there overnight (the
  first pre-market price more than twice or under half the evening's last). Changed after the review: the first rule
  had no jump test and put real runs last too. Since 2021 it caught 58 of the training's stock-mornings: 32 jumped
  overnight (29 of them recorded splits) and 26 traded their way there (17 up, 9 down). Placing those by their score
  keeps the results: top stock 79% and 38%, top 3 75% and 33% (+5% and +20%, 2022 to 2026).
- A stock with no pre-market trade keeps empty inputs, as in training.

## Pipeline
- `advisor/plus5/order.py`: every input and the scoring, used by both the training and the live run, so they cannot
  drift apart.
- Pre-open run (`plus5_stage`): stores each pool row's 100 daily inputs. A failure stores none and is named in the
  summary; the list is stored as today.
- New workflow `plus5-order.yml`, started by Supabase at 9:20 AM ET (both DST offsets; the job ignores the wrong one).
  It waits for 9:25:05, reads the prices, scores and writes in one transaction. Jobs here start within about 25 seconds.
  - No list yet: it looks again until 9:29. At 9:30 it stops without writing.
  - Yahoo down: it scores on Alpaca's prices to 9:10 (the study's top stock on 82%) and says so in its summary.
  - Alpaca down, no daily inputs, or fewer than 80% of the 30 answered: no new order.
- Training: a step in the Saturday job, first Saturday of the month or by hand. It rebuilds the past mornings (the
  walk-forward top 40 a day since 2021, bars from Alpaca), tests year by year, trains on all of it and stores the model.
  It cannot fail the job. The study's model was fitted once a year, so weekly training is not needed.
- Migration `0046_plus5_order.sql`:
  - `plus5_order_models`: trained_at, data_to, settings, model, backtest; the newest 2 kept (about 2.5 MB each).
  - `plus5_picks`: `order_inputs jsonb` (emptied after 30 days), `order_rank int` (1 to 30, unique a day),
    `order_score`, `order_price`, `order_move` numeric, `order_at timestamptz`, all nullable; `order_replayed boolean`,
    false unless the order was worked out afterwards.

## Checks before it goes live
1. The repo's own code, run on the study's mornings, keeps the study's result: top stock and top 3, +5% and +20%, each
   within 2 points over 2022 to 2026.
2. The pre-open run's 100 daily inputs match the training code's for the same day.
3. A run at 9:31, with Yahoo down, with Alpaca down and with no list each behaves as above.
4. The first live morning: the stored prices against Alpaca's once they are 15 minutes old, before calling it working.

## Past mornings (owner 2026-12-29, after the build)
The mornings stored before the order began, December 2 to 29, 2026, are put in the 9:25 order afterwards, so the past
lists and the record read in one order. Each is ranked by an order model trained only on mornings up to October 8, 2026,
on the prices known by 9:25 that day. `order_replayed` marks them; the page says above such a list, under the record and
in the three orders' fold that it was done afterwards. The pre-market order stays stored beside it.

## When it is judged
After 60 mornings whose 9:25 order was there before the open (the re-ranked ones do not count): it stays if its top 3 reached +5% at least as often as the pre-market order's top 3
on the same mornings. If not, the page goes back to the old order.

## Left to the builder
File layout inside the training step, the wording of tooltips not quoted here, how the open page refreshes, and where
the comparison's third order sits.
