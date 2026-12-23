/**
 * Phase 15 — Provider Reliability & Safe Fallback Routing Helpers.
 *
 * Guarantees:
 * - Distinguishes connectivity checks from successful model execution.
 * - Never silently replaces a user's configured provider with an unrelated service.
 * - Never exposes raw API key material.
 */

import { classifyReliabilityError } from './errorEngine.js';
import type { ProviderHealthRecord } from './types.js';

const MAX_HISTORY = 20;

export function createInitialProviderHealth(providerId: string, configured: boolean): ProviderHealthRecord {
  return {
    providerId,
    configured,
    authState: configured ? 'unknown' : 'unconfigured',
    connectivity: 'unknown',
    consecutiveFailures: 0,
    lastCheckedAt: 0,
    history: [],
  };
}

export function computeRetryBackoffMs(attempt: number, baseMs = 1000, maxMs = 30_000): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const raw = Math.min(maxMs, baseMs * Math.pow(2, safeAttempt));
  return Math.round(raw);
}

export function recordProviderOutcome(
  prev: ProviderHealthRecord | undefined,
  params: {
    providerId: string;
    configured: boolean;
    model?: string;
    ok: boolean;
    executionCompleted?: boolean;
    httpStatus?: number;
    latencyMs?: number;
    error?: unknown;
    retryAfterMs?: number;
    now?: number;
  }
): ProviderHealthRecord {
  const now = params.now ?? Date.now();
  const base = prev ?? createInitialProviderHealth(params.providerId, params.configured);

  if (params.ok) {
    const nextHistory = [
      ...base.history.slice(-(MAX_HISTORY - 1)),
      { at: now, ok: true, latencyMs: params.latencyMs, status: params.httpStatus },
    ];
    return {
      ...base,
      providerId: params.providerId,
      model: params.model ?? base.model,
      configured: params.configured,
      authState: params.configured ? 'authenticated' : 'unconfigured',
      connectivity: 'connected',
      // Only mark lastExecutionSucceeded true when an actual model call succeeded, not just a ping!
      lastExecutionSucceeded:
        params.executionCompleted !== undefined ? params.executionCompleted : base.lastExecutionSucceeded,
      consecutiveFailures: 0,
      rateLimitUntil: undefined,
      lastError: undefined,
      lastErrorCategory: undefined,
      lastCheckedAt: now,
      lastLatencyMs: params.latencyMs,
      history: nextHistory,
    };
  }

  const classified = classifyReliabilityError(params.error ?? `HTTP ${params.httpStatus || 500}`, {
    source: `provider:${params.providerId}`,
    httpStatus: params.httpStatus,
  });
  const consecutiveFailures = base.consecutiveFailures + 1;
  const backoffMs =
    classified.category === 'rate_limit'
      ? Math.max(params.retryAfterMs ?? 0, computeRetryBackoffMs(consecutiveFailures, 2000, 60_000))
      : undefined;

  const nextHistory = [
    ...base.history.slice(-(MAX_HISTORY - 1)),
    { at: now, ok: false, latencyMs: params.latencyMs, status: params.httpStatus, note: classified.code },
  ];

  return {
    ...base,
    providerId: params.providerId,
    model: params.model ?? base.model,
    configured: params.configured,
    authState: classified.requiresAuth ? 'auth_required' : base.authState,
    connectivity: classified.category === 'rate_limit' ? 'degraded' : 'unavailable',
    lastExecutionSucceeded:
      params.executionCompleted !== undefined ? false : base.lastExecutionSucceeded,
    consecutiveFailures,
    rateLimitUntil: backoffMs ? now + backoffMs : base.rateLimitUntil,
    lastError: classified.message,
    lastErrorCategory: classified.category,
    lastCheckedAt: now,
    lastLatencyMs: params.latencyMs,
    history: nextHistory,
  };
}

/**
 * Selects the preferred provider or an explicitly user-configured fallback.
 * Never substitutes an unconfigured or unrelated third-party service.
 */
export function selectConfiguredFallbackProvider(params: {
  preferredProviderId: string;
  configuredFallbackIds: string[];
  healthById: Record<string, ProviderHealthRecord | undefined>;
  now?: number;
}): { providerId: string | null; usedFallback: boolean; reason: string } {
  const now = params.now ?? Date.now();
  const isUsable = (id: string): { usable: boolean; reason?: string } => {
    const h = params.healthById[id];
    if (!h || !h.configured) return { usable: false, reason: 'not configured' };
    if (h.authState === 'auth_required') return { usable: false, reason: 'authentication required' };
    if (h.rateLimitUntil && h.rateLimitUntil > now) return { usable: false, reason: 'rate-limit cooldown active' };
    if (h.connectivity === 'unavailable' && h.consecutiveFailures >= 3) {
      return { usable: false, reason: 'consecutive failures' };
    }
    return { usable: true };
  };

  const primaryCheck = isUsable(params.preferredProviderId);
  if (primaryCheck.usable) {
    return {
      providerId: params.preferredProviderId,
      usedFallback: false,
      reason: 'Primary configured provider available.',
    };
  }

  for (const fallbackId of params.configuredFallbackIds) {
    if (fallbackId === params.preferredProviderId) continue;
    if (isUsable(fallbackId).usable) {
      return {
        providerId: fallbackId,
        usedFallback: true,
        reason: `Primary ${params.preferredProviderId} unavailable (${primaryCheck.reason}); routed to user-configured fallback ${fallbackId}.`,
      };
    }
  }

  return {
    providerId: null,
    usedFallback: false,
    reason: `Primary ${params.preferredProviderId} unavailable (${primaryCheck.reason}) and no user-configured fallback is ready.`,
  };
}

export function validateProviderTextResponse(raw: unknown): { ok: boolean; text: string; error?: string } {
  if (typeof raw !== 'string') {
    return { ok: false, text: '', error: 'Provider returned non-string response.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, text: '', error: 'Provider returned an empty response.' };
  }
  if (/^\s*<!doctype html|^\s*<html/i.test(trimmed)) {
    return { ok: false, text: '', error: 'Provider returned an HTML error page instead of model output.' };
  }
  return { ok: true, text: raw };
}
