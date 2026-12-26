/**
 * Phase 18 — Model Capability Adapters & Provider Reasoning Effort Mapping.
 *
 * Strictly honest capability reporting:
 *   - Never claims unsupported modalities, context limits, or reasoning effort knobs.
 *   - Never sends unsupported parameters to provider APIs.
 *   - Distinguishes known catalog specs, runtime-synced metadata, and conservative defaults.
 */

import type { ModelCatalogEntry, ProviderId } from '../../shared/types.js';
import type {
  BrainReasoningEffort,
  ModelCapabilityProfile,
  ReasoningEffortMappingResult,
} from './types.js';

export const ALL_EFFORTS: BrainReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'max', 'ultra'];

export const ULTRA_ORCHESTRATION_PROFILE = {
  id: 'ultra' as const,
  label: 'Ultra (Native Max + Orchestration Rigor)',
  summary:
    'Maps native API/CLI effort to the highest genuinely supported level for the active target, and activates deeper planning, acceptance-criteria-first execution, adversarial verification, and fresh-context review without hidden parallel provider calls.',
  requiresAcceptanceCriteriaFirst: true,
  verificationDepth: 'adversarial' as const,
  requireIndependentReview: true,
  maxRetriesBeforePivot: 1,
  allowHiddenParallelProviderCalls: false,
} as const;

export function detectModelCapabilities(
  providerId: ProviderId,
  model: string,
  syncedEntry?: ModelCatalogEntry
): ModelCapabilityProfile {
  const m = (model || '').trim().toLowerCase();

  // Gemini family (verified against @google/genai@2.32.0 Interactions API)
  if (providerId === 'gemini' || m.startsWith('gemini-')) {
    const isFlashLite = m.includes('flash-lite');
    const isHydrogen = m.includes('hydrogen');
    return {
      providerId,
      model: model || 'gemini-helium',
      contextWindow: syncedEntry?.contextWindow ?? 1_048_576,
      maxOutputTokens: isFlashLite ? 16_384 : 65_536,
      inputs: {
        text: 'supported',
        image: 'supported',
        pdf: 'supported',
        audio: 'supported',
        video: 'supported',
      },
      features: {
        structuredOutput: 'supported',
        functionCalling: 'supported',
        parallelToolCalling: 'supported',
        reasoningEffort: 'supported',
        streaming: 'supported',
        caching: 'supported',
      },
      supportedEffortLevels: isFlashLite
        ? ['minimal', 'low']
        : isHydrogen
        ? ['low', 'medium', 'high']
        : ['minimal', 'low', 'medium', 'high'],
      modalitiesNote: isFlashLite
        ? 'Supports minimal/low thinking_level only on @google/genai 2.32.0; "max" is unsupported.'
        : 'Supports minimal/low/medium/high thinking_level on @google/genai 2.32.0; "max" (xhigh) requires SDK >= 3.1.0.',
      source: 'known_catalog',
    };
  }

  // Anthropic Claude family
  if (providerId === 'claude' || m.includes('claude')) {
    const isExtendedThinking =
      m.includes('sonnet-4') ||
      m.includes('opus-4') ||
      m.includes('3-7-sonnet') ||
      m.includes('claude-4') ||
      m.includes('claude-3.7');
    return {
      providerId,
      model: model || 'claude-sonnet-4',
      contextWindow: syncedEntry?.contextWindow ?? 200_000,
      maxOutputTokens: 16_384,
      inputs: {
        text: 'supported',
        image: 'supported',
        pdf: 'supported',
        audio: 'unsupported',
        video: 'unsupported',
      },
      features: {
        structuredOutput: 'supported',
        functionCalling: 'supported',
        parallelToolCalling: 'supported',
        reasoningEffort: isExtendedThinking ? 'supported' : 'unsupported',
        streaming: 'supported',
        caching: 'supported',
      },
      supportedEffortLevels: isExtendedThinking ? ['low', 'medium', 'high', 'max'] : [],
      modalitiesNote: isExtendedThinking
        ? 'Supports extended thinking mapped to max_tokens budget; "minimal" is not mapped separately.'
        : 'Standard Messages API model; reasoning effort control is unavailable.',
      source: 'known_catalog',
    };
  }

  // OpenAI family
  if (providerId === 'openai' || /^gpt-|^o[134]/.test(m)) {
    const isReasoningModel = /^o[134]/.test(m) || m.includes('gpt-5') || m.includes('codex');
    return {
      providerId,
      model: model || 'gpt-4o',
      contextWindow: syncedEntry?.contextWindow ?? (m.includes('gpt-5') || /^o[34]/.test(m) ? 200_000 : 128_000),
      maxOutputTokens: isReasoningModel ? 32_768 : 16_384,
      inputs: {
        text: 'supported',
        image: m.includes('mini') && m.startsWith('o1') ? 'unsupported' : 'supported',
        pdf: m.includes('gpt-4') || m.includes('gpt-5') ? 'supported' : 'unknown',
        audio: 'unknown',
        video: 'unsupported',
      },
      features: {
        structuredOutput: 'supported',
        functionCalling: 'supported',
        parallelToolCalling: 'supported',
        reasoningEffort: isReasoningModel ? 'supported' : 'unsupported',
        streaming: 'supported',
        caching: 'supported',
      },
      supportedEffortLevels: isReasoningModel ? ['minimal', 'low', 'medium', 'high'] : [],
      modalitiesNote: isReasoningModel
        ? 'Supports reasoning_effort (minimal/low/medium/high); "max" is not sent directly.'
        : 'Standard chat completions model; reasoning_effort parameter is stripped automatically.',
      source: 'known_catalog',
    };
  }

  // FreeLLMAPI / Router / Ollama / Custom — honest conservative detection
  const syncedSupportsTools =
    syncedEntry?.supportsTools === true
      ? 'supported'
      : syncedEntry?.supportsTools === false
      ? 'unsupported'
      : 'unknown';

  const isFreeLlmAuto = providerId === 'freellmapi' && (!m || m === 'auto');
  return {
    providerId,
    model: model || 'auto',
    // Never impose or fabricate a fixed context window (e.g. 200k) for FreeLLMAPI Auto Router
    contextWindow: isFreeLlmAuto ? null : (syncedEntry?.contextWindow ?? null),
    maxOutputTokens: null,
    inputs: {
      text: 'supported',
      image: 'unknown',
      pdf: 'unknown',
      audio: 'unknown',
      video: 'unsupported',
    },
    features: {
      structuredOutput: 'unknown',
      functionCalling: syncedSupportsTools,
      parallelToolCalling: 'unknown',
      reasoningEffort: 'unsupported',
      streaming: 'supported',
      caching: 'unknown',
    },
    supportedEffortLevels: [],
    modalitiesNote: isFreeLlmAuto
      ? 'FreeLLMAPI Auto Router dispatches to a backend model managed by your gateway. Context window, pricing, multimodal support, and reasoning-effort parameters are provider-managed (not assumed fixed or guaranteed free).'
      : providerId === 'freellmapi'
      ? 'Gateway routes to the configured backend model; multimodal, pricing, and reasoning-effort flags are unknown until verified.'
      : providerId === 'ollama'
      ? 'Local Ollama model capabilities depend on the installed model manifest; reasoning effort knob is not sent.'
      : 'Custom endpoint capabilities are conservatively marked unknown until reported by provider metadata.',
    source: isFreeLlmAuto ? 'conservative_default' : syncedEntry ? 'runtime_synced' : 'conservative_default',
  };
}

export function mapReasoningEffortForProvider(
  providerId: ProviderId,
  model: string,
  requested: BrainReasoningEffort,
  syncedEntry?: ModelCatalogEntry
): ReasoningEffortMappingResult {
  const caps = detectModelCapabilities(providerId, model, syncedEntry);
  const availableOptions = caps.supportedEffortLevels;

  const isUltra = requested === 'ultra';
  const ultraMeta = isUltra
    ? {
        orchestrationLevel: 'ultra' as const,
        orchestrationSummary: ULTRA_ORCHESTRATION_PROFILE.summary,
      }
    : {};

  if (caps.features.reasoningEffort !== 'supported' || availableOptions.length === 0) {
    const isFreeLlmAuto = providerId === 'freellmapi' && ((model || '').trim().toLowerCase() === 'auto' || !model.trim());
    return {
      requested,
      supported: false,
      sentLevel: undefined,
      apiParam: undefined,
      ...ultraMeta,
      warning: isFreeLlmAuto
        ? `Reasoning effort "${requested}" is not sent as an API parameter to freellmapi:auto because the Auto Router manages heterogeneous backend models; parameter will be omitted. TriCode orchestration effort ("${requested}") remains active independently.`
        : isUltra
        ? `Native reasoning effort "ultra" is not supported by ${providerId}:${model}; API parameter will be omitted while TriCode orchestration-level Ultra profile remains active.`
        : `Reasoning effort "${requested}" is not supported by ${providerId}:${model}; parameter will be omitted.`,
      availableOptions: [],
      providerId,
      model,
    };
  }

  if (providerId === 'gemini' || model.toLowerCase().startsWith('gemini-')) {
    if (availableOptions.includes(requested)) {
      return {
        requested,
        supported: true,
        sentLevel: requested,
        apiParam: 'generation_config.thinking_level',
        availableOptions,
        providerId,
        model,
      };
    }
    // Never silently claim "max" or "ultra" was sent natively when SDK only supports up to "high"
    const fallback = availableOptions[availableOptions.length - 1];
    return {
      requested,
      supported: false,
      sentLevel: fallback,
      apiParam: 'generation_config.thinking_level',
      ...ultraMeta,
      warning: isUltra
        ? `"ultra" is not a native @google/genai 2.32.0 thinking_level; sending highest supported level "${fallback}" with TriCode orchestration-level Ultra profile active.`
        : `"${requested}" is unsupported on ${model} (@google/genai 2.32.0); clamping to highest supported level "${fallback}".`,
      availableOptions,
      providerId,
      model,
    };
  }

  if (providerId === 'claude' || model.toLowerCase().includes('claude')) {
    const sent = availableOptions.includes(requested)
      ? requested
      : requested === 'minimal'
      ? 'low'
      : availableOptions[availableOptions.length - 1];
    const supported = availableOptions.includes(requested);
    return {
      requested,
      supported,
      sentLevel: sent,
      apiParam: 'max_tokens_budget',
      ...ultraMeta,
      warning: supported
        ? undefined
        : isUltra
        ? `"ultra" maps to highest supported native Claude level "${sent}" plus TriCode orchestration-level Ultra rigor (deeper planning, adversarial verification, no invented --effort ultra flag).`
        : `"${requested}" is not directly mapped for ${model}; using "${sent}" token budget.`,
      availableOptions,
      providerId,
      model,
    };
  }

  if (providerId === 'openai' || /^gpt-|^o[134]/.test(model.toLowerCase())) {
    const supported = availableOptions.includes(requested);
    const sent = supported ? requested : availableOptions[availableOptions.length - 1];
    return {
      requested,
      supported,
      sentLevel: sent,
      apiParam: 'reasoning_effort',
      ...ultraMeta,
      warning: supported
        ? undefined
        : isUltra
        ? `"ultra" is not a native reasoning_effort value on ${model}; sending highest supported level "${sent}" with TriCode orchestration-level Ultra profile active.`
        : `"${requested}" is unsupported on ${model}; clamping to "${sent}".`,
      availableOptions,
      providerId,
      model,
    };
  }

  return {
    requested,
    supported: false,
    ...ultraMeta,
    warning: isUltra
      ? `Provider "${providerId}" does not advertise native reasoning effort controls; parameter omitted while TriCode orchestration-level Ultra profile remains active.`
      : `Provider "${providerId}" does not advertise reasoning effort controls.`,
    availableOptions: [],
    providerId,
    model,
  };
}

/**
 * Safe request payload sanitizer — strips unsupported effort/temperature params
 * before dispatching to a provider adapter.
 */
export function buildSafeProviderParams(params: {
  providerId: ProviderId;
  model: string;
  requestedEffort?: BrainReasoningEffort;
  temperature?: number;
  maxTokens?: number;
  wantsStructuredOutput?: boolean;
  wantsTools?: boolean;
  syncedEntry?: ModelCatalogEntry;
}): {
  effort?: BrainReasoningEffort;
  temperature?: number;
  maxTokens?: number;
  includeTools: boolean;
  warnings: string[];
  reasoningMapping?: ReasoningEffortMappingResult;
  capabilities: ModelCapabilityProfile;
} {
  const capabilities = detectModelCapabilities(params.providerId, params.model, params.syncedEntry);
  const warnings: string[] = [];
  let reasoningMapping: ReasoningEffortMappingResult | undefined;
  let effort: BrainReasoningEffort | undefined;

  if (params.requestedEffort) {
    reasoningMapping = mapReasoningEffortForProvider(
      params.providerId,
      params.model,
      params.requestedEffort,
      params.syncedEntry
    );
    if (reasoningMapping.sentLevel && ALL_EFFORTS.includes(reasoningMapping.sentLevel as BrainReasoningEffort)) {
      effort = reasoningMapping.sentLevel as BrainReasoningEffort;
    }
    if (reasoningMapping.warning) {
      warnings.push(reasoningMapping.warning);
    }
  }

  let temperature = params.temperature;
  if (params.providerId === 'gemini') {
    temperature = undefined;
  } else if (
    params.providerId === 'openai' &&
    /^o[134]/.test(params.model.toLowerCase()) &&
    typeof temperature === 'number'
  ) {
    warnings.push(`Temperature stripped for OpenAI reasoning model ${params.model}.`);
    temperature = undefined;
  }

  let maxTokens = params.maxTokens;
  if (typeof maxTokens === 'number' && capabilities.maxOutputTokens !== null && maxTokens > capabilities.maxOutputTokens) {
    warnings.push(`maxTokens clamped from ${maxTokens} to ${capabilities.maxOutputTokens} for ${params.model}.`);
    maxTokens = capabilities.maxOutputTokens;
  }

  const includeTools = Boolean(params.wantsTools && capabilities.features.functionCalling !== 'unsupported');
  if (params.wantsTools && !includeTools) {
    warnings.push(`Tool calling stripped because ${params.model} explicitly marks function calling unsupported.`);
  }

  return {
    effort,
    temperature,
    maxTokens,
    includeTools,
    warnings,
    reasoningMapping,
    capabilities,
  };
}

export function getEffectiveContextLimit(
  caps: ModelCapabilityProfile,
  fallbackLimit = 128_000
): number {
  return caps.contextWindow && caps.contextWindow > 4_096 ? caps.contextWindow : fallbackLimit;
}
