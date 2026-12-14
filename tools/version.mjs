#!/usr/bin/env node
/**
 * Single-source-of-truth helper for the app version.
 *
 * `apps/backend/tauri.conf.json` is authoritative: it is what the About pane
 * and the window title display (`app.package_info().version`). The other
 * files carry the same number for tooling/build reasons and must not drift.
 *
 * Usage:
 *   node tools/version.mjs              print the version
 *   node tools/version.mjs --check      verify all sources agree (exit 1 on drift)
 *   node tools/version.mjs --write 0.2.0  set every source to that version
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Every file carrying the app version, relative to the workspace root. */
export const SOURCES = [
  "apps/backend/tauri.conf.json",
  "apps/backend/Cargo.toml",
  "Cargo.lock",
  "package.json",
];

/** How to read the version out of one file. */
export const READERS = {
  "apps/backend/tauri.conf.json": (text) => JSON.parse(text).version,
  "apps/backend/Cargo.toml": (text) => {
    const m = text.match(/^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m);
    if (!m) throw new Error("no [package] version in apps/backend/Cargo.toml");
    return m[1];
  },
  "Cargo.lock": (text) => {
    // \r?\n — windows checkouts arrive with CRLF line endings
    const m = text.match(
      /\[\[package\]\]\r?\nname = "localtimer"\r?\nversion = "([^"]+)"/,
    );
    if (!m) throw new Error("no localtimer package in Cargo.lock");
    return m[1];
  },
  "package.json": (text) => JSON.parse(text).version,
};

/** How to rewrite the version in one file. */
const WRITERS = {
  "apps/backend/tauri.conf.json": (text, v) =>
    replaceOnce(text, /"version"\s*:\s*"[^"]+"/, `"version": "${v}"`),
  "apps/backend/Cargo.toml": (text, v) =>
    replaceOnce(
      text,
      /^(\[package\][^[]*?^version\s*=\s*)"[^"]+"/m,
      `$1"${v}"`,
    ),
  "Cargo.lock": (text, v) =>
    replaceOnce(
      text,
      /(\[\[package\]\]\r?\nname = "localtimer"\r?\nversion = )"[^"]+"/,
      `$1"${v}"`,
    ),
  "package.json": (text, v) =>
    replaceOnce(text, /"version"\s*:\s*"[^"]+"/, `"version": "${v}"`),
};

function replaceOnce(text, pattern, replacement) {
  if (!pattern.test(text))
    throw new Error(`version pattern not found: ${pattern}`);
  return text.replace(pattern, replacement);
}

/** Read the version from every source. Throws if a source is unreadable. */
export function readVersions(root = ROOT) {
  return SOURCES.map((file) => ({
    file,
    version: READERS[file](readFileSync(resolve(root, file), "utf8")),
  }));
}

/** The authoritative version, as declared in apps/backend/tauri.conf.json. */
export function authoritativeVersion(root = ROOT) {
  return READERS["apps/backend/tauri.conf.json"](
    readFileSync(resolve(root, "apps/backend/tauri.conf.json"), "utf8"),
  );
}

/** Every source that disagrees with the authoritative version. */
export function drift(root = ROOT) {
  const expected = authoritativeVersion(root);
  return readVersions(root)
    .filter((entry) => entry.version !== expected)
    .map((entry) => ({ ...entry, expected }));
}

/** Write the version into every source. Returns the files actually changed. */
export function writeVersion(version, root = ROOT) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`not a semver version: ${version}`);
  }
  const changed = [];
  for (const file of SOURCES) {
    const path = resolve(root, file);
    const before = readFileSync(path, "utf8");
    const after = WRITERS[file](before, version);
    if (after !== before) {
      writeFileSync(path, after);
      changed.push(file);
    }
  }
  return changed;
}

function main(argv) {
  if (argv[0] === "--check") {
    const bad = drift();
    if (bad.length === 0) {
      console.log(
        `version ${authoritativeVersion()} is consistent across ${SOURCES.length} sources`,
      );
      return 0;
    }
    console.error(`version drift against apps/backend/tauri.conf.json:`);
    for (const entry of bad) {
      console.error(
        `  ${entry.file}: found ${entry.version}, expected ${entry.expected}`,
      );
    }
    console.error(
      `run: node tools/version.mjs --write ${authoritativeVersion()}`,
    );
    return 1;
  }
  if (argv[0] === "--write") {
    const version = argv[1];
    if (!version) {
      console.error("usage: node tools/version.mjs --write <version>");
      return 2;
    }
    const changed = writeVersion(version);
    console.log(
      changed.length
        ? `set ${version} in:\n  ${changed.join("\n  ")}`
        : `already ${version} everywhere`,
    );
    return 0;
  }
  console.log(authoritativeVersion());
  return 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main(process.argv.slice(2));
}
