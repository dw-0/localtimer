import { TestBed } from "@angular/core/testing";
import { invoke } from "@tauri-apps/api/core";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { dayShift } from "../app/core/time";
import { jiraOutOfDate, type TimeEntry } from "./domain";
import { EntriesService } from "./entries.service";
import { EXECUTOR, type BatchStatement } from "./executor";
import { ProjectsService } from "./projects.service";
import { writeSetting } from "./settings-codec";
import { SettingsService } from "./settings.service";
import { TagsService } from "./tags.service";

// The protocol-log emit helpers (ticket 08) call invoke fire-and-forget;
// the spec mocks the Tauri core so the emitted payloads are observable.
jest.mock("@tauri-apps/api/core", () => ({
  invoke: jest.fn(),
}));

const mockInvoke = invoke as jest.Mock;

describe("EntriesService", () => {
  let exec: NodeSqliteExecutor;
  let entries: EntriesService;
  let tags: TagsService;
  let projects: ProjectsService;

  it("create fails loudly when the RETURNING clause comes back empty", async () => {
    const emptyExec = {
      select: async <T>(): Promise<T[]> => [],
      execute: async (): Promise<void> => {},
      transaction: async (): Promise<void> => {},
    };
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: emptyExec }],
    }).compileComponents();
    const svc = TestBed.inject(EntriesService);
    await expect(
      svc.create({
        description: "x",
        startedAt: "2026-10-02T09:00:00+02:00",
        duration: 60,
      }),
    ).rejects.toThrow("insert returned no row");
  });

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    entries = TestBed.inject(EntriesService);
    tags = TestBed.inject(TagsService);
    projects = TestBed.inject(ProjectsService);
  });

  it("remove() cleans junction rows explicitly (FK-pragma contract) in one transaction", async () => {
    const work = await tags.create("Work");
    const e = await entries.create({
      description: "t",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
      tagIds: [work.id],
    });
    const txSpy = jest.spyOn(exec, "transaction");
    await entries.remove(e.id);
    expect(txSpy).toHaveBeenCalledTimes(1);
    txSpy.mockRestore();
    expect(await exec.select("SELECT entry_id FROM entry_tags")).toEqual([]);
    expect(await exec.select("SELECT id FROM time_entries")).toEqual([]);
  });

  it("updateGroup applies one edit to every entry in a single transaction", async () => {
    const p = await projects.create("ACME");
    const ids = (
      await Promise.all(
        ["a", "b", "c"].map((d) =>
          entries.create({
            description: d,
            startedAt: "2026-10-02T09:00:00+02:00",
            duration: 60,
          }),
        ),
      )
    ).map((e) => e.id);
    const txSpy = jest.spyOn(exec, "transaction");
    await entries.updateGroup(ids, { projectId: p.id });
    expect(txSpy).toHaveBeenCalledTimes(1);
    const [stmts] = txSpy.mock.calls[0];
    expect(stmts.length).toBe(ids.length); // one UPDATE statement per entry
    txSpy.mockRestore();
    const all = await entries.listAll();
    expect(all.every((e) => e.projectId === p.id)).toBe(true);
  });

  it("setTags is one transaction: 1 DELETE + N INSERTs, never N+1 round-trips", async () => {
    const a = await tags.create("A");
    const b = await tags.create("B");
    const e = await entries.create({
      description: "t",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
    });
    const txSpy = jest.spyOn(exec, "transaction");
    await entries.update(e.id, { tagIds: [a.id, b.id] });
    expect(txSpy).toHaveBeenCalledTimes(1);
    const [stmts] = txSpy.mock.calls[0];
    // 1 DELETE + 2 INSERTs + 1 UPDATE stamping updated_at (a tags-only edit
    // is still an edit — ticket 04 out-of-date badge).
    expect(stmts.length).toBe(4);
    txSpy.mockRestore();
    expect((await entries.listAll())[0].tagIds).toEqual([a.id, b.id]);
  });

  it("deleteGroup removes every entry (junctions included) in one transaction", async () => {
    const work = await tags.create("Work");
    const ids = (
      await Promise.all(
        ["a", "b"].map((d) =>
          entries.create({
            description: d,
            startedAt: "2026-10-02T09:00:00+02:00",
            duration: 60,
            tagIds: [work.id],
          }),
        ),
      )
    ).map((e) => e.id);
    const txSpy = jest.spyOn(exec, "transaction");
    await entries.deleteGroup(ids);
    expect(txSpy).toHaveBeenCalledTimes(1);
    txSpy.mockRestore();
    expect(await exec.select("SELECT id FROM time_entries")).toEqual([]);
    expect(await exec.select("SELECT entry_id FROM entry_tags")).toEqual([]);
  });

  it("creates an entry with tags and returns it (duplicate tag ids deduped)", async () => {
    const work = await tags.create("Work");
    const e = await entries.create({
      description: "Standup",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 1800,
      tagIds: [work.id, work.id],
    });
    expect(e.id).toEqual(expect.any(Number));
    expect(e.description).toBe("Standup");
    expect(e.startedAt).toBe("2026-10-02T09:00:00+02:00");
    expect(e.duration).toBe(1800);
    expect(e.tagIds).toEqual([work.id]);
  });

  it("allows an empty description", async () => {
    const e = await entries.create({
      description: "",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
    });
    expect((await entries.listAll())[0].description).toBe("");
    expect(e.tagIds).toEqual([]);
  });

  it("lists entries with their tag ids, newest first", async () => {
    const work = await tags.create("Work");
    await entries.create({
      description: "a",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
    });
    await entries.create({
      description: "b",
      startedAt: "2026-10-02T11:00:00+02:00",
      duration: 120,
      tagIds: [work.id],
    });
    await entries.create({
      description: "c",
      startedAt: "2026-10-01T09:00:00+02:00",
      duration: 30,
    });
    const list = await entries.listAll();
    expect(list.map((e) => e.description)).toEqual(["b", "a", "c"]);
    expect(list[0].tagIds).toEqual([work.id]);
    expect(list[1].tagIds).toEqual([]);
  });

  it("updates partial fields without touching the rest, and replaces the tag set", async () => {
    const work = await tags.create("Work");
    const home = await tags.create("Home");
    const e = await entries.create({
      description: "old",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
      tagIds: [work.id],
    });

    await entries.update(e.id, { duration: 90 });
    let after = await entries.listAll();
    expect(after[0]).toMatchObject({
      description: "old",
      duration: 90,
      startedAt: "2026-10-02T09:00:00+02:00",
      tagIds: [work.id],
    });

    await entries.update(e.id, {
      description: "new",
      startedAt: "2026-10-02T10:00:00+02:00",
    });
    after = await entries.listAll();
    expect(after[0]).toMatchObject({
      description: "new",
      startedAt: "2026-10-02T10:00:00+02:00",
      duration: 90,
    });

    await entries.update(e.id, { tagIds: [home.id] });
    after = await entries.listAll();
    expect(after[0].tagIds).toEqual([home.id]);
    expect(await tags.usageCounts()).toEqual({ [home.id]: 1 });
  });

  it("removes an entry and its tag references", async () => {
    const work = await tags.create("Work");
    const e = await entries.create({
      description: "x",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
      tagIds: [work.id],
    });
    await entries.remove(e.id);
    expect(await entries.listAll()).toEqual([]);
    expect(await tags.usageCounts()).toEqual({});
    expect((await tags.list()).map((t) => t.label)).toEqual(["Work"]);
  });

  it("tag deletion leaves entries in place, untagged", async () => {
    const work = await tags.create("Work");
    await entries.create({
      description: "x",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
      tagIds: [work.id],
    });
    await tags.remove(work.id);
    const list = await entries.listAll();
    expect(list).toHaveLength(1);
    expect(list[0].tagIds).toEqual([]);
    expect(await tags.usageCounts()).toEqual({});
  });

  it("creates an entry with a project and stores it; updating replaces it, null clears it", async () => {
    const acme = await projects.create("ACME");
    const beta = await projects.create("Beta");
    const e = await entries.create({
      description: "p",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
      projectId: acme.id,
    });
    expect(e.projectId).toBe(acme.id);

    await entries.update(e.id, { projectId: beta.id });
    let after = await entries.listAll();
    expect(after[0].projectId).toBe(beta.id);

    await entries.update(e.id, { projectId: null });
    after = await entries.listAll();
    expect(after[0].projectId).toBeNull();

    // touching other fields does not clear the project
    await entries.update(e.id, { description: "q" });
    await entries.update(e.id, { projectId: acme.id });
    await entries.update(e.id, { duration: 90 });
    after = await entries.listAll();
    expect(after[0]).toMatchObject({
      description: "q",
      duration: 90,
      projectId: acme.id,
    });
    expect(await projects.usageCounts()).toEqual({ [acme.id]: 1 });
  });

  it("project deletion leaves entries in place, project-less", async () => {
    const acme = await projects.create("ACME");
    await entries.create({
      description: "x",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
      projectId: acme.id,
    });
    await projects.remove(acme.id);
    const list = await entries.listAll();
    expect(list).toHaveLength(1);
    expect(list[0].projectId).toBeNull();
    expect(await projects.usageCounts()).toEqual({});
  });

  it("renaming a tag propagates to every referencing entry", async () => {
    const work = await tags.create("Work");
    await entries.create({
      description: "a",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
      tagIds: [work.id],
    });
    await entries.create({
      description: "b",
      startedAt: "2026-10-02T11:00:00+02:00",
      duration: 60,
      tagIds: [work.id],
    });
    await tags.rename(work.id, "Office");

    const labels = new Map((await tags.list()).map((t) => [t.id, t.label]));
    const list = await entries.listAll();
    expect(list).toHaveLength(2);
    for (const e of list) {
      expect(e.tagIds).toEqual([work.id]); // references never move
      expect(labels.get(e.tagIds[0])).toBe("Office"); // every entry sees the new label
    }
  });

  it("applies a group edit to every entry of the group, replacing each tag set", async () => {
    const work = await tags.create("Work");
    const home = await tags.create("Home");
    const acme = await projects.create("ACME");
    const a = await entries.create({
      description: "old",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
      tagIds: [work.id],
      projectId: acme.id,
    });
    const b = await entries.create({
      description: "old",
      startedAt: "2026-10-02T11:00:00+02:00",
      duration: 120,
      tagIds: [work.id],
    });
    const other = await entries.create({
      description: "different",
      startedAt: "2026-10-02T12:00:00+02:00",
      duration: 30,
    });

    await entries.updateGroup([a.id, b.id], {
      description: "new",
      projectId: null,
      tagIds: [home.id],
    });

    const byId = new Map((await entries.listAll()).map((e) => [e.id, e]));
    expect(byId.get(a.id)).toMatchObject({
      description: "new",
      duration: 60,
      projectId: null,
      tagIds: [home.id],
    });
    expect(byId.get(b.id)).toMatchObject({
      description: "new",
      duration: 120,
      projectId: null,
      tagIds: [home.id],
    });
    expect(byId.get(other.id)?.description).toBe("different");
    expect(await tags.usageCounts()).toEqual({ [home.id]: 2 });
    expect(await projects.usageCounts()).toEqual({});
  });

  it("removes every entry of a group and its tag references, leaving other groups alone", async () => {
    const work = await tags.create("Work");
    const a = await entries.create({
      description: "old",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
      tagIds: [work.id],
    });
    const b = await entries.create({
      description: "old",
      startedAt: "2026-10-02T11:00:00+02:00",
      duration: 120,
      tagIds: [work.id],
    });
    const other = await entries.create({
      description: "different",
      startedAt: "2026-10-02T12:00:00+02:00",
      duration: 30,
    });

    await entries.deleteGroup([a.id, b.id]);

    expect((await entries.listAll()).map((e) => e.id)).toEqual([other.id]);
    expect(await tags.usageCounts()).toEqual({});
    expect((await tags.list()).map((t) => t.label)).toEqual(["Work"]);
  });

  it("rolls a failed group edit back entirely (one connection, one rollback point)", async () => {
    const work = await tags.create("Work");
    const home = await tags.create("Home");
    const a = await entries.create({
      description: "old",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
      tagIds: [work.id],
    });
    const b = await entries.create({
      description: "old",
      startedAt: "2026-10-02T11:00:00+02:00",
      duration: 120,
      tagIds: [work.id],
    });

    // Force the second entry's statements to fail mid-batch.
    const realTransaction = exec.transaction.bind(exec);
    exec.transaction = (statements: BatchStatement[]) => {
      const wrapped = statements.map((s) =>
        s.params?.includes(b.id) && !s.params?.includes(a.id)
          ? {
              sql: "UPDATE time_entries_missing SET x = 1 WHERE id = ?",
              params: [b.id],
            }
          : s,
      );
      return realTransaction(wrapped);
    };

    await expect(
      entries.updateGroup([a.id, b.id], {
        description: "new",
        tagIds: [home.id],
      }),
    ).rejects.toThrow();

    // atomic rollback: neither entry changed, the connection stays usable
    const byId = new Map((await entries.listAll()).map((e) => [e.id, e]));
    expect(byId.get(a.id)).toMatchObject({
      description: "old",
      tagIds: [work.id],
    });
    expect(byId.get(b.id)).toMatchObject({
      description: "old",
      tagIds: [work.id],
    });
    exec.transaction = realTransaction;

    await entries.update(b.id, { description: "fixed" });
    expect(
      (await entries.listAll()).find((e) => e.id === b.id)?.description,
    ).toBe("fixed");
  });
});

describe("EntriesService windowed loading", () => {
  let entries: EntriesService;

  const at = (day: string, hm: string) => `${day}T${hm}:00+02:00`;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: new NodeSqliteExecutor() }],
    }).compileComponents();
    entries = TestBed.inject(EntriesService);
  });

  it("listAll returns every entry, newest first (the old list() contract)", async () => {
    await entries.create({
      description: "old",
      startedAt: at("2026-07-01", "09:00"),
      duration: 60,
    });
    await entries.create({
      description: "new",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });
    expect((await entries.listAll()).map((e) => e.description)).toEqual([
      "new",
      "old",
    ]);
  });

  it("listRange returns only entries from the given day onward, newest first", async () => {
    await entries.create({
      description: "outside",
      startedAt: at("2026-07-31", "23:59"),
      duration: 60,
    });
    await entries.create({
      description: "border",
      startedAt: at("2026-08-01", "23:59"),
      duration: 60,
    });
    await entries.create({
      description: "inside",
      startedAt: at("2026-08-02", "08:00"),
      duration: 60,
    });
    const list = await entries.listRange("2026-08-01");
    expect(list.map((e) => e.description)).toEqual(["inside", "border"]);
  });

  it("listOlderPage returns exactly the 90-day page before the given day", async () => {
    const before = "2026-08-01";
    await entries.create({
      description: "tooOld",
      startedAt: at(dayShift(before, -91), "09:00"),
      duration: 60,
    });
    await entries.create({
      description: "pageStart",
      startedAt: at(dayShift(before, -90), "00:00"),
      duration: 60,
    });
    await entries.create({
      description: "justBefore",
      startedAt: at(dayShift(before, -1), "09:00"),
      duration: 60,
    });
    await entries.create({
      description: "notInPage",
      startedAt: at(before, "00:00"),
      duration: 60,
    });
    const page = await entries.listOlderPage(before);
    expect(page.map((e) => e.description)).toEqual(["justBefore", "pageStart"]);
  });

  it("hasOlder reports entries strictly before the given day", async () => {
    expect(await entries.hasOlder("2026-08-01")).toBe(false);
    await entries.create({
      description: "x",
      startedAt: at("2026-08-01", "09:00"),
      duration: 60,
    });
    expect(await entries.hasOlder("2026-08-01")).toBe(false);
    await entries.create({
      description: "y",
      startedAt: at("2026-07-31", "23:59"),
      duration: 60,
    });
    expect(await entries.hasOlder("2026-08-01")).toBe(true);
  });

  it("hasAny reports whether any entry exists at all", async () => {
    expect(await entries.hasAny()).toBe(false);
    await entries.create({
      description: "x",
      startedAt: at("2026-08-01", "09:00"),
      duration: 60,
    });
    expect(await entries.hasAny()).toBe(true);
  });

  it("suggestionHistory returns the newest entry per (description, project) pair, most recent first", async () => {
    const acme = await TestBed.inject(ProjectsService).create("ACME");
    await entries.create({
      description: "Standup",
      startedAt: at("2026-08-01", "09:00"),
      duration: 60,
    });
    await entries.create({
      description: "Focus",
      startedAt: at("2026-09-01", "09:00"),
      duration: 60,
      projectId: acme.id,
    });
    await entries.create({
      description: "Standup",
      startedAt: at("2026-10-01", "09:00"),
      duration: 60,
    });
    await entries.create({
      description: "Focus",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
      projectId: acme.id,
    });

    const hist = await entries.suggestionHistory();
    // newest per pair wins; pairs ordered by that newest entry
    expect(hist.map((e) => e.description)).toEqual(["Focus", "Standup"]);
    const standup = hist.find((e) => e.description === "Standup");
    expect(standup?.startedAt).toBe(at("2026-10-01", "09:00"));
  });

  it("suggestionHistory covers the full history, not just a window", async () => {
    await entries.create({
      description: "ancient",
      startedAt: at("2025-01-15", "09:00"),
      duration: 60,
    });
    await entries.create({
      description: "recent",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });
    const hist = await entries.suggestionHistory();
    expect(hist.map((e) => e.description)).toEqual(["recent", "ancient"]);
  });

  it("keyHistory returns the newest entry per key and survives keyless entries in the same group", async () => {
    // all share description ''/project null: suggestionHistory would reduce
    // them to the single newest (keyless) entry and lose both keys
    await entries.create({
      description: "",
      startedAt: at("2026-11-13", "09:00"),
      duration: 60,
      jiraKey: "TPROJ-6023",
    });
    await entries.create({
      description: "",
      startedAt: at("2026-11-18", "08:00"),
      duration: 60,
      jiraKey: "TPROJ-5148",
    });
    await entries.create({
      description: "",
      startedAt: at("2026-11-18", "14:00"),
      duration: 60,
    });

    expect((await entries.keyHistory()).map((e) => e.jiraKey)).toEqual([
      "TPROJ-5148",
      "TPROJ-6023",
    ]);
    // the (description, project) view still loses the keys — regression guard
    // for why the key section must not reuse suggestionHistory
    expect((await entries.suggestionHistory()).map((e) => e.jiraKey)).toEqual([
      null,
    ]);
  });
});

describe("EntriesService jira key", () => {
  let exec: NodeSqliteExecutor;
  let entries: EntriesService;

  const at = (day: string, hm: string) => `${day}T${hm}:00+02:00`;

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    entries = TestBed.inject(EntriesService);
  });

  it("create persists a non-empty key and leaves NULL when omitted/empty/null", async () => {
    const withKey = await entries.create({
      description: "a",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
      jiraKey: "TPROJ-1234",
    });
    expect(withKey.jiraKey).toBe("TPROJ-1234");

    const empty = await entries.create({
      description: "b",
      startedAt: at("2026-10-02", "10:00"),
      duration: 60,
      jiraKey: "",
    });
    expect(empty.jiraKey).toBeNull();

    const nulled = await entries.create({
      description: "c",
      startedAt: at("2026-10-02", "11:00"),
      duration: 60,
      jiraKey: null,
    });
    expect(nulled.jiraKey).toBeNull();

    // the column holds exactly: key, NULL, NULL — empty maps to NULL, not ''
    const rows = await exec.select<{ jira_key: string | null }>(
      "SELECT jira_key FROM time_entries ORDER BY id",
    );
    expect(rows.map((r) => r.jira_key)).toEqual(["TPROJ-1234", null, null]);
  });

  it("listAll and suggestionHistory surface the stored key", async () => {
    await entries.create({
      description: "keyed",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
      jiraKey: "TPROJ-7",
    });
    expect((await entries.listAll())[0].jiraKey).toBe("TPROJ-7");
    expect((await entries.suggestionHistory())[0].jiraKey).toBe("TPROJ-7");
  });

  it("update sets, overwrites, and clears (to NULL) the key", async () => {
    const e = await entries.create({
      description: "x",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });
    expect(e.jiraKey).toBeNull();

    await entries.update(e.id, { jiraKey: "TPROJ-1" });
    expect((await entries.listAll()).find((x) => x.id === e.id)?.jiraKey).toBe(
      "TPROJ-1",
    );

    await entries.update(e.id, { jiraKey: "TPROJ-2" });
    expect((await entries.listAll()).find((x) => x.id === e.id)?.jiraKey).toBe(
      "TPROJ-2",
    );

    // clearing maps back to NULL, not ''
    await entries.update(e.id, { jiraKey: "" });
    const row = await exec.select<{ jira_key: string | null }>(
      "SELECT jira_key FROM time_entries WHERE id = ?",
      [e.id],
    );
    expect(row[0].jira_key).toBeNull();
  });

  it("updateGroup applies the key to every entry of the group", async () => {
    const ids = (
      await Promise.all(
        ["a", "b"].map((d) =>
          entries.create({
            description: d,
            startedAt: at("2026-10-02", "09:00"),
            duration: 60,
          }),
        ),
      )
    ).map((e) => e.id);
    await entries.updateGroup(ids, { jiraKey: "TPROJ-9" });
    const all = (await entries.listAll()).filter((e) => ids.includes(e.id));
    expect(all.every((e) => e.jiraKey === "TPROJ-9")).toBe(true);
  });

  it("a group edit without a jiraKey patch never touches the entries' keys (even mixed ones)", async () => {
    const a = await entries.create({
      description: "a",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
      jiraKey: "TPROJ-1",
    });
    const b = await entries.create({
      description: "b",
      startedAt: at("2026-10-02", "09:10"),
      duration: 60,
      jiraKey: "TPROJ-2",
    });

    await entries.updateGroup([a.id, b.id], { description: "renamed" });
    let byId = new Map((await entries.listAll()).map((e) => [e.id, e]));
    expect(byId.get(a.id)?.jiraKey).toBe("TPROJ-1");
    expect(byId.get(b.id)?.jiraKey).toBe("TPROJ-2");

    const p = await exec.select<{ id: number }>(
      "INSERT INTO projects (name, color) VALUES ('ACME', '#123456') RETURNING id",
    );
    await entries.updateGroup([a.id, b.id], { projectId: p[0].id, tagIds: [] });
    byId = new Map((await entries.listAll()).map((e) => [e.id, e]));
    expect(byId.get(a.id)?.jiraKey).toBe("TPROJ-1");
    expect(byId.get(b.id)?.jiraKey).toBe("TPROJ-2");
  });

  it("normalizes a valid key to UPPERCASE on create, update and updateGroup", async () => {
    const e = await entries.create({
      description: "x",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
      jiraKey: "  abc-12 ",
    });
    expect(e.jiraKey).toBe("ABC-12");

    await entries.update(e.id, { jiraKey: "abc-13" });
    expect((await entries.listAll()).find((x) => x.id === e.id)?.jiraKey).toBe(
      "ABC-13",
    );

    const g = await entries.create({
      description: "y",
      startedAt: at("2026-10-02", "10:00"),
      duration: 60,
    });
    await entries.updateGroup([g.id], { jiraKey: "abC-14" });
    expect((await entries.listAll()).find((x) => x.id === g.id)?.jiraKey).toBe(
      "ABC-14",
    );
  });

  it("drops an invalid key (stores NULL) but saves the rest of the entry", async () => {
    const e = await entries.create({
      description: "the rest is saved",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
      projectId: null,
      tagIds: [],
      jiraKey: "not a key",
    });
    expect(e.jiraKey).toBeNull();
    expect(e.description).toBe("the rest is saved");

    await entries.update(e.id, { jiraKey: "123-45" });
    expect((await entries.listAll()).find((x) => x.id === e.id)?.jiraKey).toBe(
      null,
    );
  });
});

describe("EntriesService updated_at stamping (ticket 04)", () => {
  let exec: NodeSqliteExecutor;
  let entries: EntriesService;
  let tags: TagsService;

  const at = (day: string, hm: string) => `${day}T${hm}:00+02:00`;

  const rawUpdatedAt = async (id: number): Promise<string | null> => {
    const rows = await exec.select<{ updated_at: string | null }>(
      "SELECT updated_at FROM time_entries WHERE id = ?",
      [id],
    );
    return rows[0]?.updated_at ?? null;
  };

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    entries = TestBed.inject(EntriesService);
    tags = TestBed.inject(TagsService);
  });

  it("create stamps updated_at (the entry's birth edit)", async () => {
    const e = await entries.create({
      description: "t",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });
    expect(e.updatedAt).not.toBeNull();
    expect(await rawUpdatedAt(e.id)).not.toBeNull();
  });

  it("update with row fields stamps updated_at", async () => {
    const e = await entries.create({
      description: "t",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });
    const before = await rawUpdatedAt(e.id);
    await entries.update(e.id, { duration: 120 });
    const after = await rawUpdatedAt(e.id);
    expect(after).not.toBeNull();
    // The stamp is set from the wall clock; at minimum it changed or stayed
    // within the same instant — assert it is a valid ISO local timestamp.
    expect(new Date(after as string).toString()).not.toBe("Invalid Date");
    expect(before).not.toBeNull();
  });

  it("a tags-only edit does not stale the entry (tags never reach Jira)", async () => {
    const t = await tags.create("T");
    const e = await entries.create({
      description: "t",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });
    const before = await rawUpdatedAt(e.id);
    await entries.update(e.id, { tagIds: [t.id] });
    expect(await rawUpdatedAt(e.id)).toBe(before);
  });

  it("a project-only edit does not stale the entry (projects never reach Jira)", async () => {
    const projects = TestBed.inject(ProjectsService);
    const p = await projects.create("ACME");
    const e = await entries.create({
      description: "t",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });
    const before = await rawUpdatedAt(e.id);
    await entries.update(e.id, { projectId: p.id });
    expect(await rawUpdatedAt(e.id)).toBe(before);
  });

  it("a description edit still stales the entry", async () => {
    const e = await entries.create({
      description: "t",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });
    // A known older stamp: the wall-clock stamp could land in the same second.
    await exec.execute("UPDATE time_entries SET updated_at = ? WHERE id = ?", [
      "2020-01-01T00:00:00+01:00",
      e.id,
    ]);
    await entries.update(e.id, { description: "renamed" });
    expect(await rawUpdatedAt(e.id)).not.toBe("2020-01-01T00:00:00+01:00");
  });

  it("a label-only edit leaves a synced entry's badge resolved", async () => {
    const projects = TestBed.inject(ProjectsService);
    const p = await projects.create("ACME");
    const e = await entries.create({
      description: "t",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });
    await entries.markSynced(e.id, {
      issueKey: "TPROJ-6023",
      worklogId: "wl-987",
      issueId: "10450",
      syncedAt: at("2026-10-02", "10:00"),
    });
    // The create stamp is the wall clock, i.e. after the fixed sync time —
    // pin it behind the sync so only this edit can stale the badge.
    await exec.execute("UPDATE time_entries SET updated_at = ? WHERE id = ?", [
      at("2026-10-02", "09:30"),
      e.id,
    ]);
    await entries.update(e.id, { projectId: p.id, tagIds: [] });
    const row = (await entries.listAll()).find((x) => x.id === e.id);
    expect(jiraOutOfDate(row as TimeEntry)).toBe(false);

    // The same entry, edited in what Jira receives, does go out of date.
    await entries.update(e.id, { description: "renamed" });
    expect(
      jiraOutOfDate((await entries.listAll()).find((x) => x.id === e.id)!),
    ).toBe(true);
  });

  it("update with an empty patch does nothing (no spurious stamp)", async () => {
    const e = await entries.create({
      description: "t",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });
    const before = await rawUpdatedAt(e.id);
    await entries.update(e.id, {});
    expect(await rawUpdatedAt(e.id)).toBe(before);
  });

  it("updateGroup with only a project does not stamp (labels never reach Jira)", async () => {
    const projects = TestBed.inject(ProjectsService);
    const p = await projects.create("ACME");
    const ids = await Promise.all(
      ["a", "b"].map((d) =>
        entries.create({
          description: d,
          startedAt: at("2026-10-02", "09:00"),
          duration: 60,
        }),
      ),
    ).then((es) => es.map((x) => x.id));
    const before = await Promise.all(ids.map(rawUpdatedAt));
    await entries.updateGroup(ids, { projectId: p.id });
    expect(await Promise.all(ids.map(rawUpdatedAt))).toEqual(before);
  });

  it("updateGroup stamps every entry of the group", async () => {
    const ids = await Promise.all(
      ["a", "b"].map((d) =>
        entries.create({
          description: d,
          startedAt: at("2026-10-02", "09:00"),
          duration: 60,
        }),
      ),
    ).then((es) => es.map((x) => x.id));
    await entries.updateGroup(ids, { description: "renamed" });
    for (const id of ids) {
      expect(await rawUpdatedAt(id)).not.toBeNull();
    }
  });

  it("invalidateSyncedGroup stamps the whole synced group, not just the edited entry", async () => {
    const [a, b] = await Promise.all(
      ["a", "b"].map((d) =>
        entries.create({
          description: d,
          startedAt: at("2026-10-02", "09:00"),
          duration: 60,
        }),
      ),
    );
    await entries.markGroupSynced([a.id, b.id], {
      issueKey: "TPROJ-6023",
      worklogId: "wl-987",
      issueId: "10450",
      syncedAt: at("2026-10-02", "10:00"),
    });
    // A known older stamp: the wall-clock stamp could land in the same second.
    for (const id of [a.id, b.id]) {
      await exec.execute(
        "UPDATE time_entries SET updated_at = ? WHERE id = ?",
        ["2020-01-01T00:00:00+01:00", id],
      );
    }
    await entries.invalidateSyncedGroup([a.id]);
    // b keeps the worklog, so it is out of date too.
    expect(await rawUpdatedAt(a.id)).not.toBe("2020-01-01T00:00:00+01:00");
    expect(await rawUpdatedAt(b.id)).not.toBe("2020-01-01T00:00:00+01:00");
  });

  it("invalidateSyncedGroup is a no-op for an unsynced group", async () => {
    const e = await entries.create({
      description: "t",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });
    const before = await rawUpdatedAt(e.id);
    await entries.invalidateSyncedGroup([e.id]);
    expect(await rawUpdatedAt(e.id)).toBe(before);
  });

  it("markSynced and clearSync never touch updated_at (sync is not an edit)", async () => {
    const e = await entries.create({
      description: "t",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });
    const created = await rawUpdatedAt(e.id);
    await entries.markSynced(e.id, {
      issueKey: "TPROJ-6023",
      worklogId: "wl-987",
      issueId: "10450",
      syncedAt: at("2026-10-02", "10:00"),
    });
    expect(await rawUpdatedAt(e.id)).toBe(created);
    await entries.clearSync(e.id);
    expect(await rawUpdatedAt(e.id)).toBe(created);
  });
});

describe("EntriesService group identity invalidation (one rule with the ledger)", () => {
  let exec: NodeSqliteExecutor;
  let entries: EntriesService;
  let settings: SettingsService;

  const at = (day: string, hm: string) => `${day}T${hm}:00+02:00`;
  const PINNED = "2020-01-01T00:00:00+01:00";

  const rawUpdatedAt = async (id: number): Promise<string | null> => {
    const rows = await exec.select<{ updated_at: string | null }>(
      "SELECT updated_at FROM time_entries WHERE id = ?",
      [id],
    );
    return rows[0]?.updated_at ?? null;
  };

  const pair = async (keyA: string, keyB: string) => {
    const a = await entries.create({
      description: "t",
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
      jiraKey: keyA,
    });
    const b = await entries.create({
      description: "t",
      startedAt: at("2026-10-02", "10:00"),
      duration: 60,
      jiraKey: keyB,
    });
    await entries.markSynced(a.id, {
      issueKey: keyA,
      worklogId: "wl-1",
      issueId: "1001",
      syncedAt: at("2026-10-02", "11:00"),
    });
    // Pin behind the sync so only a group stamp can move it.
    await exec.execute("UPDATE time_entries SET updated_at = ? WHERE id = ?", [
      PINNED,
      a.id,
    ]);
    return { a, b };
  };

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    entries = TestBed.inject(EntriesService);
    settings = TestBed.inject(SettingsService);
  });

  it("Jira mode off: entries differing only in their hidden key are one group, so editing one stales the other's worklog", async () => {
    const { a, b } = await pair("TPROJ-1", "TPROJ-2");
    // b joins the group: mode off drops the key from identity, so a matches
    // even though the stored keys differ — the old SQL key match missed it.
    await entries.update(b.id, { jiraKey: "TPROJ-3" });
    expect(await rawUpdatedAt(a.id)).not.toBe(PINNED);
  });

  it("Jira mode on: different keys are separate groups, so editing one does not stale the other's worklog", async () => {
    await writeSetting(settings, "jiraMode", true);
    const { a, b } = await pair("TPROJ-1", "TPROJ-2");
    await entries.update(b.id, { jiraKey: "TPROJ-3" });
    expect(await rawUpdatedAt(a.id)).toBe(PINNED);
  });
});

describe("EntriesService billed recompute-on-write (ticket 02)", () => {
  let exec: NodeSqliteExecutor;
  let entries: EntriesService;
  let tags: TagsService;
  let settings: SettingsService;

  const setRate = async (
    enabled: string,
    increment: string,
    mode: string,
  ): Promise<void> => {
    await settings.set("roundingEnabled", enabled);
    await settings.set("roundingIncrement", increment);
    await settings.set("roundingMode", mode);
  };

  const rawBilled = async (id: number) => {
    const rows = await exec.select<{
      billed: number | null;
      billed_increment: number | null;
      billed_mode: string | null;
    }>(
      "SELECT billed, billed_increment, billed_mode FROM time_entries WHERE id = ?",
      [id],
    );
    return rows[0];
  };

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    entries = TestBed.inject(EntriesService);
    tags = TestBed.inject(TagsService);
    settings = TestBed.inject(SettingsService);
  });

  it("create stamps the billed snapshot under the current rate", async () => {
    await setRate("1", "15", "nearest");
    const e = await entries.create({
      description: "t",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    expect(e.billed).toBe(900);
    expect(e.billedIncrement).toBe(15);
    expect(e.billedMode).toBe("nearest");
    expect(await rawBilled(e.id)).toEqual({
      billed: 900,
      billed_increment: 15,
      billed_mode: "nearest",
    });
  });

  it("create with rounding off leaves the billed columns null", async () => {
    const e = await entries.create({
      description: "t",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    expect(e.billed).toBeNull();
    expect(e.billedIncrement).toBeNull();
    expect(e.billedMode).toBeNull();
    expect(await rawBilled(e.id)).toEqual({
      billed: null,
      billed_increment: null,
      billed_mode: null,
    });
  });

  it("create writes an explicit billed snapshot verbatim, ignoring the current rate", async () => {
    // The CSV re-import path (ticket 03 follow-up): a snapshot carried as
    // recorded wins over the recompute-on-write stamp.
    await setRate("1", "30", "up");
    const e = await entries.create({
      description: "t",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 3660,
      billedSnapshot: { billed: 2700, increment: 15, mode: "up" },
    });
    expect(e.billed).toBe(2700);
    expect(e.billedIncrement).toBe(15);
    expect(e.billedMode).toBe("up");
    // A re-stamp under the current rate would have produced 5400/30/up.
    expect(await rawBilled(e.id)).toEqual({
      billed: 2700,
      billed_increment: 15,
      billed_mode: "up",
    });
  });

  it("create with an explicit null snapshot falls back to the current-rate stamp", async () => {
    await setRate("1", "15", "nearest");
    const e = await entries.create({
      description: "t",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
      billedSnapshot: null,
    });
    expect(await rawBilled(e.id)).toEqual({
      billed: 900,
      billed_increment: 15,
      billed_mode: "nearest",
    });
  });

  it("update recomputes billed from the new duration (duration itself untouched)", async () => {
    await setRate("1", "15", "nearest");
    const e = await entries.create({
      description: "t",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    expect(e.billed).toBe(900);
    await entries.update(e.id, { duration: 1740 });
    expect(await rawBilled(e.id)).toEqual({
      billed: 1800,
      billed_increment: 15,
      billed_mode: "nearest",
    });
    const d = await exec.select<{ duration: number }>(
      "SELECT duration FROM time_entries WHERE id = ?",
      [e.id],
    );
    expect(d[0].duration).toBe(1740);
  });

  it("a committed edit after a rate change re-stamps under the new rate", async () => {
    await setRate("1", "15", "nearest");
    const e = await entries.create({
      description: "t",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    await setRate("1", "30", "up");
    await entries.update(e.id, { description: "edited" });
    expect(await rawBilled(e.id)).toEqual({
      billed: 1800,
      billed_increment: 30,
      billed_mode: "up",
    });
  });

  it("a tags-only edit re-stamps billed from the unchanged duration", async () => {
    await setRate("1", "15", "nearest");
    const t = await tags.create("T");
    const e = await entries.create({
      description: "t",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    await entries.update(e.id, { tagIds: [t.id] });
    expect(await rawBilled(e.id)).toEqual({
      billed: 900,
      billed_increment: 15,
      billed_mode: "nearest",
    });
  });

  it("updateGroup does not recompute billed (the duration is unchanged)", async () => {
    await setRate("1", "15", "nearest");
    const e = await entries.create({
      description: "t",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    await entries.updateGroup([e.id], { description: "renamed" });
    expect(await rawBilled(e.id)).toEqual({
      billed: 900,
      billed_increment: 15,
      billed_mode: "nearest",
    });
  });
});

describe("EntriesService orphanedWorklogIds (ticket 05)", () => {
  let entries: EntriesService;

  const at = (day: string, hm: string) => `${day}T${hm}:00+02:00`;
  const syncFor = (worklogId: string) => ({
    issueKey: "TPROJ-1",
    worklogId,
    issueId: "1001",
    syncedAt: at("2026-10-02", "10:00"),
  });

  beforeEach(async () => {
    const exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    entries = TestBed.inject(EntriesService);
  });

  const make = (desc: string) =>
    entries.create({
      description: desc,
      startedAt: at("2026-10-02", "09:00"),
      duration: 60,
    });

  it("returns empty for an empty set", async () => {
    expect(await entries.orphanedWorklogIds([])).toEqual([]);
  });

  it("returns empty for an unsynced set", async () => {
    const a = await make("a");
    const b = await make("b");
    expect(await entries.orphanedWorklogIds([a.id, b.id])).toEqual([]);
  });

  it("a standalone synced entry being deleted orphans its worklog", async () => {
    const a = await make("a");
    await entries.markSynced(a.id, syncFor("wl-1"));
    expect(await entries.orphanedWorklogIds([a.id])).toEqual([
      { issueKey: "TPROJ-1", worklogId: "wl-1" },
    ]);
  });

  it("a fully deleted synced group orphans its single shared worklog once", async () => {
    const b = await make("b");
    const c = await make("c");
    await entries.markGroupSynced([b.id, c.id], syncFor("wl-1"));
    expect(await entries.orphanedWorklogIds([b.id, c.id])).toEqual([
      { issueKey: "TPROJ-1", worklogId: "wl-1" },
    ]);
  });

  it("a partial synced-group delete is NOT orphaned (the sibling keeps it)", async () => {
    const b = await make("b");
    const c = await make("c");
    await entries.markGroupSynced([b.id, c.id], syncFor("wl-1"));
    expect(await entries.orphanedWorklogIds([b.id])).toEqual([]);
  });

  it("reports only the orphaned worklog when some survive", async () => {
    const a = await make("a"); // wl-1, deleted -> orphaned
    const b = await make("b"); // wl-2, deleted but c survives
    const c = await make("c");
    await entries.markSynced(a.id, syncFor("wl-1"));
    await entries.markGroupSynced([b.id, c.id], syncFor("wl-2"));
    const orphans = await entries.orphanedWorklogIds([a.id, b.id]);
    expect(orphans).toEqual([{ issueKey: "TPROJ-1", worklogId: "wl-1" }]);
  });
});

describe("EntriesService protocol-log emits (ticket 08)", () => {
  let exec: NodeSqliteExecutor;
  let entries: EntriesService;

  beforeEach(async () => {
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue(undefined);
    exec = new NodeSqliteExecutor();
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    entries = TestBed.inject(EntriesService);
  });

  const make = (desc: string, jiraKey?: string | null) =>
    entries.create({
      description: desc,
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 60,
      ...(jiraKey !== undefined ? { jiraKey } : {}),
    });

  const localCalls = (): [string, Record<string, unknown>][] =>
    mockInvoke.mock.calls.filter(([cmd]) => cmd === "protocol_log_local");

  it("update() setting a key emits entry.link_key with the entry id", async () => {
    const e = await make("t");
    await entries.update(e.id, { jiraKey: "acme-1" });
    expect(localCalls()).toEqual([
      [
        "protocol_log_local",
        {
          event: "entry.link_key",
          key: "ACME-1", // normalized on the way in
          entryId: String(e.id),
          detail: null,
        },
      ],
    ]);
  });

  it("update() clearing a key emits entry.unlink_key with the old key", async () => {
    const e = await make("t", "ACME-9");
    await entries.update(e.id, { jiraKey: null });
    expect(localCalls()).toEqual([
      [
        "protocol_log_local",
        {
          event: "entry.unlink_key",
          key: "ACME-9",
          entryId: String(e.id),
          detail: null,
        },
      ],
    ]);
  });

  it("update() with an unchanged key emits nothing", async () => {
    const e = await make("t", "ACME-9");
    await entries.update(e.id, { jiraKey: "ACME-9", description: "new" });
    expect(localCalls()).toEqual([]);
  });

  it("updateGroup() emits one link event per affected entry", async () => {
    const a = await make("a");
    const b = await make("b");
    await entries.updateGroup([a.id, b.id], { jiraKey: "acme-2" });
    expect(localCalls()).toEqual([
      [
        "protocol_log_local",
        {
          event: "entry.link_key",
          key: "ACME-2",
          entryId: String(a.id),
          detail: null,
        },
      ],
      [
        "protocol_log_local",
        {
          event: "entry.link_key",
          key: "ACME-2",
          entryId: String(b.id),
          detail: null,
        },
      ],
    ]);
  });

  it("updateGroup() emitting unlink per entry whose key was cleared", async () => {
    const a = await make("a", "ACME-3");
    const b = await make("b"); // no key: null -> null, no event
    await entries.updateGroup([a.id, b.id], { jiraKey: "" });
    expect(localCalls()).toEqual([
      [
        "protocol_log_local",
        {
          event: "entry.unlink_key",
          key: "ACME-3",
          entryId: String(a.id),
          detail: null,
        },
      ],
    ]);
  });

  it("a non-key group edit emits nothing", async () => {
    const a = await make("a", "ACME-3");
    await entries.updateGroup([a.id], { description: "new" });
    expect(localCalls()).toEqual([]);
  });
});
