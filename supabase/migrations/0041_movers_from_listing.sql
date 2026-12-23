-- Pre-market movers: the high from the listing (owner 2026-12-23). Each settled stock also gets the highest trade from
-- the first whole minute after its list was first shown (its first build's created_at) through the day's close,
-- pre-market included, on one-minute consolidated (SIP) bars, and the end of that minute. listed_high_change is a
-- fraction over first_price (0.62 is +62%); up30 and up50 count this high when it is stored. Null until settled, and
-- for a stock with no one-minute bars. Display only: nothing here places an order.
alter table premarket_movers
  add column listed_high numeric,
  add column listed_high_at timestamptz,
  add column listed_high_change numeric;
