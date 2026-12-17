import { DIALOG_DATA } from "@angular/cdk/dialog";
import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrnDialogRef } from "@spartan-ng/brain/dialog";
import { toast } from "@spartan-ng/brain/sonner";
import {
  type DayGroup,
  type DaySyncClassification,
  type EntryGroup,
  type TimeEntry,
} from "../../../data/domain";
import { dayLabel } from "../../core/time";
import { AppSettings } from "../settings/app-settings";
import {
  daySyncErrorText,
  JiraDaySyncDialog,
  type DaySyncDialogContext,
  type DaySyncResult,
} from "./jira-day-sync-dialog.component";
import { JiraSyncService } from "./jira-sync.service";
import type { JiraBusyState } from "./worklog-unit.service";

jest.mock("@spartan-ng/brain/sonner", () => ({
  toast: {
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
    info: jest.fn(),
  },
}));

function entry(over: Partial<TimeEntry> = {}): TimeEntry {
  return {
    id: 1,
    description: "",
    startedAt: "2025-01-01T09:00:00+00:00",
    duration: 0,
    projectId: null,
    tagIds: [],
    jiraKey: null,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
    ...over,
  };
}

function group(
  id: number,
  description: string,
  key: string | null,
  seconds: number,
  count = 1,
  synced = false,
): EntryGroup {
  const entries = Array.from({ length: count }, (_, i) =>
    entry({
      id: id * 10 + i,
      description,
      duration: Math.floor(seconds / count),
      jiraKey: key,
      jiraIssueKey: synced ? key : null,
      jiraWorklogId: synced ? `w${id}` : null,
      jiraIssueId: synced ? `i${id}` : null,
      jiraSyncedAt: synced ? "2025-01-01T10:00:00+00:00" : null,
    }),
  );
  return {
    key: `g${id}`,
    description,
    projectId: null,
    tagIds: [],
    entries,
    totalSeconds: seconds,
  };
}

// Test data: two unsynced (one multi-entry), one synced, one out-of-date,
// one without a key — in day.groups order.
const alpha = group(1, "Alpha", "TPROJ-1", 3600);
const beta = group(2, "Beta", "TPROJ-2", 1800, 2);
const gamma = group(3, "Gamma", "TPROJ-3", 900, 1, true);
const epsilon = group(5, "Epsilon", "TPROJ-5", 1200, 1, true);
// Make epsilon out-of-date: updatedAt > syncedAt
epsilon.entries.forEach((e) => (e.updatedAt = "2025-01-01T11:00:00+00:00"));
const delta = group(4, "Delta", null, 600);
const day: DayGroup = {
  day: "2025-01-01",
  groups: [alpha, beta, gamma, epsilon, delta],
  totalSeconds: 8100,
};
const classification: DaySyncClassification = {
  units: [
    { group: alpha, state: "unsynced" },
    { group: beta, state: "unsynced" },
    { group: gamma, state: "synced" },
    { group: epsilon, state: "out-of-date" },
  ],
  skipped: [{ group: delta, reason: "no-key" }],
};
const previewContext: DaySyncDialogContext = { day, classification };

const idleBusy: JiraBusyState = {
  running: false,
  done: 0,
  total: 0,
  issueKey: null,
  action: null,
};

function roundResults(): DaySyncResult[] {
  return [
    { group: alpha, ok: true },
    {
      group: beta,
      ok: false,
      error: { kind: "issueNotFound", message: "raw" },
    },
  ];
}

/**
 * Host with a mocked JiraSyncService: `syncDayUnits`, `removeDayUnits`
 * (round execution) and `jiraBusy` (a signal the tests drive to simulate
 * progress).
 */
/** Set per test by `host(_, true)`; the mock AppSettings below reads it. */
let roundingOn = false;

async function host(
  context: DaySyncDialogContext = previewContext,
  rounding = false,
) {
  roundingOn = rounding;
  const syncDayUnits = jest.fn().mockReturnValue(new Promise(() => {}));
  const removeDayUnits = jest.fn().mockReturnValue(new Promise(() => {}));
  const busy = signal<JiraBusyState>(idleBusy);
  await TestBed.configureTestingModule({
    imports: [JiraDaySyncDialog],
    providers: [
      { provide: BrnDialogRef, useValue: { close: jest.fn() } },
      { provide: DIALOG_DATA, useValue: context },
      {
        provide: JiraSyncService,
        useValue: {
          syncDayUnits,
          removeDayUnits,
          jiraBusy: busy,
        },
      },
      {
        provide: AppSettings,
        useValue: {
          jiraMode: () => true,
          roundingEnabled: () => roundingOn,
          roundingIncrement: () => 15,
          roundingMode: () => "up",
        },
      },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(JiraDaySyncDialog);
  fixture.detectChanges();
  return {
    fixture,
    el: fixture.nativeElement as HTMLElement,
    syncDayUnits,
    removeDayUnits,
    busy,
  };
}

/** Let pending microtasks (the awaited round) settle. */
const flush = () => new Promise((r) => setTimeout(r, 50));

function buttons(el: Element): HTMLButtonElement[] {
  return [...el.querySelectorAll("button")];
}

function buttonByText(el: Element, text: string): HTMLButtonElement {
  const found = buttons(el).find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`no button "${text}" in: ${el.innerHTML}`);
  return found;
}

function hasButton(el: Element, text: string): boolean {
  return buttons(el).some((b) => b.textContent?.trim() === text);
}

function title(el: HTMLElement): string {
  return el.querySelector("[hlmDialogTitle]")?.textContent?.trim() ?? "";
}

describe("JiraDaySyncDialog — preview phase", () => {
  it("renders the header, summary and rows with default checks", async () => {
    const { el } = await host();
    expect(title(el)).toBe(`Sync ${dayLabel("2025-01-01")} with Jira`);
    expect(el.textContent).toContain("4 of 4 selected");

    // All units are checked by default
    const boxes = el.querySelectorAll('[role="checkbox"]');
    expect(boxes.length).toBe(4);
    for (const box of boxes) {
      expect(box.getAttribute("aria-checked")).toBe("true");
    }
    expect(el.textContent).toContain("TPROJ-1");
    expect(el.textContent).toContain("1:00:00");
    expect(el.textContent).toContain("2 entries");
    // Sync-state badges
    expect(el.textContent).toContain("unsynced");
    expect(el.textContent).toContain("synced");
    expect(el.textContent).toContain("out of date");

    // Skipped section
    expect(el.textContent).toContain("no Jira key");
    expect(
      el.querySelector('button[aria-label="Description: Delta"]'),
    ).toBeTruthy();

    // Action buttons: mixed states → "Send & Update"
    expect(buttonByText(el, "Send & Update").disabled).toBe(false);
    // showRemove is true (gamma synced, epsilon out-of-date)
    expect(buttonByText(el, "Remove from Jira").disabled).toBe(false);
    expect(buttonByText(el, "Cancel")).toBeTruthy();
  });

  it("unchecking a unit updates the live count", async () => {
    const { fixture, el } = await host();
    el.querySelector('[role="checkbox"]')?.click(); // Alpha off
    fixture.detectChanges();
    expect(el.textContent).toContain("3 of 4 selected");
  });

  it("disables the sync button when no units are checked", async () => {
    const { fixture, el } = await host();
    const boxes = el.querySelectorAll('[role="checkbox"]');
    boxes.forEach((b) => b.click());
    fixture.detectChanges();
    expect(buttonByText(el, "Send").disabled).toBe(true);
  });

  it("shows 'Send' when only unsynced units are checked", async () => {
    const { fixture, el } = await host();
    const boxes = el.querySelectorAll('[role="checkbox"]');
    boxes[2].click(); // Gamma off (synced)
    boxes[3].click(); // Epsilon off (out-of-date)
    fixture.detectChanges();
    expect(buttonByText(el, "Send").disabled).toBe(false);
    // Remove button hidden when no synced/out-of-date units checked
    expect(hasButton(el, "Remove from Jira")).toBe(false);
  });

  it("shows 'Update' when only synced/out-of-date units are checked", async () => {
    const { fixture, el } = await host();
    const boxes = el.querySelectorAll('[role="checkbox"]');
    boxes[0].click(); // Alpha off (unsynced)
    boxes[1].click(); // Beta off (unsynced)
    fixture.detectChanges();
    expect(buttonByText(el, "Update").disabled).toBe(false);
    // Remove button visible
    expect(hasButton(el, "Remove from Jira")).toBe(true);
  });

  it("shows 'Send & Update' when mixed states are checked", async () => {
    const { el } = await host();
    // Default: all checked → mixed
    expect(buttonByText(el, "Send & Update").disabled).toBe(false);
  });

  it("zero units: empty checklist, skipped explains everything, sync button disabled", async () => {
    const { el } = await host({
      day,
      classification: {
        units: [],
        skipped: [{ group: delta, reason: "no-key" }],
      },
    });
    expect(el.querySelectorAll('[role="checkbox"]').length).toBe(0);
    expect(el.textContent).toContain("No units with a Jira key.");
    expect(el.textContent).toContain("no Jira key");
    expect(buttonByText(el, "Send").disabled).toBe(true);
    expect(hasButton(el, "Remove from Jira")).toBe(false);
  });

  it("closes with null on Cancel", async () => {
    const { el } = await host();
    buttonByText(el, "Cancel").click();
    const ref = TestBed.inject(BrnDialogRef) as unknown as {
      close: jest.Mock;
    };
    expect(ref.close).toHaveBeenCalledWith(null);
  });

  it("shows only the rounded value when rounding changed the value", async () => {
    // The group's exact total 3540s (00:59:00) rounds once to 3600s (01:00)
    // at the 15-min up rate — the per-entry snapshots play no role.
    const rounded = group(6, "Rounded", "TPROJ-6", 3540);
    const { el } = await host(
      {
        day: { day: "2025-01-01", groups: [rounded], totalSeconds: 3540 },
        classification: {
          units: [{ group: rounded, state: "unsynced" }],
          skipped: [],
        },
      },
      true,
    );
    expect(el.textContent).not.toContain("00:59:00");
    expect(el.textContent).toContain("1 of 1 selected");
    expect(el.textContent).toContain("Rounded values get logged to Jira.");
  });
});

describe("JiraDaySyncDialog — sending phase", () => {
  it("Sync starts a round with the checked units", async () => {
    const { fixture, el, syncDayUnits } = await host();
    el.querySelector('[role="checkbox"]')?.click(); // Alpha off
    fixture.detectChanges();
    buttonByText(el, "Send & Update").click();
    fixture.detectChanges();

    expect(syncDayUnits).toHaveBeenCalledTimes(1);
    expect(syncDayUnits).toHaveBeenCalledWith([beta, gamma, epsilon]);
    expect(title(el)).toBe(`Sync ${dayLabel("2025-01-01")} with Jira`);
    expect(el.querySelectorAll('[role="checkbox"]').length).toBe(0);
    expect(hasButton(el, "Send & Update")).toBe(false);
    expect(hasButton(el, "Remove from Jira")).toBe(false);
    // Sending footer
    expect(el.textContent).toContain("Syncing");
  });

  it("Remove starts a round with the checked synced/out-of-date units", async () => {
    const { fixture, el, removeDayUnits } = await host();
    buttonByText(el, "Remove from Jira").click();
    fixture.detectChanges();

    expect(removeDayUnits).toHaveBeenCalledTimes(1);
    expect(removeDayUnits).toHaveBeenCalledWith([gamma, epsilon]);
    expect(el.textContent).toContain("Removing");
  });

  it("shows live progress from jiraBusy", async () => {
    const { fixture, el, busy } = await host();
    buttonByText(el, "Send & Update").click();
    fixture.detectChanges();

    busy.set({
      running: true,
      done: 1,
      total: 4,
      issueKey: "TPROJ-2",
      action: "create",
    });
    fixture.detectChanges();
    expect(el.textContent).toContain("1 of 4");
    expect(el.textContent).toContain("TPROJ-2");
  });
});

describe("JiraDaySyncDialog — results phase", () => {
  it("shows results with ✓/✗ annotations and a Done button", async () => {
    const { fixture, el, syncDayUnits } = await host();
    syncDayUnits.mockResolvedValueOnce(roundResults());
    buttonByText(el, "Send & Update").click();
    fixture.detectChanges();
    await flush();
    fixture.detectChanges();

    expect(title(el)).toBe("Sync results");
    expect(el.textContent).toContain("1 of 2 synced");
    expect(el.textContent).toContain("✓");
    expect(el.textContent).toContain("✗");
    expect(buttonByText(el, "Done")).toBeTruthy();
    // No resend checkboxes checked yet → Re-send disabled
    expect(buttonByText(el, "Re-send 0 failed").disabled).toBe(true);
  });

  it("remove round shows results with removed label", async () => {
    const { fixture, el, removeDayUnits } = await host();
    removeDayUnits.mockResolvedValueOnce([
      { group: gamma, ok: true },
      { group: epsilon, ok: true },
    ]);
    buttonByText(el, "Remove from Jira").click();
    fixture.detectChanges();
    await flush();
    fixture.detectChanges();

    expect(title(el)).toBe("Sync results");
    expect(el.textContent).toContain("2 of 2 removed");
    expect(buttonByText(el, "Done")).toBeTruthy();
  });

  it("re-send starts a new round with the checked failed units", async () => {
    const { fixture, el, syncDayUnits } = await host();
    syncDayUnits.mockResolvedValueOnce(roundResults());
    buttonByText(el, "Send & Update").click();
    fixture.detectChanges();
    await flush();
    fixture.detectChanges();

    // Check the failed unit (beta) — the inner button has id="day-sync-resend-g2"
    const resendBox = el.querySelector('#day-sync-resend-g2');
    resendBox?.click();
    fixture.detectChanges();

    buttonByText(el, "Re-send 1 failed").click();
    fixture.detectChanges();

    expect(syncDayUnits).toHaveBeenCalledTimes(2);
    expect(syncDayUnits).toHaveBeenLastCalledWith([beta]);
  });

  it("Done closes the dialog", async () => {
    const { fixture, el, syncDayUnits } = await host();
    syncDayUnits.mockResolvedValueOnce(roundResults());
    buttonByText(el, "Send & Update").click();
    fixture.detectChanges();
    await flush();
    fixture.detectChanges();

    buttonByText(el, "Done").click();
    const ref = TestBed.inject(BrnDialogRef) as unknown as {
      close: jest.Mock;
    };
    expect(ref.close).toHaveBeenCalledWith(null);
  });

  it("disables Re-send when no failed units are checked", async () => {
    const { fixture, el, syncDayUnits } = await host();
    syncDayUnits.mockResolvedValueOnce(roundResults());
    buttonByText(el, "Send & Update").click();
    fixture.detectChanges();
    await flush();
    fixture.detectChanges();

    // No resend checkboxes checked → Re-send disabled
    expect(buttonByText(el, "Re-send 0 failed").disabled).toBe(true);
  });
});

describe("daySyncErrorText", () => {
  it("maps issueNotFound", () => {
    expect(
      daySyncErrorText({ kind: "issueNotFound", message: "raw" }),
    ).toBe("Issue not found or no access");
  });

  it("maps worklogNotFound", () => {
    expect(
      daySyncErrorText({ kind: "worklogNotFound", message: "raw" }),
    ).toBe("Remote worklog no longer exists");
  });

  it("maps network", () => {
    expect(daySyncErrorText({ kind: "network", message: "raw" })).toBe(
      "No connection",
    );
  });

  it("surfaces the raw message for everything else", () => {
    expect(daySyncErrorText({ kind: "forbidden", message: "no" })).toBe("no");
  });
});
