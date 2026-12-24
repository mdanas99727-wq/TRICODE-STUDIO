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
      'Connect your Local Companion Bridge (v3.5.0+) in Settings to use local OpenAI Codex.'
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
        'Update and restart your Local Companion Bridge to v3.5.0+ to enable hardened Codex App Server routes.'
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
    security: CodexSecurityPolicy;
  }
): Promise<{ turnId: string; status: string }> {
  // Send security intent only — the Companion Bridge validates the thread workspace and
  // reconstructs sandboxPolicy + writableRoots strictly server-side.
  const res = await codexRpc<{ turn?: { id?: string; status?: string }; turnId?: string }>(
    bridge,
    'turn/start',
    {
      threadId: params.threadId,
      cwd: params.cwd,
      input: [{ type: 'text', text: params.prompt }],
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
