# Spike watch, one clear list: design

Owner, 2026-12-07: "Using the UI UX skill fix the spike watch page to show clear list and the price now column to be simple like the 5% chance and model top 10 pages". Layout, theme, motion and the mockup were each approved in turn (superdesign: `.superdesign/design_iterations/spikes_1.html`, theme `spikes_theme_1.css`).

## Intent

Spike watch should read like +5% Chance and Model top 10. Each morning's list is one clear table with a simple Price now column (the price and its change since the open). The rest of the page is quieter: the record becomes a small table, the earlier mornings and the notes are folded. No rule, ranking, data or record changes: display only.

## What changes

- **Today's list** (a card): the day; "10 of 48 listed" and Refresh; the live status line; the order line; then the columns:
  - **#**: the place in the ranking.
  - **Stock**: the symbol, linked, over the name.
  - **Why listed**, two lines:
    - line 1: the list ("List A", "List F", "Both lists") and why its shares shrank. List A rows add the split ("split 1-for-24, 15 sessions ago"); List F rows add the float ("float 0.52M"), with a small "saved" mark for a saved reading and the float's dollar value as a tooltip.
    - line 2 (muted): the heat, "Close US$2.31 · yesterday +32.3% · 5 sessions +81.0% · volume 12.4×".
  - **Pre-market**: the move (coloured) over its price and time; "No trades / before the open"; "Unavailable / lookup failed" (as +5% Chance).
  - **Price now** (today's list only): the live price over "+X% since open". The "close" and "high" lines go.
  - **Result**: unchanged (Doubled / Up 50% over the close; the close over the high; Not settled yet, No price, Void: split).
  - The separate List column goes: line 1 names the list.
- **Under the list**: one quiet line, "38 more stocks matched the rules · float known for 126 of 137 stocks with heat (Yahoo 0, saved 126) · the pre-market lookup failed for 3 of 48 stocks, so they were not ranked." The partial-float warning keeps its own line, with an amber dot.
- **Record**: a table, List A / List F / Either list across Names, Mornings, Doubled (with its %), Up 50%+, Median close, Closed up; the partial-morning line, the up-50% line, the misses line and the research line under it.
- **Earlier mornings**: one card, each morning folded to one line, "Friday, Dec 4 · 3 doubled · 3 up 50%+ · median close +3.1%"; opened, the same table without Price now and the same footer.
- **Notes**: folded. The first note says a saved float is marked "saved" in the list.
- **Narrow card** (under 760px, a container query): each stock a stacked block, as on +5% Chance: stock and pre-market; price now and result; why listed across.

## Constraints

- Reuse +5% Chance's list, record and fold styles (`.ch-*` in `styles/pages.css`), its Price now and Pre-market cells (shared, not copied) and `useLiveNow`. Glass, no new colour: gain and loss only for moves and results; amber only for the partial-float dot.
- Motion as +5% Chance: the chevron and fold content, the Refresh spin; none on price updates; all off under reduced motion.
- Explicit ARIA table roles so the stacked layout keeps its table semantics.
- Display only: nothing ordered, no recommendations.

## Approaches

1. **Reuse +5% Chance's components and styles** (chosen): extract the Price now and Pre-market cells to a shared module, give the spike table its own grid areas over the shared `.ch-` styles. One look, one place to fix.
2. Copy the chance markup and CSS under `sw-` names: faster to write, two copies to keep in step.
3. A generic list component for both pages: their columns differ too much for one component to stay simple.

## Left to the builder

Test ids keep their names where the thing they mark remains (`spike-list`, `spike-row`, `spike-now`, `spike-now-status`, `spike-order-note`, `spike-record-*`, `spike-partial-day`); the footer is `spike-foot`, a folded morning `spike-earlier`.
