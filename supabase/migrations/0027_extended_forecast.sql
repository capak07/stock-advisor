-- Pre-market forecast: a display-only list, built after 8 PM ET on a session day T, of the cheap US stocks a model
-- of T's after-hours trading gives the highest chance to spike in the next session's (T+1's) pre-market (owner
-- 2026-12-08; study extended_predict_study.py, list L2). One extended_forecast_days row per night; its stocks in
-- extended_forecast: the 30 highest chances (chance_rank) and the 10 biggest after-hours movers (move_rank), one row
-- per stock in either. A later run settles each row once T+1's pre-market is over, from the first pre-market trade.
-- Nothing here places an order; nothing is ordered. Spec: docs/superpowers/specs/2026-12-08-premarket-forecast-design.md
-- Units: day_change, ah_move, ah_high, end_change and high_change are fractions (0.32 is +32%); chance and
-- raw_chance are 0-1; dollar_volume is US dollars; prices are US dollars as they traded.
create table extended_forecast_days (
  day date primary key,            -- T: the session whose after-hours the forecast reads
  result_day date not null,        -- T+1: the session whose pre-market settles it
  cutoff timestamptz not null,     -- 8:00 PM ET on T: the bars used end with the 7:55 bar
  built_at timestamptz not null default now(),
  universe int not null,           -- active US stocks asked
  answered int not null,           -- of those, the ones Yahoo answered with a close on T
  in_band int not null,            -- of those, T's close $0.20-$20 and T's dollar volume at least $250,000
  scored int not null,             -- of those, no split T-5..T and the daily close within 15% of the last 5-minute one
  partial boolean not null default false,  -- Yahoo answered for fewer than 80% (quotes, or daily bars on T)
  model_version text not null,     -- forecast_model.VERSION
  settled_at timestamptz,
  check (result_day > day)
);

create table extended_forecast (
  id bigint generated always as identity primary key,
  day date not null references extended_forecast_days (day) on delete cascade,
  symbol text not null,
  name text,
  chance_rank int check (chance_rank between 1 and 30),  -- by the model's chance, highest first
  move_rank int check (move_rank between 1 and 10),      -- the biggest after-hours movers by 7:55 PM
  chance numeric not null check (chance between 0 and 1),          -- calibrated: the chance shown
  raw_chance numeric not null check (raw_chance between 0 and 1),  -- the model's own
  t_close numeric not null,        -- T's close
  day_change numeric,              -- T's close over the close before it, minus one
  dollar_volume numeric not null,  -- T's dollar volume
  dollar_multiple numeric,         -- T's dollar volume over its median of the 20 sessions through T
  ah_move numeric,                 -- the last after-hours close by 7:55 PM over T's close, minus one (null: no trade)
  ah_high numeric,                 -- the highest after-hours close over T's close, minus one
  ah_bars int not null check (ah_bars >= 0),  -- after-hours five-minute bars with a trade by 8 PM
  ah_price numeric,                -- the last after-hours close
  ah_at timestamptz,               -- the end of its five-minute bar
  r_price numeric,                 -- R: the close of the first traded pre-market bar on result_day (4:00 AM on)
  r_at timestamptz,                -- the end of that bar
  end_price numeric,               -- the last pre-market close through the 9:25 bar
  end_change numeric,              -- end_price over R, minus one
  high_change numeric,             -- the highest pre-market close over R, minus one
  spiked boolean,                  -- 3 consecutive traded bars after R with 2 closes >= 1.10 x R; false on no_trade
  status text not null default 'open'
    check (status in ('open', 'settled', 'no_trade', 'void', 'no_price')),
  created_at timestamptz not null default now(),
  check (chance_rank is not null or move_rank is not null),
  unique (day, symbol),
  unique (day, chance_rank),
  unique (day, move_rank)
);

alter table extended_forecast_days enable row level security;
alter table extended_forecast enable row level security;
create policy owner_read on extended_forecast_days for select to authenticated using ((select public.is_owner()));
create policy owner_read on extended_forecast for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on extended_forecast_days for all to pipeline_rw using (true) with check (true);
create policy pipeline_write on extended_forecast for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on extended_forecast_days, extended_forecast to pipeline_rw;
