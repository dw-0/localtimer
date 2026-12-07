import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { type TimeEntry } from "./domain";
import { EntriesService } from "./entries.service";
import { EXECUTOR } from "./executor";
import {
  type FieldValueCandidate,
  JiraService,
} from "./jira.service";
import {
  JiraRulesService,
  extractTagValues,
  jiraKeySegment,
} from "./jira-rules.service";
import { ProjectsService } from "./projects.service";
import { serializeJiraRules, type JiraRule } from "./settings-codec";
import { SettingsService } from "./settings.service";
import { TagsService } from "./tags.service";

/** Placeholder ids only — never a real project key or field id. */
const RULE: JiraRule = {
  projectKey: "PROJECTKEY",
  projectId: 0,
  tagSources: ["customfield_xxxxx"],
};
const STARTED_AT = "2026-10-02T09:00:00+02:00";

/** A candidate as `jira_discover_field_values` returns it. */
function candidate(
  fieldId: string,
  values: string[],
): FieldValueCandidate {
  return {
    fieldId,
    fieldName: "Tag source",
    fieldType: "option",
    shape: values.length > 1 ? "selectArray" : "select",
    values,
  };
}

describe("JiraRulesService", () => {
  let exec: NodeSqliteExecutor;
  let service: JiraRulesService;
  let jira: JiraService;
  let entries: EntriesService;
  let projects: ProjectsService;
  let tags: TagsService;
  let settings: SettingsService;

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    service = TestBed.inject(JiraRulesService);
    jira = TestBed.inject(JiraService);
    entries = TestBed.inject(EntriesService);
    projects = TestBed.inject(ProjectsService);
    tags = TestBed.inject(TagsService);
    settings = TestBed.inject(SettingsService);
    jest.spyOn(jira, "discoverFieldValues").mockResolvedValue([]);
  });

  /**
   * Configures Jira mode, one rule (its `projectId: 0` placeholder is filled
   * with the freshly created target project) and one entry with a matching
   * key. A rule list may be passed as-is for the negative cases.
   */
  async function setup(opts: {
    jiraMode?: boolean;
    rules?: JiraRule[];
    tagIds?: number[];
    jiraKey?: string | null;
  } = {}): Promise<{ entry: TimeEntry; ruleProjectId: number }> {
    const ruleProject = await projects.create("Target");
    if (opts.jiraMode !== false) await settings.set("jiraMode", "1");
    const rules = (opts.rules ?? [RULE]).map((r) => ({
      ...r,
      projectId: r.projectId === 0 ? ruleProject.id : r.projectId,
    }));
    await settings.set("jiraRules", serializeJiraRules(rules));
    const entry = await entries.create({
      description: "work",
      startedAt: STARTED_AT,
      duration: 60,
      jiraKey: opts.jiraKey === undefined ? "projectkey-123" : opts.jiraKey,
      tagIds: opts.tagIds,
    });
    return { entry, ruleProjectId: ruleProject.id };
  }

  function fetchedTags(
    entryId: number,
  ): Promise<{ label: string; sourceField: string | null }[]> {
    return exec.select(
      "SELECT t.label, t.source_field AS sourceField FROM entry_tags et JOIN tags t ON t.id = et.tag_id WHERE et.entry_id = ? ORDER BY t.id",
      [entryId],
    );
  }

  function projectIdOf(entryId: number): Promise<number | null> {
    return exec
      .select<{ project_id: number | null }>(
        "SELECT project_id FROM time_entries WHERE id = ?",
        [entryId],
      )
      .then((rows) => rows[0].project_id);
  }

  /** The engine reads what it is handed, so a second apply needs a fresh read. */
  async function reload(id: number): Promise<TimeEntry> {
    const all = await entries.listAll();
    const found = all.find((e) => e.id === id);
    if (!found) throw new Error(`entry ${id} missing`);
    return found;
  }

  function mockValues(...values: string[]): void {
    (jira.discoverFieldValues as jest.Mock).mockResolvedValue([
      candidate("customfield_xxxxx", values),
    ]);
  }

  describe("matching", () => {
    it("matches the project segment, uppercased, and nothing else", async () => {
      const { ruleProjectId } = await setup();
      const expected = { ...RULE, projectId: ruleProjectId };
      expect(await service.matchRule("projectkey-123")).toEqual(expected);
      expect(await service.matchRule("PROJECTKEY-9")).toEqual(expected);
      // No raw startsWith: a project that merely begins alike misses.
      expect(await service.matchRule("PROJECTKEYX-1")).toBeNull();
      expect(await service.matchRule("OTHERKEY-123")).toBeNull();
      expect(await service.matchRule(null)).toBeNull();
      expect(await service.matchRule("")).toBeNull();
      expect(await service.matchRule("not a key")).toBeNull();
    });

    it("jiraKeySegment is the text before the first dash", () => {
      expect(jiraKeySegment("projectkey-123")).toBe("PROJECTKEY");
      expect(jiraKeySegment("META-INFRA-7")).toBe("META");
      expect(jiraKeySegment("nope")).toBeNull();
    });

    it("round-trips rules through the settings store, and reads garbage as none", async () => {
      const { ruleProjectId } = await setup();
      expect(await service.loadRules()).toEqual([
        { ...RULE, projectId: ruleProjectId },
      ]);
      await service.saveRules([]);
      expect(await service.loadRules()).toEqual([]);
      await settings.set("jiraRules", "garbage");
      expect(await service.loadRules()).toEqual([]);
    });
  });

  describe("extraction", () => {
    const rule: JiraRule = {
      projectKey: "PROJECTKEY",
      projectId: 1,
      tagSources: ["customfield_xxxxx", "customfield_yyyyy"],
    };

    it("takes every shape's values, trimmed, and drops blanks and duplicates", () => {
      const candidates: FieldValueCandidate[] = [
        candidate("customfield_xxxxx", [" Alpha ", "alpha", "  "]),
        candidate("customfield_yyyyy", ["beta", "gamma"]),
        candidate("customfield_zzzzz", ["ignored"]),
      ];
      expect(extractTagValues(candidates, rule)).toEqual([
        "Alpha",
        "beta",
        "gamma",
      ]);
    });

    it("ignores fields the rule does not list", () => {
      expect(
        extractTagValues([candidate("customfield_other", ["nope"])], rule),
      ).toEqual([]);
    });
  });

  describe("apply", () => {
    it("replaces the project and adds the rule's tags with provenance", async () => {
      const { entry, ruleProjectId } = await setup();
      mockValues("Alpha");

      const summary = await service.applyRuleToEntry(entry);

      expect(summary).toEqual({
        applied: true,
        ruleKey: "PROJECTKEY",
        projectReplaced: true,
        tagsAdded: ["Alpha"],
        tagsNoop: [],
      });
      expect(await projectIdOf(entry.id)).toBe(ruleProjectId);
      expect(await fetchedTags(entry.id)).toEqual([
        { label: "Alpha", sourceField: "customfield_xxxxx" },
      ]);
    });

    it("treats a tag the entry already carries as a noop, whatever the spelling", async () => {
      const manual = await tags.create("alpha");
      const { entry, ruleProjectId } = await setup({ tagIds: [manual.id] });
      mockValues("ALPHA");

      const summary = await service.applyRuleToEntry(entry);

      // The project switch still happens; the tag is left exactly as it is.
      expect(summary).toMatchObject({
        applied: true,
        projectReplaced: true,
        tagsAdded: [],
        tagsNoop: ["alpha"],
      });
      expect(await projectIdOf(entry.id)).toBe(ruleProjectId);
      expect(await fetchedTags(entry.id)).toEqual([
        { label: "alpha", sourceField: null },
      ]);
      // Nothing was renamed and no second tag row appeared.
      expect((await tags.list()).map((t) => t.label)).toEqual(["alpha"]);
    });

    it("attaches an existing tag without giving it provenance", async () => {
      await tags.create("Alpha");
      const { entry } = await setup();
      mockValues("Alpha");

      const summary = await service.applyRuleToEntry(entry);

      expect(summary.tagsAdded).toEqual(["Alpha"]);
      expect(await fetchedTags(entry.id)).toEqual([
        { label: "Alpha", sourceField: null },
      ]);
    });

    it("never removes a tag the rule did not produce", async () => {
      const kept = await tags.create("Manual");
      const { entry } = await setup({ tagIds: [kept.id] });
      mockValues("Alpha");

      await service.applyRuleToEntry(entry);

      expect((await fetchedTags(entry.id)).map((t) => t.label)).toEqual([
        "Manual",
        "Alpha",
      ]);
    });

    it("changes nothing the second time, project included", async () => {
      const { entry } = await setup();
      mockValues("Alpha");

      const first = await service.applyRuleToEntry(entry);
      const second = await service.applyRuleToEntry(await reload(entry.id));
      expect(first).toMatchObject({ applied: true, projectReplaced: true });
      expect(second).toMatchObject({
        applied: false,
        reason: "noChanges",
        projectReplaced: false,
        tagsNoop: ["Alpha"],
      });
    });

    it("applies the project even when the rule has no tag source", async () => {
      const { entry, ruleProjectId } = await setup({
        rules: [{ ...RULE, tagSources: [] }],
      });

      const summary = await service.applyRuleToEntry(entry);

      expect(summary).toMatchObject({ applied: true, tagsAdded: [] });
      expect(await projectIdOf(entry.id)).toBe(ruleProjectId);
    });

    it("refuses to fire while Jira mode is off", async () => {
      const { entry } = await setup({ jiraMode: false });
      mockValues("Alpha");

      const summary = await service.applyRuleToEntry(entry);

      expect(summary).toEqual({
        applied: false,
        projectReplaced: false,
        tagsAdded: [],
        tagsNoop: [],
        reason: "jiraModeOff",
      });
      expect(jira.discoverFieldValues).not.toHaveBeenCalled();
      expect(await fetchedTags(entry.id)).toEqual([]);
    });

    it("skips an entry without a key, and one no rule matches", async () => {
      await setup();
      const noKey = await entries.create({
        description: "work",
        startedAt: STARTED_AT,
        duration: 60,
      });
      const otherKey = await entries.create({
        description: "work",
        startedAt: STARTED_AT,
        duration: 60,
        jiraKey: "OTHERKEY-1",
      });

      expect((await service.applyRuleToEntry(noKey)).reason).toBe("noJiraKey");
      expect((await service.applyRuleToEntry(otherKey)).reason).toBe("noRule");
    });

    it("reports noRule when nothing is configured", async () => {
      const { entry } = await setup({ rules: [] });
      expect((await service.applyRuleToEntry(entry)).reason).toBe("noRule");
    });

    it("applies a group with one fetch, uniformly", async () => {
      const { ruleProjectId } = await setup();
      mockValues("Alpha");
      const members = await Promise.all(
        [1, 2].map(() =>
          entries.create({
            description: "same work",
            startedAt: STARTED_AT,
            duration: 60,
            jiraKey: "PROJECTKEY-123",
          }),
        ),
      );

      const summaries = await service.applyRules(members);

      expect(summaries).toHaveLength(2);
      expect(
        summaries.every((s) => s.applied && s.tagsAdded[0] === "Alpha"),
      ).toBe(true);
      expect(jira.discoverFieldValues).toHaveBeenCalledTimes(1);
      for (const member of members) {
        expect(await projectIdOf(member.id)).toBe(ruleProjectId);
        expect(await fetchedTags(member.id)).toEqual([
          { label: "Alpha", sourceField: "customfield_xxxxx" },
        ]);
      }
    });

    it("aborts the whole group when the fetch fails", async () => {
      await setup();
      (jira.discoverFieldValues as jest.Mock).mockRejectedValue({
        kind: "issueNotFound",
        message: "Issue not found",
      });
      const members = await Promise.all(
        [1, 2].map(() =>
          entries.create({
            description: "same work",
            startedAt: STARTED_AT,
            duration: 60,
            jiraKey: "PROJECTKEY-123",
          }),
        ),
      );

      await expect(service.applyRules(members)).rejects.toMatchObject({
        kind: "issueNotFound",
      });
      expect(await exec.select("SELECT entry_id FROM entry_tags")).toEqual([]);
    });
  });

  describe("discovery caching", () => {
    it("caches the field list and the per-key values for the session", async () => {
      const fields = [
        {
          id: "customfield_xxxxx",
          name: "A",
          fieldType: "option",
          customType: null,
        },
      ];
      jest.spyOn(jira, "listCustomFields").mockResolvedValue(fields);

      await expect(service.listCustomFields()).resolves.toEqual(fields);
      await service.listCustomFields();
      expect(jira.listCustomFields).toHaveBeenCalledTimes(1);

      await service.discoverFieldValues("PROJECTKEY-123");
      await service.discoverFieldValues("PROJECTKEY-123");
      expect(jira.discoverFieldValues).toHaveBeenCalledTimes(1);
    });

    it("does not cache a failed fetch", async () => {
      const mock = jira.discoverFieldValues as jest.Mock;
      mock.mockRejectedValueOnce({ kind: "network", message: "Network error" });
      mock.mockResolvedValueOnce([]);

      await expect(
        service.discoverFieldValues("PROJECTKEY-123"),
      ).rejects.toMatchObject({ kind: "network" });
      await expect(
        service.discoverFieldValues("PROJECTKEY-123"),
      ).resolves.toEqual([]);
    });

    it("clearCaches forces a fresh fetch", async () => {
      await service.discoverFieldValues("PROJECTKEY-123");
      service.clearCaches();
      await service.discoverFieldValues("PROJECTKEY-123");
      expect(jira.discoverFieldValues).toHaveBeenCalledTimes(2);
    });
  });
});
