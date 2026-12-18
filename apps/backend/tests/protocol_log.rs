// Integration tests for the protocol-log writer (ticket 06): file-level
// behaviour through the public API only — schema of written lines, key
// handling, best-effort contract, rotation, and concurrency. The sanitizer
// and whitelist unit tests live in the module itself (lib.rs).

use localtimer::protocol_log::{
    append_to, ProtocolError, ProtocolEvent, ProtocolEventKind, ProtocolResult,
};
use serde_json::json;
use std::path::PathBuf;

fn temp_log(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("localtimer-protocollog-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{name}.log"));
    // Clear the whole chain from previous runs.
    let _ = std::fs::remove_file(&path);
    for n in 1..=10u8 {
        let mut backup = path.as_os_str().to_os_string();
        backup.push(format!(".{n}"));
        let _ = std::fs::remove_file(PathBuf::from(backup));
    }
    path
}

#[test]
fn appended_lines_are_json_with_the_schema_fields() {
    let path = temp_log("schema");
    let mut event = ProtocolEvent::new(ProtocolEventKind::WorklogAdd, ProtocolResult::Error);
    event.key = Some("abc-1".into());
    event.entry_id = Some("42".into());
    event.error = Some(ProtocolError {
        kind: "network".into(),
        message: "No connection".into(),
    });
    event.detail = Some("retry after 5s".into());
    append_to(&path, &event);

    let content = std::fs::read_to_string(&path).unwrap();
    let lines: Vec<&str> = content.lines().collect();
    assert_eq!(lines.len(), 1, "one event, one line");
    let value: serde_json::Value = serde_json::from_str(lines[0]).expect("valid JSON Lines");
    assert_eq!(value["event"], json!("worklog.add"));
    assert_eq!(value["key"], json!("ABC-1"), "key normalized UPPERCASE");
    assert_eq!(value["entry_id"], json!("42"));
    assert_eq!(value["result"], json!("error"));
    assert_eq!(value["error"]["kind"], json!("network"));
    assert_eq!(value["error"]["message"], json!("No connection"));
    assert_eq!(value["detail"], json!("retry after 5s"));
    let ts = value["ts"].as_str().unwrap();
    assert_eq!(ts.len(), 24, "YYYY-MM-DDTHH:MM:SS.mmmZ");
    assert!(ts.ends_with('Z'));
}

#[test]
fn invalid_key_is_nulled_but_the_event_is_written() {
    let path = temp_log("invalid_key");
    let mut event = ProtocolEvent::new(ProtocolEventKind::IssueValidate, ProtocolResult::Ok);
    event.key = Some("lowercase and bad".into());
    append_to(&path, &event);

    let content = std::fs::read_to_string(&path).unwrap();
    let value: serde_json::Value = serde_json::from_str(content.lines().next().unwrap()).unwrap();
    assert!(value["key"].is_null(), "invalid key → null");
    assert_eq!(value["event"], json!("issue.validate"), "event still written");
}

#[test]
fn sanitizing_reaches_the_file() {
    let path = temp_log("sanitize_e2e");
    let mut event = ProtocolEvent::new(ProtocolEventKind::ConnectionTest, ProtocolResult::Error);
    event.error = Some(ProtocolError {
        kind: "sessionExpired".into(),
        message: "redirected to https://jira.example.com/login\nplease retry".into(),
    });
    append_to(&path, &event);

    let content = std::fs::read_to_string(&path).unwrap();
    assert_eq!(content.lines().count(), 1, "newline must not split the line");
    let value: serde_json::Value = serde_json::from_str(content.lines().next().unwrap()).unwrap();
    let message = value["error"]["message"].as_str().unwrap();
    assert!(!message.contains("://"), "URL stripped: {message}");
    assert!(!message.contains("example.com"), "URL stripped: {message}");
    assert_eq!(value["error"]["kind"], json!("sessionExpired"), "kind preserved");
}

#[test]
fn unwritable_path_does_not_panic_or_report() {
    // Best-effort contract: an unwritable path (missing parent directory)
    // returns normally — logging never fails the caller.
    let bad = std::env::temp_dir()
        .join("localtimer-protocollog-missing-dir")
        .join("deep")
        .join("jira-protocol.log");
    append_to(&bad, &ProtocolEvent::new(ProtocolEventKind::PatSave, ProtocolResult::Ok));
    assert!(!bad.exists());
}

#[test]
fn concurrent_writers_produce_one_valid_line_each() {
    // Parallel invoke calls (e.g. a sync run) must serialize: every line
    // intact, every event accounted for.
    let path = temp_log("concurrent");
    let threads: Vec<_> = (0..8)
        .map(|t| {
            let path = path.clone();
            std::thread::spawn(move || {
                for i in 0..25 {
                    let mut event =
                        ProtocolEvent::new(ProtocolEventKind::IssuesSearch, ProtocolResult::Ok);
                    event.detail = Some(format!("thread {t} line {i}"));
                    append_to(&path, &event);
                }
            })
        })
        .collect();
    for handle in threads {
        handle.join().unwrap();
    }

    let content = std::fs::read_to_string(&path).unwrap();
    let mut count = 0;
    for line in content.lines() {
        let value: serde_json::Value =
            serde_json::from_str(line).unwrap_or_else(|e| panic!("line not JSON: {line} ({e})"));
        assert!(value.get("detail").is_some());
        count += 1;
    }
    assert_eq!(count, 200, "every event produced exactly one line");
}
