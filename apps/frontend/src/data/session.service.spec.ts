import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { EXECUTOR, type SqlParam } from "./executor";
import { SessionService } from "./session.service";

async function setup() {
  const exec = new NodeSqliteExecutor();
  await TestBed.configureTestingModule({
    providers: [{ provide: EXECUTOR, useValue: exec }],
  }).compileComponents();
  return { exec, session: TestBed.inject(SessionService) };
}

describe("SessionService (the running session's home)", () => {
  it("save→get round-trip: all fields incl. null projectId, empty tags, and the run token; overwrite on second save", async () => {
    const { exec, session } = await setup();
    expect(await session.get()).toBeNull();

    await session.save({
      description: "focus",
      startedAt: 1700000000000,
      projectId: null,
      tagIds: [],
      token: "run-1",
      jiraKey: "",
    });
    expect(await session.get()).toEqual({
      description: "focus",
      startedAt: 1700000000000,
      projectId: null,
      tagIds: [],
      token: "run-1",
      jiraKey: "",
    });

    await session.save({
      description: "edited",
      startedAt: 1700000060000,
      projectId: 7,
      tagIds: [1, 2],
      token: "run-2",
      jiraKey: "",
    });
    expect(await session.get()).toEqual({
      description: "edited",
      startedAt: 1700000060000,
      projectId: 7,
      tagIds: [1, 2],
      token: "run-2",
      jiraKey: "",
    });
    // still one row: the singleton is overwritten, never appended
    expect(
      await exec.select("SELECT COUNT(*) AS c FROM running_session"),
    ).toEqual([{ c: 1 }]);
  });

  it("save→get round-trip carries the jira key (empty string = no key)", async () => {
    const { session } = await setup();
    await session.save({
      description: "focus",
      startedAt: 1700000000000,
      projectId: null,
      tagIds: [],
      token: "run-1",
      jiraKey: "TPROJ-1234",
    });
    expect((await session.get())!.jiraKey).toBe("TPROJ-1234");

    // a key is cleared by saving the empty string, not by null
    await session.save({
      description: "focus",
      startedAt: 1700000000000,
      projectId: null,
      tagIds: [],
      token: "run-1",
      jiraKey: "",
    });
    expect((await session.get())!.jiraKey).toBe("");
  });

  it("restores a pre-0005 session row with an empty jira key", async () => {
    const { exec, session } = await setup();
    await exec.execute(
      "INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at, token) VALUES (1, 'old', '[]', NULL, 1700000000000, 'tok')",
    );
    expect((await session.get())!.jiraKey).toBe("");
  });

  it("clear: row gone, get null, idempotent", async () => {
    const { exec, session } = await setup();
    await session.save({
      description: "x",
      startedAt: 1,
      projectId: null,
      tagIds: [],
      token: "run-x",
      jiraKey: "",
    });
    await session.clear();
    expect(await session.get()).toBeNull();
    await session.clear(); // idempotent
    expect(
      await exec.select("SELECT COUNT(*) AS c FROM running_session"),
    ).toEqual([{ c: 0 }]);
  });

  const seed = async (params: (string | number | null | Uint8Array)[]) => {
    const { exec, session } = await setup();
    await exec.execute(
      "INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at) VALUES (1, ?, ?, ?, ?)",
      params as unknown as SqlParam[],
    );
    const entry = await session.get();
    const rows = await exec.select("SELECT COUNT(*) AS c FROM running_session");
    return { entry, rowCount: (rows[0] as { c: number }).c };
  };

  it("malformed tag_ids (unparseable) → null, row dropped", async () => {
    const { entry, rowCount } = await seed(["d", "broken json {", 1, 42]);
    expect(entry).toBeNull();
    expect(rowCount).toBe(0);
  });

  it("malformed tag_ids (non-integer element) → null, row dropped", async () => {
    const { entry, rowCount } = await seed(["d", '[1, "x"]', 1, 42]);
    expect(entry).toBeNull();
    expect(rowCount).toBe(0);
  });

  it("non-integer started_at → null, row dropped", async () => {
    const { entry, rowCount } = await seed(["d", "[1]", null, "12.5"]);
    expect(entry).toBeNull();
    expect(rowCount).toBe(0);
  });

  it("non-string description → null, row dropped", async () => {
    // a BLOB survives the TEXT affinity (a number would be coerced to "5")
    const { entry, rowCount } = await seed([
      new Uint8Array([5]),
      "[1]",
      null,
      42,
    ]);
    expect(entry).toBeNull();
    expect(rowCount).toBe(0);
  });

  it("non-integer project_id → null, row dropped", async () => {
    const { entry, rowCount } = await seed(["d", "[]", "p", 42]);
    expect(entry).toBeNull();
    expect(rowCount).toBe(0);
  });

  it("non-string token → null, row dropped", async () => {
    const { exec, session } = await setup();
    await exec.execute(
      // a BLOB survives the TEXT affinity (a number would be coerced to text)
      "INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at, token) VALUES (1, 'd', '[]', NULL, 42, ?)",
      [new Uint8Array([5])],
    );
    expect(await session.get()).toBeNull();
    expect(
      await exec.select("SELECT COUNT(*) AS c FROM running_session"),
    ).toEqual([{ c: 0 }]);
  });
});
