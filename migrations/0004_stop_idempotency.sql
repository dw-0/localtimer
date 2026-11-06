-- stop() writes the entry, then clears the session row. A crash in between
-- leaves a session that would write a duplicate on the next stop. The
-- per-run token lands in both tables, making the write idempotent:
-- restore() sees the key already in the ledger and consumes the stale session.
-- (ADD COLUMN cannot carry UNIQUE, so the constraint lives on an index.)
ALTER TABLE time_entries ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX idx_time_entries_idempotency_key
  ON time_entries(idempotency_key);
ALTER TABLE running_session ADD COLUMN token TEXT NOT NULL DEFAULT '';
