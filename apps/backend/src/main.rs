// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use localtimer::protocol_log::{
    ProtocolError, ProtocolEvent, ProtocolEventKind, ProtocolResult,
};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, RunEvent, Theme, WebviewUrl, WebviewWindowBuilder,
    Window, WindowEvent,
};

#[tauri::command]
fn db_name() -> String {
    localtimer::db::name().to_string()
}
// The downgrade diagnosis: the migration journal of the app's database file,
// read read-only. Only the boot-failure path calls it (a healthy boot pays
// nothing), and the version comparison stays in Rust, where schema::MIGRATIONS
// is the one copy of the known maximum.
#[tauri::command]
fn schema_diagnosis(
    app: AppHandle,
) -> Result<localtimer::schema::SchemaReport, String> {
    let path = localtimer::db::path(&app).map_err(|e| e.to_string())?;
    localtimer::schema::diagnosis(&path)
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
#[tauri::command]
async fn db_transaction(
    app: AppHandle,
    statements: Vec<(String, Vec<serde_json::Value>)>,
) -> tauri::Result<()> {
    let path = localtimer::db::path(&app)?;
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
    let outcome = localtimer::jira::save_pat(&service, &pat);
    log_pat_outcome(&app, ProtocolEventKind::PatSave, &outcome, None);
    outcome
}

#[tauri::command]
fn jira_pat_status(
    app: AppHandle,
) -> Result<localtimer::jira::PatStatus, String> {
    let service = app.config().identifier.clone();
    let outcome = localtimer::jira::pat_status(&service);
    // Only the connection state lands in the log — never `last4` (ticket 03).
    let detail = outcome.as_ref().ok().map(|status| {
        if status.connected {
            "connected".to_string()
        } else {
            "disconnected".to_string()
        }
    });
    log_pat_outcome(&app, ProtocolEventKind::PatStatus, &outcome, detail);
    outcome
}

#[tauri::command]
fn jira_delete_pat(app: AppHandle) -> Result<(), String> {
    let service = app.config().identifier.clone();
    let outcome = localtimer::jira::delete_pat(&service);
    log_pat_outcome(&app, ProtocolEventKind::PatDelete, &outcome, None);
    outcome
}

// GET /rest/api/2/myself; the PAT is read from the keychain in Rust and
// never crosses the command boundary. Errors are structured (JiraError)
// so the settings pane can map 401/403/network per the design.
#[tauri::command]
async fn jira_test_connection(
    app: AppHandle,
) -> Result<localtimer::jira::JiraUser, localtimer::jira::JiraError> {
    // connect() failures are command errors too, so the whole run (connect
    // + call) sits inside one logged outcome.
    let outcome = async {
        localtimer::jira::test_connection(&localtimer::jira::connect(&app)?).await
    }
    .await;
    log_jira_outcome(&app, ProtocolEventKind::ConnectionTest, None, &outcome);
    outcome
}

// GET /rest/api/2/issue/{key} for the sync dialog (key, summary, type, status).
#[tauri::command]
async fn jira_validate_issue(
    app: AppHandle,
    key: String,
) -> Result<localtimer::jira::IssueSummary, localtimer::jira::JiraError> {
    let outcome = async {
        localtimer::jira::validate_issue(&localtimer::jira::connect(&app)?, &key).await
    }
    .await;
    log_jira_outcome(
        &app,
        ProtocolEventKind::IssueValidate,
        Some(key),
        &outcome,
    );
    outcome
}
// GET /rest/api/2/search for the issues assigned to the connected user
// (jql = assignee = currentUser() ORDER BY updated DESC, maxResults capped
// at 100 server-side). Fresh on every call — the frontend caches.
#[tauri::command]
async fn jira_search_issues(
    app: AppHandle,
    start_at: u32,
    max_results: u32,
) -> Result<localtimer::jira::SearchPage, localtimer::jira::JiraError> {
    let outcome = async {
        localtimer::jira::search_issues(
            &localtimer::jira::connect(&app)?,
            start_at,
            max_results,
        )
        .await
    }
    .await;
    log_jira_outcome(
        &app,
        ProtocolEventKind::IssuesSearch,
        None,
        &outcome,
    );
    outcome
}

// GET /rest/api/2/field — the instance-wide custom field list (the tag-source
// picker's skeleton). Narrow projection: only `custom: true` entries cross
// the IPC boundary, as {id, name, fieldType, customType} — filtered in Rust
// before the boundary, not via a flag the frontend would re-filter. Fresh on
// every call — the frontend caches.
#[tauri::command]
async fn jira_list_custom_fields(
    app: AppHandle,
) -> Result<Vec<localtimer::jira::CustomFieldDef>, localtimer::jira::JiraError>
{
    let outcome = async {
        localtimer::jira::list_custom_fields(&localtimer::jira::connect(&app)?).await
    }
    .await;
    log_jira_outcome(&app, ProtocolEventKind::FieldsList, None, &outcome);
    outcome
}

// GET /rest/api/2/issue/{key}?fields=*all&expand=schema,names — per-field tag
// candidates from a sample issue: structural shape (string/select/
// selectArray) plus example values, with date/number/user gated out by
// schema. Preview data only — nothing is stored here. A 404 maps to the
// structured issueNotFound error.
#[tauri::command]
async fn jira_discover_field_values(
    app: AppHandle,
    key: String,
) -> Result<
    Vec<localtimer::jira::FieldValueCandidate>,
    localtimer::jira::JiraError,
> {
    let outcome = async {
        localtimer::jira::discover_field_values(
            &localtimer::jira::connect(&app)?,
            &key,
        )
        .await
    }
    .await;
    log_jira_outcome(
        &app,
        ProtocolEventKind::FieldsDiscover,
        Some(key),
        &outcome,
    );
    outcome
}

// POST /rest/api/2/issue/{key}/worklog — the manual sync (ticket 03). The
// frontend reformats the entry's start to the device local-timezone ISO shape
// and passes the duration in seconds (its domain unit). The returned worklog
// id + issue id are what ticket 04 (re-log / remove) stores and uses.
#[tauri::command]
async fn jira_add_worklog(
    app: AppHandle,
    key: String,
    worklog: localtimer::jira::WorklogInput,
) -> Result<localtimer::jira::WorklogResult, localtimer::jira::JiraError> {
    let outcome = async {
        localtimer::jira::add_worklog(&localtimer::jira::connect(&app)?, &key, &worklog).await
    }
    .await;
    log_jira_outcome(
        &app,
        ProtocolEventKind::WorklogAdd,
        Some(key),
        &outcome,
    );
    outcome
}

// PUT /rest/api/2/issue/{key}/worklog/{id} — the re-sync after an entry edit
// (ticket 04). The frontend resends the entry's current start/duration/
// description. A 404 (worklog deleted out-of-band) is the structured
// worklogNotFound error the UI turns into its recovery offer.
#[tauri::command]
async fn jira_update_worklog(
    app: AppHandle,
    key: String,
    worklog_id: String,
    worklog: localtimer::jira::WorklogInput,
) -> Result<(), localtimer::jira::JiraError> {
    let outcome = async {
        localtimer::jira::update_worklog(
            &localtimer::jira::connect(&app)?,
            &key,
            &worklog_id,
            &worklog,
        )
        .await
    }
    .await;
    log_jira_outcome(
        &app,
        ProtocolEventKind::WorklogUpdate,
        Some(key),
        &outcome,
    );
    outcome
}

// DELETE /rest/api/2/issue/{key}/worklog/{id} — the un-sync (ticket 04);
// success is a 204 without body, the frontend clears the sync state.
#[tauri::command]
async fn jira_delete_worklog(
    app: AppHandle,
    key: String,
    worklog_id: String,
) -> Result<(), localtimer::jira::JiraError> {
    let outcome = async {
        localtimer::jira::delete_worklog(
            &localtimer::jira::connect(&app)?,
            &key,
            &worklog_id,
        )
        .await
    }
    .await;
    log_jira_outcome(
        &app,
        ProtocolEventKind::WorklogDelete,
        Some(key),
        &outcome,
    );
    outcome
}

// The connected user's avatar as a data URL. Fetched in Rust with the Bearer
// PAT because a webview <img> cannot carry the header (the instance would
// answer its session-less request with a placeholder image, HTTP 200).
// None = no avatar on the profile (UI falls back to initials).
#[tauri::command]
async fn jira_get_avatar(
    app: AppHandle,
) -> Result<Option<String>, localtimer::jira::JiraError> {
    let outcome =
        async { localtimer::jira::get_avatar(&localtimer::jira::connect(&app)?).await }.await;
    log_jira_outcome(&app, ProtocolEventKind::AvatarGet, None, &outcome);
    outcome
}

// ------------------------------------------------------------------
// Protocol logging (ticket 07): every Jira command logs exactly one
// event once its result is known. `protocol_log::write` is best-effort
// (every error swallowed), so logging can never change a command's
// outcome. PAT values never reach any field — only the event kind and
// the (static, writer-sanitized) outcome are passed.
// ------------------------------------------------------------------

/// Build and write one event; optional fields stay null unless set.
fn log_event(
    app: &AppHandle,
    kind: ProtocolEventKind,
    key: Option<String>,
    result: ProtocolResult,
    error: Option<ProtocolError>,
    detail: Option<String>,
) {
    let mut event = ProtocolEvent::new(kind, result);
    event.key = key;
    event.error = error;
    event.detail = detail;
    localtimer::protocol_log::write(app, &event);
}

/// Outcome logging for the nine commands whose errors are `JiraError`
/// (kind from `JiraErrorKind`, message sanitized by the writer).
/// `entry_id` stays null — commands don't know entry ids.
fn log_jira_outcome<T>(
    app: &AppHandle,
    kind: ProtocolEventKind,
    key: Option<String>,
    outcome: &Result<T, localtimer::jira::JiraError>,
) {
    match outcome {
        | Ok(_) => log_event(app, kind, key, ProtocolResult::Ok, None, None),
        | Err(e) => log_event(
            app,
            kind,
            key,
            ProtocolResult::Error,
            Some(ProtocolError::from(e)),
            None,
        ),
    }
}

/// Outcome logging for the three PAT commands, whose errors are generic
/// `String`s. Those strings are static (`jira::keychain_error`, the
/// empty-PAT check) and never carry token material; the writer sanitizes
/// the message regardless. Kind: keychain failures → "keychain", the
/// rest (empty PAT input) → "invalidInput".
fn log_pat_outcome<T>(
    app: &AppHandle,
    kind: ProtocolEventKind,
    outcome: &Result<T, String>,
    detail: Option<String>,
) {
    match outcome {
        | Ok(_) => log_event(app, kind, None, ProtocolResult::Ok, None, detail),
        | Err(message) => log_event(
            app,
            kind,
            None,
            ProtocolResult::Error,
            Some(ProtocolError {
                kind: if message.starts_with("keychain") {
                    "keychain".to_string()
                } else {
                    "invalidInput".to_string()
                },
                message: message.clone(),
            }),
            None,
        ),
    }
}

// Generic local-event command (ticket 07; the frontend wires it in
// ticket 08): the frontend reports its own catalog events. Only the four
// local kinds are accepted — the twelve Rust-side kinds are owned by the
// command boundary above, so a frontend bug cannot forge them. The event
// goes through the same whitelist/sanitizer as the Rust events.
#[tauri::command]
fn protocol_log_local(
    app: AppHandle,
    event: String,
    key: Option<String>,
    entry_id: Option<String>,
    detail: Option<String>,
) -> Result<(), String> {
    let kind = match event.as_str() {
        | "entry.link_key" => ProtocolEventKind::EntryLinkKey,
        | "entry.unlink_key" => ProtocolEventKind::EntryUnlinkKey,
        | "sync.run" => ProtocolEventKind::SyncRun,
        | "ticket.open_browser" => ProtocolEventKind::TicketOpenBrowser,
        | _ => {
            return Err(format!("unknown protocol event kind: {event}"));
        },
    };
    let mut logged = ProtocolEvent::new(kind, ProtocolResult::Ok);
    logged.key = key;
    logged.entry_id = entry_id;
    logged.detail = detail;
    localtimer::protocol_log::write(&app, &logged);
    Ok(())
}

// Read command (ticket 08): the tickets dialog reads the CURRENT log file
// as a static snapshot when it opens. Raw contents only — no parsing in
// Rust; the frontend parses the JSON Lines and skips corrupt lines
// silently. A missing file is not an error: empty string.
#[tauri::command]
fn protocol_log_read(app: AppHandle) -> Result<String, String> {
    let path = localtimer::protocol_log::path(&app).map_err(|e| e.to_string())?;
    match std::fs::read_to_string(&path) {
        | Ok(contents) => Ok(contents),
        | Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Ok(String::new())
        }
        | Err(e) => Err(e.to_string()),
    }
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
        .title(format!("Localtimer — {}", app.package_info().version))
        .inner_size(1200.0, 800.0)
        .min_inner_size(360.0, 480.0)
        .build()?;
    let handle = window.clone();
    window.on_window_event(move |event| {
        match event {
            | WindowEvent::CloseRequested { api, .. } => {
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
                    localtimer::db::name(),
                    localtimer::schema::MIGRATIONS
                        .iter()
                        .map(|(version, description, sql)| {
                            tauri_plugin_sql::Migration {
                                version: *version as i64,
                                description,
                                sql,
                                kind: tauri_plugin_sql::MigrationKind::Up,
                            }
                        })
                        .collect(),
                )
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            db_name,
            app_meta,
            db_transaction,
            export_csv,
            schema_diagnosis,
            jira_save_pat,
            jira_pat_status,
            jira_delete_pat,
            jira_test_connection,
            jira_validate_issue,
            jira_search_issues,
            jira_list_custom_fields,
            jira_discover_field_values,
            jira_add_worklog,
            jira_update_worklog,
            jira_delete_worklog,
            jira_get_avatar,
            protocol_log_local,
            protocol_log_read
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
        | RunEvent::Reopen { .. } => {
            if let Err(e) = create_main_window(_app) {
                eprintln!("failed to reopen window: {e}");
            }
        },
        | RunEvent::ExitRequested { api, code, .. } if code.is_none() => {
            // Implicit exit (last window destroyed) must not kill the app —
            // it lives in the tray; only programmatic app.exit() quits.
            api.prevent_exit();
        },
        | _ => {},
    });
}
