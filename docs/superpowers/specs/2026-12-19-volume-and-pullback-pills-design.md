# Four more pills: Heavy volume and Wide range (+5% Chance), Pulled back and Wide range (After-hours flags) (design, 2026-12-19)

Owner: "Find more ways to make the lists better, Research a 1000 times if you have to", then "When you find
something, approve all the plans and use subagent driven to implement and push everything and apply migrations if
needed." This design is approved under that instruction. It builds on the Short surge pill
(docs/superpowers/specs/2026-12-19-short-surge-pill-design.md), which ships first.

## Why
The same pre-registered sweep (rounds 2 and 4; Bonferroni bars 0.05/151 and 0.05/239; discovery 2021-2023, or before
June 2026 for flags; confirmation after) passed these, each held after controls for the known signals (the 8:20 move
or the move at the flag, model rank, dollars, minutes to the flag), and each held in a pre-registered check on later
days (+5% list: 45 mornings Oct 9 to Dec 14 2026; flags: 6 nights Dec 10-17 2026, 285 replayed flags). The same two
measures failed their later-day checks on the Model top 10, so nothing changes there.

- **Heavy volume** (+5% top 3). Pre-market dollars on the list day divided by the stock's median full-day dollars
  (Alpaca daily bars, which include pre-market and after hours) over the 20 sessions up to T, at 3.54 or more.
  2021-2023: 76.1% vs 53.4% reached +5% above the open; 2024 to Oct 8 2026: 79.3% (1,062) vs 60.2%, z 9.1. Within
  the same 8:20-move band about +13 points in both halves. Later mornings, bars closed by 8:00 (what live code sees):
  85.7% (77) vs 73.2% (56). Limit: the share over the line has grown (17% in 2021, 66% in 2026), so most top-3 rows
  carry it; its absence is the stronger signal.
- **Wide range** (+5% top 3). The pre-market range (highest guarded high minus lowest low, 4:00 AM to the list)
  divided by the pre-market VWAP, at 0.268 or more. 2021-2023: 75.8% vs 54.9%; 2024 to Oct 8 2026: 80.6% (896) vs
  62.3%, z 9.5. Within the same Heavy volume split still +11 points in both halves; within the same 8:20-move band
  +8 / +12. Later mornings (bars closed by 8:00): 86.7% (60) vs 75.3% (73); with Heavy volume too 89.1% (55), Heavy
  volume alone 76.0% (25).
- **Pulled back** (flags). The flag price divided by the highest guarded five-minute high since T's close, at 0.914
  or less. Before June 2026: 33.9% vs 16.9% reached +20% above the flag price; after: 36.2% (1,245) vs 18.7%, z 11.1.
  Later nights: 25.0% (64) vs 19.0% (221). It adds mostly when the range is not wide.
- **Wide range** (flags). The range since T's close (highest guarded high minus lowest low, bars closed by the flag)
  divided by the VWAP since the close, at 0.313 or more. Before June 2026: 39.5% vs 15.5%; after: 39.9% (1,212) vs
  17.6%, z 13.3; holds within bands of the move at the flag (+16 / +13), the dollars (+24 / +18), the minutes to the
  flag (+23 / +21) and the Pulled back split (+21 / +18). Later nights: 30.0% (70) vs 17.2% (215).
- Flags are a thin later sample (6 nights): the 20-night check is the real test.

## Goal / non-goals
- Goal: "Heavy volume" and "Wide range" pills on the +5% Chance ranks 1-3; "Pulled back" and "Wide range" pills on
  After-hours flags; each with its own live record line, styled and worded like Short surge.
- Non-goals: no change to any list's order, rule, floors, email, Best/Strong/Short surge, the flags' thin mark, or the
  Model top 10 page.
- Anti-goal: never block or delay a list. Without Alpaca keys, or when Alpaca fails or is slow, the rows are stored
  with null readings and the summary says why.

## The rules (exact values)
- Pre-market bars (+5% list): Alpaca SIP five-minute bars (raw) of the list day, start >= 4:00 AM ET and end <=
  min(8:00 AM ET, now - 16 minutes) (8:00, not 8:20: changed at the final review so live code reads exactly the bars
  the later-mornings check and the copy use), with volume > 0. Price of a bar = vw if vw > 0 else close.
  - `pm_dollars` = sum of volume x price; 0 when there are none.
  - `vol_ratio` = pm_dollars / the median of volume x price over the last 20 Alpaca SIP daily bars (raw) dated on or
    before T (T = `d` in `plus5_stage`); null with fewer than 10 such bars or a median of 0.
  - `pm_range` = (max guarded high - min low) / VWAP (sum volume x price / sum volume); guarded high = high, or
    max(open, close) when high > 2 x max(open, close); null with fewer than 2 bars.
  - Heavy volume: the morning is ranked by the pre-market move, rank 1-3, `vol_ratio >= 3.54`
    (`HEAVY_VOLUME_RATIO`). Wide range: same gating, `pm_range >= 0.268` (`WIDE_RANGE_MIN`).
- Flag bars: the SIP five-minute bars the flags job already reads for the dollars (from T's close, raw): the window
  bars complete at `met_at` (`results._complete`), with the flags' existing guarded high (`results._high`, each bar
  with the close of the bar before it).
  - `pullback` = the last of them's close / their max guarded high; null without such a bar. Pulled back:
    `pullback <= 0.914` (`FLAG_PULLBACK_MAX`).
  - `ah_range` = (their max guarded high - their min low) / their VWAP (price = vw if vw > 0 else close); null with
    fewer than 2 bars. Wide range: `ah_range >= 0.313` (`FLAG_WIDE_RANGE_MIN`).
  - (The study's flag guard used the bar's own open and close; the existing guard differs only on bad prints.)

## Pipeline
- New `advisor/plus5/volume.py`: one Alpaca fetch of five-minute bars (list day 4:00 AM to the end above) and one of
  daily bars (list day - 45 days to T), both `feed=sip`, `adjustment=raw`, the overnight module's batch/page constants,
  keys from the environment; `readings(...) -> (fields, error)` never raises; without keys `({}, "no Alpaca keys")`.
- `plus5_stage` adds `pm_dollars`, `vol_ratio` and `pm_range` to each listed row next to the short readings, under
  the same 60-second budget pattern; an error goes in `counts["volume_error"]`.
- `.github/workflows/run.yml`'s pipeline step gets `ALPACA_API_KEY_ID` / `ALPACA_API_SECRET_KEY` from secrets (they
  already exist for the flags and extended workflows).
- Flags: `SipBar` gains `low` and `vw` (parsed from Alpaca's `l` and `vw`, with defaults so existing constructors still
  work); `results.pullback_by` and `results.range_by`; `fill_dollars` writes both with the dollars
  (`store.set_dollars` gains them, still once per flag).
- Migration `0038_volume_pullback.sql`: `plus5_picks` gets `pm_dollars`, `vol_ratio`, `pm_range numeric`;
  `afterhours_flags` gets `pullback`, `ah_range numeric` (all nullable, `add column if not exists`). Store allow-lists
  take them.

## Web
- +5% Chance: `ChancePick` gets `pmDollars`, `volRatio`, `pmRange`; `isHeavyVolume(p, morning)`,
  `isWideRange(p, morning)` (same gating as `isShortSurge`); record helpers sharing Short surge's counting (settled,
  reached +5% / +10% above the open); pills "Heavy volume" and "Wide range" in the listed order view only, tooltips
  HEAVY_VOLUME_LINE / WIDE_RANGE_LINE; record lines beside Short surge.
- After-hours flags: `FlagRow` gets `pullback`, `ahRange`; `isPulledBack(row)`, `isFlagWideRange(row)`; pills "Pulled
  back" and "Wide range" beside the symbol (thin flags too), tooltips PULLED_BACK_LINE / FLAG_WIDE_RANGE_LINE; one
  record line per pill: settled flags with the pill reaching +20% from the flag price, against the other settled
  flags with that reading.
- HEAVY_VOLUME_LINE (exact): "Heavy volume: a top-3 stock whose pre-market dollars traded by 8:00 were at least 3.5
  times its usual full-day dollars (median of the last 20 sessions). Set on 2021 to 2023 and checked on 2024 to Oct
  2026 before it was built: top-3 stocks with it reached +5% above the open on 79%, those without on 60%; on the 45
  mornings after, 86% vs 73%. Most top-3 stocks carry it now. Past days, not a forecast."
- WIDE_RANGE_LINE (exact): "Wide range: a top-3 stock whose pre-market range by 8:00 (highest high to lowest low) was
  at least 27% of its average pre-market price. Set on 2021 to 2023 and checked on 2024 to Oct 2026 before it was
  built: top-3 stocks with it reached +5% above the open on 81%, those without on 62%; on the 45 mornings after, 87%
  vs 75%. Past days, not a forecast."
- PULLED_BACK_LINE (exact): "Pulled back: the flag price was at least 8.6% under the stock's highest five-minute
  high since the close. In the test such flags reached +20% above the flag price on 36%, the others on 19%; on 6
  later nights, 25% vs 19%. Past days, not a forecast."
- FLAG_WIDE_RANGE_LINE (exact): "Wide range: from the close to the flag, the stock's range (highest five-minute high
  to lowest low) was at least 31% of its average price since the close. In the test such flags reached +20% above the
  flag price on 40%, the others on 18%; on 6 later nights, 30% vs 17%. Past days, not a forecast."

## Left to the builder
Module layout, test fixtures, pill colours (cold, low-colour, distinguishable from Best/Strong/Short surge/thin and
from each other), record line placement.
