/**
 * Phase 10 — Unified Local Execution & Toolchain Engine types.
 *
 * Strictly separates:
 *  - Device-local data (executable paths, venv paths, Bridge URL/token,
 *    hardware capabilities, trusted local workspaces) -> NEVER synced to Firestore.
 *  - Account-portable tool preferences (preferred Blender render fallback,
 *    default FFmpeg preset name, preferred Python version hint) -> safe for sync.
 */

import type { ExecutionOrigin, PermissionMode } from '../../shared/types.js';

export type LocalToolStatus =
  | 'installed_verified'
  | 'installed_unverified'
  | 'not_installed'
  | 'unavailable'
  | 'permission_denied'
  | 'version_incompatible'
  | 'bridge_disconnected';

export type LocalToolCategory = 'creative' | 'media' | 'runtime' | 'vcs' | 'shell' | 'ai' | 'custom';

export type LocalPermissionProfile = 'restricted' | 'confirm_prompt' | 'trusted_workspace';

export type LocalToolSource =
  | 'override'
  | 'project-venv'
  | 'project-local'
  | 'known-dir'
  | 'winget'
  | 'scoop'
  | 'choco'
  | 'path'
  | 'missing';

export interface BlenderCapabilities {
  cpuAvailable: boolean;
  cudaDetected: boolean;
  optixDetected: boolean;
  devices: string[];
  defaultEngine?: string;
  note?: string;
}

export interface PythonVenvInfo {
  name: string;
  path: string;
  executablePath: string;
  active: boolean;
}

export interface LocalToolRecord {
  id: string;
  name: string;
  category: LocalToolCategory;
  description: string;
  installed: boolean;
  verified: boolean;
  status: LocalToolStatus;
  executablePath?: string;
  version?: string;
  rawVersionLine?: string;
  minVersion?: string;
  source: LocalToolSource;
  lastCheckedAt?: number;
  error?: string;
  capabilities?: BlenderCapabilities | Record<string, unknown>;
}

export interface LocalDeviceState {
  deviceId: string;
  deviceName?: string;
  bridgeConnected: boolean;
  bridgeVersion?: string;
  os?: string;
  arch?: string;
  cwd?: string;
  nodeVersion?: string;
  uptimeSec?: number;
  approvedRoots: string[];
  capabilities: string[];
  activeProcessCount: number;
  lastHeartbeatAt?: number;
  lastDiscoveryAt?: number;
  lastError?: string;
}

export interface LocalProcessInfo {
  processId: string;
  pid: number;
  toolId: string;
  command: string;
  cwd: string;
  startedAt: number;
}

export interface LocalExecutionRecord {
  id: string;
  processId: string;
  toolId: string;
  action: string;
  origin: ExecutionOrigin;
  commandPreview: string;
  cwd: string;
  status: 'running' | 'ok' | 'error' | 'blocked' | 'cancelled' | 'timeout' | 'needs_confirmation';
  exitCode?: number;
  pid?: number;
  stdoutPreview?: string;
  stderrPreview?: string;
  error?: string;
  outputPath?: string;
  outputVerified?: boolean;
  startedAt: number;
  completedAt?: number;
  durationMs?: number;
  permissionProfile: LocalPermissionProfile;
}

export interface DeviceToolConfig {
  deviceId: string;
  overrides: Record<string, string>;
  preferredPythonVenv?: string;
  defaultCwd?: string;
  trustedWorkspaces: string[];
  permissionProfile: LocalPermissionProfile;
  blenderFallbackToCpu: boolean;
  updatedAt: number;
}

export interface AccountToolPreferences {
  preferredBlenderEngine?: 'CYCLES' | 'BLENDER_EEVEE_NEXT' | 'BLENDER_EEVEE' | 'AUTO';
  preferredFfmpegPreset?: 'balanced' | 'high_quality' | 'fast_preview' | 'audio_only';
  preferredPythonMinor?: string;
  defaultTimeoutSec?: number;
}

export interface LocalToolInvocation {
  toolId: string;
  action: string;
  executablePath?: string;
  args: string[];
  cwd?: string;
  root?: string;
  env?: Record<string, string>;
  stdin?: string;
  timeoutMs?: number;
  stream?: boolean;
  outputPath?: string;
  verifyOutput?: boolean;
  /** Explicit flag indicating user confirmed a protected action (e.g. LTON overwrite or git push). */
  explicitlyConfirmed?: boolean;
  /** Indicates whether the action originates from an untrusted extension/plugin/MCP server. */
  fromUntrustedExtension?: boolean;
  /** Indicates whether the tool action modifies files, runs shell scripts, or performs destructive/network ops. */
  isMutating?: boolean;
  isDestructive?: boolean;
  isNetwork?: boolean;
  isProductionProtectedPath?: boolean;
}

export interface LocalPermissionDecision {
  allowed: boolean;
  decision: 'allow' | 'ask' | 'deny';
  reason: string;
  profile: LocalPermissionProfile;
  permissionMode: PermissionMode;
  workspaceTrusted: boolean;
}

export interface LocalToolAdapterSpec {
  id: string;
  name: string;
  category: LocalToolCategory;
  description: string;
  minVersion?: string;
  defaultBinaryNames: string[];
  versionArgs: string[];
  supportsQuickTest: boolean;
}

export interface LocalToolAdapter {
  spec: LocalToolAdapterSpec;
  buildQuickTestArgs?: (record?: LocalToolRecord) => string[];
  parseVersionOutput?: (raw: string) => string;
  checkCompatibility?: (version: string) => { compatible: boolean; reason?: string };
}

export interface BridgeHeartbeatResult {
  ok: boolean;
  bridgeVersion?: string;
  deviceName?: string;
  os?: string;
  arch?: string;
  uptimeSec?: number;
  activeProcessCount?: number;
  approvedRootsCount?: number;
  timestamp?: number;
  error?: string;
}

export interface BridgeDiscoveredToolRaw {
  id: string;
  name: string;
  installed: boolean;
  verified: boolean;
  status: LocalToolStatus;
  executablePath?: string;
  source: LocalToolSource;
  version?: string;
  rawVersionLine?: string;
  error?: string;
  capabilities?: BlenderCapabilities | Record<string, unknown>;
}

export interface BridgeDiscoveryResult {
  ok: boolean;
  bridgeVersion?: string;
  deviceName?: string;
  os?: string;
  arch?: string;
  root?: string;
  tools: BridgeDiscoveredToolRaw[];
  pythonVenvs: PythonVenvInfo[];
  checkedAt?: number;
  error?: string;
}

export interface BridgeExecResult {
  ok: boolean;
  processId: string;
  pid?: number;
  toolId: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
  error?: string;
}

export interface BridgeOutputVerifyResult {
  ok: boolean;
  exists: boolean;
  isFile: boolean;
  size: number;
  mtimeMs?: number;
  path?: string;
  error?: string;
}

export interface FfprobeMediaInfo {
  durationSec?: number;
  formatName?: string;
  sizeBytes?: number;
  bitRate?: number;
  video?: {
    codec: string;
    width: number;
    height: number;
    fps?: number;
    pixFmt?: string;
  };
  audio?: {
    codec: string;
    channels?: number;
    sampleRate?: number;
  };
  streamCount: number;
}

export interface FfmpegProgressInfo {
  frame?: number;
  fps?: number;
  timeSec?: number;
  timeLabel?: string;
  speed?: string;
  bitrate?: string;
  size?: string;
}
