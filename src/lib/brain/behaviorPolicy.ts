/**
 * Phase 19 — Observable Brain Behavior Policy Engine & Secret Redactor.
 *
 * Translates each Brain profile manifest (`gpt_inspired`, `gemini_inspired`,
 * `claude_inspired`, `tricode_hybrid`, or validated custom profile) into a
 * concrete, actionable execution policy that genuinely changes HOW TriCode:
 *   - structures plans
 *   - retrieves and prioritizes context
 *   - selects and batches tools
 *   - delegates specialists & runs parallel discovery
 *   - modifies code
 *   - verifies results
 *   - recovers from failures
 *   - formats communication outputs
 *
 * Security invariants are NEVER relaxed by any behavior policy.
 */

import { selectMinimalSpecialists } from './agentCoordination.js';
import { classifyTaskEffortTier } from './effortAndPermissions.js';
import { listAllBrainProfiles, resolveBrainProfile } from './profileRegistry.js';
import type {
  BehaviorProfileId,
  BrainConfig,
  BrainProfileManifest,
  EffortTier,
  SpecialistRoleId,
} from './types.js';

export type CodeModificationMethod =
  | 'outcome_milestone_patch'
  | 'parallel_synthesized_edit'
  | 'surgical_minimal_diff'
  | 'adaptive_tiered_patch';

export interface BrainBehaviorPolicy {
  profileId: BehaviorProfileId;
  profileName: string;
  effortTier: EffortTier;
  orchestrationEffort?: 'ultra';
  planningStructure: {
    style: BrainProfileManifest['planningStrategy']['decompositionStyle'];
    maxSteps: number;
    acceptanceCriteriaFirst: boolean;
    directive: string;
  };
  contextRetrieval: {
    strategy: BrainProfileManifest['contextStrategy']['defaultMode'];
    discoveryOrder: string[];
    maxFilesPerDiscoveryPass: number;
    preferTargetedReads: boolean;
    directive: string;
  };
  toolSelection: {
    parallelReadOnlyBatchSize: number;
    preferStructuredOutput: boolean;
    inspectBeforeModify: boolean;
    citeSourcesAndLines: boolean;
    directive: string;
  };
  delegation: {
    coordinationMode: BrainProfileManifest['delegationRules']['defaultCoordinationMode'];
    selectedSpecialists: SpecialistRoleId[];
    maxConcurrentReadOnlyAgents: number;
    singleWriterPerFile: true;
    requireIndependentReview: boolean;
  };
  codeModification: {
    method: CodeModificationMethod;
    directive: string;
  };
  verification: {
    depth: BrainProfileManifest['verificationRequirements']['defaultDepth'];
    requiredChecks: string[];
    blockFalseCompletion: true;
    directive: string;
  };
  recovery: {
    maxRetriesBeforePivot: number;
    escalationThreshold: number;
    pivotDirective: string;
  };
  communication: {
    preference: BrainProfileManifest['communicationStyle']['defaultPreference'];
    tone: string;
    progressFormat: string;
    completionFormat: string;
    summaryFields: BrainProfileManifest['communicationStyle']['reasoningSummaryFields'];
  };
  /** Immutable baseline identical across all profiles */
  securityFloorChecksum: 'immutable-p0-p4-v1';
}

const CODE_MOD_BY_STYLE: Record<
  BrainProfileManifest['planningStrategy']['decompositionStyle'],
  { method: CodeModificationMethod; directive: string }
> = {
  outcome_milestones: {
    method: 'outcome_milestone_patch',
    directive: 'Deliver complete vertical slices aligned to each milestone and verify acceptance criteria after each slice.',
  },
  parallel_workstreams: {
    method: 'parallel_synthesized_edit',
    directive: 'Map all cross-file dependencies and modalities in parallel first, then execute coordinated non-overlapping edits.',
  },
  ledger_steps: {
    method: 'surgical_minimal_diff',
    directive: 'Inspect exact target lines before editing; apply the smallest reversible diff possible with zero unrelated refactors.',
  },
  adaptive_hybrid: {
    method: 'adaptive_tiered_patch',
    directive: 'Scale edit scope to effort tier: minimal patch for T1, parallel discovery + milestone slices + surgical edits for T2/T3.',
  },
};

export function deriveBrainBehaviorPolicy(params: {
  profileId: BehaviorProfileId;
  goal: string;
  config?: Partial<BrainConfig>;
  customProfiles?: BrainProfileManifest[];
}): BrainBehaviorPolicy {
  const { profile } = resolveBrainProfile(params.profileId, params.customProfiles || []);
  const effort = classifyTaskEffortTier(params.goal);
  const g = params.goal.toLowerCase();

  const needsResearch = /\b(?:research|docs?|compare|sources?|cite|web|url|latest|api reference)\b/.test(g);
  const needsSecurityReview = /\b(?:auth|oauth|security|secret|vault|permission|rule|ssrf|xss|injection|migration|prod)\b/.test(g);
  const needsBrowserCheck = /\b(?:ui|layout|screenshot|browser|responsive|page|tab|modal|css|render)\b/.test(g);

  const coordMode = params.config?.agentCoordinationMode || profile.delegationRules.defaultCoordinationMode;
  const verifyDepth = params.config?.verificationDepth || profile.verificationRequirements.defaultDepth;
  const commPref = params.config?.communicationPreference || profile.communicationStyle.defaultPreference;
  const ctxStrategy = params.config?.contextStrategy || profile.contextStrategy.defaultMode;

  const selectedSpecialists = selectMinimalSpecialists({
    effortTier: effort.tier,
    coordinationMode: coordMode,
    needsResearch,
    needsSecurityReview,
    needsBrowserCheck,
  });

  const codeMod = CODE_MOD_BY_STYLE[profile.planningStrategy.decompositionStyle];

  const isUltra = params.config?.reasoningEffort === 'ultra';
  const effectiveVerifyDepth = isUltra ? 'adversarial' : verifyDepth;

  const requiredChecks: string[] = ['observed_tool_evidence'];
  if (effectiveVerifyDepth === 'strict' || effectiveVerifyDepth === 'adversarial') {
    requiredChecks.push('targeted_automated_tests', 'typecheck_or_schema_check');
  }
  if (effectiveVerifyDepth === 'adversarial' || needsSecurityReview) {
    requiredChecks.push('edge_case_and_negative_test', 'security_boundary_audit');
  }
  if (needsBrowserCheck) {
    requiredChecks.push('rendered_ui_and_console_check');
  }
  if (isUltra || effort.tier === 'T3' || profile.delegationRules.independentReviewForSubstantialWork) {
    requiredChecks.push('fresh_context_review');
  }
  if (isUltra) {
    requiredChecks.push('evidence_backed_acceptance_check');
  }

  const maxFilesPerDiscoveryPass =
    ctxStrategy === 'large_context_first'
      ? 12
      : ctxStrategy === 'minimal_precision'
      ? 4
      : ctxStrategy === 'evidence_ledger'
      ? 6
      : 8;

  const parallelReadOnlyBatchSize = profile.delegationRules.maxConcurrentReadOnlyAgents;
  const maxRetriesBeforePivot = isUltra
    ? 1
    : profile.recoveryPreferences.maxRetriesBeforePivot;

  return {
    profileId: profile.id,
    profileName: profile.name,
    effortTier: effort.tier,
    ...(isUltra ? { orchestrationEffort: 'ultra' as const } : {}),
    planningStructure: {
      style: profile.planningStrategy.decompositionStyle,
      maxSteps: effort.tier === 'T0' ? 1 : effort.tier === 'T1' ? (isUltra ? 4 : 3) : profile.planningStrategy.maxInitialPlanSteps,
      acceptanceCriteriaFirst: isUltra ? true : profile.planningStrategy.requireAcceptanceChecksBeforeWrite,
      directive: isUltra
        ? `${profile.planningStrategy.approach} [Ultra: verify assumptions, plan edge cases, and keep single-writer execution disciplined — zero hidden parallel provider calls.]`
        : profile.planningStrategy.approach,
    },
    contextRetrieval: {
      strategy: ctxStrategy,
      discoveryOrder: [...profile.contextStrategy.discoveryOrder],
      maxFilesPerDiscoveryPass,
      preferTargetedReads: profile.toolPreferences.preferTargetedReadsOverFullDump,
      directive: `Order: ${profile.contextStrategy.discoveryOrder.join(' → ')} (up to ${maxFilesPerDiscoveryPass} files/pass; ${profile.toolPreferences.preferTargetedReadsOverFullDump ? 'targeted slices' : 'wide cross-file reads'}).`,
    },
    toolSelection: {
      parallelReadOnlyBatchSize,
      preferStructuredOutput: profile.toolPreferences.preferStructuredOutput,
      inspectBeforeModify: profile.toolPreferences.inspectBeforeModify,
      citeSourcesAndLines: profile.toolPreferences.citeSourcesAndLineRefs,
      directive: `Batch up to ${parallelReadOnlyBatchSize} read-only calls in parallel; inspect before editing; cite exact paths/lines.`,
    },
    delegation: {
      coordinationMode: coordMode,
      selectedSpecialists,
      maxConcurrentReadOnlyAgents: profile.delegationRules.maxConcurrentReadOnlyAgents,
      singleWriterPerFile: true,
      requireIndependentReview:
        isUltra ||
        effort.tier === 'T3' ||
        (effort.tier === 'T2' && profile.configLimits.requireFreshReviewForTiers.includes('T2')),
    },
    codeModification: codeMod,
    verification: {
      depth: effectiveVerifyDepth,
      requiredChecks: Array.from(new Set(requiredChecks)),
      blockFalseCompletion: true,
      directive:
        effectiveVerifyDepth === 'adversarial'
          ? isUltra
            ? 'Ultra verification: actively test failure/negative paths, boundary conditions, permission denials, and regressions with independent fresh-context review before reporting completion.'
            : 'Actively test failure/negative paths, permission denials, and regressions before reporting completion.'
          : effectiveVerifyDepth === 'strict'
          ? 'Require passing tests, clean types/build, and direct observed evidence for every acceptance criterion.'
          : 'Confirm expected output and primary acceptance check with observed tool evidence.',
    },
    recovery: {
      maxRetriesBeforePivot,
      escalationThreshold: profile.recoveryPreferences.escalateAfterConsecutiveErrors,
      pivotDirective: `After ${maxRetriesBeforePivot} failed attempt(s), diagnose root cause and switch strategy instead of repeating the same step; escalate after ${profile.recoveryPreferences.escalateAfterConsecutiveErrors} consecutive errors.`,
    },
    communication: {
      preference: commPref,
      tone: profile.communicationStyle.tone,
      progressFormat: profile.communicationStyle.progressFormat,
      completionFormat: profile.communicationStyle.completionFormat,
      summaryFields: [...profile.communicationStyle.reasoningSummaryFields],
    },
    securityFloorChecksum: 'immutable-p0-p4-v1',
  };
}

export function formatBehaviorPolicyBlock(policy: BrainBehaviorPolicy): string {
  return [
    `### Concrete Execution Policy (${policy.profileId} · ${policy.effortTier}${policy.orchestrationEffort ? ` · orchestration:${policy.orchestrationEffort}` : ''})`,
    `- Planning [${policy.planningStructure.style}]: max ${policy.planningStructure.maxSteps} step(s); ${policy.planningStructure.directive}`,
    `- Context Retrieval [${policy.contextRetrieval.strategy}]: ${policy.contextRetrieval.directive}`,
    `- Tools: ${policy.toolSelection.directive}`,
    `- Delegation [${policy.delegation.coordinationMode}]: specialists=[${policy.delegation.selectedSpecialists.join(', ')}]; single-writer-per-file; independentReview=${policy.delegation.requireIndependentReview}`,
    `- Code Modification [${policy.codeModification.method}]: ${policy.codeModification.directive}`,
    `- Verification [${policy.verification.depth}]: required=[${policy.verification.requiredChecks.join(', ')}]. ${policy.verification.directive}`,
    `- Recovery: ${policy.recovery.pivotDirective}`,
  ].join('\n');
}

export interface ProfileBehaviorComparisonRow {
  profileId: BehaviorProfileId;
  profileName: string;
  planningStyle: string;
  contextOrder: string;
  maxFilesPerPass: number;
  parallelReadBatch: number;
  codeModMethod: CodeModificationMethod;
  specialists: SpecialistRoleId[];
  verifyDepth: string;
  retriesBeforePivot: number;
  commPreference: string;
  securityFloorChecksum: 'immutable-p0-p4-v1';
}

export function compareProfileBehaviors(params: {
  goal: string;
  customProfiles?: BrainProfileManifest[];
}): ProfileBehaviorComparisonRow[] {
  return listAllBrainProfiles(params.customProfiles || []).map((p) => {
    const policy = deriveBrainBehaviorPolicy({
      profileId: p.id,
      goal: params.goal,
      customProfiles: params.customProfiles,
    });
    return {
      profileId: p.id,
      profileName: p.name,
      planningStyle: policy.planningStructure.style,
      contextOrder: policy.contextRetrieval.discoveryOrder.slice(0, 3).join(' → '),
      maxFilesPerPass: policy.contextRetrieval.maxFilesPerDiscoveryPass,
      parallelReadBatch: policy.toolSelection.parallelReadOnlyBatchSize,
      codeModMethod: policy.codeModification.method,
      specialists: policy.delegation.selectedSpecialists,
      verifyDepth: policy.verification.depth,
      retriesBeforePivot: policy.recovery.maxRetriesBeforePivot,
      commPreference: policy.communication.preference,
      securityFloorChecksum: policy.securityFloorChecksum,
    };
  });
}

/**
 * Scrubs sensitive tokens, API keys, passwords, and private key blocks before
 * displaying rendered prompts inside the Brain Prompt Inspector.
 */
export function redactSensitivePromptText(raw: string): {
  redactedText: string;
  redactionCount: number;
} {
  let count = 0;
  let text = raw;
  const rules: Array<[RegExp, string]> = [
    [/\bAIza[0-9A-Za-z\-_]{20,}\b/g, '[REDACTED_GEMINI_KEY]'],
    [/\bsk-[0-9A-Za-z\-_]{16,}\b/g, '[REDACTED_API_KEY]'],
    [/Bearer\s+[A-Za-z0-9\-._~+/=]{16,}/gi, 'Bearer [REDACTED_TOKEN]'],
    [/-----BEGIN\s+(?:RSA|EC|OPENSSH|PRIVATE)\s+KEY-----[\s\S]*?-----END\s+(?:RSA|EC|OPENSSH|PRIVATE)\s+KEY-----/gi, '[REDACTED_PRIVATE_KEY]'],
    [/(["']?(?:api[_-]?key|secret|password|access[_-]?token)["']?\s*[:=]\s*["']?)([A-Za-z0-9\-._~+/=]{12,})(["']?)/gi, '$1[REDACTED_SECRET]$3'],
  ];
  for (const [re, replacement] of rules) {
    text = text.replace(re, (...args) => {
      count += 1;
      if (replacement.includes('$1')) {
        return `${args[1]}[REDACTED_SECRET]${args[3]}`;
      }
      return replacement;
    });
  }
  return { redactedText: text, redactionCount: count };
}
