import { ModelCatalogEntry, NormalizedToolCall } from '../shared/types';

/**
 * Light JSON repair for weaker/free models that wrap JSON in code fences,
 * leave trailing commas, or emit smart quotes.
 */
export function repairAndParseJson(raw: string): Record<string, unknown> {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return {};
  try {
    const parsed = JSON.parse(cleaned);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    const fenced = cleaned
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2018\u2019]/g, "'");
    try {
      const parsed = JSON.parse(fenced);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : { value: parsed };
    } catch {
      return { raw: cleaned };
    }
  }
}

/**
 * Robust XML/JSON fallback parser for models without reliable native tool schemas
 * (e.g. FreeLLMAPI / Ollama models emitting <tool_call>{...}</tool_call>,
 * ```tool_call {...}```, or <function=Read>{"path":"..."}</function>).
 */
export function extractFallbackToolCalls(
  text: string,
  allowedToolNames?: string[]
): {
  calls: NormalizedToolCall[];
  strippedText: string;
} {
  const allowed = allowedToolNames ? new Set(allowedToolNames) : null;
  const calls: NormalizedToolCall[] = [];
  let stripped = String(text || '');

  const pushIfValid = (nameRaw: unknown, argsRaw: unknown, rawBody: string): boolean => {
    const name = typeof nameRaw === 'string' ? nameRaw.trim() : '';
    if (!name) return false;
    if (allowed && !allowed.has(name)) return false;
    const args =
      typeof argsRaw === 'object' && argsRaw !== null && !Array.isArray(argsRaw)
        ? (argsRaw as Record<string, unknown>)
        : typeof argsRaw === 'string'
        ? repairAndParseJson(argsRaw)
        : {};
    calls.push({
      id: `fallback_${Date.now()}_${calls.length}`,
      name,
      arguments: args,
      rawArguments: rawBody.trim(),
    });
    return true;
  };

  // Pattern 1 & 2: <tool_call>{...}</tool_call> and ```tool_call {...}```
  const blockPatterns = [
    /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi,
    /```tool_call\s*([\s\S]*?)\s*```/gi,
    /<tool_use>\s*([\s\S]*?)\s*<\/tool_use>/gi,
  ];
  for (const regex of blockPatterns) {
    stripped = stripped.replace(regex, (fullMatch, body: string) => {
      const parsed = repairAndParseJson(body);
      const name = parsed.name ?? parsed.tool ?? parsed.function;
      const args = parsed.arguments ?? parsed.args ?? parsed.parameters ?? parsed.input ?? {};
      if (pushIfValid(name, args, body)) return '';
      return fullMatch;
    });
  }

  // Pattern 3: <function=ToolName>{"path":"..."}</function>
  stripped = stripped.replace(
    /<function=([a-zA-Z0-9_-]+)>\s*([\s\S]*?)\s*<\/function>/gi,
    (fullMatch, name: string, body: string) => {
      if (pushIfValid(name, repairAndParseJson(body), body)) return '';
      return fullMatch;
    }
  );

  // Pattern 4: Standalone JSON fenced block with {"name":"Read","arguments":{...}} when allowedToolNames provided
  if (calls.length === 0 && allowed) {
    stripped = stripped.replace(/```json\s*([\s\S]*?)\s*```/gi, (fullMatch, body: string) => {
      const parsed = repairAndParseJson(body);
      const name = typeof parsed.name === 'string' ? parsed.name : '';
      const hasArgs =
        parsed.arguments !== undefined || parsed.args !== undefined || parsed.parameters !== undefined;
      if (name && hasArgs && pushIfValid(name, parsed.arguments ?? parsed.args ?? parsed.parameters, body)) {
        return '';
      }
      return fullMatch;
    });
  }

  return { calls, strippedText: stripped.trim() };
}

/**
 * Parse OpenAI / FreeLLMAPI / Ollama `/v1/models` responses into both flat IDs
 * and rich metadata entries preserving `available`, `unavailable_reason`,
 * `execution_status`, context window, and tool support.
 */
export function parseModelCatalogWithMeta(
  data: unknown,
  isFreeLLMAPI: boolean
): { models: string[]; catalog: ModelCatalogEntry[] } {
  const obj = (data || {}) as {
    data?: Array<Record<string, unknown>>;
    models?: Array<Record<string, unknown>>;
  };
  const rawList = Array.isArray(obj.data)
    ? obj.data
    : Array.isArray(obj.models)
    ? obj.models
    : [];

  const seen = new Set<string>();
  const catalog: ModelCatalogEntry[] = [];

  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id || raw.name || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const execStatus =
      typeof raw.execution_status === 'string'
        ? raw.execution_status
        : typeof raw.status === 'string'
        ? raw.status
        : undefined;
    const unavailableReason =
      typeof raw.unavailable_reason === 'string'
        ? raw.unavailable_reason
        : typeof raw.reason === 'string'
        ? raw.reason
        : undefined;

    let available: boolean | undefined;
    if (typeof raw.available === 'boolean') {
      available = raw.available;
    } else if (execStatus) {
      const lower = execStatus.toLowerCase();
      if (lower === 'no_key' || lower === 'needs_key' || lower === 'needskey' || lower === 'unavailable' || lower === 'disabled') {
        available = false;
      } else if (lower === 'ready' || lower === 'available' || lower === 'ok' || lower === 'active') {
        available = true;
      }
    } else if (unavailableReason) {
      available = false;
    }

    const ctxRaw =
      raw.context_window ??
      raw.context_length ??
      raw.max_context_tokens ??
      raw.input_token_limit;
    const contextWindow =
      typeof ctxRaw === 'number' && Number.isFinite(ctxRaw) && ctxRaw > 0
        ? ctxRaw
        : undefined;

    const caps = (raw.capabilities || {}) as Record<string, unknown>;
    let supportsTools: boolean | undefined;
    if (typeof raw.supports_tools === 'boolean') supportsTools = raw.supports_tools;
    else if (typeof raw.tool_calling === 'boolean') supportsTools = raw.tool_calling;
    else if (typeof raw.tools === 'boolean') supportsTools = raw.tools;
    else if (typeof caps.tools === 'boolean') supportsTools = caps.tools;
    else if (typeof caps.function_calling === 'boolean') supportsTools = caps.function_calling;

    catalog.push({
      id,
      label: typeof raw.display_name === 'string' ? raw.display_name : typeof raw.label === 'string' ? raw.label : undefined,
      available,
      unavailableReason,
      executionStatus: execStatus,
      contextWindow,
      supportsTools,
      ownedBy: typeof raw.owned_by === 'string' ? raw.owned_by : undefined,
    });
    if (catalog.length >= 200) break;
  }

  if (isFreeLLMAPI) {
    const existingAuto = catalog.find((c) => c.id === 'auto');
    const rest = catalog.filter((c) => c.id !== 'auto');
    // Auto Router dynamically chooses backend models; do not display a synthetic fixed cap (e.g. 200k).
    const autoEntry: ModelCatalogEntry = existingAuto
      ? {
          ...existingAuto,
          available: existingAuto.available ?? true,
          label: existingAuto.label || 'Auto Router (provider-managed)',
          contextWindow: undefined,
        }
      : { id: 'auto', label: 'Auto Router (provider-managed)', available: true, contextWindow: undefined };
    const ordered = [autoEntry, ...rest];
    return {
      models: ordered.map((c) => c.id),
      catalog: ordered,
    };
  }

  return {
    models: catalog.map((c) => c.id),
    catalog,
  };
}
