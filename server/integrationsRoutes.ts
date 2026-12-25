/**
 * Phase 20 — Real Server-Side Service Adapter Routes (/api/integrations/*).
 *
 * Implements genuine external service adapters under a strict FREE-ONLY &
 * PER-ACCOUNT BYOK policy:
 *   - Web Search: Tavily Search & Firecrawl Search (free, no credit card).
 *     Brave Search requires a credit card and is DISABLED by default — NEVER
 *     auto-selected and NEVER fallen back to when free quotas exhaust.
 *   - Deployment Auth Checks: Cloudflare Pages, Vercel, Netlify, Firebase Hosting,
 *     GitHub Pages/Actions, GitLab CI (all optional, free tiers with no card).
 *   - Per-Account Ownership & Shared Quota Isolation:
 *       * If `Authorization: Bearer <Firebase ID Token>` is present, verifies
 *         it cryptographically via `verifyFirebaseIdToken` (rejects invalid tokens 401).
 *       * Global server env keys are explicitly marked `admin_shared_server` and
 *         subject to a per-account / per-IP daily quota so one caller cannot
 *         exhaust shared free credits.
 *       * Personal BYOK keys passed via `x-search-api-key` / `x-provider-token`
 *         are labeled `personal_byok` and never logged, cached, or shared.
 *   - Live Deployment URL Verification (SSRF-guarded)
 *   - Browser Backend Readiness Probe (never executes arbitrary shell commands over HTTP)
 *   - Installed CLI Detection (execFile only — no shell interpolation)
 *
 * Guarantees:
 *   - NEVER reads/substitutes process.env.GEMINI_API_KEY for user BYOK requests.
 *   - NEVER echoes or logs secret values.
 *   - NEVER returns fabricated search results or fake connected statuses.
 *   - NEVER silently falls back to a paid or credit-card-required service.
 */

import { Router, type Request, type Response } from 'express';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { safeReadJson } from '../src/lib/security.js';
import { redactErrorMessage, validateEndpointUrl } from './providers/utils.js';
import {
  loadFirebaseProjectId,
  requireAdminCaller,
  resolveFreeLlmApiEnv,
  verifyCallerAuth,
} from './security/adminAuth.js';
import { readResponseTextWithLimit, secureOutboundFetch } from './security/outboundFetch.js';
import type { JwkKey } from './vaultCrypto.js';
import type {
  DeployProviderCheckResult,
  IntegrationCredentialSource,
  LiveUrlVerifyResult,
  ServerIntegrationsStatus,
  ServerSharedQuotaSummary,
  WebSearchProviderId,
  WebSearchResponse,
  WebSearchResultItem,
} from '../src/lib/integrations/types.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SHARED_DAILY_SEARCH_LIMIT = 25;
const DISABLED_BY_DEFAULT_PROVIDERS = ['brave'];

// Per-account (verified UID or IP fallback) UTC-day counter for admin-shared server keys
const sharedSearchCounters = new Map<string, { day: string; count: number }>();

// Resolved dynamically per request so dist-server bundle and runtime env updates always match.

function utcDayKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function nextUtcMidnightIso(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  d.setUTCHours(24, 0, 0, 0);
  return d.toISOString();
}

export function getSharedQuotaSummary(accountKey: string, nowMs = Date.now()): ServerSharedQuotaSummary {
  const day = utcDayKey(nowMs);
  const entry = sharedSearchCounters.get(accountKey);
  const used = entry && entry.day === day ? entry.count : 0;
  return {
    dailyLimitPerAccount: SHARED_DAILY_SEARCH_LIMIT,
    usedToday: used,
    remainingToday: Math.max(0, SHARED_DAILY_SEARCH_LIMIT - used),
    resetsAtUtc: nextUtcMidnightIso(nowMs),
  };
}

export function consumeSharedQuota(accountKey: string, limit = SHARED_DAILY_SEARCH_LIMIT, nowMs = Date.now()): {
  allowed: boolean;
  remaining: number;
  limit: number;
} {
  const day = utcDayKey(nowMs);
  const entry = sharedSearchCounters.get(accountKey);
  const used = entry && entry.day === day ? entry.count : 0;
  if (used >= limit) {
    return { allowed: false, remaining: 0, limit };
  }
  sharedSearchCounters.set(accountKey, { day, count: used + 1 });
  return { allowed: true, remaining: Math.max(0, limit - (used + 1)), limit };
}

export function resetSharedQuotaForTests(): void {
  sharedSearchCounters.clear();
}

async function resolveCallerContext(
  req: Request,
  res: Response,
  options?: { jwks?: JwkKey[]; nowSec?: number; env?: NodeJS.ProcessEnv }
): Promise<{ ok: boolean; key: string; uid?: string; isAdmin: boolean; authenticated: boolean }> {
  const auth = await verifyCallerAuth(req, {
    projectId: loadFirebaseProjectId(options?.env ?? process.env),
    env: options?.env,
    jwks: options?.jwks,
    nowSec: options?.nowSec,
  });
  if (auth.status === 'invalid') {
    res.status(auth.httpStatus).json({ ok: false, code: auth.code, error: auth.error });
    return { ok: false, key: '', isAdmin: false, authenticated: false };
  }
  if (auth.status === 'authenticated') {
    return {
      ok: true,
      key: `uid:${auth.user.uid}`,
      uid: auth.user.uid,
      isAdmin: auth.isAdmin,
      authenticated: true,
    };
  }
  const rawIp = String(req.ip || req.socket.remoteAddress || 'local').slice(0, 64);
  return { ok: true, key: `ip:${rawIp}`, isAdmin: false, authenticated: false };
}

function hasEnv(name: string): boolean {
  const val = process.env[name];
  return Boolean(val && val.trim().length > 0);
}

async function isCliAvailable(bin: string): Promise<boolean> {
  if (!/^[a-zA-Z0-9._-]+$/.test(bin)) return false;
  try {
    await execFileAsync(bin, ['--version'], { timeout: 2500 });
    return true;
  } catch (err) {
    const code = (err as { code?: string }).code;
    return Boolean(code && code !== 'ENOENT');
  }
}

export async function detectServerIntegrationsStatus(
  accountKey?: string,
  options?: { includeSensitiveServerFlags?: boolean }
): Promise<ServerIntegrationsStatus> {
  const showSensitive = options?.includeSensitiveServerFlags === true;
  const [firebase, vercel, netlify, wrangler, gh, glab, git, playwrightCli, node] =
    await Promise.all([
      isCliAvailable('firebase'),
      isCliAvailable('vercel'),
      isCliAvailable('netlify'),
      isCliAvailable('wrangler'),
      isCliAvailable('gh'),
      isCliAvailable('glab'),
      isCliAvailable('git'),
      isCliAvailable('playwright-cli'),
      isCliAvailable('node'),
    ]);

  const envConfigured = showSensitive
    ? {
        openai: hasEnv('OPENAI_API_KEY'),
        anthropic: hasEnv('ANTHROPIC_API_KEY'),
        // Reported strictly as informational flag — NEVER substituted for BYOK!
        geminiPlatformEnvIgnoredForByok: hasEnv('GEMINI_API_KEY'),
        freellmapi: Boolean(resolveFreeLlmApiEnv().baseUrl),
        firecrawl: hasEnv('FIRECRAWL_API_KEY'),
        braveSearch: hasEnv('BRAVE_SEARCH_API_KEY'),
        tavily: hasEnv('TAVILY_API_KEY'),
        vercel: hasEnv('VERCEL_TOKEN'),
        netlify: hasEnv('NETLIFY_AUTH_TOKEN'),
        cloudflare: hasEnv('CLOUDFLARE_API_TOKEN'),
        github: hasEnv('GITHUB_TOKEN'),
        gitlab: hasEnv('GITLAB_TOKEN'),
        firebaseToken: hasEnv('FIREBASE_TOKEN'),
        vaultMasterKey: hasEnv('VAULT_MASTER_KEY'),
      }
    : {
        // Non-admin / anonymous callers do not receive server secret configuration flags.
        openai: false,
        anthropic: false,
        geminiPlatformEnvIgnoredForByok: false,
        freellmapi: false,
        firecrawl: false,
        braveSearch: false,
        tavily: false,
        vercel: false,
        netlify: false,
        cloudflare: false,
        github: false,
        gitlab: false,
        firebaseToken: false,
        vaultMasterKey: false,
      };

  // Only free, no-credit-card search providers appear as ready by default (admin view only)!
  const searchProvidersReady: WebSearchProviderId[] = [];
  if (showSensitive) {
    if (envConfigured.tavily) searchProvidersReady.push('tavily');
    if (envConfigured.firecrawl) searchProvidersReady.push('firecrawl');
  }

  const deploymentAdaptersEnvReady: string[] = [];
  if (showSensitive) {
    if (envConfigured.cloudflare) deploymentAdaptersEnvReady.push('cloudflare_pages');
    if (envConfigured.vercel) deploymentAdaptersEnvReady.push('vercel');
    if (envConfigured.netlify) deploymentAdaptersEnvReady.push('netlify');
    if (envConfigured.firebaseToken) deploymentAdaptersEnvReady.push('firebase_hosting');
    if (envConfigured.github) deploymentAdaptersEnvReady.push('github_pages', 'github_actions');
    if (envConfigured.gitlab) deploymentAdaptersEnvReady.push('gitlab_ci');
  }

  return {
    ok: true,
    checkedAt: Date.now(),
    freeOnlyPolicy: true,
    disabledByDefault: [...DISABLED_BY_DEFAULT_PROVIDERS],
    envConfigured,
    cliInstalled: showSensitive
      ? {
          firebase,
          vercel,
          netlify,
          wrangler,
          gh,
          glab,
          git,
          playwrightCli,
          node,
        }
      : {
          firebase: false,
          vercel: false,
          netlify: false,
          wrangler: false,
          gh: false,
          glab: false,
          git: false,
          playwrightCli: false,
          node: false,
        },
    searchProvidersReady,
    deploymentAdaptersEnvReady,
    browserBackends: {
      serverPlaywrightCli: showSensitive ? playwrightCli : false,
      webfetchReadOnly: true,
    },
    sharedServerUsage: showSensitive && accountKey ? getSharedQuotaSummary(accountKey) : undefined,
  };
}

function safeDomain(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function deduplicateSearchItems(items: WebSearchResultItem[]): WebSearchResultItem[] {
  const seen = new Set<string>();
  const out: WebSearchResultItem[] = [];
  for (const item of items) {
    const cleanUrl = (item.url || '').trim();
    if (!/^https?:\/\//i.test(cleanUrl)) continue;
    const key = cleanUrl.replace(/#.*$/, '').replace(/\/$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...item, url: cleanUrl, domain: item.domain || safeDomain(cleanUrl) });
  }
  return out;
}

/**
 * Pure, injectable real web search executor under strict FREE-ONLY policy.
 * - Brave Search requires a credit card and is blocked unless explicitly opted in.
 * - Auto-selection ONLY chooses free no-card providers (Tavily, Firecrawl).
 * - Quota exhaustion stops immediately and NEVER falls back to paid providers.
 * - Shared admin-managed env keys enforce per-account daily quota limits.
 */
export async function executeSearchAdapter(params: {
  query: string;
  provider?: WebSearchProviderId;
  callerApiKey?: string;
  allowCardRequiredProvider?: boolean;
  /** Must strictly be true ONLY after server-side ADMIN_UIDS verification on HTTP routes. */
  allowServerEnvKey?: boolean;
  accountKey?: string;
  sharedDailyLimit?: number;
  limit?: number;
  fetchImpl?: typeof fetch;
}): Promise<WebSearchResponse> {
  const startedAt = Date.now();
  const query = (params.query || '').trim().slice(0, 400);
  const limit = Math.min(10, Math.max(1, params.limit ?? 5));
  const f = params.fetchImpl;

  if (!query) {
    return {
      ok: false,
      query,
      results: [],
      statusCode: 400,
      error: 'Search query must not be empty.',
      latencyMs: 0,
      fetchedAt: Date.now(),
    };
  }

  // Block credit-card-required providers (Brave Search) under default free-only policy
  if (params.provider === 'brave' && !params.allowCardRequiredProvider) {
    return {
      ok: false,
      provider: 'brave',
      query,
      results: [],
      freeOnlyBlocked: true,
      credentialSource: 'none',
      statusCode: 403,
      error:
        'Brave Search requires a credit card to activate and is disabled under Free-Only policy. Use free optional providers (Tavily or Firecrawl) instead.',
      latencyMs: Date.now() - startedAt,
      fetchedAt: Date.now(),
    };
  }

  const callerKey = (params.callerApiKey || '').trim();
  const allowServerEnv = params.allowServerEnvKey === true;
  const candidates: Array<{ id: WebSearchProviderId; key: string; source: IntegrationCredentialSource }> = [];

  if (params.provider) {
    const envKey = allowServerEnv
      ? params.provider === 'firecrawl'
        ? process.env.FIRECRAWL_API_KEY
        : params.provider === 'brave'
        ? process.env.BRAVE_SEARCH_API_KEY
        : process.env.TAVILY_API_KEY
      : undefined;
    if (callerKey) {
      candidates.push({ id: params.provider, key: callerKey, source: 'personal_byok' });
    } else if ((envKey || '').trim()) {
      candidates.push({ id: params.provider, key: envKey!.trim(), source: 'admin_shared_server' });
    }
  } else if (allowServerEnv) {
    // Auto-select ONLY genuinely free no-card providers — NEVER Brave Search!
    if ((process.env.TAVILY_API_KEY || '').trim()) {
      candidates.push({ id: 'tavily', key: process.env.TAVILY_API_KEY!.trim(), source: 'admin_shared_server' });
    }
    if ((process.env.FIRECRAWL_API_KEY || '').trim()) {
      candidates.push({ id: 'firecrawl', key: process.env.FIRECRAWL_API_KEY!.trim(), source: 'admin_shared_server' });
    }
  }

  if (candidates.length === 0) {
    return {
      ok: false,
      provider: params.provider,
      query,
      results: [],
      unconfigured: true,
      credentialSource: 'none',
      statusCode: 501,
      error: params.provider
        ? `Optional search provider "${params.provider}" is not configured. Configure its key individually in Settings if you want to use it.`
        : 'No free web search provider configured. Optionally configure Tavily or Firecrawl (no credit card required).',
      latencyMs: Date.now() - startedAt,
      fetchedAt: Date.now(),
    };
  }

  const chosen = candidates[0];

  // Enforce per-account daily quota on administrator-managed shared server keys
  let sharedQuotaRemaining: number | undefined;
  let sharedQuotaLimit: number | undefined;
  if (chosen.source === 'admin_shared_server' && params.accountKey) {
    const q = consumeSharedQuota(params.accountKey, params.sharedDailyLimit ?? SHARED_DAILY_SEARCH_LIMIT);
    sharedQuotaRemaining = q.remaining;
    sharedQuotaLimit = q.limit;
    if (!q.allowed) {
      return {
        ok: false,
        provider: chosen.id,
        query,
        results: [],
        quotaExhausted: true,
        credentialSource: chosen.source,
        sharedQuotaRemaining: 0,
        sharedQuotaLimit: q.limit,
        statusCode: 429,
        error: `Daily shared free quota reached (${q.limit}/day for your account). Add your own personal free API key in Settings or wait until UTC midnight. TriCode Studio will not switch to paid providers.`,
        latencyMs: Date.now() - startedAt,
        fetchedAt: Date.now(),
      };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

  try {
    let items: WebSearchResultItem[] = [];
    let upstream: globalThis.Response;

    if (chosen.id === 'firecrawl') {
      upstream = await secureOutboundFetch(
        'https://api.firecrawl.dev/v1/search',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${chosen.key}`,
          },
          body: JSON.stringify({ query, limit }),
          signal: controller.signal,
        },
        { allowLocal: false, allowRedirects: false, hasCredentials: true, fetchImpl: f }
      );
      if (!upstream.ok) {
        const exhausted = upstream.status === 402 || upstream.status === 429;
        return {
          ok: false,
          provider: 'firecrawl',
          query,
          results: [],
          quotaExhausted: exhausted,
          credentialSource: chosen.source,
          sharedQuotaRemaining,
          sharedQuotaLimit,
          statusCode: upstream.status,
          error:
            upstream.status === 401 || upstream.status === 403
              ? 'Firecrawl rejected the API key.'
              : exhausted
              ? 'Firecrawl free quota or rate limit reached. Stopping without switching to any paid service.'
              : `Firecrawl search returned HTTP ${upstream.status}.`,
          latencyMs: Date.now() - startedAt,
          fetchedAt: Date.now(),
        };
      }
      const parsed = await safeReadJson<{
        data?: Array<{ url?: string; title?: string; description?: string; markdown?: string; metadata?: { publishedTime?: string } }>;
      }>(upstream);
      const rows = parsed.data?.data || [];
      items = rows.map((r) => ({
        url: String(r.url || ''),
        title: String(r.title || r.url || 'Untitled'),
        snippet: String(r.description || (r.markdown || '').slice(0, 320)).trim(),
        domain: safeDomain(String(r.url || '')),
        publishedDate: r.metadata?.publishedTime,
        provider: 'firecrawl',
      }));
    } else if (chosen.id === 'brave') {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`;
      upstream = await secureOutboundFetch(
        url,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'X-Subscription-Token': chosen.key,
          },
          signal: controller.signal,
        },
        { allowLocal: false, allowRedirects: false, hasCredentials: true, fetchImpl: f }
      );
      if (!upstream.ok) {
        const exhausted = upstream.status === 402 || upstream.status === 429;
        return {
          ok: false,
          provider: 'brave',
          query,
          results: [],
          quotaExhausted: exhausted,
          credentialSource: chosen.source,
          statusCode: upstream.status,
          error:
            upstream.status === 401 || upstream.status === 403
              ? 'Brave Search rejected the subscription token.'
              : exhausted
              ? 'Brave Search credit/rate limit reached.'
              : `Brave Search returned HTTP ${upstream.status}.`,
          latencyMs: Date.now() - startedAt,
          fetchedAt: Date.now(),
        };
      }
      const parsed = await safeReadJson<{
        web?: { results?: Array<{ url?: string; title?: string; description?: string; page_age?: string }> };
      }>(upstream);
      const rows = parsed.data?.web?.results || [];
      items = rows.map((r) => ({
        url: String(r.url || ''),
        title: String(r.title || r.url || 'Untitled'),
        snippet: String(r.description || '').trim(),
        domain: safeDomain(String(r.url || '')),
        publishedDate: r.page_age,
        provider: 'brave',
      }));
    } else {
      upstream = await secureOutboundFetch(
        'https://api.tavily.com/search',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: chosen.key,
            query,
            max_results: limit,
            include_answer: false,
          }),
          signal: controller.signal,
        },
        { allowLocal: false, allowRedirects: false, hasCredentials: true, fetchImpl: f }
      );
      if (!upstream.ok) {
        const exhausted = upstream.status === 402 || upstream.status === 429 || upstream.status === 432;
        return {
          ok: false,
          provider: 'tavily',
          query,
          results: [],
          quotaExhausted: exhausted,
          credentialSource: chosen.source,
          sharedQuotaRemaining,
          sharedQuotaLimit,
          statusCode: upstream.status,
          error:
            upstream.status === 401 || upstream.status === 403
              ? 'Tavily rejected the API key.'
              : exhausted
              ? 'Tavily free quota or rate limit reached. Stopping without switching to any paid service.'
              : `Tavily Search returned HTTP ${upstream.status}.`,
          latencyMs: Date.now() - startedAt,
          fetchedAt: Date.now(),
        };
      }
      const parsed = await safeReadJson<{
        results?: Array<{ url?: string; title?: string; content?: string; published_date?: string }>;
      }>(upstream);
      const rows = parsed.data?.results || [];
      items = rows.map((r) => ({
        url: String(r.url || ''),
        title: String(r.title || r.url || 'Untitled'),
        snippet: String(r.content || '').slice(0, 320).trim(),
        domain: safeDomain(String(r.url || '')),
        publishedDate: r.published_date,
        provider: 'tavily',
      }));
    }

    return {
      ok: true,
      provider: chosen.id,
      query,
      results: deduplicateSearchItems(items).slice(0, limit),
      credentialSource: chosen.source,
      sharedQuotaRemaining,
      sharedQuotaLimit,
      statusCode: 200,
      latencyMs: Date.now() - startedAt,
      fetchedAt: Date.now(),
    };
  } catch (err) {
    return {
      ok: false,
      provider: chosen.id,
      query,
      results: [],
      credentialSource: chosen.source,
      sharedQuotaRemaining,
      sharedQuotaLimit,
      statusCode: 502,
      error: redactErrorMessage(err instanceof Error ? err.message : String(err), chosen.key),
      latencyMs: Date.now() - startedAt,
      fetchedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pure, injectable deployment provider auth checker validating tokens against official APIs.
 * Labels whether the check used a private personal token or an admin-shared server env token.
 */
export async function checkDeploymentProviderAuth(params: {
  target: string;
  callerToken?: string;
  /** Must strictly be true ONLY after server-side ADMIN_UIDS verification on HTTP routes. */
  allowServerEnvToken?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<DeployProviderCheckResult> {
  const now = Date.now();
  const target = (params.target || '').trim().toLowerCase();
  const f = params.fetchImpl;

  const envMap: Record<string, string> = {
    vercel: 'VERCEL_TOKEN',
    netlify: 'NETLIFY_AUTH_TOKEN',
    cloudflare_pages: 'CLOUDFLARE_API_TOKEN',
    firebase_hosting: 'FIREBASE_TOKEN',
    github_pages: 'GITHUB_TOKEN',
    github_actions: 'GITHUB_TOKEN',
    gitlab_ci: 'GITLAB_TOKEN',
  };

  const envName = envMap[target];
  if (!envName) {
    return {
      ok: false,
      target,
      configured: false,
      authenticated: false,
      connectionStatus: 'unavailable',
      authStatus: 'missing_credentials',
      credentialSource: 'none',
      detail: `Unsupported deployment check target "${target}".`,
      checkedAt: now,
    };
  }

  const callerTok = (params.callerToken || '').trim();
  const envTok = params.allowServerEnvToken === true ? (process.env[envName] || '').trim() : '';
  const token = callerTok || envTok;
  const credentialSource: IntegrationCredentialSource = callerTok
    ? 'personal_byok'
    : envTok
    ? 'admin_shared_server'
    : 'none';

  if (target === 'firebase_hosting' && !token) {
    const cliInstalled = await isCliAvailable('firebase');
    return {
      ok: false,
      target,
      configured: cliInstalled,
      authenticated: false,
      cliInstalled,
      credentialSource: 'none',
      connectionStatus: cliInstalled ? 'auth_required' : 'unconfigured',
      authStatus: 'missing_credentials',
      detail: cliInstalled
        ? 'Firebase CLI is installed, but FIREBASE_TOKEN is not configured for unattended auth checks.'
        : 'Optional: Firebase Hosting requires FIREBASE_TOKEN or an authenticated local Firebase CLI.',
      checkedAt: now,
    };
  }

  if (!token) {
    return {
      ok: false,
      target,
      configured: false,
      authenticated: false,
      credentialSource: 'none',
      connectionStatus: 'unconfigured',
      authStatus: 'missing_credentials',
      detail: `Optional integration ${target} is not configured (${envName} missing).`,
      checkedAt: now,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    let url = '';
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (target === 'vercel') {
      url = 'https://api.vercel.com/v2/user';
      headers.Authorization = `Bearer ${token}`;
    } else if (target === 'netlify') {
      url = 'https://api.netlify.com/api/v1/user';
      headers.Authorization = `Bearer ${token}`;
    } else if (target === 'cloudflare_pages') {
      url = 'https://api.cloudflare.com/client/v4/user/tokens/verify';
      headers.Authorization = `Bearer ${token}`;
    } else if (target === 'github_pages' || target === 'github_actions') {
      url = 'https://api.github.com/user';
      headers.Authorization = `Bearer ${token}`;
      headers['User-Agent'] = 'TriCode-Studio';
    } else if (target === 'gitlab_ci') {
      url = 'https://gitlab.com/api/v4/user';
      headers['PRIVATE-TOKEN'] = token;
    } else {
      return {
        ok: true,
        target,
        configured: true,
        authenticated: false,
        credentialSource,
        connectionStatus: 'configured_untested',
        authStatus: 'unverified',
        detail: 'FIREBASE_TOKEN is configured. Run a Firebase Hosting preview check against your project ID to verify.',
        checkedAt: now,
      };
    }

    const upstream = await secureOutboundFetch(
      url,
      { method: 'GET', headers, signal: controller.signal },
      { allowLocal: false, allowRedirects: false, hasCredentials: true, fetchImpl: f }
    );
    if (!upstream.ok) {
      return {
        ok: false,
        target,
        configured: true,
        authenticated: false,
        credentialSource,
        connectionStatus: upstream.status === 401 || upstream.status === 403 ? 'auth_required' : 'failed',
        authStatus: 'failed',
        detail: `${target} authentication failed with HTTP ${upstream.status}.`,
        error: `HTTP ${upstream.status}`,
        checkedAt: now,
      };
    }

    const parsed = await safeReadJson<Record<string, unknown>>(upstream);
    let accountHint = '';
    if (target === 'vercel') {
      const u = parsed.data?.user as { username?: string; email?: string } | undefined;
      accountHint = u?.username || u?.email || '';
    } else if (target === 'netlify') {
      accountHint = String(parsed.data?.slug || parsed.data?.email || '');
    } else if (target === 'cloudflare_pages') {
      const r = parsed.data?.result as { status?: string } | undefined;
      if (parsed.data?.success !== true || r?.status !== 'active') {
        return {
          ok: false,
          target,
          configured: true,
          authenticated: false,
          credentialSource,
          connectionStatus: 'auth_required',
          authStatus: 'failed',
          detail: 'Cloudflare API token did not report active status.',
          checkedAt: now,
        };
      }
      accountHint = 'token:active';
    } else if (target === 'github_pages' || target === 'github_actions') {
      accountHint = String(parsed.data?.login || '');
    } else if (target === 'gitlab_ci') {
      accountHint = String(parsed.data?.username || '');
    }

    const sourceLabel = credentialSource === 'personal_byok' ? 'personal BYOK token' : 'admin-shared server token';
    return {
      ok: true,
      target,
      configured: true,
      authenticated: true,
      credentialSource,
      connectionStatus: 'verified',
      authStatus: 'authenticated',
      accountHint: accountHint || undefined,
      detail: accountHint
        ? `Authenticated with ${target} (${accountHint}) via ${sourceLabel}.`
        : `Authenticated with ${target} via ${sourceLabel}.`,
      checkedAt: now,
    };
  } catch (err) {
    return {
      ok: false,
      target,
      configured: true,
      authenticated: false,
      credentialSource,
      connectionStatus: 'failed',
      authStatus: 'failed',
      detail: `Failed to reach ${target} API.`,
      error: redactErrorMessage(err instanceof Error ? err.message : String(err), token),
      checkedAt: now,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * SSRF-guarded live HTTP verification probe for a deployed URL.
 */
export async function verifyDeploymentUrlLive(params: {
  url: string;
  expectedContentSnippet?: string;
  expectedVersion?: string;
  fetchImpl?: typeof fetch;
}): Promise<LiveUrlVerifyResult> {
  const startedAt = Date.now();
  const f = params.fetchImpl;
  let parsedUrl: URL;
  try {
    parsedUrl = validateEndpointUrl((params.url || '').trim(), { allowLocal: false });
  } catch (err) {
    return {
      ok: false,
      checkedUrl: params.url,
      latencyMs: Date.now() - startedAt,
      detail: `URL blocked by security policy: ${err instanceof Error ? err.message : String(err)}`,
      error: 'blocked_url',
      checkedAt: Date.now(),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await secureOutboundFetch(
      parsedUrl.toString(),
      { method: 'GET', signal: controller.signal },
      {
        allowLocal: false,
        allowRedirects: false,
        returnRedirectResponse: true,
        fetchImpl: f,
      }
    );
    const bounded = await readResponseTextWithLimit(res, 128_000);
    const body = bounded.text.slice(0, 64_000);
    const httpOk = res.status >= 200 && res.status < 400;
    const contentMatched = params.expectedContentSnippet
      ? body.includes(params.expectedContentSnippet)
      : undefined;
    const versionMatched = params.expectedVersion
      ? body.includes(params.expectedVersion)
      : undefined;
    const ok =
      httpOk &&
      (contentMatched === undefined || contentMatched) &&
      (versionMatched === undefined || versionMatched);

    return {
      ok,
      checkedUrl: parsedUrl.toString(),
      httpStatus: res.status,
      contentMatched,
      versionMatched,
      latencyMs: Date.now() - startedAt,
      detail:
        `HTTP ${res.status}` +
        (contentMatched !== undefined ? `, content=${contentMatched}` : '') +
        (versionMatched !== undefined ? `, version=${versionMatched}` : ''),
      checkedAt: Date.now(),
    };
  } catch (err) {
    return {
      ok: false,
      checkedUrl: parsedUrl.toString(),
      latencyMs: Date.now() - startedAt,
      detail: `Live HTTP probe failed: ${redactErrorMessage(err instanceof Error ? err.message : String(err))}`,
      error: 'network_error',
      checkedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createIntegrationsRouter(routerOptions?: {
  jwks?: JwkKey[];
  nowSec?: number;
  env?: NodeJS.ProcessEnv;
}): Router {
  const router = Router();

  // Never cache integration responses containing user-specific quota/status info
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, private');
    next();
  });

  router.get('/status', async (req: Request, res: Response) => {
    try {
      const caller = await resolveCallerContext(req, res, routerOptions);
      if (!caller.ok) return;
      const status = await detectServerIntegrationsStatus(caller.key, {
        includeSensitiveServerFlags: caller.isAdmin,
      });
      res.json(status);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: redactErrorMessage(err instanceof Error ? err.message : 'Failed to inspect integration status.'),
      });
    }
  });

  router.post('/search', async (req: Request, res: Response) => {
    const caller = await resolveCallerContext(req, res, routerOptions);
    if (!caller.ok) return;

    const body = (req.body || {}) as {
      query?: string;
      provider?: WebSearchProviderId;
      allowCardRequiredProvider?: boolean;
      limit?: number;
    };
    const headerKey =
      typeof req.headers['x-search-api-key'] === 'string'
        ? req.headers['x-search-api-key'].trim()
        : undefined;
    const allowedProvider: WebSearchProviderId | undefined =
      body.provider === 'firecrawl' || body.provider === 'brave' || body.provider === 'tavily'
        ? body.provider
        : undefined;

    // Personal BYOK stays available to every caller independently.
    // Server-owned search API keys require verified ADMIN_UIDS authorization.
    if (!headerKey) {
      const admin = await requireAdminCaller(req, res, {
        ...routerOptions,
        featureLabel: 'server-owned web search API keys',
      });
      if (!admin) return;
    }

    const result = await executeSearchAdapter({
      query: String(body.query || ''),
      provider: allowedProvider,
      callerApiKey: headerKey,
      allowServerEnvKey: !headerKey && caller.isAdmin,
      allowCardRequiredProvider: Boolean(headerKey) && Boolean(body.allowCardRequiredProvider),
      accountKey: caller.key,
      limit: typeof body.limit === 'number' ? body.limit : 5,
    });
    res.status(result.statusCode || (result.ok ? 200 : 500)).json(result);
  });

  router.post('/deploy/check', async (req: Request, res: Response) => {
    const caller = await resolveCallerContext(req, res, routerOptions);
    if (!caller.ok) return;

    const body = (req.body || {}) as { target?: string };
    const headerToken =
      typeof req.headers['x-provider-token'] === 'string'
        ? req.headers['x-provider-token'].trim()
        : undefined;

    // Personal BYOK deployment tokens stay isolated per caller.
    // Server-owned deployment tokens require verified ADMIN_UIDS authorization.
    if (!headerToken) {
      const admin = await requireAdminCaller(req, res, {
        ...routerOptions,
        featureLabel: 'server-owned deployment tokens',
      });
      if (!admin) return;
    }

    const result = await checkDeploymentProviderAuth({
      target: String(body.target || ''),
      callerToken: headerToken,
      allowServerEnvToken: !headerToken && caller.isAdmin,
    });
    res.status(200).json(result);
  });

  router.post('/deploy/verify-url', async (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      url?: string;
      expectedContentSnippet?: string;
      expectedVersion?: string;
    };
    const result = await verifyDeploymentUrlLive({
      url: String(body.url || ''),
      expectedContentSnippet: body.expectedContentSnippet ? String(body.expectedContentSnippet) : undefined,
      expectedVersion: body.expectedVersion ? String(body.expectedVersion) : undefined,
    });
    res.status(200).json(result);
  });

  router.post('/browser/probe', async (_req: Request, res: Response) => {
    const playwrightCli = await isCliAvailable('playwright-cli');
    res.json({
      ok: true,
      serverPlaywrightCliInstalled: playwrightCli,
      interactiveRemoteExecExposed: false,
      webfetchReadOnlyAvailable: true,
      note: 'Interactive browser automation runs strictly device-local via trusted Browser MCP server or Windows Companion Bridge to keep session cookies isolated.',
      checkedAt: Date.now(),
    });
  });

  return router;
}
