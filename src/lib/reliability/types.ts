/**
 * Phase 15 — Universal Production Reliability, Observability & System Hardening Types.
 *
 * Shared across Claude Code Terminal, Automatic CLI, Universal AI Operator,
 * Pipelines, Local Execution, Cloud Sync, Vault, Memory, Projects, and Diagnostics Center.
 */

export type ComponentHealthState =
  | 'healthy'
  | 'degraded'
  | 'unavailable'
  | 'unconfigured'
  | 'auth_required'
  | 'permission_denied'
  | 'unknown';

export type SystemComponentId =
  | 'application'
  | 'authentication'
  | 'cloud_database'
  | 'cloud_sync'
  | 'vault'
  | 'providers'
  | 'companion_bridge'
  | 'local_tools'
  | 'mcp_servers'
  | 'plugins'
  | 'execution_engine'
  | 'pipeline_engine'
  | 'memory_persistence'
  | 'project_storage'
  | 'operator_execution';

export interface ComponentHealthReport {
  id: SystemComponentId;
  label: string;
  state: ComponentHealthState;
  detail: string;
  /** True only when verified against a live probe/signal rather than a cached snapshot. */
  liveVerified: boolean;
  /** True when the reported info relies only on cached/prior state. */
  cachedOnly: boolean;
  stale: boolean;
  checkedAt: number;
  latencyMs?: number;
  warnings: string[];
}

export interface SystemHealthSnapshot {
  overall: ComponentHealthState;
  checkedAt: number;
  components: ComponentHealthReport[];
  counts: Record<ComponentHealthState, number>;
  summary: string;
}

export type ObservabilitySpanStatus =
  | 'preparing'
  | 'connecting'
  | 'waiting_for_approval'
  | 'running'
  | 'validating'
  | 'recovering'
  | 'completed'
  | 'failed'
  | 'paused'
  | 'blocked'
  | 'cancelled';

export interface ObservabilitySpan {
  correlationId: string;
  operationId: string;
  parentOperationId?: string;
  taskId?: string;
  projectId?: string;
  deviceId?: string;
  executionMode: 'claude-code' | 'auto-cli' | 'operator' | 'pipeline' | 'system';
  component: string;
  stage: string;
  startTime: number;
  endTime?: number;
  durationMs?: number;
  status: ObservabilitySpanStatus;
  errorCode?: string;
  errorCategory?: ReliabilityErrorCategory;
  recoveryAttempts: number;
  outputRefs: string[];
  message?: string;
}

export type ReliabilityErrorCategory =
  | 'authentication'
  | 'network_timeout'
  | 'rate_limit'
  | 'invalid_provider_response'
  | 'mcp_disconnection'
  | 'bridge_failure'
  | 'missing_executable'
  | 'permission_denied'
  | 'file_access'
  | 'corrupt_asset'
  | 'invalid_pipeline_graph'
  | 'render_failure'
  | 'storage_error'
  | 'sync_conflict'
  | 'unexpected_termination'
  | 'unknown';

export type ErrorSeverity = 'info' | 'warning' | 'error' | 'critical';

export interface ClassifiedError {
  source: string;
  category: ReliabilityErrorCategory;
  severity: ErrorSeverity;
  code: string;
  message: string;
  retrySafe: boolean;
  destructive: boolean;
  requiresAuth: boolean;
  requiresPermission: boolean;
  maxRecommendedRetries: number;
  recoveryStrategy: string;
  actionRequired: string;
  bypassedPermissions: false;
  occurredAt: number;
}

export interface FailureExplanation {
  summary: string;
  whatFailed: string;
  whyItFailed: string;
  completedOperations: string[];
  remainingOperations: string[];
  recoverySafe: boolean;
  actionRequired: string;
  classified: ClassifiedError;
}

export type ExecutionJobStatus =
  | 'pending'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'blocked'
  | 'recovery_required';

export type ExecutionJobKind =
  | 'operator_task'
  | 'pipeline_step'
  | 'local_tool'
  | 'mcp_call'
  | 'sync_write'
  | 'provider_request';

export interface DurableExecutionJob {
  id: string;
  correlationId: string;
  idempotencyKey?: string;
  ownerUid?: string;
  ownerDeviceId: string;
  executionMode: 'claude-code' | 'auto-cli' | 'operator' | 'pipeline';
  kind: ExecutionJobKind;
  title: string;
  status: ExecutionJobStatus;
  priority: 'low' | 'normal' | 'high';
  dependsOn: string[];
  isDestructive: boolean;
  attempt: number;
  maxAttempts: number;
  /** Millisecond epoch when the active run lease expires; stale leases trigger recovery_required. */
  leaseExpiresAt?: number;
  checkpoint?: Record<string, unknown>;
  lastError?: ClassifiedError;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
}

export type IntegrityEntityKind =
  | 'memory'
  | 'projects'
  | 'assets'
  | 'domain_packs'
  | 'extensions'
  | 'pipeline_runs'
  | 'operator_plans'
  | 'execution_history'
  | 'sync_records'
  | 'device_configs';

export interface IntegrityIssue {
  id: string;
  entity: IntegrityEntityKind;
  recordId?: string;
  severity: 'warning' | 'error';
  kind: 'schema_invalid' | 'duplicate_id' | 'corrupt_json' | 'missing_ref' | 'secret_leak' | 'large_local_asset';
  detail: string;
  recoverable: boolean;
}

export interface IntegrityReport {
  checkedAt: number;
  ok: boolean;
  counts: Partial<Record<IntegrityEntityKind, number>>;
  issues: IntegrityIssue[];
  backupAvailable: boolean;
}

export interface IntegrityBackupSnapshot<T = unknown> {
  id: string;
  entity: IntegrityEntityKind;
  schemaVersion: number;
  ownerId: string;
  createdAt: number;
  itemCount: number;
  checksum: string;
  data: T;
}

export interface ResourcePolicyConfig {
  maxConcurrentHeavyJobs: number;
  maxConcurrentTotalJobs: number;
  maxCpuPercent: number;
  minFreeRamMb: number;
  minFreeDiskGb: number;
  allowAssumedGpu: false;
}

export interface WorkloadRequest {
  id: string;
  kind: 'blender' | 'ffmpeg' | 'ffprobe' | 'build' | 'test' | 'provider' | 'light';
  priority: 'low' | 'normal' | 'high';
  estimatedRamMb?: number;
  requiresHeavyCompute?: boolean;
}

export interface ResourceDecision {
  allowed: boolean;
  action: 'run' | 'postpone' | 'queue_behind_heavy' | 'reject';
  reason: string;
  activeHeavy: number;
  activeTotal: number;
  checkedAt: number;
}

export interface ProviderHealthRecord {
  providerId: string;
  model?: string;
  configured: boolean;
  authState: 'authenticated' | 'auth_required' | 'unconfigured' | 'unknown';
  connectivity: 'connected' | 'degraded' | 'unavailable' | 'unknown';
  lastExecutionSucceeded?: boolean;
  consecutiveFailures: number;
  rateLimitUntil?: number;
  lastError?: string;
  lastErrorCategory?: ReliabilityErrorCategory;
  lastCheckedAt: number;
  lastLatencyMs?: number;
  history: Array<{ at: number; ok: boolean; latencyMs?: number; status?: number; note?: string }>;
}

export interface SyncReliabilityStatus {
  online: boolean;
  pendingOfflineWrites: number;
  conflictCount: number;
  dedupedEvents: number;
  consecutiveFailures: number;
  lastSyncedAt?: number;
  nextRetryAt?: number;
  lastError?: string;
}

export interface SecurityDiagnosticSummary {
  authSignedIn: boolean;
  vaultConfigured: boolean;
  trustedMcpCount: number;
  untrustedMcpBlocked: number;
  trustedPluginCount: number;
  untrustedPluginBlocked: number;
  secretRedactionActive: boolean;
  permissionEngineEnforced: true;
  recoveryBypassAllowed: false;
  warnings: string[];
}

export interface DiagnosticsReport {
  schemaVersion: 1;
  generatedAt: number;
  appVersion: string;
  health: SystemHealthSnapshot;
  providers: ProviderHealthRecord[];
  queueSummary: Record<ExecutionJobStatus, number>;
  recentTraces: ObservabilitySpan[];
  storageIntegrity: IntegrityReport;
  syncStatus: SyncReliabilityStatus;
  security: SecurityDiagnosticSummary;
  verificationSummary: {
    total: number;
    pending: number;
    reportedPassed: number;
    verified: number;
    failed: number;
    deferred: number;
  };
  notes: string[];
}
