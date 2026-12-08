import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LayerRule, UnshitConfig } from './contracts.js';

function validateLayers(config: UnshitConfig): void {
  if (!config.layers) return;
  const names = new Set(config.layers.map((l) => l.name));
  for (const layer of config.layers) {
    if (!Array.isArray(layer.include) || layer.include.length === 0) {
      throw new Error(`Layer "${layer.name}" has empty include`);
    }
    if (layer.include.some((g) => typeof g !== 'string' || g.trim() === '')) {
      throw new Error(`Layer "${layer.name}" has empty include glob`);
    }
    for (const dep of layer.allowImportsFrom ?? []) {
      if (!names.has(dep)) {
        throw new Error(`Layer "${layer.name}" allows imports from unknown layer "${dep}"`);
      }
    }
  }
}

function validateStructure(config: UnshitConfig): void {
  const structure: unknown = config.structure;
  if (structure === undefined) return;
  if (typeof structure !== 'object' || structure === null || Array.isArray(structure)) {
    throw new Error('Structure config must be an object');
  }
  const value = structure as Record<string, unknown>;

  if (value.featureContainers !== undefined) {
    if (!Array.isArray(value.featureContainers)) {
      throw new Error('Structure "featureContainers" must be an array of non-empty strings');
    }
    value.featureContainers.forEach((container: unknown, idx: number) => {
      if (typeof container !== 'string' || container.trim() === '') {
        throw new Error(`Structure "featureContainers[${idx}]" must be a non-empty string`);
      }
    });
  }

  if (value.allow !== undefined) {
    if (!Array.isArray(value.allow)) {
      throw new Error('Structure "allow" must be an array of strings containing "->"');
    }
    value.allow.forEach((rule: unknown, idx: number) => {
      if (typeof rule !== 'string' || !rule.includes('->')) {
        throw new Error(`Structure "allow[${idx}]" must be a string containing "->"`);
      }
    });
  }

  if (value.tangleMinFiles !== undefined
    && (typeof value.tangleMinFiles !== 'number'
      || !Number.isFinite(value.tangleMinFiles)
      || value.tangleMinFiles <= 0)) {
    throw new Error('Structure "tangleMinFiles" must be a finite positive number');
  }
}

function validatePlugins(config: UnshitConfig): void {
  const plugins: unknown = config.plugins;
  if (plugins === undefined) return;
  if (!Array.isArray(plugins)) {
    throw new Error('Plugins config must be an array');
  }
  plugins.forEach((item: unknown, idx: number) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`Plugin[${idx}] must be an object`);
    }
    const p = item as Record<string, unknown>;
    if (typeof p.name !== 'string' || p.name.trim() === '') {
      throw new Error(`Plugin[${idx}].name must be a non-empty string`);
    }
    if (typeof p.command !== 'string' || p.command.trim() === '') {
      throw new Error(`Plugin[${idx}].command must be a non-empty string`);
    }
    if (p.args !== undefined && (!Array.isArray(p.args) || p.args.some((a) => typeof a !== 'string'))) {
      throw new Error(`Plugin[${idx}].args must be an array of strings`);
    }
    if (p.extensions !== undefined && (!Array.isArray(p.extensions) || p.extensions.some((e) => typeof e !== 'string' || e.trim() === ''))) {
      throw new Error(`Plugin[${idx}].extensions must be an array of non-empty strings`);
    }
    if (p.timeoutMs !== undefined && (typeof p.timeoutMs !== 'number' || !Number.isFinite(p.timeoutMs) || p.timeoutMs <= 0)) {
      throw new Error(`Plugin[${idx}].timeoutMs must be a finite positive number`);
    }
    if (p.enabled !== undefined && typeof p.enabled !== 'boolean') {
      throw new Error(`Plugin[${idx}].enabled must be a boolean`);
    }
  });
}

export const DEFAULT_CONFIG: UnshitConfig = {
  include: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.css', '.scss', '.rs', '.dart', '.py'],
  exclude: [
    'node_modules',
    'dist',
    'build',
    '.git',
    '.oss-bench',
    'docs',
    'research',
    'fixtures',
    '__fixtures__',
    'benchmark/frozen',
    '.unshit',
    'coverage',
    'target',
    'src-tauri',
    '.next',
    'playwright-report',
    'vendor',
    '/storage',
    '__pycache__',
    'venv',
    '.venv',
    '.dart_tool',
    'static/lib',
  ],
  disabledRules: [],
  runtimeTokens: [],
  godFileMaxLines: 350,
  godFileMaxHooks: 15,
  complexityMax: 25,
  cloneMinTokens: 80,
  scanComponentStyles: false,
  aiRunner: 'opencode',
  aiModel: 'opencode/big-pickle',
};

/** Keys a project may set that are optional on `UnshitConfig`, so they are absent from the defaults. */
const OPTIONAL_CONFIG_KEYS = [
  'aiModel',
  'verifyCommand',
  'layers',
  'unassignedLayer',
  'structure',
  'plugins',
  'runtimeTokens',
];

/** Levenshtein distance, used only to suggest a real key for a typo. */
function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return prev[b.length]!;
}

/**
 * Warns once for every key `unshit.config.json` sets that unshit does not read. A typo such as
 * `scanComponentStyle` otherwise does nothing at all and the scan still looks correct.
 */
function warnUnknownConfigKeys(parsed: Record<string, unknown>): void {
  const known = [...Object.keys(DEFAULT_CONFIG), ...OPTIONAL_CONFIG_KEYS];
  for (const key of Object.keys(parsed)) {
    if (known.includes(key)) continue;
    const suggestion = known
      .filter((candidate) => Math.abs(candidate.length - key.length) <= 2 && editDistance(candidate, key) <= 2)
      .sort((a, b) => editDistance(a, key) - editDistance(b, key) || a.localeCompare(b))[0];
    console.warn(`unshit: ignoring unknown config key "${key}"${suggestion === undefined ? '' : ` (did you mean "${suggestion}"?)`}`);
  }
}

/**
 * Loads `unshit.config.json` from `rootDir` if present, merged over defaults.
 */
export async function loadConfig(rootDir: string): Promise<UnshitConfig> {
  const configPath = join(rootDir, 'unshit.config.json');
  let parsed: Partial<UnshitConfig> | undefined;
  try {
    const raw = await readFile(configPath, 'utf8');
    parsed = JSON.parse(raw) as Partial<UnshitConfig>;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENOENT') {
      return { ...DEFAULT_CONFIG };
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`unshit.config.json: ${message}`);
  }

  if (parsed !== undefined && parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    warnUnknownConfigKeys(parsed as Record<string, unknown>);
  }

  const config: UnshitConfig = {
    ...DEFAULT_CONFIG,
    ...parsed,
    include: parsed?.include ?? DEFAULT_CONFIG.include,
    exclude: parsed?.exclude ?? DEFAULT_CONFIG.exclude,
    disabledRules: parsed?.disabledRules ?? DEFAULT_CONFIG.disabledRules,
  };
  if (parsed?.layers !== undefined) config.layers = parsed.layers;
  if (parsed?.unassignedLayer !== undefined) config.unassignedLayer = parsed.unassignedLayer;
  if (parsed?.structure !== undefined) config.structure = parsed.structure;
  if (parsed?.plugins !== undefined) config.plugins = parsed.plugins;

  validateLayers(config);
  validateStructure(config);
  validatePlugins(config);
  return config;
}
