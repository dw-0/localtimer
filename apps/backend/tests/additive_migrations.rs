//! Migrations are additive-only, and this is the test that makes it more than
//! a comment: a migration is applied by tauri-plugin-sql, which runs sqlx's
//! `Migrator`, and sqlx checksums the SQL text of every applied migration — so
//! editing or deleting a shipped file ("even a comment edit", see
//! .scratch/security-hardening/issues/02) makes every existing install fail to
//! open its database. A destructive migration is therefore permanent, and the
//! next one must not destroy user data.

use std::path::PathBuf;

/// The files allowed to break the additive-only rule, each with the one-line
/// reason it is allowed. An entry with a blank reason exempts nothing, so an
/// exemption always says why it exists.
const EXCEPTIONS: &[(&str, &str)] = &[];

fn migrations_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../migrations")
}

fn sql_files() -> Vec<String> {
    let mut files: Vec<String> = std::fs::read_dir(migrations_dir())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|f| f.ends_with(".sql"))
        .collect();
    files.sort();
    files
}

/// `--` comments carry the forbidden words long before any statement does
/// ("no DROP TABLE here", "this replaces nothing"), so the guard matches
/// statements only.
fn without_comments(sql: &str) -> String {
    sql.lines()
        .map(|line| line.split_once("--").map_or(line, |(code, _)| code))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Statements of a migration, comments stripped. Splitting on `;` is enough
/// for this repo's migrations: none carries a `;` inside a string literal.
/// shortcut: no quote-aware split, upgrade if a migration ever needs one.
fn statements(sql: &str) -> Vec<String> {
    without_comments(sql)
        .split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect()
}

fn normalize(statement: &str) -> String {
    statement
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_uppercase()
}

/// Why a statement destroys user data, or `None` when it only adds.
///
/// Matching is per statement and anchored where it matters: `ON DELETE
/// CASCADE` inside a foreign key is not a `DELETE`, and a statement is only a
/// rewrite when the keyword *starts* it.
fn destruction(statement: &str) -> Option<&'static str> {
    let s = normalize(statement);
    if s.contains("DROP TABLE") {
        return Some("DROP TABLE");
    }
    if s.contains("DROP COLUMN") {
        return Some("DROP COLUMN");
    }
    if s.contains(" RENAME ") || s.starts_with("RENAME") {
        return Some("RENAME");
    }
    if ["UPDATE", "DELETE", "REPLACE INTO"]
        .iter()
        .any(|keyword| s.starts_with(keyword))
    {
        return Some("rewrite of stored rows");
    }
    // "ADD " rather than "ADD COLUMN": the COLUMN keyword is optional in
    // SQLite, and a NOT NULL column without a DEFAULT cannot be added to a
    // table that already holds rows.
    // shortcut: one NOT NULL clause per ADD is judged for the whole ALTER, so
    // a multi-action ALTER mixing a defaulted and an undefaulted add passes;
    // write one ADD COLUMN per statement to stay unambiguous.
    if s.starts_with("ALTER TABLE")
        && s.contains("ADD ")
        && s.contains("NOT NULL")
        && !s.contains("DEFAULT")
    {
        return Some("ADD COLUMN NOT NULL without a DEFAULT");
    }
    None
}

fn exempt(file: &str, exceptions: &[(&str, &str)]) -> bool {
    exceptions
        .iter()
        .any(|&(name, reason)| name == file && !reason.trim().is_empty())
}

/// The offending statements of one migration, as (statement, reason).
fn offenders(sql: &str) -> Vec<(String, &'static str)> {
    statements(sql)
        .into_iter()
        .filter_map(|statement| {
            destruction(&statement).map(|reason| (statement, reason))
        })
        .collect()
}

#[test]
fn every_migration_is_additive() {
    for file in sql_files() {
        if exempt(&file, EXCEPTIONS) {
            continue;
        }
        let sql =
            std::fs::read_to_string(migrations_dir().join(&file)).unwrap();
        let bad = offenders(&sql);
        assert!(
            bad.is_empty(),
            "{file} is not additive and a migration cannot be walked back: {}",
            bad.iter()
                .map(|(statement, reason)| format!("{reason}: {statement}"))
                .collect::<Vec<_>>()
                .join("; ")
        );
    }
}

/// The files on disk pass on their own merits, exemption-blind: the list exists
/// for a future migration that genuinely cannot be additive, so an exemption
/// must never be how today's files are made to pass. Asserting instead that
/// EXCEPTIONS stays empty would make the list unusable — adding a legitimate
/// entry would fail this test and force the next person to delete it.
#[test]
fn every_migration_on_disk_passes_without_an_exemption() {
    for file in sql_files() {
        let sql =
            std::fs::read_to_string(migrations_dir().join(&file)).unwrap();
        let bad = offenders(&sql);
        assert!(
            bad.is_empty(),
            "{file} is not additive; an exemption is a decision that has to be \
             written down, not a way to make this test pass: {}",
            bad.iter()
                .map(|(statement, reason)| format!("{reason}: {statement}"))
                .collect::<Vec<_>>()
                .join("; ")
        );
    }
}

#[test]
fn an_exemption_only_works_with_a_reason() {
    assert!(
        !exempt("0001_init.sql", EXCEPTIONS),
        "an unlisted file is never exempt"
    );
    let listed =
        [("0099_needs_an_exception.sql", "drops a legacy cache table")];
    assert!(
        exempt("0099_needs_an_exception.sql", &listed),
        "a listed file with a reason is exempt"
    );
    assert!(
        !exempt(
            "0099_needs_an_exception.sql",
            &[("0099_needs_an_exception.sql", "  ")]
        ),
        "a listed file whose reason was removed is not exempt"
    );
    // The reason is the point: dropping it drops the exemption, not the rule.
    assert!(
        EXCEPTIONS
            .iter()
            .all(|(_, reason)| !reason.trim().is_empty()),
        "every exemption in EXCEPTIONS must carry its reason"
    );
}

/// The guard itself, on fixtures: each forbidden shape must be caught, and
/// each allowed shape must not be. A guard that never fires is worse than no
/// guard, because it reads as approval.
#[test]
fn the_guard_catches_destructive_statements_and_passes_additive_ones() {
    for forbidden in [
        "DROP TABLE time_entries;",
        "ALTER TABLE time_entries DROP COLUMN description;",
        "ALTER TABLE time_entries RENAME TO entries;",
        "ALTER TABLE time_entries RENAME COLUMN description TO text;",
        "ALTER TABLE time_entries ADD COLUMN note TEXT NOT NULL;",
        "ALTER TABLE tags ADD COLUMN label TEXT NOT NULL;",
        "UPDATE time_entries SET duration = 0;",
        "DELETE FROM time_entries;",
        "REPLACE INTO time_entries (id) VALUES (1);",
    ] {
        let bad = offenders(forbidden);
        assert_eq!(
            bad.len(),
            1,
            "the guard must reject `{forbidden}`, got {:?}",
            bad.iter().map(|(s, r)| (s.clone(), r)).collect::<Vec<_>>()
        );
    }

    for allowed in [
        "CREATE TABLE tags (id INTEGER PRIMARY KEY, label TEXT NOT NULL UNIQUE);",
        "CREATE UNIQUE INDEX idx_tags_label ON tags(label);",
        "ALTER TABLE time_entries ADD COLUMN idempotency_key TEXT;",
        "ALTER TABLE running_session ADD COLUMN token TEXT NOT NULL DEFAULT '';",
        "CREATE TABLE entry_tags (entry_id INTEGER NOT NULL REFERENCES \
         time_entries(id) ON DELETE CASCADE, tag_id INTEGER NOT NULL REFERENCES \
         tags(id) ON DELETE CASCADE);",
        "-- this migration drops nothing and replaces no row\n\
         ALTER TABLE tags ADD COLUMN color TEXT;",
    ] {
        assert!(
            offenders(allowed).is_empty(),
            "the guard must accept `{allowed}`"
        );
    }
}

/// The comment strip is what keeps 0001's long headers (and the next
/// contributor's) from tripping the guard on prose alone.
#[test]
fn comments_are_stripped_before_matching() {
    let sql =
        "-- DROP TABLE time_entries\n-- UPDATE ... DELETE ... REPLACE INTO\n\
               CREATE INDEX idx ON time_entries(started_at);";
    assert!(offenders(sql).is_empty(), "a comment must never offend");
    assert_eq!(statements(sql).len(), 1);
}
