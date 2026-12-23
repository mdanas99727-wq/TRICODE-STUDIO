/**
 * Phase 11 — End-to-End AI Production Pipelines & Workflow Orchestration Types.
 *
 * ONE shared schema used identically by BOTH:
 *   - Claude Code Terminal (`origin: 'terminal'`)
 *   - Automatic CLI / Brain Orchestrator (`origin: 'auto-cli'`)
 */

import type { ExecutionOrigin, PermissionMode } from '../../shared/types.js';
import type { LocalPermissionProfile } from '../local/types.js';

export type PipelineTaskStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'validating'
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'skipped'
  | 'cancelled'
  | 'needs_confirmation';

export type PipelineRunStatus =
  | 'idle'
  | 'planned'
  | 'awaiting_approval'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type PipelineTaskKind =
  | 'ai_plan'
  | 'blender_inspect'
  | 'blender_prepare'
  | 'blender_render'
  | 'ffmpeg_encode'
  | 'ffmpeg_audio'
  | 'ffmpeg_subtitles'
  | 'ffmpeg_concat'
  | 'ffprobe_verify'
  | 'python_script'
  | 'quality_check'
  | 'disk_check'
  | 'production_report'
  | 'git_review'
  | 'git_stage'
  | 'git_commit';

export type QualityGateKind =
  | 'process_exit_zero'
  | 'file_exists_nonempty'
  | 'frame_sequence_valid'
  | 'ffprobe_valid'
  | 'ffprobe_resolution'
  | 'ffprobe_fps'
  | 'ffprobe_has_audio'
  | 'ffprobe_has_subtitles'
  | 'assets_intact'
  | 'disk_space_available'
  | 'git_safety';

export interface QualityGateSpec {
  id: string;
  kind: QualityGateKind;
  label: string;
  required: boolean;
  targetPath?: string;
  expectedWidth?: number;
  expectedHeight?: number;
  expectedFps?: number;
  minBytes?: number;
  minFrames?: number;
  minFreeMb?: number;
  protectedPaths?: string[];
  description?: string;
}

export interface QualityGateResult {
  gateId: string;
  taskId: string;
  kind: QualityGateKind;
  label: string;
  passed: boolean;
  required: boolean;
  detail: string;
  checkedAt: number;
  measured?: Record<string, string | number | boolean>;
}

export interface PipelineRetryPolicy {
  maxRetries: number;
  backoffMs: number;
  retryOnTimeout?: boolean;
}

export type PipelineFailurePolicy = 'stop_dependents' | 'fail_pipeline' | 'continue_with_warning';

export interface PipelineCondition {
  /** Only run if this param key is truthy (or equals `equals` when provided). */
  paramKey?: string;
  equals?: string | number | boolean;
  /** Only run if this upstream task ID completed successfully. */
  requireTaskSucceeded?: string;
  /** Only run when a required input path parameter is non-empty. */
  requireInputParam?: string;
}

export interface PipelineTaskNode {
  id: string;
  label: string;
  description: string;
  kind: PipelineTaskKind;
  requiredTools: string[];
  inputs: string[];
  outputs: string[];
  dependencies: string[];
  parameters: Record<string, string | number | boolean | string[]>;
  permissions: {
    requiresApproval: boolean;
    mutating: boolean;
    destructive?: boolean;
    network?: boolean;
    protectsProductionAssets?: boolean;
  };
  timeoutMs: number;
  retryPolicy: PipelineRetryPolicy;
  validation: QualityGateSpec[];
  failurePolicy: PipelineFailurePolicy;
  condition?: PipelineCondition;
  /** True for memory/CPU-heavy stages like Blender render (serialized by default). */
  heavy?: boolean;
  /** True if safe to run concurrently with other independent non-heavy tasks. */
  parallelSafe?: boolean;
  /** Optional relative position hints for visual DAG layout. */
  stageColumn?: number;
}

export interface PipelineTemplate {
  id: string;
  name: string;
  category: 'blender' | 'ffmpeg' | 'combined' | 'lton' | 'quality';
  description: string;
  tags: string[];
  isLtonTemplate?: boolean;
  defaultParams: Record<string, string | number | boolean>;
  paramSchema: Array<{
    key: string;
    label: string;
    type: 'string' | 'number' | 'boolean' | 'select';
    placeholder?: string;
    options?: string[];
    required?: boolean;
  }>;
  tasks: PipelineTaskNode[];
}

export type PipelineArtifactKind =
  | 'blend_file'
  | 'rendered_frame'
  | 'video'
  | 'audio'
  | 'subtitle'
  | 'script'
  | 'log'
  | 'report'
  | 'intermediate'
  | 'other';

export interface PipelineArtifact {
  id: string;
  pipelineRunId: string;
  sourceTaskId: string;
  kind: PipelineArtifactKind;
  label: string;
  filePath: string;
  sizeBytes?: number;
  mtimeMs?: number;
  verificationStatus: 'pending' | 'verified' | 'invalid' | 'missing';
  verificationDetail?: string;
  dependencies: string[];
  isLargeMedia: boolean;
  cloudSyncAllowed: boolean;
  createdAt: number;
  metadata?: Record<string, string | number | boolean>;
}

export interface PipelineTaskState {
  taskId: string;
  status: PipelineTaskStatus;
  attempts: number;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  processId?: string;
  exitCode?: number;
  stdoutPreview?: string;
  stderrPreview?: string;
  error?: string;
  gateResults: QualityGateResult[];
  artifactIds: string[];
  skippedReason?: string;
}

export interface PipelineCheckpoint {
  pipelineRunId: string;
  templateId: string;
  savedAt: number;
  completedTaskIds: string[];
  verifiedOutputPaths: Record<string, { sizeBytes: number; mtimeMs?: number; verifiedAt: number }>;
  params: Record<string, string | number | boolean>;
  lastError?: string;
}

export interface DeviceResourceSnapshot {
  collectedAt: number;
  source: 'bridge' | 'fallback';
  os?: string;
  arch?: string;
  cpuCount: number;
  cpuModel?: string;
  totalMemoryMb: number;
  freeMemoryMb: number;
  diskFreeMb?: number;
  diskTotalMb?: number;
  cudaDetected: boolean;
  optixDetected: boolean;
  integratedOrLowMemory: boolean;
}

export interface PipelineResourcePolicy {
  maxConcurrentTasks: number;
  maxConcurrentHeavyTasks: number;
  minFreeDiskMb: number;
  minFreeMemoryMb: number;
  preferCpuFallback: boolean;
  conservativeMode: boolean;
}

export interface PipelineWorkloadEstimate {
  taskCount: number;
  heavyTaskCount: number;
  recommendedConcurrency: number;
  recommendedHeavyConcurrency: number;
  estimatedTier: 'light' | 'moderate' | 'heavy';
  warnings: string[];
}

export interface PipelineGitReviewSummary {
  branch?: string;
  changedFiles: string[];
  largeMediaExcluded: string[];
  recommendedStageFiles: string[];
  diffPreview?: string;
  commitMessageProposal?: string;
  reportPath?: string;
  approvedToCommit: boolean;
  committed?: boolean;
  commitError?: string;
}

export interface PipelineRunRecord {
  id: string;
  templateId: string;
  templateName: string;
  origin: ExecutionOrigin;
  goal: string;
  workspaceRoot: string;
  status: PipelineRunStatus;
  approved: boolean;
  params: Record<string, string | number | boolean>;
  tasks: PipelineTaskNode[];
  taskStates: Record<string, PipelineTaskState>;
  artifacts: PipelineArtifact[];
  gateResults: QualityGateResult[];
  checkpoint?: PipelineCheckpoint;
  resourceSnapshot?: DeviceResourceSnapshot;
  resourcePolicy: PipelineResourcePolicy;
  workloadEstimate: PipelineWorkloadEstimate;
  gitReview?: PipelineGitReviewSummary;
  reportMarkdown?: string;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  error?: string;
  permissionProfile: LocalPermissionProfile;
  permissionMode: PermissionMode;
  isLtonWorkflow?: boolean;
}

export interface PipelineValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  executionOrder: string[];
  levels: string[][];
}
