import { pathToFileURL } from 'node:url';

/**
 * Returns a self-contained ESM plugin script for `.php` files:
 * runs `php -l` syntax check (when `php` is on PATH) plus basic PHP rules,
 * outputting strict JSON `Finding[]` on stdout.
 */
export const PHP_RULE_IDS = [
  'php/eval-usage',
  'php/debug-dump',
  'php/extract-usage',
  'php/error-suppression',
  'php/syntax-error',
  'php/query-in-loop',
] as const;
/**
 * Loop-aware query rule for the PHP plugin. The line rules above cannot see a loop, so this
 * walks the file with comments and string literals blanked, collects loop bodies, and reports
 * a database query call found inside one (the N+1 shape).
 *
 * Kept as source text because the plugin ships as one self-contained ESM script.
 */
const PHP_QUERY_IN_LOOP_SOURCE = `
const PHP_QUERY_METHODS = [
  'where', 'whereIn', 'whereNot', 'whereBetween', 'whereNull', 'find', 'findOrFail',
  'all', 'query', 'with', 'count', 'exists', 'first', 'firstOrFail', 'pluck', 'paginate',
  'simplePaginate', 'create', 'insert', 'updateOrCreate', 'update', 'delete', 'destroy',
  'value', 'sum', 'avg', 'max', 'min', 'orderBy', 'latest', 'oldest', 'select',
  'increment', 'decrement',
];
const PHP_DB_CALLS = [
  'DB::select(', 'DB::table(', 'DB::statement(', 'DB::insert(', 'DB::update(', 'DB::delete(',
  'DB::unprepared(', 'DB::transaction(', 'DB::connection(',
];
const PHP_CHAIN_OPENERS = [
  '->where(', '->whereIn(', '->whereNot(', '->whereBetween(', '->orWhere(', '->join(',
  '->leftJoin(', '->groupBy(', '->having(', '->orderBy(', '->limit(', '->offset(',
  '->select(', '->with(',
];
const PHP_CHAIN_TERMINALS = [
  '->get(', '->first(', '->firstOrFail(', '->find(', '->count(', '->exists(', '->pluck(',
  '->value(', '->paginate(', '->simplePaginate(', '->cursor(', '->chunk(', '->sum(',
  '->avg(', '->max(', '->min(', '->toArray(',
];
// A static call on one of these is not a database query even when the method name matches.
const PHP_NON_MODEL_CLASSES = [
  'self', 'static', 'parent', 'DB', 'Cache', 'Log', 'Str', 'Arr', 'Config', 'Event', 'Mail',
  'Notification', 'Storage', 'Queue', 'Bus', 'Gate', 'Auth', 'Hash', 'Crypt', 'Validator',
  'Route', 'URL', 'Redirect', 'Response', 'Request', 'File', 'Artisan', 'Blade', 'Redis',
  'Cookie', 'Session', 'Schema', 'Http',
];
const PHP_LOOP_KEYWORDS = ['foreach', 'for', 'while'];

const PHP_NEWLINE = String.fromCharCode(10);
const PHP_BACKSLASH = String.fromCharCode(92);

function phpIsSpace(ch) {
  return ch === ' ' || ch === String.fromCharCode(9) || ch === PHP_NEWLINE || ch === String.fromCharCode(13);
}

function phpIsWordChar(ch) {
  if (!ch) return false;
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '_';
}

function phpIsIdentifierChar(ch) {
  return phpIsWordChar(ch) || ch === '$';
}

/** Blank comments and string literals, keeping every offset and line break in place. */
function phpMaskSource(src) {
  const out = src.split('');
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== PHP_NEWLINE) { out[i] = ' '; i += 1; }
      continue;
    }
    if (ch === '#' && next !== '[') {
      while (i < src.length && src[i] !== PHP_NEWLINE) { out[i] = ' '; i += 1; }
      continue;
    }
    if (ch === '/' && next === '*') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] !== PHP_NEWLINE) out[i] = ' ';
        i += 1;
      }
      if (i < src.length) { out[i] = ' '; out[i + 1] = ' '; i += 2; }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out[i] = ' ';
      i += 1;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === PHP_BACKSLASH) {
          if (src[i] !== PHP_NEWLINE) out[i] = ' ';
          i += 1;
          if (i < src.length && src[i] !== PHP_NEWLINE) { out[i] = ' '; i += 1; }
          continue;
        }
        if (src[i] !== PHP_NEWLINE) out[i] = ' ';
        i += 1;
      }
      if (i < src.length) { out[i] = ' '; i += 1; }
      continue;
    }
    i += 1;
  }
  return out.join('');
}

function phpMatchPair(src, openIdx, openChar, closeChar) {
  let depth = 0;
  for (let i = openIdx; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function phpLoopKeywordAt(src, i) {
  for (const kw of PHP_LOOP_KEYWORDS) {
    if (!src.startsWith(kw, i)) continue;
    const prev = i > 0 ? src[i - 1] : '';
    if (phpIsIdentifierChar(prev)) continue;
    let j = i + kw.length;
    while (j < src.length && phpIsSpace(src[j])) j += 1;
    if (src[j] === '(') return kw;
  }
  return '';
}

/** Ranges of every loop body in the file: braced, alternative-syntax and single-statement. */
function phpLoopBodies(src) {
  const bodies = [];
  for (let i = 0; i < src.length; i += 1) {
    const kw = phpLoopKeywordAt(src, i);
    if (!kw) continue;
    let j = i + kw.length;
    while (j < src.length && phpIsSpace(src[j])) j += 1;
    const close = phpMatchPair(src, j, '(', ')');
    if (close < 0) continue;
    let k = close + 1;
    while (k < src.length && phpIsSpace(src[k])) k += 1;
    if (src[k] === '{') {
      const end = phpMatchPair(src, k, '{', '}');
      if (end > k) bodies.push({ start: k + 1, end });
      continue;
    }
    if (src[k] === ':') {
      const term = kw === 'foreach' ? 'endforeach' : kw === 'for' ? 'endfor' : 'endwhile';
      const end = src.indexOf(term, k + 1);
      if (end > k) bodies.push({ start: k + 1, end });
      continue;
    }
    let end = k;
    let depth = 0;
    while (end < src.length) {
      const ch = src[end];
      if (ch === '(' || ch === '[' || ch === '{') depth += 1;
      else if (ch === ')' || ch === ']' || ch === '}') {
        if (depth === 0) break;
        depth -= 1;
      } else if (ch === ';' && depth === 0) {
        end += 1;
        break;
      }
      end += 1;
    }
    if (end > k) bodies.push({ start: k, end });
  }
  return bodies;
}

function phpStatements(text) {
  const out = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(' || ch === '[') { depth += 1; continue; }
    if (ch === ')' || ch === ']') { if (depth > 0) depth -= 1; continue; }
    if (ch === '{') {
      if (depth === 0) { out.push({ text: text.slice(start, i), start }); start = i + 1; }
      depth += 1;
      continue;
    }
    if (ch === '}') {
      if (depth > 0) depth -= 1;
      if (depth === 0) { out.push({ text: text.slice(start, i), start }); start = i + 1; }
      continue;
    }
    if (ch === ';' && depth === 0) { out.push({ text: text.slice(start, i), start }); start = i + 1; }
  }
  if (start < text.length) out.push({ text: text.slice(start), start });
  return out;
}

/** Class name immediately before a ::method( call, or '' when it is not a model. */
function phpModelClassBefore(statement, idx) {
  let start = idx;
  while (start > 0 && phpIsWordChar(statement[start - 1])) start -= 1;
  const name = statement.slice(start, idx);
  if (!name) return '';
  const first = name[0];
  if (!(first >= 'A' && first <= 'Z')) return '';
  if (PHP_NON_MODEL_CLASSES.indexOf(name) >= 0) return '';
  const prev = statement[start - 1];
  if (prev === '$' || prev === '>' || prev === ':') return '';
  return name;
}

function phpFirstTokenIndex(statement, tokens) {
  let best = -1;
  for (const token of tokens) {
    const idx = statement.indexOf(token);
    if (idx >= 0 && (best < 0 || idx < best)) best = idx;
  }
  return best;
}

function phpQueryInStatement(statement) {
  for (const method of PHP_QUERY_METHODS) {
    const token = '::' + method + '(';
    let idx = statement.indexOf(token);
    while (idx >= 0) {
      const cls = phpModelClassBefore(statement, idx);
      if (cls) return { offset: idx - cls.length, target: cls + '::' + method };
      idx = statement.indexOf(token, idx + token.length);
    }
  }
  const dbIdx = phpFirstTokenIndex(statement, PHP_DB_CALLS);
  if (dbIdx >= 0) {
    for (const token of PHP_DB_CALLS) {
      if (statement.startsWith(token, dbIdx)) return { offset: dbIdx, target: token.slice(0, token.length - 1) };
    }
  }
  const opener = phpFirstTokenIndex(statement, PHP_CHAIN_OPENERS);
  const terminal = phpFirstTokenIndex(statement, PHP_CHAIN_TERMINALS);
  if (opener >= 0 && terminal >= 0) {
    return { offset: Math.min(opener, terminal), target: 'query builder chain' };
  }
  return null;
}

/** Offsets of every line start, built once per file so each finding is a binary search. */
function phpLineStarts(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i += 1) {
    if (src[i] === PHP_NEWLINE) starts.push(i + 1);
  }
  return starts;
}

function phpPositionOf(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: offset - starts[lo] + 1 };
}

/** Tests, seeders and factories run queries per row on purpose; they are not N+1 defects. */
function phpSkipsQueryInLoop(relPath) {
  const parts = relPath.split('/');
  const file = parts[parts.length - 1] || '';
  if (file.length > 8 && file.slice(file.length - 8) === 'Test.php') return true;
  for (const part of parts) {
    if (part === 'tests' || part === 'test' || part === 'seeders' || part === 'factories') return true;
  }
  return false;
}

function scanPhpQueryInLoop(content, relPath) {
  if (phpSkipsQueryInLoop(relPath)) return [];
  const masked = phpMaskSource(content);
  const bodies = phpLoopBodies(masked);
  if (bodies.length === 0) return [];
  const lines = content.split(PHP_NEWLINE);
  const starts = phpLineStarts(content);
  const findings = [];
  const seen = new Set();
  for (const body of bodies) {
    for (const statement of phpStatements(masked.slice(body.start, body.end))) {
      const match = phpQueryInStatement(statement.text);
      if (!match) continue;
      const at = phpPositionOf(starts, body.start + statement.start + match.offset);
      const key = at.line + '|' + match.target;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        ruleId: 'php/query-in-loop',
        category: 'performance',
        tier: 'heuristic',
        severity: 'warn',
        fixability: 'manual',
        confidence: 0.85,
        file: relPath,
        span: { line: at.line, column: at.column },
        message: 'Query inside a loop (' + match.target + '): one query per iteration. Move it out of the loop, or fetch the whole set once with whereIn()/with().',
        evidence: (lines[at.line - 1] || '').trim().slice(0, 120),
      });
    }
  }
  return findings;
}
`;

export function renderPhpPluginScript(): string {
  return `import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PHP_RULES = [
  {
    ruleId: 'php/eval-usage',
    severity: 'error',
    regex: /\\beval\\s*\\(/,
    message: 'Avoid eval() on dynamic PHP code; use explicit dispatch or templates.',
  },
  {
    ruleId: 'php/debug-dump',
    severity: 'warn',
    regex: /\\b(?:var_dump|dd|print_r)\\s*\\(/,
    message: 'Remove debug dump call (var_dump/dd/print_r) before committing.',
  },
  {
    ruleId: 'php/extract-usage',
    severity: 'warn',
    regex: /\\bextract\\s*\\(/,
    message: 'Avoid extract(); it pollutes symbol tables and hides variable origins.',
  },
  {
    ruleId: 'php/error-suppression',
    severity: 'warn',
    regex: /\\berror_reporting\\s*\\(\\s*0\\s*\\)/,
    message: 'Avoid error_reporting(0); handle or log errors explicitly.',
  },
];

${PHP_QUERY_IN_LOOP_SOURCE}

async function checkPhpSyntax(absPath, relPath) {
  try {
    await execFileAsync('php', ['-l', absPath], { timeout: 5000 });
    return null;
  } catch (err) {
    // php could not run at all (missing, not executable, killed by the timeout): that says nothing
    // about the file. Only a php that ran and exited non-zero reports a syntax error.
    if (err && (typeof err.code === 'string' || err.killed)) return null;
    const output = [err?.stderr, err?.stdout, err?.message].filter(Boolean).join('\\n').trim() || 'PHP syntax error';
    const lineMatch = /on line (\\d+)/i.exec(output);
    const line = lineMatch ? Math.max(1, Number(lineMatch[1])) : 1;
    return {
      ruleId: 'php/syntax-error',
      category: 'types',
      tier: 'structural',
      severity: 'error',
      fixability: 'manual',
      confidence: 1,
      file: relPath,
      span: { line, column: 1 },
      message: output.split(/\\r?\\n/)[0] || 'PHP syntax error',
      evidence: output.slice(0, 120),
    };
  }
}

function scanPhpRules(content, relPath) {
  const findings = [];
  const lines = content.split(/\\r?\\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? '';
    const trimmed = lineText.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) continue;
    for (const rule of PHP_RULES) {
      const m = rule.regex.exec(lineText);
      if (!m) continue;
      findings.push({
        ruleId: rule.ruleId,
        category: 'slop',
        tier: 'heuristic',
        severity: rule.severity,
        fixability: 'manual',
        confidence: 0.9,
        file: relPath,
        span: { line: i + 1, column: (m.index ?? 0) + 1 },
        message: rule.message,
        evidence: trimmed.slice(0, 120),
      });
    }
  }
  return findings;
}

export async function analyzePhpFiles(files) {
  const findings = [];
  for (const file of files) {
    if (!file || typeof file.absPath !== 'string' || typeof file.relPath !== 'string') continue;
    const syntaxFinding = await checkPhpSyntax(file.absPath, file.relPath);
    if (syntaxFinding) findings.push(syntaxFinding);
    try {
      const content = await readFile(file.absPath, 'utf8');
      findings.push(...scanPhpRules(content, file.relPath));
      findings.push(...scanPhpQueryInLoop(content, file.relPath));
    } catch {
      /* unreadable file */
    }
  }
  return findings;
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  const input = raw ? JSON.parse(raw) : { files: [] };
  const files = Array.isArray(input.files) ? input.files : [];
  const findings = await analyzePhpFiles(files);
  process.stdout.write(JSON.stringify(findings));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write(String(err instanceof Error ? err.message : err));
    process.exit(1);
  });
}
`;
}

async function runCli(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  const input = raw ? (JSON.parse(raw) as { files?: Array<{ absPath: string; relPath: string }> }) : { files: [] };
  const mod = await import(`data:text/javascript;base64,${Buffer.from(renderPhpPluginScript()).toString('base64')}`) as {
    analyzePhpFiles: (files: Array<{ absPath: string; relPath: string }>) => Promise<unknown[]>;
  };
  const findings = await mod.analyzePhpFiles(Array.isArray(input.files) ? input.files : []);
  process.stdout.write(JSON.stringify(findings));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    process.stderr.write(String(err instanceof Error ? err.message : err));
    process.exit(1);
  });
}
