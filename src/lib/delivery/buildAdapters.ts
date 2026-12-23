/**
 * Phase 17 — Universal Build & Packaging Adapters.
 *
 * Strictly honest capability reporting:
 * - Only exposes packaging targets whose real required tools are detected.
 * - Explicitly blocks iOS builds on Windows/Linux without macOS/Xcode.
 * - Prepares build stages compatible with the existing Pipeline Engine.
 */

import type { LocalToolRecord } from '../local/types.js';
import { computeSha256Hex } from './deliverableEngine.js';
import type {
  BuildAdapterDescriptor,
  BuildConfigRecord,
  BuildTargetKind,
  DeploymentEnvironmentKind,
} from './types.js';

export interface BuildRegistryContext {
  localTools: LocalToolRecord[];
  bridgeConnected: boolean;
  hostOs?: 'windows' | 'linux' | 'macos' | 'browser';
  workspacePackageJson?: string;
}

function hasVerifiedTool(ctx: BuildRegistryContext, pattern: RegExp): boolean {
  if (!ctx.bridgeConnected) return false;
  return ctx.localTools.some((t) => t.status === 'installed_verified' && pattern.test(`${t.id} ${t.name}`));
}

export function buildUnifiedBuildAdapterRegistry(ctx: BuildRegistryContext): BuildAdapterDescriptor[] {
  const hostOs = ctx.hostOs ?? 'browser';
  const hasNode = hasVerifiedTool(ctx, /\bnode\b/i);
  const hasNpm = hasVerifiedTool(ctx, /\bnpm\b/i);
  const hasPython = hasVerifiedTool(ctx, /\bpython\b/i);
  const hasBlender = hasVerifiedTool(ctx, /\bblender\b/i);
  const hasFfmpeg = hasVerifiedTool(ctx, /\bffmpeg\b/i);
  const hasFfprobe = hasVerifiedTool(ctx, /\bffprobe\b/i);
  const hasGradle = hasVerifiedTool(ctx, /\b(gradle|android|sdkmanager|java)\b/i);
  const hasExePackager = hasVerifiedTool(ctx, /\b(pyinstaller|electron|tauri|dotnet|cargo|nsis|inno)\b/i);
  const hasNext = Boolean(ctx.workspacePackageJson && /"next"\s*:/.test(ctx.workspacePackageJson));
  const isMac = hostOs === 'macos';
  const bridgeNote = ctx.bridgeConnected
    ? 'Required local tool not verified on connected device.'
    : 'Companion Bridge disconnected; connect Windows/local bridge to verify build tools.';

  return [
    {
      id: 'web_spa',
      name: 'React / Vite SPA Bundle',
      group: 'web',
      available: hasNode && hasNpm,
      status: hasNode && hasNpm ? 'available' : 'unavailable',
      requiredTools: ['node', 'npm'],
      outputFormats: ['html', 'js', 'css', 'zip'],
      supportedOs: ['windows', 'linux', 'macos'],
      unavailableReason: hasNode && hasNpm ? undefined : bridgeNote,
    },
    {
      id: 'web_nextjs',
      name: 'Next.js Application Build',
      group: 'web',
      available: hasNode && hasNpm && hasNext,
      status: hasNode && hasNpm && hasNext ? 'available' : 'unavailable',
      requiredTools: ['node', 'npm', 'next'],
      outputFormats: ['next-build', 'html'],
      supportedOs: ['windows', 'linux', 'macos'],
      unavailableReason: !hasNode || !hasNpm ? bridgeNote : 'No Next.js dependency detected in workspace package.json.',
    },
    {
      id: 'web_static',
      name: 'Static Website Package',
      group: 'web',
      available: true,
      status: 'available',
      requiredTools: [],
      outputFormats: ['html', 'css', 'js', 'zip'],
      supportedOs: ['windows', 'linux', 'macos', 'browser'],
    },
    {
      id: 'node_backend',
      name: 'Node.js Backend Service',
      group: 'web',
      available: hasNode && hasNpm,
      status: hasNode && hasNpm ? 'available' : 'unavailable',
      requiredTools: ['node', 'npm'],
      outputFormats: ['mjs', 'js', 'tar.gz'],
      supportedOs: ['windows', 'linux', 'macos'],
      unavailableReason: hasNode && hasNpm ? undefined : bridgeNote,
    },
    {
      id: 'android_apk',
      name: 'Android APK Package',
      group: 'mobile',
      available: hasGradle,
      status: hasGradle ? 'available' : 'unavailable',
      requiredTools: ['java', 'gradle', 'android-sdk'],
      outputFormats: ['apk'],
      supportedOs: ['windows', 'linux', 'macos'],
      unavailableReason: hasGradle ? undefined : 'Android SDK / Gradle toolchain not verified.',
    },
    {
      id: 'android_aab',
      name: 'Android App Bundle (AAB)',
      group: 'mobile',
      available: hasGradle,
      status: hasGradle ? 'available' : 'unavailable',
      requiredTools: ['java', 'gradle', 'android-sdk'],
      outputFormats: ['aab'],
      supportedOs: ['windows', 'linux', 'macos'],
      unavailableReason: hasGradle ? undefined : 'Android SDK / Gradle toolchain not verified.',
    },
    {
      id: 'ios_app',
      name: 'iOS IPA / Xcode Archive',
      group: 'mobile',
      available: false,
      status: 'unavailable',
      requiredTools: ['xcodebuild', 'macos'],
      outputFormats: ['ipa'],
      supportedOs: ['macos'],
      unavailableReason: isMac
        ? 'Xcode build toolchain is not configured.'
        : `Cannot build iOS applications on ${hostOs} without a macOS/Xcode build environment.`,
    },
    {
      id: 'windows_exe',
      name: 'Windows Executable (.exe)',
      group: 'desktop',
      available: hostOs === 'windows' && hasExePackager,
      status: hostOs === 'windows' && hasExePackager ? 'available' : 'unavailable',
      requiredTools: ['pyinstaller | electron | tauri | dotnet'],
      outputFormats: ['exe'],
      supportedOs: ['windows'],
      unavailableReason:
        hostOs !== 'windows'
          ? 'Windows executable packaging requires a Windows host or configured cross-compiler.'
          : 'No desktop packager (PyInstaller, Electron, Tauri, or .NET) verified.',
    },
    {
      id: 'desktop_installer',
      name: 'Desktop Installer Package',
      group: 'desktop',
      available: hasExePackager,
      status: hasExePackager ? 'available' : 'unavailable',
      requiredTools: ['nsis | inno | electron-builder | tauri'],
      outputFormats: ['msi', 'exe', 'dmg', 'appimage'],
      supportedOs: ['windows', 'linux', 'macos'],
      unavailableReason: hasExePackager ? undefined : 'Installer toolchain not configured.',
    },
    {
      id: 'video_export',
      name: 'Video Export Package',
      group: 'creative',
      available: hasFfmpeg && hasFfprobe,
      status: hasFfmpeg && hasFfprobe ? 'available' : 'unavailable',
      requiredTools: ['ffmpeg', 'ffprobe'],
      outputFormats: ['mp4', 'mov', 'mkv', 'webm'],
      supportedOs: ['windows', 'linux', 'macos'],
      pipelineTemplateHint: 'blender_ffmpeg_git',
      unavailableReason: hasFfmpeg && hasFfprobe ? undefined : bridgeNote,
    },
    {
      id: 'audio_export',
      name: 'Audio Master Export',
      group: 'creative',
      available: hasFfmpeg,
      status: hasFfmpeg ? 'available' : 'unavailable',
      requiredTools: ['ffmpeg'],
      outputFormats: ['wav', 'flac', 'mp3', 'aac'],
      supportedOs: ['windows', 'linux', 'macos'],
      unavailableReason: hasFfmpeg ? undefined : bridgeNote,
    },
    {
      id: 'subtitle_package',
      name: 'Subtitle Package (SRT / VTT)',
      group: 'creative',
      available: true,
      status: 'available',
      requiredTools: [],
      outputFormats: ['srt', 'vtt', 'ass'],
      supportedOs: ['windows', 'linux', 'macos', 'browser'],
    },
    {
      id: 'animation_sequence',
      name: 'Animation Sequence Render',
      group: 'creative',
      available: hasBlender,
      status: hasBlender ? 'available' : 'unavailable',
      requiredTools: ['blender'],
      outputFormats: ['png', 'exr', 'mp4'],
      supportedOs: ['windows', 'linux', 'macos'],
      pipelineTemplateHint: 'anime_shot_render',
      unavailableReason: hasBlender ? undefined : bridgeNote,
    },
    {
      id: 'blender_package',
      name: 'Portable Blender Project Package',
      group: 'creative',
      available: hasBlender,
      status: hasBlender ? 'available' : 'unavailable',
      requiredTools: ['blender'],
      outputFormats: ['blend', 'zip'],
      supportedOs: ['windows', 'linux', 'macos'],
      unavailableReason: hasBlender ? undefined : bridgeNote,
    },
    {
      id: 'design_export',
      name: 'Graphic Design Export Bundle',
      group: 'creative',
      available: true,
      status: 'available',
      requiredTools: [],
      outputFormats: ['png', 'svg', 'webp', 'pdf', 'zip'],
      supportedOs: ['windows', 'linux', 'macos', 'browser'],
    },
    {
      id: 'asset_3d',
      name: '3D Asset Export (GLTF / OBJ / FBX)',
      group: 'creative',
      available: hasBlender,
      status: hasBlender ? 'available' : 'unavailable',
      requiredTools: ['blender'],
      outputFormats: ['glb', 'gltf', 'fbx', 'obj'],
      supportedOs: ['windows', 'linux', 'macos'],
      unavailableReason: hasBlender ? undefined : bridgeNote,
    },
    {
      id: 'pdf_report',
      name: 'PDF Report Package',
      group: 'documentation',
      available: hasPython || hasNode,
      status: hasPython || hasNode ? 'available' : 'unavailable',
      requiredTools: ['python | node'],
      outputFormats: ['pdf'],
      supportedOs: ['windows', 'linux', 'macos'],
      unavailableReason: hasPython || hasNode ? undefined : 'Requires Python/Node PDF generator or browser print export.',
    },
    {
      id: 'markdown_docs',
      name: 'Markdown Documentation Bundle',
      group: 'documentation',
      available: true,
      status: 'available',
      requiredTools: [],
      outputFormats: ['md', 'zip'],
      supportedOs: ['windows', 'linux', 'macos', 'browser'],
    },
    {
      id: 'html_report',
      name: 'HTML Report Package',
      group: 'documentation',
      available: true,
      status: 'available',
      requiredTools: [],
      outputFormats: ['html'],
      supportedOs: ['windows', 'linux', 'macos', 'browser'],
    },
    {
      id: 'data_export',
      name: 'Structured Data Export (JSON / CSV)',
      group: 'documentation',
      available: true,
      status: 'available',
      requiredTools: [],
      outputFormats: ['json', 'csv'],
      supportedOs: ['windows', 'linux', 'macos', 'browser'],
    },
  ];
}

export function createBuildConfig(params: {
  projectId: string;
  name: string;
  target: BuildTargetKind;
  commandPreview: string;
  outputDir: string;
  expectedFormat: string;
  envName: DeploymentEnvironmentKind;
}): BuildConfigRecord {
  const now = Date.now();
  return {
    id: `bcfg_${now}_${Math.random().toString(36).slice(2, 7)}`,
    projectId: params.projectId,
    name: params.name.trim(),
    target: params.target,
    commandPreview: params.commandPreview.trim(),
    outputDir: params.outputDir.trim() || 'dist',
    expectedFormat: params.expectedFormat.trim().toLowerCase(),
    envName: params.envName,
    createdAt: now,
    updatedAt: now,
  };
}

export function inspectBuildOutputFormat(params: {
  filename: string;
  expectedFormats: string[];
  sizeBytes: number;
  sampleContent?: string | Uint8Array;
}): { ok: boolean; detectedFormat: string; checksumSha256?: string; detail: string } {
  const safe = params.filename.trim();
  if (!safe || safe.includes('..')) {
    return { ok: false, detectedFormat: 'unknown', detail: 'Invalid or unsafe output filename.' };
  }
  const extMatch = safe.match(/\.([a-z0-9]+)$/i);
  const detected = extMatch ? extMatch[1].toLowerCase() : 'unknown';
  if (params.sizeBytes <= 0) {
    return { ok: false, detectedFormat: detected, detail: 'Build output is empty (0 bytes).' };
  }
  const allowed = params.expectedFormats.map((f) => f.toLowerCase());
  if (allowed.length > 0 && !allowed.includes(detected)) {
    return {
      ok: false,
      detectedFormat: detected,
      detail: `Unexpected output format ".${detected}". Expected: ${allowed.join(', ')}.`,
    };
  }
  const checksumSha256 =
    params.sampleContent !== undefined ? computeSha256Hex(params.sampleContent) : undefined;
  return {
    ok: true,
    detectedFormat: detected,
    checksumSha256,
    detail: `Verified .${detected} output (${params.sizeBytes} bytes).`,
  };
}

export function planBuildStages(target: BuildTargetKind): string[] {
  switch (target) {
    case 'web_spa':
    case 'web_nextjs':
    case 'node_backend':
      return ['validate_dependencies', 'typecheck', 'build_bundle', 'inspect_output', 'quality_checks'];
    case 'android_apk':
    case 'android_aab':
      return ['validate_sdk', 'gradle_assemble', 'inspect_archive', 'checksum_artifact'];
    case 'windows_exe':
    case 'desktop_installer':
      return ['validate_packager', 'compile_package', 'inspect_binary', 'checksum_artifact'];
    case 'video_export':
    case 'animation_sequence':
    case 'blender_package':
      return ['inspect_assets', 'render_or_encode', 'ffprobe_verify', 'register_deliverable'];
    case 'audio_export':
      return ['validate_tracks', 'encode_master', 'ffprobe_verify', 'register_deliverable'];
    default:
      return ['prepare_inputs', 'package_output', 'inspect_output', 'register_deliverable'];
  }
}
