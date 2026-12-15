#!/usr/bin/env node
// Splices the install notes (templates/release-install-notes.md) into a GitHub
// release body. Idempotent: the section between the start/end markers is
// replaced on re-runs, otherwise the section is prepended above the existing
// body. __VERSION__ in the template is replaced with the release version.
//
// usage: node tools/release-notes.mjs <version> [--edit]
//   <version>  release version without the leading v, e.g. 0.1.0-beta.4
//   --edit     write the result back via `gh release edit` (needs write access)
//
// The workflow token has contents:write; a local gh login may not.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const START = '<!-- release-notes:install:start -->';
const END = '<!-- release-notes:install:end -->';

const version = process.argv[2];
const edit = process.argv.includes('--edit');
if (!version || version.startsWith('--')) {
  console.error('usage: node tools/release-notes.mjs <version> [--edit]');
  process.exit(1);
}

const template = readFileSync(
  new URL('../templates/release-install-notes.md', import.meta.url),
  'utf8',
);
const section = template.replaceAll('__VERSION__', version).trim();

const gh = (args) => execFileSync('gh', args, { encoding: 'utf8' });
const tag = version.startsWith('v') ? version : `v${version}`;
const body = gh(['release', 'view', tag, '--json', 'body', '-q', '.body']).trim();

let spliced;
const start = body.indexOf(START);
const end = body.indexOf(END);
if (start !== -1 && end !== -1 && end > start) {
  spliced = body.slice(0, start) + section + body.slice(end + END.length);
} else {
  spliced = `${section}\n\n${body}`;
}

if (edit) {
  const file = `/tmp/release-notes-body-${tag}.md`;
  writeFileSync(file, `${spliced}\n`);
  gh(['release', 'edit', tag, '--notes-file', file]);
  console.log(`release ${tag} body updated from ${file}`);
} else {
  process.stdout.write(`${spliced}\n`);
}
