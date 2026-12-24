/**
 * Phase 21 — Server Routes for Zero-Cost Local-First AI, Hardware Detection,
 * Magpie Gateway Probing, Local Runtime Discovery & Open-Source Model Search.
 *
 * Mount point: /api/local-ai
 *
 * Security invariants:
 *   - Strict gateway URL validation (allows authorized loopback & https:// only;
 *     blocks metadata endpoints, unsafe schemes, embedded URL creds, and unapproved LAN).
 *   - CLI detection uses execFile only (zero shell interpolation).
 *   - NEVER logs, caches, or echoes gateway auth tokens.
 *   - NEVER fakes connected status, model lists, hardware stats, or search results.
 */

import { Router, type Request, type Response } from 'express';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import { promisify } from 'node:util';
import {
  discoverMagpieModels,
  fetchMagpieQuotas,
  MAGPIE_DEFAULT_LOCAL_URL,
  planSafeLocalConcurrency,
  probeMagpieHello,
  validateGatewayUrl,
} from '../src/lib/localAi/index.js';
import type {
  HardwareProfile,
  LocalRuntimeId,
  LocalRuntimeProbeResult,
} from '../src/lib/localAi/types.js';
import { redactErrorMessage } from './providers/utils.js';
import {
  getLocalDestinationAllowlist,
  isSelfHostedEnabled,
  requireAdminCaller,
  type VerifyCallerAuthOptions,
} from './security/adminAuth.js';
import {
  isUrlInLocalAllowlist,
  readResponseJsonWithLimit,
  secureOutboundFetch,
  validateOutboundUrl,
} from './security/outboundFetch.js';
import type { JwkKey } from './vaultCrypto.js';

const execFileAsync = promisify(execFile);

export interface LocalAiRouterOptions {
  jwks?: JwkKey[];
  nowSec?: number;
  env?: NodeJS.ProcessEnv;
}

function makeSecureFetchAdapter(opts: {
  allowLocal: boolean;
  allowPrivateLan: boolean;
  localAllowlist: string[];
  hasCredentials: boolean;
  timeoutMs?: number;
}): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return secureOutboundFetch(url, init, {
      allowLocal: opts.allowLocal,
      allowPrivateLan: opts.allowPrivateLan,
      localAllowlist: opts.localAllowlist,
      allowRedirects: false,
      hasCredentials: opts.hasCredentials,
      timeoutMs: opts.timeoutMs ?? 8000,
    });
  }) as typeof fetch;
}

function classifyServerTargetPrivilege(rawUrl: string, allowlist: string[]): {
  validSyntax: boolean;
  isAllowlisted: boolean;
  needsPrivilegedLocalAccess: boolean;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { validSyntax: false, isAllowlisted: false, needsPrivilegedLocalAccess: false };
  }
  const isAllowlisted = isUrlInLocalAllowlist(parsed, allowlist);
  if (isAllowlisted) {
    return { validSyntax: true, isAllowlisted: true, needsPrivilegedLocalAccess: true };
  }
  try {
    // Test whether this destination would be blocked without local/private privileges
    validateOutboundUrl(rawUrl, { allowLocal: false, allowPrivateLan: false, localAllowlist: [] });
    return { validSyntax: true, isAllowlisted: false, needsPrivilegedLocalAccess: false };
  } catch (err) {
    const code = (err as { code?: string }).code || '';
    const isLocalOrPrivate =
      code === 'SSRF_LOOPBACK_BLOCKED' ||
      code === 'SSRF_PRIVATE_IP_BLOCKED';
    return { validSyntax: true, isAllowlisted: false, needsPrivilegedLocalAccess: isLocalOrPrivate };
  }
}

async function isCliInstalled(bin: string): Promise<boolean> {
  if (!/^[a-zA-Z0-9._-]+$/.test(bin)) return false;
  try {
    await execFileAsync(bin, ['--version'], { timeout: 2000 });
    return true;
  } catch (err) {
    const code = (err as { code?: string }).code;
    return Boolean(code && code !== 'ENOENT');
  }
}

export async function detectHostHardwareProfile(): Promise<HardwareProfile> {
  const cpus = os.cpus();
  const totalRamGb = Number((os.totalmem() / 1024 ** 3).toFixed(2));
  const freeRamGb = Number((os.freemem() / 1024 ** 3).toFixed(2));

  let diskFreeGb: number | undefined;
  try {
    const st = await fs.statfs('.');
    diskFreeGb = Number(((st.bavail * st.bsize) / 1024 ** 3).toFixed(2));
  } catch {
    diskFreeGb = undefined;
  }

  const [hasOllama, hasLlamaServer, hasMagpie] = await Promise.all([
    isCliInstalled('ollama'),
    isCliInstalled('llama-server'),
    isCliInstalled('magpie'),
  ]);

  const supportedBackends: string[] = ['cpu'];
  if (os.platform() === 'darwin' && os.arch() === 'arm64') supportedBackends.push('metal_possible');
  if (hasOllama) supportedBackends.push('ollama_cli');
  if (hasLlamaServer) supportedBackends.push('llama_cpp_cli');
  if (hasMagpie) supportedBackends.push('magpie_cli');

  const profile: HardwareProfile = {
    source: 'server_host',
    platform: os.platform(),
    arch: os.arch(),
    cpuModel: cpus[0]?.model || 'Unknown CPU',
    cpuCores: cpus.length || 1,
    totalRamGb,
    freeRamGb,
    diskFreeGb,
    supportedBackends,
    recommendedMaxConcurrentLargeModels: 1,
    capturedAt: Date.now(),
  };
  profile.recommendedMaxConcurrentLargeModels = planSafeLocalConcurrency(profile);
  return profile;
}

const DEFAULT_RUNTIME_URLS: Record<LocalRuntimeId, string> = {
  magpie: MAGPIE_DEFAULT_LOCAL_URL,
  ollama: 'http://127.0.0.1:11434',
  lm_studio: 'http://127.0.0.1:1234',
  llamacpp: 'http://127.0.0.1:8080',
  openai_compat_local: 'http://127.0.0.1:8000',
  freellmapi: 'http://127.0.0.1:31415',
};

/**
 * Genuine local runtime probe (Ollama /api/tags, Magpie /api/hello + /v1/models,
 * LM Studio / llama.cpp / OpenAI-compat /v1/models).
 * Routes EVERY outbound call strictly through `secureOutboundFetch` (never raw `fetch`).
 * NEVER fakes reachable when offline.
 */
export async function probeLocalRuntime(params: {
  runtime: LocalRuntimeId;
  baseUrl?: string;
  gatewayToken?: string;
  allowLocal?: boolean;
  allowAuthorizedLan?: boolean;
  localAllowlist?: string[];
  fetchImpl?: typeof fetch;
}): Promise<LocalRuntimeProbeResult> {
  const startedAt = Date.now();
  const targetUrl = (params.baseUrl || DEFAULT_RUNTIME_URLS[params.runtime]).trim();
  const check = validateGatewayUrl(targetUrl, { allowAuthorizedLan: params.allowAuthorizedLan });
  if (!check.ok || !check.normalized) {
    return {
      ok: false,
      runtime: params.runtime,
      endpoint: targetUrl,
      reachable: false,
      models: [],
      latencyMs: 0,
      error: check.error,
      checkedAt: Date.now(),
    };
  }
  const base = check.normalized.replace(/\/v1$/, '');
  const f = params.fetchImpl;
  const allowLocal = params.allowLocal ?? Boolean(f);
  const allowPrivateLan = Boolean(params.allowAuthorizedLan);
  const localAllowlist = params.localAllowlist ?? [];
  const hasCredentials = Boolean(params.gatewayToken?.trim());

  const secureFetchForMagpie =
    f ||
    makeSecureFetchAdapter({
      allowLocal,
      allowPrivateLan,
      localAllowlist,
      hasCredentials,
      timeoutMs: 8000,
    });

  if (params.runtime === 'magpie') {
    const hello = await probeMagpieHello(base, {
      gatewayToken: params.gatewayToken,
      allowAuthorizedLan: allowPrivateLan,
      fetchImpl: secureFetchForMagpie,
    });
    if (!hello.ok) {
      return {
        ok: false,
        runtime: 'magpie',
        endpoint: base,
        reachable: false,
        models: [],
        latencyMs: hello.latencyMs,
        error: hello.error,
        checkedAt: Date.now(),
      };
    }
    const disc = await discoverMagpieModels(base, {
      gatewayToken: params.gatewayToken,
      allowAuthorizedLan: allowPrivateLan,
      fetchImpl: secureFetchForMagpie,
    });
    return {
      ok: true,
      runtime: 'magpie',
      endpoint: base,
      reachable: true,
      version: hello.version,
      models: disc.models.map((m) => ({
        id: m.id,
        displayName: m.displayName,
        contextWindow: m.contextWindow,
        family: m.modelFamily,
      })),
      latencyMs: Date.now() - startedAt,
      error: disc.ok ? undefined : disc.error,
      checkedAt: Date.now(),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (params.gatewayToken?.trim()) headers.Authorization = `Bearer ${params.gatewayToken.trim()}`;

    if (params.runtime === 'ollama') {
      const res = await secureOutboundFetch(
        `${base}/api/tags`,
        { method: 'GET', headers, signal: controller.signal },
        {
          allowLocal,
          allowPrivateLan,
          localAllowlist,
          allowRedirects: false,
          hasCredentials,
          fetchImpl: f,
        }
      );
      if (!res.ok) {
        return {
          ok: false,
          runtime: 'ollama',
          endpoint: base,
          reachable: false,
          models: [],
          latencyMs: Date.now() - startedAt,
          error: `Ollama answered HTTP ${res.status}.`,
          checkedAt: Date.now(),
        };
      }
      const parsed = await readResponseJsonWithLimit<{
        models?: Array<{ name?: string; model?: string; size?: number; details?: { quantization_level?: string; family?: string } }>;
      }>(res, 256_000);
      const data = parsed.ok && parsed.data ? parsed.data : {};
      const models = (data.models || []).map((m) => ({
        id: String(m.name || m.model || ''),
        displayName: String(m.name || m.model || ''),
        sizeBytes: typeof m.size === 'number' ? m.size : undefined,
        quantization: m.details?.quantization_level,
        family: m.details?.family,
      })).filter((m) => m.id);
      return {
        ok: true,
        runtime: 'ollama',
        endpoint: base,
        reachable: true,
        models,
        latencyMs: Date.now() - startedAt,
        checkedAt: Date.now(),
      };
    }

    // LM Studio / llama.cpp / FreeLLMAPI / generic OpenAI-compatible local gateway
    const res = await secureOutboundFetch(
      `${base}/v1/models`,
      { method: 'GET', headers, signal: controller.signal },
      {
        allowLocal,
        allowPrivateLan,
        localAllowlist,
        allowRedirects: false,
        hasCredentials,
        fetchImpl: f,
      }
    );
    if (!res.ok) {
      return {
        ok: false,
        runtime: params.runtime,
        endpoint: base,
        reachable: false,
        models: [],
        latencyMs: Date.now() - startedAt,
        error: `${params.runtime} answered HTTP ${res.status} on /v1/models.`,
        checkedAt: Date.now(),
      };
    }
    const parsed = await readResponseJsonWithLimit<{ data?: Array<{ id?: string; owned_by?: string }> }>(
      res,
      512_000
    );
    const data = parsed.ok && parsed.data ? parsed.data : {};
    const models = (data.data || [])
      .filter((m) => typeof m.id === 'string' && m.id.trim())
      .map((m) => ({
        id: String(m.id).trim(),
        displayName: String(m.id).trim(),
        family: m.owned_by ? String(m.owned_by) : undefined,
      }));
    return {
      ok: true,
      runtime: params.runtime,
      endpoint: base,
      reachable: true,
      models,
      latencyMs: Date.now() - startedAt,
      checkedAt: Date.now(),
    };
  } catch (err) {
    return {
      ok: false,
      runtime: params.runtime,
      endpoint: base,
      reachable: false,
      models: [],
      latencyMs: Date.now() - startedAt,
      error: `${params.runtime} is not reachable at ${base}: ${redactErrorMessage(err instanceof Error ? err.message : String(err), params.gatewayToken)}`,
      checkedAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createLocalAiRouter(routerOptions?: LocalAiRouterOptions): Router {
  const router = Router();
  const authOpts: VerifyCallerAuthOptions = {
    env: routerOptions?.env,
    jwks: routerOptions?.jwks,
    nowSec: routerOptions?.nowSec,
  };

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, private');
    next();
  });

  // Real server-host hardware inspection (CPU, RAM, disk, installed local runtime CLIs).
  // Restricted strictly to verified server administrators; user Windows hardware is inspected
  // locally via the authenticated Companion Bridge (GET /resources on 127.0.0.1).
  router.get('/hardware', async (req: Request, res: Response) => {
    const admin = await requireAdminCaller(req, res, {
      ...authOpts,
      featureLabel: 'detailed server-host hardware inspection',
    });
    if (!admin) return;
    try {
      const hardware = await detectHostHardwareProfile();
      res.json({ ok: true, source: 'server_host', hardware });
    } catch {
      res.status(500).json({ ok: false, error: 'Failed to inspect hardware.' });
    }
  });

  // Dedicated Magpie connection & model discovery probe (GET /api/hello + GET /v1/models + optional quotas)
  router.post('/magpie/probe', async (req: Request, res: Response) => {
    try {
      const rawBody = req.body;
      if (rawBody !== undefined && (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody))) {
        res.status(400).json({ ok: false, error: 'Request body must be a JSON object.' });
        return;
      }
      const body = (rawBody || {}) as Record<string, unknown>;
      if (body.baseUrl !== undefined && typeof body.baseUrl !== 'string') {
        res.status(400).json({ ok: false, error: 'baseUrl must be a string.' });
        return;
      }
      if (body.discover !== undefined && typeof body.discover !== 'boolean') {
        res.status(400).json({ ok: false, error: 'discover must be a boolean.' });
        return;
      }
      if (body.includeQuotas !== undefined && typeof body.includeQuotas !== 'boolean') {
        res.status(400).json({ ok: false, error: 'includeQuotas must be a boolean.' });
        return;
      }
      if (body.allowAuthorizedLan !== undefined && typeof body.allowAuthorizedLan !== 'boolean') {
        res.status(400).json({ ok: false, error: 'allowAuthorizedLan must be a boolean.' });
        return;
      }

      const token =
        typeof req.headers['x-gateway-token'] === 'string'
          ? req.headers['x-gateway-token'].trim()
          : undefined;
      const baseUrl = String(body.baseUrl || MAGPIE_DEFAULT_LOCAL_URL).trim();
      const env = routerOptions?.env ?? process.env;
      const allowlist = getLocalDestinationAllowlist(env);
      const priv = classifyServerTargetPrivilege(baseUrl, allowlist);
      const selfHosted = isSelfHostedEnabled(env);

      let allowLocal = false;
      let allowPrivateLan = false;
      let effectiveAllowlist: string[] = [];

      if (priv.needsPrivilegedLocalAccess || body.allowAuthorizedLan) {
        const admin = await requireAdminCaller(req, res, {
          ...authOpts,
          featureLabel: 'local/private Magpie gateway probing',
        });
        if (!admin) return;

        if (!selfHosted && !priv.isAllowlisted) {
          res.status(403).json({
            ok: false,
            error: 'Local/private probing is disabled unless SELF_HOSTED=true or the exact origin is in LOCAL_DESTINATION_ALLOWLIST.',
          });
          return;
        }
        allowLocal = selfHosted || priv.isAllowlisted;
        allowPrivateLan = Boolean(body.allowAuthorizedLan && (selfHosted || priv.isAllowlisted));
        effectiveAllowlist = priv.isAllowlisted ? allowlist : [];
      }

      const secureFetch = makeSecureFetchAdapter({
        allowLocal,
        allowPrivateLan,
        localAllowlist: effectiveAllowlist,
        hasCredentials: Boolean(token),
        timeoutMs: 8000,
      });

      const hello = await probeMagpieHello(baseUrl, {
        gatewayToken: token,
        allowAuthorizedLan: allowPrivateLan,
        fetchImpl: secureFetch,
      });
      if (!hello.ok || !body.discover) {
        res.json({ ok: hello.ok, hello });
        return;
      }

      const [discovery, quotas] = await Promise.all([
        discoverMagpieModels(hello.endpoint, {
          gatewayToken: token,
          allowAuthorizedLan: allowPrivateLan,
          fetchImpl: secureFetch,
        }),
        body.includeQuotas
          ? fetchMagpieQuotas(hello.endpoint, {
              gatewayToken: token,
              allowAuthorizedLan: allowPrivateLan,
              fetchImpl: secureFetch,
            })
          : Promise.resolve(undefined),
      ]);
      res.json({ ok: hello.ok && discovery.ok, hello, discovery, quotas });
    } catch {
      res.status(500).json({ ok: false, error: 'Failed to probe Magpie gateway.' });
    }
  });

  // Probe any supported local runtime honestly (no fake connected states)
  router.post('/runtime/probe', async (req: Request, res: Response) => {
    try {
      const rawBody = req.body;
      if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        res.status(400).json({ ok: false, error: 'Request body must be a JSON object.' });
        return;
      }
      const body = rawBody as Record<string, unknown>;
      const allowed: LocalRuntimeId[] = ['magpie', 'ollama', 'lm_studio', 'llamacpp', 'openai_compat_local', 'freellmapi'];
      if (typeof body.runtime !== 'string' || !allowed.includes(body.runtime as LocalRuntimeId)) {
        res.status(400).json({ ok: false, error: 'Unsupported local runtime identifier.' });
        return;
      }
      if (body.baseUrl !== undefined && typeof body.baseUrl !== 'string') {
        res.status(400).json({ ok: false, error: 'baseUrl must be a string.' });
        return;
      }
      if (body.allowAuthorizedLan !== undefined && typeof body.allowAuthorizedLan !== 'boolean') {
        res.status(400).json({ ok: false, error: 'allowAuthorizedLan must be a boolean.' });
        return;
      }
      const runtime = body.runtime as LocalRuntimeId;
      const targetUrl = String(body.baseUrl || DEFAULT_RUNTIME_URLS[runtime]).trim();
      const env = routerOptions?.env ?? process.env;
      const allowlist = getLocalDestinationAllowlist(env);
      const priv = classifyServerTargetPrivilege(targetUrl, allowlist);
      const selfHosted = isSelfHostedEnabled(env);

      let allowLocal = false;
      let allowPrivateLan = false;
      let effectiveAllowlist: string[] = [];

      if (priv.needsPrivilegedLocalAccess || body.allowAuthorizedLan) {
        const admin = await requireAdminCaller(req, res, {
          ...authOpts,
          featureLabel: 'local/private runtime probing',
        });
        if (!admin) return;
        if (!selfHosted && !priv.isAllowlisted) {
          res.status(403).json({
            ok: false,
            error: 'Local/private probing is disabled unless SELF_HOSTED=true or the exact origin is in LOCAL_DESTINATION_ALLOWLIST.',
          });
          return;
        }
        allowLocal = selfHosted || priv.isAllowlisted;
        allowPrivateLan = Boolean(body.allowAuthorizedLan && (selfHosted || priv.isAllowlisted));
        effectiveAllowlist = priv.isAllowlisted ? allowlist : [];
      }

      const token =
        typeof req.headers['x-gateway-token'] === 'string'
          ? req.headers['x-gateway-token'].trim()
          : undefined;
      const probe = await probeLocalRuntime({
        runtime,
        baseUrl: targetUrl,
        gatewayToken: token,
        allowLocal,
        allowAuthorizedLan: allowPrivateLan,
        localAllowlist: effectiveAllowlist,
      });
      res.json(probe);
    } catch {
      res.status(500).json({ ok: false, error: 'Failed to probe local runtime.' });
    }
  });

  // Optional live Hugging Face open-source model search (real API — honest error if unreachable)
  router.get('/huggingface/search', async (req: Request, res: Response) => {
    const q = String(req.query.q || 'gguf').trim().slice(0, 80);
    const limit = Math.min(12, Math.max(1, Number(req.query.limit || 6) || 6));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const url = `https://huggingface.co/api/models?search=${encodeURIComponent(q)}&limit=${limit}&sort=downloads&direction=-1`;
      const upstream = await secureOutboundFetch(
        url,
        { method: 'GET', headers: { Accept: 'application/json' }, signal: controller.signal },
        { allowLocal: false, allowRedirects: true, maxRedirects: 3 }
      );
      if (!upstream.ok) {
        res.status(upstream.status).json({
          ok: false,
          query: q,
          models: [],
          error: `Hugging Face Hub returned HTTP ${upstream.status}.`,
        });
        return;
      }
      const parsed = await readResponseJsonWithLimit<
        Array<{
          id?: string;
          downloads?: number;
          likes?: number;
          pipeline_tag?: string;
          tags?: string[];
        }>
      >(upstream, 512_000);
      const rows = parsed.ok && Array.isArray(parsed.data) ? parsed.data : [];
      const models = rows.map((r) => {
        const tags = Array.isArray(r.tags) ? r.tags : [];
        const licTag = tags.find((t) => t.startsWith('license:'));
        return {
          id: String(r.id || ''),
          downloads: Number(r.downloads || 0),
          likes: Number(r.likes || 0),
          pipelineTag: r.pipeline_tag || 'text-generation',
          licenseId: licTag ? licTag.replace(/^license:/, '') : 'Check model card',
          commercialVerified: false,
          url: `https://huggingface.co/${encodeURI(String(r.id || ''))}`,
        };
      }).filter((m) => m.id);
      res.json({ ok: true, query: q, models, checkedAt: Date.now() });
    } catch (err) {
      res.status(502).json({
        ok: false,
        query: q,
        models: [],
        error: `Could not reach Hugging Face Hub: ${redactErrorMessage(err instanceof Error ? err.message : String(err))}`,
      });
    } finally {
      clearTimeout(timer);
    }
  });

  // Minimal inference test with timeout (strictly blocks paid models unless explicitly authorized)
  router.post('/runtime/inference-test', async (req: Request, res: Response) => {
    try {
      const rawBody = req.body;
      if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        res.status(400).json({ ok: false, error: 'Request body must be a JSON object.' });
        return;
      }
      const body = rawBody as Record<string, unknown>;
      if (typeof body.baseUrl !== 'string' || typeof body.model !== 'string') {
        res.status(400).json({ ok: false, error: 'baseUrl and model must be strings.' });
        return;
      }
      if (body.allowAuthorizedLan !== undefined && typeof body.allowAuthorizedLan !== 'boolean') {
        res.status(400).json({ ok: false, error: 'allowAuthorizedLan must be a boolean.' });
        return;
      }
      const token =
        typeof req.headers['x-gateway-token'] === 'string'
          ? req.headers['x-gateway-token'].trim()
          : undefined;
      const baseUrl = body.baseUrl.trim();
      const model = body.model.trim();
      if (!model) {
        res.status(400).json({ ok: false, error: 'Model ID is required for inference testing.' });
        return;
      }
      const env = routerOptions?.env ?? process.env;
      const allowlist = getLocalDestinationAllowlist(env);
      const priv = classifyServerTargetPrivilege(baseUrl, allowlist);
      const selfHosted = isSelfHostedEnabled(env);

      let allowLocal = false;
      let allowPrivateLan = false;
      let effectiveAllowlist: string[] = [];

      if (priv.needsPrivilegedLocalAccess || body.allowAuthorizedLan) {
        const admin = await requireAdminCaller(req, res, {
          ...authOpts,
          featureLabel: 'local/private inference testing',
        });
        if (!admin) return;
        if (!selfHosted && !priv.isAllowlisted) {
          res.status(403).json({
            ok: false,
            error: 'Local/private inference testing is disabled unless SELF_HOSTED=true or the exact origin is in LOCAL_DESTINATION_ALLOWLIST.',
          });
          return;
        }
        allowLocal = selfHosted || priv.isAllowlisted;
        allowPrivateLan = Boolean(body.allowAuthorizedLan && (selfHosted || priv.isAllowlisted));
        effectiveAllowlist = priv.isAllowlisted ? allowlist : [];
      }

      const check = validateGatewayUrl(baseUrl, { allowAuthorizedLan: allowPrivateLan });
      if (!check.ok || !check.normalized) {
        res.status(400).json({ ok: false, error: check.error });
        return;
      }
      let host = '';
      try {
        host = new URL(check.normalized).hostname.toLowerCase();
      } catch {
        host = '';
      }
      const isKnownPaidHost =
        /(^|\.)(api\.openai\.com|api\.anthropic\.com|api\.x\.ai)$/.test(host);
      const looksPaidRemote =
        body.pricingCategory === 'paid_disabled' ||
        (!check.isLoopback &&
          (isKnownPaidHost ||
            /(^|\/)(openai|anthropic|claude|gpt-[345]|o[134](?=$|[^a-z0-9])|grok|bedrock|vertex)/i.test(model)));
      if (looksPaidRemote && !body.explicitPaidAuthorization) {
        res.status(403).json({
          ok: false,
          freeOnlyBlocked: true,
          model,
          error: 'Blocked by Free-Only policy: paid remote model requires explicit user authorization.',
        });
        return;
      }

      const startedAt = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        const endpoint = check.normalized.endsWith('/v1')
          ? `${check.normalized}/chat/completions`
          : `${check.normalized}/v1/chat/completions`;
        const upstream = await secureOutboundFetch(
          endpoint,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model,
              messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
              max_tokens: 16,
              stream: false,
            }),
            signal: controller.signal,
          },
          {
            allowLocal,
            allowPrivateLan,
            localAllowlist: effectiveAllowlist,
            allowRedirects: false,
            hasCredentials: Boolean(token),
          }
        );
        if (!upstream.ok) {
          res.status(upstream.status).json({
            ok: false,
            model,
            latencyMs: Date.now() - startedAt,
            error: `Inference test returned HTTP ${upstream.status}.`,
          });
          return;
        }
        const parsed = await readResponseJsonWithLimit<{
          model?: string;
          choices?: Array<{ message?: { content?: string } }>;
        }>(upstream, 128_000);
        const data = parsed.ok && parsed.data ? parsed.data : {};
        res.json({
          ok: true,
          model,
          servedByModel: data.model || model,
          replyPreview: String(data.choices?.[0]?.message?.content || '').slice(0, 80),
          latencyMs: Date.now() - startedAt,
          checkedAt: Date.now(),
        });
      } catch (err) {
        res.status(502).json({
          ok: false,
          model,
          latencyMs: Date.now() - startedAt,
          error: `Inference test failed: ${redactErrorMessage(err instanceof Error ? err.message : String(err), token)}`,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch {
      res.status(500).json({ ok: false, error: 'Failed to execute inference test.' });
    }
  });

  return router;
}
