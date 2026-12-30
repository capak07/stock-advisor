-- On-time trigger for .github/workflows/plus5-order.yml (run by hand in the Supabase SQL editor; not a migration).
--
-- Why: GitHub creates this repo's scheduled runs hours late, and the +5% list's 9:25 order must be stored before the
-- 9:30 open, so the workflow has no schedule of its own: pg_cron calls GitHub's workflow_dispatch API at
-- 9:12 and 9:20 AM ET. The first start leaves the runner thirteen minutes to install before the job's own wait for
-- 9:25:05 ends. The second is the backup: it waits in the workflow's queue behind the first, then finds the day
-- ordered and stops, or orders the day itself when the first call never reached GitHub or its run failed early.
-- Apply supabase/migrations/0046_plus5_order.sql first; until then the job exits 0 with "skipped", as it does until
-- the training workflow has stored a first 9:25 order model.
--
-- Same Vault token as run_dispatch_cron.sql; run that file's setup first. The token is stored in Vault, in the
-- SQL editor, never in the repo:
--   select vault.create_secret('<token>', 'github_dispatch_token');

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.dispatch_plus5_order_workflow() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://api.github.com/repos/capak07/stock-advisor/actions/workflows/plus5-order.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'github_dispatch_token'),
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'stock-advisor-scheduler'
    ),
    body := '{"ref": "main"}'::jsonb
  );
$$;
revoke all on function public.dispatch_plus5_order_workflow() from public, anon, authenticated;

-- pg_cron runs in UTC; the job judges every start on New York time. 13:12 and 13:20 UTC are 9:12 and 9:20 AM EDT;
-- 14:12 and 14:20 UTC are 9:12 and 9:20 AM EST. The other two starts of each day are an hour early (EST) or an hour
-- late (EDT), when nothing is due. Running this again changes the schedule of the job already there.
select cron.schedule('plus5-order-dispatch', '12,20 13,14 * * 1-5', 'select public.dispatch_plus5_order_workflow()');

-- Check: GitHub answers 204 to a good dispatch.
--   select status_code, content, created from net._http_response order by created desc limit 5;
--   select * from cron.job_run_details order by start_time desc limit 5;
-- Remove: select cron.unschedule('plus5-order-dispatch');
