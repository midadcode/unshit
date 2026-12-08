import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FileEntry, PluginConfig } from '../src/contracts.js';
import { runPlugin } from '../src/core/plugin-runner.js';
import { renderPhpPluginScript } from '../src/plugins/php-validator.js';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-php-sql-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Runs the rendered PHP plugin over `files` exactly as the scanner does. */
async function runPhpPlugin(dir: string, files: Record<string, string>) {
  const script = join(dir, 'php-validator.mjs');
  await writeFile(script, renderPhpPluginScript(), 'utf8');
  const entries: FileEntry[] = [];
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(dir, relPath.replace(/[\\/]/g, '_'));
    await writeFile(absPath, content, 'utf8');
    entries.push({ absPath, relPath, ext: '.php', content, lines: content.split('\n') });
  }
  const plugin: PluginConfig = {
    name: 'php-validator',
    command: process.execPath,
    args: [script],
    extensions: ['.php'],
    timeoutMs: 20000,
  };
  const res = await runPlugin(plugin, dir, entries);
  assert.equal(res.error, undefined, `plugin error: ${res.error}`);
  return res.findings.filter((f) => f.ruleId === 'php/sql-non-sargable');
}

function lineOf(source: string, needle: string): number {
  const index = source.split('\n').findIndex((line) => line.includes(needle));
  assert.ok(index >= 0, `fixture is missing the marker: ${needle}`);
  return index + 1;
}

const POSITIVES = `<?php

use Illuminate\\Support\\Facades\\DB;

class SearchService
{
    public function byName($term)
    {
        return DB::table('users')->where('name', 'like', '%' . $term . '%')->get();
    }

    public function byEmail($email)
    {
        return DB::table('users')->whereRaw('LOWER(email) = ?', [$email])->first();
    }

    public function byDay($day)
    {
        return DB::table('orders')->whereDate('created_at', $day)->get();
    }

    public function byYear($year)
    {
        return DB::select('select * from orders where year(created_at) = ?', [$year]);
    }

    public function rawLike($q)
    {
        return DB::table('users')->whereRaw('name like ?', ['%' . $q . '%'])->get();
    }
}
`;

const NEGATIVES = `<?php

use Illuminate\\Support\\Facades\\DB;

class SearchService
{
    public function prefix($term)
    {
        return DB::table('users')->where('name', 'like', $term . '%')->get();
    }

    public function fixedPrefix()
    {
        return DB::table('users')->where('code', 'like', 'ACME-%')->get();
    }

    public function exact($email)
    {
        return DB::table('users')->where('email', $email)->first();
    }

    public function ids(array $ids)
    {
        return DB::table('users')->whereIn('id', $ids)->get();
    }

    public function range($start, $end)
    {
        return DB::table('orders')->whereBetween('created_at', [$start, $end])->get();
    }

    public function rawRange($start)
    {
        return DB::table('orders')->whereRaw('created_at >= ?', [$start])->get();
    }

    public function ordered()
    {
        return DB::table('users')->orderBy('name')->get();
    }

    public function computed($name)
    {
        $lower = strtolower($name);
        return DB::table('users')->where('slug', $lower)->first();
    }

    public function documented()
    {
        // whereRaw('LOWER(email) = ?') cannot use the index either.
        /* whereDate('created_at', $day) would compile to date(created_at) = ? */
        return 'whereDate(created_at) wraps the column';
    }
}
`;

test('php/sql-non-sargable flags wildcard LIKE, function-wrapped columns and whereDate', async () => {
  await withTempDir(async (dir) => {
    const findings = await runPhpPlugin(dir, { 'app/Services/SearchService.php': POSITIVES });

    assert.deepEqual(
      findings.map((f) => f.span.line).sort((a, b) => a - b),
      [
        lineOf(POSITIVES, "'like', '%' . $term"),
        lineOf(POSITIVES, 'LOWER(email) = ?'),
        lineOf(POSITIVES, "whereDate('created_at'"),
        lineOf(POSITIVES, 'year(created_at) = ?'),
        lineOf(POSITIVES, "whereRaw('name like ?'"),
      ].sort((a, b) => a - b),
      'one finding per non-sargable shape, on the line of the call',
    );

    for (const finding of findings) {
      assert.equal(finding.ruleId, 'php/sql-non-sargable');
      assert.equal(finding.category, 'performance');
      assert.equal(finding.severity, 'warn');
      assert.equal(finding.fixability, 'manual');
      assert.equal(finding.file, 'app/Services/SearchService.php');
      assert.ok(finding.confidence > 0 && finding.confidence < 1);
      assert.ok(finding.evidence.length > 0, 'evidence is the offending line');
    }

    const messages = findings.map((f) => f.message).join(' ');
    assert.ok(messages.includes('LIKE pattern starts with a wildcard'), 'names the wildcard LIKE');
    assert.ok(messages.includes('whereDate(created_at)'), 'names the whereDate call');
    assert.ok(messages.includes('year(created_at)'), 'names the wrapped function');
  });
});

test('php/sql-non-sargable stays quiet on sargable and unrelated code', async () => {
  await withTempDir(async (dir) => {
    const findings = await runPhpPlugin(dir, { 'app/Services/SearchService.php': NEGATIVES });
    assert.deepEqual(findings, [], 'no finding on prefix LIKE, ranges, plain where, comments or quoted text');
  });
});

test('php/sql-non-sargable survives quoted delimiters, inline patterns and static calls', async () => {
  await withTempDir(async (dir) => {
    const source = `<?php
return DB::table('users')->where('name', 'like', '%,foo')->get();
return DB::select("select * from users where name like '%foo%'");
return Post::whereDate('created_at', $day)->get();
`;
    const findings = await runPhpPlugin(dir, { 'app/Quoted.php': source });
    assert.deepEqual(
      findings.map((f) => f.span.line).sort((a, b) => a - b),
      [2, 3, 4],
      'a comma inside the pattern, an inline pattern and a static whereDate all still report',
    );
  });
});

test('php/sql-non-sargable ignores projections and the wrong binding', async () => {
  await withTempDir(async (dir) => {
    const findings = await runPhpPlugin(dir, {
      'app/Projections.php': `<?php
return DB::table('users')->selectRaw('LOWER(email) AS email')->get();
return DB::table('users')->whereRaw('name like ? and status = ?', ['prefix%', '%pending'])->get();
`,
    });
    assert.deepEqual(findings, [], 'a function in a projection and a non-LIKE binding are not findings');
  });
});

test('php/sql-non-sargable keys on the wildcard position, not on the word like', async () => {
  await withTempDir(async (dir) => {
    const trailing = await runPhpPlugin(dir, {
      'app/Trailing.php': `<?php\nreturn DB::table('users')->where('name', 'like', $term . '%')->get();\n`,
    });
    const leading = await runPhpPlugin(dir, {
      'app/Leading.php': `<?php\nreturn DB::table('users')->where('name', 'like', '%' . $term)->get();\n`,
    });

    assert.equal(trailing.length, 0, 'a trailing wildcard can use the index');
    assert.equal(leading.length, 1, 'a leading wildcard cannot');
  });
});
