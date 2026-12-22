-- Breakouts (owner 2026-12-22): a display-only live list of the day's breakout alerts, the first one emailed. Checked
-- about every minute in the regular session by advisor.breakouts (a second job in the daytrade workflow). The rule is
-- the one replayed over five years (2021 to Dec 2026): a stock on one of that morning's lists (+5% Chance, Spike watch,
-- Pre-market movers, the night before's after-hours flags) trading 20% or more above its open with US$300K traded, or
-- any other stock 30% or more above its open and 25% or more above the last close with US$1M traded at US$0.30 or
-- more. One breakout_alerts row per stock per day, written by the check that first saw it and never moved; the
-- results count from alert_price, the price that check saw. One breakout_days row per day the job checked.
-- Nothing here places an order.
-- Units: move is a fraction (0.24 is +24%); dollars is US dollars.
create table if not exists breakout_days (
  day date primary key,
  first_check_at timestamptz not null,
  last_check_at timestamptz not null,
  checks int not null default 1,
  watched int not null default 0,     -- the stocks on the morning's lists
  movers int not null default 0,      -- Alpaca's movers asked on the last check (0 without Alpaca's keys)
  answered int not null default 0,    -- the stocks Yahoo answered on the last check
  asked int not null default 0,       -- the stocks asked on the last check
  note text,                          -- the last check's problem, if any (null when it went fine)
  check (last_check_at >= first_check_at)
);

create table if not exists breakout_alerts (
  day date not null,
  symbol text not null,
  seen_at timestamptz not null,                     -- the check that first saw it over its bar
  crossed_at timestamptz,                           -- the end of the first one-minute bar that closed over its level
  listed boolean not null,                          -- on one of the morning's lists (the +20%, US$300K rule)
  lists text,                                       -- where it was listed, as the page shows it ("Spike #2 / Flag")
  open numeric not null check (open > 0),           -- the day's first one-minute open
  prev_close numeric check (prev_close > 0),
  alert_price numeric not null check (alert_price > 0),  -- the price the check saw: results count from this
  move numeric not null,                            -- alert_price over open, minus one
  dollars numeric not null check (dollars >= 0),    -- alert_price times the day's volume then
  high_after numeric,                               -- the highest price after the alert (one-minute highs)
  high_at timestamptz,                              -- when (the end of its bar, or the check that saw it)
  last_price numeric,                               -- the newest price a check saw
  last_at timestamptz,
  close numeric,                                    -- the session's last one-minute close, once settled
  settled_at timestamptz,                           -- set once the day's highs are read again from Alpaca's bars
  created_at timestamptz not null default now(),
  primary key (day, symbol),
  check (crossed_at is null or crossed_at <= seen_at + interval '1 minute')
);
create index if not exists breakout_alerts_seen on breakout_alerts (day, seen_at);

alter table breakout_days enable row level security;
alter table breakout_alerts enable row level security;
drop policy if exists owner_read on breakout_days;
drop policy if exists owner_read on breakout_alerts;
drop policy if exists pipeline_write on breakout_days;
drop policy if exists pipeline_write on breakout_alerts;
create policy owner_read on breakout_days for select to authenticated using ((select public.is_owner()));
create policy owner_read on breakout_alerts for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on breakout_days for all to pipeline_rw using (true) with check (true);
create policy pipeline_write on breakout_alerts for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on breakout_days, breakout_alerts to pipeline_rw;

-- The first breakout of the day is emailed once (advisor.alerts, kind 'breakout').
alter table email_alerts drop constraint if exists email_alerts_kind_check;
alter table email_alerts add constraint email_alerts_kind_check check (kind in ('plus5', 'daytrade', 'breakout'));
