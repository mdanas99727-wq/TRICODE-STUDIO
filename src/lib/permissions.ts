import { PermissionMode } from '../shared/types';

export interface PermissionModeMeta {
  id: PermissionMode;
  label: string;
  shortLabel: string;
  description: string;
  cliFlag: string;
  tone: 'emerald' | 'sky' | 'amber' | 'red' | 'zinc';
  risky?: boolean;
  note?: string;
}

export const PERMISSION_MODES: PermissionModeMeta[] = [
  {
    id: 'default',
    label: 'Manual',
    shortLabel: 'Manual',
    description: 'Prompts before edits and shell commands unless matched by an Allow rule.',
    cliFlag: '--permission-mode default',
    tone: 'emerald',
  },
  {
    id: 'acceptEdits',
    label: 'Accept edits',
    shortLabel: 'Accept edits',
    description: 'Auto-approves file reads/writes/edits inside working dirs (cwd + --add-dir); still asks before unapproved shell commands.',
    cliFlag: '--permission-mode acceptEdits',
    tone: 'emerald',
  },
  {
    id: 'plan',
    label: 'Plan',
    shortLabel: 'Plan',
    description: 'Read-only analysis & planning mode; drafts a structured plan and asks how to proceed.',
    cliFlag: '--permission-mode plan',
    tone: 'sky',
  },
  {
    id: 'auto',
    label: 'Auto',
    shortLabel: 'Auto',
    description: 'Classifier-reviewed auto execution. Requires a supported model and Claude Code v2.1.283+.',
    cliFlag: '--permission-mode auto',
    tone: 'amber',
    risky: true,
    note: 'Requires supported model & Claude Code v2.1.283+. Do not store as defaultMode in project settings.',
  },
  {
    id: 'dontAsk',
    label: "Don't ask",
    shortLabel: "Don't ask",
    description: 'File reads and pre-approved Allow rules run automatically; anything needing a prompt is auto-denied without hanging.',
    cliFlag: '--permission-mode dontAsk',
    tone: 'zinc',
  },
  {
    id: 'bypassPermissions',
    label: 'Bypass permissions',
    shortLabel: 'BYPASS',
    description: 'Equivalent to --dangerously-skip-permissions. Skips prompts including protected paths (.git, .claude).',
    cliFlag: '--permission-mode bypassPermissions',
    tone: 'red',
    risky: true,
    note: 'Use ONLY on backed-up or isolated folders/containers. Do not store as defaultMode in project settings.',
  },
];

export function getPermissionModeMeta(mode: PermissionMode): PermissionModeMeta {
  return PERMISSION_MODES.find((m) => m.id === mode) || PERMISSION_MODES[0];
}

export function normalizeLegacyPermissionMode(raw?: string): PermissionMode {
  if (!raw) return 'default';
  if (raw === 'ask') return 'default';
  const valid = PERMISSION_MODES.some((m) => m.id === raw);
  return valid ? (raw as PermissionMode) : 'default';
}

export function getPermissionCycleOrder(includeRisky = false): PermissionMode[] {
  if (includeRisky) {
    return ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'];
  }
  return ['default', 'acceptEdits', 'plan', 'dontAsk'];
}

export function getNextPermissionMode(
  current: PermissionMode,
  includeRisky = false
): PermissionMode {
  const order = getPermissionCycleOrder(includeRisky);
  const idx = order.indexOf(current);
  if (idx === -1) return order[0];
  return order[(idx + 1) % order.length];
}

export function isProtectedWorkspacePath(rawPath: string): boolean {
  const normalized = String(rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  if (!normalized) return false;
  return (
    normalized === '.git' ||
    normalized.startsWith('.git/') ||
    normalized === '.claude' ||
    normalized.startsWith('.claude/') ||
    normalized.includes('/.git/') ||
    normalized.includes('/.claude/')
  );
}

/**
 * Split a compound shell command on unquoted &&, ||, ;, or | separators.
 */
export function splitShellSubcommands(command: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];
    if (quote) {
      cur += ch;
      if (ch === quote && command[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
      i++;
      continue;
    }
    if (ch === ';' || ch === '|') {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function matchSinglePattern(pattern: string, subject: string): boolean {
  const p = pattern.trim();
  const s = subject.trim();
  if (!p) return true;
  // Claude Code syntax: trailing " *" matches the command alone OR with arguments (e.g. "Bash(git status *)")
  if (p.endsWith(' *')) {
    const prefix = p.slice(0, -2);
    const escapedPrefix = prefix.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escapedPrefix}(?:\\s+.*)?$`, 'i').test(s);
  }
  const escaped = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(s);
}

export function matchesClaudePermissionRule(
  rule: string,
  toolName: string,
  args: Record<string, unknown>
): boolean {
  const m = String(rule || '').trim().match(/^([A-Za-z_][A-Za-z0-9_]*)(?:\((.+)\))?$/);
  if (!m) return false;
  if (m[1].toLowerCase() !== toolName.toLowerCase()) return false;
  const argPattern = m[2];
  if (!argPattern) return true;

  if (toolName.toLowerCase() === 'bash') {
    const rawCmd = String(args.command ?? '').trim();
    const subCmds = splitShellSubcommands(rawCmd);
    if (subCmds.length === 0) return false;
    // Matches if full command matches OR any subcommand matches (for deny/ask safety, caller handles ALL vs ANY)
    return matchSinglePattern(argPattern, rawCmd) || subCmds.some((sub) => matchSinglePattern(argPattern, sub));
  }

  const subject = String(args.path ?? args.pattern ?? args.url ?? '');
  return matchSinglePattern(argPattern, subject);
}

/**
 * For Allow rules on compound Bash commands (`a && b`), EVERY subcommand must match at least one allow rule.
 */
function bashCommandFullyAllowed(cmd: string, allowRules: string[]): boolean {
  const subCmds = splitShellSubcommands(cmd);
  if (subCmds.length === 0) return false;
  return subCmds.every((sub) =>
    allowRules.some((r) => {
      const m = r.trim().match(/^Bash(?:\((.+)\))?$/i);
      if (!m) return false;
      return !m[1] || matchSinglePattern(m[1], sub);
    })
  );
}

export function isDestructiveShellCommand(cmd: string): boolean {
  return /\b(rm\s+-rf|rm\s+-r|del\s+\/s|remove-item\b.*-recurse|format\s+|drop\s+table|git\s+reset\s+--hard|git\s+push\s+--force|sudo\s+)\b/i.test(
    cmd
  );
}

export const READ_ONLY_AGENT_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'WebFetch',
  'TodoWrite',
  'AskUserQuestion',
  'Agent',
]);

export interface EvaluatePermissionInput {
  toolName: string;
  args: Record<string, unknown>;
  mode: PermissionMode;
  allowRules: string[];
  askRules?: string[];
  denyRules: string[];
  sessionAllowedTools?: Set<string>;
}

export interface EvaluatePermissionResult {
  decision: 'allow' | 'ask' | 'deny';
  reason: string;
  matchedRule?: string;
}

export function evaluatePermission(input: EvaluatePermissionInput): EvaluatePermissionResult {
  const {
    toolName,
    args,
    mode,
    allowRules,
    askRules = [],
    denyRules,
    sessionAllowedTools = new Set(),
  } = input;

  // Bypass skips prompts & protected-path restrictions (explicitly confirmed before enabling)
  if (mode === 'bypassPermissions') {
    return { decision: 'allow', reason: 'Allowed by bypassPermissions mode (--dangerously-skip-permissions).' };
  }

  // 1. Deny rules always win
  for (const r of denyRules) {
    if (matchesClaudePermissionRule(r, toolName, args)) {
      return { decision: 'deny', reason: `Denied by rule: ${r}`, matchedRule: r };
    }
  }

  // 2. Plan mode blocks all mutating actions
  if (mode === 'plan' && (toolName === 'Write' || toolName === 'Edit' || toolName === 'Bash')) {
    return {
      decision: 'deny',
      reason: 'Blocked in Plan mode (read-only). Approve the plan to switch modes.',
    };
  }

  // 3. Explicit Ask rules override Allow / acceptEdits / auto
  for (const r of askRules) {
    if (matchesClaudePermissionRule(r, toolName, args)) {
      if (mode === 'dontAsk') {
        return {
          decision: 'deny',
          reason: `Auto-denied in Don't ask mode (matched Ask rule: ${r}).`,
          matchedRule: r,
        };
      }
      return { decision: 'ask', reason: `Matched Ask rule: ${r}`, matchedRule: r };
    }
  }

  // 4. Protected paths (.git, .claude) require prompt unless bypassed
  const targetPath = String(args.path || '');
  if (
    (toolName === 'Write' || toolName === 'Edit') &&
    isProtectedWorkspacePath(targetPath)
  ) {
    if (mode === 'dontAsk') {
      return {
        decision: 'deny',
        reason: `Auto-denied in Don't ask mode: protected path (${targetPath}).`,
      };
    }
    return {
      decision: 'ask',
      reason: `Protected path requires confirmation: ${targetPath}`,
    };
  }

  // 5. Read-only tools inside working dir are allowed
  if (READ_ONLY_AGENT_TOOLS.has(toolName)) {
    return { decision: 'allow', reason: 'Read-only tool' };
  }

  // 6. Explicit Allow rules (strict compound-command check for Bash)
  if (toolName === 'Bash') {
    const cmd = String(args.command || '');
    if (bashCommandFullyAllowed(cmd, allowRules)) {
      return { decision: 'allow', reason: 'Matched Allow rule' };
    }
  } else {
    for (const r of allowRules) {
      if (matchesClaudePermissionRule(r, toolName, args)) {
        return { decision: 'allow', reason: `Matched Allow rule: ${r}`, matchedRule: r };
      }
    }
  }

  // 7. Session-level approvals (destructive shell still prompts unless bypassed)
  if (sessionAllowedTools.has(toolName)) {
    if (toolName === 'Bash' && isDestructiveShellCommand(String(args.command || ''))) {
      return mode === 'dontAsk'
        ? { decision: 'deny', reason: "Auto-denied destructive command in Don't ask mode." }
        : { decision: 'ask', reason: 'Destructive shell command requires confirmation.' };
    }
    return { decision: 'allow', reason: `Allowed for session (${toolName})` };
  }

  // 8. Mode-specific fallback
  if (mode === 'acceptEdits') {
    if (toolName === 'Write' || toolName === 'Edit') {
      return { decision: 'allow', reason: 'Auto-approved by Accept edits mode.' };
    }
    return { decision: 'ask', reason: 'Shell commands require approval in Accept edits mode.' };
  }

  if (mode === 'auto') {
    if (toolName === 'Bash' && isDestructiveShellCommand(String(args.command || ''))) {
      return { decision: 'ask', reason: 'Auto classifier flagged destructive command.' };
    }
    return { decision: 'allow', reason: 'Auto mode approved.' };
  }

  if (mode === 'dontAsk') {
    return {
      decision: 'deny',
      reason: `Auto-denied in Don't ask mode (no matching Allow rule for ${toolName}).`,
    };
  }

  return { decision: 'ask', reason: 'Manual mode requires approval.' };
}

export function suggestRuleForToolCall(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'Bash') {
    const cmd = String(args.command || '').trim();
    const first = splitShellSubcommands(cmd)[0] || cmd;
    const tokens = first.split(/\s+/).filter(Boolean);
    if (tokens.length >= 2) return `Bash(${tokens[0]} ${tokens[1]} *)`;
    if (tokens.length === 1) return `Bash(${tokens[0]} *)`;
    return 'Bash';
  }
  return toolName;
}

export interface ClaudeCliArgsInput {
  permissionMode: PermissionMode;
  addDirs?: string[];
  allowedTools?: string[];
  disallowedTools?: string[];
  model?: string;
  effort?: string;
  continueSession?: boolean;
  resumeSessionId?: string;
  permissionPromptsNone?: boolean;
}

export function buildClaudeCliArgs(input: ClaudeCliArgsInput): string[] {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
  args.push('--permission-mode', input.permissionMode);

  for (const dir of input.addDirs || []) {
    const clean = dir.trim();
    if (clean) args.push('--add-dir', clean);
  }
  if (input.allowedTools && input.allowedTools.length > 0) {
    const clean = input.allowedTools.map((x) => x.trim()).filter(Boolean);
    if (clean.length > 0) args.push('--allowedTools', clean.join(','));
  }
  if (input.disallowedTools && input.disallowedTools.length > 0) {
    const clean = input.disallowedTools.map((x) => x.trim()).filter(Boolean);
    if (clean.length > 0) args.push('--disallowedTools', clean.join(','));
  }
  if (
    input.model &&
    input.model.trim() &&
    input.model !== 'auto' &&
    input.model !== 'claude-cli' &&
    input.model !== 'claude-free-web'
  ) {
    args.push('--model', input.model.trim());
  }
  if (input.effort && ['low', 'medium', 'high', 'max'].includes(input.effort)) {
    args.push('--effort', input.effort);
  }
  if (input.resumeSessionId && input.resumeSessionId.trim()) {
    args.push('--resume', input.resumeSessionId.trim());
  } else if (input.continueSession) {
    args.push('--continue');
  }
  if (input.permissionPromptsNone) {
    args.push('--permission-prompts', 'none');
  }
  return args;
}

export interface ParsedPermissionDenial {
  toolName: string;
  suggestedRule: string;
  reason?: string;
  rawInput?: Record<string, unknown>;
}

/**
 * Parse permission_denied events and result.permission_denials arrays emitted by `claude -p --output-format stream-json`.
 */
export function parsePermissionDenialsFromCliEvent(ev: unknown): ParsedPermissionDenial[] {
  if (!ev || typeof ev !== 'object') return [];
  const obj = ev as Record<string, unknown>;
  const out: ParsedPermissionDenial[] = [];

  if (obj.type === 'permission_denied') {
    const toolName = String(obj.tool_name || obj.tool || 'Bash');
    const rawInput =
      obj.tool_input && typeof obj.tool_input === 'object'
        ? (obj.tool_input as Record<string, unknown>)
        : {};
    out.push({
      toolName,
      suggestedRule: suggestRuleForToolCall(toolName, rawInput),
      reason: typeof obj.reason === 'string' ? obj.reason : undefined,
      rawInput,
    });
  }

  if (Array.isArray(obj.permission_denials)) {
    for (const item of obj.permission_denials) {
      if (!item || typeof item !== 'object') continue;
      const d = item as Record<string, unknown>;
      const toolName = String(d.tool_name || d.tool || 'Bash');
      const rawInput =
        d.tool_input && typeof d.tool_input === 'object'
          ? (d.tool_input as Record<string, unknown>)
          : {};
      out.push({
        toolName,
        suggestedRule: suggestRuleForToolCall(toolName, rawInput),
        reason: typeof d.reason === 'string' ? d.reason : typeof d.message === 'string' ? d.message : undefined,
        rawInput,
      });
    }
  }

  return out;
}

export function redactSecretsInSettingsJson(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    const redactObj = (val: unknown): unknown => {
      if (Array.isArray(val)) return val.map(redactObj);
      if (!val || typeof val !== 'object') return val;
      const next: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (/(token|key|secret|password|auth)/i.test(k) && typeof v === 'string' && v.length > 0) {
          next[k] = '•••• (redacted)';
        } else {
          next[k] = redactObj(v);
        }
      }
      return next;
    };
    return JSON.stringify(redactObj(parsed), null, 2);
  } catch {
    return rawJson;
  }
}

// =====================================================================
// Unified Extension Permission Guard (Skills, Agents, MCP, Hooks, Commands)
// =====================================================================

export type ExtensionPermissionProfile =
  | 'ask'
  | 'controlled_auto'
  | 'trusted_workspace';

export const EXTENSION_PERMISSION_PROFILES: Record<
  ExtensionPermissionProfile,
  { id: ExtensionPermissionProfile; label: string; mapsToMode: PermissionMode; description: string }
> = {
  ask: {
    id: 'ask',
    label: 'Ask Before Actions',
    mapsToMode: 'default',
    description: 'Prompts before mutating files, running commands, or invoking untrusted extension actions.',
  },
  controlled_auto: {
    id: 'controlled_auto',
    label: 'Controlled Automatic Editing',
    mapsToMode: 'acceptEdits',
    description: 'Allows routine file edits inside approved roots while still guarding shell commands and external tools.',
  },
  trusted_workspace: {
    id: 'trusted_workspace',
    label: 'Trusted Workspace',
    mapsToMode: 'bypassPermissions',
    description: 'Low-friction execution inside explicitly approved roots only. Still blocks secret leaks and unapproved root escapes.',
  },
};

export function mapModeToExtensionProfile(mode: PermissionMode): ExtensionPermissionProfile {
  if (mode === 'bypassPermissions') return 'trusted_workspace';
  if (mode === 'acceptEdits' || mode === 'auto' || mode === 'dontAsk') return 'controlled_auto';
  return 'ask';
}

export interface ExtensionActionEvalInput {
  subsystem: 'skill' | 'agent' | 'command' | 'hook' | 'mcp' | 'plugin' | 'local-exec';
  actionName: string;
  mode: PermissionMode;
  trusted?: boolean;
  enabled?: boolean;
  outsideApprovedRoot?: boolean;
  attemptsSecretRead?: boolean;
  allowRules?: string[];
  askRules?: string[];
  denyRules?: string[];
  args?: Record<string, unknown>;
}

/**
 * Shared guard for all extension subsystems.
 * Enforces approved roots, secret protection, explicit trust on MCP/plugins,
 * and prevents silent privilege escalation even in Trusted Workspace mode.
 */
export function evaluateExtensionAction(
  input: ExtensionActionEvalInput
): { decision: 'allow' | 'ask' | 'deny'; reason: string } {
  if (input.enabled === false) {
    return { decision: 'deny', reason: `${input.subsystem} "${input.actionName}" is disabled.` };
  }
  if (input.outsideApprovedRoot) {
    return {
      decision: 'deny',
      reason: `Blocked: "${input.actionName}" targets a path outside approved Companion Bridge roots.`,
    };
  }
  if (input.attemptsSecretRead) {
    return {
      decision: 'deny',
      reason: `Blocked: "${input.actionName}" attempted to access sensitive secret material.`,
    };
  }
  if (input.subsystem === 'mcp' && input.trusted !== true) {
    return {
      decision: 'deny',
      reason: `MCP server "${input.actionName}" requires explicit Trust approval before connecting or executing tools.`,
    };
  }
  if (input.subsystem === 'plugin' && input.trusted !== true) {
    return {
      decision: 'deny',
      reason: `Plugin "${input.actionName}" requires explicit Trust approval before activation or execution.`,
    };
  }
  if (input.subsystem === 'skill' && /^ActivateSkill$/i.test(input.actionName)) {
    return { decision: 'allow', reason: 'Loading skill instructions is read-only inside approved sources.' };
  }
  if (input.subsystem === 'skill' && /^ReadSkillResource$/i.test(input.actionName)) {
    return { decision: 'allow', reason: 'Reading skill companion resource inside approved skill directory.' };
  }

  // Delegate command/tool evaluation to the canonical 6-mode evaluator
  if (input.args) {
    const toolName =
      input.subsystem === 'local-exec' || input.subsystem === 'hook'
        ? 'Bash'
        : input.actionName;
    const base = evaluatePermission({
      toolName,
      args: input.args,
      mode: input.mode,
      allowRules: input.allowRules || [],
      askRules: input.askRules || [],
      denyRules: input.denyRules || [],
      sessionAllowedTools: new Set(),
    });
    return { decision: base.decision, reason: base.reason };
  }

  if (input.mode === 'bypassPermissions') {
    return { decision: 'allow', reason: 'Allowed under Trusted Workspace mode within approved roots.' };
  }
  if (input.mode === 'plan') {
    if (input.subsystem === 'agent') {
      return {
        decision: 'allow',
        reason: `Read-only agent "${input.actionName}" allowed in plan mode; inner write/edit/shell tools remain blocked.`,
      };
    }
    return { decision: 'deny', reason: `Plan mode blocks ${input.subsystem} execution ("${input.actionName}").` };
  }
  return { decision: 'ask', reason: `Confirm ${input.subsystem} action "${input.actionName}".` };
}

