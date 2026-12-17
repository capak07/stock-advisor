-- After-hours flags: a display-only live list of the cheap US stocks that hold 10% over the 4:00 PM close, flagged
-- the first five-minute bar they do, from the close to 8:00 PM and from 4:00 to 7:00 AM New York time (owner
-- 2026-12-17). One afterhours_flag_nights row per night (a session T and the next session D); one afterhours_flags
-- row per stock per night, written by the build that first lists it and never moved. Results count from
-- listed_price, the price the page first showed, through D's 9:25 AM bar. Nothing here places an order.
-- Spec: docs/superpowers/specs/2026-12-17-afterhours-flags-design.md
-- Units: listed_move, high_change and end_change are fractions (0.32 is +32%); dollars_by_flag is US dollars.
create table if not exists afterhours_flag_nights (
  night date primary key,               -- T: moves are measured from its regular close
  result_day date not null,             -- D: the next session
  close_at timestamptz not null,        -- T's close used (4:00 PM New York; 1:00 PM on an early close)
  builds int not null default 1,        -- scans stored for the night
  first_cutoff timestamptz not null,    -- the first build's cutoff (the 20-night check: by 4:35 PM)
  last_cutoff timestamptz not null,     -- the latest build's cutoff ("last check")
  universe int not null,                -- the latest build: active US stocks asked
  answered int not null,                -- ... answered with a close dated T
  in_band int not null,                 -- ... of those, close US$0.20 to US$20
  flagged int not null,                 -- ... of those, with a met bar by the cutoff
  dropped_split int not null default 0, -- ... of those, kept off for a split or an unchecked +300%
  partial boolean not null default false,  -- the latest build answered for under 80%
  alpaca boolean not null default false,   -- the latest build had Alpaca's keys
  settled_at timestamptz,               -- set once none of the night's flags is open
  created_at timestamptz not null default now(),
  check (result_day > night)
);

create table if not exists afterhours_flags (
  id bigint generated always as identity primary key,
  night date not null references afterhours_flag_nights (night) on delete cascade,
  symbol text not null,
  name text,
  base numeric not null check (base > 0),                 -- T's regular close: shown, never the start of a result
  met_at timestamptz not null,                            -- the end of the met bar
  met_price numeric not null check (met_price > 0),       -- its close
  met_bars int not null check (met_bars >= 5),            -- window bars with a trade up to and including it
  listed_at timestamptz not null,                         -- the cutoff of the build that first listed it
  listed_price numeric not null check (listed_price > 0), -- the last traded close then: results count from this
  listed_move numeric not null,                           -- listed_price over base, minus one
  sip_listed_price numeric check (sip_listed_price > 0),  -- Alpaca's last close complete at listed_at: a cross-check
  dollars_by_flag numeric check (dollars_by_flag >= 0),   -- US$ traded from the close through the met bar (Alpaca)
  dollars_at timestamptz,                                 -- when Alpaca answered; null: not read yet
  status text not null default 'open' check (status in ('open', 'settled', 'void', 'no_price')),
  high numeric,                                           -- the highest five-minute high from the listing to 9:25 AM
  high_at timestamptz,                                    -- the end of its bar; null: no bar after the listing
  high_change numeric,                                    -- high over listed_price, minus one
  end_925 numeric,                                        -- the last close at or before D's 9:25 AM bar
  end_change numeric,
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  unique (night, symbol),
  check (listed_at >= met_at),
  check ((dollars_by_flag is null) = (dollars_at is null))
);
create index if not exists afterhours_flags_status on afterhours_flags (status, night);

alter table afterhours_flag_nights enable row level security;
alter table afterhours_flags enable row level security;
drop policy if exists owner_read on afterhours_flag_nights;
drop policy if exists owner_read on afterhours_flags;
drop policy if exists pipeline_write on afterhours_flag_nights;
drop policy if exists pipeline_write on afterhours_flags;
create policy owner_read on afterhours_flag_nights for select to authenticated using ((select public.is_owner()));
create policy owner_read on afterhours_flags for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on afterhours_flag_nights for all to pipeline_rw using (true) with check (true);
create policy pipeline_write on afterhours_flags for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on afterhours_flag_nights, afterhours_flags to pipeline_rw;
