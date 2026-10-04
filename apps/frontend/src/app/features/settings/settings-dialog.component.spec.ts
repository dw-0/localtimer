import { TestBed } from "@angular/core/testing";
import { dialogRoot } from "../../../../test-utils/dialog";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../../../data/executor";
import { parseCsv } from "../../../data/csv";
import { EntriesChanged } from "../../core/entries-changed";
import { TimerHeader } from "../timer/timer-header.component";
import { AppSettings } from "./app-settings";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function stubMedia(dark: boolean): void {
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

async function newApp(exec: NodeSqliteExecutor): Promise<TestBed> {
  await TestBed.configureTestingModule({
    providers: [{ provide: EXECUTOR, useValue: exec }],
  }).compileComponents();
  return TestBed;
}

describe("AppSettings (theme)", () => {
  afterEach(() => {
    document.documentElement.classList.remove("dark");
    jest.restoreAllMocks();
  });

  it("system (default) follows the OS dark preference", async () => {
    stubMedia(true);
    await newApp(new NodeSqliteExecutor());
    const settings = TestBed.inject(AppSettings);
    await flush();
    expect(settings.theme()).toBe("system");
    expect(document.documentElement.classList).toContain("dark");
  });

  it("an explicit light override wins over an OS dark preference", async () => {
    stubMedia(true);
    const exec = new NodeSqliteExecutor();
    await newApp(exec);
    const settings = TestBed.inject(AppSettings);
    await flush();
    expect(document.documentElement.classList).toContain("dark"); // system dark

    settings.setTheme("light");
    await flush();
    expect(document.documentElement.classList).not.toContain("dark");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'theme'"),
    ).toEqual([{ value: "light" }]);
  });

  it("a theme override persists across reload", async () => {
    const exec = new NodeSqliteExecutor();

    // launch 1: the user picks dark
    await newApp(exec);
    const first = TestBed.inject(AppSettings);
    first.setTheme("dark");
    await flush();
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'theme'"),
    ).toEqual([{ value: "dark" }]);

    // launch 2: a fresh app on the same database, no user interaction
    await TestBed.resetTestingModule();
    await newApp(exec);
    document.documentElement.classList.remove("dark");
    const second = TestBed.inject(AppSettings);
    await flush();

    expect(second.theme()).toBe("dark");
    expect(document.documentElement.classList).toContain("dark");
  });
});

describe("AppSettings (accent)", () => {
  afterEach(() => {
    delete document.documentElement.dataset["accent"];
    jest.restoreAllMocks();
  });

  it("an accent override applies to the root and persists across reload", async () => {
    const exec = new NodeSqliteExecutor();
    await newApp(exec);
    const first = TestBed.inject(AppSettings);
    await flush();
    expect(first.accent()).toBe("ember"); // default
    expect(document.documentElement.dataset["accent"]).toBe("ember");

    first.setAccent("moss");
    await flush();
    expect(document.documentElement.dataset["accent"]).toBe("moss");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'accent'"),
    ).toEqual([{ value: "moss" }]);

    await TestBed.resetTestingModule();
    await newApp(exec);
    delete document.documentElement.dataset["accent"];
    const second = TestBed.inject(AppSettings);
    await flush();
    expect(second.accent()).toBe("moss");
    expect(document.documentElement.dataset["accent"]).toBe("moss");
  });
});

describe("SettingsDialog (from the header)", () => {
  let exec: NodeSqliteExecutor;
  const TOGGL_SAMPLE = `Email,Client,Project,Task,Description,Billable,Start date,Start time,End date,End time,Duration,Tags
"test@example.com","","web/frontend","","chore | fix, docs, review","No","2026-09-28","07:00:50","2026-09-28","08:30:13","01:29:23",""
"test@example.com","","cloud/ops","","setup laptop","No","2026-10-01","13:49:41","2026-10-01","14:04:41","00:15:00",""
"test@example.com","","","","","No","2026-10-03","17:20:33","2026-10-03","17:20:35","00:00:02",""`;

  async function openSettings() {
    await TestBed.configureTestingModule({
      imports: [TimerHeader],
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    const fixture = TestBed.createComponent(TimerHeader);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const settingsBtn = [...el.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Settings",
    );
    if (!settingsBtn) throw new Error("settings button not found");
    settingsBtn.click();
    await flush();
    fixture.detectChanges();
    return { el, fixture, dialog: dialogRoot() };
  }

  function trigger(dialog: HTMLElement, index: number): HTMLElement {
    const t = dialog.querySelectorAll('[data-slot="select-trigger"]')[index];
    if (!t) throw new Error(`select trigger ${index} not found`);
    return t as HTMLElement;
  }

  async function pickOption(label: string): Promise<void> {
    const item = [
      ...document.querySelectorAll('[data-slot="select-item"]'),
    ].find((i) => i.textContent?.trim() === label);
    if (!item) throw new Error(`select item "${label}" not found`);
    (item as HTMLElement).click();
    await flush();
  }

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset["accent"];
  });

  it("opens with the current settings (off / system by default)", async () => {
    const { dialog, fixture } = await openSettings();
    await flush();
    fixture.detectChanges();
    expect(trigger(dialog, 0).textContent).toContain("Off");
    expect(trigger(dialog, 1).textContent).toContain("System");
  });

  it("picks a theme, persists it, and applies it", async () => {
    const { dialog, fixture } = await openSettings();
    await flush();
    fixture.detectChanges();

    trigger(dialog, 1).click();
    await flush();
    fixture.detectChanges();
    await pickOption("Dark");
    fixture.detectChanges();

    expect(trigger(dialog, 1).textContent).toContain("Dark");
    expect(document.documentElement.classList).toContain("dark");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'theme'"),
    ).toEqual([{ value: "dark" }]);
  });

  it("picks a rounding step and persists it", async () => {
    const { dialog, fixture } = await openSettings();
    await flush();
    fixture.detectChanges();

    trigger(dialog, 0).click();
    await flush();
    fixture.detectChanges();
    await pickOption("15 min");
    fixture.detectChanges();

    expect(trigger(dialog, 0).textContent).toContain("15 min");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'rounding'"),
    ).toEqual([{ value: "900" }]);
  });

  it("picks an accent, applies it to the root, and persists it", async () => {
    const { dialog, fixture } = await openSettings();
    await flush();
    fixture.detectChanges();

    const swatch = [
      ...dialog.querySelectorAll('button[aria-label^="Accent:"]'),
    ].find(
      (b) => b.getAttribute("aria-label") === "Accent: Sky",
    ) as HTMLElement;
    expect(swatch).toBeTruthy();
    swatch.click();
    await flush();
    fixture.detectChanges();

    expect(document.documentElement.dataset["accent"]).toBe("sky");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'accent'"),
    ).toEqual([{ value: "sky" }]);
  });

  it("shows the Import / Export row with description and both buttons", async () => {
    const { dialog } = await openSettings();
    expect(dialog.textContent).toContain("Import / Export");
    expect(dialog.textContent).toContain(
      "Import and export time entries as CSV",
    );
    const labels = [...dialog.querySelectorAll("button")].map(
      (b) => b.textContent?.trim(),
    );
    expect(labels).toContain("Export");
    expect(labels).toContain("Import");
  });

  it("export triggers a CSV download with the Localtime format", async () => {
    await exec.execute(
      "INSERT INTO projects (name, color) VALUES ('web/frontend', '#3b82f6')",
    );
    await exec.execute(
      "INSERT INTO tags (label, color) VALUES ('billing', '#8b5cf6')",
    );
    await exec.select(
      "INSERT INTO time_entries (description, started_at, duration, project_id) VALUES ('chore | fix, \"docs\"', '2026-10-02T08:30:15+02:00', 5622, 1) RETURNING id",
    );
    await exec.execute("INSERT INTO entry_tags (entry_id, tag_id) VALUES (1, 1)");

    let captured: Blob | null = null;
    const urlProto = URL as unknown as Record<string, unknown>;
    urlProto.createObjectURL = (b: Blob) => {
      captured = b;
      return "blob:mock";
    };
    urlProto.revokeObjectURL = () => {
      return;
    };
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {
        return;
      });

    const { dialog, fixture } = await openSettings();
    const exportBtn = [...dialog.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Export",
    ) as HTMLElement;
    exportBtn.click();
    await flush();
    fixture.detectChanges();
    await flush();

    expect(captured).not.toBeNull();
    const text = await captured!.text();
    const rows = parseCsv(text);
    expect(rows[0].join(",")).toBe(
      "id,description,project,start,end,duration,tags",
    );
    expect(rows[1][1]).toBe('chore | fix, "docs"');
    expect(rows[1][2]).toBe("web/frontend");
    expect(rows[1][3]).toBe("2026-10-02T08:30:15+02:00");
    expect(rows[1][5]).toBe("5622");
    expect(rows[1][6]).toBe("billing");
    clickSpy.mockRestore();
  });

  it("import feeds a picked Toggl CSV into the database and bumps the list", async () => {
    const { dialog, fixture } = await openSettings();
    const changed = TestBed.inject(EntriesChanged);
    const versionBefore = changed.version();

    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    const file = new File([TOGGL_SAMPLE], "toggl.csv", {
      type: "text/csv",
    });
    Object.defineProperty(input, "files", { value: [file] });
    input.dispatchEvent(new Event("change"));
    await flush();
    await flush();
    fixture.detectChanges();
    await flush();

    expect(await exec.select("SELECT COUNT(*) AS c FROM time_entries")).toEqual(
      [{ c: 3 }],
    );
    expect(
      (await exec.select("SELECT name FROM projects ORDER BY name")).map(
        (r) => r.name,
      ),
    ).toEqual(["cloud/ops", "web/frontend"]);
    expect(changed.version()).toBeGreaterThan(versionBefore);
  });
});

