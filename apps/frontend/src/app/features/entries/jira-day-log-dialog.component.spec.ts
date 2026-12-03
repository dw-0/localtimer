import { DIALOG_DATA } from "@angular/cdk/dialog";
import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrnDialogRef } from "@spartan-ng/brain/dialog";
import { toast } from "@spartan-ng/brain/sonner";
import {
  type DayGroup,
  type DayLogClassification,
  type EntryGroup,
  type TimeEntry,
} from "../../../data/domain";
import { dayLabel } from "../../core/time";
import {
  dayLogErrorText,
  JiraDayLogDialog,
  type DayLogDialogContext,
  type DayLogResult,
} from "./jira-day-log-dialog.component";
import { JiraSyncService, type JiraBusyState } from "./jira-sync.service";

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

// Two loggable (one multi-entry), one already-logged, one without a key —
// in day.groups order.
const alpha = group(1, "Alpha", "TPROJ-1", 3600);
const beta = group(2, "Beta", "TPROJ-2", 1800, 2);
const gamma = group(3, "Gamma", "TPROJ-3", 900, 1, true);
const delta = group(4, "Delta", null, 600);
const day: DayGroup = {
  day: "2025-01-01",
  groups: [alpha, beta, gamma, delta],
  totalSeconds: 6900,
};
const classification: DayLogClassification = {
  loggable: [alpha, beta],
  skipped: [
    { group: gamma, reason: "already-logged" },
    { group: delta, reason: "no-key" },
  ],
};
const previewContext: DayLogDialogContext = { day, classification };

const idleBusy: JiraBusyState = {
  running: false,
  done: 0,
  total: 0,
  issueKey: null,
  action: null,
};

function roundResults(): DayLogResult[] {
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
 * Host with a mocked JiraSyncService: `sendDayUnits` (round execution) and
 * `jiraBusy` (a signal the tests drive to simulate progress).
 */
async function host(context: DayLogDialogContext = previewContext) {
  const sendDayUnits = jest.fn().mockReturnValue(new Promise(() => {}));
  const busy = signal<JiraBusyState>(idleBusy);
  await TestBed.configureTestingModule({
    imports: [JiraDayLogDialog],
    providers: [
      { provide: BrnDialogRef, useValue: { close: jest.fn() } },
      { provide: DIALOG_DATA, useValue: context },
      { provide: JiraSyncService, useValue: { sendDayUnits, jiraBusy: busy } },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(JiraDayLogDialog);
  fixture.detectChanges();
  return {
    fixture,
    el: fixture.nativeElement as HTMLElement,
    sendDayUnits,
    busy,
  };
}

/** Let pending microtasks (the awaited round) settle. */
const flush = () => new Promise((r) => setTimeout(r, 0));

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

describe("JiraDayLogDialog — preview phase", () => {
  it("renders the header, summary and rows with default checks", async () => {
    const { el } = await host();
    expect(title(el)).toBe(`Log ${dayLabel("2025-01-01")} to Jira`);
    expect(el.textContent).toContain(
      "2 of 4 units can be logged · 01:30:00 of 01:55:00",
    );

    // Loggable rows: checked by default; multi-entry row shows the count.
    const boxes = el.querySelectorAll('[role="checkbox"]');
    expect(boxes.length).toBe(2);
    for (const box of boxes) {
      expect(box.getAttribute("aria-checked")).toBe("true");
    }
    expect(el.textContent).toContain("TPROJ-1");
    expect(el.textContent).toContain("1:00:00");
    expect(el.textContent).toContain("2 entries");
    // Descriptions are not rendered inline — they live behind the (i) button.
    expect(el.textContent).not.toContain("Alpha");
    expect(
      el.querySelector('button[aria-label="Description: Alpha"]'),
    ).toBeTruthy();

    // Skipped section: both reasons, read-only (no checkboxes on them).
    expect(el.textContent).toContain("already logged");
    expect(
      el.querySelector('button[aria-label="Description: Gamma"]'),
    ).toBeTruthy();
    expect(el.textContent).toContain("no Jira key");
    expect(
      el.querySelector('button[aria-label="Description: Delta"]'),
    ).toBeTruthy();

    expect(buttonByText(el, "Log 2 units").disabled).toBe(false);
  });

  it("unchecking a unit updates the live count", async () => {
    const { fixture, el } = await host();
    el.querySelector('[role="checkbox"]')?.click(); // Alpha off
    fixture.detectChanges();
    expect(buttonByText(el, "Log 1 units").disabled).toBe(false);
  });

  it("disables the Log button when nothing is checked", async () => {
    const { fixture, el } = await host();
    const boxes = el.querySelectorAll('[role="checkbox"]');
    boxes[0].click();
    boxes[1].click();
    fixture.detectChanges();
    expect(buttonByText(el, "Log 0 units").disabled).toBe(true);
  });

  it("zero loggable: empty checklist, skipped explains everything, Log disabled", async () => {
    const { el } = await host({
      day,
      classification: {
        loggable: [],
        skipped: [
          { group: gamma, reason: "already-logged" },
          { group: delta, reason: "no-key" },
        ],
      },
    });
    expect(el.querySelectorAll('[role="checkbox"]').length).toBe(0);
    expect(el.textContent).toContain("No loggable units.");
    expect(
      el.querySelector('button[aria-label="Description: Gamma"]'),
    ).toBeTruthy();
    expect(el.textContent).toContain("already logged");
    expect(
      el.querySelector('button[aria-label="Description: Delta"]'),
    ).toBeTruthy();
    expect(el.textContent).toContain("no Jira key");
    expect(buttonByText(el, "Log 0 units").disabled).toBe(true);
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
    // A group whose entries carry a billed snapshot that differs from the exact duration.
    const rounded = group(5, "Rounded", "TPROJ-5", 3540); // 00:59:00 exact
    rounded.entries.forEach((e) => (e.billed = 3600)); // billed 01:00
    const { el } = await host({
      day: { day: "2025-01-01", groups: [rounded], totalSeconds: 3540 },
      classification: { loggable: [rounded], skipped: [] },
    });
    // Only the rounded value is shown — the raw 00:59:00 is not.
    expect(el.textContent).not.toContain("00:59:00");
    // The summary line uses the rounded total.
    expect(el.textContent).toContain("1 of 1 units can be logged · 01:00 of 01:00");
    // The amber info row is shown.
    expect(el.textContent).toContain(
      "Rounding active: The rounded values are what gets logged to Jira",
    );
  });

  it("shows only the exact total when no entry has a billed value", async () => {
    const { el } = await host();
    // Alpha is 3600 s exact with no billed snapshot — no info row.
    expect(el.textContent).toContain("01:00:00");
    expect(el.textContent).not.toContain("Rounding is active");
  });
});

describe("JiraDayLogDialog — sending phase", () => {
  it("Log starts a round with the checked units in the same dialog instance", async () => {
    const { fixture, el, sendDayUnits } = await host();
    el.querySelector('[role="checkbox"]')?.click(); // Alpha off
    fixture.detectChanges();
    buttonByText(el, "Log 1 units").click();
    fixture.detectChanges();

    expect(sendDayUnits).toHaveBeenCalledTimes(1);
    expect(sendDayUnits).toHaveBeenCalledWith([beta]);
    expect(title(el)).toBe(`Log ${dayLabel("2025-01-01")} to Jira`); // still open
    // the same dialog instance switched to the sending phase — no checkboxes
    expect(el.querySelectorAll('[role="checkbox"]').length).toBe(0);
    expect(hasButton(el, "Log 1 units")).toBe(false);
  });

  it("shows the live per-row state driven by jiraBusy", async () => {
    const { fixture, el, busy } = await host();
    buttonByText(el, "Log 2 units").click();

    busy.set({
      running: true,
      done: 1,
      total: 2,
      issueKey: "TPROJ-2",
      action: "create",
    });
    fixture.detectChanges();

    // row 0 settled, row 1 in flight (spinner)
    expect(el.querySelectorAll(".animate-spin").length).toBe(1);
    expect(el.textContent).toContain("✓");
    expect(el.textContent).toContain("TPROJ-2");
    // header + footer show the running count and the in-flight key
    expect(el.textContent).toContain("Logging worklogs — 1 of 2 · TPROJ-2");
    expect(el.textContent).toContain("Logging — 1 of 2");
    // progress bar at 50%
    const bar = el.querySelector(".bg-primary");
    expect(bar?.getAttribute("style")).toContain("width: 50%");
    // no action buttons while sending
    expect(hasButton(el, "Log 2 units")).toBe(false);
  });
});

describe("JiraDayLogDialog — results phase", () => {
  async function runRound() {
    const h = await host();
    h.sendDayUnits.mockReturnValue(Promise.resolve(roundResults()));
    buttonByText(h.el, "Log 2 units").click();
    await flush();
    h.fixture.detectChanges();
    return h;
  }

  it("annotates rows ✓/✗ with the mapped error text and toasts the round summary", async () => {
    const { el } = await runRound();

    expect(title(el)).toBe("Log results");
    expect(el.textContent).toContain("logged");
    expect(el.querySelectorAll('[role="checkbox"]').length).toBe(1); // failed only
    expect(el.textContent).toContain("Issue not found or no access");
    expect(el.textContent).not.toContain("raw"); // mapped, not the raw message
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith("Logged 1 of 2 units");
    const ref = TestBed.inject(BrnDialogRef) as unknown as {
      close: jest.Mock;
    };
    expect(ref.close).not.toHaveBeenCalled(); // the dialog stays open
  });

  it("Re-send starts a new round with only the checked failed units", async () => {
    const { fixture, el, sendDayUnits, busy } = await runRound();
    expect(buttonByText(el, "Re-send 0 failed").disabled).toBe(true);

    el.querySelector('[role="checkbox"]')?.click(); // Beta (issueNotFound)
    fixture.detectChanges();
    expect(buttonByText(el, "Re-send 1 failed").disabled).toBe(false);

    buttonByText(el, "Re-send 1 failed").click();
    expect(sendDayUnits).toHaveBeenCalledTimes(2);
    expect(sendDayUnits).toHaveBeenLastCalledWith([beta]);

    // back in the sending phase; resend state is reset for the next round
    busy.set({
      running: true,
      done: 0,
      total: 1,
      issueKey: "TPROJ-2",
      action: "create",
    });
    fixture.detectChanges();
    expect(el.querySelectorAll('[role="checkbox"]').length).toBe(0);
    expect(el.textContent).toContain("Logging — 0 of 1");
  });

  it("Done closes the dialog with null", async () => {
    const { el } = await runRound();
    buttonByText(el, "Done").click();
    const ref = TestBed.inject(BrnDialogRef) as unknown as {
      close: jest.Mock;
    };
    expect(ref.close).toHaveBeenCalledWith(null);
  });
});

describe("dayLogErrorText", () => {
  it("maps the known kinds to the service's message style", () => {
    expect(dayLogErrorText({ kind: "issueNotFound", message: "x" })).toBe(
      "Issue not found or no access",
    );
    expect(dayLogErrorText({ kind: "worklogNotFound", message: "x" })).toBe(
      "Remote worklog no longer exists",
    );
    expect(dayLogErrorText({ kind: "network", message: "x" })).toBe(
      "No connection",
    );
  });

  it("surfaces the raw message for everything else", () => {
    expect(dayLogErrorText({ kind: "server", message: "boom" })).toBe("boom");
    expect(dayLogErrorText({ kind: "forbidden", message: "no" })).toBe("no");
  });
});
