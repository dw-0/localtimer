import { TestBed } from "@angular/core/testing";
import { toast } from "@spartan-ng/brain/sonner";
import { invoke } from "@tauri-apps/api/core";
import {
  buttonIn,
  topDialogRoot,
  waitFor,
} from "../../../../test-utils/dialog";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { parseCsv } from "../../../data/csv";
import { CsvService } from "../../../data/csv.service";
import { EXECUTOR } from "../../../data/executor";
import { TimeStore } from "../../../data/time-store";
import { DataPane } from "./data-pane.component";

jest.mock("@tauri-apps/api/core", () => ({ invoke: jest.fn() }));
jest.mock("@spartan-ng/brain/sonner", () => ({
  toast: {
    error: jest.fn(),
    success: jest.fn(),
    info: jest.fn(),
    warning: jest.fn(),
  },
}));

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const TOGGL_SAMPLE = `Email,Client,Project,Task,Description,Billable,Start date,Start time,End date,End time,Duration,Tags
"test@example.com","","web/frontend","","chore | fix, docs, review","No","2026-09-28","07:00:50","2026-09-28","08:30:13","01:29:23",""
"test@example.com","","cloud/ops","","setup laptop","No","2026-10-01","13:49:41","2026-10-01","14:04:41","00:15:00",""
"test@example.com","","","","","No","2026-10-03","17:20:33","2026-10-03","17:20:35","00:00:02",""`;

// The current 13-column Toggl export (User first, BOM) with one row whose
// time and duration need fixing. All values fabricated.
const TOGGL_BAD_SAMPLE =
  "\uFEFFUser,Email,Client,Project,Task,Description,Billable,Start date,Start time,End date,End time,Duration,Tags\r\n" +
  '"test","test@example.com","","web/frontend","","chore | fix, docs, review","No","2026-09-28","07:00:50","2026-09-28","08:30:13","01:29:23",""\r\n' +
  '"test","test@example.com","","web/frontend","","draft spec","No","2026-02-10","10:30","2026-02-10","12:00:00","1:30","docs;planning"';

describe("DataPane", () => {
  let exec: NodeSqliteExecutor;

  async function renderPane() {
    await TestBed.configureTestingModule({
      imports: [DataPane],
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    const fixture = TestBed.createComponent(DataPane);
    fixture.detectChanges();
    return { el: fixture.nativeElement as HTMLElement, fixture };
  }

  function button(el: HTMLElement, label: string): HTMLButtonElement {
    const b = [...el.querySelectorAll("button")].find(
      (x) => x.textContent?.trim() === label,
    );
    if (!b) throw new Error(`button "${label}" not found`);
    return b as HTMLButtonElement;
  }

  /** The export button enables once TimeStore has read the database. */
  async function expectExportEnabled(
    el: HTMLElement,
    fixture: { detectChanges(): void },
  ): Promise<void> {
    const t0 = Date.now();
    while (button(el, "Export").disabled) {
      if (Date.now() - t0 > 2000)
        throw new Error("export button never enabled");
      await flush();
      fixture.detectChanges();
    }
  }

  function fileInput(el: HTMLElement): HTMLInputElement {
    return el.querySelector('input[type="file"]') as HTMLInputElement;
  }

  async function pickFile(el: HTMLElement, text: string, name: string) {
    const file = new File([text], name, { type: "text/csv" });
    Object.defineProperty(fileInput(el), "files", { value: [file] });
    fileInput(el).dispatchEvent(new Event("change"));
  }

  beforeEach(() => {
    exec = new NodeSqliteExecutor();
  });

  afterEach(() => {
    delete (window as Record<string, unknown>).__TAURI_INTERNALS__;
    localStorage.removeItem("localtimer.lastExportDir");
    (invoke as jest.Mock).mockReset();
  });

  it("shows the caption and both buttons", async () => {
    const { el } = await renderPane();
    expect(el.textContent).toContain("CSV in and out of your time entries");
    expect(button(el, "Export")).toBeTruthy();
    expect(button(el, "Import")).toBeTruthy();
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

    const { el, fixture } = await renderPane();
    await expectExportEnabled(el, fixture);

    button(el, "Export").click();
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
    (invoke as jest.Mock).mockImplementation(
      (cmd: string, args: { defaultPath: string }) =>
        Promise.resolve(args.defaultPath),
    );

    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('worked', '2026-10-02T08:30:15+02:00', 60)",
    );

    const { el, fixture } = await renderPane();
    await expectExportEnabled(el, fixture);

    button(el, "Export").click();

    const t0 = Date.now();
    while (
      !(invoke as jest.Mock).mock.calls.some((c) => c[0] === "export_csv")
    ) {
      if (Date.now() - t0 > 2000) throw new Error("export_csv never invoked");
      await flush();
    }
    fixture.detectChanges();

    const exportCall = (invoke as jest.Mock).mock.calls.find(
      (c) => c[0] === "export_csv",
    ) as [string, { content: string; defaultPath: string }];
    const [cmd, args] = exportCall;
    expect(cmd).toBe("export_csv");
    expect(args.defaultPath).toMatch(
      /^\/exports\/localtimer-\d{4}-\d{2}-\d{2}-\d{6}\.csv$/,
    );
    expect(parseCsv(args.content).rows[0].join(",")).toBe(
      "id,description,project,start,end,duration,tags,jira_key",
    );
    expect(localStorage.getItem("localtimer.lastExportDir")).toBe("/exports");
  });

  it("disables Export while the database is empty, and enables it once entries exist", async () => {
    const { el, fixture } = await renderPane();
    const store = TestBed.inject(TimeStore);
    await store.refresh();
    await flush();
    fixture.detectChanges();
    expect(button(el, "Export").disabled).toBe(true);

    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('worked', '2026-10-02T08:30:15+02:00', 60)",
    );
    await store.refresh();
    await flush();
    fixture.detectChanges();
    expect(button(el, "Export").disabled).toBe(false);
  });

  it("import feeds a picked Toggl CSV into the database and bumps the list", async () => {
    const { el, fixture } = await renderPane();
    const store = TestBed.inject(TimeStore);

    expect(fileInput(el)).toBeTruthy();
    await pickFile(el, TOGGL_SAMPLE, "toggl.csv");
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

  it("a file over the 10 MiB cap is rejected before its content is read: toast, nothing imported", async () => {
    const { el, fixture } = await renderPane();
    const file = new File([TOGGL_SAMPLE], "big.csv", { type: "text/csv" });
    Object.defineProperty(file, "size", { value: 11 * 1024 * 1024 });
    const textSpy = jest.fn(() => Promise.resolve(""));
    // An own property shadows jsdom's Blob.prototype.text (spyOn can't replace it)
    Object.defineProperty(file, "text", { value: textSpy });
    const csv = TestBed.inject(CsvService);
    const importTextSpy = jest.spyOn(csv, "importText").mockResolvedValue({
      imported: 0,
      skipped: 0,
      fixed: 0,
      cancelled: false,
    });
    Object.defineProperty(fileInput(el), "files", { value: [file] });
    fileInput(el).dispatchEvent(new Event("change"));
    await flush();
    await flush();
    fixture.detectChanges();

    expect(textSpy).not.toHaveBeenCalled();
    expect(importTextSpy).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Import aborted — file is over the 10 MiB cap",
    );
    const rows = await exec.select<{ c: number }>(
      "SELECT COUNT(*) AS c FROM time_entries",
    );
    expect(rows).toEqual([{ c: 0 }]);
    expect(button(el, "Import").disabled).toBe(false); // importing() is back to false
  });

  it("a bad row opens the issue dialog: live errors, auto-fix, then continue", async () => {
    const { el } = await renderPane();
    await pickFile(el, TOGGL_BAD_SAMPLE, "toggl-2025.csv");
    await flush();
    await flush();

    const issue = await waitFor(() => {
      const node = topDialogRoot();
      buttonIn(node, "Auto-Fix");
      return node;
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
    expect(inputs[8].value).toBe("10:30:00");
    expect(inputs[11].value).toBe("1:30:00");
    expect(cont.disabled).toBe(false);
    expect(issue.textContent).not.toContain("HH:MM:SS");

    cont.click();
    await flush();
    await flush();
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
    const { el } = await renderPane();
    await pickFile(el, TOGGL_BAD_SAMPLE, "toggl-2025.csv");
    await flush();
    await flush();
    const issue = await waitFor(() => {
      const node = topDialogRoot();
      buttonIn(node, "Auto-Fix");
      return node;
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
    const { el } = await renderPane();
    await pickFile(el, TOGGL_BAD_SAMPLE, "toggl-2025.csv");
    await flush();
    await flush();
    const issue = await waitFor(() => {
      const node = topDialogRoot();
      buttonIn(node, "Auto-Fix");
      return node;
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
