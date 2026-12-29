-- The 8 PM pill (After-hours flags), study 2026-12-28: a flag made by 7:45 PM that is 40% or more over the 4:00 PM
-- close at 8:00 PM, with 5 million shares or fewer outstanding or a reverse split in the last 60 sessions. All nullable:
-- null on a flag first listed after 8:00 PM, when Alpaca or Yahoo gave no reading, and on rows stored before this
-- migration. price_8pm is the close of the last consolidated five-minute bar before 8:00 PM; shares_out (Yahoo's shares
-- outstanding) and rsplit_60 are read only for a flag 40% or more over its close then; eight_at is when the reading was
-- written (once); high_8pm is the settle's highest one-minute high from 8:00 PM to the next 9:30 AM open.
alter table afterhours_flags add column if not exists price_8pm numeric, add column if not exists shares_out numeric, add column if not exists rsplit_60 boolean, add column if not exists eight_at timestamptz, add column if not exists high_8pm numeric;
