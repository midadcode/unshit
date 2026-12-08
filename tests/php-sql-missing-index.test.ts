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
  const dir = await mkdtemp(join(tmpdir(), 'unshit-php-index-'));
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
  return res.findings.filter((f) => f.ruleId === 'php/sql-missing-index');
}

function lineOf(source: string, needle: string): number {
  const index = source.split('\n').findIndex((line) => line.includes(needle));
  assert.ok(index >= 0, `fixture is missing the marker: ${needle}`);
  return index + 1;
}

const MIGRATION = `<?php

use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('posts', function (Blueprint $table) {
            $table->id();
            $table->string('title');
            $table->string('slug')->unique();
            $table->foreignId('user_id')->constrained();
            $table->timestamp('published_at')->nullable();
            $table->string('status');
            $table->index('published_at');
        });

        Schema::create('comments', function (Blueprint $table) {
            $table->id();
            $table->foreignId('post_id')->constrained();
            $table->string('body');
        });
    }
};
`;

const APP = `<?php

use App\\Models\\Post;
use Illuminate\\Support\\Facades\\DB;

class PostSearch
{
    public function byTitle($title)
    {
        return Post::where('title', $title)->get();
    }

    public function bySlug($slug)
    {
        return Post::where('slug', $slug)->first();
    }

    public function byUser($id)
    {
        return Post::where('user_id', $id)->get();
    }

    public function published($from)
    {
        return DB::table('posts')->where('published_at', '>=', $from)->get();
    }

    public function byStatus($status)
    {
        return DB::table('posts')->where('status', $status)->get();
    }

    public function withComments()
    {
        return DB::table('posts')
            ->join('comments', 'comments.post_id', '=', 'posts.id')
            ->get();
    }

    public function orderedByTitle()
    {
        return Post::orderBy('title')->get();
    }
}
`;

const MIGRATION_PATH = 'database/migrations/2024_01_01_000000_create_posts_table.php';

test('php/sql-missing-index reports filter and join columns the migrations do not index', async () => {
  await withTempDir(async (dir) => {
    const findings = await runPhpPlugin(dir, { [MIGRATION_PATH]: MIGRATION, 'app/Services/PostSearch.php': APP });

    assert.deepEqual(
      findings.map((f) => f.span.line).sort((a, b) => a - b),
      [lineOf(APP, "Post::where('title'"), lineOf(APP, "where('status'")].sort((a, b) => a - b),
      'one finding per unindexed column, none for indexed ones',
    );

    for (const finding of findings) {
      assert.equal(finding.ruleId, 'php/sql-missing-index');
      assert.equal(finding.category, 'performance');
      assert.equal(finding.severity, 'warn');
      assert.equal(finding.fixability, 'manual');
      assert.equal(finding.file, 'app/Services/PostSearch.php');
      assert.ok(finding.confidence > 0 && finding.confidence < 1);
    }

    const messages = findings.map((f) => f.message).join(' ');
    assert.ok(messages.includes('posts.title'), 'names the unindexed column');
    assert.ok(messages.includes('posts.status'), 'names the second unindexed column');
    assert.ok(!messages.includes('posts.slug'), 'a unique column is indexed');
    assert.ok(!messages.includes('comments.post_id'), 'a foreign key column is indexed');
  });
});

test('php/sql-missing-index stays silent with no migration in the scanned set', async () => {
  await withTempDir(async (dir) => {
    const findings = await runPhpPlugin(dir, { 'app/Services/PostSearch.php': APP });
    assert.deepEqual(findings, [], 'no schema, no claim about indexes');
  });
});

test('php/sql-missing-index leaves tables it has no migration for alone', async () => {
  await withTempDir(async (dir) => {
    const findings = await runPhpPlugin(dir, {
      [MIGRATION_PATH]: MIGRATION,
      'app/Services/InvoiceSearch.php': `<?php\nreturn Invoice::where('total', $total)->get();\n`,
    });
    assert.deepEqual(findings, [], 'a model whose table the schema does not know is not guessed at');
  });
});

test('php/sql-missing-index applies a later ALTER even when it is scanned first', async () => {
  await withTempDir(async (dir) => {
    const findings = await runPhpPlugin(dir, {
      'database/migrations/2023_12_01_000000_add_status_index_to_posts_table.php': `<?php
return new class {
    public function up(): void
    {
        Schema::table('posts', function (Blueprint $table) {
            $table->index('status');
        });
    }
};
`,
      [MIGRATION_PATH]: MIGRATION,
      'app/Services/PostSearch.php': APP,
    });

    assert.deepEqual(
      findings.map((f) => f.span.line),
      [lineOf(APP, "Post::where('title'")],
      'the ALTER adds the index on status, so only the title filter still reports',
    );
  });
});

test('php/sql-missing-index stays at zero on a fully indexed schema', async () => {
  await withTempDir(async (dir) => {
    const findings = await runPhpPlugin(dir, {
      'database/migrations/2024_01_01_000000_create_accounts_table.php': `<?php
return new class {
    public function up(): void
    {
        Schema::create('accounts', function (Blueprint $table) {
            $table->id();
            $table->string('code')->unique();
            $table->string('label')->index();
        });
    }
};
`,
      'app/Services/AccountSearch.php': `<?php
return DB::table('accounts')->where('code', $code)->first();
return DB::table('accounts')->where('label', $label)->first();
`,
    });
    assert.deepEqual(findings, [], 'indexed and unique columns stay quiet');
  });
});

const REVIEW_MIGRATION = `<?php

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('posts', function (Blueprint $table) {
            $table->id();
            $table->string('title');
        });

        Schema::create('comments', function (Blueprint $table) {
            $table->id();
            $table->foreignId('post_id')->constrained();
            $table->string('body');
        });

        Schema::create('reactions', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('post_id');
        });

        Schema::create('tokens', function (Blueprint $table) {
            $table->uuid('id');
            $table->string('value');
        });

        Schema::create('notes', function (Blueprint $table) {
            $table->id();
            $table->text('body');
            $table->fullText('body');
        });

        Schema::create('files', function (Blueprint $table) {
            $table->id();
            $table->foreignIdFor(User::class)->constrained();
        });

        Schema::create('ghosts', function (Blueprint $table) {
            $table->id();
            $table->string('code');
        });
    }

    public function down(): void
    {
        Schema::create('phantoms', function (Blueprint $table) {
            $table->id();
            $table->string('code');
        });
    }
};
`;

const REVIEW_APP = `<?php

class ReviewSearch
{
    public function token($id)
    {
        return DB::table('tokens')->where('id', $id)->first();
    }

    public function note($body)
    {
        return DB::table('notes')->where('body', $body)->first();
    }

    public function file($id)
    {
        return DB::table('files')->where('user_id', $id)->first();
    }

    public function phantom($code)
    {
        return DB::table('phantoms')->where('code', $code)->first();
    }

    public function withComments($id)
    {
        return Post::where('id', $id)->whereHas('comments', function ($q) {
            $q->where('body', $body);
        })->get();
    }

    public function withReactions()
    {
        return Post::join('reactions', 'reactions.post_id', '=', 'posts.id')->get();
    }
}
`;

test('php/sql-missing-index handles ids, full-text, foreignIdFor, down() bodies and joins', async () => {
  await withTempDir(async (dir) => {
    const findings = await runPhpPlugin(dir, {
      'database/migrations/2024_01_01_000000_create_review_tables.php': REVIEW_MIGRATION,
      'app/Services/ReviewSearch.php': REVIEW_APP,
    });

    assert.deepEqual(
      findings.map((f) => f.span.line).sort((a, b) => a - b),
      [
        lineOf(REVIEW_APP, "DB::table('tokens')"),
        lineOf(REVIEW_APP, "DB::table('notes')"),
        lineOf(REVIEW_APP, "Post::join('reactions'"),
      ].sort((a, b) => a - b),
      'a uuid id with no key, a full-text-only column and an unindexed join column report; foreignIdFor, a down() table and a closure column do not',
    );
  });
});

test('unshit init --auto registers the php plugin and scan reports php/sql-missing-index', async () => {
  await withTempDir(async (dir) => {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(dir, 'database', 'migrations'), { recursive: true });
    await writeFile(join(dir, 'database', 'migrations', '2024_01_01_000000_create_posts_table.php'), MIGRATION, 'utf8');
    await writeFile(
      join(dir, 'PostSearch.php'),
      `<?php
class PostSearch
{
    public function byTitle($title)
    {
        return Post::where('title', $title)->get();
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
    assert.ok(script.includes('php/sql-missing-index'));

    const scan = await runScan(dir, config, [], { noCache: true, allowPlugins: true });
    const hits = scan.findings.filter((f) => f.ruleId === 'php/sql-missing-index');
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.file, 'PostSearch.php');
    assert.equal(hits[0]?.span.line, 6);
  });
});
