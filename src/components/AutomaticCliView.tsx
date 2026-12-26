import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Globe,
  History,
  Loader2,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  Workflow,
  Zap,
} from 'lucide-react';
import {
  AutoCliCycleRecord,
  AutoCliFatalErrorKind,
  AutoCliHeartbeat,
  AutoCliMode,
  AutoCliPauseReason,
  AutoCliRunLog,
  AutoCliStatus,
  AutoCliTabBadge,
  AutoCliTaskPlanStep,
  BridgeConfig,
  CliExecutionReport,
  ExecutionEngine,
  McpServerDef,
  ProviderConfig,
  ProviderId,
  ProviderStatus,
  TerminalSession,
  WorkspaceProject,
} from '../shared/types';
import {
  buildUnifiedOrchestratorContext,
  dispatchUnifiedHooks,
  executeCommandTask,
  getUnifiedReadinessSummary,
  getUnifiedRuntimeSnapshot,
  setRuntimeWorkspace,
  subscribeUnifiedRuntime,
  type UnifiedRuntimeSnapshot,
} from '../lib/extensions';
import {
  updateBrainConfigInRuntime,
} from '../lib/extensions/unifiedRuntime';
import { mapReasoningEffortForProvider, resolveBrainProfile } from '../lib/brain';
import { BrainConfigPanel } from './BrainConfigPanel';
import {
  buildAutoCliBrainRequestParams,
  buildBrainSystemPrompt,
  buildBrainUserPrompt,
  buildWorkspaceContextSummary,
  classifyFatalExecutorError,
  evaluateLoopTransition,
  isStreamStalled,
  parseBrainDecision,
  preflightAutoCliCheck,
  STALL_TIMEOUT_MS,
} from '../lib/autoCliEngine';
import {
  classifyEmptyBrainResponse,
  type BrainStreamDiagnostics,
} from '../lib/streamParsing';
import { bridgeExecHook, bridgeListTree, bridgeReadFile } from '../lib/bridgeClient';
import { streamLLM } from '../lib/llmClient';
import { getAvailableAlternateGeminiModels } from '../lib/geminiKeyPool';
import { getGlobalGeminiPool, subscribeGeminiFailover } from '../lib/geminiPoolStore';
import { getGlobalAiRouter } from '../lib/aiRouterStore';
import { isProviderReady } from '../lib/urlUtils';
import { pickDefaultFreeProvider } from '../lib/webLauncher';
import { AutoDispatchRequest, ClaudeCodeTerminal } from './ClaudeCodeTerminal';
import { ModelSwitcher } from './ModelSwitcher';
import { GeminiByokBanner } from './GeminiByokBanner';
import { PipelineBuilderView } from './PipelineBuilderView';
import { MissionControlView } from './MissionControlView';
import { ResearchBrowserView } from './ResearchBrowserView';
import { DeliveryDashboardView } from './DeliveryDashboardView';
import { selectPipelineTemplateForGoal } from '../lib/pipeline/index';

interface AutomaticCliViewProps {
  workspace: WorkspaceProject;
  workspaces: WorkspaceProject[];
  onSelectWorkspace: (wid: string) => void;
  onOpenLocalFolder: (mode?: 'workspace' | 'add-dir') => void;
  onUpdateWorkspace: (next: WorkspaceProject) => void;
  providers: ProviderConfig[];
  statuses: Record<string, ProviderStatus>;
  activeProviderId: ProviderId;
  activeModel: string;
  onSelectProviderModel: (pid: ProviderId, model: string) => void;
  onSyncProvider?: (pid: ProviderId) => Promise<void> | void;
  syncingProviderId?: ProviderId | null;
  onOpenSettings: (pid?: ProviderId) => void;
  session: TerminalSession;
  sessions: TerminalSession[];
  onUpdateSession: (next: TerminalSession) => void;
  onNewSession: (label?: string) => void;
  onSwitchSession: (sid: string) => void;
  onForkSession: () => void;
  bridge: BridgeConfig;
  userSignedIn?: boolean;
  mcpServers: McpServerDef[];
  onUpdateMcpServers: (next: McpServerDef[]) => void;
  runLogs: AutoCliRunLog[];
  onSaveRunLog: (log: AutoCliRunLog) => void;
  isActiveTab?: boolean;
  onTabBadgeChange?: (badge: AutoCliTabBadge) => void;
  externalBrainModelOverride?: { provider: ProviderId; model: string; nonce: number } | null;
  externalPipelineLaunch?: { templateId: string; nonce: number } | null;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const FREE_BRAIN_PROVIDERS: ProviderId[] = ['router', 'gemini', 'freellmapi', 'ollama'];

const PHASE_META: Record<AutoCliCycleRecord['phase'], { label: string; cls: string }> = {
  generating_prompt: {
    label: '1. Generating Prompt',
    cls: 'border-sky-500/40 bg-sky-500/12 text-sky-800 dark:text-sky-200',
  },
  awaiting_confirm: {
    label: 'Confirm Prompt',
    cls: 'border-amber-500/40 bg-amber-500/12 text-amber-800 dark:text-amber-200',
  },
  running_cli: {
    label: '2. Running in CLI',
    cls: 'border-emerald-500/40 bg-emerald-500/12 text-emerald-800 dark:text-emerald-200',
  },
  awaiting_approval: {
    label: 'Awaiting Approval',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200',
  },
  reviewing: {
    label: '3. Reviewing Output',
    cls: 'border-violet-500/40 bg-violet-500/12 text-violet-800 dark:text-violet-200',
  },
  next_fix: {
    label: 'Next Fix',
    cls: 'border-cyan-500/40 bg-cyan-500/12 text-cyan-800 dark:text-cyan-200',
  },
  done: {
    label: 'DONE',
    cls: 'border-emerald-500/50 bg-emerald-500/20 text-emerald-800 dark:text-emerald-200',
  },
  interrupted: {
    label: 'Interrupted',
    cls: 'border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-200',
  },
  error: {
    label: 'Error',
    cls: 'border-red-500/40 bg-red-500/12 text-red-800 dark:text-red-200',
  },
  stopped: {
    label: 'Stopped',
    cls: 'border-tc-border-strong bg-tc-elevated text-tc-text-2',
  },
};

export const AutomaticCliView: React.FC<AutomaticCliViewProps> = ({
  workspace,
  workspaces,
  onSelectWorkspace,
  onOpenLocalFolder,
  onUpdateWorkspace,
  providers,
  statuses,
  activeProviderId,
  activeModel,
  onSelectProviderModel,
  onSyncProvider,
  syncingProviderId,
  onOpenSettings,
  session,
  sessions,
  onUpdateSession,
  onNewSession,
  onSwitchSession,
  onForkSession,
  bridge,
  userSignedIn = false,
  mcpServers,
  onUpdateMcpServers,
  runLogs,
  onSaveRunLog,
  isActiveTab = true,
  onTabBadgeChange,
  externalBrainModelOverride,
  externalPipelineLaunch,
  onToast,
}) => {
  const defaultBrain = useMemo(
    () => pickDefaultFreeProvider(providers, undefined, undefined, { bridgeConnected: bridge.connected }),
    [providers, bridge.connected]
  );

  const [brainProviderId, setBrainProviderId] = useState<ProviderId>(defaultBrain.provider.id);
  const [brainModel, setBrainModel] = useState<string>(defaultBrain.model || 'auto');
  const [goal, setGoal] = useState('');
  const [steeringNote, setSteeringNote] = useState('');
  const [maxCycles, setMaxCycles] = useState<number>(5);
  const [loopMode, setLoopMode] = useState<AutoCliMode>('full-auto');

  const [status, setStatus] = useState<AutoCliStatus>('idle');
  const [pauseReason, setPauseReason] = useState<AutoCliPauseReason>(null);
  const [statusWarning, setStatusWarning] = useState<string | null>(null);
  const [finalSummary, setFinalSummary] = useState<string | null>(null);
  const [cycles, setCycles] = useState<AutoCliCycleRecord[]>([]);
  const [currentCycle, setCurrentCycle] = useState<number>(0);
  const [pendingConfirmPrompt, setPendingConfirmPrompt] = useState('');
  const [pendingVerificationHint, setPendingVerificationHint] = useState<string | undefined>(undefined);
  const [expandedCycles, setExpandedCycles] = useState<Record<number, boolean>>({});
  const [showHistory, setShowHistory] = useState(false);

  const [leftOpen, setLeftOpen] = useState(true);
  const [leftWidth, setLeftWidth] = useState(390);
  const [subView, setSubView] = useState<'orchestrator' | 'brain' | 'mission-control' | 'pipelines' | 'research' | 'delivery'>('orchestrator');
  const [pipelineLaunchTemplateId, setPipelineLaunchTemplateId] = useState<string | undefined>(undefined);
  const [autoDispatch, setAutoDispatch] = useState<AutoDispatchRequest | null>(null);
  const [externalAbortNonce, setExternalAbortNonce] = useState(0);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [brainStreamPreview, setBrainStreamPreview] = useState('');
  const [brainElapsedSec, setBrainElapsedSec] = useState(0);
  const [brainStalled, setBrainStalled] = useState(false);
  const [cliHeartbeat, setCliHeartbeat] = useState<AutoCliHeartbeat | null>(null);
  const [unseenDone, setUnseenDone] = useState(false);
  const [unifiedSnap, setUnifiedSnap] = useState<UnifiedRuntimeSnapshot>(() => getUnifiedRuntimeSnapshot());
  const [taskPlanSteps, setTaskPlanSteps] = useState<AutoCliTaskPlanStep[]>([]);
  const [lastRoutedSkills, setLastRoutedSkills] = useState<string[]>([]);
  const [activeTargetAgent, setActiveTargetAgent] = useState<string | null>(null);
  const [activeTargetCommand, setActiveTargetCommand] = useState<{
    command: string;
    args?: string;
    status: string;
  } | null>(null);
  const [fatalErrorInfo, setFatalErrorInfo] = useState<{
    kind: AutoCliFatalErrorKind;
    message: string;
    engine: ExecutionEngine;
    cycle: number;
  } | null>(null);
  const lastBrainOverrideNonceRef = useRef<number>(0);
  const lastPipelineLaunchNonceRef = useRef<number>(0);

  useEffect(() => {
    return subscribeUnifiedRuntime((next) => setUnifiedSnap(next));
  }, []);

  const runtimeReadiness = useMemo(
    () => getUnifiedReadinessSummary(unifiedSnap),
    [unifiedSnap]
  );

  const matchedPipelineTemplate = useMemo(
    () => (goal.trim() ? selectPipelineTemplateForGoal(goal) : undefined),
    [goal]
  );

  // Mutable refs for safe async loop coordination without stale closures
  const brainAbortRef = useRef<AbortController | null>(null);
  const brainStartedAtRef = useRef<number>(0);
  const brainLastEventAtRef = useRef<number>(0);
  const retryingStepRef = useRef<boolean>(false);
  const isRetryingRef = useRef<boolean>(false);
  const isStartingRef = useRef<boolean>(false);
  const runGenerationRef = useRef<number>(0);
  const isActiveTabRef = useRef<boolean>(isActiveTab);
  isActiveTabRef.current = isActiveTab;
  const pauseRequestedRef = useRef(false);
  const stopRequestedRef = useRef(false);
  const consecutiveErrorsRef = useRef(0);
  const lastPromptSentRef = useRef<string | undefined>(undefined);
  const steeringNoteRef = useRef(steeringNote);
  steeringNoteRef.current = steeringNote;
  const maxCyclesRef = useRef(maxCycles);
  maxCyclesRef.current = maxCycles;
  const loopModeRef = useRef(loopMode);
  loopModeRef.current = loopMode;
  const cyclesRef = useRef<AutoCliCycleRecord[]>(cycles);
  cyclesRef.current = cycles;
  const statusRef = useRef<AutoCliStatus>(status);
  statusRef.current = status;
  const activeRunIdRef = useRef<string | null>(activeRunId);
  activeRunIdRef.current = activeRunId;
  const pendingCliResolveRef = useRef<{
    dispatchId: string;
    cycle: number;
    prompt: string;
    verificationHint?: string;
    steeringNoteUsed?: string;
  } | null>(null);

  const brainProvider = useMemo(
    () => providers.find((p) => p.id === brainProviderId) || providers[0],
    [providers, brainProviderId]
  );
  const brainReady = isProviderReady(brainProvider, bridge.connected);
  const freeLlmReady = Boolean(
    bridge.connected || providers.find((p) => p.id === 'freellmapi')?.modelsSynced
  );

  // Resizable left Brain panel
  const draggingRef = useRef(false);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current) return;
      const clamped = Math.min(620, Math.max(300, e.clientX - 4));
      setLeftWidth(clamped);
    };
    const onUp = () => {
      draggingRef.current = false;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // Clear unseenDone badge once the user opens the Automatic CLI tab
  useEffect(() => {
    if (isActiveTab && unseenDone) {
      setUnseenDone(false);
    }
  }, [isActiveTab, unseenDone]);

  // Apply external Brain model switch triggered from the global amber Gemini banner
  useEffect(() => {
    if (!externalBrainModelOverride || externalBrainModelOverride.nonce === lastBrainOverrideNonceRef.current) {
      return;
    }
    lastBrainOverrideNonceRef.current = externalBrainModelOverride.nonce;
    setBrainProviderId(externalBrainModelOverride.provider);
    setBrainModel(externalBrainModelOverride.model);
  }, [externalBrainModelOverride]);

  // Open a specific pipeline template triggered externally (e.g., from Anime Studio)
  useEffect(() => {
    if (!externalPipelineLaunch || externalPipelineLaunch.nonce === lastPipelineLaunchNonceRef.current) {
      return;
    }
    lastPipelineLaunchNonceRef.current = externalPipelineLaunch.nonce;
    setPipelineLaunchTemplateId(externalPipelineLaunch.templateId);
    setSubView('pipelines');
  }, [externalPipelineLaunch]);

  // Report compact live status pill to the top-bar Automatic CLI nav tab
  useEffect(() => {
    onTabBadgeChange?.({
      status,
      cycle: currentCycle,
      maxCycles,
      waitingApproval: status === 'awaiting_approval',
      unseenDone,
      isStalled: Boolean(brainStalled || cliHeartbeat?.isStalled),
    });
  }, [status, currentCycle, maxCycles, unseenDone, brainStalled, cliHeartbeat?.isStalled, onTabBadgeChange]);

  // 60s stall watchdog for Brain requests
  useEffect(() => {
    if (status !== 'generating_prompt' && status !== 'reviewing') {
      setBrainStalled(false);
      return;
    }
    if (!brainStartedAtRef.current) brainStartedAtRef.current = Date.now();
    if (!brainLastEventAtRef.current) brainLastEventAtRef.current = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      setBrainElapsedSec(Math.max(0, Math.floor((now - brainStartedAtRef.current) / 1000)));
      setBrainStalled(isStreamStalled(brainLastEventAtRef.current, now, STALL_TIMEOUT_MS));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status]);

  // Abort any in-flight Brain call only on real app unmount (tab stays mounted via CSS hidden)
  useEffect(() => {
    return () => {
      stopRequestedRef.current = true;
      brainAbortRef.current?.abort();
    };
  }, []);

  // Record Gemini key failover events directly inside the active cycle card
  useEffect(() => {
    return subscribeGeminiFailover((ev) => {
      const s = statusRef.current;
      if (s !== 'generating_prompt' && s !== 'running_cli' && s !== 'reviewing' && s !== 'awaiting_approval') {
        return;
      }
      const line = ev.toLabel
        ? `Switched Gemini key ${ev.fromLabel} → ${ev.toLabel}${ev.status ? ` (${ev.status})` : ''}`
        : ev.reason;
      setCycles((prev) => {
        if (prev.length === 0) return prev;
        const activeCycleNum = pendingCliResolveRef.current?.cycle || prev[prev.length - 1].cycle;
        const next = prev.map((c) => {
          if (c.cycle !== activeCycleNum) return c;
          const existing = c.keySwitchEvents || [];
          return { ...c, keySwitchEvents: [...existing.slice(-7), line] };
        });
        cyclesRef.current = next;
        return next;
      });
    });
  }, []);

  const persistSnapshot = useCallback(
    (
      nextStatus: AutoCliStatus,
      nextCycles: AutoCliCycleRecord[],
      nextPauseReason: AutoCliPauseReason = null,
      nextFinalSummary?: string
    ) => {
      const id = activeRunIdRef.current || `autorun_${Date.now()}`;
      activeRunIdRef.current = id;
      setActiveRunId(id);
      const log: AutoCliRunLog = {
        id,
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        workspaceSource: workspace.source === 'local' ? 'local' : 'virtual',
        workspacePath: workspace.source === 'local' ? workspace.localPath : undefined,
        goal: goal.trim(),
        brainProvider: brainProviderId,
        brainModel,
        executorEngine: session.engine || 'tricode',
        executorProvider: activeProviderId,
        executorModel: activeModel,
        mode: loopModeRef.current,
        maxCycles: maxCyclesRef.current,
        status: nextStatus,
        pauseReason: nextPauseReason,
        finalSummary: nextFinalSummary,
        cycles: nextCycles,
        createdAt: Number(id.split('_')[1]) || Date.now(),
        updatedAt: Date.now(),
      };
      onSaveRunLog(log);
    },
    [
      workspace.id,
      workspace.name,
      workspace.source,
      workspace.localPath,
      goal,
      brainProviderId,
      brainModel,
      session.engine,
      activeProviderId,
      activeModel,
      onSaveRunLog,
    ]
  );

  const gatherWorkspaceContext = useCallback(async () => {
    let fileList: string[] = Object.keys(workspace.files || {});
    let claudeMdContent: string | undefined = workspace.files?.['CLAUDE.md'];

    if (workspace.source === 'local' && workspace.localPath && bridge.connected) {
      try {
        const listed = await bridgeListTree(bridge, workspace.localPath, false);
        if (Array.isArray(listed.files)) {
          fileList = listed.files;
        }
      } catch {
        // fallback cleanly to cached list
      }
      try {
        const md = await bridgeReadFile(bridge, 'CLAUDE.md', workspace.localPath);
        if (typeof md === 'string' && md.trim()) {
          claudeMdContent = md;
        }
      } catch {
        // CLAUDE.md optional
      }
    }

    return buildWorkspaceContextSummary({ workspace, fileList, claudeMdContent });
  }, [workspace, bridge]);

  const callBrainForDecision = useCallback(
    async (
      cycleNum: number,
      latestReport?: CliExecutionReport
    ): Promise<{ ok: boolean; raw: string; error?: string; diagnostics?: BrainStreamDiagnostics }> => {
      const wsContext = await gatherWorkspaceContext();
      setRuntimeWorkspace(workspace.id);
      const freshSnap = getUnifiedRuntimeSnapshot();
      const rtCtx = buildUnifiedOrchestratorContext({
        goal,
        workspaceId: workspace.id,
        origin: 'auto-cli',
        snapshot: freshSnap,
      });
      setLastRoutedSkills(rtCtx.routedSkillNames);
      const note = steeringNoteRef.current.trim();
      const userPrompt = buildBrainUserPrompt({
        goal,
        workspaceContext: wsContext,
        runtimeContext: rtCtx.contextText,
        cycleNumber: cycleNum,
        maxCycles: maxCyclesRef.current,
        priorCycles: cyclesRef.current.filter((c) => c.cycle < cycleNum),
        latestReport,
        steeringNote: note || undefined,
      });

      // Abort any prior in-flight Brain request before launching a new one
      if (brainAbortRef.current) {
        brainAbortRef.current.abort();
      }
      const controller = new AbortController();
      brainAbortRef.current = controller;
      brainStartedAtRef.current = Date.now();
      brainLastEventAtRef.current = Date.now();
      setBrainElapsedSec(0);
      setBrainStalled(false);
      let output = '';
      let errText: string | undefined;
      const diag: BrainStreamDiagnostics = {
        providerId: brainProviderId,
        model: brainModel,
        sawMeta: false,
        sawDone: false,
        sawText: false,
        sawThinking: false,
        thinkingChars: 0,
        toolCallCount: 0,
      };
      setBrainStreamPreview('');

      try {
        const activeBrainCfg = {
          ...freshSnap.brainConfig,
          selectedProvider: brainProviderId,
          selectedModel: brainModel,
        };
        const brainReq = buildAutoCliBrainRequestParams({
          brainConfig: activeBrainCfg,
          customProfiles: freshSnap.customBrainProfiles,
          goal,
          userPrompt,
        });
        await streamLLM(
          brainProvider,
          brainReq,
          {
            signal: controller.signal,
            onEvent: (ev) => {
              brainLastEventAtRef.current = Date.now();
              setBrainStalled(false);
              if (ev.type === 'meta') {
                diag.sawMeta = true;
                if (ev.servedByProvider) diag.servedProvider = ev.servedByProvider;
                if (ev.servedByModel || ev.model) diag.servedModel = ev.servedByModel || ev.model;
                if (ev.routedVia) diag.transport = ev.routedVia;
              } else if (ev.type === 'thinking') {
                diag.sawThinking = true;
                diag.thinkingChars += ev.delta.length;
              } else if (ev.type === 'text') {
                if (ev.delta) diag.sawText = true;
                output += ev.delta;
                setBrainStreamPreview(output.slice(-600));
              } else if (ev.type === 'tool_call') {
                diag.toolCallCount += 1;
              } else if (ev.type === 'done') {
                diag.sawDone = true;
                if (ev.servedByProvider) diag.servedProvider = ev.servedByProvider;
                if (ev.servedByModel || ev.model) diag.servedModel = ev.servedByModel || ev.model;
                if (ev.finishReason) diag.finishReason = ev.finishReason;
              } else if (ev.type === 'error') {
                const retryNote = ev.retryAfter ? ` (Retry-After: ${ev.retryAfter})` : '';
                const baseMsg = `${ev.message}${retryNote}`;
                const msg = ev.hint && ev.hint !== ev.message ? `${baseMsg}\n${ev.hint}` : baseMsg;
                errText = msg;
                diag.errorMessage = msg;
                diag.errorStatus = ev.status;
                diag.errorCode = ev.code;
              }
            },
          },
          { bridge, allProviders: providers, resetOnMidStreamFailover: true }
        );
      } catch (err) {
        if (controller.signal.aborted) {
          return { ok: false, raw: output, error: 'ABORTED', diagnostics: diag };
        }
        errText = err instanceof Error ? err.message : String(err);
        diag.errorMessage = errText;
      } finally {
        if (brainAbortRef.current === controller) {
          brainAbortRef.current = null;
        }
        setBrainStalled(false);
        setBrainStreamPreview('');
      }

      if (controller.signal.aborted) {
        return { ok: false, raw: output, error: 'ABORTED', diagnostics: diag };
      }
      if (!output.trim()) {
        const classified = classifyEmptyBrainResponse(diag);
        return {
          ok: false,
          raw: '',
          error: errText || classified.message,
          diagnostics: diag,
        };
      }
      return { ok: true, raw: output, error: errText, diagnostics: diag };
    },
    [brainProvider, brainProviderId, brainModel, bridge, providers, gatherWorkspaceContext, goal, workspace.id]
  );

  const dispatchPromptToCli = useCallback(
    (cycleNum: number, promptText: string, verificationHint?: string, steeringNoteUsed?: string) => {
      const dispatchId = `auto_c${cycleNum}_${Date.now()}`;
      const combinedPrompt = verificationHint
        ? `${promptText.trim()}\n\nVerification check: ${verificationHint.trim()}`
        : promptText.trim();

      lastPromptSentRef.current = promptText.trim();
      pendingCliResolveRef.current = {
        dispatchId,
        cycle: cycleNum,
        prompt: promptText.trim(),
        verificationHint,
        steeringNoteUsed,
      };

      setCycles((prev) => {
        const next = prev.map((c) =>
          c.cycle === cycleNum
            ? {
                ...c,
                phase: 'running_cli' as const,
                generatedPrompt: promptText.trim(),
                verificationHint,
                steeringNoteUsed,
              }
            : c
        );
        cyclesRef.current = next;
        persistSnapshot('running_cli', next);
        return next;
      });
      setExpandedCycles((prev) => ({ ...prev, [cycleNum]: true }));
      setStatus('running_cli');
      setPauseReason(null);
      setStatusWarning(null);
      setAutoDispatch({
        id: dispatchId,
        prompt: combinedPrompt,
        badge: `[Auto Cycle #${cycleNum} · from ${brainProviderId}:${brainModel}]`,
        cycleNumber: cycleNum,
      });
    },
    [brainProviderId, brainModel, persistSnapshot]
  );

  const runBrainStep = useCallback(
    async (cycleNum: number, latestReport?: CliExecutionReport, gen: number = runGenerationRef.current) => {
      if (gen !== runGenerationRef.current) return;
      if (stopRequestedRef.current) {
        setStatus('stopped');
        return;
      }

      if (cycleNum > maxCyclesRef.current) {
        const warn = `Reached max cycles (${maxCyclesRef.current}). Click "+3 More Cycles" to continue.`;
        setStatus('paused');
        setPauseReason('max_cycles');
        setStatusWarning(warn);
        persistSnapshot('paused', cyclesRef.current, 'max_cycles');
        return;
      }

      const phase: AutoCliCycleRecord['phase'] = latestReport ? 'reviewing' : 'generating_prompt';
      setStatus(latestReport ? 'reviewing' : 'generating_prompt');
      setCurrentCycle(cycleNum);
      setStatusWarning(null);
      setPauseReason(null);

      // Update or append cycle card
      setCycles((prev) => {
        let next: AutoCliCycleRecord[];
        if (latestReport) {
          // Mark previous cycle as reviewing before creating next if CONTINUE
          next = prev.map((c) =>
            c.cycle === cycleNum - 1 ? { ...c, phase: 'reviewing' as const } : c
          );
        } else {
          const exists = prev.some((c) => c.cycle === cycleNum);
          next = exists
            ? prev.map((c) => (c.cycle === cycleNum ? { ...c, phase: 'generating_prompt' as const } : c))
            : [
                ...prev,
                {
                  cycle: cycleNum,
                  phase,
                  brainProvider: brainProviderId,
                  brainModel,
                  generatedPrompt: '',
                  steeringNoteUsed: steeringNoteRef.current.trim() || undefined,
                  startedAt: Date.now(),
                },
              ];
        }
        cyclesRef.current = next;
        return next;
      });
      setExpandedCycles((prev) => ({ ...prev, [cycleNum]: true }));

      isRetryingRef.current = false;
      const brainRes = await callBrainForDecision(cycleNum, latestReport);
      if (gen !== runGenerationRef.current) return;
      if (retryingStepRef.current) {
        retryingStepRef.current = false;
        if (stopRequestedRef.current) {
          setStatus('stopped');
          setPauseReason(null);
          persistSnapshot('stopped', cyclesRef.current);
          return;
        }
        void runBrainStep(cycleNum, latestReport, gen);
        return;
      }
      if (stopRequestedRef.current || brainRes.error === 'ABORTED') {
        setStatus('stopped');
        setPauseReason(null);
        persistSnapshot('stopped', cyclesRef.current);
        return;
      }

      if (!brainRes.ok) {
        consecutiveErrorsRef.current += 1;
        const transition = evaluateLoopTransition({
          mode: loopModeRef.current,
          currentCycle: cycleNum,
          maxCycles: maxCyclesRef.current,
          previousPrompt: lastPromptSentRef.current,
          consecutiveErrors: consecutiveErrorsRef.current,
          pauseRequested: pauseRequestedRef.current,
          stopRequested: stopRequestedRef.current,
          fatalError: brainRes.error || 'Brain request failed.',
        });
        setStatus(transition.nextStatus);
        setPauseReason(transition.pauseReason);
        setStatusWarning(transition.warning || brainRes.error || 'Brain request failed.');
        setCycles((prev) => {
          const targetCycle = latestReport ? cycleNum - 1 : cycleNum;
          const next = prev.map((c) =>
            c.cycle === targetCycle
              ? { ...c, phase: 'error' as const, error: brainRes.error, completedAt: Date.now() }
              : c
          );
          cyclesRef.current = next;
          persistSnapshot(transition.nextStatus, next, transition.pauseReason);
          return next;
        });
        return;
      }

      const parsed = parseBrainDecision(brainRes.raw, brainRes.diagnostics);
      if (!parsed.ok || !parsed.decision) {
        consecutiveErrorsRef.current += 1;
        const errMsg = parsed.error || 'Invalid Brain JSON response.';
        const transition = evaluateLoopTransition({
          mode: loopModeRef.current,
          currentCycle: cycleNum,
          maxCycles: maxCyclesRef.current,
          previousPrompt: lastPromptSentRef.current,
          consecutiveErrors: consecutiveErrorsRef.current,
          pauseRequested: pauseRequestedRef.current,
          stopRequested: stopRequestedRef.current,
          fatalError: errMsg,
        });
        setStatus(transition.nextStatus);
        setPauseReason(transition.pauseReason);
        setStatusWarning(transition.warning || errMsg);
        setCycles((prev) => {
          const targetCycle = latestReport ? cycleNum - 1 : cycleNum;
          const next = prev.map((c) =>
            c.cycle === targetCycle
              ? { ...c, phase: 'error' as const, error: errMsg, completedAt: Date.now() }
              : c
          );
          cyclesRef.current = next;
          persistSnapshot(transition.nextStatus, next, transition.pauseReason);
          return next;
        });
        return;
      }

      // Reset consecutive errors on valid Brain JSON
      consecutiveErrorsRef.current = 0;
      const decision = parsed.decision;
      if (decision.target_agent) {
        setActiveTargetAgent(decision.target_agent);
      }
      let effectiveNextPrompt = decision.next_prompt;
      if (decision.status === 'CONTINUE' && decision.target_command) {
        const cmdRes = await executeCommandTask({
          input: `${decision.target_command}${decision.command_args ? ` ${decision.command_args}` : ''}`,
          origin: 'auto-cli',
          invokedBy: 'brain',
          model: brainModel,
          providerId: brainProviderId,
          permissionMode: unifiedSnap.permissionMode,
          readFile: (relPath) => workspace.files?.[relPath] ?? null,
          dryRun: true,
        });
        if (
          cmdRes.record.status === 'blocked' ||
          cmdRes.record.status === 'denied' ||
          cmdRes.record.status === 'error'
        ) {
          setActiveTargetCommand({
            command: decision.target_command,
            args: decision.command_args,
            status: cmdRes.record.status,
          });
          setStatusWarning(
            cmdRes.record.error ||
              `Blocked Brain command ${decision.target_command} (${cmdRes.record.status}).`
          );
          onToast(cmdRes.record.error || `Blocked ${decision.target_command}`, 'error');
        } else {
          setActiveTargetCommand({
            command: cmdRes.command?.command || decision.target_command,
            args: decision.command_args,
            status: 'ready',
          });
          if (cmdRes.expandedPrompt) {
            effectiveNextPrompt = cmdRes.expandedPrompt;
          }
          if (cmdRes.command?.linkedAgentName && !decision.target_agent) {
            setActiveTargetAgent(cmdRes.command.linkedAgentName);
          }
        }
      }
      if (decision.task_plan && decision.task_plan.length > 0) {
        setTaskPlanSteps(
          decision.task_plan.map((s) => ({
            id: s.id,
            title: s.title,
            description: s.description,
            agentName: s.agentName || decision.target_agent,
            dependsOn: s.dependsOn,
            skills: lastRoutedSkills.length > 0 ? lastRoutedSkills : undefined,
            status: 'pending' as const,
          }))
        );
      }
      const steeringUsed = steeringNoteRef.current.trim() || undefined;
      if (steeringUsed) {
        setSteeringNote('');
      }

      // Save review verdict on the previous cycle when reviewing
      if (latestReport) {
        setCycles((prev) => {
          const next = prev.map((c) =>
            c.cycle === cycleNum - 1
              ? {
                  ...c,
                  phase: decision.status === 'DONE' ? ('done' as const) : ('next_fix' as const),
                  reviewDecision: decision,
                  completedAt: Date.now(),
                }
              : c
          );
          cyclesRef.current = next;
          return next;
        });
      }

      const transition = evaluateLoopTransition({
        decision,
        mode: loopModeRef.current,
        currentCycle: cycleNum,
        maxCycles: maxCyclesRef.current,
        previousPrompt: lastPromptSentRef.current,
        consecutiveErrors: consecutiveErrorsRef.current,
        pauseRequested: pauseRequestedRef.current,
        stopRequested: stopRequestedRef.current,
      });

      if (transition.nextStatus === 'completed') {
        setStatus('completed');
        setPauseReason(null);
        setFinalSummary(decision.summary);
        if (!isActiveTabRef.current) {
          setUnseenDone(true);
        }
        setCycles((prev) => {
          const next = prev.map((c) =>
            c.cycle === (latestReport ? cycleNum - 1 : cycleNum)
              ? { ...c, phase: 'done' as const, reviewDecision: decision, completedAt: Date.now() }
              : c
          );
          cyclesRef.current = next;
          persistSnapshot('completed', next, null, decision.summary);
          return next;
        });
        void dispatchUnifiedHooks({
          origin: 'auto-cli',
          correlationId: `stop_auto_${activeRunIdRef.current || Date.now()}`,
          context: {
            event: 'Stop',
            sessionId: session.id,
            workspaceId: workspace.id,
            executionId: activeRunIdRef.current || undefined,
            permissionMode: unifiedSnap.permissionMode,
            payload: { summary: decision.summary, cycles: cycleNum },
          },
          allowExecution: Boolean(bridge.connected && workspace.localPath),
          requireTrust: true,
          runCommandHook: (hook, stdinJson, timeoutMs) =>
            bridgeExecHook(bridge, { root: workspace.localPath || bridge.cwd, command: hook.commandOrUrl, stdinJson, timeoutMs }),
        });
        onToast('Automatic CLI task completed!', 'success');
        return;
      }

      // Prepare Cycle #cycleNum card for next CLI prompt
      const newCard: AutoCliCycleRecord = {
        cycle: cycleNum,
        phase: transition.nextStatus === 'awaiting_confirm' ? 'awaiting_confirm' : 'generating_prompt',
        brainProvider: brainProviderId,
        brainModel,
        generatedPrompt: decision.next_prompt,
        verificationHint: decision.verification_hint,
        steeringNoteUsed: steeringUsed,
        startedAt: Date.now(),
      };
      setCycles((prev) => {
        const exists = prev.some((c) => c.cycle === cycleNum);
        const next = exists
          ? prev.map((c) => (c.cycle === cycleNum ? { ...c, ...newCard } : c))
          : [...prev, newCard];
        cyclesRef.current = next;
        return next;
      });
      setExpandedCycles((prev) => ({ ...prev, [cycleNum]: true }));

      if (transition.warning) {
        setStatusWarning(transition.warning);
      }

      if (transition.nextStatus === 'paused') {
        setPendingConfirmPrompt(decision.next_prompt);
        setPendingVerificationHint(decision.verification_hint);
        setStatus('paused');
        setPauseReason(transition.pauseReason);
        persistSnapshot('paused', cyclesRef.current, transition.pauseReason);
        return;
      }

      if (transition.nextStatus === 'awaiting_confirm') {
        setPendingConfirmPrompt(decision.next_prompt);
        setPendingVerificationHint(decision.verification_hint);
        setStatus('awaiting_confirm');
        setPauseReason(null);
        persistSnapshot('awaiting_confirm', cyclesRef.current);
        return;
      }

      if (transition.shouldDispatchCli) {
        dispatchPromptToCli(cycleNum, effectiveNextPrompt, decision.verification_hint, steeringUsed);
      }
    },
    [
      brainProviderId,
      brainModel,
      callBrainForDecision,
      dispatchPromptToCli,
      onToast,
      persistSnapshot,
    ]
  );

  // Called by ClaudeCodeTerminal whenever an auto-dispatched turn finishes
  const handleAutoDispatchComplete = useCallback(
    (dispatchId: string, report: CliExecutionReport) => {
      const pending = pendingCliResolveRef.current;
      if (!pending || pending.dispatchId !== dispatchId) return;
      pendingCliResolveRef.current = null;
      setCliHeartbeat(null);

      if (retryingStepRef.current) {
        retryingStepRef.current = false;
        dispatchPromptToCli(
          pending.cycle,
          pending.prompt,
          pending.verificationHint,
          pending.steeringNoteUsed
        );
        return;
      }

      const fatalClass = classifyFatalExecutorError(report);

      setCycles((prev) => {
        const next = prev.map((c) =>
          c.cycle === pending.cycle
            ? {
                ...c,
                executionReport: report,
                livePhaseLabel: undefined,
                error: fatalClass.fatal ? fatalClass.message : c.error,
                phase: report.aborted
                  ? ('stopped' as const)
                  : fatalClass.fatal || report.exitError
                  ? ('error' as const)
                  : ('reviewing' as const),
              }
            : c
        );
        cyclesRef.current = next;
        persistSnapshot(
          report.aborted ? 'stopped' : fatalClass.fatal ? 'paused_error' : 'reviewing',
          next,
          fatalClass.fatal ? 'fatal_executor_error' : null
        );
        return next;
      });

      if (stopRequestedRef.current || report.aborted) {
        setStatus('stopped');
        setPauseReason(null);
        setFatalErrorInfo(null);
        return;
      }

      if (pauseRequestedRef.current) {
        setStatus('paused');
        setPauseReason('user_paused');
        setStatusWarning('Paused cleanly after CLI step. Click Resume to let the Brain review.');
        return;
      }

      // Immediately pause on fatal executor errors (ECONNREFUSED, Gemini exhaustion/503, auth errors)
      // — NEVER feed the failure back to the Brain to invent another retry cycle!
      if (fatalClass.fatal && fatalClass.message) {
        const transition = evaluateLoopTransition({
          mode: loopModeRef.current,
          currentCycle: pending.cycle,
          maxCycles: maxCyclesRef.current,
          previousPrompt: lastPromptSentRef.current,
          consecutiveErrors: consecutiveErrorsRef.current + 1,
          pauseRequested: pauseRequestedRef.current,
          stopRequested: stopRequestedRef.current,
          fatalError: fatalClass.message,
          fatalExecutorError: true,
        });
        setStatus(transition.nextStatus);
        setPauseReason(transition.pauseReason);
        setStatusWarning(transition.warning || fatalClass.message);
        setFatalErrorInfo({
          kind: fatalClass.kind || 'unknown',
          message: fatalClass.message,
          engine: report.engine,
          cycle: pending.cycle,
        });
        persistSnapshot(transition.nextStatus, cyclesRef.current, transition.pauseReason);
        onToast(`Auto CLI paused on fatal error in Cycle #${pending.cycle}.`, 'error');
        return;
      }

      if (report.exitError) {
        consecutiveErrorsRef.current += 1;
        if (consecutiveErrorsRef.current >= 2) {
          setStatus('paused');
          setPauseReason('consecutive_errors');
          setStatusWarning(`Auto-paused after 2 consecutive CLI errors: ${report.exitError}`);
          persistSnapshot('paused', cyclesRef.current, 'consecutive_errors');
          return;
        }
      } else {
        consecutiveErrorsRef.current = 0;
      }

      setFatalErrorInfo(null);
      // Feed Execution Report straight back to the Brain for Cycle #N+1 review
      void runBrainStep(pending.cycle + 1, report);
    },
    [onToast, persistSnapshot, runBrainStep]
  );

  const handleHeartbeatChange = useCallback((hb: AutoCliHeartbeat) => {
    setCliHeartbeat(hb.isRunning ? hb : null);
    const activeCycleNum = pendingCliResolveRef.current?.cycle;
    if (!activeCycleNum || !hb.isRunning) return;
    setCycles((prev) => {
      const target = prev.find((c) => c.cycle === activeCycleNum);
      if (!target || target.livePhaseLabel === hb.phaseLabel) return prev;
      const next = prev.map((c) =>
        c.cycle === activeCycleNum ? { ...c, livePhaseLabel: hb.phaseLabel } : c
      );
      cyclesRef.current = next;
      return next;
    });
  }, []);

  const handleStallRetry = useCallback(() => {
    retryingStepRef.current = true;
    setExternalAbortNonce((n) => n + 1);
    onToast('Retrying stalled CLI step…', 'info');
  }, [onToast]);

  const handleApprovalStateChange = useCallback((waiting: boolean) => {
    if (waiting && statusRef.current === 'running_cli') {
      setStatus('awaiting_approval');
      setCycles((prev) => {
        const cur = pendingCliResolveRef.current?.cycle;
        if (!cur) return prev;
        const next = prev.map((c) =>
          c.cycle === cur ? { ...c, phase: 'awaiting_approval' as const, livePhaseLabel: 'Waiting for approval…' } : c
        );
        cyclesRef.current = next;
        return next;
      });
    } else if (!waiting && statusRef.current === 'awaiting_approval') {
      setStatus('running_cli');
      setCycles((prev) => {
        const cur = pendingCliResolveRef.current?.cycle;
        if (!cur) return prev;
        const next = prev.map((c) =>
          c.cycle === cur ? { ...c, phase: 'running_cli' as const, livePhaseLabel: 'Resuming execution…' } : c
        );
        cyclesRef.current = next;
        return next;
      });
    }
  }, []);

  const handleStartLoop = () => {
    if (isStartingRef.current || isBusy) {
      return;
    }
    if (!goal.trim()) {
      onToast('Enter a Master Task / Goal first.', 'info');
      return;
    }
    if (!brainReady) {
      onToast(`Configure ${brainProvider.label} first or switch Brain to FreeLLMAPI.`, 'error');
      return;
    }

    const preflight = preflightAutoCliCheck({
      brainProvider: brainProviderId,
      brainModel,
      executorEngine: session.engine || 'tricode',
      executorProvider: activeProviderId,
      executorModel: activeModel,
      geminiPool: getGlobalGeminiPool(),
      aiRouter: getGlobalAiRouter(),
      bridge,
    });
    if (!preflight.ok) {
      const warnText = preflight.warnings.join(' ');
      setStatusWarning(`Pre-flight warning: ${warnText}`);
      onToast(preflight.blockedReason || 'Pre-flight check failed.', 'error');
      return;
    }

    const startGen = ++runGenerationRef.current;
    isStartingRef.current = true;
    stopRequestedRef.current = false;
    pauseRequestedRef.current = false;
    consecutiveErrorsRef.current = 0;
    lastPromptSentRef.current = undefined;
    pendingCliResolveRef.current = null;
    setFatalErrorInfo(null);

    const newRunId = `autorun_${Date.now()}`;
    activeRunIdRef.current = newRunId;
    setActiveRunId(newRunId);
    setCycles([]);
    cyclesRef.current = [];
    setFinalSummary(null);
    setStatusWarning(null);
    setPauseReason(null);
    setPendingConfirmPrompt('');
    setTaskPlanSteps([]);
    setLastRoutedSkills([]);
    setActiveTargetAgent(null);
    setActiveTargetCommand(null);
    setCurrentCycle(1);

    const trimmedGoal = goal.trim();
    if (trimmedGoal.startsWith('/')) {
      void (async () => {
        try {
          const cmdRes = await executeCommandTask({
            input: trimmedGoal,
            origin: 'auto-cli',
            invokedBy: 'user',
            model: activeModel,
            providerId: activeProviderId,
            permissionMode: getUnifiedRuntimeSnapshot().permissionMode,
            readFile: (relPath) => workspace.files?.[relPath] ?? null,
            dryRun: true,
          });
          if (startGen !== runGenerationRef.current || stopRequestedRef.current) return;
          if (
            cmdRes.record.status === 'blocked' ||
            cmdRes.record.status === 'denied' ||
            cmdRes.record.status === 'error'
          ) {
            setActiveTargetCommand({
              command: cmdRes.record.commandName,
              args: cmdRes.record.rawArgs || undefined,
              status: cmdRes.record.status,
            });
            setStatusWarning(cmdRes.record.error || `Command ${cmdRes.record.commandName} blocked.`);
            setStatus('paused');
            onToast(cmdRes.record.error || 'Slash command blocked.', 'error');
            return;
          }
          setActiveTargetCommand({
            command: cmdRes.command?.command || cmdRes.record.commandName,
            args: cmdRes.record.rawArgs || undefined,
            status: 'dispatched',
          });
          if (cmdRes.record.activatedSkills.length > 0) {
            setLastRoutedSkills(cmdRes.record.activatedSkills);
          }
          if (cmdRes.command?.linkedAgentName) {
            setActiveTargetAgent(cmdRes.command.linkedAgentName);
          }
          dispatchPromptToCli(1, cmdRes.expandedPrompt || trimmedGoal);
        } finally {
          isStartingRef.current = false;
        }
      })();
      return;
    }

    void (async () => {
      try {
        const hookRes = await dispatchUnifiedHooks({
          origin: 'auto-cli',
          correlationId: `ups_auto_${newRunId}`,
          context: {
            event: 'UserPromptSubmit',
            sessionId: session.id,
            workspaceId: workspace.id,
            executionId: newRunId,
            permissionMode: getUnifiedRuntimeSnapshot().permissionMode,
            payload: { goal: trimmedGoal },
          },
          allowExecution: Boolean(bridge.connected && workspace.localPath),
          requireTrust: true,
          runCommandHook: (hook, stdinJson, timeoutMs) =>
            bridgeExecHook(bridge, { root: workspace.localPath || bridge.cwd, command: hook.commandOrUrl, stdinJson, timeoutMs }),
        });
        if (startGen !== runGenerationRef.current || stopRequestedRef.current) return;
        if (hookRes.blocked || hookRes.stopped) {
          const msg = hookRes.blockReason || 'Goal blocked by UserPromptSubmit hook.';
          setStatusWarning(msg);
          setStatus('paused');
          onToast(msg, 'error');
          return;
        }
        void runBrainStep(1, undefined, startGen);
      } finally {
        isStartingRef.current = false;
      }
    })();
  };

  const handlePause = () => {
    pauseRequestedRef.current = true;
    setStatusWarning('Pause requested — finishing the active step cleanly.');
    onToast('Pausing after the active step finishes.', 'info');
  };

  const handleResume = () => {
    if (isStartingRef.current || isRetryingRef.current) return;
    if (
      statusRef.current === 'generating_prompt' ||
      statusRef.current === 'running_cli' ||
      statusRef.current === 'awaiting_approval' ||
      statusRef.current === 'reviewing'
    ) {
      return;
    }

    isRetryingRef.current = true;
    runGenerationRef.current += 1;
    const nextGen = runGenerationRef.current;
    retryingStepRef.current = false;
    if (brainAbortRef.current) {
      brainAbortRef.current.abort();
      brainAbortRef.current = null;
    }

    pauseRequestedRef.current = false;
    stopRequestedRef.current = false;
    consecutiveErrorsRef.current = 0;
    setStatusWarning(null);
    setFatalErrorInfo(null);

    if (pendingConfirmPrompt.trim() && (pauseReason === 'duplicate_prompt' || status === 'awaiting_confirm')) {
      isRetryingRef.current = false;
      const targetCycle = Math.max(1, currentCycle);
      dispatchPromptToCli(targetCycle, pendingConfirmPrompt, pendingVerificationHint);
      setPendingConfirmPrompt('');
      return;
    }

    const lastCycle = cyclesRef.current[cyclesRef.current.length - 1];
    if (pauseReason === 'fatal_executor_error' && lastCycle?.generatedPrompt) {
      isRetryingRef.current = false;
      // Re-run the failed cycle prompt directly instead of asking the Brain to invent a new retry
      dispatchPromptToCli(lastCycle.cycle, lastCycle.generatedPrompt, lastCycle.verificationHint, lastCycle.steeringNoteUsed);
      return;
    }
    if (lastCycle?.executionReport && !lastCycle.reviewDecision) {
      // Preserve completed CLI executionReport — retry only the Brain review step.
      void runBrainStep(lastCycle.cycle + 1, lastCycle.executionReport, nextGen);
    } else if (lastCycle && !lastCycle.executionReport) {
      void runBrainStep(lastCycle.cycle, undefined, nextGen);
    } else {
      void runBrainStep(Math.max(1, currentCycle), undefined, nextGen);
    }
  };

  const handleAddMoreCycles = () => {
    const nextMax = Math.min(20, maxCyclesRef.current + 3);
    setMaxCycles(nextMax);
    maxCyclesRef.current = nextMax;
    pauseRequestedRef.current = false;
    stopRequestedRef.current = false;
    setStatusWarning(null);
    setPauseReason(null);

    const lastCycle = cyclesRef.current[cyclesRef.current.length - 1];
    if (pendingConfirmPrompt.trim()) {
      dispatchPromptToCli(lastCycle ? lastCycle.cycle : currentCycle + 1, pendingConfirmPrompt, pendingVerificationHint);
      setPendingConfirmPrompt('');
    } else if (lastCycle?.executionReport) {
      void runBrainStep(lastCycle.cycle + 1, lastCycle.executionReport);
    } else {
      void runBrainStep(Math.max(1, currentCycle));
    }
  };

  const handleStop = () => {
    runGenerationRef.current += 1;
    isStartingRef.current = false;
    isRetryingRef.current = false;
    stopRequestedRef.current = true;
    pauseRequestedRef.current = false;
    retryingStepRef.current = false;
    brainAbortRef.current?.abort();
    pendingCliResolveRef.current = null;
    setBrainStalled(false);
    setCliHeartbeat(null);
    setBrainElapsedSec(0);
    setExternalAbortNonce((n) => n + 1);
    setCycles((prev) => {
      const next = prev.map((c) =>
        c.phase === 'generating_prompt' ||
        c.phase === 'running_cli' ||
        c.phase === 'awaiting_approval' ||
        c.phase === 'reviewing'
          ? { ...c, phase: 'stopped' as const, livePhaseLabel: undefined, completedAt: c.completedAt || Date.now() }
          : c
      );
      cyclesRef.current = next;
      persistSnapshot('stopped', next);
      return next;
    });
    setStatus('stopped');
    setPauseReason(null);
    setStatusWarning(null);
    onToast('Automatic CLI stopped.', 'info');
  };

  const isBusy =
    status === 'generating_prompt' ||
    status === 'running_cli' ||
    status === 'awaiting_approval' ||
    status === 'reviewing';

  const statusBadgeText = (() => {
    switch (status) {
      case 'generating_prompt':
        return `Brain drafting prompt… (${brainElapsedSec}s)`;
      case 'awaiting_confirm':
        return 'Awaiting confirmation';
      case 'running_cli':
        return cliHeartbeat
          ? `${cliHeartbeat.phaseLabel} (${cliHeartbeat.elapsedSec}s)`
          : 'CLI executing…';
      case 'awaiting_approval':
        return 'CLI awaiting permission';
      case 'reviewing':
        return `Brain reviewing output… (${brainElapsedSec}s)`;
      case 'paused':
        return 'Paused';
      case 'paused_error':
        return 'Paused — Fatal Error';
      case 'interrupted':
        return 'Interrupted — ready to resume';
      case 'completed':
        return 'Completed';
      case 'error':
        return 'Error';
      case 'stopped':
        return 'Stopped';
      default:
        return 'Idle';
    }
  })();

  const loadRunFromHistory = (log: AutoCliRunLog) => {
    if (isBusy) return;
    setActiveRunId(log.id);
    activeRunIdRef.current = log.id;
    setGoal(log.goal);
    setBrainProviderId(log.brainProvider);
    setBrainModel(log.brainModel);
    setMaxCycles(log.maxCycles);
    setLoopMode(log.mode);
    setCycles(log.cycles);
    cyclesRef.current = log.cycles;
    setCurrentCycle(log.cycles[log.cycles.length - 1]?.cycle || 0);
    setStatus(log.status);
    setPauseReason(log.pauseReason);
    setFinalSummary(log.finalSummary || null);
    setShowHistory(false);
  };

  return (
    <div className="flex flex-col h-full w-full min-w-0 min-h-0 overflow-hidden bg-tc-canvas">
      {/* Mode Sub-View Switcher: Orchestrator | Pipelines */}
      <div
        role="tablist"
        aria-label="Automatic CLI modes"
        className="flex items-center justify-between gap-2 overflow-x-auto border-b border-tc-border bg-tc-panel px-3 py-1.5 shrink-0"
      >
        <div className="flex items-center gap-1 shrink-0">
          <button
            role="tab"
            type="button"
            aria-selected={subView === 'orchestrator'}
            onClick={() => setSubView('orchestrator')}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors whitespace-nowrap ${
              subView === 'orchestrator'
                ? 'bg-tc-accent-soft text-tc-accent-text border border-tc-accent/35'
                : 'text-tc-muted hover:text-tc-text hover:bg-tc-hover/60 border border-transparent'
            }`}
          >
            <Brain className="h-3.5 w-3.5" />
            <span>Orchestrator</span>
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={subView === 'brain'}
            onClick={() => setSubView('brain')}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors whitespace-nowrap ${
              subView === 'brain'
                ? 'bg-tc-accent-soft text-tc-accent-text border border-tc-accent/35'
                : 'text-tc-muted hover:text-tc-text hover:bg-tc-hover/60 border border-transparent'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Brain</span>
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={subView === 'mission-control'}
            onClick={() => setSubView('mission-control')}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors whitespace-nowrap ${
              subView === 'mission-control'
                ? 'bg-tc-accent-soft text-tc-accent-text border border-tc-accent/35'
                : 'text-tc-muted hover:text-tc-text hover:bg-tc-hover/60 border border-transparent'
            }`}
          >
            <Zap className="h-3.5 w-3.5" />
            <span>Mission Control</span>
            {runtimeReadiness.operatorPendingApprovals > 0 && (
              <span className="font-mono text-[10px] text-amber-700 dark:text-amber-300 tabular-nums">
                ({runtimeReadiness.operatorPendingApprovals})
              </span>
            )}
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={subView === 'pipelines'}
            onClick={() => setSubView('pipelines')}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors whitespace-nowrap ${
              subView === 'pipelines'
                ? 'bg-tc-accent-soft text-tc-accent-text border border-tc-accent/35'
                : 'text-tc-muted hover:text-tc-text hover:bg-tc-hover/60 border border-transparent'
            }`}
          >
            <Workflow className="h-3.5 w-3.5" />
            <span>Pipelines</span>
            {runtimeReadiness.pipelineRunsCount > 0 && (
              <span className="font-mono text-[10px] text-tc-muted tabular-nums">
                {runtimeReadiness.pipelineRunsCount}
              </span>
            )}
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={subView === 'research'}
            onClick={() => setSubView('research')}
            className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
              subView === 'research'
                ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 border border-emerald-500/35'
                : 'text-tc-muted hover:text-tc-text-2 border border-transparent'
            }`}
          >
            <Globe className="h-3.5 w-3.5" />
            <span>Research</span>
            {(runtimeReadiness.webSourcesCount + runtimeReadiness.webActiveBrowserSessions) > 0 && (
              <span className="font-mono text-[10px] text-sky-700 dark:text-sky-300 tabular-nums">
                {runtimeReadiness.webSourcesCount + runtimeReadiness.webActiveBrowserSessions}
              </span>
            )}
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={subView === 'delivery'}
            onClick={() => setSubView('delivery')}
            className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
              subView === 'delivery'
                ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 border border-emerald-500/35'
                : 'text-tc-muted hover:text-tc-text-2 border border-transparent'
            }`}
          >
            <Package className="h-3.5 w-3.5" />
            <span>Delivery</span>
            {runtimeReadiness.deliveryPendingApprovals > 0 && (
              <span className="rounded bg-amber-500/20 px-1 font-mono text-[9.5px] text-amber-800 dark:text-amber-200 tabular-nums">
                {runtimeReadiness.deliveryPendingApprovals}
              </span>
            )}
          </button>
        </div>
        <div className="hidden sm:flex items-center gap-2 font-mono text-[10px] text-tc-subtle tabular-nums">
          <span className="text-emerald-700 dark:text-emerald-300/90">
            {resolveBrainProfile(unifiedSnap.brainConfig.behaviorProfileId, unifiedSnap.customBrainProfiles).profile.shortLabel}
          </span>
          <span>·</span>
          <span>
            {unifiedSnap.brainConfig.reasoningEffort === 'ultra'
              ? 'ultra (orch)'
              : unifiedSnap.brainConfig.reasoningEffort}
          </span>
          <span>·</span>
          <span>{runtimeReadiness.localToolsVerified} local tools</span>
        </div>
      </div>

      {/* Dedicated Brain Configuration Panel (Phase 18 — single authoritative panel) */}
      {subView === 'brain' && (
        <div className="flex-1 min-h-0 min-w-0 overflow-hidden">
          <BrainConfigPanel
            unifiedSnap={unifiedSnap}
            providers={providers}
            statuses={statuses}
            bridge={bridge}
            selectedProviderId={brainProviderId}
            selectedModel={brainModel}
            onSelectModel={(pid, m) => {
              setBrainProviderId(pid);
              setBrainModel(m);
            }}
            onOpenSettings={onOpenSettings}
            onToast={onToast}
          />
        </div>
      )}

      {/* Mission Control View (Universal AI Operator sharing unified runtime) */}
      {subView === 'mission-control' && (
        <div className="flex-1 min-h-0 min-w-0 overflow-hidden">
          <MissionControlView
            unifiedSnap={unifiedSnap}
            providers={providers}
            statuses={statuses}
            bridge={bridge}
            userSignedIn={userSignedIn}
            initialObjective={goal}
            onLaunchPipelineTemplate={(templateId) => {
              setPipelineLaunchTemplateId(templateId);
              setSubView('pipelines');
            }}
            onToast={onToast}
          />
        </div>
      )}

      {/* Pipelines View (kept separate, non-destructive to active Auto-CLI loop) */}
      {subView === 'pipelines' && (
        <div className="flex-1 min-h-0 min-w-0 overflow-hidden">
          <PipelineBuilderView
            workspace={workspace}
            bridge={bridge}
            unifiedSnap={unifiedSnap}
            initialGoal={goal}
            initialTemplateId={pipelineLaunchTemplateId}
            executionOrigin="auto-cli"
            onToast={onToast}
          />
        </div>
      )}

      {/* Research & Browser View (Phase 16 sharing unified runtime) */}
      {subView === 'research' && (
        <div className="flex-1 min-h-0 min-w-0 overflow-hidden">
          <ResearchBrowserView
            unifiedSnap={unifiedSnap}
            bridge={bridge}
            initialObjective={goal}
            onToast={onToast}
          />
        </div>
      )}

      {/* Delivery & Deployment View (Phase 17 sharing unified runtime) */}
      {subView === 'delivery' && (
        <div className="flex-1 min-h-0 min-w-0 overflow-hidden">
          <DeliveryDashboardView
            unifiedSnap={unifiedSnap}
            bridge={bridge}
            onToast={onToast}
          />
        </div>
      )}

      {/* Orchestrator + Terminal Executor View */}
      <div
        className={`flex-1 flex-col lg:flex-row min-w-0 min-h-0 overflow-hidden ${
          subView === 'orchestrator' ? 'flex' : 'hidden'
        }`}
      >
      {/* Left Side Panel — Brain / Orchestrator */}
      {leftOpen ? (
        <>
          <aside
            className="flex w-full lg:w-[var(--brain-w,370px)] xl:w-[var(--brain-w,390px)] max-h-[42vh] lg:max-h-none shrink-0 flex-col border-b lg:border-b-0 lg:border-r border-tc-border bg-tc-panel min-h-0 overflow-y-auto"
            style={{ ['--brain-w' as string]: `${leftWidth}px` }}
          >
            {/* Brain Header */}
            <div className="flex items-center justify-between gap-2 border-b border-tc-border bg-tc-panel px-3 py-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <Brain className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
                <span className="truncate text-xs font-semibold text-tc-text">
                  Brain / Orchestrator
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {runLogs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowHistory((v) => !v)}
                    className="rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text-2"
                    title="Past Automatic CLI runs"
                  >
                    <History className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setLeftOpen(false)}
                  className="rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text-2"
                  title="Collapse Brain panel"
                >
                  <PanelLeftClose className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {showHistory && (
              <div className="max-h-40 overflow-y-auto border-b border-tc-border bg-tc-panel p-2 space-y-1">
                <div className="px-1 text-[10px] font-mono uppercase tracking-wider text-tc-subtle">
                  Recent Auto Runs
                </div>
                {runLogs.slice(0, 12).map((log) => (
                  <button
                    key={log.id}
                    type="button"
                    onClick={() => loadRunFromHistory(log)}
                    className="w-full rounded border border-tc-border bg-tc-surface px-2 py-1.5 text-left hover:border-emerald-500/40"
                  >
                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span className="truncate font-medium text-tc-text-2">{log.goal || 'Untitled'}</span>
                      <span className="shrink-0 font-mono text-[9.5px] text-emerald-700 dark:text-emerald-300">
                        {log.cycles.length}c · {log.status}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[9.5px] text-tc-subtle">
                      {log.workspaceName} · {log.brainProvider}:{log.brainModel}
                    </div>
                  </button>
                ))}
              </div>
            )}

            {/* Brain Controls & Composer */}
            <div className="border-b border-tc-border p-3 space-y-2.5">
              {/* Brain Provider Switcher */}
              <div className="flex items-center justify-between gap-2">
                <span className="rounded border border-violet-500/35 bg-violet-500/12 px-1.5 py-0.5 font-mono text-[10px] text-violet-800 dark:text-violet-200 truncate">
                  Brain: {brainProviderId}:{brainModel}
                </span>
                <ModelSwitcher
                  providers={providers}
                  statuses={statuses}
                  bridge={bridge}
                  allowedProviders={FREE_BRAIN_PROVIDERS}
                  activeProviderId={brainProviderId}
                  activeModel={brainModel}
                  onSelect={(pid, m) => {
                    setBrainProviderId(pid);
                    setBrainModel(m);
                    updateBrainConfigInRuntime({ selectedProvider: pid, selectedModel: m }, { reason: 'orchestrator_switcher' });
                  }}
                  onSyncProvider={onSyncProvider}
                  syncingProviderId={syncingProviderId}
                  onOpenSettings={onOpenSettings}
                  compact
                  placement="bottom-end"
                  ariaLabel="Switch Brain model"
                />
              </div>

              {!brainReady && brainProviderId === 'gemini' && (
                <GeminiByokBanner
                  compact
                  onOpenSettings={onOpenSettings}
                  freeLlmReady={freeLlmReady}
                  onSwitchToFreeLlm={() => {
                    setBrainProviderId('freellmapi');
                    setBrainModel('auto');
                    onToast('Switched Brain to freellmapi:auto', 'info');
                  }}
                />
              )}

              {/* Task / Goal Composer */}
              <div>
                <label className="mb-1 flex items-center justify-between text-[10.5px] font-medium text-tc-text-2">
                  <span>Task / Master Goal</span>
                  <span className="font-mono text-[10px] text-tc-subtle">
                    Cycle {Math.max(0, currentCycle)} / {maxCycles}
                  </span>
                </label>
                <textarea
                  rows={3}
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  disabled={isBusy}
                  placeholder="Describe what to build, fix, or refactor. The Brain will plan prompts, dispatch them to the CLI, inspect outputs & errors, and iterate until DONE."
                  aria-label="Automatic CLI Master Goal"
                  className="w-full resize-none rounded border border-tc-border bg-tc-canvas px-2.5 py-2 text-xs text-tc-text placeholder:text-tc-subtle outline-none focus:border-emerald-500/70 disabled:opacity-60"
                />
                {matchedPipelineTemplate && (
                  <button
                    type="button"
                    onClick={() => {
                      setPipelineLaunchTemplateId(matchedPipelineTemplate.id);
                      setSubView('pipelines');
                    }}
                    className="mt-1.5 flex w-full items-center justify-between gap-2 rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-[10.5px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/20"
                  >
                    <span className="flex items-center gap-1.5 truncate">
                      <Workflow className="h-3 w-3 shrink-0" />
                      <span className="truncate">Plan as Pipeline: {matchedPipelineTemplate.name}</span>
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                  </button>
                )}
              </div>

              {/* Mid-Loop Steering Note */}
              <div className="flex items-center gap-1.5 rounded border border-tc-border bg-tc-canvas px-2 py-1">
                <Compass className="h-3.5 w-3.5 shrink-0 text-cyan-700 dark:text-cyan-400" />
                <input
                  type="text"
                  value={steeringNote}
                  onChange={(e) => setSteeringNote(e.target.value)}
                  placeholder="Mid-loop steering note (applied on next cycle)…"
                  aria-label="Mid-loop steering note"
                  className="min-w-0 flex-1 bg-transparent text-[11px] text-tc-text-2 placeholder:text-tc-subtle outline-none"
                />
              </div>

              {/* Mode + Max Cycles Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
                <div className="flex items-center rounded border border-tc-border bg-tc-surface p-0.5">
                  <button
                    type="button"
                    onClick={() => setLoopMode('full-auto')}
                    className={`rounded px-2 py-0.5 font-medium transition-colors ${
                      loopMode === 'full-auto'
                        ? 'bg-emerald-500/20 text-emerald-800 dark:text-emerald-200'
                        : 'text-tc-muted hover:text-tc-text-2'
                    }`}
                  >
                    Full Auto
                  </button>
                  <button
                    type="button"
                    onClick={() => setLoopMode('confirm-prompt')}
                    className={`rounded px-2 py-0.5 font-medium transition-colors ${
                      loopMode === 'confirm-prompt'
                        ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                        : 'text-tc-muted hover:text-tc-text-2'
                    }`}
                  >
                    Confirm Prompt
                  </button>
                </div>

                <label className="flex items-center gap-1.5 text-tc-muted">
                  <span>Max</span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={maxCycles}
                    onChange={(e) => setMaxCycles(Math.max(1, Math.min(20, Number(e.target.value) || 5)))}
                    aria-label="Max cycles"
                    className="w-12 rounded border border-tc-border bg-tc-canvas px-1.5 py-0.5 text-center font-mono text-[11px] text-tc-text outline-none focus:border-emerald-500/60"
                  />
                  <span>cycles</span>
                </label>
              </div>

              {/* Controls Bar */}
              <div className="flex flex-wrap items-center gap-1.5">
                {status === 'error' && cycles.length > 0 ? (
                  <>
                    <button
                      type="button"
                      onClick={handleResume}
                      disabled={isBusy}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded border border-amber-500/50 bg-amber-500/20 px-3 py-1.5 text-[11.5px] font-semibold text-amber-800 dark:text-amber-100 hover:bg-amber-500/30 disabled:opacity-40"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      <span>Retry Brain Step</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleStartLoop}
                      disabled={!goal.trim()}
                      className="flex items-center justify-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11.5px] font-medium text-tc-text hover:bg-tc-hover disabled:opacity-40"
                    >
                      <span>Start Fresh</span>
                    </button>
                  </>
                ) : !isBusy && status !== 'paused' && status !== 'awaiting_confirm' && status !== 'interrupted' ? (
                  <button
                    type="button"
                    onClick={handleStartLoop}
                    disabled={!goal.trim()}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded bg-emerald-500 px-3 py-1.5 text-[11.5px] font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Start Auto Loop</span>
                  </button>
                ) : isBusy ? (
                  <button
                    type="button"
                    onClick={handlePause}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded border border-amber-500/50 bg-amber-500/15 px-3 py-1.5 text-[11.5px] font-semibold text-amber-800 dark:text-amber-200 hover:bg-amber-500/25"
                  >
                    <Pause className="h-3.5 w-3.5" />
                    <span>Pause</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleResume}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded border border-amber-500/50 bg-amber-500/20 px-3 py-1.5 text-[11.5px] font-semibold text-amber-800 dark:text-amber-100 hover:bg-amber-500/30"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>
                      {status === 'interrupted'
                        ? `Resume from Cycle #${Math.max(1, currentCycle)}`
                        : 'Resume'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleStop}
                  disabled={!isBusy && status !== 'paused' && status !== 'awaiting_confirm'}
                  className="flex items-center justify-center gap-1 rounded bg-red-500/90 px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-red-500 disabled:opacity-35"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>Stop</span>
                </button>
              </div>

              {/* Status Strip */}
              <div className="flex items-center justify-between text-[10.5px] text-tc-muted">
                <span className="flex min-w-0 items-center gap-1.5">
                  {isBusy && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-emerald-700 dark:text-emerald-400" />}
                  <span className="truncate font-mono">{statusBadgeText}</span>
                </span>
                <span className="font-mono text-[10px] text-tc-subtle truncate max-w-[140px]">
                  {workspace.source === 'local' ? `LOCAL · ${workspace.name}` : `VIRTUAL · ${workspace.name}`}
                </span>
              </div>
            </div>

            {/* 60s Brain Stall Watchdog Banner */}
            {(status === 'generating_prompt' || status === 'reviewing') && brainStalled && (
              <div className="mx-3 mt-2.5 rounded-md border border-amber-500/45 bg-amber-500/12 p-2.5 text-[11px] text-amber-800 dark:text-amber-100 space-y-2">
                <div className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                  <span>No Brain response for 60s. Wait longer, retry this step, or stop cleanly.</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      brainLastEventAtRef.current = Date.now();
                      setBrainStalled(false);
                    }}
                    className="rounded border border-amber-400/40 bg-amber-500/20 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 dark:text-amber-100 hover:bg-amber-500/30"
                  >
                    Wait (+60s)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (stopRequestedRef.current || retryingStepRef.current) return;
                      retryingStepRef.current = true;
                      brainAbortRef.current?.abort();
                      setBrainStalled(false);
                    }}
                    className="rounded border border-sky-400/40 bg-sky-500/20 px-2 py-0.5 text-[10.5px] font-medium text-sky-800 dark:text-sky-100 hover:bg-sky-500/30"
                  >
                    Retry Step
                  </button>
                  <button
                    type="button"
                    onClick={handleStop}
                    className="rounded bg-red-500/90 px-2 py-0.5 text-[10.5px] font-semibold text-white hover:bg-red-500"
                  >
                    Stop
                  </button>
                </div>
              </div>
            )}

            {/* Interrupted Run Recovery Banner */}
            {status === 'interrupted' && (
              <div className="mx-3 mt-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-800 dark:text-amber-100 space-y-2">
                <div className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                  <span>
                    This run was interrupted before finishing (page reload or session closed). All previous cycle logs were preserved.
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleResume}
                    className="rounded bg-amber-500/25 border border-amber-400/50 px-2.5 py-1 text-[10.5px] font-semibold text-amber-800 dark:text-amber-100 hover:bg-amber-500/35"
                  >
                    Resume from Cycle #{Math.max(1, currentCycle)}
                  </button>
                  <button
                    type="button"
                    onClick={handleStartLoop}
                    className="rounded border border-tc-border-strong bg-tc-surface px-2.5 py-1 text-[10.5px] text-tc-text-2 hover:bg-tc-elevated"
                  >
                    Start Fresh
                  </button>
                </div>
              </div>
            )}

            {/* Banners: Completed / Confirm Prompt / Warning */}
            {status === 'completed' && (
              <div className="mx-3 mt-2.5 rounded-md border border-emerald-500/45 bg-emerald-500/12 p-2.5 text-[11.5px] text-emerald-800 dark:text-emerald-100">
                <div className="flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Task Completed</span>
                </div>
                {finalSummary && <p className="mt-1 text-[11px] text-emerald-800 dark:text-emerald-100/90">{finalSummary}</p>}
              </div>
            )}

            {/* Fatal Executor Error Recovery Card */}
            {status === 'paused_error' && (() => {
              const info = fatalErrorInfo;
              const cycleNum = info?.cycle || Math.max(1, currentCycle);
              const kind = info?.kind || 'unknown';
              const usedClaudeCli = info?.engine === 'claude-cli' || session.engine === 'claude-cli';
              const geminiProv = providers.find((p) => p.id === 'gemini');
              const altGeminiModels = getAvailableAlternateGeminiModels(
                getGlobalGeminiPool(),
                activeModel,
                geminiProv?.models || []
              );
              const firstAltGemini = altGeminiModels[0];

              return (
                <div className="mx-3 mt-2.5 rounded-md border border-red-500/45 bg-red-500/[0.09] p-2.5 text-[11px] text-red-800 dark:text-red-100 space-y-2">
                  <div className="flex items-start gap-1.5">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-700 dark:text-red-400" />
                    <div className="min-w-0 space-y-1">
                      <div className="font-semibold text-red-800 dark:text-red-200">
                        Paused on fatal error (Cycle #{cycleNum}) — Brain retry skipped
                      </div>
                      <p className="break-words text-[10.5px] text-red-800 dark:text-red-100/90">
                        {info?.message || statusWarning || 'Executor encountered a fatal error.'}
                      </p>
                      {kind === 'conn_refused' && usedClaudeCli && (
                        <p className="text-[10.5px] text-amber-800 dark:text-amber-200/90">
                          Hint: Check <code className="font-mono">ANTHROPIC_BASE_URL</code> in{' '}
                          <code className="font-mono">~/.claude/settings.json</code> and any{' '}
                          <code className="font-mono">HTTP_PROXY</code> / <code className="font-mono">HTTPS_PROXY</code> env vars.
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {kind === 'conn_refused' && usedClaudeCli && (
                      <button
                        type="button"
                        onClick={() => {
                          onUpdateSession({ ...session, engine: 'tricode', updatedAt: Date.now() });
                          onSelectProviderModel('freellmapi', 'auto');
                          onToast('Switched Executor to TriCode Agent (FreeLLMAPI · auto).', 'success');
                        }}
                        className="rounded border border-emerald-400/50 bg-emerald-500/20 px-2.5 py-1 text-[10.5px] font-semibold text-emerald-800 dark:text-emerald-100 hover:bg-emerald-500/30"
                      >
                        Switch Executor to TriCode Agent (FreeLLMAPI)
                      </button>
                    )}
                    {(kind === 'gemini_cooldown' || kind === 'gemini_overload' || kind === 'auth_required') && (
                      <button
                        type="button"
                        onClick={() => {
                          if (session.engine === 'claude-cli') {
                            onUpdateSession({ ...session, engine: 'tricode', updatedAt: Date.now() });
                          }
                          onSelectProviderModel('freellmapi', 'auto');
                          onToast('Switched Executor to FreeLLMAPI (auto).', 'success');
                        }}
                        className="rounded border border-emerald-400/50 bg-emerald-500/20 px-2.5 py-1 text-[10.5px] font-semibold text-emerald-800 dark:text-emerald-100 hover:bg-emerald-500/30"
                      >
                        Switch Executor to FreeLLMAPI (auto)
                      </button>
                    )}
                    {(kind === 'gemini_cooldown' || kind === 'gemini_overload') && firstAltGemini && (
                      <button
                        type="button"
                        onClick={() => {
                          onSelectProviderModel('gemini', firstAltGemini);
                          onToast(`Switched Executor to gemini:${firstAltGemini}.`, 'info');
                        }}
                        className="rounded border border-sky-400/45 bg-sky-500/15 px-2.5 py-1 text-[10.5px] font-semibold text-sky-800 dark:text-sky-100 hover:bg-sky-500/25"
                      >
                        Switch Gemini Model ({firstAltGemini})
                      </button>
                    )}
                    {kind === 'auth_required' && (
                      <button
                        type="button"
                        onClick={() => onOpenSettings(activeProviderId)}
                        className="rounded border border-amber-400/45 bg-amber-500/15 px-2.5 py-1 text-[10.5px] font-semibold text-amber-800 dark:text-amber-100 hover:bg-amber-500/25"
                      >
                        Open Connected Accounts
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleResume}
                      className="rounded border border-tc-border-strong bg-tc-surface px-2.5 py-1 text-[10.5px] font-semibold text-tc-text hover:bg-tc-elevated"
                    >
                      Resume Cycle #{cycleNum}
                    </button>
                  </div>
                </div>
              );
            })()}

            {statusWarning && status !== 'completed' && status !== 'paused_error' && (
              <div className="mx-3 mt-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-800 dark:text-amber-100 space-y-2">
                <div className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                  <span>{statusWarning}</span>
                </div>
                {pauseReason === 'max_cycles' && (
                  <button
                    type="button"
                    onClick={handleAddMoreCycles}
                    className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[10.5px] font-semibold text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
                  >
                    <Plus className="h-3 w-3" />
                    <span>+3 More Cycles</span>
                  </button>
                )}
              </div>
            )}

            {(status === 'awaiting_confirm' ||
              (status === 'paused' && pauseReason === 'duplicate_prompt' && pendingConfirmPrompt)) && (
              <div className="mx-3 mt-2.5 rounded-md border border-sky-500/40 bg-sky-500/10 p-2.5 space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-sky-800 dark:text-sky-200">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  <span>Review Next CLI Prompt (Cycle #{currentCycle})</span>
                </div>
                <textarea
                  rows={4}
                  value={pendingConfirmPrompt}
                  onChange={(e) => setPendingConfirmPrompt(e.target.value)}
                  className="w-full resize-none rounded border border-sky-500/30 bg-tc-canvas p-2 font-mono text-[11px] text-tc-text outline-none focus:border-sky-400"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const promptToRun = pendingConfirmPrompt.trim();
                      if (!promptToRun) return;
                      setPendingConfirmPrompt('');
                      dispatchPromptToCli(currentCycle, promptToRun, pendingVerificationHint);
                    }}
                    className="flex items-center gap-1 rounded bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400"
                  >
                    <Send className="h-3 w-3" />
                    <span>Approve &amp; Send to CLI</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleStop}
                    className="rounded border border-tc-border px-2 py-1 text-[11px] text-tc-text-2 hover:bg-tc-elevated"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Live Brain Stream Preview */}
            {brainStreamPreview && (
              <div className="mx-3 mt-2 rounded border border-violet-500/30 bg-violet-500/[0.06] p-2">
                <div className="mb-1 text-[9.5px] font-mono uppercase tracking-wider text-violet-700 dark:text-violet-300">
                  Brain Thinking (live)…
                </div>
                <pre className="max-h-20 overflow-y-auto whitespace-pre-wrap font-mono text-[10px] text-tc-text-2">
                  {brainStreamPreview}
                </pre>
              </div>
            )}

            {/* Shared Unified Runtime Task Plan Card */}
            <div className="mx-3 mt-2.5 rounded-md border border-tc-border bg-tc-panel p-2.5 space-y-1.5 text-[10.5px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[9.5px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                  AUTOMATIC CLI — TASK PLAN
                </span>
                <span className="font-mono text-[9px] text-tc-subtle">
                  origin: auto-cli
                </span>
              </div>
              <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 font-mono text-[9.5px] text-tc-muted">
                <span>
                  Skills: <strong className="text-tc-text-2">{runtimeReadiness.skillsAvailable}</strong>
                  {runtimeReadiness.skillsActive > 0 ? ` (${runtimeReadiness.skillsActive} active)` : ''}
                </span>
                <span>
                  Agents: <strong className="text-tc-text-2">{runtimeReadiness.agentsAvailable}</strong>
                  {runtimeReadiness.agentsExecuting > 0 ? ` (${runtimeReadiness.agentsExecuting} running)` : ''}
                </span>
                <span>Cmds: <strong className="text-tc-text-2">{runtimeReadiness.commandsRegistered}</strong></span>
                <span>Hooks: <strong className="text-tc-text-2">{runtimeReadiness.hooksEnabled}</strong></span>
                <span>MCP: <strong className="text-tc-text-2">{runtimeReadiness.mcpConnected}/{runtimeReadiness.mcpTotal}</strong></span>
                <span>Plugins: <strong className="text-tc-text-2">{runtimeReadiness.pluginsActive}/{runtimeReadiness.pluginsTotal}</strong></span>
                <span>
                  Mem: <strong className="text-tc-text-2">{runtimeReadiness.memoryTotal}</strong>
                  {runtimeReadiness.memoryPendingCandidates > 0 ? ` (${runtimeReadiness.memoryPendingCandidates} pending)` : ''}
                </span>
              </div>
              {(lastRoutedSkills.length > 0 || activeTargetAgent || activeTargetCommand) && (
                <div className="flex flex-wrap gap-1 pt-0.5 font-mono text-[9.5px]">
                  {activeTargetCommand && (
                    <span
                      className={`rounded border px-1.5 py-0.5 ${
                        activeTargetCommand.status === 'blocked' ||
                        activeTargetCommand.status === 'denied' ||
                        activeTargetCommand.status === 'error'
                          ? 'border-rose-500/35 bg-rose-500/12 text-rose-800 dark:text-rose-200'
                          : 'border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-200'
                      }`}
                    >
                      {activeTargetCommand.command}
                      {activeTargetCommand.args ? ` ${activeTargetCommand.args.slice(0, 24)}` : ''} · {activeTargetCommand.status}
                    </span>
                  )}
                  {activeTargetAgent && (
                    <span className="rounded border border-sky-500/35 bg-sky-500/12 px-1.5 py-0.5 text-sky-800 dark:text-sky-200">
                      @agent-{activeTargetAgent}
                    </span>
                  )}
                  {lastRoutedSkills.map((sk) => (
                    <span
                      key={sk}
                      className="rounded border border-violet-500/35 bg-violet-500/12 px-1.5 py-0.5 text-violet-800 dark:text-violet-200"
                    >
                      {sk}
                    </span>
                  ))}
                </div>
              )}
              {taskPlanSteps.length > 0 && (
                <div className="space-y-1 border-t border-tc-border pt-1.5">
                  {taskPlanSteps.map((step, idx) => (
                    <div key={step.id} className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="truncate text-tc-text-2">
                        {idx + 1}. {step.title}
                        {step.agentName ? <span className="ml-1 font-mono text-[9px] text-sky-700 dark:text-sky-300">@{step.agentName}</span> : null}
                      </span>
                      <span className="shrink-0 font-mono text-[9px] text-tc-muted">
                        {step.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Live Orchestration Timeline */}
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-tc-subtle">
                <span>Live Orchestration Timeline</span>
                <span>{cycles.length} cycle{cycles.length === 1 ? '' : 's'}</span>
              </div>

              {cycles.length === 0 ? (
                <div className="rounded-md border border-dashed border-tc-border bg-tc-panel p-4 text-center text-[11px] text-tc-subtle">
                  <Workflow className="mx-auto mb-2 h-5 w-5 text-tc-subtle" />
                  <p className="text-tc-muted font-medium">Autonomous Brain ↔ CLI Loop</p>
                  <p className="mt-1 leading-relaxed">
                    Enter your goal above and click <strong className="text-emerald-700 dark:text-emerald-400">Start Auto Loop</strong>. The Brain will draft prompts, execute them in the CLI pane on the right, inspect real outputs &amp; errors, and iterate until DONE.
                  </p>
                </div>
              ) : (
                cycles.map((c) => {
                  const open = Boolean(expandedCycles[c.cycle]);
                  const meta = PHASE_META[c.phase] || PHASE_META.generating_prompt;
                  return (
                    <div
                      key={c.cycle}
                      className="rounded-md border border-tc-border bg-tc-surface overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedCycles((prev) => ({ ...prev, [c.cycle]: !open }))
                        }
                        className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left hover:bg-tc-surface"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          {open ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-tc-subtle" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-tc-subtle" />
                          )}
                          <span className="font-mono text-[11px] font-semibold text-tc-text-2">
                            Cycle #{c.cycle}
                          </span>
                        </div>
                        <span
                          className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${meta.cls}`}
                        >
                          {meta.label}
                        </span>
                      </button>

                      {open && (
                        <div className="border-t border-tc-border px-2.5 py-2 space-y-2 text-[11px]">
                          {c.livePhaseLabel && (
                            <div className="flex items-center gap-1.5 rounded border border-emerald-500/25 bg-emerald-500/[0.08] px-2 py-1 font-mono text-[10px] text-emerald-800 dark:text-emerald-200">
                              <Loader2 className="h-3 w-3 shrink-0 animate-spin text-emerald-700 dark:text-emerald-400" />
                              <span className="truncate">{c.livePhaseLabel}</span>
                              {cliHeartbeat?.isRunning && (
                                <span className="ml-auto shrink-0 tabular-nums text-emerald-700 dark:text-emerald-300/80">
                                  {cliHeartbeat.elapsedSec}s
                                </span>
                              )}
                            </div>
                          )}

                          {c.generatedPrompt && (
                            <div>
                              <div className="mb-0.5 font-mono text-[9.5px] uppercase text-sky-700 dark:text-sky-400">
                                Brain Prompt
                              </div>
                              <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded bg-tc-canvas p-2 font-mono text-[10.5px] text-tc-text-2">
                                {c.generatedPrompt}
                              </pre>
                            </div>
                          )}

                          {c.executionReport && (
                            <div>
                              <div className="mb-0.5 font-mono text-[9.5px] uppercase text-emerald-700 dark:text-emerald-400">
                                CLI Execution Summary
                              </div>
                              <div className="rounded bg-tc-canvas p-2 font-mono text-[10px] text-tc-text-2 space-y-1">
                                <div>
                                  Files modified:{' '}
                                  <span className="text-tc-text">
                                    {c.executionReport.modifiedFiles.length > 0
                                      ? `${c.executionReport.modifiedFiles.join(', ')} (+${c.executionReport.diffStats.additions}/-${c.executionReport.diffStats.deletions})`
                                      : 'none'}
                                  </span>
                                </div>
                                <div>
                                  Commands run:{' '}
                                  <span className="text-tc-text">
                                    {c.executionReport.commandsRun.length}
                                  </span>
                                  {c.executionReport.commandsRun.length > 0 && (
                                    <span className="ml-1 text-tc-subtle">
                                      (exit:{' '}
                                      {c.executionReport.commandsRun
                                        .map((cmd) => cmd.exitCode ?? '?')
                                        .join(', ')}
                                      )
                                    </span>
                                  )}
                                </div>
                                {c.executionReport.toolErrors.length > 0 && (
                                  <div className="text-red-700 dark:text-red-300">
                                    Errors: {c.executionReport.toolErrors.length}
                                  </div>
                                )}
                                <div className="text-tc-subtle">
                                  {(c.executionReport.durationMs / 1000).toFixed(1)}s ·{' '}
                                  {c.executionReport.provider}:{c.executionReport.model}
                                </div>
                              </div>
                            </div>
                          )}

                          {c.reviewDecision && (
                            <div>
                              <div className="mb-0.5 flex items-center justify-between font-mono text-[9.5px] uppercase text-violet-700 dark:text-violet-300">
                                <span>Brain Review</span>
                                <span
                                  className={
                                    c.reviewDecision.status === 'DONE'
                                      ? 'text-emerald-700 dark:text-emerald-300'
                                      : 'text-amber-700 dark:text-amber-300'
                                  }
                                >
                                  {c.reviewDecision.status}
                                </span>
                              </div>
                              <p className="rounded bg-tc-canvas p-2 text-[10.5px] text-tc-text-2 leading-relaxed">
                                {c.reviewDecision.summary}
                              </p>
                              {c.reviewDecision.issues_found.length > 0 && (
                                <ul className="mt-1 list-disc pl-4 text-[10px] text-amber-800 dark:text-amber-200/90 space-y-0.5">
                                  {c.reviewDecision.issues_found.map((iss, idx) => (
                                    <li key={idx}>{iss}</li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          )}

                          {c.keySwitchEvents && c.keySwitchEvents.length > 0 && (
                            <div className="space-y-1">
                              {c.keySwitchEvents.map((evLine, idx) => (
                                <div
                                  key={idx}
                                  className="rounded border border-amber-500/25 bg-amber-500/[0.08] px-2 py-1 font-mono text-[9.5px] text-amber-800 dark:text-amber-200"
                                >
                                  {evLine}
                                </div>
                              ))}
                            </div>
                          )}

                          {c.error && (
                            <div className="rounded border border-red-500/30 bg-red-500/10 p-2 font-mono text-[10px] text-red-800 dark:text-red-200">
                              {c.error}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* Resizable Divider */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Brain panel"
            onMouseDown={() => {
              draggingRef.current = true;
            }}
            className="hidden lg:block w-1 shrink-0 cursor-col-resize bg-tc-elevated hover:bg-emerald-500/50 transition-colors"
          />
        </>
      ) : (
        <div className="flex flex-row lg:flex-col w-full lg:w-9 shrink-0 items-center border-b lg:border-b-0 lg:border-r border-tc-border bg-tc-panel px-2 lg:px-0 py-1.5 lg:py-2 gap-2">
          <button
            type="button"
            onClick={() => setLeftOpen(true)}
            className="rounded p-1.5 text-emerald-700 dark:text-emerald-400 hover:bg-tc-elevated"
            title="Expand Brain / Orchestrator panel"
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>
          <Brain className="h-4 w-4 text-tc-subtle" />
        </div>
      )}

      {/* Main Center/Right Area — Full Claude Code CLI Executor */}
      <div className="flex-1 min-w-0 w-full flex flex-col min-h-0 overflow-hidden">
        <ClaudeCodeTerminal
          workspace={workspace}
          workspaces={workspaces}
          onSelectWorkspace={onSelectWorkspace}
          onOpenLocalFolder={onOpenLocalFolder}
          onUpdateWorkspace={onUpdateWorkspace}
          providers={providers}
          statuses={statuses}
          activeProviderId={activeProviderId}
          activeModel={activeModel}
          onSelectProviderModel={onSelectProviderModel}
          onSyncProvider={onSyncProvider}
          syncingProviderId={syncingProviderId}
          onOpenSettings={onOpenSettings}
          session={session}
          sessions={sessions}
          onUpdateSession={onUpdateSession}
          onNewSession={onNewSession}
          onSwitchSession={onSwitchSession}
          onForkSession={onForkSession}
          bridge={bridge}
          mcpServers={mcpServers}
          onUpdateMcpServers={onUpdateMcpServers}
          pendingSnippet={null}
          onClearPendingSnippet={() => {}}
          onToast={onToast}
          autoDispatch={autoDispatch}
          onAutoDispatchComplete={handleAutoDispatchComplete}
          onApprovalStateChange={handleApprovalStateChange}
          onHeartbeatChange={handleHeartbeatChange}
          onStallRetry={handleStallRetry}
          onStallStop={handleStop}
          autoFocusCliStream
          showInspectorTabsBar
          externalAbortNonce={externalAbortNonce}
          initialShowLeft={false}
          initialShowRight={false}
          executionOrigin="auto-cli"
        />
      </div>
      </div>
    </div>
  );
};
