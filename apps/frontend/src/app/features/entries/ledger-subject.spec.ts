import {
  EntryGroup,
  TimeEntry,
  withJiraSync,
  type JiraSync,
} from "../../../data/domain";
import { ledgerSubject } from "./ledger-subject";

function entry(id: number, over: Partial<TimeEntry> = {}): TimeEntry {
  return {
    id,
    description: "focus",
    startedAt: "2026-01-01T09:00:00.000+01:00",
    duration: 60,
    projectId: null,
    tagIds: [],
    jiraKey: null,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
    billed: null,
    billedIncrement: null,
    billedMode: null,
    ...over,
  };
}

const SYNC: JiraSync = {
  issueKey: "TPROJ-1",
  worklogId: "10001",
  issueId: "20001",
  syncedAt: "2026-01-01T12:00:00.000+01:00",
};

function synced(id: number, over: Partial<TimeEntry> = {}): TimeEntry {
  return withJiraSync(entry(id, over), SYNC);
}

function group(...entries: TimeEntry[]): EntryGroup {
  return {
    key: "day\u0000focus",
    description: entries[0].description,
    projectId: entries[0].projectId,
    tagIds: [...entries[0].tagIds].sort((a, b) => a - b),
    entries,
    totalSeconds: entries.reduce((s, e) => s + e.duration, 0),
  };
}

describe("ledgerSubject (the ledger's row read as one thing)", () => {
  describe("a single entry", () => {
    it("reads the entry as a one-member row", () => {
      const e = entry(7, { projectId: 3, tagIds: [2, 1] });
      const s = ledgerSubject(e);

      expect(s.entry).toBe(e);
      expect(s.group).toBeNull();
      expect(s.entries).toEqual([e]);
      expect(s.ids).toEqual([7]);
      expect(s.representative).toBe(e);
      expect(s.description).toBe("focus");
      expect(s.projectId).toBe(3);
      expect(s.tagIds).toEqual([2, 1]);
    });

    it("is unsynced, unlocked, and labelled for a fresh log", () => {
      const s = ledgerSubject(entry(7, { jiraKey: "TPROJ-1" }));

      expect(s.jiraKey).toBe("TPROJ-1");
      expect(s.hasJiraKey).toBe(true);
      expect(s.syncState).toBe("unsynced");
      expect(s.keyLocked).toBe(false);
      expect(s.logToJiraLabel).toBe("Log to Jira");
      expect(s.syncBadge).toBeNull();
    });

    it("reports the synced badge and the locked key once synced", () => {
      const s = ledgerSubject(synced(7));

      expect(s.syncState).toBe("synced");
      expect(s.keyLocked).toBe(true);
      expect(s.logToJiraLabel).toBe("Re-log to Jira");
      expect(s.syncBadge).toBe("→ TPROJ-1 · synced");
    });

    it('turns the badge into "out of date" when edited after the sync', () => {
      const s = ledgerSubject(
        synced(7, { updatedAt: "2026-01-02T09:00:00.000+01:00" }),
      );

      expect(s.syncState).toBe("out-of-date");
      expect(s.keyLocked).toBe(true);
      expect(s.syncBadge).toBe("→ TPROJ-1 · out of date");
    });
  });

  describe("a single-member group", () => {
    it("reads like the entry it collapsed", () => {
      const e = entry(7, { jiraKey: "TPROJ-1" });
      const s = ledgerSubject(group(e));

      expect(s.group).not.toBeNull();
      expect(s.entry).toBeNull();
      expect(s.ids).toEqual([7]);
      expect(s.description).toBe("focus");
      expect(s.jiraKey).toBe("TPROJ-1");
      expect(s.logToJiraLabel).toBe("Log to Jira");
    });

    it("carries the group's description and total on the representative", () => {
      const e = entry(7, { duration: 120 });
      const s = ledgerSubject(group({ ...e, description: "meeting" }));

      expect(s.representative.description).toBe("meeting");
      expect(s.representative.duration).toBe(120);
    });
  });

  describe("a multi-member group", () => {
    const g = () =>
      group(
        entry(3, {
          startedAt: "2026-01-01T09:00:00.000+01:00",
          duration: 120,
          jiraKey: "TPROJ-1",
        }),
        entry(2, {
          startedAt: "2026-01-01T11:00:00.000+01:00",
          duration: 180,
          jiraKey: "TPROJ-1",
        }),
      );

    it("lists every member id, one after another", () => {
      expect(ledgerSubject(g()).ids).toEqual([3, 2]);
    });

    it("reads as unsynced while one member has no sync record", () => {
      const s = ledgerSubject(g());

      expect(s.syncState).toBe("unsynced");
      expect(s.keyLocked).toBe(false);
      expect(s.logToJiraLabel).toBe("Log to Jira");
      expect(s.syncBadge).toBeNull();
    });

    it("reads as synced only when every member is synced", () => {
      const s = ledgerSubject(group(synced(3), synced(2)));

      expect(s.syncState).toBe("synced");
      expect(s.logToJiraLabel).toBe("Re-log to Jira");
      expect(s.syncBadge).toBe("→ TPROJ-1 · synced");
    });

    it("reads as out of date when one member was edited after its sync", () => {
      const s = ledgerSubject(
        group(
          synced(3),
          synced(2, { updatedAt: "2026-01-02T09:00:00.000+01:00" }),
        ),
      );

      expect(s.syncState).toBe("out-of-date");
      expect(s.syncBadge).toBe("→ TPROJ-1 · out of date");
    });

    it("takes the representative from the earliest entry", () => {
      const s = ledgerSubject(g());

      expect(s.representative.id).toBe(3);
      expect(s.representative.duration).toBe(300);
    });
  });

  describe("a group whose members carry mixed Jira keys", () => {
    const mixed = () =>
      group(entry(2, { jiraKey: "TPROJ-2" }), entry(3, { jiraKey: "TPROJ-1" }));

    it("shows no key, so the row claims none of them", () => {
      expect(ledgerSubject(mixed()).jiraKey).toBe("");
    });

    it("still carries a key for the menu, which reads the first member", () => {
      expect(ledgerSubject(mixed()).hasJiraKey).toBe(true);
    });

    it("shows no key when one member has none", () => {
      expect(
        ledgerSubject(group(entry(2, { jiraKey: null }), entry(3))).jiraKey,
      ).toBe("");
    });

    it("shows the key when every member shares one", () => {
      expect(
        ledgerSubject(
          group(
            entry(2, { jiraKey: "TPROJ-1" }),
            entry(3, { jiraKey: "TPROJ-1" }),
          ),
        ).jiraKey,
      ).toBe("TPROJ-1");
    });
  });
});
