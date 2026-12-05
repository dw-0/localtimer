import { DIALOG_DATA } from "@angular/cdk/dialog";
import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrnDialogRef } from "@spartan-ng/brain/dialog";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { type TimeEntry } from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { EXECUTOR } from "../../../data/executor";
import { HistoryStore } from "../../../data/history-store";
import { JiraService } from "../../../data/jira.service";
import { RoundingService } from "../../../data/rounding.service";
import { TimeStore } from "../../../data/time-store";
import { toLocalIso } from "../../core/time";
import { AppSettings } from "../../features/settings/app-settings";
import { EntryEditDialog } from "./entry-edit-dialog.component";
import { JiraSyncService } from "./jira-sync.service";

/** An entry starting at local `h:m` today with the given duration. */
function entryAt(h: number, m: number, duration: number): TimeEntry {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return {
    id: 1,
    description: "",
    startedAt: toLocalIso(d),
    duration,
    projectId: null,
    tagIds: [],
    jiraKey: null,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
  };
}

async function host(e: TimeEntry): Promise<EntryEditDialog> {
  const exec = new NodeSqliteExecutor();
  await TestBed.configureTestingModule({
    imports: [EntryEditDialog],
    providers: [
      { provide: EXECUTOR, useValue: exec },
      { provide: BrnDialogRef, useValue: { close: jest.fn() } },
      { provide: DIALOG_DATA, useValue: { entry: e } },
      {
        provide: EntriesService,
        useValue: { update: jest.fn(), create: jest.fn(), remove: jest.fn() },
      },
      {
        provide: TimeStore,
        useValue: {
          entries: signal([e]),
          refresh: jest.fn(),
        },
      },
      {
        provide: HistoryStore,
        useValue: {
          suggestionHistory: signal([]),
          keyHistory: signal([]),
        },
      },
      {
        provide: AppSettings,
        useValue: {
          jiraMode: signal(false),
          jiraBase: signal(""),
          roundingEnabled: signal(false),
          roundingIncrement: signal(15),
          roundingMode: signal("nearest"),
        },
      },
      {
        provide: JiraSyncService,
        useValue: { openJiraSync: jest.fn(), guardedDelete: jest.fn() },
      },
      {
        provide: JiraService,
        useValue: {
          cachedIssue: jest.fn().mockResolvedValue(null),
          issueValidation: jest.fn().mockResolvedValue(null),
        },
      },
      { provide: RoundingService, useValue: { recomputeEntry: jest.fn() } },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(EntryEditDialog);
  fixture.detectChanges();
  return fixture.componentInstance;
}

describe("EntryEditDialog Jira key field", () => {
  it("binds the blur identity check to its own info line, and a keystroke drops it", async () => {
    const c = await host({
      ...entryAt(9, 0, 1800),
      jiraKey: "TPROJ-9",
    });
    TestBed.inject(AppSettings).jiraMode.set(true);
    const issueValidation = TestBed.inject(JiraService)
      .issueValidation as jest.Mock;
    issueValidation.mockResolvedValue({
      state: "ok",
      summary: "Fix the bug",
      status: "In Progress",
    });

    c.onJiraKeyBlur();
    expect(c.keyValidation()).toEqual({ state: "checking" });
    await Promise.resolve();
    await Promise.resolve();
    expect(c.keyValidation()).toEqual({
      state: "ok",
      summary: "Fix the bug",
      status: "In Progress",
    });

    c.onJiraKeyInput("TPROJ-10");
    expect(c.keyValidation()).toBeNull();
  });
});

describe("EntryEditDialog end-time editing", () => {
  it("does not let a transient roll stick when editing the end time", async () => {
    // start 15:00 today, end 16:00 today (1h)
    const c = await host(entryAt(15, 0, 3600));
    expect(c.durationSeconds()).toBe(3600);

    // typing "1" fires input "01:00"; 01:00 is before the 15:00 start, so it
    // rolls to the next day (a transient state while the user keeps typing)
    c.onEndChange("01:00");
    expect(c.durationSeconds()).toBe(10 * 3600);

    // typing "7" makes "17:00"; it must be interpreted on the original day,
    // not the day the transient roll landed on
    c.onEndChange("17:00");
    expect(c.durationSeconds()).toBe(2 * 3600);
  });

  it("still rolls a legitimate overnight end to the next day", async () => {
    // start 23:00 today, end 00:00 (1h, next day)
    const c = await host(entryAt(23, 0, 3600));
    expect(c.durationSeconds()).toBe(3600);

    // typing 01:00 is before the 23:00 start on the same day -> next day 01:00
    c.onEndChange("01:00");
    expect(c.durationSeconds()).toBe(2 * 3600);
  });
});
