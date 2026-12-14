/**
 * Guards the app version against drift. Run with `node --test tools/version.test.mjs`
 * (wired into the root `test` script).
 */
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  SOURCES,
  authoritativeVersion,
  drift,
  readVersions,
  writeVersion,
} from "./version.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dirs = [];

/** A throwaway workspace containing only the version-bearing files. */
function fixture(contents) {
  const dir = mkdtempSync(resolve(tmpdir(), "localtimer-version-"));
  dirs.push(dir);
  for (const file of SOURCES) {
    const path = resolve(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents[file]);
  }
  return dir;
}

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const clean = {
  "apps/backend/tauri.conf.json": JSON.stringify(
    { productName: "Localtimer", version: "1.2.3-beta.4" },
    null,
    2,
  ),
  "apps/backend/Cargo.toml":
    '[package]\nname = "localtimer"\nversion = "1.2.3-beta.4"\nedition = "2024"\n\n[dependencies]\nserde = "1"\n',
  "Cargo.lock":
    '[[package]]\nname = "other-crate"\nversion = "1.2.3-beta.4"\n\n[[package]]\nname = "localtimer"\nversion = "1.2.3-beta.4"\n',
  "package.json": JSON.stringify(
    { name: "localtimer", version: "1.2.3-beta.4" },
    null,
    2,
  ),
};

test("the real workspace agrees on one version", () => {
  const versions = readVersions(ROOT);
  const unique = new Set(versions.map((entry) => entry.version));
  assert.equal(
    unique.size,
    1,
    `drift: ${versions.map((e) => `${e.file}=${e.version}`).join(", ")}`,
  );
});

test("the authoritative version comes from tauri.conf.json", () => {
  assert.equal(authoritativeVersion(fixture(clean)), "1.2.3-beta.4");
});

test("drift() names every file that disagrees", () => {
  const dir = fixture({
    ...clean,
    "package.json": JSON.stringify(
      { name: "localtimer", version: "0.0.1" },
      null,
      2,
    ),
  });
  assert.deepEqual(drift(dir), [
    { file: "package.json", version: "0.0.1", expected: "1.2.3-beta.4" },
  ]);
});

test("drift() is empty when all sources match", () => {
  assert.deepEqual(drift(fixture(clean)), []);
});

test("writeVersion() rewrites every source and keeps it consistent", () => {
  const dir = fixture(clean);
  writeVersion("2.0.0-rc.1", dir);
  assert.deepEqual(drift(dir), []);
  assert.equal(authoritativeVersion(dir), "2.0.0-rc.1");
  // Cargo.lock must not touch unrelated packages sharing the same version string.
  assert.match(
    readFileSync(resolve(dir, "Cargo.lock"), "utf8"),
    /name = "other-crate"\nversion = "1\.2\.3-beta\.4"/,
  );
});

test("writeVersion() rejects anything that is not a version", () => {
  const dir = fixture(clean);
  assert.throws(() => writeVersion("beta", dir), /not a semver version/);
});

test("CRLF checkouts (windows runners) read and write too", () => {
  const crlf = Object.fromEntries(
    Object.entries(clean).map(([file, text]) => [
      file,
      text.replaceAll("\n", "\r\n"),
    ]),
  );
  const dir = fixture(crlf);
  assert.deepEqual(drift(dir), []);
  writeVersion("2.0.0-rc.1", dir);
  assert.deepEqual(drift(dir), []);
});
