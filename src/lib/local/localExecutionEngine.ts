/**
 * Phase 10 — ONE Shared Local Tool Execution Engine.
 *
 * Used identically by BOTH:
 *   - Claude Code Terminal (`origin: 'terminal'`)
 *   - Automatic CLI / Brain Orchestrator (`origin: 'auto-cli'`)
 *
 * Invariants:
 *   - NEVER fabricates or simulates success when Companion Bridge is disconnected.
 *   - Enforces `evaluateLocalExecutionPermission` on every single invocation.
 *   - Redacts API keys / Bearer tokens / secrets from stdout, stderr, and error previews.
 *   - Tracks real PID, duration, exit code, output verification, timeouts, and cancellation.
 *   - Emits execution records through a single hook so both modes stay synchronized.
 */

import type { ExecutionOrigin, PermissionMode } from '../../shared/types.js';
import { redactSecrets } from '../security.js';
import { getToolAdapter } from './adapters/index.js';
import { evaluateLocalExecutionPermission } from './localPermissions.js';
import type {
  BridgeDiscoveryResult,
  BridgeExecResult,
  BridgeHeartbeatResult,
  BridgeOutputVerifyResult,
  LocalExecutionRecord,
  LocalPermissionDecision,
  LocalPermissionProfile,
  LocalProcessInfo,
  LocalToolInvocation,
  LocalToolRecord,
} from './types.js';

export interface LocalExecutionTransport {
  heartbeat: () => Promise<BridgeHeartbeatResult>;
  discoverTools: (params: {
    root?: string;
    overrides?: Record<string, string>;
    probeBlenderCapabilities?: boolean;
    toolIds?: string[];
  }) => Promise<BridgeDiscoveryResult>;
  execTool: (
    params: {
      toolId: string;
      executablePath: string;
      args: string[];
      cwd?: string;
      root?: string;
      env?: Record<string, string>;
      stdin?: string;
      timeoutMs?: number;
      stream?: boolean;
      processId: string;
    },
    callbacks?: {
      onStart?: (info: { processId: string; pid: number }) => void;
      onStdout?: (chunk: string) => void;
      onStderr?: (chunk: string) => void;
    },
    signal?: AbortSignal
  ) => Promise<BridgeExecResult>;
  listProcesses: () => Promise<{ ok: boolean; processes: LocalProcessInfo[]; error?: string }>;
  cancelProcess: (processId: string) => Promise<{ ok: boolean; cancelled: boolean; error?: string }>;
  verifyOutput: (params: { root?: string; outputPath: string }) => Promise<BridgeOutputVerifyResult>;
}

export interface LocalExecutionEngineContext {
  bridgeConnected: boolean;
  tools: LocalToolRecord[];
  approvedRoots: string[];
  trustedWorkspaces: string[];
  permissionProfile: LocalPermissionProfile;
  permissionMode: PermissionMode;
  overrides?: Record<string, string>;
  onRecord?: (record: LocalExecutionRecord) => void;
  onProcessesChanged?: (processes: LocalProcessInfo[]) => void;
}

export interface LocalExecutionOutcome {
  ok: boolean;
  record: LocalExecutionRecord;
  permission: LocalPermissionDecision;
  execResult?: BridgeExecResult;
  outputVerification?: BridgeOutputVerifyResult;
  error?: string;
}

function makeProcessId(toolId: string): string {
  return `lproc_${toolId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function makeCommandPreview(executablePath: string, args: string[]): string {
  const base = executablePath.split(/[\\/]/).pop() || executablePath;
  const safeArgs = args.slice(0, 8).map((a) => redactSecrets(a).slice(0, 80));
  return `${base} ${safeArgs.join(' ')}`.trim().slice(0, 240);
}

export function resolveToolExecutable(
  invocation: LocalToolInvocation,
  tools: LocalToolRecord[],
  overrides?: Record<string, string>
): { executablePath?: string; error?: string } {
  if (invocation.executablePath && invocation.executablePath.trim()) {
    return { executablePath: invocation.executablePath.trim() };
  }
  const ov = overrides?.[invocation.toolId]?.trim();
  if (ov) {
    return { executablePath: ov };
  }
  const rec = tools.find((t) => t.id.toLowerCase() === invocation.toolId.toLowerCase());
  if (!rec) {
    return { error: `Tool "${invocation.toolId}" is not registered in the Local Tool Registry.` };
  }
  if (!rec.installed || !rec.executablePath) {
    return { error: `${rec.name} is not installed or unavailable on this device (${rec.status}).` };
  }
  if (rec.status === 'permission_denied') {
    return { error: `Permission denied when probing ${rec.name}.` };
  }
  if (rec.status === 'version_incompatible') {
    return { error: rec.error || `${rec.name} version is incompatible.` };
  }
  return { executablePath: rec.executablePath };
}

export async function executeLocalToolInvocation(params: {
  origin: ExecutionOrigin;
  invocation: LocalToolInvocation;
  context: LocalExecutionEngineContext;
  transport: LocalExecutionTransport;
  callbacks?: {
    onStart?: (info: { processId: string; pid: number }) => void;
    onStdout?: (chunk: string) => void;
    onStderr?: (chunk: string) => void;
  };
  signal?: AbortSignal;
}): Promise<LocalExecutionOutcome> {
  const { origin, invocation, context, transport, callbacks, signal } = params;
  const processId = makeProcessId(invocation.toolId);
  const startedAt = Date.now();
  const cwd = invocation.cwd || invocation.root || context.approvedRoots[0] || '';

  // 1. Evaluate permissions & Trusted Workspace boundary FIRST (even if offline!)
  const permission = evaluateLocalExecutionPermission({
    invocation,
    profile: context.permissionProfile,
    permissionMode: context.permissionMode,
    approvedRoots: context.approvedRoots,
    trustedWorkspaces: context.trustedWorkspaces,
  });

  if (!permission.allowed) {
    const blockedRecord: LocalExecutionRecord = {
      id: `lexec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      processId,
      toolId: invocation.toolId,
      action: invocation.action,
      origin,
      commandPreview: makeCommandPreview(invocation.executablePath || invocation.toolId, invocation.args),
      cwd,
      status: permission.decision === 'ask' ? 'needs_confirmation' : 'blocked',
      error: permission.reason,
      outputPath: invocation.outputPath,
      startedAt,
      completedAt: Date.now(),
      durationMs: 0,
      permissionProfile: context.permissionProfile,
    };
    context.onRecord?.(blockedRecord);
    return {
      ok: false,
      record: blockedRecord,
      permission,
      error: permission.reason,
    };
  }

  // 2. Refuse to fabricate execution if Companion Bridge is offline
  if (!context.bridgeConnected) {
    const err = 'Local Companion Bridge is disconnected. Start companion-bridge.mjs on your machine to execute local tools.';
    const offlineRecord: LocalExecutionRecord = {
      id: `lexec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      processId,
      toolId: invocation.toolId,
      action: invocation.action,
      origin,
      commandPreview: makeCommandPreview(invocation.toolId, invocation.args),
      cwd,
      status: 'error',
      error: err,
      startedAt,
      completedAt: Date.now(),
      durationMs: 0,
      permissionProfile: context.permissionProfile,
    };
    context.onRecord?.(offlineRecord);
    return { ok: false, record: offlineRecord, permission, error: err };
  }

  // 3. Resolve real executable path (no guesswork!)
  const resolved = resolveToolExecutable(invocation, context.tools, context.overrides);
  if (!resolved.executablePath) {
    const err = resolved.error || `Executable not found for ${invocation.toolId}.`;
    const missingRecord: LocalExecutionRecord = {
      id: `lexec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      processId,
      toolId: invocation.toolId,
      action: invocation.action,
      origin,
      commandPreview: makeCommandPreview(invocation.toolId, invocation.args),
      cwd,
      status: 'error',
      error: err,
      startedAt,
      completedAt: Date.now(),
      durationMs: 0,
      permissionProfile: context.permissionProfile,
    };
    context.onRecord?.(missingRecord);
    return { ok: false, record: missingRecord, permission, error: err };
  }

  const commandPreview = makeCommandPreview(resolved.executablePath, invocation.args);
  const runningRecord: LocalExecutionRecord = {
    id: `lexec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    processId,
    toolId: invocation.toolId,
    action: invocation.action,
    origin,
    commandPreview,
    cwd,
    status: 'running',
    outputPath: invocation.outputPath,
    startedAt,
    permissionProfile: context.permissionProfile,
  };
  context.onRecord?.(runningRecord);

  // 4. Execute through Companion Bridge v3
  let execResult: BridgeExecResult;
  try {
    execResult = await transport.execTool(
      {
        toolId: invocation.toolId,
        executablePath: resolved.executablePath,
        args: invocation.args,
        cwd: invocation.cwd,
        root: invocation.root,
        env: invocation.env,
        stdin: invocation.stdin,
        timeoutMs: invocation.timeoutMs,
        stream: invocation.stream,
        processId,
      },
      {
        onStart: (info) => {
          context.onRecord?.({ ...runningRecord, pid: info.pid });
          callbacks?.onStart?.(info);
        },
        onStdout: (chunk) => callbacks?.onStdout?.(redactSecrets(chunk)),
        onStderr: (chunk) => callbacks?.onStderr?.(redactSecrets(chunk)),
      },
      signal
    );
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err));
    const failed: LocalExecutionRecord = {
      ...runningRecord,
      status: signal?.aborted ? 'cancelled' : 'error',
      error: msg,
      completedAt: Date.now(),
      durationMs: Date.now() - startedAt,
    };
    context.onRecord?.(failed);
    return { ok: false, record: failed, permission, error: msg };
  }

  // 5. Optional real output verification inside approved roots
  let outputVerification: BridgeOutputVerifyResult | undefined;
  if (invocation.verifyOutput && invocation.outputPath && execResult.ok) {
    try {
      outputVerification = await transport.verifyOutput({
        root: invocation.root,
        outputPath: invocation.outputPath,
      });
    } catch (err) {
      outputVerification = {
        ok: false,
        exists: false,
        isFile: false,
        size: 0,
        error: redactSecrets(err instanceof Error ? err.message : String(err)),
      };
    }
  }

  const finalStatus: LocalExecutionRecord['status'] = execResult.timedOut
    ? 'timeout'
    : execResult.cancelled
    ? 'cancelled'
    : execResult.ok
    ? 'ok'
    : 'error';

  const outputOk = outputVerification ? outputVerification.ok && outputVerification.exists && outputVerification.size > 0 : true;
  const completed: LocalExecutionRecord = {
    ...runningRecord,
    status: finalStatus === 'ok' && !outputOk ? 'error' : finalStatus,
    exitCode: execResult.exitCode,
    pid: execResult.pid,
    stdoutPreview: redactSecrets(execResult.stdout || '').slice(0, 1200),
    stderrPreview: redactSecrets(execResult.stderr || '').slice(0, 1200),
    error:
      execResult.error
        ? redactSecrets(execResult.error)
        : finalStatus === 'ok' && !outputOk
        ? `Output verification failed: ${invocation.outputPath} was not created or is empty.`
        : undefined,
    outputVerified: outputVerification ? outputOk : undefined,
    completedAt: Date.now(),
    durationMs: execResult.durationMs || Date.now() - startedAt,
  };
  context.onRecord?.(completed);

  return {
    ok: completed.status === 'ok',
    record: completed,
    permission,
    execResult,
    outputVerification,
    error: completed.error,
  };
}

export async function runToolQuickTest(params: {
  toolId: string;
  origin: ExecutionOrigin;
  context: LocalExecutionEngineContext;
  transport: LocalExecutionTransport;
}): Promise<LocalExecutionOutcome> {
  const adapter = getToolAdapter(params.toolId);
  const args = adapter?.buildQuickTestArgs
    ? adapter.buildQuickTestArgs(params.context.tools.find((t) => t.id === params.toolId))
    : ['--version'];
  return executeLocalToolInvocation({
    origin: params.origin,
    invocation: {
      toolId: params.toolId,
      action: 'quick_test',
      args,
      isMutating: false,
      timeoutMs: 12000,
    },
    context: params.context,
    transport: params.transport,
  });
}
