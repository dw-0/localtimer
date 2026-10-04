import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { EXECUTOR, type Executor, type SqlParam } from "./executor";
import { TimeStore } from "./time-store";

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
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('work', '2026-01-01T09:00:00', 60)",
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
      transaction: (fn: () => Promise<void>) => exec.transaction(fn),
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
