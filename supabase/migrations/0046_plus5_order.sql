-- The 9:25 order of the +5% Chance page (owner 2026-12-29, design 2026-12-29-plus5-925-order): a second trained
-- model orders the same 30 stocks just before the open from their daily bars, their pre-market trading and the
-- first model's chance. The pre-market order (rank) stays as it was and is graded beside it. Mornings from before it
-- are put in this order afterwards (order_replayed), each by a model trained only on earlier mornings; its review
-- counts the live mornings only.
create table plus5_order_models (
  id bigint generated always as identity primary key,
  trained_at timestamptz not null default now(),
  data_to date not null,           -- the last session the training data covers
  settings jsonb not null,         -- its inputs in order, seeds, rounds and what it was trained on
  model text not null,             -- a JSON list of LightGBM models whose scores are averaged
  backtest jsonb not null          -- year by year beside the pre-market and the model's order
);

alter table plus5_order_models enable row level security;
create policy owner_read on plus5_order_models for select to authenticated using ((select public.is_owner()));
create policy pipeline_write on plus5_order_models for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on plus5_order_models to pipeline_rw;

-- All nullable: rows stored before this migration, and mornings without a 9:25 order, have none.
alter table plus5_picks
  add column order_inputs jsonb,       -- the stock's 100 daily inputs, stored by the pre-open run; emptied after 30 days
  add column order_rank int check (order_rank between 1 and 30),   -- its place in the 9:25 order
  add column order_score numeric,      -- the order model's score: the day's high it expects above the open, percent
  add column order_price numeric,      -- the last pre-market price before 9:25; null when it did not trade
  add column order_move numeric,       -- that price against the last close, a fraction: 0.123 is +12.3%
  add column order_at timestamptz,     -- when that price's five minutes ended
  add column order_replayed boolean not null default false;   -- put in this order afterwards, not before the open

create unique index plus5_picks_day_order_rank_key on plus5_picks (day, order_rank) where order_rank is not null;
