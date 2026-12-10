# Forecast results from the close and from 8 PM: design (short)

Date: 2026-12-10. A display change on the Pre & after hours page, approved by the owner in conversation.

## Intent

The owner reads moves the way a broker shows them: from where the previous part of the day ended. On Dec 10 the
Pre-market forecast's #1, TOPP, read "high +0.0%" because its result ran from its first pre-market trade (4:00 AM,
already +103% from the close), while the owner had seen it far higher overnight. The owner's words: "the after hours
should show after market ends which is 4pm and the pre should show after after hour market ends which is 8pm", and
"don't put the spike word".

## Goals

1. **Pre-market forecast rows run from 8 PM.** The base is the 8 PM price: the last after-hours trade by 8 PM (the
   stored `ah_price`, at `ah_at`), or T's close when the stock had no after-hours trade.
   - The start column becomes "8 PM price": that price, its New York time (the after-hours trade's bar end) and its
     change from T's close; with no after-hours trade, T's close, marked "close · no after-hours trade".
   - The result column becomes "From 8 PM": the high and the 9:25 change against the 8 PM price, computed from the
     stored numbers (R raised by the stored high, and the stored end, over the base).
2. **After-hours forecast rows run from the 4 PM close.** The base is T's close.
   - The result column becomes "From the 4 PM close": the high and the 7:55 change against T's close (P0 raised by the
     stored high or end, over T's close).
   - The Likely high column is shown against T's close as well (P0 raised by the likely high, over T's close), so one
     row reads one way. The 4:10 PM price column stays: it is when the list comes out.
3. **No spike word in the rows.** A settled row shows only its high and its end change. The other results keep their
   labels (no trade, split, no price, not settled yet).
4. **The record's medians move to the same bases:** Median at 9:25 and Median high from 8 PM on the Pre-market
   forecast; Median at 7:55 and Median high from T's close on the After-hours forecast.
5. The page's notes and the record's explanation say the new bases.

## Calls made (the owner can correct them)

- The after-hours high still counts from 4:10 PM on, only measured against the 4 PM close: the stored results do not
  keep the 4:00 to 4:10 bars, and a move in those ten minutes happens before the list exists.
- The record keeps its spike counts and each night's folded line ("1 of 3 spiked"), and "Reached likely high" is
  unchanged (it compares the same high and likely high on any base). Each card's description keeps saying what the
  chance predicts (a spike from the first pre-market trade, or from the 4:10 PM price), because the chance column
  still means exactly that.
- The high's tooltip (the high from T's close) goes: the row now shows one base only.

## Non-goals

No change to the models, the jobs, the stored data, a migration, or what the chance predicts. No 8 PM to 4 AM
(overnight) prices: Yahoo has none. No 4:00 to 4:10 PM bars.

## Anti-goals

A row that mixes bases. Any wording that suggests the chance now means a move from 8 PM or from the close.

## Approaches

- **A. Display only, from the stored numbers (chosen).** Every number is derivable from what each row already stores;
  web only.
- B. Store new from-close and from-8 PM highs at settle time (a migration and a job change; it would also count the
  4:00 to 4:10 bars). More work for little gain.
- C. Move the spike test itself to the new bases. It changes what the models were trained and tested on; it would need
  new studies. Rejected.

## Edge cases

- No after-hours trade (`ah_bars` 0 or `ah_price` null): the base is T's close.
- An unknown part (a null price, a base of 0 or less): that number is left out, as today; a settled row with no number
  left shows a dash, never a word.
- No pre-market trade, a split, no price, not settled: the row keeps its label; no numbers.
- Price now (built): on the Pre-market forecast its second line is the change since the 8 PM price ("+6.7% since
  8 PM"), so the row reads from one base; the After-hours forecast's is unchanged (its change from the close, as a
  broker shows it).

## Left to the builder

The exact helper shapes and names, reuse of the existing formatting helpers, the data loaders' columns (the
Pre-market rows need `ah_price` and `ah_at` if they do not load them yet), and the tests.
