import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { TimeEntry } from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { EXECUTOR } from "../../../data/executor";
import { TimeStore } from "../../../data/time-store";
import { TimelineDayView } from "./timeline-day-view.component";

function makeExec() {
  return {
    select: async <T>() => [] as T[],
    execute: async () => {},
  };
}
function makeStore(entries: TimeEntry[], refresh: () => Promise<void>) {
  return {
    entries: signal(entries),
    oldestLoadedDay: signal<string | null>(null),
    projectById: () => null,
    hasEntries: signal(entries.length > 0),
    refresh,
  } as unknown as TimeStore;
}
function entry(day: string, hhmm: string, duration: number, id: number): TimeEntry {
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
async function createComponent(entries: TimeEntry[]) {
  const update = jest.fn(async () => {});
  const refresh = jest.fn(async () => {});
  await TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    providers: [
      { provide: EXECUTOR, useValue: makeExec() },
      { provide: TimeStore, useValue: makeStore(entries, refresh) },
      { provide: EntriesService, useValue: { update } },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(TimelineDayView);
  fixture.componentRef.setInput("selectedDay", "2025-10-02");
  fixture.componentRef.setInput("variant", "day");
  fixture.detectChanges();
  await new Promise((r) => setTimeout(r, 0)); // AppSettings.load finishes
  fixture.detectChanges();
  return {
    comp: fixture.componentRef.instance as TimelineDayView,
    update,
    refresh,
  };
}

describe("TimelineDayView drag commit", () => {
  it("commitDrag patches startedAt and duration, then refreshes", async () => {
    const { comp, update, refresh } = await createComponent([
      entry("2025-10-02", "09:00", 3600, 1),
    ]);
    const e = comp.store.entries()[0];
    comp.commitDrag(e, 10 * 3600, 11 * 3600 + 300);
    await new Promise((r) => setTimeout(r, 0));
    expect(update).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        startedAt: expect.stringMatching(/^2025-10-02T10:00:00/),
        duration: 3900,
      }),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it("commitDrag keeps the entry's date, only the time moves", async () => {
    const { comp, update } = await createComponent([
      entry("2025-10-02", "23:30", 1800, 1),
    ]);
    const e = comp.store.entries()[0];
    comp.commitDrag(e, 0, 300);
    await new Promise((r) => setTimeout(r, 0));
    expect(update).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        startedAt: expect.stringMatching(/^2025-10-02T00:00:00/),
        duration: 300,
      }),
    );
  });

  it("bStart/bEnd follow the drag preview", async () => {
    const { comp } = await createComponent([
      entry("2025-10-02", "09:00", 3600, 1),
    ]);
    const b = comp.tl().blocks[0];
    expect(comp.bStart(b)).toBe(b.startSec);
    expect(comp.bEnd(b)).toBe(b.endSec);
    comp.drag.preview.set({ entryId: b.entry.id, startSec: 5000, endSec: 6000 });
    expect(comp.bStart(b)).toBe(5000);
    expect(comp.bEnd(b)).toBe(6000);
  });
});
