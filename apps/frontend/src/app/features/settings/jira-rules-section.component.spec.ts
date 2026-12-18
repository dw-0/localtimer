import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../../../data/executor";
import type { Project, TimeEntry } from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { JiraRulesService } from "../../../data/jira-rules.service";
import { ProjectsService } from "../../../data/projects.service";
import { JiraRulesSection } from "./jira-rules-section.component";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const PROJECTS: Project[] = [
  { id: 1, name: "Alpha", color: null },
  { id: 2, name: "Beta", color: null },
];

/** Instance-global custom fields; ids are placeholders, never real ones. */
const FIELDS = [
  {
    id: "customfield_xxxxx",
    name: "Sprint",
    fieldType: "com.atlassian.jira.plugin.system.customfieldtypes",
    customType: "com.atlassian.jira.issue.customfields.option.Options",
  },
  {
    id: "customfield_yyyyy",
    name: "Release Train",
    fieldType: "com.atlassian.jira.plugin.system.customfieldtypes",
    customType: "com.atlassian.jira.issue.customfields.option.Options",
  },
  {
    id: "customfield_zzzzz",
    name: "Date Note",
    fieldType: "com.atlassian.jira.plugin.system.customfieldtypes",
    customType: "com.atlassian.jira.plugin.system.customfieldtypes:date",
  },
];

function rulesStub(partial: Record<string, unknown> = {}) {
  return {
    loadRules: jest.fn().mockResolvedValue([]),
    saveRules: jest.fn().mockResolvedValue(undefined),
    listCustomFields: jest.fn().mockResolvedValue(FIELDS),
    discoverFieldValues: jest.fn().mockResolvedValue([]),
    clearCaches: jest.fn(),
    ...partial,
  };
}

describe("JiraRulesSection", () => {
  let exec: NodeSqliteExecutor;

  let fixture!: import("@angular/core").ComponentFixture<JiraRulesSection>;
  const settle = async () => {
    fixture.detectChanges();
    await flush();
    fixture.detectChanges();
  };

  async function render(
    rules: unknown = rulesStub(),
    ledger: TimeEntry[] = [],
  ) {
    await TestBed.configureTestingModule({
      imports: [JiraRulesSection],
      providers: [
        { provide: EXECUTOR, useValue: exec },
        {
          provide: ProjectsService,
          useValue: { list: () => Promise.resolve(PROJECTS) },
        },
        {
          provide: EntriesService,
          useValue: { listAll: () => Promise.resolve(ledger) },
        },
        { provide: JiraRulesService, useValue: rules },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(JiraRulesSection);
    fixture.detectChanges();
    await flush();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    /** Clicks by label and lets the draft signals re-render. */
    const click = async (label: string) => {
      const b = [...el.querySelectorAll("button")].find(
        (x) => x.textContent?.trim() === label,
      );
      if (!b) throw new Error(`button "${label}" not found`);
      b.click();
      await settle();
    };
    return { el, rules, click, settle };
  }

  const keyInput = (el: HTMLElement) =>
    el.querySelector<HTMLInputElement>('input[aria-label="Jira project key"]')!;
  const projectSelect = (el: HTMLElement) =>
    el.querySelector<HTMLSelectElement>('select[aria-label="App project"]')!;

  beforeEach(() => {
    exec = new NodeSqliteExecutor();
  });

  it("shows the empty state and saves nothing", async () => {
    const { el, rules, click } = await render();
    expect(el.textContent).toContain("No rules yet");
    await click("Add rule");
    expect(rules.saveRules).not.toHaveBeenCalled();
  });

  it("adds a rule, normalizes the key to uppercase and saves on project pick", async () => {
    const { el, rules, click } = await render();
    await click("Add rule");
    const input = keyInput(el);
    input.value = "projkey";
    input.dispatchEvent(new Event("input"));
    await settle();
    expect(input.value).toBe("PROJKEY");

    const select = projectSelect(el);
    select.value = "1";
    select.dispatchEvent(new Event("change"));
    await settle();

    expect(rules.saveRules).toHaveBeenCalledWith([
      { projectKey: "PROJKEY", projectId: 1, tagSources: [] },
    ]);
  });

  it("flags a duplicate project key inline and does not save it", async () => {
    const rules = rulesStub({
      loadRules: jest.fn().mockResolvedValue([
        { projectKey: "ONE", projectId: 1, tagSources: [] },
      ]),
    });
    const { el, click } = await render(rules);
    await click("Add");
    const input = keyInput(el);
    input.value = "one";
    input.dispatchEvent(new Event("input"));
    await settle();
    expect(el.textContent).toContain(
      "A rule for this project key already exists.",
    );
    expect(rules.saveRules).not.toHaveBeenCalled();
  });

  it("deletes a rule only after a confirming second click", async () => {
    const rules = rulesStub({
      loadRules: jest.fn().mockResolvedValue([
        { projectKey: "ONE", projectId: 1, tagSources: [] },
        { projectKey: "TWO", projectId: 2, tagSources: [] },
      ]),
    });
    const { el, rules: r, click } = await render(rules);
    const masterHas = (key: string) =>
      [...el.querySelectorAll("button")].some((b) =>
        b.textContent?.includes(key),
      );
    expect(masterHas("ONE")).toBe(true);

    // First click arms; nothing is written and the rule stays.
    await click("Delete rule");
    expect(el.textContent).toContain("Confirm delete");
    expect(r.saveRules).not.toHaveBeenCalled();
    expect(masterHas("ONE")).toBe(true);

    // Second click removes and persists the remaining rule.
    await click("Confirm delete");
    expect(masterHas("ONE")).toBe(false);
    expect(r.saveRules).toHaveBeenCalledWith([
      { projectKey: "TWO", projectId: 2, tagSources: [] },
    ]);
  });

  it("disarms the delete confirmation on rule switch or draft edit", async () => {
    const rules = rulesStub({
      loadRules: jest.fn().mockResolvedValue([
        { projectKey: "ONE", projectId: 1, tagSources: [] },
        { projectKey: "TWO", projectId: 2, tagSources: [] },
      ]),
    });
    const { el, click } = await render(rules);
    await click("Delete rule");
    expect(el.textContent).toContain("Confirm delete");

    // Switching to the other rule disarms again.
    const two = [...el.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("TWO"),
    )!;
    two.click();
    await settle();
    expect(el.textContent).toContain("Delete rule");
    expect(el.textContent).not.toContain("Confirm delete");

    // Re-arm, then touch the draft: the stale arm must not survive an edit.
    await click("Delete rule");
    const input = keyInput(el);
    input.value = "TWOX";
    input.dispatchEvent(new Event("input"));
    await settle();
    expect(el.textContent).toContain("Delete rule");
    expect(el.textContent).not.toContain("Confirm delete");
  });

  it("renders a rule whose app project no longer resolves as invalid and keeps it", async () => {
    const rules = rulesStub({
      loadRules: jest.fn().mockResolvedValue([
        { projectKey: "GONE", projectId: 99, tagSources: [] },
      ]),
    });
    const { el, click } = await render(rules);
    expect(el.textContent).toContain("GONE");
    expect(el.textContent).toContain("no app project");
    expect(el.textContent).toContain("no longer exists");
    // Kept, never dropped: no write happens for an invalid rule.
    expect(rules.saveRules).not.toHaveBeenCalled();
  });

  it("lists tag sources with name and field id, filtered to tag shapes", async () => {
    const rules = rulesStub({
      loadRules: jest.fn().mockResolvedValue([
        { projectKey: "TAGS", projectId: 1, tagSources: ["customfield_xxxxx"] },
      ]),
    });
    const { el, click } = await render(rules);
    // The date field is hidden by the shape gate, and the gate is counted.
    expect(el.textContent).toContain("1 instance fields hidden");
    await click("Add tag source (2)");
    expect(el.textContent).toContain("customfield_xxxxx");
    expect(el.textContent).not.toContain("customfield_zzzzz");
    // Selected sources show their field id next to the discovered name.
    expect(el.textContent).toContain("Sprint");
  });

  it("toggles a tag source through the picker and persists it", async () => {
    const rules = rulesStub({
      loadRules: jest.fn().mockResolvedValue([
        { projectKey: "TAGS", projectId: 2, tagSources: [] },
      ]),
    });
    const { el, rules: stub, click } = await render(rules);
    await click("Add tag source (2)");
    const checkbox = el.querySelector<HTMLButtonElement>(
      '#tag-source-customfield_xxxxx',
    );
    if (!checkbox) throw new Error("Sprint checkbox not found");
    checkbox.click();
    await settle();
    expect(stub.saveRules).toHaveBeenCalledWith([
      { projectKey: "TAGS", projectId: 2, tagSources: ["customfield_xxxxx"] },
    ]);
  });

  it("shows discovered example values for the selected rule", async () => {
    const rules = rulesStub({
      loadRules: jest.fn().mockResolvedValue([
        { projectKey: "KEY1", projectId: 1, tagSources: [] },
      ]),
      discoverFieldValues: jest.fn().mockResolvedValue([
        {
          fieldId: "customfield_xxxxx",
          fieldName: "Sprint",
          fieldType: null,
          shape: "select",
          values: ["Sprint 1", "Sprint 2"],
        },
      ]),
    });
    const { el, click } = await render(rules, [
      { jiraKey: "KEY1-7", updatedAt: "2026-01-02T00:00:00.000Z" },
    ] as TimeEntry[]);
    await click("Add tag source (2)");
    expect(el.textContent).toContain("Sprint 1 · Sprint 2");
  });

  it("samples the ledger's most recent key, not projectKey-1", async () => {
    const rules = rulesStub({
      loadRules: jest.fn().mockResolvedValue([
        { projectKey: "KEY1", projectId: 1, tagSources: [] },
      ]),
    });
    const { click, rules: stub } = await render(rules, [
      { jiraKey: "KEY1-3", updatedAt: "2026-01-01T00:00:00.000Z" },
      { jiraKey: "KEY1-9", updatedAt: "2026-01-05T00:00:00.000Z" },
      { jiraKey: "OTHER-1", updatedAt: "2026-01-09T00:00:00.000Z" },
    ] as TimeEntry[]);
    await click("Add tag source (2)");
    expect(stub.discoverFieldValues).toHaveBeenCalledWith("KEY1-9");
  });

  it("skips discovery when the ledger holds no key for the project", async () => {
    const rules = rulesStub({
      loadRules: jest.fn().mockResolvedValue([
        { projectKey: "KEY1", projectId: 1, tagSources: [] },
      ]),
    });
    const { click, rules: stub } = await render(rules, [
      { jiraKey: "OTHER-1", updatedAt: "2026-01-09T00:00:00.000Z" },
    ] as TimeEntry[]);
    await click("Add tag source (2)");
    expect(stub.discoverFieldValues).not.toHaveBeenCalled();
  });

  it("shows the real field-list failure instead of the connection hint", async () => {
    const rules = rulesStub({
      loadRules: jest.fn().mockResolvedValue([
        { projectKey: "TAGS", projectId: 1, tagSources: [] },
      ]),
      listCustomFields: jest
        .fn()
        .mockRejectedValue({
          kind: "invalidPat",
          message: "Jira rejected the PAT",
        }),
    });
    const { el, click } = await render(rules);
    // The button count is 0 because nothing loaded; opening the picker
    // retries and still fails — the error text replaces the generic hint.
    await click("Add tag source (0)");
    expect(el.textContent).toContain("Jira rejected the PAT");
    expect(el.textContent).not.toContain("check the Jira connection");
  });
});