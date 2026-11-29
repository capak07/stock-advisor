-- Avoid by model rank (spec 2026-11-29): a US stock in the bottom 5% of the screener's ranking is
-- flagged `avoid` (it stays flagged up to 10%), and a weekly check stores whether the rule is on.
alter table screen_ranks add column avoid boolean not null default false;
alter table screen_ranks add constraint screen_ranks_avoid_is_low check (not avoid or low);

create table avoid_checks (
  id bigint generated always as identity primary key,
  market text not null check (market in ('US', 'TSX')),
  checked_at timestamptz not null,
  enabled boolean not null,
  reason text not null,
  stats jsonb not null default '{}'::jsonb
);
create index avoid_checks_latest on avoid_checks (market, checked_at desc);

alter table avoid_checks enable row level security;
create policy owner_read on avoid_checks for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on avoid_checks for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on avoid_checks to pipeline_rw;
