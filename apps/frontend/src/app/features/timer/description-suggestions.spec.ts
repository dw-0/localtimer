import { TimeEntry } from "../../../data/domain";
import { describeSuggestions } from "./description-suggestions";

function entry(overrides: Partial<TimeEntry> & { id: number }): TimeEntry {
  return {
    description: "standup",
    startedAt: "2026-10-02T09:00:00+02:00",
    duration: 60,
    projectId: null,
    tagIds: [],
    jiraKey: null,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
    ...overrides,
  };
}

describe("describeSuggestions", () => {
  it("carries the entry's jira key; null when keyless", () => {
    const out = describeSuggestions("stand", [
      entry({ id: 1, jiraKey: "ABC-1" }),
      entry({ id: 2, description: "standup notes" }),
    ]);
    expect(out.map((s) => s.jiraKey)).toEqual(["ABC-1", null]);
  });

  it("splits suggestions when the jira key differs at the same description + project (the track key is extended by the key)", () => {
    const out = describeSuggestions("stand", [
      entry({
        id: 1,
        jiraKey: "ABC-1",
        startedAt: "2026-10-02T10:00:00+02:00",
      }),
      entry({ id: 2, jiraKey: "ABC-2" }),
    ]);
    expect(out).toHaveLength(2);
    expect(out.map((s) => s.jiraKey)).toEqual(["ABC-1", "ABC-2"]);
  });

  it("still dedupes identical description + project + key, and keeps no-key and keyed apart", () => {
    const out = describeSuggestions("stand", [
      entry({
        id: 1,
        jiraKey: "ABC-1",
        startedAt: "2026-10-02T11:00:00+02:00",
      }),
      entry({ id: 2, jiraKey: "ABC-1" }), // same key: one row
      entry({ id: 3 }),
    ]);
    expect(out).toHaveLength(2);
    expect(out.map((s) => s.jiraKey)).toEqual(["ABC-1", null]);
  });
});
