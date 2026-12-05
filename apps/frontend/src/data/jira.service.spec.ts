import { TestBed } from "@angular/core/testing";
import { invoke } from "@tauri-apps/api/core";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "./executor";
import {
  ASSIGNED_CACHE_MAX_ROWS,
  IDENTITY_CACHE_TTL_DAYS,
  JIRA_ERROR_KINDS,
  JiraError,
  JiraErrorKind,
  JiraService,
  JiraUser,
  SearchIssue,
  SearchPage,
  assignedSnapshotStatements,
  describeJiraLoadError,
  floorWorklogSeconds,
  identityCacheStatements,
  isJiraError,
} from "./jira.service";

/** The instance the specs resolve: seeded into the settings table, the same
 *  place the service reads it from. */
const DEFAULT_BASE = "https://x/jira";

async function jiraService(base: string | null = DEFAULT_BASE): Promise<{
  service: JiraService;
  exec: NodeSqliteExecutor;
}> {
  const exec = new NodeSqliteExecutor();
  await TestBed.configureTestingModule({
    providers: [{ provide: EXECUTOR, useValue: exec }],
  }).compileComponents();
  if (base !== null) await setJiraSetting(exec, "jiraBase", base);
  return { service: TestBed.inject(JiraService), exec };
}

jest.mock("@tauri-apps/api/core", () => ({
  invoke: jest.fn(),
}));

const mockInvoke = invoke as jest.Mock;

/**
 * Jira mode is the persistence gate (ticket 02); the settings table is the
 * truth the service reads, so the specs set it there.
 */
async function setJiraMode(
  exec: NodeSqliteExecutor,
  enabled: boolean,
): Promise<void> {
  await setJiraSetting(exec, "jiraMode", enabled ? "1" : "0");
}

async function setJiraSetting(
  exec: NodeSqliteExecutor,
  key: string,
  value: string,
): Promise<void> {
  await exec.execute(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [key, value],
  );
}

const USER: JiraUser = {
  name: "jdoe",
  displayName: "Doe, Jane",
  email: "jane.doe@example.com",
  timeZone: "Europe/Berlin",
  avatarUrl: "https://jira.example.com/secure/useravatar?size=x48&id=1",
};

function jiraError(kind: JiraErrorKind): JiraError {
  return { kind, message: `${kind} message` };
}

describe("JiraService (command mapping)", () => {
  let service: JiraService;

  beforeEach(async () => {
    mockInvoke.mockReset();
    service = (await jiraService()).service;
  });

  it("patStatus wraps jira_pat_status", async () => {
    mockInvoke.mockResolvedValue({ connected: true, last4: "7890" });
    await expect(service.patStatus()).resolves.toEqual({
      connected: true,
      last4: "7890",
    });
    expect(mockInvoke).toHaveBeenCalledWith("jira_pat_status");
  });

  it("testConnection wraps jira_test_connection with the resolved base", async () => {
    mockInvoke.mockResolvedValue(USER);
    await expect(service.testConnection()).resolves.toEqual(USER);
    expect(mockInvoke).toHaveBeenCalledWith("jira_test_connection", {
      base: "https://x/jira",
    });
  });

  it("validateIssue wraps jira_validate_issue with base and key", async () => {
    mockInvoke.mockResolvedValue({
      key: "TPROJ-6023",
      summary: "Rollout",
      issueType: "Task",
      status: "To Do",
    });
    await expect(service.validateIssue("TPROJ-6023")).resolves.toEqual({
      key: "TPROJ-6023",
      summary: "Rollout",
      issueType: "Task",
      status: "To Do",
    });
    expect(mockInvoke).toHaveBeenCalledWith("jira_validate_issue", {
      base: "https://x/jira",
      key: "TPROJ-6023",
    });
  });

  it("searchIssues wraps jira_search_issues with base, startAt, and maxResults", async () => {
    const issue: SearchIssue = {
      key: "TPROJ-6023",
      summary: "Scan migration rollout",
      status: "To Do",
      created: "2026-02-10T08:00:00.000+0100",
      updated: "2026-02-10T09:00:00.000+0100",
      issueType: "Task",
      projectKey: "TPROJ",
      projectName: "Timer Project",
    };
    const page: SearchPage = {
      total: 2,
      startAt: 0,
      maxResults: 100,
      issues: [issue],
    };
    mockInvoke.mockResolvedValue(page);
    await expect(service.searchIssues(0, 100)).resolves.toEqual(page);
    expect(mockInvoke).toHaveBeenCalledWith("jira_search_issues", {
      base: "https://x/jira",
      startAt: 0,
      maxResults: 100,
    });
  });

  it("searchIssues resolves a zero page for an empty result", async () => {
    const empty: SearchPage = {
      total: 0,
      startAt: 0,
      maxResults: 100,
      issues: [],
    };
    mockInvoke.mockResolvedValue(empty);
    await expect(service.searchIssues(0, 100)).resolves.toEqual(empty);
  });

  it("searchIssues rethrows the structured Jira error (e.g. PAT 401)", async () => {
    const err = jiraError("invalidPat");
    mockInvoke.mockRejectedValue(err);
    await expect(service.searchIssues(0, 100)).rejects.toEqual(err);
  });

  it("addWorklog wraps jira_add_worklog with base, key, and the worklog fields", async () => {
    mockInvoke.mockResolvedValue({ worklogId: "wl-987", issueId: "10450" });
    await expect(
      service.addWorklog("TPROJ-6023", {
        started: "2026-11-12T09:30:00.000+0100",
        timeSpentSeconds: 5400,
        comment: "Scan migration rollout",
      }),
    ).resolves.toEqual({ worklogId: "wl-987", issueId: "10450" });
    expect(mockInvoke).toHaveBeenCalledWith("jira_add_worklog", {
      base: "https://x/jira",
      key: "TPROJ-6023",
      started: "2026-11-12T09:30:00.000+0100",
      timeSpentSeconds: 5400,
      comment: "Scan migration rollout",
    });
  });

  it("addWorklog rethrows the structured Jira error (e.g. issue 404)", async () => {
    const err = jiraError("issueNotFound");
    mockInvoke.mockRejectedValue(err);
    await expect(
      service.addWorklog("TPROJ-9999", {
        started: "2026-11-12T09:30:00.000+0100",
        timeSpentSeconds: 60,
        comment: "",
      }),
    ).rejects.toEqual(err);
  });

  it("addWorklog floors a sub-minute duration to one minute", async () => {
    mockInvoke.mockResolvedValue({ worklogId: "wl-1", issueId: "1" });
    await service.addWorklog("TPROJ-6023", {
      started: "2026-11-12T09:30:00.000+0100",
      timeSpentSeconds: 1,
      comment: "",
    });
    expect(mockInvoke).toHaveBeenCalledWith("jira_add_worklog", {
      base: "https://x/jira",
      key: "TPROJ-6023",
      started: "2026-11-12T09:30:00.000+0100",
      timeSpentSeconds: 60,
      comment: "",
    });
  });

  it("updateWorklog floors a sub-minute duration to one minute", async () => {
    mockInvoke.mockResolvedValue(undefined);
    await service.updateWorklog("TPROJ-6023", "wl-1", {
      started: "2026-11-12T09:30:00.000+0100",
      timeSpentSeconds: 45,
      comment: "",
    });
    expect(mockInvoke).toHaveBeenCalledWith("jira_update_worklog", {
      base: "https://x/jira",
      key: "TPROJ-6023",
      worklogId: "wl-1",
      started: "2026-11-12T09:30:00.000+0100",
      timeSpentSeconds: 60,
      comment: "",
    });
  });

  it("floorWorklogSeconds leaves whole-minute durations unchanged", () => {
    expect(floorWorklogSeconds(1)).toBe(60);
    expect(floorWorklogSeconds(59)).toBe(60);
    expect(floorWorklogSeconds(60)).toBe(60);
    expect(floorWorklogSeconds(5400)).toBe(5400);
  });

  it("deleteWorklog wraps jira_delete_worklog with base, key, and worklog id", async () => {
    mockInvoke.mockResolvedValue(undefined);
    await service.deleteWorklog("TPROJ-6023", "wl-987");
    expect(mockInvoke).toHaveBeenCalledWith("jira_delete_worklog", {
      base: "https://x/jira",
      key: "TPROJ-6023",
      worklogId: "wl-987",
    });
  });

  it("updateWorklog wraps jira_update_worklog with base, key, worklog id, and the worklog fields", async () => {
    mockInvoke.mockResolvedValue(undefined);
    await service.updateWorklog("TPROJ-6023", "wl-987", {
      started: "2026-11-12T09:30:00.000+0100",
      timeSpentSeconds: 7200,
      comment: "Updated duration",
    });
    expect(mockInvoke).toHaveBeenCalledWith("jira_update_worklog", {
      base: "https://x/jira",
      key: "TPROJ-6023",
      worklogId: "wl-987",
      started: "2026-11-12T09:30:00.000+0100",
      timeSpentSeconds: 7200,
      comment: "Updated duration",
    });
  });

  it("updateWorklog rethrows the structured Jira error (e.g. worklog 404)", async () => {
    const err = jiraError("worklogNotFound");
    mockInvoke.mockRejectedValue(err);
    await expect(
      service.updateWorklog("TPROJ-6023", "wl-gone", {
        started: "2026-11-12T09:30:00.000+0100",
        timeSpentSeconds: 60,
        comment: "",
      }),
    ).rejects.toEqual(err);
  });

  it("deleteWorklog rethrows the structured Jira error (e.g. worklog 404)", async () => {
    const err = jiraError("worklogNotFound");
    mockInvoke.mockRejectedValue(err);
    await expect(
      service.deleteWorklog("TPROJ-6023", "wl-gone"),
    ).rejects.toEqual(err);
  });

  it("getAvatar wraps jira_get_avatar and passes through the data URL", async () => {
    const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
    mockInvoke.mockResolvedValue(dataUrl);
    await expect(service.getAvatar()).resolves.toBe(dataUrl);
    expect(mockInvoke).toHaveBeenCalledWith("jira_get_avatar", {
      base: "https://x/jira",
    });
  });

  it("getAvatar passes through null (no avatar on the profile)", async () => {
    mockInvoke.mockResolvedValue(null);
    await expect(service.getAvatar()).resolves.toBeNull();
  });

  it("getAvatar rethrows the structured Jira error", async () => {
    const err: JiraError = {
      kind: "invalidPat",
      message: "Invalid or expired PAT",
    };
    mockInvoke.mockRejectedValue(err);
    await expect(service.getAvatar()).rejects.toEqual(err);
  });

  it("disconnect removes the keychain PAT", async () => {
    mockInvoke.mockResolvedValue(undefined);
    await service.disconnect();
    expect(mockInvoke).toHaveBeenCalledWith("jira_delete_pat");
  });
});

describe("JiraService (connect orchestration)", () => {
  let service: JiraService;

  beforeEach(async () => {
    mockInvoke.mockReset();
    service = (await jiraService()).service;
  });

  it("stores the PAT, tests it, and keeps it on success", async () => {
    mockInvoke
      .mockResolvedValueOnce(undefined) // jira_save_pat
      .mockResolvedValueOnce(USER); // jira_test_connection
    await expect(service.connect("pat-1234")).resolves.toEqual(USER);
    expect(mockInvoke).toHaveBeenNthCalledWith(1, "jira_save_pat", {
      pat: "pat-1234",
    });
    expect(mockInvoke).toHaveBeenNthCalledWith(2, "jira_test_connection", {
      base: "https://x/jira",
    });
    expect(mockInvoke).toHaveBeenCalledTimes(2); // no delete on success
  });

  it("removes the PAT again when the test fails, and rethrows the error", async () => {
    const err = jiraError("invalidPat");
    mockInvoke
      .mockResolvedValueOnce(undefined) // jira_save_pat
      .mockRejectedValueOnce(err) // jira_test_connection
      .mockResolvedValueOnce(undefined); // jira_delete_pat (cleanup)
    await expect(service.connect("wrong")).rejects.toEqual(err);
    expect(mockInvoke).toHaveBeenNthCalledWith(3, "jira_delete_pat");
    expect(mockInvoke).toHaveBeenCalledTimes(3);
  });

  it("does not test when storing the PAT fails", async () => {
    const err = new Error("keychain save failed");
    mockInvoke.mockRejectedValueOnce(err); // jira_save_pat
    await expect(service.connect("pat")).rejects.toEqual(err);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it("rethrows the test error even if the cleanup delete fails", async () => {
    const testErr = jiraError("forbidden");
    mockInvoke
      .mockResolvedValueOnce(undefined) // jira_save_pat
      .mockRejectedValueOnce(testErr) // jira_test_connection
      .mockRejectedValueOnce(new Error("keychain delete failed")); // cleanup
    await expect(service.connect("pat")).rejects.toEqual(testErr);
  });
});

/**
 * The instance base is part of the module's own knowledge: callers pass the
 * key/payload only, the service resolves the persisted `jiraBase` setting.
 */
describe("JiraService instance base", () => {
  it("reads the persisted jiraBase setting, not a caller argument", async () => {
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue(undefined);
    const { service, exec } = await jiraService("https://other.atlassian.net");
    await service.testConnection();
    expect(mockInvoke).toHaveBeenCalledWith("jira_test_connection", {
      base: "https://other.atlassian.net",
    });
    await setJiraSetting(exec, "jiraBase", "https://moved.atlassian.net");
    await service.testConnection();
    expect(mockInvoke).toHaveBeenLastCalledWith("jira_test_connection", {
      base: "https://moved.atlassian.net",
    });
  });

  it("no configured base fires no Jira command", async () => {
    mockInvoke.mockReset();
    const { service } = await jiraService(null);
    await expect(service.testConnection()).rejects.toMatchObject({
      kind: "badBase",
      message: "Base URL must start with https://",
    });
    await expect(service.validateIssue("TPROJ-6023")).rejects.toMatchObject({
      kind: "badBase",
      message: "Base URL must start with https://",
    });
    await expect(
      service.addWorklog("TPROJ-6023", {
        started: "2026-11-12T09:30:00.000+0100",
        timeSpentSeconds: 60,
        comment: "",
      }),
    ).rejects.toMatchObject({ kind: "badBase" });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("a whitespace-only base counts as no base", async () => {
    mockInvoke.mockReset();
    const { service } = await jiraService("   ");
    await expect(service.searchIssues(0, 100)).rejects.toMatchObject({
      kind: "badBase",
    });
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});

describe("isJiraError", () => {
  it.each<JiraErrorKind>(JIRA_ERROR_KINDS)("accepts the %s kind", (kind) => {
    expect(isJiraError(jiraError(kind))).toBe(true);
  });

  it("rejects strings, null, and unknown shapes", () => {
    expect(isJiraError("No connection")).toBe(false);
    expect(isJiraError(null)).toBe(false);
    expect(isJiraError(undefined)).toBe(false);
    expect(isJiraError({ kind: "bogus", message: "x" })).toBe(false);
    expect(isJiraError(new Error("keychain save failed"))).toBe(false);
  });
});

describe("describeJiraLoadError", () => {
  it("prefers the token-free message of a structured Jira error", () => {
    expect(
      describeJiraLoadError({
        kind: "invalidPat",
        message: "Invalid or expired PAT",
      }),
    ).toBe("Invalid or expired PAT");
  });

  it("keeps raw rejection text visible (stale binary, DB errors)", () => {
    expect(describeJiraLoadError("Command jira_search_issues not found")).toBe(
      "Command jira_search_issues not found",
    );
    expect(
      describeJiraLoadError(new Error("no such table: jira_assigned_issues")),
    ).toBe("no such table: jira_assigned_issues");
  });

  it("falls back to the message property or a JSON dump", () => {
    expect(describeJiraLoadError({ message: "boom" })).toBe("boom");
    expect(describeJiraLoadError({ code: 42 })).toBe('{"code":42}');
    expect(describeJiraLoadError(undefined)).toBe("undefined");
  });
});

describe("JiraService issueValidation (ticket 05)", () => {
  let service: JiraService;
  let exec: NodeSqliteExecutor;

  beforeEach(async () => {
    mockInvoke.mockReset();
    ({ service, exec } = await jiraService());
  });

  const connected = (res: unknown) =>
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "jira_pat_status"
        ? Promise.resolve({ connected: true, last4: "7890" })
        : Promise.resolve(res),
    );

  it("is silent (null) for an empty key", async () => {
    await expect(service.issueValidation("")).resolves.toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("is silent (null) for an invalid key", async () => {
    await expect(service.issueValidation("not a key")).resolves.toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("is silent (null) when no PAT is connected", async () => {
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "jira_pat_status"
        ? Promise.resolve({ connected: false, last4: null })
        : Promise.resolve(),
    );
    await expect(service.issueValidation("TPROJ-1")).resolves.toBeNull();
  });

  it("resolves the ticket's summary and status", async () => {
    connected({
      key: "TPROJ-1234",
      summary: "Login kaputt",
      issueType: "Bug",
      status: "In Progress",
    });
    await expect(service.issueValidation("tproj-1234")).resolves.toEqual({
      state: "ok",
      summary: "Login kaputt",
      status: "In Progress",
    });
  });

  it("maps issueNotFound to notfound", async () => {
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "jira_pat_status"
        ? Promise.resolve({ connected: true, last4: "7890" })
        : Promise.reject(jiraError("issueNotFound")),
    );
    await expect(service.issueValidation("TPROJ-9")).resolves.toEqual({
      state: "notfound",
    });
  });

  it("maps any other failure to error", async () => {
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "jira_pat_status"
        ? Promise.resolve({ connected: true, last4: "7890" })
        : Promise.reject(jiraError("network")),
    );
    await expect(service.issueValidation("TPROJ-9")).resolves.toEqual({
      state: "error",
    });
  });

  it("persists the resolved identity on success (jira_issues upsert)", async () => {
    await setJiraMode(exec, true); // the persistence gate requires Jira mode
    connected({
      key: "TPROJ-1234",
      summary: "Login kaputt",
      issueType: "Bug",
      status: "In Progress",
    });
    await service.issueValidation("tproj-1234");
    await new Promise((r) => setTimeout(r, 0)); // the upsert is fire-and-forget
    const rows = await exec.select<{
      issue_key: string;
      summary: string;
      status: string;
    }>(
      "SELECT issue_key, summary, status FROM jira_issues WHERE issue_key = ?",
      ["TPROJ-1234"],
    );
    expect(rows).toEqual([
      {
        issue_key: "TPROJ-1234",
        summary: "Login kaputt",
        status: "In Progress",
      },
    ]);
  });

  it("cachedIssue returns the persisted identity for a known key", async () => {
    await setJiraMode(exec, true); // the persistence gate requires Jira mode
    await exec.execute(
      "INSERT INTO jira_issues (issue_key, summary, status, fetched_at) VALUES (?, ?, ?, ?)",
      ["TPROJ-7", "Cached summary", "Done", "2026-01-01T00:00:00.000Z"],
    );
    await expect(service.cachedIssue("tproj-7")).resolves.toEqual({
      state: "ok",
      summary: "Cached summary",
      status: "Done",
    });
  });

  it("cachedIssue returns null for an unknown or empty key", async () => {
    await expect(service.cachedIssue("TPROJ-404")).resolves.toBeNull();
    await expect(service.cachedIssue("")).resolves.toBeNull();
  });
});

describe("JiraService assigned issues (ticket 02)", () => {
  let service: JiraService;
  let exec: NodeSqliteExecutor;

  beforeEach(async () => {
    mockInvoke.mockReset();
    ({ service, exec } = await jiraService());
  });

  const seed = (key: string, updated: string | null, assigned = 1) =>
    exec.execute(
      "INSERT INTO jira_assigned_issues (issue_key, summary, status, project_key, updated, fetched_at, assigned) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [
        key,
        `Summary ${key}`,
        "To Do",
        null,
        updated,
        "2026-01-01T00:00:00.000Z",
        assigned,
      ],
    );

  const issue = (key: string, updated: string | null): SearchIssue => ({
    key,
    summary: `Fresh ${key}`,
    status: "Done",
    created: null,
    updated,
    issueType: null,
    projectKey: "TPROJ",
    projectName: null,
  });

  it("a complete fetch upserts the seen keys and clears the absent ones", async () => {
    await setJiraMode(exec, true);
    await seed("TPROJ-1", "2026-01-01T00:00:00.000Z");
    await seed("TPROJ-2", "2026-01-02T00:00:00.000Z");
    await seed("TPROJ-3", "2026-01-03T00:00:00.000Z");
    mockInvoke.mockResolvedValue({
      total: 2,
      startAt: 0,
      maxResults: 100,
      issues: [
        issue("TPROJ-1", "2026-02-01T00:00:00.000Z"),
        issue("TPROJ-2", "2026-02-02T00:00:00.000Z"),
      ],
    });
    await service.refreshAssignedIssues();
    const rows = await exec.select<{
      issue_key: string;
      assigned: number;
      summary: string;
      status: string;
      updated: string | null;
    }>(
      "SELECT issue_key, assigned, summary, status, updated FROM jira_assigned_issues ORDER BY issue_key",
    );
    expect(rows).toEqual([
      {
        issue_key: "TPROJ-1",
        assigned: 1,
        summary: "Fresh TPROJ-1",
        status: "Done",
        updated: "2026-02-01T00:00:00.000Z",
      },
      {
        issue_key: "TPROJ-2",
        assigned: 1,
        summary: "Fresh TPROJ-2",
        status: "Done",
        updated: "2026-02-02T00:00:00.000Z",
      },
      // no longer assigned: flag cleared; the row stays (the size cap only
      // evicts once the table holds more than ASSIGNED_CACHE_MAX_ROWS rows)
      {
        issue_key: "TPROJ-3",
        assigned: 0,
        summary: "Summary TPROJ-3",
        status: "To Do",
        updated: "2026-01-03T00:00:00.000Z",
      },
    ]);
  });

  it("a partial fetch (fetched < total) never touches the absent keys", async () => {
    await setJiraMode(exec, true);
    await seed("TPROJ-1", "2026-01-01T00:00:00.000Z");
    await seed("TPROJ-2", "2026-01-02T00:00:00.000Z");
    // The writer's partial branch (defensive: Jira drifts mid-fetch) — the
    // refresh loop itself always pages to the total.
    await exec.transaction(
      assignedSnapshotStatements(
        [issue("TPROJ-1", "2026-02-01T00:00:00.000Z")],
        false,
        "2026-02-01T00:00:00.000Z",
      ),
    );
    const rows = await exec.select<{ issue_key: string; assigned: number }>(
      "SELECT issue_key, assigned FROM jira_assigned_issues ORDER BY issue_key",
    );
    expect(rows).toEqual([
      { issue_key: "TPROJ-1", assigned: 1 },
      { issue_key: "TPROJ-2", assigned: 1 }, // untouched, not evicted
    ]);
  });

  it("a complete but empty fetch clears every key (nothing assigned anymore)", async () => {
    await setJiraMode(exec, true);
    await seed("TPROJ-1", "2026-01-01T00:00:00.000Z");
    await seed("TPROJ-2", "2026-01-02T00:00:00.000Z");
    mockInvoke.mockResolvedValue({
      total: 0,
      startAt: 0,
      maxResults: 100,
      issues: [],
    });
    await expect(service.refreshAssignedIssues()).resolves.toEqual([]);
    expect(mockInvoke).toHaveBeenCalledTimes(1); // no second page for an empty result
    const rows = await exec.select<{ issue_key: string; assigned: number }>(
      "SELECT issue_key, assigned FROM jira_assigned_issues ORDER BY issue_key",
    );
    expect(rows).toEqual([
      { issue_key: "TPROJ-1", assigned: 0 },
      { issue_key: "TPROJ-2", assigned: 0 },
    ]);
  });

  it("fetches every page until the total is covered", async () => {
    await setJiraMode(exec, true);
    const all = Array.from({ length: 150 }, (_, i) =>
      issue(`TPROJ-${i + 1}`, "2026-01-01T00:00:00.000Z"),
    );
    const pages: SearchPage[] = [
      { total: 150, startAt: 0, maxResults: 100, issues: all.slice(0, 100) },
      { total: 150, startAt: 100, maxResults: 100, issues: all.slice(100) },
    ];
    let i = 0;
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "jira_search_issues"
        ? Promise.resolve(pages[i++])
        : Promise.resolve(undefined),
    );
    await expect(service.refreshAssignedIssues()).resolves.toEqual(all);
    expect(mockInvoke).toHaveBeenNthCalledWith(1, "jira_search_issues", {
      base: "https://x/jira",
      startAt: 0,
      maxResults: 100,
    });
    expect(mockInvoke).toHaveBeenNthCalledWith(2, "jira_search_issues", {
      base: "https://x/jira",
      startAt: 100,
      maxResults: 100,
    });
    const count = await exec.select<{ n: number }>(
      "SELECT COUNT(*) AS n FROM jira_assigned_issues WHERE assigned = 1",
    );
    expect(count[0].n).toBe(150);
  });

  it("loadAssignedIssues: assigned only, updated DESC, top 5 by default", async () => {
    await setJiraMode(exec, true);
    for (let n = 1; n <= 6; n++) {
      await seed(`TPROJ-${n}`, `2026-01-0${n}T00:00:00.000Z`);
    }
    await seed("TPROJ-0", "2026-01-10T00:00:00.000Z", 0); // not assigned: invisible
    const rows = await service.loadAssignedIssues();
    expect(rows.map((r) => r.issueKey)).toEqual([
      "TPROJ-6",
      "TPROJ-5",
      "TPROJ-4",
      "TPROJ-3",
      "TPROJ-2",
    ]);
    expect(rows[0]).toEqual({
      issueKey: "TPROJ-6",
      summary: "Summary TPROJ-6",
      status: "To Do",
      projectKey: null,
      updated: "2026-01-06T00:00:00.000Z",
      fetchedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  it("gate: mode off — no read, no write, the data stays put", async () => {
    await setJiraMode(exec, false);
    await seed("TPROJ-1", "2026-01-01T00:00:00.000Z");
    expect(await service.loadAssignedIssues()).toEqual([]);
    expect(await service.refreshAssignedIssues()).toEqual([]);
    expect(mockInvoke).not.toHaveBeenCalled(); // no Jira round-trip
    const rows = await exec.select<{ assigned: number }>(
      "SELECT assigned FROM jira_assigned_issues WHERE issue_key = 'TPROJ-1'",
    );
    expect(rows).toEqual([{ assigned: 1 }]); // not cleared, not evicted
    await expect(service.cachedIssue("TPROJ-1")).resolves.toBeNull(); // reads gated too
  });

  it("gate: issueValidation does not write jira_issues when mode is off", async () => {
    await setJiraMode(exec, false);
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "jira_pat_status"
        ? Promise.resolve({ connected: true, last4: "7890" })
        : Promise.resolve({
            key: "TPROJ-9",
            summary: "S",
            issueType: null,
            status: "To Do",
          }),
    );
    await expect(service.issueValidation("TPROJ-9")).resolves.toEqual({
      state: "ok",
      summary: "S",
      status: "To Do",
    });
    await new Promise((r) => setTimeout(r, 0)); // the (gated) write is fire-and-forget
    const rows = await exec.select<unknown>(
      "SELECT issue_key FROM jira_issues",
    );
    expect(rows).toEqual([]);
  });

  it("stale-while-revalidate: the cache resolves first, the fresh fetch in parallel", async () => {
    await setJiraMode(exec, true);
    await seed("TPROJ-1", "2026-01-01T00:00:00.000Z");
    let resolveFetch!: (page: SearchPage) => void;
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "jira_search_issues"
        ? new Promise<SearchPage>((res) => {
            resolveFetch = res;
          })
        : Promise.resolve(undefined),
    );
    const swr = service.swrAssignedIssues();
    // stale: the cached head-list, available while the fetch is still in flight
    const stale = await swr.stale;
    expect(stale).toEqual([
      {
        issueKey: "TPROJ-1",
        summary: "Summary TPROJ-1",
        status: "To Do",
        projectKey: null,
        updated: "2026-01-01T00:00:00.000Z",
        fetchedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    await expect(
      Promise.race([swr.revalidate, Promise.resolve("pending")]),
    ).resolves.toBe("pending");
    const fresh = issue("TPROJ-1", "2026-02-01T00:00:00.000Z");
    resolveFetch({ total: 1, startAt: 0, maxResults: 100, issues: [fresh] });
    await expect(swr.revalidate).resolves.toEqual([fresh]);
    expect(await service.loadAssignedIssues()).toEqual([
      {
        issueKey: "TPROJ-1",
        summary: "Fresh TPROJ-1",
        status: "Done",
        projectKey: "TPROJ",
        updated: "2026-02-01T00:00:00.000Z",
        fetchedAt: expect.any(String),
      },
    ]);
  });

  it("stale-while-revalidate: a failed fetch leaves the cache standing", async () => {
    await setJiraMode(exec, true);
    await seed("TPROJ-1", "2026-01-01T00:00:00.000Z");
    mockInvoke.mockRejectedValue(jiraError("network"));
    const swr = service.swrAssignedIssues();
    await expect(swr.stale).resolves.toEqual([
      {
        issueKey: "TPROJ-1",
        summary: "Summary TPROJ-1",
        status: "To Do",
        projectKey: null,
        updated: "2026-01-01T00:00:00.000Z",
        fetchedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    await expect(swr.revalidate).rejects.toEqual(jiraError("network"));
    const rows = await service.loadAssignedIssues(); // offline: cache intact
    expect(rows.map((r) => r.issueKey)).toEqual(["TPROJ-1"]);
  });
});

describe("JiraService cache bounds (ticket 02)", () => {
  let service: JiraService;
  let exec: NodeSqliteExecutor;

  beforeEach(async () => {
    mockInvoke.mockReset();
    ({ service, exec } = await jiraService());
  });

  it("caps jira_assigned_issues at ASSIGNED_CACHE_MAX_ROWS, keeping the newest", async () => {
    await setJiraMode(exec, true);
    const now = Date.now();
    // 501 rows: equal fetched_at, strictly increasing updated — the cap
    // (ORDER BY fetched_at DESC, updated DESC) evicts exactly the oldest row.
    for (let i = 0; i <= ASSIGNED_CACHE_MAX_ROWS; i++) {
      await exec.execute(
        "INSERT INTO jira_assigned_issues (issue_key, summary, status, project_key, updated, fetched_at, assigned) VALUES (?, ?, ?, ?, ?, ?, 1)",
        [
          `X-${i}`,
          `S${i}`,
          "To Do",
          null,
          new Date(
            now - (ASSIGNED_CACHE_MAX_ROWS + 1 - i) * 60_000,
          ).toISOString(),
          "2026-01-01T00:00:00.000Z",
        ],
      );
    }
    // A complete-but-empty refresh: no upsert, but the cap still applies.
    await exec.transaction(
      assignedSnapshotStatements([], true, "2026-03-01T00:00:00.000Z"),
    );
    const count = await exec.select<{ n: number }>(
      "SELECT COUNT(*) AS n FROM jira_assigned_issues",
    );
    expect(count[0].n).toBe(ASSIGNED_CACHE_MAX_ROWS);
    const oldest = await exec.select<{ issue_key: string }>(
      "SELECT issue_key FROM jira_assigned_issues WHERE issue_key = 'X-0'",
    );
    expect(oldest).toEqual([]); // oldest-updated row evicted
    const newest = await exec.select<{ issue_key: string }>(
      "SELECT issue_key FROM jira_assigned_issues WHERE issue_key = ?",
      [`X-${ASSIGNED_CACHE_MAX_ROWS}`],
    );
    expect(newest).toEqual([{ issue_key: `X-${ASSIGNED_CACHE_MAX_ROWS}` }]);
  });

  it("the assigned writer always appends the cap DELETE (complete and partial)", () => {
    for (const complete of [true, false]) {
      const statements = assignedSnapshotStatements(
        [
          {
            key: "X-1",
            summary: "S",
            status: "To Do",
            created: null,
            updated: null,
            issueType: null,
            projectKey: "X",
            projectName: null,
          },
        ],
        complete,
        "2026-03-01T00:00:00.000Z",
      );
      const last = statements[statements.length - 1];
      expect(last.sql).toContain("DELETE FROM jira_assigned_issues");
      expect(last.params).toEqual([ASSIGNED_CACHE_MAX_ROWS]);
    }
  });

  it("evicts jira_issues rows older than IDENTITY_CACHE_TTL_DAYS on an identity write", async () => {
    await setJiraMode(exec, true);
    const now = Date.now();
    const day = 86_400_000;
    await exec.execute(
      "INSERT INTO jira_issues (issue_key, summary, status, fetched_at) VALUES ('OLD-1', 'old', 'Done', ?)",
      [new Date(now - (IDENTITY_CACHE_TTL_DAYS + 5) * day).toISOString()],
    );
    await exec.execute(
      "INSERT INTO jira_issues (issue_key, summary, status, fetched_at) VALUES ('RECENT-1', 'recent', 'Done', ?)",
      [new Date(now - 10 * day).toISOString()],
    );
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "jira_pat_status"
        ? Promise.resolve({ connected: true, last4: "abcd" })
        : Promise.resolve({
            key: "FRESH-1",
            summary: "Fresh",
            issueType: "Story",
            status: "Done",
          }),
    );
    await service.issueValidation("fresh-1");
    await new Promise((r) => setTimeout(r, 0)); // the write is fire-and-forget
    const keys = await exec.select<{ issue_key: string }>(
      "SELECT issue_key FROM jira_issues ORDER BY issue_key",
    );
    // OLD-1 (95 days old) evicted, RECENT-1 (10 days) kept, FRESH-1 upserted.
    expect(keys.map((r) => r.issue_key)).toEqual(["FRESH-1", "RECENT-1"]);
  });

  it("identityCacheStatements pairs the upsert with a TTL DELETE in one batch", () => {
    const statements = identityCacheStatements(
      "K-1",
      "sum",
      "Done",
      "2026-03-01T00:00:00.000Z",
      "2025-12-01T00:00:00.000Z",
    );
    expect(statements).toHaveLength(2);
    expect(statements[0].sql).toContain("INSERT INTO jira_issues");
    expect(statements[0].params).toEqual([
      "K-1",
      "sum",
      "Done",
      "2026-03-01T00:00:00.000Z",
    ]);
    expect(statements[1].sql).toContain(
      "DELETE FROM jira_issues WHERE fetched_at < ?",
    );
    expect(statements[1].params).toEqual(["2025-12-01T00:00:00.000Z"]);
  });
});
