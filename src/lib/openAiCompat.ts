import { ChatMessage, NormalizedMessage } from '../shared/types';

export const TEXT_ONLY_IMAGE_PLACEHOLDER =
  '[Previous image attachment omitted for text-only model]';

/**
 * Determine whether a target model/provider supports multimodal image_url parts.
 * Ollama and generic local models default to text-only unless their model name
 * clearly indicates vision support.
 */
export function isVisionCapableModel(modelId?: string, providerId?: string): boolean {
  const m = String(modelId || '').trim().toLowerCase();
  const p = String(providerId || '').trim().toLowerCase();

  if (
    /(llava|vision|-vl\b|\bvl-|bakllava|moondream|minicpm-v|qwen[\d.]*-?vl|llama-?3\.2.*vision|gemma-?3|pixtral|gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|claude-3|claude-4|gemini)/i.test(
      m
    )
  ) {
    return true;
  }

  if (p === 'ollama') return false;
  if (p === 'gemini' || p === 'claude' || p === 'openai') {
    return !/(embedding|whisper|tts|text-davinci|gpt-3\.5|o1-mini)/i.test(m);
  }
  return false;
}

/**
 * Drop failed/error-only assistant cards and empty non-tool assistant turns
 * so upstream OpenAI-compatible endpoints (especially Ollama) never receive
 * empty/null assistant history items.
 */
export function sanitizeChatHistoryForApi(
  messages: ReadonlyArray<ChatMessage | NormalizedMessage>
): NormalizedMessage[] {
  const out: NormalizedMessage[] = [];
  for (const raw of messages) {
    if (!raw) continue;
    const role = raw.role;
    const content = typeof raw.content === 'string' ? raw.content : '';
    const trimmed = content.trim();
    const toolCalls = 'toolCalls' in raw ? raw.toolCalls : undefined;
    const hasTools = Array.isArray(toolCalls) && toolCalls.length > 0;
    const hasAttachments = Array.isArray(raw.attachments) && raw.attachments.length > 0;
    const err = 'error' in raw ? raw.error : undefined;

    if (role === 'assistant') {
      // Drop error-only cards and empty assistant placeholders without tool calls
      if (Boolean(err) && !trimmed && !hasTools) continue;
      if (!trimmed && !hasTools) continue;
      if (Boolean(err) && trimmed === '(Stopped)' && !hasTools) continue;
    }

    if (role === 'user' && !trimmed && !hasAttachments) {
      continue;
    }

    out.push({
      role,
      content,
      attachments: hasAttachments ? raw.attachments : undefined,
      toolCalls: hasTools ? toolCalls : undefined,
      toolCallId: 'toolCallId' in raw ? raw.toolCallId : undefined,
      toolName: 'toolName' in raw ? raw.toolName : undefined,
      rawSteps: 'rawSteps' in raw ? raw.rawSteps : undefined,
    });
  }
  return out;
}

export interface SerializeOpenAiCompatOptions {
  systemInstruction?: string;
  supportsVision?: boolean;
  model?: string;
  providerId?: string;
}

/**
 * Shared OpenAI-compatible message serializer for Ollama, FreeLLMAPI,
 * AI Router OpenAI-compat providers, and /api/llm/stream.
 * Guarantees:
 * - Drops error-only and empty non-tool assistant turns.
 * - Never emits `content: null` on assistant messages without tool_calls (emits `""`).
 * - Emits `content: ""` safely even with tool_calls for strict Ollama compatibility.
 * - Replaces image attachments with a clean text placeholder for text-only models.
 */
export function serializeOpenAiCompatMessages(
  messages: ReadonlyArray<ChatMessage | NormalizedMessage>,
  options?: SerializeOpenAiCompatOptions
): Array<Record<string, unknown>> {
  const result: Array<Record<string, unknown>> = [];
  if (options?.systemInstruction) {
    result.push({ role: 'system', content: options.systemInstruction });
  }

  const supportsVision =
    options?.supportsVision ?? isVisionCapableModel(options?.model, options?.providerId);
  const sanitized = sanitizeChatHistoryForApi(messages);

  const validToolCallIds = new Set<string>();
  const emittedToolResultIds = new Set<string>();

  for (const m of sanitized) {
    if (m.role === 'tool') {
      const tcId = typeof m.toolCallId === 'string' ? m.toolCallId.trim() : '';
      // Drop orphaned tool messages whose tool_call_id has no preceding assistant tool_call
      // or duplicate tool responses (rejected with HTTP 400 on strict NVIDIA NIM / OpenAI APIs).
      if (!tcId || !validToolCallIds.has(tcId) || emittedToolResultIds.has(tcId)) {
        continue;
      }
      emittedToolResultIds.add(tcId);
      result.push({
        role: 'tool',
        tool_call_id: tcId,
        content: typeof m.content === 'string' ? m.content : '',
      });
      continue;
    }

    if (m.role === 'assistant') {
      const hasTools = Boolean(m.toolCalls && m.toolCalls.length > 0);
      const safeContent = typeof m.content === 'string' ? m.content : '';
      if (!safeContent.trim() && !hasTools) {
        continue;
      }
      const entry: Record<string, unknown> = {
        role: 'assistant',
        // Never emit null for Ollama / OpenAI-compat endpoints
        content: safeContent,
      };
      if (hasTools) {
        entry.tool_calls = m.toolCalls!.map((call, idx) => {
          const id =
            typeof call.id === 'string' && call.id.trim()
              ? call.id.trim()
              : `call_${result.length}_${idx}`;
          validToolCallIds.add(id);
          return {
            id,
            type: 'function',
            function: {
              name: call.name,
              arguments: JSON.stringify(call.arguments || {}),
            },
          };
        });
      }
      result.push(entry);
      continue;
    }

    // User turn
    const textContent = typeof m.content === 'string' ? m.content : '';
    const imageAtts = (m.attachments || []).filter(
      (att) =>
        att &&
        typeof att.mimeType === 'string' &&
        att.mimeType.startsWith('image/') &&
        Boolean(att.base64)
    );

    if (imageAtts.length > 0) {
      if (supportsVision) {
        const parts: Array<Record<string, unknown>> = [
          { type: 'text', text: textContent || ' ' },
          ...imageAtts.map((att) => ({
            type: 'image_url',
            image_url: { url: `data:${att.mimeType};base64,${att.base64}` },
          })),
        ];
        result.push({ role: 'user', content: parts });
      } else {
        const placeholderBlock = imageAtts.map(() => TEXT_ONLY_IMAGE_PLACEHOLDER).join('\n');
        const combined = textContent.trim()
          ? `${textContent}\n\n${placeholderBlock}`
          : placeholderBlock;
        result.push({ role: 'user', content: combined });
      }
      continue;
    }

    result.push({ role: 'user', content: textContent || ' ' });
  }

  return result;
}

const KNOWN_NON_TOOL_NVIDIA_MODEL_RE = /(deepseek-r1|gemma-2|phi-3|codegemma|starcoder|yi-large)/i;

/**
 * Normalizes OpenAI-compatible request payloads for strict NVIDIA NIM endpoints:
 * - Removes legacy `functions` / `function_call` fields.
 * - Avoids `tool_choice: 'required'` (often rejected with HTTP 400 on hosted NIM).
 * - Strips `tools` / `tool_choice` on known non-tool-capable NIM models.
 */
export function sanitizeNvidiaCompatBody(
  body: Record<string, unknown>,
  modelId?: string
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body };
  delete out.functions;
  delete out.function_call;
  const cleanModel = String(modelId || out.model || '').trim();
  if (cleanModel && KNOWN_NON_TOOL_NVIDIA_MODEL_RE.test(cleanModel)) {
    delete out.tools;
    delete out.tool_choice;
    return out;
  }
  if (out.tool_choice === 'required') {
    out.tool_choice = 'auto';
  }
  if (!Array.isArray(out.tools) || out.tools.length === 0) {
    delete out.tools;
    delete out.tool_choice;
  }
  return out;
}
