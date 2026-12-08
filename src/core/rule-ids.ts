import { BUILTIN_DETECTORS } from '../detectors/index.js';
import { SKILL_RULE_IDS } from './skills-detox.js';
import { PHP_RULE_IDS } from '../plugins/php-validator.js';
import { SHELL_RULE_IDS } from '../plugins/shell-validator.js';

/** Every rule id `unshit note` accepts, plus the `general` catch-all. */
export const KNOWN_RULE_IDS: readonly string[] = [
  ...BUILTIN_DETECTORS.map((detector) => detector.id),
  ...SKILL_RULE_IDS,
  ...PHP_RULE_IDS,
  ...SHELL_RULE_IDS,
  'general',
];

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** Closest known rule ids to a mistyped id, best first (at most `limit`). */
export function closestRuleIds(input: string, limit = 3): string[] {
  if (limit <= 0) return [];
  const ranked = KNOWN_RULE_IDS
    .map((id) => ({ id, distance: editDistance(input, id) }))
    .sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id));
  const matches = ranked.filter(
    ({ id, distance }) => distance <= 3 || id.includes(input) || input.includes(id),
  );
  return (matches.length > 0 ? matches : ranked.slice(0, 1))
    .slice(0, limit)
    .map(({ id }) => id);
}
