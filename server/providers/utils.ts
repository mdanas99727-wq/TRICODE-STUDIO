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

export {
  extractFallbackToolCalls,
  isLoopbackUrl,
  normalizeProviderUrl,
  redactSecrets,
  repairAndParseJson,
  sanitizeApiKey,
};

const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  '100.100.100.200',
  'metadata.azure.com',
]);

export function normalizeBaseUrl(rawUrl: string, protocol: 'openai' | 'anthropic'): string {
  return normalizeProviderUrl(rawUrl, protocol);
}

function ipv4OctetsToClass(a: number, b: number, c: number, d: number): 'metadata' | 'loopback' | 'private' | 'public' {
  if (a === 169 && b === 254) return 'metadata';
  if (a === 100 && b === 100 && c === 100 && d === 200) return 'metadata';
  if (a === 127 || (a === 0 && b === 0 && c === 0 && d === 0) || a === 0) return 'loopback';
  if (
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127)
  ) {
    return 'private';
  }
  return 'public';
}

function parseDottedIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    // Reject ambiguous octal notation (e.g. "0177")
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function extractIpv4FromMappedIpv6(bareHost: string): [number, number, number, number] | null {
  const lower = bareHost.toLowerCase();
  if (!lower.startsWith('::ffff:')) return null;
  const tail = lower.slice(7);
  // Dotted form (e.g. ::ffff:169.254.169.254)
  const dotted = parseDottedIpv4(tail);
  if (dotted) return dotted;
  // Hex form emitted by WHATWG URL parser (e.g. ::ffff:a9fe:a9fe or ::ffff:7f00:1)
  const hexParts = tail.split(':');
  if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]) && /^[0-9a-f]{1,4}$/.test(hexParts[1])) {
    const hi = parseInt(hexParts[0], 16);
    const lo = parseInt(hexParts[1], 16);
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
  }
  return null;
}

export function validateEndpointUrl(rawUrl: string, options?: { allowLocal?: boolean }): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid endpoint URL: "${redactSecrets(rawUrl)}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// endpoints are allowed.');
  }

  const rawHost = parsed.hostname.toLowerCase();
  const bareHost = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;

  if (BLOCKED_HOSTS.has(bareHost) || bareHost.startsWith('169.254.')) {
    throw new Error('Blocked metadata endpoint address.');
  }

  // Block alternate single-integer / hex / octal IPv4 forms (e.g. 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^0x[0-9a-f]+$/i.test(bareHost) || /^\d+$/.test(bareHost)) {
    throw new Error('Numeric/hex IP literals are blocked on this route.');
  }
  if (/^0\d+\./.test(bareHost) || /\.0\d+/.test(bareHost)) {
    throw new Error('Octal IP literals are blocked on this route.');
  }

  // Check IPv4-mapped IPv6 addresses (e.g. ::ffff:169.254.169.254 -> ::ffff:a9fe:a9fe)
  const mappedV4 = extractIpv4FromMappedIpv6(bareHost);
  if (mappedV4) {
    const cls = ipv4OctetsToClass(mappedV4[0], mappedV4[1], mappedV4[2], mappedV4[3]);
    if (cls === 'metadata') {
      throw new Error('Blocked metadata endpoint address.');
    }
    if (!options?.allowLocal && (cls === 'loopback' || cls === 'private')) {
      throw new Error('Private/local addresses are blocked on this route.');
    }
    return parsed;
  }

  // Check standard dotted IPv4
  const dottedV4 = parseDottedIpv4(bareHost);
  if (dottedV4) {
    const cls = ipv4OctetsToClass(dottedV4[0], dottedV4[1], dottedV4[2], dottedV4[3]);
    if (cls === 'metadata') {
      throw new Error('Blocked metadata endpoint address.');
    }
    if (!options?.allowLocal && (cls === 'loopback' || cls === 'private')) {
      throw new Error('Private/local addresses are blocked on this route.');
    }
    return parsed;
  }

  // Block link-local IPv6 metadata / private ranges unconditionally for link-local
  if (/^fe[89ab][0-9a-f]:/i.test(bareHost)) {
    throw new Error('Blocked link-local IPv6 endpoint address.');
  }

  if (!options?.allowLocal) {
    const isLoopbackName =
      bareHost === 'localhost' ||
      bareHost.endsWith('.localhost') ||
      bareHost === '::1' ||
      bareHost === '::' ||
      bareHost === '0:0:0:0:0:0:0:1' ||
      bareHost === '0:0:0:0:0:0:0:0';
    const isUniqueLocalV6 = /^f[cd][0-9a-f]{2}:/i.test(bareHost);
    if (isLoopbackName || isUniqueLocalV6) {
      throw new Error('Private/local addresses are blocked on this route.');
    }
  }
  return parsed;
}

/**
 * Fetches an external URL using manual redirects and re-validates every hop against SSRF rules.
 */
export async function fetchWithSafeRedirects(
  initialUrl: string,
  init: RequestInit,
  options?: { allowLocal?: boolean; maxRedirects?: number; fetchImpl?: typeof fetch }
): Promise<Response> {
  const fetchFn = options?.fetchImpl || fetch;
  const maxRedirects = options?.maxRedirects ?? 5;
  let currentUrl = validateEndpointUrl(initialUrl, { allowLocal: options?.allowLocal }).toString();

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetchFn(currentUrl, { ...init, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) return res;
      if (hop === maxRedirects) {
        throw new Error('Too many redirects.');
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = validateEndpointUrl(nextUrl, { allowLocal: options?.allowLocal }).toString();
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects.');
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
  return redactSecrets(msg, secret ? [secret] : undefined);
}

