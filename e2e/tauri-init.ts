// Page init script that makes a plain browser look like a Tauri webview.
// @tauri-apps/api core reads window.__TAURI_INTERNALS__ at call time, and
// plugin-sql (the only Tauri API the app uses at boot) only ever invokes
// plugin:sql|load/select/execute/close — so this is the full surface the app
// needs to run its real data path against the SQL shim.
export const tauriInitScript = (shimUrl: string): string => `
  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args = {}) => {
      if (cmd === "db_name") return "app.db";
      // The Rust batch command: one connection, one transaction.
      if (cmd === "db_transaction") {
        const res = await fetch(${JSON.stringify(shimUrl + "/transaction")}, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ statements: args.statements }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error ?? ("transaction shim failed: " + res.status));
        return;
      }
      if (typeof cmd !== "string" || !cmd.startsWith("plugin:sql|")) {
        throw new Error("e2e-sql-shim: unhandled Tauri command: " + cmd);
      }
      // load/close take no SQL — they just open/close the connection.
      if (cmd === "plugin:sql|load") return "app.db";
      if (cmd === "plugin:sql|close") return true;
      const res = await fetch(${JSON.stringify(shimUrl + "/sql")}, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cmd, sql: args.query, params: args.values }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? ("sql shim failed: " + res.status));
      switch (cmd) {
        case "plugin:sql|select":
          return body.rows;
        case "plugin:sql|execute":
          return [body.rowsAffected, body.lastInsertId];
        default:
          throw new Error("e2e-sql-shim: unknown sql command: " + cmd);
      }
    },
    convertFileSrc: (p) => p,
  };
`;
