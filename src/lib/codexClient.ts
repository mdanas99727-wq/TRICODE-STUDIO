import type { BridgeConfig } from '../shared/types';
import {
  DEFAULT_CODEX_SECURITY_POLICY,
  type AllowedCodexRpcMethod,
  type CodexAccountInfo,
  type CodexApprovalDecision,
  type CodexApprovalRequest,
  type CodexCapabilityItem,
  type CodexMcpServerStatus,
  type CodexModelInfo,
  type CodexRuntimeStatus,
  type CodexSecurityPolicy,
  type CodexSkillInfo,
  type CodexStreamEvent,
  type CodexThreadSummary,
} from '../shared/codexTypes';
import type {
  CodexConversationSnapshot,
  CodexDiscoveryResult,
  CodexDynamicCapabilityItem,
  CodexImageAttachment,
  CodexPluginInfo,
  CodexRestoredItem,
  CodexWebSearchMode,
} from '../shared/codexAdvancedTypes';
import { formatHttpStatusMessage, redactSecrets, safeReadJson } from './security';
import { recordDiagnostic } from './diagnostics';

export const CODEX_PREFS_STORAGE_KEY = 'tricode_codex_prefs_v1';

export interface CodexLocalPrefs {
  selectedCwd?: string;
  selectedModel?: string;
  selectedEffort?: string;
  lastThreadId?: string;
  savedThreads: CodexThreadSummary[];
  security: CodexSecurityPolicy;
}

/**
 * Loads ONLY non-secret Codex UI preferences (thread IDs, sandbox defaults, selected model).
 * Never stores credentials, passwords, or auth tokens.
 */
export function loadCodexLocalPrefs(): CodexLocalPrefs {
  const fallback: CodexLocalPrefs = {
    savedThreads: [],
    security: { ...DEFAULT_CODEX_SECURITY_POLICY },
  };
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(CODEX_PREFS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<CodexLocalPrefs>;
    if (!parsed || typeof parsed !== 'object') return fallback;
    const rawSec = parsed.security;
    const sandboxMode =
      rawSec?.sandboxMode === 'read-only' ||
      rawSec?.sandboxMode === 'workspace-write' ||
      (rawSec?.sandboxMode === 'danger-full-access' && rawSec?.confirmFullAccess === true)
        ? rawSec.sandboxMode
        : DEFAULT_CODEX_SECURITY_POLICY.sandboxMode;
    const approvalPolicy =
      rawSec?.approvalPolicy === 'on-request' || rawSec?.approvalPolicy === 'never'
        ? rawSec.approvalPolicy
        : DEFAULT_CODEX_SECURITY_POLICY.approvalPolicy;
    return {
      selectedCwd: typeof parsed.selectedCwd === 'string' ? parsed.selectedCwd : undefined,
      selectedModel: typeof parsed.selectedModel === 'string' ? parsed.selectedModel : undefined,
      selectedEffort: typeof parsed.selectedEffort === 'string' ? parsed.selectedEffort : undefined,
      lastThreadId: typeof parsed.lastThreadId === 'string' ? parsed.lastThreadId : undefined,
      savedThreads: Array.isArray(parsed.savedThreads)
        ? parsed.savedThreads
            .filter((t): t is CodexThreadSummary => Boolean(t && typeof t.id === 'string'))
            .slice(0, 50)
        : [],
      security: {
        sandboxMode,
        approvalPolicy,
        networkAccess: Boolean(rawSec?.networkAccess),
        confirmFullAccess: sandboxMode === 'danger-full-access',
      },
    };
  } catch {
    return fallback;
  }
}

export function saveCodexLocalPrefs(prefs: CodexLocalPrefs): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const safe: CodexLocalPrefs = {
      selectedCwd: prefs.selectedCwd,
      selectedModel: prefs.selectedModel,
      selectedEffort: prefs.selectedEffort,
      lastThreadId: prefs.lastThreadId,
      savedThreads: prefs.savedThreads.slice(0, 50).map((t) => ({
        id: t.id,
        title: t.title,
        preview: t.preview ? redactSecrets(t.preview).slice(0, 140) : undefined,
        cwd: t.cwd,
        model: t.model,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        status: t.status,
      })),
      security: {
        sandboxMode: prefs.security.sandboxMode,
        approvalPolicy: prefs.security.approvalPolicy,
        networkAccess: Boolean(prefs.security.networkAccess),
        confirmFullAccess:
          prefs.security.sandboxMode === 'danger-full-access' && Boolean(prefs.security.confirmFullAccess),
      },
    };
    window.localStorage.setItem(CODEX_PREFS_STORAGE_KEY, JSON.stringify(safe));
  } catch {
    // ignore storage errors
  }
}

/**
 * Honest capability matrix distinguishing stable App Server features from experimental,
 * CLI-only, SDK-only, account-dependent, or runtime-unconfirmed features.
 */
export function createCodexCapabilityMatrix(confirmed: {
  connected?: boolean;
  hasModels?: boolean;
  hasSkills?: boolean;
  hasMcp?: boolean;
} = {}): CodexCapabilityItem[] {
  return [
    {
      id: 'app-server',
      label: 'Codex App Server (stdio JSON-RPC)',
      support: 'stable',
      transport: 'Local Companion Bridge → codex app-server --listen stdio://',
      notes: 'Primary interactive transport. Avoids removed codex mcp-server and unauthenticated WebSockets.',
      confirmedByRuntime: Boolean(confirmed.connected),
    },
    {
      id: 'threads-turns',
      label: 'Threads, Turns & Resume',
      support: 'stable',
      transport: 'thread/start, thread/list, thread/resume, turn/start, turn/interrupt',
      notes: 'Persistent multi-turn conversations with real-time streaming deltas and interruption.',
      confirmedByRuntime: Boolean(confirmed.connected),
    },
    {
      id: 'approvals',
      label: 'Command & File-Change Approvals',
      support: 'stable',
      transport: 'item/commandExecution/requestApproval, item/fileChange/requestApproval',
      notes: 'Interactive Accept / Accept for Session / Decline / Cancel controls; never auto-approved.',
      confirmedByRuntime: Boolean(confirmed.connected),
    },
    {
      id: 'sandboxing',
      label: 'Sandbox & Network Boundaries',
      support: 'stable',
      transport: 'read-only / workspace-write / danger-full-access',
      notes: 'Defaults to read-only, on-request approval, network disabled.',
      confirmedByRuntime: Boolean(confirmed.connected),
    },
    {
      id: 'models',
      label: 'Live Model & Reasoning Query',
      support: 'stable',
      transport: 'model/list',
      notes: 'Queries installed Codex runtime directly — no hardcoded model list.',
      confirmedByRuntime: Boolean(confirmed.hasModels),
    },
    {
      id: 'skills',
      label: 'Skills Discovery & Reload',
      support: 'stable',
      transport: 'skills/list (forceReload, perCwdExtraUserRoots)',
      notes: 'Reads SKILL.md folders discovered by the local Codex runtime.',
      confirmedByRuntime: Boolean(confirmed.hasSkills),
    },
    {
      id: 'mcp',
      label: 'MCP Server Status & Reload',
      support: 'stable',
      transport: 'mcpServerStatus/list, config/mcpServer/reload',
      notes: 'Inspects configured Codex MCP servers and tools from ~/.codex/config.toml.',
      confirmedByRuntime: Boolean(confirmed.hasMcp),
    },
    {
      id: 'review',
      label: 'Code Review Workflow',
      support: 'stable',
      transport: 'review/start',
      notes: 'Runs inline or detached review for uncommitted changes, branch diffs, commits, or custom prompts.',
      confirmedByRuntime: Boolean(confirmed.connected),
    },
    {
      id: 'agents-md',
      label: 'Repository Instructions (AGENTS.md)',
      support: 'stable',
      transport: 'Native Codex CLI/App Server workspace loading',
      notes: 'Codex automatically loads AGENTS.md inside the approved workspace root.',
      confirmedByRuntime: Boolean(confirmed.connected),
    },
    {
      id: 'plugins',
      label: 'Codex Plugins',
      support: 'experimental',
      transport: 'Runtime/version-dependent',
      notes: 'Plugin lifecycle APIs vary across Codex releases; inspect installed runtime support before relying on them.',
      confirmedByRuntime: false,
    },
    {
      id: 'subagents',
      label: 'Subagents / Delegated Tasks',
      support: 'experimental',
      transport: 'App Server / CLI version-dependent',
      notes: 'Requires a Codex build with multi-agent support enabled; not assumed available without runtime confirmation.',
      confirmedByRuntime: false,
    },
    {
      id: 'web-search',
      label: 'Built-in Web Search Tool',
      support: 'account_dependent',
      transport: 'Managed by Codex account & config',
      notes: 'Availability depends on the user’s Codex plan, model, and workspace config.',
      confirmedByRuntime: false,
    },
    {
      id: 'image-inputs',
      label: 'Image / Visual Context Inputs',
      support: 'account_dependent',
      transport: 'Depends on active model inputModalities',
      notes: 'Enabled only when the selected model from model/list reports image modality support.',
      confirmedByRuntime: false,
    },
    {
      id: 'sdk-jobs',
      label: 'Codex SDK Automated Jobs',
      support: 'sdk_only',
      transport: '@openai/codex-sdk (Node.js automation)',
      notes: 'Intended for non-interactive CI/scripted workflows rather than the interactive UI transport.',
      confirmedByRuntime: false,
    },
  ];
}

export function modelSupportsImage(model?: CodexModelInfo | null): boolean {
  if (!model || !Array.isArray(model.inputModalities)) return false;
  return model.inputModalities.some((m) => String(m).toLowerCase() === 'image');
}

export function createDynamicCodexCapabilities(input: {
  status: CodexRuntimeStatus;
  activeModel?: CodexModelInfo | null;
  webSearchMode?: CodexWebSearchMode;
  hasModels?: boolean;
  hasSkills?: boolean;
  hasMcp?: boolean;
  threadReadSupported?: boolean | null;
  pluginListSupported?: boolean | null;
  subagentEventSeen?: boolean;
  customAgentCount?: number;
  pluginCount?: number;
}): CodexDynamicCapabilityItem[] {
  const connected = input.status.appServerRunning && input.status.initialized === true;
  const authed = input.status.account.status === 'authenticated';
  const imgSupported = modelSupportsImage(input.activeModel);

  return [
    {
      id: 'app-server',
      label: 'Codex App Server (stdio)',
      status: connected
        ? 'verified'
        : input.status.appServerSubcommandAvailable
        ? 'available'
        : 'unverified',
      detail: input.status.codexVersion
        ? `CLI v${input.status.codexVersion}${connected ? ' · JSON-RPC initialized' : ''}`
        : 'Requires local Codex CLI + Companion Bridge v3.7.0+',
      runtimeConfirmed: connected,
    },
    {
      id: 'auth',
      label: 'Authentication (fail-closed)',
      status: authed
        ? 'verified'
        : input.status.account.status === 'unauthenticated'
        ? 'config_required'
        : 'unverified',
      detail: authed
        ? 'Verified authenticated account; coding tasks unlocked.'
        : 'Only confirmed authenticated accounts may run threads, turns, or reviews.',
      runtimeConfirmed: authed,
    },
    {
      id: 'thread-read',
      label: 'Conversation Restore (thread/read)',
      status:
        input.threadReadSupported === true
          ? 'verified'
          : input.threadReadSupported === false
          ? 'unsupported'
          : 'version_dependent',
      detail:
        input.threadReadSupported === true
          ? 'Verified on this runtime; restores messages, commands, diffs, web search, and subagents.'
          : input.threadReadSupported === false
          ? 'Not supported by the installed Codex App Server version.'
          : 'Probed dynamically when resuming a conversation.',
      runtimeConfirmed: input.threadReadSupported === true,
    },
    {
      id: 'subagents',
      label: 'Native Subagents',
      status: 'experimental',
      detail: input.subagentEventSeen
        ? 'Observed collabAgentToolCall event payload; full multi-agent operation remains experimental and inherits parent sandbox.'
        : 'Depends on runtime multi-agent support and [agents].enabled config.',
      runtimeConfirmed: false,
    },
    {
      id: 'custom-agents',
      label: 'Custom Agents (.codex/agents)',
      status: (input.customAgentCount || 0) > 0 ? 'available' : 'config_required',
      detail:
        (input.customAgentCount || 0) > 0
          ? `${input.customAgentCount} custom agent definition(s) found locally; not confirmed active by runtime.`
          : 'No .codex/agents/*.toml or [agents.<name>] roles found.',
      runtimeConfirmed: false,
    },
    {
      id: 'image-inputs',
      label: 'Image / Visual Inputs',
      status: !input.activeModel
        ? 'model_dependent'
        : imgSupported
        ? 'available'
        : 'unsupported',
      detail: !input.activeModel
        ? 'Connect and select a model from model/list to check image support (server blocks unverified models).'
        : imgSupported
        ? `${input.activeModel.displayName || input.activeModel.id} reports image input modality; end-to-end processing awaits live runtime confirmation.`
        : `${input.activeModel.displayName || input.activeModel.id} does not report image input support.`,
      runtimeConfirmed: false,
    },
    {
      id: 'web-search',
      label: 'Native Web Search',
      status:
        input.webSearchMode === 'disabled'
          ? 'unsupported'
          : input.webSearchMode === 'live' || input.webSearchMode === 'cached'
          ? 'account_dependent'
          : 'config_required',
      detail:
        input.webSearchMode === 'live'
          ? 'Mode: live (config detection does not guarantee active web search).'
          : input.webSearchMode === 'cached'
          ? 'Mode: cached/indexed (default safe mode; depends on account).'
          : input.webSearchMode === 'disabled'
          ? 'Explicitly disabled in Codex config.toml.'
          : 'No explicit web_search mode detected in config.toml.',
      runtimeConfirmed: false,
    },
    {
      id: 'plugins',
      label: 'Codex Plugins',
      status:
        input.pluginListSupported === true
          ? 'verified'
          : input.pluginListSupported === false
          ? 'version_dependent'
          : (input.pluginCount || 0) > 0
          ? 'available'
          : 'experimental',
      detail:
        input.pluginListSupported === true
          ? 'Runtime plugin/list confirmed active plugin inventory.'
          : (input.pluginCount || 0) > 0
          ? `${input.pluginCount} local manifest(s) discovered (not yet confirmed active by runtime).`
          : 'Local manifest discovery available; runtime plugin/list varies by CLI version.',
      runtimeConfirmed: input.pluginListSupported === true,
    },
    {
      id: 'skills',
      label: 'Skills Discovery & Reload',
      status: input.hasSkills ? 'verified' : 'available',
      detail: 'Uses skills/list with forceReload and validated extra directories.',
      runtimeConfirmed: Boolean(input.hasSkills),
    },
    {
      id: 'mcp',
      label: 'MCP Server Status & Reload',
      status: input.hasMcp ? 'verified' : 'available',
      detail: 'Uses mcpServerStatus/list and config/mcpServer/reload (secrets redacted).',
      runtimeConfirmed: Boolean(input.hasMcp),
    },
  ];
}

function bridgeBase(bridge: BridgeConfig): string {
  return bridge.url.replace(/\/+$/, '');
}

function bridgeHeaders(bridge: BridgeConfig): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(bridge.token ? { Authorization: `Bearer ${bridge.token.trim()}` } : {}),
  };
}

function disconnectedCodexStatus(
  state: CodexRuntimeStatus['connectionState'],
  error: string
): CodexRuntimeStatus {
  return {
    bridgeConnected: state !== 'bridge_required',
    codexInstalled: false,
    appServerSubcommandAvailable: false,
    appServerSupported: false,
    appServerRunning: false,
    initialized: false,
    authenticated: false,
    connectionState: state,
    account: {
      status: 'unknown',
      loginCommand: 'codex login',
    },
    pendingApprovalCount: 0,
    lastError: error,
    checkedAt: Date.now(),
  };
}

export async function codexGetStatus(bridge: BridgeConfig): Promise<CodexRuntimeStatus> {
  if (!bridge.url || !bridge.token) {
    return disconnectedCodexStatus(
      'bridge_required',
      'Connect your Local Companion Bridge (v3.7.0+) in Settings to use local OpenAI Codex.'
    );
  }
  try {
    const res = await fetch(`${bridgeBase(bridge)}/codex/status`, {
      headers: bridge.token ? { Authorization: `Bearer ${bridge.token.trim()}` } : {},
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404) {
      return disconnectedCodexStatus(
        'bridge_required',
        'Update and restart your Local Companion Bridge to v3.7.0+ to enable hardened Codex App Server routes.'
      );
    }
    const parsed = await safeReadJson<CodexRuntimeStatus & { error?: string }>(res);
    if (!res.ok || !parsed.data) {
      return disconnectedCodexStatus(
        'error',
        redactSecrets(
          parsed.data?.error || parsed.parseError || formatHttpStatusMessage(res.status),
          [bridge.token]
        )
      );
    }
    return parsed.data;
  } catch (err) {
    const msg = redactSecrets(
      err instanceof Error ? err.message : 'Unable to reach Local Companion Bridge.',
      [bridge.token]
    );
    recordDiagnostic({ level: 'warn', source: 'codex:status', message: msg });
    return disconnectedCodexStatus('bridge_required', msg);
  }
}

export async function codexStart(
  bridge: BridgeConfig,
  cwd?: string
): Promise<{ status: CodexRuntimeStatus; pendingApprovals?: CodexApprovalRequest[] }> {
  const res = await fetch(`${bridgeBase(bridge)}/codex/start`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ cwd }),
    signal: AbortSignal.timeout(25000),
  });
  const parsed = await safeReadJson<{
    status?: CodexRuntimeStatus;
    pendingApprovals?: CodexApprovalRequest[];
    error?: string;
  }>(res);
  if (!res.ok || !parsed.data?.status) {
    throw new Error(
      redactSecrets(parsed.data?.error || parsed.parseError || formatHttpStatusMessage(res.status), [
        bridge.token,
      ])
    );
  }
  return {
    status: parsed.data.status,
    pendingApprovals: parsed.data.pendingApprovals || [],
  };
}

export async function codexStop(bridge: BridgeConfig): Promise<void> {
  await fetch(`${bridgeBase(bridge)}/codex/stop`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(8000),
  });
}

export async function codexReconnect(
  bridge: BridgeConfig
): Promise<{ status: CodexRuntimeStatus }> {
  const res = await fetch(`${bridgeBase(bridge)}/codex/reconnect`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(25000),
  });
  const parsed = await safeReadJson<{ status?: CodexRuntimeStatus; error?: string }>(res);
  if (!res.ok || !parsed.data?.status) {
    throw new Error(
      redactSecrets(parsed.data?.error || parsed.parseError || formatHttpStatusMessage(res.status), [
        bridge.token,
      ])
    );
  }
  return { status: parsed.data.status };
}

export async function codexRpc<T = unknown>(
  bridge: BridgeConfig,
  method: AllowedCodexRpcMethod,
  params: Record<string, unknown> = {}
): Promise<T> {
  const res = await fetch(`${bridgeBase(bridge)}/codex/rpc`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ method, params }),
    signal: AbortSignal.timeout(30000),
  });
  const parsed = await safeReadJson<{ ok?: boolean; result?: T; error?: string }>(res);
  if (!res.ok || !parsed.data?.ok) {
    throw new Error(
      redactSecrets(parsed.data?.error || parsed.parseError || formatHttpStatusMessage(res.status), [
        bridge.token,
      ])
    );
  }
  return parsed.data.result as T;
}

export async function codexRespondApproval(
  bridge: BridgeConfig,
  requestId: string,
  decision: CodexApprovalDecision
): Promise<void> {
  const res = await fetch(`${bridgeBase(bridge)}/codex/approval`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ requestId, decision }),
    signal: AbortSignal.timeout(10000),
  });
  const parsed = await safeReadJson<{ ok?: boolean; error?: string }>(res);
  if (!res.ok || !parsed.data?.ok) {
    throw new Error(
      redactSecrets(parsed.data?.error || parsed.parseError || formatHttpStatusMessage(res.status), [
        bridge.token,
      ])
    );
  }
}

export async function codexFetchModels(bridge: BridgeConfig): Promise<CodexModelInfo[]> {
  const res = await codexRpc<{ data?: CodexModelInfo[] }>(bridge, 'model/list', {});
  return Array.isArray(res?.data) ? res.data.filter((m) => !m.hidden) : [];
}

export async function codexFetchThreads(bridge: BridgeConfig, limit = 25): Promise<CodexThreadSummary[]> {
  const res = await codexRpc<{ data?: CodexThreadSummary[] }>(bridge, 'thread/list', { limit });
  return Array.isArray(res?.data) ? res.data : [];
}

export async function codexStartThread(
  bridge: BridgeConfig,
  params: { cwd: string; model?: string; security: CodexSecurityPolicy }
): Promise<CodexThreadSummary> {
  const res = await codexRpc<{ thread?: { id: string; model?: string; preview?: string }; threadId?: string }>(
    bridge,
    'thread/start',
    {
      cwd: params.cwd,
      sandbox: params.security.sandboxMode,
      approvalPolicy: params.security.approvalPolicy,
      confirmFullAccess: params.security.confirmFullAccess,
      ...(params.model ? { model: params.model } : {}),
    }
  );
  const id = res?.thread?.id || res?.threadId || '';
  if (!id) throw new Error('Codex App Server did not return a thread ID.');
  return {
    id,
    cwd: params.cwd,
    model: res?.thread?.model || params.model,
    preview: res?.thread?.preview,
    status: 'idle',
    updatedAt: Date.now(),
  };
}

export async function codexResumeThread(
  bridge: BridgeConfig,
  threadId: string
): Promise<CodexThreadSummary> {
  const res = await codexRpc<{ thread?: { id: string; cwd?: string; model?: string; preview?: string } }>(
    bridge,
    'thread/resume',
    { threadId }
  );
  return {
    id: res?.thread?.id || threadId,
    cwd: res?.thread?.cwd,
    model: res?.thread?.model,
    preview: res?.thread?.preview,
    status: 'idle',
    updatedAt: Date.now(),
  };
}

export async function codexStartTurn(
  bridge: BridgeConfig,
  params: {
    threadId: string;
    prompt: string;
    cwd: string;
    model?: string;
    effort?: string;
    images?: CodexImageAttachment[];
    security: CodexSecurityPolicy;
  }
): Promise<{ turnId: string; status: string }> {
  // Send security intent only — the Companion Bridge validates the thread workspace,
  // image payloads (MIME/magic bytes/size), and reconstructs sandboxPolicy server-side.
  const input: Array<Record<string, unknown>> = [];
  if (params.prompt.trim()) {
    input.push({ type: 'text', text: params.prompt });
  }
  if (params.images?.length) {
    for (const img of params.images) {
      input.push({ type: 'image', url: img.dataUrl });
    }
  }
  const res = await codexRpc<{ turn?: { id?: string; status?: string }; turnId?: string }>(
    bridge,
    'turn/start',
    {
      threadId: params.threadId,
      cwd: params.cwd,
      input,
      sandboxMode: params.security.sandboxMode,
      approvalPolicy: params.security.approvalPolicy,
      networkAccess: Boolean(params.security.networkAccess),
      confirmFullAccess:
        params.security.sandboxMode === 'danger-full-access' && Boolean(params.security.confirmFullAccess),
      ...(params.model ? { model: params.model } : {}),
      ...(params.effort ? { effort: params.effort } : {}),
    }
  );
  return {
    turnId: res?.turn?.id || res?.turnId || '',
    status: res?.turn?.status || 'inProgress',
  };
}

export async function codexDiscoverLocal(
  bridge: BridgeConfig,
  cwd?: string
): Promise<CodexDiscoveryResult> {
  const qs = cwd ? `?cwd=${encodeURIComponent(cwd)}` : '';
  const res = await fetch(`${bridgeBase(bridge)}/codex/discover${qs}`, {
    headers: bridge.token ? { Authorization: `Bearer ${bridge.token.trim()}` } : {},
    signal: AbortSignal.timeout(12000),
  });
  const parsed = await safeReadJson<{ ok?: boolean; discovery?: CodexDiscoveryResult; error?: string }>(res);
  if (!res.ok || !parsed.data?.ok || !parsed.data.discovery) {
    throw new Error(
      redactSecrets(parsed.data?.error || parsed.parseError || formatHttpStatusMessage(res.status), [
        bridge.token,
      ])
    );
  }
  return parsed.data.discovery;
}

export async function codexReadThread(
  bridge: BridgeConfig,
  threadId: string,
  existingIds: Set<string> = new Set()
): Promise<CodexConversationSnapshot> {
  const res = await codexRpc<{
    thread?: Record<string, unknown>;
    nextCursor?: string;
    hasMore?: boolean;
  }>(bridge, 'thread/read', {
    threadId,
    includeTurns: true,
  });
  const t = res?.thread || {};
  const turns = Array.isArray(t.turns) ? t.turns : [];
  const items: CodexRestoredItem[] = [];
  const interruptedTurnIds: string[] = [];

  const mapCmdStatus = (
    raw: unknown
  ): 'running' | 'completed' | 'failed' | 'declined' | 'interrupted' | 'unknown' => {
    const s = String(raw ?? '').toLowerCase().trim();
    if (s === 'inprogress' || s === 'in_progress' || s === 'running' || s === 'pending') return 'running';
    if (s === 'completed' || s === 'succeeded' || s === 'success') return 'completed';
    if (s === 'failed' || s === 'error' || s === 'errored') return 'failed';
    if (s === 'declined' || s === 'rejected') return 'declined';
    if (s === 'interrupted' || s === 'cancelled' || s === 'canceled') return 'interrupted';
    return 'unknown';
  };

  const mapTurnStatus = (
    turnStatus: string
  ): 'running' | 'completed' | 'failed' | 'interrupted' | 'unknown' => {
    if (turnStatus === 'interrupted' || turnStatus === 'cancelled' || turnStatus === 'canceled') return 'interrupted';
    if (turnStatus === 'failed' || turnStatus === 'error') return 'failed';
    if (turnStatus === 'inprogress' || turnStatus === 'in_progress' || turnStatus === 'running') return 'running';
    if (turnStatus === 'completed') return 'completed';
    return 'unknown';
  };

  const pushUnique = (item: CodexRestoredItem) => {
    if (existingIds.has(item.id) || items.some((x) => x.id === item.id)) return;
    items.push(item);
  };

  for (const rawTurn of turns) {
    if (!rawTurn || typeof rawTurn !== 'object') continue;
    const turn = rawTurn as Record<string, unknown>;
    const turnId = String(turn.id || '');
    const turnStatus = String(turn.status || '').toLowerCase().trim();
    if ((turnStatus === 'interrupted' || turnStatus === 'cancelled' || turnStatus === 'canceled') && turnId) {
      interruptedTurnIds.push(turnId);
    }
    const turnItems = Array.isArray(turn.items) ? turn.items : [];
    const turnTs = typeof turn.createdAt === 'number' ? turn.createdAt : undefined;

    for (let i = 0; i < turnItems.length; i++) {
      const it = turnItems[i] as Record<string, unknown> | undefined;
      if (!it || typeof it !== 'object') continue;
      const itemId = String(it.id || `${threadId}_${turnId}_${i}`);
      const kind = String(it.type || '');
      const itemTs = typeof it.createdAt === 'number' ? it.createdAt : turnTs;

      if (kind === 'userMessage') {
        const content = Array.isArray(it.content) ? it.content : [];
        const text = content
          .map((c) => {
            if (!c || typeof c !== 'object') return '';
            const cc = c as Record<string, unknown>;
            if (cc.type === 'text' && typeof cc.text === 'string') return cc.text;
            if (cc.type === 'image' || cc.type === 'localImage') return '[image attachment]';
            return '';
          })
          .filter(Boolean)
          .join('\n');
        // Preserve ordinary user conversation text without mutating it.
        pushUnique({ id: itemId, role: 'user', kind: 'message', text, status: 'completed', timestamp: itemTs });
      } else if (kind === 'agentMessage') {
        pushUnique({
          id: itemId,
          role: 'assistant',
          kind: 'message',
          text: String(it.text || ''),
          status: mapTurnStatus(turnStatus),
          timestamp: itemTs,
        });
      } else if (kind === 'commandExecution') {
        const cmdStatus = mapCmdStatus(it.status ?? (turnStatus === 'interrupted' ? 'interrupted' : undefined));
        const safeCmd = redactSecrets(String(it.command || ''), [bridge.token]);
        const safeOutput = redactSecrets(String(it.aggregatedOutput || ''), [bridge.token]);
        pushUnique({
          id: itemId,
          role: 'tool',
          kind: 'command',
          text: safeCmd,
          status: cmdStatus,
          timestamp: itemTs,
          command: {
            id: itemId,
            command: safeCmd,
            cwd: typeof it.cwd === 'string' ? it.cwd : undefined,
            output: safeOutput,
            status: cmdStatus,
            exitCode: typeof it.exitCode === 'number' ? it.exitCode : undefined,
          },
        });
      } else if (kind === 'fileChange') {
        const changes = Array.isArray(it.changes)
          ? (it.changes as Array<{ path: string; kind?: string; diff?: string }>)
              .filter((c) => Boolean(c && typeof c.path === 'string' && c.path))
              .map((c) => ({
                path: c.path,
                kind: c.kind,
                diff: typeof c.diff === 'string' ? redactSecrets(c.diff, [bridge.token]) : undefined,
              }))
          : [];
        pushUnique({
          id: itemId,
          role: 'tool',
          kind: 'file_change',
          text: `${changes.length} file change(s)`,
          status: mapTurnStatus(turnStatus || 'completed'),
          timestamp: itemTs,
          changes,
        });
      } else if (kind === 'webSearch') {
        const rawResults = Array.isArray(it.results) ? it.results : [];
        const results = rawResults
          .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
          .map((r) => {
            const u = String(r.url || r.link || '').trim();
            if (!/^https?:\/\//i.test(u)) return null;
            return {
              url: u,
              title: typeof r.title === 'string' ? r.title : undefined,
              snippet: typeof r.snippet === 'string' ? r.snippet : undefined,
            };
          })
          .filter((x): x is { url: string; title: string | undefined; snippet: string | undefined } => Boolean(x));
        const wsRaw = String(it.status || 'completed').toLowerCase();
        const wsStatus =
          wsRaw === 'failed'
            ? ('failed' as const)
            : wsRaw === 'inprogress' || wsRaw === 'in_progress'
            ? ('inProgress' as const)
            : ('completed' as const);
        pushUnique({
          id: itemId,
          role: 'tool',
          kind: 'web_search',
          text: typeof it.query === 'string' ? `Web search: ${it.query}` : 'Web search',
          status: wsStatus === 'failed' ? 'failed' : wsStatus === 'inProgress' ? 'running' : 'completed',
          timestamp: itemTs,
          webSearch: {
            id: itemId,
            threadId,
            turnId,
            query: typeof it.query === 'string' ? it.query : undefined,
            status: wsStatus,
            results,
            timestamp: itemTs ?? Date.now(),
          },
        });
      } else if (kind === 'collabAgentToolCall') {
        const receiverThreadIds = Array.isArray(it.receiverThreadIds)
          ? it.receiverThreadIds.map((v) => String(v))
          : [];
        const subRaw = String(it.status || '').toLowerCase();
        const subStatus =
          subRaw === 'inprogress' || subRaw === 'in_progress' || subRaw === 'running' || subRaw === 'pending'
            ? ('inProgress' as const)
            : subRaw === 'completed' || subRaw === 'done' || subRaw === 'success'
            ? ('completed' as const)
            : subRaw === 'failed' || subRaw === 'error' || subRaw === 'errored'
            ? ('failed' as const)
            : subRaw === 'interrupted' || subRaw === 'cancelled' || subRaw === 'canceled'
            ? ('interrupted' as const)
            : ('unknown' as const);
        const itemStatus =
          subStatus === 'failed'
            ? ('failed' as const)
            : subStatus === 'interrupted'
            ? ('interrupted' as const)
            : subStatus === 'inProgress'
            ? ('running' as const)
            : subStatus === 'completed'
            ? ('completed' as const)
            : ('unknown' as const);
        pushUnique({
          id: itemId,
          role: 'tool',
          kind: 'subagent',
          text: typeof it.prompt === 'string' ? it.prompt : `Subagent: ${String(it.tool || 'call')}`,
          status: itemStatus,
          timestamp: itemTs,
          subagent: {
            id: itemId,
            action: (['spawnAgent', 'sendInput', 'wait', 'closeAgent', 'resumeAgent'].includes(String(it.tool || ''))
              ? String(it.tool)
              : 'unknown') as 'spawnAgent' | 'sendInput' | 'wait' | 'closeAgent' | 'resumeAgent' | 'unknown',
            parentThreadId: typeof it.senderThreadId === 'string' ? it.senderThreadId : threadId,
            turnId,
            receiverThreadIds,
            task: typeof it.prompt === 'string' ? it.prompt : undefined,
            status: subStatus,
            agentStates: [],
            result: typeof it.result === 'string' ? it.result : undefined,
            updatedAt: itemTs ?? Date.now(),
          },
        });
      }
    }
  }

  const nextCursor =
    typeof res?.nextCursor === 'string'
      ? res.nextCursor
      : typeof t.nextCursor === 'string'
      ? t.nextCursor
      : undefined;
  const hasMore =
    typeof res?.hasMore === 'boolean'
      ? res.hasMore
      : typeof t.hasMore === 'boolean'
      ? t.hasMore
      : Boolean(nextCursor);

  return {
    threadId: String(t.id || threadId),
    title: typeof t.title === 'string' ? t.title : undefined,
    cwd: typeof t.cwd === 'string' ? t.cwd : undefined,
    createdAt: typeof t.createdAt === 'number' ? t.createdAt : undefined,
    updatedAt: typeof t.updatedAt === 'number' ? t.updatedAt : undefined,
    ...(nextCursor ? { nextCursor } : {}),
    ...(hasMore ? { hasMore } : {}),
    interruptedTurnIds,
    items,
  };
}

export async function codexReadConfig(bridge: BridgeConfig): Promise<Record<string, unknown>> {
  return codexRpc<Record<string, unknown>>(bridge, 'config/read', { includeLayers: false });
}

export async function codexFetchPlugins(
  bridge: BridgeConfig
): Promise<{ supported: boolean; plugins: CodexPluginInfo[]; error?: string }> {
  try {
    const res = await codexRpc<{ plugins?: Array<Record<string, unknown>>; data?: Array<Record<string, unknown>> }>(
      bridge,
      'plugin/list',
      {}
    );
    const list = Array.isArray(res?.plugins) ? res.plugins : Array.isArray(res?.data) ? res.data : [];
    const plugins: CodexPluginInfo[] = list
      .filter((p) => Boolean(p && typeof p === 'object'))
      .map((p) => ({
        name: String(p.name || p.id || '').trim(),
        version: typeof p.version === 'string' ? p.version : undefined,
        description: typeof p.description === 'string' ? p.description : undefined,
        path: typeof p.path === 'string' ? p.path : '',
        manifestPath: typeof p.manifestPath === 'string' ? p.manifestPath : '',
        scope: 'runtime' as const,
        enabled: typeof p.enabled === 'boolean' ? p.enabled : undefined,
        runtimeConfirmed: true,
        bundledSkills: [],
        bundledMcpServers: [],
        valid: true,
        errors: [],
      }))
      .filter((p) => Boolean(p.name));
    return { supported: true, plugins };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { supported: false, plugins: [], error: msg };
  }
}

export async function codexInterruptTurn(
  bridge: BridgeConfig,
  threadId: string,
  turnId: string
): Promise<void> {
  await codexRpc(bridge, 'turn/interrupt', { threadId, turnId });
}

export async function codexFetchSkills(
  bridge: BridgeConfig,
  params: { cwd?: string; forceReload?: boolean; extraUserRoots?: string[] } = {}
): Promise<CodexSkillInfo[]> {
  const cwds = params.cwd ? [params.cwd] : [];
  const res = await codexRpc<{ data?: Array<{ cwd?: string; skills?: CodexSkillInfo[] }> }>(
    bridge,
    'skills/list',
    {
      cwds,
      forceReload: Boolean(params.forceReload),
      ...(params.extraUserRoots?.length && params.cwd
        ? { perCwdExtraUserRoots: [{ cwd: params.cwd, extraUserRoots: params.extraUserRoots }] }
        : {}),
    }
  );
  const out: CodexSkillInfo[] = [];
  for (const group of res?.data || []) {
    for (const sk of group.skills || []) {
      out.push({ ...sk, cwd: sk.cwd || group.cwd });
    }
  }
  return out;
}

export async function codexFetchMcpServers(bridge: BridgeConfig): Promise<CodexMcpServerStatus[]> {
  const res = await codexRpc<{
    data?: Array<{
      name: string;
      authStatus?: string;
      tools?: Array<{ name: string; description?: string }> | Record<string, { name: string; description?: string }>;
      resources?: unknown[];
      serverCapabilities?: Record<string, unknown> | null;
      error?: string;
    }>;
  }>(bridge, 'mcpServerStatus/list', { detail: 'toolsAndAuthOnly' });
  return (res?.data || []).map((s) => ({
    name: s.name,
    authStatus: s.authStatus,
    tools: Array.isArray(s.tools)
      ? s.tools
      : s.tools && typeof s.tools === 'object'
      ? Object.values(s.tools)
      : [],
    resourceCount: Array.isArray(s.resources) ? s.resources.length : undefined,
    capabilities: s.serverCapabilities ?? null,
    error: s.error,
  }));
}

export async function codexReloadMcp(bridge: BridgeConfig): Promise<void> {
  await codexRpc(bridge, 'config/mcpServer/reload', {});
}

export async function codexStartReview(
  bridge: BridgeConfig,
  params: {
    threadId: string;
    target: 'uncommittedChanges' | 'baseBranch' | 'commit' | 'custom';
    branch?: string;
    instructions?: string;
  }
): Promise<{ turnId?: string; reviewThreadId?: string }> {
  const target =
    params.target === 'baseBranch'
      ? { type: 'baseBranch', branch: params.branch || 'main' }
      : params.target === 'custom'
      ? { type: 'custom', instructions: params.instructions || 'Review repository changes carefully.' }
      : { type: 'uncommittedChanges' };
  const res = await codexRpc<{ turn?: { id?: string }; reviewThreadId?: string }>(bridge, 'review/start', {
    threadId: params.threadId,
    target,
    delivery: 'inline',
  });
  return {
    turnId: res?.turn?.id,
    reviewThreadId: res?.reviewThreadId,
  };
}

export async function codexReadAccount(bridge: BridgeConfig): Promise<CodexAccountInfo> {
  const res = await codexRpc<{ account?: { type?: string; planType?: string } | null; requiresOpenaiAuth?: boolean }>(
    bridge,
    'account/read',
    { refreshToken: false }
  );
  if (res?.account) {
    return {
      status: 'authenticated',
      authMode: String(res.account.type || '').toLowerCase().includes('chatgpt') ? 'chatgpt' : 'api_key',
      planType: res.account.planType,
      requiresOpenaiAuth: Boolean(res.requiresOpenaiAuth),
      loginCommand: 'codex login',
    };
  }
  return {
    status: 'unauthenticated',
    requiresOpenaiAuth: true,
    loginCommand: 'codex login',
    note: 'Run `codex login` in your local terminal to authenticate Codex.',
  };
}

export async function codexStartLogin(
  bridge: BridgeConfig
): Promise<{ authUrl?: string; loginCommand: string; message: string }> {
  const res = await codexRpc<{ authUrl?: string }> (bridge, 'account/login/start', { type: 'chatgpt' });
  const safeUrl = res?.authUrl && /^https:\/\//i.test(res.authUrl) ? res.authUrl : undefined;
  return {
    authUrl: safeUrl,
    loginCommand: 'codex login',
    message: safeUrl
      ? 'Open the official OpenAI sign-in URL in your browser to finish authentication.'
      : 'Run `codex login` in your local terminal to authenticate.',
  };
}

/**
 * Opens an authenticated SSE stream (`Authorization: Bearer`) to `/codex/events`.
 * Uses fetch streaming instead of EventSource so bearer tokens never appear in URLs.
 */
export function subscribeCodexEvents(
  bridge: BridgeConfig,
  onEvent: (event: CodexStreamEvent) => void,
  onError?: (message: string) => void
): () => void {
  const controller = new AbortController();
  let disposed = false;

  (async () => {
    try {
      const res = await fetch(`${bridgeBase(bridge)}/codex/events`, {
        headers: bridge.token ? { Authorization: `Bearer ${bridge.token.trim()}` } : {},
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        if (!disposed) {
          onError?.(`Codex event stream rejected (HTTP ${res.status}).`);
        }
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!disposed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() || '';
        for (const chunk of chunks) {
          const dataLine = chunk
            .split('\n')
            .find((l) => l.startsWith('data:'));
          if (!dataLine) continue;
          try {
            const parsed = JSON.parse(dataLine.slice(5).trim()) as CodexStreamEvent;
            if (parsed && typeof parsed.type === 'string') {
              onEvent(parsed);
            }
          } catch {
            // ignore malformed SSE chunk
          }
        }
      }
    } catch (err) {
      if (!disposed && !controller.signal.aborted) {
        onError?.(
          redactSecrets(err instanceof Error ? err.message : 'Codex event stream disconnected.', [
            bridge.token,
          ])
        );
      }
    }
  })();

  return () => {
    disposed = true;
    controller.abort();
  };
}
