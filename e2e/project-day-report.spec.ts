import { test, expect, SHIM } from "./test";
import { selectSql, todayAt } from "./seed";

/**
 * Variant D end-to-end through the app's REAL plugin-sql data path (the SQL
 * shim stands in for the Tauri plugin), seeding two projects + one unassigned
 * entry so the per-project day report has something to split.
 */

async function shim(path: string, method: "GET" | "POST", body?: unknown) {
  const res = await fetch(SHIM + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`sql shim ${method} ${path} failed: ${await res.text()}`);
  return res.json();
}

async function seedReportData(): Promise<void> {
  await shim("/reset", "POST");
  const project = (name: string, color: string) =>
    selectSql<{ id: number }>(
      "INSERT INTO projects (name, color) VALUES (?, ?) RETURNING id",
      [name, color],
    ).then((rows) => rows[0].id);
  const entry = (description: string, startedAt: string, duration: number, projectId: number | null) =>
    selectSql(
      "INSERT INTO time_entries (description, started_at, duration, project_id) VALUES (?, ?, ?, ?)",
      [description, startedAt, duration, projectId],
    );

  const website = await project("Website", "#3b82f6");
  const mobile = await project("Mobile", "#22c55e");
  await entry("Auth flow", todayAt(9, 0), 7200, website);
  await entry("Crash fix", todayAt(10, 30), 2700, mobile);
  await entry("Chores", todayAt(11, 0), 1800, null);
}

async function boot(page: import("@playwright/test").Page) {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(String(err)));
  await page.goto("/");
  await page.locator("div[aria-label='Edit entry']").first().waitFor();
  return { errors };
}

test("the day header's report button opens the per-project day report", async ({ page }) => {
  await seedReportData();
  const { errors } = await boot(page);
  expect(errors.join("\n")).not.toContain("dataless"); // real data path, not the stub

  // Day total: 7200 + 2700 + 1800 = 11700 s = 3 h 15 min.
  const report = page.locator('button[aria-label^="Open day report"]');
  await expect(report).toBeVisible();
  await report.click();

  const dialog = page.locator('[data-slot="dialog-content"]');
  await expect(dialog).toBeVisible();
  const text = await dialog.textContent();
  expect(text).toContain("Today"); // title
  expect(text).toContain("03:15:00"); // day total, timer format
  expect(text).toContain("Website");
  expect(text).toContain("Mobile");
  expect(text).toContain("No project");
  expect(text).toContain("2 h 00 min"); // Website 7200 s
  expect(text).toContain("45 min"); // Mobile 2700 s
  expect(text).toContain("30 min"); // unassigned 1800 s
  expect(text).toContain("62%"); // 7200 / 11700
  expect(text).toContain(
    "4 h 45 min left of the 8 h 00 min budget",
  );

  await dialog
    .locator("hlm-dialog-footer")
    .getByRole("button", { name: "Close" })
    .click();
  await expect(dialog).toBeHidden();

  // The day is still expanded — the report button never collapses it.
  await expect(page.locator("div[aria-label='Edit entry']").first()).toBeVisible();
});
