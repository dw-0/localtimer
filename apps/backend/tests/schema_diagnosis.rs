use localtimer::schema::{diagnosis, known_version, JournalState};
use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};

const JOURNAL_TABLE: &str = "_sqlx_migrations";

fn temp_db(name: &str) -> PathBuf {
    let dir = std::env::temp_dir()
        .join(format!("localtimer-probe-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{name}.db"));
    let _ = std::fs::remove_file(&path);
    path
}

/// The journal table in sqlx-sqlite 0.8.x's own shape. The name is not a guess:
/// `_sqlx_migrations` is what the app's real databases carry, and this fixture
/// carries the columns the migrator reads — so a wrong table name or column
/// fails here instead of shipping a probe that always answers "fresh".
fn write_journal(path: &Path, versions: &[i64]) {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(
        "CREATE TABLE _sqlx_migrations (
            version BIGINT PRIMARY KEY,
            description TEXT NOT NULL,
            installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            success BOOLEAN NOT NULL,
            checksum BLOB NOT NULL,
            execution_time BIGINT NOT NULL
        );",
    )
    .unwrap();
    for version in versions {
        conn.execute(
            "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)
             VALUES (?1, 'm', 1, x'00', 0)",
            [*version],
        )
        .unwrap();
    }
}

#[test]
fn a_database_migrated_by_this_build_is_up_to_date() {
    let path = temp_db("diagnosis_uptodate");
    write_journal(
        &path,
        &localtimer::schema::MIGRATIONS
            .iter()
            .map(|(version, _, _)| *version as i64)
            .collect::<Vec<_>>(),
    );
    let report = diagnosis(&path).unwrap();
    assert_eq!(report.state, JournalState::UpToDate);
    assert_eq!(report.version, known_version() as i64);
    assert_eq!(report.known, known_version());
}

#[test]
fn a_journal_one_version_higher_is_the_newer_case() {
    let path = temp_db("diagnosis_newer");
    let newer = known_version() as i64 + 1;
    write_journal(&path, &[1, known_version() as i64, newer]);
    let report = diagnosis(&path).unwrap();
    assert_eq!(report.state, JournalState::NewerThanThisBuild);
    assert_eq!(report.version, newer);
}

#[test]
fn a_journal_with_no_rows_is_fresh() {
    let path = temp_db("diagnosis_fresh");
    write_journal(&path, &[]);
    let report = diagnosis(&path).unwrap();
    assert_eq!(report.state, JournalState::Fresh);
    assert_eq!(report.version, 0);
}

/// An unreadable database must not be mistaken for the downgrade case — the UI
/// keeps its generic message for exactly these.
#[test]
fn a_missing_file_and_a_journalless_file_are_errors() {
    let missing = temp_db("diagnosis_missing");
    assert!(diagnosis(&missing).is_err());

    let journalless = temp_db("diagnosis_journalless");
    Connection::open(&journalless).unwrap();
    let err = diagnosis(&journalless).unwrap_err();
    assert!(
        err.contains("no such table"),
        "the error must say what could not be read: {err}"
    );
}

/// The probe must not touch the database: applying or marking a migration here
/// would defeat its purpose.
#[test]
fn the_probe_applies_nothing_and_writes_nothing() {
    let path = temp_db("diagnosis_readonly");
    write_journal(&path, &[1]);
    let before = std::fs::read(&path).unwrap();
    assert_eq!(diagnosis(&path).unwrap().state, JournalState::UpToDate);
    assert_eq!(
        std::fs::read(&path).unwrap(),
        before,
        "the probe modified the database file"
    );

    let conn = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .unwrap();
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(tables, vec![JOURNAL_TABLE.to_string()]);
}
