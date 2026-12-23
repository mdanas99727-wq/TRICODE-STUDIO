/**
 * Phase 21 — Central Free-Only Policy, Unified Model Registry & Adaptive Role Routing.
 *
 * Guarantees:
 *   1. Paid providers are DISABLED by default and never silently selected or fallen back to.
 *   2. Unknown-pricing models are NEVER labeled free.
 *   3. Deduplicates identical model IDs exposed through multiple gateways while
 *      preserving actual provider & served model identity.
 *   4. Supports 8 specialized roles (router, planner, coder, researcher, vision,
 *      reviewer, verifier, embeddings) with graceful single-model fallback.
 *   5. Keeps Foundation Model, Runtime, and Brain Thinking Style strictly independent.
 */

import type { ProviderConfig, ProviderStatus } from '../../shared/types.js';
import type {
  BrainLocalModelBinding,
  ExecutionCostCategory,
  LocalRuntimeProbeResult,
  MagpieDiscoveredModel,
  ModelTaskRole,
  RoleRouteSelection,
  UnifiedModelEntry,
} from './types.js';

export function isCostCategoryAllowedByDefault(category: ExecutionCostCategory): boolean {
  return (
    category === 'local_free' ||
    category === 'free_remote_tier' ||
    category === 'limited_free_tier'
  );
}

export function formatCostCategoryLabel(category: ExecutionCostCategory): string {
  switch (category) {
    case 'local_free':
      return 'Local / No API Cost';
    case 'free_remote_tier':
      return 'Free Remote Tier';
    case 'limited_free_tier':
      return 'Limited Free Tier';
    case 'paid_disabled':
      return 'Paid / Disabled';
    case 'unknown_not_verified':
      return 'Unknown / Not Verified';
  }
}

export function canExecuteModelUnderFreePolicy(
  category: ExecutionCostCategory,
  opts?: { explicitPaidAuthorization?: boolean; allowUnknownPricing?: boolean }
): { allowed: boolean; reason?: string } {
  if (isCostCategoryAllowedByDefault(category)) return { allowed: true };
  if (category === 'paid_disabled') {
    if (opts?.explicitPaidAuthorization) return { allowed: true };
    return {
      allowed: false,
      reason: 'Blocked by Free-Only policy: paid provider requires explicit user authorization.',
    };
  }
  if (opts?.allowUnknownPricing) return { allowed: true };
  return {
    allowed: false,
    reason: 'Blocked by Free-Only policy: pricing is unverified (never assumed free automatically).',
  };
}

function normalizeCanonicalKey(id: string): string {
  const trimmed = id.trim().toLowerCase();
  const afterSlash = trimmed.includes('/') ? trimmed.split('/').slice(1).join('/') : trimmed;
  return afterSlash.replace(/:latest$/, '');
}

export interface BuildUnifiedModelRegistryInput {
  providers: ProviderConfig[];
  statuses: Record<string, ProviderStatus>;
  magpieModels?: MagpieDiscoveredModel[];
  localRuntimeProbes?: LocalRuntimeProbeResult[];
  selectedModelId?: string;
}

/**
 * Merges configured TriCode providers, Magpie discovered models, and local runtime
 * probes into ONE deduplicated registry preserving true provider & served identity.
 */
export function buildUnifiedModelRegistry(
  input: BuildUnifiedModelRegistryInput
): UnifiedModelEntry[] {
  const byKey = new Map<string, UnifiedModelEntry>();

  const upsert = (entry: UnifiedModelEntry) => {
    const existing = byKey.get(entry.canonicalKey);
    if (!existing) {
      byKey.set(entry.canonicalKey, entry);
      return;
    }
    // Merge gateway provenance without losing a verified/connected or local-free entry
    const viaSet = new Set([...existing.availableVia, ...entry.availableVia]);
    const preferNew =
      (entry.available && !existing.available) ||
      (entry.pricingCategory === 'local_free' && existing.pricingCategory !== 'local_free');
    const winner = preferNew ? entry : existing;
    byKey.set(entry.canonicalKey, {
      ...winner,
      availableVia: [...viaSet],
      selected: existing.selected || entry.selected,
    });
  };

  // 1. Local runtime probes (Ollama, LM Studio, llama.cpp, etc.)
  for (const probe of input.localRuntimeProbes || []) {
    if (!probe.reachable) continue;
    for (const m of probe.models) {
      upsert({
        canonicalKey: normalizeCanonicalKey(m.id),
        id: m.id,
        displayName: m.displayName || m.id,
        provider: probe.runtime,
        runtime: probe.runtime,
        connectionStatus: 'connected',
        available: true,
        executionLocation: 'local',
        pricingCategory: 'local_free',
        pricingNote: `Running locally via ${probe.runtime} ($0 API cost).`,
        contextWindow: m.contextWindow,
        modalities: /vl|vision|llava|gemma3/i.test(m.id) ? ['text', 'image'] : /embed/i.test(m.id) ? ['embedding', 'text'] : ['text'],
        supportsToolCalling: /qwen2\.5|llama3\.[12]|mistral|deepseek/i.test(m.id),
        supportsStructuredOutput: /qwen|llama|mistral/i.test(m.id),
        supportsReasoning: /r1|think|reason/i.test(m.id),
        selected: m.id === input.selectedModelId,
        availableVia: [probe.runtime],
      });
    }
  }

  // 2. Magpie discovered models
  for (const m of input.magpieModels || []) {
    upsert({
      canonicalKey: normalizeCanonicalKey(m.id),
      id: m.id,
      displayName: m.displayName,
      provider: m.provider,
      runtime: 'magpie',
      connectionStatus: m.pricingCategory === 'paid_disabled' ? 'disabled_paid' : 'connected',
      available: m.connectionStatus === 'available',
      executionLocation: m.executionLocation,
      pricingCategory: m.pricingCategory,
      pricingNote: m.pricingNote,
      contextWindow: m.contextWindow,
      modalities: m.modalities,
      supportsToolCalling: m.supportsToolCalling,
      supportsStructuredOutput: m.supportsStructuredOutput,
      supportsReasoning: m.supportsReasoning,
      selected: m.id === input.selectedModelId,
      availableVia: ['magpie'],
    });
  }

  // 3. Existing TriCode Studio provider configs (no duplication)
  for (const p of input.providers) {
    const st = input.statuses[p.id];
    const isHealthy = Boolean(st?.healthy);
    const isLocal = p.id === 'ollama';
    const pricingCategory: ExecutionCostCategory = isLocal
      ? 'local_free'
      : p.id === 'gemini'
      ? 'limited_free_tier'
      : p.id === 'freellmapi'
      ? 'unknown_not_verified'
      : 'paid_disabled';
    const pricingNote = isLocal
      ? 'Local Ollama runtime ($0 API cost).'
      : p.id === 'gemini'
      ? 'User BYOK key (free tier available with quota limits in Google AI Studio).'
      : p.id === 'freellmapi'
      ? 'Depends on configured FreeLLMAPI gateway (pricing not assumed free).'
      : 'External paid API — disabled by default unless user provides BYOK key and enables it.';

    const models = p.models?.length ? p.models : p.defaultModel ? [p.defaultModel] : [];
    for (const modelId of models) {
      upsert({
        canonicalKey: normalizeCanonicalKey(modelId),
        id: modelId,
        displayName: modelId,
        provider: p.id,
        runtime: p.id,
        connectionStatus:
          pricingCategory === 'paid_disabled' && !isHealthy
            ? 'disabled_paid'
            : isHealthy
            ? 'verified'
            : p.apiKey?.trim()
            ? 'configured_untested'
            : 'offline',
        available: isHealthy,
        executionLocation: isLocal ? 'local' : 'remote',
        pricingCategory,
        pricingNote,
        modalities: p.id === 'gemini' ? ['text', 'image'] : ['text'],
        supportsToolCalling: p.id === 'gemini' || p.id === 'claude' || p.id === 'openai' || isLocal,
        supportsStructuredOutput: p.id === 'gemini' || p.id === 'openai' || isLocal,
        supportsReasoning: /r1|think|opus|o3|gemini/i.test(modelId),
        selected: modelId === input.selectedModelId,
        availableVia: [p.id],
      });
    }
  }

  return [...byKey.values()];
}

/**
 * Selects the best available FREE-eligible model for a specialized role.
 * - Never silently picks a paid or unverified-pricing model.
 * - Supports single-model configurations cleanly.
 * - Preserves user's primary model when eligible.
 */
export function routeModelForRole(
  registry: UnifiedModelEntry[],
  role: ModelTaskRole,
  opts?: {
    primaryModelId?: string;
    explicitPaidAuthorization?: boolean;
    allowUnknownPricing?: boolean;
  }
): RoleRouteSelection {
  const skippedReasons: string[] = [];
  let blockedPaidCount = 0;

  const eligible = registry.filter((m) => {
    if (!m.available) {
      skippedReasons.push(`${m.id} (${m.runtime}): unavailable/offline`);
      return false;
    }
    const policy = canExecuteModelUnderFreePolicy(m.pricingCategory, opts);
    if (!policy.allowed) {
      if (m.pricingCategory === 'paid_disabled') blockedPaidCount++;
      skippedReasons.push(`${m.id} (${m.runtime}): ${policy.reason}`);
      return false;
    }
    return true;
  });

  if (eligible.length === 0) {
    return { role, skippedReasons, usedSingleModelFallback: false, blockedPaidCount };
  }

  const primary = opts?.primaryModelId
    ? eligible.find((m) => m.id === opts.primaryModelId || m.canonicalKey === normalizeCanonicalKey(opts.primaryModelId!))
    : undefined;

  const score = (m: UnifiedModelEntry): number => {
    let s = m.executionLocation === 'local' ? 10 : 4;
    if (primary && m.id === primary.id) s += 3;
    const id = m.id.toLowerCase();
    if (role === 'vision') return m.modalities.includes('image') ? s + 20 : -100;
    if (role === 'embeddings') return m.modalities.includes('embedding') ? s + 20 : -100;
    if (role === 'coder' && (/coder|code/.test(id) || m.supportsToolCalling)) s += 12;
    if ((role === 'planner' || role === 'reviewer' || role === 'verifier') && m.supportsReasoning) s += 10;
    if (role === 'router' && /3b|4b|mini|flash|light/.test(id)) s += 8;
    if (role === 'researcher' && (m.contextWindow || 0) >= 32768) s += 6;
    return s;
  };

  const specialized = eligible
    .map((m) => ({ m, s: score(m) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s);

  if (specialized.length > 0) {
    return {
      role,
      selected: specialized[0].m,
      skippedReasons,
      usedSingleModelFallback: false,
      blockedPaidCount,
    };
  }

  // Graceful single-model fallback ONLY for non-incompatible roles (never send image/embedding blindly if unsupported)
  if (role !== 'vision' && role !== 'embeddings' && eligible.length > 0) {
    return {
      role,
      selected: primary || eligible[0],
      skippedReasons,
      usedSingleModelFallback: true,
      blockedPaidCount,
    };
  }

  return {
    role,
    skippedReasons: [...skippedReasons, `No connected model supports required capability for "${role}".`],
    usedSingleModelFallback: false,
    blockedPaidCount,
  };
}

const STYLE_LABELS: Record<BrainLocalModelBinding['brainStyleId'], string> = {
  gpt: 'GPT-Inspired',
  gemini: 'Gemini-Inspired',
  claude: 'Claude-Inspired',
  tricode: 'TriCode Hybrid',
};

/**
 * Binds any foundation model (including Magpie or local Ollama/LM Studio models)
 * independently to any Brain thinking style.
 * NEVER relabels a local model as GPT, Gemini, or Claude!
 */
export function bindFoundationModelToBrainStyle(
  model: Pick<UnifiedModelEntry, 'id' | 'displayName' | 'provider' | 'runtime' | 'pricingCategory'>,
  brainStyleId: BrainLocalModelBinding['brainStyleId']
): BrainLocalModelBinding {
  const brainStyleLabel = STYLE_LABELS[brainStyleId];
  return {
    foundationModelId: model.id,
    foundationModelName: model.displayName,
    provider: model.provider,
    runtime: model.runtime,
    pricingCategory: model.pricingCategory,
    brainStyleId,
    brainStyleLabel,
    displayLabel: `${model.displayName} via ${model.runtime} · Style: ${brainStyleLabel}`,
  };
}
