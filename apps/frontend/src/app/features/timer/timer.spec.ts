import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { TimeEntry } from "../../../data/domain";
import { EXECUTOR } from "../../../data/executor";
import { RunningEntry, SessionService } from "../../../data/session.service";
import { TimeStore } from "../../../data/time-store";
import { JiraRuleApplyService } from "../../shared/jira-rule-apply";
import { describeSuggestions } from "./description-suggestions";
import { TIMER_CLOCK, Timer } from "./timer";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const p2 = (n: number) => String(n).padStart(2, "0");
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function setup(clock?: () => number) {
  const exec = new NodeSqliteExecutor();
  await TestBed.configureTestingModule({
    providers: [
      { provide: EXECUTOR, useValue: exec },
      ...(clock ? [{ provide: TIMER_CLOCK, useValue: clock }] : []),
    ],
  }).compileComponents();
  const store = TestBed.inject(TimeStore);
  const timer = TestBed.inject(Timer);
  return { exec, store, timer };
}

describe("Timer (the running-entry machine)", () => {
  it("start: running set, elapsed 0, then ticks while running; no ticks when idle", async () => {
    // Deterministic: fake timers fire the 500 ms self-tick on command and an
    // injected clock supplies `now`, so elapsed is exact instead of racing the
    // wall clock (a ~1 ms CI clock skew used to make the self-tick read 499).
    jest.useFakeTimers();
    try {
      let now = 1_700_000_000_000;
      const { timer } = await setup(() => now);

      expect(timer.elapsed()).toBe(0);
      timer.tick(); // idle: no-op
      expect(timer.elapsed()).toBe(0);

      await timer.start("focus", [1, 2], 3);
      expect(timer.running()).toEqual({
        description: "focus",
        startedAt: expect.any(Number),
        projectId: 3,
        tagIds: [1, 2],
        token: expect.any(String),
        jiraKey: "",
      });
      expect(timer.elapsed()).toBe(0);

      await timer.start("second", [], null); // running: stops "focus", starts "second"
      expect(timer.running()?.description).toBe("second");

      now += 500; // one tick period on the injected clock …
      jest.advanceTimersByTime(500); // … fires the machine's 500 ms self-tick
      expect(timer.elapsed()).toBe(500);

      await timer.stop(); // clears the interval and settles the entry write
    } finally {
      jest.useRealTimers();
    }
  });

  it("stop: exact seconds persisted, running null, store refreshed, no live tick left", async () => {
    // anchored at the real now: the store's initial window is 90 days back from today
    let t = Date.now();
    const { exec, store, timer } = await setup(() => t);
    await exec.execute("INSERT INTO tags (label, color) VALUES ('a', NULL)");
    await store.refresh();
    expect(store.entries()).toHaveLength(0);

    await timer.start("focus", [1], null);
    t += 3_691_800; // 61m31.8s elapsed
    timer.stop();

    expect(timer.running()).toBeNull();
    expect(timer.elapsed()).toBe(0);

    await flush(); // the session row read + the entry write are async now

    const rows = await exec.select(
      "SELECT description, started_at, duration FROM time_entries",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].description).toBe("focus");
    expect(rows[0].duration).toBe(3692); // 3691.8s rounds to the nearest second
    const d = new Date(t - 3_691_800);
    const localDate = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
    expect(rows[0].started_at.startsWith(`${localDate}T`)).toBe(true);
    expect(rows[0].started_at).toMatch(/[+-]\d{2}:\d{2}$/);

    await flush(); // entries.create().then(store.refresh)
    expect(store.entries()).toHaveLength(1); // the post-stop refresh landed

    await wait(1200);
    timer.tick(); // no interval left running: tick stays at 0
    expect(timer.elapsed()).toBe(0);
    timer.stop(); // idle stop: no-op, nothing persisted
    expect(await exec.select("SELECT COUNT(*) AS c FROM time_entries")).toEqual(
      [{ c: 1 }],
    );
  });

  it("setJiraKey: edits the running entry's key and persists it; idle it is a no-op", async () => {
    const { exec, timer } = await setup();
    timer.setJiraKey("abc-123"); // idle: no draft key, nothing to edit
    expect(timer.running()).toBeNull();

    await timer.start("focus", [], null);
    timer.setJiraKey("abc-123");
    expect(timer.running()?.jiraKey).toBe("abc-123");

    await flush(); // the session save is fire-and-forget
    const rows = await exec.select(
      "SELECT jira_key FROM running_session WHERE singleton = 1",
    );
    expect(rows).toEqual([{ jira_key: "abc-123" }]);
  });

  it("setJiraKey while running: a new key identity fires the rules; the same normalized identity does not re-fire", async () => {
    // a run started without a key, then keyed mid-run, applies the rules too
    const apply = { resolveStartingRun: jest.fn() };
    apply.resolveStartingRun.mockResolvedValue({ projectId: 7, tagIds: [5] });
    await TestBed.configureTestingModule({
      providers: [
        { provide: EXECUTOR, useValue: new NodeSqliteExecutor() },
        { provide: JiraRuleApplyService, useValue: apply },
      ],
    }).compileComponents();
    const exec = TestBed.inject(EXECUTOR) as NodeSqliteExecutor;
    const timer = TestBed.inject(Timer);
    await exec.execute("INSERT INTO projects (id, name) VALUES (7, 'Target')");
    await exec.execute(
      "INSERT INTO tags (id, label, color) VALUES (5, 'Sprint 1', NULL)",
    );

    await timer.start("focus", [], null); // keyless start: no apply
    expect(apply.resolveStartingRun).not.toHaveBeenCalled();

    timer.setJiraKey("nope"); // invalid: no apply, the key still edits
    expect(apply.resolveStartingRun).not.toHaveBeenCalled();
    expect(timer.running()?.jiraKey).toBe("nope");

    timer.setJiraKey("abc-12"); // lowercase input: valid identity ABC-12
    await flush();
    expect(apply.resolveStartingRun).toHaveBeenCalledTimes(1);
    expect(timer.running()).toMatchObject({ projectId: 7, tagIds: [5] });

    timer.setJiraKey("ABC-12"); // the same normalized identity: no second apply
    await flush();
    expect(apply.resolveStartingRun).toHaveBeenCalledTimes(1);

    timer.stop();
    await flush();
  });

  it("start with a jira key: a picked suggestion's key rides onto the new run", async () => {
    const { timer } = await setup();
    await timer.start("focus", [], null, "ABC-12");
    expect(timer.running()?.jiraKey).toBe("ABC-12");
    timer.stop(); // the key lands on the entry, normalized as everywhere else
    await flush();
  });

  it("start with a jira key: the matched rule's project/tags ride onto the run and its session row", async () => {
    // automatic trigger: "key resolved → apply matching rule" (shared path)
    const apply = { resolveStartingRun: jest.fn() };
    apply.resolveStartingRun.mockResolvedValue({ projectId: 7, tagIds: [5] });
    await TestBed.configureTestingModule({
      providers: [
        { provide: EXECUTOR, useValue: new NodeSqliteExecutor() },
        { provide: JiraRuleApplyService, useValue: apply },
      ],
    }).compileComponents();
    const exec = TestBed.inject(EXECUTOR) as NodeSqliteExecutor;
    const timer = TestBed.inject(Timer);
    // the applied result references rows the rule resolved
    await exec.execute("INSERT INTO projects (id, name) VALUES (7, 'Target')");
    await exec.execute(
      "INSERT INTO tags (id, label, color) VALUES (5, 'Sprint 1', NULL)",
    );

    await timer.start("focus", [], null, "ABC-12");
    await flush(); // the apply is fire-and-forget, it must not delay the start

    expect(apply.resolveStartingRun).toHaveBeenCalledWith(
      expect.objectContaining({ jiraKey: "ABC-12" }),
    );
    expect(timer.running()).toMatchObject({ projectId: 7, tagIds: [5] });
    // the session row a restart restores carries the applied result
    expect(
      await exec.select(
        "SELECT project_id AS projectId, tag_ids AS tagIds FROM running_session WHERE singleton = 1",
      ),
    ).toEqual([{ projectId: 7, tagIds: "[5]" }]);

    timer.stop();
    await flush();
    // the entry the run writes carries the applied project and tag
    expect(
      await exec.select("SELECT project_id AS projectId FROM time_entries"),
    ).toEqual([{ projectId: 7 }]);
    expect(await exec.select("SELECT tag_id AS tagId FROM entry_tags")).toEqual(
      [{ tagId: 5 }],
    );
  });

  it("stop while the rule apply is still in flight: the quick stop still lands the rule's project/tags on the entry", async () => {
    // regression: the apply starts fire-and-forget; stopping before the Jira
    // fetch resolves must not silently drop the rule result
    let resolveApply!: (r: { projectId: number; tagIds: number[] }) => void;
    const apply = {
      resolveStartingRun: jest.fn(
        () =>
          new Promise<{ projectId: number; tagIds: number[] }>((res) => {
            resolveApply = res;
          }),
      ),
    };
    await TestBed.configureTestingModule({
      providers: [
        { provide: EXECUTOR, useValue: new NodeSqliteExecutor() },
        { provide: JiraRuleApplyService, useValue: apply },
      ],
    }).compileComponents();
    const exec = TestBed.inject(EXECUTOR) as NodeSqliteExecutor;
    const timer = TestBed.inject(Timer);
    await exec.execute("INSERT INTO projects (id, name) VALUES (7, 'Target')");
    await exec.execute(
      "INSERT INTO tags (id, label, color) VALUES (5, 'Sprint 1', NULL)",
    );

    await timer.start("focus", [], null, "ABC-12");
    const stopped = timer.stop(); // the run stops while the apply is still pending
    expect(timer.running()).toBeNull();

    resolveApply({ projectId: 7, tagIds: [5] }); // Jira responds after the stop
    await stopped;
    await wait(50); // the entry write and the session clear

    expect(
      await exec.select("SELECT project_id AS projectId FROM time_entries"),
    ).toEqual([{ projectId: 7 }]);
    expect(await exec.select("SELECT tag_id AS tagId FROM entry_tags")).toEqual(
      [{ tagId: 5 }],
    );
    // the late apply must not resurrect a phantom session row
    expect(
      await exec.select(
        "SELECT COUNT(*) AS c FROM running_session WHERE singleton = 1",
      ),
    ).toEqual([{ c: 0 }]);
  });

  it("stop: the running entry's key lands on the entry UPPERCASE-normalized, an invalid key is discarded", async () => {
    let t = Date.now();
    const { exec, timer } = await setup(() => t);

    await timer.start("focus", [], null);
    timer.setJiraKey("  abc-123 ");
    t += 60_000;
    timer.stop();
    await flush();
    let rows = await exec.select("SELECT jira_key FROM time_entries");
    expect(rows).toEqual([{ jira_key: "ABC-123" }]);

    await timer.start("second", [], null);
    timer.setJiraKey("no key");
    t += 60_000;
    timer.stop();
    await flush();
    rows = await exec.select("SELECT jira_key FROM time_entries ORDER BY id");
    expect(rows).toEqual([{ jira_key: "ABC-123" }, { jira_key: null }]);
  });

  it("live edits: setDescription/setTags/setProject mutate the running entry", async () => {
    const { timer } = await setup();
    await timer.start("old", [1], 2);

    timer.setDescription("new");
    timer.setTags([3, 4]);
    timer.setProject(null);

    expect(timer.running()).toEqual({
      description: "new",
      startedAt: expect.any(Number),
      projectId: null,
      tagIds: [3, 4],
      token: expect.any(String),
      jiraKey: "",
    });
  });

  it("idle setters write the draft; start() with no args promotes it (trimmed) and resets it", async () => {
    let t = Date.parse("2026-03-01T08:00:00+00:00");
    const { exec, timer } = await setup(() => t);
    const tags = await exec.select<{ id: number }>(
      "INSERT INTO tags (label, color) VALUES ('a', NULL), ('b', NULL) RETURNING id",
    );
    const project = (
      await exec.select<{ id: number }>(
        "INSERT INTO projects (name) VALUES ('p') RETURNING id",
      )
    )[0];

    timer.setDescription("  focus  ");
    timer.setTags(tags.map((x) => x.id));
    timer.setProject(project.id);
    expect(timer.description()).toBe("  focus  "); // untrimmed until start
    expect(timer.tagIds()).toEqual(tags.map((x) => x.id));
    expect(timer.projectId()).toBe(project.id);

    t += 1000;
    await timer.start(); // no args: promotes the draft
    expect(timer.running()).toEqual({
      description: "focus",
      startedAt: t,
      projectId: project.id,
      tagIds: tags.map((x) => x.id),
      token: expect.any(String),
      jiraKey: "",
    });

    timer.setDescription("running edit"); // routes to the running entry, not the draft
    expect(timer.description()).toBe("running edit");
    timer.stop();
    await flush();

    expect(timer.description()).toBe(""); // start() reset the draft
    expect(timer.tagIds()).toEqual([]);
    expect(timer.projectId()).toBe(null);

    const rows = await exec.select<{
      description: string;
      project_id: number | null;
    }>("SELECT description, project_id FROM time_entries");
    expect(rows).toEqual([
      { description: "running edit", project_id: project.id },
    ]);
    expect(await exec.select("SELECT tag_id FROM entry_tags")).toEqual(
      tags.map((x) => ({ tag_id: x.id })),
    );

    // an empty draft still starts and persists an empty description
    await timer.start();
    timer.stop();
    await flush();
    expect(await exec.select("SELECT description FROM time_entries")).toEqual([
      { description: "running edit" },
      { description: "" },
    ]);
  });

  const sessionRow = async (
    exec: NodeSqliteExecutor,
  ): Promise<{
    description: string;
    tag_ids: string;
    project_id: number | null;
    started_at: number;
  } | null> =>
    (
      await exec.select(
        "SELECT description, tag_ids, project_id, started_at FROM running_session",
      )
    )[0] ?? null;

  it("start: running entry written to the session table; setProject updates the row", async () => {
    const { exec, timer } = await setup();
    await timer.start("focus", [1, 2], 3);

    expect(await sessionRow(exec)).toEqual({
      description: "focus",
      tag_ids: "[1,2]",
      project_id: 3,
      started_at: timer.running()!.startedAt,
    });

    timer.setProject(5);
    expect((await sessionRow(exec))!.project_id).toBe(5);

    timer.stop();
    await flush();
  });

  it("stop: entry lands and the session row is cleared", async () => {
    const { exec, timer } = await setup();
    await timer.start("focus", [], null);
    timer.stop();
    await flush();

    expect(await exec.select("SELECT COUNT(*) AS c FROM time_entries")).toEqual(
      [{ c: 1 }],
    );
    expect(
      await exec.select("SELECT COUNT(*) AS c FROM running_session"),
    ).toEqual([{ c: 0 }]);
  });

  it("start while running: old entry persisted, session row swapped to the new run", async () => {
    const { exec, timer } = await setup();
    await timer.start("focus", [1], null);
    await timer.start("follow-up", [2], null);
    await wait(50);

    expect(timer.running()).toEqual({
      description: "follow-up",
      startedAt: expect.any(Number),
      projectId: null,
      tagIds: [2],
      token: expect.any(String),
      jiraKey: "",
    });
    const rows = await exec.select<{ description: string }>(
      "SELECT description FROM time_entries",
    );
    expect(rows.map((r) => r.description)).toEqual(["focus"]);
    // the new run owns the session row — the stale clear from the stop must not wipe it
    expect((await sessionRow(exec))!.description).toBe("follow-up");

    timer.stop();
    await flush();
  });

  it("restore: reseeds the running entry from the session row and resumes the clock", async () => {
    let t = Date.parse("2026-02-01T09:00:00+00:00");
    const { exec, timer } = await setup(() => t);
    await exec.execute(
      "INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at) VALUES (1, 'resumed', '[]', NULL, ?)",
      [t - 60_000],
    );

    await timer.restore();
    expect(timer.running()).toEqual({
      description: "resumed",
      startedAt: t - 60_000,
      projectId: null,
      tagIds: [],
      token: expect.any(String),
      jiraKey: "",
    });

    t += 30_000;
    timer.tick();
    expect(timer.elapsed()).toBe(90_000); // 60 s before + 30 s after restore

    timer.stop();
    await flush();
  });

  it("restore: a session whose entry already landed is consumed, not re-run (crash between create and clear)", async () => {
    const { exec, timer } = await setup();
    // Crash state: stop() wrote the entry (carrying the run's token as
    // idempotency key) but died before the session row was cleared.
    await exec.execute(
      "INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at, token) VALUES (1, 'crashed', '[]', NULL, 1700000000000, 'tok-1')",
    );
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration, idempotency_key) VALUES ('crashed', '2026-02-01T09:00:00+00:00', 60, 'tok-1')",
    );

    await timer.restore();
    expect(timer.running()).toBeNull(); // nothing to resume — the entry is in the ledger
    expect(await sessionRow(exec)).toBeNull(); // the stale session was consumed
  });

  it("restore: a legacy session row without a token still resumes and is re-tokenized", async () => {
    let t = Date.parse("2026-02-01T09:00:00+00:00");
    const { exec, timer } = await setup(() => t);
    await exec.execute(
      "INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at) VALUES (1, 'legacy', '[]', NULL, ?)",
      [t - 60_000],
    );

    await timer.restore();
    expect(timer.running()?.description).toBe("legacy");
    const rows = await exec.select<{ token: string }>(
      "SELECT token FROM running_session WHERE singleton = 1",
    );
    expect(rows[0].token).not.toBe(""); // its stop can now be crash-safe

    timer.stop();
    await flush();
  });

  it("stop: the written entry carries the run's token as idempotency key", async () => {
    const { exec, timer } = await setup();
    await timer.start("focus", [], null);
    const token = timer.running()!.token;
    expect(token).not.toBe("");

    timer.stop();
    await flush();
    const rows = await exec.select<{ key: string | null }>(
      "SELECT idempotency_key AS key FROM time_entries",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe(token);
  });

  it("restore: corrupt row shape is dropped, nothing runs, no throw", async () => {
    const { exec, timer } = await setup();
    await exec.execute(
      "INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at) VALUES (1, 'resumed', 'not json {', NULL, 0)",
    );

    await expect(timer.restore()).resolves;
    expect(timer.running()).toBeNull();
    expect(await sessionRow(exec)).toBeNull(); // the row was dropped, not just ignored
  });

  it("restore: no-op while already running", async () => {
    const { timer } = await setup();
    await timer.start("live", [], null);

    await timer.restore();
    expect(timer.running()?.description).toBe("live");

    timer.stop();
    await flush();
  });

  it("restore: a timer started while the session read is in flight wins over the stale row", async () => {
    let resolveGet!: (entry: RunningEntry | null) => void;
    const fakeSession = {
      get: () =>
        new Promise<RunningEntry | null>((resolve) => (resolveGet = resolve)),
      save: () => Promise.resolve(),
      clear: () => Promise.resolve(),
    };
    const exec = new NodeSqliteExecutor();
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [
        { provide: EXECUTOR, useValue: exec },
        { provide: SessionService, useValue: fakeSession },
      ],
    }).compileComponents();
    const timer = TestBed.inject(Timer);

    const restored = timer.restore(); // in flight…
    timer.start("fresh", [], null); // …user starts before the read resolves
    resolveGet({
      description: "stale",
      startedAt: Date.now(),
      projectId: null,
      tagIds: [],
      token: "stale-token",
    });
    await restored;

    expect(timer.running()?.description).toBe("fresh");

    timer.stop();
    await flush();
  });

  it("persist failure is logged with context, not a bare error", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const fakeSession = {
      get: () => Promise.resolve(null),
      save: () => Promise.reject(new Error("disk full")),
      clear: () => Promise.resolve(),
    };
    const exec = new NodeSqliteExecutor();
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [
        { provide: EXECUTOR, useValue: exec },
        { provide: SessionService, useValue: fakeSession },
      ],
    }).compileComponents();
    const timer = TestBed.inject(Timer);

    timer.start("focus", [], null); // the session save is in flight (fire-and-forget API)
    await flush();

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("session"),
      expect.any(Error),
    );
    expect(timer.running()).toBeNull(); // no row landed, so the run never went live

    timer.stop(); // idle: no-op, nothing persisted
    await flush();
    expect(await exec.select("SELECT COUNT(*) AS c FROM time_entries")).toEqual(
      [{ c: 0 }],
    );
  });

  it("stop failure is logged with context, not a bare error", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const real = new NodeSqliteExecutor();
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [
        {
          provide: EXECUTOR,
          useValue: {
            select: real.select.bind(real),
            // every write fails: entries.create dies in the tag writes
            execute: () => Promise.reject(new Error("disk full")),
          },
        },
        {
          provide: SessionService,
          useValue: {
            get: () => Promise.resolve(null),
            save: () => Promise.resolve(),
            clear: () => Promise.resolve(),
          },
        },
      ],
    }).compileComponents();
    const timer = TestBed.inject(Timer);

    await timer.start("focus", [], null);
    timer.stop(); // entries.create rejects → the chain's catch runs
    await flush();

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("entry"),
      expect.any(Error),
    );
  });

  it("describeSuggestions: filter, dedupe (description, project), most recent first, top 10", () => {
    const e = (description: string, projectId: number | null): TimeEntry => ({
      id: 0,
      description,
      startedAt: "2026-01-01T09:00:00+00:00",
      duration: 60,
      projectId,
      tagIds: [],
      jiraKey: null,
      jiraIssueKey: null,
      jiraWorklogId: null,
      jiraIssueId: null,
      jiraSyncedAt: null,
      updatedAt: null,
    });
    const entries = [
      e("test A", 1), // newest
      e("test A", null), // same desc, different project: second row
      e("test A", 1), // duplicate pair: dropped
      e("  test A  ", 1), // trim, then duplicate: dropped
      e("Testing B", null),
      e("other", null), // no match
    ];

    const s = describeSuggestions("test", entries);
    expect(s.map((x) => x.description + "\u0000" + (x.projectId ?? 0))).toEqual(
      ["test A\u00001", "test A\u00000", "Testing B\u00000"],
    );

    // the function normalizes the query itself; call sites pass it raw
    expect(
      describeSuggestions("  TEST ", entries).map((x) => x.description),
    ).toEqual(["test A", "test A", "Testing B"]);

    expect(describeSuggestions("", entries)).toEqual([]);
    expect(describeSuggestions("   ", entries)).toEqual([]);

    const many: TimeEntry[] = Array.from({ length: 12 }, (_, i) =>
      e(`work ${i}`, null),
    );
    expect(describeSuggestions("work", many)).toHaveLength(10);
  });

  it("setStartedAt: re-anchors a running entry; elapsed counts from the new start", async () => {
    let t = Date.parse("2026-01-15T10:00:00+00:00");
    const { exec, timer } = await setup(() => t);

    await timer.start("focus", [], null);
    t += 30_000; // 30 s of "editing" since the original start
    const newStart = t - 60_000; // backdate one minute
    timer.setStartedAt(newStart);
    await flush(); // the re-persist of the session row is async

    expect(timer.running()?.startedAt).toBe(newStart);
    expect(timer.elapsed()).toBe(60_000); // 30 s editing + 30 s before that
    expect(
      await exec.select(
        "SELECT started_at FROM running_session WHERE singleton = 1",
      ),
    ).toEqual([{ started_at: newStart }]);

    t += 5_000;
    timer.tick();
    expect(timer.elapsed()).toBe(65_000);

    // idle: no-op
    timer.stop();
    await flush();
    timer.setStartedAt(123);
    expect(timer.running()).toBeNull();
    expect(timer.elapsed()).toBe(0);
  });

  it("start: the session row lands before the run goes live (no crash window)", async () => {
    let resolveSave!: () => void;
    const fakeSession = {
      get: () => Promise.resolve(null),
      save: () => new Promise<void>((resolve) => (resolveSave = resolve)),
      clear: () => Promise.resolve(),
    };
    const exec = new NodeSqliteExecutor();
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [
        { provide: EXECUTOR, useValue: exec },
        { provide: SessionService, useValue: fakeSession },
      ],
    }).compileComponents();
    const timer = TestBed.inject(Timer);

    const started = timer.start("focus", [], null); // the save is in flight…
    expect(timer.running()).toBeNull(); // …so the run is not live yet (a crash here loses nothing)
    resolveSave();
    await started; // the row landed → the run goes live

    expect(timer.running()?.description).toBe("focus");
    timer.stop();
    await flush();
    expect(await exec.select("SELECT COUNT(*) AS c FROM time_entries")).toEqual(
      [{ c: 1 }],
    );
  });

  it("overlapping starts coalesce: the last call wins, one row, one run", async () => {
    const { exec, timer } = await setup();

    const first = timer.start("first");
    const second = timer.start("second"); // still idle: supersedes the first
    await first; // the superseded start saved its row, but must not go live
    expect(timer.running()?.description).toBe("second");
    await second;

    expect(timer.running()).toEqual({
      description: "second",
      startedAt: expect.any(Number),
      projectId: null,
      tagIds: [],
      token: expect.any(String),
      jiraKey: "",
    });
    // the row holds the last value too — the row and the signal agree
    expect(await sessionRow(exec)).toEqual({
      description: "second",
      tag_ids: "[]",
      project_id: null,
      started_at: timer.running()!.startedAt,
    });

    timer.stop();
    await flush();
  });

  it("stop: the entry is written from the session row, not the in-memory copy", async () => {
    let t = Date.parse("2026-01-15T10:00:00+00:00");
    const fakeSession = {
      get: () =>
        Promise.resolve({
          description: "row version",
          startedAt: t - 60_000,
          projectId: null,
          tagIds: [],
          token: "tok-row",
          jiraKey: "",
        }),
      save: () => Promise.resolve(),
      clear: () => Promise.resolve(),
    };
    const exec = new NodeSqliteExecutor();
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [
        { provide: EXECUTOR, useValue: exec },
        { provide: TIMER_CLOCK, useValue: () => t },
        { provide: SessionService, useValue: fakeSession },
      ],
    }).compileComponents();
    const timer = TestBed.inject(Timer);

    await timer.start("mem version", [], null); // in memory: "mem version"
    t += 60_000;
    timer.stop(); // the row is the source of truth…
    await flush(); // …so the entry carries the row's fields

    const rows = await exec.select<{ description: string; key: string | null }>(
      "SELECT description, idempotency_key AS key FROM time_entries",
    );
    expect(rows).toEqual([{ description: "row version", key: "tok-row" }]);
  });
});
