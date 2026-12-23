/**
 * Phase 21 — Genuine Magpie Gateway Adapter (verified against yetone/magpie, MIT License).
 *
 * Protocol facts verified directly from https://github.com/yetone/magpie.git
 * (HEAD a5b83b5af463ef24372e42ec7ec21670a21fddb4):
 *   - Default local gateway: http://127.0.0.1:3425
 *   - Identity/health probe: GET /api/hello  -> { "name": "magpie", "version": "..." }
 *   - Model catalog:         GET /v1/models  -> OpenAI/Anthropic/OpenRouter extended schema
 *   - Ollama compat routes:  GET /api/version, GET /api/tags, POST /api/show, POST /api/chat
 *   - Inference protocols:   /v1/chat/completions, /v1/responses, /v1/messages, /v1beta/models/*
 *   - Quota summary:         GET /v1/magpie/quotas
 *   - Auth: Loopback accepts local requests without a key; remote/shared endpoints
 *     require a gateway key via Authorization: Bearer <key>.
 *
 * Guarantees:
 *   - NEVER claims connected just because a URL was typed.
 *   - NEVER reports a non-Magpie OpenAI server as Magpie.
 *   - NEVER labels models with unknown pricing as free.
 *   - Blocks cloud metadata, unsafe schemes, and non-authorized private LAN targets.
 */

import type {
  ExecutionCostCategory,
  MagpieDiscoveredModel,
  MagpieDiscoveryResult,
  MagpieHelloResult,
  MagpieQuotaInfo,
  ModelModality,
} from './types.js';

export const MAGPIE_DEFAULT_LOCAL_URL = 'http://127.0.0.1:3425';
export const MAGPIE_REPO_URL = 'https://github.com/yetone/magpie.git';
export const MAGPIE_LICENSE = 'MIT';

function isIpv4PrivateOrMetadata(host: string): { isLoopback: boolean; isMetadata: boolean; isPrivateLan: boolean } {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0') {
    return { isLoopback: true, isMetadata: false, isPrivateLan: false };
  }
  if (h === '169.254.169.254' || h === 'metadata.google.internal' || h.startsWith('169.254.')) {
    return { isLoopback: false, isMetadata: true, isPrivateLan: false };
  }
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) {
    return { isLoopback: false, isMetadata: false, isPrivateLan: true };
  }
  return { isLoopback: false, isMetadata: false, isPrivateLan: false };
}

/**
 * Validates a Magpie or local inference gateway endpoint URL.
 * Allows http/https on explicit loopback (127.0.0.1 / localhost / ::1) or https://
 * on public hosts. Strictly blocks metadata endpoints, unsafe schemes, and
 * unapproved private-LAN targets.
 */
export function validateGatewayUrl(
  rawUrl: string,
  opts?: { allowAuthorizedLan?: boolean }
): { ok: boolean; normalized?: string; isLoopback?: boolean; error?: string } {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return { ok: false, error: 'Endpoint URL is required.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid endpoint URL format.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// (loopback) and https:// endpoints are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Embedded credentials in URLs are not allowed. Use the auth token field.' };
  }
  const cls = isIpv4PrivateOrMetadata(parsed.hostname);
  if (cls.isMetadata) {
    return { ok: false, error: 'Blocked cloud metadata endpoint.' };
  }
  if (cls.isPrivateLan && !opts?.allowAuthorizedLan) {
    return { ok: false, error: 'Private LAN endpoints require explicit authorization.' };
  }
  if (!cls.isLoopback && !cls.isPrivateLan && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Remote gateway endpoints must use https://.' };
  }
  const normalized = parsed.toString().replace(/\/+$/, '');
  return { ok: true, normalized, isLoopback: cls.isLoopback };
}

function classifyMagpieModelPricing(raw: Record<string, unknown>, id: string): {
  category: ExecutionCostCategory;
  note: string;
  location: 'local' | 'remote' | 'unknown';
} {
  const ownedBy = String(raw.owned_by || raw.magpie_by || '').toLowerCase();
  const magpiePrice = typeof raw.magpie_price === 'string' ? raw.magpie_price.toLowerCase().trim() : '';
  const lowerId = id.toLowerCase();
  const isLocalHint =
    /ollama|lmstudio|lm-studio|llama\.?cpp|llamacpp|local|mlx|vllm/.test(ownedBy) ||
    /^(ollama|local|lmstudio|llamacpp)\//.test(lowerId);

  if (isLocalHint) {
    return {
      category: 'local_free',
      note: 'Local runtime reported by Magpie ($0 API cost).',
      location: 'local',
    };
  }

  // Check explicit OpenRouter-style pricing object when present
  const pricing = raw.pricing as { prompt?: string | number; completion?: string | number } | undefined;
  if (pricing && (pricing.prompt !== undefined || pricing.completion !== undefined)) {
    const p = Number(pricing.prompt ?? NaN);
    const c = Number(pricing.completion ?? NaN);
    if (Number.isFinite(p) && Number.isFinite(c)) {
      if (p === 0 && c === 0) {
        return {
          category: 'free_remote_tier',
          note: 'Gateway reports $0 prompt/completion pricing (verify provider limits).',
          location: 'remote',
        };
      }
      if (p > 0 || c > 0) {
        return {
          category: 'paid_disabled',
          note: `Paid pricing reported (prompt: ${pricing.prompt}, completion: ${pricing.completion}). Disabled by Free-Only policy.`,
          location: 'remote',
        };
      }
    }
  }

  if (magpiePrice) {
    if (/\bfree\b|\$0(?:\.0+)?\b/.test(magpiePrice)) {
      return {
        category: 'limited_free_tier',
        note: `Gateway price note: "${raw.magpie_price}" (treat as limited free tier until verified).`,
        location: 'remote',
      };
    }
    if (/\$[1-9]|\$0\.0*[1-9]|paid|plan|subscription|credit/.test(magpiePrice)) {
      return {
        category: 'paid_disabled',
        note: `Gateway reports paid/plan pricing ("${raw.magpie_price}"). Disabled by default under Free-Only policy.`,
        location: 'remote',
      };
    }
  }

  // Explicitly recognize known paid cloud model IDs when no zero-cost proof exists
  if (/(^|\/)(openai|anthropic|claude|gpt-[345]|o[134](?=$|[^a-z0-9])|grok|bedrock|vertex)/i.test(id)) {
    return {
      category: 'paid_disabled',
      note: 'Remote vendor model — assumed paid unless explicitly verified free. Disabled by default.',
      location: 'remote',
    };
  }

  // CRITICAL RULE: Never label unknown pricing as free!
  return {
    category: 'unknown_not_verified',
    note: 'Pricing not declared by gateway. Never labeled free automatically.',
    location: ownedBy ? 'remote' : 'unknown',
  };
}

function parseModalities(raw: unknown, supportsImages?: boolean): ModelModality[] {
  const out = new Set<ModelModality>();
  if (Array.isArray(raw)) {
    for (const m of raw) {
      const s = String(m).toLowerCase();
      if (s.includes('text')) out.add('text');
      if (s.includes('image') || s.includes('vision')) out.add('image');
      if (s.includes('audio')) out.add('audio');
      if (s.includes('video')) out.add('video');
      if (s.includes('embed')) out.add('embedding');
    }
  }
  if (supportsImages) out.add('image');
  if (out.size === 0) out.add('text');
  return [...out];
}

function extractModelFamily(id: string): string {
  const bare = id.includes('/') ? id.split('/').slice(1).join('/') : id;
  const known = ['qwen', 'llama', 'deepseek', 'gemma', 'mistral', 'phi', 'codellama', 'claude', 'gpt', 'gemini', 'kimi', 'glm'];
  const lower = bare.toLowerCase();
  for (const k of known) {
    if (lower.includes(k)) return k;
  }
  return bare.split(/[:\-_]/)[0] || 'unknown';
}

function redactToken(text: string, token?: string): string {
  if (!token || !token.trim()) return text;
  return text.split(token.trim()).join('[REDACTED]');
}

/**
 * Genuine Magpie identity probe: GET {baseUrl}/api/hello
 * Expects `{ "name": "magpie", "version": "..." }` per yetone/magpie gateway.go.
 */
export async function probeMagpieHello(
  baseUrl: string,
  opts?: { gatewayToken?: string; fetchImpl?: typeof fetch; timeoutMs?: number; allowAuthorizedLan?: boolean }
): Promise<MagpieHelloResult> {
  const startedAt = Date.now();
  const check = validateGatewayUrl(baseUrl, { allowAuthorizedLan: opts?.allowAuthorizedLan });
  if (!check.ok || !check.normalized) {
    return { ok: false, isMagpie: false, endpoint: baseUrl, latencyMs: 0, error: check.error, checkedAt: Date.now() };
  }

  const f = opts?.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 6000);
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts?.gatewayToken?.trim()) headers.Authorization = `Bearer ${opts.gatewayToken.trim()}`;
    const res = await f(`${check.normalized}/api/hello`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        isMagpie: false,
        endpoint: check.normalized,
        statusCode: res.status,
        latencyMs: Date.now() - startedAt,
        error:
          res.status === 401 || res.status === 403
            ? 'Magpie gateway requires an authorized Bearer key.'
            : res.status === 404
            ? 'Endpoint did not answer GET /api/hello — not a compatible Magpie gateway.'
            : `Gateway answered HTTP ${res.status}.`,
        checkedAt: Date.now(),
      };
    }
    const body = (await res.json().catch(() => ({}))) as { name?: string; version?: string };
    const isMagpie = String(body.name || '').toLowerCase() === 'magpie';
    if (!isMagpie) {
      return {
        ok: false,
        isMagpie: false,
        endpoint: check.normalized,
        name: body.name,
        version: body.version,
        statusCode: res.status,
        latencyMs: Date.now() - startedAt,
        error: 'Endpoint responded to /api/hello, but did not identify itself as "magpie".',
        checkedAt: Date.now(),
      };
    }
    return {
      ok: true,
      isMagpie: true,
      endpoint: check.normalized,
      name: body.name,
      version: body.version ? String(body.version) : undefined,
      statusCode: res.status,
      latencyMs: Date.now() - startedAt,
      checkedAt: Date.now(),
    };
  } catch (err) {
    const msg = redactToken(err instanceof Error ? err.message : String(err), opts?.gatewayToken);
    return {
      ok: false,
      isMagpie: false,
      endpoint: check.normalized,
      latencyMs: Date.now() - startedAt,
      error: `Could not reach Magpie gateway at ${check.normalized}: ${msg}`,
      checkedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Discovers models exposed by a Magpie gateway via GET {baseUrl}/v1/models.
 */
export async function discoverMagpieModels(
  baseUrl: string,
  opts?: { gatewayToken?: string; fetchImpl?: typeof fetch; timeoutMs?: number; allowAuthorizedLan?: boolean }
): Promise<MagpieDiscoveryResult> {
  const startedAt = Date.now();
  const check = validateGatewayUrl(baseUrl, { allowAuthorizedLan: opts?.allowAuthorizedLan });
  if (!check.ok || !check.normalized) {
    return { ok: false, endpoint: baseUrl, models: [], count: 0, latencyMs: 0, error: check.error, checkedAt: Date.now() };
  }

  const f = opts?.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 8000);
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts?.gatewayToken?.trim()) headers.Authorization = `Bearer ${opts.gatewayToken.trim()}`;
    const res = await f(`${check.normalized}/v1/models`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        endpoint: check.normalized,
        models: [],
        count: 0,
        statusCode: res.status,
        latencyMs: Date.now() - startedAt,
        error:
          res.status === 401 || res.status === 403
            ? 'Magpie gateway rejected the token when listing /v1/models.'
            : `Magpie /v1/models returned HTTP ${res.status}.`,
        checkedAt: Date.now(),
      };
    }

    const body = (await res.json().catch(() => ({}))) as { data?: Array<Record<string, unknown>> };
    const rows = Array.isArray(body.data) ? body.data : [];
    const models: MagpieDiscoveredModel[] = rows
      .filter((r) => typeof r.id === 'string' && r.id.trim().length > 0)
      .map((r) => {
        const id = String(r.id).trim();
        const pricing = classifyMagpieModelPricing(r, id);
        const rawParams = Array.isArray(r.supported_parameters)
          ? r.supported_parameters.map((p) => String(p).toLowerCase())
          : [];
        const rawLevels = Array.isArray(r.supported_reasoning_levels)
          ? r.supported_reasoning_levels.map((l) =>
              typeof l === 'string' ? l : String((l as { effort?: string }).effort || '')
            ).filter(Boolean)
          : Array.isArray(r.reasoning_levels)
          ? r.reasoning_levels.map((l) => String(l))
          : undefined;
        const modalities = parseModalities(r.modalities ?? r.input_modalities, Boolean(r.supports_images));
        const outputModalities = parseModalities(r.output_modalities);
        const contextWindow =
          typeof r.context_window === 'number'
            ? r.context_window
            : typeof r.context_length === 'number'
            ? r.context_length
            : typeof r.max_input_tokens === 'number'
            ? r.max_input_tokens
            : undefined;
        const maxOutputTokens =
          typeof r.max_output_tokens === 'number'
            ? r.max_output_tokens
            : typeof r.max_tokens === 'number'
            ? r.max_tokens
            : undefined;

        const provider = String(r.owned_by || r.magpie_by || (id.includes('/') ? id.split('/')[0] : 'magpie'));
        const supportsToolCalling =
          Boolean(r.tool_call) || rawParams.includes('tools') || rawParams.includes('function_call');
        const supportsStructuredOutput =
          rawParams.includes('response_format') || rawParams.includes('structured_outputs');
        const supportsReasoning = Boolean(r.reasoning) || Boolean(rawLevels && rawLevels.length > 0);

        return {
          id,
          displayName: String(r.display_name || r.magpie_label || r.name || id),
          provider,
          modelFamily: extractModelFamily(id),
          contextWindow,
          maxOutputTokens,
          modalities,
          outputModalities,
          supportsToolCalling,
          supportsStructuredOutput,
          supportsReasoning,
          reasoningLevels: rawLevels,
          executionLocation: pricing.location,
          pricingCategory: pricing.category,
          pricingNote: pricing.note,
          nativeEndpoints: Array.isArray(r.native_endpoints) ? r.native_endpoints.map(String) : undefined,
          magpieVia: Array.isArray(r.magpie_via) ? r.magpie_via.map(String) : undefined,
          magpieBy: typeof r.magpie_by === 'string' ? r.magpie_by : undefined,
          connectionStatus: pricing.category === 'paid_disabled' ? 'disabled_paid' : 'available',
        };
      });

    return {
      ok: true,
      endpoint: check.normalized,
      models,
      count: models.length,
      latencyMs: Date.now() - startedAt,
      checkedAt: Date.now(),
    };
  } catch (err) {
    const msg = redactToken(err instanceof Error ? err.message : String(err), opts?.gatewayToken);
    return {
      ok: false,
      endpoint: check.normalized,
      models: [],
      count: 0,
      latencyMs: Date.now() - startedAt,
      error: `Failed to discover Magpie models: ${msg}`,
      checkedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches optional Magpie quota summary via GET {baseUrl}/v1/magpie/quotas.
 */
export async function fetchMagpieQuotas(
  baseUrl: string,
  opts?: { gatewayToken?: string; fetchImpl?: typeof fetch; timeoutMs?: number; allowAuthorizedLan?: boolean }
): Promise<MagpieQuotaInfo> {
  const check = validateGatewayUrl(baseUrl, { allowAuthorizedLan: opts?.allowAuthorizedLan });
  if (!check.ok || !check.normalized) {
    return { ok: false, supported: false, error: check.error, checkedAt: Date.now() };
  }
  const f = opts?.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 5000);
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts?.gatewayToken?.trim()) headers.Authorization = `Bearer ${opts.gatewayToken.trim()}`;
    const res = await f(`${check.normalized}/v1/magpie/quotas`, { method: 'GET', headers, signal: controller.signal });
    if (!res.ok) {
      return {
        ok: false,
        supported: res.status !== 404,
        error: res.status === 404 ? 'Quotas endpoint not exposed on this version.' : `Quotas endpoint returned HTTP ${res.status}.`,
        checkedAt: Date.now(),
      };
    }
    const text = (await res.text()).slice(0, 16_000);
    return { ok: true, supported: true, rawSummary: text, checkedAt: Date.now() };
  } catch (err) {
    return {
      ok: false,
      supported: false,
      error: redactToken(err instanceof Error ? err.message : String(err), opts?.gatewayToken),
      checkedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}
