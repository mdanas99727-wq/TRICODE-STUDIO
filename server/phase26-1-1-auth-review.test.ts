import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { BRIDGE_VERSION, generateCompanionBridgeScript } from '../src/lib/companionTemplate.js';
import { CodexAppServerClient, type CodexSpawnFn } from './codexAppServer.js';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to get free port'));
        return;
      }
      const p = addr.port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function createMockChild(
  onMessage: (msg: Record<string, unknown>, handle: { send: (obj: Record<string, unknown>) => void }) => void
) {
  const proc = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    exitCode: number | null;
    killed: boolean;
    kill: () => boolean;
  };
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.exitCode = null;
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
    proc.exitCode = 0;
    setImmediate(() => proc.emit('close', 0));
    return true;
  };
  const send = (obj: Record<string, unknown>) => {
    proc.stdout.write(`${JSON.stringify(obj)}\n`);
  };
  let buf = '';
  proc.stdin.on('data', (d) => {
    buf += d.toString('utf8');
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      onMessage(JSON.parse(line), { send });
    }
  });
  return { child: proc as unknown as ReturnType<CodexSpawnFn>, send };
}

async function startTempAuthBridge(opts: {
  approvedRoot: string;
  outsideRoot: string;
  accountMode: 'authenticated' | 'unauthenticated' | 'error';
}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p2611-bridge-'));
  const binDir = path.join(tmpDir, 'bin');
  const scriptPath = path.join(tmpDir, 'companion-bridge.mjs');
  const modeFile = path.join(tmpDir, 'account-mode.txt');
  const rpcLogPath = path.join(tmpDir, 'rpc-log.jsonl');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(modeFile, opts.accountMode, 'utf8');

  const bridgeScript = generateCompanionBridgeScript('http://localhost:3000');
  const syntaxCheck = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: bridgeScript,
    encoding: 'utf8',
  });
  assert.equal(syntaxCheck.status, 0, syntaxCheck.stderr);
  fs.writeFileSync(scriptPath, bridgeScript, 'utf8');

  const mockCodexPath = path.join(binDir, 'codex');
  const mockCodexCode = `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const args = process.argv.slice(2);
const modeFile = ${JSON.stringify(modeFile)};
const rpcLogPath = ${JSON.stringify(rpcLogPath)};
const approvedRoot = ${JSON.stringify(opts.approvedRoot)};
if (args[0] === '--version') { console.log('codex 0.118.0'); process.exit(0); }
if (args[0] === 'app-server' && args[1] === '--help') { console.log('Usage: codex app-server --listen stdio://'); process.exit(0); }
if (args[0] === 'app-server') {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    fs.appendFileSync(rpcLogPath, JSON.stringify({ method: msg.method, params: msg.params }) + '\\n');
    const mode = fs.readFileSync(modeFile, 'utf8').trim();
    if (msg.method === 'initialize') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11', userAgent: 'mock/1.0' } }));
    } else if (msg.method === 'account/read') {
      if (mode === 'error') {
        console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: 'account backend unavailable' } }));
      } else if (mode === 'unauthenticated') {
        console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { account: null, requiresOpenaiAuth: true } }));
      } else {
        console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { account: { type: 'chatgpt' }, requiresOpenaiAuth: false } }));
      }
    } else if (msg.method === 'account/login/start') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { type: 'chatgpt', authUrl: 'https://auth.openai.com/mock' } }));
    } else if (msg.method === 'model/list') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { data: [{ id: 'gpt-5-codex', model: 'gpt-5-codex' }] } }));
    } else if (msg.method === 'thread/start') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_auth_ok', cwd: msg.params?.cwd || approvedRoot } } }));
    } else if (msg.method === 'thread/resume') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: msg.params?.threadId || 'thr_res', cwd: approvedRoot } } }));
    } else if (msg.method === 'turn/start') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_auth_ok', status: 'inProgress' } } }));
    } else if (msg.method === 'review/start') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'rev_ok' }, reviewThreadId: 'rev_thr_1' } }));
    } else {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
    }
  });
}
`;
  fs.writeFileSync(mockCodexPath, mockCodexCode, { mode: 0o755 });

  const port = await getFreePort();
  const token = 'p2611-secret-token';
  const child = spawn(
    process.execPath,
    [scriptPath, '--port', String(port), '--cwd', opts.approvedRoot, '--token', token, '--allowed-origin', 'http://localhost:3000'],
    {
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH || ''}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Bridge startup timeout')), 5000);
    let out = '';
    child.stdout?.on('data', (d) => {
      out += d.toString('utf8');
      if (out.includes('Companion Bridge ready')) {
        clearTimeout(t);
        resolve();
      }
    });
    child.once('exit', (code) => {
      clearTimeout(t);
      reject(new Error(`Bridge exited early (${code}): ${out}`));
    });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const reqJson = async (method: string, route: string, body?: Record<string, unknown>) => {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        Origin: 'http://localhost:3000',
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
  };

  const setAccountMode = (mode: 'authenticated' | 'unauthenticated' | 'error') => {
    fs.writeFileSync(modeFile, mode, 'utf8');
  };

  const readRpcLog = () => {
    if (!fs.existsSync(rpcLogPath)) return [] as Array<{ method: string; params?: Record<string, unknown> }>;
    return fs
      .readFileSync(rpcLogPath, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { method: string; params?: Record<string, unknown> });
  };

  const close = async () => {
    try {
      await reqJson('POST', '/codex/stop', {});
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

  return { baseUrl, reqJson, setAccountMode, readRpcLog, close };
}

test('P26.1.1 [1-13]: live companion bridge enforces fail-closed auth & review workspace re-validation', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p2611-ws-'));
  const approvedRoot = path.join(parent, 'approved');
  const outsideRoot = path.join(parent, 'outside');
  fs.mkdirSync(approvedRoot, { recursive: true });
  fs.mkdirSync(outsideRoot, { recursive: true });

  const bridge = await startTempAuthBridge({ approvedRoot, outsideRoot, accountMode: 'error' });
  try {
    assert.equal(BRIDGE_VERSION, '3.7.0');

    // [1] account/read failure sets status='unknown' and connectionState='auth_required' (fail-closed)
    const startedErr = await bridge.reqJson('POST', '/codex/start', { cwd: approvedRoot });
    assert.equal(startedErr.status, 200);
    const stErr = startedErr.data.status as Record<string, unknown>;
    assert.equal(stErr.connectionState, 'auth_required');
    assert.equal(stErr.authenticated, false);
    assert.equal((stErr.account as Record<string, unknown>).status, 'unknown');

    // [2-4] Metadata/status/login flow remain accessible while unverified
    assert.equal((await bridge.reqJson('GET', '/codex/status')).status, 200);
    assert.equal((await bridge.reqJson('POST', '/codex/rpc', { method: 'model/list', params: {} })).status, 200);
    assert.equal(
      (await bridge.reqJson('POST', '/codex/rpc', { method: 'account/login/start', params: { type: 'chatgpt' } })).status,
      200
    );

    // [5-7] unknown auth blocks thread/start, turn/start, and review/start
    assert.equal(
      (await bridge.reqJson('POST', '/codex/rpc', { method: 'thread/start', params: { cwd: approvedRoot } })).status,
      403
    );
    assert.equal(
      (await bridge.reqJson('POST', '/codex/rpc', { method: 'turn/start', params: { threadId: 'thr_auth_ok', input: [{ type: 'text', text: 'hi' }] } })).status,
      403
    );
    assert.equal(
      (await bridge.reqJson('POST', '/codex/rpc', { method: 'review/start', params: { threadId: 'thr_auth_ok' } })).status,
      403
    );

    // [8] Switch to unauthenticated -> reconnect -> still fail-closed on coding ops
    bridge.setAccountMode('unauthenticated');
    const recUnauth = await bridge.reqJson('POST', '/codex/reconnect', {});
    assert.equal((recUnauth.data.status as Record<string, unknown>).connectionState, 'auth_required');
    assert.equal(
      (await bridge.reqJson('POST', '/codex/rpc', { method: 'thread/start', params: { cwd: approvedRoot } })).status,
      403
    );
    assert.equal(
      (await bridge.reqJson('POST', '/codex/rpc', { method: 'turn/start', params: { threadId: 'thr_auth_ok', input: [{ type: 'text', text: 'hi' }] } })).status,
      403
    );
    assert.equal(
      (await bridge.reqJson('POST', '/codex/rpc', { method: 'review/start', params: { threadId: 'thr_auth_ok' } })).status,
      403
    );

    // [9] Auth recovery: reconnect once authenticated -> coding ops unlocked
    bridge.setAccountMode('authenticated');
    const recAuth = await bridge.reqJson('POST', '/codex/reconnect', {});
    assert.equal((recAuth.data.status as Record<string, unknown>).connectionState, 'connected');
    assert.equal((recAuth.data.status as Record<string, unknown>).authenticated, true);

    const thr = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'thread/start',
      params: { cwd: approvedRoot, sandbox: 'read-only', approvalPolicy: 'on-request' },
    });
    assert.equal(thr.status, 200);

    // [10] Unknown threadId rejected on review/start
    assert.equal(
      (await bridge.reqJson('POST', '/codex/rpc', { method: 'review/start', params: { threadId: 'thr_unknown' } })).status,
      403
    );

    // [11] Valid review succeeds and NEVER forwards browser-supplied cwd
    const revOk = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'review/start',
      params: { threadId: 'thr_auth_ok', cwd: outsideRoot, target: { type: 'uncommittedChanges' } },
    });
    assert.equal(revOk.status, 200);
    const revCall = bridge.readRpcLog().filter((e) => e.method === 'review/start').pop();
    assert.ok(revCall);
    assert.equal('cwd' in (revCall.params || {}), false);

    // [12-13] Symlink-redirected/removed workspace root is rejected on review/start and thread mapping deleted
    const subWs = path.join(approvedRoot, 'sub-proj');
    fs.mkdirSync(subWs, { recursive: true });
    const thrSub = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'thread/start',
      params: { cwd: subWs, sandbox: 'read-only', approvalPolicy: 'on-request' },
    });
    assert.equal(thrSub.status, 200);
    fs.rmSync(subWs, { recursive: true, force: true });
    fs.symlinkSync(outsideRoot, subWs, 'dir');

    const revEscaped = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'review/start',
      params: { threadId: 'thr_auth_ok', target: { type: 'uncommittedChanges' } },
    });
    assert.equal(revEscaped.status, 403);
    assert.match(String(revEscaped.data.error || ''), /no longer approved|symlink|escape/i);

    // Restore directory; stale deleted mapping must still require re-creating/resuming thread
    fs.rmSync(subWs, { recursive: true, force: true });
    fs.mkdirSync(subWs, { recursive: true });
    const revAfterDelete = await bridge.reqJson('POST', '/codex/rpc', {
      method: 'review/start',
      params: { threadId: 'thr_auth_ok', target: { type: 'uncommittedChanges' } },
    });
    assert.equal(revAfterDelete.status, 403);
  } finally {
    await bridge.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('P26.1.1 [unit]: CodexAppServerClient fails closed when account/read throws and recovers on readAccount()', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p2611-cli-'));
  const approvedRoot = path.join(parent, 'proj');
  const outsideRoot = path.join(parent, 'outside');
  fs.mkdirSync(approvedRoot, { recursive: true });
  fs.mkdirSync(outsideRoot, { recursive: true });

  let mode: 'error' | 'authenticated' = 'error';
  const spawnFn: CodexSpawnFn = () => {
    const h = createMockChild((msg, handle) => {
      if (msg.method === 'initialize') {
        handle.send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11', userAgent: 'mock/1.0' } });
      } else if (msg.method === 'account/read') {
        if (mode === 'error') {
          handle.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: 'boom' } });
        } else {
          handle.send({ jsonrpc: '2.0', id: msg.id, result: { account: { type: 'chatgpt' } } });
        }
      } else if (msg.method === 'thread/start') {
        handle.send({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_cli_1', cwd: (msg.params as Record<string, unknown>)?.cwd } } });
      } else if (msg.method === 'review/start') {
        handle.send({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'rev_1' } } });
      }
    });
    return h.child;
  };

  const client = new CodexAppServerClient({
    cwd: approvedRoot,
    approvedRoots: [approvedRoot],
    spawnFn,
  });

  try {
    const st = await client.start();
    assert.equal(st.connectionState, 'auth_required');
    assert.equal(st.account.status, 'unknown');
    assert.equal(st.authenticated, false);

    await assert.rejects(() => client.startThread({ cwd: approvedRoot }), /authentication must be confirmed/i);
    await assert.rejects(() => client.startTurn({ threadId: 'thr_cli_1', prompt: 'hi' }), /authentication must be confirmed/i);
    await assert.rejects(() => client.startReview({ threadId: 'thr_cli_1' }), /authentication must be confirmed/i);

    mode = 'authenticated';
    const acct = await client.readAccount();
    assert.equal(acct.status, 'authenticated');
    assert.equal(client.getStatus().connectionState, 'connected');

    const thr = await client.startThread({ cwd: approvedRoot });
    assert.equal(thr.id, 'thr_cli_1');
    const rev = await client.startReview({ threadId: thr.id });
    assert.equal(rev.turnId, 'rev_1');
  } finally {
    await client.stop();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
