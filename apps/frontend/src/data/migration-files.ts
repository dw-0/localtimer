/**
 * The migration filenames in apply order, mirroring Rust's `schema::MIGRATIONS`
 * (apps/backend/src/lib.rs), which embeds these same migrations/ files.
 *
 * A checked-in list rather than runtime discovery: the web/sqlite-wasm executor
 * runs in a browser/webview with no filesystem access, and the Angular builder
 * supports neither `import.meta.glob` nor `?raw` .sql imports — the files ship
 * as assets (see project.json) and are fetched over HTTP. `migration-files.spec.ts`
 * fails when this list and migrations/ on disk disagree, which is what keeps the
 * two honest; `schema_list.rs` does the same for the Rust side.
 */
export const MIGRATION_FILES = [
  "0001_init.sql",
  "0002_index_entries_started_at.sql",
  "0003_unique_lower_references.sql",
  "0004_stop_idempotency.sql",
  "0005_jira_key.sql",
  "0006_jira_sync.sql",
  "0007_entry_updated_at.sql",
  "0008_jira_issues.sql",
  "0009_jira_assigned_issues.sql",
  "0010_billed_time.sql",
  "0011_tag_source_field.sql",
];
