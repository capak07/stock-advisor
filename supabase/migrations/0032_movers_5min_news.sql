-- Pre-market movers: five more builds a morning, every five minutes from 8:35 to 8:55 AM New York time (owner
-- 2026-12-11), and each listed stock's newest Yahoo Finance headline published since the previous regular close.
-- The headline is a note for the page, never part of the rule. news_checked_at is the latest check; it is null when
-- no build has checked the stock, and a checked stock with a null news_at had no headline since the close.
-- Spec: docs/superpowers/specs/2026-12-11-movers-5min-news-design.md
alter table premarket_mover_builds drop constraint if exists premarket_mover_builds_slot_check;
alter table premarket_mover_builds add constraint premarket_mover_builds_slot_check check (slot in (
  '07:00', '07:30', '08:00', '08:30', '08:35', '08:40', '08:45', '08:50', '08:55', '09:00'));

alter table premarket_movers
  add column if not exists news_title text,
  add column if not exists news_url text check (news_url is null or news_url ~ '^https?://'),
  add column if not exists news_at timestamptz,         -- when the headline was published
  add column if not exists news_checked_at timestamptz;
