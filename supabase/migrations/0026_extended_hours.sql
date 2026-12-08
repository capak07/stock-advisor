-- Pre & after hours: a display-only list of the cheap US stocks moving sharply in an extended session (owner
-- 2026-12-07). Twice a trading day a job lists the stocks trading at least 10% above the last regular close: after
-- hours as of 7:30 PM ET (session 'post', the session day is J) and pre-market as of the morning job (session 'pre',
-- the session day is the listing day). One extended_days row per list, its stocks in extended_watch. A later run
-- settles each list on its result session (the next regular session) from the listing price. Nothing here places an
-- order; nothing is ordered. Spec: docs/superpowers/specs/2026-12-07-extended-hours-design.md
-- Units: base_change, move, high_change and close_change are fractions (0.32 is +32%); base_dollar is US dollars.
create table extended_days (
  session_day date not null,
  session text not null check (session in ('pre', 'post')),
  base_day date not null,          -- J: the regular session whose close the moves are measured from
  result_day date not null,        -- the regular session that settles the list
  cutoff timestamptz not null,     -- the list's snapshot time: prices are the last trades by then
  universe int not null,           -- active US stocks asked
  answered int not null,           -- of those, the ones Yahoo answered with a base close on J
  in_band int not null,            -- of those, J's close $0.20-$20 and J's dollar volume at least $250,000
  matched int not null,            -- of those, up at least 10% with trades in at least 3 five-minute bars
  dropped_split int not null default 0,
  partial boolean not null default false,  -- Yahoo answered for fewer than 80% of the universe
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (session_day, session)
);

create table extended_watch (
  id bigint generated always as identity primary key,
  session_day date not null,
  session text not null check (session in ('pre', 'post')),
  rank int not null check (rank between 1 and 30),
  symbol text not null,
  name text,
  base_close numeric not null,     -- J's close
  base_change numeric,             -- J's close over the close before it, minus one
  base_dollar numeric,             -- J's dollar volume
  price numeric not null,          -- the listing price: the last trade in the session by the cutoff
  move numeric not null,           -- price over J's close, minus one
  price_at timestamptz not null,   -- the end of the priced five-minute bar
  active int not null,             -- five-minute bars in the session with a trade by the cutoff
  r_open numeric,                  -- the result session's open, high, low and close
  r_high numeric,
  r_low numeric,
  r_close numeric,
  high_change numeric,             -- the result session's high over the listing price, minus one
  close_change numeric,            -- the result session's close over the listing price, minus one
  up30 boolean,                    -- the result session's high reached 1.30 x the listing price
  up50 boolean,                    -- ... 1.50 x
  status text not null default 'open'
    check (status in ('open', 'settled', 'void', 'no_price')),
  created_at timestamptz not null default now(),
  unique (session_day, session, symbol),
  unique (session_day, session, rank),
  foreign key (session_day, session) references extended_days (session_day, session) on delete cascade
);

alter table extended_days enable row level security;
alter table extended_watch enable row level security;
create policy owner_read on extended_days for select to authenticated using ((select public.is_owner()));
create policy owner_read on extended_watch for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on extended_days for all to pipeline_rw using (true) with check (true);
create policy pipeline_write on extended_watch for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on extended_days, extended_watch to pipeline_rw;
