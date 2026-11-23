import { TimeEntry } from "../../../data/domain";
import {
  keySuggestions,
  projectForKey,
} from "./jira-key-suggestions";

function entry(
  description: string,
  jiraKey: string | null,
  projectId: number | null = null,
): TimeEntry {
  return {
    id: 0,
    description,
    startedAt: "2026-01-01T10:00:00+00:00",
    duration: 60,
    projectId,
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
    expect(keySuggestions("", entries)).toEqual([
      { key: "ABC-1", projectId: null },
      { key: "DEF-2", projectId: null },
    ]);
    expect(keySuggestions("   ", entries)).toEqual([
      { key: "ABC-1", projectId: null },
      { key: "DEF-2", projectId: null },
    ]);
    expect(keySuggestions("", entries, 1)).toEqual([
      { key: "ABC-1", projectId: null },
    ]);
  });

  it("matches the typed text case-insensitively as a substring", () => {
    const entries = [
      entry("a", "ABC-12"),
      entry("b", "DEF-3"),
      entry("c", "ABC-INFRA-9"),
    ];
    expect(keySuggestions("abc", entries)).toEqual([
      { key: "ABC-12", projectId: null },
      { key: "ABC-INFRA-9", projectId: null },
    ]);
    expect(keySuggestions("INFRA", entries)).toEqual([
      { key: "ABC-INFRA-9", projectId: null },
    ]);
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
      { key: "ABC-1", projectId: null },
      { key: "ABC-2", projectId: null },
      { key: "ABC-3", projectId: null },
      { key: "ABC-4", projectId: null },
    ]);
    expect(keySuggestions("e", entries)).toEqual([
      { key: "DEF-3", projectId: null },
    ]);

    const many = Array.from({ length: 15 }, (_, i) =>
      entry(`d${i}`, `PRJ-${i + 1}`),
    );
    expect(keySuggestions("prj", many)).toHaveLength(10);
    expect(keySuggestions("prj", many)).toEqual(
      Array.from({ length: 10 }, (_, i) => ({
        key: `PRJ-${i + 1}`,
        projectId: null,
      })), // newest first
    );
    expect(keySuggestions("prj", many, 5)).toEqual([
      { key: "PRJ-1", projectId: null },
      { key: "PRJ-2", projectId: null },
      { key: "PRJ-3", projectId: null },
      { key: "PRJ-4", projectId: null },
      { key: "PRJ-5", projectId: null },
    ]); // a smaller limit caps the section (the header uses 5)
  });

  it("rides the project of the entry that established each key (most recent wins)", () => {
    const entries = [
      entry("e1", "ABC-1", 2), // newest ABC-1: project 2
      entry("e2", "DEF-2", null), // projectless entry: no project rides
      entry("e3", "ABC-1", 7), // older ABC-1: its project 7 is skipped
      entry("e4", "GHI-3", 5),
    ];
    expect(keySuggestions("", entries)).toEqual([
      { key: "ABC-1", projectId: 2 },
      { key: "DEF-2", projectId: null },
      { key: "GHI-3", projectId: 5 },
    ]);
  });
});

describe("projectForKey", () => {
  it("returns the project of the newest entry carrying the key", () => {
    const entries = [
      entry("e1", "ABC-1", 2), // newest
      entry("e2", "DEF-2", null),
      entry("e3", "ABC-1", 7), // older
    ];
    expect(projectForKey("ABC-1", entries)).toBe(2);
    expect(projectForKey("DEF-2", entries)).toBeNull();
  });

  it("is case-insensitive and trims the key", () => {
    const entries = [entry("e1", "ABC-1", 4)];
    expect(projectForKey("abc-1", entries)).toBe(4);
    expect(projectForKey("  ABC-1  ", entries)).toBe(4);
  });

  it("is null for an unknown or empty key", () => {
    const entries = [entry("e1", "ABC-1", 4)];
    expect(projectForKey("ZZZ-9", entries)).toBeNull();
    expect(projectForKey("", entries)).toBeNull();
    expect(projectForKey("   ", entries)).toBeNull();
  });
});
