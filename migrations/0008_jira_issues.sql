-- Persisted issue identity (summary + status) captured by the on-blur
-- identity check: dialogs show it immediately instead of a Jira
-- round-trip. Refreshed on every successful blur check, never evicted.
CREATE TABLE jira_issues (
  issue_key TEXT PRIMARY KEY,
  summary TEXT NOT NULL,
  status TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
