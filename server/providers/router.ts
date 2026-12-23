import {
  LLMStreamEvent,
  LLMStreamRequest,
} from '../../src/shared/types.js';
import { streamGemini } from './gemini.js';
import { streamAnthropic } from './anthropic.js';
import { streamOpenAI } from './openai.js';
import { isRetryableStatus } from './utils.js';

type StreamTarget = {
  provider: LLMStreamRequest['provider'];
  protocol: LLMStreamRequest['protocol'];
  baseUrl?: string;
  apiKey?: string;
  model: string;
};

async function runSingle(
  req: LLMStreamRequest,
  target: StreamTarget,
  emit: (event: LLMStreamEvent) => void,
  signal: AbortSignal
) {
  const merged: LLMStreamRequest = {
    ...req,
    provider: target.provider,
    protocol: target.protocol,
    baseUrl: target.baseUrl ?? req.baseUrl,
    apiKey: target.apiKey ?? req.apiKey,
    model: target.model,
  };

  if (target.protocol === 'gemini-interactions' || target.provider === 'gemini') {
    return streamGemini(merged, emit, signal);
  }
  if (target.protocol === 'anthropic') {
    return streamAnthropic(merged, emit, signal);
  }
  return streamOpenAI(merged, emit, signal);
}

export async function routeLLMStream(
  req: LLMStreamRequest,
  emit: (event: LLMStreamEvent) => void,
  signal: AbortSignal
): Promise<void> {
  const targets: StreamTarget[] = [
    {
      provider: req.provider,
      protocol: req.protocol,
      baseUrl: req.baseUrl,
      apiKey: req.apiKey,
      model: req.model,
    },
    ...(req.fallbackChain || []),
  ];

  let lastError: (Error & { status?: number; hint?: string }) | null = null;
  let failedLabel: string | undefined;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    if (signal.aborted) return;

    let emittedAnyContent = false;
    const wrappedEmit = (event: LLMStreamEvent) => {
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
      const result = await runSingle(req, target, wrappedEmit, signal);
      emit({
        type: 'done',
        provider: target.provider,
        model: target.model,
        finishReason: result.finishReason,
      });
      return;
    } catch (err) {
      if (signal.aborted) return;
      const e = err as Error & { status?: number; hint?: string };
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

  emit({
    type: 'error',
    message: lastError?.message || 'All configured providers failed.',
    status: lastError?.status,
    hint: lastError?.hint,
  });
}
