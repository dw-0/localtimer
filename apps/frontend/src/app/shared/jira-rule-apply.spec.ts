import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../../test-utils/node-sqlite-executor";
import { EntriesService } from "../../data/entries.service";
import { EXECUTOR } from "../../data/executor";
import {
  type FieldValueCandidate,
  JiraService,
} from "../../data/jira.service";
import {
  serializeJiraRules,
  type JiraRule,
} from "../../data/settings-codec";
import { ProjectsService } from "../../data/projects.service";
import { SettingsService } from "../../data/settings.service";
import { TagsService } from "../../data/tags.service";
import { TimeStore } from "../../data/time-store";
import type { RunningEntry } from "../../data/session.service";
import { AppSettings } from "../features/settings/app-settings";
import {
  applyRulesOnTimerStart,
  JiraRuleApplyService,
} from "./jira-rule-apply";

jest.mock("@spartan-ng/brain/sonner", () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { toast } = require("@spartan-ng/brain/sonner");

/** Placeholder ids only — never a real project key or field id. */
const RULE: JiraRule = {
  projectKey: "PROJECTKEY",
  projectId: 0,
  tagSources: ["customfield_xxxxx"],
};
const STARTED_AT = "2026-10-02T09:00:00+02:00";
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function candidate(values: string[]): FieldValueCandidate {
  return {
    fieldId: "customfield_xxxxx",
    fieldName: "Tag source",
    fieldType: "option",
    shape: values.length > 1 ? "selectArray" : "select",
    values,
  };
}

describe("JiraRuleApplyService (the shared 'key resolved → apply' path)", () => {
  let exec: NodeSqliteExecutor;
  let service: JiraRuleApplyService;
  let jira: JiraService;
  let entries: EntriesService;
  let settings: SettingsService;
  let ruleProjectId: number;

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    settings = TestBed.inject(SettingsService);
    jira = TestBed.inject(JiraService);
    entries = TestBed.inject(EntriesService);
    ruleProjectId = (await TestBed.inject(ProjectsService).create("Target")).id;
    jest.spyOn(jira, "discoverFieldValues").mockResolvedValue([]);
    service = TestBed.inject(JiraRuleApplyService);
  });

  /** One rule for the placeholder key, plus one entry carrying its key. */
  async function setup(opts: { jiraMode?: boolean; tagIds?: number[] } = {}) {
    if (opts.jiraMode !== false) await settings.set("jiraMode", "1");
    await settings.set(
      "jiraRules",
      serializeJiraRules([{ ...RULE, projectId: ruleProjectId }]),
    );
    const entry = await entries.create({
      description: "work",
      startedAt: STARTED_AT,
      duration: 60,
      jiraKey: "projectkey-123",
      tagIds: opts.tagIds,
    });
    // the settings signal the gate reads follows the stored mode
    TestBed.inject(AppSettings).jiraMode.set(opts.jiraMode !== false);
    return entry;
  }

  function running(jiraKey: string, tagIds: number[] = []): RunningEntry {
    return {
      description: "work",
      startedAt: Date.now(),
      projectId: null,
      tagIds,
      token: "token-1",
      jiraKey,
    };
  }

  it("entry: applies the rule — project replaced, tags attached", async () => {
    const entry = await setup();
    (jira.discoverFieldValues as jest.Mock).mockResolvedValue([
      candidate(["Sprint 1"]),
    ]);

    const summary = await service.applyToEntry(entry);

    expect(summary).toMatchObject({
      applied: true,
      projectReplaced: true,
      tagsAdded: ["Sprint 1"],
    });
    const rows = await exec.select(
      "SELECT t.label, t.source_field AS sourceField FROM entry_tags et JOIN tags t ON t.id = et.tag_id WHERE et.entry_id = ?",
      [entry.id],
    );
    expect(rows).toEqual([{ label: "Sprint 1", sourceField: "customfield_xxxxx" }]);
    expect(
      await exec.select(
        "SELECT project_id AS projectId FROM time_entries WHERE id = ?",
        [entry.id],
      ),
    ).toEqual([{ projectId: ruleProjectId }]);
  });

  it("entry: Jira mode off is a silent skip, nothing written", async () => {
    const entry = await setup({ jiraMode: false });

    const summary = await service.applyToEntry(entry);

    expect(summary.reason).toBe("jiraModeOff");
    expect(await exec.select("SELECT COUNT(*) AS c FROM entry_tags")).toEqual([
      { c: 0 },
    ]);
  });

  it("starting run: the rule's project replaces and tags are additive", async () => {
    await setup();
    const existing = await TestBed.inject(TagsService).create("kept", null);
    await TestBed.inject(TimeStore).refresh(); // the run's held tags are looked up in the store
    (jira.discoverFieldValues as jest.Mock).mockResolvedValue([
      candidate(["Sprint 1", "kept"]),
    ]);

    const result = await service.resolveStartingRun(
      running("projectkey-123", [existing.id]),
    );

    // "kept" is already held: a clean noop, the run's id stays as it is; the
    // missing value is attached behind it.
    expect(result).toMatchObject({ projectId: ruleProjectId });
    expect(result?.tagIds[0]).toBe(existing.id);
    expect(result?.tagIds).toHaveLength(2);
    expect(await exec.select("SELECT label FROM tags ORDER BY id")).toEqual([
      { label: "kept" },
      { label: "Sprint 1" },
    ]);
  });

  it("starting run: creates a missing tag with its provenance", async () => {
    await setup();
    (jira.discoverFieldValues as jest.Mock).mockResolvedValue([
      candidate(["Sprint 2"]),
    ]);

    const result = await service.resolveStartingRun(running("projectkey-123"));

    const tags = await exec.select(
      "SELECT label, source_field AS sourceField FROM tags",
    );
    expect(tags).toEqual([
      { label: "Sprint 2", sourceField: "customfield_xxxxx" },
    ]);
    expect(result?.tagIds).toHaveLength(1);
    expect(result?.projectId).toBe(ruleProjectId);
  });

  it("starting run: no rule or no key resolves to null (nothing applied)", async () => {
    await setup();
    expect(await service.resolveStartingRun(running("OTHERKEY-1"))).toBeNull();
    expect(await service.resolveStartingRun(running(""))).toBeNull();
  });

  it("a failed fetch surfaces once and applies nothing", async () => {
    await setup();
    (jira.discoverFieldValues as jest.Mock).mockRejectedValue(
      new Error("jira unreachable"),
    );
    jest.spyOn(console, "error").mockImplementation(() => undefined);

    const onApplied = jest.fn();
    applyRulesOnTimerStart(service, running("projectkey-123"), onApplied);
    await flush();
    await flush();

    expect(onApplied).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("Apply Jira rules failed", {
      description: "jira unreachable",
    });
  });
});
