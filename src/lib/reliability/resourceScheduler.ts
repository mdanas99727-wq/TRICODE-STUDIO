/**
 * Phase 15 — Conservative System-Wide Resource Scheduler.
 *
 * Uses actual DeviceResourceSnapshot supplied by Companion Bridge (src/lib/pipeline/types.ts).
 * Never assumes dedicated GPU availability and caps concurrent heavy workloads
 * (Blender / FFmpeg / builds) safely.
 */

import type { DeviceResourceSnapshot } from '../pipeline/types.js';
import type { ResourceDecision, ResourcePolicyConfig, WorkloadRequest } from './types.js';

export const DEFAULT_RESOURCE_POLICY: ResourcePolicyConfig = {
  maxConcurrentHeavyJobs: 1,
  maxConcurrentTotalJobs: 3,
  maxCpuPercent: 85,
  minFreeRamMb: 1024,
  minFreeDiskGb: 2,
  allowAssumedGpu: false,
};

function isHeavyKind(req: WorkloadRequest): boolean {
  return (
    req.requiresHeavyCompute === true ||
    req.kind === 'blender' ||
    req.kind === 'ffmpeg' ||
    req.kind === 'build'
  );
}

export function evaluateWorkloadResources(params: {
  request: WorkloadRequest;
  activeWorkloads: WorkloadRequest[];
  snapshot?: DeviceResourceSnapshot;
  cpuLoadPercent?: number;
  policy?: Partial<ResourcePolicyConfig>;
}): ResourceDecision {
  const policy: ResourcePolicyConfig = { ...DEFAULT_RESOURCE_POLICY, ...(params.policy ?? {}) };
  const now = Date.now();
  const activeHeavy = params.activeWorkloads.filter(isHeavyKind).length;
  const activeTotal = params.activeWorkloads.length;
  const reqHeavy = isHeavyKind(params.request);

  if (activeTotal >= policy.maxConcurrentTotalJobs && params.request.priority !== 'high') {
    return {
      allowed: false,
      action: 'postpone',
      reason: `Total concurrent job limit reached (${activeTotal}/${policy.maxConcurrentTotalJobs}).`,
      activeHeavy,
      activeTotal,
      checkedAt: now,
    };
  }

  if (reqHeavy && activeHeavy >= policy.maxConcurrentHeavyJobs) {
    return {
      allowed: false,
      action: 'queue_behind_heavy',
      reason: `Conservative policy allows at most ${policy.maxConcurrentHeavyJobs} heavy Blender/FFmpeg/build workload(s) at a time.`,
      activeHeavy,
      activeTotal,
      checkedAt: now,
    };
  }

  if (
    typeof params.cpuLoadPercent === 'number' &&
    params.cpuLoadPercent >= policy.maxCpuPercent &&
    reqHeavy
  ) {
    return {
      allowed: false,
      action: 'postpone',
      reason: `CPU load (${params.cpuLoadPercent}%) exceeds threshold (${policy.maxCpuPercent}%).`,
      activeHeavy,
      activeTotal,
      checkedAt: now,
    };
  }

  const snap = params.snapshot;
  if (snap) {
    const neededRam = Math.max(policy.minFreeRamMb, params.request.estimatedRamMb ?? 0);
    if (typeof snap.freeMemoryMb === 'number' && snap.freeMemoryMb < neededRam && reqHeavy) {
      return {
        allowed: false,
        action: 'postpone',
        reason: `Available RAM (${snap.freeMemoryMb}MB) below required headroom (${neededRam}MB).`,
        activeHeavy,
        activeTotal,
        checkedAt: now,
      };
    }

    if (typeof snap.diskFreeMb === 'number' && reqHeavy) {
      const freeDiskGb = snap.diskFreeMb / 1024;
      if (freeDiskGb < policy.minFreeDiskGb) {
        return {
          allowed: false,
          action: 'reject',
          reason: `Insufficient free disk space (${freeDiskGb.toFixed(1)}GB < ${policy.minFreeDiskGb}GB minimum).`,
          activeHeavy,
          activeTotal,
          checkedAt: now,
        };
      }
    }

    if (snap.integratedOrLowMemory && reqHeavy && activeHeavy >= 1) {
      return {
        allowed: false,
        action: 'queue_behind_heavy',
        reason: 'Low-memory/integrated GPU device detected; serializing heavy workloads.',
        activeHeavy,
        activeTotal,
        checkedAt: now,
      };
    }
  }

  const hasVerifiedGpu = Boolean(snap && (snap.cudaDetected || snap.optixDetected));
  return {
    allowed: true,
    action: 'run',
    reason: reqHeavy
      ? `Approved under conservative policy (verified GPU: ${hasVerifiedGpu ? 'yes' : 'no'}, assumed GPU: no).`
      : 'Lightweight workload approved.',
    activeHeavy,
    activeTotal,
    checkedAt: now,
  };
}

export function sortWorkloadsByPriority(list: WorkloadRequest[]): WorkloadRequest[] {
  const rank: Record<WorkloadRequest['priority'], number> = { high: 0, normal: 1, low: 2 };
  return [...list].sort((a, b) => rank[a.priority] - rank[b.priority]);
}
