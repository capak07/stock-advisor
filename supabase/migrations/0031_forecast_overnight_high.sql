-- Pre-market forecast: the overnight high (owner 2026-12-10). Yahoo has no trades between 8 PM and 4 AM New York, so
-- a stock's high from 8 PM missed the overnight session. Once a row is settled (or had no pre-market trade) the job
-- reads Blue Ocean ATS's five-minute bars for that session (Alpaca's free `boats` feed, 15 minutes delayed) and stores
-- the highest close. Display only: the spike, the chance and the model are unchanged. Nothing is ordered.
-- Spec: docs/superpowers/specs/2026-12-10-forecast-overnight-high-design.md
-- Units: overnight_high is US dollars as traded.
alter table extended_forecast
  add column overnight_high numeric check (overnight_high > 0),  -- the highest five-minute close, 8 PM on T to 4 AM
                                                                  -- on T+1; null: no overnight trade (or not checked)
  add column overnight_high_at timestamptz,                       -- the end of that bar
  add column overnight_checked_at timestamptz,                    -- when Alpaca answered; null: not checked yet
  add constraint extended_forecast_overnight_pair
    check ((overnight_high is null) = (overnight_high_at is null)),
  add constraint extended_forecast_overnight_checked
    check (overnight_high is null or overnight_checked_at is not null);
