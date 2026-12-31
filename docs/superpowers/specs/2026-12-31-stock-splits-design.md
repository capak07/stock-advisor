# Stock splits: right share counts and no false alerts (design, 2026-12-31)

From the review of the whole app on 2026-12-31 (findings 2 and 3). Owner: "yes write the design for the stock split fix".
Nothing is built until the owner approves this.

## Why
The app follows a split in its prices but not in the trades or the alert levels. Yahoo puts every past close on the new
shares and the app stores that; the buys, the sells and the levels stay as they were typed. Made-up stock XYZ, bought
110 shares at US$0.50, then a 1-for-20 split:

| | Should be | The app today |
|---|---|---|
| Shares held | 5.5 | 110 |
| Value at US$10.00 | US$55 | US$1,100 |
| After selling 5 | about 0 left | 105 left |
| Alert "above US$1.00" | not hit (it is US$20.00 now) | hit at once |

A split the other way is worse for selling: 10 shares become 100, and the app refuses the sell with "You hold 10".

## What Yahoo's split list is like
Checked on 2026-12-31 on 2,373 saved split events of 1,363 US stocks (2020 to 2026, Yahoo's and a second source's):

- **Not everything on it is a split.** Yahoo writes spin-offs and special dividends as splits too: AT&T 1,324-for-1,000,
  GE 1,281-for-1,000. The share count does not change on those. They always push the ratio above 1, and 155 of the 346
  events above 1 were odd ones like these.
- **A ratio below 1 almost always means fewer shares,** odd ones too: SMX really did a 1-for-2.285. There were 2,027.
- **The date can be off.** Of 432 large splits (2-for-1 or more, either way) taken from Yahoo's list, the price jumped by
  the ratio on that very day in 415. In 17 it did not: CENN's was a week early, and some may not be splits at all.

So the app can count splits by itself, but the owner must see each one and be able to correct it.

## What the owner sees
- **My Portfolio:** the right count, average cost and value, with a note under the holding: "1-for-20 split on Jan 12: 110
  shares became 5.5. Correct the count". What was paid does not change.
- **Correct the count:** one box, "Shares you hold after it", for each account, and "Use Yahoo's" to go back. It covers a
  part share the broker rounded up or paid out in cash, a split that is wrong or dated early, and a past split already
  fixed by hand.
- **An odd ratio above 1** changes nothing: "Yahoo lists 1,281-for-1,000 on Jan 4, usually a spin-off. Your count was not
  changed." The same box is there if shares did arrive.
- **History:** every trade as it was typed, with "counts as 5.5 @ US$10.00" in small print, and a line for each split.
- **Adding a trade from before a split:** typed as it was that day. The form says the split is counted for you.
- **Results by stock:** a stock sold in full before a split keeps the numbers it was sold at.
- **Alerts:** "Above US$1.00, now US$20.00 after the 1-for-20 split on Jan 12". The moved level is the one checked.
- **Refresh on the morning of a split,** before a run has stored it: the live price is put back on the old shares, so the
  value is right while the count still shows the old one.

## Rules
1. A split counts for trades dated before its day. A trade on the day itself is already in new shares. The same for
   alerts, by the New York day they were set.
2. Below 1: counted. Above 1: counted when it is a plain ratio, with the smaller number 10 or less (2-for-1, 3-for-2,
   11-for-10). Any other is shown and not counted.
3. The owner's count beats Yahoo's, and no run ever changes it. Alerts follow Yahoo's ratio, not that count: an alert moved
   by a wrong split is deleted and set again.
4. Shares and prices change together. The run that first stores a split fetches that stock's closes again from the first
   buy and saves both in one step. While the newest close is still a price for the old shares (Yahoo listed the split but
   has not moved its closes, and none is in from its day), neither is saved and the stock's alerts wait for the next run.
5. A failed or empty answer from Yahoo removes nothing. The same ratio again within 10 days is the same split with a new
   date, not a second one.
6. When Yahoo's past closes move 20% or more with no split listed, that stock's alerts wait for the next run, and the
   run's record names it.

## Approaches
1. **Store the splits, keep the trades as typed, and convert when reading (chosen).** One small function turns trades into
   today's shares, and everything after it stays as it is. A wrong split is undone by one number.
2. Rewrite the stored trades and alert levels on the day of the split. Less to build, but a wrong or early split damages
   the record, and a trade added later with an older date is still wrong.
3. The owner types each split in. Nothing depends on Yahoo, but the value is wrong and the false alert is out before
   anyone types it. The correction box keeps the useful part of this.

## Build
- **Migration `0050_stock_splits.sql`,** two tables. `stock_splits`: symbol, day, ratio, counted or not, when found; the
  pipeline writes it, the owner reads it. `split_counts`: symbol, day, account, shares after; the owner writes it, the
  pipeline reads it. It is private like `lots`, with the same owner-only rule. Apply it before deploying.
- **Pipeline.** `portfolio/splits.py` converts trades and levels. `history.py` asks for splits through the run's existing
  split download, for stocks ever bought whose closes the run stores, stocks with an active alert, and stocks whose trades
  do not add up (more sold than held). `monitor/stage.py` checks the moved levels. `load_held_symbols` adds up raw
  quantities today, so a stock can look held after it is sold, or sold while it is held: it uses the converted trades.
- **Web.** `lib/portfolio/splits.ts` is the same function. `buildLedger`, `growth` and `stockResults` take only converted
  trades, as their own type, so a page that forgets does not compile. The trade form, the edit check, the file import, the
  alert cards and `lib/quotes.ts` use it too. Once a split is stored, a live price from before its day is not used.
- **Tests.** One file of cases that both languages must pass: a reverse and a forward split, two splits in a row, a sell
  before and after, a trade on the day, a corrected count, two accounts, a spin-off, a stock sold before the split.

## Going live
Migration first, then the push. The next regular run looks up past splits of the stocks already in the trades. **If a past
split was already fixed by hand, it would count twice:** the note shows the count before and after, and the box puts it
back.

## Not included
Coins, ticker changes, mergers, and moving part of the cost to a spun-off company. Alerts that already fired falsely stay
until dismissed. If Yahoo moves the prices hours before it lists the split, the value is wrong until the next run.

## When it is judged
On the first real split of a stock held or with an alert: the count, the value and the alert, checked the same day.
