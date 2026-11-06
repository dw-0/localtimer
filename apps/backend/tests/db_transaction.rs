use localtimer::db::{db_file_path, run_transaction};
use serde_json::json;
use std::path::PathBuf;

fn temp_db(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("localtimer-dbtest-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{name}.db"));
    let _ = std::fs::remove_file(&path);
    path
}

fn init_schema(path: &PathBuf) {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.execute(
        "CREATE TABLE tags (id INTEGER PRIMARY KEY, label TEXT NOT NULL UNIQUE)",
        [],
    )
    .unwrap();
}

#[test]
fn applies_all_statements_after_successful_commit() {
    let path = temp_db("commit_ok");
    init_schema(&path);
    let stmts = vec![
        ("INSERT INTO tags (label) VALUES (?1)".to_string(), vec![json!("a")]),
        ("INSERT INTO tags (label) VALUES (?1)".to_string(), vec![json!("b")]),
        ("UPDATE tags SET label = ?2 WHERE label = ?1".to_string(), vec![json!("b"), json!("c")]),
    ];
    run_transaction(&path, &stmts).expect("transaction should commit");
    let conn = rusqlite::Connection::open(&path).unwrap();
    let labels: Vec<String> = {
        let mut s = conn
            .prepare("SELECT label FROM tags ORDER BY label")
            .unwrap();
        s.query_map(rusqlite::params![], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    assert_eq!(labels, vec!["a", "c"]);
}

#[test]
fn rolls_back_everything_when_a_statement_fails() {
    let path = temp_db("rollback_sql_error");
    init_schema(&path);
    let stmts = vec![
        ("INSERT INTO tags (label) VALUES (?1)".to_string(), vec![json!("a")]),
        // fails: no such table
        ("INSERT INTO missing (x) VALUES (?1)".to_string(), vec![json!("z")]),
        ("INSERT INTO tags (label) VALUES (?1)".to_string(), vec![json!("b")]),
    ];
    assert!(
        run_transaction(&path, &stmts).is_err(),
        "transaction must report the failing statement"
    );
    let conn = rusqlite::Connection::open(&path).unwrap();
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM tags", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0, "everything before the failure must be rolled back");
}

#[test]
fn rolls_back_on_param_violation_not_only_sql_errors() {
    let path = temp_db("rollback_constraint");
    init_schema(&path);
    let stmts = vec![
        ("INSERT INTO tags (label) VALUES (?1)".to_string(), vec![json!("a")]),
        // label is UNIQUE — second insert of the same value violates it
        ("INSERT INTO tags (label) VALUES (?1)".to_string(), vec![json!("a")]),
    ];
    assert!(run_transaction(&path, &stmts).is_err());
    let conn = rusqlite::Connection::open(&path).unwrap();
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM tags", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn rejects_param_types_sqlite_cannot_store() {
    let path = temp_db("rejects_array_param");
    init_schema(&path);
    let stmts = vec![(
        "INSERT INTO tags (label) VALUES (?1)".to_string(),
        vec![json!(["not", "a", "scalar"])],
    )];
    assert!(
        run_transaction(&path, &stmts).is_err(),
        "objects/arrays have no sqlite binding and must be rejected"
    );
}

#[test]
fn succeeds_with_zero_statements() {
    let path = temp_db("empty");
    init_schema(&path);
    assert!(run_transaction(&path, &[]).is_ok());
}

#[test]
fn db_file_path_selects_dev_or_prod_name() {
    let dir = PathBuf::from("/data/app");
    assert_eq!(db_file_path(&dir, true), dir.join("app.dev.db"));
    assert_eq!(db_file_path(&dir, false), dir.join("app.db"));
}
