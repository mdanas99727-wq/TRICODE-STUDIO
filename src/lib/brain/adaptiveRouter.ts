/**
 * Phase 18 — Adaptive Multi-Role Model Router.
 *
 * Logical roles:
 *   - router_triage
 *   - planner_architect
 *   - code_executor
 *   - researcher
 *   - multimodal_inspector
 *   - reviewer
 *   - deep_debugger
 *   - final_verifier
 *
 * Rules:
 *   - Single-model operation MUST work completely by default.
 *   - Multi-model routing is strictly optional and explicit.
 *   - Never transmits private workspace context to an unauthorized provider.
 *   - Records actual selected/served model & honest capability/fallback warnings.
 */

import type { ProviderId } from '../../shared/types.js';
import { detectModelCapabilities } from './capabilityAdapters.js';
import type { BrainConfig, BrainRoleId, RoleRoutingDecision } from './types.js';

export interface BrainRoleMeta {
  id: BrainRoleId;
  label: string;
  description: string;
  requiresMultimodal?: boolean;
  prefersHighReasoning?: boolean;
}

export const BRAIN_LOGICAL_ROLES: readonly BrainRoleMeta[] = [
  {
    id: 'router_triage',
    label: 'Router / Triage',
    description: 'Fast classification of intent, effort tier (T0–T3), and needed skills/tools.',
  },
  {
    id: 'planner_architect',
    label: 'Planner / Architect',
    description: 'Dependency-aware DAG planning, interfaces, and acceptance criteria.',
    prefersHighReasoning: true,
  },
  {
    id: 'code_executor',
    label: 'Code Executor',
    description: 'Generates minimal, surgical edits and concrete tool invocations.',
  },
  {
    id: 'researcher',
    label: 'Researcher',
    description: 'Synthesizes docs, web sources, and citations while resisting prompt injection.',
  },
  {
    id: 'multimodal_inspector',
    label: 'Multimodal Inspector',
    description: 'Analyzes images, PDFs, screenshots, audio, and video assets when supported.',
    requiresMultimodal: true,
  },
  {
    id: 'reviewer',
    label: 'Reviewer',
    description: 'Fresh-context critique of diffs, claims, edge cases, and security boundaries.',
    prefersHighReasoning: true,
  },
  {
    id: 'deep_debugger',
    label: 'Deep Debugger',
    description: 'Root-cause diagnosis for repeated failures, flaky tests, and complex regressions.',
    prefersHighReasoning: true,
  },
  {
    id: 'final_verifier',
    label: 'Final Verifier',
    description: 'Audits final evidence against acceptance criteria before reporting completion.',
  },
];

export interface ProviderHealthHint {
  available: boolean;
  inCooldown?: boolean;
  reason?: string;
}

export function resolveModelForRole(params: {
  role: BrainRoleId;
  config: BrainConfig;
  providerAvailability?: Partial<Record<ProviderId, ProviderHealthHint>>;
}): RoleRoutingDecision {
  const { role, config, providerAvailability } = params;
  const meta = BRAIN_LOGICAL_ROLES.find((r) => r.id === role);
  const warnings: string[] = [];

  const checkHealth = (pid: ProviderId): ProviderHealthHint =>
    providerAvailability?.[pid] || { available: true };

  // Check if explicit multi-model routing is enabled AND configured for this role
  const override = config.multiModelRoutingEnabled ? config.roleRouting[role] : undefined;

  if (override && override.providerId && override.model) {
    const isAuthorized =
      config.authorizedProviders.includes(override.providerId) ||
      override.providerId === config.selectedProvider;

    if (!isAuthorized) {
      warnings.push(
        `Blocked routing "${role}" to unauthorized provider "${override.providerId}" (private context protection). Using active model ${config.selectedProvider}:${config.selectedModel}.`
      );
      return {
        role,
        selectedProvider: config.selectedProvider,
        selectedModel: config.selectedModel,
        usedFallback: true,
        multiModelUsed: false,
        reason: `Override provider "${override.providerId}" is not authorized.`,
        capabilityWarnings: warnings,
      };
    }

    const health = checkHealth(override.providerId);
    if (!health.available || health.inCooldown) {
      warnings.push(
        `Override provider "${override.providerId}" unavailable (${health.reason || 'cooldown'}). Falling back to ${config.selectedProvider}:${config.selectedModel}.`
      );
      return {
        role,
        selectedProvider: config.selectedProvider,
        selectedModel: config.selectedModel,
        usedFallback: true,
        multiModelUsed: false,
        reason: `Override unavailable; fell back to primary selected model.`,
        capabilityWarnings: warnings,
      };
    }

    const caps = detectModelCapabilities(override.providerId, override.model);
    if (meta?.requiresMultimodal && caps.inputs.image === 'unsupported') {
      warnings.push(`Assigned model ${override.model} reports image input unsupported.`);
    }

    return {
      role,
      selectedProvider: override.providerId,
      selectedModel: override.model,
      usedFallback: false,
      multiModelUsed: override.providerId !== config.selectedProvider || override.model !== config.selectedModel,
      reason: `Explicitly routed "${role}" to authorized ${override.providerId}:${override.model}.`,
      capabilityWarnings: warnings,
    };
  }

  // Default: single-model mode works completely for every logical role
  const caps = detectModelCapabilities(config.selectedProvider, config.selectedModel);
  if (meta?.requiresMultimodal && caps.inputs.image === 'unsupported') {
    warnings.push(
      `${config.selectedProvider}:${config.selectedModel} does not support image input for multimodal inspection.`
    );
  }
  if (meta?.requiresMultimodal && caps.inputs.image === 'unknown') {
    warnings.push(
      `${config.selectedProvider}:${config.selectedModel} image input capability is unknown (verify before sending media).`
    );
  }

  const primaryHealth = checkHealth(config.selectedProvider);
  if (!primaryHealth.available || primaryHealth.inCooldown) {
    warnings.push(
      `Primary model ${config.selectedProvider}:${config.selectedModel} reports unavailable (${primaryHealth.reason || 'in cooldown'}).`
    );
  }

  return {
    role,
    selectedProvider: config.selectedProvider,
    selectedModel: config.selectedModel,
    usedFallback: false,
    multiModelUsed: false,
    reason: `Single-model execution using ${config.selectedProvider}:${config.selectedModel}.`,
    capabilityWarnings: warnings,
  };
}

export function buildAllRoleRoutingDecisions(
  config: BrainConfig,
  providerAvailability?: Partial<Record<ProviderId, ProviderHealthHint>>
): RoleRoutingDecision[] {
  return BRAIN_LOGICAL_ROLES.map((role) =>
    resolveModelForRole({ role: role.id, config, providerAvailability })
  );
}
