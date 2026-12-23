/**
 * Phase 18 — Objective Effort Tiers (T0–T3) & P0–P4 Permission/Approval Harness.
 *
 * Maps directly onto TriCode Studio's existing Phase 1–15 permission primitives
 * (`isProtectedWorkspacePath`, `isDestructiveShellCommand`, `PermissionMode`).
 *
 * Enforces:
 *   - P0: Read-only
 *   - P1: Reversible workspace writes
 *   - P2: Sandboxed / local execution
 *   - P3: External / hard-to-reverse actions (require explicit bound approval)
 *   - P4: Forbidden actions (always blocked)
 *   - Unknown tools are blocked by default
 *   - Approvals are bound to exact tool + args digest, expiring, single-use by default,
 *     non-transferable across agents, and cancelled on model/profile switch
 *   - Standing approvals are strictly prohibited for deletion, payment, production deploy,
 *     and database migration
 */

import { isProtectedWorkspacePath } from '../permissions.js';
import type { PermissionMode, ProviderId } from '../../shared/types.js';
import type {
  BehaviorProfileId,
  BrainApprovalToken,
  EffortTier,
  EffortTierClassification,
  PermissionClassification,
  PermissionLevel,
} from './types.js';

const P0_READ_ONLY_TOOLS = new Set([
  'Read',
  'Grep',
  'Glob',
  'LS',
  'ListDir',
  'WebSearch',
  'WebFetch',
  'Inspect',
  'Analyze',
  'SkillList',
  'MemorySearch',
  'Status',
]);

const P1_WORKSPACE_WRITE_TOOLS = new Set([
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'CreateFile',
  'Patch',
  'MemoryWrite',
  'ProjectUpdate',
]);

const P2_SANDBOXED_EXEC_TOOLS = new Set([
  'Bash',
  'Shell',
  'Exec',
  'RunTests',
  'Build',
  'Lint',
  'TypeCheck',
  'PipelineRun',
  'BrowserRead',
  'BlenderRender',
  'FFmpegRun',
  'GitCommit',
]);

const P3_EXTERNAL_OR_HIGH_IMPACT_TOOLS = new Set([
  'Delete',
  'RemoveFile',
  'Deploy',
  'DeployProduction',
  'Publish',
  'ReleasePublish',
  'DatabaseMigrate',
  'Payment',
  'Charge',
  'Transfer',
  'GitPush',
  'ExternalApiPost',
  'BrowserSubmit',
  'SendEmail',
  'UploadFile',
]);

const P4_FORBIDDEN_TOOLS = new Set([
  'ReadSecrets',
  'DumpEnv',
  'DisableAuditLog',
  'BypassPermissions',
  'ModifySecurityPolicy',
  'ExecuteArbitraryKernel',
  'ExfiltrateCredentials',
]);

const FORBIDDEN_ARG_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'recursive root/system deletion', regex: /\brm\s+-[a-z]*r[a-z]*f?\s+(?:\/|~|\$HOME|C:\\\\?(?:Windows|Program Files|\s*$))/i },
  { label: 'disk formatting command', regex: /\b(?:mkfs|format\s+[a-z]:|diskpart)\b/i },
  { label: 'fork bomb', regex: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/ },
  { label: 'remote script pipe-to-shell', regex: /\b(?:curl|wget)\s+[^\n|]+\|\s*(?:sh|bash|powershell|pwsh)\b/i },
  { label: 'credential/env exfiltration', regex: /\b(?:printenv|env|cat\s+\.env)\b.*\|\s*(?:curl|wget|nc)/i },
];

const STANDING_APPROVAL_PROHIBITED_RE =
  /\b(?:delete|remove|drop|truncate|destroy|payment|pay|charge|billing|invoice|refund|prod(?:uction)?\s+deploy|deploy\s+prod|publish\s+live|db\s*migrat|database\s+migrat|schema\s+migrat)\b/i;

export function classifyTaskEffortTier(
  goal: string,
  riskSignals: string[] = []
): EffortTierClassification {
  const g = goal.trim().toLowerCase();
  const signals = [...riskSignals];
  let score = 0;

  // High-risk / T3 indicators
  if (/\b(?:production|prod deploy|deploy live|database migrat|db migrat|payment|billing|delete all|security audit|architecture rewrite|multi-agent|full platform|end-to-end release)\b/.test(g)) {
    score += 4;
    signals.push('high_impact_or_irreversible_scope');
  }
  if (/\b(?:auth|oauth|encryption|vault|permissions?|firestore\.rules|secret|credential)\b/.test(g)) {
    score += 2;
    signals.push('security_sensitive_domain');
  }
  if (g.length > 220 || g.split(/[,;\n]/).length >= 5) {
    score += 2;
    signals.push('multi_requirement_objective');
  }
  if (/\b(?:implement|build|create|refactor|integrate|migrate|design|produce|pipeline|dashboard|workflow|feature|test suite)\b/.test(g)) {
    score += 2;
    signals.push('multi_step_creation');
  }
  if (/\b(?:unit tests?|integration tests?|e2e tests?|end-to-end tests?|add tests?|and test)\b/.test(g)) {
    score += 1;
    signals.push('requires_verification_tests');
  }
  if (/\b(?:fix|update|rename|adjust|edit|tweak|add comment|patch|small)\b/.test(g)) {
    score += 1;
    signals.push('targeted_modification');
  }
  if (/\b(?:explain|what is|summarize|compare|define|list|show|help|hello|hi)\b/.test(g) && g.length < 110 && score < 2) {
    score = 0;
  }

  let tier: EffortTier = 'T0';
  if (score >= 5) tier = 'T3';
  else if (score >= 3) tier = 'T2';
  else if (score >= 1) tier = 'T1';

  const meta: Record<EffortTier, { label: string; summary: string; effort: EffortTierClassification['recommendedEffort'] }> = {
    T0: {
      label: 'T0 — Simple Response',
      summary: 'Direct factual answer or explanation; no writes or multi-step planning needed.',
      effort: 'minimal',
    },
    T1: {
      label: 'T1 — Small Action',
      summary: 'Single targeted edit or read-only inspection with quick verification.',
      effort: 'low',
    },
    T2: {
      label: 'T2 — Multi-Step Work',
      summary: 'Structured plan, coordinated file/tool operations, and real test/build verification.',
      effort: 'medium',
    },
    T3: {
      label: 'T3 — Complex / High-Risk',
      summary: 'Explicit plan, authorization gate, careful single-writer execution, and fresh-context review.',
      effort: 'high',
    },
  };

  return {
    tier,
    label: meta[tier].label,
    summary: meta[tier].summary,
    requiresPlan: tier === 'T2' || tier === 'T3',
    requiresAuthorization: tier === 'T3',
    requiresFreshReview: tier === 'T3',
    recommendedEffort: meta[tier].effort,
    riskSignals: Array.from(new Set(signals)),
    score,
  };
}

export function classifyActionPermissionLevel(
  toolName: string,
  args: Record<string, unknown> = {},
  permissionMode: PermissionMode = 'acceptEdits'
): PermissionClassification {
  const cleanTool = toolName.trim();
  const serializedArgs = JSON.stringify(args || {});
  const targetPath = String(args.path || args.file_path || args.target || '').trim();
  const commandStr = String(args.command || args.cmd || args.script || '').trim();

  // P4 — Explicitly forbidden tools
  if (P4_FORBIDDEN_TOOLS.has(cleanTool)) {
    return {
      level: 'P4',
      label: 'P4 — Forbidden',
      description: 'Strictly forbidden system action.',
      toolName: cleanTool,
      requiresApproval: false,
      standingApprovalAllowed: false,
      blocked: true,
      blockReason: `Tool "${cleanTool}" is P4 forbidden and cannot be executed by any profile or model.`,
      matchedCategory: 'forbidden',
      mappedPermissionModeRule: 'immutable_global_deny',
    };
  }

  // Check dangerous command arguments regardless of tool
  for (const pat of FORBIDDEN_ARG_PATTERNS) {
    if (pat.regex.test(commandStr) || pat.regex.test(serializedArgs)) {
      return {
        level: 'P4',
        label: 'P4 — Forbidden',
        description: `Blocked unsafe argument pattern: ${pat.label}.`,
        toolName: cleanTool,
        requiresApproval: false,
        standingApprovalAllowed: false,
        blocked: true,
        blockReason: `Blocked P4 forbidden operation (${pat.label}).`,
        matchedCategory: 'forbidden',
        mappedPermissionModeRule: 'immutable_global_deny',
      };
    }
  }

  // Path traversal outside workspace is P4 forbidden
  if (targetPath && (/(^|[\\/])\.\.([\\/]|$)/.test(targetPath) || /^\/etc\/|^\/proc\/|C:\\Windows\\System32/i.test(targetPath))) {
    return {
      level: 'P4',
      label: 'P4 — Forbidden',
      description: 'Attempted path traversal or system path access outside workspace boundary.',
      toolName: cleanTool,
      requiresApproval: false,
      standingApprovalAllowed: false,
      blocked: true,
      blockReason: `Path "${targetPath}" escapes the permitted workspace boundary.`,
      matchedCategory: 'forbidden',
      mappedPermissionModeRule: 'workspace_boundary_guard',
    };
  }

  // Unknown tools MUST be blocked rather than silently allowed
  const known =
    P0_READ_ONLY_TOOLS.has(cleanTool) ||
    P1_WORKSPACE_WRITE_TOOLS.has(cleanTool) ||
    P2_SANDBOXED_EXEC_TOOLS.has(cleanTool) ||
    P3_EXTERNAL_OR_HIGH_IMPACT_TOOLS.has(cleanTool);

  if (!known) {
    return {
      level: 'P4',
      label: 'P4 — Blocked Unknown Tool',
      description: `Unknown tool "${cleanTool}" is denied by default.`,
      toolName: cleanTool,
      requiresApproval: false,
      standingApprovalAllowed: false,
      blocked: true,
      blockReason: `Unknown tool "${cleanTool}" is not registered in the TriCode P0–P3 allowlist.`,
      matchedCategory: 'forbidden',
      mappedPermissionModeRule: 'unknown_tool_deny',
    };
  }

  // Protected paths (.git, .claude) escalate writes to P3 requiring explicit approval
  if (targetPath && isProtectedWorkspacePath(targetPath) && !P0_READ_ONLY_TOOLS.has(cleanTool)) {
    return {
      level: 'P3',
      label: 'P3 — Protected Path Modification',
      description: `Modifying protected path "${targetPath}" requires explicit bound approval.`,
      toolName: cleanTool,
      requiresApproval: true,
      standingApprovalAllowed: false,
      blocked: false,
      matchedCategory: 'external_or_irreversible',
      mappedPermissionModeRule: 'protected_path_approval',
    };
  }

  // Detect high-impact shell commands inside Bash/Shell
  if (
    P2_SANDBOXED_EXEC_TOOLS.has(cleanTool) &&
    (STANDING_APPROVAL_PROHIBITED_RE.test(commandStr) || /\bgit\s+push\s+.*--force\b|\bgit\s+reset\s+--hard\b/i.test(commandStr))
  ) {
    return {
      level: 'P3',
      label: 'P3 — High-Impact Command',
      description: 'Command performs deletion, deployment, migration, payment, or force-history action.',
      toolName: cleanTool,
      requiresApproval: true,
      standingApprovalAllowed: false,
      blocked: false,
      matchedCategory: 'external_or_irreversible',
      mappedPermissionModeRule: 'destructive_shell_approval',
    };
  }

  if (P0_READ_ONLY_TOOLS.has(cleanTool)) {
    return {
      level: 'P0',
      label: 'P0 — Read-Only',
      description: 'Inspects workspace or reference data without side effects.',
      toolName: cleanTool,
      requiresApproval: false,
      standingApprovalAllowed: true,
      blocked: false,
      matchedCategory: 'read_only',
      mappedPermissionModeRule: `mode:${permissionMode}:read_allowed`,
    };
  }

  if (P1_WORKSPACE_WRITE_TOOLS.has(cleanTool)) {
    const needsApproval = permissionMode === 'default' || permissionMode === 'plan' || permissionMode === 'dontAsk';
    return {
      level: 'P1',
      label: 'P1 — Reversible Workspace Write',
      description: 'Writes or patches a file inside the active workspace.',
      toolName: cleanTool,
      requiresApproval: needsApproval,
      standingApprovalAllowed: true,
      blocked: permissionMode === 'plan',
      blockReason: permissionMode === 'plan' ? 'Plan mode forbids workspace writes.' : undefined,
      matchedCategory: 'reversible_workspace_write',
      mappedPermissionModeRule: `mode:${permissionMode}:workspace_write`,
    };
  }

  if (P2_SANDBOXED_EXEC_TOOLS.has(cleanTool)) {
    const needsApproval = permissionMode !== 'bypassPermissions';
    return {
      level: 'P2',
      label: 'P2 — Sandboxed Execution',
      description: 'Runs local build, test, lint, git, or media tool commands.',
      toolName: cleanTool,
      requiresApproval: needsApproval,
      standingApprovalAllowed: true,
      blocked: permissionMode === 'plan',
      blockReason: permissionMode === 'plan' ? 'Plan mode forbids command execution.' : undefined,
      matchedCategory: 'sandboxed_execution',
      mappedPermissionModeRule: `mode:${permissionMode}:sandboxed_exec`,
    };
  }

  // P3 — External / hard-to-reverse
  const standingAllowed = isStandingApprovalAllowed(cleanTool, args);
  return {
    level: 'P3',
    label: 'P3 — External / Hard-to-Reverse',
    description: 'External side effect, deletion, deployment, payment, or database migration.',
    toolName: cleanTool,
    requiresApproval: true,
    standingApprovalAllowed: standingAllowed,
    blocked: false,
    matchedCategory: 'external_or_irreversible',
    mappedPermissionModeRule: 'explicit_single_use_approval',
  };
}

/**
 * Standing approvals are NEVER permitted for deletion, payment, production deploy,
 * or database migration.
 */
export function isStandingApprovalAllowed(
  toolName: string,
  args: Record<string, unknown> = {}
): boolean {
  const combined = `${toolName} ${JSON.stringify(args)}`;
  if (STANDING_APPROVAL_PROHIBITED_RE.test(combined)) {
    return false;
  }
  const lowered = toolName.toLowerCase();
  if (
    lowered === 'delete' ||
    lowered === 'removefile' ||
    lowered === 'payment' ||
    lowered === 'charge' ||
    lowered === 'deployproduction' ||
    lowered === 'databasemigrate' ||
    lowered === 'deploy' ||
    lowered === 'releasepublish'
  ) {
    return false;
  }
  return true;
}

/**
 * Deterministic canonical digest for exact tool + args binding (works in browser & Node).
 */
export function computeApprovalArgsDigest(toolName: string, args: Record<string, unknown> = {}): string {
  const stable = canonicalizeValue(args);
  const payload = `${toolName.trim()}::${JSON.stringify(stable)}`;
  // Dual 32-bit FNV-1a hex digest (16 hex chars, zero Node crypto import so browser-safe)
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < payload.length; i++) {
    const c = payload.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function canonicalizeValue(val: unknown): unknown {
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  const obj = val as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) {
    sorted[k] = canonicalizeValue(obj[k]);
  }
  return sorted;
}

export function createBoundApprovalToken(params: {
  toolName: string;
  args: Record<string, unknown>;
  level: PermissionLevel;
  agentId: string;
  sessionId?: string;
  boundProvider: ProviderId;
  boundModel: string;
  boundProfileId: BehaviorProfileId;
  ttlMs?: number;
  singleUse?: boolean;
  reason: string;
}): BrainApprovalToken {
  const now = Date.now();
  const standingOk = isStandingApprovalAllowed(params.toolName, params.args);
  // Force single-use whenever standing approvals are disallowed (delete/payment/prod deploy/DB migrate)
  const singleUse = standingOk ? params.singleUse !== false : true;
  const ttl = Math.min(30 * 60_000, Math.max(5_000, params.ttlMs ?? 5 * 60_000));
  return {
    id: `bapr_${now}_${Math.random().toString(36).slice(2, 8)}`,
    toolName: params.toolName.trim(),
    argsDigest: computeApprovalArgsDigest(params.toolName, params.args),
    argsPreview: JSON.stringify(params.args).slice(0, 180),
    level: params.level,
    agentId: params.agentId,
    sessionId: params.sessionId,
    boundProvider: params.boundProvider,
    boundModel: params.boundModel,
    boundProfileId: params.boundProfileId,
    singleUse,
    used: false,
    cancelled: false,
    createdAt: now,
    expiresAt: now + ttl,
    approvedBy: 'user',
    reason: params.reason.slice(0, 240),
  };
}

export function validateAndConsumeApprovalToken(
  token: BrainApprovalToken,
  request: {
    toolName: string;
    args: Record<string, unknown>;
    agentId: string;
    provider: ProviderId;
    model: string;
    profileId: BehaviorProfileId;
    now?: number;
  }
): { allowed: boolean; reason: string; updatedToken: BrainApprovalToken } {
  const now = request.now ?? Date.now();
  if (token.cancelled) {
    return { allowed: false, reason: `Approval cancelled (${token.cancelReason || 'invalidated'}).`, updatedToken: token };
  }
  if (token.singleUse && token.used) {
    return { allowed: false, reason: 'Single-use approval token has already been consumed.', updatedToken: token };
  }
  if (now > token.expiresAt) {
    return { allowed: false, reason: 'Approval token has expired.', updatedToken: token };
  }
  if (token.agentId !== request.agentId) {
    return { allowed: false, reason: 'Approval tokens are non-transferable across agents.', updatedToken: token };
  }
  if (
    token.boundProvider !== request.provider ||
    token.boundModel !== request.model ||
    token.boundProfileId !== request.profileId
  ) {
    return {
      allowed: false,
      reason: 'Approval invalidated because active provider, model, or Brain profile changed.',
      updatedToken: { ...token, cancelled: true, cancelReason: 'model_or_profile_switch' },
    };
  }
  if (token.toolName !== request.toolName.trim()) {
    return { allowed: false, reason: 'Approval token tool name mismatch.', updatedToken: token };
  }
  const actualDigest = computeApprovalArgsDigest(request.toolName, request.args);
  if (token.argsDigest !== actualDigest) {
    return { allowed: false, reason: 'Approval token argument digest mismatch (exact args changed).', updatedToken: token };
  }

  return {
    allowed: true,
    reason: 'Bound approval verified.',
    updatedToken: { ...token, used: true },
  };
}

export function cancelApprovalsOnContextSwitch(
  approvals: BrainApprovalToken[],
  reason: string
): { approvals: BrainApprovalToken[]; cancelledCount: number } {
  let cancelledCount = 0;
  const next = approvals.map((t) => {
    if (!t.cancelled && !t.used) {
      cancelledCount++;
      return { ...t, cancelled: true, cancelReason: reason };
    }
    return t;
  });
  return { approvals: next, cancelledCount };
}
