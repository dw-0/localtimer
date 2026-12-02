// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle,
    Manager,
    RunEvent,
    Theme,
    WebviewUrl,
    WebviewWindowBuilder,
    Window,
    WindowEvent,
};

// Dev builds (`tauri dev`) use app.dev.db so testing never touches the
// production app.db in the same config directory. cfg!(debug_assertions)
// is true exactly for `tauri dev` builds and false for `tauri build`.
fn sql_database() -> &'static str {
    if cfg!(debug_assertions) {
        "sqlite:app.dev.db"
    } else {
        "sqlite:app.db"
    }
}

// The frontend loads the DB this reports (preload and migrations use the same
// value), so both sides can never drift apart.
#[tauri::command]
fn db_name() -> String {
    sql_database().to_string()
}
/// Version + build metadata for the About pane. The version comes from
/// tauri.conf.json (single source of truth); build number, date and commit
/// are baked in by build.rs (CI may override them via env vars).
#[derive(serde::Serialize)]
struct AppMeta {
    version: String,
    build: Option<String>,
    build_date: Option<String>,
    commit: Option<String>,
}
#[tauri::command]
fn app_meta(app: tauri::AppHandle) -> AppMeta {
    AppMeta {
        version: app.package_info().version.to_string(),
        build: option_env!("LOCALTIMER_BUILD_NUMBER").map(String::from),
        build_date: option_env!("LOCALTIMER_BUILD_DATE").map(String::from),
        commit: option_env!("LOCALTIMER_GIT_SHA").map(String::from),
    }
}

// CSV export: the user picks the destination in a native save dialog and
// the file is written within the same command. The webview holds no
// filesystem permission, so a compromised script cannot bypass the dialog
#[tauri::command]
async fn export_csv(
    window: Window,
    content: String,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let mut builder = window.dialog().file();
    #[cfg(any(windows, target_os = "macos"))]
    {
        builder = builder.set_parent(&window);
    }
    if let Some(requested) = &default_path {
        // Mirror the dialog plugin's own IPC default-path handling.
        let path = std::path::Path::new(requested)
            .components()
            .collect::<std::path::PathBuf>();
        if path.is_file() || !path.exists() {
            if let (Some(parent), Some(file_name)) =
                (path.parent(), path.file_name())
            {
                if parent.components().count() > 0 {
                    builder = builder.set_directory(parent);
                }
                builder = builder.set_file_name(file_name.to_string_lossy());
            } else {
                builder = builder.set_directory(&path);
            }
        } else {
            builder = builder.set_directory(&path);
        }
    }

    let path = tauri::async_runtime::spawn_blocking(
        move || -> Result<Option<String>, String> {
            let path = match builder
                .blocking_save_file()
                .and_then(|file_path| file_path.into_path().ok())
            {
                | Some(p) => p,
                | None => return Ok(None),
            };
            std::fs::write(&path, &content).map_err(|e| {
                format!("failed to write {}: {e}", path.display())
            })?;
            Ok(Some(path.to_string_lossy().into_owned()))
        },
    )
    .await
    .map_err(|e| e.to_string())??;
    Ok(path)
}

// Executes every statement on one connection, atomically: the plugin-sql
// surface (select/execute) routes each command to an arbitrary pooled
// connection, so multi-statement writes can neither stay on one connection
// nor roll back.
//
// The connection must land on the exact file the plugin-sql pool uses.
// That resolution is private to the plugin (tauri-plugin-sql 2.5.0,
// wrapper::path_mapper: the name after "sqlite:" joined onto the app
// CONFIG directory), and the plugin exposes no pool/connection accessor
// (DbPool::sqlite() is commented out in 2.5.0) — so we mirror the
// resolution here and open our own connection. It must follow
// sql_database(), the same string the frontend Database.load()s; do not
// re-derive the name from anywhere else. Pitfall history: an earlier
// version used app_data_dir() instead of app_config_dir(), silently
// created a second empty database and failed with "no such table" while
// every read (plugin-sql pool) worked. If the plugin ever gains a public
// pool accessor, prefer borrowing it over this mirrored path.
#[tauri::command]
async fn db_transaction(
    app: AppHandle,
    statements: Vec<(String, Vec<serde_json::Value>)>,
) -> tauri::Result<()> {
    let name =
        sql_database()
            .split_once(':')
            .map(|(_, n)| n)
            .ok_or_else(|| {
                tauri::Error::Io(std::io::Error::other(
                    "db name must be a 'sqlite:<file>' url",
                ))
            })?;
    let mut path = app.path().app_config_dir()?;
    path.push(name);
    localtimer::db::run_transaction(&path, &statements)
        .map_err(|e| tauri::Error::Io(std::io::Error::other(e)))
}

// Jira PAT storage — the token stays in the OS secret store (macOS
// Keychain). The keychain service is the app bundle id, read from
// tauri.conf.json at runtime so config and storage can never drift.
// Errors are generic (see localtimer::jira) — nothing in an error path
// may carry token material.
#[tauri::command]
fn jira_save_pat(app: AppHandle, pat: String) -> Result<(), String> {
    let service = app.config().identifier.clone();
    localtimer::jira::save_pat(&service, &pat)
}

#[tauri::command]
fn jira_pat_status(
    app: AppHandle,
) -> Result<localtimer::jira::PatStatus, String> {
    let service = app.config().identifier.clone();
    localtimer::jira::pat_status(&service)
}

#[tauri::command]
fn jira_delete_pat(app: AppHandle) -> Result<(), String> {
    let service = app.config().identifier.clone();
    localtimer::jira::delete_pat(&service)
}

// GET /rest/api/2/myself; the PAT is read from the keychain in Rust and
// never crosses the command boundary. Errors are structured (JiraError)
// so the settings pane can map 401/403/network per the design.
#[tauri::command]
async fn jira_test_connection(
    app: AppHandle,
    base: String,
) -> Result<localtimer::jira::JiraUser, localtimer::jira::JiraError> {
    localtimer::jira::test_connection(&app.config().identifier, &base).await
}

// GET /rest/api/2/issue/{key} for the sync dialog (key, summary, type, status).
#[tauri::command]
async fn jira_validate_issue(
    app: AppHandle,
    base: String,
    key: String,
) -> Result<localtimer::jira::IssueSummary, localtimer::jira::JiraError> {
    localtimer::jira::validate_issue(&app.config().identifier, &base, &key)
        .await
}
// GET /rest/api/2/search for the issues assigned to the connected user
// (jql = assignee = currentUser() ORDER BY updated DESC, maxResults capped
// at 100 server-side). Fresh on every call — the frontend caches.
#[tauri::command]
async fn jira_search_issues(
    app: AppHandle,
    base: String,
    start_at: u32,
    max_results: u32,
) -> Result<localtimer::jira::SearchPage, localtimer::jira::JiraError> {
    localtimer::jira::search_issues(
        &app.config().identifier,
        &base,
        start_at,
        max_results,
    )
    .await
}

// POST /rest/api/2/issue/{key}/worklog — the manual sync (ticket 03). The
// frontend reformats the entry's start to the device local-timezone ISO shape
// and passes the duration in seconds (its domain unit). The returned worklog
// id + issue id are what ticket 04 (re-log / remove) stores and uses.
#[tauri::command]
async fn jira_add_worklog(
    app: AppHandle,
    base: String,
    key: String,
    started: String,
    time_spent_seconds: u64,
    comment: String,
) -> Result<localtimer::jira::WorklogResult, localtimer::jira::JiraError> {
    localtimer::jira::add_worklog(
        &app.config().identifier,
        &base,
        &key,
        &started,
        time_spent_seconds,
        &comment,
    )
    .await
}

// PUT /rest/api/2/issue/{key}/worklog/{id} — the re-sync after an entry edit
// (ticket 04). The frontend resends the entry's current start/duration/
// description. A 404 (worklog deleted out-of-band) is the structured
// worklogNotFound error the UI turns into its recovery offer.
#[tauri::command]
async fn jira_update_worklog(
    app: AppHandle,
    base: String,
    key: String,
    worklog_id: String,
    started: String,
    time_spent_seconds: u64,
    comment: String,
) -> Result<(), localtimer::jira::JiraError> {
    localtimer::jira::update_worklog(
        &app.config().identifier,
        &base,
        &key,
        &worklog_id,
        &started,
        time_spent_seconds,
        &comment,
    )
    .await
}

// DELETE /rest/api/2/issue/{key}/worklog/{id} — the un-sync (ticket 04);
// success is a 204 without body, the frontend clears the sync state.
#[tauri::command]
async fn jira_delete_worklog(
    app: AppHandle,
    base: String,
    key: String,
    worklog_id: String,
) -> Result<(), localtimer::jira::JiraError> {
    localtimer::jira::delete_worklog(
        &app.config().identifier,
        &base,
        &key,
        &worklog_id,
    )
    .await
}

// The connected user's avatar as a data URL. Fetched in Rust with the Bearer
// PAT because a webview <img> cannot carry the header (the instance would
// answer its session-less request with a placeholder image, HTTP 200).
// None = no avatar on the profile (UI falls back to initials).
#[tauri::command]
async fn jira_get_avatar(
    app: AppHandle,
    base: String,
) -> Result<Option<String>, localtimer::jira::JiraError> {
    localtimer::jira::get_avatar(&app.config().identifier, &base).await
}

// One window creation path: called from setup(), the tray "open" item,
// and RunEvent::Reopen (macOS dock click). The label must stay "main" —
// capabilities/default.json is scoped to it.
fn create_main_window(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        // show() is a no-op unless we hid the window on macOS close.
        window.show()?;
        window.set_focus()?; // guard against a double "Open"
        return Ok(());
    }
    let url = if cfg!(debug_assertions) {
        WebviewUrl::External("http://localhost:1420".parse().unwrap())
    } else {
        WebviewUrl::App("index.html".into())
    };
    let window = WebviewWindowBuilder::new(app, "main", url)
        .title(&format!("Localtimer — {}", app.package_info().version))
        .inner_size(1200.0, 800.0)
        .min_inner_size(360.0, 480.0)
        .build()?;
    let handle = window.clone();
    window.on_window_event(move |event| {
        match event {
            | WindowEvent::CloseRequested {
                api, ..
            } => {
                api.prevent_close();
                if cfg!(target_os = "macos") {
                    // macOS: hide — re-showing a hidden window is safe, and the
                    // live webview preserves in-memory state across close/reopen.
                    if let Err(e) = handle.hide() {
                        eprintln!("failed to hide window: {e}");
                    }
                } else {
                    // Linux/Windows: destroy — a hidden (surviving) window hits
                    // a GTK3/KWin Wayland decoration hit-testing bug on re-show.
                    if let Err(e) = handle.destroy() {
                        eprintln!("failed to destroy window: {e}");
                    }
                }
            },
            | WindowEvent::ThemeChanged(theme) => {
                update_tray_icon(handle.app_handle(), *theme)
            },
            | _ => {},
        }
    });
    Ok(())
}

// Rebuilds the tray icon for the given theme. The window has no explicit
// theme, so the OS flips it at runtime (WindowEvent::ThemeChanged) and the
// baked-in startup icon would otherwise go stale until the next launch.
fn update_tray_icon(app: &AppHandle, theme: Theme) {
    let is_dark = theme == Theme::Dark;
    let icon =
        match Image::from_bytes(localtimer::tray::tray_icon_bytes(is_dark)) {
            | Ok(icon) => icon,
            | Err(e) => {
                eprintln!("failed to decode tray icon: {e}");
                return;
            },
        };
    if let Some(tray) = app.tray_by_id("default")
        && let Err(e) = tray.set_icon(Some(icon))
    {
        eprintln!("failed to update tray icon: {e}");
    }
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    // The window has no explicit theme, so theme() resolves to the system
    // default; the runtime flip is handled in create_main_window's
    // WindowEvent::ThemeChanged branch.
    let is_dark = app
        .get_webview_window("main")
        .and_then(|w| w.theme().ok())
        .is_some_and(|t| t == Theme::Dark);
    let icon = Image::from_bytes(localtimer::tray::tray_icon_bytes(is_dark))?;
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    TrayIconBuilder::new()
        .icon(icon)
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            | "open" => {
                let _ = create_main_window(app);
            },
            | "quit" => {
                // app.exit(0) -> ExitRequested with code: Some(0), which
                // passes the exit guard in main(); implicit exit is None
                app.exit(0);
            },
            | _ => {},
        })
        .build(app)?;
    Ok(())
}

fn main() {
    #[cfg(target_os = "linux")]
    unsafe {
        std::env::set_var("__NV_DISABLE_EXPLICIT_SYNC", "1");
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
    }

    let app = tauri::Builder::default()
        // Single instance is registered *after* the chain, release builds only
        // (see below) — the lock is keyed by bundle identifier, which the dev
        // build shares, so a dev launch would exit while the production app
        // runs. That would defeat the whole point of the dev database.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(
            tauri_plugin_sql::Builder::new()
                .add_migrations(
                    sql_database(),
                    vec![
                        tauri_plugin_sql::Migration {
                            version: 1,
                            description: "init schema v1",
                            // v1 DDL is shared with the test adapter via migrations/ — one schema source of truth.
                            sql: include_str!("../../../migrations/0001_init.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 2,
                            description: "index time_entries(started_at) for windowed loads",
                            sql: include_str!("../../../migrations/0002_index_entries_started_at.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 3,
                            description: "case-insensitive unique indexes on tags/projects",
                            sql: include_str!("../../../migrations/0003_unique_lower_references.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 4,
                            description: "per-run token + idempotency key for crash-safe stop",
                            sql: include_str!("../../../migrations/0004_stop_idempotency.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 5,
                            description: "optional jira key on entries and the running session",
                            sql: include_str!("../../../migrations/0005_jira_key.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 6,
                            description: "jira sync state on entries (issue key, worklog id, issue id, synced at)",
                            sql: include_str!("../../../migrations/0006_jira_sync.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 7,
                            description: "last-edit timestamp on entries (drives the jira out-of-date badge)",
                            sql: include_str!("../../../migrations/0007_entry_updated_at.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 8,
                            description: "persisted jira issue identity (summary + status) from the on-blur check",
                            sql: include_str!("../../../migrations/0008_jira_issues.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 9,
                            description: "snapshot cache of the user's assigned jira issues (assigned flag, no eviction)",
                            sql: include_str!("../../../migrations/0009_jira_assigned_issues.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                        tauri_plugin_sql::Migration {
                            version: 10,
                            description: "billed (rounded) time + the rate it was computed under (increment + mode)",
                            sql: include_str!("../../../migrations/0010_billed_time.sql"),
                            kind: tauri_plugin_sql::MigrationKind::Up,
                        },
                    ],
                )
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            db_name, app_meta, db_transaction, export_csv, jira_save_pat, jira_pat_status,
            jira_delete_pat,
            jira_test_connection, jira_validate_issue, jira_search_issues,
            jira_add_worklog, jira_update_worklog, jira_delete_worklog, jira_get_avatar
        ])
        .setup(|app| {
            create_main_window(app.handle())?;
            setup_tray(app.handle())?;
            Ok(())
        });
    // A second launch exits by itself; the plugin fires this callback in the
    // running instance so the user lands on the window instead of a dead spawn.
    // Off by default in debug builds (devs may run several instances at
    // once); LOCALTIMER_SINGLE_INSTANCE=1 forces it on so the release
    // behavior stays testable without a release build.
    let app = if !cfg!(debug_assertions)
        || std::env::var_os("LOCALTIMER_SINGLE_INSTANCE").is_some()
    {
        app.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Err(e) = create_main_window(app) {
                eprintln!("failed to focus window on new instance: {e}");
            }
        }))
    } else {
        app
    };
    let app = app
        .build(tauri::generate_context!())
        .expect("error while running Localtimer");
    app.run(|_app, event| match event {
        // Dock click with no visible window (we hid it on close)
        // → show/focus it, restoring standard macOS dock semantics.
        #[cfg(target_os = "macos")]
        | RunEvent::Reopen {
            ..
        } => {
            if let Err(e) = create_main_window(_app) {
                eprintln!("failed to reopen window: {e}");
            }
        },
        | RunEvent::ExitRequested {
            api,
            code,
            ..
        } if code.is_none() => {
            // Implicit exit (last window destroyed) must not kill the app —
            // it lives in the tray; only programmatic app.exit() quits.
            api.prevent_exit();
        },
        | _ => {},
    });
}
