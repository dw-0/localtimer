import { TestBed } from "@angular/core/testing";
import { dialogButton, dialogRoot } from "../../../../test-utils/dialog";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { WINDOW_DAYS } from "../../../data/entries.service";
import { EXECUTOR } from "../../../data/executor";
import { JiraRulesService } from "../../../data/jira-rules.service";
import { JiraService } from "../../../data/jira.service";
import { TimeStore } from "../../../data/time-store";
import { durationHms, toLocalInput, toLocalIso } from "../../core/time";
import { AppSettings } from "../settings/app-settings";
import { TIMER_CLOCK, Timer } from "./timer";
import { TimerHeader } from "./timer-header.component";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** AppSettings reads the OS dark-mode query; jsdom has no matchMedia. */
function stubMedia(dark = false): void {
  const mql = {
    matches: dark,
    media: "(prefers-color-scheme: dark)",
    addEventListener: () => {
      return;
    },
    removeEventListener: () => {
      return;
    },
    dispatchEvent: () => false,
  } as unknown as MediaQueryList;
  window.matchMedia = jest
    .fn()
    .mockReturnValue(mql) as unknown as typeof window.matchMedia;
}

let exec: NodeSqliteExecutor;
let store: TimeStore;
/** When set, TIMER_CLOCK is frozen on this value (live-total test). */
let fakeNow: number | null = null;
const controllableClock = () => fakeNow ?? Date.now();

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

/** Today at local "HH:MM" — for the add-dialog append point. */
function isoAtToday(hm: string): string {
  const d = new Date();
  const [h, m] = hm.split(":").map(Number);
  d.setHours(h, m, 0, 0);
  return toLocalIso(d);
}

/** An arbitrary local date at "HH:MM". */
function isoAt(date: Date, hm: string): string {
  const d = new Date(date);
  const [h, m] = hm.split(":").map(Number);
  d.setHours(h, m, 0, 0);
  return toLocalIso(d);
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

/** Select a reference-manager row so the inspector shows it. */
function selectRow(el: HTMLElement, name: string): void {
  const row = el.querySelector(
    `[aria-label="Select ${name}"]`,
  ) as HTMLButtonElement | null;
  if (!row) throw new Error(`row "${name}" not found`);
  row.click();
}

/** The inspector's rename input, next to the Save button. */
function renameInput(el: HTMLElement): HTMLInputElement {
  const save = el.querySelector(
    '[aria-label="Save name"]',
  ) as HTMLButtonElement;
  const row = save.closest("div") as HTMLElement;
  return row.querySelector("input") as HTMLInputElement;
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
  let settings: AppSettings;

  beforeEach(async () => {
    stubMedia();
    fakeNow = null;
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      imports: [TimerHeader],
      providers: [
        { provide: EXECUTOR, useValue: exec },
        { provide: TIMER_CLOCK, useValue: controllableClock },
      ],
    }).compileComponents();
    store = TestBed.inject(TimeStore);
    settings = TestBed.inject(AppSettings);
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
      'input[placeholder^="Description"]',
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
    fixture.detectChanges();

    expect(el.querySelector('button[aria-label="Stop"]')).toBeTruthy();
    expect(
      (
        el.querySelector(
          'input[placeholder="no description ..."]',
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
    await flush(); // start is async: the run goes live once the session row lands
    fixture.detectChanges();

    const input = el.querySelector(
      'input[placeholder="no description ..."]',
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
    const pills = [
      ...el.querySelectorAll('app-tag-picker [data-slot="tag-pill"]'),
    ];
    expect(pills.map((p) => p.textContent?.trim())).toEqual(["abc"]);

    // clear tags, retype, pick the two-tag row again: tags must come back
    pills[0].querySelector('button[aria-label^="Remove tag"]')?.click();
    await flush();
    fixture.detectChanges();
    expect(
      el.querySelectorAll('app-tag-picker [data-slot="tag-pill"]').length,
    ).toBe(0);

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

  it("enter while running applies the highlighted suggestion without restarting", async () => {
    const tag = await exec.select<{ id: number }>(
      "INSERT INTO tags (label, color) VALUES ('abc', '#3b82f6') RETURNING id",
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
    clickButton(el, "Start");
    await flush(); // start is async: the run goes live once the session row lands
    fixture.detectChanges();

    const input = el.querySelector(
      'input[placeholder="no description ..."]',
    ) as HTMLInputElement;
    input.value = "te";
    input.dispatchEvent(new Event("focus"));
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    const key = (k: string) =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: k, bubbles: true }),
      );
    key("ArrowDown"); // "Testing B" → "test A" (wraps to the 2nd row)
    fixture.detectChanges();
    key("Enter");
    await flush();
    fixture.detectChanges();

    expect(input.value).toBe("test A");
    expect(el.querySelector('[role="listbox"]')).toBeNull(); // list closed
    expect(el.querySelector('button[aria-label="Stop"]')).toBeTruthy(); // still running
    // the running entry is untouched until stopped: no new row, no tag yet
    expect(await exec.select("SELECT COUNT(*) AS c FROM time_entries")).toEqual(
      [{ c: 2 }],
    );
    expect(await exec.select("SELECT COUNT(*) AS c FROM entry_tags")).toEqual([
      { c: 1 },
    ]);

    clickButton(el, "Stop");
    fixture.detectChanges();
    await flush();
    const rows = await exec.select<{ description: string }>(
      "SELECT description FROM time_entries",
    );
    expect(rows[rows.length - 1].description).toBe("test A");
  });

  it("opens idle with a description input and a Start button", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('input[placeholder^="Description"]')).toBeTruthy();
    expect(el.querySelector('button[aria-label="Start"]')).toBeTruthy();
    expect(el.querySelector('button[aria-label="Stop"]')).toBeNull();
  });

  it("the clear button empties the description and stays hidden when empty", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const input = el.querySelector(
      'input[placeholder^="Description"]',
    ) as HTMLInputElement;

    expect(
      el.querySelector('button[aria-label="Clear description"]'),
    ).toBeNull();

    input.value = "my work";
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    const clear = el.querySelector(
      'button[aria-label="Clear description"]',
    ) as HTMLButtonElement;
    expect(clear).toBeTruthy();
    clear.click();
    fixture.detectChanges();

    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input); // focused for immediate re-typing
    expect(
      el.querySelector('button[aria-label="Clear description"]'),
    ).toBeNull();
  });

  it("start switches the header to the running entry: elapsed time, editable description, Stop", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    await type(el, 'input[placeholder^="Description"]', "focus");
    fixture.detectChanges();
    clickButton(el, "Start");
    await flush(); // start is async: the run goes live once the session row lands
    fixture.detectChanges();

    expect(el.querySelector('button[aria-label="Stop"]')).toBeTruthy();
    // the big clock in row 2 (row 1's total button is also tabular-nums)
    expect(el.querySelector(".text-\\[1\\.75rem\\]")?.textContent).toContain(
      "00:00:00",
    );
    const descInput = el.querySelector(
      'input[placeholder="no description ..."]',
    ) as HTMLInputElement;
    expect(descInput.value).toBe("focus");
  });

  it("a live description edit is persisted on stop", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    await type(el, 'input[placeholder^="Description"]', "old");
    fixture.detectChanges();
    clickButton(el, "Start");
    await flush(); // start is async: the run goes live once the session row lands
    fixture.detectChanges();

    await type(el, 'input[placeholder="no description ..."]', "new");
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

  it("adds a new tag to the running entry while it runs", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    clickButton(el, "Start");
    await flush(); // start is async: the run goes live once the session row lands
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
    await flush(); // start is async: the run goes live once the session row lands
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

  it("clicking the elapsed time while running opens a start-time editor; the timer re-anchors to it", async () => {
    const started = Date.now() - 61_000; // 1 m 1 s in
    await exec.execute(
      "INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at) VALUES (1, 'work', '[]', NULL, ?)",
      [started],
    );
    const fixture = await createHeader();
    const timer = TestBed.inject(Timer);
    await timer.restore();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    const btn = el.querySelector(
      'button[aria-label="Edit start time"]',
    ) as HTMLElement;
    expect(btn?.textContent).toContain("01:0"); // the running clock is the click target
    btn.click();
    await flush();
    fixture.detectChanges();

    const input = el.querySelector(
      'input[type="datetime-local"]',
    ) as HTMLInputElement;
    expect(input).toBeTruthy(); // the editor replaced the display
    // jsdom normalizes the value to include ".000" ms; the parser handles both
    expect(input.value.replace(/\.000$/, "")).toBe(toLocalInput(started));

    const newStart = Date.now() - 70_000; // backdate to 1 m 10 s in
    input.value = toLocalInput(newStart);
    input.dispatchEvent(new Event("blur")); // commit on focus loss, no picker
    await flush();
    fixture.detectChanges();

    expect(input.isConnected).toBe(false); // editor closed after commit
    expect(
      el
        .querySelector('button[aria-label="Edit start time"]')
        ?.textContent?.trim(),
    ).toMatch(/^00:01:1[0-9]$/); // elapsed re-anchored to the new start

    clickButton(el, "Stop");
    fixture.detectChanges();
    await flush();
    const rows = await exec.select(
      "SELECT started_at, duration FROM time_entries",
    );
    expect(rows).toEqual([
      {
        started_at: toLocalIso(new Date(newStart)), // corrected start is what the entry records
        duration: expect.any(Number),
      },
    ]);
    expect(rows[0].duration).toBeGreaterThanOrEqual(69); // ~1 m 10 s, incl. edit time
  });

  it("clicking away from the open start-time editor closes it; clicks inside the input do not", async () => {
    const started = Date.now() - 61_000;
    await exec.execute(
      "INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at) VALUES (1, 'work', '[]', NULL, ?)",
      [started],
    );
    const fixture = await createHeader();
    const timer = TestBed.inject(Timer);
    await timer.restore();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    const openEditor = async (): Promise<HTMLInputElement> => {
      (
        el.querySelector('button[aria-label="Edit start time"]') as HTMLElement
      ).click();
      await flush();
      fixture.detectChanges();
      return el.querySelector(
        'input[type="datetime-local"]',
      ) as HTMLInputElement;
    };

    // The editor opens unfocused — a click anywhere outside closes it anyway,
    // because the dismissal listens on the document, not on blur.
    let input = await openEditor();
    expect(input).toBeTruthy();
    document.body.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true }),
    );
    await flush();
    fixture.detectChanges();
    expect(input.isConnected).toBe(false);
    expect(
      el.querySelector('button[aria-label="Edit start time"]'),
    ).toBeTruthy();

    // A click inside the input (caret, native picker) leaves the editor open.
    input = await openEditor();
    input.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await flush();
    fixture.detectChanges();
    expect(input.isConnected).toBe(true);
  });

  it("clicking away from an edited start-time editor applies the new start", async () => {
    const started = Date.now() - 61_000;
    await exec.execute(
      "INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at) VALUES (1, 'work', '[]', NULL, ?)",
      [started],
    );
    const fixture = await createHeader();
    const timer = TestBed.inject(Timer);
    await timer.restore();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    (
      el.querySelector('button[aria-label="Edit start time"]') as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();
    const input = el.querySelector(
      'input[type="datetime-local"]',
    ) as HTMLInputElement;

    const newStart = Date.now() - 70_000;
    input.value = toLocalInput(newStart);
    // the outside click commits like the blur it stands in for
    document.body.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true }),
    );
    await flush();
    fixture.detectChanges();

    expect(input.isConnected).toBe(false);
    // running_session keeps epoch ms; the input round-trip truncates to seconds
    const rows = await exec.select("SELECT started_at FROM running_session");
    expect(rows[0].started_at).toBe(new Date(toLocalInput(newStart)).getTime());
  });

  it("the Tags button opens the tag manager with usage counts", async () => {
    await seedTaggedEntry("work");
    await seedTaggedEntry("work");

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const dlg = await openTagManager(el, fixture);

    expect(dlg.textContent).toContain("Tags");
    const row = dlg.querySelector('[aria-label="Select work"]');
    expect(row).toBeTruthy();
    expect(row?.textContent).toContain("work");
    expect(row?.textContent).toContain("2"); // usage count on the row
  });

  it("switches the project while running; 'No project' clears it", async () => {
    await exec.execute("INSERT INTO projects (name) VALUES ('ACME'), ('Beta')");
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    clickButton(el, "Start");
    await flush(); // start is async: the run goes live once the session row lands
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
      'input[placeholder^="Description"]',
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
    fixture.detectChanges();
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

  it("suggestions span the full history, not just the loaded window", async () => {
    await exec.execute("INSERT INTO projects (name) VALUES ('ACME')");
    const p = await exec.select<{ id: number }>(
      "SELECT id FROM projects WHERE name = 'ACME'",
    );
    const old = new Date();
    old.setDate(old.getDate() - (WINDOW_DAYS + 10));
    old.setHours(9, 0, 0, 0);
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration, project_id) VALUES ('ancient', ?, 60, ?)",
      [toLocalIso(old), p[0].id],
    );

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    expect(store.entries()).toHaveLength(0); // the window is empty

    const input = el.querySelector(
      'input[placeholder^="Description"]',
    ) as HTMLInputElement;
    input.value = "anc";
    input.dispatchEvent(new Event("focus"));
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    const row = el.querySelector(
      '[role="listbox"] [role="option"] button',
    ) as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.textContent).toContain("ancient");
    expect(row.textContent).toContain("ACME");
  });

  it("the Projects button opens the project manager with usage counts", async () => {
    await seedProjectedEntry("ACME");
    await seedProjectedEntry("ACME");

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const dlg = await openProjectManager(el, fixture);

    expect(dlg.textContent).toContain("Projects");
    const row = dlg.querySelector('[aria-label="Select ACME"]');
    expect(row).toBeTruthy();
    expect(row?.textContent).toContain("ACME");
    expect(row?.textContent).toContain("2"); // usage count on the row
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

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const dlg = await openProjectManager(el, fixture);
    selectRow(dlg, "ACME");
    await flush();
    clickButton(dlg, "Delete project");
    await flush();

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
    expect(store.projects()).toHaveLength(0); // the store reloaded with the deletion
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

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const dlg = await openTagManager(el, fixture);
    selectRow(dlg, "work");
    await flush();

    const input = renameInput(dlg);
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
    expect(store.tags().map((t) => t.label)).toEqual(["Office"]); // entry list reads the renamed tag
  });

  it("deleting a tag confirms with its usage count, and entries survive untagged", async () => {
    await seedTaggedEntry("work");
    await seedTaggedEntry("work");

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const dlg = await openTagManager(el, fixture);
    selectRow(dlg, "work");
    await flush();
    clickButton(dlg, "Delete tag");
    await flush();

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
    expect(store.tags()).toHaveLength(0); // the store reloaded with the deletion
  });

  it("shows the day total by default; clicking cycles day → week → month → day", async () => {
    const now = new Date();
    // 1 h today
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('today', ?, ?)",
      [toLocalIso(now), 3600],
    );
    // 2 h on another day of this week
    const weekDay = new Date(now);
    weekDay.setDate(weekDay.getDate() + (now.getDay() === 1 ? 1 : -1));
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('week', ?, ?)",
      [toLocalIso(weekDay), 7200],
    );
    // 3 h in this month but outside this week (1st, or the last day if the 1st sits in this week)
    const monthDay = new Date(now.getFullYear(), now.getMonth(), 1);
    const weekStart = new Date(now);
    weekStart.setDate(weekStart.getDate() - ((now.getDay() + 6) % 7));
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekEnd.getDate() + 6);
    const monthOnly =
      monthDay >= weekStart && monthDay <= weekEnd
        ? new Date(now.getFullYear(), now.getMonth() + 1, 0)
        : monthDay;
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('month', ?, ?)",
      [toLocalIso(monthOnly), 10800],
    );

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const btn = [...el.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("total:"),
    ) as HTMLElement;
    const label = () => btn.textContent?.replace(/\s+/g, " ").trim();

    // distinct totals prove the three states are not aliases
    const dayS = store.dayTotal();
    const weekS = store.weekTotal();
    const monthS = store.monthTotal();
    expect(dayS).toBeLessThan(weekS);
    expect(weekS).toBeLessThan(monthS);

    expect(label()).toBe(`Day total: ${durationHms(dayS)}`);
    btn.click();
    fixture.detectChanges();
    expect(label()).toBe(`Week total: ${durationHms(weekS)}`);
    btn.click();
    fixture.detectChanges();
    expect(label()).toBe(`Month total: ${durationHms(monthS)}`);
    btn.click();
    fixture.detectChanges();
    expect(label()).toBe(`Day total: ${durationHms(dayS)}`);
  });

  it("live-updates the total while a run is active and does not double-count on stop", async () => {
    fakeNow = Date.now();
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('today', ?, 3600)",
      [toLocalIso(new Date())],
    );

    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const btn = [...el.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("total:"),
    ) as HTMLElement;
    const label = () => btn.textContent?.replace(/\s+/g, " ").trim();
    const timer = TestBed.inject(Timer);

    expect(label()).toBe(`Day total: ${durationHms(3600)}`);

    await timer.start("live");
    fakeNow += 90_000;
    timer.tick();
    fixture.detectChanges();
    expect(label()).toBe(`Day total: ${durationHms(3600 + 90)}`);

    btn.click(); // → week: the run started today, so it is live there too
    fixture.detectChanges();
    expect(label()).toBe(`Week total: ${durationHms(3600 + 90)}`);
    btn.click();
    btn.click(); // → day again

    await timer.stop();
    await flush();
    fixture.detectChanges();
    // the run is persisted and live is 0: the total stays continuous
    expect(label()).toBe(`Day total: ${durationHms(3600 + 90)}`);
  });

  it("New entry opens the add dialog seeded with today's append point; Add stays disabled until an end time or duration is set", async () => {
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('morning', ?, 3600)",
      [isoAtToday("09:00")], // ends 10:00
    );
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;

    clickButton(el, "New entry");
    await flush();
    fixture.detectChanges();

    const dlg = dialogRoot();
    expect(dlg.textContent).toContain("New entry");
    expect(dlg.textContent).not.toContain("Delete");
    expect(dlg.textContent).toContain("Set an end time or a duration");
    expect(dialogButton("Add").disabled).toBe(true);
    // the append point is the day's last entry's end, shown and editable
    const startInput = dlg.querySelector(
      'input[aria-label="start time"]',
    ) as HTMLInputElement;
    expect(startInput.value).toBe("10:00");

    // an end time sets the duration (10:00 -> 12:00)
    const endInput = dlg.querySelector(
      'input[aria-label="end time"]',
    ) as HTMLInputElement;
    endInput.value = "12:00";
    endInput.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();
    expect(dialogButton("Add").disabled).toBe(false);
    expect(
      (dlg.querySelector('input[aria-label="duration"]') as HTMLInputElement)
        .value,
    ).toBe("02:00:00");

    dialogButton("Add").click();
    await flush();
    fixture.detectChanges();
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();

    const rows = await entryRows();
    expect(rows).toHaveLength(2); // seeded + created
    const created = rows.find((r) => r.description === "");
    expect(created).toBeTruthy();
    expect(created!.started_at.slice(11, 16)).toBe("10:00");
    expect(created!.duration).toBe(7200);
  });

  it("with no entries on the day the add dialog starts at 00:00; a duration seeds the end and saves", async () => {
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;

    clickButton(el, "New entry");
    await flush();
    fixture.detectChanges();

    const dlg = dialogRoot();
    const startInput = dlg.querySelector(
      'input[aria-label="start time"]',
    ) as HTMLInputElement;
    expect(startInput.value).toBe("00:00");
    expect(dialogButton("Add").disabled).toBe(true);

    const durInput = dlg.querySelector(
      'input[aria-label="duration"]',
    ) as HTMLInputElement;
    durInput.value = "01:30:00";
    durInput.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();
    expect(dialogButton("Add").disabled).toBe(false);
    expect(
      (dlg.querySelector('input[aria-label="end time"]') as HTMLInputElement)
        .value,
    ).toBe("01:30");

    dialogButton("Add").click();
    await flush();
    fixture.detectChanges();
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();

    const rows = await exec.select<{ started_at: string; duration: number }>(
      "SELECT started_at, duration FROM time_entries",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].started_at.slice(11, 16)).toBe("00:00");
    expect(rows[0].duration).toBe(5400);
  });

  it("changing the start day re-seeds the append point to that day's last entry", async () => {
    const now = new Date();
    const prevMid = new Date(now.getFullYear(), now.getMonth() - 1, 15); // mid-month, last month
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('today', ?, 3600)",
      [isoAt(new Date(), "09:00")], // ends 10:00 -> today's append point
    );
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('past', ?, 5400)",
      [isoAt(prevMid, "14:00")], // ends 15:30 -> the past day's append point
    );
    const fixture = await createHeader();
    const el = fixture.nativeElement as HTMLElement;
    const settled = async () => {
      await flush();
      await flush();
      fixture.detectChanges();
    };
    const cal = () =>
      document.querySelector('[data-slot="calendar"]') as HTMLElement;
    const startInput = () =>
      dialogRoot().querySelector(
        'input[aria-label="start time"]',
      ) as HTMLInputElement;

    clickButton(el, "New entry");
    await settled();
    expect(startInput().value).toBe("10:00"); // seeded with today's append point

    // open the start calendar, step back a month, pick the 15th
    [...dialogRoot().querySelectorAll("button")]
      .find((b) => b.getAttribute("aria-label") === "Pick start day")!
      .click();
    await settled();
    expect(cal()).toBeTruthy();

    [...cal().querySelectorAll("button")]
      .find((b) => b.getAttribute("aria-label") === "Go to the previous month")!
      .click();
    await settled();

    const day15 = [...cal().querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "15",
    );
    if (!day15) throw new Error("day 15 cell not found");
    day15.click();
    await settled();

    expect(startInput().value).toBe("15:30"); // re-seeded to the past day's append point, not today's 10:00
  });

  // --- Jira key: the optional field before the description (mode-gated) ----

  describe("Jira key", () => {
    /** Deterministic Jira connection for the split-list tests (ticket 04):
     *  PAT connected, empty cache, a successful empty revalidate. */
    beforeEach(() => {
      const jira = TestBed.inject(JiraService);
      jest.spyOn(jira, "patStatus").mockResolvedValue({
        connected: true,
        last4: null,
      });
      jest.spyOn(jira, "swrAssignedIssues").mockReturnValue({
        stale: Promise.resolve([]),
        revalidate: Promise.resolve([]),
      });
    });

    async function startRunning() {
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      clickButton(el, "Start");
      await flush(); // start is async: the run goes live once the session row lands
      fixture.detectChanges();
      return { fixture, el };
    }

    function keyInput(el: HTMLElement): HTMLInputElement {
      const input = el.querySelector('input[aria-label="Jira key"]');
      if (!input) throw new Error("Jira key input not found");
      return input as HTMLInputElement;
    }

    it("mode off: no key field while running", async () => {
      const { el } = await startRunning();
      expect(el.querySelector('input[aria-label="Jira key"]')).toBeNull();
    });
    it("mode on: the resolved ticket info shows on its own row under the inputs (no overlay), with an (i) icon and a structured hover tooltip", async () => {
      jest
        .spyOn(TestBed.inject(JiraService), "issueValidation")
        .mockResolvedValue({
          state: "ok",
          summary: "Fix the bug",
          status: "In Progress",
        });
      settings.setJiraMode(true);
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      const input = keyInput(el);
      input.value = "abc-12";
      input.dispatchEvent(new Event("input"));
      await flush();
      input.dispatchEvent(new Event("blur"));
      await flush();
      fixture.detectChanges();
      const group = el.querySelector("span.group") as HTMLElement | null;
      expect(group).toBeTruthy();
      const flat = group?.textContent?.replace(/\s+/g, " ") ?? "";
      expect(flat).toContain("Fix the bug");
      expect(flat).toContain("· In Progress");
      expect(group?.querySelector("svg")).toBeTruthy(); // the (i) icon
      // one unbreakable line: the text truncates instead of wrapping
      expect(group?.querySelector("span.min-w-0")?.className).toContain(
        "truncate",
      );
      const tooltip = group?.querySelector(
        "span.pointer-events-none",
      ) as HTMLElement | null;
      expect(tooltip?.className).toContain("hidden"); // hidden until hover
      expect(tooltip?.textContent).toContain("Status: In Progress");
      // the old absolute overlay that covered the history is gone
      expect(el.querySelector("div.absolute.z-40")).toBeNull();
    });

    it("mode on + running: the key field appears before the description; a valid key stops as UPPERCASE; the header has no `|` separator", async () => {
      settings.setJiraMode(true);
      const { fixture, el } = await startRunning();
      const input = keyInput(el);
      expect(input).toBeTruthy();
      // the `|` separator exists only in the history row display, never in
      // the header
      const sep = () =>
        input.parentElement
          ?.querySelector("span[aria-hidden='true']")
          ?.textContent?.trim();
      expect(sep()).toBeUndefined();
      input.value = "abc-12";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();
      expect(sep()).toBeUndefined(); // no separator with a non-empty key either
      clickButton(el, "Stop");
      fixture.detectChanges();
      await flush();
      const rows = await exec.select<{
        jira_key: string | null;
        description: string;
      }>("SELECT jira_key, description FROM time_entries");
      expect(rows).toEqual([{ jira_key: "ABC-12", description: "" }]);
    });

    it("mode on + idle: the key field is shown even without a running timer; the pending key flows into Start", async () => {
      settings.setJiraMode(true);
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      const input = keyInput(el); // idle: the field is there
      input.value = "abc-12";
      input.dispatchEvent(new Event("input"));
      await flush();
      clickButton(el, "Start");
      await flush();
      fixture.detectChanges();
      expect(keyInput(el).value).toBe("abc-12"); // the run carries the pending key
      clickButton(el, "Stop");
      await flush();
      const rows = await exec.select<{
        jira_key: string | null;
        description: string;
      }>("SELECT jira_key, description FROM time_entries");
      expect(rows).toEqual([{ jira_key: "ABC-12", description: "" }]);
    });

    it("mode on: after Stop the key is cleared from the field (with the identity check)", async () => {
      settings.setJiraMode(true);
      const { fixture, el } = await startRunning();
      const input = keyInput(el);
      input.value = "ABC-4";
      input.dispatchEvent(new Event("input"));
      await flush();
      clickButton(el, "Stop");
      await flush();
      fixture.detectChanges();
      expect(keyInput(el).value).toBe("");
    });

    it("an invalid key highlights the field, is discarded on stop, the rest is saved", async () => {
      settings.setJiraMode(true);
      const { fixture, el } = await startRunning();
      const input = keyInput(el);
      input.value = "no key";
      input.dispatchEvent(new Event("input"));
      fixture.detectChanges();
      expect(input.getAttribute("data-spartan-invalid")).toBe("true");
      // a valid key clears the error highlight
      input.value = "ABC-1";
      input.dispatchEvent(new Event("input"));
      fixture.detectChanges();
      expect(input.getAttribute("data-spartan-invalid")).toBeNull();
      input.value = "no key";
      input.dispatchEvent(new Event("input"));
      // a description rides along and must be saved
      const desc = el.querySelector(
        'input[placeholder="no description ..."]',
      ) as HTMLInputElement;
      desc.value = "the rest";
      desc.dispatchEvent(new Event("input"));
      await flush();
      clickButton(el, "Stop");
      fixture.detectChanges();
      await flush();
      const rows = await exec.select<{
        jira_key: string | null;
        description: string;
      }>("SELECT jira_key, description FROM time_entries");
      expect(rows).toEqual([{ jira_key: null, description: "the rest" }]);
    });

    it("empty key is valid (no error) and stores NULL", async () => {
      settings.setJiraMode(true);
      const { fixture, el } = await startRunning();
      const input = keyInput(el);
      expect(input.getAttribute("data-spartan-invalid")).toBeNull();
      clickButton(el, "Stop");
      fixture.detectChanges();
      await flush();
      const rows = await exec.select<{ jira_key: string | null }>(
        "SELECT jira_key FROM time_entries",
      );
      expect(rows).toEqual([{ jira_key: null }]);
    });

    it("key input: suggests existing keys, ArrowDown + Enter starts the run with the highlighted key", async () => {
      settings.setJiraMode(true);
      await exec.execute(
        "INSERT INTO time_entries (description, started_at, duration, jira_key) VALUES ('deep work', '2026-10-01T09:00:00+02:00', 60, 'ABC-7')",
      );
      await exec.execute(
        "INSERT INTO time_entries (description, started_at, duration, jira_key) VALUES ('other', '2026-10-01T10:00:00+02:00', 60, 'ABC-8')",
      );
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      const input = keyInput(el);
      input.dispatchEvent(new Event("focus"));
      input.value = "abc";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      const list = el.querySelector("ul[role='listbox']") as HTMLElement;
      expect(list).toBeTruthy();
      const options = [...list.querySelectorAll("li[role='option']")];
      expect(options.map((o) => o.textContent?.trim())).toEqual([
        "ABC-8",
        "ABC-7",
      ]); // unique, newest first, keys only

      // ArrowDown to the second key, Enter: applies it and starts the run
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        }),
      );
      fixture.detectChanges();
      expect(options[1].getAttribute("aria-selected")).toBe("true");
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
      await flush();
      fixture.detectChanges();
      expect(keyInput(el).value).toBe("ABC-7");

      clickButton(el, "Stop");
      await flush();
      const rows = await exec.select<{ jira_key: string | null }>(
        "SELECT jira_key FROM time_entries ORDER BY id",
      );
      expect(rows).toEqual([
        { jira_key: "ABC-7" },
        { jira_key: "ABC-8" },
        { jira_key: "ABC-7" }, // the new run carries the picked key
      ]);
    });

    it("picking a suggestion adopts its key onto the running entry (mode on)", async () => {
      settings.setJiraMode(true);
      await exec.execute(
        "INSERT INTO time_entries (description, started_at, duration, jira_key) VALUES ('deep work', '2026-10-01T09:00:00+02:00', 60, 'ABC-7')",
      );
      const { fixture, el } = await startRunning();
      const desc = el.querySelector(
        'input[placeholder="no description ..."]',
      ) as HTMLInputElement;
      desc.dispatchEvent(new Event("focus"));
      desc.value = "deep";
      desc.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      const row = el.querySelector(
        "ul[role='listbox'] li[role='option'] button",
      ) as HTMLElement;
      expect(row.textContent).toContain("ABC-7"); // key shows next to the chips
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();
      expect(keyInput(el).value).toBe("ABC-7"); // adopted onto the running entry
    });

    it("picking a suggestion while idle starts the run with its key (mode on)", async () => {
      settings.setJiraMode(true);
      await exec.execute(
        "INSERT INTO time_entries (description, started_at, duration, jira_key) VALUES ('deep work', '2026-10-01T09:00:00+02:00', 60, 'ABC-7')",
      );
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      const desc = el.querySelector(
        'input[placeholder^="Description"]',
      ) as HTMLInputElement;
      desc.dispatchEvent(new Event("focus"));
      desc.value = "deep";
      desc.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      const row = el.querySelector(
        "ul[role='listbox'] li[role='option'] button",
      ) as HTMLElement;
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();
      expect(keyInput(el).value).toBe("ABC-7"); // the run carries the picked key

      clickButton(el, "Stop");
      fixture.detectChanges();
      await flush();
      const rows = await exec.select<{ jira_key: string | null }>(
        "SELECT jira_key FROM time_entries ORDER BY id",
      );
      expect(rows).toEqual([{ jira_key: "ABC-7" }, { jira_key: "ABC-7" }]);
    });

    it("picking a keyless suggestion clears the running entry's key (mode on)", async () => {
      settings.setJiraMode(true);
      await exec.execute(
        "INSERT INTO time_entries (description, started_at, duration) VALUES ('team sync', '2026-10-01T09:00:00+02:00', 60)",
      );
      const { fixture, el } = await startRunning();
      const key = keyInput(el);
      key.value = "ABC-9";
      key.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();
      expect(key.value).toBe("ABC-9");
      const desc = el.querySelector(
        'input[placeholder="no description ..."]',
      ) as HTMLInputElement;
      desc.dispatchEvent(new Event("focus"));
      desc.value = "team";
      desc.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      const row = el.querySelector(
        "ul[role='listbox'] li[role='option'] button",
      ) as HTMLElement;
      expect(row.textContent).toContain("team sync");
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();
      expect(keyInput(el).value).toBe(""); // the keyless pick clears the key

      clickButton(el, "Stop");
      fixture.detectChanges();
      await flush();
      const rows = await exec.select<{ jira_key: string | null }>(
        "SELECT jira_key FROM time_entries ORDER BY id",
      );
      expect(rows).toEqual([{ jira_key: null }, { jira_key: null }]);
    });

    it("picking a keyless suggestion while idle starts the run without a key (mode on)", async () => {
      settings.setJiraMode(true);
      await exec.execute(
        "INSERT INTO time_entries (description, started_at, duration) VALUES ('team sync', '2026-10-01T09:00:00+02:00', 60)",
      );
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      const desc = el.querySelector(
        'input[placeholder^="Description"]',
      ) as HTMLInputElement;
      desc.dispatchEvent(new Event("focus"));
      desc.value = "team";
      desc.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      const row = el.querySelector(
        "ul[role='listbox'] li[role='option'] button",
      ) as HTMLElement;
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();
      expect(keyInput(el).value).toBe("");

      clickButton(el, "Stop");
      fixture.detectChanges();
      await flush();
      const rows = await exec.select<{
        jira_key: string | null;
        description: string;
      }>("SELECT jira_key, description FROM time_entries ORDER BY id");
      expect(rows[rows.length - 1]).toEqual({
        jira_key: null,
        description: "team sync",
      });
    });
    it("focus opens the split suggestion: history keys above, cached assigned rows `KEY — Summary` below the separator (mode on)", async () => {
      settings.setJiraMode(true);
      await exec.execute(
        "INSERT INTO time_entries (description, started_at, duration, jira_key) VALUES ('deep work', '2026-10-01T09:00:00+02:00', 60, 'ABC-7')",
      );
      await exec.execute(
        "INSERT INTO jira_assigned_issues (issue_key, summary, status, project_key, updated, fetched_at, assigned) VALUES ('JIR-1', 'Fix the leak', 'To Do', 'JIR', '2026-10-01T08:00:00+00:00', '2026-10-01T08:00:00+00:00', 1), ('JIR-2', 'Write docs', 'In Progress', 'JIR', '2026-10-01T07:00:00+00:00', '2026-10-01T08:00:00+00:00', 1)",
      );
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      keyInput(el).dispatchEvent(new Event("focus"));
      await flush();
      await flush(); // stale read + revalidate + cache reload
      fixture.detectChanges();
      const list = el.querySelector("ul[role='listbox']") as HTMLElement;
      expect(
        [...list.querySelectorAll("li[role='option']")].map((o) =>
          o.textContent?.trim(),
        ),
      ).toEqual([
        "ABC-7",
        "JIR-1 — Fix the leak",
        "JIR-2 — Write docs",
        "more…",
      ]);
      expect(list.querySelector("li[aria-hidden='true']")).toBeTruthy(); // separator
    });
    it("picking an assigned row starts the run with the key only — no summary prefill (mode on)", async () => {
      settings.setJiraMode(true);
      await exec.execute(
        "INSERT INTO jira_assigned_issues (issue_key, summary, status, project_key, updated, fetched_at, assigned) VALUES ('JIR-1', 'Fix the leak', 'To Do', 'JIR', '2026-10-01T08:00:00+00:00', '2026-10-01T08:00:00+00:00', 1)",
      );
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      keyInput(el).dispatchEvent(new Event("focus"));
      await flush();
      await flush();
      fixture.detectChanges();
      const row = [
        ...el.querySelectorAll("ul[role='listbox'] li[role='option'] button"),
      ].find((b) => b.textContent?.includes("JIR-1")) as HTMLElement;
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();
      expect(keyInput(el).value).toBe("JIR-1"); // the key rides onto the run
      const desc = el.querySelector(
        'input[placeholder="no description ..."]',
      ) as HTMLInputElement;
      expect(desc.value).toBe(""); // no summary prefill
      expect(el.querySelector('button[aria-label="Stop"]')).toBeTruthy(); // started
      clickButton(el, "Stop");
      await flush();
      const rows = await exec.select<{
        jira_key: string | null;
        description: string;
      }>("SELECT jira_key, description FROM time_entries");
      expect(rows).toEqual([{ jira_key: "JIR-1", description: "" }]);
    });
    it("a key row shows the previously assigned project; picking rides it onto the run (mode on)", async () => {
      settings.setJiraMode(true);
      await exec.execute("INSERT OR IGNORE INTO projects (name) VALUES ('P1')");
      const p = await exec.select<{ id: number }>(
        "SELECT id FROM projects WHERE name = 'P1'",
      );
      const projectId = p[0].id;
      await exec.execute(
        "INSERT INTO time_entries (description, started_at, duration, jira_key, project_id) VALUES ('deep work', '2026-10-01T09:00:00+02:00', 60, 'ABC-7', ?)",
        [projectId],
      );
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      const input = keyInput(el);
      input.dispatchEvent(new Event("focus"));
      input.value = "abc";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      const option = el.querySelector(
        "ul[role='listbox'] li[role='option']",
      ) as HTMLElement;
      expect(option.textContent).toContain("ABC-7");
      expect(option.textContent).toContain("P1"); // the row's project badge

      const row = option.querySelector("button") as HTMLElement;
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();
      expect(keyInput(el).value).toBe("ABC-7");
      const picker = el.querySelector("app-project-picker") as HTMLElement;
      expect(picker.textContent).toContain("P1"); // the project rides onto the run
      expect(el.querySelector('button[aria-label="Stop"]')).toBeTruthy(); // started

      clickButton(el, "Stop");
      await flush();
      const rows = await exec.select<{
        jira_key: string | null;
        project_id: number | null;
      }>("SELECT jira_key, project_id FROM time_entries ORDER BY id");
      expect(rows).toEqual([
        { jira_key: "ABC-7", project_id: projectId },
        // the new run carries key AND project
        { jira_key: "ABC-7", project_id: projectId },
      ]);
    });
    it("picking a key suggestion while running applies the previously assigned project (mode on)", async () => {
      settings.setJiraMode(true);
      await exec.execute("INSERT OR IGNORE INTO projects (name) VALUES ('P2')");
      const p = await exec.select<{ id: number }>(
        "SELECT id FROM projects WHERE name = 'P2'",
      );
      const projectId = p[0].id;
      await exec.execute(
        "INSERT INTO time_entries (description, started_at, duration, jira_key, project_id) VALUES ('deep work', '2026-10-01T09:00:00+02:00', 60, 'ABC-7', ?)",
        [projectId],
      );
      const { fixture, el } = await startRunning();
      const input = keyInput(el);
      input.dispatchEvent(new Event("focus"));
      input.value = "abc";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      const option = el.querySelector(
        "ul[role='listbox'] li[role='option']",
      ) as HTMLElement;
      expect(option.textContent).toContain("ABC-7");
      expect(option.textContent).toContain("P2");
      (option.querySelector("button") as HTMLElement).dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
      await flush();
      fixture.detectChanges();
      expect(keyInput(el).value).toBe("ABC-7");
      const picker = el.querySelector("app-project-picker") as HTMLElement;
      expect(picker.textContent).toContain("P2"); // applied to the running entry

      clickButton(el, "Stop");
      await flush();
      const rows = await exec.select<{
        jira_key: string | null;
        project_id: number | null;
      }>("SELECT jira_key, project_id FROM time_entries ORDER BY id");
      expect(rows[rows.length - 1]).toEqual({
        jira_key: "ABC-7",
        project_id: projectId, // the running entry kept the applied project
      });
    });
    it("picking an assigned row with no project hint while running keeps the run's project (mode on)", async () => {
      // regression: the hint-less pick used to clear the project the Jira
      // rules had applied for this very key moments before
      settings.setJiraMode(true);
      await exec.execute("INSERT INTO projects (name) VALUES ('P3')");
      await exec.execute(
        "INSERT INTO jira_assigned_issues (issue_key, summary, status, project_key, updated, fetched_at, assigned) VALUES ('JIR-1', 'Fix the leak', 'To Do', 'JIR', '2026-10-01T08:00:00+00:00', '2026-10-01T08:00:00+00:00', 1)",
      );
      const { fixture, el } = await startRunning();
      clickButton(el, "Add project");
      await flush();
      fixture.detectChanges();
      await pickProjectRow("P3");
      fixture.detectChanges();
      // a rule-free assigned row: never booked here, no rule → no hint
      keyInput(el).dispatchEvent(new Event("focus"));
      await flush();
      await flush();
      fixture.detectChanges();
      const row = [
        ...el.querySelectorAll("ul[role='listbox'] li[role='option'] button"),
      ].find((b) => b.textContent?.includes("JIR-1")) as HTMLElement;
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();
      expect(keyInput(el).value).toBe("JIR-1"); // the key still rides along
      const picker = el.querySelector("app-project-picker") as HTMLElement;
      expect(picker.textContent).toContain("P3"); // and the project is kept
    });
    it("an assigned row shows the project its Jira rule maps the key to; picking rides it onto the run (mode on)", async () => {
      settings.setJiraMode(true);
      await exec.execute("INSERT INTO projects (name) VALUES ('P4')");
      const p = await exec.select<{ id: number }>(
        "SELECT id FROM projects WHERE name = 'P4'",
      );
      await TestBed.inject(JiraRulesService).saveRules([
        { projectKey: "JIR", projectId: p[0].id, tagSources: [] },
      ]);
      // the rule's apply resolves without a network round-trip
      jest
        .spyOn(TestBed.inject(JiraRulesService), "discoverFieldValues")
        .mockResolvedValue([]);
      await exec.execute(
        "INSERT INTO jira_assigned_issues (issue_key, summary, status, project_key, updated, fetched_at, assigned) VALUES ('JIR-1', 'Fix the leak', 'To Do', 'JIR', '2026-10-01T08:00:00+00:00', '2026-10-01T08:00:00+00:00', 1)",
      );
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      keyInput(el).dispatchEvent(new Event("focus"));
      await flush();
      await flush();
      fixture.detectChanges();
      const row = [
        ...el.querySelectorAll("ul[role='listbox'] li[role='option'] button"),
      ].find((b) => b.textContent?.includes("JIR-1")) as HTMLElement;
      expect(row.textContent).toContain("P4"); // the rule's project badges the row
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();
      expect(keyInput(el).value).toBe("JIR-1");
      const picker = el.querySelector("app-project-picker") as HTMLElement;
      expect(picker.textContent).toContain("P4"); // the pick rides the rule's project
      clickButton(el, "Stop");
      await flush();
      const rows = await exec.select<{
        jira_key: string | null;
        project_id: number | null;
      }>("SELECT jira_key, project_id FROM time_entries ORDER BY id");
      expect(rows).toEqual([{ jira_key: "JIR-1", project_id: p[0].id }]);
    });
    it("nothing assigned: 'Nichts zugewiesen' and the more… row is hidden (mode on)", async () => {
      settings.setJiraMode(true);
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      keyInput(el).dispatchEvent(new Event("focus"));
      await flush();
      await flush();
      fixture.detectChanges();
      const list = el.querySelector("ul[role='listbox']") as HTMLElement;
      expect(list.textContent).toContain("Nichts zugewiesen");
      expect(list.querySelectorAll("li[role='option']")).toHaveLength(0); // no action row
    });
    it("fetch failed without cache rows: 'Laden fehlgeschlagen', more… stays reachable (mode on)", async () => {
      settings.setJiraMode(true);
      jest
        .spyOn(TestBed.inject(JiraService), "swrAssignedIssues")
        .mockReturnValue({
          stale: Promise.resolve([]),
          revalidate: Promise.reject(new Error("boom")),
        });
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      keyInput(el).dispatchEvent(new Event("focus"));
      await flush();
      await flush();
      fixture.detectChanges();
      const list = el.querySelector("ul[role='listbox']") as HTMLElement;
      expect(list.textContent).toContain("Laden fehlgeschlagen");
      expect(
        [...list.querySelectorAll("li[role='option']")].map((o) =>
          o.textContent?.trim(),
        ),
      ).toEqual(["more…"]); // still opens the dialog with retry
    });
    it("no PAT: the assigned section is the single 'Jira verbinden' row; clicking it opens the Jira settings (mode on)", async () => {
      jest
        .spyOn(TestBed.inject(JiraService), "patStatus")
        .mockResolvedValue({ connected: false, last4: null });
      settings.setJiraMode(true);
      const fixture = await createHeader();
      const el = fixture.nativeElement as HTMLElement;
      keyInput(el).dispatchEvent(new Event("focus"));
      await flush();
      fixture.detectChanges();
      const list = el.querySelector("ul[role='listbox']") as HTMLElement;
      expect(
        [...list.querySelectorAll("li[role='option']")].map((o) =>
          o.textContent?.trim(),
        ),
      ).toEqual(["Jira verbinden"]); // no history entries, no more…
      const cta = [...list.querySelectorAll("li[role='option'] button")].find(
        (b) => b.textContent?.trim() === "Jira verbinden",
      ) as HTMLElement;
      cta.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();
      expect(dialogRoot()).toBeTruthy(); // the settings dialog opened
    });
  });
});
