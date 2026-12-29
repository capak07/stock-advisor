-- After-hours forecast: every stock a night's 4:10 PM build scores is kept with its 16 inputs, and labelled once
-- the evening is over, so the model can be tested again, and refitted, on more nights than the 58 it was fitted on
-- (owner 2026-12-28). One row a night. Only a later study reads it: the list, the page and the model do not change.
-- inputs and outcomes are gzip'd JSON objects of lists aligned with "symbols" (the pipeline's
-- advisor.extended.afterhours_keep says what each holds): the inputs are written once by the build, the outcomes
-- once by a run from 8:30 PM ET. No policy for the owner: the web app never reads this table.
create table afterhours_training_nights (
  day date primary key,              -- T: a session with a 4:00 PM close
  model_version text not null,       -- the model that scored the night (afterhours_model.VERSION)
  stocks int not null,               -- how many stocks it scored: the length of every list
  inputs bytea not null,             -- the scored stocks and their 16 inputs
  built_at timestamptz not null default now(),
  outcomes bytea,                    -- each stock's evening; null until labelled, and for a night never labelled
  answered int,                      -- how many of the stocks have an outcome
  labelled_at timestamptz,           -- when the night was labelled, or closed without outcomes
  source text not null default 'live' check (source in ('live', 'study', 'replay'))
);

alter table afterhours_training_nights enable row level security;
create policy pipeline_write on afterhours_training_nights for all to pipeline_rw using (true) with check (true);
grant select, insert, update, delete on afterhours_training_nights to pipeline_rw;
