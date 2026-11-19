-- Snapshot cache of the issues assigned to the connected user (ticket 02):
-- the header head-list and the "more..." dialog read it. Every full refresh
-- upserts the seen keys with assigned = 1 and — only when the fetch covered
-- the complete result (fetched_count >= total) — clears assigned = 0 for the
-- keys that fell out of it. Rows are never evicted, the table is never
-- emptied; Jira mode off simply stops touching it (persistence gate).
CREATE TABLE jira_assigned_issues (
  issue_key TEXT PRIMARY KEY,
  summary TEXT NOT NULL,
  status TEXT NOT NULL,
  project_key TEXT,
  updated TEXT,
  fetched_at TEXT NOT NULL,
  assigned INTEGER NOT NULL DEFAULT 1
);
