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
  "band".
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
- **Missing live field:** a stock whose answer has no usable `regularMarketVolume` qualifies only on T-1. The build's
  summary counts them (`no_day_volume`, among the stocks asked for daily bars) and the stocks scored on the day's
  volume alone (`sameday`).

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
  days, and that the 20-night check started again. Twelve notes.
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

### M410 (m410-2026-12-10)

```
CARD NUMBERS (m410-2026-12-10)
  days 58 (2026-09-15..2026-12-07)
  stock-days 121,717, spikes 701 (base rate 0.576%); in on the day's volume alone: 9,202 stock-days, 213 spikes
  fold A (test newer): model 86 vs plain 4:10 16 and plain 3:30 74
  fold B (test older): model 58 vs plain 4:10 21 and plain 3:30 44
  pooled top 10: 144 of 580 (24.8%); pooled 3:30 movers: 118 of 580 (20.3%)
  ranks 1-3: 60 of 174 (34.5%); ranks 4-10: 84 of 406 (20.7%); ranks 11-30: 117 of 1,160
  median highest close after 4:10 over P0: hits +19.1%; all top-10 names +6.7%
  calibration top step: 60.0% on 25 out-of-fold stock-days (15 spikes)
  for comparison, confirm2 (hourly close x volume): 121,819 stock-days, 702 spikes, 86 / 58, 144 of 580
```

### Likely high

```
CARD NUMBERS (likely high, study on m410-2026-12-10's rows)
  P1 mean pinball M1 vs B1 / B2: fold A 0.03238 vs 0.03485 / 0.03434; fold B 0.03120 vs 0.03330 / 0.03364; P2 pooled d +0.00202, night bootstrap 5th percentile +0.00093; P3 reached share 51.0% (A) and 53.0% (B); VERDICT: PASS
  estimate as the card prints it (pooled test names with a trade): p10 +3.0%, p50 +6.4%, p90 +10.8% above P0
  reached their estimate: spiked 95.8% (144 names); not spiked 35.8% (391 names)
```

```
  training set: 1,597 names on 58 nights (each night's top 30 by the shipped chance, with a trade from 4:10 PM); no trade from 4:10 left out: 143
  training-set names in on the day's volume alone: 444
  lowest ah_move_410 on the training set: -0.7571 (-53.1% from the close)
```
