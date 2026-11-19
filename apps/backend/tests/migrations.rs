use rusqlite::Connection;
use std::path::PathBuf;

fn temp_db(name: &str) -> PathBuf {
    let dir = std::env::temp_dir()
        .join(format!("localtimer-dbtest-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{name}.db"));
    let _ = std::fs::remove_file(&path);
    path
}

/// Applies migrations 0001..=up_to to a connection — the same SQL files the
/// app applies via tauri-plugin-sql (include_str!), one schema source of truth.
/// Tracks applied versions in a journal table like the plugin does, so calling
/// it again only applies the new ones (the upgrade scenario).
fn apply_migrations(conn: &Connection, up_to: u8) {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS _migration_journal (version INTEGER PRIMARY KEY)",
        [],
    )
    .unwrap();
    let applied: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM _migration_journal",
            [],
            |r| r.get(0),
        )
        .unwrap();
    for (i, sql) in [
        include_str!("../../../migrations/0001_init.sql"),
        include_str!("../../../migrations/0002_index_entries_started_at.sql"),
        include_str!("../../../migrations/0003_unique_lower_references.sql"),
        include_str!("../../../migrations/0004_stop_idempotency.sql"),
        include_str!("../../../migrations/0005_jira_key.sql"),
        include_str!("../../../migrations/0006_jira_sync.sql"),
        include_str!("../../../migrations/0007_entry_updated_at.sql"),
        include_str!("../../../migrations/0008_jira_issues.sql"),
    ]
    .iter()
    .enumerate()
    .take(up_to as usize)
    {
        let version = (i + 1) as i64;
        if version <= applied {
            continue;
        }
        conn.execute_batch(sql).unwrap();
        conn.execute(
            "INSERT INTO _migration_journal (version) VALUES (?1)",
            [version],
        )
        .unwrap();
    }
}

fn column_info(
    conn: &Connection,
    table: &str,
    column: &str,
) -> (bool, Option<String>) {
    // (notnull, dflt_value) from PRAGMA table_info
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .unwrap();
    let rows: Vec<(String, i64, Option<String>)> = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(1)?,
                r.get::<_, i64>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    rows.into_iter()
        .find(|(name, _, _)| name == column)
        .map(|(_, notnull, dflt)| (notnull == 1, dflt))
        .unwrap_or_else(|| panic!("column {column} not found in {table}"))
}

#[test]
fn migration_0005_applies_to_a_fresh_database() {
    let path = temp_db("m0005_fresh");
    let conn = Connection::open(&path).unwrap();
    apply_migrations(&conn, 5);

    let (notnull, dflt) = column_info(&conn, "time_entries", "jira_key");
    assert!(!notnull, "time_entries.jira_key must be nullable");
    assert!(dflt.is_none(), "time_entries.jira_key must have no default");

    let (notnull, dflt) = column_info(&conn, "running_session", "jira_key");
    assert!(notnull, "running_session.jira_key must be NOT NULL");
    assert_eq!(dflt, Some("''".to_string()));

    // Inserting without the column: entries get NULL, the session row gets ''.
    conn.execute(
        "INSERT INTO time_entries (description, started_at, duration) VALUES ('x', '2026-01-01T09:00:00+01:00', 60)",
        [],
    )
    .unwrap();
    let key: Option<String> = conn
        .query_row("SELECT jira_key FROM time_entries", [], |r| r.get(0))
        .unwrap();
    assert_eq!(key, None);

    conn.execute(
        "INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at, token) VALUES (1, 'x', '[]', NULL, 1700000000000, 't')",
        [],
    )
    .unwrap();
    let key: String = conn
        .query_row(
            "SELECT jira_key FROM running_session WHERE singleton = 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(key, "");
}

#[test]
fn migration_0005_upgrades_a_pre_0005_database() {
    let path = temp_db("m0005_upgrade");
    let conn = Connection::open(&path).unwrap();
    apply_migrations(&conn, 4);

    // Old data, written while the column did not exist.
    conn.execute(
        "INSERT INTO time_entries (description, started_at, duration, idempotency_key) VALUES ('old', '2026-01-01T09:00:00+01:00', 60, 'tok')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at, token) VALUES (1, 'old', '[]', NULL, 1700000000000, 'tok')",
        [],
    )
    .unwrap();

    apply_migrations(&conn, 5);

    // Old entries come back with NULL (no key), old sessions with '' (no key).
    let key: Option<String> = conn
        .query_row("SELECT jira_key FROM time_entries", [], |r| r.get(0))
        .unwrap();
    assert_eq!(key, None);
    let key: String = conn
        .query_row(
            "SELECT jira_key FROM running_session WHERE singleton = 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(key, "");
}
