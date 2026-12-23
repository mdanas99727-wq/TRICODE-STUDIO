/**
 * Phase 15 — Universal Error Classification & Safe Recovery Engine.
 *
 * Invariants:
 * - Never blindly retries destructive or irreversible operations.
 * - Never bypasses permissions (`bypassedPermissions` is always `false`).
 * - Redacts secrets from all error messages.
 */

import { redactSecrets } from '../security.js';
import type {
  ClassifiedError,
  ErrorSeverity,
  FailureExplanation,
  ReliabilityErrorCategory,
} from './types.js';

export interface ClassifyErrorContext {
  source: string;
  httpStatus?: number;
  destructive?: boolean;
  extraSecrets?: readonly (string | undefined | null)[];
}

interface ClassificationRule {
  category: ReliabilityErrorCategory;
  severity: ErrorSeverity;
  code: string;
  retrySafe: boolean;
  requiresAuth?: boolean;
  requiresPermission?: boolean;
  maxRecommendedRetries: number;
  recoveryStrategy: string;
  actionRequired: string;
  test: (msg: string, status?: number) => boolean;
}

const RULES: readonly ClassificationRule[] = [
  {
    category: 'authentication',
    severity: 'error',
    code: 'ERR_AUTH_REQUIRED',
    retrySafe: false,
    requiresAuth: true,
    maxRecommendedRetries: 0,
    recoveryStrategy: 'Pause operation and request fresh authentication or valid API key.',
    actionRequired: 'Sign in again or update your provider API key / Bridge pairing token.',
    test: (m, s) => s === 401 || /unauth|invalid.?key|expired.?token|id token|auth_required|pairing token/i.test(m),
  },
  {
    category: 'permission_denied',
    severity: 'error',
    code: 'ERR_PERMISSION_DENIED',
    retrySafe: false,
    requiresPermission: true,
    maxRecommendedRetries: 0,
    recoveryStrategy: 'Halt immediately without bypassing permission policy.',
    actionRequired: 'Review permission policy or approve the workspace/path access explicitly.',
    test: (m, s) => s === 403 || /permission denied|forbidden|eacces|eperm|untrusted|path traversal|outside.?root/i.test(m),
  },
  {
    category: 'storage_error',
    severity: 'error',
    code: 'ERR_STORAGE_QUOTA',
    retrySafe: false,
    maxRecommendedRetries: 0,
    recoveryStrategy: 'Keep in-memory state intact and prompt cleanup/export without overwriting valid backups.',
    actionRequired: 'Free browser storage or export/prune old snapshots and logs.',
    test: (m) => /quotaexceeded|ns_error_dom_quota|storage unavailable|localstorage|indexeddb/i.test(m),
  },
  {
    category: 'rate_limit',
    severity: 'warning',
    code: 'ERR_RATE_LIMIT',
    retrySafe: true,
    maxRecommendedRetries: 3,
    recoveryStrategy: 'Wait with exponential backoff or switch to a user-configured fallback provider/key.',
    actionRequired: 'Wait for cooldown to expire or select another configured key/model.',
    test: (m, s) => s === 429 || /rate.?limit|quota|too many requests|resource_exhausted/i.test(m),
  },
  {
    category: 'network_timeout',
    severity: 'warning',
    code: 'ERR_NETWORK_TIMEOUT',
    retrySafe: true,
    maxRecommendedRetries: 2,
    recoveryStrategy: 'Retry with bounded backoff after verifying connectivity.',
    actionRequired: 'Check network connectivity and retry the step.',
    test: (m, s) => s === 408 || s === 504 || /timeout|timed out|aborted|econnreset|enotfound|network|fetch failed|offline/i.test(m),
  },
  {
    category: 'bridge_failure',
    severity: 'error',
    code: 'ERR_BRIDGE_UNAVAILABLE',
    retrySafe: true,
    maxRecommendedRetries: 1,
    recoveryStrategy: 'Queue job as recovery_required and preserve completed checkpoints until Bridge reconnects.',
    actionRequired: 'Ensure Companion Bridge is running and paired on your Windows machine.',
    test: (m) => /companion bridge|bridge disconnect|bridge unavailable|127\.0\.0\.1:7788|bridge error/i.test(m),
  },
  {
    category: 'mcp_disconnection',
    severity: 'warning',
    code: 'ERR_MCP_DISCONNECTED',
    retrySafe: true,
    maxRecommendedRetries: 2,
    recoveryStrategy: 'Reconnect trusted MCP server or skip optional MCP tool if non-blocking.',
    actionRequired: 'Verify MCP server status and trust settings in Extensions.',
    test: (m) => /\bmcp\b.*(disconnect|closed|crash|unavailable|handshake|json-rpc)/i.test(m),
  },
  {
    category: 'missing_executable',
    severity: 'error',
    code: 'ERR_MISSING_EXECUTABLE',
    retrySafe: false,
    maxRecommendedRetries: 0,
    recoveryStrategy: 'Do not retry; flag missing dependency and preserve upstream artifacts.',
    actionRequired: 'Install the required tool locally or configure its path in Local Tools.',
    test: (m) => /enoent|not recognized|command not found|missing executable|tool not installed/i.test(m),
  },
  {
    category: 'invalid_provider_response',
    severity: 'warning',
    code: 'ERR_INVALID_PROVIDER_RESPONSE',
    retrySafe: true,
    maxRecommendedRetries: 1,
    recoveryStrategy: 'Retry once with stricter schema prompt or fall back to deterministic mode.',
    actionRequired: 'Check selected model compatibility or retry with a configured fallback model.',
    test: (m, s) => s === 502 || /invalid json|received html|malformed response|empty response|unexpected token/i.test(m),
  },
  {
    category: 'file_access',
    severity: 'error',
    code: 'ERR_FILE_ACCESS',
    retrySafe: false,
    maxRecommendedRetries: 0,
    recoveryStrategy: 'Stop file operation and keep previous valid copy intact.',
    actionRequired: 'Verify file exists, is not locked by another process, and resides inside approved root.',
    test: (m) => /ebusy|locked file|no such file|directory not found|file access|read.?only file/i.test(m),
  },
  {
    category: 'corrupt_asset',
    severity: 'error',
    code: 'ERR_CORRUPT_ASSET',
    retrySafe: false,
    maxRecommendedRetries: 0,
    recoveryStrategy: 'Quarantine corrupt artifact metadata and restore from last valid checkpoint.',
    actionRequired: 'Re-export or verify the source asset before retrying downstream render stages.',
    test: (m) => /corrupt|invalid data found|moov atom not found|checksum mismatch|truncated file/i.test(m),
  },
  {
    category: 'invalid_pipeline_graph',
    severity: 'error',
    code: 'ERR_INVALID_GRAPH',
    retrySafe: false,
    maxRecommendedRetries: 0,
    recoveryStrategy: 'Abort before execution; report cycle or missing dependency node.',
    actionRequired: 'Fix the pipeline DAG dependencies or cycle before running again.',
    test: (m) => /cycle detected|invalid pipeline|missing dependency node|invalid dag|unknown step id/i.test(m),
  },
  {
    category: 'render_failure',
    severity: 'error',
    code: 'ERR_RENDER_FAILURE',
    retrySafe: true,
    maxRecommendedRetries: 1,
    recoveryStrategy: 'Preserve finished frames/checkpoints and retry only failed frame range or lower concurrency.',
    actionRequired: 'Inspect Blender/FFmpeg stderr output, RAM availability, and scene file integrity.',
    test: (m) => /blender|ffmpeg|ffprobe|render fail|out of memory|cuda|exit code [1-9]/i.test(m),
  },
  {
    category: 'sync_conflict',
    severity: 'warning',
    code: 'ERR_SYNC_CONFLICT',
    retrySafe: false,
    maxRecommendedRetries: 0,
    recoveryStrategy: 'Hold both versions and apply deterministic conflict resolution without silent overwrite.',
    actionRequired: 'Review the conflict log in Cloud Sync before applying overwrites.',
    test: (m, s) => s === 409 || /sync conflict|version mismatch|optimistic concurrency|stale revision/i.test(m),
  },
  {
    category: 'unexpected_termination',
    severity: 'critical',
    code: 'ERR_UNEXPECTED_TERMINATION',
    retrySafe: false,
    maxRecommendedRetries: 0,
    recoveryStrategy: 'Mark job recovery_required and restore from the last verified checkpoint.',
    actionRequired: 'Inspect active trace and resume explicitly from checkpoint.',
    test: (m) => /sigkill|sigterm|terminated|crashed|stale lease|page reloaded|process killed/i.test(m),
  },
];

export function classifyReliabilityError(
  err: unknown,
  ctx: ClassifyErrorContext
): ClassifiedError {
  const rawMessage = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const safeMessage = redactSecrets(rawMessage, ctx.extraSecrets).slice(0, 500) || 'Unknown error';
  const destructive = Boolean(ctx.destructive);
  const matched = RULES.find((r) => r.test(safeMessage, ctx.httpStatus));

  if (!matched) {
    return {
      source: redactSecrets(ctx.source || 'system', ctx.extraSecrets).slice(0, 64),
      category: 'unknown',
      severity: 'error',
      code: ctx.httpStatus ? `ERR_HTTP_${ctx.httpStatus}` : 'ERR_UNKNOWN',
      message: safeMessage,
      retrySafe: false,
      destructive,
      requiresAuth: false,
      requiresPermission: false,
      maxRecommendedRetries: 0,
      recoveryStrategy: 'Preserve completed work and inspect diagnostics before retrying manually.',
      actionRequired: 'Review the diagnostic trace and verify inputs before re-running.',
      bypassedPermissions: false,
      occurredAt: Date.now(),
    };
  }

  // Hard safety invariant: never auto-retry destructive/irreversible operations.
  const retrySafe = destructive ? false : matched.retrySafe;

  return {
    source: redactSecrets(ctx.source || 'system', ctx.extraSecrets).slice(0, 64),
    category: matched.category,
    severity: matched.severity,
    code: matched.code,
    message: safeMessage,
    retrySafe,
    destructive,
    requiresAuth: Boolean(matched.requiresAuth),
    requiresPermission: Boolean(matched.requiresPermission),
    maxRecommendedRetries: retrySafe ? matched.maxRecommendedRetries : 0,
    recoveryStrategy: destructive
      ? 'Automatic retry blocked for destructive/irreversible operation. Request explicit user confirmation.'
      : matched.recoveryStrategy,
    actionRequired: matched.actionRequired,
    bypassedPermissions: false,
    occurredAt: Date.now(),
  };
}

export function buildFailureExplanation(params: {
  classified: ClassifiedError;
  whatFailed: string;
  completedOperations: string[];
  remainingOperations: string[];
}): FailureExplanation {
  const { classified, whatFailed, completedOperations, remainingOperations } = params;
  return {
    summary: `${whatFailed} failed (${classified.category}): ${completedOperations.length} completed, ${remainingOperations.length} remaining.`,
    whatFailed,
    whyItFailed: classified.message,
    completedOperations,
    remainingOperations,
    recoverySafe: classified.retrySafe && !classified.destructive,
    actionRequired: classified.actionRequired,
    classified,
  };
}
