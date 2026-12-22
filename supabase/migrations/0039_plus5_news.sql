-- One Runner a morning on the Model top 10 page (owner 2026-12-22): whether each of the model's top 3 filed an 8-K or
-- 6-K (or an amendment) with the SEC in the 72 hours before the list. Null when not read: below the model's top 3,
-- SEC gave no answer or no company for it, and on rows stored before this migration.
alter table plus5_picks add column if not exists sec_news boolean;
