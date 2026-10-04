// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Schema v1 — see .scratch/better-toggl/spec.md. Runs on load, versioned, idempotent.
const SCHEMA_V1: &str = r#"
CREATE TABLE tags (
  id INTEGER PRIMARY KEY,
  label TEXT NOT NULL UNIQUE,
  color TEXT
);
CREATE TABLE projects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  color TEXT
);
CREATE TABLE time_entries (
  id INTEGER PRIMARY KEY,
  description TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  duration INTEGER NOT NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL
);
CREATE TABLE entry_tags (
  entry_id INTEGER NOT NULL REFERENCES time_entries(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (entry_id, tag_id)
);
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"#;

fn main() {
    #[cfg(target_os = "linux")]
    unsafe {
        std::env::set_var("__NV_DISABLE_EXPLICIT_SYNC", "1");
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
    }

    tauri::Builder::default()
        .plugin(
            tauri_plugin_sql::Builder::new()
                .add_migrations(
                    "sqlite:app.db",
                    vec![tauri_plugin_sql::Migration {
                        version:     1,
                        description: "init schema v1",
                        sql:         SCHEMA_V1,
                        kind:        tauri_plugin_sql::MigrationKind::Up,
                    }],
                )
                .build(),
        )
        .run(tauri::generate_context!())
        .expect("error while running Localtime");
}
