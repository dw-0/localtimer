import { TimeEntry } from "../../../data/domain";
import {
  blockText,
  isWeekendDay,
  timeToSec,
  weekendStats,
  windowForDays,
  type TimeWindow,
} from "./timeline";

function entry(
  day: string,
  hhmm: string,
  durationSec: number,
  id = 1,
): TimeEntry {
  return {
    id,
    description: "e",
    // No UTC offset: "YYYY-MM-DDTHH:MM:SS" parses as local time in every zone.
    startedAt: `${day}T${hhmm}:00`,
    duration: durationSec,
    projectId: null,
    tagIds: [],
    jiraKey: null,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
  };
}

const CORE: TimeWindow = { startSec: 8 * 3600, endSec: 18 * 3600 };

describe("timeToSec", () => {
  it("converts HH:MM to day-local seconds", () => {
    expect(timeToSec("08:00")).toBe(8 * 3600);
    expect(timeToSec("9:05")).toBe(9 * 3600 + 5 * 60);
    expect(timeToSec("23:59")).toBe(23 * 3600 + 59 * 60);
  });

  it("falls back to 00:00 for unparseable or out-of-range input", () => {
    expect(timeToSec("25:00")).toBe(0);
    expect(timeToSec("08:60")).toBe(0);
    expect(timeToSec("garbage")).toBe(0);
  });
});

describe("blockText", () => {
  it("returns the plain description when Jira mode is off", () => {
    const e = entry("2025-10-02", "10:00", 3600);
    e.jiraKey = "ABC-123";
    expect(blockText(e, false)).toBe("e");
  });
  it("prefixes the Jira key when Jira mode is on and a key exists", () => {
    const e = entry("2025-10-02", "10:00", 3600);
    e.jiraKey = "ABC-123";
    e.description = "Fix the bug";
    expect(blockText(e, true)).toBe("ABC-123 | Fix the bug");
  });
  it("returns the plain description when Jira mode is on but no key", () => {
    const e = entry("2025-10-02", "10:00", 3600);
    e.jiraKey = null;
    expect(blockText(e, true)).toBe("e");
  });
});
describe("isWeekendDay", () => {
  it("marks Saturday and Sunday, not weekdays", () => {
    expect(isWeekendDay("2025-10-04")).toBe(true); // Saturday
    expect(isWeekendDay("2025-10-05")).toBe(true); // Sunday
    expect(isWeekendDay("2025-10-02")).toBe(false); // Thursday
    expect(isWeekendDay("2025-10-06")).toBe(false); // Monday
  });
});

describe("windowForDays", () => {
  it("is the core window plus one hour of padding on each side when empty", () => {
    const win = windowForDays(["2025-10-02"], [], CORE);
    expect(win).toEqual({ startSec: 7 * 3600, endSec: 19 * 3600 });
  });

  it("extends on the hour when an entry starts before core minus padding", () => {
    const win = windowForDays(
      ["2025-10-02"],
      [entry("2025-10-02", "05:00", 5400)],
      CORE,
    );
    expect(win.startSec).toBe(5 * 3600);
  });

  it("extends on the hour when an entry ends after core plus padding", () => {
    const win = windowForDays(
      ["2025-10-02"],
      [entry("2025-10-02", "20:00", 5400)],
      CORE,
    );
    expect(win.endSec).toBe(22 * 3600);
  });

  it("covers entries on any of the given days", () => {
    const win = windowForDays(
      ["2025-10-02", "2025-10-03", "2025-10-04"],
      [entry("2025-10-04", "06:30", 3600)],
      CORE,
    );
    expect(win.startSec).toBe(6 * 3600);
  });

  it("clamps to the day boundaries for a core time near midnight", () => {
    const win = windowForDays(["2025-10-02"], [], {
      startSec: 30 * 60,
      endSec: 60 * 60,
    });
    expect(win).toEqual({ startSec: 0, endSec: 2 * 3600 });
  });
});

describe("weekendStats", () => {
  it("counts and sums entries on Sat and Sun", () => {
    const days = [
      "2025-10-04", // Saturday
      "2025-10-05", // Sunday
    ];
    const entries = [
      entry("2025-10-04", "10:00", 3600, 1),
      entry("2025-10-05", "11:00", 5400, 2),
    ];
    expect(weekendStats(days, entries)).toEqual({ count: 2, seconds: 9000 });
  });

  it("is null when only weekday entries exist", () => {
    const days = [
      "2025-10-02", // Thursday
      "2025-10-04", // Saturday
      "2025-10-05", // Sunday
    ];
    expect(weekendStats(days, [entry("2025-10-02", "10:00", 3600)])).toBeNull();
  });
});
