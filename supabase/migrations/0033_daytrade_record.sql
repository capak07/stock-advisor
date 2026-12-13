-- The Day trade track record, summed in the database: one row per day, outcome, list and replay state, so the page
-- reads a few hundred rows instead of every signal (22,119 signals in 24 days on 2026-12-13: 23 requests of 1,000,
-- about 2.4 s on every visit). The page falls back to reading every signal until this is applied.
-- `no_replay` and `other_skip` match tooLittleHistory in web/lib/daytrade.ts. The view reads with the reader's
-- rights, so daytrade_signals' policy applies: only the owner sees rows.
create view daytrade_record with (security_invoker = true) as
  select
    day,
    status,
    skill_rank is not null as skill,
    best_rank is not null as best,
    coalesce(replay->>'skipped' ~ 'only \d+ full past session', false) as no_replay,
    coalesce(replay->>'skipped' !~ 'only \d+ full past session', false) as other_skip,
    count(*)::int as signals,
    count(gross_r)::int as gross_n,
    coalesce(sum(gross_r), 0) as gross_sum,
    count(net_r)::int as net_n,
    coalesce(sum(net_r), 0) as net_sum
  from daytrade_signals
  group by 1, 2, 3, 4, 5, 6;
revoke all on daytrade_record from anon, authenticated;
grant select on daytrade_record to authenticated;
