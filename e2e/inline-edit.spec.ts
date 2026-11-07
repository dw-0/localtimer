import { test, expect } from "./test";
import {
  seedDefaultData,
  seedProject,
  seedTag,
  selectSql,
  sqlLog,
  todayAt,
} from "./seed";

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
  await page.locator("div[data-entry-row]", { hasText: "standup" }).waitFor();
  return { errors };
}

const standupRow = (page: import("@playwright/test").Page) =>
  page.locator("div[data-entry-row]", { hasText: "standup" });

const updatesInLog = (log: string[]) => log.filter((s) => s.startsWith("UPDATE"));

test.describe("inline duration editing", () => {
  test("boots with seeded data through the SQL shim, not the dataless stub", async ({ page }) => {
    await seedDefaultData();
    const { errors } = await boot(page);
    await expect(page.getByText("Today", { exact: true })).toBeVisible();
    // day total: 3600 + 3600 + 1800 = 9000 s (scoped to the day header — the
    // week total button shows the same HH:MM:SS value when all data is today)
    await expect(page.getByRole("button", { name: "Today 02:30:00" })).toBeVisible();
    const groupRow = page.locator("div[data-group-row]");
    await expect(groupRow).toBeVisible();
    await expect(groupRow).toContainText("01:30:00"); // group total 5400 s
    await expect(groupRow.getByText("2", { exact: true })).toBeVisible(); // count box
    await expect(standupRow(page)).toBeVisible();
    expect(errors.join("\n")).not.toContain("dataless");
  });

  test("duration and play button sit right-aligned, on the row's line", async ({ page }) => {
    await seedDefaultData();
    await boot(page);
    const row = standupRow(page);
    const desc = row.locator("span[aria-label='Edit description']");
    const dur = row.locator("span[aria-label='Edit start, end and duration']");
    const play = row.getByRole("button", { name: "Start timer with entry details" });
    const [rb, db, ub, pb] = await Promise.all([
      row.boundingBox(),
      desc.boundingBox(),
      dur.boundingBox(),
      play.boundingBox(),
    ]);
    const mid = (b: { y: number; height: number }) => b.y + b.height / 2;
    // same visual line as the description — not wrapped below it
    expect(Math.abs(mid(db!) - mid(ub!))).toBeLessThan(db!.height / 2);
    expect(Math.abs(mid(db!) - mid(pb!))).toBeLessThan(db!.height / 2);
    // right-aligned: play after the duration, both at the row's right edge
    expect(ub!.x).toBeGreaterThan(db!.x);
    expect(ub!.x + ub!.width).toBeLessThan(pb!.x);
    expect(pb!.x + pb!.width).toBeGreaterThan(rb!.width - 60);
  });

  test("clicking the duration opens the focused inline time editor — no dialog", async ({ page }) => {
    await seedDefaultData();
    await boot(page);
    const dur = standupRow(page).locator("span[aria-label='Edit start, end and duration']");
    await expect(dur).toHaveText("01:00:00");
    await dur.click();
    const start = page.locator("input[aria-label='Start time']");
    const end = page.locator("input[aria-label='End time']");
    const durInput = page.locator("input[aria-label='Duration']");
    await expect(start).toBeVisible();
    await expect(start).toHaveValue("08:30");
    await expect(end).toHaveValue("09:30");
    await expect(durInput).toHaveValue("01:00:00");
    // the editor opens with the start time focused for direct typing
    await expect(start).toBeFocused();
    expect(await page.locator('[data-slot="dialog-content"]').count()).toBe(0);
    // clicking an input only moves the caret; it never opens the edit dialog
    await durInput.click();
    expect(await page.locator('[data-slot="dialog-content"]').count()).toBe(0);
  });

  test("Enter commits, persists, and updates row + day totals exactly once", async ({ page }) => {
    const { standup } = await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit start, end and duration']").click();
    const input = page.locator("input[aria-label='Duration']");
    await input.fill("5"); // one segment = minutes -> 300 s
    await input.press("Enter"); // keydown commits; the ensuing blur must not commit again
    await expect(standupRow(page).locator("span[aria-label='Edit start, end and duration']")).toHaveText(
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
    await standupRow(page).locator("span[aria-label='Edit start, end and duration']").click();
    const input = page.locator("input[aria-label='Duration']");
    await input.fill("12");
    await input.press("Escape");
    await expect(standupRow(page).locator("span[aria-label='Edit start, end and duration']")).toHaveText(
      "01:00:00",
    );
    expect(updatesInLog(await sqlLog())).toHaveLength(0);
  });

  test("committing the unchanged value is a no-op", async ({ page }) => {
    await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit start, end and duration']").click();
    const input = page.locator("input[aria-label='Duration']");
    await expect(input).toHaveValue("01:00:00");
    await input.press("Enter");
    await expect(standupRow(page).locator("span[aria-label='Edit start, end and duration']")).toHaveText(
      "01:00:00",
    );
    expect(updatesInLog(await sqlLog())).toHaveLength(0);
  });

  test("clearing the input and committing is a no-op", async ({ page }) => {
    await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit start, end and duration']").click();
    const input = page.locator("input[aria-label='Duration']");
    await input.fill("");
    await input.press("Enter");
    await expect(standupRow(page).locator("span[aria-label='Edit start, end and duration']")).toHaveText(
      "01:00:00",
    );
    expect(updatesInLog(await sqlLog())).toHaveLength(0);
  });

  test("input filters to digits/colons and clamps to three segments", async ({ page }) => {
    const { standup } = await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit start, end and duration']").click();
    const input = page.locator("input[aria-label='Duration']");
    // each fill() is one input event; the handler must sanitize exactly like this
    await input.fill("a:b"); // letters stripped, colons kept
    await expect(input).toHaveValue(":");
    await input.fill("5:3:2:1"); // 4 segments -> clamped to HH:MM:SS
    await expect(input).toHaveValue("5:3:2");
    await input.fill("5:3:21"); // valid 3-segment value passes untouched
    await expect(input).toHaveValue("5:3:21");
    await input.press("Enter");
    await expect(standupRow(page).locator("span[aria-label='Edit start, end and duration']")).toHaveText(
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
    const groupRow = page.locator("div[data-group-row]");
    await groupRow.getByRole("button", { name: "Show or hide 2 entries" }).click();
    // the children live in the hlmCollapsibleContent sibling of the group row
    const groupSection = groupRow.locator("xpath=..");
    const children = groupSection.locator("div[data-entry-row]");
    await expect(children).toHaveCount(2);
    // newest first: 1800 s, then 3600 s
    await expect(children.first().locator("span[aria-label='Edit start, end and duration']")).toHaveText(
      "00:30:00",
    );
    await children.first().locator("span[aria-label='Edit start, end and duration']").click();
    const input = page.locator("input[aria-label='Duration']");
    await input.fill("5:30"); // 330 s
    await input.press("Enter");
    await expect(children.first().locator("span[aria-label='Edit start, end and duration']")).toHaveText(
      "00:05:30",
    );
    await expect(children.last().locator("span[aria-label='Edit start, end and duration']")).toHaveText(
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

  test("a plain row click opens no dialog — editing is right-click and inline only", async ({ page }) => {
    await seedDefaultData();
    const { errors } = await boot(page);
    // the left padding of the row is neutral: neither description nor duration
    await standupRow(page).click({ position: { x: 4, y: 12 } });
    const dialog = page.locator('[data-slot="dialog-content"]');
    await expect(dialog).toHaveCount(0);
    // right-click is still the dialog path
    await standupRow(page).click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Edit", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(errors.join("\n")).not.toContain("unhandled Tauri command");
  });
});

test.describe("inline description editing", () => {
  test("clicking the description opens a focused, selected inline input — no dialog", async ({ page }) => {
    await seedDefaultData();
    await boot(page);
    const desc = standupRow(page).locator("span[aria-label='Edit description']");
    await expect(desc).toHaveText("standup");
    await desc.click();
    const input = page.locator("input[aria-label='Edit description']");
    await expect(input).toBeVisible();
    await expect(input).toHaveValue("standup");
    await expect(input).toBeFocused();
    expect(await input.evaluate((el) => [el.selectionStart, el.selectionEnd])).toEqual([0, 7]);
    expect(await page.locator('[data-slot="dialog-content"]').count()).toBe(0);
    // clicking the input only moves the caret; it never opens the edit dialog
    await input.click();
    expect(await page.locator('[data-slot="dialog-content"]').count()).toBe(0);
  });

  test("Enter commits the new description, persists, and updates the row", async ({ page }) => {
    const { standup } = await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit description']").click();
    const input = page.locator("input[aria-label='Edit description']");
    await input.fill("stand-up");
    await input.press("Enter"); // keydown commits; the ensuing blur must not commit again
    // the row's text changed, so re-locate it by the new description
    const row = page.locator("div[data-entry-row]", { hasText: "stand-up" });
    await expect(row.locator("span[aria-label='Edit description']")).toHaveText("stand-up");
    const rows = await selectSql<{ description: string }>(
      "SELECT description FROM time_entries WHERE id = ?",
      [standup],
    );
    expect(rows[0].description).toBe("stand-up");
    expect(updatesInLog(await sqlLog())).toHaveLength(1);
  });

  test("Escape cancels without writing anything", async ({ page }) => {
    await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit description']").click();
    const input = page.locator("input[aria-label='Edit description']");
    await input.fill("nope");
    await input.press("Escape");
    await expect(standupRow(page).locator("span[aria-label='Edit description']")).toHaveText(
      "standup",
    );
    expect(updatesInLog(await sqlLog())).toHaveLength(0);
  });

  test("committing the unchanged value is a no-op", async ({ page }) => {
    await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit description']").click();
    const input = page.locator("input[aria-label='Edit description']");
    await expect(input).toHaveValue("standup");
    await input.press("Enter");
    await expect(standupRow(page).locator("span[aria-label='Edit description']")).toHaveText(
      "standup",
    );
    expect(updatesInLog(await sqlLog())).toHaveLength(0);
  });

  test("renaming a group row's description updates every entry in the group", async ({ page }) => {
    const { focusOlder, focusNewer } = await seedDefaultData();
    await boot(page);
    const groupRow = page.locator("div[data-group-row]");
    await groupRow.locator("span[aria-label='Edit description']").click();
    const input = page.locator("input[aria-label='Edit description']");
    await expect(input).toHaveValue("focus");
    await input.fill("deep work");
    await input.press("Enter");
    await expect(groupRow).toContainText("deep work");
    const rows = await selectSql<{ description: string }>(
      "SELECT description FROM time_entries WHERE id IN (?, ?) ORDER BY id",
      [focusOlder, focusNewer],
    );
    expect(rows).toEqual([
      { description: "deep work" },
      { description: "deep work" },
    ]);
    expect(updatesInLog(await sqlLog())).toHaveLength(2);
  });
});

test.describe("inline description suggestions", () => {
  test("typing a prefix shows the header's suggestions; arrows wrap; Enter applies the highlighted one", async ({ page }) => {
    const { standup } = await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit description']").click();
    const input = page.locator("input[aria-label='Edit description']");
    await input.fill("s"); // matches "focus" and "standup", newest first
    const list = page.locator("ul[role='listbox']");
    await expect(list).toBeVisible();
    const options = list.locator("li[role='option']");
    await expect(options).toHaveCount(2);
    await expect(options.nth(0)).toContainText("focus");
    await expect(options.nth(1)).toContainText("standup");
    // ArrowDown wraps past the end: standup, then focus again
    await input.press("ArrowDown");
    await input.press("ArrowDown");
    await input.press("Enter"); // picks "focus"
    const rows = await selectSql<{ description: string }>(
      "SELECT description FROM time_entries WHERE id = ?",
      [standup],
    );
    expect(rows[0].description).toBe("focus");
    expect(updatesInLog(await sqlLog())).toHaveLength(1);
  });

  test("clicking a suggestion row applies its description", async ({ page }) => {
    const { standup } = await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit description']").click();
    const input = page.locator("input[aria-label='Edit description']");
    await input.fill("fo");
    const option = page
      .locator("ul[role='listbox'] li[role='option']")
      .filter({ hasText: "focus" });
    await expect(option).toBeVisible();
    await option.locator("button").click();
    await expect(page.locator('[data-slot="dialog-content"]')).toHaveCount(0); // the pick must not open the edit dialog
    const rows = await selectSql<{ description: string }>(
      "SELECT description FROM time_entries WHERE id = ?",
      [standup],
    );
    expect(rows[0].description).toBe("focus");
    expect(updatesInLog(await sqlLog())).toHaveLength(1);
  });

  test("clicking a suggestion applies its project and tags to the entry being edited", async ({ page }) => {
    const { standup } = await seedDefaultData();
    const projectId = await seedProject("Alpha");
    const tagId = await seedTag("core");
    await selectSql(
      "INSERT INTO time_entries (description, started_at, duration, project_id) VALUES (?, ?, ?, ?)",
      ["deep work", todayAt(8, 0), 3600, projectId],
    );
    const deepId = (
      await selectSql<{ id: number }>(
        "SELECT id FROM time_entries WHERE description = 'deep work'",
      )
    )[0].id;
    await selectSql(
      "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)",
      [deepId, tagId],
    );

    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit description']").click();
    const input = page.locator("input[aria-label='Edit description']");
    await input.fill("deep");
    const option = page
      .locator("ul[role='listbox'] li[role='option']")
      .filter({ hasText: "deep work" });
    await expect(option).toContainText("Alpha"); // the row shows its project + tag
    await expect(option).toContainText("core");
    await option.locator("button").click();
    await expect(page.locator('[data-slot="dialog-content"]')).toHaveCount(0); // the pick must not open the edit dialog

    const rows = await selectSql<{ description: string; project_id: number | null }>(
      "SELECT description, project_id FROM time_entries WHERE id = ?",
      [standup],
    );
    expect(rows[0]).toEqual({ description: "deep work", project_id: projectId });
    // the tag rows land in the INSERT following the UPDATE — wait for them
    await expect
      .poll(async () =>
        (
          await selectSql<{ tag_id: number }>(
            "SELECT tag_id FROM entry_tags WHERE entry_id = ?",
            [standup],
          )
        ).length,
      )
      .toBe(1);
    const tags = await selectSql<{ tag_id: number }>(
      "SELECT tag_id FROM entry_tags WHERE entry_id = ?",
      [standup],
    );
    expect(tags).toEqual([{ tag_id: tagId }]);
    expect(updatesInLog(await sqlLog())).toHaveLength(1);
  });

  test("Escape closes the suggestions; a second Escape cancels the edit", async ({ page }) => {
    const { standup } = await seedDefaultData();
    await boot(page);
    await standupRow(page).locator("span[aria-label='Edit description']").click();
    const input = page.locator("input[aria-label='Edit description']");
    await input.fill("fo");
    await expect(page.locator("ul[role='listbox']")).toBeVisible();
    await input.press("Escape");
    await expect(page.locator("ul[role='listbox']")).toBeHidden();
    await expect(input).toHaveValue("fo"); // still editing
    await input.press("Escape");
    await expect(input).toBeHidden();
    await expect(
      standupRow(page).locator("span[aria-label='Edit description']"),
    ).toHaveText("standup");
    expect(updatesInLog(await sqlLog())).toHaveLength(0);
  });
});
