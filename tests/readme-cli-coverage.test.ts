import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = join(REPO_ROOT, 'bin', 'unshit.js');
const README = join(REPO_ROOT, 'README.md');

/**
 * Commands that are real but deliberately not listed in `--help`, so the README may document them.
 * Keep this list explicit and commented: loosening the assertion instead hides the drift this test
 * exists to catch.
 */
const HIDDEN_FROM_HELP = new Set(['context']);

function helpCommands(): string[] {
  const help = execFileSync(process.execPath, [BIN, '--help'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const lines = help.split('\n');
  const start = lines.findIndex((line) => line.trim() === 'Commands:');
  assert.ok(start >= 0, '`unshit --help` has no `Commands:` block');
  const names: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') break;
    const name = line.trim().split(/\s+/)[0];
    if (name !== undefined && /^[a-z][a-z-]*$/.test(name)) names.push(name);
  }
  return names;
}

function readmeCommands(): string[] {
  const readme = readFileSync(README, 'utf8');
  const names = new Set<string>();
  // One table row may document more than one command (`unshit note ...` / `unshit notes`), so read
  // every `unshit <command>` in a row rather than only the first one after the leading pipe.
  for (const line of readme.split('\n')) {
    if (!line.startsWith('|')) continue;
    for (const match of line.matchAll(/`unshit ([a-z-]+)/g)) {
      if (match[1] !== undefined) names.add(match[1]);
    }
  }
  return [...names];
}

test('every command in --help has a row in the README CLI table', () => {
  const documented = new Set(readmeCommands());
  const missing = helpCommands().filter((name) => !documented.has(name));
  assert.deepEqual(missing, [], `README CLI table is missing: ${missing.join(', ')}`);
});

test('every command in the README CLI table exists in --help or is a known hidden command', () => {
  const real = new Set([...helpCommands(), ...HIDDEN_FROM_HELP]);
  const unknown = readmeCommands().filter((name) => !real.has(name));
  assert.deepEqual(unknown, [], `README documents commands that do not exist: ${unknown.join(', ')}`);
});
