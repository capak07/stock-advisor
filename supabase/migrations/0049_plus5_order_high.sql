-- +5% Chance's likely high made at 9:25 (owner 2026-12-31, design 2026-12-31-chance-925-high). high_mid_pct is made
-- the evening before, from daily bars alone, so it cannot see the pre-market. The 9:25 job now also stores, from the
-- order's own inputs, the middle of the day's high (half of such stocks go past it) and the level one in ten goes past.
-- All nullable: null on order models trained before this, on a morning without the 9:25 order, on every morning stored
-- before this, and for a stock whose price is a split's. The pages then show the evening's figure.
-- Apply it before deploying its code: the pages and the 9:25 job name the columns.
-- Display only: nothing here places an order.
alter table plus5_order_models
  add column high_model text;             -- a JSON object by level ("0.5", "0.9") of LightGBM models, averaged

alter table plus5_picks
  add column order_high_mid_pct numeric,     -- percent above the open: 17.1 is +17.1%
  add column order_high_tenth_pct numeric;   -- percent above the open, never under order_high_mid_pct
