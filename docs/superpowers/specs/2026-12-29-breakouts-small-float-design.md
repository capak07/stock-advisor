# Breakouts: the "Small float" mark (design, 2026-12-29)

## Why

A check on the Breakouts page (2026-12-29) asked what the day's best alerts share. One trait held up: a small float.
On 828 replayed alerts from Oct 1 to Dec 21 2026 that had a float reading, alerts whose float was worth under US$5M at
the last close reached +20% above the alert price on 38%, the others on 22% (+50%: 18% against 8%), in each of the
three months and inside the other groups (first 3 alerts, 20x volume, thinly traded). It is not better than the
page's existing facts (first alert 56%, first 3 alerts 48%, a gap of 30% or more 46%), such alerts also closed lower
(typically 6% under the alert price, against 3% under), and buying every one lost money either way. So this is an
add-on fact on an alert, not a rank, a pick or a rule to trade.

## What is built

1. Each alert gets a float reading, once, at the check that stores it (or the next ones when Yahoo does not answer).
2. The page marks an alert "Small float" when its float was worth under US$5M at the last close, on the day's first
   alert, in the day's table and in the record, and the record counts how the marked alerts did against the rest.
3. The first-breakout email says so when the reading is there in time. The email is never delayed for it.

Display only. Nothing here places an order, and nothing says what a price will do.

## Non-goals

- No change to the alert rule, the order of the alerts or which alert is emailed.
- No float for alerts stored before this ships (a backfill is a separate, owner-approved step).
- No write to `spike_floats`: Spike watch owns that table. This job only reads it.

## Data (migration 0047)

`breakout_alerts` gains four nullable columns:

| column | meaning |
| --- | --- |
| `float_shares` numeric | the float (shares free to trade), when known; > 0 |
| `float_source` text | `yahoo` (read at the alert), `saved` (a `spike_floats` reading at most 30 days old), `none` (answered, no float), `unknown` (no answer and no saved reading); null until read |
| `float_value` numeric | `float_shares` x `prev_close`, US dollars; null without either |
| `float_at` timestamptz | when the reading was stored |

A row is "small float" when `float_value` is not null and under 5,000,000.

## The job

- After each check has stored its alerts, the job reads the float of every alert of the day whose `float_source` is
  null: Yahoo's `floatShares` through `advisor.spikes.floats.YahooSummary` (its own session and crumb, opened at the
  first need and kept for the run) and `yahoo_float_pass`.
- An alert Yahoo does not answer for is asked again at the next check, at most 3 checks a run. After the third, a
  saved `spike_floats` reading is used when it is at most 30 days old (`advisor.spikes.floats.resolve`), else the
  source is `unknown`. Both are final: the row is not asked again.
- A reading never stops a check, an alert or the email, and the email waits for the first alert's reading only (about
  15 seconds at most). Every failure is tried again at the next check: a single read that times out or is refused is
  logged as the float pass's own warning, and a lookup that raises (for example, the session will not open) as one JSON
  line (`float_error`).
- Before migration 0047 is applied the job skips the readings and says so in its summary (`floats_skipped`). Apply the
  migration outside 9:30 AM to 4:00 PM New York time, because a Breakouts job already running would fail.
- The first-breakout email adds one line when the first alert is a small float at the moment the email is built.

## The page

- `Small float` chip beside the symbol (the day's table and the record) and one line on the day's first alert:
  "Small float: about 1.2M shares free to trade, worth US$3.1M at the last close." A reading from a saved value adds
  "(read Dec 12)"-style wording only in the tooltip.
- The chip's tooltip and the record's fixed line carry the replay's figures (above), ending "Past days, not a
  forecast."
- The record adds a count over the alerts it shows that have a reading: "Small float: 9 of 21 reached +20% after the
  alert; the others with a float reading, 14 of 60."
- One note explains the reading: Yahoo's count, read once at the alert, can be out of date after a share sale or a
  split; alerts from before the reading existed have none.
- Before migration 0047 is applied the page loads as it does today (no chips).

## Approaches considered

1. **Read at the alert, store on the row (chosen).** The record then grades exactly what the page showed.
2. Compute on the page from `spike_floats`: no migration, but that table covers only Spike watch candidates, and a
   later reading would change an old alert's mark.
3. A pill from the evening float job: too late, the alert is in the morning.

## Risks

- Yahoo's float can be stale after a share sale or a reverse split. Said in the notes; the saved fallback is at most
  30 days old.
- The replay's figures are from one quarter. The record's own count is the live check.
