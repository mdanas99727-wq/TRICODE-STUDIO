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
    description: 'Conservative auto-approval for known-safe read-only/test commands only. Ambiguous syntax, unknown commands, and external WebFetch still prompt.',
    cliFlag: '--permission-mode auto',
    tone: 'amber',
    risky: true,
    note: 'Conservative allowlist only; never falls back to bypassPermissions.',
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
    label: 'Bypass permissions (HIGH RISK)',
    shortLabel: 'BYPASS',
    description: 'HIGH RISK — equivalent to --dangerously-skip-permissions. Skips prompts including protected paths (.git, .claude) and external fetches.',
    cliFlag: '--permission-mode bypassPermissions',
    tone: 'red',
    risky: true,
    note: 'HIGH RISK: Use ONLY on backed-up or isolated folders/containers. Never use as a fallback for Auto mode.',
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
 * Strictly parses an external http/https URL for WebFetch domain-level approval.
 * Rejects malformed URLs, non-http(s) schemes, and embedded credentials.
 */
export function extractStrictExternalHostname(rawUrl: string): string | null {
  const s = String(rawUrl || '').trim();
  if (!s || /[\r\n\0\s]/.test(s)) return null;
  let parsed: URL;
  try {
    parsed = new URL(s);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname || parsed.username || parsed.password) return null;
  return parsed.hostname.toLowerCase().replace(/\.$/, '');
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
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        cur += command[++i];
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) {
      cur += ch + command[++i];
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

export interface ShellSafetyAnalysis {
  safe: boolean;
  reason?: string;
  subcommands: string[];
}

const UNSAFE_SUBCOMMAND_RE =
  /\b(?:eval|exec|source|sudo|su|doas|curl|wget|nc|ncat|netcat|socat|ssh|scp|sftp|rsync|chmod|chown|chgrp|mkfs|dd|mount|umount|killall|pkill|shutdown|reboot|crontab|systemctl|service|invoke-expression|iex|invoke-webrequest|iwr|invoke-restmethod|irm|start-process|saps|set-content|add-content|out-file|remove-item|ri|new-item|copy-item|move-item|stop-process|spps|clear-content|reg\s+add|reg\s+delete|certutil|bitsadmin)\b/i;

const INLINE_INTERPRETER_RE =
  /(?:^|\s)(?:python3?|py|node|deno|bun|ruby|perl|php|pwsh|powershell|bash|sh|zsh|dash|fish|cmd(?:\.exe)?)\s+(?:-[a-z]*[ce]|\/[ck]|--eval|-command|-encodedcommand|-enc)\b/i;

/**
 * Conservative fail-closed analyzer for POSIX shell and PowerShell commands.
 * Any syntax that cannot be safely understood (substitutions, redirections,
 * unclosed quotes, newlines, backgrounding, subshells, PowerShell call/backtick
 * escapes, or inline code execution flags) is marked unsafe and MUST prompt.
 */
export function analyzeShellCommandSafety(command: string): ShellSafetyAnalysis {
  const raw = String(command ?? '');
  if (!raw.trim()) {
    return { safe: false, reason: 'Empty shell command.', subcommands: [] };
  }
  if (/[\0\r\n]/.test(raw)) {
    return { safe: false, reason: 'Multi-line or control characters in shell command require approval.', subcommands: [] };
  }
  if (raw.length > 1000) {
    return { safe: false, reason: 'Long shell command requires manual review.', subcommands: [] };
  }

  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1] || '';

    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }

    if (quote === '"') {
      // Inside double quotes, POSIX/PowerShell still expand $(...), `...`, and backticks
      if (ch === '$' && next === '(') {
        return { safe: false, reason: 'Command substitution $() inside quotes requires approval.', subcommands: [] };
      }
      if (ch === '`') {
        return { safe: false, reason: 'Backtick command substitution or PowerShell escape requires approval.', subcommands: [] };
      }
      if (ch === '\\') {
        if (i + 1 >= raw.length) {
          return { safe: false, reason: 'Trailing escape character requires approval.', subcommands: [] };
        }
        i++;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }

    // Outside quotes
    if (ch === "'") {
      quote = "'";
      continue;
    }
    if (ch === '"') {
      quote = '"';
      continue;
    }
    if (ch === '\\') {
      return { safe: false, reason: 'Unquoted escape sequence requires manual review.', subcommands: [] };
    }
    if (ch === '`') {
      return { safe: false, reason: 'Backtick command substitution or PowerShell escape requires approval.', subcommands: [] };
    }
    if (ch === '$' && (next === '(' || next === '{')) {
      return { safe: false, reason: 'Shell substitution or variable expansion requires approval.', subcommands: [] };
    }
    if (ch === '@' && (next === '(' || next === '{')) {
      return { safe: false, reason: 'PowerShell subexpression/splatting syntax requires approval.', subcommands: [] };
    }
    if ((ch === '<' || ch === '>') && next === '(') {
      return { safe: false, reason: 'Process substitution requires approval.', subcommands: [] };
    }
    if (ch === '>' || ch === '<') {
      return { safe: false, reason: 'Shell redirection operator requires approval.', subcommands: [] };
    }
    if (ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      return { safe: false, reason: 'Subshell or script-block grouping requires approval.', subcommands: [] };
    }
    if (ch === '&') {
      if (next === '&') {
        i++;
        continue;
      }
      return { safe: false, reason: 'Background execution or PowerShell call operator (&) requires approval.', subcommands: [] };
    }
    if (ch === '|' && next === '|') {
      i++;
      continue;
    }
    if (ch === '|' && next === '&') {
      return { safe: false, reason: 'Pipe-stderr operator (|&) requires approval.', subcommands: [] };
    }
  }

  if (quote !== null) {
    return { safe: false, reason: 'Unclosed quote in shell command requires approval.', subcommands: [] };
  }

  const subcommands = splitShellSubcommands(raw);
  if (subcommands.length === 0) {
    return { safe: false, reason: 'Could not safely parse shell subcommands.', subcommands: [] };
  }

  for (const sub of subcommands) {
    if (/^\.\s+/.test(sub)) {
      return { safe: false, reason: 'Shell dot-sourcing requires approval.', subcommands };
    }
    if (INLINE_INTERPRETER_RE.test(sub)) {
      return { safe: false, reason: 'Inline interpreter execution flag requires approval.', subcommands };
    }
    if (UNSAFE_SUBCOMMAND_RE.test(sub)) {
      return { safe: false, reason: `Potentially risky command requires approval: ${sub.split(/\s+/)[0]}`, subcommands };
    }
  }

  return { safe: true, subcommands };
}

// Conservative allowlist for Auto mode (read-only inspection, version checks, standard tests/builds)
const SAFE_AUTO_SUBCOMMAND_PATTERNS: RegExp[] = [
  /^git\s+(?:status|diff|log|show|branch|tag|rev-parse|remote\s+-v|ls-files)(?:\s+[^;|&<>`$()]*)?$/i,
  /^(?:ls|dir|pwd|whoami|date|uname|get-location|get-date|get-childitem)(?:\s+[^;|&<>`$()]*)?$/i,
  /^(?:cat|type|head|tail|wc|echo|write-output|get-content)(?:\s+[^;|&<>`$()]*)?$/i,
  /^(?:grep|rg|findstr|select-string|which|where(?:\.exe)?)(?:\s+[^;|&<>`$()]*)?$/i,
  /^(?:node|npm|npx|pnpm|yarn|python3?|pip3?|go|cargo|rustc|git)\s+(?:-v|--version|version)$/i,
  /^(?:npm|pnpm|yarn)\s+(?:test|run\s+(?:test|lint|build|typecheck|check))(?:\s+[^;|&<>`$()]*)?$/i,
  /^npx\s+tsc\s+--noemit(?:\s+[^;|&<>`$()]*)?$/i,
  /^(?:pytest|go\s+test|go\s+vet|cargo\s+test|cargo\s+check)(?:\s+[^;|&<>`$()]*)?$/i,
];

function isSubcommandInConservativeAutoAllowlist(sub: string): boolean {
  const clean = sub.trim();
  if (!clean) return false;
  if (isDestructiveShellCommand(clean)) return false;
  return SAFE_AUTO_SUBCOMMAND_PATTERNS.some((rx) => rx.test(clean));
}

function matchSinglePattern(pattern: string, subject: string): boolean {
  const p = pattern.trim();
  const s = subject.trim();
  if (!p) return true;
  // Claude Code syntax: trailing " *" or ":*" matches the command alone OR with arguments
  if (p.endsWith(' *') || p.endsWith(':*')) {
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
    // Used by Deny/Ask rules: match if full command OR any subcommand matches.
    return matchSinglePattern(argPattern, rawCmd) || subCmds.some((sub) => matchSinglePattern(argPattern, sub));
  }

  if (toolName.toLowerCase() === 'webfetch') {
    const rawUrl = String(args.url ?? '').trim();
    const host = extractStrictExternalHostname(rawUrl);
    if (!host) return false;
    return matchSinglePattern(argPattern, host) || matchSinglePattern(argPattern, rawUrl);
  }

  const subject = String(args.path ?? args.pattern ?? args.url ?? '');
  return matchSinglePattern(argPattern, subject);
}

/**
 * For Allow rules on compound Bash commands (`a && b`), syntax MUST be safe/understood
 * AND EVERY individual subcommand must match at least one explicit Bash allow rule.
 */
function bashCommandFullyAllowed(cmd: string, allowRules: string[]): boolean {
  const analysis = analyzeShellCommandSafety(cmd);
  if (!analysis.safe) return false;
  const subCmds = analysis.subcommands;
  if (subCmds.length === 0) return false;
  return subCmds.every((sub) =>
    allowRules.some((r) => {
      const m = r.trim().match(/^Bash(?:\((.+)\))?$/i);
      if (!m) return false;
      if (!m[1]) return true;
      return matchSinglePattern(m[1], sub);
    })
  );
}

export function isDestructiveShellCommand(cmd: string): boolean {
  return /\b(rm\s+-[a-z]*r|del\s+\/s|rmdir\s+\/s|remove-item\b.*-recurse|format\s+|drop\s+table|git\s+reset\s+--hard|git\s+push\s+(?:--force|-f)\b|git\s+clean\s+-[a-z]*f|sudo\s+|invoke-expression\b|iex\b|curl\b.*\|\s*(?:sh|bash)|wget\b.*\|\s*(?:sh|bash))\b/i.test(
    cmd
  );
}

// WebFetch is intentionally EXCLUDED from unconditional read-only approval (SEC-001).
export const READ_ONLY_AGENT_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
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
  sessionAllowedDomains?: Set<string>;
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
    sessionAllowedDomains = new Set(),
  } = input;

  // 1. Deny rules always win (even in bypassPermissions mode)
  for (const r of denyRules) {
    if (matchesClaudePermissionRule(r, toolName, args)) {
      return { decision: 'deny', reason: `Denied by rule: ${r}`, matchedRule: r };
    }
  }

  // Bypass skips prompts & protected-path restrictions (explicitly confirmed high-risk mode)
  if (mode === 'bypassPermissions') {
    return { decision: 'allow', reason: 'Allowed by bypassPermissions mode (--dangerously-skip-permissions, HIGH RISK).' };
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

  // 4. WebFetch requires strict URL validation and domain-scoped approval (never silently approved, even in Plan or Auto mode)
  if (toolName === 'WebFetch') {
    const rawUrl = String(args.url || '');
    const host = extractStrictExternalHostname(rawUrl);
    if (!host) {
      return {
        decision: 'deny',
        reason: 'Blocked WebFetch: invalid, malformed, or disallowed URL (must be http/https without embedded credentials).',
      };
    }
    // Check explicit domain-scoped Allow rules (bare "WebFetch" without domain only applies if explicitly allowed outside Plan)
    for (const r of allowRules) {
      if (matchesClaudePermissionRule(r, 'WebFetch', args)) {
        if (mode === 'plan' && !/\(/.test(r)) continue;
        return { decision: 'allow', reason: `Matched WebFetch Allow rule: ${r}`, matchedRule: r };
      }
    }
    if (sessionAllowedDomains.has(host)) {
      return { decision: 'allow', reason: `Allowed external domain for this session: ${host}` };
    }
    if (mode === 'dontAsk') {
      return {
        decision: 'deny',
        reason: `Auto-denied in Don't ask mode: external domain "${host}" is not approved.`,
      };
    }
    return {
      decision: 'ask',
      reason:
        mode === 'plan'
          ? `Plan mode does not silently approve external WebFetch. Approve domain "${host}"?`
          : `External WebFetch to new domain "${host}" requires approval.`,
    };
  }

  // 5. Protected paths (.git, .claude) require prompt unless bypassed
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

  // 6. Read-only tools inside working dir are allowed (WebFetch excluded above)
  if (READ_ONLY_AGENT_TOOLS.has(toolName)) {
    return { decision: 'allow', reason: 'Read-only tool' };
  }

  // 7. Explicit Allow rules (fail-closed compound & metacharacter check for Bash)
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

  // 8. Session-level approvals (unsafe/destructive shell still prompts unless bypassed)
  if (sessionAllowedTools.has(toolName)) {
    if (toolName === 'Bash') {
      const cmd = String(args.command || '');
      const safety = analyzeShellCommandSafety(cmd);
      if (!safety.safe || isDestructiveShellCommand(cmd)) {
        return mode === 'dontAsk'
          ? { decision: 'deny', reason: "Auto-denied unsafe/destructive command in Don't ask mode." }
          : { decision: 'ask', reason: safety.reason || 'Destructive shell command requires confirmation.' };
      }
    }
    return { decision: 'allow', reason: `Allowed for session (${toolName})` };
  }

  // 9. Mode-specific fallback (never silently downgrades to bypassPermissions)
  if (mode === 'acceptEdits') {
    if (toolName === 'Write' || toolName === 'Edit') {
      return { decision: 'allow', reason: 'Auto-approved by Accept edits mode.' };
    }
    return { decision: 'ask', reason: 'Shell commands require approval in Accept edits mode.' };
  }

  if (mode === 'auto') {
    if (toolName === 'Write' || toolName === 'Edit') {
      return { decision: 'allow', reason: 'Auto mode approved workspace edit.' };
    }
    if (toolName === 'Bash') {
      const cmd = String(args.command || '');
      const safety = analyzeShellCommandSafety(cmd);
      if (!safety.safe) {
        return { decision: 'ask', reason: safety.reason || 'Ambiguous or risky shell syntax requires approval.' };
      }
      if (safety.subcommands.every((sub) => isSubcommandInConservativeAutoAllowlist(sub))) {
        return { decision: 'allow', reason: 'Auto mode approved known-safe command.' };
      }
      return { decision: 'ask', reason: 'Unknown command requires approval in Auto mode.' };
    }
    return { decision: 'ask', reason: `Tool "${toolName}" requires approval in Auto mode.` };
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
  if (toolName === 'WebFetch') {
    const host = extractStrictExternalHostname(String(args.url || ''));
    return host ? `WebFetch(${host})` : 'WebFetch';
  }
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

