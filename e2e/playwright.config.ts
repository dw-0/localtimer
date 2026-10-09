import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";

const root = resolve(__dirname, "..");
const shimPort = process.env.SHIM_PORT ?? "1430";

export default defineConfig({
  testDir: ".",
  timeout: 60_000,
  // all tests share the one in-memory shim DB — never run workers in parallel
  workers: 1,
  reporter: [["list"], ["html", { open: "never" }]],
  outputDir: resolve(root, "test-results"),
  use: {
    baseURL: "http://localhost:1420",
    headless: true,
    viewport: { width: 1280, height: 900 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      // same dev server `tauri dev` uses (beforeDevCommand in tauri.conf.json)
      command: "pnpm exec nx run frontend:serve",
      cwd: root,
      url: "http://localhost:1420",
      reuseExistingServer: true,
      timeout: 240_000,
    },
    {
      command: `SHIM_PORT=${shimPort} node e2e/sql-shim.mjs`,
      cwd: root,
      url: `http://127.0.0.1:${shimPort}/health`,
      reuseExistingServer: true,
      timeout: 15_000,
    },
  ],
});
