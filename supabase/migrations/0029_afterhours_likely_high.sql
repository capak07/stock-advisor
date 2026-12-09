-- After-hours forecast: the likely high, a display-only estimate of how high each listed stock gets that evening
-- (owner 2026-12-09; the frozen median model afterhours_high, version m410-high-2026-12-09). A fraction above the
-- price by 4:10 (P0): 0.049 is +4.9%; not clipped, so it may be negative. Null is no estimate: a row built before
-- this column, or one the model could not estimate. The build sets it for every row it stores (the 30 highest
-- chances and the 10 biggest movers); the settle never changes it. An estimate, not a promise of any price; nothing
-- here places an order.
-- Spec: docs/superpowers/specs/2026-12-09-afterhours-likely-high-design.md
-- Safe to run again ("if not exists"): it was applied in production before this branch was merged.
alter table afterhours_forecast add column if not exists likely_high numeric;
