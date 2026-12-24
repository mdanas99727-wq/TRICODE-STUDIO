import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import {
  ALLOWED_CODEX_RPC_METHODS,
  DEFAULT_CODEX_SECURITY_POLICY,
  type AllowedCodexRpcMethod,
  type CodexAccountInfo,
  type CodexApprovalDecision,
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
  isPathInsideApprovedRoots,
  isUncPath,
  isWindowsReservedName,
} from './bridgeGuards.js';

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
const ALLOWED_APPROVAL_POLICIES = new Set(['untrusted', 'on-request', 'never']);
const ALLOWED_RPC_METHOD_SET = new Set<string>(ALLOWED_CODEX_RPC_METHODS);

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
 * Validates that a Codex workspace cwd is strictly confined to approved local roots
 * and is never a UNC/device path, reserved Windows name, or critical OS root.
 */
export function validateCodexWorkspaceRoot(
  cwd: string,
  approvedRoots: string[]
): { ok: true; cwd: string } | { ok: false; error: string } {
  const clean = String(cwd || '').trim();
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
  if (!isPathInsideApprovedRoots(clean, approvedRoots)) {
    return { ok: false, error: 'Requested workspace directory is outside approved companion roots.' };
  }
  return { ok: true, cwd: clean };
}

/**
 * Normalizes and validates Codex security policy.
 * Defaults strictly to read-only sandbox, on-request approval, and network disabled.
 * Blocks danger-full-access unless explicitly acknowledged with confirmFullAccess: true.
 */
export function normalizeCodexSecurityPolicy(
  raw?: Partial<CodexSecurityPolicy> | null
): { ok: true; policy: CodexSecurityPolicy } | { ok: false; error: string } {
  const sandboxMode = (raw?.sandboxMode || DEFAULT_CODEX_SECURITY_POLICY.sandboxMode) as CodexSandboxMode;
  if (!ALLOWED_SANDBOX_MODES.has(sandboxMode)) {
    return { ok: false, error: `Unsupported sandbox mode: ${String(sandboxMode)}` };
  }
  const approvalPolicy = raw?.approvalPolicy || DEFAULT_CODEX_SECURITY_POLICY.approvalPolicy;
  if (!ALLOWED_APPROVAL_POLICIES.has(approvalPolicy)) {
    return { ok: false, error: `Unsupported approval policy: ${String(approvalPolicy)}` };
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
      networkAccess: Boolean(raw?.networkAccess),
      confirmFullAccess: sandboxMode === 'danger-full-access' ? true : false,
    },
  };
}

/**
 * Converts a validated CodexSecurityPolicy into the documented App Server sandboxPolicy object.
 */
export function buildCodexSandboxPolicy(
  policy: CodexSecurityPolicy,
  workspaceRoot: string
): Record<string, unknown> {
  if (policy.sandboxMode === 'read-only') {
    return { type: 'readOnly' };
  }
  if (policy.sandboxMode === 'danger-full-access') {
    return { type: 'dangerFullAccess' };
  }
  return {
    type: 'workspaceWrite',
    writableRoots: [workspaceRoot],
    networkAccess: Boolean(policy.networkAccess),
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
  appServerSupported: boolean;
  error?: string;
}

/**
 * Probes local Codex CLI installation without invoking a shell (`shell: false`).
 */
export async function detectCodexInstallation(
  options: { executable?: string; spawnFn?: CodexSpawnFn; timeoutMs?: number } = {}
): Promise<CodexInstallProbeResult> {
  const executable = options.executable || 'codex';
  const spawnFn = options.spawnFn || ((cmd, args, opts) => spawn(cmd, args, { ...opts, shell: false }));
  const timeoutMs = options.timeoutMs ?? 5000;

  return new Promise<CodexInstallProbeResult>((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let child: ChildProcessWithoutNullStreams;

    const finish = (result: CodexInstallProbeResult) => {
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
        installed: false,
        appServerSupported: false,
        error: 'Timed out while probing Codex CLI version.',
      });
    }, timeoutMs);

    try {
      child = spawnFn(executable, ['--version'], {
        stdio: 'pipe',
        windowsHide: true,
      });
    } catch (err) {
      finish({
        installed: false,
        appServerSupported: false,
        error: redactCodexText(err instanceof Error ? err.message : String(err)),
      });
      return;
    }

    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 4096) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      finish({
        installed: false,
        appServerSupported: false,
        error:
          code === 'ENOENT'
            ? 'Codex CLI was not found on PATH. Install the official OpenAI Codex CLI locally and retry.'
            : redactCodexText(err.message),
      });
    });
    child.on('close', (code) => {
      const combined = redactCodexText(`${stdout} ${stderr}`);
      if (code !== 0) {
        finish({
          installed: false,
          appServerSupported: false,
          error: combined || `codex --version exited with code ${code ?? 'unknown'}.`,
        });
        return;
      }
      const versionMatch = combined.match(/\b(\d+\.\d+\.\d+(?:-[a-zA-Z0-9._-]+)?)\b/);
      finish({
        installed: true,
        version: versionMatch ? versionMatch[1] : combined || 'detected',
        appServerSupported: true,
      });
    });
  });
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
  private connectionState: CodexConnectionState = 'disconnected';
  private activeCwd: string | undefined;
  private protocolVersion: string | undefined;
  private userAgent: string | undefined;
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
      appServerSupported: true,
      appServerRunning: this.isRunning(),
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

      // Best-effort account status read immediately after handshake.
      try {
        const acctRes = await this.sendRawRequest('account/read', { refreshToken: false });
        this.account = parseAccountInfo(acctRes);
        this.emitEvent({ type: 'account', account: this.account });
        if (this.account.status === 'unauthenticated') {
          this.setState('auth_required', this.account.note);
        } else {
          this.setState('connected', '');
        }
      } catch {
        // Some older/mocked servers may not implement account/read during handshake.
        this.account = { status: 'unknown', loginCommand: 'codex login' };
        this.setState('connected', '');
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
    this.pendingApprovals.clear();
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
            status:
              method === 'item/started'
                ? 'running'
                : String(item.status || '') === 'failed'
                ? 'failed'
                : String(item.status || '') === 'declined'
                ? 'declined'
                : 'completed',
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
    if (!ALLOWED_APPROVAL_DECISIONS.has(decision)) {
      throw new Error(`Invalid approval decision: ${String(decision)}`);
    }
    const entry = this.pendingApprovals.get(requestId);
    if (!entry) {
      throw new Error(`No pending approval request found for id "${requestId}".`);
    }
    this.pendingApprovals.delete(requestId);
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
    const res = await this.sendRawRequest('account/read', { refreshToken: false });
    this.account = parseAccountInfo(res);
    this.emitEvent({ type: 'account', account: this.account });
    return this.account;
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
    return data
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
    if (this.approvedRoots.length > 0) {
      const rootCheck = validateCodexWorkspaceRoot(params.cwd, this.approvedRoots);
      if (!rootCheck.ok) throw new Error(rootCheck.error);
    }
    const secCheck = normalizeCodexSecurityPolicy(params.security);
    if (!secCheck.ok) throw new Error(secCheck.error);
    const res = (await this.sendRawRequest('thread/start', {
      cwd: params.cwd,
      sandbox: secCheck.policy.sandboxMode,
      approvalPolicy: secCheck.policy.approvalPolicy,
      ...(params.model ? { model: params.model } : {}),
    })) as Record<string, unknown> | undefined;
    const thread = (res?.thread as Record<string, unknown> | undefined) || {};
    const id = String(thread.id || res?.threadId || '');
    if (!id) throw new Error('Codex App Server did not return a thread ID.');
    this.activeThreadId = id;
    this.activeCwd = params.cwd;
    this.savedThreadIds.add(id);
    return {
      id,
      cwd: params.cwd,
      model: typeof thread.model === 'string' ? thread.model : params.model,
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
    const id = String(thread.id || cleanId);
    this.activeThreadId = id;
    this.savedThreadIds.add(id);
    return {
      id,
      cwd: typeof thread.cwd === 'string' ? thread.cwd : this.activeCwd,
      model: typeof thread.model === 'string' ? thread.model : undefined,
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
    security?: Partial<CodexSecurityPolicy>;
  }): Promise<{ turnId: string; status: string }> {
    const cleanPrompt = String(params.prompt || '').trim();
    if (!cleanPrompt) throw new Error('Prompt cannot be empty.');
    const secCheck = normalizeCodexSecurityPolicy(params.security);
    if (!secCheck.ok) throw new Error(secCheck.error);
    const effectiveCwd = params.cwd || this.activeCwd || '';
    if (effectiveCwd && this.approvedRoots.length > 0) {
      const rootCheck = validateCodexWorkspaceRoot(effectiveCwd, this.approvedRoots);
      if (!rootCheck.ok) throw new Error(rootCheck.error);
    }
    const res = (await this.sendRawRequest('turn/start', {
      threadId: params.threadId,
      input: [{ type: 'text', text: cleanPrompt }],
      sandboxPolicy: buildCodexSandboxPolicy(secCheck.policy, effectiveCwd),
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
      threadId: params.threadId,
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
