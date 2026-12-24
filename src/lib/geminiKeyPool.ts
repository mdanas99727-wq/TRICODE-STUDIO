import {
  GeminiKeyEntry,
  GeminiKeyHealth,
  GeminiKeyPoolConfig,
  GeminiSharedModelOverload,
} from '../shared/types';
import { sanitizeApiKey } from './urlUtils';

export const DEFAULT_GEMINI_POOL: GeminiKeyPoolConfig = {
  keys: [],
  strategy: 'failover',
  autoFallbackToFreeLlm: false,
  lastRoundRobinIndex: -1,
};

/**
 * Current YYYY-MM-DD in America/Los_Angeles (Gemini daily quotas reset at midnight PT).
 */
export function getPacificDayKey(nowMs = Date.now()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(nowMs));
    const y = parts.find((p) => p.type === 'year')?.value || '1970';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
}

/**
 * Compute epoch timestamp (ms) for the next midnight in America/Los_Angeles (handles PST/PDT).
 */
export function getNextMidnightPacificMs(nowMs = Date.now()): number {
  const currentDay = getPacificDayKey(nowMs);
  // Step forward in 30-minute increments up to 26 hours to find the exact PT day rollover
  const step = 30 * 60 * 1000;
  let cursor = nowMs + step;
  const max = nowMs + 26 * 60 * 60 * 1000;
  while (cursor <= max && getPacificDayKey(cursor) === currentDay) {
    cursor += step;
  }
  // Refine to the minute
  let lo = cursor - step;
  let hi = cursor;
  while (hi - lo > 60 * 1000) {
    const mid = Math.floor((lo + hi) / 2);
    if (getPacificDayKey(mid) === currentDay) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return hi;
}

/**
 * Mask a Gemini API key safely (last 4 characters only, never exposes prefix or full key).
 */
export function maskGeminiKey(rawKey?: string): string {
  const clean = sanitizeApiKey(rawKey);
  if (!clean) return '••••';
  if (clean.length <= 4) return `••••${clean}`;
  return `••••${clean.slice(-4)}`;
}

export function createGeminiKeyEntry(
  rawKey: string,
  opts?: { label?: string; priorityOrder?: number; projectTag?: string; id?: string }
): GeminiKeyEntry {
  const clean = sanitizeApiKey(rawKey);
  const priority = opts?.priorityOrder ?? 0;
  return {
    id: opts?.id || `gkey_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    label: (opts?.label || '').trim() || `Key #${priority + 1}`,
    projectTag: opts?.projectTag?.trim() || undefined,
    apiKey: clean,
    enabled: true,
    priorityOrder: priority,
    health: 'untested',
    requestsToday: 0,
    requestsDayKey: getPacificDayKey(),
    failCount: 0,
  };
}

/**
 * Normalize priority ordering so keys always have contiguous 0..N-1 priorityOrder values.
 */
export function normalizeKeyPriorities(keys: GeminiKeyEntry[]): GeminiKeyEntry[] {
  return [...keys]
    .sort((a, b) => a.priorityOrder - b.priorityOrder)
    .map((k, idx) => ({ ...k, priorityOrder: idx }));
}

/**
 * Migrate a legacy single saved Gemini API key into Key #1 without losing existing user data.
 */
export function migrateLegacyGeminiKey(
  legacyKey: string | undefined,
  existingPool?: GeminiKeyPoolConfig | null
): GeminiKeyPoolConfig {
  const pool: GeminiKeyPoolConfig = existingPool
    ? {
        ...DEFAULT_GEMINI_POOL,
        ...existingPool,
        keys: Array.isArray(existingPool.keys)
          ? normalizeKeyPriorities(
              existingPool.keys
                .map((k) => ({ ...k, apiKey: sanitizeApiKey(k.apiKey) }))
                .filter((k) => Boolean(k.apiKey))
            )
          : [],
      }
    : { ...DEFAULT_GEMINI_POOL, keys: [] };

  const cleanLegacy = sanitizeApiKey(legacyKey);
  if (cleanLegacy && !pool.keys.some((k) => k.apiKey === cleanLegacy)) {
    const migrated = createGeminiKeyEntry(cleanLegacy, {
      id: 'gkey_migrated_1',
      label: pool.keys.length === 0 ? 'Primary — Key #1' : `Imported Key #${pool.keys.length + 1}`,
      priorityOrder: pool.keys.length === 0 ? -1 : pool.keys.length,
    });
    pool.keys = normalizeKeyPriorities([migrated, ...pool.keys]);
    if (!pool.activeKeyId) {
      pool.activeKeyId = pool.keys[0]?.id;
    }
  }
  return pool;
}

/**
 * Parse bulk pasted Gemini keys (one per line, comma/semicolon tolerated), deduplicated.
 */
export function bulkParseGeminiKeys(
  rawText: string,
  existingKeys: GeminiKeyEntry[]
): { added: GeminiKeyEntry[]; duplicates: number; ignored: number } {
  const seen = new Set(existingKeys.map((k) => sanitizeApiKey(k.apiKey)).filter(Boolean));
  const lines = (rawText || '')
    .split(/[\r\n,;]+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const added: GeminiKeyEntry[] = [];
  let duplicates = 0;
  let ignored = 0;

  for (const line of lines) {
    // Allow optional "label: key" or plain key without hardcoded AIza prefix restriction
    const clean = sanitizeApiKey(line);
    if (!clean || clean.length < 8 || clean === 'MY_GEMINI_API_KEY') {
      ignored++;
      continue;
    }
    if (seen.has(clean)) {
      duplicates++;
      continue;
    }
    seen.add(clean);
    const num = existingKeys.length + added.length + 1;
    added.push(
      createGeminiKeyEntry(clean, {
        label: `Key #${num}`,
        priorityOrder: existingKeys.length + added.length,
      })
    );
  }

  return { added, duplicates, ignored };
}

/**
 * Identify duplicate non-empty project tags so the UI can gently warn about shared Google Cloud project quotas.
 */
export function detectDuplicateProjectTags(keys: GeminiKeyEntry[]): Set<string> {
  const counts = new Map<string, number>();
  for (const k of keys) {
    const tag = (k.projectTag || '').trim().toLowerCase();
    if (!tag) continue;
    counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  const dups = new Set<string>();
  for (const [tag, count] of counts.entries()) {
    if (count > 1) dups.add(tag);
  }
  return dups;
}

const MAX_RETRY_AFTER_MS = 32 * 24 * 60 * 60 * 1000;
const MODEL_OVERLOAD_BACKOFF_MS = 15 * 1000;
const MAX_MODEL_OVERLOAD_AUTO_BACKOFF_MS = 5 * 60 * 1000;
const MODEL_OVERLOAD_FAIL_RESET_WINDOW_MS = 15 * 60 * 1000;
const MAX_503_BACKOFF_MS = 60 * 60 * 1000;
export const GEMINI_SHARED_OVERLOAD_STORAGE_KEY = 'tricode_gemini_shared_model_overloads_v1';

export function normalizeModelKey(modelId?: string): string {
  const clean = (modelId || '').trim().toLowerCase();
  return clean || '_default';
}

/**
 * Matches ONLY explicit upstream model-capacity / high-demand overload wording.
 * Generic HTTP 503 "Service Unavailable" without overload text is classified separately.
 */
export function isExplicitModelOverloadMessage(message?: string): boolean {
  const lower = String(message || '').toLowerCase();
  return /currently experiencing high demand|spikes in demand|temporarily overloaded|model is overloaded|\boverloaded\b|\bhigh demand\b/i.test(
    lower
  );
}

/**
 * Narrower check for errors that explicitly attribute HTTP 503 overload to shared model capacity
 * (as opposed to generic "Service overloaded"), justifying a pool-wide model cooldown.
 */
export function isSharedModelCapacityOverloadMessage(message?: string): boolean {
  const lower = String(message || '').toLowerCase();
  return /currently experiencing high demand|spikes in demand|model is overloaded|model overloaded|model.*high demand|\bhigh demand\b/i.test(
    lower
  );
}

export function isServiceUnavailableError(status?: number, message?: string): boolean {
  if (status === 503) return true;
  const lower = String(message || '').toLowerCase();
  return /\bservice unavailable\b|\bstatus["']?\s*[:=]\s*["']?unavailable\b|\b503\b/i.test(lower);
}

export function isModelOverloadError(status?: number, message?: string): boolean {
  if (isExplicitModelOverloadMessage(message)) return true;
  return status === 503 && isExplicitModelOverloadMessage(message);
}

/**
 * Parse a compact duration string like "21h45m52s", "23m49s", "2m59.56s", "7.66s", "1d2h", "500ms".
 */
export function parseDurationMs(raw?: string | null): number | null {
  const s = (raw || '').trim();
  if (!s) return null;
  const fullMatch = s.match(
    /^(?:(\d+(?:\.\d+)?)\s*d(?:ays?)?\s*)?(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*)?(?:(\d+(?:\.\d+)?)\s*m(?:in(?:utes?|s)?)?(?!s)\s*)?(?:(\d+(?:\.\d+)?)\s*s(?:ec(?:onds?|s)?)?\s*)?(?:(\d+(?:\.\d+)?)\s*ms)?$/i
  );
  if (fullMatch && (fullMatch[1] || fullMatch[2] || fullMatch[3] || fullMatch[4] || fullMatch[5])) {
    const days = fullMatch[1] ? Number(fullMatch[1]) : 0;
    const hrs = fullMatch[2] ? Number(fullMatch[2]) : 0;
    const mins = fullMatch[3] ? Number(fullMatch[3]) : 0;
    const secs = fullMatch[4] ? Number(fullMatch[4]) : 0;
    const ms = fullMatch[5] ? Number(fullMatch[5]) : 0;
    const total = days * 86_400_000 + hrs * 3_600_000 + mins * 60_000 + secs * 1000 + ms;
    if (Number.isFinite(total) && total > 0) return Math.min(MAX_RETRY_AFTER_MS, Math.round(total));
  }
  return null;
}

/**
 * Parse Retry-After header, Google RetryInfo delay strings, Groq durations ("2m59.56s", "7.66s"),
 * or long daily reset hints ("21h45m52s") into milliseconds WITHOUT clamping daily windows to 1 hour.
 */
export function parseRetryAfterMs(errorText?: string, retryAfterHeader?: string | null, nowMs = Date.now()): number | null {
  const headerClean = (retryAfterHeader || '').trim();
  if (headerClean) {
    const asNum = Number(headerClean);
    if (Number.isFinite(asNum) && asNum > 0) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.round(asNum * 1000));
    }
    const headerDur = parseDurationMs(headerClean);
    if (headerDur !== null) return headerDur;
    const asDate = Date.parse(headerClean);
    if (Number.isFinite(asDate) && asDate > nowMs) {
      return Math.min(MAX_RETRY_AFTER_MS, asDate - nowMs);
    }
  }

  const txt = errorText || '';
  if (!txt) return null;

  // Match JSON RetryInfo: "retryDelay": "42s" or "42.5s" or "21h45m52s"
  const jsonMatch = txt.match(/retryDelay["']?\s*[:=]\s*["']?([^"',}\s]+)/i);
  if (jsonMatch) {
    const dur = parseDurationMs(jsonMatch[1]);
    if (dur !== null) return dur;
  }

  // Match "Please retry in 21h45m52s", "try again in 2m59.56s", "retry in 7.66s", "retry after 1m 15s"
  const hmMatch = txt.match(
    /(?:retry|try again)\s+(?:in|after)\s+(?:(\d+(?:\.\d+)?)\s*d(?:ays?)?\s*)?(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*)?(?:(\d+(?:\.\d+)?)\s*m(?:in(?:utes?|s)?)?(?!s)\s*)?(?:(\d+(?:\.\d+)?)\s*s(?:ec(?:onds?|s)?)?)?/i
  );
  if (hmMatch && (hmMatch[1] || hmMatch[2] || hmMatch[3] || hmMatch[4])) {
    const days = hmMatch[1] ? Number(hmMatch[1]) : 0;
    const hrs = hmMatch[2] ? Number(hmMatch[2]) : 0;
    const mins = hmMatch[3] ? Number(hmMatch[3]) : 0;
    const secs = hmMatch[4] ? Number(hmMatch[4]) : 0;
    const total = days * 86_400_000 + hrs * 3_600_000 + mins * 60_000 + secs * 1000;
    if (Number.isFinite(total) && total > 0) return Math.min(MAX_RETRY_AFTER_MS, Math.round(total));
  }

  // Match bare standalone compound duration tokens like "21h45m52s" or "2m59.56s"
  const bareCompound = txt.match(/\b(\d+h\d+m(?:\d+(?:\.\d+)?s)?|\d+m\d+(?:\.\d+)?s)\b/i);
  if (bareCompound) {
    const dur = parseDurationMs(bareCompound[1]);
    if (dur !== null) return dur;
  }

  return null;
}

export interface KeyErrorClassification {
  rotate: boolean;
  kind:
    | 'rate_limit'
    | 'daily_quota'
    | 'model_overload'
    | 'service_unavailable'
    | 'no_credits'
    | 'invalid_key'
    | 'needs_verification'
    | 'transient_upstream'
    | 'bad_request'
    | 'abort'
    | 'unknown';
  scope?: 'model' | 'global';
  /** True ONLY for explicit Google model-capacity/high-demand overload (shared across pool). */
  sharedModelScope?: boolean;
  health?: GeminiKeyHealth;
  cooldownUntil?: number;
  retryDelayMs?: number;
  label: string;
  hint?: string;
}

/**
 * Smart error classifier ensuring:
 * - Global key failures (401/403/402) disable the key across all models.
 * - Model quota (429) and 503 high-demand errors are scoped per (keyId, modelId).
 * - Non-key 400 payload errors and user AbortSignal never rotate keys.
 */
export function classifyGeminiKeyError(params: {
  status?: number;
  message?: string;
  modelId?: string;
  aborted?: boolean;
  retryAfterHeader?: string | null;
  priorFailCount?: number;
  nowMs?: number;
}): KeyErrorClassification {
  const nowMs = params.nowMs ?? Date.now();
  const status = params.status;
  const msg = String(params.message || '');
  const lower = msg.toLowerCase();
  const modelLabel = (params.modelId || '').trim() || 'selected Gemini model';

  // Never rotate on user abort / Stop
  if (params.aborted || status === 499 || /abort(?:ed|error)|user cancelled|stopped by/i.test(msg)) {
    return { rotate: false, kind: 'abort', label: 'Aborted' };
  }

  // Never rotate on non-key 400 errors (schema, thought_signature, safety, context length)
  if (
    status === 400 ||
    /thought_signature|thoughtsignature|missing.*signature|invalid_argument|invalid schema|safety|context length|token limit exceeded|prompt is too long/i.test(
      msg
    )
  ) {
    // Special case: Google sometimes returns 400 with API_KEY_INVALID message
    if (/api[_\s]?key[_\s]?invalid|api key not valid/i.test(msg)) {
      return {
        rotate: true,
        scope: 'global',
        kind: 'invalid_key',
        health: 'invalid',
        label: 'Invalid 401',
        hint: 'Check that the key is active in Google AI Studio. Newly created keys can take up to 1 minute to activate.',
      };
    }
    return { rotate: false, kind: 'bad_request', label: 'Unsupported request parameter (400)' };
  }

  // 402 Payment Required / depleted prepay credits (global key failure)
  if (status === 402 || /payment[_\s]?required|insufficient credit|no credits|billing/i.test(lower)) {
    return {
      rotate: true,
      scope: 'global',
      kind: 'no_credits',
      health: 'daily_exhausted',
      cooldownUntil: getNextMidnightPacificMs(nowMs),
      label: 'No Credits (402)',
      hint: 'Depleted credits on this key/project. Add a key from a different Free Tier project.',
    };
  }

  // 401 / API_KEY_INVALID (global key failure)
  if (
    status === 401 ||
    /api[_\s]?key[_\s]?invalid|api key not valid|invalid api key|unauthenticated/i.test(lower)
  ) {
    return {
      rotate: true,
      scope: 'global',
      kind: 'invalid_key',
      health: 'invalid',
      label: 'Invalid API key (401)',
      hint: 'Key was rejected. Verify it in AI Studio (new keys may take ~1 min to activate).',
    };
  }

  // 403 / FREE_TIER_VERIFICATION_REQUIRED / permission denied (global key failure)
  if (
    status === 403 ||
    /free_tier_verification_required|permission[_\s]?denied|caller does not have permission|forbidden/i.test(
      lower
    )
  ) {
    return {
      rotate: true,
      scope: 'global',
      kind: 'needs_verification',
      health: 'needs_verification',
      label: 'Permission / verification required (403)',
      hint: 'Open Google AI Studio (https://aistudio.google.com) to verify this project/key permissions.',
    };
  }

  // 503 explicit model overload / high demand (shared across pool for this modelId only; preserves all keys!)
  // Strictly requires HTTP 503 so generic 500/504 errors containing "high demand" never create a shared cooldown.
  if (status === 503 && isExplicitModelOverloadMessage(msg)) {
    const parsedDelay = parseRetryAfterMs(msg, params.retryAfterHeader, nowMs);
    const failCount = Math.max(0, params.priorFailCount || 0);
    const expBackoff = Math.min(
      MAX_MODEL_OVERLOAD_AUTO_BACKOFF_MS,
      MODEL_OVERLOAD_BACKOFF_MS * Math.pow(2, Math.min(5, failCount))
    );
    const waitMs = parsedDelay !== null ? Math.min(MAX_503_BACKOFF_MS, Math.max(1000, parsedDelay)) : expBackoff;
    const isSharedCapacity = isSharedModelCapacityOverloadMessage(msg);
    return {
      rotate: true,
      scope: 'model',
      sharedModelScope: isSharedCapacity,
      kind: 'model_overload',
      cooldownUntil: nowMs + waitMs,
      retryDelayMs: waitMs,
      label: 'Temporarily overloaded (503)',
      hint: `Model ${modelLabel} is temporarily overloaded (503 high demand). Your API keys remain healthy — switch model or wait until cooldown ends.`,
    };
  }

  // 503 general service temporarily unavailable (scoped per modelId, respects Retry-After/RetryInfo)
  if (isServiceUnavailableError(status, msg)) {
    const parsedDelay = parseRetryAfterMs(msg, params.retryAfterHeader, nowMs);
    const failCount = Math.max(0, params.priorFailCount || 0);
    const expBackoff = Math.min(60 * 1000, MODEL_OVERLOAD_BACKOFF_MS * Math.pow(2, Math.min(2, failCount)));
    const waitMs = parsedDelay !== null ? Math.min(MAX_503_BACKOFF_MS, Math.max(1000, parsedDelay)) : expBackoff;
    return {
      rotate: true,
      scope: 'model',
      kind: 'service_unavailable',
      cooldownUntil: nowMs + waitMs,
      retryDelayMs: waitMs,
      label: 'Service temporarily unavailable (503)',
      hint: `Model ${modelLabel} returned 503 Service Unavailable. This is a temporary upstream service issue, not an exhausted API key.`,
    };
  }

  // 429 Daily quota exhaustion vs transient RPM/TPM cooldown (scoped per modelId!)
  if (
    status === 429 ||
    /resource[_\s]?exhausted|rate[_\s]?limit|too[_\s]?many[_\s]?requests|quota[_\s]?exceeded/i.test(lower)
  ) {
    const parsedDelay = parseRetryAfterMs(msg, params.retryAfterHeader, nowMs);
    const mentionsMinute = /per[_\s]?minute|\brpm\b|\btpm\b|tokens[_\s]?per[_\s]?minute/i.test(lower);
    const mentionsDaily = /per[_\s]?day|\bdaily\b|\brpd\b|requestsperday|quota_exceeded|free_tier_requests.*day/i.test(lower);
    const isLongDailyRetry = parsedDelay !== null && parsedDelay >= 2 * 3_600_000;
    const isDaily = (mentionsDaily || isLongDailyRetry) && !mentionsMinute;
    if (isDaily) {
      const waitUntil = isLongDailyRetry && parsedDelay !== null
        ? nowMs + parsedDelay
        : getNextMidnightPacificMs(nowMs);
      return {
        rotate: true,
        scope: 'model',
        kind: 'daily_quota',
        cooldownUntil: waitUntil,
        retryDelayMs: Math.max(0, waitUntil - nowMs),
        label: 'Daily quota exhausted (429)',
        hint: `Daily quota reached for ${modelLabel} (resets at midnight PT). Other Gemini models remain available.`,
      };
    }
    const failCount = Math.max(0, params.priorFailCount || 0);
    const expBackoff = Math.min(120 * 1000, 30 * 1000 * Math.pow(2, Math.min(2, failCount)));
    const waitMs = parsedDelay ?? expBackoff;
    return {
      rotate: true,
      scope: 'model',
      kind: 'rate_limit',
      cooldownUntil: nowMs + waitMs,
      retryDelayMs: waitMs,
      label: `Model-specific rate limit · ${formatCooldownRemaining(nowMs + waitMs, nowMs)}`,
      hint: `Temporary rate limit (429) on ${modelLabel}. Cooling down for ${formatCooldownRemaining(nowMs + waitMs, nowMs)} while other Gemini models stay ready.`,
    };
  }

  // 500 / 502 / 504 / network timeout before first streamed token (brief per-model backoff)
  if (
    status === 500 ||
    status === 502 ||
    status === 504 ||
    /unavailable|overloaded|timed? ?out|econnreset|fetch failed|network error/i.test(lower)
  ) {
    const parsedDelay = parseRetryAfterMs(msg, params.retryAfterHeader, nowMs);
    const waitMs = parsedDelay !== null ? Math.min(MAX_503_BACKOFF_MS, Math.max(1000, parsedDelay)) : MODEL_OVERLOAD_BACKOFF_MS;
    return {
      rotate: true,
      scope: 'model',
      kind: 'transient_upstream',
      cooldownUntil: nowMs + waitMs,
      retryDelayMs: waitMs,
      label: `Upstream ${status || 'Err'}`,
      hint: `Transient Gemini upstream issue on ${modelLabel}. Retrying next healthy key.`,
    };
  }

  return { rotate: false, kind: 'unknown', label: 'Error' };
}

export function formatModelDisplayName(modelId?: string): string {
  const clean = (modelId || '').trim();
  const lower = clean.toLowerCase();
  if (lower === 'gemini-4-hydrogen') return 'Gemini Hydrogen';
  if (lower === 'gemini-helium') return 'Gemini Helium';
  if (lower === 'gemini-3.5-flash-lite') return 'Gemini 3.5 Flash-Lite';
  return clean || 'Gemini';
}

export function sanitizeSharedOverloadText(raw: string, pool?: GeminiKeyPoolConfig | null): string {
  let out = scrubPoolSecrets(String(raw || ''), pool);
  out = out.replace(/\bAIza[0-9A-Za-z_-]{10,}/g, '[redacted-key]');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  out = out.replace(/\bprojects\/[a-zA-Z0-9._:-]+/gi, 'projects/[redacted]');
  out = out.replace(/\b(project[_\s-]?number|project[_\s-]?id)\s*[:=]\s*["']?[a-zA-Z0-9._-]+["']?/gi, '$1=[redacted]');
  out = out.replace(/\bconsumers\/\d+/gi, 'consumers/[redacted]');
  return out.replace(/\s+/g, ' ').trim().slice(0, 260);
}

export function pruneSharedModelOverloads(
  overloads: Record<string, GeminiSharedModelOverload> | undefined,
  nowMs = Date.now()
): { next: Record<string, GeminiSharedModelOverload> | undefined; changed: boolean } {
  if (!overloads) return { next: undefined, changed: false };
  const kept: Record<string, GeminiSharedModelOverload> = {};
  let changed = false;
  for (const [key, entry] of Object.entries(overloads)) {
    if (
      entry &&
      typeof entry.cooldownUntil === 'number' &&
      Number.isFinite(entry.cooldownUntil) &&
      nowMs < entry.cooldownUntil
    ) {
      kept[normalizeModelKey(key)] = entry;
    } else {
      changed = true;
    }
  }
  const hasAny = Object.keys(kept).length > 0;
  return { next: hasAny ? kept : undefined, changed };
}

export function getActiveSharedModelOverload(
  pool: GeminiKeyPoolConfig,
  modelId?: string,
  nowMs = Date.now()
): GeminiSharedModelOverload | undefined {
  if (!modelId || !pool.sharedModelOverloads) return undefined;
  const entry = pool.sharedModelOverloads[normalizeModelKey(modelId)];
  if (!entry || typeof entry.cooldownUntil !== 'number' || nowMs >= entry.cooldownUntil) {
    return undefined;
  }
  return entry;
}

export function mergeSharedModelOverloads(
  a?: Record<string, GeminiSharedModelOverload>,
  b?: Record<string, GeminiSharedModelOverload>,
  nowMs = Date.now()
): Record<string, GeminiSharedModelOverload> | undefined {
  const combined: Record<string, GeminiSharedModelOverload> = {};
  for (const source of [a, b]) {
    if (!source) continue;
    for (const [rawKey, entry] of Object.entries(source)) {
      if (!entry || typeof entry.cooldownUntil !== 'number' || nowMs >= entry.cooldownUntil) continue;
      const key = normalizeModelKey(rawKey);
      const prev = combined[key];
      if (!prev || entry.cooldownUntil > prev.cooldownUntil || (entry.cooldownUntil === prev.cooldownUntil && entry.updatedAt > prev.updatedAt)) {
        combined[key] = entry;
      }
    }
  }
  return Object.keys(combined).length > 0 ? combined : undefined;
}

/**
 * Safe zero-secret persistence for shared model overload cooldowns across page refreshes.
 * Stores ONLY modelId, cooldownUntil, status, failCount, retryDelay, sanitized message, updatedAt.
 */
export function loadPersistedSharedModelOverloads(
  nowMs = Date.now()
): Record<string, GeminiSharedModelOverload> | undefined {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return undefined;
    const raw = window.localStorage.getItem(GEMINI_SHARED_OVERLOAD_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Record<string, GeminiSharedModelOverload>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const sanitized: Record<string, GeminiSharedModelOverload> = {};
    for (const [key, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue;
      if (typeof entry.cooldownUntil !== 'number' || !Number.isFinite(entry.cooldownUntil) || nowMs >= entry.cooldownUntil) {
        continue;
      }
      const normKey = normalizeModelKey(entry.modelId || key);
      sanitized[normKey] = {
        modelId: String(entry.modelId || normKey).slice(0, 120),
        cooldownUntil: entry.cooldownUntil,
        status: typeof entry.status === 'number' ? entry.status : 503,
        failCount: typeof entry.failCount === 'number' && entry.failCount >= 0 ? Math.floor(entry.failCount) : 1,
        ...(entry.retryDelay ? { retryDelay: String(entry.retryDelay).slice(0, 40) } : {}),
        ...(entry.lastError ? { lastError: sanitizeSharedOverloadText(entry.lastError) } : {}),
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : nowMs,
      };
    }
    return Object.keys(sanitized).length > 0 ? sanitized : undefined;
  } catch {
    return undefined;
  }
}

export function savePersistedSharedModelOverloads(
  overloads: Record<string, GeminiSharedModelOverload> | undefined,
  nowMs = Date.now()
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const { next } = pruneSharedModelOverloads(overloads, nowMs);
    if (!next) {
      window.localStorage.removeItem(GEMINI_SHARED_OVERLOAD_STORAGE_KEY);
      return;
    }
    const clean: Record<string, GeminiSharedModelOverload> = {};
    for (const [k, entry] of Object.entries(next)) {
      clean[k] = {
        modelId: String(entry.modelId || k).slice(0, 120),
        cooldownUntil: entry.cooldownUntil,
        status: typeof entry.status === 'number' ? entry.status : 503,
        failCount: Math.max(0, Math.floor(entry.failCount || 0)),
        ...(entry.retryDelay ? { retryDelay: String(entry.retryDelay).slice(0, 40) } : {}),
        ...(entry.lastError ? { lastError: sanitizeSharedOverloadText(entry.lastError) } : {}),
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : nowMs,
      };
    }
    window.localStorage.setItem(GEMINI_SHARED_OVERLOAD_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota/privacy mode failures
  }
}

/**
 * Record an explicit Google model-overload cooldown shared across the entire Gemini key pool.
 * NEVER disables, cools down, increments failCount, or alters health on any API key.
 * If an active cooldown is already running for this model, preserves it without snowballing backoff.
 */
export function recordSharedModelOverload(
  pool: GeminiKeyPoolConfig,
  params: {
    modelId: string;
    status?: number;
    message?: string;
    retryAfterHeader?: string | null;
    nowMs?: number;
  }
): GeminiKeyPoolConfig {
  const nowMs = params.nowMs ?? Date.now();
  const modelId = (params.modelId || '').trim() || '_default';
  const normModel = normalizeModelKey(modelId);
  const existing = pool.sharedModelOverloads?.[normModel];

  // If a shared cooldown is already active for this model, keep it intact (prevents concurrent
  // requests from repeatedly extending/snowballing the backoff window).
  if (existing && typeof existing.cooldownUntil === 'number' && nowMs < existing.cooldownUntil) {
    return pool;
  }

  const withinResetWindow =
    existing && typeof existing.updatedAt === 'number' && nowMs - existing.updatedAt < MODEL_OVERLOAD_FAIL_RESET_WINDOW_MS;
  const nextFailCount = withinResetWindow ? existing.failCount + 1 : 1;
  const parsedDelay = parseRetryAfterMs(params.message, params.retryAfterHeader, nowMs);
  const autoBackoffMs = Math.min(
    MAX_MODEL_OVERLOAD_AUTO_BACKOFF_MS,
    MODEL_OVERLOAD_BACKOFF_MS * Math.pow(2, Math.min(5, nextFailCount - 1))
  );
  const waitMs =
    parsedDelay !== null
      ? Math.min(MAX_503_BACKOFF_MS, Math.max(1000, parsedDelay))
      : autoBackoffMs;
  const sanitizedMsg = sanitizeSharedOverloadText(params.message || '503 model overloaded (high demand)', pool);
  const nextEntry: GeminiSharedModelOverload = {
    modelId,
    cooldownUntil: nowMs + waitMs,
    status: typeof params.status === 'number' ? params.status : 503,
    failCount: nextFailCount,
    retryDelay: `${Math.round(waitMs / 1000)}s`,
    lastError: sanitizedMsg,
    updatedAt: nowMs,
  };

  return {
    ...pool,
    sharedModelOverloads: {
      ...(pool.sharedModelOverloads || {}),
      [normModel]: nextEntry,
    },
  };
}

export function clearSharedModelOverload(
  pool: GeminiKeyPoolConfig,
  modelId?: string
): GeminiKeyPoolConfig {
  if (!pool.sharedModelOverloads) return pool;
  if (!modelId) {
    return { ...pool, sharedModelOverloads: undefined };
  }
  const normModel = normalizeModelKey(modelId);
  if (!(normModel in pool.sharedModelOverloads)) return pool;
  const copy = { ...pool.sharedModelOverloads };
  delete copy[normModel];
  return {
    ...pool,
    sharedModelOverloads: Object.keys(copy).length > 0 ? copy : undefined,
  };
}

export function formatSharedOverloadBannerMessage(params: {
  modelId?: string;
  healthyKeyCount: number;
  cooldownUntil: number;
}): string {
  const displayName = formatModelDisplayName(params.modelId);
  const count = Math.max(0, params.healthyKeyCount);
  const keyPhrase =
    count === 1 ? 'Your 1 API key remains available.' : `Your ${count} API keys remain available.`;
  let resumeTime: string;
  try {
    resumeTime = new Date(params.cooldownUntil).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    resumeTime = new Date(params.cooldownUntil).toISOString();
  }
  return `${displayName} is temporarily experiencing high demand. ${keyPhrase} Automatic retries are paused until ${resumeTime}.`;
}

/**
 * Promote expired global, per-model, and shared model-overload cooldowns back to usable
 * and roll over Pacific daily counters.
 */
export function refreshPoolCooldowns(pool: GeminiKeyPoolConfig, nowMs = Date.now()): GeminiKeyPoolConfig {
  const today = getPacificDayKey(nowMs);
  let changed = false;
  const keys = pool.keys.map((k) => {
    let next = k;
    if (k.requestsDayKey !== today) {
      changed = true;
      next = { ...next, requestsDayKey: today, requestsToday: 0 };
    }
    if (
      (next.health === 'cooldown' || next.health === 'daily_exhausted') &&
      typeof next.cooldownUntil === 'number' &&
      nowMs >= next.cooldownUntil
    ) {
      changed = true;
      next = {
        ...next,
        health: 'healthy',
        cooldownUntil: undefined,
        failCount: 0,
      };
    }
    if (next.modelCooldowns) {
      let mapChanged = false;
      const kept: Record<string, NonNullable<GeminiKeyEntry['modelCooldowns']>[string]> = {};
      for (const [mKey, entry] of Object.entries(next.modelCooldowns)) {
        if (entry && typeof entry.cooldownUntil === 'number' && nowMs < entry.cooldownUntil) {
          kept[mKey] = entry;
        } else {
          mapChanged = true;
        }
      }
      if (mapChanged) {
        changed = true;
        next = {
          ...next,
          modelCooldowns: Object.keys(kept).length > 0 ? kept : undefined,
        };
      }
    }
    return next;
  });
  const { next: nextSharedOverloads, changed: sharedChanged } = pruneSharedModelOverloads(
    pool.sharedModelOverloads,
    nowMs
  );
  if (!changed && !sharedChanged) return pool;
  return {
    ...pool,
    ...(changed ? { keys } : {}),
    ...(sharedChanged ? { sharedModelOverloads: nextSharedOverloads } : {}),
  };
}

function isKeyGloballyBlocked(k: GeminiKeyEntry, nowMs: number): boolean {
  if (!k.enabled || !sanitizeApiKey(k.apiKey)) return true;
  if (k.health === 'invalid' || k.health === 'needs_verification') return true;
  if (
    (k.health === 'cooldown' || k.health === 'daily_exhausted') &&
    typeof k.cooldownUntil === 'number' &&
    nowMs < k.cooldownUntil
  ) {
    return true;
  }
  return false;
}

function getActiveModelCooldown(
  k: GeminiKeyEntry,
  modelId: string | undefined,
  nowMs: number
): NonNullable<GeminiKeyEntry['modelCooldowns']>[string] | undefined {
  if (!modelId || !k.modelCooldowns) return undefined;
  const entry = k.modelCooldowns[normalizeModelKey(modelId)];
  if (!entry || typeof entry.cooldownUntil !== 'number' || nowMs >= entry.cooldownUntil) {
    return undefined;
  }
  return entry;
}

/**
 * Return ordered candidate keys ready to try for the given modelId.
 * - An active shared model-overload cooldown pauses ALL automatic rotation for that model only.
 * - Per-model cooldowns (429 / 503) on another model never block this model.
 */
export function selectCandidateKeys(
  pool: GeminiKeyPoolConfig,
  nowMs = Date.now(),
  modelId?: string
): { candidates: GeminiKeyEntry[]; refreshedPool: GeminiKeyPoolConfig } {
  const refreshedPool = refreshPoolCooldowns(pool, nowMs);
  if (modelId && getActiveSharedModelOverload(refreshedPool, modelId, nowMs)) {
    return { candidates: [], refreshedPool };
  }
  const ordered = normalizeKeyPriorities(refreshedPool.keys);
  const eligible = ordered.filter((k) => {
    if (isKeyGloballyBlocked(k, nowMs)) return false;
    if (modelId && getActiveModelCooldown(k, modelId, nowMs)) return false;
    return true;
  });

  if (eligible.length <= 1 || refreshedPool.strategy !== 'round-robin') {
    return { candidates: eligible, refreshedPool };
  }

  const startIdx = (refreshedPool.lastRoundRobinIndex + 1) % eligible.length;
  const rotated = [...eligible.slice(startIdx), ...eligible.slice(0, startIdx)];
  return { candidates: rotated, refreshedPool };
}

export function markKeySuccess(
  pool: GeminiKeyPoolConfig,
  keyId: string,
  nowMs = Date.now(),
  advanceRoundRobin = true,
  modelId?: string,
  options?: { clearSharedOverload?: boolean }
): GeminiKeyPoolConfig {
  const today = getPacificDayKey(nowMs);
  const normModel = modelId ? normalizeModelKey(modelId) : undefined;
  const keys = pool.keys.map((k) => {
    if (k.id !== keyId) return k;
    const reqs = k.requestsDayKey === today ? k.requestsToday + 1 : 1;
    let nextModelCooldowns = k.modelCooldowns;
    if (normModel && nextModelCooldowns && nextModelCooldowns[normModel]) {
      const copy = { ...nextModelCooldowns };
      delete copy[normModel];
      nextModelCooldowns = Object.keys(copy).length > 0 ? copy : undefined;
    }
    return {
      ...k,
      health: 'healthy' as GeminiKeyHealth,
      cooldownUntil: undefined,
      modelCooldowns: nextModelCooldowns,
      lastError: undefined,
      lastStatus: 200,
      lastUsedAt: nowMs,
      requestsToday: reqs,
      requestsDayKey: today,
      failCount: 0,
    };
  });
  const orderedEligible = normalizeKeyPriorities(keys).filter(
    (k) => k.enabled && k.health !== 'invalid' && k.health !== 'needs_verification'
  );
  const usedEligibleIdx = orderedEligible.findIndex((k) => k.id === keyId);
  // Preserve sharedModelOverloads on ordinary success so an older in-flight request completing
  // cannot erase a newer shared cooldown recorded by a concurrent sibling request.
  const basePool =
    options?.clearSharedOverload && modelId ? clearSharedModelOverload(pool, modelId) : pool;
  return {
    ...basePool,
    keys,
    activeKeyId: keyId,
    lastRoundRobinIndex:
      advanceRoundRobin && pool.strategy === 'round-robin' && usedEligibleIdx >= 0
        ? usedEligibleIdx
        : pool.lastRoundRobinIndex,
  };
}

export function markKeyFailure(
  pool: GeminiKeyPoolConfig,
  keyId: string,
  classification: KeyErrorClassification,
  rawError: string,
  status?: number,
  nowMs = Date.now(),
  modelId?: string
): GeminiKeyPoolConfig {
  // Explicit Google HTTP 503 model-capacity overload applies at the MODEL level across the whole pool.
  // Never disable, poison, cool down, or increment failCount on any individual API key.
  if (classification.kind === 'model_overload' && classification.sharedModelScope && status === 503 && modelId) {
    return recordSharedModelOverload(pool, {
      modelId,
      status: 503,
      message: rawError,
      retryAfterHeader:
        classification.retryDelayMs !== undefined
          ? `${Math.max(1, Math.round(classification.retryDelayMs / 1000))}`
          : undefined,
      nowMs,
    });
  }

  const scrubbed = scrubPoolSecrets(rawError, pool).slice(0, 260);
  const today = getPacificDayKey(nowMs);
  const isModelScoped =
    classification.scope === 'model' ||
    classification.kind === 'rate_limit' ||
    classification.kind === 'daily_quota' ||
    classification.kind === 'model_overload' ||
    classification.kind === 'service_unavailable' ||
    classification.kind === 'transient_upstream';
  const normModel = normalizeModelKey(modelId);

  const keys = pool.keys.map((k) => {
    if (k.id !== keyId) return k;
    const reqs = k.requestsDayKey === today ? k.requestsToday + 1 : 1;

    if (isModelScoped && classification.cooldownUntil) {
      const entryKind: NonNullable<GeminiKeyEntry['modelCooldowns']>[string]['kind'] =
        classification.kind === 'daily_quota'
          ? 'daily_quota'
          : classification.kind === 'model_overload'
          ? 'model_overload'
          : classification.kind === 'service_unavailable'
          ? 'service_unavailable'
          : classification.kind === 'transient_upstream'
          ? 'transient_upstream'
          : 'rate_limit';
      const nextModelCooldowns = {
        ...(k.modelCooldowns || {}),
        [normModel]: {
          cooldownUntil: classification.cooldownUntil,
          kind: entryKind,
          lastError: scrubbed,
          lastStatus: status,
          ...(classification.retryDelayMs !== undefined
            ? { retryDelay: `${Math.round(classification.retryDelayMs / 1000)}s` }
            : {}),
        },
      };
      // Preserve global health so other Gemini models stay usable!
      const nextHealth: GeminiKeyHealth =
        k.health === 'invalid' || k.health === 'needs_verification'
          ? k.health
          : k.health === 'cooldown' || k.health === 'daily_exhausted'
          ? k.health
          : k.health;
      return {
        ...k,
        health: nextHealth,
        modelCooldowns: nextModelCooldowns,
        lastError: scrubbed,
        lastStatus: status,
        lastUsedAt: nowMs,
        requestsToday: reqs,
        requestsDayKey: today,
        failCount: k.failCount + 1,
      };
    }

    const nextHealth: GeminiKeyHealth = classification.health || k.health;
    return {
      ...k,
      health: nextHealth,
      cooldownUntil: classification.cooldownUntil,
      lastError: scrubbed,
      lastStatus: status,
      lastUsedAt: nowMs,
      requestsToday: reqs,
      requestsDayKey: today,
      failCount: k.failCount + 1,
    };
  });
  return { ...pool, keys };
}

export function resetAllKeyCooldowns(pool: GeminiKeyPoolConfig): GeminiKeyPoolConfig {
  return {
    ...pool,
    sharedModelOverloads: undefined,
    keys: pool.keys.map((k) => ({
      ...k,
      health: 'untested' as GeminiKeyHealth,
      cooldownUntil: undefined,
      modelCooldowns: undefined,
      lastError: undefined,
      lastStatus: undefined,
      failCount: 0,
    })),
  };
}

export interface ModelCooldownStatus {
  enabled: number;
  usable: number;
  coolingCount: number;
  overloadedCount: number;
  unavailableCount: number;
  exhaustedCount: number;
  invalidCount: number;
  needsVerificationCount: number;
  earliestResetMs?: number;
  isOverloadedOnly: boolean;
  isUnavailableOnly: boolean;
  sharedModelOverload?: GeminiSharedModelOverload;
  healthyKeyCount?: number;
  reasonLabel?: string;
}

/**
 * Single shared selector used by the top amber banner, llmClient error cards,
 * ModelSwitcher chips, and Automatic CLI pre-flight checks so countdowns always match.
 */
export function getEarliestModelCooldown(
  pool: GeminiKeyPoolConfig,
  modelId?: string,
  nowMs = Date.now()
): ModelCooldownStatus {
  const refreshed = refreshPoolCooldowns(pool, nowMs);
  const enabledKeys = normalizeKeyPriorities(refreshed.keys).filter(
    (k) => k.enabled && sanitizeApiKey(k.apiKey)
  );

  let usable = 0;
  let coolingCount = 0;
  let overloadedCount = 0;
  let unavailableCount = 0;
  let exhaustedCount = 0;
  let invalidCount = 0;
  let needsVerificationCount = 0;
  let earliestResetMs: number | undefined;

  const trackEarliest = (ts?: number) => {
    if (typeof ts === 'number' && ts > nowMs && (!earliestResetMs || ts < earliestResetMs)) {
      earliestResetMs = ts;
    }
  };

  for (const k of enabledKeys) {
    if (k.health === 'invalid') {
      invalidCount++;
      continue;
    }
    if (k.health === 'needs_verification') {
      needsVerificationCount++;
      continue;
    }
    if (
      (k.health === 'cooldown' || k.health === 'daily_exhausted') &&
      typeof k.cooldownUntil === 'number' &&
      nowMs < k.cooldownUntil
    ) {
      if (k.health === 'daily_exhausted') exhaustedCount++;
      else coolingCount++;
      trackEarliest(k.cooldownUntil);
      continue;
    }

    if (modelId) {
      const mc = getActiveModelCooldown(k, modelId, nowMs);
      if (mc) {
        if (mc.kind === 'daily_quota') {
          exhaustedCount++;
        } else if (mc.kind === 'model_overload') {
          overloadedCount++;
          coolingCount++;
        } else if (mc.kind === 'service_unavailable') {
          unavailableCount++;
          coolingCount++;
        } else {
          coolingCount++;
        }
        trackEarliest(mc.cooldownUntil);
        continue;
      }
    }
    usable++;
  }

  const healthyKeyCount = enabledKeys.filter((k) => !isKeyGloballyBlocked(k, nowMs)).length;
  const sharedModelOverload = modelId
    ? getActiveSharedModelOverload(refreshed, modelId, nowMs)
    : undefined;
  if (sharedModelOverload) {
    return {
      enabled: enabledKeys.length,
      usable: 0,
      coolingCount: healthyKeyCount,
      overloadedCount: healthyKeyCount,
      unavailableCount: 0,
      exhaustedCount: 0,
      invalidCount,
      needsVerificationCount,
      earliestResetMs: sharedModelOverload.cooldownUntil,
      isOverloadedOnly: true,
      isUnavailableOnly: false,
      sharedModelOverload,
      healthyKeyCount,
      reasonLabel: '503 high demand',
    };
  }

  const isOverloadedOnly =
    usable === 0 &&
    overloadedCount > 0 &&
    exhaustedCount === 0 &&
    overloadedCount === coolingCount;

  const isUnavailableOnly =
    usable === 0 &&
    unavailableCount > 0 &&
    exhaustedCount === 0 &&
    unavailableCount === coolingCount;

  const reasonLabel =
    enabledKeys.length === 0
      ? 'No enabled keys'
      : usable > 0
      ? undefined
      : isOverloadedOnly
      ? '503 high demand'
      : isUnavailableOnly
      ? '503 service unavailable'
      : exhaustedCount > 0 && coolingCount === 0
      ? 'Daily limit'
      : 'Rate limited';

  return {
    enabled: enabledKeys.length,
    usable,
    coolingCount,
    overloadedCount,
    unavailableCount,
    exhaustedCount,
    invalidCount,
    needsVerificationCount,
    earliestResetMs,
    isOverloadedOnly,
    isUnavailableOnly,
    healthyKeyCount,
    reasonLabel,
  };
}

/**
 * Return Gemini model IDs (excluding `currentModel`) that currently have >= 1 usable key.
 */
export function getAvailableAlternateGeminiModels(
  pool: GeminiKeyPoolConfig,
  currentModel: string,
  allGeminiModels: string[],
  nowMs = Date.now()
): string[] {
  const curNorm = normalizeModelKey(currentModel);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of allGeminiModels) {
    const trimmed = (m || '').trim();
    if (!trimmed) continue;
    const norm = normalizeModelKey(trimmed);
    if (norm === curNorm || seen.has(norm)) continue;
    seen.add(norm);
    const status = getEarliestModelCooldown(pool, trimmed, nowMs);
    if (status.usable > 0) {
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Format a clean, grammatically correct exhausted-pool error message with balanced parentheses.
 */
export function formatGeminiExhaustedMessage(params: {
  eligibleCount: number;
  lastErrorMsg?: string;
  modelId?: string;
  isOverload?: boolean;
  isServiceUnavailable?: boolean;
  earliestResetMs?: number;
  nowMs?: number;
}): string {
  const nowMs = params.nowMs ?? Date.now();
  const modelLabel = (params.modelId || '').trim() || 'selected Gemini model';
  const waitStr =
    params.earliestResetMs && params.earliestResetMs > nowMs
      ? ` Earliest cooldown ends in ${formatCooldownRemaining(params.earliestResetMs, nowMs)}.`
      : '';
  const rawLast = (params.lastErrorMsg || '').replace(/\s+/g, ' ').trim();
  const cleanedLast = rawLast.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);

  if (params.isOverload) {
    const detail = cleanedLast ? ` Last upstream error: ${cleanedLast}.` : '';
    return `Model ${modelLabel} is temporarily overloaded (503 high demand). Switch model or switch to FreeLLMAPI.${detail}${waitStr}`;
  }

  if (params.isServiceUnavailable) {
    const detail = cleanedLast || '503 Service Unavailable';
    return `Model ${modelLabel} is temporarily unavailable (503 — not an exhausted API key). Last upstream error: ${detail}.${waitStr}`;
  }

  const finalLast = cleanedLast || 'request failed';
  const n = Math.max(0, params.eligibleCount);
  if (n === 1) {
    return `1/1 eligible Gemini key failed for ${modelLabel} (last: ${finalLast}).${waitStr}`;
  }
  return `All ${n} eligible Gemini keys failed (last: ${finalLast}; model: ${modelLabel}).${waitStr}`;
}

export interface GeminiPoolSummary {
  total: number;
  enabled: number;
  healthy: number;
  cooldown: number;
  exhausted: number;
  invalid: number;
  needsVerification: number;
  untested: number;
  usable: number;
  activeKeyId?: string;
  activeKeyNumber?: number;
  activeKeyLabel?: string;
  earliestResetMs?: number;
  isOverloadedOnly?: boolean;
  isUnavailableOnly?: boolean;
  badgeText: string;
}

export function getPoolSummary(
  pool: GeminiKeyPoolConfig,
  nowMs = Date.now(),
  modelId?: string
): GeminiPoolSummary {
  const refreshed = refreshPoolCooldowns(pool, nowMs);
  const ordered = normalizeKeyPriorities(refreshed.keys);
  const enabledKeys = ordered.filter((k) => k.enabled && sanitizeApiKey(k.apiKey));
  const modelStatus = getEarliestModelCooldown(refreshed, modelId, nowMs);

  let healthy = 0;
  let untested = 0;

  for (const k of enabledKeys) {
    if (isKeyGloballyBlocked(k, nowMs)) continue;
    if (modelId && getActiveModelCooldown(k, modelId, nowMs)) continue;
    if (k.health === 'healthy') healthy++;
    else untested++;
  }

  const activeCandidate =
    enabledKeys.find(
      (k) =>
        k.id === refreshed.activeKeyId &&
        !isKeyGloballyBlocked(k, nowMs) &&
        !(modelId && getActiveModelCooldown(k, modelId, nowMs))
    ) ||
    enabledKeys.find(
      (k) => !isKeyGloballyBlocked(k, nowMs) && !(modelId && getActiveModelCooldown(k, modelId, nowMs))
    ) ||
    enabledKeys[0];
  const activeKeyNumber = activeCandidate ? activeCandidate.priorityOrder + 1 : undefined;

  const globallyHealthyCount = enabledKeys.filter((k) => !isKeyGloballyBlocked(k, nowMs)).length;
  let badgeText = 'Gemini · Not Connected';
  if (enabledKeys.length === 1) {
    if (modelStatus.usable === 1) badgeText = 'Gemini · 1/1 ready';
    else if (modelStatus.isOverloadedOnly) badgeText = 'Gemini · Overloaded';
    else if (modelStatus.isUnavailableOnly) badgeText = 'Gemini · Unavailable';
    else if (modelStatus.coolingCount > 0) {
      badgeText =
        modelId && globallyHealthyCount > 0
          ? `Gemini · 0/1 ready for ${modelId} (1 healthy on other models)`
          : 'Gemini · Cooldown';
    } else if (modelStatus.exhaustedCount > 0) {
      badgeText =
        modelId && globallyHealthyCount > 0
          ? `Gemini · 0/1 ready for ${modelId} (1 healthy on other models)`
          : 'Gemini · Daily Limit';
    } else {
      badgeText = 'Gemini · Check Key';
    }
  } else if (enabledKeys.length > 1) {
    badgeText =
      modelId && modelStatus.usable === 0 && globallyHealthyCount > 0
        ? `Gemini · 0/${enabledKeys.length} ready for ${modelId} (${globallyHealthyCount} healthy on other models)`
        : `Gemini · ${modelStatus.usable}/${enabledKeys.length} ready`;
  }

  return {
    total: ordered.length,
    enabled: enabledKeys.length,
    healthy,
    cooldown: modelStatus.coolingCount,
    exhausted: modelStatus.exhaustedCount,
    invalid: modelStatus.invalidCount,
    needsVerification: modelStatus.needsVerificationCount,
    untested,
    usable: modelStatus.usable,
    activeKeyId: activeCandidate?.id,
    activeKeyNumber,
    activeKeyLabel: activeCandidate?.label,
    earliestResetMs: modelStatus.earliestResetMs,
    isOverloadedOnly: modelStatus.isOverloadedOnly,
    isUnavailableOnly: modelStatus.isUnavailableOnly,
    badgeText,
  };
}

/**
 * Format remaining cooldown duration concisely (e.g. "42s", "3m 12s", "4h 10m").
 */
export function formatCooldownRemaining(cooldownUntil?: number, nowMs = Date.now()): string {
  if (!cooldownUntil || cooldownUntil <= nowMs) return '0s';
  const totalSec = Math.ceil((cooldownUntil - nowMs) / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

/**
 * Redact EVERY key in the pool from error messages, logs, or ErrorBoundary text.
 */
export function scrubPoolSecrets(text: string, pool?: GeminiKeyPoolConfig | null): string {
  let out = String(text || '');
  if (!pool) return out;
  for (const k of pool.keys) {
    const clean = sanitizeApiKey(k.apiKey);
    if (clean && clean.length >= 6) {
      out = out.split(clean).join(maskGeminiKey(clean));
    }
  }
  return out;
}
