import {
  LLMStreamEvent,
  LLMStreamRequest,
  NormalizedToolCall,
} from '../../src/shared/types.js';
import {
  buildAuthHeaders,
  diagnoseProviderError,
  getAuthModeBadge,
  normalizeProviderUrl,
  sanitizeApiKey,
} from '../../src/lib/urlUtils.js';
import {
  redactErrorMessage,
  repairAndParseJson,
  validateEndpointUrl,
} from './utils.js';
import { mapReasoningEffortForProvider } from '../../src/lib/brain/capabilityAdapters.js';
import {
  extractInlineStreamError,
  extractNonStreamingAnthropicPayload,
} from '../../src/lib/streamParsing.js';
import { isSelfHostedEnabled, resolveFreeLlmApiEnv } from '../security/adminAuth.js';
import { assertServerKeyDestination, secureOutboundFetch } from '../security/outboundFetch.js';
import type { ProviderStreamSecurityOptions } from './openai.js';

export async function streamAnthropic(
  req: LLMStreamRequest,
  emit: (event: LLMStreamEvent) => void,
  signal: AbortSignal,
  secOpts?: ProviderStreamSecurityOptions
): Promise<{ outputText: string; toolCalls: NormalizedToolCall[]; finishReason?: string }> {
  const freeEnv = resolveFreeLlmApiEnv();
  const callerKey = sanitizeApiKey(req.apiKey || '');
  const isServerAnthropicEligible = req.provider === 'claude';
  if (
    secOpts?.allowServerEnvKey === true &&
    !callerKey &&
    !isServerAnthropicEligible &&
    req.provider !== 'freellmapi'
  ) {
    const err = new Error(`Refusing to send server-managed credentials for mismatched provider "${req.provider}" on Anthropic protocol.`) as Error & {
      status?: number;
    };
    err.status = 403;
    throw err;
  }
  const envKey =
    secOpts?.allowServerEnvKey === true
      ? req.provider === 'freellmapi'
        ? freeEnv.apiKey
        : isServerAnthropicEligible
        ? process.env.ANTHROPIC_API_KEY
        : undefined
      : undefined;
  const usingServerEnvKey = !callerKey && Boolean(sanitizeApiKey(envKey || ''));
  const apiKey = callerKey || sanitizeApiKey(envKey || '');
  const baseInput =
    req.baseUrl ||
    (req.provider === 'freellmapi'
      ? freeEnv.baseUrl || 'http://127.0.0.1:31415'
      : process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com');

  const baseUrl = normalizeProviderUrl(baseInput, 'anthropic', req.provider);
  const allowLocal = secOpts?.allowLocal ?? isSelfHostedEnabled();

  if (usingServerEnvKey) {
    assertServerKeyDestination(req.provider, baseUrl);
  }
  validateEndpointUrl(baseUrl, { allowLocal });

  if (!apiKey && req.provider === 'claude') {
    const err = new Error('Anthropic API key is missing. Add it in Settings & Providers.') as Error & {
      status?: number;
      hint?: string;
    };
    err.status = 401;
    err.hint = 'Open Settings > Claude to add an API key, switch to Official Local Claude CLI, or point to FreeLLMAPI.';
    throw err;
  }

  const chosenModel = (req.model || '').trim() || (req.provider === 'freellmapi' ? 'auto' : '');
  if (!chosenModel) {
    const err = new Error('No model selected. Fetch models or enter a model ID in Settings.') as Error & {
      status?: number;
      hint?: string;
    };
    err.status = 400;
    err.hint = 'Click "Fetch /v1/models" or type a model ID into the editable model selector.';
    throw err;
  }

  // Build Anthropic Messages API payload
  const messages: Array<Record<string, unknown>> = [];
  for (const msg of req.messages) {
    if (msg.role === 'user') {
      if (msg.attachments && msg.attachments.length > 0) {
        const blocks: Array<Record<string, unknown>> = msg.attachments.map((att) => ({
          type: 'image',
          source: {
            type: 'base64',
            media_type: att.mimeType,
            data: att.base64,
          },
        }));
        blocks.push({ type: 'text', text: msg.content || ' ' });
        messages.push({ role: 'user', content: blocks });
      } else {
        messages.push({ role: 'user', content: msg.content || ' ' });
      }
    } else if (msg.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = [];
      if (msg.content) blocks.push({ type: 'text', text: msg.content });
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const call of msg.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: call.id,
            name: call.name,
            input: call.arguments,
          });
        }
      }
      messages.push({ role: 'assistant', content: blocks.length > 0 ? blocks : msg.content || ' ' });
    } else if (msg.role === 'tool') {
      messages.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: msg.toolCallId || 'unknown',
            content: msg.content,
          },
        ],
      });
    }
  }

  const effortMap = req.effort
    ? mapReasoningEffortForProvider(req.provider, chosenModel, req.effort)
    : undefined;
  const effectiveMaxTokens =
    req.maxTokens ||
    (effortMap?.supported && effortMap.sentLevel === 'max'
      ? 8192
      : effortMap?.supported && effortMap.sentLevel === 'high'
      ? 4096
      : 2048);

  const body: Record<string, unknown> = {
    model: chosenModel,
    max_tokens: effectiveMaxTokens,
    messages,
    stream: true,
  };
  if (req.systemInstruction) {
    body.system = req.systemInstruction;
  }
  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }

  const headers = buildAuthHeaders(req.provider, 'anthropic', apiKey);
  const url = `${baseUrl}/v1/messages`;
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
      protocol: 'anthropic',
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

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    const cleaned = redactErrorMessage(errBody.slice(0, 400), apiKey);
    const diag = diagnoseProviderError({
      provider: req.provider,
      protocol: 'anthropic',
      transport: 'proxy',
      baseUrl,
      status: res.status,
      message: cleaned || res.statusText,
    });
    const err = new Error(diag) as Error & {
      status?: number;
      hint?: string;
    };
    err.status = res.status;
    err.hint = diag;
    throw err;
  }

  const authBadge = req.provider === 'freellmapi' ? 'FreeLLMAPI' : getAuthModeBadge({
    id: req.provider,
    label: req.provider,
    enabled: true,
    protocol: 'anthropic',
    baseUrl,
    models: [],
    defaultModel: chosenModel,
    requiresKey: true,
    transport: 'proxy',
  });
  emit({ type: 'meta', provider: req.provider, model: String(body.model), authBadge });

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json')) {
    const rawJson = await res.json().catch(() => null);
    const parsedJson = extractNonStreamingAnthropicPayload(rawJson);
    if (!parsedJson) {
      throw new Error(`Provider ${req.provider} returned a malformed Anthropic JSON response.`);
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
  const toolCalls: NormalizedToolCall[] = [];
  const partialTools = new Map<number, { id: string; name: string; json: string }>();

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(payload);
    } catch {
      return;
    }

    const errInfo = extractInlineStreamError(ev);
    if (errInfo) {
      inlineStreamError = errInfo;
      return;
    }

    const type = String(ev.type || '');
    if (type === 'content_block_start') {
      const idx = Number(ev.index ?? 0);
      const block = ev.content_block as Record<string, unknown> | undefined;
      if (block?.type === 'tool_use') {
        partialTools.set(idx, {
          id: String(block.id || `ant_tool_${Date.now()}_${idx}`),
          name: String(block.name || ''),
          json: '',
        });
      }
    } else if (type === 'content_block_delta') {
      const idx = Number(ev.index ?? 0);
      const delta = ev.delta as Record<string, unknown> | undefined;
      if (!delta) return;
      if ((delta.type === 'text_delta' || delta.type === 'text') && typeof delta.text === 'string' && delta.text) {
        outputText += delta.text;
        emit({ type: 'text', delta: delta.text });
      } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
        emit({ type: 'thinking', delta: delta.thinking });
      } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const tracked = partialTools.get(idx);
        if (tracked) tracked.json += delta.partial_json;
      }
    } else if (type === 'content_block_stop') {
      const idx = Number(ev.index ?? 0);
      const tracked = partialTools.get(idx);
      if (tracked && tracked.name) {
        const call: NormalizedToolCall = {
          id: tracked.id,
          name: tracked.name,
          arguments: repairAndParseJson(tracked.json),
          rawArguments: tracked.json,
        };
        toolCalls.push(call);
        emit({ type: 'tool_call', call });
        partialTools.delete(idx);
      }
    } else if (type === 'message_delta') {
      const delta = ev.delta as Record<string, unknown> | undefined;
      if (delta?.stop_reason) finishReason = String(delta.stop_reason);
      const usage = ev.usage as Record<string, number> | undefined;
      if (usage?.output_tokens !== undefined) {
        emit({ type: 'usage', outputTokens: usage.output_tokens });
      }
    } else if (type === 'message_start') {
      const msg = ev.message as Record<string, unknown> | undefined;
      const usage = msg?.usage as Record<string, number> | undefined;
      if (usage?.input_tokens !== undefined) {
        emit({ type: 'usage', inputTokens: usage.input_tokens });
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

  return { outputText, toolCalls, finishReason };
}
