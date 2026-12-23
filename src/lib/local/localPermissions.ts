/**
 * Phase 10 — Local Execution Permissions & Trusted Workspace Boundary Guard.
 *
 * Delegates core mode semantics to `src/lib/permissions.ts` and layers on
 * device-level execution profiles:
 *   - restricted: blocks mutating/destructive/network/custom local execution
 *   - confirm_prompt: read-only/version/status checks run; mutating actions require confirmation
 *   - trusted_workspace: scoped workspace actions allowed inside explicitly trusted roots ONLY
 *
 * Security invariants enforced EVEN inside `trusted_workspace`:
 *   - Blocks path traversal (`..`), UNC paths (`\\server\share`), Windows reserved names
 *   - Blocks out-of-root working directories / targets
 *   - Blocks secret file access (`.env`, `.ssh`, private keys, credentials)
 *   - Blocks destructive / system-wide OS commands (`rm -rf /`, `format`, `diskpart`, `reg delete`, etc.)
 *   - Blocks untrusted plugins/skills/hooks/MCP servers from bypassing authorization
 */

import type { PermissionMode } from '../../shared/types.js';
import { evaluatePermission } from '../permissions.js';
import type {
  LocalPermissionDecision,
  LocalPermissionProfile,
  LocalToolInvocation,
} from './types.js';

const WINDOWS_RESERVED_RE = /(^|[\\/])(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.[^\\/]*)?([\\/]|$)/i;
const SECRET_PATH_RE = /(^|[\\/])(\.env(\..+)?|\.ssh|id_rsa|id_ed25519|\.npmrc|\.pypirc|credentials\.json|secrets\.json|vault\.json)([\\/]|$)/i;
const DESTRUCTIVE_ARG_RE = /(\brm\s+-rf\s+\/(?:\*|\s|$)|\brmdir\s+\/s\s+\/q\s+[a-z]:\\|\bformat\s+[a-z]:|\bdiskpart\b|\bbcdedit\b|\breg\s+delete\b|\bshutdown\s+\/s|\bdel\s+\/f\s+\/s\s+\/q\s+[a-z]:\\|\bcipher\s+\/w\b|\bmkfs\.)/i;

export function normalizeLocalPath(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const unified = trimmed.replace(/\//g, '\\').replace(/\\+$/, '');
  if (/^[a-zA-Z]:/.test(unified)) {
    return unified.toLowerCase();
  }
  return trimmed.replace(/\\/g, '/').replace(/\/+$/, '');
}

export function isUnsafePathString(rawPath: string | undefined): string | null {
  if (!rawPath) return null;
  const s = String(rawPath).trim();
  if (!s) return null;
  if (/^(\\\\|\/\/)/.test(s) || /^\\\\[?.]\\/.test(s)) {
    return 'UNC and Windows device paths are blocked.';
  }
  if (WINDOWS_RESERVED_RE.test(s)) {
    return 'Windows reserved device names are blocked.';
  }
  if (/(^|[\\/])\.\.([\\/]|$)/.test(s)) {
    return 'Path traversal sequences (..) are blocked.';
  }
  if (SECRET_PATH_RE.test(s)) {
    return 'Access to credential or secret files is blocked.';
  }
  return null;
}

export function isPathInsideRoot(candidate: string | undefined, root: string | undefined): boolean {
  if (!candidate || !root) return false;
  const c = normalizeLocalPath(candidate);
  const r = normalizeLocalPath(root);
  if (!c || !r) return false;
  if (c === r) return true;
  const isWin = /^[a-z]:/.test(r) || r.includes('\\');
  const sep = isWin ? '\\' : '/';
  return c.startsWith(r.endsWith(sep) ? r : r + sep);
}

export function isWorkspaceTrusted(cwd: string | undefined, trustedWorkspaces: string[]): boolean {
  if (!cwd || !trustedWorkspaces.length) return false;
  return trustedWorkspaces.some((ws) => isPathInsideRoot(cwd, ws));
}

export function hasDestructiveCommandPattern(args: string[]): boolean {
  const joined = args.join(' ');
  return DESTRUCTIVE_ARG_RE.test(joined);
}

export function isReadOnlyLocalAction(invocation: LocalToolInvocation): boolean {
  if (invocation.isMutating || invocation.isDestructive || invocation.isNetwork) return false;
  const a = invocation.action.toLowerCase();
  return (
    a === 'version' ||
    a === 'status' ||
    a === 'inspect' ||
    a === 'probe' ||
    a === 'list' ||
    a === 'diff' ||
    a === 'log' ||
    a === 'quick_test' ||
    a === 'verify'
  );
}

export function evaluateLocalExecutionPermission(params: {
  invocation: LocalToolInvocation;
  profile: LocalPermissionProfile;
  permissionMode: PermissionMode;
  approvedRoots: string[];
  trustedWorkspaces: string[];
}): LocalPermissionDecision {
  const { invocation, profile, permissionMode, approvedRoots, trustedWorkspaces } = params;
  const targetCwd = invocation.cwd || invocation.root;
  const workspaceTrusted = isWorkspaceTrusted(targetCwd, trustedWorkspaces);

  // 1. Hard block untrusted extensions (plugins / skills / hooks / MCP) from invoking local binaries
  if (invocation.fromUntrustedExtension) {
    return {
      allowed: false,
      decision: 'deny',
      reason: 'Untrusted extension, plugin, hook, or MCP server cannot execute local tools.',
      profile,
      permissionMode,
      workspaceTrusted,
    };
  }

  // 2. Hard path safety checks across executablePath, cwd, root, outputPath, and args referencing secrets
  for (const field of [invocation.executablePath, invocation.cwd, invocation.root, invocation.outputPath]) {
    const err = isUnsafePathString(field);
    if (err) {
      return {
        allowed: false,
        decision: 'deny',
        reason: err,
        profile,
        permissionMode,
        workspaceTrusted,
      };
    }
  }
  for (const arg of invocation.args) {
    if (SECRET_PATH_RE.test(arg)) {
      return {
        allowed: false,
        decision: 'deny',
        reason: 'Command arguments may not target secret or credential files.',
        profile,
        permissionMode,
        workspaceTrusted,
      };
    }
    if (/^(\\\\|\/\/)/.test(arg.trim())) {
      return {
        allowed: false,
        decision: 'deny',
        reason: 'UNC paths are blocked in local tool arguments.',
        profile,
        permissionMode,
        workspaceTrusted,
      };
    }
  }

  // 3. Hard block destructive system-wide commands even in trusted_workspace
  if (hasDestructiveCommandPattern(invocation.args)) {
    return {
      allowed: false,
      decision: 'deny',
      reason: 'Destructive system-wide command pattern blocked for safety.',
      profile,
      permissionMode,
      workspaceTrusted,
    };
  }

  // 4. Enforce approved root boundary when a cwd/outputPath is provided
  if (approvedRoots.length > 0 && targetCwd) {
    const insideApproved = approvedRoots.some((r) => isPathInsideRoot(targetCwd, r));
    if (!insideApproved) {
      return {
        allowed: false,
        decision: 'deny',
        reason: `Working directory "${targetCwd}" is outside approved Companion Bridge roots.`,
        profile,
        permissionMode,
        workspaceTrusted,
      };
    }
  }
  if (approvedRoots.length > 0 && invocation.outputPath && /^[a-zA-Z]:[\\/]|^\//.test(invocation.outputPath)) {
    const outApproved = approvedRoots.some((r) => isPathInsideRoot(invocation.outputPath, r));
    if (!outApproved) {
      return {
        allowed: false,
        decision: 'deny',
        reason: `Output path "${invocation.outputPath}" is outside approved Companion Bridge roots.`,
        profile,
        permissionMode,
        workspaceTrusted,
      };
    }
  }

  // 5. Production/LTON file protection — always requires explicit confirmation
  if (invocation.isProductionProtectedPath && !invocation.explicitlyConfirmed) {
    return {
      allowed: false,
      decision: 'ask',
      reason: 'Protected production file (.blend/LTON) cannot be overwritten without explicit user authorization.',
      profile,
      permissionMode,
      workspaceTrusted,
    };
  }

  // 6. Delegate to global TriCode permission evaluator (plan/dontAsk/bypassPermissions/etc.)
  const readOnly = isReadOnlyLocalAction(invocation);
  const globalResult = evaluatePermission({
    toolName: readOnly ? 'Read' : 'Bash',
    args: { command: `${invocation.toolId} ${invocation.args.join(' ')}`.trim() },
    mode: permissionMode,
    allowRules: [],
    denyRules: [],
  });

  if (globalResult.decision === 'deny') {
    return {
      allowed: false,
      decision: 'deny',
      reason: globalResult.reason || `Blocked by active permission mode (${permissionMode}).`,
      profile,
      permissionMode,
      workspaceTrusted,
    };
  }

  // 7. Destructive/git-push operations always need explicit confirmation unless caller explicitly confirmed
  if (invocation.isDestructive && !invocation.explicitlyConfirmed) {
    return {
      allowed: false,
      decision: 'ask',
      reason: `Destructive or irreversible action "${invocation.toolId}:${invocation.action}" requires explicit confirmation.`,
      profile,
      permissionMode,
      workspaceTrusted,
    };
  }

  // 8. Profile-specific evaluation
  if (profile === 'restricted') {
    if (readOnly) {
      return {
        allowed: true,
        decision: 'allow',
        reason: 'Read-only inspection permitted in Restricted profile.',
        profile,
        permissionMode,
        workspaceTrusted,
      };
    }
    return {
      allowed: false,
      decision: 'deny',
      reason: 'Mutating local tool execution is blocked in Restricted profile.',
      profile,
      permissionMode,
      workspaceTrusted,
    };
  }

  if (profile === 'confirm_prompt') {
    if (readOnly || invocation.explicitlyConfirmed) {
      return {
        allowed: true,
        decision: 'allow',
        reason: readOnly
          ? 'Read-only inspection permitted without prompt.'
          : 'Explicitly confirmed by user.',
        profile,
        permissionMode,
        workspaceTrusted,
      };
    }
    return {
      allowed: false,
      decision: 'ask',
      reason: `Action "${invocation.toolId}:${invocation.action}" requires confirmation in Confirm Prompt profile.`,
      profile,
      permissionMode,
      workspaceTrusted,
    };
  }

  // profile === 'trusted_workspace'
  if (readOnly) {
    return {
      allowed: true,
      decision: 'allow',
      reason: 'Read-only inspection permitted.',
      profile,
      permissionMode,
      workspaceTrusted,
    };
  }
  if (!workspaceTrusted) {
    if (invocation.explicitlyConfirmed) {
      return {
        allowed: true,
        decision: 'allow',
        reason: 'Explicitly confirmed outside trusted workspace list.',
        profile,
        permissionMode,
        workspaceTrusted: false,
      };
    }
    return {
      allowed: false,
      decision: 'ask',
      reason: 'Workspace is not marked as trusted. Add it to Trusted Workspaces or confirm explicitly.',
      profile,
      permissionMode,
      workspaceTrusted: false,
    };
  }
  if (invocation.isNetwork && !invocation.explicitlyConfirmed) {
    return {
      allowed: false,
      decision: 'ask',
      reason: 'Network-capable local action requires explicit confirmation even in a Trusted Workspace.',
      profile,
      permissionMode,
      workspaceTrusted: true,
    };
  }
  return {
    allowed: true,
    decision: 'allow',
    reason: 'Permitted inside explicitly Trusted Workspace boundary.',
    profile,
    permissionMode,
    workspaceTrusted: true,
  };
}
