/**
 * Phase 16 — Secure Browser Automation Session Manager.
 *
 * Guarantees:
 * - Prefers accessibility/role/label locators over fragile coordinates.
 * - Never claims an action succeeded before destination page state confirms (`verified`).
 * - Never extracts passwords, cookies, or session tokens for model prompts or cloud sync.
 * - Pauses on CAPTCHA, MFA, or login expiration instead of attempting bypass.
 * - Requires explicit confirmation for all `external_side_effect` actions.
 */

import { createCorrelationId, finishOperationSpan, startOperationSpan } from '../reliability/observabilityEngine.js';
import type { McpServerConfig } from '../../shared/types.js';
import type { LocalToolRecord } from '../local/types.js';
import { classifyWebActionRisk, validateSafeWebUrl } from './webSecurity.js';
import type {
  BrowserActionRecord,
  BrowserBackendKind,
  BrowserSessionRecord,
} from './types.js';

const BROWSER_MCP_RE = /playwright|puppeteer|browser|selenium|chrome/i;

export function selectBestBrowserBackend(params: {
  mcpServers: McpServerConfig[];
  localTools: LocalToolRecord[];
  bridgeConnected: boolean;
  webfetchAvailable: boolean;
}): { backend: BrowserBackendKind; reason: string } {
  const mcp = params.mcpServers.find(
    (s) => s.trusted && s.enabled && s.status === 'connected' && BROWSER_MCP_RE.test(`${s.name} ${s.id}`)
  );
  if (mcp) {
    return { backend: 'mcp_browser', reason: `Using trusted browser MCP server: ${mcp.name}` };
  }
  if (
    params.bridgeConnected &&
    params.localTools.some((t) => t.status === 'installed_verified' && /chrome|edge|playwright|python/i.test(t.name))
  ) {
    return { backend: 'windows_bridge_browser', reason: 'Using Windows Companion Bridge local browser tool.' };
  }
  if (params.webfetchAvailable) {
    return {
      backend: 'webfetch_readonly',
      reason: 'Interactive browser unavailable; falling back to read-only /api/webfetch inspection.',
    };
  }
  return { backend: 'unavailable', reason: 'No trusted browser backend available.' };
}

export function createBrowserSession(params: {
  backend: BrowserBackendKind;
  projectId?: string;
  accountLabel?: string;
  initialUrl?: string;
}): BrowserSessionRecord {
  const now = Date.now();
  const safeInitial = params.initialUrl ? validateSafeWebUrl(params.initialUrl) : null;
  const startUrl = safeInitial?.ok ? safeInitial.normalized : undefined;
  return {
    id: `bsess_${now}_${Math.random().toString(36).slice(2, 7)}`,
    correlationId: createCorrelationId('browser'),
    projectId: params.projectId,
    backend: params.backend,
    deviceLocalOnly: true,
    currentUrl: startUrl,
    accountLabel: params.accountLabel?.trim() || undefined,
    authState: params.accountLabel ? 'authenticated' : 'anonymous',
    status: params.backend === 'unavailable' ? 'failed' : 'idle',
    tabs: startUrl
      ? [{ id: `tab_${now}`, url: startUrl, title: startUrl, active: true }]
      : [],
    screenshots: [],
    actions: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function evaluateBrowserActionPermission(params: {
  action: BrowserActionRecord['action'];
  target?: string;
  userApproved?: boolean;
}): { allowed: boolean; requiresApproval: boolean; riskLevel: BrowserActionRecord['riskLevel']; reason: string } {
  const riskLevel = classifyWebActionRisk(params.action, params.target);
  if (riskLevel === 'external_side_effect' && !params.userApproved) {
    return {
      allowed: false,
      requiresApproval: true,
      riskLevel,
      reason: `Action "${params.action}" has external side effects and requires explicit user confirmation.`,
    };
  }
  return {
    allowed: true,
    requiresApproval: false,
    riskLevel,
    reason:
      riskLevel === 'read_only'
        ? 'Read-only web action permitted.'
        : riskLevel === 'reversible'
        ? 'Reversible web action permitted within workspace policy.'
        : 'Explicitly approved external side-effect action.',
  };
}

export function recordBrowserAction(
  session: BrowserSessionRecord,
  input: {
    action: BrowserActionRecord['action'];
    target?: string;
    locatorStrategy?: BrowserActionRecord['locatorStrategy'];
    userApproved?: boolean;
    postStateConfirmed?: boolean;
    verificationNote?: string;
    resultingUrl?: string;
    resultingTitle?: string;
    error?: string;
  }
): { session: BrowserSessionRecord; record: BrowserActionRecord } {
  const perm = evaluateBrowserActionPermission({
    action: input.action,
    target: input.target,
    userApproved: input.userApproved,
  });

  const span = startOperationSpan({
    correlationId: session.correlationId,
    projectId: session.projectId,
    executionMode: 'operator',
    component: `browser:${session.backend}`,
    stage: input.action,
    message: input.target,
  });

  const locatorWarning =
    input.locatorStrategy === 'coordinate'
      ? ' (note: coordinate click is fragile; prefer role/label locator)'
      : '';

  const now = Date.now();
  let status: BrowserActionRecord['status'] = 'planned';
  let verified = false;
  let verificationNote = input.verificationNote;

  if (input.error) {
    status = 'failed';
  } else if (!perm.allowed) {
    status = 'paused';
    verificationNote = perm.reason;
  } else if (input.postStateConfirmed) {
    status = 'verified';
    verified = true;
    verificationNote = (input.verificationNote || 'Destination page state confirmed.') + locatorWarning;
  } else {
    // NEVER claim verified/completed before destination state confirms!
    status = 'executed_unverified';
    verificationNote =
      (input.verificationNote || 'Awaiting confirmation from destination page state.') + locatorWarning;
  }

  finishOperationSpan(span.operationId, {
    status:
      status === 'verified'
        ? 'completed'
        : status === 'paused'
        ? 'waiting_for_approval'
        : status === 'failed'
        ? 'failed'
        : 'validating',
    message: input.error || verificationNote,
  });

  const record: BrowserActionRecord = {
    id: `bact_${now}_${Math.random().toString(36).slice(2, 7)}`,
    sessionId: session.id,
    correlationId: session.correlationId,
    action: input.action,
    target: input.target,
    locatorStrategy: input.locatorStrategy,
    riskLevel: perm.riskLevel,
    approvalStatus: !perm.allowed
      ? 'pending_approval'
      : perm.riskLevel === 'external_side_effect'
      ? 'approved'
      : 'auto_allowed',
    status,
    verified,
    verificationNote,
    error: input.error,
    timestamp: now,
  };

  const nextStatus: BrowserSessionRecord['status'] = !perm.allowed
    ? 'paused_approval'
    : input.error
    ? 'failed'
    : session.status === 'closed'
    ? 'closed'
    : 'active';

  const nextSession: BrowserSessionRecord = {
    ...session,
    currentUrl: input.resultingUrl || session.currentUrl,
    pageTitle: input.resultingTitle || session.pageTitle,
    status: nextStatus,
    actions: [...session.actions, record].slice(-100),
    updatedAt: now,
  };

  return { session: nextSession, record };
}

export function handleBrowserAuthChallenge(
  session: BrowserSessionRecord,
  kind: 'captcha' | 'mfa' | 'expired'
): BrowserSessionRecord {
  return {
    ...session,
    authState: kind === 'expired' ? 'expired' : 'challenge_required',
    status: 'paused_auth',
    updatedAt: Date.now(),
  };
}

export function closeBrowserSession(session: BrowserSessionRecord): BrowserSessionRecord {
  return {
    ...session,
    status: 'closed',
    authState: session.authState === 'authenticated' ? 'logout_pending' : session.authState,
    updatedAt: Date.now(),
  };
}

/**
 * Strips any accidental session cookies/tokens before exporting or inspecting session metadata.
 */
export function stripBrowserSessionSecrets(
  raw: Record<string, unknown>
): Record<string, unknown> {
  const forbidden = new Set(['cookies', 'cookie', 'localstorage', 'sessionstorage', 'password', 'token', 'accesstoken', 'idtoken', 'authorization']);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (forbidden.has(k.toLowerCase())) continue;
    out[k] = v;
  }
  return out;
}
