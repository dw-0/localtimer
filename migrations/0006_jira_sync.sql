-- Jira sync: one-way manual worklog sync (app -> Jira). NULL = never synced.
-- Convention: all four columns are set together or all NULL. A NULL
-- jira_worklog_id is the "never synced" marker the UI and the domain read.
-- jira_issue_key is a snapshot of the key *sent* (the editable jira_key
-- column may change afterwards; the sync must stay auditable).
-- jira_issue_id is the numeric id Jira returns on the worklog POST — the
-- re-log / remove endpoints (ticket 04) key off jira_worklog_id + jira_issue_key.
-- Pure ADD COLUMN (0004/0005 pattern): no index, no constraint — the columns
-- are written and read whole, never searched or filtered.
ALTER TABLE time_entries ADD COLUMN jira_issue_key TEXT;
ALTER TABLE time_entries ADD COLUMN jira_worklog_id TEXT;
ALTER TABLE time_entries ADD COLUMN jira_issue_id TEXT;
ALTER TABLE time_entries ADD COLUMN jira_synced_at TEXT;
