import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';

async function warningsFor(config: Record<string, unknown>): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-config-unknown-'));
  try {
    await writeFile(join(dir, 'package.json'), '{"name":"c","version":"1.0.0"}\n', 'utf8');
    await writeFile(join(dir, 'unshit.config.json'), JSON.stringify(config, null, 2), 'utf8');
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
    try {
      await loadConfig(dir);
    } finally {
      console.warn = original;
    }
    return warnings;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('an unknown config key is reported once and the scan continues', async () => {
  const warnings = await warningsFor({ nope: 1 });
  assert.equal(warnings.length, 1, `expected one warning, got: ${JSON.stringify(warnings)}`);
  assert.match(warnings[0]!, /ignoring unknown config key "nope"/);
  assert.doesNotMatch(warnings[0]!, /did you mean/);
});

test('a key one edit away from a real key suggests the real key', async () => {
  const warnings = await warningsFor({ scanComponentStyle: true });
  assert.equal(warnings.length, 1, JSON.stringify(warnings));
  assert.match(warnings[0]!, /ignoring unknown config key "scanComponentStyle"/);
  assert.match(warnings[0]!, /did you mean "scanComponentStyles"\?/);
});

test('a config with only known keys warns about nothing', async () => {
  const warnings = await warningsFor({
    include: ['.ts'],
    exclude: ['node_modules'],
    disabledRules: [],
    runtimeTokens: ['--brand'],
    verifyCommand: 'npm test',
    scanComponentStyles: true,
  });
  assert.deepEqual(warnings, []);
});

test('an unknown key does not stop the config from loading', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-config-unknown-'));
  try {
    await writeFile(join(dir, 'unshit.config.json'), '{"nope":1,"include":[".ts"]}', 'utf8');
    const original = console.warn;
    console.warn = () => {};
    try {
      const config = await loadConfig(dir);
      assert.deepEqual(config.include, ['.ts']);
      assert.ok(config.exclude.length > 0, 'defaults still apply');
    } finally {
      console.warn = original;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
