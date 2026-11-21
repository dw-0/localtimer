use localtimer::db::run_transaction;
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
fn rolls_back_the_batch_when_a_number_does_not_fit_i64() {
    let path = temp_db("rollback_u64");
    init_schema(&path);
    let stmts = vec![
        ("INSERT INTO tags (label) VALUES (?1)".to_string(), vec![json!("a")]),
        // 2^63 does not fit SQLite's signed INTEGER: the mapper must reject
        // it and roll the whole batch back, not bind a lossy float.
        (
            "INSERT INTO tags (label) VALUES (?1)".to_string(),
            vec![json!(9223372036854775808u64)],
        ),
    ];
    let err = run_transaction(&path, &stmts).unwrap_err();
    assert!(
        err.contains("9223372036854775808"),
        "the error must name the offending value: {err}"
    );
    let conn = rusqlite::Connection::open(&path).unwrap();
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM tags", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        count, 0,
        "the whole batch must roll back — the first insert must not survive"
    );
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
