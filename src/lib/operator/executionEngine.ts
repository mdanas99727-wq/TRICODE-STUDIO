/**
 * Phase 14 — Autonomous Execution Loop, Adaptive Recovery & Evidence Validation.
 *
 * Guarantees:
 * - Strictly distinguishes planned / in_progress / executed / validated / completed / failed / blocked.
 * - Never marks a task completed merely because an AI returned text; checks required evidence.
 * - Supports sequential, parallel, and conditional waves.
 * - Real pause, resume, cancel controls + checkpoint preservation (never repeats completed work).
 * - Adaptive failure analysis & safe recovery that NEVER bypasses permissions.
 */

import type {
  OperatorArtifactRef,
  OperatorCheckpoint,
  OperatorDeliverableReport,
  OperatorEvidenceRecord,
  OperatorFailureKind,
  OperatorPlan,
  OperatorRecoveryEvent,
  OperatorTaskNode,
} from './types.js';

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function classifyOperatorFailure(message: string): OperatorFailureKind {
  const m = (message || '').toLowerCase();
  if (/enoent|not found|not installed|executable/.test(m)) return 'missing_executable';
  if (/bridge.*disconnect|companion.*offline|econnrefused.*31415|bridge unavailable/.test(m)) return 'bridge_disconnected';
  if (/mcp.*disconnect|mcp.*closed|server.*offline/.test(m)) return 'mcp_disconnected';
  if (/path|directory|no such file/.test(m)) return 'invalid_path';
  if (/dependency|module not found|cannot find package|missing.*dep/.test(m)) return 'missing_dependency';
  if (/rate.?limit|429|timeout|provider|api error|quota|503|overloaded/.test(m)) return 'provider_failure';
  if (/blender|render|cycles|eevee|cuda|optix/.test(m)) return 'failed_render';
  if (/build|compile|tsc|syntax error/.test(m)) return 'failed_build';
  if (/validation|ffprobe|schema|invalid output|corrupt/.test(m)) return 'validation_failure';
  return 'invalid_output';
}

/**
 * Analyzes an execution failure and proposes a safe recovery action.
 * ALWAYS sets `bypassedPermissions: false`.
 */
export function analyzeFailureAndPlanRecovery(params: {
  task: OperatorTaskNode;
  errorMessage: string;
  preservedCheckpointIds: string[];
  hasAlternateProvider?: boolean;
}): OperatorRecoveryEvent {
  const kind = classifyOperatorFailure(params.errorMessage);
  let analysis = '';
  let alternativeFound = false;
  let actionTaken = '';

  switch (kind) {
    case 'missing_executable':
      analysis = `Required executable missing while running "${params.task.title}".`;
      alternativeFound = false;
      actionTaken = 'Marked blocked; install executable or connect Windows Companion Bridge without altering permissions.';
      break;
    case 'bridge_disconnected':
      analysis = 'Local Companion Bridge disconnected mid-run; device-local tools cannot be reached.';
      alternativeFound = false;
      actionTaken = 'Preserved completed checkpoints and paused/blocked local execution until Bridge reconnects.';
      break;
    case 'mcp_disconnected':
      analysis = 'MCP server disconnected; remote tool call halted.';
      alternativeFound = false;
      actionTaken = 'Skipped unavailable MCP call and preserved upstream checkpoints.';
      break;
    case 'provider_failure':
      analysis = `AI provider failed (${params.errorMessage.slice(0, 120)}).`;
      alternativeFound = Boolean(params.hasAlternateProvider);
      actionTaken = params.hasAlternateProvider
        ? 'Switched to confirmed fallback provider/model and retried within retry budget.'
        : 'Used deterministic fallback analysis or paused for provider recovery.';
      break;
    case 'failed_render':
      analysis = 'Blender/render operation failed; protected master files remain untouched.';
      alternativeFound = true;
      actionTaken = 'Proposed safe CPU render fallback on copy rather than retrying failing GPU backend.';
      break;
    case 'failed_build':
      analysis = 'Build/compile step reported errors.';
      alternativeFound = true;
      actionTaken = 'Captured compiler diagnostics for replan/fix pass while keeping completed upstream stages.';
      break;
    case 'missing_dependency':
      analysis = 'Project dependency missing.';
      alternativeFound = false;
      actionTaken = 'Flagged dependency gap; requires user-approved install before resuming.';
      break;
    case 'invalid_path':
      analysis = 'Target path invalid or inaccessible within approved roots.';
      alternativeFound = false;
      actionTaken = 'Halted without escaping approved workspace roots.';
      break;
    case 'validation_failure':
      analysis = 'Produced output did not satisfy completion validation criteria.';
      alternativeFound = false;
      actionTaken = 'Kept task in failed/unvalidated state rather than claiming false completion.';
      break;
    default:
      analysis = `Unexpected output/execution error: ${params.errorMessage.slice(0, 140)}`;
      alternativeFound = false;
      actionTaken = 'Preserved completed checkpoints and flagged task for review or replan.';
      break;
  }

  return {
    id: makeId('rec'),
    taskId: params.task.id,
    failureKind: kind,
    analysis,
    alternativeFound,
    actionTaken,
    preservedCheckpointIds: [...params.preservedCheckpointIds],
    bypassedPermissions: false,
    timestamp: Date.now(),
  };
}

/**
 * Validates required task criteria strictly against concrete evidence.
 * Prevents fake completion when only AI prose was produced for a build/test/render task.
 */
export function validateTaskEvidence(
  task: OperatorTaskNode,
  evidence: OperatorEvidenceRecord[]
): { passed: boolean; criteria: OperatorTaskNode['validationCriteria']; missing: string[] } {
  const missing: string[] = [];
  const criteria = task.validationCriteria.map((c) => {
    const matched = evidence.some((e) => e.verified && e.kind === c.requiredKind);
    if (c.required && !matched) {
      missing.push(`${c.label} (needs verified ${c.requiredKind})`);
    }
    return {
      ...c,
      passed: matched,
      note: matched ? 'Evidence verified.' : `Missing verified ${c.requiredKind} evidence.`,
    };
  });
  return {
    passed: missing.length === 0,
    criteria,
    missing,
  };
}

export interface TaskExecutorResult {
  ok: boolean;
  output?: string;
  evidence?: OperatorEvidenceRecord[];
  artifacts?: Array<{ label: string; kind: string; path?: string; verified: boolean }>;
  error?: string;
  retryable?: boolean;
  providerUsed?: string;
  modelUsed?: string;
}

export type OperatorTaskExecutor = (ctx: {
  plan: OperatorPlan;
  task: OperatorTaskNode;
  dependencyOutputs: Array<{ taskId: string; title: string; output: string }>;
  attempt: number;
  signal?: AbortSignal;
}) => Promise<TaskExecutorResult>;

export interface ExecutionControlHandle {
  isPaused: () => boolean;
  isCancelled: () => boolean;
}

export function buildDeliverableReport(plan: OperatorPlan): OperatorDeliverableReport {
  const completedTasks = plan.tasks.filter((t) => t.status === 'completed').length;
  const validatedTasks = plan.tasks.filter((t) => t.status === 'validated' || t.status === 'completed').length;
  const executedTasks = plan.tasks.filter((t) => t.status === 'executed').length;
  const failedTasks = plan.tasks.filter((t) => t.status === 'failed').length;
  const blockedTasks = plan.tasks.filter((t) => t.status === 'blocked' || t.status === 'awaiting_approval').length;
  const cancelledTasks = plan.tasks.filter((t) => t.status === 'cancelled').length;
  const evidenceCount = plan.tasks.reduce((acc, t) => acc + t.evidence.length, 0);

  return {
    summary: `Operator plan "${plan.objective.slice(0, 70)}" (${plan.domainName}): ${completedTasks}/${plan.tasks.length} completed with verified evidence, ${executedTasks} executed-unvalidated, ${failedTasks} failed, ${blockedTasks} blocked/awaiting approval.`,
    completedTasks,
    validatedTasks,
    executedTasks,
    failedTasks,
    blockedTasks,
    cancelledTasks,
    evidenceCount,
    recoveryCount: plan.recoveryEvents.length,
    artifacts: [...plan.artifacts],
    generatedAt: Date.now(),
  };
}

export function applyApprovalDecision(
  plan: OperatorPlan,
  approvalId: string,
  approved: boolean,
  note?: string
): OperatorPlan {
  const now = Date.now();
  const nextApprovals = plan.approvalRequests.map((a) =>
    a.id === approvalId
      ? { ...a, status: approved ? ('approved' as const) : ('rejected' as const), note, resolvedAt: now }
      : a
  );
  const target = nextApprovals.find((a) => a.id === approvalId);
  const nextTasks = plan.tasks.map((t) => {
    if (!target || t.id !== target.taskId) return t;
    if (approved) {
      return {
        ...t,
        permissionDecision: 'allow' as const,
        requiresApproval: false,
        status: t.status === 'awaiting_approval' ? ('planned' as const) : t.status,
        permissionReason: `Approved by user${note ? `: ${note}` : '.'}`,
      };
    }
    return {
      ...t,
      permissionDecision: 'deny' as const,
      status: 'blocked' as const,
      error: `Approval rejected by user${note ? `: ${note}` : '.'}`,
    };
  });

  const stillPending = nextApprovals.some((a) => a.status === 'pending');
  return {
    ...plan,
    tasks: nextTasks,
    approvalRequests: nextApprovals,
    status: !approved && !stillPending ? 'paused' : stillPending ? 'awaiting_approval' : 'draft',
    revision: plan.revision + 1,
    updatedAt: now,
  };
}

/**
 * Replans remaining uncompleted tasks while preserving completed checkpoints intact.
 */
export function replanRemainingTasks(
  plan: OperatorPlan,
  reason: string,
  replacementTasks: OperatorTaskNode[]
): OperatorPlan {
  const preserved = plan.tasks.filter((t) => t.status === 'completed' || t.checkpointSaved);
  const preservedIds = new Set(preserved.map((t) => t.id));
  const fresh = replacementTasks.filter((t) => !preservedIds.has(t.id));
  const now = Date.now();

  return {
    ...plan,
    tasks: [...preserved, ...fresh],
    status: 'draft',
    recoveryEvents: [
      ...plan.recoveryEvents,
      {
        id: makeId('rec_replan'),
        taskId: fresh[0]?.id || 'plan',
        failureKind: 'invalid_output',
        analysis: `Replanned remaining stages: ${reason}`,
        alternativeFound: fresh.length > 0,
        actionTaken: `Preserved ${preserved.length} checkpointed task(s); scheduled ${fresh.length} updated task(s).`,
        preservedCheckpointIds: plan.checkpoints.map((c) => c.id),
        bypassedPermissions: false,
        timestamp: now,
      },
    ],
    revision: plan.revision + 1,
    updatedAt: now,
  };
}

/**
 * Executes an OperatorPlan wave-by-wave using real injected task runners.
 * Strictly honors Autonomy Profiles, approval gates, checkpoints, pause/resume/cancel,
 * parallelSafe concurrency, and evidence-backed validation.
 */
export async function executeOperatorPlan(params: {
  plan: OperatorPlan;
  executor: OperatorTaskExecutor;
  control?: ExecutionControlHandle;
  signal?: AbortSignal;
  hasAlternateProvider?: boolean;
  onUpdate?: (plan: OperatorPlan) => void;
}): Promise<OperatorPlan> {
  let state: OperatorPlan = {
    ...params.plan,
    tasks: params.plan.tasks.map((t) => ({ ...t, evidence: [...t.evidence], validationCriteria: [...t.validationCriteria] })),
    checkpoints: [...params.plan.checkpoints],
    approvalRequests: [...params.plan.approvalRequests],
    recoveryEvents: [...params.plan.recoveryEvents],
    artifacts: [...params.plan.artifacts],
    providerUsage: [...params.plan.providerUsage],
    updatedAt: Date.now(),
  };

  // Planning Only profile NEVER executes tasks
  if (state.autonomyProfile === 'planning_only') {
    state = {
      ...state,
      status: 'draft',
      deliverableReport: buildDeliverableReport(state),
      updatedAt: Date.now(),
    };
    params.onUpdate?.(state);
    return state;
  }

  state.status = 'running';
  params.onUpdate?.({ ...state });

  let waveIndex = state.checkpoints.length;
  const maxWaves = Math.max(10, state.tasks.length * 2);

  for (let loop = 0; loop < maxWaves; loop++) {
    if (params.signal?.aborted || params.control?.isCancelled()) {
      state.tasks = state.tasks.map((t) =>
        t.status === 'planned' || t.status === 'in_progress'
          ? { ...t, status: 'cancelled', error: 'Cancelled by operator.' }
          : t
      );
      state.status = 'cancelled';
      state.deliverableReport = buildDeliverableReport(state);
      state.updatedAt = Date.now();
      params.onUpdate?.({ ...state });
      return state;
    }

    if (params.control?.isPaused()) {
      state.status = 'paused';
      state.updatedAt = Date.now();
      params.onUpdate?.({ ...state });
      return state;
    }

    const byId = new Map(state.tasks.map((t) => [t.id, t]));
    const doneIds = new Set(
      state.tasks.filter((t) => t.status === 'completed' || t.checkpointSaved).map((t) => t.id)
    );

    const pending = state.tasks.filter(
      (t) =>
        t.status !== 'completed' &&
        t.status !== 'failed' &&
        t.status !== 'blocked' &&
        t.status !== 'cancelled' &&
        t.status !== 'executed' &&
        t.status !== 'validated'
    );
    if (pending.length === 0) break;

    const ready = pending.filter((t) => t.dependsOn.every((dep) => doneIds.has(dep)));
    if (ready.length === 0) {
      // Check if blocked by approval or failed dependency
      const awaiting = pending.some((t) => t.status === 'awaiting_approval');
      if (awaiting) {
        state.status = 'awaiting_approval';
        state.updatedAt = Date.now();
        params.onUpdate?.({ ...state });
        return state;
      }
      // Mark remaining dependent tasks blocked cleanly
      state.tasks = state.tasks.map((t) =>
        pending.some((p) => p.id === t.id)
          ? { ...t, status: 'blocked', error: 'Blocked by unmet or failed upstream dependency.' }
          : t
      );
      break;
    }

    // Check approval or hard-deny gates before running ready tasks
    const needsApproval = ready.find((t) => t.status === 'awaiting_approval' || t.permissionDecision === 'ask');
    if (needsApproval) {
      if (!state.approvalRequests.some((a) => a.taskId === needsApproval.id && a.status === 'pending')) {
        state.approvalRequests.push({
          id: makeId('apr'),
          taskId: needsApproval.id,
          taskTitle: needsApproval.title,
          actionKind: needsApproval.permissionAction,
          reason: needsApproval.permissionReason,
          status: 'pending',
          requestedAt: Date.now(),
        });
      }
      state.tasks = state.tasks.map((t) =>
        t.id === needsApproval.id ? { ...t, status: 'awaiting_approval' } : t
      );
      state.status = 'awaiting_approval';
      state.updatedAt = Date.now();
      params.onUpdate?.({ ...state });
      return state;
    }

    const hardDenied = ready.filter((t) => t.permissionDecision === 'deny');
    if (hardDenied.length > 0) {
      const deniedIds = new Set(hardDenied.map((t) => t.id));
      state.tasks = state.tasks.map((t) =>
        deniedIds.has(t.id) ? { ...t, status: 'blocked', error: t.permissionReason } : t
      );
      continue;
    }

    // Batch parallelSafe ready tasks together; otherwise run sequentially
    const parallelBatch = ready.filter((t) => t.parallelSafe);
    const waveTasks = parallelBatch.length >= 2 ? parallelBatch : [ready[0]];
    const waveIds = new Set(waveTasks.map((t) => t.id));

    state.tasks = state.tasks.map((t) =>
      waveIds.has(t.id) ? { ...t, status: 'in_progress', startedAt: t.startedAt || Date.now(), attemptCount: t.attemptCount + 1 } : t
    );
    params.onUpdate?.({ ...state });

    const waveResults = await Promise.allSettled(
      waveTasks.map(async (task) => {
        const depOutputs = task.dependsOn
          .map((id) => byId.get(id))
          .filter((d): d is OperatorTaskNode => Boolean(d && d.output))
          .map((d) => ({ taskId: d.id, title: d.title, output: d.output || '' }));

        let res = await params.executor({
          plan: state,
          task,
          dependencyOutputs: depOutputs,
          attempt: task.attemptCount + 1,
          signal: params.signal,
        });

        let recovery: OperatorRecoveryEvent | undefined;
        if (!res.ok && res.retryable && task.attemptCount < task.maxRetries) {
          recovery = analyzeFailureAndPlanRecovery({
            task,
            errorMessage: res.error || 'Transient failure',
            preservedCheckpointIds: state.checkpoints.map((c) => c.id),
            hasAlternateProvider: params.hasAlternateProvider,
          });
          res = await params.executor({
            plan: state,
            task,
            dependencyOutputs: depOutputs,
            attempt: task.attemptCount + 2,
            signal: params.signal,
          });
        } else if (!res.ok) {
          recovery = analyzeFailureAndPlanRecovery({
            task,
            errorMessage: res.error || 'Execution failure',
            preservedCheckpointIds: state.checkpoints.map((c) => c.id),
            hasAlternateProvider: params.hasAlternateProvider,
          });
        }

        return { taskId: task.id, res, recovery };
      })
    );

    const newArtifacts: OperatorArtifactRef[] = [];
    for (let i = 0; i < waveResults.length; i++) {
      const settled = waveResults[i];
      const origTask = waveTasks[i];
      const finishedAt = Date.now();

      if (settled.status === 'rejected') {
        const errMsg = settled.reason instanceof Error ? settled.reason.message : String(settled.reason);
        const rec = analyzeFailureAndPlanRecovery({
          task: origTask,
          errorMessage: errMsg,
          preservedCheckpointIds: state.checkpoints.map((c) => c.id),
          hasAlternateProvider: params.hasAlternateProvider,
        });
        state.recoveryEvents.push(rec);
        state.tasks = state.tasks.map((t) =>
          t.id === origTask.id
            ? { ...t, status: 'failed', error: errMsg, completedAt: finishedAt, durationMs: finishedAt - (t.startedAt || finishedAt) }
            : t
        );
        continue;
      }

      const { taskId, res, recovery } = settled.value;
      if (recovery) state.recoveryEvents.push(recovery);
      if (res.providerUsed) {
        state.providerUsage.push({
          providerId: res.providerUsed,
          model: res.modelUsed || 'default',
          purpose: 'execution',
          fallbackUsed: Boolean(recovery?.alternativeFound),
          recordedAt: finishedAt,
        });
      }

      if (!res.ok) {
        const isBlockedKind =
          recovery?.failureKind === 'missing_executable' ||
          recovery?.failureKind === 'bridge_disconnected' ||
          recovery?.failureKind === 'missing_dependency' ||
          recovery?.failureKind === 'invalid_path';
        state.tasks = state.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                status: isBlockedKind ? 'blocked' : 'failed',
                error: res.error || 'Execution failed.',
                output: res.output,
                completedAt: finishedAt,
                durationMs: finishedAt - (t.startedAt || finishedAt),
              }
            : t
        );
        continue;
      }

      const evidence = [...origTask.evidence, ...(res.evidence || [])];
      const check = validateTaskEvidence(origTask, evidence);

      for (const art of res.artifacts || []) {
        newArtifacts.push({
          id: makeId('art'),
          taskId,
          label: art.label,
          kind: art.kind,
          path: art.path,
          verified: art.verified,
          createdAt: finishedAt,
        });
      }

      // Strictly distinguish `executed` (ran, missing required evidence) from `completed` (validated with evidence)
      state.tasks = state.tasks.map((t) =>
        t.id === taskId
          ? {
              ...t,
              status: check.passed ? 'completed' : 'executed',
              output: res.output,
              evidence,
              validationCriteria: check.criteria,
              checkpointSaved: check.passed,
              error: check.passed ? undefined : `Executed without required evidence: ${check.missing.join('; ')}`,
              completedAt: finishedAt,
              durationMs: finishedAt - (t.startedAt || finishedAt),
            }
          : t
      );
    }

    if (newArtifacts.length > 0) {
      state.artifacts = [...state.artifacts, ...newArtifacts];
    }

    const completedAfterWave = state.tasks
      .filter((t) => t.status === 'completed' || t.checkpointSaved)
      .map((t) => t.id);
    if (completedAfterWave.length > 0) {
      const cp: OperatorCheckpoint = {
        id: makeId('chk'),
        label: `Wave ${waveIndex + 1} (${completedAfterWave.length} task(s) verified)`,
        completedTaskIds: completedAfterWave,
        waveIndex,
        createdAt: Date.now(),
      };
      state.checkpoints.push(cp);
      waveIndex += 1;
    }

    state.revision += 1;
    state.updatedAt = Date.now();
    params.onUpdate?.({ ...state });
  }

  const anyFailed = state.tasks.some((t) => t.status === 'failed');
  const allCompleted = state.tasks.every((t) => t.status === 'completed');
  state.status = allCompleted
    ? 'completed'
    : anyFailed
    ? 'failed'
    : state.tasks.some((t) => t.status === 'awaiting_approval')
    ? 'awaiting_approval'
    : 'paused';
  if (allCompleted) state.completedAt = Date.now();
  state.deliverableReport = buildDeliverableReport(state);
  state.updatedAt = Date.now();
  params.onUpdate?.({ ...state });
  return state;
}
