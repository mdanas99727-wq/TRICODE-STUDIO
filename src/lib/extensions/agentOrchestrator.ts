/**
 * Native Agent Execution Engine & Multi-Agent Orchestrator.
 *
 * Shared identically by BOTH Claude Code Terminal and Automatic CLI.
 * Guarantees:
 * - Real provider-connected execution via an injectable runner (wired to streamLLM in UI).
 * - Automatic skill routing using the central skillRouter before running an agent.
 * - Strict permission enforcement (never silently escalates imported agents to bypassPermissions).
 * - Sequential, conditional, and safe parallel execution for independent tasks only.
 * - Cancellation via AbortController, failure recovery, execution limits, and per-task records.
 * - Single-fire lifecycle hooks (SubagentStart / SubagentStop) with idempotency tracking.
 */

import type {
  AgentExecutionRecord,
  AgentRecord,
  ExecutionOrigin,
  HookEventName,
  PermissionMode,
  ProviderId,
  RuleRecord,
  SkillActivationMode,
  SkillRecord,
} from '../../shared/types.js';
import type { LocalBinaryStatus } from './dependencyResolver.js';
import { evaluateExtensionAction } from '../permissions.js';
import {
  appendAgentMemory,
  buildAgentSystemPrompt,
  isToolAllowedForAgent,
  resolveAgentByName,
  selectBestAgentForTask,
} from './agentEngine.js';
import { formatContextRulesPrompt, selectActiveRules } from './contextEngine.js';
import {
  buildSkillRouterPromptBlock,
  createSkillRouterCache,
  routeSkillsForTask,
  type SkillRouterCache,
} from './skillRouter.js';

export interface AgentProviderRequest {
  agent: AgentRecord;
  model: string;
  systemPrompt: string;
  prompt: string;
  signal?: AbortSignal;
  isToolPermitted: (toolName: string) => { allowed: boolean; reason?: string };
}

export interface AgentProviderResponse {
  output: string;
  toolsUsed?: string[];
  modelUsed?: string;
  error?: string;
  aborted?: boolean;
}

export type AgentProviderRunner = (req: AgentProviderRequest) => Promise<AgentProviderResponse>;

export type AgentHookEmitter = (params: {
  event: Extract<HookEventName, 'SubagentStart' | 'SubagentStop'>;
  agent: AgentRecord;
  origin: ExecutionOrigin;
  correlationId: string;
  payload: Record<string, unknown>;
}) => Promise<void> | void;

export interface RunAgentTaskParams {
  agent: AgentRecord;
  task: string;
  taskId?: string;
  parentTaskId?: string;
  stageIndex?: number;
  dependsOn?: string[];
  origin: ExecutionOrigin;
  parentModel: string;
  parentProviderId?: ProviderId;
  parentPermissionMode: PermissionMode;
  skills?: SkillRecord[];
  skillActivationMode?: SkillActivationMode;
  maxSkillsPerTask?: number;
  excludedSkillIds?: string[];
  binaryStatuses?: Record<string, LocalBinaryStatus>;
  connectedMcpServers?: string[];
  allowedMcpTools?: string[];
  disallowedMcpTools?: string[];
  skillBodies?: Record<string, string>;
  routerCache?: SkillRouterCache;
  rules?: RuleRecord[];
  activePaths?: string[];
  workspaceSummary?: string;
  dependencyOutputs?: Array<{ taskId: string; agentName: string; output: string }>;
  signal?: AbortSignal;
  runner: AgentProviderRunner;
  onHook?: AgentHookEmitter;
  onUpdate?: (record: AgentExecutionRecord) => void;
  saveMemorySummary?: boolean;
}

export interface OrchestrationTaskNode {
  id: string;
  description: string;
  prompt?: string;
  agentName?: string;
  dependsOn?: string[];
  parallelSafe?: boolean;
  /** Optional predicate evaluated once dependencies complete. Return false to skip safely. */
  condition?: (completed: Map<string, AgentExecutionRecord>) => boolean;
}

export interface OrchestratePlanParams {
  tasks: OrchestrationTaskNode[];
  agents: AgentRecord[];
  origin: ExecutionOrigin;
  parentModel: string;
  parentProviderId?: ProviderId;
  parentPermissionMode: PermissionMode;
  skills?: SkillRecord[];
  skillActivationMode?: SkillActivationMode;
  maxSkillsPerTask?: number;
  excludedSkillIds?: string[];
  binaryStatuses?: Record<string, LocalBinaryStatus>;
  connectedMcpServers?: string[];
  skillBodies?: Record<string, string>;
  routerCache?: SkillRouterCache;
  rules?: RuleRecord[];
  activePaths?: string[];
  workspaceSummary?: string;
  maxTasks?: number;
  maxConcurrency?: number;
  signal?: AbortSignal;
  runner: AgentProviderRunner;
  onHook?: AgentHookEmitter;
  onTaskUpdate?: (record: AgentExecutionRecord) => void;
  /** Optional recovery strategy when a task fails. Defaults to failing downstream dependents cleanly. */
  continueOnError?: boolean;
}

export interface OrchestrationPlanResult {
  origin: ExecutionOrigin;
  records: AgentExecutionRecord[];
  waves: string[][];
  completedCount: number;
  failedCount: number;
  skippedCount: number;
  cancelledCount: number;
  totalDurationMs: number;
  aborted: boolean;
}

/**
 * Resolves the effective permission mode for an agent without EVER silently escalating
 * privileges to `bypassPermissions` from an imported agent definition.
 */
export function resolveEffectiveAgentPermission(
  parentMode: PermissionMode,
  agentMode?: PermissionMode
): PermissionMode {
  if (!agentMode || agentMode === 'bypassPermissions') {
    return parentMode;
  }
  return agentMode;
}

/**
 * Runs a single real agent task through the unified permission, skill-routing,
 * rules, isolated memory, cancellation, and single-fire hook pipeline.
 */
export async function runAgentTask(params: RunAgentTaskParams): Promise<AgentExecutionRecord> {
  const {
    agent,
    task,
    origin,
    parentModel,
    parentProviderId,
    parentPermissionMode,
    runner,
    onHook,
    onUpdate,
    signal,
  } = params;

  const startedAt = Date.now();
  const taskId = params.taskId || `task_${startedAt}_${Math.random().toString(36).slice(2, 6)}`;
  const effectivePermissionMode = resolveEffectiveAgentPermission(parentPermissionMode, agent.permissionMode);
  const resolvedModel = agent.model && agent.model !== 'inherit' ? agent.model : parentModel;

  const baseRecord: AgentExecutionRecord = {
    id: `agrun_${startedAt}_${Math.random().toString(36).slice(2, 7)}`,
    taskId,
    parentTaskId: params.parentTaskId,
    agentId: agent.id,
    agentName: agent.name,
    task,
    origin,
    model: resolvedModel,
    providerId: parentProviderId,
    allowedTools: agent.tools,
    disallowedTools: agent.disallowedTools,
    permissionMode: effectivePermissionMode,
    status: 'running',
    stageIndex: params.stageIndex,
    dependsOn: params.dependsOn,
    activatedSkills: [],
    toolsUsed: [],
    startedAt,
    toolCallsCount: 0,
  };

  if (signal?.aborted) {
    const cancelled: AgentExecutionRecord = {
      ...baseRecord,
      status: 'cancelled',
      completedAt: Date.now(),
      durationMs: Date.now() - startedAt,
      error: 'Cancelled before agent started.',
    };
    onUpdate?.(cancelled);
    return cancelled;
  }

  if (!agent.enabled) {
    const denied: AgentExecutionRecord = {
      ...baseRecord,
      status: 'denied',
      completedAt: Date.now(),
      durationMs: Date.now() - startedAt,
      error: `Agent "${agent.name}" is disabled.`,
    };
    onUpdate?.(denied);
    return denied;
  }

  const safetyCheck = evaluateExtensionAction({
    subsystem: 'agent',
    actionName: agent.name,
    mode: effectivePermissionMode,
    enabled: agent.enabled,
  });
  if (safetyCheck.decision === 'deny') {
    const denied: AgentExecutionRecord = {
      ...baseRecord,
      status: 'denied',
      completedAt: Date.now(),
      durationMs: Date.now() - startedAt,
      error: safetyCheck.reason || `Agent "${agent.name}" denied by permission policy.`,
    };
    onUpdate?.(denied);
    return denied;
  }

  // Automatically route relevant skills using the central shared skillRouter
  let routedSkillsPrompt = '';
  const activatedSkills: string[] = [];
  const skills = params.skills || [];
  const mode = params.skillActivationMode || 'automatic';
  if (skills.length > 0 && mode !== 'disabled') {
    const hintPrompt = [task, ...(agent.skills || [])].join(' ');
    const routed = routeSkillsForTask({
      prompt: hintPrompt,
      skills,
      mode,
      maxSkills: params.maxSkillsPerTask ?? 3,
      excludedSkillIds: params.excludedSkillIds || [],
      binaryStatuses: params.binaryStatuses,
      connectedMcpServers: params.connectedMcpServers,
      cache: params.routerCache || createSkillRouterCache(),
      allowExplicitMention: true,
    });
    if (routed.selected.length > 0) {
      for (const s of routed.selected) activatedSkills.push(s.skill.name);
      routedSkillsPrompt = buildSkillRouterPromptBlock(routed, params.skillBodies || {});
    }
  }

  // Select applicable project rules & CLAUDE.md
  let rulesPrompt = '';
  if (params.rules && params.rules.length > 0) {
    const selectedRules = selectActiveRules(params.rules, params.activePaths || [], 12000);
    rulesPrompt = formatContextRulesPrompt(selectedRules.selected);
  }

  const systemPrompt = buildAgentSystemPrompt({
    agent,
    effectivePermissionMode,
    rulesPrompt,
    routedSkillsPrompt,
    workspaceSummary: params.workspaceSummary,
    dependencyOutputs: params.dependencyOutputs,
  });

  baseRecord.activatedSkills = activatedSkills;
  onUpdate?.({ ...baseRecord });

  // Single-fire SubagentStart hook
  await onHook?.({
    event: 'SubagentStart',
    agent,
    origin,
    correlationId: baseRecord.id,
    payload: { task_id: taskId, agent_name: agent.name, model: resolvedModel, origin },
  });

  let finalRecord: AgentExecutionRecord;
  try {
    const res = await runner({
      agent,
      model: resolvedModel,
      systemPrompt,
      prompt: task,
      signal,
      isToolPermitted: (toolName) => {
        if (toolName.startsWith('mcp__')) {
          if (params.disallowedMcpTools?.some((d) => d === toolName || d === '*')) {
            return { allowed: false, reason: `MCP tool "${toolName}" is disallowed for agent "${agent.name}".` };
          }
          if (params.allowedMcpTools && params.allowedMcpTools.length > 0 && !params.allowedMcpTools.some((a) => a === toolName || a === '*')) {
            return { allowed: false, reason: `MCP tool "${toolName}" is outside agent "${agent.name}"'s allowedMcpTools scope.` };
          }
        }
        return isToolAllowedForAgent(agent, toolName);
      },
    });
    const completedAt = Date.now();
    const toolsUsed = Array.from(new Set(res.toolsUsed || []));
    if (signal?.aborted || res.aborted) {
      finalRecord = {
        ...baseRecord,
        status: 'cancelled',
        model: res.modelUsed || resolvedModel,
        toolsUsed,
        toolCallsCount: toolsUsed.length,
        output: res.output || undefined,
        error: 'Cancelled during execution.',
        completedAt,
        durationMs: completedAt - startedAt,
      };
    } else if (res.error) {
      finalRecord = {
        ...baseRecord,
        status: 'error',
        model: res.modelUsed || resolvedModel,
        toolsUsed,
        toolCallsCount: toolsUsed.length,
        output: res.output || undefined,
        error: res.error,
        completedAt,
        durationMs: completedAt - startedAt,
      };
    } else {
      if (params.saveMemorySummary && res.output.trim()) {
        appendAgentMemory(agent.id, `${task.slice(0, 100)} → ${res.output.trim().slice(0, 220)}`);
      }
      finalRecord = {
        ...baseRecord,
        status: 'completed',
        model: res.modelUsed || resolvedModel,
        toolsUsed,
        toolCallsCount: toolsUsed.length,
        output: res.output,
        completedAt,
        durationMs: completedAt - startedAt,
      };
    }
  } catch (err) {
    const completedAt = Date.now();
    const isAbort =
      Boolean(signal?.aborted) ||
      (err instanceof Error && (err.name === 'AbortError' || /aborted|cancelled/i.test(err.message)));
    finalRecord = {
      ...baseRecord,
      status: isAbort ? 'cancelled' : 'error',
      error: isAbort ? 'Cancelled during execution.' : err instanceof Error ? err.message : String(err),
      completedAt,
      durationMs: completedAt - startedAt,
    };
  }

  // Single-fire SubagentStop hook
  await onHook?.({
    event: 'SubagentStop',
    agent,
    origin,
    correlationId: baseRecord.id,
    payload: {
      task_id: taskId,
      agent_name: agent.name,
      status: finalRecord.status,
      duration_ms: finalRecord.durationMs,
      origin,
    },
  });

  onUpdate?.(finalRecord);
  return finalRecord;
}

/**
 * Multi-agent orchestrator supporting sequential, conditional, and safe parallel execution
 * for independent tasks using dependency resolution, AbortController cancellation,
 * failure isolation, and hard execution limits.
 */
export async function orchestrateAgentPlan(
  params: OrchestratePlanParams
): Promise<OrchestrationPlanResult> {
  const startedAt = Date.now();
  const maxTasks = Math.max(1, Math.min(params.maxTasks ?? 12, 32));
  const maxConcurrency = Math.max(1, Math.min(params.maxConcurrency ?? 2, 4));
  const limitedTasks = params.tasks.slice(0, maxTasks);

  const completedMap = new Map<string, AgentExecutionRecord>();
  const pending = new Set(limitedTasks.map((t) => t.id));
  const taskById = new Map(limitedTasks.map((t) => [t.id, t]));
  const records: AgentExecutionRecord[] = [];
  const waves: string[][] = [];
  let stageIndex = 0;

  while (pending.size > 0) {
    if (params.signal?.aborted) {
      for (const remId of pending) {
        const node = taskById.get(remId)!;
        const rec: AgentExecutionRecord = {
          id: `agrun_cancel_${Date.now()}_${remId}`,
          taskId: node.id,
          agentId: 'cancelled',
          agentName: node.agentName || 'unassigned',
          task: node.description,
          origin: params.origin,
          model: params.parentModel,
          providerId: params.parentProviderId,
          permissionMode: params.parentPermissionMode,
          status: 'cancelled',
          stageIndex,
          dependsOn: node.dependsOn,
          startedAt: Date.now(),
          completedAt: Date.now(),
          durationMs: 0,
          error: 'Orchestration cancelled.',
          toolCallsCount: 0,
        };
        records.push(rec);
        params.onTaskUpdate?.(rec);
      }
      pending.clear();
      break;
    }

    // Find nodes whose declared dependencies (within limitedTasks) have all resolved
    const ready: OrchestrationTaskNode[] = [];
    for (const id of pending) {
      const node = taskById.get(id)!;
      const deps = (node.dependsOn || []).filter((d) => taskById.has(d));
      if (deps.every((d) => completedMap.has(d))) {
        ready.push(node);
      }
    }

    if (ready.length === 0) {
      // Cycle or unresolvable dependency — fail remaining nodes explicitly rather than hanging
      for (const remId of pending) {
        const node = taskById.get(remId)!;
        const rec: AgentExecutionRecord = {
          id: `agrun_skip_${Date.now()}_${remId}`,
          taskId: node.id,
          agentId: 'unresolved',
          agentName: node.agentName || 'unassigned',
          task: node.description,
          origin: params.origin,
          model: params.parentModel,
          providerId: params.parentProviderId,
          permissionMode: params.parentPermissionMode,
          status: 'skipped',
          stageIndex,
          dependsOn: node.dependsOn,
          startedAt: Date.now(),
          completedAt: Date.now(),
          durationMs: 0,
          error: 'Skipped due to cyclic or unresolved dependency.',
          toolCallsCount: 0,
        };
        records.push(rec);
        completedMap.set(node.id, rec);
        params.onTaskUpdate?.(rec);
      }
      pending.clear();
      break;
    }

    // Decide whether this wave runs safely in parallel or strictly sequentially
    const parallelEligible = ready.filter((n) => n.parallelSafe);
    const waveNodes =
      parallelEligible.length >= 2
        ? parallelEligible.slice(0, maxConcurrency)
        : [ready[0]];

    waves.push(waveNodes.map((n) => n.id));
    for (const n of waveNodes) pending.delete(n.id);

    const runOne = async (node: OrchestrationTaskNode): Promise<AgentExecutionRecord> => {
      const deps = (node.dependsOn || []).filter((d) => taskById.has(d));
      const failedDep = deps.find((d) => {
        const st = completedMap.get(d)?.status;
        return st === 'error' || st === 'denied' || st === 'cancelled' || st === 'skipped';
      });
      if (failedDep && !params.continueOnError) {
        const skipped: AgentExecutionRecord = {
          id: `agrun_skip_${Date.now()}_${node.id}`,
          taskId: node.id,
          agentId: 'skipped',
          agentName: node.agentName || 'unassigned',
          task: node.description,
          origin: params.origin,
          model: params.parentModel,
          providerId: params.parentProviderId,
          permissionMode: params.parentPermissionMode,
          status: 'skipped',
          stageIndex,
          dependsOn: deps,
          startedAt: Date.now(),
          completedAt: Date.now(),
          durationMs: 0,
          error: `Skipped because dependency "${failedDep}" did not complete successfully.`,
          toolCallsCount: 0,
        };
        params.onTaskUpdate?.(skipped);
        return skipped;
      }

      if (node.condition && !node.condition(completedMap)) {
        const skipped: AgentExecutionRecord = {
          id: `agrun_cond_${Date.now()}_${node.id}`,
          taskId: node.id,
          agentId: 'conditional',
          agentName: node.agentName || 'unassigned',
          task: node.description,
          origin: params.origin,
          model: params.parentModel,
          providerId: params.parentProviderId,
          permissionMode: params.parentPermissionMode,
          status: 'skipped',
          stageIndex,
          dependsOn: deps,
          startedAt: Date.now(),
          completedAt: Date.now(),
          durationMs: 0,
          error: 'Skipped because condition evaluated to false.',
          toolCallsCount: 0,
        };
        params.onTaskUpdate?.(skipped);
        return skipped;
      }

      const resolvedAgent =
        (node.agentName ? resolveAgentByName(params.agents, node.agentName) : undefined) ||
        selectBestAgentForTask(params.agents, node.prompt || node.description);

      if (!resolvedAgent) {
        const denied: AgentExecutionRecord = {
          id: `agrun_noagent_${Date.now()}_${node.id}`,
          taskId: node.id,
          agentId: 'missing',
          agentName: node.agentName || 'none',
          task: node.description,
          origin: params.origin,
          model: params.parentModel,
          providerId: params.parentProviderId,
          permissionMode: params.parentPermissionMode,
          status: 'denied',
          stageIndex,
          dependsOn: deps,
          startedAt: Date.now(),
          completedAt: Date.now(),
          durationMs: 0,
          error: node.agentName
            ? `Agent "${node.agentName}" not found or disabled.`
            : 'No enabled agents available in the shared registry.',
          toolCallsCount: 0,
        };
        params.onTaskUpdate?.(denied);
        return denied;
      }

      const depOutputs = deps
        .map((d) => completedMap.get(d))
        .filter((r): r is AgentExecutionRecord => Boolean(r && r.status === 'completed' && r.output))
        .map((r) => ({ taskId: r.taskId || r.id, agentName: r.agentName, output: r.output || '' }));

      return runAgentTask({
        agent: resolvedAgent,
        task: node.prompt || node.description,
        taskId: node.id,
        stageIndex,
        dependsOn: deps,
        origin: params.origin,
        parentModel: params.parentModel,
        parentProviderId: params.parentProviderId,
        parentPermissionMode: params.parentPermissionMode,
        skills: params.skills,
        skillActivationMode: params.skillActivationMode,
        maxSkillsPerTask: params.maxSkillsPerTask,
        excludedSkillIds: params.excludedSkillIds,
        binaryStatuses: params.binaryStatuses,
        connectedMcpServers: params.connectedMcpServers,
        skillBodies: params.skillBodies,
        routerCache: params.routerCache,
        rules: params.rules,
        activePaths: params.activePaths,
        workspaceSummary: params.workspaceSummary,
        dependencyOutputs: depOutputs,
        signal: params.signal,
        runner: params.runner,
        onHook: params.onHook,
        onUpdate: params.onTaskUpdate,
      });
    };

    const settled = await Promise.allSettled(waveNodes.map((n) => runOne(n)));
    for (let i = 0; i < settled.length; i++) {
      const s = settled[i];
      const node = waveNodes[i];
      if (s.status === 'fulfilled') {
        completedMap.set(node.id, s.value);
        records.push(s.value);
      } else {
        const errRec: AgentExecutionRecord = {
          id: `agrun_err_${Date.now()}_${node.id}`,
          taskId: node.id,
          agentId: 'error',
          agentName: node.agentName || 'unassigned',
          task: node.description,
          origin: params.origin,
          model: params.parentModel,
          providerId: params.parentProviderId,
          permissionMode: params.parentPermissionMode,
          status: 'error',
          stageIndex,
          dependsOn: node.dependsOn,
          startedAt: Date.now(),
          completedAt: Date.now(),
          durationMs: 0,
          error: s.reason instanceof Error ? s.reason.message : String(s.reason),
          toolCallsCount: 0,
        };
        completedMap.set(node.id, errRec);
        records.push(errRec);
        params.onTaskUpdate?.(errRec);
      }
    }
    stageIndex++;
  }

  return {
    origin: params.origin,
    records,
    waves,
    completedCount: records.filter((r) => r.status === 'completed').length,
    failedCount: records.filter((r) => r.status === 'error' || r.status === 'denied').length,
    skippedCount: records.filter((r) => r.status === 'skipped').length,
    cancelledCount: records.filter((r) => r.status === 'cancelled').length,
    totalDurationMs: Date.now() - startedAt,
    aborted: Boolean(params.signal?.aborted),
  };
}
