-- The result day's regular session (After-hours flags), study 2026-12-28: a flag 30% or more over the 4:00 PM close just
-- before the open reached +20% above the 9:30 AM open more often than the others, and also closed lower. The page counts
-- both from these prices, stored once per settled flag after the result day's close, from the consolidated five-minute
-- bars of 9:30 AM to the close (1:00 PM on an early close). Prices in US$, raw. All nullable: null until read, on a flag
-- that is not settled (a split or no price), and on a stock without a bar that session. day_open is the open of the
-- first bar; day_high the highest five-minute high, never under day_open (a high more than twice both its close and
-- the close before, for the first bar its own open, counts as its close); day_high_at the end of the bar with that
-- high; day_close the close of the last bar; day_at is when the reading was written (once, also set when the stock had
-- no bar).
alter table afterhours_flags add column if not exists day_open numeric, add column if not exists day_high numeric, add column if not exists day_high_at timestamptz, add column if not exists day_close numeric, add column if not exists day_at timestamptz;
