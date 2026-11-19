import { TestBed } from "@angular/core/testing";
import { invoke } from "@tauri-apps/api/core";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "./executor";
import {
  JiraError,
  JiraErrorKind,
  JiraService,
  JiraUser,
  SearchIssue,
  SearchPage,
  floorWorklogSeconds,
  isJiraError,
} from "./jira.service";

async function jiraService(): Promise<{
  service: JiraService;
  exec: NodeSqliteExecutor;
}> {
  const exec = new NodeSqliteExecutor();
  await TestBed.configureTestingModule({
    providers: [{ provide: EXECUTOR, useValue: exec }],
  }).compileComponents();
  return { service: TestBed.inject(JiraService), exec };
}

jest.mock("@tauri-apps/api/core", () => ({
  invoke: jest.fn(),
}));

const mockInvoke = invoke as jest.Mock;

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

  it("testConnection wraps jira_test_connection with the base", async () => {
    mockInvoke.mockResolvedValue(USER);
    const base = "https://jira.example.com";
    await expect(service.testConnection(base)).resolves.toEqual(USER);
    expect(mockInvoke).toHaveBeenCalledWith("jira_test_connection", { base });
  });

  it("validateIssue wraps jira_validate_issue with base and key", async () => {
    mockInvoke.mockResolvedValue({
      key: "TPROJ-6023",
      summary: "Rollout",
      issueType: "Task",
      status: "To Do",
    });
    await expect(
      service.validateIssue("https://x/jira", "TPROJ-6023"),
    ).resolves.toEqual({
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
    await expect(
      service.searchIssues("https://x/jira", 0, 100),
    ).resolves.toEqual(page);
    expect(mockInvoke).toHaveBeenCalledWith("jira_search_issues", {
      base: "https://x/jira",
      startAt: 0,
      maxResults: 100,
    });
  });

  it("searchIssues resolves a zero page for an empty result", async () => {
    const empty: SearchPage = { total: 0, startAt: 0, maxResults: 100, issues: [] };
    mockInvoke.mockResolvedValue(empty);
    await expect(service.searchIssues("https://x/jira", 0, 100)).resolves.toEqual(
      empty,
    );
  });

  it("searchIssues rethrows the structured Jira error (e.g. PAT 401)", async () => {
    const err = jiraError("invalidPat");
    mockInvoke.mockRejectedValue(err);
    await expect(
      service.searchIssues("https://x/jira", 0, 100),
    ).rejects.toEqual(err);
  });

  it("addWorklog wraps jira_add_worklog with base, key, and the worklog fields", async () => {
    mockInvoke.mockResolvedValue({ worklogId: "wl-987", issueId: "10450" });
    await expect(
      service.addWorklog("https://x/jira", "TPROJ-6023", {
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
      service.addWorklog("https://x/jira", "TPROJ-9999", {
        started: "2026-11-12T09:30:00.000+0100",
        timeSpentSeconds: 60,
        comment: "",
      }),
    ).rejects.toEqual(err);
  });

  it("addWorklog floors a sub-minute duration to one minute", async () => {
    mockInvoke.mockResolvedValue({ worklogId: "wl-1", issueId: "1" });
    await service.addWorklog("https://x/jira", "TPROJ-6023", {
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
    await service.updateWorklog("https://x/jira", "TPROJ-6023", "wl-1", {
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
    await service.deleteWorklog("https://x/jira", "TPROJ-6023", "wl-987");
    expect(mockInvoke).toHaveBeenCalledWith("jira_delete_worklog", {
      base: "https://x/jira",
      key: "TPROJ-6023",
      worklogId: "wl-987",
    });
  });

  it("updateWorklog wraps jira_update_worklog with base, key, worklog id, and the worklog fields", async () => {
    mockInvoke.mockResolvedValue(undefined);
    await service.updateWorklog("https://x/jira", "TPROJ-6023", "wl-987", {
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
      service.updateWorklog("https://x/jira", "TPROJ-6023", "wl-gone", {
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
      service.deleteWorklog("https://x/jira", "TPROJ-6023", "wl-gone"),
    ).rejects.toEqual(err);
  });

  it("getAvatar wraps jira_get_avatar and passes through the data URL", async () => {
    const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
    mockInvoke.mockResolvedValue(dataUrl);
    const base = "https://jira.example.com";
    await expect(service.getAvatar(base)).resolves.toBe(dataUrl);
    expect(mockInvoke).toHaveBeenCalledWith("jira_get_avatar", { base });
  });

  it("getAvatar passes through null (no avatar on the profile)", async () => {
    mockInvoke.mockResolvedValue(null);
    await expect(service.getAvatar("https://x/jira")).resolves.toBeNull();
  });

  it("getAvatar rethrows the structured Jira error", async () => {
    const err: JiraError = {
      kind: "invalidPat",
      message: "Invalid or expired PAT",
    };
    mockInvoke.mockRejectedValue(err);
    await expect(service.getAvatar("https://x/jira")).rejects.toEqual(err);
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
    await expect(
      service.connect("https://x/jira", "pat-1234"),
    ).resolves.toEqual(USER);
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
    await expect(service.connect("https://x/jira", "wrong")).rejects.toEqual(
      err,
    );
    expect(mockInvoke).toHaveBeenNthCalledWith(3, "jira_delete_pat");
    expect(mockInvoke).toHaveBeenCalledTimes(3);
  });

  it("does not test when storing the PAT fails", async () => {
    const err = new Error("keychain save failed");
    mockInvoke.mockRejectedValueOnce(err); // jira_save_pat
    await expect(service.connect("https://x/jira", "pat")).rejects.toEqual(err);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it("rethrows the test error even if the cleanup delete fails", async () => {
    const testErr = jiraError("forbidden");
    mockInvoke
      .mockResolvedValueOnce(undefined) // jira_save_pat
      .mockRejectedValueOnce(testErr) // jira_test_connection
      .mockRejectedValueOnce(new Error("keychain delete failed")); // cleanup
    await expect(service.connect("https://x/jira", "pat")).rejects.toEqual(
      testErr,
    );
  });
});

describe("isJiraError", () => {
  it.each<JiraErrorKind>([
    "badBase",
    "noPat",
    "keychain",
    "invalidPat",
    "forbidden",
    "issueNotFound",
    "worklogNotFound",
    "network",
    "server",
  ])("accepts the %s kind", (kind) => {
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
    await expect(service.issueValidation("https://x", "")).resolves.toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("is silent (null) for an invalid key", async () => {
    await expect(
      service.issueValidation("https://x", "not a key"),
    ).resolves.toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("is silent (null) when no PAT is connected", async () => {
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "jira_pat_status"
        ? Promise.resolve({ connected: false, last4: null })
        : Promise.resolve(),
    );
    await expect(
      service.issueValidation("https://x", "TPROJ-1"),
    ).resolves.toBeNull();
  });

  it("resolves the ticket's summary and status", async () => {
    connected({
      key: "TPROJ-1234",
      summary: "Login kaputt",
      issueType: "Bug",
      status: "In Progress",
    });
    await expect(
      service.issueValidation("https://x", "tproj-1234"),
    ).resolves.toEqual({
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
    await expect(
      service.issueValidation("https://x", "TPROJ-9"),
    ).resolves.toEqual({ state: "notfound" });
  });

  it("maps any other failure to error", async () => {
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "jira_pat_status"
        ? Promise.resolve({ connected: true, last4: "7890" })
        : Promise.reject(jiraError("network")),
    );
    await expect(
      service.issueValidation("https://x", "TPROJ-9"),
    ).resolves.toEqual({ state: "error" });
  });

  it("persists the resolved identity on success (jira_issues upsert)", async () => {
    connected({
      key: "TPROJ-1234",
      summary: "Login kaputt",
      issueType: "Bug",
      status: "In Progress",
    });
    await service.issueValidation("https://x", "tproj-1234");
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
