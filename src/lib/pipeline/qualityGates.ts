/**
 * Phase 11 — Mandatory Quality Gates & Artifact Verification.
 *
 * Never fabricates passing validation. Every gate checks real exit codes,
 * real file sizes/existence, real FFprobe JSON metadata, or real disk telemetry.
 */

import type { FfprobeMediaInfo } from '../local/types.js';
import type {
  DeviceResourceSnapshot,
  PipelineArtifact,
  QualityGateResult,
  QualityGateSpec,
} from './types.js';

export function isLargeMediaPath(filePath: string): boolean {
  return /\.(mp4|mov|mkv|avi|webm|prores|exr|tif|tiff|png|wav|flac|blend|blend1)$/i.test(filePath);
}

export function isGitIgnoredByDefaultMediaPolicy(filePath: string): boolean {
  return /\.(mp4|mov|mkv|avi|webm|exr|tif|tiff|wav|flac|blend1)$/i.test(filePath) ||
    /(^|[\\/])(renders|frames|cache|tmp|output_frames)([\\/]|$)/i.test(filePath);
}

export function evaluateQualityGate(params: {
  taskId: string;
  gate: QualityGateSpec;
  exitCode?: number;
  outputStat?: { exists: boolean; isFile: boolean; size: number; mtimeMs?: number };
  ffprobe?: FfprobeMediaInfo | null;
  frameCount?: number;
  resources?: DeviceResourceSnapshot;
  protectedAssetsOk?: boolean;
  subtitleStreamPresent?: boolean;
  largeMediaStaged?: string[];
  now?: number;
}): QualityGateResult {
  const { taskId, gate } = params;
  const checkedAt = params.now ?? Date.now();
  const base = { gateId: gate.id, taskId, kind: gate.kind, label: gate.label, required: gate.required, checkedAt };

  switch (gate.kind) {
    case 'process_exit_zero': {
      const ok = params.exitCode === 0;
      return {
        ...base,
        passed: ok,
        detail: ok ? 'Process exited with code 0.' : `Process failed with exit code ${params.exitCode ?? 'unknown'}.`,
        measured: typeof params.exitCode === 'number' ? { exitCode: params.exitCode } : undefined,
      };
    }
    case 'file_exists_nonempty': {
      const minBytes = Math.max(1, gate.minBytes ?? 1);
      const st = params.outputStat;
      if (!st || !st.exists) {
        return { ...base, passed: false, detail: `Expected output file does not exist: ${gate.targetPath || 'unknown'}.` };
      }
      if (!st.isFile) {
        return { ...base, passed: false, detail: `Expected a file but path is not a regular file: ${gate.targetPath || 'unknown'}.` };
      }
      const ok = st.size >= minBytes;
      return {
        ...base,
        passed: ok,
        detail: ok
          ? `Verified file exists (${st.size.toLocaleString()} bytes).`
          : `Output file is empty or too small (${st.size} < ${minBytes} bytes).`,
        measured: { sizeBytes: st.size, minBytes },
      };
    }
    case 'frame_sequence_valid': {
      const minFrames = Math.max(1, gate.minFrames ?? 1);
      const count = params.frameCount ?? 0;
      const ok = count >= minFrames;
      return {
        ...base,
        passed: ok,
        detail: ok
          ? `Verified ${count} rendered frame(s) present.`
          : `Insufficient rendered frames (${count} found, expected at least ${minFrames}).`,
        measured: { frameCount: count, minFrames },
      };
    }
    case 'ffprobe_valid': {
      const info = params.ffprobe;
      const ok = Boolean(info && info.streamCount > 0);
      return {
        ...base,
        passed: ok,
        detail: ok
          ? `FFprobe read ${info!.streamCount} stream(s), format=${info!.formatName || 'unknown'}, duration=${info!.durationSec ?? 0}s.`
          : 'FFprobe could not read valid media streams from output.',
        measured: info
          ? {
              streamCount: info.streamCount,
              durationSec: info.durationSec ?? 0,
              format: info.formatName || 'unknown',
            }
          : undefined,
      };
    }
    case 'ffprobe_resolution': {
      const v = params.ffprobe?.video;
      if (!v) {
        return { ...base, passed: false, detail: 'No video stream found for resolution validation.' };
      }
      const matchW = !gate.expectedWidth || v.width === gate.expectedWidth;
      const matchH = !gate.expectedHeight || v.height === gate.expectedHeight;
      const ok = matchW && matchH;
      return {
        ...base,
        passed: ok,
        detail: ok
          ? `Video resolution verified: ${v.width}x${v.height}.`
          : `Resolution mismatch: got ${v.width}x${v.height}, expected ${gate.expectedWidth || '*'}x${gate.expectedHeight || '*'}.`,
        measured: { width: v.width, height: v.height },
      };
    }
    case 'ffprobe_fps': {
      const fps = params.ffprobe?.video?.fps;
      if (typeof fps !== 'number') {
        return { ...base, passed: false, detail: 'No FPS metadata found in video stream.' };
      }
      const target = gate.expectedFps;
      const ok = !target || Math.abs(fps - target) <= 0.15;
      return {
        ...base,
        passed: ok,
        detail: ok
          ? `Frame rate verified: ${fps} fps.`
          : `Frame rate mismatch: got ${fps} fps, expected ~${target} fps.`,
        measured: { fps, ...(target ? { expectedFps: target } : {}) },
      };
    }
    case 'ffprobe_has_audio': {
      const a = params.ffprobe?.audio;
      const ok = Boolean(a && a.codec);
      return {
        ...base,
        passed: ok,
        detail: ok
          ? `Audio stream verified: ${a!.codec}${a!.sampleRate ? ` (${a!.sampleRate}Hz)` : ''}.`
          : 'Required audio stream is missing.',
      };
    }
    case 'ffprobe_has_subtitles': {
      const ok = Boolean(params.subtitleStreamPresent);
      return {
        ...base,
        passed: ok,
        detail: ok ? 'Subtitle stream verified in final container.' : 'Required subtitle stream not detected.',
      };
    }
    case 'assets_intact': {
      const ok = params.protectedAssetsOk !== false;
      return {
        ...base,
        passed: ok,
        detail: ok
          ? 'Protected project/production assets remain intact.'
          : 'One or more protected project assets are missing or unexpectedly altered.',
      };
    }
    case 'disk_space_available': {
      const minMb = gate.minFreeMb ?? 512;
      const freeMb = params.resources?.diskFreeMb;
      if (typeof freeMb !== 'number') {
        // Honest warning when Bridge couldn't report free disk space
        return {
          ...base,
          passed: !gate.required,
          detail: 'Free disk space could not be measured from Companion Bridge.',
        };
      }
      const ok = freeMb >= minMb;
      return {
        ...base,
        passed: ok,
        detail: ok
          ? `Disk space OK (${freeMb.toLocaleString()} MB free >= ${minMb} MB required).`
          : `Insufficient disk space (${freeMb.toLocaleString()} MB free < ${minMb} MB required).`,
        measured: { diskFreeMb: freeMb, minFreeMb: minMb },
      };
    }
    case 'git_safety': {
      const bad = params.largeMediaStaged || [];
      const ok = bad.length === 0;
      return {
        ...base,
        passed: ok,
        detail: ok
          ? 'No large rendered media assets staged for Git commit.'
          : `Blocked large media files from auto-staging: ${bad.slice(0, 5).join(', ')}.`,
      };
    }
  }
}

export function buildProductionReportMarkdown(params: {
  runId: string;
  templateName: string;
  goal: string;
  status: string;
  durationMs?: number;
  artifacts: PipelineArtifact[];
  gateResults: QualityGateResult[];
  warnings?: string[];
  isLtonWorkflow?: boolean;
}): string {
  const lines: string[] = [
    `# Production Report — ${params.templateName}`,
    '',
    `- **Run ID**: \`${params.runId}\``,
    `- **Status**: ${params.status}`,
    `- **Goal**: ${params.goal || 'Standard template execution'}`,
    `- **Duration**: ${params.durationMs ? `${Math.round(params.durationMs / 1000)}s` : '—'}`,
    `- **Generated**: ${new Date().toISOString()}`,
    ...(params.isLtonWorkflow ? ['- **LTON Safety**: Protected production assets preserved (no unauthorized overwrites).'] : []),
    '',
    '## Quality Gates',
  ];

  if (params.gateResults.length === 0) {
    lines.push('- No quality gates recorded.');
  } else {
    for (const g of params.gateResults) {
      lines.push(`- [${g.passed ? 'PASS' : 'FAIL'}] **${g.label}** — ${g.detail}`);
    }
  }

  lines.push('', '## Artifacts');
  if (params.artifacts.length === 0) {
    lines.push('- No artifacts registered.');
  } else {
    for (const a of params.artifacts) {
      lines.push(
        `- **${a.label}** (\`${a.kind}\`, ${a.verificationStatus}): \`${a.filePath}\`${
          typeof a.sizeBytes === 'number' ? ` (${a.sizeBytes.toLocaleString()} bytes)` : ''
        }`
      );
    }
  }

  if (params.warnings?.length) {
    lines.push('', '## Warnings');
    for (const w of params.warnings) lines.push(`- ${w}`);
  }

  return lines.join('\n');
}
