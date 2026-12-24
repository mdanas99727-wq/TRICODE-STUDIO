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

const METADATA_HOSTS = new Set([
  '169.254.169.254',
  '100.100.100.200',
  'fd00:ec2::254',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.com',
  'metadata.aws.internal',
  'metadata.internal',
]);

function isObfuscatedIpv4(host: string): boolean {
  if (/^0x[0-9a-f]+$/i.test(host) || /^\d+$/.test(host)) return true;
  const parts = host.split('.');
  if (parts.length >= 2 && parts.length <= 4) {
    const allNum = parts.every((p) => /^(0x[0-9a-f]+|\d+)$/i.test(p));
    if (allNum) {
      if (parts.length !== 4) return true;
      if (parts.some((p) => /^0x/i.test(p) || (p.length > 1 && p.startsWith('0')))) return true;
    }
  }
  return false;
}

function expandIpv6Lite(raw: string): number[] | null {
  let addr = raw.toLowerCase();
  const z = addr.indexOf('%');
  if (z >= 0) addr = addr.slice(0, z);
  if (!addr.includes(':')) return null;
  const lastColon = addr.lastIndexOf(':');
  const tail = addr.slice(lastColon + 1);
  if (tail.includes('.')) {
    const parts = tail.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    addr = `${addr.slice(0, lastColon)}:${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`;
  }
  const dbl = addr.split('::');
  if (dbl.length > 2) return null;
  const parse = (s: string) => {
    if (!s) return [];
    const gs = s.split(':');
    const out: number[] = [];
    for (const g of gs) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  if (dbl.length === 2) {
    const l = parse(dbl[0]);
    const r = parse(dbl[1]);
    if (!l || !r || l.length + r.length >= 8) return null;
    return [...l, ...new Array<number>(8 - l.length - r.length).fill(0), ...r];
  }
  const all = parse(addr);
  return all && all.length === 8 ? all : null;
}

function classifyGatewayHost(host: string): {
  isLoopback: boolean;
  isMetadata: boolean;
  isBlockedSpecial: boolean;
  isPrivateLan: boolean;
} {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (METADATA_HOSTS.has(h) || h.startsWith('169.254.') || h.endsWith('.metadata.google.internal')) {
    return { isLoopback: false, isMetadata: true, isBlockedSpecial: true, isPrivateLan: false };
  }
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1') {
    return { isLoopback: true, isMetadata: false, isBlockedSpecial: false, isPrivateLan: false };
  }
  // Never treat 0.0.0.0 / unspecified / reserved as loopback
  const v4 = h.split('.');
  if (v4.length === 4 && v4.every((p) => /^\d+$/.test(p))) {
    const [a, b, c, d] = v4.map(Number);
    if (a === 169 && b === 254) return { isLoopback: false, isMetadata: true, isBlockedSpecial: true, isPrivateLan: false };
    if (a === 100 && b === 100 && c === 100 && d === 200) return { isLoopback: false, isMetadata: true, isBlockedSpecial: true, isPrivateLan: false };
    if (a === 0 || a >= 224) return { isLoopback: false, isMetadata: false, isBlockedSpecial: true, isPrivateLan: false };
    if (a === 127) return { isLoopback: true, isMetadata: false, isBlockedSpecial: false, isPrivateLan: false };
    if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127)) {
      return { isLoopback: false, isMetadata: false, isBlockedSpecial: false, isPrivateLan: true };
    }
    return { isLoopback: false, isMetadata: false, isBlockedSpecial: false, isPrivateLan: false };
  }
  const v6 = expandIpv6Lite(h);
  if (v6) {
    const allZero = (n: number) => v6.slice(0, n).every((x) => x === 0);
    if (allZero(8)) return { isLoopback: false, isMetadata: false, isBlockedSpecial: true, isPrivateLan: false };
    if (allZero(7) && v6[7] === 1) return { isLoopback: true, isMetadata: false, isBlockedSpecial: false, isPrivateLan: false };
    // AWS IPv6 metadata fd00:ec2::254
    if (v6[0] === 0xfd00 && v6[1] === 0x0ec2 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0 && v6[6] === 0 && v6[7] === 0x0254) {
      return { isLoopback: false, isMetadata: true, isBlockedSpecial: true, isPrivateLan: false };
    }
    // IPv4-mapped / IPv4-compat / NAT64 / 6to4 -> block mapped forms safely
    if (allZero(5) && v6[5] === 0xffff) {
      const a = (v6[6] >> 8) & 0xff;
      const b = v6[6] & 0xff;
      const c = (v6[7] >> 8) & 0xff;
      const d = v6[7] & 0xff;
      return classifyGatewayHost(`${a}.${b}.${c}.${d}`);
    }
    if (allZero(6) && !(v6[6] === 0 && v6[7] <= 1)) {
      const a = (v6[6] >> 8) & 0xff;
      const b = v6[6] & 0xff;
      const c = (v6[7] >> 8) & 0xff;
      const d = v6[7] & 0xff;
      return classifyGatewayHost(`${a}.${b}.${c}.${d}`);
    }
    if (v6[0] === 0x0064 && v6[1] === 0xff9b && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0) {
      const a = (v6[6] >> 8) & 0xff;
      const b = v6[6] & 0xff;
      const c = (v6[7] >> 8) & 0xff;
      const d = v6[7] & 0xff;
      return classifyGatewayHost(`${a}.${b}.${c}.${d}`);
    }
    if (v6[0] === 0x2002) {
      const a = (v6[1] >> 8) & 0xff;
      const b = v6[1] & 0xff;
      const c = (v6[2] >> 8) & 0xff;
      const d = v6[2] & 0xff;
      const emb = classifyGatewayHost(`${a}.${b}.${c}.${d}`);
      if (emb.isMetadata || emb.isBlockedSpecial || emb.isLoopback || emb.isPrivateLan) return emb;
    }
    if ((v6[0] & 0xffc0) === 0xfe80 || (v6[0] & 0xff00) === 0xff00) {
      return { isLoopback: false, isMetadata: false, isBlockedSpecial: true, isPrivateLan: false };
    }
    if ((v6[0] & 0xfe00) === 0xfc00) {
      return { isLoopback: false, isMetadata: false, isBlockedSpecial: false, isPrivateLan: true };
    }
  }
  return { isLoopback: false, isMetadata: false, isBlockedSpecial: false, isPrivateLan: false };
}

/**
 * Validates a Magpie or local inference gateway endpoint URL.
 * Allows http/https on explicit loopback (127.0.0.1 / localhost / ::1) or https://
 * on public hosts. Strictly blocks metadata endpoints (including fd00:ec2::254),
 * unspecified/link-local/obfuscated IPs, unsafe schemes, and unapproved private LAN targets.
 */
export function validateGatewayUrl(
  rawUrl: string,
  opts?: { allowAuthorizedLan?: boolean }
): { ok: boolean; normalized?: string; isLoopback?: boolean; isPrivateLan?: boolean; error?: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { ok: false, error: 'Endpoint URL is required.' };
  const preAuth = trimmed.match(/^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i);
  if (preAuth && preAuth[1] && isObfuscatedIpv4(preAuth[1].replace(/\.+$/, ''))) {
    return { ok: false, error: 'Alternate numeric, hex, or octal IP literals are blocked.' };
  }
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
  const bareHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (isObfuscatedIpv4(bareHost)) {
    return { ok: false, error: 'Alternate numeric, hex, or octal IP literals are blocked.' };
  }
  const cls = classifyGatewayHost(parsed.hostname);
  if (cls.isMetadata) {
    return { ok: false, error: 'Blocked cloud metadata endpoint.' };
  }
  if (cls.isBlockedSpecial) {
    return { ok: false, error: 'Blocked non-routable or link-local endpoint address.' };
  }
  if (cls.isPrivateLan && !opts?.allowAuthorizedLan) {
    return { ok: false, error: 'Private LAN endpoints require explicit authorization.' };
  }
  if (!cls.isLoopback && !cls.isPrivateLan && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Remote gateway endpoints must use https://.' };
  }
  const normalized = parsed.toString().replace(/\/+$/, '');
  return { ok: true, normalized, isLoopback: cls.isLoopback, isPrivateLan: cls.isPrivateLan };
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

function sanitizeMagpieText(text: string, token?: string): string {
  let out = String(text || '');
  if (token && token.trim()) {
    out = out.split(token.trim()).join('[REDACTED]');
  }
  // Redact common credential patterns (JWTs, Bearer tokens, API keys, key=value secrets)
  out = out
    .replace(/Bearer\s+[a-zA-Z0-9\-._~+/=]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[a-zA-Z0-9\-_]{10,}\.[a-zA-Z0-9\-_]{10,}\.[a-zA-Z0-9\-_]{10,}\b/g, '[JWT_REDACTED]')
    .replace(/\b(?:sk|mgp|tvly|ghp|gho|glpat|vcp|nfp|cfut)[_-][a-zA-Z0-9\-_]{10,}\b/gi, '[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z\-_]{20,}\b/g, '[REDACTED]')
    .replace(/\bfc-[a-fA-F0-9]{16,}\b/gi, '[REDACTED]')
    .replace(/((?:api[_-]?key|token|secret|password|authorization|x-api-key|x-gateway-token)["']?\s*[:=]\s*["']?)[^\s"',;}\]]+/gi, '$1[REDACTED]');
  return out;
}

async function readBoundedText(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const limit = Math.max(1, Math.floor(maxBytes));
  if (!res.body) {
    const raw = await res.text().catch(() => '');
    const sliced = raw.slice(0, limit);
    return { text: sliced, truncated: raw.length > limit };
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > limit) {
        const rem = limit - total;
        if (rem > 0) {
          chunks.push(value.subarray(0, rem));
          total += rem;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore
    }
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(merged), truncated };
}

/**
 * Genuine Magpie identity probe: GET {baseUrl}/api/hello
 * Expects `{ "name": "magpie", "version": "..." }` per yetone/magpie gateway.go.
 * Requires an explicit validated `fetchImpl` (never falls back to global raw `fetch`).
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
  if (!opts?.fetchImpl) {
    return {
      ok: false,
      isMagpie: false,
      endpoint: check.normalized,
      latencyMs: 0,
      error: 'No validated HTTP transport provided for Magpie probe.',
      checkedAt: Date.now(),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 6000);
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts?.gatewayToken?.trim()) headers.Authorization = `Bearer ${opts.gatewayToken.trim()}`;
    const res = await opts.fetchImpl(`${check.normalized}/api/hello`, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        isMagpie: false,
        endpoint: check.normalized,
        statusCode: res.status,
        latencyMs: Date.now() - startedAt,
        error: `Magpie gateway attempted a redirect (HTTP ${res.status}), which is blocked for security.`,
        checkedAt: Date.now(),
      };
    }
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
    const rawRead = await readBoundedText(res, 64_000);
    if (rawRead.truncated) {
      return {
        ok: false,
        isMagpie: false,
        endpoint: check.normalized,
        statusCode: res.status,
        latencyMs: Date.now() - startedAt,
        error: 'Magpie /api/hello response exceeded size limit.',
        checkedAt: Date.now(),
      };
    }
    let body: { name?: string; version?: string } = {};
    try {
      body = JSON.parse(rawRead.text) as { name?: string; version?: string };
    } catch {
      body = {};
    }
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
    const msg = sanitizeMagpieText(err instanceof Error ? err.message : String(err), opts?.gatewayToken);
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
 * Requires an explicit validated `fetchImpl` (never falls back to global raw `fetch`).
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
  if (!opts?.fetchImpl) {
    return {
      ok: false,
      endpoint: check.normalized,
      models: [],
      count: 0,
      latencyMs: 0,
      error: 'No validated HTTP transport provided for Magpie model discovery.',
      checkedAt: Date.now(),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 8000);
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts?.gatewayToken?.trim()) headers.Authorization = `Bearer ${opts.gatewayToken.trim()}`;
    const res = await opts.fetchImpl(`${check.normalized}/v1/models`, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        endpoint: check.normalized,
        models: [],
        count: 0,
        statusCode: res.status,
        latencyMs: Date.now() - startedAt,
        error: `Magpie /v1/models attempted a redirect (HTTP ${res.status}), which is blocked for security.`,
        checkedAt: Date.now(),
      };
    }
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

    const rawRead = await readBoundedText(res, 512_000);
    if (rawRead.truncated) {
      return {
        ok: false,
        endpoint: check.normalized,
        models: [],
        count: 0,
        statusCode: res.status,
        latencyMs: Date.now() - startedAt,
        error: 'Magpie /v1/models response exceeded size limit.',
        checkedAt: Date.now(),
      };
    }
    let body: { data?: Array<Record<string, unknown>> } = {};
    try {
      body = JSON.parse(rawRead.text) as { data?: Array<Record<string, unknown>> };
    } catch {
      body = {};
    }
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
    const msg = sanitizeMagpieText(err instanceof Error ? err.message : String(err), opts?.gatewayToken);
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
 * Requires an explicit validated `fetchImpl` (never falls back to global raw `fetch`).
 * Sanitizes secrets from `rawSummary` and enforces a strict byte cap.
 */
export async function fetchMagpieQuotas(
  baseUrl: string,
  opts?: { gatewayToken?: string; fetchImpl?: typeof fetch; timeoutMs?: number; allowAuthorizedLan?: boolean }
): Promise<MagpieQuotaInfo> {
  const check = validateGatewayUrl(baseUrl, { allowAuthorizedLan: opts?.allowAuthorizedLan });
  if (!check.ok || !check.normalized) {
    return { ok: false, supported: false, error: check.error, checkedAt: Date.now() };
  }
  if (!opts?.fetchImpl) {
    return {
      ok: false,
      supported: false,
      error: 'No validated HTTP transport provided for Magpie quotas probe.',
      checkedAt: Date.now(),
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 5000);
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts?.gatewayToken?.trim()) headers.Authorization = `Bearer ${opts.gatewayToken.trim()}`;
    const res = await opts.fetchImpl(`${check.normalized}/v1/magpie/quotas`, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        supported: false,
        error: `Quotas endpoint attempted a redirect (HTTP ${res.status}), which is blocked for security.`,
        checkedAt: Date.now(),
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        supported: res.status !== 404,
        error: res.status === 404 ? 'Quotas endpoint not exposed on this version.' : `Quotas endpoint returned HTTP ${res.status}.`,
        checkedAt: Date.now(),
      };
    }
    const read = await readBoundedText(res, 16_000);
    const sanitized = sanitizeMagpieText(read.text, opts?.gatewayToken).slice(0, 8_000);
    return { ok: true, supported: true, rawSummary: sanitized, checkedAt: Date.now() };
  } catch (err) {
    return {
      ok: false,
      supported: false,
      error: sanitizeMagpieText(err instanceof Error ? err.message : String(err), opts?.gatewayToken),
      checkedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}
