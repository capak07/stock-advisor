-- Breakouts: the "Small float" mark (design 2026-12-29-breakouts-small-float): each alert's float (the shares free to
-- trade), read once by the check that stores the alert, or by a later check when Yahoo does not answer, and never
-- replaced, so the record grades what the page showed. The page marks an alert whose float was worth under US$5M at the
-- last close: over Oct 1 to Dec 21 2026 such alerts reached +20% above the alert price on 38%, the others on 22%, and
-- they closed lower. All nullable: null until read, and on alerts stored before this migration.
-- Apply it outside 9:30 AM to 4:00 PM New York time: a Breakouts job already running would fail.
-- Nothing here places an order.
-- Units: float_shares is shares; float_value is US dollars (float_shares times prev_close).
alter table breakout_alerts
  add column if not exists float_shares numeric         -- when known
    check (float_shares is null or float_shares > 0),
  add column if not exists float_source text            -- yahoo: read at the alert; saved: a spike_floats reading at
                                                        -- most 30 days old; none: answered, no float; unknown: no answer
                                                        -- and no saved reading
    check (float_source is null or float_source in ('yahoo', 'saved', 'none', 'unknown')),
  add column if not exists float_value numeric          -- null without a float or a last close
    check (float_value is null or float_value >= 0),
  add column if not exists float_at timestamptz;        -- when the reading was stored
