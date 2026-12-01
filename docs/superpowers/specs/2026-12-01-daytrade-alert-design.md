# Day trade #1 alert and the no-replay record — short design

**Status:** approved by the owner, 2026-12-01 ("approved, build it"). Shipped the same day with one addition the
owner asked for: the page's cards are tracked before the scan each cycle (OMH's target showed about 9 minutes late
on a 220-signal day).

**Part 1 (the ntfy alert) withdrawn the same day** (owner: "remove the ntfy notification, I always check the app at
the market / skill run"): the alert code, the test workflow and the secret's wiring are removed; migration 0022 drops
0021's columns. Part 2 (the no-replay record and chip) and the cards-first tracking stay.

## Why

On 2026-12-01 the Day trade scan's #1 was OMH: it broke out at 9:50 at $5.97 and was up 24% by 10:43. The owner:
"we exactly wanted this, now make sure this happens every day". A #1 that works every day cannot be promised (the
scan's #1 reached its target on 2 of 12 days since Nov 12), so the owner chose two things instead:

1. **An alert every trading day** with the scan's #1, so it is seen the moment it is set.
2. **A separate record of OMH-type picks**: the scan's top 3 whose replay could not run because the stock has fewer
   than 20 full days of 5-minute history. Over the coming weeks it shows whether they beat the rest.

## Goals

- One phone push a day through ntfy (owner's pick, 2026-12-01) when the scan's #1 is first set (10:00 ET on; a slow
  morning sends it when a later breakout takes #1, up to the 3:30 no-new-entries time). No #1, no message.
- The push: `Day trade #1: OMH` and
  `Broke out 9:50 at $5.97 · now $6.40 · stop $4.89 · target $8.13 (2R)` /
  `Flat by 3:55 · No replay: 9 days of history` / `A rule match; nothing is ordered.` Tapping opens the Day trade page.
- Sent once a day: the day row records when and which symbol. A failed send retries next cycle; an alert problem
  never fails a cycle or the job.
- A "test alert" workflow the owner runs by hand to check the setup end to end.
- On the Day trade page's track record, the skill's top 3 split into two rows: no replay (too little history) and
  with a replay; a "No replay" chip on those cards. Built from stored signals, so the past days count.

## Non-goals and anti-goals

- No alert for #2 and #3, none when the trade ends (later, if asked). No alerts for Runners or +5% Chance.
- Anti-goal: wording that reads as advice; more than one push a day; an alert failure stopping the scan.
- No change to the scan, the replays, the ranking or the rule.

## Approaches

- **ntfy push (chosen by the owner).** One HTTPS POST from the Day trade job; the owner installs the ntfy app and
  subscribes to a private topic. Fastest to build and to arrive; messages pass through ntfy's public server and the
  topic name is the password (kept as a GitHub secret).
- Email through a sending service: slower to notice, needs a provider account and two secrets.
- Web push from the app: most native, the biggest build (service worker, keys, iPhone home-screen install).

## The design

- **Pipeline.** `advisor/daytrade/alert.py`: the message text, the ntfy sender (JSON publish to the server root,
  priority high, click = `APP_URL` + `/daytrade` when set), `maybe_alert` (skill #1 of the day, not yet sent → send,
  then record `alert_sent_at` and `alert_symbol` on `daytrade_days`), and `python -m advisor.daytrade.alert --test`.
  `run_job` calls `maybe_alert` after every cycle; a job also remembers a successful send itself, so a failed record
  cannot make it send again within that job. `__main__` reads `NTFY_TOPIC` (and optional `NTFY_SERVER`, `APP_URL`)
  from the environment; no topic means alerts are off, said once in the job log.
- **The text.** Line one: the breakout time and entry, then `now $X` (the last tracked price; the entry when there
  is none yet) — or, when the #1 already ended, `reached the target at 9:58` / `stopped out at 10:05`; then stop and
  target with its R multiple. Line two: the flat-by time, then `No replay: N days of history` (N from the replay's
  skip reason) or, with a replay, `Replays: −0.21R after costs` (builder's call: the approved sketch showed only the
  no-replay case). Line three: `A rule match; nothing is ordered.`
- **Database.** Migration 0021: `daytrade_days.alert_sent_at timestamptz`, `alert_symbol text` (RLS and grants of
  0013 already cover new columns).
- **Workflows.** `daytrade.yml` passes `NTFY_TOPIC` (secret) and `APP_URL` (repository variable). A separate
  `alert-test.yml` (by hand only, its own concurrency group so it never waits behind a running Day trade job) sends
  a test message and fails visibly when the topic is missing or ntfy refuses.
- **Web.** The record rows gain the replay (a skipped replay = no replay). `trackRecord` adds the two skill sub-lists;
  the Track record table shows them under "The skill's top 3" as "No replay (under 20 days of history)" and
  "With a replay", with one line saying what no replay means. A "No replay" chip in the card header.

## Rollout

Apply 0021 to the hosted database before the first Day trade job on the new code (without it the send works but
the record of it fails, so each later job would send once more). Add the `NTFY_TOPIC` secret and, optionally, the
`APP_URL` variable; subscribe in the ntfy app; run "alert test" once.

## Calls made without asking

1. #1 only, one push a day; nothing when there is no #1.
2. A #1 that already ended by the time the alert goes says so instead of a "now" price.
3. With a replay, line two shows the replays' average R after costs.
4. The test alert is its own workflow, so it never queues behind a running Day trade job.
5. The record split sits inside the existing Track record table, under the skill's row.
