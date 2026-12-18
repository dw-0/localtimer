import { TestBed } from "@angular/core/testing";
import { toast } from "@spartan-ng/brain/sonner";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { of } from "rxjs";
import { EntriesService } from "../../../data/entries.service";
import { JiraService } from "../../../data/jira.service";
import { TimeStore } from "../../../data/time-store";
import { AppSettings } from "../settings/app-settings";
import { JiraSyncService } from "./jira-sync.service";
import { invoke } from "@tauri-apps/api/core";

jest.mock("@tauri-apps/api/core", () => ({
  invoke: jest.fn(),
}));

const mockInvoke = invoke as jest.Mock;

jest.mock("@spartan-ng/brain/sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

describe("JiraSyncService.guardedDelete (ticket 05)", () => {
  let jira: { deleteWorklog: jest.Mock };
  let entries: { orphanedWorklogIds: jest.Mock };
  let store: TimeStore;
  let dialog: { open: jest.Mock };
  let closeValue: unknown;
  let svc: JiraSyncService;

  beforeEach(async () => {
    jira = {
      deleteWorklog: jest.fn(),
      patStatus: jest
        .fn()
        .mockResolvedValue({ connected: true, last4: "7890" }),
    };
    entries = { orphanedWorklogIds: jest.fn() };
    store = {} as TimeStore;
    // the value the (mocked) guard dialog closes with, set per test before
    // guardedDelete calls dialog.open — read at that moment.
    closeValue = null;
    dialog = { open: jest.fn(() => ({ closed$: of(closeValue) })) };
    await TestBed.configureTestingModule({
      providers: [
        JiraSyncService,
        { provide: JiraService, useValue: jira },
        { provide: EntriesService, useValue: entries },
        {
          provide: AppSettings,
          useValue: {
          jiraMode: () => true,
          roundingEnabled: () => false,
          roundingIncrement: () => 15,
          roundingMode: () => "up",
        },
        },
        { provide: TimeStore, useValue: store },
        { provide: HlmDialogService, useValue: dialog },
      ],
    }).compileComponents();
    svc = TestBed.inject(JiraSyncService);
  });

  it("deletes directly, no dialog, when there is no orphan", async () => {
    entries.orphanedWorklogIds.mockResolvedValue([]);
    const perform = jest.fn().mockResolvedValue(undefined);
    await expect(svc.guardedDelete([1], perform)).resolves.toBe(true);
    expect(dialog.open).not.toHaveBeenCalled();
    expect(perform).toHaveBeenCalledTimes(1);
  });

  it("does not delete when the user cancels the guard", async () => {
    entries.orphanedWorklogIds.mockResolvedValue([
      { issueKey: "K", worklogId: "w1" },
    ]);
    closeValue = null; // dialog closed = cancel
    const perform = jest.fn().mockResolvedValue(undefined);
    await expect(svc.guardedDelete([1], perform)).resolves.toBe(false);
    expect(perform).not.toHaveBeenCalled();
  });

  it("deletes without a remote call on 'keep' (the explicit orphan)", async () => {
    entries.orphanedWorklogIds.mockResolvedValue([
      { issueKey: "K", worklogId: "w1" },
    ]);
    closeValue = { action: "keep" };
    const perform = jest.fn().mockResolvedValue(undefined);
    await expect(svc.guardedDelete([1], perform)).resolves.toBe(true);
    expect(jira.deleteWorklog).not.toHaveBeenCalled();
    expect(perform).toHaveBeenCalledTimes(1);
  });

  it("removes the worklog, then deletes, on 'remove'", async () => {
    entries.orphanedWorklogIds.mockResolvedValue([
      { issueKey: "K", worklogId: "w1" },
    ]);
    closeValue = { action: "remove" };
    jira.deleteWorklog.mockResolvedValue(undefined);
    const perform = jest.fn().mockResolvedValue(undefined);
    await expect(svc.guardedDelete([1], perform)).resolves.toBe(true);
    expect(jira.deleteWorklog).toHaveBeenCalledWith("K", "w1");
    expect(perform).toHaveBeenCalledTimes(1);
  });

  it("treats a worklog 404 as already removed and still deletes", async () => {
    entries.orphanedWorklogIds.mockResolvedValue([
      { issueKey: "K", worklogId: "w1" },
    ]);
    closeValue = { action: "remove" };
    jira.deleteWorklog.mockRejectedValue({
      kind: "worklogNotFound",
      message: "gone",
    });
    const perform = jest.fn().mockResolvedValue(undefined);
    await expect(svc.guardedDelete([1], perform)).resolves.toBe(true);
    expect(perform).toHaveBeenCalledTimes(1);
  });

  it("aborts the local delete on a non-404 failure", async () => {
    entries.orphanedWorklogIds.mockResolvedValue([
      { issueKey: "K", worklogId: "w1" },
    ]);
    closeValue = { action: "remove" };
    jira.deleteWorklog.mockRejectedValue({ kind: "network", message: "no" });
    const perform = jest.fn().mockResolvedValue(undefined);
    await expect(svc.guardedDelete([1], perform)).resolves.toBe(false);
    expect(perform).not.toHaveBeenCalled();
  });

  it("aborts the local delete on a mid-sequence non-404 (no partial orphan)", async () => {
    entries.orphanedWorklogIds.mockResolvedValue([
      { issueKey: "K", worklogId: "w1" },
      { issueKey: "K", worklogId: "w2" },
    ]);
    closeValue = { action: "remove" };
    // first worklog removes fine, the second fails non-404
    jira.deleteWorklog
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({ kind: "server", message: "boom" });
    const perform = jest.fn().mockResolvedValue(undefined);
    await expect(svc.guardedDelete([1, 2], perform)).resolves.toBe(false);
    expect(perform).not.toHaveBeenCalled();
    // the aborted run must not leave the busy toast hanging
    expect(svc.jiraBusy().running).toBe(false);
  });
});

/**
 * openJiraSyncDay (ticket 03): guard, then ONE dialog instance runs the
 * session (preview → sending → results) and drives the rounds via
 * syncDayUnits / removeDayUnits — the service only awaits the close. The
 * rounds are tested directly: best-effort per unit, results in units order.
 * The worklog protocol the rounds go through (the API call, the 404 recovery,
 * the sync-state write) is pinned in worklog-unit.service.spec.ts.
 */
describe("JiraSyncService.openJiraSyncDay & syncDayUnits (ticket 03)", () => {
  let jira: {
    addWorklog: jest.Mock;
    updateWorklog: jest.Mock;
    deleteWorklog: jest.Mock;
    patStatus: jest.Mock;
  };
  let entries: {
    markGroupSynced: jest.Mock;
    clearGroupSync: jest.Mock;
  };
  let store: { refresh: jest.Mock };
  let dialog: { open: jest.Mock };
  let closeQueue: unknown[];
  let jiraModeOn: boolean;
  let roundingOn: boolean;
  let svc: JiraSyncService;

  const entry = (id: number, jiraKey: string | null) => ({
    id,
    description: "",
    startedAt: "2026-01-01T09:00:00",
    duration: 1800,
    projectId: null,
    tagIds: [],
    jiraKey,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
  });
  const group = (key: string, id: number, jiraKey: string | null) => ({
    key,
    description: `desc-${key}`,
    projectId: null,
    tagIds: [],
    entries: [entry(id, jiraKey)],
    totalSeconds: 1800,
  });
  const syncedGroup = (key: string, id: number, jiraKey: string) => ({
    key,
    description: `desc-${key}`,
    projectId: null,
    tagIds: [],
    entries: [
      {
        ...entry(id, jiraKey),
        jiraIssueKey: jiraKey,
        jiraWorklogId: `wl-${key}`,
        jiraIssueId: `iss-${key}`,
        jiraSyncedAt: "2026-01-01T10:00:00",
      },
    ],
    totalSeconds: 1800,
  });
  const day = (groups: unknown[]) => ({
    day: "2026-01-01",
    groups,
    totalSeconds: groups.length * 1800,
  });
  /** The context of the nth dialog open. */
  const openContext = (n: number): any =>
    (dialog.open.mock.calls[n][1] as { context: any }).context;

  beforeEach(async () => {
    jest.clearAllMocks();
    jira = {
      addWorklog: jest.fn().mockResolvedValue({ worklogId: "w", issueId: "i" }),
      updateWorklog: jest.fn().mockResolvedValue(undefined),
      deleteWorklog: jest.fn().mockResolvedValue(undefined),
      patStatus: jest
        .fn()
        .mockResolvedValue({ connected: true, last4: "7890" }),
    };
    entries = {
      markGroupSynced: jest.fn().mockResolvedValue(undefined),
      clearGroupSync: jest.fn().mockResolvedValue(undefined),
    };
    store = { refresh: jest.fn().mockResolvedValue(undefined) };
    closeQueue = [];
    dialog = {
      open: jest.fn(() => ({ closed$: of(closeQueue.shift() ?? null) })),
    };
    jiraModeOn = true;
    roundingOn = false;
    await TestBed.configureTestingModule({
      providers: [
        JiraSyncService,
        { provide: JiraService, useValue: jira },
        { provide: EntriesService, useValue: entries },
        {
          provide: AppSettings,
          useValue: {
          jiraMode: () => jiraModeOn,
          roundingEnabled: () => roundingOn,
          roundingIncrement: () => 15,
          roundingMode: () => "up",
        },
        },
        { provide: TimeStore, useValue: store },
        { provide: HlmDialogService, useValue: dialog },
      ],
    }).compileComponents();
    svc = TestBed.inject(JiraSyncService);
  });

  it("fails the guard: failed-guard toast, no dialog, no send", async () => {
    jiraModeOn = false;
    await svc.openJiraSyncDay(day([group("a", 1, "PROJ-1")]));
    expect(toast.error).toHaveBeenCalledWith(
      "Connect Jira to log a worklog",
      expect.anything(),
    );
    expect(dialog.open).not.toHaveBeenCalled();
    expect(jira.addWorklog).not.toHaveBeenCalled();
  });

  it("opens one dialog with the day and its classification, resolves on close", async () => {
    closeQueue = [null];
    await svc.openJiraSyncDay(day([group("a", 1, "PROJ-1")]));
    expect(dialog.open).toHaveBeenCalledTimes(1);
    const ctx = openContext(0);
    expect(ctx.day).toMatchObject({ day: "2026-01-01" });
    expect(ctx.classification.units.map((u: any) => u.group.key)).toEqual([
      "a",
    ]);
    expect(ctx.classification.units[0].state).toBe("unsynced");
    expect(jira.addWorklog).not.toHaveBeenCalled();
    expect(entries.markGroupSynced).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("syncDayUnits: creates one worklog per unsynced group; a failure does not stop the run", async () => {
    const g1 = group("a", 1, "PROJ-1");
    const g2 = group("b", 2, "PROJ-2");
    const g3 = group("c", 3, "PROJ-3");
    jira.addWorklog
      .mockResolvedValueOnce({ worklogId: "w1", issueId: "i1" })
      .mockRejectedValueOnce({ kind: "network", message: "no" })
      .mockResolvedValueOnce({ worklogId: "w3", issueId: "i3" });
    const results = await svc.syncDayUnits([g1, g2, g3]);
    // sequential, one worklog per unit
    expect(jira.addWorklog).toHaveBeenCalledTimes(3);
    expect(jira.addWorklog).toHaveBeenCalledWith(
      "PROJ-2",
      expect.objectContaining({ timeSpentSeconds: 1800, comment: "desc-b" }),
    );
    // local sync state only for the successful units
    expect(entries.markGroupSynced).toHaveBeenCalledTimes(2);
    expect(entries.markGroupSynced).toHaveBeenCalledWith(
      [1],
      expect.objectContaining({ issueKey: "PROJ-1", worklogId: "w1" }),
    );
    expect(entries.markGroupSynced).toHaveBeenCalledWith(
      [3],
      expect.objectContaining({ issueKey: "PROJ-3", worklogId: "w3" }),
    );
    // results in units order, mapped error kind
    expect(results.map((r) => [r.ok, r.error?.kind, r.group.key])).toEqual([
      [true, undefined, "a"],
      [false, "network", "b"],
      [true, undefined, "c"],
    ]);
    // one refresh for the round: the DB is ahead of the in-memory store
    expect(store.refresh).toHaveBeenCalledTimes(1);
  });

  it("syncDayUnits: maps non-Jira rejections to kind 'server' with the message", async () => {
    const g1 = group("a", 1, "PROJ-1");
    jira.addWorklog.mockRejectedValueOnce(new Error("boom"));
    const results = await svc.syncDayUnits([g1]);
    expect(results[0]).toMatchObject({
      ok: false,
      error: { kind: "server", message: "boom" },
    });
    expect(entries.markGroupSynced).not.toHaveBeenCalled();
  });

  it("syncDayUnits: rejects a unit without a usable issue key", async () => {
    const results = await svc.syncDayUnits([group("a", 1, null)]);
    expect(results[0]).toMatchObject({
      ok: false,
      error: { message: "A valid Jira issue key is required" },
    });
    expect(jira.addWorklog).not.toHaveBeenCalled();
  });

  it("syncDayUnits: empty list performs no API calls", async () => {
    await expect(svc.syncDayUnits([])).resolves.toEqual([]);
    expect(jira.addWorklog).not.toHaveBeenCalled();
  });

  it("syncDayUnits: the payload rounds the group's exact total once, not the summed snapshots", async () => {
    // The reported bug: 3:06:00 (snapshot 3:15) + 3s (snapshot 0:15) summed
    // to 3:30. The payload must be roundBilled(3:06:03) = 3:15 instead —
    // the per-entry snapshots are irrelevant for the worklog's seconds.
    roundingOn = true;
    const g = {
      key: "a",
      description: "desc-a",
      projectId: null,
      tagIds: [],
      entries: [
        { ...entry(1, "PROJ-1"), duration: 11160, billed: 11700 },
        { ...entry(2, "PROJ-1"), duration: 3, billed: 900 },
      ],
      totalSeconds: 11163,
    };
    await svc.syncDayUnits([g]);
    expect(jira.addWorklog).toHaveBeenCalledWith(
      "PROJ-1",
      expect.objectContaining({ timeSpentSeconds: 11700, comment: "desc-a" }),
    );
  });

  it("syncDayUnits: the payload is the exact total when rounding is off", async () => {
    const g = group("a", 1, "PROJ-1");
    await svc.syncDayUnits([g]);
    expect(jira.addWorklog).toHaveBeenCalledWith(
      "PROJ-1",
      expect.objectContaining({ timeSpentSeconds: 1800, comment: "desc-a" }),
    );
  });

  // ---- the update half of the same round ---------------------------------

  it("syncDayUnits: updates a synced group's worklog; a 404 re-creates it", async () => {
    const g1 = syncedGroup("a", 1, "PROJ-1");
    const g2 = syncedGroup("b", 2, "PROJ-2");
    // g1: update succeeds; g2: update 404s, then re-create succeeds
    jira.updateWorklog
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({ kind: "worklogNotFound", message: "gone" });
    jira.addWorklog.mockResolvedValueOnce({
      worklogId: "wl-new",
      issueId: "iss-new",
    });
    const results = await svc.syncDayUnits([g1, g2]);
    expect(jira.updateWorklog).toHaveBeenCalledTimes(2);
    expect(jira.updateWorklog).toHaveBeenCalledWith(
      "PROJ-1",
      "wl-a",
      expect.objectContaining({ timeSpentSeconds: 1800, comment: "desc-a" }),
    );
    // 404 on g2 triggers a re-create on the same issue
    expect(jira.addWorklog).toHaveBeenCalledTimes(1);
    expect(jira.addWorklog).toHaveBeenCalledWith(
      "PROJ-2",
      expect.objectContaining({ timeSpentSeconds: 1800, comment: "desc-b" }),
    );
    // local sync state updated for both
    expect(entries.markGroupSynced).toHaveBeenCalledTimes(2);
    expect(entries.markGroupSynced).toHaveBeenCalledWith(
      [2],
      expect.objectContaining({ issueKey: "PROJ-2", worklogId: "wl-new" }),
    );
    expect(store.refresh).toHaveBeenCalledTimes(1);
    expect(results.map((r) => [r.ok, r.group.key])).toEqual([
      [true, "a"],
      [true, "b"],
    ]);
  });

  it("syncDayUnits: continues after a failure on the update path; the failed unit keeps its sync record", async () => {
    const g1 = syncedGroup("a", 1, "PROJ-1");
    const g2 = syncedGroup("b", 2, "PROJ-2");
    jira.updateWorklog
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({ kind: "network", message: "no" });
    const results = await svc.syncDayUnits([g1, g2]);
    expect(jira.updateWorklog).toHaveBeenCalledTimes(2);
    // local sync state only for the successful unit
    expect(entries.markGroupSynced).toHaveBeenCalledTimes(1);
    expect(entries.markGroupSynced).toHaveBeenCalledWith(
      [1],
      expect.objectContaining({ issueKey: "PROJ-1", worklogId: "wl-a" }),
    );
    expect(store.refresh).toHaveBeenCalledTimes(1);
    expect(results.map((r) => [r.ok, r.error?.kind, r.group.key])).toEqual([
      [true, undefined, "a"],
      [false, "network", "b"],
    ]);
  });

  // ---- removeDayUnits ------------------------------------------------------

  it("removeDayUnits: deletes each unit's worklog; clears local sync", async () => {
    const g1 = syncedGroup("a", 1, "PROJ-1");
    const g2 = syncedGroup("b", 2, "PROJ-2");
    jira.deleteWorklog.mockResolvedValue(undefined);
    const results = await svc.removeDayUnits([g1, g2]);
    expect(jira.deleteWorklog).toHaveBeenCalledTimes(2);
    expect(jira.deleteWorklog).toHaveBeenCalledWith("PROJ-1", "wl-a");
    expect(jira.deleteWorklog).toHaveBeenCalledWith("PROJ-2", "wl-b");
    // local sync state cleared for both
    expect(entries.clearGroupSync).toHaveBeenCalledTimes(2);
    expect(entries.clearGroupSync).toHaveBeenCalledWith([1]);
    expect(entries.clearGroupSync).toHaveBeenCalledWith([2]);
    // store refreshed so the entry list drops the "synced" state
    expect(store.refresh).toHaveBeenCalledTimes(1);
    expect(results.map((r) => [r.ok, r.group.key])).toEqual([
      [true, "a"],
      [true, "b"],
    ]);
  });

  it("removeDayUnits: 404 is treated as already removed", async () => {
    const g1 = syncedGroup("a", 1, "PROJ-1");
    jira.deleteWorklog.mockRejectedValueOnce({
      kind: "worklogNotFound",
      message: "gone",
    });
    const results = await svc.removeDayUnits([g1]);
    expect(jira.deleteWorklog).toHaveBeenCalledTimes(1);
    // local sync state still cleared
    expect(entries.clearGroupSync).toHaveBeenCalledTimes(1);
    expect(entries.clearGroupSync).toHaveBeenCalledWith([1]);
    expect(store.refresh).toHaveBeenCalledTimes(1);
    expect(results.map((r) => [r.ok, r.group.key])).toEqual([[true, "a"]]);
  });

  it("removeDayUnits: continues after a failure; failed unit stays synced", async () => {
    const g1 = syncedGroup("a", 1, "PROJ-1");
    const g2 = syncedGroup("b", 2, "PROJ-2");
    jira.deleteWorklog
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({ kind: "network", message: "no" });
    const results = await svc.removeDayUnits([g1, g2]);
    expect(jira.deleteWorklog).toHaveBeenCalledTimes(2);
    // local sync state only cleared for the successful unit
    expect(entries.clearGroupSync).toHaveBeenCalledTimes(1);
    expect(entries.clearGroupSync).toHaveBeenCalledWith([1]);
    // store refreshed once for the round (the successful unit changed it)
    expect(store.refresh).toHaveBeenCalledTimes(1);
    expect(results.map((r) => [r.ok, r.error?.kind, r.group.key])).toEqual([
      [true, undefined, "a"],
      [false, "network", "b"],
    ]);
  });

  it("removeDayUnits: a unit without a sync record fails without an API call", async () => {
    const results = await svc.removeDayUnits([group("a", 1, "PROJ-1")]);
    expect(jira.deleteWorklog).not.toHaveBeenCalled();
    expect(entries.clearGroupSync).not.toHaveBeenCalled();
    expect(results[0]).toMatchObject({
      ok: false,
      error: { kind: "server", message: "No sync record" },
    });
  });

  it("removeDayUnits: empty list performs no API calls", async () => {
    await expect(svc.removeDayUnits([])).resolves.toEqual([]);
    expect(jira.deleteWorklog).not.toHaveBeenCalled();
  });
});
/**
 * jiraBusy (progress toast): every Jira API run drives the signal —
 * day runs aggregate their units ("1 of 3"), single sends show their own
 * unit, aborts reset the run.
 */
describe("JiraSyncService.jiraBusy (progress toast state)", () => {
  let jira: {
    addWorklog: jest.Mock;
    updateWorklog: jest.Mock;
    deleteWorklog: jest.Mock;
    patStatus: jest.Mock;
  };
  let entries: Record<string, jest.Mock>;
  let store: { refresh: jest.Mock };
  let dialog: { open: jest.Mock };
  let closeQueue: unknown[];
  let svc: JiraSyncService;

  const entry = (id: number, jiraKey: string | null) => ({
    id,
    description: "desc",
    startedAt: "2026-01-01T09:00:00",
    duration: 1800,
    projectId: null,
    tagIds: [],
    jiraKey,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
  });
  const syncedEntry = entry(1, "PROJ-1") as Record<string, unknown>;
  syncedEntry.jiraIssueKey = "PROJ-1";
  syncedEntry.jiraWorklogId = "w1";
  syncedEntry.jiraIssueId = "i1";
  syncedEntry.jiraSyncedAt = "2026-01-01T10:00:00";
  const group = (key: string, id: number, jiraKey: string | null) => ({
    key,
    description: `desc-${key}`,
    projectId: null,
    tagIds: [],
    entries: [entry(id, jiraKey)],
    totalSeconds: 1800,
  });

  /** A promise that the test releases by hand — gates an in-flight API call. */
  const deferred = () => {
    let release: () => void;
    const p = new Promise<void>((r) => (release = r));
    return { p, release: () => release!() };
  };
  /** Poll until the predicate holds (the run is driven by microtasks). */
  const until = async (pred: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !pred(); i++) {
      await new Promise((r) => setTimeout(r, 1));
    }
  };
  const idle = {
    running: false,
    done: 0,
    total: 0,
    issueKey: null,
    action: null,
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    jira = {
      addWorklog: jest.fn().mockResolvedValue({ worklogId: "w", issueId: "i" }),
      updateWorklog: jest.fn().mockResolvedValue(undefined),
      deleteWorklog: jest.fn().mockResolvedValue(undefined),
      patStatus: jest
        .fn()
        .mockResolvedValue({ connected: true, last4: "7890" }),
    };
    entries = {
      markSynced: jest.fn().mockResolvedValue(undefined),
      markGroupSynced: jest.fn().mockResolvedValue(undefined),
      clearSync: jest.fn().mockResolvedValue(undefined),
      clearGroupSync: jest.fn().mockResolvedValue(undefined),
      orphanedWorklogIds: jest.fn().mockResolvedValue([]),
    };
    store = { refresh: jest.fn().mockResolvedValue(undefined) };
    closeQueue = [];
    dialog = {
      open: jest.fn(() => ({ closed$: of(closeQueue.shift() ?? null) })),
    };
    await TestBed.configureTestingModule({
      providers: [
        JiraSyncService,
        { provide: JiraService, useValue: jira },
        { provide: EntriesService, useValue: entries },
        {
          provide: AppSettings,
          useValue: {
          jiraMode: () => true,
          roundingEnabled: () => false,
          roundingIncrement: () => 15,
          roundingMode: () => "up",
        },
        },
        { provide: TimeStore, useValue: store },
        { provide: HlmDialogService, useValue: dialog },
      ],
    }).compileComponents();
    svc = TestBed.inject(JiraSyncService);
  });

  it("aggregates a day run: total per unit, progress advances, ends idle", async () => {
    const g1 = group("a", 1, "PROJ-1");
    const g2 = group("b", 2, "PROJ-2");
    const g3 = group("c", 3, "PROJ-3");
    const gate = deferred();
    jira.addWorklog.mockImplementationOnce(async () => {
      await gate.p;
      return { worklogId: "w1", issueId: "i1" };
    });
    const run = svc.syncDayUnits([g1, g2, g3]);
    await until(() => svc.jiraBusy().running);
    expect(svc.jiraBusy()).toEqual({
      running: true,
      done: 0,
      total: 3,
      issueKey: "PROJ-1",
      action: "create",
    });
    gate.release();
    await run;
    expect(svc.jiraBusy()).toEqual(idle);
  });

  it("wraps a single-entry send: one unit, action create", async () => {
    const gate = deferred();
    jira.addWorklog.mockImplementationOnce(async () => {
      await gate.p;
      return { worklogId: "w", issueId: "i" };
    });
    const run = svc.send(entry(1, "PROJ-1"), {
      issueKey: "PROJ-1",
      comment: "x",
    });
    await until(() => svc.jiraBusy().running);
    expect(svc.jiraBusy()).toEqual({
      running: true,
      done: 0,
      total: 1,
      issueKey: "PROJ-1",
      action: "create",
    });
    gate.release();
    await run;
    expect(svc.jiraBusy()).toEqual(idle);
  });

  it("wraps a re-log update with action 'update'", async () => {
    const gate = deferred();
    jira.updateWorklog.mockImplementationOnce(async () => {
      await gate.p;
    });
    closeQueue = [{ action: "update" }];
    const run = svc.openRelog(syncedEntry as never);
    await until(() => svc.jiraBusy().running);
    expect(svc.jiraBusy()).toEqual({
      running: true,
      done: 0,
      total: 1,
      issueKey: "PROJ-1",
      action: "update",
    });
    gate.release();
    await run;
    expect(svc.jiraBusy()).toEqual(idle);
  });
});

/**
 * openJiraSyncGroup picks the dialog from the GROUP's sync state, not from
 * the representative entry: a group is unsynced unless every member carries a
 * complete sync record (groupSyncState).
 */
describe("JiraSyncService.openJiraSyncGroup", () => {
  let jira: { patStatus: jest.Mock };
  let dialog: { open: jest.Mock };
  let svc: JiraSyncService;

  const entry = (id: number, synced: boolean) => ({
    id,
    description: "Work",
    startedAt: `2026-01-01T${String(id).padStart(2, "0")}:00:00`,
    duration: 1800,
    projectId: null,
    tagIds: [],
    jiraKey: "PROJ-1",
    jiraIssueKey: synced ? "PROJ-1" : null,
    jiraWorklogId: synced ? `w${id}` : null,
    jiraIssueId: synced ? `i${id}` : null,
    jiraSyncedAt: synced ? "2026-01-01T10:00:00" : null,
    updatedAt: null,
  });

  beforeEach(async () => {
    jira = {
      patStatus: jest
        .fn()
        .mockResolvedValue({ connected: true, last4: "7890" }),
    };
    // closed$ resolves to null — both branches bail out after the open.
    dialog = { open: jest.fn(() => ({ closed$: of(null) })) };
    await TestBed.configureTestingModule({
      providers: [
        JiraSyncService,
        { provide: JiraService, useValue: jira },
        { provide: EntriesService, useValue: {} },
        {
          provide: AppSettings,
          useValue: {
          jiraMode: () => true,
          roundingEnabled: () => false,
          roundingIncrement: () => 15,
          roundingMode: () => "up",
        },
        },
        { provide: TimeStore, useValue: { refresh: jest.fn() } },
        { provide: HlmDialogService, useValue: dialog },
      ],
    }).compileComponents();
    svc = TestBed.inject(JiraSyncService);
  });

  const openedDialog = (): string =>
    (dialog.open.mock.calls[0][0] as { name: string }).name;

  it("opens the sync dialog for a group whose every entry is synced", async () => {
    await svc.openJiraSyncGroup({
      key: "k",
      description: "Work",
      projectId: null,
      tagIds: [],
      entries: [entry(9, true), entry(10, true)],
      totalSeconds: 3600,
    });
    expect(openedDialog()).toBe("JiraRelogDialog");
  });

  it("opens the sync dialog for a group with mixed sync state", async () => {
    await svc.openJiraSyncGroup({
      key: "k",
      description: "Work",
      projectId: null,
      tagIds: [],
      entries: [entry(9, true), entry(10, false)],
      totalSeconds: 3600,
    });
    expect(openedDialog()).toBe("JiraSyncDialog");
  });
});

describe("JiraSyncService sync.run protocol emits (ticket 08)", () => {
  let jira: {
    addWorklog: jest.Mock;
    updateWorklog: jest.Mock;
    deleteWorklog: jest.Mock;
    patStatus: jest.Mock;
  };
  let entries: {
    markSynced: jest.Mock;
    markGroupSynced: jest.Mock;
    clearSync: jest.Mock;
    clearGroupSync: jest.Mock;
  };
  let store: { refresh: jest.Mock };
  let dialog: { open: jest.Mock };
  let closeQueue: unknown[];
  let svc: JiraSyncService;

  const entry = (id: number, jiraKey: string | null) => ({
    id,
    description: "",
    startedAt: "2026-01-01T09:00:00",
    duration: 1800,
    projectId: null,
    tagIds: [],
    jiraKey,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
    billed: null,
    billedIncrement: null,
    billedMode: null,
  });
  const group = (key: string, id: number, jiraKey: string | null) => ({
    key,
    description: `desc-${key}`,
    projectId: null,
    tagIds: [],
    entries: [entry(id, jiraKey)],
    totalSeconds: 1800,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    mockInvoke.mockResolvedValue(undefined);
    jira = {
      addWorklog: jest.fn().mockResolvedValue({ worklogId: "w", issueId: "i" }),
      updateWorklog: jest.fn().mockResolvedValue(undefined),
      deleteWorklog: jest.fn().mockResolvedValue(undefined),
      patStatus: jest
        .fn()
        .mockResolvedValue({ connected: true, last4: "7890" }),
    };
    entries = {
      markSynced: jest.fn().mockResolvedValue(undefined),
      markGroupSynced: jest.fn().mockResolvedValue(undefined),
      clearSync: jest.fn().mockResolvedValue(undefined),
      clearGroupSync: jest.fn().mockResolvedValue(undefined),
    };
    store = { refresh: jest.fn().mockResolvedValue(undefined) };
    closeQueue = [];
    dialog = {
      open: jest.fn(() => ({ closed$: of(closeQueue.shift() ?? null) })),
    };
    await TestBed.configureTestingModule({
      providers: [
        JiraSyncService,
        { provide: JiraService, useValue: jira },
        { provide: EntriesService, useValue: entries },
        {
          provide: AppSettings,
          useValue: {
            jiraMode: () => true,
            roundingEnabled: () => false,
            roundingIncrement: () => 15,
            roundingMode: () => "up",
          },
        },
        { provide: TimeStore, useValue: store },
        { provide: HlmDialogService, useValue: dialog },
      ],
    }).compileComponents();
    svc = TestBed.inject(JiraSyncService);
  });

  const localCalls = (): Record<string, unknown>[] =>
    mockInvoke.mock.calls
      .filter(([cmd]) => cmd === "protocol_log_local")
      .map(([, payload]) => payload);

  it("syncDayUnits emits one sync.run with the round's counters", async () => {
    jira.addWorklog.mockImplementation((key: string) =>
      key === "PROJ-2"
        ? Promise.reject(new Error("boom"))
        : Promise.resolve({ worklogId: "w", issueId: "i" }),
    );
    await svc.syncDayUnits([
      group("a", 1, "PROJ-1"),
      group("b", 2, "PROJ-2"),
    ]);
    expect(localCalls()).toEqual([
      {
        event: "sync.run",
        key: null,
        entryId: null,
        detail: "1 logged, 1 failed",
      },
    ]);
  });

  it("syncDayUnits emits only the logged counter when nothing failed", async () => {
    await svc.syncDayUnits([group("a", 1, "PROJ-1")]);
    expect(localCalls()).toEqual([
      { event: "sync.run", key: null, entryId: null, detail: "1 logged" },
    ]);
  });

  it("openSync emits sync.run with the entry id on success", async () => {
    closeQueue = [{ issueKey: "acme-1", comment: "c" }];
    await svc.openSync(entry(5, null));
    expect(localCalls()).toEqual([
      {
        event: "sync.run",
        key: "ACME-1", // normalized
        entryId: "5",
        detail: "1 logged",
      },
    ]);
  });

  it("openSync emits sync.run on failure too", async () => {
    jira.addWorklog.mockRejectedValue(new Error("boom"));
    closeQueue = [{ issueKey: "acme-1", comment: "c" }];
    await svc.openSync(entry(5, null));
    expect(localCalls()).toEqual([
      {
        event: "sync.run",
        key: "ACME-1",
        entryId: "5",
        detail: "1 failed",
      },
    ]);
    expect(toast.error).toHaveBeenCalled();
  });

  it("openSyncGroup emits sync.run without an entry id", async () => {
    closeQueue = [{ issueKey: "acme-1", comment: "c" }];
    await svc.openJiraSyncGroup(group("k", 9, null));
    expect(localCalls()).toEqual([
      {
        event: "sync.run",
        key: "ACME-1",
        entryId: null,
        detail: "1 logged",
      },
    ]);
  });
});
