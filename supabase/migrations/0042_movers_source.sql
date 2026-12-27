-- Pre-market movers: where a build's pre-market bars came from.
--
-- On 2026-12-24 (an early close) Yahoo answered for every stock and sent no pre-market bars before the open: all 25
-- builds stored an empty list. A build on such a morning now reads Alpaca's consolidated five-minute bars instead
-- ('alpaca': its cutoff is about 16 minutes before the build, the free plan's delay), or fails. 'replay' marks a
-- morning's lists written afterwards from the bars Yahoo holds later (2026-12-24): never shown live.

alter table premarket_mover_builds
    add column source text not null default 'yahoo' check (source in ('yahoo', 'alpaca', 'replay'));
