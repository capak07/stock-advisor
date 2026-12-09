-- After-hours forecast: a display-only list, built from 4:10 PM ET on a full US session day T, of the cheap US
-- stocks a model of T's trading and the first ten minutes after the close gives the highest chance to spike between
-- 4:10 and 8:00 PM (owner 2026-12-09; study extended_410_confirm.py, model M410 without earn). One
-- afterhours_forecast_days row per night; its stocks in afterhours_forecast: the 30 highest chances (chance_rank)
-- and the 10 biggest movers at 3:30 PM (move_rank), one row per stock in either. A run from 8:30 PM ET settles each
-- row from the price by 4:10 (P0). Nothing here places an order.
-- Spec: docs/superpowers/specs/2026-12-09-afterhours-forecast-design.md
-- Units: day_change, ah_move, end_change and high_change are fractions (0.32 is +32%); chance and raw_chance are
-- 0-1; dollar_volume is US dollars; prices are US dollars as they traded.
create table afterhours_forecast_days (
  day date primary key,             -- T: a session with a 4:00 PM close
  cutoff timestamptz not null,      -- 4:10 PM ET on T: no bar starting at or after it was read
  built_at timestamptz not null default now(),  -- when the forecast was stored (a missed night: when it was marked)
  universe int not null default 0,  -- active US stocks asked
  answered int not null default 0,  -- of those, the ones Yahoo answered with a close on T
  in_band int not null default 0,   -- of those: a trade by 3:25 PM, P0 $0.20-$20, T-1 dollar volume >= $250,000
  scored int not null default 0,    -- of those: no split T-5..T, daily closes within 15% of the 5-minute ones
  partial boolean not null default false,  -- Yahoo answered for fewer than 80% (quotes, or daily bars on T-1)
  missed boolean not null default false,   -- no forecast: not built by 4:45 PM ET; a marker with no stocks
  model_version text not null,      -- afterhours_model.VERSION
  settled_at timestamptz
);

create table afterhours_forecast (
  id bigint generated always as identity primary key,
  day date not null references afterhours_forecast_days (day) on delete cascade,
  symbol text not null,
  name text,
  chance_rank int check (chance_rank between 1 and 30),  -- by the model's chance, highest first
  move_rank int check (move_rank between 1 and 10),      -- the biggest change from T-1's close by 3:30 PM
  chance numeric not null check (chance between 0 and 1),          -- calibrated: the chance shown
  raw_chance numeric not null check (raw_chance between 0 and 1),  -- the model's own
  p0 numeric not null check (p0 > 0),  -- the price by 4:10: the last traded close of the 4:00 and 4:05 PM bars, else T's close
  p0_at timestamptz not null,       -- the end of that bar, or T's 4:00 PM close
  t_close numeric not null,         -- T's close
  day_change numeric,               -- the last close by 3:30 PM over T-1's close, minus one
  ah_move numeric,                  -- P0 over T's close, minus one (null: no after-hours trade by 4:10)
  dollar_volume numeric not null,   -- T-1's dollar volume
  dollar_multiple numeric,          -- ... over its median of the 20 sessions through T-1
  end_price numeric,                -- the last after-hours close through the 7:55 PM bar
  end_change numeric,               -- end_price over P0, minus one
  high_change numeric,              -- the highest close from the 4:10 PM bar on over P0, minus one
  spiked boolean,                   -- 3 consecutive traded bars from 4:10 PM with 2 closes >= 1.10 x P0; false on no_trade
  status text not null default 'open'
    check (status in ('open', 'settled', 'no_trade', 'void', 'no_price')),
  created_at timestamptz not null default now(),
  check (chance_rank is not null or move_rank is not null),
  unique (day, symbol),
  unique (day, chance_rank),
  unique (day, move_rank)
);

alter table afterhours_forecast_days enable row level security;
alter table afterhours_forecast enable row level security;
create policy owner_read on afterhours_forecast_days for select to authenticated using ((select public.is_owner()));
create policy owner_read on afterhours_forecast for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on afterhours_forecast_days for all to pipeline_rw using (true) with check (true);
create policy pipeline_write on afterhours_forecast for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on afterhours_forecast_days, afterhours_forecast to pipeline_rw;
