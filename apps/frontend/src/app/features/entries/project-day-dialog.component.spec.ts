import { TestBed } from "@angular/core/testing";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { dialogButton, dialogRoot } from "../../../../test-utils/dialog";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { EntryGroup, projectTotalsForDay } from "../../../data/domain";
import { EXECUTOR } from "../../../data/executor";
import { TimeStore } from "../../../data/time-store";
import { dayLabel } from "../../../app/core/time";
import { ProjectDayDialog } from "./project-day-dialog.component";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** One entry-group row of a hand-crafted day. */
function group(
  description: string,
  projectId: number | null,
  totalSeconds: number,
): EntryGroup {
  return {
    key: `${description}\u0000${projectId ?? 0}\u0000`,
    description,
    projectId,
    tagIds: [],
    entries: [],
    totalSeconds,
  };
}

function openDay(
  dialog: HlmDialogService,
  store: TimeStore,
  day: { day: string; groups: EntryGroup[]; totalSeconds: number },
): void {
  dialog.open(ProjectDayDialog, {
    context: { day, totals: projectTotalsForDay(day) },
  });
}

describe("ProjectDayDialog", () => {
  let exec: NodeSqliteExecutor;
  let dialog: HlmDialogService;
  let store: TimeStore;

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      imports: [ProjectDayDialog],
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    store = TestBed.inject(TimeStore);
    dialog = TestBed.inject(HlmDialogService);
  });

  async function seedProject(name: string, color: string): Promise<number> {
    await exec.execute(
      "INSERT OR IGNORE INTO projects (name, color) VALUES (?, ?)",
      [name, color],
    );
    const rows = await exec.select<{ id: number }>(
      "SELECT id FROM projects WHERE name = ?",
      [name],
    );
    return rows[0].id;
  }

  /** Load the seeded projects into the display signals, then open. */
  async function show(
    day: { day: string; groups: EntryGroup[]; totalSeconds: number },
  ): Promise<HTMLElement> {
    await store.refresh();
    openDay(dialog, store, day);
    await flush();
    return dialogRoot();
  }

  it("shows each project with its count, duration and share, plus the budget line", async () => {
    const website = await seedProject("Website", "#3b82f6");
    const dlg = await show({
      day: "2026-10-02",
      groups: [
        group("Auth flow", website, 7200),
        group("Crash fix", website, 2700), // same project, second group
        group("Chores", null, 1800),
      ],
      totalSeconds: 11700,
    });

    expect(dlg.textContent).toContain(dayLabel("2026-10-02"));
    expect(dlg.textContent).toContain("03:15:00"); // day total, timer format
    expect(dlg.textContent).toContain("Website");
    expect(dlg.textContent).toContain("× 2"); // two groups
    expect(dlg.textContent).toContain("2 h 45 min"); // 7200 + 2700
    expect(dlg.textContent).toContain("85%"); // 9900/11700
    expect(dlg.textContent).toContain("No project");
    expect(dlg.textContent).toContain("15%"); // 1800/11700
    expect(dlg.textContent).toContain(
      "4 h 45 min left of the 8 h 00 min budget",
    );

    dialogButton("Close").click();
    await flush();
    expect(
      document.querySelector('[data-slot="dialog-content"]'),
    ).toBeNull();
  });

  it("the budget line flips to 'over' when the day exceeds 8 h", async () => {
    const dlg = await show({
      day: "2026-10-02",
      groups: [group("Overtime", null, 9 * 3600)],
      totalSeconds: 9 * 3600,
    });
    expect(dlg.textContent).toContain("1 h 00 min over the 8 h 00 min budget");
  });

  it("a day at exactly the budget reads 'right on'", async () => {
    const dlg = await show({
      day: "2026-10-02",
      groups: [group("Full day", null, 8 * 3600)],
      totalSeconds: 8 * 3600,
    });
    expect(dlg.textContent).toContain("8 h 00 min budget — right on");
  });
});
