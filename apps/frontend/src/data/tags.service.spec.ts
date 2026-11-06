import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "./executor";
import { TagsService } from "./tags.service";

describe("TagsService", () => {
  let exec: NodeSqliteExecutor;
  let tags: TagsService;

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    tags = TestBed.inject(TagsService);
  });

  it("creates tags with trimmed labels and cycling palette colors", async () => {
    const a = await tags.create("  Work  ");
    const b = await tags.create("Home");
    expect(a.label).toBe("Work");
    expect(a.color).toEqual(expect.any(String));
    expect(a.color.length).toBeGreaterThanOrEqual(4);
    expect(b.color).not.toBe(a.color);
    const c = await tags.create("Errand");
    expect(c.color).not.toBe(a.color);
    expect(c.color).not.toBe(b.color);
  });

  it("reuses the first freed palette color instead of drifting into an in-use one", async () => {
    const a = await tags.create("A");
    const b = await tags.create("B");
    const c = await tags.create("C");
    expect(a.color).not.toBe(b.color);
    expect(b.color).not.toBe(c.color);
    await tags.remove(a.id);
    const d = await tags.create("D");
    expect(d.color).toBe(a.color);
    const all = await tags.list();
    expect(new Set(all.map((t) => t.color)).size).toBe(all.length);
  });

  it("removes a tag in one transaction: junction cleanup + row (FK-pragma contract)", async () => {
    const tag = await tags.create("Work");
    const txSpy = jest.spyOn(exec, "transaction");
    await tags.remove(tag.id);
    expect(txSpy).toHaveBeenCalledTimes(1);
    txSpy.mockRestore();
    expect(await exec.select("SELECT id FROM tags")).toEqual([]);
  });

  it("rejects a duplicate label", async () => {
    await tags.create("Work");
    await expect(tags.create("Work")).rejects.toThrow();
    await expect(tags.create(" Work ")).rejects.toThrow();
  });

  it("treats differing case as the same reference (DB boundary, not just UI dedupe)", async () => {
    const a = await tags.create("Work");
    await expect(tags.create("work")).rejects.toThrow();
    const b = await tags.ensure("WORK");
    expect(b.id).toBe(a.id);
  });

  it("lists tags sorted by label", async () => {
    await tags.create("Zeta");
    await tags.create("alpha");
    const list = await tags.list();
    expect(list.map((t) => t.label)).toEqual(["alpha", "Zeta"]);
    for (const t of list) {
      expect(t.id).toEqual(expect.any(Number));
      expect(t.color).toEqual(expect.any(String));
    }
  });

  it("sets a tag color", async () => {
    const tag = await tags.create("Work");
    await tags.setColor(tag.id, "#6366f1");
    expect((await tags.list()).find((t) => t.id === tag.id)?.color).toBe(
      "#6366f1",
    );
  });

  it("renames a tag", async () => {
    const tag = await tags.create("Old");
    await tags.rename(tag.id, "New");
    expect((await tags.list()).map((t) => t.label)).toEqual(["New"]);
  });

  it("counts tag usage across entries", async () => {
    const tag = await tags.create("Work");
    const other = await tags.create("Home");
    const insertEntry = (duration: number, tagged: boolean) =>
      exec
        .execute(
          "INSERT INTO time_entries (description, started_at, duration) VALUES ('x', '2026-10-02T10:00:00+02:00', ?)",
          [duration],
        )
        .then(async () => {
          if (tagged) {
            const rows = await exec.select<{ id: number }>(
              "SELECT id FROM time_entries ORDER BY id DESC LIMIT 1",
            );
            await exec.execute(
              "INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?)",
              [rows[0].id, tag.id],
            );
          }
        });
    await insertEntry(60, true);
    await insertEntry(120, true);
    await insertEntry(30, false);
    expect(await tags.usageCounts()).toEqual({ [tag.id]: 2 });
    expect((await tags.list()).find((t) => t.id === other.id)).toBeTruthy();
  });

  it("removes a tag and its usage counts", async () => {
    const tag = await tags.create("Work");
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('x', '2026-10-02T10:00:00+02:00', 60)",
    );
    await exec.execute(
      "INSERT INTO entry_tags (entry_id, tag_id) VALUES (1, ?)",
      [tag.id],
    );
    expect(await tags.usageCounts()).toEqual({ [tag.id]: 1 });
    await tags.remove(tag.id);
    expect(await tags.list()).toEqual([]);
    expect(await tags.usageCounts()).toEqual({});
  });
});
