-- Heavy volume and Wide range pills (+5% Chance) and Pulled back and Wide range pills (After-hours flags), design
-- 2026-12-19. All nullable: null when Alpaca gave no reading, and on rows stored before this migration.
alter table plus5_picks add column if not exists pm_dollars numeric, add column if not exists vol_ratio numeric, add column if not exists pm_range numeric;
alter table afterhours_flags add column if not exists pullback numeric, add column if not exists ah_range numeric;
