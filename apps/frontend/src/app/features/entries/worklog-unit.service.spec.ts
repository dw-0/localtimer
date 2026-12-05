import { TestBed } from "@angular/core/testing";
import { EntriesService } from "../../../data/entries.service";
import { JiraService } from "../../../data/jira.service";
import { WorklogUnitService } from "./worklog-unit.service";

/**
 * The worklog-unit protocol: the API call, the 404 → re-create recovery and
 * the sync-state write, per action and per sync-state direction — driven
 * through the caller's run so the progress accounting is checked here too.
 */
describe("WorklogUnitService", () => {
  let jira: {
    addWorklog: jest.Mock;
    updateWorklog: jest.Mock;
    deleteWorklog: jest.Mock;
  };
  let entries: {
    markSynced: jest.Mock;
    markGroupSynced: jest.Mock;
    clearSync: jest.Mock;
    clearGroupSync: jest.Mock;
  };
  let svc: WorklogUnitService;

  const sync = {
    issueKey: "PROJ-1",
    worklogId: "wl-old",
    issueId: "iss-old",
    syncedAt: "2026-01-01T10:00:00",
  };
  const groupUnit = {
    key: "PROJ-1",
    startedAt: "2026-01-01T09:00:00",
    billedSeconds: 1800,
    comment: "desc-a",
    ids: [1, 2],
    scope: "group" as const,
  };

  beforeEach(() => {
    jira = {
      addWorklog: jest.fn().mockResolvedValue({
        worklogId: "wl-new",
        issueId: "iss-new",
      }),
      updateWorklog: jest.fn().mockResolvedValue(undefined),
      deleteWorklog: jest.fn().mockResolvedValue(undefined),
    };
    entries = {
      markSynced: jest.fn().mockResolvedValue(undefined),
      markGroupSynced: jest.fn().mockResolvedValue(undefined),
      clearSync: jest.fn().mockResolvedValue(undefined),
      clearGroupSync: jest.fn().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        WorklogUnitService,
        { provide: JiraService, useValue: jira },
        { provide: EntriesService, useValue: entries },
      ],
    });
    svc = TestBed.inject(WorklogUnitService);
  });

  it("create: POSTs the body and writes the sync state to every id of the group", async () => {
    await svc.perform(svc.run(1), { ...groupUnit, action: "create" });
    expect(jira.addWorklog).toHaveBeenCalledWith("PROJ-1", {
      started: expect.any(String),
      timeSpentSeconds: 1800,
      comment: "desc-a",
    });
    expect(entries.markGroupSynced).toHaveBeenCalledWith([1, 2], {
      issueKey: "PROJ-1",
      worklogId: "wl-new",
      issueId: "iss-new",
      syncedAt: expect.any(String),
    });
    expect(entries.markSynced).not.toHaveBeenCalled();
  });

  it("create with scope 'entry': the sync state goes to the one entry only", async () => {
    await svc.perform(svc.run(1), {
      ...groupUnit,
      scope: "entry",
      ids: [7],
      action: "create",
    });
    expect(entries.markSynced).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ issueKey: "PROJ-1" }),
    );
    expect(entries.markGroupSynced).not.toHaveBeenCalled();
  });

  it("update: PUTs on the stored worklog and re-stamps the sync record", async () => {
    await svc.perform(svc.run(1), { ...groupUnit, action: "update", sync });
    expect(jira.updateWorklog).toHaveBeenCalledWith("PROJ-1", "wl-old", {
      started: expect.any(String),
      timeSpentSeconds: 1800,
      comment: "desc-a",
    });
    expect(entries.markGroupSynced).toHaveBeenCalledWith(
      [1, 2],
      expect.objectContaining({ worklogId: "wl-old" }),
    );
  });

  it("update on a worklog deleted out-of-band: re-creates it, still one unit of the run", async () => {
    jira.updateWorklog.mockRejectedValueOnce({
      kind: "worklogNotFound",
      message: "gone",
    });
    const run = svc.run(1);
    await svc.perform(run, { ...groupUnit, action: "update", sync });
    expect(jira.addWorklog).toHaveBeenCalledTimes(1);
    expect(entries.markGroupSynced).toHaveBeenCalledWith(
      [1, 2],
      expect.objectContaining({ worklogId: "wl-new" }),
    );
    expect(svc.jiraBusy()).toEqual({
      running: false,
      done: 0,
      total: 0,
      issueKey: null,
      action: null,
    });
  });

  it("update: a non-404 failure propagates and writes no sync state", async () => {
    jira.updateWorklog.mockRejectedValueOnce({
      kind: "network",
      message: "no",
    });
    await expect(
      svc.perform(svc.run(1), { ...groupUnit, action: "update", sync }),
    ).rejects.toEqual({ kind: "network", message: "no" });
    expect(jira.addWorklog).not.toHaveBeenCalled();
    expect(entries.markGroupSynced).not.toHaveBeenCalled();
  });

  it("delete: removes the worklog and clears the sync state", async () => {
    await svc.perform(svc.run(1), { ...groupUnit, action: "delete", sync });
    expect(jira.deleteWorklog).toHaveBeenCalledWith("PROJ-1", "wl-old");
    expect(entries.clearGroupSync).toHaveBeenCalledWith([1, 2]);
  });

  it("delete: a 404 is only clean when the caller says the remote may be gone", async () => {
    jira.deleteWorklog.mockRejectedValueOnce({
      kind: "worklogNotFound",
      message: "gone",
    });
    await expect(
      svc.perform(svc.run(1), { ...groupUnit, action: "delete", sync }),
    ).rejects.toEqual({ kind: "worklogNotFound", message: "gone" });
    expect(entries.clearGroupSync).not.toHaveBeenCalled();

    jira.deleteWorklog.mockRejectedValueOnce({
      kind: "worklogNotFound",
      message: "gone",
    });
    await svc.perform(svc.run(1), {
      ...groupUnit,
      action: "delete",
      sync,
      goneIsClean: true,
    });
    expect(entries.clearGroupSync).toHaveBeenCalledWith([1, 2]);
  });

  it("clearLocal: forgets the sync locally, no API call and no run to report", async () => {
    await svc.clearLocal([1, 2], "group");
    expect(jira.deleteWorklog).not.toHaveBeenCalled();
    expect(entries.clearGroupSync).toHaveBeenCalledWith([1, 2]);

    await svc.clearLocal([3], "entry");
    expect(entries.clearSync).toHaveBeenCalledWith(3);
    expect(entries.clearGroupSync).toHaveBeenCalledTimes(1);
  });

  it("rejects an empty issue key before any API call", async () => {
    await expect(
      svc.perform(svc.run(1), { ...groupUnit, key: "", action: "create" }),
    ).rejects.toThrow("A valid Jira issue key is required");
    expect(jira.addWorklog).not.toHaveBeenCalled();
    expect(svc.jiraBusy().running).toBe(false);
  });

  it("counts a multi-unit run: progress per unit, idle at the end", async () => {
    const run = svc.run(2);
    const seen: string[] = [];
    await run.unit("PROJ-1", "create", async () => {
      seen.push(svc.jiraBusy().issueKey ?? "");
    });
    expect(svc.jiraBusy()).toMatchObject({ running: true, done: 1, total: 2 });
    await run.unit("PROJ-2", "delete", async () => {});
    expect(svc.jiraBusy()).toEqual({
      running: false,
      done: 0,
      total: 0,
      issueKey: null,
      action: null,
    });
    expect(seen).toEqual(["PROJ-1"]);
  });
});
