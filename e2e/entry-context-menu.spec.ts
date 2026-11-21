import { seedDefaultData, seedProject, seedTag, selectSql } from "./seed";
import { expect, test } from "./test";

type Page = import("@playwright/test").Page;

/**
 * The right-click menu is a CDK menu:
 *  - regular items (Edit, Duplicate, Project, Tags, Delete, "New …") expose role="menuitem"
 *  - project/tag pickers are checkboxes: role="menuitemcheckbox"
 *
 * Sub-menus (Project / Tags) live in a *vertical* menu, so CDK opens them on
 * hover with a menu-aim trajectory heuristic that is unreliable headless. The
 * deterministic path is keyboard: focus the sub-trigger and press ArrowRight,
 * which calls CdkMenuTrigger.open() directly.
 */
const item = (page: Page, name: string) =>
  page.getByRole("menuitem", { name, exact: true });
const check = (page: Page, name: string) =>
  page.getByRole("menuitemcheckbox", { name, exact: true });

/** Boots the app against the seeded shim and waits for ledger data to render. */
async function boot(page: Page) {
  await page.goto("/");
  await page.locator("div[data-entry-row]", { hasText: "standup" }).waitFor();
}

const standupRow = (page: Page) =>
  page.locator("div[data-entry-row]", { hasText: "standup" });

/** The 2-entry "focus" group row (identical description ⇒ grouped). */
const groupRow = (page: Page) =>
  page.locator("div[data-group-row]", { hasText: "focus" });

/** Right-click the standup row and wait for the menu to render. */
async function openEntryMenu(page: Page) {
  await standupRow(page).click({ button: "right" });
  await item(page, "Duplicate").waitFor();
}

/** Right-click the focus group row and wait for the group menu to render. */
async function openGroupMenu(page: Page) {
  await groupRow(page).click({ button: "right" });
  await item(page, "Delete").waitFor();
}

/** Focus a sub-trigger (Project/Tags) and open its submenu via keyboard. */
async function openSubmenu(page: Page, triggerName: string) {
  await item(page, triggerName).focus();
  await page.keyboard.press("ArrowRight");
  await page
    .locator('[data-slot="dropdown-menu-sub"]')
    .first()
    .waitFor({ state: "visible" });
}

const dialog = (page: Page) => page.locator('[data-slot="dialog-content"]');
const projectIdOf = (standup: number) =>
  selectSql<{ project_id: number | null }>(
    "SELECT project_id FROM time_entries WHERE id = ?",
    [standup],
  ).then((rows) => rows[0].project_id);
const tagCountOf = (standup: number) =>
  selectSql<{ c: number }>(
    "SELECT COUNT(*) AS c FROM entry_tags WHERE entry_id = ?",
    [standup],
  ).then((rows) => rows[0].c);

/** Row count for a single entry id (0 once deleted). */
const countOf = (id: number) =>
  selectSql<{ c: number }>(
    "SELECT COUNT(*) AS c FROM time_entries WHERE id = ?",
    [id],
  ).then((rows) => rows[0].c);

test.describe("entry right-click menu: project and tags", () => {
  test("shows Edit, Duplicate, Project, Tags and Delete — no dialog opens", async ({
    page,
  }) => {
    await seedDefaultData();
    await boot(page);
    await openEntryMenu(page);
    await expect(item(page, "Edit")).toBeVisible();
    await expect(item(page, "Edit").locator("svg")).toBeVisible(); // lucide pencil
    await expect(item(page, "Project")).toBeVisible();
    await expect(item(page, "Tags")).toBeVisible();
    await expect(item(page, "Delete")).toBeVisible();
    expect(await dialog(page).count()).toBe(0);

    // The sub-menu opens adjacent (to the right) of a vertical parent menu —
    // top-aligned with its trigger, never below it, so it cannot cover the
    // items under the trigger (Tags / Delete).
    await openSubmenu(page, "Project");
    const sub = await page
      .locator('[data-slot="dropdown-menu-sub"]')
      .first()
      .boundingBox();
    const tags = await item(page, "Tags").boundingBox();
    expect(sub!.x).toBeGreaterThan(tags!.x);
    expect(sub!.y).toBeLessThan(tags!.y);
  });

  test("Edit opens the regular edit dialog for the right-clicked entry", async ({
    page,
  }) => {
    await seedDefaultData();
    await boot(page);
    await openEntryMenu(page);
    await item(page, "Edit").click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toContainText("Edit");
    await expect(
      // the description is a textarea in the edit dialog (multiline)
      dialog(page).locator('textarea[placeholder="(no description)"]'),
    ).toHaveValue("standup");
  });
  test("picking a project assigns it to the entry and closes the menu", async ({
    page,
  }) => {
    const { standup } = await seedDefaultData();
    const alpha = await seedProject("Alpha");
    await boot(page);
    await openEntryMenu(page);
    await openSubmenu(page, "Project");
    await check(page, "Alpha").click();
    expect(await dialog(page).count()).toBe(0);
    await expect(item(page, "Project")).toBeHidden();
    expect(await projectIdOf(standup)).toBe(alpha);
    await expect(standupRow(page)).toContainText("Alpha");
  });

  test('"No project" clears a previous assignment', async ({ page }) => {
    const { standup } = await seedDefaultData();
    const beta = await seedProject("Beta");
    await boot(page);
    await openEntryMenu(page);
    await openSubmenu(page, "Project");
    await check(page, "Beta").click();
    await expect(standupRow(page)).toContainText("Beta");
    expect(await projectIdOf(standup)).toBe(beta);
    await openEntryMenu(page);
    await openSubmenu(page, "Project");
    await check(page, "No project").click();
    await expect(standupRow(page)).not.toContainText("Beta");
    expect(await dialog(page).count()).toBe(0);
    expect(await projectIdOf(standup)).toBeNull();
  });

  test("toggling a tag adds it; toggling again removes it", async ({
    page,
  }) => {
    const { standup } = await seedDefaultData();
    await seedTag("v1");
    await boot(page);
    await openEntryMenu(page);
    await openSubmenu(page, "Tags");
    // tags submenu stays open after a toggle (keepOpen), so toggle both ways in one open
    await check(page, "v1").click();
    await expect(standupRow(page)).toContainText("v1");
    expect(await tagCountOf(standup)).toBe(1);
    // a tag toggle re-keys the entry's group (key includes tag ids), the row
    // re-renders, and the menu's anchor element is replaced — the menu closes
    await expect(item(page, "Project")).toBeHidden();
    await openEntryMenu(page);
    await openSubmenu(page, "Tags");
    await check(page, "v1").click();
    await expect(standupRow(page)).not.toContainText("v1");
    expect(await dialog(page).count()).toBe(0);
    expect(await tagCountOf(standup)).toBe(0);
  });

  test("New project… creates the project, assigns it, no regular edit dialog", async ({
    page,
  }) => {
    const { standup } = await seedDefaultData();
    await boot(page);
    await openEntryMenu(page);
    await openSubmenu(page, "Project");
    await item(page, "New project…").click();
    const box = dialog(page);
    await expect(box).toBeVisible();
    // the small create prompt, not the regular edit dialog
    await expect(box).toContainText("New project");
    await expect(box).not.toContainText("Edit");
    const input = box.locator("input[aria-label='Project name']");
    await expect(input).toBeFocused();
    await input.fill("Beta");
    await input.press("Enter");
    await expect(box).toBeHidden();
    const beta = await selectSql<{ id: number }>(
      "SELECT id FROM projects WHERE name = ?",
      ["Beta"],
    );
    expect(beta).toHaveLength(1);
    expect(await projectIdOf(standup)).toBe(beta[0].id);
    await expect(standupRow(page)).toContainText("Beta");
  });

  test("New project… reuses a same-spelling project instead of duplicating", async ({
    page,
  }) => {
    const { standup } = await seedDefaultData();
    const alpha = await seedProject("Alpha");
    await boot(page);
    await openEntryMenu(page);
    await openSubmenu(page, "Project");
    await item(page, "New project…").click();
    const box = dialog(page);
    const input = box.locator("input[aria-label='Project name']");
    await input.fill("alpha");
    await input.press("Enter");
    await expect(box).toBeHidden();
    const count = await selectSql<{ c: number }>(
      "SELECT COUNT(*) AS c FROM projects",
    );
    expect(count[0].c).toBe(1);
    expect(await projectIdOf(standup)).toBe(alpha);
  });

  test("New tag… creates the tag and adds it to the entry", async ({
    page,
  }) => {
    const { standup } = await seedDefaultData();
    await boot(page);
    await openEntryMenu(page);
    await openSubmenu(page, "Tags");
    await item(page, "New tag…").click();
    const box = dialog(page);
    await expect(box).toBeVisible();
    await expect(box).toContainText("New tag");
    await expect(box).not.toContainText("Edit");
    const input = box.locator("input[aria-label='Tag name']");
    await expect(input).toBeFocused();
    await input.fill("v2");
    await input.press("Enter");
    await expect(box).toBeHidden();
    const v2 = await selectSql<{ id: number }>(
      "SELECT id FROM tags WHERE label = ?",
      ["v2"],
    );
    expect(v2).toHaveLength(1);
    const joined = await selectSql<{ tag_id: number }>(
      "SELECT tag_id FROM entry_tags WHERE entry_id = ?",
      [standup],
    );
    expect(joined.map((r) => r.tag_id)).toEqual([v2[0].id]);
    await expect(standupRow(page)).toContainText("v2");
  });

  test("Escape closes the menu without opening a dialog; left click opens nothing", async ({
    page,
  }) => {
    await seedDefaultData();
    await boot(page);
    await openEntryMenu(page);
    await expect(dialog(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(item(page, "Project")).toBeHidden();
    await standupRow(page).click({ position: { x: 4, y: 12 } }); // left padding: neither description nor duration
    await expect(dialog(page)).toHaveCount(0);
  });
});

test.describe("group row right-click menu", () => {
  test("shows Edit, Project, Tags and Delete — no Duplicate, no dialog opens", async ({
    page,
  }) => {
    await seedDefaultData();
    await boot(page);
    await openGroupMenu(page);
    await expect(item(page, "Edit")).toBeVisible();
    await expect(item(page, "Project")).toBeVisible();
    await expect(item(page, "Tags")).toBeVisible();
    await expect(item(page, "Delete")).toBeVisible();
    await expect(item(page, "Duplicate")).toHaveCount(0);
    expect(await dialog(page).count()).toBe(0);
  });

  test("Edit opens the group edit dialog with the whole group", async ({
    page,
  }) => {
    await seedDefaultData();
    await boot(page);
    await openGroupMenu(page);
    await item(page, "Edit").click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toContainText("Editing 2 time entries");
    await expect(
      // the description is a textarea in the edit dialog (multiline)
      dialog(page).locator('textarea[placeholder="(no description)"]'),
    ).toHaveValue("focus");
  });

  test("picking a project applies it to every entry of the group", async ({
    page,
  }) => {
    const { focusOlder, focusNewer } = await seedDefaultData();
    const alpha = await seedProject("Alpha");
    await boot(page);
    await openGroupMenu(page);
    await openSubmenu(page, "Project");
    await check(page, "Alpha").click();
    await expect(groupRow(page)).toContainText("Alpha"); // sync: UI reflects the write
    expect(await projectIdOf(focusOlder)).toBe(alpha);
    expect(await projectIdOf(focusNewer)).toBe(alpha);
  });
});

test.describe("two-step delete confirm", () => {
  test("entry: first click arms (menu stays open), second click deletes", async ({
    page,
  }) => {
    const { standup } = await seedDefaultData();
    await boot(page);
    await openEntryMenu(page);
    await item(page, "Delete").click();
    await expect(item(page, "Confirm delete")).toBeVisible();
    await expect(item(page, "Delete")).toHaveCount(0);
    expect(await countOf(standup)).toBe(1); // armed, not yet deleted
    await item(page, "Confirm delete").click();
    await expect(standupRow(page)).toHaveCount(0); // delete committed + refreshed
    expect(await countOf(standup)).toBe(0);
  });

  test("group: second click removes the whole group", async ({ page }) => {
    const { focusOlder, focusNewer } = await seedDefaultData();
    await boot(page);
    await openGroupMenu(page);
    await item(page, "Delete").click();
    await expect(item(page, "Confirm delete")).toBeVisible();
    expect(await countOf(focusOlder)).toBe(1);
    expect(await countOf(focusNewer)).toBe(1);
    await item(page, "Confirm delete").click();
    await expect(groupRow(page)).toHaveCount(0); // group removed + refreshed
    expect(await countOf(focusOlder)).toBe(0);
    expect(await countOf(focusNewer)).toBe(0);
  });
});
