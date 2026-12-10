# After-hours forecast: in on the day's own volume (design, 2026-12-10)

Owner approval: 2026-12-10 ("yes write the design and build it"), after the confirmation study below passed. Open
points were settled without further questions; each is marked **[my call]** with its reason.
Builds on: `docs/superpowers/specs/2026-12-09-afterhours-forecast-design.md` (the 4:10 PM after-hours forecast, live
since 2026-12-09) and `docs/superpowers/specs/2026-12-09-afterhours-likely-high-design.md` (its Likely high column).

## Why

The 4:10 PM list only scores a stock that traded US$250K the session before (T-1). A stock that was quiet yesterday
and busy today is left out, and those are often the ones that run after the close. On 2026-12-09 one such stock
(T-1 about US$62K, the day itself about US$20M) was left out; the model would have ranked it third, and it then more
than doubled after 5 PM. The owner asked whether the day's own volume should let a stock in, and to build it if a
test confirmed it.

## The research (pre-registered, local only in `pipeline/.cache/diag/`)

Same 58 days as the model (2026-09-15 to 12-07, the early close 11-27 left out), same folds, same model settings.

- `extended_410_samedayvol_study`: T-1 **or** T's final daily dollar volume >= US$250K passed, but T's final daily bar
  can hold volume traded after 4:10 PM (a look-ahead), so it was not relied on.
- `extended_410_samedayvol_confirm`: T's regular-session volume from the cached 5-minute data covers only 445 of
  5,565 stocks, so most of the added stock-days could not be tested.
- `extended_410_samedayvol_confirm2` (the confirmed one): T-1 daily dollar volume >= US$250K **or** T's
  regular-session dollar volume >= US$250K, from Yahoo's hourly bars (known by 4:10 PM; all 8,471 stock-days in
  question covered).
  Stock-days 112,515 -> 121,819, spikes 488 -> 702. Out-of-fold top-10 spikes a fold: 86 and 58, against the shipped
  model's 64 and 40, the plain 4:10 movers' 17 and 21 and the plain 3:30 movers' 74 and 44; Brier skill +0.095 and
  +0.062; above random's 95th percentile in both. Pooled, the top 10 spiked 144 of 580 (24.8%, from 17.9%); ranks 1-3
  60 of 174, ranks 4-10 84 of 406. Medians from the 4:10 price: all top-10 names highest +6.7% and 7:55 PM +0.0%; on
  a spike +19.1% and +8.7%.
- The look-ahead was real: 991 of the first study's added stock-days had under US$250K in the regular session and
  held 109 spikes; they are out of the confirmed rule.
- **Correction (2026-12-10, after the final review).** confirm2's dollar volume was not on one split basis: Yahoo's
  hourly closes come back split-adjusted and its hourly volumes as traded, so on a stock-day followed by a reverse
  split inside the cached window, the sum of close x volume was the true dollar volume divided by the split ratio
  (5x to 30x too big). 1,666 of its stock-days were in only through a later split's factor, which no live build can
  see. confirm2 now multiplies the sum by the ratios of the splits dated after T (as the price band already did),
  and prints an integrity check: on the 6,057 covered stock-days with a later split, hourly volume x that factor
  over T's daily bar volume falls outside 0.5-2 for 346 (345 under 0.5: about 155 are four stocks whose daily
  rows Yahoo had not adjusted for the split, left out by the 15% check either way; in the rest the daily bar also
  holds the extended hours), against 5,809 without the factor. Re-run on the corrected basis it is still
  **CONFIRMED** (every check in
  both folds). Old -> corrected: stock-days 121,819 -> 120,153 (1,666 left the universe, 24 of them spikes; none
  joined); spikes 702 -> 678; top-10 spikes a fold 86 and 58 -> 85 and 58, against the shipped model's 64 and 40,
  the plain 4:10 movers' 17 and 21 -> 17 and 22 and the plain 3:30 movers' 74 and 44 (unchanged); Brier skill
  +0.0953 and +0.0617 -> +0.0978 and +0.0648; pooled 144 -> 143 of 580 (24.7%); ranks 1-3 60 -> 57 of 174, ranks 4-10
  84 -> 86 of 406; medians over all top-10 names highest +6.7% -> +6.6% (7:55 PM +0.0% both), on a spike +19.1% (both)
  and +8.7% -> +8.6%; the first study's added stock-days out of the rule 991 (109 spikes) -> 1,044 (125 spikes). The
  numbers in the bullet above are the first run's, kept as the record the owner approved on.
- Caveats carried onto the page: the same 58 days again, not a new sample; 60 days of Yahoo data and today's stock
  list. The check on new days is the 20-night check (below).

## Goals, non-goals, anti-goals

- Goal: a stock is scored for the 4:10 PM list when it traded US$250K the session before **or** in the day's own
  regular session, with everything downstream of that universe retrained and re-checked before it ships.
- Goal: the card says which stocks are in on the day's volume, quotes the retrained model's test numbers, and counts
  its record and its 20-night check from the first night of the new list.
- Non-goals: no new inputs to the model; no change to the price band, the split and 15% checks, the spike rule, the
  timing (4:10 build, 4:45 limit, 8:30 PM settle), the stored columns or the Pre-market forecast; no migration; no
  rebuild or re-score of nights already stored.
- Anti-goals: test numbers on the page that are not the shipped model's; a live volume that means something else
  than the one the model was trained with; wording that reads as advice or a promise.

## What gets built

### The rule (pipeline, `afterhours_rule.score`)

- A stock passes the dollar-volume part of the band when T-1's daily dollar volume (close x volume) is a finite
  number and either it is >= US$250,000 or T's dollar volume is >= US$250,000. T's dollar volume = T's volume x T's
  close. Everything else in `score` and its order of reasons is unchanged; a stock out on both counts is still
  "band". **Corrected 2026-12-10:** T's volume is as traded, so T's dollar volume is T's volume x T's close x the
  ratios of the splits dated after T (as the price band un-adjusts P0; a live build holds no later split, so the
  factor is 1 live and matters for replayed days, the fixtures and the study). A T-1 dollar volume below 0 is no
  volume: the stock is "band".
- **[my call]** A stock with no usable T-1 daily bar stays out even with a busy day, exactly as the confirmed study
  (its inputs need T-1).
- **[my call]** The sixteen inputs do not change: `log_dv` and `rel_dv` still read T-1's dollar volume, as in the
  confirmed study (the rule widens who is scored, not what is read). A T-1 volume of 0 leaves both missing (the
  model's training median), as the study turns its infinities into missing values; today that case cannot occur.
- A volume that is missing, negative or not a finite number counts as no volume.

### The day's volume, live and in training **[my call: one quantity on both sides, no extra request]**

- Live: `meta.regularMarketVolume` x `meta.regularMarketPrice` from the build's own Yahoo spark answer (the scan
  already reads both; checked 2026-12-10: the answers carry the field, and for two stocks it was within about 1%
  of the final daily bar). No new request.
- Training: the sum of T's hourly regular-session volumes (confirm2's bars: starting from 9:30 AM and before T's
  close, with a close above 0 and a volume) x T's daily close. An hourly answer that cannot be read: no day volume,
  the stock-day qualifies only on T-1.
- This is not confirm2's exact quantity (it summed close x volume hour by hour), so the retrain gate below is run
  on this one before anything is written.
- **Correction (2026-12-10):** the first retrain multiplied the as-traded hourly volume by the split-adjusted daily
  close, the same mixed basis as confirm2 (see the research's correction): 1,667 stock-days (24 spikes) were in its
  universe only through a later reverse split's factor. The training quantity is now T's hourly regular-session
  volumes x T's daily close x the ratios of the splits dated after T, as traded, the same as the live
  `regularMarketVolume` x `regularMarketPrice`. The gate, the model, its calibration, the likely high, both fixtures
  and the notes were re-run and regenerated from it; the numbers under "The retrain's numbers" are the corrected
  runs'. The parity fixture keeps two such stock-days as "band: in only through a later split's factor", and a test
  checks every kept case in on the day's volume alone against T's own daily row (at most 2x its close x volume).
- **Missing live field:** a stock whose answer has no usable `regularMarketVolume` qualifies only on T-1. The build's
  summary counts them (`no_day_volume`, among the stocks asked for daily bars) and the stocks scored on the day's
  volume alone (`sameday`). **Added 2026-12-10:** a volume of 0 counts there too (every stock asked traded by
  3:25 PM, so 0 is Yahoo not answering; it still qualifies on T-1 only), and when `no_day_volume` is more than 5% of
  the stocks asked the run logs one warning line.

### The retrain (local scripts in `.cache/diag`, copies of the existing ones; the existing ones are never edited)

1. **M410, same sixteen inputs and settings**, on the new universe. Before any file is written the out-of-fold gate
   must hold in both folds, test fold only: top-10 spikes above the shipped model's 64 and 40, above the plain 4:10
   list and the plain 3:30 list on the new universe, Brier skill > 0, above random's 95th percentile, at least 40
   spikes in the sample. The script first reproduces the shipped numbers on the old universe (112,515 stock-days,
   488 spikes, 64 / 40). Any miss: stop and report; nothing is written.
2. The final model on all 58 days, its isotonic calibration on the pooled out-of-fold chances with the same
   top-step rule (merged until the top step holds at least 20 out-of-fold stock-days), the module
   `afterhours_model.py` with `VERSION = "m410-2026-12-10"`, and the parity fixture (now with each case's day volume
   and with stock-days that are in on the day's volume alone). The wide parity run (the repo's rule against the
   study on thousands of stock-days) must pass.
3. **The likely high** (its inputs include the model's logit, and its training set is each night's top 30 by the
   model). **[my call]** Its study's pass bar (P1 to P3 of the likely-high design) is re-run on the new rows first,
   because the card's note quotes that study's numbers and they must be the shipped model's; a fail stops the work
   for a report. Then the frozen median model is refitted, with `VERSION = "m410-high-2026-12-10"`, its tested range
   (`LOWS`, `HIGHS`, margin still 10%) from the new training set, and its fixture.
4. Each script prints a block of the numbers the card quotes; the build pastes them under "The retrain's numbers"
   at the end of this file, and the card's notes are written from that block only.

### The record and the 20-night check **[my call: both start again]**

- The new list is a different model on a different universe, and the plain 3:30 movers list it is checked against
  is drawn from the same wider universe, so nights of the earlier model are not comparable. The 20-night check and
  the card's record count only the nights built by the model now live; the pre-set rule itself is unchanged (first
  20 complete nights, the model's top 10 must have caught more spikes than the movers' top 10, a tie fails).
- Pipeline: the check counts the first 20 built nights whose stored `model_version` is the running model's.
- Card: the live model is the newest night's `model_version` **[my call: no version constant to keep in step in two
  languages]**. When earlier nights of another model exist, the record's label reads "since Dec 11" (the first night
  counted) and one line under the check says how many earlier nights are left out. Those nights stay under Earlier
  forecasts, as stored.

### The card (web, `/extended`)

- **Why:** a stock whose stored T-1 dollar volume is under US$250K can only be on the list through the day's volume,
  so its second Why line ends "· in on the day's volume". **[my call]** T's dollar volume itself is not stored or
  shown: that would need a migration, and the brief asks for none. If the owner wants the figure, it is one nullable
  column later.
- **Notes:** the test numbers become the retrained model's (the retrain's block), the likely-high note's numbers
  the re-run study's, and one note is added: what qualifies a stock, that the second way was added on the same 58
  days, and that the 20-night check started again. Twelve notes. **2026-12-10:** eleven: the note "the move in the
  first ten minutes after the close adds little" was re-checked on the retrained model and no longer holds by the
  reading set before the run (the 15 inputs without the 4:10 move at least 90% of the model's pooled top-10 spikes;
  the first study had 96 of 104), so it is dropped (block below).
- Nothing else on the card changes.

## Go-live

- **No migration.** `afterhours_forecast.dollar_volume` stays T-1's (it may now be under US$250K, or 0).
- **Go-live check, before the push** (the controller runs it with network; not an implementer task). On a full
  session day T: at about 4:11 PM New York time, one spark pass with the build's own query and reader over the US
  stock list, keeping each stock's `regularMarketVolume` and close on T; after 4:30 PM, Yahoo's hourly bars for the
  in-band stocks (answered on T, a regular trade by the 3:25 bar, price by 4:10 in US$0.20-20). Pass = the field is
  usable for at least 95% of the in-band stocks **and** the median of (live volume / hourly regular-session volume)
  over the in-band stocks with both is within 0.9-1.1. **[my call]** The ratio is taken against the training
  quantity (both sides x the same close), so it tests exactly what the model was trained with; also reported, not
  judged: the 10th and 90th percentile of the ratio, and how many stocks land on different sides of US$250K.
  A fail means no push and a report to the owner.
- **Push** after the check passes and before 4:10 PM of the next session **[my call]**: the web shows the new notes
  at once, while the newest list is the earlier model's until that build. The owner pushes.
- **First live night:** read the run's summary (`sameday`, `no_day_volume`) and the stored night before saying it
  works: `model_version` is the new one, rows with a T-1 dollar volume under US$250K show the Why tag, every row has
  a chance, and the settle fills them.
- **Order with the forecast replay** (branch `forecast-replay`, not built): it comes after this ships and replays
  with the model and the rule on main then, i.e. the new ones. Out of scope here.

## Left to the builder

Names of the local scripts and helpers, test names, the summary keys' place, the exact markup of the "counted from"
line. Everything else above is decided.

## The retrain's numbers (filled in by the build; the card quotes these and nothing else)

Corrected runs (2026-12-10, the day's dollar volume as traded; see the corrections above). The first retrain's blocks
are replaced; its headline numbers were 121,717 stock-days and 701 spikes, 86 / 58 against the 3:30 movers' 74 / 44,
144 of 580, and the likely high's p10 / p50 / p90 +3.0% / +6.4% / +10.8%, reached 95.8% and 35.8%.

### M410 (m410-2026-12-10)

```
CARD NUMBERS (m410-2026-12-10)
  days 58 (2026-09-15..2026-12-07)
  stock-days 120,050, spikes 677 (base rate 0.564%); in on the day's volume alone: 7,535 stock-days, 189 spikes
  fold A (test newer): model 84 vs plain 4:10 16 and plain 3:30 74
  fold B (test older): model 59 vs plain 4:10 22 and plain 3:30 44
  pooled top 10: 143 of 580 (24.7%); pooled 3:30 movers: 118 of 580 (20.3%)
  ranks 1-3: 59 of 174 (33.9%); ranks 4-10: 84 of 406 (20.7%); ranks 11-30: 122 of 1,160
  median highest close after 4:10 over P0: hits +19.2%; all top-10 names +6.7%
  calibration top step: 62.5% on 24 out-of-fold stock-days (15 spikes)
  for comparison, confirm2 (hourly close x volume x after): 120,153 stock-days, 678 spikes, 85 / 58, 143 of 580
```

### The first ten minutes after the close (re-checked on the retrained model)

```
  top-10 spikes, model (16 inputs) vs the 15 inputs without the 4:10 move: fold A 84 vs 74; fold B 59 vs 47; pooled 143 vs 121 of 580 (84.6%; the first study: 104 vs 96, 92.3%)
  the note "the move in the first ten minutes after the close adds little" holds (the 15 inputs reach at least 90% of the model's pooled spikes): False
```

### Likely high

```
CARD NUMBERS (likely high, study on m410-2026-12-10's rows)
  P1 mean pinball M1 vs B1 / B2: fold A 0.03235 vs 0.03440 / 0.03375; fold B 0.03181 vs 0.03401 / 0.03444; P2 pooled d +0.00177, night bootstrap 5th percentile +0.00062; P3 reached share 50.0% (A) and 51.6% (B); VERDICT: PASS
  estimate as the card prints it (pooled test names with a trade): p10 +3.3%, p50 +6.5%, p90 +11.0% above P0
  reached their estimate: spiked 95.8% (143 names); not spiked 34.3% (391 names)
```

```
  training set: 1,602 names on 58 nights (each night's top 30 by the shipped chance, with a trade from 4:10 PM); no trade from 4:10 left out: 138
  training-set names in on the day's volume alone: 428
  lowest ah_move_410 on the training set: -0.7571 (-53.1% from the close)
```
