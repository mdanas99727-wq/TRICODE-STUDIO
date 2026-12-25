import {
  AiRouterConfig,
  AutoRoutingProfile,
  FreeModelEntry,
  ModelHealthRecord,
  ModelQuarantineReason,
  ProviderFreeCatalog,
  RouterKeyEntry,
  RouterProviderId,
} from '../shared/types';
import {
  getRouterPreset,
  isRetiredNvidiaModel,
} from './routerProviders';
import { isLoopbackUrl } from './urlUtils';

export const FREE_CATALOG_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const QUARANTINE_410_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const QUARANTINE_404_MS = 24 * 60 * 60 * 1000; // 24 hours
export const QUARANTINE_DEGRADED_MS = 30 * 60 * 1000; // 30 minutes
export const QUARANTINE_403_MS = 6 * 60 * 60 * 1000; // 6 hours

/**
 * Shared classifiers for retryable model/deployment outages (including HTTP 400
 * NVCF "DEGRADED function cannot be invoked" and NVIDIA 503 "no JetStream ack").
 * Must NEVER match genuine client-side 400 errors (invalid schema, malformed JSON,
 * context length exceeded, safety block, user abort).
 */
export function isModelRetiredMessage(message?: string): boolean {
  const msg = String(message || '');
  return /has reached its end of life|end of life|\beol\b|decommissioned|model.*retired|no longer available|model.*deprecated/i.test(
    msg
  );
}

export function isModelNotFoundMessage(message?: string): boolean {
  const msg = String(message || '');
  return /page not found|model.*(?:not found|does not exist)/i.test(msg);
}

export function isDegradedOrJetStreamOutageMessage(message?: string): boolean {
  const msg = String(message || '');
  if (/degraded function cannot be invoked/i.test(msg)) return true;
  if (/function id[\s\S]*\bdegraded\b|\bdegraded\b[\s\S]*function id/i.test(msg)) return true;
  if (/no jetstream ack/i.test(msg)) return true;
  if (/endpoint.*unavailable/i.test(msg)) return true;
  if (/model.*(?:not supported|unavailable|overloaded)/i.test(msg)) return true;
  return false;
}

export function isModelHighDemandMessage(message?: string): boolean {
  return /is currently experiencing high demand/i.test(String(message || ''));
}

/**
 * Detects HTTP 400 responses indicating the target model deployment does not
 * support OpenAI tool/function calling (common on certain hosted NVIDIA NIM models).
 */
export function isToolUnsupportedMessage(message?: string): boolean {
  const msg = String(message || '');
  return /tool use has not been enabled|does not support (?:tools?|function calling)|tools? (?:are|is) not supported|function calling (?:is )?not supported|unsupported.*tool_choice|unknown parameter.*['"]?tools['"]?/i.test(
    msg
  );
}

export const ZAI_FREE_FLASH_ALLOWLIST: ReadonlySet<string> = new Set([
  'glm-4.7-flash',
  'glm-4.6v-flash',
]);

export const KILO_FREE_ALLOWLIST: ReadonlySet<string> = new Set([
  'kilo-auto/free',
]);

export const SILICONFLOW_CURATED_FREE_ALLOWLIST: ReadonlySet<string> = new Set([
  'qwen/qwen2.5-7b-instruct',
  'qwen/qwen2.5-coder-7b-instruct',
]);

export const MODELSCOPE_CURATED_FREE_ALLOWLIST: ReadonlySet<string> = new Set([
  'qwen/qwen2.5-coder-32b-instruct',
  'qwen/qwen2.5-72b-instruct',
]);

export const NVIDIA_VERIFIED_FREE_MODELS: ReadonlySet<string> = new Set([
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'qwen/qwen2.5-coder-32b-instruct',
  'deepseek-ai/deepseek-r1',
  'nvidia/nemotron-3-ultra-550b-a55b',
]);

export const GEMINI_VERIFIED_FREE_MODELS: ReadonlySet<string> = new Set([
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
]);

export const GROQ_VERIFIED_FREE_MODELS: ReadonlySet<string> = new Set([
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
  'llama-3.3-70b-versatile',
]);

export const COHERE_VERIFIED_FREE_MODELS: ReadonlySet<string> = new Set([
  'command-a-03-2025',
  'command-r-plus-08-2024',
  'command-r-08-2024',
]);

export const MISTRAL_VERIFIED_FREE_MODELS: ReadonlySet<string> = new Set([
  'mistral-small-latest',
  'codestral-latest',
  'open-mistral-nemo',
]);

export const CLOUDFLARE_VERIFIED_FREE_MODELS: ReadonlySet<string> = new Set([
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/qwen/qwen2.5-coder-32b-instruct',
  '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
]);

export const OVH_VERIFIED_FREE_MODELS: ReadonlySet<string> = new Set([
  'meta-llama-3_3-70b-instruct',
  'qwen2.5-coder-32b-instruct',
  'mistral-small-24b-instruct-2501',
]);

export const AIHORDE_VERIFIED_FREE_MODELS: ReadonlySet<string> = new Set([
  'aphrodite/cognitivecomputations/dolphin-2.9.4-llama3.1-8b',
]);

export const POLLINATIONS_VERIFIED_FREE_MODELS: ReadonlySet<string> = new Set([
  'openai',
  'mistral',
  'qwen-coder',
]);

export const TYPHOON_VERIFIED_FREE_MODELS: ReadonlySet<string> = new Set([
  'typhoon-v2.5-30b-a3b-instruct',
]);

export const SEALION_VERIFIED_FREE_MODELS: ReadonlySet<string> = new Set([
  'aisingapore/gemma-sea-lion-v3-9b-it',
]);

export const GEMINI_NON_CHAT_RE =
  /(imagen|nano-banana|-image|-tts|-live|transcribe|embedding|genie|omni|deprecated|whisper|veo|lyria|\baqa\b|moderation)/i;

export const NVIDIA_NON_CHAT_RE =
  /(embed|rerank|reward|parse|ocr|guard|safety|clip|deplot|kosmos|whisper|tts|sdxl|flux|starcoder2|deprecated|retired|\beol\b|bge-|retriever|nemo-retriever)/i;

export const GROQ_NON_CHAT_RE =
  /(whisper|orpheus|tts|guard|safeguard|embed|rerank|playai)/i;

export const MISTRAL_NON_CHAT_RE =
  /(embed|moderation|ocr|transcribe|codestral-embed)/i;

export const CLOUDFLARE_NON_CHAT_RE =
  /(embed|rerank|whisper|stable-diffusion|flux|classification|image-to-text|translation|summarization|object-detection|deprecated|experimental)/i;

export const COHERE_NON_CHAT_RE = /(embed|rerank|classify)/i;

/**
 * Normalize model ID key for health cache lookups.
 */
export function normalizeHealthKey(providerId: RouterProviderId, modelId: string): string {
  return `${providerId}:${String(modelId || '').trim().toLowerCase()}`;
}

/**
 * Strictly verify a pricing value represents exact zero cost.
 * Rejects undefined, null, empty strings, "-1" variable-price routers, NaN, and > 0.
 */
export function isZeroPriceValue(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw === 0;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    const n = Number(trimmed);
    return Number.isFinite(n) && n === 0;
  }
  return false;
}

/**
 * Optional price fields (e.g. OpenRouter pricing.request / pricing.image):
 * allowed ONLY when absent/null/empty OR strictly equal to 0.
 */
function isAbsentOrZeroPrice(raw: unknown): boolean {
  if (raw === undefined || raw === null) return true;
  if (typeof raw === 'string' && raw.trim() === '') return true;
  return isZeroPriceValue(raw);
}

/**
 * Auto-detect provider from unambiguous API key prefixes during paste / bulk import.
 * Never rejects keys that lack a recognized prefix.
 */
export function detectProviderFromKeyPrefix(rawKey: string): RouterProviderId | null {
  const k = String(rawKey || '').trim();
  if (!k) return null;
  if (/^nvapi-/i.test(k)) return 'nvidia';
  if (/^sk-or-/i.test(k)) return 'openrouter';
  if (/^gsk_/i.test(k)) return 'groq';
  if (/^AIza[0-9A-Za-z_-]/i.test(k)) return 'gemini';
  return null;
}

/**
 * Check whether Free-Only Lock is active (fail-closed: defaults to true when omitted).
 */
export function isFreeOnlyLockEnabled(config?: Pick<AiRouterConfig, 'freeOnlyLock'> | null): boolean {
  return config?.freeOnlyLock !== false;
}

/**
 * Extract raw model array from varied provider JSON schemas.
 */
function extractRawModelArray(payload: unknown): Array<Record<string, unknown>> {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as Record<string, unknown>;
  const list = Array.isArray(root.data)
    ? root.data
    : Array.isArray(root.models)
    ? root.models
    : Array.isArray(root.result)
    ? root.result
    : Array.isArray(payload)
    ? (payload as unknown[])
    : [];
  return list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
}

// --- 1. OpenRouter (Strict Zero-Cost Pricing + Output Text + Tools Tag) ---
export function filterOpenRouterFreeModels(
  payload: unknown,
  nowMs = Date.now()
): ProviderFreeCatalog {
  const raw = extractRawModelArray(payload);
  const models: FreeModelEntry[] = [];
  let paidBlockedCount = 0;
  let nonChatFilteredCount = 0;

  for (const item of raw) {
    const id = String(item.id || '').trim();
    if (!id) continue;

    // Check expiration_date == null
    if (item.expiration_date !== undefined && item.expiration_date !== null && item.expiration_date !== '') {
      nonChatFilteredCount++;
      continue;
    }

    const pricing = (item.pricing && typeof item.pricing === 'object'
      ? item.pricing
      : null) as Record<string, unknown> | null;
    const isSmartFreeRouter = id === 'openrouter/free';

    if (!isSmartFreeRouter) {
      const promptZero = isZeroPriceValue(pricing?.prompt);
      const completionZero = isZeroPriceValue(pricing?.completion);
      const requestOk = isAbsentOrZeroPrice(pricing?.request);
      const imageOk = isAbsentOrZeroPrice(pricing?.image);
      // Explicitly reject "-1" variable-price routers or non-zero/missing pricing
      if (!promptZero || !completionZero || !requestOk || !imageOk) {
        paidBlockedCount++;
        continue;
      }
    }

    const arch = (item.architecture && typeof item.architecture === 'object'
      ? item.architecture
      : null) as Record<string, unknown> | null;
    const outputModalities = Array.isArray(arch?.output_modalities)
      ? arch.output_modalities.map((m) => String(m).toLowerCase())
      : undefined;
    if (outputModalities && outputModalities.length > 0 && !outputModalities.includes('text')) {
      nonChatFilteredCount++;
      continue;
    }

    const supportedParams = Array.isArray(item.supported_parameters)
      ? item.supported_parameters.map((p) => String(p).toLowerCase())
      : [];
    const supportsTools = isSmartFreeRouter || supportedParams.includes('tools');
    const contextWindow =
      typeof item.context_length === 'number' && Number.isFinite(item.context_length)
        ? item.context_length
        : undefined;

    models.push({
      id,
      providerId: 'openrouter',
      label: isSmartFreeRouter ? 'OpenRouter Auto Free' : typeof item.name === 'string' ? item.name : id,
      verifiedFree: true,
      pricingReason: isSmartFreeRouter ? 'Official zero-cost smart router' : 'pricing prompt=0 & completion=0',
      supportsTools,
      contextWindow,
      privacyNotice: 'Free endpoints may log prompts — avoid secrets',
      outputModalities,
    });
  }

  // Always rank openrouter/free first when present (or include as primary fallback)
  models.sort((a, b) => {
    if (a.id === 'openrouter/free') return -1;
    if (b.id === 'openrouter/free') return 1;
    if (Boolean(a.supportsTools) !== Boolean(b.supportsTools)) {
      return a.supportsTools ? -1 : 1;
    }
    return (b.contextWindow || 0) - (a.contextWindow || 0);
  });

  if (!models.some((m) => m.id === 'openrouter/free')) {
    models.unshift({
      id: 'openrouter/free',
      providerId: 'openrouter',
      label: 'OpenRouter Auto Free',
      verifiedFree: true,
      pricingReason: 'Official zero-cost smart router',
      supportsTools: true,
      privacyNotice: 'Free endpoints may log prompts — avoid secrets',
    });
  }

  return {
    providerId: 'openrouter',
    models,
    paidBlockedCount,
    nonChatFilteredCount,
    fetchedAt: nowMs,
    source: 'live',
  };
}

// --- 2. Kilo Gateway (Strict kilo-auto/free or Verified Zero Pricing) ---
export function filterKiloFreeModels(payload: unknown, nowMs = Date.now()): ProviderFreeCatalog {
  const raw = extractRawModelArray(payload);
  const models: FreeModelEntry[] = [];
  let paidBlockedCount = 0;
  let nonChatFilteredCount = 0;

  for (const item of raw) {
    const id = String(item.id || '').trim();
    if (!id) continue;
    const isAllowlisted = KILO_FREE_ALLOWLIST.has(id.toLowerCase());
    if (!isAllowlisted) {
      // Explicitly block kilo-auto/frontier, kilo-auto/efficient, and non-zero/missing pricing
      const lower = id.toLowerCase();
      if (lower.includes('frontier') || lower.includes('efficient')) {
        paidBlockedCount++;
        continue;
      }
      const pricing = (item.pricing && typeof item.pricing === 'object'
        ? item.pricing
        : null) as Record<string, unknown> | null;
      if (
        !isZeroPriceValue(pricing?.prompt) ||
        !isZeroPriceValue(pricing?.completion) ||
        !isAbsentOrZeroPrice(pricing?.request) ||
        !isAbsentOrZeroPrice(pricing?.image)
      ) {
        paidBlockedCount++;
        continue;
      }
    }

    const supportedParams = Array.isArray(item.supported_parameters)
      ? item.supported_parameters.map((p) => String(p).toLowerCase())
      : [];
    const supportsTools = isAllowlisted || supportedParams.includes('tools');
    const contextWindow =
      typeof item.context_length === 'number' && Number.isFinite(item.context_length)
        ? item.context_length
        : undefined;

    models.push({
      id,
      providerId: 'kilo',
      label: id === 'kilo-auto/free' ? 'Kilo Auto Free' : id,
      verifiedFree: true,
      pricingReason: isAllowlisted ? 'Verified free gateway router' : 'pricing prompt=0 & completion=0',
      supportsTools,
      contextWindow,
      privacyNotice: 'Auto Free may log prompts — avoid secrets',
    });
  }

  if (!models.some((m) => m.id === 'kilo-auto/free')) {
    models.unshift({
      id: 'kilo-auto/free',
      providerId: 'kilo',
      label: 'Kilo Auto Free',
      verifiedFree: true,
      pricingReason: 'Verified free gateway router',
      supportsTools: true,
      privacyNotice: 'Auto Free may log prompts — avoid secrets',
    });
  }

  models.sort((a, b) => (a.id === 'kilo-auto/free' ? -1 : b.id === 'kilo-auto/free' ? 1 : 0));

  return {
    providerId: 'kilo',
    models,
    paidBlockedCount,
    nonChatFilteredCount,
    fetchedAt: nowMs,
    source: 'live',
  };
}

// --- 3. Google Gemini (generateContent only, no media/live/tts/embedding/shut-down) ---
export function filterGeminiFreeModels(payload: unknown, nowMs = Date.now()): ProviderFreeCatalog {
  const raw = extractRawModelArray(payload);
  const models: FreeModelEntry[] = [];
  let nonChatFilteredCount = 0;

  for (const item of raw) {
    const rawName = String(item.name || item.id || '').trim();
    const id = rawName.replace(/^models\//, '');
    if (!id) continue;

    const methods = Array.isArray(item.supportedGenerationMethods)
      ? item.supportedGenerationMethods.map((m) => String(m))
      : null;
    if (methods && !methods.includes('generateContent')) {
      nonChatFilteredCount++;
      continue;
    }
    if (GEMINI_NON_CHAT_RE.test(id)) {
      nonChatFilteredCount++;
      continue;
    }
    models.push({
      id,
      providerId: 'gemini',
      label: typeof item.displayName === 'string' ? item.displayName : id,
      verifiedFree: true,
      pricingReason: 'Free Tier project quota (enforced per Google Cloud project)',
      supportsTools: true,
      contextWindow:
        typeof item.inputTokenLimit === 'number' && Number.isFinite(item.inputTokenLimit)
          ? item.inputTokenLimit
          : undefined,
    });
  }

  return {
    providerId: 'gemini',
    models,
    paidBlockedCount: 0,
    nonChatFilteredCount,
    fetchedAt: nowMs,
    source: 'live',
  };
}

// --- 4. NVIDIA NIM (strict verified-free allowlist or explicit zero-cost metadata) ---
export function filterNvidiaActiveModels(
  payload: unknown,
  healthCache?: Record<string, ModelHealthRecord>,
  nowMs = Date.now()
): ProviderFreeCatalog {
  const raw = extractRawModelArray(payload);
  const models: FreeModelEntry[] = [];
  let paidBlockedCount = 0;
  let nonChatFilteredCount = 0;

  for (const item of raw) {
    const id = String(item.id || item.name || '').trim();
    if (!id) continue;
    if (NVIDIA_NON_CHAT_RE.test(id) || isRetiredNvidiaModel(id)) {
      nonChatFilteredCount++;
      continue;
    }
    if (healthCache && isModelQuarantined(healthCache, 'nvidia', id, true, nowMs)) {
      nonChatFilteredCount++;
      continue;
    }
    const lower = id.toLowerCase();
    const pricing = (item.pricing && typeof item.pricing === 'object'
      ? item.pricing
      : null) as Record<string, unknown> | null;
    const explicitFree =
      item.is_free === true ||
      isZeroPriceValue(item.price) ||
      Boolean(
        pricing &&
          isZeroPriceValue(pricing.prompt) &&
          isZeroPriceValue(pricing.completion) &&
          isAbsentOrZeroPrice(pricing.request) &&
          isAbsentOrZeroPrice(pricing.image)
      );
    const allowlisted = NVIDIA_VERIFIED_FREE_MODELS.has(lower);
    if (!allowlisted && !explicitFree) {
      // /v1/models membership on NVIDIA does NOT prove free inference eligibility
      paidBlockedCount++;
      continue;
    }
    models.push({
      id,
      providerId: 'nvidia',
      label: id,
      verifiedFree: true,
      pricingReason: allowlisted
        ? 'Verified NVIDIA NIM free-tier allowlist'
        : 'Explicitly verified zero-cost in live catalog metadata',
      supportsTools: lower !== 'deepseek-ai/deepseek-r1',
      privacyNotice: 'Trial endpoint — avoid secrets',
    });
  }

  // Prefer verified working models first, then preset curated active models
  const preset = getRouterPreset('nvidia');
  models.sort((a, b) => {
    const aVer = healthCache?.[normalizeHealthKey('nvidia', a.id)]?.status === 'verified' ? 1 : 0;
    const bVer = healthCache?.[normalizeHealthKey('nvidia', b.id)]?.status === 'verified' ? 1 : 0;
    if (aVer !== bVer) return bVer - aVer;
    const aCur = preset.suggestedModels.indexOf(a.id);
    const bCur = preset.suggestedModels.indexOf(b.id);
    const aRank = aCur >= 0 ? aCur : 999;
    const bRank = bCur >= 0 ? bCur : 999;
    if (aRank !== bRank) return aRank - bRank;
    return a.id.localeCompare(b.id);
  });

  return {
    providerId: 'nvidia',
    models,
    paidBlockedCount,
    nonChatFilteredCount,
    fetchedAt: nowMs,
    source: 'live',
  };
}

// --- 5. Cloudflare Workers AI (Text Generation, non-deprecated) ---
export function filterCloudflareTextModels(
  payload: unknown,
  nowMs = Date.now()
): ProviderFreeCatalog {
  const raw = extractRawModelArray(payload);
  const models: FreeModelEntry[] = [];
  let nonChatFilteredCount = 0;

  for (const item of raw) {
    const id = String(item.name || item.id || '').trim();
    if (!id) continue;

    const taskObj = item.task;
    const taskName =
      typeof taskObj === 'string'
        ? taskObj
        : taskObj && typeof taskObj === 'object'
        ? String((taskObj as Record<string, unknown>).name || '')
        : '';
    if (taskName && !/text\s*generation/i.test(taskName)) {
      nonChatFilteredCount++;
      continue;
    }
    if (item.deprecated === true || CLOUDFLARE_NON_CHAT_RE.test(id)) {
      nonChatFilteredCount++;
      continue;
    }

    models.push({
      id,
      providerId: 'cloudflare',
      label: id,
      verifiedFree: true,
      pricingReason: 'Workers Free (10,000 Neurons/day, no overage billing on Free plan)',
      supportsTools: false,
    });
  }

  return {
    providerId: 'cloudflare',
    models,
    paidBlockedCount: 0,
    nonChatFilteredCount,
    fetchedAt: nowMs,
    source: 'live',
  };
}

// --- 6. GroqCloud ---
export function filterGroqChatModels(payload: unknown, nowMs = Date.now()): ProviderFreeCatalog {
  const raw = extractRawModelArray(payload);
  const models: FreeModelEntry[] = [];
  let nonChatFilteredCount = 0;

  for (const item of raw) {
    const id = String(item.id || '').trim();
    if (!id) continue;
    if (GROQ_NON_CHAT_RE.test(id)) {
      nonChatFilteredCount++;
      continue;
    }
    models.push({
      id,
      providerId: 'groq',
      label: id,
      verifiedFree: true,
      pricingReason: 'Groq free-tier rate-limited endpoint',
      supportsTools: true,
      contextWindow:
        typeof item.context_window === 'number' && Number.isFinite(item.context_window)
          ? item.context_window
          : undefined,
    });
  }

  return {
    providerId: 'groq',
    models,
    paidBlockedCount: 0,
    nonChatFilteredCount,
    fetchedAt: nowMs,
    source: 'live',
  };
}

// --- 7. Cohere (Trial: endpoints includes "chat" && !is_deprecated) ---
export function filterCohereChatModels(payload: unknown, nowMs = Date.now()): ProviderFreeCatalog {
  const raw = extractRawModelArray(payload);
  const models: FreeModelEntry[] = [];
  let nonChatFilteredCount = 0;

  for (const item of raw) {
    const id = String(item.name || item.id || '').trim();
    if (!id) continue;
    if (item.is_deprecated === true || COHERE_NON_CHAT_RE.test(id)) {
      nonChatFilteredCount++;
      continue;
    }
    const endpoints = Array.isArray(item.endpoints)
      ? item.endpoints.map((e) => String(e).toLowerCase())
      : null;
    if (endpoints && !endpoints.includes('chat')) {
      nonChatFilteredCount++;
      continue;
    }
    models.push({
      id,
      providerId: 'cohere',
      label: id,
      verifiedFree: true,
      pricingReason: 'Cohere Trial (1,000 calls/month)',
      supportsTools: true,
      contextWindow:
        typeof item.context_length === 'number' && Number.isFinite(item.context_length)
          ? item.context_length
          : undefined,
    });
  }

  // Prefer active Command A+ / Command A models first
  models.sort((a, b) => {
    const score = (id: string) =>
      id.includes('command-a-plus') ? 3 : id.startsWith('command-a') ? 2 : id.startsWith('command-r') ? 1 : 0;
    return score(b.id) - score(a.id);
  });

  return {
    providerId: 'cohere',
    models,
    paidBlockedCount: 0,
    nonChatFilteredCount,
    fetchedAt: nowMs,
    source: 'live',
  };
}

// --- 8. Z.AI Open Platform (Strict Free Flash Allowlist) ---
export function filterZaiFreeModels(payload: unknown, nowMs = Date.now()): ProviderFreeCatalog {
  const raw = extractRawModelArray(payload);
  const models: FreeModelEntry[] = [];
  let paidBlockedCount = 0;

  for (const item of raw) {
    const id = String(item.id || '').trim();
    if (!id) continue;
    if (!ZAI_FREE_FLASH_ALLOWLIST.has(id.toLowerCase())) {
      paidBlockedCount++;
      continue;
    }
    models.push({
      id,
      providerId: 'zai',
      label: id,
      verifiedFree: true,
      pricingReason: 'Verified zero-cost Z.AI Flash tier',
      supportsTools: true,
    });
  }

  if (models.length === 0) {
    for (const id of ZAI_FREE_FLASH_ALLOWLIST) {
      models.push({
        id,
        providerId: 'zai',
        label: id,
        verifiedFree: true,
        pricingReason: 'Verified zero-cost Z.AI Flash tier',
        supportsTools: true,
      });
    }
  }

  return {
    providerId: 'zai',
    models,
    paidBlockedCount,
    nonChatFilteredCount: 0,
    fetchedAt: nowMs,
    source: 'live',
  };
}

// --- 9. SiliconFlow (Strict Fail-Closed: skip Pro/ and unknown/non-zero pricing) ---
export function filterSiliconFlowFreeModels(
  payload: unknown,
  nowMs = Date.now()
): ProviderFreeCatalog {
  const raw = extractRawModelArray(payload);
  const models: FreeModelEntry[] = [];
  let paidBlockedCount = 0;

  for (const item of raw) {
    const id = String(item.id || '').trim();
    if (!id) continue;
    if (/^pro\//i.test(id)) {
      paidBlockedCount++;
      continue;
    }
    const pricing = (item.pricing && typeof item.pricing === 'object'
      ? item.pricing
      : null) as Record<string, unknown> | null;
    const explicitFree =
      item.is_free === true ||
      isZeroPriceValue(item.price) ||
      (pricing && isZeroPriceValue(pricing.prompt) && isZeroPriceValue(pricing.completion));
    if (!explicitFree) {
      paidBlockedCount++;
      continue;
    }
    models.push({
      id,
      providerId: 'siliconflow',
      label: id,
      verifiedFree: true,
      pricingReason: 'Explicitly verified free in live catalog metadata',
      supportsTools: true,
    });
  }

  return {
    providerId: 'siliconflow',
    models,
    paidBlockedCount,
    nonChatFilteredCount: 0,
    fetchedAt: nowMs,
    source: 'live',
  };
}

// --- 10. Mistral (exclude non-chat models) ---
export function filterMistralChatModels(payload: unknown, nowMs = Date.now()): ProviderFreeCatalog {
  const raw = extractRawModelArray(payload);
  const models: FreeModelEntry[] = [];
  let nonChatFilteredCount = 0;

  for (const item of raw) {
    const id = String(item.id || '').trim();
    if (!id) continue;
    if (MISTRAL_NON_CHAT_RE.test(id)) {
      nonChatFilteredCount++;
      continue;
    }
    models.push({
      id,
      providerId: 'mistral',
      label: id,
      verifiedFree: true,
      pricingReason: 'Mistral free experimentation tier',
      supportsTools: true,
      privacyNotice: 'Free tier may train on prompts — avoid secrets',
    });
  }

  return {
    providerId: 'mistral',
    models,
    paidBlockedCount: 0,
    nonChatFilteredCount,
    fetchedAt: nowMs,
    source: 'live',
  };
}

/**
 * Curated fallback catalog when a provider catalog hasn't been synced yet.
 */
export function buildCuratedFreeCatalog(providerId: RouterProviderId, nowMs = Date.now()): ProviderFreeCatalog {
  const preset = getRouterPreset(providerId);
  const models: FreeModelEntry[] = preset.suggestedModels
    .filter((id) => isModelAllowedUnderFreeLock(providerId, id, { allowCuratedFallback: true }).allowed)
    .map((id) => ({
      id,
      providerId,
      label: id,
      verifiedFree: true,
      pricingReason: 'Verified curated free-tier default',
      supportsTools: preset.supportsToolsDefault,
      privacyNotice: preset.privacyBadge,
    }));

  return {
    providerId,
    models,
    paidBlockedCount: 0,
    nonChatFilteredCount: 0,
    fetchedAt: nowMs,
    source: 'curated',
  };
}

export interface FreeLockCheckResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Single fail-closed source of truth for Layer 1 (catalog), Layer 2 (UI),
 * and Layer 3 (client dispatch + /api/router/proxy).
 */
export function isModelAllowedUnderFreeLock(
  providerId: RouterProviderId,
  modelId: string | undefined,
  options?: {
    catalog?: ProviderFreeCatalog | null;
    healthCache?: Record<string, ModelHealthRecord> | null;
    entry?: Pick<RouterKeyEntry, 'baseUrl' | 'isFreeLocal'>;
    allowCuratedFallback?: boolean;
    allowUnknownCatalog?: boolean;
  }
): FreeLockCheckResult {
  const clean = String(modelId || '').trim();
  const lower = clean.toLowerCase();

  // Check permanent 402 quarantine first
  if (clean && options?.healthCache) {
    const rec = options.healthCache[normalizeHealthKey(providerId, clean)];
    if (rec?.permanentUnderFreeLock) {
      return {
        allowed: false,
        reason: `${providerId}:${clean} returned HTTP 402 (payment required) and is permanently blocked by Free-Only Lock.`,
      };
    }
  }

  // Custom endpoints: loopback always free/local; remote URLs blocked unless user opted in
  if (providerId === 'custom') {
    const baseUrl = options?.entry?.baseUrl || '';
    if (baseUrl && isLoopbackUrl(baseUrl)) {
      return { allowed: true };
    }
    if (options?.entry?.isFreeLocal) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: 'Custom remote endpoints are excluded by Free-Only Lock unless marked "This endpoint is free / local".',
    };
  }

  if (!clean) {
    return {
      allowed: false,
      reason: 'Model ID is required under Free-Only Lock.',
    };
  }

  // Block ambiguous generic auto-routing aliases; only explicitly verified free aliases
  // (openrouter/free, kilo-auto/free) are permitted below.
  if (lower === 'auto' || lower === 'openrouter/auto' || lower === 'kilo-auto' || lower.endsWith('/auto')) {
    return {
      allowed: false,
      reason: `Generic "${clean}" alias is blocked under Free-Only Lock; select a verified free model or free-only alias (e.g. openrouter/free, kilo-auto/free).`,
    };
  }

  const hasLiveVerifiedHit = (): boolean =>
    Boolean(
      options?.catalog?.source === 'live' &&
        options.catalog.models.some((m) => m.id.toLowerCase() === lower && m.verifiedFree)
    );

  if (providerId === 'openrouter') {
    if (lower === 'openrouter/free') return { allowed: true };
    if (options?.catalog && options.catalog.source === 'live') {
      if (hasLiveVerifiedHit()) return { allowed: true };
      return {
        allowed: false,
        reason: `OpenRouter model "${clean}" is paid or unverified — blocked by Free-Only Lock.`,
      };
    }
    if (lower.endsWith(':free')) return { allowed: true };
    return {
      allowed: false,
      reason: `OpenRouter model "${clean}" does not have :free pricing verified — blocked by Free-Only Lock.`,
    };
  }

  if (providerId === 'kilo') {
    if (KILO_FREE_ALLOWLIST.has(lower)) return { allowed: true };
    if (lower.includes('frontier') || lower.includes('efficient')) {
      return {
        allowed: false,
        reason: `Kilo model "${clean}" is excluded by Free-Only Lock (use kilo-auto/free).`,
      };
    }
    if (hasLiveVerifiedHit()) return { allowed: true };
    return {
      allowed: false,
      reason: `Kilo model "${clean}" is not verified zero-cost — blocked by Free-Only Lock.`,
    };
  }

  if (providerId === 'zai') {
    if (ZAI_FREE_FLASH_ALLOWLIST.has(lower)) return { allowed: true };
    return {
      allowed: false,
      reason: `Z.AI model "${clean}" is not on the verified free Flash allowlist (e.g. glm-4.7-flash) — blocked by Free-Only Lock.`,
    };
  }

  if (providerId === 'siliconflow') {
    if (/^pro\//i.test(clean)) {
      return {
        allowed: false,
        reason: `SiliconFlow Pro model "${clean}" is paid — blocked by Free-Only Lock.`,
      };
    }
    if (options?.catalog?.source === 'live') {
      if (hasLiveVerifiedHit()) return { allowed: true };
      return {
        allowed: false,
        reason: `SiliconFlow model "${clean}" is not explicitly verified free — blocked by Free-Only Lock.`,
      };
    }
    if (SILICONFLOW_CURATED_FREE_ALLOWLIST.has(lower)) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `SiliconFlow model "${clean}" is not verified free — blocked by Free-Only Lock.`,
    };
  }

  if (providerId === 'routeway') {
    if (hasLiveVerifiedHit()) return { allowed: true };
    if (lower.endsWith(':free')) return { allowed: true };
    return {
      allowed: false,
      reason: `Routeway model "${clean}" is not a verified :free model — blocked by Free-Only Lock.`,
    };
  }

  if (providerId === 'requesty' || providerId === 'voidai') {
    if (hasLiveVerifiedHit()) return { allowed: true };
    if (lower.endsWith(':free')) return { allowed: true };
    return {
      allowed: false,
      reason: `${getRouterPreset(providerId).shortName} model "${clean}" requires verified free-tier catalog status before use under Free-Only Lock.`,
    };
  }

  if (providerId === 'llm7') {
    if (hasLiveVerifiedHit()) return { allowed: true };
    return {
      allowed: false,
      reason: `LLM7 recurring free quota is unverified — blocked under Free-Only Lock.`,
    };
  }

  if (providerId === 'modelscope') {
    if (MODELSCOPE_CURATED_FREE_ALLOWLIST.has(lower)) return { allowed: true };
    if (hasLiveVerifiedHit()) return { allowed: true };
    return {
      allowed: false,
      reason: `ModelScope model "${clean}" is not verified free — blocked by Free-Only Lock.`,
    };
  }

  const allowlistMap: Partial<Record<RouterProviderId, { list: ReadonlySet<string>; nonChat?: RegExp }>> = {
    nvidia: { list: NVIDIA_VERIFIED_FREE_MODELS, nonChat: NVIDIA_NON_CHAT_RE },
    gemini: { list: GEMINI_VERIFIED_FREE_MODELS, nonChat: GEMINI_NON_CHAT_RE },
    groq: { list: GROQ_VERIFIED_FREE_MODELS, nonChat: GROQ_NON_CHAT_RE },
    cohere: { list: COHERE_VERIFIED_FREE_MODELS, nonChat: COHERE_NON_CHAT_RE },
    mistral: { list: MISTRAL_VERIFIED_FREE_MODELS, nonChat: MISTRAL_NON_CHAT_RE },
    cloudflare: { list: CLOUDFLARE_VERIFIED_FREE_MODELS, nonChat: CLOUDFLARE_NON_CHAT_RE },
    ovh: { list: OVH_VERIFIED_FREE_MODELS, nonChat: NVIDIA_NON_CHAT_RE },
    aihorde: { list: AIHORDE_VERIFIED_FREE_MODELS, nonChat: NVIDIA_NON_CHAT_RE },
    pollinations: { list: POLLINATIONS_VERIFIED_FREE_MODELS, nonChat: NVIDIA_NON_CHAT_RE },
    typhoon: { list: TYPHOON_VERIFIED_FREE_MODELS, nonChat: NVIDIA_NON_CHAT_RE },
    sealion: { list: SEALION_VERIFIED_FREE_MODELS, nonChat: NVIDIA_NON_CHAT_RE },
  };

  const entryRule = allowlistMap[providerId];
  if (entryRule) {
    if (providerId === 'nvidia' && isRetiredNvidiaModel(clean)) {
      return {
        allowed: false,
        reason: `NVIDIA model "${clean}" is retired — blocked by Free-Only Lock.`,
      };
    }
    if (entryRule.nonChat && entryRule.nonChat.test(clean)) {
      return {
        allowed: false,
        reason: `${getRouterPreset(providerId).shortName} model "${clean}" is non-chat or deprecated.`,
      };
    }
    if (entryRule.list.has(lower) || hasLiveVerifiedHit()) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `${getRouterPreset(providerId).shortName} model "${clean}" is not verified free — blocked by Free-Only Lock.`,
    };
  }

  return {
    allowed: false,
    reason: `Provider "${providerId}" model "${clean}" is not verified free — blocked by Free-Only Lock.`,
  };
}

// --- Quarantine & Model Health Memory ---
export function isModelQuarantined(
  healthCache: Record<string, ModelHealthRecord> | undefined,
  providerId: RouterProviderId,
  modelId: string,
  freeOnlyLock: boolean,
  nowMs = Date.now()
): boolean {
  if (!healthCache || !modelId) return false;
  const rec = healthCache[normalizeHealthKey(providerId, modelId)];
  if (!rec || rec.status !== 'quarantined') return false;
  if (rec.permanentUnderFreeLock && freeOnlyLock) return true;
  if (typeof rec.quarantinedUntil === 'number' && rec.quarantinedUntil > nowMs) return true;
  return false;
}

export function recordModelHealthSuccess(
  prevCache: Record<string, ModelHealthRecord> | undefined,
  providerId: RouterProviderId,
  modelId: string,
  options?: { latencyMs?: number; usedTools?: boolean; nowMs?: number }
): Record<string, ModelHealthRecord> {
  const nowMs = options?.nowMs ?? Date.now();
  const key = normalizeHealthKey(providerId, modelId);
  const existing = prevCache?.[key];
  const prevLat = existing?.ewmaLatencyMs;
  const nextLat =
    typeof options?.latencyMs === 'number' && Number.isFinite(options.latencyMs) && options.latencyMs > 0
      ? typeof prevLat === 'number'
        ? Math.round(prevLat * 0.65 + options.latencyMs * 0.35)
        : Math.round(options.latencyMs)
      : prevLat;

  return {
    ...(prevCache || {}),
    [key]: {
      providerId,
      modelId,
      status: 'verified',
      reason: undefined,
      quarantinedUntil: undefined,
      permanentUnderFreeLock: false,
      lastError: undefined,
      lastStatus: 200,
      ewmaLatencyMs: nextLat,
      successCount: (existing?.successCount || 0) + 1,
      failCount: existing?.failCount || 0,
      toolSuccessCount: (existing?.toolSuccessCount || 0) + (options?.usedTools ? 1 : 0),
      lastCheckedAt: nowMs,
      lastSuccessAt: nowMs,
    },
  };
}

export function recordModelHealthFailure(
  prevCache: Record<string, ModelHealthRecord> | undefined,
  providerId: RouterProviderId,
  modelId: string,
  status: number | undefined,
  errorMsg: string,
  nowMs = Date.now()
): Record<string, ModelHealthRecord> {
  const key = normalizeHealthKey(providerId, modelId);
  const existing = prevCache?.[key];
  const lower = String(errorMsg || '').toLowerCase();

  let reason: ModelQuarantineReason | undefined;
  let quarantinedUntil: number | undefined;
  let permanentUnderFreeLock = false;
  let nextStatus: ModelHealthRecord['status'] = existing?.status || 'unknown';

  if (status === 402 || /payment required|insufficient balance|insufficient credits|billing/i.test(lower)) {
    reason = 'paid_402';
    permanentUnderFreeLock = true;
    nextStatus = 'quarantined';
  } else if (status === 410 || isModelRetiredMessage(errorMsg)) {
    reason = 'retired_410';
    quarantinedUntil = nowMs + QUARANTINE_410_MS;
    nextStatus = 'quarantined';
  } else if (status === 404 || isModelNotFoundMessage(errorMsg)) {
    reason = 'not_found_404';
    quarantinedUntil = nowMs + QUARANTINE_404_MS;
    nextStatus = 'quarantined';
  } else if (isDegradedOrJetStreamOutageMessage(errorMsg)) {
    reason = 'degraded_outage';
    quarantinedUntil = nowMs + QUARANTINE_DEGRADED_MS;
    nextStatus = 'quarantined';
  } else if (status === 403) {
    reason = 'permission_403';
    quarantinedUntil = nowMs + QUARANTINE_403_MS;
    // Do NOT globally quarantine model across providers on key-specific 403, only record softly
    nextStatus = existing?.status === 'verified' ? 'verified' : 'unknown';
  } else if (status === 502 || status === 503 || status === 504) {
    reason = 'transient';
    // Transient overload never permanently quarantines
  }

  return {
    ...(prevCache || {}),
    [key]: {
      providerId,
      modelId,
      status: nextStatus,
      reason: reason ?? existing?.reason,
      quarantinedUntil: quarantinedUntil ?? existing?.quarantinedUntil,
      permanentUnderFreeLock: permanentUnderFreeLock || existing?.permanentUnderFreeLock,
      lastError: errorMsg.slice(0, 240),
      lastStatus: status,
      ewmaLatencyMs: existing?.ewmaLatencyMs,
      successCount: existing?.successCount || 0,
      failCount: (existing?.failCount || 0) + 1,
      toolSuccessCount: existing?.toolSuccessCount || 0,
      lastCheckedAt: nowMs,
      lastSuccessAt: existing?.lastSuccessAt,
    },
  };
}

export function listQuarantinedModels(
  healthCache: Record<string, ModelHealthRecord> | undefined,
  freeOnlyLock: boolean,
  nowMs = Date.now()
): ModelHealthRecord[] {
  if (!healthCache) return [];
  return Object.values(healthCache)
    .filter((rec) => {
      if (rec.status !== 'quarantined') return false;
      if (rec.permanentUnderFreeLock && freeOnlyLock) return true;
      return typeof rec.quarantinedUntil === 'number' && rec.quarantinedUntil > nowMs;
    })
    .sort((a, b) => b.lastCheckedAt - a.lastCheckedAt);
}

export function unquarantineModel(
  healthCache: Record<string, ModelHealthRecord> | undefined,
  providerId: RouterProviderId,
  modelId: string
): Record<string, ModelHealthRecord> {
  if (!healthCache) return {};
  const next = { ...healthCache };
  delete next[normalizeHealthKey(providerId, modelId)];
  return next;
}

/**
 * Pick the best verified-free, non-quarantined chat model for a provider entry.
 */
export function resolveAutoModelForEntry(
  entry: RouterKeyEntry,
  options?: {
    catalog?: ProviderFreeCatalog | null;
    healthCache?: Record<string, ModelHealthRecord>;
    freeOnlyLock?: boolean;
    preferTools?: boolean;
    nowMs?: number;
  }
): string {
  const freeOnly = options?.freeOnlyLock !== false;
  const nowMs = options?.nowMs ?? Date.now();
  const preset = getRouterPreset(entry.providerId);
  const catalog = options?.catalog || buildCuratedFreeCatalog(entry.providerId, nowMs);

  // Explicit pinned mode when allowed
  if (entry.modelMode === 'pinned' && entry.defaultModel && entry.defaultModel.toLowerCase() !== 'auto') {
    const check = freeOnly
      ? isModelAllowedUnderFreeLock(entry.providerId, entry.defaultModel, {
          catalog,
          healthCache: options?.healthCache,
          entry,
          allowCuratedFallback: true,
        })
      : { allowed: true };
    if (
      check.allowed &&
      !isModelQuarantined(options?.healthCache, entry.providerId, entry.defaultModel, freeOnly, nowMs)
    ) {
      return entry.defaultModel;
    }
  }

  // OpenRouter prefers official smart router openrouter/free when tools/auto are needed
  if (entry.providerId === 'openrouter' && freeOnly) {
    if (!isModelQuarantined(options?.healthCache, 'openrouter', 'openrouter/free', true, nowMs)) {
      return 'openrouter/free';
    }
  }

  if (entry.providerId === 'kilo' && freeOnly) {
    if (!isModelQuarantined(options?.healthCache, 'kilo', 'kilo-auto/free', true, nowMs)) {
      return 'kilo-auto/free';
    }
  }

  const candidates = catalog.models.filter((m) => {
    if (freeOnly) {
      const allowed = isModelAllowedUnderFreeLock(entry.providerId, m.id, {
        catalog,
        healthCache: options?.healthCache,
        entry,
        allowCuratedFallback: true,
      });
      if (!allowed.allowed) return false;
    }
    return !isModelQuarantined(options?.healthCache, entry.providerId, m.id, freeOnly, nowMs);
  });

  if (candidates.length > 0) {
    // Score: verified health > tool support (when needed) > curated order > latency
    const ranked = [...candidates].sort((a, b) => {
      const ha = options?.healthCache?.[normalizeHealthKey(entry.providerId, a.id)];
      const hb = options?.healthCache?.[normalizeHealthKey(entry.providerId, b.id)];
      const aVer = ha?.status === 'verified' ? 1 : 0;
      const bVer = hb?.status === 'verified' ? 1 : 0;
      if (aVer !== bVer) return bVer - aVer;
      if (options?.preferTools) {
        const at = a.supportsTools ? 1 : 0;
        const bt = b.supportsTools ? 1 : 0;
        if (at !== bt) return bt - at;
      }
      const aCur = preset.suggestedModels.indexOf(a.id);
      const bCur = preset.suggestedModels.indexOf(b.id);
      if ((aCur >= 0 ? aCur : 999) !== (bCur >= 0 ? bCur : 999)) {
        return (aCur >= 0 ? aCur : 999) - (bCur >= 0 ? bCur : 999);
      }
      return (ha?.ewmaLatencyMs ?? 1500) - (hb?.ewmaLatencyMs ?? 1500);
    });
    return ranked[0].id;
  }

  return preset.defaultModel || '';
}

/**
 * Auto-heal saved routes pinned to paid, retired (410), or quarantined (404/402) models.
 * Keeps every API key completely untouched and returns a concise summary banner.
 */
export function autoHealRouterEntries(
  config: AiRouterConfig,
  nowMs = Date.now()
): { config: AiRouterConfig; healedCount: number; summary?: string } {
  const freeOnly = isFreeOnlyLockEnabled(config);
  const catalogs = config.providerCatalogs || {};
  const healthCache = config.modelHealthCache || {};
  const countsByGroup = new Map<string, number>();
  let healedCount = 0;

  const entries = config.entries.map((entry) => {
    const model = (entry.defaultModel || '').trim();
    const cat = catalogs[entry.providerId] || buildCuratedFreeCatalog(entry.providerId, nowMs);
    const isPaidOrBlocked =
      freeOnly &&
      entry.providerId !== 'custom' &&
      !isModelAllowedUnderFreeLock(entry.providerId, model, {
        catalog: cat,
        healthCache,
        entry,
        allowCuratedFallback: true,
      }).allowed;
    const isRetired = entry.providerId === 'nvidia' && isRetiredNvidiaModel(model);
    const isQuarantined =
      Boolean(model) && isModelQuarantined(healthCache, entry.providerId, model, freeOnly, nowMs);
    const isStale410Or404 =
      entry.lastStatus === 410 ||
      /has reached its end of life|model retired/i.test(entry.lastError || '');

    if (!isPaidOrBlocked && !isRetired && !isQuarantined && !isStale410Or404) {
      return entry;
    }

    const replacement = resolveAutoModelForEntry(
      { ...entry, modelMode: 'auto' },
      { catalog: cat, healthCache, freeOnlyLock: freeOnly, nowMs }
    );
    healedCount++;
    const labelKey = isRetired
      ? 'retired NVIDIA'
      : isPaidOrBlocked && entry.providerId === 'openrouter'
      ? `paid OpenRouter`
      : isPaidOrBlocked
      ? `paid ${getRouterPreset(entry.providerId).shortName}`
      : getRouterPreset(entry.providerId).shortName;
    const arrowTarget =
      entry.providerId === 'openrouter'
        ? 'openrouter/free'
        : entry.providerId === 'kilo'
        ? 'kilo-auto/free'
        : entry.providerId === 'nvidia'
        ? 'live auto-discovery'
        : replacement;
    const mapKey = `${labelKey}|||${arrowTarget}`;
    countsByGroup.set(mapKey, (countsByGroup.get(mapKey) || 0) + 1);

    const nextModelCooldowns = entry.modelCooldowns ? { ...entry.modelCooldowns } : undefined;
    if (nextModelCooldowns && model) {
      delete nextModelCooldowns[model.toLowerCase()];
    }

    return {
      ...entry,
      modelMode: 'auto' as const,
      defaultModel: replacement,
      modelCooldowns:
        nextModelCooldowns && Object.keys(nextModelCooldowns).length > 0
          ? nextModelCooldowns
          : undefined,
      status:
        entry.status === 'error' ||
        entry.status === 'exhausted_402' ||
        entry.lastStatus === 410
          ? ('untested' as const)
          : entry.status,
      lastError: isStale410Or404 || isPaidOrBlocked ? undefined : entry.lastError,
      lastStatus: isStale410Or404 || isPaidOrBlocked ? undefined : entry.lastStatus,
    };
  });

  if (healedCount === 0) {
    return { config, healedCount: 0 };
  }

  const phrases = Array.from(countsByGroup.entries()).map(([k, count]) => {
    const [label, target] = k.split('|||');
    return `${count} ${label} route${count === 1 ? '' : 's'} → ${target}`;
  });
  const summary = `Free-Only Lock auto-switched ${phrases.join(' and ')}`;

  return {
    healedCount,
    summary,
    config: {
      ...config,
      entries,
      autoHealNotice: summary,
    },
  };
}

/**
 * Compute remaining quota headroom ratio (0 = exhausted, 1 = full headroom).
 */
function computeHeadroomScore(entry: RouterKeyEntry): number {
  if (
    entry.rateHeaders?.freeModelDailyLimit &&
    entry.rateHeaders.freeModelDailyLimit > 0 &&
    entry.rateHeaders.freeModelDailyUsed !== undefined
  ) {
    return Math.max(
      0,
      Math.min(1, 1 - entry.rateHeaders.freeModelDailyUsed / entry.rateHeaders.freeModelDailyLimit)
    );
  }
  if (
    entry.rateHeaders?.limitRequests &&
    entry.rateHeaders.limitRequests > 0 &&
    entry.rateHeaders.remainingRequests !== undefined
  ) {
    return Math.max(
      0,
      Math.min(1, entry.rateHeaders.remainingRequests / entry.rateHeaders.limitRequests)
    );
  }
  if (entry.rpdLimit && entry.rpdLimit > 0) {
    return Math.max(0, Math.min(1, 1 - entry.requestsToday / entry.rpdLimit));
  }
  if (entry.monthlyLimit && entry.monthlyLimit > 0) {
    return Math.max(0, Math.min(1, 1 - entry.requestsThisMonth / entry.monthlyLimit));
  }
  return 0.7; // Unknown limit defaults neutral-high
}

/**
 * Score a candidate (entry, model) pair for FreeLLMAPI-style Smart Auto-Routing.
 * Higher score wins.
 */
export function scoreRouterCandidate(
  entry: RouterKeyEntry,
  modelId: string,
  options: {
    profile: AutoRoutingProfile;
    preferTools?: boolean;
    catalog?: ProviderFreeCatalog | null;
    healthCache?: Record<string, ModelHealthRecord>;
  }
): number {
  const { profile, preferTools, catalog, healthCache } = options;
  if (profile === 'failover') {
    return 10000 - entry.priorityOrder;
  }

  const health = healthCache?.[normalizeHealthKey(entry.providerId, modelId)];
  const catItem = catalog?.models.find((m) => m.id === modelId);
  const supportsTools = catItem?.supportsTools ?? entry.supportsTools !== false;
  const ctx = catItem?.contextWindow ?? 0;

  const totalAttempts = (health?.successCount || 0) + (health?.failCount || 0);
  const reliability =
    totalAttempts > 0 ? (health!.successCount + 1) / (totalAttempts + 2) : entry.status === 'ready' ? 0.78 : 0.6;
  const latencyMs = health?.ewmaLatencyMs ?? 1200;
  const speedScore = Math.max(0, Math.min(1, 1 - Math.min(latencyMs, 6000) / 6000));
  const headroom = computeHeadroomScore(entry);
  const toolScore = supportsTools ? 1 : 0;
  const ctxScore = ctx > 0 ? Math.min(1, ctx / 128_000) : 0.35;
  const verifiedBonus = health?.status === 'verified' ? 0.15 : 0;

  if (profile === 'fastest') {
    return (
      speedScore * 55 +
      reliability * 20 +
      headroom * 15 +
      (preferTools ? toolScore * 20 : 0) +
      verifiedBonus * 10
    );
  }

  if (profile === 'coding') {
    return (
      toolScore * 45 +
      ctxScore * 20 +
      reliability * 20 +
      headroom * 10 +
      speedScore * 5 +
      verifiedBonus * 10
    );
  }

  // 'balanced' (default)
  return (
    reliability * 30 +
    headroom * 22 +
    speedScore * 20 +
    (preferTools ? toolScore * 35 : toolScore * 12) +
    ctxScore * 8 +
    verifiedBonus * 12
  );
}

// --- Deduplicated 6h Live Catalog Sync Engine ---
const inFlightCatalogSyncs = new Map<RouterProviderId, Promise<ProviderFreeCatalog>>();

export function __resetInFlightCatalogSyncsForTests(): void {
  inFlightCatalogSyncs.clear();
}

export async function syncProviderFreeCatalog(
  providerId: RouterProviderId,
  seedEntry: RouterKeyEntry | undefined,
  options?: {
    existingCatalog?: ProviderFreeCatalog | null;
    healthCache?: Record<string, ModelHealthRecord>;
    force?: boolean;
    fetchImpl?: typeof fetch;
    nowMs?: number;
  }
): Promise<ProviderFreeCatalog> {
  const nowMs = options?.nowMs ?? Date.now();
  const existing = options?.existingCatalog;

  // Return cached catalog if fresh (< 6h TTL) and not forced
  if (
    !options?.force &&
    existing &&
    existing.source === 'live' &&
    nowMs - existing.fetchedAt < FREE_CATALOG_TTL_MS &&
    existing.models.length > 0
  ) {
    return existing;
  }

  // Deduplicate concurrent fetches for the same providerId (21 NVIDIA keys = 1 fetch!)
  const inFlight = inFlightCatalogSyncs.get(providerId);
  if (inFlight && !options?.force) {
    return inFlight;
  }

  const fetchFn = options?.fetchImpl || fetch;

  const task = (async (): Promise<ProviderFreeCatalog> => {
    try {
      let path = '/models';
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const cleanKey = (seedEntry?.apiKey || '').trim();
      if (cleanKey) {
        headers['x-provider-api-key'] = cleanKey;
      }

      if (providerId === 'gemini') {
        if (!cleanKey) {
          return existing || buildCuratedFreeCatalog('gemini', nowMs);
        }
        const res = await fetchFn('/api/llm/models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-gemini-api-key': cleanKey },
          body: JSON.stringify({
            provider: 'gemini',
            protocol: 'gemini-interactions',
            baseUrl: 'https://generativelanguage.googleapis.com',
          }),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = await res.json().catch(() => ({}));
        // /api/llm/models may return { models: string[] } or raw Google models list
        if (Array.isArray((json as { models?: unknown[] }).models)) {
          const list = (json as { models: unknown[] }).models;
          const normalizedPayload = list.map((m) =>
            typeof m === 'string'
              ? { name: m, supportedGenerationMethods: ['generateContent'] }
              : m
          );
          return filterGeminiFreeModels({ models: normalizedPayload }, nowMs);
        }
        return filterGeminiFreeModels(json, nowMs);
      }

      if (providerId === 'cloudflare') {
        const cleanAcc = (seedEntry?.accountId || '').trim().toLowerCase();
        if (!cleanAcc || !cleanKey) {
          return existing || buildCuratedFreeCatalog('cloudflare', nowMs);
        }
        path = `/client/v4/accounts/${cleanAcc}/ai/models/search?task=Text%20Generation&hide_experimental=true&include_deprecated=false`;
      } else if (providerId === 'cohere') {
        path = '/v1/models';
      } else if (providerId === 'custom') {
        return existing || buildCuratedFreeCatalog('custom', nowMs);
      }

      // OpenRouter, Kilo, OVHcloud, AI Horde, and Pollinations allow unauthenticated GET /models!
      if (
        !cleanKey &&
        providerId !== 'openrouter' &&
        providerId !== 'kilo' &&
        providerId !== 'ovh' &&
        providerId !== 'aihorde' &&
        providerId !== 'pollinations'
      ) {
        return existing || buildCuratedFreeCatalog(providerId, nowMs);
      }

      const res = await fetchFn('/api/router/proxy', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          providerId,
          accountId: seedEntry?.accountId,
          path,
          method: 'GET',
        }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = await res.json().catch(() => ({}));

      switch (providerId) {
        case 'openrouter':
          return filterOpenRouterFreeModels(json, nowMs);
        case 'kilo':
          return filterKiloFreeModels(json, nowMs);
        case 'nvidia':
          return filterNvidiaActiveModels(json, options?.healthCache, nowMs);
        case 'cloudflare':
          return filterCloudflareTextModels(json, nowMs);
        case 'groq':
          return filterGroqChatModels(json, nowMs);
        case 'cohere':
          return filterCohereChatModels(json, nowMs);
        case 'zai':
          return filterZaiFreeModels(json, nowMs);
        case 'siliconflow':
          return filterSiliconFlowFreeModels(json, nowMs);
        case 'mistral':
          return filterMistralChatModels(json, nowMs);
        default:
          return existing || buildCuratedFreeCatalog(providerId, nowMs);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (existing) {
        return { ...existing, lastError: msg };
      }
      return { ...buildCuratedFreeCatalog(providerId, nowMs), lastError: msg };
    } finally {
      inFlightCatalogSyncs.delete(providerId);
    }
  })();

  inFlightCatalogSyncs.set(providerId, task);
  return task;
}
