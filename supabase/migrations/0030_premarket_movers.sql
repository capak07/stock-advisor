-- Pre-market movers: a display-only list of the cheap US stocks trading at least 10% above the previous regular close
-- before the open (owner 2026-12-10). Each trading morning a job builds five lists, at 7:00, 7:30, 8:00, 8:30 and
-- 9:00 AM New York time: one premarket_mover_builds row per build, and one premarket_movers row per stock per day,
-- written the first time a build lists it (its first slot, rank, price and move are kept for good; later builds move
-- only its last fields). A later run settles each stock on the day's regular session from its first-listed price.
-- Nothing here places an order; nothing is ordered. Spec: docs/superpowers/specs/2026-12-10-premarket-movers-design.md
-- Units: first_move, last_move, high_change and close_change are fractions (0.32 is +32%); base_dollar is US dollars.
create table premarket_mover_builds (
  day date not null,               -- the session day, New York
  slot text not null check (slot in ('07:00', '07:30', '08:00', '08:30', '09:00')),
  base_day date not null,          -- the session before: moves are measured from its close
  cutoff timestamptz not null,     -- when the scan started: prices are the last trades by then
  universe int not null,           -- active US stocks asked
  answered int not null,           -- of those, answered with a close on base_day
  matched int not null,            -- passed the rule, before the split drop and the cap
  dropped_split int not null default 0,
  listed int not null,             -- on this build's list (at most 30)
  first_time int not null,         -- of those, first listed on this build
  partial boolean not null default false,
  settled_at timestamptz,          -- set on all the day's builds once none of the day's stocks is open
  created_at timestamptz not null default now(),
  primary key (day, slot)
);

create table premarket_movers (
  id bigint generated always as identity primary key,
  day date not null,
  symbol text not null,
  name text,
  base_close numeric not null,     -- the previous regular close
  base_dollar numeric,             -- US$ traded on base_day: shown, never a rule
  first_slot text not null,        -- the build that first listed it; never changed
  first_rank int not null check (first_rank between 1 and 30),
  first_price numeric not null,    -- the record counts from this
  first_price_at timestamptz not null,
  first_move numeric not null,     -- fraction: 1.48 is +148%
  last_slot text not null,         -- the newest build that listed it
  last_rank int not null check (last_rank between 1 and 30),
  last_price numeric not null,
  last_price_at timestamptz not null,
  last_move numeric not null,
  last_active int not null,        -- of the last 6 five-minute bars at that build, how many had a trade
  slots text[] not null,           -- every build that listed it, in order
  r_open numeric, r_high numeric, r_low numeric, r_close numeric,
  high_change numeric,             -- fraction: the regular session's high over first_price, minus one
  close_change numeric,
  up30 boolean,
  up50 boolean,
  status text not null default 'open' check (status in ('open', 'settled', 'void', 'no_price')),
  created_at timestamptz not null default now(),
  unique (day, symbol),
  foreign key (day, first_slot) references premarket_mover_builds (day, slot) on delete cascade
);

alter table premarket_mover_builds enable row level security;
alter table premarket_movers enable row level security;
create policy owner_read on premarket_mover_builds for select to authenticated using ((select public.is_owner()));
create policy owner_read on premarket_movers for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on premarket_mover_builds for all to pipeline_rw using (true) with check (true);
create policy pipeline_write on premarket_movers for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on premarket_mover_builds, premarket_movers to pipeline_rw;
