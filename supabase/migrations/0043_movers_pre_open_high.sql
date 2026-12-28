-- Pre-market movers: the high from the listing to the open (owner 2026-12-28). Each settled stock also gets the highest
-- trade from the first whole minute after its list was first shown (its first build's created_at) through the last
-- minute before the 9:30 AM open, on the same one-minute consolidated (SIP) bars as listed_high, and the end of that
-- minute. pre_high_change is a fraction over first_price (0.18 is +18%). With no trade between the listing and the
-- open, pre_high is first_price and pre_high_at is null. Null until settled, and for a stock with no one-minute bars.
-- up30 and up50 do not read it. Display only: nothing here places an order.
alter table premarket_movers
  add column pre_high numeric,
  add column pre_high_at timestamptz,
  add column pre_high_change numeric;
