/**
 * Phase 25 — Server-Side Admin Authorization, Env Config & FreeLLMAPI Canonical Resolver.
 *
 * Security invariants:
 *   - Admin access is governed strictly by server-side `ADMIN_UIDS` (comma-separated
 *     Firebase UIDs). Missing, empty, or malformed `ADMIN_UIDS` fails closed.
 *   - Callers are authenticated strictly via cryptographic `verifyFirebaseIdToken`
 *     on the `Authorization: Bearer <token>` header with `requireEmailVerified: true`.
 *   - Query-string tokens, request-body UIDs, and client flags (e.g. `isAdmin`,
 *     `x-admin`) are NEVER trusted.
 *   - `SELF_HOSTED` defaults strictly to `false` (hosted / fail-closed).
 *   - Canonical `FREELLMAPI_*` env vars take precedence over legacy `FREELMMAPI_*`.
 */

import type { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type JwkKey,
  type VerifiedFirebaseToken,
  verifyFirebaseIdToken,
} from '../vaultCrypto.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const UID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

let cachedProjectId: string | null = null;

export function resetFirebaseProjectIdCacheForTests(): void {
  cachedProjectId = null;
}

export function loadFirebaseProjectId(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = String(env.FIREBASE_PROJECT_ID || env.VITE_FIREBASE_PROJECT_ID || '').trim();
  if (fromEnv) return fromEnv;
  if (cachedProjectId && env === process.env) return cachedProjectId;

  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(__dirname, '../firebase-applet-config.json'), // bundled dist-server/server.mjs
    path.resolve(__dirname, '../../firebase-applet-config.json'), // source server/security/adminAuth.ts
  ];
  const seen = new Set<string>();
  for (const cfgPath of candidates) {
    if (seen.has(cfgPath)) continue;
    seen.add(cfgPath);
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      const id = String(parsed.projectId || '').trim();
      if (id) {
        if (env === process.env) cachedProjectId = id;
        return id;
      }
    } catch {
      // Try next candidate path
    }
  }
  return '';
}

/**
 * Parses comma-separated `ADMIN_UIDS` from server env.
 * Rejects wildcards, blanks, and malformed entries. Fails closed (empty Set).
 */
export function getAdminUids(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = String(env.ADMIN_UIDS || '').trim();
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(',')) {
    const uid = part.trim();
    if (!uid || uid === '*' || !UID_RE.test(uid)) continue;
    out.add(uid);
  }
  return out;
}

export function isAdminUid(uid: string | undefined | null, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!uid || typeof uid !== 'string') return false;
  const admins = getAdminUids(env);
  if (admins.size === 0) return false;
  return admins.has(uid);
}

/**
 * Strictly extracts Bearer token ONLY from `Authorization` header.
 * Never accepts tokens from URL query parameters, request body, or cookies.
 */
export function extractBearerHeaderToken(req: Pick<Request, 'headers'>): string {
  const raw = req.headers.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header || typeof header !== 'string') return '';
  const trimmed = header.trim();
  if (!/^bearer\s+/i.test(trimmed)) return '';
  return trimmed.slice(7).trim();
}

export type CallerAuthResult =
  | { status: 'anonymous'; isAdmin: false }
  | { status: 'authenticated'; user: VerifiedFirebaseToken; isAdmin: boolean }
  | { status: 'invalid'; httpStatus: number; code: string; error: string };

export interface VerifyCallerAuthOptions {
  env?: NodeJS.ProcessEnv;
  projectId?: string;
  jwks?: JwkKey[];
  nowSec?: number;
  verifyImpl?: typeof verifyFirebaseIdToken;
}

export async function verifyCallerAuth(
  req: Pick<Request, 'headers'>,
  options?: VerifyCallerAuthOptions
): Promise<CallerAuthResult> {
  const token = extractBearerHeaderToken(req);
  if (!token) {
    return { status: 'anonymous', isAdmin: false };
  }

  const env = options?.env ?? process.env;
  const projectId = options?.projectId ?? loadFirebaseProjectId(env);
  if (!projectId) {
    return {
      status: 'invalid',
      httpStatus: 503,
      code: 'AUTH_PROJECT_NOT_CONFIGURED',
      error: 'Firebase project ID is not configured on the server.',
    };
  }

  const verifyFn = options?.verifyImpl ?? verifyFirebaseIdToken;
  try {
    const user = await verifyFn(token, projectId, {
      requireEmailVerified: true,
      jwks: options?.jwks,
      nowSec: options?.nowSec,
    });
    if (!user.emailVerified) {
      return {
        status: 'invalid',
        httpStatus: 403,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        error: 'A verified email address is required for privileged server operations.',
      };
    }
    return {
      status: 'authenticated',
      user,
      isAdmin: isAdminUid(user.uid, env),
    };
  } catch {
    return {
      status: 'invalid',
      httpStatus: 401,
      code: 'INVALID_AUTH_TOKEN',
      error: 'Invalid or expired authentication token. Please sign in again.',
    };
  }
}

/**
 * Enforces verified Firebase ID token + membership in `ADMIN_UIDS`.
 * Fails closed whenever `ADMIN_UIDS` is unset or empty.
 */
export async function requireAdminCaller(
  req: Request,
  res: Response,
  options?: VerifyCallerAuthOptions & { featureLabel?: string }
): Promise<VerifiedFirebaseToken | null> {
  const label = options?.featureLabel || 'server-managed credentials';
  const env = options?.env ?? process.env;
  const auth = await verifyCallerAuth(req, options);

  if (auth.status === 'invalid') {
    res.status(auth.httpStatus).json({ ok: false, code: auth.code, error: auth.error });
    return null;
  }
  if (auth.status === 'anonymous') {
    res.status(401).json({
      ok: false,
      code: 'ADMIN_AUTH_REQUIRED',
      error: `Authentication required to use ${label}. Sign in with an authorized administrator account or supply your own personal BYOK key.`,
    });
    return null;
  }

  const admins = getAdminUids(env);
  if (admins.size === 0) {
    res.status(403).json({
      ok: false,
      code: 'ADMIN_NOT_CONFIGURED',
      error: `Server administrator authorization (ADMIN_UIDS) is not configured, so ${label} are disabled. Supply your own personal BYOK key instead.`,
    });
    return null;
  }

  if (!auth.isAdmin) {
    res.status(403).json({
      ok: false,
      code: 'ADMIN_REQUIRED',
      error: `Access denied: ${label} are restricted to authorized server administrators. Supply your own personal BYOK key instead.`,
    });
    return null;
  }

  return auth.user;
}

/**
 * Enforces a verified Firebase ID token (verified email) WITHOUT requiring ADMIN_UIDS.
 * Used for external relay routes such as /api/webfetch and remote /api/mcp/*.
 */
export async function requireVerifiedCaller(
  req: Request,
  res: Response,
  options?: VerifyCallerAuthOptions & { featureLabel?: string }
): Promise<VerifiedFirebaseToken | null> {
  const label = options?.featureLabel || 'this endpoint';
  const auth = await verifyCallerAuth(req, options);
  if (auth.status === 'invalid') {
    res.status(auth.httpStatus).json({ ok: false, code: auth.code, error: auth.error });
    return null;
  }
  if (auth.status === 'anonymous') {
    res.status(401).json({
      ok: false,
      code: 'AUTH_REQUIRED',
      error: `Authentication required to use ${label}. Please sign in with a verified account.`,
    });
    return null;
  }
  return auth.user;
}

/**
 * Resolves explicit server bind host from `TRICODE_BIND_HOST`.
 * Defaults strictly to `127.0.0.1` for local/self-hosted runs, and automatically
 * binds to `0.0.0.0` on Cloud Run (`K_SERVICE` set) so external startup TCP probes succeed.
 * Explicit `TRICODE_BIND_HOST` always takes precedence; invalid values fail safe to `127.0.0.1`.
 */
export function resolveServerBindHost(env: NodeJS.ProcessEnv = process.env): string {
  const raw = String(env.TRICODE_BIND_HOST || '').trim();
  if (!raw) {
    return String(env.K_SERVICE || '').trim() ? '0.0.0.0' : '127.0.0.1';
  }
  if (raw === '0.0.0.0' || raw === '127.0.0.1' || raw === 'localhost' || raw === '::1' || raw === '::') {
    return raw;
  }
  // Allow valid IPv4 or bare IPv6 literals only
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(raw)) {
    const octets = raw.split('.').map(Number);
    if (octets.every((n) => n >= 0 && n <= 255)) return raw;
  }
  if (/^[0-9a-fA-F:]+$/.test(raw) && raw.includes(':')) {
    return raw;
  }
  return '127.0.0.1';
}

/**
 * Explicit self-hosted deployment mode flag.
 * Defaults strictly to `false` (hosted / fail-closed) unless `SELF_HOSTED=true`.
 */
export function isSelfHostedEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.SELF_HOSTED || '').trim().toLowerCase() === 'true';
}

/**
 * Parses explicit comma-separated local/LAN destination allowlist entries.
 * Only full `http://host:port` or `https://host:port` origins are accepted
 * (bare hostnames, wildcards, credentials, paths, and queries are rejected).
 */
export function getLocalDestinationAllowlist(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = String(env.LOCAL_DESTINATION_ALLOWLIST || '').trim();
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const s = part.trim();
    if (!s || s.includes('*') || !/^https?:\/\//i.test(s)) continue;
    try {
      const u = new URL(s);
      if (u.username || u.password) continue;
      if ((u.pathname && u.pathname !== '/') || u.search || u.hash) continue;
      out.push(u.origin.toLowerCase());
    } catch {
      // Ignore malformed entry
    }
  }
  return out;
}

/**
 * Safe reverse-proxy trust parser.
 * Defaults to 1 hop (single Cloud Run / AI Studio reverse proxy).
 * Set TRUST_PROXY_HOPS=0 or false when exposed directly without a proxy.
 * Caps integer hops at 10 and refuses wildcard/`true` to prevent IP spoofing.
 */
export function parseTrustProxySetting(env: NodeJS.ProcessEnv = process.env): boolean | number {
  const raw = String(env.TRUST_PROXY_HOPS ?? '').trim().toLowerCase();
  if (!raw) return 1;
  if (raw === 'false' || raw === '0' || raw === 'off' || raw === 'none') return false;
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    if (n >= 1 && n <= 10) return n;
  }
  // Fail safe: reject unsafe values like 'true', '*', or negative numbers
  return 1;
}

export interface FreeLlmApiEnvResolution {
  apiKey: string;
  baseUrl: string;
  usedLegacyKey: boolean;
  usedLegacyBaseUrl: boolean;
}

/**
 * Resolves FreeLLMAPI configuration with canonical `FREELLMAPI_*` naming taking
 * strict precedence over the temporary legacy typo spelling `FREELMMAPI_*`.
 */
export function resolveFreeLlmApiEnv(env: NodeJS.ProcessEnv = process.env): FreeLlmApiEnvResolution {
  const canonicalKey = String(env.FREELLMAPI_API_KEY || '').trim();
  const legacyKey = String(env.FREELMMAPI_API_KEY || '').trim();
  const canonicalBase = String(env.FREELLMAPI_BASE_URL || '').trim();
  const legacyBase = String(env.FREELMMAPI_BASE_URL || '').trim();

  return {
    apiKey: canonicalKey || legacyKey,
    baseUrl: canonicalBase || legacyBase,
    usedLegacyKey: !canonicalKey && Boolean(legacyKey),
    usedLegacyBaseUrl: !canonicalBase && Boolean(legacyBase),
  };
}
