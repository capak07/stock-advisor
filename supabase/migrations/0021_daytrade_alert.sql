-- The Day trade #1 alert (owner 2026-12-01): when the day's push went out and for which stock, so a
-- later cycle or job never sends it again. RLS and grants on daytrade_days (0013) cover new columns.
alter table daytrade_days
  add column alert_sent_at timestamptz,
  add column alert_symbol text;
