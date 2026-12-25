import { RouterProviderId } from '../src/shared/types.js';
import {
  getRouterPreset,
  isValidCloudflareAccountId,
  ROUTER_PROVIDER_PRESETS,
  ROUTER_PROXY_ALLOWED_HOSTNAMES,
  resolveRouterBaseUrl,
} from '../src/lib/routerProviders.js';
import { sanitizeApiKey } from '../src/lib/urlUtils.js';

import { isModelAllowedUnderFreeLock } from '../src/lib/freeCatalogEngine.js';

export interface RouterProxyRequestInput {
  providerId?: string;
  accountId?: string;
  path?: string;
  method?: string;
  body?: unknown;
  targetUrl?: string;
  freeOnlyLock?: boolean;
}

export interface ValidatedRouterProxyTarget {
  ok: true;
  providerId: RouterProviderId;
  url: string;
  method: 'GET' | 'POST';
}

export interface RejectedRouterProxyTarget {
  ok: false;
  status: number;
  error: string;
}

const ALLOWED_PROXY_METHODS = new Set(['GET', 'POST']);
const ALLOWED_PROVIDER_IDS = new Set<RouterProviderId>(
  ROUTER_PROVIDER_PRESETS.filter((p) => p.useServerProxy).map((p) => p.id)
);

export const FORWARDED_RATE_HEADERS = [
  'retry-after',
  'x-ratelimit-remaining-requests',
  'x-ratelimit-limit-requests',
  'x-ratelimit-remaining-tokens',
  'x-ratelimit-limit-tokens',
  'x-ratelimit-reset-requests',
  'x-ratelimit-reset-tokens',
  'x-request-id',
] as const;

export function extractSingleProviderKeyHeader(headerVal: string | string[] | undefined): string {
  const raw = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  return sanitizeApiKey(raw || '');
}

export interface ProxyKeyDiagnostic {
  clientKeyPresent: boolean;
  clientKeyLength: number;
  hasSkOrPrefix: boolean;
}

/**
 * Non-secret diagnostic metadata for /api/router/proxy 400/401 responses.
 * NEVER echoes the key or any substring of the key.
 */
export function buildKeyDiagnostic(sanitizedKey: string): ProxyKeyDiagnostic {
  const k = sanitizeApiKey(sanitizedKey);
  return {
    clientKeyPresent: Boolean(k),
    clientKeyLength: k.length,
    hasSkOrPrefix: /^sk-or-/i.test(k),
  };
}

export function buildRouterProxyUpstreamHeaders(
  providerId: RouterProviderId,
  singleKey: string,
  method: 'GET' | 'POST',
  safeOrigin?: string
): Record<string, string> {
  const trimmedKey = sanitizeApiKey(singleKey);
  const headers: Record<string, string> = {
    Accept: method === 'GET' ? 'application/json' : 'text/event-stream, application/json',
  };
  if (trimmedKey) {
    headers.Authorization = `Bearer ${trimmedKey}`;
  }
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json';
  }
  if (providerId === 'openrouter') {
    if (safeOrigin) {
      headers['HTTP-Referer'] = safeOrigin;
    }
    headers['X-Title'] = 'TriCode Studio';
  }
  return headers;
}

/**
 * Strictly validates an outgoing /api/router/proxy request against the built-in
 * HTTPS hostname allowlist, Cloudflare accountId hex regex, method allowlist, and
 * path allowlist. Blocks SSRF, redirects, query injection, private IPs, and custom URLs.
 */
export function validateRouterProxyTarget(
  input: RouterProxyRequestInput
): ValidatedRouterProxyTarget | RejectedRouterProxyTarget {
  const providerIdRaw = String(input.providerId || '').trim().toLowerCase() as RouterProviderId;
  if (!ALLOWED_PROVIDER_IDS.has(providerIdRaw)) {
    return {
      ok: false,
      status: 403,
      error: `Provider "${providerIdRaw || 'unknown'}" is not allowed on /api/router/proxy. Custom endpoints must connect directly from the browser or via your Local Companion Bridge.`,
    };
  }

  const preset = getRouterPreset(providerIdRaw);
  if (!preset.useServerProxy) {
    return {
      ok: false,
      status: 403,
      error: `${preset.name} is not permitted on /api/router/proxy.`,
    };
  }

  const rawPathInput = String(input.path || '').trim();
  const isGetLikePath =
    rawPathInput === '/models' ||
    rawPathInput === '/key' ||
    rawPathInput === '/api/v1/key' ||
    rawPathInput === '/v1/models' ||
    rawPathInput.includes('/ai/models/search');
  const method = String(input.method || (isGetLikePath ? 'GET' : 'POST')).toUpperCase();
  if (!ALLOWED_PROXY_METHODS.has(method)) {
    return { ok: false, status: 405, error: `HTTP method "${method}" is not allowed.` };
  }

  const cleanCfAccountId = String(input.accountId || '').trim().toLowerCase();
  if (providerIdRaw === 'cloudflare') {
    if (!isValidCloudflareAccountId(cleanCfAccountId)) {
      return {
        ok: false,
        status: 400,
        error: 'Cloudflare Workers AI requires a valid 32-character lowercase hex Account ID.',
      };
    }
  }

  const rawPath = rawPathInput || (method === 'GET' ? '/models' : '/chat/completions');
  const SAFE_CF_QUERY = '?task=Text%20Generation&hide_experimental=true&include_deprecated=false';
  const hasSafeCfQuery =
    providerIdRaw === 'cloudflare' &&
    method === 'GET' &&
    rawPath.endsWith(`/ai/models/search${SAFE_CF_QUERY}`);
  const pathWithoutQuery = hasSafeCfQuery ? rawPath.slice(0, -SAFE_CF_QUERY.length) : rawPath;

  if (
    !pathWithoutQuery.startsWith('/') ||
    pathWithoutQuery.includes('..') ||
    pathWithoutQuery.includes('\\') ||
    pathWithoutQuery.includes('?') ||
    pathWithoutQuery.includes('#') ||
    pathWithoutQuery.includes('@') ||
    pathWithoutQuery.includes('//')
  ) {
    return {
      ok: false,
      status: 400,
      error: 'Invalid proxy path. Only clean endpoint paths without query strings or traversal are permitted.',
    };
  }

  const cfSearchPath =
    providerIdRaw === 'cloudflare' && cleanCfAccountId
      ? `/client/v4/accounts/${cleanCfAccountId}/ai/models/search`
      : '';
  const isCloudflareModelsSearch =
    providerIdRaw === 'cloudflare' &&
    method === 'GET' &&
    (pathWithoutQuery === cfSearchPath || pathWithoutQuery === '/ai/models/search');
  const isOpenRouterKeyCheck =
    providerIdRaw === 'openrouter' &&
    method === 'GET' &&
    (pathWithoutQuery === '/key' || pathWithoutQuery === '/api/v1/key');
  const isCohereModelsCheck =
    providerIdRaw === 'cohere' &&
    method === 'GET' &&
    (pathWithoutQuery === '/v1/models' || pathWithoutQuery === '/models');
  const isNvidiaChatOrModels =
    providerIdRaw === 'nvidia' && (pathWithoutQuery === '/chat/completions' || pathWithoutQuery === '/models');

  const isAllowedPath =
    isCloudflareModelsSearch ||
    isOpenRouterKeyCheck ||
    isCohereModelsCheck ||
    isNvidiaChatOrModels ||
    pathWithoutQuery === '/chat/completions' ||
    pathWithoutQuery === '/models' ||
    (providerIdRaw === 'gemini' && /^\/v1beta\/[a-zA-Z0-9._:/-]+$/.test(pathWithoutQuery));

  if (!isAllowedPath) {
    return {
      ok: false,
      status: 403,
      error: `Path "${pathWithoutQuery}" is not permitted for ${preset.shortName}.`,
    };
  }

  // If caller also sent a targetUrl, reject any mismatch or unapproved hostname
  if (input.targetUrl) {
    let parsedTarget: URL;
    try {
      parsedTarget = new URL(input.targetUrl);
    } catch {
      return { ok: false, status: 400, error: 'Malformed targetUrl.' };
    }
    if (parsedTarget.protocol !== 'https:' || parsedTarget.username || parsedTarget.password) {
      return { ok: false, status: 403, error: 'Only credential-free HTTPS URLs are permitted.' };
    }
    const targetHost = parsedTarget.hostname.toLowerCase();
    if (!ROUTER_PROXY_ALLOWED_HOSTNAMES.has(targetHost) || !preset.proxyHostnames.includes(targetHost)) {
      return {
        ok: false,
        status: 403,
        error: `Hostname "${targetHost}" is not on the allowlist for ${preset.shortName}.`,
      };
    }
  }

  let finalUrl: string;
  if (isCloudflareModelsSearch) {
    finalUrl = `https://api.cloudflare.com${cfSearchPath}${hasSafeCfQuery ? SAFE_CF_QUERY : ''}`;
  } else if (isOpenRouterKeyCheck) {
    finalUrl = 'https://openrouter.ai/api/v1/key';
  } else if (isCohereModelsCheck) {
    finalUrl = 'https://api.cohere.com/v1/models';
  } else if (providerIdRaw === 'nvidia') {
    // Guarantee exact https://integrate.api.nvidia.com/v1/... (never /v1/v1, never missing /v1)
    finalUrl = `https://integrate.api.nvidia.com/v1${pathWithoutQuery}`;
  } else {
    const baseUrl = resolveRouterBaseUrl(providerIdRaw, { accountId: cleanCfAccountId });
    finalUrl = `${baseUrl}${pathWithoutQuery}`;
  }

  let parsedFinal: URL;
  try {
    parsedFinal = new URL(finalUrl);
  } catch {
    return { ok: false, status: 400, error: 'Could not construct valid upstream URL.' };
  }

  if (parsedFinal.protocol !== 'https:' || parsedFinal.username || parsedFinal.password) {
    return { ok: false, status: 403, error: 'Upstream URL must use HTTPS without credentials.' };
  }
  const finalHost = parsedFinal.hostname.toLowerCase();
  if (!ROUTER_PROXY_ALLOWED_HOSTNAMES.has(finalHost) || !preset.proxyHostnames.includes(finalHost)) {
    return {
      ok: false,
      status: 403,
      error: `Hostname "${finalHost}" is blocked by the router proxy allowlist.`,
    };
  }
  if (parsedFinal.port && parsedFinal.port !== '443') {
    return { ok: false, status: 403, error: 'Non-standard ports are not allowed on /api/router/proxy.' };
  }

  return {
    ok: true,
    providerId: providerIdRaw,
    url: parsedFinal.toString(),
    method: method as 'GET' | 'POST',
  };
}

/**
 * Trusted server-side Free-Only Lock policy.
 * Client request bodies can NEVER disable this lock.
 */
export function isServerFreeOnlyPolicyEnforced(): boolean {
  return process.env.TRICODE_SERVER_FREE_ONLY_LOCK !== 'false';
}

/**
 * Layer 3 fail-closed server-side Free-Only Lock guard on /api/router/proxy.
 * Completely ignores any client-supplied `freeOnlyLock` override flag.
 * Rejects missing/empty model IDs, generic `auto` aliases, unverified models,
 * paid models, and unverified NVIDIA models BEFORE forwarding any request.
 */
export function checkFreeOnlyProxyBlock(
  providerId: RouterProviderId,
  method: 'GET' | 'POST',
  body: unknown,
  _clientFreeOnlyLockIgnored?: boolean
): { blocked: true; status: number; error: string } | { blocked: false } {
  if (!isServerFreeOnlyPolicyEnforced() || method !== 'POST') {
    return { blocked: false };
  }
  const modelId =
    body && typeof body === 'object' && !Array.isArray(body) && typeof (body as Record<string, unknown>).model === 'string'
      ? String((body as Record<string, unknown>).model).trim()
      : '';
  if (!modelId) {
    return {
      blocked: true,
      status: 403,
      error: 'Model ID is required under the server-enforced Free-Only Lock policy.',
    };
  }
  const check = isModelAllowedUnderFreeLock(providerId, modelId, {
    allowUnknownCatalog: false,
    allowCuratedFallback: false,
  });
  if (!check.allowed) {
    return {
      blocked: true,
      status: 403,
      error: check.reason || `Model "${modelId}" blocked by server-enforced Free-Only Lock.`,
    };
  }
  return { blocked: false };
}
