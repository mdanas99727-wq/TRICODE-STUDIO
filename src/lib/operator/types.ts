/**
 * Phase 14 — Universal AI Operator & Autonomous Execution Engine Types.
 *
 * ONE shared schema used identically by Claude Code Terminal, Automatic CLI,
 * Mission Control, and the Universal Project Workspace (Phase 13).
 */

import type { ExecutionOrigin, ProviderId } from '../../shared/types.js';
import type { DomainPackId } from '../projects/types.js';

export type OperatorAutonomyProfile =
  | 'planning_only'
  | 'confirm_actions'
  | 'trusted_workspace';

export type OperatorTaskStatus =
  | 'planned'
  | 'awaiting_approval'
  | 'in_progress'
  | 'executed'
  | 'validated'
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'cancelled';

export type SpecialistAgentRole =
  | 'planner'
  | 'researcher'
  | 'architect'
  | 'developer'
  | 'designer'
  | 'animator'
  | 'video_editor'
  | 'tester'
  | 'reviewer'
  | 'quality_controller'
  | 'documentation_specialist'
  | 'project_coordinator';

export type OperatorExecutionMode = 'sequential' | 'parallel' | 'conditional';

export type OperatorFailureKind =
  | 'missing_executable'
  | 'invalid_path'
  | 'failed_build'
  | 'invalid_output'
  | 'missing_dependency'
  | 'provider_failure'
  | 'mcp_disconnected'
  | 'bridge_disconnected'
  | 'failed_render'
  | 'validation_failure';

export type EvidenceKind =
  | 'file_created'
  | 'build_passed'
  | 'tests_passed'
  | 'output_verified'
  | 'blender_completed'
  | 'ffprobe_verified'
  | 'git_reviewed'
  | 'deliverable_ready'
  | 'ai_analysis'
  | 'manual_note';

export interface OperatorEvidenceRecord {
  id: string;
  kind: EvidenceKind;
  label: string;
  detail: string;
  verified: boolean;
  artifactPath?: string;
  timestamp: number;
}

export interface OperatorResourceEstimate {
  cpuLevel: 'low' | 'medium' | 'high';
  gpuRecommended: boolean;
  diskMbEstimate?: number;
  durationHint?: string;
}

export interface OperatorValidationCriterion {
  id: string;
  label: string;
  requiredKind: EvidenceKind;
  required: boolean;
  passed?: boolean;
  note?: string;
}

export interface ObjectiveUnderstanding {
  rawObjective: string;
  actualGoal: string;
  projectId?: string;
  projectName?: string;
  domainId: DomainPackId;
  domainName: string;
  deliverables: string[];
  constraints: string[];
  confirmedRequirements: string[];
  assumptions: string[];
  relevantInstructions: string[];
  availableTools: string[];
  missingDependencies: string[];
  requiredApprovals: string[];
  completionCriteria: string[];
  essentialQuestions: string[];
  mode: 'ai_provider' | 'deterministic_fallback';
  providerUsed?: string;
  modelUsed?: string;
  fallbackReason?: string;
  confidence: 'high' | 'medium' | 'low';
  analyzedAt: number;
}

export interface CapabilitySkipItem {
  kind: 'skill' | 'agent' | 'command' | 'mcp' | 'plugin' | 'local_tool' | 'pipeline' | 'provider';
  name: string;
  reason: string;
}

export interface CapabilityRoutingResult {
  selectedSkills: string[];
  selectedAgents: Array<{ role: SpecialistAgentRole; agentName: string; scope: string }>;
  selectedCommands: string[];
  selectedMcpTools: string[];
  selectedPlugins: string[];
  selectedLocalTools: string[];
  selectedPipelineTemplateId?: string;
  selectedProvider?: { providerId: ProviderId; model: string; role: string; reason: string };
  skippedUnavailable: CapabilitySkipItem[];
}

export interface OperatorTaskNode {
  id: string;
  title: string;
  description: string;
  stageIndex: number;
  specialistRole: SpecialistAgentRole;
  agentName: string;
  executionMode: OperatorExecutionMode;
  parallelSafe: boolean;
  conditionNote?: string;
  conditionKey?: string;
  dependsOn: string[];
  requiredSkills: string[];
  requiredTools: string[];
  requiredMcpTools: string[];
  linkedPipelineTemplateId?: string;
  inputs: string[];
  outputs: string[];
  permissionAction: 'read' | 'edit' | 'exec' | 'destructive' | 'external_publish' | 'credential' | 'outside_root';
  permissionDecision: 'allow' | 'ask' | 'deny';
  permissionReason: string;
  requiresApproval: boolean;
  validationCriteria: OperatorValidationCriterion[];
  estimatedResources: OperatorResourceEstimate;
  recoveryStrategy: string;
  status: OperatorTaskStatus;
  attemptCount: number;
  maxRetries: number;
  output?: string;
  evidence: OperatorEvidenceRecord[];
  error?: string;
  checkpointSaved: boolean;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
}

export interface OperatorCheckpoint {
  id: string;
  label: string;
  completedTaskIds: string[];
  waveIndex: number;
  createdAt: number;
}

export interface OperatorApprovalRequest {
  id: string;
  taskId: string;
  taskTitle: string;
  actionKind: OperatorTaskNode['permissionAction'];
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  note?: string;
  requestedAt: number;
  resolvedAt?: number;
}

export interface OperatorRecoveryEvent {
  id: string;
  taskId: string;
  failureKind: OperatorFailureKind;
  analysis: string;
  alternativeFound: boolean;
  actionTaken: string;
  preservedCheckpointIds: string[];
  bypassedPermissions: false;
  timestamp: number;
}

export interface OperatorArtifactRef {
  id: string;
  taskId: string;
  label: string;
  kind: string;
  path?: string;
  verified: boolean;
  createdAt: number;
}

export interface OperatorProviderUsage {
  providerId: string;
  model: string;
  purpose: 'understanding' | 'planning' | 'execution' | 'validation' | 'recovery';
  fallbackUsed: boolean;
  recordedAt: number;
}

export interface OperatorDeliverableReport {
  summary: string;
  completedTasks: number;
  validatedTasks: number;
  executedTasks: number;
  failedTasks: number;
  blockedTasks: number;
  cancelledTasks: number;
  evidenceCount: number;
  recoveryCount: number;
  artifacts: OperatorArtifactRef[];
  generatedAt: number;
}

export type OperatorPlanStatus =
  | 'draft'
  | 'awaiting_approval'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface OperatorPlan {
  id: string;
  objective: string;
  projectId?: string;
  projectName?: string;
  domainId: DomainPackId;
  domainName: string;
  autonomyProfile: OperatorAutonomyProfile;
  origin: ExecutionOrigin;
  status: OperatorPlanStatus;
  understanding: ObjectiveUnderstanding;
  capabilityRouting: CapabilityRoutingResult;
  tasks: OperatorTaskNode[];
  checkpoints: OperatorCheckpoint[];
  approvalRequests: OperatorApprovalRequest[];
  recoveryEvents: OperatorRecoveryEvent[];
  artifacts: OperatorArtifactRef[];
  providerUsage: OperatorProviderUsage[];
  deliverableReport?: OperatorDeliverableReport;
  revision: number;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  lastError?: string;
}

export type VerificationStatus =
  | 'reported_passed'
  | 'pending'
  | 'verified'
  | 'failed'
  | 'deferred';

export type VerificationLayer =
  | 'automated_test'
  | 'browser_ui'
  | 'cloud_integration'
  | 'local_windows'
  | 'physical_multidevice';

export interface VerificationRegistryItem {
  id: string;
  phase: 'Phase 9' | 'Phase 10' | 'Phase 11' | 'Phase 12' | 'Phase 13' | 'Phase 14' | 'Phase 15' | 'Phase 16' | 'Phase 17' | 'Phase 18' | 'Phase 19' | 'Phase 20' | 'Phase 21' | 'Phase 22' | 'Phase 23';
  title: string;
  status: VerificationStatus;
  detail: string;
  category: 'vault' | 'windows_local' | 'pipeline' | 'anime' | 'sync' | 'operator' | 'reliability' | 'web' | 'delivery' | 'brain';
  verificationLayer: VerificationLayer;
  evidenceRefs?: string[];
  lastUpdatedAt: string;
}

export interface ProviderCandidateInfo {
  providerId: ProviderId;
  model: string;
  configured: boolean;
  connected: boolean;
  contextLimit?: number;
  capabilities: Array<'planning' | 'coding' | 'reasoning' | 'analysis'>;
}
