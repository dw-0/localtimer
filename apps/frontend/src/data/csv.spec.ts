import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { csvField, parseCsv, parseHms, serializeCsv } from "./csv";
import { CsvService, OURS_COLUMNS } from "./csv.service";
import { EntriesService } from "./entries.service";
import { EXECUTOR } from "./executor";
import { ProjectsService } from "./projects.service";
import { TagsService } from "./tags.service";

describe("csv (pure)", () => {
  it("quotes fields with commas, quotes, and newlines (RFC 4180)", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField("a,b")).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField("line\nbreak")).toBe('"line\nbreak"');
  });

  it("round-trips rows through serialize/parse, CRLF and LF", () => {
    const rows: string[][] = [
      ["id", "description", "project", "start", "end", "duration", "tags"],
      ["1", "a,b", 'q"z', "2026-10-02T09:00:00+02:00", "x", "3600", "t1;t2"],
      ["2", "", "", "", "", "5", ""],
    ];
    const crlf = serializeCsv(rows);
    expect(parseCsv(crlf)).toEqual(rows);
    expect(parseCsv(crlf.replace(/\r\n/g, "\n"))).toEqual(rows);
    expect(parseCsv(crlf + "\r\n")).toEqual(rows); // trailing newline
  });

  it("parseCsv: a stray mid-field quote is a literal, not a state-machine desync", () => {
    const rows = parseCsv('a,he said "hi\r\nb,c\n');
    expect(rows).toEqual([
      ["a", 'he said "hi'],
      ["b", "c"],
    ]);
  });

  it("parseHms reads Toggl durations; malformed -> null", () => {
    expect(parseHms("01:29:23")).toBe(5363);
    expect(parseHms(" 00:30:00 ")).toBe(1800);
    expect(parseHms("nope")).toBeNull();
    expect(parseHms("")).toBeNull();
  });

  it("parseHms rejects out-of-range fields (99:99:99 is nonsense seconds)", () => {
    expect(parseHms("25:61:99")).toBeNull();
    expect(parseHms("99:99:99")).toBeNull();
    expect(parseHms("00:60:00")).toBeNull();
    expect(parseHms("00:00:60")).toBeNull();
    expect(parseHms("2301:00:00")).toBeNull();
    expect(parseHms("99:59:59")).toBe(359999);
    expect(parseHms("23:59:59")).toBe(86399);
  });
});

describe("CsvService", () => {
  let exec: NodeSqliteExecutor;
  let csv: CsvService;
  let entries: EntriesService;
  let tags: TagsService;
  let projects: ProjectsService;

  async function makeService(): Promise<CsvService> {
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    return TestBed.inject(CsvService);
  }

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    csv = await makeService();
    entries = TestBed.inject(EntriesService);
    tags = TestBed.inject(TagsService);
    projects = TestBed.inject(ProjectsService);
  });

  async function seed(): Promise<void> {
    const work = await projects.create("web/frontend");
    const billing = await tags.create("billing");
    const support = await tags.create("support");
    await entries.create({
      description: 'chore | fix, "docs"',
      startedAt: "2026-10-02T08:30:15+02:00",
      duration: 5622,
      projectId: work.id,
      tagIds: [billing.id, support.id],
    });
    await entries.create({
      description: "",
      startedAt: "2026-10-01T07:00:50+02:00",
      duration: 120,
    });
  }

  it("exports the Localtimer format: header, sorted by start, exact values", async () => {
    await seed();
    const text = await csv.exportText();
    const rows = parseCsv(text);
    expect(rows[0].join(",")).toEqual(OURS_COLUMNS.join(","));
    // sorted by start ascending, even though list() is newest-first
    expect(rows[1][1]).toBe("");
    expect(rows[2][1]).toBe('chore | fix, "docs"');
    expect(rows[2][3]).toBe("2026-10-02T08:30:15+02:00");
    expect(rows[2][5]).toBe("5622");
    expect(rows[2][6]).toBe("billing;support");
    expect(rows[2][2]).toBe("web/frontend");
    expect(rows[1][2]).toBe("");
    // end column: start + duration, exact
    const [, day, time, off] = rows[2][4].match(
      /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})([+-]\d{2}:\d{2})$/,
    ) as unknown as string[];
    const end = new Date(`${day}T${time}${off}`).getTime();
    expect(end).toBe(new Date(rows[2][3]).getTime() + 5622 * 1000);
  });

  it("round-trips: export into a fresh database restores entries, projects, and tags", async () => {
    await seed();
    const text = await csv.exportText();
    const original = await entries.list();

    exec = new NodeSqliteExecutor(); // "fresh install"
    csv = await makeService();
    entries = TestBed.inject(EntriesService);
    projects = TestBed.inject(ProjectsService);
    tags = TestBed.inject(TagsService);
    const res = await csv.importText(text);
    expect(res).toEqual({ imported: 2, skipped: 0 });

    const restored = await entries.list();
    expect(restored).toHaveLength(2);
    for (const src of original) {
      const match = restored.find(
        (r) =>
          r.description === src.description && r.startedAt === src.startedAt,
      );
      expect(match).toBeDefined();
      expect(match!.duration).toBe(src.duration);
      expect(match!.tagIds).toEqual(src.tagIds.sort((a, b) => a - b));
    }
    const withProject = restored.find((e) => e.projectId !== null);
    expect(withProject).toBeDefined();
    const proj = (await projects.list()).find(
      (p) => p.id === withProject?.projectId,
    );
    expect(proj?.name).toBe("web/frontend");
    expect((await tags.list()).map((t) => t.label).sort()).toEqual([
      "billing",
      "support",
    ]);
  });

  it("our-format import skips rows whose duration is fractional (SQLite would truncate)", async () => {
    const res = await csv.importText(
      "id,description,project,start,end,duration,tags\n" +
        "1,frac,,2026-10-02T08:30:15+02:00,,1.5,\n" +
        "2,ok,,2026-10-02T08:30:15+02:00,,60,\n",
    );
    expect(res).toEqual({ imported: 1, skipped: 1 });
    expect((await entries.list()).map((e) => e.description)).toEqual(["ok"]);
  });

  it("repeated local imports append with fresh ids (no dedupe — spec)", async () => {
    await seed();
    const text = await csv.exportText();
    const first = await entries.list();
    const res = await csv.importText(text);
    expect(res).toEqual({ imported: 2, skipped: 0 });
    const all = await entries.list();
    expect(all).toHaveLength(4);
    expect(new Set(all.map((e) => e.id)).size).toBe(4); // fresh rows, no dedupe
  });

  it("our-format import skips rows whose start time does not parse", async () => {
    const res = await csv.importText(
      "id,description,project,start,end,duration,tags\n" +
        "1,ok,,2026-10-02T08:30:15+02:00,,60,\n" +
        "2,bad,,not-a-date,,60,\n",
    );
    expect(res).toEqual({ imported: 1, skipped: 1 });
    expect((await entries.list()).map((e) => e.description)).toEqual(["ok"]);
  });

  const TOGGL_HEADER =
    "Email,Client,Project,Task,Description,Billable,Start date,Start time,End date,End time,Duration,Tags";
  const TOGGL_SAMPLE = `${TOGGL_HEADER}
"test@example.com","","web/frontend","","chore | fix, docs, review","No","2026-09-28","07:00:50","2026-09-28","08:30:13","01:29:23",""
"test@example.com","","cloud/ops","","setup laptop","No","2026-10-01","13:49:41","2026-10-01","14:04:41","00:15:00",""
"test@example.com","","","","","No","2026-10-03","17:20:33","2026-10-03","17:20:35","00:00:02",""
"test@example.com","","web/frontend","","bad row","No","2026-10-03","17:20:33","2026-10-03","17:20:35","not-a-time",""`;

  it("imports a real Toggl Time Logs sample: maps project/description/times, omits the rest", async () => {
    const res = await csv.importText(TOGGL_SAMPLE);
    expect(res).toEqual({ imported: 3, skipped: 1 });

    const list = await entries.list();
    expect(list).toHaveLength(3);
    const chore = list.find((e) => e.description.includes("chore"));
    expect(chore?.startedAt.slice(0, 19)).toBe("2026-09-28T07:00:50");
    expect(chore?.duration).toBe(5363);
    expect(chore?.projectId).not.toBeNull();
    expect(chore?.tagIds).toEqual([]);
    const noProject = list.find((e) => e.description === "");
    expect(noProject?.projectId).toBeNull();

    const names = (await projects.list()).map((p) => p.name).sort();
    expect(names).toEqual(["cloud/ops", "web/frontend"]);
    expect(await tags.list()).toHaveLength(0); // Email, Client, Billable, Task, Tags(=empty) have no local target
  });

  it("repeated toggl imports append (no dedupe — spec)", async () => {
    await csv.importText(TOGGL_SAMPLE);
    await csv.importText(TOGGL_SAMPLE);
    expect(await entries.list()).toHaveLength(6);
    expect(await projects.list()).toHaveLength(2); // upserted, not duplicated
  });

  it("rejects unrecognized CSV shapes", async () => {
    await expect(csv.importText("foo,bar\n1,2")).rejects.toThrow(
      "Unrecognized CSV",
    );
    await expect(csv.importText("id,description\n")).rejects.toThrow(
      "CSV is empty",
    );
  });
});
