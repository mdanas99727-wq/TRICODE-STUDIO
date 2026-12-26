import {
  LLMStreamEvent,
  LLMStreamRequest,
} from '../../src/shared/types.js';
import { streamGemini } from './gemini.js';
import { streamAnthropic } from './anthropic.js';
import { streamOpenAI, type ProviderStreamSecurityOptions } from './openai.js';
import { isRetryableStatus } from './utils.js';

type StreamTarget = {
  provider: LLMStreamRequest['provider'];
  protocol: LLMStreamRequest['protocol'];
  baseUrl?: string;
  apiKey?: string;
  model: string;
  isPrimary?: boolean;
};

async function runSingle(
  req: LLMStreamRequest,
  target: StreamTarget,
  emit: (event: LLMStreamEvent) => void,
  signal: AbortSignal,
  secOpts?: ProviderStreamSecurityOptions
) {
  // Security invariant: fallback targets MUST NEVER inherit the primary target's
  // apiKey or baseUrl, preventing cross-provider / cross-origin credential leakage.
  const sameProvider = target.provider === req.provider;
  const merged: LLMStreamRequest = {
    ...req,
    provider: target.provider,
    protocol: target.protocol,
    baseUrl: target.isPrimary ? target.baseUrl ?? req.baseUrl : target.baseUrl,
    apiKey: target.isPrimary ? target.apiKey ?? req.apiKey : target.apiKey,
    model: target.model,
  };

  // Only pass server-managed env key authorization to targets matching the authorized provider
  const targetSecOpts: ProviderStreamSecurityOptions = {
    ...secOpts,
    allowServerEnvKey: Boolean(
      secOpts?.allowServerEnvKey === true && (target.isPrimary || sameProvider) && !target.apiKey
    ),
  };

  if (target.protocol === 'gemini-interactions' || target.provider === 'gemini') {
    return streamGemini(merged, emit, signal);
  }
  if (target.provider === 'claude' && target.protocol === 'openai') {
    const err = new Error('Provider/protocol mismatch: "claude" requires the Anthropic protocol.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }
  if (target.provider === 'openai' && target.protocol === 'anthropic') {
    const err = new Error('Provider/protocol mismatch: "openai" requires the OpenAI protocol.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }
  if (target.protocol === 'anthropic') {
    return streamAnthropic(merged, emit, signal, targetSecOpts);
  }
  return streamOpenAI(merged, emit, signal, targetSecOpts);
}

export const MAX_FALLBACK_CHAIN_LENGTH = 5;
export const AGGREGATE_FALLBACK_TIMEOUT_MS = 120_000;
export const MAX_STREAM_OUTPUT_BYTES = 4 * 1024 * 1024;

const ALLOWED_PROVIDERS = new Set(['gemini', 'claude', 'openai', 'freellmapi', 'ollama', 'custom']);
const ALLOWED_PROTOCOLS = new Set(['gemini-interactions', 'anthropic', 'openai']);

export type FallbackTarget = NonNullable<LLMStreamRequest['fallbackChain']>[number];

export interface RouteLLMStreamOptions {
  aggregateTimeoutMs?: number;
  maxOutputBytes?: number;
  runSingleImpl?: typeof runSingle;
}

export function validateFallbackChain(
  rawChain: unknown
): { ok: true; value: FallbackTarget[] } | { ok: false; error: string } {
  if (rawChain === undefined) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(rawChain)) {
    return { ok: false, error: 'fallbackChain must be an array.' };
  }
  if (rawChain.length > MAX_FALLBACK_CHAIN_LENGTH) {
    return {
      ok: false,
      error: `fallbackChain exceeds maximum length of ${MAX_FALLBACK_CHAIN_LENGTH} entries.`,
    };
  }
  const out: FallbackTarget[] = [];
  for (let i = 0; i < rawChain.length; i++) {
    const entry = rawChain[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: `fallbackChain[${i}] must be a plain object.` };
    }
    const obj = entry as Record<string, unknown>;
    if (typeof obj.provider !== 'string' || !ALLOWED_PROVIDERS.has(obj.provider.trim())) {
      return { ok: false, error: `fallbackChain[${i}].provider is missing or unsupported.` };
    }
    if (typeof obj.protocol !== 'string' || !ALLOWED_PROTOCOLS.has(obj.protocol.trim())) {
      return { ok: false, error: `fallbackChain[${i}].protocol is missing or unsupported.` };
    }
    if (typeof obj.model !== 'string' || !obj.model.trim() || obj.model.length > 200) {
      return { ok: false, error: `fallbackChain[${i}].model must be a non-empty string (max 200 chars).` };
    }
    if (obj.baseUrl !== undefined && (typeof obj.baseUrl !== 'string' || obj.baseUrl.length > 2048)) {
      return { ok: false, error: `fallbackChain[${i}].baseUrl must be a string (max 2048 chars).` };
    }
    if (obj.apiKey !== undefined && (typeof obj.apiKey !== 'string' || obj.apiKey.length > 2048)) {
      return { ok: false, error: `fallbackChain[${i}].apiKey must be a string.` };
    }
    const provider = obj.provider.trim() as FallbackTarget['provider'];
    const protocol = obj.protocol.trim() as FallbackTarget['protocol'];
    if (provider === 'claude' && protocol === 'openai') {
      return { ok: false, error: `fallbackChain[${i}]: "claude" requires the Anthropic protocol.` };
    }
    if (provider === 'openai' && protocol === 'anthropic') {
      return { ok: false, error: `fallbackChain[${i}]: "openai" requires the OpenAI protocol.` };
    }
    out.push({
      provider,
      protocol,
      model: obj.model.trim(),
      ...(typeof obj.baseUrl === 'string' && obj.baseUrl.trim() ? { baseUrl: obj.baseUrl.trim() } : {}),
      ...(typeof obj.apiKey === 'string' && obj.apiKey.trim() ? { apiKey: obj.apiKey.trim() } : {}),
    });
  }
  return { ok: true, value: out };
}

export async function routeLLMStream(
  req: LLMStreamRequest,
  emit: (event: LLMStreamEvent) => void,
  signal: AbortSignal,
  secOpts?: ProviderStreamSecurityOptions,
  routerOpts?: RouteLLMStreamOptions
): Promise<void> {
  const validatedChain = validateFallbackChain(req.fallbackChain);
  if (!validatedChain.ok) {
    emit({
      type: 'error',
      message: validatedChain.error,
      status: 400,
    });
    return;
  }

  const aggregateTimeoutMs = routerOpts?.aggregateTimeoutMs ?? AGGREGATE_FALLBACK_TIMEOUT_MS;
  const maxOutputBytes = routerOpts?.maxOutputBytes ?? MAX_STREAM_OUTPUT_BYTES;
  const executor = routerOpts?.runSingleImpl ?? runSingle;

  const chainController = new AbortController();
  let timedOut = false;
  let byteLimitExceeded = false;
  let totalOutputBytes = 0;

  const onParentAbort = () => chainController.abort();
  if (signal.aborted) {
    return;
  }
  signal.addEventListener('abort', onParentAbort, { once: true });
  const deadlineTimer = setTimeout(() => {
    timedOut = true;
    chainController.abort();
  }, aggregateTimeoutMs);

  const targets: StreamTarget[] = [
    {
      provider: req.provider,
      protocol: req.protocol,
      baseUrl: req.baseUrl,
      apiKey: req.apiKey,
      model: req.model,
      isPrimary: true,
    },
    ...validatedChain.value.map((t) => ({ ...t, isPrimary: false })),
  ];

  let lastError: (Error & {
    status?: number;
    code?: string;
    hint?: string;
    retryAfter?: string;
    diagnostic?: import('../../src/shared/types.js').UpstreamErrorDiagnostic;
  }) | null = null;
  let failedLabel: string | undefined;

  try {
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      if (chainController.signal.aborted) break;

      let emittedAnyContent = false;
      const wrappedEmit = (event: LLMStreamEvent) => {
        if (chainController.signal.aborted) return;
        const approxBytes = Buffer.byteLength(JSON.stringify(event), 'utf8');
        if (totalOutputBytes + approxBytes > maxOutputBytes) {
          byteLimitExceeded = true;
          chainController.abort();
          return;
        }
        totalOutputBytes += approxBytes;

        if (event.type === 'text' || event.type === 'tool_call') {
          emittedAnyContent = true;
        }
        if (event.type === 'meta' && failedLabel) {
          emit({ ...event, fallbackFrom: failedLabel });
          return;
        }
        emit(event);
      };

      try {
        const result = await executor(req, target, wrappedEmit, chainController.signal, secOpts);
        if (byteLimitExceeded) {
          emit({
            type: 'error',
            message: 'Stream output exceeded maximum allowed byte limit.',
            status: 502,
            code: 'STREAM_BYTE_LIMIT_EXCEEDED',
          });
          return;
        }
        if (timedOut) {
          emit({
            type: 'error',
            message: 'Aggregate fallback chain deadline exceeded.',
            status: 504,
            code: 'FALLBACK_DEADLINE_EXCEEDED',
          });
          return;
        }
        if (signal.aborted) return;
        emit({
          type: 'done',
          provider: target.provider,
          model: target.model,
          finishReason: result.finishReason,
        });
        return;
      } catch (err) {
        if (byteLimitExceeded) {
          emit({
            type: 'error',
            message: 'Stream output exceeded maximum allowed byte limit.',
            status: 502,
            code: 'STREAM_BYTE_LIMIT_EXCEEDED',
          });
          return;
        }
        if (timedOut) {
          emit({
            type: 'error',
            message: 'Aggregate fallback chain deadline exceeded.',
            status: 504,
            code: 'FALLBACK_DEADLINE_EXCEEDED',
          });
          return;
        }
        if (signal.aborted) return;
        const e = err as Error & {
          status?: number;
          code?: string;
          hint?: string;
          retryAfter?: string;
          diagnostic?: import('../../src/shared/types.js').UpstreamErrorDiagnostic;
        };
        lastError = e;
        failedLabel = `${target.provider}:${target.model}`;
        const canFallback =
          !emittedAnyContent &&
          i < targets.length - 1 &&
          (isRetryableStatus(e.status) || e.status === 401 || e.status === 502 || e.status === 404);
        if (!canFallback) {
          break;
        }
      }
    }

    if (byteLimitExceeded) {
      emit({
        type: 'error',
        message: 'Stream output exceeded maximum allowed byte limit.',
        status: 502,
        code: 'STREAM_BYTE_LIMIT_EXCEEDED',
      });
      return;
    }
    if (timedOut) {
      emit({
        type: 'error',
        message: 'Aggregate fallback chain deadline exceeded.',
        status: 504,
        code: 'FALLBACK_DEADLINE_EXCEEDED',
      });
      return;
    }
    if (signal.aborted) return;

    emit({
      type: 'error',
      message: lastError?.message || 'All configured providers failed.',
      status: lastError?.status,
      ...(lastError?.code ? { code: lastError.code } : {}),
      hint: lastError?.hint,
      ...(lastError?.retryAfter ? { retryAfter: lastError.retryAfter } : {}),
      ...(lastError?.diagnostic ? { diagnostic: lastError.diagnostic } : {}),
    });
  } finally {
    clearTimeout(deadlineTimer);
    signal.removeEventListener('abort', onParentAbort);
  }
}
