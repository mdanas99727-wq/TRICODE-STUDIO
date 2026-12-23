/**
 * Native Claude Code Hook Engine & Central Dispatcher.
 *
 * ONE shared parser, validator, precedence merger, structured output interpreter,
 * and lifecycle dispatcher consumed identically by BOTH:
 *   - Claude Code Terminal (`origin: 'terminal'`)
 *   - Automatic CLI / Brain Orchestrator (`origin: 'auto-cli'`)
 *
 * Security & Reliability Guarantees:
 * - Hooks are NEVER executed during import or scanning.
 * - Imported/discovered hooks NEVER auto-trust when parsed via `parseHooksFromSettingsJson`.
 * - Secret values & sensitive env keys are stripped/redacted from all payloads, previews, and logs.
 * - A hook can NEVER override a global security denial or escalate permissions.
 * - Strict recursion guard, idempotency deduplication, timeout enforcement, and AbortSignal cancellation.
 * - Unknown events, handler types, and metadata keys are preserved verbatim (never silently discarded).
 */

import type {
  ExecutionOrigin,
  HookCompatStatus,
  HookEventName,
  HookExecutionLog,
  HookFailurePolicy,
  HookHandlerType,
  HookRecord,
  HookStructuredDecision,
  PermissionMode,
} from '../../shared/types.js';
import { evaluateExtensionAction } from '../permissions.js';
import { redactSecrets } from '../security.js';
import { computeContentHash } from './skillEngine.js';

export const ALL_HOOK_EVENTS: HookEventName[] = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'PreCompact',
  'SessionEnd',
];

const SUPPORTED_TYPES = new Set<HookHandlerType>(['command']);
const KNOWN_HOOK_FIELDS = new Set([
  'type',
  'command',
  'url',
  'prompt',
  'agent',
  'timeout',
  'timeoutMs',
  'env',
  'async',
  'statusMessage',
  'failurePolicy',
  'required',
  'blocking',
]);

const SCOPE_PRIORITY: Record<HookRecord['scope'], number> = {
  local: 50,
  project: 40,
  user: 30,
  plugin: 20,
  native: 10,
};

const SENSITIVE_KEY_RE = /(api[_-]?key|token|secret|password|passwd|credential|authorization|cookie|private[_-]?key)/i;
const MAX_RECURSION_DEPTH = 3;
const MAX_MATCHING_HOOKS_PER_EVENT = 24;

// Global recursion & re-entrancy tracking so hooks cannot trigger themselves infinitely
const activeHookStack = new Set<string>();
let activeDispatchDepth = 0;

function extractUnknownKeys(obj: Record<string, unknown>): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!KNOWN_HOOK_FIELDS.has(k)) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Recursively sanitizes hook stdin/event payloads so secrets never leak into hooks or logs.
 */
export function sanitizeHookPayload(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[Truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSecrets(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 64).map((item) => sanitizeHookPayload(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeHookPayload(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function validateHookRecord(hook: Pick<HookRecord, 'event' | 'type' | 'commandOrUrl' | 'timeoutMs' | 'supported' | 'unsupportedReason'>): {
  compatStatus: HookCompatStatus;
  validationErrors: string[];
} {
  const errors: string[] = [];
  if (!hook.event || !String(hook.event).trim()) {
    errors.push('Hook event name is missing.');
  }
  if (!hook.commandOrUrl || !hook.commandOrUrl.trim()) {
    errors.push('Hook command or handler URL is empty.');
  }
  if (typeof hook.timeoutMs === 'number' && (hook.timeoutMs < 100 || hook.timeoutMs > 120000)) {
    errors.push(`Hook timeoutMs (${hook.timeoutMs}) outside allowed range [100..120000].`);
  }
  if (/(^|[\s"'/\\])\.\.[\\/]/.test(hook.commandOrUrl || '')) {
    errors.push('Hook handler contains parent-directory traversal (../) — requires strict review.');
  }

  let compatStatus: HookCompatStatus = 'compatible';
  if (!hook.event || !hook.commandOrUrl?.trim()) {
    compatStatus = 'invalid';
  } else if (!hook.supported) {
    compatStatus = 'unsupported';
  } else if (errors.length > 0 || !ALL_HOOK_EVENTS.includes(hook.event as HookEventName)) {
    compatStatus = 'partial';
    if (!ALL_HOOK_EVENTS.includes(hook.event as HookEventName)) {
      errors.push(`Event "${hook.event}" is preserved but not a built-in Claude Code lifecycle event.`);
    }
  }
  return { compatStatus, validationErrors: errors };
}

export interface RawHookInput {
  event: string;
  matcher?: string;
  type?: string;
  commandOrUrl: string;
  timeoutMs?: number;
  scope: 'user' | 'project' | 'local' | 'plugin' | 'native';
  sourcePath: string;
  sourceLabel?: string;
  pluginName?: string;
  failurePolicy?: HookFailurePolicy;
  envVarNames?: string[];
  dependencies?: string[];
  referencedResources?: string[];
  unknownKeys?: Record<string, unknown>;
  rawConfig?: Record<string, unknown>;
  async?: boolean;
  imported?: boolean;
  importedAt?: number;
}

export function normalizeHookRecords(
  rawHooks: RawHookInput[],
  disabledIds: Set<string> = new Set(),
  trustedIds?: Set<string>
): HookRecord[] {
  return rawHooks.map((h, idx) => {
    const rawType = String(h.type || 'command').toLowerCase();
    const type: HookHandlerType =
      rawType === 'command'
        ? 'command'
        : rawType === 'http'
        ? 'http'
        : rawType === 'prompt'
        ? 'prompt'
        : rawType === 'agent'
        ? 'agent'
        : 'unsupported';
    const isKnownEvent = ALL_HOOK_EVENTS.includes(h.event as HookEventName);
    const typeSupported = SUPPORTED_TYPES.has(type);
    const supported = typeSupported && isKnownEvent;
    const id = `hook_${h.scope}_${computeContentHash(`${h.event}:${h.matcher || ''}:${h.commandOrUrl}:${h.sourcePath}:${idx}`)}`;
    const timeoutMs = h.timeoutMs && h.timeoutMs > 0 ? Math.min(h.timeoutMs, 120000) : 15000;
    const redactedCmd = redactSecrets(h.commandOrUrl || '');
    const validation = validateHookRecord({
      event: h.event,
      type,
      commandOrUrl: redactedCmd,
      timeoutMs,
      supported,
    });

    return {
      id,
      event: h.event,
      matcher: h.matcher || undefined,
      type,
      commandOrUrl: redactedCmd,
      timeoutMs,
      scope: h.scope,
      sourcePath: h.sourcePath,
      sourceLabel: h.sourceLabel || (h.pluginName ? `Plugin: ${h.pluginName}` : h.scope),
      pluginName: h.pluginName,
      enabled: !disabledIds.has(id),
      // Backward compatible: when trustedIds is provided, enforce explicit trust strictly.
      trusted: trustedIds ? trustedIds.has(id) : undefined,
      supported,
      unsupportedReason: supported
        ? undefined
        : !isKnownEvent
        ? `Event "${h.event}" is preserved verbatim for visibility but is not a built-in Claude Code lifecycle event.`
        : `Hook type "${rawType}" is parsed for visibility but not natively executable yet (only "command" hooks execute via Local Companion Bridge).`,
      failurePolicy: h.failurePolicy || 'optional',
      envVarNames: h.envVarNames && h.envVarNames.length > 0 ? Array.from(new Set(h.envVarNames)) : undefined,
      dependencies: h.dependencies,
      referencedResources: h.referencedResources,
      compatStatus: validation.compatStatus,
      validationErrors: validation.validationErrors.length > 0 ? validation.validationErrors : undefined,
      unknownKeys: h.unknownKeys,
      rawConfig: h.rawConfig,
      imported: h.imported,
      importedAt: h.importedAt,
      async: h.async,
      order: idx,
    };
  });
}

/**
 * Parses a Claude Code `settings.json` / `settings.local.json` / `hooks/hooks.json` string
 * into validated HookRecord entries. NEVER executes hooks and ALWAYS marks imported hooks `trusted: false`.
 */
export function parseHooksFromSettingsJson(
  rawJson: string,
  options: {
    scope: 'user' | 'project' | 'local' | 'plugin';
    sourcePath: string;
    sourceLabel?: string;
    pluginName?: string;
    disabledIds?: Set<string>;
    trustedIds?: Set<string>;
    imported?: boolean;
  }
): { hooks: HookRecord[]; errors: string[]; redactedEnvKeys: string[] } {
  const errors: string[] = [];
  const redactedEnvKeys = new Set<string>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      hooks: [],
      errors: [`Invalid JSON in hook configuration: ${err instanceof Error ? err.message : String(err)}`],
      redactedEnvKeys: [],
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { hooks: [], errors: ['Hook configuration must be a JSON object.'], redactedEnvKeys: [] };
  }

  const rootObj = parsed as Record<string, unknown>;
  const topLevelEnvObj =
    rootObj.env && typeof rootObj.env === 'object' && !Array.isArray(rootObj.env)
      ? (rootObj.env as Record<string, unknown>)
      : undefined;
  const topLevelEnvKeys = topLevelEnvObj ? Object.keys(topLevelEnvObj) : [];
  topLevelEnvKeys.forEach((k) => redactedEnvKeys.add(k));

  const rawHooksMap =
    rootObj.hooks && typeof rootObj.hooks === 'object' && !Array.isArray(rootObj.hooks)
      ? (rootObj.hooks as Record<string, unknown>)
      : rootObj;

  const extracted: RawHookInput[] = [];
  for (const [eventName, entries] of Object.entries(rawHooksMap)) {
    if (!Array.isArray(entries)) {
      if (eventName !== 'hooks' && typeof entries === 'object' && entries !== null) {
        // Non-hook top-level settings key (e.g. env, permissions) — skip cleanly
        if (eventName === 'env') {
          for (const k of Object.keys(entries as Record<string, unknown>)) redactedEnvKeys.add(k);
        }
      }
      continue;
    }
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const eObj = entry as Record<string, unknown>;
      const matcher = typeof eObj.matcher === 'string' && eObj.matcher.trim() ? eObj.matcher.trim() : undefined;
      const innerList = Array.isArray(eObj.hooks)
        ? eObj.hooks
        : eObj.command || eObj.url || eObj.prompt || eObj.agent
        ? [eObj]
        : [];
      for (const inner of innerList) {
        if (!inner || typeof inner !== 'object') continue;
        const h = inner as Record<string, unknown>;
        const rawType = typeof h.type === 'string' ? h.type : h.url ? 'http' : h.prompt ? 'prompt' : h.agent ? 'agent' : 'command';
        const commandOrUrl =
          typeof h.command === 'string'
            ? h.command
            : typeof h.url === 'string'
            ? h.url
            : typeof h.prompt === 'string'
            ? h.prompt
            : typeof h.agent === 'string'
            ? h.agent
            : '';
        if (!commandOrUrl.trim()) {
          errors.push(`Skipped empty hook entry under event "${eventName}".`);
          continue;
        }
        const envObj = h.env && typeof h.env === 'object' && !Array.isArray(h.env) ? (h.env as Record<string, unknown>) : undefined;
        const handlerEnvKeys = envObj ? Object.keys(envObj) : [];
        handlerEnvKeys.forEach((k) => redactedEnvKeys.add(k));
        const envVarNames = Array.from(new Set([...topLevelEnvKeys, ...handlerEnvKeys]));

        const timeoutMs =
          typeof h.timeout === 'number' && Number.isFinite(h.timeout)
            ? h.timeout * 1000
            : typeof h.timeoutMs === 'number' && Number.isFinite(h.timeoutMs)
            ? h.timeoutMs
            : undefined;

        const failurePolicy: HookFailurePolicy =
          h.failurePolicy === 'required' || h.required === true
            ? 'required'
            : h.failurePolicy === 'blocking' || h.blocking === true
            ? 'blocking'
            : 'optional';

        // Sanitize rawConfig so env secret values are NEVER persisted
        const sanitizedRaw: Record<string, unknown> = { ...h };
        if (envObj) {
          sanitizedRaw.env = Object.fromEntries(envVarNames.map((k) => [k, '[REDACTED]']));
        }
        if (typeof sanitizedRaw.command === 'string') {
          sanitizedRaw.command = redactSecrets(sanitizedRaw.command);
        }

        extracted.push({
          event: eventName,
          matcher,
          type: rawType,
          commandOrUrl,
          timeoutMs,
          scope: options.scope,
          sourcePath: options.sourcePath,
          sourceLabel: options.sourceLabel,
          pluginName: options.pluginName,
          failurePolicy,
          envVarNames,
          async: h.async === true,
          unknownKeys: extractUnknownKeys(h),
          rawConfig: sanitizedRaw,
          imported: options.imported,
          importedAt: options.imported ? Date.now() : undefined,
        });
      }
    }
  }

  // Always pass a Set (even empty) so parsed/imported hooks default to trusted: false
  const trustedSet = options.trustedIds ?? new Set<string>();
  const hooks = normalizeHookRecords(extracted, options.disabledIds ?? new Set(), trustedSet);
  return { hooks, errors, redactedEnvKeys: Array.from(redactedEnvKeys).sort() };
}

/**
 * Merges hooks across scopes with deterministic ordering (`local > project > user > plugin > native`).
 * Flags conflicting duplicate `(event, matcher, commandOrUrl)` entries without silently discarding sources.
 */
export function mergeAndDeduplicateHooks(
  hooks: HookRecord[],
  disabledIds: string[] = [],
  trustedIds: string[] = []
): HookRecord[] {
  const disabledSet = new Set(disabledIds);
  const trustedSet = new Set(trustedIds);
  const bySignature = new Map<string, HookRecord>();
  const seenKeys = new Map<string, number>();

  for (const h of hooks) {
    const sig = `${h.event}:${h.matcher || '*'}:${h.commandOrUrl}`;
    const next: HookRecord = {
      ...h,
      enabled: !disabledSet.has(h.id) && h.enabled !== false,
      trusted: trustedSet.has(h.id) || h.trusted === true,
    };
    const count = (seenKeys.get(sig) || 0) + 1;
    seenKeys.set(sig, count);

    const existing = bySignature.get(sig);
    if (!existing) {
      bySignature.set(sig, next);
      continue;
    }

    const existingPrio = SCOPE_PRIORITY[existing.scope] || 0;
    const nextPrio = SCOPE_PRIORITY[next.scope] || 0;
    if (nextPrio > existingPrio) {
      bySignature.set(sig, {
        ...next,
        conflictWarning: `Overrides lower-scope duplicate from ${existing.sourcePath} (${existing.scope}).`,
      });
    } else if (existing.id !== next.id) {
      // Keep both if scope is identical or lower so conflicting definitions aren't silently dropped
      bySignature.set(next.id, {
        ...next,
        conflictWarning: `Duplicate matcher/command also defined in ${existing.sourcePath} (${existing.scope}).`,
      });
    }
  }

  return Array.from(bySignature.values())
    .sort((a, b) => {
      const pDiff = (SCOPE_PRIORITY[b.scope] || 0) - (SCOPE_PRIORITY[a.scope] || 0);
      if (pDiff !== 0) return pDiff;
      return a.order - b.order;
    })
    .map((h, idx) => ({ ...h, order: idx }));
}

export function matchesHookMatcher(matcher: string | undefined, target: string | undefined): boolean {
  if (!matcher || matcher === '*' || matcher.trim() === '') return true;
  if (!target) return false;
  const m = matcher.trim();
  // Support pipe-delimited alternatives like "Edit|Write"
  if (m.includes('|') && !m.startsWith('^')) {
    return m.split('|').some((part) => matchesHookMatcher(part.trim(), target));
  }
  try {
    return new RegExp(`^(?:${m})$`, 'i').test(target);
  } catch {
    return target.toLowerCase().includes(m.toLowerCase());
  }
}

/**
 * Interprets structured Claude Code JSON hook outputs safely.
 * NEVER treats arbitrary plain text as a security decision.
 */
export function parseHookOutput(
  stdout: string,
  stderr: string,
  exitCode: number,
  event: string
): HookStructuredDecision | undefined {
  const trimmed = (stdout || '').trim();
  if (exitCode === 2 && (event === 'PreToolUse' || event === 'UserPromptSubmit' || event === 'PermissionRequest')) {
    return {
      decision: 'block',
      continue: false,
      stopReason: redactSecrets((stderr || '').trim()) || `Blocked by ${event} hook (exit 2)`,
    };
  }
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const obj = parsed as Record<string, unknown>;
  const specific =
    obj.hookSpecificOutput && typeof obj.hookSpecificOutput === 'object' && !Array.isArray(obj.hookSpecificOutput)
      ? (obj.hookSpecificOutput as Record<string, unknown>)
      : undefined;

  const rawDecision = String(obj.decision || '').toLowerCase();
  const decision: HookStructuredDecision['decision'] =
    rawDecision === 'allow' || rawDecision === 'deny' || rawDecision === 'ask' || rawDecision === 'block'
      ? rawDecision
      : undefined;

  const rawPermDecision = String(specific?.permissionDecision || '').toLowerCase();
  const permissionDecision: HookStructuredDecision['permissionDecision'] =
    rawPermDecision === 'allow' || rawPermDecision === 'deny' || rawPermDecision === 'ask'
      ? rawPermDecision
      : undefined;

  const updatedInput =
    specific?.updatedInput && typeof specific.updatedInput === 'object' && !Array.isArray(specific.updatedInput)
      ? (sanitizeHookPayload(specific.updatedInput) as Record<string, unknown>)
      : undefined;

  const result: HookStructuredDecision = {
    ...(decision ? { decision } : {}),
    ...(typeof obj.continue === 'boolean' ? { continue: obj.continue } : {}),
    ...(typeof obj.stopReason === 'string' ? { stopReason: redactSecrets(obj.stopReason) } : {}),
    ...(permissionDecision ? { permissionDecision } : {}),
    ...(typeof specific?.permissionDecisionReason === 'string'
      ? { permissionDecisionReason: redactSecrets(specific.permissionDecisionReason) }
      : {}),
    ...(updatedInput ? { updatedInput } : {}),
    ...(typeof specific?.additionalContext === 'string'
      ? { additionalContext: redactSecrets(specific.additionalContext).slice(0, 2000) }
      : typeof obj.additionalContext === 'string'
      ? { additionalContext: redactSecrets(obj.additionalContext).slice(0, 2000) }
      : {}),
    ...(typeof obj.systemMessage === 'string'
      ? { systemMessage: redactSecrets(obj.systemMessage).slice(0, 1000) }
      : {}),
    raw: sanitizeHookPayload(obj) as Record<string, unknown>,
  };

  return Object.keys(result).length > 1 ? result : undefined;
}

export interface HookDispatchContext {
  event: HookEventName | string;
  eventId?: string;
  sessionId?: string;
  workspaceId?: string;
  executionId?: string;
  origin?: ExecutionOrigin;
  toolName?: string;
  agentId?: string;
  commandId?: string;
  permissionMode?: PermissionMode;
  /** If true, a global security denial is already active and no hook may override it. */
  globalSecurityDenied?: boolean;
  payload: Record<string, unknown>;
}

export interface HookRunnerResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  error?: string;
}

export interface HookDispatchResult {
  event: string;
  eventId: string;
  blocked: boolean;
  stopped: boolean;
  needsPermission: boolean;
  blockReason?: string;
  additionalContext: string[];
  systemMessages: string[];
  updatedInput?: Record<string, unknown>;
  logs: HookExecutionLog[];
}

export async function dispatchHooks(params: {
  hooks: HookRecord[];
  context: HookDispatchContext;
  runCommandHook: (hook: HookRecord, stdinJson: string, timeoutMs: number, signal?: AbortSignal) => Promise<HookRunnerResult>;
  allowExecution?: boolean;
  /** When true, hooks with `trusted !== true` are blocked with status `'untrusted'`. */
  requireTrust?: boolean;
  signal?: AbortSignal;
}): Promise<HookDispatchResult> {
  const { hooks, context, runCommandHook, allowExecution = true, requireTrust = false, signal } = params;
  const eventId = context.eventId || `ev_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  if (activeDispatchDepth >= MAX_RECURSION_DEPTH) {
    return {
      event: context.event,
      eventId,
      blocked: false,
      stopped: false,
      needsPermission: false,
      additionalContext: [],
      systemMessages: ['Skipped nested hook dispatch (recursion guard triggered).'],
      logs: [],
    };
  }

  const targetMatcher = context.toolName ?? context.commandId ?? context.agentId;
  const matching = hooks
    .filter((h) => h.enabled && h.event === context.event)
    .filter((h) => matchesHookMatcher(h.matcher, targetMatcher))
    .sort((a, b) => a.order - b.order)
    .slice(0, MAX_MATCHING_HOOKS_PER_EVENT);

  const logs: HookExecutionLog[] = [];
  const additionalContext: string[] = [];
  const systemMessages: string[] = [];
  let updatedInput: Record<string, unknown> | undefined;
  let blocked = Boolean(context.globalSecurityDenied);
  let stopped = false;
  let needsPermission = false;
  let blockReason: string | undefined = context.globalSecurityDenied
    ? 'Action denied by global security policy (hooks cannot override).'
    : undefined;

  const sanitizedPayload = sanitizeHookPayload(context.payload) as Record<string, unknown>;
  const stdinJson = JSON.stringify({
    event_id: eventId,
    hook_event_name: context.event,
    session_id: context.sessionId,
    workspace_id: context.workspaceId,
    execution_id: context.executionId,
    origin: context.origin,
    tool_name: context.toolName,
    agent_id: context.agentId,
    command_id: context.commandId,
    permission_mode: context.permissionMode,
    ...sanitizedPayload,
  });

  activeDispatchDepth++;
  try {
    for (const hook of matching) {
      const start = Date.now();
      const preview = redactSecrets(hook.commandOrUrl).slice(0, 140);
      const baseLog = {
        id: `hlog_${eventId}_${hook.id.slice(-6)}_${start}`,
        hookId: hook.id,
        eventId,
        event: hook.event,
        matcher: hook.matcher,
        commandPreview: preview,
        sourcePath: hook.sourcePath,
        origin: context.origin,
        workspaceId: context.workspaceId,
        executionId: context.executionId,
        startedAt: start,
        timestamp: start,
      };

      // Cancellation check
      if (signal?.aborted) {
        logs.push({
          ...baseLog,
          status: 'cancelled',
          durationMs: 0,
          completedAt: start,
          reason: 'Hook dispatch cancelled via AbortSignal.',
        });
        break;
      }

      // Recursion guard per hook ID
      if (activeHookStack.has(hook.id)) {
        logs.push({
          ...baseLog,
          status: 'skipped',
          durationMs: 0,
          completedAt: start,
          reason: 'Skipped recursive hook re-entry.',
        });
        continue;
      }

      if (!hook.supported) {
        logs.push({
          ...baseLog,
          status: 'unsupported',
          durationMs: 0,
          completedAt: start,
          reason: hook.unsupportedReason,
        });
        continue;
      }

      // Trust gate: never execute explicitly untrusted hooks (or non-trusted when requireTrust=true)
      if (hook.trusted === false || (requireTrust && hook.trusted !== true)) {
        logs.push({
          ...baseLog,
          status: 'untrusted',
          durationMs: 0,
          completedAt: start,
          reason: 'Hook is awaiting explicit trust in Extensions → Hooks before execution.',
        });
        continue;
      }

      // Shared Permission Engine check
      if (context.permissionMode) {
        const perm = evaluateExtensionAction({
          subsystem: 'hook',
          actionName: `${hook.event}:${preview}`,
          mode: context.permissionMode,
          enabled: hook.enabled,
          trusted: true,
        });
        if (perm.decision === 'deny') {
          logs.push({
            ...baseLog,
            status: 'denied',
            permissionDecision: 'deny',
            durationMs: 0,
            completedAt: start,
            reason: perm.reason,
          });
          if (hook.failurePolicy === 'required' || hook.failurePolicy === 'blocking') {
            blocked = true;
            blockReason = blockReason || perm.reason;
            break;
          }
          continue;
        }
      }

      if (!allowExecution) {
        logs.push({
          ...baseLog,
          status: 'skipped',
          durationMs: 0,
          completedAt: start,
          reason: 'Hook execution unavailable (Local Companion Bridge disconnected).',
        });
        continue;
      }

      activeHookStack.add(hook.id);
      try {
        const res = await runCommandHook(hook, stdinJson, hook.timeoutMs || 15000, signal);
        const completedAt = Date.now();
        const durationMs = completedAt - start;
        const safeOut = redactSecrets(res.stdout || '').slice(0, 2000);
        const safeErr = redactSecrets(res.stderr || '').slice(0, 2000);

        if (res.timedOut) {
          logs.push({
            ...baseLog,
            status: 'timeout',
            exitCode: res.exitCode,
            stdout: safeOut,
            stderr: safeErr || 'Hook timed out',
            durationMs,
            completedAt,
            reason: `Timed out after ${hook.timeoutMs || 15000}ms`,
          });
          if (hook.failurePolicy === 'required' || hook.failurePolicy === 'blocking') {
            blocked = true;
            blockReason = blockReason || `Required hook ${hook.event} timed out.`;
            break;
          }
          continue;
        }

        const structured = parseHookOutput(res.stdout || '', res.stderr || '', res.exitCode, context.event);
        if (structured?.additionalContext) additionalContext.push(structured.additionalContext);
        if (structured?.systemMessage) systemMessages.push(structured.systemMessage);
        if (structured?.updatedInput && !context.globalSecurityDenied) {
          updatedInput = { ...(updatedInput || {}), ...structured.updatedInput };
        }
        if (structured?.continue === false) {
          stopped = true;
          blockReason = blockReason || structured.stopReason || `Stopped by ${context.event} hook.`;
        }

        const isBlockingDeny =
          (res.exitCode === 2 &&
            (context.event === 'PreToolUse' || context.event === 'UserPromptSubmit' || context.event === 'PermissionRequest')) ||
          structured?.decision === 'block' ||
          structured?.decision === 'deny' ||
          structured?.permissionDecision === 'deny';

        const isAsk =
          !context.globalSecurityDenied &&
          (structured?.decision === 'ask' || structured?.permissionDecision === 'ask');

        if (isBlockingDeny) {
          blocked = true;
          blockReason =
            blockReason ||
            structured?.permissionDecisionReason ||
            structured?.stopReason ||
            safeErr.trim() ||
            `Blocked by ${context.event} hook`;
          logs.push({
            ...baseLog,
            status: 'blocked',
            exitCode: res.exitCode,
            stdout: safeOut,
            stderr: safeErr,
            permissionDecision: 'deny',
            structuredDecision: structured,
            durationMs,
            completedAt,
            reason: blockReason,
          });
          break;
        }

        if (isAsk) {
          needsPermission = true;
          blockReason =
            blockReason ||
            structured?.permissionDecisionReason ||
            `Approval requested by ${context.event} hook.`;
        }

        if (res.exitCode !== 0 || res.error) {
          logs.push({
            ...baseLog,
            status: 'error',
            exitCode: res.exitCode,
            stdout: safeOut,
            stderr: safeErr || redactSecrets(res.error || ''),
            structuredDecision: structured,
            durationMs,
            completedAt,
            reason: safeErr || res.error,
          });
          if (hook.failurePolicy === 'required' || hook.failurePolicy === 'blocking') {
            blocked = true;
            blockReason = blockReason || `Required hook ${hook.event} failed (exit ${res.exitCode}).`;
            break;
          }
        } else {
          logs.push({
            ...baseLog,
            status: 'ok',
            exitCode: 0,
            stdout: safeOut,
            stderr: safeErr,
            // Never record hook 'allow' as overriding a global security denial
            permissionDecision: context.globalSecurityDenied ? 'deny' : structured?.permissionDecision,
            structuredDecision: structured,
            durationMs,
            completedAt,
          });
        }
      } catch (err) {
        const completedAt = Date.now();
        const reason = redactSecrets(err instanceof Error ? err.message : String(err));
        logs.push({
          ...baseLog,
          status: signal?.aborted ? 'cancelled' : 'error',
          durationMs: completedAt - start,
          completedAt,
          reason,
        });
        if (hook.failurePolicy === 'required' || hook.failurePolicy === 'blocking') {
          blocked = true;
          blockReason = blockReason || `Required hook ${hook.event} error: ${reason}`;
          break;
        }
      } finally {
        activeHookStack.delete(hook.id);
      }
    }
  } finally {
    activeDispatchDepth = Math.max(0, activeDispatchDepth - 1);
  }

  return {
    event: context.event,
    eventId,
    blocked,
    stopped,
    needsPermission,
    blockReason,
    additionalContext,
    systemMessages,
    updatedInput,
    logs,
  };
}
