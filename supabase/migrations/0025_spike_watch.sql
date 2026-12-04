-- Spike watch: a display-only watch list (owner 2026-12-04). Each morning before the open the pre-open run lists the
-- cheap US stocks that had heat on the last session (J) and are on list A (a recent reverse split) or list F (a float
-- under a million shares), one spike_watch row each, with one spike_days row for the morning. A later run fills in
-- the listing day's (D) open, high, low and close and counts the day's doublers across the whole market. Nothing
-- here places an order; nothing is ordered.
-- Units: j_change, run5_change, premarket_move, high_change and close_change are fractions (0.32 is +32%);
-- volume_x is a multiple of the usual volume; dollar_volume, d_dollar and float_value are US dollars.
create table spike_watch (
  id bigint generated always as identity primary key,
  day date not null,               -- the listing day (D)
  j_day date not null,             -- the session the heat is measured on (J)
  symbol text not null,
  name text,
  on_a boolean not null,           -- list A: a recent reverse split
  on_f boolean not null,           -- list F: a float under a million shares
  j_close numeric not null,
  j_change numeric not null,
  run5_change numeric,
  volume_x numeric,
  dollar_volume numeric not null,
  up20 boolean not null,
  prior100 boolean not null,
  run5 boolean not null,
  volx10 boolean not null,
  split_day date,
  split_ratio numeric,
  sessions_since_split int,
  float_shares numeric,
  float_source text not null check (float_source in ('yahoo', 'saved', 'none', 'unknown')),
  float_value numeric,             -- float_shares x J's close
  short_pct numeric,
  premarket_status text check (premarket_status in ('priced', 'no_trades', 'failed')),
  premarket_price numeric,
  premarket_move numeric,
  premarket_at timestamptz,
  d_open numeric,
  d_high numeric,
  d_low numeric,
  d_close numeric,
  d_dollar numeric,
  high_change numeric,             -- D's high against J's close
  close_change numeric,            -- D's close against J's close
  doubled boolean,
  up50 boolean,
  status text not null default 'open'
    check (status in ('open', 'settled', 'void', 'no_price')),
  created_at timestamptz not null default now(),
  check (on_a or on_f),
  unique (day, symbol)
);

create table spike_days (
  day date primary key,            -- the listing day (D)
  j_day date not null,
  priced int not null,             -- universe stocks priced on J
  heat int not null,               -- of those, the ones with heat
  on_a int not null,
  on_f int not null,
  listed int not null,
  dropped_split int not null default 0,
  float_yahoo int not null default 0,
  float_saved int not null default 0,
  float_none int not null default 0,
  float_unknown int not null default 0,
  float_partial boolean not null default false,
  settled_at timestamptz,
  priced_d int,                    -- universe stocks priced on both J and D
  up50_count int,
  doubled jsonb,                   -- the day's doublers: [{symbol, high, close, on}]
  created_at timestamptz not null default now()
);

create table spike_floats (
  symbol text primary key,
  float_shares numeric,
  shares_out numeric,
  market_cap numeric,
  short_pct numeric,
  read_on date not null
);

alter table spike_watch enable row level security;
alter table spike_days enable row level security;
alter table spike_floats enable row level security;
create policy owner_read on spike_watch for select to authenticated using ((select public.is_owner()));
create policy owner_read on spike_days for select to authenticated using ((select public.is_owner()));
create policy owner_read on spike_floats for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on spike_watch for all to pipeline_rw using (true) with check (true);
create policy pipeline_write on spike_days for all to pipeline_rw using (true) with check (true);
create policy pipeline_write on spike_floats for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on spike_watch, spike_days, spike_floats to pipeline_rw;
