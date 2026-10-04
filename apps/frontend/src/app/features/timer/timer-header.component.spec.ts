import { TestBed } from "@angular/core/testing";
import { dialogButton, dialogRoot } from "../../../../test-utils/dialog";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../../../data/executor";
import { EntriesChanged } from "../../core/entries-changed";
import { TimerHeader } from "./timer-header.component";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const p2 = (n: number) => String(n).padStart(2, "0");

let exec: NodeSqliteExecutor;
let changed: EntriesChanged;

async function seedTaggedEntry(tagLabel: string): Promise<void> {
  await exec.execute(
    "INSERT OR IGNORE INTO tags (label, color) VALUES (?, '#3b82f6')",
    [tagLabel],
  );
  const t = await exec.select<{ id: number }>(
    "SELECT id FROM tags WHERE label = ?",
    [tagLabel],
  );
  const r = await exec.select<{ id: number }>(
    "INSERT INTO time_entries (description, started_at, duration) VALUES ('x', '2026-10-02T09:00:00+02:00', 60) RETURNING id",
  );
  await exec.execute(
    "INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?)",
    [r[0].id, t[0].id],
  );
}

async function seedProjectedEntry(projectName: string): Promise<void> {
  await exec.execute("INSERT OR IGNORE INTO projects (name) VALUES (?)", [
    projectName,
  ]);
  const p = await exec.select<{ id: number }>(
    "SELECT id FROM projects WHERE name = ?",
    [projectName],
  );
  await exec.execute(
    "INSERT INTO time_entries (description, started_at, duration, project_id) VALUES ('x', '2026-10-02T09:00:00+02:00', 60, ?)",
    [p[0].id],
  );
}

async function createHeader() {
  const fixture = TestBed.createComponent(TimerHeader);
  fixture.detectChanges();
  await flush(); // tag list load
  fixture.detectChanges();
  return fixture;
}

function clickButton(el: HTMLElement, label: string): void {
  const btn = [...el.querySelectorAll("button")].find(
    (b) =>
      b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  );
  if (!btn) throw new Error(`button "${label}" not found`);
  btn.click();
}

async function type(
  el: HTMLElement,
  selector: string,
  value: string,
): Promise<void> {
  const input = el.querySelector(selector) as HTMLInputElement;
  if (!input) throw new Error(`input "${selector}" not found`);
  input.value = value;
  input.dispatchEvent(new Event("input"));
  await flush();
}

async function entryRows(): Promise<
  {
    description: string;
    started_at: string;
    duration: number;
  }[]
> {
  return exec.select(
    "SELECT description, started_at, duration FROM time_entries",
  );
}

describe("TimerHeader", () => {
  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      imports: [TimerHeader],
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    changed = TestBed.inject(EntriesChanged);
  });

  async function openTagManager(
    el: HTMLElement,
    fixture: { detectChanges(): void },
  ) {
    clickButton(el, "Tags");
    await flush();
    fixture.detectChanges();
    return dialogRoot();
  }

  async function openProjectManager(
    el: HTMLElement,
    fixture: { detectChanges(): void },
  ) {
    clickButton(el, "Projects");
    await flush();
    fixture.detectChanges();
    return dialogRoot();
  }

  async function pickProjectRow(name: string): Promise<void> {
    const btn = document.querySelector(
      `button[aria-label="Project ${name}"]`,
    ) as HTMLElement;
    if (!btn) throw new Error(`project row "${name}" not found`);
    btn.click();
    await flush();
  }

  async function pickNoProjectRow(): Promise<void> {
    const btn = document.querySelector(
      'button[aria-label="No project"]',
    ) as HTMLElement;
    if (!btn) throw new Error('"No project" row not found');
    btn.click();
    await flush();
  }

  async function clickMenuRow(
    dialog: HTMLElement,
    label: string,
  ): Promise<void> {
    const trigger = dialog.querySelector(
      'button[aria-label^="Actions for"]',
    ) as HTMLElement;
    if (!trigger) throw new Error("row action trigger not found");
    trigger.click();
    await flush();
    const item = [
      ...document.querySelectorAll('[data-slot="dropdown-menu-item"]'),
    ].find((i) => i.textContent?.trim() === label);
    if (!item) throw new Error(`menu item "${label}" not found`);
    (item as HTMLElement).click();
    await flush();
  }

  it("suggests previously used descriptions matching the query; picking one starts the timer", async () => {
    const tag = await exec.select<{ id: number }>(
      "INSERT INTO tags (label, color) VALUES ('tag1', '#3b82f6') RETURNING id",
    );
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('test A', '2026-10-01T09:00:00+02:00', 60)",
    );
    const b = await exec.select<{ id: number }>(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('Testing B', '2026-10-02T09:00:00+02:00', 60) RETURNING id",
    );
    await exec.execute(
      "INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?)",
      [b[0].id, tag[0].id],
    );
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const input = el.querySelector(
      'input[placeholder^="What are you working on"]',
    ) as HTMLInputElement;
    input.value = "te";
    input.dispatchEvent(new Event("focus"));
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    const items = [
      ...el.querySelectorAll('[role="listbox"] [role="option"] button'),
    ] as HTMLElement[];
    const rowText = (btn: HTMLElement) =>
      btn.textContent?.replace(/\s+/g, " ").trim();
    expect(items.map(rowText)).toEqual(["Testing B tag1", "test A"]);

    items[0].click(); // pick the most recent match, even if not highlighted
    fixture.detectChanges();
    await flush();

    expect(el.querySelector('button[aria-label="Stop"]')).toBeTruthy();
    expect(
      (
        el.querySelector(
          'input[placeholder="(no description)"]',
        ) as HTMLInputElement
      ).value,
    ).toBe("Testing B");

    clickButton(el, "Stop");
    fixture.detectChanges();
    await flush();

    const rows = await exec.select("SELECT description FROM time_entries");
    expect(rows).toEqual([
      { description: "test A" },
      { description: "Testing B" },
      { description: "Testing B" },
    ]);
    expect(await exec.select("SELECT COUNT(*) AS c FROM entry_tags")).toEqual([
      { c: 2 },
    ]); // the picked row's tag rides along
  });

  it("suggests in the running input too; picking updates the running entry", async () => {
    const tagA = await exec.select<{ id: number }>(
      "INSERT INTO tags (label, color) VALUES ('abc', '#3b82f6') RETURNING id",
    );
    const tagB = await exec.select<{ id: number }>(
      "INSERT INTO tags (label, color) VALUES ('def', '#22c55e') RETURNING id",
    );
    const a = await exec.select<{ id: number }>(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('test A', '2026-10-01T09:00:00+02:00', 60) RETURNING id",
    );
    const b = await exec.select<{ id: number }>(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('Testing B', '2026-10-02T09:00:00+02:00', 60) RETURNING id",
    );
    // Testing B: abc+def, test A: abc
    await exec.execute(
      "INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?), (?, ?), (?, ?)",
      [b[0].id, tagA[0].id, b[0].id, tagB[0].id, a[0].id, tagA[0].id],
    );
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;

    clickButton(el, "Start");
    fixture.detectChanges();

    const input = el.querySelector(
      'input[placeholder="(no description)"]',
    ) as HTMLInputElement;
    input.value = "te";
    input.dispatchEvent(new Event("focus"));
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    const items = [
      ...el.querySelectorAll('[role="listbox"] [role="option"] button'),
    ] as HTMLElement[];
    expect(
      items.map((b) => b.textContent?.replace(/\s+/g, " ").trim()),
    ).toEqual(["Testing B abc def", "test A abc"]);

    // picking while running must NOT restart: updates live description + tags
    items[1].click(); // "test A" carries tag abc
    fixture.detectChanges();

    expect((input as HTMLInputElement).value).toBe("test A");
    expect(el.querySelector('button[aria-label="Stop"]')).toBeTruthy();
    const pills = [...el.querySelectorAll('app-tag-picker [data-slot="tag-pill"]')];
    expect(pills.map((p) => p.textContent?.trim())).toEqual(["abc"]);

    // clear tags, retype, pick the two-tag row again: tags must come back
    pills[0].querySelector('button[aria-label^="Remove tag"]')?.click();
    await flush();
    fixture.detectChanges();
    expect(el.querySelectorAll('app-tag-picker [data-slot="tag-pill"]').length).toBe(0);

    input.value = "te";
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();
    [
      ...el.querySelectorAll('[role="listbox"] [role="option"] button'),
    ][0].click(); // "Testing B": abc+def
    fixture.detectChanges();
    expect((input as HTMLInputElement).value).toBe("Testing B");
    expect(
      [...el.querySelectorAll('app-tag-picker [data-slot="tag-pill"]')].map(
        (p) => p.textContent?.trim(),
      ),
    ).toEqual(["abc", "def"]);

    clickButton(el, "Stop");
    fixture.detectChanges();
    await flush();

    const rows = await exec.select<{ description: string; duration: number }>(
      "SELECT description, duration FROM time_entries",
    );
    // the running entry (3rd row) persisted with the last picked description
    expect(rows.map((r) => r.description)).toEqual([
      "test A",
      "Testing B",
      "Testing B",
    ]);
    const newTags = await exec.select(
      "SELECT t.label FROM entry_tags et JOIN tags t ON t.id = et.tag_id JOIN time_entries e ON e.id = et.entry_id WHERE e.id = (SELECT MAX(id) FROM time_entries)",
    );
    expect(newTags.map((r: { label: string }) => r.label).sort()).toEqual([
      "abc",
      "def",
    ]);
  });

  it("opens idle with a description input and a Start button", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    expect(
      el.querySelector('input[placeholder^="What are you working on"]'),
    ).toBeTruthy();
    expect(el.querySelector('button[aria-label="Start"]')).toBeTruthy();
    expect(el.querySelector('button[aria-label="Stop"]')).toBeNull();
  });

  it("start switches the header to the running entry: elapsed time, editable description, Stop", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    await type(el, 'input[placeholder^="What are you working on"]', "focus");
    fixture.detectChanges();
    clickButton(el, "Start");
    fixture.detectChanges();

    expect(el.querySelector('button[aria-label="Stop"]')).toBeTruthy();
    expect(el.querySelector(".tabular-nums")?.textContent).toContain("0:00");
    const descInput = el.querySelector(
      'input[placeholder="(no description)"]',
    ) as HTMLInputElement;
    expect(descInput.value).toBe("focus");
  });

  it("a live description edit is persisted on stop", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    await type(el, 'input[placeholder^="What are you working on"]', "old");
    fixture.detectChanges();
    clickButton(el, "Start");
    fixture.detectChanges();

    await type(el, 'input[placeholder="(no description)"]', "new");
    fixture.detectChanges();
    clickButton(el, "Stop");
    fixture.detectChanges();
    await flush();

    expect(await entryRows()).toEqual([
      {
        description: "new",
        started_at: expect.any(String),
        duration: expect.any(Number),
      },
    ]);
  });

  it("starts with an empty description and persists it as ''", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    clickButton(el, "Start");
    fixture.detectChanges();

    const descInput = el.querySelector(
      'input[placeholder="(no description)"]',
    ) as HTMLInputElement;
    expect(descInput.value).toBe("");

    clickButton(el, "Stop");
    fixture.detectChanges();
    await flush();

    const rows = await entryRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].description).toBe("");
  });

  it("adds a new tag to the running entry while it runs", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    clickButton(el, "Start");
    fixture.detectChanges();

    clickButton(el, "Add tag");
    await flush();
    fixture.detectChanges();

    const search = document.querySelector(
      'input[placeholder="Search or create…"]',
    ) as HTMLInputElement;
    expect(search).toBeTruthy();
    search.value = "work";
    search.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    const createBtn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes('Create "work"'),
    ) as HTMLElement;
    expect(createBtn).toBeTruthy();
    createBtn.click();
    await flush();
    fixture.detectChanges();

    const pill = el.querySelector(
      'app-tag-picker [data-slot="tag-pill"]',
    ) as HTMLElement;
    expect(pill?.textContent).toContain("work");
    expect(pill.style.background).not.toBe(""); // colored, not default gray
    expect(await exec.select("SELECT label FROM tags")).toEqual([
      { label: "work" },
    ]);

    clickButton(el, "Stop");
    fixture.detectChanges();
    await flush();
    expect(await exec.select("SELECT tag_id FROM entry_tags")).toEqual([
      { tag_id: 1 },
    ]);
  });

  it("attaches an existing tag picked from the tag picker", async () => {
    await exec.execute(
      "INSERT INTO tags (label, color) VALUES ('plan', '#3b82f6')",
    );
    const fixture = await createHeader(); // tag list now includes 'plan'
    const el = fixture.nativeElement as HTMLElement;
    clickButton(el, "Start");
    fixture.detectChanges();

    clickButton(el, "Add tag");
    await flush();
    fixture.detectChanges();

    const search = document.querySelector(
      'input[placeholder="Search or create…"]',
    ) as HTMLInputElement;
    search.value = "plan";
    search.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    expect(
      [...document.querySelectorAll("button")].some((b) =>
        b.textContent?.includes("Create"),
      ),
    ).toBe(false); // exact match: no create row
    const item = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "plan",
    ) as HTMLElement;
    expect(item).toBeTruthy();
    item.click();
    await flush();
    fixture.detectChanges();

    const pill = el.querySelector(
      'app-tag-picker [data-slot="tag-pill"]',
    ) as HTMLElement;
    expect(pill?.textContent).toContain("plan");

    clickButton(el, "Stop");
    fixture.detectChanges();
    await flush();
    expect(await exec.select("SELECT tag_id FROM entry_tags")).toEqual([
      { tag_id: 1 },
    ]);
  });

  it("carries a tag picked while idle into the entry on start", async () => {
    await exec.execute(
      "INSERT INTO tags (label, color) VALUES ('plan', '#3b82f6')",
    );
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;

    clickButton(el, "Add tag"); // picker is visible before starting
    await flush();
    fixture.detectChanges();

    const search = document.querySelector(
      'input[placeholder="Search or create…"]',
    ) as HTMLInputElement;
    search.value = "plan";
    search.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();
    const item = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "plan",
    ) as HTMLElement;
    expect(item).toBeTruthy();
    item.click();
    await flush();
    fixture.detectChanges();
    expect(
      el.querySelector('app-tag-picker [data-slot="tag-pill"]'),
    ).toBeTruthy();

    clickButton(el, "Start");
    fixture.detectChanges();
    expect(
      el.querySelector('app-tag-picker [data-slot="tag-pill"]'),
    ).toBeTruthy(); // pill survives start
    clickButton(el, "Stop");
    fixture.detectChanges();
    await flush();

    expect(await exec.select("SELECT tag_id FROM entry_tags")).toEqual([
      { tag_id: 1 },
    ]);
  });

  it("persists the exact seconds between start and stop with a local-offset start", async () => {
    const startMs = Date.parse("2026-01-15T10:30:00+00:00");
    const spy = jest.spyOn(Date, "now").mockReturnValue(startMs);
    try {
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      clickButton(el, "Start");
      fixture.detectChanges();

      spy.mockReturnValue(startMs + 3_691_800); // 61m31.8s elapsed
      clickButton(el, "Stop");
      fixture.detectChanges();
      await flush();
    } finally {
      spy.mockRestore();
    }

    const rows = await entryRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].duration).toBe(3692); // 3691.8s rounds to the nearest second
    const d = new Date(startMs);
    const localDate = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
    expect(rows[0].started_at.startsWith(`${localDate}T`)).toBe(true);
    expect(rows[0].started_at).toMatch(/[+-]\d{2}:\d{2}$/);
  });

  it("the Tags button opens the tag manager with usage counts", async () => {
    await seedTaggedEntry("work");
    await seedTaggedEntry("work");

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const dlg = await openTagManager(el, fixture);

    expect(dlg.textContent).toContain("Tags");
    expect(dlg.textContent).toContain("work");
    expect(dlg.textContent).toContain("2 entries");
  });

  it("carries a project picked while idle into the entry on start", async () => {
    await exec.execute("INSERT INTO projects (name) VALUES ('ACME')");
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;

    clickButton(el, "Add project"); // picker is visible before starting
    await flush();
    fixture.detectChanges();
    await pickProjectRow("ACME");
    fixture.detectChanges();
    const pill = el.querySelector(
      'button[aria-label="Change project"]',
    ) as HTMLElement;
    expect(pill?.textContent).toContain("ACME"); // pill replaces the icon button

    clickButton(el, "Start");
    fixture.detectChanges();
    expect(
      (el.querySelector('button[aria-label="Change project"]') as HTMLElement)
        ?.textContent,
    ).toContain("ACME"); // pill survives start
    clickButton(el, "Stop");
    fixture.detectChanges();
    await flush();

    const rows = await exec.select(
      "SELECT p.name FROM time_entries e LEFT JOIN projects p ON p.id = e.project_id ORDER BY e.id",
    );
    expect(rows).toEqual([{ name: "ACME" }]);
  });

  it("switches the project while running; 'No project' clears it", async () => {
    await exec.execute("INSERT INTO projects (name) VALUES ('ACME'), ('Beta')");
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    clickButton(el, "Start");
    fixture.detectChanges();

    clickButton(el, "Add project");
    await flush();
    fixture.detectChanges();
    await pickProjectRow("Beta");
    fixture.detectChanges();
    expect(
      (el.querySelector('button[aria-label="Change project"]') as HTMLElement)
        ?.textContent,
    ).toContain("Beta");

    clickButton(el, "Change project");
    await flush();
    fixture.detectChanges();
    await pickNoProjectRow();
    fixture.detectChanges();
    // back to the bare icon button
    expect(el.querySelector('button[aria-label="Add project"]')).toBeTruthy();

    clickButton(el, "Stop");
    fixture.detectChanges();
    await flush();
    expect(
      await exec.select(
        "SELECT project_id FROM time_entries ORDER BY id DESC LIMIT 1",
      ),
    ).toEqual([{ project_id: null }]);
  });

  it("suggests one row per (description, project) pair; the project badge rides along", async () => {
    await exec.execute("INSERT INTO projects (name) VALUES ('ACME')");
    const p = await exec.select<{ id: number }>(
      "SELECT id FROM projects WHERE name = 'ACME'",
    );
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('test A', '2026-10-01T09:00:00+02:00', 60)",
    );
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration, project_id) VALUES ('test A', '2026-10-02T09:00:00+02:00', 60, ?)",
      [p[0].id],
    );
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const input = el.querySelector(
      'input[placeholder^="What are you working on"]',
    ) as HTMLInputElement;
    input.value = "test A";
    input.dispatchEvent(new Event("focus"));
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    const items = [
      ...el.querySelectorAll('[role="listbox"] [role="option"] button'),
    ] as HTMLElement[];
    const rowText = (btn: HTMLElement) =>
      btn.textContent?.replace(/\s+/g, " ").trim();
    expect(items.map(rowText)).toEqual(["test A ACME", "test A"]); // most recent first; same desc, different project = two rows

    items[0].click(); // the ACME row
    fixture.detectChanges();
    await flush();
    expect(el.querySelector('button[aria-label="Stop"]')).toBeTruthy();
    expect(
      (el.querySelector('button[aria-label="Change project"]') as HTMLElement)
        ?.textContent,
    ).toContain("ACME"); // picked project rides into the running entry

    clickButton(el, "Stop");
    fixture.detectChanges();
    await flush();
    const rows = await exec.select(
      "SELECT p.name FROM time_entries e LEFT JOIN projects p ON p.id = e.project_id ORDER BY e.id",
    );
    expect(rows).toEqual([{ name: null }, { name: "ACME" }, { name: "ACME" }]);
  });

  it("the Projects button opens the project manager with usage counts", async () => {
    await seedProjectedEntry("ACME");
    await seedProjectedEntry("ACME");

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const dlg = await openProjectManager(el, fixture);

    expect(dlg.textContent).toContain("Projects");
    expect(dlg.textContent).toContain("ACME");
    expect(dlg.textContent).toContain("2 entries");
  });

  it("creates a project from the manager", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const dlg = await openProjectManager(el, fixture);

    const input = dlg.querySelector(
      'input[placeholder="New project"]',
    ) as HTMLInputElement;
    input.value = "ACME";
    input.dispatchEvent(new Event("input"));
    await flush();
    dialogButton("Create").click();
    await flush();
    fixture.detectChanges();

    expect(await exec.select("SELECT name FROM projects")).toEqual([
      { name: "ACME" },
    ]);
    expect(dialogRoot().textContent).toContain("ACME");
  });

  it("deleting a project confirms with its usage count, and entries survive project-less", async () => {
    await seedProjectedEntry("ACME");
    await seedProjectedEntry("ACME");
    const versionBefore = changed.version();

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const dlg = await openProjectManager(el, fixture);
    await clickMenuRow(dlg, "Delete");

    expect(dialogRoot().textContent).toContain('Delete "ACME"?');
    expect(dialogRoot().textContent).toContain(
      "2 entries will lose this project",
    );
    expect(await exec.select("SELECT COUNT(*) AS c FROM projects")).toEqual([
      { c: 1 },
    ]);

    dialogButton("Delete").click();
    await flush();
    fixture.detectChanges();

    expect(await exec.select("SELECT id FROM projects")).toHaveLength(0);
    expect(await exec.select("SELECT id FROM time_entries")).toHaveLength(2); // entries survive
    expect(
      await exec.select(
        "SELECT COUNT(*) AS c FROM time_entries WHERE project_id IS NOT NULL",
      ),
    ).toEqual([{ c: 0 }]);
    expect(changed.version()).toBeGreaterThan(versionBefore);
  });

  it("creates a tag from the manager", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const dlg = await openTagManager(el, fixture);

    const input = dlg.querySelector(
      'input[placeholder="New tag"]',
    ) as HTMLInputElement;
    input.value = "work";
    input.dispatchEvent(new Event("input"));
    await flush();
    dialogButton("Create").click();
    await flush();
    fixture.detectChanges();

    expect(await exec.select("SELECT label FROM tags")).toEqual([
      { label: "work" },
    ]);
    expect(dialogRoot().textContent).toContain("work");
  });

  it("renaming a tag in place propagates to every referencing entry", async () => {
    await seedTaggedEntry("work");
    await seedTaggedEntry("work");
    const versionBefore = changed.version();

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const dlg = await openTagManager(el, fixture);
    await clickMenuRow(dlg, "Rename");

    const input = dlg.querySelector(
      "hlm-item-content input",
    ) as HTMLInputElement;
    expect(input.value).toBe("work");
    input.value = "Office";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await flush();
    fixture.detectChanges();

    expect(
      (await exec.select("SELECT label FROM tags")).map((r) => r.label),
    ).toEqual(["Office"]);
    const joins = await exec.select("SELECT COUNT(*) AS c FROM entry_tags");
    expect(joins[0].c).toBe(2); // references never move
    expect(dialogRoot().textContent).toContain("Office");
    expect(changed.version()).toBeGreaterThan(versionBefore); // entry list must reload
  });

  it("deleting a tag confirms with its usage count, and entries survive untagged", async () => {
    await seedTaggedEntry("work");
    await seedTaggedEntry("work");
    const versionBefore = changed.version();

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const dlg = await openTagManager(el, fixture);
    await clickMenuRow(dlg, "Delete");

    expect(dialogRoot().textContent).toContain('Delete "work"?');
    expect(dialogRoot().textContent).toContain("2 entries will lose this tag");
    expect(await exec.select("SELECT COUNT(*) AS c FROM tags")).toEqual([
      { c: 1 },
    ]);

    dialogButton("Delete").click();
    await flush();
    fixture.detectChanges();

    expect(await exec.select("SELECT id FROM tags")).toHaveLength(0);
    expect(await exec.select("SELECT id FROM time_entries")).toHaveLength(2); // entries survive
    expect(await exec.select("SELECT COUNT(*) AS c FROM entry_tags")).toEqual([
      { c: 0 },
    ]);
    expect(changed.version()).toBeGreaterThan(versionBefore);
  });

})
