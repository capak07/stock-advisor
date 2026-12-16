# Email alerts for Best/Strong mornings and Day trade targets over +50% — short design

**Status:** approved by the owner, 2026-12-16 ("approved, build it and push"), and built the same day. The morning
run's summary says `plus5_alert: {"sent": [...]}` (an empty list when nothing qualified or all was sent) or
`{"error": "..."}`, and has no `plus5_alert` key when the alerts are off.

## Why

The owner wants their phone to tell them, without opening the app, when:

1. the +5% Chance list is built and a stock on it carries the **Best** or **Strong** pill, and
2. the Day trade list shows a stock whose **target is more than +50%** above its entry.

## Goals

- An email to the owner's own inbox, which their Android phone already notifies them about. No new app on the
  phone (owner, 2026-12-16: "i don't want any third part app to be installed"; they picked email over push from
  the site).
- **+5% Chance:** one email right after the morning's list is stored, only when at least one of the 10 stocks
  the page shows carries Best or Strong. A re-run that morning (like 2026-12-16's) never sends a second one.
- **Day trade:** one email per job cycle that finds new stocks with a target above +50%. Each stock is emailed at
  most once a day. "Lists" means any signal on the page: either top 3 or "Not picked".
- A failed send never fails the morning run or the Day trade job. Day trade tries again on the next cycle. A failed
  morning email is named in that run's summary.
- A test workflow the owner runs by hand once the secrets are in, to check the email arrives.

## Non-goals and anti-goals

- No other triggers: no emails for Runners, Spike watch, movers or the forecasts.
- No change to any list, rule, ranking or pill.
- Anti-goals:
  - advice-like wording (every email ends "Rule matches, not recommendations. Past days, not a forecast.");
  - a burst of emails;
  - the owner's email address or password in the repo, the logs or this chat.

## Approaches

- **Email through the owner's own mail account (chosen by the owner).** Python's built-in `smtplib`, signing in with
  an app password; nothing new to install anywhere. It's easier to miss than a push, and it can get grouped with
  other mail.
- Push from the site itself: arrives faster and opens the page. It's the biggest build (service worker, keys, a
  "Turn on alerts" button). Not chosen.
- ntfy push: built on 2026-12-01 and withdrawn the same day. It needs a third-party app. Ruled out.

## The design

- **Secrets** (the owner adds them in GitHub; I never see them): `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
  `SMTP_PASSWORD`, `ALERT_EMAIL_TO`. A Gmail account needs 2-Step Verification for an app password; a work Google
  Workspace account may have app passwords switched off by its admin. With no secrets, alerts are off and the log says
  so once.
- **`advisor/alerts.py`:**
  - the sender: SMTP over TLS, plain text, a 20-second timeout;
  - `send_once(conn, day, kind, symbols, subject, body)`: drops symbols already recorded, sends, then records what
    it sent;
  - `python -m advisor.alerts --test`, used by the test workflow.
- **The pills in Python** (`advisor/plus5/pills.py`): a port of `isStrong` and `bestOf` from `web/lib/chance.ts`:
  - Strong: model rank 10 or better, pre-market status priced, pre-market move +20% or more.
  - Best: the morning is ranked by the pre-market move (at least 80% of readings answered), the #1, model rank 5 or
    better, priced, move +20% or more.
  - Only the 10 stocks the page shows; a Best stock is named as Best only.
  - Tests pin the same cases as the web tests, so the two can't drift apart unnoticed.
- **Morning run:** after the +5% stage stores the list, `run.py` calls the alert. The outcome goes in the summary
  under `plus5_alert` (sent, none, off, or the error).
- **Day trade job:** after each cycle stores its signals, the job emails any signal with `target / entry − 1 > 0.5`
  not yet sent today.
- **Database:** migration 0034 adds `email_alerts (day date, kind text, symbol text, sent_at timestamptz, primary key
  (day, kind, symbol))`. RLS is on, with no anon or authenticated grants; only the pipeline role writes it. The owner
  applies it.
- **Workflows:** `run.yml` and `daytrade.yml` pass the five secrets. A new `alert-test.yml` (by hand only, with its
  own concurrency group) sends a test email and fails visibly when a secret is missing or the server refuses.
- **The emails** (`APP_URL` is a repository variable holding the site's address):

```
Subject: +5% Chance: Best YAAS · Strong STAK
Best   YAAS  #1 on the list · model #2 · up +24% before the open ($4.84 at 8:20)
Strong STAK  #3 on the list · model #10 · up +36% before the open ($1.12 at 8:20)
In 2024 to Oct 2026, Strong stocks' high reached +20% above the open on 43% of days.
<APP_URL>/chance
Rule matches, not recommendations. Past days, not a forecast.
```

```
Subject: Day trade: SKIL target +55%
SKIL broke out 9:50 at $2.84 · stop $2.10 · target $4.41 (+55%) · flat by 3:55 · Not picked
<APP_URL>/daytrade
Rule matches, not recommendations. Past days, not a forecast.
```

## How often (from stored data)

- Best or Strong: about one morning in three in the five-year replay (522 stocks on 424 mornings). Live since
  Dec 2: 4 mornings.
- Day trade targets above +50%: 26 stocks on 12 of the 26 job days since Nov 10.
- For the record: the 2026-12-15 replay found these stocks reached their target on 13% of trades, against 12% for
  the others.

## Rollout

1. The owner applies 0034.
2. The owner adds the five secrets and the `APP_URL` variable.
3. The owner runs "alert test" once.
4. The first real emails come with the next morning run and Day trade job.

## Calls made without asking

- An email per cycle, not one per stock, so a busy morning can't send a dozen at once.
- Only the 10 stocks the page shows can trigger the +5% email, the same stocks that show pills.
- A new table rather than columns on the list tables, so one record covers both alerts.
