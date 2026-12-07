# +5% Chance: one list, redesigned (2026-12-07)

## Why

The page showed each morning twice: the model's top 30 ranked by the pre-market move (left) and the model's own
top 10 (right). A 58-morning study and the live mornings since Dec 2 (`pipeline/.cache/diag/plus5_combine_study.py`)
found the left list better at the top 3, 5 and 10, and no combination of the two beat it in both halves. The owner:
"go ahead, keep only the left list", then "Use the UI UX skill to design the page better".

## What was approved

Through the superdesign steps (ui-ux-pro-max guidance), each signed off by the owner:

1. Layout (ASCII, "Look good"): today's list first, then the Record, then the earlier mornings folded.
2. Theme ("go ahead"): Glass (theme_2.css), unchanged, no new colour; page tokens in
   `.superdesign/design_iterations/chance_theme_1.css`.
3. Motion ("go ahead"): cards enter as today; row hover 150 ms; fold chevron 200 ms; fold content fades up 220 ms on
   open and out 150 ms on close; height never animated; nothing moves on its own; reduced motion: instant.
4. Mockup (`.superdesign/design_iterations/chance_1.html`, sample data; "go ahead, build it").

## The page

- **Today's list** (the newest morning, a card): heading = the day, "US$100 at the open each"; the order line
  (ranked by the pre-market move, or the model's order on a fallback morning or a morning with no reading); the top
  10 as listed. Columns: #, Stock (symbol and name), Pre-market (its own column now: the move, coloured, over its
  price and time; "No trades" / "Unavailable" / "—" without one), Chance of +5% (over "Model #N of 30"), Likely
  high (over "Reached it" / "Below it" once settled), Previous close (over its change), Result. Faint dashed
  "Top 3" and "Top 5" lines after ranks 3 and 5, matching the Record's rows (a reading aid, not a mark of a buy).
  The likely-high note under it, once on the page.
- **Record** (a card): a small table, rows Top 3 / 5 / 10, columns Reached +5%, Reached likely high, Before costs,
  After the spread (US$100 a pick). Under it, folded and closed: the same table for the pre-market order against
  the model's own order on the same mornings. Then the small print as before (the day the order changed, the weekly
  test, the 58-morning study, the model's age).
- **Earlier mornings** (a card): one fold per morning, closed: the day, "Top 3: X of Y reached +5%" and the top 3's
  total after the spread; open, the same table as today's.
- **Phone** (under 768 px): each pick becomes a stacked block (stock and pre-market on top, then chance and likely
  high, then previous close and result), each value under a small label; the Record's rows and the folds stack the
  same way. Nothing scrolls sideways.

## Removed

The model's list beside each morning (`ChanceMorning`'s two-list mode, `.ch-two`; the class `.ch-order` now names
the order line) and the helpers only
it used: `PREMARKET_ORDER_TITLE`, `MODEL_ORDER_TITLE`, `hasBothOrders`, `modelTop`, `listedLine`. The pipeline is
unchanged: it still stores all 30 with their model rank, so the comparison in the Record keeps working.

## Not changed

The data loader, the pipeline, the notice under the heading, the empty state, the copy of the intro, the study,
test and model lines. Display only: nothing here places an order.

## Calls made while building (mine)

- The pre-market cell on a phone carries a small "Pre-market" label like every other value (the mockup left it
  off; without it the move can be read as the day's change).
- The order line shows on every morning, including ranked ones ("Ranked by the pre-market move: the top 10 of the
  model's 30."), so an opened earlier morning says how it was ranked.
- A morning with no settled top 3 folds to "Top 3: no settled picks".
- The "Top 3" / "Top 5" lines are drawn only when a later rank follows (a morning of 3 picks has none).
- Until a morning ranked by the pre-market move has settled picks, the Record shows one line saying so instead of an
  empty comparison fold.

After the final review (same day):

- From 768 px the column heads may wrap ("Chance of" / "+5%") and an opened fold's table is indented only from
  1200 px, so the seven columns fit at 768 and at 1024 (where the sidebar appears) without scrolling sideways; the
  e2e test checks every table at 390, 768, 800, 1024, 1080 and 1440 px.
- Both tables carry explicit table roles, so screen readers (Safari's in particular) still hear the column heads
  when the phone layout turns the rows into grids; each Record row's label is its row header.
- Table rows hover with the page's `--ch-row-hover` token, as in the mockup; the fold's count is bold, as in the
  mockup; the folds' counts and totals line up down the card.
- Copy: "Unavailable" sits over "lookup failed" (or "move not known"); the fallback line no longer says "this
  morning", because it also shows inside earlier folds; the "—" of a morning before the reading is read aloud as
  "No reading".

## Added the same day: price now and the day's high (owner)

The owner, after the push: "one more column to the list showing Price now and how much % up it is or down since
the market open, and when the result says +5% reached it should also show how much max it reached".

- **Price now** (today's list only, before Result): the live price over its change since today's 9:30 AM open
  ("+3.6% since open", coloured). Same Yahoo lookup and schedule as Spike watch's Now column: asked when the page
  opens, every minute in the list day's session while the tab is in view (from the open when opened before it),
  and on a Refresh button in the list's head; never stored. Before the open: "No trades yet today". The update loop
  now lives in one shared hook (`components/useLiveNow.ts`) used by both pages.
- **Result**: a pick that reached +5% also shows the day's high above the open ("high +8.6%").
- **Layout**: the live table needs about 700 px, so a pick table now stacks into blocks whenever its own box is under
  760 px (a container query), not only on a phone: today's list and the earlier mornings stack together on a tablet
  or a narrow window. With the live column, price now and result come second in each block.

## Added the same evening: Model top 10, a page of its own (owner)

After Dec 7, when the model's own top 3 (FGL, NCI, IZM) all reached +5% and the pre-market order's top 3 got 2 of 3,
the owner: "create a new page below the +5% chance show the model's top 10 like the 5% chance page".

- **Model top 10** (`/chance-model`, in the menu right after +5% Chance): the same stored picks and the same layout,
  in the model's own order by chance (`modelOrderOf`: the stored model rank, or the rank on Dec 1, which was listed in
  the model's order). Each row shows its place on +5% Chance ("Listed #9 of 30") under the chance; today's list has
  the same Price now column.
- Its Record counts the model's own top 3 / 5 / 10 on every morning since the first list; the folded comparison is
  "Against the pre-market order" with the model's rows first. Its earlier mornings fold to the model's top 3.
- +5% Chance is unchanged. Both pages read the same rows, so the two records can be compared side by side as the
  live mornings add up.
