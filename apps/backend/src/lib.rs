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

    fn json_value_to_sqlite(v: &serde_json::Value) -> Result<rusqlite::types::Value, String> {
        use rusqlite::types::Value as Sql;
        match v {
            serde_json::Value::Null => Ok(Sql::Null),
            serde_json::Value::Bool(b) => Ok(Sql::Integer(i64::from(*b))),
            serde_json::Value::Number(n) => {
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
            }
            serde_json::Value::String(s) => Ok(Sql::Text(s.clone())),
            _ => Err("sqlite parameters must be scalar (null/bool/number/string)".to_string()),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::json_value_to_sqlite;

        #[test]
        fn integers_within_i64_map_to_integer() {
            assert_eq!(
                json_value_to_sqlite(&serde_json::Value::from(i64::MAX)).unwrap(),
                rusqlite::types::Value::Integer(i64::MAX)
            );
            assert_eq!(
                json_value_to_sqlite(&serde_json::Value::from(i64::MIN)).unwrap(),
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
            let err =
                json_value_to_sqlite(&serde_json::Value::from(9223372036854775808u64))
                    .unwrap_err();
            assert!(
                err.contains("9223372036854775808"),
                "message must name the value: {err}"
            );
            let err =
                json_value_to_sqlite(&serde_json::Value::from(u64::MAX)).unwrap_err();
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
                json_value_to_sqlite(&serde_json::Value::from(1e300f64)).unwrap(),
                rusqlite::types::Value::Real(1e300)
            );
            assert_eq!(
                json_value_to_sqlite(&serde_json::Value::from(1e-10f64)).unwrap(),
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
    ];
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
    use serde::{Deserialize, Serialize};
    use std::sync::OnceLock;
    use std::time::Duration;

    pub const PAT_USER: &str = "jira.pat";

    /// The instance does not serve API v3 (`/rest/api/3` is empty/404 there);
    /// v2 is the live, verified endpoint for `/myself` and issue resources.
    pub const API_VERSION: &str = "2";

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
        let entry = keyring::Entry::new(service, PAT_USER).map_err(|_| keychain_error("save"))?;
        entry.set_password(pat).map_err(|_| keychain_error("save"))
    }

    /// Connection state plus last four characters of the stored PAT, if any.
    pub fn pat_status(service: &str) -> Result<PatStatus, String> {
        let entry = keyring::Entry::new(service, PAT_USER).map_err(|_| keychain_error("status"))?;
        match entry.get_password() {
            Ok(pat) => {
                let last4: String = pat.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
                Ok(PatStatus {
                    connected: true,
                    last4: Some(last4),
                })
            }
            Err(e) if is_missing(&e) => Ok(PatStatus {
                connected: false,
                last4: None,
            }),
            Err(_) => Err(keychain_error("status")),
        }
    }

    /// Removes the keychain entry; a missing entry is not an error.
    pub fn delete_pat(service: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(service, PAT_USER).map_err(|_| keychain_error("delete"))?;
        match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(e) if is_missing(&e) => Ok(()),
            Err(_) => Err(keychain_error("delete")),
        }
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
                401 => JiraErrorKind::InvalidPat,
                403 => JiraErrorKind::Forbidden,
                404 => match endpoint {
                    Endpoint::Issue => JiraErrorKind::IssueNotFound,
                    Endpoint::Worklog => JiraErrorKind::WorklogNotFound,
                    Endpoint::Connection => JiraErrorKind::Server,
                },
                _ => JiraErrorKind::Server,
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
    pub fn normalize_base(base: &str) -> Result<String, JiraError> {
        let base = base.trim();
        if !base.starts_with("https://") {
            return Err(JiraError::new(JiraErrorKind::BadBase));
        }
        Ok(base.trim_end_matches('/').to_string())
    }

    /// A resolved Jira connection: the keychain service (app bundle id) and
    /// the instance base, normalized once at construction. Every command
    /// builds one instead of repeating the config pair per call.
    pub struct Connection<'a> {
        service: &'a str,
        base: String,
    }

    impl<'a> Connection<'a> {
        /// Resolve the base (rejecting a non-`https` one) so no request can
        /// run — or the PAT be read — for an unvalidated host.
        pub fn new(service: &'a str, base: &str) -> Result<Connection<'a>, JiraError> {
            Ok(Connection {
                service,
                base: normalize_base(base)?,
            })
        }

        pub fn base(&self) -> &str {
            &self.base
        }

        /// The stored PAT. The token never leaves this module except as an
        /// `Authorization: Bearer` header.
        fn pat(&self) -> Result<String, JiraError> {
            read_pat(self.service)
        }
    }

    /// The stored PAT, or a structured error distinguishing "none stored"
    /// from a keychain failure. The token itself never leaves this module
    /// except as an `Authorization: Bearer` header.
    fn read_pat(service: &str) -> Result<String, JiraError> {
        let entry =
            keyring::Entry::new(service, PAT_USER).map_err(|_| JiraError::new(JiraErrorKind::Keychain))?;
        match entry.get_password() {
            Ok(pat) => Ok(pat),
            Err(e) if is_missing(&e) => Err(JiraError::new(JiraErrorKind::NoPat)),
            Err(_) => Err(JiraError::new(JiraErrorKind::Keychain)),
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
        format!("{base}/rest/api/{API_VERSION}/issue/{key}/worklog/{worklog_id}")
    }

    /// GET with Bearer PAT; `Ok(value)` on 2xx, `Err(JiraError)` mapped from
    /// the status code otherwise. Never inspects or reports the body of a
    /// failed response.
    async fn get_json(client: &reqwest::Client, url: &str, pat: &str, endpoint: Endpoint) -> Result<serde_json::Value, JiraError> {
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

    /// Parse the `/myself` response (pure — testable without network).
    pub fn parse_myself(value: &serde_json::Value) -> Result<JiraUser, JiraError> {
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
        let m: Myself =
            serde_json::from_value(value.clone()).map_err(|_| JiraError::new(JiraErrorKind::Server))?;
        let avatar_url = m
            .avatar_urls
            .as_ref()
            .and_then(|a| a.get("48x48"))
            .cloned();
        Ok(JiraUser {
            name: m.name,
            display_name: m.display_name,
            email: m.email,
            time_zone: m.time_zone,
            avatar_url,
        })
    }

    /// Parse the `/issue/{key}` response into its UI summary (pure).
    pub fn parse_issue(value: &serde_json::Value) -> Result<IssueSummary, JiraError> {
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
        let i: Issue =
            serde_json::from_value(value.clone()).map_err(|_| JiraError::new(JiraErrorKind::Server))?;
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
    pub async fn test_connection(conn: &Connection<'_>) -> Result<JiraUser, JiraError> {
        let pat = conn.pat()?;
        let url = format!("{}/rest/api/{API_VERSION}/myself", conn.base());
        let value = get_json(client(), &url, &pat, Endpoint::Connection).await?;
        parse_myself(&value)
    }

    /// `jira_validate_issue`: GET `/issue/{key}`; 200 = accessible (sub-tasks
    /// included), 404 → IssueNotFound. PAT read from the keychain in Rust.
    pub async fn validate_issue(conn: &Connection<'_>, key: &str) -> Result<IssueSummary, JiraError> {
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
    pub const JQL_ASSIGNED: &str = "assignee = currentUser() ORDER BY updated DESC";

    /// The fields the suggestions need — nothing else is requested.
    const SEARCH_FIELDS: &str = "created,updated,summary,status,issuetype,project";

    /// The server-side cap for `maxResults` on `/search` (Cloud and DC); we
    /// clamp before sending instead of trusting the server.
    pub const MAX_SEARCH_RESULTS: u32 = 100;

    /// Clamp a requested page size into `[1, MAX_SEARCH_RESULTS]` (pure).
    pub fn cap_max_results(max_results: u32) -> u32 {
        max_results.clamp(1, MAX_SEARCH_RESULTS)
    }

    /// Percent-encode the characters JQL needs in a query string
    /// (space, `=`); JQL's parentheses are legal in queries (pure).
    pub fn encode_query(value: &str) -> String {
        let mut out = String::with_capacity(value.len());
        for c in value.chars() {
            match c {
                ' ' => out.push_str("%20"),
                '=' => out.push_str("%3D"),
                _ => out.push(c),
            }
        }
        out
    }

    /// Full `/search` URL for the assigned-issues page (pure — testable
    /// without network).
    pub fn search_url(base: &str, start_at: u32, max_results: u32) -> String {
        format!(
            "{base}/rest/api/{API_VERSION}/search?jql={}&fields={}&startAt={start_at}&maxResults={max_results}",
            encode_query(JQL_ASSIGNED),
            SEARCH_FIELDS,
        )
    }

    /// Parse one `/search` page (pure — testable without network). v3 can
    /// report `total: -1` (unknown) — clamp negatives to 0.
    pub fn parse_search_page(value: &serde_json::Value) -> Result<SearchPage, JiraError> {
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
        let page: RawPage =
            serde_json::from_value(value.clone()).map_err(|_| JiraError::new(JiraErrorKind::Server))?;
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
                    project_key: fields.project.as_ref().and_then(|p| p.key.clone()),
                    project_name: fields.project.as_ref().and_then(|p| p.name.clone()),
                }
            })
            .collect();
        Ok(SearchPage {
            total: page.total.unwrap_or(0).max(0) as u64,
            start_at: page.start_at.unwrap_or(0) as u32,
            max_results: page.max_results.unwrap_or(MAX_SEARCH_RESULTS as u64) as u32,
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
        let url = search_url(conn.base(), start_at, cap_max_results(max_results));
        let value = get_json(client(), &url, &pat, Endpoint::Connection).await?;
        parse_search_page(&value)
    }
    /// POST with Bearer PAT; `Ok(value)` on 2xx, `Err(JiraError)` mapped from
    /// the status code otherwise. Never inspects or reports the body of a
    /// failed response (no server payload, no token material).
    async fn post_json(client: &reqwest::Client, url: &str, pat: &str, body: &serde_json::Value) -> Result<serde_json::Value, JiraError> {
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
    async fn put_json(client: &reqwest::Client, url: &str, pat: &str, body: &serde_json::Value) -> Result<serde_json::Value, JiraError> {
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
    async fn delete_request(client: &reqwest::Client, url: &str, pat: &str) -> Result<(), JiraError> {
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
    /// Parse the created-worklog response into its stored ids (pure — testable
    /// without network). The POST body shape is verified against the live
    /// instance (design §2): `{"id": 377259, "issueId": 20013, ...}`.
    pub fn parse_worklog(value: &serde_json::Value) -> Result<WorklogResult, JiraError> {
        let id = value
            .get("id")
            .and_then(|v| match v {
                serde_json::Value::String(s) => Some(s.clone()),
                serde_json::Value::Number(n) => Some(n.to_string()),
                _ => None,
            })
            .ok_or_else(|| JiraError::new(JiraErrorKind::Server))?;
        let issue_id = value
            .get("issueId")
            .and_then(|v| match v {
                serde_json::Value::String(s) => Some(s.clone()),
                serde_json::Value::Number(n) => Some(n.to_string()),
                _ => None,
            })
            .unwrap_or_default();
        Ok(WorklogResult {
            worklog_id: id,
            issue_id,
        })
    }
    /// The worklog crossing the IPC seam as one value (`WorklogInput` on the
    /// wire); the module owns its protocol rule, not the caller.
    #[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct WorklogInput {
        pub started: String,
        pub time_spent_seconds: u64,
        pub comment: String,
    }

    /// Jira stores worklogs in whole minutes and rejects a sub-minute
    /// duration — the protocol rule lives where the payload is built, so no
    /// caller can send an illegal worklog.
    pub const MIN_WORKLOG_SECONDS: u64 = 60;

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
    pub fn avatar_id(url: &str) -> Option<String> {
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
    pub fn is_image_mime(mime: &str) -> bool {
        mime.starts_with("image/")
    }

    /// Data URL for the webview `<img>` (CSP `img-src` already allows `data:`).
    pub fn image_data_url(mime: &str, bytes: &[u8]) -> String {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        format!("data:{mime};base64,{}", STANDARD.encode(bytes))
    }

    /// Join an avatar link to the base when it is relative (the `/avatar`
    /// list returns paths like `/avatars/thumbnails/42/48`); absolute URLs
    /// pass through. Pure.
    pub fn resolve_avatar_url(base: &str, url: &str) -> String {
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
    pub fn avatar_entry_url(entry: &serde_json::Value) -> Option<String> {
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
    pub fn avatar_candidates(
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
            for entry in avatar_list.and_then(|l| l.as_array()).into_iter().flatten() {
                let entry_id = entry.get("id").and_then(|v| v.as_i64()).map(|n| n.to_string());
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
    async fn get_image(client: &reqwest::Client, url: &str, pat: &str) -> Result<String, JiraError> {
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
    pub async fn get_avatar(conn: &Connection<'_>) -> Result<Option<String>, JiraError> {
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
                Ok(url) => return Ok(Some(url)),
                Err(err) => last_err = Some(err),
            }
        }
        Err(last_err.unwrap_or_else(|| JiraError::new(JiraErrorKind::Server)))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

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

        mod redirect {
            use super::*;
            use std::collections::HashMap;
            use std::io::{Read, Write};
            use std::net::{TcpListener, TcpStream};
            use std::sync::{Arc, Mutex};
            use std::thread;

            /// Request lines (request line first) of each connection, in
            /// arrival order.
            type Received = Arc<Mutex<Vec<Vec<String>>>>;

            /// Stub server on an ephemeral 127.0.0.1 port: answers 302 with
            /// the configured `Location` for paths in `redirects`, 200
            /// otherwise, and records every request.
            fn serve(redirects: HashMap<String, String>, received: Received) -> u16 {
                let redirects = Arc::new(redirects);
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let port = listener.local_addr().unwrap().port();
                thread::spawn(move || {
                    for result in listener.incoming() {
                        let Ok(stream) = result else { continue };
                        let redirects = Arc::clone(&redirects);
                        let received = Arc::clone(&received);
                        thread::spawn(move || handle_conn(stream, &received, &redirects));
                    }
                });
                port
            }

            fn handle_conn(
                mut stream: TcpStream,
                received: &Received,
                redirects: &HashMap<String, String>,
            ) {
                let mut data = Vec::new();
                let mut buf = [0u8; 8192];
                loop {
                    let n = match stream.read(&mut buf) {
                        Ok(n) if n > 0 => n,
                        _ => return,
                    };
                    data.extend_from_slice(&buf[..n]);
                    if data.windows(4).any(|w| w == b"\r\n\r\n") {
                        break;
                    }
                }
                let mut lines: Vec<String> = String::from_utf8_lossy(&data)
                    .lines()
                    .map(str::to_owned)
                    .collect();
                while lines.last().is_some_and(|l| l.is_empty()) {
                    lines.pop();
                }
                let path = lines
                    .first()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("");
                let response = match redirects.get(path) {
                    Some(location) => format!(
                        "HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    ),
                    None => "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string(),
                };
                received.lock().unwrap().push(lines);
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
            }

            fn headers_for(received: &Received, path: &str) -> Vec<String> {
                received
                    .lock()
                    .unwrap()
                    .iter()
                    .find(|lines| lines.first().is_some_and(|l| l.contains(path)))
                    .cloned()
                    .unwrap_or_default()
            }

            fn has_authorization(lines: &[String]) -> bool {
                lines
                    .iter()
                    .any(|l| l.to_ascii_lowercase().starts_with("authorization:"))
            }

            #[tokio::test]
            async fn cross_origin_redirect_drops_the_pat() {
                // The redirect target sits on a *different port*: to reqwest a
                // host or port change is a new origin.
                let target_received: Received = Arc::new(Mutex::new(Vec::new()));
                let target_port = serve(HashMap::new(), target_received.clone());

                let mut redirects = HashMap::new();
                redirects.insert(
                    "/start".to_string(),
                    format!("http://127.0.0.1:{target_port}/target"),
                );
                let start_received: Received = Arc::new(Mutex::new(Vec::new()));
                let start_port = serve(redirects, start_received.clone());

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
                    !has_authorization(&headers_for(&target_received, "/target")),
                    "the PAT must NOT be forwarded across an origin change"
                );
            }

            #[tokio::test]
            async fn same_origin_redirect_keeps_the_pat() {
                // The inverse pin: a path rewrite on the same host+port keeps
                // the header. Data Center installs behind a same-host reverse
                // proxy typically work through such rewrites, so an
                // over-stripping regression must fail here too.
                let mut redirects = HashMap::new();
                redirects.insert("/start".to_string(), "/target".to_string());
                let received: Received = Arc::new(Mutex::new(Vec::new()));
                let port = serve(redirects, received.clone());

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

        mod content_type {
            use super::*;
            use std::io::{Read, Write};
            use std::net::TcpListener;
            use std::thread;

            /// Stub server on an ephemeral 127.0.0.1 port that answers every
            /// request with the fixed `response` (status line + headers + body).
            fn serve_fixed(response: &str) -> u16 {
                let response = response.to_string();
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let port = listener.local_addr().unwrap().port();
                thread::spawn(move || {
                    for result in listener.incoming() {
                        let Ok(mut stream) = result else { continue };
                        let mut data = Vec::new();
                        let mut buf = [0u8; 8192];
                        loop {
                            let n = match stream.read(&mut buf) {
                                Ok(n) if n > 0 => n,
                                _ => break,
                            };
                            data.extend_from_slice(&buf[..n]);
                            if data.windows(4).any(|w| w == b"\r\n\r\n") {
                                break;
                            }
                        }
                        let _ = stream.write_all(response.as_bytes());
                        let _ = stream.flush();
                    }
                });
                port
            }

            /// The SSO-redirect case: a 200 that is HTML (the login/portal
            /// page) instead of JSON must surface as SessionExpired, not the
            /// generic Server error.
            #[tokio::test]
            async fn non_json_2xx_maps_to_session_expired() {
                let port = serve_fixed(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: 14\r\nConnection: close\r\n\r\n<html></html>",
                );
                let err = get_json(
                    client(),
                    &format!("http://127.0.0.1:{port}/rest/api/2/search"),
                    "test-pat",
                    Endpoint::Connection,
                )
                .await
                .unwrap_err();
                assert_eq!(err.kind, JiraErrorKind::SessionExpired);
            }

            /// The happy path: a 200 with application/json still parses.
            #[tokio::test]
            async fn json_2xx_parses() {
                let body = r#"{"total":0,"startAt":0,"maxResults":100,"issues":[]}"#;
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=UTF-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let port = serve_fixed(&response);
                let value = get_json(
                    client(),
                    &format!("http://127.0.0.1:{port}/rest/api/2/search"),
                    "test-pat",
                    Endpoint::Connection,
                )
                .await
                .expect("a JSON 2xx must parse");
                assert_eq!(value["total"], 0);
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
            for bad in ["http://jira.example.com", "jira.example.com", "", "   ", "https:", "ftp://x"] {
                let err = normalize_base(bad).unwrap_err();
                assert_eq!(err.kind, JiraErrorKind::BadBase, "bad base: {bad:?}");
            }
        }

        #[test]
        fn connection_resolves_the_base_once_and_keeps_the_service() {
            let conn = Connection::new("com.localtimer.app", "  https://x.atlassian.net//  ").unwrap();
            assert_eq!(conn.service, "com.localtimer.app");
            assert_eq!(conn.base(), "https://x.atlassian.net");
        }

        #[test]
        fn connection_rejects_a_non_https_base_before_any_keychain_read() {
            // A rejected base never becomes a Connection, so no PAT can be
            // read (or sent) for it.
            let err = Connection::new("com.localtimer.app", "http://jira.example.com")
                .err()
                .expect("a non-https base must not build a connection");
            assert_eq!(err.kind, JiraErrorKind::BadBase);
        }

        #[test]
        fn add_and_update_send_the_same_worklog_payload() {
            let body = worklog_body(&WorklogInput {
                started: "2026-02-01T09:00:00+01:00".to_string(),
                time_spent_seconds: 1500,
                comment: "did the thing".to_string(),
            });
            assert_eq!(
                body,
                serde_json::json!({
                    "started": "2026-02-01T09:00:00+01:00",
                    "timeSpentSeconds": 1500,
                    "comment": "did the thing",
                })
            );
        }

        #[test]
        fn the_worklog_floor_is_owned_here_not_by_the_caller() {
            let seconds = |n: u64| worklog_body(&WorklogInput {
                started: "2026-02-01T09:00:00+01:00".to_string(),
                time_spent_seconds: n,
                comment: String::new(),
            })["timeSpentSeconds"]
                .as_u64()
                .unwrap();
            assert_eq!(seconds(5400), 5400);
            assert_eq!(seconds(60), 60);
            assert_eq!(seconds(59), 60);
            assert_eq!(seconds(0), 60);
        }

        #[test]
        fn status_mapping_follows_the_design_error_table() {
            assert_eq!(JiraError::from_status(401, Endpoint::Issue).kind, JiraErrorKind::InvalidPat);
            assert_eq!(JiraError::from_status(401, Endpoint::Connection).kind, JiraErrorKind::InvalidPat);
            assert_eq!(JiraError::from_status(403, Endpoint::Issue).kind, JiraErrorKind::Forbidden);
            assert_eq!(JiraError::from_status(403, Endpoint::Connection).kind, JiraErrorKind::Forbidden);
            // 404 means "issue not found or no access" only on the issue endpoint.
            assert_eq!(JiraError::from_status(404, Endpoint::Issue).kind, JiraErrorKind::IssueNotFound);
            // A 404 on a stored worklog is a different error (ticket 04).
            assert_eq!(JiraError::from_status(404, Endpoint::Worklog).kind, JiraErrorKind::WorklogNotFound);
            // 404s on the connection endpoints are just unexpected responses.
            assert_eq!(JiraError::from_status(404, Endpoint::Connection).kind, JiraErrorKind::Server);
            assert_eq!(JiraError::from_status(500, Endpoint::Issue).kind, JiraErrorKind::Server);
            assert_eq!(JiraError::from_status(503, Endpoint::Connection).kind, JiraErrorKind::Server);
        }

        #[test]
        fn worklog_urls_join_issue_and_worklog_id() {
            let base = "https://jira.example.com";
            assert_eq!(
                worklog_url(base, "TPROJ-6023"),
                "https://jira.example.com/rest/api/2/issue/TPROJ-6023/worklog"
            );
            assert_eq!(
                worklog_id_url(base, "TPROJ-6023", "377259"),
                "https://jira.example.com/rest/api/2/issue/TPROJ-6023/worklog/377259"
            );
        }

        #[test]
        fn error_messages_are_static_per_kind() {
            let e = JiraError::new(JiraErrorKind::InvalidPat);
            assert_eq!(e.message, "Invalid or expired PAT");
            let e = JiraError::new(JiraErrorKind::Network);
            assert_eq!(e.message, "No connection");
            let e = JiraError::new(JiraErrorKind::IssueNotFound);
            assert_eq!(e.message, "Issue not found or no access");
            let e = JiraError::new(JiraErrorKind::WorklogNotFound);
            assert_eq!(e.message, "Remote worklog no longer exists");
            // Display must never carry token material — kind + static message only.
            let e = JiraError::new(JiraErrorKind::InvalidPat);
            let shown = format!("{e}");
            assert!(!shown.contains("Bearer"));
            assert!(shown.contains("InvalidPat"));
        }

        #[test]
        fn parses_myself_from_the_live_instance_shape() {
            let value: serde_json::Value = serde_json::from_str(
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
            )
            .unwrap();
            let user = parse_myself(&value).unwrap();
            assert_eq!(user.name.as_deref(), Some("jdoe"));
            assert_eq!(user.display_name.as_deref(), Some("Doe, Jane"));
            assert_eq!(user.email.as_deref(), Some("jane.doe@example.com"));
            assert_eq!(user.time_zone.as_deref(), Some("Europe/Berlin"));
            assert_eq!(
                user.avatar_url.as_deref(),
                Some("https://jira.example.com/secure/useravatar?size=x48&id=1")
            );
        }

        #[test]
        fn parses_myself_without_avatars() {
            let value: serde_json::Value =
                serde_json::from_str(r#"{"name": "U", "displayName": "U"}"#).unwrap();
            let user = parse_myself(&value).unwrap();
            assert_eq!(user.avatar_url, None);
            assert_eq!(user.email, None);
        }

        #[test]
        fn parses_issue_summary_from_the_live_instance_shape() {
            let value: serde_json::Value = serde_json::from_str(
                r#"{
                    "id": "20004",
                    "key": "TPROJ-6023",
                    "fields": {
                        "summary": "Scan migration rollout",
                        "issuetype": {"id": "10002", "name": "Task", "subtask": false},
                        "status": {"id": "1", "name": "To Do"}
                    }
                }"#,
            )
            .unwrap();
            let issue = parse_issue(&value).unwrap();
            assert_eq!(issue.key, "TPROJ-6023");
            assert_eq!(issue.summary.as_deref(), Some("Scan migration rollout"));
            assert_eq!(issue.issue_type.as_deref(), Some("Task"));
            assert_eq!(issue.status.as_deref(), Some("To Do"));
        }

        #[test]
        fn parses_worklog_ids_from_the_live_instance_shape() {
            // The verified POST /issue/TPROJ-6023/worklog response (design §2).
            let value: serde_json::Value = serde_json::from_str(
                r#"{"id": 377259, "issueId": "20013", "timeSpentSeconds": 60, "started": "2026-02-10T09:00:00.000+0100"}"#,
            )
            .unwrap();
            let w = parse_worklog(&value).unwrap();
            assert_eq!(w.worklog_id, "377259");
            assert_eq!(w.issue_id, "20013");
        }

        #[test]
        fn parses_worklog_ids_when_the_instance_returns_them_as_strings() {
            // Some DC builds serialize both ids as strings; both must land stored.
            let value: serde_json::Value =
                serde_json::json!({"id": "4001", "issueId": "20013"});
            let w = parse_worklog(&value).unwrap();
            assert_eq!(w.worklog_id, "4001");
            assert_eq!(w.issue_id, "20013");
        }

        #[test]
        fn worklog_without_an_id_maps_to_a_server_error() {
            let v: serde_json::Value = serde_json::json!({"comment": "x"});
            assert_eq!(parse_worklog(&v).unwrap_err().kind, JiraErrorKind::Server);
        }

        #[test]
        fn resolve_avatar_url_joins_relative_paths_only() {
            let base = "https://jira.example.com";
            assert_eq!(
                resolve_avatar_url(base, "/avatars/thumbnails/42/48"),
                "https://jira.example.com/avatars/thumbnails/42/48"
            );
            // relative without a leading slash still joins cleanly
            assert_eq!(
                resolve_avatar_url(base, "avatars/images/42"),
                "https://jira.example.com/avatars/images/42"
            );
            assert_eq!(
                resolve_avatar_url(base, "https://other.example/img.png"),
                "https://other.example/img.png"
            );
        }

        #[test]
        fn unparseable_responses_map_to_server_errors() {
            let v: serde_json::Value = serde_json::json!({"noKeyHere": true});
            assert_eq!(parse_issue(&v).unwrap_err().kind, JiraErrorKind::Server);
            let v: serde_json::Value = serde_json::json!("just a string");
            assert_eq!(parse_myself(&v).unwrap_err().kind, JiraErrorKind::Server);
        }

        #[test]
        fn avatar_id_parses_both_query_shapes() {
            // Cloud shape
            assert_eq!(
                avatar_id("https://jira.example.com/secure/useravatar?ownerId=JIRAUSER12345&avatarId=42"),
                Some("42".to_string())
            );
            // DC shape (plain id=)
            assert_eq!(
                avatar_id("https://jira.example.com/secure/useravatar?size=x48&id=1"),
                Some("1".to_string())
            );
            // avatarId wins when both are present
            assert_eq!(
                avatar_id("https://x/secure/useravatar?size=x48&id=7&avatarId=42"),
                Some("42".to_string())
            );
            assert_eq!(avatar_id("https://x/secure/useravatar?size=x48"), None);
            assert_eq!(avatar_id("https://x/secure/useravatar"), None);
        }

        #[test]
        fn image_mime_check_and_data_url() {
            assert!(is_image_mime("image/png"));
            assert!(is_image_mime("image/jpeg"));
            assert!(is_image_mime("image/svg+xml"));
            assert!(!is_image_mime("text/html"));
            assert!(!is_image_mime(""));
            // PNG header bytes → the well-known base64 prefix
            let png_header: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
            assert_eq!(image_data_url("image/png", &png_header), "data:image/png;base64,iVBORw0KGgo=");
        }

        #[test]
        fn avatar_entry_url_prefers_the_48_thumbnail() {
            let entry: serde_json::Value = serde_json::json!({
                "id": 12345,
                "links": {
                    "avatar": "/avatars/images/12345",
                    "thumbnails": { "16": "/avatars/thumbnails/12345/16", "48": "/avatars/thumbnails/12345/48" }
                }
            });
            assert_eq!(avatar_entry_url(&entry).as_deref(), Some("/avatars/thumbnails/12345/48"));
            let entry: serde_json::Value = serde_json::json!({
                "id": 12345,
                "links": { "avatar": "/avatars/images/12345" }
            });
            assert_eq!(avatar_entry_url(&entry).as_deref(), Some("/avatars/images/12345"));
            let entry: serde_json::Value = serde_json::json!({ "id": 12345 });
            assert_eq!(avatar_entry_url(&entry), None);
        }

        #[test]
        fn avatar_candidates_order_and_matching() {
            let myself: serde_json::Value = serde_json::json!({
                "avatarUrls": { "48x48": "https://j/secure/useravatar?ownerId=J1&avatarId=42" }
            });
            let list: serde_json::Value = serde_json::json!([
                { "id": 7, "links": { "avatar": "/avatars/images/7" } },
                { "id": 42, "links": { "avatar": "/avatars/images/42", "thumbnails": { "48": "/avatars/thumbnails/42/48" } } },
                { "id": 43, "links": { "avatar": "/avatars/images/43" } }
            ]);
            assert_eq!(
                avatar_candidates(&myself, Some(&list)),
                vec![
                    "https://j/secure/useravatar?ownerId=J1&avatarId=42",
                    "/avatars/thumbnails/42/48"
                ]
            );
            // No matching entry (or no list) → only the direct URL.
            assert_eq!(
                avatar_candidates(&myself, Some(&serde_json::json!([{ "id": 1 }]))),
                vec!["https://j/secure/useravatar?ownerId=J1&avatarId=42"]
            );
            assert_eq!(
                avatar_candidates(&myself, None),
                vec!["https://j/secure/useravatar?ownerId=J1&avatarId=42"]
            );
            // No avatar on the profile → no candidates at all.
            assert_eq!(avatar_candidates(&serde_json::json!({"name": "U"}), Some(&list)), Vec::<String>::new());
        }

        #[test]
        fn search_url_encodes_the_jql_and_joins_the_fields() {
            let url = search_url(
                "https://jira.example.com",
                0,
                100,
            );
            assert_eq!(
                url,
                "https://jira.example.com/rest/api/2/search?jql=assignee%20%3D%20currentUser()%20ORDER%20BY%20updated%20DESC&fields=created,updated,summary,status,issuetype,project&startAt=0&maxResults=100"
            );
            let url = search_url("https://jira.example.com", 100, 50);
            assert!(url.ends_with("startAt=100&maxResults=50"));
        }

        #[test]
        fn cap_max_results_clamps_to_the_server_limit() {
            assert_eq!(cap_max_results(0), 1);
            assert_eq!(cap_max_results(50), 50);
            assert_eq!(cap_max_results(100), 100);
            assert_eq!(cap_max_results(500), 100);
        }

        #[test]
        fn encodes_the_characters_jql_needs() {
            assert_eq!(encode_query(JQL_ASSIGNED), "assignee%20%3D%20currentUser()%20ORDER%20BY%20updated%20DESC");
        }

        #[test]
        fn parses_a_search_page_from_the_live_instance_shape() {
            let value: serde_json::Value = serde_json::from_str(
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
            )
            .unwrap();
            let page = parse_search_page(&value).unwrap();
            assert_eq!(page.total, 2);
            assert_eq!(page.start_at, 0);
            assert_eq!(page.max_results, 100);
            assert_eq!(page.issues.len(), 2);
            let first = &page.issues[0];
            assert_eq!(first.key, "TPROJ-6023");
            assert_eq!(first.summary.as_deref(), Some("Scan migration rollout"));
            assert_eq!(first.status.as_deref(), Some("To Do"));
            assert_eq!(first.issue_type.as_deref(), Some("Task"));
            assert_eq!(first.created.as_deref(), Some("2026-02-10T08:00:00.000+0100"));
            assert_eq!(first.updated.as_deref(), Some("2026-02-10T09:00:00.000+0100"));
            assert_eq!(first.project_key.as_deref(), Some("TPROJ"));
            assert_eq!(first.project_name.as_deref(), Some("Timer Project"));
            // Sparse fields stay null — the UI must tolerate that.
            let second = &page.issues[1];
            assert_eq!(second.key, "TPROJ-6024");
            assert_eq!(second.status, None);
            assert_eq!(second.created, None);
            assert_eq!(second.project_key, None);
        }

        #[test]
        fn an_empty_search_result_is_a_zero_page() {
            let value: serde_json::Value =
                serde_json::json!({"startAt": 0, "maxResults": 100, "total": 0, "issues": []});
            let page = parse_search_page(&value).unwrap();
            assert_eq!(page.total, 0);
            assert!(page.issues.is_empty());
        }

        #[test]
        fn a_negative_total_is_clamped_to_zero() {
            // API v3 may report total: -1 (unknown); we must not surface it.
            let value: serde_json::Value =
                serde_json::json!({"startAt": 0, "maxResults": 50, "total": -1, "issues": []});
            let page = parse_search_page(&value).unwrap();
            assert_eq!(page.total, 0);
            assert_eq!(page.max_results, 50);
        }

        #[test]
        fn an_unparseable_search_response_maps_to_a_server_error() {
            let v: serde_json::Value = serde_json::json!({"noIssuesHere": true});
            // issues defaults to empty, so a bare object is a zero page —
            // the error case is a structurally wrong response.
            let page = parse_search_page(&v).unwrap();
            assert_eq!(page.total, 0);
            assert!(page.issues.is_empty());
            let v: serde_json::Value = serde_json::json!("just a string");
            assert_eq!(parse_search_page(&v).unwrap_err().kind, JiraErrorKind::Server);
        }
    }
}
