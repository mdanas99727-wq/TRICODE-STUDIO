/**
 * Phase 14 — Live Mission Control Dashboard (Universal AI Operator).
 *
 * Mounted inside Automatic CLI (`Orchestrator | Mission Control | Pipelines`) and
 * backed by the ONE shared `unifiedRuntime` so Claude Code Terminal and Automatic CLI
 * share identical objectives, task plans, specialist agents, approvals, checkpoints,
 * capability routing, and Final Verification Registry.
 */

import React, { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileCheck2,
  Layers,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Workflow,
  Wrench,
  XCircle,
} from 'lucide-react';
import type {
  BridgeConfig,
  ProviderConfig,
  ProviderStatus,
} from '../shared/types';
import {
  resolveOperatorApprovalInRuntime,
  setOperatorAutonomyProfileInRuntime,
  updateBrainConfigInRuntime,
  upsertOperatorPlanInRuntime,
  setActiveOperatorPlanInRuntime,
  type UnifiedRuntimeSnapshot,
} from '../lib/extensions/unifiedRuntime';
import { resolveBrainProfile } from '../lib/brain';
import { streamLLM } from '../lib/llmClient';
import {
  AUTONOMY_PROFILES,
  buildOperatorPlan,
  executeOperatorPlan,
  replanRemainingTasks,
  type AiJsonResponder,
  type OperatorAutonomyProfile,
  type OperatorEvidenceRecord,
  type OperatorPlan,
  type OperatorTaskStatus,
  type ProviderCandidateInfo,
} from '../lib/operator/index';
import { getDomainPackById } from '../lib/projects/domainPacks';
import { getPipelineTemplateById } from '../lib/pipeline/templates';

interface MissionControlViewProps {
  unifiedSnap: UnifiedRuntimeSnapshot;
  providers: ProviderConfig[];
  statuses: Record<string, ProviderStatus>;
  bridge: BridgeConfig;
  initialObjective?: string;
  onLaunchPipelineTemplate?: (templateId: string) => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const STATUS_BADGE: Record<OperatorTaskStatus, { label: string; cls: string }> = {
  planned: { label: 'planned', cls: 'border-zinc-700 bg-zinc-800/70 text-zinc-300' },
  awaiting_approval: { label: 'approval', cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200' },
  in_progress: { label: 'in progress', cls: 'border-sky-500/40 bg-sky-500/15 text-sky-200' },
  executed: { label: 'executed', cls: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200' },
  validated: { label: 'validated', cls: 'border-teal-500/40 bg-teal-500/15 text-teal-200' },
  completed: { label: 'completed', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200' },
  failed: { label: 'failed', cls: 'border-red-500/40 bg-red-500/15 text-red-200' },
  blocked: { label: 'blocked', cls: 'border-orange-500/40 bg-orange-500/15 text-orange-200' },
  cancelled: { label: 'cancelled', cls: 'border-zinc-700 bg-zinc-900 text-zinc-500' },
};

const EXAMPLE_OBJECTIVES = [
  'Build a responsive portfolio website',
  'Create a brand identity and design system',
  'Research local-first sync architectures',
  'Analyze quarterly sales CSV dataset',
  'Prepare a video for publication',
  'Continue production of the next LTON episode',
];

export const MissionControlView: React.FC<MissionControlViewProps> = ({
  unifiedSnap,
  providers,
  statuses,
  bridge,
  initialObjective = '',
  onLaunchPipelineTemplate,
  onToast,
}) => {
  const [objective, setObjective] = useState(initialObjective);
  const [planning, setPlanning] = useState(false);
  const [running, setRunning] = useState(false);
  const [inspectTaskId, setInspectTaskId] = useState<string | null>(null);
  const [registryOpen, setRegistryOpen] = useState(false);

  const pausedRef = useRef(false);
  const cancelledRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const activePlan: OperatorPlan | undefined = useMemo(
    () =>
      unifiedSnap.operatorPlans.find((p) => p.id === unifiedSnap.activeOperatorPlanId) ||
      unifiedSnap.operatorPlans[0],
    [unifiedSnap.operatorPlans, unifiedSnap.activeOperatorPlanId]
  );

  const activeProject = useMemo(
    () =>
      unifiedSnap.universalProjects.find(
        (p) => !p.deletedAt && p.id === unifiedSnap.activeUniversalProjectId
      ) || unifiedSnap.universalProjects.find((p) => !p.deletedAt),
    [unifiedSnap.universalProjects, unifiedSnap.activeUniversalProjectId]
  );

  const providerCandidates: ProviderCandidateInfo[] = useMemo(() => {
    return providers.map((p) => {
      const st = statuses[p.id];
      const hasKeyOrLocal =
        Boolean(st?.configured) ||
        Boolean(p.apiKey && p.apiKey.trim()) ||
        (p.id === 'ollama' && bridge.connected) ||
        (p.id === 'freellmapi' && bridge.connected) ||
        p.id === 'router';
      const connected = Boolean(st?.configured && st?.healthy !== false);
      return {
        providerId: p.id,
        model: p.defaultModel || 'auto',
        configured: hasKeyOrLocal && p.enabled !== false,
        connected: Boolean(connected && p.enabled !== false),
        contextLimit: p.id === 'gemini' ? 1_000_000 : p.id === 'claude' ? 200_000 : 128_000,
        capabilities:
          p.id === 'claude' || p.id === 'gemini'
            ? ['planning', 'coding', 'reasoning', 'analysis']
            : ['planning', 'coding', 'analysis'],
      };
    });
  }, [providers, statuses, bridge.connected]);

  const buildAiResponder = (): AiJsonResponder | undefined => {
    const confirmed = providerCandidates.find((c) => c.configured && c.connected);
    if (!confirmed) return undefined;
    const providerCfg = providers.find((p) => p.id === confirmed.providerId);
    if (!providerCfg) return undefined;
    return async ({ model, systemPrompt, prompt }) => {
      let text = '';
      let streamErr: string | undefined;
      await streamLLM(
        providerCfg,
        {
          model: model || providerCfg.defaultModel,
          systemInstruction: systemPrompt,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.2,
          maxTokens: 1200,
        },
        {
          onEvent: (ev) => {
            if (ev.type === 'text') text += ev.delta;
            if (ev.type === 'error') streamErr = ev.message;
          },
          signal: abortRef.current?.signal,
        },
        { bridge, allProviders: providers }
      );
      if (streamErr) throw new Error(streamErr);
      return text;
    };
  };

  const handlePlan = async () => {
    const clean = objective.trim();
    if (!clean) {
      onToast('Enter an objective first.', 'info');
      return;
    }
    setPlanning(true);
    try {
      const memHints = unifiedSnap.memoryEntries
        .filter((m) => !m.deletedAt && (!activeProject || !m.workspaceId || m.workspaceId === activeProject.id))
        .slice(0, 5)
        .map((m) => `${m.title}: ${m.content.slice(0, 120)}`);

      const plan = await buildOperatorPlan({
        objective: clean,
        autonomyProfile: unifiedSnap.operatorAutonomyProfile,
        origin: 'auto-cli',
        projects: unifiedSnap.universalProjects,
        activeProjectId: activeProject?.id,
        customDomainPacks: unifiedSnap.customDomainPacks,
        skills: unifiedSnap.skills,
        agents: unifiedSnap.agents,
        commands: unifiedSnap.commands,
        mcpServers: unifiedSnap.mcpServers,
        plugins: unifiedSnap.plugins,
        localTools: unifiedSnap.localTools,
        bridgeConnected: unifiedSnap.localDevice.bridgeConnected,
        trustedWorkspaceRoot: unifiedSnap.deviceToolConfig.trustedWorkspaces.length > 0,
        providers: providerCandidates,
        skillActivationMode: unifiedSnap.skillActivationMode,
        maxSkillsPerTask: unifiedSnap.maxSkillsPerTask,
        excludedSkillIds: unifiedSnap.excludedSkillIds,
        projectMemoryHints: memHints,
        aiResponder: buildAiResponder(),
      });

      upsertOperatorPlanInRuntime(plan);
      setInspectTaskId(null);
      onToast(
        plan.understanding.mode === 'ai_provider'
          ? `Planned via ${plan.understanding.providerUsed} (${plan.tasks.length} tasks).`
          : `Planned with deterministic fallback (${plan.tasks.length} tasks).`,
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Planning failed.', 'error');
    } finally {
      setPlanning(false);
    }
  };

  const runPlan = async (planToRun: OperatorPlan) => {
    if (running) return;
    if (planToRun.autonomyProfile === 'planning_only') {
      onToast('Planning Only profile blocks execution. Switch to Confirm Actions or Trusted Workspace.', 'info');
      return;
    }
    pausedRef.current = false;
    cancelledRef.current = false;
    abortRef.current = new AbortController();
    setRunning(true);

    const responder = buildAiResponder();
    const hasAlt = providerCandidates.filter((c) => c.configured && c.connected).length > 1;

    try {
      const updated = await executeOperatorPlan({
        plan: planToRun,
        signal: abortRef.current.signal,
        control: {
          isPaused: () => pausedRef.current,
          isCancelled: () => cancelledRef.current,
        },
        hasAlternateProvider: hasAlt,
        onUpdate: (snap) => upsertOperatorPlanInRuntime(snap),
        executor: async ({ plan, task, dependencyOutputs }) => {
          // Real execution behavior: NEVER fabricate local tool/build/render completion!
          if (task.requiredTools.length > 0 && !unifiedSnap.localDevice.bridgeConnected) {
            return {
              ok: false,
              error: `Companion Bridge disconnected; required local tools (${task.requiredTools.join(', ')}) unavailable.`,
              retryable: false,
            };
          }
          if (task.linkedPipelineTemplateId && task.permissionAction === 'exec') {
            return {
              ok: false,
              error: `Run linked DAG pipeline "${task.linkedPipelineTemplateId}" via Pipelines tab (or connect Windows Companion Bridge) to produce verified execution evidence.`,
              retryable: false,
            };
          }

          const requiredKind = task.validationCriteria[0]?.requiredKind || 'ai_analysis';
          const needsRealArtifact =
            requiredKind === 'build_passed' ||
            requiredKind === 'tests_passed' ||
            requiredKind === 'blender_completed' ||
            requiredKind === 'ffprobe_verified' ||
            requiredKind === 'file_created' ||
            requiredKind === 'git_reviewed';

          if (responder && plan.capabilityRouting.selectedProvider) {
            try {
              const out = await responder({
                providerId: plan.capabilityRouting.selectedProvider.providerId,
                model: plan.capabilityRouting.selectedProvider.model,
                systemPrompt: `You are specialist agent "${task.agentName}" (${task.specialistRole}) working on "${plan.domainName}" project. Stay grounded, concise, and factual.`,
                prompt: JSON.stringify({
                  objective: plan.objective,
                  task: task.title,
                  description: task.description,
                  inputs: dependencyOutputs.map((d) => ({ title: d.title, excerpt: d.output.slice(0, 400) })),
                  outputs: task.outputs,
                }),
              });
              const evidence: OperatorEvidenceRecord[] = [
                {
                  id: `ev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  kind: 'ai_analysis',
                  label: `${task.specialistRole} output`,
                  detail: out.slice(0, 200),
                  verified: true,
                  timestamp: Date.now(),
                },
              ];
              return {
                ok: true,
                output: out,
                evidence,
                providerUsed: plan.capabilityRouting.selectedProvider.providerId,
                modelUsed: plan.capabilityRouting.selectedProvider.model,
              };
            } catch (err) {
              return {
                ok: false,
                error: err instanceof Error ? `AI provider error: ${err.message}` : 'AI provider failed.',
                retryable: true,
              };
            }
          }

          // Honest deterministic analysis for analysis/planning tasks; explicit unverified status for build/tool tasks
          if (!needsRealArtifact) {
            const summary = `[Deterministic fallback — no confirmed AI provider] Drafted structured ${task.specialistRole} notes for "${task.title}".`;
            return {
              ok: true,
              output: summary,
              evidence: [
                {
                  id: `ev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  kind: 'ai_analysis',
                  label: 'Deterministic plan analysis',
                  detail: summary,
                  verified: true,
                  timestamp: Date.now(),
                },
              ],
            };
          }

          return {
            ok: true,
            output: `Awaiting real tool/provider execution to supply verified ${requiredKind} evidence for "${task.title}".`,
            evidence: [],
          };
        },
      });
      upsertOperatorPlanInRuntime(updated);
      onToast(
        updated.status === 'completed'
          ? 'All tasks completed with verified evidence.'
          : updated.status === 'awaiting_approval'
          ? 'Paused awaiting user approval.'
          : updated.status === 'paused'
          ? 'Execution paused.'
          : updated.status === 'cancelled'
          ? 'Execution cancelled.'
          : 'Execution stopped with tasks awaiting evidence or blocked.',
        updated.status === 'completed' ? 'success' : 'info'
      );
    } finally {
      setRunning(false);
    }
  };

  const handleReplan = async () => {
    if (!activePlan) return;
    setPlanning(true);
    try {
      const fresh = await buildOperatorPlan({
        objective: activePlan.objective,
        autonomyProfile: unifiedSnap.operatorAutonomyProfile,
        origin: 'auto-cli',
        projects: unifiedSnap.universalProjects,
        activeProjectId: activePlan.projectId || activeProject?.id,
        customDomainPacks: unifiedSnap.customDomainPacks,
        skills: unifiedSnap.skills,
        agents: unifiedSnap.agents,
        commands: unifiedSnap.commands,
        mcpServers: unifiedSnap.mcpServers,
        plugins: unifiedSnap.plugins,
        localTools: unifiedSnap.localTools,
        bridgeConnected: unifiedSnap.localDevice.bridgeConnected,
        trustedWorkspaceRoot: unifiedSnap.deviceToolConfig.trustedWorkspaces.length > 0,
        providers: providerCandidates,
        aiResponder: buildAiResponder(),
      });
      const merged = replanRemainingTasks(activePlan, 'Operator requested replan', fresh.tasks);
      upsertOperatorPlanInRuntime(merged);
      onToast(`Replanned (rev ${merged.revision}); preserved completed checkpoints.`, 'success');
    } finally {
      setPlanning(false);
    }
  };

  const handleRetryFailed = () => {
    if (!activePlan) return;
    const resetTasks = activePlan.tasks.map((t) =>
      t.status === 'failed' || t.status === 'blocked' || t.status === 'cancelled'
        ? {
            ...t,
            status: t.permissionDecision === 'deny' ? ('blocked' as const) : ('planned' as const),
            error: undefined,
          }
        : t
    );
    const next: OperatorPlan = {
      ...activePlan,
      tasks: resetTasks,
      status: 'draft',
      revision: activePlan.revision + 1,
      updatedAt: Date.now(),
    };
    upsertOperatorPlanInRuntime(next);
    void runPlan(next);
  };

  const verifiedCount = activePlan
    ? activePlan.tasks.filter((t) => t.status === 'completed').length
    : 0;
  const totalCount = activePlan ? activePlan.tasks.length : 0;
  const progressPct = totalCount > 0 ? Math.round((verifiedCount / totalCount) * 100) : 0;
  const pendingApprovals = activePlan
    ? activePlan.approvalRequests.filter((a) => a.status === 'pending')
    : [];
  const inspectedTask = activePlan?.tasks.find((t) => t.id === inspectTaskId);
  const linkedPipelineMeta = activePlan?.capabilityRouting.selectedPipelineTemplateId
    ? getPipelineTemplateById(activePlan.capabilityRouting.selectedPipelineTemplateId)
    : undefined;
  const activeDomainMeta = activePlan
    ? getDomainPackById(activePlan.domainId, unifiedSnap.customDomainPacks)
    : undefined;

  return (
    <div className="flex h-full w-full min-w-0 flex-col overflow-y-auto bg-[#09090b] p-4 text-zinc-100">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
        {/* Header & Controls */}
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#26262e] pb-3">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-emerald-400" />
              <h2 className="text-sm font-semibold tracking-tight text-zinc-50">
                Universal AI Operator — Mission Control
              </h2>
              {activeProject && (
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                  {activeProject.name} ({activeProject.code})
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-zinc-400">
              One shared orchestrator across all 14 project domains, Claude Code Terminal, and Automatic CLI.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="mission-control-brain-badge"
                className="rounded border border-[#26262e] bg-[#121217] px-2 py-1 font-mono text-[10px] text-zinc-400"
                title="Active Brain thinking style & model (configured in Auto CLI → Brain)"
              >
                {resolveBrainProfile(unifiedSnap.brainConfig.behaviorProfileId, unifiedSnap.customBrainProfiles).profile.shortLabel}
                {' · '}
                <span className="text-sky-300">{unifiedSnap.brainConfig.selectedModel}</span>
              </span>
              <label className="text-[10px] uppercase tracking-wider text-zinc-500" htmlFor="op-autonomy-select">
                Autonomy
              </label>
              <select
                id="op-autonomy-select"
                aria-label="Operator autonomy profile"
                value={unifiedSnap.operatorAutonomyProfile}
                onChange={(e) => {
                  const next = e.target.value as OperatorAutonomyProfile;
                  setOperatorAutonomyProfileInRuntime(next);
                  updateBrainConfigInRuntime({ autonomyProfile: next }, { reason: 'mission_control_autonomy' });
                  if (activePlan) {
                    upsertOperatorPlanInRuntime({ ...activePlan, autonomyProfile: next, updatedAt: Date.now() });
                  }
                  onToast(`Autonomy profile: ${AUTONOMY_PROFILES[next].label}`, 'info');
                }}
                className="rounded border border-[#26262e] bg-[#121217] px-2 py-1 text-[11px] text-zinc-200 outline-none focus:border-emerald-500/50"
              >
              {Object.values(AUTONOMY_PROFILES).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>

            {unifiedSnap.operatorPlans.length > 1 && (
              <select
                aria-label="Switch saved operator plan"
                value={activePlan?.id || ''}
                onChange={(e) => setActiveOperatorPlanInRuntime(e.target.value)}
                className="max-w-[200px] truncate rounded border border-[#26262e] bg-[#121217] px-2 py-1 text-[11px] text-zinc-200 outline-none"
              >
                {unifiedSnap.operatorPlans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.objective.slice(0, 36)} ({p.status})
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* Objective Composer */}
        <div className="rounded-lg border border-[#26262e] bg-[#101116] p-3">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              aria-label="Describe objective for Universal AI Operator"
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !planning) void handlePlan();
              }}
              placeholder='Describe any objective naturally (e.g. "Build a complete website", "Research local-first sync", "Produce LTON scene")'
              className="flex-1 rounded border border-[#26262e] bg-[#0b0b0e] px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-emerald-500/60"
            />
            <button
              type="button"
              onClick={() => void handlePlan()}
              disabled={planning}
              className="flex items-center justify-center gap-1.5 rounded bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {planning ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              <span>{planning ? 'Planning…' : 'Plan Objective'}</span>
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {EXAMPLE_OBJECTIVES.map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => setObjective(ex)}
                className="rounded border border-[#26262e] bg-[#14151c] px-2 py-0.5 text-[10px] text-zinc-400 hover:border-emerald-500/40 hover:text-zinc-200"
              >
                {ex}
              </button>
            ))}
          </div>
        </div>

        {/* Empty State */}
        {!activePlan && (
          <div className="rounded-lg border border-dashed border-[#26262e] bg-[#0e0f14] p-8 text-center">
            <Activity className="mx-auto mb-2 h-6 w-6 text-zinc-500" />
            <p className="text-xs font-medium text-zinc-200">No active operator plan yet</p>
            <p className="mt-1 text-[11px] text-zinc-400">
              Enter any objective above to analyze requirements, route skills/agents/tools/pipelines, check permissions, and coordinate real execution.
            </p>
          </div>
        )}

        {/* Active Plan Dashboard */}
        {activePlan && (
          <>
            {/* Status & Control Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#26262e] bg-[#101116] px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-xs font-semibold text-zinc-100">
                    {activePlan.objective}
                  </span>
                  <span className="rounded border border-zinc-700 bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                    {activeDomainMeta?.name || activePlan.domainName}
                  </span>
                  <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] uppercase text-emerald-300">
                    {activePlan.status}
                  </span>
                  <span className="font-mono text-[10px] text-zinc-500">
                    rev {activePlan.revision} · {verifiedCount}/{totalCount} verified ({progressPct}%)
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded bg-zinc-800">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {!running && (
                  <button
                    type="button"
                    onClick={() => void runPlan(activePlan)}
                    className="flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-500"
                  >
                    <Play className="h-3 w-3" />
                    <span>{activePlan.status === 'paused' ? 'Resume' : 'Execute'}</span>
                  </button>
                )}
                {running && (
                  <button
                    type="button"
                    onClick={() => {
                      pausedRef.current = true;
                      onToast('Pausing after current wave…', 'info');
                    }}
                    className="flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] text-amber-200 hover:bg-amber-500/25"
                  >
                    <Pause className="h-3 w-3" />
                    <span>Pause</span>
                  </button>
                )}
                {running && (
                  <button
                    type="button"
                    onClick={() => {
                      cancelledRef.current = true;
                      abortRef.current?.abort();
                    }}
                    className="flex items-center gap-1 rounded border border-red-500/40 bg-red-500/15 px-2.5 py-1.5 text-[11px] text-red-200 hover:bg-red-500/25"
                  >
                    <Square className="h-3 w-3" />
                    <span>Cancel</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={running}
                  onClick={handleRetryFailed}
                  className="flex items-center gap-1 rounded border border-[#26262e] bg-[#16171f] px-2.5 py-1.5 text-[11px] text-zinc-200 hover:border-zinc-500 disabled:opacity-40"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Retry</span>
                </button>
                <button
                  type="button"
                  disabled={running || planning}
                  onClick={() => void handleReplan()}
                  className="flex items-center gap-1 rounded border border-[#26262e] bg-[#16171f] px-2.5 py-1.5 text-[11px] text-zinc-200 hover:border-zinc-500 disabled:opacity-40"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Replan</span>
                </button>
                {linkedPipelineMeta && onLaunchPipelineTemplate && (
                  <button
                    type="button"
                    onClick={() => onLaunchPipelineTemplate(linkedPipelineMeta.id)}
                    className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/12 px-2.5 py-1.5 text-[11px] text-sky-200 hover:bg-sky-500/20"
                  >
                    <Workflow className="h-3 w-3" />
                    <span>Open Pipeline: {linkedPipelineMeta.name}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Approval Queue */}
            {pendingApprovals.length > 0 && (
              <div className="rounded-lg border border-amber-500/35 bg-amber-950/20 p-3">
                <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-amber-200">
                  <ShieldAlert className="h-4 w-4" />
                  <span>Pending Approvals ({pendingApprovals.length})</span>
                </div>
                <div className="flex flex-col gap-2">
                  {pendingApprovals.map((apr) => (
                    <div
                      key={apr.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/20 bg-[#121217] px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium text-zinc-100">{apr.taskTitle}</div>
                        <div className="text-[10px] text-amber-300/90">
                          [{apr.actionKind}] {apr.reason}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            resolveOperatorApprovalInRuntime(activePlan.id, apr.id, true);
                            onToast(`Approved "${apr.taskTitle}".`, 'success');
                          }}
                          className="rounded bg-emerald-600 px-2.5 py-1 text-[10px] font-medium text-white hover:bg-emerald-500"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            resolveOperatorApprovalInRuntime(activePlan.id, apr.id, false);
                            onToast(`Rejected "${apr.taskTitle}".`, 'info');
                          }}
                          className="rounded border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-[10px] text-red-200 hover:bg-red-500/25"
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Objective Understanding + Capability Routing */}
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="rounded-lg border border-[#26262e] bg-[#101116] p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-100">Objective Understanding</span>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                      activePlan.understanding.mode === 'ai_provider'
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                        : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                    }`}
                  >
                    {activePlan.understanding.mode === 'ai_provider'
                      ? `${activePlan.understanding.providerUsed}:${activePlan.understanding.modelUsed}`
                      : 'deterministic_fallback'}
                  </span>
                </div>
                {activePlan.understanding.fallbackReason && (
                  <p className="mb-2 text-[10px] text-amber-300/90">
                    {activePlan.understanding.fallbackReason}
                  </p>
                )}
                <div className="space-y-1.5 text-[11px] text-zinc-300">
                  <div>
                    <span className="text-zinc-500">Confirmed:</span>{' '}
                    {activePlan.understanding.confirmedRequirements.join(' · ') || 'None'}
                  </div>
                  <div>
                    <span className="text-zinc-500">Assumptions:</span>{' '}
                    {activePlan.understanding.assumptions.join(' · ') || 'None'}
                  </div>
                  {activePlan.understanding.missingDependencies.length > 0 && (
                    <div className="text-orange-300">
                      <span className="text-orange-400">Missing tools:</span>{' '}
                      {activePlan.understanding.missingDependencies.join(', ')}
                    </div>
                  )}
                  {activePlan.understanding.essentialQuestions.length > 0 && (
                    <div className="rounded border border-sky-500/25 bg-sky-950/20 p-2 text-[10.5px] text-sky-200">
                      <strong>Essential questions:</strong>{' '}
                      {activePlan.understanding.essentialQuestions.join(' · ')}
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-[#26262e] bg-[#101116] p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                  <Wrench className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Capability Routing</span>
                </div>
                <div className="space-y-2 text-[10.5px]">
                  <div className="flex flex-wrap gap-1">
                    {activePlan.capabilityRouting.selectedAgents.map((a) => (
                      <span
                        key={`${a.role}_${a.agentName}`}
                        className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800/80 px-1.5 py-0.5 text-zinc-200"
                      >
                        <Bot className="h-3 w-3 text-emerald-400" />
                        {a.agentName} ({a.role})
                      </span>
                    ))}
                  </div>
                  <div className="text-zinc-400">
                    Skills:{' '}
                    <span className="text-zinc-200">
                      {activePlan.capabilityRouting.selectedSkills.join(', ') || 'none matched'}
                    </span>
                    {' · '}Verified local tools:{' '}
                    <span className="text-zinc-200">
                      {activePlan.capabilityRouting.selectedLocalTools.join(', ') || 'none'}
                    </span>
                  </div>
                  <div className="text-zinc-400">
                    MCP:{' '}
                    <span className="text-zinc-200">
                      {activePlan.capabilityRouting.selectedMcpTools.length} trusted tool(s)
                    </span>
                    {' · '}Plugins:{' '}
                    <span className="text-zinc-200">
                      {activePlan.capabilityRouting.selectedPlugins.length} active
                    </span>
                    {activePlan.capabilityRouting.selectedProvider && (
                      <>
                        {' · '}Provider:{' '}
                        <span className="text-emerald-300">
                          {activePlan.capabilityRouting.selectedProvider.providerId}:
                          {activePlan.capabilityRouting.selectedProvider.model}
                        </span>
                      </>
                    )}
                  </div>
                  {activePlan.capabilityRouting.skippedUnavailable.length > 0 && (
                    <div className="max-h-20 overflow-y-auto rounded border border-zinc-800 bg-[#0b0b0e] p-1.5 text-[10px] text-zinc-400">
                      {activePlan.capabilityRouting.skippedUnavailable.slice(0, 6).map((s, idx) => (
                        <div key={`${s.kind}_${s.name}_${idx}`}>
                          • Skipped {s.kind} <strong className="text-zinc-300">{s.name}</strong>: {s.reason}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Task Graph */}
            <div className="rounded-lg border border-[#26262e] bg-[#101116] p-3">
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                  <Layers className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Execution Task Graph ({activePlan.tasks.length})</span>
                </div>
                <span className="font-mono text-[10px] text-zinc-500">
                  {activePlan.checkpoints.length} checkpoint(s) · {activePlan.recoveryEvents.length} recovery event(s)
                </span>
              </div>

              <div className="grid gap-2 md:grid-cols-2">
                {activePlan.tasks.map((t) => {
                  const badge = STATUS_BADGE[t.status] || STATUS_BADGE.planned;
                  const isSelected = inspectTaskId === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setInspectTaskId(isSelected ? null : t.id)}
                      className={`flex flex-col gap-1.5 rounded-lg border p-2.5 text-left transition-colors ${
                        isSelected
                          ? 'border-emerald-500/50 bg-[#14171f]'
                          : 'border-[#26262e] bg-[#0c0d12] hover:border-zinc-600'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[11.5px] font-medium text-zinc-100">{t.title}</span>
                        <span className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9.5px] uppercase ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-zinc-400">
                        <span>@{t.agentName}</span>
                        <span>·</span>
                        <span>{t.executionMode}</span>
                        <span>·</span>
                        <span>perm:{t.permissionDecision}</span>
                        {t.checkpointSaved && <span className="text-emerald-400">· checkpoint</span>}
                        {t.evidence.length > 0 && (
                          <span className="text-teal-300">· {t.evidence.length} evidence</span>
                        )}
                      </div>
                      {t.error && (
                        <div className="flex items-start gap-1 text-[10px] text-amber-300">
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                          <span>{t.error}</span>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {inspectedTask && (
                <div className="mt-3 rounded border border-emerald-500/30 bg-[#0b0c10] p-3 text-[11px]">
                  <div className="mb-1.5 flex items-center justify-between">
                    <strong className="text-zinc-100">Inspect: {inspectedTask.title}</strong>
                    <span className="font-mono text-[10px] text-zinc-400">
                      {inspectedTask.specialistRole} · CPU {inspectedTask.estimatedResources.cpuLevel}
                      {inspectedTask.estimatedResources.durationHint ? ` · ${inspectedTask.estimatedResources.durationHint}` : ''}
                    </span>
                  </div>
                  <p className="text-zinc-300">{inspectedTask.description}</p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2 text-[10.5px] text-zinc-400">
                    <div>
                      <strong className="text-zinc-300">Validation criteria:</strong>{' '}
                      {inspectedTask.validationCriteria.map((c) => `${c.label} (${c.passed ? 'passed' : 'pending'})`).join('; ')}
                    </div>
                    <div>
                      <strong className="text-zinc-300">Recovery strategy:</strong>{' '}
                      {inspectedTask.recoveryStrategy}
                    </div>
                  </div>
                  {inspectedTask.output && (
                    <pre className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-zinc-800 bg-[#09090b] p-2 font-mono text-[10px] text-zinc-300">
                      {inspectedTask.output}
                    </pre>
                  )}
                </div>
              )}
            </div>

            {/* Checkpoints, Recovery & Deliverable Report */}
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="rounded-lg border border-[#26262e] bg-[#101116] p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                  <Cpu className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Checkpoints & Adaptive Recovery</span>
                </div>
                {activePlan.checkpoints.length === 0 && activePlan.recoveryEvents.length === 0 ? (
                  <p className="text-[11px] text-zinc-500">No checkpoints or recovery events recorded yet.</p>
                ) : (
                  <div className="space-y-1.5 text-[10.5px]">
                    {activePlan.checkpoints.map((cp) => (
                      <div key={cp.id} className="flex items-center gap-1.5 text-emerald-300">
                        <CheckCircle2 className="h-3 w-3 shrink-0" />
                        <span>{cp.label}</span>
                      </div>
                    ))}
                    {activePlan.recoveryEvents.map((rec) => (
                      <div key={rec.id} className="rounded border border-amber-500/20 bg-amber-950/15 p-1.5 text-amber-200">
                        <strong>[{rec.failureKind}]</strong> {rec.analysis} → {rec.actionTaken}{' '}
                        <span className="font-mono text-[9.5px] text-emerald-300">
                          (permissions preserved)
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-[#26262e] bg-[#101116] p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                  <FileCheck2 className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Deliverable Report & Artifacts</span>
                </div>
                {activePlan.deliverableReport ? (
                  <div className="space-y-1.5 text-[11px] text-zinc-300">
                    <p>{activePlan.deliverableReport.summary}</p>
                    <div className="font-mono text-[10px] text-zinc-400">
                      Evidence: {activePlan.deliverableReport.evidenceCount} · Recoveries:{' '}
                      {activePlan.deliverableReport.recoveryCount} · Artifacts:{' '}
                      {activePlan.artifacts.length}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-zinc-500">
                    Run the plan to generate an evidence-backed deliverable report.
                  </p>
                )}
              </div>
            </div>
          </>
        )}

        {/* Persistent Final Verification Registry (Phases 9–15) */}
        <div className="rounded-lg border border-amber-500/30 bg-[#11100c]">
          <button
            type="button"
            onClick={() => setRegistryOpen((v) => !v)}
            className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-semibold text-amber-200"
          >
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-amber-400" />
              <span>
                Final Verification Registry (Phases 9–17 —{' '}
                {unifiedSnap.verificationRegistry.filter((v) => v.status === 'pending' || v.status === 'deferred').length} pending deferred checks)
              </span>
            </div>
            {registryOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
          {registryOpen && (
            <div className="border-t border-amber-500/20 p-3">
              <div className="grid gap-2 md:grid-cols-2">
                {unifiedSnap.verificationRegistry.map((item) => (
                  <div
                    key={item.id}
                    className="rounded border border-[#2a2618] bg-[#0d0c09] p-2 text-[10.5px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-zinc-100">
                        {item.phase}: {item.title}
                      </span>
                      {item.status === 'reported_passed' || item.status === 'verified' ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-300">
                          <CheckCircle2 className="h-2.5 w-2.5" /> {item.status === 'verified' ? 'verified' : 'reported passed'}
                        </span>
                      ) : (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-amber-200">
                          <XCircle className="h-2.5 w-2.5" /> {item.status}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-zinc-400">{item.detail}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[9.5px] text-zinc-500">
                      <span>layer: {item.verificationLayer.replace(/_/g, ' ')}</span>
                      <span>·</span>
                      <span>updated: {item.lastUpdatedAt}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
