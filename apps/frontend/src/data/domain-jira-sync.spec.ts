import {
  JiraSync,
  TimeEntry,
  clearJiraSync,
  jiraOutOfDate,
  jiraSynced,
  withJiraSync,
} from "./domain";

function entry(overrides: Partial<TimeEntry> & { id: number }): TimeEntry {
  return {
    description: "Work",
    startedAt: "2026-11-12T09:00:00+01:00",
    duration: 5400,
    projectId: null,
    tagIds: [],
    jiraKey: "TPROJ-6023",
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
    ...overrides,
  };
}

const SYNC: JiraSync = {
  issueKey: "TPROJ-6023",
  worklogId: "wl-987",
  issueId: "10450",
  syncedAt: "2026-11-12T09:30:00+01:00",
};

describe("jiraSynced (all-columns invariant)", () => {
  it("is false for a never-synced entry (all four null)", () => {
    expect(jiraSynced(entry({ id: 1 }))).toBe(false);
  });

  it("is true when all four columns are set", () => {
    const e = withJiraSync(entry({ id: 1 }), SYNC);
    expect(jiraSynced(e)).toBe(true);
  });

  it.each(["jiraIssueKey", "jiraWorklogId", "jiraIssueId", "jiraSyncedAt"])(
    "is false when a single column (%s) is null — a partial record is never synced",
    (col) => {
      const partial = withJiraSync(entry({ id: 1 }), SYNC);
      expect(jiraSynced({ ...partial, [col]: null })).toBe(false);
    },
  );
});

describe("withJiraSync (unsynced -> synced)", () => {
  it("sets all four columns together in one transition", () => {
    const e = withJiraSync(entry({ id: 1 }), SYNC);
    expect(e.jiraIssueKey).toBe(SYNC.issueKey);
    expect(e.jiraWorklogId).toBe(SYNC.worklogId);
    expect(e.jiraIssueId).toBe(SYNC.issueId);
    expect(e.jiraSyncedAt).toBe(SYNC.syncedAt);
    expect(jiraSynced(e)).toBe(true);
  });

  it("keeps the rest of the entry untouched", () => {
    const e = withJiraSync(
      entry({ id: 7, description: "Review", duration: 123, projectId: 4 }),
      SYNC,
    );
    expect(e.id).toBe(7);
    expect(e.description).toBe("Review");
    expect(e.duration).toBe(123);
    expect(e.projectId).toBe(4);
  });

  it("stores a snapshot of the key sent, independent of the live jiraKey", () => {
    // The editable key later changes to a different issue; the sync record
    // keeps the key that was actually sent.
    const sent = withJiraSync(entry({ id: 1, jiraKey: "TPROJ-6023" }), SYNC);
    const later = { ...sent, jiraKey: "TPROJ-7777" };
    expect(later.jiraIssueKey).toBe("TPROJ-6023");
    expect(jiraSynced(later)).toBe(true);
  });
});

describe("clearJiraSync (synced -> unsynced)", () => {
  it("nulls all four columns together", () => {
    const e = clearJiraSync(withJiraSync(entry({ id: 1 }), SYNC));
    expect(e.jiraIssueKey).toBeNull();
    expect(e.jiraWorklogId).toBeNull();
    expect(e.jiraIssueId).toBeNull();
    expect(e.jiraSyncedAt).toBeNull();
    expect(jiraSynced(e)).toBe(false);
  });

  it("round-trips: sync then clear leaves the non-sync fields intact", () => {
    const base = entry({ id: 9, description: "Docs", duration: 300 });
    const cleared = clearJiraSync(withJiraSync(base, SYNC));
    expect(cleared.id).toBe(9);
    expect(cleared.description).toBe("Docs");
    expect(cleared.duration).toBe(300);
    expect(cleared.jiraKey).toBe(base.jiraKey);
  });
});

describe("jiraOutOfDate (synced but edited after the last sync)", () => {
  // SYNC.syncedAt is 2026-11-12T09:30:00+01:00
  const BEFORE = "2026-11-12T09:00:00+01:00"; // created before the sync
  const SAME = "2026-11-12T09:30:00+01:00"; // exactly at the sync
  const AFTER = "2026-11-12T10:00:00+01:00"; // edited after the sync

  it("is false for a never-synced entry, regardless of updatedAt", () => {
    expect(jiraOutOfDate(entry({ id: 1, updatedAt: AFTER }))).toBe(false);
  });

  it("is false when updatedAt is null (rows predating migration 0007)", () => {
    const e = withJiraSync(entry({ id: 1, updatedAt: null }), SYNC);
    expect(jiraSynced(e)).toBe(true);
    expect(jiraOutOfDate(e)).toBe(false);
  });

  it("is false when the entry was not edited after the sync (updatedAt <= syncedAt)", () => {
    expect(
      jiraOutOfDate(withJiraSync(entry({ id: 1, updatedAt: BEFORE }), SYNC)),
    ).toBe(false);
    expect(
      jiraOutOfDate(withJiraSync(entry({ id: 1, updatedAt: SAME }), SYNC)),
    ).toBe(false);
  });

  it("is true when the entry was edited after the last sync", () => {
    const e = withJiraSync(entry({ id: 1, updatedAt: AFTER }), SYNC);
    expect(jiraOutOfDate(e)).toBe(true);
  });

  it("clearing the sync resolves out-of-date (the unsynced transition)", () => {
    const edited = withJiraSync(entry({ id: 1, updatedAt: AFTER }), SYNC);
    expect(jiraOutOfDate(edited)).toBe(true);
    expect(jiraOutOfDate(clearJiraSync(edited))).toBe(false);
  });

  it("re-syncing (a fresh syncedAt >= updatedAt) resolves out-of-date", () => {
    const edited = withJiraSync(entry({ id: 1, updatedAt: AFTER }), SYNC);
    // The re-sync stamps syncedAt at the new (later) time — the entry no
    // longer postdates its sync record.
    const resynced = withJiraSync(edited, { ...SYNC, syncedAt: AFTER });
    expect(jiraSynced(resynced)).toBe(true);
    expect(jiraOutOfDate(resynced)).toBe(false);
  });

  it("compares instants across timezone offsets, not string order", () => {
    // 09:30+01:00 == 08:30Z. An updatedAt of 09:45Z (08:45 local) is after the
    // sync even though "2026-11-12T09:45:00Z" sorts before "+01:00" 10:00;
    // 09:15Z (08:15 local) is before it even though the "09:15Z" wall time
    // sorts before "09:30+01"-as-instant... we assert the instants:
    const beforeInstant = withJiraSync(
      entry({ id: 1, updatedAt: "2026-11-12T08:15:00Z" }),
      SYNC,
    );
    const afterInstant = withJiraSync(
      entry({ id: 1, updatedAt: "2026-11-12T08:45:00Z" }),
      SYNC,
    );
    expect(jiraOutOfDate(beforeInstant)).toBe(false);
    expect(jiraOutOfDate(afterInstant)).toBe(true);
  });
});
