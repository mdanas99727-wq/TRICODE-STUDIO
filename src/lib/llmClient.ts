import {
  AiRouterConfig,
  BridgeConfig,
  GeminiFailoverEvent,
  GeminiKeyPoolConfig,
  LLMStreamEvent,
  LLMStreamRequest,
  ModelCatalogEntry,
  NormalizedToolCall,
  ProviderConfig,
  RouterFailoverEvent,
  RouterKeyEntry,
  RouterProviderId,
  RouterRateHeaders,
  TransportMode,
  UpstreamErrorDiagnostic,
} from '../shared/types';
import {
  buildAuthHeaders,
  diagnoseProviderError,
  getAuthModeBadge,
  isAppHostedRemotely,
  isLoopbackUrl,
  normalizeProviderUrl,
  sanitizeApiKey,
} from './urlUtils';
import {
  extractFallbackToolCalls,
  parseModelCatalogWithMeta,
  repairAndParseJson,
} from './toolFallback';
import { attachOptionalBearerAuthHeader } from './authHeaderProvider';
import {
  classifyGeminiKeyError,
  clearSharedModelOverload,
  formatCooldownRemaining,
  formatGeminiExhaustedMessage,
  formatSharedOverloadBannerMessage,
  getActiveSharedModelOverload,
  getEarliestModelCooldown,
  markKeyFailure,
  markKeySuccess,
  mergeSharedModelOverloads,
  recordSharedModelOverload,
  scrubPoolSecrets,
  selectCandidateKeys,
} from './geminiKeyPool';
import { getClaudeBackendDisplay, isHarmlessClaudeCliNotice } from './autoCliEngine';
import { sanitizeNvidiaCompatBody, serializeOpenAiCompatMessages } from './openAiCompat';
import {
  emitGeminiFailoverEvent,
  getGlobalGeminiPool,
  setGlobalGeminiPool,
} from './geminiPoolStore';
import {
  classifyRouterError,
  computeBoundedBackoffWithJitter,
  extractGeminiPoolFromRouter,
  getRouterStatusSummary,
  markRouterEntryFailure,
  markRouterEntrySuccess,
  normalizeMessagesForTargetProvider,
  parseOpenRouterKeyQuota,
  parseRateLimitHeaders,
  parseRouterTarget,
  scrubRouterSecrets,
  selectRouterCandidates,
  syncGeminiPoolUpdateIntoRouter,
} from './aiRouter';
import {
  emitRouterFailoverEvent,
  getGlobalAiRouter,
  setGlobalAiRouter,
} from './aiRouterStore';
import {
  CLOUDFLARE_10000_HINT,
  filterActiveChatModels,
  getRouterPreset,
  resolveRouterBaseUrl,
} from './routerProviders';
import {
  isFreeOnlyLockEnabled,
  isModelAllowedUnderFreeLock,
  isToolUnsupportedMessage,
  resolveAutoModelForEntry,
} from './freeCatalogEngine';
import { formatHttpStatusMessage, redactSecrets, safeReadJson } from './security';
import { recordDiagnostic } from './diagnostics';
import {
  extractInlineStreamError,
  extractNonStreamingAnthropicPayload,
  extractNonStreamingOpenAiPayload,
  extractTextFromContent,
  shouldStripTemperature,
} from './streamParsing';

export interface StreamCallbacks {
  onEvent: (event: LLMStreamEvent) => void;
  signal?: AbortSignal;
}

export interface DispatchTestResult {
  ok: boolean;
  status?: number;
  latencyMs: number;
  modelCount?: number;
  models?: string[];
  catalog?: ModelCatalogEntry[];
  error?: string;
  diagnostic?: string;
  transportUsed: TransportMode;
  rateHeaders?: RouterRateHeaders;
}

export interface DispatchModelsResult {
  ok: boolean;
  models: string[];
  catalog?: ModelCatalogEntry[];
  error?: string;
  diagnostic?: string;
  transportUsed: TransportMode;
}

export interface DispatchOptions {
  bridge?: BridgeConfig;
  allProviders?: ProviderConfig[];
  fetchImpl?: typeof fetch;
  overrideTransport?: TransportMode;
  signal?: AbortSignal;
  /** Optional explicit Gemini pool override (primarily for isolated unit testing). */
  geminiPool?: GeminiKeyPoolConfig;
  /** Optional callback fired whenever key health, cooldowns, or round-robin pointer change. */
  onGeminiPoolChange?: (next: GeminiKeyPoolConfig) => void;
  /** Optional callback fired whenever failover switches keys or exhausts all keys. */
  onGeminiFailover?: (event: GeminiFailoverEvent) => void;
  /** Optional explicit AI Router override (primarily for isolated unit testing). */
  aiRouter?: AiRouterConfig;
  /** Optional callback fired whenever AI Router health, headers, usage, or round-robin pointer change. */
  onAiRouterChange?: (next: AiRouterConfig) => void;
  /** Optional callback fired whenever AI Router fails over between routes/providers. */
  onAiRouterFailover?: (event: RouterFailoverEvent) => void;
  /** Optional callback fired right before each AI Router upstream attempt starts. */
  onAiRouterAttempt?: (info: {
    providerId: RouterProviderId;
    providerLabel: string;
    model: string;
    attemptIndex: number;
  }) => void;
  /** When true (e.g. structured JSON Brain calls), buffer text until completion so mid-stream failover resets cleanly. */
  resetOnMidStreamFailover?: boolean;
  /** Optional per-key pre-stream timeout (ms) before failing over cleanly. */
  geminiAttemptTimeoutMs?: number;
  /** Optional overall failover time budget (ms) across all Gemini keys. */
  geminiTotalBudgetMs?: number;
  /** Optional cap on cross-project Gemini key attempts per request. */
  geminiMaxKeyAttempts?: number;
  /** Explicit manual-retry flag to clear an expired/active shared model overload cooldown for this request. */
  bypassSharedModelCooldown?: boolean;
}

function getEffectiveTransport(provider: ProviderConfig, override?: TransportMode): TransportMode {
  if (provider.id === 'gemini') return 'proxy';
  return override || provider.transport || (isLoopbackUrl(provider.baseUrl) ? 'bridge' : 'proxy');
}

/**
 * Low-level HTTP transport honoring 'bridge' | 'direct' | 'proxy' strictly.
 * - 'direct': executes fetch() strictly in the browser; NEVER hits /api/*
 * - 'bridge': posts target request to ${bridge.url}/proxy with Bearer token
 */
async function performDirectOrBridgeFetch(
  provider: ProviderConfig,
  transport: 'bridge' | 'direct',
  targetUrl: string,
  init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: unknown },
  bridge: BridgeConfig | undefined,
  fetchFn: typeof fetch,
  signal?: AbortSignal
): Promise<Response> {
  if (transport === 'bridge') {
    if (!bridge?.url || !bridge?.token) {
      throw new Error('Local Companion Bridge is not configured. Enter your pairing token and connect in Settings.');
    }
    const bridgeEndpoint = `${bridge.url.replace(/\/+$/, '')}/proxy`;
    return fetchFn(bridgeEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bridge.token.trim()}`,
      },
      body: JSON.stringify({
        url: targetUrl,
        method: init.method,
        headers: init.headers,
        body: init.body,
      }),
      signal,
    });
  }

  // Strictly browser-direct fetch
  return fetchFn(targetUrl, {
    method: init.method,
    headers: init.headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal,
  });
}

/**
 * Unified request dispatcher across Test Connection, Fetch Models, and Streaming Chat/Arena/Terminal.
 * Guarantees transport dropdown is ALWAYS honored.
 */
export async function dispatchProviderRequest(
  kind: 'test',
  provider: ProviderConfig,
  payload: undefined,
  options?: DispatchOptions
): Promise<DispatchTestResult>;
export async function dispatchProviderRequest(
  kind: 'models',
  provider: ProviderConfig,
  payload: undefined,
  options?: DispatchOptions
): Promise<DispatchModelsResult>;
export async function dispatchProviderRequest(
  kind: 'stream',
  provider: ProviderConfig,
  payload: {
    req: Omit<LLMStreamRequest, 'provider' | 'protocol' | 'baseUrl' | 'apiKey'>;
    onEvent: (event: LLMStreamEvent) => void;
  },
  options?: DispatchOptions
): Promise<void>;
export async function dispatchProviderRequest(
  kind: 'test' | 'models' | 'stream',
  provider: ProviderConfig,
  payload:
    | undefined
    | {
        req: Omit<LLMStreamRequest, 'provider' | 'protocol' | 'baseUrl' | 'apiKey'>;
        onEvent: (event: LLMStreamEvent) => void;
      },
  options: DispatchOptions = {}
): Promise<DispatchTestResult | DispatchModelsResult | void> {
  const fetchFn = options.fetchImpl || fetch;
  const transport = getEffectiveTransport(provider, options.overrideTransport);
  const cleanKey = sanitizeApiKey(provider.apiKey);
  const start = Date.now();

  // Multi-Provider AI Router (router:auto or single-provider pool like router:nvidia, router:gemini, etc.)
  if (provider.id === 'router') {
    const routerConfig = options.aiRouter ?? getGlobalAiRouter();
    if (kind === 'test') {
      const summary = getRouterStatusSummary(routerConfig);
      return {
        ok: summary.readyCount > 0 || (routerConfig.autoFallbackToFreeLlm && Boolean(options.allProviders?.some((p) => p.id === 'freellmapi' && p.enabled))),
        status: summary.readyCount > 0 ? 200 : 429,
        latencyMs: Date.now() - start,
        modelCount: routerConfig.entries.filter((e) => e.enabled).length,
        transportUsed: 'proxy',
        error: summary.readyCount > 0 ? undefined : summary.summaryPill,
        diagnostic: summary.summaryPill,
      };
    }
    if (kind === 'models') {
      const modelIds = Array.from(
        new Set(['auto', ...routerConfig.entries.filter((e) => e.enabled).map((e) => e.providerId)])
      );
      return {
        ok: true,
        models: modelIds,
        transportUsed: 'proxy',
      };
    }
    if (kind === 'stream' && payload) {
      await streamViaAiRouter(payload.req, payload.onEvent, options, fetchFn);
      return;
    }
  }

  // Official Local Claude CLI mode routes directly to Companion Bridge /claude-cli/run
  if (kind === 'stream' && provider.id === 'claude' && provider.authMode === 'claude-cli' && payload) {
    return streamClaudeCliViaBridge(provider, payload.req, payload.onEvent, options.bridge, options.signal, fetchFn);
  }

  if (kind === 'test' && provider.id === 'claude' && provider.authMode === 'claude-cli') {
    const bridgeUrl = (options.bridge?.url || '').replace(/\/+$/, '');
    if (!bridgeUrl || !options.bridge?.token) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        transportUsed: 'bridge',
        error: 'Connect the Local Companion Bridge to detect your local `claude` CLI binary.',
        diagnostic: 'Enter your pairing token in the Local Companion Bridge section below and click Connect.',
      };
    }
    try {
      const qs = provider.claudeConfigDir ? `?claudeConfigDir=${encodeURIComponent(provider.claudeConfigDir)}` : '';
      const res = await fetchFn(`${bridgeUrl}/health${qs}`, {
        headers: { Authorization: `Bearer ${options.bridge.token.trim()}` },
        signal: options.signal,
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        claudeCliAvailable?: boolean;
        claudeVersion?: string;
        claudeError?: string;
        claudeUsesCustomBaseUrl?: boolean;
        claudeCustomBaseOrigin?: string;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        return {
          ok: false,
          status: res.status,
          latencyMs: Date.now() - start,
          transportUsed: 'bridge',
          error: json.error || `Bridge HTTP ${res.status}`,
        };
      }
      return {
        ok: Boolean(json.claudeCliAvailable),
        status: 200,
        latencyMs: Date.now() - start,
        transportUsed: 'bridge',
        error: json.claudeCliAvailable
          ? undefined
          : json.claudeError || 'Companion Bridge is connected, but `claude` CLI was not found on PATH.',
        diagnostic: json.claudeCliAvailable
          ? `Detected Claude CLI ${json.claudeVersion || ''}${json.claudeUsesCustomBaseUrl ? ` (custom ANTHROPIC_BASE_URL: ${json.claudeCustomBaseOrigin || 'configured'})` : ''}`
          : 'Install official Claude Code CLI on your PC and verify `claude --version` works in PowerShell.',
      };
    } catch (e) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        transportUsed: 'bridge',
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  // ---- TEST CONNECTION ----
  if (kind === 'test') {
    if (transport === 'proxy') {
      const isGemini = provider.id === 'gemini' || provider.protocol === 'gemini-interactions';
      const activePool = options.geminiPool ?? getGlobalGeminiPool();
      const effectiveGeminiKey =
        cleanKey ||
        (isGemini ? selectCandidateKeys(activePool).candidates[0]?.apiKey || '' : '');
      if (isGemini && !effectiveGeminiKey) {
        const msg =
          "Connect your own free Gemini API key in Connected Accounts to use Gemini. The app owner's key is disabled so every user uses their own quota.";
        return {
          ok: false,
          status: 401,
          latencyMs: 0,
          error: msg,
          diagnostic: msg,
          transportUsed: 'proxy',
        };
      }
      try {
        const reqHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
        if (isGemini && effectiveGeminiKey) {
          reqHeaders['x-gemini-api-key'] = effectiveGeminiKey;
        } else if (!isGemini) {
          await attachOptionalBearerAuthHeader(reqHeaders);
        }
        const res = await fetchFn('/api/llm/test', {
          method: 'POST',
          headers: reqHeaders,
          body: JSON.stringify({
            provider: provider.id,
            protocol: provider.protocol,
            baseUrl: provider.baseUrl,
            ...(isGemini ? {} : { apiKey: cleanKey }),
          }),
          signal: options.signal,
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          status?: number;
          latencyMs?: number;
          modelCount?: number;
          models?: string[];
          error?: string;
          hint?: string;
        };
        const latencyMs = typeof data.latencyMs === 'number' ? data.latencyMs : Date.now() - start;
        if (!res.ok || !data.ok) {
          const diag = diagnoseProviderError({
            provider: provider.id,
            protocol: provider.protocol,
            transport: 'proxy',
            baseUrl: provider.baseUrl,
            status: data.status || res.status,
            message: data.error || data.hint || res.statusText,
          });
          return {
            ok: false,
            status: data.status || res.status,
            latencyMs,
            error: diag,
            diagnostic: diag,
            transportUsed: 'proxy',
          };
        }
        return {
          ok: true,
          status: data.status || 200,
          latencyMs,
          modelCount: data.modelCount ?? (Array.isArray(data.models) ? data.models.length : 0),
          models: Array.isArray(data.models) ? data.models : undefined,
          transportUsed: 'proxy',
        };
      } catch (e) {
        const diag = diagnoseProviderError({
          provider: provider.id,
          protocol: provider.protocol,
          transport: 'proxy',
          baseUrl: provider.baseUrl,
          message: e instanceof Error ? e.message : String(e),
        });
        return { ok: false, latencyMs: Date.now() - start, error: diag, diagnostic: diag, transportUsed: 'proxy' };
      }
    }

    // bridge or direct
    const modelsBase = normalizeProviderUrl(provider.baseUrl, 'openai', provider.id);
    const targetUrl = `${modelsBase}/models`;
    const headers = buildAuthHeaders(provider.id, provider.protocol, cleanKey);
    delete headers['Content-Type'];
    try {
      const res = await performDirectOrBridgeFetch(
        provider,
        transport,
        targetUrl,
        { method: 'GET', headers },
        options.bridge,
        fetchFn,
        options.signal
      );
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        const diag = diagnoseProviderError({
          provider: provider.id,
          protocol: provider.protocol,
          transport,
          baseUrl: modelsBase,
          status: res.status,
          message: txt.slice(0, 260) || res.statusText,
        });
        return { ok: false, status: res.status, latencyMs, error: diag, diagnostic: diag, transportUsed: transport };
      }
      const json = await res.json().catch(() => ({}));
      const { models, catalog } = parseModelCatalogWithMeta(json, provider.id === 'freellmapi');
      return { ok: true, status: res.status, latencyMs, modelCount: models.length, models, catalog, transportUsed: transport };
    } catch (e) {
      const diag = diagnoseProviderError({
        provider: provider.id,
        protocol: provider.protocol,
        transport,
        baseUrl: modelsBase,
        message: e instanceof Error ? e.message : String(e),
      });
      return { ok: false, latencyMs: Date.now() - start, error: diag, diagnostic: diag, transportUsed: transport };
    }
  }

  // ---- FETCH MODELS ----
  if (kind === 'models') {
    if (transport === 'proxy') {
      const isGemini = provider.id === 'gemini' || provider.protocol === 'gemini-interactions';
      const activePool = options.geminiPool ?? getGlobalGeminiPool();
      const effectiveGeminiKey =
        cleanKey ||
        (isGemini ? selectCandidateKeys(activePool).candidates[0]?.apiKey || '' : '');
      if (isGemini && !effectiveGeminiKey) {
        const msg =
          "Connect your own free Gemini API key in Connected Accounts to fetch Gemini models. The app owner's key is disabled so every user uses their own quota.";
        return { ok: false, models: [], error: msg, diagnostic: msg, transportUsed: 'proxy' };
      }
      try {
        const reqHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
        if (isGemini && effectiveGeminiKey) {
          reqHeaders['x-gemini-api-key'] = effectiveGeminiKey;
        } else if (!isGemini) {
          await attachOptionalBearerAuthHeader(reqHeaders);
        }
        const res = await fetchFn('/api/llm/models', {
          method: 'POST',
          headers: reqHeaders,
          body: JSON.stringify({
            provider: provider.id,
            protocol: provider.protocol,
            baseUrl: provider.baseUrl,
            ...(isGemini ? {} : { apiKey: cleanKey }),
          }),
          signal: options.signal,
        });
        const data = (await res.json().catch(() => ({}))) as {
          models?: string[];
          catalog?: ModelCatalogEntry[];
          error?: string;
          hint?: string;
        };
        if (!res.ok) {
          const diag = diagnoseProviderError({
            provider: provider.id,
            protocol: provider.protocol,
            transport: 'proxy',
            baseUrl: provider.baseUrl,
            status: res.status,
            message: data.error || data.hint || res.statusText,
          });
          return { ok: false, models: [], error: diag, diagnostic: diag, transportUsed: 'proxy' };
        }
        return {
          ok: true,
          models: Array.isArray(data.models) ? data.models : [],
          catalog: Array.isArray(data.catalog) ? data.catalog : undefined,
          transportUsed: 'proxy',
        };
      } catch (e) {
        const diag = diagnoseProviderError({
          provider: provider.id,
          protocol: provider.protocol,
          transport: 'proxy',
          baseUrl: provider.baseUrl,
          message: e instanceof Error ? e.message : String(e),
        });
        return { ok: false, models: [], error: diag, diagnostic: diag, transportUsed: 'proxy' };
      }
    }

    const modelsBase = normalizeProviderUrl(provider.baseUrl, 'openai', provider.id);
    const targetUrl = `${modelsBase}/models`;
    const headers = buildAuthHeaders(provider.id, provider.protocol, cleanKey);
    delete headers['Content-Type'];
    try {
      const res = await performDirectOrBridgeFetch(
        provider,
        transport,
        targetUrl,
        { method: 'GET', headers },
        options.bridge,
        fetchFn,
        options.signal
      );
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        const diag = diagnoseProviderError({
          provider: provider.id,
          protocol: provider.protocol,
          transport,
          baseUrl: modelsBase,
          status: res.status,
          message: txt.slice(0, 260) || res.statusText,
        });
        return { ok: false, models: [], error: diag, diagnostic: diag, transportUsed: transport };
      }
      const json = await res.json().catch(() => ({}));
      const { models, catalog } = parseModelCatalogWithMeta(json, provider.id === 'freellmapi');
      return { ok: true, models, catalog, transportUsed: transport };
    } catch (e) {
      const diag = diagnoseProviderError({
        provider: provider.id,
        protocol: provider.protocol,
        transport,
        baseUrl: modelsBase,
        message: e instanceof Error ? e.message : String(e),
      });
      return { ok: false, models: [], error: diag, diagnostic: diag, transportUsed: transport };
    }
  }

  // ---- STREAM ----
  if (!payload) return;
  const { req, onEvent } = payload;
  const fullReq: LLMStreamRequest = {
    ...req,
    provider: provider.id,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    apiKey: cleanKey,
  };

  if (transport === 'proxy') {
    const isGemini = provider.id === 'gemini' || provider.protocol === 'gemini-interactions';
    if (isGemini) {
      await streamGeminiWithPoolFailover(fullReq, cleanKey, onEvent, options, fetchFn);
      return;
    }

    const reqHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
    await attachOptionalBearerAuthHeader(reqHeaders);
    const res = await fetchFn('/api/llm/stream', {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify(fullReq),
      signal: options.signal,
    });
    if (!res.ok) {
      const parsedErr = await safeReadJson<{ error?: string; message?: string }>(res);
      const rawMsg =
        parsedErr.data?.error ||
        parsedErr.data?.message ||
        parsedErr.parseError ||
        res.statusText;
      const cleanMsg = formatHttpStatusMessage(res.status, redactSecrets(rawMsg));
      recordDiagnostic({
        level: 'error',
        source: 'llm.proxy.stream',
        provider: provider.id,
        model: req.model || provider.defaultModel,
        status: res.status,
        message: cleanMsg,
      });
      onEvent({ type: 'error', status: res.status, message: cleanMsg });
      return;
    }
    await readServerSseStream(res, onEvent, options.signal);
    return;
  }

  // Direct or Bridge SSE streaming (OpenAI-compatible or Anthropic Messages)
  const isAnthropic = provider.protocol === 'anthropic';
  const normalizedBase = normalizeProviderUrl(provider.baseUrl, provider.protocol, provider.id);
  const targetUrl = isAnthropic ? `${normalizedBase}/v1/messages` : `${normalizedBase}/chat/completions`;
  const headers = buildAuthHeaders(provider.id, provider.protocol, cleanKey);
  const chosenModel = (req.model || provider.defaultModel || '').trim() || (provider.id === 'freellmapi' ? 'auto' : '');

  if (!chosenModel) {
    onEvent({
      type: 'error',
      status: 400,
      message: `No model selected for ${provider.label}. Sync /v1/models or enter a custom model ID.`,
    });
    return;
  }

  const body: Record<string, unknown> = isAnthropic
    ? {
        model: chosenModel,
        max_tokens: req.maxTokens || (req.effort === 'max' || req.effort === 'ultra' ? 8192 : req.effort === 'high' ? 4096 : 2048),
        stream: true,
        ...(req.systemInstruction ? { system: req.systemInstruction } : {}),
        ...(req.tools?.length
          ? {
              tools: req.tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.parameters,
              })),
            }
          : {}),
        messages: req.messages.map((m) => {
          if (m.role === 'tool') {
            return {
              role: 'user',
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: m.toolCallId || 'unknown',
                  content: m.content,
                },
              ],
            };
          }
          if (m.role === 'assistant' && m.toolCalls?.length) {
            const blocks: Array<Record<string, unknown>> = [];
            if (m.content) blocks.push({ type: 'text', text: m.content });
            for (const call of m.toolCalls) {
              blocks.push({
                type: 'tool_use',
                id: call.id,
                name: call.name,
                input: call.arguments,
              });
            }
            return { role: 'assistant', content: blocks };
          }
          return { role: m.role, content: m.content || ' ' };
        }),
      }
    : {
        model: chosenModel,
        stream: true,
        ...(typeof req.temperature === 'number' && !shouldStripTemperature(provider.id, chosenModel)
          ? { temperature: req.temperature }
          : {}),
        ...(typeof req.maxTokens === 'number' ? { max_tokens: req.maxTokens } : {}),
        messages: serializeOpenAiCompatMessages(req.messages, {
          systemInstruction: req.systemInstruction,
          model: chosenModel,
          providerId: provider.id,
        }),
        ...(req.tools?.length
          ? {
              tools: req.tools.map((t) => ({
                type: 'function',
                function: { name: t.name, description: t.description, parameters: t.parameters },
              })),
            }
          : {}),
      };

  let res: Response;
  try {
    res = await performDirectOrBridgeFetch(
      provider,
      transport,
      targetUrl,
      { method: 'POST', headers, body },
      options.bridge,
      fetchFn,
      options.signal
    );
  } catch (e) {
    if (options.signal?.aborted) return;
    const diag = diagnoseProviderError({
      provider: provider.id,
      protocol: provider.protocol,
      transport,
      baseUrl: normalizedBase,
      message: e instanceof Error ? e.message : String(e),
    });
    onEvent({ type: 'error', message: diag, hint: diag });
    return;
  }

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    const diag = diagnoseProviderError({
      provider: provider.id,
      protocol: provider.protocol,
      transport,
      baseUrl: normalizedBase,
      status: res.status,
      message: txt.slice(0, 300) || res.statusText,
    });
    onEvent({ type: 'error', status: res.status, message: diag, hint: diag });
    return;
  }

  const servedModel =
    res.headers.get('x-model') ||
    res.headers.get('x-freellmapi-model') ||
    chosenModel;

  onEvent({
    type: 'meta',
    provider: provider.id,
    model: servedModel,
    authBadge: getAuthModeBadge(provider),
  });

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch (e) {
      onEvent({
        type: 'error',
        message: `Malformed JSON response from ${provider.label}: ${e instanceof Error ? e.message : String(e)}`,
      });
      return;
    }
    const parsedBody = isAnthropic
      ? extractNonStreamingAnthropicPayload(rawJson)
      : extractNonStreamingOpenAiPayload(rawJson);
    if (!parsedBody) {
      onEvent({
        type: 'error',
        message: `Unexpected JSON response shape from ${provider.label} (no choices or content blocks).`,
      });
      return;
    }
    if (parsedBody.error) {
      onEvent({
        type: 'error',
        status: parsedBody.error.status,
        code: parsedBody.error.code,
        message: parsedBody.error.message,
      });
      return;
    }
    if (parsedBody.inputTokens !== undefined || parsedBody.outputTokens !== undefined) {
      onEvent({
        type: 'usage',
        inputTokens: parsedBody.inputTokens,
        outputTokens: parsedBody.outputTokens,
      });
    }
    if (parsedBody.thinking) {
      onEvent({ type: 'thinking', delta: parsedBody.thinking });
    }
    if (parsedBody.text) {
      onEvent({ type: 'text', delta: parsedBody.text });
    }
    const jsonCalls: NormalizedToolCall[] = [...parsedBody.toolCalls];
    for (const call of jsonCalls) {
      onEvent({ type: 'tool_call', call });
    }
    if (jsonCalls.length === 0 && req.tools?.length && parsedBody.text) {
      const extracted = extractFallbackToolCalls(parsedBody.text, req.tools.map((t) => t.name));
      for (const call of extracted.calls) {
        onEvent({ type: 'tool_call', call });
      }
    }
    onEvent({
      type: 'done',
      provider: provider.id,
      model: servedModel,
      ...(parsedBody.finishReason ? { finishReason: parsedBody.finishReason } : {}),
    });
    return;
  }

  const reader = res.body?.getReader();
  if (!reader) {
    onEvent({ type: 'error', message: 'Empty stream response from provider.' });
    return;
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let outputText = '';
  let finishReason: string | undefined;
  let streamError: { message: string; status?: number; code?: string } | null = null;
  const emittedToolCalls: NormalizedToolCall[] = [];
  const oaiToolMap = new Map<number, { id: string; name: string; rawArgs: string }>();
  const antToolMap = new Map<number, { id: string; name: string; json: string }>();

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    try {
      const parsed = JSON.parse(data) as Record<string, unknown>;
      const inlineErr = extractInlineStreamError(parsed);
      if (inlineErr) {
        streamError = inlineErr;
        onEvent({
          type: 'error',
          status: inlineErr.status,
          code: inlineErr.code,
          message: inlineErr.message,
        });
        return;
      }
      if (isAnthropic) {
        const type = String(parsed.type || '');
        const idx = Number(parsed.index ?? 0);
        if (type === 'content_block_start') {
          const block = parsed.content_block as Record<string, unknown> | undefined;
          if (block?.type === 'tool_use') {
            antToolMap.set(idx, {
              id: String(block.id || `ant_call_${Date.now()}_${idx}`),
              name: String(block.name || ''),
              json: '',
            });
          }
        } else if (type === 'content_block_delta') {
          const delta = parsed.delta as Record<string, unknown> | undefined;
          if ((delta?.type === 'text_delta' || delta?.type === 'text') && typeof delta.text === 'string') {
            outputText += delta.text;
            onEvent({ type: 'text', delta: delta.text });
          } else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            onEvent({ type: 'thinking', delta: delta.thinking });
          } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            const tracked = antToolMap.get(idx);
            if (tracked) tracked.json += delta.partial_json;
          }
        } else if (type === 'content_block_stop') {
          const tracked = antToolMap.get(idx);
          if (tracked && tracked.name) {
            const call: NormalizedToolCall = {
              id: tracked.id,
              name: tracked.name,
              arguments: repairAndParseJson(tracked.json),
              rawArguments: tracked.json,
            };
            emittedToolCalls.push(call);
            onEvent({ type: 'tool_call', call });
            antToolMap.delete(idx);
          }
        } else if (type === 'message_delta') {
          const delta = parsed.delta as Record<string, unknown> | undefined;
          if (typeof delta?.stop_reason === 'string' && delta.stop_reason) {
            finishReason = delta.stop_reason;
          }
          const usage = parsed.usage as Record<string, number> | undefined;
          if (usage?.output_tokens !== undefined) {
            onEvent({ type: 'usage', outputTokens: usage.output_tokens });
          }
        } else if (type === 'message_start') {
          const msg = parsed.message as Record<string, unknown> | undefined;
          const usage = msg?.usage as Record<string, number> | undefined;
          if (usage?.input_tokens !== undefined) {
            onEvent({ type: 'usage', inputTokens: usage.input_tokens });
          }
        }
      } else {
        if (parsed.usage && typeof parsed.usage === 'object') {
          const u = parsed.usage as Record<string, number>;
          onEvent({
            type: 'usage',
            inputTokens: u.prompt_tokens,
            outputTokens: u.completion_tokens,
          });
        }
        const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
        const first = choices[0] as
          | { delta?: Record<string, unknown>; message?: Record<string, unknown>; finish_reason?: string | null }
          | undefined;
        if (first?.finish_reason) {
          finishReason = String(first.finish_reason);
        }
        const delta = first?.delta || first?.message;
        if (delta) {
          const reasoning =
            typeof delta.reasoning_content === 'string'
              ? delta.reasoning_content
              : typeof delta.reasoning === 'string'
              ? delta.reasoning
              : '';
          if (reasoning) {
            onEvent({ type: 'thinking', delta: reasoning });
          }
          const contentText =
            extractTextFromContent(delta.content) ||
            (typeof delta.text === 'string' ? delta.text : '');
          if (contentText) {
            outputText += contentText;
            onEvent({ type: 'text', delta: contentText });
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const item = tc as Record<string, unknown>;
              const idx = Number(item.index ?? 0);
              const fn = item.function as Record<string, unknown> | undefined;
              const existing = oaiToolMap.get(idx) || {
                id: String(item.id || `oai_call_${Date.now()}_${idx}`),
                name: '',
                rawArgs: '',
              };
              if (typeof item.id === 'string' && item.id) existing.id = item.id;
              if (fn && typeof fn.name === 'string' && fn.name) existing.name += fn.name;
              if (fn && typeof fn.arguments === 'string') existing.rawArgs += fn.arguments;
              oaiToolMap.set(idx, existing);
            }
          }
        } else if (typeof parsed.output_text === 'string' && parsed.output_text) {
          outputText += parsed.output_text;
          onEvent({ type: 'text', delta: parsed.output_text });
        }
      }
    } catch {
      // Ignore partial/malformed SSE chunk
    }
  };

  try {
    while (!options.signal?.aborted) {
      const { done, value } = await readChunkWithAbort(reader, options.signal);
      if (done || options.signal?.aborted) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        processLine(rawLine);
        if (streamError) break;
      }
      if (streamError) break;
    }
    if (!options.signal?.aborted && !streamError) {
      const tail = buffer + decoder.decode();
      if (tail.trim()) {
        for (const rawLine of tail.split('\n')) {
          processLine(rawLine);
          if (streamError) break;
        }
      }
    }
  } finally {
    if (options.signal?.aborted) {
      await reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // Lock already released
    }
  }

  if (options.signal?.aborted || streamError) return;

  for (const [, tc] of Array.from(oaiToolMap.entries()).sort((a, b) => a[0] - b[0])) {
    if (tc.name) {
      const normalized: NormalizedToolCall = {
        id: tc.id,
        name: tc.name,
        arguments: repairAndParseJson(tc.rawArgs),
        rawArguments: tc.rawArgs,
      };
      emittedToolCalls.push(normalized);
      onEvent({ type: 'tool_call', call: normalized });
    }
  }

  // Fallback XML/JSON tool-call parser for FreeLLMAPI/Ollama models without native tool schemas
  if (emittedToolCalls.length === 0 && req.tools?.length && outputText) {
    const allowedNames = req.tools.map((t) => t.name);
    const extracted = extractFallbackToolCalls(outputText, allowedNames);
    for (const call of extracted.calls) {
      emittedToolCalls.push(call);
      onEvent({ type: 'tool_call', call });
    }
  }

  onEvent({
    type: 'done',
    provider: provider.id,
    model: servedModel,
    ...(finishReason ? { finishReason } : {}),
  });
}

async function readChunkWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal?: AbortSignal
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (!signal) {
    return reader.read();
  }
  if (signal.aborted) {
    return { done: true, value: undefined };
  }
  return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
    const onAbort = () => {
      resolve({ done: true, value: undefined });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    reader.read().then(
      (result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

async function readServerSseStream(
  res: Response,
  onEvent: (event: LLMStreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) {
    onEvent({ type: 'error', message: 'Server SSE stream was empty.' });
    return;
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let sawDone = false;
  let sawError = false;
  let sawText = false;
  let sawToolCall = false;

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    try {
      const ev = JSON.parse(payload) as LLMStreamEvent;
      if (ev.type === 'done') sawDone = true;
      else if (ev.type === 'error') sawError = true;
      else if (ev.type === 'text' && ev.delta) sawText = true;
      else if (ev.type === 'tool_call') sawToolCall = true;
      onEvent(ev);
    } catch {
      // Ignore malformed frame
    }
  };

  try {
    while (!signal?.aborted) {
      const { done, value } = await readChunkWithAbort(reader, signal);
      if (done || signal?.aborted) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        processLine(rawLine);
      }
    }
    if (!signal?.aborted) {
      const tail = buffer + decoder.decode();
      if (tail.trim()) {
        for (const rawLine of tail.split('\n')) {
          processLine(rawLine);
        }
      }
    }
  } finally {
    if (signal?.aborted) {
      await reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // Lock already released
    }
  }

  if (!signal?.aborted && !sawDone && !sawError && !sawText && !sawToolCall) {
    onEvent({
      type: 'error',
      message: 'Stream ended unexpectedly before returning any response.',
    });
  }
}

/**
 * Execute a Gemini streaming request across the user's ordered BYOK key pool.
 * - Sends strictly ONE key per request via `x-gemini-api-key` header (never sends the pool).
 * - Never falls back to any server/owner key.
 * - Rotates seamlessly on 429/quota/402/401/403/pre-stream 503/500/timeout.
 * - Never rotates on non-key 400 (thought_signature, schema, safety, context length) or user abort.
 */
async function streamGeminiWithPoolFailover(
  fullReq: LLMStreamRequest,
  fallbackSingleKey: string,
  onEvent: (event: LLMStreamEvent) => void,
  options: DispatchOptions,
  fetchFn: typeof fetch
): Promise<void> {
  const usingExternalPool = Boolean(options.geminiPool);
  const routerHasGeminiKeys =
    !usingExternalPool &&
    getGlobalAiRouter().entries.some((e) => e.providerId === 'gemini');
  let workingPool: GeminiKeyPoolConfig = options.geminiPool
    ? options.geminiPool
    : routerHasGeminiKeys
    ? extractGeminiPoolFromRouter(getGlobalAiRouter())
    : getGlobalGeminiPool();

  const getLatestPoolSnapshot = (): GeminiKeyPoolConfig =>
    usingExternalPool
      ? workingPool
      : routerHasGeminiKeys
      ? extractGeminiPoolFromRouter(getGlobalAiRouter())
      : getGlobalGeminiPool();

  const commitPool = (next: GeminiKeyPoolConfig, opts?: { allowClearSharedOverload?: boolean }) => {
    let toCommit = next;
    if (!usingExternalPool && !opts?.allowClearSharedOverload) {
      const latest = getLatestPoolSnapshot();
      if (latest.sharedModelOverloads) {
        const merged = mergeSharedModelOverloads(latest.sharedModelOverloads, next.sharedModelOverloads);
        if (merged !== next.sharedModelOverloads) {
          toCommit = { ...next, sharedModelOverloads: merged };
        }
      }
    }
    workingPool = toCommit;
    if (usingExternalPool) {
      options.onGeminiPoolChange?.(toCommit);
    } else if (routerHasGeminiKeys) {
      const nextRouter = syncGeminiPoolUpdateIntoRouter(getGlobalAiRouter(), toCommit);
      setGlobalAiRouter(nextRouter, true, true);
      options.onGeminiPoolChange?.(toCommit);
    } else {
      setGlobalGeminiPool(toCommit);
      options.onGeminiPoolChange?.(toCommit);
    }
  };

  const emitFailover = (ev: GeminiFailoverEvent) => {
    if (!usingExternalPool) {
      emitGeminiFailoverEvent(ev);
    }
    options.onGeminiFailover?.(ev);
  };

  // Single-key compatibility path (e.g. direct caller with no pool populated yet)
  if (workingPool.keys.length === 0) {
    if (!fallbackSingleKey) {
      onEvent({
        type: 'error',
        status: 401,
        message:
          "Connect your own free Gemini API key in Connected Accounts to use Gemini. The app owner's key is disabled so every user uses their own quota.",
        hint: 'Click "Get Free Gemini API Key" to create one at aistudio.google.com, or switch to FreeLLMAPI / Ollama.',
      });
      return;
    }
    const res = await fetchFn('/api/llm/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-gemini-api-key': fallbackSingleKey,
      },
      body: JSON.stringify({ ...fullReq, apiKey: undefined }),
      signal: options.signal,
    });
    if (!res.ok) {
      const parsedErr = await safeReadJson<{ error?: string; message?: string }>(res);
      const rawMsg =
        parsedErr.data?.error ||
        parsedErr.data?.message ||
        parsedErr.parseError ||
        res.statusText;
      const cleanMsg = formatHttpStatusMessage(res.status, redactSecrets(rawMsg, [fallbackSingleKey]));
      recordDiagnostic({
        level: 'error',
        source: 'llm.gemini.single',
        provider: 'gemini',
        model: fullReq.model,
        status: res.status,
        message: cleanMsg,
      }, [fallbackSingleKey]);
      onEvent({ type: 'error', status: res.status, message: cleanMsg });
      return;
    }
    await readServerSseStream(res, onEvent, options.signal);
    return;
  }

  const modelId = (fullReq.model || '').trim() || undefined;
  if (options.bypassSharedModelCooldown && modelId) {
    const cleared = clearSharedModelOverload(workingPool, modelId);
    if (cleared !== workingPool) {
      commitPool(cleared, { allowClearSharedOverload: true });
    }
  }
  const { candidates, refreshedPool } = selectCandidateKeys(workingPool, Date.now(), modelId);
  if (refreshedPool !== workingPool) {
    commitPool(refreshedPool);
  }

  const maybeTryFreeLlmFallback = async (reasonMsg: string): Promise<boolean> => {
    if (!workingPool.autoFallbackToFreeLlm) return false;
    const freeProvider = options.allProviders?.find(
      (p) => p.id === 'freellmapi' && p.enabled
    );
    if (!freeProvider) return false;
    onEvent({
      type: 'meta',
      provider: freeProvider.id,
      model: freeProvider.defaultModel || 'auto',
      fallbackFrom: 'gemini-pool-exhausted',
      authBadge: 'Fallback · FreeLLMAPI (gateway pricing)',
    });
    onEvent({
      type: 'thinking',
      delta: `[Auto-Fallback] ${reasonMsg} Switched to FreeLLMAPI (pricing depends on your gateway config).\n`,
    });
    await dispatchProviderRequest(
      'stream',
      freeProvider,
      {
        req: {
          model: freeProvider.defaultModel || 'auto',
          systemInstruction: fullReq.systemInstruction,
          messages: fullReq.messages,
          tools: fullReq.tools,
          effort: fullReq.effort,
          temperature: fullReq.temperature,
          maxTokens: fullReq.maxTokens,
        },
        onEvent,
      },
      {
        bridge: options.bridge,
        allProviders: options.allProviders,
        fetchImpl: options.fetchImpl,
        signal: options.signal,
      }
    );
    return true;
  };

  if (candidates.length === 0) {
    const nowMs = Date.now();
    const cooldownStatus = getEarliestModelCooldown(workingPool, modelId, nowMs);
    const sharedOverload = cooldownStatus.sharedModelOverload;
    if (sharedOverload) {
      const healthyCount = cooldownStatus.healthyKeyCount ?? cooldownStatus.enabled;
      const msg = formatSharedOverloadBannerMessage({
        modelId,
        healthyKeyCount: healthyCount,
        cooldownUntil: sharedOverload.cooldownUntil,
      });
      emitFailover({
        timestamp: nowMs,
        fromKeyId: 'model',
        fromLabel: modelId || 'Gemini',
        status: sharedOverload.status || 503,
        code: 'MODEL_OVERLOADED',
        modelId,
        reason: msg,
        exhaustedAll: true,
        isOverload: true,
        sharedModelCooldown: true,
        earliestResetMs: sharedOverload.cooldownUntil,
      });
      onEvent({
        type: 'error',
        status: sharedOverload.status || 503,
        code: 'MODEL_OVERLOADED',
        message: msg,
        retryAfter: sharedOverload.retryDelay,
        hint: `This is a Google model-capacity issue on ${modelId || 'this model'}, not exhausted quota. Switch model manually or retry after cooldown ends.`,
      });
      return;
    }

    const waitStr =
      cooldownStatus.earliestResetMs && cooldownStatus.earliestResetMs > nowMs
        ? ` Earliest cooldown ends in ${formatCooldownRemaining(cooldownStatus.earliestResetMs, nowMs)}.`
        : '';
    const msg =
      cooldownStatus.enabled === 0
        ? 'No enabled Gemini API keys found. Add or enable a key in Connected Accounts.'
        : cooldownStatus.isOverloadedOnly || cooldownStatus.isUnavailableOnly
        ? formatGeminiExhaustedMessage({
            eligibleCount: cooldownStatus.enabled,
            modelId,
            isOverload: cooldownStatus.isOverloadedOnly,
            isServiceUnavailable: cooldownStatus.isUnavailableOnly,
            earliestResetMs: cooldownStatus.earliestResetMs,
            nowMs,
          })
        : cooldownStatus.enabled === 1
        ? `1/1 eligible Gemini key is currently cooling down for ${modelId || 'this model'}.${waitStr}`
        : `All ${cooldownStatus.enabled} Gemini keys are currently cooling down for ${modelId || 'this model'}.${waitStr}`;
    emitFailover({
      timestamp: nowMs,
      fromKeyId: 'pool',
      fromLabel: 'Gemini Pool',
      modelId,
      reason: msg,
      exhaustedAll: true,
      isOverload: cooldownStatus.isOverloadedOnly,
      isServiceUnavailable: cooldownStatus.isUnavailableOnly,
      earliestResetMs: cooldownStatus.earliestResetMs,
    });
    if (cooldownStatus.enabled > 0 && (await maybeTryFreeLlmFallback(msg))) {
      return;
    }
    onEvent({
      type: 'error',
      status:
        cooldownStatus.enabled === 0
          ? 401
          : cooldownStatus.isOverloadedOnly || cooldownStatus.isUnavailableOnly
          ? 503
          : 429,
      message: msg,
      hint:
        cooldownStatus.isOverloadedOnly || cooldownStatus.isUnavailableOnly
          ? 'This is a temporary upstream service issue on the selected model, not an exhausted API key. Try again shortly or switch models manually.'
          : 'Switch to another Gemini model, reset key cooldowns, or switch to FreeLLMAPI / Ollama.',
    });
    return;
  }

  const DEFAULT_GEMINI_KEY_ATTEMPT_TIMEOUT_MS = 30_000;
  const DEFAULT_GEMINI_TOTAL_BUDGET_MS = 75_000;
  const DEFAULT_GEMINI_MAX_KEY_ATTEMPTS = 6;
  const attemptTimeoutMs =
    typeof options.geminiAttemptTimeoutMs === 'number' && options.geminiAttemptTimeoutMs > 0
      ? options.geminiAttemptTimeoutMs
      : DEFAULT_GEMINI_KEY_ATTEMPT_TIMEOUT_MS;
  const totalBudgetMs =
    typeof options.geminiTotalBudgetMs === 'number' && options.geminiTotalBudgetMs > 0
      ? options.geminiTotalBudgetMs
      : DEFAULT_GEMINI_TOTAL_BUDGET_MS;
  const maxAttempts =
    typeof options.geminiMaxKeyAttempts === 'number' && options.geminiMaxKeyAttempts > 0
      ? Math.max(1, Math.floor(options.geminiMaxKeyAttempts))
      : DEFAULT_GEMINI_MAX_KEY_ATTEMPTS;

  const requestStartMs = Date.now();
  const cappedCandidates = candidates.slice(0, maxAttempts);
  // Keep exact requested model unchanged — never silently substitute Hydrogen to Helium.
  const payloadToSend = { ...fullReq, apiKey: undefined };
  let lastErrorMsg = '';
  let lastStatus: number | undefined;
  let lastCode: string | undefined;
  let lastHint: string | undefined;
  let lastRetryAfter: string | undefined;
  let lastDiagnostic: UpstreamErrorDiagnostic | undefined;
  let attemptedCount = 0;
  let overloadFailures = 0;
  let unavailableFailures = 0;
  let budgetExhausted = false;

  // Independent overall request deadline spanning ALL key attempts and the full active stream.
  // Unlike the per-attempt first-byte timer, this timer is NOT cleared on first thinking/text/tool event.
  const requestController = new AbortController();
  const onUserAbort = () => requestController.abort(options.signal?.reason);
  if (options.signal) {
    if (options.signal.aborted) {
      return;
    }
    options.signal.addEventListener('abort', onUserAbort, { once: true });
  }
  let totalBudgetTimedOut = false;
  let totalBudgetTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    totalBudgetTimedOut = true;
    requestController.abort(
      new Error(`Overall request deadline (${Math.round(totalBudgetMs / 1000)}s) exceeded for ${modelId || 'Gemini'}.`)
    );
  }, totalBudgetMs);
  const clearTotalBudgetTimer = () => {
    if (totalBudgetTimer) {
      clearTimeout(totalBudgetTimer);
      totalBudgetTimer = undefined;
    }
  };

  try {
    for (let i = 0; i < cappedCandidates.length; i++) {
      if (options.signal?.aborted) return;

      // Re-check shared model-overload cooldown before each attempt so concurrent requests
      // immediately stop rotating the moment any sibling request detects explicit 503 high demand.
      const latestPoolView = getLatestPoolSnapshot();
      const activeSharedNow = modelId
        ? getActiveSharedModelOverload(latestPoolView, modelId, Date.now())
        : undefined;
      if (activeSharedNow && !(options.bypassSharedModelCooldown && i === 0)) {
        const nowMs = Date.now();
        const st = getEarliestModelCooldown(latestPoolView, modelId, nowMs);
        const healthyCount = st.healthyKeyCount ?? st.enabled;
        const msg = formatSharedOverloadBannerMessage({
          modelId,
          healthyKeyCount: healthyCount,
          cooldownUntil: activeSharedNow.cooldownUntil,
        });
        emitFailover({
          timestamp: nowMs,
          fromKeyId: 'model',
          fromLabel: modelId || 'Gemini',
          status: activeSharedNow.status || 503,
          code: 'MODEL_OVERLOADED',
          modelId,
          reason: msg,
          exhaustedAll: true,
          isOverload: true,
          sharedModelCooldown: true,
          earliestResetMs: activeSharedNow.cooldownUntil,
        });
        onEvent({
          type: 'error',
          status: activeSharedNow.status || 503,
          code: 'MODEL_OVERLOADED',
          message: msg,
          retryAfter: activeSharedNow.retryDelay,
          hint: `This is a Google model-capacity issue on ${modelId || 'this model'}, not exhausted quota. Switch model manually or retry after cooldown ends.`,
        });
        return;
      }

      const elapsedMs = Date.now() - requestStartMs;
      const remainingBudgetMs = totalBudgetMs - elapsedMs;
      if (totalBudgetTimedOut || remainingBudgetMs <= 0) {
        budgetExhausted = true;
        break;
      }

      const candidate = cappedCandidates[i];
      const nextCandidate = cappedCandidates[i + 1];
      const keyNum = candidate.priorityOrder + 1;
      const nextKeyNum = nextCandidate ? nextCandidate.priorityOrder + 1 : undefined;
      const keyDisplay = candidate.label || `Key #${keyNum}`;
      const nextDisplay = nextCandidate ? nextCandidate.label || `Key #${nextKeyNum}` : undefined;
      attemptedCount++;

      let emittedAnyVisible = false;
      let emittedAnyThinking = false;
      let attemptError: {
        message: string;
        status?: number;
        code?: string;
        hint?: string;
        retryAfter?: string;
        diagnostic?: typeof lastDiagnostic;
      } | null = null;
      const bufferedEvents: LLMStreamEvent[] = [];

      const effectiveFirstByteTimeoutMs = Math.max(1, Math.min(attemptTimeoutMs, remainingBudgetMs));
      const attemptController = new AbortController();
      const onRequestAbort = () => attemptController.abort(requestController.signal.reason);
      if (requestController.signal.aborted) {
        attemptController.abort(requestController.signal.reason);
      } else {
        requestController.signal.addEventListener('abort', onRequestAbort, { once: true });
      }
      let firstByteTimedOut = false;
      let firstByteTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
        firstByteTimedOut = true;
        attemptController.abort(
          new Error(`First-byte timeout after ${Math.round(effectiveFirstByteTimeoutMs / 1000)}s waiting for ${modelId || 'Gemini'}.`)
        );
      }, effectiveFirstByteTimeoutMs);
      const clearFirstByteTimer = () => {
        if (firstByteTimer) {
          clearTimeout(firstByteTimer);
          firstByteTimer = undefined;
        }
      };

      const forwardOrBuffer = (ev: LLMStreamEvent) => {
        if (ev.type === 'text' || ev.type === 'thinking' || ev.type === 'tool_call') {
          // Clear ONLY the per-attempt first-byte timer; totalBudgetTimer remains active until completion.
          clearFirstByteTimer();
        }
        if (ev.type === 'text' || ev.type === 'tool_call') {
          emittedAnyVisible = true;
        } else if (ev.type === 'thinking') {
          emittedAnyThinking = true;
        }
        if (
          options.resetOnMidStreamFailover &&
          (ev.type === 'text' || ev.type === 'thinking' || ev.type === 'tool_call' || ev.type === 'raw_steps' || ev.type === 'done')
        ) {
          bufferedEvents.push(ev);
        } else {
          onEvent(ev);
        }
      };

      try {
        const res = await fetchFn('/api/llm/stream', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-gemini-api-key': sanitizeApiKey(candidate.apiKey),
          },
          body: JSON.stringify(payloadToSend),
          signal: attemptController.signal,
        });

        if (!res.ok) {
          clearFirstByteTimer();
          const parsedErr = await safeReadJson<{ error?: string; code?: string; hint?: string }>(res);
          const msg = parsedErr.data?.error || parsedErr.parseError || formatHttpStatusMessage(res.status, res.statusText);
          recordDiagnostic({
            level: 'error',
            source: 'llm:gemini',
            provider: 'gemini',
            model: fullReq.model,
            status: res.status,
            message: redactSecrets(msg, [candidate.apiKey]),
          });
          attemptError = {
            status: res.status,
            code: parsedErr.data?.code,
            message: msg,
            hint: parsedErr.data?.hint,
            retryAfter: res.headers?.get?.('retry-after') || undefined,
          };
        } else {
          await readServerSseStream(
            res,
            (ev) => {
              if (ev.type === 'error') {
                clearFirstByteTimer();
                attemptError = {
                  status: ev.status,
                  code: ev.code,
                  message: ev.message,
                  hint: ev.hint,
                  retryAfter: ev.retryAfter || ev.diagnostic?.retryAfter || ev.diagnostic?.retryDelay,
                  diagnostic: ev.diagnostic,
                };
                return;
              }
              forwardOrBuffer(ev);
            },
            attemptController.signal
          );
        }
      } catch (e) {
        if (options.signal?.aborted) {
          return;
        }
        if (totalBudgetTimedOut) {
          const secs = Math.max(1, Math.round(totalBudgetMs / 1000));
          attemptError = {
            status: 504,
            code: 'DEADLINE_EXCEEDED',
            message: `Overall request deadline (${secs}s) exceeded for ${modelId || 'Gemini'} on ${keyDisplay}.`,
          };
        } else if (firstByteTimedOut) {
          const secs = Math.max(1, Math.round(effectiveFirstByteTimeoutMs / 1000));
          attemptError = {
            status: 504,
            code: 'DEADLINE_EXCEEDED',
            message: `Timed out after ${secs}s waiting for ${modelId || 'Gemini'} on ${keyDisplay}.`,
          };
        } else {
          attemptError = {
            message: e instanceof Error ? e.message : String(e),
          };
        }
      } finally {
        clearFirstByteTimer();
        requestController.signal.removeEventListener('abort', onRequestAbort);
      }

      if (options.signal?.aborted) return;

      if (!attemptError && totalBudgetTimedOut) {
        const secs = Math.max(1, Math.round(totalBudgetMs / 1000));
        attemptError = {
          status: 504,
          code: 'DEADLINE_EXCEEDED',
          message: `Overall request deadline (${secs}s) exceeded for ${modelId || 'Gemini'} on ${keyDisplay}.`,
        };
      } else if (!attemptError && firstByteTimedOut) {
        const secs = Math.max(1, Math.round(effectiveFirstByteTimeoutMs / 1000));
        attemptError = {
          status: 504,
          code: 'DEADLINE_EXCEEDED',
          message: `Timed out after ${secs}s waiting for ${modelId || 'Gemini'} on ${keyDisplay}.`,
        };
      }

      if (!attemptError) {
        // Flush buffered Brain/JSON events once stream completed cleanly
        for (const ev of bufferedEvents) {
          onEvent(ev);
        }
        // Ordinary stream success must NOT erase a newer shared model cooldown recorded by a concurrent request.
        commitPool(markKeySuccess(workingPool, candidate.id, Date.now(), true, modelId));
        return;
      }

      const scrubbedMsg = scrubPoolSecrets(attemptError.message, workingPool);
      lastErrorMsg = scrubbedMsg;
      lastStatus = attemptError.status;
      lastCode = attemptError.code;
      lastHint = attemptError.hint;
      lastRetryAfter = attemptError.retryAfter;
      lastDiagnostic = attemptError.diagnostic
        ? {
            ...attemptError.diagnostic,
            message: scrubPoolSecrets(attemptError.diagnostic.message, workingPool),
          }
        : undefined;

      const classification = classifyGeminiKeyError({
        status: attemptError.status,
        message: scrubbedMsg,
        modelId,
        aborted: options.signal?.aborted,
        retryAfterHeader: attemptError.retryAfter || attemptError.diagnostic?.retryDelay,
        priorFailCount: candidate.failCount,
      });

      if (classification.kind === 'model_overload') overloadFailures++;
      if (classification.kind === 'service_unavailable') unavailableFailures++;

      // Non-key errors (400 thought_signature, invalid schema, safety, context length, user abort): DO NOT rotate!
      if (!classification.rotate) {
        if (options.resetOnMidStreamFailover) {
          for (const ev of bufferedEvents) {
            if (ev.type !== 'done') onEvent(ev);
          }
        }
        onEvent({
          type: 'error',
          status: attemptError.status,
          code: lastCode,
          message: scrubbedMsg,
          hint: attemptError.hint,
          retryAfter: lastRetryAfter,
          diagnostic: lastDiagnostic,
        });
        return;
      }

      // Explicit Google HTTP 503 model-capacity overload (high demand):
      // Pause ONLY this model across the pool immediately, keep EVERY API key enabled & healthy,
      // and DO NOT rotate through additional keys.
      if (
        classification.kind === 'model_overload' &&
        classification.sharedModelScope &&
        attemptError.status === 503 &&
        modelId
      ) {
        const nowMs = Date.now();
        const nextPool = recordSharedModelOverload(workingPool, {
          modelId,
          status: 503,
          message: scrubbedMsg,
          retryAfterHeader: attemptError.retryAfter || attemptError.diagnostic?.retryDelay,
          nowMs,
        });
        commitPool(nextPool);
        const st = getEarliestModelCooldown(nextPool, modelId, nowMs);
        const shared = st.sharedModelOverload;
        const healthyCount = st.healthyKeyCount ?? st.enabled;
        const cooldownUntil = shared?.cooldownUntil ?? classification.cooldownUntil ?? nowMs + 15_000;
        const msg = formatSharedOverloadBannerMessage({
          modelId,
          healthyKeyCount: healthyCount,
          cooldownUntil,
        });
        emitFailover({
          timestamp: nowMs,
          fromKeyId: candidate.id,
          fromLabel: keyDisplay,
          status: attemptError.status ?? 503,
          code: 'MODEL_OVERLOADED',
          modelId,
          reason: msg,
          exhaustedAll: true,
          isOverload: true,
          sharedModelCooldown: true,
          earliestResetMs: cooldownUntil,
          diagnostic: lastDiagnostic,
        });
        onEvent({
          type: 'error',
          status: attemptError.status ?? 503,
          code: 'MODEL_OVERLOADED',
          message: msg,
          hint: `Your ${healthyCount} API ${healthyCount === 1 ? 'key remains' : 'keys remain'} healthy (not exhausted quota). Other Gemini models remain available, or retry ${modelId} after cooldown ends.`,
          retryAfter: shared?.retryDelay || lastRetryAfter,
          diagnostic: lastDiagnostic,
        });
        return;
      }

      // Concurrent guard: if a sibling request recorded a shared model overload while this
      // attempt was in flight, do not mark this key failed or rotate to another key.
      const siblingPoolView = getLatestPoolSnapshot();
      const siblingShared = modelId
        ? getActiveSharedModelOverload(siblingPoolView, modelId, Date.now())
        : undefined;
      if (siblingShared && !(options.bypassSharedModelCooldown && i === 0)) {
        const nowMs = Date.now();
        const st = getEarliestModelCooldown(siblingPoolView, modelId, nowMs);
        const healthyCount = st.healthyKeyCount ?? st.enabled;
        const msg = formatSharedOverloadBannerMessage({
          modelId,
          healthyKeyCount: healthyCount,
          cooldownUntil: siblingShared.cooldownUntil,
        });
        emitFailover({
          timestamp: nowMs,
          fromKeyId: 'model',
          fromLabel: modelId || 'Gemini',
          status: siblingShared.status || 503,
          code: 'MODEL_OVERLOADED',
          modelId,
          reason: msg,
          exhaustedAll: true,
          isOverload: true,
          sharedModelCooldown: true,
          earliestResetMs: siblingShared.cooldownUntil,
        });
        onEvent({
          type: 'error',
          status: siblingShared.status || 503,
          code: 'MODEL_OVERLOADED',
          message: msg,
          retryAfter: siblingShared.retryDelay,
          hint: `This is a Google model-capacity issue on ${modelId || 'this model'}, not exhausted quota. Switch model manually or retry after cooldown ends.`,
        });
        return;
      }

      // Rotate key: record failure & cooldown/status (independent per-project failover for 429/401/403/402/general 503)
      commitPool(markKeyFailure(workingPool, candidate.id, classification, scrubbedMsg, attemptError.status, Date.now(), modelId));

      // Never restart after user-visible text, tool_call, or live thinking has already been emitted —
      // doing so would duplicate or interleave partial output from separate attempts.
      if ((emittedAnyVisible || emittedAnyThinking) && !options.resetOnMidStreamFailover) {
        const deadlineLabel = totalBudgetTimedOut ? 'overall deadline exceeded' : classification.label;
        const partialNote = emittedAnyVisible
          ? 'Partial output was preserved'
          : 'Stream stopped after thinking output without retrying to avoid duplicates';
        emitFailover({
          timestamp: Date.now(),
          fromKeyId: candidate.id,
          fromLabel: keyDisplay,
          toKeyId: nextCandidate?.id,
          toLabel: nextDisplay,
          status: attemptError.status,
          code: lastCode,
          modelId,
          diagnostic: lastDiagnostic,
          reason: `${keyDisplay} dropped mid-stream (${deadlineLabel}). ${partialNote}${nextDisplay ? `; next request will use ${nextDisplay}` : ''}.`,
        });
        onEvent({
          type: 'error',
          status: attemptError.status,
          code: lastCode,
          message: `Stream interrupted mid-response on ${keyDisplay} (${deadlineLabel}). ${partialNote} — click Retry to try again on ${nextDisplay || 'another key'}.`,
          hint: totalBudgetTimedOut
            ? `The request hit its overall time limit while streaming ${modelId || 'Gemini'}. Retry or try again shortly.`
            : classification.hint,
          retryAfter: lastRetryAfter,
          diagnostic: lastDiagnostic,
        });
        return;
      }

      const budgetLeftAfterFailure = totalBudgetMs - (Date.now() - requestStartMs);
      if (totalBudgetTimedOut || budgetLeftAfterFailure <= 0) {
        budgetExhausted = true;
        break;
      }

      if (nextCandidate) {
        emitFailover({
          timestamp: Date.now(),
          fromKeyId: candidate.id,
          fromLabel: keyDisplay,
          toKeyId: nextCandidate.id,
          toLabel: nextDisplay,
          status: attemptError.status,
          code: lastCode,
          modelId,
          diagnostic: lastDiagnostic,
          reason: `${keyDisplay} hit ${classification.label} → switched to ${nextDisplay}`,
        });
        continue;
      }
    }
  } finally {
    clearTotalBudgetTimer();
    if (options.signal) {
      options.signal.removeEventListener('abort', onUserAbort);
    }
  }

  if (options.signal?.aborted) return;

  // Every attempted candidate in this pass failed with a rotatable error (or overall deadline expired)
  const nowMs = Date.now();
  const cooldownStatus = getEarliestModelCooldown(workingPool, modelId, nowMs);
  const allOverloaded = attemptedCount > 0 && overloadFailures === attemptedCount;
  const allUnavailable = attemptedCount > 0 && unavailableFailures === attemptedCount;
  const baseMsg = formatGeminiExhaustedMessage({
    eligibleCount: attemptedCount,
    lastErrorMsg,
    modelId,
    isOverload: allOverloaded,
    isServiceUnavailable: allUnavailable,
    earliestResetMs: cooldownStatus.earliestResetMs,
    nowMs,
  });
  const finalMsg = budgetExhausted
    ? `${baseMsg} Stopped after ${Math.max(1, Math.round(totalBudgetMs / 1000))}s overall request deadline.`
    : baseMsg;
  emitFailover({
    timestamp: nowMs,
    fromKeyId: cappedCandidates[Math.max(0, attemptedCount - 1)]?.id || 'pool',
    fromLabel: cappedCandidates[Math.max(0, attemptedCount - 1)]?.label || 'Gemini Pool',
    status: budgetExhausted ? 504 : lastStatus,
    code: budgetExhausted ? 'DEADLINE_EXCEEDED' : lastCode,
    modelId,
    reason: finalMsg,
    exhaustedAll: true,
    isOverload: allOverloaded,
    isServiceUnavailable: allUnavailable,
    earliestResetMs: cooldownStatus.earliestResetMs,
    diagnostic: lastDiagnostic,
  });

  if (!budgetExhausted && (await maybeTryFreeLlmFallback(finalMsg))) {
    return;
  }

  onEvent({
    type: 'error',
    status: budgetExhausted ? 504 : lastStatus || (allOverloaded || allUnavailable ? 503 : 429),
    code: budgetExhausted ? 'DEADLINE_EXCEEDED' : lastCode,
    message: finalMsg,
    hint:
      budgetExhausted
        ? `The overall request deadline was reached for ${modelId || 'Gemini'}. Your API keys are not exhausted — click Retry or try again shortly.`
        : lastHint ||
          (allOverloaded || allUnavailable
            ? 'Temporary upstream issue on this model — your API keys are not exhausted. Retry shortly or switch models manually.'
            : 'Switch to another Gemini model, reset key cooldowns, or switch to FreeLLMAPI.'),
    retryAfter: lastRetryAfter,
    diagnostic: lastDiagnostic,
  });
}

export async function streamClaudeCliViaBridge(
  provider: ProviderConfig,
  req: Omit<LLMStreamRequest, 'provider' | 'protocol' | 'baseUrl' | 'apiKey'> & { pluginDirs?: string[]; root?: string },
  onEvent: (event: LLMStreamEvent) => void,
  bridge?: BridgeConfig,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch
): Promise<void> {
  if (!bridge?.url || !bridge?.token || !bridge.connected) {
    onEvent({
      type: 'error',
      message: 'Local Companion Bridge is not connected. Start companion-bridge.mjs and connect in Settings to use your official local Claude Code CLI.',
    });
    return;
  }
  const lastUser = [...req.messages].reverse().find((m) => m.role === 'user')?.content || '';
  const endpoint = `${bridge.url.replace(/\/+$/, '')}/claude-cli/run`;
  let res: Response;
  try {
    res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bridge.token.trim()}`,
      },
      body: JSON.stringify({
        prompt: lastUser,
        model: req.model || provider.defaultModel || undefined,
        claudeConfigDir: provider.claudeConfigDir || undefined,
        effort: req.effort,
        root: req.root,
        pluginDirs: req.pluginDirs,
      }),
      signal,
    });
  } catch (e) {
    onEvent({ type: 'error', message: `Could not reach Bridge /claude-cli/run: ${e instanceof Error ? e.message : String(e)}` });
    return;
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    onEvent({ type: 'error', status: res.status, message: txt || `Bridge HTTP ${res.status}` });
    return;
  }
  const backendDisplay = getClaudeBackendDisplay(bridge);
  onEvent({
    type: 'meta',
    provider: 'claude',
    model: req.model || 'claude-cli',
    authBadge: backendDisplay.isCustom
      ? `Claude CLI (${bridge.claudeCustomBaseOrigin || 'custom'})`
      : 'Claude CLI Account',
  });
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = '';
  let streamedAny = false;

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    try {
      const frame = JSON.parse(payload) as {
        type?: string;
        text?: string;
        message?: string;
        data?: Record<string, unknown>;
      };
      if (frame.type === 'error') {
        if (!isHarmlessClaudeCliNotice(frame.message)) {
          onEvent({ type: 'error', message: frame.message || 'Claude CLI error' });
        }
      } else if (frame.type === 'cli_text' && frame.text) {
        streamedAny = true;
        onEvent({ type: 'text', delta: frame.text + '\n' });
      } else if (frame.type === 'cli_event' && frame.data) {
        const ev = frame.data;
        if (ev.type === 'stream_event') {
          const inner = ev.event as { delta?: { type?: string; text?: string; thinking?: string } } | undefined;
          if (inner?.delta?.type === 'text_delta' && inner.delta.text) {
            streamedAny = true;
            onEvent({ type: 'text', delta: inner.delta.text });
          } else if (inner?.delta?.type === 'thinking_delta' && inner.delta.thinking) {
            onEvent({ type: 'thinking', delta: inner.delta.thinking });
          }
        } else if (ev.type === 'assistant' && !streamedAny) {
          const msg = ev.message as { content?: Array<{ type?: string; text?: string }> } | undefined;
          for (const block of msg?.content || []) {
            if (block.type === 'text' && block.text) {
              streamedAny = true;
              onEvent({ type: 'text', delta: block.text });
            }
          }
        } else if (ev.type === 'result') {
          if (ev.is_error) {
            const resultStr = String(ev.result || 'Claude CLI returned an error.');
            if (!isHarmlessClaudeCliNotice(resultStr)) {
              onEvent({ type: 'error', message: resultStr });
            }
          } else if (!streamedAny && typeof ev.result === 'string' && ev.result) {
            onEvent({ type: 'text', delta: ev.result });
          }
          const usage = ev.usage as Record<string, number> | undefined;
          if (usage) {
            onEvent({
              type: 'usage',
              inputTokens: usage.input_tokens,
              outputTokens: usage.output_tokens,
            });
          }
        }
      }
    } catch {
      // Ignore unparseable line
    }
  };

  try {
    while (!signal?.aborted) {
      const { done, value } = await readChunkWithAbort(reader, signal);
      if (done || signal?.aborted) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        processLine(rawLine);
      }
    }
    if (!signal?.aborted) {
      const tail = buffer + decoder.decode();
      if (tail.trim()) {
        for (const rawLine of tail.split('\n')) {
          processLine(rawLine);
        }
      }
    }
  } finally {
    if (signal?.aborted) {
      await reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // Lock already released
    }
  }
  onEvent({ type: 'done', provider: 'claude', model: req.model || 'claude-cli' });
}

/**
 * Convenience wrapper used by MultiAIChat, CompareArena, and ClaudeCodeTerminal.
 */
export async function streamLLM(
  providerConfig: ProviderConfig,
  req: Omit<LLMStreamRequest, 'provider' | 'protocol' | 'baseUrl' | 'apiKey'>,
  callbacks: StreamCallbacks,
  options?: {
    bridge?: BridgeConfig;
    allProviders?: ProviderConfig[];
    resetOnMidStreamFailover?: boolean;
    onAiRouterFailover?: (event: RouterFailoverEvent) => void;
    onAiRouterAttempt?: (info: {
      providerId: RouterProviderId;
      providerLabel: string;
      model: string;
      attemptIndex: number;
    }) => void;
  }
): Promise<void> {
  return dispatchProviderRequest(
    'stream',
    providerConfig,
    { req, onEvent: callbacks.onEvent },
    {
      bridge: options?.bridge,
      allProviders: options?.allProviders,
      signal: callbacks.signal,
      resetOnMidStreamFailover: options?.resetOnMidStreamFailover,
      onAiRouterFailover: options?.onAiRouterFailover,
      onAiRouterAttempt: options?.onAiRouterAttempt,
    }
  );
}

/**
 * Probes transports in recommended order for FreeLLMAPI & Ollama:
 * 1. Companion Bridge /proxy (if configured)
 * 2. Server Proxy (only when app is running on localhost)
 * 3. Browser Direct Fetch
 */
export async function autoDetectWorkingTransport(
  provider: ProviderConfig,
  bridge?: BridgeConfig
): Promise<{
  found: boolean;
  transport?: TransportMode;
  models: string[];
  catalog?: ModelCatalogEntry[];
  latencyMs?: number;
  summary: string;
}> {
  const candidates: TransportMode[] = [];
  if (bridge?.url && bridge?.token) candidates.push('bridge');
  if (!isAppHostedRemotely() || !isLoopbackUrl(provider.baseUrl)) candidates.push('proxy');
  candidates.push('direct');

  const errors: string[] = [];
  for (const transport of candidates) {
    const res = await dispatchProviderRequest('test', provider, undefined, {
      bridge,
      overrideTransport: transport,
    });
    if (res.ok) {
      let models = res.models || [];
      let catalog = res.catalog;
      if (models.length === 0) {
        const fetched = await dispatchProviderRequest('models', provider, undefined, {
          bridge,
          overrideTransport: transport,
        });
        if (fetched.ok) {
          models = fetched.models;
          catalog = fetched.catalog;
        }
      }
      return {
        found: true,
        transport,
        models,
        catalog,
        latencyMs: res.latencyMs,
        summary: `Connected via ${transport === 'bridge' ? 'Local Companion Bridge' : transport === 'direct' ? 'Browser Direct Fetch' : 'Server Proxy'} (${res.latencyMs}ms, ${models.length} models).`,
      };
    }
    errors.push(`${transport}: ${res.error || 'failed'}`);
  }

  return {
    found: false,
    models: [],
    summary: `No working transport detected. ${errors.join(' | ')}`,
  };
}

/**
 * Test a single AI Router entry using its exact authenticated endpoint:
 * - Gemini: native /api/llm/test with x-gemini-api-key
 * - Cloudflare Workers AI: GET /client/v4/accounts/{accountId}/ai/models/search (NOT GET /ai/v1/models which returns 7001!)
 * - OpenRouter: GET /api/v1/key (NOT public /models!) and reads free_model_daily_requests
 * - NVIDIA NIM: minimal 1-token POST /chat/completions probe distinguishing 401/403/404/410
 * - Cohere: GET https://api.cohere.com/v1/models (preserving chat on api.cohere.ai/compatibility/v1)
 * - Custom: direct HTTPS or Companion Bridge loopback /models
 */
function extractReadableErrorMessage(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as { error?: string | { message?: string }; message?: string; detail?: string };
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim();
    if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
      return parsed.error.message.trim();
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
    if (typeof parsed.detail === 'string' && parsed.detail.trim()) return parsed.detail.trim();
  } catch {
    // Non-JSON text body; return trimmed text as-is
  }
  return trimmed;
}

export async function testRouterEntry(
  entry: RouterKeyEntry,
  options?: {
    bridge?: BridgeConfig;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    probeMode?: 'catalog' | 'inference';
  }
): Promise<DispatchTestResult> {
  const fetchFn = options?.fetchImpl || fetch;
  const start = Date.now();
  const preset = getRouterPreset(entry.providerId);
  const cleanKey = sanitizeApiKey(entry.apiKey);

  // Reject empty or corrupted/unreadable keys immediately without sending blank headers
  if (entry.providerId !== 'custom' && !cleanKey) {
    return {
      ok: false,
      status: 401,
      latencyMs: 0,
      error: `Saved key is empty or unreadable — re-enter key for ${preset.shortName}.`,
      transportUsed: 'proxy',
    };
  }

  if (entry.providerId === 'gemini') {
    try {
      const res = await fetchFn('/api/llm/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-gemini-api-key': cleanKey },
        body: JSON.stringify({ provider: 'gemini', protocol: 'gemini-interactions', baseUrl: 'https://generativelanguage.googleapis.com' }),
        signal: options?.signal,
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; status?: number; latencyMs?: number; modelCount?: number; models?: string[]; error?: string };
      const status = json.status || res.status;
      return {
        ok: Boolean(res.ok && json.ok),
        status,
        latencyMs: json.latencyMs ?? Date.now() - start,
        modelCount: json.modelCount,
        models: json.models,
        error: json.ok ? undefined : redactSecrets(json.error || res.statusText, [cleanKey]),
        transportUsed: 'proxy',
      };
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - start, error: redactSecrets(e, [cleanKey]), transportUsed: 'proxy' };
    }
  }

  // Cloudflare Workers AI: GET /client/v4/accounts/{accountId}/ai/models/search
  if (entry.providerId === 'cloudflare') {
    const cleanAcc = (entry.accountId || '').trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(cleanAcc)) {
      return {
        ok: false,
        status: 400,
        latencyMs: 0,
        error: 'Cloudflare Workers AI requires a valid 32-character lowercase hex Account ID.',
        transportUsed: 'proxy',
      };
    }
    try {
      const searchPath = `/client/v4/accounts/${cleanAcc}/ai/models/search`;
      const res = await fetchFn('/api/router/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-provider-api-key': cleanKey },
        body: JSON.stringify({
          providerId: 'cloudflare',
          accountId: cleanAcc,
          path: searchPath,
          method: 'GET',
        }),
        signal: options?.signal,
      });
      const raw = await res.text().catch(() => '');
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        // Non-JSON upstream error
      }
      const cfErrors = Array.isArray(json.errors) ? (json.errors as Array<{ code?: number; message?: string }>) : [];
      const cfFailed = json.success === false || cfErrors.length > 0;
      if (res.ok && !cfFailed) {
        const resultList = Array.isArray(json.result) ? (json.result as Array<{ name?: string; id?: string }>) : [];
        const models = resultList.map((r) => String(r?.name || r?.id || '').trim()).filter(Boolean);
        return {
          ok: true,
          status: 200,
          latencyMs: Date.now() - start,
          modelCount: models.length,
          models,
          transportUsed: 'proxy',
        };
      }
      // Optional 1-token chat fallback only if models/search endpoint itself is unavailable (404/405)
      if (res.status === 404 || res.status === 405) {
        const probeRes = await fetchFn('/api/router/proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-provider-api-key': cleanKey },
          body: JSON.stringify({
            providerId: 'cloudflare',
            accountId: cleanAcc,
            path: '/chat/completions',
            method: 'POST',
            body: {
              model: entry.defaultModel || preset.defaultModel,
              messages: [{ role: 'user', content: 'hi' }],
              max_tokens: 1,
              stream: false,
            },
          }),
          signal: options?.signal,
        });
        if (probeRes.ok) {
          return { ok: true, status: 200, latencyMs: Date.now() - start, transportUsed: 'proxy' };
        }
        const probeRaw = await probeRes.text().catch(() => '');
        const probeMsg = extractReadableErrorMessage(probeRaw) || probeRes.statusText;
        const cf10000Probe = /\b10000\b/.test(probeRaw) || /\b10000\b/.test(probeMsg) ? ` ${CLOUDFLARE_10000_HINT}` : '';
        return {
          ok: false,
          status: probeRes.status,
          latencyMs: Date.now() - start,
          error: `${formatHttpStatusMessage(probeRes.status, redactSecrets(probeMsg.slice(0, 260), [cleanKey]))}${cf10000Probe}`,
          transportUsed: 'proxy',
        };
      }
      const cfErrText =
        cfErrors.map((e) => `[${e.code ?? 'err'}] ${e.message || ''}`).join('; ') || raw.slice(0, 260);
      const hasCf10000 = cfErrors.some((e) => e.code === 10000) || /\b10000\b/.test(cfErrText);
      const cfStatus = res.ok ? (cfErrors[0]?.code === 7001 ? 400 : 400) : res.status;
      return {
        ok: false,
        status: cfStatus,
        latencyMs: Date.now() - start,
        error: `${formatHttpStatusMessage(cfStatus, redactSecrets(cfErrText || res.statusText, [cleanKey]))}${hasCf10000 ? ` ${CLOUDFLARE_10000_HINT}` : ''}`,
        transportUsed: 'proxy',
      };
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - start, error: redactSecrets(e, [cleanKey]), transportUsed: 'proxy' };
    }
  }

  // OpenRouter: MUST test authenticated GET /api/v1/key (public /models returns 200 without checking key!)
  if (entry.providerId === 'openrouter') {
    try {
      const res = await fetchFn('/api/router/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-provider-api-key': cleanKey },
        body: JSON.stringify({
          providerId: 'openrouter',
          path: '/api/v1/key',
          method: 'GET',
        }),
        signal: options?.signal,
      });
      const raw = await res.text().catch(() => '');
      let json: unknown = {};
      try {
        json = JSON.parse(raw);
      } catch {
        // Non-JSON response
      }
      if (!res.ok) {
        const readableErr = extractReadableErrorMessage(raw) || res.statusText;
        const diagObj =
          json && typeof json === 'object'
            ? (json as { clientKeyPresent?: boolean; clientKeyLength?: number; hasSkOrPrefix?: boolean })
            : {};
        let diagHint = '';
        if (res.status === 400 || res.status === 401) {
          if (diagObj.clientKeyPresent === false) {
            diagHint = ' Saved OpenRouter key is empty — edit and re-save key.';
          } else if (typeof diagObj.clientKeyLength === 'number') {
            diagHint = diagObj.hasSkOrPrefix
              ? ` (Key sent to OpenRouter: length ${diagObj.clientKeyLength}, sk-or- prefix detected — verify the key is active on openrouter.ai/keys.)`
              : ` (Key sent to OpenRouter: length ${diagObj.clientKeyLength}, missing sk-or- prefix — click Edit and paste a valid OpenRouter API key.)`;
          }
        }
        return {
          ok: false,
          status: res.status,
          latencyMs: Date.now() - start,
          error: `${formatHttpStatusMessage(res.status, redactSecrets(readableErr.slice(0, 260), [cleanKey]))}${diagHint}`,
          transportUsed: 'proxy',
        };
      }
      const quota = parseOpenRouterKeyQuota(json);
      return {
        ok: true,
        status: 200,
        latencyMs: Date.now() - start,
        rateHeaders: quota,
        transportUsed: 'proxy',
      };
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - start, error: redactSecrets(e, [cleanKey]), transportUsed: 'proxy' };
    }
  }

  // NVIDIA NIM: quota-safe GET /models by default (zero POST spam during bulk/onboarding).
  // Only sends a 1-token POST /chat/completions probe when probeMode === 'inference' explicitly.
  if (entry.providerId === 'nvidia' && options?.probeMode === 'inference') {
    const probeModel = (entry.defaultModel || preset.defaultModel).trim();
    try {
      const res = await fetchFn('/api/router/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-provider-api-key': cleanKey },
        body: JSON.stringify({
          providerId: 'nvidia',
          path: '/chat/completions',
          method: 'POST',
          freeOnlyLock: true,
          body: {
            model: probeModel,
            messages: [{ role: 'user', content: 'hi' }],
            max_tokens: 1,
            stream: false,
          },
        }),
        signal: options?.signal,
      });
      if (!res.ok) {
        const raw = await res.text().catch(() => '');
        const readableErr = extractReadableErrorMessage(raw) || res.statusText;
        const isRetired =
          res.status === 410 ||
          /has reached its end of life|end of life|\beol\b|model.*retired/i.test(readableErr);
        const hint = isRetired
          ? ' Model unavailable — auto-switching to next verified free model.'
          : res.status === 404
          ? ' Model unavailable — auto-switching to next verified free model.'
          : res.status === 403 && preset.forbiddenHint403
          ? ` ${preset.forbiddenHint403}`
          : '';
        return {
          ok: false,
          status: res.status,
          latencyMs: Date.now() - start,
          error: `${formatHttpStatusMessage(res.status, redactSecrets(readableErr.slice(0, 240), [cleanKey]))}${hint}`,
          transportUsed: 'proxy',
        };
      }
      const rateHeaders = parseRateLimitHeaders(res.headers);
      return {
        ok: true,
        status: 200,
        latencyMs: Date.now() - start,
        rateHeaders,
        transportUsed: 'proxy',
      };
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - start, error: redactSecrets(e, [cleanKey]), transportUsed: 'proxy' };
    }
  }

  // Cohere (uses authenticated GET https://api.cohere.com/v1/models), Kilo, Groq, Z.AI, Mistral, SiliconFlow, Custom
  const fetched = await fetchRouterEntryModelsWithStatus(entry, options);
  return {
    ok: fetched.ok,
    status: fetched.status ?? (fetched.ok ? 200 : undefined),
    latencyMs: Date.now() - start,
    modelCount: fetched.models.length,
    models: fetched.models,
    catalog: fetched.catalog,
    error: fetched.error,
    diagnostic: fetched.diagnostic,
    transportUsed: fetched.transportUsed,
  };
}

/**
 * Fetch live model catalog for a single AI Router entry (preserving HTTP status for tests).
 */
export async function fetchRouterEntryModels(
  entry: RouterKeyEntry,
  options?: { bridge?: BridgeConfig; fetchImpl?: typeof fetch; signal?: AbortSignal }
): Promise<DispatchModelsResult> {
  const res = await fetchRouterEntryModelsWithStatus(entry, options);
  return {
    ok: res.ok,
    models: res.models,
    catalog: res.catalog,
    error: res.error,
    diagnostic: res.diagnostic,
    transportUsed: res.transportUsed,
  };
}

async function fetchRouterEntryModelsWithStatus(
  entry: RouterKeyEntry,
  options?: { bridge?: BridgeConfig; fetchImpl?: typeof fetch; signal?: AbortSignal }
): Promise<DispatchModelsResult & { status?: number }> {
  const fetchFn = options?.fetchImpl || fetch;
  const preset = getRouterPreset(entry.providerId);
  const cleanKey = sanitizeApiKey(entry.apiKey);

  if (entry.providerId !== 'custom' && !cleanKey && !preset.supportsUnauthenticatedModels) {
    return {
      ok: false,
      status: 401,
      models: [],
      error: `Saved key is empty or unreadable — re-enter key for ${preset.shortName}.`,
      transportUsed: 'proxy',
    };
  }

  if (entry.providerId === 'gemini') {
    try {
      const res = await fetchFn('/api/llm/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-gemini-api-key': cleanKey },
        body: JSON.stringify({ provider: 'gemini', protocol: 'gemini-interactions', baseUrl: 'https://generativelanguage.googleapis.com' }),
        signal: options?.signal,
      });
      const data = (await res.json().catch(() => ({}))) as { models?: string[]; error?: string };
      if (!res.ok) {
        return { ok: false, status: res.status, models: [], error: redactSecrets(data.error || res.statusText, [cleanKey]), transportUsed: 'proxy' };
      }
      return { ok: true, status: 200, models: Array.isArray(data.models) ? data.models : [], transportUsed: 'proxy' };
    } catch (e) {
      return { ok: false, models: [], error: redactSecrets(e, [cleanKey]), transportUsed: 'proxy' };
    }
  }

  // Custom endpoints NEVER use /api/router/proxy
  if (entry.providerId === 'custom') {
    const base = resolveRouterBaseUrl('custom', { baseUrl: entry.baseUrl });
    if (!base) {
      return { ok: false, status: 400, models: [], error: 'Enter a Base URL for your custom endpoint.', transportUsed: 'direct' };
    }
    const useBridge = isLoopbackUrl(base);
    const transport: TransportMode = useBridge ? 'bridge' : 'direct';
    const headers: Record<string, string> = {};
    if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
    try {
      const res = await performDirectOrBridgeFetch(
        { id: 'custom', label: entry.label, enabled: true, protocol: 'openai', baseUrl: base, defaultModel: entry.defaultModel, models: [], transport, requiresKey: false },
        transport,
        `${base}/models`,
        { method: 'GET', headers },
        options?.bridge,
        fetchFn,
        options?.signal
      );
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        return { ok: false, status: res.status, models: [], error: formatHttpStatusMessage(res.status, redactSecrets(txt.slice(0, 260), [cleanKey])), transportUsed: transport };
      }
      const json = await res.json().catch(() => ({}));
      const { models, catalog } = parseModelCatalogWithMeta(json, false);
      return { ok: true, status: 200, models, catalog, transportUsed: transport };
    } catch (e) {
      return { ok: false, models: [], error: redactSecrets(e, [cleanKey]), transportUsed: transport };
    }
  }

  // Cloudflare Workers AI uses GET /client/v4/accounts/{accountId}/ai/models/search
  if (entry.providerId === 'cloudflare') {
    const cleanAcc = (entry.accountId || '').trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(cleanAcc)) {
      return { ok: false, status: 400, models: [], error: 'Enter a valid 32-char lowercase hex Cloudflare Account ID.', transportUsed: 'proxy' };
    }
    try {
      const res = await fetchFn('/api/router/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-provider-api-key': cleanKey },
        body: JSON.stringify({
          providerId: 'cloudflare',
          accountId: cleanAcc,
          path: `/client/v4/accounts/${cleanAcc}/ai/models/search`,
          method: 'GET',
        }),
        signal: options?.signal,
      });
      const raw = await res.text().catch(() => '');
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        // Non-JSON
      }
      const cfErrors = Array.isArray(json.errors) ? (json.errors as Array<{ code?: number; message?: string }>) : [];
      if (!res.ok || json.success === false || cfErrors.length > 0) {
        const msg = cfErrors.map((e) => `[${e.code ?? 'err'}] ${e.message || ''}`).join('; ') || raw.slice(0, 260);
        const hasCf10000 = cfErrors.some((e) => e.code === 10000) || /\b10000\b/.test(msg);
        return {
          ok: false,
          status: res.ok ? 400 : res.status,
          models: [],
          error: `${formatHttpStatusMessage(res.ok ? 400 : res.status, redactSecrets(msg, [cleanKey]))}${hasCf10000 ? ` ${CLOUDFLARE_10000_HINT}` : ''}`,
          transportUsed: 'proxy',
        };
      }
      const list = Array.isArray(json.result) ? (json.result as Array<{ name?: string; id?: string }>) : [];
      const models = list.map((r) => String(r?.name || r?.id || '').trim()).filter(Boolean);
      return { ok: true, status: 200, models, transportUsed: 'proxy' };
    } catch (e) {
      return { ok: false, models: [], error: redactSecrets(e, [cleanKey]), transportUsed: 'proxy' };
    }
  }

  // Built-in OpenAI-compatible presets route through SSRF-safe /api/router/proxy
  const modelsPath = entry.providerId === 'cohere' ? '/v1/models' : '/models';
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cleanKey) headers['x-provider-api-key'] = cleanKey;
    const res = await fetchFn('/api/router/proxy', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        providerId: entry.providerId,
        accountId: entry.accountId,
        path: modelsPath,
        method: 'GET',
      }),
      signal: options?.signal,
    });
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      const hint = res.status === 403 && preset.forbiddenHint403 ? ` ${preset.forbiddenHint403}` : '';
      return {
        ok: false,
        status: res.status,
        models: [],
        error: `${formatHttpStatusMessage(res.status, redactSecrets(raw.slice(0, 260), [cleanKey]))}${hint}`,
        transportUsed: 'proxy',
      };
    }
    const json = await res.json().catch(() => ({}));
    const { models, catalog } = parseModelCatalogWithMeta(json, false);
    if (entry.providerId === 'nvidia') {
      const filtered = filterActiveChatModels('nvidia', models);
      const finalModels = filtered.length > 0 ? filtered : models;
      const allowedSet = new Set(finalModels);
      const finalCatalog = catalog?.filter((c) => allowedSet.has(c.id));
      return { ok: true, status: 200, models: finalModels, catalog: finalCatalog, transportUsed: 'proxy' };
    }
    return { ok: true, status: 200, models, catalog, transportUsed: 'proxy' };
  } catch (e) {
    return { ok: false, models: [], error: redactSecrets(e, [cleanKey]), transportUsed: 'proxy' };
  }
}

async function readOpenAiCompatSseStream(
  res: Response,
  meta: { providerId: string; model: string; routedVia: string; authBadge: string },
  req: Omit<LLMStreamRequest, 'provider' | 'protocol' | 'baseUrl' | 'apiKey'>,
  onEvent: (event: LLMStreamEvent) => void,
  signal?: AbortSignal
): Promise<{ outputText: string; emittedAnyVisible: boolean; error?: { status?: number; message: string; retryAfter?: string } }> {
  onEvent({
    type: 'meta',
    provider: 'router',
    model: meta.model,
    authBadge: meta.authBadge,
    routedVia: meta.routedVia,
    servedByProvider: meta.providerId,
    servedByModel: meta.model,
  });

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch (e) {
      return {
        outputText: '',
        emittedAnyVisible: false,
        error: { message: `Malformed JSON response from ${meta.providerId}: ${e instanceof Error ? e.message : String(e)}` },
      };
    }
    const parsedBody = extractNonStreamingOpenAiPayload(rawJson);
    if (!parsedBody) {
      return {
        outputText: '',
        emittedAnyVisible: false,
        error: { message: `Unexpected JSON response shape from ${meta.providerId}.` },
      };
    }
    if (parsedBody.error) {
      return {
        outputText: '',
        emittedAnyVisible: false,
        error: { status: parsedBody.error.status, message: parsedBody.error.message },
      };
    }
    if (parsedBody.inputTokens !== undefined || parsedBody.outputTokens !== undefined) {
      onEvent({ type: 'usage', inputTokens: parsedBody.inputTokens, outputTokens: parsedBody.outputTokens });
    }
    let emittedAnyVisible = false;
    if (parsedBody.thinking) onEvent({ type: 'thinking', delta: parsedBody.thinking });
    if (parsedBody.text) {
      emittedAnyVisible = true;
      onEvent({ type: 'text', delta: parsedBody.text });
    }
    for (const call of parsedBody.toolCalls) {
      emittedAnyVisible = true;
      onEvent({ type: 'tool_call', call });
    }
    if (parsedBody.toolCalls.length === 0 && req.tools?.length && parsedBody.text) {
      const extracted = extractFallbackToolCalls(parsedBody.text, req.tools.map((t) => t.name));
      for (const call of extracted.calls) {
        emittedAnyVisible = true;
        onEvent({ type: 'tool_call', call });
      }
    }
    if (emittedAnyVisible || parsedBody.text.trim()) {
      onEvent({
        type: 'done',
        provider: 'router',
        model: meta.model,
        authBadge: meta.authBadge,
        routedVia: meta.routedVia,
        servedByProvider: meta.providerId,
        servedByModel: meta.model,
        ...(parsedBody.finishReason ? { finishReason: parsedBody.finishReason } : {}),
      });
    }
    return { outputText: parsedBody.text, emittedAnyVisible };
  }

  const reader = res.body?.getReader();
  if (!reader) {
    return { outputText: '', emittedAnyVisible: false, error: { message: 'Empty stream response from provider.' } };
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let outputText = '';
  let emittedAnyVisible = false;
  let finishReason: string | undefined;
  let streamError: { status?: number; message: string; retryAfter?: string } | undefined;
  const oaiToolMap = new Map<number, { id: string; name: string; rawArgs: string }>();
  const emittedToolCalls: NormalizedToolCall[] = [];

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    try {
      const parsed = JSON.parse(data) as Record<string, unknown>;
      const inlineErr = extractInlineStreamError(parsed);
      if (inlineErr) {
        streamError = {
          status: inlineErr.status,
          message: inlineErr.message,
        };
        return;
      }
      if (parsed.usage && typeof parsed.usage === 'object') {
        const u = parsed.usage as Record<string, number>;
        onEvent({ type: 'usage', inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens });
      }
      const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
      const first = choices[0] as
        | { delta?: Record<string, unknown>; message?: Record<string, unknown>; finish_reason?: string | null }
        | undefined;
      if (first?.finish_reason) {
        finishReason = String(first.finish_reason);
      }
      const delta = first?.delta || first?.message;
      if (delta) {
        const reasoning =
          typeof delta.reasoning_content === 'string'
            ? delta.reasoning_content
            : typeof delta.reasoning === 'string'
            ? delta.reasoning
            : '';
        if (reasoning) {
          onEvent({ type: 'thinking', delta: reasoning });
        }
        const contentText =
          extractTextFromContent(delta.content) ||
          (typeof delta.text === 'string' ? delta.text : '');
        if (contentText) {
          outputText += contentText;
          emittedAnyVisible = true;
          onEvent({ type: 'text', delta: contentText });
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const item = tc as Record<string, unknown>;
            const idx = Number(item.index ?? 0);
            const fn = item.function as Record<string, unknown> | undefined;
            const existing = oaiToolMap.get(idx) || {
              id: String(item.id || `rt_call_${Date.now()}_${idx}`),
              name: '',
              rawArgs: '',
            };
            if (typeof item.id === 'string' && item.id) existing.id = item.id;
            if (fn && typeof fn.name === 'string' && fn.name) existing.name += fn.name;
            if (fn && typeof fn.arguments === 'string') existing.rawArgs += fn.arguments;
            oaiToolMap.set(idx, existing);
          }
        }
      } else if (typeof parsed.output_text === 'string' && parsed.output_text) {
        outputText += parsed.output_text;
        emittedAnyVisible = true;
        onEvent({ type: 'text', delta: parsed.output_text });
      }
    } catch {
      // Ignore partial SSE JSON frame
    }
  };

  try {
    while (!signal?.aborted) {
      const { done, value } = await readChunkWithAbort(reader, signal);
      if (done || signal?.aborted) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        processLine(rawLine);
        if (streamError) break;
      }
      if (streamError) break;
    }
    if (!signal?.aborted && !streamError) {
      const tail = buffer + decoder.decode();
      if (tail.trim()) {
        for (const rawLine of tail.split('\n')) {
          processLine(rawLine);
          if (streamError) break;
        }
      }
    }
  } finally {
    if (signal?.aborted) {
      await reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // Lock already released
    }
  }

  for (const [, tc] of Array.from(oaiToolMap.entries()).sort((a, b) => a[0] - b[0])) {
    if (tc.name) {
      const normalized: NormalizedToolCall = {
        id: tc.id,
        name: tc.name,
        arguments: repairAndParseJson(tc.rawArgs),
        rawArguments: tc.rawArgs,
      };
      emittedToolCalls.push(normalized);
      emittedAnyVisible = true;
      onEvent({ type: 'tool_call', call: normalized });
    }
  }

  if (!streamError && emittedToolCalls.length === 0 && req.tools?.length && outputText) {
    const extracted = extractFallbackToolCalls(outputText, req.tools.map((t) => t.name));
    for (const call of extracted.calls) {
      emittedToolCalls.push(call);
      emittedAnyVisible = true;
      onEvent({ type: 'tool_call', call });
    }
  }

  if (!streamError && (emittedAnyVisible || outputText.trim())) {
    onEvent({
      type: 'done',
      provider: 'router',
      model: meta.model,
      authBadge: meta.authBadge,
      routedVia: meta.routedVia,
      servedByProvider: meta.providerId,
      servedByModel: meta.model,
      ...(finishReason ? { finishReason } : {}),
    });
  }

  return { outputText, emittedAnyVisible, error: streamError };
}

/**
 * Multi-Provider AI Router streaming orchestrator.
 * - Supports `router:auto` (all enabled routes) and single-provider pools (`router:gemini`, `router:nvidia`, etc.)
 * - Sends strictly ONE key per upstream request.
 * - Normalizes message history cross-provider (stripping Gemini thoughtSignature for OpenAI-compatible targets).
 * - Parses live Groq/OpenAI rate-limit headers & exact Retry-After durations (no 1h cap).
 * - Supports optional FreeLLMAPI & Ollama final fallback hops.
 */
async function streamViaAiRouter(
  req: Omit<LLMStreamRequest, 'provider' | 'protocol' | 'baseUrl' | 'apiKey'>,
  onEvent: (event: LLMStreamEvent) => void,
  options: DispatchOptions,
  fetchFn: typeof fetch
): Promise<void> {
  const usingExternal = Boolean(options.aiRouter);
  let workingRouter: AiRouterConfig = options.aiRouter ?? getGlobalAiRouter();

  const sleepWithAbort = (ms: number, signal?: AbortSignal): Promise<boolean> => {
    if (ms <= 0) return Promise.resolve(!signal?.aborted);
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        clearTimeout(t);
        resolve(false);
      };
      const t = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve(!signal?.aborted);
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  };

  const commitRouter = (next: AiRouterConfig, touchedEntryId?: string) => {
    if (usingExternal) {
      workingRouter = next;
      options.onAiRouterChange?.(next);
      return;
    }
    const latest = getGlobalAiRouter();
    if (!touchedEntryId) {
      workingRouter = next;
      setGlobalAiRouter(next);
      options.onAiRouterChange?.(next);
      return;
    }
    const updatedEntry = next.entries.find((e) => e.id === touchedEntryId);
    const mergedEntries = updatedEntry
      ? latest.entries.map((e) => (e.id === touchedEntryId ? updatedEntry : e))
      : latest.entries;
    const mergedHealth = next.modelHealthCache
      ? { ...(latest.modelHealthCache || {}), ...next.modelHealthCache }
      : latest.modelHealthCache;
    const merged: AiRouterConfig = {
      ...latest,
      entries: mergedEntries,
      modelHealthCache: mergedHealth,
      activeEntryId: next.activeEntryId ?? latest.activeEntryId,
      lastRoundRobinIndex: next.lastRoundRobinIndex ?? latest.lastRoundRobinIndex,
    };
    workingRouter = merged;
    setGlobalAiRouter(merged);
    options.onAiRouterChange?.(merged);
  };

  const emitRouterFailover = (ev: RouterFailoverEvent) => {
    if (!usingExternal) emitRouterFailoverEvent(ev);
    options.onAiRouterFailover?.(ev);
  };

  const parsedTarget = parseRouterTarget(req.model);
  const filterProviderId = parsedTarget.filterProviderId;
  const pinnedModelId = parsedTarget.pinnedModelId;

  const { candidates, refreshed } = selectRouterCandidates(workingRouter, {
    nowMs: Date.now(),
    filterProviderId,
    targetModelId: pinnedModelId,
    preferTools: Boolean(req.tools && req.tools.length > 0),
  });
  if (refreshed !== workingRouter) commitRouter(refreshed);

  const tryLocalFallbacks = async (reasonMsg: string): Promise<{ ok: boolean; lastError?: string }> => {
    const hops: Array<'freellmapi' | 'ollama'> = [];
    if (workingRouter.autoFallbackToFreeLlm) hops.push('freellmapi');
    if (workingRouter.autoFallbackToOllama) hops.push('ollama');
    let lastFallbackErr: string | undefined;
    for (const hopId of hops) {
      if (options.signal?.aborted) return { ok: false, lastError: 'ABORTED' };
      const target = options.allProviders?.find((p) => p.id === hopId && p.enabled);
      if (!target) continue;
      const hopMessages = normalizeMessagesForTargetProvider(req.messages, hopId);
      emitRouterFailover({
        timestamp: Date.now(),
        fromEntryId: 'router',
        fromProviderId: 'router',
        fromLabel: 'AI Router',
        toProviderId: hopId,
        toLabel: target.label,
        toModel: target.defaultModel || 'auto',
        reason: `${reasonMsg} → fallback to ${target.label}`,
      });
      let hopSawVisible = false;
      let hopError: string | undefined;
      const hopBuffer: LLMStreamEvent[] = [];
      try {
        await dispatchProviderRequest(
          'stream',
          target,
          {
            req: {
              ...req,
              model: target.defaultModel || (hopId === 'freellmapi' ? 'auto' : ''),
              messages: hopMessages,
            },
            onEvent: (ev) => {
              if (ev.type === 'error') {
                hopError = ev.message;
                return;
              }
              if (ev.type === 'text' || ev.type === 'tool_call') {
                hopSawVisible = true;
              }
              const decorated: LLMStreamEvent =
                ev.type === 'meta' || ev.type === 'done'
                  ? {
                      ...ev,
                      routedVia: hopId === 'freellmapi' ? 'freellmapi-fallback' : 'ollama-fallback',
                      servedByProvider: hopId,
                      servedByModel: ev.model,
                    }
                  : ev;
              if (options.resetOnMidStreamFailover) {
                hopBuffer.push(decorated);
              } else {
                onEvent(decorated);
              }
            },
          },
          { bridge: options.bridge, allProviders: options.allProviders, fetchImpl: fetchFn, signal: options.signal }
        );
      } catch (hopEx) {
        if (options.signal?.aborted) return { ok: false, lastError: 'ABORTED' };
        hopError = hopEx instanceof Error ? hopEx.message : String(hopEx);
      }
      if (hopSawVisible && !hopError) {
        if (options.resetOnMidStreamFailover) {
          for (const ev of hopBuffer) onEvent(ev);
        }
        return { ok: true };
      }
      lastFallbackErr = hopError || `${target.label} returned an empty response.`;
      if (!options.resetOnMidStreamFailover && hopSawVisible) {
        // Partial output already streamed directly; don't interleave another provider on top.
        onEvent({
          type: 'error',
          message: `Fallback ${target.label} interrupted: ${lastFallbackErr}`,
        });
        return { ok: true };
      }
    }
    return { ok: false, lastError: lastFallbackErr };
  };

  if (candidates.length === 0) {
    const nowMs = Date.now();
    const summary = getRouterStatusSummary(workingRouter, {
      nowMs,
      filterProviderId,
      targetModelId: pinnedModelId,
    });
    const waitStr =
      summary.earliestResetMs && summary.earliestResetMs > nowMs
        ? ` Earliest cooldown ends in ${formatCooldownRemaining(summary.earliestResetMs, nowMs)}.`
        : '';
    const scopeLabel = filterProviderId
      ? pinnedModelId
        ? ` for ${filterProviderId}:${pinnedModelId}`
        : ` for ${filterProviderId}`
      : '';
    const msg =
      summary.enabledCount === 0
        ? `No enabled AI Router routes${scopeLabel}. Add a provider key in Connected Accounts → AI Router.`
        : `All ${summary.enabledCount} AI Router route${summary.enabledCount === 1 ? ' is' : 's are'} unavailable${scopeLabel} (${summary.summaryPill}).${waitStr}`;
    if (summary.enabledCount > 0) {
      const fb = await tryLocalFallbacks(msg);
      if (fb.ok || options.signal?.aborted) return;
    }
    emitRouterFailover({
      timestamp: nowMs,
      fromEntryId: 'router',
      fromProviderId: filterProviderId || 'router',
      fromLabel: filterProviderId ? `AI Router (${filterProviderId})` : 'AI Router',
      modelId: pinnedModelId,
      reason: msg,
      exhaustedAll: true,
      earliestResetMs: summary.earliestResetMs,
    });
    onEvent({
      type: 'error',
      status: summary.enabledCount === 0 ? 401 : 429,
      message: msg,
      hint: 'Add another free-tier provider key in AI Router, reset cooldowns, or enable FreeLLMAPI/Ollama fallback.',
    });
    return;
  }

  let lastErrorMsg = '';
  let lastStatus: number | undefined;
  let lastHint: string | undefined;
  let lastCode: string | undefined;
  let lastRetryAfter: string | undefined;
  const freeOnlyLock = isFreeOnlyLockEnabled(workingRouter);
  const preferTools = Boolean(req.tools && req.tools.length > 0);
  let blockedByFreeLockCount = 0;
  let attemptsCount = 0;
  const MAX_SAME_PROVIDER_MODEL_FAILOVERS = 3;
  const MAX_INTERACTIVE_TRANSIENT_RETRIES = 1;
  const MAX_INLINE_RETRY_AFTER_MS = 3_500;
  const modelRetriesByProvider = new Map<string, number>();
  const triedModelsByProvider = new Map<string, Set<string>>();
  const attemptedRouteModels = new Set<string>();
  const transientRetriedRouteModels = new Set<string>();
  let interactiveTransientRetries = 0;
  const candidateQueue: Array<{
    entry: (typeof candidates)[number];
    forcedModel?: string;
    isTransientRetry?: boolean;
  }> = candidates.map((entry) => ({ entry }));

  for (let i = 0; i < candidateQueue.length; i++) {
    if (options.signal?.aborted) return;
    const item = candidateQueue[i];
    const candidate = item.entry;
    const nextCandidate = candidateQueue[i + 1]?.entry;
    const preset = getRouterPreset(candidate.providerId);
    const chosenModel =
      pinnedModelId ||
      item.forcedModel ||
      resolveAutoModelForEntry(candidate, {
        catalog: workingRouter.providerCatalogs?.[candidate.providerId],
        healthCache: workingRouter.modelHealthCache,
        freeOnlyLock,
        preferTools,
        nowMs: Date.now(),
      }) ||
      preset.defaultModel ||
      'auto';

    const routeModelKey = `${candidate.id}::${chosenModel.toLowerCase()}`;
    if (!item.isTransientRetry && attemptedRouteModels.has(routeModelKey)) {
      continue;
    }
    attemptedRouteModels.add(routeModelKey);

    let triedSet = triedModelsByProvider.get(candidate.providerId);
    if (!triedSet) {
      triedSet = new Set<string>();
      triedModelsByProvider.set(candidate.providerId, triedSet);
    }
    triedSet.add(chosenModel.toLowerCase());
    attemptsCount++;

    // Layer 3 fail-closed client guard: NEVER send a billable/unverified/retired request when Free-Only Lock is ON
    if (freeOnlyLock) {
      const lockCheck = isModelAllowedUnderFreeLock(candidate.providerId, chosenModel, {
        catalog: workingRouter.providerCatalogs?.[candidate.providerId],
        healthCache: workingRouter.modelHealthCache,
        entry: candidate,
        allowCuratedFallback: true,
      });
      if (!lockCheck.allowed) {
        blockedByFreeLockCount++;
        lastErrorMsg = lockCheck.reason || `Model "${chosenModel}" blocked by Free-Only Lock.`;
        lastStatus = 403;
        emitRouterFailover({
          timestamp: Date.now(),
          fromEntryId: candidate.id,
          fromProviderId: candidate.providerId,
          fromLabel: candidate.label,
          fromModel: chosenModel,
          toEntryId: nextCandidate?.id,
          toProviderId: nextCandidate?.providerId,
          toLabel: nextCandidate?.label,
          status: 403,
          blockedByFreeLock: true,
          reason: `Free-Only Lock blocked ${preset.shortName} / ${chosenModel}.`,
        });
        if (nextCandidate) continue;
        break;
      }
    }

    const cleanKey = sanitizeApiKey(candidate.apiKey);
    const normalizedMessages = normalizeMessagesForTargetProvider(req.messages, candidate.providerId);

    if (candidate.providerId !== 'custom' && !cleanKey) {
      const emptyErr = `Saved key is empty or unreadable — re-enter key for ${preset.shortName}.`;
      const emptyCls = classifyRouterError({ providerId: candidate.providerId, status: 401, message: emptyErr });
      commitRouter(
        markRouterEntryFailure(workingRouter, candidate.id, emptyCls, emptyErr, 401, {
          nowMs: Date.now(),
          modelId: chosenModel,
          isTestProbe: true,
        }),
        candidate.id
      );
      lastErrorMsg = emptyErr;
      lastStatus = 401;
      if (nextCandidate) continue;
      break;
    }

    const attemptStartMs = Date.now();
    options.onAiRouterAttempt?.({
      providerId: candidate.providerId,
      providerLabel: preset.shortName,
      model: chosenModel,
      attemptIndex: attemptsCount - 1,
    });
    const baseAuthBadge = freeOnlyLock
      ? `Served Free · ${preset.shortName} / ${chosenModel}`
      : `Router · ${preset.shortName} / ${chosenModel}`;

    let emittedAnyVisible = false;
    let attemptError: { status?: number; code?: string; message: string; retryAfter?: string } | null = null;
    let rateHeaders: ReturnType<typeof parseRateLimitHeaders>;
    const bufferedEvents: LLMStreamEvent[] = [];

    const forwardOrBuffer = (ev: LLMStreamEvent) => {
      if (ev.type === 'text' || ev.type === 'tool_call') emittedAnyVisible = true;
      if (
        options.resetOnMidStreamFailover &&
        (ev.type === 'meta' || ev.type === 'text' || ev.type === 'thinking' || ev.type === 'tool_call' || ev.type === 'raw_steps' || ev.type === 'done')
      ) {
        bufferedEvents.push(ev);
      } else {
        onEvent(ev);
      }
    };

    let routedVia: 'proxy' | 'direct' | 'bridge' = 'proxy';

    try {
      if (candidate.providerId === 'gemini') {
        routedVia = 'proxy';
        const res = await fetchFn('/api/llm/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-gemini-api-key': cleanKey },
          body: JSON.stringify({
            provider: 'gemini',
            protocol: 'gemini-interactions',
            baseUrl: 'https://generativelanguage.googleapis.com',
            model: chosenModel,
            systemInstruction: req.systemInstruction,
            messages: normalizedMessages,
            tools: req.tools,
            effort: req.effort,
            maxTokens: req.maxTokens,
          }),
          signal: options.signal,
        });
        rateHeaders = parseRateLimitHeaders(res.headers);
        if (!res.ok) {
          const parsedErr = await safeReadJson<{ error?: string }>(res);
          attemptError = {
            status: res.status,
            message: parsedErr.data?.error || parsedErr.parseError || formatHttpStatusMessage(res.status, res.statusText),
            retryAfter: res.headers?.get?.('retry-after') || undefined,
          };
        } else {
          await readServerSseStream(
            res,
            (ev) => {
              if (ev.type === 'error') {
                attemptError = { status: ev.status, code: ev.code, message: ev.message, retryAfter: ev.retryAfter };
                return;
              }
              if (ev.type === 'meta' || ev.type === 'done') {
                const elapsed = Math.max(1, Date.now() - attemptStartMs);
                forwardOrBuffer({
                  ...ev,
                  provider: 'router',
                  authBadge: ev.type === 'done' ? `${baseAuthBadge} · ${elapsed}ms` : baseAuthBadge,
                  routedVia: `gemini:${chosenModel}`,
                  servedByProvider: 'gemini',
                  servedByModel: ev.model || chosenModel,
                });
              } else {
                forwardOrBuffer(ev);
              }
            },
            options.signal
          );
          if (!attemptError && !emittedAnyVisible) {
            attemptError = { message: 'Provider returned an empty response.' };
          }
        }
      } else {
        const rawOaiBody: Record<string, unknown> = {
          model: chosenModel,
          stream: true,
          ...(typeof req.temperature === 'number' && !shouldStripTemperature(candidate.providerId, chosenModel)
            ? { temperature: req.temperature }
            : {}),
          ...(typeof req.maxTokens === 'number' ? { max_tokens: req.maxTokens } : {}),
          messages: serializeOpenAiCompatMessages(normalizedMessages, {
            systemInstruction: req.systemInstruction,
            model: chosenModel,
            providerId: candidate.providerId,
          }),
          ...(req.tools?.length && candidate.supportsTools !== false
            ? {
                tools: req.tools.map((t) => ({
                  type: 'function',
                  function: { name: t.name, description: t.description, parameters: t.parameters },
                })),
              }
            : {}),
        };
        const oaiBody =
          candidate.providerId === 'nvidia'
            ? sanitizeNvidiaCompatBody(rawOaiBody, chosenModel)
            : rawOaiBody;

        const dispatchOaiRequest = async (payload: Record<string, unknown>): Promise<Response> => {
          if (candidate.providerId === 'custom') {
            const base = resolveRouterBaseUrl('custom', { baseUrl: candidate.baseUrl });
            const useBridge = isLoopbackUrl(base);
            routedVia = useBridge ? 'bridge' : 'direct';
            const headers: Record<string, string> = { 'Content-Type': 'application/json' };
            if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
            return performDirectOrBridgeFetch(
              { id: 'custom', label: candidate.label, enabled: true, protocol: 'openai', baseUrl: base, defaultModel: chosenModel, models: [], transport: routedVia, requiresKey: false },
              routedVia,
              `${base}/chat/completions`,
              { method: 'POST', headers, body: payload },
              options.bridge,
              fetchFn,
              options.signal
            );
          }
          routedVia = 'proxy';
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (cleanKey) headers['x-provider-api-key'] = cleanKey;
          return fetchFn('/api/router/proxy', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              providerId: candidate.providerId,
              accountId: candidate.accountId,
              path: '/chat/completions',
              method: 'POST',
              freeOnlyLock,
              body: payload,
            }),
            signal: options.signal,
          });
        };

        let res = await dispatchOaiRequest(oaiBody);

        // If a hosted model rejects `tools` with HTTP 400 (common on certain NVIDIA NIM deployments),
        // retry once cleanly without tools so the user gets a response instead of a hard 400 failure.
        if (!res.ok && res.status === 400 && Array.isArray(oaiBody.tools) && oaiBody.tools.length > 0) {
          const probeText = await res.clone().text().catch(() => '');
          if (isToolUnsupportedMessage(probeText)) {
            const noToolPayload = { ...oaiBody };
            delete noToolPayload.tools;
            delete noToolPayload.tool_choice;
            res = await dispatchOaiRequest(noToolPayload);
          }
        }

        rateHeaders = parseRateLimitHeaders(res.headers);
        if (!res.ok) {
          const raw = await res.text().catch(() => '');
          let msg = raw;
          let blockedByFreeLockProxy = false;
          try {
            const parsed = JSON.parse(raw) as {
              error?: string | { message?: string };
              message?: string;
              detail?: string;
              blockedByFreeLock?: boolean;
            };
            blockedByFreeLockProxy = Boolean(parsed.blockedByFreeLock);
            msg =
              typeof parsed.error === 'string'
                ? parsed.error
                : parsed.error?.message || parsed.detail || parsed.message || raw;
          } catch {
            // Keep raw text snippet
          }
          attemptError = {
            status: res.status,
            message: blockedByFreeLockProxy
              ? msg
              : formatHttpStatusMessage(res.status, redactSecrets(msg.slice(0, 300), [cleanKey])),
            retryAfter: res.headers?.get?.('retry-after') || undefined,
          };
          if (blockedByFreeLockProxy) {
            blockedByFreeLockCount++;
            emitRouterFailover({
              timestamp: Date.now(),
              fromEntryId: candidate.id,
              fromProviderId: candidate.providerId,
              fromLabel: candidate.label,
              fromModel: chosenModel,
              toEntryId: nextCandidate?.id,
              toProviderId: nextCandidate?.providerId,
              toLabel: nextCandidate?.label,
              status: 403,
              blockedByFreeLock: true,
              reason: `Proxy Free-Only Lock blocked ${preset.shortName} / ${chosenModel}.`,
            });
            lastErrorMsg = msg;
            lastStatus = 403;
            if (nextCandidate) continue;
            break;
          }
        } else {
          const outcome = await readOpenAiCompatSseStream(
            res,
            {
              providerId: candidate.providerId,
              model: chosenModel,
              routedVia: `${candidate.providerId}:${chosenModel}`,
              authBadge: baseAuthBadge,
            },
            req,
            (ev) => {
              if (ev.type === 'done') {
                const elapsed = Math.max(1, Date.now() - attemptStartMs);
                forwardOrBuffer({
                  ...ev,
                  authBadge: `${baseAuthBadge} · ${elapsed}ms`,
                });
              } else {
                forwardOrBuffer(ev);
              }
            },
            options.signal
          );
          if (outcome.emittedAnyVisible) emittedAnyVisible = true;
          if (outcome.error) {
            attemptError = outcome.error;
          } else if (!outcome.emittedAnyVisible && !outcome.outputText.trim()) {
            attemptError = { message: 'Provider returned an empty response.' };
          }
        }
      }
    } catch (e) {
      if (options.signal?.aborted) return;
      attemptError = { message: e instanceof Error ? e.message : String(e) };
    }

    if (options.signal?.aborted) return;

    if (!attemptError) {
      const latencyMs = Math.max(1, Date.now() - attemptStartMs);
      for (const ev of bufferedEvents) onEvent(ev);
      commitRouter(
        markRouterEntrySuccess(workingRouter, candidate.id, {
          nowMs: Date.now(),
          modelId: chosenModel,
          latencyMs,
          usedTools: preferTools,
          rateHeaders,
          routedVia,
        }),
        candidate.id
      );
      return;
    }

    const scrubbed = scrubRouterSecrets(attemptError.message, workingRouter);
    lastErrorMsg = scrubbed;
    lastStatus = attemptError.status;
    lastCode = attemptError.code;
    lastRetryAfter = attemptError.retryAfter;

    const classification = classifyRouterError({
      providerId: candidate.providerId,
      status: attemptError.status,
      message: scrubbed,
      retryAfterHeader: attemptError.retryAfter,
      priorFailCount: candidate.failCount,
    });
    lastHint = classification.hint;

    if (!classification.rotate) {
      if (options.resetOnMidStreamFailover) {
        for (const ev of bufferedEvents) {
          if (ev.type !== 'done') onEvent(ev);
        }
      }
      onEvent({
        type: 'error',
        status: attemptError.status,
        code: attemptError.code,
        retryAfter: attemptError.retryAfter,
        message: scrubbed,
        hint: classification.hint,
      });
      return;
    }

    commitRouter(
      markRouterEntryFailure(workingRouter, candidate.id, classification, scrubbed, attemptError.status, {
        nowMs: Date.now(),
        modelId: chosenModel,
        rateHeaders,
      }),
      candidate.id
    );

    if (emittedAnyVisible && !options.resetOnMidStreamFailover) {
      emitRouterFailover({
        timestamp: Date.now(),
        fromEntryId: candidate.id,
        fromProviderId: candidate.providerId,
        fromLabel: candidate.label,
        fromModel: chosenModel,
        toEntryId: nextCandidate?.id,
        toProviderId: nextCandidate?.providerId,
        toLabel: nextCandidate?.label,
        toModel: nextCandidate?.defaultModel,
        status: attemptError.status,
        reason: `${preset.shortName} (${candidate.label}) dropped mid-stream (${classification.label}). Partial output preserved.`,
      });
      onEvent({
        type: 'error',
        status: attemptError.status,
        code: attemptError.code,
        retryAfter: attemptError.retryAfter,
        message: `Stream interrupted mid-response on ${preset.shortName} (${classification.label}). Partial output preserved.`,
        hint: classification.hint,
      });
      return;
    }

    // Transparently roll onto another healthy free model on the SAME provider
    // when a model/deployment outage hits (even in single-provider pools like router:nvidia).
    const isModelOutage =
      !classification.globalBlock &&
      (classification.kind === 'model_overload' ||
        classification.kind === 'model_retired' ||
        classification.kind === 'model_not_found');
    const prevModelRetries = modelRetriesByProvider.get(candidate.providerId) || 0;
    if (isModelOutage && !pinnedModelId && prevModelRetries < MAX_SAME_PROVIDER_MODEL_FAILOVERS) {
      const altModel = resolveAutoModelForEntry(
        { ...candidate, modelMode: 'auto' },
        {
          catalog: workingRouter.providerCatalogs?.[candidate.providerId],
          healthCache: workingRouter.modelHealthCache,
          freeOnlyLock,
          preferTools,
          nowMs: Date.now(),
        }
      );
      const altAllowed =
        Boolean(altModel) &&
        !triedSet.has(altModel.toLowerCase()) &&
        (!freeOnlyLock ||
          isModelAllowedUnderFreeLock(candidate.providerId, altModel, {
            catalog: workingRouter.providerCatalogs?.[candidate.providerId],
            healthCache: workingRouter.modelHealthCache,
            entry: candidate,
            allowCuratedFallback: true,
          }).allowed);
      if (altAllowed) {
        modelRetriesByProvider.set(candidate.providerId, prevModelRetries + 1);
        const sameProviderNext = !nextCandidate || nextCandidate.providerId === candidate.providerId;
        if (sameProviderNext) {
          candidateQueue.splice(i + 1, 0, { entry: candidate, forcedModel: altModel });
          emitRouterFailover({
            timestamp: Date.now(),
            fromEntryId: candidate.id,
            fromProviderId: candidate.providerId,
            fromLabel: candidate.label,
            fromModel: chosenModel,
            toEntryId: candidate.id,
            toProviderId: candidate.providerId,
            toLabel: candidate.label,
            toModel: altModel,
            status: attemptError.status,
            reason: `${preset.shortName} (${chosenModel}) hit ${classification.label} → switched to ${altModel}`,
          });
          continue;
        }
        candidateQueue.push({ entry: candidate, forcedModel: altModel });
      }
    }

    if (nextCandidate) {
      const nextPreset = getRouterPreset(nextCandidate.providerId);
      emitRouterFailover({
        timestamp: Date.now(),
        fromEntryId: candidate.id,
        fromProviderId: candidate.providerId,
        fromLabel: candidate.label,
        fromModel: chosenModel,
        toEntryId: nextCandidate.id,
        toProviderId: nextCandidate.providerId,
        toLabel: nextCandidate.label,
        toModel: nextCandidate.defaultModel,
        status: attemptError.status,
        reason: `${preset.shortName} hit ${classification.label} → switched to ${nextPreset.shortName} (${nextCandidate.defaultModel})`,
      });
      continue;
    }

    // Bounded interactive transient retry (max 1) ONLY when no alternate route remains,
    // error is transient upstream/503, no visible output was emitted, and Retry-After is short.
    const isTransientRetryable =
      !classification.globalBlock &&
      (classification.kind === 'transient_upstream' || classification.kind === 'service_unavailable');
    const parsedRetryAfterRaw = attemptError.retryAfter?.trim();
    const numericRetryAfterSec =
      parsedRetryAfterRaw && /^\d+(?:\.\d+)?$/.test(parsedRetryAfterRaw)
        ? Number(parsedRetryAfterRaw) * 1000
        : null;
    const retryAfterTooLong =
      numericRetryAfterSec !== null
        ? numericRetryAfterSec > MAX_INLINE_RETRY_AFTER_MS
        : Boolean(parsedRetryAfterRaw) && classification.cooldownMs > MAX_INLINE_RETRY_AFTER_MS;
    if (
      isTransientRetryable &&
      !emittedAnyVisible &&
      !retryAfterTooLong &&
      interactiveTransientRetries < MAX_INTERACTIVE_TRANSIENT_RETRIES &&
      !transientRetriedRouteModels.has(routeModelKey) &&
      !options.signal?.aborted
    ) {
      interactiveTransientRetries++;
      transientRetriedRouteModels.add(routeModelKey);
      const retryDelayMs =
        numericRetryAfterSec === 0
          ? 0
          : computeBoundedBackoffWithJitter({
              attempt: interactiveTransientRetries - 1,
              baseMs: 300,
              maxMs: 2_000,
              retryAfterMs:
                numericRetryAfterSec !== null && numericRetryAfterSec > 0
                  ? Math.min(MAX_INLINE_RETRY_AFTER_MS, numericRetryAfterSec)
                  : attemptError.retryAfter
                  ? Math.min(MAX_INLINE_RETRY_AFTER_MS, classification.cooldownMs)
                  : null,
            });
      emitRouterFailover({
        timestamp: Date.now(),
        fromEntryId: candidate.id,
        fromProviderId: candidate.providerId,
        fromLabel: candidate.label,
        fromModel: chosenModel,
        toEntryId: candidate.id,
        toProviderId: candidate.providerId,
        toLabel: candidate.label,
        toModel: chosenModel,
        status: attemptError.status,
        reason: `${preset.shortName} hit ${classification.label} → retrying once after ${retryDelayMs}ms`,
      });
      const keepGoing = await sleepWithAbort(retryDelayMs, options.signal);
      if (!keepGoing) return;
      candidateQueue.splice(i + 1, 0, {
        entry: candidate,
        forcedModel: chosenModel,
        isTransientRetry: true,
      });
      continue;
    }
  }

  const nowMs = Date.now();
  const summary = getRouterStatusSummary(workingRouter, {
    nowMs,
    filterProviderId,
    targetModelId: pinnedModelId,
  });
  const waitStr =
    summary.earliestResetMs && summary.earliestResetMs > nowMs
      ? ` Earliest cooldown ends in ${formatCooldownRemaining(summary.earliestResetMs, nowMs)}.`
      : '';
  const targetSuffix = pinnedModelId ? ` for ${pinnedModelId}` : filterProviderId ? ` for ${filterProviderId}` : '';
  const n = Math.max(1, attemptsCount);
  const finalMsg =
    blockedByFreeLockCount > 0 && blockedByFreeLockCount === n
      ? `Blocked by Free-Only Lock${targetSuffix}: ${lastErrorMsg.slice(0, 220)}`
      : n === 1
      ? `1/1 AI Router route failed${targetSuffix} (last: ${lastErrorMsg.slice(0, 220)}).${waitStr}`
      : `All ${n} AI Router routes failed${targetSuffix} (last: ${lastErrorMsg.slice(0, 220)}).${waitStr}`;

  const fbResult = await tryLocalFallbacks(finalMsg);
  if (fbResult.ok || options.signal?.aborted) {
    return;
  }
  const combinedFinalMsg = fbResult.lastError
    ? `${finalMsg} Local fallback failed: ${fbResult.lastError.slice(0, 180)}`
    : finalMsg;

  const lastAttemptEntry = candidateQueue[candidateQueue.length - 1]?.entry || candidates[candidates.length - 1];
  emitRouterFailover({
    timestamp: nowMs,
    fromEntryId: lastAttemptEntry?.id || 'router',
    fromProviderId: filterProviderId || lastAttemptEntry?.providerId || 'router',
    fromLabel: lastAttemptEntry?.label || 'AI Router',
    modelId: pinnedModelId,
    status: lastStatus,
    blockedByFreeLock: blockedByFreeLockCount > 0 && blockedByFreeLockCount === n,
    reason: combinedFinalMsg,
    exhaustedAll: true,
    isOverload: lastStatus === 503,
    earliestResetMs: summary.earliestResetMs,
  });

  onEvent({
    type: 'error',
    status: lastStatus || 429,
    code: lastCode,
    retryAfter: lastRetryAfter,
    message: combinedFinalMsg,
    hint: lastHint || 'Add another provider key in AI Router, reset cooldowns, or enable FreeLLMAPI/Ollama fallback.',
  });
}
