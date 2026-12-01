-- Pre-market price on the two morning lists (owner 2026-12-01, after the 58-morning study of how a stock's
-- pre-market move relates to its day).
--
-- +5% Chance now stores 30 rows a day: `rank` is the shown order (1-30) and `model_rank` is the order by chance.
-- Both lists keep the pre-market reading taken when the list is made: premarket_status is 'priced' (a price and
-- move came back), 'no_trades' (nothing traded yet) or 'failed' (the lookup failed); premarket_move is a
-- fraction, so 0.123 is +12.3%. Every column is nullable: rows stored before this migration have none.
alter table plus5_picks drop constraint plus5_picks_rank_check;
alter table plus5_picks add constraint plus5_picks_rank_check check (rank between 1 and 30);

alter table plus5_picks
  add column model_rank int check (model_rank between 1 and 30),
  add column premarket_status text check (premarket_status in ('priced', 'no_trades', 'failed')),
  add column premarket_price numeric,
  add column premarket_move numeric,
  add column premarket_at timestamptz;

create unique index plus5_picks_day_model_rank_key on plus5_picks (day, model_rank) where model_rank is not null;

alter table runner_signals
  add column premarket_status text check (premarket_status in ('priced', 'no_trades', 'failed')),
  add column premarket_price numeric,
  add column premarket_move numeric,
  add column premarket_at timestamptz;
