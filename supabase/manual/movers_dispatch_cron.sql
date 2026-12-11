-- On-time triggers for .github/workflows/movers.yml (run by hand in the Supabase SQL editor; not a migration).
--
-- Why: GitHub creates this repo's scheduled runs hours late, and a late pre-market list is no use, so the workflow
-- has no schedule of its own: pg_cron calls GitHub's workflow_dispatch API one minute past each list's time (7:00,
-- 7:30, 8:00 and 8:30, every five minutes from 8:35 to 8:55, and 9:00 AM ET) and at 4:35 PM ET (the settle), with a
-- retry an hour later. The job works out what
-- is due itself and never rebuilds what is stored, so a dispatch an hour off (the other DST offset) builds nothing.
-- Apply supabase/migrations/0030_premarket_movers.sql first; until then the job exits 0 with "skipped". The five-minute
-- line needs 0032_movers_5min_news.sql too: without it the job's 8:35 to 8:55 builds fail on the slot check.
--
-- Same Vault token as run_dispatch_cron.sql; run that file's setup first. The token is stored in Vault, in the
-- SQL editor, never in the repo:
--   select vault.create_secret('<token>', 'github_dispatch_token');

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.dispatch_movers_workflow() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://api.github.com/repos/capak07/stock-advisor/actions/workflows/movers.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'github_dispatch_token'),
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'stock-advisor-scheduler'
    ),
    body := '{"ref": "main"}'::jsonb
  );
$$;
revoke all on function public.dispatch_movers_workflow() from public, anon, authenticated;

-- Why these lines (pg_cron runs in UTC; the job judges every start on New York time): 11:01, 11:31, 12:01, 12:31 and
-- 13:01 UTC are 7:01 to 9:01 AM EDT; 12:01, 12:31, 13:01, 13:31 and 14:01 UTC are 7:01 to 9:01 AM EST. The starts an
-- hour off land before 7:00 or after 9:15 and build nothing. 20:35 UTC is 4:35 PM EDT and 21:35 UTC is 4:35 PM EST;
-- the hour after each is the retry (5:35 PM), and 20:35 UTC in winter is 3:35 PM, when nothing is due. In summer
-- 22:35 UTC is 6:35 PM EDT, a second retry: harmless, since the settle does nothing once the day is settled.
-- The five-minute line: 12:36 to 12:56 UTC is 8:36 to 8:56 AM EDT and 13:36 to 13:56 UTC is 8:36 to 8:56 AM EST. The
-- starts an hour off are 9:36 AM EDT (nothing due) and 7:36 AM EST (the 7:30 slot, already stored: nothing to do).
select cron.schedule('movers-dispatch-build', '1,31 11-13 * * 1-5', 'select public.dispatch_movers_workflow()');
select cron.schedule('movers-dispatch-build-5min', '36,41,46,51,56 12,13 * * 1-5', 'select public.dispatch_movers_workflow()');
select cron.schedule('movers-dispatch-build-last', '1 14 * * 1-5', 'select public.dispatch_movers_workflow()');
select cron.schedule('movers-dispatch-settle', '35 20,21,22 * * 1-5', 'select public.dispatch_movers_workflow()');

-- Check: GitHub answers 204 to a good dispatch.
--   select status_code, content, created from net._http_response order by created desc limit 5;
--   select * from cron.job_run_details order by start_time desc limit 5;
-- Remove: select cron.unschedule('movers-dispatch-build'); select cron.unschedule('movers-dispatch-build-5min');
--   select cron.unschedule('movers-dispatch-build-last'); select cron.unschedule('movers-dispatch-settle');
