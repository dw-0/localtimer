// Leak scan (ticket 03, Schicht 2 / ticket 07): one event of EACH of the
// 16 catalog kinds through the writer, then every line parsed back and
// checked — only whitelisted fields, no URL scheme in any string value,
// valid JSON Lines. This is the catalog-wide net: it also fires when a
// future event kind forgets to sanitize.

use localtimer::protocol_log::{
    append_to, ProtocolError, ProtocolEvent, ProtocolEventKind, ProtocolResult,
};
use std::path::PathBuf;

/// The event catalog (ticket 02), dotted lowercase.
const CATALOG: [&str; 16] = [
    "pat.save",
    "pat.delete",
    "pat.status",
    "connection.test",
    "issue.validate",
    "issues.search",
    "fields.list",
    "fields.discover",
    "worklog.add",
    "worklog.update",
    "worklog.delete",
    "avatar.get",
    "entry.link_key",
    "entry.unlink_key",
    "sync.run",
    "ticket.open_browser",
];

/// The log schema's whitelist — nothing else may appear on any line.
const WHITELIST: [&str; 7] =
    ["ts", "event", "key", "entry_id", "result", "error", "detail"];

fn temp_log(name: &str) -> PathBuf {
    let dir = std::env::temp_dir()
        .join(format!("localtimer-protocollog-leakscan-{}", std::process::id()));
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

/// Every string value in the tree, with its JSON path — the leak scan
/// checks each one for URL remnants.
fn string_values(value: &serde_json::Value, path: &str, out: &mut Vec<(String, String)>) {
    match value {
        serde_json::Value::String(s) => out.push((path.to_string(), s.clone())),
        serde_json::Value::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                string_values(item, &format!("{path}[{i}]"), out);
            }
        },
        serde_json::Value::Object(map) => {
            for (k, v) in map {
                string_values(v, &format!("{path}.{k}"), out);
            }
        },
        _ => {},
    }
}

/// `^[A-Z][A-Z0-9_]*-[0-9]+$` — the writer's key format; hand-rolled here
/// so the test does not share code with the thing it audits.
fn is_valid_key(key: &str) -> bool {
    let Some(dash) = key.find('-') else {
        return false;
    };
    let (project, number) = (&key[..dash], &key[dash + 1..]);
    let mut chars = project.chars();
    match chars.next() {
        Some(c) if c.is_ascii_uppercase() => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        && !number.is_empty()
        && number.chars().all(|c| c.is_ascii_digit())
}

#[test]
fn every_catalog_kind_reaches_the_file_without_leaks() {
    let path = temp_log("catalog");

    // One adversarial-ish event per kind: URLs in free text, control
    // chars, an over-long text, a lowercase key (normalizes) and one
    // invalid key (must null out). The writer must neutralize all of it.
    let kinds = [
        ProtocolEventKind::PatSave,
        ProtocolEventKind::PatDelete,
        ProtocolEventKind::PatStatus,
        ProtocolEventKind::ConnectionTest,
        ProtocolEventKind::IssueValidate,
        ProtocolEventKind::IssuesSearch,
        ProtocolEventKind::FieldsList,
        ProtocolEventKind::FieldsDiscover,
        ProtocolEventKind::WorklogAdd,
        ProtocolEventKind::WorklogUpdate,
        ProtocolEventKind::WorklogDelete,
        ProtocolEventKind::AvatarGet,
        ProtocolEventKind::EntryLinkKey,
        ProtocolEventKind::EntryUnlinkKey,
        ProtocolEventKind::SyncRun,
        ProtocolEventKind::TicketOpenBrowser,
    ];
    assert_eq!(kinds.len(), CATALOG.len());

    for (i, kind) in kinds.iter().enumerate() {
        let errored = i % 2 == 1;
        let mut event = ProtocolEvent::new(
            *kind,
            if errored {
                ProtocolResult::Error
            } else {
                ProtocolResult::Ok
            },
        );
        // The invalid-key case rides along on issue.validate (index 4),
        // mirroring the user-supplied-key path.
        event.key = Some(if i == 4 {
            "not a key".to_string()
        } else {
            "abc-1".to_string()
        });
        // entry_id is only affiliable for the worklog/entry/sync/local kinds.
        event.entry_id = matches!(
            kind,
            ProtocolEventKind::WorklogAdd
                | ProtocolEventKind::WorklogUpdate
                | ProtocolEventKind::WorklogDelete
                | ProtocolEventKind::EntryLinkKey
                | ProtocolEventKind::EntryUnlinkKey
                | ProtocolEventKind::SyncRun
                | ProtocolEventKind::TicketOpenBrowser
        )
        .then(|| "42".to_string());
        if errored {
            event.error = Some(ProtocolError {
                kind: "network".to_string(),
                message: "No connection to https://jira.example.com/browse\nsee https://docs.example.com/setup\tretry"
                    .to_string(),
            });
        }
        event.detail = Some(format!(
            "run {} — https://jira.example.com/x {} control\tchars\r\nhere",
            i,
            "y".repeat(400)
        ));
        append_to(&path, &event);
    }

    let content = std::fs::read_to_string(&path).unwrap();
    let lines: Vec<&str> = content.lines().collect();
    assert_eq!(
        lines.len(),
        CATALOG.len(),
        "one line per event — control chars must not split lines"
    );

    let mut seen_events: Vec<String> = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let value: serde_json::Value = serde_json::from_str(line)
            .unwrap_or_else(|e| panic!("line {i} is not valid JSON: {line} ({e})"));
        let obj = value
            .as_object()
            .unwrap_or_else(|| panic!("line {i} is not a JSON object: {line}"));

        // Whitelist: no field outside the schema may exist.
        for field in obj.keys() {
            assert!(
                WHITELIST.contains(&field.as_str()),
                "line {i}: non-whitelisted field {field:?}"
            );
        }

        // result: only ok/error.
        assert!(
            matches!(obj["result"].as_str(), Some("ok") | Some("error")),
            "line {i}: result must be ok/error, got {:?}",
            obj["result"]
        );

        // error: null or exactly {kind, message}.
        match &obj["error"] {
            serde_json::Value::Null => {},
            serde_json::Value::Object(eo) => {
                for field in eo.keys() {
                    assert!(
                        matches!(field.as_str(), "kind" | "message"),
                        "line {i}: error field {field:?} outside {{kind, message}}"
                    );
                }
            },
            other => panic!("line {i}: error must be null or an object, got {other}"),
        }

        // key: null (invalid → nulled) or the normalized format.
        if let Some(key) = obj["key"].as_str() {
            assert!(
                is_valid_key(key),
                "line {i}: key {key:?} is not in the normalized format"
            );
        }

        // No URL scheme anywhere in any string value (http covers https).
        let mut strings = Vec::new();
        string_values(&value, &format!("line {i}"), &mut strings);
        for (where_, s) in &strings {
            assert!(
                !s.contains("http"),
                "URL scheme leaked at {where_}: {s}"
            );
            assert!(
                !s.contains("://"),
                "URL remnant leaked at {where_}: {s}"
            );
        }

        seen_events.push(
            obj["event"]
                .as_str()
                .unwrap_or_else(|| panic!("line {i} has no event field"))
                .to_string(),
        );
    }

    // Every catalog kind logged exactly once — nothing missing, nothing extra.
    let mut expected = CATALOG.to_vec();
    expected.sort_unstable();
    seen_events.sort_unstable();
    assert_eq!(seen_events, expected, "catalog coverage mismatch");
}