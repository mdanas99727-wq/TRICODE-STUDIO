/**
 * Native Claude Code & TriCode Slash Command Engine.
 *
 * ONE shared parser, validator, native registry, and deduplicator used identically by BOTH:
 *   - Claude Code Terminal (`origin: 'terminal'`)
 *   - Automatic CLI / Brain Orchestrator (`origin: 'auto-cli'`)
 *
 * Supports:
 * - Nested folders -> namespaces (`video/render.md` -> `/video:render`)
 * - Full YAML frontmatter preservation (`unknownKeys` never silently discarded)
 * - Argument hints, schema parsing, `$ARGUMENTS`, `$ARGUMENTS[N]`, `$1..$9` substitution
 * - Relative supporting file reference extraction with path-traversal guards
 * - Shell snippet detection (`` !`...` ``) — NEVER executed during discovery/import
 * - Native TriCode commands (`/help`, `/commands`, `/review`, `/plan`, `/debug`, `/test`, `/explain`, `/skills`, `/agents`)
 * - Deterministic precedence merge (`project > user > plugin > skill > native`)
 */

import type {
  CommandCompatStatus,
  SkillRecord,
  SlashCommandArgumentDef,
  SlashCommandRecord,
} from '../../shared/types.js';
import { computeContentHash } from './skillEngine.js';
import { parseYamlFrontmatter, toStringArray } from './yamlFrontmatter.js';

const KNOWN_COMMAND_FRONTMATTER_KEYS = new Set([
  'name',
  'description',
  'argument-hint',
  'argumentHint',
  'allowed-tools',
  'allowedTools',
  'disallowed-tools',
  'disallowedTools',
  'model',
  'effort',
  'context',
  'agent',
  'disable-model-invocation',
  'disableModelInvocation',
  'user-invocable',
  'userInvocable',
  'hooks',
  'skills',
  'dependencies',
  'depends-on',
  'plugin',
]);

const SCOPE_PRIORITY: Record<SlashCommandRecord['scope'], number> = {
  project: 60,
  user: 50,
  plugin: 40,
  skill: 30,
  native: 20,
  builtin: 10,
};

function parseOptionalBool(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const low = value.trim().toLowerCase();
    if (low === 'true' || low === 'yes' || low === '1') return true;
    if (low === 'false' || low === 'no' || low === '0') return false;
  }
  return undefined;
}

/**
 * Guard relative references so imported commands cannot escape workspace/root directories.
 */
export function isSafeRelativeReference(refPath: string): boolean {
  const cleaned = refPath.trim().replace(/\\/g, '/');
  if (!cleaned) return false;
  if (/^[a-zA-Z]:\//.test(cleaned) || cleaned.startsWith('/') || cleaned.startsWith('~')) return false;
  if (/^https?:\/\//i.test(cleaned)) return false;
  if (cleaned.includes('\0')) return false;
  const parts = cleaned.split('/');
  let depth = 0;
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      depth--;
      if (depth < 0) return false;
    } else {
      depth++;
    }
  }
  return true;
}

/**
 * Extracts relative file references (`@path`, `scripts/...`, `references/...`, `templates/...`, markdown links)
 * and flags shell-context snippets (`` !`...` ``) WITHOUT executing anything.
 */
export function extractCommandReferences(body: string): {
  supportingFiles: string[];
  unsafeReferences: string[];
  shellSnippets: string[];
} {
  const supporting = new Set<string>();
  const unsafe = new Set<string>();
  const shellSnippets: string[] = [];

  if (!body) return { supportingFiles: [], unsafeReferences: [], shellSnippets: [] };

  // Strip fenced code blocks when scanning @file / shell snippets so docs aren't misclassified
  const withoutFences = body.replace(/```[\s\S]*?```/g, '');

  // Shell snippets (`!`command``) in Claude Code slash commands — flagged honestly, NEVER auto-executed
  const shellRe = /!`([^`\n]{1,240})`/g;
  for (const m of withoutFences.matchAll(shellRe)) {
    const snippet = m[1].trim();
    if (snippet && !shellSnippets.includes(snippet)) {
      shellSnippets.push(snippet);
    }
  }

  const recordRef = (raw: string) => {
    const ref = raw.trim().replace(/[),;:'"`]+$/g, '').replace(/\.+$/g, '');
    if (!ref || ref.length > 200) return;
    if (/^https?:\/\//i.test(ref) || /^mailto:/i.test(ref) || ref.startsWith('#')) return;
    if (ref.startsWith('agent-')) return;
    if (/^[a-zA-Z0-9_.-]+$/.test(ref) && !ref.includes('.')) return;
    if (isSafeRelativeReference(ref)) {
      supporting.add(ref.replace(/^\.\//, ''));
    } else if (/^\.\.\//.test(ref) || /^[a-zA-Z]:[\\/]/.test(ref) || ref.startsWith('/')) {
      unsafe.add(ref);
    }
  };

  // @file mentions
  for (const m of withoutFences.matchAll(/(?:^|[\s(])@([a-zA-Z0-9_./\\-]+)/g)) {
    const candidate = m[1];
    if (candidate.includes('/') || candidate.includes('\\') || /\.[a-zA-Z0-9]{1,8}$/.test(candidate)) {
      recordRef(candidate);
    }
  }

  // Relative markdown links [label](path)
  for (const m of withoutFences.matchAll(/\[[^\]]{1,120}\]\(([^)\s]+)\)/g)) {
    recordRef(m[1]);
  }

  // Conventional supporting resource folders
  for (const m of withoutFences.matchAll(/\b((?:scripts|references|templates|assets|prompts)\/[a-zA-Z0-9_./-]+)/g)) {
    recordRef(m[1]);
  }

  return {
    supportingFiles: Array.from(supporting).slice(0, 32),
    unsafeReferences: Array.from(unsafe).slice(0, 16),
    shellSnippets: shellSnippets.slice(0, 16),
  };
}

/**
 * Parses `argument-hint` (e.g. `<file> [options]`) and positional tokens in the body
 * into a lightweight validation schema.
 */
export function parseArgumentSchema(
  argumentHint?: string,
  body?: string
): SlashCommandArgumentDef[] {
  const defs: SlashCommandArgumentDef[] = [];
  if (argumentHint && argumentHint.trim()) {
    const tokenRe = /<([^>]+)>|\[([^\]]+)\]/g;
    let pos = 1;
    for (const m of argumentHint.matchAll(tokenRe)) {
      const required = Boolean(m[1]);
      const name = (m[1] || m[2] || `arg${pos}`).trim();
      defs.push({ name, position: pos, required });
      pos++;
    }
  }

  if (defs.length === 0 && body) {
    let maxPos = 0;
    for (const m of body.matchAll(/\$([1-9])\b/g)) {
      maxPos = Math.max(maxPos, Number(m[1]));
    }
    for (const m of body.matchAll(/\$ARGUMENTS\[(\d+)\]/g)) {
      maxPos = Math.max(maxPos, Number(m[1]) + 1);
    }
    for (let i = 1; i <= maxPos; i++) {
      defs.push({ name: `arg${i}`, position: i, required: false });
    }
  }

  return defs;
}

export function tokenizeCommandArgs(input: string): string[] {
  const trimmed = (input || '').trim();
  if (!trimmed) return [];
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

export function validateCommandArguments(
  command: SlashCommandRecord,
  rawArgs: string
): { valid: boolean; args: string[]; errors: string[]; warnings: string[] } {
  const args = tokenizeCommandArgs(rawArgs);
  const schema = command.argumentSchema || parseArgumentSchema(command.argumentHint, command.body);
  const errors: string[] = [];
  const warnings: string[] = [];

  const requiredDefs = schema.filter((d) => d.required);
  if (args.length < requiredDefs.length) {
    const missing = requiredDefs.slice(args.length).map((d) => `<${d.name}>`);
    errors.push(`Missing required argument${missing.length === 1 ? '' : 's'} for ${command.command}: ${missing.join(', ')}`);
  }

  if (schema.length > 0 && requiredDefs.length === 0 && args.length === 0) {
    const usesPositional = Boolean(command.body && /\$[1-9]\b|\$ARGUMENTS\[\d+\]/.test(command.body));
    if (usesPositional) {
      warnings.push(`${command.command} accepts optional arguments (${command.argumentHint || schema.map((s) => `[${s.name}]`).join(' ')}).`);
    }
  }

  return {
    valid: errors.length === 0,
    args,
    errors,
    warnings,
  };
}

export function parseCommandRecord(params: {
  filePath: string;
  relativePath: string;
  rawContent: string;
  scope: 'project' | 'user' | 'plugin' | 'native';
  enabled?: boolean;
  pluginName?: string;
  sourceLabel?: string;
  mtimeMs?: number;
  knownFiles?: ReadonlySet<string>;
  imported?: boolean;
  importedAt?: number;
}): SlashCommandRecord {
  const parsed = parseYamlFrontmatter(params.rawContent);
  const data = parsed.data || {};
  const relClean = params.relativePath
    .replace(/\\/g, '/')
    .replace(/^\.claude\/commands\//i, '')
    .replace(/^commands\//i, '')
    .replace(/\.md$/i, '');

  const segments = relClean.split('/').filter(Boolean);
  const leaf = segments.pop() || 'cmd';
  const namespace = segments.length > 0 ? segments.join(':') : undefined;
  const rawName = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : leaf;
  const qualified = namespace && !rawName.includes(':') ? `${namespace}:${rawName}` : rawName;
  const command = qualified.startsWith('/') ? qualified : `/${qualified}`;

  const allowedTools = toStringArray(data['allowed-tools'] ?? data.allowedTools);
  const disallowedTools = toStringArray(data['disallowed-tools'] ?? data.disallowedTools);
  const hooks = toStringArray(data.hooks);
  const requiredSkills = toStringArray(data.skills);
  const dependencies = toStringArray(data.dependencies ?? data['depends-on']);
  const disableModelInvocation = parseOptionalBool(
    data['disable-model-invocation'] ?? data.disableModelInvocation
  );
  const userInvocable = parseOptionalBool(data['user-invocable'] ?? data.userInvocable);
  const effort = typeof data.effort === 'string' && data.effort.trim() ? data.effort.trim() : undefined;
  const context = typeof data.context === 'string' && data.context.trim() ? data.context.trim() : undefined;
  const argumentHint =
    typeof (data['argument-hint'] ?? data.argumentHint) === 'string'
      ? String(data['argument-hint'] ?? data.argumentHint).trim()
      : undefined;

  const unknownKeys: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (!KNOWN_COMMAND_FRONTMATTER_KEYS.has(k)) {
      unknownKeys[k] = v;
    }
  }

  const body = parsed.body.trim();
  const refs = extractCommandReferences(body);
  const argumentSchema = parseArgumentSchema(argumentHint, body);

  const compatNotes: string[] = [];
  const brokenReferences: string[] = [...refs.unsafeReferences];
  let compatStatus: CommandCompatStatus = 'compatible';

  if (parsed.parseErrors.length > 0) {
    compatStatus = 'partial';
    compatNotes.push(...parsed.parseErrors);
  }
  if (!body) {
    compatStatus = 'invalid';
    compatNotes.push('Command markdown body is empty.');
  }
  if (refs.unsafeReferences.length > 0) {
    compatStatus = compatStatus === 'invalid' ? 'invalid' : 'partial';
    compatNotes.push(`Blocked unsafe/outside-root reference(s): ${refs.unsafeReferences.join(', ')}`);
  }
  if (params.knownFiles && refs.supportingFiles.length > 0) {
    for (const ref of refs.supportingFiles) {
      const normalized = ref.replace(/\\/g, '/');
      if (!params.knownFiles.has(normalized)) {
        brokenReferences.push(ref);
      }
    }
    if (brokenReferences.length > refs.unsafeReferences.length) {
      compatStatus = compatStatus === 'invalid' ? 'invalid' : 'partial';
      compatNotes.push(`Missing referenced file(s): ${brokenReferences.slice(refs.unsafeReferences.length).join(', ')}`);
    }
  }
  if (refs.shellSnippets.length > 0) {
    compatStatus = compatStatus === 'invalid' ? 'invalid' : 'partial';
    compatNotes.push(
      `Contains ${refs.shellSnippets.length} dynamic shell snippet(s) (!\`...\`) — never auto-executed during discovery/import; requires explicit permission.`
    );
  }
  if (disableModelInvocation === true) {
    compatNotes.push('disable-model-invocation: true (user-only; excluded from automatic Brain invocation).');
  }
  if (userInvocable === false) {
    compatNotes.push('user-invocable: false (model/automation-only).');
  }

  const pluginName =
    params.pluginName ||
    (typeof data.plugin === 'string' && data.plugin.trim() ? data.plugin.trim() : undefined);

  const fileHash = computeContentHash(params.rawContent);

  return {
    id: `cmd_${params.scope}_${computeContentHash(params.filePath.replace(/\\/g, '/').toLowerCase())}`,
    command,
    name: rawName,
    namespace,
    description:
      typeof data.description === 'string' && data.description.trim()
        ? data.description.trim()
        : (body.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith('#')) || '').trim().slice(0, 140),
    argumentHint,
    scope: params.scope,
    sourcePath: params.filePath,
    sourceLabel: params.sourceLabel || (params.scope === 'plugin' && pluginName ? `Plugin: ${pluginName}` : params.scope),
    pluginName,
    fileHash,
    mtimeMs: params.mtimeMs,
    body,
    allowedTools: allowedTools.length > 0 ? allowedTools : undefined,
    disallowedTools: disallowedTools.length > 0 ? disallowedTools : undefined,
    model: typeof data.model === 'string' && data.model.trim() ? data.model.trim() : undefined,
    effort,
    context,
    disableModelInvocation,
    userInvocable,
    hooks: hooks.length > 0 ? hooks : undefined,
    requiredSkills: requiredSkills.length > 0 ? requiredSkills : undefined,
    dependencies: dependencies.length > 0 ? dependencies : undefined,
    argumentSchema: argumentSchema.length > 0 ? argumentSchema : undefined,
    supportingFiles: refs.supportingFiles.length > 0 ? refs.supportingFiles : undefined,
    brokenReferences: brokenReferences.length > 0 ? brokenReferences : undefined,
    shellSnippets: refs.shellSnippets.length > 0 ? refs.shellSnippets : undefined,
    compatStatus,
    compatNotes: compatNotes.length > 0 ? compatNotes : undefined,
    unknownKeys: Object.keys(unknownKeys).length > 0 ? unknownKeys : undefined,
    linkedAgentName: typeof data.agent === 'string' && data.agent.trim() ? data.agent.trim().replace(/^@?agent-?/i, '') : undefined,
    enabled: params.enabled !== false,
    imported: params.imported,
    importedAt: params.importedAt,
    rawFrontmatter: data,
  };
}

/**
 * Exposes user-invocable skills as slash commands without auto-enabling disabled skills.
 */
export function buildSkillSlashCommands(skills: SkillRecord[]): SlashCommandRecord[] {
  const out: SlashCommandRecord[] = [];
  for (const s of skills) {
    if (!s.enabled || s.inaccessible) continue;
    if (s.frontmatter.userInvocable === false) continue;
    out.push({
      id: `cmd_skill_${s.id}`,
      command: `/${s.slug}`,
      name: s.name,
      namespace: s.category ? s.category.replace(/\//g, ':') : undefined,
      description: s.description || `Invoke skill ${s.name}`,
      argumentHint: s.frontmatter.argumentHint,
      scope: 'skill',
      sourcePath: s.filePath,
      sourceLabel: `Skill (${s.sourceLibrary})`,
      body: s.body,
      allowedTools: s.frontmatter.allowedTools?.length ? s.frontmatter.allowedTools : undefined,
      model: s.frontmatter.model,
      disableModelInvocation: s.frontmatter.disableModelInvocation,
      userInvocable: s.frontmatter.userInvocable,
      argumentSchema: parseArgumentSchema(s.frontmatter.argumentHint, s.body),
      compatStatus: s.compatStatus === 'incompatible' ? 'incompatible' : 'compatible',
      linkedSkillId: s.id,
      linkedAgentName: s.frontmatter.agent,
      enabled: s.enabled,
    });
  }
  return out;
}

/**
 * Native TriCode workflow commands shared across BOTH Claude Code Terminal and Automatic CLI.
 */
export function createNativeTriCodeCommands(): SlashCommandRecord[] {
  const defs: Array<{
    name: string;
    description: string;
    argumentHint?: string;
    linkedAgentName?: string;
    allowedTools?: string[];
    effort?: string;
    body: string;
    disableModelInvocation?: boolean;
  }> = [
    {
      name: 'help',
      description: 'List all available native, skill, and custom slash commands',
      allowedTools: ['Read'],
      disableModelInvocation: true,
      body: 'Summarize the available slash commands, their arguments, linked agents, and how to invoke them in both Claude Code Terminal and Automatic CLI.',
    },
    {
      name: 'commands',
      description: 'Show registered slash command inventory, scope precedence, and status',
      allowedTools: ['Read'],
      disableModelInvocation: true,
      body: 'List all registered slash commands from the shared TriCode runtime with scope, compatibility status, and enabled state.',
    },
    {
      name: 'review',
      description: 'Review code for bugs, edge cases, security risks, and regressions',
      argumentHint: '[target-or-scope]',
      linkedAgentName: 'reviewer',
      allowedTools: ['Read', 'Glob', 'Grep'],
      effort: 'high',
      body: 'Perform a thorough, read-only code review focusing on correctness, edge cases, security issues, and regressions.\n\nScope / Target: $ARGUMENTS\n\nReport findings grouped by severity with exact file paths, line references, and minimal concrete fixes.',
    },
    {
      name: 'plan',
      description: 'Draft a structured read-only implementation plan before making edits',
      argumentHint: '<task>',
      linkedAgentName: 'explorer',
      allowedTools: ['Read', 'Glob', 'Grep'],
      effort: 'high',
      body: 'Draft a concise, step-by-step read-only implementation plan for the following task:\n\n$ARGUMENTS\n\nInclude files to inspect/modify, risks, dependencies, and verification checks.',
    },
    {
      name: 'debug',
      description: 'Investigate root cause of an error, failure, or unexpected behavior',
      argumentHint: '<symptom-or-error>',
      linkedAgentName: 'verifier',
      allowedTools: ['Read', 'Glob', 'Grep', 'Bash'],
      effort: 'high',
      body: 'Diagnose the root cause of the following issue using targeted evidence before proposing or making a fix:\n\n$ARGUMENTS\n\nOutput: (1) Reproduction / evidence, (2) Root cause, (3) Minimal fix plan, (4) Verification step.',
    },
    {
      name: 'test',
      description: 'Design or run targeted tests to verify the specified feature or fix',
      argumentHint: '[target]',
      linkedAgentName: 'verifier',
      allowedTools: ['Read', 'Glob', 'Grep', 'Bash'],
      body: 'Inspect relevant tests and verify the target behavior:\n\n$ARGUMENTS\n\nRun the most focused existing test command first and report exact pass/fail counts honestly.',
    },
    {
      name: 'explain',
      description: 'Explain a file, module, function, or architectural flow clearly',
      argumentHint: '<file-or-topic>',
      linkedAgentName: 'explorer',
      allowedTools: ['Read', 'Glob', 'Grep'],
      body: 'Explain clearly how the following component, file, or flow works in this codebase:\n\n$ARGUMENTS\n\nHighlight entry points, data flow, key invariants, and edge cases.',
    },
    {
      name: 'skills',
      description: 'Inspect discovered skills and automatic skill routing readiness',
      allowedTools: ['Read'],
      disableModelInvocation: true,
      body: 'Summarize the currently discovered and available skills, active skill routing mode, and any missing dependencies.',
    },
    {
      name: 'agents',
      description: 'Inspect registered native and imported subagents and their status',
      allowedTools: ['Read'],
      disableModelInvocation: true,
      body: 'Summarize the currently registered agents in the shared TriCode runtime, including scope, model, allowed tools, and dependency status.',
    },
  ];

  return defs.map((d) => ({
    id: `cmd_native_${d.name}`,
    command: `/${d.name}`,
    name: d.name,
    description: d.description,
    argumentHint: d.argumentHint,
    scope: 'native',
    sourceLabel: 'TriCode Native',
    body: d.body,
    allowedTools: d.allowedTools,
    effort: d.effort,
    disableModelInvocation: d.disableModelInvocation,
    userInvocable: true,
    argumentSchema: parseArgumentSchema(d.argumentHint, d.body),
    compatStatus: 'compatible',
    linkedAgentName: d.linkedAgentName,
    enabled: true,
  }));
}

/**
 * Merges and deduplicates commands across scopes using deterministic precedence:
 *   project > user > plugin > skill > native > builtin
 * Disabled command IDs are preserved in output with `enabled: false` so UI toggles remain visible.
 */
export function mergeAndDeduplicateCommands(
  discovered: SlashCommandRecord[],
  disabledIds: string[] = [],
  options?: { includeNative?: boolean; skills?: SkillRecord[] }
): SlashCommandRecord[] {
  const disabledSet = new Set(disabledIds);
  const candidates: SlashCommandRecord[] = [...discovered];

  if (options?.skills && options.skills.length > 0) {
    candidates.push(...buildSkillSlashCommands(options.skills));
  }
  if (options?.includeNative !== false) {
    candidates.push(...createNativeTriCodeCommands());
  }

  const byCommandKey = new Map<string, SlashCommandRecord>();

  for (const cmd of candidates) {
    const key = cmd.command.trim().toLowerCase();
    const normalized: SlashCommandRecord = {
      ...cmd,
      enabled: !disabledSet.has(cmd.id) && (cmd.sourcePath ? !disabledSet.has(cmd.sourcePath) : true) && cmd.enabled !== false,
    };

    const existing = byCommandKey.get(key);
    if (!existing) {
      byCommandKey.set(key, normalized);
      continue;
    }

    const existingScore = (SCOPE_PRIORITY[existing.scope] || 0) + (existing.imported ? 2 : 0);
    const nextScore = (SCOPE_PRIORITY[normalized.scope] || 0) + (normalized.imported ? 2 : 0);
    if (nextScore > existingScore) {
      byCommandKey.set(key, normalized);
    }
  }

  return Array.from(byCommandKey.values()).sort((a, b) => {
    const pDiff = (SCOPE_PRIORITY[b.scope] || 0) - (SCOPE_PRIORITY[a.scope] || 0);
    if (pDiff !== 0) return pDiff;
    return a.command.localeCompare(b.command);
  });
}

/**
 * Expands `$ARGUMENTS`, `$ARGUMENTS[i]`, and `$1..$9` positional tokens inside a command body.
 */
export function expandCommandArguments(body: string, rawArgs: string): string {
  const trimmed = rawArgs.trim();
  const positional = tokenizeCommandArgs(trimmed);
  let result = body;

  const hasPlaceholder = /\$ARGUMENTS\b|\$[1-9]\b/.test(result);
  result = result.replace(/\$ARGUMENTS\[(\d+)\]/g, (_m, idxStr: string) => {
    const idx = Number(idxStr);
    return positional[idx] ?? '';
  });
  result = result.replace(/\$ARGUMENTS\b/g, trimmed);
  result = result.replace(/\$([1-9])\b/g, (_m, idxStr: string) => {
    const idx = Number(idxStr) - 1;
    return positional[idx] ?? '';
  });

  if (!hasPlaceholder && trimmed) {
    result = `${result.trimEnd()}\n\nArguments: ${trimmed}`;
  }
  return result;
}

export function matchSlashCommand(
  input: string,
  commands: SlashCommandRecord[],
  options?: { includeDisabled?: boolean }
): { command: SlashCommandRecord; rawArgs: string } | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return null;
  const firstSpace = trimmed.search(/\s/);
  const token = (firstSpace >= 0 ? trimmed.slice(0, firstSpace) : trimmed).toLowerCase();
  const rawArgs = firstSpace >= 0 ? trimmed.slice(firstSpace + 1).trim() : '';

  const found = commands.find(
    (c) => (options?.includeDisabled || c.enabled) && c.command.toLowerCase() === token
  );
  if (!found) return null;
  return { command: found, rawArgs };
}
