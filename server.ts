import 'dotenv/config';
import express, { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { LLMStreamRequest } from './src/shared/types.js';
import {
  extractGeminiApiKeyHeader,
  fetchGeminiModelsForKey,
  GEMINI_BYOK_REQUIRED_CODE,
  GEMINI_BYOK_REQUIRED_MESSAGE,
  testGeminiConnection,
} from './server/providers/gemini.js';
import { routeLLMStream, validateFallbackChain } from './server/providers/router.js';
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
  getLocalDestinationAllowlist,
  isSelfHostedEnabled,
  parseTrustProxySetting,
  requireAdminCaller,
  requireVerifiedCaller,
  resolveFreeLlmApiEnv,
  resolveServerBindHost,
} from './server/security/adminAuth.js';
import {
  isMcpOriginServerTrusted,
  issueMcpTrustTicket,
  verifyMcpTrustTicket,
} from './server/security/mcpTrust.js';
import {
  assertServerKeyDestination,
  isUrlInLocalAllowlist,
  readResponseTextWithLimit,
  secureOutboundFetch,
  validateOutboundUrl,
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

// Isolated sandboxed HTML preview shell CSP (opaque origin, NO network/cookie/storage/parent DOM access).
// Main app CSP remains strictly nonce-based with NO 'unsafe-inline' in script-src.
const SANDBOX_PREVIEW_CSP = [
  'sandbox allow-scripts',
  "default-src 'none'",
  "script-src 'unsafe-inline' blob: data:",
  "style-src 'unsafe-inline'",
  "img-src data: blob: https:",
  "font-src data: https:",
  "connect-src 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ');

const SANDBOX_PREVIEW_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>TriCode Sandboxed Preview</title></head>
<body style="margin:0;background:#09090b;color:#a1a1aa;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;font-size:12px;">
<div>Loading isolated preview...</div>
<script>
(function () {
  var rendered = false;
  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    var data = ev.data;
    if (!data || data.type !== 'tricode-preview-html' || typeof data.html !== 'string') return;
    if (rendered) return;
    rendered = true;
    try {
      document.open();
      document.write(data.html);
      document.close();
    } catch (e) {
      document.body.textContent = 'Preview render failed.';
    }
  });
  try { window.parent.postMessage({ type: 'tricode-preview-ready' }, '*'); } catch (_) {}
})();
</script>
</body>
</html>`;

// Production HTTP security headers with per-request cryptographic CSP nonce (NO 'unsafe-inline' in script-src)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (req.path === '/sandbox-preview') {
    res.setHeader('Content-Security-Policy', SANDBOX_PREVIEW_CSP);
    res.setHeader('Cache-Control', 'no-store');
    next();
    return;
  }
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    const nonce = generateCspNonce();
    res.locals.cspNonce = nonce;
    res.setHeader('Content-Security-Policy', buildProductionCspHeader(nonce));
  }
  next();
});

// Isolated preview shell endpoint (runs strictly in opaque sandbox origin)
app.get('/sandbox-preview', (_req: Request, res: Response) => {
  res.setHeader('Content-Security-Policy', SANDBOX_PREVIEW_CSP);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(SANDBOX_PREVIEW_HTML);
});

// Bounded in-memory rate limiter (prevents unbounded memory growth and DoS)
const RATE_LIMIT_MAX_BUCKETS = 2000;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function normalizeRateLimitPath(req: Request): string {
  const combined = `${req.baseUrl || ''}${req.path || '/'}`;
  const cleaned = combined.toLowerCase().replace(/\/+/g, '/').replace(/\/+$/, '');
  return cleaned || '/';
}

function createRateLimiter(maxPerWindow: number, windowMs: number, bucketName?: string) {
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
    const clientIp = String(req.ip || req.socket?.remoteAddress || 'unknown').toLowerCase();
    const routeKey = bucketName || normalizeRateLimitPath(req);
    const key = `${clientIp}:${routeKey}`;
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

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isProviderProtocolCompatible(provider: string | undefined, protocol: string | undefined): boolean {
  if (!provider || !protocol) return true;
  if (provider === 'claude' && protocol === 'openai') return false;
  if (provider === 'openai' && protocol === 'anthropic') return false;
  return true;
}

function classifyLocalTargetNeedsAdmin(rawUrl: string): {
  isAllowlisted: boolean;
  needsAdmin: boolean;
} {
  const allowlist = getLocalDestinationAllowlist();
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { isAllowlisted: false, needsAdmin: false };
  }
  const isAllowlisted = isUrlInLocalAllowlist(parsed, allowlist);
  if (isAllowlisted) return { isAllowlisted: true, needsAdmin: true };
  try {
    validateOutboundUrl(rawUrl, { allowLocal: false, allowPrivateLan: false, localAllowlist: [] });
    return { isAllowlisted: false, needsAdmin: false };
  } catch (err) {
    const code = (err as { code?: string }).code || '';
    return {
      isAllowlisted: false,
      needsAdmin: code === 'SSRF_LOOPBACK_BLOCKED' || code === 'SSRF_PRIVATE_IP_BLOCKED',
    };
  }
}

function asyncHandler(
  fn: (req: Request, res: Response, next: express.NextFunction) => Promise<void>
): express.RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch((err) => {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      next(err);
    });
  };
}

// Normalize duplicate slashes on /api/* requests so /api//route variations share one rate-limit bucket
app.use((req, _res, next) => {
  if (/^\/+api\//i.test(req.url)) {
    const qIdx = req.url.indexOf('?');
    const pathname = qIdx >= 0 ? req.url.slice(0, qIdx) : req.url;
    const search = qIdx >= 0 ? req.url.slice(qIdx) : '';
    req.url = pathname.replace(/\/{2,}/g, '/') + search;
  }
  next();
});

const lightJson = express.json({ limit: '256kb' });
const streamJson = express.json({ limit: '12mb' });
app.use('/api/llm/stream', createRateLimiter(90, 60_000, 'llm-stream'), streamJson);
app.use('/api/router/proxy', createRateLimiter(120, 60_000, 'router-proxy'), streamJson);
app.use('/api/llm/models', createRateLimiter(60, 60_000, 'llm-models'), lightJson);
app.use('/api/llm/test', createRateLimiter(60, 60_000, 'llm-test'), lightJson);
app.use('/api/github/import', createRateLimiter(20, 60_000, 'github-import'), lightJson);
app.use('/api/webfetch', createRateLimiter(30, 60_000, 'webfetch'), lightJson);
app.use('/api/mcp/inspect', createRateLimiter(30, 60_000, 'mcp-inspect'), lightJson);
app.use('/api/mcp/authorize', createRateLimiter(30, 60_000, 'mcp-authorize'), lightJson);
app.use('/api/mcp/call', createRateLimiter(30, 60_000, 'mcp-call'), lightJson);
app.use('/api/vault', createRateLimiter(60, 60_000, 'vault'), lightJson, createVaultRouter());
app.use('/api/integrations', createRateLimiter(45, 60_000, 'integrations'), lightJson, createIntegrationsRouter());
app.use('/api/local-ai', createRateLimiter(60, 60_000, 'local-ai'), lightJson, createLocalAiRouter());
app.use('/api/desktop', createRateLimiter(60, 60_000, 'desktop'), lightJson, createDesktopRouter());
app.use(lightJson);

// Public liveness check — returns minimal status only (no provider config,
// deployment flags, model lists, or internal URLs). Admin status lives at /api/integrations/status.
app.get('/api/health', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    status: 'ok',
  });
});

// Unified SSE streaming LLM endpoint across Gemini, Claude, GPT/OpenAI-compatible, FreeLLMAPI, Ollama
app.post('/api/llm/stream', asyncHandler(async (req: Request, res: Response) => {
  if (!isPlainObject(req.body)) {
    res.status(400).json({ error: 'Invalid request body. Expected a JSON object.' });
    return;
  }
  const body = req.body as Partial<LLMStreamRequest>;
  if (
    typeof body.provider !== 'string' ||
    !body.provider.trim() ||
    typeof body.model !== 'string' ||
    !body.model.trim() ||
    !Array.isArray(body.messages)
  ) {
    res.status(400).json({ error: 'Invalid request body. Requires provider (string), model (string), and messages array.' });
    return;
  }
  if (body.protocol !== undefined && typeof body.protocol !== 'string') {
    res.status(400).json({ error: 'protocol must be a string.' });
    return;
  }
  if (body.baseUrl !== undefined && typeof body.baseUrl !== 'string') {
    res.status(400).json({ error: 'baseUrl must be a string.' });
    return;
  }
  if (body.apiKey !== undefined && typeof body.apiKey !== 'string') {
    res.status(400).json({ error: 'apiKey must be a string.' });
    return;
  }
  if (!isProviderProtocolCompatible(body.provider, body.protocol)) {
    res.status(400).json({ error: `Incompatible provider (${body.provider}) and protocol (${body.protocol}) pairing.` });
    return;
  }
  const chainCheck = validateFallbackChain(body.fallbackChain);
  if (!chainCheck.ok) {
    res.status(400).json({ error: chainCheck.error });
    return;
  }
  body.fallbackChain = chainCheck.value;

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
  // Prefer x-provider-api-key header over JSON body.apiKey to reduce body-log exposure.
  const headerProviderKeyRaw = req.headers['x-provider-api-key'];
  const headerProviderKey = sanitizeApiKey(
    (Array.isArray(headerProviderKeyRaw) ? headerProviderKeyRaw[0] : headerProviderKeyRaw) || ''
  );
  const callerApiKey = headerProviderKey || sanitizeApiKey(body.apiKey || '');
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
  let allowLocalForRequest = false;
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
    allowLocalForRequest = isSelfHostedEnabled();
  } else if (!isGeminiReq && body.baseUrl) {
    const targetPriv = classifyLocalTargetNeedsAdmin(body.baseUrl);
    if (targetPriv.needsAdmin) {
      const admin = await requireAdminCaller(req, res, {
        featureLabel: 'local/private LLM endpoint streaming',
      });
      if (!admin) return;
      allowLocalForRequest = isSelfHostedEnabled() || targetPriv.isAllowlisted;
    }
  }

  // Build request strictly scoped to this caller's key (never read/log/echo shared owner key)
  const effectiveReq: LLMStreamRequest = isGeminiReq
    ? { ...(body as LLMStreamRequest), apiKey: headerGeminiKey }
    : { ...(body as LLMStreamRequest), ...(callerApiKey ? { apiKey: callerApiKey } : {}) };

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
      allowLocal: allowLocalForRequest,
    });
  } catch (err) {
    const eObj = err as {
      status?: number;
      code?: string;
      hint?: string;
      retryAfter?: string;
      diagnostic?: Record<string, unknown>;
    };
    const message = err instanceof Error ? err.message : String(err);
    emit({
      type: 'error',
      status: typeof eObj?.status === 'number' ? eObj.status : undefined,
      ...(typeof eObj?.code === 'string' ? { code: eObj.code } : {}),
      hint: eObj?.hint,
      retryAfter: eObj?.retryAfter,
      ...(eObj?.diagnostic && typeof eObj.diagnostic === 'object' ? { diagnostic: eObj.diagnostic } : {}),
      message: redactErrorMessage(message, isGeminiReq ? headerGeminiKey : callerApiKey),
    });
  } finally {
    if (!res.writableEnded) {
      res.write('data: [DONE]\n\n');
      res.end();
    }
  }
}));

// Fetch model catalog via GET /v1/models
app.post('/api/llm/models', asyncHandler(async (req: Request, res: Response) => {
  if (req.body !== undefined && !isPlainObject(req.body)) {
    res.status(400).json({ error: 'Request body must be a JSON object.' });
    return;
  }
  const rawBody = (req.body || {}) as Record<string, unknown>;
  if (rawBody.provider !== undefined && typeof rawBody.provider !== 'string') {
    res.status(400).json({ error: 'provider must be a string.' });
    return;
  }
  if (rawBody.protocol !== undefined && typeof rawBody.protocol !== 'string') {
    res.status(400).json({ error: 'protocol must be a string.' });
    return;
  }
  if (rawBody.baseUrl !== undefined && typeof rawBody.baseUrl !== 'string') {
    res.status(400).json({ error: 'baseUrl must be a string.' });
    return;
  }
  if (rawBody.apiKey !== undefined && typeof rawBody.apiKey !== 'string') {
    res.status(400).json({ error: 'apiKey must be a string.' });
    return;
  }

  const provider = rawBody.provider as string | undefined;
  const protocol = rawBody.protocol as 'openai' | 'anthropic' | 'gemini-interactions' | undefined;
  const baseUrl = rawBody.baseUrl as string | undefined;
  const apiKey = rawBody.apiKey as string | undefined;

  if (!isProviderProtocolCompatible(provider, protocol)) {
    res.status(400).json({ error: `Incompatible provider (${provider}) and protocol (${protocol}) pairing.` });
    return;
  }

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
  const priv = classifyLocalTargetNeedsAdmin(normalized);
  let allowLocal = false;
  let effectiveAllowlist: string[] = [];

  if (priv.needsAdmin) {
    const admin = await requireAdminCaller(req, res, {
      featureLabel: 'local/private model catalog fetching',
    });
    if (!admin) return;
    allowLocal = isSelfHostedEnabled() || priv.isAllowlisted;
    effectiveAllowlist = priv.isAllowlisted ? getLocalDestinationAllowlist() : [];
  }

  try {
    validateEndpointUrl(normalized, { allowLocal, localAllowlist: effectiveAllowlist });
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
        localAllowlist: effectiveAllowlist,
        allowRedirects: false,
        hasCredentials: Boolean(effectiveKey),
      }
    );

    if (!upstream.ok) {
      const read = await readResponseTextWithLimit(upstream, 64_000).catch(() => ({ text: '', truncated: false, bytesRead: 0 }));
      const diag = diagnoseProviderError({
        provider: (provider as 'openai' | 'claude' | 'freellmapi' | 'ollama') || 'freellmapi',
        protocol: protocol || 'openai',
        transport: 'proxy',
        baseUrl: normalized,
        status: upstream.status,
        message: redactErrorMessage(read.text.slice(0, 250) || upstream.statusText, effectiveKey),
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
}));

// Health / Latency test endpoint
app.post('/api/llm/test', asyncHandler(async (req: Request, res: Response) => {
  if (req.body !== undefined && !isPlainObject(req.body)) {
    res.status(400).json({ ok: false, error: 'Request body must be a JSON object.' });
    return;
  }
  const rawBody = (req.body || {}) as Record<string, unknown>;
  if (rawBody.provider !== undefined && typeof rawBody.provider !== 'string') {
    res.status(400).json({ ok: false, error: 'provider must be a string.' });
    return;
  }
  if (rawBody.protocol !== undefined && typeof rawBody.protocol !== 'string') {
    res.status(400).json({ ok: false, error: 'protocol must be a string.' });
    return;
  }
  if (rawBody.baseUrl !== undefined && typeof rawBody.baseUrl !== 'string') {
    res.status(400).json({ ok: false, error: 'baseUrl must be a string.' });
    return;
  }
  if (rawBody.apiKey !== undefined && typeof rawBody.apiKey !== 'string') {
    res.status(400).json({ ok: false, error: 'apiKey must be a string.' });
    return;
  }

  const provider = rawBody.provider as string | undefined;
  const protocol = rawBody.protocol as 'openai' | 'anthropic' | 'gemini-interactions' | undefined;
  const baseUrl = rawBody.baseUrl as string | undefined;
  const apiKey = rawBody.apiKey as string | undefined;
  const start = Date.now();

  if (!isProviderProtocolCompatible(provider, protocol)) {
    res.status(400).json({ ok: false, error: `Incompatible provider (${provider}) and protocol (${protocol}) pairing.` });
    return;
  }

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
  const priv = classifyLocalTargetNeedsAdmin(normalized);
  let allowLocal = false;
  let effectiveAllowlist: string[] = [];

  if (priv.needsAdmin) {
    const admin = await requireAdminCaller(req, res, {
      featureLabel: 'local/private LLM connection testing',
    });
    if (!admin) return;
    allowLocal = isSelfHostedEnabled() || priv.isAllowlisted;
    effectiveAllowlist = priv.isAllowlisted ? getLocalDestinationAllowlist() : [];
  }

  try {
    validateEndpointUrl(normalized, { allowLocal, localAllowlist: effectiveAllowlist });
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
        localAllowlist: effectiveAllowlist,
        allowRedirects: false,
        hasCredentials: Boolean(effectiveKey),
      }
    );
    const latencyMs = Date.now() - start;

    if (!upstream.ok) {
      const read = await readResponseTextWithLimit(upstream, 64_000).catch(() => ({ text: '', truncated: false, bytesRead: 0 }));
      const diag = diagnoseProviderError({
        provider: (provider as 'openai' | 'claude' | 'freellmapi' | 'ollama') || 'freellmapi',
        protocol: protocol || 'openai',
        transport: 'proxy',
        baseUrl: normalized,
        status: upstream.status,
        message: redactErrorMessage(read.text.slice(0, 250) || upstream.statusText, effectiveKey),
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
}));

// CORS-safe, SSRF-safe Multi-Provider AI Router proxy (strict built-in HTTPS allowlist ONLY).
// Sends strictly the single active key from x-provider-api-key (never pools, never logs/echoes).
app.post('/api/router/proxy', asyncHandler(async (req: Request, res: Response) => {
  if (!isPlainObject(req.body)) {
    res.status(400).json({ error: 'Request body must be a JSON object.' });
    return;
  }
  const input = req.body as {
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

  // Layer 3 trusted server-side Free-Only Lock guard (ignores client input.freeOnlyLock)
  const freeLockBlock = checkFreeOnlyProxyBlock(
    validated.providerId,
    validated.method,
    input.body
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
      const read = await readResponseTextWithLimit(upstream, 4_000_000).catch(() => ({
        text: '',
        truncated: false,
        bytesRead: 0,
      }));
      const rawText = read.text;
      // Only run secret redaction on ERROR responses (!upstream.ok).
      // Never mutate legitimate 200 OK model output containing code examples like "sk-..." or "Bearer ...".
      const outputBody = upstream.ok
        ? rawText
        : rawText
        ? redactErrorMessage(rawText, singleKey)
        : '';
      if (upstream.status === 401 && outputBody) {
        try {
          const parsed = JSON.parse(outputBody) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.json({ ...parsed, ...keyDiag });
            return;
          }
        } catch {
          // Non-JSON 401 body — forward redacted text as-is
        }
      }
      if (upstream.status === 401 && !outputBody) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.json({ error: `${preset.shortName} returned HTTP 401 Unauthorized.`, ...keyDiag });
        return;
      }
      res.send(outputBody);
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
    const msg = err instanceof Error ? err.message : String(err);
    const cleanErr = redactErrorMessage(msg, singleKey);
    if (res.headersSent) {
      if (!res.writableEnded) {
        try {
          const payload = JSON.stringify({
            error: {
              message: `Upstream stream interrupted: ${cleanErr}`,
              code: 'STREAM_INTERRUPTED',
            },
          });
          res.write(`event: error\ndata: ${payload}\n\n`);
        } catch {
          // Ignore write errors on already-closed sockets
        }
        res.end();
      }
      return;
    }
    res.status(502).json({
      error: cleanErr,
    });
  } finally {
    clearTimeout(timer);
  }
}));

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
app.post('/api/github/import', asyncHandler(async (req: Request, res: Response) => {
  if (!isPlainObject(req.body) || typeof req.body.url !== 'string') {
    res.status(400).json({ error: 'Invalid request body. url must be a string.' });
    return;
  }
  const rawUrl = req.body.url.trim();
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
          const read = await readResponseTextWithLimit(rawRes, 130_000);
          if (!read.truncated) files[item.path] = read.text;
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
}));

// Safe WebFetch tool endpoint for terminal (blocks private/loopback/metadata IPs, re-validates redirects, bounded read)
app.post('/api/webfetch', asyncHandler(async (req: Request, res: Response) => {
  const caller = await requireVerifiedCaller(req, res, { featureLabel: 'WebFetch relay' });
  if (!caller) return;
  if (!isPlainObject(req.body) || typeof req.body.url !== 'string') {
    res.status(400).json({ ok: false, error: 'Invalid request body. url must be a string.' });
    return;
  }
  const rawUrl = req.body.url.trim();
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
    const bounded = await readResponseTextWithLimit(upstream, 256_000);
    const text = bounded.text.slice(0, 20000);
    const stripped = contentType.includes('html')
      ? text.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      : text;
    res.json({
      ok: upstream.ok,
      status: upstream.status,
      contentType,
      truncated: bounded.truncated,
      content: stripped.slice(0, 8000),
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: redactErrorMessage(err instanceof Error ? err.message : 'Blocked or unreachable URL.') });
  } finally {
    clearTimeout(timer);
  }
}));

// Inspect remote HTTP/SSE MCP server definitions
app.post('/api/mcp/inspect', asyncHandler(async (req: Request, res: Response) => {
  const caller = await requireVerifiedCaller(req, res, { featureLabel: 'remote MCP inspection' });
  if (!caller) return;
  if (!isPlainObject(req.body) || typeof req.body.url !== 'string') {
    res.status(400).json({ ok: false, error: 'Invalid request body. url must be a string.' });
    return;
  }
  const rawUrl = req.body.url.trim();
  const priv = classifyLocalTargetNeedsAdmin(rawUrl);
  let allowLocal = false;
  let effectiveAllowlist: string[] = [];
  if (priv.needsAdmin) {
    const admin = await requireAdminCaller(req, res, {
      featureLabel: 'local/private MCP inspection',
    });
    if (!admin) return;
    allowLocal = isSelfHostedEnabled() || priv.isAllowlisted;
    effectiveAllowlist = priv.isAllowlisted ? getLocalDestinationAllowlist() : [];
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const parsed = validateEndpointUrl(rawUrl, { allowLocal, localAllowlist: effectiveAllowlist });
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
        localAllowlist: effectiveAllowlist,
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
}));

// Issue a short-lived server-signed trust ticket for a verified user and exact remote MCP origin
app.post('/api/mcp/authorize', asyncHandler(async (req: Request, res: Response) => {
  const caller = await requireVerifiedCaller(req, res, { featureLabel: 'remote MCP trust authorization' });
  if (!caller) return;
  if (!isPlainObject(req.body) || typeof req.body.url !== 'string') {
    res.status(400).json({ ok: false, error: 'Invalid request body. url must be a string.' });
    return;
  }
  const rawUrl = req.body.url.trim();
  const userConfirmed = req.body.userConfirmedTrust === true;
  const envTrusted = isMcpOriginServerTrusted(rawUrl);
  if (!userConfirmed && !envTrusted) {
    res.status(403).json({
      ok: false,
      error: 'Explicit user confirmation or server TRUSTED_MCP_ORIGINS match is required to authorize this MCP server.',
    });
    return;
  }
  try {
    const parsed = validateEndpointUrl(rawUrl, { allowLocal: false });
    const issued = issueMcpTrustTicket({ uid: caller.uid, targetUrl: parsed.toString() });
    res.setHeader('Cache-Control', 'no-store, private');
    res.json({
      ok: true,
      trustToken: issued.token,
      origin: issued.origin,
      expiresAt: issued.expiresAt,
      source: envTrusted ? 'server_allowlist' : 'user_confirmed_ticket',
    });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: redactErrorMessage(err instanceof Error ? err.message : 'Invalid MCP endpoint URL.'),
    });
  }
}));

// Remote public HTTPS MCP tool invocation (strict SSRF protection + verified auth + server trust proof)
app.post('/api/mcp/call', asyncHandler(async (req: Request, res: Response) => {
  const caller = await requireVerifiedCaller(req, res, { featureLabel: 'remote MCP tool calls' });
  if (!caller) return;
  if (!isPlainObject(req.body)) {
    res.status(400).json({ ok: false, isError: true, error: 'Request body must be a JSON object.' });
    return;
  }
  const body = req.body as {
    url?: unknown;
    trustToken?: unknown;
    toolName?: unknown;
    args?: unknown;
    sessionId?: unknown;
  };
  if (typeof body.url !== 'string' || typeof body.toolName !== 'string') {
    res.status(400).json({ ok: false, isError: true, error: 'url and toolName must be strings.' });
    return;
  }
  const rawUrl = body.url.trim();
  const envTrusted = isMcpOriginServerTrusted(rawUrl);
  if (!envTrusted) {
    const ticketToken = typeof body.trustToken === 'string' ? body.trustToken : '';
    const verifiedTicket = verifyMcpTrustTicket({
      token: ticketToken,
      expectedUid: caller.uid,
      targetUrl: rawUrl,
    });
    if (!verifiedTicket.ok) {
      res.status(403).json({
        ok: false,
        isError: true,
        code: 'MCP_TRUST_PROOF_REQUIRED',
        error: verifiedTicket.error,
      });
      return;
    }
  }
  const toolName = body.toolName.trim();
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
    if (typeof body.sessionId === 'string') {
      const cleanSessionId = body.sessionId.replace(/[\r\n\0-\x1F\x7F]/g, '').trim().slice(0, 256);
      if (cleanSessionId) headers['mcp-session-id'] = cleanSessionId;
    }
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
}));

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

// Safe global Express error handler: malformed JSON -> 400, oversized body -> 413, unexpected -> generic 500
app.use((err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  const e = err as { type?: string; status?: number; statusCode?: number };
  if (e?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    res.status(400).json({ ok: false, error: 'Malformed JSON request body.' });
    return;
  }
  if (e?.type === 'entity.too.large' || e?.status === 413 || e?.statusCode === 413) {
    res.status(413).json({ ok: false, error: 'Request body exceeds maximum allowed size.' });
    return;
  }
  res.status(500).json({ ok: false, error: 'Internal server error.' });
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

  const bindHost = resolveServerBindHost();
  app.listen(port, bindHost, () => {
    console.log(`TriCode Studio server running on http://${bindHost}:${port}`);
  });
}

start().catch((err) => {
  console.error('Failed to start TriCode Studio server:', err);
  process.exit(1);
});
