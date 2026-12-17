-- On-time triggers for .github/workflows/afterhours-flags.yml (run by hand in the Supabase SQL editor; not a
-- migration).
--
-- Why: GitHub creates this repo's scheduled runs hours late, and a late five-minute list is no use, so the workflow
-- has no schedule of its own: pg_cron calls GitHub's workflow_dispatch API one minute after each five-minute bar ends
-- through the after-hours and early pre-market windows, and at 9:51 AM ET (the settle), with a retry an hour later.
-- The job works out what is due itself on New York time and a stock keeps the listing first stored, so a dispatch an
-- hour off (the other DST offset) does nothing.
-- Apply supabase/migrations/0035_afterhours_flags.sql first; until then the job exits 0 with "skipped".
--
-- Same Vault token as run_dispatch_cron.sql; run that file's setup first. The token is stored in Vault, in the
-- SQL editor, never in the repo:
--   select vault.create_secret('<token>', 'github_dispatch_token');

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.dispatch_afterhours_flags_workflow() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://api.github.com/repos/capak07/stock-advisor/actions/workflows/afterhours-flags.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'github_dispatch_token'),
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'stock-advisor-scheduler'
    ),
    body := '{"ref": "main"}'::jsonb
  );
$$;
revoke all on function public.dispatch_afterhours_flags_workflow() from public, anon, authenticated;

-- Why these lines (pg_cron runs in UTC; the job judges every start on New York time and builds only from 5 minutes
-- after the close to 8:10 PM and from 4:00 to 7:10 AM on a trading day, on bars to 8:00 PM and 7:00 AM: the 8:06 PM
-- and 7:06 AM starts make up a late or lost 8:01 PM or 7:01 AM one). A start is at minute 1, 6, 11, ... so each
-- five-minute bar is read a minute after it ends.
-- Evening, 4:05 to 8:10 PM New York: 20:05 to 00:10 UTC on EDT and 21:05 to 01:10 UTC on EST, so hours 20 to 23,
--   then 0 and 1 of the next UTC day (Tuesday to Saturday for Monday to Friday evenings). On EST hour 20 is
--   3:00 PM (nothing due, except after a 1:00 PM close, when the list starts an hour early); on EDT hour 1 is
--   9:00 PM (nothing due). The starts after 8:06 PM still fill the thin mark of the evening's last flags.
-- Morning, 4:00 to 7:10 AM New York: 08:00 to 11:10 UTC on EDT and 09:00 to 12:10 UTC on EST, so hours 8 to 12.
--   On EST hour 8 is 3:00 AM (nothing due); on EDT hour 12 is 8:00 AM (nothing due). The starts after 7:06 AM
--   still fill the thin mark of the morning's last flags.
-- Settle, 9:51 AM New York (the job settles from 9:50) and a retry at 10:51: 13:51 and 14:51 UTC on EDT, 14:51 and
--   15:51 UTC on EST. On EST 13:51 is 8:51 AM (nothing to settle yet); on EDT 15:51 is 11:51 AM, a second retry.
-- 135 starts a day: 87 build, the rest only settle and fill, or do nothing.
select cron.schedule('afterhours-flags-dispatch-evening', '1,6,11,16,21,26,31,36,41,46,51,56 20-23 * * 1-5', 'select public.dispatch_afterhours_flags_workflow()');
select cron.schedule('afterhours-flags-dispatch-evening-late', '1,6,11,16,21,26,31,36,41,46,51,56 0,1 * * 2-6', 'select public.dispatch_afterhours_flags_workflow()');
select cron.schedule('afterhours-flags-dispatch-morning', '1,6,11,16,21,26,31,36,41,46,51,56 8-12 * * 1-5', 'select public.dispatch_afterhours_flags_workflow()');
select cron.schedule('afterhours-flags-dispatch-settle', '51 13,14,15 * * 1-5', 'select public.dispatch_afterhours_flags_workflow()');

-- Check: GitHub answers 204 to a good dispatch.
--   select status_code, content, created from net._http_response order by created desc limit 5;
--   select * from cron.job_run_details order by start_time desc limit 5;
-- Remove: select cron.unschedule('afterhours-flags-dispatch-evening');
--   select cron.unschedule('afterhours-flags-dispatch-evening-late');
--   select cron.unschedule('afterhours-flags-dispatch-morning'); select cron.unschedule('afterhours-flags-dispatch-settle');
