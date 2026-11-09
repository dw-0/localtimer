import { TestBed } from "@angular/core/testing";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import {
  buttonIn,
  dialogRoot,
  topDialogRoot,
  waitFor,
} from "../../../../test-utils/dialog";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { parseCsv } from "../../../data/csv";
import { EXECUTOR } from "../../../data/executor";
import { TimeStore } from "../../../data/time-store";
import { TimerHeader } from "../timer/timer-header.component";
import { Timer } from "../timer/timer";
import { AppSettings } from "./app-settings";

jest.mock("@tauri-apps/plugin-dialog", () => ({ save: jest.fn() }));
jest.mock("@tauri-apps/plugin-fs", () => ({
  writeTextFile: jest.fn(),
}));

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

  function exportBtnFrom(dialog: HTMLElement): HTMLButtonElement {
    const b = [...dialog.querySelectorAll("button")].find(
      (x) => x.textContent?.trim() === "Export",
    );
    if (!b) throw new Error("export button not found");
    return b as HTMLButtonElement;
  }

  async function expectExportEnabled(
    dialog: HTMLElement,
    fixture: unknown,
  ): Promise<void> {
    const t0 = Date.now();
    while (exportBtnFrom(dialog).disabled) {
      if (Date.now() - t0 > 2000) {
        throw new Error("export button never enabled");
      }
      await flush();
      (fixture as { detectChanges(): void }).detectChanges();
    }
  }

  function themeRadio(dialog: HTMLElement, label: string): HTMLElement {
    const b = [...dialog.querySelectorAll('[role="radio"]')].find(
      (r) => r.textContent?.trim() === label,
    );
    if (!b) throw new Error(`theme radio "${label}" not found`);
    return b as HTMLElement;
  }

  function accentCard(dialog: HTMLElement, label: string): HTMLElement {
    const b = [...dialog.querySelectorAll("button")].find((x) => {
      const t = x.textContent?.trim();
      return t === label || t === `${label} `;
    });
    if (!b) throw new Error(`accent card "${label}" not found`);
    return b as HTMLElement;
  }

  async function openPane(
    dialog: HTMLElement,
    fixture: { detectChanges(): void },
    label: string,
  ): Promise<void> {
    const b = [...dialog.querySelectorAll("button")].find(
      (x) => x.textContent?.trim() === label,
    );
    if (!b) throw new Error(`pane "${label}" not found`);
    b.click();
    await flush();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset["accent"];
  });

  afterEach(() => {
    delete (window as Record<string, unknown>).__TAURI_INTERNALS__;
    localStorage.removeItem("localtimer.lastExportDir");
  });

  it("opens on the Timeline pane and switches sections", async () => {
    const { dialog, fixture } = await openSettings();
    expect(dialog.textContent).toContain("Core working time");
    expect(dialog.textContent).not.toContain(
      "CSV in and out of your time entries",
    );

    await openPane(dialog, fixture, "Data");
    expect(dialog.textContent).toContain(
      "CSV in and out of your time entries",
    );
    expect(dialog.textContent).not.toContain("Core working time");

    await openPane(dialog, fixture, "Timeline");
    expect(dialog.textContent).toContain("Core working time");
  });

  describe("jira mode toggle", () => {
    /** The Brain checkbox renders as a role="checkbox" button, not a native input. */
    function jiraCheckbox(dialog: HTMLElement): HTMLButtonElement {
      const c = dialog.querySelector<HTMLButtonElement>(
        '#jira-mode[role="checkbox"]',
      );
      if (!c) throw new Error('"Jira Key" checkbox not found');
      return c;
    }
    const isChecked = (c: HTMLButtonElement) =>
      c.getAttribute("aria-checked") === "true";

    it("renders in the Timeline pane, defaults off, and persists a toggle", async () => {
      const { dialog, fixture } = await openSettings();
      const settings = TestBed.inject(AppSettings);
      await flush();
      fixture.detectChanges();

      expect(dialog.textContent).toContain("Jira Key");
      expect(dialog.textContent).toContain(
        "Jira-Key neben der Beschreibung erfassen",
      );
      const box = jiraCheckbox(dialog);
      expect(isChecked(box)).toBe(false);
      expect(box.disabled).toBe(false);

      box.click();
      await flush();
      fixture.detectChanges();
      expect(settings.jiraMode()).toBe(true);
      expect(isChecked(jiraCheckbox(dialog))).toBe(true);
      expect(
        await exec.select("SELECT value FROM settings WHERE key = 'jiraMode'"),
      ).toEqual([{ value: "1" }]);

      box.click();
      await flush();
      fixture.detectChanges();
      expect(settings.jiraMode()).toBe(false);
      expect(
        await exec.select("SELECT value FROM settings WHERE key = 'jiraMode'"),
      ).toEqual([{ value: "0" }]);
    });

    it("is disabled while a session runs and snaps back on a click", async () => {
      const { dialog, fixture } = await openSettings();
      const settings = TestBed.inject(AppSettings);
      const timer = TestBed.inject(Timer);
      await flush();
      fixture.detectChanges();

      timer.start("running", [], null);
      await flush();
      fixture.detectChanges();

      expect(jiraCheckbox(dialog).disabled).toBe(true);
      jiraCheckbox(dialog).click(); // must be a no-op while running
      await flush();
      fixture.detectChanges();
      expect(settings.jiraMode()).toBe(false);
      expect(isChecked(jiraCheckbox(dialog))).toBe(false);

      await timer.stop();
      await flush();
      fixture.detectChanges();
      expect(jiraCheckbox(dialog).disabled).toBe(false);
      jiraCheckbox(dialog).click();
      await flush();
      fixture.detectChanges();
      expect(settings.jiraMode()).toBe(true);
    });
  });

  it("opens with the current settings (system by default)", async () => {
    const { dialog, fixture } = await openSettings();
    await flush();
    fixture.detectChanges();
    await openPane(dialog, fixture, "Appearance");
    expect(themeRadio(dialog, "System").getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("picks a theme, persists it, and applies it", async () => {
    const { dialog, fixture } = await openSettings();
    await flush();
    fixture.detectChanges();
    await openPane(dialog, fixture, "Appearance");

    themeRadio(dialog, "Dark").click();
    await flush();
    fixture.detectChanges();

    expect(themeRadio(dialog, "Dark").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(document.documentElement.classList).toContain("dark");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'theme'"),
    ).toEqual([{ value: "dark" }]);
  });

  it("picks an accent, applies it to the root, and persists it", async () => {
    const { dialog, fixture } = await openSettings();
    await flush();
    fixture.detectChanges();
    await openPane(dialog, fixture, "Appearance");

    const card = accentCard(dialog, "Sky");
    expect(card.getAttribute("aria-pressed")).toBe("false");
    card.click();
    await flush();
    fixture.detectChanges();

    expect(document.documentElement.dataset["accent"]).toBe("sky");
    expect(accentCard(dialog, "Sky").getAttribute("aria-pressed")).toBe("true");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'accent'"),
    ).toEqual([{ value: "sky" }]);
  });

  it("shows the Data pane with caption and both buttons", async () => {
    const { dialog, fixture } = await openSettings();
    await openPane(dialog, fixture, "Data");
    expect(dialog.textContent).toContain("Data");
    expect(dialog.textContent).toContain("CSV in and out of your time entries");
    const labels = [...dialog.querySelectorAll("button")].map((b) =>
      b.textContent?.trim(),
    );
    expect(labels).toContain("Export");
    expect(labels).toContain("Import");
  });

  it("export triggers a CSV download with the Localtimer format", async () => {
    await exec.execute(
      "INSERT INTO projects (name, color) VALUES ('web/frontend', '#3b82f6')",
    );
    await exec.execute(
      "INSERT INTO tags (label, color) VALUES ('billing', '#8b5cf6')",
    );
    await exec.select(
      "INSERT INTO time_entries (description, started_at, duration, project_id) VALUES ('chore | fix, \"docs\"', '2026-10-02T08:30:15+02:00', 5622, 1) RETURNING id",
    );
    await exec.execute(
      "INSERT INTO entry_tags (entry_id, tag_id) VALUES (1, 1)",
    );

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
    await openPane(dialog, fixture, "Data");
    await expectExportEnabled(dialog, fixture);

    exportBtnFrom(dialog).click();
    await flush();
    fixture.detectChanges();
    await flush();

    expect(captured).not.toBeNull();
    const text = await captured!.text();
    const rows = parseCsv(text).rows;
    expect(rows[0].join(",")).toBe(
      "id,description,project,start,end,duration,tags,jira_key",
    );
    expect(rows[1][1]).toBe('chore | fix, "docs"');
    expect(rows[1][2]).toBe("web/frontend");
    expect(rows[1][3]).toBe("2026-10-02T08:30:15+02:00");
    expect(rows[1][5]).toBe("5622");
    expect(rows[1][6]).toBe("billing");
    clickSpy.mockRestore();
  });

  it("in Tauri, export opens a save dialog, writes the CSV, and remembers the directory", async () => {
    (window as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    localStorage.setItem("localtimer.lastExportDir", "/exports");
    (save as jest.Mock).mockImplementation(
      ({ defaultPath }: { defaultPath: string }) =>
        Promise.resolve(defaultPath),
    );

    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('worked', '2026-10-02T08:30:15+02:00', 60)",
    );

    const { dialog, fixture } = await openSettings();
    await openPane(dialog, fixture, "Data");
    await expectExportEnabled(dialog, fixture);

    exportBtnFrom(dialog).click();

    const t0 = Date.now();
    while ((writeTextFile as jest.Mock).mock.calls.length === 0) {
      if (Date.now() - t0 > 2000) {
        throw new Error("writeTextFile never called");
      }
      await flush();
    }
    fixture.detectChanges();

    const defaultPath = (save as jest.Mock).mock.calls[0][0]
      .defaultPath as string;
    expect(defaultPath).toMatch(
      /^\/exports\/localtimer-\d{4}-\d{2}-\d{2}-\d{6}\.csv$/,
    );
    const [writtenPath, text] = (writeTextFile as jest.Mock).mock.calls[0] as [
      string,
      string,
    ];
    expect(writtenPath).toBe(defaultPath);
    expect(parseCsv(text).rows[0].join(",")).toBe(
      "id,description,project,start,end,duration,tags,jira_key",
    );
    expect(localStorage.getItem("localtimer.lastExportDir")).toBe("/exports");
  });

  it("disables Export while the database is empty, and enables it once entries exist", async () => {
    const { dialog, fixture } = await openSettings();
    await openPane(dialog, fixture, "Data");
    const store = TestBed.inject(TimeStore);
    await store.refresh();
    await flush();
    fixture.detectChanges();
    expect(exportBtnFrom(dialog).disabled).toBe(true);

    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('worked', '2026-10-02T08:30:15+02:00', 60)",
    );
    await store.refresh();
    await flush();
    fixture.detectChanges();
    expect(exportBtnFrom(dialog).disabled).toBe(false);
  });

  it("import feeds a picked Toggl CSV into the database and bumps the list", async () => {
    const { dialog, fixture } = await openSettings();
    const store = TestBed.inject(TimeStore);

    const input = dialog.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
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
    expect(store.entries()).toHaveLength(3); // the store reloaded with the imported entries
  });

  // The current 13-column Toggl export (User first, BOM) with one row whose
  // time and duration need fixing. All values fabricated.
  const TOGGL_BAD_SAMPLE =
    "\uFEFFUser,Email,Client,Project,Task,Description,Billable,Start date,Start time,End date,End time,Duration,Tags\r\n" +
    '"test","test@example.com","","web/frontend","","chore | fix, docs, review","No","2026-09-28","07:00:50","2026-09-28","08:30:13","01:29:23",""\r\n' +
    '"test","test@example.com","","web/frontend","","draft spec","No","2026-02-10","10:30","2026-02-10","12:00:00","1:30","docs;planning"';

  async function pickFile(dialog: HTMLElement, text: string, name: string) {
    const input = dialog.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    const file = new File([text], name, { type: "text/csv" });
    Object.defineProperty(input, "files", { value: [file] });
    input.dispatchEvent(new Event("change"));
  }

  it("a bad row opens the issue dialog: live errors, auto-fix, then continue", async () => {
    const { dialog, fixture } = await openSettings();
    await pickFile(dialog, TOGGL_BAD_SAMPLE, "toggl-2025.csv");
    await flush();
    await flush();
    fixture.detectChanges();

    const issue = await waitFor(() => {
      const el = topDialogRoot();
      buttonIn(el, "Auto-Fix");
      return el;
    });
    expect(issue.textContent).toContain("Fix row 2");
    expect(issue.textContent).toMatch(/line 3/);
    expect(issue.textContent).toContain("toggl-2025.csv");

    const inputs = [...issue.querySelectorAll("input")].filter(
      (i) => (i as HTMLInputElement).type !== "file",
    ) as HTMLInputElement[];
    expect(inputs).toHaveLength(13);
    expect(inputs[8].value).toBe("10:30"); // Start time
    expect(inputs[11].value).toBe("1:30"); // Duration
    expect(issue.textContent).toContain("HH:MM:SS"); // the validation errors

    const cont = buttonIn(issue, "Continue");
    expect(cont.disabled).toBe(true);

    buttonIn(issue, "Auto-Fix").click();
    await flush();
    fixture.detectChanges();
    expect(inputs[8].value).toBe("10:30:00");
    expect(inputs[11].value).toBe("1:30:00");
    expect(cont.disabled).toBe(false);
    expect(issue.textContent).not.toContain("HH:MM:SS");

    cont.click();
    await flush();
    await flush();
    fixture.detectChanges();
    await flush();

    expect(await exec.select("SELECT COUNT(*) AS c FROM time_entries")).toEqual(
      [{ c: 2 }],
    );
    const rows = (await exec.select(
      `SELECT e.description, e.started_at, e.duration,
              COALESCE((SELECT group_concat(t.tag_id) FROM entry_tags t WHERE t.entry_id = e.id), '') AS tag_ids
       FROM time_entries e ORDER BY e.duration`,
    )) as unknown as Record<string, string>[];
    expect(rows[0].description).toBe("chore | fix, docs, review");
    expect(Number(rows[0].duration)).toBe(5363);
    expect(rows[1].description).toBe("draft spec");
    expect(rows[1].started_at.startsWith("2026-02-10T10:30:00")).toBe(true);
    expect(Number(rows[1].duration)).toBe(5400);
    expect(rows[1].tag_ids).toBe("1,2");
    expect(
      (await exec.select("SELECT label FROM tags ORDER BY label")).map(
        (r) => r.label,
      ),
    ).toEqual(["docs", "planning"]);
  });

  it("skipping the row in the issue dialog discards only that row", async () => {
    const { dialog } = await openSettings();
    await pickFile(dialog, TOGGL_BAD_SAMPLE, "toggl-2025.csv");
    await flush();
    await flush();
    const issue = await waitFor(() => {
      const el = topDialogRoot();
      buttonIn(el, "Auto-Fix");
      return el;
    });
    buttonIn(issue, "Skip row").click();
    await flush();
    await flush();
    await flush();

    const rows = (await exec.select(
      "SELECT description FROM time_entries",
    )) as unknown as { description: string }[];
    expect(rows.map((r) => r.description)).toEqual([
      "chore | fix, docs, review",
    ]);
  });

  it("pressing Escape cancels the rest of the import, keeping what was imported", async () => {
    const { dialog } = await openSettings();
    await pickFile(dialog, TOGGL_BAD_SAMPLE, "toggl-2025.csv");
    await flush();
    await flush();
    const issue = await waitFor(() => {
      const el = topDialogRoot();
      buttonIn(el, "Auto-Fix");
      return el;
    });
    issue.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await flush();
    await flush();
    await flush();

    // row 1 imported before the bad row; the import stopped at the cancel
    const rows = (await exec.select(
      "SELECT description FROM time_entries",
    )) as unknown as { description: string }[];
    expect(rows.map((r) => r.description)).toEqual([
      "chore | fix, docs, review",
    ]);
  });
});
