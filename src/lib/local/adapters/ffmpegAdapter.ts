/**
 * Phase 10 — First-Class FFmpeg & FFprobe Adapters.
 *
 * Includes:
 *  - FFprobe JSON metadata parser (codecs, resolution, duration, fps, streams)
 *  - FFmpeg progress line parser (`frame=`, `fps=`, `time=`, `speed=`, `bitrate=`, `size=`)
 *  - Safe builders for convert, extract/normalize audio, image sequence encode,
 *    subtitle burn/mux, and frame extraction.
 */

import type {
  FfmpegProgressInfo,
  FfprobeMediaInfo,
  LocalToolAdapter,
  LocalToolInvocation,
} from '../types.js';

function parseRationalFps(raw: string | undefined): number | undefined {
  if (!raw || !raw.includes('/')) return undefined;
  const [nStr, dStr] = raw.split('/');
  const n = Number(nStr);
  const d = Number(dStr);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d <= 0) return undefined;
  return Math.round((n / d) * 100) / 100;
}

function parseTimeToSec(label: string | undefined): number | undefined {
  if (!label) return undefined;
  const m = label.match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/);
  if (!m) return undefined;
  return Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 100) / 100;
}

export function parseFfprobeJson(rawJson: string): FfprobeMediaInfo | null {
  try {
    const data = JSON.parse(rawJson) as {
      format?: { duration?: string; format_name?: string; size?: string; bit_rate?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        r_frame_rate?: string;
        avg_frame_rate?: string;
        pix_fmt?: string;
        channels?: number;
        sample_rate?: string;
      }>;
    };
    const streams = Array.isArray(data.streams) ? data.streams : [];
    const video = streams.find((s) => s.codec_type === 'video');
    const audio = streams.find((s) => s.codec_type === 'audio');
    return {
      durationSec: data.format?.duration ? Number(data.format.duration) : undefined,
      formatName: data.format?.format_name,
      sizeBytes: data.format?.size ? Number(data.format.size) : undefined,
      bitRate: data.format?.bit_rate ? Number(data.format.bit_rate) : undefined,
      streamCount: streams.length,
      video: video
        ? {
            codec: String(video.codec_name || 'unknown'),
            width: Number(video.width || 0),
            height: Number(video.height || 0),
            fps: parseRationalFps(video.avg_frame_rate || video.r_frame_rate),
            pixFmt: video.pix_fmt,
          }
        : undefined,
      audio: audio
        ? {
            codec: String(audio.codec_name || 'unknown'),
            channels: typeof audio.channels === 'number' ? audio.channels : undefined,
            sampleRate: audio.sample_rate ? Number(audio.sample_rate) : undefined,
          }
        : undefined,
    };
  } catch {
    return null;
  }
}

export function parseFfmpegProgressLine(line: string): FfmpegProgressInfo | null {
  if (!/(frame=|time=|speed=)/i.test(line)) return null;
  const frameM = line.match(/frame=\s*(\d+)/);
  const fpsM = line.match(/fps=\s*([0-9.]+)/);
  const timeM = line.match(/time=\s*(\d+:\d{2}:\d{2}(?:\.\d+)?)/);
  const speedM = line.match(/speed=\s*([0-9.]+x)/i);
  const bitrateM = line.match(/bitrate=\s*([^\s]+)/);
  const sizeM = line.match(/size=\s*([^\s]+)/);
  return {
    frame: frameM ? Number(frameM[1]) : undefined,
    fps: fpsM ? Number(fpsM[1]) : undefined,
    timeLabel: timeM ? timeM[1] : undefined,
    timeSec: timeM ? parseTimeToSec(timeM[1]) : undefined,
    speed: speedM ? speedM[1] : undefined,
    bitrate: bitrateM ? bitrateM[1] : undefined,
    size: sizeM ? sizeM[1] : undefined,
  };
}

export function buildFfprobeInspectInvocation(params: {
  inputPath: string;
  cwd?: string;
  root?: string;
}): LocalToolInvocation {
  return {
    toolId: 'ffprobe',
    action: 'inspect',
    args: [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      params.inputPath,
    ],
    cwd: params.cwd,
    root: params.root,
    isMutating: false,
    timeoutMs: 15000,
  };
}

export function buildFfmpegConvertInvocation(params: {
  inputPath: string;
  outputPath: string;
  videoCodec?: string;
  audioCodec?: string;
  crf?: number;
  overwrite?: boolean;
  cwd?: string;
  root?: string;
}): LocalToolInvocation {
  const args = [
    params.overwrite ? '-y' : '-n',
    '-i', params.inputPath,
    ...(params.videoCodec ? ['-c:v', params.videoCodec] : []),
    ...(typeof params.crf === 'number' ? ['-crf', String(Math.round(params.crf))] : []),
    ...(params.audioCodec ? ['-c:a', params.audioCodec] : []),
    params.outputPath,
  ];
  return {
    toolId: 'ffmpeg',
    action: 'convert',
    args,
    cwd: params.cwd,
    root: params.root,
    outputPath: params.outputPath,
    verifyOutput: true,
    isMutating: true,
    stream: true,
    timeoutMs: 300000,
  };
}

export function buildFfmpegExtractAudioInvocation(params: {
  inputPath: string;
  outputPath: string;
  normalize?: boolean;
  overwrite?: boolean;
  cwd?: string;
  root?: string;
}): LocalToolInvocation {
  const args = [
    params.overwrite ? '-y' : '-n',
    '-i', params.inputPath,
    '-vn',
    ...(params.normalize ? ['-af', 'loudnorm=I=-16:TP=-1.5:LRA=11'] : []),
    params.outputPath,
  ];
  return {
    toolId: 'ffmpeg',
    action: 'extract_audio',
    args,
    cwd: params.cwd,
    root: params.root,
    outputPath: params.outputPath,
    verifyOutput: true,
    isMutating: true,
    stream: true,
    timeoutMs: 180000,
  };
}

export function buildFfmpegImageSequenceInvocation(params: {
  patternPath: string;
  outputPath: string;
  fps?: number;
  crf?: number;
  overwrite?: boolean;
  cwd?: string;
  root?: string;
}): LocalToolInvocation {
  const fps = Math.max(1, Math.min(120, Math.round(params.fps || 24)));
  const args = [
    params.overwrite ? '-y' : '-n',
    '-framerate', String(fps),
    '-i', params.patternPath,
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-crf', String(Math.round(params.crf ?? 18)),
    params.outputPath,
  ];
  return {
    toolId: 'ffmpeg',
    action: 'encode_sequence',
    args,
    cwd: params.cwd,
    root: params.root,
    outputPath: params.outputPath,
    verifyOutput: true,
    isMutating: true,
    stream: true,
    timeoutMs: 300000,
  };
}

export function buildFfmpegExtractFramesInvocation(params: {
  inputPath: string;
  outputPattern: string;
  fps?: number;
  cwd?: string;
  root?: string;
}): LocalToolInvocation {
  const args = [
    '-i', params.inputPath,
    '-vf', `fps=${params.fps && params.fps > 0 ? params.fps : 1}`,
    params.outputPattern,
  ];
  return {
    toolId: 'ffmpeg',
    action: 'extract_frames',
    args,
    cwd: params.cwd,
    root: params.root,
    outputPath: params.outputPattern,
    verifyOutput: false,
    isMutating: true,
    stream: true,
    timeoutMs: 180000,
  };
}

export function buildFfmpegSubtitlesInvocation(params: {
  inputPath: string;
  subtitlePath: string;
  outputPath: string;
  mode: 'burn' | 'mux';
  overwrite?: boolean;
  cwd?: string;
  root?: string;
}): LocalToolInvocation {
  const args =
    params.mode === 'burn'
      ? [
          params.overwrite ? '-y' : '-n',
          '-i', params.inputPath,
          '-vf', `subtitles=${params.subtitlePath.replace(/\\/g, '/').replace(/:/g, '\\:')}`,
          '-c:a', 'copy',
          params.outputPath,
        ]
      : [
          params.overwrite ? '-y' : '-n',
          '-i', params.inputPath,
          '-i', params.subtitlePath,
          '-c', 'copy',
          '-c:s', 'mov_text',
          params.outputPath,
        ];
  return {
    toolId: 'ffmpeg',
    action: params.mode === 'burn' ? 'burn_subtitles' : 'mux_subtitles',
    args,
    cwd: params.cwd,
    root: params.root,
    outputPath: params.outputPath,
    verifyOutput: true,
    isMutating: true,
    stream: true,
    timeoutMs: 300000,
  };
}

export const ffmpegAdapter: LocalToolAdapter = {
  spec: {
    id: 'ffmpeg',
    name: 'FFmpeg',
    category: 'media',
    description: 'Video/audio encoding, conversion, image-sequence assembly, and subtitles.',
    minVersion: '4.0.0',
    defaultBinaryNames: ['ffmpeg'],
    versionArgs: ['-version'],
    supportsQuickTest: true,
  },
  buildQuickTestArgs: () => ['-version'],
  parseVersionOutput: (raw) => {
    const m = raw.match(/ffmpeg version\s+([a-zA-Z0-9._-]+)/i);
    return m ? m[1] : raw.split(/\r?\n/)[0]?.trim().slice(0, 48) || '';
  },
};

export const ffprobeAdapter: LocalToolAdapter = {
  spec: {
    id: 'ffprobe',
    name: 'FFprobe',
    category: 'media',
    description: 'Structured media stream, codec, duration, FPS, and resolution inspection.',
    minVersion: '4.0.0',
    defaultBinaryNames: ['ffprobe'],
    versionArgs: ['-version'],
    supportsQuickTest: true,
  },
  buildQuickTestArgs: () => ['-version'],
  parseVersionOutput: (raw) => {
    const m = raw.match(/ffprobe version\s+([a-zA-Z0-9._-]+)/i);
    return m ? m[1] : raw.split(/\r?\n/)[0]?.trim().slice(0, 48) || '';
  },
};
