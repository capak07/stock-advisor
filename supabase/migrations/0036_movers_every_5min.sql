-- Pre-market movers: a build every five minutes from 7:00 to 9:00 AM New York time (owner 2026-12-18), where the
-- mornings had 7:00, 7:30, 8:00 and 8:30, then every five minutes from 8:35 (0032). Same rule and same top 30; only
-- the slot check widens. The pg_cron line that starts the new builds is in supabase/manual/movers_dispatch_cron.sql.
alter table premarket_mover_builds drop constraint if exists premarket_mover_builds_slot_check;
alter table premarket_mover_builds add constraint premarket_mover_builds_slot_check check (slot in (
  '07:00', '07:05', '07:10', '07:15', '07:20', '07:25', '07:30', '07:35', '07:40', '07:45', '07:50', '07:55',
  '08:00', '08:05', '08:10', '08:15', '08:20', '08:25', '08:30', '08:35', '08:40', '08:45', '08:50', '08:55',
  '09:00'));
