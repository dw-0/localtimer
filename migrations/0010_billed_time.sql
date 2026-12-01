-- 0010_billed_time.sql
-- Billed (rounded) time: the billable increment the user's tracked time is
-- rounded to. `billed` is a historical snapshot — computed on entry creation,
-- on every committed edit, and on manual refresh, always under the *current*
-- rate. The precise `duration` is never mutated.
-- `billed_increment` (minutes) + `billed_mode` ('up'/'down'/'nearest') record
-- the rate the snapshot was computed under, so the UI can tell a stale
-- snapshot (the rate changed since) from a fresh one. All three are NULL
-- until computed (rounding off or not yet computed) and are set together or
-- all NULL. Pure ADD COLUMN (0006/0007 pattern): no index, no constraint —
-- the columns are written and read whole, never searched or filtered.
ALTER TABLE time_entries ADD COLUMN billed INTEGER;
ALTER TABLE time_entries ADD COLUMN billed_increment INTEGER;
ALTER TABLE time_entries ADD COLUMN billed_mode TEXT;
