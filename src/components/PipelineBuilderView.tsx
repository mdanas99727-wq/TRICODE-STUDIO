import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Cpu,
  Download,
  FileCode2,
  Film,
  GitBranch,
  HardDrive,
  History,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  Square,
  Workflow,
  XCircle,
} from 'lucide-react';
import type { BridgeConfig, ExecutionOrigin, WorkspaceProject } from '../shared/types';
import {
  bridgeGetResources,
  bridgeListFiles,
  bridgeWriteFile,
  createBridgeLocalTransport,
} from '../lib/bridgeClient';
import {
  setDeviceResourcesInRuntime,
  upsertLocalExecutionInRuntime,
  upsertPipelineRunInRuntime,
  type UnifiedRuntimeSnapshot,
} from '../lib/extensions';
import { isProtectedBlendFile } from '../lib/local/index';
import {
  BUILTIN_PIPELINE_TEMPLATES,
  computeDefaultResourcePolicy,
  createPipelineRun,
  estimatePipelineWorkload,
  executePipelineRun,
  getPipelineTemplateById,
  savePipelineCheckpointLocal,
  selectPipelineTemplateForGoal,
  validatePipelineGraph,
  type DeviceResourceSnapshot,
  type PipelineRunRecord,
  type PipelineTaskNode,
  type PipelineTaskStatus,
  type PipelineTemplate,
} from '../lib/pipeline/index';

type PipelineTab = 'graph' | 'gates' | 'artifacts' | 'git' | 'history';

interface PipelineBuilderViewProps {
  workspace: WorkspaceProject;
  bridge: BridgeConfig;
  unifiedSnap: UnifiedRuntimeSnapshot;
  initialGoal?: string;
  initialTemplateId?: string;
  executionOrigin?: ExecutionOrigin;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const STATUS_STYLE: Record<PipelineTaskStatus, { label: string; cls: string }> = {
  pending: { label: 'Pending', cls: 'border-tc-border/80 bg-tc-elevated/50 text-tc-text-2' },
  ready: { label: 'Ready', cls: 'border-sky-500/40 bg-sky-500/10 text-sky-800 dark:text-sky-200' },
  running: { label: 'Running', cls: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200' },
  validating: { label: 'Validating', cls: 'border-cyan-500/45 bg-cyan-500/12 text-cyan-800 dark:text-cyan-200' },
  completed: { label: 'Completed', cls: 'border-emerald-500/45 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200' },
  failed: { label: 'Failed', cls: 'border-red-500/50 bg-red-500/15 text-red-800 dark:text-red-200' },
  blocked: { label: 'Blocked', cls: 'border-orange-500/45 bg-orange-500/12 text-orange-800 dark:text-orange-200' },
  skipped: { label: 'Skipped', cls: 'border-tc-border-strong/70 bg-tc-elevated/40 text-tc-muted' },
  cancelled: { label: 'Cancelled', cls: 'border-amber-500/45 bg-amber-500/12 text-amber-800 dark:text-amber-200' },
  needs_confirmation: { label: 'Needs Auth', cls: 'border-amber-500/60 bg-amber-500/20 text-amber-800 dark:text-amber-100' },
};

const CATEGORY_BADGE: Record<PipelineTemplate['category'], string> = {
  blender: 'border-orange-500/35 bg-orange-500/10 text-orange-800 dark:text-orange-200',
  ffmpeg: 'border-sky-500/35 bg-sky-500/10 text-sky-800 dark:text-sky-200',
  quality: 'border-cyan-500/35 bg-cyan-500/10 text-cyan-800 dark:text-cyan-200',
  combined: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200',
  lton: 'border-violet-500/45 bg-violet-500/15 text-violet-800 dark:text-violet-200',
};

function formatDuration(ms?: number): string {
  if (!ms || ms < 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || Number.isNaN(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function buildResourceSnapshotFromBridge(
  res: Awaited<ReturnType<typeof bridgeGetResources>>,
  unifiedSnap: UnifiedRuntimeSnapshot
): DeviceResourceSnapshot {
  const blenderTool = unifiedSnap.localTools.find((t) => t.id === 'blender');
  const caps = blenderTool?.capabilities as { cudaDetected?: boolean; optixDetected?: boolean } | undefined;
  const cudaDetected = Boolean(caps?.cudaDetected);
  const optixDetected = Boolean(caps?.optixDetected);
  const integratedOrLowMemory =
    (!cudaDetected && !optixDetected) || (res.totalMemoryMb > 0 && res.totalMemoryMb <= 12288);
  return {
    collectedAt: res.collectedAt || Date.now(),
    source: 'bridge',
    os: res.os,
    arch: res.arch,
    cpuCount: res.cpuCount || 1,
    cpuModel: res.cpuModel,
    totalMemoryMb: res.totalMemoryMb || 0,
    freeMemoryMb: res.freeMemoryMb || 0,
    diskFreeMb: res.diskFreeMb,
    diskTotalMb: res.diskTotalMb,
    cudaDetected,
    optixDetected,
    integratedOrLowMemory,
  };
}

export const PipelineBuilderView: React.FC<PipelineBuilderViewProps> = ({
  workspace,
  bridge,
  unifiedSnap,
  initialGoal,
  initialTemplateId,
  executionOrigin = 'auto-cli',
  onToast,
}) => {
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(() => {
    if (initialTemplateId && getPipelineTemplateById(initialTemplateId)) return initialTemplateId;
    if (initialGoal) {
      const matched = selectPipelineTemplateForGoal(initialGoal);
      if (matched) return matched.id;
    }
    return 'blender-ffmpeg-git';
  });
  const [goalInput, setGoalInput] = useState<string>(initialGoal || '');
  const [activeTab, setActiveTab] = useState<PipelineTab>('graph');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [skipVerifiedOutputs, setSkipVerifiedOutputs] = useState<boolean>(true);
  const [paramValues, setParamValues] = useState<Record<string, string | number | boolean>>({});
  const [confirmProductionOverwrite, setConfirmProductionOverwrite] = useState<boolean>(false);
  const [activeRun, setActiveRun] = useState<PipelineRunRecord | null>(null);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [probingResources, setProbingResources] = useState<boolean>(false);
  const [resourceError, setResourceError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const template = useMemo(
    () => getPipelineTemplateById(selectedTemplateId) || BUILTIN_PIPELINE_TEMPLATES[0],
    [selectedTemplateId]
  );

  // Sync incoming template/goal when user triggers "Plan as Pipeline" from Automatic CLI
  useEffect(() => {
    if (initialTemplateId && getPipelineTemplateById(initialTemplateId)) {
      setSelectedTemplateId(initialTemplateId);
      setActiveRun(null);
    }
  }, [initialTemplateId]);

  useEffect(() => {
    if (initialGoal) {
      setGoalInput(initialGoal);
      if (!initialTemplateId) {
        const matched = selectPipelineTemplateForGoal(initialGoal);
        if (matched) {
          setSelectedTemplateId(matched.id);
          setActiveRun(null);
        }
      }
    }
  }, [initialGoal, initialTemplateId]);

  // Reset form params when switching templates
  useEffect(() => {
    setParamValues({ ...template.defaultParams });
    setConfirmProductionOverwrite(false);
    setSelectedTaskId(template.tasks[0]?.id || null);
  }, [template]);

  const workspaceRoot = useMemo(() => {
    if (workspace.localPath) return workspace.localPath;
    if (unifiedSnap.localDevice.approvedRoots.length > 0) {
      return unifiedSnap.localDevice.approvedRoots[0];
    }
    return '';
  }, [workspace.localPath, unifiedSnap.localDevice.approvedRoots]);

  const graphValidation = useMemo(() => validatePipelineGraph(template.tasks), [template]);
  const taskById = useMemo(
    () => new Map<string, PipelineTaskNode>(template.tasks.map((t) => [t.id, t])),
    [template]
  );
  const resourceSnapshot = unifiedSnap.deviceResources;
  const resourcePolicy = useMemo(() => computeDefaultResourcePolicy(resourceSnapshot), [resourceSnapshot]);
  const workloadEstimate = useMemo(
    () => estimatePipelineWorkload(template.tasks, resourceSnapshot),
    [template, resourceSnapshot]
  );

  const blendFileParam = String(paramValues.blendFile ?? '');
  const protectedBlendBlocked =
    blendFileParam.length > 0 && isProtectedBlendFile(blendFileParam) && !confirmProductionOverwrite;

  const displayedRun = useMemo(() => {
    if (activeRun && activeRun.templateId === template.id) return activeRun;
    return null;
  }, [activeRun, template.id]);

  const selectedTask = useMemo(() => {
    const id = selectedTaskId || template.tasks[0]?.id;
    return id ? taskById.get(id) || null : null;
  }, [selectedTaskId, taskById, template.tasks]);

  const selectedTaskState = selectedTask ? displayedRun?.taskStates[selectedTask.id] : undefined;

  const refreshResources = useCallback(async () => {
    if (!bridge.connected) {
      setResourceError('Companion Bridge disconnected. Connect your local bridge to inspect CPU, RAM, and disk.');
      return;
    }
    setProbingResources(true);
    setResourceError(null);
    try {
      const res = await bridgeGetResources(bridge, workspaceRoot || undefined);
      if (!res.ok) {
        setResourceError(res.error || 'Resource endpoint unavailable (update Companion Bridge to v3.1.0+).');
        return;
      }
      const snap = buildResourceSnapshotFromBridge(res, unifiedSnap);
      setDeviceResourcesInRuntime(snap);
      onToast(`Resources updated: ${snap.cpuCount} CPU, ${snap.freeMemoryMb} MB free RAM`, 'info');
    } catch (err) {
      setResourceError(err instanceof Error ? err.message : 'Failed to probe device resources.');
    } finally {
      setProbingResources(false);
    }
  }, [bridge, workspaceRoot, unifiedSnap, onToast]);

  const handleMatchGoal = () => {
    const trimmed = goalInput.trim();
    if (!trimmed) return;
    const matched = selectPipelineTemplateForGoal(trimmed);
    if (matched) {
      setSelectedTemplateId(matched.id);
      setActiveRun(null);
      setActiveTab('graph');
      onToast(`Matched template: ${matched.name}`, 'success');
    } else {
      onToast('No exact built-in template matched that objective. Pick a template from the library.', 'info');
    }
  };

  const executeRun = useCallback(
    async (opts?: { resume?: boolean; retryFailed?: boolean }) => {
      if (isRunning) return;
      if (!bridge.connected) {
        onToast('Companion Bridge is offline. Connect Bridge v3.1.0 on your local computer first.', 'error');
        return;
      }
      if (!workspaceRoot) {
        onToast('Select or approve a local workspace folder before executing a pipeline.', 'error');
        return;
      }

      const effectiveParams: Record<string, string | number | boolean> = {
        ...paramValues,
        ...(confirmProductionOverwrite ? { confirmProductionOverwrite: true } : {}),
      };

      let runToExecute: PipelineRunRecord;
      let resumeCheckpoint = undefined;

      if (opts?.resume && displayedRun?.checkpoint) {
        runToExecute = {
          ...displayedRun,
          approved: true,
          params: effectiveParams,
          taskStates: { ...displayedRun.taskStates },
          artifacts: [...displayedRun.artifacts],
          gateResults: [...displayedRun.gateResults],
        };
        for (const [id, ts] of Object.entries(runToExecute.taskStates)) {
          if (ts.status !== 'completed') {
            runToExecute.taskStates[id] = { ...ts, status: 'pending', error: undefined };
          }
        }
        resumeCheckpoint = displayedRun.checkpoint;
      } else if (opts?.retryFailed && displayedRun) {
        runToExecute = {
          ...displayedRun,
          approved: true,
          params: effectiveParams,
          taskStates: { ...displayedRun.taskStates },
          artifacts: [...displayedRun.artifacts],
          gateResults: [...displayedRun.gateResults],
        };
        for (const [id, ts] of Object.entries(runToExecute.taskStates)) {
          if (ts.status === 'failed' || ts.status === 'blocked' || ts.status === 'needs_confirmation' || ts.status === 'cancelled') {
            runToExecute.taskStates[id] = { ...ts, status: 'pending', error: undefined };
          }
        }
      } else {
        runToExecute = createPipelineRun({
          template,
          origin: executionOrigin,
          workspaceRoot,
          goal: goalInput.trim() || template.description,
          paramOverrides: effectiveParams,
          permissionProfile: unifiedSnap.deviceToolConfig.permissionProfile,
          permissionMode: unifiedSnap.permissionMode,
          resources: resourceSnapshot,
          approved: true,
        });
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setIsRunning(true);
      setActiveRun({ ...runToExecute });
      upsertPipelineRunInRuntime(runToExecute);

      try {
        const transport = createBridgeLocalTransport(bridge);
        const finalRun = await executePipelineRun({
          run: runToExecute,
          signal: controller.signal,
          resumeFromCheckpoint: resumeCheckpoint,
          skipVerifiedOutputs,
          ctx: {
            bridgeConnected: bridge.connected,
            tools: unifiedSnap.localTools,
            approvedRoots: unifiedSnap.localDevice.approvedRoots,
            trustedWorkspaces: unifiedSnap.deviceToolConfig.trustedWorkspaces,
            permissionProfile: unifiedSnap.deviceToolConfig.permissionProfile,
            permissionMode: unifiedSnap.permissionMode,
            overrides: unifiedSnap.deviceToolConfig.overrides,
            resources: resourceSnapshot,
            transport,
            onLocalExecution: (rec) => upsertLocalExecutionInRuntime(rec),
            onRunUpdate: (updated) => {
              setActiveRun({ ...updated });
              upsertPipelineRunInRuntime(updated);
              if (updated.checkpoint) {
                savePipelineCheckpointLocal(unifiedSnap.localDevice.deviceId, updated.checkpoint);
              }
            },
            listFiles: async (dirPath) => {
              const target = dirPath && dirPath !== '.' ? `${workspaceRoot}/${dirPath}` : workspaceRoot;
              return bridgeListFiles(bridge, target);
            },
            writeReport: async (relPath, content) => {
              await bridgeWriteFile(bridge, relPath, content, workspaceRoot);
            },
            fetchResources: async () => {
              const r = await bridgeGetResources(bridge, workspaceRoot);
              if (!r.ok) throw new Error(r.error || 'Resources unavailable');
              const snap = buildResourceSnapshotFromBridge(r, unifiedSnap);
              setDeviceResourcesInRuntime(snap);
              return snap;
            },
          },
        });

        setActiveRun({ ...finalRun });
        upsertPipelineRunInRuntime(finalRun);
        if (finalRun.status === 'completed') {
          onToast(`Pipeline "${template.name}" completed.`, 'success');
        } else if (finalRun.status === 'cancelled') {
          onToast(`Pipeline "${template.name}" cancelled.`, 'info');
        } else {
          onToast(`Pipeline "${template.name}" stopped: ${finalRun.error || 'stage failed'}`, 'error');
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Pipeline execution error', 'error');
      } finally {
        setIsRunning(false);
        abortRef.current = null;
      }
    },
    [
      isRunning,
      bridge,
      workspaceRoot,
      paramValues,
      confirmProductionOverwrite,
      displayedRun,
      template,
      executionOrigin,
      goalInput,
      unifiedSnap,
      resourceSnapshot,
      skipVerifiedOutputs,
      onToast,
    ]
  );

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const handleDownloadReport = () => {
    if (!displayedRun?.reportMarkdown) return;
    const blob = new Blob([displayedRun.reportMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${displayedRun.templateId}-report.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const canResume =
    !isRunning &&
    Boolean(displayedRun?.checkpoint && displayedRun.checkpoint.completedTaskIds.length > 0 && displayedRun.status !== 'completed');
  const canRetryFailed =
    !isRunning &&
    Boolean(displayedRun && (displayedRun.status === 'failed' || displayedRun.status === 'cancelled'));

  const displayedGates = useMemo(() => {
    if (displayedRun && displayedRun.gateResults.length > 0) return displayedRun.gateResults;
    return template.tasks.flatMap((t) =>
      t.validation.map((spec) => ({
        gateId: spec.id,
        taskId: t.id,
        kind: spec.kind,
        label: spec.label,
        passed: false,
        required: spec.required,
        detail: 'Pending execution — no real validation recorded yet.',
        checkedAt: 0,
      }))
    );
  }, [displayedRun, template.tasks]);

  const displayedArtifacts = displayedRun ? displayedRun.artifacts : [];

  return (
    <div className="flex h-full w-full min-h-0 min-w-0 flex-col lg:flex-row overflow-hidden bg-tc-canvas text-tc-text">
      {/* Left Sidebar: Goal Planner + Built-in Template Library */}
      <aside className="flex w-full lg:w-[290px] xl:w-[310px] shrink-0 flex-col border-b lg:border-b-0 lg:border-r border-tc-border bg-tc-panel min-h-0 overflow-hidden max-h-[34vh] lg:max-h-none">
        <div className="border-b border-tc-border bg-tc-panel px-3 py-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-tc-text">
            <Workflow className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
            <span>Pipeline Library</span>
            <span className="ml-auto font-mono text-[10px] text-tc-subtle">
              {BUILTIN_PIPELINE_TEMPLATES.length} templates
            </span>
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <input
              type="text"
              value={goalInput}
              onChange={(e) => setGoalInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleMatchGoal();
              }}
              placeholder="Describe goal (e.g. LTON shot render)…"
              aria-label="Production pipeline goal"
              className="min-w-0 flex-1 rounded border border-tc-border bg-tc-canvas px-2 py-1 text-[11px] text-tc-text placeholder:text-tc-subtle outline-none focus:border-emerald-500/70"
            />
            <button
              type="button"
              onClick={handleMatchGoal}
              className="shrink-0 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10.5px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
            >
              Match
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
          {BUILTIN_PIPELINE_TEMPLATES.map((tpl) => {
            const active = tpl.id === template.id;
            return (
              <button
                key={tpl.id}
                type="button"
                onClick={() => {
                  if (isRunning) return;
                  setSelectedTemplateId(tpl.id);
                  setActiveTab('graph');
                }}
                disabled={isRunning}
                className={`w-full rounded border px-2.5 py-2 text-left transition-colors ${
                  active
                    ? 'border-emerald-500/55 bg-emerald-500/10'
                    : 'border-tc-border bg-tc-surface hover:border-tc-border-strong'
                } disabled:opacity-60`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-[11.5px] font-medium leading-tight text-tc-text">{tpl.name}</span>
                  <span
                    className={`shrink-0 rounded border px-1 py-0.5 font-mono text-[9px] uppercase ${CATEGORY_BADGE[tpl.category]}`}
                  >
                    {tpl.category}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-[10px] leading-snug text-tc-muted">{tpl.description}</p>
                <div className="mt-1.5 flex items-center gap-2 font-mono text-[9.5px] text-tc-subtle">
                  <span>{tpl.tasks.length} stages</span>
                  {tpl.isLtonTemplate && (
                    <span className="text-violet-700 dark:text-violet-300">Canon Protected</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* Preserved Phase 9 Pending Manual Verification Notice */}
        <div className="border-t border-tc-border bg-tc-panel px-3 py-2 text-[10px] text-tc-muted space-y-0.5">
          <div className="flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-300">
            <ShieldAlert className="h-3 w-3 shrink-0" />
            <span>Pending Phase 9 User Checks</span>
          </div>
          <p className="leading-snug text-tc-subtle">
            1. Live authenticated vault round-trip &nbsp;·&nbsp; 2. Real two-device unlock verification
          </p>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden">
        {/* Top Action Bar */}
        <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-3 border-b border-tc-border bg-tc-panel px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-sm font-semibold text-tc-text">{template.name}</h2>
              {template.isLtonTemplate && (
                <span className="rounded border border-violet-500/40 bg-violet-500/15 px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-violet-800 dark:text-violet-200">
                  LTON Safe Mode
                </span>
              )}
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                  graphValidation.valid
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-red-500/50 bg-red-500/15 text-red-800 dark:text-red-200'
                }`}
              >
                {graphValidation.valid ? `DAG Valid · ${graphValidation.levels.length} levels` : 'DAG Invalid'}
              </span>
              {displayedRun && (
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] uppercase ${
                    displayedRun.status === 'completed'
                      ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                      : displayedRun.status === 'failed'
                      ? 'border-red-500/50 bg-red-500/15 text-red-800 dark:text-red-200'
                      : displayedRun.status === 'running'
                      ? 'border-sky-500/50 bg-sky-500/15 text-sky-800 dark:text-sky-200'
                      : 'border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                  }`}
                >
                  Run: {displayedRun.status}
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-[11px] text-tc-muted">{template.description}</p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <label className="flex items-center gap-1.5 rounded border border-tc-border bg-tc-panel px-2 py-1 text-[10.5px] text-tc-text-2 cursor-pointer">
              <input
                type="checkbox"
                checked={skipVerifiedOutputs}
                onChange={(e) => setSkipVerifiedOutputs(e.target.checked)}
                className="accent-emerald-500"
              />
              <span>Skip verified</span>
            </label>

            <button
              type="button"
              onClick={refreshResources}
              disabled={probingResources}
              className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px] font-medium text-tc-text-2 hover:bg-tc-elevated disabled:opacity-50"
              title="Query Companion Bridge GET /resources"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${probingResources ? 'animate-spin' : ''}`} />
              <span>Probe Resources</span>
            </button>

            {canResume && (
              <button
                type="button"
                onClick={() => executeRun({ resume: true })}
                className="flex items-center gap-1 rounded border border-sky-500/45 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25"
              >
                <SkipForward className="h-3.5 w-3.5" />
                <span>Resume Checkpoint</span>
              </button>
            )}

            {canRetryFailed && (
              <button
                type="button"
                onClick={() => executeRun({ retryFailed: true })}
                className="flex items-center gap-1 rounded border border-amber-500/45 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/25"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Retry Failed</span>
              </button>
            )}

            {!isRunning ? (
              <button
                type="button"
                onClick={() => executeRun()}
                disabled={!graphValidation.valid || !bridge.connected || !workspaceRoot}
                className="flex items-center gap-1.5 rounded bg-emerald-500 px-3 py-1.5 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Approve & Run</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleCancel}
                className="flex items-center gap-1.5 rounded bg-red-500/90 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-red-500"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>Cancel Run</span>
              </button>
            )}
          </div>
        </div>

        {/* Resource Telemetry & Honest Bridge Banner */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-tc-border bg-tc-panel px-4 py-2 font-mono text-[10.5px] tabular-nums">
          <span className="flex items-center gap-1.5">
            <span
              className={`inline-block h-2 w-2 rounded-full ${bridge.connected ? 'bg-emerald-400' : 'bg-zinc-600'}`}
            />
            <span className={bridge.connected ? 'text-emerald-700 dark:text-emerald-300' : 'text-tc-muted'}>
              Bridge: {bridge.connected ? 'Connected' : 'Offline (execution disabled)'}
            </span>
          </span>
          <span className="flex items-center gap-1 text-tc-text-2">
            <Cpu className="h-3 w-3 text-tc-subtle" />
            {resourceSnapshot
              ? `${resourceSnapshot.cpuCount} CPU · ${resourceSnapshot.freeMemoryMb}/${resourceSnapshot.totalMemoryMb} MB RAM`
              : 'CPU/RAM: not probed'}
          </span>
          <span className="flex items-center gap-1 text-tc-text-2">
            <HardDrive className="h-3 w-3 text-tc-subtle" />
            {resourceSnapshot && typeof resourceSnapshot.diskFreeMb === 'number'
              ? `${(resourceSnapshot.diskFreeMb / 1024).toFixed(1)} GB free disk`
              : 'Disk: not probed'}
          </span>
          <span className={resourcePolicy.preferCpuFallback ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'}>
            {resourceSnapshot?.optixDetected
              ? 'OptiX GPU'
              : resourceSnapshot?.cudaDetected
              ? 'CUDA GPU'
              : 'Safe CPU Fallback'}
          </span>
          <span className="text-tc-muted">
            Max heavy: {resourcePolicy.maxConcurrentHeavyTasks} · Tier: {workloadEstimate.estimatedTier}
          </span>
          <span className="ml-auto text-tc-subtle truncate max-w-[260px]">
            Root: {workspaceRoot || 'none approved'}
          </span>
        </div>

        {(resourceError || workloadEstimate.warnings.length > 0 || protectedBlendBlocked) && (
          <div className="border-b border-tc-border bg-tc-panel px-4 py-1.5 space-y-1 text-[10.5px]">
            {protectedBlendBlocked && (
              <div className="flex items-center gap-1.5 text-amber-800 dark:text-amber-200">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                <span>
                  Protected production/LTON file detected (<code className="font-mono">{blendFileParam}</code>). Mutating Blender stages will pause for explicit overwrite authorization unless you switch to a working copy.
                </span>
              </div>
            )}
            {resourceError && (
              <div className="flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{resourceError}</span>
              </div>
            )}
            {workloadEstimate.warnings.map((w, i) => (
              <div key={i} className="flex items-center gap-1.5 text-tc-text-2">
                <AlertTriangle className="h-3 w-3 shrink-0 text-amber-700 dark:text-amber-400" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}

        {/* Section Tabs */}
        <div
          role="tablist"
          aria-label="Pipeline Builder sections"
          className="flex items-center gap-1 border-b border-tc-border bg-tc-panel px-4 pt-1.5 overflow-x-auto"
        >
          {(
            [
              { id: 'graph', label: 'Graph & Config', icon: Workflow, count: template.tasks.length },
              { id: 'gates', label: 'Quality Gates', icon: ShieldCheck, count: displayedGates.length },
              { id: 'artifacts', label: 'Artifacts', icon: Film, count: displayedArtifacts.length || unifiedSnap.pipelineArtifacts.length },
              { id: 'git', label: 'Git Review & Report', icon: GitBranch },
              { id: 'history', label: 'History', icon: History, count: unifiedSnap.pipelineRuns.length },
            ] as Array<{ id: PipelineTab; label: string; icon: React.ComponentType<{ className?: string }>; count?: number }>
          ).map(({ id, label, icon: Icon, count }) => {
            const selected = activeTab === id;
            return (
              <button
                key={id}
                role="tab"
                type="button"
                aria-selected={selected}
                onClick={() => setActiveTab(id)}
                className={`flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-1.5 text-[11.5px] font-medium transition-colors ${
                  selected
                    ? 'border-emerald-400 text-tc-text'
                    : 'border-transparent text-tc-muted hover:text-tc-text-2'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
                {typeof count === 'number' && (
                  <span className="font-mono text-[10px] text-tc-subtle tabular-nums">{count}</span>
                )}
              </button>
            );
          })}
        </div>

        {/* Tab Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          {activeTab === 'graph' && (
            <div className="space-y-4">
              {/* Visual DAG Levels */}
              <section className="rounded border border-tc-border bg-tc-panel p-3">
                <div className="mb-2.5 flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-tc-text-2">
                    <Layers className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                    <span>Execution Dependency Graph</span>
                  </div>
                  <span className="font-mono text-[10px] text-tc-subtle">
                    Origin: {executionOrigin === 'auto-cli' ? 'Automatic CLI' : 'Terminal'} (Shared Runtime)
                  </span>
                </div>

                {!graphValidation.valid ? (
                  <div className="rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-800 dark:text-red-200">
                    {graphValidation.errors.join(' ')}
                  </div>
                ) : (
                  <div className="flex items-stretch gap-2 overflow-x-auto pb-2">
                    {graphValidation.levels.map((levelIds, levelIdx) => (
                      <React.Fragment key={levelIdx}>
                        <div className="flex min-w-[205px] max-w-[240px] shrink-0 flex-col gap-2 rounded border border-tc-border bg-tc-canvas p-2">
                          <div className="flex items-center justify-between font-mono text-[9.5px] uppercase tracking-wider text-tc-subtle">
                            <span>Stage {levelIdx + 1}</span>
                            <span>{levelIds.length > 1 ? 'Parallel-safe check' : 'Serial'}</span>
                          </div>
                          {levelIds.map((taskId) => {
                            const task = taskById.get(taskId);
                            if (!task) return null;
                            const st = displayedRun?.taskStates[taskId];
                            const statusKey: PipelineTaskStatus = st?.status || 'pending';
                            const style = STATUS_STYLE[statusKey];
                            const isSelected = selectedTask?.id === taskId;
                            return (
                              <button
                                key={taskId}
                                type="button"
                                onClick={() => setSelectedTaskId(taskId)}
                                className={`flex flex-col gap-1.5 rounded border p-2 text-left transition-colors ${
                                  isSelected
                                    ? 'border-emerald-500/70 bg-tc-surface'
                                    : 'border-tc-border bg-tc-surface hover:border-tc-border-strong/60'
                                }`}
                              >
                                <div className="flex items-start justify-between gap-1.5">
                                  <span className="text-[11px] font-medium leading-tight text-tc-text">
                                    {task.label}
                                  </span>
                                  <span
                                    className={`shrink-0 rounded border px-1 py-0.5 font-mono text-[9px] uppercase ${style.cls}`}
                                  >
                                    {statusKey === 'running' && (
                                      <Loader2 className="mr-0.5 inline h-2.5 w-2.5 animate-spin" />
                                    )}
                                    {style.label}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-1 font-mono text-[9px] text-tc-muted">
                                  {task.requiredTools.length > 0
                                    ? task.requiredTools.map((tool) => (
                                        <span key={tool} className="rounded bg-tc-elevated/80 px-1 py-0.5 text-tc-text-2">
                                          {tool}
                                        </span>
                                      ))
                                    : (
                                      <span className="rounded bg-tc-elevated/60 px-1 py-0.5 text-tc-muted">
                                        control
                                      </span>
                                    )}
                                  {task.heavy && (
                                    <span className="rounded bg-orange-500/15 px-1 py-0.5 text-orange-700 dark:text-orange-300">
                                      heavy
                                    </span>
                                  )}
                                  {task.permissions.requiresApproval && (
                                    <span className="rounded bg-amber-500/15 px-1 py-0.5 text-amber-700 dark:text-amber-300">
                                      approval
                                    </span>
                                  )}
                                </div>
                                {st && (st.durationMs || st.attempts > 0) && (
                                  <div className="flex items-center justify-between font-mono text-[9.5px] text-tc-subtle tabular-nums">
                                    <span>Attempts: {st.attempts}</span>
                                    <span>{formatDuration(st.durationMs)}</span>
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>
                        {levelIdx < graphValidation.levels.length - 1 && (
                          <div className="flex shrink-0 items-center text-tc-subtle">
                            <ArrowRight className="h-4 w-4" />
                          </div>
                        )}
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </section>

              {/* Bottom Grid: Task Inspector + Parameters & Authorization */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                {/* Task Inspector */}
                <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2.5">
                  <div className="flex items-center justify-between border-b border-tc-border pb-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-tc-text">
                      <FileCode2 className="h-3.5 w-3.5 text-sky-700 dark:text-sky-400" />
                      <span>{selectedTask ? selectedTask.label : 'Select a stage'}</span>
                    </div>
                    {selectedTask && (
                      <span className="font-mono text-[10px] text-tc-subtle">{selectedTask.id}</span>
                    )}
                  </div>
                  {selectedTask ? (
                    <div className="space-y-2.5 text-[11px]">
                      <p className="text-tc-text-2">{selectedTask.description}</p>
                      <div className="grid grid-cols-2 gap-2 font-mono text-[10px]">
                        <div className="rounded border border-tc-border bg-tc-canvas p-2">
                          <div className="text-tc-subtle">Dependencies</div>
                          <div className="mt-0.5 text-tc-text-2">
                            {selectedTask.dependencies.length > 0 ? selectedTask.dependencies.join(', ') : 'none'}
                          </div>
                        </div>
                        <div className="rounded border border-tc-border bg-tc-canvas p-2">
                          <div className="text-tc-subtle">Timeout / Retries</div>
                          <div className="mt-0.5 text-tc-text-2 tabular-nums">
                            {Math.round(selectedTask.timeoutMs / 1000)}s · {selectedTask.retryPolicy.maxRetries} retry
                          </div>
                        </div>
                        <div className="rounded border border-tc-border bg-tc-canvas p-2">
                          <div className="text-tc-subtle">Failure Policy</div>
                          <div className="mt-0.5 text-tc-text-2">{selectedTask.failurePolicy}</div>
                        </div>
                        <div className="rounded border border-tc-border bg-tc-canvas p-2">
                          <div className="text-tc-subtle">Quality Gates</div>
                          <div className="mt-0.5 text-tc-text-2 tabular-nums">{selectedTask.validation.length}</div>
                        </div>
                      </div>
                      {selectedTask.condition && (
                        <div className="rounded border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1.5 font-mono text-[10px] text-cyan-800 dark:text-cyan-200">
                          Conditional:{' '}
                          {selectedTask.condition.requireInputParam
                            ? `runs when "${selectedTask.condition.requireInputParam}" is provided`
                            : `${selectedTask.condition.paramKey} == ${String(selectedTask.condition.equals)}`}
                        </div>
                      )}
                      {selectedTaskState?.skippedReason && (
                        <div className="rounded border border-tc-border bg-tc-elevated/50 px-2.5 py-1.5 text-[10.5px] text-tc-text-2">
                          {selectedTaskState.skippedReason}
                        </div>
                      )}
                      {selectedTaskState?.error && (
                        <div className="rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 font-mono text-[10px] text-red-800 dark:text-red-200">
                          {selectedTaskState.error}
                        </div>
                      )}
                      {selectedTaskState?.stdoutPreview && (
                        <div>
                          <div className="mb-1 font-mono text-[9.5px] uppercase text-tc-subtle">Output Preview</div>
                          <pre className="max-h-32 overflow-auto rounded border border-tc-border bg-tc-canvas p-2 font-mono text-[10px] text-emerald-800 dark:text-emerald-200/90 whitespace-pre-wrap">
                            {selectedTaskState.stdoutPreview}
                          </pre>
                        </div>
                      )}
                      {selectedTaskState?.stderrPreview && (
                        <div>
                          <div className="mb-1 font-mono text-[9.5px] uppercase text-tc-subtle">Stderr Preview</div>
                          <pre className="max-h-24 overflow-auto rounded border border-red-500/25 bg-tc-canvas p-2 font-mono text-[10px] text-red-800 dark:text-red-200/90 whitespace-pre-wrap">
                            {selectedTaskState.stderrPreview}
                          </pre>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-tc-subtle">Click any stage in the graph to inspect details.</p>
                  )}
                </section>

                {/* Parameters & Explicit Authorization */}
                <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2.5">
                  <div className="border-b border-tc-border pb-2 text-xs font-semibold text-tc-text">
                    Parameters & Safety Authorization
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {template.paramSchema.map((field) => {
                      const val = paramValues[field.key];
                      if (field.type === 'boolean') {
                        return (
                          <label
                            key={field.key}
                            className="sm:col-span-2 flex items-center gap-2 rounded border border-tc-border bg-tc-canvas px-2.5 py-2 text-[11px] text-tc-text-2 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={Boolean(val)}
                              onChange={(e) =>
                                setParamValues((prev) => ({ ...prev, [field.key]: e.target.checked }))
                              }
                              className="accent-emerald-500"
                            />
                            <span>{field.label}</span>
                          </label>
                        );
                      }
                      if (field.type === 'select' && field.options) {
                        return (
                          <label key={field.key} className="block space-y-1 text-[10.5px] text-tc-text-2">
                            <span>{field.label}</span>
                            <select
                              value={String(val ?? field.options[0])}
                              onChange={(e) =>
                                setParamValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                              }
                              className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1.5 font-mono text-[11px] text-tc-text outline-none focus:border-emerald-500/70"
                            >
                              {field.options.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          </label>
                        );
                      }
                      const wideField = field.key === 'commitMessage';
                      return (
                        <label
                          key={field.key}
                          className={`block space-y-1 text-[10.5px] text-tc-text-2 ${wideField ? 'sm:col-span-2' : ''}`}
                        >
                          <span>
                            {field.label}
                            {field.required && <span className="text-red-700 dark:text-red-400"> *</span>}
                          </span>
                          <input
                            type={field.type === 'number' ? 'number' : 'text'}
                            value={String(val ?? '')}
                            placeholder={field.placeholder}
                            onChange={(e) =>
                              setParamValues((prev) => ({
                                ...prev,
                                [field.key]: field.type === 'number' ? Number(e.target.value) : e.target.value,
                              }))
                            }
                            className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1.5 font-mono text-[11px] text-tc-text placeholder:text-tc-subtle outline-none focus:border-emerald-500/70"
                          />
                        </label>
                      );
                    })}
                  </div>

                  {blendFileParam && isProtectedBlendFile(blendFileParam) && (
                    <label className="flex items-start gap-2 rounded border border-amber-500/45 bg-amber-500/10 px-2.5 py-2 text-[10.5px] text-amber-800 dark:text-amber-100 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={confirmProductionOverwrite}
                        onChange={(e) => setConfirmProductionOverwrite(e.target.checked)}
                        className="mt-0.5 accent-amber-500"
                      />
                      <span>
                        Explicitly authorize modifying protected production/LTON file{' '}
                        <code className="font-mono">{blendFileParam}</code> (leave unchecked to enforce canon protection).
                      </span>
                    </label>
                  )}
                </section>
              </div>
            </div>
          )}

          {activeTab === 'gates' && (
            <section className="rounded border border-tc-border bg-tc-panel overflow-hidden">
              <div className="border-b border-tc-border bg-tc-panel px-3 py-2 text-xs font-semibold text-tc-text">
                Mandatory Quality Gates (Real Outputs Only)
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="border-b border-tc-border bg-tc-canvas font-mono text-[10px] uppercase text-tc-subtle">
                    <tr>
                      <th className="px-3 py-2">Stage</th>
                      <th className="px-3 py-2">Gate</th>
                      <th className="px-3 py-2">Kind</th>
                      <th className="px-3 py-2">Required</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Measured Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-tc-border">
                    {displayedGates.map((g, idx) => (
                      <tr key={`${g.taskId}_${g.gateId}_${idx}`} className="hover:bg-tc-inset">
                        <td className="px-3 py-2 font-mono text-[10.5px] text-tc-text-2">{g.taskId}</td>
                        <td className="px-3 py-2 text-tc-text">{g.label}</td>
                        <td className="px-3 py-2 font-mono text-[10px] text-tc-muted">{g.kind}</td>
                        <td className="px-3 py-2 font-mono text-[10px] text-tc-muted">
                          {g.required ? 'Yes' : 'Advisory'}
                        </td>
                        <td className="px-3 py-2">
                          {g.checkedAt === 0 ? (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-tc-muted">
                              <Clock className="h-3 w-3" /> Pending
                            </span>
                          ) : g.passed ? (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" /> PASS
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-red-700 dark:text-red-300">
                              <XCircle className="h-3 w-3" /> FAIL
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-tc-muted">{g.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {activeTab === 'artifacts' && (
            <section className="rounded border border-tc-border bg-tc-panel overflow-hidden">
              <div className="flex items-center justify-between border-b border-tc-border bg-tc-panel px-3 py-2">
                <span className="text-xs font-semibold text-tc-text">
                  {displayedRun ? 'Active Run Artifacts' : 'Unified Artifact Registry'}
                </span>
                <span className="font-mono text-[10px] text-tc-subtle">
                  Large media stays device-local (never cloud-synced)
                </span>
              </div>
              {(displayedRun ? displayedArtifacts : unifiedSnap.pipelineArtifacts).length === 0 ? (
                <div className="p-6 text-center text-xs text-tc-subtle">
                  No pipeline artifacts registered yet. Execute a pipeline through Companion Bridge v3.1.0 to verify real outputs.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[11px]">
                    <thead className="border-b border-tc-border bg-tc-canvas font-mono text-[10px] uppercase text-tc-subtle">
                      <tr>
                        <th className="px-3 py-2">Label</th>
                        <th className="px-3 py-2">Kind</th>
                        <th className="px-3 py-2">Path</th>
                        <th className="px-3 py-2">Size</th>
                        <th className="px-3 py-2">Verification</th>
                        <th className="px-3 py-2">Sync Policy</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-tc-border">
                      {(displayedRun ? displayedArtifacts : unifiedSnap.pipelineArtifacts).map((art) => (
                        <tr key={art.id} className="hover:bg-tc-inset">
                          <td className="px-3 py-2 text-tc-text">{art.label}</td>
                          <td className="px-3 py-2 font-mono text-[10px] text-tc-muted">{art.kind}</td>
                          <td className="px-3 py-2 font-mono text-[10.5px] text-tc-text-2">{art.filePath}</td>
                          <td className="px-3 py-2 font-mono text-[10.5px] text-tc-muted tabular-nums">
                            {formatBytes(art.sizeBytes)}
                          </td>
                          <td className="px-3 py-2 font-mono text-[10px] uppercase">
                            <span
                              className={
                                art.verificationStatus === 'verified'
                                  ? 'text-emerald-700 dark:text-emerald-300'
                                  : art.verificationStatus === 'missing'
                                  ? 'text-red-700 dark:text-red-300'
                                  : 'text-amber-700 dark:text-amber-300'
                              }
                            >
                              {art.verificationStatus}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-[10px] text-tc-muted">
                            {art.cloudSyncAllowed ? 'Sync Eligible' : 'Device-Local Only'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {activeTab === 'git' && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2.5">
                <div className="border-b border-tc-border pb-2 text-xs font-semibold text-tc-text">
                  Git Safety Review (Never Auto-Pushes)
                </div>
                {displayedRun?.gitReview ? (
                  <div className="space-y-2 text-[11px]">
                    <div className="font-mono text-[10.5px] text-tc-text-2">
                      Branch: <span className="text-emerald-700 dark:text-emerald-300">{displayedRun.gitReview.branch || 'unknown'}</span>
                      {' · '}
                      Committed: <span className={displayedRun.gitReview.committed ? 'text-emerald-700 dark:text-emerald-300' : 'text-tc-muted'}>
                        {displayedRun.gitReview.committed ? 'Yes (authorized)' : 'No'}
                      </span>
                    </div>
                    <div>
                      <div className="mb-1 font-mono text-[10px] uppercase text-tc-subtle">
                        Safe Stage Candidates ({displayedRun.gitReview.recommendedStageFiles.length})
                      </div>
                      <div className="rounded border border-tc-border bg-tc-canvas p-2 font-mono text-[10px] text-emerald-800 dark:text-emerald-200/90 max-h-28 overflow-auto">
                        {displayedRun.gitReview.recommendedStageFiles.length > 0
                          ? displayedRun.gitReview.recommendedStageFiles.join('\n')
                          : 'None'}
                      </div>
                    </div>
                    <div>
                      <div className="mb-1 font-mono text-[10px] uppercase text-amber-700 dark:text-amber-400">
                        Large Media Excluded ({displayedRun.gitReview.largeMediaExcluded.length})
                      </div>
                      <div className="rounded border border-amber-500/25 bg-tc-canvas p-2 font-mono text-[10px] text-amber-800 dark:text-amber-200/90 max-h-28 overflow-auto">
                        {displayedRun.gitReview.largeMediaExcluded.length > 0
                          ? displayedRun.gitReview.largeMediaExcluded.join('\n')
                          : 'None excluded'}
                      </div>
                    </div>
                    {displayedRun.gitReview.diffPreview && (
                      <div>
                        <div className="mb-1 font-mono text-[10px] uppercase text-tc-subtle">Diff Preview</div>
                        <pre className="rounded border border-tc-border bg-tc-canvas p-2 font-mono text-[10px] text-tc-text-2 max-h-40 overflow-auto whitespace-pre-wrap">
                          {displayedRun.gitReview.diffPreview}
                        </pre>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-tc-subtle">
                    No Git review recorded for this template yet. Run <span className="text-tc-text-2">Blender → FFmpeg → Git</span> to inspect working tree changes with automatic large-media exclusion.
                  </p>
                )}
              </section>

              <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2.5">
                <div className="flex items-center justify-between border-b border-tc-border pb-2">
                  <span className="text-xs font-semibold text-tc-text">Production Report</span>
                  {displayedRun?.reportMarkdown && (
                    <button
                      type="button"
                      onClick={handleDownloadReport}
                      className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] text-tc-text-2 hover:bg-tc-elevated"
                    >
                      <Download className="h-3 w-3" />
                      <span>Download .md</span>
                    </button>
                  )}
                </div>
                {displayedRun?.reportMarkdown ? (
                  <pre className="max-h-96 overflow-auto rounded border border-tc-border bg-tc-canvas p-2.5 font-mono text-[10px] leading-relaxed text-tc-text-2 whitespace-pre-wrap">
                    {displayedRun.reportMarkdown}
                  </pre>
                ) : (
                  <p className="text-xs text-tc-subtle">
                    Markdown production report will appear here after the pipeline completes its report stage.
                  </p>
                )}
              </section>
            </div>
          )}

          {activeTab === 'history' && (
            <section className="rounded border border-tc-border bg-tc-panel overflow-hidden">
              <div className="border-b border-tc-border bg-tc-panel px-3 py-2 text-xs font-semibold text-tc-text">
                Shared Pipeline Execution History (Terminal & Automatic CLI)
              </div>
              {unifiedSnap.pipelineRuns.length === 0 ? (
                <div className="p-6 text-center text-xs text-tc-subtle">
                  No pipeline runs recorded yet in this session.
                </div>
              ) : (
                <div className="divide-y divide-tc-border">
                  {unifiedSnap.pipelineRuns.map((run) => (
                    <button
                      key={run.id}
                      type="button"
                      onClick={() => {
                        setSelectedTemplateId(run.templateId);
                        setActiveRun(run);
                        setActiveTab('graph');
                      }}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-tc-inset"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-[11.5px] font-medium text-tc-text">
                          <span className="truncate">{run.templateName}</span>
                          <span className="font-mono text-[9.5px] uppercase text-tc-muted">
                            {run.origin}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[10px] text-tc-subtle">
                          {run.id} · {run.artifacts.length} artifacts · {run.gateResults.length} gate checks
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-3 font-mono text-[10px] tabular-nums">
                        <span className="text-tc-muted">{formatDuration(run.durationMs)}</span>
                        <span
                          className={
                            run.status === 'completed'
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : run.status === 'failed'
                              ? 'text-red-700 dark:text-red-300'
                              : 'text-amber-700 dark:text-amber-300'
                          }
                        >
                          {run.status}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </main>
    </div>
  );
};
