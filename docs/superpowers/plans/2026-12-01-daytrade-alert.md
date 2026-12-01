# Day trade #1 alert and no-replay record Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A daily ntfy push with the Day trade scan's #1, and the skill's top 3 split into no-replay / with-replay rows in the track record.

**Architecture:** A new `advisor/daytrade/alert.py` (message, sender, once-a-day guard on `daytrade_days`), called by `run_job` after each cycle; a by-hand test workflow; the web record gains the replay field and two sub-lists.

**Tech Stack:** Python 3.12, psycopg, urllib; GitHub Actions; Next.js, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-01-daytrade-alert-design.md`

## Global Constraints

- The alert never fails a cycle or the job: every error is caught, logged and counted nowhere else.
- One push a day per day row; within one job a successful send is never repeated, even if recording it failed.
- Push text (exact): title `Day trade #1: {SYMBOL}`; lines `Broke out {H:MM} at ${entry} · now ${price} · stop ${stop} · target ${target} ({k}R)`, `Flat by {H:MM} · No replay: {N} days of history` (or `· Replays: {±x.xx}R after costs`), `A rule match; nothing is ordered.` Prices with 2 decimals (under $1: up to 4, at least 2, so a cent-rounded entry reads $0.46 and a last price $0.4639), clock times 12-hour without AM/PM, ET.
- ntfy: JSON POST to the server root (`NTFY_SERVER`, default `https://ntfy.sh`), `priority` 4, `tags` `["chart_with_upwards_trend"]`, `click` = `APP_URL` without a trailing slash + `/daytrade` when `APP_URL` is set; 15 s timeout; a non-2xx answer raises.
- Secrets: the topic only from the `NTFY_TOPIC` environment variable / GitHub secret; never in the repo or logs.
- Migration 0021 adds only `daytrade_days.alert_sent_at timestamptz` and `alert_symbol text`.
- Web wording (exact): sub-rows `No replay (under 20 days of history)` and `With a replay`; note `No replay: the stock had fewer than 20 full days of 5-minute history, so its 10,000 replays could not run.`; chip `No replay`.
- Commits on branch `daytrade-alert`; the owner pushes.

## Review Focus

1. A day whose #1 is set at 10:00 while ntfy is down: the push must go out at the next cycle, once.
2. Migration 0021 missing in production: the send succeeds, the record fails; the same job must not send again.
3. A #1 that hit its target or stop before 10:00: the push must say so, not show a stale "now".
4. A price under $1 (DOGZ-like): 4 decimals, not "$0.46".
5. Record rows before migration 0014 (no skill rank) or with a null replay: never counted as "no replay".

---

### Task 1: alert module, migration, repo fields

**Files:** Create `supabase/migrations/0021_daytrade_alert.sql`, `pipeline/src/advisor/daytrade/alert.py`, `pipeline/tests/unit/test_daytrade_alert.py`; modify `pipeline/src/advisor/store/repo.py` (`DAYTRADE_DAY_FIELDS` + `alert_sent_at`, `alert_symbol`).

**Interfaces (produces):**
- `Notify = Callable[[Mapping[str, Any]], None]` (a message dict: `title`, `message`, `click` optional).
- `message_for(row: Mapping[str, Any], app_url: str | None) -> dict[str, Any]`
- `ntfy(topic: str, server: str = NTFY_SERVER, opener=urllib.request.urlopen) -> Notify`
- `maybe_alert(conn, day: date, notify: Notify | None, app_url: str | None, now: datetime, log) -> bool` (True only when a push went out).
- `main(argv: list[str] | None = None, *, opener=urllib.request.urlopen, env: Mapping[str, str] = os.environ) -> int` for `--test`.

- [ ] Write unit tests: open #1 with a last price; no last price (entry stands in); target and stop already hit (`reached the target at 9:58`, `stopped out at 10:05`); `No replay: 9 days of history` from `{"skipped": "only 9 full past session(s); need at least 20"}`; `Replays: −0.21R after costs`; `$0.4639` under $1; click with and without `APP_URL`; `ntfy` posts the JSON to the server root with method POST and JSON content type and raises on 500; `main(["--test"])` without `NTFY_TOPIC` returns 1 with a plain line, with a fake opener returns 0.
- [ ] Run them: fail (no module).
- [ ] Implement `alert.py` and the migration and repo fields.
- [ ] Integration tests for `maybe_alert` (in `test_daytrade_cycle.py`): no #1 → nothing; #1 → one send and the day row has `alert_sent_at`/`alert_symbol`; second call → nothing; a raising notify → False, logged, nothing recorded; `notify=None` → nothing.
- [ ] Run unit + integration: pass. Commit `feat(daytrade): the #1 alert by ntfy, sent once a day`.

### Task 2: wire it into the job

**Files:** modify `pipeline/src/advisor/daytrade/cycle.py` (`run_job(..., notify=None, app_url=None)`), `pipeline/src/advisor/daytrade/__main__.py` (env → `ntfy(...)`), tests in `test_daytrade_cycle.py`.

- [ ] Tests: a morning job with a fake notify sends once after the 10:00 cycle and never before; a notify failing at 10:00 and working at 10:05 sends at 10:05 once; recording that fails after a good send (monkeypatched `repo.update_daytrade_day` for the alert fields) does not send again in the same job; `main` without `NTFY_TOPIC` logs `#1 alert off: no NTFY_TOPIC` once and runs.
- [ ] Implement; run the Day trade unit + integration tests: pass. Commit `feat(daytrade): the job sends the #1 alert after each cycle`.

### Task 3: workflows and setup notes

**Files:** modify `.github/workflows/daytrade.yml` (env `NTFY_TOPIC: ${{ secrets.NTFY_TOPIC }}`, `APP_URL: ${{ vars.APP_URL }}`); create `.github/workflows/alert-test.yml` (workflow_dispatch only, concurrency group `alert-test`, runs `uv run python -m advisor.daytrade.alert --test` with the same env); modify `pipeline/tests/unit/test_daytrade_workflow.py`; README upgrade note (0021 first; the secret, the variable, the ntfy app, the test run).

- [ ] Tests on the workflow text; implement; run; commit `ci(daytrade): pass the ntfy topic and add the alert test workflow`.

### Task 4: web record split and chip

**Files:** modify `web/lib/daytrade.ts` (`RecordRow.noReplay`, `TrackRecordData.skillNoReplay`, `.skillReplay`, constants), `web/lib/data/daytrade.ts` (select `replay`), `web/components/daytrade/TrackRecord.tsx`, `web/components/daytrade/SignalCard.tsx` (chip); tests `web/lib/daytrade.test.ts`, `web/components/daytrade/SignalCard.test.tsx`, `web/e2e/daytrade.spec.ts`.

- [ ] Vitest: `trackRecord` splits skill rows by `noReplay` (a skill row with `noReplay: false` or a row without a skill rank never lands in the no-replay list); the chip shows for a skipped replay and not otherwise.
- [ ] e2e: in "the track record counts each list…", FIS seeded with a skipped replay → the 20-day table's `No replay (under 20 days of history)` row is `1 / 0 / 1 / 0`-shaped for FIS and `With a replay` holds AAA and ERAS.
- [ ] Implement; Vitest (PowerShell), tsc, lint, the Day trade e2e: pass. Commit `feat(web): the skill's top 3 split by replay in the track record, and a No replay chip`.
