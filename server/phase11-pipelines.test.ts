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
  buildDisconnectedToolRegistry,
  type LocalExecutionRecord,
  type LocalExecutionTransport,
  type LocalToolRecord,
} from '../src/lib/local/index.js';
import {
  BUILTIN_PIPELINE_TEMPLATES,
  buildProductionReportMarkdown,
  computeDefaultResourcePolicy,
  createPipelineRun,
  estimatePipelineWorkload,
  evaluateQualityGate,
  evaluateTaskCondition,
  executePipelineRun,
  getPipelineTemplateById,
  isGitIgnoredByDefaultMediaPolicy,
  isLargeMediaPath,
  parseGitStatusFiles,
  selectPipelineTemplateForGoal,
  selectRunnableTasks,
  validatePipelineGraph,
  type DeviceResourceSnapshot,
  type PipelineTaskNode,
} from '../src/lib/pipeline/index.js';
import {
  buildUnifiedOrchestratorContext,
  getUnifiedReadinessSummary,
  getUnifiedRuntimeSnapshot,
  resetUnifiedRuntimeForTests,
  upsertPipelineRunInRuntime,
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
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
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

function makeMockVerifiedTools(): LocalToolRecord[] {
  return buildDisconnectedToolRegistry().map((t) => {
    if (['blender', 'ffmpeg', 'ffprobe', 'python', 'node', 'git'].includes(t.id)) {
      return {
        ...t,
        installed: true,
        verified: true,
        status: 'installed_verified',
        executablePath: t.id === 'blender' ? 'C:\\Blender\\blender.exe' : `C:\\Tools\\${t.id}.exe`,
        version: t.id === 'blender' ? '4.2.0' : '6.1.0',
        capabilities: t.id === 'blender' ? { cpuAvailable: true, cudaDetected: false, optixDetected: false } : undefined,
      };
    }
    return t;
  });
}

function makeMockPipelineTransport(opts?: {
  failRenderOnce?: boolean;
  gitStatusStdout?: string;
  ffprobeJson?: string;
  delayMs?: number;
  callLog?: Array<{ toolId: string; args: string[] }>;
}): LocalExecutionTransport {
  let renderAttempts = 0;
  const callLog = opts?.callLog || [];
  const defaultFfprobe = JSON.stringify({
    format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '2.0', size: '48200' },
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, r_frame_rate: '24/1', pix_fmt: 'yuv420p' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
    ],
  });
  const defaultGitStatus = [
    '## main',
    ' M src/scene_notes.md',
    '?? renders/production-report.md',
    '?? renders/final_1080p.mp4',
    '?? renders/frames/frame_0001.png',
    '?? shot_cache.exr',
  ].join('\n');

  return {
    heartbeat: async () => ({ ok: true, bridgeVersion: '3.1.0' }),
    discoverTools: async () => ({ ok: true, tools: [], pythonVenvs: [] }),
    listProcesses: async () => ({ ok: true, processes: [] }),
    cancelProcess: async () => ({ ok: true, cancelled: true }),
    verifyOutput: async (p) => {
      if (p.outputPath.includes('missing')) {
        return { ok: true, exists: false, isFile: false, size: 0 };
      }
      return { ok: true, exists: true, isFile: true, size: 48200, mtimeMs: Date.now() };
    },
    execTool: async (p) => {
      callLog.push({ toolId: p.toolId, args: [...p.args] });
      if (opts?.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (p.toolId === 'blender' && p.args.includes('--render-output') && opts?.failRenderOnce && renderAttempts === 0) {
        renderAttempts++;
        return {
          ok: false,
          processId: p.processId || 'proc_fail',
          toolId: p.toolId,
          exitCode: 1,
          stdout: '',
          stderr: 'Transient frame render error',
          timedOut: false,
          cancelled: false,
          durationMs: 25,
        };
      }
      if (p.toolId === 'blender' && p.args.includes('--render-output')) {
        renderAttempts++;
      }
      let stdout = 'OK';
      if (p.toolId === 'ffprobe') stdout = opts?.ffprobeJson ?? defaultFfprobe;
      if (p.toolId === 'git' && p.args.includes('status')) stdout = opts?.gitStatusStdout ?? defaultGitStatus;
      if (p.toolId === 'git' && p.args.includes('diff')) stdout = 'diff --git a/src/scene_notes.md b/src/scene_notes.md\n+updated';
      return {
        ok: true,
        processId: p.processId || `proc_${callLog.length}`,
        toolId: p.toolId,
        exitCode: 0,
        stdout,
        stderr: '',
        timedOut: false,
        cancelled: false,
        durationMs: 12,
      };
    },
  };
}

test('Phase 11 DAG Validator: valid levels, duplicate IDs, self-dep, missing dep, and cycle detection', () => {
  const mk = (id: string, deps: string[] = []): PipelineTaskNode => ({
    id,
    label: id,
    description: id,
    kind: 'ai_plan',
    requiredTools: [],
    inputs: [],
    outputs: [],
    dependencies: deps,
    parameters: {},
    permissions: { requiresApproval: false, mutating: false },
    timeoutMs: 1000,
    retryPolicy: { maxRetries: 0, backoffMs: 0 },
    validation: [],
    failurePolicy: 'stop_dependents',
  });

  const valid = validatePipelineGraph([mk('a'), mk('b', ['a']), mk('c', ['a']), mk('d', ['b', 'c'])]);
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.levels, [['a'], ['b', 'c'], ['d']]);

  assert.equal(validatePipelineGraph([]).valid, false);
  assert.equal(validatePipelineGraph([mk('dup'), mk('dup')]).valid, false);
  assert.equal(validatePipelineGraph([mk('self', ['self'])]).valid, false);
  assert.equal(validatePipelineGraph([mk('orphan', ['missing'])]).valid, false);
  const cyclic = validatePipelineGraph([mk('x', ['y']), mk('y', ['x'])]);
  assert.equal(cyclic.valid, false);
  assert.match(cyclic.errors.join(' '), /cycle/i);
});

test('Phase 11 Templates: all 8 built-in templates validate cleanly and match goals deterministically', () => {
  assert.ok(BUILTIN_PIPELINE_TEMPLATES.length >= 8);
  const expectedIds = [
    'blender-scene-render',
    'blender-animation-render',
    'ffmpeg-video-processing',
    'video-quality-verification',
    'blender-to-ffmpeg',
    'blender-ffmpeg-git',
    'lton-anime-shot',
    'lton-episode-assembly',
  ];
  for (const id of expectedIds) {
    const tpl = getPipelineTemplateById(id);
    assert.ok(tpl, `Missing built-in template: ${id}`);
    const v = validatePipelineGraph(tpl.tasks);
    assert.equal(v.valid, true, `Template ${id} DAG invalid: ${v.errors.join('; ')}`);
  }

  assert.equal(selectPipelineTemplateForGoal('Render Blender scene to FFmpeg MP4 and review Git diff')?.id, 'blender-ffmpeg-git');
  assert.equal(selectPipelineTemplateForGoal('LTON EP01 SH010 anime shot render')?.id, 'lton-anime-shot');
  assert.equal(selectPipelineTemplateForGoal('LIGHT OF NIGHT episode assembly with Japanese dialogue')?.id, 'lton-episode-assembly');
  assert.equal(selectPipelineTemplateForGoal('Verify MP4 video metadata with FFprobe')?.id, 'video-quality-verification');
  assert.equal(selectPipelineTemplateForGoal('Make a cake recipe'), undefined);
});

test('Phase 11 Conditions, Resource Policy & Heavy-Task Serialization', () => {
  const condInput = evaluateTaskCondition({ requireInputParam: 'subtitlePath' }, { subtitlePath: '' }, {});
  assert.equal(condInput.shouldRun, false);
  assert.equal(evaluateTaskCondition({ requireInputParam: 'subtitlePath' }, { subtitlePath: 'en.srt' }, {}).shouldRun, true);

  assert.equal(evaluateTaskCondition({ paramKey: 'approveGitCommit', equals: true }, { approveGitCommit: false }, {}).shouldRun, false);
  assert.equal(evaluateTaskCondition({ paramKey: 'approveGitCommit', equals: true }, { approveGitCommit: true }, {}).shouldRun, true);

  const lowSpec: DeviceResourceSnapshot = {
    collectedAt: Date.now(),
    source: 'bridge',
    cpuCount: 4,
    totalMemoryMb: 8192,
    freeMemoryMb: 2400,
    diskFreeMb: 300,
    cudaDetected: false,
    optixDetected: false,
    integratedOrLowMemory: true,
  };
  const policy = computeDefaultResourcePolicy(lowSpec);
  assert.equal(policy.conservativeMode, true);
  assert.equal(policy.preferCpuFallback, true);
  assert.equal(policy.maxConcurrentTasks, 1);
  assert.equal(policy.maxConcurrentHeavyTasks, 1);

  const tpl = getPipelineTemplateById('lton-anime-shot')!;
  const est = estimatePipelineWorkload(tpl.tasks, lowSpec);
  assert.equal(est.estimatedTier, 'heavy');
  assert.ok(est.warnings.some((w) => /CPU/i.test(w)));
  assert.ok(est.warnings.some((w) => /disk space/i.test(w)));
  assert.ok(est.warnings.some((w) => /serialized/i.test(w)));

  // Even on high-spec GPU machine, maxConcurrentHeavyTasks is ALWAYS 1
  const gpuSpec: DeviceResourceSnapshot = { ...lowSpec, cpuCount: 16, totalMemoryMb: 65536, freeMemoryMb: 48000, diskFreeMb: 100000, cudaDetected: true, integratedOrLowMemory: false };
  const gpuPolicy = computeDefaultResourcePolicy(gpuSpec);
  assert.equal(gpuPolicy.maxConcurrentHeavyTasks, 1);
  const heavyTasks: PipelineTaskNode[] = [
    { ...tpl.tasks[0], id: 'h1', heavy: true, parallelSafe: true, dependencies: [] },
    { ...tpl.tasks[0], id: 'h2', heavy: true, parallelSafe: true, dependencies: [] },
  ];
  const picked = selectRunnableTasks({
    tasks: heavyTasks,
    taskStates: {
      h1: { taskId: 'h1', status: 'pending', attempts: 0, gateResults: [], artifactIds: [] },
      h2: { taskId: 'h2', status: 'pending', attempts: 0, gateResults: [], artifactIds: [] },
    },
    runningTaskIds: [],
    policy: gpuPolicy,
  });
  assert.equal(picked.length, 1, 'Never launch two heavy Blender tasks simultaneously');
});

test('Phase 11 Quality Gates: all 11 gate kinds enforce real measurements without fabricating passes', () => {
  const ffprobeOk = {
    streamCount: 2,
    formatName: 'mp4',
    durationSec: 4.5,
    video: { codec: 'h264', width: 1920, height: 1080, fps: 24 },
    audio: { codec: 'aac', sampleRate: 48000, channels: 2 },
  };
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '1', kind: 'process_exit_zero', label: 'exit', required: true }, exitCode: 0 }).passed, true);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '1', kind: 'process_exit_zero', label: 'exit', required: true }, exitCode: 2 }).passed, false);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '2', kind: 'file_exists_nonempty', label: 'file', required: true, minBytes: 10 }, outputStat: { exists: true, isFile: true, size: 100 } }).passed, true);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '2', kind: 'file_exists_nonempty', label: 'file', required: true, minBytes: 10 }, outputStat: { exists: false, isFile: false, size: 0 } }).passed, false);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '3', kind: 'frame_sequence_valid', label: 'frames', required: true, minFrames: 2 }, frameCount: 3 }).passed, true);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '3', kind: 'frame_sequence_valid', label: 'frames', required: true, minFrames: 2 }, frameCount: 0 }).passed, false);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '4', kind: 'ffprobe_valid', label: 'probe', required: true }, ffprobe: ffprobeOk }).passed, true);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '4', kind: 'ffprobe_valid', label: 'probe', required: true }, ffprobe: null }).passed, false);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '5', kind: 'ffprobe_resolution', label: 'res', required: true, expectedWidth: 1920, expectedHeight: 1080 }, ffprobe: ffprobeOk }).passed, true);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '5', kind: 'ffprobe_resolution', label: 'res', required: true, expectedWidth: 3840, expectedHeight: 2160 }, ffprobe: ffprobeOk }).passed, false);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '6', kind: 'ffprobe_fps', label: 'fps', required: true, expectedFps: 24 }, ffprobe: ffprobeOk }).passed, true);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '6', kind: 'ffprobe_fps', label: 'fps', required: true, expectedFps: 60 }, ffprobe: ffprobeOk }).passed, false);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '7', kind: 'ffprobe_has_audio', label: 'audio', required: true }, ffprobe: ffprobeOk }).passed, true);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '7', kind: 'ffprobe_has_audio', label: 'audio', required: true }, ffprobe: { ...ffprobeOk, audio: undefined } }).passed, false);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '8', kind: 'ffprobe_has_subtitles', label: 'subs', required: true }, subtitleStreamPresent: true }).passed, true);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '8', kind: 'ffprobe_has_subtitles', label: 'subs', required: true }, subtitleStreamPresent: false }).passed, false);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '9', kind: 'assets_intact', label: 'assets', required: true }, protectedAssetsOk: true }).passed, true);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '9', kind: 'assets_intact', label: 'assets', required: true }, protectedAssetsOk: false }).passed, false);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '10', kind: 'disk_space_available', label: 'disk', required: false, minFreeMb: 512 }, resources: { collectedAt: 0, source: 'bridge', cpuCount: 4, totalMemoryMb: 8192, freeMemoryMb: 4096, diskFreeMb: 1024, cudaDetected: false, optixDetected: false, integratedOrLowMemory: false } }).passed, true);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '10', kind: 'disk_space_available', label: 'disk', required: false, minFreeMb: 512 }, resources: { collectedAt: 0, source: 'bridge', cpuCount: 4, totalMemoryMb: 8192, freeMemoryMb: 4096, diskFreeMb: 100, cudaDetected: false, optixDetected: false, integratedOrLowMemory: false } }).passed, false);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '11', kind: 'git_safety', label: 'git', required: true }, largeMediaStaged: [] }).passed, true);
  assert.equal(evaluateQualityGate({ taskId: 't', gate: { id: '11', kind: 'git_safety', label: 'git', required: true }, largeMediaStaged: ['renders/final.mp4'] }).passed, false);

  assert.equal(isLargeMediaPath('renders/shot.mp4'), true);
  assert.equal(isLargeMediaPath('renders/report.md'), false);
  assert.equal(isGitIgnoredByDefaultMediaPolicy('renders/frame_0001.png'), true);
  assert.equal(isGitIgnoredByDefaultMediaPolicy('src/notes.md'), false);

  const md = buildProductionReportMarkdown({
    runId: 'pl_1',
    templateName: 'Blender → FFmpeg → Git',
    goal: 'Test',
    status: 'completed',
    durationMs: 1200,
    artifacts: [],
    gateResults: [],
    warnings: ['Safe CPU fallback active'],
    isLtonWorkflow: true,
  });
  assert.match(md, /LTON/i);
  assert.match(md, /Safe CPU fallback active/);
});

test('Phase 11 LTON Production Asset Guard blocks protected .blend without explicit authorization', async () => {
  const tpl = getPipelineTemplateById('lton-anime-shot')!;
  const run = createPipelineRun({
    template: tpl,
    origin: 'auto-cli',
    workspaceRoot: 'C:\\Projects\\LTON',
    paramOverrides: { blendFile: 'production/LTON_Master_Scene.blend' },
    permissionProfile: 'trusted_workspace',
    permissionMode: 'acceptEdits',
    approved: true,
  });
  const callLog: Array<{ toolId: string; args: string[] }> = [];
  const res = await executePipelineRun({
    run,
    ctx: {
      bridgeConnected: true,
      tools: makeMockVerifiedTools(),
      approvedRoots: ['C:\\Projects\\LTON'],
      trustedWorkspaces: ['C:\\Projects\\LTON'],
      permissionProfile: 'trusted_workspace',
      permissionMode: 'acceptEdits',
      transport: makeMockPipelineTransport({ callLog }),
      listFiles: async () => ['frame_0001.png', 'frame_0002.png'],
    },
  });
  assert.equal(res.status, 'failed');
  assert.equal(res.taskStates.asset_guard.status, 'failed');
  assert.equal(callLog.length, 0, 'Must never invoke Blender on blocked protected LTON asset');
});

test('Phase 11 End-to-End Pipeline (simulated transport): Blender → FFmpeg → FFprobe → Report → Safe Git Review + Retry + Resume + Parity', async () => {
  resetUnifiedRuntimeForTests();
  const tpl = getPipelineTemplateById('blender-ffmpeg-git')!;
  const callLog: Array<{ toolId: string; args: string[] }> = [];
  const localRecords: LocalExecutionRecord[] = [];
  const writtenReports: Array<{ relPath: string; content: string }> = [];

  const run = createPipelineRun({
    template: tpl,
    origin: 'auto-cli',
    workspaceRoot: 'C:\\Projects\\Demo',
    paramOverrides: { approveGitCommit: false },
    permissionProfile: 'trusted_workspace',
    permissionMode: 'acceptEdits',
    approved: true,
  });

  const finished = await executePipelineRun({
    run,
    ctx: {
      bridgeConnected: true,
      tools: makeMockVerifiedTools(),
      approvedRoots: ['C:\\Projects\\Demo'],
      trustedWorkspaces: ['C:\\Projects\\Demo'],
      permissionProfile: 'trusted_workspace',
      permissionMode: 'acceptEdits',
      resources: {
        collectedAt: Date.now(),
        source: 'bridge',
        cpuCount: 8,
        totalMemoryMb: 16384,
        freeMemoryMb: 9000,
        diskFreeMb: 12000,
        cudaDetected: false,
        optixDetected: false,
        integratedOrLowMemory: true,
      },
      transport: makeMockPipelineTransport({ failRenderOnce: true, callLog }),
      onLocalExecution: (r) => localRecords.push(r),
      listFiles: async () => ['frame_0001.png', 'frame_0002.png', 'frame_0003.png'],
      writeReport: async (relPath, content) => {
        writtenReports.push({ relPath, content });
      },
    },
  });

  assert.equal(finished.status, 'completed', `Expected completed, got ${finished.status}: ${finished.error}`);
  assert.equal(finished.taskStates.render_frames.attempts, 2, 'Render stage should retry transient failure once and succeed');
  assert.equal(finished.taskStates.git_commit.status, 'skipped', 'Git commit must NEVER run without explicit authorization');
  assert.ok(finished.gitReview, 'Git review summary must be populated');
  assert.deepEqual(finished.gitReview!.recommendedStageFiles, ['src/scene_notes.md']);
  assert.ok(finished.gitReview!.largeMediaExcluded.includes('renders/final_1080p.mp4'));
  assert.ok(finished.gitReview!.largeMediaExcluded.includes('shot_cache.exr'));
  assert.equal(writtenReports.length, 1);
  assert.ok(finished.artifacts.some((a) => a.kind === 'video' && a.verificationStatus === 'verified'));
  assert.ok(finished.artifacts.some((a) => a.kind === 'report' && a.verificationStatus === 'verified'));
  assert.ok(localRecords.length >= 4);

  // Ordering guarantee: blender inspect/render -> ffmpeg -> ffprobe -> git status
  const toolsOrder = callLog.map((c) => c.toolId);
  assert.ok(toolsOrder.indexOf('blender') < toolsOrder.indexOf('ffmpeg'));
  assert.ok(toolsOrder.indexOf('ffmpeg') < toolsOrder.indexOf('ffprobe'));
  assert.ok(toolsOrder.indexOf('ffprobe') < toolsOrder.indexOf('git'));

  // Parse git status helper check
  const parsed = parseGitStatusFiles('## main\n M a.txt\nR  old.txt -> new.txt');
  assert.equal(parsed.branch, 'main');
  assert.deepEqual(parsed.changedFiles, ['a.txt', 'new.txt']);

  // Checkpoint resume skips already completed tasks
  const resumedCallLog: Array<{ toolId: string; args: string[] }> = [];
  const resumedRun = createPipelineRun({
    template: getPipelineTemplateById('video-quality-verification')!,
    origin: 'terminal',
    workspaceRoot: 'C:\\Projects\\Demo',
    permissionProfile: 'trusted_workspace',
    permissionMode: 'acceptEdits',
    approved: true,
  });
  await executePipelineRun({
    run: resumedRun,
    resumeFromCheckpoint: {
      pipelineRunId: resumedRun.id,
      templateId: resumedRun.templateId,
      savedAt: Date.now(),
      completedTaskIds: ['verify_media'],
      verifiedOutputPaths: {},
      params: resumedRun.params,
    },
    ctx: {
      bridgeConnected: true,
      tools: makeMockVerifiedTools(),
      approvedRoots: ['C:\\Projects\\Demo'],
      trustedWorkspaces: ['C:\\Projects\\Demo'],
      permissionProfile: 'trusted_workspace',
      permissionMode: 'acceptEdits',
      transport: makeMockPipelineTransport({ callLog: resumedCallLog }),
    },
  });
  assert.equal(resumedCallLog.length, 0, 'Resumed completed task must not re-execute');

  // Terminal == Auto-CLI parity inside UnifiedRuntime
  upsertPipelineRunInRuntime(finished);
  upsertPipelineRunInRuntime(resumedRun);
  const snap = getUnifiedRuntimeSnapshot();
  assert.equal(snap.pipelineRuns.length, 2);
  assert.ok(snap.pipelineRuns.some((r) => r.origin === 'auto-cli'));
  assert.ok(snap.pipelineRuns.some((r) => r.origin === 'terminal'));
  const readiness = getUnifiedReadinessSummary(snap);
  assert.equal(readiness.pipelineRunsCount, 2);
  assert.ok(readiness.pipelineArtifactsVerified >= 2);
  const ctxText = buildUnifiedOrchestratorContext({ goal: 'check pipeline', origin: 'terminal' }).contextText;
  assert.match(ctxText, /Production Pipeline|verified artifact/i);
});

test('Phase 11 Cancellation & Skip Verified Outputs', async () => {
  const tpl = getPipelineTemplateById('blender-scene-render')!;
  const callLog: Array<{ toolId: string; args: string[] }> = [];
  const abortController = new AbortController();
  abortController.abort();

  const cancelledRun = createPipelineRun({
    template: tpl,
    origin: 'auto-cli',
    workspaceRoot: 'C:\\Projects\\Demo',
    approved: true,
    permissionProfile: 'trusted_workspace',
    permissionMode: 'acceptEdits',
  });
  const afterCancel = await executePipelineRun({
    run: cancelledRun,
    signal: abortController.signal,
    ctx: {
      bridgeConnected: true,
      tools: makeMockVerifiedTools(),
      approvedRoots: ['C:\\Projects\\Demo'],
      trustedWorkspaces: ['C:\\Projects\\Demo'],
      permissionProfile: 'trusted_workspace',
      permissionMode: 'acceptEdits',
      transport: makeMockPipelineTransport({ callLog }),
    },
  });
  assert.equal(afterCancel.status, 'cancelled');
  assert.equal(callLog.length, 0);

  // Skip verified outputs
  const skipLog: Array<{ toolId: string; args: string[] }> = [];
  const skipRun = createPipelineRun({
    template: getPipelineTemplateById('ffmpeg-video-processing')!,
    origin: 'auto-cli',
    workspaceRoot: 'C:\\Projects\\Demo',
    approved: true,
    permissionProfile: 'trusted_workspace',
    permissionMode: 'acceptEdits',
  });
  const afterSkip = await executePipelineRun({
    run: skipRun,
    skipVerifiedOutputs: true,
    ctx: {
      bridgeConnected: true,
      tools: makeMockVerifiedTools(),
      approvedRoots: ['C:\\Projects\\Demo'],
      trustedWorkspaces: ['C:\\Projects\\Demo'],
      permissionProfile: 'trusted_workspace',
      permissionMode: 'acceptEdits',
      transport: makeMockPipelineTransport({ callLog: skipLog }),
    },
  });
  assert.equal(afterSkip.status, 'completed');
  assert.equal(afterSkip.taskStates.encode.status, 'completed');
  assert.match(afterSkip.taskStates.encode.skippedReason || '', /verified output already exists/i);
  assert.equal(skipLog.some((c) => c.toolId === 'ffmpeg'), false, 'FFmpeg encode should be skipped when verified output exists');
});

test('Phase 11 Live Linux-Container Bridge v3.1.0: GET /resources auth, telemetry & disk stats', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p11-'));
  const scriptPath = path.join(tmpDir, 'companion-bridge.mjs');
  const wsDir = path.join(tmpDir, 'workspace');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'check.txt'), 'phase11 live bridge check', 'utf8');

  const script = generateCompanionBridgeScript('http://localhost:3000');
  fs.writeFileSync(scriptPath, script, 'utf8');

  const port = await getFreePort();
  const token = crypto.randomBytes(18).toString('hex');
  let child: ChildProcess | null = null;

  try {
    child = spawn(process.execPath, [scriptPath, '--port', String(port), '--cwd', wsDir, '--token', token, '--allowed-origin', 'http://localhost:3000'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForBridgeReady(port, token);

    const authHeaders = { Authorization: `Bearer ${token}` };

    // 1. /health reports v3.1.0 and 'resources' capability
    const health = await httpRequestRaw({ port, method: 'GET', path: '/health', headers: authHeaders });
    assert.equal(health.status, 200);
    const healthJson = JSON.parse(health.body) as { bridgeVersion?: string; capabilities?: string[] };
    assert.match(healthJson.bridgeVersion || '', /^3\.[1-9]\d*\.\d+$/);
    assert.ok(Array.isArray(healthJson.capabilities) && healthJson.capabilities.includes('resources'));

    // 2. Unauthenticated GET /resources -> 401
    const unauthRes = await httpRequestRaw({ port, method: 'GET', path: '/resources' });
    assert.equal(unauthRes.status, 401);

    // 3. Authenticated GET /resources?root=... returns real CPU, RAM, and disk metrics
    const res = await httpRequestRaw({
      port,
      method: 'GET',
      path: `/resources?root=${encodeURIComponent(wsDir)}`,
      headers: authHeaders,
    });
    assert.equal(res.status, 200);
    const data = JSON.parse(res.body) as {
      ok: boolean;
      cpuCount: number;
      totalMemoryMb: number;
      freeMemoryMb: number;
      diskFreeMb?: number;
      diskTotalMb?: number;
    };
    assert.equal(data.ok, true);
    assert.ok(data.cpuCount >= 1);
    assert.ok(data.totalMemoryMb > 0);
    assert.ok(data.freeMemoryMb >= 0);
    assert.ok(typeof data.diskFreeMb === 'number' && data.diskFreeMb > 0, `Expected real diskFreeMb from statfsSync, got ${data.diskFreeMb}`);
    assert.ok(typeof data.diskTotalMb === 'number' && data.diskTotalMb >= data.diskFreeMb);
  } finally {
    if (child && !child.killed) {
      child.kill('SIGTERM');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
