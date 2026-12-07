# Migrations

Append-only, additive-only.

A migration runs once, on the machine of every user who installs a build that
carries it, and **it can never be walked back**: `tauri-plugin-sql` runs sqlx's
`Migrator`, which checksums the SQL text of each applied migration and stores it
in the database's `_sqlx_migrations` table. Editing a shipped file — _even a
comment_ — or deleting one makes every install that already applied it fail to
open its database ("previously applied migration ... has been modified").

So:

- **Never edit or delete a shipped migration.** A correction is a new migration
  with the next number.
- **Every migration is additive.** Allowed: `CREATE TABLE`, `CREATE INDEX`, and
  `ADD COLUMN` that is nullable or carries a `DEFAULT`. Rejected: `DROP TABLE`,
  `DROP COLUMN`, `ALTER TABLE … RENAME`, `ADD COLUMN … NOT NULL` without a
  `DEFAULT`, and `UPDATE` / `DELETE` / `REPLACE` over stored rows — those
  destroy user data permanently.
  `apps/backend/tests/additive_migrations.rs` fails on a rejection and names the
  file and the offending statement; a genuine exception goes in that test's
  `EXCEPTIONS` list _with a one-line reason_ (a blank reason exempts nothing).
- **Register the file in two more places**, or the file ships as dead SQL:
  `schema::MIGRATIONS` in `apps/backend/src/lib.rs` (version, description,
  `include_str!` of the file) and `MIGRATION_FILES` in
  `apps/frontend/src/data/migration-files.ts` (the web test executor).
  `apps/backend/tests/schema_list.rs` and `migration-files.spec.ts` fail until
  both agree with this directory.

Verify with `cargo test` from `apps/backend` before you push.
