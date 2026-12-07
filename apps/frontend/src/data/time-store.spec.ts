import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { dayOf, dayShift, toLocalIso } from "../app/core/time";
import { TimeEntry } from "./domain";
import { WINDOW_DAYS } from "./entries.service";
import { EXECUTOR, type Executor, type SqlParam } from "./executor";
import { TimeStore, lastEntryEndForDay } from "./time-store";

describe("TimeStore", () => {
  async function setup(executor: Executor): Promise<TimeStore> {
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: executor }],
    }).compileComponents();
    return TestBed.inject(TimeStore);
  }

  it("tracks the DB across refreshes", async () => {
    const exec = new NodeSqliteExecutor();
    const store = await setup(exec);

    await exec.execute("INSERT INTO tags (label, color) VALUES ('a', NULL)");
    await exec.execute("INSERT INTO projects (name, color) VALUES ('p', NULL)");
    const recent = new Date();
    recent.setHours(9, 0, 0, 0);
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('work', ?, 60)",
      [toLocalIso(recent)],
    );

    await store.refresh();
    expect(store.tags().map((t) => t.label)).toEqual(["a"]);
    expect(store.projects().map((p) => p.name)).toEqual(["p"]);
    expect(store.entries()).toHaveLength(1);

    await exec.execute("INSERT INTO tags (label, color) VALUES ('b', NULL)");
    await exec.execute("DELETE FROM time_entries WHERE description = 'work'");
    await store.refresh();
    expect(store.tags().map((t) => t.label)).toEqual(["a", "b"]);
    expect(store.entries()).toHaveLength(0);
  });

  it("byId returns undefined for stale ids; display falls back to the '?' policy", async () => {
    const exec = new NodeSqliteExecutor();
    const store = await setup(exec);

    await exec.execute("INSERT INTO tags (label, color) VALUES ('a', '#fff')");
    await exec.execute(
      "INSERT INTO projects (name, color) VALUES ('p', '#fff')",
    );
    await store.refresh();
    const tagId = store.tags()[0].id;
    const projectId = store.projects()[0].id;
    expect(store.tagById(tagId)?.label).toBe("a");
    expect(store.projectById(projectId)?.name).toBe("p");

    await exec.execute("DELETE FROM tags WHERE id = 1");
    await exec.execute("DELETE FROM projects WHERE id = 1");
    await store.refresh();
    expect(store.tagById(tagId)).toBeUndefined();
    expect(store.projectById(projectId)).toBeUndefined();
    expect(store.tagDisplay(tagId)).toEqual({
      id: tagId,
      label: "?",
      color: null,
    });
    expect(store.projectDisplay(projectId)).toEqual({
      id: projectId,
      name: "?",
      color: null,
    });
  });

  it("computes the current Mon-Sun week total, excluding other weeks", async () => {
    const exec = new NodeSqliteExecutor();
    const store = await setup(exec);

    const at = (daysAgo: number) => {
      const d = new Date();
      d.setDate(d.getDate() - daysAgo);
      d.setHours(9, 0, 0, 0);
      return toLocalIso(d);
    };
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('now', ?, 3600)",
      [at(0)],
    );
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('old', ?, 1800)",
      [at(8)], // always in a previous week
    );

    await store.refresh();
    expect(store.weekTotal()).toBe(3600);
  });

  it("computes the current calendar month total, excluding previous months", async () => {
    const exec = new NodeSqliteExecutor();
    const store = await setup(exec);

    const now = new Date();
    now.setHours(9, 0, 0, 0);
    const prevMonth = new Date(now);
    prevMonth.setMonth(prevMonth.getMonth() - 1);
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('now', ?, 3600)",
      [toLocalIso(now)],
    );
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('old', ?, 1800)",
      [toLocalIso(prevMonth)],
    );

    await store.refresh();
    expect(store.monthTotal()).toBe(3600);
  });

  it("periodTotal sums the stored entries of the requested view, without a live run", async () => {
    const exec = new NodeSqliteExecutor();
    const store = await setup(exec);

    const at = (daysAgo: number) => {
      const d = new Date();
      d.setDate(d.getDate() - daysAgo);
      d.setHours(9, 0, 0, 0);
      return toLocalIso(d);
    };
    const weekStart = new Date();
    weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
    weekStart.setHours(0, 0, 0, 0);
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('today', ?, 3600)",
      [at(0)],
    );
    // A second day inside the current week. Yesterday is that day every weekday
    // except Monday, where the week holds no earlier day yet — seeding one then
    // would put it in the *previous* week and the week total would come up short.
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const secondWeekDay = yesterday >= weekStart;
    if (secondWeekDay) {
      await exec.execute(
        "INSERT INTO time_entries (description, started_at, duration) VALUES ('week', ?, 7200)",
        [at(1)],
      );
    }
    const weekSeconds = secondWeekDay ? 7200 : 0;
    // 3 h in this month, outside this week: the 1st, or the last day when the
    // 1st already sits in the current week
    const monthStart = new Date();
    const monthDay =
      monthStart >= weekStart
        ? new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0)
        : monthStart;
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('month', ?, 10800)",
      [toLocalIso(monthDay)],
    );

    await store.refresh();
    expect(store.periodTotal("day", null, 0)).toBe(3600);
    expect(store.periodTotal("week", null, 0)).toBe(3600 + weekSeconds);
    expect(store.periodTotal("month", null, 0)).toBe(
      3600 + weekSeconds + 10800,
    );
  });

  it("periodTotal adds the live run's elapsed seconds to every view its start sits in", async () => {
    const exec = new NodeSqliteExecutor();
    const store = await setup(exec);

    const today = new Date();
    today.setHours(9, 0, 0, 0);
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('today', ?, 3600)",
      [toLocalIso(today)],
    );
    await store.refresh();
    // a run started today sits in the current day, week and month alike
    const live = { startedAt: today.getTime() };
    expect(store.periodTotal("day", live, 90_000)).toBe(3600 + 90);
    expect(store.periodTotal("week", live, 90_000)).toBe(3600 + 90);
    expect(store.periodTotal("month", live, 90_000)).toBe(3600 + 90);
  });

  it("periodTotal leaves out a live run whose start sits in another week", async () => {
    const exec = new NodeSqliteExecutor();
    const store = await setup(exec);

    const old = new Date();
    old.setDate(old.getDate() - 8); // always a previous week
    old.setHours(9, 0, 0, 0);
    const today = new Date();
    today.setHours(9, 0, 0, 0);
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('today', ?, 3600)",
      [toLocalIso(today)],
    );
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('old', ?, 1800)",
      [toLocalIso(old)],
    );
    await store.refresh();
    const live = { startedAt: old.getTime() };
    expect(store.periodTotal("week", live, 90_000)).toBe(3600); // only the stored week
    expect(store.periodTotal("day", live, 90_000)).toBe(3600); // the run is not today's
  });

  it("discards the result of a superseded refresh, so overlaps never interleave", async () => {
    const exec = new NodeSqliteExecutor();
    let release!: (v?: unknown) => void;
    const gate = new Promise<void>((r) => (release = r));
    let held = 0;
    const wrapped: Executor = {
      select: <T>(sql: string, params?: SqlParam[]) =>
        held-- > 0
          ? gate.then(() => exec.select<T>(sql, params))
          : exec.select<T>(sql, params),
      execute: (sql: string, params?: SqlParam[]) => exec.execute(sql, params),
    };
    const store = await setup(wrapped);

    await exec.execute("INSERT INTO tags (label, color) VALUES ('old', NULL)");
    held = 1; // hold the first select of the next refresh in flight
    const first = store.refresh();
    await exec.execute("INSERT INTO tags (label, color) VALUES ('new', NULL)");
    const second = store.refresh();
    await second;
    expect(store.tags().map((t) => t.label)).toEqual(["new", "old"]);

    release(); // the superseded refresh's stale result now resolves
    await first;
    expect(store.tags().map((t) => t.label)).toEqual(["new", "old"]);
  });
});

describe("lastEntryEndForDay", () => {
  const entry = (startedAt: string, duration: number): TimeEntry => ({
    id: 0,
    description: "",
    startedAt,
    duration,
    projectId: null,
    tagIds: [],
    jiraKey: null,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
  });

  it("returns the max of startedAt + duration over the day's entries only", () => {
    const d = new Date();
    d.setHours(9, 0, 0, 0);
    const day = dayOf(d);
    const d2 = new Date(d);
    d2.setHours(9, 30, 0, 0);
    const prev = new Date(d);
    prev.setDate(prev.getDate() - 1);
    prev.setHours(23, 0, 0, 0); // other day; its end rolls past midnight into today

    const res = lastEntryEndForDay(
      [
        entry(toLocalIso(d), 3600), // ends 10:00
        entry(toLocalIso(d2), 3600), // ends 10:30
        entry(toLocalIso(prev), 86400), // would win if other days leaked in
      ],
      day,
    );
    expect(dayOf(res)).toBe(day);
    expect(`${res.getHours()}:${res.getMinutes()}`).toBe("10:30");
  });

  it("returns midnight of the day when it has no entries", () => {
    const d = new Date();
    d.setHours(9, 0, 0, 0);
    const res = lastEntryEndForDay([], dayOf(d));
    expect(res.getFullYear()).toBe(d.getFullYear());
    expect(res.getMonth()).toBe(d.getMonth());
    expect(res.getDate()).toBe(d.getDate());
    expect(res.getHours()).toBe(0);
    expect(res.getMinutes()).toBe(0);
  });
});

describe("TimeStore windowed loading", () => {
  async function setup(): Promise<{
    store: TimeStore;
    exec: NodeSqliteExecutor;
  }> {
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: new NodeSqliteExecutor() }],
    }).compileComponents();
    const store = TestBed.inject(TimeStore);
    const exec = TestBed.inject(EXECUTOR) as NodeSqliteExecutor;
    return { store, exec };
  }

  /** Local ISO at 09:00, `daysAgo` calendar days back. */
  const iso = (daysAgo: number) => {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    d.setHours(9, 0, 0, 0);
    return toLocalIso(d);
  };

  const seed = (
    exec: NodeSqliteExecutor,
    description: string,
    daysAgo: number,
  ) =>
    exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES (?, ?, 60)",
      [description, iso(daysAgo)],
    );

  /** Start of the loaded range: initial window, plus `pages` scroll-loaded pages. */
  const rangeStart = (pages: number) => {
    let d = dayShift(dayOf(new Date()), -(WINDOW_DAYS - 1));
    for (let i = 0; i < pages; i++) d = dayShift(d, -WINDOW_DAYS);
    return d;
  };

  it("refresh loads only the initial window and flags older data", async () => {
    const { store, exec } = await setup();
    await seed(exec, "inWindow", 1);
    await seed(exec, "outside", WINDOW_DAYS + 2);

    await store.refresh();
    expect(store.entries().map((e) => e.description)).toEqual(["inWindow"]);
    expect(store.hasOlder()).toBe(true);
    expect(store.hasEntries()).toBe(true);
    expect(store.oldestLoadedDay()).toBe(rangeStart(0));
  });

  it("keeps the cursor at the range start even when the oldest entry in range starts mid-window", async () => {
    const { store, exec } = await setup();
    await seed(exec, "midWindow", 10); // nowhere near the range start

    await store.refresh();
    expect(store.oldestLoadedDay()).toBe(rangeStart(0));
    expect(store.hasOlder()).toBe(false);
  });

  it("hasOlder is false when everything fits the window", async () => {
    const { store, exec } = await setup();
    await seed(exec, "only", 1);
    await store.refresh();
    expect(store.hasOlder()).toBe(false);
  });

  it("hasEntries reflects data outside the window even when the window is empty", async () => {
    const { store, exec } = await setup();
    await seed(exec, "ancient", WINDOW_DAYS + 2);
    await store.refresh();
    expect(store.entries()).toHaveLength(0);
    expect(store.hasEntries()).toBe(true);
    expect(store.hasOlder()).toBe(true);
  });

  it("loadOlder prepends pages, advances the cursor, and ends when exhausted", async () => {
    const { store, exec } = await setup();
    await seed(exec, "recent", 1);
    await seed(exec, "page1", WINDOW_DAYS + 5);
    await seed(exec, "page2", WINDOW_DAYS * 2 + 5);

    await store.refresh();
    expect(store.entries().map((e) => e.description)).toEqual(["recent"]);

    await store.loadOlder();
    expect(store.entries().map((e) => e.description)).toEqual([
      "page1",
      "recent",
    ]);
    expect(store.oldestLoadedDay()).toBe(rangeStart(1));
    expect(store.hasOlder()).toBe(true);

    await store.loadOlder();
    expect(store.entries().map((e) => e.description)).toEqual([
      "page2",
      "page1",
      "recent",
    ]);
    expect(store.oldestLoadedDay()).toBe(rangeStart(2));
    expect(store.hasOlder()).toBe(false);
  });

  it("loadOlder is a no-op with no older data, and a concurrent second call loads once", async () => {
    const { store, exec } = await setup();
    await seed(exec, "recent", 1);
    await seed(exec, "page1", WINDOW_DAYS + 5);
    await store.refresh();

    await Promise.all([store.loadOlder(), store.loadOlder()]);
    expect(store.entries().map((e) => e.description)).toEqual([
      "page1",
      "recent",
    ]);
    expect(store.loadingOlder()).toBe(false);

    await store.loadOlder(); // no older left
    await store.loadOlder();
    expect(store.entries().map((e) => e.description)).toEqual([
      "page1",
      "recent",
    ]);
  });

  it("refresh reloads the whole loaded range, so older pages survive a mutation", async () => {
    const { store, exec } = await setup();
    await seed(exec, "recent", 1);
    await seed(exec, "page1", WINDOW_DAYS + 5);
    await store.refresh();
    await store.loadOlder();

    await seed(exec, "today", 0);
    await store.refresh();
    expect(store.entries().map((e) => e.description)).toEqual([
      "today",
      "recent",
      "page1",
    ]);
    expect(store.oldestLoadedDay()).toBe(rangeStart(1));
  });
});
