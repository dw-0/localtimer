import { DIALOG_DATA } from "@angular/cdk/dialog";
import { TestBed } from "@angular/core/testing";
import { BrnDialogRef } from "@spartan-ng/brain/dialog";
import { type TimeEntry } from "../../../data/domain";
import {
  JiraRelogDialog,
  type JiraRelogContext,
} from "./jira-relog-dialog.component";

function entry(over: Partial<TimeEntry> = {}): TimeEntry {
  return {
    id: 1,
    description: "Work",
    startedAt: "2025-01-01T09:00:00+00:00",
    duration: 3540, // 00:59:00 exact
    projectId: null,
    tagIds: [],
    jiraKey: "TPROJ-1",
    jiraIssueKey: "TPROJ-1",
    jiraWorklogId: "w1",
    jiraIssueId: "i1",
    jiraSyncedAt: "2025-01-01T10:00:00+00:00",
    updatedAt: null,
    billed: null,
    billedIncrement: null,
    billedMode: null,
    ...over,
  };
}

async function host(context: JiraRelogContext) {
  await TestBed.configureTestingModule({
    imports: [JiraRelogDialog],
    providers: [
      { provide: BrnDialogRef, useValue: { close: jest.fn() } },
      { provide: DIALOG_DATA, useValue: context },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(JiraRelogDialog);
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

/** The disabled Duration input's value. */
function durationValue(el: HTMLElement): string {
  const inputs = [...el.querySelectorAll("input")];
  const duration = inputs.find((i) => i.value.includes(":"));
  return duration?.value ?? "";
}

describe("JiraRelogDialog — billed display", () => {
  it("shows only the rounded value when rounding changed it (single entry)", async () => {
    const { el } = await host({
      entry: entry({ billed: 3600 }), // billed 01:00
      billedSeconds: 3600,
    });
    expect(durationValue(el)).toBe("01:00");
    expect(el.textContent).not.toContain("00:59:00");
    expect(el.textContent).toContain(
      "Rounding active: The rounded values are what gets logged to Jira",
    );
  });

  it("shows only the exact duration when rounding is off (billed null)", async () => {
    const { el } = await host({
      entry: entry({ billed: null }),
      billedSeconds: 3540, // falls back to the exact duration
    });
    expect(durationValue(el)).toBe("00:59:00");
    expect(el.textContent).not.toContain("Rounding is active");
  });

  it("shows the group's billed total (not the representative's own billed)", async () => {
    const { el } = await host({
      entry: entry({ duration: 7080, billed: 3600 }), // rep: 01:58:00 exact
      billedSeconds: 7200, // group billed total 02:00
    });
    expect(durationValue(el)).toBe("02:00");
    expect(el.textContent).not.toContain("01:58:00");
  });
});
