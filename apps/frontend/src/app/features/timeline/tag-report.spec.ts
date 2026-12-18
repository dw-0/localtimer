import { TimeEntry } from "../../../data/domain";
import { tagReport } from "./tag-report";

const DAYS = [
  "2026-12-14",
  "2026-12-15",
  "2026-12-16",
  "2026-12-17",
  "2026-12-18",
  "2026-12-19",
  "2026-12-20",
];

let seq = 0;
function entry(
  partial: Partial<TimeEntry> & { startedAt: string; duration: number },
): TimeEntry {
  return {
    id: ++seq,
    description: "",
    projectId: null,
    tagIds: [],
    jiraKey: null,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    ...partial,
  };
}

describe("tagReport", () => {
  it("groups entries by jira key with per-day seconds and totals", () => {
    const entries = [
      entry({
        startedAt: "2026-12-14T09:00:00",
        duration: 3600,
        jiraKey: "demo-5829",
        description: "Demo task",
      }),
      entry({
        startedAt: "2026-12-15T09:00:00",
        duration: 7200,
        jiraKey: "DEMO-5829",
        description: "Demo task",
      }),
      entry({
        startedAt: "2026-12-15T11:00:00",
        duration: 1800,
        jiraKey: "demo-6204",
      }),
    ];
    const r = tagReport(entries, DAYS, []);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0].tagId).toBeNull();
    const rows = r.groups[0].rows;
    expect(rows).toHaveLength(2);
    const first = rows[0]; // 3h > 0.5h
    expect(first.jiraKey).toBe("DEMO-5829");
    expect(first.total).toBe(10800);
    expect(first.perDay[0]).toBe(3600);
    expect(first.perDay[1]).toBe(7200);
    expect(r.dayTotals[1]).toBe(9000);
    expect(r.grandTotal).toBe(12600);
    expect(r.entryCount).toBe(3);
  });

  it("filters by tag ids (OR semantics), empty selection = no filter", () => {
    const entries = [
      entry({
        startedAt: "2026-12-14T09:00:00",
        duration: 3600,
        tagIds: [1],
        jiraKey: "A-1",
      }),
      entry({
        startedAt: "2026-12-14T10:00:00",
        duration: 3600,
        tagIds: [2],
        jiraKey: "A-2",
      }),
      entry({
        startedAt: "2026-12-14T11:00:00",
        duration: 3600,
        tagIds: [3],
        jiraKey: "A-3",
      }),
    ];
    const filtered = tagReport(entries, DAYS, [1, 2]);
    expect(filtered.entryCount).toBe(2);
    expect(filtered.grandTotal).toBe(7200);
    expect(
      filtered.groups.map((g) => g.rows.map((r) => r.jiraKey).sort()),
    ).toEqual([["A-1"], ["A-2"]]);

    const all = tagReport(entries, DAYS, []);
    expect(all.entryCount).toBe(3);
  });

  it("groups in selection order with per-tag totals; multi-tag tickets repeat per group", () => {
    const entries = [
      entry({
        startedAt: "2026-12-14T09:00:00",
        duration: 3600,
        tagIds: [1, 2],
        jiraKey: "X-1",
      }),
      entry({
        startedAt: "2026-12-14T10:00:00",
        duration: 1800,
        tagIds: [1],
        jiraKey: "Y-2",
      }),
    ];
    const r = tagReport(entries, DAYS, [1, 2]);
    expect(r.groups.map((g) => g.tagId)).toEqual([1, 2]);
    expect(r.groups[0].rows.map((x) => x.jiraKey)).toEqual(["X-1", "Y-2"]);
    expect(r.groups[0].perDay[0]).toBe(5400);
    expect(r.groups[0].total).toBe(5400);
    expect(r.groups[1].rows.map((x) => x.jiraKey)).toEqual(["X-1"]);
    expect(r.groups[1].perDay[0]).toBe(3600);
    expect(r.groups[1].total).toBe(3600);
    // the grand total counts each entry once, not per group
    expect(r.grandTotal).toBe(5400);
    expect(r.entryCount).toBe(2);
  });

  it("scopes everything to one project", () => {
    const entries = [
      entry({
        startedAt: "2026-12-14T09:00:00",
        duration: 3600,
        projectId: 1,
        jiraKey: "A-1",
      }),
      entry({
        startedAt: "2026-12-14T10:00:00",
        duration: 1800,
        projectId: 2,
        jiraKey: "B-2",
      }),
    ];
    const r = tagReport(entries, DAYS, [], 2);
    expect(r.entryCount).toBe(1);
    expect(r.grandTotal).toBe(1800);
    expect(r.groups[0].rows.map((x) => x.jiraKey)).toEqual(["B-2"]);
  });

  it("groups ticket-less entries by description and labels them —", () => {
    const entries = [
      entry({
        startedAt: "2026-12-14T09:00:00",
        duration: 3600,
        description: "Internal",
      }),
      entry({
        startedAt: "2026-12-14T11:00:00",
        duration: 1800,
        description: "internal",
      }),
      entry({
        startedAt: "2026-12-15T09:00:00",
        duration: 900,
        description: "Other",
      }),
    ];
    const r = tagReport(entries, DAYS, []);
    const rows = r.groups[0].rows;
    expect(rows).toHaveLength(2);
    const internal = rows.find((x) => x.label === "—")!;
    expect(internal.total).toBe(5400);
    expect(internal.description).toBe("internal"); // newest wins
  });

  it("ignores entries outside the days and counts midnight-crossers on the start day", () => {
    const entries = [
      entry({
        startedAt: "2026-12-13T23:00:00",
        duration: 3600,
        jiraKey: "A-1",
      }), // before week
      entry({
        startedAt: "2026-12-18T23:00:00",
        duration: 7200,
        jiraKey: "A-1",
      }), // runs into Saturday
    ];
    const r = tagReport(entries, DAYS, []);
    expect(r.entryCount).toBe(1);
    expect(r.groups[0].rows[0].perDay[4]).toBe(7200); // Friday
    expect(r.groups[0].rows[0].perDay[5]).toBe(0);
  });

  it("sorts rows by total, largest first", () => {
    const entries = [
      entry({
        startedAt: "2026-12-14T09:00:00",
        duration: 1800,
        jiraKey: "A-1",
      }),
      entry({
        startedAt: "2026-12-14T10:00:00",
        duration: 9000,
        jiraKey: "B-2",
      }),
      entry({
        startedAt: "2026-12-14T12:00:00",
        duration: 3600,
        jiraKey: "C-3",
      }),
    ];
    expect(
      tagReport(entries, DAYS, []).groups[0].rows.map((r) => r.jiraKey),
    ).toEqual(["B-2", "C-3", "A-1"]);
  });

  it("returns an empty report when nothing matches", () => {
    const r = tagReport([], DAYS, [1]);
    expect(r.groups[0].rows).toEqual([]);
    expect(r.dayTotals).toEqual(DAYS.map(() => 0));
    expect(r.grandTotal).toBe(0);
  });
});
