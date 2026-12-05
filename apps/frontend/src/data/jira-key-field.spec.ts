import { ApplicationRef, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { JiraKeyField } from "./jira-key-field";
import { JiraKeyValidation, JiraService } from "./jira.service";

/** A field's protocol test double: the service is stubbed, so the specs pin
 *  the field state machine (prefill, dedupe, race guard) only — the service's
 *  own rules live in jira.service.spec.ts. */
function stubJira(): {
  cachedIssue: jest.Mock;
  issueValidation: jest.Mock;
} {
  const cachedIssue = jest.fn().mockResolvedValue(null);
  const issueValidation = jest.fn().mockResolvedValue({ state: "error" });
  return { cachedIssue, issueValidation } as never;
}

/** Builds a field over a writable key signal inside an injection context
 *  (the module's prefill effect needs one). */
function field(
  jira: Partial<JiraService>,
  initial = "",
): JiraKeyField & { key: { (): string } & { set(v: string): void } } {
  const key = signal(initial);
  const f = TestBed.runInInjectionContext(
    () => new JiraKeyField(jira as JiraService, key),
  );
  return Object.assign(f, { key });
}

/** Drives the prefill effect (it runs in change detection), then settles the
 *  promises the module fires from it. */
async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    TestBed.inject(ApplicationRef).tick();
    await Promise.resolve();
  }
}

describe("JiraKeyField", () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  it("starts empty and silent", () => {
    expect(field(stubJira()).validation()).toBeNull();
  });

  it("prefills from the identity cache when the field opens with a key", async () => {
    const cached: JiraKeyValidation = {
      state: "ok",
      summary: "Fix the bug",
      status: "In Progress",
    };
    const jira = stubJira();
    jira.cachedIssue.mockResolvedValue(cached);
    const f = field(jira, "tproj-7");
    await flush();
    expect(jira.cachedIssue).toHaveBeenCalledWith("tproj-7");
    expect(f.validation()).toEqual(cached);
  });

  it("prefill stays silent for an empty or invalid key", async () => {
    const jira = stubJira();
    await flush();
    field(jira, "").key.set("");
    await flush();
    expect(jira.cachedIssue).not.toHaveBeenCalled();

    const bad = field(stubJira(), "nope");
    await flush();
    expect(bad.validation()).toBeNull();
  });

  it("prefill never overwrites a live check", async () => {
    const jira = stubJira();
    jira.cachedIssue.mockResolvedValue({
      state: "ok",
      summary: "old",
      status: "",
    });
    const f = field(jira, "TPROJ-9");
    f.validation.set({ state: "checking" });
    await flush();
    expect(f.validation()).toEqual({ state: "checking" });
  });

  it("blur flashes checking, then the resolved identity", async () => {
    const jira = stubJira();
    jira.issueValidation.mockResolvedValue({
      state: "ok",
      summary: "Fix the bug",
      status: "In Progress",
    });
    const f = field(jira, "tproj-9");
    await flush();
    f.validate();
    expect(f.validation()).toEqual({ state: "checking" });
    expect(jira.issueValidation).toHaveBeenCalledWith("tproj-9");
    await flush();
    expect(f.validation()).toEqual({
      state: "ok",
      summary: "Fix the bug",
      status: "In Progress",
    });
  });

  it("blur is a no-op for an empty key", () => {
    const jira = stubJira();
    const f = field(jira, "   ");
    f.validate();
    expect(jira.issueValidation).not.toHaveBeenCalled();
    expect(f.validation()).toBeNull();
  });

  it("applies a silent null (no PAT connected) without nagging", async () => {
    const jira = stubJira();
    jira.issueValidation.mockResolvedValue(null);
    const f = field(jira, "TPROJ-9");
    await flush();
    f.validate();
    await flush();
    expect(f.validation()).toBeNull();
  });

  it("applies a rejected check as no state at all", async () => {
    const jira = stubJira();
    jira.issueValidation.mockRejectedValue(new Error("boom"));
    const f = field(jira, "TPROJ-9");
    await flush();
    f.validate();
    await flush();
    expect(f.validation()).toBeNull();
  });

  it("re-blurring the same key reuses the result instead of checking again", async () => {
    const jira = stubJira();
    const f = field(jira, "TPROJ-9");
    await flush();
    f.validate();
    await flush();
    expect(jira.issueValidation).toHaveBeenCalledTimes(1);
    f.validate();
    expect(jira.issueValidation).toHaveBeenCalledTimes(1);
    expect(f.validation()).toEqual({ state: "error" });
  });

  it("a key change clears the stale identity and re-checks", async () => {
    const jira = stubJira();
    const f = field(jira, "TPROJ-9");
    await flush();
    f.validate();
    await flush();
    expect(f.validation()).toEqual({ state: "error" });
    f.key.set("TPROJ-10");
    f.reset();
    expect(f.validation()).toBeNull();
    f.validate();
    await flush();
    expect(jira.issueValidation).toHaveBeenCalledTimes(2);
    expect(f.validation()).toEqual({ state: "error" });
  });

  it("drops the response of a check whose key was replaced mid-flight", async () => {
    const jira = stubJira();
    let resolveCheck: (v: JiraKeyValidation | null) => void = () => undefined;
    jira.issueValidation.mockReturnValue(
      new Promise((r) => {
        resolveCheck = r;
      }),
    );
    const f = field(jira, "TPROJ-9");
    await flush();
    f.validate();
    f.key.set("TPROJ-10");
    f.reset();
    resolveCheck({ state: "ok", summary: "wrong", status: "" });
    await flush();
    expect(f.validation()).toBeNull();
  });

  it("reset drops the state and lets the same key be checked again", async () => {
    const jira = stubJira();
    const f = field(jira, "TPROJ-9");
    await flush();
    f.validate();
    await flush();
    f.reset();
    expect(f.validation()).toBeNull();
    f.validate();
    expect(jira.issueValidation).toHaveBeenCalledTimes(2);
    expect(f.validation()).toEqual({ state: "checking" });
  });
});
