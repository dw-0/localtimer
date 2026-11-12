-- 0007_entry_updated_at.sql
-- Last edit time of an entry (local ISO, e.g. 2026-02-12T13:45:00.000+0100).
-- Set whenever the entry is created or edited (duration, description, start,
-- key, project, tags) — never by Jira sync writes (markSynced / clearSync).
-- Drives the "out of date" badge of ticket 04: a synced entry whose
-- updated_at is later than its jira_synced_at was edited after its last
-- sync and must be re-logged (or removed) again. NULL for rows created
-- before this migration: read as "not out of date".
ALTER TABLE time_entries ADD COLUMN updated_at TEXT;
