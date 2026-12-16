-- Email alerts (owner 2026-12-16; docs/superpowers/specs/2026-12-16-email-alerts-design.md): which stocks each alert
-- emailed each day, so a re-run of the morning or the next Day trade cycle never sends the same stock twice.
-- `symbol` is the +5% Chance symbol for 'plus5' and market:symbol ("US:SKIL") for 'daytrade'. Only the pipeline
-- reads and writes it.
create table email_alerts (
  day date not null,
  kind text not null check (kind in ('plus5', 'daytrade')),
  symbol text not null,
  sent_at timestamptz not null default now(),
  primary key (day, kind, symbol)
);

alter table email_alerts enable row level security;
create policy pipeline_write on email_alerts for all to pipeline_rw using (true) with check (true);
revoke all on email_alerts from anon, authenticated;
grant select, insert, update, delete on email_alerts to pipeline_rw;
