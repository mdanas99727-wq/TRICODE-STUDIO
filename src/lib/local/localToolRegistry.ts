/**
 * Phase 10 — Authoritative Local Tool Registry & Device-Isolated Persistence.
 *
 * Guarantees:
 *   - Honest status reporting (never fabricates installed/verified status).
 *   - Device-local config stored strictly under `tricode_local_toolchain_v1:<deviceId>`
 *     so Device A's Windows paths never leak onto Device B.
 *   - Cloud-sync sanitizer strips ALL executable paths, venv paths, Bridge tokens,
 *     trusted local workspaces, and hardware probe results.
 */

import type { LocalBinaryStatus } from '../extensions/dependencyResolver.js';
import { getOrCreateDeviceIdentity } from '../sync/deviceIdentity.js';
import type {
  AccountToolPreferences,
  BridgeDiscoveredToolRaw,
  DeviceToolConfig,
  LocalToolAdapterSpec,
  LocalToolRecord,
  LocalToolStatus,
} from './types.js';

export const LOCAL_TOOLCHAIN_STORAGE_PREFIX = 'tricode_local_toolchain_v1';

export const BUILTIN_TOOL_SPECS: LocalToolAdapterSpec[] = [
  {
    id: 'blender',
    name: 'Blender',
    category: 'creative',
    description: '3D scene creation, background Python automation, and rendering.',
    minVersion: '3.0.0',
    defaultBinaryNames: ['blender'],
    versionArgs: ['--version'],
    supportsQuickTest: true,
  },
  {
    id: 'ffmpeg',
    name: 'FFmpeg',
    category: 'media',
    description: 'Video/audio encoding, conversion, image-sequence assembly, and subtitles.',
    minVersion: '4.0.0',
    defaultBinaryNames: ['ffmpeg'],
    versionArgs: ['-version'],
    supportsQuickTest: true,
  },
  {
    id: 'ffprobe',
    name: 'FFprobe',
    category: 'media',
    description: 'Structured media stream, codec, duration, FPS, and resolution inspection.',
    minVersion: '4.0.0',
    defaultBinaryNames: ['ffprobe'],
    versionArgs: ['-version'],
    supportsQuickTest: true,
  },
  {
    id: 'python',
    name: 'Python',
    category: 'runtime',
    description: 'Local Python interpreter, virtual environments (.venv/venv), and pip tooling.',
    minVersion: '3.8.0',
    defaultBinaryNames: ['python', 'python3', 'py'],
    versionArgs: ['--version'],
    supportsQuickTest: true,
  },
  {
    id: 'node',
    name: 'Node.js',
    category: 'runtime',
    description: 'JavaScript/TypeScript runtime for local scripts, tooling, and builds.',
    minVersion: '18.0.0',
    defaultBinaryNames: ['node'],
    versionArgs: ['--version'],
    supportsQuickTest: true,
  },
  {
    id: 'npm',
    name: 'npm',
    category: 'runtime',
    description: 'Node package script runner (build, test, lint).',
    minVersion: '8.0.0',
    defaultBinaryNames: ['npm'],
    versionArgs: ['--version'],
    supportsQuickTest: true,
  },
  {
    id: 'git',
    name: 'Git',
    category: 'vcs',
    description: 'Repository detection, status, diff, log, and permission-gated VCS operations.',
    minVersion: '2.20.0',
    defaultBinaryNames: ['git'],
    versionArgs: ['--version'],
    supportsQuickTest: true,
  },
  {
    id: 'powershell',
    name: 'PowerShell',
    category: 'shell',
    description: 'Windows shell runtime (pwsh / powershell.exe).',
    minVersion: '5.1.0',
    defaultBinaryNames: ['pwsh', 'powershell.exe'],
    versionArgs: ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'],
    supportsQuickTest: true,
  },
  {
    id: 'imagemagick',
    name: 'ImageMagick',
    category: 'media',
    description: 'Batch image conversion, resizing, compositing, and sprite sheets.',
    defaultBinaryNames: ['magick', 'convert'],
    versionArgs: ['-version'],
    supportsQuickTest: false,
  },
  {
    id: 'yt-dlp',
    name: 'yt-dlp',
    category: 'media',
    description: 'Local media reference downloader (explicitly confirmed network ops).',
    defaultBinaryNames: ['yt-dlp'],
    versionArgs: ['--version'],
    supportsQuickTest: false,
  },
  {
    id: 'whisper',
    name: 'Whisper',
    category: 'ai',
    description: 'Local speech-to-text transcription CLI.',
    defaultBinaryNames: ['whisper'],
    versionArgs: ['--help'],
    supportsQuickTest: false,
  },
  {
    id: 'claude',
    name: 'Claude CLI',
    category: 'ai',
    description: 'Official local Claude Code CLI binary.',
    defaultBinaryNames: ['claude'],
    versionArgs: ['--version'],
    supportsQuickTest: true,
  },
];

export function compareSemver(a: string | undefined, b: string | undefined): number {
  if (!a || !b) return 0;
  const parse = (v: string) =>
    (v.match(/[0-9]+/g) || []).slice(0, 3).map((n) => Number(n));
  const pa = parse(a);
  const pb = parse(b);
  if (pa.length === 0 || pb.length === 0) return 0;
  for (let i = 0; i < 3; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export function isVersionCompatible(detected: string | undefined, minVersion: string | undefined): boolean {
  if (!minVersion || !detected) return true;
  const parsed = detected.match(/[0-9]+\.[0-9]+(?:\.[0-9]+)?/);
  if (!parsed) return true; // Non-semver string (e.g., git build label) stays verified
  return compareSemver(parsed[0], minVersion) >= 0;
}

export function buildDisconnectedToolRegistry(specs: LocalToolAdapterSpec[] = BUILTIN_TOOL_SPECS): LocalToolRecord[] {
  return specs.map((spec) => ({
    id: spec.id,
    name: spec.name,
    category: spec.category,
    description: spec.description,
    installed: false,
    verified: false,
    status: 'bridge_disconnected',
    minVersion: spec.minVersion,
    source: 'missing',
  }));
}

export function mergeDiscoveryIntoRegistry(
  discovered: BridgeDiscoveredToolRaw[],
  specs: LocalToolAdapterSpec[] = BUILTIN_TOOL_SPECS,
  checkedAt = Date.now()
): LocalToolRecord[] {
  const byId = new Map<string, BridgeDiscoveredToolRaw>();
  for (const item of discovered) {
    byId.set(item.id.toLowerCase(), item);
  }
  const seen = new Set<string>();
  const out: LocalToolRecord[] = [];

  for (const spec of specs) {
    seen.add(spec.id);
    const raw = byId.get(spec.id);
    if (!raw) {
      out.push({
        id: spec.id,
        name: spec.name,
        category: spec.category,
        description: spec.description,
        installed: false,
        verified: false,
        status: 'unavailable',
        minVersion: spec.minVersion,
        source: 'missing',
        lastCheckedAt: checkedAt,
        error: 'Not reported by Companion Bridge discovery.',
      });
      continue;
    }

    let status: LocalToolStatus = raw.status;
    let error = raw.error;
    if (status === 'installed_verified' && spec.minVersion && raw.version && !isVersionCompatible(raw.version, spec.minVersion)) {
      status = 'version_incompatible';
      error = `Detected version ${raw.version} is below minimum required ${spec.minVersion}.`;
    }

    out.push({
      id: spec.id,
      name: spec.name,
      category: spec.category,
      description: spec.description,
      installed: Boolean(raw.installed),
      verified: status === 'installed_verified',
      status,
      executablePath: raw.executablePath,
      version: raw.version,
      rawVersionLine: raw.rawVersionLine,
      minVersion: spec.minVersion,
      source: raw.source || 'missing',
      lastCheckedAt: checkedAt,
      error,
      capabilities: raw.capabilities,
    });
  }

  // Keep any extra custom/extension tools discovered by the Bridge
  for (const [id, raw] of byId) {
    if (seen.has(id)) continue;
    out.push({
      id,
      name: raw.name || id,
      category: 'custom',
      description: 'Custom discovered local tool.',
      installed: Boolean(raw.installed),
      verified: Boolean(raw.verified),
      status: raw.status,
      executablePath: raw.executablePath,
      version: raw.version,
      rawVersionLine: raw.rawVersionLine,
      source: raw.source || 'path',
      lastCheckedAt: checkedAt,
      error: raw.error,
      capabilities: raw.capabilities,
    });
  }

  return out;
}

export function localToolsToBinaryStatuses(tools: LocalToolRecord[]): Record<string, LocalBinaryStatus> {
  const out: Record<string, LocalBinaryStatus> = {};
  for (const t of tools) {
    out[t.id] = {
      available: t.installed && (t.status === 'installed_verified' || t.status === 'installed_unverified'),
      version: t.version,
      detail: t.error || (t.status === 'bridge_disconnected' ? 'Companion Bridge disconnected' : t.status),
    };
  }
  return out;
}

export function createDefaultDeviceToolConfig(deviceId?: string): DeviceToolConfig {
  const id = deviceId || getOrCreateDeviceIdentity().id;
  return {
    deviceId: id,
    overrides: {},
    preferredPythonVenv: undefined,
    defaultCwd: undefined,
    trustedWorkspaces: [],
    permissionProfile: 'confirm_prompt',
    blenderFallbackToCpu: true,
    updatedAt: Date.now(),
  };
}

function getStorageKey(deviceId: string): string {
  return `${LOCAL_TOOLCHAIN_STORAGE_PREFIX}:${deviceId}`;
}

export function loadDeviceToolConfig(deviceId?: string): DeviceToolConfig {
  const id = deviceId || getOrCreateDeviceIdentity().id;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(getStorageKey(id));
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<DeviceToolConfig>;
        if (parsed.deviceId === id) {
          return {
            deviceId: id,
            overrides: parsed.overrides && typeof parsed.overrides === 'object' ? parsed.overrides : {},
            preferredPythonVenv: typeof parsed.preferredPythonVenv === 'string' ? parsed.preferredPythonVenv : undefined,
            defaultCwd: typeof parsed.defaultCwd === 'string' ? parsed.defaultCwd : undefined,
            trustedWorkspaces: Array.isArray(parsed.trustedWorkspaces)
              ? parsed.trustedWorkspaces.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              : [],
            permissionProfile:
              parsed.permissionProfile === 'restricted' ||
              parsed.permissionProfile === 'confirm_prompt' ||
              parsed.permissionProfile === 'trusted_workspace'
                ? parsed.permissionProfile
                : 'confirm_prompt',
            blenderFallbackToCpu: parsed.blenderFallbackToCpu !== false,
            updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
          };
        }
      }
    }
  } catch {
    // Fall back to safe defaults
  }
  return createDefaultDeviceToolConfig(id);
}

export function saveDeviceToolConfig(config: DeviceToolConfig): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const next: DeviceToolConfig = {
        ...config,
        updatedAt: Date.now(),
      };
      window.localStorage.setItem(getStorageKey(config.deviceId), JSON.stringify(next));
    }
  } catch {
    // Ignore quota/private-mode errors
  }
}

/**
 * Strips ALL device-local data (paths, venvs, Bridge credentials, trusted workspaces,
 * executable overrides, hardware capabilities) before any optional cloud preference sync.
 */
export function sanitizeToolPreferencesForCloudSync(
  input: Partial<AccountToolPreferences> & Record<string, unknown>
): AccountToolPreferences {
  const allowedEngines = new Set(['CYCLES', 'BLENDER_EEVEE_NEXT', 'BLENDER_EEVEE', 'AUTO']);
  const allowedPresets = new Set(['balanced', 'high_quality', 'fast_preview', 'audio_only']);
  const out: AccountToolPreferences = {};
  if (typeof input.preferredBlenderEngine === 'string' && allowedEngines.has(input.preferredBlenderEngine)) {
    out.preferredBlenderEngine = input.preferredBlenderEngine as AccountToolPreferences['preferredBlenderEngine'];
  }
  if (typeof input.preferredFfmpegPreset === 'string' && allowedPresets.has(input.preferredFfmpegPreset)) {
    out.preferredFfmpegPreset = input.preferredFfmpegPreset as AccountToolPreferences['preferredFfmpegPreset'];
  }
  if (typeof input.preferredPythonMinor === 'string' && /^3\.\d{1,2}$/.test(input.preferredPythonMinor)) {
    out.preferredPythonMinor = input.preferredPythonMinor;
  }
  if (typeof input.defaultTimeoutSec === 'number' && Number.isFinite(input.defaultTimeoutSec)) {
    out.defaultTimeoutSec = Math.min(Math.max(Math.round(input.defaultTimeoutSec), 5), 600);
  }
  return out;
}

export function getLocalToolStatusLabel(status: LocalToolStatus): string {
  switch (status) {
    case 'installed_verified':
      return 'Verified';
    case 'installed_unverified':
      return 'Unverified';
    case 'not_installed':
      return 'Not installed';
    case 'unavailable':
      return 'Unavailable';
    case 'permission_denied':
      return 'Permission denied';
    case 'version_incompatible':
      return 'Incompatible version';
    case 'bridge_disconnected':
      return 'Bridge offline';
  }
}
