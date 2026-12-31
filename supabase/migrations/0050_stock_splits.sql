-- Stock splits (design 2026-12-31): Yahoo's split events for the stocks bought or with an alert, and the
-- owner's own count of shares after one. Trades and alert levels stay as typed; both sides count the
-- splits when they read them (pipeline portfolio/splits.py, web lib/portfolio/splits.ts).
create table stock_splits (
  symbol text not null,
  day date not null, -- the first day on the new shares: a trade dated before it is in old ones
  -- new shares per old one: 0.05 is 1-for-20. NaN sorts above Infinity, so it fails too
  ratio double precision not null check (ratio > 0 and ratio <> 1 and ratio < 'Infinity'),
  -- false for what Yahoo lists as a split but usually isn't one (a spin-off): shown, not counted
  counted boolean not null,
  found_at timestamptz not null default now(),
  primary key (symbol, day)
);

-- What the owner holds right after a split when Yahoo's ratio isn't the whole story: a part share rounded
-- up or paid out in cash, or a split that is wrong. Stocks only, so no crypto account.
create table split_counts (
  symbol text not null,
  day date not null,
  account text not null check (account in ('tfsa', 'rrsp', 'fhsa', 'non_registered')),
  qty numeric not null check (qty > 0 and qty < 'Infinity'),
  updated_at timestamptz not null default now(),
  primary key (symbol, day, account),
  -- when Yahoo corrects a split's day the pipeline moves it, and the owner's count goes along
  foreign key (symbol, day) references stock_splits (symbol, day) on update cascade on delete cascade
);

alter table stock_splits enable row level security;
alter table split_counts enable row level security;

create policy owner_read on stock_splits for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on stock_splits for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on stock_splits to pipeline_rw;

-- The owner's counts are private like the trades: the owner writes them, the pipeline only reads them.
create policy owner_read on split_counts for select to authenticated using ((select public.is_owner()));
create policy owner_insert on split_counts for insert to authenticated with check ((select public.is_owner()));
create policy owner_update on split_counts for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));
create policy owner_delete on split_counts for delete to authenticated using ((select public.is_owner()));
create policy pipeline_read on split_counts for select to pipeline_rw using (true);
revoke insert, update, delete on split_counts from pipeline_rw;
grant select on split_counts to pipeline_rw;
