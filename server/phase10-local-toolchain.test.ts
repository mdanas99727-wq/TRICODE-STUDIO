import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';

import { generateCompanionBridgeScript } from '../src/lib/companionTemplate.js';
import {
  buildBlenderInspectInvocation,
  buildBlenderRenderInvocation,
  buildBlenderScriptInvocation,
  buildDisconnectedToolRegistry,
  buildFfmpegConvertInvocation,
  buildFfmpegExtractAudioInvocation,
  buildFfmpegImageSequenceInvocation,
  buildFfprobeInspectInvocation,
  buildGitNetworkInvocation,
  buildGitStageAndCommitInvocation,
  buildGitStatusInvocation,
  buildPythonPipListInvocation,
  createDefaultDeviceToolConfig,
  evaluateLocalExecutionPermission,
  executeLocalToolInvocation,
  isProtectedBlendFile,
  isVersionCompatible,
  mergeDiscoveryIntoRegistry,
  parseFfmpegProgressLine,
  parseFfprobeJson,
  registerToolAdapter,
  getToolAdapter,
  resolveSafeRenderEngine,
  sanitizeToolPreferencesForCloudSync,
  type LocalExecutionRecord,
  type LocalExecutionTransport,
} from '../src/lib/local/index.js';
import {
  buildUnifiedOrchestratorContext,
  getUnifiedRuntimeSnapshot,
  resetUnifiedRuntimeForTests,
  setLocalDeviceStateInRuntime,
  syncLocalToolsInRuntime,
  upsertLocalExecutionInRuntime,
} from '../src/lib/extensions/unifiedRuntime.js';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('No ephemeral port')));
      }
    });
    srv.on('error', reject);
  });
}

function httpRequestRaw(opts: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: opts.port,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode || 0, body: data }));
      }
    );
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function waitForBridgeReady(port: number, token: string, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await httpRequestRaw({
        port,
        method: 'GET',
        path: '/heartbeat',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 200) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Bridge did not become ready on port ${port}`);
}

test('Phase 10 Registry: honest disconnected status, compatibility check, and cloud-sync sanitizer', () => {
  const offline = buildDisconnectedToolRegistry();
  assert.ok(offline.length >= 12);
  assert.ok(offline.every((t) => t.status === 'bridge_disconnected' && !t.installed && !t.verified));

  assert.equal(isVersionCompatible('4.2.1', '3.0.0'), true);
  assert.equal(isVersionCompatible('2.93.18', '3.0.0'), false);

  const merged = mergeDiscoveryIntoRegistry([
    {
      id: 'blender',
      name: 'Blender',
      installed: true,
      verified: true,
      status: 'installed_verified',
      executablePath: 'C:\\Program Files\\Blender Foundation\\Blender 2.93\\blender.exe',
      source: 'known-dir',
      version: '2.93.18',
    },
    {
      id: 'node',
      name: 'Node.js',
      installed: true,
      verified: true,
      status: 'installed_verified',
      executablePath: '/usr/bin/node',
      source: 'path',
      version: '22.11.0',
    },
    {
      id: 'ffmpeg',
      name: 'FFmpeg',
      installed: false,
      verified: false,
      status: 'not_installed',
      source: 'missing',
    },
  ]);

  const blender = merged.find((t) => t.id === 'blender');
  assert.equal(blender?.status, 'version_incompatible');
  assert.equal(blender?.verified, false);

  const node = merged.find((t) => t.id === 'node');
  assert.equal(node?.status, 'installed_verified');
  assert.equal(node?.verified, true);

  const ffmpeg = merged.find((t) => t.id === 'ffmpeg');
  assert.equal(ffmpeg?.status, 'not_installed');

  const sanitized = sanitizeToolPreferencesForCloudSync({
    preferredBlenderEngine: 'CYCLES',
    preferredFfmpegPreset: 'high_quality',
    preferredPythonMinor: '3.12',
    defaultTimeoutSec: 9999,
    executablePath: 'C:\\Secret\\path.exe',
    bridgeToken: 'secret-token-123',
    trustedWorkspaces: ['C:\\Users\\me\\proj'],
    overrides: { python: 'C:\\venv\\python.exe' },
  } as Record<string, unknown>);

  assert.equal(sanitized.preferredBlenderEngine, 'CYCLES');
  assert.equal(sanitized.preferredFfmpegPreset, 'high_quality');
  assert.equal(sanitized.defaultTimeoutSec, 600);
  assert.equal('executablePath' in sanitized, false);
  assert.equal('bridgeToken' in sanitized, false);
  assert.equal('trustedWorkspaces' in sanitized, false);
  assert.equal('overrides' in sanitized, false);

  const cfgA = createDefaultDeviceToolConfig('device_a');
  const cfgB = createDefaultDeviceToolConfig('device_b');
  assert.notEqual(cfgA.deviceId, cfgB.deviceId);
});

test('Phase 10 Permissions: enforces profiles, Trusted Workspace bounds, secret/system blocks, and untrusted extension blocks', () => {
  const approved = ['C:\\TriCode\\Projects\\App'];
  const trusted = ['C:\\TriCode\\Projects\\App'];

  // Read-only allowed in restricted mode
  const ro = evaluateLocalExecutionPermission({
    invocation: { toolId: 'git', action: 'status', args: ['status'], cwd: approved[0] },
    profile: 'restricted',
    permissionMode: 'acceptEdits',
    approvedRoots: approved,
    trustedWorkspaces: trusted,
  });
  assert.equal(ro.allowed, true);

  // Mutating denied in restricted mode
  const mutRestricted = evaluateLocalExecutionPermission({
    invocation: { toolId: 'python', action: 'run_script', args: ['a.py'], cwd: approved[0], isMutating: true },
    profile: 'restricted',
    permissionMode: 'acceptEdits',
    approvedRoots: approved,
    trustedWorkspaces: trusted,
  });
  assert.equal(mutRestricted.allowed, false);
  assert.equal(mutRestricted.decision, 'deny');

  // Mutating asks in confirm_prompt
  const mutAsk = evaluateLocalExecutionPermission({
    invocation: { toolId: 'python', action: 'run_script', args: ['a.py'], cwd: approved[0], isMutating: true },
    profile: 'confirm_prompt',
    permissionMode: 'acceptEdits',
    approvedRoots: approved,
    trustedWorkspaces: trusted,
  });
  assert.equal(mutAsk.allowed, false);
  assert.equal(mutAsk.decision, 'ask');

  // Mutating allowed inside Trusted Workspace
  const mutTrusted = evaluateLocalExecutionPermission({
    invocation: { toolId: 'python', action: 'run_script', args: ['a.py'], cwd: approved[0], isMutating: true },
    profile: 'trusted_workspace',
    permissionMode: 'acceptEdits',
    approvedRoots: approved,
    trustedWorkspaces: trusted,
  });
  assert.equal(mutTrusted.allowed, true);

  // Untrusted extension bypass blocked EVEN in trusted_workspace
  const bypass = evaluateLocalExecutionPermission({
    invocation: { toolId: 'python', action: 'run_script', args: ['a.py'], cwd: approved[0], fromUntrustedExtension: true, isMutating: true },
    profile: 'trusted_workspace',
    permissionMode: 'bypassPermissions',
    approvedRoots: approved,
    trustedWorkspaces: trusted,
  });
  assert.equal(bypass.allowed, false);
  assert.equal(bypass.decision, 'deny');

  // Path traversal, UNC, secret file, and destructive command blocked EVEN in trusted_workspace
  for (const inv of [
    { toolId: 'python', action: 'run_script', args: ['..\\..\\secret.py'], cwd: 'C:\\TriCode\\Projects\\App\\..\\Other', isMutating: true },
    { toolId: 'python', action: 'run_script', args: ['\\\\evil-server\\share\\x.py'], cwd: approved[0], isMutating: true },
    { toolId: 'python', action: 'run_script', args: ['cat', '.env.local'], cwd: approved[0], isMutating: true },
    { toolId: 'powershell', action: 'run_script', args: ['rm -rf /'], cwd: approved[0], isMutating: true },
  ]) {
    const res = evaluateLocalExecutionPermission({
      invocation: inv,
      profile: 'trusted_workspace',
      permissionMode: 'acceptEdits',
      approvedRoots: approved,
      trustedWorkspaces: trusted,
    });
    assert.equal(res.allowed, false, `Expected block for ${inv.args.join(' ')}`);
    assert.equal(res.decision, 'deny');
  }
});

test('Phase 10 Adapters: Blender (LTON guard + no CUDA assumption), FFmpeg/FFprobe, Python, Git, and extensible registry', () => {
  assert.equal(isProtectedBlendFile('D:\\Projects\\LTON_Master_Scene.blend'), true);
  assert.equal(isProtectedBlendFile('D:\\Projects\\production\\hero.blend'), true);
  assert.equal(isProtectedBlendFile('D:\\Projects\\sandbox\\cube_test.blend'), false);

  const cpuFallback = resolveSafeRenderEngine('AUTO', { cpuAvailable: true, cudaDetected: false, optixDetected: false });
  assert.equal(cpuFallback.engine, 'CYCLES');
  assert.equal(cpuFallback.device, 'CPU');

  const gpuEnabled = resolveSafeRenderEngine('AUTO', { cpuAvailable: true, cudaDetected: true, optixDetected: false });
  assert.equal(gpuEnabled.device, 'GPU');

  const ltonScript = buildBlenderScriptInvocation({
    blendFile: 'D:\\LTON_Final.blend',
    scriptPath: 'edit.py',
    outputBlendPath: 'D:\\LTON_Final.blend',
  });
  assert.equal(ltonScript.isProductionProtectedPath, true);
  const ltonDecision = evaluateLocalExecutionPermission({
    invocation: ltonScript,
    profile: 'trusted_workspace',
    permissionMode: 'acceptEdits',
    approvedRoots: ['D:\\'],
    trustedWorkspaces: ['D:\\'],
  });
  assert.equal(ltonDecision.allowed, false);
  assert.equal(ltonDecision.decision, 'ask');

  const renderInv = buildBlenderRenderInvocation({
    blendFile: 'scene.blend',
    outputPattern: 'out/frame_####.png',
    frame: 12,
  });
  assert.ok(renderInv.args.includes('--cycles-device'));
  assert.ok(renderInv.args.includes('CPU'));
  assert.ok(buildBlenderInspectInvocation({ blendFile: 'scene.blend' }).args.includes('--python-expr'));

  const probed = parseFfprobeJson(
    JSON.stringify({
      format: { duration: '12.5', format_name: 'mov,mp4', size: '204800', bit_rate: '131072' },
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '24000/1001', pix_fmt: 'yuv420p' },
        { codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '48000' },
      ],
    })
  );
  assert.equal(probed?.durationSec, 12.5);
  assert.equal(probed?.video?.codec, 'h264');
  assert.equal(probed?.video?.width, 1920);
  assert.equal(probed?.video?.fps, 23.98);
  assert.equal(probed?.audio?.sampleRate, 48000);

  const prog = parseFfmpegProgressLine('frame=  120 fps= 60.0 q=28.0 size=    1024kB time=00:00:05.00 bitrate=1677.7kbits/s speed=2.5x');
  assert.equal(prog?.frame, 120);
  assert.equal(prog?.timeSec, 5);
  assert.equal(prog?.speed, '2.5x');

  assert.equal(buildFfmpegConvertInvocation({ inputPath: 'a.mov', outputPath: 'b.mp4' }).verifyOutput, true);
  assert.equal(buildFfmpegExtractAudioInvocation({ inputPath: 'a.mp4', outputPath: 'a.wav', normalize: true }).args.includes('loudnorm=I=-16:TP=-1.5:LRA=11'), true);
  assert.equal(buildFfmpegImageSequenceInvocation({ patternPath: 'f_%04d.png', outputPath: 'out.mp4', fps: 30 }).args.includes('30'), true);
  assert.equal(buildFfprobeInspectInvocation({ inputPath: 'a.mp4' }).isMutating, false);
  assert.equal(buildPythonPipListInvocation({ venvPythonPath: '/proj/.venv/bin/python' }).executablePath, '/proj/.venv/bin/python');
  assert.equal(buildGitStatusInvocation('/proj').isMutating, false);

  const { commit } = buildGitStageAndCommitInvocation({ files: ['a.ts'], message: 'msg', cwd: '/proj' });
  assert.equal(commit.isDestructive, true);
  assert.equal(buildGitNetworkInvocation({ operation: 'push', cwd: '/proj' }).isNetwork, true);

  registerToolAdapter({
    spec: {
      id: 'custom_synth',
      name: 'Custom Synth',
      category: 'custom',
      description: 'Test adapter',
      defaultBinaryNames: ['custom_synth'],
      versionArgs: ['--version'],
      supportsQuickTest: false,
    },
  });
  assert.equal(getToolAdapter('custom_synth')?.spec.name, 'Custom Synth');
});

test('Phase 10 Engine & Cross-Mode Parity: no offline fake success, secret redaction, Terminal == Auto-CLI runtime context', async () => {
  resetUnifiedRuntimeForTests();
  const recorded: LocalExecutionRecord[] = [];
  const fakeTransport: LocalExecutionTransport = {
    heartbeat: async () => ({ ok: true, bridgeVersion: '3.0.0' }),
    discoverTools: async () => ({ ok: true, tools: [], pythonVenvs: [] }),
    execTool: async (p) => ({
      ok: true,
      processId: p.processId,
      pid: 4242,
      toolId: p.toolId,
      exitCode: 0,
      stdout: 'ok sk-1234567890abcdefghijklmnop',
      stderr: '',
      timedOut: false,
      cancelled: false,
      durationMs: 14,
    }),
    listProcesses: async () => ({ ok: true, processes: [] }),
    cancelProcess: async () => ({ ok: true, cancelled: true }),
    verifyOutput: async () => ({ ok: true, exists: false, isFile: false, size: 0 }),
  };

  // Offline must NEVER fake success
  const offlineRes = await executeLocalToolInvocation({
    origin: 'terminal',
    invocation: { toolId: 'node', action: 'version', args: ['--version'] },
    context: {
      bridgeConnected: false,
      tools: buildDisconnectedToolRegistry(),
      approvedRoots: ['/tmp/ws'],
      trustedWorkspaces: ['/tmp/ws'],
      permissionProfile: 'confirm_prompt',
      permissionMode: 'acceptEdits',
      onRecord: (r) => recorded.push(r),
    },
    transport: fakeTransport,
  });
  assert.equal(offlineRes.ok, false);
  assert.match(offlineRes.error || '', /disconnected/i);

  const tools = mergeDiscoveryIntoRegistry([
    {
      id: 'node',
      name: 'Node.js',
      installed: true,
      verified: true,
      status: 'installed_verified',
      executablePath: '/usr/bin/node',
      source: 'path',
      version: '22.0.0',
    },
  ]);

  // Execute from terminal AND auto-cli with secret redaction & unified runtime sync
  const termRes = await executeLocalToolInvocation({
    origin: 'terminal',
    invocation: { toolId: 'node', action: 'version', args: ['--version'] },
    context: {
      bridgeConnected: true,
      tools,
      approvedRoots: ['/tmp/ws'],
      trustedWorkspaces: ['/tmp/ws'],
      permissionProfile: 'confirm_prompt',
      permissionMode: 'acceptEdits',
      onRecord: upsertLocalExecutionInRuntime,
    },
    transport: fakeTransport,
  });
  assert.equal(termRes.ok, true);
  assert.equal(termRes.record.stdoutPreview?.includes('sk-1234567890'), false);
  assert.match(termRes.record.stdoutPreview || '', /\[REDACTED\]/);

  // Output verification failure flips status to error honestly
  const missingOutRes = await executeLocalToolInvocation({
    origin: 'auto-cli',
    invocation: { toolId: 'node', action: 'run_script', args: ['build.js'], outputPath: '/tmp/ws/out.mp4', verifyOutput: true, cwd: '/tmp/ws', isMutating: true },
    context: {
      bridgeConnected: true,
      tools,
      approvedRoots: ['/tmp/ws'],
      trustedWorkspaces: ['/tmp/ws'],
      permissionProfile: 'trusted_workspace',
      permissionMode: 'acceptEdits',
      onRecord: upsertLocalExecutionInRuntime,
    },
    transport: fakeTransport,
  });
  assert.equal(missingOutRes.ok, false);
  assert.match(missingOutRes.error || '', /Output verification failed/i);

  // Sync into shared runtime and verify BOTH origins see identical toolchain context
  setLocalDeviceStateInRuntime({ bridgeConnected: true, bridgeVersion: '3.0.0', approvedRoots: ['/tmp/ws'] });
  syncLocalToolsInRuntime(tools, []);
  const snap = getUnifiedRuntimeSnapshot();
  assert.equal(snap.executionHistory.filter((h) => h.kind === 'local_tool').length, 2);

  const ctxTerm = buildUnifiedOrchestratorContext({ goal: 'check tools', origin: 'terminal', recordTrace: false });
  const ctxAuto = buildUnifiedOrchestratorContext({ goal: 'check tools', origin: 'auto-cli', recordTrace: false });
  assert.match(ctxTerm.contextText, /Local Device Toolchain.*Node\.js 22\.0\.0/);
  assert.match(ctxAuto.contextText, /Local Device Toolchain.*Node\.js 22\.0\.0/);
});

test('Phase 10 Live Bridge v3 Integration (Linux Container): auth, Host check, discovery, exec, verify, cancel, and extended FS', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-bridge-v3-test-'));
  const scriptPath = path.join(tmpDir, 'companion-bridge.mjs');
  const wsDir = path.join(tmpDir, 'workspace');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'sample.txt'), 'hello phase10 bridge v3', 'utf8');

  const script = generateCompanionBridgeScript('http://localhost:3000');
  fs.writeFileSync(scriptPath, script, 'utf8');

  const port = await getFreePort();
  const token = crypto.randomBytes(18).toString('hex');
  let child: ChildProcess | null = null;

  try {
    child = spawn(process.execPath, [scriptPath, '--port', String(port), '--cwd', wsDir, '--token', token, '--allowed-origin', 'http://localhost:3000'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, TEST_SECRET_API_KEY: 'should-never-leak-to-child-env' },
    });
    await waitForBridgeReady(port, token);

    const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // 1. Unauth -> 401
    const unauth = await httpRequestRaw({ port, method: 'GET', path: '/heartbeat' });
    assert.equal(unauth.status, 401);

    // 2. Bad Host header -> 403 (DNS rebinding protection)
    const badHost = await httpRequestRaw({ port, method: 'GET', path: '/heartbeat', headers: { ...authHeaders, Host: 'evil.example.com' } });
    assert.equal(badHost.status, 403);

    // 3. /health v3 metadata
    const health = await httpRequestRaw({ port, method: 'GET', path: '/health', headers: authHeaders });
    assert.equal(health.status, 200);
    const healthJson = JSON.parse(health.body);
    assert.ok(String(healthJson.bridgeVersion || '').startsWith('3.'), `Expected Bridge 3.x, got ${healthJson.bridgeVersion}`);
    assert.ok(Array.isArray(healthJson.capabilities) && healthJson.capabilities.includes('tools.discover'));

    // 4. /tools/discover (real container discovery)
    const disc = await httpRequestRaw({
      port,
      method: 'POST',
      path: '/tools/discover',
      headers: authHeaders,
      body: JSON.stringify({ root: wsDir }),
    });
    assert.equal(disc.status, 200);
    const discJson = JSON.parse(disc.body);
    assert.equal(discJson.ok, true);
    const nodeTool = discJson.tools.find((t: { id: string }) => t.id === 'node');
    assert.equal(nodeTool.status, 'installed_verified');
    assert.ok(nodeTool.executablePath);

    // 5. /tools/exec — verify secret env stripping + real output
    const execRes = await httpRequestRaw({
      port,
      method: 'POST',
      path: '/tools/exec',
      headers: authHeaders,
      body: JSON.stringify({
        toolId: 'node',
        executablePath: process.execPath,
        args: ['-e', 'console.log(JSON.stringify({ node: process.version, leaked: Boolean(process.env.TEST_SECRET_API_KEY) }))'],
        root: wsDir,
      }),
    });
    const execJson = JSON.parse(execRes.body);
    assert.equal(execJson.ok, true);
    const parsedOut = JSON.parse(execJson.stdout.trim());
    assert.equal(parsedOut.leaked, false);

    // 6. /tools/verify-output
    const verOk = await httpRequestRaw({
      port,
      method: 'POST',
      path: '/tools/verify-output',
      headers: authHeaders,
      body: JSON.stringify({ root: wsDir, outputPath: 'sample.txt' }),
    });
    assert.equal(JSON.parse(verOk.body).exists, true);
    assert.ok(JSON.parse(verOk.body).size > 0);

    // 7. /fs/stat, /fs/search, /fs/move, /fs/watch-poll
    const statRes = JSON.parse((await httpRequestRaw({ port, method: 'POST', path: '/fs/stat', headers: authHeaders, body: JSON.stringify({ root: wsDir, path: 'sample.txt' }) })).body);
    assert.equal(statRes.isFile, true);

    const searchRes = JSON.parse((await httpRequestRaw({ port, method: 'POST', path: '/fs/search', headers: authHeaders, body: JSON.stringify({ root: wsDir, query: 'phase10', includeContent: true }) })).body);
    assert.ok(searchRes.matches.length >= 1);

    const w1 = JSON.parse((await httpRequestRaw({ port, method: 'POST', path: '/fs/watch-poll', headers: authHeaders, body: JSON.stringify({ root: wsDir }) })).body);
    assert.equal(w1.ok, true);

    const moveRes = JSON.parse((await httpRequestRaw({ port, method: 'POST', path: '/fs/move', headers: authHeaders, body: JSON.stringify({ root: wsDir, from: 'sample.txt', to: 'moved.txt' }) })).body);
    assert.equal(moveRes.ok, true);

    const w2 = JSON.parse((await httpRequestRaw({ port, method: 'POST', path: '/fs/watch-poll', headers: authHeaders, body: JSON.stringify({ root: wsDir, previousSnapshot: w1.snapshot }) })).body);
    assert.ok(w2.changes.some((c: { path: string; kind: string }) => c.path === 'moved.txt' && c.kind === 'added'));
    assert.ok(w2.changes.some((c: { path: string; kind: string }) => c.path === 'sample.txt' && c.kind === 'deleted'));

    // 8. /processes & /processes/cancel
    const sleeperPromise = httpRequestRaw({
      port,
      method: 'POST',
      path: '/tools/exec',
      headers: authHeaders,
      body: JSON.stringify({
        toolId: 'node',
        executablePath: process.execPath,
        args: ['-e', 'setTimeout(() => {}, 30000)'],
        processId: 'sleep_cancel_test',
        root: wsDir,
        timeoutMs: 30000,
      }),
    });
    await new Promise((r) => setTimeout(r, 250));
    const procs = JSON.parse((await httpRequestRaw({ port, method: 'GET', path: '/processes', headers: authHeaders })).body);
    assert.ok(procs.processes.some((p: { processId: string }) => p.processId === 'sleep_cancel_test'));

    const cancelRes = JSON.parse((await httpRequestRaw({ port, method: 'POST', path: '/processes/cancel', headers: authHeaders, body: JSON.stringify({ processId: 'sleep_cancel_test' }) })).body);
    assert.equal(cancelRes.cancelled, true);

    const sleeperOut = JSON.parse((await sleeperPromise).body);
    assert.equal(sleeperOut.cancelled, true);
    assert.equal(sleeperOut.ok, false);
  } finally {
    if (child && !child.killed) {
      child.kill('SIGTERM');
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
