use localtimer::schema::MIGRATIONS;
use std::path::PathBuf;

fn migrations_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../migrations")
}

fn sql_files() -> Vec<String> {
    let mut files: Vec<String> = std::fs::read_dir(migrations_dir())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|f| f.ends_with(".sql"))
        .collect();
    files.sort();
    files
}

/// The declared list and migrations/ must agree exactly: a migration file
/// without a MIGRATIONS entry would ship as dead SQL, and a stale entry would
/// be applied to databases that never had the file.
#[test]
fn the_declared_migration_list_matches_the_migrations_directory() {
    let files = sql_files();
    assert_eq!(
        MIGRATIONS.len(),
        files.len(),
        "MIGRATIONS has {} entries but migrations/ holds {} files",
        MIGRATIONS.len(),
        files.len()
    );
    for ((version, _, sql), file) in MIGRATIONS.iter().zip(&files) {
        assert!(
            file.starts_with(&format!("{version:04}_")),
            "migration {} is declared out of order: {}",
            version,
            file
        );
        let on_disk =
            std::fs::read_to_string(migrations_dir().join(file)).unwrap();
        assert_eq!(*sql, on_disk, "MIGRATIONS embeds stale SQL for {file}");
    }
}

#[test]
fn migration_versions_are_contiguous_from_one() {
    for (i, (version, _, _)) in MIGRATIONS.iter().enumerate() {
        assert_eq!(*version as usize, i + 1, "version {version} breaks 1..=n");
    }
}
