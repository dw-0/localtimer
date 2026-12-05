import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  IssueSummary,
  JIRA_ERROR_KINDS,
  JiraError,
  JiraUser,
  PatStatus,
  SearchIssue,
  SearchPage,
  WorklogInput,
  WorklogResult,
} from "./jira.service";

/**
 * What the Rust structs serialize to, checked in next to the structs it
 * describes: the backend's `the_wire_shapes_match_the_committed_snapshot`
 * test asserts the same file, and this suite pins the TS interfaces against
 * it — so a Rust rename or a dropped `rename_all` fails on both tiers instead
 * of surfacing as a runtime deserialize failure. A change to a TS interface
 * stops the literal below it from compiling. The file is refreshed by hand
 * when a shape change is intentional.
 */
const snapshot = JSON.parse(
  readFileSync(
    join(
      __dirname,
      "..",
      "..",
      "..",
      "..",
      "apps",
      "backend",
      "tests",
      "fixtures",
      "wire-shapes.json",
    ),
    "utf8",
  ),
) as Record<string, unknown>;

const PAT_STATUS: PatStatus = { connected: true, last4: "7890" };
const JIRA_USER: JiraUser = {
  name: "jdoe",
  displayName: "Doe, Jane",
  email: null,
  timeZone: "Europe/Berlin",
  avatarUrl: null,
};
const ISSUE_SUMMARY: IssueSummary = {
  key: "TPROJ-6023",
  summary: "Rollout",
  issueType: "Task",
  status: "To Do",
};
const SEARCH_ISSUE: SearchIssue = {
  key: "TPROJ-6023",
  summary: "Rollout",
  status: "To Do",
  created: "2026-11-12T09:30:00.000+0100",
  updated: "2026-12-01T11:00:00.000+0100",
  issueType: "Task",
  projectKey: "TPROJ",
  projectName: "TPROJ",
};
const SEARCH_PAGE: SearchPage = {
  total: 1,
  startAt: 0,
  maxResults: 25,
  issues: [],
};
const WORKLOG_RESULT: WorklogResult = { worklogId: "10001", issueId: "10000" };
const WORKLOG_INPUT: WorklogInput = {
  started: "2026-11-12T09:30:00.000+0100",
  timeSpentSeconds: 5400,
  comment: "Scan migration rollout",
};
const JIRA_ERROR: JiraError = {
  kind: "server",
  message: "Unexpected response from Jira",
};

const SHAPES: Record<string, object> = {
  patStatus: PAT_STATUS,
  jiraUser: JIRA_USER,
  issueSummary: ISSUE_SUMMARY,
  searchIssue: SEARCH_ISSUE,
  searchPage: SEARCH_PAGE,
  worklogResult: WORKLOG_RESULT,
  worklogInput: WORKLOG_INPUT,
};

const sortedKeys = (value: object): string[] => Object.keys(value).sort();

describe("Jira IPC wire contract", () => {
  it("every shape's key set matches the Rust serialization", () => {
    for (const [shape, literal] of Object.entries(SHAPES)) {
      expect(sortedKeys(snapshot[shape] as object)).toEqual(
        sortedKeys(literal),
      );
    }
  });

  it("the failure taxonomy matches the Rust enum, in order, with a static message", () => {
    const kinds = snapshot["jiraErrorKinds"] as JiraError[];
    expect(kinds.map((entry) => entry.kind)).toEqual(JIRA_ERROR_KINDS);
    for (const entry of kinds) {
      expect(sortedKeys(entry)).toEqual(sortedKeys(JIRA_ERROR));
      expect(entry.message).not.toBe("");
    }
  });
});
