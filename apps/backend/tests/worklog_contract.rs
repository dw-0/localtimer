//! The worklog commands cross the IPC seam as one camelCase `worklog` object,
//! but a mismatch between the Rust struct and the TS invoke args only shows up
//! at runtime (Tauri fails to deserialize it). These tests hold both sides of
//! that contract together: the Rust `WorklogInput` field set, and the args
//! `jira.service.ts` actually sends for `jira_add_worklog`.

use std::path::PathBuf;

fn read(path: &str) -> String {
    std::fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join(path),
    )
    .expect("source file must be readable")
}

/// The wire names of `WorklogInput`'s fields, derived from the Rust source so
/// the test breaks when the struct changes.
#[test]
fn the_worklog_input_struct_declares_the_three_wire_fields() {
    let lib_rs = read("apps/backend/src/lib.rs");
    let start = lib_rs
        .find("pub struct WorklogInput {")
        .expect("lib.rs must declare WorklogInput");
    let body = &lib_rs[start..];
    let fields: Vec<&str> = body
        .lines()
        .skip(1)
        .take_while(|line| !line.trim().ends_with('}'))
        .filter_map(|line| {
            let decl = line.trim().trim_start_matches("pub ");
            decl.split_once(':').map(|(name, _)| name.trim())
        })
        .collect();
    assert_eq!(fields, vec!["started", "time_spent_seconds", "comment"]);

    let derive = lib_rs[..start]
        .rsplit_once("#[derive(")
        .map(|(_, rest)| rest)
        .expect("WorklogInput must derive");
    assert!(
        derive.contains("Deserialize"),
        "WorklogInput must Deserialize: {derive:?}"
    );
    assert!(
        derive.contains(r#"rename_all = "camelCase""#),
        "the wire names must be camelCase: {derive:?}"
    );
}

/// The frontend half of the contract: the invoke args for `jira_add_worklog`.
#[test]
fn the_frontend_sends_one_worklog_object_to_the_worklog_commands() {
    let service = read("apps/frontend/src/data/jira.service.ts");
    for command in ["jira_add_worklog", "jira_update_worklog"] {
        let needle = format!("\"{command}\"");
        let start = service
            .find(&needle)
            .unwrap_or_else(|| panic!("jira.service.ts must invoke {command}"));
        let open = service[start..].find('{').expect("invoke args object");
        let close = service[open + start..].find("\n    })").expect("args close");
        let args = &service[start + open..start + open + close];
        assert!(
            args.contains("worklog,") || args.contains("worklog }"),
            "{command} must receive the worklog as one object, got: {args}"
        );
        assert!(
            !args.contains("started:") && !args.contains("timeSpentSeconds:"),
            "{command} must not spread the worklog fields, got: {args}"
        );
    }
}