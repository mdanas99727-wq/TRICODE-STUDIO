/**
 * Context & Instruction Layer Manager.
 * Loads project instructions and rules in deterministic priority order:
 *   1. global-claude   (~/.claude/CLAUDE.md)
 *   2. project-claude  (<root>/CLAUDE.md, <root>/.claude/CLAUDE.md)
 *   3. nested-claude   (subdirectory CLAUDE.md matching active file paths)
 *   4. user-rule       (~/.claude/rules/*.md)
 *   5. project-rule    (<root>/.claude/rules/*.md, path-filtered when `paths:` is specified)
 *   6. agent-memory    (explicit memory files)
 *
 * Avoids loading every file unconditionally and respects token budgets.
 */

import type { RuleLayer, RuleRecord } from '../../shared/types.js';
import { computeContentHash } from './skillEngine.js';
import { parseYamlFrontmatter, toStringArray } from './yamlFrontmatter.js';

export const RULE_LAYER_PRIORITY: Record<RuleLayer, number> = {
  'global-claude': 10,
  'user-rule': 20,
  'project-claude': 30,
  'project-rule': 40,
  'nested-claude': 50,
  'agent-memory': 60,
};

export function parseRuleRecord(params: {
  filePath: string;
  relativePath?: string;
  rawContent: string;
  layer: RuleLayer;
  scope: 'project' | 'user';
  enabled?: boolean;
}): RuleRecord {
  const parsed = parseYamlFrontmatter(params.rawContent);
  const paths = toStringArray(parsed.data.paths);
  const name =
    params.relativePath ||
    params.filePath.replace(/\\/g, '/').split('/').pop() ||
    'CLAUDE.md';

  return {
    id: `rule_${params.layer}_${computeContentHash(params.filePath.replace(/\\/g, '/').toLowerCase())}`,
    name,
    layer: params.layer,
    priority: RULE_LAYER_PRIORITY[params.layer],
    scope: params.scope,
    filePath: params.filePath,
    relativePath: params.relativePath,
    paths: paths.length > 0 ? paths : undefined,
    content: parsed.body.trim(),
    charCount: parsed.body.trim().length,
    enabled: params.enabled !== false,
    description: typeof parsed.data.description === 'string' ? parsed.data.description.trim() : undefined,
  };
}

function simpleGlobMatch(pattern: string, filePath: string): boolean {
  const escaped = pattern
    .replace(/\\/g, '/')
    .replace(/[.+^${}()|[\]]/g, '\\$&')
    .replace(/\*\*/g, '___GLOBSTAR___')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '.')
    .replace(/___GLOBSTAR___/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(filePath.replace(/\\/g, '/'));
}

export function selectActiveRules(
  rules: RuleRecord[],
  activePaths: string[] = [],
  maxTotalChars = 18000
): { selected: RuleRecord[]; skippedByPath: number; truncatedChars: boolean } {
  const sorted = rules
    .filter((r) => r.enabled && r.content)
    .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));

  const selected: RuleRecord[] = [];
  let skippedByPath = 0;
  let usedChars = 0;
  let truncatedChars = false;

  for (const r of sorted) {
    if (r.paths && r.paths.length > 0) {
      if (activePaths.length === 0) {
        skippedByPath++;
        continue;
      }
      const matched = activePaths.some((ap) => r.paths!.some((pat) => simpleGlobMatch(pat, ap)));
      if (!matched) {
        skippedByPath++;
        continue;
      }
    }
    const len = r.content?.length || 0;
    if (usedChars + len > maxTotalChars) {
      truncatedChars = true;
      continue;
    }
    selected.push(r);
    usedChars += len;
  }

  return { selected, skippedByPath, truncatedChars };
}

export function formatContextRulesPrompt(rules: RuleRecord[]): string {
  if (rules.length === 0) return '';
  return rules
    .map((r) => `### Rule [${r.layer}] ${r.name}\n${r.content || ''}`)
    .join('\n\n');
}
