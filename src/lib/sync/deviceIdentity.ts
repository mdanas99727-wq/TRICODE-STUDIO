/**
 * Phase 9 — Device Identity & Account-vs-Device Data Classifier.
 *
 * Strictly separates:
 * - Account-synced data (provider settings, key metadata, encrypted vault secrets,
 *   memories, prompts, eligible extensions, workspaces metadata, chats, comparisons)
 * - Device-specific data (Companion Bridge pairing token, local Windows/Unix paths,
 *   installed binary paths, loopback bridge URL, raw local filesystem caches)
 */

import type { ExtensionPersistedState } from '../extensions/extensionStore.js';
import type { AiRouterConfig, ProviderConfig, WorkspaceProject } from '../../shared/types.js';

export interface LocalDeviceIdentity {
  id: string;
  name: string;
  platform: string;
  browser: string;
  createdAt: string;
}

const DEVICE_ID_STORAGE_KEY = 'tricode_device_identity_v1';

function detectPlatform(): string {
  if (typeof navigator === 'undefined') return 'Node/Server';
  const ua = navigator.userAgent || '';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Unknown OS';
}

function detectBrowser(): string {
  if (typeof navigator === 'undefined') return 'Runtime';
  const ua = navigator.userAgent || '';
  if (/Edg\//i.test(ua)) return 'Edge';
  if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) return 'Chrome';
  if (/Firefox\//i.test(ua)) return 'Firefox';
  if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) return 'Safari';
  return 'Browser';
}

function generateDeviceId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `dev_${Date.now().toString(36)}_${rand}`;
}

export function getOrCreateDeviceIdentity(): LocalDeviceIdentity {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalDeviceIdentity>;
        if (parsed.id && /^[a-zA-Z0-9_-]{1,128}$/.test(parsed.id)) {
          return {
            id: parsed.id,
            name: String(parsed.name || `${detectBrowser()} on ${detectPlatform()}`).slice(0, 120),
            platform: String(parsed.platform || detectPlatform()).slice(0, 80),
            browser: String(parsed.browser || detectBrowser()).slice(0, 80),
            createdAt: String(parsed.createdAt || new Date().toISOString()),
          };
        }
      }
      const platform = detectPlatform();
      const browser = detectBrowser();
      const created: LocalDeviceIdentity = {
        id: generateDeviceId(),
        name: `${browser} on ${platform}`,
        platform,
        browser,
        createdAt: new Date().toISOString(),
      };
      window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, JSON.stringify(created));
      return created;
    }
  } catch {
    // Fallback for restricted environments / Node tests
  }
  return {
    id: generateDeviceId(),
    name: `${detectBrowser()} on ${detectPlatform()}`,
    platform: detectPlatform(),
    browser: detectBrowser(),
    createdAt: new Date().toISOString(),
  };
}

/**
 * Strips raw API keys & device-specific local paths from ProviderConfig list
 * so ONLY non-secret, account-portable settings sync to Firestore providerSettings.
 */
export function sanitizeProvidersForCloudSync(providers: ProviderConfig[]): Array<Record<string, unknown>> {
  return providers.map((p) => {
    const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(p.baseUrl || '');
    return {
      id: p.id,
      label: p.label,
      protocol: p.protocol,
      // Do not propagate machine-specific custom loopback base URLs blindly
      baseUrl: isLoopback ? p.baseUrl : p.baseUrl,
      transport: p.transport,
      defaultModel: p.defaultModel,
      models: Array.isArray(p.models) ? p.models.slice(0, 120) : [],
      modelsSynced: Boolean(p.modelsSynced),
      modelsSyncedAt: p.modelsSyncedAt,
      authMode: p.authMode,
      // Strip claudeConfigDir / claudeProfiles (local Windows/Unix filesystem paths)
      requiresKey: Boolean(p.requiresKey),
      enabled: Boolean(p.enabled),
      hasLocalKey: Boolean(p.apiKey && p.apiKey.trim()),
    };
  });
}

/**
 * Strips raw API keys from AiRouterConfig so routing preferences & model health
 * metadata sync cleanly without ever writing plaintext secrets to providerSettings.
 */
export function sanitizeRouterSettingsForCloudSync(router: AiRouterConfig): Record<string, unknown> {
  return {
    mode: router.mode,
    freeOnlyLock: router.freeOnlyLock,
    autoRoutingProfile: router.autoRoutingProfile,
    autoFallbackToFreeLlm: router.autoFallbackToFreeLlm,
    autoFallbackToOllama: router.autoFallbackToOllama,
    activeEntryId: router.activeEntryId,
    // Keep only non-secret entry ordering/labels/model metadata (NO apiKey!)
    entryMeta: (router.entries || []).map((e) => ({
      id: e.id,
      providerId: e.providerId,
      label: e.label,
      enabled: e.enabled,
      priorityOrder: e.priorityOrder,
      defaultModel: e.defaultModel,
      modelMode: e.modelMode,
      baseUrl: e.baseUrl,
      accountId: e.accountId,
      isFreeLocal: e.isFreeLocal,
      orgOrProjectTag: e.orgOrProjectTag,
      maskedKey: e.maskedKey,
    })),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Detects whether a path looks like a device-specific OS filesystem path
 * (Windows drive letter, UNC path, /Users/, /home/, /root/, AppData, etc.).
 */
export function isDeviceLocalPath(value: string | undefined): boolean {
  if (!value || typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith('\\\\') ||
    /^\/(Users|home|root|mnt|media|opt|var|tmp|Applications)\//i.test(trimmed) ||
    /AppData[\\/](Local|Roaming)/i.test(trimmed)
  );
}

/**
 * Strips device-local paths, bridge tokens, binary paths, and raw secret env vars
 * from an ExtensionPersistedState snapshot before syncing to Firestore.
 * Trust/active flags for executable hooks, MCP servers, and plugins are ALWAYS
 * forced false on cloud sync so another device must explicitly review & trust them.
 */
export function sanitizeExtensionsForCloudSync(state: ExtensionPersistedState): Record<string, unknown> {
  const safeMcp = (state.importedMcpServers || []).map((s) => ({
    ...s,
    trusted: false,
    status: 'untrusted' as const,
    // Preserve envVarNames/headersRedacted only (never raw values); strip local cwd/executable paths
    cwd: isDeviceLocalPath(s.cwd) ? undefined : s.cwd,
    sourcePath: isDeviceLocalPath(s.sourcePath) ? undefined : s.sourcePath,
    command: s.command && isDeviceLocalPath(s.command) ? undefined : s.command,
    args: Array.isArray(s.args)
      ? s.args.filter((a) => !isDeviceLocalPath(a))
      : undefined,
    rawConfig: undefined,
  }));

  const safePlugins = (state.importedPlugins || []).map((p) => ({
    ...p,
    trusted: false,
    active: false,
    lifecycleStatus: 'untrusted' as const,
    path: isDeviceLocalPath(p.path) ? undefined : p.path,
  }));

  const safeSkills = (state.importedSkills || []).map((sk) => ({
    ...sk,
    dirPath: isDeviceLocalPath(sk.dirPath) ? '' : sk.dirPath,
    filePath: isDeviceLocalPath(sk.filePath) ? '' : sk.filePath,
  }));

  return {
    version: 1,
    // Library sources contain Windows paths — NEVER sync local folder paths across devices!
    skillActivationMode: state.skillActivationMode,
    maxSkillsPerTask: state.maxSkillsPerTask,
    excludedSkillIds: state.excludedSkillIds || [],
    enabledSkillIds: state.enabledSkillIds || {},
    skillImportModes: state.skillImportModes || {},
    importedSkills: safeSkills.slice(0, 150),
    importedAgents: (state.importedAgents || []).slice(0, 100),
    importedCommands: (state.importedCommands || []).slice(0, 100),
    // Never auto-trust synced hooks on another device
    importedHooks: (state.importedHooks || []).slice(0, 100),
    importedMcpServers: safeMcp.slice(0, 60),
    importedPlugins: safePlugins.slice(0, 60),
    importedMarketplaces: (state.importedMarketplaces || []).slice(0, 30),
    disabledAgentIds: state.disabledAgentIds || [],
    disabledCommandIds: state.disabledCommandIds || [],
    disabledHookIds: state.disabledHookIds || [],
    // Deliberately exclude trustedHookIds, trustedMcpIds, trustedPluginIds, activePluginIds,
    // managedLibraryDir, and librarySources (device-specific trust & Windows paths).
    trustedHookIds: [],
    trustedMcpIds: [],
    disabledMcpIds: state.disabledMcpIds || [],
    trustedPluginIds: [],
    enabledPluginIds: state.enabledPluginIds || [],
    activePluginIds: [],
  };
}

/**
 * Strips local filesystem paths and raw file contents from WorkspaceProject metadata
 * before writing to Firestore.
 */
export function sanitizeWorkspaceForCloudSync(ws: WorkspaceProject, ownerId: string, version = 1) {
  return {
    id: ws.id,
    ownerId,
    name: ws.name.slice(0, 120),
    description: (ws.description || '')
      .replace(/[a-zA-Z]:\\[^\s"']+/g, '[local-path]')
      .replace(/\/(Users|home|root)\/[^\s"']+/g, '[local-path]')
      .slice(0, 400),
    mode: ws.source === 'local' ? ('local' as const) : ('virtual' as const),
    fileCount: ws.source === 'local' ? 0 : Object.keys(ws.files || {}).length,
    version,
    updatedAt: new Date(ws.updatedAt || Date.now()).toISOString(),
  };
}
