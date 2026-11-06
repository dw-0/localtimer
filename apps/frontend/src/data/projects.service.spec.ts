import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { EntriesService } from "./entries.service";
import { EXECUTOR } from "./executor";
import { ProjectsService } from "./projects.service";
import { PALETTE } from "./reference-table";

describe("ProjectsService", () => {
  let exec: NodeSqliteExecutor;
  let projects: ProjectsService;
  let entries: EntriesService;

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    projects = TestBed.inject(ProjectsService);
    entries = TestBed.inject(EntriesService);
  });

  it("creates projects with trimmed names", async () => {
    const p = await projects.create("  ACME  ");
    expect(p.name).toBe("ACME");
    expect(p.id).toEqual(expect.any(Number));
  });

  it("assigns cycling colors to new projects, like tags", async () => {
    const a = await projects.create("Alpha");
    const b = await projects.create("Beta");
    expect(a.color).toBe(PALETTE[0]);
    expect(b.color).toBe(PALETTE[1]);
  });

  it("rejects a duplicate name (trimmed, like the tag UNIQUE label)", async () => {
    await projects.create("Work");
    await expect(projects.create("Work")).rejects.toThrow();
    await expect(projects.create(" Work ")).rejects.toThrow();
  });

  it("treats differing case as the same reference (DB boundary, not just UI dedupe)", async () => {
    const a = await projects.create("Work");
    await expect(projects.create("work")).rejects.toThrow();
    const b = await projects.ensure("WORK");
    expect(b.id).toBe(a.id);
  });

  it("lists projects sorted by name", async () => {
    await projects.create("Zeta");
    await projects.create("alpha");
    const list = await projects.list();
    expect(list.map((p) => p.name)).toEqual(["alpha", "Zeta"]);
    for (const p of list) {
      expect(p.id).toEqual(expect.any(Number));
    }
  });

  it("sets a project color", async () => {
    const p = await projects.create("ACME");
    await projects.setColor(p.id, "#6366f1");
    expect((await projects.list()).find((x) => x.id === p.id)?.color).toBe(
      "#6366f1",
    );
  });

  it("renames a project", async () => {
    const p = await projects.create("Old");
    await projects.rename(p.id, "New");
    expect((await projects.list()).map((p) => p.name)).toEqual(["New"]);
  });

  it("counts project usage across entries", async () => {
    const acme = await projects.create("ACME");
    const other = await projects.create("Beta");
    await entries.create({
      description: "a",
      startedAt: "2026-10-02T10:00:00+02:00",
      duration: 60,
      projectId: acme.id,
    });
    await entries.create({
      description: "b",
      startedAt: "2026-10-02T11:00:00+02:00",
      duration: 60,
      projectId: acme.id,
    });
    await entries.create({
      description: "c",
      startedAt: "2026-10-02T12:00:00+02:00",
      duration: 60,
    }); // no project
    expect(await projects.usageCounts()).toEqual({ [acme.id]: 2 });
    expect((await projects.list()).find((p) => p.id === other.id)).toBeTruthy();
  });

  it("removes a project; its entries survive project-less", async () => {
    const p = await projects.create("ACME");
    await entries.create({
      description: "x",
      startedAt: "2026-10-02T10:00:00+02:00",
      duration: 60,
      projectId: p.id,
    });
    await entries.create({
      description: "y",
      startedAt: "2026-10-02T11:00:00+02:00",
      duration: 60,
    });
    expect(await projects.usageCounts()).toEqual({ [p.id]: 1 });

    await projects.remove(p.id);

    expect(await projects.list()).toEqual([]);
    expect(await projects.usageCounts()).toEqual({});
    const list = await entries.listAll();
    expect(list).toHaveLength(2); // entries survive
    expect(list.every((e) => e.projectId === null)).toBe(true); // none keep the removed project
  });
});
