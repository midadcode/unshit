import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FileEntry, PluginConfig } from '../src/contracts.js';
import { runInit } from '../src/core/init.js';
import { runPlugin } from '../src/core/plugin-runner.js';
import { runScan } from '../src/core/scanner.js';
import { loadConfig } from '../src/config.js';
import { renderPhpPluginScript } from '../src/plugins/php-validator.js';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-php-loop-'));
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
  return res.findings.filter((f) => f.ruleId === 'php/query-in-loop');
}

function lineOf(source: string, needle: string): number {
  const index = source.split('\n').findIndex((line) => line.includes(needle));
  assert.ok(index >= 0, `fixture is missing the marker: ${needle}`);
  return index + 1;
}

const POSITIVES = `<?php

use App\\Models\\Post;
use App\\Models\\User;
use Illuminate\\Support\\Facades\\DB;

class ReportService
{
    public function loadUsers(array $ids): array
    {
        $out = [];
        foreach ($ids as $id) {
            $out[] = User::find($id);
        }
        return $out;
    }

    public function postsByUser(array $users)
    {
        $rows = [];
        foreach ($users as $user) {
            $rows[] = Post::where('user_id', $user->id)->get();
        }
        return $rows;
    }

    public function drainQueue($queue, $query)
    {
        $rows = [];
        while ($queue->count() > 0) {
            $item = $queue->pop();
            $rows[] = $query->where('id', $item)->first();
        }
        return $rows;
    }

    public function rawInFor(int $n)
    {
        for ($i = 0; $i < $n; $i++) {
            DB::select('select * from users where id = ?', [$i]);
        }
    }

    public function singleStatementLoop(array $ids)
    {
        foreach ($ids as $id) Post::find($id);
    }
}
`;

const NEGATIVES = `<?php

use App\\Models\\Post;
use Illuminate\\Http\\Request;

class GoodService
{
    public function posts(array $userIds)
    {
        return Post::whereIn('user_id', $userIds)->with('author')->get();
    }

    public function builtThenRun(array $ids)
    {
        $q = Post::query();
        foreach ($ids as $id) {
            $q->orWhere('user_id', $id);
        }
        return $q->get();
    }

    public function requestAndCollectionReads(Request $request, $items)
    {
        $out = [];
        foreach ($items as $item) {
            $out[] = $request->get('page');
            $out[] = $items->get($item);
            $out[] = Cache::get('report-version');
            $out[] = config('reports.page_size');
        }
        return $out;
    }

    public function commentedAndQuoted(array $ids)
    {
        foreach ($ids as $id) {
            // Post::find($id);
            /* User::where('id', $id)->first(); */
            $sql = 'select * from users where id = 1';
        }
    }

    public function queryOutsideLoop(array $ids)
    {
        $first = User::find($ids[0]);
        foreach ($ids as $id) {
            $ids[] = $id;
        }
        return $first;
    }
}
`;

test('php/query-in-loop flags every query shape inside a loop, and only there', async () => {
  await withTempDir(async (dir) => {
    const findings = await runPhpPlugin(dir, { 'app/Services/ReportService.php': POSITIVES });

    assert.deepEqual(
      findings.map((f) => f.span.line).sort((a, b) => a - b),
      [
        lineOf(POSITIVES, 'User::find($id);'),
        lineOf(POSITIVES, "Post::where('user_id'"),
        lineOf(POSITIVES, '$query->where('),
        lineOf(POSITIVES, 'DB::select('),
        lineOf(POSITIVES, 'foreach ($ids as $id) Post::find($id);'),
      ].sort((a, b) => a - b),
      'one finding per query, on the line of the call',
    );

    for (const finding of findings) {
      assert.equal(finding.ruleId, 'php/query-in-loop');
      assert.equal(finding.category, 'performance');
      assert.equal(finding.severity, 'warn');
      assert.equal(finding.fixability, 'manual');
      assert.equal(finding.file, 'app/Services/ReportService.php');
      assert.ok(finding.confidence > 0 && finding.confidence < 1);
      assert.ok(finding.evidence.length > 0, 'evidence is the offending line');
    }

    const messages = findings.map((f) => f.message).join(' ');
    assert.ok(messages.includes('User::find'), 'names the static model call');
    assert.ok(messages.includes('query builder chain'), 'names a builder chain');
    assert.ok(messages.includes('DB::select'), 'names the raw query');
  });
});

test('php/query-in-loop stays quiet on batched, request, collection and commented code', async () => {
  await withTempDir(async (dir) => {
    const findings = await runPhpPlugin(dir, { 'app/Services/GoodService.php': NEGATIVES });
    assert.deepEqual(findings, [], 'no finding on correct or unrelated code');
  });
});

test('php/query-in-loop needs the loop: the same query at top level is not flagged', async () => {
  await withTempDir(async (dir) => {
    const inLoop = await runPhpPlugin(dir, {
      'app/InLoop.php': '<?php\nforeach ($ids as $id) {\n    $u = User::find($id);\n}\n',
    });
    const atTopLevel = await runPhpPlugin(dir, {
      'app/AtTopLevel.php': '<?php\n$u = User::find($ids[0]);\n',
    });

    assert.equal(inLoop.length, 1);
    assert.equal(atTopLevel.length, 0, 'the rule keys on loop context, not on the call text');
  });
});

test('php/query-in-loop skips tests, seeders and factories', async () => {
  await withTempDir(async (dir) => {
    const body = '<?php\nforeach ($ids as $id) {\n    $u = User::find($id);\n}\n';
    const findings = await runPhpPlugin(dir, {
      'tests/Unit/ReportTest.php': body,
      'database/seeders/UserSeeder.php': body,
      'database/factories/UserFactory.php': body,
      'app/ReportTest.php': body,
      'app/Services/ReportService.php': body,
    });
    assert.deepEqual(findings.map((f) => f.file), ['app/Services/ReportService.php']);
  });
});

test('php/query-in-loop reports a nested loop query once', async () => {
  await withTempDir(async (dir) => {
    const nested = `<?php
foreach ($users as $user) {
    foreach ($user->tags as $tag) {
        $posts[] = Post::where('tag_id', $tag->id)->get();
    }
}
`;
    const findings = await runPhpPlugin(dir, { 'app/Nested.php': nested });
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.span.line, lineOf(nested, "Post::where('tag_id'"));
  });
});

test('unshit init --auto registers the php plugin and scan reports php/query-in-loop', async () => {
  await withTempDir(async (dir) => {
    await writeFile(
      join(dir, 'ReportService.php'),
      `<?php
class ReportService
{
    public function load(array $ids)
    {
        $out = [];
        foreach ($ids as $id) {
            $out[] = User::find($id);
        }
        return $out;
    }
}
`,
      'utf8',
    );

    const code = await runInit(dir, { auto: true });
    assert.equal(code, 0);

    const config = await loadConfig(dir);
    assert.ok(config.plugins?.some((p) => p.name === 'php-validator'));

    const script = await readFile(join(dir, '.unshit', 'plugins', 'php-validator.mjs'), 'utf8');
    assert.ok(script.includes('php/query-in-loop'));

    const scan = await runScan(dir, config, [], { noCache: true, allowPlugins: true });
    const hits = scan.findings.filter((f) => f.ruleId === 'php/query-in-loop');
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.file, 'ReportService.php');
    assert.equal(hits[0]?.span.line, 8);
  });
});
