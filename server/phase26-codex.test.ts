import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  buildCodexSandboxPolicy,
  CodexAppServerClient,
  detectCodexInstallation,
  isAllowedCodexRpcMethod,
  normalizeCodexSecurityPolicy,
  redactCodexText,
  validateCodexWorkspaceRoot,
  type CodexSpawnFn,
} from './codexAppServer.js';
import {
  BRIDGE_VERSION,
  generateCompanionBridgeScript,
} from '../src/lib/companionTemplate.js';
import { createCodexCapabilityMatrix } from '../src/lib/codexClient.js';
import type { CodexStreamEvent } from '../src/shared/codexTypes.js';

interface MockServerHandle {
  child: ChildProcessWithoutNullStreams;
  sent: Array<Record<string, unknown>>;
  sendServerJson: (obj: Record<string, unknown>) => void;
  sendRawLine: (line: string) => void;
  sendStderr: (text: string) => void;
  exit: (code: number) => void;
}

function createMockCodexChild(
  onRequest?: (msg: Record<string, unknown>, handle: MockServerHandle) => void
): MockServerHandle {
  const ee = new EventEmitter() as unknown as ChildProcessWithoutNullStreams;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sent: Array<Record<string, unknown>> = [];
  let closed = false;

  const handle: MockServerHandle = {
    child: ee,
    sent,
    sendServerJson: (obj) => {
      stdout.write(`${JSON.stringify(obj)}\n`);
    },
    sendRawLine: (line) => {
      stdout.write(`${line}\n`);
    },
    sendStderr: (text) => {
      stderr.write(text);
    },
    exit: (code) => {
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
    pid: 42424,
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
      if (onRequest) {
        onRequest(msg, handle);
      }
    }
  });

  return handle;
}

const TEST_WORKSPACE = path.join(os.tmpdir(), 'tricode-codex-test-ws');

function makeDefaultSpawn(
  opts: {
    authenticated?: boolean;
    onRequest?: (msg: Record<string, unknown>, handle: MockServerHandle) => void;
    onSpawn?: (handle: MockServerHandle, command: string, args: string[]) => void;
  } = {}
): CodexSpawnFn {
  return (command, args) => {
    const handle = createMockCodexChild((msg, h) => {
      if (msg.method === 'initialize') {
        h.sendServerJson({
          jsonrpc: '2.0',
          id: msg.id,
          result: { protocolVersion: '2025-11', userAgent: 'codex-mock/1.2.3' },
        });
        return;
      }
      if (msg.method === 'account/read') {
        h.sendServerJson({
          jsonrpc: '2.0',
          id: msg.id,
          result:
            opts.authenticated === false
              ? { account: null, requiresOpenaiAuth: true }
              : { account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: false },
        });
        return;
      }
      opts.onRequest?.(msg, h);
    });
    opts.onSpawn?.(handle, command, args);
    return handle.child;
  };
}

test('P26 [1]: detects Codex CLI version with shell disabled and handles missing binary', async () => {
  const detected = await detectCodexInstallation({
    executable: 'codex',
    spawnFn: (cmd, args) => {
      assert.equal(cmd, 'codex');
      const handle = createMockCodexChild();
      setImmediate(() => {
        if (args[0] === '--version') {
          handle.sendRawLine('codex-cli 0.48.1');
        } else if (args[0] === 'app-server' && args[1] === '--help') {
          handle.sendRawLine('Usage: codex app-server --listen stdio://');
        }
        handle.exit(0);
      });
      return handle.child;
    },
  });
  assert.equal(detected.installed, true);
  assert.equal(detected.version, '0.48.1');
  assert.equal(detected.appServerSubcommandAvailable, true);
  assert.equal(detected.appServerSupported, true);

  const missing = await detectCodexInstallation({
    executable: 'codex',
    spawnFn: () => {
      const handle = createMockCodexChild();
      setImmediate(() => {
        const err = Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' });
        handle.child.emit('error', err);
      });
      return handle.child;
    },
  });
  assert.equal(missing.installed, false);
  assert.match(missing.error || '', /not found on PATH/i);
});

test('P26 [2]: App Server startup sends initialize + initialized over stdio:// and shuts down cleanly', async () => {
  let spawnedArgs: string[] = [];
  let handleRef!: MockServerHandle;
  const client = new CodexAppServerClient({
    cwd: TEST_WORKSPACE,
    approvedRoots: [TEST_WORKSPACE],
    spawnFn: makeDefaultSpawn({
      onSpawn: (h, _cmd, args) => {
        handleRef = h;
        spawnedArgs = args;
      },
    }),
  });

  const status = await client.start();
  assert.deepEqual(spawnedArgs, ['app-server', '--listen', 'stdio://']);
  assert.equal(status.connectionState, 'connected');
  assert.equal(status.appServerRunning, true);
  assert.equal(status.account.status, 'authenticated');
  assert.equal(status.protocolVersion, '2025-11');
  assert.equal(handleRef.sent[0].method, 'initialize');
  assert.equal(handleRef.sent[1].method, 'initialized');
  assert.equal(handleRef.sent[2].method, 'account/read');

  await client.stop();
  assert.equal(client.isRunning(), false);
  assert.equal(client.getStatus().connectionState, 'disconnected');
});

test('P26 [3]: reports auth_required cleanly when unauthenticated and never exposes tokens', async () => {
  const client = new CodexAppServerClient({
    cwd: TEST_WORKSPACE,
    approvedRoots: [TEST_WORKSPACE],
    spawnFn: makeDefaultSpawn({
      authenticated: false,
      onRequest: (msg, h) => {
        if (msg.method === 'account/login/start') {
          h.sendServerJson({
            jsonrpc: '2.0',
            id: msg.id,
            result: { type: 'chatgpt', authUrl: 'https://auth.openai.com/device?code=SAFE' },
          });
        }
      },
    }),
  });

  const status = await client.start();
  assert.equal(status.connectionState, 'auth_required');
  assert.equal(status.account.status, 'unauthenticated');
  assert.equal(status.account.loginCommand, 'codex login');

  const login = await client.startLogin();
  assert.equal(login.authUrl, 'https://auth.openai.com/device?code=SAFE');
  await client.stop();
});

test('P26 [4-7]: thread lifecycle, streaming events, turn failure, and turn cancellation', async () => {
  let handleRef!: MockServerHandle;
  const events: CodexStreamEvent[] = [];
  const client = new CodexAppServerClient({
    cwd: TEST_WORKSPACE,
    approvedRoots: [TEST_WORKSPACE],
    spawnFn: makeDefaultSpawn({
      onSpawn: (h) => {
        handleRef = h;
      },
      onRequest: (msg, h) => {
        if (msg.method === 'thread/start') {
          h.sendServerJson({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_1', model: 'mock-model' } } });
        } else if (msg.method === 'thread/list') {
          h.sendServerJson({ jsonrpc: '2.0', id: msg.id, result: { data: [{ id: 'thr_1', preview: 'Fix bug' }] } });
        } else if (msg.method === 'thread/resume') {
          h.sendServerJson({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_1', cwd: TEST_WORKSPACE } } });
        } else if (msg.method === 'turn/start') {
          h.sendServerJson({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn_1', status: 'inProgress' } } });
        } else if (msg.method === 'turn/interrupt') {
          h.sendServerJson({ jsonrpc: '2.0', id: msg.id, result: {} });
        }
      },
    }),
  });
  client.on('event', (ev) => events.push(ev));

  await client.start();
  const thread = await client.startThread({ cwd: TEST_WORKSPACE });
  assert.equal(thread.id, 'thr_1');
  const listed = await client.listThreads();
  assert.equal(listed.length, 1);
  const resumed = await client.resumeThread('thr_1');
  assert.equal(resumed.id, 'thr_1');

  const turn = await client.startTurn({
    threadId: 'thr_1',
    prompt: 'Inspect repo',
    cwd: TEST_WORKSPACE,
  });
  assert.equal(turn.turnId, 'turn_1');

  handleRef.sendServerJson({
    jsonrpc: '2.0',
    method: 'item/agentMessage/delta',
    params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'itm_1', delta: 'Scanning files...' },
  });
  handleRef.sendServerJson({
    jsonrpc: '2.0',
    method: 'item/commandExecution/outputDelta',
    params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'cmd_1', delta: 'PASS 10 tests' },
  });
  handleRef.sendServerJson({
    jsonrpc: '2.0',
    method: 'turn/completed',
    params: { threadId: 'thr_1', turn: { id: 'turn_1', status: 'failed', error: { message: 'rate limit' } } },
  });
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(events.some((e) => e.type === 'agent_delta' && e.delta === 'Scanning files...'), true);
  assert.equal(events.some((e) => e.type === 'command_output' && e.delta === 'PASS 10 tests'), true);
  assert.equal(events.some((e) => e.type === 'turn_failed' && e.error === 'rate limit'), true);

  await client.interruptTurn('thr_1', 'turn_1');
  assert.equal(handleRef.sent.some((m) => m.method === 'turn/interrupt'), true);
  await client.stop();
});

test('P26 [8]: interactive approvals never auto-approve and send exact user decision', async () => {
  let handleRef!: MockServerHandle;
  const events: CodexStreamEvent[] = [];
  const client = new CodexAppServerClient({
    cwd: TEST_WORKSPACE,
    approvedRoots: [TEST_WORKSPACE],
    spawnFn: makeDefaultSpawn({
      onSpawn: (h) => {
        handleRef = h;
      },
    }),
  });
  client.on('event', (ev) => events.push(ev));
  await client.start();

  // Command execution approval request
  handleRef.sendServerJson({
    jsonrpc: '2.0',
    id: 901,
    method: 'item/commandExecution/requestApproval',
    params: { threadId: 'thr_1', command: 'npm test', reason: 'Run tests' },
  });
  // File change approval request
  handleRef.sendServerJson({
    jsonrpc: '2.0',
    id: 902,
    method: 'item/fileChange/requestApproval',
    params: { threadId: 'thr_1', changes: [{ path: 'src/index.ts', kind: 'modify' }] },
  });
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(client.getPendingApprovals().length, 2);
  // Ensure neither request was auto-answered
  assert.equal(handleRef.sent.some((m) => m.id === 901 || m.id === 902), false);

  client.respondToApproval('appr_901', 'accept');
  client.respondToApproval('appr_902', 'decline');
  await new Promise((r) => setTimeout(r, 20));

  const reply901 = handleRef.sent.find((m) => m.id === 901);
  const reply902 = handleRef.sent.find((m) => m.id === 902);
  assert.deepEqual(reply901?.result, { decision: 'accept' });
  assert.deepEqual(reply902?.result, { decision: 'decline' });
  assert.equal(client.getPendingApprovals().length, 0);

  // Unknown/stale approval ID throws
  assert.throws(() => client.respondToApproval('appr_999', 'accept'));
  await client.stop();
});

test('P26 [9-10]: sandbox enforcement and workspace isolation block unsafe roots and unconfirmed full access', () => {
  const defaultSec = normalizeCodexSecurityPolicy();
  assert.equal(defaultSec.ok, true);
  if (defaultSec.ok) {
    assert.equal(defaultSec.policy.sandboxMode, 'read-only');
    assert.equal(defaultSec.policy.approvalPolicy, 'on-request');
    assert.equal(defaultSec.policy.networkAccess, false);
    assert.deepEqual(buildCodexSandboxPolicy(defaultSec.policy, TEST_WORKSPACE), { type: 'readOnly' });
  }

  const unconfirmedFull = normalizeCodexSecurityPolicy({ sandboxMode: 'danger-full-access' });
  assert.equal(unconfirmedFull.ok, false);

  const confirmedFull = normalizeCodexSecurityPolicy({
    sandboxMode: 'danger-full-access',
    confirmFullAccess: true,
  });
  assert.equal(confirmedFull.ok, true);

  const writePolicy = buildCodexSandboxPolicy(
    { sandboxMode: 'workspace-write', approvalPolicy: 'on-request', networkAccess: false },
    TEST_WORKSPACE
  );
  assert.deepEqual(writePolicy, {
    type: 'workspaceWrite',
    writableRoots: [TEST_WORKSPACE],
    networkAccess: false,
  });

  // Workspace isolation
  assert.equal(validateCodexWorkspaceRoot(TEST_WORKSPACE, [TEST_WORKSPACE]).ok, true);
  assert.equal(validateCodexWorkspaceRoot('/etc', [TEST_WORKSPACE]).ok, false);
  assert.equal(validateCodexWorkspaceRoot('\\\\evil\\share', [TEST_WORKSPACE]).ok, false);
  assert.equal(validateCodexWorkspaceRoot(path.join(TEST_WORKSPACE, '..', 'escape'), [TEST_WORKSPACE]).ok, false);
  assert.equal(validateCodexWorkspaceRoot(TEST_WORKSPACE, []).ok, false);
});

test('P26 [11-12]: discovers models, skills, and MCP servers and reloads MCP configuration', async () => {
  const client = new CodexAppServerClient({
    cwd: TEST_WORKSPACE,
    approvedRoots: [TEST_WORKSPACE],
    spawnFn: makeDefaultSpawn({
      onRequest: (msg, h) => {
        if (msg.method === 'model/list') {
          h.sendServerJson({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              data: [
                {
                  id: 'runtime-model-a',
                  model: 'runtime-model-a',
                  displayName: 'Runtime Model A',
                  isDefault: true,
                  supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }],
                },
              ],
            },
          });
        } else if (msg.method === 'skills/list') {
          h.sendServerJson({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              data: [{ cwd: TEST_WORKSPACE, skills: [{ name: 'test-skill', description: 'Runs checks', enabled: true }] }],
            },
          });
        } else if (msg.method === 'mcpServerStatus/list') {
          h.sendServerJson({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              data: [{ name: 'docs-mcp', authStatus: 'connected', tools: [{ name: 'search_docs' }] }],
            },
          });
        } else if (msg.method === 'config/mcpServer/reload') {
          h.sendServerJson({ jsonrpc: '2.0', id: msg.id, result: {} });
        }
      },
    }),
  });

  await client.start();
  const models = await client.listModels();
  assert.equal(models[0].id, 'runtime-model-a');
  const skills = await client.listSkills({ forceReload: true, extraUserRoots: [TEST_WORKSPACE] });
  assert.equal(skills[0].name, 'test-skill');
  const mcps = await client.listMcpServers();
  assert.equal(mcps[0].name, 'docs-mcp');
  assert.equal(mcps[0].tools[0].name, 'search_docs');
  assert.equal((await client.reloadMcpServers()).ok, true);
  await client.stop();
});

test('P26 [13-15]: reconnect preserves saved thread IDs, redacts secrets, and handles malformed frames safely', async () => {
  let handleRef!: MockServerHandle;
  const events: CodexStreamEvent[] = [];
  const client = new CodexAppServerClient({
    cwd: TEST_WORKSPACE,
    approvedRoots: [TEST_WORKSPACE],
    spawnFn: makeDefaultSpawn({
      onSpawn: (h) => {
        handleRef = h;
      },
      onRequest: (msg, h) => {
        if (msg.method === 'thread/start') {
          h.sendServerJson({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_keep_me' } } });
        }
      },
    }),
  });
  client.on('event', (ev) => events.push(ev));

  await client.start();
  await client.startThread({ cwd: TEST_WORKSPACE });
  assert.deepEqual(client.getSavedThreadIds(), ['thr_keep_me']);

  // Malformed JSON and unexpected frame must emit protocol_error without crashing.
  handleRef.sendRawLine('NOT_VALID_JSON{{{');
  handleRef.sendRawLine('{"unexpected":true}');
  handleRef.sendStderr('auth failed with sk-proj-SUPERSECRET1234567890 Bearer tok_abc123');
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(events.some((e) => e.type === 'protocol_error'), true);
  const stderrEvt = events.find((e) => e.type === 'stderr');
  assert.ok(stderrEvt && stderrEvt.text);
  assert.equal(stderrEvt.text.includes('SUPERSECRET'), false);
  assert.equal(stderrEvt.text.includes('tok_abc123'), false);

  await client.reconnect();
  assert.deepEqual(client.getSavedThreadIds(), ['thr_keep_me']);

  const scrubbed = redactCodexText('OPENAI_API_KEY=sk-1234567890abcdef AIzaSyTestKey1234567890');
  assert.equal(scrubbed.includes('1234567890abcdef'), false);
  assert.equal(scrubbed.includes('AIzaSyTestKey'), false);
  await client.stop();
});

test('P26 [16]: RPC allowlist, honest capability matrix, and Companion Bridge v3.4.0 template integrity', () => {
  assert.equal(isAllowedCodexRpcMethod('thread/start'), true);
  assert.equal(isAllowedCodexRpcMethod('shell/exec'), false);
  assert.equal(isAllowedCodexRpcMethod('codex/mcp-server'), false);

  const caps = createCodexCapabilityMatrix({ connected: false });
  assert.equal(caps.every((c) => c.confirmedByRuntime === false), true);
  assert.equal(caps.find((c) => c.id === 'plugins')?.support, 'experimental');
  assert.equal(caps.find((c) => c.id === 'sdk-jobs')?.support, 'sdk_only');

  assert.equal(BRIDGE_VERSION, '3.5.0');
  const script = generateCompanionBridgeScript('https://tricode.example');
  assert.equal(script.includes('codex.app-server'), true);
  assert.equal(script.includes("url.pathname.startsWith('/codex/')"), true);
  assert.equal(script.includes('codex mcp-server'), false);
  // Ensure generated ES module companion script has valid JS syntax.
  const check = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: script,
    encoding: 'utf8',
  });
  assert.equal(check.status, 0, `Companion script syntax error: ${check.stderr}`);
});
