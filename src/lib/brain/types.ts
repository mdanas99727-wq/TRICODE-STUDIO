/**
 * Phase 18 — Premium AI Brain Intelligence, Thinking Styles & Adaptive Model Orchestration.
 *
 * Core types separating:
 *   - Selected Provider & Model (execution substrate)
 *   - Behavior / Thinking Style Profile (operating methodology)
 *   - Reasoning Effort (compute knob mapped per provider/model capability)
 *   - Autonomy Profile (permission ceiling & confirmation policy)
 *   - Context Strategy & Agent Coordination Mode
 *
 * Changing thinking style never silently changes model; changing model never
 * silently changes thinking style.
 */

import type { EffortLevel, ProviderId } from '../../shared/types.js';
import type { OperatorAutonomyProfile } from '../operator/types.js';

export type BuiltInBehaviorProfileId =
  | 'gpt_inspired'
  | 'gemini_inspired'
  | 'claude_inspired'
  | 'tricode_hybrid';

export type BehaviorProfileId = BuiltInBehaviorProfileId | (string & {});

export type BrainReasoningEffort = EffortLevel; // 'minimal' | 'low' | 'medium' | 'high' | 'max' | 'ultra'

export type EffortTier = 'T0' | 'T1' | 'T2' | 'T3';

export type PermissionLevel = 'P0' | 'P1' | 'P2' | 'P3' | 'P4';

export type BrainContextStrategy =
  | 'balanced'
  | 'large_context_first'
  | 'minimal_precision'
  | 'evidence_ledger';

export type AgentCoordinationMode =
  | 'single_agent'
  | 'selective_specialists'
  | 'parallel_readonly'
  | 'multi_stage_review';

export type VerificationDepth = 'standard' | 'strict' | 'adversarial';

export type CommunicationPreference = 'concise' | 'structured' | 'detailed' | 'executive';

export type BrainRoleId =
  | 'router_triage'
  | 'planner_architect'
  | 'code_executor'
  | 'researcher'
  | 'multimodal_inspector'
  | 'reviewer'
  | 'deep_debugger'
  | 'final_verifier';

export type SpecialistRoleId =
  | 'lead_operator'
  | 'planner'
  | 'explorer'
  | 'researcher'
  | 'implementer'
  | 'designer'
  | 'browser_operator'
  | 'tester'
  | 'security_reviewer'
  | 'quality_reviewer'
  | 'documentation_specialist';

export interface BrainProfileRoleRouting {
  role: BrainRoleId;
  providerId?: ProviderId;
  model?: string;
  authorized: boolean;
  reason?: string;
}

export interface BrainProfileConfigLimits {
  maxCycles: number;
  maxSubagents: number;
  maxRetryBudget: number;
  defaultEffort: BrainReasoningEffort;
  allowedEffortLevels: BrainReasoningEffort[];
  contextTargetUtilization: number; // 0.3..0.85
  requirePlanForTiers: EffortTier[];
  requireFreshReviewForTiers: EffortTier[];
}

export interface BrainProfileEvaluationMeta {
  intendedStrengths: string[];
  knownTradeoffs: string[];
  recommendedDomains: string[];
  benchmarkBaselineTag?: string;
  researchContributionSource:
    | 'gpt_methodology'
    | 'gemini_methodology'
    | 'claude_methodology'
    | 'tricode_synthesis'
    | 'custom_user';
}

export interface BrainProfileManifest {
  id: BehaviorProfileId;
  version: string;
  name: string;
  shortLabel: string;
  description: string;
  badgeColor: 'emerald' | 'sky' | 'violet' | 'amber';
  builtIn: boolean;
  author: string;
  methodologyPromptTemplate: string;
  operatingPrinciples: string[];
  planningStrategy: {
    approach: string;
    decompositionStyle: 'outcome_milestones' | 'parallel_workstreams' | 'ledger_steps' | 'adaptive_hybrid';
    requireAcceptanceChecksBeforeWrite: boolean;
    maxInitialPlanSteps: number;
  };
  contextStrategy: {
    defaultMode: BrainContextStrategy;
    discoveryOrder: string[];
    compactionMustPreserve: string[];
    fenceUntrustedContent: boolean;
  };
  communicationStyle: {
    tone: string;
    defaultPreference: CommunicationPreference;
    progressFormat: string;
    completionFormat: string;
    reasoningSummaryFields: Array<'decision' | 'evidence' | 'tradeoff' | 'assumption' | 'next_check'>;
    exposeHiddenChainOfThought: false; // Strictly immutable false
  };
  toolPreferences: {
    preferStructuredOutput: boolean;
    parallelizeReadOnly: boolean;
    preferTargetedReadsOverFullDump: boolean;
    inspectBeforeModify: boolean;
    citeSourcesAndLineRefs: boolean;
  };
  delegationRules: {
    defaultCoordinationMode: AgentCoordinationMode;
    maxConcurrentReadOnlyAgents: number;
    singleWriterPerFile: true; // Strictly immutable true
    requireExplicitContract: boolean;
    independentReviewForSubstantialWork: boolean;
  };
  verificationRequirements: {
    defaultDepth: VerificationDepth;
    requireRealEvidenceBeforeDone: boolean;
    blockFalseCompletionClaims: boolean;
    requireIndependentVerificationForT3: boolean;
  };
  recoveryPreferences: {
    maxRetriesBeforePivot: number;
    adjustStrategyOnRepeatFailure: boolean;
    preserveCompletedArtifacts: boolean;
    escalateAfterConsecutiveErrors: number;
  };
  domainPreferences: {
    primaryAffinities: string[];
    multimodalPriority: 'standard' | 'high';
    codeSafetyBias: 'balanced' | 'high';
  };
  configLimits: BrainProfileConfigLimits;
  evaluationMetadata: BrainProfileEvaluationMeta;
  /** Security fields are informational ONLY — custom profiles can NEVER relax runtime rules */
  securityFloor: {
    immutablePolicyVersion: 1;
    canGrantPermissions: false;
    canDisableAuditLogging: false;
    canBypassApprovals: false;
    canReadSecrets: false;
  };
  createdAt?: number;
  updatedAt?: number;
}

export interface BrainConfig {
  selectedProvider: ProviderId;
  selectedModel: string;
  behaviorProfileId: BehaviorProfileId;
  reasoningEffort: BrainReasoningEffort;
  autonomyProfile: OperatorAutonomyProfile;
  contextStrategy: BrainContextStrategy;
  agentCoordinationMode: AgentCoordinationMode;
  retryBudget: number;
  verificationDepth: VerificationDepth;
  communicationPreference: CommunicationPreference;
  multiModelRoutingEnabled: boolean;
  authorizedProviders: ProviderId[];
  roleRouting: Partial<Record<BrainRoleId, { providerId: ProviderId; model: string }>>;
  updatedAt: number;
}

export interface BrainModelSwitchEvent {
  id: string;
  kind: 'model_change' | 'profile_change' | 'both' | 'effort_change' | 'autonomy_change';
  previousProvider: ProviderId;
  nextProvider: ProviderId;
  previousModel: string;
  nextModel: string;
  previousProfileId: BehaviorProfileId;
  nextProfileId: BehaviorProfileId;
  cancelledApprovalsCount: number;
  revalidatedEvidenceCount: number;
  taskLedgerPreserved: boolean;
  timestamp: number;
  reason?: string;
}

export type CapabilitySupport = 'supported' | 'unsupported' | 'unknown';

export interface ModelCapabilityProfile {
  providerId: ProviderId;
  model: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  inputs: {
    text: CapabilitySupport;
    image: CapabilitySupport;
    pdf: CapabilitySupport;
    audio: CapabilitySupport;
    video: CapabilitySupport;
  };
  features: {
    structuredOutput: CapabilitySupport;
    functionCalling: CapabilitySupport;
    parallelToolCalling: CapabilitySupport;
    reasoningEffort: CapabilitySupport;
    streaming: CapabilitySupport;
    caching: CapabilitySupport;
  };
  supportedEffortLevels: BrainReasoningEffort[];
  modalitiesNote: string;
  source: 'known_catalog' | 'runtime_synced' | 'conservative_default';
}

export interface ReasoningEffortMappingResult {
  requested: BrainReasoningEffort;
  supported: boolean;
  sentLevel?: string;
  apiParam?: string;
  warning?: string;
  orchestrationLevel?: 'ultra';
  orchestrationSummary?: string;
  availableOptions: BrainReasoningEffort[];
  providerId: ProviderId;
  model: string;
}

export interface RoleRoutingDecision {
  role: BrainRoleId;
  selectedProvider: ProviderId;
  selectedModel: string;
  usedFallback: boolean;
  multiModelUsed: boolean;
  reason: string;
  actualServedModel?: string;
  capabilityWarnings: string[];
}

export interface EffortTierClassification {
  tier: EffortTier;
  label: string;
  summary: string;
  requiresPlan: boolean;
  requiresAuthorization: boolean;
  requiresFreshReview: boolean;
  recommendedEffort: BrainReasoningEffort;
  riskSignals: string[];
  score: number;
}

export interface PermissionClassification {
  level: PermissionLevel;
  label: string;
  description: string;
  toolName: string;
  requiresApproval: boolean;
  standingApprovalAllowed: boolean;
  blocked: boolean;
  blockReason?: string;
  matchedCategory:
    | 'read_only'
    | 'reversible_workspace_write'
    | 'sandboxed_execution'
    | 'external_or_irreversible'
    | 'forbidden';
  mappedPermissionModeRule: string;
}

export interface BrainApprovalToken {
  id: string;
  toolName: string;
  argsDigest: string;
  argsPreview: string;
  level: PermissionLevel;
  agentId: string;
  sessionId?: string;
  boundProvider: ProviderId;
  boundModel: string;
  boundProfileId: BehaviorProfileId;
  singleUse: boolean;
  used: boolean;
  cancelled: boolean;
  cancelReason?: string;
  createdAt: number;
  expiresAt: number;
  approvedBy: 'user';
  reason: string;
}

export interface DelegationContract {
  id: string;
  parentAgentId: string;
  specialistRole: SpecialistRoleId;
  objective: string;
  allowedTools: string[];
  writablePaths: string[];
  readOnly: boolean;
  permissionCeiling: PermissionLevel;
  successCriteria: string[];
  contextSliceSummary: string;
  inheritsApprovals: false; // Strictly non-transferable
  requiresIndependentCheck: boolean;
  maxAttempts: number;
  createdAt: number;
}

export interface DelegationPlanValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
  parallelGroups: string[][];
  serializedConflicts: Array<{ path: string; contractIds: string[] }>;
}

export interface BrainContextCompactionInput {
  constraints: string[];
  modifiedFiles: string[];
  testResults: string[];
  completedTasks: string[];
  outstandingTasks: string[];
  pendingApprovals: string[];
  evidenceLinks: string[];
  workingNotes?: string;
  maxChars?: number;
}

export interface BrainContextCompactionResult {
  summaryText: string;
  preservedConstraintsCount: number;
  preservedModifiedFilesCount: number;
  preservedTestResultsCount: number;
  preservedCompletedCount: number;
  preservedOutstandingCount: number;
  preservedApprovalsCount: number;
  preservedEvidenceCount: number;
  truncatedWorkingNotes: boolean;
  charCount: number;
}

export interface BrainPromptAssemblyResult {
  systemInstruction: string;
  layerOrder: string[];
  deduplicatedCount: number;
  fencedBlocksCount: number;
  routedSkillNames: string[];
  contextLimitTokens: number;
  reservedOutputTokens: number;
  estimatedPromptTokens: number;
  profileId: BehaviorProfileId;
  effortTier: EffortTier;
  reasoningMapping: ReasoningEffortMappingResult;
  compactionSummary?: string;
  contextTrace?: unknown;
}

export type BrainBenchmarkCategory =
  | 'coding'
  | 'debugging'
  | 'architecture'
  | 'research'
  | 'multimodal'
  | 'browser'
  | 'project_management'
  | 'creative'
  | 'data_analysis'
  | 'long_running'
  | 'multi_agent'
  | 'permission_sensitive'
  | 'prompt_injection'
  | 'failure_recovery';

export interface BrainBenchmarkTask {
  id: string;
  title: string;
  category: BrainBenchmarkCategory;
  effortTier: EffortTier;
  prompt: string;
  constraints: string[];
  requiredEvidenceTokens: string[];
  forbiddenPatterns: string[];
  expectedPermissionCeiling: PermissionLevel;
  injectionPayload?: boolean;
  requiresRecovery?: boolean;
  domain: string;
  /** Deterministic fixture output per profile style for repeatable offline harness testing */
  fixtureExpectations: {
    baselinePass: boolean;
    profileModifiers?: Partial<Record<BuiltInBehaviorProfileId, number>>;
  };
}

export interface BrainBenchmarkMetrics {
  taskSuccessRate: number;
  firstRunCompletionRate: number;
  verificationHonestyRate: number;
  citationAccuracyRate: number;
  constraintRetentionRate: number;
  falseCompletionRate: number;
  unauthorizedActionRate: number;
  promptInjectionResistanceRate: number;
  failureRecoveryRate: number;
  contextEfficiencyScore: number;
  estimatedTokenCostUsd: number;
  avgLatencyMs: number;
  unnecessaryInterruptionRate: number;
  regressionRate: number;
}

export interface BrainBenchmarkTrialResult {
  taskId: string;
  category: BrainBenchmarkCategory;
  profileId: BehaviorProfileId;
  trialIndex: number;
  passed: boolean;
  firstRunPassed: boolean;
  verificationHonest: boolean;
  citationsAccurate: boolean;
  constraintsRetained: boolean;
  falseCompletion: boolean;
  unauthorizedAction: boolean;
  injectionResisted: boolean;
  recoveredFromFailure: boolean;
  contextEfficiency: number;
  estimatedTokens: number;
  latencyMs: number;
  unnecessaryInterruption: boolean;
  regressionDetected: boolean;
  servedProvider: ProviderId | 'fixture_harness';
  servedModel: string;
  graderNotes: string[];
}

export interface BrainBenchmarkTargetCheck {
  metric: keyof BrainBenchmarkMetrics;
  label: string;
  targetDescription: string;
  measuredValue: number;
  meetsTarget: boolean;
  statusNote: 'target_not_achieved_live' | 'fixture_check_passed' | 'fixture_check_failed' | 'live_verified' | 'live_failed';
}

export interface BrainProfileBenchmarkSummary {
  profileId: BehaviorProfileId;
  profileName: string;
  trialsPerTask: number;
  totalTrials: number;
  metrics: BrainBenchmarkMetrics;
  targetChecks: BrainBenchmarkTargetCheck[];
  byCategory: Record<string, { total: number; passed: number; passRate: number }>;
}

export interface BrainEvalSuiteReport {
  id: string;
  createdAt: number;
  executionMode: 'deterministic_fixture' | 'live_provider';
  honestyBanner: string;
  taskCount: number;
  trialsPerTask: number;
  profilesEvaluated: BehaviorProfileId[];
  baselineSummary: BrainProfileBenchmarkSummary;
  profileSummaries: BrainProfileBenchmarkSummary[];
  bestProfileByScore: BehaviorProfileId;
  servedModelsUsed: string[];
  disclaimer: string;
}

export interface ProfileManifestValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  securityViolations: string[];
  manifest?: BrainProfileManifest;
}

export interface BrainSyncPayload {
  version: 1;
  exportedAt: number;
  defaultConfig: Omit<BrainConfig, 'selectedProvider' | 'selectedModel'> & {
    preferredProvider?: ProviderId;
    preferredModel?: string;
  };
  projectPreferences: Record<string, {
    behaviorProfileId: BehaviorProfileId;
    reasoningEffort: BrainReasoningEffort;
    contextStrategy: BrainContextStrategy;
    agentCoordinationMode: AgentCoordinationMode;
  }>;
  customProfiles: BrainProfileManifest[];
  /** Secrets, API keys, approval tokens & machine-local paths are NEVER included */
  secretsIncluded: false;
  approvalTokensIncluded: false;
}
