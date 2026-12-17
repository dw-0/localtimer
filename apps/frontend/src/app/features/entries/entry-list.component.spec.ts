import { TestBed } from "@angular/core/testing";
import { toast } from "@spartan-ng/brain/sonner";
import {
  dialogButton,
  dialogInput,
  dialogRoot,
  waitFor,
} from "../../../../test-utils/dialog";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { toLocalIso } from "../../../app/core/time";
import { jiraOutOfDate } from "../../../data/domain";
import { EntriesService, WINDOW_DAYS } from "../../../data/entries.service";
import { EXECUTOR } from "../../../data/executor";
import {
  JiraService,
  type FieldValueCandidate,
} from "../../../data/jira.service";
import { writeJiraRules } from "../../../data/settings-codec";
import { SettingsService } from "../../../data/settings.service";
import { TimeStore } from "../../../data/time-store";
import { AppSettings } from "../settings/app-settings";
import { Timer } from "../timer/timer";
import { endSeconds } from "./entry-edit-dialog.component";
import { EntryList } from "./entry-list.component";

jest.mock("@spartan-ng/brain/sonner", () => ({
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn() },
}));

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

/** A context-menu item rendered in the CDK overlay (document.body). */
function bodyMenuButton(label: string): HTMLButtonElement {
  const btn = [...document.body.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!btn) throw new Error(`menu button "${label}" not found`);
  return btn;
}

/** Minimal IntersectionObserver stand-in: JSDOM has none. observe() only
 *  registers the target — the test fires the intersection itself, so the load
 *  it triggers can never race the assertions that run before it. */
class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  observed: Element[] = [];
  constructor(
    private cb: IntersectionObserverCallback,
    _opts?: IntersectionObserverInit,
  ) {
    FakeIntersectionObserver.instances.push(this);
  }
  observe(t: Element): void {
    this.observed.push(t);
  }
  unobserve(t: Element): void {
    this.observed = this.observed.filter((e) => e !== t);
  }
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  /** Deliver an intersecting entry for every observed target. */
  fire(): void {
    this.cb(
      this.observed.map(
        (t) =>
          ({ isIntersecting: true, target: t }) as IntersectionObserverEntry,
      ),
      this as unknown as IntersectionObserver,
    );
  }
}

/** Local-offset ISO for `offsetDays` days ago at local time "HH:MM". */
function isoAt(offsetDays: number, hm: string): string {
  const d = new Date();
  d.setDate(d.getDate() - offsetDays);
  const [h, m] = hm.split(":").map(Number);
  d.setHours(h, m, 0, 0);
  return toLocalIso(d);
}

async function seedEntry(
  exec: NodeSqliteExecutor,
  description: string,
  startedAt: string,
  duration: number,
  tagLabel?: string,
  jiraKey?: string | null,
): Promise<number> {
  let tagId: number | null = null;
  if (tagLabel) {
    await exec.execute(
      "INSERT OR IGNORE INTO tags (label, color) VALUES (?, ?)",
      [tagLabel, "#3b82f6"],
    );
    const t = await exec.select<{ id: number }>(
      "SELECT id FROM tags WHERE label = ?",
      [tagLabel],
    );
    tagId = t[0].id;
  }
  const r = await exec.select<{ id: number }>(
    "INSERT INTO time_entries (description, started_at, duration, jira_key) VALUES (?, ?, ?, ?) RETURNING id",
    [description, startedAt, duration, jiraKey ?? null],
  );
  if (tagId !== null) {
    await exec.execute(
      "INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?)",
      [r[0].id, tagId],
    );
  }
  return r[0].id;
}

let exec: NodeSqliteExecutor;
let store: TimeStore;

async function seedProjectEntry(
  exec: NodeSqliteExecutor,
  description: string,
  startedAt: string,
  duration: number,
  projectLabel?: string,
): Promise<number> {
  let projectId: number | null = null;
  if (projectLabel) {
    await exec.execute(
      "INSERT OR IGNORE INTO projects (name, color) VALUES (?, ?)",
      [projectLabel, "#3b82f6"],
    );
    const p = await exec.select<{ id: number }>(
      "SELECT id FROM projects WHERE name = ?",
      [projectLabel],
    );
    projectId = p[0].id;
  }
  const r = await exec.select<{ id: number }>(
    "INSERT INTO time_entries (description, started_at, duration, project_id) VALUES (?, ?, ?, ?) RETURNING id",
    [description, startedAt, duration, projectId],
  );
  return r[0].id;
}

async function createList() {
  const fixture = TestBed.createComponent(EntryList);
  fixture.detectChanges();
  await flush(); // initial load
  fixture.detectChanges();
  return fixture;
}

/** An entry carrying both a project and a tag; returns all three ids. */
async function seedProjectTagEntry(
  exec: NodeSqliteExecutor,
  description: string,
  startedAt: string,
  duration: number,
  projectLabel: string,
  tagLabel: string,
): Promise<{ id: number; projectId: number; tagId: number }> {
  await exec.execute(
    "INSERT OR IGNORE INTO projects (name, color) VALUES (?, ?)",
    [projectLabel, "#22c55e"],
  );
  const p = await exec.select<{ id: number }>(
    "SELECT id FROM projects WHERE name = ?",
    [projectLabel],
  );
  await exec.execute(
    "INSERT OR IGNORE INTO tags (label, color) VALUES (?, ?)",
    [tagLabel, "#ef4444"],
  );
  const t = await exec.select<{ id: number }>(
    "SELECT id FROM tags WHERE label = ?",
    [tagLabel],
  );
  const r = await exec.select<{ id: number }>(
    "INSERT INTO time_entries (description, started_at, duration, project_id) VALUES (?, ?, ?, ?) RETURNING id",
    [description, startedAt, duration, p[0].id],
  );
  await exec.execute(
    "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)",
    [r[0].id, t[0].id],
  );
  return { id: r[0].id, projectId: p[0].id, tagId: t[0].id };
}

describe("EntryList", () => {
  let settings: AppSettings;

  beforeEach(async () => {
    stubMedia();
    exec = new NodeSqliteExecutor();
    FakeIntersectionObserver.instances = [];
    Object.assign(globalThis, {
      IntersectionObserver: FakeIntersectionObserver,
    });
    await TestBed.configureTestingModule({
      imports: [EntryList],
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    store = TestBed.inject(TimeStore);
    settings = TestBed.inject(AppSettings);
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, "IntersectionObserver");
  });

  it("shows the empty state when there are no entries", async () => {
    const el = (await createList()).nativeElement as HTMLElement;
    expect(el.textContent).toContain("No entries yet");
  });

  it("groups entries into day sections, newest first, with a per-day total", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    await seedEntry(exec, "focus", isoAt(0, "10:10"), 1800);
    await seedEntry(exec, "plan", isoAt(1, "08:30"), 1200);

    const el = (await createList()).nativeElement as HTMLElement;
    const days = [...el.querySelectorAll("section")];
    expect(days).toHaveLength(2);
    expect(days[0].textContent).toContain("Today");
    expect(days[0].textContent).toContain("01:30:00"); // 3600 + 1800
    expect(days[1].textContent).toContain("Yesterday");
    expect(days[1].textContent).toContain("00:20:00");
  });

  it("shows the day's billed total in brackets, in front of the raw total", async () => {
    settings.roundingEnabled.set(true);
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    await seedEntry(exec, "focus", isoAt(0, "10:10"), 1830);

    const el = (await createList()).nativeElement as HTMLElement;
    const day = el.querySelector("section") as HTMLElement;
    // The group's exact total 5430s rounds once to 5400s (01:30) at the
    // default 15-min nearest rate — in brackets, in front of the raw total.
    expect(day.textContent).toContain("(01:30)");
    expect(day.textContent).toContain("01:30:30");
  });

  it("shows the day's billed total from the exact durations, independent of the billed snapshots", async () => {
    settings.roundingEnabled.set(true);
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    await seedEntry(exec, "focus", isoAt(0, "10:10"), 1830);

    const el = (await createList()).nativeElement as HTMLElement;
    const day = el.querySelector("section") as HTMLElement;
    // No entry carries a billed snapshot; the rounded total is computed from
    // the exact durations alone (5430s -> 5400s = 01:30).
    expect(day.textContent).toContain("(01:30)");
    expect(day.textContent).toContain("01:30:30");
  });

  it("omits the day's billed total when rounding is off", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    await seedEntry(exec, "focus", isoAt(0, "10:10"), 1830);

    const el = (await createList()).nativeElement as HTMLElement;
    const day = el.querySelector("section") as HTMLElement;
    expect(day.textContent).not.toContain("(01:30)");
    expect(day.textContent).toContain("01:30:30");
  });

  it("hides the per-entry rounded value on a group's child rows, shows the group's total", async () => {
    settings.roundingEnabled.set(true);
    const id1 = await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    const id2 = await seedEntry(exec, "focus", isoAt(0, "10:10"), 1830);
    // Snapshots that would show "(01:00)" / "(00:30)" — and for the second
    // a stale badge — on the children if they were not hidden.
    await exec.execute(
      "UPDATE time_entries SET billed = ?, billed_increment = ?, billed_mode = ? WHERE id = ?",
      [3600, 15, "up", id1],
    );
    await exec.execute(
      "UPDATE time_entries SET billed = ?, billed_increment = ?, billed_mode = ? WHERE id = ?",
      [1800, 15, "up", id2],
    );

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const group = el.querySelector("[data-group]") as HTMLElement;
    (
      group.querySelector('button[aria-label^="Show or hide"]') as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    // the group's own total, rounded once: 5430s -> 01:30
    expect(group.textContent).toContain("(01:30)");
    // the children's per-entry snapshots and stale badges stay hidden
    const children = [...group.querySelectorAll("[data-entry-row]")];
    expect(children).toHaveLength(2);
    for (const row of children) {
      expect(row.textContent).not.toContain("(01:00)");
      expect(row.textContent).not.toContain("(00:30)");
      expect(
        row.querySelector('[aria-label="Billed time is out of date"]'),
      ).toBeNull();
    }
  });

  it("collapses entries with the same description + tag set into one group; a different tag set splits", async () => {
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800, "work");
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800, "work");
    await seedEntry(exec, "standup", isoAt(0, "10:00"), 900, "deep");

    const el = (await createList()).nativeElement as HTMLElement;
    const day = el.querySelector("section") as HTMLElement;
    const groups = [...day.querySelectorAll("[data-group]")];
    expect(groups).toHaveLength(1); // the 1-entry group renders as a flat row

    const multi = groups[0];
    const trigger = multi.querySelector(
      'button[aria-label^="Show or hide"]',
    ) as HTMLElement;
    expect(trigger.textContent?.trim()).toBe("2"); // count box
    expect(multi.textContent).toContain("standup");
    expect(multi.textContent).toContain("01:00:00"); // summed 1800 + 1800
    expect(multi.textContent).toContain("work"); // group tag

    const single = day.querySelector("[data-entry-row]") as HTMLElement;
    expect(single.textContent).toContain("00:15:00");
    expect(single.textContent).toContain("deep");
  });

  it("renders an empty description group as '+ Add details'", async () => {
    await seedEntry(exec, "", isoAt(0, "16:00"), 1800);

    const el = (await createList()).nativeElement as HTMLElement;
    expect(el.textContent).toContain("+ Add details");
  });

  it("clicking the day header collapses the day's entries and back", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;

    const day = el.querySelector("section") as HTMLElement;
    const header = day.querySelector("button") as HTMLElement;
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(day.querySelector("[data-entry-row]")).toBeTruthy();

    header.click();
    fixture.detectChanges();
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(day.querySelector("[data-entry-row]")).toBeNull(); // content removed from the DOM

    header.click();
    fixture.detectChanges();
    expect(day.querySelector("[data-entry-row]")).toBeTruthy();
  });

  it("a click on the day header only dismisses an open context menu", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const day = el.querySelector("section") as HTMLElement;
    const header = day.querySelector("button") as HTMLElement;

    header.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await flush();
    expect(document.body.textContent).toContain("Collapse all");

    header.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    header.click(); // swallowed: the click closed the menu, the day stays open
    fixture.detectChanges();
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(day.querySelector("[data-entry-row]")).toBeTruthy();

    // once the menu is gone the header toggles again
    header.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    header.click();
    fixture.detectChanges();
    expect(header.getAttribute("aria-expanded")).toBe("false");
  });

  it("the day header offers a report button that opens the per-project day report", async () => {
    await seedProjectEntry(
      exec,
      "Auth flow",
      isoAt(0, "09:00"),
      7200,
      "Website",
    );
    await seedProjectEntry(
      exec,
      "Crash fix",
      isoAt(0, "10:30"),
      2700,
      "Mobile",
    );
    await seedEntry(exec, "Chores", isoAt(0, "11:00"), 1800); // no project

    const el = (await createList()).nativeElement as HTMLElement;
    const report = el.querySelector(
      'section button[aria-label^="Open day report"]',
    ) as HTMLButtonElement;
    expect(report).toBeTruthy();
    report.click();
    await flush();

    const dlg = dialogRoot();
    expect(dlg.textContent).toContain("Today"); // title
    expect(dlg.textContent).toContain("03:15:00"); // day total
    expect(dlg.textContent).toContain("Website");
    expect(dlg.textContent).toContain("Mobile");
    expect(dlg.textContent).toContain("No project");
    expect(dlg.textContent).toContain("02:00:00"); // Website 7200s
    expect(dlg.textContent).toContain("00:45:00"); // Mobile 2700s
    expect(dlg.textContent).toContain("00:30:00"); // unassigned 1800s
    expect(dlg.textContent).toContain("62%"); // 7200/11700
    expect(dlg.textContent).toContain("04:45:00 left of the 08:00:00 budget");

    dialogButton("Close").click();
    await flush();
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  });

  it("clicking the report button does not collapse the day", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;

    const day = el.querySelector("section") as HTMLElement;
    const header = day.querySelector("button") as HTMLElement; // collapse button
    const report = day.querySelector(
      'button[aria-label^="Open day report"]',
    ) as HTMLButtonElement;

    report.click();
    await flush();
    dialogButton("Close").click();
    await flush();

    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(day.querySelector("[data-entry-row]")).toBeTruthy();
  });

  it("shows a single entry as a flat row with its duration in timer format", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const el = (await createList()).nativeElement as HTMLElement;
    expect(el.textContent).toContain("01:00:00");
    expect(el.querySelector("[data-group]")).toBeNull(); // no group collapse affordance for single entries
  });

  it("shows only the duration inline; start and end clocks are hidden until edit mode", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;

    expect(el.textContent).toContain("01:00:00");
    expect(el.textContent).not.toContain("09:05 – 10:05");

    // clicking the duration reveals the start/end clocks in the editor
    (
      el.querySelector(
        '[aria-label="Edit start, end and duration"]',
      ) as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    const start = el.querySelector(
      'input[aria-label="Start time"]',
    ) as HTMLInputElement;
    const end = el.querySelector(
      'input[aria-label="End time"]',
    ) as HTMLInputElement;
    expect(start.value).toBe("09:05");
    expect(end.value).toBe("10:05");
  });

  it("group rows start collapsed; clicking the count box expands and re-collapses them", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    await seedEntry(exec, "focus", isoAt(0, "10:10"), 1800);
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;

    const group = el.querySelector("[data-group]") as HTMLElement;
    expect(group).toBeTruthy();
    expect(
      group.querySelector('[aria-label="Edit start, end and duration"]'),
    ).toBeNull(); // collapsed: children removed from the DOM
    const countBox = group.querySelector(
      'button[aria-label^="Show or hide"]',
    ) as HTMLElement;
    expect(countBox.textContent?.trim()).toBe("2");
    expect(countBox.getAttribute("aria-expanded")).toBe("false");

    countBox.click();
    fixture.detectChanges();
    expect(countBox.getAttribute("aria-expanded")).toBe("true");
    expect(el.textContent).toContain("01:00:00"); // 3600s entry
    expect(el.textContent).toContain("00:30:00"); // 1800s entry

    countBox.click();
    fixture.detectChanges();
    expect(
      group.querySelector('[aria-label="Edit start, end and duration"]'),
    ).toBeNull();
  });

  it("day headers take a right-click context menu; Collapse/Expand all set every day", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    await seedEntry(exec, "plan", isoAt(1, "08:30"), 1200);
    await seedEntry(exec, "deep", isoAt(2, "10:00"), 900);
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const daySections = [...el.querySelectorAll("section")] as HTMLElement[];
    expect(daySections).toHaveLength(3);
    expect(daySections.every((d) => d.querySelector("[data-entry-row]"))).toBe(
      true,
    ); // all days start open

    // right-clicking a day header opens the context menu (CDK overlay in body)
    const dayHeader = daySections[0].querySelector("button") as HTMLElement;
    dayHeader.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await flush();
    expect(document.body.textContent).toContain("Collapse all");
    expect(document.body.textContent).not.toContain("Expand all"); // all days start open

    const list = fixture.componentInstance;
    list.collapseAll();
    fixture.detectChanges();
    expect(daySections.every((d) => !d.querySelector("[data-entry-row]"))).toBe(
      true,
    );

    // re-open one day, then the menu offers Expand all again
    list.onDayHeaderMouseDown(); // the menu's click is consumed by the dismissal
    daySections[1].querySelector("button")!.click();
    fixture.detectChanges();
    dayHeader.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await flush();
    expect(document.body.textContent).toContain("Expand all");

    list.expandAll();
    fixture.detectChanges();
    expect(daySections.every((d) => d.querySelector("[data-entry-row]"))).toBe(
      true,
    );
  });

  it("right-clicking a single entry row offers Edit, Duplicate and Delete", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const row = el.querySelector("[data-entry-row]") as HTMLElement;
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await flush();
    expect(bodyMenuButton("Edit")).toBeTruthy();
    expect(document.body.textContent).toContain("Duplicate");
    expect(document.body.textContent).toContain("Delete");
  });

  it("right-clicking a child entry inside an expanded group offers the menu", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 600, "work");
    await seedEntry(exec, "focus", isoAt(0, "09:30"), 600, "work");
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    (
      el.querySelector(
        '[data-group] button[aria-label^="Show or hide"]',
      ) as HTMLElement
    ).click(); // expand the group to reveal its child rows
    fixture.detectChanges();
    const child = el.querySelector(
      "[data-group] [data-entry-row]",
    ) as HTMLElement;
    child.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await flush();
    expect(document.body.textContent).toContain("Duplicate");
    expect(document.body.textContent).toContain("Delete");
  });

  it("Duplicate from the entry context menu adds an identical copy", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600, "work", "ABC-1");
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const original = store.entries()[0];
    const before = store.entries().length;
    const row = el.querySelector("[data-entry-row]") as HTMLElement;
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await flush();
    bodyMenuButton("Duplicate").click();
    fixture.detectChanges();
    await flush();
    fixture.detectChanges();
    expect(store.entries().length).toBe(before + 1);
    const copies = store
      .entries()
      .filter(
        (e) =>
          e.description === original.description &&
          e.duration === original.duration &&
          e.startedAt === original.startedAt &&
          e.projectId === original.projectId,
      );
    expect(copies.length).toBe(2);
    // the Jira key is carried over, but the synced state never is
    const copy = copies.find((e) => e.id !== original.id);
    expect(copy?.jiraKey).toBe("ABC-1");
    expect(copy?.jiraIssueKey).toBeNull();
    expect(copy?.jiraSyncedAt).toBeNull();
  });

  it("Edit from the entry context menu opens the edit dialog with the entry's values", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const row = el.querySelector("[data-entry-row]") as HTMLElement;
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await flush();
    bodyMenuButton("Edit").click();
    fixture.detectChanges();
    await flush();

    const dlg = dialogRoot();
    expect(dlg.textContent).toContain("Edit"); // title
    expect((dialogInput("(no description)") as HTMLInputElement).value).toBe(
      "focus",
    );

    dialogButton("Cancel").click();
    await flush();
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  });

  it("Delete from the entry context menu is a two-step confirm", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    expect(store.entries().length).toBe(1);
    const row = el.querySelector("[data-entry-row]") as HTMLElement;
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await flush();
    // First click only arms the delete — the entry is still there.
    bodyMenuButton("Delete").click();
    fixture.detectChanges();
    await flush();
    expect(store.entries().length).toBe(1);
    expect(bodyMenuButton("Confirm delete")).toBeTruthy(); // menu stays open
    // Second click performs the delete.
    bodyMenuButton("Confirm delete").click();
    fixture.detectChanges();
    await flush();
    fixture.detectChanges();
    expect(store.entries().length).toBe(0);
    expect(el.textContent).toContain("No entries yet");
  });

  it("right-clicking a group row offers Edit, Project, Tags and Delete — no Duplicate", async () => {
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800);
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800);
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const group = el.querySelector("[data-group-row]") as HTMLElement;
    group.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await flush();
    expect(bodyMenuButton("Edit")).toBeTruthy();
    expect(bodyMenuButton("Project")).toBeTruthy();
    expect(bodyMenuButton("Tags")).toBeTruthy();
    expect(bodyMenuButton("Delete")).toBeTruthy();
    expect(
      [...document.body.querySelectorAll("button")].some(
        (b) => b.textContent?.trim() === "Duplicate",
      ),
    ).toBe(false);
  });

  it("Edit from the group context menu opens the group edit dialog", async () => {
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800);
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800);
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const group = el.querySelector("[data-group-row]") as HTMLElement;
    group.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await flush();
    bodyMenuButton("Edit").click();
    fixture.detectChanges();
    await flush();
    const dlg = dialogRoot();
    expect(dlg.textContent).toContain("Editing 2 time entries");
    expect((dialogInput("(no description)") as HTMLInputElement).value).toBe(
      "standup",
    );
    dialogButton("Cancel").click();
    await flush();
  });

  it("Delete from the group context menu removes the whole group (two-step)", async () => {
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800);
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800);
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    expect(store.entries().length).toBe(2);
    const group = el.querySelector("[data-group-row]") as HTMLElement;
    group.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await flush();
    bodyMenuButton("Delete").click();
    fixture.detectChanges();
    await flush();
    expect(store.entries().length).toBe(2); // armed, not deleted
    bodyMenuButton("Confirm delete").click();
    fixture.detectChanges();
    await flush();
    fixture.detectChanges();
    expect(store.entries().length).toBe(0);
    expect(el.textContent).toContain("No entries yet");
  });

  it("a failed menu update toasts instead of failing silently", async () => {
    await seedProjectEntry(exec, "standup", isoAt(0, "09:00"), 1800, "ACME");
    const spy = jest
      .spyOn(TestBed.inject(EntriesService), "updateGroup")
      .mockRejectedValue(new Error("locked"));
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    const fixture = await createList();
    const c = fixture.componentInstance;
    c.view.openMenu(store.entries()[0]);
    c.setEntryProject(null); // the right-click menu's project item
    await flush();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(
      "Update failed",
      expect.objectContaining({ description: "locked" }),
    );
    spy.mockRestore();
    errorSpy.mockRestore();
  });

  it("a chip edit leaves the synced group's badge alone (project and tags never reach Jira)", async () => {
    await exec.execute(
      "INSERT OR IGNORE INTO projects (name, color) VALUES (?, ?)",
      ["ACME", "#22c55e"],
    );
    const p = await exec.select<{ id: number }>(
      "SELECT id FROM projects WHERE name = ?",
      ["ACME"],
    );
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800);
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800);
    const fixture = await createList();
    const c = fixture.componentInstance;
    const ids = store.entries().map((e) => e.id);
    expect(ids.length).toBeGreaterThan(1);
    await TestBed.inject(EntriesService).markGroupSynced(ids, {
      issueKey: "TPROJ-1",
      worklogId: "wl-1",
      issueId: "10",
      syncedAt: toLocalIso(new Date()),
    });
    // A known older stamp: the wall-clock stamp could land in the same second.
    for (const id of ids) {
      await exec.execute(
        "UPDATE time_entries SET updated_at = ? WHERE id = ?",
        ["2020-01-01T00:00:00+01:00", id],
      );
    }
    c.view.openMenu(store.entries()[0]);
    c.setEntryProject(p[0].id);
    await flush();
    const rows = await exec.select<{ updated_at: string | null }>(
      `SELECT updated_at FROM time_entries WHERE id IN (${ids.map(() => "?").join(",")})`,
      ids,
    );
    for (const r of rows) {
      expect(r.updated_at).toBe("2020-01-01T00:00:00+01:00");
    }
    expect(store.entries().every((e) => !jiraOutOfDate(e))).toBe(true);
  });

  it("the group context menu targets every entry of the group (project/tag/delete)", async () => {
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800);
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800);
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const c = fixture.componentInstance;
    const group = el.querySelector("[data-group-row]") as HTMLElement;
    group.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await flush();
    // The Project/Tags/Delete items act on this target; it must cover both entries.
    const target = c.view.refTarget();
    expect(target).not.toBeNull();
    const allIds = store
      .entries()
      .map((e) => e.id)
      .sort((a, b) => a - b);
    expect([...(target?.ids ?? [])].sort((a, b) => a - b)).toEqual(allIds);
    expect(allIds.length).toBe(2);
  });

  it("caps the count box at '9+' while the aria-label keeps the exact count", async () => {
    for (let i = 0; i < 10; i++) {
      const [h, m] = [9, 5 + i];
      await seedEntry(
        exec,
        "focus",
        isoAt(0, `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`),
        60,
      );
    }
    const el = (await createList()).nativeElement as HTMLElement;
    const trigger = el.querySelector(
      '[data-group] button[aria-label^="Show or hide"]',
    ) as HTMLElement;
    expect(trigger.textContent?.trim()).toBe("9+");
    expect(trigger.getAttribute("aria-label")).toBe("Show or hide 10 entries");
  });

  it("refreshes when a new entry is persisted by the timer", async () => {
    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain("No entries yet");

    await seedEntry(exec, "late", isoAt(0, "15:00"), 600);
    await store.refresh();
    await flush();
    fixture.detectChanges();

    expect(el.textContent).toContain("late");
    expect(el.textContent).toContain("00:10:00");
  });

  async function openEditDialog(fixture: {
    detectChanges(): void;
    componentInstance: EntryList;
  }) {
    const entry = store.entries().reduce((a, b) => (a.id >= b.id ? a : b));
    if (!entry) throw new Error("no entries to edit");
    fixture.componentInstance.openEdit(entry);
    await flush();
    return dialogRoot();
  }

  async function openGroupDialog(fixture: {
    detectChanges(): void;
    componentInstance: EntryList;
  }) {
    const groups = fixture.componentInstance.days().flatMap((d) => d.groups);
    const group = groups.find((g) => g.entries.length > 1);
    if (!group) throw new Error("multi-entry group not found");
    fixture.componentInstance.openEditGroup(group);
    await flush();
    return dialogRoot();
  }

  function setDur(v: string, scope: HTMLElement = dialogRoot()): void {
    const input = scope.querySelector(
      'input[aria-label="duration"]',
    ) as HTMLInputElement;
    if (!input) throw new Error("duration input not found");
    input.value = v;
    input.dispatchEvent(new Event("input"));
  }

  it("the group edit dialog opens with the group's current values", async () => {
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800, "work");
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800, "work");

    const fixture = await createList();
    await openGroupDialog(fixture);
    fixture.detectChanges();

    const dlg = dialogRoot();
    expect(dlg.textContent).toContain("Editing 2 time entries");
    expect((dialogInput("(no description)") as HTMLInputElement).value).toBe(
      "standup",
    );
    expect(dlg.textContent).toContain("work"); // group's tag in the picker

    dialogButton("Cancel").click();
    await flush();
  });
  it("mode on: the group edit dialog shows the shared Jira key and applies a new one to every entry", async () => {
    settings.setJiraMode(true);
    await seedEntry(
      exec,
      "standup",
      isoAt(0, "09:00"),
      1800,
      undefined,
      "TS-1",
    );
    await seedEntry(
      exec,
      "standup",
      isoAt(0, "09:30"),
      1800,
      undefined,
      "TS-1",
    );
    const fixture = await createList();
    const dlg = await openGroupDialog(fixture);
    fixture.detectChanges();
    const keyInput = dialogInput("(optional)") as HTMLInputElement;
    expect(keyInput.value).toBe("TS-1"); // the group's shared key seeds the field
    jest
      .spyOn(TestBed.inject(JiraService), "issueValidation")
      .mockResolvedValue({
        state: "ok",
        summary: "Fix the bug",
        status: "In Progress",
      });
    keyInput.value = "ts-9";
    keyInput.dispatchEvent(new Event("input"));
    await flush();
    keyInput.dispatchEvent(new Event("blur"));
    await flush();
    fixture.detectChanges();
    // the identity check resolves onto the dialog's own info line
    expect(dlg.querySelector("span.group")?.textContent).toContain(
      "Fix the bug",
    );
    dialogButton("Save").click();
    await flush();
    const rows = await exec.select<{ jira_key: string | null }>(
      "SELECT jira_key FROM time_entries ORDER BY id",
    );
    expect(rows).toEqual([{ jira_key: "TS-9" }, { jira_key: "TS-9" }]);
  });
  it("mode off: the group edit dialog has no Jira key field and leaves stored keys untouched", async () => {
    await seedEntry(
      exec,
      "standup",
      isoAt(0, "09:00"),
      1800,
      undefined,
      "TS-1",
    );
    await seedEntry(
      exec,
      "standup",
      isoAt(0, "09:30"),
      1800,
      undefined,
      "TS-1",
    );
    const fixture = await createList();
    const dlg = await openGroupDialog(fixture);
    fixture.detectChanges();
    expect(dlg.querySelector('input[placeholder="(optional)"]')).toBeNull();
    const descInput = dialogInput("(no description)") as HTMLInputElement;
    descInput.value = "standup (edited)";
    descInput.dispatchEvent(new Event("input"));
    await flush();
    dialogButton("Save").click();
    await flush();
    const rows = await exec.select<{ jira_key: string | null }>(
      "SELECT jira_key FROM time_entries ORDER BY id",
    );
    expect(rows).toEqual([{ jira_key: "TS-1" }, { jira_key: "TS-1" }]);
  });

  it("clicking the count box expands the group without opening the group dialog", async () => {
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800, "work");
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800, "work");

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;

    const group = el.querySelector("[data-group]") as HTMLElement;
    const trigger = group.querySelector(
      'button[aria-label^="Show or hide"]',
    ) as HTMLElement;
    trigger.click();
    await flush();
    fixture.detectChanges();

    expect(group.getAttribute("data-state")).toBeNull(); // no spartan collapsible any more
    expect(group.querySelector("[data-entry-row]")).toBeTruthy(); // children now in the DOM
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  });

  it("saving the group dialog persists description and tags to every child; the list refreshes", async () => {
    await exec.execute(
      "INSERT INTO tags (label, color) VALUES ('work', '#3b82f6')",
    );
    await exec.execute(
      "INSERT INTO tags (label, color) VALUES ('home', '#8b5cf6')",
    );
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800, "work");
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800, "work");

    const fixture = await createList();
    const dlg = await openGroupDialog(fixture);

    const d = dialogInput("(no description)");
    d.value = "team standup";
    d.dispatchEvent(new Event("input"));

    const addBtn = dlg.querySelector(
      'button[aria-label="Add tag"]',
    ) as HTMLElement;
    addBtn.click();
    await flush();
    fixture.detectChanges();
    const item = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "home",
    ) as HTMLElement;
    item.click();
    await flush();
    fixture.detectChanges();

    dialogButton("Save").click();
    await flush();
    fixture.detectChanges();

    const rows = await exec.select(
      "SELECT description, duration, started_at FROM time_entries ORDER BY id",
    );
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.description).toBe("team standup");
    expect(rows[0].started_at).toMatch(/T09:00:00[+-]/); // untouched
    const joins = await exec.select(
      "SELECT entry_id, tag_id FROM entry_tags ORDER BY entry_id, tag_id",
    );
    expect(joins).toEqual([
      { entry_id: 1, tag_id: 1 },
      { entry_id: 1, tag_id: 2 },
      { entry_id: 2, tag_id: 1 },
      { entry_id: 2, tag_id: 2 },
    ]);
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      "team standup",
    );
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      "home",
    );
  });

  it("saving without changing tags leaves the group's tags intact", async () => {
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800, "work");
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800, "work");

    const fixture = await createList();
    await openGroupDialog(fixture);

    const d = dialogInput("(no description)");
    d.value = "renamed";
    d.dispatchEvent(new Event("input"));
    await flush();
    dialogButton("Save").click();
    await flush();

    const joins = await exec.select("SELECT tag_id FROM entry_tags");
    expect(joins.map((r) => r.tag_id)).toEqual([1, 1]);
  });

  it("delete in the group dialog asks for confirmation, then removes parent and children and refreshes", async () => {
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800, "work");
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800, "work");
    await seedEntry(exec, "other", isoAt(0, "10:00"), 600);

    const fixture = await createList();
    const dlg = await openGroupDialog(fixture);

    dialogButton("Delete").click();
    await flush();
    fixture.detectChanges();
    expect(dialogRoot().textContent).toContain(
      "Delete all 2 entries in this group?",
    );
    expect(await exec.select("SELECT id FROM time_entries")).toHaveLength(3);

    dialogButton("Delete").click();
    await flush();
    fixture.detectChanges();

    // only the other entry survives
    const rows = await exec.select("SELECT description FROM time_entries");
    expect(rows).toEqual([{ description: "other" }]);
    const joins = await exec.select("SELECT entry_id FROM entry_tags");
    expect(joins).toEqual([]);
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      "other",
    );
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain(
      "standup",
    );
  });

  it("clicking the tracked time on a single-entry row edits start, end and duration inline; Enter commits without opening the dialog", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;

    const time = el.querySelector(
      '[aria-label="Edit start, end and duration"]',
    ) as HTMLElement;
    expect(time).toBeTruthy();
    time.click();
    await flush();
    fixture.detectChanges();

    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    const start = el.querySelector(
      'input[aria-label="Start time"]',
    ) as HTMLInputElement;
    const end = el.querySelector(
      'input[aria-label="End time"]',
    ) as HTMLInputElement;
    const dur = el.querySelector(
      'input[aria-label="Duration"]',
    ) as HTMLInputElement;
    expect(start.value).toBe("09:05");
    expect(end.value).toBe("10:05");
    expect(dur.value).toBe("01:00:00");
    expect(document.activeElement).toBe(start); // focused on edit start

    dur.value = "5:30";
    dur.dispatchEvent(new Event("input"));
    dur.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await flush();
    fixture.detectChanges();

    const rows = await exec.select(
      "SELECT duration, started_at FROM time_entries",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].duration).toBe(330);
    expect(rows[0].started_at).toMatch(/T09:05:00[+-]/); // start untouched
    expect(el.textContent).toContain("00:05:30");
  });

  it("clicking a child's tracked time in an expanded group edits that child inline; Escape cancels without writing", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    await seedEntry(exec, "focus", isoAt(0, "10:10"), 1800);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const group = el.querySelector("[data-group]") as HTMLElement;
    (
      group.querySelector('button[aria-label^="Show or hide"]') as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    // newest first: 1800s child, then 3600s child
    const spans = [
      ...group.querySelectorAll('[aria-label="Edit start, end and duration"]'),
    ];
    expect(spans).toHaveLength(2);
    (spans[0] as HTMLElement).click();
    await flush();
    fixture.detectChanges();

    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    const starts = group.querySelectorAll('input[aria-label="Start time"]');
    expect(starts).toHaveLength(1); // only the clicked child is being edited
    const start = starts[0] as HTMLInputElement;
    expect(start.value).toBe("10:10");
    expect(
      (group.querySelector('input[aria-label="End time"]') as HTMLInputElement)
        .value,
    ).toBe("10:40");

    start.value = "11:00";
    start.dispatchEvent(new Event("input"));
    start.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await flush();
    fixture.detectChanges();

    const rows = await exec.select(
      "SELECT duration FROM time_entries ORDER BY id",
    );
    expect(rows).toEqual([{ duration: 3600 }, { duration: 1800 }]);
    expect(
      group.querySelectorAll('input[aria-label="Start time"]'),
    ).toHaveLength(0);
    expect(el.textContent).toContain("01:30:00"); // group total unchanged
  });

  it("changing the start time inline moves the entry; the duration is kept", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    (
      el.querySelector(
        '[aria-label="Edit start, end and duration"]',
      ) as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    const start = el.querySelector(
      'input[aria-label="Start time"]',
    ) as HTMLInputElement;
    const end = el.querySelector(
      'input[aria-label="End time"]',
    ) as HTMLInputElement;
    const dur = el.querySelector(
      'input[aria-label="Duration"]',
    ) as HTMLInputElement;

    start.value = "08:00";
    start.dispatchEvent(new Event("input"));
    fixture.detectChanges();
    expect(end.value).toBe("09:00"); // end clock follows
    expect(dur.value).toBe("01:00:00"); // duration unchanged

    dur.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await flush();
    fixture.detectChanges();

    const rows = await exec.select(
      "SELECT duration, started_at FROM time_entries",
    );
    expect(rows[0].duration).toBe(3600);
    expect(rows[0].started_at).toMatch(/T08:00:00[+-]/);
    expect(el.textContent).toContain("01:00:00"); // duration display unchanged
  });

  it("changing the end time inline recomputes the duration; the start stays", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    (
      el.querySelector(
        '[aria-label="Edit start, end and duration"]',
      ) as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    const end = el.querySelector(
      'input[aria-label="End time"]',
    ) as HTMLInputElement;
    const dur = el.querySelector(
      'input[aria-label="Duration"]',
    ) as HTMLInputElement;

    end.value = "10:30";
    end.dispatchEvent(new Event("input"));
    fixture.detectChanges();
    expect(dur.value).toBe("01:25:00");

    dur.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await flush();
    fixture.detectChanges();

    const rows = await exec.select(
      "SELECT duration, started_at FROM time_entries",
    );
    expect(rows[0].duration).toBe(5100);
    expect(rows[0].started_at).toMatch(/T09:05:00[+-]/);
    expect(el.textContent).toContain("01:25:00"); // display shows the new duration
  });

  it("changing the start day inline moves the entry to that day's section", async () => {
    await seedEntry(exec, "focus", isoAt(1, "14:00"), 1800); // yesterday

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector("section").textContent).toContain("Yesterday");

    (
      el.querySelector(
        '[aria-label="Edit start, end and duration"]',
      ) as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    const settled = async () => {
      await flush();
      await flush();
      fixture.detectChanges();
    };
    const cal = () =>
      document.querySelector('[data-slot="calendar"]') as HTMLElement;

    (
      el.querySelector('button[aria-label="Pick start day"]') as HTMLElement
    ).click();
    await settled();
    expect(cal()).toBeTruthy();

    // the calendar opened on the entry's day (yesterday); if today is in the
    // next month, step forward so the day cell below is today, not a day
    // of last month
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    if (yesterday.getMonth() !== new Date().getMonth()) {
      const next = [...cal().querySelectorAll("button")].find(
        (b) => b.getAttribute("aria-label") === "Go to the next month",
      );
      if (!next) throw new Error("next-month button not found");
      next.click();
      await settled();
    }

    const dayCell = [...cal().querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === String(new Date().getDate()),
    );
    if (!dayCell) throw new Error("today's day cell not found");
    dayCell.click();
    await settled();

    const dur = el.querySelector(
      'input[aria-label="Duration"]',
    ) as HTMLInputElement;
    dur.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await flush();
    fixture.detectChanges();

    const rows = await exec.select("SELECT started_at FROM time_entries");
    expect(rows[0].started_at).toMatch(/T14:00:00[+-]/);
    expect(el.querySelector("section").textContent).toContain("Today");
    // the open calendar popover is torn down with the editor
    expect(document.querySelector('[data-slot="calendar"]')).toBeNull();
  });

  it("focus inside the open calendar does not commit; leaving the editor does", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    (
      el.querySelector(
        '[aria-label="Edit start, end and duration"]',
      ) as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    (
      el.querySelector('button[aria-label="Pick start day"]') as HTMLElement
    ).click();
    await flush();
    await flush();
    const cal = document.querySelector('[data-slot="calendar"]') as HTMLElement;
    expect(cal).toBeTruthy();

    // real browsers auto-focus into the CDK overlay when the popover opens;
    // that focus move must not commit the editor
    const cell = cal.querySelector("button[role='gridcell']") as HTMLElement;
    expect(cell).toBeTruthy();
    cell.focus();
    await flush();
    fixture.detectChanges();
    expect(el.querySelector('input[aria-label="Duration"]')).toBeTruthy();

    // clicking a day selects it without closing the editor
    cell.click();
    await flush();
    fixture.detectChanges();
    expect(el.querySelector('input[aria-label="Duration"]')).toBeTruthy();

    // leaving the editor entirely (from one of its own fields) commits
    (el.querySelector('input[aria-label="Start time"]') as HTMLElement).focus();
    await flush();
    (el.querySelector("section button") as HTMLElement).focus();
    await flush();
    fixture.detectChanges();
    expect(el.querySelector('input[aria-label="Duration"]')).toBeNull();
  });

  it("clicking the description of a single-entry row edits it inline; Enter persists without opening the dialog", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;

    const desc = el.querySelector(
      '[aria-label="Edit description"]',
    ) as HTMLElement;
    expect(desc).toBeTruthy();
    desc.click();
    await flush();
    fixture.detectChanges();

    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    const input = el.querySelector(
      'input[aria-label="Edit description"]',
    ) as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.value).toBe("focus");
    expect(document.activeElement).toBe(input); // focused on edit start

    // clicking into the input places the cursor, never opens the dialog
    input.click();
    await flush();
    fixture.detectChanges();
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();

    input.value = "deep work";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();
    fixture.detectChanges();

    const rows = await exec.select("SELECT description FROM time_entries");
    expect(rows).toEqual([{ description: "deep work" }]);
    expect(el.textContent).toContain("deep work");
  });

  it("Escape cancels inline description editing without writing anything", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    (
      el.querySelector('[aria-label="Edit description"]') as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    const input = el.querySelector(
      'input[aria-label="Edit description"]',
    ) as HTMLInputElement;
    input.value = "nope";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flush();
    fixture.detectChanges();

    expect(el.querySelector('input[aria-label="Edit description"]')).toBeNull();
    const rows = await exec.select("SELECT description FROM time_entries");
    expect(rows).toEqual([{ description: "focus" }]);
  });

  it("clicking a group row's description renames every entry in the group", async () => {
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800, "work");
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800, "work");

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const group = el.querySelector(
      "[data-group] > div[data-group-row]",
    ) as HTMLElement;
    (
      group.querySelector('[aria-label="Edit description"]') as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    const input = group.querySelector(
      'input[aria-label="Edit description"]',
    ) as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.value).toBe("standup");

    input.value = "stand-up";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();
    fixture.detectChanges();

    const rows = await exec.select(
      "SELECT description FROM time_entries ORDER BY id",
    );
    expect(rows).toEqual([
      { description: "stand-up" },
      { description: "stand-up" },
    ]);
  });

  it("clicking a child's description edits only that entry", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    await seedEntry(exec, "focus", isoAt(0, "10:10"), 1800);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const group = el.querySelector("[data-group]") as HTMLElement;
    (
      group.querySelector('button[aria-label^="Show or hide"]') as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    // group header + 2 children (newest first)
    const spans = [
      ...group.querySelectorAll('[aria-label="Edit description"]'),
    ];
    expect(spans).toHaveLength(3);
    (spans[1] as HTMLElement).click(); // the newest child
    await flush();
    fixture.detectChanges();

    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    const input = group.querySelector(
      'input[aria-label="Edit description"]',
    ) as HTMLInputElement;
    expect(input).toBeTruthy();

    input.value = "focus v2";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();
    fixture.detectChanges();

    const rows = await exec.select(
      "SELECT description FROM time_entries ORDER BY id",
    );
    expect(rows).toEqual([
      { description: "focus" },
      { description: "focus v2" },
    ]);
  });

  it("typing a matching prefix in the inline description input shows the header's suggestions", async () => {
    await seedEntry(exec, "deep work", isoAt(0, "08:00"), 3600);
    await seedEntry(exec, "deep dive", isoAt(0, "09:00"), 3600);
    await seedEntry(exec, "focus", isoAt(0, "10:00"), 1800);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    (
      el.querySelector('[aria-label="Edit description"]') as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    const input = el.querySelector(
      'input[aria-label="Edit description"]',
    ) as HTMLInputElement;
    // focusing an input that already holds a matching description keeps the
    // list closed (same rule as the header)
    expect(el.querySelector("ul[role='listbox']")).toBeNull();

    input.value = "deep";
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    const list = el.querySelector("ul[role='listbox']") as HTMLElement;
    expect(list).toBeTruthy();
    const options = [...list.querySelectorAll("li[role='option']")];
    expect(
      options.map((o) => o.querySelector("button")!.textContent!.trim()),
    ).toEqual(["deep dive", "deep work"]); // newest first, like the header
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    expect(options[1].getAttribute("aria-selected")).toBe("false");
  });

  it("arrow keys move the highlight; Enter commits the highlighted suggestion", async () => {
    await seedEntry(exec, "deep work", isoAt(0, "08:00"), 3600);
    await seedEntry(exec, "deep dive", isoAt(0, "09:00"), 3600);
    await seedEntry(exec, "focus", isoAt(0, "10:00"), 1800);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    (
      el.querySelector('[aria-label="Edit description"]') as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    const input = el.querySelector(
      'input[aria-label="Edit description"]',
    ) as HTMLInputElement;
    input.value = "deep";
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    fixture.detectChanges();
    const options = [
      ...el.querySelectorAll("ul[role='listbox'] li[role='option']"),
    ];
    expect(options[1].getAttribute("aria-selected")).toBe("true");

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();
    fixture.detectChanges();

    // the newest entry (the one being edited) took the 2nd suggestion
    const rows = await exec.select(
      "SELECT description FROM time_entries ORDER BY id",
    );
    expect(rows.map((r) => r.description)).toEqual([
      "deep work",
      "deep dive",
      "deep work",
    ]);
  });

  it("Escape closes the suggestion list first; a second Escape cancels the edit", async () => {
    await seedEntry(exec, "deep work", isoAt(0, "08:00"), 3600);
    await seedEntry(exec, "focus", isoAt(0, "10:00"), 1800);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    (
      el.querySelector('[aria-label="Edit description"]') as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    const input = el.querySelector(
      'input[aria-label="Edit description"]',
    ) as HTMLInputElement;
    input.value = "deep";
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();
    expect(el.querySelector("ul[role='listbox']")).not.toBeNull();

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flush();
    fixture.detectChanges();
    expect(el.querySelector("ul[role='listbox']")).toBeNull();
    expect(
      el.querySelector('input[aria-label="Edit description"]'),
    ).not.toBeNull(); // still editing

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flush();
    fixture.detectChanges();
    expect(el.querySelector('input[aria-label="Edit description"]')).toBeNull();
    const rows = await exec.select(
      "SELECT description FROM time_entries ORDER BY id",
    );
    expect(rows.map((r) => r.description)).toEqual(["deep work", "focus"]);
  });

  it("clicking a suggestion row applies its description", async () => {
    await seedEntry(exec, "deep work", isoAt(0, "08:00"), 3600);
    await seedEntry(exec, "deep dive", isoAt(0, "09:00"), 3600);
    await seedEntry(exec, "focus", isoAt(0, "10:00"), 1800);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    (
      el.querySelector('[aria-label="Edit description"]') as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    const input = el.querySelector(
      'input[aria-label="Edit description"]',
    ) as HTMLInputElement;
    input.value = "deep";
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    const row = el.querySelector(
      "ul[role='listbox'] li[role='option'] button",
    ) as HTMLButtonElement;
    expect(row.textContent!.trim()).toBe("deep dive");
    row.click();
    await flush();
    fixture.detectChanges();

    // picking must not open the entry edit dialog
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    const rows = await exec.select(
      "SELECT description FROM time_entries ORDER BY id",
    );
    expect(rows.map((r) => r.description)).toEqual([
      "deep work",
      "deep dive",
      "deep dive",
    ]);
  });

  it("picking a suggestion also applies its project and tags to the entry being edited", async () => {
    const deep = await seedProjectTagEntry(
      exec,
      "deep work",
      isoAt(0, "08:00"),
      3600,
      "Alpha",
      "core",
    );
    const focusId = await seedEntry(exec, "focus", isoAt(0, "10:00"), 1800);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    (
      el.querySelector('[aria-label="Edit description"]') as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    const input = el.querySelector(
      'input[aria-label="Edit description"]',
    ) as HTMLInputElement;
    input.value = "deep";
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    // the row shows the suggestion's project + tags, like the header
    const row = el.querySelector(
      "ul[role='listbox'] li[role='option']",
    ) as HTMLElement;
    expect(row.textContent).toContain("deep work");
    expect(row.textContent).toContain("Alpha");
    expect(row.textContent).toContain("core");

    (row.querySelector("button") as HTMLButtonElement).click();
    await flush();
    fixture.detectChanges();

    // picking must not open the entry edit dialog
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    const rows = await exec.select<{
      description: string;
      project_id: number | null;
      tag_ids: string;
    }>(
      `SELECT e.description, e.project_id,
              COALESCE((SELECT group_concat(t.tag_id) FROM entry_tags t WHERE t.entry_id = e.id), '') AS tag_ids
       FROM time_entries e ORDER BY e.id`,
    );
    // the source entry is untouched; the edited entry took its description,
    // project and tags
    expect(rows).toEqual([
      {
        description: "deep work",
        project_id: deep.projectId,
        tag_ids: String(deep.tagId),
      },
      {
        description: "deep work",
        project_id: deep.projectId,
        tag_ids: String(deep.tagId),
      },
    ]);
    expect(
      (await exec.select("SELECT id FROM time_entries ORDER BY id")).map(
        (r) => r.id,
      ),
    ).toEqual([deep.id, focusId]);
  });

  it("picking an all-matching suggestion writes nothing", async () => {
    await seedEntry(exec, "focus", isoAt(0, "10:00"), 1800);
    const spy = jest
      .spyOn(TestBed.inject(EntriesService), "updateGroup")
      .mockResolvedValue(undefined);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    (
      el.querySelector('[aria-label="Edit description"]') as HTMLElement
    ).click();
    await flush();
    fixture.detectChanges();

    const input = el.querySelector(
      'input[aria-label="Edit description"]',
    ) as HTMLInputElement;
    input.value = "fo"; // the only suggestion is "focus" itself: no project, no tags
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    (
      el.querySelector(
        "ul[role='listbox'] li[role='option'] button",
      ) as HTMLButtonElement
    ).click();
    await flush();
    fixture.detectChanges();

    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("cancelling the group dialog closes without persisting", async () => {
    await seedEntry(exec, "standup", isoAt(0, "09:00"), 1800, "work");
    await seedEntry(exec, "standup", isoAt(0, "09:30"), 1800, "work");

    const fixture = await createList();
    await openGroupDialog(fixture);

    const d = dialogInput("(no description)");
    d.value = "should not stick";
    d.dispatchEvent(new Event("input"));
    await flush();

    dialogButton("Cancel").click();
    await flush();
    fixture.detectChanges();

    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    const rows = await exec.select("SELECT description FROM time_entries");
    expect(rows.map((r) => r.description)).toEqual(["standup", "standup"]);
  });

  it("the entry edit dialog opens with the entry's current values", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const dlg = await openEditDialog(fixture);
    fixture.detectChanges();

    expect(
      dlg.querySelector('[data-slot="dialog-title"]')?.textContent?.trim(),
    ).toBe("Edit");
    expect(
      (
        dlg.querySelector(
          'input[placeholder="(no description)"], textarea[placeholder="(no description)"]',
        ) as HTMLInputElement
      ).value,
    ).toBe("focus");
    // 1h duration, rendered as HH:MM:SS in the single duration input
    expect(
      (dlg.querySelector('input[aria-label="duration"]') as HTMLInputElement)
        .value,
    ).toBe("01:00:00");
    // both start and end inputs have their day picker
    expect(
      dlg.querySelector('button[aria-label="Pick start day"]'),
    ).toBeTruthy();
    expect(dlg.querySelector('button[aria-label="Pick end day"]')).toBeTruthy();
  });

  it("endSeconds spans multiple days and clamps backwards", () => {
    const start = new Date();
    start.setHours(22, 0, 0, 0);
    const tomorrow = new Date(start);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const yesterday = new Date(start);
    yesterday.setDate(yesterday.getDate() - 1);
    // 22:00 today -> 01:30 tomorrow = 3h30
    expect(endSeconds(start, tomorrow, 1, 30)).toBe(12600);
    expect(endSeconds(start, tomorrow, 21, 0)).toBe(23 * 3600);
    expect(endSeconds(start, start, 23, 0)).toBe(3600);
    // before the start clamps to 0
    expect(endSeconds(start, yesterday, 23, 0)).toBe(0);
  });

  it("picking a description suggestion in the dialog applies its project and tags", async () => {
    await exec.execute("INSERT INTO projects (name) VALUES ('ACME')");
    const srcId = await seedEntry(
      exec,
      "standup",
      isoAt(0, "09:00"),
      1800,
      "work",
    );
    const acme = await exec.select<{ id: number }>(
      "SELECT id FROM projects WHERE name = 'ACME'",
    );
    await exec.execute("UPDATE time_entries SET project_id = ? WHERE id = ?", [
      acme[0].id,
      srcId,
    ]);
    await seedEntry(exec, "old notes", isoAt(0, "10:00"), 600); // the one edited

    const fixture = await createList();
    const dlg = await openEditDialog(fixture);
    fixture.detectChanges();

    const d = dialogInput("(no description)");
    expect(d.value).toBe("old notes");
    d.value = "stand";
    d.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    const row = dlg.querySelector('ul[role="listbox"] button') as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.textContent).toContain("standup");
    expect(row.textContent).toContain("ACME"); // the source's project shown
    expect(row.textContent).toContain("work"); // ... and its tag

    row.click();
    await flush();
    fixture.detectChanges();
    expect(dlg.querySelector('ul[role="listbox"]')).toBeNull(); // list closed
    expect(
      dlg.querySelector('button[aria-label="Change project"]')?.textContent,
    ).toContain("ACME");
    const pill = [...dlg.querySelectorAll('[data-slot="tag-pill"]')].find((p) =>
      p.textContent?.includes("work"),
    ) as HTMLElement;
    expect(pill).toBeTruthy();

    dialogButton("Save").click();
    await flush();
    fixture.detectChanges();

    const rows = await exec.select(
      "SELECT description, project_id FROM time_entries ORDER BY id",
    );
    expect(rows[0].description).toBe("standup"); // source untouched
    expect(rows[1].description).toBe("standup");
    expect(rows[1].project_id).toBe(acme[0].id);
    const joins = await exec.select(
      "SELECT entry_id, tag_id FROM entry_tags ORDER BY entry_id",
    );
    expect(joins).toEqual([
      { entry_id: 1, tag_id: 1 },
      { entry_id: 2, tag_id: 1 }, // applied by the pick
    ]);
  });

  it("saving persists description, duration, and start time; the end display recomputes; the list refreshes", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600); // 1h, ends 10:05

    const fixture = await createList();
    const dlg = await openEditDialog(fixture);

    const d = dialogInput("(no description)");
    d.value = "deep work";
    d.dispatchEvent(new Event("input"));
    setDur("2:30:15");
    const time = dlg.querySelector(
      'input[aria-label="start time"]',
    ) as HTMLInputElement;
    time.value = "10:00";
    time.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();
    // 10:00 + 2:30:15 -> end clock recomputes (clock precision, HH:MM)
    expect(
      (dlg.querySelector('input[aria-label="end time"]') as HTMLInputElement)
        .value,
    ).toBe("12:30");

    dialogButton("Save").click();
    await flush();
    fixture.detectChanges();

    const rows = await exec.select(
      "SELECT description, started_at, duration FROM time_entries",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].description).toBe("deep work");
    expect(rows[0].duration).toBe(9015); // 2h 30m 15s
    expect(rows[0].started_at).toMatch(/T10:00:00[+-]/);
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();

    // the list picked up the change via the TimeStore refresh
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      "deep work",
    );
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      "02:30:15",
    );
  });

  it("editing the end time syncs the duration", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const dlg = await openEditDialog(fixture);
    const end = dlg.querySelector(
      'input[aria-label="end time"]',
    ) as HTMLInputElement;
    expect(end.value).toBe("10:05");
    end.value = "10:30";
    end.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();
    // 09:05 -> 10:30 = 1h 25m, reflected in the duration input
    expect(
      (dlg.querySelector('input[aria-label="duration"]') as HTMLInputElement)
        .value,
    ).toBe("01:25:00");

    dialogButton("Save").click();
    await flush();

    const rows = await exec.select("SELECT duration FROM time_entries");
    expect(rows[0].duration).toBe(5100);
  });

  it("editing the end time keeps a multi-day end day", async () => {
    // 26h entry: ends tomorrow 11:05
    await seedEntry(exec, "overnight", isoAt(0, "09:05"), 26 * 3600);

    const fixture = await createList();
    const dlg = await openEditDialog(fixture);
    const end = dlg.querySelector(
      'input[aria-label="end time"]',
    ) as HTMLInputElement;
    expect(end.value).toBe("11:05");
    end.value = "11:30";
    end.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();
    // the end day stays tomorrow: 09:05 -> tomorrow 11:30 = 26h 25m
    expect(
      (dlg.querySelector('input[aria-label="duration"]') as HTMLInputElement)
        .value,
    ).toBe("26:25:00");

    dialogButton("Save").click();
    await flush();

    const rows = await exec.select("SELECT duration FROM time_entries");
    expect(rows[0].duration).toBe(26 * 3600 + 1500);
  });

  it("a bare number in the duration input counts as minutes", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const dlg = await openEditDialog(fixture);
    setDur("5");
    await flush();
    fixture.detectChanges();

    dialogButton("Save").click();
    await flush();

    const rows = await exec.select("SELECT duration FROM time_entries");
    expect(rows[0].duration).toBe(300); // 5 -> 5 minutes
  });

  it("saving without touching the start preserves the stored start exactly", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    const before = await exec.select("SELECT started_at FROM time_entries");

    const fixture = await createList();
    const dlg = await openEditDialog(fixture);
    const d = dialogInput("(no description)");
    d.value = "renamed";
    d.dispatchEvent(new Event("input"));
    await flush();
    dialogButton("Save").click();
    await flush();

    const after = await exec.select("SELECT started_at FROM time_entries");
    expect(after[0].started_at).toBe(before[0].started_at);
    expect(after[0].started_at).toMatch(/T09:05:00[+-]/);
  });

  it("cancelling closes the dialog without persisting", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const dlg = await openEditDialog(fixture);
    const d = dialogInput("(no description)");
    d.value = "should not stick";
    d.dispatchEvent(new Event("input"));
    await flush();

    dialogButton("Cancel").click();
    await flush();
    fixture.detectChanges();

    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    const rows = await exec.select("SELECT description FROM time_entries");
    expect(rows).toEqual([{ description: "focus" }]);
  });

  it("delete asks for confirmation, then removes the entry and refreshes the list", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const dlg = await openEditDialog(fixture);

    dialogButton("Delete").click();
    await flush();
    fixture.detectChanges();
    expect(dialogRoot().textContent).toContain("Delete this entry?");
    expect(await exec.select("SELECT id FROM time_entries")).toHaveLength(1);

    dialogButton("Delete").click();
    await flush();
    fixture.detectChanges();

    expect(await exec.select("SELECT id FROM time_entries")).toHaveLength(0);
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      "No entries yet",
    );
  });

  it("the armed click issues the delete once, and a failed one disarms on settle", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
    const fixture = await createList();
    const c = fixture.componentInstance;
    const remove = jest
      .spyOn(TestBed.inject(EntriesService), "remove")
      .mockRejectedValue(new Error("disk full"));
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    c.view.openMenu(store.entries()[0]);
    c.onDeleteClick(); // the arming click writes nothing
    expect(remove).not.toHaveBeenCalled();

    c.onDeleteClick(); // confirmed
    // the orphan guard (ticket 05) resolves, then the delete attempt is issued
    await flush();
    expect(remove).toHaveBeenCalledTimes(1);

    await flush(); // the rejection + finally settle
    expect(c.view.confirmDelete()).toBe(false); // disarmed after the await settled

    remove.mockRestore();
    errorSpy.mockRestore();
  });

  it("shows a project badge on entries; a different project splits the group", async () => {
    await seedProjectEntry(exec, "standup", isoAt(0, "09:00"), 1800, "ACME");
    await seedProjectEntry(exec, "standup", isoAt(0, "09:30"), 1800, "ACME");
    await seedProjectEntry(exec, "standup", isoAt(0, "10:00"), 900);

    const el = (await createList()).nativeElement as HTMLElement;
    const day = el.querySelector("section") as HTMLElement;

    // two groups: the 2-entry ACME group + the flat project-less row
    const multi = day.querySelector("[data-group]") as HTMLElement;
    expect(multi).toBeTruthy();
    const trigger = multi.querySelector(
      'button[aria-label^="Show or hide"]',
    ) as HTMLElement;
    expect(trigger.textContent?.trim()).toBe("2");
    expect(multi.textContent).toContain("ACME"); // project badge in the group row

    const flat = day.querySelector("[data-entry-row]") as HTMLElement;
    expect(flat.textContent).toContain("standup");
    expect(flat.textContent).not.toContain("ACME");

    const badge = [...el.querySelectorAll('[data-slot="badge"]')].find(
      (b) => b.textContent?.trim() === "ACME",
    ) as HTMLElement;
    expect(badge).toBeTruthy();
    // same style as the project picker chip: colored dot + colored text
    expect(badge.getAttribute("style")).toContain("rgb(59, 130, 246)");
    expect(badge.classList.contains("rounded-md!")).toBe(true);
    expect(badge.querySelector(".rounded-full")).toBeTruthy();
  });

  it("the group dialog shows the group's project; saving it applies it to every child", async () => {
    await exec.execute("INSERT INTO projects (name) VALUES ('Beta')");
    await seedProjectEntry(exec, "standup", isoAt(0, "09:00"), 1800, "ACME");
    await seedProjectEntry(exec, "standup", isoAt(0, "09:30"), 1800, "ACME");

    const fixture = await createList();
    const dlg = await openGroupDialog(fixture);
    fixture.detectChanges();

    expect(dlg.textContent).toContain("Project"); // section label
    const pill = dlg.querySelector(
      'button[aria-label="Change project"]',
    ) as HTMLElement;
    expect(pill?.textContent).toContain("ACME"); // the group's project

    pill.click();
    await flush();
    fixture.detectChanges();
    const beta = document.querySelector(
      'button[aria-label="Project Beta"]',
    ) as HTMLElement;
    expect(beta).toBeTruthy();
    beta.click();
    await flush();
    fixture.detectChanges();

    dialogButton("Save").click();
    await flush();
    fixture.detectChanges();

    const betaId = await exec.select<{ id: number }>(
      "SELECT id FROM projects WHERE name = 'Beta'",
    );
    const rows = await exec.select(
      "SELECT project_id FROM time_entries ORDER BY id",
    );
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.project_id).toBe(betaId[0].id);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      "Beta",
    ); // badge in the refreshed list
  });

  it("the entry dialog shows the entry's project; 'No project' clears it on save", async () => {
    await seedProjectEntry(exec, "focus", isoAt(0, "09:05"), 3600, "ACME");

    const fixture = await createList();
    const dlg = await openEditDialog(fixture);
    fixture.detectChanges();

    const pill = dlg.querySelector(
      'button[aria-label="Change project"]',
    ) as HTMLElement;
    expect(pill?.textContent).toContain("ACME");

    pill.click();
    await flush();
    fixture.detectChanges();
    const noProject = document.querySelector(
      'button[aria-label="No project"]',
    ) as HTMLElement;
    expect(noProject).toBeTruthy();
    noProject.click();
    await flush();
    fixture.detectChanges();

    dialogButton("Save").click();
    await flush();

    expect(await exec.select("SELECT project_id FROM time_entries")).toEqual([
      { project_id: null },
    ]);
  });

  it("tags can be added to an entry in the dialog", async () => {
    await exec.execute(
      "INSERT INTO tags (label, color) VALUES ('work', '#3b82f6')",
    );
    await exec.execute(
      "INSERT INTO tags (label, color) VALUES ('home', '#8b5cf6')",
    );
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600, "work");

    const fixture = await createList();
    const dlg = await openEditDialog(fixture);
    await flush();
    fixture.detectChanges();

    const addBtn = dlg.querySelector(
      'button[aria-label="Add tag"]',
    ) as HTMLElement;
    expect(addBtn).toBeTruthy();
    addBtn.click();
    await flush();
    fixture.detectChanges();

    const item = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "home",
    ) as HTMLElement;
    expect(item).toBeTruthy();
    item.click();
    await flush();
    fixture.detectChanges();
    const pill = [...dlg.querySelectorAll('[data-slot="tag-pill"]')].find((p) =>
      p.textContent?.includes("home"),
    ) as HTMLElement;
    expect(pill?.textContent).toContain("home");

    dialogButton("Save").click();
    await flush();

    const joins = await exec.select(
      "SELECT tag_id FROM entry_tags ORDER BY tag_id",
    );
    expect(joins.map((r) => r.tag_id)).toEqual([1, 2]);
  });

  it("starts a new run with the entry's properties when clicking the play button", async () => {
    const entryId = await seedProjectEntry(
      exec,
      "replay me",
      isoAt(0, "09:00"),
      1800,
      "ACME",
    );
    await exec.execute(
      "UPDATE time_entries SET jira_key = 'ACME-42' WHERE id = ?",
      [entryId],
    );
    await exec.execute(
      "INSERT OR IGNORE INTO tags (label, color) VALUES ('deep', '#3b82f6')",
    );
    const tag = await exec.select<{ id: number }>(
      "SELECT id FROM tags WHERE label = 'deep'",
    );
    await exec.execute("INSERT INTO entry_tags VALUES (?, ?)", [
      entryId,
      tag[0].id,
    ]);

    const timer = TestBed.inject(Timer);
    const el = (await createList()).nativeElement as HTMLElement;
    const play = el.querySelector(
      'button[aria-label="Start timer with entry details"]',
    ) as HTMLElement;
    expect(play).toBeTruthy();

    play.click();
    await flush();

    const r = timer.running();
    expect(r).toBeTruthy();
    expect(r?.description).toBe("replay me");
    expect(r?.projectId).not.toBe(null);
    expect(r?.tagIds).toEqual([tag[0].id]);
    expect(r?.jiraKey).toBe("ACME-42");
  });

  it("renders tag chips with the persisted tag color", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:00"), 1800, "work");

    const el = (await createList()).nativeElement as HTMLElement;
    const badge = [...el.querySelectorAll('[data-slot="tag-pill"]')].find(
      (b) => b.textContent?.trim() === "work",
    ) as HTMLElement;
    expect(badge).toBeTruthy();
    expect(badge.getAttribute("style")).toContain(
      "rgba(59, 130, 246, 0.15)", // #3b82f6 @ 0x26 alpha, jsdom-serialized
    );
    expect(badge.getAttribute("style")).toContain("rgb(59, 130, 246)");
    expect(badge.getAttribute("style")).toContain("border-color");
  });

  describe("load older on scroll", () => {
    it("watches the footer sentinel and prepends the next page when it enters view", async () => {
      await seedEntry(exec, "recent", isoAt(0, "09:00"), 600);
      await seedEntry(exec, "older", isoAt(WINDOW_DAYS + 5, "09:00"), 600);

      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      expect(store.entries().map((e) => e.description)).toEqual(["recent"]);
      expect(
        el.querySelector('[data-test="load-older-sentinel"]'),
      ).toBeTruthy();
      expect(FakeIntersectionObserver.instances).toHaveLength(1);

      FakeIntersectionObserver.instances[0].fire(); // the footer scrolled in
      await flush(); // loadOlder runs
      fixture.detectChanges();
      expect(store.entries().map((e) => e.description)).toEqual([
        "older",
        "recent",
      ]);
      // window exhausted: the sentinel goes away with it
      expect(el.querySelector('[data-test="load-older-sentinel"]')).toBeNull();
    });

    it("watches nothing when all data fits the window", async () => {
      await seedEntry(exec, "recent", isoAt(0, "09:00"), 600);

      await createList();
      await flush();
      expect(store.entries().map((e) => e.description)).toEqual(["recent"]);
      expect(
        FakeIntersectionObserver.instances.flatMap((i) => i.observed),
      ).toHaveLength(0);
    });

    it("watches nothing in the empty state", async () => {
      await createList();
      await flush();
      expect(
        FakeIntersectionObserver.instances.flatMap((i) => i.observed),
      ).toHaveLength(0);
    });
  });

  it("offers a back-to-top button once scrolled down; clicking it smooth-scrolls the list to the top", async () => {
    await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

    const fixture = await createList();
    const el = fixture.nativeElement as HTMLElement;
    const list = el.querySelector('[data-test="entry-list"]') as HTMLElement;
    const btn = () =>
      el.querySelector('button[aria-label="Scroll back to top"]');

    expect(btn()).toBeNull(); // not yet scrolled

    list.scrollTop = 500;
    list.dispatchEvent(new Event("scroll"));
    fixture.detectChanges();
    expect(btn()).toBeTruthy();

    list.scrollTop = 0;
    list.dispatchEvent(new Event("scroll"));
    fixture.detectChanges();
    expect(btn()).toBeNull(); // back at the top

    list.scrollTop = 500;
    list.dispatchEvent(new Event("scroll"));
    fixture.detectChanges();
    const scrollTo = jest.fn();
    list.scrollTo = scrollTo;
    (btn() as HTMLElement).click();
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
  });

  describe("chip menus and removal", () => {
    it("clicking a project badge opens a menu that reassigns the entry's project", async () => {
      await exec.execute("INSERT INTO projects (name) VALUES ('Beta')");
      const id = await seedProjectEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        "ACME",
      );
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;

      const trigger = el.querySelector(
        'span[aria-label="Edit project"]',
      ) as HTMLElement;
      expect(trigger).toBeTruthy();
      trigger.click();
      fixture.detectChanges();
      await flush();
      expect(document.body.textContent).toContain("Beta");
      expect(document.body.textContent).toContain("No project");

      bodyMenuButton("Beta").click();
      fixture.detectChanges();
      await flush();
      fixture.detectChanges();

      const betaId = (
        await exec.select<{ id: number }>(
          "SELECT id FROM projects WHERE name = 'Beta'",
        )
      )[0].id;
      const row = await exec.select<{ project_id: number | null }>(
        "SELECT project_id FROM time_entries WHERE id = ?",
        [id],
      );
      expect(row[0].project_id).toBe(betaId);
      expect(el.textContent).toContain("Beta");
    });

    it("clicking a tag chip opens a menu that toggles the entry's tags", async () => {
      await exec.execute("INSERT INTO tags (label) VALUES ('personal')");
      const id = await seedEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        "work",
      );
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;

      const trigger = el.querySelector(
        'span[aria-label="Edit tags"]',
      ) as HTMLElement;
      expect(trigger).toBeTruthy();
      trigger.click();
      fixture.detectChanges();
      await flush();
      expect(document.body.textContent).toContain("personal");
      expect(document.body.textContent).toContain("work");

      bodyMenuButton("personal").click();
      fixture.detectChanges();
      await flush();
      fixture.detectChanges();

      const tags = await exec.select<{ tag_id: number }>(
        "SELECT tag_id FROM entry_tags WHERE entry_id = ? ORDER BY tag_id",
        [id],
      );
      expect(tags).toHaveLength(2);
      expect(el.textContent).toContain("personal");
    });

    it("the tag chip's × removes only that tag from the entry", async () => {
      const id = await seedEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        "work",
      );
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;

      const removeBtn = el.querySelector(
        'button[aria-label="Remove tag work"]',
      ) as HTMLElement;
      expect(removeBtn).toBeTruthy();
      removeBtn.click();
      fixture.detectChanges();
      await flush();
      fixture.detectChanges();

      const rows = await exec.select(
        "SELECT tag_id FROM entry_tags WHERE entry_id = ?",
        [id],
      );
      expect(rows).toHaveLength(0);
      expect(el.textContent).not.toContain("work");
    });

    it("the project badge's × clears the entry's project", async () => {
      const id = await seedProjectEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        "ACME",
      );
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;

      const removeBtn = el.querySelector(
        'button[aria-label="Remove project ACME"]',
      ) as HTMLElement;
      expect(removeBtn).toBeTruthy();
      removeBtn.click();
      fixture.detectChanges();
      await flush();
      fixture.detectChanges();

      const row = await exec.select<{ project_id: number | null }>(
        "SELECT project_id FROM time_entries WHERE id = ?",
        [id],
      );
      expect(row[0].project_id).toBeNull();
      expect(el.textContent).not.toContain("ACME");
    });

    it("group chips act on every entry in the group", async () => {
      await seedEntry(exec, "focus", isoAt(0, "09:05"), 600, "work");
      await seedEntry(exec, "focus", isoAt(0, "09:30"), 600, "work");
      await exec.execute("INSERT INTO tags (label) VALUES ('personal')");
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;

      const group = el.querySelector("[data-group]") as HTMLElement;
      expect(group).toBeTruthy();
      const trigger = group.querySelector(
        'span[aria-label="Edit tags"]',
      ) as HTMLElement;
      trigger.click();
      fixture.detectChanges();
      await flush();

      bodyMenuButton("personal").click();
      fixture.detectChanges();
      await flush();
      fixture.detectChanges();

      const rows = await exec.select(
        "SELECT entry_id, tag_id FROM entry_tags ORDER BY entry_id, tag_id",
      );
      expect(rows).toHaveLength(4); // both entries now carry both tags
    });

    it("the group badge's × clears the project on every entry in the group", async () => {
      await seedProjectEntry(exec, "standup", isoAt(0, "09:00"), 1800, "ACME");
      await seedProjectEntry(exec, "standup", isoAt(0, "09:30"), 1800, "ACME");
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;

      const group = el.querySelector("[data-group]") as HTMLElement;
      const removeBtn = group.querySelector(
        'button[aria-label="Remove project ACME"]',
      ) as HTMLElement;
      expect(removeBtn).toBeTruthy();
      removeBtn.click();
      fixture.detectChanges();
      await flush();
      fixture.detectChanges();

      const rows = await exec.select<{ project_id: number | null }>(
        "SELECT project_id FROM time_entries",
      );
      expect(rows).toHaveLength(2);
      for (const r of rows) expect(r.project_id).toBeNull();
      expect(el.textContent).not.toContain("ACME");
    });

    it("the inline description input takes the row's width while editing", async () => {
      await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;

      const desc = el.querySelector(
        'span[aria-label="Edit description"]',
      ) as HTMLElement;
      expect(desc).toBeTruthy();
      // the editor's root div (the span row sits between them)
      const block = desc.closest("div") as HTMLElement;
      expect(block.classList.contains("flex-1")).toBe(false);

      desc.click();
      fixture.detectChanges();

      expect(block.classList.contains("flex-1")).toBe(true);
      const input = block.querySelector('input[aria-label="Edit description"]');
      expect(input).toBeTruthy();
    });

    it("the inline time editor is one wrapping line with no inner wrapper", async () => {
      await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;

      const time = el.querySelector(
        'span[aria-label="Edit start, end and duration"]',
      ) as HTMLElement;
      expect(time).toBeTruthy();
      time.click();
      fixture.detectChanges();

      const editor = el.querySelector(".time-edit") as HTMLElement;
      expect(editor).toBeTruthy();
      expect(editor.classList.contains("flex-wrap")).toBe(true);
      expect(
        Array.from(editor.children).filter((c) => c.tagName === "DIV"),
      ).toHaveLength(0); // the old flex-col wrapper is gone
      expect(editor.querySelectorAll("input")).toHaveLength(3);
      expect(
        editor.querySelector('button[aria-label="Pick start day"]'),
      ).not.toBeNull();
      expect(
        editor.querySelector('button[aria-label="Pick end day"]'),
      ).not.toBeNull();
    });
  });

  // --- Jira key: mode-gated display and editing ------------------------------

  describe("Jira key (mode gated)", () => {
    it("display: mode on shows `KEY | description` on a single row", async () => {
      settings.setJiraMode(true);
      await seedEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        undefined,
        "ABC-12",
      );

      const el = (await createList()).nativeElement as HTMLElement;
      const key = el.querySelector(
        '[aria-label="Edit Jira key"]',
      ) as HTMLElement;
      expect(key.textContent?.trim()).toBe("ABC-12");
      const sep = key.nextElementSibling as HTMLElement;
      expect(sep.textContent).toBe("|");
      expect(sep.getAttribute("aria-hidden")).toBe("true");
      const desc = el.querySelector(
        '[aria-label="Edit description"]',
      ) as HTMLElement;
      expect(desc.textContent?.trim()).toBe("focus");
    });

    it("display: mode off never shows the key (stored key stays untouched)", async () => {
      await seedEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        undefined,
        "ABC-12",
      );

      const el = (await createList()).nativeElement as HTMLElement;
      const label = el.querySelector(
        '[aria-label="Edit description"]',
      ) as HTMLElement;
      expect(label.textContent).not.toContain("ABC-12");
      expect(label.textContent).toContain("focus");
    });

    it("display: a group shows the shared key; changing a child's key splits it into its own group (mode on)", async () => {
      settings.setJiraMode(true);
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:00"),
        1800,
        "work",
        "ABC-1",
      );
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:30"),
        1800,
        "work",
        "ABC-1",
      );

      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      const group = el.querySelector(
        "[data-group] > div[data-group-row]",
      ) as HTMLElement;
      const key = group.querySelector(
        '[aria-label="Edit Jira key"]',
      ) as HTMLElement;
      expect(key.textContent?.trim()).toBe("ABC-1");
      const label = group.querySelector(
        '[aria-label="Edit description"]',
      ) as HTMLElement;
      expect(label.textContent).toContain("standup");

      // The key is part of the mode-on group identity: a changed key does not
      // produce a mixed-key group but splits off into its own (1-entry) group.
      const rows = await exec.select<{ id: number }>(
        "SELECT id FROM time_entries",
      );
      await exec.execute(
        "UPDATE time_entries SET jira_key = NULL WHERE id = ?",
        [rows[0].id],
      );
      await store.refresh();
      fixture.detectChanges();
      const day = el.querySelector("section") as HTMLElement;
      expect(day.querySelectorAll("[data-group]")).toHaveLength(0);
      const singles = [...day.querySelectorAll("[data-entry-row]")];
      expect(singles).toHaveLength(2);
      const keyed = singles.find((r) => r.textContent?.includes("ABC-1"));
      const keyless = singles.find((r) => !r.textContent?.includes("ABC-1"));
      expect(keyed).toBeTruthy();
      expect(keyless).toBeTruthy();
      expect(keyless?.textContent).toContain("standup");
    });

    it("edit dialog: a synced entry's key field is locked (disabled) while its link is active", async () => {
      settings.setJiraMode(true);
      const id = await seedEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        undefined,
        "TPROJ-1",
      );
      // A synced entry: all four sync columns set (jiraSyncRecord non-null).
      await exec.execute(
        `UPDATE time_entries SET jira_worklog_id = 'wl-1', jira_issue_key = 'TPROJ-1', jira_issue_id = '9', jira_synced_at = ? WHERE id = ?`,
        [isoAt(0, "10:00"), id],
      );

      const fixture = await createList();
      const dlg = await openEditDialog(fixture);
      fixture.detectChanges();

      const keyInput = dlg.querySelector(
        'input[aria-label="Jira key"]',
      ) as HTMLInputElement;
      expect(keyInput).toBeTruthy();
      expect(keyInput.disabled).toBe(true);
      expect(keyInput.value).toBe("TPROJ-1");
    });

    it("edit dialog: an unsynced entry's key field is editable", async () => {
      settings.setJiraMode(true);
      await seedEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        undefined,
        "TPROJ-1",
      );

      const fixture = await createList();
      const dlg = await openEditDialog(fixture);
      fixture.detectChanges();

      const keyInput = dlg.querySelector(
        'input[aria-label="Jira key"]',
      ) as HTMLInputElement;
      expect(keyInput).toBeTruthy();
      expect(keyInput.disabled).toBe(false);
    });

    it("inline: clicking the key span opens a key-only editor; the description span opens a desc-only editor (no blur race)", async () => {
      settings.setJiraMode(true);
      await seedEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        undefined,
        "ABC-12",
      );

      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;

      // key span: the key-only editor (no description input in the row)
      (el.querySelector('[aria-label="Edit Jira key"]') as HTMLElement).click();
      await flush();
      fixture.detectChanges();
      const key = el.querySelector(
        'input[aria-label="Jira key"]',
      ) as HTMLInputElement;
      expect(key).toBeTruthy();
      expect(key.value).toBe("ABC-12");
      expect(
        el.querySelector('input[aria-label="Edit description"]'),
      ).toBeNull();
      // focusing the key input does not close the edit: one input per mode,
      // so no sibling blur can commit it
      key.dispatchEvent(new Event("focus"));
      fixture.detectChanges();
      expect(el.querySelector('input[aria-label="Jira key"]')).toBeTruthy();

      // Escape cancels; the display is restored
      key.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      fixture.detectChanges();
      expect(el.querySelector('[aria-label="Edit Jira key"]')).toBeTruthy();

      // description span: the desc-only editor (no key input in the row)
      (
        el.querySelector('[aria-label="Edit description"]') as HTMLElement
      ).click();
      await flush();
      fixture.detectChanges();
      expect(
        el.querySelector('input[aria-label="Edit description"]'),
      ).toBeTruthy();
      expect(el.querySelector('input[aria-label="Jira key"]')).toBeNull();
    });

    it("inline: a valid key persists UPPERCASE via the key editor; an invalid one is dropped, the description is untouched", async () => {
      settings.setJiraMode(true);
      await seedEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        undefined,
        "ABC-12",
      );

      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      (el.querySelector('[aria-label="Edit Jira key"]') as HTMLElement).click();
      await flush();
      fixture.detectChanges();

      const key = el.querySelector(
        'input[aria-label="Jira key"]',
      ) as HTMLInputElement;
      key.value = "abc-99"; // no existing key matches: the list stays closed
      key.dispatchEvent(new Event("input"));
      key.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      await flush();
      fixture.detectChanges();
      expect(await exec.select("SELECT jira_key FROM time_entries")).toEqual([
        { jira_key: "ABC-99" },
      ]);

      // an invalid key: highlighted, discarded on commit; the description saves
      (el.querySelector('[aria-label="Edit Jira key"]') as HTMLElement).click();
      await flush();
      fixture.detectChanges();
      const key2 = el.querySelector(
        'input[aria-label="Jira key"]',
      ) as HTMLInputElement;
      key2.value = "no key";
      key2.dispatchEvent(new Event("input"));
      fixture.detectChanges();
      expect(key2.classList.contains("border-destructive")).toBe(true);
      key2.dispatchEvent(new Event("blur")); // blur commits the key edit
      await flush();
      fixture.detectChanges();
      const rows = await exec.select<{
        description: string;
        jira_key: string | null;
      }>("SELECT description, jira_key FROM time_entries");
      expect(rows).toEqual([{ description: "focus", jira_key: null }]);
    });

    it("inline: '+ Add ticket' suggests existing keys while typing, same as the header input", async () => {
      settings.setJiraMode(true);
      await seedEntry(
        exec,
        "deploy",
        isoAt(0, "08:00"),
        1800,
        undefined,
        "TPROJ-7",
      );
      await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600, undefined, null);

      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      const row = [...el.querySelectorAll("[data-entry-row]")].find((r) =>
        r.textContent?.includes("focus"),
      ) as HTMLElement;
      (row.querySelector('[aria-label="Add Jira key"]') as HTMLElement).click();
      await flush();
      fixture.detectChanges();

      const key = el.querySelector(
        'input[aria-label="Jira key"]',
      ) as HTMLInputElement;
      key.value = "tpr"; // substring of TPROJ-7
      key.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();
      const options = [
        ...el.querySelectorAll("ul[role='listbox'] li[role='option']"),
      ].map((o) => o.textContent?.trim());
      expect(options).toEqual(["TPROJ-7"]);

      // Enter commits the highlighted suggestion
      key.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      await flush();
      fixture.detectChanges();
      const rows = await exec.select<{
        description: string;
        jira_key: string | null;
      }>("SELECT description, jira_key FROM time_entries");
      expect(rows).toContainEqual({
        description: "focus",
        jira_key: "TPROJ-7",
      });
    });

    it("inline: a keyless row shows '+ Add ticket' (mode on only); clicking it opens the key editor and a typed key persists", async () => {
      await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600, undefined, null);

      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      // mode off: no affordance at all
      expect(el.querySelector('[aria-label="Add Jira key"]')).toBeNull();

      settings.setJiraMode(true);
      fixture.detectChanges();
      const add = el.querySelector(
        '[aria-label="Add Jira key"]',
      ) as HTMLElement;
      expect(add.textContent?.trim()).toBe("+ Add ticket");

      (add as HTMLElement).click();
      await flush();
      fixture.detectChanges();
      const key = el.querySelector(
        'input[aria-label="Jira key"]',
      ) as HTMLInputElement;
      expect(key).toBeTruthy();
      expect(key.value).toBe("");

      key.value = "abc-9";
      key.dispatchEvent(new Event("input"));
      key.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      await flush();
      fixture.detectChanges();
      expect(await exec.select("SELECT jira_key FROM time_entries")).toEqual([
        { jira_key: "ABC-9" },
      ]);
      // the display now shows the key span, the affordance is gone
      expect(el.querySelector('[aria-label="Edit Jira key"]')).toBeTruthy();
      expect(el.querySelector('[aria-label="Add Jira key"]')).toBeNull();
    });

    it("inline: the key editor suggests existing keys; ArrowDown + Enter commits the highlighted one UPPERCASE", async () => {
      settings.setJiraMode(true);
      await seedEntry(
        exec,
        "first",
        isoAt(0, "09:00"),
        1800,
        undefined,
        "ABC-1",
      );
      await seedEntry(
        exec,
        "second",
        isoAt(0, "09:30"),
        1800,
        undefined,
        "ABC-2",
      );

      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      const row = [...el.querySelectorAll("[data-entry-row]")].find((r) =>
        r.textContent?.includes("second"),
      ) as HTMLElement;
      (
        row.querySelector('[aria-label="Edit Jira key"]') as HTMLElement
      ).click();
      await flush();
      fixture.detectChanges();

      const key = el.querySelector(
        'input[aria-label="Jira key"]',
      ) as HTMLInputElement;
      key.value = "a"; // matches both keys: the list opens, newest first
      key.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();
      const options = [
        ...el.querySelectorAll("ul[role='listbox'] li[role='option']"),
      ];
      expect(options.map((o) => o.textContent?.trim())).toEqual([
        "ABC-2",
        "ABC-1",
      ]);

      key.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        }),
      );
      fixture.detectChanges();
      key.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
      await flush();
      fixture.detectChanges();
      // "second" (ABC-2) now carries the picked key
      const rows = await exec.select<{ jira_key: string | null }>(
        "SELECT jira_key FROM time_entries ORDER BY jira_key",
      );
      expect(rows).toEqual([{ jira_key: "ABC-1" }, { jira_key: "ABC-1" }]);
    });

    it("inline: editing a group's key applies it to every entry of the group", async () => {
      settings.setJiraMode(true);
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:00"),
        1800,
        "work",
        "ABC-1",
      );
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:30"),
        1800,
        "work",
        "ABC-1",
      );

      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      const groupRow = el.querySelector(
        "[data-group] > div[data-group-row]",
      ) as HTMLElement;
      (
        groupRow.querySelector('[aria-label="Edit Jira key"]') as HTMLElement
      ).click();
      await flush();
      fixture.detectChanges();

      const key = el.querySelector(
        'input[aria-label="Jira key"]',
      ) as HTMLInputElement;
      key.value = "abc-4"; // matches no existing key: list stays closed
      key.dispatchEvent(new Event("input"));
      key.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      await flush();
      fixture.detectChanges();
      const rows = await exec.select("SELECT jira_key FROM time_entries");
      expect(rows).toEqual([{ jira_key: "ABC-4" }, { jira_key: "ABC-4" }]);
    });

    it("dialog: mode on adds the key field; a valid key saves UPPERCASE", async () => {
      settings.setJiraMode(true);
      await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

      const fixture = await createList();
      const dlg = await openEditDialog(fixture);
      fixture.detectChanges();

      const key = dlg.querySelector(
        'input[aria-label="Jira key"]',
      ) as HTMLInputElement;
      expect(key).toBeTruthy();
      expect(key.value).toBe("");
      key.value = "abc-12";
      key.dispatchEvent(new Event("input"));
      dialogButton("Save").click();
      await flush();
      fixture.detectChanges();
      const rows = await exec.select<{
        description: string;
        jira_key: string | null;
      }>("SELECT description, jira_key FROM time_entries");
      expect(rows).toEqual([{ description: "focus", jira_key: "ABC-12" }]);
    });

    it("dialog: an invalid key is highlighted and dropped, the rest still saves", async () => {
      settings.setJiraMode(true);
      await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

      const fixture = await createList();
      const dlg = await openEditDialog(fixture);
      fixture.detectChanges();

      const key = dlg.querySelector(
        'input[aria-label="Jira key"]',
      ) as HTMLInputElement;
      key.value = "no key";
      key.dispatchEvent(new Event("input"));
      fixture.detectChanges();
      expect(key.getAttribute("data-spartan-invalid")).toBe("true");

      const d = dialogInput("(no description)");
      d.value = "kept";
      d.dispatchEvent(new Event("input"));
      dialogButton("Save").click();
      await flush();
      fixture.detectChanges();
      const rows = await exec.select<{
        description: string;
        jira_key: string | null;
      }>("SELECT description, jira_key FROM time_entries");
      expect(rows).toEqual([{ description: "kept", jira_key: null }]);
    });

    it("dialog: mode off has no key field and leaves the stored key untouched", async () => {
      await seedEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        undefined,
        "ABC-9",
      );

      const fixture = await createList();
      const dlg = await openEditDialog(fixture);
      fixture.detectChanges();

      expect(dlg.querySelector('input[aria-label="Jira key"]')).toBeNull();
      const d = dialogInput("(no description)");
      d.value = "changed";
      d.dispatchEvent(new Event("input"));
      dialogButton("Save").click();
      await flush();
      fixture.detectChanges();
      const rows = await exec.select<{
        description: string;
        jira_key: string | null;
      }>("SELECT description, jira_key FROM time_entries");
      expect(rows).toEqual([{ description: "changed", jira_key: "ABC-9" }]);
    });

    it("inline: mode on, the suggestion row shows the key and the picked key is adopted onto the entry", async () => {
      settings.setJiraMode(true);
      await seedEntry(
        exec,
        "deep work",
        isoAt(1, "09:00"),
        3600,
        undefined,
        "ABC-7",
      );
      await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      (
        el.querySelector('[aria-label="Edit description"]') as HTMLElement
      ).click();
      await flush();
      fixture.detectChanges();

      const input = el.querySelector(
        'input[aria-label="Edit description"]',
      ) as HTMLInputElement;
      input.value = "deep";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      const row = el.querySelector(
        "ul[role='listbox'] li[role='option'] button",
      ) as HTMLElement;
      expect(row.textContent).toContain("deep work");
      expect(row.textContent).toContain("ABC-7"); // key shows next to the chips
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();

      const rows = await exec.select<{
        description: string;
        jira_key: string | null;
      }>("SELECT description, jira_key FROM time_entries ORDER BY id");
      expect(rows).toEqual([
        { description: "deep work", jira_key: "ABC-7" },
        { description: "deep work", jira_key: "ABC-7" },
      ]);
    });

    it("inline: mode on, picking a keyless suggestion clears the entry's key", async () => {
      settings.setJiraMode(true);
      // newest = the entry being edited, carrying a key
      await seedEntry(
        exec,
        "deep work",
        isoAt(0, "09:05"),
        3600,
        undefined,
        "ABC-7",
      );
      // older = the keyless suggestion source
      await seedEntry(exec, "focus", isoAt(1, "09:00"), 3600);

      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      (
        el.querySelector('[aria-label="Edit description"]') as HTMLElement
      ).click();
      await flush();
      fixture.detectChanges();

      const input = el.querySelector(
        'input[aria-label="Edit description"]',
      ) as HTMLInputElement;
      input.value = "focus";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      const row = el.querySelector(
        "ul[role='listbox'] li[role='option'] button",
      ) as HTMLElement;
      expect(row.textContent).toContain("focus");
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();

      const rows = await exec.select<{
        description: string;
        jira_key: string | null;
      }>("SELECT description, jira_key FROM time_entries ORDER BY id");
      expect(rows).toEqual([
        { description: "focus", jira_key: null }, // edited entry: key cleared
        { description: "focus", jira_key: null },
      ]);
    });

    it("inline: mode off, no key in the suggestion row and none adopted", async () => {
      await seedEntry(
        exec,
        "deep work",
        isoAt(1, "09:00"),
        3600,
        undefined,
        "ABC-7",
      );
      await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      (
        el.querySelector('[aria-label="Edit description"]') as HTMLElement
      ).click();
      await flush();
      fixture.detectChanges();

      const input = el.querySelector(
        'input[aria-label="Edit description"]',
      ) as HTMLInputElement;
      input.value = "deep";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      const row = el.querySelector(
        "ul[role='listbox'] li[role='option'] button",
      ) as HTMLElement;
      expect(row.textContent).toContain("deep work");
      expect(row.textContent).not.toContain("ABC-7");
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();

      const rows = await exec.select<{
        description: string;
        jira_key: string | null;
      }>("SELECT description, jira_key FROM time_entries ORDER BY id");
      expect(rows).toEqual([
        { description: "deep work", jira_key: "ABC-7" },
        { description: "deep work", jira_key: null }, // stored key untouched, none adopted
      ]);
    });

    it("mode on: entries differing only by jira key render as separate groups", async () => {
      settings.setJiraMode(true);
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:00"),
        1800,
        "work",
        "ABC-1",
      );
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:30"),
        1800,
        "work",
        "ABC-2",
      );

      const el = (await createList()).nativeElement as HTMLElement;
      const day = el.querySelector("section") as HTMLElement;
      expect(day.querySelectorAll("[data-group]")).toHaveLength(0);
      const rows = [...day.querySelectorAll("[data-entry-row]")];
      expect(rows).toHaveLength(2); // two 1-entry groups, split by key
      expect(rows[0].textContent).toContain("ABC-2"); // newest first
      expect(rows[1].textContent).toContain("ABC-1");
    });

    it("mode off: entries differing only by jira key merge into one group", async () => {
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:00"),
        1800,
        "work",
        "ABC-1",
      );
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:30"),
        1800,
        "work",
        "ABC-2",
      );

      const el = (await createList()).nativeElement as HTMLElement;
      const day = el.querySelector("section") as HTMLElement;
      const groups = day.querySelectorAll("[data-group]");
      expect(groups).toHaveLength(1); // pre-feature identity: desc + project + tags
      expect(
        groups[0]
          .querySelector('button[aria-label^="Show or hide"]')
          ?.textContent?.trim(),
      ).toBe("2"); // merged children
      expect(groups[0].textContent).toContain("01:00:00"); // summed 1800 + 1800
    });

    it("flipping jiraMode re-groups the open list live (split, then merge, then split)", async () => {
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:00"),
        1800,
        "work",
        "ABC-1",
      );
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:30"),
        1800,
        "work",
        "ABC-2",
      );

      const fixture = await createList(); // mode off: one merged group
      const el = fixture.nativeElement as HTMLElement;
      let day = el.querySelector("section") as HTMLElement;
      expect(day.querySelectorAll("[data-group]")).toHaveLength(1);
      expect(day.querySelectorAll("[data-entry-row]")).toHaveLength(0);

      settings.setJiraMode(true);
      fixture.detectChanges(); // re-split: the hidden key re-enters the identity
      day = el.querySelector("section") as HTMLElement;
      expect(day.querySelectorAll("[data-group]")).toHaveLength(0);
      expect(day.querySelectorAll("[data-entry-row]")).toHaveLength(2);

      settings.setJiraMode(false);
      fixture.detectChanges(); // merge again
      day = el.querySelector("section") as HTMLElement;
      expect(day.querySelectorAll("[data-group]")).toHaveLength(1);
      expect(day.querySelectorAll("[data-entry-row]")).toHaveLength(0);
    });

    it("dialog: mode on, picking a suggestion adopts its key and saves it", async () => {
      settings.setJiraMode(true);
      await seedEntry(
        exec,
        "deep work",
        isoAt(1, "09:00"),
        3600,
        undefined,
        "ABC-8",
      );
      await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);

      const fixture = await createList();
      const dlg = await openEditDialog(fixture);
      fixture.detectChanges();

      const d = dialogInput("(no description)");
      d.value = "deep";
      d.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();
      const row = dlg.querySelector(
        "ul[role='listbox'] li[role='option'] button",
      ) as HTMLElement;
      expect(row.textContent).toContain("ABC-8");
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();
      expect(
        (dlg.querySelector('input[aria-label="Jira key"]') as HTMLInputElement)
          .value,
      ).toBe("ABC-8"); // the picked key rides into the key field

      dialogButton("Save").click();
      await flush();
      fixture.detectChanges();
      const rows = await exec.select<{
        description: string;
        jira_key: string | null;
      }>("SELECT description, jira_key FROM time_entries ORDER BY id");
      expect(rows).toEqual([
        { description: "deep work", jira_key: "ABC-8" },
        { description: "deep work", jira_key: "ABC-8" },
      ]);
    });

    it("dialog: mode on, picking a keyless suggestion clears the key on save", async () => {
      settings.setJiraMode(true);
      // the dialog opens the highest-id entry: seed it last, with the key
      await seedEntry(exec, "focus", isoAt(1, "09:00"), 3600);
      await seedEntry(
        exec,
        "deep work",
        isoAt(0, "09:05"),
        3600,
        undefined,
        "ABC-8",
      );

      const fixture = await createList();
      const dlg = await openEditDialog(fixture);
      fixture.detectChanges();
      expect(
        (dlg.querySelector('input[aria-label="Jira key"]') as HTMLInputElement)
          .value,
      ).toBe("ABC-8");

      const d = dialogInput("(no description)");
      d.value = "focus";
      d.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();
      const row = dlg.querySelector(
        "ul[role='listbox'] li[role='option'] button",
      ) as HTMLElement;
      expect(row.textContent).toContain("focus");
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();
      expect(
        (dlg.querySelector('input[aria-label="Jira key"]') as HTMLInputElement)
          .value,
      ).toBe(""); // the keyless pick cleared the key field

      dialogButton("Save").click();
      await flush();
      fixture.detectChanges();
      const rows = await exec.select<{
        description: string;
        jira_key: string | null;
      }>("SELECT description, jira_key FROM time_entries ORDER BY id");
      expect(rows).toEqual([
        { description: "focus", jira_key: null }, // saved: key cleared
        { description: "focus", jira_key: null },
      ]);
    });

    it("dialog: the key field suggests matching keys; pick and Enter apply them", async () => {
      settings.setJiraMode(true);
      await seedEntry(
        exec,
        "deep work",
        isoAt(1, "09:00"),
        3600,
        undefined,
        "abc-8",
      );
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:00"),
        1800,
        undefined,
        "abc-1",
      );

      const fixture = await createList();
      const dlg = await openEditDialog(fixture);
      fixture.detectChanges();
      const k = dlg.querySelector(
        'input[aria-label="Jira key"]',
      ) as HTMLInputElement;

      k.value = "ab";
      k.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();
      const options = () =>
        Array.from(
          dlg.querySelectorAll("ul[role='listbox'] li[role='option'] button"),
        ) as HTMLElement[];
      expect(options().map((b) => b.textContent?.trim())).toEqual([
        "abc-1",
        "abc-8",
      ]); // substring match, most recent first

      options()[1].dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
      fixture.detectChanges();
      expect(k.value).toBe("ABC-8"); // the pick applies the normalized key

      k.value = "ab";
      k.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();
      k.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      await flush();
      fixture.detectChanges();
      expect(k.value).toBe("ABC-1"); // Enter applies the highlighted key
    });
  });

  describe("Log to Jira context-menu item", () => {
    it("is disabled when the right-clicked entry has no Jira key", async () => {
      await seedEntry(exec, "no key", isoAt(0, "09:00"), 1800, undefined, null);
      const fixture = await createList();
      const c = fixture.componentInstance;
      c.view.openMenu(store.entries()[0]);
      expect(c.view.menuHasJiraKey()).toBe(false);
    });

    it("is enabled when the right-clicked entry has a Jira key", async () => {
      await seedEntry(
        exec,
        "with key",
        isoAt(0, "09:00"),
        1800,
        undefined,
        "ABC-1",
      );
      const fixture = await createList();
      const c = fixture.componentInstance;
      c.view.openMenu(store.entries()[0]);
      expect(c.view.menuHasJiraKey()).toBe(true);
    });

    it("opens the hint popover on hover when the key is missing", async () => {
      await seedEntry(exec, "no key", isoAt(0, "09:00"), 1800, undefined, null);
      const fixture = await createList();
      const c = fixture.componentInstance;
      c.view.openMenu(store.entries()[0]);
      const popover = c.jiraKeyHintPopover();
      expect(popover).toBeDefined();
      const originSpy = jest.spyOn(popover!, "setOrigin");
      const openSpy = jest.spyOn(popover!, "open");
      c.onJiraKeyHintHoverEnter({ currentTarget: document.body } as MouseEvent);
      expect(originSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledTimes(1);
      originSpy.mockRestore();
      openSpy.mockRestore();
    });

    it("does not open the hint popover on hover when the key is present", async () => {
      await seedEntry(
        exec,
        "with key",
        isoAt(0, "09:00"),
        1800,
        undefined,
        "ABC-1",
      );
      const fixture = await createList();
      const c = fixture.componentInstance;
      c.view.openMenu(store.entries()[0]);
      const popover = c.jiraKeyHintPopover();
      const openSpy = jest.spyOn(popover!, "open");
      c.onJiraKeyHintHoverEnter({ currentTarget: document.body } as MouseEvent);
      expect(openSpy).not.toHaveBeenCalled();
      openSpy.mockRestore();
    });

    it("closes the hint popover when the hover leaves", async () => {
      await seedEntry(exec, "no key", isoAt(0, "09:00"), 1800, undefined, null);
      const fixture = await createList();
      const c = fixture.componentInstance;
      c.view.openMenu(store.entries()[0]);
      const popover = c.jiraKeyHintPopover();
      const closeSpy = jest.spyOn(popover!, "close");
      c.onJiraKeyHintHoverLeave();
      expect(closeSpy).toHaveBeenCalledTimes(1);
      closeSpy.mockRestore();
    });

    async function openEntryMenuFor(jiraKey: string | null) {
      await seedEntry(
        exec,
        jiraKey ? "with key" : "no key",
        isoAt(0, "09:00"),
        1800,
        undefined,
        jiraKey,
      );
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      const row = el.querySelector("[data-entry-row]") as HTMLElement;
      row.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
      fixture.detectChanges();
      await flush();
      return fixture;
    }

    it("renders the Log to Jira menu item disabled when the entry has no key", async () => {
      await openEntryMenuFor(null);
      await waitFor(() => {
        const menu = document.querySelector(
          '[data-slot="dropdown-menu"]',
        ) as HTMLElement;
        expect(menu).not.toBeNull();
        const btn = [...menu.querySelectorAll("button")].find((b) =>
          b.textContent?.includes("Log to Jira"),
        );
        expect(btn).toBeDefined();
        expect(btn.hasAttribute("disabled")).toBe(true);
      });
    });

    it("renders the Log to Jira menu item enabled when the entry has a key", async () => {
      await openEntryMenuFor("ABC-1");
      await waitFor(() => {
        const menu = document.querySelector(
          '[data-slot="dropdown-menu"]',
        ) as HTMLElement;
        expect(menu).not.toBeNull();
        const btn = [...menu.querySelectorAll("button")].find((b) =>
          b.textContent?.includes("Log to Jira"),
        );
        expect(btn).toBeDefined();
        expect(btn.hasAttribute("disabled")).toBe(false);
      });
    });

    it("shows the hint popover when hovering the disabled item", async () => {
      const fixture = await openEntryMenuFor(null);
      const menu = await waitFor(() => {
        const m = document.querySelector('[data-slot="dropdown-menu"]');
        expect(m).not.toBeNull();
        return m as HTMLElement;
      });
      const logBtn = [...menu.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Log to Jira"),
      ) as HTMLElement;
      expect(logBtn.hasAttribute("disabled")).toBe(true);
      const span = logBtn.parentElement as HTMLElement; // hover wrapper
      span.dispatchEvent(
        new MouseEvent("mouseenter", { bubbles: false, cancelable: true }),
      );
      await flush();
      fixture.detectChanges();
      await waitFor(() => {
        const pop = document.querySelector('[data-slot="popover-content"]');
        expect(pop).not.toBeNull();
        expect((pop as HTMLElement).textContent).toContain("No Jira key");
      });
    });
    it("keeps the right-clicked row highlighted while the menu is open", async () => {
      const fixture = await openEntryMenuFor(null);
      const c = fixture.componentInstance;
      const el = fixture.nativeElement as HTMLElement;
      const row = el.querySelector("[data-entry-row]") as HTMLElement;
      // the row the menu opened on is highlighted (accent) while the menu is up
      expect(row.hasAttribute("data-ctx-active")).toBe(true);
      // closing the menu drops the highlight
      c.onContextMenuClosed();
      fixture.detectChanges();
      expect(row.hasAttribute("data-ctx-active")).toBe(false);
    });
  });

  describe("Jira action labels follow the group's sync state", () => {
    type Sync = "none" | "current" | "out-of-date";

    async function seedGroup(
      rows: { hm: string; sync: Sync }[],
    ): Promise<void> {
      for (const r of rows) {
        const id = await seedEntry(
          exec,
          "standup",
          isoAt(0, r.hm),
          1800,
          undefined,
          "TPROJ-1",
        );
        if (r.sync === "none") continue;
        const outOfDate = r.sync === "out-of-date";
        const syncedAt = outOfDate ? isoAt(0, "10:00") : isoAt(0, "12:00");
        const updatedAt = outOfDate ? isoAt(0, "11:00") : null;
        await exec.execute(
          `UPDATE time_entries SET jira_worklog_id = ?, jira_issue_key = 'TPROJ-1', jira_issue_id = '9', jira_synced_at = ?, updated_at = ? WHERE id = ?`,
          [`wl-${id}`, syncedAt, updatedAt, id],
        );
      }
    }

    /** The group's and the entry's "Log to Jira" labels for the given members. */
    async function labelsFor(
      rows: { hm: string; sync: Sync }[],
    ): Promise<{ group: string; entry: string }> {
      await seedGroup(rows);
      const fixture = await createList();
      const c = fixture.componentInstance;
      const g = c.days()[0].groups[0];
      // opening one menu clears the other's target, so read each right after
      // it is set.
      c.view.openMenu(g.entries[0]);
      const entry = c.logToJiraLabel();
      c.view.openMenu(g);
      return { group: c.logToJiraLabel(), entry };
    }

    it("reads Re-log for a group whose every entry is synced and current", async () => {
      const labels = await labelsFor([
        { hm: "09:00", sync: "current" },
        { hm: "09:30", sync: "current" },
      ]);
      expect(labels).toEqual({
        group: "Re-log to Jira",
        entry: "Re-log to Jira",
      });
    });

    it("reads Re-log for a group whose every entry is synced but out of date", async () => {
      const labels = await labelsFor([
        { hm: "09:00", sync: "current" },
        { hm: "09:30", sync: "out-of-date" },
      ]);
      expect(labels).toEqual({
        group: "Re-log to Jira",
        entry: "Re-log to Jira",
      });
    });

    it("reads Log for a group with mixed sync state, even when the earliest entry is synced", async () => {
      const labels = await labelsFor([
        { hm: "09:00", sync: "current" },
        { hm: "09:30", sync: "none" },
      ]);
      expect(labels).toEqual({ group: "Log to Jira", entry: "Log to Jira" });
    });

    it("reads Log for a group whose entries are all unsynced", async () => {
      const labels = await labelsFor([
        { hm: "09:00", sync: "none" },
        { hm: "09:30", sync: "none" },
      ]);
      expect(labels).toEqual({ group: "Log to Jira", entry: "Log to Jira" });
    });

    it("keeps the single-entry row on the entry's own sync state", async () => {
      expect(await labelsFor([{ hm: "09:00", sync: "current" }])).toEqual({
        group: "Re-log to Jira",
        entry: "Re-log to Jira",
      });
    });

    it("keeps a single out-of-date entry on Re-log", async () => {
      expect(await labelsFor([{ hm: "09:00", sync: "out-of-date" }])).toEqual({
        group: "Re-log to Jira",
        entry: "Re-log to Jira",
      });
    });

    it("keeps a single unsynced entry on Log", async () => {
      expect(await labelsFor([{ hm: "09:00", sync: "none" }])).toEqual({
        group: "Log to Jira",
        entry: "Log to Jira",
      });
    });
  });

  describe("day-header Jira icon follows the day's sync status", () => {
    type Sync = "none" | "current" | "out-of-date";

    /** One day, one keyed group per row set; `key` null renders a keyless group. */
    async function iconFor(
      rows: {
        hm: string;
        description: string;
        jiraKey: string | null;
        sync: Sync;
      }[],
    ): Promise<{ icon: string; color: string }> {
      for (const r of rows) {
        const id = await seedEntry(
          exec,
          r.description,
          isoAt(0, r.hm),
          1800,
          undefined,
          r.jiraKey,
        );
        if (r.sync === "none") continue;
        const outOfDate = r.sync === "out-of-date";
        await exec.execute(
          `UPDATE time_entries SET jira_worklog_id = ?, jira_issue_key = ?, jira_issue_id = '9', jira_synced_at = ?, updated_at = ? WHERE id = ?`,
          [
            `wl-${id}`,
            r.jiraKey,
            outOfDate ? isoAt(0, "10:00") : isoAt(0, "12:00"),
            outOfDate ? isoAt(0, "11:00") : null,
            id,
          ],
        );
      }
      const fixture = await createList();
      const day = fixture.componentInstance.days()[0];
      return {
        icon: fixture.componentInstance.dayJiraIcon(day),
        color: fixture.componentInstance.dayJiraButtonClass(day),
      };
    }

    it("shows the plain ticket when no group carries a Jira key", async () => {
      const { icon, color } = await iconFor([
        { hm: "09:00", description: "standup", jiraKey: null, sync: "none" },
        { hm: "09:30", description: "plan", jiraKey: null, sync: "none" },
      ]);
      expect(icon).toBe("lucideTicket");
      expect(color).toContain("text-muted-foreground");
    });

    it("shows the check when every keyed group is synced and current", async () => {
      const { icon, color } = await iconFor([
        {
          hm: "09:00",
          description: "standup",
          jiraKey: "TPROJ-1",
          sync: "current",
        },
        {
          hm: "09:30",
          description: "plan",
          jiraKey: "TPROJ-2",
          sync: "current",
        },
      ]);
      expect(icon).toBe("lucideTicketCheck");
      expect(color).toContain("text-green-500");
    });

    it("shows the slash when a keyed group is unsynced", async () => {
      const { icon, color } = await iconFor([
        {
          hm: "09:00",
          description: "standup",
          jiraKey: "TPROJ-1",
          sync: "none",
        },
      ]);
      expect(icon).toBe("lucideTicketSlash");
      expect(color).toContain("text-amber-500");
    });

    it("shows the slash when a keyed group is synced but out of date", async () => {
      const { icon, color } = await iconFor([
        {
          hm: "09:00",
          description: "standup",
          jiraKey: "TPROJ-1",
          sync: "out-of-date",
        },
      ]);
      expect(icon).toBe("lucideTicketSlash");
      expect(color).toContain("text-amber-500");
    });

    it("shows the slash when one member of a keyed group is missing its sync record", async () => {
      const { icon } = await iconFor([
        {
          hm: "09:00",
          description: "standup",
          jiraKey: "TPROJ-1",
          sync: "current",
        },
        {
          hm: "09:30",
          description: "standup",
          jiraKey: "TPROJ-1",
          sync: "none",
        },
      ]);
      expect(icon).toBe("lucideTicketSlash");
    });

    it("ignores a keyless group next to an unsynced keyed group", async () => {
      const { icon } = await iconFor([
        { hm: "09:00", description: "standup", jiraKey: null, sync: "none" },
        { hm: "09:30", description: "plan", jiraKey: "TPROJ-1", sync: "none" },
      ]);
      expect(icon).toBe("lucideTicketSlash");
    });
  });

  describe("Apply Jira rules (manual action)", () => {
    /** A rule for the placeholder key PROJECTKEY, pointing at a fresh project. */
    async function seedRule(): Promise<number> {
      const p = (
        await exec.select<{ id: number }>(
          "INSERT INTO projects (name, color) VALUES ('Target', '#3b82f6') RETURNING id",
        )
      )[0].id;
      await writeJiraRules(TestBed.inject(SettingsService), [
        {
          projectKey: "PROJECTKEY",
          projectId: p,
          tagSources: ["customfield_xxxxx"],
        },
      ]);
      return p;
    }

    /** Tag candidates the engine's fetch resolves to. */
    function mockCandidates(values: string[]): void {
      jest
        .spyOn(TestBed.inject(JiraService), "discoverFieldValues")
        .mockResolvedValue([
          {
            fieldId: "customfield_xxxxx",
            fieldName: "Tag source",
            fieldType: "option",
            shape: values.length > 1 ? "selectArray" : "select",
            values,
          } satisfies FieldValueCandidate,
        ]);
    }

    function openMenu(row: HTMLElement): void {
      row.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    }

    beforeEach(() => {
      (toast.success as jest.Mock).mockClear();
      (toast.info as jest.Mock).mockClear();
      (toast.error as jest.Mock).mockClear();
    });

    it("offers the action only in Jira mode with a key on the row", async () => {
      await seedEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        undefined,
        "PROJECTKEY-123",
      );
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;

      // mode off: hidden even though the row carries a key
      settings.setJiraMode(false);
      fixture.detectChanges();
      openMenu(el.querySelector("[data-entry-row]") as HTMLElement);
      fixture.detectChanges();
      await flush();
      expect(document.body.textContent).not.toContain("Apply Jira rules");

      // mode on + key: shown (the row element is re-created by the mode flip,
      // so re-query it instead of reusing the stale reference)
      settings.setJiraMode(true);
      fixture.detectChanges();
      openMenu(el.querySelector("[data-entry-row]") as HTMLElement);
      fixture.detectChanges();
      await flush();
      expect(document.body.textContent).toContain("Apply Jira rules");
    });

    it("hides the action on a keyless row", async () => {
      await seedEntry(exec, "focus", isoAt(0, "09:05"), 3600);
      settings.setJiraMode(true);
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      openMenu(el.querySelector("[data-entry-row]") as HTMLElement);
      fixture.detectChanges();
      await flush();
      expect(document.body.textContent).not.toContain("Apply Jira rules");
    });

    it("applies the rule from the entry menu, refreshes the row and toasts the summary", async () => {
      settings.setJiraMode(true);
      const projectId = await seedRule();
      mockCandidates(["Alpha", "Beta"]);
      await seedEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        undefined,
        "PROJECTKEY-123",
      );
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      openMenu(el.querySelector("[data-entry-row]") as HTMLElement);
      fixture.detectChanges();
      await flush();

      bodyMenuButton("Apply Jira rules").click();
      await flush();
      await flush();
      fixture.detectChanges();

      const rows = await exec.select<{ project_id: number | null }>(
        "SELECT project_id FROM time_entries",
      );
      expect(rows[0].project_id).toBe(projectId);
      const tags = await exec.select<{ label: string }>(
        "SELECT t.label FROM entry_tags et JOIN tags t ON t.id = et.tag_id",
      );
      expect(tags.map((t) => t.label).sort()).toEqual(["Alpha", "Beta"]);
      expect(toast.success).toHaveBeenCalledWith("Jira rules applied", {
        description: "Project replaced · 2 tags added",
      });
    });

    it("applies to every member from the group menu and toasts the member count", async () => {
      settings.setJiraMode(true);
      await seedRule();
      mockCandidates(["Alpha"]);
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:00"),
        1800,
        undefined,
        "PROJECTKEY-123",
      );
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:30"),
        1800,
        undefined,
        "PROJECTKEY-123",
      );
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      const group = el.querySelector("[data-group-row]") as HTMLElement;
      openMenu(group);
      fixture.detectChanges();
      await flush();

      bodyMenuButton("Apply Jira rules").click();
      await flush();
      await flush();
      fixture.detectChanges();

      const rows = await exec.select<{ project_id: number | null }>(
        "SELECT project_id FROM time_entries",
      );
      expect(rows.every((r) => r.project_id !== null)).toBe(true);
      expect(toast.success).toHaveBeenCalledWith("Jira rules applied", {
        description: "2 entries · Project replaced · 1 tag added",
      });
    });

    it("toasts the honest reason when no rule matches", async () => {
      settings.setJiraMode(true);
      // a rule for a different segment: the entry's key matches nothing
      await writeJiraRules(TestBed.inject(SettingsService), [
        {
          projectKey: "OTHERKEY",
          projectId: 0,
          tagSources: ["customfield_xxxxx"],
        },
      ]);
      await seedEntry(
        exec,
        "focus",
        isoAt(0, "09:05"),
        3600,
        undefined,
        "PROJECTKEY-123",
      );
      const fixture = await createList();
      const el = fixture.nativeElement as HTMLElement;
      openMenu(el.querySelector("[data-entry-row]") as HTMLElement);
      fixture.detectChanges();
      await flush();

      bodyMenuButton("Apply Jira rules").click();
      await flush();
      await flush();
      fixture.detectChanges();

      expect(toast.info).toHaveBeenCalledWith("Jira rules not applied", {
        description: "No rule for PROJECTKEY",
      });
      const rows = await exec.select<{ project_id: number | null }>(
        "SELECT project_id FROM time_entries",
      );
      expect(rows[0].project_id).toBeNull(); // untouched
    });

    it("the group edit dialog applies the rule to every member", async () => {
      settings.setJiraMode(true);
      await seedRule();
      mockCandidates(["Alpha"]);
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:00"),
        1800,
        undefined,
        "PROJECTKEY-123",
      );
      await seedEntry(
        exec,
        "standup",
        isoAt(0, "09:30"),
        1800,
        undefined,
        "PROJECTKEY-123",
      );
      const fixture = await createList();
      const dlg = await openGroupDialog(fixture);
      fixture.detectChanges();

      const btn = [...dlg.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === "Apply Jira rules",
      );
      expect(btn).toBeTruthy();
      btn?.click();
      await flush();
      await flush();

      const tags = await exec.select<{ label: string }>(
        "SELECT t.label FROM entry_tags et JOIN tags t ON t.id = et.tag_id",
      );
      expect(tags).toHaveLength(2); // one per member
      expect(toast.success).toHaveBeenCalledWith("Jira rules applied", {
        description: "2 entries · Project replaced · 1 tag added",
      });
    });
  });
});
