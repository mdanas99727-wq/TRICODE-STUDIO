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
  CodexThreadItemsPage,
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
  historyPaginationSupported?: boolean | null;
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
        : 'Requires local Codex CLI + Companion Bridge v3.8.1+',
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
      label: 'History Pagination (thread/turns/list)',
      status:
        input.historyPaginationSupported === true
          ? 'verified'
          : input.historyPaginationSupported === false
          ? 'unsupported'
          : 'version_dependent',
      detail:
        input.historyPaginationSupported === true
          ? 'Verified via paginated thread/turns/list response (thread/read used for metadata only).'
          : input.historyPaginationSupported === false
          ? 'thread/turns/list is unsupported by this Codex App Server version (deprecated full-history loading disabled).'
          : 'Not yet verified; requires a real supported thread/turns/list response.',
      runtimeConfirmed: input.historyPaginationSupported === true,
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
      label: 'Codex Plugins (Local Manifest Discovery)',
      status: (input.pluginCount || 0) > 0 ? 'available' : 'unsupported',
      detail:
        (input.pluginCount || 0) > 0
          ? `${input.pluginCount} local manifest(s) discovered (not runtime-confirmed). Runtime plugin API support is not yet available for production use.`
          : 'Local manifest discovery only. Runtime plugin API support (plugin/list) is under development and not available for production use.',
      runtimeConfirmed: false,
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
      'Connect your Local Companion Bridge (v3.8.1+) in Settings to use local OpenAI Codex.'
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
        'Update and restart your Local Companion Bridge to v3.8.1+ to enable paginated Codex App Server routes.'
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

function mapClientCmdStatus(
  raw: unknown
): 'running' | 'completed' | 'failed' | 'declined' | 'interrupted' | 'unknown' {
  const s = String(raw ?? '').toLowerCase().trim();
  if (s === 'inprogress' || s === 'in_progress' || s === 'running' || s === 'pending') return 'running';
  if (s === 'completed' || s === 'succeeded' || s === 'success') return 'completed';
  if (s === 'failed' || s === 'error' || s === 'errored') return 'failed';
  if (s === 'declined' || s === 'rejected') return 'declined';
  if (s === 'interrupted' || s === 'cancelled' || s === 'canceled') return 'interrupted';
  return 'unknown';
}

function mapClientTurnStatus(
  turnStatus: string
): 'running' | 'completed' | 'failed' | 'interrupted' | 'unknown' {
  if (turnStatus === 'interrupted' || turnStatus === 'cancelled' || turnStatus === 'canceled') return 'interrupted';
  if (turnStatus === 'failed' || turnStatus === 'error') return 'failed';
  if (turnStatus === 'inprogress' || turnStatus === 'in_progress' || turnStatus === 'running') return 'running';
  if (turnStatus === 'completed') return 'completed';
  return 'unknown';
}

function isClientPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function finiteClientTs(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function unwrapClientThreadItemEntry(
  raw: unknown,
  fallbackTurnId?: string,
  requireWrapper = false
): { item: Record<string, unknown>; turnId?: string; startedAtMs?: number; completedAtMs?: number } | null {
  if (!isClientPlainRecord(raw)) return null;
  const hasItemProp = Object.prototype.hasOwnProperty.call(raw, 'item');
  if (requireWrapper || hasItemProp) {
    if (!isClientPlainRecord(raw.item)) return null;
    const item = raw.item;
    if (typeof item.type !== 'string' || !item.type.trim()) return null;
    const wrapperTurnId =
      typeof raw.turnId === 'string' && raw.turnId.trim() ? raw.turnId.trim() : undefined;
    const itemTurnId =
      typeof item.turnId === 'string' && item.turnId.trim() ? item.turnId.trim() : undefined;
    const startedAtMs = finiteClientTs(raw.startedAtMs);
    const completedAtMs = finiteClientTs(raw.completedAtMs);
    return {
      item,
      turnId: wrapperTurnId ?? itemTurnId ?? (fallbackTurnId && fallbackTurnId.trim() ? fallbackTurnId.trim() : undefined),
      ...(startedAtMs !== undefined ? { startedAtMs } : {}),
      ...(completedAtMs !== undefined ? { completedAtMs } : {}),
    };
  }
  if (typeof raw.type !== 'string' || !raw.type.trim()) return null;
  const itemTurnId =
    typeof raw.turnId === 'string' && raw.turnId.trim() ? raw.turnId.trim() : undefined;
  return {
    item: raw,
    turnId: itemTurnId ?? (fallbackTurnId && fallbackTurnId.trim() ? fallbackTurnId.trim() : undefined),
  };
}

function convertClientHistoryItem(
  it: unknown,
  ctx: {
    threadId: string;
    turnId: string;
    turnStatus: string;
    turnTs?: number;
    index: number;
    token?: string;
    requireWrapper?: boolean;
  }
): CodexRestoredItem | null {
  const unwrapped = unwrapClientThreadItemEntry(it, ctx.turnId, Boolean(ctx.requireWrapper));
  if (!unwrapped) return null;
  const obj = unwrapped.item;
  const effectiveTurnId = unwrapped.turnId || (ctx.turnId ? ctx.turnId : undefined);
  const itemId =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim()
      : `${ctx.threadId}_${effectiveTurnId || 'turn'}_${ctx.index}`;
  const kind = String(obj.type || '').trim();
  if (!kind) return null;
  const startedAtMs = unwrapped.startedAtMs;
  const completedAtMs = unwrapped.completedAtMs;
  const itemCreatedAt = finiteClientTs(obj.createdAt);
  const itemTs = startedAtMs ?? completedAtMs ?? itemCreatedAt ?? ctx.turnTs;
  const tsFields = {
    ...(itemTs !== undefined ? { timestamp: itemTs } : {}),
    ...(startedAtMs !== undefined ? { startedAtMs } : {}),
    ...(completedAtMs !== undefined ? { completedAtMs } : {}),
  };
  const secrets = ctx.token ? [ctx.token] : [];

  if (kind === 'userMessage') {
    const content = Array.isArray(obj.content) ? obj.content : [];
    const text = content
      .map((c) => {
        if (!isClientPlainRecord(c)) return '';
        if (c.type === 'text' && typeof c.text === 'string') return c.text;
        if (c.type === 'image' || c.type === 'localImage') return '[image attachment]';
        return '';
      })
      .filter(Boolean)
      .join('\n');
    return {
      id: itemId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      role: 'user',
      kind: 'message',
      text,
      status: 'completed',
      ...tsFields,
    };
  }
  if (kind === 'agentMessage') {
    const itemStatus =
      typeof obj.status === 'string' && obj.status.trim()
        ? mapClientTurnStatus(String(obj.status).toLowerCase().trim())
        : mapClientTurnStatus(ctx.turnStatus);
    return {
      id: itemId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      role: 'assistant',
      kind: 'message',
      text: typeof obj.text === 'string' ? obj.text : String(obj.text ?? ''),
      status: itemStatus,
      ...tsFields,
    };
  }
  if (kind === 'commandExecution') {
    const cmdStatus = mapClientCmdStatus(obj.status ?? (ctx.turnStatus === 'interrupted' ? 'interrupted' : undefined));
    const safeCmd = redactSecrets(String(obj.command || ''), secrets);
    const safeOutput = redactSecrets(String(obj.aggregatedOutput || ''), secrets);
    return {
      id: itemId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      role: 'tool',
      kind: 'command',
      text: safeCmd,
      status: cmdStatus,
      ...tsFields,
      command: {
        id: itemId,
        command: safeCmd,
        cwd: typeof obj.cwd === 'string' ? obj.cwd : undefined,
        output: safeOutput,
        status: cmdStatus,
        exitCode: typeof obj.exitCode === 'number' ? obj.exitCode : undefined,
      },
    };
  }
  if (kind === 'fileChange') {
    const changes = Array.isArray(obj.changes)
      ? obj.changes
          .filter((c): c is Record<string, unknown> => isClientPlainRecord(c))
          .map((c) => {
            const rawKind = c.kind;
            const chKind =
              typeof rawKind === 'string'
                ? rawKind
                : isClientPlainRecord(rawKind) && typeof rawKind.type === 'string'
                ? rawKind.type
                : undefined;
            return {
              path: String(c.path || ''),
              kind: chKind,
              diff: typeof c.diff === 'string' ? redactSecrets(c.diff, secrets) : undefined,
            };
          })
          .filter((c) => Boolean(c.path))
      : [];
    const itemStatus =
      typeof obj.status === 'string' && obj.status.trim()
        ? mapClientTurnStatus(String(obj.status).toLowerCase().trim())
        : mapClientTurnStatus(ctx.turnStatus);
    return {
      id: itemId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      role: 'tool',
      kind: 'file_change',
      text: `${changes.length} file change(s)`,
      status: itemStatus,
      ...tsFields,
      changes,
    };
  }
  if (kind === 'webSearch') {
    const rawResults = Array.isArray(obj.results) ? obj.results : [];
    const results = rawResults
      .filter((r): r is Record<string, unknown> => isClientPlainRecord(r))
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
    const wsRaw = String(obj.status || 'completed').toLowerCase();
    const wsStatus =
      wsRaw === 'failed'
        ? ('failed' as const)
        : wsRaw === 'inprogress' || wsRaw === 'in_progress'
        ? ('inProgress' as const)
        : ('completed' as const);
    return {
      id: itemId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      role: 'tool',
      kind: 'web_search',
      text: typeof obj.query === 'string' ? `Web search: ${obj.query}` : 'Web search',
      status: wsStatus === 'failed' ? 'failed' : wsStatus === 'inProgress' ? 'running' : 'completed',
      ...tsFields,
      webSearch: {
        id: itemId,
        threadId: ctx.threadId,
        turnId: effectiveTurnId,
        query: typeof obj.query === 'string' ? obj.query : undefined,
        status: wsStatus,
        results,
        ...(itemTs !== undefined ? { timestamp: itemTs } : {}),
      },
    };
  }
  if (kind === 'collabAgentToolCall') {
    const receiverThreadIds = Array.isArray(obj.receiverThreadIds)
      ? obj.receiverThreadIds.map((v) => String(v))
      : [];
    const subRaw = String(obj.status || '').toLowerCase();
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
    return {
      id: itemId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      role: 'tool',
      kind: 'subagent',
      text: typeof obj.prompt === 'string' ? obj.prompt : `Subagent: ${String(obj.tool || 'call')}`,
      status: itemStatus,
      ...tsFields,
      subagent: {
        id: itemId,
        action: (['spawnAgent', 'sendInput', 'wait', 'closeAgent', 'resumeAgent'].includes(String(obj.tool || ''))
          ? String(obj.tool)
          : 'unknown') as 'spawnAgent' | 'sendInput' | 'wait' | 'closeAgent' | 'resumeAgent' | 'unknown',
        parentThreadId: typeof obj.senderThreadId === 'string' ? obj.senderThreadId : ctx.threadId,
        turnId: effectiveTurnId,
        receiverThreadIds,
        task: typeof obj.prompt === 'string' ? obj.prompt : undefined,
        status: subStatus,
        agentStates: [],
        result: typeof obj.result === 'string' ? obj.result : undefined,
        ...(itemTs !== undefined ? { updatedAt: itemTs } : {}),
      },
    };
  }
  return null;
}

export async function codexReadThreadMetadata(
  bridge: BridgeConfig,
  threadId: string
): Promise<{
  threadId: string;
  title?: string;
  cwd?: string;
  createdAt?: number;
  updatedAt?: number;
}> {
  const res = await codexRpc<{ thread?: Record<string, unknown> }>(bridge, 'thread/read', {
    threadId,
    includeTurns: false,
  });
  const t = res?.thread || {};
  return {
    threadId: String(t.id || threadId),
    title: typeof t.title === 'string' ? t.title : undefined,
    cwd: typeof t.cwd === 'string' ? t.cwd : undefined,
    createdAt: typeof t.createdAt === 'number' ? t.createdAt : undefined,
    updatedAt: typeof t.updatedAt === 'number' ? t.updatedAt : undefined,
  };
}

export async function codexListThreadTurns(
  bridge: BridgeConfig,
  params: {
    threadId: string;
    cursor?: string | null;
    limit?: number;
    sortDirection?: 'asc' | 'desc';
    itemsView?: 'notLoaded' | 'summary' | 'full';
    existingIds?: Set<string>;
    usedCursors?: Set<string>;
    maxItemPages?: number;
    metadata?: { title?: string; cwd?: string; createdAt?: number; updatedAt?: number };
  }
): Promise<CodexConversationSnapshot> {
  if (params.cursor && params.usedCursors?.has(params.cursor)) {
    throw new Error('Pagination cursor replay detected; aborted to prevent duplicate loading loop.');
  }
  const sortDirection: 'asc' | 'desc' = params.sortDirection === 'asc' ? 'asc' : 'desc';
  const itemsView: 'notLoaded' | 'summary' | 'full' =
    params.itemsView === 'notLoaded' || params.itemsView === 'summary' ? params.itemsView : 'full';
  const limit =
    typeof params.limit === 'number' && Number.isFinite(params.limit)
      ? Math.max(1, Math.min(100, Math.floor(params.limit)))
      : 20;

  const res = await codexRpc<{
    data?: unknown[];
    turns?: unknown[];
    nextCursor?: string | null;
    backwardsCursor?: string | null;
    hasMore?: boolean;
  }>(bridge, 'thread/turns/list', {
    threadId: params.threadId,
    cursor: params.cursor ?? null,
    limit,
    sortDirection,
    itemsView,
  });
  if (params.cursor && params.usedCursors) {
    params.usedCursors.add(params.cursor);
  }
  const rawTurns = Array.isArray(res?.data) ? res.data : Array.isArray(res?.turns) ? res.turns : [];
  // Reverse newest-first pages so items render chronologically oldest → newest.
  const orderedTurns = sortDirection === 'desc' ? [...rawTurns].reverse() : [...rawTurns];
  const existingIds = params.existingIds ?? new Set<string>();
  const seen = new Set<string>();
  const items: CodexRestoredItem[] = [];
  const interruptedTurnIds: string[] = [];
  const incompleteItemTurnIds: string[] = [];
  const hydrationWarnings: string[] = [];

  for (const rawTurn of orderedTurns) {
    if (!isClientPlainRecord(rawTurn)) continue;
    const turn = rawTurn;
    const turnId = String(turn.id || '');
    const turnStatus = String(turn.status || '').toLowerCase().trim();
    if (
      (turnStatus === 'interrupted' || turnStatus === 'cancelled' || turnStatus === 'canceled') &&
      turnId &&
      !interruptedTurnIds.includes(turnId)
    ) {
      interruptedTurnIds.push(turnId);
    }
    const turnTs = finiteClientTs(turn.createdAt);
    const turnItems = Array.isArray(turn.items) ? turn.items : [];
    const needsItemHydration =
      Boolean(turnId) &&
      (Boolean(turn.hasMoreItems) ||
        Boolean(turn.itemsTruncated) ||
        (itemsView === 'summary' && turnItems.length === 0));
    let hydratedTurn = false;

    if (needsItemHydration) {
      try {
        const hydrated = await codexListAllThreadItems(bridge, {
          threadId: params.threadId,
          turnId,
          sortDirection: 'asc',
          turnStatus,
          existingIds: new Set([...existingIds, ...seen]),
          maxPages: params.maxItemPages,
        });
        if (hydrated.items.length > 0) {
          for (const it of hydrated.items) {
            if (existingIds.has(it.id) || seen.has(it.id)) continue;
            seen.add(it.id);
            items.push(it);
          }
          hydratedTurn = true;
        }
        if (hydrated.incomplete) {
          if (turnId && !incompleteItemTurnIds.includes(turnId)) incompleteItemTurnIds.push(turnId);
          if (hydrated.warning) hydrationWarnings.push(`Turn ${turnId}: ${hydrated.warning}`);
          // Keep any non-duplicate summary items returned on the turn so nothing is silently lost.
          hydratedTurn = false;
        } else if (!hydratedTurn && turnItems.length > 0) {
          // Hydration returned zero items despite summary items existing; preserve summary items honestly.
          if (turnId && !incompleteItemTurnIds.includes(turnId)) incompleteItemTurnIds.push(turnId);
          hydrationWarnings.push(`Turn ${turnId}: item hydration returned empty data; preserved summary item(s).`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/workspace|approved|mapping|unauthenticated|authenticated|403|401/i.test(msg)) {
          throw err;
        }
        if (turnId && !incompleteItemTurnIds.includes(turnId)) incompleteItemTurnIds.push(turnId);
        hydrationWarnings.push(`Turn ${turnId}: item hydration failed (${msg}); preserved summary item(s).`);
      }
    }

    if (!hydratedTurn) {
      for (let i = 0; i < turnItems.length; i++) {
        const converted = convertClientHistoryItem(turnItems[i], {
          threadId: params.threadId,
          turnId,
          turnStatus,
          turnTs,
          index: i,
          token: bridge.token,
        });
        if (!converted) continue;
        if (existingIds.has(converted.id) || seen.has(converted.id)) continue;
        seen.add(converted.id);
        items.push(converted);
      }
    }
  }

  const nextCursor = typeof res?.nextCursor === 'string' && res.nextCursor.trim() ? res.nextCursor : null;
  const backwardsCursor =
    typeof res?.backwardsCursor === 'string' && res.backwardsCursor.trim() ? res.backwardsCursor : null;
  const hasMore = typeof res?.hasMore === 'boolean' ? res.hasMore : Boolean(nextCursor);

  return {
    threadId: params.threadId,
    ...(params.metadata?.title ? { title: params.metadata.title } : {}),
    ...(params.metadata?.cwd ? { cwd: params.metadata.cwd } : {}),
    ...(params.metadata?.createdAt !== undefined ? { createdAt: params.metadata.createdAt } : {}),
    ...(params.metadata?.updatedAt !== undefined ? { updatedAt: params.metadata.updatedAt } : {}),
    nextCursor,
    backwardsCursor,
    sortDirection,
    hasMore,
    loadedTurnCount: orderedTurns.filter((t) => isClientPlainRecord(t)).length,
    paginationSupported: true,
    ...(incompleteItemTurnIds.length > 0
      ? { incompleteItemTurnIds, itemsIncomplete: true }
      : { itemsIncomplete: false }),
    ...(hydrationWarnings.length > 0 ? { hydrationWarnings } : {}),
    interruptedTurnIds,
    items,
  };
}

export async function codexListThreadItems(
  bridge: BridgeConfig,
  params: {
    threadId: string;
    turnId?: string;
    cursor?: string | null;
    limit?: number;
    sortDirection?: 'asc' | 'desc';
    turnStatus?: string;
    existingIds?: Set<string>;
  }
): Promise<CodexThreadItemsPage> {
  const sortDirection: 'asc' | 'desc' = params.sortDirection === 'desc' ? 'desc' : 'asc';
  const limit =
    typeof params.limit === 'number' && Number.isFinite(params.limit)
      ? Math.max(1, Math.min(100, Math.floor(params.limit)))
      : 50;
  const res = await codexRpc<{
    data?: unknown[];
    items?: unknown[];
    nextCursor?: string | null;
    backwardsCursor?: string | null;
    hasMore?: boolean;
  }>(bridge, 'thread/items/list', {
    threadId: params.threadId,
    ...(params.turnId ? { turnId: params.turnId } : {}),
    cursor: params.cursor ?? null,
    limit,
    sortDirection,
  });
  const rawItems = Array.isArray(res?.data) ? res.data : Array.isArray(res?.items) ? res.items : [];
  const ordered = sortDirection === 'desc' ? [...rawItems].reverse() : [...rawItems];
  const existingIds = params.existingIds ?? new Set<string>();
  const seen = new Set<string>();
  const items: CodexRestoredItem[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const converted = convertClientHistoryItem(ordered[i], {
      threadId: params.threadId,
      turnId: params.turnId || '',
      turnStatus: String(params.turnStatus || '').toLowerCase().trim(),
      index: i,
      token: bridge.token,
      requireWrapper: true,
    });
    if (!converted) continue;
    if (existingIds.has(converted.id) || seen.has(converted.id)) continue;
    seen.add(converted.id);
    items.push(converted);
  }
  const nextCursor = typeof res?.nextCursor === 'string' && res.nextCursor.trim() ? res.nextCursor : null;
  const backwardsCursor =
    typeof res?.backwardsCursor === 'string' && res.backwardsCursor.trim() ? res.backwardsCursor : null;
  const hasMore = typeof res?.hasMore === 'boolean' ? res.hasMore : Boolean(nextCursor);
  return {
    threadId: params.threadId,
    ...(params.turnId ? { turnId: params.turnId } : {}),
    items,
    interruptedTurnIds: params.turnStatus === 'interrupted' && params.turnId ? [params.turnId] : [],
    nextCursor,
    backwardsCursor,
    sortDirection,
    hasMore,
    incomplete: hasMore,
    pagesLoaded: 1,
  };
}

/**
 * Fetches all pages of `thread/items/list` for a thread/turn up to a bounded safety cap.
 * Detects repeated cursors, handles empty pages, deduplicates across pages while preserving
 * chronological order, yields between pages for UI responsiveness, and reports incomplete
 * states honestly without pretending hydration finished.
 */
export async function codexListAllThreadItems(
  bridge: BridgeConfig,
  params: {
    threadId: string;
    turnId?: string;
    cursor?: string | null;
    limit?: number;
    sortDirection?: 'asc' | 'desc';
    turnStatus?: string;
    existingIds?: Set<string>;
    maxPages?: number;
  }
): Promise<CodexThreadItemsPage> {
  const sortDirection: 'asc' | 'desc' = params.sortDirection === 'desc' ? 'desc' : 'asc';
  const maxPages =
    typeof params.maxPages === 'number' && Number.isFinite(params.maxPages)
      ? Math.max(1, Math.min(200, Math.floor(params.maxPages)))
      : 50;
  const seenIds = new Set<string>(params.existingIds ?? []);
  const usedCursors = new Set<string>();
  const collected: CodexRestoredItem[] = [];
  const interruptedSet = new Set<string>(
    params.turnStatus === 'interrupted' && params.turnId ? [params.turnId] : []
  );

  let cursor: string | null = params.cursor ?? null;
  let backwardsCursor: string | null = null;
  let pagesLoaded = 0;

  while (true) {
    if (cursor !== null && usedCursors.has(cursor)) {
      return {
        threadId: params.threadId,
        ...(params.turnId ? { turnId: params.turnId } : {}),
        items: collected,
        interruptedTurnIds: Array.from(interruptedSet),
        nextCursor: cursor,
        backwardsCursor,
        sortDirection,
        hasMore: true,
        incomplete: true,
        stopReason: 'repeated_cursor',
        pagesLoaded,
        warning: 'Pagination cursor repeated during item hydration; stopped to prevent an infinite loop.',
      };
    }
    if (pagesLoaded >= maxPages) {
      return {
        threadId: params.threadId,
        ...(params.turnId ? { turnId: params.turnId } : {}),
        items: collected,
        interruptedTurnIds: Array.from(interruptedSet),
        nextCursor: cursor,
        backwardsCursor,
        sortDirection,
        hasMore: Boolean(cursor),
        incomplete: Boolean(cursor),
        stopReason: cursor ? 'page_limit' : 'complete',
        pagesLoaded,
        ...(cursor
          ? { warning: `Item hydration reached the ${maxPages}-page safety limit; additional items remain.` }
          : {}),
      };
    }

    if (cursor !== null) usedCursors.add(cursor);
    let page: CodexThreadItemsPage;
    try {
      page = await codexListThreadItems(bridge, {
        threadId: params.threadId,
        turnId: params.turnId,
        cursor,
        limit: params.limit,
        sortDirection,
        turnStatus: params.turnStatus,
        existingIds: seenIds,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/workspace|approved|mapping|unauthenticated|authenticated|403|401/i.test(msg)) {
        throw err;
      }
      const isUnsupported = /method not found|-32601|unknown method|unsupported|501/i.test(msg);
      return {
        threadId: params.threadId,
        ...(params.turnId ? { turnId: params.turnId } : {}),
        items: collected,
        interruptedTurnIds: Array.from(interruptedSet),
        nextCursor: cursor,
        backwardsCursor,
        sortDirection,
        hasMore: Boolean(cursor),
        incomplete: true,
        stopReason: isUnsupported ? 'unsupported' : 'error',
        pagesLoaded,
        warning: msg,
      };
    }

    pagesLoaded++;
    if (page.backwardsCursor && !backwardsCursor) backwardsCursor = page.backwardsCursor;
    for (const tid of page.interruptedTurnIds) interruptedSet.add(tid);
    if (page.items.length > 0) {
      for (const it of page.items) seenIds.add(it.id);
      if (sortDirection === 'desc') {
        collected.unshift(...page.items);
      } else {
        collected.push(...page.items);
      }
    }

    const next = page.nextCursor ?? null;
    if (!next) {
      return {
        threadId: params.threadId,
        ...(params.turnId ? { turnId: params.turnId } : {}),
        items: collected,
        interruptedTurnIds: Array.from(interruptedSet),
        nextCursor: null,
        backwardsCursor,
        sortDirection,
        hasMore: false,
        incomplete: false,
        stopReason: 'complete',
        pagesLoaded,
      };
    }
    cursor = next;
    // Yield to keep the UI responsive while restoring long multi-page turns.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

/**
 * Restores the first page of a thread using documented metadata + paginated RPCs:
 * 1) `thread/read` with `includeTurns: false` (metadata only)
 * 2) `thread/turns/list` with `sortDirection: 'desc'` (newest page, ordered chronologically)
 * Never uses deprecated `includeTurns: true` full-history loading in normal flow.
 */
export async function codexReadThread(
  bridge: BridgeConfig,
  threadId: string,
  existingIds: Set<string> = new Set(),
  options?: { limit?: number; cursor?: string | null; usedCursors?: Set<string>; maxItemPages?: number }
): Promise<CodexConversationSnapshot> {
  const metadata = await codexReadThreadMetadata(bridge, threadId);
  return codexListThreadTurns(bridge, {
    threadId: metadata.threadId,
    cursor: options?.cursor ?? null,
    limit: options?.limit ?? 20,
    sortDirection: 'desc',
    itemsView: 'full',
    existingIds,
    usedCursors: options?.usedCursors,
    maxItemPages: options?.maxItemPages,
    metadata,
  });
}

export async function codexReadConfig(bridge: BridgeConfig): Promise<Record<string, unknown>> {
  return codexRpc<Record<string, unknown>>(bridge, 'config/read', { includeLayers: false });
}

export async function codexFetchPlugins(
  _bridge: BridgeConfig
): Promise<{ supported: boolean; plugins: CodexPluginInfo[]; error?: string }> {
  return {
    supported: false,
    plugins: [],
    error:
      'Runtime plugin/list API is under development in Codex App Server and is not available for production use (experimentalApi remains disabled).',
  };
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
