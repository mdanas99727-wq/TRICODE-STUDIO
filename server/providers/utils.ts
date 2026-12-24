import {
  isLoopbackUrl,
  normalizeProviderUrl,
  sanitizeApiKey,
} from '../../src/lib/urlUtils.js';
import {
  extractFallbackToolCalls,
  repairAndParseJson,
} from '../../src/lib/toolFallback.js';
import { redactSecrets } from '../../src/lib/security.js';
import {
  secureOutboundFetch,
  validateOutboundUrl,
  type DnsResolverFn,
} from '../security/outboundFetch.js';
import { redactServerSecrets } from '../security/redact.js';

export {
  extractFallbackToolCalls,
  isLoopbackUrl,
  normalizeProviderUrl,
  redactSecrets,
  repairAndParseJson,
  sanitizeApiKey,
};

export function normalizeBaseUrl(rawUrl: string, protocol: 'openai' | 'anthropic'): string {
  return normalizeProviderUrl(rawUrl, protocol);
}

export function validateEndpointUrl(rawUrl: string, options?: { allowLocal?: boolean; allowPrivateLan?: boolean; localAllowlist?: string[] }): URL {
  return validateOutboundUrl(rawUrl, {
    allowLocal: options?.allowLocal,
    allowPrivateLan: options?.allowPrivateLan ?? options?.allowLocal,
    localAllowlist: options?.localAllowlist,
  });
}

/**
 * Fetches an external URL using DNS pinning, manual redirects, credential stripping
 * on cross-origin hops, and full SSRF validation on every single hop.
 */
export async function fetchWithSafeRedirects(
  initialUrl: string,
  init: RequestInit,
  options?: {
    allowLocal?: boolean;
    allowPrivateLan?: boolean;
    maxRedirects?: number;
    allowRedirects?: boolean;
    hasCredentials?: boolean;
    fetchImpl?: typeof fetch;
    dnsResolver?: DnsResolverFn;
  }
): Promise<Response> {
  return secureOutboundFetch(initialUrl, init, {
    allowLocal: options?.allowLocal,
    allowPrivateLan: options?.allowPrivateLan ?? options?.allowLocal,
    maxRedirects: options?.maxRedirects ?? 5,
    allowRedirects: options?.allowRedirects,
    hasCredentials: options?.hasCredentials,
    fetchImpl: options?.fetchImpl,
    dnsResolver: options?.dnsResolver,
  });
}

export function isLocalhostUrl(rawUrl: string): boolean {
  try {
    const raw = new URL(rawUrl).hostname.toLowerCase();
    const h = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
    return h === 'localhost' || h === '127.0.0.1' || h === '::1';
  } catch {
    return false;
  }
}

export function isRetryableStatus(status?: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

export function redactErrorMessage(msg: string, secret?: string): string {
  return redactServerSecrets(msg, secret ? [secret] : undefined);
}
