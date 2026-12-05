//! The database file tauri-plugin-sql keeps is resolved privately by the
//! plugin, so `db` mirrors that resolution. These tests hold the mirror
//! honest: the write path must land on the file the plugin pool opened.

use localtimer::db;
use std::path::PathBuf;

const BASE: &str = "/config";

fn base() -> PathBuf {
    PathBuf::from(BASE)
}

/// The app_data_dir pitfall: resolving onto the wrong base directory creates a
/// second empty database — reads (plugin pool) work while writes fail with
/// "no such table". So both profiles must resolve onto base + reported name.
#[test]
fn both_profiles_resolve_onto_the_base_dir_and_their_own_file() {
    let cases = [
        (db::name_for(true), "app.dev.db"),
        (db::name_for(false), "app.db"),
    ];
    for (url, file) in cases {
        assert!(url.starts_with("sqlite:"), "{url} must be a plugin-sql url");
        let path =
            db::path_under(&base(), url).expect("a sqlite: url must resolve");
        assert_eq!(path, base().join(file), "{url} must resolve onto {file}");
        assert_eq!(
            path.file_name().and_then(|n| n.to_str()),
            Some(file),
            "{url} must keep {file} as its file name"
        );
    }
}

#[test]
fn the_current_profile_keeps_the_dev_and_production_files_apart() {
    assert_ne!(
        db::name_for(true),
        db::name_for(false),
        "dev builds must not touch the production database"
    );
}

/// A non-url name has no file part: resolving one must fail rather than guess a
/// file (this is what the command's old `split_once(':')` guard did).
#[test]
fn a_name_without_the_sqlite_scheme_is_rejected_not_guessed() {
    assert!(db::path_under(&base(), "app.db").is_err());
}

/// `db_name` and `db_transaction` must both ask the module: an independent
/// second resolution in main.rs is how the two commands drift apart.
#[test]
fn both_commands_go_through_the_one_resolver() {
    let main_rs = std::fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/main.rs"),
    )
    .unwrap();

    assert!(
        main_rs.contains("db::name()"),
        "db_name and the plugin config must report the module's name"
    );
    assert!(
        main_rs.contains("db::path("),
        "db_transaction must resolve its file through the module"
    );
    for mirrored in ["app_config_dir", "sqlite:", "split_once"] {
        assert!(
            !main_rs.contains(mirrored),
            "main.rs must not re-derive the database ({mirrored})"
        );
    }
}
