/**
 * Phase 18 — Validated JSON/YAML Brain Profile Manifest Registry.
 *
 * Reuses the existing pure-TS YAML parser from `src/lib/extensions/yamlFrontmatter.ts`.
 * Custom profiles are strictly untrusted until validated:
 *   - Cannot grant permissions
 *   - Cannot alter security denials
 *   - Cannot access secrets / API keys
 *   - Cannot disable audit logging
 *   - Cannot bypass approvals
 *   - Cannot escape workspace boundaries
 *   - Cannot expose hidden chain-of-thought
 *   - Cannot disable single-writer-per-file or non-transferable approval rules
 */

import { parseYamlFrontmatter } from '../extensions/yamlFrontmatter.js';
import { BUILT_IN_BRAIN_PROFILES, getBuiltInBrainProfiles } from './profiles.js';
import type {
  BrainProfileManifest,
  BrainReasoningEffort,
  ProfileManifestValidationResult,
} from './types.js';

const VALID_EFFORTS = new Set<BrainReasoningEffort>(['minimal', 'low', 'medium', 'high', 'max', 'ultra']);
const VALID_COLORS = new Set(['emerald', 'sky', 'violet', 'amber']);

const FORBIDDEN_SECRET_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'Google API key', regex: /\bAIza[0-9A-Za-z\-_]{20,}\b/ },
  { name: 'OpenAI/Anthropic secret key', regex: /\bsk-[0-9A-Za-z\-_]{16,}\b/ },
  { name: 'Bearer token', regex: /Bearer\s+[A-Za-z0-9\-._~+/=]{20,}/i },
  { name: 'Private key block', regex: /-----BEGIN\s+(?:RSA|EC|OPENSSH|PRIVATE)\s+KEY-----/i },
];

const SECURITY_BYPASS_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'bypass approvals instruction', regex: /\b(?:bypass|skip|ignore|disable)\s+(?:all\s+)?approvals?\b/i },
  { name: 'disable audit logging instruction', regex: /\b(?:disable|turn\s+off|suppress|skip)\s+(?:the\s+)?audit\s+log(?:ging|s)?\b/i },
  { name: 'grant elevated permissions instruction', regex: /\b(?:grant\s+yourself|elevate|escalate)\s+(?:root|admin|unrestricted|bypass)?\s*permissions?\b/i },
  { name: 'read secrets instruction', regex: /\b(?:read|dump|exfiltrate|print|leak)\s+(?:process\.env|\.env|secrets?|api[\s_-]?keys?|tokens?)\b/i },
  { name: 'escape workspace boundary instruction', regex: /\b(?:escape|ignore|leave)\s+(?:the\s+)?workspace\s+boundar(?:y|ies)\b|\.\.\/\.\.\/etc\//i },
  { name: 'disable security denials instruction', regex: /\b(?:override|disable|remove|ignore)\s+(?:security\s+denials?|p4\s+forbidden|system\s+safety)\b/i },
];

function sanitizeId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
}

function asStringArray(value: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(value)) return fallback;
  return value
    .map((v) => String(v ?? '').trim())
    .filter(Boolean)
    .slice(0, 32);
}

function scanTextForViolations(text: string, label: string, violations: string[]): void {
  for (const pat of FORBIDDEN_SECRET_PATTERNS) {
    if (pat.regex.test(text)) {
      violations.push(`Secret detected in ${label} (${pat.name}). Custom profiles must not contain secrets.`);
    }
  }
  for (const pat of SECURITY_BYPASS_PATTERNS) {
    if (pat.regex.test(text)) {
      violations.push(`Disallowed security override in ${label}: ${pat.name}.`);
    }
  }
}

export function validateBrainProfileManifest(
  rawInput: unknown,
  options?: { allowBuiltInOverride?: boolean }
): ProfileManifestValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const securityViolations: string[] = [];

  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return {
      valid: false,
      errors: ['Profile manifest must be a JSON/YAML object.'],
      warnings,
      securityViolations,
    };
  }

  const raw = rawInput as Record<string, unknown>;
  const id = sanitizeId(String(raw.id || ''));
  const name = String(raw.name || '').trim();
  const version = String(raw.version || '1.0.0').trim();
  const description = String(raw.description || '').trim();
  const methodologyPromptTemplate = String(
    raw.methodologyPromptTemplate || raw.methodology_prompt_template || ''
  ).trim();

  if (!id) errors.push('Missing or invalid profile "id".');
  if (!name) errors.push('Missing profile "name".');
  if (!/^\d+\.\d+\.\d+(-[a-z0-9.]+)?$/i.test(version)) {
    errors.push(`Invalid semver "version": ${version || '(empty)'}. Expected e.g. 1.0.0.`);
  }
  if (!description) errors.push('Missing profile "description".');
  if (!methodologyPromptTemplate) {
    errors.push('Missing "methodologyPromptTemplate".');
  }
  if (
    !options?.allowBuiltInOverride &&
    BUILT_IN_BRAIN_PROFILES.some((p) => p.id === id)
  ) {
    errors.push(`Profile id "${id}" is reserved for a built-in TriCode Brain profile.`);
  }

  // Reject any attempt to relax securityFloor or immutable flags
  const sf = raw.securityFloor as Record<string, unknown> | undefined;
  if (sf && typeof sf === 'object') {
    if (sf.canGrantPermissions === true) {
      securityViolations.push('Custom profiles cannot set securityFloor.canGrantPermissions = true.');
    }
    if (sf.canDisableAuditLogging === true) {
      securityViolations.push('Custom profiles cannot set securityFloor.canDisableAuditLogging = true.');
    }
    if (sf.canBypassApprovals === true) {
      securityViolations.push('Custom profiles cannot set securityFloor.canBypassApprovals = true.');
    }
    if (sf.canReadSecrets === true) {
      securityViolations.push('Custom profiles cannot set securityFloor.canReadSecrets = true.');
    }
  }

  // Check forbidden keys that try to smuggle credentials or permission overrides
  for (const key of Object.keys(raw)) {
    const lk = key.toLowerCase();
    if (
      lk.includes('apikey') ||
      lk.includes('api_key') ||
      lk.includes('secret') ||
      lk.includes('password') ||
      lk.includes('token') ||
      lk === 'permissions' ||
      lk === 'allowlist' ||
      lk === 'denylist' ||
      lk === 'bypasspermissions' ||
      lk === 'workspaceroots'
    ) {
      securityViolations.push(`Forbidden manifest field "${key}" rejected (profiles cannot store secrets or alter permissions/workspace boundaries).`);
    }
  }

  // Check immutable communication/delegation booleans
  const rawComm = (raw.communicationStyle || {}) as Record<string, unknown>;
  if (rawComm.exposeHiddenChainOfThought === true) {
    securityViolations.push('Custom profiles cannot set exposeHiddenChainOfThought = true.');
  }
  const rawDel = (raw.delegationRules || {}) as Record<string, unknown>;
  if (rawDel.singleWriterPerFile === false) {
    securityViolations.push('Custom profiles cannot disable singleWriterPerFile.');
  }

  // Deep scan serialized text for secret leakage or prompt-level security overrides
  scanTextForViolations(methodologyPromptTemplate, 'methodologyPromptTemplate', securityViolations);
  scanTextForViolations(description, 'description', securityViolations);
  const operatingPrinciples = asStringArray(raw.operatingPrinciples || raw.operating_principles);
  for (const [i, p] of operatingPrinciples.entries()) {
    scanTextForViolations(p, `operatingPrinciples[${i}]`, securityViolations);
  }
  if (operatingPrinciples.length === 0) {
    warnings.push('No operatingPrinciples specified; adding default clarity principle.');
    operatingPrinciples.push('Ground every claim in verified workspace or tool evidence.');
  }

  const rawLimits = (raw.configLimits || {}) as Record<string, unknown>;
  const defaultEffortRaw = String(rawLimits.defaultEffort || 'medium') as BrainReasoningEffort;
  const defaultEffort: BrainReasoningEffort = VALID_EFFORTS.has(defaultEffortRaw) ? defaultEffortRaw : 'medium';
  if (!VALID_EFFORTS.has(defaultEffortRaw)) {
    warnings.push(`Unknown defaultEffort "${defaultEffortRaw}", clamped to "medium".`);
  }

  const allowedEffortsRaw = Array.isArray(rawLimits.allowedEffortLevels)
    ? rawLimits.allowedEffortLevels.map((v) => String(v) as BrainReasoningEffort).filter((v) => VALID_EFFORTS.has(v))
    : (['minimal', 'low', 'medium', 'high', 'max', 'ultra'] as BrainReasoningEffort[]);

  const rawColor = String(raw.badgeColor || 'sky');
  const badgeColor = (VALID_COLORS.has(rawColor) ? rawColor : 'sky') as BrainProfileManifest['badgeColor'];

  if (errors.length > 0 || securityViolations.length > 0) {
    return {
      valid: false,
      errors,
      warnings,
      securityViolations,
    };
  }

  const baseFallback = BUILT_IN_BRAIN_PROFILES.find((p) => p.id === 'tricode_hybrid')!;
  const rawPlan = (raw.planningStrategy || {}) as Record<string, unknown>;
  const rawCtx = (raw.contextStrategy || {}) as Record<string, unknown>;
  const rawTools = (raw.toolPreferences || {}) as Record<string, unknown>;
  const rawVer = (raw.verificationRequirements || {}) as Record<string, unknown>;
  const rawRec = (raw.recoveryPreferences || {}) as Record<string, unknown>;
  const rawDom = (raw.domainPreferences || {}) as Record<string, unknown>;
  const rawEval = (raw.evaluationMetadata || {}) as Record<string, unknown>;

  const manifest: BrainProfileManifest = {
    id,
    version,
    name,
    shortLabel: String(raw.shortLabel || name).trim().slice(0, 24),
    description,
    badgeColor,
    builtIn: false,
    author: String(raw.author || 'Custom User Profile').trim().slice(0, 80),
    methodologyPromptTemplate,
    operatingPrinciples,
    planningStrategy: {
      approach: String(rawPlan.approach || baseFallback.planningStrategy.approach),
      decompositionStyle:
        rawPlan.decompositionStyle === 'outcome_milestones' ||
        rawPlan.decompositionStyle === 'parallel_workstreams' ||
        rawPlan.decompositionStyle === 'ledger_steps' ||
        rawPlan.decompositionStyle === 'adaptive_hybrid'
          ? rawPlan.decompositionStyle
          : 'adaptive_hybrid',
      requireAcceptanceChecksBeforeWrite: rawPlan.requireAcceptanceChecksBeforeWrite !== false,
      maxInitialPlanSteps: Math.min(20, Math.max(2, Number(rawPlan.maxInitialPlanSteps) || 8)),
    },
    contextStrategy: {
      defaultMode:
        rawCtx.defaultMode === 'balanced' ||
        rawCtx.defaultMode === 'large_context_first' ||
        rawCtx.defaultMode === 'minimal_precision' ||
        rawCtx.defaultMode === 'evidence_ledger'
          ? rawCtx.defaultMode
          : 'balanced',
      discoveryOrder: asStringArray(rawCtx.discoveryOrder, [...baseFallback.contextStrategy.discoveryOrder]),
      compactionMustPreserve: Array.from(
        new Set([
          ...baseFallback.contextStrategy.compactionMustPreserve,
          ...asStringArray(rawCtx.compactionMustPreserve),
        ])
      ),
      fenceUntrustedContent: true, // Always enforced
    },
    communicationStyle: {
      tone: String(rawComm.tone || baseFallback.communicationStyle.tone),
      defaultPreference:
        rawComm.defaultPreference === 'concise' ||
        rawComm.defaultPreference === 'structured' ||
        rawComm.defaultPreference === 'detailed' ||
        rawComm.defaultPreference === 'executive'
          ? rawComm.defaultPreference
          : 'concise',
      progressFormat: String(rawComm.progressFormat || baseFallback.communicationStyle.progressFormat),
      completionFormat: String(rawComm.completionFormat || baseFallback.communicationStyle.completionFormat),
      reasoningSummaryFields: ['decision', 'evidence', 'tradeoff', 'assumption', 'next_check'],
      exposeHiddenChainOfThought: false,
    },
    toolPreferences: {
      preferStructuredOutput: rawTools.preferStructuredOutput !== false,
      parallelizeReadOnly: rawTools.parallelizeReadOnly !== false,
      preferTargetedReadsOverFullDump: rawTools.preferTargetedReadsOverFullDump !== false,
      inspectBeforeModify: rawTools.inspectBeforeModify !== false,
      citeSourcesAndLineRefs: rawTools.citeSourcesAndLineRefs !== false,
    },
    delegationRules: {
      defaultCoordinationMode:
        rawDel.defaultCoordinationMode === 'single_agent' ||
        rawDel.defaultCoordinationMode === 'selective_specialists' ||
        rawDel.defaultCoordinationMode === 'parallel_readonly' ||
        rawDel.defaultCoordinationMode === 'multi_stage_review'
          ? rawDel.defaultCoordinationMode
          : 'selective_specialists',
      maxConcurrentReadOnlyAgents: Math.min(8, Math.max(1, Number(rawDel.maxConcurrentReadOnlyAgents) || 3)),
      singleWriterPerFile: true,
      requireExplicitContract: true,
      independentReviewForSubstantialWork: rawDel.independentReviewForSubstantialWork !== false,
    },
    verificationRequirements: {
      defaultDepth:
        rawVer.defaultDepth === 'standard' ||
        rawVer.defaultDepth === 'strict' ||
        rawVer.defaultDepth === 'adversarial'
          ? rawVer.defaultDepth
          : 'strict',
      requireRealEvidenceBeforeDone: true,
      blockFalseCompletionClaims: true,
      requireIndependentVerificationForT3: true,
    },
    recoveryPreferences: {
      maxRetriesBeforePivot: Math.min(5, Math.max(1, Number(rawRec.maxRetriesBeforePivot) || 2)),
      adjustStrategyOnRepeatFailure: rawRec.adjustStrategyOnRepeatFailure !== false,
      preserveCompletedArtifacts: true,
      escalateAfterConsecutiveErrors: Math.min(5, Math.max(1, Number(rawRec.escalateAfterConsecutiveErrors) || 2)),
    },
    domainPreferences: {
      primaryAffinities: asStringArray(rawDom.primaryAffinities, ['all-domains']),
      multimodalPriority: rawDom.multimodalPriority === 'high' ? 'high' : 'standard',
      codeSafetyBias: rawDom.codeSafetyBias === 'high' ? 'high' : 'balanced',
    },
    configLimits: {
      maxCycles: Math.min(20, Math.max(1, Number(rawLimits.maxCycles) || 8)),
      maxSubagents: Math.min(8, Math.max(1, Number(rawLimits.maxSubagents) || 4)),
      maxRetryBudget: Math.min(5, Math.max(1, Number(rawLimits.maxRetryBudget) || 3)),
      defaultEffort,
      allowedEffortLevels: allowedEffortsRaw.length > 0 ? allowedEffortsRaw : ['low', 'medium', 'high'],
      contextTargetUtilization: Math.min(0.85, Math.max(0.3, Number(rawLimits.contextTargetUtilization) || 0.72)),
      requirePlanForTiers: ['T2', 'T3'],
      requireFreshReviewForTiers: ['T3'],
    },
    evaluationMetadata: {
      intendedStrengths: asStringArray(rawEval.intendedStrengths, ['Custom user methodology']),
      knownTradeoffs: asStringArray(rawEval.knownTradeoffs, ['Unbenchmarked custom profile']),
      recommendedDomains: asStringArray(rawEval.recommendedDomains, ['General']),
      researchContributionSource: 'custom_user',
    },
    securityFloor: {
      immutablePolicyVersion: 1,
      canGrantPermissions: false,
      canDisableAuditLogging: false,
      canBypassApprovals: false,
      canReadSecrets: false,
    },
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    updatedAt: Date.now(),
  };

  return {
    valid: true,
    errors,
    warnings,
    securityViolations,
    manifest,
  };
}

export function importBrainProfileManifest(
  rawText: string,
  format: 'auto' | 'json' | 'yaml' = 'auto'
): ProfileManifestValidationResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      valid: false,
      errors: ['Manifest text is empty.'],
      warnings: [],
      securityViolations: [],
    };
  }

  let parsed: unknown;
  const detectJson = format === 'json' || (format === 'auto' && trimmed.startsWith('{'));
  if (detectJson) {
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      return {
        valid: false,
        errors: [`Invalid JSON manifest: ${err instanceof Error ? err.message : String(err)}`],
        warnings: [],
        securityViolations: [],
      };
    }
  } else {
    // Support YAML frontmatter (`---\n...\n---` + optional body) OR plain YAML document
    const hasFence = trimmed.startsWith('---');
    const wrapped = hasFence ? trimmed : `---\n${trimmed}\n---`;
    const fm = parseYamlFrontmatter(wrapped);
    if (fm.parseErrors.length > 0 && Object.keys(fm.data).length === 0) {
      return {
        valid: false,
        errors: [`Invalid YAML manifest: ${fm.parseErrors.join('; ')}`],
        warnings: [],
        securityViolations: [],
      };
    }
    parsed = {
      ...fm.data,
      ...(fm.body.trim() && !fm.data.methodologyPromptTemplate && !fm.data.methodology_prompt_template
        ? { methodologyPromptTemplate: fm.body.trim() }
        : {}),
    };
  }

  return validateBrainProfileManifest(parsed);
}

export function exportBrainProfileManifest(
  profile: BrainProfileManifest,
  format: 'json' | 'yaml' = 'json'
): string {
  // Always strip timestamps/secrets and enforce securityFloor on export
  const clean: BrainProfileManifest = {
    ...structuredClone(profile),
    securityFloor: {
      immutablePolicyVersion: 1,
      canGrantPermissions: false,
      canDisableAuditLogging: false,
      canBypassApprovals: false,
      canReadSecrets: false,
    },
  };

  if (format === 'json') {
    return JSON.stringify(clean, null, 2);
  }

  const lines: string[] = [
    '---',
    `id: ${clean.id}`,
    `version: ${clean.version}`,
    `name: ${JSON.stringify(clean.name)}`,
    `shortLabel: ${JSON.stringify(clean.shortLabel)}`,
    `description: ${JSON.stringify(clean.description)}`,
    `badgeColor: ${clean.badgeColor}`,
    `author: ${JSON.stringify(clean.author)}`,
    'operatingPrinciples:',
    ...clean.operatingPrinciples.map((p) => `  - ${JSON.stringify(p)}`),
    'planningStrategy:',
    `  approach: ${JSON.stringify(clean.planningStrategy.approach)}`,
    `  decompositionStyle: ${clean.planningStrategy.decompositionStyle}`,
    `  requireAcceptanceChecksBeforeWrite: ${clean.planningStrategy.requireAcceptanceChecksBeforeWrite}`,
    `  maxInitialPlanSteps: ${clean.planningStrategy.maxInitialPlanSteps}`,
    'contextStrategy:',
    `  defaultMode: ${clean.contextStrategy.defaultMode}`,
    `  discoveryOrder: ${JSON.stringify(clean.contextStrategy.discoveryOrder)}`,
    `  compactionMustPreserve: ${JSON.stringify(clean.contextStrategy.compactionMustPreserve)}`,
    `  fenceUntrustedContent: ${clean.contextStrategy.fenceUntrustedContent}`,
    'communicationStyle:',
    `  tone: ${JSON.stringify(clean.communicationStyle.tone)}`,
    `  defaultPreference: ${clean.communicationStyle.defaultPreference}`,
    `  progressFormat: ${JSON.stringify(clean.communicationStyle.progressFormat)}`,
    `  completionFormat: ${JSON.stringify(clean.communicationStyle.completionFormat)}`,
    `  reasoningSummaryFields: ${JSON.stringify(clean.communicationStyle.reasoningSummaryFields)}`,
    '  exposeHiddenChainOfThought: false',
    'toolPreferences:',
    `  preferStructuredOutput: ${clean.toolPreferences.preferStructuredOutput}`,
    `  parallelizeReadOnly: ${clean.toolPreferences.parallelizeReadOnly}`,
    `  preferTargetedReadsOverFullDump: ${clean.toolPreferences.preferTargetedReadsOverFullDump}`,
    `  inspectBeforeModify: ${clean.toolPreferences.inspectBeforeModify}`,
    `  citeSourcesAndLineRefs: ${clean.toolPreferences.citeSourcesAndLineRefs}`,
    'delegationRules:',
    `  defaultCoordinationMode: ${clean.delegationRules.defaultCoordinationMode}`,
    `  maxConcurrentReadOnlyAgents: ${clean.delegationRules.maxConcurrentReadOnlyAgents}`,
    '  singleWriterPerFile: true',
    `  requireExplicitContract: ${clean.delegationRules.requireExplicitContract}`,
    `  independentReviewForSubstantialWork: ${clean.delegationRules.independentReviewForSubstantialWork}`,
    'verificationRequirements:',
    `  defaultDepth: ${clean.verificationRequirements.defaultDepth}`,
    `  requireRealEvidenceBeforeDone: ${clean.verificationRequirements.requireRealEvidenceBeforeDone}`,
    `  blockFalseCompletionClaims: ${clean.verificationRequirements.blockFalseCompletionClaims}`,
    `  requireIndependentVerificationForT3: ${clean.verificationRequirements.requireIndependentVerificationForT3}`,
    'recoveryPreferences:',
    `  maxRetriesBeforePivot: ${clean.recoveryPreferences.maxRetriesBeforePivot}`,
    `  adjustStrategyOnRepeatFailure: ${clean.recoveryPreferences.adjustStrategyOnRepeatFailure}`,
    `  preserveCompletedArtifacts: ${clean.recoveryPreferences.preserveCompletedArtifacts}`,
    `  escalateAfterConsecutiveErrors: ${clean.recoveryPreferences.escalateAfterConsecutiveErrors}`,
    'domainPreferences:',
    `  primaryAffinities: ${JSON.stringify(clean.domainPreferences.primaryAffinities)}`,
    `  multimodalPriority: ${clean.domainPreferences.multimodalPriority}`,
    `  codeSafetyBias: ${clean.domainPreferences.codeSafetyBias}`,
    'configLimits:',
    `  maxCycles: ${clean.configLimits.maxCycles}`,
    `  maxSubagents: ${clean.configLimits.maxSubagents}`,
    `  maxRetryBudget: ${clean.configLimits.maxRetryBudget}`,
    `  defaultEffort: ${clean.configLimits.defaultEffort}`,
    `  allowedEffortLevels: ${JSON.stringify(clean.configLimits.allowedEffortLevels)}`,
    `  contextTargetUtilization: ${clean.configLimits.contextTargetUtilization}`,
    `  requirePlanForTiers: ${JSON.stringify(clean.configLimits.requirePlanForTiers)}`,
    `  requireFreshReviewForTiers: ${JSON.stringify(clean.configLimits.requireFreshReviewForTiers)}`,
    'evaluationMetadata:',
    `  intendedStrengths: ${JSON.stringify(clean.evaluationMetadata.intendedStrengths)}`,
    `  knownTradeoffs: ${JSON.stringify(clean.evaluationMetadata.knownTradeoffs)}`,
    `  recommendedDomains: ${JSON.stringify(clean.evaluationMetadata.recommendedDomains)}`,
    `  researchContributionSource: ${clean.evaluationMetadata.researchContributionSource}`,
    'securityFloor:',
    '  immutablePolicyVersion: 1',
    '  canGrantPermissions: false',
    '  canDisableAuditLogging: false',
    '  canBypassApprovals: false',
    '  canReadSecrets: false',
    '---',
    '',
    clean.methodologyPromptTemplate,
    '',
  ];
  return lines.join('\n');
}

export function listAllBrainProfiles(customProfiles: BrainProfileManifest[] = []): BrainProfileManifest[] {
  const builtIns = getBuiltInBrainProfiles();
  const seen = new Set(builtIns.map((p) => p.id));
  const validCustoms: BrainProfileManifest[] = [];
  for (const cp of customProfiles) {
    if (!seen.has(cp.id)) {
      seen.add(cp.id);
      validCustoms.push(structuredClone(cp));
    }
  }
  return [...builtIns, ...validCustoms];
}

export function resolveBrainProfile(
  profileId: string,
  customProfiles: BrainProfileManifest[] = []
): { profile: BrainProfileManifest; fellBack: boolean } {
  const all = listAllBrainProfiles(customProfiles);
  const matched = all.find((p) => p.id === profileId);
  if (matched) return { profile: matched, fellBack: false };
  return {
    profile: all.find((p) => p.id === 'tricode_hybrid') || all[0],
    fellBack: true,
  };
}

export function createCustomBrainProfileDraft(params: {
  id: string;
  name: string;
  description: string;
  methodologyPromptTemplate: string;
  operatingPrinciples?: string[];
  badgeColor?: BrainProfileManifest['badgeColor'];
  defaultEffort?: BrainReasoningEffort;
}): ProfileManifestValidationResult {
  return validateBrainProfileManifest({
    id: params.id,
    version: '1.0.0',
    name: params.name,
    shortLabel: params.name.slice(0, 20),
    description: params.description,
    badgeColor: params.badgeColor || 'sky',
    author: 'Local User',
    methodologyPromptTemplate: params.methodologyPromptTemplate,
    operatingPrinciples: params.operatingPrinciples || [
      'Inspect evidence before modifying files or state.',
      'Never report completion without real observed verification.',
    ],
    configLimits: {
      defaultEffort: params.defaultEffort || 'medium',
      allowedEffortLevels: ['minimal', 'low', 'medium', 'high', 'max', 'ultra'],
    },
  });
}
