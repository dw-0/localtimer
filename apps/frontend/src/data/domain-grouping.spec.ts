import {
  classifyDayForSync,
  DayGroup,
  daySyncStatus,
  EntryGroup,
  entryGroupKey,
  groupedByDay,
  groupSyncState,
  projectTotalsForDay,
  TimeEntry,
} from "./domain";

function entry(overrides: Partial<TimeEntry> & { id: number }): TimeEntry {
  return {
    description: "Work",
    startedAt: "2026-10-02T09:00:00+02:00",
    duration: 3600,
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

describe("entryGroupKey", () => {
  it("is equal for the same description, project, and tag set in any tag order", () => {
    expect(entryGroupKey("standup", 2, [1, 3, 2])).toBe(
      entryGroupKey("standup", 2, [2, 3, 1]),
    );
  });
  it("differs for different descriptions, even with the same project and tags", () => {
    expect(entryGroupKey("standup", 1, [1])).not.toBe(
      entryGroupKey("review", 1, [1]),
    );
  });
  it("differs for different tag sets, even with the same description and project", () => {
    expect(entryGroupKey("standup", 1, [1, 2])).not.toBe(
      entryGroupKey("standup", 1, [1]),
    );
  });
  it("differs for different projects, even with the same description and tags", () => {
    expect(entryGroupKey("standup", 1, [1])).not.toBe(
      entryGroupKey("standup", 2, [1]),
    );
    expect(entryGroupKey("standup", null, [1])).not.toBe(
      entryGroupKey("standup", 1, [1]),
    );
  });
  it("differs for different jira keys, even with the same description, project and tags", () => {
    expect(entryGroupKey("standup", 1, [1], "ABC-1")).not.toBe(
      entryGroupKey("standup", 1, [1], "ABC-2"),
    );
  });
  it("is equal for the same jira key; a missing key is its own shared identity", () => {
    expect(entryGroupKey("standup", 1, [1], "ABC-1")).toBe(
      entryGroupKey("standup", 1, [1], "ABC-1"),
    );
    expect(entryGroupKey("standup", 1, [1], null)).toBe(
      entryGroupKey("standup", 1, [1]),
    );
    expect(entryGroupKey("standup", 1, [1], null)).not.toBe(
      entryGroupKey("standup", 1, [1], "ABC-1"),
    );
  });
});

describe("groupedByDay", () => {
  it("groups entries with the same description and tag set (incl. empty description, untagged)", () => {
    const days = groupedByDay([
      entry({
        id: 1,
        description: "",
        startedAt: "2026-10-02T09:00:00+02:00",
        duration: 600,
      }),
      entry({
        id: 2,
        description: "",
        startedAt: "2026-10-02T11:00:00+02:00",
        duration: 900,
      }),
    ]);
    expect(days).toHaveLength(1);
    expect(days[0].groups).toHaveLength(1);
    expect(days[0].groups[0].description).toBe("");
    expect(days[0].groups[0].entries).toHaveLength(2);
    expect(days[0].groups[0].totalSeconds).toBe(1500);
    expect(days[0].totalSeconds).toBe(1500);
  });

  it("splits groups when the tag set differs, ignoring tag order", () => {
    const days = groupedByDay([
      entry({ id: 1, tagIds: [1, 2] }),
      entry({ id: 2, tagIds: [2, 1] }),
      entry({ id: 3, tagIds: [1] }),
    ]);
    expect(days[0].groups).toHaveLength(2);
    const sets = days[0].groups.map((g) => [...g.tagIds].sort((a, b) => a - b));
    expect(sets).toContainEqual([1, 2]);
    expect(sets).toContainEqual([1]);
    const two = days[0].groups.find((g) => g.tagIds.length === 2)!;
    expect(two.entries).toHaveLength(2);
    expect(two.totalSeconds).toBe(7200);
  });

  it("splits groups when the project differs, even with the same description and tags", () => {
    const days = groupedByDay([
      entry({ id: 1, projectId: 1 }),
      entry({ id: 2, projectId: 1 }),
      entry({ id: 3, projectId: 2 }),
      entry({ id: 4 }), // no project
    ]);
    expect(days[0].groups).toHaveLength(3);
    const byProject = new Map(days[0].groups.map((g) => [g.projectId, g]));
    expect(byProject.get(1)?.entries).toHaveLength(2);
    expect(byProject.get(1)?.totalSeconds).toBe(7200);
    expect(byProject.get(2)?.entries).toHaveLength(1);
    expect(byProject.get(null)?.entries).toHaveLength(1);
  });

  it("splits groups across day boundaries even for identical description and tags", () => {
    const days = groupedByDay([
      entry({
        id: 1,
        description: "standup",
        startedAt: "2026-10-01T23:30:00+02:00",
        duration: 1800,
      }),
      entry({
        id: 2,
        description: "standup",
        startedAt: "2026-10-02T00:30:00+02:00",
        duration: 1200,
      }),
    ]);
    expect(days.map((d) => d.day)).toEqual(["2026-10-02", "2026-10-01"]);
    expect(days[0].groups).toHaveLength(1);
    expect(days[1].groups).toHaveLength(1);
    expect(days[0].groups[0].totalSeconds).toBe(1200);
    expect(days[1].groups[0].totalSeconds).toBe(1800);
  });

  it("sorts days newest first, groups by most recent activity, entries newest first", () => {
    const days = groupedByDay([
      entry({
        id: 1,
        description: "a",
        startedAt: "2026-10-02T09:00:00+02:00",
      }),
      entry({
        id: 2,
        description: "b",
        startedAt: "2026-10-02T15:00:00+02:00",
      }),
      entry({
        id: 3,
        description: "a",
        startedAt: "2026-10-01T09:00:00+02:00",
      }),
      entry({
        id: 4,
        description: "b",
        startedAt: "2026-10-02T16:00:00+02:00",
      }),
    ]);
    expect(days).toHaveLength(2);
    expect(days[0].day).toBe("2026-10-02");
    expect(days[0].groups.map((g) => g.description)).toEqual(["b", "a"]);
    expect(days[0].groups[0].entries.map((e) => e.id)).toEqual([4, 2]);
    expect(days[1].groups).toHaveLength(1);
  });

  it("sums exact seconds into day totals", () => {
    const days = groupedByDay([
      entry({ id: 1, duration: 3600 }),
      entry({ id: 2, duration: 90, tagIds: [9] }),
    ]);
    expect(days[0].totalSeconds).toBe(3690);
  });

  it("assigns each group a key unique across the whole list (day + description + tag set)", () => {
    const days = groupedByDay([
      entry({ id: 1, description: "standup", tagIds: [1] }),
      entry({ id: 2, description: "standup", tagIds: [1] }),
      entry({
        id: 3,
        description: "standup",
        tagIds: [1],
        startedAt: "2026-10-01T09:00:00+02:00",
      }),
    ]);
    const keys = days.flatMap((d) => d.groups.map((g) => g.key));
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("mode on (default): splits groups when only the jira key differs; identical key + description + project + tags land in one group", () => {
    const days = groupedByDay([
      entry({ id: 1, jiraKey: "ABC-1" }),
      entry({
        id: 2,
        jiraKey: "ABC-1",
        startedAt: "2026-10-02T10:00:00+02:00",
      }),
      entry({ id: 3, jiraKey: "ABC-2" }),
      entry({ id: 4, jiraKey: null }),
    ]);
    expect(days[0].groups).toHaveLength(3);
    const byKey = new Map(days[0].groups.map((g) => [g.entries[0].jiraKey, g]));
    expect(byKey.get("ABC-1")?.entries).toHaveLength(2);
    expect(byKey.get("ABC-1")?.totalSeconds).toBe(7200);
    expect(byKey.get("ABC-2")?.entries).toHaveLength(1);
    expect(byKey.get(null)?.entries).toHaveLength(1);
  });
  it("mode on: a group never contains entries with two different jira keys", () => {
    const days = groupedByDay([
      entry({ id: 1, jiraKey: "ABC-1" }),
      entry({
        id: 2,
        jiraKey: "ABC-2",
        startedAt: "2026-10-02T09:30:00+02:00",
      }),
      entry({
        id: 3,
        jiraKey: "ABC-1",
        startedAt: "2026-10-02T10:00:00+02:00",
      }),
      entry({ id: 4 }),
    ]);
    for (const g of days[0].groups) {
      expect(new Set(g.entries.map((e) => e.jiraKey)).size).toBe(1);
    }
  });
  it("mode-off seam (includeJiraKey=false): differing jira keys stay in one group", () => {
    const days = groupedByDay(
      [entry({ id: 1, jiraKey: "ABC-1" }), entry({ id: 2, jiraKey: "ABC-2" })],
      false,
    );
    expect(days[0].groups).toHaveLength(1);
    expect(days[0].groups[0].entries.map((e) => e.id)).toEqual([2, 1]);
    expect(days[0].groups[0].totalSeconds).toBe(7200);
  });
  it("mode off (includeJiraKey=false): identical description + project + tags group together regardless of key", () => {
    const days = groupedByDay(
      [
        entry({ id: 1, jiraKey: "ABC-1" }),
        entry({
          id: 2,
          jiraKey: "ABC-2",
          startedAt: "2026-10-02T09:30:00+02:00",
        }),
        entry({ id: 3, jiraKey: null, startedAt: "2026-10-02T10:00:00+02:00" }),
      ],
      false,
    );
    expect(days[0].groups).toHaveLength(1);
    expect(days[0].groups[0].entries.map((e) => e.id)).toEqual([3, 2, 1]);
  });
  it("returns an empty list for no entries", () => {
    expect(groupedByDay([])).toEqual([]);
  });
});

describe("projectTotalsForDay", () => {
  function group(projectId: number | null, totalSeconds: number): EntryGroup {
    return {
      key: `g\u0000${projectId ?? 0}`,
      description: "d",
      projectId,
      tagIds: [],
      entries: [],
      totalSeconds,
    };
  }
  function day(groups: EntryGroup[]): DayGroup {
    return {
      day: "2026-10-02",
      groups,
      totalSeconds: groups.reduce((s, g) => s + g.totalSeconds, 0),
    };
  }

  it("splits the day by project, most time first, with group counts", () => {
    const totals = projectTotalsForDay(
      day([
        group(1, 3600),
        group(2, 1800),
        group(1, 900), // second Website group
      ]),
    );
    expect(totals.map((t) => t.projectId)).toEqual([1, 2]);
    expect(totals[0].totalSeconds).toBe(4500); // 3600 + 900
    expect(totals[0].groupCount).toBe(2);
    expect(totals[1].totalSeconds).toBe(1800);
    expect(totals[1].groupCount).toBe(1);
  });

  it("keeps unassigned time (projectId null) as its own bucket", () => {
    const totals = projectTotalsForDay(day([group(1, 1800), group(null, 900)]));
    expect(totals).toHaveLength(2);
    const none = totals.find((t) => t.projectId === null);
    expect(none?.totalSeconds).toBe(900);
    expect(none?.groupCount).toBe(1);
  });

  it("returns an empty list for an empty day", () => {
    expect(projectTotalsForDay(day([]))).toEqual([]);
  });
});

describe("groupSyncState (jira-day-sync)", () => {
  function synced(overrides: Partial<TimeEntry> & { id: number }): TimeEntry {
    return entry({
      jiraIssueKey: "ABC-1",
      jiraWorklogId: "w1",
      jiraIssueId: "1",
      jiraSyncedAt: "2026-10-02T18:00:00+02:00",
      ...overrides,
    });
  }
  function groupOf(entries: TimeEntry[]): EntryGroup {
    return {
      key: entryGroupKey(
        entries[0].description,
        entries[0].projectId,
        entries[0].tagIds,
        entries[0].jiraKey,
      ),
      description: entries[0].description,
      projectId: entries[0].projectId,
      tagIds: [...entries[0].tagIds],
      entries,
      totalSeconds: entries.reduce((s, e) => s + e.duration, 0),
    };
  }

  it("is unsynced when not every entry carries a complete sync record", () => {
    const g = groupOf([entry({ id: 1, jiraKey: "ABC-1" })]);
    expect(groupSyncState(g)).toBe("unsynced");
  });

  it("is unsynced for a partially-synced group (some synced, some not)", () => {
    const g = groupOf([
      synced({ id: 1, jiraKey: "ABC-1" }),
      entry({ id: 2, jiraKey: "ABC-1" }),
    ]);
    expect(groupSyncState(g)).toBe("unsynced");
  });

  it("is synced when every entry is synced and none was edited after the sync", () => {
    const g = groupOf([synced({ id: 1, jiraKey: "ABC-1" })]);
    expect(groupSyncState(g)).toBe("synced");
  });

  it("is out-of-date when every entry is synced and at least one was edited after the sync", () => {
    const g = groupOf([
      synced({
        id: 1,
        jiraKey: "ABC-1",
        updatedAt: "2026-10-02T19:00:00+02:00",
      }),
    ]);
    expect(groupSyncState(g)).toBe("out-of-date");
  });

  it("is out-of-date when only one member of a multi-entry group is out of date", () => {
    const g = groupOf([
      synced({ id: 1, jiraKey: "ABC-1" }),
      synced({
        id: 2,
        jiraKey: "ABC-1",
        updatedAt: "2026-10-02T19:00:00+02:00",
      }),
    ]);
    expect(groupSyncState(g)).toBe("out-of-date");
  });
});

describe("classifyDayForSync (jira-day-sync)", () => {
  function synced(overrides: Partial<TimeEntry> & { id: number }): TimeEntry {
    return entry({
      jiraIssueKey: "ABC-1",
      jiraWorklogId: "w1",
      jiraIssueId: "1",
      jiraSyncedAt: "2026-10-02T18:00:00+02:00",
      ...overrides,
    });
  }
  function groupOf(entries: TimeEntry[]): EntryGroup {
    return {
      key: entryGroupKey(
        entries[0].description,
        entries[0].projectId,
        entries[0].tagIds,
        entries[0].jiraKey,
      ),
      description: entries[0].description,
      projectId: entries[0].projectId,
      tagIds: [...entries[0].tagIds],
      entries,
      totalSeconds: entries.reduce((s, e) => s + e.duration, 0),
    };
  }
  function dayOf(groups: EntryGroup[]): DayGroup {
    return {
      day: "2026-10-02",
      groups,
      totalSeconds: groups.reduce((s, g) => s + g.totalSeconds, 0),
    };
  }

  it("puts every keyed group in units with its sync state; keyless groups are skipped", () => {
    const unsynced = groupOf([entry({ id: 1, jiraKey: "ABC-1" })]);
    const syncedG = groupOf([synced({ id: 2, jiraKey: "ABC-2" })]);
    const outOfDate = groupOf([
      synced({
        id: 3,
        jiraKey: "ABC-3",
        updatedAt: "2026-10-02T19:00:00+02:00",
      }),
    ]);
    const noKey = groupOf([entry({ id: 4, jiraKey: null })]);
    const c = classifyDayForSync(dayOf([unsynced, syncedG, outOfDate, noKey]));
    expect(c.units).toEqual([
      { group: unsynced, state: "unsynced" },
      { group: syncedG, state: "synced" },
      { group: outOfDate, state: "out-of-date" },
    ]);
    expect(c.skipped).toEqual([{ group: noKey, reason: "no-key" }]);
  });

  it("follows day.groups order in both arrays", () => {
    const a = groupOf([entry({ id: 1, jiraKey: "ABC-1" })]);
    const b = groupOf([entry({ id: 2, jiraKey: null })]);
    const c1 = groupOf([synced({ id: 3, jiraKey: "ABC-2" })]);
    const c = classifyDayForSync(dayOf([a, b, c1]));
    expect(c.units.map((u) => u.group.key)).toEqual([a.key, c1.key]);
    expect(c.skipped).toEqual([{ group: b, reason: "no-key" }]);
  });

  it("no-key: null, empty, whitespace-only, or a key that fails normalizeJiraKey", () => {
    for (const jiraKey of [null, "", "   ", "abc", "ABC", "1-2"]) {
      const g = groupOf([entry({ id: 1, jiraKey })]);
      const c = classifyDayForSync(dayOf([g]));
      expect(c.units).toEqual([]);
      expect(c.skipped).toEqual([{ group: g, reason: "no-key" }]);
    }
  });

  it("a partially-synced group is an unsynced unit (the log case)", () => {
    const g = groupOf([
      synced({ id: 1, jiraKey: "ABC-1" }),
      entry({ id: 2, jiraKey: "ABC-1" }),
    ]);
    const c = classifyDayForSync(dayOf([g]));
    expect(c.units).toEqual([{ group: g, state: "unsynced" }]);
    expect(c.skipped).toEqual([]);
  });

  it("an empty day classifies to empty buckets", () => {
    expect(classifyDayForSync(dayOf([]))).toEqual({ units: [], skipped: [] });
  });
});

describe("daySyncStatus (jira-day-sync)", () => {
  function synced(overrides: Partial<TimeEntry> & { id: number }): TimeEntry {
    return entry({
      jiraIssueKey: "ABC-1",
      jiraWorklogId: "w1",
      jiraIssueId: "1",
      jiraSyncedAt: "2026-10-02T18:00:00+02:00",
      ...overrides,
    });
  }
  function groupOf(entries: TimeEntry[]): EntryGroup {
    return {
      key: entryGroupKey(
        entries[0].description,
        entries[0].projectId,
        entries[0].tagIds,
        entries[0].jiraKey,
      ),
      description: entries[0].description,
      projectId: entries[0].projectId,
      tagIds: [...entries[0].tagIds],
      entries,
      totalSeconds: entries.reduce((s, e) => s + e.duration, 0),
    };
  }
  function dayOf(groups: EntryGroup[]): DayGroup {
    return {
      day: "2026-10-02",
      groups,
      totalSeconds: groups.reduce((s, g) => s + g.totalSeconds, 0),
    };
  }
  const keyed = (id: number, jiraKey: string | null = "ABC-1"): TimeEntry =>
    entry({ id, jiraKey });

  it("is no-key when no group carries a Jira key", () => {
    const day = dayOf([
      groupOf([keyed(1, null)]),
      groupOf([keyed(2, "")]),
      groupOf([keyed(3, "abc")]),
    ]);
    expect(daySyncStatus(day)).toBe("no-key");
  });

  it("is no-key for an empty day", () => {
    expect(daySyncStatus(dayOf([]))).toBe("no-key");
  });

  it("is synced when every keyed group is synced and current", () => {
    const day = dayOf([
      groupOf([synced({ id: 1, jiraKey: "ABC-1" })]),
      groupOf([synced({ id: 2, jiraKey: "ABC-2" })]),
    ]);
    expect(daySyncStatus(day)).toBe("synced");
  });

  it("is out-of-date when any keyed group is out of date, next to synced ones", () => {
    const day = dayOf([
      groupOf([synced({ id: 1, jiraKey: "ABC-1" })]),
      groupOf([
        synced({
          id: 2,
          jiraKey: "ABC-2",
          updatedAt: "2026-10-02T19:00:00+02:00",
        }),
      ]),
    ]);
    expect(daySyncStatus(day)).toBe("out-of-date");
  });

  it("is unsynced when any keyed group is unsynced, next to synced ones", () => {
    const day = dayOf([
      groupOf([synced({ id: 1, jiraKey: "ABC-1" })]),
      groupOf([keyed(2, "ABC-2")]),
    ]);
    expect(daySyncStatus(day)).toBe("unsynced");
  });

  it("is unsynced for a group with mixed member sync, even when its synced members are current", () => {
    const day = dayOf([
      groupOf([synced({ id: 1, jiraKey: "ABC-1" }), keyed(2, "ABC-1")]),
    ]);
    expect(daySyncStatus(day)).toBe("unsynced");
  });

  it("reads the whole keyed group, not only its synced members, when one member is out of date", () => {
    const day = dayOf([
      groupOf([
        synced({ id: 1, jiraKey: "ABC-1" }),
        synced({
          id: 2,
          jiraKey: "ABC-1",
          updatedAt: "2026-10-02T19:00:00+02:00",
        }),
      ]),
    ]);
    expect(daySyncStatus(day)).toBe("out-of-date");
  });

  it("ignores keyless groups next to keyed ones", () => {
    const day = dayOf([
      groupOf([keyed(1, null)]),
      groupOf([synced({ id: 2, jiraKey: "ABC-1" })]),
    ]);
    expect(daySyncStatus(day)).toBe("synced");
  });

  it("agrees with the roll-up of the day's classified units", () => {
    const day = dayOf([
      groupOf([keyed(1, "ABC-1")]),
      groupOf([synced({ id: 2, jiraKey: "ABC-2" })]),
      groupOf([
        synced({
          id: 3,
          jiraKey: "ABC-3",
          updatedAt: "2026-10-02T19:00:00+02:00",
        }),
      ]),
      groupOf([keyed(4, null)]),
    ]);
    const states = classifyDayForSync(day).units.map((u) => u.state);
    expect(states).toEqual(["unsynced", "synced", "out-of-date"]);
    expect(daySyncStatus(day)).toBe("unsynced");
  });
});
