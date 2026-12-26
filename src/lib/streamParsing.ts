import type { NormalizedToolCall, ProviderId } from '../shared/types.js';
import { repairAndParseJson } from './toolFallback.js';

export type EmptyBrainFailureCategory =
  | 'missing_provider_config'
  | 'stream_error'
  | 'thinking_only'
  | 'tool_call_only'
  | 'truncated_response'
  | 'interrupted_stream'
  | 'empty_stream'
  | 'malformed_payload';

export interface BrainStreamDiagnostics {
  providerId: ProviderId;
  model: string;
  servedProvider?: string;
  servedModel?: string;
  transport?: string;
  sawMeta: boolean;
  sawDone: boolean;
  sawText: boolean;
  sawThinking: boolean;
  thinkingChars: number;
  toolCallCount: number;
  finishReason?: string;
  errorMessage?: string;
  errorStatus?: number;
  errorCode?: string;
}

export interface NonStreamingParsedResult {
  text: string;
  thinking: string;
  toolCalls: NormalizedToolCall[];
  finishReason?: string;
  inputTokens?: number;
  outputTokens?: number;
  error?: { message: string; status?: number; code?: string };
}

/**
 * Determines whether `temperature` should be omitted for a target provider/model.
 * Matches working Terminal behavior by never forcing `temperature` on reasoning
 * models or dynamic auto-routing gateways that may dispatch to reasoning backends.
 */
export function shouldStripTemperature(providerId: string, model?: string): boolean {
  const p = String(providerId || '').trim().toLowerCase();
  const m = String(model || '').trim().toLowerCase();
  if (p === 'gemini') return true;
  if (p === 'freellmapi' && (!m || m === 'auto')) return true;
  if (p === 'router' && (!m || m === 'auto' || m.endsWith(':auto'))) return true;
  if (p === 'openai' && (/^o[134]/.test(m) || m.includes('gpt-5') || m.includes('codex'))) {
    return true;
  }
  return false;
}

/**
 * Safely extract plain text from either a string content field or a structured
 * array of content parts (e.g. `[{ type: 'text', text: '...' }]`).
 */
export function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === 'string') {
      parts.push(part);
    } else if (part && typeof part === 'object') {
      const obj = part as Record<string, unknown>;
      if (obj.type === 'thinking' || obj.type === 'reasoning') continue;
      if (typeof obj.text === 'string' && obj.text) {
        parts.push(obj.text);
      } else if (typeof obj.content === 'string' && obj.content && obj.type === 'text') {
        parts.push(obj.content);
      }
    }
  }
  return parts.join('');
}

/**
 * Extract an inline error emitted inside an HTTP 200 SSE frame or JSON payload.
 */
export function extractInlineStreamError(
  parsed: Record<string, unknown>
): { message: string; status?: number; code?: string } | null {
  if (!parsed || typeof parsed !== 'object') return null;

  if (parsed.type === 'error' && parsed.error && typeof parsed.error === 'object') {
    const errObj = parsed.error as Record<string, unknown>;
    const message = String(errObj.message || errObj.detail || 'Upstream stream error.');
    const status = typeof errObj.status === 'number'
      ? errObj.status
      : typeof errObj.code === 'number' && errObj.code >= 400 && errObj.code < 600
      ? errObj.code
      : undefined;
    const code = typeof errObj.type === 'string'
      ? errObj.type
      : typeof errObj.code === 'string'
      ? errObj.code
      : undefined;
    return { message, status, code };
  }

  if (parsed.error !== undefined && parsed.error !== null) {
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return { message: parsed.error.trim() };
    }
    if (typeof parsed.error === 'object') {
      const errObj = parsed.error as Record<string, unknown>;
      const message = String(
        errObj.message || errObj.detail || errObj.reason || 'Upstream stream error.'
      ).trim();
      if (message) {
        const status = typeof errObj.status === 'number'
          ? errObj.status
          : typeof errObj.code === 'number' && errObj.code >= 400 && errObj.code < 600
          ? errObj.code
          : undefined;
        const code = typeof errObj.code === 'string'
          ? errObj.code
          : typeof errObj.type === 'string'
          ? errObj.type
          : undefined;
        return { message, status, code };
      }
    }
  }

  return null;
}

/**
 * Parse a non-streaming OpenAI-compatible JSON completion body into normalized fields.
 */
export function extractNonStreamingOpenAiPayload(json: unknown): NonStreamingParsedResult | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const obj = json as Record<string, unknown>;
  const inlineErr = extractInlineStreamError(obj);
  if (inlineErr) {
    return { text: '', thinking: '', toolCalls: [], error: inlineErr };
  }

  const choices = Array.isArray(obj.choices) ? obj.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  const msg = (first?.message || first?.delta) as Record<string, unknown> | undefined;

  let text = '';
  let thinking = '';
  const toolCalls: NormalizedToolCall[] = [];
  let finishReason: string | undefined;

  if (first?.finish_reason) finishReason = String(first.finish_reason);

  if (msg && typeof msg === 'object') {
    text = extractTextFromContent(msg.content);
    if (typeof msg.reasoning_content === 'string') {
      thinking = msg.reasoning_content;
    } else if (typeof msg.reasoning === 'string') {
      thinking = msg.reasoning;
    }
    if (Array.isArray(msg.tool_calls)) {
      msg.tool_calls.forEach((tc, idx) => {
        if (!tc || typeof tc !== 'object') return;
        const item = tc as Record<string, unknown>;
        const fn = item.function as Record<string, unknown> | undefined;
        const name = typeof fn?.name === 'string' ? fn.name : '';
        if (!name) return;
        const rawArgs = typeof fn?.arguments === 'string'
          ? fn.arguments
          : fn?.arguments && typeof fn.arguments === 'object'
          ? JSON.stringify(fn.arguments)
          : '{}';
        toolCalls.push({
          id: String(item.id || `oai_json_call_${Date.now()}_${idx}`),
          name,
          arguments: repairAndParseJson(rawArgs),
          rawArguments: rawArgs,
        });
      });
    }
  } else if (typeof obj.output_text === 'string' && obj.output_text) {
    text = obj.output_text;
  } else {
    return null;
  }

  const usage = obj.usage as Record<string, number> | undefined;
  return {
    text,
    thinking,
    toolCalls,
    finishReason,
    inputTokens: typeof usage?.prompt_tokens === 'number' ? usage.prompt_tokens : undefined,
    outputTokens: typeof usage?.completion_tokens === 'number' ? usage.completion_tokens : undefined,
  };
}

/**
 * Parse a non-streaming Anthropic Messages API JSON body into normalized fields.
 */
export function extractNonStreamingAnthropicPayload(json: unknown): NonStreamingParsedResult | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const obj = json as Record<string, unknown>;
  const inlineErr = extractInlineStreamError(obj);
  if (inlineErr) {
    return { text: '', thinking: '', toolCalls: [], error: inlineErr };
  }

  if (!Array.isArray(obj.content)) return null;
  let text = '';
  let thinking = '';
  const toolCalls: NormalizedToolCall[] = [];

  obj.content.forEach((block, idx) => {
    if (!block || typeof block !== 'object') return;
    const b = block as Record<string, unknown>;
    if (b.type === 'text' && typeof b.text === 'string') {
      text += b.text;
    } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
      thinking += b.thinking;
    } else if (b.type === 'tool_use' && typeof b.name === 'string' && b.name) {
      const input = b.input && typeof b.input === 'object'
        ? (b.input as Record<string, unknown>)
        : {};
      toolCalls.push({
        id: String(b.id || `ant_json_call_${Date.now()}_${idx}`),
        name: b.name,
        arguments: input,
        rawArguments: JSON.stringify(input),
      });
    }
  });

  const usage = obj.usage as Record<string, number> | undefined;
  return {
    text,
    thinking,
    toolCalls,
    finishReason: typeof obj.stop_reason === 'string' ? obj.stop_reason : undefined,
    inputTokens: typeof usage?.input_tokens === 'number' ? usage.input_tokens : undefined,
    outputTokens: typeof usage?.output_tokens === 'number' ? usage.output_tokens : undefined,
  };
}

/**
 * Classify why an Auto CLI Brain turn produced no assistant text, returning a safe
 * user-facing diagnostic message (never exposing secrets or inventing fake output).
 */
export function classifyEmptyBrainResponse(
  diag: BrainStreamDiagnostics
): { category: EmptyBrainFailureCategory; message: string; retryable: boolean } {
  const target = `${diag.servedProvider || diag.providerId}:${diag.servedModel || diag.model}`;
  const finish = diag.finishReason ? ` (finish_reason: ${diag.finishReason})` : '';

  if (diag.errorMessage) {
    return {
      category: 'stream_error',
      message: diag.errorMessage,
      retryable: diag.errorStatus !== 401 && diag.errorStatus !== 403 && diag.errorStatus !== 400,
    };
  }

  if (diag.toolCallCount > 0) {
    return {
      category: 'tool_call_only',
      message: `Brain (${target}) emitted ${diag.toolCallCount} tool call(s) instead of the required JSON orchestrator decision${finish}. Retry this step or switch Brain to a model that follows structured JSON output.`,
      retryable: true,
    };
  }

  if (diag.sawThinking || diag.thinkingChars > 0) {
    const truncated = /length|max_tokens/i.test(diag.finishReason || '');
    return {
      category: truncated ? 'truncated_response' : 'thinking_only',
      message: truncated
        ? `Brain (${target}) spent its output budget on reasoning (${diag.thinkingChars} chars) and was truncated before emitting JSON${finish}. Lower reasoning effort or switch Brain model.`
        : `Brain (${target}) emitted reasoning (${diag.thinkingChars} chars) but no final response text${finish}. Retry this step, lower reasoning effort, or switch Brain model.`,
      retryable: true,
    };
  }

  if (/length|max_tokens|content_filter|safety/i.test(diag.finishReason || '')) {
    return {
      category: 'truncated_response',
      message: `Brain (${target}) stopped with no response text${finish}. Retry this step or switch Brain model.`,
      retryable: true,
    };
  }

  if (diag.sawMeta && !diag.sawDone) {
    return {
      category: 'interrupted_stream',
      message: `Brain (${target}) stream ended before completion with no response text. Check provider connectivity/Companion Bridge and retry this step.`,
      retryable: true,
    };
  }

  return {
    category: 'empty_stream',
    message: `Brain (${target}) returned an empty response${finish} (no text, reasoning, or tool calls received). Check provider/bridge health or switch Brain model and retry.`,
    retryable: true,
  };
}
