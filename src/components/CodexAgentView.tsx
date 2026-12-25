import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Cpu,
  FileDiff,
  FolderOpen,
  GitPullRequest,
  Globe,
  ImagePlus,
  Loader2,
  Package,
  Play,
  Plus,
  Plug,
  RefreshCw,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { BridgeConfig, McpServerDef } from '../shared/types';
import type {
  CodexApprovalDecision,
  CodexApprovalRequest,
  CodexChangedFile,
  CodexCommandExecution,
  CodexMcpServerStatus,
  CodexMessageItem,
  CodexModelInfo,
  CodexRuntimeStatus,
  CodexSandboxMode,
  CodexSecurityPolicy,
  CodexSkillInfo,
  CodexStreamEvent,
  CodexThreadSummary,
} from '../shared/codexTypes';
import type {
  CodexAllowedImageMime,
  CodexDiscoveryResult,
  CodexImageAttachment,
  CodexPluginInfo,
  CodexRestoredItem,
  CodexSubagentRecord,
  CodexWebSearchEvent,
  CodexWebSearchMode,
} from '../shared/codexAdvancedTypes';
import {
  codexDiscoverLocal,
  codexFetchMcpServers,
  codexFetchModels,
  codexFetchPlugins,
  codexFetchSkills,
  codexFetchThreads,
  codexGetStatus,
  codexInterruptTurn,
  codexListThreadTurns,
  codexReadAccount,
  codexReadConfig,
  codexReadThreadMetadata,
  codexReconnect,
  codexReloadMcp,
  codexRespondApproval,
  codexResumeThread,
  codexStart,
  codexStartLogin,
  codexStartReview,
  codexStartThread,
  codexStartTurn,
  codexStop,
  createDynamicCodexCapabilities,
  loadCodexLocalPrefs,
  modelSupportsImage,
  saveCodexLocalPrefs,
  subscribeCodexEvents,
} from '../lib/codexClient';

interface CodexAgentViewProps {
  bridge: BridgeConfig;
  workspacePath?: string;
  mcpServers: McpServerDef[];
  onOpenSettings: () => void;
  onToast: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

const SANDBOX_DESCRIPTIONS: Record<CodexSandboxMode, string> = {
  'read-only': 'Can inspect files and answer questions without modifying workspace files.',
  'workspace-write': 'Can create and edit files inside the selected approved workspace root only.',
  'danger-full-access': 'Unrestricted filesystem and shell access outside the sandbox. Requires explicit confirmation.',
};

const SUPPORT_BADGE_CLASSES: Record<string, string> = {
  verified: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  available: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
  stable: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
  experimental: 'border-amber-500/35 bg-amber-500/10 text-amber-200',
  version_dependent: 'border-sky-500/35 bg-sky-500/10 text-sky-200',
  model_dependent: 'border-indigo-500/35 bg-indigo-500/10 text-indigo-200',
  config_required: 'border-amber-500/35 bg-amber-500/10 text-amber-200',
  account_dependent: 'border-violet-500/35 bg-violet-500/10 text-violet-200',
  unsupported: 'border-red-500/35 bg-red-500/10 text-red-200',
  unverified: 'border-zinc-500/35 bg-zinc-500/10 text-zinc-300',
};

const ALLOWED_IMAGE_MIME_SET = new Set<string>(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES_PER_TURN = 4;

function isSafeHttpLink(raw: string): boolean {
  return /^https?:\/\//i.test(String(raw || '').trim());
}

const CONNECTION_BADGE: Record<
  CodexRuntimeStatus['connectionState'],
  { label: string; cls: string }
> = {
  disconnected: { label: 'Disconnected', cls: 'border-zinc-600/50 bg-zinc-800/70 text-zinc-300' },
  bridge_required: { label: 'Companion Required', cls: 'border-amber-500/40 bg-amber-500/10 text-amber-200' },
  cli_missing: { label: 'Codex CLI Missing', cls: 'border-red-500/40 bg-red-500/10 text-red-200' },
  starting: { label: 'Starting…', cls: 'border-sky-500/40 bg-sky-500/10 text-sky-200' },
  connected: { label: 'Connected', cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' },
  auth_required: { label: 'Auth Required', cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200' },
  error: { label: 'Error', cls: 'border-red-500/40 bg-red-500/15 text-red-200' },
};

export const CodexAgentView: React.FC<CodexAgentViewProps> = ({
  bridge,
  workspacePath,
  mcpServers,
  onOpenSettings,
  onToast,
}) => {
  const initialPrefs = useMemo(() => loadCodexLocalPrefs(), []);
  const approvedRoots = useMemo(() => {
    const roots = new Set<string>();
    if (workspacePath) roots.add(workspacePath);
    if (bridge.cwd) roots.add(bridge.cwd);
    for (const r of bridge.approvedRoots || []) {
      if (r) roots.add(r);
    }
    return Array.from(roots);
  }, [workspacePath, bridge.cwd, bridge.approvedRoots]);

  const [status, setStatus] = useState<CodexRuntimeStatus>({
    bridgeConnected: bridge.connected,
    codexInstalled: false,
    appServerSubcommandAvailable: false,
    appServerSupported: false,
    appServerRunning: false,
    initialized: false,
    authenticated: false,
    connectionState: bridge.connected ? 'disconnected' : 'bridge_required',
    account: { status: 'unknown', loginCommand: 'codex login' },
    pendingApprovalCount: 0,
    checkedAt: Date.now(),
  });
  const [selectedCwd, setSelectedCwd] = useState<string>(
    initialPrefs.selectedCwd || workspacePath || bridge.cwd || ''
  );
  const [security, setSecurity] = useState<CodexSecurityPolicy>(initialPrefs.security);
  const [models, setModels] = useState<CodexModelInfo[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>(initialPrefs.selectedModel || '');
  const [selectedEffort, setSelectedEffort] = useState<string>(initialPrefs.selectedEffort || '');
  const [threads, setThreads] = useState<CodexThreadSummary[]>(initialPrefs.savedThreads);
  const [activeThreadId, setActiveThreadId] = useState<string>(initialPrefs.lastThreadId || '');
  const [activeTurnId, setActiveTurnId] = useState<string>('');
  const [messages, setMessages] = useState<CodexMessageItem[]>([]);
  const [commands, setCommands] = useState<CodexCommandExecution[]>([]);
  const [changedFiles, setChangedFiles] = useState<CodexChangedFile[]>([]);
  const [approvals, setApprovals] = useState<CodexApprovalRequest[]>([]);
  const [skills, setSkills] = useState<CodexSkillInfo[]>([]);
  const [extraSkillRoot, setExtraSkillRoot] = useState<string>('');
  const [codexMcpServers, setCodexMcpServers] = useState<CodexMcpServerStatus[]>([]);
  const [subagents, setSubagents] = useState<CodexSubagentRecord[]>([]);
  const [webSearches, setWebSearches] = useState<CodexWebSearchEvent[]>([]);
  const [discovery, setDiscovery] = useState<CodexDiscoveryResult | null>(null);
  const [runtimePlugins, setRuntimePlugins] = useState<CodexPluginInfo[]>([]);
  const [pluginListSupported, setPluginListSupported] = useState<boolean | null>(null);
  const [pluginProbeBusy, setPluginProbeBusy] = useState<boolean>(false);
  const [pluginProbeNote, setPluginProbeNote] = useState<string | null>(null);
  const [historyPaginationSupported, setHistoryPaginationSupported] = useState<boolean | null>(null);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyHasMore, setHistoryHasMore] = useState<boolean>(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState<boolean>(false);
  const [historyLoadedTurns, setHistoryLoadedTurns] = useState<number>(0);
  const [historyInterruptedTurnIds, setHistoryInterruptedTurnIds] = useState<string[]>([]);
  const [historyNotice, setHistoryNotice] = useState<string | null>(null);
  const [webSearchModeOverride, setWebSearchModeOverride] = useState<CodexWebSearchMode | undefined>(undefined);
  const [attachments, setAttachments] = useState<CodexImageAttachment[]>([]);
  const [rightTab, setRightTab] = useState<
    'subagents' | 'skills' | 'mcp' | 'plugins' | 'changes' | 'commands' | 'capabilities'
  >('skills');
  const [promptInput, setPromptInput] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [loginInfo, setLoginInfo] = useState<{ authUrl?: string; message: string } | null>(null);
  const [showInspector, setShowInspector] = useState<boolean>(true);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const usedCursorsRef = useRef<Set<string>>(new Set());
  const loadedItemIdsRef = useRef<Set<string>>(new Set());
  const historyMetaRef = useRef<{ title?: string; cwd?: string; createdAt?: number; updatedAt?: number } | undefined>(
    undefined
  );

  useEffect(() => {
    if (!selectedCwd && approvedRoots[0]) {
      setSelectedCwd(approvedRoots[0]);
    }
  }, [approvedRoots, selectedCwd]);

  useEffect(() => {
    saveCodexLocalPrefs({
      selectedCwd,
      selectedModel,
      selectedEffort,
      lastThreadId: activeThreadId || undefined,
      savedThreads: threads,
      security,
    });
  }, [selectedCwd, selectedModel, selectedEffort, activeThreadId, threads, security]);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, commands.length, approvals.length]);

  const appendNotice = useCallback((text: string, kind: CodexMessageItem['kind'] = 'notice') => {
    setMessages((prev) => [
      ...prev,
      {
        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        role: kind === 'error' ? 'system' : 'system',
        kind,
        text,
        status: kind === 'error' ? 'failed' : 'completed',
        timestamp: Date.now(),
      },
    ]);
  }, []);

  const refreshRuntimeMetadata = useCallback(
    async (forceReloadSkills = false) => {
      if (!bridge.connected) return;
      try {
        // Note: experimental plugin/list is intentionally excluded from routine production refresh.
        const [modelRes, threadRes, skillRes, mcpRes, discRes, cfgRes] =
          await Promise.allSettled([
            codexFetchModels(bridge),
            codexFetchThreads(bridge, 30),
            codexFetchSkills(bridge, {
              cwd: selectedCwd || undefined,
              forceReload: forceReloadSkills,
              extraUserRoots: extraSkillRoot.trim() ? [extraSkillRoot.trim()] : undefined,
            }),
            codexFetchMcpServers(bridge),
            codexDiscoverLocal(bridge, selectedCwd || undefined),
            codexReadConfig(bridge),
          ]);
        if (modelRes.status === 'fulfilled') {
          setModels(modelRes.value);
          if (!selectedModel) {
            const def = modelRes.value.find((m) => m.isDefault) || modelRes.value[0];
            if (def) setSelectedModel(def.model || def.id);
          }
        }
        if (threadRes.status === 'fulfilled') {
          setThreads((prev) => {
            const map = new Map<string, CodexThreadSummary>();
            for (const t of prev) map.set(t.id, t);
            for (const t of threadRes.value) map.set(t.id, { ...map.get(t.id), ...t });
            return Array.from(map.values()).slice(0, 50);
          });
        }
        if (skillRes.status === 'fulfilled') {
          setSkills(skillRes.value);
        }
        if (mcpRes.status === 'fulfilled') {
          setCodexMcpServers(mcpRes.value);
        }
        if (discRes.status === 'fulfilled') {
          setDiscovery(discRes.value);
        }
        if (cfgRes.status === 'fulfilled' && cfgRes.value) {
          const raw = (cfgRes.value as Record<string, unknown>).config || cfgRes.value;
          const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
          const ws = String(obj.web_search || obj.webSearch || '').toLowerCase();
          if (ws === 'live' || ws === 'cached' || ws === 'disabled') {
            setWebSearchModeOverride(ws);
          } else if (ws === 'indexed') {
            setWebSearchModeOverride('cached');
          }
        }
      } catch {
        // individual errors are surfaced cleanly per call
      }
    },
    [bridge, selectedCwd, extraSkillRoot, selectedModel]
  );

  const handleProbeExperimentalPlugins = useCallback(async () => {
    if (!bridge.connected) return;
    setPluginProbeBusy(true);
    setPluginProbeNote(null);
    try {
      const res = await codexFetchPlugins(bridge, { experimental: true });
      setPluginListSupported(res.supported);
      setRuntimePlugins(res.plugins);
      if (res.supported) {
        setPluginProbeNote(`Experimental plugin/list responded with ${res.plugins.length} plugin(s).`);
      } else {
        setPluginProbeNote(res.error || 'Experimental plugin/list is unavailable on this Codex CLI version.');
      }
    } catch (err) {
      setPluginListSupported(false);
      setRuntimePlugins([]);
      setPluginProbeNote(err instanceof Error ? err.message : 'Experimental plugin/list probe failed.');
    } finally {
      setPluginProbeBusy(false);
    }
  }, [bridge]);

  const handleCodexEvent = useCallback(
    (evt: CodexStreamEvent) => {
      switch (evt.type) {
        case 'connection':
          setStatus((prev) => ({
            ...prev,
            connectionState: evt.state || prev.connectionState,
            appServerRunning: evt.state === 'connected' || evt.state === 'auth_required' || evt.state === 'starting',
            lastError: evt.error !== undefined ? evt.error : prev.lastError,
            checkedAt: evt.timestamp,
          }));
          return;
        case 'account':
          if (evt.account) {
            setStatus((prev) => ({ ...prev, account: evt.account! }));
          }
          return;
        case 'thread_started':
          if (evt.threadId) {
            setActiveThreadId(evt.threadId);
            setThreads((prev) => {
              if (prev.some((t) => t.id === evt.threadId)) return prev;
              return [{ id: evt.threadId!, cwd: selectedCwd, model: selectedModel || undefined, status: 'active', updatedAt: evt.timestamp }, ...prev];
            });
          }
          return;
        case 'turn_started':
          if (evt.turnId) setActiveTurnId(evt.turnId);
          return;
        case 'turn_completed':
          setActiveTurnId('');
          setMessages((prev) =>
            prev.map((m) => (m.status === 'streaming' ? { ...m, status: 'completed' } : m))
          );
          return;
        case 'turn_failed':
          setActiveTurnId('');
          setMessages((prev) =>
            prev.map((m) => (m.status === 'streaming' ? { ...m, status: 'failed' } : m))
          );
          appendNotice(evt.error || 'Codex turn failed.', 'error');
          return;
        case 'agent_delta': {
          const itemId = evt.itemId || 'agent_live';
          const delta = evt.delta || '';
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === itemId && m.role === 'assistant');
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = { ...copy[idx], text: copy[idx].text + delta, status: 'streaming' };
              return copy;
            }
            return [
              ...prev,
              {
                id: itemId,
                role: 'assistant',
                kind: 'message',
                text: delta,
                status: 'streaming',
                timestamp: evt.timestamp,
              },
            ];
          });
          return;
        }
        case 'reasoning_delta': {
          const itemId = `reason_${evt.itemId || 'live'}`;
          const delta = evt.delta || '';
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === itemId);
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = { ...copy[idx], text: copy[idx].text + delta, status: 'streaming' };
              return copy;
            }
            return [
              ...prev,
              {
                id: itemId,
                role: 'assistant',
                kind: 'reasoning',
                text: delta,
                status: 'streaming',
                timestamp: evt.timestamp,
              },
            ];
          });
          return;
        }
        case 'command_started':
        case 'command_completed':
          if (evt.command) {
            const cmd = evt.command;
            setCommands((prev) => {
              const idx = prev.findIndex((c) => c.id === cmd.id);
              if (idx >= 0) {
                const copy = [...prev];
                copy[idx] = { ...copy[idx], ...cmd, output: cmd.output || copy[idx].output };
                return copy;
              }
              return [cmd, ...prev];
            });
          }
          return;
        case 'command_output':
          if (evt.itemId && evt.delta) {
            setCommands((prev) =>
              prev.map((c) => (c.id === evt.itemId ? { ...c, output: c.output + evt.delta } : c))
            );
          }
          return;
        case 'file_change':
          if (evt.changes?.length) {
            setChangedFiles((prev) => {
              const map = new Map<string, CodexChangedFile>();
              for (const f of prev) map.set(f.path, f);
              for (const f of evt.changes!) map.set(f.path, f);
              return Array.from(map.values());
            });
            setRightTab('changes');
          }
          return;
        case 'web_search':
          if (evt.webSearch) {
            const ws = evt.webSearch;
            setWebSearches((prev) => {
              const idx = prev.findIndex((x) => x.id === ws.id);
              if (idx >= 0) {
                const copy = [...prev];
                copy[idx] = ws;
                return copy;
              }
              return [ws, ...prev].slice(0, 30);
            });
          }
          return;
        case 'subagent_update':
          if (evt.subagent) {
            const sub = evt.subagent;
            setSubagents((prev) => {
              const idx = prev.findIndex((x) => x.id === sub.id);
              if (idx >= 0) {
                const copy = [...prev];
                copy[idx] = sub;
                return copy;
              }
              return [sub, ...prev].slice(0, 30);
            });
          }
          return;
        case 'approval_requested':
          if (evt.approval) {
            setApprovals((prev) => {
              if (prev.some((a) => a.requestId === evt.approval!.requestId)) return prev;
              return [...prev, evt.approval!];
            });
            onToast('Codex is waiting for your approval before continuing.', 'info');
          }
          return;
        case 'approval_resolved':
          if (evt.approval?.requestId) {
            setApprovals((prev) => prev.filter((a) => a.requestId !== evt.approval!.requestId));
          }
          return;
        case 'protocol_error':
          if (evt.error) appendNotice(evt.error, 'error');
          return;
        default:
          return;
      }
    },
    [appendNotice, onToast, selectedCwd, selectedModel]
  );

  // Probe status and subscribe to authenticated SSE events when bridge is connected.
  useEffect(() => {
    let cancelled = false;
    codexGetStatus(bridge).then((st) => {
      if (!cancelled) {
        setStatus(st);
        if (st.activeThreadId && !activeThreadId) setActiveThreadId(st.activeThreadId);
        if (st.appServerRunning && st.connectionState === 'connected') {
          void refreshRuntimeMetadata(false);
        }
      }
    });
    if (!bridge.connected || !bridge.url || !bridge.token) {
      return () => {
        cancelled = true;
      };
    }
    const unsub = subscribeCodexEvents(bridge, handleCodexEvent, (err) => {
      if (!cancelled) {
        appendNotice(err, 'error');
      }
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [bridge, handleCodexEvent]);

  const handleConnect = async () => {
    if (!bridge.connected) {
      onOpenSettings();
      return;
    }
    setBusy(true);
    try {
      const { status: next, pendingApprovals } = await codexStart(bridge, selectedCwd || undefined);
      setStatus(next);
      if (pendingApprovals?.length) setApprovals(pendingApprovals);
      if (next.connectionState === 'connected') {
        await refreshRuntimeMetadata(false);
        onToast('Connected to local Codex App Server.', 'success');
      } else if (next.connectionState === 'auth_required') {
        onToast('Codex requires sign-in via `codex login` in your local terminal.', 'info');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start Codex App Server.';
      setStatus((prev) => ({ ...prev, connectionState: 'error', lastError: msg }));
      appendNotice(msg, 'error');
      onToast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      await codexStop(bridge);
      setStatus((prev) => ({ ...prev, appServerRunning: false, connectionState: 'disconnected' }));
      setActiveTurnId('');
      setApprovals([]);
      onToast('Codex App Server stopped.', 'info');
    } finally {
      setBusy(false);
    }
  };

  const handleReconnect = async () => {
    setBusy(true);
    try {
      const { status: next } = await codexReconnect(bridge);
      setStatus(next);
      if (next.connectionState === 'connected') {
        await refreshRuntimeMetadata(false);
        onToast('Reconnected to Codex App Server. Saved thread IDs preserved.', 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Reconnect failed.';
      appendNotice(msg, 'error');
      onToast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckAuth = async () => {
    try {
      const acct = await codexReadAccount(bridge);
      setStatus((prev) => ({
        ...prev,
        account: acct,
        connectionState: acct.status === 'authenticated' ? 'connected' : 'auth_required',
      }));
      if (acct.status === 'authenticated') {
        setLoginInfo(null);
        await refreshRuntimeMetadata(false);
        onToast('Codex authentication verified.', 'success');
      } else {
        onToast('Codex is not signed in yet. Run `codex login` locally.', 'info');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not check account status.', 'error');
    }
  };

  const handleStartLogin = async () => {
    try {
      const info = await codexStartLogin(bridge);
      setLoginInfo({ authUrl: info.authUrl, message: info.message });
    } catch (err) {
      setLoginInfo({
        message: 'Run `codex login` directly in your local terminal (never enter passwords or tokens in chat).',
      });
      onToast(err instanceof Error ? err.message : 'Unable to start browser sign-in flow.', 'error');
    }
  };

  const handleNewThread = async () => {
    if (status.account.status !== 'authenticated') {
      onToast('Verify Codex authentication before starting a coding conversation.', 'error');
      return;
    }
    if (!selectedCwd) {
      onToast('Select an approved workspace folder first.', 'error');
      return;
    }
    if (security.sandboxMode === 'danger-full-access' && !security.confirmFullAccess) {
      onToast('Explicitly confirm danger-full-access before starting an unrestricted thread.', 'error');
      return;
    }
    setBusy(true);
    try {
      const thread = await codexStartThread(bridge, {
        cwd: selectedCwd,
        model: selectedModel || undefined,
        security,
      });
      setActiveThreadId(thread.id);
      setMessages([]);
      setCommands([]);
      setChangedFiles([]);
      setSubagents([]);
      setWebSearches([]);
      setAttachments([]);
      setHistoryCursor(null);
      setHistoryHasMore(false);
      setHistoryLoadingMore(false);
      setHistoryLoadedTurns(0);
      setHistoryInterruptedTurnIds([]);
      setHistoryNotice(null);
      usedCursorsRef.current = new Set();
      loadedItemIdsRef.current = new Set();
      historyMetaRef.current = undefined;
      setThreads((prev) => [thread, ...prev.filter((t) => t.id !== thread.id)].slice(0, 50));
      onToast(`Started Codex thread ${thread.id.slice(0, 8)}.`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create Codex thread.';
      appendNotice(msg, 'error');
      onToast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  const splitRestoredItems = useCallback((items: CodexRestoredItem[]) => {
    const restoredMessages: CodexMessageItem[] = [];
    const restoredCommands: CodexCommandExecution[] = [];
    const restoredFiles: CodexChangedFile[] = [];
    const restoredWeb: CodexWebSearchEvent[] = [];
    const restoredSubs: CodexSubagentRecord[] = [];
    const seenMsg = new Set<string>();
    for (const it of items) {
      if (it.kind === 'command' && it.command) {
        restoredCommands.push(it.command);
      } else if (it.kind === 'file_change' && it.changes) {
        restoredFiles.push(...it.changes);
      } else if (it.kind === 'web_search' && it.webSearch) {
        restoredWeb.push(it.webSearch);
      } else if (it.kind === 'subagent' && it.subagent) {
        restoredSubs.push(it.subagent);
      } else if (!seenMsg.has(it.id)) {
        seenMsg.add(it.id);
        restoredMessages.push({
          id: it.id,
          role: it.role,
          kind: it.kind,
          text: it.text,
          status: it.status,
          ...(it.timestamp !== undefined ? { timestamp: it.timestamp } : {}),
        });
      }
    }
    return { restoredMessages, restoredCommands, restoredFiles, restoredWeb, restoredSubs };
  }, []);

  const handleResumeThread = async (threadId: string) => {
    setBusy(true);
    setAttachments([]);
    setHistoryCursor(null);
    setHistoryHasMore(false);
    setHistoryLoadingMore(false);
    setHistoryLoadedTurns(0);
    setHistoryInterruptedTurnIds([]);
    setHistoryNotice(null);
    usedCursorsRef.current = new Set();
    loadedItemIdsRef.current = new Set();
    historyMetaRef.current = undefined;
    try {
      const resumed = await codexResumeThread(bridge, threadId);
      setActiveThreadId(resumed.id);
      if (resumed.cwd) setSelectedCwd(resumed.cwd);
      try {
        const metadata = await codexReadThreadMetadata(bridge, resumed.id);
        historyMetaRef.current = metadata;
        const snapshot = await codexListThreadTurns(bridge, {
          threadId: resumed.id,
          limit: 20,
          sortDirection: 'desc',
          itemsView: 'full',
          usedCursors: usedCursorsRef.current,
          metadata,
        });
        setHistoryPaginationSupported(true);
        for (const it of snapshot.items) loadedItemIdsRef.current.add(it.id);
        const split = splitRestoredItems(snapshot.items);
        setMessages(split.restoredMessages);
        setCommands(split.restoredCommands);
        setChangedFiles(split.restoredFiles);
        setWebSearches(split.restoredWeb);
        setSubagents(split.restoredSubs);
        setHistoryCursor(snapshot.nextCursor ?? null);
        setHistoryHasMore(Boolean(snapshot.hasMore && snapshot.nextCursor));
        setHistoryLoadedTurns(snapshot.loadedTurnCount ?? 0);
        setHistoryInterruptedTurnIds(snapshot.interruptedTurnIds);
        onToast(`Resumed and restored ${snapshot.items.length} item(s) via paginated history.`, 'success');
      } catch (err) {
        setHistoryPaginationSupported(false);
        setHistoryCursor(null);
        setHistoryHasMore(false);
        const reason = err instanceof Error ? err.message : 'History pagination unavailable.';
        setHistoryNotice(
          `History pagination (thread/turns/list) is unavailable on this CLI version; deprecated full-history loading is disabled. (${reason})`
        );
        setMessages([]);
        setCommands([]);
        setChangedFiles([]);
        setWebSearches([]);
        setSubagents([]);
        onToast('Resumed Codex conversation (paginated history unavailable).', 'info');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to resume thread.';
      appendNotice(msg, 'error');
      onToast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadOlderHistory = async () => {
    if (!activeThreadId || !historyCursor || historyLoadingMore) return;
    setHistoryLoadingMore(true);
    setHistoryNotice(null);
    try {
      const snapshot = await codexListThreadTurns(bridge, {
        threadId: activeThreadId,
        cursor: historyCursor,
        limit: 20,
        sortDirection: 'desc',
        itemsView: 'full',
        existingIds: loadedItemIdsRef.current,
        usedCursors: usedCursorsRef.current,
        metadata: historyMetaRef.current,
      });
      setHistoryPaginationSupported(true);
      for (const it of snapshot.items) loadedItemIdsRef.current.add(it.id);
      const older = splitRestoredItems(snapshot.items);
      if (older.restoredMessages.length > 0) {
        setMessages((prev) => {
          const existing = new Set(prev.map((m) => m.id));
          return [...older.restoredMessages.filter((m) => !existing.has(m.id)), ...prev];
        });
      }
      if (older.restoredCommands.length > 0) {
        setCommands((prev) => {
          const existing = new Set(prev.map((c) => c.id));
          return [...older.restoredCommands.filter((c) => !existing.has(c.id)), ...prev];
        });
      }
      if (older.restoredFiles.length > 0) {
        setChangedFiles((prev) => {
          const existing = new Set(prev.map((f) => f.path));
          return [...older.restoredFiles.filter((f) => !existing.has(f.path)), ...prev];
        });
      }
      if (older.restoredWeb.length > 0) {
        setWebSearches((prev) => {
          const existing = new Set(prev.map((w) => w.id));
          return [...older.restoredWeb.filter((w) => !existing.has(w.id)), ...prev];
        });
      }
      if (older.restoredSubs.length > 0) {
        setSubagents((prev) => {
          const existing = new Set(prev.map((s) => s.id));
          return [...older.restoredSubs.filter((s) => !existing.has(s.id)), ...prev];
        });
      }
      if (snapshot.interruptedTurnIds.length > 0) {
        setHistoryInterruptedTurnIds((prev) =>
          Array.from(new Set([...prev, ...snapshot.interruptedTurnIds]))
        );
      }
      setHistoryLoadedTurns((prev) => prev + (snapshot.loadedTurnCount ?? 0));
      setHistoryCursor(snapshot.nextCursor ?? null);
      setHistoryHasMore(Boolean(snapshot.hasMore && snapshot.nextCursor));
      onToast(`Loaded ${snapshot.items.length} older history item(s).`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load older history.';
      setHistoryNotice(msg);
      onToast(msg, 'error');
    } finally {
      setHistoryLoadingMore(false);
    }
  };

  const handleImagePick = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (!imageInputSupported) {
      onToast('The selected model does not report image input support.', 'error');
      return;
    }
    const remaining = MAX_IMAGES_PER_TURN - attachments.length;
    if (remaining <= 0) {
      onToast(`At most ${MAX_IMAGES_PER_TURN} images may be attached per turn.`, 'error');
      return;
    }
    const next: CodexImageAttachment[] = [];
    for (const file of Array.from(files).slice(0, remaining)) {
      if (!ALLOWED_IMAGE_MIME_SET.has(file.type)) {
        onToast(`Skipped "${file.name}": only PNG, JPEG, WebP, and GIF images are allowed.`, 'error');
        continue;
      }
      if (file.size > MAX_IMAGE_SIZE_BYTES) {
        onToast(`Skipped "${file.name}": exceeds 5 MB limit.`, 'error');
        continue;
      }
      const dataUrl = await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
      });
      if (dataUrl) {
        next.push({
          id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name: file.name,
          mimeType: file.type as CodexAllowedImageMime,
          sizeBytes: file.size,
          dataUrl,
        });
      }
    }
    if (next.length > 0) {
      setAttachments((prev) => [...prev, ...next].slice(0, MAX_IMAGES_PER_TURN));
    }
  };

  const handleSendPrompt = async () => {
    const prompt = promptInput.trim();
    const pendingImages = [...attachments];
    if ((!prompt && pendingImages.length === 0) || !status.appServerRunning || status.account.status !== 'authenticated') {
      if (status.appServerRunning && status.account.status !== 'authenticated') {
        onToast('Sign in to Codex (`codex login`) and verify authentication before running prompts.', 'error');
      }
      return;
    }
    if (security.sandboxMode === 'danger-full-access' && !security.confirmFullAccess) {
      onToast('Confirm danger-full-access explicitly or switch to read-only / workspace-write.', 'error');
      return;
    }
    setPromptInput('');
    setAttachments([]);
    setBusy(true);
    try {
      let threadId = activeThreadId;
      if (!threadId) {
        const created = await codexStartThread(bridge, {
          cwd: selectedCwd,
          model: selectedModel || undefined,
          security,
        });
        threadId = created.id;
        setActiveThreadId(threadId);
        setThreads((prev) => [created, ...prev.filter((t) => t.id !== created.id)].slice(0, 50));
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `usr_${Date.now()}`,
          role: 'user',
          kind: 'message',
          text: pendingImages.length > 0
            ? `${prompt}${prompt ? '\n' : ''}[${pendingImages.length} image attachment(s)]`
            : prompt,
          status: 'completed',
          timestamp: Date.now(),
        },
      ]);
      const turn = await codexStartTurn(bridge, {
        threadId,
        prompt,
        cwd: selectedCwd,
        model: selectedModel || undefined,
        effort: selectedEffort || undefined,
        images: pendingImages.length > 0 ? pendingImages : undefined,
        security,
      });
      if (turn.turnId) setActiveTurnId(turn.turnId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Codex turn failed to start.';
      appendNotice(msg, 'error');
      onToast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleInterrupt = async () => {
    if (!activeThreadId || !activeTurnId) return;
    try {
      await codexInterruptTurn(bridge, activeThreadId, activeTurnId);
      setActiveTurnId('');
      appendNotice('Requested Codex turn interruption.', 'notice');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not interrupt turn.', 'error');
    }
  };

  const handleApproval = async (requestId: string, decision: CodexApprovalDecision) => {
    try {
      await codexRespondApproval(bridge, requestId, decision);
      setApprovals((prev) => prev.filter((a) => a.requestId !== requestId));
      onToast(`Sent approval decision: ${decision}.`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to send approval decision.', 'error');
    }
  };

  const handleReview = async () => {
    if (!activeThreadId) {
      onToast('Start or resume a thread before running a code review.', 'info');
      return;
    }
    try {
      const res = await codexStartReview(bridge, {
        threadId: activeThreadId,
        target: 'uncommittedChanges',
      });
      if (res.turnId) setActiveTurnId(res.turnId);
      appendNotice('Started Codex code review on uncommitted workspace changes.', 'review');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Code review unavailable on this runtime.', 'error');
    }
  };

  const handleReloadMcp = async () => {
    try {
      await codexReloadMcp(bridge);
      const list = await codexFetchMcpServers(bridge);
      setCodexMcpServers(list);
      onToast('Reloaded Codex MCP configuration.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to reload MCP servers.', 'error');
    }
  };

  const activeModelObj = models.find((m) => (m.model || m.id) === selectedModel);
  const supportedEfforts = activeModelObj?.supportedReasoningEfforts || [];
  const imageInputSupported = modelSupportsImage(activeModelObj);
  const effectiveWebSearchMode = webSearchModeOverride ?? discovery?.webSearchConfig.mode ?? 'unknown';

  useEffect(() => {
    if (attachments.length > 0 && !imageInputSupported) {
      setAttachments([]);
      onToast('Cleared attached image(s) because the selected model does not explicitly support image inputs.', 'info');
    }
  }, [attachments.length, imageInputSupported, selectedModel, onToast]);
  const dynamicCapabilities = useMemo(
    () =>
      createDynamicCodexCapabilities({
        status,
        activeModel: activeModelObj,
        webSearchMode: effectiveWebSearchMode,
        hasModels: models.length > 0,
        hasSkills: skills.length > 0,
        hasMcp: codexMcpServers.length > 0,
        threadReadSupported: historyPaginationSupported,
        historyPaginationSupported,
        pluginListSupported,
        subagentEventSeen: subagents.length > 0,
        customAgentCount: discovery?.customAgents.length || 0,
        pluginCount: (discovery?.plugins.length || 0) + runtimePlugins.length,
      }),
    [
      status,
      activeModelObj,
      effectiveWebSearchMode,
      models.length,
      skills.length,
      codexMcpServers.length,
      historyPaginationSupported,
      pluginListSupported,
      subagents.length,
      discovery,
      runtimePlugins.length,
    ]
  );
  const allPluginBundledSkills = useMemo(
    () => (discovery?.plugins || []).flatMap((p) => p.bundledSkills.map((s) => ({ ...s, plugin: p.name }))),
    [discovery]
  );
  const allPluginBundledMcp = useMemo(
    () => (discovery?.plugins || []).flatMap((p) => p.bundledMcpServers.map((s) => ({ ...s, plugin: p.name }))),
    [discovery]
  );

  const isAuthenticated = status.account.status === 'authenticated';
  const isReadyForTasks =
    status.appServerRunning && status.connectionState === 'connected' && isAuthenticated;
  const badge = CONNECTION_BADGE[status.connectionState] || CONNECTION_BADGE.disconnected;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#09090b] text-zinc-100">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0d0e13] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <Cpu className="h-4 w-4 text-emerald-400" />
            <span className="text-xs font-semibold tracking-tight text-zinc-100">OpenAI Codex</span>
          </div>
          <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}>
            {status.connectionState === 'starting' && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
            {badge.label}
          </span>
          {status.codexVersion && (
            <span className="rounded border border-white/[0.08] bg-black/30 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
              v{status.codexVersion}
            </span>
          )}
          <span
            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
              security.sandboxMode === 'read-only'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                : security.sandboxMode === 'workspace-write'
                ? 'border-sky-500/35 bg-sky-500/10 text-sky-200'
                : 'border-red-500/45 bg-red-500/15 text-red-200'
            }`}
          >
            {security.sandboxMode === 'danger-full-access' ? (
              <ShieldAlert className="h-2.5 w-2.5" />
            ) : (
              <ShieldCheck className="h-2.5 w-2.5" />
            )}
            {security.sandboxMode} · {security.approvalPolicy}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {approvedRoots.length > 0 && (
            <select
              value={selectedCwd}
              onChange={(e) => setSelectedCwd(e.target.value)}
              className="max-w-[240px] rounded border border-white/[0.1] bg-[#16181f] px-2 py-1 text-[11px] text-zinc-200"
              aria-label="Codex workspace root"
            >
              {approvedRoots.map((root) => (
                <option key={root} value={root}>
                  {root}
                </option>
              ))}
            </select>
          )}
          {!status.appServerRunning ? (
            <button
              type="button"
              onClick={handleConnect}
              disabled={busy}
              className="inline-flex items-center gap-1 rounded bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
            >
              <Play className="h-3 w-3" />
              {bridge.connected ? 'Connect Codex' : 'Bridge Settings'}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={handleReconnect}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#16181f] px-2 py-1 text-[11px] text-zinc-200 hover:border-white/[0.2] disabled:opacity-50"
              >
                <RefreshCw className="h-3 w-3" />
                Reconnect
              </button>
              <button
                type="button"
                onClick={handleDisconnect}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded border border-red-500/35 bg-red-500/10 px-2 py-1 text-[11px] text-red-200 hover:bg-red-500/20 disabled:opacity-50"
              >
                Stop
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setShowInspector((v) => !v)}
            className="rounded border border-white/[0.1] bg-[#16181f] px-2 py-1 text-[11px] text-zinc-300 hover:text-zinc-100"
          >
            {showInspector ? 'Hide Panel' : 'Inspector'}
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar: Threads & Security Controls */}
        <aside className="hidden w-64 shrink-0 flex-col border-r border-white/[0.08] bg-[#0b0c10] md:flex">
          <div className="border-b border-white/[0.08] p-2.5">
            <button
              type="button"
              onClick={handleNewThread}
              disabled={!isReadyForTasks || busy}
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              New Codex Conversation
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-1">
            <div className="px-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Conversations ({threads.length})
            </div>
            {threads.length === 0 ? (
              <p className="px-1.5 text-[11px] text-zinc-500">
                No saved Codex threads yet. Connect and start a conversation.
              </p>
            ) : (
              threads.map((t) => {
                const isActive = t.id === activeThreadId;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => handleResumeThread(t.id)}
                    className={`w-full rounded-md border px-2 py-1.5 text-left text-[11px] transition ${
                      isActive
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
                        : 'border-transparent bg-transparent text-zinc-300 hover:border-white/[0.08] hover:bg-[#14151c]'
                    }`}
                  >
                    <div className="truncate font-medium">
                      {t.title || t.preview || `Thread ${t.id.slice(0, 8)}`}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between text-[9.5px] text-zinc-500 font-mono">
                      <span>{t.id.slice(0, 10)}</span>
                      {t.model && <span className="truncate max-w-[100px]">{t.model}</span>}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Security & Sandbox Controls */}
          <div className="border-t border-white/[0.08] bg-[#0e0f15] p-2.5 space-y-2 text-[11px]">
            <div className="flex items-center gap-1.5 font-semibold text-zinc-200">
              <Shield className="h-3.5 w-3.5 text-emerald-400" />
              <span>Sandbox & Approvals</span>
            </div>

            <label className="block space-y-1">
              <span className="text-[10px] text-zinc-400">Sandbox mode</span>
              <select
                value={security.sandboxMode}
                onChange={(e) => {
                  const nextMode = e.target.value as CodexSandboxMode;
                  setSecurity((prev) => ({
                    ...prev,
                    sandboxMode: nextMode,
                    confirmFullAccess: nextMode === 'danger-full-access' ? false : false,
                  }));
                }}
                className="w-full rounded border border-white/[0.1] bg-[#16181f] px-2 py-1 text-[11px] text-zinc-200"
              >
                <option value="read-only">read-only (default)</option>
                <option value="workspace-write">workspace-write</option>
                <option value="danger-full-access">danger-full-access</option>
              </select>
            </label>
            <p className="text-[10px] leading-snug text-zinc-500">
              {SANDBOX_DESCRIPTIONS[security.sandboxMode]}
            </p>

            {security.sandboxMode === 'danger-full-access' && (
              <label className="flex items-start gap-1.5 rounded border border-red-500/40 bg-red-500/10 p-1.5 text-[10px] text-red-200">
                <input
                  type="checkbox"
                  checked={Boolean(security.confirmFullAccess)}
                  onChange={(e) =>
                    setSecurity((prev) => ({ ...prev, confirmFullAccess: e.target.checked }))
                  }
                  className="mt-0.5"
                />
                <span>I understand this bypasses sandbox protections.</span>
              </label>
            )}

            <label className="block space-y-1">
              <span className="text-[10px] text-zinc-400">Approval policy</span>
              <select
                value={security.approvalPolicy}
                onChange={(e) =>
                  setSecurity((prev) => ({
                    ...prev,
                    approvalPolicy: e.target.value as CodexSecurityPolicy['approvalPolicy'],
                  }))
                }
                className="w-full rounded border border-white/[0.1] bg-[#16181f] px-2 py-1 text-[11px] text-zinc-200"
              >
                <option value="on-request">on-request (default)</option>
                <option value="never">never (no interactive prompts)</option>
              </select>
            </label>
            {security.approvalPolicy === 'never' && (
              <p className="rounded border border-amber-500/35 bg-amber-500/10 p-1.5 text-[10px] leading-snug text-amber-200">
                Disables interactive approval prompts. Commands stay bounded only by the selected sandbox mode.
              </p>
            )}

            <label className="flex items-center justify-between gap-2 text-[10px] text-zinc-400">
              <span>Network access in sandbox</span>
              <input
                type="checkbox"
                checked={security.networkAccess}
                onChange={(e) =>
                  setSecurity((prev) => ({ ...prev, networkAccess: e.target.checked }))
                }
              />
            </label>
          </div>
        </aside>

        {/* Center Conversation & Activity Feed */}
        <main className="flex min-w-0 flex-1 flex-col">
          {/* Pending Approvals */}
          {approvals.length > 0 && (
            <div className="space-y-2 border-b border-amber-500/35 bg-amber-500/10 p-3">
              {approvals.map((appr) => (
                <div
                  key={appr.requestId}
                  className="rounded-md border border-amber-400/40 bg-[#14110b] p-2.5 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-semibold text-amber-200">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                      {appr.kind === 'commandExecution'
                        ? 'Command Approval Required'
                        : 'File Change Approval Required'}
                    </span>
                    <span className="font-mono text-[9.5px] text-amber-300/80">{appr.requestId}</span>
                  </div>
                  {appr.command && (
                    <pre className="mt-1.5 overflow-x-auto rounded bg-black/40 px-2 py-1 font-mono text-[10.5px] text-zinc-100">
                      {appr.command}
                    </pre>
                  )}
                  {appr.changes && appr.changes.length > 0 && (
                    <ul className="mt-1.5 space-y-0.5 text-[10px] font-mono text-zinc-300">
                      {appr.changes.map((c) => (
                        <li key={c.path}>
                          {c.kind ? `[${c.kind}] ` : ''}
                          {c.path}
                        </li>
                      ))}
                    </ul>
                  )}
                  {appr.reason && <p className="mt-1 text-[10px] text-zinc-400">{appr.reason}</p>}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleApproval(appr.requestId, 'accept')}
                      className="inline-flex items-center gap-1 rounded bg-emerald-500 px-2 py-1 text-[10.5px] font-semibold text-zinc-950 hover:bg-emerald-400"
                    >
                      <Check className="h-3 w-3" />
                      Approve once
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApproval(appr.requestId, 'acceptForSession')}
                      className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10.5px] text-emerald-200 hover:bg-emerald-500/25"
                    >
                      Approve for session
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApproval(appr.requestId, 'decline')}
                      className="rounded border border-red-500/40 bg-red-500/15 px-2 py-1 text-[10.5px] text-red-200 hover:bg-red-500/25"
                    >
                      Decline
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApproval(appr.requestId, 'cancel')}
                      className="rounded border border-white/[0.1] bg-zinc-800 px-2 py-1 text-[10.5px] text-zinc-300 hover:bg-zinc-700"
                    >
                      Cancel turn
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Setup / Auth Onboarding or Active Conversation Stream */}
          <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-3">
            {(!bridge.connected ||
              status.connectionState === 'bridge_required' ||
              status.connectionState === 'cli_missing' ||
              status.connectionState === 'auth_required') && (
              <div className="rounded-lg border border-white/[0.1] bg-[#111218] p-4 space-y-3 text-xs">
                <div className="flex items-start gap-2">
                  <Terminal className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <div className="space-y-1">
                    <h2 className="text-sm font-semibold text-zinc-100">
                      {!bridge.connected || status.connectionState === 'bridge_required'
                        ? 'Connect Local Companion Bridge (v3.8.0+)'
                        : status.connectionState === 'cli_missing'
                        ? 'Install OpenAI Codex CLI Locally'
                        : 'Sign in to Your Codex Account'}
                    </h2>
                    <p className="text-[11px] leading-relaxed text-zinc-400">
                      TriCode Studio runs the official <code className="text-zinc-200">codex app-server --listen stdio://</code>{' '}
                      process strictly on your local computer through the authenticated Companion Bridge — never inside the browser or hosted server.
                    </p>
                  </div>
                </div>

                {(!bridge.connected || status.connectionState === 'bridge_required') && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="rounded bg-emerald-500 px-3 py-1.5 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400"
                    >
                      Open Settings → Companion Bridge
                    </button>
                    <span className="text-[10.5px] text-zinc-500">
                      Download the updated v3.8.0 bridge script and connect using your pairing token.
                    </span>
                  </div>
                )}

                {status.connectionState === 'cli_missing' && (
                  <div className="space-y-2 text-[11px] text-zinc-300">
                    <p>Install the official Codex CLI locally, then click <strong>Connect Codex</strong>:</p>
                    <pre className="rounded bg-black/50 px-3 py-2 font-mono text-[10.5px] text-emerald-300">
                      npm install -g @openai/codex
                    </pre>
                    {status.lastError && <p className="text-red-300">{status.lastError}</p>}
                  </div>
                )}

                {status.connectionState === 'auth_required' && (
                  <div className="space-y-2 text-[11px] text-zinc-300">
                    <p>
                      Never paste your password or API token into chat. Authenticate locally with the official Codex CLI:
                    </p>
                    <pre className="rounded bg-black/50 px-3 py-2 font-mono text-[10.5px] text-emerald-300">
                      codex login
                    </pre>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleStartLogin}
                        className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] text-emerald-200 hover:bg-emerald-500/25"
                      >
                        Start Official Sign-In Flow
                      </button>
                      <button
                        type="button"
                        onClick={handleCheckAuth}
                        className="rounded border border-white/[0.1] bg-[#16181f] px-2.5 py-1 text-[11px] text-zinc-200 hover:border-white/[0.2]"
                      >
                        Re-check Auth Status
                      </button>
                    </div>
                    {loginInfo && (
                      <div className="rounded border border-sky-500/30 bg-sky-500/10 p-2 text-[10.5px] text-sky-200">
                        <p>{loginInfo.message}</p>
                        {loginInfo.authUrl && (
                          <a
                            href={loginInfo.authUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="mt-1 inline-block underline text-sky-300"
                          >
                            Open official OpenAI sign-in page
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {activeThreadId && (historyPaginationSupported !== null || historyNotice || historyInterruptedTurnIds.length > 0) && (
              <div className="rounded-lg border border-white/[0.08] bg-[#101116] px-3 py-2 text-[10.5px] space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-zinc-400">
                    {historyPaginationSupported === true
                      ? historyHasMore && historyCursor
                        ? `Partial history: showing ${historyLoadedTurns} recent turn(s) — older history available.`
                        : `All ${historyLoadedTurns} turn(s) loaded.`
                      : historyPaginationSupported === false
                      ? 'Paginated history unavailable (deprecated full-history loading disabled).'
                      : 'History status pending.'}
                  </span>
                  {historyHasMore && historyCursor && (
                    <button
                      type="button"
                      disabled={historyLoadingMore}
                      onClick={handleLoadOlderHistory}
                      className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[10.5px] font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
                    >
                      {historyLoadingMore ? (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Loading older…
                        </>
                      ) : (
                        'Load older history'
                      )}
                    </button>
                  )}
                </div>
                {historyInterruptedTurnIds.length > 0 && (
                  <div className="text-[10px] text-amber-300">
                    Restored history includes {historyInterruptedTurnIds.length} interrupted turn(s) across loaded pages.
                  </div>
                )}
                {historyNotice && (
                  <div className="text-[10px] text-zinc-400">{historyNotice}</div>
                )}
              </div>
            )}

            {messages.map((m) => (
              <div
                key={m.id}
                className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${
                  m.role === 'user'
                    ? 'ml-auto max-w-[85%] border-emerald-500/30 bg-emerald-500/10 text-emerald-50'
                    : m.kind === 'reasoning'
                    ? 'border-white/[0.06] bg-[#101116] text-[11px] text-zinc-400 italic'
                    : m.kind === 'error'
                    ? 'border-red-500/35 bg-red-500/10 text-red-200'
                    : m.kind === 'notice' || m.kind === 'review'
                    ? 'border-sky-500/25 bg-sky-500/10 text-[11px] text-sky-200'
                    : 'max-w-[92%] border-white/[0.08] bg-[#14151c] text-zinc-100'
                }`}
              >
                <div className="mb-1 flex items-center justify-between text-[9.5px] uppercase tracking-wider text-zinc-500">
                  <span>{m.kind === 'reasoning' ? 'Reasoning' : m.role}</span>
                  {m.status === 'streaming' && (
                    <span className="inline-flex items-center gap-1 text-emerald-400">
                      <Loader2 className="h-2.5 w-2.5 animate-spin" /> streaming
                    </span>
                  )}
                </div>
                <div className="whitespace-pre-wrap break-words font-sans">{m.text}</div>
              </div>
            ))}

            {webSearches.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  Web Search Activity
                </div>
                {webSearches.slice(0, 6).map((ws) => (
                  <div key={ws.id} className="rounded-md border border-sky-500/25 bg-sky-500/5 p-2 text-[11px] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-sky-200">
                        <Globe className="h-3 w-3" />
                        {ws.query || 'Web search'}
                      </span>
                      <span className="font-mono text-[9.5px] text-sky-300">{ws.status}</span>
                    </div>
                    {ws.results.length > 0 && (
                      <ul className="space-y-0.5 pl-4 list-disc text-[10px]">
                        {ws.results.map((r, i) =>
                          isSafeHttpLink(r.url) ? (
                            <li key={`${ws.id}_${i}`}>
                              <a
                                href={r.url}
                                target="_blank"
                                rel="noreferrer noopener"
                                className="text-sky-300 hover:underline break-all"
                              >
                                {r.title || r.url}
                              </a>
                            </li>
                          ) : null
                        )}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            )}

            {subagents.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  Subagent Activity
                </div>
                {subagents.slice(0, 6).map((sub) => (
                  <div key={sub.id} className="rounded-md border border-violet-500/25 bg-violet-500/5 p-2 text-[11px] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-violet-200">
                        <Bot className="h-3 w-3" />
                        {sub.action}
                      </span>
                      <span className="font-mono text-[9.5px] text-violet-300">{sub.status}</span>
                    </div>
                    {sub.task && <p className="text-[10.5px] text-zinc-300">{sub.task}</p>}
                    {sub.receiverThreadIds.length > 0 && (
                      <div className="text-[9.5px] font-mono text-zinc-400">
                        {sub.parentThreadId ? `${sub.parentThreadId.slice(0, 8)} → ` : ''}
                        {sub.receiverThreadIds.map((id) => id.slice(0, 8)).join(', ')}
                      </div>
                    )}
                    {sub.result && <p className="text-[10px] text-zinc-400 whitespace-pre-wrap">{sub.result}</p>}
                  </div>
                ))}
              </div>
            )}

            {commands.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  Command Activity
                </div>
                {commands.slice(0, 8).map((cmd) => (
                  <div
                    key={cmd.id}
                    className="rounded-md border border-white/[0.08] bg-[#101116] p-2 text-[11px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <code className="font-mono text-zinc-200 truncate">{cmd.command}</code>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] ${
                          cmd.status === 'running'
                            ? 'bg-sky-500/15 text-sky-300'
                            : cmd.status === 'interrupted'
                            ? 'bg-amber-500/15 text-amber-300'
                            : cmd.status === 'unknown'
                            ? 'bg-zinc-500/15 text-zinc-300'
                            : cmd.status === 'failed' || cmd.status === 'declined'
                            ? 'bg-red-500/15 text-red-300'
                            : 'bg-emerald-500/15 text-emerald-300'
                        }`}
                      >
                        {cmd.status}
                        {typeof cmd.exitCode === 'number' ? ` (${cmd.exitCode})` : ''}
                      </span>
                    </div>
                    {cmd.output && (
                      <pre className="mt-1.5 max-h-40 overflow-auto rounded bg-black/45 p-2 font-mono text-[10px] text-zinc-300 whitespace-pre-wrap">
                        {cmd.output}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            )}
            <div ref={feedEndRef} />
          </div>

          {/* Composer */}
          <div className="border-t border-white/[0.08] bg-[#0d0e13] p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
              <label className="flex items-center gap-1 text-zinc-400">
                <span>Model:</span>
                <select
                  value={selectedModel}
                  onChange={(e) => {
                    setSelectedModel(e.target.value);
                    setSelectedEffort('');
                  }}
                  disabled={models.length === 0}
                  className="rounded border border-white/[0.1] bg-[#16181f] px-2 py-0.5 text-[10.5px] text-zinc-200 disabled:opacity-50"
                >
                  {models.length === 0 ? (
                    <option value="">Runtime default (connect to load models)</option>
                  ) : (
                    models.map((m) => (
                      <option key={m.id} value={m.model || m.id}>
                        {m.displayName || m.model || m.id}
                      </option>
                    ))
                  )}
                </select>
              </label>

              {supportedEfforts.length > 0 && (
                <label className="flex items-center gap-1 text-zinc-400">
                  <span>Reasoning:</span>
                  <select
                    value={selectedEffort}
                    onChange={(e) => setSelectedEffort(e.target.value)}
                    className="rounded border border-white/[0.1] bg-[#16181f] px-2 py-0.5 text-[10.5px] text-zinc-200"
                  >
                    <option value="">Default</option>
                    {supportedEfforts.map((eff) => (
                      <option key={String(eff.reasoningEffort)} value={String(eff.reasoningEffort)}>
                        {String(eff.reasoningEffort)}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <button
                type="button"
                onClick={handleReview}
                disabled={!isReadyForTasks || !activeThreadId || Boolean(activeTurnId)}
                className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#16181f] px-2 py-0.5 text-[10.5px] text-zinc-300 hover:border-white/[0.2] disabled:opacity-40"
              >
                <GitPullRequest className="h-3 w-3" />
                Review Changes
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="hidden"
                onChange={(e) => {
                  void handleImagePick(e.target.files);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={!isReadyForTasks || !imageInputSupported || attachments.length >= MAX_IMAGES_PER_TURN}
                title={
                  imageInputSupported
                    ? 'Attach PNG, JPEG, WebP, or GIF image (max 5 MB, in-memory only)'
                    : 'Selected model does not report image input support'
                }
                className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-[#16181f] px-2 py-0.5 text-[10.5px] text-zinc-300 hover:border-white/[0.2] disabled:opacity-40"
              >
                <ImagePlus className="h-3 w-3" />
                Attach Image{attachments.length > 0 ? ` (${attachments.length}/${MAX_IMAGES_PER_TURN})` : ''}
              </button>
            </div>

            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {attachments.map((img) => (
                  <div
                    key={img.id}
                    className="relative flex items-center gap-1.5 rounded border border-white/[0.1] bg-[#14151c] p-1 pr-5 text-[10px]"
                  >
                    <img
                      src={img.dataUrl}
                      alt={img.name}
                      className="h-8 w-8 rounded object-cover"
                    />
                    <span className="max-w-[120px] truncate text-zinc-300">{img.name}</span>
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== img.id))}
                      className="absolute right-1 top-1 text-zinc-500 hover:text-zinc-200"
                      aria-label={`Remove ${img.name}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-end gap-2">
              <textarea
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendPrompt();
                  }
                }}
                rows={2}
                placeholder={
                  isReadyForTasks
                    ? 'Ask Codex to explore, plan, edit, test, or debug in the selected workspace…'
                    : status.appServerRunning && !isAuthenticated
                    ? 'Authenticate Codex (`codex login`) to enable prompts and coding tasks…'
                    : 'Connect to your local Codex App Server to begin…'
                }
                disabled={!isReadyForTasks}
                className="min-h-[48px] flex-1 resize-y rounded-md border border-white/[0.1] bg-[#16181f] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500/50 focus:outline-none disabled:opacity-50"
              />
              {activeTurnId ? (
                <button
                  type="button"
                  onClick={handleInterrupt}
                  className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/20 px-3 py-2 text-xs font-semibold text-red-100 hover:bg-red-500/30"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSendPrompt}
                  disabled={!isReadyForTasks || (!promptInput.trim() && attachments.length === 0) || busy}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-3 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" />
                  Send
                </button>
              )}
            </div>
          </div>
        </main>

        {/* Right Inspector: Subagents, Skills, MCP, Plugins, Diff, Commands & Status */}
        {showInspector && (
          <aside className="hidden w-80 shrink-0 flex-col border-l border-white/[0.08] bg-[#0b0c10] lg:flex">
            <div className="flex flex-wrap items-center border-b border-white/[0.08] px-1">
              {(
                [
                  { id: 'subagents', label: 'Agents', Icon: Bot },
                  { id: 'skills', label: 'Skills', Icon: Sparkles },
                  { id: 'mcp', label: 'MCP', Icon: Plug },
                  { id: 'plugins', label: 'Plugins', Icon: Package },
                  { id: 'changes', label: `Diff (${changedFiles.length})`, Icon: FileDiff },
                  { id: 'commands', label: 'Cmds', Icon: Terminal },
                  { id: 'capabilities', label: 'Status', Icon: Wrench },
                ] as const
              ).map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setRightTab(id)}
                  className={`flex items-center justify-center gap-1 border-b-2 px-2 py-2 text-[10px] font-medium transition ${
                    rightTab === id
                      ? 'border-emerald-400 text-emerald-200'
                      : 'border-transparent text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  {label}
                </button>
              ))}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-2.5 text-[11px] space-y-2">
              {rightTab === 'subagents' && (
                <>
                  <div className="font-semibold text-zinc-200">Runtime Subagents ({subagents.length})</div>
                  {subagents.length === 0 ? (
                    <p className="text-[10.5px] text-zinc-500">
                      No <code className="text-zinc-300">collabAgentToolCall</code> events observed in this session yet. Subagents inherit parent sandbox and approval boundaries.
                    </p>
                  ) : (
                    subagents.map((s) => (
                      <div key={s.id} className="rounded border border-violet-500/25 bg-[#14151c] p-2 space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-medium text-violet-200">{s.action}</span>
                          <span className="rounded bg-black/40 px-1 font-mono text-[9.5px] text-violet-300">{s.status}</span>
                        </div>
                        {s.task && <p className="text-[10px] text-zinc-300">{s.task}</p>}
                        {s.receiverThreadIds.length > 0 && (
                          <div className="font-mono text-[9.5px] text-zinc-400">
                            {s.parentThreadId ? `${s.parentThreadId.slice(0, 8)} → ` : ''}
                            {s.receiverThreadIds.map((id) => id.slice(0, 8)).join(', ')}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                  <div className="border-t border-white/[0.06] pt-2 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-zinc-200">
                        Custom Agents ({discovery?.customAgents.length || 0})
                      </span>
                      <button
                        type="button"
                        onClick={() => refreshRuntimeMetadata(false)}
                        className="inline-flex items-center gap-1 rounded border border-white/[0.1] px-1.5 py-0.5 text-[10px] text-zinc-300"
                      >
                        <RefreshCw className="h-2.5 w-2.5" />
                        Scan
                      </button>
                    </div>
                    {(discovery?.customAgents || []).length === 0 ? (
                      <p className="text-[10px] text-zinc-500">
                        Place TOML files in <code className="text-zinc-300">~/.codex/agents/</code> or <code className="text-zinc-300">.codex/agents/</code>.
                      </p>
                    ) : (
                      (discovery?.customAgents || []).map((ag) => (
                        <div key={ag.path} className="rounded border border-white/[0.08] bg-[#14151c] p-2 space-y-0.5">
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-medium text-zinc-200">{ag.name}</span>
                            <span className="rounded bg-black/40 px-1 text-[9px] text-zinc-400">{ag.scope}</span>
                          </div>
                          {ag.description && <p className="text-[10px] text-zinc-400">{ag.description}</p>}
                          {!ag.valid && ag.error && <p className="text-[10px] text-red-300">{ag.error}</p>}
                        </div>
                      ))
                    )}
                    {discovery?.diagnostics && discovery.diagnostics.length > 0 && (
                      <div className="space-y-1 rounded border border-amber-500/30 bg-amber-500/10 p-2 text-[9.5px] text-amber-200">
                        <div className="font-semibold">Discovery Diagnostics</div>
                        {discovery.diagnostics.map((d, i) => (
                          <div key={i}>{d}</div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}

              {rightTab === 'skills' && (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-200">Codex Skills ({skills.length})</span>
                    <button
                      type="button"
                      onClick={() => refreshRuntimeMetadata(true)}
                      disabled={!status.appServerRunning}
                      className="inline-flex items-center gap-1 rounded border border-white/[0.1] px-1.5 py-0.5 text-[10px] text-zinc-300 hover:text-white disabled:opacity-40"
                    >
                      <RefreshCw className="h-2.5 w-2.5" />
                      Reload
                    </button>
                  </div>
                  <div className="flex gap-1">
                    <input
                      type="text"
                      value={extraSkillRoot}
                      onChange={(e) => setExtraSkillRoot(e.target.value)}
                      placeholder="Extra skill directory (optional)"
                      className="min-w-0 flex-1 rounded border border-white/[0.1] bg-[#16181f] px-2 py-1 text-[10px] text-zinc-200"
                    />
                    <button
                      type="button"
                      onClick={() => refreshRuntimeMetadata(true)}
                      disabled={!status.appServerRunning}
                      className="rounded border border-white/[0.1] bg-[#16181f] px-2 py-1 text-[10px] text-zinc-200 disabled:opacity-40"
                      title="Apply extra skill directory"
                    >
                      <FolderOpen className="h-3 w-3" />
                    </button>
                  </div>
                  {skills.length === 0 ? (
                    <p className="text-[10.5px] text-zinc-500">
                      No Codex skills confirmed yet. Connect to query <code className="text-zinc-300">skills/list</code>.
                    </p>
                  ) : (
                    skills.map((sk) => (
                      <div key={`${sk.name}_${sk.path || ''}`} className="rounded border border-white/[0.08] bg-[#14151c] p-2">
                        <div className="font-medium text-zinc-200">{sk.name}</div>
                        {sk.description && <p className="mt-0.5 text-[10px] text-zinc-400">{sk.description}</p>}
                        {sk.path && <div className="mt-1 truncate font-mono text-[9.5px] text-zinc-500">{sk.path}</div>}
                      </div>
                    ))
                  )}
                  {allPluginBundledSkills.length > 0 && (
                    <div className="border-t border-white/[0.06] pt-2 space-y-1">
                      <div className="text-[10px] font-semibold text-zinc-400">
                        Plugin-Bundled Skills ({allPluginBundledSkills.length})
                      </div>
                      {allPluginBundledSkills.map((s) => (
                        <div key={s.path} className="rounded border border-white/[0.06] bg-[#121319] p-1.5 text-[10px]">
                          <span className="text-zinc-200">{s.name}</span>
                          <span className="ml-1.5 text-zinc-500">({s.plugin})</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {rightTab === 'mcp' && (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-200">Runtime MCP ({codexMcpServers.length})</span>
                    <button
                      type="button"
                      onClick={handleReloadMcp}
                      disabled={!status.appServerRunning}
                      className="inline-flex items-center gap-1 rounded border border-white/[0.1] px-1.5 py-0.5 text-[10px] text-zinc-300 hover:text-white disabled:opacity-40"
                    >
                      <RefreshCw className="h-2.5 w-2.5" />
                      Reload
                    </button>
                  </div>
                  {codexMcpServers.length === 0 ? (
                    <p className="text-[10.5px] text-zinc-500">
                      Connect to inspect live MCP servers configured in <code className="text-zinc-300">~/.codex/config.toml</code>.
                    </p>
                  ) : (
                    codexMcpServers.map((srv) => (
                      <div key={srv.name} className="rounded border border-white/[0.08] bg-[#14151c] p-2 space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-medium text-zinc-200">{srv.name}</span>
                          {srv.authStatus && (
                            <span className="rounded bg-black/40 px-1 font-mono text-[9.5px] text-zinc-400">
                              {srv.authStatus}
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-zinc-400">{srv.tools.length} tool(s)</div>
                        {srv.error && <div className="text-[10px] text-red-300">{srv.error}</div>}
                      </div>
                    ))
                  )}
                  {allPluginBundledMcp.length > 0 && (
                    <div className="border-t border-white/[0.06] pt-2 space-y-1">
                      <div className="text-[10px] font-semibold text-zinc-400">
                        Plugin-Bundled MCP Names ({allPluginBundledMcp.length})
                      </div>
                      <p className="text-[9.5px] text-zinc-500">Names only — credentials are never surfaced.</p>
                      {allPluginBundledMcp.map((s) => (
                        <div key={`${s.plugin}_${s.name}`} className="rounded border border-white/[0.06] bg-[#121319] p-1.5 text-[10px]">
                          <span className="text-zinc-200">{s.name}</span>
                          <span className="ml-1.5 text-zinc-500">({s.plugin})</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="border-t border-white/[0.06] pt-2">
                    <div className="text-[10px] font-semibold text-zinc-400">
                      TriCode MCP Registry ({mcpServers.length})
                    </div>
                    <p className="mt-0.5 text-[10px] text-zinc-500">
                      Configured in Extensions → MCP. Codex runtime servers are queried separately from your local Codex config.
                    </p>
                  </div>
                </>
              )}

              {rightTab === 'plugins' && (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-200">Codex Plugins</span>
                    <button
                      type="button"
                      onClick={() => refreshRuntimeMetadata(false)}
                      className="inline-flex items-center gap-1 rounded border border-white/[0.1] px-1.5 py-0.5 text-[10px] text-zinc-300"
                    >
                      <RefreshCw className="h-2.5 w-2.5" />
                      Scan Local
                    </button>
                  </div>
                  <div className="rounded border border-amber-500/25 bg-amber-500/5 p-2 space-y-1.5 text-[10px] text-zinc-400">
                    <p>
                      Experimental runtime <code className="text-zinc-200">plugin/list</code> is disabled in standard metadata refresh.
                      Status:{' '}
                      <span className={pluginListSupported === true ? 'text-emerald-300' : 'text-zinc-300'}>
                        {pluginListSupported === true
                          ? 'Responded (experimental)'
                          : pluginListSupported === false
                          ? 'Unavailable on this CLI version'
                          : 'Not probed'}
                      </span>
                    </p>
                    <button
                      type="button"
                      disabled={!bridge.connected || pluginProbeBusy}
                      onClick={handleProbeExperimentalPlugins}
                      className="inline-flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                    >
                      {pluginProbeBusy ? (
                        <>
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          Probing…
                        </>
                      ) : (
                        'Probe Experimental plugin/list'
                      )}
                    </button>
                    {pluginProbeNote && <div className="text-[9.5px] text-zinc-400">{pluginProbeNote}</div>}
                  </div>
                  {runtimePlugins.map((p) => (
                    <div key={`rt_${p.name}`} className="rounded border border-emerald-500/30 bg-[#14151c] p-2 space-y-0.5">
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-medium text-emerald-200">{p.name}</span>
                        <span className="text-[9px] text-emerald-300">runtime confirmed</span>
                      </div>
                      {p.description && <p className="text-[10px] text-zinc-400">{p.description}</p>}
                    </div>
                  ))}
                  {(discovery?.plugins || []).length === 0 && runtimePlugins.length === 0 ? (
                    <p className="text-[10.5px] text-zinc-500">
                      No local plugin manifests discovered. Local manifests are never marked installed or active without runtime confirmation.
                    </p>
                  ) : (
                    (discovery?.plugins || []).map((p) => (
                      <div key={p.manifestPath} className="rounded border border-white/[0.08] bg-[#14151c] p-2 space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-medium text-zinc-200">{p.name}</span>
                          <span className="rounded bg-black/40 px-1 text-[9px] text-zinc-400">
                            {p.valid ? 'local manifest (unconfirmed)' : 'invalid manifest'}
                          </span>
                        </div>
                        {p.description && <p className="text-[10px] text-zinc-400">{p.description}</p>}
                        <div className="text-[9.5px] text-zinc-500">
                          {p.bundledSkills.length} skill(s) · {p.bundledMcpServers.length} MCP server name(s)
                        </div>
                        {p.errors.map((err, idx) => (
                          <div key={idx} className="text-[10px] text-red-300">{err}</div>
                        ))}
                      </div>
                    ))
                  )}
                </>
              )}

              {rightTab === 'changes' && (
                <>
                  <div className="font-semibold text-zinc-200">Changed Files ({changedFiles.length})</div>
                  {changedFiles.length === 0 ? (
                    <p className="text-[10.5px] text-zinc-500">No file edits reported in this session yet.</p>
                  ) : (
                    changedFiles.map((f) => (
                      <details key={f.path} className="rounded border border-white/[0.08] bg-[#14151c] p-2">
                        <summary className="flex cursor-pointer items-center gap-1 font-mono text-[10px] text-zinc-200">
                          <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
                          <span className="truncate">{f.path}</span>
                          {f.kind && <span className="ml-auto text-[9px] text-amber-300">{f.kind}</span>}
                        </summary>
                        {f.diff && (
                          <pre className="mt-1.5 max-h-48 overflow-auto rounded bg-black/50 p-1.5 font-mono text-[9.5px] text-zinc-300 whitespace-pre">
                            {f.diff}
                          </pre>
                        )}
                      </details>
                    ))
                  )}
                </>
              )}

              {rightTab === 'commands' && (
                <>
                  <div className="font-semibold text-zinc-200">Commands ({commands.length})</div>
                  {commands.length === 0 ? (
                    <p className="text-[10.5px] text-zinc-500">No commands executed in this session yet.</p>
                  ) : (
                    commands.map((cmd) => (
                      <div key={cmd.id} className="rounded border border-white/[0.08] bg-[#14151c] p-2 space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <code className="truncate font-mono text-[10px] text-zinc-200">{cmd.command}</code>
                          <span className="font-mono text-[9px] text-zinc-400">
                            {cmd.status}{typeof cmd.exitCode === 'number' ? ` (${cmd.exitCode})` : ''}
                          </span>
                        </div>
                        {cmd.output && (
                          <pre className="max-h-32 overflow-auto rounded bg-black/50 p-1 font-mono text-[9.5px] text-zinc-300 whitespace-pre-wrap">
                            {cmd.output}
                          </pre>
                        )}
                      </div>
                    ))
                  )}
                </>
              )}

              {rightTab === 'capabilities' && (
                <div className="space-y-1.5">
                  <div className="rounded border border-white/[0.08] bg-[#14151c] p-2 space-y-1 text-[10px]">
                    <div className="font-semibold text-zinc-200">Runtime Detection</div>
                    <div className="flex justify-between"><span className="text-zinc-400">Codex CLI installed</span><span className={status.codexInstalled ? 'text-emerald-300' : 'text-zinc-500'}>{status.codexInstalled ? 'Yes' : 'No'}</span></div>
                    <div className="flex justify-between"><span className="text-zinc-400">Version detected</span><span className="font-mono text-zinc-300">{status.codexVersion || '—'}</span></div>
                    <div className="flex justify-between"><span className="text-zinc-400">app-server subcommand</span><span className={status.appServerSubcommandAvailable ? 'text-emerald-300' : 'text-zinc-500'}>{status.appServerSubcommandAvailable ? 'Available' : 'Unconfirmed'}</span></div>
                    <div className="flex justify-between"><span className="text-zinc-400">Process running</span><span className={status.appServerRunning ? 'text-emerald-300' : 'text-zinc-500'}>{status.appServerRunning ? 'Running' : 'Stopped'}</span></div>
                    <div className="flex justify-between"><span className="text-zinc-400">JSON-RPC initialized</span><span className={status.initialized ? 'text-emerald-300' : 'text-zinc-500'}>{status.initialized ? 'Confirmed' : 'Pending'}</span></div>
                    <div className="flex justify-between"><span className="text-zinc-400">Account authenticated</span><span className={isAuthenticated ? 'text-emerald-300' : 'text-amber-300'}>{isAuthenticated ? 'Authenticated' : status.account.status}</span></div>
                    <div className="flex justify-between"><span className="text-zinc-400">Web search config</span><span className="font-mono text-zinc-300">{effectiveWebSearchMode}</span></div>
                    {discovery?.configSources && discovery.configSources.length > 0 && (
                      <div className="pt-1 border-t border-white/[0.06] text-[9.5px] text-zinc-400">
                        Sources: {discovery.configSources.length} layer(s) merged
                      </div>
                    )}
                  </div>
                  {discovery?.diagnostics && discovery.diagnostics.length > 0 && (
                    <div className="rounded border border-amber-500/30 bg-amber-500/10 p-2 space-y-0.5 text-[9.5px] text-amber-200">
                      <div className="font-semibold">Discovery Warnings</div>
                      {discovery.diagnostics.map((d, i) => (
                        <div key={i}>{d}</div>
                      ))}
                    </div>
                  )}
                  <div className="font-semibold text-zinc-200 pt-1">Dynamic Capability Matrix</div>
                  {dynamicCapabilities.map((cap) => (
                    <div key={cap.id} className="rounded border border-white/[0.08] bg-[#14151c] p-2 space-y-1">
                      <div className="flex items-start justify-between gap-1.5">
                        <span className="font-medium text-zinc-200">{cap.label}</span>
                        <span className={`shrink-0 rounded border px-1 py-0.5 text-[9px] ${SUPPORT_BADGE_CLASSES[cap.status] || SUPPORT_BADGE_CLASSES.unverified}`}>
                          {cap.status.replace('_', ' ')}
                        </span>
                      </div>
                      <p className="text-[10px] leading-snug text-zinc-400">{cap.detail}</p>
                      <div className="flex items-center gap-1 text-[9.5px] text-zinc-500">
                        {cap.runtimeConfirmed ? (
                          <>
                            <CheckCircle2 className="h-2.5 w-2.5 text-emerald-400" />
                            <span className="text-emerald-300">Confirmed by runtime</span>
                          </>
                        ) : (
                          <>
                            <X className="h-2.5 w-2.5 text-zinc-500" />
                            <span>Pending runtime confirmation</span>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
