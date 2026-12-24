/**
 * Phase 25 — Centralized Validated Outbound Request Utility with DNS Pinning.
 *
 * Defenses enforced:
 *   1. Scheme restriction (`http:` / `https:` only; blocks `file:`, `gopher:`, `data:`, etc.).
 *   2. Blocks embedded URL credentials (`user:pass@host`).
 *   3. Blocks alternate IP encodings (decimal, hex, octal, short dotted IPv4 like `127.1`).
 *   4. Full canonical IPv6 expansion to accurately inspect IPv4-mapped IPv6 addresses
 *      (`::ffff:169.254.169.254`, `::ffff:a9fe:a9fe`, `0:0:0:0:0:ffff:7f00:1`, etc.).
 *   5. Cloud metadata, link-local (`169.254.0.0/16`, `fe80::/10`), unspecified (`0.0.0.0/8`, `::`),
 *      and multicast (`224.0.0.0/4`, `ff00::/8`) are blocked UNCONDITIONALLY — even when
 *      `SELF_HOSTED=true` or listed in an allowlist.
 *   6. Loopback & private LAN addresses (`127.0.0.0/8`, `::1`, `10/8`, `172.16/12`, `192.168/16`,
 *      `100.64/10`, `fc00::/7`) are blocked by default unless explicitly permitted by
 *      `allowLocal: true` (gated by `SELF_HOSTED=true` or exact `LOCAL_DESTINATION_ALLOWLIST`).
 *   7. Resolves ALL DNS A & AAAA records via `dns.promises.lookup(..., { all: true, verbatim: true })`
 *      and rejects the hostname if ANY returned record is forbidden (defeats dual-record tricks).
 *   8. Connects using the EXACT validated pinned IP address via Node `http`/`https` with
 *      `agent: false` (no unrestricted connection-pool reuse bypass), custom pinned `lookup`,
 *      original `Host` header, and TLS `servername` (SNI) certificate verification!
 *   9. Manual redirect validation across every hop; strips credential headers on cross-origin
 *      hops; supports `allowRedirects: false` to refuse all redirects (default when carrying
 *      server credentials or API keys).
 *  10. Strict server-key destination allowlisting (`assertServerKeyDestination`).
 */

import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import { resolveFreeLlmApiEnv } from './adminAuth.js';
import { redactUrlForLog } from './redact.js';

export const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '100.100.100.200',
  'fd00:ec2::254',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.com',
  'metadata.aws.internal',
  'metadata.internal',
]);

export const SENSITIVE_REDIRECT_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-api-key',
  'x-gemini-api-key',
  'x-provider-api-key',
  'x-provider-token',
  'x-search-api-key',
  'x-gateway-token',
  'x-subscription-token',
  'x-auth-token',
  'private-token',
]);

export interface DnsAddressRecord {
  address: string;
  family: number;
}

export type DnsResolverFn = (hostname: string) => Promise<DnsAddressRecord[]>;

export type IpClassification = 'metadata' | 'link_local' | 'unspecified' | 'multicast' | 'loopback' | 'private' | 'reserved' | 'public';

export interface OutboundValidationOptions {
  allowLocal?: boolean;
  allowPrivateLan?: boolean;
  /**
   * Explicitly pass an allowlist ONLY after authorizing the caller (e.g. ADMIN_UIDS).
   * When omitted, LOCAL_DESTINATION_ALLOWLIST is NOT applied implicitly so anonymous
   * callers can never reach allowlisted private/local endpoints.
   */
  localAllowlist?: string[];
  dnsResolver?: DnsResolverFn;
}

export interface SecureOutboundFetchOptions extends OutboundValidationOptions {
  maxRedirects?: number;
  allowRedirects?: boolean;
  returnRedirectResponse?: boolean;
  hasCredentials?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class OutboundSecurityError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 403) {
    super(message);
    this.name = 'OutboundSecurityError';
    this.code = code;
    this.status = status;
  }
}

export function normalizeHostnameForChecks(rawHostname: string): string {
  const lower = String(rawHostname || '').trim().toLowerCase();
  const bare = lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
  // Strip trailing DNS root dot(s) so "169.254.169.254." or "localhost." cannot bypass checks
  return bare.replace(/\.+$/, '');
}

function parseStrictDottedIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

/**
 * Detects non-canonical IPv4 obfuscations:
 *   - single decimal integer (2130706433)
 *   - hexadecimal (0x7f000001, 0x7f.0.0.1)
 *   - octal octets (0177.0.0.1)
 *   - shortened dotted forms (127.1, 127.0.1, 10.1)
 */
function isObfuscatedIpv4Literal(bareHost: string): boolean {
  if (/^0x[0-9a-f]+$/i.test(bareHost) || /^\d+$/.test(bareHost)) {
    return true;
  }
  const parts = bareHost.split('.');
  if (parts.length >= 2 && parts.length <= 4) {
    const allNumericLike = parts.every((p) => /^(0x[0-9a-f]+|\d+)$/i.test(p));
    if (allNumericLike) {
      if (parts.length !== 4) return true;
      if (parts.some((p) => /^0x/i.test(p) || (p.length > 1 && p.startsWith('0')))) {
        return true;
      }
    }
  }
  return false;
}

export function classifyIpv4Octets(a: number, b: number, c: number, d: number): IpClassification {
  if (a === 169 && b === 254) return 'metadata';
  if (a === 100 && b === 100 && c === 100 && d === 200) return 'metadata';
  if (a === 0) return 'unspecified';
  if (a === 127) return 'loopback';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return 'reserved';
  if (
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19))
  ) {
    return 'private';
  }
  return 'public';
}

/**
 * Expands any valid IPv6 literal (including `::`, trailing dotted IPv4, etc.)
 * into exactly 8 unsigned 16-bit hextets. Returns null if invalid.
 */
function expandIpv6ToHextets(rawIpv6: string): number[] | null {
  let addr = rawIpv6.trim().toLowerCase();
  // Strip IPv6 zone ID if present (e.g. fe80::1%eth0)
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx >= 0) addr = addr.slice(0, zoneIdx);
  if (!addr.includes(':')) return null;

  // Handle trailing dotted IPv4 (e.g. ::ffff:127.0.0.1 or ::192.0.2.128)
  const lastColon = addr.lastIndexOf(':');
  const tail = addr.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseStrictDottedIpv4(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dblParts = addr.split('::');
  if (dblParts.length > 2) return null;

  const parseGroups = (seg: string): number[] | null => {
    if (!seg) return [];
    const groups = seg.split(':');
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };

  if (dblParts.length === 2) {
    const left = parseGroups(dblParts[0]);
    const right = parseGroups(dblParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
  }

  const all = parseGroups(addr);
  if (!all || all.length !== 8) return null;
  return all;
}

export function classifyIpAddress(rawIp: string): IpClassification | null {
  const bare = normalizeHostnameForChecks(rawIp);
  const v4 = parseStrictDottedIpv4(bare);
  if (v4) {
    return classifyIpv4Octets(v4[0], v4[1], v4[2], v4[3]);
  }
  const v6 = expandIpv6ToHextets(bare);
  if (!v6) return null;

  const isAllZeroPrefix = (count: number) => {
    for (let i = 0; i < count; i++) if (v6[i] !== 0) return false;
    return true;
  };

  // Unspecified ::
  if (isAllZeroPrefix(8)) return 'unspecified';
  // Loopback ::1
  if (isAllZeroPrefix(7) && v6[7] === 1) return 'loopback';
  // IPv4-mapped IPv6 ::ffff:a.b.c.d
  if (isAllZeroPrefix(5) && v6[5] === 0xffff) {
    const a = (v6[6] >> 8) & 0xff;
    const b = v6[6] & 0xff;
    const c = (v6[7] >> 8) & 0xff;
    const d = v6[7] & 0xff;
    return classifyIpv4Octets(a, b, c, d);
  }
  // IPv4-compatible IPv6 ::a.b.c.d (deprecated)
  if (isAllZeroPrefix(6) && !(v6[6] === 0 && v6[7] <= 1)) {
    const a = (v6[6] >> 8) & 0xff;
    const b = v6[6] & 0xff;
    const c = (v6[7] >> 8) & 0xff;
    const d = v6[7] & 0xff;
    return classifyIpv4Octets(a, b, c, d);
  }
  // NAT64 well-known prefix 64:ff9b::/96 -> embedded IPv4 in last 32 bits
  if (v6[0] === 0x0064 && v6[1] === 0xff9b && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0) {
    const a = (v6[6] >> 8) & 0xff;
    const b = v6[6] & 0xff;
    const c = (v6[7] >> 8) & 0xff;
    const d = v6[7] & 0xff;
    return classifyIpv4Octets(a, b, c, d);
  }
  // AWS EC2 IPv6 Instance Metadata Service fd00:ec2::254 (MUST be blocked unconditionally as metadata, not private ULA)
  if (
    v6[0] === 0xfd00 &&
    v6[1] === 0x0ec2 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0 &&
    v6[6] === 0 &&
    v6[7] === 0x0254
  ) {
    return 'metadata';
  }
  // Link-local fe80::/10
  if ((v6[0] & 0xffc0) === 0xfe80) return 'link_local';
  // Unique local fc00::/7
  if ((v6[0] & 0xfe00) === 0xfc00) return 'private';
  // Multicast ff00::/8
  if ((v6[0] & 0xff00) === 0xff00) return 'multicast';
  // 6to4 2002::/16 — inspect embedded IPv4
  if (v6[0] === 0x2002) {
    const a = (v6[1] >> 8) & 0xff;
    const b = v6[1] & 0xff;
    const c = (v6[2] >> 8) & 0xff;
    const d = v6[2] & 0xff;
    const embedded = classifyIpv4Octets(a, b, c, d);
    if (embedded !== 'public') return embedded;
  }

  return 'public';
}

function getEffectivePort(parsed: URL): string {
  if (parsed.port) return parsed.port;
  return parsed.protocol === 'https:' ? '443' : '80';
}

/**
 * Strict exact-origin allowlist matcher: requires matching scheme + normalized hostname + effective port.
 * Rejects bare hostname-only entries (prevents wildcard port/scheme exposure), wildcards, paths,
 * queries, fragments, and embedded credentials.
 */
export function isUrlInLocalAllowlist(parsed: URL, allowlist?: string[]): boolean {
  const entries = allowlist !== undefined ? allowlist : [];
  if (!entries || entries.length === 0) return false;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const targetProto = parsed.protocol.toLowerCase();
  const targetHost = normalizeHostnameForChecks(parsed.hostname);
  const targetPort = getEffectivePort(parsed);

  for (const raw of entries) {
    const entry = String(raw || '').trim();
    if (!entry || entry.includes('*')) continue;
    // Require explicit http:// or https:// origin so scheme and port are unambiguous
    if (!/^https?:\/\//i.test(entry)) continue;
    let allowedUrl: URL;
    try {
      allowedUrl = new URL(entry);
    } catch {
      continue;
    }
    if (allowedUrl.protocol !== 'http:' && allowedUrl.protocol !== 'https:') continue;
    if (allowedUrl.username || allowedUrl.password) continue;
    if ((allowedUrl.pathname && allowedUrl.pathname !== '/') || allowedUrl.search || allowedUrl.hash) {
      continue;
    }
    const allowedHost = normalizeHostnameForChecks(allowedUrl.hostname);
    if (
      allowedUrl.protocol.toLowerCase() === targetProto &&
      allowedHost === targetHost &&
      getEffectivePort(allowedUrl) === targetPort
    ) {
      return true;
    }
  }
  return false;
}

export function assertIpAllowed(
  ip: string,
  cls: IpClassification,
  options: { allowLocal?: boolean; allowPrivateLan?: boolean; isAllowlisted?: boolean }
): void {
  if (cls === 'metadata') {
    throw new OutboundSecurityError('SSRF_METADATA_BLOCKED', 'Blocked cloud metadata endpoint address.', 403);
  }
  if (cls === 'link_local') {
    throw new OutboundSecurityError('SSRF_LINK_LOCAL_BLOCKED', 'Blocked link-local endpoint address.', 403);
  }
  if (cls === 'unspecified' || cls === 'multicast' || cls === 'reserved') {
    throw new OutboundSecurityError('SSRF_SPECIAL_IP_BLOCKED', 'Blocked non-routable/special endpoint address.', 403);
  }
  if (cls === 'loopback') {
    if (!options.allowLocal && !options.isAllowlisted) {
      throw new OutboundSecurityError('SSRF_LOOPBACK_BLOCKED', 'Loopback/local addresses are blocked on this route.', 403);
    }
    return;
  }
  if (cls === 'private') {
    if (!options.allowPrivateLan && !options.isAllowlisted) {
      throw new OutboundSecurityError('SSRF_PRIVATE_IP_BLOCKED', 'Private/internal network addresses are blocked on this route.', 403);
    }
    return;
  }
  void ip;
}

/**
 * Validates URL syntax, scheme, embedded credentials, literal IPs, metadata hosts,
 * and loopback/private policies before any DNS or network activity occurs.
 */
export function validateOutboundUrl(rawUrl: string, options?: OutboundValidationOptions): URL {
  const rawStr = String(rawUrl || '').trim();
  // Inspect pre-normalized authority host so WHATWG URL normalization cannot silently
  // rewrite decimal (2130706433), hex (0x7f000001), octal (0177.0.0.1), or short (127.1)
  // IPv4 forms into 127.0.0.1 before our obfuscation check runs.
  const authMatch = rawStr.match(/^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i);
  if (authMatch && authMatch[1]) {
    const rawPreHost = normalizeHostnameForChecks(authMatch[1]);
    if (isObfuscatedIpv4Literal(rawPreHost)) {
      throw new OutboundSecurityError('OBFUSCATED_IP_BLOCKED', 'Alternate numeric/hex/octal IP literals are blocked on this route.', 403);
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(rawStr);
  } catch {
    throw new OutboundSecurityError('INVALID_URL', `Invalid endpoint URL: "${redactUrlForLog(rawUrl)}"`, 400);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new OutboundSecurityError('BLOCKED_SCHEME', 'Only http:// and https:// endpoints are allowed.', 400);
  }

  if (parsed.username || parsed.password) {
    throw new OutboundSecurityError('EMBEDDED_CREDENTIALS_BLOCKED', 'Embedded credentials in URLs are not allowed.', 400);
  }

  const bareHost = normalizeHostnameForChecks(parsed.hostname);
  if (!bareHost) {
    throw new OutboundSecurityError('INVALID_HOST', 'Endpoint URL is missing a hostname.', 400);
  }

  // Metadata hostnames are ALWAYS blocked — even when SELF_HOSTED=true or allowlisted!
  if (
    BLOCKED_METADATA_HOSTS.has(bareHost) ||
    bareHost.startsWith('169.254.') ||
    bareHost.endsWith('.metadata.google.internal')
  ) {
    throw new OutboundSecurityError('SSRF_METADATA_BLOCKED', 'Blocked metadata endpoint address.', 403);
  }

  // Block ambiguous numeric/hex/octal/short IPv4 literals
  if (isObfuscatedIpv4Literal(bareHost)) {
    throw new OutboundSecurityError('OBFUSCATED_IP_BLOCKED', 'Alternate numeric/hex/octal IP literals are blocked on this route.', 403);
  }

  const allowlisted = isUrlInLocalAllowlist(parsed, options?.localAllowlist);
  const ipClass = classifyIpAddress(bareHost);
  if (ipClass !== null) {
    assertIpAllowed(bareHost, ipClass, {
      allowLocal: options?.allowLocal,
      allowPrivateLan: options?.allowPrivateLan ?? options?.allowLocal,
      isAllowlisted: allowlisted,
    });
    return parsed;
  }

  // Hostname-based loopback check
  const isLoopbackName =
    bareHost === 'localhost' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.local');
  if (isLoopbackName && !options?.allowLocal && !allowlisted) {
    throw new OutboundSecurityError('SSRF_LOOPBACK_BLOCKED', 'Private/local addresses are blocked on this route.', 403);
  }

  return parsed;
}

const defaultDnsResolver: DnsResolverFn = async (hostname: string) => {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => ({ address: r.address, family: r.family }));
};

/**
 * Resolves ALL A/AAAA records for `parsed.hostname` and rejects the destination
 * if ANY returned IP violates policy (defeats DNS rebinding & mixed-answer tricks).
 * Returns the validated pinned IP record for direct socket binding.
 */
export async function resolveAndPinHost(
  parsed: URL,
  options?: OutboundValidationOptions
): Promise<{ address: string; family: 4 | 6; isIpLiteral: boolean }> {
  const bareHost = normalizeHostnameForChecks(parsed.hostname);
  const allowlisted = isUrlInLocalAllowlist(parsed, options?.localAllowlist);

  // If already an IP literal, validate directly and pin without DNS query
  const literalClass = classifyIpAddress(bareHost);
  if (literalClass !== null) {
    assertIpAllowed(bareHost, literalClass, {
      allowLocal: options?.allowLocal,
      allowPrivateLan: options?.allowPrivateLan ?? options?.allowLocal,
      isAllowlisted: allowlisted,
    });
    const family: 4 | 6 = bareHost.includes(':') ? 6 : 4;
    return { address: bareHost, family, isIpLiteral: true };
  }

  const resolver = options?.dnsResolver ?? defaultDnsResolver;
  let records: DnsAddressRecord[];
  try {
    records = await resolver(bareHost);
  } catch {
    throw new OutboundSecurityError('DNS_RESOLUTION_FAILED', `Could not resolve hostname "${bareHost}".`, 502);
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new OutboundSecurityError('DNS_EMPTY_RESULT', `Hostname "${bareHost}" resolved to no IP addresses.`, 502);
  }

  // Validate EVERY returned record (fail closed if ANY answer is forbidden!)
  for (const rec of records) {
    const cls = classifyIpAddress(rec.address);
    if (cls === null) {
      throw new OutboundSecurityError('DNS_INVALID_ADDRESS', 'Hostname resolved to an invalid IP address.', 403);
    }
    assertIpAllowed(rec.address, cls, {
      allowLocal: options?.allowLocal,
      allowPrivateLan: options?.allowPrivateLan ?? options?.allowLocal,
      isAllowlisted: allowlisted,
    });
  }

  const pinned = records[0];
  const family: 4 | 6 = pinned.family === 6 || pinned.address.includes(':') ? 6 : 4;
  return { address: pinned.address, family, isIpLiteral: false };
}

/**
 * Normalizes HeadersInit into a flat lowercase-keyed record.
 */
function normalizeHeadersMap(headersInit?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  if (headersInit instanceof Headers) {
    headersInit.forEach((v, k) => {
      out[k.toLowerCase()] = v;
    });
    return out;
  }
  if (Array.isArray(headersInit)) {
    for (const [k, v] of headersInit) {
      out[String(k).toLowerCase()] = String(v);
    }
    return out;
  }
  for (const [k, v] of Object.entries(headersInit)) {
    if (v !== undefined) out[k.toLowerCase()] = String(v);
  }
  return out;
}

function stripSensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!SENSITIVE_REDIRECT_HEADERS.has(k.toLowerCase())) {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

function hasCredentialHeaders(headers: Record<string, string>): boolean {
  return Object.keys(headers).some((k) => SENSITIVE_REDIRECT_HEADERS.has(k.toLowerCase()));
}

/**
 * Executes a single HTTP/HTTPS request bound strictly to the pre-validated pinned IP.
 * Preserves Host header, TLS SNI (`servername`), and certificate validation, and
 * disables connection pooling (`agent: false`) to prevent cross-request pooling bypass.
 */
function performPinnedNodeRequest(
  parsed: URL,
  pinned: { address: string; family: 4 | 6; isIpLiteral: boolean },
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string | Buffer | Uint8Array;
    signal?: AbortSignal;
    timeoutMs?: number;
  }
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const hostname = normalizeHostnameForChecks(parsed.hostname);
    const port = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80;
    const reqPath = `${parsed.pathname || '/'}${parsed.search || ''}`;

    const reqHeaders: Record<string, string> = { ...init.headers };
    if (!reqHeaders.host) {
      reqHeaders.host = parsed.host;
    }

    let bodyBuf: Buffer | undefined;
    if (init.body !== undefined && init.method !== 'GET' && init.method !== 'HEAD') {
      bodyBuf = Buffer.isBuffer(init.body)
        ? init.body
        : init.body instanceof Uint8Array
        ? Buffer.from(init.body)
        : Buffer.from(String(init.body), 'utf8');
      if (!reqHeaders['content-length']) {
        reqHeaders['content-length'] = String(bodyBuf.byteLength);
      }
    }

    // Custom lookup strictly returns the already-validated pinned IP address (NO re-resolution / TOCTOU!)
    const pinnedLookup = (
      _host: string,
      optsOrCb: unknown,
      maybeCb?: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void
    ) => {
      const cb = typeof optsOrCb === 'function' ? (optsOrCb as typeof maybeCb) : maybeCb;
      const opts = typeof optsOrCb === 'object' && optsOrCb !== null ? (optsOrCb as { all?: boolean }) : {};
      if (!cb) return;
      if (opts.all) {
        cb(null, [{ address: pinned.address, family: pinned.family }]);
      } else {
        cb(null, pinned.address, pinned.family);
      }
    };

    const reqOpts: https.RequestOptions = {
      protocol: parsed.protocol,
      hostname,
      port,
      path: reqPath,
      method: init.method,
      headers: reqHeaders,
      agent: false, // Prevent unrestricted pooling reuse across requests
      lookup: pinnedLookup as https.RequestOptions['lookup'],
      ...(isHttps && !net.isIP(hostname) ? { servername: hostname } : {}),
    };

    let settled = false;
    const resolveOnce = (resp: Response) => {
      if (settled) return;
      settled = true;
      resolve(resp);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = transport.request(reqOpts, (res) => {
      res.on('error', (err) => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });

      try {
        const rawStatus = res.statusCode;
        // Fetch Response constructor strictly requires integer status in [200, 599].
        // Reject invalid, 1xx, or out-of-range status codes cleanly without crashing Node.
        if (typeof rawStatus !== 'number' || !Number.isInteger(rawStatus) || rawStatus < 200 || rawStatus > 599) {
          res.destroy();
          req.destroy();
          fail(
            new OutboundSecurityError(
              'INVALID_UPSTREAM_STATUS',
              'Upstream returned an unsupported HTTP status code.',
              502
            )
          );
          return;
        }

        const webHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue;
          try {
            if (Array.isArray(v)) {
              for (const item of v) webHeaders.append(k, item);
            } else {
              webHeaders.set(k, v);
            }
          } catch {
            // Skip malformed upstream header entries safely
          }
        }

        const safeStatusText = String(res.statusMessage || '')
          .replace(/[^\x20-\x7e]/g, '')
          .slice(0, 128);
        const isNullBody = rawStatus === 204 || rawStatus === 205 || rawStatus === 304 || init.method === 'HEAD';
        const streamBody = isNullBody
          ? null
          : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>);

        if (isNullBody) {
          // Ensure socket closes cleanly when discarding body for null-body statuses
          res.resume();
        }

        const response = new Response(streamBody, {
          status: rawStatus,
          statusText: safeStatusText,
          headers: webHeaders,
        });

        // Clean up socket on abort
        if (init.signal) {
          const onAbort = () => {
            res.destroy();
            req.destroy();
          };
          if (init.signal.aborted) {
            onAbort();
          } else {
            init.signal.addEventListener('abort', onAbort, { once: true });
            res.once('close', () => init.signal?.removeEventListener('abort', onAbort));
          }
        }

        resolveOnce(response);
      } catch (err) {
        res.destroy();
        req.destroy();
        fail(
          err instanceof OutboundSecurityError
            ? err
            : new OutboundSecurityError(
                'INVALID_UPSTREAM_RESPONSE',
                'Upstream returned a malformed HTTP response.',
                502
              )
        );
      }
    });

    if (init.timeoutMs && init.timeoutMs > 0) {
      req.setTimeout(init.timeoutMs, () => {
        req.destroy(new Error(`Upstream request timed out after ${init.timeoutMs}ms.`));
      });
    }

    if (init.signal) {
      const onAbort = () => {
        const abortErr = new Error('The operation was aborted.');
        abortErr.name = 'AbortError';
        req.destroy(abortErr);
        fail(abortErr);
      };
      if (init.signal.aborted) {
        onAbort();
        return;
      }
      init.signal.addEventListener('abort', onAbort, { once: true });
      req.once('close', () => init.signal?.removeEventListener('abort', onAbort));
    }

    req.on('error', (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });

    if (bodyBuf && bodyBuf.byteLength > 0) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

/**
 * Streams a Response body with a strict byte ceiling, cancelling the underlying
 * reader immediately once `maxBytes` is exceeded to prevent memory exhaustion.
 */
export async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number
): Promise<{ text: string; truncated: boolean; bytesRead: number }> {
  const limit = Math.max(1, Math.floor(maxBytes));
  if (!response.body) {
    const raw = await response.text().catch(() => '');
    const buf = Buffer.from(raw, 'utf8');
    if (buf.byteLength > limit) {
      return {
        text: buf.subarray(0, limit).toString('utf8'),
        truncated: true,
        bytesRead: limit,
      };
    }
    return { text: raw, truncated: false, bytesRead: buf.byteLength };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (totalBytes + value.byteLength > limit) {
        const remaining = limit - totalBytes;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          totalBytes += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Lock already released
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return {
    text: new TextDecoder('utf-8', { fatal: false }).decode(merged),
    truncated,
    bytesRead: totalBytes,
  };
}

/**
 * Reads and parses JSON strictly within a maximum response byte limit.
 */
export async function readResponseJsonWithLimit<T = unknown>(
  response: Response,
  maxBytes: number
): Promise<{ ok: boolean; data?: T; truncated?: boolean; error?: string }> {
  const read = await readResponseTextWithLimit(response, maxBytes);
  if (read.truncated) {
    return { ok: false, truncated: true, error: `Response exceeded maximum allowed size (${maxBytes} bytes).` };
  }
  try {
    return { ok: true, data: JSON.parse(read.text) as T };
  } catch {
    return { ok: false, error: 'Response was not valid JSON.' };
  }
}

/**
 * Performs a validated, DNS-pinned outbound HTTP request with strict manual redirect handling.
 * - Re-validates URL syntax + DNS records on every single hop.
 * - Refuses redirects completely when `allowRedirects: false` (default if `hasCredentials` is true
 *   or sensitive auth headers are present).
 * - Strips credential headers automatically if following a cross-origin redirect.
 */
export async function secureOutboundFetch(
  initialUrl: string,
  init: RequestInit = {},
  options?: SecureOutboundFetchOptions
): Promise<Response> {
  const maxRedirects = options?.maxRedirects ?? 5;
  let currentUrl = validateOutboundUrl(initialUrl, options);
  let currentMethod = String(init.method || 'GET').toUpperCase();
  let currentHeaders = normalizeHeadersMap(init.headers);
  let currentBody = init.body as string | Buffer | Uint8Array | undefined;

  const carriesCreds = Boolean(options?.hasCredentials) || hasCredentialHeaders(currentHeaders);
  const allowRedirects = options?.allowRedirects ?? !carriesCreds;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    let response: Response;
    if (options?.fetchImpl) {
      // When unit tests inject a mock fetchImpl, still run DNS validation if resolver is supplied
      if (options.dnsResolver) {
        await resolveAndPinHost(currentUrl, options);
      } else {
        // Still validate IP literals even with injected fetchImpl
        const host = normalizeHostnameForChecks(currentUrl.hostname);
        const cls = classifyIpAddress(host);
        if (cls !== null) {
          assertIpAllowed(host, cls, {
            allowLocal: options.allowLocal,
            allowPrivateLan: options.allowPrivateLan ?? options.allowLocal,
            isAllowlisted: isUrlInLocalAllowlist(currentUrl, options.localAllowlist),
          });
        }
      }
      response = await options.fetchImpl(currentUrl.toString(), {
        ...init,
        method: currentMethod,
        headers: currentHeaders,
        body: currentBody as unknown as BodyInit | undefined,
        redirect: 'manual',
      });
    } else {
      const pinned = await resolveAndPinHost(currentUrl, options);
      response = await performPinnedNodeRequest(currentUrl, pinned, {
        method: currentMethod,
        headers: currentHeaders,
        body: currentBody,
        signal: init.signal ?? undefined,
        timeoutMs: options?.timeoutMs,
      });
    }

    if (response.status >= 300 && response.status < 400) {
      if (!allowRedirects) {
        if (options?.returnRedirectResponse) return response;
        throw new OutboundSecurityError(
          'REDIRECT_BLOCKED',
          `Upstream attempted a redirect (HTTP ${response.status}), which is blocked by security policy.`,
          502
        );
      }
      const location = response.headers.get('location');
      if (!location) return response;
      if (hop === maxRedirects) {
        throw new OutboundSecurityError('TOO_MANY_REDIRECTS', 'Too many redirects.', 502);
      }

      const prevOrigin = currentUrl.origin.toLowerCase();
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl.toString());
      } catch {
        throw new OutboundSecurityError('INVALID_REDIRECT', 'Upstream returned an invalid redirect location.', 502);
      }

      currentUrl = validateOutboundUrl(nextUrl.toString(), options);

      // Strip credentials on cross-origin redirect hops
      if (currentUrl.origin.toLowerCase() !== prevOrigin) {
        currentHeaders = stripSensitiveHeaders(currentHeaders);
      }

      // Per HTTP semantics, 303 (and 301/302 on POST) switch to GET without body
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && currentMethod === 'POST')
      ) {
        currentMethod = 'GET';
        currentBody = undefined;
        delete currentHeaders['content-length'];
        delete currentHeaders['content-type'];
      }
      continue;
    }

    return response;
  }

  throw new OutboundSecurityError('TOO_MANY_REDIRECTS', 'Too many redirects.', 502);
}

/**
 * Strictly validates that a server-owned provider API key may be sent to `targetUrl`.
 *
 * Guarantees:
 *   - `openai` server key -> ONLY `https://api.openai.com` (or exact server env `OPENAI_BASE_URL` origin).
 *   - `claude` server key -> ONLY `https://api.anthropic.com` (or exact server env `ANTHROPIC_BASE_URL` origin).
 *   - `freellmapi` server key -> ONLY exact server env `FREELLMAPI_BASE_URL` (or legacy `FREELMMAPI_BASE_URL`) origin.
 *   - Never permits caller-supplied arbitrary URLs, lookalike hosts, or cross-origin targets.
 */
export function assertServerKeyDestination(
  provider: string,
  targetUrl: string,
  env: NodeJS.ProcessEnv = process.env
): URL {
  let target: URL;
  try {
    target = new URL(String(targetUrl || '').trim());
  } catch {
    throw new OutboundSecurityError('INVALID_URL', 'Invalid destination URL for server credential.', 400);
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new OutboundSecurityError('BLOCKED_SCHEME', 'Invalid protocol for server credential.', 403);
  }
  if (target.username || target.password) {
    throw new OutboundSecurityError('EMBEDDED_CREDENTIALS_BLOCKED', 'Embedded URL credentials are not allowed.', 403);
  }

  const allowedOrigins = new Set<string>();
  const addConfiguredOrigin = (raw: string | undefined) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    try {
      const p = new URL(clean);
      if (p.protocol === 'http:' || p.protocol === 'https:') {
        allowedOrigins.add(p.origin.toLowerCase());
      }
    } catch {
      // Ignore malformed env URL (fail closed)
    }
  };

  if (provider === 'openai') {
    allowedOrigins.add('https://api.openai.com');
    addConfiguredOrigin(env.OPENAI_BASE_URL);
  } else if (provider === 'claude') {
    allowedOrigins.add('https://api.anthropic.com');
    addConfiguredOrigin(env.ANTHROPIC_BASE_URL);
  } else if (provider === 'freellmapi') {
    const freeEnv = resolveFreeLlmApiEnv(env);
    addConfiguredOrigin(freeEnv.baseUrl);
  }

  if (allowedOrigins.size === 0) {
    throw new OutboundSecurityError(
      'SERVER_KEY_DESTINATION_UNCONFIGURED',
      `Server-managed ${provider} credentials cannot be sent because no trusted destination origin is configured on the server.`,
      403
    );
  }

  const targetOrigin = target.origin.toLowerCase();
  if (!allowedOrigins.has(targetOrigin)) {
    throw new OutboundSecurityError(
      'SERVER_KEY_DESTINATION_BLOCKED',
      `Refusing to send server-managed ${provider} credentials to unapproved destination origin "${targetOrigin}".`,
      403
    );
  }

  return target;
}
