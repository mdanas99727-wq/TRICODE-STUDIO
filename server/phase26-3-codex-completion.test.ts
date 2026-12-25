import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import readline from 'node:readline';
import { BRIDGE_VERSION, generateCompanionBridgeScript } from '../src/lib/companionTemplate.js';
import { CodexAppServerClient, type CodexSpawnFn } from './codexAppServer.js';
import {
  buildCodexTurnInputItems,
  buildDynamicCapabilityMatrix,
  discoverCodexLocalEnvironment,
  parseSimpleToml,
  restoreConversationFromThreadRead,
} from './codexAdvanced.js';
import { createDynamicCodexCapabilities } from '../src/lib/codexClient.js';

const VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const VALID_PNG_DATA_URL = `data:image/png;base64,${VALID_PNG_BASE64}`;

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('No port'));
        return;
      }
      const p = addr.port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function createMockSpawn(
  handler: (msg: Record<string, unknown>, write: (obj: Record<string, unknown>) => void) => void
): CodexSpawnFn {
  return () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const write = (obj: Record<string, unknown>) => {
      stdout.write(`${JSON.stringify(obj)}\n`);
    };
    const rl = readline.createInterface({ input: stdin });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      handler(JSON.parse(line) as Record<string, unknown>, write);
    });
    const fakeChild = {
      stdin,
      stdout,
      stderr,
      exitCode: null as number | null,
      killed: false,
      once: () => fakeChild,
      on: () => fakeChild,
      kill: () => {
        fakeChild.killed = true;
        fakeChild.exitCode = 0;
        rl.close();
        stdout.end();
        stderr.end();
        return true;
      },
    };
    return fakeChild as unknown as ReturnType<CodexSpawnFn>;
  };
}

test('P26.3 [Syntax]: generated companion bridge v3.8.0 passes ESM syntax check', () => {
  assert.equal(BRIDGE_VERSION, '3.8.0');
  const script = generateCompanionBridgeScript('http://localhost:3000');
  const res = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: script,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr || 'companion bridge syntax check failed');
});

test('P26.3 [A]: CodexAppServerClient thread/read enforces strict thread-to-workspace mapping', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p263-a-'));
  const wsA = path.join(tmpRoot, 'ws-a');
  const wsB = path.join(tmpRoot, 'ws-b');
  const outside = path.join(tmpRoot, 'outside');
  fs.mkdirSync(wsA, { recursive: true });
  fs.mkdirSync(wsB, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  const wsAReal = fs.realpathSync.native(wsA);
  const wsBReal = fs.realpathSync.native(wsB);

  const threadReplies: Record<string, Record<string, unknown>> = {
    thr_valid: { id: 'thr_valid', cwd: wsAReal, turns: [{ id: 't1', status: 'completed', items: [{ id: 'u1', type: 'userMessage', content: [{ type: 'text', text: 'hi' }] }] }] },
    thr_no_cwd: { id: 'thr_no_cwd', turns: [{ id: 't1', status: 'completed', items: [{ id: 'u2', type: 'userMessage', content: [{ type: 'text', text: 'secret' }] }] }] },
    thr_mismatch: { id: 'thr_mismatch', cwd: wsBReal, turns: [{ id: 't1', status: 'completed', items: [{ id: 'u3', type: 'userMessage', content: [{ type: 'text', text: 'other' }] }] }] },
    thr_outside: { id: 'thr_outside', cwd: outside, turns: [{ id: 't1', status: 'completed', items: [{ id: 'u4', type: 'userMessage', content: [{ type: 'text', text: 'leak' }] }] }] },
    thr_resumed: { id: 'thr_resumed', cwd: wsAReal, model: 'gpt-5-codex', turns: [{ id: 't1', status: 'completed', items: [{ id: 'a1', type: 'agentMessage', text: 'restored ok' }] }] },
  };

  let rpcReadCalls = 0;
  let resumeCwd = wsAReal;
  const spawnFn = createMockSpawn((msg, write) => {
    const id = msg.id;
    const method = msg.method;
    if (method === 'initialize') {
      write({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-11' } });
    } else if (method === 'account/read') {
      write({ jsonrpc: '2.0', id, result: { account: { type: 'chatgpt' } } });
    } else if (method === 'thread/start') {
      const p = msg.params as { cwd?: string };
      write({ jsonrpc: '2.0', id, result: { thread: { id: String(p.cwd === wsBReal ? 'thr_mismatch' : 'thr_valid'), cwd: wsAReal } } });
    } else if (method === 'thread/resume') {
      const p = msg.params as { threadId?: string };
      const tid = String(p.threadId || '');
      write({ jsonrpc: '2.0', id, result: { thread: { id: tid, cwd: resumeCwd, model: 'gpt-5-codex' } } });
    } else if (method === 'thread/read') {
      rpcReadCalls++;
      const p = msg.params as { threadId?: string };
      const tid = String(p.threadId || '');
      write({
        jsonrpc: '2.0',
        id,
        result: { thread: threadReplies[tid] || { id: tid, cwd: wsAReal, turns: [] }, nextCursor: 'cur_2', hasMore: true },
      });
    } else {
      write({ jsonrpc: '2.0', id, result: {} });
    }
  });

  const client = new CodexAppServerClient({
    cwd: wsAReal,
    approvedRoots: [wsAReal, wsBReal],
    spawnFn,
  });

  try {
    await client.start({ cwd: wsAReal, approvedRoots: [wsAReal, wsBReal] });

    // 1. Unknown unmapped thread rejected BEFORE calling thread/read
    await assert.rejects(() => client.readThread('thr_unmapped'), /verified workspace mapping/i);
    assert.equal(rpcReadCalls, 0);

    // 2. Valid started thread succeeds and preserves pagination (explicit legacy includeTurns=true)
    await client.startThread({ cwd: wsAReal });
    const okSnap = await client.readThread('thr_valid', true);
    assert.equal(okSnap.items.length, 1);
    assert.equal(okSnap.nextCursor, 'cur_2');
    assert.equal(okSnap.hasMore, true);

    // 3. Thread missing returned cwd is rejected & mapping deleted
    resumeCwd = wsAReal;
    await client.resumeThread('thr_no_cwd');
    await assert.rejects(() => client.readThread('thr_no_cwd'), /verifiable workspace directory/i);
    await assert.rejects(() => client.readThread('thr_no_cwd'), /verified workspace mapping/i);

    // 4. Thread returning mismatched approved workspace is rejected & mapping deleted
    resumeCwd = wsAReal;
    await client.resumeThread('thr_mismatch');
    await assert.rejects(() => client.readThread('thr_mismatch'), /does not match/i);
    await assert.rejects(() => client.readThread('thr_mismatch'), /verified workspace mapping/i);

    // 5. Thread returning outside root is rejected & mapping deleted
    resumeCwd = wsAReal;
    await client.resumeThread('thr_outside');
    await assert.rejects(() => client.readThread('thr_outside'), /outside approved/i);
    await assert.rejects(() => client.readThread('thr_outside'), /verified workspace mapping/i);

    // 6. Reconnect clears mappings; resume restores valid reading
    await client.reconnect();
    await assert.rejects(() => client.readThread('thr_resumed'), /verified workspace mapping/i);
    await client.resumeThread('thr_resumed');
    const resumedSnap = await client.readThread('thr_resumed');
    assert.equal(resumedSnap.items[0].text, 'restored ok');

    // 7. Symlink replacement of stored workspace rejects read and deletes mapping
    const symDir = path.join(tmpRoot, 'ws-sym');
    fs.symlinkSync(wsAReal, symDir);
    const symClient = new CodexAppServerClient({ cwd: symDir, approvedRoots: [wsAReal], spawnFn });
    await symClient.start({ cwd: symDir, approvedRoots: [wsAReal] });
    await symClient.resumeThread('thr_resumed');
    fs.unlinkSync(symDir);
    fs.symlinkSync(outside, symDir);
    // Point thr_outside inside symClient -> rejected
    threadReplies.thr_resumed.cwd = symDir;
    await assert.rejects(() => symClient.readThread('thr_resumed'), /outside approved|does not match/i);
    await symClient.stop();
  } finally {
    await client.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('P26.3 [B]: server-side image modality check fails closed and ignores caller-supplied activeModel', async () => {
  // Unit-level fail-closed check when model is unknown or text-only
  assert.equal(
    buildCodexTurnInputItems({
      prompt: 'hi',
      images: [{ id: '1', name: 'a.png', mimeType: 'image/png', sizeBytes: 68, dataUrl: VALID_PNG_DATA_URL }],
      activeModel: null,
    }).ok,
    false
  );
  assert.equal(
    buildCodexTurnInputItems({
      prompt: 'hi',
      images: [{ id: '1', name: 'a.png', mimeType: 'image/png', sizeBytes: 68, dataUrl: VALID_PNG_DATA_URL }],
      activeModel: { id: 'txt', model: 'txt', inputModalities: ['text'] },
    }).ok,
    false
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p263-b-'));
  const ws = path.join(tmpRoot, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  const wsReal = fs.realpathSync.native(ws);

  const spawnFn = createMockSpawn((msg, write) => {
    const id = msg.id;
    const method = msg.method;
    if (method === 'initialize') {
      write({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-11' } });
    } else if (method === 'account/read') {
      write({ jsonrpc: '2.0', id, result: { account: { type: 'chatgpt' } } });
    } else if (method === 'model/list') {
      write({
        jsonrpc: '2.0',
        id,
        result: {
          data: [
            { id: 'text-only', model: 'text-only', isDefault: true, inputModalities: ['text'] },
            { id: 'vision-ok', model: 'vision-ok', inputModalities: ['text', 'image'] },
            { id: 'no-mods', model: 'no-mods' },
          ],
        },
      });
    } else if (method === 'thread/start') {
      write({ jsonrpc: '2.0', id, result: { thread: { id: 'thr_img', cwd: wsReal, model: 'text-only' } } });
    } else if (method === 'turn/start') {
      write({ jsonrpc: '2.0', id, result: { turn: { id: 't_1', status: 'inProgress' } } });
    } else {
      write({ jsonrpc: '2.0', id, result: {} });
    }
  });

  const client = new CodexAppServerClient({ cwd: wsReal, approvedRoots: [wsReal], spawnFn });
  const img = { id: 'i1', name: 'pic.png', mimeType: 'image/png' as const, sizeBytes: 68, dataUrl: VALID_PNG_DATA_URL };

  try {
    await client.start({ cwd: wsReal, approvedRoots: [wsReal] });
    await client.startThread({ cwd: wsReal, model: 'text-only' });

    // Spoofed caller-supplied activeModel with ['image'] is IGNORED — real model/list says text-only
    await assert.rejects(
      () =>
        client.startTurn({
          threadId: 'thr_img',
          prompt: 'describe',
          images: [img],
          activeModel: { id: 'spoof', model: 'spoof', inputModalities: ['text', 'image'] },
        }),
      /does not explicitly support image/i
    );

    // Model with missing inputModalities rejected (fail closed)
    await assert.rejects(
      () =>
        client.startTurn({
          threadId: 'thr_img',
          prompt: 'describe',
          model: 'no-mods',
          images: [img],
        }),
      /does not explicitly support image/i
    );

    // Unknown model not in model/list rejected (fail closed)
    await assert.rejects(
      () =>
        client.startTurn({
          threadId: 'thr_img',
          prompt: 'describe',
          model: 'ghost-model',
          images: [img],
        }),
      /could not be verified/i
    );

    // Verified vision model succeeds
    const okTurn = await client.startTurn({
      threadId: 'thr_img',
      prompt: 'describe',
      model: 'vision-ok',
      images: [img],
    });
    assert.equal(okTurn.turnId, 't_1');
  } finally {
    await client.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('P26.3 [D & E]: symlink-safe discovery, upgraded TOML parser, role config_file & precedence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p263-de-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p263-out-'));
  const codexHome = path.join(root, 'codex-home');
  const ws = path.join(root, 'workspace');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(path.join(ws, '.codex', 'nested-roles'), { recursive: true });
  fs.mkdirSync(path.join(outside, 'ext-agents'), { recursive: true });
  fs.mkdirSync(path.join(outside, 'ext-plugins', 'evil-plug'), { recursive: true });
  fs.mkdirSync(path.join(outside, 'ext-skill'), { recursive: true });

  fs.writeFileSync(path.join(outside, 'ext-agents', 'secret.toml'), 'name="secret"\ndescription="d"\ndeveloper_instructions="NEVER READ"\n', 'utf8');
  fs.writeFileSync(path.join(outside, 'ext-plugins', 'evil-plug', 'plugin.json'), JSON.stringify({ name: 'evil-plug', description: 'SECRET_PLUGIN' }), 'utf8');
  fs.writeFileSync(path.join(outside, 'ext-skill', 'SKILL.md'), '# External skill\n', 'utf8');
  fs.writeFileSync(path.join(outside, 'escape-role.toml'), 'description="BAD_ROLE"\n', 'utf8');

  // Symlinked .codex/agents, .codex/plugins, and ~/.codex/agents escaping trusted parents
  fs.symlinkSync(path.join(outside, 'ext-agents'), path.join(ws, '.codex', 'agents'));
  fs.symlinkSync(path.join(outside, 'ext-plugins'), path.join(ws, '.codex', 'plugins'));
  fs.symlinkSync(path.join(outside, 'ext-agents'), path.join(codexHome, 'agents'));

  // Valid user config.toml (lower precedence)
  fs.writeFileSync(
    path.join(codexHome, 'config.toml'),
    `web_search = "cached"
[agents]
enabled = false
max_threads = 2
[agents.user_helper]
description = "User helper"
model = "gpt-5-codex"
`,
    'utf8'
  );

  // Valid nested project role file + escape role ref + unknown optional fields
  fs.writeFileSync(
    path.join(ws, '.codex', 'nested-roles', 'security.toml'),
    `description = "Security auditor"
model_reasoning_effort = "high"
developer_instructions = '''
Audit every boundary.
'''
custom_future_field = { nested = true, tags = [
  "alpha",
  "beta",
] }
`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(ws, '.codex', 'config.toml'),
    `web_search = "live"
[agents]
enabled = true
max_concurrent_threads_per_session = 4
[agents.security]
config_file = "nested-roles/security.toml"
[agents.escape]
config_file = "../../outside/escape-role.toml"
`,
    'utf8'
  );

  // Plugin with symlinked skill dir inside a valid workspace-level plugin
  fs.mkdirSync(path.join(ws, 'skills'), { recursive: true });
  fs.symlinkSync(path.join(outside, 'ext-skill'), path.join(ws, 'skills', 'bad-skill'));
  fs.writeFileSync(path.join(ws, 'plugin.json'), JSON.stringify({ name: 'ws-plug', version: '1.0.0' }), 'utf8');

  try {
    // TOML parser features
    const complexToml = parseSimpleToml(`
# comment
title = "hello \\u0057orld"
multi = """
line 1
line 2"""
lit = '''raw \\n text'''
num_hex = 0x10
num_oct = 0o10
num_bin = 0b1010
num_us = 1_000_000
num_flt = 3.14
date = 2026-12-25T10:20:30Z
"quoted.key" = { a = 1, b = [
  1,
  [2, 3],
] }
[[items]]
name = "one"
[[items]]
name = "two"
`);
    assert.equal(complexToml.ok, true);
    if (complexToml.ok) {
      assert.equal(complexToml.data.title, 'hello World');
      assert.equal(complexToml.data.num_hex, 16);
      assert.equal(complexToml.data.num_oct, 8);
      assert.equal(complexToml.data.num_bin, 10);
      assert.equal(complexToml.data.num_us, 1_000_000);
      assert.equal(complexToml.data.lit, 'raw \\n text');
      assert.equal((complexToml.data.items as Array<{ name: string }>).length, 2);
      assert.deepEqual(((complexToml.data['quoted.key'] as Record<string, unknown>).b), [1, [2, 3]]);
    }

    // Malformed TOML reports line number
    const badToml = parseSimpleToml('a = 1\nb = invalid_bare\n');
    assert.equal(badToml.ok, false);
    if (!badToml.ok) assert.match(badToml.error, /line 2/i);

    // Discovery precedence: user < project < runtimeConfig
    const disc = discoverCodexLocalEnvironment({
      workspaceRoot: ws,
      codexHome,
      runtimeConfig: { config: { web_search: 'disabled' } },
    });
    assert.equal(disc.webSearchConfig.mode, 'disabled');
    assert.equal(disc.agentsConfig.enabled, true);
    assert.equal(disc.agentsConfig.maxConcurrentThreads, 4);

    // Symlinked directories blocked without leaking external contents
    const serialized = JSON.stringify(disc);
    assert.equal(serialized.includes('NEVER READ'), false);
    assert.equal(serialized.includes('SECRET_PLUGIN'), false);
    assert.equal(serialized.includes('BAD_ROLE'), false);
    assert.ok((disc.diagnostics || []).length >= 3);

    // Valid nested role config_file with unknown optional fields succeeds
    const secRole = disc.customAgents.find((a) => a.name === 'security');
    assert.ok(secRole?.valid);
    assert.equal(secRole?.source, 'project_config_role');
    assert.equal(secRole?.reasoningEffort, 'high');

    // Escaping role config_file blocked
    const escRole = disc.customAgents.find((a) => a.name === 'escape');
    assert.equal(escRole?.valid, false);
    assert.match(String(escRole?.error || ''), /Blocked agents\.escape\.config_file/i);

    // User role still discovered
    assert.ok(disc.customAgents.find((a) => a.name === 'user_helper')?.valid);

    // Plugin with symlinked skill flags error and excludes symlinked skill
    const wsPlug = disc.plugins.find((p) => p.name === 'ws-plug');
    assert.ok(wsPlug);
    assert.equal(wsPlug?.valid, false);
    assert.equal(wsPlug?.bundledSkills.length, 0);
    assert.ok(wsPlug?.errors.some((e) => /bad-skill/i.test(e)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('P26.3 [F & G]: accurate history restoration & honest capability statuses', () => {
  const snap = restoreConversationFromThreadRead(
    {
      id: 'thr_hist',
      turns: [
        {
          id: 'turn_1',
          status: 'inProgress',
          items: [
            { id: 'u1', type: 'userMessage', content: [{ type: 'text', text: 'Run with sk-proj-ordinary1234567890' }] },
            { id: 'a1', type: 'agentMessage', text: 'Checking bearer note: Bearer keep-in-prose-1234' },
            { id: 'c_run', type: 'commandExecution', command: 'npm run dev', status: 'inProgress', aggregatedOutput: 'OPENAI_API_KEY=sk-proj-secretcommand999' },
            { id: 'c_unk', type: 'commandExecution', command: 'echo hi', status: 'weird_future_state', aggregatedOutput: '' },
            { id: 'c_int', type: 'commandExecution', command: 'sleep 10', status: 'interrupted', aggregatedOutput: '' },
            { id: 'f1', type: 'fileChange', changes: [{ path: 'a.ts', kind: 'update', diff: '+const k="sk-proj-secretdiff999999";' }] },
          ],
        },
        {
          id: 'turn_2',
          status: 'completed',
          createdAt: 1700000000000,
          items: [
            { id: 'a2', type: 'agentMessage', text: 'Done.' },
          ],
        },
      ],
    },
    'thr_hist',
    new Set(),
    { nextCursor: 'page_2', hasMore: true }
  );

  // Order preserved, missing timestamps remain undefined (never invented!)
  assert.deepEqual(snap.items.map((i) => i.id), ['u1', 'a1', 'c_run', 'c_unk', 'c_int', 'f1', 'a2']);
  assert.equal(snap.items.find((i) => i.id === 'u1')?.timestamp, undefined);
  assert.equal(snap.items.find((i) => i.id === 'a2')?.timestamp, 1700000000000);

  // Ordinary conversation text untouched, command output & diff redacted
  assert.equal(snap.items.find((i) => i.id === 'u1')?.text, 'Run with sk-proj-ordinary1234567890');
  assert.equal(snap.items.find((i) => i.id === 'a1')?.text, 'Checking bearer note: Bearer keep-in-prose-1234');
  assert.equal(snap.items.find((i) => i.id === 'c_run')?.command?.output.includes('secretcommand999'), false);
  assert.equal(snap.items.find((i) => i.id === 'f1')?.changes?.[0].diff?.includes('secretdiff999999'), false);

  // Accurate statuses — in-progress never becomes completed!
  assert.equal(snap.items.find((i) => i.id === 'c_run')?.status, 'running');
  assert.equal(snap.items.find((i) => i.id === 'c_unk')?.status, 'unknown');
  assert.equal(snap.items.find((i) => i.id === 'c_int')?.status, 'interrupted');
  assert.equal(snap.nextCursor, 'page_2');
  assert.equal(snap.hasMore, true);

  // Capability matrix honesty (both server & client)
  const statusObj = {
    bridgeConnected: true,
    codexInstalled: true,
    appServerSubcommandAvailable: true,
    appServerSupported: true,
    appServerRunning: true,
    initialized: true,
    authenticated: true,
    connectionState: 'connected' as const,
    account: { status: 'authenticated' as const, loginCommand: 'codex login' },
    pendingApprovalCount: 0,
    checkedAt: Date.now(),
  };
  for (const matrix of [
    buildDynamicCapabilityMatrix({
      status: statusObj,
      activeModel: { id: 'vision', model: 'vision', inputModalities: ['text', 'image'] },
      webSearchMode: 'live',
      subagentEventSeen: true,
      customAgentCount: 2,
      pluginCount: 1,
      pluginListSupported: null,
    }),
    createDynamicCodexCapabilities({
      status: statusObj,
      activeModel: { id: 'vision', model: 'vision', inputModalities: ['text', 'image'] },
      webSearchMode: 'live',
      subagentEventSeen: true,
      customAgentCount: 2,
      pluginCount: 1,
      pluginListSupported: null,
    }),
  ]) {
    assert.equal(matrix.find((c) => c.id === 'subagents')?.status, 'experimental');
    assert.equal(matrix.find((c) => c.id === 'subagents')?.runtimeConfirmed, false);
    assert.equal(matrix.find((c) => c.id === 'custom-agents')?.runtimeConfirmed, false);
    assert.equal(matrix.find((c) => c.id === 'image-inputs')?.status, 'available');
    assert.equal(matrix.find((c) => c.id === 'image-inputs')?.runtimeConfirmed, false);
    assert.equal(matrix.find((c) => c.id === 'web-search')?.runtimeConfirmed, false);
    assert.equal(matrix.find((c) => c.id === 'plugins')?.runtimeConfirmed, false);
  }
});

test('P26.3 [Live Bridge]: companion-bridge.mjs v3.8.0 enforces strict thread/read, image modality, symlink-safe discover & config precedence', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p263-bridge-'));
  const ws = path.join(tmpDir, 'workspace');
  const ws2 = path.join(tmpDir, 'workspace-2');
  const outside = path.join(tmpDir, 'outside');
  const codexHome = path.join(tmpDir, 'codex-home');
  const binDir = path.join(tmpDir, 'bin');
  const scriptPath = path.join(tmpDir, 'companion-bridge.mjs');
  fs.mkdirSync(path.join(ws, '.codex', 'nested'), { recursive: true });
  fs.mkdirSync(ws2, { recursive: true });
  fs.mkdirSync(path.join(outside, 'evil-agents'), { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  fs.writeFileSync(path.join(outside, 'evil-agents', 'leak.toml'), 'name="leak"\ndescription="LEAKED_TOML"\ndeveloper_instructions="no"\n', 'utf8');
  fs.symlinkSync(path.join(outside, 'evil-agents'), path.join(ws, '.codex', 'agents'));
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'web_search = "cached"\n', 'utf8');
  fs.writeFileSync(path.join(ws, '.codex', 'nested', 'role.toml'), 'description = "Nested role"\ndeveloper_instructions = "Work safely"\n', 'utf8');
  fs.writeFileSync(path.join(ws, '.codex', 'config.toml'), 'web_search = "live"\n[agents.nested_role]\nconfig_file = "nested/role.toml"\n', 'utf8');

  fs.writeFileSync(scriptPath, generateCompanionBridgeScript('http://localhost:3000'), 'utf8');
  const mockCodexPath = path.join(binDir, 'codex');
  fs.writeFileSync(
    mockCodexPath,
    `#!/usr/bin/env node
import readline from 'node:readline';
const args = process.argv.slice(2);
const ws = ${JSON.stringify(ws)};
const ws2 = ${JSON.stringify(ws2)};
if (args[0] === '--version') { console.log('codex 0.118.0'); process.exit(0); }
if (args[0] === 'app-server' && args[1] === '--help') { console.log('Usage: codex app-server --listen stdio://'); process.exit(0); }
if (args[0] === 'app-server') {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11' } }));
    } else if (msg.method === 'account/read') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { account: { type: 'chatgpt' } } }));
    } else if (msg.method === 'model/list') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { data: [
        { id: 'txt-only', model: 'txt-only', isDefault: true, inputModalities: ['text'] },
        { id: 'vision-m', model: 'vision-m', inputModalities: ['text', 'image'] },
      ] } }));
    } else if (msg.method === 'thread/start') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_b1', cwd: ws, model: 'txt-only' } } }));
    } else if (msg.method === 'thread/resume') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: msg.params.threadId, cwd: ws, model: 'txt-only' } } }));
    } else if (msg.method === 'thread/read') {
      const tid = msg.params.threadId;
      if (tid === 'thr_nocwd') console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: tid, turns: [] } } }));
      else if (tid === 'thr_swap') console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: tid, cwd: ws2, turns: [] } } }));
      else console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: tid, cwd: ws, turns: [] } } }));
    } else if (msg.method === 'config/read') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { config: { web_search: 'disabled' } } }));
    } else if (msg.method === 'turn/start') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 't_ok', status: 'inProgress' } } }));
    } else {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
    }
  });
}
`,
    { mode: 0o755 }
  );

  const port = await getFreePort();
  const token = 'p263-bridge-tok';
  const child = spawn(
    process.execPath,
    [scriptPath, '--port', String(port), '--cwd', ws, '--token', token, '--allowed-origin', 'http://localhost:3000'],
    { env: { ...process.env, PATH: `${binDir}:${process.env.PATH || ''}`, CODEX_HOME: codexHome }, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), 5000);
    let out = '';
    child.stdout?.on('data', (d) => {
      out += d.toString('utf8');
      if (out.includes('Companion Bridge ready')) { clearTimeout(t); resolve(); }
    });
    child.once('exit', (code) => { clearTimeout(t); reject(new Error(`early exit ${code}: ${out}`)); });
  });

  const reqJson = async (method: string, route: string, body?: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, Origin: 'http://localhost:3000' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
  };

  try {
    // Approve ws2 as second root so mismatch test hits the equality check (not just unapproved root)
    await reqJson('POST', '/roots/add', { path: ws2 });

    // Start Codex and thread
    assert.equal((await reqJson('POST', '/codex/start', { cwd: ws })).status, 200);
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/start', params: { cwd: ws } })).status, 200);

    // /codex/discover applies runtime config/read precedence, discovers nested role, blocks symlinked agents dir
    const discRes = await reqJson('GET', '/codex/discover');
    assert.equal(discRes.status, 200);
    const disc = discRes.data.discovery as { webSearchConfig: { mode: string }; customAgents: Array<{ name: string; valid: boolean }>; diagnostics: string[] };
    assert.equal(disc.webSearchConfig.mode, 'disabled');
    assert.equal(JSON.stringify(disc).includes('LEAKED_TOML'), false);
    assert.ok(disc.customAgents.find((a) => a.name === 'nested_role')?.valid);
    assert.ok(disc.diagnostics.length >= 1);

    // Workstream A on live bridge: unmapped, missing cwd, mismatched cwd rejected; valid mapped allowed
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/read', params: { threadId: 'thr_unknown' } })).status, 403);
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/read', params: { threadId: 'thr_b1' } })).status, 200);

    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/resume', params: { threadId: 'thr_nocwd' } })).status, 200);
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/read', params: { threadId: 'thr_nocwd' } })).status, 403);

    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/resume', params: { threadId: 'thr_swap' } })).status, 200);
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/read', params: { threadId: 'thr_swap' } })).status, 403);

    // Workstream B on live bridge: text-only & spoofed inputModalities rejected; unknown model rejected; vision model accepted
    const txtBlocked = await reqJson('POST', '/codex/rpc', {
      method: 'turn/start',
      params: {
        threadId: 'thr_b1',
        model: 'txt-only',
        inputModalities: ['text', 'image'], // spoofed browser claim must be ignored
        input: [{ type: 'image', url: VALID_PNG_DATA_URL }],
      },
    });
    assert.equal(txtBlocked.status, 400);

    const unknownBlocked = await reqJson('POST', '/codex/rpc', {
      method: 'turn/start',
      params: { threadId: 'thr_b1', model: 'not-in-list', input: [{ type: 'image', url: VALID_PNG_DATA_URL }] },
    });
    assert.equal(unknownBlocked.status, 400);

    const visionOk = await reqJson('POST', '/codex/rpc', {
      method: 'turn/start',
      params: { threadId: 'thr_b1', model: 'vision-m', input: [{ type: 'text', text: 'look' }, { type: 'image', url: VALID_PNG_DATA_URL }] },
    });
    assert.equal(visionOk.status, 200);
  } finally {
    try { await reqJson('POST', '/codex/stop', {}); } catch { /* ignore */ }
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 1500);
      child.once('exit', () => { clearTimeout(t); resolve(); });
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
