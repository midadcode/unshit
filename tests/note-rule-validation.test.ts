import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const BIN = join(ROOT, 'bin', 'unshit.js');

function runNote(cwd: string, rule: string) {
  return spawnSync(process.execPath, [BIN, 'note', rule, 'x'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
}

test('note: unknown rule id exits 2 and leaves feedback untouched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-note-unknown-'));
  try {
    const r = runNote(dir, 'not-a-rule');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Unknown rule id: not-a-rule/);
    assert.equal(existsSync(join(dir, '.unshit', 'feedback.jsonl')), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('note: known rule id still records', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-note-known-'));
  try {
    const r = runNote(dir, 'react/god-file');
    assert.equal(r.status, 0, r.stderr);
    const raw = await readFile(join(dir, '.unshit', 'feedback.jsonl'), 'utf8');
    assert.match(raw, /"rule":"react\/god-file"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('note: near miss prints a suggestion', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-note-near-'));
  try {
    const r = runNote(dir, 'react/god-fil');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Did you mean: react\/god-file\?/);
    assert.equal(existsSync(join(dir, '.unshit', 'feedback.jsonl')), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('note: distant unknown rule id still prints a suggestion', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-note-distant-'));
  try {
    const r = runNote(dir, 'zzzzzzzzzzzzzzzzzzzz');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Unknown rule id: zzzzzzzzzzzzzzzzzzzz/);
    assert.match(r.stderr, /Did you mean: .+\?/);
    assert.equal(existsSync(join(dir, '.unshit', 'feedback.jsonl')), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
