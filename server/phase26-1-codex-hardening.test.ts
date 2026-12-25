import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  buildCodexSandboxPolicy,
  CodexAppServerClient,
  detectCodexInstallation,
  normalizeCodexSecurityPolicy,
  validateCodexWorkspaceRoot,
  validateRawSandboxPolicy,
  type CodexSpawnFn,
} from './codexAppServer.js';
import { BRIDGE_VERSION, generateCompanionBridgeScript } from '../src/lib/companionTemplate.js';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('Could not allocate free port')));
      }
    });
    srv.on('error', reject);
  });
}

function createMockChild(
  onRequest?: (
    msg: Record<string, unknown>,
    handle: {
      send: (o: Record<string, unknown>) => void;
      sendRawStdout: (text: string) => void;
      sendRawStderr: (text: string) => void;
      exit: (c: number) => void;
    }
  ) => void
) {
  const ee = new EventEmitter() as unknown as ChildProcessWithoutNullStreams;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sent: Array<Record<string, unknown>> = [];
  let closed = false;

  const handle = {
    child: ee,
    sent,
    send: (obj: Record<string, unknown>) => stdout.write(`${JSON.stringify(obj)}\n`),
    sendRawStdout: (text: string) => stdout.write(text),
    sendRawStderr: (text: string) => stderr.write(text),
    exit: (code: number) => {
      if (closed) return;
      closed = true;
      (ee as unknown as { exitCode: number }).exitCode = code;
      stdout.end();
      stderr.end();
      ee.emit('close', code);
    },
  };

  Object.assign(ee, {
    stdin,
    stdout,
    stderr,
    pid: 51515,
    exitCode: null,
    killed: false,
    kill: () => {
      (ee as unknown as { killed: boolean }).killed = true;
      setImmediate(() => handle.exit(0));
      return true;
    },
  });

  let buf = '';
  stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const msg = JSON.parse(trimmed) as Record<string, unknown>;
      sent.push(msg);
      onRequest?.(msg, handle);
    }
  });

  return handle;
}

function writeFakeCodexScript(
  binDir: string,
  options: {
    authenticated?: boolean;
    supportsAppServerHelp?: boolean;
    approvedRoot?: string;
    outsideRoot?: string;
    rpcLogPath?: string;
    emitApprovalOnTurn?: boolean;
  }
): string {
  const scriptPath = path.join(binDir, 'codex');
  const code = `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const args = process.argv.slice(2);
const cfg = ${JSON.stringify({
    authenticated: options.authenticated !== false,
    supportsAppServerHelp: options.supportsAppServerHelp !== false,
    approvedRoot: options.approvedRoot || '',
    outsideRoot: options.outsideRoot || '',
    rpcLogPath: options.rpcLogPath || '',
    emitApprovalOnTurn: Boolean(options.emitApprovalOnTurn),
  })};

if (args[0] === '--version') {
  console.log('codex-cli 0.50.0');
  process.exit(0);
}
if (args[0] === 'app-server' && args[1] === '--help') {
  if (!cfg.supportsAppServerHelp) {
    console.error('unknown subcommand: app-server');
    process.exit(2);
  }
  console.log('Usage: codex app-server --listen stdio://');
  process.exit(0);
}
if (args[0] === 'app-server') {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
  const log = (obj) => {
    if (cfg.rpcLogPath) {
      fs.appendFileSync(cfg.rpcLogPath, JSON.stringify(obj) + '\\n', 'utf8');
    }
  };
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed);
    log(msg);
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11', userAgent: 'mock-codex/0.50.0' } });
    } else if (msg.method === 'account/read') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: cfg.authenticated
          ? { account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: false }
          : { account: null, requiresOpenaiAuth: true },
      });
    } else if (msg.method === 'thread/start') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: { thread: { id: 'thr_bridge_ok', cwd: msg.params && msg.params.cwd ? msg.params.cwd : cfg.approvedRoot } },
      });
    } else if (msg.method === 'thread/resume') {
      const tid = msg.params && msg.params.threadId;
      if (tid === 'thr_outside') {
        send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: tid, cwd: cfg.outsideRoot } } });
      } else if (tid === 'thr_missing_cwd') {
        send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: tid } } });
      } else {
        send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: tid, cwd: cfg.approvedRoot } } });
      }
    } else if (msg.method === 'turn/start') {
      if (cfg.emitApprovalOnTurn) {
        send({
          jsonrpc: '2.0',
          id: 777,
          method: 'item/commandExecution/requestApproval',
          params: { threadId: msg.params.threadId, turnId: 'turn_bridge_1', command: 'echo test' },
        });
      }
      send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_bridge_1', status: 'inProgress' } } });
    } else if (msg.method === 'review/start') {
      send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'rev_1' } } });
    }
  });
  process.on('SIGTERM', () => process.exit(0));
  return;
}
process.exit(1);
`;
  fs.writeFileSync(scriptPath, code, { encoding: 'utf8', mode: 0o755 });
  return scriptPath;
}

async function startTempBridge(opts: {
  approvedRoot: string;
  outsideRoot: string;
  authenticated?: boolean;
  supportsAppServerHelp?: boolean;
  emitApprovalOnTurn?: boolean;
}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p261-bridge-'));
  const binDir = path.join(tmpDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const rpcLogPath = path.join(tmpDir, 'rpc.jsonl');
  writeFakeCodexScript(binDir, {
    authenticated: opts.authenticated,
    supportsAppServerHelp: opts.supportsAppServerHelp,
    approvedRoot: opts.approvedRoot,
    outsideRoot: opts.outsideRoot,
    rpcLogPath,
    emitApprovalOnTurn: opts.emitApprovalOnTurn,
  });

  const bridgeScriptPath = path.join(tmpDir, 'companion-bridge.mjs');
  fs.writeFileSync(bridgeScriptPath, generateCompanionBridgeScript('http://localhost:3000'), 'utf8');

  const port = await getFreePort();
  const token = 'test-pairing-token-p261-isolated';
  const child: ChildProcess = spawn(
    process.execPath,
    [bridgeScriptPath, '--port', String(port), '--cwd', opts.approvedRoot, '--token', token, '--allowed-origin', 'http://localhost:3000'],
    {
      env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Bridge startup timeout')), 5000);
    let out = '';
    child.stdout?.on('data', (d) => {
      out += d.toString('utf8');
      if (out.includes('Companion Bridge ready')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr?.on('data', (d) => {
      out += d.toString('utf8');
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Bridge exited early (${code}): ${out}`));
    });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const reqJson = async (
    method: string,
    route: string,
    body?: Record<string, unknown>,
    headers: Record<string, string> = {}
  ) => {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        Origin: 'http://localhost:3000',
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = (await res.json()) as Record<string, unknown>;
    return { status: res.status, data };
  };

  const readRpcLog = (): Array<Record<string, unknown>> => {
    if (!fs.existsSync(rpcLogPath)) return [];
    return fs
      .readFileSync(rpcLogPath, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  };

  const close = async () => {
    try {
      await fetch(`${baseUrl}/codex/stop`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, Origin: 'http://localhost:3000', 'Content-Type': 'application/json' },
        body: '{}',
      });
    } catch {
      // ignore
    }
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 1500);
      child.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };

  return { baseUrl, token, reqJson, readRpcLog, close };
}

test('P26.1 [1-5,8-10,13-15]: real companion-bridge.mjs HTTP route hardening against isolated mock Codex', async () => {
  const rootParent = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p261-ws-'));
  const approvedRoot = path.join(rootParent, 'approved-project');
  const outsideRoot = path.join(rootParent, 'outside-project');
  const symlinkEscape = path.join(approvedRoot, 'escape-link');
  fs.mkdirSync(approvedRoot, { recursive: true });
  fs.mkdirSync(outsideRoot, { recursive: true });
  fs.symlinkSync(outsideRoot, symlinkEscape, 'dir');

  const bridge = await startTempBridge({
    approvedRoot,
    outsideRoot,
    authenticated: true,
    supportsAppServerHelp: true,
    emitApprovalOnTurn: true,
  });

  try {
    assert.equal(BRIDGE_VERSION, '3.7.0');

    // [14] Auth & Origin protections remain enforced on /codex/*
    const noAuth = await fetch(`${bridge.baseUrl}/codex/status`);
    assert.equal(noAuth.status, 401);

    const badOrigin = await fetch(`${bridge.baseUrl}/codex/status`, {
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        Origin: 'https://evil.example',
      },
    });
    assert.equal(badOrigin.status, 403);

    // Status probe confirms CLI + app-server subcommand cleanly
    const stBefore = await bridge.reqJson('GET', '/codex/status');
    assert.equal(stBefore.status, 200);
    assert.equal(stBefore.data.codexInstalled, true);
    assert.equal(stBefore.data.appServerSubcommandAvailable, true);
    assert.equal(stBefore.data.initialized, false);

    // Start Codex App Server over stdio://
    const started = await bridge.reqJson('POST', '/codex/start', { cwd: approvedRoot });
    assert.equal(started.status, 200);
    assert.equal((started.data.status as Record<string, unknown>).initialized, true);
    assert.equal((started.data.status as Record<string, unknown>).authenticated, true);

    // [6] Symlink escape rejected on /codex/start and thread/start
    const symThread = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'thread/start',
      params: { cwd: symlinkEscape, sandbox: 'read-only', approvalPolicy: 'on-request' },
    });
    assert.equal(symThread.status, 403);

    // [10] Unsupported 'untrusted' approval policy rejected
    const untrustedStart = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'thread/start',
      params: { cwd: approvedRoot, sandbox: 'read-only', approvalPolicy: 'untrusted' },
    });
    assert.equal(untrustedStart.status, 400);

    // [8] danger-full-access requires explicit confirmation
    const unconfirmedThread = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'thread/start',
      params: { cwd: approvedRoot, sandbox: 'danger-full-access', approvalPolicy: 'on-request' },
    });
    assert.equal(unconfirmedThread.status, 400);

    // Start valid thread inside approved root
    const okThread = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'thread/start',
      params: { cwd: approvedRoot, sandbox: 'workspace-write', approvalPolicy: 'on-request' },
    });
    assert.equal(okThread.status, 200);

    // [3] Unknown thread IDs cannot execute turns
    const unknownTurn = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'turn/start',
      params: { threadId: 'thr_unknown', input: [{ type: 'text', text: 'hi' }], sandboxMode: 'read-only' },
    });
    assert.equal(unknownTurn.status, 403);

    // [1] turn/start rejects writableRoots outside approved roots
    const evilWritable = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'turn/start',
      params: {
        threadId: 'thr_bridge_ok',
        input: [{ type: 'text', text: 'write outside' }],
        sandboxPolicy: { type: 'workspaceWrite', writableRoots: [outsideRoot], networkAccess: false },
        approvalPolicy: 'on-request',
      },
    });
    assert.equal(evilWritable.status, 403);

    // [4] Mismatched workspace cwd on turn/start is rejected
    const mismatchCwd = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'turn/start',
      params: {
        threadId: 'thr_bridge_ok',
        cwd: outsideRoot,
        input: [{ type: 'text', text: 'mismatch' }],
        sandboxMode: 'workspace-write',
        approvalPolicy: 'on-request',
      },
    });
    assert.equal(mismatchCwd.status, 403);

    // [10] Unsupported 'untrusted' approval policy rejected on turn/start
    const untrustedTurn = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'turn/start',
      params: {
        threadId: 'thr_bridge_ok',
        input: [{ type: 'text', text: 'hi' }],
        sandboxMode: 'read-only',
        approvalPolicy: 'untrusted',
      },
    });
    assert.equal(untrustedTurn.status, 400);

    // [2 & 9] turn/start reconstructs workspaceWrite policy strictly from trusted root, networkAccess false by default
    const okTurn = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'turn/start',
      params: {
        threadId: 'thr_bridge_ok',
        input: [{ type: 'text', text: 'inspect project' }],
        sandboxMode: 'workspace-write',
        approvalPolicy: 'on-request',
      },
    });
    assert.equal(okTurn.status, 200);
    await new Promise((r) => setTimeout(r, 80));

    const forwardedTurn = bridge
      .readRpcLog()
      .filter((m) => m.method === 'turn/start')
      .pop();
    assert.ok(forwardedTurn);
    const forwardedParams = forwardedTurn.params as Record<string, unknown>;
    const realApproved = fs.realpathSync(approvedRoot);
    assert.deepEqual(forwardedParams.sandboxPolicy, {
      type: 'workspaceWrite',
      writableRoots: [realApproved],
      networkAccess: false,
    });
    assert.equal(forwardedParams.approvalPolicy, 'on-request');

    // [13] First approval succeeds; duplicate replay is rejected with 409
    const firstAppr = await bridge.reqJson('POST', '/codex/approval', {
      requestId: 'appr_777',
      decision: 'decline',
    });
    assert.equal(firstAppr.status, 200);

    const dupAppr = await bridge.reqJson('POST', '/codex/approval', {
      requestId: 'appr_777',
      decision: 'accept',
    });
    assert.equal(dupAppr.status, 409);

    // [5] thread/resume rejects unapproved workspace & missing cwd
    const badResumeOutside = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'thread/resume',
      params: { threadId: 'thr_outside' },
    });
    assert.equal(badResumeOutside.status, 403);

    const badResumeMissing = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'thread/resume',
      params: { threadId: 'thr_missing_cwd' },
    });
    assert.equal(badResumeMissing.status, 403);

    const goodResume = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'thread/resume',
      params: { threadId: 'thr_valid_resumed' },
    });
    assert.equal(goodResume.status, 200);

    // [15] Process cleanup works cleanly after /codex/stop
    const stopped = await bridge.reqJson('POST', '/codex/stop', {});
    assert.equal(stopped.status, 200);
    const stAfter = await bridge.reqJson('GET', '/codex/status');
    assert.equal(stAfter.data.appServerRunning, false);
    assert.equal(stAfter.data.initialized, false);
    assert.equal(stAfter.data.pendingApprovalCount, 0);
  } finally {
    await bridge.close();
    fs.rmSync(rootParent, { recursive: true, force: true });
  }
});

test('P26.1 [11-12]: app-server support is not falsely confirmed from --version alone, and auth_required blocks turn/start', async () => {
  const rootParent = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p261-auth-'));
  const approvedRoot = path.join(rootParent, 'ws');
  const outsideRoot = path.join(rootParent, 'out');
  fs.mkdirSync(approvedRoot, { recursive: true });
  fs.mkdirSync(outsideRoot, { recursive: true });

  // [11] CLI returns --version OK but app-server --help fails
  const probeOnlyVersion = await detectCodexInstallation({
    executable: 'codex',
    spawnFn: (_cmd, args) => {
      const h = createMockChild();
      setImmediate(() => {
        if (args[0] === '--version') {
          h.sendRawStdout('codex-cli 0.40.0\n');
          h.exit(0);
        } else {
          h.sendRawStderr('unknown subcommand: app-server\n');
          h.exit(2);
        }
      });
      return h.child;
    },
  });
  assert.equal(probeOnlyVersion.installed, true);
  assert.equal(probeOnlyVersion.version, '0.40.0');
  assert.equal(probeOnlyVersion.appServerSubcommandAvailable, false);
  assert.equal(probeOnlyVersion.appServerSupported, false);

  // [11] Real bridge HTTP status also reports appServerSupported === false when subcommand unavailable
  const noAppSrvBridge = await startTempBridge({
    approvedRoot,
    outsideRoot,
    supportsAppServerHelp: false,
  });
  try {
    const st = await noAppSrvBridge.reqJson('GET', '/codex/status');
    assert.equal(st.data.codexInstalled, true);
    assert.equal(st.data.appServerSubcommandAvailable, false);
    assert.equal(st.data.appServerSupported, false);
  } finally {
    await noAppSrvBridge.close();
  }

  // [12] Real bridge in auth_required state blocks turn/start
  const unauthBridge = await startTempBridge({
    approvedRoot,
    outsideRoot,
    authenticated: false,
    supportsAppServerHelp: true,
  });
  try {
    const started = await unauthBridge.reqJson('POST', '/codex/start', { cwd: approvedRoot });
    assert.equal((started.data.status as Record<string, unknown>).connectionState, 'auth_required');
    assert.equal((started.data.status as Record<string, unknown>).authenticated, false);

    const turnBlocked = await unauthBridge.reqJson('POST', '/codex/rpc', {
      method: 'turn/start',
      params: { threadId: 'thr_any', input: [{ type: 'text', text: 'hello' }] },
    });
    assert.equal(turnBlocked.status, 403);
    assert.match(String(turnBlocked.data.error || ''), /authentication must be confirmed/i);
  } finally {
    await unauthBridge.close();
    fs.rmSync(rootParent, { recursive: true, force: true });
  }
});

test('P26.1 [6-7,8-10]: unit guards reject symlink escape, traversal, untrusted policy, bad sandboxPolicy fields, and unconfirmed full access', () => {
  const rootParent = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p261-unit-'));
  const approvedRoot = path.join(rootParent, 'project');
  const outsideRoot = path.join(rootParent, 'outside');
  const nestedDir = path.join(approvedRoot, 'src', 'nested');
  const symlinkDir = path.join(approvedRoot, 'evil-symlink');
  fs.mkdirSync(nestedDir, { recursive: true });
  fs.mkdirSync(outsideRoot, { recursive: true });
  fs.symlinkSync(outsideRoot, symlinkDir, 'dir');

  try {
    // Legitimate nested project directory remains allowed
    assert.equal(validateCodexWorkspaceRoot(nestedDir, [approvedRoot]).ok, true);
    // [6] Symlink escape rejected
    assert.equal(validateCodexWorkspaceRoot(symlinkDir, [approvedRoot]).ok, false);
    // [7] Path traversal rejected
    assert.equal(validateCodexWorkspaceRoot(path.join(approvedRoot, '..', 'outside'), [approvedRoot]).ok, false);
    // UNC, reserved names, OS roots rejected
    assert.equal(validateCodexWorkspaceRoot('\\\\server\\share\\dir', [approvedRoot]).ok, false);
    assert.equal(validateCodexWorkspaceRoot('/etc/passwd', [approvedRoot]).ok, false);

    // [10] 'untrusted' rejected; 'on-request' default; 'never' explicit
    assert.equal(normalizeCodexSecurityPolicy({ approvalPolicy: 'untrusted' as never }).ok, false);
    assert.equal(normalizeCodexSecurityPolicy({ approvalPolicy: 'on-failure' as never }).ok, false);
    const def = normalizeCodexSecurityPolicy();
    assert.equal(def.ok, true);
    if (def.ok) {
      assert.equal(def.policy.sandboxMode, 'read-only');
      assert.equal(def.policy.approvalPolicy, 'on-request');
      assert.equal(def.policy.networkAccess, false);
      assert.deepEqual(buildCodexSandboxPolicy(def.policy, approvedRoot), { type: 'readOnly' });
    }

    // [8] danger-full-access requires explicit confirmation
    assert.equal(normalizeCodexSecurityPolicy({ sandboxMode: 'danger-full-access' }).ok, false);
    assert.equal(
      normalizeCodexSecurityPolicy({ sandboxMode: 'danger-full-access', confirmFullAccess: true }).ok,
      true
    );

    // Raw sandboxPolicy validator rejects unknown fields, mismatched writableRoots, and readOnly networkAccess
    assert.equal(
      validateRawSandboxPolicy({ type: 'workspaceWrite', writableRoots: [outsideRoot] }, approvedRoot, false).ok,
      false
    );
    assert.equal(
      validateRawSandboxPolicy({ type: 'readOnly', extraField: true }, approvedRoot, false).ok,
      false
    );
    assert.equal(
      validateRawSandboxPolicy({ type: 'readOnly', networkAccess: true }, approvedRoot, false).ok,
      false
    );
    assert.equal(
      validateRawSandboxPolicy({ type: 'dangerFullAccess' }, approvedRoot, false).ok,
      false
    );
    assert.equal(
      validateRawSandboxPolicy({ type: 'workspaceWrite', writableRoots: [approvedRoot], networkAccess: false }, approvedRoot, false).ok,
      true
    );
  } finally {
    fs.rmSync(rootParent, { recursive: true, force: true });
  }
});

test('P26.1 [client]: CodexAppServerClient rejects unknown threads, mismatched cwd, unverified resume, auth_required turns, and duplicate approvals', async () => {
  const rootParent = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p261-cli-'));
  const approvedRoot = path.join(rootParent, 'project');
  const outsideRoot = path.join(rootParent, 'outside');
  fs.mkdirSync(approvedRoot, { recursive: true });
  fs.mkdirSync(outsideRoot, { recursive: true });

  const makeSpawn = (authenticated: boolean): CodexSpawnFn => {
    return () => {
      const h = createMockChild((msg, handle) => {
        if (msg.method === 'initialize') {
          handle.send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11', userAgent: 'mock/1.0' } });
        } else if (msg.method === 'account/read') {
          handle.send({
            jsonrpc: '2.0',
            id: msg.id,
            result: authenticated
              ? { account: { type: 'chatgpt' }, requiresOpenaiAuth: false }
              : { account: null, requiresOpenaiAuth: true },
          });
        } else if (msg.method === 'thread/start') {
          handle.send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_ok', cwd: approvedRoot } } });
        } else if (msg.method === 'thread/resume') {
          const tid = (msg.params as Record<string, unknown>)?.threadId;
          handle.send({
            jsonrpc: '2.0',
            id: msg.id,
            result: { thread: { id: tid, cwd: tid === 'thr_bad' ? outsideRoot : approvedRoot } },
          });
        } else if (msg.method === 'turn/start') {
          handle.send({
            jsonrpc: '2.0',
            id: 888,
            method: 'item/commandExecution/requestApproval',
            params: { threadId: 'thr_ok', turnId: 'turn_1', command: 'echo ok' },
          });
          handle.send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_1', status: 'inProgress' } } });
        }
      });
      return h.child;
    };
  };

  try {
    const client = new CodexAppServerClient({
      cwd: approvedRoot,
      approvedRoots: [approvedRoot],
      spawnFn: makeSpawn(true),
    });
    assert.equal(client.getStatus().initialized, false);
    assert.equal(client.getStatus().appServerSupported, false);

    const st = await client.start();
    assert.equal(st.initialized, true);
    assert.equal(st.authenticated, true);
    assert.equal(st.appServerSupported, true);

    await assert.rejects(() => client.startTurn({ threadId: 'thr_missing', prompt: 'hi' }), /verified workspace/i);
    await assert.rejects(() => client.resumeThread('thr_bad'), /rejected/i);

    await client.startThread({ cwd: approvedRoot });
    await assert.rejects(
      () => client.startTurn({ threadId: 'thr_ok', prompt: 'hi', cwd: outsideRoot }),
      /outside approved/i
    );

    await client.startTurn({ threadId: 'thr_ok', prompt: 'run check', cwd: approvedRoot });
    await new Promise((r) => setTimeout(r, 25));
    const okAppr = client.respondToApproval('appr_888', 'decline');
    assert.equal(okAppr.ok, true);
    assert.throws(() => client.respondToApproval('appr_888', 'accept'), /already been resolved/i);
    await client.stop();
    assert.equal(client.getStatus().initialized, false);

    // Phase 26.1.1: unauthenticated client fails closed on startThread, startTurn, and startReview
    const unauthClient = new CodexAppServerClient({
      cwd: approvedRoot,
      approvedRoots: [approvedRoot],
      spawnFn: makeSpawn(false),
    });
    await unauthClient.start();
    await assert.rejects(
      () => unauthClient.startThread({ cwd: approvedRoot }),
      /authentication must be confirmed/i
    );
    await assert.rejects(
      () => unauthClient.startTurn({ threadId: 'thr_ok', prompt: 'nope' }),
      /authentication must be confirmed/i
    );
    await assert.rejects(
      () => unauthClient.startReview({ threadId: 'thr_ok' }),
      /authentication must be confirmed/i
    );
    await unauthClient.stop();

    // Generated companion script remains valid ESM
    const script = generateCompanionBridgeScript('https://tricode.example');
    const syntax = spawnSync(process.execPath, ['--input-type=module', '--check'], {
      input: script,
      encoding: 'utf8',
    });
    assert.equal(syntax.status, 0, syntax.stderr);
  } finally {
    fs.rmSync(rootParent, { recursive: true, force: true });
  }
});
