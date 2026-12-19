-- +5% Chance Short surge pill (design 2026-12-19): FINRA short-sale share of T's volume (short_ratio) and its gap to
-- the stock's own mean over the 20 sessions before T (short_dev). Both nullable: null when FINRA gave no value.
alter table plus5_picks add column if not exists short_ratio numeric, add column if not exists short_dev numeric;
