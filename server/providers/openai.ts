import {
  LLMStreamEvent,
  LLMStreamRequest,
  NormalizedToolCall,
} from '../../src/shared/types.js';
import {
  buildAuthHeaders,
  diagnoseProviderError,
  normalizeProviderUrl,
  sanitizeApiKey,
} from '../../src/lib/urlUtils.js';
import {
  extractFallbackToolCalls,
  redactErrorMessage,
  repairAndParseJson,
  validateEndpointUrl,
} from './utils.js';
import { serializeOpenAiCompatMessages } from '../../src/lib/openAiCompat.js';
import { buildSafeProviderParams } from '../../src/lib/brain/capabilityAdapters.js';
import {
  extractInlineStreamError,
  extractNonStreamingOpenAiPayload,
  extractTextFromContent,
} from '../../src/lib/streamParsing.js';
import { isSelfHostedEnabled, resolveFreeLlmApiEnv } from '../security/adminAuth.js';
import { assertServerKeyDestination, secureOutboundFetch } from '../security/outboundFetch.js';

export interface ProviderStreamSecurityOptions {
  /** Must ONLY be set to true by server route after cryptographic ADMIN_UIDS verification. */
  allowServerEnvKey?: boolean;
  /** Override SELF_HOSTED local-target check (primarily for unit tests). */
  allowLocal?: boolean;
  /** Injectable fetch for unit tests. */
  fetchImpl?: typeof fetch;
}

export async function streamOpenAI(
  req: LLMStreamRequest,
  emit: (event: LLMStreamEvent) => void,
  signal: AbortSignal,
  secOpts?: ProviderStreamSecurityOptions
): Promise<{ outputText: string; toolCalls: NormalizedToolCall[]; finishReason?: string }> {
  const freeEnv = resolveFreeLlmApiEnv();
  const defaultBase =
    req.provider === 'freellmapi'
      ? freeEnv.baseUrl || 'http://127.0.0.1:31415/v1'
      : req.provider === 'ollama'
      ? process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434/v1'
      : process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';

  const callerKey = sanitizeApiKey(req.apiKey || '');
  const envKey =
    secOpts?.allowServerEnvKey === true
      ? req.provider === 'freellmapi'
        ? freeEnv.apiKey
        : req.provider === 'openai'
        ? process.env.OPENAI_API_KEY
        : undefined
      : undefined;

  const usingServerEnvKey = !callerKey && Boolean(sanitizeApiKey(envKey || ''));
  const apiKey = callerKey || sanitizeApiKey(envKey || '');
  const baseUrl = normalizeProviderUrl(req.baseUrl || defaultBase, 'openai', req.provider);
  const allowLocal = secOpts?.allowLocal ?? isSelfHostedEnabled();

  if (usingServerEnvKey) {
    assertServerKeyDestination(req.provider, baseUrl);
  }
  validateEndpointUrl(baseUrl, { allowLocal });

  if (!apiKey && req.provider === 'openai') {
    const err = new Error('OpenAI API key is missing. Add it in Settings & Providers.') as Error & {
      status?: number;
      hint?: string;
    };
    err.status = 401;
    err.hint = 'Open Settings > GPT / OpenAI-Compatible to add an API key, use ChatGPT PKCE Login (local/self-hosted), or switch to FreeLLMAPI.';
    throw err;
  }

  const chosenModel =
    (req.model || '').trim() ||
    (req.provider === 'freellmapi' ? 'auto' : '');

  if (!chosenModel) {
    const err = new Error('No model selected. Fetch /v1/models or enter a model ID.') as Error & {
      status?: number;
      hint?: string;
    };
    err.status = 400;
    err.hint = 'Click "Fetch /v1/models" or type a model ID into the editable model selector.';
    throw err;
  }

  const messages = serializeOpenAiCompatMessages(req.messages, {
    systemInstruction: req.systemInstruction,
    model: chosenModel,
    providerId: req.provider,
  });

  const safeParams = buildSafeProviderParams({
    providerId: req.provider,
    model: chosenModel,
    requestedEffort: req.effort,
    temperature: req.temperature,
    maxTokens: req.maxTokens,
    wantsTools: Boolean(req.tools && req.tools.length > 0),
  });

  const body: Record<string, unknown> = {
    model: chosenModel,
    messages,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (typeof safeParams.temperature === 'number') body.temperature = safeParams.temperature;
  if (typeof safeParams.maxTokens === 'number') body.max_tokens = safeParams.maxTokens;
  if (safeParams.effort && safeParams.reasoningMapping?.apiParam === 'reasoning_effort') {
    body.reasoning_effort = safeParams.effort;
  }
  if (safeParams.includeTools && req.tools && req.tools.length > 0) {
    body.tools = req.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  const headers = buildAuthHeaders(req.provider, 'openai', apiKey);
  const url = `${baseUrl}/chat/completions`;
  let res: Response;
  try {
    res = await secureOutboundFetch(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      },
      {
        allowLocal,
        allowRedirects: false,
        hasCredentials: Boolean(apiKey),
        fetchImpl: secOpts?.fetchImpl,
      }
    );
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    const diag = diagnoseProviderError({
      provider: req.provider,
      protocol: 'openai',
      transport: 'proxy',
      baseUrl,
      message: raw,
    });
    const err = new Error(redactErrorMessage(diag, apiKey)) as Error & {
      status?: number;
      hint?: string;
    };
    err.status = 502;
    err.hint = diag;
    throw err;
  }

  // Some OpenAI-compatible servers reject stream_options with 400; retry once without it
  if (!res.ok && res.status === 400) {
    const txt = await res.text().catch(() => '');
    if (txt.toLowerCase().includes('stream_options') || txt.toLowerCase().includes('include_usage')) {
      delete body.stream_options;
      res = await secureOutboundFetch(
        url,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal,
        },
        {
          allowLocal,
          allowRedirects: false,
          hasCredentials: Boolean(apiKey),
          fetchImpl: secOpts?.fetchImpl,
        }
      );
    } else {
      const err = new Error(`HTTP 400 from ${req.provider}: ${redactErrorMessage(txt.slice(0, 400), apiKey)}`) as Error & {
        status?: number;
      };
      err.status = 400;
      throw err;
    }
  }

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    const diag = diagnoseProviderError({
      provider: req.provider,
      protocol: 'openai',
      transport: 'proxy',
      baseUrl,
      status: res.status,
      message: redactErrorMessage(errBody.slice(0, 400) || res.statusText, apiKey),
    });
    const err = new Error(diag) as Error & { status?: number; hint?: string };
    err.status = res.status;
    err.hint = diag;
    throw err;
  }

  const servedModel = res.headers.get('x-model') || res.headers.get('x-freellmapi-model') || String(body.model);
  const authBadge = req.provider === 'freellmapi' ? 'FreeLLMAPI' : req.provider === 'ollama' ? 'Ollama' : 'API Key';
  emit({ type: 'meta', provider: req.provider, model: servedModel, authBadge });

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json')) {
    const rawJson = await res.json().catch(() => null);
    const parsedJson = extractNonStreamingOpenAiPayload(rawJson);
    if (!parsedJson) {
      throw new Error(`Provider ${req.provider} returned a malformed JSON response.`);
    }
    if (parsedJson.error) {
      const err = new Error(redactErrorMessage(parsedJson.error.message, apiKey)) as Error & {
        status?: number;
        code?: string;
      };
      err.status = parsedJson.error.status;
      err.code = parsedJson.error.code;
      throw err;
    }
    if (typeof parsedJson.inputTokens === 'number' || typeof parsedJson.outputTokens === 'number') {
      emit({
        type: 'usage',
        inputTokens: parsedJson.inputTokens,
        outputTokens: parsedJson.outputTokens,
      });
    }
    if (parsedJson.thinking) {
      emit({ type: 'thinking', delta: parsedJson.thinking });
    }
    if (parsedJson.text) {
      emit({ type: 'text', delta: parsedJson.text });
    }
    for (const call of parsedJson.toolCalls) {
      emit({ type: 'tool_call', call });
    }
    return {
      outputText: parsedJson.text,
      toolCalls: parsedJson.toolCalls,
      finishReason: parsedJson.finishReason,
    };
  }

  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error('Upstream stream body was empty.');
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let outputText = '';
  let finishReason: string | undefined;
  let inlineStreamError: { message: string; status?: number; code?: string } | null = null;
  const toolCallsMap = new Map<number, { id: string; name: string; rawArgs: string }>();

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(payload);
    } catch {
      return;
    }

    const errInfo = extractInlineStreamError(chunk);
    if (errInfo) {
      inlineStreamError = errInfo;
      return;
    }

    if (chunk.usage && typeof chunk.usage === 'object') {
      const u = chunk.usage as Record<string, number>;
      emit({
        type: 'usage',
        inputTokens: u.prompt_tokens,
        outputTokens: u.completion_tokens,
      });
    }

    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    const first = choices[0] as Record<string, unknown> | undefined;
    if (!first) {
      if (typeof chunk.output_text === 'string' && chunk.output_text) {
        outputText += chunk.output_text;
        emit({ type: 'text', delta: chunk.output_text });
      }
      return;
    }
    if (first.finish_reason) finishReason = String(first.finish_reason);
    const delta = (first.delta || first.message) as Record<string, unknown> | undefined;
    if (!delta) return;

    const reasoning =
      typeof delta.reasoning_content === 'string' && delta.reasoning_content
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string' && delta.reasoning
        ? delta.reasoning
        : '';
    if (reasoning) {
      emit({ type: 'thinking', delta: reasoning });
    }
    const textChunk =
      extractTextFromContent(delta.content) ||
      (typeof delta.text === 'string' ? delta.text : '');
    if (textChunk) {
      outputText += textChunk;
      emit({ type: 'text', delta: textChunk });
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const item = tc as Record<string, unknown>;
        const idx = Number(item.index ?? 0);
        const fn = item.function as Record<string, unknown> | undefined;
        const existing = toolCallsMap.get(idx) || {
          id: String(item.id || `oai_call_${Date.now()}_${idx}`),
          name: '',
          rawArgs: '',
        };
        if (typeof item.id === 'string' && item.id) existing.id = item.id;
        if (fn && typeof fn.name === 'string' && fn.name) existing.name += fn.name;
        if (fn && typeof fn.arguments === 'string') existing.rawArgs += fn.arguments;
        toolCallsMap.set(idx, existing);
      }
    }
  };

  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        processLine(rawLine);
      }
    }
    const tail = (buffer + decoder.decode()).trim();
    if (tail) {
      for (const rawLine of tail.split('\n')) {
        processLine(rawLine);
      }
    }
  } finally {
    if (signal.aborted) {
      await reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // Lock may already be released
    }
  }

  if (inlineStreamError) {
    const eInfo = inlineStreamError as { message: string; status?: number; code?: string };
    const err = new Error(redactErrorMessage(eInfo.message, apiKey)) as Error & {
      status?: number;
      code?: string;
    };
    err.status = eInfo.status;
    err.code = eInfo.code;
    throw err;
  }

  const toolCalls: NormalizedToolCall[] = [];
  for (const [, tc] of Array.from(toolCallsMap.entries()).sort((a, b) => a[0] - b[0])) {
    if (tc.name) {
      const normalized: NormalizedToolCall = {
        id: tc.id,
        name: tc.name,
        arguments: repairAndParseJson(tc.rawArgs),
        rawArguments: tc.rawArgs,
      };
      toolCalls.push(normalized);
      emit({ type: 'tool_call', call: normalized });
    }
  }

  // Fallback XML/JSON tool-call parser for weaker free models when tools were provided
  if (toolCalls.length === 0 && req.tools && req.tools.length > 0 && outputText.includes('tool_call')) {
    const extracted = extractFallbackToolCalls(outputText);
    for (const call of extracted.calls) {
      toolCalls.push(call);
      emit({ type: 'tool_call', call });
    }
  }

  return { outputText, toolCalls, finishReason };
}
