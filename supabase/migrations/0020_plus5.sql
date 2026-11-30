-- +5% Chance: a display-only daily list of the ten cheap US stocks most likely to reach +5% above
-- the open. A model is trained and backtested on its own schedule (plus5_models); each morning
-- the pre-open run stores that day's ranked list (plus5_picks), and a later run grades each pick
-- against the day's open, high and close. Nothing here places an order.
create table plus5_models (
  id bigint generated always as identity primary key,
  trained_at timestamptz not null default now(),
  data_to date not null,           -- the last session the training data covers
  settings jsonb not null,
  model text not null,
  high_model text not null,        -- the model that estimates the day's high above the open
  backtest jsonb not null
);

create table plus5_picks (
  id bigint generated always as identity primary key,
  day date not null,
  rank int not null check (rank between 1 and 10),
  symbol text not null,
  name text,
  chance numeric not null check (chance between 0 and 1),   -- a fraction: 0.71 is 71%
  high_mid_pct numeric not null check (high_mid_pct >= 0),  -- percent: the model's middle estimate of the
                                   -- day's high above the open, 8.5 is +8.5%
  prev_close numeric not null,
  prev_change numeric,             -- the previous session's change as a fraction: 0.153 is +15.3%
  spread_pct numeric not null,     -- percent: 2.1 is 2.1%
  open numeric,
  high numeric,
  close numeric,
  status text not null default 'open'
    check (status in ('open', 'hit', 'miss', 'no_price')),
  result_pct numeric,              -- percent: -8.4 is -8.4%
  created_at timestamptz not null default now(),
  unique (day, symbol),
  unique (day, rank)
);

alter table plus5_models enable row level security;
alter table plus5_picks enable row level security;
create policy owner_read on plus5_models for select to authenticated using ((select public.is_owner()));
create policy owner_read on plus5_picks for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on plus5_models for all to pipeline_rw using (true) with check (true);
create policy pipeline_write on plus5_picks for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on plus5_models, plus5_picks to pipeline_rw;
