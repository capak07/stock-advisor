-- On-time triggers for .github/workflows/extended.yml (run by hand in the Supabase SQL editor; not a migration).
--
-- Why: GitHub creates this repo's scheduled runs hours late, so pg_cron calls GitHub's workflow_dispatch API at
-- 8:25 AM ET (the pre-market list), 4:10 PM ET (the after-hours forecast) with its retry at 4:25 PM ET, 7:35 PM ET
-- (the after-hours list) and 8:10 PM ET (the Pre-market forecast), with the forecast's on-time retry an hour later.
-- The after-hours forecast settles from 8:30 PM ET on the existing 9:10 PM ET dispatch; it needs no evening time of
-- its own. The jobs work out what is due themselves and never rebuild what is stored, so a dispatch an hour off (the
-- other DST offset), or after a night was built, builds nothing new.
-- Apply supabase/migrations/0026_extended_hours.sql first; until then the lists' job exits 0 with "skipped". The same
-- for the forecast and supabase/migrations/0027_extended_forecast.sql. For the after-hours forecast, apply
-- supabase/migrations/0028_afterhours_forecast.sql first; until then its job exits 0 with "skipped".
--
-- Same Vault token as run_dispatch_cron.sql; run that file's setup first. The token is stored in Vault, in the
-- SQL editor, never in the repo:
--   select vault.create_secret('<token>', 'github_dispatch_token');

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.dispatch_extended_workflow() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://api.github.com/repos/capak07/stock-advisor/actions/workflows/extended.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'github_dispatch_token'),
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'stock-advisor-scheduler'
    ),
    body := '{"ref": "main"}'::jsonb
  );
$$;
revoke all on function public.dispatch_extended_workflow() from public, anon, authenticated;

-- Both DST offsets for each time (pg_cron runs in UTC); the job ignores the one an hour off.
-- 12/13 = 08:25 ET on weekdays; 23:35 Mon-Fri = 19:35 EDT; 00:35 Tue-Sat = 19:35 EST the evening before;
-- the forecast: 00:10/01:10/02:10 Tue-Sat = 20:10, 21:10 and 22:10 EDT, or 19:10 (nothing due), 20:10 and 21:10 EST,
-- the evening before: 8:10 PM ET and, should that build fail, a retry at 9:10 PM ET in both offsets.
-- the after-hours forecast: 20:10/21:10 Mon-Fri = 16:10 and 17:10 EDT, or 15:10 and 16:10 EST: 4:10 PM ET and,
-- should that build fail, a retry at 20:25/21:25 = 4:25 PM ET in both offsets; the run an hour off finds nothing due.
select cron.schedule('extended-dispatch-morning', '25 12,13 * * 1-5', 'select public.dispatch_extended_workflow()');
select cron.schedule('extended-dispatch-afterhours', '10 20,21 * * 1-5', 'select public.dispatch_extended_workflow()');
select cron.schedule('extended-dispatch-afterhours-retry', '25 20,21 * * 1-5', 'select public.dispatch_extended_workflow()');
select cron.schedule('extended-dispatch-evening-edt', '35 23 * * 1-5', 'select public.dispatch_extended_workflow()');
select cron.schedule('extended-dispatch-evening-est', '35 0 * * 2-6', 'select public.dispatch_extended_workflow()');
select cron.schedule('extended-dispatch-forecast', '10 0,1,2 * * 2-6', 'select public.dispatch_extended_workflow()');

-- Check: GitHub answers 204 to a good dispatch.
--   select status_code, content, created from net._http_response order by created desc limit 5;
--   select * from cron.job_run_details order by start_time desc limit 5;
-- Remove: select cron.unschedule('extended-dispatch-morning'); select cron.unschedule('extended-dispatch-evening-edt');
--   select cron.unschedule('extended-dispatch-evening-est'); select cron.unschedule('extended-dispatch-forecast');
--   select cron.unschedule('extended-dispatch-afterhours'); select cron.unschedule('extended-dispatch-afterhours-retry');
