/**
 * Phase 15 — Persistent Durable Execution Queue.
 *
 * Guarantees:
 * - Persists job state & checkpoints across browser reloads (account-scoped localStorage).
 * - Never assumes a job left in 'running' status is still executing after reload;
 *   expired leases automatically transition to 'recovery_required'.
 * - Deduplicates via idempotencyKey and enforces single active lease per job.
 * - Preserves task dependencies and blocks destructive auto-retries.
 */

import { safeStorageGet, safeStorageSet } from '../security.js';
import { classifyReliabilityError } from './errorEngine.js';
import type {
  ClassifiedError,
  DurableExecutionJob,
  ExecutionJobKind,
  ExecutionJobStatus,
} from './types.js';

const QUEUE_KEY_PREFIX = 'tricode_durable_queue_v1:';
const MAX_QUEUE_JOBS = 120;
export const DEFAULT_JOB_LEASE_MS = 2 * 60_000;

function queueStorageKey(ownerId?: string): string {
  const scope = (ownerId || 'local').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${QUEUE_KEY_PREFIX}${scope}`;
}

export function loadExecutionQueue(ownerId?: string): DurableExecutionJob[] {
  const raw = safeStorageGet<unknown>(queueStorageKey(ownerId), []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is DurableExecutionJob =>
      Boolean(item && typeof item === 'object' && typeof (item as DurableExecutionJob).id === 'string')
    )
    .slice(-MAX_QUEUE_JOBS);
}

export function saveExecutionQueue(jobs: DurableExecutionJob[], ownerId?: string): { ok: boolean; error?: string } {
  const trimmed = jobs.slice(-MAX_QUEUE_JOBS);
  const res = safeStorageSet(queueStorageKey(ownerId), trimmed, {
    onQuotaTrim: () => JSON.stringify(trimmed.slice(-40)),
  });
  return { ok: res.ok, error: res.error };
}

export interface EnqueueJobInput {
  id?: string;
  correlationId: string;
  idempotencyKey?: string;
  ownerUid?: string;
  ownerDeviceId: string;
  executionMode: DurableExecutionJob['executionMode'];
  kind: ExecutionJobKind;
  title: string;
  priority?: DurableExecutionJob['priority'];
  dependsOn?: string[];
  isDestructive?: boolean;
  maxAttempts?: number;
  checkpoint?: Record<string, unknown>;
}

export function enqueueDurableJob(
  queue: DurableExecutionJob[],
  input: EnqueueJobInput
): { queue: DurableExecutionJob[]; job: DurableExecutionJob; deduplicated: boolean } {
  // Prevent duplicate execution using idempotencyKey when job is already active/completed.
  if (input.idempotencyKey) {
    const existing = queue.find(
      (j) =>
        j.idempotencyKey === input.idempotencyKey &&
        j.status !== 'failed' &&
        j.status !== 'cancelled'
    );
    if (existing) {
      return { queue, job: existing, deduplicated: true };
    }
  }

  const now = Date.now();
  const job: DurableExecutionJob = {
    id: input.id || `job_${now}_${Math.random().toString(36).slice(2, 7)}`,
    correlationId: input.correlationId,
    idempotencyKey: input.idempotencyKey,
    ownerUid: input.ownerUid,
    ownerDeviceId: input.ownerDeviceId,
    executionMode: input.executionMode,
    kind: input.kind,
    title: input.title,
    status: 'pending',
    priority: input.priority ?? 'normal',
    dependsOn: input.dependsOn ?? [],
    isDestructive: Boolean(input.isDestructive),
    attempt: 0,
    maxAttempts: input.isDestructive ? 1 : Math.max(1, input.maxAttempts ?? 2),
    checkpoint: input.checkpoint,
    createdAt: now,
    updatedAt: now,
  };

  return { queue: [...queue.slice(-(MAX_QUEUE_JOBS - 1)), job], job, deduplicated: false };
}

export function claimDurableJob(
  queue: DurableExecutionJob[],
  jobId: string,
  ownerDeviceId: string,
  now = Date.now(),
  leaseMs = DEFAULT_JOB_LEASE_MS
): { ok: boolean; queue: DurableExecutionJob[]; job?: DurableExecutionJob; reason?: string } {
  const idx = queue.findIndex((j) => j.id === jobId);
  if (idx < 0) return { ok: false, queue, reason: 'Job not found.' };
  const target = queue[idx];

  // Respect unmet dependencies
  const unmet = target.dependsOn.filter((depId) => {
    const dep = queue.find((j) => j.id === depId);
    return !dep || dep.status !== 'completed';
  });
  if (unmet.length > 0) {
    const next = queue.slice();
    next[idx] = { ...target, status: 'blocked', updatedAt: now };
    return { ok: false, queue: next, job: next[idx], reason: `Unmet dependencies: ${unmet.join(', ')}` };
  }

  // Prevent concurrent ownership conflicts while lease is live
  if (
    target.status === 'running' &&
    target.ownerDeviceId !== ownerDeviceId &&
    target.leaseExpiresAt &&
    target.leaseExpiresAt > now
  ) {
    return { ok: false, queue, job: target, reason: `Job currently leased by device ${target.ownerDeviceId}.` };
  }

  if (target.status === 'completed' || target.status === 'cancelled') {
    return { ok: false, queue, job: target, reason: `Job already ${target.status}.` };
  }

  const nextJob: DurableExecutionJob = {
    ...target,
    ownerDeviceId,
    status: 'running',
    attempt: target.attempt + 1,
    leaseExpiresAt: now + leaseMs,
    updatedAt: now,
  };
  const next = queue.slice();
  next[idx] = nextJob;
  return { ok: true, queue: next, job: nextJob };
}

export function checkpointDurableJob(
  queue: DurableExecutionJob[],
  jobId: string,
  checkpoint: Record<string, unknown>,
  now = Date.now()
): DurableExecutionJob[] {
  return queue.map((j) =>
    j.id === jobId
      ? {
          ...j,
          checkpoint: { ...(j.checkpoint ?? {}), ...checkpoint },
          updatedAt: now,
        }
      : j
  );
}

export function completeDurableJob(
  queue: DurableExecutionJob[],
  jobId: string,
  checkpoint?: Record<string, unknown>,
  now = Date.now()
): DurableExecutionJob[] {
  return queue.map((j) =>
    j.id === jobId
      ? {
          ...j,
          status: 'completed' as const,
          leaseExpiresAt: undefined,
          checkpoint: checkpoint ? { ...(j.checkpoint ?? {}), ...checkpoint } : j.checkpoint,
          completedAt: now,
          updatedAt: now,
        }
      : j
  );
}

export function failDurableJob(
  queue: DurableExecutionJob[],
  jobId: string,
  err: unknown,
  source = 'execution_queue',
  now = Date.now()
): { queue: DurableExecutionJob[]; classified: ClassifiedError } {
  const target = queue.find((j) => j.id === jobId);
  const classified = classifyReliabilityError(err, {
    source,
    destructive: target?.isDestructive,
  });
  const canRetry =
    classified.retrySafe &&
    target !== undefined &&
    !target.isDestructive &&
    target.attempt < target.maxAttempts;

  const nextStatus: ExecutionJobStatus = canRetry ? 'recovery_required' : 'failed';
  const next = queue.map((j) =>
    j.id === jobId
      ? {
          ...j,
          status: nextStatus,
          leaseExpiresAt: undefined,
          lastError: classified,
          updatedAt: now,
        }
      : j
  );
  return { queue: next, classified };
}

/**
 * On startup/reload, NEVER assume an old 'running' job is still executing.
 * Any running job whose lease expired (or if forceOnReload is true) moves to 'recovery_required'.
 */
export function recoverStaleRunningJobs(
  queue: DurableExecutionJob[],
  options?: { now?: number; forceAllRunning?: boolean }
): { queue: DurableExecutionJob[]; recoveredIds: string[] } {
  const now = options?.now ?? Date.now();
  const recoveredIds: string[] = [];

  const next = queue.map((job) => {
    if (job.status !== 'running') return job;
    const expired = options?.forceAllRunning || !job.leaseExpiresAt || job.leaseExpiresAt <= now;
    if (!expired) return job;
    recoveredIds.push(job.id);
    const err = classifyReliabilityError(
      new Error('Stale lease detected after application restart or unexpected termination.'),
      { source: 'execution_queue', destructive: job.isDestructive }
    );
    return {
      ...job,
      status: 'recovery_required' as const,
      leaseExpiresAt: undefined,
      lastError: err,
      updatedAt: now,
    };
  });

  return { queue: next, recoveredIds };
}

export function summarizeQueue(queue: readonly DurableExecutionJob[]): Record<ExecutionJobStatus, number> {
  const summary: Record<ExecutionJobStatus, number> = {
    pending: 0,
    running: 0,
    paused: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    blocked: 0,
    recovery_required: 0,
  };
  for (const job of queue) {
    summary[job.status] = (summary[job.status] ?? 0) + 1;
  }
  return summary;
}
