import 'dotenv/config';
import express, { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { LLMStreamRequest } from './src/shared/types.js';
import {
  DEFAULT_GEMINI_MODELS,
  extractGeminiApiKeyHeader,
  fetchGeminiModelsForKey,
  GEMINI_BYOK_REQUIRED_CODE,
  GEMINI_BYOK_REQUIRED_MESSAGE,
  testGeminiConnection,
} from './server/providers/gemini.js';
import { routeLLMStream } from './server/providers/router.js';
import {
  buildAuthHeaders,
  diagnoseProviderError,
  isLoopbackUrl,
  normalizeProviderUrl,
  sanitizeApiKey,
} from './src/lib/urlUtils.js';
import {
  fetchWithSafeRedirects,
  redactErrorMessage,
  validateEndpointUrl,
} from './server/providers/utils.js';
import { safeReadJson } from './src/lib/security.js';
import { parseModelCatalogWithMeta } from './src/lib/toolFallback.js';
import { generateCompanionBridgeScript } from './server/companionTemplate.js';
import {
  buildKeyDiagnostic,
  buildRouterProxyUpstreamHeaders,
  checkFreeOnlyProxyBlock,
  extractSingleProviderKeyHeader,
  FORWARDED_RATE_HEADERS,
  validateRouterProxyTarget,
} from './server/routerProxy.js';
import { getRouterPreset } from './src/lib/routerProviders.js';
import { createVaultRouter } from './server/vaultRoutes.js';
import { createIntegrationsRouter } from './server/integrationsRoutes.js';
import { createLocalAiRouter } from './server/localAiRoutes.js';
import { createDesktopRouter } from './server/desktopRoutes.js';
import {
  isSelfHostedEnabled,
  parseTrustProxySetting,
  requireAdminCaller,
  resolveFreeLlmApiEnv,
} from './server/security/adminAuth.js';
import {
  assertServerKeyDestination,
  secureOutboundFetch,
} from './server/security/outboundFetch.js';
import {
  buildProductionCspHeader,
  generateCspNonce,
  injectScriptNonceIntoHtml,
} from './server/security/csp.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', parseTrustProxySetting());

// Production HTTP security headers with per-request cryptographic CSP nonce (NO 'unsafe-inline' in script-src)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  if (process.env.NODE_ENV === 'production') {
    const nonce = generateCspNonce();
    res.locals.cspNonce = nonce;
    res.setHeader('Content-Security-Policy', buildProductionCspHeader(nonce));
  }
  next();
});

// Bounded in-memory rate limiter (prevents unbounded memory growth and DoS)
const RATE_LIMIT_MAX_BUCKETS = 2000;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function createRateLimiter(maxPerWindow: number, windowMs: number) {
  return (req: Request, res: Response, next: express.NextFunction) => {
    const now = Date.now();
    // Periodically evict expired entries when map grows
    if (rateBuckets.size > RATE_LIMIT_MAX_BUCKETS / 2) {
      for (const [k, v] of rateBuckets) {
        if (v.resetAt <= now) rateBuckets.delete(k);
      }
      if (rateBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
        const oldestKey = rateBuckets.keys().next().value;
        if (oldestKey) rateBuckets.delete(oldestKey);
      }
    }
    const key = `${req.ip || 'unknown'}:${req.path}`;
    const existing = rateBuckets.get(key);
    if (!existing || existing.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    existing.count += 1;
    if (existing.count > maxPerWindow) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Rate limit exceeded. Retry in ${retryAfterSec}s.`,
      });
      return;
    }
    next();
  };
}

const lightJson = express.json({ limit: '256kb' });
const streamJson = express.json({ limit: '12mb' });
app.use('/api/llm/stream', createRateLimiter(90, 60_000), streamJson);
app.use('/api/router/proxy', createRateLimiter(120, 60_000), streamJson);
app.use('/api/llm/models', createRateLimiter(60, 60_000), lightJson);
app.use('/api/llm/test', createRateLimiter(60, 60_000), lightJson);
app.use('/api/github/import', createRateLimiter(20, 60_000), lightJson);
app.use('/api/webfetch', createRateLimiter(30, 60_000), lightJson);
app.use('/api/mcp/inspect', createRateLimiter(30, 60_000), lightJson);
app.use('/api/mcp/call', createRateLimiter(30, 60_000), lightJson);
app.use('/api/vault', createRateLimiter(60, 60_000), lightJson, createVaultRouter());
app.use('/api/integrations', createRateLimiter(45, 60_000), lightJson, createIntegrationsRouter());
app.use('/api/local-ai', createRateLimiter(60, 60_000), lightJson, createLocalAiRouter());
app.use('/api/desktop', createRateLimiter(60, 60_000), lightJson, createDesktopRouter());
app.use(lightJson);

// Health & server-configured provider availability (booleans only, never keys or private internal URLs!)
// Gemini NEVER uses a shared server/owner API key — every visitor brings their own Free Tier key.
app.get('/api/health', (_req: Request, res: Response) => {
  const anthropicReady = Boolean(process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.trim());
  const openaiReady = Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim());
  const freeEnv = resolveFreeLlmApiEnv();
  const freellmapiReady = Boolean(freeEnv.apiKey);

  res.json({
    ok: true,
    selfHosted: isSelfHostedEnabled(),
    providers: {
      gemini: { configured: false, byokRequired: true, models: DEFAULT_GEMINI_MODELS },
      claude: {
        configured: anthropicReady,
        baseUrl: 'https://api.anthropic.com',
      },
      openai: {
        configured: openaiReady,
        baseUrl: 'https://api.openai.com/v1',
      },
      freellmapi: {
        configured: freellmapiReady,
        baseUrl: 'http://127.0.0.1:31415',
      },
      ollama: {
        configured: false,
        baseUrl: 'http://127.0.0.1:11434/v1',
      },
    },
  });
});

// Unified SSE streaming LLM endpoint across Gemini, Claude, GPT/OpenAI-compatible, FreeLLMAPI, Ollama
app.post('/api/llm/stream', async (req: Request, res: Response) => {
  const body = req.body as Partial<LLMStreamRequest> | undefined;
  if (!body || !body.provider || !body.model || !Array.isArray(body.messages)) {
    res.status(400).json({ error: 'Invalid request body. Requires provider, model, and messages array.' });
    return;
  }

  const isGeminiReq = body.provider === 'gemini' || body.protocol === 'gemini-interactions';
  const headerGeminiKey = extractGeminiApiKeyHeader(req.headers['x-gemini-api-key']);
  if (isGeminiReq && !headerGeminiKey) {
    res.status(401).json({
      code: GEMINI_BYOK_REQUIRED_CODE,
      error: GEMINI_BYOK_REQUIRED_MESSAGE,
    });
    return;
  }

  // Determine if this request would consume a server-managed env key (no caller BYOK key)
  const callerApiKey = sanitizeApiKey(body.apiKey || '');
  const freeEnv = resolveFreeLlmApiEnv();
  const serverEnvKeyForProvider =
    body.provider === 'freellmapi'
      ? freeEnv.apiKey
      : body.provider === 'claude'
      ? sanitizeApiKey(process.env.ANTHROPIC_API_KEY || '')
      : body.provider === 'openai'
      ? sanitizeApiKey(process.env.OPENAI_API_KEY || '')
      : '';
  const needsServerEnvKey = !isGeminiReq && !callerApiKey && Boolean(serverEnvKeyForProvider);

  let allowServerEnvKey = false;
  if (needsServerEnvKey) {
    const admin = await requireAdminCaller(req, res, {
      featureLabel: `server-managed ${body.provider} API key`,
    });
    if (!admin) return;
    const targetBase = normalizeProviderUrl(
      body.baseUrl ||
        (body.provider === 'freellmapi'
          ? freeEnv.baseUrl || 'http://127.0.0.1:31415/v1'
          : body.provider === 'claude'
          ? process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'
          : process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'),
      body.protocol === 'anthropic' ? 'anthropic' : 'openai',
      body.provider
    );
    try {
      assertServerKeyDestination(body.provider, targetBase);
    } catch (destErr) {
      res.status(403).json({
        error: redactErrorMessage(destErr instanceof Error ? destErr.message : 'Unapproved destination for server API key.'),
      });
      return;
    }
    allowServerEnvKey = true;
  }

  // Build request strictly scoped to this caller's key (never read/log/echo shared owner key)
  const effectiveReq: LLMStreamRequest = isGeminiReq
    ? { ...(body as LLMStreamRequest), apiKey: headerGeminiKey }
    : (body as LLMStreamRequest);

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  const emit = (event: unknown) => {
    if (res.writableEnded || abortController.signal.aborted) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  try {
    await routeLLMStream(effectiveReq, emit, abortController.signal, {
      allowServerEnvKey,
      allowLocal: isSelfHostedEnabled(),
    });
  } catch (err) {
    const eObj = err as { status?: number; hint?: string; retryAfter?: string };
    const message = err instanceof Error ? err.message : String(err);
    emit({
      type: 'error',
      status: typeof eObj?.status === 'number' ? eObj.status : undefined,
      hint: eObj?.hint,
      retryAfter: eObj?.retryAfter,
      message: redactErrorMessage(message, isGeminiReq ? headerGeminiKey : body.apiKey),
    });
  } finally {
    if (!res.writableEnded) {
      res.write('data: [DONE]\n\n');
      res.end();
    }
  }
});

// Fetch model catalog via GET /v1/models
app.post('/api/llm/models', async (req: Request, res: Response) => {
  const { provider, protocol, baseUrl, apiKey } = (req.body || {}) as {
    provider?: string;
    protocol?: 'openai' | 'anthropic' | 'gemini-interactions';
    baseUrl?: string;
    apiKey?: string;
  };

  if (provider === 'gemini' || protocol === 'gemini-interactions') {
    const headerGeminiKey = extractGeminiApiKeyHeader(req.headers['x-gemini-api-key']);
    if (!headerGeminiKey) {
      res.status(401).json({
        code: GEMINI_BYOK_REQUIRED_CODE,
        error: GEMINI_BYOK_REQUIRED_MESSAGE,
      });
      return;
    }
    try {
      const models = await fetchGeminiModelsForKey(headerGeminiKey);
      res.json({ models, configured: true });
    } catch (err) {
      const status = (err as { status?: number }).status || 401;
      res.status(status).json({
        error: redactErrorMessage(err instanceof Error ? err.message : String(err), headerGeminiKey),
      });
    }
    return;
  }

  const freeEnv = resolveFreeLlmApiEnv();
  const rawBase =
    baseUrl ||
    (provider === 'freellmapi'
      ? freeEnv.baseUrl || 'http://127.0.0.1:31415'
      : provider === 'ollama'
      ? 'http://127.0.0.1:11434/v1'
      : provider === 'claude'
      ? 'https://api.anthropic.com'
      : 'https://api.openai.com/v1');

  const normalized = normalizeProviderUrl(rawBase, 'openai', provider as 'openai' | 'claude' | 'freellmapi' | 'ollama');
  const allowLocal = isSelfHostedEnabled();
  try {
    validateEndpointUrl(normalized, { allowLocal });
  } catch (err) {
    res.status(400).json({ error: redactErrorMessage(err instanceof Error ? err.message : 'Invalid URL') });
    return;
  }

  const callerKey = sanitizeApiKey(apiKey || '');
  const envKeyForProvider = sanitizeApiKey(
    (provider === 'freellmapi'
      ? freeEnv.apiKey
      : provider === 'claude'
      ? process.env.ANTHROPIC_API_KEY
      : provider === 'openai'
      ? process.env.OPENAI_API_KEY
      : '') || ''
  );

  let effectiveKey = callerKey;
  if (!callerKey && envKeyForProvider) {
    // Only authorized admins may use server-managed API keys, and ONLY to pinned trusted origins.
    const admin = await requireAdminCaller(req, res, {
      featureLabel: `server-managed ${provider} API key`,
    });
    if (!admin) return;
    try {
      assertServerKeyDestination(String(provider || ''), normalized);
    } catch (destErr) {
      res.status(403).json({
        error: redactErrorMessage(destErr instanceof Error ? destErr.message : 'Unapproved destination for server API key.'),
      });
      return;
    }
    effectiveKey = envKeyForProvider;
  }

  const headers = buildAuthHeaders(
    (provider as 'openai' | 'claude' | 'freellmapi' | 'ollama') || 'openai',
    protocol === 'anthropic' ? 'anthropic' : 'openai',
    effectiveKey
  );
  delete headers['Content-Type'];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const upstream = await secureOutboundFetch(
      `${normalized}/models`,
      {
        method: 'GET',
        headers,
        signal: controller.signal,
      },
      {
        allowLocal,
        allowRedirects: false,
        hasCredentials: Boolean(effectiveKey),
      }
    );

    if (!upstream.ok) {
      const txt = await upstream.text().catch(() => '');
      const diag = diagnoseProviderError({
        provider: (provider as 'openai' | 'claude' | 'freellmapi' | 'ollama') || 'freellmapi',
        protocol: protocol || 'openai',
        transport: 'proxy',
        baseUrl: normalized,
        status: upstream.status,
        message: redactErrorMessage(txt.slice(0, 250) || upstream.statusText, effectiveKey),
      });
      res.status(upstream.status).json({ error: diag, hint: diag });
      return;
    }

    const parsed = await safeReadJson(upstream);
    if (!parsed.ok || !parsed.data) {
      res.status(502).json({
        error: parsed.parseError || 'Upstream returned an invalid model catalog.',
      });
      return;
    }
    const { models, catalog } = parseModelCatalogWithMeta(parsed.data, provider === 'freellmapi');
    res.json({ models, catalog });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const diag = diagnoseProviderError({
      provider: (provider as 'openai' | 'claude' | 'freellmapi' | 'ollama') || 'freellmapi',
      protocol: protocol || 'openai',
      transport: 'proxy',
      baseUrl: normalized,
      message: redactErrorMessage(msg, effectiveKey),
    });
    res.status(502).json({
      error: diag,
      hint: diag,
      isLocalhostUnreachable: isLoopbackUrl(normalized),
    });
  } finally {
    clearTimeout(timer);
  }
});

// Health / Latency test endpoint
app.post('/api/llm/test', async (req: Request, res: Response) => {
  const { provider, protocol, baseUrl, apiKey } = (req.body || {}) as {
    provider?: string;
    protocol?: 'openai' | 'anthropic' | 'gemini-interactions';
    baseUrl?: string;
    apiKey?: string;
  };
  const start = Date.now();

  if (provider === 'gemini' || protocol === 'gemini-interactions') {
    const headerGeminiKey = extractGeminiApiKeyHeader(req.headers['x-gemini-api-key']);
    if (!headerGeminiKey) {
      res.status(401).json({
        ok: false,
        code: GEMINI_BYOK_REQUIRED_CODE,
        error: GEMINI_BYOK_REQUIRED_MESSAGE,
      });
      return;
    }
    const result = await testGeminiConnection(headerGeminiKey);
    res.status(result.ok ? 200 : result.status || 401).json(result);
    return;
  }

  const normalized = normalizeProviderUrl(
    baseUrl || (provider === 'ollama' ? 'http://127.0.0.1:11434/v1' : 'http://127.0.0.1:31415'),
    'openai',
    provider as 'openai' | 'claude' | 'freellmapi' | 'ollama'
  );
  const allowLocal = isSelfHostedEnabled();
  try {
    validateEndpointUrl(normalized, { allowLocal });
  } catch (err) {
    res.status(400).json({ ok: false, error: redactErrorMessage(err instanceof Error ? err.message : 'Invalid URL') });
    return;
  }

  const effectiveKey = sanitizeApiKey(apiKey);
  const headers = buildAuthHeaders(
    (provider as 'openai' | 'claude' | 'freellmapi' | 'ollama') || 'openai',
    protocol === 'anthropic' ? 'anthropic' : 'openai',
    effectiveKey
  );
  delete headers['Content-Type'];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const upstream = await secureOutboundFetch(
      `${normalized}/models`,
      {
        method: 'GET',
        headers,
        signal: controller.signal,
      },
      {
        allowLocal,
        allowRedirects: false,
        hasCredentials: Boolean(effectiveKey),
      }
    );
    const latencyMs = Date.now() - start;

    if (!upstream.ok) {
      const txt = await upstream.text().catch(() => '');
      const diag = diagnoseProviderError({
        provider: (provider as 'openai' | 'claude' | 'freellmapi' | 'ollama') || 'freellmapi',
        protocol: protocol || 'openai',
        transport: 'proxy',
        baseUrl: normalized,
        status: upstream.status,
        message: redactErrorMessage(txt.slice(0, 250) || upstream.statusText, effectiveKey),
      });
      res.status(200).json({
        ok: false,
        status: upstream.status,
        latencyMs,
        error: diag,
        hint: diag,
      });
      return;
    }

    const parsed = await safeReadJson<{ data?: unknown[]; models?: unknown[] }>(upstream);
    const data = parsed.data || {};
    const count = Array.isArray(data.data)
      ? data.data.length
      : Array.isArray(data.models)
      ? data.models.length
      : 0;
    res.json({ ok: true, status: upstream.status, latencyMs, modelCount: count });
  } catch (err) {
    const diag = diagnoseProviderError({
      provider: (provider as 'openai' | 'claude' | 'freellmapi' | 'ollama') || 'freellmapi',
      protocol: protocol || 'openai',
      transport: 'proxy',
      baseUrl: normalized,
      message: redactErrorMessage(err instanceof Error ? err.message : String(err), effectiveKey),
    });
    res.status(200).json({
      ok: false,
      latencyMs: Date.now() - start,
      error: diag,
      hint: diag,
      isLocalhostUnreachable: isLoopbackUrl(normalized),
    });
  } finally {
    clearTimeout(timer);
  }
});

// CORS-safe, SSRF-safe Multi-Provider AI Router proxy (strict built-in HTTPS allowlist ONLY).
// Sends strictly the single active key from x-provider-api-key (never pools, never logs/echoes).
app.post('/api/router/proxy', async (req: Request, res: Response) => {
  const input = (req.body || {}) as {
    providerId?: string;
    accountId?: string;
    path?: string;
    method?: string;
    body?: Record<string, unknown>;
    targetUrl?: string;
    freeOnlyLock?: boolean;
  };

  const validated = validateRouterProxyTarget(input);
  if (!validated.ok) {
    res.status(validated.status).json({ error: validated.error });
    return;
  }

  // Layer 3 fail-closed Free-Only Lock server guard (never forward billable paid models when locked)
  const freeLockBlock = checkFreeOnlyProxyBlock(
    validated.providerId,
    validated.method,
    input.body,
    input.freeOnlyLock
  );
  if (freeLockBlock.blocked) {
    res.status(freeLockBlock.status).json({
      error: freeLockBlock.error,
      blockedByFreeLock: true,
    });
    return;
  }

  const preset = getRouterPreset(validated.providerId);
  const singleKey = extractSingleProviderKeyHeader(req.headers['x-provider-api-key']);
  const keyDiag = buildKeyDiagnostic(singleKey);
  const allowAnonModels =
    validated.method === 'GET' &&
    input.path === '/models' &&
    Boolean(preset.supportsUnauthenticatedModels);

  if (!singleKey && !allowAnonModels) {
    res.status(400).json({
      error: `Saved ${preset.shortName} key is empty — edit and re-save key`,
      ...keyDiag,
    });
    return;
  }

  const safeOrigin =
    validated.providerId === 'openrouter'
      ? process.env.APP_URL ||
        `${req.protocol}://${String(req.get('host') || 'tricode-studio.local').replace(/[^a-zA-Z0-9.:[\]-]/g, '')}`
      : undefined;
  const headers = buildRouterProxyUpstreamHeaders(
    validated.providerId,
    singleKey,
    validated.method,
    safeOrigin
  );

  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), validated.method === 'GET' ? 12_000 : 120_000);
  res.on('close', () => {
    if (!res.writableEnded) abortController.abort();
  });

  try {
    const upstream = await secureOutboundFetch(
      validated.url,
      {
        method: validated.method,
        headers,
        body: validated.method === 'POST' ? JSON.stringify(input.body ?? {}) : undefined,
        signal: abortController.signal,
      },
      {
        allowLocal: false,
        allowRedirects: false,
        returnRedirectResponse: true,
        hasCredentials: Boolean(singleKey),
      }
    );

    if (upstream.status >= 300 && upstream.status < 400) {
      res.status(502).json({
        error: `Upstream ${preset.shortName} attempted a redirect (HTTP ${upstream.status}), which is blocked for security.`,
      });
      return;
    }

    for (const hName of FORWARDED_RATE_HEADERS) {
      const val = upstream.headers.get(hName);
      if (val) res.setHeader(hName, val);
    }

    const contentType = upstream.headers.get('content-type') || 'application/json; charset=utf-8';
    res.setHeader('Content-Type', contentType);
    res.status(upstream.status);

    if (!upstream.ok || !contentType.includes('text/event-stream')) {
      const rawText = await upstream.text().catch(() => '');
      const safeText = rawText ? redactErrorMessage(rawText, singleKey) : '';
      if (upstream.status === 401 && safeText) {
        try {
          const parsed = JSON.parse(safeText) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.json({ ...parsed, ...keyDiag });
            return;
          }
        } catch {
          // Non-JSON 401 body — forward redacted text as-is
        }
      }
      if (upstream.status === 401 && !safeText) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.json({ error: `${preset.shortName} returned HTTP 401 Unauthorized.`, ...keyDiag });
        return;
      }
      res.send(safeText);
      return;
    }

    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const reader = upstream.body?.getReader();
    if (!reader) {
      res.end();
      return;
    }
    try {
      while (!abortController.signal.aborted && !res.writableEnded) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          res.write(Buffer.from(value));
        }
      }
    } finally {
      if (abortController.signal.aborted) {
        await reader.cancel().catch(() => {});
      }
      try {
        reader.releaseLock();
      } catch {
        // Lock already released
      }
      if (!res.writableEnded) res.end();
    }
  } catch (err) {
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    res.status(502).json({
      error: redactErrorMessage(msg, singleKey),
    });
  } finally {
    clearTimeout(timer);
  }
});

// Honest OpenAI / ChatGPT OIDC + PKCE scaffold status (no fake login tokens)
app.get('/api/auth/openai/status', (req: Request, res: Response) => {
  const host = (req.get('host') || '').toLowerCase();
  const isLocalHost = host.startsWith('localhost') || host.startsWith('127.0.0.1');
  res.json({
    ok: true,
    localLoopbackSupported: isLocalHost,
    note: isLocalHost
      ? 'Localhost detected. Loopback PKCE callbacks can complete in this self-hosted environment.'
      : 'Cloud-hosted preview cannot bind a loopback OAuth callback on your PC. Run TriCode Studio locally or configure a verified redirect URI to complete ChatGPT PKCE sign-in.',
  });
});

// Safe public GitHub repository importer (strict owner/repo allowlist to prevent SSRF)
app.post('/api/github/import', async (req: Request, res: Response) => {
  const rawUrl = String((req.body || {}).url || '').trim();
  const match = rawUrl.match(/^https?:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/);
  if (!match) {
    res.status(400).json({ error: 'Enter a valid public GitHub URL (e.g. https://github.com/owner/repo).' });
    return;
  }
  const owner = match[1];
  const repo = match[2];
  if (owner === '.' || owner === '..' || owner.includes('..') || repo === '.' || repo === '..' || repo.includes('..')) {
    res.status(400).json({ error: 'Invalid GitHub owner or repository name.' });
    return;
  }

  try {
    const repoRes = await secureOutboundFetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TriCode-Studio' },
        signal: AbortSignal.timeout(10000),
      },
      { allowLocal: false, allowRedirects: true, maxRedirects: 3 }
    );
    if (!repoRes.ok) {
      res.status(repoRes.status).json({ error: `GitHub API returned HTTP ${repoRes.status}. Ensure the repository is public.` });
      return;
    }
    const repoParsed = await safeReadJson<{ default_branch?: string; description?: string; name?: string }>(repoRes);
    const repoMeta = repoParsed.data || {};
    const branch = repoMeta.default_branch || 'main';

    const treeRes = await secureOutboundFetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
      {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TriCode-Studio' },
        signal: AbortSignal.timeout(10000),
      },
      { allowLocal: false, allowRedirects: true, maxRedirects: 3 }
    );
    if (!treeRes.ok) {
      res.status(treeRes.status).json({ error: 'Could not read repository file tree.' });
      return;
    }
    const treeParsed = await safeReadJson<{
      tree?: Array<{ path: string; type: string; size?: number }>;
    }>(treeRes);
    const treeData = treeParsed.data || {};
    const allowedExt = /\.(ts|tsx|js|jsx|mjs|cjs|json|md|css|html|py|go|rs|toml|yaml|yml|env\.example|txt)$/i;
    const isSafeRepoPath = (p: string) =>
      typeof p === 'string' &&
      p.length > 0 &&
      !p.startsWith('/') &&
      !p.includes('\\') &&
      !p.split('/').some((seg) => seg === '..' || seg === '');
    const candidates = (treeData.tree || [])
      .filter(
        (item) =>
          item.type === 'blob' &&
          (item.size ?? 0) < 120000 &&
          isSafeRepoPath(item.path) &&
          allowedExt.test(item.path) &&
          !item.path.includes('node_modules/') &&
          !item.path.includes('package-lock.json')
      )
      .slice(0, 30);

    const files: Record<string, string> = {};
    await Promise.all(
      candidates.map(async (item) => {
        const encodedPath = item.path.split('/').map(encodeURIComponent).join('/');
        const rawRes = await secureOutboundFetch(
          `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encodedPath}`,
          { headers: { 'User-Agent': 'TriCode-Studio' }, signal: AbortSignal.timeout(8000) },
          { allowLocal: false, allowRedirects: true, maxRedirects: 3 }
        );
        if (rawRes.ok) {
          files[item.path] = await rawRes.text();
        }
      })
    );

    res.json({
      name: repoMeta.name || repo,
      description: repoMeta.description || `Imported from github.com/${owner}/${repo}`,
      files,
      fileCount: Object.keys(files).length,
    });
  } catch (err) {
    res.status(502).json({ error: redactErrorMessage(err instanceof Error ? err.message : 'Failed to import GitHub repo.') });
  }
});

// Safe WebFetch tool endpoint for terminal (blocks private/loopback/metadata IPs & re-validates redirects)
app.post('/api/webfetch', async (req: Request, res: Response) => {
  const rawUrl = String((req.body || {}).url || '').trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const upstream = await fetchWithSafeRedirects(
      rawUrl,
      {
        method: 'GET',
        headers: { 'User-Agent': 'TriCode-Studio/1.0' },
        signal: controller.signal,
      },
      { allowLocal: false, maxRedirects: 5 }
    );
    const contentType = upstream.headers.get('content-type') || '';
    const text = (await upstream.text()).slice(0, 20000);
    const stripped = contentType.includes('html')
      ? text.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      : text;
    res.json({
      ok: upstream.ok,
      status: upstream.status,
      contentType,
      content: stripped.slice(0, 8000),
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: redactErrorMessage(err instanceof Error ? err.message : 'Blocked or unreachable URL.') });
  } finally {
    clearTimeout(timer);
  }
});

// Inspect remote HTTP/SSE MCP server definitions
app.post('/api/mcp/inspect', async (req: Request, res: Response) => {
  const rawUrl = String((req.body || {}).url || '').trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const allowLocal = isSelfHostedEnabled();
    const parsed = validateEndpointUrl(rawUrl, { allowLocal });
    const upstream = await secureOutboundFetch(
      parsed.toString(),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        signal: controller.signal,
      },
      {
        allowLocal,
        allowRedirects: false,
        returnRedirectResponse: true,
      }
    );
    if (!upstream.ok) {
      res.status(200).json({
        ok: false,
        status: upstream.status,
        error: `Endpoint responded with HTTP ${upstream.status}`,
      });
      return;
    }
    const jsonParsed = await safeReadJson<{
      result?: { tools?: Array<{ name: string; description?: string }> };
    }>(upstream);
    res.json({
      ok: true,
      tools: jsonParsed.data?.result?.tools || [],
    });
  } catch (err) {
    res.status(200).json({
      ok: false,
      error: redactErrorMessage(err instanceof Error ? err.message : 'Failed to inspect MCP server.'),
    });
  } finally {
    clearTimeout(timer);
  }
});

// Remote public HTTPS MCP tool invocation (strict SSRF protection — loopback/private servers must use Local Companion Bridge)
app.post('/api/mcp/call', async (req: Request, res: Response) => {
  const body = (req.body || {}) as {
    url?: string;
    trusted?: boolean;
    toolName?: string;
    args?: Record<string, unknown>;
    sessionId?: string;
  };
  if (body.trusted !== true) {
    res.status(403).json({ ok: false, isError: true, error: 'MCP server must be explicitly trusted before calling tools.' });
    return;
  }
  const toolName = String(body.toolName || '').trim();
  if (!toolName) {
    res.status(400).json({ ok: false, isError: true, error: 'toolName is required.' });
    return;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const parsed = validateEndpointUrl(String(body.url || '').trim(), { allowLocal: false });
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (body.sessionId) headers['mcp-session-id'] = String(body.sessionId);
    const upstream = await secureOutboundFetch(
      parsed.toString(),
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Math.floor(Math.random() * 1e6) + 1,
          method: 'tools/call',
          params: { name: toolName, arguments: body.args && typeof body.args === 'object' ? body.args : {} },
        }),
        signal: controller.signal,
      },
      {
        allowLocal: false,
        allowRedirects: false,
        returnRedirectResponse: true,
      }
    );
    if (!upstream.ok) {
      res.status(200).json({ ok: false, isError: true, error: `MCP endpoint responded with HTTP ${upstream.status}` });
      return;
    }
    const jsonParsed = await safeReadJson<{
      result?: { isError?: boolean; content?: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown> };
      error?: { message?: string };
    }>(upstream);
    if (jsonParsed.data?.error) {
      res.status(200).json({ ok: false, isError: true, error: redactErrorMessage(jsonParsed.data.error.message || 'MCP error') });
      return;
    }
    res.json({
      ok: true,
      isError: Boolean(jsonParsed.data?.result?.isError),
      content: jsonParsed.data?.result?.content || [],
      structuredContent: jsonParsed.data?.result?.structuredContent,
    });
  } catch (err) {
    res.status(200).json({
      ok: false,
      isError: true,
      error: redactErrorMessage(err instanceof Error ? err.message : 'MCP remote call failed.'),
    });
  } finally {
    clearTimeout(timer);
  }
});

// Download self-contained Local Companion Bridge script
app.get('/api/bridge/download', (req: Request, res: Response) => {
  const rawHost = String(req.get('host') || 'localhost:3000').replace(/[^a-zA-Z0-9.:[\]-]/g, '');
  const origin = process.env.APP_URL || `${req.protocol}://${rawHost}`;
  const script = generateCompanionBridgeScript(origin);
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="companion-bridge.mjs"');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(script);
});

async function start() {
  const isProd = process.env.NODE_ENV === 'production';
  const port = Number(process.env.PORT || 3000);

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, '../dist');
    const indexHtmlPath = path.join(distPath, 'index.html');
    const rawIndexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
    // Serve static assets without auto-serving index.html so every HTML response receives a fresh CSP nonce
    app.use(express.static(distPath, { index: false }));
    app.get('*', (_req, res) => {
      const nonce = typeof res.locals.cspNonce === 'string' ? res.locals.cspNonce : '';
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(nonce ? injectScriptNonceIntoHtml(rawIndexHtml, nonce) : rawIndexHtml);
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`TriCode Studio server running on http://localhost:${port}`);
  });
}

start().catch((err) => {
  console.error('Failed to start TriCode Studio server:', err);
  process.exit(1);
});
