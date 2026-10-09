import { test as base, expect } from "@playwright/test";
import { tauriInitScript } from "./tauri-init";

export const SHIM = `http://127.0.0.1:${process.env.SHIM_PORT ?? 1430}`;

// Every page boots with the Tauri facade, so tests exercise the app's real
// plugin-sql data path instead of the dataless browser stub from main.ts.
export const test = base.extend({
  page: async ({ page }, use) => {
    await page.addInitScript(tauriInitScript(SHIM));
    await use(page);
  },
});

export { expect };
