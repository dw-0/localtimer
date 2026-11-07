pub mod db {
    use rusqlite::{params_from_iter, Connection};
    use std::path::Path;

    /// Executes all statements on a single connection, atomically.
    /// One BEGIN before the first statement, one COMMIT when all succeed;
    /// any failure rolls the whole batch back and returns the error.
    ///
    /// Callers must pass the exact file the frontend's plugin-sql pool
    /// uses — see main.rs `db_transaction` for the resolution and why.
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
            serde_json::Value::Number(n) => n
                .as_i64()
                .map(Sql::Integer)
                .or_else(|| n.as_f64().map(Sql::Real))
                .ok_or_else(|| "number too large for sqlite".to_string()),
            serde_json::Value::String(s) => Ok(Sql::Text(s.clone())),
            _ => Err("sqlite parameters must be scalar (null/bool/number/string)".to_string()),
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
