import { TestBed } from "@angular/core/testing";
import { toast } from "@spartan-ng/brain/sonner";
import type { TimeEntry } from "../../../data/domain";
import {
  type RuleApplySummary,
  JiraRulesService,
} from "../../../data/jira-rules.service";
import { TimeStore } from "../../../data/time-store";
import {
  describeApplies,
  describeApply,
  JiraRuleApplyActionService,
} from "./jira-rule-apply-action";

jest.mock("@spartan-ng/brain/sonner", () => ({
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn() },
}));

const ENTRY: TimeEntry = {
  id: 1,
  description: "work",
  startedAt: "2026-10-02T09:00:00+02:00",
  duration: 3600,
  projectId: null,
  tagIds: [],
  jiraKey: "PROJECTKEY-123",
  jiraIssueKey: null,
  jiraWorklogId: null,
  jiraIssueId: null,
  jiraSyncedAt: null,
  updatedAt: null,
  billed: null,
  billedIncrement: null,
  billedMode: null,
};

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function summary(over: Partial<RuleApplySummary> = {}): RuleApplySummary {
  return {
    applied: false,
    projectReplaced: false,
    tagsAdded: [],
    tagsNoop: [],
    ...over,
  };
}

describe("JiraRuleApplyActionService (the manual apply action)", () => {
  let applyRules: jest.Mock;
  let refresh: jest.Mock;
  let service: JiraRuleApplyActionService;

  beforeEach(() => {
    (toast.success as jest.Mock).mockClear();
    (toast.info as jest.Mock).mockClear();
    (toast.error as jest.Mock).mockClear();
    applyRules = jest.fn();
    refresh = jest.fn();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: JiraRulesService, useValue: { applyRules } },
        { provide: TimeStore, useValue: { refresh } },
      ],
    });
    service = TestBed.inject(JiraRuleApplyActionService);
  });

  it("applies, refreshes the store when something changed, and toasts the summary", async () => {
    applyRules.mockResolvedValue([
      summary({
        applied: true,
        ruleKey: "PROJECTKEY",
        projectReplaced: true,
        tagsAdded: ["Alpha", "Beta"],
        tagsNoop: ["Gamma"],
      }),
    ]);

    const summaries = await service.apply([ENTRY]);
    await flush();

    expect(applyRules).toHaveBeenCalledWith([ENTRY]);
    expect(refresh).toHaveBeenCalled();
    expect(summaries).toHaveLength(1);
    expect(toast.success).toHaveBeenCalledWith("Jira rules applied", {
      description: "Project replaced · 2 tags added · 1 tag already present",
    });
  });

  it("skips the refresh and toasts info when nothing applied", async () => {
    applyRules.mockResolvedValue([
      summary({ reason: "noRule", ruleKey: "PROJECTKEY" }),
    ]);

    await service.apply([ENTRY]);
    await flush();

    expect(refresh).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Jira rules not applied", {
      description: "No rule for PROJECTKEY",
    });
  });

  it("surfaces a rejected apply once through reportFailure", async () => {
    applyRules.mockRejectedValue(new Error("PAT expired"));

    service.applyAndReport([ENTRY]);
    await flush();

    expect(refresh).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("Apply Jira rules failed", {
      description: "PAT expired",
    });
  });

  it("phrases every engine reason honestly", () => {
    expect(describeApply(summary({ reason: "jiraModeOff" }))).toBe(
      "Jira mode is off — rules do not fire",
    );
    expect(describeApply(summary({ reason: "noJiraKey" }))).toBe(
      "No valid Jira key",
    );
    expect(describeApply(summary({ reason: "noRule" }))).toBe(
      "No rule configured",
    );
    expect(
      describeApply(summary({ reason: "noRule", ruleKey: "PROJECTKEY" })),
    ).toBe("No rule for PROJECTKEY");
    expect(describeApply(summary({ reason: "noChanges" }))).toBe(
      "Nothing to change — project and tags already applied",
    );
    expect(
      describeApply(
        summary({
          applied: true,
          projectReplaced: false,
          tagsAdded: ["Alpha"],
          tagsNoop: [],
        }),
      ),
    ).toBe("1 tag added");
  });

  it("describes a group as member count + the uniform outcome", () => {
    const s = summary({
      applied: true,
      projectReplaced: true,
      tagsAdded: ["Alpha"],
    });
    expect(describeApplies([s, s])).toBe(
      "2 entries · Project replaced · 1 tag added",
    );
    expect(describeApplies([s])).toBe("Project replaced · 1 tag added");
  });
});
