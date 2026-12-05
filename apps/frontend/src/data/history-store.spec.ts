import { TestBed } from "@angular/core/testing";
import { toast } from "@spartan-ng/brain/sonner";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { toLocalIso } from "../app/core/time";
import { EntriesService, WINDOW_DAYS } from "./entries.service";
import { EXECUTOR, type Executor } from "./executor";
import { HistoryStore } from "./history-store";
import { TimeStore } from "./time-store";

jest.mock("@spartan-ng/brain/sonner", () => ({
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn() },
}));

/** Resource loaders are plain promises; let them run to completion. */
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

async function setup(executor: Executor = new NodeSqliteExecutor()) {
  await TestBed.configureTestingModule({
    providers: [{ provide: EXECUTOR, useValue: executor }],
  }).compileComponents();
  const store = TestBed.inject(HistoryStore);
  const time = TestBed.inject(TimeStore);
  const exec = TestBed.inject(EXECUTOR) as NodeSqliteExecutor;
  return { store, time, exec };
}

const iso = (daysAgo: number) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(9, 0, 0, 0);
  return toLocalIso(d);
};

const seed = (exec: NodeSqliteExecutor, sql: string, params: unknown[]) =>
  exec.execute(sql, params as never[]);

describe("HistoryStore", () => {
  it("is empty before the first load", async () => {
    const { store } = await setup();
    expect(store.suggestionHistory()).toEqual([]);
    expect(store.keyHistory()).toEqual([]);
  });

  it("populates suggestionHistory with full-history pairs, newest first", async () => {
    const { store, time, exec } = await setup();
    await seed(
      exec,
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('ancient', ?, 60)",
      [iso(WINDOW_DAYS * 2 + 10)], // outside the loaded window
    );
    await seed(
      exec,
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('recent', ?, 60)",
      [iso(1)],
    );

    await time.refresh();
    await flush();
    expect(store.suggestionHistory().map((e) => e.description)).toEqual([
      "recent",
      "ancient",
    ]);
  });

  it("populates keyHistory per non-empty Jira key, newest first", async () => {
    const { store, time, exec } = await setup();
    await seed(
      exec,
      "INSERT INTO time_entries (description, started_at, duration, jira_key) VALUES ('a', ?, 60, 'TPROJ-1')",
      [iso(5)],
    );
    await seed(
      exec,
      "INSERT INTO time_entries (description, started_at, duration, jira_key) VALUES ('b', ?, 60, 'TPROJ-2')",
      [iso(1)],
    );
    await seed(
      exec,
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('c', ?, 60)",
      [iso(0)],
    );

    await time.refresh();
    await flush();
    expect(store.keyHistory().map((e) => e.jiraKey)).toEqual([
      "TPROJ-2",
      "TPROJ-1",
    ]);
  });

  it("reloads when the entry cache changes", async () => {
    const { store, time, exec } = await setup();
    await seed(
      exec,
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('first', ?, 60)",
      [iso(1)],
    );
    await time.refresh();
    await flush();
    expect(store.suggestionHistory().map((e) => e.description)).toEqual([
      "first",
    ]);

    await seed(
      exec,
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('second', ?, 60)",
      [iso(0)],
    );
    await time.refresh();
    await flush();
    expect(store.suggestionHistory().map((e) => e.description)).toEqual([
      "second",
      "first",
    ]);
  });

  it("reports a failed history query instead of failing silently", async () => {
    await TestBed.configureTestingModule({
      providers: [
        { provide: EXECUTOR, useValue: new NodeSqliteExecutor() },
        {
          provide: EntriesService,
          useValue: {
            suggestionHistory: () => Promise.reject(new Error("db down")),
            keyHistory: async () => [],
          },
        },
      ],
    }).compileComponents();
    const store = TestBed.inject(HistoryStore);

    await flush();
    expect(toast.error).toHaveBeenCalledWith(
      "Failed to load autocomplete history",
      expect.objectContaining({ description: "db down" }),
    );
    expect(store.suggestionHistory()).toEqual([]);
  });
});
