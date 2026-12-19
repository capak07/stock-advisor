# +5% Chance: the Short surge pill (design, 2026-12-19)

Owner: "Find more ways to make the lists better, Research a 1000 times if you have to", then "When you find
something, approve all the plans and use subagent driven to implement and push everything and apply migrations if
needed." This design is approved under that instruction.

## Why
A pre-registered research sweep (2026-12-19; 114 cells in round 1, each with a discovery half, a confirmation half and
a Bonferroni bar) tested new kinds of information on the lists. One cell passed and held in a check on later data:

- The stock's FINRA short-sale share of volume on the session before the list day (T), compared with its own average over
  the 20 sessions before T. When it is 12.3 points or more above that average, the +5% Chance top 3 reached +5% above the
  open more often.
- Set on 2021 to 2023 (61% vs 57%), checked on 2024 to Oct 8 2026: 77.8% (427 stocks) vs 65.8%, gap +11.9 points, z 5.0,
  +10.0 and +13.6 points in each half.
- It is not the 8:20 move in disguise: within the same 8:20-move band the gap stays (about +10 points in 2024-2026,
  +3 in 2021-2023); above a +40% move it adds nothing.
- Later mornings (Oct 9 to Dec 14 2026, 45 mornings, not used to set it): 86.8% (38 stocks) vs 78.5% (79); the #1
  alone 91.7% (12) vs 79.2% (24).
- Limits: renamed stocks could not be matched in old files (about a fifth of past rows had no value); the effect was
  weaker in 2021-2023. This live record is the real test.

## Goal / non-goals
- Goal: show a "Short surge" pill on the +5% Chance list's ranks 1 to 3 when the rule holds, with its own live record
  line, as Best and Strong have.
- Non-goals: no change to the list's order, to Best or Strong, to the morning email (its trigger stays Best/Strong),
  or to the Model top 10 page.
- Anti-goal: never block or delay the list. If FINRA is down or slow, the list is stored without the reading.

## The rule (exact values)
- svr(day, symbol) = ShortVolume / TotalVolume from FINRA's consolidated file
  `https://cdn.finra.org/equity/regsho/daily/CNMSshvolYYYYMMDD.txt` (pipe-separated, header
  `Date|Symbol|ShortVolume|ShortExemptVolume|TotalVolume|Market`). TotalVolume under 10,000 shares: no value.
- T = the last US session before the list day (`d` in `plus5_stage`).
- short_ratio = svr(T, symbol). short_dev = short_ratio minus the mean of svr over the 20 US sessions before T,
  needing at least 10 of them with a value; otherwise short_dev is null.
- Short surge = the morning is ranked by the pre-market move (`rankedByPremarket`), the stock's rank is 1, 2 or 3, and
  short_dev >= 0.123. A stock can carry Short surge together with Best or Strong.

## Pipeline
- A new module `advisor/plus5/short.py`: fetch the 21 files (T and the 20 sessions before it), keeping only the day's
  30 symbols; compute short_ratio and short_dev per symbol. Plain httpx, a short timeout per file, a couple of retries,
  a few files in parallel. A missing file (holiday, not yet out) counts as no value for that day.
- `plus5_stage` adds `short_ratio` and `short_dev` to each listed row after `_ordered`, before the one write
  transaction. Any failure: both null on every row and the summary names it under `short_error`; the list is stored.
- Migration `0037_plus5_short.sql`: `plus5_picks` gets `short_ratio numeric` and `short_dev numeric` (nullable).
  The store's column allow-list takes both.

## Web (+5% Chance page)
- Data: select `short_ratio, short_dev`; `ChancePick` gets `shortRatio`, `shortDev` (numbers or null).
- `lib/chance.ts`: `SHORT_SURGE_DEV = 0.123`, `SHORT_SURGE_TOP = 3`, `isShortSurge(p, morning)`,
  `shortSurgeRecordOf(picks)` = settled Short-surge stocks and how many reached +5% and +10% above the open (their day
  high, `dayHighPct`), each pick once by id.
- The pill reads "Short surge", styled like the Strong pill but distinguishable, on ranks 1 to 3 only; its tooltip is
  SHORT_SURGE_LINE. The record shows a Short surge line beside the Best and Strong lines.
- SHORT_SURGE_LINE (exact copy): "Short surge: a top-3 stock whose short-sale share of yesterday's volume (FINRA) was 12
  or more points above its own 20-day average. Set on 2021 to 2023 and checked on 2024 to Oct 2026 before it was built:
  top-3 stocks with it reached +5% above the open on 78%, those without on 66%; on the 45 mornings after, 87% vs 79%.
  Past days, not a forecast."

## Left to the builder
Module layout inside `short.py`, the exact pill colour (cold, low-colour palette as the rest of the page), test fixture
shapes, and where the record line sits relative to Best/Strong.
