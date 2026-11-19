import { TimeEntry } from "../../../data/domain";
import { keySuggestions } from "./jira-key-suggestions";

function entry(description: string, jiraKey: string | null): TimeEntry {
  return {
    id: 0,
    description,
    startedAt: "2026-01-01T10:00:00+00:00",
    duration: 60,
    projectId: null,
    tagIds: [],
    jiraKey,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
  };
}

describe("keySuggestions", () => {
  it("an empty query suggests the newest keys up to the limit", () => {
    const entries = [entry("a", "ABC-1"), entry("b", "DEF-2")];
    expect(keySuggestions("", entries)).toEqual(["ABC-1", "DEF-2"]);
    expect(keySuggestions("   ", entries)).toEqual(["ABC-1", "DEF-2"]);
    expect(keySuggestions("", entries, 1)).toEqual(["ABC-1"]);
  });

  it("matches the typed text case-insensitively as a substring", () => {
    const entries = [
      entry("a", "ABC-12"),
      entry("b", "DEF-3"),
      entry("c", "ABC-INFRA-9"),
    ];
    expect(keySuggestions("abc", entries)).toEqual(["ABC-12", "ABC-INFRA-9"]);
    expect(keySuggestions("INFRA", entries)).toEqual(["ABC-INFRA-9"]);
    expect(keySuggestions("nope", entries)).toEqual([]);
  });

  it("returns unique keys, most recent first, at most 10", () => {
    // entries arrive ordered by started_at DESC, so the last element here is
    // the oldest
    const entries = [
      entry("e1", "ABC-1"),
      entry("e2", "ABC-2"),
      entry("e3", "ABC-1"), // duplicate key, older occurrence is skipped
      entry("e4", "DEF-3"),
      entry("e5", "ABC-3"),
      entry("e6", null), // no key: never suggested
      entry("e7", "ABC-4"),
    ];
    expect(keySuggestions("a", entries)).toEqual([
      "ABC-1",
      "ABC-2",
      "ABC-3",
      "ABC-4",
    ]);
    expect(keySuggestions("e", entries)).toEqual(["DEF-3"]);

    const many = Array.from({ length: 15 }, (_, i) =>
      entry(`d${i}`, `PRJ-${i + 1}`),
    );
    expect(keySuggestions("prj", many)).toHaveLength(10);
    expect(keySuggestions("prj", many)).toEqual(
      Array.from({ length: 10 }, (_, i) => `PRJ-${i + 1}`), // newest first
    );
    expect(keySuggestions("prj", many, 5)).toEqual([
      "PRJ-1",
      "PRJ-2",
      "PRJ-3",
      "PRJ-4",
      "PRJ-5",
    ]); // a smaller limit caps the section (the header uses 5)
  });
});
