import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import {
  checkRow,
  csvField,
  detectFormat,
  fixDate,
  fixHms,
  fixTime,
  parseCsv,
  parseHms,
  serializeCsv,
  specFor,
} from "./csv";
import { CsvService, ImportIssue, OURS_COLUMNS } from "./csv.service";
import { EntriesService } from "./entries.service";
import { EXECUTOR, type BatchStatement, type SqlParam } from "./executor";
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
    expect(parseCsv(crlf).rows).toEqual(rows);
    expect(parseCsv(crlf.replace(/\r\n/g, "\n")).rows).toEqual(rows);
    expect(parseCsv(crlf + "\r\n").rows).toEqual(rows); // trailing newline
  });

  it("parseCsv: a stray mid-field quote is a literal, not a state-machine desync", () => {
    const rows = parseCsv('a,he said "hi\r\nb,c\n').rows;
    expect(rows).toEqual([
      ["a", 'he said "hi'],
      ["b", "c"],
    ]);
  });

  it("parseCsv strips a UTF-8 BOM so the first header cell is clean", () => {
    const parsed = parseCsv(
      "\uFEFFUser,Email\r\nbob@example.com,bob@example.com",
    );
    expect(parsed.rows).toEqual([
      ["User", "Email"],
      ["bob@example.com", "bob@example.com"],
    ]);
  });

  it("parseCsv tracks the physical line each record starts on", () => {
    const parsed = parseCsv("a,b\r\n1,2\n3,4\n\n5,6");
    expect(parsed.rows).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
      ["5", "6"],
    ]);
    expect(parsed.lines).toEqual([1, 2, 3, 5]);
  });

  it("parseCsv counts a record that spans embedded newlines from its first line", () => {
    const parsed = parseCsv('h1,h2\n"x\ny",z\n5,6');
    expect(parsed.rows).toEqual([
      ["h1", "h2"],
      ["x\ny", "z"],
      ["5", "6"],
    ]);
    expect(parsed.lines).toEqual([1, 2, 4]);
  });

  it("parseCsv throws on an unterminated quoted field (truncated file)", () => {
    expect(() => parseCsv('a,b\n1,"unterminated')).toThrow(/unterminated/i);
  });

  it("detectFormat: the new 13-column Toggl export (User first, any order/case)", () => {
    const v13 = [
      "User",
      "Email",
      "Client",
      "Project",
      "Task",
      "Description",
      "Billable",
      "Start date",
      "Start time",
      "End date",
      "End time",
      "Duration",
      "Tags",
    ];
    expect(detectFormat(v13)).toBe("toggl");
    expect(detectFormat(v13.map((h) => h.toLowerCase()))).toBe("toggl");
    expect(detectFormat([...v13].reverse())).toBe("toggl");
    // older 12-column export, email first
    expect(detectFormat(v13.slice(1))).toBe("toggl");
  });

  it("detectFormat: the Localtimer export, in any order or case", () => {
    const ours = [
      "id",
      "description",
      "project",
      "start",
      "end",
      "duration",
      "tags",
    ];
    expect(detectFormat(ours)).toBe("ours");
    expect(detectFormat(ours.map((h) => h.toUpperCase()).reverse())).toBe(
      "ours",
    );
  });

  it("detectFormat: unknown shapes are null", () => {
    expect(detectFormat(["foo", "bar"])).toBeNull();
    expect(detectFormat(["email", "duration"])).toBeNull(); // not enough toggl columns
    expect(detectFormat([])).toBeNull();
  });

  it("fixDate pads and normalizes separators, rejects impossible dates", () => {
    expect(fixDate("2025-1-5")).toBe("2025-01-05");
    expect(fixDate("2025/1/5")).toBe("2025-01-05");
    expect(fixDate("  2025-01-05  ")).toBe("2025-01-05");
    expect(fixDate("2025-02-30")).toBeNull(); // not a real date
    expect(fixDate("2025-13-01")).toBeNull();
    expect(fixDate("25-01-05")).toBeNull(); // 2-digit years are a guess we won't make
    expect(fixDate("")).toBeNull();
  });

  it("fixTime adds missing seconds, trims whitespace, rejects junk", () => {
    expect(fixTime("10:30")).toBe("10:30:00");
    expect(fixTime(" 7:05 ")).toBe("07:05:00");
    expect(fixTime(" 07:05:09 ")).toBe("07:05:09");
    expect(fixTime("24:00:00")).toBeNull(); // 24h as a start time is nonsense
    expect(fixTime("10:5")).toBeNull(); // ambiguous, no best-effort
    expect(fixTime("")).toBeNull();
  });

  it("fixHms completes h:mm, expands bare seconds, rejects junk", () => {
    expect(fixHms("1:30")).toBe("1:30:00");
    expect(fixHms("3600")).toBe("1:00:00");
    expect(fixHms(" 00:30:00 ")).toBe("00:30:00");
    expect(fixHms("99:99:99")).toBeNull();
    expect(fixHms("1:60")).toBeNull();
    expect(fixHms("")).toBeNull();
  });

  it("specFor puts a rule on every file column; only consumed ones validate", () => {
    const spec = specFor("toggl", [
      "User",
      "Email",
      "Client",
      "Project",
      "Task",
      "Description",
      "Billable",
      "Start date",
      "Start time",
      "End date",
      "End time",
      "Duration",
      "Tags",
    ]);
    expect(spec.columns).toHaveLength(13);
    const date = spec.columns[7].check;
    const time = spec.columns[8].check;
    const dur = spec.columns[11].check;
    expect(date("2025-01-05")).toBeNull();
    expect(date("2025-1-5")).toMatch(/YYYY-MM-DD/);
    expect(time("08:50:01")).toBeNull();
    expect(time("10:30")).toMatch(/HH:MM:SS/);
    expect(dur("00:38:44")).toBeNull();
    expect(dur("not-a-time")).toMatch(/HH:MM:SS/);
    // free-form columns never fail
    for (const i of [0, 1, 2, 3, 4, 5, 6, 9, 12]) {
      expect(spec.columns[i].check("anything at all")).toBeNull();
    }
  });

  it("specFor: the optional billed columns validate empty-or-well-formed", () => {
    const spec = specFor("ours", [
      "id",
      "description",
      "start",
      "duration",
      "billed",
      "billed_increment",
      "billed_mode",
    ]);
    const billed = spec.columns[4].check;
    const increment = spec.columns[5].check;
    const mode = spec.columns[6].check;
    // Empty means "rounding was off at export time" — valid.
    expect(billed("")).toBeNull();
    expect(increment("")).toBeNull();
    expect(mode("")).toBeNull();
    expect(billed("2700")).toBeNull();
    expect(increment("15")).toBeNull();
    expect(mode("nearest")).toBeNull();
    expect(billed("-1")).toContain("Billed seconds");
    expect(billed("abc")).toContain("Billed seconds");
    expect(increment("0")).toContain("increment");
    expect(mode("sideways")).toContain("mode");
  });

  it("checkRow: clean row passes; failing columns carry message + fix", () => {
    const spec = specFor("toggl", [
      "Project",
      "Description",
      "Start date",
      "Start time",
      "Duration",
    ]);
    const clean = checkRow(spec, [
      "web",
      "work",
      "2025-01-05",
      "08:50:01",
      "00:38:44",
    ]);
    expect(clean.ok).toBe(true);
    expect(clean.rowMessage).toBeNull();
    expect(clean.messages.every((m) => m === null)).toBe(true);
    expect(clean.fixed).toBeNull();

    const bad = checkRow(spec, ["web", "work", "2025-1-5", "10:30", "1:30"]);
    expect(bad.ok).toBe(false);
    expect(bad.rowMessage).toBeNull();
    expect(bad.messages[2]).toMatch(/YYYY-MM-DD/);
    expect(bad.messages[3]).toMatch(/HH:MM:SS/);
    expect(bad.messages[4]).toMatch(/HH:MM:SS/);
    expect(bad.fixed).toEqual([
      "web",
      "work",
      "2025-01-05",
      "10:30:00",
      "1:30:00",
    ]);
    // the fix itself must validate cleanly
    expect(checkRow(spec, bad.fixed!).ok).toBe(true);
  });

  it("checkRow: a column that fails without a fix makes the row unfixable", () => {
    const spec = specFor("toggl", ["Duration"]);
    const bad = checkRow(spec, ["99:99:99"]);
    expect(bad.ok).toBe(false);
    expect(bad.messages[0]).not.toBeNull();
    expect(bad.fixed).toBeNull();
  });

  it("checkRow: wrong field count is a row-level message with a pad/truncate fix", () => {
    const spec = specFor("toggl", ["Description", "Start date", "Duration"]);
    // missing a *required* column: pad is possible but the padded cell still
    // fails its rule -> no silent fix, the row goes to the dialog
    const short = checkRow(spec, ["work", "2025-01-05"]);
    expect(short.ok).toBe(false);
    expect(short.rowMessage).toMatch(/2 fields, expected 3/);
    expect(short.messages[2]).toMatch(/Duration must be/);
    expect(short.fixed).toBeNull();

    // missing an *optional* column: the pad produces a clean row
    const specOpt = specFor("toggl", ["Description", "Start date", "Tags"]);
    const shortOpt = checkRow(specOpt, ["work", "2025-01-05"]);
    expect(shortOpt.fixed).toEqual(["work", "2025-01-05", ""]);
    expect(checkRow(specOpt, shortOpt.fixed!).ok).toBe(true);

    const long = checkRow(spec, ["work", "2025-01-05", "00:10:00", "extra"]);
    expect(long.rowMessage).toMatch(/4 fields, expected 3/);
    expect(long.fixed).toEqual(["work", "2025-01-05", "00:10:00"]);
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

  it("specFor(ours): a jira_key column validates like the UI (empty valid, mixed case valid, junk fails)", () => {
    const spec = specFor("ours", [
      "id",
      "description",
      "start",
      "duration",
      "jira_key",
    ]);
    const check = spec.columns[4].check;
    const fix = spec.columns[4].fix;
    expect(check("")).toBeNull();
    expect(check("META-7")).toBeNull();
    expect(check("META_INFRA-7")).toBeNull(); // underscores allowed in the key
    expect(check("  abc-12  ")).toBeNull(); // case-insensitive, trimmed
    expect(check("abc-")).not.toBeNull();
    expect(check("1-2")).not.toBeNull(); // must start with a letter
    expect(check("abc-def-7")).toBeNull(); // dashes inside the project part are allowed
    expect(check("abc--7")).not.toBeNull(); // double dash is not
    expect(check("nope")).not.toBeNull();
    // the fix normalizes valid keys to UPPERCASE; unfixable values get null
    expect(fix!("abc-12")).toBe("ABC-12");
    expect(fix!("nope")).toBeNull();
  });

  it("specFor: free-form columns enforce the length caps (10 000 description, 1 000 project, 1 000 tag)", () => {
    const shapes = [
      ["ours", ["description", "project", "tags"]],
      ["toggl", ["Description", "Project", "Tags"]],
    ] as const;
    for (const [format, names] of shapes) {
      const spec = specFor(format, names);
      const [desc, project, tag] = spec.columns.map((c) => c.check);
      expect(desc("x".repeat(10_000))).toBeNull();
      expect(desc("x".repeat(10_001))).not.toBeNull();
      expect(project("x".repeat(1_000))).toBeNull();
      expect(project("x".repeat(1_001))).not.toBeNull();
      expect(tag("x".repeat(1_000))).toBeNull();
      expect(tag("x".repeat(1_001))).not.toBeNull();
      // one over-cap piece inside a separator-joined cell fails the whole cell
      expect(tag(`a;${"x".repeat(1_001)}`)).not.toBeNull();
      expect(tag(`a;${"x".repeat(1_000)}`)).toBeNull();
    }
  });

  it("ours duration: > 9 digits fails the cap; 9 digits and the existing fix cases still pass", () => {
    const spec = specFor("ours", ["duration"]);
    const check = spec.columns[0].check;
    const fix = spec.columns[0].fix!;
    expect(check("999999999")).toBeNull(); // 9 digits (~317 years) is still plausible
    expect(check("1234567890")).not.toBeNull(); // 10 digits
    expect(check("0")).toBeNull();
    // the existing fractional fix still fixes and re-validates
    expect(fix("3600.0")).toBe("3600");
    expect(check("3600")).toBeNull();
    // a > 9-digit value is never auto-fixed; the user judges it in the dialog
    expect(fix("1234567890")).toBeNull();
    expect(fix("1234567890.0")).toBeNull();
  });

  it("error messages echo at most ~50 chars of a raw value, elided past the cap", () => {
    const spec = specFor("ours", ["start", "duration", "jira_key"]);
    const huge = "x".repeat(100_000);
    const messages = spec.columns.map((c) => c.check(huge)!);
    for (const m of messages) {
      expect(m).toContain("…");
      expect(m).toContain(huge.slice(0, 50)); // the head of the value stays visible
      expect(m).not.toContain(huge.slice(0, 51)); // ...but no more than the cap
      expect(m.length).toBeLessThan(200); // prefix + 50 + ellipsis, not the whole cell
    }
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
    const rows = parseCsv(text).rows;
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

  it("exports the exact duration and the billed snapshot in its own columns", async () => {
    await seed();
    // Stamp a billed snapshot on the entry with a description.
    const rows = await exec.select<{ id: number }>(
      "SELECT id FROM time_entries WHERE description != ''",
    );
    const id = rows[0].id;
    await exec.execute(
      "UPDATE time_entries SET billed = ?, billed_increment = ?, billed_mode = ? WHERE id = ?",
      [5400, 15, "nearest", id],
    );
    const text = await csv.exportText();
    const parsed = parseCsv(text).rows;
    const row = parsed.find((r) => r[1] === 'chore | fix, "docs"');
    expect(row).toBeDefined();
    // The duration column (index 5) carries the exact recorded duration...
    expect(row![5]).toBe("5622");
    // ...the snapshot travels in its own columns (lossless round-trip).
    expect(row![8]).toBe("5400");
    expect(row![9]).toBe("15");
    expect(row![10]).toBe("nearest");
  });

  it("exports empty billed columns when rounding is off", async () => {
    await seed();
    const text = await csv.exportText();
    const parsed = parseCsv(text).rows;
    const row = parsed.find((r) => r[1] === 'chore | fix, "docs"');
    expect(row).toBeDefined();
    // No billed snapshot: the exact duration (5622) is exported and the
    // snapshot columns stay empty.
    expect(row![5]).toBe("5622");
    expect(row![8]).toBe("");
    expect(row![9]).toBe("");
    expect(row![10]).toBe("");
  });

  it("caches reference lookups per import: repeated names hit the DB once each", async () => {
    const base = new NodeSqliteExecutor();
    const lookups: string[] = [];
    const counting = {
      select: async <T>(sql: string, params?: SqlParam[]) => {
        if (/FROM (tags|projects) WHERE/.test(sql)) {
          lookups.push(`${sql}::${params?.join(",") ?? ""}`);
        }
        return base.select<T>(sql, params);
      },
      execute: async (sql: string, params?: SqlParam[]) =>
        base.execute(sql, params),
      transaction: async (statements: BatchStatement[]) =>
        base.transaction(statements),
    };
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: counting }],
    }).compileComponents();
    const csv = TestBed.inject(CsvService);

    const rows = ["id,description,project,start,end,duration,tags"];
    for (let i = 0; i < 5; i++) {
      rows.push(`${i + 1},task,Work,2026-10-02T09:00:00+02:00,,60,a;b`);
    }
    const res = await csv.importText(rows.join("\n"));
    expect(res.imported).toBe(5);

    expect(lookups.filter((l) => l.includes("FROM projects"))).toHaveLength(1);
    expect(lookups.filter((l) => l.includes("FROM tags"))).toHaveLength(2);
    expect(lookups.filter((l) => l.endsWith("::Work"))).toHaveLength(1);
  });

  it("round-trips: export into a fresh database restores entries, projects, and tags", async () => {
    await seed();
    // Stamp a billed snapshot so the round-trip carries one too.
    const rows = await exec.select<{ id: number }>(
      "SELECT id FROM time_entries WHERE description != ''",
    );
    await exec.execute(
      "UPDATE time_entries SET billed = ?, billed_increment = ?, billed_mode = ? WHERE id = ?",
      [5400, 15, "nearest", rows[0].id],
    );
    const text = await csv.exportText();
    const original = await entries.listAll();

    exec = new NodeSqliteExecutor(); // "fresh install"
    csv = await makeService();
    entries = TestBed.inject(EntriesService);
    projects = TestBed.inject(ProjectsService);
    tags = TestBed.inject(TagsService);
    const res = await csv.importText(text);
    expect(res).toEqual({
      imported: 2,
      skipped: 0,
      fixed: 0,
      cancelled: false,
    });

    const restored = await entries.listAll();
    expect(restored).toHaveLength(2);
    for (const src of original) {
      const match = restored.find(
        (r) =>
          r.description === src.description && r.startedAt === src.startedAt,
      );
      expect(match).toBeDefined();
      expect(match!.duration).toBe(src.duration);
      // The billed snapshot survives the round-trip verbatim.
      expect(match!.billed).toBe(src.billed);
      expect(match!.billedIncrement).toBe(src.billedIncrement);
      expect(match!.billedMode).toBe(src.billedMode);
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

  it("imports the billed columns verbatim instead of re-stamping", async () => {
    const res = await csv.importText(
      "id,description,project,start,end,duration,tags,jira_key,billed,billed_increment,billed_mode\n" +
        '1,task,,2026-10-02T09:00:00+02:00,,3660,,TPROJ-1,2700,15,up\n',
    );
    expect(res.imported).toBe(1);
    const list = await entries.listAll();
    expect(list).toHaveLength(1);
    // The exact duration survives, and the snapshot is written as recorded.
    expect(list[0].duration).toBe(3660);
    expect(list[0].billed).toBe(2700);
    expect(list[0].billedIncrement).toBe(15);
    expect(list[0].billedMode).toBe("up");
    expect(list[0].jiraKey).toBe("TPROJ-1");
  });

  it("re-stamps under the current rate when the file has no billed columns", async () => {
    // An older export: the duration column is all that travels.
    const res = await csv.importText(
      "id,description,project,start,end,duration,tags,jira_key\n" +
        '1,task,,2026-10-02T09:00:00+02:00,,3660,,\n',
    );
    expect(res.imported).toBe(1);
    const list = await entries.listAll();
    expect(list[0].duration).toBe(3660);
    // Rounding is off in the test settings: the create-time stamp is null.
    expect(list[0].billed).toBeNull();
    expect(list[0].billedIncrement).toBeNull();
    expect(list[0].billedMode).toBeNull();
  });

  it("treats a partial billed trio as absent and re-stamps", async () => {
    // Hand-edited file: billed set, increment/mode empty — the snapshot is
    // not self-describing, so the create-time stamp wins.
    const res = await csv.importText(
      "id,description,project,start,end,duration,tags,jira_key,billed,billed_increment,billed_mode\n" +
        '1,task,,2026-10-02T09:00:00+02:00,,3660,,,2700,,\n',
    );
    expect(res.imported).toBe(1);
    const list = await entries.listAll();
    expect(list[0].billed).toBeNull();
  });

  it("our-format import skips rows whose duration is fractional (SQLite would truncate)", async () => {
    const res = await csv.importText(
      "id,description,project,start,end,duration,tags\n" +
        "1,frac,,2026-10-02T08:30:15+02:00,,1.5,\n" +
        "2,ok,,2026-10-02T08:30:15+02:00,,60,\n",
    );
    expect(res).toEqual({
      imported: 1,
      skipped: 1,
      fixed: 0,
      cancelled: false,
    });
    expect((await entries.listAll()).map((e) => e.description)).toEqual(["ok"]);
  });

  it("our-format import fixes a fractional-seconds duration via onIssue", async () => {
    const res = await csv.importText(
      "id,description,project,start,end,duration,tags\n" +
        "1,frac,,2026-10-02T08:30:15+02:00,,1.5,\n" +
        "2,ok,,2026-10-02T08:30:15+02:00,,60,\n",
      async (issue) => {
        const values = issue.columns.map((c) => c.value);
        values[issue.columns.findIndex((c) => c.name === "duration")] = "1";
        return { kind: "values", values };
      },
    );
    expect(res).toEqual({
      imported: 2,
      skipped: 0,
      fixed: 1,
      cancelled: false,
    });
    expect((await entries.listAll()).map((e) => e.description).sort()).toEqual([
      "frac",
      "ok",
    ]);
  });

  it("repeated local imports append with fresh ids (no dedupe — spec)", async () => {
    await seed();
    const text = await csv.exportText();
    const res = await csv.importText(text);
    expect(res).toEqual({
      imported: 2,
      skipped: 0,
      fixed: 0,
      cancelled: false,
    });
    const all = await entries.listAll();
    expect(all).toHaveLength(4);
    expect(new Set(all.map((e) => e.id)).size).toBe(4); // fresh rows, no dedupe
  });

  it("our-format import skips rows whose start time does not parse", async () => {
    const res = await csv.importText(
      "id,description,project,start,end,duration,tags\n" +
        "1,ok,,2026-10-02T08:30:15+02:00,,60,\n" +
        "2,bad,,not-a-date,,60,\n",
    );
    expect(res).toEqual({
      imported: 1,
      skipped: 1,
      fixed: 0,
      cancelled: false,
    });
    expect((await entries.listAll()).map((e) => e.description)).toEqual(["ok"]);
  });

  // The shape of the Toggl export the user actually has: BOM, 13 columns,
  // "User" first. All values are fabricated, not from the real file.
  const TOGGL_HEADER =
    "User,Email,Client,Project,Task,Description,Billable,Start date,Start time,End date,End time,Duration,Tags";
  const TOGGL_COL_ORDER = TOGGL_HEADER.split(",");

  function togglRow(overrides: Record<string, string> = {}): string {
    const cols: Record<string, string> = {
      User: "test",
      Email: "test@example.com",
      Client: "",
      Project: "web/frontend",
      Task: "",
      Description: "chore | fix, docs, review",
      Billable: "No",
      "Start date": "2026-09-28",
      "Start time": "07:00:50",
      "End date": "2026-09-28",
      "End time": "08:30:13",
      Duration: "01:29:23",
      Tags: "",
    };
    Object.assign(cols, overrides);
    return TOGGL_COL_ORDER.map((name) => csvField(cols[name] ?? "")).join(",");
  }

  it("imports the current Toggl shape: BOM + User-first 13 columns", async () => {
    const text =
      "\uFEFF" +
      [
        TOGGL_HEADER,
        togglRow(),
        togglRow({ Description: "setup laptop" }),
      ].join("\r\n");
    const res = await csv.importText(text, undefined, "toggl-2026.csv");
    expect(res).toEqual({
      imported: 2,
      skipped: 0,
      fixed: 0,
      cancelled: false,
    });
    const list = await entries.listAll();
    expect(list).toHaveLength(2);
    expect(list[0].startedAt.slice(0, 19)).toBe("2026-09-28T07:00:50");
    expect(list[0].duration).toBe(5363);
    const allProjects = await projects.list();
    expect(allProjects).toHaveLength(1);
    expect(allProjects[0].name).toBe("web/frontend");
    expect(list[0].projectId).toBe(allProjects[0].id);
    expect(await tags.list()).toHaveLength(0); // User/Email/Client/Task/Billable have no local target
  });

  it("surfaces a bad row via onIssue: line, columns, values, errors, fixes", async () => {
    const text = [
      TOGGL_HEADER,
      togglRow(),
      togglRow({
        Description: "draft spec",
        "Start date": "2026-2-10",
        "Start time": "10:30",
        Duration: "1:30",
        Tags: "docs;planning",
      }),
    ].join("\n");
    const issues: ImportIssue[] = [];
    const res = await csv.importText(
      text,
      async (issue) => {
        issues.push(issue);
        // "Auto-Fix": apply every fixable value
        return {
          kind: "values",
          values: issue.columns.map((c) => c.fix ?? c.value),
        };
      },
      "toggl-2025.csv",
    );
    expect(res).toEqual({
      imported: 2,
      skipped: 0,
      fixed: 1,
      cancelled: false,
    });

    expect(issues).toHaveLength(1);
    const issue = issues[0];
    expect(issue.row).toBe(2); // second data row
    expect(issue.line).toBe(3); // physical file line
    expect(issue.total).toBe(2);
    expect(issue.file).toBe("toggl-2025.csv");
    expect(issue.rowMessage).toBeNull();

    const byName = (n: string) => {
      const c = issue.columns.find((x) => x.name === n);
      expect(c).toBeDefined();
      return c!;
    };
    expect(byName("Start date").error).toMatch(/YYYY-MM-DD/);
    expect(byName("Start date").fix).toBe("2026-02-10");
    expect(byName("Start time").error).toMatch(/HH:MM:SS/);
    expect(byName("Start time").fix).toBe("10:30:00");
    expect(byName("Duration").error).toMatch(/HH:MM:SS/);
    expect(byName("Duration").fix).toBe("1:30:00");
    expect(byName("Project").error).toBeNull(); // free-form columns never fail
    // the live check function re-validates edits
    expect(byName("Duration").check("1:30")).toMatch(/HH:MM:SS/);
    expect(byName("Duration").check("01:30:00")).toBeNull();

    const row = (await entries.listAll()).find(
      (e) => e.description === "draft spec",
    );
    expect(row?.startedAt.slice(0, 19)).toBe("2026-02-10T10:30:00");
    expect(row?.duration).toBe(5400);
    const allTags = await tags.list();
    const labels = row?.tagIds.map(
      (id) => allTags.find((t) => t.id === id)?.label,
    );
    expect(labels).toEqual(["docs", "planning"]);
  });

  it("skips the row when the resolution says so", async () => {
    const text = [
      TOGGL_HEADER,
      togglRow(),
      togglRow({ Description: "draft spec", Duration: "99:99:99" }),
    ].join("\n");
    const issues: ImportIssue[] = [];
    const res = await csv.importText(text, async (issue) => {
      issues.push(issue);
      expect(issue.columns.find((c) => c.name === "Duration")?.fix).toBeNull();
      return { kind: "skip" };
    });
    expect(res).toEqual({
      imported: 1,
      skipped: 1,
      fixed: 0,
      cancelled: false,
    });
    expect(issues).toHaveLength(1);
    expect((await entries.listAll()).map((e) => e.description)).not.toContain(
      "draft spec",
    );
  });

  it("stops the import when the user cancels", async () => {
    const text = [
      TOGGL_HEADER,
      togglRow(),
      togglRow({ Description: "draft spec", Duration: "junk" }),
      togglRow({ Description: "never reached" }),
    ].join("\n");
    let calls = 0;
    const res = await csv.importText(text, async () => {
      calls++;
      return { kind: "cancel" };
    });
    expect(res).toEqual({ imported: 1, skipped: 0, fixed: 0, cancelled: true });
    expect(calls).toBe(1);
    expect((await entries.listAll()).map((e) => e.description)).toEqual([
      "chore | fix, docs, review",
    ]);
  });

  it("never imports values that fail re-validation after editing", async () => {
    const text = [
      TOGGL_HEADER,
      togglRow({
        "Start date": "2026-2-10",
        "Start time": "10:30",
        Duration: "1:30",
      }),
    ].join("\n");
    const res = await csv.importText(text, async (issue) => {
      // user "fixed" the duration into something still invalid
      const values = issue.columns.map((c) => c.value);
      values[issue.columns.findIndex((c) => c.name === "Duration")] =
        "99:99:99";
      return { kind: "values", values };
    });
    expect(res).toEqual({
      imported: 0,
      skipped: 1,
      fixed: 0,
      cancelled: false,
    });
    expect(await entries.listAll()).toHaveLength(0);
  });

  it("without a handler, bad rows are skipped and the import completes", async () => {
    const text = [
      TOGGL_HEADER,
      togglRow(),
      togglRow({ Description: "bad", Duration: "not-a-time" }),
    ].join("\n");
    const res = await csv.importText(text);
    expect(res).toEqual({
      imported: 1,
      skipped: 1,
      fixed: 0,
      cancelled: false,
    });
  });

  it("imports a legacy 12-column Toggl sample: maps project/description/times, omits the rest", async () => {
    const legacyHeader =
      "Email,Client,Project,Task,Description,Billable,Start date,Start time,End date,End time,Duration,Tags";
    const sample = `${legacyHeader}
"test@example.com","","web/frontend","","chore | fix, docs, review","No","2026-09-28","07:00:50","2026-09-28","08:30:13","01:29:23",""
"test@example.com","","cloud/ops","","setup laptop","No","2026-10-01","13:49:41","2026-10-01","14:04:41","00:15:00",""
"test@example.com","","","","","No","2026-10-03","17:20:33","2026-10-03","17:20:35","00:00:02",""
"test@example.com","","web/frontend","","bad row","No","2026-10-03","17:20:33","2026-10-03","17:20:35","not-a-time",""`;
    const res = await csv.importText(sample);
    expect(res).toEqual({
      imported: 3,
      skipped: 1,
      fixed: 0,
      cancelled: false,
    });

    const list = await entries.listAll();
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
    const legacyHeader =
      "Email,Client,Project,Task,Description,Billable,Start date,Start time,End date,End time,Duration,Tags";
    const sample = `${legacyHeader}
"test@example.com","","web/frontend","","chore | fix, docs, review","No","2026-09-28","07:00:50","2026-09-28","08:30:13","01:29:23",""
"test@example.com","","cloud/ops","","setup laptop","No","2026-10-01","13:49:41","2026-10-01","14:04:41","00:15:00",""`;
    await csv.importText(sample);
    await csv.importText(sample);
    expect(await entries.listAll()).toHaveLength(4);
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

  it("exports the full header; an entry without a key exports an empty field", async () => {
    const work = await projects.create("web/frontend");
    await entries.create({
      description: "no key",
      startedAt: "2026-10-01T07:00:00+02:00",
      duration: 60,
    });
    await entries.create({
      description: "with key",
      startedAt: "2026-10-02T08:30:15+02:00",
      duration: 120,
      projectId: work.id,
      jiraKey: "abc-12",
    });
    const rows = parseCsv(await csv.exportText()).rows;
    expect(rows[0]).toEqual([
      "id",
      "description",
      "project",
      "start",
      "end",
      "duration",
      "tags",
      "jira_key",
      "billed",
      "billed_increment",
      "billed_mode",
    ]);
    // sorted by start: the keyless entry first, the keyed one second
    expect(rows[1][1]).toBe("no key");
    expect(rows[1][7]).toBe(""); // empty field, not "null"/"NULL"
    expect(rows[2][1]).toBe("with key");
    expect(rows[2][7]).toBe("ABC-12"); // stored/exported UPPERCASE
    // Rounding is off: the snapshot columns stay empty.
    expect(rows[2].slice(8)).toEqual(["", "", ""]);
  });

  it("imports an old file without the jira_key column: entries get no key (backward compat)", async () => {
    const res = await csv.importText(
      "id,description,project,start,end,duration,tags\n,work,,2026-10-02T08:30:15+02:00,,60,\n",
    );
    expect(res.imported).toBe(1);
    expect(res.skipped).toBe(0);
    const [e] = await entries.listAll();
    expect(e.jiraKey).toBeNull();
  });

  it("imports a file with a jira_key column: valid keys stored UPPERCASE, empty values get no key", async () => {
    const res = await csv.importText(
      "id,description,project,start,end,duration,tags,jira_key\n,work,,2026-10-02T08:30:15+02:00,,60,,abc-12\n,work2,,2026-10-03T09:00:00+02:00,,30,,\n",
    );
    expect(res.imported).toBe(2);
    expect(res.skipped).toBe(0);
    const all = (await entries.listAll()).sort((a, b) =>
      a.startedAt.localeCompare(b.startedAt),
    );
    expect(all[0].jiraKey).toBe("ABC-12");
    expect(all[1].jiraKey).toBeNull();
  });

  it("surfaces an invalid jira_key as a row issue: skip discards, edited values import UPPERCASE", async () => {
    const badCsv =
      "id,description,project,start,end,duration,tags,jira_key\n,work,,2026-10-02T08:30:15+02:00,,60,,META-\n";
    let issue: ImportIssue | null = null;
    const res = await csv.importText(badCsv, async (i) => {
      issue = i;
      return { kind: "values", values: i.columns.map((c) => c.value) };
    });
    expect(issue).not.toBeNull();
    const col = issue!.columns.find((c) => c.name === "jira_key");
    expect(col).toBeDefined();
    expect(col!.value).toBe("META-");
    expect(col!.error).not.toBeNull();
    expect(col!.fix).toBeNull(); // no best-effort fix for junk
    // the values round-trip unchanged (still invalid) -> the row is skipped, not imported
    expect(res.imported).toBe(0);
    expect(res.skipped).toBe(1);

    // the user edits the value to a valid key (mixed case) -> imported UPPERCASE
    issue = null;
    const fixed = await csv.importText(badCsv, async (i) => {
      issue = i;
      return {
        kind: "values",
        values: [
          "",
          "work",
          "",
          "2026-10-02T08:30:15+02:00",
          "",
          "60",
          "",
          "meta-7",
        ],
      };
    });
    expect(fixed.imported).toBe(1);
    expect(fixed.fixed).toBe(1);
    const [e] = await entries.listAll();
    expect(e.jiraKey).toBe("META-7");

    // and the dialog's skip resolution discards the row
    const skipped = await csv.importText(badCsv, async () => ({
      kind: "skip",
    }));
    expect(skipped.imported).toBe(0);
    expect(skipped.skipped).toBe(1);
    const all = await entries.listAll();
    expect(all).toHaveLength(1);
  });

  it("a Toggl file with a jira_key column: the column is ignored, import succeeds", async () => {
    const text = [
      "User,Project,Description,Start date,Start time,Duration,Tags,jira_key",
      "bob,web,work,2026-01-05,08:30:00,00:10:00,,ABC-1",
    ].join("\n");
    const res = await csv.importText(text);
    expect(res.imported).toBe(1);
    expect(res.skipped).toBe(0);
    const [e] = await entries.listAll();
    expect(e.jiraKey).toBeNull(); // not parsed, not an error
  });

  // One entry per distinct day: the per-group scan in entries.create stays O(1) per row.
  const dayIso = (i: number) => {
    const d = new Date(Date.UTC(2026, 0, 1 + i));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(
      2,
      "0",
    )}-${String(d.getUTCDate()).padStart(2, "0")}T08:00:00+00:00`;
  };
  const rowAt = (i: number) => `${i + 1},d${i},,${dayIso(i)},,60,`;

  it("rejects a file with more than 50 000 data rows before inserting anything", async () => {
    const text =
      "id,description,project,start,end,duration,tags\n" +
      Array.from({ length: 50_001 }, (_, i) => rowAt(i)).join("\n");
    await expect(csv.importText(text)).rejects.toThrow(/50001/);
    expect(await entries.listAll()).toHaveLength(0);
  });

  it("imports exactly 50 000 data rows (the cap is inclusive)", async () => {
    const text =
      "id,description,project,start,end,duration,tags\n" +
      Array.from({ length: 50_000 }, (_, i) => rowAt(i)).join("\n");
    const res = await csv.importText(text);
    expect(res).toEqual({
      imported: 50_000,
      skipped: 0,
      fixed: 0,
      cancelled: false,
    });
  }, 60_000);

  it("an over-cap description routes to onIssue and never reaches the insert path", async () => {
    const huge = "d".repeat(10_001);
    const text =
      "id,description,project,start,end,duration,tags\n" +
      `1,${huge},,2026-10-02T08:30:15+02:00,,60,\n` +
      "2,ok,,2026-10-02T08:30:15+02:00,,60,\n";
    const issues: ImportIssue[] = [];
    const res = await csv.importText(text, async (issue) => {
      issues.push(issue);
      return { kind: "skip" };
    });
    expect(res).toEqual({
      imported: 1,
      skipped: 1,
      fixed: 0,
      cancelled: false,
    });
    expect(issues).toHaveLength(1);
    const col = issues[0].columns.find((c) => c.name === "description")!;
    expect(col.value).toBe(huge); // the dialog shows the verbatim value
    expect(col.error).toMatch(/10000/);
    expect(col.fix).toBeNull(); // no silent truncation
    expect((await entries.listAll()).map((e) => e.description)).toEqual(["ok"]);
  });

  it("over-cap project and tag fail the row into the issue dialog; skipping keeps nothing oversized in the DB", async () => {
    const text = [
      TOGGL_HEADER,
      togglRow({
        Project: "p".repeat(1_001),
        Tags: `small;${"t".repeat(1_001)}`,
      }),
    ].join("\n");
    const issues: ImportIssue[] = [];
    const res = await csv.importText(text, async (issue) => {
      issues.push(issue);
      return { kind: "skip" };
    });
    expect(res).toEqual({
      imported: 0,
      skipped: 1,
      fixed: 0,
      cancelled: false,
    });
    expect(issues).toHaveLength(1);
    const projectCol = issues[0].columns.find((c) => c.name === "Project")!;
    const tagCol = issues[0].columns.find((c) => c.name === "Tags")!;
    expect(projectCol.error).toMatch(/1000/);
    expect(tagCol.error).toMatch(/1000/);
    expect(tagCol.fix).toBeNull();
    expect(await entries.listAll()).toHaveLength(0);
    expect(await projects.list()).toHaveLength(0);
    expect(await tags.list()).toHaveLength(0);
  });

  it("a dialog-edited value back within the caps imports (fixed row)", async () => {
    const huge = "d".repeat(10_001);
    const text =
      "id,description,project,start,end,duration,tags\n" +
      `1,${huge},,2026-10-02T08:30:15+02:00,,60,\n`;
    const res = await csv.importText(text, async (issue) => {
      const values = issue.columns.map((c) => c.value);
      values[issue.columns.findIndex((c) => c.name === "description")] =
        "trimmed down";
      return { kind: "values", values };
    });
    expect(res).toEqual({
      imported: 1,
      skipped: 0,
      fixed: 1,
      cancelled: false,
    });
    const [e] = await entries.listAll();
    expect(e.description).toBe("trimmed down");
  });
});
