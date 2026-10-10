// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, RunEvent, Theme, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};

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
        .title("LocaltimeR")
        .inner_size(1200.0, 800.0)
        .min_inner_size(360.0, 480.0)
        .build()?;
    let handle = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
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
        }
    });
    Ok(())
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    // Two-tone tray: white mark on dark surfaces, black on light. The window
    // has no explicit theme, so theme() resolves to the system default.
    let is_dark = app
        .get_webview_window("main")
        .and_then(|w| w.theme().ok())
        .is_some_and(|t| t == Theme::Dark);
    let icon_bytes: &[u8] = if is_dark {
        include_bytes!("../icons/tray-32x32-dark.png")
    } else {
        include_bytes!("../icons/tray-32x32-light.png")
    };
    let icon = Image::from_bytes(icon_bytes)?;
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
        // A second launch exits by itself; the plugin fires this callback in the
    // running instance so the user lands on the window instead of a dead spawn.
    .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Err(e) = create_main_window(app) {
            eprintln!("failed to focus window on new instance: {e}");
        }
    }))
    .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(
            tauri_plugin_sql::Builder::new()
                .add_migrations(
                    "sqlite:app.db",
                    vec![tauri_plugin_sql::Migration {
                        version: 1,
                        description: "init schema v1",
                        // v1 DDL is shared with the test adapter via migrations/ — one schema source of truth.
                        sql: include_str!("../../../migrations/0001_init.sql"),
                        kind: tauri_plugin_sql::MigrationKind::Up,
                    }],
                )
                .build(),
        )
        .setup(|app| {
            create_main_window(app.handle())?;
            setup_tray(app.handle())?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running Localtimer");
    app.run(|_app, event| match event {
        // Dock click with no visible window (we hid it on close)
        // → show/focus it, restoring standard macOS dock semantics.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            if let Err(e) = create_main_window(_app) {
                eprintln!("failed to reopen window: {e}");
            }
        }
        RunEvent::ExitRequested { api, code, .. }
            if code.is_none() =>
        {
            // Implicit exit (last window destroyed) must not kill the app —
            // it lives in the tray; only programmatic app.exit() quits.
            api.prevent_exit();
        }
        _ => {},
    });
}
