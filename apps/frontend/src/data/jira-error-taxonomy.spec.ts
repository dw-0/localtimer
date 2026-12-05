import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JIRA_ERROR_KINDS } from "./jira.service";

const libRs = join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "apps",
  "backend",
  "src",
  "lib.rs",
);

function rustJiraErrorKinds(): string[] {
  const source = readFileSync(libRs, "utf8");
  const body = source.slice(
    source.indexOf("pub enum JiraErrorKind {") +
      "pub enum JiraErrorKind {".length,
    source.indexOf("\n    }", source.indexOf("pub enum JiraErrorKind {")),
  );
  const variants = [...body.matchAll(/^ {8}([A-Z][A-Za-z0-9]*),$/gm)].map(
    ([, v]) => v.charAt(0).toLowerCase() + v.slice(1),
  );
  expect(variants).not.toHaveLength(0);
  return variants;
}

describe("Jira failure taxonomy", () => {
  it("matches the Rust JiraErrorKind variants, in order, as serialized", () => {
    expect(JIRA_ERROR_KINDS).toEqual(rustJiraErrorKinds());
  });
});
