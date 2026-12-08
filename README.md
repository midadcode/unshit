<div align="center">

# 🧹 `unshit`

### Your AI writes code fast. `unshit` stops it from rotting your repo.

**Deterministic dead-code, clone, CSS, i18n, and AI-slop scanner with a gated AI fixer.**

[![CI](https://github.com/elbayoumi/unshit/actions/workflows/ci.yml/badge.svg)](https://github.com/elbayoumi/unshit/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/unshit?color=cb3837&logo=npm)](https://www.npmjs.com/package/unshit)
[![npm downloads](https://img.shields.io/npm/dm/unshit?color=blue)](https://www.npmjs.com/package/unshit)
[![node](https://img.shields.io/badge/node-%3E%3D22-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![unshit MCP server on Glama](https://glama.ai/mcp/servers/@elbayoumi/unshit/badges/score.svg)](https://glama.ai/mcp/servers/@elbayoumi/unshit)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

```bash
npx unshit score .
```

<img src="https://raw.githubusercontent.com/elbayoumi/unshit/main/docs/demo.gif" alt="unshit score and scan running on the hono repository" width="900">

[Quick Start](#quick-start) · [CLI](#cli-reference) · [Rules](#built-in-rules) · [CI & Agents](#ci--ai-agent-integration) · [Changelog](./CHANGELOG.md)

</div>

| 📊 **Score** | 🔒 **Guard** | 🛡️ **Hook** | 🔧 **Fix** |
|:---:|:---:|:---:|:---:|
| A 0–100 health grade for the whole repo | CI fails only on *new* slop | Blocks slop while the AI agent is writing it | Dry-run by default, AI fixes are verify-gated |

```mermaid
flowchart LR
  A[scan] --> B[pin baseline] --> C[guard in CI]
  B --> D[fix] --> E{verify}
  E -- pass --> F[keep]
  E -- fail --> G[rollback]
```

---

## Why `unshit`?

AI coding assistants ship features fast—and silently leave behind **AI slop**: 1,000-line God hooks, hundreds of CSS `!important` overrides, copy-pasted logic blocks, inline `isAr ? ... : ...` i18n leaks, `catch (e: any)` type escapes, and unused exports.

Existing tools each solve one slice of the problem. **`unshit`** borrows ideas from them and combines them into one zero-infrastructure, deterministic pipeline. It is **not** a drop-in replacement for any of them: TS/JS rules use the TypeScript AST, clone detection uses a TypeScript-scanner token window, and CSS plus Rust/Dart/Python rules are lightweight text heuristics. Expect fewer edge cases handled than in the dedicated tools.

The default scan includes `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs` sources, and resolves NodeNext-style `./x.mjs` / `./x.cjs` specifiers to their TypeScript sources while preferring a real JS file when one exists. Declaration files (`.d.ts`, `.d.mts`, `.d.cts`) are skipped by declaration-sensitive rules.

| Inspiration | What `unshit` Adopts |
|---|---|
| **[knip](https://github.com/webpro-nl/knip)** | Cross-file export reachability (`ts/unused-export`) |
| **[jscpd](https://github.com/kucherenko/jscpd)** | Rolling token-window clone detection (`code/duplicate-block`) |
| **[biome](https://github.com/biomejs/biome) & [oxc](https://github.com/oxc-project/oxc)** | TypeScript AST diagnostics, safe/unsafe/AI fix classification, SARIF output |
| **[deslop](https://github.com/agent-sh/deslop)** | AI-slop heuristics (`slop/redundant-catch`, `slop/magic-timer`) |
| **Built-in Governance** | **CSS `!important` & scoped duplicate detection** (ignores `@keyframes`), **i18n ternary enforcement**, **God-file metrics**, **`pin`/`guard` CI gates**, **snapshot-protected AI fixes**, and a native **MCP Server** |

---

## Example Output

```text
$ npx unshit score ./hono   # unshit 1.1.0 on honojs/hono at 9c2f294, no node_modules
unshit score: 45/100 (Grade D) — 626 findings across 454 files (97196 lines) [-45 for volume]
By category: {"css":0,"types":503,"i18n":0,"architecture":56,"slop":10,"duplication":20,"dead-code":37,"performance":0}
```

---

## Quick Start

### 1. Audit & Score (Read-Only)

```bash
# Compute a deterministic 0–100 health score (Grade A–F)
npx unshit score .

# Scan and print findings
npx unshit scan .

# Fail CI if any error-level findings exist
npx unshit scan . --fail-on error

# Export JSON, Markdown, or SARIF for GitHub Code Scanning
npx unshit scan . --format sarif > unshit.sarif
```

### 2. Pin & Guard (Zero-Regression CI Gate)

Adopt `unshit` on an existing messy repo without fixing everything on day one:

```bash
# 1. Capture line-shift-resilient baseline in unshit.baseline.json
npx unshit pin .

# 2. Run in CI / pre-commit — fails ONLY on newly introduced slop or score drops
npx unshit guard .
```

### 3. Fix Safely (Dry-Run by Default)

```bash
# Preview deterministic patches without touching disk
npx unshit fix .

# Apply deterministic safe patches in place (e.g. catch (err: any) -> catch (err: unknown)).
# This never deletes a file.
npx unshit fix . --apply

# Also delete files unshit reports as unused (ts/unused-file). Deletion is opt-in,
# needs a git working tree so you can restore with `git checkout`, and skips files
# with uncommitted changes. Run it without --apply first to see the list.
npx unshit fix . --apply --delete-files

# Optional: run gated AI fixes per file (OpenCode or Claude) with automatic snapshot rollback on verify failure
npx unshit fix . --apply --ai --runner opencode --model opencode/big-pickle
```

### 4. Audit your AI skills and agent files

```bash
# Finds missing SKILL.md, broken frontmatter, references to paths that do not exist,
# bloated or stub skills, overlapping skills, and skills one agent can see and another cannot.
npx unshit skills .

# Copy skills that exist only under .claude/skills into .agents/skills (preview first, then apply)
npx unshit skills . --fix
npx unshit skills . --fix --apply
```

---

## Language support

`unshit` is deterministic and language-aware. This is exactly what it does per language today, and what it does not do.

| Language | Scanned by default | Import graph (`structure`, cycles, dead code) | Rules |
|---|---|---|---|
| TypeScript / JavaScript (`.ts .tsx .mts .cts .js .jsx .mjs .cjs`) | Yes | Yes, through `tsconfig`/`package.json` paths | Full set: `ts/*`, `code/*`, `react/god-file`, `arch/*`, `structure/*`, `slop/*` |
| Vue / Svelte / Astro (`.vue .svelte .astro`) | Yes | `<script>` blocks only; template and styles are not analyzed | JS/TS rules inside script blocks |
| MDX (`.mdx`) | Only if added to `include` | `<script>` blocks only | JS/TS rules inside script blocks |
| Rust (`.rs`) | Yes | Yes: `mod`, `use crate::/super::/self::` | `react/god-file` (line count only), `rust/no-unwrap`, clone and duplicate-block detection |
| Python (`.py`) | Yes | Yes: absolute and relative package imports | `react/god-file` (line count only), `python/no-bare-except`, clone and duplicate-block detection |
| Dart (`.dart`) | Yes | Yes: `import`/`export` through `pubspec` | `react/god-file` (line count only), `dart/no-dynamic-or-print`, clone and duplicate-block detection |
| CSS / SCSS | Yes | Not applicable | `css/*` |
| Anything else (`.go`, `.rb`, `.php`, …) | Only if you add the extension to `include` | No parser | No rules. `structure` says so instead of guessing: the `NOT ASSESSED` reason names the files it could not graph (`Not graphed: 12 .go files.`) and `--json` reports them under `graph.ungraphed` |

### How the score works

`score = 100 - density penalty - volume penalty`, clamped to 0-100.

- Points per finding: `error` 4, `warn` 2, `info` 0.5.
- Density penalty: `1.4 * points / kLOC`, so the same findings cost a small project more than a large one.
- Volume penalty: `3.5 * sqrt(points)`, capped at 45. It does not shrink with project size, so hundreds of open findings cannot hide inside a big codebase.

Grades: A 90+, B 78+, C 62+, D 45+, F below. A repo with a few dozen findings lands in B or C. A repo with several hundred warn-level findings cannot score above D, whatever its size. An incomplete scan (a plugin failed, files were not analyzed) has no grade.

This replaced a density-only score in 1.1.0; see the CHANGELOG for before and after numbers. `unshit score --strict` is still accepted and does nothing extra.

#### Worked example: why unshit scores D on itself

unshit's own source has 103 findings, 140 points, about 54 kLOC (checked with `unshit scan .` on this repo):

| Rule | Severity | Findings | Points |
|---|---|---|---|
| `code/high-complexity` | warn | 39 | 78 |
| `ts/unused-type-export` | info | 33 | 16.5 |
| `react/god-file` | warn | 15 | 30 |
| `ts/unused-export` | info | 7 | 3.5 |
| `slop/redundant-catch` | warn | 4 | 8 |
| `code/duplicate-block` | info | 4 | 2 |
| `ts/no-double-cast` | warn | 1 | 2 |

Volume penalty `3.5 * sqrt(140)` = 41.4, density penalty about 3.6, so 55: grade D. These findings are real, not detector noise: the unused exports are exported names nothing imports, the god-files are modules over 350 lines, and the empty catches are in `benchmark/`. (Plugin and integration entry files count as entries for values, but their exported types still need a consumer in the repo, which is why `integrations/opencode-unshit-plugin.ts` is listed.)

What clearing it takes: dropping the 44 info findings alone gives about 58. Clearing the 59 warnings leaves 22 points of info and scores about 83 (B). Reaching C (62) takes about 102 points or fewer in total: splitting the 15 god-files and fixing the 4 empty catches removes 38 points and lands right at that line.

---

## CLI Reference

| Command | Description | Key Options |
|---|---|---|
| `unshit init [path]` | One-command setup: `unshit.config.json`, Claude hook, and baseline pin | `--force`, `--auto`, `--no-hook` |
| `unshit scan [path]` | Read-only AST, CSS, clone, and slop scan | `--format human\|json\|sarif\|markdown`, `--fail-on error\|warn\|info`, `--rule <id\|family/>`, `--severity error\|warn\|info`, `--top <n>`, `--deep` |
| `unshit context [path]` | Print (or `--write` into `AGENTS.md`) the deterministic project-rules block: archetype, layout, source roots, verify commands, unshit rule thresholds | `--write` |
| `unshit score [path]` | Compute deterministic 0–100 health score (`Grade A–F`); formula under [How the score works](#how-the-score-works) | `--format human\|json`, `--strict` (accepted, does nothing since 1.1.0) |
| `unshit structure [path]` | Diagnose directory and module health: archetype, layout, import cycles, boundary leaks, junk drawers, doc drift, and a verdict (`HEALTHY` and worse). Its findings are the `structure/*` rules | `--fail-on error\|warn\|info` |
| `unshit skills [path]` | Audit and clean up AI skills and agent files (`.agents/skills`, `.claude/skills`, `.claude/agents`, `AGENTS.md`, `opencode.json`): missing or broken frontmatter, broken references, bloated or stub skills, overlap, and skills present for one agent but not the other. Rules: `skills/*` | `--fix` (preview) `--fix --apply` (copies unsynced skills), `--format human\|json\|markdown`, `--fail-on error\|warn\|info` |
| `unshit standards [path]` | Experimental, opt-in. Per-language table of which rules are `measured`, `advisory` or `not-assessed`, with standard references. A rule that cannot run on a language says so instead of reporting zero | `--format human\|json` |
| `unshit hotspots [path]` | Rank files by churn and finding density | `--since 90.days`, `--top 10`, `--json` |
| `unshit pin [path]` | Write `unshit.baseline.json` snapshot | — |
| `unshit guard [path]` | Compare current scan against `unshit.baseline.json` | `--changed` (diff-only PR mode), `--lines` (changed lines only), `--base <ref>` |
| `unshit pr [path]` | PR review: report only findings introduced on branch changes vs base, with fix suggestions | `--base <ref>`, `--format human\|markdown\|json` |
| `unshit fix [path]` | Preview or apply deterministic + gated AI fixes | `--apply` (edits only), `--delete-files` (also removes unused files, git repos only), `--ai`, `--swarm`, `--abort`, `--runner opencode\|claude` (`--swarm` needs `--allow-verify` before running a configured `verifyCommand`) |
| `unshit hook [file]` | **Live AI Guardrail Hook** — blocks AI slop in real time (exits `2`) | `--stdin` (Claude Code `PreToolUse` JSON), `--record-activity` |
| `unshit mcp` | Start stdio MCP server (`unshit_scan`, `unshit_score`, `unshit_guard`, `unshit_check_patch`, `unshit_explain_architecture`, `unshit_fix_preview`) | — |
| `unshit note <rule> "text"` / `unshit notes` | Record local false-positive / improvement / scope-gap notes in `.unshit/feedback.jsonl`, then print a backlog grouped by rule | `--kind`, `--file`, `--json` |

---

## Built-in Rules

| Rule ID | Tier | Severity | Fixability | What It Catches |
|---|---|---|---|---|
| `css/no-important` | structural | `warn` | `ai` | `!important` overrides in `.css`/`.scss` (ignores comments) |
| `css/duplicate-selector` | structural | `info` | `ai` | Duplicate selectors in the same `@media` / scope (skips `@keyframes`) |
| `ts/no-explicit-any` | structural | `warn` | `safe` / `ai` | Explicit `: any` and `as any` (skips `.d.ts` and test files) |
| `ts/no-double-cast` | structural | `warn` | `ai` | `as unknown as T` type-system bypasses |
| `i18n/no-inline-ternary` | structural | `warn` | `ai` | Inline `isAr` / `language === 'ar'` ternaries outside dictionaries |
| `react/god-file` | heuristic | `warn` | `ai` | Modules exceeding `godFileMaxLines` (350) or `godFileMaxHooks` (15) |
| `slop/magic-timer` | structural | `info` | `safe` / `ai` | Raw numeric delays in `setTimeout` / `window.setTimeout` / `setInterval` (deterministic extraction for plain decimal literals) |
| `slop/redundant-catch` | structural | `warn` | `ai` | Empty `catch {}` blocks or `catch (e) { throw e; }` |
| `code/duplicate-block` | structural | `info` | `ai` | Copy-pasted token blocks across files (`cloneMinTokens`: 80) |
| `code/high-complexity` | structural | `warn` | `ai` | Functions/methods/arrows with cognitive complexity above `complexityMax` (25); skips `.d.ts` and test files |
| `ts/unused-export` | structural | `info` | `unsafe` | Exported symbols with zero cross-file references |
| `rust/no-unwrap` | structural | `warn` | `ai` | `.unwrap()` in non-test `.rs` files (skips `#[cfg(test)]`) |
| `dart/no-dynamic-or-print` | structural | `warn` | `ai` | `dynamic` type escapes & `print()` calls in non-test `.dart` files |
| `python/no-bare-except` | structural | `warn` | `ai` | Bare `except:` clauses in non-test `.py` files |
| `arch/import-cycle` | structural | `warn` | `manual` | Circular import cycles (TS/JS, Python, Rust, Dart via iterative Tarjan SCC) |
| `arch/layer-violation` | structural | `error` | `manual` | Cross-layer imports violating `layers[]` rules in `unshit.config.json` |

| `css/contrast` | structural | `warn` | manual | Explicitly paired opaque CSS colors below WCAG AA |
| `css/design-drift` | structural | `info` | `ai` | Hardcoded colors where design tokens exist; with `scanComponentStyles`, also inside `<style>` blocks of `.vue` / `.svelte` / `.astro` |
| `css/undefined-token` | structural | `warn` | `manual` | `var(--token, fallback)` whose custom property is never defined, so the fallback always renders (skips `runtimeTokens`; reads component `<style>` blocks with `scanComponentStyles`) |
| `ts/unused-type-export` | structural | `info` | `unsafe` | Exported types with zero cross-file references |
| `structure/*` | structural | `error` / `warn` / `info` | `manual` | Cross-package and feature-boundary imports, feature cycles, junk drawers (see `src/detectors/structure.ts`) |
| `db/query-in-loop` | structural | `warn` | `manual` | ORM queries (Prisma, TypeORM, Drizzle) executed inside loops |
| `express/router-parent-param` | heuristic | `info` | `manual` | Child Express router reads a parameter declared only on its mount path without `mergeParams`; [scope and limits](docs/express-router-parent-param.md) |
| `ts/unused-file` | structural | `warn` | `ai` | Source files no other scanned file imports and that are not entry points. `fix --apply --delete-files` removes them (git repos only) |
| `deps/unused-dependency` | structural | `warn` | `manual` | Packages in `package.json` that nothing imports, requires, or runs from scripts and configs such as CI workflows |
| `deps/unlisted-dependency` | structural | `warn` | `manual` | Bare import specifiers whose package is not declared in `package.json` |
| `php/syntax-error` | structural | `error` | `manual` | `php -l` rejected the file. Plugin; needs `php` installed; if `php` cannot start, the file is skipped, not reported |
| `php/eval-usage` | heuristic | `error` | `manual` | `eval()` on dynamic PHP code (plugin) |
| `php/extract-usage` | heuristic | `warn` | `manual` | `extract()`, which hides where variables come from (plugin) |
| `php/debug-dump` | heuristic | `warn` | `manual` | `var_dump`, `dd`, `print_r` left in code (plugin) |
| `php/error-suppression` | heuristic | `warn` | `manual` | `error_reporting(0)` (plugin) |
| `php/sql-non-sargable` | heuristic | `warn` | `manual` | A query shape that cannot use an index: a `LIKE` whose pattern starts with a wildcard, a function wrapped around the column, `whereDate()` and friends (plugin) |
| `php/sql-missing-index` | heuristic | `warn` | `manual` | A `where` or `join` column with no index covering it, read from the migrations the scan picks up; stays silent when no migration is present (plugin) |
| `shell/syntax-error` | structural | `error` | `manual` | `bash -n` rejected the script. Plugin; needs `bash`; if `bash` cannot start, the file is skipped |
| `shell/eval-usage` | heuristic | `error` | `manual` | `eval` in shell scripts (plugin) |
| `shell/curl-pipe-sh` | heuristic | `error` | `manual` | `curl` or `wget` piped straight into `sh` or `bash` (plugin) |
| `skills/invalid-frontmatter` | structural | `error` | `manual` | Skill directory without `SKILL.md`, or with broken frontmatter. Reported by `unshit skills`, not `scan` |
| `skills/broken-ref` | structural | `error` | `manual` | A skill or agent file references a path that does not exist in the repo (`unshit skills`) |
| `skills/bloated-skill` | structural | `warn` | `manual` | A skill over 300 lines, 512 KB, or 20 auxiliary files (`unshit skills`) |
| `skills/stub-skill` | structural | `warn` | `manual` | A skill with fewer than 20 non-empty lines (`unshit skills`) |
| `skills/unsynced-split` | structural | `warn` | `manual` | A skill in `.claude/skills/` missing from `.agents/skills/`. `unshit skills --fix --apply` copies it (`unshit skills`) |
| `skills/overlap` | structural | `info` | `manual` | Two skills with highly similar descriptions (`unshit skills`) |

The `php/*` and `shell/*` rules come from the PHP and shell plugins. `unshit init --auto` registers them when it finds `.php`, `.sh` or `.bash` files, and they only run with `--allow-plugins`. The `skills/*` rules are reported by `unshit skills`, not by `scan`.

---

### Severity policy

Severity tells you whether a finding should stop a build, not how interesting it is.

- `error`: a rule that is wrong by construction or breaks a contract you configured. These are the only rules `--fail-on error` is meant to gate on: `arch/layer-violation` (you wrote the layer rules), `structure/*` cross-package imports, the syntax and safety checks in the PHP and shell plugins, and the `skills/*` audit rules for agent and skill definition files.
- `warn`: a likely problem that needs a human look. Findings of this kind can be false positives, so gate on them (`--fail-on warn`) only after reading the output on your own repo.
- `info`: advisory (dead exports, duplicate blocks, magic numbers). Never gate a build on these without a baseline (`unshit pin` plus `unshit guard`).

`i18n/no-inline-ternary` is `warn`, not `error`: it matches Arabic-locale identifiers (`isAr`, `language === 'ar'`) and should not fail a build that does not use them.

---

## Inline Waivers & Configuration

### Suppressing a Finding (`// unshit-ignore`)

Document why an exception is intentional on the line itself or the line immediately above:

```ts
// unshit-ignore: ts/no-double-cast — legacy IPC bridge payload
const data = raw as unknown as BridgePayload;
```

### `unshit.config.json`

Create `unshit.config.json` in your project root to customize thresholds, excluded paths, or AI verification:

```json
{
  "disabledRules": ["slop/magic-timer"],
  "exclude": ["node_modules", "dist", "coverage"],
  "godFileMaxLines": 400,
  "godFileMaxHooks": 15,
  "complexityMax": 25,
  "cloneMinTokens": 80,
  "scanComponentStyles": false,
  "runtimeTokens": ["--brand", "--surface"],
  "aiRunner": "opencode",
  "aiModel": "opencode/big-pickle",
  "verifyCommand": "npm run typecheck && npm test"
}
```

`runtimeTokens` lists the custom properties your own stylesheets never define because they are set at runtime — a theme stored in a database or injected by a server-side theme — so `css/undefined-token` never reports them (entries work with or without the leading `--`).

---

## CI & AI Agent Integration

Add `--record-activity` to the hook invocation to opt in to a local JSONL log at `.unshit/hook-activity.jsonl` in the hook process's working directory. It records verdicts from evaluated edits, timestamps, the unshit version, and finding counts and rule IDs. Paths, code, prompts, session IDs, and model identity are omitted. Open or copy the file to inspect or export it, and remove it to clear the history. Recording failures leave the hook exit status unchanged.

### GitHub Actions (`unshit guard`)

For changed lines only, use `unshit guard . --changed --base origin/main --lines`.
Omit `--base` to compare against `HEAD`. The legacy
`unshit guard . --changed origin/main` form is accepted when the target
path comes first. A bad invocation exits 2; an unreadable Git scope exits 3
instead of passing.

```yaml
name: Codebase Detox Guard
on: [pull_request]
jobs:
  unshit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - run: npx unshit guard .
```

### Live AI Guardrail Hook (Claude Code)

Block AI-generated slop (`!important`, `any`, inline i18n ternaries, `.unwrap()`, `bare except:`) **before** it hits your repo by adding this to `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit|MultiEdit",
        "hooks": [{ "type": "command", "command": "unshit hook --stdin" }]
      }
    ]
  }
}
```

The hook command uses the globally installed `unshit` binary, so install it first with `npm install -g unshit`. `unshit init` writes this hook (unless `--no-hook`) and migrates older `npx -y unshit hook --stdin` entries in place, preserving flags such as `--no-cache`.

Config plugins are skipped by the hook unless you add `--allow-plugins` to the hook command in your own Claude settings — only for repositories you trust.

### When a plugin fails

With `--allow-plugins`, a plugin that cannot start, times out, exits with an error or prints invalid output makes the result **incomplete**: no grade is given (`grade: null` and `incomplete: true` in JSON), `pin` writes no baseline, and `scan`, `score`, `guard` and `pr` exit 3. Findings that already fail the command still exit 1. The hook reports the error and does not block the edit.

### MCP Server (Claude Code / Cursor / Antigravity)

Expose `unshit_scan`, `unshit_score`, `unshit_guard`, `unshit_check_patch`, `unshit_explain_architecture`, and `unshit_fix_preview` as MCP tools (the last three are read-only):

```json
{
  "mcpServers": {
    "unshit": {
      "command": "npx",
      "args": ["-y", "unshit", "mcp"]
    }
  }
}
```

### Claude Code plugin

A separate plugin (PreToolUse guardrail + MCP server) is built from this repo.
Marketplace install works only after the first release that includes the plugin
has been promoted; until then, build it with `scripts/build-plugin.mjs` and run
`claude --plugin-dir <out>/plugin`. Once promoted, install with
`claude plugin marketplace add elbayoumi/unshit` then
`claude plugin install unshit@unshit`. See [plugin/README.md](./plugin/README.md).

Browse the server's tools and quality score on its [Glama listing](https://glama.ai/mcp/servers/elbayoumi/unshit), or test it online with [MCP Inspector](https://glama.ai/mcp/inspector).

[![unshit MCP server](https://glama.ai/mcp/servers/elbayoumi/unshit/badges/score.svg)](https://glama.ai/mcp/servers/elbayoumi/unshit)

---

## Benchmarks

Head-to-head against knip and jscpd on five real repositories, re-run at unshit 1.1.0 on the same pinned commits as [docs/research/g4-head-to-head.md](./docs/research/g4-head-to-head.md) (knip 6.48.0, jscpd 5.4.3, checkouts without `node_modules`, command lines in that report, `benchmark/g4/run.mjs`). Counts across hono/execa/zod/commander.js/fastify: unused exports, unshit 36/0/47/0/0 vs knip 52/2/14/0/37; unused files, unshit 1/0/4/3/16 vs knip 173/129/338/51/17; duplicate blocks, unshit 20/9/33/1/4 vs jscpd 699/6/251/14/518. The counts are not comparable one to one: the tools differ in scope and defaults (for example knip reports every file no entry reaches, and unshit reports far fewer unused files and more unused exports than knip on zod). They show how much each tool reports out of the box, not which one is right. Earlier precision and import-cycle numbers (measured at 0.7.0, hand-verified samples in [docs/research/g4-precision-sample-3.md](./docs/research/g4-precision-sample-3.md)) are no longer quoted here because the 1.1.0 re-run did not reproduce the dependency-cruiser comparison and the samples describe 0.7.0 output.

## Development & Architecture

See [CONTRIBUTING.md](./CONTRIBUTING.md) to get started and [RELEASING.md](./RELEASING.md) for how versions are shipped.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full design and safety invariants.

```bash
npm run typecheck
npm test
```

## License

[MIT](./LICENSE) © 2026 Mohamed Ashraf (Crewloom) — see [NOTICE](./NOTICE) for attribution and trademark details.


### Opt-in CSS contrast checks

Declare the exact rendered foreground and opaque background you want to check.
Use a standalone comment before the pair in a flat `.css` declaration block:

```css
:root {
  /* unshit-contrast: text --inbox-label --inbox-surface */
  --inbox-label: #536175;
  --inbox-surface: #fcfcfb;
}
```

The roles are `text` (4.5:1), `large-text` (3:1, only for text that qualifies)
and `ui` (3:1 for essential control/graphical cues against adjacent colors).
The check follows [WCAG 2.2 contrast guidance](https://www.w3.org/TR/WCAG22/#contrast-minimum)
and [non-text contrast](https://www.w3.org/TR/WCAG22/#non-text-contrast).
Comparison uses the unrounded ratio. Each custom property must be declared once
in the same block and use opaque sRGB hex. Invalid annotations and unsupported
values emit a “not assessed” information finding, not a passing result.
Evaluate each theme/state separately. The detector does not infer rendered
pairs, resolve the cascade or `var()`, composite transparency, or inspect
Flutter or screenshots. A project's token generator may emit annotated CSS
as a scan input without adding it to the application bundle.
