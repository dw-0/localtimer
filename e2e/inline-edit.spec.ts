import { test, expect } from "./test";
import { seedDefaultData, selectSql, sqlLog } from "./seed";

/**
 * Boots the app against the seeded shim and waits for ledger data to render.
 * Returns collected console/page errors so tests can assert the dataless
 * fallback from main.ts never kicked in.
 */
async function boot(page: import("@playwright/test").Page) {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(String(err)));
  await page.goto("/");
  await page.locator("div[aria-label='Edit entry']", { hasText: "standup" }).waitFor();
  return { errors };
}

const standupRow = (page: import("@playwright/test").Page) =>
  page.locator("div[aria-label='Edit entry']", { hasText: "standup" });

const updatesInLog = (log: string[]) => log.filter((s) => s.startsWith("UPDATE"));

test.describe("inline duration editing", () => {
  test("boots with seeded data through the SQL shim, not the dataless stub", async ({ page }) => {
    await seedDefaultData();
    const { errors } = await boot(page);
    await expect(page.getByText("Today", { exact: true })).toBeVisible();
    // day total: 3600 + 3600 + 1800 = 9000 s (scoped to the day header — the
    // week total button shows the same HH:MM:SS value when all data is today)
    await expect(page.getByRole("button", { name: "Today 02:30:00" })).toBeVisible();
    const groupRow = page.locator("div[aria-label='Edit group']");
    await expect(groupRow).toBeVisible();
    await expect(groupRow).toContainText("01:30:00"); // group total 5400 s
    await expect(groupRow.getByText("2", { exact: true })).toBeVisible(); // count box
    await expect(standupRow(page)).toBeVisible();
    expect(errors.join("\n")).not.toContain("dataless");
  });

  test("clicking the duration opens a focused, selected inline input — no dialog", async ({ page }) => {
    await seedDefaultData();
    await boot(page);
    const dur = standupRow(page).locator("span[aria-label='Edit duration']");
    await expect(dur).toHaveText("01:00:00");
    await dur.click();
    const input = page.locator("input[aria-label='Edit duration']");
    await expect(input).toBeVisible();
    await expect(input).toHaveValue("01:00:00");
    await expect(input).toBeFocused();
    expect(await input.evaluate((el) => [el.selectionStart, el.selectionEnd])).toEqual([0, 8]);
    expect(await page.locator('[data-slot="dialog-content"]').count()).toBe(0);
    // clicking the input only moves the caret; it never opens the edit dialog
    await input.click();
    expect(await page.locator('[data-slot="dialog-content"]').count()).toBe(0);
  });

  test("Enter commits, persists, and updates row + day totals exactly once", async ({ page }) => {
    const { standup } = await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit duration']").click();
    const input = page.locator("input[aria-label='Edit duration']");
    await input.fill("5"); // one segment = minutes -> 300 s
    await input.press("Enter"); // keydown commits; the ensuing blur must not commit again
    await expect(standupRow(page).locator("span[aria-label='Edit duration']")).toHaveText(
      "00:05:00",
    );
    // day total now 300 + 3600 + 1800 = 5700 s
    await expect(page.getByRole("button", { name: "Today 01:35:00" })).toBeVisible();
    const rows = await selectSql<{ duration: number }>(
      "SELECT duration FROM time_entries WHERE id = ?",
      [standup],
    );
    expect(rows[0].duration).toBe(300);
    expect(updatesInLog(await sqlLog())).toHaveLength(1);
  });

  test("Escape cancels without writing anything", async ({ page }) => {
    await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit duration']").click();
    const input = page.locator("input[aria-label='Edit duration']");
    await input.fill("12");
    await input.press("Escape");
    await expect(standupRow(page).locator("span[aria-label='Edit duration']")).toHaveText(
      "01:00:00",
    );
    expect(updatesInLog(await sqlLog())).toHaveLength(0);
  });

  test("committing the unchanged value is a no-op", async ({ page }) => {
    await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit duration']").click();
    const input = page.locator("input[aria-label='Edit duration']");
    await expect(input).toHaveValue("01:00:00");
    await input.press("Enter");
    await expect(standupRow(page).locator("span[aria-label='Edit duration']")).toHaveText(
      "01:00:00",
    );
    expect(updatesInLog(await sqlLog())).toHaveLength(0);
  });

  test("clearing the input and committing is a no-op", async ({ page }) => {
    await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit duration']").click();
    const input = page.locator("input[aria-label='Edit duration']");
    await input.fill("");
    await input.press("Enter");
    await expect(standupRow(page).locator("span[aria-label='Edit duration']")).toHaveText(
      "01:00:00",
    );
    expect(updatesInLog(await sqlLog())).toHaveLength(0);
  });

  test("input filters to digits/colons and clamps to three segments", async ({ page }) => {
    const { standup } = await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit duration']").click();
    const input = page.locator("input[aria-label='Edit duration']");
    // each fill() is one input event; the handler must sanitize exactly like this
    await input.fill("a:b"); // letters stripped, colons kept
    await expect(input).toHaveValue(":");
    await input.fill("5:3:2:1"); // 4 segments -> clamped to HH:MM:SS
    await expect(input).toHaveValue("5:3:2");
    await input.fill("5:3:21"); // valid 3-segment value passes untouched
    await expect(input).toHaveValue("5:3:21");
    await input.press("Enter");
    await expect(standupRow(page).locator("span[aria-label='Edit duration']")).toHaveText(
      "05:03:21",
    );
    const rows = await selectSql<{ duration: number }>(
      "SELECT duration FROM time_entries WHERE id = ?",
      [standup],
    );
    expect(rows[0].duration).toBe(5 * 3600 + 3 * 60 + 21);
  });

  test("editing a child in an expanded group updates only that child and all totals", async ({
    page,
  }) => {
    await seedDefaultData();
    await boot(page);
    const groupRow = page.locator("div[aria-label='Edit group']");
    await groupRow.getByRole("button", { name: "Show or hide 2 entries" }).click();
    // the children live in the hlmCollapsibleContent sibling of the group row
    const groupSection = groupRow.locator("xpath=..");
    const children = groupSection.locator("div[aria-label='Edit entry']");
    await expect(children).toHaveCount(2);
    // newest first: 1800 s, then 3600 s
    await expect(children.first().locator("span[aria-label='Edit duration']")).toHaveText(
      "00:30:00",
    );
    await children.first().locator("span[aria-label='Edit duration']").click();
    const input = page.locator("input[aria-label='Edit duration']");
    await input.fill("5:30"); // 330 s
    await input.press("Enter");
    await expect(children.first().locator("span[aria-label='Edit duration']")).toHaveText(
      "00:05:30",
    );
    await expect(children.last().locator("span[aria-label='Edit duration']")).toHaveText(
      "01:00:00",
    );
    // group total 330 + 3600 = 3930 s; day total + standup 3600 = 7530 s -> "02:05:30"
    await expect(groupRow).toContainText("01:05:30");
    await expect(page.getByRole("button", { name: "Today 02:05:30" })).toBeVisible();
    const rows = await selectSql<{ id: number; duration: number }>(
      "SELECT id, duration FROM time_entries ORDER BY id",
    );
    expect(rows.map((r) => r.duration)).toEqual([3600, 3600, 330]);
    const log = await sqlLog();
    expect(updatesInLog(log)).toHaveLength(1);
    // the SELECT above already proves the update hit focusNewer and only focusNewer
  });

  test("clicking the row (not the duration) still opens the edit dialog", async ({ page }) => {
    await seedDefaultData();
    const { errors } = await boot(page);
    await standupRow(page).getByText("standup", { exact: true }).click();
    const dialog = page.locator('[data-slot="dialog-content"]');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("input[aria-label='duration']")).toHaveValue("01:00:00");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(errors.join("\n")).not.toContain("unhandled Tauri command");
  });
});
