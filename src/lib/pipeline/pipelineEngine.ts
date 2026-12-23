/**
 * Phase 11 — Unified AI Production Pipeline Execution & Recovery Engine.
 *
 * ONE shared orchestrator used identically by BOTH:
 *   - Claude Code Terminal (`origin: 'terminal'`)
 *   - Automatic CLI / Brain Orchestrator (`origin: 'auto-cli'`)
 *
 * Reuses Phase 10 LocalExecutionEngine, adapters (Blender, FFmpeg, FFprobe,
 * Python, Git), local permissions, and Bridge v3 transport. Never duplicates
 * execution logic or fabricates passing outputs.
 */

import type { ExecutionOrigin, PermissionMode } from '../../shared/types.js';
import {
  buildBlenderInspectInvocation,
  buildBlenderRenderInvocation,
  buildBlenderScriptInvocation,
  buildFfmpegConvertInvocation,
  buildFfmpegImageSequenceInvocation,
  buildFfmpegSubtitlesInvocation,
  buildFfprobeInspectInvocation,
  buildGitDiffInvocation,
  buildGitStageAndCommitInvocation,
  buildGitStatusInvocation,
  executeLocalToolInvocation,
  isProtectedBlendFile,
  parseFfprobeJson,
  type FfprobeMediaInfo,
  type LocalExecutionRecord,
  type LocalExecutionTransport,
  type LocalPermissionProfile,
  type LocalToolInvocation,
  type LocalToolRecord,
} from '../local/index.js';
import { redactSecrets } from '../security.js';
import {
  computeDefaultResourcePolicy,
  estimatePipelineWorkload,
  evaluateTaskCondition,
  getDownstreamTaskIds,
  selectRunnableTasks,
  validatePipelineGraph,
} from './graph.js';
import {
  buildProductionReportMarkdown,
  evaluateQualityGate,
  isGitIgnoredByDefaultMediaPolicy,
  isLargeMediaPath,
} from './qualityGates.js';
import type {
  DeviceResourceSnapshot,
  PipelineArtifact,
  PipelineArtifactKind,
  PipelineCheckpoint,
  PipelineGitReviewSummary,
  PipelineRunRecord,
  PipelineTaskNode,
  PipelineTaskState,
  PipelineTemplate,
  QualityGateResult,
} from './types.js';

export interface PipelineRuntimeContext {
  bridgeConnected: boolean;
  tools: LocalToolRecord[];
  approvedRoots: string[];
  trustedWorkspaces: string[];
  permissionProfile: LocalPermissionProfile;
  permissionMode: PermissionMode;
  overrides?: Record<string, string>;
  resources?: DeviceResourceSnapshot;
  transport: LocalExecutionTransport;
  /** Optional hook to record every underlying local tool call into UnifiedRuntime. */
  onLocalExecution?: (record: LocalExecutionRecord) => void;
  /** Optional hook called whenever pipeline run state updates (drives live UI & checkpoints). */
  onRunUpdate?: (run: PipelineRunRecord) => void;
  /** Optional directory-listing hook for validating rendered frame sequences. */
  listFiles?: (dirPath: string) => Promise<string[]>;
  /** Optional file-writer hook for saving production reports. */
  writeReport?: (relPath: string, content: string) => Promise<void>;
  /** Optional resource-probe hook. */
  fetchResources?: () => Promise<DeviceResourceSnapshot>;
}

const CHECKPOINT_STORAGE_PREFIX = 'tricode_pipeline_checkpoints_v1';

export function createPipelineRun(params: {
  template: PipelineTemplate;
  origin: ExecutionOrigin;
  workspaceRoot: string;
  goal?: string;
  paramOverrides?: Record<string, string | number | boolean>;
  permissionProfile: LocalPermissionProfile;
  permissionMode: PermissionMode;
  resources?: DeviceResourceSnapshot;
  approved?: boolean;
}): PipelineRunRecord {
  const { template } = params;
  const mergedParams: Record<string, string | number | boolean> = {
    ...template.defaultParams,
    ...(params.paramOverrides || {}),
  };
  const taskStates: Record<string, PipelineTaskState> = {};
  for (const t of template.tasks) {
    taskStates[t.id] = {
      taskId: t.id,
      status: 'pending',
      attempts: 0,
      gateResults: [],
      artifactIds: [],
    };
  }
  const policy = computeDefaultResourcePolicy(params.resources);
  const workload = estimatePipelineWorkload(template.tasks, params.resources);
  const requiresApproval = template.tasks.some((t) => t.permissions.requiresApproval);
  const approved = params.approved ?? !requiresApproval;

  return {
    id: `pl_${template.id}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    templateId: template.id,
    templateName: template.name,
    origin: params.origin,
    goal: params.goal || template.description,
    workspaceRoot: params.workspaceRoot,
    status: approved ? 'planned' : 'awaiting_approval',
    approved,
    params: mergedParams,
    tasks: template.tasks,
    taskStates,
    artifacts: [],
    gateResults: [],
    resourceSnapshot: params.resources,
    resourcePolicy: policy,
    workloadEstimate: workload,
    createdAt: Date.now(),
    permissionProfile: params.permissionProfile,
    permissionMode: params.permissionMode,
    isLtonWorkflow: Boolean(template.isLtonTemplate),
  };
}

function resolveParamString(params: Record<string, string | number | boolean>, keyOrLiteral: string): string {
  if (keyOrLiteral in params) {
    return String(params[keyOrLiteral] ?? '');
  }
  return keyOrLiteral;
}

function inferArtifactKind(filePath: string): PipelineArtifactKind {
  const lower = filePath.toLowerCase();
  if (/\.blend1?$/.test(lower)) return 'blend_file';
  if (/\.(png|exr|jpg|jpeg|tif|tiff)$/.test(lower)) return 'rendered_frame';
  if (/\.(mp4|mov|mkv|avi|webm)$/.test(lower)) return 'video';
  if (/\.(wav|mp3|aac|flac|ogg)$/.test(lower)) return 'audio';
  if (/\.(srt|ass|vtt|ssa)$/.test(lower)) return 'subtitle';
  if (/\.py$/.test(lower)) return 'script';
  if (/\.md$|\.txt$/.test(lower)) return 'report';
  if (/\.log$/.test(lower)) return 'log';
  return 'other';
}

function buildCheckpoint(run: PipelineRunRecord): PipelineCheckpoint {
  const completedTaskIds = Object.values(run.taskStates)
    .filter((s) => s.status === 'completed')
    .map((s) => s.taskId);
  const verifiedOutputPaths: PipelineCheckpoint['verifiedOutputPaths'] = {};
  for (const art of run.artifacts) {
    if (art.verificationStatus === 'verified' && typeof art.sizeBytes === 'number') {
      verifiedOutputPaths[art.filePath] = {
        sizeBytes: art.sizeBytes,
        mtimeMs: art.mtimeMs,
        verifiedAt: art.createdAt,
      };
    }
  }
  return {
    pipelineRunId: run.id,
    templateId: run.templateId,
    savedAt: Date.now(),
    completedTaskIds,
    verifiedOutputPaths,
    params: { ...run.params },
    lastError: run.error,
  };
}

export function savePipelineCheckpointLocal(deviceId: string, cp: PipelineCheckpoint): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const key = `${CHECKPOINT_STORAGE_PREFIX}:${deviceId}`;
    const raw = window.localStorage.getItem(key);
    const map = raw ? (JSON.parse(raw) as Record<string, PipelineCheckpoint>) : {};
    map[cp.pipelineRunId] = cp;
    window.localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function parseGitStatusFiles(stdout: string): { branch?: string; changedFiles: string[] } {
  const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  let branch: string | undefined;
  const files: string[] = [];
  for (const line of lines) {
    if (line.startsWith('## ')) {
      branch = line.slice(3).trim();
      continue;
    }
    const filePart = line.length >= 3 ? line.slice(3).trim() : line.trim();
    const cleaned = filePart.includes(' -> ') ? filePart.split(' -> ').pop()!.trim() : filePart;
    if (cleaned) files.push(cleaned);
  }
  return { branch, changedFiles: files };
}

function buildFfmpegPatternFromBlenderPattern(pattern: string): string {
  // Blender `frame_####.png` -> FFmpeg `frame_%04d.png`
  return pattern.replace(/#+/g, (hashes) => `%0${hashes.length}d`);
}

function getPatternDirAndPrefix(pattern: string): { dir: string; prefix: string; ext: string } {
  const normalized = pattern.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  const dir = slash >= 0 ? normalized.slice(0, slash) : '.';
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const hashIdx = base.indexOf('#');
  const prefix = hashIdx >= 0 ? base.slice(0, hashIdx) : base.replace(/\.[^.]+$/, '');
  const dotIdx = base.lastIndexOf('.');
  const ext = dotIdx >= 0 ? base.slice(dotIdx).toLowerCase() : '';
  return { dir, prefix, ext };
}

async function runSinglePipelineTask(params: {
  run: PipelineRunRecord;
  task: PipelineTaskNode;
  ctx: PipelineRuntimeContext;
  signal?: AbortSignal;
  lastFfprobeByPath: Map<string, FfprobeMediaInfo>;
  frameCountByPattern: Map<string, number>;
}): Promise<{ ok: boolean; skipped?: boolean; error?: string }> {
  const { run, task, ctx, signal, lastFfprobeByPath, frameCountByPattern } = params;
  const st = run.taskStates[task.id];
  const now = Date.now();
  const root = run.workspaceRoot;

  // Check LTON / production file guard before ANY mutating Blender call
  if (task.permissions.protectsProductionAssets && task.permissions.mutating) {
    const blendTarget = resolveParamString(run.params, 'blendFile');
    if (isProtectedBlendFile(blendTarget) && !run.params.confirmProductionOverwrite) {
      const msg = `Protected production/LTON file blocked from modification: "${blendTarget}". Use a working copy or authorize overwrite explicitly.`;
      st.status = 'needs_confirmation';
      st.error = msg;
      st.gateResults = [
        evaluateQualityGate({
          taskId: task.id,
          gate: { id: 'g_lton_protect', kind: 'assets_intact', label: 'LTON Production Asset Protection', required: true },
          protectedAssetsOk: false,
        }),
      ];
      return { ok: false, error: msg };
    }
  }

  // Non-shell control tasks: ai_plan, disk_check, quality_check, production_report
  if (task.kind === 'ai_plan') {
    const g = validatePipelineGraph(run.tasks);
    const blendTarget = resolveParamString(run.params, 'blendFile');
    const protectedOk = !isProtectedBlendFile(blendTarget) || Boolean(run.params.confirmProductionOverwrite);
    const gateRes = task.validation.map((spec) =>
      evaluateQualityGate({ taskId: task.id, gate: spec, protectedAssetsOk: protectedOk })
    );
    st.gateResults = gateRes;
    run.gateResults.push(...gateRes);
    const ok = g.valid && gateRes.every((r) => !r.required || r.passed);
    st.status = ok ? 'completed' : 'failed';
    st.stdoutPreview = ok
      ? `Validated ${run.tasks.length}-stage DAG (${g.executionOrder.join(' → ')}).`
      : `Plan validation failed: ${g.errors.join('; ')}`;
    return { ok, error: ok ? undefined : st.stdoutPreview };
  }

  if (task.kind === 'disk_check') {
    let resources = run.resourceSnapshot;
    if (!resources && ctx.fetchResources) {
      try {
        resources = await ctx.fetchResources();
        run.resourceSnapshot = resources;
      } catch {
        // Leave undefined (gate reports honestly)
      }
    }
    const gateRes = task.validation.map((spec) =>
      evaluateQualityGate({ taskId: task.id, gate: spec, resources })
    );
    st.gateResults = gateRes;
    run.gateResults.push(...gateRes);
    const ok = gateRes.every((r) => !r.required || r.passed);
    st.status = ok ? 'completed' : 'failed';
    st.stdoutPreview = gateRes.map((r) => r.detail).join(' ');
    return { ok, error: ok ? undefined : st.stdoutPreview };
  }

  if (task.kind === 'quality_check') {
    const blendTarget = resolveParamString(run.params, 'blendFile');
    const safe = !isProtectedBlendFile(blendTarget) || Boolean(run.params.confirmProductionOverwrite);
    const gateRes = task.validation.map((spec) =>
      evaluateQualityGate({ taskId: task.id, gate: spec, protectedAssetsOk: safe })
    );
    st.gateResults = gateRes;
    run.gateResults.push(...gateRes);
    const ok = gateRes.every((r) => !r.required || r.passed);
    st.status = ok ? 'completed' : 'failed';
    st.stdoutPreview = gateRes.map((r) => r.detail).join(' ');
    st.error = ok ? undefined : 'Protected LTON production file requires explicit overwrite authorization or a working copy.';
    return { ok, error: st.error };
  }

  if (task.kind === 'production_report') {
    const reportMd = buildProductionReportMarkdown({
      runId: run.id,
      templateName: run.templateName,
      goal: run.goal,
      status: run.status,
      durationMs: Date.now() - (run.startedAt || run.createdAt),
      artifacts: run.artifacts,
      gateResults: run.gateResults,
      warnings: run.workloadEstimate.warnings,
      isLtonWorkflow: run.isLtonWorkflow,
    });
    run.reportMarkdown = reportMd;
    const relOut = task.outputs[0] || 'renders/production-report.md';
    if (ctx.writeReport) {
      try {
        await ctx.writeReport(relOut, reportMd);
      } catch (err) {
        st.stderrPreview = redactSecrets(err instanceof Error ? err.message : String(err));
      }
    }
    const art: PipelineArtifact = {
      id: `art_${task.id}_${Date.now().toString(36)}`,
      pipelineRunId: run.id,
      sourceTaskId: task.id,
      kind: 'report',
      label: 'Production Report',
      filePath: relOut,
      sizeBytes: reportMd.length,
      verificationStatus: 'verified',
      dependencies: task.dependencies,
      isLargeMedia: false,
      cloudSyncAllowed: true,
      createdAt: Date.now(),
    };
    run.artifacts.push(art);
    st.artifactIds.push(art.id);
    st.status = 'completed';
    st.stdoutPreview = `Generated report (${reportMd.length} bytes).`;
    return { ok: true };
  }

  // Real local-tool execution stages via Phase 10 Execution Engine
  const execContext = {
    bridgeConnected: ctx.bridgeConnected,
    tools: ctx.tools,
    approvedRoots: ctx.approvedRoots,
    trustedWorkspaces: ctx.trustedWorkspaces,
    permissionProfile: ctx.permissionProfile,
    permissionMode: ctx.permissionMode,
    overrides: ctx.overrides,
    onRecord: ctx.onLocalExecution,
  };

  let invocation: LocalToolInvocation | null = null;
  let primaryOutputPath = task.outputs.length > 0 ? resolveParamString(run.params, task.outputs[0]) : '';

  switch (task.kind) {
    case 'blender_inspect': {
      invocation = buildBlenderInspectInvocation({
        blendFile: resolveParamString(run.params, 'blendFile'),
        cwd: root,
        root,
      });
      break;
    }
    case 'blender_prepare': {
      invocation = buildBlenderScriptInvocation({
        blendFile: resolveParamString(run.params, 'blendFile'),
        scriptPath: resolveParamString(run.params, 'animationScript'),
        cwd: root,
        root,
        explicitlyConfirmed: run.approved,
        timeoutMs: task.timeoutMs,
      });
      break;
    }
    case 'blender_render': {
      const blenderTool = ctx.tools.find((t) => t.id === 'blender');
      const caps = blenderTool?.capabilities as { cpuAvailable?: boolean; cudaDetected?: boolean; optixDetected?: boolean } | undefined;
      const isFrame = task.parameters.mode === 'frame';
      const outKey = isFrame ? 'outputPath' : (run.params.frameOutputPattern ? 'frameOutputPattern' : 'outputPattern');
      primaryOutputPath = resolveParamString(run.params, outKey);
      invocation = buildBlenderRenderInvocation({
        blendFile: resolveParamString(run.params, 'blendFile'),
        outputPattern: primaryOutputPath,
        engine: (run.params.engine as 'AUTO' | 'CYCLES' | 'BLENDER_EEVEE_NEXT' | 'BLENDER_EEVEE') || 'AUTO',
        capabilities: caps,
        cwd: root,
        root,
        frame: isFrame ? Number(run.params.frame ?? 1) : undefined,
        frameStart: !isFrame ? Number(run.params.frameStart ?? 1) : undefined,
        frameEnd: !isFrame ? Number(run.params.frameEnd ?? 1) : undefined,
        explicitlyConfirmed: run.approved,
        timeoutMs: task.timeoutMs,
      });
      break;
    }
    case 'ffmpeg_encode': {
      primaryOutputPath = resolveParamString(run.params, task.outputs[0] || 'videoOutputPath');
      if (task.parameters.mode === 'sequence') {
        const rawPattern = resolveParamString(run.params, task.inputs[0] || 'frameOutputPattern');
        const ffPattern = buildFfmpegPatternFromBlenderPattern(rawPattern);
        invocation = buildFfmpegImageSequenceInvocation({
          patternPath: ffPattern,
          outputPath: primaryOutputPath,
          fps: Number(run.params.fps ?? 24),
          crf: Number(run.params.crf ?? 18),
          overwrite: true,
          cwd: root,
          root,
        });
      } else {
        invocation = buildFfmpegConvertInvocation({
          inputPath: resolveParamString(run.params, task.inputs[0] || 'inputPath'),
          outputPath: primaryOutputPath,
          videoCodec: String(run.params.videoCodec || 'libx264'),
          audioCodec: run.params.audioCodec ? String(run.params.audioCodec) : undefined,
          crf: Number(run.params.crf ?? 20),
          overwrite: true,
          cwd: root,
          root,
        });
      }
      invocation.explicitlyConfirmed = run.approved;
      break;
    }
    case 'ffmpeg_concat': {
      primaryOutputPath = resolveParamString(run.params, task.outputs[0] || 'outputPath');
      invocation = {
        toolId: 'ffmpeg',
        action: 'concat',
        args: [
          '-y',
          '-f', 'concat',
          '-safe', '0',
          '-i', resolveParamString(run.params, 'concatListPath'),
          '-c', 'copy',
          primaryOutputPath,
        ],
        cwd: root,
        root,
        outputPath: primaryOutputPath,
        verifyOutput: true,
        isMutating: true,
        explicitlyConfirmed: run.approved,
        timeoutMs: task.timeoutMs,
      };
      break;
    }
    case 'ffmpeg_audio': {
      primaryOutputPath = resolveParamString(run.params, 'outputPath');
      const audioIn = resolveParamString(run.params, 'audioPath');
      invocation = {
        toolId: 'ffmpeg',
        action: 'mix_audio',
        args: [
          '-y',
          '-i', primaryOutputPath,
          '-i', audioIn,
          '-c:v', 'copy',
          '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11',
          '-shortest',
          primaryOutputPath + '.audio.mp4',
        ],
        cwd: root,
        root,
        outputPath: primaryOutputPath + '.audio.mp4',
        verifyOutput: true,
        isMutating: true,
        explicitlyConfirmed: run.approved,
        timeoutMs: task.timeoutMs,
      };
      primaryOutputPath = primaryOutputPath + '.audio.mp4';
      break;
    }
    case 'ffmpeg_subtitles': {
      const vidIn = resolveParamString(run.params, task.inputs[0] || 'outputPath');
      const subIn = resolveParamString(run.params, 'subtitlePath');
      const subOut = vidIn.replace(/\.mp4$/i, '') + '_sub.mp4';
      primaryOutputPath = subOut;
      invocation = buildFfmpegSubtitlesInvocation({
        inputPath: vidIn,
        subtitlePath: subIn,
        outputPath: subOut,
        mode: (task.parameters.mode === 'burn' ? 'burn' : 'mux'),
        overwrite: true,
        cwd: root,
        root,
      });
      invocation.explicitlyConfirmed = run.approved;
      break;
    }
    case 'ffprobe_verify': {
      const target = resolveParamString(run.params, task.inputs[0] || 'videoOutputPath');
      invocation = buildFfprobeInspectInvocation({
        inputPath: target,
        cwd: root,
        root,
      });
      break;
    }
    case 'git_review': {
      invocation = buildGitStatusInvocation(root, root);
      break;
    }
    case 'git_commit': {
      const safeFiles = run.gitReview?.recommendedStageFiles || [];
      if (safeFiles.length === 0) {
        st.status = 'skipped';
        st.skippedReason = 'No safe non-media files available to commit.';
        return { ok: true, skipped: true };
      }
      const { stage, commit } = buildGitStageAndCommitInvocation({
        files: safeFiles,
        message: String(run.params.commitMessage || 'chore(pipeline): add production report'),
        cwd: root,
        root,
        explicitlyConfirmed: Boolean(run.params.approveGitCommit),
      });
      const stageOutcome = await executeLocalToolInvocation({
        origin: run.origin,
        invocation: stage,
        context: execContext,
        transport: ctx.transport,
        signal,
      });
      if (!stageOutcome.ok) {
        st.status = 'failed';
        st.error = stageOutcome.error || 'Git stage failed.';
        return { ok: false, error: st.error };
      }
      invocation = commit;
      break;
    }
    default: {
      st.status = 'failed';
      st.error = `Unsupported task kind: ${task.kind}`;
      return { ok: false, error: st.error };
    }
  }

  const outcome = await executeLocalToolInvocation({
    origin: run.origin,
    invocation,
    context: execContext,
    transport: ctx.transport,
    signal,
  });

  st.processId = outcome.record.processId;
  st.exitCode = outcome.record.exitCode;
  st.stdoutPreview = outcome.record.stdoutPreview;
  st.stderrPreview = outcome.record.stderrPreview;

  // Task-specific post-processing & REAL validation
  let ffprobeInfo: FfprobeMediaInfo | null = null;
  let subtitleStreamPresent = false;
  let outputStat: { exists: boolean; isFile: boolean; size: number; mtimeMs?: number } | undefined;
  let frameCount: number | undefined;

  if (task.kind === 'ffprobe_verify' && outcome.ok) {
    const raw = outcome.execResult?.stdout || '';
    ffprobeInfo = parseFfprobeJson(raw);
    if (ffprobeInfo) {
      const target = resolveParamString(run.params, task.inputs[0] || 'videoOutputPath');
      lastFfprobeByPath.set(target, ffprobeInfo);
      subtitleStreamPresent = /"codec_type"\s*:\s*"subtitle"/i.test(raw);
    }
    const target = resolveParamString(run.params, task.inputs[0] || 'videoOutputPath');
    try {
      const v = await ctx.transport.verifyOutput({ root, outputPath: target });
      outputStat = { exists: v.exists, isFile: v.isFile, size: v.size, mtimeMs: v.mtimeMs };
    } catch {
      outputStat = { exists: false, isFile: false, size: 0 };
    }
  }

  if (primaryOutputPath && !primaryOutputPath.includes('#')) {
    try {
      const v = await ctx.transport.verifyOutput({ root, outputPath: primaryOutputPath });
      outputStat = { exists: v.exists, isFile: v.isFile, size: v.size, mtimeMs: v.mtimeMs };
    } catch {
      outputStat = { exists: false, isFile: false, size: 0 };
    }
  } else if (primaryOutputPath && primaryOutputPath.includes('#')) {
    const { dir, prefix, ext } = getPatternDirAndPrefix(primaryOutputPath);
    if (ctx.listFiles) {
      try {
        const files = await ctx.listFiles(dir);
        frameCount = files.filter((f) => {
          const name = f.split(/[\\/]/).pop() || '';
          return name.startsWith(prefix) && (!ext || name.toLowerCase().endsWith(ext));
        }).length;
      } catch {
        frameCount = 0;
      }
    } else if (outcome.ok) {
      // Honest: cannot count frames without listFiles hook, do NOT fake >0
      frameCount = frameCountByPattern.get(primaryOutputPath) ?? 0;
    }
  }

  if (task.kind === 'git_review' && outcome.ok) {
    const { branch, changedFiles } = parseGitStatusFiles(outcome.execResult?.stdout || '');
    const largeMediaExcluded = changedFiles.filter((f) => isGitIgnoredByDefaultMediaPolicy(f));
    const recommendedStageFiles = changedFiles.filter((f) => !isGitIgnoredByDefaultMediaPolicy(f));
    let diffPreview = '';
    try {
      const diffRes = await executeLocalToolInvocation({
        origin: run.origin,
        invocation: buildGitDiffInvocation(root, root, false),
        context: execContext,
        transport: ctx.transport,
        signal,
      });
      diffPreview = (diffRes.execResult?.stdout || '').slice(0, 1200);
    } catch {
      // diff optional
    }
    const review: PipelineGitReviewSummary = {
      branch,
      changedFiles,
      largeMediaExcluded,
      recommendedStageFiles,
      diffPreview,
      commitMessageProposal: String(run.params.commitMessage || 'chore(pipeline): add verified production report'),
      approvedToCommit: Boolean(run.params.approveGitCommit),
    };
    run.gitReview = review;
  }

  if (task.kind === 'git_commit' && run.gitReview) {
    run.gitReview.committed = outcome.ok;
    if (!outcome.ok) run.gitReview.commitError = outcome.error;
  }

  // Evaluate mandatory Quality Gates
  const gateResults: QualityGateResult[] = task.validation.map((spec) =>
    evaluateQualityGate({
      taskId: task.id,
      gate: {
        ...spec,
        targetPath: spec.targetPath || primaryOutputPath || undefined,
        expectedWidth: spec.expectedWidth ?? (run.params.expectedWidth ? Number(run.params.expectedWidth) : undefined),
        expectedHeight: spec.expectedHeight ?? (run.params.expectedHeight ? Number(run.params.expectedHeight) : undefined),
        expectedFps: spec.expectedFps ?? (run.params.expectedFps ? Number(run.params.expectedFps) : run.params.fps ? Number(run.params.fps) : undefined),
      },
      exitCode: outcome.record.exitCode,
      outputStat,
      ffprobe: ffprobeInfo,
      frameCount,
      resources: run.resourceSnapshot,
      subtitleStreamPresent,
      largeMediaStaged: [],
      now,
    })
  );
  st.gateResults = gateResults;
  run.gateResults.push(...gateResults);

  // Register real output artifact if one was produced
  if (primaryOutputPath && task.kind !== 'git_review' && task.kind !== 'git_commit') {
    const verified = outputStat
      ? outputStat.exists && outputStat.isFile && outputStat.size > 0
      : typeof frameCount === 'number' && frameCount > 0;
    const art: PipelineArtifact = {
      id: `art_${task.id}_${Date.now().toString(36)}`,
      pipelineRunId: run.id,
      sourceTaskId: task.id,
      kind: inferArtifactKind(primaryOutputPath),
      label: task.label,
      filePath: primaryOutputPath,
      sizeBytes: outputStat?.size,
      mtimeMs: outputStat?.mtimeMs,
      verificationStatus: verified ? 'verified' : outputStat && !outputStat.exists ? 'missing' : 'invalid',
      dependencies: task.dependencies,
      isLargeMedia: isLargeMediaPath(primaryOutputPath),
      cloudSyncAllowed: !isLargeMediaPath(primaryOutputPath),
      createdAt: Date.now(),
      ...(typeof frameCount === 'number' ? { metadata: { frameCount } } : {}),
    };
    run.artifacts.push(art);
    st.artifactIds.push(art.id);
  }

  const allRequiredPassed = gateResults.every((g) => !g.required || g.passed);
  const ok = outcome.ok && allRequiredPassed;
  if (!ok) {
    const failedGate = gateResults.find((g) => g.required && !g.passed);
    st.error = outcome.error || failedGate?.detail || 'Task execution or quality gate failed.';
  }
  return { ok, error: st.error };
}

export async function executePipelineRun(params: {
  run: PipelineRunRecord;
  ctx: PipelineRuntimeContext;
  signal?: AbortSignal;
  resumeFromCheckpoint?: PipelineCheckpoint;
  skipVerifiedOutputs?: boolean;
}): Promise<PipelineRunRecord> {
  const { run, ctx, signal, resumeFromCheckpoint, skipVerifiedOutputs } = params;

  const graphCheck = validatePipelineGraph(run.tasks);
  if (!graphCheck.valid) {
    run.status = 'failed';
    run.error = graphCheck.errors.join(' ');
    run.completedAt = Date.now();
    ctx.onRunUpdate?.({ ...run });
    return run;
  }

  if (!run.approved) {
    run.status = 'awaiting_approval';
    ctx.onRunUpdate?.({ ...run });
    return run;
  }

  // Apply checkpoint recovery (skip previously verified completed stages)
  if (resumeFromCheckpoint) {
    for (const doneId of resumeFromCheckpoint.completedTaskIds) {
      const ts = run.taskStates[doneId];
      if (ts) {
        ts.status = 'completed';
        ts.skippedReason = 'Resumed from verified checkpoint.';
      }
    }
  }

  run.status = 'running';
  run.startedAt = run.startedAt || Date.now();
  run.error = undefined;
  ctx.onRunUpdate?.({ ...run });

  const lastFfprobeByPath = new Map<string, FfprobeMediaInfo>();
  const frameCountByPattern = new Map<string, number>();

  const runTaskWithRetry = async (task: PipelineTaskNode): Promise<void> => {
    const st = run.taskStates[task.id];
    if (signal?.aborted) {
      st.status = 'cancelled';
      return;
    }

    // Condition check
    const cond = evaluateTaskCondition(task.condition, run.params, run.taskStates);
    if (!cond.shouldRun) {
      st.status = 'skipped';
      st.skippedReason = cond.reason;
      ctx.onRunUpdate?.({ ...run });
      return;
    }

    // Skip already verified outputs if requested
    if (skipVerifiedOutputs && task.outputs.length === 1) {
      const outPath = resolveParamString(run.params, task.outputs[0]);
      if (outPath && !outPath.includes('#')) {
        try {
          const check = await ctx.transport.verifyOutput({ root: run.workspaceRoot, outputPath: outPath });
          if (check.ok && check.exists && check.isFile && check.size > 0) {
            st.status = 'completed';
            st.skippedReason = `Skipped — verified output already exists (${check.size} bytes).`;
            st.completedAt = Date.now();
            ctx.onRunUpdate?.({ ...run });
            return;
          }
        } catch {
          // Proceed normally if verify fails
        }
      }
    }

    const maxAttempts = 1 + Math.max(0, task.retryPolicy?.maxRetries || 0);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (signal?.aborted) {
        st.status = 'cancelled';
        break;
      }
      st.attempts = attempt;
      st.status = 'running';
      st.startedAt = Date.now();
      st.error = undefined;
      ctx.onRunUpdate?.({ ...run });

      const res = await runSinglePipelineTask({
        run,
        task,
        ctx,
        signal,
        lastFfprobeByPath,
        frameCountByPattern,
      });

      st.completedAt = Date.now();
      st.durationMs = st.completedAt - (st.startedAt || st.completedAt);

      const currentStatus = run.taskStates[task.id].status as string;
      if (res.ok) {
        if (currentStatus !== 'skipped') st.status = 'completed';
        run.checkpoint = buildCheckpoint(run);
        ctx.onRunUpdate?.({ ...run });
        return;
      }

      if (signal?.aborted || currentStatus === 'needs_confirmation') {
        break;
      }

      if (attempt < maxAttempts && task.retryPolicy?.backoffMs > 0) {
        await new Promise((r) => setTimeout(r, Math.min(task.retryPolicy.backoffMs, 5000)));
      }
    }

    if (st.status !== 'cancelled' && st.status !== 'needs_confirmation') {
      st.status = 'failed';
    }
    if (task.failurePolicy === 'stop_dependents' || task.failurePolicy === 'fail_pipeline') {
      const downstream = getDownstreamTaskIds(task.id, run.tasks);
      for (const dId of downstream) {
        const ds = run.taskStates[dId];
        if (ds && (ds.status === 'pending' || ds.status === 'ready')) {
          ds.status = 'blocked';
          ds.error = `Blocked because upstream task "${task.id}" failed.`;
        }
      }
      if (task.failurePolicy === 'fail_pipeline') {
        run.error = st.error || `Pipeline failed at "${task.label}".`;
      }
    }
    run.checkpoint = buildCheckpoint(run);
    ctx.onRunUpdate?.({ ...run });
  };

  // Scheduling loop (supports sequential, parallel-safe, and heavy-serialized tasks)
  while (true) {
    if (signal?.aborted) {
      run.status = 'cancelled';
      for (const ts of Object.values(run.taskStates)) {
        if (ts.status === 'pending' || ts.status === 'ready') ts.status = 'cancelled';
      }
      break;
    }

    const runnable = selectRunnableTasks({
      tasks: run.tasks,
      taskStates: run.taskStates,
      runningTaskIds: [],
      policy: run.resourcePolicy,
    });

    if (runnable.length === 0) break;

    if (runnable.length === 1) {
      await runTaskWithRetry(runnable[0]);
    } else {
      await Promise.all(runnable.map((t) => runTaskWithRetry(t)));
    }
    if (run.error) break;
  }

  run.completedAt = Date.now();
  run.durationMs = run.completedAt - (run.startedAt || run.createdAt);
  run.checkpoint = buildCheckpoint(run);

  if (run.status !== 'cancelled') {
    const anyFailed = Object.values(run.taskStates).some(
      (s) => s.status === 'failed' || s.status === 'needs_confirmation'
    );
    const anyFatalFailed = run.tasks.some((t) => {
      const ts = run.taskStates[t.id];
      return (ts?.status === 'failed' || ts?.status === 'needs_confirmation') && t.failurePolicy !== 'continue_with_warning';
    });
    run.status = anyFatalFailed ? 'failed' : anyFailed ? 'completed' : 'completed';
    if (anyFatalFailed && !run.error) {
      const firstFail = Object.values(run.taskStates).find((s) => s.status === 'failed' || s.status === 'needs_confirmation');
      run.error = firstFail?.error || 'One or more required pipeline stages failed.';
    }
  }

  ctx.onRunUpdate?.({ ...run });
  return run;
}
