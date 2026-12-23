import { BridgeConfig } from '../shared/types';
import { formatHttpStatusMessage, redactSecrets, safeReadJson } from './security';
import { recordDiagnostic } from './diagnostics';
import type {
  BridgeDiscoveryResult,
  BridgeExecResult,
  BridgeHeartbeatResult,
  BridgeOutputVerifyResult,
  LocalExecutionTransport,
  LocalProcessInfo,
} from './local/index.js';

export interface BrowseDirEntry {
  name: string;
  path: string;
  isDrive: boolean;
  blocked: boolean;
}

export interface BrowseDirsResponse {
  currentPath: string;
  parentPath: string;
  defaultCwd: string;
  approvedRoots: string[];
  entries: BrowseDirEntry[];
}

function bridgeHeaders(bridge: BridgeConfig): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(bridge.token ? { Authorization: `Bearer ${bridge.token.trim()}` } : {}),
  };
}

function bridgeBase(bridge: BridgeConfig): string {
  return bridge.url.replace(/\/+$/, '');
}

async function safeBridgeJson<T = Record<string, unknown>>(
  res: Response,
  label: string,
  token?: string
): Promise<{ data: T | null; error?: string }> {
  const parsed = await safeReadJson<T & { error?: string }>(res);
  if (!parsed.ok) {
    const err = redactSecrets(parsed.parseError || formatHttpStatusMessage(res.status), [token]);
    recordDiagnostic({ level: 'error', source: `bridge:${label}`, status: res.status, message: err });
    return { data: null, error: err };
  }
  return { data: parsed.data };
}

export interface BridgeHealthResult {
  connected: boolean;
  bridgeVersion?: string;
  deviceName?: string;
  arch?: string;
  uptimeSec?: number;
  capabilities?: string[];
  activeProcessCount?: number;
  os?: string;
  cwd?: string;
  nodeVersion?: string;
  approvedRoots?: string[];
  claudeCliAvailable?: boolean;
  claudeVersion?: string;
  claudeError?: string;
  claudeAuthStatus?: 'logged_in' | 'logged_out' | 'unknown';
  claudeAuthEmail?: string;
  claudeAuthMethod?: string;
  claudeUsesCustomBaseUrl?: boolean;
  claudeCustomBaseOrigin?: string;
  status?: number;
  error?: string;
}

export async function bridgeVerifyHealth(
  bridge: BridgeConfig,
  claudeConfigDir?: string,
  timeoutMs = 6000
): Promise<BridgeHealthResult> {
  const qs = claudeConfigDir ? `?claudeConfigDir=${encodeURIComponent(claudeConfigDir)}` : '';
  try {
    const res = await fetch(`${bridgeBase(bridge)}/health${qs}`, {
      headers: bridge.token ? { Authorization: `Bearer ${bridge.token.trim()}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
    });
    const parsed = await safeReadJson<{
      ok?: boolean;
      bridgeVersion?: string;
      deviceName?: string;
      arch?: string;
      uptimeSec?: number;
      capabilities?: string[];
      activeProcessCount?: number;
      os?: string;
      cwd?: string;
      nodeVersion?: string;
      approvedRoots?: string[];
      claudeCliAvailable?: boolean;
      claudeVersion?: string;
      claudeError?: string;
      claudeAuthStatus?: 'logged_in' | 'logged_out' | 'unknown';
      claudeAuthEmail?: string;
      claudeAuthMethod?: string;
      claudeUsesCustomBaseUrl?: boolean;
      claudeCustomBaseOrigin?: string;
      error?: string;
    }>(res);
    const data = parsed.data || {};
    if (res.ok && data.ok) {
      return {
        connected: true,
        bridgeVersion: data.bridgeVersion,
        deviceName: data.deviceName,
        arch: data.arch,
        uptimeSec: data.uptimeSec,
        capabilities: Array.isArray(data.capabilities) ? data.capabilities : undefined,
        activeProcessCount: typeof data.activeProcessCount === 'number' ? data.activeProcessCount : undefined,
        os: data.os,
        cwd: data.cwd,
        nodeVersion: data.nodeVersion,
        approvedRoots: Array.isArray(data.approvedRoots) ? data.approvedRoots : undefined,
        claudeCliAvailable: Boolean(data.claudeCliAvailable),
        claudeVersion: data.claudeVersion,
        claudeError: data.claudeError,
        claudeAuthStatus: data.claudeAuthStatus || 'unknown',
        claudeAuthEmail: data.claudeAuthEmail,
        claudeAuthMethod: data.claudeAuthMethod,
        claudeUsesCustomBaseUrl: Boolean(data.claudeUsesCustomBaseUrl),
        claudeCustomBaseOrigin: data.claudeCustomBaseOrigin,
      };
    }
    return {
      connected: false,
      status: res.status,
      error: redactSecrets(data.error || parsed.parseError || `Bridge rejected connection (HTTP ${res.status}).`, [bridge.token]),
    };
  } catch (err) {
    return {
      connected: false,
      error: redactSecrets(err instanceof Error ? err.message : 'Could not reach Local Companion Bridge.', [bridge.token]),
    };
  }
}

export async function bridgeBrowseDirs(
  bridge: BridgeConfig,
  dirPath = ''
): Promise<BrowseDirsResponse> {
  const qs = dirPath ? `?path=${encodeURIComponent(dirPath)}` : '';
  const res = await fetch(`${bridgeBase(bridge)}/fs/browse-dirs${qs}`, {
    headers: bridgeHeaders(bridge),
    signal: AbortSignal.timeout(10000),
  });
  const { data, error } = await safeBridgeJson<BrowseDirsResponse & { error?: string }>(res, 'browse-dirs', bridge.token);
  if (!res.ok || !data) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to browse directories (${res.status})`);
  return data;
}

export async function bridgeApproveRoot(
  bridge: BridgeConfig,
  folderPath: string,
  createIfMissing = false
): Promise<{ root: string; roots: string[] }> {
  const res = await fetch(`${bridgeBase(bridge)}/roots/add`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ path: folderPath, createIfMissing }),
    signal: AbortSignal.timeout(10000),
  });
  const { data, error } = await safeBridgeJson<{ root: string; roots: string[]; error?: string }>(res, 'roots/add', bridge.token);
  if (!res.ok || !data) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to approve folder (${res.status})`);
  return data;
}

export async function bridgeRemoveRoot(
  bridge: BridgeConfig,
  folderPath: string
): Promise<string[]> {
  const res = await fetch(`${bridgeBase(bridge)}/roots/remove`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ path: folderPath }),
    signal: AbortSignal.timeout(10000),
  });
  const { data, error } = await safeBridgeJson<{ roots?: string[]; error?: string }>(res, 'roots/remove', bridge.token);
  if (!res.ok || !data) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to remove root (${res.status})`);
  return (data.roots || []) as string[];
}

export async function bridgeMkdir(
  bridge: BridgeConfig,
  folderPath: string,
  root?: string
): Promise<string> {
  const res = await fetch(`${bridgeBase(bridge)}/fs/mkdir`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ path: folderPath, root }),
    signal: AbortSignal.timeout(10000),
  });
  const { data, error } = await safeBridgeJson<{ path?: string; error?: string }>(res, 'fs/mkdir', bridge.token);
  if (!res.ok || !data) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to create folder (${res.status})`);
  return String(data.path || folderPath);
}

export async function bridgeListFiles(bridge: BridgeConfig, root?: string): Promise<string[]> {
  const qs = root ? `?root=${encodeURIComponent(root)}` : '';
  const res = await fetch(`${bridgeBase(bridge)}/fs/list${qs}`, {
    headers: bridgeHeaders(bridge),
    signal: AbortSignal.timeout(15000),
  });
  const { data, error } = await safeBridgeJson<{ files?: string[]; error?: string }>(res, 'fs/list', bridge.token);
  if (!res.ok || !data) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to list files (${res.status})`);
  return (data.files || []) as string[];
}

export async function bridgeReadFile(
  bridge: BridgeConfig,
  filePath: string,
  root?: string
): Promise<string> {
  const res = await fetch(`${bridgeBase(bridge)}/fs/read`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ path: filePath, root }),
    signal: AbortSignal.timeout(15000),
  });
  const { data, error } = await safeBridgeJson<{ content?: string; error?: string }>(res, 'fs/read', bridge.token);
  if (!res.ok || !data) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to read ${filePath}`);
  return String(data.content ?? '');
}

export async function bridgeWriteFile(
  bridge: BridgeConfig,
  filePath: string,
  content: string,
  root?: string
): Promise<void> {
  const res = await fetch(`${bridgeBase(bridge)}/fs/write`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ path: filePath, content, root }),
    signal: AbortSignal.timeout(15000),
  });
  const { data, error } = await safeBridgeJson<{ error?: string }>(res, 'fs/write', bridge.token);
  if (!res.ok) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to write ${filePath}`);
}

export async function bridgeRenameEntry(
  bridge: BridgeConfig,
  from: string,
  to: string,
  root?: string
): Promise<void> {
  const res = await fetch(`${bridgeBase(bridge)}/fs/rename`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ from, to, root }),
    signal: AbortSignal.timeout(15000),
  });
  const { data, error } = await safeBridgeJson<{ error?: string }>(res, 'fs/rename', bridge.token);
  if (!res.ok) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to rename ${from}`);
}

export async function bridgeDeleteEntry(
  bridge: BridgeConfig,
  filePath: string,
  root?: string
): Promise<void> {
  const res = await fetch(`${bridgeBase(bridge)}/fs/delete`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ path: filePath, root }),
    signal: AbortSignal.timeout(15000),
  });
  const { data, error } = await safeBridgeJson<{ error?: string }>(res, 'fs/delete', bridge.token);
  if (!res.ok) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to delete ${filePath}`);
}

export async function bridgeOpenTerminal(
  bridge: BridgeConfig,
  opts: {
    root: string;
    action: 'terminal' | 'claude' | 'reveal';
    permissionMode?: string;
    addDirs?: string[];
    continueSession?: boolean;
  }
): Promise<{ ok: boolean; message?: string }> {
  const res = await fetch(`${bridgeBase(bridge)}/terminal/open`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(opts),
    signal: AbortSignal.timeout(10000),
  });
  const { data, error } = await safeBridgeJson<{ ok: boolean; message?: string; error?: string }>(res, 'terminal/open', bridge.token);
  if (!res.ok || !data) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to open ${opts.action}`);
  return data;
}

export async function bridgeExecQuick(
  bridge: BridgeConfig,
  command: string,
  root?: string
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const res = await fetch(`${bridgeBase(bridge)}/tool/exec`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ command, root, stream: false }),
    signal: AbortSignal.timeout(35000),
  });
  const { data, error } = await safeBridgeJson<{ stdout?: string; stderr?: string; exitCode?: number; error?: string }>(res, 'tool/exec', bridge.token);
  if (!res.ok || !data) return { stdout: '', stderr: error || redactSecrets(data?.error, [bridge.token]) || 'Exec failed', exitCode: 1 };
  return {
    stdout: String(data.stdout || ''),
    stderr: String(data.stderr || ''),
    exitCode: Number(data.exitCode ?? 0),
  };
}

export async function bridgeListTree(
  bridge: BridgeConfig,
  root?: string,
  includeHeavy = false
): Promise<{ files: string[]; nodes: import('../shared/types').FsTreeNode[] }> {
  const params = new URLSearchParams();
  if (root) params.set('root', root);
  if (includeHeavy) params.set('includeHeavy', '1');
  const qs = params.toString() ? `?${params.toString()}` : '';
  const res = await fetch(`${bridgeBase(bridge)}/fs/list${qs}`, {
    headers: bridgeHeaders(bridge),
    signal: AbortSignal.timeout(15000),
  });
  const { data, error } = await safeBridgeJson<{ files?: string[]; nodes?: import('../shared/types').FsTreeNode[]; error?: string }>(res, 'fs/list', bridge.token);
  if (!res.ok || !data) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to list files (${res.status})`);
  return {
    files: (data.files || []) as string[],
    nodes: (data.nodes || []) as import('../shared/types').FsTreeNode[],
  };
}

export async function bridgeScanExtensions(
  bridge: BridgeConfig,
  root?: string,
  claudeConfigDir?: string
): Promise<import('../shared/types').ExtensionScanResult> {
  const params = new URLSearchParams();
  if (root) params.set('root', root);
  if (claudeConfigDir) params.set('claudeConfigDir', claudeConfigDir);
  const qs = params.toString() ? `?${params.toString()}` : '';
  const res = await fetch(`${bridgeBase(bridge)}/claude-ext/scan${qs}`, {
    headers: bridgeHeaders(bridge),
    signal: AbortSignal.timeout(15000),
  });
  const { data, error } = await safeBridgeJson<import('../shared/types').ExtensionScanResult & { error?: string }>(res, 'claude-ext/scan', bridge.token);
  if (!res.ok || !data) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to scan extensions (${res.status})`);
  return data;
}

export async function bridgePluginAction(
  bridge: BridgeConfig,
  payload: {
    action: 'list' | 'validate' | 'enable' | 'disable' | 'install' | 'uninstall' | 'update' | 'marketplace';
    subAction?: 'list' | 'add' | 'remove' | 'update';
    target?: string;
    scope?: 'user' | 'project' | 'local';
    claudeConfigDir?: string;
  }
): Promise<{ ok: boolean; stdout: string; error?: string; data?: unknown }> {
  const res = await fetch(`${bridgeBase(bridge)}/claude-ext/plugin`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  const { data, error } = await safeBridgeJson<{ ok?: boolean; stdout?: string; error?: string; data?: unknown }>(res, 'claude-ext/plugin', bridge.token);
  return {
    ok: Boolean(data?.ok),
    stdout: String(data?.stdout || ''),
    error: error || (data?.error ? redactSecrets(data.error, [bridge.token]) : undefined),
    data: data?.data,
  };
}

export async function bridgeLaunchClaudeLogin(
  bridge: BridgeConfig,
  claudeConfigDir?: string
): Promise<{ ok: boolean; message?: string; error?: string }> {
  const res = await fetch(`${bridgeBase(bridge)}/claude-ext/login-terminal`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ claudeConfigDir }),
    signal: AbortSignal.timeout(10000),
  });
  const { data, error } = await safeBridgeJson<{ ok?: boolean; message?: string; error?: string }>(res, 'claude-ext/login-terminal', bridge.token);
  if (!res.ok || !data) return { ok: false, error: error || redactSecrets(data?.error, [bridge.token]) || `Failed to launch login terminal (${res.status})` };
  return { ok: true, message: data.message };
}

export interface ValidateExtPathResponse {
  ok: boolean;
  resolvedPath: string;
  exists: boolean;
  isDirectory: boolean;
  blocked: boolean;
  approved: boolean;
  readable: boolean;
  skillCountEstimate?: number;
  approvedRoots?: string[];
  error?: string;
}

export async function bridgeValidateExtPath(
  bridge: BridgeConfig,
  folderPath: string,
  approveIfValid = false
): Promise<ValidateExtPathResponse> {
  const res = await fetch(`${bridgeBase(bridge)}/ext/validate-path`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ path: folderPath, approve: approveIfValid }),
    signal: AbortSignal.timeout(12000),
  });
  const { data, error } = await safeBridgeJson<ValidateExtPathResponse>(res, 'ext/validate-path', bridge.token);
  if (!data) {
    return {
      ok: false,
      resolvedPath: folderPath,
      exists: false,
      isDirectory: false,
      blocked: false,
      approved: false,
      readable: false,
      error: error || `Path validation failed (${res.status})`,
    };
  }
  return {
    ...data,
    error: data.error ? redactSecrets(data.error, [bridge.token]) : error,
  };
}

export async function bridgeScanExtLibrary(
  bridge: BridgeConfig,
  payload: {
    root: string;
    sourceLibrary: import('../shared/types').SkillSourceLibrary;
    maxDepth?: number;
    maxFiles?: number;
  },
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<import('../shared/types').ExtLibraryScanResult> {
  const timeoutSignal = AbortSignal.timeout(options?.timeoutMs ?? 60000);
  const combinedSignal =
    options?.signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([options.signal, timeoutSignal])
      : options?.signal || timeoutSignal;
  const res = await fetch(`${bridgeBase(bridge)}/ext/scan-library`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: combinedSignal,
  });
  const { data, error } = await safeBridgeJson<import('../shared/types').ExtLibraryScanResult & { error?: string }>(res, 'ext/scan-library', bridge.token);
  if (!res.ok || !data) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Library scan failed (${res.status})`);
  return data;
}

export async function bridgeReadExtResource(
  bridge: BridgeConfig,
  root: string,
  resourcePath: string
): Promise<{ path: string; content: string; size: number; mtimeMs?: number }> {
  const res = await fetch(`${bridgeBase(bridge)}/ext/read-resource`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ root, path: resourcePath }),
    signal: AbortSignal.timeout(15000),
  });
  const { data, error } = await safeBridgeJson<{ path?: string; content?: string; size?: number; mtimeMs?: number; error?: string }>(res, 'ext/read-resource', bridge.token);
  if (!res.ok || !data) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to read resource (${res.status})`);
  return {
    path: String(data.path || resourcePath),
    content: String(data.content || ''),
    size: Number(data.size || 0),
    mtimeMs: data.mtimeMs,
  };
}

export async function bridgeImportCopySkill(
  bridge: BridgeConfig,
  payload: { sourceRoot: string; destRoot: string; sourceDir: string; slug: string }
): Promise<{ ok: boolean; copiedTo: string; skillFile: string; filesCopied?: number; skippedSymlinks?: number; skippedLargeFiles?: number }> {
  const res = await fetch(`${bridgeBase(bridge)}/ext/import-copy`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000),
  });
  const { data, error } = await safeBridgeJson<{
    ok?: boolean;
    copiedTo?: string;
    skillFile?: string;
    filesCopied?: number;
    skippedSymlinks?: number;
    skippedLargeFiles?: number;
    error?: string;
  }>(res, 'ext/import-copy', bridge.token);
  if (!res.ok || !data || !data.ok) throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Failed to copy skill (${res.status})`);
  return {
    ok: true,
    copiedTo: String(data.copiedTo || ''),
    skillFile: String(data.skillFile || ''),
    filesCopied: data.filesCopied,
    skippedSymlinks: data.skippedSymlinks,
    skippedLargeFiles: data.skippedLargeFiles,
  };
}

export async function bridgeExecHook(
  bridge: BridgeConfig,
  payload: { root: string; command: string; stdinJson: string; timeoutMs?: number }
): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut?: boolean }> {
  const res = await fetch(`${bridgeBase(bridge)}/ext/hook-exec`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout((payload.timeoutMs || 15000) + 5000),
  });
  const { data, error } = await safeBridgeJson<{ exitCode?: number; stdout?: string; stderr?: string; timedOut?: boolean; error?: string }>(res, 'ext/hook-exec', bridge.token);
  if (!res.ok || !data) {
    return { exitCode: 1, stdout: '', stderr: error || redactSecrets(data?.error, [bridge.token]) || 'Hook execution failed' };
  }
  return {
    exitCode: Number(data.exitCode ?? 0),
    stdout: String(data.stdout || ''),
    stderr: String(data.stderr || ''),
    timedOut: Boolean(data.timedOut),
  };
}

export async function bridgeProbeMcp(
  bridge: BridgeConfig,
  payload: {
    serverId?: string;
    trusted: boolean;
    transport: string;
    command?: string;
    args?: string[];
    url?: string;
    root?: string;
  }
): Promise<{
  ok: boolean;
  status?: import('../shared/types').McpConnectionStatus;
  error?: string;
  sessionId?: string;
  protocolVersion?: string;
  serverVersion?: string;
  capabilities?: Record<string, unknown>;
  tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
  resources?: Array<{ uri: string; name: string; description?: string; mimeType?: string }>;
  resourceTemplates?: Array<{ uriTemplate?: string; uri?: string; name: string; description?: string; mimeType?: string }>;
  prompts?: Array<{ name: string; description?: string; arguments?: Array<{ name: string; description?: string; required?: boolean }> }>;
}> {
  const res = await fetch(`${bridgeBase(bridge)}/ext/mcp-probe`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(18000),
  });
  const { data, error } = await safeBridgeJson<{
    ok?: boolean;
    status?: import('../shared/types').McpConnectionStatus;
    error?: string;
    sessionId?: string;
    protocolVersion?: string;
    serverVersion?: string;
    capabilities?: Record<string, unknown>;
    tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
    resources?: Array<{ uri: string; name: string; description?: string; mimeType?: string }>;
    resourceTemplates?: Array<{ uriTemplate?: string; uri?: string; name: string; description?: string; mimeType?: string }>;
    prompts?: Array<{ name: string; description?: string; arguments?: Array<{ name: string; description?: string; required?: boolean }> }>;
  }>(res, 'ext/mcp-probe', bridge.token);
  if (!res.ok || !data) {
    return { ok: false, status: 'error', error: error || redactSecrets(data?.error, [bridge.token]) || 'MCP probe failed' };
  }
  return {
    ok: Boolean(data.ok),
    status: data.status,
    error: data.error ? redactSecrets(data.error, [bridge.token]) : undefined,
    sessionId: data.sessionId,
    protocolVersion: data.protocolVersion,
    serverVersion: data.serverVersion,
    capabilities: data.capabilities,
    tools: data.tools || [],
    resources: data.resources || [],
    resourceTemplates: data.resourceTemplates || [],
    prompts: data.prompts || [],
  };
}

export async function bridgeCallMcpTool(
  bridge: BridgeConfig,
  payload: {
    serverId?: string;
    trusted: boolean;
    transport: string;
    command?: string;
    argsList?: string[];
    url?: string;
    sessionId?: string;
    root?: string;
    toolName: string;
    args: Record<string, unknown>;
    timeoutMs?: number;
  },
  signal?: AbortSignal
): Promise<{
  ok: boolean;
  isError?: boolean;
  content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: Record<string, unknown>;
  error?: string;
}> {
  const res = await fetch(`${bridgeBase(bridge)}/ext/mcp-call`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: signal || AbortSignal.timeout(payload.timeoutMs || 22000),
  });
  const { data, error } = await safeBridgeJson<{
    ok?: boolean;
    isError?: boolean;
    content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
    structuredContent?: Record<string, unknown>;
    error?: string;
  }>(res, 'ext/mcp-call', bridge.token);
  if (!res.ok || !data) {
    return { ok: false, isError: true, error: error || 'MCP tool call failed' };
  }
  return {
    ok: Boolean(data.ok),
    isError: Boolean(data.isError),
    content: data.content,
    structuredContent: data.structuredContent,
    error: data.error ? redactSecrets(data.error, [bridge.token]) : undefined,
  };
}

export async function bridgeReadMcpResource(
  bridge: BridgeConfig,
  payload: { serverId?: string; trusted: boolean; transport: string; url?: string; sessionId?: string; uri: string }
): Promise<{ ok: boolean; contents?: Array<{ uri: string; mimeType?: string; text?: string }>; error?: string }> {
  const res = await fetch(`${bridgeBase(bridge)}/ext/mcp-resource`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  const { data, error } = await safeBridgeJson<{
    ok?: boolean;
    contents?: Array<{ uri: string; mimeType?: string; text?: string }>;
    error?: string;
  }>(res, 'ext/mcp-resource', bridge.token);
  if (!res.ok || !data) return { ok: false, error: error || 'Failed to read MCP resource' };
  return { ok: Boolean(data.ok), contents: data.contents || [], error: data.error ? redactSecrets(data.error, [bridge.token]) : undefined };
}

export async function bridgeGetMcpPrompt(
  bridge: BridgeConfig,
  payload: { serverId?: string; trusted: boolean; transport: string; url?: string; sessionId?: string; name: string; arguments?: Record<string, unknown> }
): Promise<{ ok: boolean; description?: string; messages?: Array<{ role: string; content: unknown }>; error?: string }> {
  const res = await fetch(`${bridgeBase(bridge)}/ext/mcp-prompt`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  const { data, error } = await safeBridgeJson<{
    ok?: boolean;
    description?: string;
    messages?: Array<{ role: string; content: unknown }>;
    error?: string;
  }>(res, 'ext/mcp-prompt', bridge.token);
  if (!res.ok || !data) return { ok: false, error: error || 'Failed to retrieve MCP prompt' };
  return { ok: Boolean(data.ok), description: data.description, messages: data.messages || [], error: data.error ? redactSecrets(data.error, [bridge.token]) : undefined };
}

export async function bridgeDisconnectMcp(
  bridge: BridgeConfig,
  payload: { serverId?: string; command?: string }
): Promise<{ ok: boolean; disconnected?: boolean }> {
  const res = await fetch(`${bridgeBase(bridge)}/ext/mcp-disconnect`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(5000),
  });
  const { data } = await safeBridgeJson<{ ok?: boolean; disconnected?: boolean }>(res, 'ext/mcp-disconnect', bridge.token);
  return { ok: Boolean(data?.ok), disconnected: Boolean(data?.disconnected) };
}

export async function bridgeCheckDeps(
  bridge: BridgeConfig
): Promise<Record<string, { available: boolean; version?: string; detail?: string }>> {
  const res = await fetch(`${bridgeBase(bridge)}/ext/deps`, {
    headers: bridgeHeaders(bridge),
    signal: AbortSignal.timeout(12000),
  });
  const { data, error } = await safeBridgeJson<{
    ok?: boolean;
    statuses?: Record<string, { available: boolean; version?: string; detail?: string }>;
    error?: string;
  }>(res, 'ext/deps', bridge.token);
  if (!res.ok || !data?.statuses) {
    throw new Error(error || redactSecrets(data?.error, [bridge.token]) || `Dependency check failed (${res.status})`);
  }
  return data.statuses;
}

// ---------- Phase 10 — Companion Bridge v3 Toolchain & Extended FS API ----------

export async function bridgeHeartbeat(bridge: BridgeConfig, timeoutMs = 4000): Promise<BridgeHeartbeatResult> {
  try {
    const res = await fetch(`${bridgeBase(bridge)}/heartbeat`, {
      headers: bridgeHeaders(bridge),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const { data, error } = await safeBridgeJson<BridgeHeartbeatResult & { error?: string }>(res, 'heartbeat', bridge.token);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: error || data?.error || `Heartbeat failed (${res.status})` };
    }
    return data;
  } catch (err) {
    return {
      ok: false,
      error: redactSecrets(err instanceof Error ? err.message : 'Bridge heartbeat failed', [bridge.token]),
    };
  }
}

export async function bridgeDiscoverTools(
  bridge: BridgeConfig,
  payload: {
    root?: string;
    overrides?: Record<string, string>;
    probeBlenderCapabilities?: boolean;
    toolIds?: string[];
  } = {}
): Promise<BridgeDiscoveryResult> {
  try {
    const res = await fetch(`${bridgeBase(bridge)}/tools/discover`, {
      method: 'POST',
      headers: bridgeHeaders(bridge),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(25000),
    });
    const { data, error } = await safeBridgeJson<BridgeDiscoveryResult & { error?: string }>(res, 'tools/discover', bridge.token);
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        tools: [],
        pythonVenvs: [],
        error: error || data?.error || `Tool discovery failed (${res.status}). Ensure Bridge v3 is running.`,
      };
    }
    return {
      ...data,
      tools: Array.isArray(data.tools) ? data.tools : [],
      pythonVenvs: Array.isArray(data.pythonVenvs) ? data.pythonVenvs : [],
    };
  } catch (err) {
    return {
      ok: false,
      tools: [],
      pythonVenvs: [],
      error: redactSecrets(err instanceof Error ? err.message : 'Tool discovery request failed', [bridge.token]),
    };
  }
}

export async function bridgeListProcesses(
  bridge: BridgeConfig
): Promise<{ ok: boolean; processes: LocalProcessInfo[]; error?: string }> {
  try {
    const res = await fetch(`${bridgeBase(bridge)}/processes`, {
      headers: bridgeHeaders(bridge),
      signal: AbortSignal.timeout(5000),
    });
    const { data, error } = await safeBridgeJson<{ ok?: boolean; processes?: LocalProcessInfo[]; error?: string }>(
      res,
      'processes',
      bridge.token
    );
    if (!res.ok || !data?.ok) {
      return { ok: false, processes: [], error: error || data?.error || `Failed to list processes (${res.status})` };
    }
    return { ok: true, processes: Array.isArray(data.processes) ? data.processes : [] };
  } catch (err) {
    return { ok: false, processes: [], error: redactSecrets(err instanceof Error ? err.message : 'Failed to list processes', [bridge.token]) };
  }
}

export async function bridgeCancelProcess(
  bridge: BridgeConfig,
  processId: string
): Promise<{ ok: boolean; cancelled: boolean; error?: string }> {
  try {
    const res = await fetch(`${bridgeBase(bridge)}/processes/cancel`, {
      method: 'POST',
      headers: bridgeHeaders(bridge),
      body: JSON.stringify({ processId }),
      signal: AbortSignal.timeout(6000),
    });
    const { data, error } = await safeBridgeJson<{ ok?: boolean; cancelled?: boolean; error?: string }>(
      res,
      'processes/cancel',
      bridge.token
    );
    if (!res.ok || !data?.ok) {
      return { ok: false, cancelled: false, error: error || data?.error || 'Cancel request failed' };
    }
    return { ok: true, cancelled: Boolean(data.cancelled) };
  } catch (err) {
    return { ok: false, cancelled: false, error: redactSecrets(err instanceof Error ? err.message : 'Cancel request failed', [bridge.token]) };
  }
}

export async function bridgeExecStructuredTool(
  bridge: BridgeConfig,
  payload: {
    toolId: string;
    executablePath: string;
    args: string[];
    cwd?: string;
    root?: string;
    env?: Record<string, string>;
    stdin?: string;
    timeoutMs?: number;
    stream?: boolean;
    processId?: string;
  },
  callbacks?: {
    onStart?: (info: { processId: string; pid: number }) => void;
    onStdout?: (chunk: string) => void;
    onStderr?: (chunk: string) => void;
  },
  signal?: AbortSignal
): Promise<BridgeExecResult> {
  const startedAt = Date.now();
  const processId = payload.processId || `proc_${Date.now().toString(36)}`;
  const wantStream = Boolean(payload.stream);

  const res = await fetch(`${bridgeBase(bridge)}/tools/exec`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify({ ...payload, processId }),
    signal: signal || AbortSignal.timeout(Math.min((payload.timeoutMs || 30000) + 5000, 610000)),
  });

  if (!res.ok) {
    const { data, error } = await safeBridgeJson<{ error?: string }>(res, 'tools/exec', bridge.token);
    return {
      ok: false,
      processId,
      toolId: payload.toolId,
      exitCode: -1,
      stdout: '',
      stderr: '',
      timedOut: false,
      cancelled: false,
      durationMs: Date.now() - startedAt,
      error: error || data?.error || `Execution rejected (${res.status})`,
    };
  }

  if (wantStream && res.body && res.headers.get('content-type')?.includes('text/event-stream')) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let stdout = '';
    let stderr = '';
    let pid = 0;
    let exitCode = -1;
    let ok = false;
    let timedOut = false;
    let cancelled = false;
    let error: string | undefined;
    let durationMs = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';
      for (const part of parts) {
        const line = part.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        try {
          const evt = JSON.parse(line.slice(5).trim()) as {
            type: string;
            processId?: string;
            pid?: number;
            text?: string;
            ok?: boolean;
            exitCode?: number;
            timedOut?: boolean;
            cancelled?: boolean;
            durationMs?: number;
            error?: string;
          };
          if (evt.type === 'start') {
            pid = evt.pid || 0;
            callbacks?.onStart?.({ processId: evt.processId || processId, pid });
          } else if (evt.type === 'stdout' && evt.text) {
            stdout += evt.text;
            callbacks?.onStdout?.(evt.text);
          } else if (evt.type === 'stderr' && evt.text) {
            stderr += evt.text;
            callbacks?.onStderr?.(evt.text);
          } else if (evt.type === 'exit') {
            ok = Boolean(evt.ok);
            exitCode = typeof evt.exitCode === 'number' ? evt.exitCode : -1;
            timedOut = Boolean(evt.timedOut);
            cancelled = Boolean(evt.cancelled);
            durationMs = evt.durationMs || Date.now() - startedAt;
            error = evt.error;
          }
        } catch {
          // Ignore malformed chunk
        }
      }
    }

    return {
      ok,
      processId,
      pid,
      toolId: payload.toolId,
      exitCode,
      stdout: redactSecrets(stdout, [bridge.token]),
      stderr: redactSecrets(stderr, [bridge.token]),
      timedOut,
      cancelled,
      durationMs: durationMs || Date.now() - startedAt,
      error: error ? redactSecrets(error, [bridge.token]) : undefined,
    };
  }

  const { data, error } = await safeBridgeJson<BridgeExecResult & { error?: string }>(res, 'tools/exec', bridge.token);
  if (!data) {
    return {
      ok: false,
      processId,
      toolId: payload.toolId,
      exitCode: -1,
      stdout: '',
      stderr: '',
      timedOut: false,
      cancelled: false,
      durationMs: Date.now() - startedAt,
      error: error || 'Invalid response from /tools/exec',
    };
  }
  return {
    ...data,
    stdout: redactSecrets(data.stdout || '', [bridge.token]),
    stderr: redactSecrets(data.stderr || '', [bridge.token]),
    error: data.error ? redactSecrets(data.error, [bridge.token]) : undefined,
  };
}

export async function bridgeVerifyOutput(
  bridge: BridgeConfig,
  payload: { root?: string; outputPath: string }
): Promise<BridgeOutputVerifyResult> {
  const res = await fetch(`${bridgeBase(bridge)}/tools/verify-output`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
  const { data, error } = await safeBridgeJson<BridgeOutputVerifyResult & { error?: string }>(
    res,
    'tools/verify-output',
    bridge.token
  );
  if (!res.ok || !data?.ok) {
    return { ok: false, exists: false, isFile: false, size: 0, error: error || data?.error || 'Output verify failed' };
  }
  return data;
}

export async function bridgeFsStat(
  bridge: BridgeConfig,
  payload: { root?: string; path: string }
): Promise<{
  ok: boolean;
  exists: boolean;
  path?: string;
  isFile?: boolean;
  isDirectory?: boolean;
  size?: number;
  mtimeMs?: number;
  ctimeMs?: number;
  readonly?: boolean;
  error?: string;
}> {
  const res = await fetch(`${bridgeBase(bridge)}/fs/stat`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
  const { data, error } = await safeBridgeJson<{
    ok?: boolean;
    exists?: boolean;
    path?: string;
    isFile?: boolean;
    isDirectory?: boolean;
    size?: number;
    mtimeMs?: number;
    ctimeMs?: number;
    readonly?: boolean;
    error?: string;
  }>(res, 'fs/stat', bridge.token);
  if (!res.ok || !data?.ok) return { ok: false, exists: false, error: error || data?.error || 'fs/stat failed' };
  return { ...data, ok: true, exists: Boolean(data.exists) };
}

export async function bridgeFsSearch(
  bridge: BridgeConfig,
  payload: { root?: string; query: string; includeContent?: boolean; maxResults?: number }
): Promise<{
  ok: boolean;
  matches: Array<{ path: string; matchType: 'filename' | 'content'; line?: number; snippet?: string }>;
  scannedFiles: number;
  truncated: boolean;
  error?: string;
}> {
  const res = await fetch(`${bridgeBase(bridge)}/fs/search`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  const { data, error } = await safeBridgeJson<{
    ok?: boolean;
    matches?: Array<{ path: string; matchType: 'filename' | 'content'; line?: number; snippet?: string }>;
    scannedFiles?: number;
    truncated?: boolean;
    error?: string;
  }>(res, 'fs/search', bridge.token);
  if (!res.ok || !data?.ok) {
    return { ok: false, matches: [], scannedFiles: 0, truncated: false, error: error || data?.error || 'fs/search failed' };
  }
  return {
    ok: true,
    matches: data.matches || [],
    scannedFiles: data.scannedFiles || 0,
    truncated: Boolean(data.truncated),
  };
}

export async function bridgeFsMove(
  bridge: BridgeConfig,
  payload: { root?: string; from: string; to: string; destRoot?: string; overwrite?: boolean }
): Promise<{ ok: boolean; from?: string; to?: string; error?: string }> {
  const res = await fetch(`${bridgeBase(bridge)}/fs/move`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  const { data, error } = await safeBridgeJson<{ ok?: boolean; from?: string; to?: string; error?: string }>(
    res,
    'fs/move',
    bridge.token
  );
  if (!res.ok || !data?.ok) return { ok: false, error: error || data?.error || 'fs/move failed' };
  return { ok: true, from: data.from, to: data.to };
}

export async function bridgeFsWatchPoll(
  bridge: BridgeConfig,
  payload: { root?: string; previousSnapshot?: Record<string, string> | null }
): Promise<{
  ok: boolean;
  root?: string;
  snapshot: Record<string, string>;
  totalFiles: number;
  changes: Array<{ path: string; kind: 'added' | 'modified' | 'deleted' }>;
  checkedAt?: number;
  error?: string;
}> {
  const res = await fetch(`${bridgeBase(bridge)}/fs/watch-poll`, {
    method: 'POST',
    headers: bridgeHeaders(bridge),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000),
  });
  const { data, error } = await safeBridgeJson<{
    ok?: boolean;
    root?: string;
    snapshot?: Record<string, string>;
    totalFiles?: number;
    changes?: Array<{ path: string; kind: 'added' | 'modified' | 'deleted' }>;
    checkedAt?: number;
    error?: string;
  }>(res, 'fs/watch-poll', bridge.token);
  if (!res.ok || !data?.ok) {
    return { ok: false, snapshot: {}, totalFiles: 0, changes: [], error: error || data?.error || 'watch-poll failed' };
  }
  return {
    ok: true,
    root: data.root,
    snapshot: data.snapshot || {},
    totalFiles: data.totalFiles || 0,
    changes: data.changes || [],
    checkedAt: data.checkedAt,
  };
}

export function createBridgeLocalTransport(bridge: BridgeConfig): LocalExecutionTransport {
  return {
    heartbeat: () => bridgeHeartbeat(bridge),
    discoverTools: (p) => bridgeDiscoverTools(bridge, p),
    execTool: (p, cb, signal) => bridgeExecStructuredTool(bridge, p, cb, signal),
    listProcesses: () => bridgeListProcesses(bridge),
    cancelProcess: (processId) => bridgeCancelProcess(bridge, processId),
    verifyOutput: (p) => bridgeVerifyOutput(bridge, p),
  };
}

export async function bridgeGetResources(
  bridge: BridgeConfig,
  root?: string
): Promise<{
  ok: boolean;
  os?: string;
  arch?: string;
  cpuCount: number;
  cpuModel?: string;
  totalMemoryMb: number;
  freeMemoryMb: number;
  diskFreeMb?: number;
  diskTotalMb?: number;
  collectedAt: number;
  error?: string;
}> {
  try {
    const qs = root ? `?root=${encodeURIComponent(root)}` : '';
    const res = await fetch(`${bridgeBase(bridge)}/resources${qs}`, {
      headers: bridgeHeaders(bridge),
      signal: AbortSignal.timeout(5000),
    });
    const { data, error } = await safeBridgeJson<{
      ok?: boolean;
      os?: string;
      arch?: string;
      cpuCount?: number;
      cpuModel?: string;
      totalMemoryMb?: number;
      freeMemoryMb?: number;
      diskFreeMb?: number;
      diskTotalMb?: number;
      collectedAt?: number;
      error?: string;
    }>(res, 'resources', bridge.token);
    if (!res.ok || !data?.ok) {
      return { ok: false, cpuCount: 0, totalMemoryMb: 0, freeMemoryMb: 0, collectedAt: Date.now(), error: error || data?.error || 'Resources probe unavailable' };
    }
    return {
      ok: true,
      os: data.os,
      arch: data.arch,
      cpuCount: data.cpuCount || 1,
      cpuModel: data.cpuModel,
      totalMemoryMb: data.totalMemoryMb || 0,
      freeMemoryMb: data.freeMemoryMb || 0,
      diskFreeMb: data.diskFreeMb,
      diskTotalMb: data.diskTotalMb,
      collectedAt: data.collectedAt || Date.now(),
    };
  } catch (err) {
    return {
      ok: false,
      cpuCount: 0,
      totalMemoryMb: 0,
      freeMemoryMb: 0,
      collectedAt: Date.now(),
      error: redactSecrets(err instanceof Error ? err.message : 'Resources probe failed', [bridge.token]),
    };
  }
}

/**
 * Phase 22 — Unified DesktopTransport backed by the authenticated Local Companion Bridge.
 * Reuses existing Bearer pairing token, Origin checks, loopback confinement, and error redaction.
 */
export function createBridgeDesktopTransport(bridge: BridgeConfig) {
  return {
    backendId: 'powershell_uia' as const,
    async getCapabilities() {
      try {
        const res = await fetch(`${bridgeBase(bridge)}/desktop/capabilities`, {
          headers: bridgeHeaders(bridge),
          signal: AbortSignal.timeout(5000),
        });
        const { data, error } = await safeBridgeJson<{
          available?: boolean;
          platform?: string;
          backend?: 'windows_uia' | 'powershell_uia';
          uiAutomationAvailable?: boolean;
          screenshotAvailable?: boolean;
          appDiscoveryAvailable?: boolean;
          keyboardAvailable?: boolean;
          maxConcurrentSessions?: number;
          maxHeavyGuiApps?: number;
          reason?: string;
          capturedAt?: number;
        }>(res, 'desktop/capabilities', bridge.token);
        if (!res.ok || !data) {
          return {
            available: false,
            platform: 'unknown',
            backend: 'powershell_uia' as const,
            uiAutomationAvailable: false,
            screenshotAvailable: false,
            appDiscoveryAvailable: false,
            keyboardAvailable: false,
            maxConcurrentSessions: 1,
            maxHeavyGuiApps: 1,
            reason: error || 'Companion Bridge desktop endpoint unavailable (update bridge to v3.2.0+).',
            capturedAt: Date.now(),
          };
        }
        return {
          available: Boolean(data.available),
          platform: data.platform || 'unknown',
          backend: data.backend || 'powershell_uia',
          uiAutomationAvailable: Boolean(data.uiAutomationAvailable),
          screenshotAvailable: Boolean(data.screenshotAvailable),
          appDiscoveryAvailable: Boolean(data.appDiscoveryAvailable),
          keyboardAvailable: Boolean(data.keyboardAvailable),
          maxConcurrentSessions: data.maxConcurrentSessions ?? 1,
          maxHeavyGuiApps: data.maxHeavyGuiApps ?? 1,
          reason: data.reason,
          capturedAt: data.capturedAt || Date.now(),
        };
      } catch (err) {
        return {
          available: false,
          platform: 'disconnected',
          backend: 'powershell_uia' as const,
          uiAutomationAvailable: false,
          screenshotAvailable: false,
          appDiscoveryAvailable: false,
          keyboardAvailable: false,
          maxConcurrentSessions: 1,
          maxHeavyGuiApps: 1,
          reason: redactSecrets(
            err instanceof Error ? err.message : 'Companion Bridge unreachable.',
            [bridge.token]
          ),
          capturedAt: Date.now(),
        };
      }
    },
    async discoverApplications() {
      const res = await fetch(`${bridgeBase(bridge)}/desktop/apps/discover`, {
        method: 'POST',
        headers: bridgeHeaders(bridge),
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(9000),
      });
      const { data } = await safeBridgeJson<{ apps?: Array<Record<string, unknown>> }>(
        res,
        'desktop/apps/discover',
        bridge.token
      );
      if (!res.ok || !Array.isArray(data?.apps)) return [];
      return data.apps.map((a) => ({
        id: String(a.id || ''),
        name: String(a.name || 'Application'),
        adapterId: 'generic_uia' as const,
        executablePath: a.executablePath ? String(a.executablePath) : undefined,
        processId: typeof a.processId === 'number' ? a.processId : undefined,
        windowTitle: a.windowTitle ? String(a.windowTitle) : undefined,
        running: Boolean(a.running),
        installed: Boolean(a.installed),
        accessibilitySupport: (a.accessibilitySupport as 'full' | 'partial' | 'unknown' | 'none') || 'partial',
        automationMethods: ['powershell_uia' as const],
        heavyGui: Boolean(a.heavyGui),
      }));
    },
    async listWindows(opts?: { processId?: number }) {
      const res = await fetch(`${bridgeBase(bridge)}/desktop/windows`, {
        method: 'POST',
        headers: bridgeHeaders(bridge),
        body: JSON.stringify({ processId: opts?.processId }),
        signal: AbortSignal.timeout(8000),
      });
      const { data } = await safeBridgeJson<{ windows?: Array<Record<string, unknown>> }>(
        res,
        'desktop/windows',
        bridge.token
      );
      if (!res.ok || !Array.isArray(data?.windows)) return [];
      return data.windows.map((w) => ({
        windowId: String(w.windowId || ''),
        processId: Number(w.processId || 0),
        appName: String(w.appName || 'app'),
        adapterId: 'generic_uia' as const,
        title: String(w.title || ''),
        focused: Boolean(w.focused),
        minimized: Boolean(w.minimized),
        maximized: Boolean(w.maximized),
        hasUnsavedIndicator: Boolean(w.hasUnsavedIndicator),
        isPasswordOrCredentialDialog: Boolean(w.isPasswordOrCredentialDialog),
        isUacOrSecurityPrompt: Boolean(w.isUacOrSecurityPrompt),
        accessibilitySupport: (w.accessibilitySupport as 'full' | 'partial' | 'unknown' | 'none') || 'partial',
      }));
    },
    async inspectElementTree(windowId: string, maxDepth = 4) {
      const res = await fetch(`${bridgeBase(bridge)}/desktop/uia/tree`, {
        method: 'POST',
        headers: bridgeHeaders(bridge),
        body: JSON.stringify({ windowId, maxDepth }),
        signal: AbortSignal.timeout(10000),
      });
      const { data } = await safeBridgeJson<{ elements?: Array<Record<string, unknown>> }>(
        res,
        'desktop/uia/tree',
        bridge.token
      );
      if (!res.ok || !Array.isArray(data?.elements)) return [];
      return data.elements.map((e) => ({
        elementId: String(e.elementId || ''),
        automationId: e.automationId ? String(e.automationId) : undefined,
        name: String(e.name || ''),
        role: String(e.role || 'ControlType.Unknown'),
        enabled: Boolean(e.enabled),
        offscreen: Boolean(e.offscreen),
        isPassword: Boolean(e.isPassword),
      }));
    },
    async performAction(request: { action: string; windowId?: string; targetElementId?: string; textInput?: string; keyCombo?: string }) {
      const res = await fetch(`${bridgeBase(bridge)}/desktop/action`, {
        method: 'POST',
        headers: bridgeHeaders(bridge),
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(10000),
      });
      const { data, error } = await safeBridgeJson<{
        accepted?: boolean;
        message?: string;
        error?: string;
        crashed?: boolean;
      }>(res, 'desktop/action', bridge.token);
      return {
        accepted: Boolean(data?.accepted),
        message: data?.message,
        error: error || data?.error,
        crashed: Boolean(data?.crashed),
      };
    },
    async captureScreenshot(opts: { windowId?: string; scope: 'window' | 'region' | 'application' }) {
      const res = await fetch(`${bridgeBase(bridge)}/desktop/screenshot`, {
        method: 'POST',
        headers: bridgeHeaders(bridge),
        body: JSON.stringify(opts),
        signal: AbortSignal.timeout(12000),
      });
      const { data, error } = await safeBridgeJson<{
        id?: string;
        width?: number;
        height?: number;
        mimeType?: 'image/png' | 'image/jpeg';
        base64Data?: string;
        byteLength?: number;
        sha256Prefix?: string;
        capturedAt?: number;
        redactedSensitiveContent?: boolean;
        error?: string;
      }>(res, 'desktop/screenshot', bridge.token);
      if (!res.ok || !data?.base64Data) {
        throw new Error(error || data?.error || 'Screenshot capture unavailable.');
      }
      return {
        id: data.id || `shot_${Date.now().toString(36)}`,
        scope: opts.scope,
        windowId: opts.windowId,
        width: data.width || 0,
        height: data.height || 0,
        mimeType: data.mimeType || 'image/png',
        base64Data: data.base64Data,
        byteLength: data.byteLength || 0,
        sha256Prefix: data.sha256Prefix || '',
        capturedAt: data.capturedAt || Date.now(),
        redactedSensitiveContent: Boolean(data.redactedSensitiveContent),
      };
    },
    async stopSession(sessionId: string) {
      await fetch(`${bridgeBase(bridge)}/desktop/session/stop`, {
        method: 'POST',
        headers: bridgeHeaders(bridge),
        body: JSON.stringify({ sessionId }),
        signal: AbortSignal.timeout(4000),
      }).catch(() => {});
    },
  };
}





