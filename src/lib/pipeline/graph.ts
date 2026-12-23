/**
 * Phase 11 — Pipeline DAG Validator, Topological Scheduler & Resource Planner.
 *
 * Pure deterministic logic (zero I/O) used by both execution engine and visual graph UI.
 */

import type {
  DeviceResourceSnapshot,
  PipelineCondition,
  PipelineResourcePolicy,
  PipelineTaskNode,
  PipelineTaskState,
  PipelineValidationResult,
  PipelineWorkloadEstimate,
} from './types.js';

export function validatePipelineGraph(tasks: PipelineTaskNode[]): PipelineValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const byId = new Map<string, PipelineTaskNode>();

  if (!Array.isArray(tasks) || tasks.length === 0) {
    return { valid: false, errors: ['Pipeline must contain at least one task.'], warnings, executionOrder: [], levels: [] };
  }

  for (const t of tasks) {
    if (!t.id || !t.id.trim()) {
      errors.push('Every pipeline task must have a non-empty id.');
      continue;
    }
    if (byId.has(t.id)) {
      errors.push(`Duplicate task ID detected: "${t.id}".`);
      continue;
    }
    byId.set(t.id, t);
  }

  for (const t of tasks) {
    for (const dep of t.dependencies || []) {
      if (dep === t.id) {
        errors.push(`Task "${t.id}" cannot depend on itself.`);
      } else if (!byId.has(dep)) {
        errors.push(`Task "${t.id}" references missing dependency "${dep}".`);
      }
    }
    if (t.timeoutMs <= 0) {
      warnings.push(`Task "${t.id}" has non-positive timeout (${t.timeoutMs}ms); default will apply.`);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, warnings, executionOrder: [], levels: [] };
  }

  // Kahn's algorithm for cycle detection & level grouping
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const t of tasks) {
    inDegree.set(t.id, (t.dependencies || []).length);
    for (const dep of t.dependencies || []) {
      const list = dependents.get(dep) || [];
      list.push(t.id);
      dependents.set(dep, list);
    }
  }

  const executionOrder: string[] = [];
  const levels: string[][] = [];
  let currentLevel = tasks.filter((t) => (inDegree.get(t.id) || 0) === 0).map((t) => t.id);

  while (currentLevel.length > 0) {
    levels.push([...currentLevel]);
    const nextLevel: string[] = [];
    for (const id of currentLevel) {
      executionOrder.push(id);
      for (const childId of dependents.get(id) || []) {
        const nextDeg = (inDegree.get(childId) || 1) - 1;
        inDegree.set(childId, nextDeg);
        if (nextDeg === 0) nextLevel.push(childId);
      }
    }
    currentLevel = nextLevel;
  }

  if (executionOrder.length !== tasks.length) {
    const stuck = tasks.filter((t) => !executionOrder.includes(t.id)).map((t) => t.id);
    errors.push(`Dependency cycle detected involving tasks: ${stuck.join(', ')}.`);
    return { valid: false, errors, warnings, executionOrder: [], levels: [] };
  }

  return { valid: true, errors: [], warnings, executionOrder, levels };
}

export function evaluateTaskCondition(
  condition: PipelineCondition | undefined,
  params: Record<string, string | number | boolean>,
  taskStates: Record<string, PipelineTaskState>
): { shouldRun: boolean; reason?: string } {
  if (!condition) return { shouldRun: true };

  if (condition.requireTaskSucceeded) {
    const upstream = taskStates[condition.requireTaskSucceeded];
    if (!upstream || upstream.status !== 'completed') {
      return {
        shouldRun: false,
        reason: `Skipped because upstream task "${condition.requireTaskSucceeded}" did not complete.`,
      };
    }
  }

  if (condition.requireInputParam) {
    const v = params[condition.requireInputParam];
    if (v === undefined || v === null || String(v).trim() === '') {
      return {
        shouldRun: false,
        reason: `Optional input "${condition.requireInputParam}" was not provided.`,
      };
    }
  }

  if (condition.paramKey !== undefined) {
    const val = params[condition.paramKey];
    if (condition.equals !== undefined) {
      if (val !== condition.equals) {
        return {
          shouldRun: false,
          reason: `Condition "${condition.paramKey} == ${String(condition.equals)}" evaluated false.`,
        };
      }
    } else if (!val) {
      return {
        shouldRun: false,
        reason: `Option "${condition.paramKey}" is disabled.`,
      };
    }
  }

  return { shouldRun: true };
}

export function getDownstreamTaskIds(taskId: string, tasks: PipelineTaskNode[]): string[] {
  const visited = new Set<string>();
  const queue = [taskId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const t of tasks) {
      if (t.dependencies.includes(cur) && !visited.has(t.id)) {
        visited.add(t.id);
        queue.push(t.id);
      }
    }
  }
  return Array.from(visited);
}

export function computeDefaultResourcePolicy(snapshot?: DeviceResourceSnapshot): PipelineResourcePolicy {
  if (!snapshot) {
    // Conservative defaults when device telemetry is unavailable
    return {
      maxConcurrentTasks: 1,
      maxConcurrentHeavyTasks: 1,
      minFreeDiskMb: 512,
      minFreeMemoryMb: 1024,
      preferCpuFallback: true,
      conservativeMode: true,
    };
  }
  const hasDedicatedGpu = Boolean(snapshot.cudaDetected || snapshot.optixDetected);
  const lowMem = snapshot.totalMemoryMb > 0 && snapshot.totalMemoryMb <= 12288;
  const conservative = !hasDedicatedGpu || lowMem || snapshot.integratedOrLowMemory;
  const maxConcurrentTasks = conservative
    ? 1
    : Math.min(3, Math.max(2, Math.floor((snapshot.cpuCount || 4) / 4)));
  return {
    maxConcurrentTasks,
    // NEVER auto-launch multiple memory-heavy Blender instances by default
    maxConcurrentHeavyTasks: 1,
    minFreeDiskMb: conservative ? 1024 : 512,
    minFreeMemoryMb: conservative ? 1536 : 1024,
    preferCpuFallback: !hasDedicatedGpu,
    conservativeMode: conservative,
  };
}

export function estimatePipelineWorkload(
  tasks: PipelineTaskNode[],
  snapshot?: DeviceResourceSnapshot
): PipelineWorkloadEstimate {
  const heavyTasks = tasks.filter((t) => t.heavy);
  const policy = computeDefaultResourcePolicy(snapshot);
  const warnings: string[] = [];

  if (heavyTasks.length > 0 && policy.preferCpuFallback) {
    warnings.push('No CUDA/OptiX GPU detected — Blender stages will default to safe Cycles CPU rendering.');
  }
  if (snapshot && snapshot.freeMemoryMb > 0 && snapshot.freeMemoryMb < policy.minFreeMemoryMb) {
    warnings.push(`Low available RAM (${snapshot.freeMemoryMb} MB free). Conservative single-task execution enforced.`);
  }
  if (snapshot && typeof snapshot.diskFreeMb === 'number' && snapshot.diskFreeMb < policy.minFreeDiskMb) {
    warnings.push(`Low disk space (${snapshot.diskFreeMb} MB free). Free space before rendering large sequences.`);
  }
  if (heavyTasks.length > 1) {
    warnings.push('Multiple heavy stages detected — serialized (max 1 concurrent heavy process) to prevent memory exhaustion.');
  }

  const tier: PipelineWorkloadEstimate['estimatedTier'] =
    heavyTasks.length >= 2 || tasks.length >= 9
      ? 'heavy'
      : heavyTasks.length === 1 || tasks.length >= 5
      ? 'moderate'
      : 'light';

  return {
    taskCount: tasks.length,
    heavyTaskCount: heavyTasks.length,
    recommendedConcurrency: policy.maxConcurrentTasks,
    recommendedHeavyConcurrency: policy.maxConcurrentHeavyTasks,
    estimatedTier: tier,
    warnings,
  };
}

export function selectRunnableTasks(params: {
  tasks: PipelineTaskNode[];
  taskStates: Record<string, PipelineTaskState>;
  runningTaskIds: string[];
  policy: PipelineResourcePolicy;
}): PipelineTaskNode[] {
  const { tasks, taskStates, runningTaskIds, policy } = params;
  const maxTotal = Math.max(1, policy.maxConcurrentTasks);
  const maxHeavy = Math.max(1, policy.maxConcurrentHeavyTasks);
  if (runningTaskIds.length >= maxTotal) return [];

  const runningSet = new Set(runningTaskIds);
  const runningHeavy = tasks.filter((t) => runningSet.has(t.id) && t.heavy).length;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const selected: PipelineTaskNode[] = [];

  for (const task of tasks) {
    const st = taskStates[task.id];
    if (!st || (st.status !== 'pending' && st.status !== 'ready')) continue;
    const depsSatisfied = task.dependencies.every((depId) => {
      const ds = taskStates[depId];
      if (!ds) return false;
      if (ds.status === 'completed' || ds.status === 'skipped') return true;
      const depNode = byId.get(depId);
      return Boolean(depNode?.failurePolicy === 'continue_with_warning' && ds.status === 'failed');
    });
    if (!depsSatisfied) continue;

    if (runningTaskIds.length + selected.length >= maxTotal) break;
    if (task.heavy) {
      // Heavy tasks never run alongside another heavy task (or while >0 other tasks are running if conservative)
      const selectedHeavy = selected.filter((s) => s.heavy).length;
      if (runningHeavy + selectedHeavy >= maxHeavy) continue;
      if (policy.conservativeMode && (runningTaskIds.length > 0 || selected.length > 0)) continue;
      selected.push(task);
    } else {
      const runningOrSelectedNonParallel =
        runningTaskIds.some((id) => !byId.get(id)?.parallelSafe) ||
        selected.some((s) => !s.parallelSafe);
      if (selected.length > 0 && (!task.parallelSafe || runningOrSelectedNonParallel)) continue;
      selected.push(task);
    }
  }

  return selected;
}
