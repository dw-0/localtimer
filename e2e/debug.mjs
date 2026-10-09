// One-shot diagnostic: boot the app in chromium with the Tauri facade and
// dump console, page errors, failed requests, and shim traffic.
// Usage: pnpm exec nx run frontend:serve & node e2e/debug.mjs
import { chromium } from "@playwright/test";

const SHIM = "http://127.0.0.1:1430";
const init = `
  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args = {}) => {
      if (typeof cmd !== "string" || !cmd.startsWith("plugin:sql|")) {
        throw new Error("e2e-sql-shim: unhandled Tauri command: " + cmd);
      }
      if (cmd === "plugin:sql|load") return "app.db";
      if (cmd === "plugin:sql|close") return true;
      const res = await fetch("${SHIM}/sql", {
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

const browser = await chromium.launch();
const page = await browser.newPage();
page.on("console", (m) => console.log("[console]", m.type(), m.text().slice(0, 400)));
page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 400)));
page.on("requestfailed", (r) =>
  console.log("[requestfailed]", r.url().slice(0, 120), r.failure()?.errorText),
);
page.on("response", (r) => {
  if (r.url().includes("1430"))
    console.log("[shim-response]", r.status(), r.url().replace(SHIM, ""));
});
await page.addInitScript(init);
const seed = () =>
  fetch(`${SHIM}/sql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      cmd: "select",
      sql: "INSERT INTO time_entries (description, started_at, duration) VALUES ('debug-entry', ?, 1234) RETURNING id",
      params: [new Date().toISOString().slice(0, 10) + "T08:00:00+02:00"],
    }),
  });
console.log("[seeded]", JSON.stringify(await seed()));
await page.goto("http://localhost:1420/", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(15000);
const mainText = await page.locator("main").innerText().catch(() => "(no main)");
console.log("[main]", JSON.stringify(mainText.slice(0, 500)));
await browser.close();
