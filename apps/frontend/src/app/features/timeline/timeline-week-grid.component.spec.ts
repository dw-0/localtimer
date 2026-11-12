import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { TimeEntry } from "../../../data/domain";
import { EXECUTOR } from "../../../data/executor";
import { TimeStore } from "../../../data/time-store";
import { TimelineWeekGrid } from "./timeline-week-grid.component";

function makeExec(rows: Record<string, string>) {
  return {
    select: async <T>(
      _sql: string,
      params?: (string | number | boolean | null)[],
    ) => {
      const value = rows[String(params?.[0])];
      return (value === undefined ? [] : [{ value }]) as T[];
    },
    execute: async () => {},
  };
}

function makeStore(entries: TimeEntry[]) {
  return {
    entries: signal(entries),
    oldestLoadedDay: signal<string | null>(null),
    projectById: () => null,
    hasEntries: signal(entries.length > 0),
  } as unknown as TimeStore;
}

function entry(
  day: string,
  hhmm: string,
  duration: number,
  id: number,
): TimeEntry {
  return {
    id,
    description: "e",
    startedAt: `${day}T${hhmm}:00`,
    duration,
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

async function createComponent(
  settings: Record<string, string>,
  entries: TimeEntry[],
): Promise<TimelineWeekGrid> {
  await TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    providers: [
      { provide: EXECUTOR, useValue: makeExec(settings) },
      { provide: TimeStore, useValue: makeStore(entries) },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(TimelineWeekGrid);
  // Week of 2025-10-01 (Wednesday)..2025-10-07; Sat=2025-10-04, Sun=2025-10-05.
  fixture.componentRef.setInput("selectedDay", "2025-10-02");
  fixture.componentRef.setInput("variant", "week");
  fixture.detectChanges();
  await new Promise((r) => setTimeout(r, 0)); // AppSettings.load finishes
  fixture.detectChanges();
  return fixture.componentRef.instance as TimelineWeekGrid;
}

describe("TimelineWeekGrid weekend handling", () => {
  it("shows all seven days by default", async () => {
    const comp = await createComponent({}, []);
    expect(comp.weekendVisible()).toBe(true);
    expect(comp.days().length).toBe(7);
    expect(comp.hiddenWeekend()).toBeNull();
  });

  it("shows five Mon–Fri days when weekends are hidden", async () => {
    const comp = await createComponent({ weekendVisible: "0" }, []);
    expect(comp.weekendVisible()).toBe(false);
    expect(comp.days().length).toBe(5);
    for (const d of comp.days()) {
      expect(["2025-10-04", "2025-10-05"]).not.toContain(d.day);
    }
  });

  it("reports hidden weekend entries", async () => {
    const comp = await createComponent({ weekendVisible: "0" }, [
      entry("2025-10-04", "10:00", 3600, 1),
      entry("2025-10-05", "11:00", 5400, 2),
    ]);
    expect(comp.hiddenWeekend()).toEqual({ count: 2, seconds: 9000 });
  });

  it("reports no hidden weekend entries when weekends are empty", async () => {
    const comp = await createComponent({ weekendVisible: "0" }, [
      entry("2025-10-02", "10:00", 3600, 1),
    ]);
    expect(comp.hiddenWeekend()).toBeNull();
  });

  it("jumpToWeekend switches to the day view on Saturday", async () => {
    const comp = await createComponent({ weekendVisible: "0" }, []);
    const variants: string[] = [];
    const days: string[] = [];
    comp.variantChange.subscribe((v) => variants.push(v));
    comp.dayChange.subscribe((d) => days.push(d));
    comp.jumpToWeekend();
    expect(variants).toEqual(["day"]);
    expect(days).toEqual(["2025-10-04"]);
  });
});
