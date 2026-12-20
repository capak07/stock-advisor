-- On-time trigger for .github/workflows/spike-floats.yml (run by hand in the Supabase SQL editor; not a migration).
--
-- Why: the evening job settles the day's +5% Chance and Spike watch lists, and GitHub creates this repo's scheduled
-- runs hours late (8:30 PM to 11 AM the next day for this workflow in December 2026), so a list's results came the
-- next morning at best. pg_cron calls GitHub's workflow_dispatch API at 22:31 UTC on weekdays: 5:31 PM EST and
-- 6:31 PM EDT, both after the job's 30 minutes past the close. The workflow keeps its own schedule as a backstop; a
-- second run settles nothing new (the settle reads only open rows) and reads the floats again.
--
-- Same Vault token as run_dispatch_cron.sql; run that file's setup first. The token is stored in Vault, in the
-- SQL editor, never in the repo:
--   select vault.create_secret('<token>', 'github_dispatch_token');

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.dispatch_spike_floats_workflow() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://api.github.com/repos/capak07/stock-advisor/actions/workflows/spike-floats.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'github_dispatch_token'),
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'stock-advisor-scheduler'
    ),
    body := '{"ref": "main"}'::jsonb
  );
$$;
revoke all on function public.dispatch_spike_floats_workflow() from public, anon, authenticated;

-- Re-running this file updates the line of the same name (pg_cron 1.3+).
select cron.schedule('spike-floats-dispatch', '31 22 * * 1-5', 'select public.dispatch_spike_floats_workflow()');

-- Check: GitHub answers 204 to a good dispatch.
--   select status_code, content, created from net._http_response order by created desc limit 5;
--   select * from cron.job_run_details order by start_time desc limit 5;
-- Remove: select cron.unschedule('spike-floats-dispatch');
