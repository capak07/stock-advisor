-- This week's top 5: a display-only weekly list of the five established US stocks the model ranks highest
-- for rising 10% within the week against its risk of a 7% drop. A model is trained and backtested on its own
-- schedule (weekly5_models); before the week's first session the pre-open run stores that week's ranked list
-- (weekly5_picks), and later runs follow each pick through its hold: in at the first session's open, out at
-- +10%, at the -5% stop, or at the close of the 5th session. Nothing here places an order.
-- Units: p_up and p_drop are fractions (0.31 is 31%); every *_pct column is a percent (0.2 is 0.2%).
create table weekly5_models (
  id bigint generated always as identity primary key,
  trained_at timestamptz not null default now(),
  data_to date not null,           -- the last session the training data covers
  settings jsonb not null,
  up_model text not null,          -- the model that estimates the chance of +10% within the hold
  drop_model text not null,        -- the model that estimates the risk of a 7% drop within the hold
  backtest jsonb not null
);

create table weekly5_picks (
  id bigint generated always as identity primary key,
  week_of date not null,           -- the week's first session (E)
  rank int not null check (rank between 1 and 5),
  symbol text not null,
  name text,
  p_up numeric not null check (p_up between 0 and 1),       -- a fraction: 0.31 is 31%
  p_drop numeric not null check (p_drop between 0 and 1),   -- a fraction: 0.12 is 12%
  prev_close numeric not null,     -- the close of the session before E
  spread_pct numeric not null,     -- percent: 0.2 is 0.2%
  entry numeric,                   -- E's open
  target numeric,
  stop numeric,
  last_day date,                   -- the newest session the pick has been followed through
  last_close numeric,
  exit_day date,
  exit_price numeric,
  status text not null default 'open'
    check (status in ('open', 'target', 'stop', 'closed', 'no_price')),
  skip_reason text,
  result_pct numeric,              -- percent: -5.4 is -5.4%
  created_at timestamptz not null default now(),
  unique (week_of, symbol),
  unique (week_of, rank)
);

alter table weekly5_models enable row level security;
alter table weekly5_picks enable row level security;
create policy owner_read on weekly5_models for select to authenticated using ((select public.is_owner()));
create policy owner_read on weekly5_picks for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on weekly5_models for all to pipeline_rw using (true) with check (true);
create policy pipeline_write on weekly5_picks for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on weekly5_models, weekly5_picks to pipeline_rw;
