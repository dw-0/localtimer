/// The database module: it owns the database's name, where that name resolves
/// to on disk, and how a batch of statements is written there.
pub mod db {
    use rusqlite::{params_from_iter, Connection};
    use std::path::{Path, PathBuf};

    /// The plugin-sql url the running build uses. The frontend loads the DB
    /// this reports (preload and migrations use the same value), so both sides
    /// can never drift apart.
    pub fn name() -> &'static str {
        name_for(cfg!(debug_assertions))
    }

    /// The url for a build profile. Dev builds (`tauri dev`) use app.dev.db so
    /// testing never touches the production app.db in the same config
    /// directory; cfg!(debug_assertions) is true exactly for `tauri dev` builds
    /// and false for `tauri build`. The profile is a parameter so tests can pin
    /// both selections — cfg! is not injectable.
    pub fn name_for(debug: bool) -> &'static str {
        if debug {
            "sqlite:app.dev.db"
        } else {
            "sqlite:app.db"
        }
    }

    /// The file a plugin-sql url names, joined onto `base`.
    ///
    /// The connection must land on the exact file the plugin-sql pool uses.
    /// That resolution is private to the plugin (tauri-plugin-sql 2.5.0,
    /// wrapper::path_mapper: the name after "sqlite:" joined onto the app
    /// CONFIG directory), and the plugin exposes no pool/connection accessor
    /// (DbPool::sqlite() is commented out in 2.5.0) — so this mirrors the
    /// resolution and callers open their own connection. It must follow
    /// name(), the same string the frontend Database.load()s; do not re-derive
    /// the name anywhere else. Pitfall history: an earlier version used
    /// app_data_dir() instead of app_config_dir(), silently created a second
    /// empty database and failed with "no such table" while every read
    /// (plugin-sql pool) worked. If the plugin ever gains a public pool
    /// accessor, prefer borrowing it over this mirrored path.
    pub fn path_under(base: &Path, url: &str) -> Result<PathBuf, String> {
        let name = url
            .split_once(':')
            .map(|(_, n)| n)
            .ok_or_else(|| format!("{url} is not a 'sqlite:<file>' url"))?;
        let mut path = base.to_path_buf();
        path.push(name);
        Ok(path)
    }

    /// The database file this build uses, for a running app. `base` is the app
    /// CONFIG directory — see `path_under` for why that is the one dir.
    pub fn path(app: &tauri::AppHandle) -> tauri::Result<PathBuf> {
        use tauri::Manager as _;
        path_under(&app.path().app_config_dir()?, name())
            .map_err(|e| tauri::Error::Io(std::io::Error::other(e)))
    }

    /// Executes all statements on a single connection, atomically.
    /// One BEGIN before the first statement, one COMMIT when all succeed;
    /// any failure rolls the whole batch back and returns the error.
    ///
    /// Callers must pass the exact file the frontend's plugin-sql pool
    /// uses — see `path_under` for the resolution and why.
    pub fn run_transaction(
        db_path: &Path,
        statements: &[(String, Vec<serde_json::Value>)],
    ) -> Result<(), String> {
        let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
        conn.execute_batch("BEGIN IMMEDIATE;")
            .map_err(|e| e.to_string())?;
        for (sql, values) in statements {
            let params: Vec<rusqlite::types::Value> = values
                .iter()
                .map(json_value_to_sqlite)
                .collect::<Result<_, _>>()?;
            if let Err(e) = conn
                .execute(sql, params_from_iter(params))
                .map_err(|e| format!("{sql}: {e}"))
            {
                let _ = conn.execute_batch("ROLLBACK;");
                return Err(e);
            }
        }
        conn.execute_batch("COMMIT;").map_err(|e| e.to_string())
    }

    fn json_value_to_sqlite(
        v: &serde_json::Value,
    ) -> Result<rusqlite::types::Value, String> {
        use rusqlite::types::Value as Sql;
        match v {
            | serde_json::Value::Null => Ok(Sql::Null),
            | serde_json::Value::Bool(b) => Ok(Sql::Integer(i64::from(*b))),
            | serde_json::Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    return Ok(Sql::Integer(i));
                }
                // SQLite INTEGER is signed i64; a u64-only value (>= 2^63) is
                // never exact as f64 either, so rejecting beats storing lossy.
                if let Some(u) = n.as_u64() {
                    return Err(format!(
                        "number {u} does not fit in SQLite INTEGER (i64) and will not be stored as a float"
                    ));
                }
                // is_finite is defense in depth: this serde_json build cannot
                // hold a non-finite Number, but the guard stays cheap.
                match n.as_f64() {
                    Some(f) if f.is_finite() => Ok(Sql::Real(f)),
                    Some(_) => Err(
                        "non-finite JSON number (infinity/NaN) cannot be stored in SQLite"
                            .to_string(),
                    ),
                    None => Err("number too large for sqlite".to_string()),
                }
            },
            | serde_json::Value::String(s) => Ok(Sql::Text(s.clone())),
            | _ => Err(
                "sqlite parameters must be scalar (null/bool/number/string)"
                    .to_string(),
            ),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::json_value_to_sqlite;

        #[test]
        fn integers_within_i64_map_to_integer() {
            assert_eq!(
                json_value_to_sqlite(&serde_json::Value::from(i64::MAX))
                    .unwrap(),
                rusqlite::types::Value::Integer(i64::MAX)
            );
            assert_eq!(
                json_value_to_sqlite(&serde_json::Value::from(i64::MIN))
                    .unwrap(),
                rusqlite::types::Value::Integer(i64::MIN)
            );
            assert_eq!(
                json_value_to_sqlite(&serde_json::Value::from(0u64)).unwrap(),
                rusqlite::types::Value::Integer(0)
            );
        }

        #[test]
        fn integers_beyond_i64_are_rejected_not_stored_lossy() {
            // 2^63 = i64::MAX + 1: fits in u64 but not in SQLite's signed
            // INTEGER, and is not exact as f64 — must be an error, not a Real.
            let err = json_value_to_sqlite(&serde_json::Value::from(
                9223372036854775808u64,
            ))
            .unwrap_err();
            assert!(
                err.contains("9223372036854775808"),
                "message must name the value: {err}"
            );
            let err = json_value_to_sqlite(&serde_json::Value::from(u64::MAX))
                .unwrap_err();
            assert!(
                err.contains("18446744073709551615"),
                "message must name the value: {err}"
            );
        }

        #[test]
        fn finite_floats_map_to_real() {
            assert_eq!(
                json_value_to_sqlite(&serde_json::Value::from(0.5f64)).unwrap(),
                rusqlite::types::Value::Real(0.5)
            );
            assert_eq!(
                json_value_to_sqlite(&serde_json::Value::from(1e300f64))
                    .unwrap(),
                rusqlite::types::Value::Real(1e300)
            );
            assert_eq!(
                json_value_to_sqlite(&serde_json::Value::from(1e-10f64))
                    .unwrap(),
                rusqlite::types::Value::Real(1e-10)
            );
        }

        #[test]
        fn overflowing_literals_never_reach_the_mapper() {
            // 1e999 overflows f64 and NaN is not a JSON literal: the strict
            // parser rejects both, so a non-finite Number cannot arrive via
            // JSON text. This pins the parse boundary the mapper's is_finite
            // guard backs up (a non-finite Number is unconstructible through
            // this serde_json build's public API, so the guard itself has no
            // reachable unit input).
            assert!(
                serde_json::from_str::<serde_json::Value>("1e999").is_err(),
                "f64-overflow literals must be rejected by the parser"
            );
            assert!(
                serde_json::from_str::<serde_json::Value>("NaN").is_err(),
                "NaN is not a JSON literal"
            );
        }
    }
}

/// The protocol-log module: the JSON Lines audit stream of every Jira
/// interaction (ticket 06; event catalog from ticket 02, redaction rules from
/// ticket 03, retention from ticket 04). The writer is the single chokepoint:
/// it validates and sanitizes every event before it reaches disk, owns the
/// rotation, and swallows every disk error — logging must never fail and
/// never block a Jira operation.
pub mod protocol_log {
    use std::path::{Path, PathBuf};
    use std::sync::{Mutex, MutexGuard};
    use std::time::{SystemTime, UNIX_EPOCH};

    /// Log file name, joined onto the app CONFIG directory — the same
    /// directory as the database (see `db::path` for the config_dir-vs-
    /// data_dir pitfall). Created lazily on the first event.
    const FILE_NAME: &str = "jira-protocol.log";
    /// Per-file size cap in bytes; checked lazily before each append.
    const MAX_FILE_BYTES: u64 = 5 * 1024 * 1024;
    /// Rotated backups kept (`.1` … `.9`); `.9` is deleted on every rotation.
    const MAX_BACKUPS: u8 = 9;
    /// Cap for free-text fields (`error.message`, `detail`) in characters;
    /// truncation appends `…` (the ellipsis counts towards the cap).
    const MAX_TEXT_CHARS: usize = 300;

    /// The event catalog (ticket 02): dotted lowercase names. The typed enum
    /// is the whitelist for event names — an event outside the catalog cannot
    /// be constructed, let alone written.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum ProtocolEventKind {
        // Rust commands (all 12, read-only included — the UI filter decides
        // what to show, ticket 05).
        PatSave,
        PatDelete,
        PatStatus,
        ConnectionTest,
        IssueValidate,
        IssuesSearch,
        FieldsList,
        FieldsDiscover,
        WorklogAdd,
        WorklogUpdate,
        WorklogDelete,
        AvatarGet,
        // Local frontend actions (reported via the generic command, ticket 02).
        EntryLinkKey,
        EntryUnlinkKey,
        SyncRun,
        TicketOpenBrowser,
    }

    impl ProtocolEventKind {
        /// The dotted-lowercase name that lands in the `event` field.
        pub fn as_str(&self) -> &'static str {
            match self {
                Self::PatSave => "pat.save",
                Self::PatDelete => "pat.delete",
                Self::PatStatus => "pat.status",
                Self::ConnectionTest => "connection.test",
                Self::IssueValidate => "issue.validate",
                Self::IssuesSearch => "issues.search",
                Self::FieldsList => "fields.list",
                Self::FieldsDiscover => "fields.discover",
                Self::WorklogAdd => "worklog.add",
                Self::WorklogUpdate => "worklog.update",
                Self::WorklogDelete => "worklog.delete",
                Self::AvatarGet => "avatar.get",
                Self::EntryLinkKey => "entry.link_key",
                Self::EntryUnlinkKey => "entry.unlink_key",
                Self::SyncRun => "sync.run",
                Self::TicketOpenBrowser => "ticket.open_browser",
            }
        }
    }

    /// Outcome of a logged operation.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum ProtocolResult {
        Ok,
        Error,
    }

    impl ProtocolResult {
        fn as_str(&self) -> &'static str {
            match self {
                Self::Ok => "ok",
                Self::Error => "error",
            }
        }
    }

    /// The `error` slice of an event: machine-readable kind (camelCase, as
    /// serialized by `JiraErrorKind`) plus a message the sanitizer guarantees
    /// safe. PAT values and `last4` have no home here — they are not part of
    /// the schema and the whitelist makes them impossible to persist.
    #[derive(Debug, Clone)]
    pub struct ProtocolError {
        pub kind: String,
        pub message: String,
    }

    impl From<&crate::jira::JiraError> for ProtocolError {
        fn from(e: &crate::jira::JiraError) -> Self {
            let kind = serde_json::to_value(&e.kind)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_else(|| format!("{:?}", e.kind));
            Self {
                kind,
                message: e.message.clone(),
            }
        }
    }

    /// One event to write. Typed input means unknown fields cannot exist on
    /// the caller side; the writer still re-normalizes the serialized value
    /// (defense in depth — the chokepoint stays the chokepoint).
    #[derive(Debug, Clone)]
    pub struct ProtocolEvent {
        pub event: ProtocolEventKind,
        /// Jira key; normalized UPPERCASE and format-checked by the writer
        /// (invalid → null, the event is still written).
        pub key: Option<String>,
        /// Entry reference (worklog.* events, entry.link_key/unlink_key).
        pub entry_id: Option<String>,
        pub result: ProtocolResult,
        pub error: Option<ProtocolError>,
        /// Free text (durations, field names, sync counters); always sanitized.
        pub detail: Option<String>,
    }

    impl ProtocolEvent {
        /// An event with all optional fields null.
        pub fn new(event: ProtocolEventKind, result: ProtocolResult) -> Self {
            Self {
                event,
                key: None,
                entry_id: None,
                result,
                error: None,
                detail: None,
            }
        }
    }

    // ------------------------------------------------------------------
    // Writer state: one mutex, taken exactly once per event (rotation
    // included). The writer is the only code that touches the file.
    // ------------------------------------------------------------------

    struct WriterState {
        /// Production log path, resolved on the first `write` (it needs the
        /// AppHandle); tests inject their own path via `append_to`.
        path: Option<PathBuf>,
    }

    static WRITER: Mutex<WriterState> = Mutex::new(WriterState { path: None });

    fn lock() -> MutexGuard<'static, WriterState> {
        // Poisoned = a previous writer panicked mid-append; the file itself
        // stays consistent (append-only, nothing destructive), so keep
        // writing instead of giving up on the audit stream.
        WRITER.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The log file this build uses: app CONFIG dir + `FILE_NAME`. Mirrors
    /// `db::path` — config_dir, NOT data_dir (pitfall history in `db::path`).
    pub fn path(app: &tauri::AppHandle) -> tauri::Result<PathBuf> {
        use tauri::Manager as _;
        Ok(app.path().app_config_dir()?.join(FILE_NAME))
    }

    /// Write one event to the production log file. Never fails and never
    /// blocks a Jira operation: every error is swallowed to `eprintln!`.
    pub fn write(app: &tauri::AppHandle, event: &ProtocolEvent) {
        let Some(line) = serialize(event) else {
            return;
        };
        let mut state = lock();
        if state.path.is_none() {
            match path(app) {
                Ok(p) => state.path = Some(p),
                Err(e) => {
                    eprintln!("protocol_log: cannot resolve log path: {e}");
                    return;
                }
            }
        }
        let path = state.path.clone().expect("resolved above");
        // The lock (and therefore exclusive rotation access) is held across
        // the append — dropped when `state` goes out of scope below.
        if let Err(e) = append_line(&path, &line, MAX_FILE_BYTES) {
            eprintln!("protocol_log: {e}");
        }
    }

    /// Best-effort append (+ rotation) to an explicit path, under the same
    /// lock as `write`. Public so tests can point the writer at a temp
    /// directory; production code should use `write`.
    pub fn append_to(path: &Path, event: &ProtocolEvent) {
        append_capped(path, event, MAX_FILE_BYTES);
    }

    fn append_capped(path: &Path, event: &ProtocolEvent, cap: u64) {
        let Some(line) = serialize(event) else {
            return;
        };
        let _state = lock();
        if let Err(e) = append_line(path, &line, cap) {
            eprintln!("protocol_log: {e}");
        }
    }

    /// Lazy cap check + append + flush. Every I/O error propagates to the
    /// caller, which swallows it (the best-effort contract).
    fn append_line(path: &Path, line: &str, cap: u64) -> std::io::Result<()> {
        use std::fs::OpenOptions;
        use std::io::Write;

        // Lazy rotation check: a missing file is not an error state — it is
        // created by the append below. The +1 accounts for the newline.
        if let Ok(meta) = std::fs::metadata(path) {
            if meta.len() + line.len() as u64 + 1 > cap {
                rotate(path)?;
            }
        }
        let mut file = OpenOptions::new().append(true).create(true).open(path)?;
        file.write_all(line.as_bytes())?;
        file.write_all(b"\n")?;
        file.flush()
    }

    /// Rename chain: delete `.9`, `.8`→`.9`, …, `log`→`log.1`; the fresh
    /// file is created by the next append. A missing intermediate backup is
    /// not an error (the chain stays contiguous in practice).
    fn rotate(path: &Path) -> std::io::Result<()> {
        use std::io::ErrorKind;

        remove_if_exists(&backup_path(path, MAX_BACKUPS))?;
        for n in (1..MAX_BACKUPS).rev() {
            match std::fs::rename(backup_path(path, n), backup_path(path, n + 1)) {
                Ok(()) => {}
                Err(e) if e.kind() == ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
        }
        std::fs::rename(path, backup_path(path, 1))
    }

    fn remove_if_exists(path: &Path) -> std::io::Result<()> {
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e),
        }
    }

    /// `jira-protocol.log` → `jira-protocol.log.<n>` — a string suffix, not
    /// `with_extension`, so the `.log` part is preserved.
    fn backup_path(path: &Path, n: u8) -> PathBuf {
        let mut name = path.as_os_str().to_os_string();
        name.push(format!(".{n}"));
        PathBuf::from(name)
    }

    // ------------------------------------------------------------------
    // Serialization: fixed schema, then the whitelist chokepoint.
    // ------------------------------------------------------------------

    /// The fields the log schema allows — the whitelist. Everything else a
    /// serialized event might carry is dropped here.
    const FIELDS: [&str; 7] = ["ts", "event", "key", "entry_id", "result", "error", "detail"];

    /// Build the JSON Lines record for an event, then run it through
    /// `normalize` (the chokepoint). Returns None only when no valid record
    /// can be produced — unreachable for typed input; the guard keeps the
    /// chokepoint honest for any future caller.
    fn serialize(event: &ProtocolEvent) -> Option<String> {
        let mut obj = serde_json::Map::new();
        obj.insert("ts".into(), serde_json::json!(iso_timestamp_utc()));
        obj.insert("event".into(), serde_json::json!(event.event.as_str()));
        obj.insert("key".into(), opt_str(&event.key));
        obj.insert("entry_id".into(), opt_str(&event.entry_id));
        obj.insert("result".into(), serde_json::json!(event.result.as_str()));
        obj.insert(
            "error".into(),
            match &event.error {
                Some(e) => serde_json::json!({ "kind": e.kind, "message": e.message }),
                None => serde_json::Value::Null,
            },
        );
        obj.insert("detail".into(), opt_str(&event.detail));

        let mut value = serde_json::Value::Object(obj);
        normalize(&mut value);
        serde_json::to_string(&value).ok()
    }

    fn opt_str(value: &Option<String>) -> serde_json::Value {
        match value {
            Some(s) => serde_json::Value::String(s.clone()),
            None => serde_json::Value::Null,
        }
    }

    /// The whitelist chokepoint: every value that reaches the file passes
    /// through here exactly once. Unknown fields are dropped, `key` is
    /// normalized, free text is sanitized. Typed callers cannot produce
    /// illegal input — this exists so the guarantee holds even if a future
    /// code path ever hands the writer a raw value (ticket 03, Schicht 1).
    fn normalize(value: &mut serde_json::Value) {
        let Some(obj) = value.as_object_mut() else {
            *value = serde_json::Value::Null;
            return;
        };
        obj.retain(|k, _| FIELDS.contains(&k.as_str()));

        // key: UPPERCASE + format check; invalid → null, the event stays.
        let key = obj
            .get("key")
            .and_then(serde_json::Value::as_str)
            .and_then(normalize_key);
        obj.insert(
            "key".into(),
            key.map_or(serde_json::Value::Null, serde_json::Value::String),
        );

        // result: only "ok" / "error"; anything else is a bug — null it
        // rather than persist a value the UI cannot interpret.
        if !matches!(
            obj.get("result").and_then(serde_json::Value::as_str),
            Some("ok") | Some("error")
        ) {
            obj.insert("result".into(), serde_json::Value::Null);
        }

        // error: {kind, message} object or dropped; the message is sanitized,
        // the kind survives even when the message sanitizes to nothing.
        let normalized_error = match obj.get("error") {
            Some(e) if e.is_object() => {
                let kind = e
                    .get("kind")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_string);
                let message = e
                    .get("message")
                    .and_then(serde_json::Value::as_str)
                    .and_then(sanitize);
                let mut eo = serde_json::Map::new();
                eo.insert(
                    "kind".into(),
                    kind.map_or(serde_json::Value::Null, serde_json::Value::String),
                );
                eo.insert(
                    "message".into(),
                    message.map_or(serde_json::Value::Null, serde_json::Value::String),
                );
                serde_json::Value::Object(eo)
            }
            _ => serde_json::Value::Null,
        };
        obj.insert("error".into(), normalized_error);

        // detail: sanitized or dropped.
        let detail = obj
            .get("detail")
            .and_then(serde_json::Value::as_str)
            .and_then(sanitize);
        obj.insert(
            "detail".into(),
            detail.map_or(serde_json::Value::Null, serde_json::Value::String),
        );
    }

    /// UPPERCASE-normalize a Jira key and validate it against
    /// `^[A-Z][A-Z0-9_]*-[0-9]+$`. Invalid → None: the field becomes null,
    /// the event is still written. Hand-rolled — the crate has no regex dep.
    fn normalize_key(raw: &str) -> Option<String> {
        let upper = raw.to_uppercase();
        let dash = upper.find('-')?;
        let project = &upper[..dash];
        let number = &upper[dash + 1..];
        let mut chars = project.chars();
        match chars.next() {
            Some(c) if c.is_ascii_uppercase() => {}
            _ => return None,
        }
        if !chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_') {
            return None;
        }
        if number.is_empty() || !number.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        Some(upper)
    }

    /// Uniform sanitizer for every free-text field (`error.message`,
    /// `detail`) — no origin is trusted (ticket 03): control chars → spaces,
    /// `scheme://` URLs stripped including whitespace remnants, capped at
    /// `MAX_TEXT_CHARS` with `…`. Returns None when nothing substantial
    /// remains — callers persist that as `message: null` / drop `detail`,
    /// while `error.kind` is preserved.
    fn sanitize(text: &str) -> Option<String> {
        // Control chars (newlines/tabs) → spaces: keeps JSON Lines and the
        // UI table intact.
        let flattened: String = text
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect();
        // Strip scheme:// URLs; leftover whitespace remnants are collapsed
        // by the split/join below.
        let stripped = strip_urls(&flattened);
        let cleaned: String = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
        // Cap with ellipsis; empty result → None (kind survives, message null).
        let capped = cap_chars(cleaned.trim(), MAX_TEXT_CHARS);
        if capped.is_empty() {
            None
        } else {
            Some(capped)
        }
    }

    /// Remove every `scheme://…` span (http, https, ftp, file, …) — from the
    /// scheme token up to the next whitespace. Leftover whitespace is
    /// collapsed by the caller.
    fn strip_urls(text: &str) -> String {
        let bytes = text.as_bytes();
        let mut spans: Vec<(usize, usize)> = Vec::new();
        let mut from = 0;
        while let Some(rel) = text[from..].find("://") {
            let scheme_end = from + rel; // index of the ':'
            // Walk back over the scheme characters [A-Za-z0-9+.-].
            let mut start = scheme_end;
            while start > 0 {
                let b = bytes[start - 1];
                if b.is_ascii_alphanumeric() || b == b'+' || b == b'-' || b == b'.' {
                    start -= 1;
                } else {
                    break;
                }
            }
            // The URL runs to the next whitespace (or end of text).
            let mut end = scheme_end + 3;
            while end < bytes.len() && !bytes[end].is_ascii_whitespace() {
                end += 1;
            }
            spans.push((start, end));
            from = end;
        }
        if spans.is_empty() {
            return text.to_string();
        }
        let mut out = String::with_capacity(text.len());
        let mut pos = 0;
        for (start, end) in spans {
            out.push_str(&text[pos..start]);
            pos = end;
        }
        out.push_str(&text[pos..]);
        out
    }

    /// Truncate to at most `max` characters, marking truncation with `…`
    /// (the ellipsis counts towards the cap).
    fn cap_chars(text: &str, max: usize) -> String {
        if text.chars().count() <= max {
            return text.to_string();
        }
        let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        out
    }

    /// Current UTC time as `YYYY-MM-DDTHH:MM:SS.mmmZ`. Hand-rolled civil-date
    /// conversion (Howard Hinnant's `civil_from_days`) — no chrono/time dep.
    fn iso_timestamp_utc() -> String {
        let since = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        let secs = since.as_secs() as i64;
        let millis = since.subsec_millis();
        let days = secs.div_euclid(86_400);
        let tod = secs.rem_euclid(86_400);
        let (year, month, day) = civil_from_days(days);
        format!(
            "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
            tod / 3600,
            (tod % 3600) / 60,
            tod % 60
        )
    }

    /// Days since 1970-01-01 → (year, month, day).
    fn civil_from_days(days: i64) -> (i64, u32, u32) {
        let z = days + 719_468;
        let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
        let doe = (z - era * 146_097) as u64; // [0, 146096]
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
        let y = yoe as i64 + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
        let mp = (5 * doy + 2) / 153; // [0, 11]
        let d = (doy - (153 * mp + 2) / 5 + 1) as u32; // [1, 31]
        let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32; // [1, 12]
        (y + i64::from(m <= 2), m, d)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use serde_json::json;

        /// The schema's field set, sorted — every written record must carry
        /// exactly these keys.
        fn schema_keys() -> Vec<&'static str> {
            let mut keys: Vec<&str> = FIELDS.to_vec();
            keys.sort_unstable();
            keys
        }

        fn keys_of(value: &serde_json::Value) -> Vec<&str> {
            let mut keys: Vec<&str> = value
                .as_object()
                .expect("record is a JSON object")
                .keys()
                .map(String::as_str)
                .collect();
            keys.sort_unstable();
            keys
        }

        fn line_for(event: &ProtocolEvent) -> serde_json::Value {
            let line = serialize(event).expect("typed events always serialize");
            serde_json::from_str(&line).expect("line is valid JSON")
        }

        // ---- sanitizer (ticket 03, Schicht 1) ----

        #[test]
        fn sanitize_strips_url_schemes() {
            for url in [
                "https://jira.example.com/rest/api/2/issue/ABC-1",
                "http://insecure.example.com",
                "ftp://files.example.com/worklog",
                "file:///etc/passwd",
            ] {
                let text = format!("failed while contacting {url} right now");
                let out = sanitize(&text).expect("substantial text remains");
                assert!(!out.contains("://"), "{url} survived: {out}");
                assert!(!out.contains("example.com"), "{url} survived: {out}");
                assert_eq!(out, "failed while contacting right now");
            }
        }

        #[test]
        fn sanitize_url_only_text_becomes_empty() {
            assert_eq!(sanitize("https://jira.example.com/browse/ABC-1"), None);
            assert_eq!(sanitize("redirected to https://jira.example.com/login"), Some("redirected to".to_string()));
        }

        #[test]
        fn sanitize_truncates_at_300_chars_with_ellipsis() {
            let out = sanitize(&"x".repeat(400)).unwrap();
            assert_eq!(out.chars().count(), 300);
            assert!(out.ends_with('…'));
            assert_eq!(out, format!("{}…", "x".repeat(299)));
        }

        #[test]
        fn sanitize_maps_control_chars_to_spaces() {
            assert_eq!(
                sanitize("line1\nline2\ttab\r\nend"),
                Some("line1 line2 tab end".to_string())
            );
        }

        #[test]
        fn sanitize_empty_result_is_none() {
            assert_eq!(sanitize(""), None);
            assert_eq!(sanitize("   \n\t "), None);
        }

        // ---- whitelist chokepoint (ticket 03, Schicht 1) ----

        #[test]
        fn normalize_drops_unknown_fields() {
            let mut value = json!({
                "ts": "2026-02-10T12:00:00.000Z",
                "event": "worklog.add",
                "key": "ABC-1",
                "entry_id": null,
                "result": "ok",
                // everything below must not survive:
                "pat": "ATATT3xFfGF0fakeTokenValueThatMustNeverBePersisted",
                "last4": "1234",
                "url": "https://jira.example.com",
                "responseBody": "{\"expand\":\"renderedFields\"}",
            });
            normalize(&mut value);
            assert_eq!(keys_of(&value), schema_keys());
            let persisted = serde_json::to_string(&value).unwrap();
            assert!(!persisted.contains("ATATT3xFfGF0"));
            assert!(!persisted.contains("renderedFields"));
        }

        #[test]
        fn pat_value_in_non_whitelisted_field_is_never_persisted() {
            // The fake PAT rides along on fields outside the schema; the
            // chokepoint must drop them before anything reaches the file.
            let mut value = json!({
                "event": "pat.save",
                "result": "ok",
                "pat": "ATATT3xFfGF0secret",
                "token": "ATATT3xFfGF0secret",
            });
            normalize(&mut value);
            assert!(value.get("pat").is_none());
            assert!(value.get("token").is_none());
            assert!(!serde_json::to_string(&value).unwrap().contains("ATATT3xFfGF0secret"));
        }

        #[test]
        fn invalid_result_is_nulled_not_persisted() {
            let mut value = json!({ "event": "sync.run", "result": "maybe" });
            normalize(&mut value);
            assert!(value["result"].is_null());
        }

        // ---- key normalization ----

        #[test]
        fn key_is_uppercased_and_validated() {
            assert_eq!(normalize_key("abc-123").as_deref(), Some("ABC-123"));
            assert_eq!(normalize_key("MY_PRJ-42").as_deref(), Some("MY_PRJ-42"));
            for invalid in [
                "",
                "abc",
                "123-ABC",
                "ABC-",
                "AB C-1",
                "ABC-12a",
                "-1",
                "ABC--1",
                "PRJ/JIRA-1",
            ] {
                assert_eq!(normalize_key(invalid), None, "{invalid} must be rejected");
            }
        }

        #[test]
        fn key_is_written_uppercase() {
            let mut event = ProtocolEvent::new(ProtocolEventKind::WorklogAdd, ProtocolResult::Ok);
            event.key = Some("abc-1".into());
            assert_eq!(line_for(&event)["key"], json!("ABC-1"));
        }

        #[test]
        fn invalid_key_becomes_null_but_event_survives() {
            let mut event = ProtocolEvent::new(ProtocolEventKind::IssuesSearch, ProtocolResult::Ok);
            event.key = Some("not-a-key".into());
            let line = line_for(&event);
            assert!(line["key"].is_null());
            assert_eq!(line["event"], json!("issues.search"));
        }

        // ---- error fallback ----

        #[test]
        fn error_kind_survives_when_message_sanitizes_to_nothing() {
            let mut event = ProtocolEvent::new(ProtocolEventKind::ConnectionTest, ProtocolResult::Error);
            event.error = Some(ProtocolError {
                kind: "network".into(),
                message: "https://jira.example.com".into(),
            });
            let line = line_for(&event);
            assert_eq!(line["error"]["kind"], json!("network"));
            assert!(line["error"]["message"].is_null());
            assert_eq!(line["result"], json!("error"));
        }

        // ---- record shape + catalog leak scan (ticket 03, Schicht 2) ----

        #[test]
        fn line_carries_exactly_the_schema_fields() {
            let mut event = ProtocolEvent::new(ProtocolEventKind::SyncRun, ProtocolResult::Ok);
            event.detail = Some("5 angelegt, 1 Fehler".into());
            let line = line_for(&event);
            assert_eq!(keys_of(&line), schema_keys());
            let ts = line["ts"].as_str().unwrap();
            assert_eq!(ts.len(), 24); // YYYY-MM-DDTHH:MM:SS.mmmZ
            assert!(ts.ends_with('Z'));
            assert_eq!(line["detail"], json!("5 angelegt, 1 Fehler"));
        }

        #[test]
        fn every_catalog_kind_writes_a_clean_line() {
            // Every event kind through the writer; each line parses and
            // carries only whitelisted fields, no http scheme in any field.
            const KINDS: &[ProtocolEventKind] = &[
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
            for kind in KINDS {
                let line =
                    serialize(&ProtocolEvent::new(*kind, ProtocolResult::Ok)).expect("serializes");
                let value: serde_json::Value =
                    serde_json::from_str(&line).expect("valid JSON Lines record");
                assert_eq!(keys_of(&value), schema_keys());
                assert_eq!(value["event"], json!(kind.as_str()));
                assert!(!line.contains("http"), "{} leaked a URL", kind.as_str());
            }
        }

        // ---- rotation ----

        fn temp_log(name: &str) -> PathBuf {
            let dir =
                std::env::temp_dir().join(format!("localtimer-protocollog-unit-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join(format!("{name}.log"));
            // Clear the whole chain from previous runs.
            for n in 0..=10u8 {
                let target = if n == 0 { path.clone() } else { backup_path(&path, n) };
                let _ = std::fs::remove_file(target);
            }
            path
        }

        /// Extract the "#<n>" marker the test events carry in their detail.
        fn detail_index(line: &str) -> i32 {
            let after_hash = line.split('#').nth(1).expect("detail carries #<n>");
            after_hash
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse()
                .expect("numeric marker")
        }

        #[test]
        fn rotation_shifts_the_chain_and_drops_the_oldest() {
            let path = temp_log("rotate");
            // ~300-byte lines against a 600-byte cap: rotate after ~every
            // write, so 30 writes fill the whole .1… .9 chain.
            let detail = "d".repeat(200);
            for i in 0..30 {
                let mut event = ProtocolEvent::new(ProtocolEventKind::SyncRun, ProtocolResult::Ok);
                event.detail = Some(format!("{detail} #{i}"));
                append_capped(&path, &event, 600);
            }
            assert!(path.exists(), "fresh file exists after rotation");
            assert!(std::fs::metadata(&path).unwrap().len() < 600);
            for n in 1..=9u8 {
                assert!(backup_path(&path, n).exists(), "backup .{n} missing");
            }
            assert!(!backup_path(&path, 10).exists(), "no .10 — max 9 backups");
            // .1 is the most recently rotated file, .9 the oldest survivor.
            let oldest = std::fs::read_to_string(backup_path(&path, 9)).unwrap();
            let newest = std::fs::read_to_string(backup_path(&path, 1)).unwrap();
            assert!(
                detail_index(&oldest) < detail_index(&newest),
                "chain order broken: .9 has {}, .1 has {}",
                detail_index(&oldest),
                detail_index(&newest)
            );
        }

        #[test]
        fn rotation_survives_a_missing_backup_chain() {
            let path = temp_log("rotate_gap");
            let detail = "d".repeat(200);
            // Fill the .1… .9 chain once.
            for i in 0..30 {
                let mut event = ProtocolEvent::new(ProtocolEventKind::SyncRun, ProtocolResult::Ok);
                event.detail = Some(format!("{detail} #{i}"));
                append_capped(&path, &event, 600);
            }
            // Punch holes: externally deleted backups must not crash the
            // writer — rotate() skips NotFound links instead of failing.
            std::fs::remove_file(backup_path(&path, 3)).unwrap();
            std::fs::remove_file(backup_path(&path, 7)).unwrap();
            // The next overflow write rotates past the gaps and lands.
            let mut event = ProtocolEvent::new(ProtocolEventKind::SyncRun, ProtocolResult::Ok);
            event.detail = Some(format!("{detail} #30"));
            append_capped(&path, &event, 600);
            assert!(path.exists(), "fresh file exists after rotation");
            assert!(backup_path(&path, 1).exists(), "rotated file is .1");
            // The shifted chain refilled the gaps (old .2 → .3, old .6 → .7).
            assert!(backup_path(&path, 3).exists(), "chain re-filled above a gap");
            assert!(backup_path(&path, 7).exists(), "chain re-filled above a gap");
        }

        #[test]
        fn rotation_over_a_corrupt_backup_is_swallowed() {
            // A directory squatting on a backup slot makes rename fail with a
            // non-NotFound error: the write is dropped (best-effort contract),
            // but nothing panics and the app keeps running.
            let path = temp_log("rotate_corrupt");
            let detail = "d".repeat(200);
            for i in 0..10 {
                let mut event = ProtocolEvent::new(ProtocolEventKind::SyncRun, ProtocolResult::Ok);
                event.detail = Some(format!("{detail} #{i}"));
                append_capped(&path, &event, 600);
            }
            // A NON-EMPTY directory squatting on .9: rotate()'s first step
            // (remove_if_exists .9) fails with a non-NotFound error, so the
            // write is dropped without panicking. (.1 would be wrong: the
            // rename chain shifts the squat up to .2 and the write lands.)
            let _ = std::fs::remove_file(backup_path(&path, 9));
            let slot = backup_path(&path, 9);
            std::fs::create_dir_all(&slot).unwrap();
            std::fs::write(slot.join("junk"), b"x").unwrap();
            let mut event = ProtocolEvent::new(ProtocolEventKind::SyncRun, ProtocolResult::Ok);
            event.detail = Some(format!("{detail} #99"));
            append_capped(&path, &event, 600); // must not panic
            std::fs::remove_dir_all(&slot).unwrap();
            // After the obstruction is gone, writes flow again.
            append_capped(&path, &event, 600);
            let content = std::fs::read_to_string(&path).unwrap();
            assert!(content.contains("#99"), "writer recovers after the obstruction");
        }

        #[test]
        fn write_failure_is_swallowed() {
            // Unwritable path (missing parent directory): the contract is
            // "never fails" — no panic, no error, no file.
            let bad = std::env::temp_dir()
                .join("localtimer-protocollog-missing-dir")
                .join("deep")
                .join("jira-protocol.log");
            append_capped(
                &bad,
                &ProtocolEvent::new(ProtocolEventKind::PatStatus, ProtocolResult::Ok),
                MAX_FILE_BYTES,
            );
            assert!(!bad.exists());
        }
    }
}

/// The schema's ordered migration list: (version, description, SQL). The
/// plugin config in main.rs and tests/migrations.rs both read this, so the app
/// and its upgrade tests can never apply different migration sets.
///
/// Rust cannot read migrations/ at compile time, so the files are embedded by
/// hand here — tests/schema_list.rs fails when the list and the directory
/// disagree, which is what keeps this declaration honest.
pub mod schema {
    pub const MIGRATIONS: &[(u8, &str, &str)] = &[
        (
            1,
            "init schema v1",
            include_str!("../../../migrations/0001_init.sql"),
        ),
        (
            2,
            "index time_entries(started_at) for windowed loads",
            include_str!("../../../migrations/0002_index_entries_started_at.sql"),
        ),
        (
            3,
            "case-insensitive unique indexes on tags/projects",
            include_str!("../../../migrations/0003_unique_lower_references.sql"),
        ),
        (
            4,
            "per-run token + idempotency key for crash-safe stop",
            include_str!("../../../migrations/0004_stop_idempotency.sql"),
        ),
        (
            5,
            "optional jira key on entries and the running session",
            include_str!("../../../migrations/0005_jira_key.sql"),
        ),
        (
            6,
            "jira sync state on entries (issue key, worklog id, issue id, synced at)",
            include_str!("../../../migrations/0006_jira_sync.sql"),
        ),
        (
            7,
            "last-edit timestamp on entries (drives the jira out-of-date badge)",
            include_str!("../../../migrations/0007_entry_updated_at.sql"),
        ),
        (
            8,
            "persisted jira issue identity (summary + status) from the on-blur check",
            include_str!("../../../migrations/0008_jira_issues.sql"),
        ),
        (
            9,
            "snapshot cache of the user's assigned jira issues (assigned flag, no eviction)",
            include_str!("../../../migrations/0009_jira_assigned_issues.sql"),
        ),
        (
            10,
            "billed (rounded) time + the rate it was computed under (increment + mode)",
            include_str!("../../../migrations/0010_billed_time.sql"),
        ),
        (
            11,
            "tag provenance: the jira custom field that created a tag (null = manual)",
            include_str!("../../../migrations/0011_tag_source_field.sql"),
        ),
    ];

    /// The newest migration version this build knows — read off the list the
    /// plugin applies, never a second copy of the number.
    pub fn known_version() -> u8 {
        MIGRATIONS
            .last()
            .map(|(version, _, _)| *version)
            .unwrap_or(0)
    }

    /// The migration journal table sqlx keeps — the migrator
    /// tauri-plugin-sql drives writes applied versions there, so it only
    /// exists once migrations have run on the file.
    const JOURNAL_TABLE: &str = "_sqlx_migrations";

    #[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub enum JournalState {
        /// No journal: migrations never ran on this file.
        Fresh,
        /// The journal holds versions this build knows.
        UpToDate,
        /// The journal holds a version this build does not know: the database
        /// was written by a newer Localtimer, which sqlx refuses to open rather
        /// than misread. The data is intact.
        NewerThanThisBuild,
    }

    /// What the journal of a database on disk says about this build.
    #[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct SchemaReport {
        pub state: JournalState,
        /// Highest version the journal records (0 when it records none).
        pub version: i64,
        /// Newest version this build knows.
        pub known: u8,
    }

    /// Classify a journal's highest applied version against what this build
    /// knows (pure, so every side of the boundary is unit-tested).
    fn classify(applied: Option<i64>, known: u8) -> SchemaReport {
        let state = match applied {
            | None => JournalState::Fresh,
            | Some(version) if version > known as i64 => {
                JournalState::NewerThanThisBuild
            },
            | Some(_) => JournalState::UpToDate,
        };
        SchemaReport {
            state,
            version: applied.unwrap_or(0),
            known,
        }
    }

    /// The journal diagnosis of a database file. Read-only and side-effect
    /// free: it never applies, reorders or marks a migration, and callers
    /// consult it only on a boot that already failed. An error means the file
    /// could not be read at all (missing, corrupt, no journal) — that is not
    /// the downgrade case and must stay distinguishable from it.
    pub fn diagnosis(path: &std::path::Path) -> Result<SchemaReport, String> {
        let conn = rusqlite::Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(|e| e.to_string())?;
        let applied = conn
            .query_row(
                &format!("SELECT MAX(version) FROM {JOURNAL_TABLE}"),
                [],
                |row| row.get::<_, Option<i64>>(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(classify(applied, known_version()))
    }

    #[cfg(test)]
    mod tests {
        use super::{classify, JournalState};

        #[test]
        fn a_journal_from_a_newer_build_is_the_newer_case() {
            let report = classify(Some(12), 11);
            assert_eq!(report.state, JournalState::NewerThanThisBuild);
            assert_eq!(report.version, 12);
            assert_eq!(report.known, 11);
        }

        #[test]
        fn an_older_and_an_equal_journal_are_both_up_to_date() {
            for applied in [1, 10, 11] {
                let report = classify(Some(applied), 11);
                assert_eq!(report.state, JournalState::UpToDate);
                assert_eq!(report.version, applied);
            }
        }

        #[test]
        fn a_database_without_a_journal_is_fresh() {
            let report = classify(None, 11);
            assert_eq!(report.state, JournalState::Fresh);
            assert_eq!(report.version, 0);
        }

        #[test]
        fn the_known_version_is_the_shipped_list_last_entry() {
            assert_eq!(
                super::known_version(),
                super::MIGRATIONS.last().unwrap().0
            );
        }
    }
}

pub mod tray {
    /// The two-tone tray mark must track the OS theme: white glyph on dark
    /// surfaces, black on light. Both setup and the runtime theme-change
    /// handler select through this single mapping.
    pub fn tray_icon_bytes(is_dark: bool) -> &'static [u8] {
        if is_dark {
            include_bytes!("../icons/tray-32x32-dark.png")
        } else {
            include_bytes!("../icons/tray-32x32-light.png")
        }
    }
}

/// Jira Personal Access Token storage. The PAT lives only in the OS secret
/// store (macOS Keychain via the `keyring` crate; DPAPI / Secret Service on
/// other platforms) and never touches the frontend, SQLite, or logs.
///
/// Keychain entry: service = the app bundle id (read from tauri.conf.json at
/// runtime by the commands in main.rs), user = `PAT_USER`.
pub mod jira {
    use crate::db;
    use serde::{Deserialize, Serialize};
    use std::sync::{Mutex, OnceLock};
    use std::time::Duration;

    const PAT_USER: &str = "jira.pat";

    /// In-memory cache of the PAT, keyed to the single service this app uses
    /// (the bundle id). Outer `Option` = "has the keychain been consulted
    /// this process"; inner `Option` = the token (`None` = no entry stored).
    ///
    /// Every Jira command reads the PAT; on macOS each keychain read can
    /// raise the login-password prompt, so a dialog open that fires three
    /// commands would ask three times. Caching caps the prompt at one per
    /// app launch. The token is dropped with the process and never written
    /// to disk, SQLite, or logs — the keychain remains the only persistence.
    static PAT_CACHE: OnceLock<Mutex<Option<Option<String>>>> = OnceLock::new();

    fn pat_cache() -> std::sync::MutexGuard<'static, Option<Option<String>>> {
        // A poisoned cache still holds a valid token; recover instead of failing.
        PAT_CACHE
            .get_or_init(|| Mutex::new(None))
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    /// The stored PAT (or `None` when no entry exists), reading the keychain
    /// at most once per process. Errors are generic; the token itself never
    /// leaves this module.
    fn cached_pat(service: &str) -> Result<Option<String>, String> {
        let mut cache = pat_cache();
        if let Some(cached) = cache.clone() {
            return Ok(cached);
        }
        let entry = keyring::Entry::new(service, PAT_USER)
            .map_err(|_| keychain_error("read"))?;
        let result = match entry.get_password() {
            | Ok(pat) => Some(pat),
            | Err(e) if is_missing(&e) => None,
            | Err(_) => return Err(keychain_error("read")),
        };
        *cache = Some(result.clone());
        Ok(result)
    }

    /// The instance does not serve API v3 (`/rest/api/3` is empty/404 there);
    /// v2 is the live, verified endpoint for `/myself` and issue resources.
    const API_VERSION: &str = "2";

    /// What `jira_pat_status` may reveal: connection state and at most the
    /// last four characters of the token. Never the token itself.
    #[derive(Debug, Clone, Serialize, PartialEq, Eq)]
    pub struct PatStatus {
        pub connected: bool,
        pub last4: Option<String>,
    }

    /// Overwrite-safe save of the PAT into the keychain entry.
    pub fn save_pat(service: &str, pat: &str) -> Result<(), String> {
        let pat = pat.trim();
        if pat.is_empty() {
            return Err("PAT must not be empty".to_string());
        }
        let entry = keyring::Entry::new(service, PAT_USER)
            .map_err(|_| keychain_error("save"))?;
        entry
            .set_password(pat)
            .map_err(|_| keychain_error("save"))?;
        *pat_cache() = Some(Some(pat.to_string()));
        Ok(())
    }

    /// Connection state plus last four characters of the stored PAT, if any.
    pub fn pat_status(service: &str) -> Result<PatStatus, String> {
        match cached_pat(service)? {
            | Some(pat) => {
                let last4: String = pat
                    .chars()
                    .rev()
                    .take(4)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect();
                Ok(PatStatus {
                    connected: true,
                    last4: Some(last4),
                })
            },
            | None => Ok(PatStatus {
                connected: false,
                last4: None,
            }),
        }
    }

    /// Removes the keychain entry; a missing entry is not an error.
    pub fn delete_pat(service: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(service, PAT_USER)
            .map_err(|_| keychain_error("delete"))?;
        match entry.delete_credential() {
            | Ok(()) => Ok(()),
            | Err(e) if is_missing(&e) => Ok(()),
            | Err(_) => Err(keychain_error("delete")),
        }?;
        *pat_cache() = Some(None);
        Ok(())
    }

    fn is_missing(e: &keyring::Error) -> bool {
        matches!(e, keyring::Error::NoEntry)
    }

    // Generic messages on purpose: raw keychain errors are never surfaced
    // (or logged) — nothing in an error path may carry token material.
    fn keychain_error(op: &str) -> String {
        format!("keychain {op} failed")
    }

    // ------------------------------------------------------------------
    // Connection: all Jira HTTP runs here, in Rust, so the PAT never
    // reaches the frontend, SQLite, logs, or crash reports.
    // ------------------------------------------------------------------

    /// Machine-readable failure kind the UI can act on; the message is a
    /// static, already-mapped string — no server payload, no token material.
    #[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub enum JiraErrorKind {
        /// Base URL does not start with `https://` (rejected pre-network).
        BadBase,
        /// No PAT stored in the keychain.
        NoPat,
        /// Keychain access itself failed.
        Keychain,
        /// HTTP 401 — invalid or expired PAT.
        InvalidPat,
        /// HTTP 403 — token lacks permission (browse / log work).
        Forbidden,
        /// HTTP 404 on `/issue/{key}` — not found or no access.
        IssueNotFound,
        /// HTTP 404 on PUT/DELETE `/issue/{key}/worklog/{id}` — the stored
        /// worklog was deleted in Jira out-of-band (recovery offer, ticket 04).
        WorklogNotFound,
        /// Network / TLS failure (or timeout) — no connection.
        Network,
        /// A 2xx response that is not JSON — the request was redirected to a
        /// web page (e.g. the SSO login/portal page when the browser session
        /// expired) instead of returning API data.
        SessionExpired,
        /// Anything else (other status, unparseable response, 5xx).
        Server,
    }

    /// Structured error for the Jira commands. Messages are static per kind
    /// (design §4.4 mapping); the UI may display `message` directly and/or
    /// branch on `kind`.
    #[derive(Clone, Serialize, PartialEq, Eq)]
    pub struct JiraError {
        pub kind: JiraErrorKind,
        pub message: String,
    }

    impl JiraError {
        fn new(kind: JiraErrorKind) -> Self {
            let message = match kind {
                JiraErrorKind::BadBase => "Base URL must start with https://",
                JiraErrorKind::NoPat => "No token stored — enter a Personal Access Token",
                JiraErrorKind::Keychain => "Keychain access failed",
                JiraErrorKind::InvalidPat => "Invalid or expired PAT",
                JiraErrorKind::Forbidden => "Token lacks permission (needs *browse projects* + *log work*)",
                JiraErrorKind::IssueNotFound => "Issue not found or no access",
                JiraErrorKind::WorklogNotFound => "Remote worklog no longer exists",
                JiraErrorKind::Network => "No connection",
                JiraErrorKind::SessionExpired => "Your Jira session may have expired — log in to Jira in your browser, then retry",
                JiraErrorKind::Server => "Unexpected response from Jira",
            };
            Self {
                kind,
                message: message.to_string(),
            }
        }

        /// Map a non-2xx status to a structured error (design §4.4): the
        /// endpoint decides what a 404 means — an issue 404 is "not found or
        /// no access", a stored-worklog 404 means the remote worklog is gone,
        /// a 404 on /myself or the avatar is an unexpected response.
        fn from_status(status: u16, endpoint: Endpoint) -> Self {
            let kind = match status {
                | 401 => JiraErrorKind::InvalidPat,
                | 403 => JiraErrorKind::Forbidden,
                | 404 => match endpoint {
                    | Endpoint::Issue => JiraErrorKind::IssueNotFound,
                    | Endpoint::Worklog => JiraErrorKind::WorklogNotFound,
                    | Endpoint::Connection => JiraErrorKind::Server,
                },
                | _ => JiraErrorKind::Server,
            };
            Self::new(kind)
        }
    }

    impl std::fmt::Display for JiraErrorKind {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "{:?}", self)
        }
    }

    impl std::fmt::Display for JiraError {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            // Never include the base URL or any server data in logs.
            write!(f, "jira {}: {}", self.kind, self.message)
        }
    }

    impl std::fmt::Debug for JiraError {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "JiraError({:?})", self.kind)
        }
    }

    /// User summary returned by `jira_test_connection` (GET `/myself`).
    /// `avatarUrl` is `avatarUrls["48x48"]`; best-effort — the instance SSO
    /// may 401 it in the webview, where the UI falls back to initials.
    #[derive(Debug, Clone, Serialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct JiraUser {
        pub name: Option<String>,
        pub display_name: Option<String>,
        pub email: Option<String>,
        pub time_zone: Option<String>,
        pub avatar_url: Option<String>,
    }

    /// Issue summary returned by `jira_validate_issue` (GET `/issue/{key}`)
    /// for the sync dialog (design §4.4).
    #[derive(Debug, Clone, Serialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct IssueSummary {
        pub key: String,
        pub summary: Option<String>,
        pub issue_type: Option<String>,
        pub status: Option<String>,
    }

    /// One assigned issue from `jira_search_issues` (GET `/search`): raw
    /// ISO timestamps, the UI formats.
    #[derive(Debug, Clone, Serialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct SearchIssue {
        pub key: String,
        pub summary: Option<String>,
        pub status: Option<String>,
        pub created: Option<String>,
        pub updated: Option<String>,
        pub issue_type: Option<String>,
        pub project_key: Option<String>,
        pub project_name: Option<String>,
    }

    /// One page of `/search` results; `total` is Jira's grand total
    /// (page count = `ceil(total / maxResults)`).
    #[derive(Debug, Clone, Serialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct SearchPage {
        pub total: u64,
        pub start_at: u32,
        pub max_results: u32,
        pub issues: Vec<SearchIssue>,
    }

    /// A selectable tag source for the rule editor (`jira_list_custom_fields`):
    /// the custom field id — exactly the key the issue `fields` object uses —
    /// plus the display name and schema type. Only `custom: true` entries
    /// cross this boundary: `/field` is instance-global and can run to
    /// hundreds of entries, so the narrow projection (and the filter) happens
    /// in Rust *before* the IPC boundary instead of shipping a `custom` flag
    /// the frontend would re-filter.
    #[derive(Debug, Clone, Serialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct CustomFieldDef {
        pub id: String,
        pub name: String,
        /// `schema.type`: "option" | "array" | "string" | ... — a display
        /// hint only; value classification is structural (see `FieldShape`).
        pub field_type: String,
        /// `schema.custom`, e.g. "...customfieldtypes:select" — gate/display
        /// only, never the classification basis.
        pub custom_type: Option<String>,
    }

    /// The structural shape of a custom field's value, classified from the
    /// JSON itself (never from `schema.type`, which survives instances
    /// differently): a plain string, a single select object (`{value, ...}`),
    /// or an array of string/select values. `disabled` select options keep
    /// their `value` — historical entries must keep their tags.
    #[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub enum FieldShape {
        String,
        Select,
        SelectArray,
    }

    /// One tag-value candidate found in a sample issue
    /// (`jira_discover_field_values`). Preview data for the picker —
    /// nothing is stored here; the apply path re-reads the issue later.
    #[derive(Debug, Clone, Serialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct FieldValueCandidate {
        pub field_id: String,
        /// Display name from `expand=names`; null when the instance omits it.
        pub field_name: Option<String>,
        /// `schema.type` from `expand=schema`; null when the instance omits it.
        pub field_type: Option<String>,
        pub shape: FieldShape,
        pub values: Vec<String>,
    }
    /// Result of the worklog POST (`jira_add_worklog`): the ids Jira returns
    /// on the created worklog. Both are stored on the local entry — the
    /// worklog id + issue key drive the re-log / remove endpoints (ticket 04).
    #[derive(Debug, Clone, Serialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct WorklogResult {
        pub worklog_id: String,
        pub issue_id: String,
    }

    /// Sanity check + normalization: the base must start with `https://`
    /// — rejected before any network call so the PAT can never be proxied
    /// to an arbitrary host over plain HTTP. Trailing slashes are stripped
    /// so `/rest/api/2` joins cleanly.
    fn normalize_base(base: &str) -> Result<String, JiraError> {
        let base = base.trim();
        if !base.starts_with("https://") {
            return Err(JiraError::new(JiraErrorKind::BadBase));
        }
        Ok(base.trim_end_matches('/').to_string())
    }

    /// The settings row the instance base lives in — the row the settings
    /// pane writes on every keystroke, and the only copy either tier has.
    const BASE_SETTING_KEY: &str = "jiraBase";

    /// The stored base for a running app: missing or blank is `BadBase`,
    /// which is the error the UI showed for an unconfigured instance while
    /// the frontend checked it. There is deliberately no "not configured"
    /// error kind of its own — the wire contract is pinned by
    /// `tests/fixtures/wire-shapes.json` and read on both tiers.
    fn resolve_base(stored: Option<&str>) -> Result<String, JiraError> {
        match stored.map(str::trim) {
            | Some(base) if !base.is_empty() => normalize_base(base),
            | _ => Err(JiraError::new(JiraErrorKind::BadBase)),
        }
    }

    /// The `jiraBase` row, read from the database file the plugin-sql pool
    /// uses (see `db::path_under` for the mirrored resolution). A database
    /// that cannot answer is `BadBase` too: an unreadable base is the same
    /// user-facing "no instance configured" outcome, and the alternative
    /// would be a new error kind for an unreachable state.
    fn stored_base(
        path: &std::path::Path,
    ) -> Result<Option<String>, JiraError> {
        let conn = rusqlite::Connection::open(path)
            .map_err(|_| JiraError::new(JiraErrorKind::BadBase))?;
        let mut rows = conn
            .prepare("SELECT value FROM settings WHERE key = ?1")
            .map_err(|_| JiraError::new(JiraErrorKind::BadBase))?;
        let value = rows
            .query_map([BASE_SETTING_KEY], |row| row.get::<_, String>(0))
            .map_err(|_| JiraError::new(JiraErrorKind::BadBase))?
            .next()
            .transpose()
            .map_err(|_| JiraError::new(JiraErrorKind::BadBase))?;
        Ok(value)
    }

    /// Open the instance connection for the running app: the keychain service
    /// is the bundle id, the base is the `jiraBase` settings row.
    ///
    /// The base is read here instead of arriving as a command argument: the
    /// settings table is the single source of truth both tiers agree on, Rust
    /// already opens that exact database file (`db::path`, used by
    /// `db::run_transaction`), and one row per command is stateless — a
    /// cached base would be lost across a restart and fail silently.
    pub fn connect(
        app: &tauri::AppHandle,
    ) -> Result<Connection<'_>, JiraError> {
        let path = db::path(app)
            .map_err(|_| JiraError::new(JiraErrorKind::BadBase))?;
        let stored = stored_base(&path)?;
        let base = resolve_base(stored.as_deref())?;
        Connection::new(app.config().identifier.as_str(), &base)
    }

    /// A resolved Jira connection: the keychain service (app bundle id) and
    /// the instance base, normalized once at construction. Commands obtain one
    /// from `connect` instead of repeating the config pair per call.
    pub struct Connection<'a> {
        service: &'a str,
        base: String,
        #[cfg(test)]
        token: Option<String>,
    }

    impl<'a> Connection<'a> {
        /// Resolve the base (rejecting a non-`https` one) so no request can
        /// run — or the PAT be read — for an unvalidated host.
        pub fn new(
            service: &'a str,
            base: &str,
        ) -> Result<Connection<'a>, JiraError> {
            Ok(Connection {
                service,
                base: normalize_base(base)?,
                #[cfg(test)]
                token: None,
            })
        }

        fn base(&self) -> &str {
            &self.base
        }

        /// The stored PAT. The token never leaves this module except as an
        /// `Authorization: Bearer` header.
        fn pat(&self) -> Result<String, JiraError> {
            #[cfg(test)]
            if let Some(token) = &self.token {
                return Ok(token.clone());
            }
            read_pat(self.service)
        }
    }

    #[cfg(test)]
    impl Connection<'static> {
        /// Test-only: the keychain is unreachable from unit tests (OS
        /// consent dialog), so the token is injected directly. The base is
        /// stored as given — the https-only guard is pinned separately
        /// against `Connection::new`, and the stub server speaks plain
        /// HTTP on loopback.
        fn for_test(base: &str, token: &str) -> Connection<'static> {
            Connection {
                service: "localtimer.jira.test",
                base: base.to_string(),
                token: Some(token.to_string()),
            }
        }
    }

    /// The stored PAT, or a structured error distinguishing "none stored"
    /// from a keychain failure. The token itself never leaves this module
    /// except as an `Authorization: Bearer` header.
    fn read_pat(service: &str) -> Result<String, JiraError> {
        match cached_pat(service) {
            | Ok(Some(pat)) => Ok(pat),
            | Ok(None) => Err(JiraError::new(JiraErrorKind::NoPat)),
            | Err(_) => Err(JiraError::new(JiraErrorKind::Keychain)),
        }
    }

    /// One shared client (connection pooling); bounded so a dead network
    /// cannot hang the UI indefinitely.
    ///
    /// The default redirect policy (`Policy::limited(10)`) is load-bearing:
    /// reqwest strips `Authorization` (the PAT) on any redirect hop that
    /// changes host, port, or scheme, and a same-origin path redirect only
    /// lands on the host the PAT is already sent to on every request — no
    /// new exposure. `mod redirect` pins the strip so a reqwest upgrade
    /// cannot silently change the contract.
    fn client() -> &'static reqwest::Client {
        static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
        CLIENT.get_or_init(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .build()
                .expect("reqwest client build")
        })
    }

    /// Which endpoint a request hit — decides the 404 mapping (see
    /// `JiraError::from_status`).
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Endpoint {
        /// `/myself`, avatar — a 404 has no special meaning.
        Connection,
        /// `/issue/{key}` — 404 = not found or no access.
        Issue,
        /// `/issue/{key}/worklog/{id}` (PUT/DELETE) — 404 = remote worklog
        /// deleted out-of-band (ticket 04 recovery offer).
        Worklog,
    }

    /// POST/PUT target of an issue's worklog (create / re-create, ticket 03/04).
    fn worklog_url(base: &str, key: &str) -> String {
        format!("{base}/rest/api/{API_VERSION}/issue/{key}/worklog")
    }

    /// PUT/DELETE target of one stored worklog (re-log / remove, ticket 04).
    fn worklog_id_url(base: &str, key: &str, worklog_id: &str) -> String {
        format!(
            "{base}/rest/api/{API_VERSION}/issue/{key}/worklog/{worklog_id}"
        )
    }

    /// GET with Bearer PAT; `Ok(value)` on 2xx, `Err(JiraError)` mapped from
    /// the status code otherwise. Never inspects or reports the body of a
    /// failed response.
    async fn get_json(
        client: &reqwest::Client,
        url: &str,
        pat: &str,
        endpoint: Endpoint,
    ) -> Result<serde_json::Value, JiraError> {
        let res = client
            .get(url)
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {pat}"))
            .send()
            .await
            .map_err(|_| JiraError::new(JiraErrorKind::Network))?;
        let status = res.status().as_u16();
        if !res.status().is_success() {
            return Err(JiraError::from_status(status, endpoint));
        }
        // A 2xx that is not JSON means the request was redirected to a web
        // page (e.g. the SSO login/portal page when the browser session
        // expired) instead of returning API data. The Jira REST API always
        // returns application/json, so a non-JSON 2xx is that signal. Header
        // check only — the body is still never inspected or reported.
        let content_type = res
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if !content_type.starts_with("application/json") {
            return Err(JiraError::new(JiraErrorKind::SessionExpired));
        }
        res.json::<serde_json::Value>()
            .await
            .map_err(|_| JiraError::new(JiraErrorKind::Server))
    }

    /// Parse the `/myself` response (pure).
    fn parse_myself(value: &serde_json::Value) -> Result<JiraUser, JiraError> {
        #[derive(Deserialize)]
        struct Myself {
            name: Option<String>,
            #[serde(rename = "displayName")]
            display_name: Option<String>,
            #[serde(rename = "emailAddress")]
            email: Option<String>,
            #[serde(rename = "timeZone")]
            time_zone: Option<String>,
            #[serde(rename = "avatarUrls")]
            avatar_urls: Option<std::collections::BTreeMap<String, String>>,
        }
        let m: Myself = serde_json::from_value(value.clone())
            .map_err(|_| JiraError::new(JiraErrorKind::Server))?;
        let avatar_url =
            m.avatar_urls.as_ref().and_then(|a| a.get("48x48")).cloned();
        Ok(JiraUser {
            name: m.name,
            display_name: m.display_name,
            email: m.email,
            time_zone: m.time_zone,
            avatar_url,
        })
    }

    /// Parse the `/issue/{key}` response into its UI summary (pure).
    fn parse_issue(
        value: &serde_json::Value,
    ) -> Result<IssueSummary, JiraError> {
        #[derive(Deserialize)]
        struct Issue {
            key: String,
            fields: Option<Fields>,
        }
        #[derive(Deserialize)]
        struct Fields {
            summary: Option<String>,
            issuetype: Option<Named>,
            status: Option<Named>,
        }
        let i: Issue = serde_json::from_value(value.clone())
            .map_err(|_| JiraError::new(JiraErrorKind::Server))?;
        let fields = i.fields.unwrap_or(Fields {
            summary: None,
            issuetype: None,
            status: None,
        });
        Ok(IssueSummary {
            key: i.key,
            summary: fields.summary,
            issue_type: fields.issuetype.and_then(|n| n.name),
            status: fields.status.and_then(|n| n.name),
        })
    }

    /// `jira_test_connection`: GET `/myself`; the PAT is read from the
    /// keychain here, in Rust. `Ok` = valid connection, and the caller's
    /// stored PAT is the one that worked.
    pub async fn test_connection(
        conn: &Connection<'_>,
    ) -> Result<JiraUser, JiraError> {
        let pat = conn.pat()?;
        let url = format!("{}/rest/api/{API_VERSION}/myself", conn.base());
        let value =
            get_json(client(), &url, &pat, Endpoint::Connection).await?;
        parse_myself(&value)
    }

    /// `jira_validate_issue`: GET `/issue/{key}`; 200 = accessible (sub-tasks
    /// included), 404 → IssueNotFound. PAT read from the keychain in Rust.
    pub async fn validate_issue(
        conn: &Connection<'_>,
        key: &str,
    ) -> Result<IssueSummary, JiraError> {
        let pat = conn.pat()?;
        let url = format!("{}/rest/api/{API_VERSION}/issue/{key}", conn.base());
        let value = get_json(client(), &url, &pat, Endpoint::Issue).await?;
        parse_issue(&value)
    }

    /// A Jira resource carrying `{id, name}` (status, issueType, ...).
    #[derive(Deserialize)]
    struct Named {
        name: Option<String>,
    }

    /// The "assigned to me" JQL, newest-updated first. Built in Rust so the
    /// frontend never assembles JQL; a server 400 would be our bug.
    const JQL_ASSIGNED: &str = "assignee = currentUser() ORDER BY updated DESC";

    /// The fields the suggestions need — nothing else is requested.
    const SEARCH_FIELDS: &str =
        "created,updated,summary,status,issuetype,project";

    /// The server-side cap for `maxResults` on `/search` (Cloud and DC); we
    /// clamp before sending instead of trusting the server.
    const MAX_SEARCH_RESULTS: u32 = 100;

    /// Clamp a requested page size into `[1, MAX_SEARCH_RESULTS]` (pure).
    fn cap_max_results(max_results: u32) -> u32 {
        max_results.clamp(1, MAX_SEARCH_RESULTS)
    }

    /// Percent-encode the characters JQL needs in a query string
    /// (space, `=`); JQL's parentheses are legal in queries (pure).
    fn encode_query(value: &str) -> String {
        let mut out = String::with_capacity(value.len());
        for c in value.chars() {
            match c {
                | ' ' => out.push_str("%20"),
                | '=' => out.push_str("%3D"),
                | _ => out.push(c),
            }
        }
        out
    }

    /// Full `/search` URL for the assigned-issues page (pure).
    fn search_url(base: &str, start_at: u32, max_results: u32) -> String {
        format!(
            "{base}/rest/api/{API_VERSION}/search?jql={}&fields={}&startAt={start_at}&maxResults={max_results}",
            encode_query(JQL_ASSIGNED),
            SEARCH_FIELDS,
        )
    }

    /// Parse one `/search` page (pure). v3 can
    /// report `total: -1` (unknown) — clamp negatives to 0.
    fn parse_search_page(
        value: &serde_json::Value,
    ) -> Result<SearchPage, JiraError> {
        #[derive(Deserialize)]
        struct RawPage {
            #[serde(rename = "startAt")]
            start_at: Option<u64>,
            #[serde(rename = "maxResults")]
            max_results: Option<u64>,
            total: Option<i64>,
            issues: Option<Vec<RawIssue>>,
        }
        #[derive(Deserialize)]
        struct RawIssue {
            key: String,
            fields: Option<RawFields>,
        }
        #[derive(Deserialize)]
        struct RawFields {
            summary: Option<String>,
            issuetype: Option<Named>,
            status: Option<Named>,
            created: Option<String>,
            updated: Option<String>,
            project: Option<RawProject>,
        }
        #[derive(Deserialize)]
        struct RawProject {
            key: Option<String>,
            name: Option<String>,
        }
        let page: RawPage = serde_json::from_value(value.clone())
            .map_err(|_| JiraError::new(JiraErrorKind::Server))?;
        let issues = page
            .issues
            .unwrap_or_default()
            .into_iter()
            .map(|i| {
                let fields = i.fields.unwrap_or(RawFields {
                    summary: None,
                    issuetype: None,
                    status: None,
                    created: None,
                    updated: None,
                    project: None,
                });
                SearchIssue {
                    key: i.key,
                    summary: fields.summary,
                    status: fields.status.and_then(|n| n.name),
                    created: fields.created,
                    updated: fields.updated,
                    issue_type: fields.issuetype.and_then(|n| n.name),
                    project_key: fields
                        .project
                        .as_ref()
                        .and_then(|p| p.key.clone()),
                    project_name: fields
                        .project
                        .as_ref()
                        .and_then(|p| p.name.clone()),
                }
            })
            .collect();
        Ok(SearchPage {
            total: page.total.unwrap_or(0).max(0) as u64,
            start_at: page.start_at.unwrap_or(0) as u32,
            max_results: page.max_results.unwrap_or(MAX_SEARCH_RESULTS as u64)
                as u32,
            issues,
        })
    }

    /// `jira_search_issues`: GET `/search` for the issues assigned to the
    /// connected user, newest-updated first. Fresh on every call (no cache
    /// here — caching is the frontend's job). Empty result = 200 with
    /// `issues: []`, `total: 0`. PAT read from the keychain in Rust.
    pub async fn search_issues(
        conn: &Connection<'_>,
        start_at: u32,
        max_results: u32,
    ) -> Result<SearchPage, JiraError> {
        let pat = conn.pat()?;
        let url =
            search_url(conn.base(), start_at, cap_max_results(max_results));
        let value =
            get_json(client(), &url, &pat, Endpoint::Connection).await?;
        parse_search_page(&value)
    }

    // -- Custom-field discovery (tag sources for the rule editor) ---------
    // Two thin GETs: `/field` for the instance-wide field list, and one
    // sample issue with `expand=schema,names` for per-field values. Fresh on
    // every call (no cache here — caching is the frontend's job, same rule
    // as `search_issues`).

    /// Parse the `/field` response into the narrow picker projection (pure).
    /// Non-custom entries are dropped here; a response that is not an array
    /// is the unexpected-response `Server` error.
    fn parse_field_defs(
        value: &serde_json::Value,
    ) -> Result<Vec<CustomFieldDef>, JiraError> {
        let fields = value
            .as_array()
            .ok_or_else(|| JiraError::new(JiraErrorKind::Server))?;
        Ok(fields
            .iter()
            .filter(|f| f.get("custom").and_then(|c| c.as_bool()) == Some(true))
            .filter_map(|f| {
                let id = f.get("id")?.as_str()?;
                let name = f.get("name")?.as_str()?;
                let schema = f.get("schema");
                Some(CustomFieldDef {
                    id: id.to_string(),
                    name: name.to_string(),
                    // Cloud nests the type under `schema`; Data Center's
                    // /field returns it flat (`fieldType`/`customType`).
                    // Accept both; a field with neither still exists and is
                    // selectable — the type is a display hint, so it degrades
                    // to "unknown".
                    field_type: schema
                        .and_then(|s| s.get("type"))
                        .and_then(|t| t.as_str())
                        .or_else(|| f.get("fieldType").and_then(|t| t.as_str()))
                        .unwrap_or("unknown")
                        .to_string(),
                    custom_type: schema
                        .and_then(|s| s.get("custom"))
                        .and_then(|c| c.as_str())
                        .or_else(|| {
                            f.get("customType").and_then(|c| c.as_str())
                        })
                        .map(str::to_string),
                })
            })
            .collect())
    }

    /// `jira_list_custom_fields`: GET `/field` — the instance-global field
    /// list, narrowed to custom fields before it crosses the IPC boundary.
    /// A 404 here has no special meaning (`Endpoint::Connection`). PAT read
    /// from the keychain in Rust.
    pub async fn list_custom_fields(
        conn: &Connection<'_>,
    ) -> Result<Vec<CustomFieldDef>, JiraError> {
        let pat = conn.pat()?;
        let url = format!("{}/rest/api/{API_VERSION}/field", conn.base());
        let value =
            get_json(client(), &url, &pat, Endpoint::Connection).await?;
        parse_field_defs(&value)
    }

    /// Trimmed non-empty tag string, or None (pure). Blank values are not
    /// tags; the trim is what the picker and the tag store compare.
    fn tag_value(raw: &str) -> Option<String> {
        let trimmed = raw.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    }

    /// Structural classification of one field value (pure): string →
    /// `String`; object with a string `value` (the select option shape,
    /// `disabled` included) → `Select`; array of string/select values,
    /// elements without a string `value` dropped → `SelectArray`. Null,
    /// numbers, booleans, user objects, `{from,to}` intervals and anything
    /// else yield None — skipped, silently.
    fn tag_values(
        value: &serde_json::Value,
    ) -> Option<(FieldShape, Vec<String>)> {
        use serde_json::Value;
        match value {
            | Value::String(s) => {
                tag_value(s).map(|t| (FieldShape::String, vec![t]))
            },
            | Value::Object(o) => o
                .get("value")
                .and_then(|v| v.as_str())
                .and_then(tag_value)
                .map(|t| (FieldShape::Select, vec![t])),
            | Value::Array(items) => {
                let values: Vec<String> = items
                    .iter()
                    .filter_map(|item| match item {
                        | Value::String(s) => tag_value(s),
                        | Value::Object(o) => o
                            .get("value")
                            .and_then(|v| v.as_str())
                            .and_then(tag_value),
                        | _ => None,
                    })
                    .collect();
                (!values.is_empty())
                    .then_some((FieldShape::SelectArray, values))
            },
            | _ => None,
        }
    }

    /// Schema gate (pure): exclude the obvious non-tag types from the
    /// candidate list — date, number, user (scalars, and arrays over those
    /// items). Everything else passes; the actual shape comes from the
    /// structure of the value, never from the schema.
    fn excluded_by_schema(schema: Option<&serde_json::Value>) -> bool {
        let is_non_tag = |t: &str| matches!(t, "date" | "number" | "user");
        let schema_type =
            schema.and_then(|s| s.get("type")).and_then(|t| t.as_str());
        schema_type.is_some_and(is_non_tag)
            || schema
                .and_then(|s| s.get("items"))
                .and_then(|i| i.as_str())
                .is_some_and(is_non_tag)
    }

    /// Parse the sample-issue response into per-field candidates (pure).
    /// Only `customfield_`-prefixed fields are candidates (tag sources are
    /// custom fields); null values and schema-excluded types drop out.
    /// Candidates come back in field-id order (serde_json maps iterate
    /// sorted, so the order is deterministic across runs).
    fn parse_field_value_candidates(
        value: &serde_json::Value,
    ) -> Vec<FieldValueCandidate> {
        let Some(fields) = value.get("fields").and_then(|f| f.as_object())
        else {
            return Vec::new();
        };
        let names = value.get("names").and_then(|n| n.as_object());
        let schemas = value.get("schema").and_then(|s| s.as_object());
        fields
            .iter()
            .filter(|(field_id, _)| field_id.starts_with("customfield_"))
            .filter_map(|(field_id, raw)| {
                let schema = schemas.and_then(|s| s.get(field_id));
                if excluded_by_schema(schema) {
                    return None;
                }
                let (shape, values) = tag_values(raw)?;
                Some(FieldValueCandidate {
                    field_id: field_id.clone(),
                    field_name: names
                        .and_then(|n| n.get(field_id))
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                    field_type: schema
                        .and_then(|s| s.get("type"))
                        .and_then(|t| t.as_str())
                        .map(str::to_string),
                    shape,
                    values,
                })
            })
            .collect()
    }

    /// `jira_discover_field_values`: GET `/issue/{key}` with `fields=*all`
    /// and `expand=schema,names` — one request carries ids, names, types and
    /// values. 404 maps to `IssueNotFound` via `Endpoint::Issue`. The result
    /// is preview data for the picker; nothing is stored.
    pub async fn discover_field_values(
        conn: &Connection<'_>,
        key: &str,
    ) -> Result<Vec<FieldValueCandidate>, JiraError> {
        let pat = conn.pat()?;
        let url = format!(
            "{base}/rest/api/{API_VERSION}/issue/{key}?fields=*all&expand=schema,names",
            base = conn.base()
        );
        let value = get_json(client(), &url, &pat, Endpoint::Issue).await?;
        Ok(parse_field_value_candidates(&value))
    }

    /// POST with Bearer PAT; `Ok(value)` on 2xx, `Err(JiraError)` mapped from
    /// the status code otherwise. Never inspects or reports the body of a
    /// failed response (no server payload, no token material).
    async fn post_json(
        client: &reqwest::Client,
        url: &str,
        pat: &str,
        body: &serde_json::Value,
    ) -> Result<serde_json::Value, JiraError> {
        let res = client
            .post(url)
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {pat}"))
            .json(body)
            .send()
            .await
            .map_err(|_| JiraError::new(JiraErrorKind::Network))?;
        let status = res.status().as_u16();
        if !res.status().is_success() {
            // A 404 here is the "issue gone / no access" case.
            return Err(JiraError::from_status(status, Endpoint::Issue));
        }
        res.json::<serde_json::Value>()
            .await
            .map_err(|_| JiraError::new(JiraErrorKind::Server))
    }

    /// PUT with Bearer PAT; `Ok(value)` on 2xx, mapped `Err` otherwise
    /// (worklog update — a 404 means the remote worklog is gone).
    async fn put_json(
        client: &reqwest::Client,
        url: &str,
        pat: &str,
        body: &serde_json::Value,
    ) -> Result<serde_json::Value, JiraError> {
        let res = client
            .put(url)
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {pat}"))
            .json(body)
            .send()
            .await
            .map_err(|_| JiraError::new(JiraErrorKind::Network))?;
        let status = res.status().as_u16();
        if !res.status().is_success() {
            return Err(JiraError::from_status(status, Endpoint::Worklog));
        }
        res.json::<serde_json::Value>()
            .await
            .map_err(|_| JiraError::new(JiraErrorKind::Server))
    }

    /// DELETE with Bearer PAT; success is a 204 without body, so there is
    /// nothing to parse (worklog remove — a 404 means the remote worklog is
    /// gone).
    async fn delete_request(
        client: &reqwest::Client,
        url: &str,
        pat: &str,
    ) -> Result<(), JiraError> {
        let res = client
            .delete(url)
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {pat}"))
            .send()
            .await
            .map_err(|_| JiraError::new(JiraErrorKind::Network))?;
        let status = res.status().as_u16();
        if !res.status().is_success() {
            return Err(JiraError::from_status(status, Endpoint::Worklog));
        }
        Ok(())
    }
    /// Parse the created-worklog response into its stored ids (pure).
    /// The POST body shape is verified against the live
    /// instance (design §2): `{"id": 377259, "issueId": 20013, ...}`.
    fn parse_worklog(
        value: &serde_json::Value,
    ) -> Result<WorklogResult, JiraError> {
        let id = value
            .get("id")
            .and_then(|v| match v {
                | serde_json::Value::String(s) => Some(s.clone()),
                | serde_json::Value::Number(n) => Some(n.to_string()),
                | _ => None,
            })
            .ok_or_else(|| JiraError::new(JiraErrorKind::Server))?;
        let issue_id = value
            .get("issueId")
            .and_then(|v| match v {
                | serde_json::Value::String(s) => Some(s.clone()),
                | serde_json::Value::Number(n) => Some(n.to_string()),
                | _ => None,
            })
            .unwrap_or_default();
        Ok(WorklogResult {
            worklog_id: id,
            issue_id,
        })
    }
    /// The worklog crossing the IPC seam as one value (`WorklogInput` on the
    /// wire); the module owns its protocol rule, not the caller. `Serialize`
    /// exists so the input direction can be pinned in the wire-shape snapshot
    /// like every other shape — nothing in the app serializes it.
    #[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct WorklogInput {
        pub started: String,
        pub time_spent_seconds: u64,
        pub comment: String,
    }

    /// Jira stores worklogs in whole minutes and rejects a sub-minute
    /// duration — the protocol rule lives where the payload is built, so no
    /// caller can send an illegal worklog.
    const MIN_WORKLOG_SECONDS: u64 = 60;

    /// The worklog payload POST (create) and PUT (re-sync) share — Jira
    /// takes the same three fields on both endpoints (pure).
    fn worklog_body(worklog: &WorklogInput) -> serde_json::Value {
        serde_json::json!({
            "started": worklog.started,
            "timeSpentSeconds": worklog.time_spent_seconds.max(MIN_WORKLOG_SECONDS),
            "comment": worklog.comment,
        })
    }

    /// `jira_add_worklog`: POST `/issue/{key}/worklog` with the entry's
    /// duration (already seconds), local-timezone start (ISO with offset)
    /// and the comment. Returns the worklog + issue ids Jira assigns.
    pub async fn add_worklog(
        conn: &Connection<'_>,
        key: &str,
        worklog: &WorklogInput,
    ) -> Result<WorklogResult, JiraError> {
        let pat = conn.pat()?;
        let url = worklog_url(conn.base(), key);
        let body = worklog_body(worklog);
        let value = post_json(client(), &url, &pat, &body).await?;
        parse_worklog(&value)
    }

    /// `jira_update_worklog`: PUT `/issue/{key}/worklog/{id}` with the
    /// entry's current values — the re-sync after an edit (ticket 04). Jira
    /// returns the updated worklog; the app only needs the 2xx (the entry
    /// already holds the worklog id). A 404 means the worklog was deleted
    /// out-of-band (`WorklogNotFound` — the UI offers the recovery).
    pub async fn update_worklog(
        conn: &Connection<'_>,
        key: &str,
        worklog_id: &str,
        worklog: &WorklogInput,
    ) -> Result<(), JiraError> {
        let pat = conn.pat()?;
        let url = worklog_id_url(conn.base(), key, worklog_id);
        let body = worklog_body(worklog);
        let _ = put_json(client(), &url, &pat, &body).await?;
        Ok(())
    }

    /// `jira_delete_worklog`: DELETE `/issue/{key}/worklog/{id}` — the
    /// un-sync (ticket 04). Success is a 204 without body; a 404 maps to
    /// `WorklogNotFound`.
    pub async fn delete_worklog(
        conn: &Connection<'_>,
        key: &str,
        worklog_id: &str,
    ) -> Result<(), JiraError> {
        let pat = conn.pat()?;
        let url = worklog_id_url(conn.base(), key, worklog_id);
        delete_request(client(), &url, &pat).await
    }

    // -- Avatar ------------------------------------------------------------
    // A webview <img> cannot carry the Authorization header, so the instance
    // answers its session-less avatar request with a generic placeholder
    // image and HTTP 200. The bytes are therefore fetched here, with the
    // Bearer PAT, and handed over as a data URL (image bytes are not the
    // token, so the PAT constraint holds).

    /// The avatar id out of a `secure/useravatar` URL — both query shapes
    /// occur: `?ownerId=…&avatarId=42` (Cloud) and `?size=x48&id=12345`
    /// (some DC builds). Pure.
    fn avatar_id(url: &str) -> Option<String> {
        let query = url.split_once('?').map(|(_, q)| q)?;
        let mut plain_id = None;
        for pair in query.split('&') {
            let (k, v) = pair.split_once('=')?;
            if k == "avatarId" {
                return Some(v.to_string());
            }
            if k == "id" {
                plain_id = Some(v.to_string());
            }
        }
        plain_id
    }

    /// True for `image/*` MIME types (the leading token of a Content-Type).
    fn is_image_mime(mime: &str) -> bool {
        mime.starts_with("image/")
    }

    /// Data URL for the webview `<img>` (CSP `img-src` already allows `data:`).
    fn image_data_url(mime: &str, bytes: &[u8]) -> String {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        format!("data:{mime};base64,{}", STANDARD.encode(bytes))
    }

    /// Join an avatar link to the base when it is relative (the `/avatar`
    /// list returns paths like `/avatars/thumbnails/42/48`); absolute URLs
    /// pass through. Pure.
    fn resolve_avatar_url(base: &str, url: &str) -> String {
        if url.starts_with("http://") || url.starts_with("https://") {
            return url.to_string();
        }
        if let Some(rest) = url.strip_prefix('/') {
            format!("{base}/{rest}")
        } else {
            format!("{base}/{url}")
        }
    }

    /// Image URL of one `/rest/api/2/avatar` list entry: the 48px thumbnail
    /// link first, then the base avatar link. Pure.
    fn avatar_entry_url(entry: &serde_json::Value) -> Option<String> {
        let links = entry.get("links")?;
        links
            .get("thumbnails")
            .and_then(|t| t.get("48"))
            .or_else(|| links.get("avatar"))
            .and_then(|v| v.as_str())
            .map(str::to_string)
    }

    /// Candidate image URLs in fetch order (pure): the `/myself` avatarUrl,
    /// then the thumbnail link of the matching `/rest/api/2/avatar` entry.
    fn avatar_candidates(
        myself: &serde_json::Value,
        avatar_list: Option<&serde_json::Value>,
    ) -> Vec<String> {
        let mut out = Vec::new();
        let Some(avatar_url) = myself
            .get("avatarUrls")
            .and_then(|a| a.get("48x48"))
            .and_then(|v| v.as_str())
        else {
            return out; // no avatar on the profile
        };
        out.push(avatar_url.to_string());
        if let Some(id) = avatar_id(avatar_url) {
            for entry in
                avatar_list.and_then(|l| l.as_array()).into_iter().flatten()
            {
                let entry_id = entry
                    .get("id")
                    .and_then(|v| v.as_i64())
                    .map(|n| n.to_string());
                if entry_id.as_deref() == Some(id.as_str()) {
                    if let Some(url) = avatar_entry_url(entry) {
                        out.push(url);
                    }
                    break;
                }
            }
        }
        out
    }

    /// GET image bytes with the Bearer PAT. A non-image success (login HTML,
    /// error pages) is a Server error — it must not be rendered.
    async fn get_image(
        client: &reqwest::Client,
        url: &str,
        pat: &str,
    ) -> Result<String, JiraError> {
        let res = client
            .get(url)
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {pat}"))
            .send()
            .await
            .map_err(|_| JiraError::new(JiraErrorKind::Network))?;
        let status = res.status().as_u16();
        if !res.status().is_success() {
            return Err(JiraError::from_status(status, Endpoint::Connection));
        }
        let mime = res
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|ct| ct.split(';').next().unwrap_or("").trim().to_string())
            .unwrap_or_default();
        if !is_image_mime(&mime) {
            return Err(JiraError::new(JiraErrorKind::Server));
        }
        let bytes = res
            .bytes()
            .await
            .map_err(|_| JiraError::new(JiraErrorKind::Network))?;
        Ok(image_data_url(&mime, &bytes))
    }

    /// `jira_get_avatar`: the avatar of the connected user as a data URL.
    /// `Ok(None)` = no avatar on the profile (UI shows the initial-letter
    /// circle); a failed `/avatar` listing is not fatal — the direct URL may
    /// still work. PAT read from the keychain in Rust.
    pub async fn get_avatar(
        conn: &Connection<'_>,
    ) -> Result<Option<String>, JiraError> {
        let pat = conn.pat()?;

        let myself = get_json(
            client(),
            &format!("{}/rest/api/{API_VERSION}/myself", conn.base()),
            &pat,
            Endpoint::Connection,
        )
        .await?;
        let avatar_list = get_json(
            client(),
            &format!("{}/rest/api/{API_VERSION}/avatar", conn.base()),
            &pat,
            Endpoint::Connection,
        )
        .await
        .ok();
        let candidates = avatar_candidates(&myself, avatar_list.as_ref());
        if candidates.is_empty() {
            return Ok(None);
        }

        let mut last_err = None;
        for candidate in candidates {
            let url = resolve_avatar_url(conn.base(), &candidate);
            match get_image(client(), &url, &pat).await {
                | Ok(url) => return Ok(Some(url)),
                | Err(err) => last_err = Some(err),
            }
        }
        Err(last_err.unwrap_or_else(|| JiraError::new(JiraErrorKind::Server)))
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::io::{Read, Write};
        use std::net::{TcpListener, TcpStream};
        use std::path::PathBuf;
        use std::sync::{Arc, Mutex};
        use std::thread;

        /// Every kind with its static message, as it crosses the seam. The
        /// list is hand-written (Rust has no reflection); `JiraError::new`'s
        /// exhaustive match is what turns a new variant into a compile error
        /// before it can ship unpinned.
        fn error_kinds_snapshot() -> Vec<serde_json::Value> {
            use JiraErrorKind::*;
            [
                BadBase,
                NoPat,
                Keychain,
                InvalidPat,
                Forbidden,
                IssueNotFound,
                WorklogNotFound,
                Network,
                SessionExpired,
                Server,
            ]
            .into_iter()
            .map(JiraError::new)
            .map(|error| {
                serde_json::to_value(error).expect("JiraError must serialize")
            })
            .collect()
        }

        /// The IPC wire contract as serialized values, checked against the
        /// committed snapshot: a renamed field, a dropped
        /// `rename_all = "camelCase"`, or a reworded error message fails here,
        /// on the tier that owns the shape, instead of surfacing as a runtime
        /// deserialize failure. The frontend suite reads the same file.
        #[test]
        fn the_wire_shapes_match_the_committed_snapshot() {
            let issue = SearchIssue {
                key: "TPROJ-6023".to_string(),
                summary: Some("Rollout".to_string()),
                status: Some("To Do".to_string()),
                created: Some("2026-11-12T09:30:00.000+0100".to_string()),
                updated: Some("2026-12-01T11:00:00.000+0100".to_string()),
                issue_type: Some("Task".to_string()),
                project_key: Some("TPROJ".to_string()),
                project_name: Some("TPROJ".to_string()),
            };
            let actual = serde_json::json!({
                "patStatus": PatStatus { connected: true, last4: Some("7890".to_string()) },
                "jiraUser": JiraUser {
                    name: Some("jdoe".to_string()),
                    display_name: Some("Doe, Jane".to_string()),
                    email: None,
                    time_zone: Some("Europe/Berlin".to_string()),
                    avatar_url: None,
                },
                "issueSummary": IssueSummary {
                    key: "TPROJ-6023".to_string(),
                    summary: Some("Rollout".to_string()),
                    issue_type: Some("Task".to_string()),
                    status: Some("To Do".to_string()),
                },
                "searchIssue": issue,
                "searchPage": SearchPage {
                    total: 1,
                    start_at: 0,
                    max_results: 25,
                    issues: vec![issue],
                },
                "worklogResult": WorklogResult {
                    worklog_id: "10001".to_string(),
                    issue_id: "10000".to_string(),
                },
                "worklogInput": WorklogInput {
                    started: "2026-11-12T09:30:00.000+0100".to_string(),
                    time_spent_seconds: 5400,
                    comment: "Scan migration rollout".to_string(),
                },
                "customFieldDef": CustomFieldDef {
                    id: "customfield_xxxxx".to_string(),
                    name: "Booking code".to_string(),
                    field_type: "option".to_string(),
                    custom_type: Some(
                        "com.atlassian.jira.plugin.system.customfieldtypes:select".to_string()
                    ),
                },
                "fieldValueCandidate": FieldValueCandidate {
                    field_id: "customfield_xxxxx".to_string(),
                    field_name: Some("Booking code".to_string()),
                    field_type: Some("option".to_string()),
                    shape: FieldShape::Select,
                    values: vec!["RT-0001".to_string()],
                },
                "jiraErrorKinds": error_kinds_snapshot(),
            });

            let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("tests")
                .join("fixtures")
                .join("wire-shapes.json");
            let json = std::fs::read_to_string(&path)
                .expect("wire-shapes.json must be readable");
            let committed: serde_json::Value = serde_json::from_str(&json)
                .expect("wire-shapes.json must be valid JSON");

            let actual_shapes = actual.as_object().expect("shapes object");
            assert_eq!(
                committed.as_object().expect("shapes object").len(),
                actual_shapes.len(),
                "wire-shapes.json gained or lost a shape"
            );
            for (shape, value) in actual_shapes {
                assert_eq!(
                    committed.get(shape),
                    Some(value),
                    "shape {shape} drifted from the Rust structs — update tests/fixtures/wire-shapes.json"
                );
            }
        }

        #[test]
        fn save_rejects_empty_pat() {
            assert!(save_pat("localtimer.jira.test", "   ").is_err());
        }

        /// Real keychain round-trip. Ignored by default: it touches the
        /// user's Keychain and triggers an OS consent dialog on first read.
        /// Run manually: `cargo test -- --ignored --nocapture`
        #[test]
        #[ignore = "touches the real keychain (OS consent dialog)"]
        fn keychain_round_trip() {
            let service = "localtimer.jira.test";
            let pat = "abcdEF1234567890";
            delete_pat(service).unwrap();
            let st = pat_status(service).unwrap();
            assert!(!st.connected);
            assert_eq!(st.last4, None);

            save_pat(service, pat).unwrap();
            // overwrite-safe: saving twice must not error
            save_pat(service, "xyzwAB1234567890").unwrap();
            let st = pat_status(service).unwrap();
            assert!(st.connected);
            assert_eq!(st.last4.as_deref(), Some("7890"));
            assert_ne!(st.last4.as_deref(), Some(pat));

            delete_pat(service).unwrap();
            delete_pat(service).unwrap(); // idempotent
            let st = pat_status(service).unwrap();
            assert!(!st.connected);
            assert_eq!(st.last4, None);
        }

        #[test]
        fn client_builds_with_a_timeout() {
            // Exercises the OnceLock initialization (rustls provider wiring)
            // without touching the network — a missing crypto provider
            // would panic here rather than at first request.
            let _ = client();
        }

        // ------------------------------------------------------------------
        // Stub Jira server: the transport seam that lets every operation be
        // driven end to end. Routes are keyed by "METHOD /path" (query
        // ignored), responses are served in order and the last one repeats,
        // and every request is recorded — so URL, header, and body
        // expectations can be asserted next to the operation's result.
        // Unrouted paths answer 404, so a wrong URL fails fast instead of
        // hanging.
        // ------------------------------------------------------------------

        #[derive(Clone)]
        struct Response {
            status: u16,
            content_type: String,
            extra_headers: Vec<(String, String)>,
            body: Vec<u8>,
        }

        impl Response {
            fn new(status: u16, content_type: &str, body: &[u8]) -> Self {
                Self {
                    status,
                    content_type: content_type.to_string(),
                    extra_headers: Vec::new(),
                    body: body.to_vec(),
                }
            }

            fn json(body: &str) -> Self {
                Self::new(
                    200,
                    "application/json; charset=UTF-8",
                    body.as_bytes(),
                )
            }

            fn status(status: u16) -> Self {
                Self::new(status, "", &[])
            }

            fn redirect(location: &str) -> Self {
                let mut res = Self::new(302, "", &[]);
                res.extra_headers
                    .push(("Location".to_string(), location.to_string()));
                res
            }

            fn bytes(&self) -> Vec<u8> {
                let mut out = format!(
                    "HTTP/1.1 {} {}\r\n",
                    self.status,
                    reason(self.status)
                )
                .into_bytes();
                if !self.content_type.is_empty() {
                    out.extend_from_slice(
                        format!("Content-Type: {}\r\n", self.content_type)
                            .as_bytes(),
                    );
                }
                for (name, value) in &self.extra_headers {
                    out.extend_from_slice(
                        format!("{name}: {value}\r\n").as_bytes(),
                    );
                }
                out.extend_from_slice(
                    format!(
                        "Content-Length: {}\r\nConnection: close\r\n\r\n",
                        self.body.len()
                    )
                    .as_bytes(),
                );
                out.extend_from_slice(&self.body);
                out
            }
        }

        fn reason(status: u16) -> &'static str {
            match status {
                | 200 => "OK",
                | 204 => "No Content",
                | 302 => "Found",
                | 401 => "Unauthorized",
                | 403 => "Forbidden",
                | 404 => "Not Found",
                | 500 => "Internal Server Error",
                | 503 => "Service Unavailable",
                | _ => "Status",
            }
        }

        /// One recorded request: request line + headers, then the body.
        #[derive(Clone)]
        struct Request {
            lines: Vec<String>,
            body: String,
        }

        type Received = Arc<Mutex<Vec<Request>>>;
        type Routes =
            std::collections::HashMap<String, Arc<Mutex<Vec<Response>>>>;

        fn serve(routes: Vec<(&str, Vec<Response>)>) -> (u16, Received) {
            let routes: Routes = routes
                .into_iter()
                .map(|(key, responses)| {
                    (key.to_string(), Arc::new(Mutex::new(responses)))
                })
                .collect();
            let received: Received = Arc::new(Mutex::new(Vec::new()));
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let received_for_server = received.clone();
            thread::spawn(move || {
                for result in listener.incoming() {
                    let Ok(stream) = result else { continue };
                    let routes = routes.clone();
                    let received = received_for_server.clone();
                    thread::spawn(move || {
                        handle_conn(stream, &received, &routes)
                    });
                }
            });
            (port, received)
        }

        fn handle_conn(
            mut stream: TcpStream,
            received: &Received,
            routes: &Routes,
        ) {
            let Some(request) = read_request(&mut stream) else {
                return;
            };
            let key = {
                let mut parts = request.lines[0].split_whitespace();
                let method = parts.next().unwrap_or("");
                let target = parts.next().unwrap_or("");
                format!("{} {}", method, target.split('?').next().unwrap_or(""))
            };
            let response = routes.get(&key).and_then(|queue| {
                let mut queue = queue.lock().unwrap();
                if queue.len() > 1 {
                    Some(queue.remove(0))
                } else {
                    queue.first().cloned()
                }
            });
            received.lock().unwrap().push(request);
            let bytes = response
                .map(|r| r.bytes())
                .unwrap_or_else(|| Response::status(404).bytes());
            let _ = stream.write_all(&bytes);
            let _ = stream.flush();
        }

        fn read_request(stream: &mut TcpStream) -> Option<Request> {
            let mut data = Vec::new();
            let mut buf = [0u8; 8192];
            let head_end = loop {
                let n = stream.read(&mut buf).ok()?;
                if n == 0 {
                    return None;
                }
                data.extend_from_slice(&buf[..n]);
                if let Some(pos) =
                    data.windows(4).position(|w| w == b"\r\n\r\n")
                {
                    break pos + 4;
                }
            };
            let mut lines: Vec<String> =
                String::from_utf8_lossy(&data[..head_end])
                    .lines()
                    .map(str::to_owned)
                    .collect();
            while lines.last().is_some_and(|l| l.is_empty()) {
                lines.pop();
            }
            let content_length = lines
                .iter()
                .find_map(|l| {
                    let (name, value) = l.split_once(':')?;
                    if name.eq_ignore_ascii_case("content-length") {
                        value.trim().parse::<usize>().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            let mut body = data[head_end..].to_vec();
            while body.len() < content_length {
                let n = stream.read(&mut buf).ok()?;
                if n == 0 {
                    break;
                }
                body.extend_from_slice(&buf[..n]);
            }
            body.truncate(content_length.min(body.len()));
            Some(Request {
                lines,
                body: String::from_utf8_lossy(&body).into_owned(),
            })
        }

        fn headers_for(received: &Received, path: &str) -> Vec<String> {
            received
                .lock()
                .unwrap()
                .iter()
                .find(|r| r.lines.first().is_some_and(|l| l.contains(path)))
                .map(|r| r.lines.clone())
                .unwrap_or_default()
        }

        fn has_authorization(lines: &[String]) -> bool {
            lines
                .iter()
                .any(|l| l.to_ascii_lowercase().starts_with("authorization:"))
        }

        fn request_lines(received: &Received) -> Vec<String> {
            received
                .lock()
                .unwrap()
                .iter()
                .map(|r| r.lines[0].clone())
                .collect()
        }

        fn conn(port: u16) -> Connection<'static> {
            Connection::for_test(
                &format!("http://127.0.0.1:{port}"),
                "test-pat",
            )
        }

        fn worklog_input(seconds: u64) -> WorklogInput {
            WorklogInput {
                started: "2026-02-01T09:00:00+01:00".to_string(),
                time_spent_seconds: seconds,
                comment: "did the thing".to_string(),
            }
        }

        const PNG: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        const PNG_DATA_URL: &str = "data:image/png;base64,iVBORw0KGgo=";

        // The redirect tests pin a *dependency* property (reqwest strips
        // Authorization across an origin change), not this module's
        // interface, so they drive the client directly.

        mod redirect {
            use super::*;

            #[tokio::test]
            async fn cross_origin_redirect_drops_the_pat() {
                // The redirect target sits on a *different port*: to reqwest a
                // host or port change is a new origin.
                let (target_port, target_received) =
                    serve(vec![("GET /target", vec![Response::status(200)])]);
                let (start_port, start_received) = serve(vec![(
                    "GET /start",
                    vec![Response::redirect(&format!(
                        "http://127.0.0.1:{target_port}/target"
                    ))],
                )]);

                let res = client()
                    .get(format!("http://127.0.0.1:{start_port}/start"))
                    .header(reqwest::header::AUTHORIZATION, "Bearer test-pat")
                    .send()
                    .await
                    .expect("redirected request should succeed");
                assert!(res.status().is_success());

                assert!(
                    has_authorization(&headers_for(&start_received, "/start")),
                    "the PAT must be sent on the first hop"
                );
                assert!(
                    !has_authorization(&headers_for(
                        &target_received,
                        "/target"
                    )),
                    "the PAT must NOT be forwarded across an origin change"
                );
            }

            #[tokio::test]
            async fn same_origin_redirect_keeps_the_pat() {
                // The inverse pin: a path rewrite on the same host+port keeps
                // the header. Data Center installs behind a same-host reverse
                // proxy typically work through such rewrites, so an
                // over-stripping regression must fail here too.
                let (port, received) = serve(vec![
                    ("GET /start", vec![Response::redirect("/target")]),
                    ("GET /target", vec![Response::status(200)]),
                ]);

                let res = client()
                    .get(format!("http://127.0.0.1:{port}/start"))
                    .header(reqwest::header::AUTHORIZATION, "Bearer test-pat")
                    .send()
                    .await
                    .expect("redirected request should succeed");
                assert!(res.status().is_success());

                assert!(has_authorization(&headers_for(&received, "/start")));
                assert!(
                    has_authorization(&headers_for(&received, "/target")),
                    "a same-origin redirect must keep the PAT"
                );
            }
        }

        #[test]
        fn normalize_base_requires_https_and_strips_trailing_slashes() {
            assert_eq!(
                normalize_base("https://jira.example.com").as_deref(),
                Ok("https://jira.example.com")
            );
            assert_eq!(
                normalize_base("https://jira.example.com/").as_deref(),
                Ok("https://jira.example.com")
            );
            assert_eq!(
                normalize_base("  https://x.atlassian.net  ").as_deref(),
                Ok("https://x.atlassian.net")
            );
            // Plain HTTP and non-URLs are rejected before any network call.
            for bad in [
                "http://jira.example.com",
                "jira.example.com",
                "",
                "   ",
                "https:",
                "ftp://x",
            ] {
                let err = normalize_base(bad).unwrap_err();
                assert_eq!(
                    err.kind,
                    JiraErrorKind::BadBase,
                    "bad base: {bad:?}"
                );
            }
        }

        #[test]
        fn an_unconfigured_instance_is_the_same_error_the_frontend_used_to_raise(
        ) {
            // A missing row and a blank one both mean "no instance": the
            // static BadBase message the UI has always displayed.
            for stored in [None, Some(""), Some("   ")] {
                let err = resolve_base(stored).expect_err(
                    "an unconfigured instance must not resolve a base",
                );
                assert_eq!(err.kind, JiraErrorKind::BadBase);
                assert_eq!(err.message, "Base URL must start with https://");
            }
            assert_eq!(
                resolve_base(Some("  https://x.atlassian.net  ")).as_deref(),
                Ok("https://x.atlassian.net")
            );
            // A row that holds a non-https URL keeps the same rejection.
            assert_eq!(
                resolve_base(Some("http://jira.example.com"))
                    .err()
                    .unwrap()
                    .kind,
                JiraErrorKind::BadBase
            );
        }

        #[test]
        fn the_base_is_read_from_the_settings_row_the_frontend_writes() {
            let dir = std::env::temp_dir()
                .join(format!("localtimer-jira-base-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join("settings.db");
            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
            )
            .unwrap();
            drop(conn);

            assert_eq!(stored_base(&path).unwrap(), None, "no row yet");

            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)",
                rusqlite::params![BASE_SETTING_KEY, "https://x.atlassian.net/"],
            )
            .unwrap();
            drop(conn);

            assert_eq!(
                stored_base(&path).unwrap().as_deref(),
                Some("https://x.atlassian.net/")
            );
            let _ = std::fs::remove_file(&path);
        }

        #[test]
        fn connection_resolves_the_base_once_and_keeps_the_service() {
            let conn = Connection::new(
                "com.localtimer.app",
                "  https://x.atlassian.net//  ",
            )
            .unwrap();
            assert_eq!(conn.service, "com.localtimer.app");
            assert_eq!(conn.base(), "https://x.atlassian.net");
        }

        #[test]
        fn connection_rejects_a_non_https_base_before_any_keychain_read() {
            // A rejected base never becomes a Connection, so no PAT can be
            // read (or sent) for it.
            let err = Connection::new(
                "com.localtimer.app",
                "http://jira.example.com",
            )
            .err()
            .expect("a non-https base must not build a connection");
            assert_eq!(err.kind, JiraErrorKind::BadBase);
        }

        /// Regression guard: every command registered in main.rs's
        /// `generate_handler!` must be allowed by at least one ACL permission
        /// set. Tauri rejects an invoke of a command missing from the
        /// capability at runtime ("Command not found" / "not allowed"), which
        /// is invisible to unit tests — a new Jira command once reached a
        /// smoke test this way because the `jira` permission set was never
        /// updated.
        #[test]
        fn every_registered_command_is_acl_allowed() {
            let main_src = include_str!("../src/main.rs");
            let handler = main_src
                .split("generate_handler![")
                .nth(1)
                .and_then(|s| s.split(']').next())
                .expect(
                    "main.rs must register commands with generate_handler!",
                );
            let registered: Vec<&str> = handler
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect();
            assert!(
                !registered.is_empty(),
                "no commands found in generate_handler!"
            );

            let perms_dir =
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("permissions");
            let mut allowed: std::collections::HashSet<String> =
                Default::default();
            for entry in
                std::fs::read_dir(&perms_dir).expect("permissions/ directory")
            {
                let path = entry
                    .expect("readable permission entry")
                    .path()
                    .join("default.json");
                if !path.exists() {
                    continue;
                }
                let json: serde_json::Value = serde_json::from_str(
                    &std::fs::read_to_string(&path)
                        .expect("readable permission json"),
                )
                .expect("valid permission json");
                for perm in json["permission"].as_array().into_iter().flatten()
                {
                    for cmd in perm["commands"]["allow"]
                        .as_array()
                        .into_iter()
                        .flatten()
                    {
                        if let Some(c) = cmd.as_str() {
                            allowed.insert(c.to_string());
                        }
                    }
                }
            }

            let missing: Vec<&str> = registered
                .iter()
                .copied()
                .filter(|c| !allowed.contains(*c))
                .collect();
            assert!(
                missing.is_empty(),
                "commands registered but not ACL-allowed: {missing:?} — \
                 add them to permissions/*/default.json"
            );
        }

        #[tokio::test]
        async fn test_connection_parses_the_myself_response() {
            let (port, _received) = serve(vec![(
                "GET /rest/api/2/myself",
                vec![Response::json(
                    r#"{
                        "self": "https://jira.example.com/rest/api/2/myself",
                        "name": "jdoe",
                        "displayName": "Doe, Jane",
                        "emailAddress": "jane.doe@example.com",
                        "active": true,
                        "timeZone": "Europe/Berlin",
                        "avatarUrls": {
                            "16x16": "https://jira.example.com/secure/useravatar?size=x16&id=1",
                            "48x48": "https://jira.example.com/secure/useravatar?size=x48&id=1"
                        }
                    }"#,
                )],
            )]);
            let user = test_connection(&conn(port)).await.unwrap();
            assert_eq!(user.name.as_deref(), Some("jdoe"));
            assert_eq!(user.display_name.as_deref(), Some("Doe, Jane"));
            assert_eq!(user.email.as_deref(), Some("jane.doe@example.com"));
            assert_eq!(user.time_zone.as_deref(), Some("Europe/Berlin"));
            assert_eq!(
                user.avatar_url.as_deref(),
                Some(
                    "https://jira.example.com/secure/useravatar?size=x48&id=1"
                )
            );

            // A profile without avatarUrls (and most fields) still parses.
            let (port, _received) = serve(vec![(
                "GET /rest/api/2/myself",
                vec![Response::json(r#"{"name": "U", "displayName": "U"}"#)],
            )]);
            let user = test_connection(&conn(port)).await.unwrap();
            assert_eq!(user.avatar_url, None);
            assert_eq!(user.email, None);
        }

        #[tokio::test]
        async fn test_connection_maps_statuses_to_the_design_error_table() {
            for (status, kind, message) in [
                (401u16, JiraErrorKind::InvalidPat, "Invalid or expired PAT"),
                (
                    403,
                    JiraErrorKind::Forbidden,
                    "Token lacks permission (needs *browse projects* + *log work*)",
                ),
                // A 404 on /myself has no special meaning — just unexpected.
                (404, JiraErrorKind::Server, "Unexpected response from Jira"),
                (500, JiraErrorKind::Server, "Unexpected response from Jira"),
                (503, JiraErrorKind::Server, "Unexpected response from Jira"),
            ] {
                let (port, _received) =
                    serve(vec![("GET /rest/api/2/myself", vec![Response::status(status)])]);
                let err = test_connection(&conn(port)).await.unwrap_err();
                assert_eq!(err.kind, kind, "status {status}");
                assert_eq!(err.message, message);
                // Display must never carry token material — kind + static
                // message only.
                let shown = format!("{err}");
                assert!(!shown.contains("Bearer"));
                assert!(shown.contains(&format!("{kind:?}")));
            }
        }

        #[tokio::test]
        async fn test_connection_maps_an_html_2xx_to_session_expired() {
            // The SSO-redirect case: a 200 that is HTML (the login/portal
            // page) instead of JSON must surface as SessionExpired, not the
            // generic Server error.
            let (port, _received) = serve(vec![(
                "GET /rest/api/2/myself",
                vec![Response::new(
                    200,
                    "text/html; charset=utf-8",
                    b"<html></html>",
                )],
            )]);
            let err = test_connection(&conn(port)).await.unwrap_err();
            assert_eq!(err.kind, JiraErrorKind::SessionExpired);

            // A 2xx body that is not the expected JSON shape is a Server error.
            let (port, _received) = serve(vec![(
                "GET /rest/api/2/myself",
                vec![Response::json("\"just a string\"")],
            )]);
            assert_eq!(
                test_connection(&conn(port)).await.unwrap_err().kind,
                JiraErrorKind::Server
            );
        }

        #[tokio::test]
        async fn a_dead_endpoint_maps_to_no_connection() {
            // Bind and drop so the port refuses the connection.
            let port = {
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                listener.local_addr().unwrap().port()
            };
            let err = test_connection(&conn(port)).await.unwrap_err();
            assert_eq!(err.kind, JiraErrorKind::Network);
            assert_eq!(err.message, "No connection");
        }

        #[tokio::test]
        async fn validate_issue_parses_the_issue_summary() {
            let (port, received) = serve(vec![(
                "GET /rest/api/2/issue/TPROJ-6023",
                vec![Response::json(
                    r#"{
                        "id": "20004",
                        "key": "TPROJ-6023",
                        "fields": {
                            "summary": "Scan migration rollout",
                            "issuetype": {"id": "10002", "name": "Task", "subtask": false},
                            "status": {"id": "1", "name": "To Do"}
                        }
                    }"#,
                )],
            )]);
            let issue =
                validate_issue(&conn(port), "TPROJ-6023").await.unwrap();
            assert_eq!(issue.key, "TPROJ-6023");
            assert_eq!(
                issue.summary.as_deref(),
                Some("Scan migration rollout")
            );
            assert_eq!(issue.issue_type.as_deref(), Some("Task"));
            assert_eq!(issue.status.as_deref(), Some("To Do"));
            // The operation must hit the issue resource itself — a wrong URL
            // would 404 from an unrouted path instead.
            assert_eq!(
                request_lines(&received)[0],
                "GET /rest/api/2/issue/TPROJ-6023 HTTP/1.1"
            );
        }

        #[tokio::test]
        async fn validate_issue_maps_a_missing_or_broken_issue() {
            let (port, _received) = serve(vec![(
                "GET /rest/api/2/issue/TPROJ-6023",
                vec![
                    // A 404 on the issue endpoint = "not found or no access".
                    Response::status(404),
                    // A 2xx without the expected shape is an unexpected response.
                    Response::json(r#"{"noKeyHere": true}"#),
                ],
            )]);
            let c = conn(port);

            let err = validate_issue(&c, "TPROJ-6023").await.unwrap_err();
            assert_eq!(err.kind, JiraErrorKind::IssueNotFound);
            assert_eq!(err.message, "Issue not found or no access");
            assert_eq!(
                validate_issue(&c, "TPROJ-6023").await.unwrap_err().kind,
                JiraErrorKind::Server
            );
        }

        #[tokio::test]
        async fn add_worklog_posts_the_payload_and_returns_the_ids() {
            let (port, received) = serve(vec![(
                "POST /rest/api/2/issue/TPROJ-6023/worklog",
                vec![
                    // The verified POST response (design §2): numeric id.
                    Response::json(
                        r#"{"id": 377259, "issueId": "20013", "timeSpentSeconds": 60, "started": "2026-02-10T09:00:00.000+0100"}"#,
                    ),
                    // Some DC builds serialize both ids as strings; both must
                    // land stored.
                    Response::json(r#"{"id": "4001", "issueId": "20013"}"#),
                    // A created worklog without an id is an unexpected response.
                    Response::json(r#"{"comment": "x"}"#),
                    // A 404 here is the "issue gone / no access" case.
                    Response::status(404),
                ],
            )]);
            let c = conn(port);

            let w = add_worklog(&c, "TPROJ-6023", &worklog_input(1500))
                .await
                .unwrap();
            assert_eq!(w.worklog_id, "377259");
            assert_eq!(w.issue_id, "20013");

            let w = add_worklog(&c, "TPROJ-6023", &worklog_input(1500))
                .await
                .unwrap();
            assert_eq!(w.worklog_id, "4001");
            assert_eq!(w.issue_id, "20013");

            assert_eq!(
                add_worklog(&c, "TPROJ-6023", &worklog_input(1500))
                    .await
                    .unwrap_err()
                    .kind,
                JiraErrorKind::Server
            );
            assert_eq!(
                add_worklog(&c, "TPROJ-6023", &worklog_input(1500))
                    .await
                    .unwrap_err()
                    .kind,
                JiraErrorKind::IssueNotFound
            );

            let recorded = received.lock().unwrap()[0].clone();
            assert_eq!(
                recorded.lines[0],
                "POST /rest/api/2/issue/TPROJ-6023/worklog HTTP/1.1"
            );
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&recorded.body)
                    .unwrap(),
                serde_json::json!({
                    "started": "2026-02-01T09:00:00+01:00",
                    "timeSpentSeconds": 1500,
                    "comment": "did the thing",
                })
            );
        }

        #[tokio::test]
        async fn the_worklog_floor_is_owned_by_the_module_not_the_caller() {
            let (port, received) = serve(vec![(
                "POST /rest/api/2/issue/TPROJ-6023/worklog",
                vec![Response::json(r#"{"id": 1, "issueId": "2"}"#)],
            )]);
            let c = conn(port);
            for seconds in [5400u64, 60, 59, 0] {
                add_worklog(&c, "TPROJ-6023", &worklog_input(seconds))
                    .await
                    .unwrap();
            }
            let seconds_sent: Vec<u64> = received
                .lock()
                .unwrap()
                .iter()
                .map(|r| {
                    serde_json::from_str::<serde_json::Value>(&r.body).unwrap()
                        ["timeSpentSeconds"]
                        .as_u64()
                        .unwrap()
                })
                .collect();
            assert_eq!(seconds_sent, vec![5400, 60, 60, 60]);
        }

        #[tokio::test]
        async fn update_worklog_puts_the_worklog_id_url_and_maps_a_gone_worklog(
        ) {
            let (port, received) = serve(vec![(
                "PUT /rest/api/2/issue/TPROJ-6023/worklog/377259",
                vec![Response::json("{}"), Response::status(404)],
            )]);
            let c = conn(port);

            update_worklog(&c, "TPROJ-6023", "377259", &worklog_input(1500))
                .await
                .unwrap();
            let recorded = received.lock().unwrap()[0].clone();
            assert_eq!(
                recorded.lines[0],
                "PUT /rest/api/2/issue/TPROJ-6023/worklog/377259 HTTP/1.1"
            );
            // POST and PUT share the payload.
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&recorded.body)
                    .unwrap(),
                serde_json::json!({
                    "started": "2026-02-01T09:00:00+01:00",
                    "timeSpentSeconds": 1500,
                    "comment": "did the thing",
                })
            );

            let err = update_worklog(
                &c,
                "TPROJ-6023",
                "377259",
                &worklog_input(1500),
            )
            .await
            .unwrap_err();
            assert_eq!(err.kind, JiraErrorKind::WorklogNotFound);
            assert_eq!(err.message, "Remote worklog no longer exists");
        }

        #[tokio::test]
        async fn delete_worklog_hits_the_worklog_id_url_and_maps_404() {
            let (port, received) = serve(vec![(
                "DELETE /rest/api/2/issue/TPROJ-6023/worklog/377259",
                vec![Response::status(204), Response::status(404)],
            )]);
            let c = conn(port);

            delete_worklog(&c, "TPROJ-6023", "377259").await.unwrap();
            assert_eq!(
                request_lines(&received)[0],
                "DELETE /rest/api/2/issue/TPROJ-6023/worklog/377259 HTTP/1.1"
            );

            let err = delete_worklog(&c, "TPROJ-6023", "377259")
                .await
                .unwrap_err();
            assert_eq!(err.kind, JiraErrorKind::WorklogNotFound);
            assert_eq!(err.message, "Remote worklog no longer exists");
        }

        #[tokio::test]
        async fn search_issues_sends_the_encoded_jql_and_the_clamped_page() {
            let (port, received) = serve(vec![(
                "GET /rest/api/2/search",
                vec![Response::json(
                    r#"{
                        "startAt": 0,
                        "maxResults": 100,
                        "total": 2,
                        "issues": [
                            {
                                "id": "20004",
                                "key": "TPROJ-6023",
                                "fields": {
                                    "summary": "Scan migration rollout",
                                    "issuetype": {"id": "10002", "name": "Task"},
                                    "status": {"id": "1", "name": "To Do"},
                                    "created": "2026-02-10T08:00:00.000+0100",
                                    "updated": "2026-02-10T09:00:00.000+0100",
                                    "project": {"id": 10000, "key": "TPROJ", "name": "Timer Project"}
                                }
                            },
                            {
                                "id": "20005",
                                "key": "TPROJ-6024",
                                "fields": {"summary": "Nothing else"}
                            }
                        ]
                    }"#,
                )],
            )]);
            let c = conn(port);

            let page = search_issues(&c, 0, 500).await.unwrap();
            assert_eq!(page.total, 2);
            assert_eq!(page.start_at, 0);
            assert_eq!(page.max_results, 100);
            assert_eq!(page.issues.len(), 2);
            let first = &page.issues[0];
            assert_eq!(first.key, "TPROJ-6023");
            assert_eq!(
                first.summary.as_deref(),
                Some("Scan migration rollout")
            );
            assert_eq!(first.status.as_deref(), Some("To Do"));
            assert_eq!(first.issue_type.as_deref(), Some("Task"));
            assert_eq!(
                first.created.as_deref(),
                Some("2026-02-10T08:00:00.000+0100")
            );
            assert_eq!(
                first.updated.as_deref(),
                Some("2026-02-10T09:00:00.000+0100")
            );
            assert_eq!(first.project_key.as_deref(), Some("TPROJ"));
            assert_eq!(first.project_name.as_deref(), Some("Timer Project"));
            // Sparse fields stay null — the UI must tolerate that.
            let second = &page.issues[1];
            assert_eq!(second.key, "TPROJ-6024");
            assert_eq!(second.status, None);
            assert_eq!(second.created, None);
            assert_eq!(second.project_key, None);

            // The JQL and the field list are built in Rust, never by the
            // caller; the page size clamps into [1, 100] before sending.
            let lines = request_lines(&received);
            assert_eq!(
                lines[0],
                "GET /rest/api/2/search?jql=assignee%20%3D%20currentUser()%20ORDER%20BY%20updated%20DESC&fields=created,updated,summary,status,issuetype,project&startAt=0&maxResults=100 HTTP/1.1"
            );
            search_issues(&c, 100, 50).await.unwrap();
            search_issues(&c, 200, 0).await.unwrap();
            let lines = request_lines(&received);
            assert!(lines[1].ends_with("startAt=100&maxResults=50 HTTP/1.1"));
            assert!(lines[2].ends_with("startAt=200&maxResults=1 HTTP/1.1"));
        }

        #[tokio::test]
        async fn list_custom_fields_filters_and_projects_to_the_narrow_shape() {
            let (port, received) = serve(vec![(
                "GET /rest/api/2/field",
                vec![
                    Response::json(
                        r#"[
                            {"id": "summary", "name": "Summary", "custom": false,
                             "schema": {"type": "string", "system": "summary"}},
                            {"id": "customfield_xxxxx", "name": "Booking code", "custom": true,
                             "schema": {"type": "option",
                                        "custom": "com.atlassian.jira.plugin.system.customfieldtypes:select"}},
                            {"id": "customfield_yyyyy", "name": "Labels", "custom": true,
                             "schema": {"type": "array", "items": "string",
                                        "custom": "com.atlassian.jira.plugin.system.customfieldtypes:labels"}},
                            {"id": "customfield_wwwww", "name": "DC select", "custom": true,
                             "fieldType": "option",
                             "customType": "com.atlassian.jira.plugin.system.customfieldtypes:select"},
                            {"id": "customfield_zzzzz", "name": "No schema", "custom": true}
                        ]"#,
                    ),
                    // A response that is not an array is an unexpected response.
                    Response::json(r#"{"no": "array"}"#),
                ],
            )]);
            let c = conn(port);

            let defs = list_custom_fields(&c).await.unwrap();
            assert_eq!(defs, vec![
                CustomFieldDef {
                    id: "customfield_xxxxx".to_string(),
                    name: "Booking code".to_string(),
                    field_type: "option".to_string(),
                    custom_type: Some(
                        "com.atlassian.jira.plugin.system.customfieldtypes:select".to_string()
                    ),
                },
                CustomFieldDef {
                    id: "customfield_yyyyy".to_string(),
                    name: "Labels".to_string(),
                    field_type: "array".to_string(),
                    custom_type: Some(
                        "com.atlassian.jira.plugin.system.customfieldtypes:labels".to_string()
                    ),
                },
                // Data Center's /field carries the type flat (fieldType /
                // customType), not under `schema` — same narrow shape out.
                CustomFieldDef {
                    id: "customfield_wwwww".to_string(),
                    name: "DC select".to_string(),
                    field_type: "option".to_string(),
                    custom_type: Some(
                        "com.atlassian.jira.plugin.system.customfieldtypes:select".to_string()
                    ),
                },
                // A custom field without a schema stays a candidate; its type
                // degrades to "unknown" instead of dropping out.
                CustomFieldDef {
                    id: "customfield_zzzzz".to_string(),
                    name: "No schema".to_string(),
                    field_type: "unknown".to_string(),
                    custom_type: None,
                },
            ]);
            // Non-custom fields never cross the boundary, and the request
            // hits /field itself (no `type=custom` query parameter — the
            // filter lives in Rust).
            assert_eq!(
                request_lines(&received)[0],
                "GET /rest/api/2/field HTTP/1.1"
            );

            assert_eq!(
                list_custom_fields(&c).await.unwrap_err().kind,
                JiraErrorKind::Server
            );
        }

        #[tokio::test]
        async fn discover_field_values_classifies_structurally_and_gates_by_schema(
        ) {
            let (port, received) = serve(vec![(
                "GET /rest/api/2/issue/TPROJ-6023",
                vec![
                    Response::json(
                        r#"{
                            "key": "TPROJ-6023",
                            "names": {
                                "customfield_xxxxx": "Booking code",
                                "customfield_yyyyy": "Labels",
                                "customfield_zzzzz": "Due date",
                                "customfield_wwwww": "Reporter",
                                "customfield_vvvvv": "Empty option",
                                "customfield_uuuuu": "Mixed options",
                                "customfield_ttttt": "Interval"
                            },
                            "schema": {
                                "customfield_xxxxx": {"type": "option", "custom": "com.atlassian.jira.plugin.system.customfieldtypes:select"},
                                "customfield_yyyyy": {"type": "array", "items": "string", "custom": "com.atlassian.jira.plugin.system.customfieldtypes:labels"},
                                "customfield_zzzzz": {"type": "array", "items": "date"},
                                "customfield_wwwww": {"type": "user"},
                                "customfield_vvvvv": {"type": "option"},
                                "customfield_uuuuu": {"type": "array", "items": "option"},
                                "customfield_ttttt": {"type": "array", "items": "any"}
                            },
                            "fields": {
                                "summary": "Scan migration rollout",
                                "customfield_xxxxx": {"id": "10041", "value": "RT-0001", "disabled": false},
                                "customfield_yyyyy": ["alpha", "beta"],
                                "customfield_zzzzz": ["2026-02-10"],
                                "customfield_wwwww": {"displayName": "Doe, Jane"},
                                "customfield_vvvvv": null,
                                "customfield_uuuuu": [{"value": "gamma", "disabled": true}, {"id": "9", "displayName": "no value here"}],
                                "customfield_ttttt": {"from": "2026-02-10", "to": "2026-02-11"}
                            }
                        }"#,
                    ),
                    // A bare object (no fields) is an empty candidate list.
                    Response::json(r#"{"key": "TPROJ-6023"}"#),
                    // A 404 on the issue endpoint is "not found or no access".
                    Response::status(404),
                ],
            )]);
            let c = conn(port);

            let candidates =
                discover_field_values(&c, "TPROJ-6023").await.unwrap();
            // Order is the (deterministic) field-id order — serde_json maps
            // iterate sorted.
            assert_eq!(
                candidates,
                vec![
                    // A `disabled` option keeps its value; an element without a
                    // string `value` is dropped, silently.
                    FieldValueCandidate {
                        field_id: "customfield_uuuuu".to_string(),
                        field_name: Some("Mixed options".to_string()),
                        field_type: Some("array".to_string()),
                        shape: FieldShape::SelectArray,
                        values: vec!["gamma".to_string()],
                    },
                    FieldValueCandidate {
                        field_id: "customfield_xxxxx".to_string(),
                        field_name: Some("Booking code".to_string()),
                        field_type: Some("option".to_string()),
                        shape: FieldShape::Select,
                        values: vec!["RT-0001".to_string()],
                    },
                    FieldValueCandidate {
                        field_id: "customfield_yyyyy".to_string(),
                        field_name: Some("Labels".to_string()),
                        field_type: Some("array".to_string()),
                        shape: FieldShape::SelectArray,
                        values: vec!["alpha".to_string(), "beta".to_string()],
                    },
                ]
            );
            // The gate (date/user) and the structure (null, object without
            // `value`) drop the rest — schema alone never classifies. The
            // request carries ids, names, types and values in one call.
            assert_eq!(
                request_lines(&received)[0],
                "GET /rest/api/2/issue/TPROJ-6023?fields=*all&expand=schema,names HTTP/1.1"
            );

            assert!(discover_field_values(&c, "TPROJ-6023")
                .await
                .unwrap()
                .is_empty());

            let err =
                discover_field_values(&c, "TPROJ-6023").await.unwrap_err();
            assert_eq!(err.kind, JiraErrorKind::IssueNotFound);
            assert_eq!(err.message, "Issue not found or no access");
        }

        #[tokio::test]
        async fn search_page_edge_cases_hold_the_parse_contract() {
            let (port, _received) = serve(vec![(
                "GET /rest/api/2/search",
                vec![
                    // API v3 may report total: -1 (unknown); we must not
                    // surface it.
                    Response::json(
                        r#"{"startAt": 0, "maxResults": 50, "total": -1, "issues": []}"#,
                    ),
                    // An empty result is a zero page.
                    Response::json(
                        r#"{"startAt": 0, "maxResults": 100, "total": 0, "issues": []}"#,
                    ),
                    // issues defaults to empty, so a bare object is a zero page.
                    Response::json(r#"{"noIssuesHere": true}"#),
                    // A structurally wrong response is a Server error.
                    Response::json("\"just a string\""),
                ],
            )]);
            let c = conn(port);

            let page = search_issues(&c, 0, 50).await.unwrap();
            assert_eq!(page.total, 0);
            assert_eq!(page.max_results, 50);

            let page = search_issues(&c, 0, 100).await.unwrap();
            assert_eq!(page.total, 0);
            assert!(page.issues.is_empty());

            let page = search_issues(&c, 0, 100).await.unwrap();
            assert_eq!(page.total, 0);
            assert!(page.issues.is_empty());

            assert_eq!(
                search_issues(&c, 0, 100).await.unwrap_err().kind,
                JiraErrorKind::Server
            );
        }

        #[tokio::test]
        async fn get_avatar_returns_the_data_url_of_the_profile_avatar() {
            let (port, received) = serve(vec![
                (
                    "GET /rest/api/2/myself",
                    // DC query shape with a relative URL: both the id
                    // parsing and the base-joining are exercised by the
                    // fetch that follows. A failed /avatar listing is not
                    // fatal — the direct URL still works.
                    vec![Response::json(
                        r#"{"name": "jdoe", "avatarUrls": {"48x48": "/secure/useravatar?size=x48&id=1"}}"#,
                    )],
                ),
                (
                    "GET /secure/useravatar",
                    vec![Response::new(200, "image/png", &PNG)],
                ),
            ]);

            assert_eq!(
                get_avatar(&conn(port)).await.unwrap().as_deref(),
                Some(PNG_DATA_URL)
            );

            let lines = received.lock().unwrap();
            assert_eq!(
                lines[2].lines[0],
                "GET /secure/useravatar?size=x48&id=1 HTTP/1.1"
            );
            assert!(
                lines.iter().all(|r| has_authorization(&r.lines)),
                "the PAT must ride on every avatar fetch"
            );
        }

        #[tokio::test]
        async fn get_avatar_falls_back_to_the_matching_avatar_list_entry() {
            let (port, received) = serve(vec![
                (
                    "GET /rest/api/2/myself",
                    // Cloud query shape: avatarId must win over a plain id.
                    vec![Response::json(
                        r#"{"name": "jdoe", "avatarUrls": {"48x48": "/secure/useravatar?ownerId=JIRAUSER12345&avatarId=42"}}"#,
                    )],
                ),
                (
                    "GET /rest/api/2/avatar",
                    vec![
                        // The 48px thumbnail wins over the plain avatar link.
                        Response::json(
                            r#"[
                                { "id": 7, "links": { "avatar": "/avatars/images/7" } },
                                { "id": 42, "links": { "avatar": "/avatars/images/42", "thumbnails": { "16": "/avatars/thumbnails/42/16", "48": "/avatars/thumbnails/42/48" } } },
                                { "id": 43, "links": { "avatar": "/avatars/images/43" } }
                            ]"#,
                        ),
                        // An entry with only the avatar link falls back to it.
                        Response::json(
                            r#"[{ "id": 42, "links": { "avatar": "/avatars/images/42" } }]"#,
                        ),
                        // A matching entry without links contributes nothing.
                        Response::json(r#"[{ "id": 42 }]"#),
                    ],
                ),
                ("GET /secure/useravatar", vec![Response::status(404)]),
                (
                    "GET /avatars/thumbnails/42/48",
                    vec![Response::new(200, "image/jpeg", &[0xFF, 0xD8, 0xFF])],
                ),
                (
                    "GET /avatars/images/42",
                    vec![Response::new(200, "image/png", &PNG)],
                ),
            ]);
            let c = conn(port);

            // Run 1: the profile URL fails; the matching entry's 48px
            // thumbnail is fetched instead.
            assert!(get_avatar(&c)
                .await
                .unwrap()
                .unwrap()
                .starts_with("data:image/jpeg;base64,"));
            // Run 2: no thumbnail on the entry — the avatar link is used.
            assert_eq!(
                get_avatar(&c).await.unwrap().as_deref(),
                Some(PNG_DATA_URL)
            );
            // Run 3: nothing but the (404ing) profile URL to try — a 404 on
            // the connection endpoints is an unexpected response.
            assert_eq!(
                get_avatar(&c).await.unwrap_err().kind,
                JiraErrorKind::Server
            );

            let lines = request_lines(&received);
            assert!(lines.contains(&"GET /secure/useravatar?ownerId=JIRAUSER12345&avatarId=42 HTTP/1.1".to_string()));
            assert!(lines.contains(
                &"GET /avatars/thumbnails/42/48 HTTP/1.1".to_string()
            ));
            assert!(
                lines.contains(&"GET /avatars/images/42 HTTP/1.1".to_string())
            );
        }

        #[tokio::test]
        async fn get_avatar_rejects_a_non_image_success() {
            let (port, _received) = serve(vec![
                (
                    "GET /rest/api/2/myself",
                    vec![Response::json(
                        r#"{"name": "jdoe", "avatarUrls": {"48x48": "/secure/useravatar?size=x48&id=1"}}"#,
                    )],
                ),
                // A login/portal page standing in for the avatar must not be
                // rendered.
                (
                    "GET /secure/useravatar",
                    vec![Response::new(
                        200,
                        "text/html; charset=utf-8",
                        b"<html></html>",
                    )],
                ),
            ]);
            assert_eq!(
                get_avatar(&conn(port)).await.unwrap_err().kind,
                JiraErrorKind::Server
            );
        }

        #[tokio::test]
        async fn get_avatar_without_an_avatar_returns_none() {
            let (port, _received) = serve(vec![(
                "GET /rest/api/2/myself",
                vec![Response::json(r#"{"name": "U", "displayName": "U"}"#)],
            )]);
            assert_eq!(get_avatar(&conn(port)).await.unwrap(), None);
        }
    }
}
