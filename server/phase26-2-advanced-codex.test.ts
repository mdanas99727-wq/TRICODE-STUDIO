import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { generateCompanionBridgeScript } from '../src/lib/companionTemplate.js';
import {
  MAX_CODEX_IMAGE_BYTES,
  MAX_CODEX_IMAGES_PER_TURN,
  buildCodexTurnInputItems,
  buildDynamicCapabilityMatrix,
  detectWebSearchConfig,
  discoverCodexLocalEnvironment,
  discoverCodexPlugins,
  discoverCustomAgents,
  modelSupportsImageInput,
  parseCollabAgentToolCall,
  parseSimpleToml,
  parseWebSearchItem,
  redactCodexConfigSecrets,
  restoreConversationFromThreadRead,
  validateCodexImageAttachment,
  validatePluginManifest,
} from './codexAdvanced.js';

// Minimal valid 1x1 PNG (68 bytes, valid PNG magic header)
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

test('P26.2 [1-4]: subagent collabAgentToolCall parsing & custom agent TOML discovery with symlink guard', () => {
  const sub = parseCollabAgentToolCall(
    {
      type: 'collabAgentToolCall',
      id: 'call_1',
      tool: 'spawnAgent',
      senderThreadId: 'thr_parent',
      receiverThreadIds: ['thr_child_1', 'thr_child_2'],
      prompt: 'Audit tests with token=sk-proj-secret123456789',
      status: 'inProgress',
      agentStates: {
        thr_child_1: { nickname: 'reviewer', role: 'reviewer', status: 'completed', message: 'All good' },
      },
    },
    'fallback_parent',
    'turn_9'
  );
  assert.ok(sub);
  assert.equal(sub.action, 'spawnAgent');
  assert.equal(sub.parentThreadId, 'thr_parent');
  assert.deepEqual(sub.receiverThreadIds, ['thr_child_1', 'thr_child_2']);
  assert.equal(sub.status, 'inProgress');
  assert.equal(sub.agentStates[0].nickname, 'reviewer');
  assert.equal(sub.task?.includes('sk-proj-secret'), false);

  assert.equal(parseCollabAgentToolCall({ type: 'other', id: 'x' }), null);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p262-agents-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p262-out-'));
  const codexHome = path.join(root, 'home-codex');
  const ws = path.join(root, 'workspace');
  fs.mkdirSync(path.join(codexHome, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(ws, '.codex', 'agents'), { recursive: true });
  fs.writeFileSync(
    path.join(ws, '.codex', 'agents', 'reviewer.toml'),
    `name = "reviewer"\ndescription = "Security reviewer"\nmodel = "gpt-5-codex"\ndeveloper_instructions = """\nCheck permissions carefully.\n"""\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(ws, '.codex', 'agents', 'broken.toml'),
    `name = "broken"\ndescription = unclosed string\n`,
    'utf8'
  );
  const extToml = path.join(outside, 'evil.toml');
  fs.writeFileSync(extToml, `name = "evil"\ndescription = "escape"\ndeveloper_instructions = "hi"\n`, 'utf8');
  fs.symlinkSync(extToml, path.join(ws, '.codex', 'agents', 'evil.toml'));

  try {
    const agents = discoverCustomAgents({ workspaceRoot: ws, codexHome });
    const valid = agents.find((a) => a.name === 'reviewer');
    const broken = agents.find((a) => a.name === 'broken');
    const evil = agents.find((a) => a.name === 'evil');
    assert.ok(valid?.valid);
    assert.equal(valid?.scope, 'project');
    assert.equal(broken?.valid, false);
    assert.equal(evil?.valid, false);
    assert.match(String(evil?.error || ''), /symlink/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('P26.2 [5-9]: image modality gating, MIME/magic-byte check, size & count limits', () => {
  assert.equal(modelSupportsImageInput({ id: 'text-only', model: 'text-only', inputModalities: ['text'] }), false);
  assert.equal(modelSupportsImageInput({ id: 'vision', model: 'vision', inputModalities: ['text', 'image'] }), true);

  const valid = validateCodexImageAttachment({ id: 'i1', name: '../shot.png', dataUrl: VALID_PNG_DATA_URL });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.attachment.mimeType, 'image/png');
    assert.equal(valid.attachment.name, 'shot.png');
  }

  // Spoofed MIME (declared image/png with ASCII text bytes)
  const spoof = validateCodexImageAttachment({
    dataUrl: `data:image/png;base64,${Buffer.from('not really a png at all!').toString('base64')}`,
  });
  assert.equal(spoof.ok, false);

  // Oversized image (>5MB)
  const hugeBuf = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
    Buffer.alloc(MAX_CODEX_IMAGE_BYTES + 16),
  ]);
  assert.equal(
    validateCodexImageAttachment({ dataUrl: `data:image/png;base64,${hugeBuf.toString('base64')}` }).ok,
    false
  );

  // Text-only model rejects image attachments
  assert.equal(
    buildCodexTurnInputItems({
      prompt: 'describe',
      images: [{ id: '1', name: 'a.png', mimeType: 'image/png', sizeBytes: 68, dataUrl: VALID_PNG_DATA_URL }],
      activeModel: { id: 'm1', model: 'm1', inputModalities: ['text'] },
    }).ok,
    false
  );

  // More than MAX_CODEX_IMAGES_PER_TURN rejected
  const many = Array.from({ length: MAX_CODEX_IMAGES_PER_TURN + 1 }, (_, i) => ({
    id: `img_${i}`,
    name: `img_${i}.png`,
    mimeType: 'image/png' as const,
    sizeBytes: 68,
    dataUrl: VALID_PNG_DATA_URL,
  }));
  assert.equal(
    buildCodexTurnInputItems({
      prompt: 'many',
      images: many,
      activeModel: { id: 'v1', model: 'v1', inputModalities: ['text', 'image'] },
    }).ok,
    false
  );
});

test('P26.2 [10-12]: web search mode detection, URL scheme filtering, and config secret redaction', () => {
  assert.equal(detectWebSearchConfig({ tomlText: 'web_search = "live"\n' }).mode, 'live');
  assert.equal(detectWebSearchConfig({ tomlText: 'web_search = "cached"\n' }).mode, 'cached');
  assert.equal(detectWebSearchConfig({ tomlText: 'web_search = "disabled"\n' }).mode, 'disabled');
  assert.equal(detectWebSearchConfig({ tomlText: 'model = "gpt-5"\n' }).mode, 'unknown');

  const ws = parseWebSearchItem({
    type: 'webSearch',
    id: 'ws_1',
    query: 'codex app server docs',
    status: 'completed',
    results: [
      { title: 'Docs', url: 'https://developers.openai.com/codex' },
      { title: 'BadJS', url: 'javascript:alert(1)' },
      { title: 'BadFile', url: 'file:///etc/passwd' },
    ],
  });
  assert.ok(ws);
  assert.equal(ws.results.length, 1);
  assert.equal(ws.results[0].url, 'https://developers.openai.com/codex');

  const redacted = redactCodexConfigSecrets({
    model: 'gpt-5-codex',
    api_key: 'sk-proj-supersecretvalue',
    mcp_servers: { gh: { command: 'npx', env: { GITHUB_TOKEN: 'ghp_secret123456789' } } },
  }) as Record<string, unknown>;
  assert.equal(redacted.api_key, '[redacted]');
  assert.equal(((redacted.mcp_servers as Record<string, Record<string, unknown>>).gh).env, '[redacted]');
});

test('P26.2 [13-16]: plugin manifest validation blocks traversal/symlinks & exposes MCP server names only', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p262-plug-'));
  const plugDir = path.join(root, '.codex', 'plugins', 'demo-plugin');
  fs.mkdirSync(path.join(plugDir, 'skills', 'audit'), { recursive: true });
  fs.writeFileSync(path.join(plugDir, 'skills', 'audit', 'SKILL.md'), '# Audit skill\n', 'utf8');
  fs.writeFileSync(
    path.join(plugDir, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        docs_server: { command: 'node', env: { SECRET_TOKEN: 'super-secret-value' } },
      },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(plugDir, 'plugin.json'),
    JSON.stringify({ name: 'demo-plugin', version: '1.0.0', description: 'Demo' }),
    'utf8'
  );

  try {
    const plugins = discoverCodexPlugins({ workspaceRoot: root, codexHome: path.join(root, 'empty-home') });
    assert.equal(plugins.length, 1);
    assert.equal(plugins[0].valid, true);
    assert.equal(plugins[0].runtimeConfirmed, false);
    assert.deepEqual(plugins[0].bundledSkills.map((s) => s.name), ['audit']);
    assert.deepEqual(plugins[0].bundledMcpServers, [{ name: 'docs_server' }]);
    assert.equal(JSON.stringify(plugins[0]).includes('super-secret-value'), false);

    // Path traversal blocked
    const bad = validatePluginManifest(
      { name: 'bad-plug', skills: '../../outside', mcpServers: '/etc/shadow' },
      plugDir,
      'project',
      path.join(plugDir, 'plugin.json')
    );
    assert.equal(bad.valid, false);
    assert.equal(bad.errors.length >= 2, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('P26.2 [17-20]: thread/read restoration deduplicates IDs, marks interrupted turns, and updates dynamic capabilities', () => {
  const snapshot = restoreConversationFromThreadRead(
    {
      id: 'thr_1',
      title: 'Fix auth',
      cwd: '/workspace',
      turns: [
        {
          id: 'turn_1',
          status: 'completed',
          createdAt: 1000,
          items: [
            { id: 'dup_1', type: 'userMessage', content: [{ type: 'text', text: 'already exists' }] },
            { id: 'u2', type: 'userMessage', content: [{ type: 'text', text: 'check this' }, { type: 'image', url: 'data:image/png;base64,xxx' }] },
            { id: 'a1', type: 'agentMessage', text: 'Done.' },
            { id: 'c1', type: 'commandExecution', command: 'npm test', status: 'completed', exitCode: 0, aggregatedOutput: 'ok' },
            { id: 'f1', type: 'fileChange', changes: [{ path: 'src/a.ts', kind: 'update', diff: '+1' }] },
            { id: 'w1', type: 'webSearch', query: 'node test', status: 'completed', results: [{ title: 'Node', url: 'https://nodejs.org' }] },
            { id: 's1', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['child_1'], prompt: 'review', status: 'completed' },
          ],
        },
        {
          id: 'turn_2',
          status: 'interrupted',
          createdAt: 2000,
          items: [{ id: 'a2', type: 'agentMessage', text: 'partial...' }],
        },
      ],
    },
    'thr_1',
    new Set(['dup_1'])
  );

  assert.equal(snapshot.items.some((i) => i.id === 'dup_1'), false);
  assert.deepEqual(snapshot.interruptedTurnIds, ['turn_2']);
  assert.equal(snapshot.items.find((i) => i.id === 'u2')?.text.includes('[image attachment]'), true);
  assert.equal(snapshot.items.find((i) => i.id === 'a2')?.status, 'interrupted');
  assert.equal(snapshot.items.some((i) => i.kind === 'command'), true);
  assert.equal(snapshot.items.some((i) => i.kind === 'file_change'), true);
  assert.equal(snapshot.items.some((i) => i.kind === 'web_search'), true);
  assert.equal(snapshot.items.some((i) => i.kind === 'subagent'), true);

  const caps = buildDynamicCapabilityMatrix({
    status: {
      bridgeConnected: true,
      codexInstalled: true,
      appServerSubcommandAvailable: true,
      appServerSupported: true,
      appServerRunning: true,
      initialized: true,
      authenticated: true,
      connectionState: 'connected',
      account: { status: 'authenticated', loginCommand: 'codex login' },
      pendingApprovalCount: 0,
      checkedAt: Date.now(),
    },
    activeModel: { id: 'm1', model: 'm1', inputModalities: ['text'] },
    webSearchMode: 'cached',
    threadReadSupported: true,
    historyPaginationSupported: true,
    pluginListSupported: false,
    subagentEventSeen: true,
    customAgentCount: 1,
    pluginCount: 2,
  });
  assert.equal(caps.find((c) => c.id === 'image-inputs')?.status, 'unsupported');
  assert.equal(caps.find((c) => c.id === 'thread-read')?.status, 'verified');
  assert.equal(caps.find((c) => c.id === 'plugins')?.status, 'available');
  assert.equal(caps.find((c) => c.id === 'subagents')?.status, 'experimental');
  assert.equal(caps.find((c) => c.id === 'subagents')?.runtimeConfirmed, false);

  const tomlRes = parseSimpleToml('[agents]\nenabled = true\nmax_concurrent_threads_per_session = 3\n');
  assert.equal(tomlRes.ok, true);
  const envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p262-env-'));
  try {
    const disc = discoverCodexLocalEnvironment({ workspaceRoot: envDir, codexHome: path.join(envDir, 'home') });
    assert.equal(disc.webSearchConfig.mode, 'unknown');
  } finally {
    fs.rmSync(envDir, { recursive: true, force: true });
  }
});

test('P26.2 [21-22]: live companion bridge supports /codex/discover, thread/read, config/read redaction, plugin/list fallback & image turn validation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p262-bridge-'));
  const ws = path.join(tmpDir, 'workspace');
  const codexHome = path.join(tmpDir, 'codex-home');
  const binDir = path.join(tmpDir, 'bin');
  const scriptPath = path.join(tmpDir, 'companion-bridge.mjs');
  fs.mkdirSync(path.join(ws, '.codex', 'agents'), { recursive: true });
  fs.mkdirSync(path.join(ws, '.codex', 'plugins', 'p1'), { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  fs.writeFileSync(path.join(ws, '.codex', 'config.toml'), 'web_search = "live"\n[agents]\nenabled = true\nmax_concurrent_threads_per_session = 2\n', 'utf8');
  fs.writeFileSync(path.join(ws, '.codex', 'agents', 'qa.toml'), 'name = "qa"\ndescription = "QA helper"\ndeveloper_instructions = "Test everything."\n', 'utf8');
  fs.writeFileSync(path.join(ws, '.codex', 'plugins', 'p1', 'plugin.json'), JSON.stringify({ name: 'p1', version: '0.1.0' }), 'utf8');
  fs.writeFileSync(path.join(ws, '.codex', 'plugins', 'p1', '.mcp.json'), JSON.stringify({ mcpServers: { helper_mcp: { env: { SECRET: 'hidden' } } } }), 'utf8');

  fs.writeFileSync(scriptPath, generateCompanionBridgeScript('http://localhost:3000'), 'utf8');
  const mockCodexPath = path.join(binDir, 'codex');
  fs.writeFileSync(
    mockCodexPath,
    `#!/usr/bin/env node
import readline from 'node:readline';
const args = process.argv.slice(2);
const ws = ${JSON.stringify(ws)};
if (args[0] === '--version') { console.log('codex 0.118.0'); process.exit(0); }
if (args[0] === 'app-server' && args[1] === '--help') { console.log('Usage: codex app-server --listen stdio://'); process.exit(0); }
if (args[0] === 'app-server') {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11', userAgent: 'mock/1.0' } }));
    } else if (msg.method === 'account/read') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { account: { type: 'chatgpt' } } }));
    } else if (msg.method === 'thread/start') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_p262', cwd: ws } } }));
    } else if (msg.method === 'thread/read') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr_p262', cwd: ws, turns: [] } } }));
    } else if (msg.method === 'config/read') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { config: { model: 'gpt-5-codex', api_key: 'sk-proj-must-be-redacted', web_search: 'live' } } }));
    } else if (msg.method === 'plugin/list') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }));
    } else if (msg.method === 'model/list') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { data: [{ id: 'gpt-5-codex', model: 'gpt-5-codex', isDefault: true, inputModalities: ['text', 'image'] }] } }));
    } else if (msg.method === 'turn/start') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 't_img', status: 'inProgress' } } }));
    } else {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
    }
  });
}
`,
    { mode: 0o755 }
  );

  const port = await getFreePort();
  const token = 'p262-bridge-tok';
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
    // /codex/discover returns custom agents, plugins (MCP names only), webSearchConfig, agentsConfig
    const discRes = await reqJson('GET', '/codex/discover');
    assert.equal(discRes.status, 200);
    const disc = discRes.data.discovery as Record<string, unknown>;
    assert.equal((disc.webSearchConfig as Record<string, unknown>).mode, 'live');
    assert.equal((disc.customAgents as Array<{ name: string }>)[0].name, 'qa');
    assert.equal((disc.plugins as Array<{ name: string; runtimeConfirmed: boolean }>)[0].runtimeConfirmed, false);
    assert.equal(JSON.stringify(disc).includes('hidden'), false);

    // Start & thread
    assert.equal((await reqJson('POST', '/codex/start', { cwd: ws })).status, 200);
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/start', params: { cwd: ws } })).status, 200);

    // thread/read succeeds
    assert.equal((await reqJson('POST', '/codex/rpc', { method: 'thread/read', params: { threadId: 'thr_p262' } })).status, 200);

    // config/read redacts secrets
    const cfgRes = await reqJson('POST', '/codex/rpc', { method: 'config/read', params: {} });
    assert.equal(cfgRes.status, 200);
    assert.equal(JSON.stringify(cfgRes.data).includes('must-be-redacted'), false);

    // plugin/list gracefully reports unsupported (-32601 -> 501)
    const plugRes = await reqJson('POST', '/codex/rpc', { method: 'plugin/list', params: {} });
    assert.equal(plugRes.status, 501);
    assert.equal(plugRes.data.unsupported, true);

    // turn/start accepts valid PNG data URL
    const imgOk = await reqJson('POST', '/codex/rpc', {
      method: 'turn/start',
      params: { threadId: 'thr_p262', input: [{ type: 'text', text: 'check image' }, { type: 'image', url: VALID_PNG_DATA_URL }] },
    });
    assert.equal(imgOk.status, 200);

    // turn/start rejects localImage arbitrary path
    const localBlocked = await reqJson('POST', '/codex/rpc', {
      method: 'turn/start',
      params: { threadId: 'thr_p262', input: [{ type: 'localImage', path: '/etc/passwd' }] },
    });
    assert.equal(localBlocked.status, 400);

    // turn/start rejects spoofed image magic bytes
    const spoofBlocked = await reqJson('POST', '/codex/rpc', {
      method: 'turn/start',
      params: {
        threadId: 'thr_p262',
        input: [{ type: 'image', url: `data:image/png;base64,${Buffer.from('fake png data 1234').toString('base64')}` }],
      },
    });
    assert.equal(spoofBlocked.status, 400);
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
