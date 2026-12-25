import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  ALLOWED_CODEX_RPC_METHODS,
  DEFAULT_CODEX_SECURITY_POLICY,
  SUPPORTED_CODEX_APPROVAL_POLICIES,
  type AllowedCodexRpcMethod,
  type CodexAccountInfo,
  type CodexApprovalDecision,
  type CodexApprovalPolicy,
  type CodexApprovalRequest,
  type CodexChangedFile,
  type CodexCommandExecution,
  type CodexConnectionState,
  type CodexMcpServerStatus,
  type CodexModelInfo,
  type CodexRuntimeStatus,
  type CodexSandboxMode,
  type CodexSecurityPolicy,
  type CodexSkillInfo,
  type CodexStreamEvent,
  type CodexThreadSummary,
} from '../src/shared/codexTypes.js';
import {
  isBlockedSystemRoot,
  isUncPath,
  isWindowsReservedName,
} from './bridgeGuards.js';
import type {
  CodexConversationSnapshot,
  CodexImageAttachment,
  CodexPluginInfo,
  CodexThreadItemsPage,
} from '../src/shared/codexAdvancedTypes.js';
import {
  buildCodexTurnInputItems,
  parseCollabAgentToolCall,
  parseWebSearchItem,
  redactCodexConfigSecrets,
  restoreConversationFromThreadRead,
  restoreConversationFromTurns,
  restoreItemsFromList,
  validateCodexCursor,
} from './codexAdvanced.js';

const MAX_RPC_LINE_BYTES = 2 * 1024 * 1024;
const DEFAULT_RPC_TIMEOUT_MS = 25_000;
const ALLOWED_APPROVAL_DECISIONS = new Set<CodexApprovalDecision>([
  'accept',
  'acceptForSession',
  'decline',
  'cancel',
]);
const ALLOWED_SANDBOX_MODES = new Set<CodexSandboxMode>([
  'read-only',
  'workspace-write',
  'danger-full-access',
]);
const ALLOWED_APPROVAL_POLICIES = new Set<string>(SUPPORTED_CODEX_APPROVAL_POLICIES);
const ALLOWED_SANDBOX_POLICY_KEYS = new Set(['type', 'writableRoots', 'networkAccess']);
const ALLOWED_RPC_METHOD_SET = new Set<string>(ALLOWED_CODEX_RPC_METHODS);
const MAX_RESOLVED_APPROVAL_IDS = 500;

/**
 * Redacts API keys, bearer tokens, auth headers, and secret environment values from Codex logs/errors.
 */
export function redactCodexText(raw: unknown): string {
  let text = String(raw ?? '');
  text = text.replace(/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{12,}/g, '[redacted-key]');
  text = text.replace(/\bAIza[0-9A-Za-z_-]{10,}/g, '[redacted-key]');
  text = text.replace(/\bghp_[A-Za-z0-9]{12,}/g, '[redacted-token]');
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  text = text.replace(
    /\b(OPENAI_API_KEY|CODEX_API_KEY|API_KEY|ACCESS_TOKEN|REFRESH_TOKEN|AUTHORIZATION)\s*[:=]\s*["']?[^\s"',;}]+/gi,
    '$1=[redacted]'
  );
  return text.trim().slice(0, 1000);
}

/**
 * Normalizes a filesystem path for boundary comparison (case-insensitive on Windows paths).
 */
export function normalizeCodexPathKey(p: string): string {
  const isWinPath = /^[a-zA-Z]:[\\/]/.test(p) || p.includes('\\');
  const resolved = path.resolve(p);
  return isWinPath || process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Resolves a path to its canonical realpath using the nearest existing ancestor when
 * nested segments do not exist yet, preventing symlink/junction escapes.
 */
export function canonicalizeCodexPath(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  const trailing: string[] = [];
  let current = resolved;
  while (true) {
    if (fs.existsSync(current)) {
      const realBase = fs.realpathSync.native
        ? fs.realpathSync.native(current)
        : fs.realpathSync(current);
      return trailing.length > 0 ? path.join(realBase, ...trailing.reverse()) : realBase;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return resolved;
    }
    trailing.push(path.basename(current));
    current = parent;
  }
}

function isSameCodexPath(a: string, b: string): boolean {
  return normalizeCodexPathKey(a) === normalizeCodexPathKey(b);
}

function isInsideCanonicalRoot(candidateReal: string, rootReal: string): boolean {
  const candKey = normalizeCodexPathKey(candidateReal);
  const rootKey = normalizeCodexPathKey(rootReal);
  const sep = rootKey.endsWith(path.sep) ? rootKey : rootKey + path.sep;
  return candKey === rootKey || candKey.startsWith(sep);
}

/**
 * Validates that a Codex workspace cwd is strictly confined to canonical approved local roots
 * and is never a UNC/device path, reserved Windows name, symlink escape, or critical OS root.
 */
export function validateCodexWorkspaceRoot(
  cwd: string,
  approvedRoots: string[]
): { ok: true; cwd: string; approvedRoot: string } | { ok: false; error: string } {
  const raw = String(cwd || '');
  if (!raw || raw.includes('\0')) {
    return { ok: false, error: 'Workspace directory is invalid.' };
  }
  const clean = raw.trim();
  if (!clean) {
    return { ok: false, error: 'Workspace directory is required.' };
  }
  if (isUncPath(clean)) {
    return { ok: false, error: 'UNC and device paths are blocked for Codex workspaces.' };
  }
  if (isWindowsReservedName(clean)) {
    return { ok: false, error: 'Reserved Windows device names are blocked for Codex workspaces.' };
  }
  if (isBlockedSystemRoot(clean)) {
    return { ok: false, error: 'Critical OS/system directories cannot be opened as a Codex workspace.' };
  }
  if (!Array.isArray(approvedRoots) || approvedRoots.length === 0) {
    return { ok: false, error: 'No approved workspace roots are configured on the companion bridge.' };
  }

  const canonicalCandidate = canonicalizeCodexPath(clean);
  if (isUncPath(canonicalCandidate)) {
    return { ok: false, error: 'Resolved workspace path points to a blocked UNC/device path.' };
  }
  if (isWindowsReservedName(canonicalCandidate)) {
    return { ok: false, error: 'Resolved workspace path points to a reserved Windows device name.' };
  }
  if (isBlockedSystemRoot(canonicalCandidate)) {
    return { ok: false, error: 'Resolved workspace path points to a critical OS/system directory.' };
  }

  const lexicalCandidate = path.resolve(clean);
  for (const r of approvedRoots) {
    const rawRoot = String(r || '').trim();
    if (!rawRoot || rawRoot.includes('\0') || isUncPath(rawRoot) || isWindowsReservedName(rawRoot)) {
      continue;
    }
    const canonicalRoot = canonicalizeCodexPath(rawRoot);
    if (isBlockedSystemRoot(canonicalRoot)) {
      continue;
    }
    const insideCanonical = isInsideCanonicalRoot(canonicalCandidate, canonicalRoot);
    const insideLexical = isInsideCanonicalRoot(lexicalCandidate, path.resolve(rawRoot));
    if (insideCanonical) {
      return { ok: true, cwd: canonicalCandidate, approvedRoot: canonicalRoot };
    }
    if (insideLexical && !insideCanonical) {
      return { ok: false, error: 'Workspace symlink target escapes approved companion roots.' };
    }
  }

  return { ok: false, error: 'Requested workspace directory is outside approved companion roots.' };
}

/**
 * Normalizes and validates Codex security policy.
 * Defaults strictly to read-only sandbox, on-request approval, and network disabled.
 * Rejects retired/unsupported approval policies (such as "untrusted").
 * Blocks danger-full-access unless explicitly acknowledged with confirmFullAccess: true.
 */
export function normalizeCodexSecurityPolicy(
  raw?: Partial<CodexSecurityPolicy> | null
): { ok: true; policy: CodexSecurityPolicy } | { ok: false; error: string } {
  if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) {
    return { ok: false, error: 'Security policy must be an object.' };
  }
  const sandboxMode = (raw?.sandboxMode ?? DEFAULT_CODEX_SECURITY_POLICY.sandboxMode) as CodexSandboxMode;
  if (typeof sandboxMode !== 'string' || !ALLOWED_SANDBOX_MODES.has(sandboxMode)) {
    return { ok: false, error: `Unsupported sandbox mode: ${String(sandboxMode)}` };
  }
  const approvalPolicy = (raw?.approvalPolicy ?? DEFAULT_CODEX_SECURITY_POLICY.approvalPolicy) as CodexApprovalPolicy;
  if (typeof approvalPolicy !== 'string' || !ALLOWED_APPROVAL_POLICIES.has(approvalPolicy)) {
    return {
      ok: false,
      error: `Unsupported approval policy: "${String(approvalPolicy)}". Supported policies are "on-request" and "never".`,
    };
  }
  if (raw?.networkAccess !== undefined && typeof raw.networkAccess !== 'boolean') {
    return { ok: false, error: 'networkAccess must be a boolean.' };
  }
  if (raw?.confirmFullAccess !== undefined && typeof raw.confirmFullAccess !== 'boolean') {
    return { ok: false, error: 'confirmFullAccess must be a boolean.' };
  }
  if (sandboxMode === 'danger-full-access' && raw?.confirmFullAccess !== true) {
    return {
      ok: false,
      error:
        'danger-full-access requires explicit user confirmation (confirmFullAccess: true). Choose read-only or workspace-write for safer defaults.',
    };
  }
  return {
    ok: true,
    policy: {
      sandboxMode,
      approvalPolicy,
      networkAccess: raw?.networkAccess === true,
      confirmFullAccess: sandboxMode === 'danger-full-access' ? true : false,
    },
  };
}

/**
 * Validates a caller-supplied sandboxPolicy object if present and maps it back to a
 * safe intent. Rejects unknown fields, unsupported types, and any arbitrary writableRoots.
 */
export function validateRawSandboxPolicy(
  rawPolicy: unknown,
  trustedThreadRoot: string,
  confirmFullAccess: unknown
): { ok: true; sandboxMode: CodexSandboxMode; networkAccess: boolean } | { ok: false; error: string } {
  if (!rawPolicy || typeof rawPolicy !== 'object' || Array.isArray(rawPolicy)) {
    return { ok: false, error: 'sandboxPolicy must be an object.' };
  }
  const obj = rawPolicy as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_SANDBOX_POLICY_KEYS.has(key)) {
      return { ok: false, error: `Unsupported sandboxPolicy field: "${key}".` };
    }
  }
  const rawType = String(obj.type || '');
  if (rawType === 'readOnly') {
    if (obj.networkAccess === true) {
      return { ok: false, error: 'readOnly sandboxPolicy cannot enable networkAccess.' };
    }
    return { ok: true, sandboxMode: 'read-only', networkAccess: false };
  }
  if (rawType === 'dangerFullAccess') {
    if (confirmFullAccess !== true) {
      return {
        ok: false,
        error: 'danger-full-access requires explicit user confirmation (confirmFullAccess: true).',
      };
    }
    return { ok: true, sandboxMode: 'danger-full-access', networkAccess: false };
  }
  if (rawType === 'workspaceWrite') {
    if (obj.networkAccess !== undefined && typeof obj.networkAccess !== 'boolean') {
      return { ok: false, error: 'sandboxPolicy.networkAccess must be a boolean.' };
    }
    if (obj.writableRoots !== undefined) {
      if (!Array.isArray(obj.writableRoots)) {
        return { ok: false, error: 'sandboxPolicy.writableRoots must be an array.' };
      }
      const canonicalThreadRoot = canonicalizeCodexPath(trustedThreadRoot);
      for (const wr of obj.writableRoots) {
        if (typeof wr !== 'string' || !wr.trim() || wr.includes('\0') || isUncPath(wr) || isWindowsReservedName(wr)) {
          return { ok: false, error: 'Invalid writableRoot path in sandboxPolicy.' };
        }
        const canonicalWr = canonicalizeCodexPath(wr);
        if (!isSameCodexPath(canonicalWr, canonicalThreadRoot)) {
          return {
            ok: false,
            error: 'Requested writableRoots must not escape or differ from the thread’s verified workspace root.',
          };
        }
      }
    }
    return {
      ok: true,
      sandboxMode: 'workspace-write',
      networkAccess: obj.networkAccess === true,
    };
  }
  return { ok: false, error: `Unsupported sandboxPolicy type: "${rawType}".` };
}

/**
 * Converts a validated CodexSecurityPolicy into the documented App Server sandboxPolicy object.
 * Always confines workspaceWrite strictly to the server-verified thread workspace root.
 */
export function buildCodexSandboxPolicy(
  policy: CodexSecurityPolicy,
  trustedWorkspaceRoot: string
): Record<string, unknown> {
  if (policy.sandboxMode === 'read-only') {
    return { type: 'readOnly' };
  }
  if (policy.sandboxMode === 'danger-full-access') {
    return { type: 'dangerFullAccess' };
  }
  return {
    type: 'workspaceWrite',
    writableRoots: [trustedWorkspaceRoot],
    networkAccess: policy.networkAccess === true,
  };
}

export function isAllowedCodexRpcMethod(method: string): method is AllowedCodexRpcMethod {
  return ALLOWED_RPC_METHOD_SET.has(String(method || '').trim());
}

/**
 * Strips potentially dangerous environment tokens when passing env to subprocess while
 * preserving standard PATH/HOME/CODEX_HOME so the user's own local Codex login works.
 */
function buildCodexEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env };
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (k === 'PATH' || k === 'CODEX_HOME' || k === 'HOME' || k === 'USERPROFILE') {
        base[k] = v;
      }
    }
  }
  return base;
}

export type CodexSpawnFn = (
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; stdio: 'pipe'; windowsHide?: boolean }
) => ChildProcessWithoutNullStreams;

export interface CodexAppServerClientOptions {
  executable?: string;
  args?: string[];
  cwd?: string;
  approvedRoots?: string[];
  spawnFn?: CodexSpawnFn;
  rpcTimeoutMs?: number;
  clientInfo?: { name: string; title: string; version: string };
}

interface PendingRpc {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingApprovalEntry {
  rpcId: string | number;
  request: CodexApprovalRequest;
}

export interface CodexInstallProbeResult {
  installed: boolean;
  version?: string;
  appServerSubcommandAvailable: boolean;
  appServerSupported: boolean;
  error?: string;
}

function runShortCodexProbe(
  executable: string,
  args: string[],
  spawnFn: CodexSpawnFn,
  timeoutMs: number
): Promise<{ ok: boolean; code: number | null; stdout: string; stderr: string; error?: string; enoent?: boolean }> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let child: ChildProcessWithoutNullStreams;

    const finish = (result: {
      ok: boolean;
      code: number | null;
      stdout: string;
      stderr: string;
      error?: string;
      enoent?: boolean;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      try {
        child?.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish({
        ok: false,
        code: null,
        stdout,
        stderr,
        error: `Timed out while running codex ${args.join(' ')}.`,
      });
    }, timeoutMs);

    try {
      child = spawnFn(executable, args, {
        stdio: 'pipe',
        windowsHide: true,
      });
    } catch (err) {
      finish({
        ok: false,
        code: null,
        stdout: '',
        stderr: '',
        error: redactCodexText(err instanceof Error ? err.message : String(err)),
      });
      return;
    }

    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 8192) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 8192) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      finish({
        ok: false,
        code: null,
        stdout,
        stderr,
        enoent: code === 'ENOENT',
        error:
          code === 'ENOENT'
            ? 'Codex CLI was not found on PATH. Install the official OpenAI Codex CLI locally and retry.'
            : redactCodexText(err.message),
      });
    });
    child.on('close', (code) => {
      finish({ ok: code === 0, code, stdout, stderr });
    });
  });
}

/**
 * Probes local Codex CLI installation AND checks `codex app-server --help` separately
 * without invoking a shell (`shell: false`). Never confirms appServerSupported from
 * `--version` output alone.
 */
export async function detectCodexInstallation(
  options: { executable?: string; spawnFn?: CodexSpawnFn; timeoutMs?: number } = {}
): Promise<CodexInstallProbeResult> {
  const executable = options.executable || 'codex';
  const spawnFn = options.spawnFn || ((cmd, args, opts) => spawn(cmd, args, { ...opts, shell: false }));
  const timeoutMs = options.timeoutMs ?? 5000;

  const verProbe = await runShortCodexProbe(executable, ['--version'], spawnFn, timeoutMs);
  if (!verProbe.ok) {
    const combined = redactCodexText(`${verProbe.stdout} ${verProbe.stderr}`);
    return {
      installed: false,
      appServerSubcommandAvailable: false,
      appServerSupported: false,
      error: verProbe.error || combined || `codex --version exited with code ${verProbe.code ?? 'unknown'}.`,
    };
  }

  const combinedVer = redactCodexText(`${verProbe.stdout} ${verProbe.stderr}`);
  const versionMatch = combinedVer.match(/\b(\d+\.\d+\.\d+(?:-[a-zA-Z0-9._-]+)?)\b/);
  const version = versionMatch ? versionMatch[1] : combinedVer || 'detected';

  // Separate feature probe: only mark app-server available if `codex app-server --help` succeeds.
  const appServerProbe = await runShortCodexProbe(
    executable,
    ['app-server', '--help'],
    spawnFn,
    timeoutMs
  );
  const subcommandText = `${appServerProbe.stdout}\n${appServerProbe.stderr}`.toLowerCase();
  const appServerSubcommandAvailable =
    appServerProbe.ok &&
    (subcommandText.includes('app-server') ||
      subcommandText.includes('--listen') ||
      subcommandText.includes('stdio'));

  return {
    installed: true,
    version,
    appServerSubcommandAvailable,
    appServerSupported: appServerSubcommandAvailable,
    ...(appServerSubcommandAvailable
      ? {}
      : {
          error:
            'Codex CLI is installed, but the `app-server` subcommand could not be confirmed by this version.',
        }),
  };
}

function parseAccountInfo(raw: unknown): CodexAccountInfo {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const account = obj.account && typeof obj.account === 'object' ? (obj.account as Record<string, unknown>) : undefined;
  const requiresOpenaiAuth = Boolean(obj.requiresOpenaiAuth);
  if (account) {
    const rawType = String(account.type || '').toLowerCase();
    const authMode = rawType.includes('chatgpt')
      ? 'chatgpt'
      : rawType.includes('api')
      ? 'api_key'
      : 'unknown';
    return {
      status: 'authenticated',
      authMode,
      planType: typeof account.planType === 'string' ? account.planType : undefined,
      requiresOpenaiAuth,
      loginCommand: 'codex login',
    };
  }
  if (requiresOpenaiAuth || obj.account === null) {
    return {
      status: 'unauthenticated',
      requiresOpenaiAuth: true,
      loginCommand: 'codex login',
      note: 'Run `codex login` in your local terminal to authenticate Codex.',
    };
  }
  return {
    status: 'unknown',
    requiresOpenaiAuth,
    loginCommand: 'codex login',
  };
}

function extractChanges(raw: unknown): CodexChangedFile[] {
  if (!Array.isArray(raw)) return [];
  const out: CodexChangedFile[] = [];
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue;
    const obj = c as Record<string, unknown>;
    const filePath = String(obj.path || obj.file || '').trim();
    if (!filePath) continue;
    const kindObj = obj.kind;
    const kind =
      typeof kindObj === 'string'
        ? kindObj
        : kindObj && typeof kindObj === 'object' && 'type' in (kindObj as Record<string, unknown>)
        ? String((kindObj as Record<string, unknown>).type)
        : undefined;
    out.push({
      path: filePath,
      ...(kind ? { kind } : {}),
      ...(typeof obj.diff === 'string' ? { diff: redactCodexText(obj.diff) } : {}),
    });
  }
  return out;
}

/**
 * Official Codex App Server JSON-RPC 2.0 client over stdio JSONL.
 * Strictly avoids the removed `codex mcp-server` command and unauthenticated WebSockets.
 */
export class CodexAppServerClient extends EventEmitter {
  private readonly executable: string;
  private readonly customArgs?: string[];
  private readonly spawnFn: CodexSpawnFn;
  private readonly rpcTimeoutMs: number;
  private readonly approvedRoots: string[];
  private readonly clientInfo: { name: string; title: string; version: string };

  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private nextRpcId = 1;
  private pendingRpcs = new Map<number, PendingRpc>();
  private pendingApprovals = new Map<string, PendingApprovalEntry>();
  private resolvedApprovalIds = new Set<string>();
  private threadWorkspaces = new Map<string, string>();
  private threadModels = new Map<string, string>();
  private modelsCache: CodexModelInfo[] = [];
  private connectionState: CodexConnectionState = 'disconnected';
  private activeCwd: string | undefined;
  private protocolVersion: string | undefined;
  private userAgent: string | undefined;
  private initialized = false;
  private appServerSubcommandAvailable = false;
  private account: CodexAccountInfo = {
    status: 'unknown',
    loginCommand: 'codex login',
  };
  private activeThreadId: string | undefined;
  private activeTurnId: string | undefined;
  private savedThreadIds = new Set<string>();
  private lastError: string | undefined;
  private codexVersion: string | undefined;
  private stderrTail = '';

  constructor(options: CodexAppServerClientOptions = {}) {
    super();
    this.executable = options.executable || 'codex';
    this.customArgs = options.args;
    this.activeCwd = options.cwd;
    this.approvedRoots = options.approvedRoots || (options.cwd ? [options.cwd] : []);
    this.spawnFn =
      options.spawnFn || ((cmd, args, opts) => spawn(cmd, args, { ...opts, shell: false }));
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.clientInfo = options.clientInfo ?? {
      name: 'tricode_studio',
      title: 'TriCode Studio',
      version: '1.0.0',
    };
  }

  private emitEvent(event: Omit<CodexStreamEvent, 'timestamp'>): void {
    this.emit('event', {
      ...event,
      timestamp: Date.now(),
    } satisfies CodexStreamEvent);
  }

  private setState(state: CodexConnectionState, error?: string): void {
    this.connectionState = state;
    if (error !== undefined) {
      this.lastError = error ? redactCodexText(error) : undefined;
    }
    this.emitEvent({
      type: 'connection',
      state,
      ...(this.lastError ? { error: this.lastError } : {}),
    });
  }

  private requireAuthenticated(action: string): void {
    if (this.account.status !== 'authenticated') {
      throw new Error(
        `Codex authentication must be confirmed before ${action} (current status: ${this.account.status}). Run \`codex login\` locally and verify your account.`
      );
    }
  }

  public isRunning(): boolean {
    return Boolean(this.child && this.child.exitCode === null && !this.child.killed);
  }

  public getPendingApprovals(): CodexApprovalRequest[] {
    return Array.from(this.pendingApprovals.values()).map((entry) => entry.request);
  }

  public getSavedThreadIds(): string[] {
    return Array.from(this.savedThreadIds);
  }

  public getStatus(): CodexRuntimeStatus {
    return {
      bridgeConnected: true,
      codexInstalled: Boolean(this.codexVersion) || this.isRunning(),
      codexVersion: this.codexVersion,
      appServerSubcommandAvailable: this.appServerSubcommandAvailable || this.initialized,
      appServerSupported: this.initialized || this.appServerSubcommandAvailable,
      appServerRunning: this.isRunning(),
      initialized: this.initialized,
      authenticated: this.account.status === 'authenticated',
      connectionState: this.connectionState,
      cwd: this.activeCwd,
      protocolVersion: this.protocolVersion,
      userAgent: this.userAgent,
      account: this.account,
      activeThreadId: this.activeThreadId,
      activeTurnId: this.activeTurnId,
      pendingApprovalCount: this.pendingApprovals.size,
      lastError: this.lastError,
      checkedAt: Date.now(),
    };
  }

  public async start(options?: { cwd?: string; approvedRoots?: string[] }): Promise<CodexRuntimeStatus> {
    if (this.isRunning() && this.connectionState === 'connected') {
      return this.getStatus();
    }

    const roots = options?.approvedRoots?.length ? options.approvedRoots : this.approvedRoots;
    const requestedCwd = options?.cwd || this.activeCwd;
    if (requestedCwd && roots.length > 0) {
      const check = validateCodexWorkspaceRoot(requestedCwd, roots);
      if (!check.ok) {
        this.setState('error', check.error);
        throw new Error(check.error);
      }
      this.activeCwd = check.cwd;
    }

    await this.stop();
    this.setState('starting', '');
    this.stderrTail = '';

    const args = this.customArgs ? [...this.customArgs] : ['app-server', '--listen', 'stdio://'];
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawnFn(this.executable, args, {
        cwd: this.activeCwd,
        env: buildCodexEnv(),
        stdio: 'pipe',
        windowsHide: true,
      });
    } catch (err) {
      const msg = redactCodexText(err instanceof Error ? err.message : String(err));
      this.setState('cli_missing', msg);
      throw new Error(msg);
    }

    this.child = child;
    this.rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.rl.on('line', (line) => this.handleStdoutLine(line));

    child.stderr?.on('data', (chunk) => {
      const clean = redactCodexText(chunk.toString('utf8'));
      if (!clean) return;
      this.stderrTail = `${this.stderrTail}\n${clean}`.slice(-2000);
      this.emitEvent({ type: 'stderr', text: clean });
    });

    child.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      const msg =
        code === 'ENOENT'
          ? 'Codex CLI was not found on PATH. Install @openai/codex locally.'
          : redactCodexText(err.message);
      this.setState(code === 'ENOENT' ? 'cli_missing' : 'error', msg);
      this.rejectAllPending(new Error(msg));
    });

    child.on('close', (code) => {
      const wasRunning = this.child === child;
      if (wasRunning) {
        this.cleanupProcessRefs();
        this.pendingApprovals.clear();
        this.threadWorkspaces.clear();
        this.threadModels.clear();
        this.modelsCache = [];
        this.activeTurnId = undefined;
        const msg =
          code && code !== 0
            ? redactCodexText(this.stderrTail || `Codex App Server exited with code ${code}.`)
            : undefined;
        if (this.connectionState !== 'disconnected' && this.connectionState !== 'cli_missing') {
          this.setState(code && code !== 0 ? 'error' : 'disconnected', msg);
        }
        this.rejectAllPending(new Error(msg || 'Codex App Server disconnected.'));
        this.emitEvent({ type: 'exit', exitCode: code, ...(msg ? { error: msg } : {}) });
      }
    });

    try {
      const initResult = (await this.sendRawRequest('initialize', {
        clientInfo: this.clientInfo,
        capabilities: { experimentalApi: false },
      })) as Record<string, unknown> | undefined;

      this.userAgent = typeof initResult?.userAgent === 'string' ? initResult.userAgent : undefined;
      this.protocolVersion =
        typeof initResult?.protocolVersion === 'string' ? initResult.protocolVersion : 'jsonrpc-2.0';
      this.sendNotification('initialized', {});
      this.initialized = true;
      this.appServerSubcommandAvailable = true;

      // Fail-closed account verification immediately after handshake.
      try {
        const acctRes = await this.sendRawRequest('account/read', { refreshToken: false });
        this.account = parseAccountInfo(acctRes);
        this.emitEvent({ type: 'account', account: this.account });
        if (this.account.status === 'authenticated') {
          this.setState('connected', '');
        } else {
          this.setState(
            'auth_required',
            this.account.note || 'Run `codex login` in your local terminal and verify your account.'
          );
        }
      } catch {
        // Account read failed: fail closed with unknown status and auth_required state.
        this.account = {
          status: 'unknown',
          loginCommand: 'codex login',
          note: 'Could not verify Codex account status. Run `codex login` locally and re-check authentication.',
        };
        this.emitEvent({ type: 'account', account: this.account });
        this.setState('auth_required', this.account.note);
      }
    } catch (err) {
      const msg = redactCodexText(err instanceof Error ? err.message : String(err));
      await this.stop();
      this.setState('error', msg);
      throw new Error(msg);
    }

    return this.getStatus();
  }

  public async stop(): Promise<void> {
    this.setState('disconnected');
    this.initialized = false;
    this.pendingApprovals.clear();
    this.threadWorkspaces.clear();
    this.threadModels.clear();
    this.modelsCache = [];
    this.activeTurnId = undefined;
    const child = this.child;
    this.cleanupProcessRefs();
    this.rejectAllPending(new Error('Codex App Server stopped.'));
    if (!child) return;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        resolve();
      };
      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish();
      }, 1500);
      child.once('close', finish);
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      try {
        child.kill('SIGTERM');
      } catch {
        finish();
      }
    });
  }

  public async reconnect(): Promise<CodexRuntimeStatus> {
    const preservedCwd = this.activeCwd;
    const preservedThreadIds = this.getSavedThreadIds();
    await this.stop();
    const status = await this.start({ cwd: preservedCwd });
    for (const id of preservedThreadIds) {
      this.savedThreadIds.add(id);
    }
    return status;
  }

  private cleanupProcessRefs(): void {
    try {
      this.rl?.close();
    } catch {
      // ignore
    }
    this.rl = null;
    this.child = null;
  }

  private rejectAllPending(err: Error): void {
    for (const [, pending] of this.pendingRpcs) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pendingRpcs.clear();
  }

  private writeJsonLine(payload: Record<string, unknown>): void {
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed) {
      throw new Error('Codex App Server stdin is not available.');
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    this.writeJsonLine({
      jsonrpc: '2.0',
      method,
      params,
    });
  }

  private sendRawRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.isRunning()) {
      return Promise.reject(new Error('Codex App Server is not running.'));
    }
    const id = this.nextRpcId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(id);
        reject(new Error(`Codex RPC timeout after ${this.rpcTimeoutMs}ms for method "${method}".`));
      }, this.rpcTimeoutMs);
      this.pendingRpcs.set(id, { method, resolve, reject, timer });
      try {
        this.writeJsonLine({
          jsonrpc: '2.0',
          id,
          method,
          params,
        });
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpcs.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public async callAllowedMethod(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<unknown> {
    if (!isAllowedCodexRpcMethod(method)) {
      throw new Error(`Disallowed Codex App Server RPC method: ${redactCodexText(method)}`);
    }
    return this.sendRawRequest(method, params);
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (Buffer.byteLength(trimmed, 'utf8') > MAX_RPC_LINE_BYTES) {
      this.emitEvent({
        type: 'protocol_error',
        error: 'Dropped oversized JSON-RPC line from Codex App Server (>2MB).',
      });
      return;
    }

    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('JSON-RPC payload must be an object.');
      }
      msg = parsed as Record<string, unknown>;
    } catch (err) {
      this.emitEvent({
        type: 'protocol_error',
        error: `Malformed JSON-RPC message from Codex App Server: ${redactCodexText(
          err instanceof Error ? err.message : String(err)
        )}`,
      });
      return;
    }

    // 1. Response to a client-initiated RPC request
    if (msg.id !== undefined && !('method' in msg)) {
      const numericId = typeof msg.id === 'number' ? msg.id : Number(msg.id);
      const pending = this.pendingRpcs.get(numericId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingRpcs.delete(numericId);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as Record<string, unknown>;
        const errMsg = redactCodexText(errObj.message || JSON.stringify(errObj));
        pending.reject(new Error(errMsg));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // 2. Server-initiated request (e.g. approval requests)
    if (msg.id !== undefined && typeof msg.method === 'string') {
      this.handleServerRequest(msg.id as string | number, msg.method, msg.params);
      return;
    }

    // 3. Server notification
    if (typeof msg.method === 'string') {
      this.handleNotification(msg.method, msg.params);
      return;
    }

    this.emitEvent({
      type: 'protocol_error',
      error: 'Unexpected JSON-RPC frame received from Codex App Server.',
    });
  }

  private handleServerRequest(
    rpcId: string | number,
    method: string,
    rawParams: unknown
  ): void {
    const params =
      rawParams && typeof rawParams === 'object' ? (rawParams as Record<string, unknown>) : {};
    if (method === 'item/commandExecution/requestApproval') {
      const requestId = `appr_${String(rpcId)}`;
      if (this.pendingApprovals.has(requestId) || this.resolvedApprovalIds.has(requestId)) {
        try {
          this.writeJsonLine({
            jsonrpc: '2.0',
            id: rpcId,
            error: { code: -32600, message: 'Duplicate or already-resolved approval request id.' },
          });
        } catch {
          // ignore
        }
        return;
      }
      const request: CodexApprovalRequest = {
        requestId,
        kind: 'commandExecution',
        threadId: typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
        turnId: typeof params.turnId === 'string' ? params.turnId : this.activeTurnId,
        itemId: typeof params.itemId === 'string' ? params.itemId : undefined,
        command: typeof params.command === 'string' ? redactCodexText(params.command) : undefined,
        cwd: typeof params.cwd === 'string' ? params.cwd : this.activeCwd,
        reason: typeof params.reason === 'string' ? redactCodexText(params.reason) : undefined,
        availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'],
        receivedAt: Date.now(),
      };
      this.pendingApprovals.set(requestId, { rpcId, request });
      this.emitEvent({ type: 'approval_requested', approval: request });
      return;
    }

    if (method === 'item/fileChange/requestApproval') {
      const requestId = `appr_${String(rpcId)}`;
      if (this.pendingApprovals.has(requestId) || this.resolvedApprovalIds.has(requestId)) {
        try {
          this.writeJsonLine({
            jsonrpc: '2.0',
            id: rpcId,
            error: { code: -32600, message: 'Duplicate or already-resolved approval request id.' },
          });
        } catch {
          // ignore
        }
        return;
      }
      const request: CodexApprovalRequest = {
        requestId,
        kind: 'fileChange',
        threadId: typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
        turnId: typeof params.turnId === 'string' ? params.turnId : this.activeTurnId,
        itemId: typeof params.itemId === 'string' ? params.itemId : undefined,
        reason: typeof params.reason === 'string' ? redactCodexText(params.reason) : undefined,
        changes: extractChanges(params.changes),
        availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'],
        receivedAt: Date.now(),
      };
      this.pendingApprovals.set(requestId, { rpcId, request });
      this.emitEvent({ type: 'approval_requested', approval: request });
      return;
    }

    // Unsupported server request: reply safely with JSON-RPC Method Not Found (never auto-approve!).
    try {
      this.writeJsonLine({
        jsonrpc: '2.0',
        id: rpcId,
        error: {
          code: -32601,
          message: `Unsupported server request method in TriCode Studio: ${redactCodexText(method)}`,
        },
      });
    } catch {
      // ignore write failure on closed pipe
    }
    this.emitEvent({
      type: 'protocol_error',
      error: `Refused unsupported Codex server request "${redactCodexText(method)}".`,
    });
  }

  private handleNotification(method: string, rawParams: unknown): void {
    const params =
      rawParams && typeof rawParams === 'object' ? (rawParams as Record<string, unknown>) : {};

    switch (method) {
      case 'thread/started': {
        const thread = params.thread as Record<string, unknown> | undefined;
        const threadId = String(thread?.id || params.threadId || '');
        if (threadId) {
          this.activeThreadId = threadId;
          this.savedThreadIds.add(threadId);
        }
        this.emitEvent({ type: 'thread_started', threadId: threadId || undefined });
        return;
      }
      case 'turn/started': {
        const turn = params.turn as Record<string, unknown> | undefined;
        const turnId = String(turn?.id || params.turnId || '');
        const threadId = typeof params.threadId === 'string' ? params.threadId : this.activeThreadId;
        if (turnId) this.activeTurnId = turnId;
        this.emitEvent({
          type: 'turn_started',
          threadId,
          turnId: turnId || undefined,
        });
        return;
      }
      case 'turn/completed': {
        const turn = params.turn as Record<string, unknown> | undefined;
        const turnId = String(turn?.id || params.turnId || this.activeTurnId || '');
        const status = String(turn?.status || params.status || 'completed');
        const errObj = turn?.error || params.error;
        const errorMsg = errObj
          ? redactCodexText(
              typeof errObj === 'object' && errObj && 'message' in (errObj as Record<string, unknown>)
                ? (errObj as Record<string, unknown>).message
                : errObj
            )
          : undefined;
        this.activeTurnId = undefined;
        // Clear pending approvals tied to the finished/failed turn so stale prompts cannot be answered later.
        if (turnId) {
          for (const [reqId, entry] of this.pendingApprovals) {
            if (entry.request.turnId === turnId) {
              this.pendingApprovals.delete(reqId);
            }
          }
        }
        if (status === 'failed' || errorMsg) {
          this.emitEvent({
            type: 'turn_failed',
            threadId: typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
            turnId: turnId || undefined,
            status,
            error: errorMsg || 'Codex turn failed.',
          });
        } else {
          this.emitEvent({
            type: 'turn_completed',
            threadId: typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
            turnId: turnId || undefined,
            status,
          });
        }
        return;
      }
      case 'item/agentMessage/delta': {
        this.emitEvent({
          type: 'agent_delta',
          threadId: typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
          turnId: typeof params.turnId === 'string' ? params.turnId : this.activeTurnId,
          itemId: typeof params.itemId === 'string' ? params.itemId : undefined,
          delta: String(params.delta || ''),
        });
        return;
      }
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        this.emitEvent({
          type: 'reasoning_delta',
          threadId: typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
          turnId: typeof params.turnId === 'string' ? params.turnId : this.activeTurnId,
          itemId: typeof params.itemId === 'string' ? params.itemId : undefined,
          delta: String(params.delta || ''),
        });
        return;
      }
      case 'item/commandExecution/outputDelta': {
        this.emitEvent({
          type: 'command_output',
          threadId: typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
          turnId: typeof params.turnId === 'string' ? params.turnId : this.activeTurnId,
          itemId: typeof params.itemId === 'string' ? params.itemId : undefined,
          delta: redactCodexText(params.delta || ''),
        });
        return;
      }
      case 'item/started':
      case 'item/completed': {
        const item = params.item as Record<string, unknown> | undefined;
        if (!item) return;
        const itemType = String(item.type || '');
        const itemId = String(item.id || '');
        if (itemType === 'commandExecution') {
          const cmd: CodexCommandExecution = {
            id: itemId,
            command: redactCodexText(item.command || ''),
            cwd: typeof item.cwd === 'string' ? item.cwd : undefined,
            output: redactCodexText(item.aggregatedOutput || ''),
            status: (() => {
              if (method === 'item/started') return 'running' as const;
              const rawSt = String(item.status || '').toLowerCase();
              if (rawSt === 'failed' || rawSt === 'error') return 'failed' as const;
              if (rawSt === 'declined' || rawSt === 'rejected') return 'declined' as const;
              if (rawSt === 'interrupted' || rawSt === 'cancelled' || rawSt === 'canceled') return 'interrupted' as const;
              if (rawSt === 'inprogress' || rawSt === 'in_progress' || rawSt === 'running') return 'running' as const;
              if (!rawSt || rawSt === 'completed' || rawSt === 'succeeded' || rawSt === 'success') return 'completed' as const;
              return 'unknown' as const;
            })(),
            exitCode: typeof item.exitCode === 'number' ? item.exitCode : undefined,
          };
          this.emitEvent({
            type: method === 'item/started' ? 'command_started' : 'command_completed',
            threadId: typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
            turnId: typeof params.turnId === 'string' ? params.turnId : this.activeTurnId,
            itemId,
            command: cmd,
          });
          return;
        }
        if (itemType === 'fileChange') {
          this.emitEvent({
            type: 'file_change',
            threadId: typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
            turnId: typeof params.turnId === 'string' ? params.turnId : this.activeTurnId,
            itemId,
            status: typeof item.status === 'string' ? item.status : undefined,
            changes: extractChanges(item.changes),
          });
          return;
        }
        if (itemType === 'webSearch') {
          const ws = parseWebSearchItem(
            item,
            typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
            typeof params.turnId === 'string' ? params.turnId : this.activeTurnId
          );
          if (ws) {
            this.emitEvent({
              type: 'web_search',
              threadId: ws.threadId,
              turnId: ws.turnId,
              itemId: ws.id,
              status: ws.status,
              webSearch: ws,
            });
          }
          return;
        }
        if (itemType === 'collabAgentToolCall') {
          const sub = parseCollabAgentToolCall(
            item,
            typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
            typeof params.turnId === 'string' ? params.turnId : this.activeTurnId
          );
          if (sub) {
            this.emitEvent({
              type: 'subagent_update',
              threadId: sub.parentThreadId,
              turnId: sub.turnId,
              itemId: sub.id,
              status: sub.status,
              subagent: sub,
            });
          }
          return;
        }
        if (method === 'item/completed') {
          this.emitEvent({
            type: 'item_completed',
            threadId: typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
            turnId: typeof params.turnId === 'string' ? params.turnId : this.activeTurnId,
            itemId,
            text: typeof item.text === 'string' ? item.text : undefined,
            status: typeof item.status === 'string' ? item.status : itemType,
          });
        }
        return;
      }
      case 'account/updated': {
        this.account = parseAccountInfo(params);
        this.emitEvent({ type: 'account', account: this.account });
        if (this.account.status === 'authenticated' && this.connectionState === 'auth_required') {
          this.setState('connected', '');
        } else if (this.account.status !== 'authenticated' && this.connectionState === 'connected') {
          this.setState('auth_required', this.account.note || 'Codex authentication required.');
        }
        return;
      }
      case 'error': {
        const err = params.error as Record<string, unknown> | undefined;
        const msg = redactCodexText(err?.message || params.message || 'Codex error');
        this.emitEvent({
          type: 'protocol_error',
          threadId: typeof params.threadId === 'string' ? params.threadId : this.activeThreadId,
          turnId: typeof params.turnId === 'string' ? params.turnId : this.activeTurnId,
          error: msg,
        });
        return;
      }
      default:
        return;
    }
  }

  public respondToApproval(
    requestId: string,
    decision: CodexApprovalDecision
  ): { ok: true; requestId: string; decision: CodexApprovalDecision } {
    if (!this.isRunning()) {
      throw new Error('Codex App Server is not running.');
    }
    if (!ALLOWED_APPROVAL_DECISIONS.has(decision)) {
      throw new Error(`Invalid approval decision: ${String(decision)}`);
    }
    if (this.resolvedApprovalIds.has(requestId)) {
      throw new Error(`Approval request "${requestId}" has already been resolved and cannot be reused.`);
    }
    const entry = this.pendingApprovals.get(requestId);
    if (!entry) {
      throw new Error(`No pending approval request found for id "${requestId}".`);
    }
    this.pendingApprovals.delete(requestId);
    this.resolvedApprovalIds.add(requestId);
    if (this.resolvedApprovalIds.size > MAX_RESOLVED_APPROVAL_IDS) {
      const oldest = this.resolvedApprovalIds.values().next().value;
      if (oldest) this.resolvedApprovalIds.delete(oldest);
    }
    this.writeJsonLine({
      jsonrpc: '2.0',
      id: entry.rpcId,
      result: { decision },
    });
    this.emitEvent({
      type: 'approval_resolved',
      threadId: entry.request.threadId,
      turnId: entry.request.turnId,
      itemId: entry.request.itemId,
      decision,
      approval: entry.request,
    });
    return { ok: true, requestId, decision };
  }

  public async readAccount(): Promise<CodexAccountInfo> {
    try {
      const res = await this.sendRawRequest('account/read', { refreshToken: false });
      this.account = parseAccountInfo(res);
      this.emitEvent({ type: 'account', account: this.account });
      if (this.account.status === 'authenticated' && this.connectionState === 'auth_required') {
        this.setState('connected', '');
      } else if (this.account.status !== 'authenticated' && this.connectionState === 'connected') {
        this.setState('auth_required', this.account.note || 'Codex authentication required.');
      }
      return this.account;
    } catch (err) {
      this.account = {
        status: 'unknown',
        loginCommand: 'codex login',
        note: 'Could not verify Codex account status. Run `codex login` locally and retry.',
      };
      this.emitEvent({ type: 'account', account: this.account });
      this.setState('auth_required', this.account.note);
      throw err;
    }
  }

  public async startLogin(): Promise<{
    type: string;
    authUrl?: string;
    loginCommand: string;
    message: string;
  }> {
    const res = (await this.sendRawRequest('account/login/start', {
      type: 'chatgpt',
    })) as Record<string, unknown> | undefined;
    const rawUrl = typeof res?.authUrl === 'string' ? res.authUrl : undefined;
    // Allow only https:// URLs returned by the official Codex runtime.
    const safeUrl = rawUrl && /^https:\/\//i.test(rawUrl) ? rawUrl : undefined;
    return {
      type: String(res?.type || 'chatgpt'),
      ...(safeUrl ? { authUrl: safeUrl } : {}),
      loginCommand: 'codex login',
      message: safeUrl
        ? 'Complete sign-in in your browser using the official OpenAI login URL.'
        : 'Run `codex login` in your local terminal to authenticate.',
    };
  }

  public async listModels(): Promise<CodexModelInfo[]> {
    const res = (await this.sendRawRequest('model/list', {})) as Record<string, unknown> | undefined;
    const data = Array.isArray(res?.data) ? res.data : [];
    const models = data
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      .map((m) => ({
        id: String(m.id || m.model || ''),
        model: String(m.model || m.id || ''),
        displayName: typeof m.displayName === 'string' ? m.displayName : undefined,
        description: typeof m.description === 'string' ? m.description : undefined,
        isDefault: Boolean(m.isDefault),
        supportedReasoningEfforts: Array.isArray(m.supportedReasoningEfforts)
          ? (m.supportedReasoningEfforts as CodexModelInfo['supportedReasoningEfforts'])
          : undefined,
        defaultReasoningEffort:
          typeof m.defaultReasoningEffort === 'string' ? m.defaultReasoningEffort : undefined,
        inputModalities: Array.isArray(m.inputModalities)
          ? m.inputModalities.map((v) => String(v))
          : undefined,
        hidden: Boolean(m.hidden),
      }))
      .filter((m) => Boolean(m.id));
    this.modelsCache = models;
    return models;
  }

  public async listThreads(limit = 25): Promise<CodexThreadSummary[]> {
    const res = (await this.sendRawRequest('thread/list', {
      limit: Math.max(1, Math.min(100, Math.floor(limit))),
    })) as Record<string, unknown> | undefined;
    const data = Array.isArray(res?.data) ? res.data : [];
    return data
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
      .map((t) => ({
        id: String(t.id || ''),
        title: typeof t.title === 'string' ? t.title : undefined,
        preview: typeof t.preview === 'string' ? redactCodexText(t.preview) : undefined,
        cwd: typeof t.cwd === 'string' ? t.cwd : undefined,
        model: typeof t.model === 'string' ? t.model : undefined,
        createdAt: typeof t.createdAt === 'number' ? t.createdAt : undefined,
        updatedAt: typeof t.updatedAt === 'number' ? t.updatedAt : undefined,
      }))
      .filter((t) => Boolean(t.id));
  }

  public async startThread(params: {
    cwd: string;
    model?: string;
    security?: Partial<CodexSecurityPolicy>;
  }): Promise<CodexThreadSummary> {
    this.requireAuthenticated('starting a thread');
    const rootCheck = validateCodexWorkspaceRoot(params.cwd, this.approvedRoots);
    if (!rootCheck.ok) throw new Error(rootCheck.error);
    const secCheck = normalizeCodexSecurityPolicy(params.security);
    if (!secCheck.ok) throw new Error(secCheck.error);
    const res = (await this.sendRawRequest('thread/start', {
      cwd: rootCheck.cwd,
      sandbox: secCheck.policy.sandboxMode,
      approvalPolicy: secCheck.policy.approvalPolicy,
      ...(params.model ? { model: params.model } : {}),
    })) as Record<string, unknown> | undefined;
    const thread = (res?.thread as Record<string, unknown> | undefined) || {};
    const id = String(thread.id || res?.threadId || '').trim();
    if (!id) throw new Error('Codex App Server did not return a thread ID.');
    if (typeof thread.cwd === 'string' && thread.cwd.trim()) {
      const returnedCheck = validateCodexWorkspaceRoot(thread.cwd, this.approvedRoots);
      if (!returnedCheck.ok) {
        throw new Error(`Codex thread returned an unapproved workspace: ${returnedCheck.error}`);
      }
      this.threadWorkspaces.set(id, returnedCheck.cwd);
      this.activeCwd = returnedCheck.cwd;
    } else {
      this.threadWorkspaces.set(id, rootCheck.cwd);
      this.activeCwd = rootCheck.cwd;
    }
    this.activeThreadId = id;
    this.savedThreadIds.add(id);
    const resolvedModel = typeof thread.model === 'string' && thread.model.trim()
      ? thread.model.trim()
      : params.model?.trim();
    if (resolvedModel) {
      this.threadModels.set(id, resolvedModel);
    }
    return {
      id,
      cwd: this.threadWorkspaces.get(id),
      model: resolvedModel,
      preview: typeof thread.preview === 'string' ? thread.preview : undefined,
      status: 'idle',
    };
  }

  public async resumeThread(threadId: string): Promise<CodexThreadSummary> {
    const cleanId = String(threadId || '').trim();
    if (!cleanId) throw new Error('threadId is required.');
    const res = (await this.sendRawRequest('thread/resume', { threadId: cleanId })) as
      | Record<string, unknown>
      | undefined;
    const thread = (res?.thread as Record<string, unknown> | undefined) || {};
    const id = String(thread.id || '').trim();
    if (!id) {
      throw new Error('Codex App Server did not return a valid thread ID when resuming.');
    }
    const rawCwd = typeof thread.cwd === 'string' ? thread.cwd.trim() : '';
    if (!rawCwd) {
      throw new Error('Resumed thread cannot be verified because Codex did not return a workspace directory.');
    }
    const rootCheck = validateCodexWorkspaceRoot(rawCwd, this.approvedRoots);
    if (!rootCheck.ok) {
      throw new Error(`Resumed thread workspace rejected: ${rootCheck.error}`);
    }
    this.threadWorkspaces.set(id, rootCheck.cwd);
    const resumedModel = typeof thread.model === 'string' && thread.model.trim() ? thread.model.trim() : undefined;
    if (resumedModel) {
      this.threadModels.set(id, resumedModel);
    }
    this.activeThreadId = id;
    this.activeCwd = rootCheck.cwd;
    this.savedThreadIds.add(id);
    return {
      id,
      cwd: rootCheck.cwd,
      model: resumedModel,
      preview: typeof thread.preview === 'string' ? redactCodexText(thread.preview) : undefined,
      status: 'idle',
    };
  }

  public async startTurn(params: {
    threadId: string;
    prompt: string;
    cwd?: string;
    model?: string;
    effort?: string;
    images?: CodexImageAttachment[];
    activeModel?: CodexModelInfo | null;
    security?: Partial<CodexSecurityPolicy>;
  }): Promise<{ turnId: string; status: string }> {
    this.requireAuthenticated('running prompts');
    const cleanThreadId = String(params.threadId || '').trim();
    if (!cleanThreadId) throw new Error('threadId is required.');
    const trustedRoot = this.threadWorkspaces.get(cleanThreadId);
    if (!trustedRoot) {
      throw new Error(
        `Thread "${cleanThreadId}" does not have a verified workspace mapping. Start or resume the thread first.`
      );
    }
    const trustedCheck = validateCodexWorkspaceRoot(trustedRoot, this.approvedRoots);
    if (!trustedCheck.ok) {
      this.threadWorkspaces.delete(cleanThreadId);
      throw new Error(`Thread workspace is no longer approved: ${trustedCheck.error}`);
    }
    if (params.cwd !== undefined && params.cwd.trim()) {
      const requestedCheck = validateCodexWorkspaceRoot(params.cwd, this.approvedRoots);
      if (!requestedCheck.ok) {
        throw new Error(requestedCheck.error);
      }
      if (!isSameCodexPath(requestedCheck.cwd, trustedCheck.cwd)) {
        throw new Error('Requested workspace directory does not match this thread’s verified workspace root.');
      }
    }
    let verifiedModel: CodexModelInfo | null = null;
    if (params.images && params.images.length > 0) {
      // Never trust caller-supplied activeModel/inputModalities — verify strictly against real model/list cache.
      const lookup = (modelId?: string): CodexModelInfo | null => {
        if (modelId) {
          return this.modelsCache.find((m) => m.model === modelId || m.id === modelId) || null;
        }
        return this.modelsCache.find((m) => m.isDefault) || (this.modelsCache.length === 1 ? this.modelsCache[0] : null);
      };
      const effectiveModelId = (params.model && params.model.trim()) || this.threadModels.get(cleanThreadId) || '';
      verifiedModel = lookup(effectiveModelId || undefined);
      if (this.modelsCache.length === 0 || (effectiveModelId && !verifiedModel)) {
        try {
          await this.listModels();
        } catch {
          // Fail closed below if model capabilities remain unknown.
        }
        verifiedModel = lookup(effectiveModelId || undefined);
      }
    }
    const inputCheck = buildCodexTurnInputItems({
      prompt: params.prompt,
      images: params.images,
      activeModel: verifiedModel,
    });
    if (!inputCheck.ok) throw new Error(inputCheck.error);
    const secCheck = normalizeCodexSecurityPolicy(params.security);
    if (!secCheck.ok) throw new Error(secCheck.error);

    if (params.model && params.model.trim()) {
      this.threadModels.set(cleanThreadId, params.model.trim());
    }
    const res = (await this.sendRawRequest('turn/start', {
      threadId: cleanThreadId,
      input: inputCheck.input,
      sandboxPolicy: buildCodexSandboxPolicy(secCheck.policy, trustedCheck.cwd),
      approvalPolicy: secCheck.policy.approvalPolicy,
      ...(params.model ? { model: params.model } : {}),
      ...(params.effort ? { effort: params.effort } : {}),
    })) as Record<string, unknown> | undefined;
    const turn = (res?.turn as Record<string, unknown> | undefined) || {};
    const turnId = String(turn.id || res?.turnId || '');
    this.activeTurnId = turnId || undefined;
    return {
      turnId,
      status: String(turn.status || 'inProgress'),
    };
  }

  private verifyMappedThreadWorkspace(cleanId: string, action: string): string {
    if (!cleanId) throw new Error('threadId is required.');
    const storedRoot = this.threadWorkspaces.get(cleanId);
    if (!storedRoot) {
      throw new Error(
        `Thread "${cleanId}" does not have a verified workspace mapping. Start or resume the thread first.`
      );
    }
    const trustedCheck = validateCodexWorkspaceRoot(storedRoot, this.approvedRoots);
    if (!trustedCheck.ok) {
      this.threadWorkspaces.delete(cleanId);
      this.threadModels.delete(cleanId);
      throw new Error(`Thread workspace is no longer approved for ${action}: ${trustedCheck.error}`);
    }
    try {
      if (!fs.existsSync(trustedCheck.cwd) || !fs.statSync(trustedCheck.cwd).isDirectory()) {
        throw new Error('Approved workspace directory no longer exists.');
      }
      const realNow = fs.realpathSync.native ? fs.realpathSync.native(trustedCheck.cwd) : fs.realpathSync(trustedCheck.cwd);
      if (!isSameCodexPath(realNow, storedRoot)) {
        throw new Error('Approved workspace directory changed or was replaced.');
      }
      return realNow;
    } catch (err) {
      this.threadWorkspaces.delete(cleanId);
      this.threadModels.delete(cleanId);
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Thread workspace is no longer approved for ${action}: ${msg}`);
    }
  }

  public async readThread(
    threadId: string,
    includeTurns = false,
    existingIds: Set<string> = new Set()
  ): Promise<CodexConversationSnapshot> {
    const cleanId = String(threadId || '').trim();
    // Workstream A: require a previously verified thread-to-workspace mapping before reading metadata/history.
    const trustedCwd = this.verifyMappedThreadWorkspace(cleanId, 'reading thread');

    const res = (await this.sendRawRequest('thread/read', {
      threadId: cleanId,
      includeTurns: Boolean(includeTurns),
    })) as Record<string, unknown> | undefined;
    const thread = (res?.thread as Record<string, unknown> | undefined) || {};
    const rawCwd = typeof thread.cwd === 'string' ? thread.cwd.trim() : '';
    if (!rawCwd) {
      this.threadWorkspaces.delete(cleanId);
      this.threadModels.delete(cleanId);
      throw new Error(
        'Thread metadata cannot be returned because Codex did not return a verifiable workspace directory.'
      );
    }
    const returnedCheck = validateCodexWorkspaceRoot(rawCwd, this.approvedRoots);
    if (!returnedCheck.ok) {
      this.threadWorkspaces.delete(cleanId);
      this.threadModels.delete(cleanId);
      throw new Error(`Thread workspace rejected: ${returnedCheck.error}`);
    }
    if (!isSameCodexPath(returnedCheck.cwd, trustedCwd)) {
      this.threadWorkspaces.delete(cleanId);
      this.threadModels.delete(cleanId);
      throw new Error(
        'Returned thread workspace does not match the previously verified workspace mapping.'
      );
    }
    thread.cwd = returnedCheck.cwd;
    this.threadWorkspaces.set(cleanId, returnedCheck.cwd);
    if (typeof thread.model === 'string' && thread.model.trim()) {
      this.threadModels.set(cleanId, thread.model.trim());
    }
    const nextCursor =
      typeof res?.nextCursor === 'string'
        ? res.nextCursor
        : typeof thread.nextCursor === 'string'
        ? thread.nextCursor
        : undefined;
    const backwardsCursor =
      typeof res?.backwardsCursor === 'string'
        ? res.backwardsCursor
        : typeof thread.backwardsCursor === 'string'
        ? thread.backwardsCursor
        : undefined;
    const hasMore =
      typeof res?.hasMore === 'boolean'
        ? res.hasMore
        : typeof thread.hasMore === 'boolean'
        ? thread.hasMore
        : Boolean(nextCursor);
    return restoreConversationFromThreadRead(thread, cleanId, existingIds, {
      nextCursor: nextCursor ?? null,
      backwardsCursor: backwardsCursor ?? null,
      hasMore,
    });
  }

  public async listThreadTurns(params: {
    threadId: string;
    cursor?: string | null;
    limit?: number;
    sortDirection?: 'asc' | 'desc';
    itemsView?: 'notLoaded' | 'summary' | 'full';
    existingIds?: Set<string>;
    metadata?: { title?: string; cwd?: string; createdAt?: number; updatedAt?: number };
  }): Promise<CodexConversationSnapshot> {
    const cleanId = String(params.threadId || '').trim();
    const trustedCwd = this.verifyMappedThreadWorkspace(cleanId, 'listing thread turns');

    const cursorCheck = validateCodexCursor(params.cursor);
    if (!cursorCheck.ok) {
      throw new Error(cursorCheck.error);
    }
    const sortDirection: 'asc' | 'desc' = params.sortDirection === 'asc' ? 'asc' : 'desc';
    const itemsView: 'notLoaded' | 'summary' | 'full' =
      params.itemsView === 'notLoaded' || params.itemsView === 'summary' ? params.itemsView : 'full';
    const limit =
      typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.max(1, Math.min(100, Math.floor(params.limit)))
        : 20;

    const res = (await this.sendRawRequest('thread/turns/list', {
      threadId: cleanId,
      cursor: cursorCheck.cursor,
      limit,
      sortDirection,
      itemsView,
    })) as Record<string, unknown> | undefined;

    const turns = Array.isArray(res?.data) ? res.data : Array.isArray(res?.turns) ? res.turns : [];
    const nextCursor = typeof res?.nextCursor === 'string' && res.nextCursor.trim() ? res.nextCursor : null;
    const backwardsCursor =
      typeof res?.backwardsCursor === 'string' && res.backwardsCursor.trim() ? res.backwardsCursor : null;
    const hasMore = typeof res?.hasMore === 'boolean' ? res.hasMore : Boolean(nextCursor);

    return restoreConversationFromTurns(
      turns,
      {
        threadId: cleanId,
        title: params.metadata?.title,
        cwd: params.metadata?.cwd || trustedCwd,
        createdAt: params.metadata?.createdAt,
        updatedAt: params.metadata?.updatedAt,
      },
      {
        existingIds: params.existingIds,
        sortDirection,
        nextCursor,
        backwardsCursor,
        hasMore,
        paginationSupported: true,
      }
    );
  }

  public async listThreadItems(params: {
    threadId: string;
    turnId?: string;
    cursor?: string | null;
    limit?: number;
    sortDirection?: 'asc' | 'desc';
    turnStatus?: string;
    existingIds?: Set<string>;
  }): Promise<CodexThreadItemsPage> {
    const cleanId = String(params.threadId || '').trim();
    this.verifyMappedThreadWorkspace(cleanId, 'listing thread items');

    const cursorCheck = validateCodexCursor(params.cursor);
    if (!cursorCheck.ok) {
      throw new Error(cursorCheck.error);
    }
    const sortDirection: 'asc' | 'desc' = params.sortDirection === 'desc' ? 'desc' : 'asc';
    const limit =
      typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.max(1, Math.min(100, Math.floor(params.limit)))
        : 50;
    const cleanTurnId = typeof params.turnId === 'string' && params.turnId.trim() ? params.turnId.trim() : undefined;

    const res = (await this.sendRawRequest('thread/items/list', {
      threadId: cleanId,
      ...(cleanTurnId ? { turnId: cleanTurnId } : {}),
      cursor: cursorCheck.cursor,
      limit,
      sortDirection,
    })) as Record<string, unknown> | undefined;

    const rawItems = Array.isArray(res?.data) ? res.data : Array.isArray(res?.items) ? res.items : [];
    const nextCursor = typeof res?.nextCursor === 'string' && res.nextCursor.trim() ? res.nextCursor : null;
    const backwardsCursor =
      typeof res?.backwardsCursor === 'string' && res.backwardsCursor.trim() ? res.backwardsCursor : null;
    const hasMore = typeof res?.hasMore === 'boolean' ? res.hasMore : Boolean(nextCursor);
    const items = restoreItemsFromList(
      rawItems,
      { threadId: cleanId, turnId: cleanTurnId, turnStatus: params.turnStatus },
      { existingIds: params.existingIds, sortDirection }
    );
    const interruptedTurnIds =
      params.turnStatus === 'interrupted' && cleanTurnId ? [cleanTurnId] : [];

    return {
      threadId: cleanId,
      ...(cleanTurnId ? { turnId: cleanTurnId } : {}),
      items,
      interruptedTurnIds,
      nextCursor,
      backwardsCursor,
      sortDirection,
      hasMore,
      incomplete: hasMore,
      pagesLoaded: 1,
    };
  }

  public async listAllThreadItems(params: {
    threadId: string;
    turnId?: string;
    cursor?: string | null;
    limit?: number;
    sortDirection?: 'asc' | 'desc';
    turnStatus?: string;
    existingIds?: Set<string>;
    maxPages?: number;
  }): Promise<CodexThreadItemsPage> {
    const cleanId = String(params.threadId || '').trim();
    const cleanTurnId = typeof params.turnId === 'string' && params.turnId.trim() ? params.turnId.trim() : undefined;
    const sortDirection: 'asc' | 'desc' = params.sortDirection === 'desc' ? 'desc' : 'asc';
    const maxPages =
      typeof params.maxPages === 'number' && Number.isFinite(params.maxPages)
        ? Math.max(1, Math.min(200, Math.floor(params.maxPages)))
        : 50;
    const existingIds = params.existingIds ?? new Set<string>();
    const seenIds = new Set<string>(existingIds);
    const usedCursors = new Set<string>();
    const collected: CodexThreadItemsPage['items'] = [];
    const interruptedSet = new Set<string>(
      params.turnStatus === 'interrupted' && cleanTurnId ? [cleanTurnId] : []
    );

    let cursor: string | null = params.cursor ?? null;
    let backwardsCursor: string | null = null;
    let pagesLoaded = 0;

    while (true) {
      if (cursor !== null && usedCursors.has(cursor)) {
        return {
          threadId: cleanId,
          ...(cleanTurnId ? { turnId: cleanTurnId } : {}),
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
          threadId: cleanId,
          ...(cleanTurnId ? { turnId: cleanTurnId } : {}),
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
        // Re-validates mapped thread workspace on every page request.
        page = await this.listThreadItems({
          threadId: cleanId,
          turnId: cleanTurnId,
          cursor,
          limit: params.limit,
          sortDirection,
          turnStatus: params.turnStatus,
          existingIds: seenIds,
        });
      } catch (err) {
        const msg = redactCodexText(err instanceof Error ? err.message : String(err));
        // If workspace/auth validation failed, propagate immediately instead of swallowing security denials.
        if (/workspace|approved|mapping|unauthenticated|authenticated|not running/i.test(msg)) {
          throw err;
        }
        const isUnsupported = /method not found|-32601|unknown method|unsupported/i.test(msg);
        return {
          threadId: cleanId,
          ...(cleanTurnId ? { turnId: cleanTurnId } : {}),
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
          threadId: cleanId,
          ...(cleanTurnId ? { turnId: cleanTurnId } : {}),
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
    }
  }

  public async readConfig(): Promise<Record<string, unknown>> {
    const res = (await this.sendRawRequest('config/read', {
      includeLayers: false,
    })) as Record<string, unknown> | undefined;
    return redactCodexConfigSecrets(res?.config || res || {}) as Record<string, unknown>;
  }

  public async listPlugins(): Promise<{ supported: boolean; plugins: CodexPluginInfo[]; error?: string }> {
    return {
      supported: false,
      plugins: [],
      error:
        'Runtime plugin/list API is under development in Codex App Server and is not available for production use (experimentalApi remains disabled).',
    };
  }

  public async interruptTurn(threadId: string, turnId: string): Promise<{ ok: true }> {
    await this.sendRawRequest('turn/interrupt', { threadId, turnId });
    return { ok: true };
  }

  public async listSkills(params: {
    cwds?: string[];
    forceReload?: boolean;
    extraUserRoots?: string[];
  } = {}): Promise<CodexSkillInfo[]> {
    const cwds = params.cwds?.length ? params.cwds : this.activeCwd ? [this.activeCwd] : [];
    const safeExtraRoots = (params.extraUserRoots || []).filter(
      (r) => !isUncPath(r) && !isWindowsReservedName(r) && !isBlockedSystemRoot(r)
    );
    const res = (await this.sendRawRequest('skills/list', {
      cwds,
      forceReload: Boolean(params.forceReload),
      ...(safeExtraRoots.length > 0 && cwds[0]
        ? { perCwdExtraUserRoots: [{ cwd: cwds[0], extraUserRoots: safeExtraRoots }] }
        : {}),
    })) as Record<string, unknown> | undefined;
    const groups = Array.isArray(res?.data) ? res.data : [];
    const out: CodexSkillInfo[] = [];
    for (const group of groups) {
      if (!group || typeof group !== 'object') continue;
      const g = group as Record<string, unknown>;
      const cwd = typeof g.cwd === 'string' ? g.cwd : undefined;
      const skills = Array.isArray(g.skills) ? g.skills : [];
      for (const s of skills) {
        if (!s || typeof s !== 'object') continue;
        const sk = s as Record<string, unknown>;
        out.push({
          name: String(sk.name || ''),
          description: typeof sk.description === 'string' ? sk.description : undefined,
          path: typeof sk.path === 'string' ? sk.path : undefined,
          enabled: typeof sk.enabled === 'boolean' ? sk.enabled : undefined,
          scope: typeof sk.scope === 'string' ? sk.scope : undefined,
          cwd,
        });
      }
    }
    return out.filter((s) => Boolean(s.name));
  }

  public async listMcpServers(): Promise<CodexMcpServerStatus[]> {
    const res = (await this.sendRawRequest('mcpServerStatus/list', {
      detail: 'toolsAndAuthOnly',
    })) as Record<string, unknown> | undefined;
    const data = Array.isArray(res?.data) ? res.data : [];
    return data
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .map((s) => ({
        name: String(s.name || ''),
        authStatus: typeof s.authStatus === 'string' ? s.authStatus : undefined,
        tools: Array.isArray(s.tools)
          ? s.tools
              .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
              .map((t) => ({
                name: String(t.name || ''),
                description: typeof t.description === 'string' ? t.description : undefined,
              }))
          : s.tools && typeof s.tools === 'object'
          ? Object.values(s.tools as Record<string, Record<string, unknown>>).map((t) => ({
              name: String(t?.name || ''),
              description: typeof t?.description === 'string' ? t.description : undefined,
            }))
          : [],
        resourceCount: Array.isArray(s.resources) ? s.resources.length : undefined,
        capabilities:
          s.serverCapabilities && typeof s.serverCapabilities === 'object'
            ? (s.serverCapabilities as Record<string, unknown>)
            : null,
        error: typeof s.error === 'string' ? redactCodexText(s.error) : undefined,
      }))
      .filter((s) => Boolean(s.name));
  }

  public async reloadMcpServers(): Promise<{ ok: true }> {
    await this.sendRawRequest('config/mcpServer/reload', {});
    return { ok: true };
  }

  public async startReview(params: {
    threadId: string;
    target?: 'uncommittedChanges' | 'baseBranch' | 'commit' | 'custom';
    branch?: string;
    sha?: string;
    instructions?: string;
    delivery?: 'inline' | 'detached';
  }): Promise<{ turnId?: string; reviewThreadId?: string }> {
    this.requireAuthenticated('running a code review');
    const cleanThreadId = String(params.threadId || '').trim();
    if (!cleanThreadId) {
      throw new Error('threadId is required.');
    }
    const storedRoot = this.threadWorkspaces.get(cleanThreadId);
    if (!storedRoot) {
      throw new Error(
        `Thread "${cleanThreadId}" does not have a verified workspace mapping. Start or resume the thread first.`
      );
    }
    const trustedCheck = validateCodexWorkspaceRoot(storedRoot, this.approvedRoots);
    if (!trustedCheck.ok) {
      this.threadWorkspaces.delete(cleanThreadId);
      throw new Error(`Thread workspace is no longer approved for review: ${trustedCheck.error}`);
    }
    const targetKind = params.target || 'uncommittedChanges';
    const target =
      targetKind === 'baseBranch'
        ? { type: 'baseBranch', branch: params.branch || 'main' }
        : targetKind === 'commit'
        ? { type: 'commit', sha: params.sha || 'HEAD' }
        : targetKind === 'custom'
        ? { type: 'custom', instructions: String(params.instructions || '').trim() }
        : { type: 'uncommittedChanges' };
    const res = (await this.sendRawRequest('review/start', {
      threadId: cleanThreadId,
      target,
      delivery: params.delivery || 'inline',
    })) as Record<string, unknown> | undefined;
    const turn = res?.turn as Record<string, unknown> | undefined;
    return {
      turnId: typeof turn?.id === 'string' ? turn.id : undefined,
      reviewThreadId: typeof res?.reviewThreadId === 'string' ? res.reviewThreadId : undefined,
    };
  }
}
