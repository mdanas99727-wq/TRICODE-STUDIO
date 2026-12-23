import { NormalizedMessage, ProviderId } from '../shared/types';

export interface BashNormalizationResult {
  ok: boolean;
  command: string;
  sourceKey?: 'command' | 'cmd' | 'script';
  error?: string;
}

/**
 * Extracts a thought signature string from a Gemini Interactions step or REST part.
 * Supports `thoughtSignature` (SDK), `thought_signature` (REST), and `signature` (Interactions API).
 */
export function extractSignatureFromStep(step: Record<string, unknown> | undefined | null): string | undefined {
  if (!step || typeof step !== 'object') return undefined;
  const candidate =
    (typeof step.thoughtSignature === 'string' && step.thoughtSignature) ||
    (typeof step.thought_signature === 'string' && step.thought_signature) ||
    (typeof step.signature === 'string' && step.signature) ||
    '';
  return candidate ? candidate : undefined;
}

/**
 * Normalizes Bash/PowerShell tool arguments.
 * Accepts alias keys (`command`, `cmd`, `script`) and rejects empty/whitespace commands cleanly
 * so they never hit /shell/exec or spam Raw Shell with "Empty command.".
 */
export function normalizeBashArgs(args: Record<string, unknown> | undefined | null): BashNormalizationResult {
  const safe = args && typeof args === 'object' ? args : {};
  const keys: Array<'command' | 'cmd' | 'script'> = ['command', 'cmd', 'script'];
  for (const key of keys) {
    const val = safe[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return {
        ok: true,
        command: val.trim(),
        sourceKey: key,
      };
    }
  }
  return {
    ok: false,
    command: '',
    error:
      'Invalid Bash tool call: `command` must be a non-empty string (accepted keys: command, cmd, script). Nothing was executed.',
  };
}

export interface BuildGeminiStepsOptions {
  /**
   * When true, attaches `thought_signature: 'skip_thought_signature_validator'` ONLY as a
   * last-resort fallback for synthetic / cross-model tool calls that have no valid signature.
   */
  allowSkipValidatorFallback?: boolean;
}

/**
 * Checks whether the previous assistant tool-calling turn came from a different provider or Gemini model.
 */
export function hasCrossModelToolHistory(
  messages: NormalizedMessage[],
  targetModel: string
): boolean {
  return messages.some((m) => {
    if (m.role !== 'assistant') return false;
    const hasToolsOrSteps = Boolean((m.toolCalls && m.toolCalls.length > 0) || (m.rawSteps && m.rawSteps.length > 0));
    if (!hasToolsOrSteps) return false;
    if (!m.sourceProvider && !m.sourceModel) return false;
    return m.sourceProvider !== 'gemini' || m.sourceModel !== targetModel;
  });
}

function deepCloneStep(step: Record<string, unknown>): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(step)) as Record<string, unknown>;
  } catch {
    return { ...step };
  }
}

function stripSignatureFields(step: Record<string, unknown>): Record<string, unknown> {
  const clone = deepCloneStep(step);
  delete clone.thoughtSignature;
  delete clone.thought_signature;
  delete clone.signature;
  return clone;
}

/**
 * Builds stateless Gemini Interactions API `input` steps while guaranteeing:
 * 1. Verbatim replay of `rawSteps` (including `thought`, `function_call`, `model_output`, and exact signatures)
 *    when the assistant turn originated from the SAME Gemini model.
 * 2. Strict non-interleaved ordering: ALL `function_call` steps for a turn appear before ALL matching
 *    `function_result` steps, with `call_id` matching `id`.
 * 3. Cross-model / cross-provider safety: foreign signatures are NEVER sent to Gemini.
 *    If `allowSkipValidatorFallback` is true, synthetic non-matching `function_call` steps get
 *    `thought_signature: 'skip_thought_signature_validator'`.
 */
export function buildGeminiInputSteps(
  messages: NormalizedMessage[],
  targetModel: string,
  options: BuildGeminiStepsOptions = {}
): Array<Record<string, unknown>> {
  const inputSteps: Array<Record<string, unknown>> = [];

  let i = 0;
  while (i < messages.length) {
    const msg = messages[i];

    if (msg.role === 'user') {
      const contentBlocks: Array<Record<string, unknown>> = [];
      if (msg.attachments && msg.attachments.length > 0) {
        for (const att of msg.attachments) {
          contentBlocks.push({
            type: att.mimeType.startsWith('image/') ? 'image' : 'document',
            mime_type: att.mimeType,
            data: att.base64,
          });
        }
      }
      contentBlocks.push({ type: 'text', text: msg.content || ' ' });
      inputSteps.push({ type: 'user_input', content: contentBlocks });
      i++;
      continue;
    }

    if (msg.role === 'assistant') {
      const sameGeminiModel =
        msg.sourceProvider === 'gemini' &&
        Boolean(msg.sourceModel) &&
        msg.sourceModel === targetModel;

      // Peek immediately following tool results so we NEVER emit orphaned function_call steps
      // when reconstructing cross-turn history without matching function_result entries.
      const toolResultsPeek: NormalizedMessage[] = [];
      let peekIdx = i + 1;
      while (peekIdx < messages.length && messages[peekIdx].role === 'tool') {
        toolResultsPeek.push(messages[peekIdx]);
        peekIdx++;
      }
      const hasToolResults = toolResultsPeek.length > 0;
      const resultCallIds = new Set(toolResultsPeek.map((tr) => tr.toolCallId || '').filter(Boolean));

      // Case A: Verbatim rawSteps from the exact same Gemini model
      if (sameGeminiModel && msg.rawSteps && msg.rawSteps.length > 0) {
        const emittedCallIds = new Set<string>();
        for (const raw of msg.rawSteps) {
          if (!raw || typeof raw !== 'object') continue;
          if (raw.type === 'function_call') {
            const callId = typeof raw.id === 'string' ? raw.id : '';
            // Drop orphaned function_call steps if no tool results follow this assistant message
            if (!hasToolResults || (callId && resultCallIds.size > 0 && !resultCallIds.has(callId))) {
              continue;
            }
            const cloned = deepCloneStep(raw);
            if (!extractSignatureFromStep(cloned) && options.allowSkipValidatorFallback) {
              cloned.thought_signature = 'skip_thought_signature_validator';
            }
            if (callId) emittedCallIds.add(callId);
            inputSteps.push(cloned);
            continue;
          }
          inputSteps.push(deepCloneStep(raw));
        }
        // Fallback: if msg.toolCalls had matching tool results not yet emitted via rawSteps
        if (hasToolResults && msg.toolCalls && msg.toolCalls.length > 0) {
          for (const call of msg.toolCalls) {
            if (emittedCallIds.has(call.id)) continue;
            if (resultCallIds.size > 0 && !resultCallIds.has(call.id)) continue;
            const fcStep = call.rawStep
              ? deepCloneStep(call.rawStep)
              : {
                  type: 'function_call',
                  id: call.id,
                  name: call.name,
                  arguments: call.arguments || {},
                };
            const sig = call.thoughtSignature || extractSignatureFromStep(fcStep);
            if (sig && !extractSignatureFromStep(fcStep)) {
              fcStep.signature = sig;
            } else if (!sig && options.allowSkipValidatorFallback) {
              fcStep.thought_signature = 'skip_thought_signature_validator';
            }
            inputSteps.push(fcStep);
          }
        }
      } else {
        // Case B: Reconstruct safely (either text-only or cross-model/legacy turn)
        if (msg.content && msg.content.trim().length > 0) {
          inputSteps.push({
            type: 'model_output',
            content: [{ type: 'text', text: msg.content }],
          });
        }
        if (hasToolResults && msg.toolCalls && msg.toolCalls.length > 0) {
          for (let idx = 0; idx < msg.toolCalls.length; idx++) {
            const call = msg.toolCalls[idx];
            if (resultCallIds.size > 0 && !resultCallIds.has(call.id)) continue;
            if (sameGeminiModel && call.rawStep) {
              const cloned = deepCloneStep(call.rawStep);
              if (!extractSignatureFromStep(cloned) && options.allowSkipValidatorFallback) {
                cloned.thought_signature = 'skip_thought_signature_validator';
              }
              inputSteps.push(cloned);
              continue;
            }
            const fcStep: Record<string, unknown> = {
              type: 'function_call',
              id: call.id,
              name: call.name,
              arguments: call.arguments || {},
            };
            // Preserve signature ONLY when same Gemini model
            if (sameGeminiModel) {
              const sig = call.thoughtSignature || extractSignatureFromStep(call.rawStep);
              if (sig) {
                fcStep.signature = sig;
              } else if (options.allowSkipValidatorFallback) {
                fcStep.thought_signature = 'skip_thought_signature_validator';
              }
            } else if (options.allowSkipValidatorFallback) {
              // Last-resort fallback for synthetic / cross-model calls
              fcStep.thought_signature = 'skip_thought_signature_validator';
            }
            inputSteps.push(stripIfForeign(fcStep, sameGeminiModel, Boolean(options.allowSkipValidatorFallback)));
          }
        }
      }

      // Collect ALL immediately following tool results in order so they are NEVER interleaved
      // with function_call steps, and match call_id to the emitted function_call ids.
      const toolResults: NormalizedMessage[] = [];
      let j = i + 1;
      while (j < messages.length && messages[j].role === 'tool') {
        toolResults.push(messages[j]);
        j++;
      }

      if (toolResults.length > 0) {
        const expectedOrder = (msg.toolCalls || []).map((c) => c.id);
        const orderedResults =
          expectedOrder.length > 0
            ? [...toolResults].sort((a, b) => {
                const ia = expectedOrder.indexOf(a.toolCallId || '');
                const ib = expectedOrder.indexOf(b.toolCallId || '');
                if (ia === -1 && ib === -1) return 0;
                if (ia === -1) return 1;
                if (ib === -1) return -1;
                return ia - ib;
              })
            : toolResults;

        for (const tr of orderedResults) {
          inputSteps.push({
            type: 'function_result',
            call_id: tr.toolCallId || `call_${Date.now()}`,
            name: tr.toolName || 'tool',
            result: tr.content,
          });
        }
      }

      i = j;
      continue;
    }

    // Standalone tool result (should not normally happen, keep safely)
    if (msg.role === 'tool') {
      inputSteps.push({
        type: 'function_result',
        call_id: msg.toolCallId || `call_${Date.now()}`,
        name: msg.toolName || 'tool',
        result: msg.content,
      });
    }
    i++;
  }

  return inputSteps;
}

function stripIfForeign(
  step: Record<string, unknown>,
  sameGeminiModel: boolean,
  keepSkipValidator: boolean
): Record<string, unknown> {
  if (sameGeminiModel) return step;
  const cleaned = stripSignatureFields(step);
  if (keepSkipValidator) {
    cleaned.thought_signature = 'skip_thought_signature_validator';
  }
  return cleaned;
}

/**
 * Counts added/removed lines in a unified diff string for tool card badges (+12 / -4).
 */
export function computeDiffStats(diff?: string): { added: number; removed: number } {
  if (!diff) return { added: 0, removed: 0 };
  let added = 0;
  let removed = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+') && !line.startsWith('+++')) added++;
    else if (line.startsWith('-') && !line.startsWith('---')) removed++;
  }
  return { added, removed };
}

/**
 * Detects whether a cross-model/provider switch happened relative to session history with tool calls.
 */
export function isModelSwitchWithToolHistory(
  entries: Array<{ kind: string; provider?: ProviderId; model?: string; tool?: unknown }>,
  nextProvider: ProviderId,
  nextModel: string
): { switched: boolean; previousLabel?: string } {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.kind === 'assistant' && e.provider && e.model) {
      if (e.provider !== nextProvider || e.model !== nextModel) {
        return { switched: true, previousLabel: `${e.provider}:${e.model}` };
      }
      return { switched: false };
    }
  }
  return { switched: false };
}
