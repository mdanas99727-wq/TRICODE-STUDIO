import React, { useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import { PortalPopover } from './PortalPopover';
import { sanitizeFilename } from '../lib/security';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  FilePlus,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Github,
  History,
  Loader2,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plug,
  RefreshCw,
  RotateCcw,
  Send,
  Shield,
  Sparkles,
  Square,
  Target,
  TerminalSquare,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  AutoCliHeartbeat,
  BridgeConfig,
  CliExecutionReport,
  EffortLevel,
  ExecutionEngine,
  ExtensionScanResult,
  FsTreeNode,
  McpServerDef,
  NormalizedMessage,
  NormalizedToolCall,
  PermissionMode,
  ProviderConfig,
  ProviderId,
  ProviderStatus,
  TerminalCheckpoint,
  TerminalEntry,
  TerminalSession,
  TerminalTodo,
  UpstreamErrorDiagnostic,
  WorkspaceProject,
  GeminiKeyPoolConfig,
} from '../shared/types';
import { getGlobalGeminiPool, subscribeGeminiPool } from '../lib/geminiPoolStore';
import { GeminiModelOverloadBanner } from './GeminiModelOverloadBanner';
import {
  AGENT_TOOLS,
  buildUnifiedDiff,
  calculateContextBreakdown,
  estimateCostUsd,
  estimateTokens,
  fuzzyFilterFiles,
  isDestructiveCommand,
  SLASH_COMMANDS,
} from '../lib/terminalTools';
import {
  computeDiffStats,
  isModelSwitchWithToolHistory,
  normalizeBashArgs,
} from '../lib/geminiHistory';
import {
  evaluatePermission,
  extractStrictExternalHostname,
  getNextPermissionMode,
  getPermissionModeMeta,
  normalizeLegacyPermissionMode,
  ParsedPermissionDenial,
  parsePermissionDenialsFromCliEvent,
  PERMISSION_MODES,
  redactSecretsInSettingsJson,
  suggestRuleForToolCall,
} from '../lib/permissions';
import { attachOptionalBearerAuthHeader } from '../lib/authHeaderProvider';
import {
  bridgeCallMcpTool,
  bridgeDeleteEntry,
  bridgeExecHook,
  bridgeExecQuick,
  bridgeListTree,
  bridgeMkdir,
  bridgeOpenTerminal,
  bridgeReadExtResource,
  bridgeReadFile,
  bridgeRenameEntry,
  bridgeScanExtensions,
  bridgeWriteFile,
} from '../lib/bridgeClient';
import type {
  AgentRecord,
  HookExecutionLog,
  HookRecord,
  McpServerConfig,
  RuleRecord,
  ExecutionOrigin,
  SkillActivationMode,
  SkillActivationRecord,
  SkillRecord,
  SlashCommandRecord,
} from '../shared/types';
import {
  appendHookExecutionLogs,
  buildActivatedSkillsPrompt,
  buildCompactSkillCatalogPrompt,
  buildSkillRouterPromptBlock,
  buildSkillSlashCommands,
  buildUnifiedBrainPromptFromRuntime,
  claimHookDispatchOnce,
  dispatchHooks,
  dispatchUnifiedHooks,
  executeCommandTask,
  executeUnifiedMcpTool,
  expandCommandArguments,
  formatContextRulesPrompt,
  formatSkillSelectionSummary,
  getConnectedMcpToolDefinitions,
  getSharedSkillRouterCache,
  getUnifiedRuntimeSnapshot,
  loadExtensionState,
  matchSlashCommand,
  recordHookLogsInRuntime,
  recordSkillActivationsInRuntime,
  releaseSkillInRuntime,
  resolveAgentByName,
  resolveSafeSkillResourcePath,
  routeSkillsForTask,
  runAgentTask,
  selectActiveRules,
  selectBestAgentForTask,
  setRuntimeWorkspace,
  setUnifiedPermissionMode,
  subscribeUnifiedRuntime,
  syncFromExtensionsPane,
  updateBrainConfigInRuntime,
  upsertAgentExecutionInRuntime,
  type LocalBinaryStatus,
} from '../lib/extensions';
import { resolveBrainProfile } from '../lib/brain';
import { executeVirtualShell } from '../lib/virtualShell';
import { streamLLM } from '../lib/llmClient';
import { isProviderReady } from '../lib/urlUtils';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ModelSwitcher, ModelSwitcherPanel } from './ModelSwitcher';
import { InspectorTab, TerminalInspector } from './TerminalInspector';
import { BypassConfirmModal, PermissionsModal } from './PermissionsModal';
import { FileTree } from './FileTree';
import { ExtensionsPane } from './ExtensionsPane';
import { GeminiByokBanner } from './GeminiByokBanner';
import {
  buildExecutionReportFromEntries,
  getClaudeBackendDisplay,
  isHarmlessClaudeCliNotice,
  isStreamStalled,
  STALL_TIMEOUT_MS,
} from '../lib/autoCliEngine';

export interface AutoDispatchRequest {
  id: string;
  prompt: string;
  badge?: string;
  cycleNumber?: number;
}

interface ClaudeCodeTerminalProps {
  workspace: WorkspaceProject;
  workspaces?: WorkspaceProject[];
  onSelectWorkspace?: (workspaceId: string) => void;
  onOpenLocalFolder?: (mode?: 'workspace' | 'add-dir') => void;
  onUpdateWorkspace: (next: WorkspaceProject) => void;
  providers: ProviderConfig[];
  statuses?: Record<string, ProviderStatus>;
  activeProviderId: ProviderId;
  activeModel: string;
  onSelectProviderModel: (providerId: ProviderId, model: string) => void;
  onSyncProvider?: (providerId: ProviderId) => Promise<void> | void;
  syncingProviderId?: ProviderId | null;
  onOpenSettings: (providerId?: ProviderId) => void;
  session: TerminalSession;
  sessions: TerminalSession[];
  onUpdateSession: (next: TerminalSession) => void;
  onNewSession: (label?: string) => void;
  onSwitchSession: (sessionId: string) => void;
  onForkSession: () => void;
  bridge: BridgeConfig;
  onRetryBridge?: () => Promise<boolean> | void;
  onApprovedRootsChange?: (roots: string[]) => void;
  mcpServers: McpServerDef[];
  onUpdateMcpServers: (next: McpServerDef[]) => void;
  pendingSnippet: string | null;
  onClearPendingSnippet: () => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
  // Optional hooks used by the Automatic CLI tab
  autoDispatch?: AutoDispatchRequest | null;
  onAutoDispatchComplete?: (id: string, report: CliExecutionReport) => void;
  onApprovalStateChange?: (waiting: boolean) => void;
  onHeartbeatChange?: (heartbeat: AutoCliHeartbeat) => void;
  onStallRetry?: () => void;
  onStallStop?: () => void;
  autoFocusCliStream?: boolean;
  showInspectorTabsBar?: boolean;
  externalAbortNonce?: number;
  initialShowLeft?: boolean;
  initialShowRight?: boolean;
  executionOrigin?: ExecutionOrigin;
}

interface PendingApproval {
  entryId: string;
  call: NormalizedToolCall;
  diff?: string;
  suggestedRule: string;
  resolve: (decision: { action: 'allow' | 'allow_session' | 'save_local_rule' | 'deny'; feedback?: string }) => void;
}

interface PendingQuestion {
  entryId: string;
  resolve: (answer: string) => void;
}

export const ClaudeCodeTerminal: React.FC<ClaudeCodeTerminalProps> = ({
  workspace,
  workspaces = [workspace],
  onSelectWorkspace,
  onOpenLocalFolder,
  onUpdateWorkspace,
  providers,
  statuses = {},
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
  onRetryBridge,
  onApprovedRootsChange,
  mcpServers,
  onUpdateMcpServers,
  pendingSnippet,
  onClearPendingSnippet,
  onToast,
  autoDispatch,
  onAutoDispatchComplete,
  onApprovalStateChange,
  onHeartbeatChange,
  onStallRetry,
  onStallStop,
  autoFocusCliStream = false,
  showInspectorTabsBar = false,
  externalAbortNonce,
  initialShowLeft = true,
  initialShowRight = true,
  executionOrigin = 'terminal',
}) => {
  const [showLeft, setShowLeft] = useState(initialShowLeft);
  const [showRight, setShowRight] = useState(initialShowRight);
  const [fullTerminal, setFullTerminal] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('editor');
  const [openTabs, setOpenTabs] = useState<string[]>(() => {
    const keys = Object.keys(workspace.files);
    return keys.includes('app.js') ? ['app.js'] : keys.slice(0, 1);
  });
  const [activeFile, setActiveFile] = useState<string | null>(() => {
    const keys = Object.keys(workspace.files);
    return keys.includes('app.js') ? 'app.js' : keys[0] || null;
  });

  const isLocalWorkspace = workspace.source === 'local' && Boolean(workspace.localPath);
  const localRoot = isLocalWorkspace ? workspace.localPath : undefined;

  const [permissionMode, setPermissionMode] = useState<PermissionMode>(() =>
    normalizeLegacyPermissionMode(session.permissionMode)
  );
  const [engine, setEngine] = useState<ExecutionEngine>(session.engine || 'tricode');
  const [includeRiskyInCycle, setIncludeRiskyInCycle] = useState<boolean>(
    Boolean(session.includeRiskyModesInCycle)
  );
  const [bypassConfirmed, setBypassConfirmed] = useState(false);
  const [pendingBypassTarget, setPendingBypassTarget] = useState<PermissionMode | null>(null);
  const [showPermMenu, setShowPermMenu] = useState(false);
  const [effort, setEffort] = useState<EffortLevel>(
    () => getUnifiedRuntimeSnapshot().brainConfig.reasoningEffort || 'medium'
  );
  const [activeBrainStyleLabel, setActiveBrainStyleLabel] = useState<string>(() => {
    const rt = getUnifiedRuntimeSnapshot();
    return resolveBrainProfile(rt.brainConfig.behaviorProfileId, rt.customBrainProfiles).profile.shortLabel;
  });
  const [autoCompactLimit, setAutoCompactLimit] = useState(96000);
  const [input, setInput] = useState('');
  const [inputHistory, setInputHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [phaseLabel, setPhaseLabel] = useState<string>('Idle');
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [isStalled, setIsStalled] = useState<boolean>(false);
  const [hiddenScrollbackIds, setHiddenScrollbackIds] = useState<Set<string>>(new Set());
  const [virtualCwd, setVirtualCwd] = useState('/');
  const [shellLogs, setShellLogs] = useState<
    Array<{ id: string; command: string; stdout: string; stderr: string; exitCode: number; timestamp: number }>
  >([]);
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [denyFeedback, setDenyFeedback] = useState('');
  const [pendingQuestion, setPendingQuestion] = useState<PendingQuestion | null>(null);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [showRewindModal, setShowRewindModal] = useState(false);
  const [showGithubModal, setShowGithubModal] = useState(false);
  const [githubUrl, setGithubUrl] = useState('');
  const [importingGithub, setImportingGithub] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [showNewFileInput, setShowNewFileInput] = useState(false);
  const [showNewFolderInput, setShowNewFolderInput] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [localFiles, setLocalFiles] = useState<string[]>([]);
  const [localTreeNodes, setLocalTreeNodes] = useState<FsTreeNode[]>([]);
  const [showHiddenAndDeps, setShowHiddenAndDeps] = useState(false);
  const [extensionScan, setExtensionScan] = useState<ExtensionScanResult | null>(null);
  const [scanningExtensions, setScanningExtensions] = useState(false);
  const [outputStyle, setOutputStyle] = useState('default');
  const [systemPromptAppend, setSystemPromptAppend] = useState('');
  const [activePluginDirs, setActivePluginDirs] = useState<string[]>([]);
  const [nativeSkills, setNativeSkills] = useState<SkillRecord[]>(() => {
    const rt = getUnifiedRuntimeSnapshot();
    return rt.skills.length > 0 ? rt.skills : loadExtensionState().importedSkills;
  });
  const [nativeAgents, setNativeAgents] = useState<AgentRecord[]>(() => getUnifiedRuntimeSnapshot().agents);
  const [nativeCommands, setNativeCommands] = useState<SlashCommandRecord[]>(() => getUnifiedRuntimeSnapshot().commands);
  const [nativeHooks, setNativeHooks] = useState<HookRecord[]>(() => getUnifiedRuntimeSnapshot().hooks);
  const [nativeMcpServers, setNativeMcpServers] = useState<McpServerConfig[]>(() => getUnifiedRuntimeSnapshot().mcpServers);
  const [nativeRules, setNativeRules] = useState<RuleRecord[]>(() => getUnifiedRuntimeSnapshot().rules);
  const [skillActivationMode, setSkillActivationMode] = useState<SkillActivationMode>(
    () => getUnifiedRuntimeSnapshot().skillActivationMode
  );
  const [maxSkillsPerTask, setMaxSkillsPerTask] = useState<number>(
    () => getUnifiedRuntimeSnapshot().maxSkillsPerTask
  );
  const [excludedSkillIds, setExcludedSkillIds] = useState<string[]>(
    () => getUnifiedRuntimeSnapshot().excludedSkillIds
  );
  const [skillBinaryStatuses, setSkillBinaryStatuses] = useState<Record<string, LocalBinaryStatus>>(
    () => getUnifiedRuntimeSnapshot().binaryStatuses
  );
  const lazySkillBodiesRef = useRef<Record<string, string>>({});
  const [skillActivations, setSkillActivations] = useState<SkillActivationRecord[]>(
    () => getUnifiedRuntimeSnapshot().skillActivations
  );
  const [hookLogs, setHookLogs] = useState<HookExecutionLog[]>(() => getUnifiedRuntimeSnapshot().hookLogs);

  // Subscribe to the ONE shared unified runtime so changes made in Terminal OR Automatic CLI sync live
  useEffect(() => {
    return subscribeUnifiedRuntime((snap) => {
      setNativeSkills(snap.skills);
      setNativeAgents(snap.agents);
      setNativeCommands(snap.commands);
      setNativeHooks(snap.hooks);
      setNativeMcpServers(snap.mcpServers);
      setNativeRules(snap.rules);
      setSkillActivationMode(snap.skillActivationMode);
      setMaxSkillsPerTask(snap.maxSkillsPerTask);
      setExcludedSkillIds(snap.excludedSkillIds);
      setSkillBinaryStatuses(snap.binaryStatuses);
      setSkillActivations(snap.skillActivations);
      setHookLogs(snap.hookLogs);
      setEffort(snap.brainConfig.reasoningEffort || 'medium');
      setActiveBrainStyleLabel(
        resolveBrainProfile(snap.brainConfig.behaviorProfileId, snap.customBrainProfiles).profile.shortLabel
      );
    });
  }, []);

  useEffect(() => {
    setUnifiedPermissionMode(permissionMode);
  }, [permissionMode]);
  const [freshContextAfterIdx, setFreshContextAfterIdx] = useState<number>(0);
  const [localFilesLoading, setLocalFilesLoading] = useState(false);
  const [localFileError, setLocalFileError] = useState('');
  const [localGitStatus, setLocalGitStatus] = useState('');
  const [localGitDiff, setLocalGitDiff] = useState('');
  const [localFileCache, setLocalFileCache] = useState<Record<string, string>>({});
  const [cliDenials, setCliDenials] = useState<Array<ParsedPermissionDenial & { promptText: string }>>([]);
  const [claudeConfigDir, setClaudeConfigDir] = useState('');
  const [newMcpName, setNewMcpName] = useState('');
  const [newMcpUrl, setNewMcpUrl] = useState('');
  const [newMcpTransport, setNewMcpTransport] = useState<'http' | 'sse' | 'stdio'>('http');
  const [fallbackBanner, setFallbackBanner] = useState<string | null>(null);
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [providerError, setProviderError] = useState<{
    message: string;
    providerId: ProviderId;
    model: string;
    promptText: string;
    code?: string;
    retryAfter?: string;
    diagnostic?: UpstreamErrorDiagnostic;
  } | null>(null);
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  const [geminiPoolState, setGeminiPoolState] = useState<GeminiKeyPoolConfig>(() => getGlobalGeminiPool());
  useEffect(() => {
    const unsub = subscribeGeminiPool(setGeminiPoolState);
    return () => {
      unsub();
    };
  }, []);
  const [activeLeftSection, setActiveLeftSection] = useState<'files' | 'extensions' | 'history'>('files');
  const [showPermModal, setShowPermModal] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const lastAutoDispatchIdRef = useRef<string | null>(null);
  const permBtnRef = useRef<HTMLButtonElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const lastAbortNonceRef = useRef<number>(externalAbortNonce || 0);
  const sessionAllowedToolsRef = useRef<Set<string>>(new Set());
  const sessionAllowedDomainsRef = useRef<Set<string>>(new Set());
  const lastEscTimeRef = useRef<number>(0);
  const streamEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileUploadRef = useRef<HTMLInputElement | null>(null);
  const baselineFilesRef = useRef<Record<string, string>>({ ...workspace.files });
  const workspaceRef = useRef<WorkspaceProject>(workspace);
  const sessionRef = useRef<TerminalSession>(session);
  workspaceRef.current = workspace;
  sessionRef.current = session;

  const runStartedAtRef = useRef<number>(0);
  const lastEventAtRef = useRef<number>(0);
  const phaseLabelRef = useRef<string>('Idle');
  const onHeartbeatChangeRef = useRef(onHeartbeatChange);
  onHeartbeatChangeRef.current = onHeartbeatChange;
  const pendingApprovalRef = useRef<PendingApproval | null>(null);
  pendingApprovalRef.current = pendingApproval;
  const pendingQuestionRef = useRef<PendingQuestion | null>(null);
  pendingQuestionRef.current = pendingQuestion;
  const activeEngineRef = useRef<ExecutionEngine>(engine);
  activeEngineRef.current = engine;
  const activeProviderIdRef = useRef<ProviderId>(activeProviderId);
  activeProviderIdRef.current = activeProviderId;
  const activeModelRef = useRef<string>(activeModel);
  activeModelRef.current = activeModel;

  const markActivity = (nextPhase?: string) => {
    const now = Date.now();
    lastEventAtRef.current = now;
    if (nextPhase && phaseLabelRef.current !== nextPhase) {
      phaseLabelRef.current = nextPhase;
      setPhaseLabel(nextPhase);
    }
    setIsStalled(false);
  };

  // Emit heartbeat & check 60s stall watchdog every second while a turn is active
  useEffect(() => {
    if (!isRunning) {
      setIsStalled(false);
      return;
    }
    if (!runStartedAtRef.current) runStartedAtRef.current = Date.now();
    if (!lastEventAtRef.current) lastEventAtRef.current = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const elapsed = Math.max(0, Math.floor((now - runStartedAtRef.current) / 1000));
      const waitingApproval = Boolean(pendingApprovalRef.current || pendingQuestionRef.current);
      const stalled =
        !waitingApproval && isStreamStalled(lastEventAtRef.current, now, STALL_TIMEOUT_MS);
      setElapsedSec(elapsed);
      setIsStalled(stalled);
      onHeartbeatChangeRef.current?.({
        phaseLabel: waitingApproval ? 'Waiting for approval…' : phaseLabelRef.current,
        startedAt: runStartedAtRef.current,
        lastEventAt: lastEventAtRef.current,
        elapsedSec: elapsed,
        isRunning: true,
        isWaitingApproval: waitingApproval,
        isStalled: stalled,
        engine: activeEngineRef.current,
        provider: activeProviderIdRef.current,
        model: activeModelRef.current,
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  // Notify parent Automatic CLI loop when waiting on inline permission approval
  useEffect(() => {
    onApprovalStateChange?.(Boolean(pendingApproval));
    if (pendingApproval) {
      phaseLabelRef.current = 'Waiting for approval…';
      setPhaseLabel('Waiting for approval…');
      setIsStalled(false);
    }
  }, [pendingApproval, onApprovalStateChange]);

  // Honor external Stop button from Automatic CLI orchestrator
  useEffect(() => {
    if (
      typeof externalAbortNonce === 'number' &&
      externalAbortNonce !== lastAbortNonceRef.current
    ) {
      lastAbortNonceRef.current = externalAbortNonce;
      abortRef.current?.abort();
      if (pendingApprovalRef.current) {
        pendingApprovalRef.current.resolve({
          action: 'deny',
          feedback: 'Stopped by Automatic CLI orchestrator.',
        });
      }
      if (pendingQuestionRef.current) {
        pendingQuestionRef.current.resolve('Cancelled by Stop.');
      }
      setIsStalled(false);
      phaseLabelRef.current = 'Stopped';
      setPhaseLabel('Stopped');
    }
  }, [externalAbortNonce]);

  const activeProvider = useMemo(
    () => providers.find((p) => p.id === activeProviderId) || providers[0],
    [providers, activeProviderId]
  );

  // Receive snippet sent from Chat or Arena
  useEffect(() => {
    if (pendingSnippet) {
      setInput((prev) => (prev ? `${prev}\n\n${pendingSnippet}` : pendingSnippet));
      onClearPendingSnippet();
      inputRef.current?.focus();
    }
  }, [pendingSnippet, onClearPendingSnippet]);

  // Sync local permission/engine preference on session switch or external engine switch
  useEffect(() => {
    setPermissionMode(normalizeLegacyPermissionMode(session.permissionMode));
    setEngine(session.engine || 'tricode');
    setIncludeRiskyInCycle(Boolean(session.includeRiskyModesInCycle));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, session.engine]);

  const rescanExtensions = async () => {
    if (!isLocalWorkspace || !localRoot || !bridge.connected) return;
    setScanningExtensions(true);
    try {
      const scanned = await bridgeScanExtensions(bridge, localRoot, claudeConfigDir || undefined);
      setExtensionScan(scanned);
    } catch {
      // Non-fatal if older bridge version is running
    } finally {
      setScanningExtensions(false);
    }
  };

  // Helper to refresh real disk file listing & memory/settings when local workspace is active
  const refreshLocalFiles = async (overrideIncludeHeavy?: boolean) => {
    if (!isLocalWorkspace || !localRoot || !bridge.connected) return;
    setLocalFilesLoading(true);
    setLocalFileError('');
    try {
      const treeRes = await bridgeListTree(
        bridge,
        localRoot,
        overrideIncludeHeavy ?? showHiddenAndDeps
      );
      setLocalFiles(treeRes.files);
      setLocalTreeNodes(treeRes.nodes || []);
      const nextCache: Record<string, string> = {};
      for (const special of ['CLAUDE.md', '.claude/settings.json', '.claude/settings.local.json']) {
        if (treeRes.files.includes(special)) {
          try {
            const raw = await bridgeReadFile(bridge, special, localRoot);
            nextCache[special] = special.endsWith('.json')
              ? redactSecretsInSettingsJson(raw)
              : raw;
          } catch {
            // ignore unreadable special files
          }
        }
      }
      setLocalFileCache((prev) => ({ ...prev, ...nextCache }));
      void rescanExtensions();
    } catch (err) {
      setLocalFileError(err instanceof Error ? err.message : 'Failed to list local files.');
    } finally {
      setLocalFilesLoading(false);
    }
  };

  const refreshLocalGit = async () => {
    if (!isLocalWorkspace || !localRoot || !bridge.connected) return;
    const [st, df] = await Promise.all([
      bridgeExecQuick(bridge, 'git status --short', localRoot),
      bridgeExecQuick(bridge, 'git diff', localRoot),
    ]);
    setLocalGitStatus(st.stdout || st.stderr || '');
    setLocalGitDiff(df.stdout || '');
  };

  // Reset baseline & load real files on workspace switch
  useEffect(() => {
    setRuntimeWorkspace(workspace.id);
    if (isLocalWorkspace && localRoot && bridge.connected) {
      setLocalFileCache({});
      setLocalGitStatus('');
      setLocalGitDiff('');
      setActiveFile(null);
      setOpenTabs([]);
      void refreshLocalFiles();
      void refreshLocalGit();
      return;
    }
    baselineFilesRef.current = { ...workspace.files };
    const keys = Object.keys(workspace.files);
    if (!activeFile || !(activeFile in workspace.files)) {
      const pick = keys.includes('app.js') ? 'app.js' : keys[0] || null;
      setActiveFile(pick);
      setOpenTabs(pick ? [pick] : []);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace.id, bridge.connected, localRoot]);

  // Auto-scroll stream
  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [session.entries.length, isRunning]);

  const contextBreakdown = useMemo(
    () =>
      calculateContextBreakdown(
        'TriCode Studio Agentic Terminal System Prompt',
        workspace.files['CLAUDE.md'] || workspace.files['AGENTS.md'] || '',
        session.entries,
        128000
      ),
    [workspace.files, session.entries]
  );

  // Autocomplete calculations for `/` slash commands (+ dynamic skills) and `@filename`/`@agent-`
  const slashSuggestions = useMemo(() => {
    if (!input.startsWith('/')) return [];
    const token = input.split(/\s/)[0].toLowerCase();
    if (input.includes(' ')) return [];
    const extraCmds: Array<{ command: string; description: string; argsHint?: string; group?: string }> = [
      { command: '/skills', description: 'Open Skills manager (.claude/skills & Hermes)', group: 'Extensions' },
      { command: '/commands', description: 'Open Custom Slash Commands manager', group: 'Extensions' },
      { command: '/plugin', description: 'Open Plugins & Marketplaces manager', group: 'Extensions' },
      { command: '/reload-plugins', description: 'Rescan local plugins, skills, agents, and hooks', group: 'Extensions' },
      { command: '/agents', description: 'Open Subagents manager (.claude/agents)', group: 'Extensions' },
      { command: '/hooks', description: 'Open Hooks viewer & execution logs', group: 'Extensions' },
      { command: '/status', description: 'Show workspace, engine, model, and extension status', group: 'Session' },
      ...nativeCommands
        .filter((c) => c.enabled && c.userInvocable !== false)
        .map((c) => ({
          command: c.command,
          argsHint: c.argumentHint,
          description: `${c.scope === 'skill' ? 'Skill' : c.scope === 'native' ? 'Native' : 'Cmd'} (${c.scope}${c.namespace ? ` · ${c.namespace}` : ''}): ${c.description || 'run workflow'}`,
          group: c.scope === 'skill' ? 'Skill' : c.scope === 'native' ? 'Native' : 'Command',
        })),
      ...buildSkillSlashCommands(nativeSkills).map((c) => ({
        command: c.command,
        argsHint: c.argumentHint,
        description: `Skill: ${c.description || 'activate SKILL.md'}`,
        group: 'Skill',
      })),
      ...(extensionScan?.skills || []).map((s) => ({
        command: `/${s.name}`,
        description: `Skill (${s.scope}): ${s.description || 'invoke SKILL.md'}`,
        group: 'Skill',
      })),
    ];
    const combined: Array<{ command: string; description: string; argsHint?: string; group?: string }> = [
      ...extraCmds,
      ...SLASH_COMMANDS,
    ];
    const seen = new Set<string>();
    return combined
      .filter((c) => {
        const key = c.command.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return key.startsWith(token);
      })
      .slice(0, 14);
  }, [input, extensionScan, nativeCommands, nativeSkills]);

  const atMatch = useMemo(() => {
    const m = input.match(/@([^\s]*)$/);
    return m ? m[1] : null;
  }, [input]);

  const displayedFileMap = isLocalWorkspace ? localFileCache : workspace.files;
  const displayedFileNames = useMemo(
    () => (isLocalWorkspace ? [...localFiles].sort() : Object.keys(workspace.files).sort()),
    [isLocalWorkspace, localFiles, workspace.files]
  );

  const fileSuggestions = useMemo(() => {
    if (atMatch === null) return [];
    const agentHints = (extensionScan?.agents || [])
      .map((a) => `agent-${a.name}`)
      .filter((n) => n.toLowerCase().includes(atMatch.toLowerCase()));
    const files = fuzzyFilterFiles(displayedFileNames, atMatch);
    return [...agentHints, ...files].slice(0, 12);
  }, [atMatch, displayedFileNames, extensionScan]);

  const pushEntries = (...newItems: TerminalEntry[]) => {
    const cur = sessionRef.current;
    const updated: TerminalSession = {
      ...cur,
      entries: [...cur.entries, ...newItems],
      updatedAt: Date.now(),
    };
    sessionRef.current = updated;
    onUpdateSession(updated);
  };

  const patchEntry = (id: string, updater: (e: TerminalEntry) => TerminalEntry) => {
    const cur = sessionRef.current;
    const updated: TerminalSession = {
      ...cur,
      entries: cur.entries.map((e) => (e.id === id ? updater(e) : e)),
      updatedAt: Date.now(),
    };
    sessionRef.current = updated;
    onUpdateSession(updated);
  };

  const applyPermissionMode = (next: PermissionMode, skipBypassPrompt = false) => {
    if (next === 'bypassPermissions' && !bypassConfirmed && !skipBypassPrompt) {
      setPendingBypassTarget(next);
      setShowPermMenu(false);
      return;
    }
    setPermissionMode(next);
    setShowPermMenu(false);
    const updated = { ...sessionRef.current, permissionMode: next, updatedAt: Date.now() };
    sessionRef.current = updated;
    onUpdateSession(updated);
    onToast(`Permission mode: ${getPermissionModeMeta(next).label}`, next === 'bypassPermissions' ? 'error' : 'info');
  };

  const cyclePermissionMode = () => {
    const next = getNextPermissionMode(permissionMode, includeRiskyInCycle);
    applyPermissionMode(next);
  };

  const saveRuleToProjectLocalSettings = async (rules: {
    allowRules: string[];
    askRules: string[];
    denyRules: string[];
  }) => {
    if (!isLocalWorkspace || !localRoot || !bridge.connected) {
      onToast('Open a local folder via Companion Bridge to write .claude/settings.local.json', 'error');
      return;
    }
    let existing: Record<string, unknown> = {};
    try {
      const raw = await bridgeReadFile(bridge, '.claude/settings.local.json', localRoot);
      existing = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      existing = {};
    }
    const existingPerms =
      existing.permissions && typeof existing.permissions === 'object'
        ? (existing.permissions as Record<string, unknown>)
        : {};
    // Explicitly never write auto/bypassPermissions as defaultMode into project settings files
    const merged: Record<string, unknown> = {
      ...existing,
      permissions: {
        ...existingPerms,
        allow: rules.allowRules,
        ask: rules.askRules,
        deny: rules.denyRules,
      },
    };
    if (merged.defaultMode === 'auto' || merged.defaultMode === 'bypassPermissions') {
      delete merged.defaultMode;
    }
    await bridgeWriteFile(bridge, '.claude/settings.local.json', JSON.stringify(merged, null, 2), localRoot);
    setLocalFileCache((prev) => ({
      ...prev,
      '.claude/settings.local.json': redactSecretsInSettingsJson(JSON.stringify(merged, null, 2)),
    }));
    onToast('Saved rules to .claude/settings.local.json', 'success');
    await refreshLocalFiles();
  };

  const cycleEffortLevel = () => {
    const order: EffortLevel[] = ['minimal', 'low', 'medium', 'high', 'max', 'ultra'];
    const current = effort;
    const next = order[(order.indexOf(current) + 1) % order.length];
    setEffort(next);
    updateBrainConfigInRuntime({ reasoningEffort: next }, { reason: 'terminal_effort_change' });
    onToast(
      next === 'ultra'
        ? 'Reasoning effort: ultra (native max + orchestration rigor)'
        : `Reasoning effort: ${next}`,
      'info'
    );
  };

  const openFileInEditor = async (path: string) => {
    if (isLocalWorkspace && localRoot && bridge.connected) {
      try {
        const raw = await bridgeReadFile(bridge, path, localRoot);
        const content =
          path === '.claude/settings.json' || path === '.claude/settings.local.json'
            ? redactSecretsInSettingsJson(raw)
            : raw;
        setLocalFileCache((prev) => ({ ...prev, [path]: content }));
      } catch (err) {
        onToast(err instanceof Error ? err.message : `Could not read ${path}`, 'error');
        return;
      }
    }
    setActiveFile(path);
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setInspectorTab('editor');
    if (fullTerminal) setFullTerminal(false);
    setShowRight(true);
  };

  const saveWorkspaceFile = async (path: string, content: string) => {
    if (
      isLocalWorkspace &&
      (path === '.claude/settings.json' || path === '.claude/settings.local.json')
    ) {
      onToast('Project settings files are read-only in the editor. Use /permissions to save rules.', 'info');
      return;
    }
    if (isLocalWorkspace && localRoot && bridge.connected) {
      try {
        await bridgeWriteFile(bridge, path, content, localRoot);
        setLocalFileCache((prev) => ({ ...prev, [path]: content }));
        onToast(`Saved ${path} to disk`, 'success');
        await refreshLocalFiles();
      } catch (err) {
        onToast(err instanceof Error ? err.message : `Failed to save ${path}`, 'error');
      }
      return;
    }
    const nextWs: WorkspaceProject = {
      ...workspaceRef.current,
      files: { ...workspaceRef.current.files, [path]: content },
      updatedAt: Date.now(),
    };
    workspaceRef.current = nextWs;
    onUpdateWorkspace(nextWs);
    onToast(`Saved ${path}`, 'success');
  };

  const runShellCommand = async (command: string, appendToTerminal = true) => {
    const start = Date.now();
    let stdout = '';
    let stderr = '';
    let exitCode = 0;

    if (bridge.connected && bridge.url && bridge.token) {
      try {
        const res = await fetch(`${bridge.url.replace(/\/+$/, '')}/shell/exec`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bridge.token.trim()}`,
          },
          body: JSON.stringify({ command, root: localRoot }),
        });
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('text/event-stream') && res.body) {
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop() || '';
            for (const raw of lines) {
              const line = raw.trim();
              if (!line.startsWith('data:')) continue;
              const payload = line.slice(5).trim();
              if (!payload || payload === '[DONE]') continue;
              try {
                const ev = JSON.parse(payload) as { type?: string; data?: string; exitCode?: number; message?: string };
                if (ev.type === 'stdout') stdout += ev.data || '';
                else if (ev.type === 'stderr') stderr += ev.data || '';
                else if (ev.type === 'exit') exitCode = ev.exitCode ?? 0;
                else if (ev.type === 'error') { stderr += ev.message || 'Shell error'; exitCode = 1; }
              } catch { /* ignore partial frame */ }
            }
          }
        } else {
          const data = (await res.json()) as { stdout?: string; stderr?: string; exitCode?: number; error?: string };
          if (data.error) {
            stderr = data.error;
            exitCode = 1;
          } else {
            stdout = data.stdout || '';
            stderr = data.stderr || '';
            exitCode = data.exitCode ?? 0;
          }
        }
      } catch (err) {
        stderr = `Bridge error: ${err instanceof Error ? err.message : String(err)}`;
        exitCode = 1;
      }
    } else {
      const result = executeVirtualShell(command, workspaceRef.current, virtualCwd);
      stdout = result.stdout;
      stderr = result.stderr;
      exitCode = result.exitCode;
      setVirtualCwd(result.cwd);
      if (result.updatedFiles || result.updatedGit) {
        const nextWs: WorkspaceProject = {
          ...workspaceRef.current,
          files: result.updatedFiles ?? workspaceRef.current.files,
          gitCommits: result.updatedGit?.commits ?? workspaceRef.current.gitCommits,
          gitStaged: result.updatedGit?.staged ?? workspaceRef.current.gitStaged,
          updatedAt: Date.now(),
        };
        workspaceRef.current = nextWs;
        onUpdateWorkspace(nextWs);
      }
    }

    const logItem = {
      id: `sh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      command,
      stdout,
      stderr,
      exitCode,
      timestamp: Date.now(),
    };
    setShellLogs((prev) => [...prev.slice(-49), logItem]);

    if (appendToTerminal) {
      pushEntries({
        id: logItem.id,
        kind: 'shell',
        command,
        content: [stdout, stderr ? `[stderr]\n${stderr}` : ''].filter(Boolean).join('\n') || '(no output)',
        exitCode,
        timestamp: Date.now(),
      });
    }
    return { stdout, stderr, exitCode, durationMs: Date.now() - start };
  };

  // Bridge-aware tool execution
  const executeTool = async (call: NormalizedToolCall): Promise<{ output: string; diff?: string; isError?: boolean }> => {
    const ws = workspaceRef.current;
    const files = { ...ws.files };
    const args = call.arguments || {};

    switch (call.name) {
      case 'Read': {
        const p = String(args.path || '').replace(/^\/+/, '');
        if (bridge.connected) {
          const r = await fetch(`${bridge.url.replace(/\/+$/, '')}/fs/read`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bridge.token.trim()}` },
            body: JSON.stringify({ path: p, root: localRoot }),
          });
          const data = await r.json();
          if (!r.ok) return { output: data.error || 'Failed to read file', isError: true };
          return { output: String(data.content || '') };
        }
        if (!(p in files)) return { output: `File not found: ${p}`, isError: true };
        return { output: files[p] };
      }

      case 'Write': {
        const p = String(args.path || '').replace(/^\/+/, '');
        const content = String(args.content ?? '');
        const prev = (isLocalWorkspace ? localFileCache[p] : files[p]) ?? '';
        const diff = buildUnifiedDiff(p, prev, content);
        if (bridge.connected) {
          const r = await fetch(`${bridge.url.replace(/\/+$/, '')}/fs/write`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bridge.token.trim()}` },
            body: JSON.stringify({ path: p, content, root: localRoot }),
          });
          const data = await r.json();
          if (!r.ok) return { output: data.error || 'Failed to write file', isError: true };
          if (isLocalWorkspace) {
            setLocalFileCache((c) => ({ ...c, [p]: content }));
            void refreshLocalFiles();
          }
          return { output: `Wrote ${p} (${content.length} chars) on Local Bridge.`, diff };
        }
        files[p] = content;
        const nextWs = { ...ws, files, updatedAt: Date.now() };
        workspaceRef.current = nextWs;
        onUpdateWorkspace(nextWs);
        if (!openTabs.includes(p)) setOpenTabs((t) => [...t, p]);
        setActiveFile(p);
        return { output: `Wrote ${p} (${content.length} bytes).`, diff };
      }

      case 'Edit': {
        const p = String(args.path || '').replace(/^\/+/, '');
        const oldStr = String(args.old_string ?? '');
        const newStr = String(args.new_string ?? '');
        if (bridge.connected) {
          const r = await fetch(`${bridge.url.replace(/\/+$/, '')}/fs/edit`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bridge.token.trim()}` },
            body: JSON.stringify({ path: p, old_string: oldStr, new_string: newStr, root: localRoot }),
          });
          const data = await r.json();
          if (!r.ok) return { output: data.error || 'Failed to edit file', isError: true };
          if (isLocalWorkspace) {
            void refreshLocalFiles();
          }
          return { output: `Edited ${p} on Local Bridge.`, diff: buildUnifiedDiff(p, oldStr, newStr) };
        }
        if (!(p in files)) return { output: `File not found: ${p}`, isError: true };
        const prev = files[p];
        if (!oldStr || !prev.includes(oldStr)) {
          return { output: `old_string was not found verbatim in ${p}. Call Read first to verify exact text.`, isError: true };
        }
        const nextContent = prev.replace(oldStr, newStr);
        const diff = buildUnifiedDiff(p, prev, nextContent);
        files[p] = nextContent;
        const nextWs = { ...ws, files, updatedAt: Date.now() };
        workspaceRef.current = nextWs;
        onUpdateWorkspace(nextWs);
        if (!openTabs.includes(p)) setOpenTabs((t) => [...t, p]);
        setActiveFile(p);
        return { output: `Applied edit to ${p}.`, diff };
      }

      case 'Glob': {
        const pat = String(args.pattern || '*');
        if (isLocalWorkspace && localRoot && bridge.connected) {
          const r = await fetch(`${bridge.url.replace(/\/+$/, '')}/fs/glob`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bridge.token.trim()}` },
            body: JSON.stringify({ pattern: pat, root: localRoot }),
          });
          const data = await r.json();
          if (!r.ok) return { output: data.error || 'Glob failed', isError: true };
          return { output: (data.files || []).join('\n') || '(no matching files)' };
        }
        const regex = new RegExp(
          '^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$',
          'i'
        );
        const matches = Object.keys(files)
          .sort()
          .filter((f) => regex.test(f) || regex.test(f.split('/').pop() || f));
        return { output: matches.join('\n') || '(no matching files)' };
      }

      case 'Grep': {
        const pat = String(args.pattern || '');
        const filter = String(args.path || '');
        if (isLocalWorkspace && localRoot && bridge.connected) {
          const r = await fetch(`${bridge.url.replace(/\/+$/, '')}/fs/grep`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bridge.token.trim()}` },
            body: JSON.stringify({ pattern: pat, path: filter, root: localRoot }),
          });
          const data = await r.json();
          if (!r.ok) return { output: data.error || 'Grep failed', isError: true };
          return { output: (data.matches || []).join('\n') || '(no matches)' };
        }
        let re: RegExp;
        try {
          re = new RegExp(pat, 'i');
        } catch {
          re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        }
        const out: string[] = [];
        for (const [p, text] of Object.entries(files)) {
          if (filter && !p.includes(filter)) continue;
          text.split('\n').forEach((line, idx) => {
            if (re.test(line)) out.push(`${p}:${idx + 1}: ${line}`);
          });
        }
        return { output: out.slice(0, 80).join('\n') || '(no matches)' };
      }

      case 'Bash': {
        const parsedBash = normalizeBashArgs(args);
        if (!parsedBash.ok) {
          return {
            output: parsedBash.error || 'Empty command rejected.',
            isError: true,
          };
        }
        const res = await runShellCommand(parsedBash.command, false);
        const combined = [res.stdout, res.stderr ? `[stderr]\n${res.stderr}` : ''].filter(Boolean).join('\n');
        return {
          output: combined || `(exit ${res.exitCode})`,
          isError: res.exitCode !== 0,
        };
      }

      case 'WebFetch': {
        const url = String(args.url || '');
        const wfHeaders = await attachOptionalBearerAuthHeader({ 'Content-Type': 'application/json' });
        const r = await fetch('/api/webfetch', {
          method: 'POST',
          headers: wfHeaders,
          body: JSON.stringify({ url }),
        });
        const data = await r.json().catch(() => ({ ok: false, error: 'Invalid response from /api/webfetch' }));
        if (!data.ok) return { output: data.error || 'WebFetch failed', isError: true };
        return { output: String(data.content || '').slice(0, 6000) };
      }

      case 'TodoWrite': {
        const rawTodos = Array.isArray(args.todos) ? args.todos : [];
        const normalized: TerminalTodo[] = rawTodos.map((t, i) => {
          const item = t as Record<string, unknown>;
          return {
            id: String(item.id || `todo_${i}`),
            content: String(item.content || 'Task'),
            status:
              item.status === 'completed' || item.status === 'in_progress'
                ? item.status
                : 'pending',
          };
        });
        const nextSession = { ...sessionRef.current, todos: normalized, updatedAt: Date.now() };
        sessionRef.current = nextSession;
        onUpdateSession(nextSession);
        setInspectorTab('plan');
        return { output: `Updated ${normalized.length} task(s) in Plan & Tasks.` };
      }

      case 'ActivateSkill': {
        const query = String(args.name || '').trim();
        const reason = String(args.reason || 'Matched task context').trim();
        if (!query) return { output: 'Provide a skill name or slug to activate.', isError: true };
        if (skillActivationMode === 'disabled') {
          return { output: 'Skills Engine is currently set to Disabled in Extensions → Skills.', isError: true };
        }
        const qLower = query.toLowerCase();
        const excludedSet = new Set(excludedSkillIds);
        const skill = nativeSkills.find(
          (s) =>
            !s.inaccessible &&
            !excludedSet.has(s.id) &&
            (skillActivationMode === 'automatic' || s.enabled) &&
            (s.slug.toLowerCase() === qLower ||
              s.name.toLowerCase() === qLower ||
              s.id === query)
        );
        if (!skill) {
          return {
            output:
              skillActivationMode === 'automatic'
                ? `Skill "${query}" was not found among available (non-excluded) skills.`
                : `Skill "${query}" was not found among enabled skills. Enable it or switch to Automatic mode in Extensions → Skills.`,
            isError: true,
          };
        }
        setSkillActivations((prev) => {
          const filtered = prev.filter((a) => a.skillId !== skill.id);
          return [
            {
              skillId: skill.id,
              skillName: skill.name,
              reason: 'tool-call' as const,
              matchedTerms: [reason],
              selectionReason: reason,
              activatedAt: Date.now(),
              active: true,
              loadedResources: [],
            },
            ...filtered,
          ].slice(0, 40);
        });
        let skillBody = skill.body;
        if (!skillBody && bridge.connected && skill.dirPath) {
          try {
            const loaded = await bridgeReadExtResource(bridge, skill.dirPath, 'SKILL.md');
            skillBody = loaded.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
          } catch {
            skillBody = '';
          }
        }
        const companionSummary = [
          skill.scripts.length ? `Scripts: ${skill.scripts.join(', ')}` : '',
          skill.references.length ? `References: ${skill.references.join(', ')}` : '',
          skill.assets.length ? `Assets: ${skill.assets.join(', ')}` : '',
          skill.externalTools.length ? `External tools: ${skill.externalTools.join(', ')}` : '',
          skill.mcpDependencies.length ? `MCP servers: ${skill.mcpDependencies.join(', ')}` : '',
        ].filter(Boolean);
        return {
          output: [
            `Activated skill: ${skill.name} (${skill.sourceLibrary})`,
            `Source: ${skill.filePath}`,
            ...companionSummary,
            '',
            skillBody || '(SKILL.md body is empty)',
          ].join('\n'),
        };
      }

      case 'ReadSkillResource': {
        const skillQuery = String(args.skill || '').trim().toLowerCase();
        const relRes = String(args.resource || '').trim();
        const skill = nativeSkills.find(
          (s) => s.slug.toLowerCase() === skillQuery || s.name.toLowerCase() === skillQuery
        );
        if (!skill) return { output: `Skill "${args.skill}" not found.`, isError: true };
        const safeFull = resolveSafeSkillResourcePath(skill, relRes);
        if (!safeFull) {
          return { output: `Blocked unsafe resource path "${relRes}". Only relative paths inside the skill folder are allowed.`, isError: true };
        }
        if (!bridge.connected) {
          return { output: 'Connect the Local Companion Bridge to read companion skill resources from disk.', isError: true };
        }
        try {
          const data = await bridgeReadExtResource(bridge, skill.dirPath, relRes);
          setSkillActivations((prev) =>
            prev.map((a) =>
              a.skillId === skill.id && !a.loadedResources.includes(relRes)
                ? { ...a, loadedResources: [...a.loadedResources, relRes] }
                : a
            )
          );
          return { output: data.content.slice(0, 12000) };
        } catch (err) {
          return { output: err instanceof Error ? err.message : 'Failed to read skill resource', isError: true };
        }
      }

      case 'Agent': {
        const task = String(args.task || 'Inspect project');
        const requestedName = String(args.agent || '').trim();
        const rtSnap = getUnifiedRuntimeSnapshot();
        const matchedAgent = requestedName
          ? resolveAgentByName(rtSnap.agents, requestedName)
          : selectBestAgentForTask(rtSnap.agents, task);
        const scopedFiles = (isLocalWorkspace ? localFiles : Object.keys(files)).sort().slice(0, 80);
        const workspaceSummary = `Workspace files (${isLocalWorkspace ? localFiles.length : Object.keys(files).length}): ${scopedFiles.join(', ') || '(none)'}`;
        if (matchedAgent) {
          const connectedMcpNames = rtSnap.mcpServers
            .filter((m) => m.status === 'connected')
            .map((m) => m.name);
          const execRec = await runAgentTask({
            agent: matchedAgent,
            task,
            origin: executionOrigin,
            parentModel: activeModel,
            parentProviderId: activeProviderId,
            parentPermissionMode: permissionMode,
            skills: rtSnap.skills,
            skillActivationMode: rtSnap.skillActivationMode,
            maxSkillsPerTask: rtSnap.maxSkillsPerTask,
            excludedSkillIds: rtSnap.excludedSkillIds,
            binaryStatuses: rtSnap.binaryStatuses,
            connectedMcpServers: connectedMcpNames,
            skillBodies: lazySkillBodiesRef.current,
            routerCache: getSharedSkillRouterCache(),
            rules: rtSnap.rules,
            activePaths: activeFile ? [activeFile] : [],
            workspaceSummary,
            signal: abortRef.current?.signal,
            saveMemorySummary: true,
            onUpdate: (rec) => {
              upsertAgentExecutionInRuntime(rec);
            },
            onHook: async ({ event, correlationId, payload }) => {
              await dispatchUnifiedHooks({
                origin: executionOrigin,
                correlationId,
                context: {
                  event,
                  toolName: 'Agent',
                  sessionId: sessionRef.current.id,
                  workspaceId: workspaceRef.current.id,
                  agentId: typeof payload.agentName === 'string' ? payload.agentName : undefined,
                  payload,
                },
                allowExecution: Boolean(bridge.connected && localRoot),
                requireTrust: true,
                signal: abortRef.current?.signal,
                runCommandHook: (hook, stdinJson, timeoutMs) =>
                  bridgeExecHook(bridge, { root: localRoot || bridge.cwd, command: hook.commandOrUrl, stdinJson, timeoutMs }),
              });
            },
            runner: async (req) => {
              let outputText = '';
              let errText: string | undefined;
              await streamLLM(
                activeProvider,
                {
                  model: req.model,
                  systemInstruction: req.systemPrompt,
                  messages: [{ role: 'user', content: req.prompt }],
                  temperature: activeProvider.id === 'gemini' ? undefined : 0.2,
                },
                {
                  signal: req.signal,
                  onEvent: (ev) => {
                    if (ev.type === 'text') outputText += ev.delta;
                    else if (ev.type === 'error') {
                      errText = ev.hint && ev.hint !== ev.message ? `${ev.message}\n${ev.hint}` : ev.message;
                    }
                  },
                },
                { bridge, allProviders: providers, resetOnMidStreamFailover: true }
              );
              return {
                output: outputText.trim(),
                error: errText && !outputText.trim() ? errText : undefined,
                aborted: Boolean(req.signal?.aborted),
                modelUsed: req.model,
              };
            },
          });
          const header = `[Agent @${execRec.agentName} · ${executionOrigin} · ${execRec.model} · ${execRec.status}${execRec.activatedSkills?.length ? ` · skills: ${execRec.activatedSkills.join(', ')}` : ''}]`;
          return {
            output: `${header}\n${execRec.output || execRec.error || 'Agent completed with empty output.'}`,
            isError: execRec.status === 'error' || execRec.status === 'denied' || execRec.status === 'cancelled',
          };
        }
        return {
          output: `No enabled agent matched "${requestedName || task}". Available workspace files (${isLocalWorkspace ? localFiles.length : Object.keys(files).length}): ${scopedFiles.join(', ')}`,
        };
      }

      default:
        if (call.name.startsWith('mcp__')) {
          const mcpResult = await executeUnifiedMcpTool({
            origin: executionOrigin,
            qualifiedToolName: call.name,
            args: (call.arguments || {}) as Record<string, unknown>,
            workspaceId: workspaceRef.current.id,
            permissionMode,
            signal: abortRef.current?.signal,
            transport: {
              callTool: async (server, toolName, toolArgs, signal) => {
                if (bridge.connected) {
                  return bridgeCallMcpTool(
                    bridge,
                    {
                      serverId: server.id,
                      trusted: server.trusted,
                      transport: server.transport,
                      command: server.command,
                      argsList: server.args,
                      url: server.url,
                      sessionId: server.sessionId,
                      root: localRoot || bridge.cwd,
                      toolName,
                      args: toolArgs,
                    },
                    signal
                  );
                }
                if (server.transport === 'stdio') {
                  return {
                    ok: false,
                    isError: true,
                    error: `stdio MCP server "${server.name}" requires the Local Companion Bridge to be connected.`,
                  };
                }
                if (!server.url) {
                  return { ok: false, isError: true, error: `MCP server "${server.name}" is missing an endpoint URL.` };
                }
                const mcpHeaders = await attachOptionalBearerAuthHeader({ 'Content-Type': 'application/json' });
                const authzRes = await fetch('/api/mcp/authorize', {
                  method: 'POST',
                  headers: mcpHeaders,
                  body: JSON.stringify({
                    url: server.url,
                    userConfirmedTrust: server.trusted === true,
                  }),
                  signal,
                }).catch(() => null);
                const authzData = authzRes && authzRes.ok ? await authzRes.json().catch(() => null) : null;
                const trustToken = typeof authzData?.trustToken === 'string' ? authzData.trustToken : undefined;
                const res = await fetch('/api/mcp/call', {
                  method: 'POST',
                  headers: mcpHeaders,
                  body: JSON.stringify({
                    url: server.url,
                    toolName,
                    args: toolArgs,
                    sessionId: server.sessionId,
                    ...(trustToken ? { trustToken } : {}),
                  }),
                  signal,
                });
                const data = await res.json().catch(() => ({ ok: false, isError: true, error: 'Invalid JSON response from /api/mcp/call' }));
                return {
                  ok: Boolean(data.ok),
                  isError: Boolean(data.isError ?? !data.ok),
                  content: Array.isArray(data.content) ? data.content : undefined,
                  structuredContent: data.structuredContent,
                  error: data.error,
                };
              },
            },
          });
          return {
            output: mcpResult.output || mcpResult.log.error || `MCP tool ${call.name} (${mcpResult.log.status})`,
            isError: !mcpResult.ok,
          };
        }
        return { output: `Unknown tool: ${call.name}`, isError: true };
    }
  };

  // Build project context system prompt
  const buildSystemPrompt = (mode: PermissionMode) => {
    const ws = workspaceRef.current;
    const fileList = isLocalWorkspace ? localFiles : Object.keys(ws.files);
    const fileTree = [...fileList].sort().slice(0, 120).join('\n');
    const memory =
      (isLocalWorkspace ? localFileCache['CLAUDE.md'] : ws.files['CLAUDE.md'] || ws.files['AGENTS.md']) || '';
    const goalLine = sessionRef.current.goal
      ? `\nACTIVE GOAL (keep pursuing until clearly met): ${sessionRef.current.goal}\n`
      : '';
    const addDirLine =
      ws.addDirs && ws.addDirs.length > 0
        ? `\nAdditional approved directories (--add-dir): ${ws.addDirs.join(', ')}\n`
        : '';
    const meta = getPermissionModeMeta(mode);
    const compactNativeCatalog = buildCompactSkillCatalogPrompt(nativeSkills, 40, {
      mode: skillActivationMode,
      excludedIds: excludedSkillIds,
    });
    const activeSkillsText = buildActivatedSkillsPrompt(
      nativeSkills.map((s) =>
        s.body ? s : lazySkillBodiesRef.current[s.id] ? { ...s, body: lazySkillBodiesRef.current[s.id] } : s
      ),
      skillActivations
    );
    const legacySkillIndex =
      !compactNativeCatalog && extensionScan?.skills && extensionScan.skills.length > 0
        ? `\nAvailable Skills (metadata only — Read SKILL.md when relevant):\n${extensionScan.skills
            .map((s) => `- /${s.name}: ${s.description || 'no description'}`)
            .join('\n')}\n`
        : '';
    const skillIndex = compactNativeCatalog ? `\n${compactNativeCatalog}\n` : legacySkillIndex;
    const activeSkillBlock = activeSkillsText ? `\n${activeSkillsText}\n` : '';
    const { selected: activeRuleRecords } = selectActiveRules(
      nativeRules,
      activeFile ? [activeFile] : []
    );
    const rulesBlock = activeRuleRecords.length > 0
      ? `\n${formatContextRulesPrompt(activeRuleRecords)}\n`
      : '';
    const styleLine =
      outputStyle !== 'default'
        ? `\nOutput Style: ${outputStyle}.\n`
        : '';
    const appendLine = systemPromptAppend.trim()
      ? `\nUser Instructions:\n${systemPromptAppend.trim()}\n`
      : '';
    const terminalRuntimePrompt = `You are TriCode Studio's agentic coding terminal, operating like Claude Code CLI.
Runtime environment: ${isLocalWorkspace && bridge.connected ? `Local Folder on disk (${bridge.os || 'local'}) root=${localRoot}` : bridge.connected ? `Local Companion Bridge (${bridge.os || 'local'}) cwd=${bridge.cwd}` : 'Browser Virtual Workspace (in-memory filesystem + virtual shell)'}.
Permission mode: ${mode} (${meta.label} — ${meta.description}).
${goalLine}${addDirLine}${styleLine}${skillIndex}${activeSkillBlock}${rulesBlock}${appendLine}
Workspace files (${fileList.length}):
${fileTree}

${memory && activeRuleRecords.length === 0 ? `Project Memory (CLAUDE.md):\n${memory}\n` : ''}
Use the declared tools (Read, Write, Edit, Glob, Grep, Bash, WebFetch, TodoWrite, AskUserQuestion, Agent, ActivateSkill, ReadSkillResource) whenever inspecting or modifying the codebase. For Bash tool calls, always pass a non-empty string in \`command\`. When a task matches a skill in the catalog, call ActivateSkill first instead of guessing its workflow. Keep prose crisp, direct, and grounded in actual file contents.`;

    try {
      const brainPrompt = buildUnifiedBrainPromptFromRuntime({
        goal: sessionRef.current.goal || 'Active Claude Code Terminal coding session',
        origin: 'terminal',
        runtimeConstraintsBlock: terminalRuntimePrompt,
      });
      return `${brainPrompt.systemInstruction}\n\n### Terminal Session Runtime Context\n${terminalRuntimePrompt}`;
    } catch {
      return terminalRuntimePrompt;
    }
  };

  // Real installed `claude -p` CLI execution engine (via Companion Bridge stream-json)
  const runClaudeCliTurn = async (
    promptText: string,
    opts?: {
      overrideMode?: PermissionMode;
      extraAllowRules?: string[];
      autoDispatchId?: string;
      autoBadge?: string;
      cycleNumber?: number;
    }
  ) => {
    const turnStartedAt = Date.now();
    const turnStartEntryCount = sessionRef.current.entries.length;
    let turnExitError: string | undefined;
    let turnAborted = false;

    if (!bridge.connected || !localRoot) {
      const msg = 'Connect the Local Companion Bridge and open a local folder to run claude CLI.';
      onToast(msg, 'error');
      if (opts?.autoDispatchId) {
        onAutoDispatchComplete?.(
          opts.autoDispatchId,
          buildExecutionReportFromEntries({
            entries: [],
            prompt: promptText,
            engine: 'claude-cli',
            provider: 'claude',
            model: activeModel || 'claude-cli',
            durationMs: Date.now() - turnStartedAt,
            exitError: msg,
            cycleNumber: opts.cycleNumber,
          })
        );
      }
      return;
    }
    const effectiveMode = opts?.overrideMode ?? permissionMode;
    const allowedTools = Array.from(
      new Set([...(sessionRef.current.allowRules || []), ...(opts?.extraAllowRules || [])])
    );
    const disallowedTools = sessionRef.current.denyRules || [];

    pushEntries({
      id: `u_${Date.now()}`,
      kind: 'user',
      content: promptText,
      timestamp: Date.now(),
      autoBadge: opts?.autoBadge,
    });
    runStartedAtRef.current = Date.now();
    lastEventAtRef.current = Date.now();
    setElapsedSec(0);
    setIsStalled(false);
    phaseLabelRef.current = 'Launching local claude CLI…';
    setPhaseLabel('Launching local claude CLI…');
    setIsRunning(true);
    setCliDenials([]);
    setProviderError(null);
    const controller = new AbortController();
    abortRef.current = controller;

    const assistantId = `cli_a_${Date.now()}`;
    let assistantText = '';
    let createdAssistant = false;
    const discoveredDenials: Array<ParsedPermissionDenial & { promptText: string }> = [];

    try {
      const res = await fetch(`${bridge.url.replace(/\/+$/, '')}/claude-cli/run`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(bridge.token ? { Authorization: `Bearer ${bridge.token.trim()}` } : {}),
        },
        signal: controller.signal,
        body: JSON.stringify({
          prompt:
            effort === 'ultra'
              ? `[TriCode Ultra Orchestration Active: native --effort maps to highest supported flag "max". Apply deeper planning with explicit acceptance criteria, single-writer minimal edits, negative/edge-case verification, and independent review before declaring done. Do not trigger hidden parallel provider calls.]\n\n${promptText}`
              : promptText,
          root: localRoot,
          permissionMode: effectiveMode,
          addDirs: workspaceRef.current.addDirs || [],
          pluginDirs: activePluginDirs,
          allowedTools,
          disallowedTools,
          model: activeProviderId === 'claude' ? activeModel : '',
          effort,
          resumeSessionId: sessionRef.current.claudeSessionId || undefined,
          claudeConfigDir: claudeConfigDir.trim() || undefined,
          includePartialMessages: true,
        }),
      });
      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => ({}));
        const errMsg = errData.error || `HTTP ${res.status}`;
        turnExitError = `[claude CLI] ${errMsg}`;
        pushEntries({
          id: `err_${Date.now()}`,
          kind: 'error',
          content: turnExitError,
          timestamp: Date.now(),
        });
        return;
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        markActivity('Streaming claude CLI output…');
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const raw of lines) {
          const line = raw.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const frame = JSON.parse(payload) as {
              type?: string;
              event?: Record<string, unknown>;
              data?: unknown;
              text?: string;
              message?: string;
              exitCode?: number;
            };
            const cliPayload =
              frame.type === 'cli_event'
                ? ((frame.event && typeof frame.event === 'object'
                    ? frame.event
                    : frame.data && typeof frame.data === 'object'
                    ? frame.data
                    : null) as Record<string, unknown> | null)
                : null;
            if (cliPayload) {
              const ev = cliPayload;
              if (typeof ev.session_id === 'string' && ev.session_id) {
                const updated = {
                  ...sessionRef.current,
                  claudeSessionId: ev.session_id,
                  updatedAt: Date.now(),
                };
                sessionRef.current = updated;
                onUpdateSession(updated);
              }
              const parsedDenials = parsePermissionDenialsFromCliEvent(ev);
              for (const d of parsedDenials) {
                discoveredDenials.push({ ...d, promptText });
              }
              // Extract assistant/partial text
              let delta = '';
              if (ev.type === 'stream_event' && ev.event && typeof ev.event === 'object') {
                const inner = ev.event as Record<string, unknown>;
                const dObj = inner.delta as Record<string, unknown> | undefined;
                if (dObj && typeof dObj.text === 'string') delta = dObj.text;
              } else if (ev.type === 'assistant' && ev.message && typeof ev.message === 'object') {
                const msg = ev.message as { content?: Array<{ type?: string; text?: string }> };
                const joined = (msg.content || [])
                  .filter((c) => c.type === 'text' && c.text)
                  .map((c) => c.text)
                  .join('');
                if (joined && !assistantText) delta = joined;
              } else if (ev.type === 'result' && typeof ev.result === 'string') {
                if (ev.is_error) {
                  if (isHarmlessClaudeCliNotice(ev.result)) {
                    pushEntries({
                      id: `note_${Date.now()}`,
                      kind: 'system',
                      content: `[claude notice] ${ev.result}`,
                      timestamp: Date.now(),
                    });
                  } else {
                    turnExitError = turnExitError || ev.result;
                    pushEntries({
                      id: `err_${Date.now()}`,
                      kind: 'error',
                      content: `[claude CLI error] ${ev.result}`,
                      timestamp: Date.now(),
                    });
                  }
                } else if (!assistantText) {
                  delta = ev.result;
                }
              }
              if (delta) {
                assistantText += delta;
                if (!createdAssistant) {
                  createdAssistant = true;
                  pushEntries({
                    id: assistantId,
                    kind: effectiveMode === 'plan' ? 'plan' : 'assistant',
                    content: assistantText,
                    timestamp: Date.now(),
                    provider: 'claude',
                    model: 'claude-cli',
                    isStreaming: true,
                  });
                } else {
                  patchEntry(assistantId, (e) => ({ ...e, content: assistantText }));
                }
              }
            } else if (frame.type === 'stderr' && (frame.text || typeof frame.data === 'string')) {
              const stdText = String(frame.text || frame.data || '');
              pushEntries({
                id: `err_std_${Date.now()}`,
                kind: 'system',
                content: isHarmlessClaudeCliNotice(stdText)
                  ? `[claude notice] ${stdText}`
                  : `[claude stderr] ${stdText}`,
                timestamp: Date.now(),
              });
            } else if (frame.type === 'error' && frame.message) {
              if (isHarmlessClaudeCliNotice(frame.message)) {
                pushEntries({
                  id: `note_cli_${Date.now()}`,
                  kind: 'system',
                  content: `[claude notice] ${frame.message}`,
                  timestamp: Date.now(),
                });
              } else {
                turnExitError = turnExitError || frame.message;
                pushEntries({
                  id: `err_cli_${Date.now()}`,
                  kind: 'error',
                  content: `[claude CLI] ${frame.message}`,
                  timestamp: Date.now(),
                });
              }
            }
          } catch {
            // ignore partial JSON frame
          }
        }
      }
      if (createdAssistant) {
        patchEntry(assistantId, (e) => ({ ...e, isStreaming: false }));
      }
      if (discoveredDenials.length > 0) {
        setCliDenials(discoveredDenials);
      }
      void refreshLocalFiles();
      void refreshLocalGit();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        turnAborted = true;
      } else {
        turnExitError = err instanceof Error ? err.message : String(err);
        pushEntries({
          id: `err_${Date.now()}`,
          kind: 'error',
          content: `[claude CLI] ${turnExitError}`,
          timestamp: Date.now(),
        });
      }
    } finally {
      setIsRunning(false);
      setIsStalled(false);
      phaseLabelRef.current = turnAborted ? 'Stopped' : turnExitError ? 'Error' : 'Idle';
      setPhaseLabel(phaseLabelRef.current);
      onHeartbeatChangeRef.current?.({
        phaseLabel: phaseLabelRef.current,
        startedAt: runStartedAtRef.current,
        lastEventAt: lastEventAtRef.current,
        elapsedSec: Math.max(0, Math.floor((Date.now() - (runStartedAtRef.current || Date.now())) / 1000)),
        isRunning: false,
        isWaitingApproval: false,
        isStalled: false,
        engine: 'claude-cli',
        provider: 'claude',
        model: activeModel || 'claude-cli',
      });
      abortRef.current = null;
      if (opts?.autoDispatchId) {
        const turnEntries = sessionRef.current.entries.slice(turnStartEntryCount);
        onAutoDispatchComplete?.(
          opts.autoDispatchId,
          buildExecutionReportFromEntries({
            entries: turnEntries,
            prompt: promptText,
            engine: 'claude-cli',
            provider: 'claude',
            model: activeModel || 'claude-cli',
            durationMs: Date.now() - turnStartedAt,
            aborted: turnAborted,
            exitError: turnExitError,
            cycleNumber: opts.cycleNumber,
          })
        );
      }
    }
  };

  // Real multi-turn agentic loop
  const runAgentTurn = async (
    promptText: string,
    opts?: {
      sideQuestion?: boolean;
      overrideMode?: PermissionMode;
      autoDispatchId?: string;
      autoBadge?: string;
      cycleNumber?: number;
    }
  ) => {
    if (isRunning) {
      if (opts?.autoDispatchId) {
        onAutoDispatchComplete?.(
          opts.autoDispatchId,
          buildExecutionReportFromEntries({
            entries: [],
            prompt: promptText,
            engine,
            provider: activeProviderId,
            model: activeModel,
            durationMs: 0,
            exitError: 'Executor is already busy running another turn.',
            cycleNumber: opts.cycleNumber,
          })
        );
      }
      return;
    }

    if (engine === 'claude-cli' && isLocalWorkspace && !opts?.sideQuestion) {
      await runClaudeCliTurn(promptText, {
        overrideMode: opts?.overrideMode,
        autoDispatchId: opts?.autoDispatchId,
        autoBadge: opts?.autoBadge,
        cycleNumber: opts?.cycleNumber,
      });
      return;
    }

    const turnStartedAt = Date.now();
    const turnStartEntryCount = sessionRef.current.entries.length;
    const effectiveMode = opts?.overrideMode ?? permissionMode;

    // UserPromptSubmit shared hook lifecycle (never bypasses trust or permission engine)
    if (!opts?.sideQuestion && !opts?.autoDispatchId) {
      const promptHookRes = await dispatchUnifiedHooks({
        origin: executionOrigin,
        correlationId: `ups_${sessionRef.current.id}_${turnStartedAt}`,
        context: {
          event: 'UserPromptSubmit',
          sessionId: sessionRef.current.id,
          workspaceId: workspaceRef.current.id,
          permissionMode: effectiveMode,
          payload: { prompt: promptText },
        },
        allowExecution: Boolean(bridge.connected && localRoot),
        requireTrust: true,
        runCommandHook: (hook, stdinJson, timeoutMs) =>
          bridgeExecHook(bridge, { root: localRoot || bridge.cwd, command: hook.commandOrUrl, stdinJson, timeoutMs }),
      });
      if (promptHookRes.blocked || promptHookRes.stopped) {
        pushEntries({
          id: `e_hook_blk_${Date.now()}`,
          kind: 'error',
          content: promptHookRes.blockReason || 'Prompt blocked by UserPromptSubmit hook.',
          timestamp: Date.now(),
        });
        return;
      }
      if (promptHookRes.additionalContext.length > 0) {
        promptText = `${promptText}\n\n[Hook Context]\n${promptHookRes.additionalContext.join('\n')}`;
      }
    }

    // Expand @filename references into inline context
    const mentionedFiles: string[] = [];
    let expandedPrompt = promptText;
    const mentions = promptText.matchAll(/@([a-zA-Z0-9_./-]+)/g);
    for (const m of mentions) {
      const f = m[1];
      if (f in workspaceRef.current.files && !mentionedFiles.includes(f)) {
        mentionedFiles.push(f);
        expandedPrompt += `\n\n--- Attached @${f} ---\n${workspaceRef.current.files[f]}`;
      }
    }

    // Execute discovered custom slash commands, native commands, or skill slash workflows via shared commandExecutor
    const allSlashCommands = [...nativeCommands, ...buildSkillSlashCommands(nativeSkills)];
    const matchedCmd = matchSlashCommand(promptText, allSlashCommands, { includeDisabled: true });
    if (matchedCmd && (matchedCmd.command.body || !matchedCmd.command.enabled || matchedCmd.command.compatStatus === 'invalid')) {
      const cmdRes = await executeCommandTask({
        command: matchedCmd.command,
        rawArgs: matchedCmd.rawArgs,
        origin: executionOrigin,
        invokedBy: 'user',
        model: activeModel,
        providerId: activeProviderId,
        permissionMode: effectiveMode,
        commands: allSlashCommands,
        skills: nativeSkills,
        agents: nativeAgents,
        hooks: nativeHooks,
        rules: nativeRules,
        skillActivationMode,
        maxSkillsPerTask,
        excludedSkillIds,
        binaryStatuses: skillBinaryStatuses,
        connectedMcpServers: nativeMcpServers.filter((m) => m.status === 'connected').map((m) => m.name),
        cache: getSharedSkillRouterCache(),
        readFile: (relPath) => workspaceRef.current.files[relPath] ?? null,
        dryRun: false,
      });
      if (cmdRes.record.status === 'blocked' || cmdRes.record.status === 'denied' || cmdRes.record.status === 'error') {
        pushEntries({
          id: `e_cmd_err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'error',
          content: cmdRes.record.error || `Command ${matchedCmd.command.command} could not execute.`,
          timestamp: Date.now(),
        });
        return;
      }
      expandedPrompt = cmdRes.expandedPrompt || expandCommandArguments(matchedCmd.command.body || '', matchedCmd.rawArgs);
      if (cmdRes.warnings.length > 0) {
        pushEntries({
          id: `e_cmd_warn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'system',
          content: `Command ${matchedCmd.command.command} notices:\n- ${cmdRes.warnings.join('\n- ')}`,
          timestamp: Date.now(),
        });
      }
      if (cmdRes.record.activatedSkills.length > 0 || cmdRes.record.delegatedAgents.length > 0) {
        const parts: string[] = [];
        if (cmdRes.record.activatedSkills.length > 0) {
          parts.push(`skills: ${cmdRes.record.activatedSkills.join(', ')}`);
        }
        if (cmdRes.record.delegatedAgents.length > 0) {
          parts.push(`agent: @agent-${cmdRes.record.delegatedAgents.join(', ')}`);
        }
        if (cmdRes.record.loadedFiles.length > 0) {
          parts.push(`refs: ${cmdRes.record.loadedFiles.join(', ')}`);
        }
        pushEntries({
          id: `e_cmd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'system',
          content: `Executed ${matchedCmd.command.command} [${executionOrigin}] (${parts.join(' · ')})`,
          timestamp: Date.now(),
        });
      }
    } else if (!opts?.sideQuestion && nativeSkills.length > 0 && skillActivationMode !== 'disabled') {
      // Central Automatic Skill Router: hybrid scoring, dependency gating, conflict resolution & lazy loading
      const connectedMcpNames = nativeMcpServers
        .filter((m) => m.status === 'connected')
        .map((m) => m.name);
      const routed = routeSkillsForTask({
        prompt: promptText,
        skills: nativeSkills,
        mode: skillActivationMode,
        maxSkills: maxSkillsPerTask,
        excludedSkillIds,
        binaryStatuses: skillBinaryStatuses,
        connectedMcpServers: connectedMcpNames,
        activeSkillIds: skillActivations.filter((a) => a.active).map((a) => a.skillId),
        cache: getSharedSkillRouterCache(),
        allowExplicitMention: true,
      });

      if (routed.selected.length > 0) {
        const loadedBodies: Record<string, string> = {};
        for (const item of routed.selected) {
          const cachedBody = item.skill.body || lazySkillBodiesRef.current[item.skill.id] || '';
          if (cachedBody) {
            loadedBodies[item.skill.id] = cachedBody;
          } else if (bridge.connected && item.skill.dirPath) {
            try {
              const loaded = await bridgeReadExtResource(bridge, item.skill.dirPath, 'SKILL.md');
              const stripped = loaded.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
              if (stripped) {
                lazySkillBodiesRef.current[item.skill.id] = stripped;
                loadedBodies[item.skill.id] = stripped;
              }
            } catch {
              // Keep routing resilient if a single skill file cannot be read right now
            }
          }
        }

        const now = Date.now();
        const blockedSubstitutes = routed.skippedBlocked.slice(0, 4).map((b) => ({
          skillName: b.skill.name,
          reason: b.reasons[0] || 'Dependency or resource issue',
        }));
        const conflictNotes = routed.conflicts.map((c) => c.resolution);

        const activatedBatch: SkillActivationRecord[] = routed.selected.map((item) => ({
          skillId: item.skill.id,
          skillName: item.skill.name,
          reason: 'auto-router',
          matchedTerms: item.matchedTerms,
          selectionReason: item.selectionReason,
          stage: item.stage,
          priorityOrder: item.priorityOrder,
          score: item.score,
          blockedSubstitutes: blockedSubstitutes.length > 0 ? blockedSubstitutes : undefined,
          conflictNotes: conflictNotes.length > 0 ? conflictNotes : undefined,
          activatedAt: now,
          active: true,
          loadedResources:
            skillActivations.find((a) => a.skillId === item.skill.id)?.loadedResources || [],
        }));
        recordSkillActivationsInRuntime(activatedBatch, executionOrigin);

        const summary = formatSkillSelectionSummary(routed);
        if (summary) {
          pushEntries({
            id: `e_skill_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind: 'system',
            content: summary,
            timestamp: now,
          });
        }

        const promptBlock = buildSkillRouterPromptBlock(routed, loadedBodies);
        if (promptBlock) {
          expandedPrompt = `${expandedPrompt}\n\n${promptBlock}`;
        }
      } else if (routed.skippedBlocked.length > 0) {
        const summary = formatSkillSelectionSummary(routed);
        if (summary) {
          pushEntries({
            id: `e_skill_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind: 'system',
            content: summary,
            timestamp: Date.now(),
          });
        }
      }
    }

    // Create checkpoint snapshot before non-side turn
    let checkpointId: string | undefined;
    if (!opts?.sideQuestion) {
      checkpointId = `cp_${Date.now()}`;
      const checkpoint: TerminalCheckpoint = {
        id: checkpointId,
        label: promptText.slice(0, 64),
        timestamp: Date.now(),
        filesSnapshot: isLocalWorkspace ? { ...localFileCache } : { ...workspaceRef.current.files },
        entryCount: sessionRef.current.entries.length,
      };
      const cur = sessionRef.current;
      const updated = { ...cur, checkpoints: [...cur.checkpoints.slice(-24), checkpoint] };
      sessionRef.current = updated;
      onUpdateSession(updated);
    }

    const userEntry: TerminalEntry = {
      id: `u_${Date.now()}`,
      kind: 'user',
      content: promptText,
      timestamp: Date.now(),
      checkpointId,
      isSideQuestion: opts?.sideQuestion,
      attachments: mentionedFiles.length ? mentionedFiles : undefined,
      autoBadge: opts?.autoBadge,
    };
    pushEntries(userEntry);

    runStartedAtRef.current = Date.now();
    lastEventAtRef.current = Date.now();
    setElapsedSec(0);
    setIsStalled(false);
    phaseLabelRef.current = `Sending to ${activeProvider.id}:${activeModel}…`;
    setPhaseLabel(phaseLabelRef.current);
    setIsRunning(true);
    setFallbackBanner(null);
    setProviderError(null);
    setShowErrorDetails(false);
    const controller = new AbortController();
    abortRef.current = controller;

    // Assemble cross-turn conversation history cleanly.
    // IMPORTANT: Never replay rawSteps containing function_call steps from session.entries
    // when tool result entries are not paired next to them — doing so triggers Gemini 400
    // thought_signature errors on subsequent cycles. Verbatim rawSteps ARE replayed inside
    // the active multi-turn tool loop below, strictly paired with matching function_result entries.
    const conversation: NormalizedMessage[] = [];
    if (!opts?.sideQuestion) {
      const slicedEntries = sessionRef.current.entries.slice(freshContextAfterIdx).slice(-30);
      for (const e of slicedEntries) {
        if (e.isSideQuestion) continue;
        if (e.kind === 'user') {
          conversation.push({
            role: 'user',
            content: e.id === userEntry.id ? expandedPrompt : e.content,
          });
        } else if (e.kind === 'assistant' || e.kind === 'plan') {
          const textOnly = (e.content || '').trim();
          if (!textOnly) continue;
          conversation.push({
            role: 'assistant',
            content: textOnly,
            sourceProvider: e.sourceProvider || e.provider,
            sourceModel: e.sourceModel || e.model,
          });
        }
      }
    } else {
      conversation.push({ role: 'user', content: expandedPrompt });
    }

    const systemInstruction = opts?.sideQuestion
      ? `Answer this quick side question concisely without calling tools. Workspace: ${workspaceRef.current.name}`
      : buildSystemPrompt(effectiveMode);

    const maxTurns = opts?.sideQuestion ? 1 : 25;
    let consecutiveThoughtSigErrors = 0;
    let consecutiveEmptyBashErrors = 0;
    let repeatedGuardTriggered = false;

    try {
      for (let turn = 0; turn < maxTurns; turn++) {
        if (controller.signal.aborted || repeatedGuardTriggered) break;
        markActivity(turn === 0 ? `Sending to ${activeProvider.id}:${activeModel}…` : `Thinking (step ${turn + 1})…`);

        const assistantId = `a_${Date.now()}_${turn}`;
        const thinkingId = `th_${Date.now()}_${turn}`;
        let createdThinking = false;
        let assistantText = '';
        let thinkingText = '';
        const pendingCalls: NormalizedToolCall[] = [];
        let turnRawSteps: Array<Record<string, unknown>> | undefined;
        let createdAssistant = false;

        let servedProvider: ProviderId = activeProvider.id;
        let servedModel: string = activeModel;

        const dynamicTools = [
          ...AGENT_TOOLS,
          ...getConnectedMcpToolDefinitions(nativeMcpServers),
        ];
        await streamLLM(
          activeProvider,
          {
            model: activeModel,
            systemInstruction,
            messages: conversation,
            tools: opts?.sideQuestion ? undefined : dynamicTools,
            effort,
          },
          {
            signal: controller.signal,
            onEvent: (ev) => {
              if (ev.type === 'meta') {
                servedProvider = ev.provider;
                servedModel = ev.model;
                markActivity(`Connected to ${ev.provider}:${ev.model}…`);
                if (ev.fallbackFrom) {
                  setFallbackBanner(`Failover: ${ev.fallbackFrom} → ${ev.provider}:${ev.model} answered`);
                }
              } else if (ev.type === 'thinking') {
                markActivity('Reasoning…');
                thinkingText += ev.delta;
                if (!createdThinking) {
                  createdThinking = true;
                  pushEntries({
                    id: thinkingId,
                    kind: 'thinking',
                    content: thinkingText,
                    timestamp: Date.now(),
                    provider: servedProvider,
                    model: servedModel,
                  });
                } else {
                  patchEntry(thinkingId, (e) => ({ ...e, content: thinkingText }));
                }
              } else if (ev.type === 'text') {
                markActivity('Streaming reply…');
                assistantText += ev.delta;
                if (!createdAssistant) {
                  createdAssistant = true;
                  pushEntries({
                    id: assistantId,
                    kind: effectiveMode === 'plan' ? 'plan' : 'assistant',
                    content: assistantText,
                    timestamp: Date.now(),
                    provider: servedProvider,
                    model: servedModel,
                    sourceProvider: servedProvider,
                    sourceModel: servedModel,
                    isStreaming: true,
                    isSideQuestion: opts?.sideQuestion,
                  });
                } else {
                  patchEntry(assistantId, (e) => ({
                    ...e,
                    content: assistantText,
                    provider: servedProvider,
                    model: servedModel,
                    sourceProvider: servedProvider,
                    sourceModel: servedModel,
                  }));
                }
              } else if (ev.type === 'tool_call') {
                markActivity(`Preparing tool: ${ev.call.name}…`);
                pendingCalls.push(ev.call);
              } else if (ev.type === 'raw_steps') {
                turnRawSteps = ev.steps;
                if (createdAssistant) {
                  patchEntry(assistantId, (e) => ({
                    ...e,
                    rawSteps: ev.steps,
                    sourceProvider: ev.provider,
                    sourceModel: ev.model,
                  }));
                }
              } else if (ev.type === 'usage') {
                const cur = sessionRef.current;
                const updated = {
                  ...cur,
                  totalInputTokens: cur.totalInputTokens + (ev.inputTokens || 0),
                  totalOutputTokens: cur.totalOutputTokens + (ev.outputTokens || 0),
                };
                sessionRef.current = updated;
                onUpdateSession(updated);
              } else if (ev.type === 'error') {
                markActivity('Encountered error');
                const errMsg = ev.hint && ev.hint !== ev.message ? `${ev.message}\n${ev.hint}` : ev.message;
                if (/thought_signature|thoughtSignature|missing.*signature/i.test(errMsg)) {
                  consecutiveThoughtSigErrors += 1;
                }
                setProviderError({
                  message: errMsg,
                  providerId: activeProvider.id,
                  model: activeModel,
                  promptText,
                  code: ev.code,
                  retryAfter: ev.retryAfter,
                  diagnostic: ev.diagnostic,
                });
                setShowErrorDetails(false);
                pushEntries({
                  id: `err_${Date.now()}`,
                  kind: 'error',
                  content: `[${activeProvider.id}:${activeModel}] ${errMsg}`,
                  timestamp: Date.now(),
                  provider: activeProvider.id,
                  model: activeModel,
                });
                if (consecutiveThoughtSigErrors >= 2) {
                  repeatedGuardTriggered = true;
                  pushEntries({
                    id: `warn_sig_${Date.now()}`,
                    kind: 'system',
                    content:
                      'Repeated Gemini thought_signature error detected twice in a row. Stopping this loop cleanly so you can start a fresh context or switch model without burning quota.',
                    timestamp: Date.now(),
                  });
                }
              }
            },
          },
          { bridge }
        );

        if (createdAssistant) {
          patchEntry(assistantId, (e) => ({ ...e, isStreaming: false }));
        }
        if (effectiveMode === 'plan' && assistantText) {
          const cur = sessionRef.current;
          const updated = { ...cur, planMarkdown: assistantText };
          sessionRef.current = updated;
          onUpdateSession(updated);
          setInspectorTab('plan');
        }

        // Track approximate token usage if provider did not send usage frame
        if (assistantText) {
          const cur = sessionRef.current;
          if (cur.totalOutputTokens === 0) {
            const updated = {
              ...cur,
              totalInputTokens: cur.totalInputTokens + estimateTokens(expandedPrompt),
              totalOutputTokens: cur.totalOutputTokens + estimateTokens(assistantText),
            };
            sessionRef.current = updated;
            onUpdateSession(updated);
          }
        }

        if (pendingCalls.length === 0 || controller.signal.aborted || repeatedGuardTriggered) {
          break;
        }
        consecutiveThoughtSigErrors = 0;

        conversation.push({
          role: 'assistant',
          content: assistantText,
          toolCalls: pendingCalls,
          rawSteps: turnRawSteps,
          sourceProvider: servedProvider,
          sourceModel: servedModel,
        });

        // Execute each tool call with validation & permission gating
        for (const call of pendingCalls) {
          if (controller.signal.aborted || repeatedGuardTriggered) break;
          const cardId = `tc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

          // Validate Bash args BEFORE permission approval or /shell/exec so empty commands never hit Raw Shell
          if (call.name === 'Bash') {
            const check = normalizeBashArgs(call.arguments);
            if (!check.ok) {
              consecutiveEmptyBashErrors += 1;
              const errOut = check.error || 'Invalid Bash tool call: `command` must be a non-empty string (accepted keys: command, cmd, script). Nothing was executed.';
              pushEntries({
                id: cardId,
                kind: 'tool',
                content: errOut,
                timestamp: Date.now(),
                tool: {
                  id: call.id,
                  name: call.name,
                  args: call.arguments,
                  status: 'error',
                  output: errOut,
                  durationMs: 0,
                  startedAt: Date.now(),
                  rejectedBeforeExec: true,
                },
              });
              conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: errOut });
              if (consecutiveEmptyBashErrors >= 2) {
                repeatedGuardTriggered = true;
                pushEntries({
                  id: `warn_bash_${Date.now()}`,
                  kind: 'system',
                  content:
                    'Repeated empty Bash tool call detected twice in a row. Halting this turn so the Brain can adjust strategy instead of burning another cycle.',
                  timestamp: Date.now(),
                });
              }
              continue;
            }
            consecutiveEmptyBashErrors = 0;
            // Normalize alias keys (cmd/script) onto canonical `command`
            call.arguments = { ...call.arguments, command: check.command };
          }

          // Interactive AskUserQuestion tool
          if (call.name === 'AskUserQuestion') {
            const question = String(call.arguments.question || 'Choose an option:');
            const options = Array.isArray(call.arguments.options)
              ? call.arguments.options.map(String)
              : ['Continue', 'Cancel'];
            pushEntries({
              id: cardId,
              kind: 'tool',
              content: question,
              timestamp: Date.now(),
              tool: {
                id: call.id,
                name: call.name,
                args: call.arguments,
                status: 'awaiting_approval',
                startedAt: Date.now(),
                questionPrompt: question,
                questionOptions: options,
              },
            });
            const answer = await new Promise<string>((resolve) => {
              setPendingQuestion({ entryId: cardId, resolve });
            });
            setPendingQuestion(null);
            patchEntry(cardId, (e) => ({
              ...e,
              tool: e.tool ? { ...e.tool, status: 'completed', output: `User selected: ${answer}` } : undefined,
            }));
            conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: answer });
            continue;
          }

          // Check permissions (all 6 Claude Code modes + Deny > Ask > Allow precedence)
          const permEval = evaluatePermission({
            toolName: call.name,
            args: call.arguments,
            mode: effectiveMode,
            allowRules: sessionRef.current.allowRules || [],
            askRules: sessionRef.current.askRules || [],
            denyRules: sessionRef.current.denyRules || [],
            sessionAllowedTools: sessionAllowedToolsRef.current,
            sessionAllowedDomains: sessionAllowedDomainsRef.current,
          });
          const perm = permEval.decision;
          const suggestedRule = suggestRuleForToolCall(call.name, call.arguments);

          // Preview diff before mutating Write/Edit
          let previewDiff: string | undefined;
          const targetSourceMap = isLocalWorkspace ? localFileCache : workspaceRef.current.files;
          if (call.name === 'Write') {
            const p = String(call.arguments.path || '').replace(/^\/+/, '');
            previewDiff = buildUnifiedDiff(p, targetSourceMap[p] ?? '', String(call.arguments.content ?? ''));
          } else if (call.name === 'Edit') {
            const p = String(call.arguments.path || '').replace(/^\/+/, '');
            const prev = targetSourceMap[p] ?? '';
            const oldStr = String(call.arguments.old_string ?? '');
            const newStr = String(call.arguments.new_string ?? '');
            if (oldStr && prev.includes(oldStr)) {
              previewDiff = buildUnifiedDiff(p, prev, prev.replace(oldStr, newStr));
            }
          }

          if (perm === 'deny') {
            const reason = permEval.reason || 'Denied by permission rule.';
            pushEntries({
              id: cardId,
              kind: 'tool',
              content: reason,
              timestamp: Date.now(),
              tool: {
                id: call.id,
                name: call.name,
                args: call.arguments,
                status: 'denied',
                output: reason,
                diff: previewDiff,
                startedAt: Date.now(),
              },
            });
            conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: reason });
            continue;
          }

          if (perm === 'ask') {
            pushEntries({
              id: cardId,
              kind: 'tool',
              content: `Awaiting approval for ${call.name}`,
              timestamp: Date.now(),
              tool: {
                id: call.id,
                name: call.name,
                args: call.arguments,
                status: 'awaiting_approval',
                diff: previewDiff,
                startedAt: Date.now(),
              },
            });
            const decision = await new Promise<{
              action: 'allow' | 'allow_session' | 'save_local_rule' | 'deny';
              feedback?: string;
            }>((resolve) => {
              setPendingApproval({ entryId: cardId, call, diff: previewDiff, suggestedRule, resolve });
            });
            setPendingApproval(null);
            setDenyFeedback('');

            if (decision.action === 'deny') {
              const denial = `User denied ${call.name}${decision.feedback ? `: ${decision.feedback}` : '.'}`;
              patchEntry(cardId, (e) => ({
                ...e,
                tool: e.tool ? { ...e.tool, status: 'denied', output: denial } : undefined,
              }));
              conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: denial });
              continue;
            }
            if (decision.action === 'allow_session') {
              if (call.name === 'WebFetch') {
                const host = extractStrictExternalHostname(String(call.arguments.url || ''));
                if (host) sessionAllowedDomainsRef.current.add(host);
              } else {
                sessionAllowedToolsRef.current.add(call.name);
              }
            } else if (decision.action === 'save_local_rule') {
              const nextAllow = Array.from(new Set([...(sessionRef.current.allowRules || []), suggestedRule]));
              const updated = { ...sessionRef.current, allowRules: nextAllow, updatedAt: Date.now() };
              sessionRef.current = updated;
              onUpdateSession(updated);
              if (isLocalWorkspace && localRoot && bridge.connected) {
                await saveRuleToProjectLocalSettings({
                  allowRules: nextAllow,
                  askRules: updated.askRules || [],
                  denyRules: updated.denyRules || [],
                });
              }
            }
            // Capture pre-edit real disk snapshot for accurate Rewind
            if (isLocalWorkspace && localRoot && bridge.connected && (call.name === 'Write' || call.name === 'Edit')) {
              const targetPath = String(call.arguments.path || '').replace(/^\/+/, '');
              if (targetPath && !(targetPath in localFileCache)) {
                try {
                  const orig = await bridgeReadFile(bridge, targetPath, localRoot);
                  setLocalFileCache((c) => ({ ...c, [targetPath]: orig }));
                  if (checkpointId) {
                    const cur = sessionRef.current;
                    const updated = {
                      ...cur,
                      checkpoints: cur.checkpoints.map((cp) =>
                        cp.id === checkpointId
                          ? { ...cp, filesSnapshot: { ...cp.filesSnapshot, [targetPath]: orig } }
                          : cp
                      ),
                    };
                    sessionRef.current = updated;
                    onUpdateSession(updated);
                  }
                } catch {
                  // new file
                }
              }
            }
            patchEntry(cardId, (e) => ({
              ...e,
              tool: e.tool ? { ...e.tool, status: 'running' } : undefined,
            }));
          } else {
            pushEntries({
              id: cardId,
              kind: 'tool',
              content: call.name,
              timestamp: Date.now(),
              tool: {
                id: call.id,
                name: call.name,
                args: call.arguments,
                status: 'running',
                diff: previewDiff,
                startedAt: Date.now(),
              },
            });
          }

          const started = Date.now();
          const toolLabel =
            call.name === 'Bash' && typeof call.arguments.command === 'string'
              ? `Running Bash: ${call.arguments.command.slice(0, 48)}`
              : call.name === 'Write' || call.name === 'Edit'
              ? `Editing ${String(call.arguments.path || 'file').slice(0, 42)}`
              : `Running ${call.name}…`;
          markActivity(toolLabel);
          const preRes = await dispatchUnifiedHooks({
            origin: executionOrigin,
            correlationId: call.id,
            context: {
              event: 'PreToolUse',
              toolName: call.name,
              sessionId: sessionRef.current.id,
              workspaceId: workspaceRef.current.id,
              executionId: call.id,
              permissionMode: effectiveMode,
              payload: { tool_input: call.arguments },
            },
            allowExecution: Boolean(bridge.connected && localRoot),
            requireTrust: true,
            signal: controller.signal,
            runCommandHook: (hook, stdinJson, timeoutMs) =>
              bridgeExecHook(bridge, { root: localRoot || bridge.cwd, command: hook.commandOrUrl, stdinJson, timeoutMs }),
          });
          if (preRes.blocked || preRes.stopped) {
            const blockMsg = preRes.blockReason || `Blocked by PreToolUse hook for ${call.name}`;
            patchEntry(cardId, (e) => ({
              ...e,
              tool: e.tool ? { ...e.tool, status: 'error', output: blockMsg, durationMs: Date.now() - started } : undefined,
            }));
            conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: blockMsg });
            continue;
          }
          const effectiveCall = preRes.updatedInput
            ? { ...call, arguments: { ...call.arguments, ...preRes.updatedInput } }
            : call;
          const result = await executeTool(effectiveCall);
          const postEvent = result.isError ? 'PostToolUseFailure' : 'PostToolUse';
          await dispatchUnifiedHooks({
            origin: executionOrigin,
            correlationId: call.id,
            context: {
              event: postEvent,
              toolName: call.name,
              sessionId: sessionRef.current.id,
              workspaceId: workspaceRef.current.id,
              executionId: call.id,
              permissionMode: effectiveMode,
              payload: { tool_input: effectiveCall.arguments, is_error: Boolean(result.isError) },
            },
            allowExecution: Boolean(bridge.connected && localRoot),
            requireTrust: true,
            signal: controller.signal,
            runCommandHook: (hook, stdinJson, timeoutMs) =>
              bridgeExecHook(bridge, { root: localRoot || bridge.cwd, command: hook.commandOrUrl, stdinJson, timeoutMs }),
          });
          const durationMs = Date.now() - started;
          markActivity(result.isError ? `${call.name} reported an error` : `Finished ${call.name}`);
          patchEntry(cardId, (e) => ({
            ...e,
            tool: e.tool
              ? {
                  ...e.tool,
                  status: result.isError ? 'error' : 'completed',
                  output: result.output,
                  diff: result.diff ?? e.tool.diff,
                  durationMs,
                }
              : undefined,
          }));
          conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name, content: result.output });
        }
      }
    } finally {
      const wasAborted = controller.signal.aborted;
      setIsRunning(false);
      setIsStalled(false);
      phaseLabelRef.current = wasAborted ? 'Stopped' : 'Idle';
      setPhaseLabel(phaseLabelRef.current);
      onHeartbeatChangeRef.current?.({
        phaseLabel: phaseLabelRef.current,
        startedAt: runStartedAtRef.current,
        lastEventAt: lastEventAtRef.current,
        elapsedSec: Math.max(0, Math.floor((Date.now() - (runStartedAtRef.current || Date.now())) / 1000)),
        isRunning: false,
        isWaitingApproval: false,
        isStalled: false,
        engine,
        provider: activeProviderId,
        model: activeModel,
      });
      abortRef.current = null;
      void dispatchUnifiedHooks({
        origin: executionOrigin,
        correlationId: `stop_${sessionRef.current.id}_${turnStartedAt}`,
        context: {
          event: 'Stop',
          sessionId: sessionRef.current.id,
          workspaceId: workspaceRef.current.id,
          permissionMode: effectiveMode,
          payload: { aborted: wasAborted, duration_ms: Date.now() - turnStartedAt },
        },
        allowExecution: Boolean(bridge.connected && localRoot),
        requireTrust: true,
        runCommandHook: (hook, stdinJson, timeoutMs) =>
          bridgeExecHook(bridge, { root: localRoot || bridge.cwd, command: hook.commandOrUrl, stdinJson, timeoutMs }),
      });
      if (opts?.autoDispatchId) {
        const turnEntries = sessionRef.current.entries.slice(turnStartEntryCount);
        onAutoDispatchComplete?.(
          opts.autoDispatchId,
          buildExecutionReportFromEntries({
            entries: turnEntries,
            prompt: promptText,
            engine,
            provider: activeProviderId,
            model: activeModel,
            durationMs: Date.now() - turnStartedAt,
            aborted: wasAborted,
            cycleNumber: opts.cycleNumber,
          })
        );
      }
    }
  };

  // Trigger programmatic Automatic CLI turn when a new autoDispatch id arrives
  useEffect(() => {
    if (!autoDispatch || !autoDispatch.id) return;
    if (lastAutoDispatchIdRef.current === autoDispatch.id) return;
    lastAutoDispatchIdRef.current = autoDispatch.id;
    if (autoFocusCliStream) {
      setFullTerminal(false);
      setShowRight(false);
    }
    void runAgentTurn(autoDispatch.prompt, {
      autoDispatchId: autoDispatch.id,
      autoBadge: autoDispatch.badge,
      cycleNumber: autoDispatch.cycleNumber,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoDispatch?.id]);

  // Handle all `/` slash commands & `!shell` prefixes
  const handleSubmit = async (rawText?: string) => {
    const text = (rawText ?? input).trim();
    if (!text) return;

    setInput('');
    setHistoryIdx(null);
    setInputHistory((prev) => [text, ...prev.filter((x) => x !== text)].slice(0, 40));

    // Direct shell prefix `!command`
    if (text.startsWith('!')) {
      const cmd = text.slice(1).trim();
      if (cmd === 'clear') {
        setShellLogs([]);
        return;
      }
      await runShellCommand(cmd, true);
      return;
    }

    // Slash commands
    if (text.startsWith('/')) {
      const [cmdRaw, ...argParts] = text.split(/\s+/);
      const cmd = cmdRaw.toLowerCase();
      const rest = argParts.join(' ').trim();

      switch (cmd) {
        case '/help':
          pushEntries({
            id: `sys_${Date.now()}`,
            kind: 'system',
            timestamp: Date.now(),
            content: [
              'Slash Commands:',
              '  Core:    /help  /init  /memory  /plan [task]',
              '  Config:  /model [provider:model]  /effort [minimal|low|medium|high|max|ultra]  /permissions  /mcp',
              '  Session: /context  /compact [focus]  /autocompact [tokens]  /clear [label]  /resume  /branch  /goal [text|clear]  /btw [question]',
              '  Review:  /diff  /review  /security-review  /tasks  /cost  /export',
              'Prefixes:  @filename (fuzzy-attach file)   !command (run shell directly)',
              'Shortcuts: Shift+Tab (cycle mode) · Esc Esc (rewind) · Ctrl+L (clear view) · Up/Down (history)',
            ].join('\n'),
          });
          return;

        case '/memory':
          openFileInEditor(workspace.files['CLAUDE.md'] ? 'CLAUDE.md' : 'AGENTS.md');
          if (!workspace.files['CLAUDE.md'] && !workspace.files['AGENTS.md']) {
            saveWorkspaceFile('CLAUDE.md', '# Project Memory\n\nAdd coding conventions, test commands, and architecture notes here.\n');
          }
          return;

        case '/init':
          await runAgentTurn(
            'Inspect the workspace files with Glob/Read and write a concise, accurate CLAUDE.md summarizing project structure, conventions, and how to test.'
          );
          return;

        case '/plan':
          setPermissionMode('plan');
          setInspectorTab('plan');
          if (rest) {
            await runAgentTurn(`Draft a structured read-only implementation plan for: ${rest}`, { overrideMode: 'plan' });
          } else {
            onToast('Switched to Plan mode (read-only). Enter a task to generate a plan.', 'info');
          }
          return;

        case '/model': {
          if (!rest) {
            setShowModelPicker(true);
            return;
          }
          const [provPart, modelPart] = rest.includes(':') ? rest.split(':', 2) : [activeProviderId, rest];
          const matched = providers.find((p) => p.id === provPart);
          if (matched) {
            const nextModel = modelPart || matched.defaultModel || (matched.id === 'freellmapi' ? 'auto' : '');
            onSelectProviderModel(matched.id, nextModel);
            updateBrainConfigInRuntime(
              { selectedProvider: matched.id, selectedModel: nextModel },
              { reason: 'terminal_model_change' }
            );
            onToast(`Switched model to ${matched.id}:${nextModel}`, 'success');
          } else {
            onSelectProviderModel(activeProviderId, rest);
            updateBrainConfigInRuntime(
              { selectedProvider: activeProviderId, selectedModel: rest },
              { reason: 'terminal_model_change' }
            );
            onToast(`Switched model to ${activeProviderId}:${rest}`, 'success');
          }
          return;
        }

        case '/effort': {
          const lvl = rest.toLowerCase() as EffortLevel;
          if (['minimal', 'low', 'medium', 'high', 'max', 'ultra'].includes(lvl)) {
            setEffort(lvl);
            updateBrainConfigInRuntime({ reasoningEffort: lvl }, { reason: 'terminal_effort_change' });
            onToast(
              lvl === 'ultra'
                ? 'Reasoning effort set to ultra (native max + orchestration rigor)'
                : `Reasoning effort set to ${lvl}`,
              'success'
            );
          } else {
            onToast('Usage: /effort minimal|low|medium|high|max|ultra', 'info');
          }
          return;
        }

        case '/permissions':
          setShowPermModal(true);
          return;

        case '/mcp':
        case '/skills':
        case '/commands':
        case '/plugin':
        case '/agents':
        case '/hooks':
          setShowLeft(true);
          setActiveLeftSection('extensions');
          return;

        case '/reload-plugins':
          await rescanExtensions();
          onToast('Reloaded local skills, plugins, agents, and hooks.', 'success');
          return;

        case '/status':
          pushEntries({
            id: `sys_${Date.now()}`,
            kind: 'system',
            timestamp: Date.now(),
            content: [
              `Workspace: ${workspace.name} (${isLocalWorkspace ? localRoot : 'virtual'})`,
              `Engine: ${engine} · Model: ${activeProviderId}:${activeModel} · Mode: ${permissionMode}`,
              `Extensions: ${extensionScan?.skills.length ?? 0} skills · ${extensionScan?.plugins.length ?? 0} plugins · ${extensionScan?.agents.length ?? 0} agents · ${extensionScan?.hooks.length ?? 0} hooks`,
            ].join('\n'),
          });
          return;

        case '/context': {
          const b = contextBreakdown;
          pushEntries({
            id: `sys_${Date.now()}`,
            kind: 'system',
            timestamp: Date.now(),
            content: [
              `Context Window Usage: ${b.totalTokens.toLocaleString()} / ${b.maxTokens.toLocaleString()} tokens (${b.percent}%)`,
              `  System prompt:  ${b.systemTokens.toLocaleString()} tokens`,
              `  CLAUDE.md:      ${b.memoryTokens.toLocaleString()} tokens`,
              `  Messages:       ${b.messageTokens.toLocaleString()} tokens`,
              `  Tool outputs:   ${b.toolTokens.toLocaleString()} tokens`,
              `  Auto-compact:   ${autoCompactLimit.toLocaleString()} tokens`,
            ].join('\n'),
          });
          return;
        }

        case '/autocompact': {
          const num = parseInt(rest, 10);
          if (rest === 'auto' || !rest) {
            setAutoCompactLimit(96000);
            onToast('Auto-compact threshold reset to 96,000 tokens', 'info');
          } else if (!Number.isNaN(num) && num >= 4000) {
            setAutoCompactLimit(num);
            onToast(`Auto-compact threshold set to ${num.toLocaleString()} tokens`, 'success');
          }
          return;
        }

        case '/compact': {
          const focus = rest || 'Preserve key decisions, modified files, and open tasks.';
          await dispatchUnifiedHooks({
            origin: executionOrigin,
            correlationId: `compact_${sessionRef.current.id}_${Date.now()}`,
            context: {
              event: 'PreCompact',
              sessionId: sessionRef.current.id,
              workspaceId: workspaceRef.current.id,
              permissionMode,
              payload: { focus },
            },
            allowExecution: Boolean(bridge.connected && localRoot),
            requireTrust: true,
            runCommandHook: (hook, stdinJson, timeoutMs) =>
              bridgeExecHook(bridge, { root: localRoot || bridge.cwd, command: hook.commandOrUrl, stdinJson, timeoutMs }),
          });
          await runAgentTurn(
            `Summarize our conversation into a compact technical checkpoint (max 10 bullets). Focus: ${focus}`,
            { sideQuestion: true }
          );
          return;
        }

        case '/clear':
          onNewSession(rest || `Session ${sessions.length + 1}`);
          setHiddenScrollbackIds(new Set());
          onToast('Started fresh session (previous snapshot saved in History).', 'success');
          return;

        case '/resume':
          setShowLeft(true);
          setActiveLeftSection('history');
          return;

        case '/branch':
        case '/fork':
          onForkSession();
          onToast('Forked session from current checkpoint.', 'success');
          return;

        case '/goal':
          if (!rest || rest === 'clear') {
            onUpdateSession({ ...sessionRef.current, goal: '', updatedAt: Date.now() });
            onToast('Cleared active goal banner.', 'info');
          } else {
            onUpdateSession({ ...sessionRef.current, goal: rest, updatedAt: Date.now() });
            onToast('Set active goal banner.', 'success');
          }
          return;

        case '/btw':
          if (!rest) {
            onToast('Usage: /btw <side question>', 'info');
            return;
          }
          await runAgentTurn(rest, { sideQuestion: true });
          return;

        case '/diff':
          setInspectorTab('diff');
          setShowRight(true);
          if (fullTerminal) setFullTerminal(false);
          return;

        case '/review':
        case '/code-review':
          await runAgentTurn(
            'Inspect all workspace files changed since baseline (use Read/Glob) and perform a concise bug, edge-case, and regression code review.'
          );
          return;

        case '/security-review':
          await runAgentTurn(
            'Perform a focused security audit on the workspace files checking for XSS, command injection, path traversal, SSRF, hardcoded secrets, and unsafe deserialization. Report exact file/line fixes.'
          );
          return;

        case '/tasks':
          setInspectorTab('plan');
          setShowRight(true);
          if (fullTerminal) setFullTerminal(false);
          return;

        case '/cost': {
          const est = estimateCostUsd(activeProviderId, session.totalInputTokens, session.totalOutputTokens);
          pushEntries({
            id: `sys_${Date.now()}`,
            kind: 'system',
            timestamp: Date.now(),
            content: `Session Usage (${activeProviderId}:${activeModel})\n  Input tokens:  ${session.totalInputTokens.toLocaleString()}\n  Output tokens: ${session.totalOutputTokens.toLocaleString()}\n  Estimated:     ${est.label}`,
          });
          return;
        }

        case '/export': {
          const md = session.entries
            .map((e) => `### ${e.kind.toUpperCase()} (${new Date(e.timestamp).toLocaleTimeString()})\n\n${e.content}\n`)
            .join('\n---\n\n');
          const blob = new Blob([md], { type: 'text/markdown' });
          const a = document.createElement('a');
          const safeName = sanitizeFilename(workspace.name, 'workspace');
          a.href = URL.createObjectURL(blob);
          a.download = `${safeName}-session.md`;
          a.click();
          URL.revokeObjectURL(a.href);
          onToast('Exported session transcript as Markdown.', 'success');
          return;
        }

        default: {
          const allSlashCommands = [...nativeCommands, ...buildSkillSlashCommands(nativeSkills)];
          const matchedCustom = matchSlashCommand(text, allSlashCommands, { includeDisabled: true });
          if (matchedCustom) {
            await runAgentTurn(text);
            return;
          }
          pushEntries({
            id: `sys_${Date.now()}`,
            kind: 'system',
            timestamp: Date.now(),
            content: `Unknown command ${cmd}. Type /help or /commands to see all registered slash commands.`,
          });
          return;
        }
      }
    }

    await runAgentTurn(text);
  };

  // Keyboard shortcuts
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      cyclePermissionMode();
      return;
    }
    if (e.key === 'Escape') {
      const now = Date.now();
      if (now - lastEscTimeRef.current < 450) {
        setShowRewindModal(true);
      }
      lastEscTimeRef.current = now;
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      setHiddenScrollbackIds(new Set(session.entries.map((x) => x.id)));
      return;
    }
    if (e.key === 'ArrowUp' && !input.includes('\n') && inputHistory.length > 0) {
      e.preventDefault();
      const nextIdx = historyIdx === null ? 0 : Math.min(inputHistory.length - 1, historyIdx + 1);
      setHistoryIdx(nextIdx);
      setInput(inputHistory[nextIdx]);
      return;
    }
    if (e.key === 'ArrowDown' && historyIdx !== null) {
      e.preventDefault();
      if (historyIdx <= 0) {
        setHistoryIdx(null);
        setInput('');
      } else {
        setHistoryIdx(historyIdx - 1);
        setInput(inputHistory[historyIdx - 1]);
      }
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  // Rewind to checkpoint (confirms before overwriting real local disk files)
  const restoreCheckpoint = async (cp: TerminalCheckpoint, restoreFiles: boolean, restoreConv: boolean) => {
    if (restoreFiles) {
      if (isLocalWorkspace && localRoot && bridge.connected) {
        const count = Object.keys(cp.filesSnapshot).length;
        if (count > 0) {
          const ok = window.confirm(
            `Overwrite ${count} file(s) on disk in "${localRoot}" with checkpoint "${cp.label}"?`
          );
          if (!ok) return;
          for (const [p, content] of Object.entries(cp.filesSnapshot)) {
            try {
              await bridgeWriteFile(bridge, p, content, localRoot);
            } catch {
              // skip unwritable
            }
          }
          setLocalFileCache((prev) => ({ ...prev, ...cp.filesSnapshot }));
          void refreshLocalFiles();
          void refreshLocalGit();
        }
      } else {
        const nextWs = { ...workspaceRef.current, files: { ...cp.filesSnapshot }, updatedAt: Date.now() };
        workspaceRef.current = nextWs;
        onUpdateWorkspace(nextWs);
      }
    }
    if (restoreConv) {
      const nextSession = {
        ...sessionRef.current,
        entries: sessionRef.current.entries.slice(0, cp.entryCount),
        updatedAt: Date.now(),
      };
      sessionRef.current = nextSession;
      onUpdateSession(nextSession);
    }
    setShowRewindModal(false);
    onToast(`Rewound to checkpoint "${cp.label}"`, 'success');
  };

  // Export project ZIP
  const handleExportZip = async () => {
    const zip = new JSZip();
    for (const [p, content] of Object.entries(workspace.files)) {
      zip.file(p, content);
    }
    const blob = await zip.generateAsync({ type: 'blob' });
    const a = document.createElement('a');
    const safeName = sanitizeFilename(workspace.name, 'workspace');
    a.href = URL.createObjectURL(blob);
    a.download = `${safeName}.zip`;
    a.click();
    URL.revokeObjectURL(a.href);
    onToast(`Exported ${safeName}.zip`, 'success');
  };

  // Import ZIP or text files
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list || list.length === 0) return;
    const nextFiles = { ...workspace.files };
    let count = 0;

    for (const file of Array.from(list)) {
      if (file.name.endsWith('.zip')) {
        const zip = await JSZip.loadAsync(file);
        for (const [path, entry] of Object.entries(zip.files)) {
          if (!entry.dir && entry.name && !entry.name.includes('__MACOSX') && !entry.name.includes('node_modules/')) {
            nextFiles[path] = await entry.async('string');
            count++;
          }
        }
      } else {
        nextFiles[file.name] = await file.text();
        count++;
      }
    }

    onUpdateWorkspace({ ...workspace, files: nextFiles, updatedAt: Date.now() });
    onToast(`Imported ${count} file(s) into workspace.`, 'success');
    e.target.value = '';
  };

  // Import public GitHub repo
  const handleImportGithub = async () => {
    if (!githubUrl.trim()) return;
    setImportingGithub(true);
    try {
      const res = await fetch('/api/github/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: githubUrl.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast(data.error || 'GitHub import failed', 'error');
        return;
      }
      onUpdateWorkspace({
        ...workspace,
        name: data.name || workspace.name,
        description: data.description || workspace.description,
        files: data.files,
        updatedAt: Date.now(),
      });
      baselineFilesRef.current = { ...data.files };
      setShowGithubModal(false);
      setGithubUrl('');
      onToast(`Imported ${data.fileCount} files from ${data.name}`, 'success');
    } finally {
      setImportingGithub(false);
    }
  };

  const handleInspectMcp = async (srv: McpServerDef) => {
    if (srv.transport === 'stdio') {
      onUpdateMcpServers(
        mcpServers.map((s) =>
          s.id === srv.id
            ? { ...s, status: 'bridge_required', note: 'stdio MCP servers require Local Companion Bridge.' }
            : s
        )
      );
      return;
    }
    const inspectHeaders = await attachOptionalBearerAuthHeader({ 'Content-Type': 'application/json' });
    const res = await fetch('/api/mcp/inspect', {
      method: 'POST',
      headers: inspectHeaders,
      body: JSON.stringify({ url: srv.url }),
    });
    const data = await res.json().catch(() => ({ ok: false, error: 'Invalid response from /api/mcp/inspect' }));
    onUpdateMcpServers(
      mcpServers.map((s) =>
        s.id === srv.id
          ? {
              ...s,
              status: data.ok ? 'connected' : 'error',
              tools: data.tools || [],
              note: data.ok ? `${(data.tools || []).length} tools discovered` : data.error,
            }
          : s
      )
    );
  };

  const visibleEntries = session.entries.filter((e) => !hiddenScrollbackIds.has(e.id));
  const sortedFiles = displayedFileNames;
  const isProviderConfigured = isProviderReady(activeProvider, bridge.connected);
  const permMeta = getPermissionModeMeta(permissionMode);

  const permBadgeStyle =
    permMeta.tone === 'red'
      ? 'border-red-500/70 bg-red-500/70 text-red-800 dark:text-red-200 animate-pulse'
      : permMeta.tone === 'sky'
      ? 'border-sky-500/40 bg-sky-500/12 text-sky-700 dark:text-sky-300'
      : permMeta.tone === 'amber'
      ? 'border-amber-500/45 bg-amber-500/12 text-amber-800 dark:text-amber-200'
      : permMeta.tone === 'zinc'
      ? 'border-tc-border-strong/45 bg-tc-elevated/80 text-tc-text-2'
      : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';

  return (
    <div className="flex flex-col lg:flex-row h-full w-full min-w-0 min-h-0 overflow-hidden bg-tc-canvas">
      {/* LEFT PANE: Files, Extensions, History */}
      {!fullTerminal && showLeft && (
        <aside
          className={
            showInspectorTabsBar
              ? 'flex w-full md:w-[240px] shrink-0 min-h-0 max-h-[38%] md:max-h-none md:h-full flex-col border-b md:border-b-0 md:border-r border-tc-border bg-tc-panel'
              : 'hidden lg:flex w-[250px] shrink-0 h-full min-h-0 flex-col border-r border-tc-border bg-tc-panel'
          }
        >
          <div className="flex items-center border-b border-tc-border bg-tc-panel">
            {(
              [
                { id: 'files', label: 'Files', tip: 'Hierarchical file explorer' },
                { id: 'extensions', label: 'Extensions', tip: 'Skills, Plugins, Agents, Hooks, Rules & MCP' },
                { id: 'history', label: 'History', tip: 'Sessions, fork & resume' },
              ] as const
            ).map(({ id, label, tip }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveLeftSection(id)}
                title={tip}
                className={`flex-1 py-2 text-[10.5px] font-medium transition-colors whitespace-nowrap px-1 ${
                  activeLeftSection === id
                    ? 'border-b-2 border-emerald-500 text-tc-text bg-tc-surface'
                    : 'text-tc-muted hover:text-tc-text-2'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {activeLeftSection === 'files' && (
            <div className="flex flex-1 min-h-0 flex-col">
              {/* Workspace Source Switcher */}
              <div className="border-b border-tc-border bg-tc-panel p-2 space-y-1.5">
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide ${
                      isLocalWorkspace
                        ? 'border border-emerald-700/60 bg-emerald-500/80 text-emerald-700 dark:text-emerald-300'
                        : 'border border-tc-border/60 bg-tc-elevated text-tc-muted'
                    }`}
                  >
                    {isLocalWorkspace ? 'LOCAL' : 'VIRTUAL'}
                  </span>
                  {onOpenLocalFolder && (
                    <button
                      type="button"
                      onClick={() => onOpenLocalFolder('workspace')}
                      className="inline-flex items-center gap-1 rounded border border-emerald-700/50 bg-emerald-500/40 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/50"
                      title="Open Local Folder (Windows / Bridge)"
                    >
                      <FolderOpen className="h-3 w-3" />
                      <span>Open Local</span>
                    </button>
                  )}
                </div>
                {onSelectWorkspace && workspaces.length > 0 && (
                  <select
                    value={workspace.id}
                    onChange={(e) => onSelectWorkspace(e.target.value)}
                    className="w-full rounded border border-tc-border bg-tc-surface px-1.5 py-1 font-mono text-[10px] text-tc-text-2 outline-none"
                    aria-label="Switch active workspace"
                  >
                    {workspaces.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.source === 'local' ? `[Local] ${w.name}` : w.name}
                      </option>
                    ))}
                  </select>
                )}
                {isLocalWorkspace && localRoot && (
                  <div className="space-y-1">
                    <div
                      className="truncate font-mono text-[9.5px] text-tc-muted"
                      title={localRoot}
                    >
                      {localRoot}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(localRoot);
                          onToast('Copied folder path', 'success');
                        }}
                        className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-[9.5px] text-tc-text-2 hover:bg-tc-elevated"
                        title="Copy folder path"
                      >
                        <Copy className="h-2.5 w-2.5" />
                      </button>
                      <button
                        type="button"
                        disabled={!bridge.connected}
                        onClick={() =>
                          bridgeOpenTerminal(bridge, { root: localRoot, action: 'reveal' }).catch((err) =>
                            onToast(err instanceof Error ? err.message : 'Failed to reveal', 'error')
                          )
                        }
                        className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-[9.5px] text-tc-text-2 hover:bg-tc-elevated disabled:opacity-40"
                        title="Reveal in File Explorer"
                      >
                        Reveal
                      </button>
                      <button
                        type="button"
                        disabled={!bridge.connected}
                        onClick={() =>
                          bridgeOpenTerminal(bridge, { root: localRoot, action: 'terminal' }).catch((err) =>
                            onToast(err instanceof Error ? err.message : 'Failed to open terminal', 'error')
                          )
                        }
                        className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-[9.5px] text-tc-text-2 hover:bg-tc-elevated disabled:opacity-40"
                        title="Open in Windows Terminal"
                      >
                        <TerminalSquare className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Additional Directories (--add-dir) manager */}
                {isLocalWorkspace && (
                  <div className="pt-1 border-t border-tc-border/70 space-y-1">
                    <div className="flex items-center justify-between text-[9.5px] text-tc-subtle">
                      <span className="font-mono">--add-dir ({workspace.addDirs?.length || 0})</span>
                      {onOpenLocalFolder && (
                        <button
                          type="button"
                          onClick={() => onOpenLocalFolder('add-dir')}
                          className="text-emerald-700 dark:text-emerald-400 hover:text-emerald-300"
                        >
                          + Add
                        </button>
                      )}
                    </div>
                    {(workspace.addDirs || []).map((dir) => (
                      <div
                        key={dir}
                        className="flex items-center justify-between gap-1 rounded border border-tc-border bg-tc-surface/60 px-1.5 py-0.5 font-mono text-[9.5px] text-tc-text-2"
                      >
                        <span className="truncate" title={dir}>{dir}</span>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateWorkspace({
                              ...workspace,
                              addDirs: (workspace.addDirs || []).filter((d) => d !== dir),
                              updatedAt: Date.now(),
                            })
                          }
                          className="text-tc-subtle hover:text-red-400 shrink-0"
                          aria-label={`Remove ${dir}`}
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between border-b border-tc-border px-3 py-1.5">
                <span className="truncate font-mono text-[10.5px] font-semibold text-tc-text-2">
                  {isLocalWorkspace ? 'Files (Disk)' : workspace.name}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  {isLocalWorkspace && (
                    <>
                      <button
                        type="button"
                        onClick={() => void refreshLocalFiles()}
                        className="rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text"
                        title="Refresh disk files"
                      >
                        <RefreshCw className={`h-3 w-3 ${localFilesLoading ? 'animate-spin' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowNewFolderInput((v) => !v)}
                        className="rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text"
                        title="New folder"
                      >
                        <FolderPlus className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowNewFileInput((v) => !v)}
                    className="rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text"
                    title="New file"
                    aria-label="Create new file"
                  >
                    <FilePlus className="h-3.5 w-3.5" />
                  </button>
                  {!isLocalWorkspace && (
                    <>
                      <button
                        type="button"
                        onClick={() => fileUploadRef.current?.click()}
                        className="rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text"
                        title="Upload files or ZIP"
                        aria-label="Upload files or ZIP"
                      >
                        <Upload className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowGithubModal(true)}
                        className="rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text"
                        title="Import public GitHub repo"
                        aria-label="Import GitHub repository"
                      >
                        <Github className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={handleExportZip}
                        className="rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text"
                        title="Export project as ZIP"
                        aria-label="Export project as ZIP"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
              <input
                ref={fileUploadRef}
                type="file"
                multiple
                accept=".zip,.js,.ts,.tsx,.jsx,.json,.html,.css,.md,.py,.txt,.sh"
                onChange={handleFileUpload}
                className="hidden"
              />

              {showNewFolderInput && isLocalWorkspace && localRoot && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const p = newFolderName.trim().replace(/^\/+/, '');
                    if (!p) return;
                    try {
                      await bridgeMkdir(bridge, p, localRoot);
                      setNewFolderName('');
                      setShowNewFolderInput(false);
                      onToast(`Created folder ${p}`, 'success');
                      await refreshLocalFiles();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Failed to create folder', 'error');
                    }
                  }}
                  className="flex items-center gap-1 border-b border-tc-border bg-tc-surface p-2"
                >
                  <input
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    placeholder="src/components"
                    autoFocus
                    className="min-w-0 flex-1 rounded border border-tc-border bg-tc-panel px-2 py-1 font-mono text-[11px] text-tc-text outline-none focus:border-emerald-500"
                  />
                  <button
                    type="submit"
                    className="rounded bg-emerald-500 px-2 py-1 text-[10px] font-semibold text-zinc-950"
                  >
                    Mkdir
                  </button>
                </form>
              )}

              {showNewFileInput && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const p = newFileName.trim().replace(/^\/+/, '');
                    if (!p) return;
                    void saveWorkspaceFile(p, '');
                    void openFileInEditor(p);
                    setNewFileName('');
                    setShowNewFileInput(false);
                  }}
                  className="flex items-center gap-1 border-b border-tc-border bg-tc-surface p-2"
                >
                  <input
                    value={newFileName}
                    onChange={(e) => setNewFileName(e.target.value)}
                    placeholder="src/helper.js"
                    autoFocus
                    className="min-w-0 flex-1 rounded border border-tc-border bg-tc-panel px-2 py-1 font-mono text-[11px] text-tc-text outline-none focus:border-emerald-500"
                  />
                  <button
                    type="submit"
                    className="rounded bg-emerald-500 px-2 py-1 text-[10px] font-semibold text-zinc-950"
                  >
                    Add
                  </button>
                </form>
              )}

              {isLocalWorkspace && !bridge.connected && (
                <div className="m-2 rounded border border-amber-700/60 bg-amber-500/30 p-2 text-[10.5px] text-amber-800 dark:text-amber-200">
                  Bridge disconnected. Start <code className="font-mono">companion-bridge.mjs</code> and click Connect &amp; Verify in Settings to browse disk files.
                </div>
              )}
              {localFileError && (
                <div className="m-2 rounded border border-red-800/60 bg-red-500/30 p-2 text-[10.5px] text-red-700 dark:text-red-300">
                  {localFileError}
                </div>
              )}

              {/* Pinned CLAUDE.md memory */}
              {sortedFiles.includes('CLAUDE.md') && (
                <button
                  type="button"
                  onClick={() => void openFileInEditor('CLAUDE.md')}
                  className={`flex items-center gap-2 border-b border-tc-border px-3 py-1.5 text-left font-mono text-[11px] transition-colors ${
                    activeFile === 'CLAUDE.md' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'text-emerald-700 dark:text-emerald-400/90 hover:bg-tc-surface'
                  }`}
                >
                  <Shield className="h-3 w-3 shrink-0" />
                  <span className="truncate">CLAUDE.md</span>
                  <span className="ml-auto text-[10px] text-tc-subtle">memory</span>
                </button>
              )}
              {isLocalWorkspace &&
                ['.claude/settings.json', '.claude/settings.local.json']
                  .filter((sp) => sortedFiles.includes(sp))
                  .map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => void openFileInEditor(sp)}
                      className={`flex items-center gap-2 border-b border-tc-border px-3 py-1 text-left font-mono text-[10px] transition-colors ${
                        activeFile === sp ? 'bg-amber-500/10 text-amber-800 dark:text-amber-200' : 'text-amber-700 dark:text-amber-300/80 hover:bg-tc-surface'
                      }`}
                    >
                      <Shield className="h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">{sp}</span>
                      <span className="ml-auto text-[9px] text-tc-subtle">ro</span>
                    </button>
                  ))}

              <div className="flex min-h-0 flex-1 flex-col p-1.5">
                <FileTree
                  paths={sortedFiles}
                  serverNodes={isLocalWorkspace ? localTreeNodes : undefined}
                  activeFile={activeFile}
                  onSelectFile={(p) => void openFileInEditor(p)}
                  showHiddenAndDeps={showHiddenAndDeps}
                  onToggleHiddenAndDeps={(next) => {
                    setShowHiddenAndDeps(next);
                    if (isLocalWorkspace) void refreshLocalFiles(next);
                  }}
                  onDeleteFile={async (p) => {
                    if (isLocalWorkspace && localRoot && bridge.connected) {
                      if (!window.confirm(`Delete "${p}" from disk?`)) return;
                      try {
                        await bridgeDeleteEntry(bridge, p, localRoot);
                        setOpenTabs((t) => t.filter((x) => x !== p));
                        if (activeFile === p) setActiveFile(null);
                        onToast(`Deleted ${p}`, 'success');
                        await refreshLocalFiles();
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'Delete failed', 'error');
                      }
                      return;
                    }
                    const next = { ...workspace.files };
                    delete next[p];
                    onUpdateWorkspace({ ...workspace, files: next, updatedAt: Date.now() });
                    setOpenTabs((t) => t.filter((x) => x !== p));
                    if (activeFile === p) setActiveFile(Object.keys(next)[0] || null);
                  }}
                />
              </div>
            </div>
          )}

          {activeLeftSection === 'extensions' && (
            <div className="flex min-h-0 flex-1 flex-col p-2">
              <ExtensionsPane
                bridge={bridge}
                onRetryBridge={onRetryBridge}
                onOpenBridgeSettings={() => onOpenSettings(undefined)}
                onApprovedRootsChange={onApprovedRootsChange}
                isLocalWorkspace={isLocalWorkspace}
                localRoot={localRoot}
                scan={extensionScan}
                scanning={scanningExtensions}
                onRescan={() => void rescanExtensions()}
                onInsertPrompt={(snippet) => {
                  setInput((prev) => (prev ? `${prev}${snippet}` : snippet));
                  inputRef.current?.focus();
                }}
                onOpenFileInEditor={(relPath, content) => {
                  setLocalFileCache((c) => ({ ...c, [relPath]: content }));
                  setOpenTabs((t) => (t.includes(relPath) ? t : [...t, relPath]));
                  setActiveFile(relPath);
                  setInspectorTab('editor');
                }}
                outputStyle={outputStyle}
                onChangeOutputStyle={setOutputStyle}
                systemPromptAppend={systemPromptAppend}
                onChangeSystemPromptAppend={setSystemPromptAppend}
                activePluginDirs={activePluginDirs}
                onTogglePluginDir={(dir) =>
                  setActivePluginDirs((prev) =>
                    prev.includes(dir) ? prev.filter((x) => x !== dir) : [...prev, dir]
                  )
                }
                mcpServers={mcpServers}
                skillActivations={skillActivations}
                hookLogs={hookLogs}
                onClearHookLogs={() => setHookLogs([])}
                onActivateSkillManual={(skill) => {
                  recordSkillActivationsInRuntime([
                    {
                      skillId: skill.id,
                      skillName: skill.name,
                      reason: 'manual' as const,
                      activatedAt: Date.now(),
                      active: true,
                      loadedResources: [],
                    },
                  ], executionOrigin);
                  onToast(`Activated skill: ${skill.name}`, 'success');
                }}
                onReleaseSkill={(skillId) => {
                  releaseSkillInRuntime(skillId);
                }}
                onSyncNativeRuntime={(snap) => {
                  syncFromExtensionsPane(snap);
                }}
                workspaceId={workspace.id}
                onToast={onToast}
              />
            </div>
          )}

          {activeLeftSection === 'history' && (
            <div className="flex flex-1 min-h-0 flex-col p-2.5">
              <div className="mb-2 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onNewSession(`Session ${sessions.length + 1}`)}
                  className="flex-1 rounded border border-tc-border bg-tc-surface py-1.5 text-[11px] font-medium text-tc-text-2 hover:border-emerald-500/40"
                >
                  New Session
                </button>
                <button
                  type="button"
                  onClick={onForkSession}
                  className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px] text-tc-text-2 hover:border-tc-border-strong"
                  title="Fork current session"
                >
                  <GitBranch className="h-3 w-3" />
                  <span>Fork</span>
                </button>
              </div>
              <div className="flex-1 space-y-1 overflow-auto">
                {sessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onSwitchSession(s.id)}
                    className={`w-full rounded-md border px-2.5 py-2 text-left text-[11px] transition-colors ${
                      s.id === session.id
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-tc-text'
                        : 'border-transparent bg-tc-surface text-tc-muted hover:bg-tc-elevated hover:text-tc-text-2'
                    }`}
                  >
                    <div className="truncate font-medium">{s.label}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-tc-subtle tabular-nums">
                      <span>{s.entries.length} items</span>
                      <span>·</span>
                      <span>{new Date(s.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {false && activeLeftSection === 'extensions' && (
            <div className="flex flex-1 min-h-0 flex-col p-2.5 space-y-3 overflow-auto">
              <p className="text-[11px] leading-relaxed text-tc-muted">
                Register HTTP or SSE MCP servers to inspect tools. <span className="text-amber-700 dark:text-amber-400">stdio</span> MCP servers require Local Companion Bridge mode.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newMcpName.trim() || !newMcpUrl.trim()) return;
                  onUpdateMcpServers([
                    ...mcpServers,
                    {
                      id: `mcp_${Date.now()}`,
                      name: newMcpName.trim(),
                      url: newMcpUrl.trim(),
                      transport: newMcpTransport,
                      status: newMcpTransport === 'stdio' ? 'bridge_required' : 'idle',
                    },
                  ]);
                  setNewMcpName('');
                  setNewMcpUrl('');
                }}
                className="space-y-1.5 rounded-md border border-tc-border bg-tc-surface p-2"
              >
                <input
                  value={newMcpName}
                  onChange={(e) => setNewMcpName(e.target.value)}
                  placeholder="Server name"
                  className="w-full rounded border border-tc-border bg-tc-panel px-2 py-1 text-[11px] text-tc-text outline-none"
                />
                <input
                  value={newMcpUrl}
                  onChange={(e) => setNewMcpUrl(e.target.value)}
                  placeholder="https://mcp.example.com/rpc"
                  className="w-full rounded border border-tc-border bg-tc-panel px-2 py-1 font-mono text-[11px] text-tc-text outline-none"
                />
                <div className="flex items-center gap-1.5">
                  <select
                    value={newMcpTransport}
                    onChange={(e) => setNewMcpTransport(e.target.value as 'http' | 'sse' | 'stdio')}
                    className="rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[11px] text-tc-text-2"
                  >
                    <option value="http">HTTP</option>
                    <option value="sse">SSE</option>
                    <option value="stdio">stdio</option>
                  </select>
                  <button
                    type="submit"
                    className="flex-1 rounded bg-emerald-500 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400"
                  >
                    Add MCP
                  </button>
                </div>
              </form>
              <div className="space-y-2">
                {mcpServers.length === 0 ? (
                  <p className="text-[11px] text-tc-subtle">No MCP servers saved yet.</p>
                ) : (
                  mcpServers.map((srv) => (
                    <div key={srv.id} className="rounded-md border border-tc-border bg-tc-surface p-2 text-[11px]">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-tc-text-2">{srv.name}</span>
                        <span className="font-mono text-[10px] text-tc-subtle">{srv.transport}</span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-tc-subtle">{srv.url}</div>
                      {srv.note && <div className="mt-1 text-[10px] text-amber-700 dark:text-amber-400">{srv.note}</div>}
                      <div className="mt-2 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleInspectMcp(srv)}
                          className="flex items-center gap-1 rounded border border-tc-border px-2 py-0.5 text-[10px] text-tc-text-2 hover:border-emerald-500/50"
                        >
                          <Plug className="h-2.5 w-2.5" />
                          <span>Test</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateMcpServers(mcpServers.filter((x) => x.id !== srv.id))}
                          className="ml-auto text-[10px] text-tc-subtle hover:text-red-400"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </aside>
      )}

      {/* CENTER PANE: Flagship Interactive Terminal Stream */}
      <section className="flex flex-1 min-w-0 lg:min-w-[360px] w-full flex-col h-full min-h-0 overflow-hidden bg-tc-canvas">
        {/* Row 1 (Automatic CLI): Dedicated Horizontal Tab Bar */}
        {showInspectorTabsBar && (
          <div className="flex flex-row items-center gap-1 shrink-0 w-full overflow-x-auto border-b border-tc-border bg-tc-panel px-2 py-1.5 font-mono text-[10px]">
            <button
              type="button"
              onClick={() => {
                setFullTerminal(false);
                setShowRight(false);
              }}
              className={`whitespace-nowrap shrink-0 rounded px-2 py-1 transition-colors ${
                !showRight || fullTerminal
                  ? 'bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 border border-emerald-500/40'
                  : 'text-tc-muted hover:bg-tc-elevated hover:text-tc-text-2 border border-transparent'
              }`}
            >
              CLI Output
            </button>
            {(
              [
                { id: 'editor', label: 'Code Editor' },
                { id: 'diff', label: 'Live Diff' },
                { id: 'plan', label: 'Plan & Tasks' },
                { id: 'preview', label: 'Live Preview' },
                { id: 'shell', label: 'Raw Shell' },
              ] as Array<{ id: InspectorTab; label: string }>
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setFullTerminal(false);
                  setInspectorTab(t.id);
                  setShowRight(true);
                }}
                className={`whitespace-nowrap shrink-0 rounded px-2 py-1 transition-colors ${
                  showRight && !fullTerminal && inspectorTab === t.id
                    ? 'bg-tc-elevated text-tc-text border border-tc-border-strong/70'
                    : 'text-tc-muted hover:bg-tc-elevated hover:text-tc-text-2 border border-transparent'
                }`}
              >
                {t.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setFullTerminal(false);
                setActiveLeftSection('files');
                setShowLeft((v) => !v);
              }}
              className={`whitespace-nowrap shrink-0 rounded px-2 py-1 transition-colors ${
                showLeft && !fullTerminal
                  ? 'bg-tc-elevated text-tc-text border border-tc-border-strong/70'
                  : 'text-tc-muted hover:bg-tc-elevated hover:text-tc-text-2 border border-transparent'
              }`}
            >
              Files
            </button>
          </div>
        )}

        {/* Row 2: Compact Live Heartbeat / Terminal Sub-header */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 shrink-0 w-full border-b border-tc-border bg-tc-panel px-3 py-1.5 text-[11px] min-w-0">
          <div className="flex min-w-[140px] flex-1 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setFullTerminal(false);
                setShowLeft((v) => !v);
              }}
              className="hidden lg:inline-flex rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text shrink-0"
              aria-label="Toggle file explorer sidebar"
            >
              {showLeft && !fullTerminal ? <PanelLeftClose className="h-3.5 w-3.5" /> : <PanelLeftOpen className="h-3.5 w-3.5" />}
            </button>
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-wide shrink-0 ${
                isLocalWorkspace
                  ? 'border border-emerald-700/60 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : 'border border-tc-border/60 bg-tc-elevated text-tc-muted'
              }`}
            >
              {isLocalWorkspace ? 'LOCAL' : 'VIRTUAL'}
            </span>
            <span className="truncate font-mono text-tc-text-2" title={isLocalWorkspace ? localRoot : workspace.name}>
              {isLocalWorkspace ? localRoot : `${workspace.name}${virtualCwd !== '/' ? virtualCwd : ''}`}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-1.5 min-w-0">
            {/* Dual Engine Toggle when Local Folder is active */}
            {isLocalWorkspace && (
              <div className="hidden md:flex items-center rounded border border-tc-border bg-tc-surface p-0.5 text-[10px] font-mono">
                <button
                  type="button"
                  onClick={() => {
                    setEngine('tricode');
                    onUpdateSession({ ...sessionRef.current, engine: 'tricode', updatedAt: Date.now() });
                  }}
                  className={`rounded px-1.5 py-0.5 ${
                    engine === 'tricode' ? 'bg-tc-hover text-tc-text' : 'text-tc-muted hover:text-tc-text-2'
                  }`}
                >
                  TriCode Agent
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEngine('claude-cli');
                    onUpdateSession({ ...sessionRef.current, engine: 'claude-cli', updatedAt: Date.now() });
                  }}
                  className={`rounded px-1.5 py-0.5 ${
                    engine === 'claude-cli' ? 'bg-emerald-700/70 text-emerald-800 dark:text-emerald-100' : 'text-tc-muted hover:text-tc-text-2'
                  }`}
                  title={`Uses either a paid Claude account login OR a reachable ANTHROPIC_BASE_URL endpoint (such as FreeLLMAPI at 127.0.0.1:31415). Detected backend: ${getClaudeBackendDisplay(bridge).label}`}
                >
                  claude CLI
                </button>
              </div>
            )}

            {/* Permission mode popover & Shift+Tab cycler */}
            <div className="relative">
              <button
                ref={permBtnRef}
                type="button"
                onClick={() => setShowPermMenu((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={showPermMenu}
                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px] font-medium transition-colors whitespace-nowrap shrink-0 ${permBadgeStyle}`}
                title={`${permMeta.description} (Shift+Tab to cycle)`}
              >
                <span>{permMeta.shortLabel}</span>
                <ChevronDown className="h-2.5 w-2.5 opacity-80" />
              </button>
              <PortalPopover
                open={showPermMenu}
                anchorRef={permBtnRef}
                onClose={() => setShowPermMenu(false)}
                placement="bottom-end"
                className="w-[320px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-md border border-tc-border bg-tc-canvas p-1.5 shadow-2xl"
              >
                <div className="px-2 py-1 text-[9.5px] uppercase tracking-wider text-tc-subtle flex items-center justify-between gap-2">
                  <span className="whitespace-nowrap">Permission Mode</span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowPermMenu(false);
                      setShowPermModal(true);
                    }}
                    className="whitespace-nowrap text-emerald-700 dark:text-emerald-400 hover:text-emerald-300 normal-case"
                  >
                    Rules (/permissions)
                  </button>
                </div>
                {PERMISSION_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => applyPermissionMode(m.id)}
                    title={m.note || m.description}
                    className={`w-full rounded px-2 py-1.5 text-left text-[11px] hover:bg-tc-surface ${
                      permissionMode === m.id ? 'bg-tc-surface text-tc-text' : 'text-tc-text-2'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-medium">
                      <span
                        className={`whitespace-nowrap ${
                          m.tone === 'red' ? 'text-red-700 dark:text-red-300' : m.tone === 'amber' ? 'text-amber-800 dark:text-amber-200' : ''
                        }`}
                      >
                        {m.label}
                      </span>
                      <code className="shrink-0 whitespace-nowrap text-[9.5px] font-mono text-tc-subtle">
                        {m.id}
                      </code>
                    </div>
                    <p className="text-[10px] text-tc-subtle leading-snug mt-0.5 line-clamp-1">
                      {m.description}
                    </p>
                  </button>
                ))}
              </PortalPopover>
            </div>

            {/* Context window meter */}
            <div
              className="hidden sm:flex items-center gap-1.5 font-mono text-[10px] text-tc-muted tabular-nums shrink-0"
              title={`Context used: ${contextBreakdown.totalTokens.toLocaleString()} / ${contextBreakdown.maxTokens.toLocaleString()} tokens`}
            >
              <div className="h-1.5 w-11 overflow-hidden rounded-full bg-tc-elevated">
                <div
                  className={`h-full transition-all ${
                    contextBreakdown.percent > 80
                      ? 'bg-red-500'
                      : contextBreakdown.percent > 55
                      ? 'bg-amber-500'
                      : 'bg-emerald-500'
                  }`}
                  style={{ width: `${Math.max(2, contextBreakdown.percent)}%` }}
                />
              </div>
              <span>{contextBreakdown.percent}%</span>
            </div>

            <button
              type="button"
              onClick={() => setShowRewindModal(true)}
              className="flex items-center gap-1 rounded border border-tc-border px-2 py-0.5 text-[10px] text-tc-text-2 hover:bg-tc-elevated whitespace-nowrap shrink-0"
              title="Rewind conversation or files (Esc Esc)"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Rewind</span>
            </button>

            {/* Obsidian Atelier Layout Presets: Focus / Split / Full IDE */}
            <div
              role="group"
              aria-label="Terminal layout preset"
              className="hidden lg:inline-flex items-center rounded-lg border border-tc-border bg-tc-surface p-0.5 font-mono text-[10px] shrink-0"
            >
              {[
                {
                  id: 'focus',
                  label: 'Focus',
                  active: fullTerminal || (!showLeft && !showRight),
                  onClick: () => {
                    setShowLeft(false);
                    setShowRight(false);
                    setFullTerminal(true);
                  },
                },
                {
                  id: 'split',
                  label: 'Split',
                  active: !fullTerminal && !showLeft && showRight,
                  onClick: () => {
                    setFullTerminal(false);
                    setShowLeft(false);
                    setShowRight(true);
                  },
                },
                {
                  id: 'ide',
                  label: 'Full IDE',
                  active: !fullTerminal && showLeft && showRight,
                  onClick: () => {
                    setFullTerminal(false);
                    setShowLeft(true);
                    setShowRight(true);
                  },
                },
              ].map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={preset.active}
                  onClick={preset.onClick}
                  className={`rounded-md px-2 py-0.5 transition-colors whitespace-nowrap ${
                    preset.active
                      ? 'bg-tc-accent-soft text-tc-accent-text font-medium'
                      : 'text-tc-muted hover:text-tc-text'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setFullTerminal((v) => !v)}
              className="hidden lg:inline-flex rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text shrink-0"
              title={fullTerminal ? 'Exit full terminal mode' : 'Full terminal mode'}
              aria-label="Toggle full terminal mode"
            >
              {fullTerminal ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => {
                setFullTerminal(false);
                setShowRight((v) => !v);
              }}
              className="hidden lg:inline-flex rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text shrink-0"
              aria-label="Toggle right inspector panel"
            >
              {showRight && !fullTerminal ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {/* Compact Live Heartbeat Strip (when running or inside Automatic CLI) */}
        {(showInspectorTabsBar || isRunning) && (
          <div className="flex flex-row items-center justify-between gap-2 shrink-0 w-full border-b border-tc-border bg-tc-panel px-3 py-1 text-[10.5px] min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  isStalled
                    ? 'bg-amber-400 animate-pulse'
                    : pendingApproval
                    ? 'bg-amber-400 animate-ping'
                    : isRunning
                    ? 'bg-emerald-400 animate-pulse'
                    : 'bg-zinc-600'
                }`}
              />
              <span className="truncate font-mono font-medium text-tc-text-2">
                {engine === 'claude-cli'
                  ? 'Local claude CLI'
                  : `${activeProviderId}:${activeModel}`}
              </span>
              <span className="shrink-0 text-tc-subtle">·</span>
              <span
                className={`truncate font-mono ${
                  isStalled
                    ? 'text-amber-700 dark:text-amber-300'
                    : isRunning
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-tc-muted'
                }`}
              >
                {isRunning ? phaseLabel : 'CLI Output ready'}
              </span>
            </div>
            {isRunning && (
              <span className="shrink-0 whitespace-nowrap rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-emerald-800 dark:text-emerald-200">
                {elapsedSec}s
              </span>
            )}
          </div>
        )}

        {/* 60s Stall Watchdog Banner */}
        {isRunning && isStalled && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/45 bg-amber-500/12 px-4 py-2 text-[11px] text-amber-800 dark:text-amber-100">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <span className="font-medium">
                No response for 60s — stream has paused or the provider is slow.
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  lastEventAtRef.current = Date.now();
                  setIsStalled(false);
                }}
                className="rounded border border-amber-400/40 bg-amber-500/20 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 dark:text-amber-100 hover:bg-amber-500/30"
              >
                Wait (+60s)
              </button>
              <button
                type="button"
                onClick={() => {
                  abortRef.current?.abort();
                  setIsStalled(false);
                  if (onStallRetry) {
                    onStallRetry();
                  } else if (autoDispatch?.prompt) {
                    void runAgentTurn(autoDispatch.prompt);
                  }
                }}
                className="rounded border border-sky-400/40 bg-sky-500/20 px-2 py-0.5 text-[10.5px] font-medium text-sky-800 dark:text-sky-100 hover:bg-sky-500/30"
              >
                Retry Step
              </button>
              <button
                type="button"
                onClick={() => {
                  abortRef.current?.abort();
                  setIsStalled(false);
                  onStallStop?.();
                }}
                className="rounded bg-red-500/90 px-2 py-0.5 text-[10.5px] font-semibold text-white hover:bg-red-500"
              >
                Stop
              </button>
            </div>
          </div>
        )}

        {/* Goal banner & failover banner */}
        {session.goal && (
          <div className="flex items-center justify-between border-b border-emerald-500/20 bg-emerald-500/8 px-4 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
            <div className="flex items-center gap-2 min-w-0">
              <Target className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate font-medium">Goal: {session.goal}</span>
            </div>
            <button
              type="button"
              onClick={() => onUpdateSession({ ...session, goal: '', updatedAt: Date.now() })}
              className="text-emerald-700 dark:text-emerald-400/70 hover:text-emerald-200"
              aria-label="Clear goal"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
        {fallbackBanner && (
          <div className="flex items-center justify-between border-b border-amber-500/25 bg-amber-500/10 px-4 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
            <span>{fallbackBanner}</span>
            <button type="button" onClick={() => setFallbackBanner(null)} aria-label="Dismiss failover banner">
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
        {cliDenials.length > 0 && (
          <div className="border-b border-amber-500/35 bg-amber-500/35 px-4 py-2.5 text-[11px] space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-amber-800 dark:text-amber-200">
                claude CLI Permission Denial{cliDenials.length > 1 ? 's' : ''}
              </span>
              <button type="button" onClick={() => setCliDenials([])} className="text-tc-muted hover:text-tc-text">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {cliDenials.map((d, i) => (
              <div key={`${d.suggestedRule}_${i}`} className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-800/50 bg-tc-canvas/70 px-2.5 py-1.5">
                <span className="font-mono text-amber-800 dark:text-amber-100">
                  Denied <code className="text-amber-700 dark:text-amber-300">{d.suggestedRule}</code>
                  {d.reason ? ` — ${d.reason}` : ''}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      const nextAllow = Array.from(new Set([...(sessionRef.current.allowRules || []), d.suggestedRule]));
                      const updated = { ...sessionRef.current, allowRules: nextAllow, updatedAt: Date.now() };
                      sessionRef.current = updated;
                      onUpdateSession(updated);
                      setCliDenials([]);
                      await runClaudeCliTurn(d.promptText, { extraAllowRules: [d.suggestedRule] });
                    }}
                    className="rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-500"
                  >
                    Allow {d.suggestedRule} &amp; Retry
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (d.toolName === 'WebFetch') {
                        const host = extractStrictExternalHostname(String((d as { rawInput?: Record<string, unknown> }).rawInput?.url || ''));
                        if (host) sessionAllowedDomainsRef.current.add(host);
                      } else {
                        sessionAllowedToolsRef.current.add(d.toolName);
                      }
                      setCliDenials([]);
                      await runClaudeCliTurn(d.promptText, { extraAllowRules: [d.toolName === 'WebFetch' ? d.suggestedRule : d.toolName] });
                    }}
                    className="rounded border border-emerald-600/60 bg-emerald-500/60 px-2 py-0.5 text-[10px] text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/60"
                  >
                    Allow for session &amp; Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPermMenu(true)}
                    className="rounded border border-tc-border px-2 py-0.5 text-[10px] text-tc-text-2 hover:bg-tc-elevated"
                  >
                    Switch mode
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Active CLI Engine Bar when claude-cli selected */}
        {isLocalWorkspace && engine === 'claude-cli' && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-tc-border bg-tc-panel px-4 py-1.5 text-[10.5px] font-mono text-tc-text-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-emerald-700 dark:text-emerald-300">
                Backend: {getClaudeBackendDisplay(bridge).label}
              </span>
              <input
                value={claudeConfigDir}
                onChange={(e) => setClaudeConfigDir(e.target.value)}
                placeholder="CLAUDE_CONFIG_DIR (optional)"
                className="w-44 rounded border border-tc-border bg-tc-canvas px-1.5 py-0.5 text-[10px] text-tc-text-2 outline-none focus:border-emerald-600"
              />
            </div>
            <button
              type="button"
              disabled={!bridge.connected || !localRoot}
              onClick={() =>
                localRoot &&
                bridgeOpenTerminal(bridge, {
                  root: localRoot,
                  action: 'claude',
                  permissionMode,
                  addDirs: workspace.addDirs || [],
                  continueSession: Boolean(session.claudeSessionId),
                }).catch((err) => onToast(err instanceof Error ? err.message : 'Launch failed', 'error'))
              }
              className="inline-flex items-center gap-1 rounded border border-emerald-700/60 bg-emerald-500/60 px-2 py-0.5 text-[10px] text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/60 disabled:opacity-40"
            >
              <TerminalSquare className="h-3 w-3" /> Launch Full Interactive claude in Windows Terminal
            </button>
          </div>
        )}

        {activeProviderId === 'gemini' && (
          <div className="empty:hidden border-b border-amber-500/20 px-3 py-2">
            <GeminiModelOverloadBanner
              compact
              pool={geminiPoolState}
              modelId={activeModel}
              onManualRetry={
                providerError?.providerId === 'gemini' && providerError.model === activeModel && providerError.promptText
                  ? () => {
                      const p = providerError.promptText;
                      setProviderError(null);
                      setShowErrorDetails(false);
                      runAgentTurn(p);
                    }
                  : undefined
              }
            />
          </div>
        )}

        {providerError && (
          <div className="border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-[11px] text-red-800 dark:text-red-200">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 flex-1 truncate font-mono">
                {providerError.providerId}:{providerError.model} failed — {providerError.message}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {(providerError.diagnostic || providerError.code || providerError.retryAfter) && (
                  <button
                    type="button"
                    onClick={() => setShowErrorDetails((v) => !v)}
                    aria-expanded={showErrorDetails}
                    className="rounded border border-red-400/30 bg-red-500/50 px-2 py-0.5 text-[10.5px] font-medium text-red-800 dark:text-red-200 hover:bg-red-500/50"
                  >
                    {showErrorDetails ? 'Hide details' : 'Technical details'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const p = providerError.promptText;
                    setProviderError(null);
                    setShowErrorDetails(false);
                    runAgentTurn(p);
                  }}
                  className="rounded border border-red-400/40 bg-red-500/20 px-2 py-0.5 text-[10.5px] font-medium text-red-800 dark:text-red-100 hover:bg-red-500/30"
                >
                  Retry
                </button>
                {providerError.providerId !== 'gemini' && (
                  <button
                    type="button"
                    onClick={() => {
                      onSelectProviderModel('gemini', 'gemini-helium');
                      setProviderError(null);
                      setShowErrorDetails(false);
                      onToast('Switched back to gemini:gemini-helium', 'info');
                    }}
                    className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
                  >
                    Switch back to Gemini
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setFreshContextAfterIdx(sessionRef.current.entries.length);
                    setProviderError(null);
                    setShowErrorDetails(false);
                    onToast('Started fresh turn context (CLAUDE.md & workspace files kept).', 'success');
                  }}
                  className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-[10.5px] font-medium text-cyan-800 dark:text-cyan-200 hover:bg-cyan-500/25"
                >
                  Start fresh turn context
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProviderError(null);
                    setShowErrorDetails(false);
                  }}
                  aria-label="Dismiss provider error"
                  className="rounded p-0.5 text-red-700 dark:text-red-300/80 hover:text-red-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
            {showErrorDetails && (providerError.diagnostic || providerError.code || providerError.retryAfter) && (
              <div className="mt-2 rounded border border-red-500/25 bg-tc-inset px-3 py-2 font-mono text-[10px] leading-relaxed text-red-800 dark:text-red-100/90">
                <div className="grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-2">
                  {providerError.diagnostic?.httpStatus !== undefined && (
                    <div>HTTP status: {providerError.diagnostic.httpStatus}</div>
                  )}
                  {(providerError.diagnostic?.googleErrorStatus || providerError.code) && (
                    <div>Status/code: {providerError.diagnostic?.googleErrorStatus || providerError.code}</div>
                  )}
                  {providerError.diagnostic?.googleErrorCode !== undefined && (
                    <div>Upstream code: {String(providerError.diagnostic.googleErrorCode)}</div>
                  )}
                  {providerError.diagnostic?.model && (
                    <div>Model: {providerError.diagnostic.model}</div>
                  )}
                  {providerError.diagnostic?.phase && (
                    <div>Phase: {providerError.diagnostic.phase}</div>
                  )}
                  {(providerError.diagnostic?.retryAfter || providerError.retryAfter) && (
                    <div>Retry-After: {providerError.diagnostic?.retryAfter || providerError.retryAfter}</div>
                  )}
                  {providerError.diagnostic?.retryDelay && (
                    <div>RetryDelay: {providerError.diagnostic.retryDelay}</div>
                  )}
                  {providerError.diagnostic?.requestId && (
                    <div>Request ID: {providerError.diagnostic.requestId}</div>
                  )}
                  {providerError.diagnostic?.timestamp && (
                    <div>Timestamp: {providerError.diagnostic.timestamp}</div>
                  )}
                </div>
                {providerError.diagnostic?.message && (
                  <div className="mt-1.5 whitespace-pre-wrap break-words border-t border-red-500/20 pt-1 text-red-800 dark:text-red-200/85">
                    {providerError.diagnostic.message}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Cross-model switch notice */}
        {!providerError &&
          (() => {
            const switchInfo = isModelSwitchWithToolHistory(
              session.entries.slice(freshContextAfterIdx),
              activeProviderId,
              activeModel
            );
            if (!switchInfo.switched) return null;
            return (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cyan-500/25 bg-cyan-500/[0.06] px-4 py-1.5 text-[10.5px] text-cyan-800 dark:text-cyan-200">
                <span>
                  Switched from <code className="font-mono text-tc-text-2">{switchInfo.previousLabel}</code> →{' '}
                  <code className="font-mono text-emerald-700 dark:text-emerald-300">{activeProviderId}:{activeModel}</code>. Foreign thought signatures are never forwarded to Gemini.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setFreshContextAfterIdx(session.entries.length);
                    onToast('Fresh turn context active (CLAUDE.md retained).', 'success');
                  }}
                  className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 font-medium text-cyan-800 dark:text-cyan-100 hover:bg-cyan-500/25 whitespace-nowrap"
                >
                  Start fresh turn context
                </button>
              </div>
            );
          })()}

        {/* Unconfigured provider CTA */}
        {!isProviderConfigured && (
          <div className="border-b border-amber-500/25 bg-tc-panel px-3 py-2">
            {activeProvider.id === 'gemini' ? (
              <GeminiByokBanner
                compact
                onOpenSettings={onOpenSettings}
                freeLlmReady={Boolean(
                  bridge.connected || providers.find((p) => p.id === 'freellmapi')?.modelsSynced
                )}
                onSwitchToFreeLlm={() => {
                  onSelectProviderModel('freellmapi', 'auto');
                  onToast('Switched to freellmapi:auto', 'info');
                }}
              />
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-200">
                <span className="min-w-0">{activeProvider.label} requires configuration before sending prompts.</span>
                <button
                  type="button"
                  onClick={() => onOpenSettings(activeProvider.id)}
                  className="rounded bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-amber-400 whitespace-nowrap"
                >
                  Configure {activeProvider.label}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Scrollback Stream */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden px-3 sm:px-4 py-4 space-y-3.5" data-testid="terminal-stream">
          {visibleEntries.length === 0 ? (
            <div className="mx-auto w-full max-w-2xl py-6 sm:py-10 font-mono text-xs text-tc-muted space-y-6">
              <div>
                <p className="font-sans text-[11.5px] font-medium text-tc-accent-text">Agentic Workbench</p>
                <h2 className="mt-1 font-sans text-xl font-bold tracking-tight text-tc-text">Claude Code Terminal</h2>
                <p className="mt-1.5 font-sans text-[13px] text-tc-muted break-words">
                  Multi-turn agentic coding loop powered by{' '}
                  <span className="font-mono text-tc-accent-text">{activeProviderId}:{activeModel}</span>.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {[
                  { label: 'Init CLAUDE.md', cmd: '/init' },
                  { label: 'Inspect Folder', cmd: 'Glob the workspace files and summarize the project structure and entrypoints.' },
                  { label: 'Create Skill', cmd: '/skills' },
                  { label: 'Run Review', cmd: '/review' },
                ].map((q) => (
                  <button
                    key={q.label}
                    type="button"
                    onClick={() => handleSubmit(q.cmd)}
                    className="tc-card-lift min-w-0 overflow-hidden rounded-xl border border-tc-border bg-tc-panel px-4 py-3 text-left hover:bg-tc-surface hover:border-tc-accent/45"
                  >
                    <div className="font-sans text-[12.5px] font-semibold text-tc-text">{q.label}</div>
                    <div className="mt-1 truncate text-[11px] text-tc-subtle">{q.cmd}</div>
                  </button>
                ))}
              </div>
              <p className="font-sans text-[12px] leading-relaxed text-tc-subtle">
                Type <kbd className="tc-keycap">/</kbd> for commands,{' '}
                <kbd className="tc-keycap">@</kbd> to attach files,{' '}
                <kbd className="tc-keycap">!</kbd> for direct shell,{' '}
                <kbd className="tc-keycap">Shift+Tab</kbd> to cycle modes.
              </p>
            </div>
          ) : (
            visibleEntries.map((entry) => {
              if (entry.kind === 'user') {
                return (
                  <div key={entry.id} className="group flex items-start gap-2.5 rounded-md border border-tc-border bg-tc-surface px-3 py-2.5">
                    <span className="mt-0.5 font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-400">❯</span>
                    <div className="min-w-0 flex-1">
                      {entry.autoBadge && (
                        <div className="mb-1 inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                          {entry.autoBadge}
                        </div>
                      )}
                      <div className="whitespace-pre-wrap font-mono text-[12.5px] text-tc-text">{entry.content}</div>
                      {(entry.attachments?.length || entry.isSideQuestion) && (
                        <div className="mt-1 flex flex-wrap gap-2 text-[10px] font-mono text-tc-subtle">
                          {entry.isSideQuestion && <span className="text-sky-700 dark:text-sky-400">/btw side question</span>}
                          {entry.attachments?.map((f) => (
                            <span key={f}>@{f}</span>
                          ))}
                        </div>
                      )}
                    </div>
                    {entry.checkpointId && (
                      <button
                        type="button"
                        onClick={() => setShowRewindModal(true)}
                        className="opacity-0 transition-opacity group-hover:opacity-100 text-[10px] text-tc-subtle hover:text-emerald-400 whitespace-nowrap"
                        title="Rewind to this turn"
                      >
                        Rewind
                      </button>
                    )}
                  </div>
                );
              }

              if (entry.kind === 'thinking') {
                const open = Boolean(expandedThinking[entry.id]);
                return (
                  <div key={entry.id} className="rounded border border-tc-border bg-tc-panel">
                    <button
                      type="button"
                      onClick={() => setExpandedThinking((p) => ({ ...p, [entry.id]: !p[entry.id] }))}
                      className="flex w-full items-center gap-1.5 px-3 py-1.5 text-[11px] font-mono text-tc-muted hover:text-tc-text-2"
                    >
                      {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                      <span>Thinking</span>
                      <span className="ml-auto text-[10px] text-tc-subtle">{entry.content.length} chars</span>
                    </button>
                    {open && (
                      <pre className="whitespace-pre-wrap border-t border-tc-border px-3 py-2 font-mono text-[11px] text-tc-muted">
                        {entry.content}
                      </pre>
                    )}
                  </div>
                );
              }

              if (entry.kind === 'tool' && entry.tool) {
                const tc = entry.tool;
                const open = Boolean(expandedTools[entry.id]) || tc.status === 'awaiting_approval' || Boolean(tc.diff);
                const statusColor =
                  tc.status === 'completed'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : tc.status === 'denied' || tc.status === 'error'
                    ? 'text-red-700 dark:text-red-400'
                    : tc.status === 'awaiting_approval'
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-sky-700 dark:text-sky-400';
                const argSummary = String(
                  tc.args.path ?? tc.args.command ?? tc.args.pattern ?? tc.args.url ?? tc.args.question ?? tc.args.task ?? ''
                ).slice(0, 72);

                const diffStats = computeDiffStats(tc.diff);
                return (
                  <div key={entry.id} className="overflow-hidden rounded-md border border-tc-border bg-tc-panel">
                    <button
                      type="button"
                      onClick={() => setExpandedTools((p) => ({ ...p, [entry.id]: !p[entry.id] }))}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left font-mono text-[11px] hover:bg-tc-surface"
                    >
                      {tc.status === 'running' ? (
                        <Loader2 className="h-3 w-3 animate-spin text-cyan-700 dark:text-cyan-400 shrink-0" />
                      ) : open ? (
                        <ChevronDown className="h-3 w-3 text-tc-subtle shrink-0" />
                      ) : (
                        <ChevronRight className="h-3 w-3 text-tc-subtle shrink-0" />
                      )}
                      <span className="rounded bg-tc-inset px-1.5 py-0.5 font-semibold text-tc-text">{tc.name}</span>
                      <span className="min-w-0 flex-1 truncate rounded bg-tc-inset px-1.5 py-0.5 text-tc-muted">{argSummary}</span>
                      {(diffStats.added > 0 || diffStats.removed > 0) && (
                        <span className="shrink-0 font-mono text-[10px] tabular-nums">
                          <span className="text-emerald-700 dark:text-emerald-400">+{diffStats.added}</span>{' '}
                          <span className="text-red-700 dark:text-red-400">-{diffStats.removed}</span>
                        </span>
                      )}
                      <span className={`shrink-0 ${statusColor}`}>
                        {tc.status.replace('_', ' ')}
                      </span>
                      {tc.durationMs !== undefined && (
                        <span className="text-[10px] text-tc-subtle tabular-nums">{tc.durationMs}ms</span>
                      )}
                    </button>

                    {/* Inline unified diff preview */}
                    {open && tc.diff && (
                      <pre className="max-h-60 overflow-auto border-t border-tc-border bg-tc-canvas p-2 font-mono text-[11px] leading-snug">
                        {tc.diff.split('\n').map((line, i) => {
                          let cls = 'text-tc-muted';
                          if (line.startsWith('+') && !line.startsWith('+++')) cls = 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
                          else if (line.startsWith('-') && !line.startsWith('---')) cls = 'bg-red-500/12 text-red-700 dark:text-red-300';
                          else if (line.startsWith('@@')) cls = 'text-sky-700 dark:text-sky-400';
                          return (
                            <div key={i} className={`px-1.5 ${cls}`}>
                              {line || ' '}
                            </div>
                          );
                        })}
                      </pre>
                    )}

                    {/* Permission approval gate */}
                    {tc.status === 'awaiting_approval' && pendingApproval?.entryId === entry.id && (
                      <div className="border-t border-amber-500/25 bg-amber-500/8 p-3 space-y-2">
                        {tc.name === 'Bash' && (
                          <div className="font-mono text-[11px] text-amber-800 dark:text-amber-200">
                            {isDestructiveCommand(String(tc.args.command || '')) && (
                              <span className="mr-2 font-semibold text-red-700 dark:text-red-400">DESTRUCTIVE:</span>
                            )}
                            $ {String(tc.args.command || '')}
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => pendingApproval.resolve({ action: 'allow' })}
                            className="rounded bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400"
                          >
                            [y] Allow once
                          </button>
                          <button
                            type="button"
                            onClick={() => pendingApproval.resolve({ action: 'allow_session' })}
                            className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
                          >
                            [s] Allow for session
                          </button>
                          <button
                            type="button"
                            onClick={() => pendingApproval.resolve({ action: 'save_local_rule' })}
                            className="rounded border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/20"
                            title={`Save ${pendingApproval.suggestedRule} to .claude/settings.local.json`}
                          >
                            [p] Save rule ({pendingApproval.suggestedRule})
                          </button>
                          <input
                            value={denyFeedback}
                            onChange={(e) => setDenyFeedback(e.target.value)}
                            placeholder="Optional feedback on deny…"
                            className="min-w-[140px] flex-1 rounded border border-tc-border bg-tc-panel px-2 py-1 text-[11px] text-tc-text outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => pendingApproval.resolve({ action: 'deny', feedback: denyFeedback })}
                            className="rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-[11px] font-medium text-red-700 dark:text-red-300 hover:bg-red-500/20"
                          >
                            [n] Deny
                          </button>
                        </div>
                      </div>
                    )}

                    {/* AskUserQuestion interactive options */}
                    {tc.status === 'awaiting_approval' && pendingQuestion?.entryId === entry.id && (
                      <div className="border-t border-sky-500/25 bg-sky-500/8 p-3 space-y-2">
                        <p className="text-xs font-medium text-tc-text">{tc.questionPrompt}</p>
                        <div className="flex flex-wrap gap-2">
                          {(tc.questionOptions || []).map((opt) => (
                            <button
                              key={opt}
                              type="button"
                              onClick={() => pendingQuestion.resolve(opt)}
                              className="rounded border border-tc-border-strong bg-tc-surface px-3 py-1.5 text-xs text-tc-text hover:border-emerald-500"
                            >
                              {opt}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Tool output */}
                    {open && tc.output && tc.status !== 'awaiting_approval' && (
                      <pre className="max-h-56 overflow-auto border-t border-tc-border bg-tc-canvas p-2.5 font-mono text-[11px] leading-relaxed text-tc-text-2 whitespace-pre-wrap">
                        {tc.output}
                      </pre>
                    )}
                  </div>
                );
              }

              if (entry.kind === 'shell') {
                return (
                  <div key={entry.id} className="overflow-hidden rounded-md border border-tc-border bg-tc-panel font-mono text-[11px]">
                    <div className="flex items-center justify-between border-b border-tc-border bg-tc-surface px-3 py-1 text-emerald-700 dark:text-emerald-400">
                      <span>! {entry.command}</span>
                      <span className={entry.exitCode === 0 ? 'text-tc-subtle' : 'text-red-700 dark:text-red-400'}>
                        exit {entry.exitCode}
                      </span>
                    </div>
                    <pre className="max-h-56 overflow-auto p-3 text-tc-text-2 whitespace-pre-wrap">
                      {entry.content}
                    </pre>
                  </div>
                );
              }

              if (entry.kind === 'system') {
                return (
                  <pre
                    key={entry.id}
                    className="whitespace-pre-wrap rounded-md border border-tc-border bg-tc-panel px-3 py-2.5 font-mono text-[11px] leading-relaxed text-tc-text-2"
                  >
                    {entry.content}
                  </pre>
                );
              }

              if (entry.kind === 'error') {
                return (
                  <div
                    key={entry.id}
                    className="rounded-md border border-red-500/35 bg-red-500/10 px-3 py-2.5 font-mono text-[11.5px] text-red-800 dark:text-red-200 whitespace-pre-wrap"
                  >
                    {entry.content}
                  </div>
                );
              }

              return (
                <div key={entry.id} className="px-1">
                  <div className="mb-1 flex items-center gap-2 font-mono text-[10px] text-tc-subtle">
                    <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-tc-text-2 font-medium">
                      {entry.provider || activeProviderId}:{entry.model || activeModel}
                    </span>
                    {entry.kind === 'plan' && <span className="text-sky-700 dark:text-sky-400">plan artifact</span>}
                    {entry.isSideQuestion && <span className="text-sky-700 dark:text-sky-400">side answer</span>}
                  </div>
                  <MarkdownRenderer
                    content={entry.content}
                    onSendCodeToTerminal={(code, lang) => {
                      const ext = lang === 'typescript' ? 'ts' : lang === 'python' ? 'py' : lang === 'html' ? 'html' : lang === 'css' ? 'css' : 'js';
                      const target = activeFile || `snippet.${ext}`;
                      saveWorkspaceFile(target, code);
                    }}
                  />
                </div>
              );
            })
          )}
          <div ref={streamEndRef} />
        </div>

        {/* Autocomplete Menus */}
        {(slashSuggestions.length > 0 || fileSuggestions.length > 0) && (
          <div className="mx-3 mb-1 max-h-52 overflow-auto rounded-md border border-tc-border bg-tc-surface shadow-xl">
            {slashSuggestions.map((item) => (
              <button
                key={item.command}
                type="button"
                onClick={() => {
                  setInput(`${item.command}${item.argsHint ? ' ' : ''}`);
                  inputRef.current?.focus();
                }}
                className="flex w-full items-center gap-3 px-3 py-1.5 text-left text-[11px] hover:bg-tc-elevated"
              >
                <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                  {item.command} {item.argsHint || ''}
                </span>
                <span className="truncate text-tc-muted">{item.description}</span>
                <span className="ml-auto text-[10px] text-tc-subtle">{item.group}</span>
              </button>
            ))}
            {fileSuggestions.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => {
                  setInput((prev) => prev.replace(/@([^\s]*)$/, `@${f} `));
                  inputRef.current?.focus();
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-[11px] text-tc-text-2 hover:bg-tc-elevated"
              >
                <FileCode2 className="h-3.5 w-3.5 text-tc-subtle" />
                <span>@{f}</span>
              </button>
            ))}
          </div>
        )}

        {/* Composer */}
        <div ref={composerRef} className="shrink-0 w-full relative border-t border-tc-border bg-tc-panel p-2.5">
          <PortalPopover
            open={showModelPicker}
            anchorRef={composerRef}
            onClose={() => setShowModelPicker(false)}
            placement="top-start"
            className="flex flex-col"
          >
            <ModelSwitcherPanel
              title="Switch Model (/model)"
              providers={providers}
              statuses={statuses}
              bridge={bridge}
              activeProviderId={activeProviderId}
              activeModel={activeModel}
              onSelect={(pid, m) => {
                onSelectProviderModel(pid, m);
                onToast(`Switched model to ${pid}:${m}`, 'success');
              }}
              onSyncProvider={onSyncProvider}
              syncingProviderId={syncingProviderId}
              onOpenSettings={onOpenSettings}
              onClose={() => setShowModelPicker(false)}
            />
          </PortalPopover>
          <div className="flex items-end gap-2 rounded-xl border border-tc-border bg-tc-surface px-3.5 py-2.5 tc-shadow-sm transition-colors focus-within:border-tc-accent/65">
            <span className="mb-1 font-mono text-sm font-semibold text-emerald-700 dark:text-emerald-400 select-none">❯</span>
            <textarea
              ref={inputRef}
              rows={Math.min(6, Math.max(1, input.split('\n').length))}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Build or refactor… /model · /help · @file · !ls"
              aria-label="Claude Code terminal prompt input"
              className="flex-1 resize-none bg-transparent font-mono text-[12.5px] leading-relaxed text-tc-text placeholder:text-tc-subtle outline-none"
            />
            {isRunning ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="flex items-center gap-1 rounded bg-red-500/90 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-red-500 whitespace-nowrap"
                title="Stop generation (Ctrl+C)"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleSubmit()}
                disabled={!input.trim()}
                className="tc-accent-gradient flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[11px] font-semibold text-white transition-all hover:brightness-110 active:scale-[0.98] disabled:opacity-40 whitespace-nowrap"
                aria-label="Send prompt"
              >
                <Send className="h-3 w-3" />
                <span>Run</span>
              </button>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 px-1 text-[10px] font-mono text-tc-subtle">
            <div className="flex flex-wrap items-center gap-2">
              <ModelSwitcher
                providers={providers}
                statuses={statuses}
                bridge={bridge}
                activeProviderId={activeProviderId}
                activeModel={activeModel}
                onSelect={(pid, m) => {
                  onSelectProviderModel(pid, m);
                  updateBrainConfigInRuntime(
                    { selectedProvider: pid, selectedModel: m },
                    { reason: 'terminal_model_change' }
                  );
                  onToast(`Switched model to ${pid}:${m}`, 'success');
                }}
                onSyncProvider={onSyncProvider}
                syncingProviderId={syncingProviderId}
                onOpenSettings={onOpenSettings}
                placement="top-start"
                compact
                ariaLabel="Switch Claude Code terminal model"
              />
              <button
                type="button"
                onClick={cycleEffortLevel}
                className="rounded border border-tc-border bg-tc-surface px-2 py-0.5 font-mono text-[10px] text-tc-text-2 transition-colors hover:border-emerald-500/50 hover:text-tc-text whitespace-nowrap"
                title="Click to cycle reasoning effort (minimal / low / medium / high / max / ultra)"
                aria-label="Cycle reasoning effort"
              >
                effort: <span className="text-emerald-700 dark:text-emerald-300">{effort}</span>
              </button>
              <span
                data-testid="terminal-brain-style-badge"
                className="rounded border border-tc-border bg-tc-surface px-2 py-0.5 font-mono text-[10px] text-tc-muted whitespace-nowrap"
                title="Active Brain thinking style (configured in Auto CLI → Brain)"
              >
                style: <span className="text-sky-700 dark:text-sky-300">{activeBrainStyleLabel}</span>
              </span>
              <span className="hidden sm:inline">Shift+Tab mode · Esc Esc rewind · Ctrl+L clear</span>
            </div>
            <span className="tabular-nums">
              {session.totalInputTokens + session.totalOutputTokens > 0
                ? `${(session.totalInputTokens + session.totalOutputTokens).toLocaleString()} tok`
                : 'ready'}
            </span>
          </div>
        </div>
      </section>

      {/* RIGHT PANE: Tabbed Inspector */}
      {!fullTerminal && showRight && (
        <div
          className={
            showInspectorTabsBar
              ? 'flex w-full lg:w-[46%] lg:max-w-[640px] lg:min-w-[300px] shrink-0 min-h-[260px] lg:min-h-0 lg:h-full flex-col border-t lg:border-t-0 lg:border-l border-tc-border'
              : 'hidden lg:flex w-[42%] max-w-[680px] min-w-[320px] shrink-0 h-full min-h-0 flex-col border-l border-tc-border'
          }
        >
          <TerminalInspector
            activeTab={inspectorTab}
            onTabChange={setInspectorTab}
            files={displayedFileMap}
            baselineFiles={baselineFilesRef.current}
            openTabs={openTabs}
            activeFile={activeFile}
            onSelectFile={(p) => setActiveFile(p)}
            onCloseTab={(p) => {
              const next = openTabs.filter((x) => x !== p);
              setOpenTabs(next);
              if (activeFile === p) setActiveFile(next[0] || null);
            }}
            onSaveFile={(p, c) => void saveWorkspaceFile(p, c)}
            todos={session.todos}
            planMarkdown={session.planMarkdown}
            onApprovePlan={() => {
              applyPermissionMode('default');
              void handleSubmit('Proceed to implement the approved plan above step by step.');
            }}
            onApprovePlanWithMode={(nextMode) => {
              applyPermissionMode(nextMode);
              void handleSubmit('Proceed to implement the approved plan above step by step.');
            }}
            onKeepPlanning={() => {
              applyPermissionMode('plan');
              inputRef.current?.focus();
            }}
            isLocalWorkspace={isLocalWorkspace}
            localGitStatus={localGitStatus}
            localGitDiff={localGitDiff}
            onRefreshLocalGit={() => void refreshLocalGit()}
            readOnlyPaths={isLocalWorkspace ? ['.claude/settings.json', '.claude/settings.local.json'] : []}
            shellLogs={shellLogs}
            onRunShellQuick={(cmd) => runShellCommand(cmd, true)}
          />
        </div>
      )}

      {/* Rewind Checkpoint Modal */}
      {showRewindModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-lg border border-tc-border bg-tc-surface p-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <History className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
                <h2 className="text-sm font-semibold text-tc-text">Rewind Checkpoint</h2>
              </div>
              <button type="button" onClick={() => setShowRewindModal(false)} className="text-tc-muted hover:text-tc-text">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 max-h-72 space-y-2 overflow-auto">
              {session.checkpoints.length === 0 ? (
                <p className="text-xs text-tc-subtle">No turn checkpoints saved yet in this session.</p>
              ) : (
                [...session.checkpoints].reverse().map((cp) => (
                  <div key={cp.id} className="rounded-md border border-tc-border bg-tc-panel p-3">
                    <div className="truncate font-mono text-xs text-tc-text-2">{cp.label}</div>
                    <div className="mt-1 text-[10px] font-mono text-tc-subtle">
                      {new Date(cp.timestamp).toLocaleTimeString()} · {Object.keys(cp.filesSnapshot).length} files
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => restoreCheckpoint(cp, true, true)}
                        className="rounded bg-emerald-500 px-2.5 py-1 text-[10px] font-semibold text-zinc-950"
                      >
                        Restore Conversation + Files
                      </button>
                      <button
                        type="button"
                        onClick={() => restoreCheckpoint(cp, true, false)}
                        className="rounded border border-tc-border px-2.5 py-1 text-[10px] text-tc-text-2 hover:bg-tc-elevated"
                      >
                        Files Only
                      </button>
                      <button
                        type="button"
                        onClick={() => restoreCheckpoint(cp, false, true)}
                        className="rounded border border-tc-border px-2.5 py-1 text-[10px] text-tc-text-2 hover:bg-tc-elevated"
                      >
                        Conversation Only
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* GitHub Public Repo Import Modal */}
      {showGithubModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-lg border border-tc-border bg-tc-surface p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-tc-text">Import Public GitHub Repo</h2>
              <button type="button" onClick={() => setShowGithubModal(false)} className="text-tc-muted hover:text-tc-text">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1.5 text-xs text-tc-muted">
              Imports up to 30 text/source files directly into your virtual workspace.
            </p>
            <input
              value={githubUrl}
              onChange={(e) => setGithubUrl(e.target.value)}
              placeholder="https://github.com/owner/repo"
              className="mt-3 w-full rounded border border-tc-border bg-tc-canvas px-3 py-2 font-mono text-xs text-tc-text outline-none focus:border-emerald-500"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowGithubModal(false)}
                className="rounded border border-tc-border px-3 py-1.5 text-xs text-tc-text-2"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleImportGithub}
                disabled={importingGithub || !githubUrl.trim()}
                className="flex items-center gap-1.5 rounded bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 disabled:opacity-50"
              >
                {importingGithub && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Import Repo</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Permissions Modes & Rules Modal (/permissions) */}
      <PermissionsModal
        open={showPermModal}
        onClose={() => setShowPermModal(false)}
        permissionMode={permissionMode}
        onChangeMode={(m) => applyPermissionMode(m)}
        allowRules={session.allowRules || []}
        askRules={session.askRules || []}
        denyRules={session.denyRules || []}
        includeRiskyInCycle={includeRiskyInCycle}
        onToggleIncludeRisky={(val) => {
          setIncludeRiskyInCycle(val);
          onUpdateSession({ ...sessionRef.current, includeRiskyModesInCycle: val, updatedAt: Date.now() });
        }}
        onSaveSessionRules={(rules) => {
          const updated = {
            ...sessionRef.current,
            allowRules: rules.allowRules,
            askRules: rules.askRules,
            denyRules: rules.denyRules,
            updatedAt: Date.now(),
          };
          sessionRef.current = updated;
          onUpdateSession(updated);
          onToast('Updated session permission rules', 'success');
        }}
        isLocalWorkspace={isLocalWorkspace}
        localRoot={localRoot}
        bridgeConnected={bridge.connected}
        onSaveProjectLocalSettings={saveRuleToProjectLocalSettings}
      />

      {/* One-time Bypass Permissions Confirmation Modal */}
      <BypassConfirmModal
        open={pendingBypassTarget !== null}
        onCancel={() => setPendingBypassTarget(null)}
        onConfirm={() => {
          setBypassConfirmed(true);
          const target = pendingBypassTarget;
          setPendingBypassTarget(null);
          if (target) applyPermissionMode(target, true);
        }}
      />
    </div>
  );
};
