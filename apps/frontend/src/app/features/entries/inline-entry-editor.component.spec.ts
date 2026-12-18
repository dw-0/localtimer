import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { EntryGroup, TimeEntry } from "../../../data/domain";
import { HistoryStore } from "../../../data/history-store";
import { TimeStore } from "../../../data/time-store";
import { AppSettings } from "../settings/app-settings";
import { InlineEntryEditor } from "./inline-entry-editor.component";
import { LedgerCommitService } from "./ledger-commit.service";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-shell";

// openJiraTicket (ticket 08): the system-browser open and the protocol-log
// emit are both mocked, so the emitted payload is observable.
jest.mock("@tauri-apps/plugin-shell", () => ({
  open: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("@tauri-apps/api/core", () => ({
  invoke: jest.fn(),
}));

const mockOpen = open as jest.Mock;
const mockInvoke = invoke as jest.Mock;

function entry(over: Partial<TimeEntry> & { id: number }): TimeEntry {
  return {
    description: "Work",
    startedAt: "2025-01-01T09:00:00+00:00",
    duration: 3600,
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

function synced(over: Partial<TimeEntry> & { id: number }): TimeEntry {
  return entry({
    jiraIssueKey: "TPROJ-1",
    jiraWorklogId: "w1",
    jiraIssueId: "i1",
    jiraSyncedAt: "2025-01-01T10:00:00+00:00",
    ...over,
  });
}

function unsynced(over: Partial<TimeEntry> & { id: number }): TimeEntry {
  return entry({
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    ...over,
  });
}

function group(entries: TimeEntry[]): EntryGroup {
  return {
    key: "k",
    description: entries[0].description,
    projectId: null,
    tagIds: [],
    entries,
    totalSeconds: entries.reduce((s, e) => s + e.duration, 0),
  };
}

const jiraMode = signal(true);

function host(subject: EntryGroup | TimeEntry): InlineEntryEditor {
  const fixture = TestBed.createComponent(InlineEntryEditor);
  fixture.componentRef.setInput("subject", subject);
  fixture.detectChanges();
  return fixture.componentInstance;
}

describe("InlineEntryEditor group sync badge", () => {
  beforeEach(async () => {
    jiraMode.set(true);
    await TestBed.configureTestingModule({
      imports: [InlineEntryEditor],
      providers: [
        {
          provide: AppSettings,
          useValue: {
            jiraMode,
            jiraBase: () => "https://x",
            roundingEnabled: () => false,
            roundingIncrement: () => 15,
            roundingMode: () => "nearest",
          },
        },
        { provide: TimeStore, useValue: {} },
        {
          provide: HistoryStore,
          useValue: { suggestionHistory: () => [], keyHistory: () => [] },
        },
        { provide: LedgerCommitService, useValue: {} },
      ],
    }).compileComponents();
  });
  it("shows the synced badge when every member is synced and current", () => {
    const c = host(group([synced({ id: 1 }), synced({ id: 2 })]));
    expect(c.syncBadge()).toBe("→ TPROJ-1 · synced");
    expect(c.subjectSynced()).toBe(true);
  });

  it("shows the out-of-date badge when a member was edited after the sync", () => {
    const c = host(
      group([
        synced({ id: 1 }),
        synced({ id: 2, updatedAt: "2025-01-01T11:00:00+00:00" }),
      ]),
    );
    expect(c.syncBadge()).toBe("→ TPROJ-1 · out of date");
    expect(c.subjectSynced()).toBe(true);
  });

  it("shows no badge for a group with mixed sync state — the whole group reads unsynced", () => {
    const c = host(group([synced({ id: 1 }), unsynced({ id: 2 })]));
    expect(c.syncBadge()).toBeNull();
    expect(c.subjectSynced()).toBe(false);
  });

  it("keeps the single-entry synced behavior", () => {
    const syncedEditor = host(synced({ id: 1 }));
    expect(syncedEditor.syncBadge()).toBe("→ TPROJ-1 · synced");
    expect(syncedEditor.subjectSynced()).toBe(true);
  });

  it("keeps the single-entry unsynced behavior", () => {
    const unsyncedEditor = host(unsynced({ id: 1 }));
    expect(unsyncedEditor.syncBadge()).toBeNull();
    expect(unsyncedEditor.subjectSynced()).toBe(false);
  });

  it("shows nothing outside Jira mode", () => {
    jiraMode.set(false);
    const c = host(group([synced({ id: 1 })]));
    expect(c.syncBadge()).toBeNull();
    expect(c.subjectSynced()).toBe(false);
  });
});

describe("InlineEntryEditor hideRounding", () => {
  const roundingEnabled = signal(true);

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [InlineEntryEditor],
      providers: [
        {
          provide: AppSettings,
          useValue: {
            jiraMode: signal(false),
            jiraBase: () => "",
            roundingEnabled,
            roundingIncrement: () => 15,
            roundingMode: () => "up",
          },
        },
        { provide: TimeStore, useValue: {} },
        {
          provide: HistoryStore,
          useValue: { suggestionHistory: () => [], keyHistory: () => [] },
        },
        { provide: LedgerCommitService, useValue: {} },
      ],
    }).compileComponents();
  });

  function hostEntry(
    over: Partial<TimeEntry> & { id: number },
    hide: boolean,
  ) {
    const fixture = TestBed.createComponent(InlineEntryEditor);
    fixture.componentRef.setInput("subject", entry(over));
    fixture.componentRef.setInput("hideRounding", hide);
    fixture.detectChanges();
    return fixture;
  }

  it("hides the rounded value and the stale badge on a group's child row", () => {
    // The snapshot was computed under a 5-min increment, the current rate is
    // 15-min up — the stale badge shows — and "(00:30)" is the rounded value;
    // both would show on a single entry's row.
    const el = hostEntry(
      {
        id: 1,
        duration: 3,
        billed: 1800,
        billedIncrement: 5,
        billedMode: "up",
      },
      true,
    ).nativeElement as HTMLElement;
    expect(el.textContent).not.toContain("(00:30)");
    expect(
      el.querySelector('[aria-label="Billed time is out of date"]'),
    ).toBeNull();
    expect(el.textContent).toContain("00:00:03"); // the exact duration stays
  });

  it("keeps the rounded value and the stale badge on a single entry's row", () => {
    const el = hostEntry(
      {
        id: 1,
        duration: 3,
        billed: 1800,
        billedIncrement: 5,
        billedMode: "up",
      },
      false,
    ).nativeElement as HTMLElement;
    expect(el.textContent).toContain("(00:30)");
    expect(
      el.querySelector('[aria-label="Billed time is out of date"]'),
    ).toBeTruthy();
    expect(el.textContent).toContain("00:00:03");
  });
});

describe("InlineEntryEditor openJiraTicket protocol emit (ticket 08)", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockOpen.mockResolvedValue(undefined);
    mockInvoke.mockResolvedValue(undefined);
    jiraMode.set(true);
    await TestBed.configureTestingModule({
      imports: [InlineEntryEditor],
      providers: [
        {
          provide: AppSettings,
          useValue: {
            jiraMode,
            jiraBase: () => "https://x",
            roundingEnabled: () => false,
            roundingIncrement: () => 15,
            roundingMode: () => "nearest",
          },
        },
        { provide: TimeStore, useValue: {} },
        {
          provide: HistoryStore,
          useValue: { suggestionHistory: () => [], keyHistory: () => [] },
        },
        { provide: LedgerCommitService, useValue: {} },
      ],
    }).compileComponents();
  });

  /** Let the async safeRun (dynamic import + open) settle. */
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("emits ticket.open_browser with key and entry id after opening", async () => {
    const c = host(unsynced({ id: 7 }));
    c.openJiraTicket();
    await settle();
    expect(mockOpen).toHaveBeenCalledWith("https://x/browse/TPROJ-1");
    expect(mockInvoke).toHaveBeenCalledWith("protocol_log_local", {
      event: "ticket.open_browser",
      key: "TPROJ-1",
      entryId: "7",
      detail: null,
    });
  });

  it("emits without an entry id for a group row", async () => {
    const c = host(group([unsynced({ id: 7 })]));
    c.openJiraTicket();
    await settle();
    expect(mockInvoke).toHaveBeenCalledWith("protocol_log_local", {
      event: "ticket.open_browser",
      key: "TPROJ-1",
      entryId: null,
      detail: null,
    });
  });

  it("does not emit when the browser open fails", async () => {
    mockOpen.mockRejectedValue(new Error("no browser"));
    const c = host(unsynced({ id: 7 }));
    c.openJiraTicket();
    await settle();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("does not emit without a key or base", async () => {
    const c = host(unsynced({ id: 7, jiraKey: null }));
    c.openJiraTicket();
    await settle();
    expect(mockOpen).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});
