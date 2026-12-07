import {
  parseJiraRules,
  serializeJiraRules,
  validateJiraRules,
  type JiraRule,
} from "./settings-codec";

const RULE: JiraRule = {
  projectKey: "PROJECTKEY",
  projectId: 7,
  tagSources: ["customfield_xxxxx"],
};

describe("jiraRules codec", () => {
  it("round-trips a rule list through its stored JSON string", () => {
    const rules = [RULE, { ...RULE, projectKey: "OTHERKEY", tagSources: [] }];
    expect(parseJiraRules(serializeJiraRules(rules))).toEqual(rules);
  });

  it("reads unset, blank, unparsable or foreign shapes as an empty list", () => {
    for (const raw of [
      null,
      "",
      "   ",
      "garbage",
      "{",
      "{}",
      "null",
      JSON.stringify(RULE),
    ]) {
      expect(parseJiraRules(raw)).toEqual([]);
    }
  });

  it("drops the whole list when one row is invalid", () => {
    const broken = [
      RULE,
      { projectKey: "", projectId: 3, tagSources: [] },
    ] as unknown as JiraRule[];
    expect(parseJiraRules(serializeJiraRules(broken))).toEqual([]);
    expect(
      parseJiraRules(
        serializeJiraRules([
          { projectKey: "PROJECTKEY", projectId: "7", tagSources: [] },
        ] as unknown as JiraRule[]),
      ),
    ).toEqual([]);
    expect(
      parseJiraRules(
        serializeJiraRules([
          { projectKey: "PROJECTKEY", projectId: 7, tagSources: "x" },
        ] as unknown as JiraRule[]),
      ),
    ).toEqual([]);
  });

  it("drops the whole list when two rules share a project key", () => {
    expect(
      parseJiraRules(
        serializeJiraRules([
          RULE,
          { projectKey: "PROJECTKEY", projectId: 9, tagSources: [] },
        ]),
      ),
    ).toEqual([]);
  });

  it("normalizes a stored key to uppercase and trims tag sources", () => {
    expect(
      parseJiraRules(
        serializeJiraRules([
          { projectKey: " projectkey ", projectId: 3, tagSources: [" customfield_xxxxx "] },
        ]),
      ),
    ).toEqual([
      { projectKey: "PROJECTKEY", projectId: 3, tagSources: ["customfield_xxxxx"] },
    ]);
  });

  it("validateJiraRules rejects a duplicate key and normalizes the list", () => {
    expect(validateJiraRules([RULE, { ...RULE, projectId: 9 }])).toEqual({
      rules: [RULE],
      duplicateKey: "PROJECTKEY",
    });
    expect(
      validateJiraRules([
        { projectKey: " projectkey ", projectId: 3, tagSources: [" customfield_xxxxx "] },
      ]),
    ).toEqual({
      rules: [
        { projectKey: "PROJECTKEY", projectId: 3, tagSources: ["customfield_xxxxx"] },
      ],
      duplicateKey: null,
    });
    expect(validateJiraRules([])).toEqual({ rules: [], duplicateKey: null });
  });
});
