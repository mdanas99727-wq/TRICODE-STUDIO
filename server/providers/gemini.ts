import { GoogleGenAI } from '@google/genai';
import {
  LLMStreamEvent,
  LLMStreamRequest,
  NormalizedToolCall,
  UpstreamErrorDiagnostic,
} from '../../src/shared/types.js';
import {
  buildGeminiInputSteps,
  extractSignatureFromStep,
  hasCrossModelToolHistory,
} from '../../src/lib/geminiHistory.js';
import { redactErrorMessage } from './utils.js';

export const DEFAULT_GEMINI_FIRST_BYTE_TIMEOUT_MS = 45_000;
export const DEFAULT_GEMINI_TOTAL_DEADLINE_MS = 75_000;

function nextWithAbort<T>(
  iterator: AsyncIterator<T>,
  signal: AbortSignal
): Promise<IteratorResult<T>> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<IteratorResult<T>>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    iterator.next().then(
      (res) => {
        signal.removeEventListener('abort', onAbort);
        resolve(res);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export const DEFAULT_GEMINI_MODELS = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
];

export const GEMINI_BYOK_REQUIRED_CODE = 'GEMINI_BYOK_REQUIRED';
export const GEMINI_BYOK_REQUIRED_MESSAGE =
  "Connect your own free Gemini API key in Connected Accounts to use Gemini. The app owner's key is disabled so every user uses their own quota.";

/**
 * Extract the caller's own Gemini API key strictly from the `x-gemini-api-key` header.
 * Never reads environment variables or shared owner credentials.
 */
export function extractGeminiApiKeyHeader(
  headerValue: string | string[] | undefined
): string {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!raw || typeof raw !== 'string') return '';
  let cleaned = raw.trim();
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (cleaned.startsWith('<') && cleaned.endsWith('>')) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned || cleaned === 'MY_GEMINI_API_KEY') return '';
  return cleaned;
}

/**
 * Plain factory function returning a per-request GoogleGenAI client scoped strictly
 * to the caller-supplied BYOK API key. Never caches keys across users and never
 * reads server environment variables.
 */
export function createGeminiClient(apiKey?: string): GoogleGenAI | null {
  const cleanKey = extractGeminiApiKeyHeader(apiKey);
  if (!cleanKey) return null;
  return new GoogleGenAI({
    apiKey: cleanKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

// Backwards-compatible alias
export const getGeminiClient = createGeminiClient;

export function isGetClientReceiverError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /reading ['"]?getClient['"]?|getClient is not a function/i.test(msg);
}

/**
 * Resolve `ai.interactions` once and bind `create` explicitly to its receiver so
 * `@google/genai`'s `GeminiNextGenInteractions.create()` never loses `this` and
 * throws `Cannot read properties of undefined (reading 'getClient')`.
 */
export function resolveBoundInteractions(ai: GoogleGenAI | null | undefined): {
  interactions: GoogleGenAI['interactions'];
  create: (
    params: Parameters<GoogleGenAI['interactions']['create']>[0],
    options?: Parameters<GoogleGenAI['interactions']['create']>[1]
  ) => ReturnType<GoogleGenAI['interactions']['create']>;
} | null {
  if (!ai) return null;
  const interactions = ai.interactions;
  if (!interactions || typeof interactions.create !== 'function') return null;
  const maybeGetClient = (interactions as unknown as { getClient?: unknown }).getClient;
  if (typeof maybeGetClient !== 'function') return null;
  return {
    interactions,
    create: (params, options) => interactions.create.call(interactions, params, options),
  };
}

function mapEffortToThinkingLevel(
  effort: LLMStreamRequest['effort'],
  model: string
): 'minimal' | 'low' | 'medium' | 'high' | undefined {
  if (!effort) return undefined;
  if (model === 'gemini-3.5-flash-lite') {
    return effort === 'minimal' || effort === 'low' ? 'minimal' : 'low';
  }
  if (model === 'gemini-4-hydrogen' && (effort === 'minimal' || effort === 'low')) {
    return 'low';
  }
  switch (effort) {
    case 'minimal':
      return 'minimal';
    case 'low':
      return 'low';
    case 'medium':
      return 'medium';
    case 'high':
    case 'max':
      return 'high';
    default:
      return undefined;
  }
}

export function resolveGeminiModel(requested?: string): string {
  const clean = (requested || '').trim();
  if (!clean || clean === 'auto' || clean.startsWith('gemini-1.') || clean.startsWith('gemini-2.')) {
    return 'gemini-helium';
  }
  return clean;
}

export async function testGeminiConnection(
  userApiKey?: string,
  model?: string
): Promise<{
  ok: boolean;
  status?: number;
  code?: string;
  latencyMs: number;
  modelCount: number;
  models?: string[];
  sample?: string;
  error?: string;
}> {
  const start = Date.now();
  const cleanKey = extractGeminiApiKeyHeader(userApiKey);
  if (!cleanKey) {
    return {
      ok: false,
      code: GEMINI_BYOK_REQUIRED_CODE,
      latencyMs: Date.now() - start,
      modelCount: 0,
      error: GEMINI_BYOK_REQUIRED_MESSAGE,
    };
  }

  let ai = createGeminiClient(cleanKey);
  let bound = resolveBoundInteractions(ai);
  if (!ai || !bound) {
    return {
      ok: false,
      code: GEMINI_BYOK_REQUIRED_CODE,
      latencyMs: Date.now() - start,
      modelCount: 0,
      error: GEMINI_BYOK_REQUIRED_MESSAGE,
    };
  }

  const targetModel = model && DEFAULT_GEMINI_MODELS.includes(model) ? model : 'gemini-3.5-flash-lite';
  try {
    const models = await fetchGeminiModelsForKey(cleanKey);
    let interaction;
    try {
      interaction = await bound.create({
        model: targetModel,
        input: 'Reply with OK',
        store: false,
      });
    } catch (callErr) {
      if (!isGetClientReceiverError(callErr)) throw callErr;
      ai = createGeminiClient(cleanKey);
      bound = resolveBoundInteractions(ai);
      if (!bound) throw callErr;
      interaction = await bound.create({
        model: targetModel,
        input: 'Reply with OK',
        store: false,
      });
    }
    return {
      ok: true,
      latencyMs: Date.now() - start,
      modelCount: models.length,
      models,
      sample: ((interaction as { output_text?: string }).output_text || 'OK').slice(0, 40),
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const status = extractErrorStatus(err, rawMsg);
    const safeMsg = isGetClientReceiverError(err)
      ? 'Gemini client initialization failed transiently. Please click Retry.'
      : redactErrorMessage(rawMsg, cleanKey);
    return {
      ok: false,
      status: status ?? (isGetClientReceiverError(err) ? 500 : undefined),
      latencyMs: Date.now() - start,
      modelCount: 0,
      error: safeMsg,
    };
  }
}

export async function fetchGeminiModelsForKey(userApiKey?: string): Promise<string[]> {
  const cleanKey = extractGeminiApiKeyHeader(userApiKey);
  if (!cleanKey) {
    const err = new Error(GEMINI_BYOK_REQUIRED_MESSAGE) as Error & { status?: number; code?: string };
    err.status = 401;
    err.code = GEMINI_BYOK_REQUIRED_CODE;
    throw err;
  }

  const ai = createGeminiClient(cleanKey);
  if (!ai) {
    const err = new Error(GEMINI_BYOK_REQUIRED_MESSAGE) as Error & { status?: number; code?: string };
    err.status = 401;
    err.code = GEMINI_BYOK_REQUIRED_CODE;
    throw err;
  }

  try {
    const collected: string[] = [...DEFAULT_GEMINI_MODELS];
    if (ai.models && typeof ai.models.list === 'function') {
      const pager = await ai.models.list();
      for await (const m of pager as AsyncIterable<{ name?: string; supportedActions?: string[] }>) {
        const rawName = String(m?.name || '').replace(/^models\//, '').trim();
        if (!rawName || !rawName.startsWith('gemini-')) continue;
        // Skip legacy deprecated families
        if (rawName.startsWith('gemini-1.') || rawName.startsWith('gemini-2.0')) continue;
        if (!collected.includes(rawName)) {
          collected.push(rawName);
        }
        if (collected.length >= 25) break;
      }
    }
    return collected;
  } catch (err) {
    const msg = redactErrorMessage(err instanceof Error ? err.message : String(err), cleanKey);
    // Re-throw auth errors so UI clearly flags invalid user keys
    if (/401|403|api.?key|invalid|permission/i.test(msg)) {
      const wrapped = new Error(msg) as Error & { status?: number };
      wrapped.status = 401;
      throw wrapped;
    }
    return DEFAULT_GEMINI_MODELS;
  }
}

function isMissingThoughtSignatureError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /thought_signature|thoughtSignature|missing.*signature/i.test(msg);
}

/**
 * Redact API keys, bearer tokens, and Google Cloud project IDs/numbers from
 * upstream Gemini diagnostic text without obscuring the real error reason.
 */
export function redactGeminiUpstreamText(msg: string, secret?: string): string {
  let out = redactErrorMessage(String(msg || ''), secret);
  out = out.replace(/\bprojects\/[a-zA-Z0-9._:-]+/gi, 'projects/[redacted]');
  out = out.replace(/\b(project[_\s-]?number|project[_\s-]?id)\s*[:=]\s*["']?[a-zA-Z0-9._-]+["']?/gi, '$1=[redacted]');
  out = out.replace(/\bconsumers\/\d+/gi, 'consumers/[redacted]');
  out = out.replace(/\bAIza[0-9A-Za-z_-]{10,}/g, '[redacted-key]');
  return out;
}

function getResponseHeader(err: unknown, names: string[]): string | undefined {
  const obj = err as {
    headers?: Record<string, string | string[] | undefined> | { get?: (k: string) => string | null };
    response?: { headers?: { get?: (k: string) => string | null } };
    rawResponse?: { headers?: { get?: (k: string) => string | null } };
    httpMeta?: { response?: { headers?: { get?: (k: string) => string | null } } };
  } | null;
  if (!obj) return undefined;
  for (const name of names) {
    const directHeaders = obj.headers as { get?: (k: string) => string | null } | undefined;
    const fromResp =
      obj.response?.headers?.get?.(name) ||
      obj.rawResponse?.headers?.get?.(name) ||
      obj.httpMeta?.response?.headers?.get?.(name) ||
      directHeaders?.get?.(name);
    if (fromResp && String(fromResp).trim()) return String(fromResp).trim();
    if (obj.headers && typeof obj.headers === 'object' && typeof directHeaders?.get !== 'function') {
      for (const [k, v] of Object.entries(obj.headers)) {
        if (k.toLowerCase() === name.toLowerCase()) {
          const val = Array.isArray(v) ? v[0] : v;
          if (val && String(val).trim()) return String(val).trim();
        }
      }
    }
  }
  return undefined;
}

function parseEmbeddedErrorPayload(err: unknown, rawMsg: string): Record<string, unknown> | null {
  const obj = err as { body?: unknown; error?: unknown; data?: unknown } | null;
  const direct = obj?.error || obj?.data;
  if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
    return direct as Record<string, unknown>;
  }
  if (typeof obj?.body === 'string' && obj.body.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(obj.body) as Record<string, unknown>;
      if (parsed.error && typeof parsed.error === 'object') return parsed.error as Record<string, unknown>;
      return parsed;
    } catch {
      // ignore non-JSON bodies
    }
  }
  const braceIdx = rawMsg.indexOf('{');
  if (braceIdx >= 0) {
    const slice = rawMsg.slice(braceIdx);
    try {
      const parsed = JSON.parse(slice) as Record<string, unknown>;
      if (parsed.error && typeof parsed.error === 'object') return parsed.error as Record<string, unknown>;
      return parsed;
    } catch {
      // ignore truncated JSON embedded in message
    }
  }
  return null;
}

function extractRetryDelayFromPayload(payload: Record<string, unknown> | null, rawMsg: string): string | undefined {
  const details = Array.isArray(payload?.details) ? (payload.details as Array<Record<string, unknown>>) : [];
  for (const d of details) {
    if (d && typeof d.retryDelay === 'string' && d.retryDelay.trim()) {
      return d.retryDelay.trim();
    }
  }
  const m = rawMsg.match(/retryDelay["']?\s*[:=]\s*["']?([^"',}\s]+)/i);
  if (m && m[1]) return m[1].trim();
  return undefined;
}

function extractErrorStatus(err: unknown, message: string): number | undefined {
  const obj = err as {
    status?: number;
    code?: number;
    statusCode?: number;
    response?: { status?: number };
    httpMeta?: { response?: { status?: number } };
  } | null;
  if (obj && typeof obj.status === 'number') return obj.status;
  if (obj && typeof obj.statusCode === 'number') return obj.statusCode;
  if (obj && typeof obj.code === 'number' && obj.code >= 400 && obj.code < 600) return obj.code;
  if (obj?.response && typeof obj.response.status === 'number') return obj.response.status;
  if (obj?.httpMeta?.response && typeof obj.httpMeta.response.status === 'number') {
    return obj.httpMeta.response.status;
  }
  if (/\b429\b|RESOURCE_EXHAUSTED|rate[_\s]?limit|quota[_\s]?exceeded/i.test(message)) return 429;
  if (/\b402\b|payment[_\s]?required/i.test(message)) return 402;
  if (/\b403\b|FREE_TIER_VERIFICATION_REQUIRED|PERMISSION_DENIED/i.test(message)) return 403;
  if (/\b401\b|API_KEY_INVALID|UNAUTHENTICATED|invalid api key/i.test(message)) return 401;
  if (/\b503\b|UNAVAILABLE|overloaded|high demand/i.test(message)) return 503;
  if (/\b504\b|DEADLINE_EXCEEDED/i.test(message)) return 504;
  if (/\b502\b|BAD_GATEWAY/i.test(message)) return 502;
  if (/\b500\b|INTERNAL/i.test(message)) return 500;
  return undefined;
}

function extractRetryAfterFromError(err: unknown): string | undefined {
  return getResponseHeader(err, ['retry-after']);
}

export function extractGeminiUpstreamDiagnostic(
  err: unknown,
  opts: { model: string; phase: 'pre_stream' | 'mid_stream'; secret?: string; nowIso?: string }
): UpstreamErrorDiagnostic {
  const rawMsg = err instanceof Error ? err.message : String(err);
  const payload = parseEmbeddedErrorPayload(err, rawMsg);
  const obj = err as { code?: string | number; status?: string | number } | null;

  const httpStatus = extractErrorStatus(err, rawMsg);
  const rawCode =
    payload && (typeof payload.code === 'string' || typeof payload.code === 'number')
      ? payload.code
      : obj && (typeof obj.code === 'string' || typeof obj.code === 'number')
      ? obj.code
      : undefined;
  const rawGoogleStatus =
    payload && typeof payload.status === 'string'
      ? payload.status
      : obj && typeof obj.status === 'string'
      ? obj.status
      : /\b(UNAVAILABLE|RESOURCE_EXHAUSTED|PERMISSION_DENIED|UNAUTHENTICATED|INVALID_ARGUMENT|DEADLINE_EXCEEDED|INTERNAL|NOT_FOUND)\b/.exec(rawMsg)?.[1];
  const retryAfter = extractRetryAfterFromError(err);
  const retryDelay = extractRetryDelayFromPayload(payload, rawMsg);
  const rawReqId = getResponseHeader(err, [
    'x-goog-request-id',
    'x-request-id',
    'request-id',
    'x-cloud-trace-context',
    'traceparent',
  ]);
  const requestId = rawReqId ? redactGeminiUpstreamText(rawReqId, opts.secret).slice(0, 128) : undefined;
  const payloadMsg = payload && typeof payload.message === 'string' && payload.message.trim()
    ? payload.message.trim()
    : '';
  const combinedMsg = payloadMsg && !rawMsg.includes(payloadMsg)
    ? `${rawMsg} (${payloadMsg})`
    : rawMsg;

  return {
    httpStatus,
    googleErrorCode: rawCode,
    googleErrorStatus: rawGoogleStatus,
    message: redactGeminiUpstreamText(combinedMsg, opts.secret).slice(0, 1000),
    ...(retryAfter ? { retryAfter } : {}),
    ...(retryDelay ? { retryDelay } : {}),
    ...(requestId ? { requestId } : {}),
    model: opts.model,
    phase: opts.phase,
    timestamp: opts.nowIso || new Date().toISOString(),
  };
}

/**
 * Pure request-parameter builder exposed for Helium vs. Hydrogen payload comparison tests.
 */
export function buildGeminiStreamParams(
  model: string,
  req: LLMStreamRequest,
  allowSkipValidatorFallback = false
): Record<string, unknown> {
  const inputSteps = buildGeminiInputSteps(req.messages, model, {
    allowSkipValidatorFallback,
  });

  const tools =
    req.tools && req.tools.length > 0
      ? req.tools.map((t) => ({
          type: 'function' as const,
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        }))
      : undefined;

  const thinkingLevel = mapEffortToThinkingLevel(req.effort, model);
  const generationConfig: Record<string, unknown> = {};
  if (thinkingLevel) {
    generationConfig.thinking_level = thinkingLevel;
  }

  const isSingleSimpleTurn =
    inputSteps.length === 1 &&
    inputSteps[0].type === 'user_input' &&
    Array.isArray(inputSteps[0].content) &&
    (inputSteps[0].content as Array<{ type: string; text?: string }>).length === 1 &&
    (inputSteps[0].content as Array<{ type: string }>)[0].type === 'text';

  const params: Record<string, unknown> = {
    model,
    input: isSingleSimpleTurn
      ? (inputSteps[0].content as Array<{ text: string }>)[0].text
      : inputSteps,
    store: false,
    stream: true,
  };
  if (req.systemInstruction) {
    params.system_instruction = req.systemInstruction;
  }
  if (tools) {
    params.tools = tools;
  }
  if (Object.keys(generationConfig).length > 0) {
    params.generation_config = generationConfig;
  }
  return params;
}

export async function executeGeminiStreamOnce(
  ai: GoogleGenAI,
  model: string,
  req: LLMStreamRequest,
  allowSkipValidatorFallback: boolean,
  emit: (event: LLMStreamEvent) => void,
  signal: AbortSignal,
  onPhaseChange?: (phase: 'pre_stream' | 'mid_stream') => void,
  firstByteTimeoutMs = DEFAULT_GEMINI_FIRST_BYTE_TIMEOUT_MS,
  totalDeadlineMs = DEFAULT_GEMINI_TOTAL_DEADLINE_MS
): Promise<{
  outputText: string;
  toolCalls: NormalizedToolCall[];
  rawSteps: Array<Record<string, unknown>>;
  finishReason?: string;
}> {
  const params = buildGeminiStreamParams(model, req, allowSkipValidatorFallback);

  const bound = resolveBoundInteractions(ai);
  if (!bound) {
    const err = new Error('Gemini client initialization failed transiently. Please retry.') as Error & {
      status?: number;
      code?: string;
    };
    err.status = 500;
    err.code = 'GEMINI_CLIENT_INIT_FAILED';
    throw err;
  }

  onPhaseChange?.('pre_stream');
  const attemptController = new AbortController();
  const onParentAbort = () => attemptController.abort(signal.reason);
  if (signal.aborted) {
    attemptController.abort(signal.reason);
  } else {
    signal.addEventListener('abort', onParentAbort, { once: true });
  }

  const effectiveTotalMs = totalDeadlineMs > 0 ? totalDeadlineMs : 0;
  const effectiveFirstByteMs =
    firstByteTimeoutMs > 0 && effectiveTotalMs > 0
      ? Math.min(firstByteTimeoutMs, effectiveTotalMs)
      : firstByteTimeoutMs;

  let firstByteTimedOut = false;
  let overallTimedOut = false;

  let firstByteTimer: ReturnType<typeof setTimeout> | undefined =
    effectiveFirstByteMs > 0
      ? setTimeout(() => {
          firstByteTimedOut = true;
          attemptController.abort(
            new Error(`Gemini upstream timed out after ${Math.round(effectiveFirstByteMs / 1000)}s waiting for ${model}.`)
          );
        }, effectiveFirstByteMs)
      : undefined;

  let overallTimer: ReturnType<typeof setTimeout> | undefined =
    effectiveTotalMs > 0
      ? setTimeout(() => {
          overallTimedOut = true;
          attemptController.abort(
            new Error(`Overall streaming deadline (${Math.round(effectiveTotalMs / 1000)}s) exceeded for ${model}.`)
          );
        }, effectiveTotalMs)
      : undefined;

  const clearFirstByteTimer = () => {
    if (firstByteTimer) {
      clearTimeout(firstByteTimer);
      firstByteTimer = undefined;
    }
  };
  const clearOverallTimer = () => {
    if (overallTimer) {
      clearTimeout(overallTimer);
      overallTimer = undefined;
    }
  };

  const makeTimeoutError = (): Error & { status?: number; code?: string } => {
    const isOverall = overallTimedOut && !firstByteTimedOut;
    const ms = isOverall ? effectiveTotalMs : effectiveFirstByteMs;
    const secs = Math.max(1, Math.round(ms / 1000));
    const msg = isOverall
      ? `Overall streaming deadline (${secs}s) exceeded for ${model}.`
      : `Timed out after ${secs}s waiting for ${model} to respond.`;
    const tErr = new Error(msg) as Error & { status?: number; code?: string };
    tErr.status = 504;
    tErr.code = 'DEADLINE_EXCEEDED';
    return tErr;
  };

  const outputState = {
    outputText: '',
  };
  let outputText = outputState.outputText;
  const toolCalls: NormalizedToolCall[] = [];
  const collectedSteps: Array<Record<string, unknown>> = [];
  let completedSteps: Array<Record<string, unknown>> | null = null;
  const activeToolCalls = new Map<
    string,
    {
      name: string;
      rawArgs: string;
      parsedArgs?: Record<string, unknown>;
      thoughtSignature?: string;
      startStep?: Record<string, unknown>;
    }
  >();
  let lastStepId = '';
  let receivedAnyEvent = false;
  let iterator: AsyncIterator<Record<string, unknown>> | null = null;

  try {
    let stream: AsyncIterable<Record<string, unknown>>;
    try {
      const sdkTimeoutMs = Math.max(100, effectiveTotalMs > 0 ? effectiveTotalMs : effectiveFirstByteMs || 100);
      stream = (await bound.create(
        params as unknown as Parameters<GoogleGenAI['interactions']['create']>[0],
        {
          maxRetries: 0,
          timeout_ms: sdkTimeoutMs,
          fetch_options: { signal: attemptController.signal },
        } as unknown as Parameters<GoogleGenAI['interactions']['create']>[1]
      )) as unknown as AsyncIterable<Record<string, unknown>>;
    } catch (createErr) {
      if (firstByteTimedOut || overallTimedOut) {
        throw makeTimeoutError();
      }
      throw createErr;
    }

    iterator = stream[Symbol.asyncIterator]();
    while (!attemptController.signal.aborted) {
      let stepResult: IteratorResult<Record<string, unknown>>;
      try {
        stepResult = await nextWithAbort(iterator, attemptController.signal);
      } catch (iterErr) {
        if (firstByteTimedOut || overallTimedOut) {
          throw makeTimeoutError();
        }
        if (signal.aborted) {
          break;
        }
        throw iterErr;
      }
      if (stepResult.done) break;
      const event = stepResult.value;
      if (!receivedAnyEvent) {
        receivedAnyEvent = true;
        clearFirstByteTimer();
        onPhaseChange?.('mid_stream');
      }
      if (attemptController.signal.aborted) break;
      const ev = event as Record<string, unknown>;
      const eventType = String(ev.event_type || '');

    if (eventType === 'step.start') {
      const step = ev.step as Record<string, unknown> | undefined;
      if (step && step.type === 'function_call') {
        const callId = String(step.id || `gem_call_${Date.now()}_${toolCalls.length}`);
        lastStepId = callId;
        activeToolCalls.set(callId, {
          name: String(step.name || ''),
          rawArgs: '',
          parsedArgs:
            step.arguments && typeof step.arguments === 'object'
              ? (step.arguments as Record<string, unknown>)
              : undefined,
          thoughtSignature: extractSignatureFromStep(step),
          startStep: { ...step },
        });
      }
    } else if (eventType === 'step.delta') {
      const delta = ev.delta as Record<string, unknown> | undefined;
      if (!delta) continue;
      if (delta.type === 'text' && typeof delta.text === 'string' && delta.text) {
        outputText += delta.text;
        emit({ type: 'text', delta: delta.text });
      } else if (delta.type === 'thought' || delta.type === 'thought_summary') {
        if (typeof delta.text === 'string' && delta.text) {
          emit({ type: 'thinking', delta: delta.text });
        } else if (Array.isArray(delta.summary)) {
          const text = (delta.summary as Array<{ type?: string; text?: string }>)
            .filter((c) => c.type === 'text' && c.text)
            .map((c) => c.text)
            .join('');
          if (text) emit({ type: 'thinking', delta: text });
        }
      } else if (delta.type === 'function_call') {
        const id = String(delta.id || lastStepId || `gem_call_${Date.now()}`);
        const existing = activeToolCalls.get(id) || { name: '', rawArgs: '' };
        if (typeof delta.name === 'string' && delta.name) existing.name = delta.name;
        if (typeof delta.arguments === 'string') existing.rawArgs += delta.arguments;
        else if (delta.arguments && typeof delta.arguments === 'object') {
          existing.parsedArgs = delta.arguments as Record<string, unknown>;
        }
        const deltaSig = extractSignatureFromStep(delta);
        if (deltaSig) existing.thoughtSignature = deltaSig;
        activeToolCalls.set(id, existing);
      }
    } else if (eventType === 'step.stop') {
      const step = ev.step as Record<string, unknown> | undefined;
      if (!step) continue;

      if (step.type === 'function_call') {
        const callId = String(step.id || lastStepId || `gem_call_${Date.now()}`);
        const tracked = activeToolCalls.get(callId);
        const name = String(step.name || tracked?.name || '');
        let args: Record<string, unknown> = {};
        if (step.arguments && typeof step.arguments === 'object') {
          args = step.arguments as Record<string, unknown>;
        } else if (tracked?.parsedArgs) {
          args = tracked.parsedArgs;
        } else if (tracked?.rawArgs) {
          try {
            args = JSON.parse(tracked.rawArgs);
          } catch {
            args = {};
          }
        }
        const mergedSig = extractSignatureFromStep(step) || tracked?.thoughtSignature;
        const rawStep: Record<string, unknown> = {
          ...(tracked?.startStep || {}),
          ...step,
          id: callId,
          name,
          arguments: args,
          ...(mergedSig && !extractSignatureFromStep(step) ? { signature: mergedSig } : {}),
        };
        collectedSteps.push(rawStep);
        if (name) {
          const normalized: NormalizedToolCall = {
            id: callId,
            name,
            arguments: args,
            thoughtSignature: mergedSig,
            rawStep,
          };
          toolCalls.push(normalized);
          emit({ type: 'tool_call', call: normalized });
        }
        activeToolCalls.delete(callId);
      } else {
        collectedSteps.push({ ...step });
      }
    } else if (eventType === 'interaction.completed') {
      const interaction = ev.interaction as Record<string, unknown> | undefined;
      if (interaction) {
        const usage = interaction.usage as Record<string, number> | undefined;
        if (usage) {
          emit({
            type: 'usage',
            inputTokens: usage.total_input_tokens ?? usage.input_tokens,
            outputTokens: usage.total_output_tokens ?? usage.output_tokens,
          });
        }
        if (Array.isArray(interaction.steps) && interaction.steps.length > 0) {
          completedSteps = (interaction.steps as Array<Record<string, unknown>>).map((s) => ({ ...s }));
          if (toolCalls.length === 0) {
            for (const s of completedSteps) {
              if (s.type === 'function_call' && s.name) {
                const id = String(s.id || `gem_call_${Date.now()}_${toolCalls.length}`);
                const normalized: NormalizedToolCall = {
                  id,
                  name: String(s.name),
                  arguments: (s.arguments && typeof s.arguments === 'object'
                    ? s.arguments
                    : {}) as Record<string, unknown>,
                  thoughtSignature: extractSignatureFromStep(s),
                  rawStep: { ...s },
                };
                toolCalls.push(normalized);
                emit({ type: 'tool_call', call: normalized });
              }
            }
          }
          if (!outputText) {
            for (const s of completedSteps) {
              if (s.type === 'model_output' || s.type === 'text' || s.type === 'assistant') {
                if (typeof s.text === 'string' && s.text) {
                  outputText += s.text;
                  emit({ type: 'text', delta: s.text });
                } else if (Array.isArray(s.content)) {
                  for (const part of s.content as Array<{ type?: string; text?: string }>) {
                    if (part && part.type === 'text' && typeof part.text === 'string' && part.text) {
                      outputText += part.text;
                      emit({ type: 'text', delta: part.text });
                    }
                  }
                }
              }
            }
          }
        }
        if (!outputText && typeof interaction.output_text === 'string' && interaction.output_text) {
          outputText = interaction.output_text;
          emit({ type: 'text', delta: interaction.output_text });
        }
      }
    }
    }

  for (const [id, tracked] of activeToolCalls.entries()) {
    if (tracked.name && !toolCalls.some((c) => c.id === id)) {
      let args: Record<string, unknown> = tracked.parsedArgs || {};
      if (!tracked.parsedArgs && tracked.rawArgs) {
        try {
          args = JSON.parse(tracked.rawArgs);
        } catch {
          args = {};
        }
      }
      const rawStep: Record<string, unknown> = {
        ...(tracked.startStep || {}),
        type: 'function_call',
        id,
        name: tracked.name,
        arguments: args,
        ...(tracked.thoughtSignature ? { signature: tracked.thoughtSignature } : {}),
      };
      collectedSteps.push(rawStep);
      const normalized: NormalizedToolCall = {
        id,
        name: tracked.name,
        arguments: args,
        thoughtSignature: tracked.thoughtSignature,
        rawStep,
      };
      toolCalls.push(normalized);
      emit({ type: 'tool_call', call: normalized });
    }
  }

    if (firstByteTimedOut || overallTimedOut) {
      throw makeTimeoutError();
    }

    // Merge any signatures captured on step.start / step.delta / step.stop into completedSteps
    const sigByCallId = new Map<string, string>();
    for (const s of collectedSteps) {
      if (s.type === 'function_call' && typeof s.id === 'string') {
        const sig = extractSignatureFromStep(s);
        if (sig) sigByCallId.set(s.id, sig);
      }
    }
    const finalRawSteps =
      completedSteps && completedSteps.length > 0
        ? completedSteps.map((s) => {
            if (s.type === 'function_call' && typeof s.id === 'string' && !extractSignatureFromStep(s)) {
              const sig = sigByCallId.get(s.id);
              if (sig) return { ...s, signature: sig };
            }
            return s;
          })
        : collectedSteps;
    if (finalRawSteps.length > 0 && !signal.aborted) {
      emit({
        type: 'raw_steps',
        provider: 'gemini',
        model,
        steps: finalRawSteps,
      });
    }

    return {
      outputText,
      toolCalls,
      rawSteps: finalRawSteps,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
    };
  } finally {
    clearFirstByteTimer();
    clearOverallTimer();
    signal.removeEventListener('abort', onParentAbort);
    if (attemptController.signal.aborted && iterator && typeof iterator.return === 'function') {
      iterator.return().catch(() => {});
    }
  }
}

export async function streamGemini(
  req: LLMStreamRequest,
  emit: (event: LLMStreamEvent) => void,
  signal: AbortSignal,
  opts?: { firstByteTimeoutMs?: number; totalDeadlineMs?: number }
): Promise<{ outputText: string; toolCalls: NormalizedToolCall[]; finishReason?: string }> {
  const cleanKey = extractGeminiApiKeyHeader(req.apiKey);
  let ai = createGeminiClient(cleanKey);
  if (!ai || !resolveBoundInteractions(ai)) {
    const err = new Error(GEMINI_BYOK_REQUIRED_MESSAGE) as Error & {
      status?: number;
      code?: string;
      hint?: string;
    };
    err.status = 401;
    err.code = GEMINI_BYOK_REQUIRED_CODE;
    err.hint = 'Open Connected Accounts to paste your own free Gemini API key from aistudio.google.com.';
    throw err;
  }

  const model = resolveGeminiModel(req.model);
  emit({ type: 'meta', provider: 'gemini', model, authBadge: 'Own Gemini Key' });

  const hasCrossModel = hasCrossModelToolHistory(req.messages, model);
  let currentPhase: 'pre_stream' | 'mid_stream' = 'pre_stream';
  const firstByteTimeoutMs = opts?.firstByteTimeoutMs ?? DEFAULT_GEMINI_FIRST_BYTE_TIMEOUT_MS;
  const totalDeadlineMs = opts?.totalDeadlineMs ?? DEFAULT_GEMINI_TOTAL_DEADLINE_MS;
  const deadlineAtMs = totalDeadlineMs > 0 ? Date.now() + totalDeadlineMs : 0;
  const remainingTotalMs = () => (deadlineAtMs > 0 ? Math.max(1, deadlineAtMs - Date.now()) : 0);

  try {
    let res;
    try {
      res = await executeGeminiStreamOnce(
        ai,
        model,
        req,
        false,
        emit,
        signal,
        (p) => {
          currentPhase = p;
        },
        firstByteTimeoutMs,
        remainingTotalMs()
      );
    } catch (firstErr) {
      if (!isGetClientReceiverError(firstErr)) throw firstErr;
      ai = createGeminiClient(cleanKey);
      if (!ai || !resolveBoundInteractions(ai)) throw firstErr;
      currentPhase = 'pre_stream';
      res = await executeGeminiStreamOnce(
        ai,
        model,
        req,
        false,
        emit,
        signal,
        (p) => {
          currentPhase = p;
        },
        firstByteTimeoutMs,
        remainingTotalMs()
      );
    }
    return {
      outputText: res.outputText,
      toolCalls: res.toolCalls,
      finishReason: res.finishReason,
    };
  } catch (err) {
    if (isMissingThoughtSignatureError(err)) {
      if (hasCrossModel) {
        currentPhase = 'pre_stream';
        const retryRes = await executeGeminiStreamOnce(
          ai,
          model,
          req,
          true,
          emit,
          signal,
          (p) => {
            currentPhase = p;
          },
          firstByteTimeoutMs,
          remainingTotalMs()
        );
        return {
          outputText: retryRes.outputText,
          toolCalls: retryRes.toolCalls,
          finishReason: retryRes.finishReason,
        };
      }
      const diagnostic = extractGeminiUpstreamDiagnostic(err, {
        model,
        phase: currentPhase,
        secret: cleanKey,
      });
      const wrapped = new Error(diagnostic.message) as Error & {
        status?: number;
        code?: string;
        hint?: string;
        diagnostic?: UpstreamErrorDiagnostic;
      };
      wrapped.status = 400;
      wrapped.code = typeof diagnostic.googleErrorCode === 'string' ? diagnostic.googleErrorCode : 'INVALID_ARGUMENT';
      wrapped.hint =
        'Gemini rejected a replayed function call missing its thought signature. Click "Start fresh turn context" to continue cleanly without stale tool state.';
      wrapped.diagnostic = diagnostic;
      throw wrapped;
    }
    const isReceiverErr = isGetClientReceiverError(err);
    const diagnostic = isReceiverErr
      ? {
          httpStatus: 500,
          googleErrorCode: 'GEMINI_CLIENT_INIT_FAILED',
          googleErrorStatus: 'INTERNAL',
          message: 'Gemini client failed to initialize cleanly on this request. Please click Retry.',
          model,
          phase: currentPhase,
          timestamp: new Date().toISOString(),
        }
      : extractGeminiUpstreamDiagnostic(err, {
          model,
          phase: currentPhase,
          secret: cleanKey,
        });
    const cleanErr = new Error(diagnostic.message) as Error & {
      status?: number;
      code?: string;
      hint?: string;
      retryAfter?: string;
      diagnostic?: UpstreamErrorDiagnostic;
    };
    cleanErr.status = diagnostic.httpStatus;
    cleanErr.code =
      typeof diagnostic.googleErrorCode === 'string'
        ? diagnostic.googleErrorCode
        : diagnostic.googleErrorStatus;
    cleanErr.retryAfter = diagnostic.retryAfter || diagnostic.retryDelay;
    cleanErr.diagnostic = diagnostic;
    throw cleanErr;
  }
}
