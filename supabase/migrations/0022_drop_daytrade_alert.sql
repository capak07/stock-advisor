-- The Day trade #1 alert was withdrawn the day it shipped (owner 2026-12-01: "I always check the app at the
-- market / skill run"), so the columns 0021 added for it go. Nothing reads or writes them.
alter table daytrade_days
  drop column if exists alert_sent_at,
  drop column if exists alert_symbol;
