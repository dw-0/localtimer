import { isValidJiraKey, normalizeJiraKey } from "./jira-key";

describe("normalizeJiraKey", () => {
  it("empty string, whitespace-only, null and undefined yield null (the field is optional)", () => {
    expect(normalizeJiraKey("")).toBeNull();
    expect(normalizeJiraKey("   ")).toBeNull();
    expect(normalizeJiraKey(null)).toBeNull();
    expect(normalizeJiraKey(undefined)).toBeNull();
  });

  it("valid keys are UPPERCASE-normalized", () => {
    expect(normalizeJiraKey("abc-12")).toBe("ABC-12");
    expect(normalizeJiraKey("a1B2-34")).toBe("A1B2-34");
    expect(normalizeJiraKey("ABC-12")).toBe("ABC-12");
  });

  it("trims the input before validating and normalizing", () => {
    expect(normalizeJiraKey("  abc-12  ")).toBe("ABC-12");
    expect(normalizeJiraKey("\tabc-12\n")).toBe("ABC-12");
  });

  it("covers underscored projects and digits in the project part", () => {
    expect(normalizeJiraKey("a_b-1")).toBe("A_B-1");
    expect(normalizeJiraKey("a0b-0")).toBe("A0B-0");
  });

  it("covers multi-word project keys (dashes inside the project part)", () => {
    expect(normalizeJiraKey("meta-infra-7")).toBe("META-INFRA-7");
    expect(normalizeJiraKey("META-INFRA-7")).toBe("META-INFRA-7");
    expect(normalizeJiraKey("ABC-123-456")).toBe("ABC-123-456");
  });

  it.each([
    ["123-45", "numeric project"],
    ["ABC-", "missing number"],
    ["ABC", "missing dash and number"],
    ["-123", "leading dash"],
    ["A--1", "double dash"],
    ["AB C-1", "space inside"],
    ["ABC-12a", "non-digit tail"],
    ["ABC-1_2", "underscore in the number"],
  ])("invalid shape (%s: %s) -> null", (raw) => {
    expect(normalizeJiraKey(raw)).toBeNull();
  });
});

describe("isValidJiraKey", () => {
  it("empty and whitespace-only are always valid (optional field)", () => {
    expect(isValidJiraKey("")).toBe(true);
    expect(isValidJiraKey("   ")).toBe(true);
  });

  it("accepts any casing of a valid key (trimmed)", () => {
    expect(isValidJiraKey("abc-12")).toBe(true);
    expect(isValidJiraKey("  AbC-123  ")).toBe(true);
    expect(isValidJiraKey("A_B-1")).toBe(true);
    expect(isValidJiraKey("ab-1")).toBe(true);
  });

  it.each([
    ["123-45", "numeric project"],
    ["ABC-", "missing number"],
    ["ABC", "missing dash"],
    ["-123", "leading dash"],
    ["ABC-12a", "non-digits"],
    ["AB C-1", "inner space"],
    ["A--1", "double dash"],
  ])("rejects %p (%s)", (raw) => {
    expect(isValidJiraKey(raw)).toBe(false);
  });
});
