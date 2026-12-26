/**
 * Phase 22 — Central Desktop Automation Permission, Risk & Secret Redaction Guard.
 *
 * Reuses TriCode Studio's Phase 1–19 permission architecture (`src/lib/permissions.ts`),
 * Phase 10 Local Execution path safety (`src/lib/local/localPermissions.ts`), and
 * Blender LTON production-file guard (`src/lib/local/adapters/blenderAdapter.ts`).
 *
 * Invariants:
 *   - NEVER bypasses UAC, Windows security prompts, CAPTCHA, or MFA.
 *   - NEVER reads or captures hidden passwords or credential dialogs.
 *   - NEVER operates on unrelated user sessions or performs covert monitoring.
 *   - Brain thinking style NEVER elevates permission ceiling.
 *   - Sensitive & destructive actions require explicit user approval.
 */

import type { PermissionMode } from '../../shared/types.js';
import { evaluatePermission } from '../permissions.js';
import { isProtectedBlendFile } from '../local/adapters/blenderAdapter.js';
import { isPathInsideRoot, isUnsafePathString } from '../local/localPermissions.js';
import type { LocalPermissionProfile } from '../local/types.js';
import type {
  DesktopActionKind,
  DesktopActionRequest,
  DesktopPermissionDecision,
  DesktopRiskLevel,
  DesktopWindowInfo,
} from './types.js';

const FORBIDDEN_ACTIONS = new Set<DesktopActionKind>([
  'uac_bypass',
  'security_prompt_bypass',
  'credential_extract',
  'hidden_password_read',
  'captcha_bypass',
  'mfa_bypass',
  'other_user_session',
  'covert_monitoring',
]);

const DESTRUCTIVE_ACTIONS = new Set<DesktopActionKind>([
  'delete_file',
  'overwrite_asset',
  'close_unsaved',
  'security_config',
  'publish_external',
  'financial_account',
]);

const SENSITIVE_ACTIONS = new Set<DesktopActionKind>([
  'system_settings',
  'close_window',
  'coordinate_click',
]);

const REVERSIBLE_ACTIONS = new Set<DesktopActionKind>([
  'focus_window',
  'minimize_window',
  'maximize_window',
  'restore_window',
  'click_element',
  'select_menu',
  'select_dropdown',
  'toggle_control',
  'scroll_element',
  'enter_text',
  'navigate_dialog',
  'type_text',
  'send_keys',
  'launch_app',
  'open_file',
  'save_document',
]);

const SECRET_VALUE_RE =
  /(sk-[a-zA-Z0-9_\-]{12,}|AIza[0-9A-Za-z_\-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|tvly-[a-zA-Z0-9_\-]{10,}|fc-[a-zA-Z0-9_\-]{10,}|Bearer\s+[A-Za-z0-9._\-]{12,})/g;

const PROTECTED_ARTWORK_RE = /(^|[\\/])(approved|master|final[_-]?lock|production|lton)([\\/]|[_-])/i;

export function redactDesktopSensitiveText(input: string | undefined): string {
  if (!input) return '';
  return String(input)
    .replace(SECRET_VALUE_RE, '[REDACTED]')
    .replace(/(password|passwd|secret|api[_\s-]?key|token)\s*[:=]\s*\S+/gi, '$1=[REDACTED]');
}

export function isSensitiveWindow(win?: DesktopWindowInfo): boolean {
  if (!win) return false;
  if (win.isPasswordOrCredentialDialog || win.isUacOrSecurityPrompt) return true;
  return /user account control|windows security|credential manager|sign in.*password|bitlocker|smartscreen/i.test(
    win.title || ''
  );
}

export function classifyDesktopActionRisk(
  request: DesktopActionRequest,
  targetWindow?: DesktopWindowInfo
): DesktopRiskLevel {
  if (FORBIDDEN_ACTIONS.has(request.action)) return 'forbidden';

  if (targetWindow?.isUacOrSecurityPrompt || targetWindow?.isPasswordOrCredentialDialog) {
    if (request.action !== 'list_windows') return 'forbidden';
  }

  if (
    request.filePath &&
    (request.action === 'save_document' ||
      request.action === 'overwrite_asset' ||
      request.action === 'delete_file')
  ) {
    if (isProtectedBlendFile(request.filePath) || PROTECTED_ARTWORK_RE.test(request.filePath)) {
      return 'destructive';
    }
  }

  if (targetWindow?.hasUnsavedIndicator && request.action === 'close_window') {
    return 'destructive';
  }

  if (DESTRUCTIVE_ACTIONS.has(request.action)) return 'destructive';
  if (SENSITIVE_ACTIONS.has(request.action)) return 'sensitive';
  if (REVERSIBLE_ACTIONS.has(request.action)) return 'reversible';
  return 'read_only';
}

export function evaluateDesktopPermission(params: {
  request: DesktopActionRequest;
  profile: LocalPermissionProfile;
  permissionMode: PermissionMode;
  approvedRoots: string[];
  targetWindow?: DesktopWindowInfo;
}): DesktopPermissionDecision {
  const { request, profile, permissionMode, approvedRoots, targetWindow } = params;
  const risk = classifyDesktopActionRisk(request, targetWindow);

  // 1. Hard block untrusted extensions / plugins / MCP
  if (request.fromUntrustedExtension) {
    return {
      allowed: false,
      decision: 'deny',
      risk,
      reason: 'Untrusted plugins, hooks, or MCP servers cannot control desktop applications.',
      profile,
      permissionMode,
      requiresExplicitApproval: false,
    };
  }

  // 2. Hard block forbidden actions regardless of Brain style, permission mode, or approval flag
  if (risk === 'forbidden') {
    return {
      allowed: false,
      decision: 'deny',
      risk,
      reason:
        targetWindow?.isUacOrSecurityPrompt || targetWindow?.isPasswordOrCredentialDialog
          ? 'Blocked: Windows security prompts, UAC, and credential dialogs cannot be automated.'
          : `Blocked forbidden desktop action "${request.action}" (security & privacy policy).`,
      profile,
      permissionMode,
      requiresExplicitApproval: false,
    };
  }

  // 3. Enforce approved-root & path safety on file-scoped actions
  if (request.filePath) {
    const unsafe = isUnsafePathString(request.filePath);
    if (unsafe) {
      return {
        allowed: false,
        decision: 'deny',
        risk,
        reason: unsafe,
        profile,
        permissionMode,
        requiresExplicitApproval: false,
      };
    }
    if (
      approvedRoots.length > 0 &&
      !approvedRoots.some((root) => isPathInsideRoot(request.filePath, root))
    ) {
      return {
        allowed: false,
        decision: 'deny',
        risk,
        reason: 'Target file is outside approved Companion Bridge workspace roots.',
        profile,
        permissionMode,
        requiresExplicitApproval: false,
      };
    }
  }

  // 4. Restricted device profile permits ONLY read-only observation
  if (profile === 'restricted' && risk !== 'read_only') {
    return {
      allowed: false,
      decision: 'deny',
      risk,
      reason: 'Restricted device profile blocks mutating or interactive GUI actions.',
      profile,
      permissionMode,
      requiresExplicitApproval: false,
    };
  }

  // 5. Destructive & sensitive actions ALWAYS require explicit user authorization
  if (risk === 'destructive' || risk === 'sensitive') {
    if (request.userApproved) {
      return {
        allowed: true,
        decision: 'allow',
        risk,
        reason: `Explicitly approved ${risk} desktop action.`,
        profile,
        permissionMode,
        requiresExplicitApproval: false,
      };
    }
    const isProtected =
      request.filePath &&
      (isProtectedBlendFile(request.filePath) || PROTECTED_ARTWORK_RE.test(request.filePath));
    return {
      allowed: false,
      decision: 'confirm',
      risk,
      reason: isProtected
        ? 'Protected production/LTON/approved asset cannot be modified or overwritten without explicit authorization.'
        : `${risk === 'destructive' ? 'Destructive' : 'Sensitive'} desktop action "${request.action}" requires explicit user authorization.`,
      profile,
      permissionMode,
      requiresExplicitApproval: true,
    };
  }

  // 6. Evaluate read-only and reversible GUI actions explicitly (never disguised as shell Bash)
  if (risk === 'read_only') {
    return {
      allowed: true,
      decision: 'allow',
      risk,
      reason: 'Read-only desktop inspection allowed.',
      profile,
      permissionMode,
      requiresExplicitApproval: false,
    };
  }

  if (permissionMode === 'auto' || permissionMode === 'bypassPermissions') {
    return {
      allowed: true,
      decision: 'allow',
      risk,
      reason: `Reversible desktop UI action "${request.action}" allowed under "${permissionMode}" mode and "${profile}" profile.`,
      profile,
      permissionMode,
      requiresExplicitApproval: false,
    };
  }

  const baseEval = evaluatePermission({
    toolName: 'Edit',
    args: { file_path: request.filePath || request.windowId || request.action },
    mode: permissionMode,
    allowRules: [],
    denyRules: [],
  });

  if (baseEval.decision === 'deny') {
    return {
      allowed: false,
      decision: 'deny',
      risk,
      reason: baseEval.reason || `Blocked by active permission mode "${permissionMode}".`,
      profile,
      permissionMode,
      requiresExplicitApproval: false,
    };
  }

  if ((baseEval.decision === 'ask' || profile === 'confirm_prompt') && !request.userApproved) {
    return {
      allowed: false,
      decision: 'confirm',
      risk,
      reason: `Reversible GUI action "${request.action}" requires confirmation under "${profile}" / "${permissionMode}".`,
      profile,
      permissionMode,
      requiresExplicitApproval: true,
    };
  }

  return {
    allowed: true,
    decision: 'allow',
    risk,
    reason: 'Authorized desktop action.',
    profile,
    permissionMode,
    requiresExplicitApproval: false,
  };
}
