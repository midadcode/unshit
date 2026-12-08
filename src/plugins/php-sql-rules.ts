/**
 * SQL rules for the PHP plugin, kept as source text because the plugin ships as one
 * self-contained ESM script (see `renderPhpPluginScript` in `php-validator.ts`).
 *
 * Two rules, split by what each one has to know:
 *
 * - `php/sql-non-sargable`: a query shape that cannot use an index whatever the schema
 *   says - a LIKE whose pattern starts with a wildcard, a function wrapped around the
 *   column, `whereDate()` and friends. The statement text is enough.
 * - `php/sql-missing-index`: a `where` or `join` column with no index covering it. This
 *   one needs the schema, so it reads migration files the scan itself picked up. With no
 *   migration in the scanned set there is no schema and the rule stays silent.
 *
 * `String.raw` keeps the regex escapes intact when the source is embedded in the plugin.
 */
export const PHP_SQL_RULES_SOURCE = String.raw`
const SQL_MIGRATION_PATH = /(^|\/)migrations\//;
const SQL_STRING_FUNCTIONS = [
  'date', 'year', 'month', 'day', 'hour', 'minute', 'second', 'unix_timestamp',
  'from_unixtime', 'lower', 'upper', 'substring', 'substr', 'concat', 'trim', 'cast',
  'coalesce', 'ifnull', 'date_format', 'strftime', 'lpad', 'rpad', 'replace',
  'json_extract', 'abs', 'round',
];
const SQL_DATE_METHODS = ['whereDate', 'whereYear', 'whereMonth', 'whereDay', 'whereTime'];
const SQL_JOIN_METHODS = 'join|leftJoin|rightJoin|innerJoin|crossJoin';
const SQL_WHERE_CALLS = 'where|orWhere|having|whereRaw|orWhereRaw|havingRaw';

/** Blank PHP comments, keeping offsets, line breaks and string literals in place. */
function sqlMaskComments(src) {
  const out = src.split('');
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') { out[i] = ' '; i += 1; }
      continue;
    }
    if (ch === '#' && next !== '[') {
      while (i < src.length && src[i] !== '\n') { out[i] = ' '; i += 1; }
      continue;
    }
    if (ch === '/' && next === '*') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] !== '\n') out[i] = ' ';
        i += 1;
      }
      if (i < src.length) { out[i] = ' '; out[i + 1] = ' '; i += 2; }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\') i += 1;
        i += 1;
      }
      i += 1;
      continue;
    }
    i += 1;
  }
  return out.join('');
}

/** Blanks the inside of string literals, keeping offsets and the quotes themselves. */
function sqlMaskStrings(text) {
  const out = text.split('');
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch !== '"' && ch !== "'") { i += 1; continue; }
    const quote = ch;
    i += 1;
    while (i < text.length && text[i] !== quote) {
      if (text[i] === '\\') { out[i] = ' '; i += 1; }
      if (i < text.length && text[i] !== quote) out[i] = ' ';
      i += 1;
    }
    i += 1;
  }
  return out.join('');
}

function sqlMatchDelimiter(src, openIdx, openChar, closeChar) {
  const scan = sqlMaskStrings(src);
  let depth = 0;
  for (let i = openIdx; i < scan.length; i += 1) {
    if (scan[i] === openChar) depth += 1;
    else if (scan[i] === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Splits source into statements on top-level semicolons, ignoring quoted delimiters. */
function sqlStatements(text) {
  const scan = sqlMaskStrings(text);
  const out = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < scan.length; i += 1) {
    const ch = scan[i];
    if (ch === '(' || ch === '[') { depth += 1; continue; }
    if (ch === ')' || ch === ']') { if (depth > 0) depth -= 1; continue; }
    if (ch === ';' && depth === 0) { out.push({ text: text.slice(start, i), start }); start = i + 1; }
  }
  if (start < text.length) out.push({ text: text.slice(start), start });
  return out;
}

function sqlPositionOf(src, offset) {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < src.length; i += 1) {
    if (src[i] === '\n') { line += 1; lineStart = i + 1; }
  }
  return { line, column: offset - lineStart + 1 };
}

function sqlUnquote(literal) {
  const body = literal.slice(1, -1);
  return body.split('\\' + literal[0]).join(literal[0]);
}

/** The literal at the very start of the text, unquoted, or empty when it does not start with one. */
function sqlLeadingLiteral(text) {
  const quote = text[0];
  if (quote !== '"' && quote !== "'") return '';
  let i = 1;
  while (i < text.length && text[i] !== quote) {
    if (text[i] === '\\') i += 1;
    i += 1;
  }
  return sqlUnquote(text.slice(0, i + 1));
}

/** One argument expression, from an offset to the next comma or closing paren at depth 0. */
function sqlArgumentAfter(text, from) {
  const scan = sqlMaskStrings(text);
  let start = from;
  const space = function (ch) { return ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r'; };
  while (start < text.length && space(text[start])) start += 1;
  if (text[start] === ',') {
    start += 1;
    while (start < text.length && space(text[start])) start += 1;
  }
  let depth = 0;
  for (let i = start; i < scan.length; i += 1) {
    const ch = scan[i];
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') {
      if (depth === 0) return text.slice(start, i);
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      return text.slice(start, i);
    }
  }
  return text.slice(start);
}

/** The arguments of an array literal, starting at the offset of its opening bracket. */
function sqlArrayArguments(text, openIdx) {
  const args = [];
  let pos = openIdx + 1;
  for (let guard = 0; guard < 64; guard += 1) {
    const arg = sqlArgumentAfter(text, pos);
    if (arg.trim()) args.push(arg);
    let i = pos + arg.length;
    while (i < text.length && (text[i] === ' ' || text[i] === '\n' || text[i] === '\t' || text[i] === '\r')) i += 1;
    if (text[i] !== ',') break;
    pos = i + 1;
  }
  return args;
}

/** Bracket depth at an offset, so a column inside a closure argument can be told apart. */
function sqlDepthAt(text, idx) {
  const scan = sqlMaskStrings(text);
  let depth = 0;
  for (let i = 0; i < idx && i < scan.length; i += 1) {
    const ch = scan[i];
    // Braces are not counted: a method body would otherwise look like a closure argument.
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') { if (depth > 0) depth -= 1; }
  }
  return depth;
}

/** Argument spans of the where-ish calls in a statement, used to bound the function check. */
function sqlWhereCallSpans(text) {
  const spans = [];
  const re = new RegExp('(?:->|::)\\s*(?:' + SQL_WHERE_CALLS + ')\\s*\\(', 'g');
  let m = re.exec(text);
  while (m) {
    const open = text.indexOf('(', m.index);
    if (open >= 0) {
      const close = sqlMatchDelimiter(text, open, '(', ')');
      if (close > open) spans.push({ start: open, end: close });
    }
    m = re.exec(text);
  }
  return spans;
}

/** Every string literal in the text, with its offset and unquoted value. */
function sqlStringLiterals(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch !== '"' && ch !== "'") { i += 1; continue; }
    const start = i;
    const quote = ch;
    i += 1;
    while (i < text.length && text[i] !== quote) {
      if (text[i] === '\\') i += 1;
      i += 1;
    }
    i += 1;
    out.push({ start, end: i, value: sqlUnquote(text.slice(start, i)) });
  }
  return out;
}

/** Tests, seeders, factories and migrations are not where a schema defect belongs. */
function sqlSkipsPath(relPath) {
  const parts = relPath.split('/');
  const file = parts[parts.length - 1] || '';
  if (file.length > 8 && file.slice(file.length - 8) === 'Test.php') return true;
  for (const part of parts) {
    if (part === 'tests' || part === 'test' || part === 'seeders' || part === 'factories' || part === 'migrations') return true;
  }
  return false;
}

function sqlIsMigrationPath(relPath) {
  return SQL_MIGRATION_PATH.test(relPath);
}

/** The where or having fragment a literal belongs to, or '' when it is not in one. */
function sqlWhereFragment(literal, spans) {
  for (const span of spans) {
    if (literal.start > span.start && literal.start < span.end) return { text: literal.value, offset: 0 };
  }
  const where = /\b(where|having)\b/i.exec(literal.value);
  if (!where) return null;
  return { text: literal.value.slice(where.index), offset: where.index };
}

/**
 * Shapes that defeat an index on their own, with no schema needed. Returns the raw hits;
 * the caller turns them into findings.
 */
function sqlNonSargableHits(statement) {
  const text = statement.text;
  const lower = text.toLowerCase();
  if (!/where|having|join|db::raw|select/i.test(lower)) return [];
  const hits = [];
  const literals = sqlStringLiterals(text);

  // 1. LIKE with a leading wildcard.
  const likeRe = /\blike\b/gi;
  let like = likeRe.exec(text);
  while (like) {
    const at = like.index;
    let holder = null;
    for (const lit of literals) {
      if (at >= lit.start && at < lit.end) { holder = lit; break; }
    }
    if (holder && holder.value.trim().toLowerCase() !== 'like') {
      // LIKE inside a raw SQL string: the pattern is either in the SQL text itself or a binding.
      const sql = holder.value;
      const after = sql.slice(Math.max(0, at - holder.start - 1) + 4);
      const token = /^\s*['"]?([^'"\s,)]*)/.exec(after);
      const pattern = token ? token[1] : '';
      if (pattern && pattern !== '?') {
        if (pattern[0] === '%' || pattern[0] === '_') {
          hits.push({ offset: statement.start + at, kind: 'like', detail: pattern.slice(0, 24) });
        }
      } else {
        // A placeholder: only the binding at that placeholder index can be the pattern.
        const before = sql.slice(0, Math.max(0, at - holder.start - 1));
        const placeholders = (before.match(/\?/g) || []).length;
        const open = text.indexOf('[', holder.end);
        if (open >= 0) {
          const args = sqlArrayArguments(text, open);
          const arg = args[placeholders];
          if (arg) {
            const value = sqlLeadingLiteral(arg.trim()).trim();
            if (value && (value[0] === '%' || value[0] === '_')) {
              hits.push({ offset: statement.start + at, kind: 'like', detail: value.slice(0, 24) });
            }
          }
        }
      }
    } else {
      // The operator itself, either as the word or as a quoted argument.
      const value = sqlLeadingLiteral(sqlArgumentAfter(text, holder ? holder.end : at + like[0].length).trim()).trim();
      if (value && (value[0] === '%' || value[0] === '_')) {
        hits.push({ offset: statement.start + at, kind: 'like', detail: value.slice(0, 24) });
      }
    }
    like = likeRe.exec(text);
  }

  // 2. A function wrapped around a column, in a where or having fragment only.
  const spans = sqlWhereCallSpans(text);
  const functionRe = new RegExp('\\b(' + SQL_STRING_FUNCTIONS.join('|') + ')\\s*\\(\\s*([a-z_][a-z0-9_]*(?:\\.[a-z_][a-z0-9_]*)?)(\\s+as\\s+[a-z]+)?\\s*\\)', 'i');
  for (const literal of literals) {
    const fragment = sqlWhereFragment(literal, spans);
    if (!fragment) continue;
    const m = functionRe.exec(fragment.text);
    if (!m) continue;
    hits.push({
      offset: statement.start + literal.start + 1 + fragment.offset + m.index,
      kind: 'function',
      detail: m[1].toLowerCase() + '(' + m[2] + ')',
    });
  }

  // 3. whereDate / whereYear / whereMonth / whereDay / whereTime wrap the column in a function.
  const methodRe = new RegExp('(?:->|::)\\s*(' + SQL_DATE_METHODS.join('|') + ')\\s*\\(\\s*([\'"])([^\'"]+)\\2', 'g');
  let method = methodRe.exec(text);
  while (method) {
    hits.push({
      offset: statement.start + method.index,
      kind: 'method',
      detail: method[1] + '(' + method[3] + ')',
    });
    method = methodRe.exec(text);
  }

  return hits;
}

function scanPhpSqlNonSargable(content, relPath) {
  if (sqlSkipsPath(relPath)) return [];
  const masked = sqlMaskComments(content);
  const lines = content.split('\n');
  const findings = [];
  const seen = new Set();
  for (const statement of sqlStatements(masked)) {
    for (const hit of sqlNonSargableHits(statement)) {
      const at = sqlPositionOf(content, hit.offset);
      const key = at.line + '|' + hit.kind + '|' + hit.detail;
      if (seen.has(key)) continue;
      seen.add(key);
      let message;
      if (hit.kind === 'like') {
        message = 'LIKE pattern starts with a wildcard (' + hit.detail + '), so no index on the column can be used. Use a prefix match, a full-text index, or a generated column.';
      } else if (hit.kind === 'method') {
        message = hit.detail + ' compiles to a function call on the column, so an index on it cannot be used. Compare a range instead, for example whereBetween with a start and end timestamp.';
      } else {
        message = hit.detail + ' wraps the column in a function, so an index on it cannot be used. Compare the bare column instead.';
      }
      findings.push({
        ruleId: 'php/sql-non-sargable',
        category: 'performance',
        tier: 'heuristic',
        severity: 'warn',
        fixability: 'manual',
        confidence: hit.kind === 'function' ? 0.75 : 0.8,
        file: relPath,
        span: { line: at.line, column: at.column },
        message,
        evidence: (lines[at.line - 1] || '').trim().slice(0, 120),
      });
    }
  }
  return findings;
}

function sqlIndexColumns(raw) {
  const cols = [];
  const re = /['"]([a-zA-Z0-9_]+)['"]/g;
  let m = re.exec(raw);
  while (m) {
    cols.push(m[1].toLowerCase());
    m = re.exec(raw);
  }
  return cols;
}

function sqlAddIndex(schema, table, cols) {
  if (!cols || cols.length === 0) return;
  const entry = schema[table] || (schema[table] = { indexes: [] });
  entry.indexes.push(cols);
}

function sqlSnake(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

/** Laravel's table name convention. A model whose table this guess misses stays silent. */
function sqlPluralSnake(name) {
  const snake = sqlSnake(name);
  if (/(s|x|z|ch|sh)$/.test(snake)) return snake + 'es';
  if (/[^aeiou]y$/.test(snake)) return snake.slice(0, -1) + 'ies';
  return snake + 's';
}

/** Blanks function down() bodies: their indexes are not in the schema at head. */
function sqlStripDownBodies(masked) {
  const out = masked.split('');
  const re = /function\s+down\s*\(/g;
  let m = re.exec(masked);
  while (m) {
    const open = masked.indexOf('{', m.index);
    if (open < 0) break;
    const close = sqlMatchDelimiter(masked, open, '{', '}');
    if (close < 0) break;
    for (let i = open; i <= close; i += 1) {
      if (out[i] !== '\n') out[i] = ' ';
    }
    m = re.exec(masked);
  }
  return out.join('');
}

/**
 * Reads one migration file into the schema map: table name -> index column lists.
 * The pass is 'create' or 'table', so a later ALTER is applied after every CREATE has been
 * read, whichever order the migrations arrive in.
 */
function sqlAddSchema(schema, content, pass) {
  const masked = sqlStripDownBodies(sqlMaskComments(content));
  const re = /Schema::(create|table)\s*\(\s*(['"])([a-zA-Z0-9_]+)\2/g;
  let m = re.exec(masked);
  while (m) {
    const kind = m[1];
    const table = m[3].toLowerCase();
    const open = masked.indexOf('{', m.index + m[0].length);
    const close = open >= 0 ? sqlMatchDelimiter(masked, open, '{', '}') : -1;
    if (kind === 'create' && pass === 'create' && !schema[table]) schema[table] = { indexes: [] };
    if (kind === pass && schema[table] && close > open) sqlAddIndexesFromBody(schema, table, masked.slice(open + 1, close));
    m = re.exec(masked);
  }
}

function sqlAddIndexesFromBody(schema, table, body) {
  // $table->id(), $table->bigIncrements('user_id')
  const increments = /\$table\s*->\s*(id|increments|bigIncrements|mediumIncrements|smallIncrements|tinyIncrements)\s*\(\s*(?:['"]([a-zA-Z0-9_]+)['"])?\s*\)/g;
  let m = increments.exec(body);
  while (m) {
    sqlAddIndex(schema, table, [(m[2] || 'id').toLowerCase()]);
    m = increments.exec(body);
  }

  // $table->unique('email'), $table->index(['user_id', 'created_at']).
  // A full-text or spatial index does not serve an equality filter, so neither counts as coverage.
  const declared = /\$table\s*->\s*(primary|unique|index)\s*\(\s*(\[[^\]]*\]|['"][a-zA-Z0-9_]+['"])/g;
  m = declared.exec(body);
  while (m) {
    sqlAddIndex(schema, table, sqlIndexColumns(m[2]));
    m = declared.exec(body);
  }

  // morphs('taggable') creates an index on (taggable_type, taggable_id)
  const morphs = /\$table\s*->\s*(?:nullableMorphs|uuidMorphs|nullableUuidMorphs|morphs)\s*\(\s*['"]([a-zA-Z0-9_]+)['"]/g;
  m = morphs.exec(body);
  while (m) {
    const name = m[1].toLowerCase();
    sqlAddIndex(schema, table, [name + '_type', name + '_id']);
    m = morphs.exec(body);
  }

  // foreignIdFor(User::class) indexes user_id
  const foreignIdFor = /\$table\s*->\s*foreignIdFor\s*\(\s*\\?([A-Za-z0-9_\\]+)::class/g;
  m = foreignIdFor.exec(body);
  while (m) {
    const parts = m[1].split('\\');
    const cls = parts[parts.length - 1];
    sqlAddIndex(schema, table, [sqlSnake(cls) + '_id']);
    m = foreignIdFor.exec(body);
  }

  for (const statement of sqlStatements(body)) {
    const text = statement.text;

    // $table->foreign(['a', 'b'])
    const foreignArray = /\$table\s*->\s*foreign\s*\(\s*(\[[^\]]*\])/.exec(text);
    if (foreignArray) sqlAddIndex(schema, table, sqlIndexColumns(foreignArray[1]));

    // A column definition with a chained index-ish modifier, or a foreign key.
    const column = /\$table\s*->\s*[a-zA-Z]+\s*\(\s*['"]([a-zA-Z0-9_]+)['"]/.exec(text);
    if (!column) continue;
    const name = column[1].toLowerCase();
    if (/->\s*(unique|primary|index)\s*\(/.test(text)) sqlAddIndex(schema, table, [name]);
    // MySQL creates the index a foreign key needs on the referencing column.
    if (/->\s*(constrained|foreign)\s*\(/.test(text)) sqlAddIndex(schema, table, [name]);
  }
}

function sqlIndexCovers(schema, table, column) {
  const entry = schema[table];
  if (!entry) return true;
  for (const index of entry.indexes) {
    if (index[0] === column) return true;
  }
  return false;
}

/** Tables a statement reads: DB::table('x') and model statics whose table the schema knows. */
function sqlTableRefs(text, schema) {
  const refs = [];
  const dbRe = /DB::table\s*\(\s*(['"])([a-zA-Z0-9_]+)\1/g;
  let m = dbRe.exec(text);
  while (m) {
    refs.push({ table: m[2].toLowerCase(), offset: m.index });
    m = dbRe.exec(text);
  }
  const modelRe = /\b([A-Z][A-Za-z0-9_]*)::(query|where|whereIn|orWhere|whereNull|whereNotNull|whereBetween|select|find|findOrFail|orderBy|latest|join|leftJoin)\b/g;
  m = modelRe.exec(text);
  while (m) {
    const table = sqlPluralSnake(m[1]);
    if (schema[table]) refs.push({ table, offset: m.index });
    m = modelRe.exec(text);
  }
  return refs;
}

function scanPhpSqlMissingIndex(content, relPath, schema) {
  if (!schema || Object.keys(schema).length === 0) return [];
  if (sqlSkipsPath(relPath)) return [];
  const masked = sqlMaskComments(content);
  const lines = content.split('\n');
  const findings = [];
  const seen = new Set();
  for (const statement of sqlStatements(masked)) {
    const refs = sqlTableRefs(statement.text, schema);
    if (refs.length === 0) continue;
    const text = statement.text;
    const hasJoin = new RegExp('(?:->|::)\\s*(?:' + SQL_JOIN_METHODS + ')\\s*\\(', 'i').test(text);
    const checks = [];

    const whereRe = /(?:->|::)\s*(where|orWhere|whereIn|whereNull|whereNotNull|whereBetween|whereNot|whereDate|whereYear|whereMonth|whereDay)\s*\(\s*(['"])([a-zA-Z0-9_.]+)\2/g;
    let m = whereRe.exec(text);
    while (m) {
      checks.push({ column: m[3].toLowerCase(), offset: m.index, kind: 'filter' });
      m = whereRe.exec(text);
    }

    const joinRe = new RegExp('(?:->|::)\\s*(?:' + SQL_JOIN_METHODS + ')\\s*\\(\\s*([\'"])([a-zA-Z0-9_]+)\\1\\s*,\\s*([\'"])([a-zA-Z0-9_.]+)\\3\\s*,\\s*([\'"])([^\'"]*)\\5\\s*,\\s*([\'"])([a-zA-Z0-9_.]+)\\7', 'g');
    m = joinRe.exec(text);
    while (m) {
      checks.push({ column: m[4].toLowerCase(), offset: m.index, kind: 'join' });
      checks.push({ column: m[8].toLowerCase(), offset: m.index, kind: 'join' });
      m = joinRe.exec(text);
    }

    for (const check of checks) {
      const dot = check.column.indexOf('.');
      let table;
      let column;
      if (dot > 0) {
        table = check.column.slice(0, dot);
        column = check.column.slice(dot + 1);
      } else {
        // An unqualified column cannot be attributed when the statement reads more than one
        // table, or when the match sits inside a closure or arrow-function argument.
        if (refs.length !== 1) continue;
        if (hasJoin) continue;
        if (sqlDepthAt(text, check.offset) > 0) continue;
        table = refs[0].table;
        column = check.column;
      }
      if (!schema[table]) continue;
      if (sqlIndexCovers(schema, table, column)) continue;
      const at = sqlPositionOf(content, statement.start + check.offset);
      const key = at.line + '|' + table + '.' + column;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        ruleId: 'php/sql-missing-index',
        category: 'performance',
        tier: 'heuristic',
        severity: 'warn',
        fixability: 'manual',
        confidence: 0.7,
        file: relPath,
        span: { line: at.line, column: at.column },
        message: 'No index covers ' + table + '.' + column + ': this ' + (check.kind === 'join' ? 'join' : 'filter') + ' reads a column the migrations do not index. Add an index in a migration, or confirm the table is small enough to scan.',
        evidence: (lines[at.line - 1] || '').trim().slice(0, 120),
      });
    }
  }
  return findings;
}

/** Builds the schema from the migration files this scan picked up. */
async function buildPhpSqlSchema(files) {
  const schema = {};
  const contents = [];
  for (const file of files) {
    if (!file || typeof file.absPath !== 'string' || typeof file.relPath !== 'string') continue;
    if (!sqlIsMigrationPath(file.relPath)) continue;
    try {
      contents.push(await readFile(file.absPath, 'utf8'));
    } catch {
      /* unreadable migration */
    }
  }
  for (const content of contents) sqlAddSchema(schema, content, 'create');
  for (const content of contents) sqlAddSchema(schema, content, 'table');
  return schema;
}
`;
