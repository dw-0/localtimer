-- Jira mode: an optional ticket key shown before the description. No index
-- and no constraint — the key is not searched or filtered (same pattern as
-- 0004: pure ADD COLUMN). Empty/NULL means "no key".
ALTER TABLE time_entries ADD COLUMN jira_key TEXT;
ALTER TABLE running_session ADD COLUMN jira_key TEXT NOT NULL DEFAULT '';
