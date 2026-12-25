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
  Cpu,
  FileCheck2,
  Layers,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Square,
  Workflow,
  Wrench,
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
import { DesktopControlPanel } from './DesktopControlPanel';
import { FinalVerificationCenter } from './FinalVerificationCenter';
import type { BuiltInBehaviorProfileId } from '../lib/brain/types';

interface MissionControlViewProps {
  unifiedSnap: UnifiedRuntimeSnapshot;
  providers: ProviderConfig[];
  statuses: Record<string, ProviderStatus>;
  bridge: BridgeConfig;
  userSignedIn?: boolean;
  initialObjective?: string;
  onLaunchPipelineTemplate?: (templateId: string) => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const STATUS_BADGE: Record<OperatorTaskStatus, { label: string; cls: string }> = {
  planned: { label: 'planned', cls: 'border-tc-border bg-tc-elevated/70 text-tc-text-2' },
  awaiting_approval: { label: 'approval', cls: 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200' },
  in_progress: { label: 'in progress', cls: 'border-sky-500/40 bg-sky-500/15 text-sky-800 dark:text-sky-200' },
  executed: { label: 'executed', cls: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-800 dark:text-indigo-200' },
  validated: { label: 'validated', cls: 'border-teal-500/40 bg-teal-500/15 text-teal-800 dark:text-teal-200' },
  completed: { label: 'completed', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200' },
  failed: { label: 'failed', cls: 'border-red-500/40 bg-red-500/15 text-red-800 dark:text-red-200' },
  blocked: { label: 'blocked', cls: 'border-orange-500/40 bg-orange-500/15 text-orange-800 dark:text-orange-200' },
  cancelled: { label: 'cancelled', cls: 'border-tc-border bg-tc-surface text-tc-subtle' },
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
  userSignedIn = false,
  initialObjective = '',
  onLaunchPipelineTemplate,
  onToast,
}) => {
  const [objective, setObjective] = useState(initialObjective);
  const [planning, setPlanning] = useState(false);
  const [running, setRunning] = useState(false);
  const [inspectTaskId, setInspectTaskId] = useState<string | null>(null);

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
    <div className="flex h-full w-full min-w-0 flex-col overflow-y-auto bg-tc-canvas p-4 text-tc-text">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
        {/* Header & Controls */}
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-tc-border pb-3">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
              <h2 className="text-sm font-semibold tracking-tight text-tc-text">
                Universal AI Operator — Mission Control
              </h2>
              {activeProject && (
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                  {activeProject.name} ({activeProject.code})
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-tc-muted">
              One shared orchestrator across all 14 project domains, Claude Code Terminal, and Automatic CLI.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="mission-control-brain-badge"
                className="rounded border border-tc-border bg-tc-surface px-2 py-1 font-mono text-[10px] text-tc-muted"
                title="Active Brain thinking style & model (configured in Auto CLI → Brain)"
              >
                {resolveBrainProfile(unifiedSnap.brainConfig.behaviorProfileId, unifiedSnap.customBrainProfiles).profile.shortLabel}
                {' · '}
                <span className="text-sky-700 dark:text-sky-300">{unifiedSnap.brainConfig.selectedModel}</span>
              </span>
              <label className="text-[10px] uppercase tracking-wider text-tc-subtle" htmlFor="op-autonomy-select">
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
                className="rounded border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text-2 outline-none focus:border-emerald-500/50"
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
                className="max-w-[200px] truncate rounded border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text-2 outline-none"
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
        <div className="rounded-lg border border-tc-border bg-tc-panel p-3">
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
              className="flex-1 rounded border border-tc-border bg-tc-panel px-3 py-2 text-xs text-tc-text placeholder-zinc-500 outline-none focus:border-emerald-500/60"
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
                className="rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-[10px] text-tc-muted hover:border-emerald-500/40 hover:text-tc-text-2"
              >
                {ex}
              </button>
            ))}
          </div>
        </div>

        {/* Empty State */}
        {!activePlan && (
          <div className="rounded-lg border border-dashed border-tc-border bg-tc-panel p-8 text-center">
            <Activity className="mx-auto mb-2 h-6 w-6 text-tc-subtle" />
            <p className="text-xs font-medium text-tc-text-2">No active operator plan yet</p>
            <p className="mt-1 text-[11px] text-tc-muted">
              Enter any objective above to analyze requirements, route skills/agents/tools/pipelines, check permissions, and coordinate real execution.
            </p>
          </div>
        )}

        {/* Active Plan Dashboard */}
        {activePlan && (
          <>
            {/* Status & Control Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-tc-border bg-tc-panel px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-xs font-semibold text-tc-text">
                    {activePlan.objective}
                  </span>
                  <span className="rounded border border-tc-border bg-tc-elevated px-1.5 py-0.5 font-mono text-[10px] text-tc-text-2">
                    {activeDomainMeta?.name || activePlan.domainName}
                  </span>
                  <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] uppercase text-emerald-700 dark:text-emerald-300">
                    {activePlan.status}
                  </span>
                  <span className="font-mono text-[10px] text-tc-subtle">
                    rev {activePlan.revision} · {verifiedCount}/{totalCount} verified ({progressPct}%)
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded bg-tc-elevated">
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
                    className="flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200 hover:bg-amber-500/25"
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
                    className="flex items-center gap-1 rounded border border-red-500/40 bg-red-500/15 px-2.5 py-1.5 text-[11px] text-red-800 dark:text-red-200 hover:bg-red-500/25"
                  >
                    <Square className="h-3 w-3" />
                    <span>Cancel</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={running}
                  onClick={handleRetryFailed}
                  className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px] text-tc-text-2 hover:border-tc-border-strong disabled:opacity-40"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Retry</span>
                </button>
                <button
                  type="button"
                  disabled={running || planning}
                  onClick={() => void handleReplan()}
                  className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px] text-tc-text-2 hover:border-tc-border-strong disabled:opacity-40"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Replan</span>
                </button>
                {linkedPipelineMeta && onLaunchPipelineTemplate && (
                  <button
                    type="button"
                    onClick={() => onLaunchPipelineTemplate(linkedPipelineMeta.id)}
                    className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/12 px-2.5 py-1.5 text-[11px] text-sky-800 dark:text-sky-200 hover:bg-sky-500/20"
                  >
                    <Workflow className="h-3 w-3" />
                    <span>Open Pipeline: {linkedPipelineMeta.name}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Approval Queue */}
            {pendingApprovals.length > 0 && (
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/20 p-3">
                <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-200">
                  <ShieldAlert className="h-4 w-4" />
                  <span>Pending Approvals ({pendingApprovals.length})</span>
                </div>
                <div className="flex flex-col gap-2">
                  {pendingApprovals.map((apr) => (
                    <div
                      key={apr.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/20 bg-tc-surface px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium text-tc-text">{apr.taskTitle}</div>
                        <div className="text-[10px] text-amber-700 dark:text-amber-300/90">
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
                          className="rounded border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-[10px] text-red-800 dark:text-red-200 hover:bg-red-500/25"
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
              <div className="rounded-lg border border-tc-border bg-tc-panel p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-semibold text-tc-text">Objective Understanding</span>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                      activePlan.understanding.mode === 'ai_provider'
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                    }`}
                  >
                    {activePlan.understanding.mode === 'ai_provider'
                      ? `${activePlan.understanding.providerUsed}:${activePlan.understanding.modelUsed}`
                      : 'deterministic_fallback'}
                  </span>
                </div>
                {activePlan.understanding.fallbackReason && (
                  <p className="mb-2 text-[10px] text-amber-700 dark:text-amber-300/90">
                    {activePlan.understanding.fallbackReason}
                  </p>
                )}
                <div className="space-y-1.5 text-[11px] text-tc-text-2">
                  <div>
                    <span className="text-tc-subtle">Confirmed:</span>{' '}
                    {activePlan.understanding.confirmedRequirements.join(' · ') || 'None'}
                  </div>
                  <div>
                    <span className="text-tc-subtle">Assumptions:</span>{' '}
                    {activePlan.understanding.assumptions.join(' · ') || 'None'}
                  </div>
                  {activePlan.understanding.missingDependencies.length > 0 && (
                    <div className="text-orange-700 dark:text-orange-300">
                      <span className="text-orange-700 dark:text-orange-400">Missing tools:</span>{' '}
                      {activePlan.understanding.missingDependencies.join(', ')}
                    </div>
                  )}
                  {activePlan.understanding.essentialQuestions.length > 0 && (
                    <div className="rounded border border-sky-500/25 bg-sky-500/20 p-2 text-[10.5px] text-sky-800 dark:text-sky-200">
                      <strong>Essential questions:</strong>{' '}
                      {activePlan.understanding.essentialQuestions.join(' · ')}
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-tc-border bg-tc-panel p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-tc-text">
                  <Wrench className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                  <span>Capability Routing</span>
                </div>
                <div className="space-y-2 text-[10.5px]">
                  <div className="flex flex-wrap gap-1">
                    {activePlan.capabilityRouting.selectedAgents.map((a) => (
                      <span
                        key={`${a.role}_${a.agentName}`}
                        className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-elevated/80 px-1.5 py-0.5 text-tc-text-2"
                      >
                        <Bot className="h-3 w-3 text-emerald-700 dark:text-emerald-400" />
                        {a.agentName} ({a.role})
                      </span>
                    ))}
                  </div>
                  <div className="text-tc-muted">
                    Skills:{' '}
                    <span className="text-tc-text-2">
                      {activePlan.capabilityRouting.selectedSkills.join(', ') || 'none matched'}
                    </span>
                    {' · '}Verified local tools:{' '}
                    <span className="text-tc-text-2">
                      {activePlan.capabilityRouting.selectedLocalTools.join(', ') || 'none'}
                    </span>
                  </div>
                  <div className="text-tc-muted">
                    MCP:{' '}
                    <span className="text-tc-text-2">
                      {activePlan.capabilityRouting.selectedMcpTools.length} trusted tool(s)
                    </span>
                    {' · '}Plugins:{' '}
                    <span className="text-tc-text-2">
                      {activePlan.capabilityRouting.selectedPlugins.length} active
                    </span>
                    {activePlan.capabilityRouting.selectedProvider && (
                      <>
                        {' · '}Provider:{' '}
                        <span className="text-emerald-700 dark:text-emerald-300">
                          {activePlan.capabilityRouting.selectedProvider.providerId}:
                          {activePlan.capabilityRouting.selectedProvider.model}
                        </span>
                      </>
                    )}
                  </div>
                  {activePlan.capabilityRouting.skippedUnavailable.length > 0 && (
                    <div className="max-h-20 overflow-y-auto rounded border border-tc-border bg-tc-panel p-1.5 text-[10px] text-tc-muted">
                      {activePlan.capabilityRouting.skippedUnavailable.slice(0, 6).map((s, idx) => (
                        <div key={`${s.kind}_${s.name}_${idx}`}>
                          • Skipped {s.kind} <strong className="text-tc-text-2">{s.name}</strong>: {s.reason}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Task Graph */}
            <div className="rounded-lg border border-tc-border bg-tc-panel p-3">
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-tc-text">
                  <Layers className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                  <span>Execution Task Graph ({activePlan.tasks.length})</span>
                </div>
                <span className="font-mono text-[10px] text-tc-subtle">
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
                          ? 'border-emerald-500/50 bg-tc-surface'
                          : 'border-tc-border bg-tc-panel hover:border-tc-border-strong'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[11.5px] font-medium text-tc-text">{t.title}</span>
                        <span className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9.5px] uppercase ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-tc-muted">
                        <span>@{t.agentName}</span>
                        <span>·</span>
                        <span>{t.executionMode}</span>
                        <span>·</span>
                        <span>perm:{t.permissionDecision}</span>
                        {t.checkpointSaved && <span className="text-emerald-700 dark:text-emerald-400">· checkpoint</span>}
                        {t.evidence.length > 0 && (
                          <span className="text-teal-700 dark:text-teal-300">· {t.evidence.length} evidence</span>
                        )}
                      </div>
                      {t.error && (
                        <div className="flex items-start gap-1 text-[10px] text-amber-700 dark:text-amber-300">
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                          <span>{t.error}</span>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {inspectedTask && (
                <div className="mt-3 rounded border border-emerald-500/30 bg-tc-panel p-3 text-[11px]">
                  <div className="mb-1.5 flex items-center justify-between">
                    <strong className="text-tc-text">Inspect: {inspectedTask.title}</strong>
                    <span className="font-mono text-[10px] text-tc-muted">
                      {inspectedTask.specialistRole} · CPU {inspectedTask.estimatedResources.cpuLevel}
                      {inspectedTask.estimatedResources.durationHint ? ` · ${inspectedTask.estimatedResources.durationHint}` : ''}
                    </span>
                  </div>
                  <p className="text-tc-text-2">{inspectedTask.description}</p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2 text-[10.5px] text-tc-muted">
                    <div>
                      <strong className="text-tc-text-2">Validation criteria:</strong>{' '}
                      {inspectedTask.validationCriteria.map((c) => `${c.label} (${c.passed ? 'passed' : 'pending'})`).join('; ')}
                    </div>
                    <div>
                      <strong className="text-tc-text-2">Recovery strategy:</strong>{' '}
                      {inspectedTask.recoveryStrategy}
                    </div>
                  </div>
                  {inspectedTask.output && (
                    <pre className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-tc-border bg-tc-canvas p-2 font-mono text-[10px] text-tc-text-2">
                      {inspectedTask.output}
                    </pre>
                  )}
                </div>
              )}
            </div>

            {/* Checkpoints, Recovery & Deliverable Report */}
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="rounded-lg border border-tc-border bg-tc-panel p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-tc-text">
                  <Cpu className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                  <span>Checkpoints & Adaptive Recovery</span>
                </div>
                {activePlan.checkpoints.length === 0 && activePlan.recoveryEvents.length === 0 ? (
                  <p className="text-[11px] text-tc-subtle">No checkpoints or recovery events recorded yet.</p>
                ) : (
                  <div className="space-y-1.5 text-[10.5px]">
                    {activePlan.checkpoints.map((cp) => (
                      <div key={cp.id} className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="h-3 w-3 shrink-0" />
                        <span>{cp.label}</span>
                      </div>
                    ))}
                    {activePlan.recoveryEvents.map((rec) => (
                      <div key={rec.id} className="rounded border border-amber-500/20 bg-amber-500/15 p-1.5 text-amber-800 dark:text-amber-200">
                        <strong>[{rec.failureKind}]</strong> {rec.analysis} → {rec.actionTaken}{' '}
                        <span className="font-mono text-[9.5px] text-emerald-700 dark:text-emerald-300">
                          (permissions preserved)
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-tc-border bg-tc-panel p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-tc-text">
                  <FileCheck2 className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                  <span>Deliverable Report & Artifacts</span>
                </div>
                {activePlan.deliverableReport ? (
                  <div className="space-y-1.5 text-[11px] text-tc-text-2">
                    <p>{activePlan.deliverableReport.summary}</p>
                    <div className="font-mono text-[10px] text-tc-muted">
                      Evidence: {activePlan.deliverableReport.evidenceCount} · Recoveries:{' '}
                      {activePlan.deliverableReport.recoveryCount} · Artifacts:{' '}
                      {activePlan.artifacts.length}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-tc-subtle">
                    Run the plan to generate an evidence-backed deliverable report.
                  </p>
                )}
              </div>
            </div>
          </>
        )}

        {/* Phase 22 — Universal Desktop Control & Windows GUI Automation */}
        <DesktopControlPanel
          bridge={bridge}
          brainProfileId={
            (['gpt_inspired', 'gemini_inspired', 'claude_inspired', 'tricode_hybrid'].includes(
              unifiedSnap.brainConfig.behaviorProfileId
            )
              ? unifiedSnap.brainConfig.behaviorProfileId
              : 'tricode_hybrid') as BuiltInBehaviorProfileId
          }
          activeModelId={unifiedSnap.brainConfig.selectedModel || ''}
          onLaunchPipelineTemplate={onLaunchPipelineTemplate}
          onToast={onToast}
        />

        {/* Phase 23–24 — Final Verification Center (Phases 9–23) */}
        <FinalVerificationCenter
          registry={unifiedSnap.verificationRegistry}
          bridge={bridge}
          providers={providers}
          statuses={statuses}
          userSignedIn={userSignedIn}
          onToast={onToast}
        />
      </div>
    </div>
  );
};
