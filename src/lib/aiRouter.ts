import {
  AiRouterConfig,
  GeminiKeyEntry,
  GeminiKeyPoolConfig,
  NormalizedMessage,
  RouterEntryStatus,
  RouterKeyEntry,
  RouterModelCooldown,
  RouterProviderId,
  RouterRateHeaders,
  RouterResetWindow,
} from '../shared/types';
import {
  formatCooldownRemaining,
  isModelOverloadError,
  maskGeminiKey,
  normalizeModelKey,
  parseDurationMs,
  parseRetryAfterMs,
} from './geminiKeyPool';
import {
  CLOUDFLARE_10000_HINT,
  getRouterPreset,
  resolveRouterBaseUrl,
  ROUTER_PROVIDER_PRESETS,
} from './routerProviders';
import { sanitizeApiKey } from './urlUtils';
import { redactSecrets } from './security';
import {
  isDegradedOrJetStreamOutageMessage,
  isFreeOnlyLockEnabled,
  isModelAllowedUnderFreeLock,
  isModelHighDemandMessage,
  isModelNotFoundMessage,
  isModelQuarantined,
  isModelRetiredMessage,
  isToolUnsupportedMessage,
  QUARANTINE_DEGRADED_MS,
  recordModelHealthFailure,
  recordModelHealthSuccess,
  resolveAutoModelForEntry,
  scoreRouterCandidate,
} from './freeCatalogEngine';

const KNOWN_ROUTER_PROVIDER_IDS = new Set<RouterProviderId>(
  ROUTER_PROVIDER_PRESETS.map((p) => p.id)
);

export interface ParsedRouterTarget {
  mode: 'auto' | 'provider' | 'provider-model';
  filterProviderId?: RouterProviderId;
  pinnedModelId?: string;
  canonical: string;
}

/**
 * Parses AI Router targets cleanly, splitting only on the first colon(s) so model IDs
 * containing colons (e.g. `openrouter:nvidia/nemotron:free`) stay intact.
 * Accepts both with and without leading `router:` prefix.
 */
export function parseRouterTarget(rawTarget?: string): ParsedRouterTarget {
  let clean = String(rawTarget || '').trim();
  if (!clean || clean.toLowerCase() === 'auto' || clean.toLowerCase() === 'router:auto') {
    return { mode: 'auto', canonical: 'router:auto' };
  }
  if (clean.toLowerCase().startsWith('router:')) {
    clean = clean.slice('router:'.length);
  }
  if (!clean || clean.toLowerCase() === 'auto') {
    return { mode: 'auto', canonical: 'router:auto' };
  }
  const firstColon = clean.indexOf(':');
  if (firstColon === -1) {
    const pid = clean.toLowerCase() as RouterProviderId;
    if (KNOWN_ROUTER_PROVIDER_IDS.has(pid)) {
      return { mode: 'provider', filterProviderId: pid, canonical: `router:${pid}` };
    }
    return { mode: 'auto', canonical: 'router:auto' };
  }
  const pidRaw = clean.slice(0, firstColon).trim().toLowerCase() as RouterProviderId;
  const modelPart = clean.slice(firstColon + 1).trim();
  if (!KNOWN_ROUTER_PROVIDER_IDS.has(pidRaw)) {
    return { mode: 'auto', canonical: 'router:auto' };
  }
  if (!modelPart || modelPart.toLowerCase() === 'auto') {
    return { mode: 'provider', filterProviderId: pidRaw, canonical: `router:${pidRaw}` };
  }
  return {
    mode: 'provider-model',
    filterProviderId: pidRaw,
    pinnedModelId: modelPart,
    canonical: `router:${pidRaw}:${modelPart}`,
  };
}

export function formatRouterModelValue(providerId?: RouterProviderId, modelId?: string): string {
  if (!providerId) return 'auto';
  const cleanModel = (modelId || '').trim();
  if (!cleanModel || cleanModel.toLowerCase() === 'auto') return providerId;
  return `${providerId}:${cleanModel}`;
}

export function parseOpenRouterKeyQuota(
  json: unknown,
  nowMs = Date.now()
): Pick<RouterRateHeaders, 'freeModelDailyUsed' | 'freeModelDailyLimit' | 'updatedAt'> | undefined {
  if (!json || typeof json !== 'object') return undefined;
  const root = json as Record<string, unknown>;
  const data = (root.data && typeof root.data === 'object' ? root.data : root) as Record<string, unknown>;
  const freeDaily = data.free_model_daily_requests as Record<string, unknown> | undefined;
  if (freeDaily && typeof freeDaily === 'object') {
    const used = Number(freeDaily.used);
    const limit = Number(freeDaily.limit);
    if (Number.isFinite(used) && Number.isFinite(limit) && limit >= 0) {
      return { freeModelDailyUsed: Math.max(0, used), freeModelDailyLimit: Math.max(0, limit), updatedAt: nowMs };
    }
  }
  return undefined;
}

const MODEL_OVERLOAD_BACKOFF_MS = 15_000;
const TRANSIENT_BACKOFF_MS = 15_000;
const DEFAULT_RPM_COOLDOWN_MS = 60_000;
const DEFAULT_DAILY_COOLDOWN_MS = 60 * 60 * 1000;

export function getRouterDayKey(nowMs = Date.now(), resetWindow: RouterResetWindow = '00_00_utc'): string {
  const d = new Date(nowMs);
  if (resetWindow === 'midnight_pt') {
    const pt = new Date(nowMs - 8 * 3_600_000);
    return pt.toISOString().slice(0, 10);
  }
  return d.toISOString().slice(0, 10);
}

export function getRouterMinuteKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 16);
}

export function getRouterMonthKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

export function getNextResetTimestamp(resetWindow: RouterResetWindow, nowMs = Date.now()): number {
  const d = new Date(nowMs);
  if (resetWindow === 'midnight_pt') {
    // Approximate next 08:00 UTC (midnight PST)
    const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 8, 0, 0));
    if (next.getTime() <= nowMs) next.setUTCDate(next.getUTCDate() + 1);
    return next.getTime();
  }
  if (resetWindow === '00_00_utc') {
    const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0));
    return next.getTime();
  }
  if (resetWindow === 'monthly') {
    const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0));
    return next.getTime();
  }
  return nowMs + DEFAULT_DAILY_COOLDOWN_MS;
}

export function maskRouterApiKey(apiKey: string): string {
  const clean = sanitizeApiKey(apiKey);
  if (!clean) return '(no key)';
  if (clean.length <= 8) return '••••' + clean.slice(-2);
  return '••••' + clean.slice(-4);
}

export function createDefaultAiRouter(): AiRouterConfig {
  return {
    entries: [],
    mode: 'balanced',
    freeOnlyLock: true,
    autoRoutingProfile: 'balanced',
    modelHealthCache: {},
    providerCatalogs: {},
    autoFallbackToFreeLlm: true,
    autoFallbackToOllama: false,
    lastRoundRobinIndex: -1,
  };
}

export function createRouterEntry(
  providerId: RouterProviderId,
  apiKey: string,
  overrides: Partial<RouterKeyEntry> = {},
  nowMs = Date.now()
): RouterKeyEntry {
  const preset = getRouterPreset(providerId);
  const cleanKey = sanitizeApiKey(apiKey);
  const resetWindow = overrides.resetWindow ?? preset.resetWindow;
  const id =
    overrides.id ||
    `rt_${providerId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  return {
    id,
    providerId,
    label: overrides.label?.trim() || `${preset.shortName} Key`,
    apiKey: cleanKey,
    accountId: overrides.accountId?.trim(),
    baseUrl: overrides.baseUrl?.trim(),
    modelMode: overrides.modelMode ?? 'auto',
    isFreeLocal: overrides.isFreeLocal,
    defaultModel: overrides.defaultModel?.trim() || preset.defaultModel,
    models: overrides.models ?? [...preset.suggestedModels],
    enabled: overrides.enabled ?? true,
    priorityOrder: overrides.priorityOrder ?? 0,
    orgOrProjectTag: overrides.orgOrProjectTag?.trim() || undefined,
    supportsTools: overrides.supportsTools ?? preset.supportsToolsDefault,
    rpmLimit: overrides.rpmLimit ?? preset.defaultRpmLimit,
    rpdLimit: overrides.rpdLimit ?? preset.defaultRpdLimit,
    tpmLimit: overrides.tpmLimit ?? preset.defaultTpmLimit,
    monthlyLimit: overrides.monthlyLimit ?? preset.defaultMonthlyLimit,
    resetWindow,
    status: overrides.status ?? 'untested',
    cooldownUntil: overrides.cooldownUntil,
    modelCooldowns: overrides.modelCooldowns,
    lastError: overrides.lastError,
    lastStatus: overrides.lastStatus,
    lastUsedAt: overrides.lastUsedAt,
    requestsToday: overrides.requestsToday ?? 0,
    requestsDayKey: overrides.requestsDayKey || getRouterDayKey(nowMs, resetWindow),
    requestsThisMinute: overrides.requestsThisMinute ?? 0,
    requestsMinuteKey: overrides.requestsMinuteKey || getRouterMinuteKey(nowMs),
    requestsThisMonth: overrides.requestsThisMonth ?? 0,
    requestsMonthKey: overrides.requestsMonthKey || getRouterMonthKey(nowMs),
    failCount: overrides.failCount ?? 0,
    maskedKey: maskRouterApiKey(cleanKey),
    rateHeaders: overrides.rateHeaders,
    routedVia: overrides.routedVia ?? (preset.useServerProxy ? 'proxy' : undefined),
  };
}

export function normalizeRouterPriorities(entries: RouterKeyEntry[]): RouterKeyEntry[] {
  return entries
    .map((entry, originalIdx) => ({ entry, originalIdx }))
    .sort((a, b) => {
      const pa = Number.isFinite(a.entry.priorityOrder) ? a.entry.priorityOrder : a.originalIdx;
      const pb = Number.isFinite(b.entry.priorityOrder) ? b.entry.priorityOrder : b.originalIdx;
      if (pa !== pb) return pa - pb;
      return a.originalIdx - b.originalIdx;
    })
    .map(({ entry }, idx) => ({ ...entry, priorityOrder: idx }));
}

function mapGeminiHealthToRouterStatus(h: GeminiKeyEntry['health']): RouterEntryStatus {
  if (h === 'healthy') return 'ready';
  if (h === 'cooldown') return 'cooldown';
  if (h === 'daily_exhausted') return 'daily_exhausted';
  if (h === 'invalid') return 'invalid';
  if (h === 'needs_verification') return 'needs_verification';
  return 'untested';
}

/**
 * Zero-loss migration from legacy GeminiKeyPoolConfig (and/or single Gemini key)
 * into the unified Multi-Provider AiRouterConfig.
 */
export function migrateGeminiPoolToRouter(
  geminiPool: GeminiKeyPoolConfig | null | undefined,
  existingRouter?: AiRouterConfig | null,
  legacyGeminiSingleKey?: string,
  nowMs = Date.now()
): AiRouterConfig {
  const base: AiRouterConfig = existingRouter
    ? {
        ...createDefaultAiRouter(),
        ...existingRouter,
        entries: Array.isArray(existingRouter.entries) ? [...existingRouter.entries] : [],
      }
    : createDefaultAiRouter();

  const existingSecrets = new Set(
    base.entries.map((e) => `${e.providerId}:${sanitizeApiKey(e.apiKey)}`)
  );
  const existingIds = new Set(base.entries.map((e) => e.id));

  const nextEntries = [...base.entries];

  const pushGemini = (k: GeminiKeyEntry) => {
    const cleanKey = sanitizeApiKey(k.apiKey);
    if (!cleanKey) return;
    if (existingIds.has(k.id) || existingSecrets.has(`gemini:${cleanKey}`)) return;

    const modelCooldowns: Record<string, RouterModelCooldown> | undefined = k.modelCooldowns
      ? Object.fromEntries(
          Object.entries(k.modelCooldowns).map(([m, cd]) => [
            m,
            {
              cooldownUntil: cd.cooldownUntil,
              kind: cd.kind,
              lastError: cd.lastError,
              lastStatus: cd.lastStatus,
            },
          ])
        )
      : undefined;

    nextEntries.push(
      createRouterEntry(
        'gemini',
        cleanKey,
        {
          id: k.id,
          label: k.label || `Key #${nextEntries.length + 1}`,
          orgOrProjectTag: k.projectTag,
          enabled: k.enabled,
          priorityOrder: nextEntries.length,
          status: mapGeminiHealthToRouterStatus(k.health),
          cooldownUntil: k.cooldownUntil,
          modelCooldowns,
          lastError: k.lastError,
          lastStatus: k.lastStatus,
          lastUsedAt: k.lastUsedAt,
          requestsToday: k.requestsToday || 0,
          requestsDayKey: k.requestsDayKey || getRouterDayKey(nowMs, 'midnight_pt'),
          failCount: k.failCount || 0,
          resetWindow: 'midnight_pt',
        },
        nowMs
      )
    );
    existingIds.add(k.id);
    existingSecrets.add(`gemini:${cleanKey}`);
  };

  if (geminiPool && Array.isArray(geminiPool.keys)) {
    for (const k of geminiPool.keys) pushGemini(k);
    if (!existingRouter) {
      base.mode = geminiPool.strategy === 'round-robin' ? 'round-robin' : 'failover';
      base.autoFallbackToFreeLlm = geminiPool.autoFallbackToFreeLlm ?? true;
    }
  }

  const cleanLegacy = sanitizeApiKey(legacyGeminiSingleKey || '');
  if (cleanLegacy && !existingSecrets.has(`gemini:${cleanLegacy}`)) {
    nextEntries.push(
      createRouterEntry('gemini', cleanLegacy, {
        label: 'Key #1',
        priorityOrder: nextEntries.length,
        resetWindow: 'midnight_pt',
      }, nowMs)
    );
  }

  return {
    ...base,
    entries: normalizeRouterPriorities(nextEntries),
    activeEntryId: base.activeEntryId || nextEntries[0]?.id,
  };
}

/**
 * Sync the Gemini subset of AiRouterConfig back into GeminiKeyPoolConfig so legacy
 * consumers (Gemini badges, tests, existing components) stay 100% consistent.
 */
export function extractGeminiPoolFromRouter(router: AiRouterConfig): GeminiKeyPoolConfig {
  const gemEntries = normalizeRouterPriorities(
    router.entries.filter((e) => e.providerId === 'gemini')
  );
  const keys: GeminiKeyEntry[] = gemEntries.map((e, idx) => {
    const hasModelCooldowns = Boolean(e.modelCooldowns && Object.keys(e.modelCooldowns).length > 0);
    const isModelScopedLimit =
      hasModelCooldowns && (e.status === 'cooldown' || e.status === 'daily_exhausted');
    return {
      id: e.id,
      label: e.label,
      projectTag: e.orgOrProjectTag,
      apiKey: e.apiKey,
      enabled: e.enabled,
      priorityOrder: idx,
      health: isModelScopedLimit
        ? 'healthy'
        : e.status === 'ready'
        ? 'healthy'
        : e.status === 'cooldown'
        ? 'cooldown'
        : e.status === 'daily_exhausted' || e.status === 'monthly_exhausted' || e.status === 'exhausted_402'
        ? 'daily_exhausted'
        : e.status === 'invalid'
        ? 'invalid'
        : e.status === 'needs_verification'
        ? 'needs_verification'
        : 'untested',
      cooldownUntil: isModelScopedLimit ? undefined : e.cooldownUntil,
      modelCooldowns: e.modelCooldowns
        ? Object.fromEntries(
            Object.entries(e.modelCooldowns).map(([m, cd]) => [
              m,
              {
                cooldownUntil: cd.cooldownUntil,
                kind:
                  cd.kind === 'monthly_quota'
                    ? 'daily_quota'
                    : cd.kind === 'model_retired' || cd.kind === 'model_not_found'
                    ? 'transient_upstream'
                    : cd.kind,
                lastError: cd.lastError,
                lastStatus: cd.lastStatus,
              },
            ])
          )
        : undefined,
      lastError: e.lastError,
      lastStatus: e.lastStatus,
      lastUsedAt: e.lastUsedAt,
      requestsToday: e.requestsToday,
      requestsDayKey: e.requestsDayKey,
      failCount: e.failCount,
    };
  });

  return {
    keys,
    strategy: router.mode === 'round-robin' ? 'round-robin' : 'failover',
    autoFallbackToFreeLlm: router.autoFallbackToFreeLlm,
    lastRoundRobinIndex: router.lastRoundRobinIndex,
    activeKeyId: keys.find((k) => k.id === router.activeEntryId)?.id || keys[0]?.id,
    ...(router.geminiModelOverloads ? { sharedModelOverloads: router.geminiModelOverloads } : {}),
  };
}

/**
 * Propagate health/cooldown/usage updates from a standalone GeminiPool update back
 * into the unified AiRouterConfig so all readiness badges stay 100% synced.
 */
export function syncGeminiPoolUpdateIntoRouter(
  router: AiRouterConfig,
  nextPool: GeminiKeyPoolConfig
): AiRouterConfig {
  const byId = new Map(nextPool.keys.map((k) => [k.id, k]));
  const byKey = new Map(nextPool.keys.map((k) => [sanitizeApiKey(k.apiKey), k]));
  let changed = false;

  const entries = router.entries.map((e) => {
    if (e.providerId !== 'gemini') return e;
    const match = byId.get(e.id) || byKey.get(sanitizeApiKey(e.apiKey));
    if (!match) return e;
    const nextStatus: RouterEntryStatus =
      match.health === 'healthy'
        ? 'ready'
        : match.health === 'cooldown'
        ? 'cooldown'
        : match.health === 'daily_exhausted'
        ? 'daily_exhausted'
        : match.health === 'invalid'
        ? 'invalid'
        : match.health === 'needs_verification'
        ? 'needs_verification'
        : e.status === 'error'
        ? 'error'
        : 'untested';
    const nextModelCooldowns = match.modelCooldowns
      ? Object.fromEntries(
          Object.entries(match.modelCooldowns).map(([m, cd]) => [
            m,
            {
              cooldownUntil: cd.cooldownUntil,
              kind: cd.kind,
              lastError: cd.lastError,
              lastStatus: cd.lastStatus,
            },
          ])
        )
      : undefined;
    changed = true;
    return {
      ...e,
      status: nextStatus,
      cooldownUntil: match.cooldownUntil,
      modelCooldowns: nextModelCooldowns,
      lastError: match.lastError,
      lastStatus: match.lastStatus,
      lastUsedAt: match.lastUsedAt,
      requestsToday: match.requestsToday,
      requestsDayKey: match.requestsDayKey,
      failCount: match.failCount,
    };
  });

  const nextOverloads = nextPool.sharedModelOverloads;
  const overloadsChanged =
    JSON.stringify(router.geminiModelOverloads || null) !== JSON.stringify(nextOverloads || null);
  if (!changed && !overloadsChanged) return router;
  return {
    ...router,
    ...(changed ? { entries } : {}),
    activeEntryId: nextPool.activeKeyId || router.activeEntryId,
    lastRoundRobinIndex: nextPool.lastRoundRobinIndex,
    geminiModelOverloads: nextOverloads,
  };
}

/**
 * Parse live Groq / OpenAI-compatible rate limit headers.
 */
export function parseRateLimitHeaders(
  headers: Pick<Headers, 'get'> | Record<string, string | undefined> | undefined,
  nowMs = Date.now()
): RouterRateHeaders | undefined {
  if (!headers) return undefined;
  const get = (name: string): string | null => {
    if (typeof (headers as Headers).get === 'function') {
      return (headers as Headers).get(name);
    }
    const rec = headers as Record<string, string | undefined>;
    return rec[name] ?? rec[name.toLowerCase()] ?? null;
  };

  const toNum = (v: string | null): number | undefined => {
    if (!v) return undefined;
    const n = Number(v.trim());
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };

  const remReq = toNum(get('x-ratelimit-remaining-requests'));
  const limReq = toNum(get('x-ratelimit-limit-requests'));
  const remTok = toNum(get('x-ratelimit-remaining-tokens'));
  const limTok = toNum(get('x-ratelimit-limit-tokens'));
  const resetReqDur = parseDurationMs(get('x-ratelimit-reset-requests'));
  const resetTokDur = parseDurationMs(get('x-ratelimit-reset-tokens'));

  if (
    remReq === undefined &&
    limReq === undefined &&
    remTok === undefined &&
    limTok === undefined &&
    resetReqDur === null &&
    resetTokDur === null
  ) {
    return undefined;
  }

  return {
    remainingRequests: remReq,
    limitRequests: limReq,
    remainingTokens: remTok,
    limitTokens: limTok,
    resetRequestsAt: resetReqDur !== null ? nowMs + resetReqDur : undefined,
    resetTokensAt: resetTokDur !== null ? nowMs + resetTokDur : undefined,
    updatedAt: nowMs,
  };
}

export function isRouterEntryGloballyBlocked(entry: RouterKeyEntry, nowMs = Date.now()): boolean {
  if (
    entry.status === 'invalid' ||
    entry.status === 'needs_verification' ||
    entry.status === 'exhausted_402' ||
    entry.status === 'error'
  ) {
    return true;
  }
  if (entry.status === 'monthly_exhausted' && (!entry.cooldownUntil || entry.cooldownUntil > nowMs)) {
    return true;
  }
  return false;
}

export function getActiveRouterModelCooldown(
  entry: RouterKeyEntry,
  modelId: string | undefined,
  nowMs = Date.now()
): RouterModelCooldown | null {
  const key = normalizeModelKey(modelId || entry.defaultModel);
  const mc = entry.modelCooldowns?.[key];
  if (!mc) return null;
  if (mc.cooldownUntil <= nowMs) return null;
  return mc;
}

export function refreshRouterCooldowns(config: AiRouterConfig, nowMs = Date.now()): AiRouterConfig {
  const minKey = getRouterMinuteKey(nowMs);
  const monthKey = getRouterMonthKey(nowMs);
  let changed = false;

  const entries = config.entries.map((entry) => {
    let next = entry;
    const dayKey = getRouterDayKey(nowMs, entry.resetWindow);

    if (entry.requestsDayKey !== dayKey) {
      next = { ...next, requestsToday: 0, requestsDayKey: dayKey };
      changed = true;
    }
    if (entry.requestsMinuteKey !== minKey) {
      next = { ...next, requestsThisMinute: 0, requestsMinuteKey: minKey };
      changed = true;
    }
    if (entry.requestsMonthKey !== monthKey) {
      next = { ...next, requestsThisMonth: 0, requestsMonthKey: monthKey };
      changed = true;
    }

    if (next.modelCooldowns) {
      let pruned: Record<string, RouterModelCooldown> | null = null;
      for (const [mKey, cd] of Object.entries(next.modelCooldowns)) {
        if (cd.cooldownUntil <= nowMs) {
          if (!pruned) pruned = { ...next.modelCooldowns };
          delete pruned[mKey];
          changed = true;
        }
      }
      if (pruned) {
        next = {
          ...next,
          modelCooldowns: Object.keys(pruned).length > 0 ? pruned : undefined,
        };
      }
    }

    if (
      (next.status === 'cooldown' || next.status === 'daily_exhausted' || next.status === 'monthly_exhausted') &&
      next.cooldownUntil &&
      next.cooldownUntil <= nowMs
    ) {
      next = { ...next, status: 'ready', cooldownUntil: undefined };
      changed = true;
    }

    return next;
  });

  return changed ? { ...config, entries } : config;
}

export interface RouterErrorClassification {
  rotate: boolean;
  globalBlock: boolean;
  kind:
    | 'rate_limit'
    | 'daily_quota'
    | 'monthly_quota'
    | 'exhausted_402'
    | 'model_overload'
    | 'service_unavailable'
    | 'model_retired'
    | 'model_not_found'
    | 'transient_upstream'
    | 'invalid_key'
    | 'needs_verification'
    | 'non_key_error';
  label: string;
  cooldownMs: number;
  hint?: string;
}

const MAX_TRANSIENT_BACKOFF_MS = 120_000;

/**
 * Pure helper for bounded exponential backoff with optional jitter.
 * When `retryAfterMs` is provided, it takes precedence (clamped to `[baseMs, maxMs]`
 * unless `maxMs` is explicitly smaller than a long quota reset — callers should pass
 * an appropriate cap).
 */
export function computeBoundedBackoffWithJitter(params: {
  attempt: number;
  baseMs: number;
  maxMs: number;
  retryAfterMs?: number | null;
  jitterRatio?: number;
  rng?: () => number;
}): number {
  const base = Math.max(0, params.baseMs);
  const max = Math.max(base, params.maxMs);
  if (typeof params.retryAfterMs === 'number' && Number.isFinite(params.retryAfterMs) && params.retryAfterMs > 0) {
    return Math.min(max, Math.max(base, Math.round(params.retryAfterMs)));
  }
  const exp = Math.min(max, base * Math.pow(2, Math.max(0, Math.min(6, params.attempt))));
  const ratio = params.jitterRatio ?? 0.2;
  if (ratio <= 0) return Math.round(exp);
  const rng = params.rng ?? Math.random;
  const jitter = (rng() * 2 - 1) * ratio * exp;
  return Math.min(max, Math.max(base, Math.round(exp + jitter)));
}

export function classifyRouterError(params: {
  providerId: RouterProviderId;
  status?: number;
  message?: string;
  retryAfterHeader?: string | null;
  nowMs?: number;
  priorFailCount?: number;
}): RouterErrorClassification {
  const nowMs = params.nowMs ?? Date.now();
  const status = params.status;
  const msg = String(params.message || '');
  const lower = msg.toLowerCase();
  const preset = getRouterPreset(params.providerId);
  const isCloudflare10000 = params.providerId === 'cloudflare' && /\b10000\b/.test(msg);

  const parsedDelay = parseRetryAfterMs(msg, params.retryAfterHeader, nowMs);

  // Check retryable model/deployment outages BEFORE generic status === 400!
  // Genuine client-side 400s (invalid schema, malformed JSON, context length,
  // safety block) will NOT match these checks and remain non-retryable.
  if (status === 410 || isModelRetiredMessage(msg)) {
    const retiredHint =
      params.providerId === 'nvidia'
        ? 'Model unavailable — auto-switching to next verified free model.'
        : `This model is retired on ${preset.shortName} (410). Your API key is healthy — auto-switching to next verified free model.`;
    return {
      rotate: true,
      globalBlock: false,
      kind: 'model_retired',
      label: 'Model Retired (410)',
      cooldownMs: 24 * 60 * 60 * 1000,
      hint: retiredHint,
    };
  }

  if (status === 404 || isModelNotFoundMessage(msg)) {
    const nvidiaHint =
      params.providerId === 'nvidia'
        ? 'Model unavailable — auto-switching to next verified free model.'
        : `Model or endpoint unavailable on ${preset.shortName} (${status || 404}). Auto-switching to next verified free model.`;
    return {
      rotate: true,
      globalBlock: false,
      kind: 'model_not_found',
      label: `Not found (${status || 404})`,
      cooldownMs: 30_000,
      hint: nvidiaHint,
    };
  }

  if (isDegradedOrJetStreamOutageMessage(msg)) {
    return {
      rotate: true,
      globalBlock: false,
      kind: 'model_overload',
      label: status === 400 ? 'Degraded (400)' : status ? `Model Outage (${status})` : 'Model Outage',
      cooldownMs: QUARANTINE_DEGRADED_MS,
      hint: 'Model unavailable — auto-switching to next verified free model',
    };
  }

  if (isModelHighDemandMessage(msg) || isModelOverloadError(status, msg)) {
    return {
      rotate: true,
      globalBlock: false,
      kind: 'model_overload',
      label: 'Overloaded (503)',
      cooldownMs: parsedDelay ?? MODEL_OVERLOAD_BACKOFF_MS,
      hint: 'Model unavailable — auto-switching to next verified free model',
    };
  }

  if (status === 400 && isToolUnsupportedMessage(msg)) {
    return {
      rotate: false,
      globalBlock: false,
      kind: 'non_key_error',
      label: 'Tool calling unsupported (400)',
      cooldownMs: 0,
      hint: `${preset.shortName} model does not support tool calling. Retry without tools or pick a tool-capable model.`,
    };
  }

  if (status === 400) {
    return {
      rotate: false,
      globalBlock: false,
      kind: 'non_key_error',
      label: 'Request error (400)',
      cooldownMs: 0,
    };
  }

  if (status === 401 || /invalid api key|incorrect api key|unauthorized|invalid_api_key/i.test(lower)) {
    return {
      rotate: true,
      globalBlock: true,
      kind: 'invalid_key',
      label: 'Invalid key (401)',
      cooldownMs: 0,
      hint: isCloudflare10000
        ? CLOUDFLARE_10000_HINT
        : `Verify your ${preset.shortName} API key.`,
    };
  }

  if (status === 402 || /insufficient balance|insufficient credits|payment required|no credits/i.test(lower)) {
    return {
      rotate: true,
      globalBlock: true,
      kind: 'exhausted_402',
      label: 'Exhausted (402)',
      cooldownMs: 0,
      hint: `${preset.shortName} returned 402 (credits/quota exhausted).`,
    };
  }

  if (
    status === 403 ||
    isCloudflare10000 ||
    /authorization failed|forbidden|verify.*account|free_tier_verification/i.test(lower)
  ) {
    return {
      rotate: true,
      globalBlock: true,
      kind: 'needs_verification',
      label: 'Forbidden / Verify (403)',
      cooldownMs: 0,
      hint: isCloudflare10000
        ? CLOUDFLARE_10000_HINT
        : preset.forbiddenHint403 || `Check ${preset.shortName} key permissions and account verification.`,
    };
  }

  if (status === 429 || /rate limit|quota exceeded|too many requests|requests per day|rpd|tpm|rpm/i.test(lower)) {
    const isMonthly = /per month|monthly|1,?000 calls/i.test(lower);
    const isDaily =
      /per day|daily|\brpd\b|requests.*day|neurons|200k|exceeded your current quota/i.test(lower) ||
      (parsedDelay !== null && parsedDelay >= 2 * 3_600_000);

    if (isMonthly) {
      return {
        rotate: true,
        globalBlock: true,
        kind: 'monthly_quota',
        label: 'Monthly limit (429)',
        cooldownMs: parsedDelay ?? Math.max(DEFAULT_DAILY_COOLDOWN_MS, getNextResetTimestamp('monthly', nowMs) - nowMs),
      };
    }
    if (isDaily) {
      return {
        rotate: true,
        globalBlock: false,
        kind: 'daily_quota',
        label: 'Daily limit (429)',
        cooldownMs: parsedDelay ?? Math.max(DEFAULT_DAILY_COOLDOWN_MS, getNextResetTimestamp(preset.resetWindow, nowMs) - nowMs),
      };
    }
    return {
      rotate: true,
      globalBlock: false,
      kind: 'rate_limit',
      label: 'Rate limit (429)',
      cooldownMs: parsedDelay ?? DEFAULT_RPM_COOLDOWN_MS,
    };
  }

  if (
    status === 503 ||
    /service temporarily unavailable|service unavailable|temporarily unavailable/i.test(lower)
  ) {
    const backoff = computeBoundedBackoffWithJitter({
      attempt: params.priorFailCount ?? 0,
      baseMs: TRANSIENT_BACKOFF_MS,
      maxMs: MAX_TRANSIENT_BACKOFF_MS,
      retryAfterMs: parsedDelay,
      jitterRatio: 0,
    });
    return {
      rotate: true,
      globalBlock: false,
      kind: 'service_unavailable',
      label: status ? `Unavailable (${status})` : 'Service Unavailable',
      cooldownMs: backoff,
      hint: `${preset.shortName} is temporarily unavailable (503). Auto-switching to the next healthy route.`,
    };
  }

  if (
    status === 408 ||
    status === 425 ||
    status === 500 ||
    status === 502 ||
    status === 504 ||
    /econnreset|econnrefused|enotfound|eai_again|etimedout|socket hang up|network error|failed to fetch|fetch failed|timeout|timed? ?out|stream ended unexpectedly|stream interrupted|returned an empty response/i.test(lower)
  ) {
    const backoff = computeBoundedBackoffWithJitter({
      attempt: params.priorFailCount ?? 0,
      baseMs: TRANSIENT_BACKOFF_MS,
      maxMs: MAX_TRANSIENT_BACKOFF_MS,
      retryAfterMs: parsedDelay,
      jitterRatio: 0,
    });
    const isEmpty = /returned an empty response/i.test(lower);
    return {
      rotate: true,
      globalBlock: false,
      kind: 'transient_upstream',
      label: status ? `Upstream (${status})` : isEmpty ? 'Empty response' : 'Network error',
      cooldownMs: backoff,
      hint: isEmpty
        ? `${preset.shortName} returned an empty response. Cooling briefly and switching to the next healthy route.`
        : `Transient upstream/network error on ${preset.shortName}. Cooling briefly and switching to the next healthy route.`,
    };
  }

  return {
    rotate: false,
    globalBlock: false,
    kind: 'non_key_error',
    label: status ? `Error (${status})` : 'Request error',
    cooldownMs: 0,
  };
}

export function computeUsageRatio(entry: RouterKeyEntry): number {
  const ratios: number[] = [];
  if (entry.rateHeaders?.limitRequests && entry.rateHeaders.limitRequests > 0 && entry.rateHeaders.remainingRequests !== undefined) {
    ratios.push(1 - entry.rateHeaders.remainingRequests / entry.rateHeaders.limitRequests);
  }
  if (entry.rpdLimit && entry.rpdLimit > 0) {
    ratios.push(entry.requestsToday / entry.rpdLimit);
  }
  if (entry.rpmLimit && entry.rpmLimit > 0) {
    ratios.push(entry.requestsThisMinute / entry.rpmLimit);
  }
  if (entry.monthlyLimit && entry.monthlyLimit > 0) {
    ratios.push(entry.requestsThisMonth / entry.monthlyLimit);
  }
  if (ratios.length === 0) return entry.requestsToday > 0 ? Math.min(0.95, entry.requestsToday / 1000) : 0;
  return Math.max(0, Math.min(1, Math.max(...ratios)));
}

export function selectRouterCandidates(
  config: AiRouterConfig,
  options?: {
    nowMs?: number;
    filterProviderId?: RouterProviderId;
    targetModelId?: string;
    preferTools?: boolean;
  }
): { candidates: RouterKeyEntry[]; refreshed: AiRouterConfig } {
  const nowMs = options?.nowMs ?? Date.now();
  const refreshed = refreshRouterCooldowns(config, nowMs);
  const ordered = normalizeRouterPriorities(refreshed.entries);

  const freeOnly = isFreeOnlyLockEnabled(refreshed);
  const healthCache = refreshed.modelHealthCache;
  const catalogs = refreshed.providerCatalogs;

  let eligible = ordered.filter((entry) => {
    if (!entry.enabled) return false;
    if (options?.filterProviderId && entry.providerId !== options.filterProviderId) return false;
    if (entry.providerId !== 'custom' && !sanitizeApiKey(entry.apiKey)) return false;
    if (entry.providerId === 'custom' && !resolveRouterBaseUrl('custom', { baseUrl: entry.baseUrl })) return false;
    if (isRouterEntryGloballyBlocked(entry, nowMs)) return false;

    const modelToCheck =
      options?.targetModelId ||
      resolveAutoModelForEntry(entry, {
        catalog: catalogs?.[entry.providerId],
        healthCache,
        freeOnlyLock: freeOnly,
        preferTools: options?.preferTools,
        nowMs,
      });

    if (freeOnly) {
      const check = isModelAllowedUnderFreeLock(entry.providerId, modelToCheck, {
        catalog: catalogs?.[entry.providerId],
        healthCache,
        entry,
        allowCuratedFallback: true,
      });
      if (!check.allowed) return false;
    }

    if (
      modelToCheck &&
      options?.targetModelId &&
      isModelQuarantined(healthCache, entry.providerId, modelToCheck, freeOnly, nowMs)
    ) {
      return false;
    }

    if (getActiveRouterModelCooldown(entry, modelToCheck, nowMs)) return false;
    return true;
  });

  if (eligible.length <= 1) {
    return { candidates: eligible, refreshed };
  }

  const effectiveProfile =
    config.mode === 'round-robin' || config.mode === 'lowest-usage'
      ? null
      : config.mode === 'failover'
      ? 'failover'
      : config.mode === 'balanced' || config.mode === 'fastest' || config.mode === 'coding'
      ? config.mode
      : config.autoRoutingProfile ?? 'balanced';

  if (config.mode === 'round-robin') {
    const startIdx = (refreshed.lastRoundRobinIndex + 1) % eligible.length;
    eligible = [...eligible.slice(startIdx), ...eligible.slice(0, startIdx)];
  } else if (config.mode === 'lowest-usage') {
    eligible = [...eligible].sort((a, b) => {
      const diff = computeUsageRatio(a) - computeUsageRatio(b);
      if (Math.abs(diff) > 0.0001) return diff;
      return a.priorityOrder - b.priorityOrder;
    });
  } else if (effectiveProfile && effectiveProfile !== 'failover') {
    const scoredProfile = options?.preferTools && effectiveProfile === 'balanced' ? 'coding' : effectiveProfile;
    eligible = [...eligible].sort((a, b) => {
      const modelA =
        options?.targetModelId ||
        resolveAutoModelForEntry(a, {
          catalog: catalogs?.[a.providerId],
          healthCache,
          freeOnlyLock: freeOnly,
          preferTools: options?.preferTools,
          nowMs,
        });
      const modelB =
        options?.targetModelId ||
        resolveAutoModelForEntry(b, {
          catalog: catalogs?.[b.providerId],
          healthCache,
          freeOnlyLock: freeOnly,
          preferTools: options?.preferTools,
          nowMs,
        });
      const scoreA = scoreRouterCandidate(a, modelA, {
        profile: scoredProfile,
        preferTools: options?.preferTools,
        catalog: catalogs?.[a.providerId],
        healthCache,
      });
      const scoreB = scoreRouterCandidate(b, modelB, {
        profile: scoredProfile,
        preferTools: options?.preferTools,
        catalog: catalogs?.[b.providerId],
        healthCache,
      });
      if (Math.abs(scoreB - scoreA) > 0.0001) return scoreB - scoreA;
      return a.priorityOrder - b.priorityOrder;
    });
  }

  if (options?.preferTools) {
    eligible = [
      ...eligible.filter((e) => e.supportsTools !== false),
      ...eligible.filter((e) => e.supportsTools === false),
    ];
  }

  return { candidates: eligible, refreshed };
}

export function markRouterEntrySuccess(
  config: AiRouterConfig,
  entryId: string,
  options?: {
    nowMs?: number;
    modelId?: string;
    latencyMs?: number;
    usedTools?: boolean;
    rateHeaders?: RouterRateHeaders;
    routedVia?: 'proxy' | 'direct' | 'bridge';
  }
): AiRouterConfig {
  const nowMs = options?.nowMs ?? Date.now();
  const minKey = getRouterMinuteKey(nowMs);
  const monthKey = getRouterMonthKey(nowMs);
  const modelKey = normalizeModelKey(options?.modelId);
  let nextHealthCache = config.modelHealthCache;

  const entries = config.entries.map((entry) => {
    if (entry.id !== entryId) return entry;
    const chosenModel = options?.modelId || entry.defaultModel;
    if (chosenModel) {
      nextHealthCache = recordModelHealthSuccess(nextHealthCache, entry.providerId, chosenModel, {
        latencyMs: options?.latencyMs,
        usedTools: options?.usedTools,
        nowMs,
      });
    }
    const dayKey = getRouterDayKey(nowMs, entry.resetWindow);
    const nextModelCooldowns = entry.modelCooldowns ? { ...entry.modelCooldowns } : undefined;
    if (nextModelCooldowns && modelKey in nextModelCooldowns) {
      delete nextModelCooldowns[modelKey];
    }
    return {
      ...entry,
      status: 'ready' as const,
      cooldownUntil: undefined,
      modelCooldowns: nextModelCooldowns && Object.keys(nextModelCooldowns).length > 0 ? nextModelCooldowns : undefined,
      lastError: undefined,
      lastStatus: 200,
      lastUsedAt: nowMs,
      failCount: 0,
      requestsToday: entry.requestsDayKey === dayKey ? entry.requestsToday + 1 : 1,
      requestsDayKey: dayKey,
      requestsThisMinute: entry.requestsMinuteKey === minKey ? entry.requestsThisMinute + 1 : 1,
      requestsMinuteKey: minKey,
      requestsThisMonth: entry.requestsMonthKey === monthKey ? entry.requestsThisMonth + 1 : 1,
      requestsMonthKey: monthKey,
      rateHeaders: options?.rateHeaders ?? entry.rateHeaders,
      routedVia: options?.routedVia ?? entry.routedVia,
    };
  });

  const idx = entries.findIndex((e) => e.id === entryId);
  return {
    ...config,
    entries,
    modelHealthCache: nextHealthCache,
    activeEntryId: entryId,
    lastRoundRobinIndex: idx >= 0 ? idx : config.lastRoundRobinIndex,
  };
}

export function markRouterEntryFailure(
  config: AiRouterConfig,
  entryId: string,
  classification: RouterErrorClassification,
  rawError: string,
  status?: number,
  options?: {
    nowMs?: number;
    modelId?: string;
    rateHeaders?: RouterRateHeaders;
    isTestProbe?: boolean;
  }
): AiRouterConfig {
  const nowMs = options?.nowMs ?? Date.now();
  const extraSecrets = config.entries.map((e) => e.apiKey);
  const cleanErr = redactSecrets(rawError, extraSecrets).slice(0, 320);
  let nextHealthCache = config.modelHealthCache;

  const entries = config.entries.map((entry) => {
    if (entry.id !== entryId) return entry;
    const rawModelId = options?.modelId || entry.defaultModel;
    const modelKey = normalizeModelKey(rawModelId);
    if (
      rawModelId &&
      (status === 402 ||
        status === 408 ||
        status === 410 ||
        status === 404 ||
        status === 403 ||
        status === 425 ||
        status === 500 ||
        status === 502 ||
        status === 503 ||
        status === 504 ||
        classification.kind === 'model_retired' ||
        classification.kind === 'model_not_found' ||
        classification.kind === 'model_overload' ||
        classification.kind === 'service_unavailable' ||
        classification.kind === 'transient_upstream')
    ) {
      nextHealthCache = recordModelHealthFailure(
        nextHealthCache,
        entry.providerId,
        rawModelId,
        status ?? (classification.kind === 'model_retired' ? 410 : undefined),
        cleanErr,
        nowMs
      );
    }
    const cooldownUntil = classification.cooldownMs > 0 ? nowMs + classification.cooldownMs : undefined;

    if (classification.globalBlock) {
      const statusMap: Record<string, RouterEntryStatus> = {
        invalid_key: 'invalid',
        needs_verification: 'needs_verification',
        exhausted_402: 'exhausted_402',
        monthly_quota: 'monthly_exhausted',
      };
      return {
        ...entry,
        status: statusMap[classification.kind] || 'invalid',
        cooldownUntil,
        lastError: cleanErr,
        lastStatus: status,
        failCount: entry.failCount + 1,
        rateHeaders: options?.rateHeaders ?? entry.rateHeaders,
      };
    }

    const nextModelCooldowns: Record<string, RouterModelCooldown> = {
      ...(entry.modelCooldowns || {}),
    };
    if (cooldownUntil) {
      nextModelCooldowns[modelKey] = {
        cooldownUntil,
        kind:
          classification.kind === 'daily_quota'
            ? 'daily_quota'
            : classification.kind === 'monthly_quota'
            ? 'monthly_quota'
            : classification.kind === 'model_overload'
            ? 'model_overload'
            : classification.kind === 'service_unavailable'
            ? 'service_unavailable'
            : classification.kind === 'model_retired'
            ? 'model_retired'
            : classification.kind === 'model_not_found'
            ? 'model_not_found'
            : classification.kind === 'transient_upstream'
            ? 'transient_upstream'
            : 'rate_limit',
        lastError: cleanErr,
        lastStatus: status,
      };
    }

    // Critical: any explicit Test probe failure (400, 404, 7001, network, etc.) MUST move
    // the route out of `untested` ("Ready (untested)") into `error` so it stops counting as Ready!
    // Exception: `model_retired` (410) stays strictly model-scoped so switching models immediately
    // restores readiness without poisoning a healthy API key.
    const nextStatus: RouterEntryStatus =
      classification.kind === 'daily_quota'
        ? 'daily_exhausted'
        : classification.kind === 'rate_limit'
        ? 'cooldown'
        : classification.kind === 'model_retired'
        ? entry.status === 'invalid'
          ? 'untested'
          : entry.status
        : options?.isTestProbe
        ? 'error'
        : entry.status;

    return {
      ...entry,
      modelCooldowns: Object.keys(nextModelCooldowns).length > 0 ? nextModelCooldowns : undefined,
      status: nextStatus,
      cooldownUntil:
        classification.kind === 'daily_quota' || classification.kind === 'rate_limit'
          ? cooldownUntil
          : entry.cooldownUntil,
      lastError: cleanErr,
      lastStatus: status,
      failCount: entry.failCount + 1,
      rateHeaders: options?.rateHeaders ?? entry.rateHeaders,
    };
  });

  return { ...config, entries, modelHealthCache: nextHealthCache };
}

/**
 * Switch the default model for all routes in a provider group in one click,
 * clearing retired/410 model errors so healthy keys immediately recover.
 */
export function setModelForRouterGroup(
  config: AiRouterConfig,
  providerId: RouterProviderId,
  modelId: string
): AiRouterConfig {
  const cleanModel = String(modelId || '').trim();
  if (!cleanModel) return config;
  return {
    ...config,
    entries: config.entries.map((e) => {
      if (e.providerId !== providerId) return e;
      const nextModelCooldowns = e.modelCooldowns ? { ...e.modelCooldowns } : undefined;
      if (nextModelCooldowns) {
        for (const [m, cd] of Object.entries(nextModelCooldowns)) {
          if (cd.kind === 'model_retired' || m === normalizeModelKey(cleanModel)) {
            delete nextModelCooldowns[m];
          }
        }
      }
      const nextModels = Array.from(new Set([cleanModel, ...(e.models || [])]));
      const clearStaleError =
        e.lastStatus === 410 ||
        e.status === 'error' ||
        /has reached its end of life|model retired/i.test(e.lastError || '');
      return {
        ...e,
        defaultModel: cleanModel,
        models: nextModels,
        modelCooldowns:
          nextModelCooldowns && Object.keys(nextModelCooldowns).length > 0
            ? nextModelCooldowns
            : undefined,
        status: clearStaleError ? 'untested' : e.status,
        lastError: clearStaleError ? undefined : e.lastError,
        lastStatus: clearStaleError ? undefined : e.lastStatus,
      };
    }),
  };
}

export function resetAllRouterCooldowns(config: AiRouterConfig): AiRouterConfig {
  return {
    ...config,
    entries: config.entries.map((e) => ({
      ...e,
      status:
        e.status === 'cooldown' ||
        e.status === 'daily_exhausted' ||
        e.status === 'monthly_exhausted' ||
        e.status === 'error'
          ? 'untested'
          : e.status,
      cooldownUntil: undefined,
      modelCooldowns: undefined,
      lastError: undefined,
      failCount: 0,
    })),
  };
}

export interface RouterStatusSummary {
  providerCount: number;
  enabledCount: number;
  readyCount: number;
  dailyLimitCount: number;
  cooldownCount: number;
  blockedCount: number;
  earliestResetMs?: number;
  healthyOtherModelCount: number;
  summaryPill: string;
}

/**
 * Single source of truth for AI Router header pill, banner countdowns, and ModelSwitcher badges.
 */
export function getRouterStatusSummary(
  config: AiRouterConfig,
  options?: { nowMs?: number; filterProviderId?: RouterProviderId; targetModelId?: string }
): RouterStatusSummary {
  const nowMs = options?.nowMs ?? Date.now();
  const refreshed = refreshRouterCooldowns(config, nowMs);
  const filtered = options?.filterProviderId
    ? refreshed.entries.filter((e) => e.providerId === options.filterProviderId)
    : refreshed.entries;
  const enabled = filtered.filter((e) => e.enabled);
  const providerCount = new Set(enabled.map((e) => e.providerId)).size;

  let readyCount = 0;
  let dailyLimitCount = 0;
  let cooldownCount = 0;
  let blockedCount = 0;
  let healthyOtherModelCount = 0;
  let earliestResetMs: number | undefined;

  for (const e of enabled) {
    if (isRouterEntryGloballyBlocked(e, nowMs)) {
      blockedCount++;
      if (e.cooldownUntil && e.cooldownUntil > nowMs) {
        if (!earliestResetMs || e.cooldownUntil < earliestResetMs) earliestResetMs = e.cooldownUntil;
      }
      continue;
    }
    const modelToCheck =
      options?.targetModelId ||
      resolveAutoModelForEntry(e, {
        catalog: refreshed.providerCatalogs?.[e.providerId],
        healthCache: refreshed.modelHealthCache,
        freeOnlyLock: isFreeOnlyLockEnabled(refreshed),
        nowMs,
      }) ||
      e.defaultModel;
    const mc = getActiveRouterModelCooldown(e, modelToCheck, nowMs);
    if (mc) {
      if (mc.kind === 'daily_quota' || mc.kind === 'monthly_quota') dailyLimitCount++;
      else cooldownCount++;
      healthyOtherModelCount++;
      if (!earliestResetMs || mc.cooldownUntil < earliestResetMs) earliestResetMs = mc.cooldownUntil;
      continue;
    }
    readyCount++;
  }

  let summaryPill = 'No routes configured';
  if (enabled.length > 0) {
    const parts: string[] = [];
    if (!options?.filterProviderId) {
      parts.push(`${providerCount} provider${providerCount === 1 ? '' : 's'}`);
    }
    if (options?.targetModelId && readyCount === 0 && healthyOtherModelCount > 0) {
      parts.push(
        `0/${enabled.length} ready for ${options.targetModelId} (${healthyOtherModelCount} healthy on other models)`
      );
    } else {
      parts.push(`${readyCount}/${enabled.length} ready`);
    }
    if (dailyLimitCount > 0) parts.push(`${dailyLimitCount} daily limit`);
    if (cooldownCount > 0) parts.push(`${cooldownCount} cooling`);
    if (blockedCount > 0) parts.push(`${blockedCount} check key`);
    summaryPill = parts.join(' · ');
  }

  return {
    providerCount,
    enabledCount: enabled.length,
    readyCount,
    dailyLimitCount,
    cooldownCount,
    blockedCount,
    earliestResetMs,
    healthyOtherModelCount,
    summaryPill,
  };
}

export function formatRouterEntryStatusPill(
  entry: RouterKeyEntry,
  nowMs = Date.now(),
  targetModelId?: string
): { label: string; tone: 'green' | 'amber' | 'red' | 'zinc' } {
  if (!entry.enabled) return { label: 'Disabled', tone: 'zinc' };
  if (entry.status === 'invalid') return { label: 'Invalid (401)', tone: 'red' };
  if (entry.status === 'exhausted_402') return { label: 'Exhausted (402)', tone: 'red' };
  if (entry.status === 'needs_verification') return { label: 'Verify (403)', tone: 'amber' };
  if (entry.status === 'error') {
    return {
      label: entry.lastStatus ? `Error (${entry.lastStatus})` : 'Error',
      tone: 'red',
    };
  }
  if (entry.status === 'monthly_exhausted') {
    const wait = entry.cooldownUntil && entry.cooldownUntil > nowMs ? ` · ${formatCooldownRemaining(entry.cooldownUntil, nowMs)}` : '';
    return { label: `Monthly Limit${wait}`, tone: 'amber' };
  }

  const mc = getActiveRouterModelCooldown(entry, targetModelId || entry.defaultModel, nowMs);
  if (mc) {
    const wait = formatCooldownRemaining(mc.cooldownUntil, nowMs);
    if (mc.kind === 'model_retired') return { label: 'Model Retired (410)', tone: 'amber' };
    if (mc.kind === 'model_not_found') return { label: 'Model N/A (404)', tone: 'amber' };
    if (mc.kind === 'daily_quota') return { label: `Daily Limit · ${wait}`, tone: 'amber' };
    if (mc.kind === 'model_overload') return { label: `Overloaded · ${wait}`, tone: 'amber' };
    if (mc.kind === 'service_unavailable') return { label: `Unavailable · ${wait}`, tone: 'amber' };
    return { label: `Cooldown · ${wait}`, tone: 'amber' };
  }

  if (entry.status === 'ready') return { label: 'Ready', tone: 'green' };
  return { label: 'Ready (untested)', tone: 'zinc' };
}

/**
 * Cross-provider message history normalization:
 * - For native Gemini targets: preserve `thoughtSignature` and `rawSteps` verbatim!
 * - For OpenAI-compatible targets: strip `thoughtSignature` and `rawSteps` while preserving
 *   clean `toolCalls` (`tool_calls`) and `role: "tool"` messages.
 */
export function normalizeMessagesForTargetProvider(
  messages: NormalizedMessage[],
  targetProvider: RouterProviderId | 'freellmapi' | 'ollama' | 'openai' | 'claude'
): NormalizedMessage[] {
  if (targetProvider === 'gemini') {
    return messages;
  }

  return messages.map((m) => {
    const cleanedToolCalls = m.toolCalls?.map(({ thoughtSignature: _ts, rawStep: _rs, ...rest }) => rest);
    return {
      role: m.role,
      content: m.content,
      attachments: m.attachments,
      toolCalls: cleanedToolCalls && cleanedToolCalls.length > 0 ? cleanedToolCalls : undefined,
      toolCallId: m.toolCallId,
      toolName: m.toolName,
      // Explicitly omit rawSteps (Gemini native Content parts with thoughtSignature)
    };
  });
}

export function scrubRouterSecrets(text: string, config?: AiRouterConfig | null): string {
  let out = redactSecrets(text);
  if (!config) return out;
  for (const e of config.entries) {
    const clean = sanitizeApiKey(e.apiKey);
    if (clean && clean.length >= 6) {
      out = out.split(clean).join(maskGeminiKey(clean));
    }
  }
  return out;
}

export function detectDuplicateRouterTags(entries: RouterKeyEntry[]): Set<string> {
  const counts = new Map<string, number>();
  for (const e of entries) {
    const tag = (e.orgOrProjectTag || '').trim().toLowerCase();
    if (!tag) continue;
    const key = `${e.providerId}:${tag}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const dups = new Set<string>();
  for (const [k, c] of counts.entries()) {
    if (c > 1) dups.add(k);
  }
  return dups;
}
