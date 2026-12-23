/**
 * Phase 9 — Pure, deterministic conflict resolution & union-merge engine.
 *
 * Key guarantees:
 * - Concurrent additions to API key pools NEVER silently delete each other (union merge).
 * - Divergent edits to single records report explicit SyncConflict entries rather than
 *   silently discarding user data.
 * - Merged extensions NEVER auto-grant trust on another device.
 */

import type {
  AiRouterConfig,
  GeminiKeyEntry,
  GeminiKeyPoolConfig,
  MemoryEntry,
  PromptTemplate,
  RouterKeyEntry,
} from '../../shared/types.js';
import type { ExtensionPersistedState } from '../extensions/extensionStore.js';
import { sanitizeExtensionsForCloudSync } from './deviceIdentity.js';
import type { BrainProfileManifest, BrainSyncPayload } from '../brain/types.js';
import { validateBrainProfileManifest } from '../brain/profileRegistry.js';

export interface SyncConflictRecord {
  id: string;
  category: 'settings' | 'keyPools' | 'memories' | 'prompts' | 'extensions' | 'chats' | 'brain';
  recordId: string;
  label: string;
  reason: string;
  localUpdatedAt: number;
  remoteUpdatedAt: number;
  resolution: 'merged' | 'remote_kept' | 'local_kept' | 'needs_review';
  createdAt: number;
}

export interface MergeResult<T> {
  merged: T;
  conflicts: SyncConflictRecord[];
  addedFromRemote: number;
  addedFromLocal: number;
}

/**
 * Union-merge two GeminiKeyPoolConfig objects by key ID (and deduplicate by non-empty apiKey).
 * Preserves additions from BOTH devices; never silently deletes keys on conflict.
 */
export function mergeGeminiPoolsUnion(
  local: GeminiKeyPoolConfig,
  remote: GeminiKeyPoolConfig
): MergeResult<GeminiKeyPoolConfig> {
  const byId = new Map<string, GeminiKeyEntry>();
  const seenApiKeys = new Set<string>();
  const conflicts: SyncConflictRecord[] = [];
  let addedFromRemote = 0;
  let addedFromLocal = 0;

  for (const entry of remote.keys || []) {
    byId.set(entry.id, { ...entry });
    if (entry.apiKey?.trim()) seenApiKeys.add(entry.apiKey.trim());
  }

  for (const entry of local.keys || []) {
    const existing = byId.get(entry.id);
    if (!existing) {
      // Avoid duplicating identical raw key under a different random ID
      if (entry.apiKey?.trim() && seenApiKeys.has(entry.apiKey.trim())) {
        continue;
      }
      byId.set(entry.id, { ...entry });
      if (entry.apiKey?.trim()) seenApiKeys.add(entry.apiKey.trim());
      addedFromLocal += 1;
      continue;
    }

    const remoteTs = existing.lastUsedAt || 0;
    const localTs = entry.lastUsedAt || 0;
    if (
      existing.label !== entry.label ||
      existing.enabled !== entry.enabled ||
      existing.priorityOrder !== entry.priorityOrder
    ) {
      conflicts.push({
        id: `conf_gem_${entry.id}_${Date.now()}`,
        category: 'keyPools',
        recordId: entry.id,
        label: entry.label || existing.label || 'Gemini Key',
        reason: 'Key metadata changed on both devices — kept newer edit without deleting either key.',
        localUpdatedAt: localTs,
        remoteUpdatedAt: remoteTs,
        resolution: 'merged',
        createdAt: Date.now(),
      });
    }
    byId.set(entry.id, localTs > remoteTs ? { ...existing, ...entry } : { ...entry, ...existing });
  }

  const localIds = new Set((local.keys || []).map((k) => k.id));
  addedFromRemote = (remote.keys || []).filter((k) => !localIds.has(k.id)).length;

  const mergedKeys = Array.from(byId.values()).sort(
    (a, b) => (a.priorityOrder ?? 0) - (b.priorityOrder ?? 0)
  );

  return {
    merged: {
      ...remote,
      ...local,
      keys: mergedKeys,
      activeKeyId:
        mergedKeys.find((k) => k.id === local.activeKeyId && k.enabled)?.id ||
        mergedKeys.find((k) => k.id === remote.activeKeyId && k.enabled)?.id ||
        mergedKeys.find((k) => k.enabled)?.id,
    },
    conflicts,
    addedFromRemote,
    addedFromLocal,
  };
}

/**
 * Union-merge two AiRouterConfig objects so concurrent additions of FreeLLMAPI,
 * Gemini, OpenRouter, Groq, etc. keys across devices NEVER overwrite each other.
 */
export function mergeAiRoutersUnion(
  local: AiRouterConfig,
  remote: AiRouterConfig
): MergeResult<AiRouterConfig> {
  const byId = new Map<string, RouterKeyEntry>();
  const fingerprintSet = new Set<string>();
  const conflicts: SyncConflictRecord[] = [];
  let addedFromLocal = 0;

  const keyFp = (e: RouterKeyEntry) =>
    e.apiKey?.trim() ? `${e.providerId}::${e.apiKey.trim()}` : '';

  for (const r of remote.entries || []) {
    byId.set(r.id, { ...r });
    const fp = keyFp(r);
    if (fp) fingerprintSet.add(fp);
  }

  for (const l of local.entries || []) {
    const existing = byId.get(l.id);
    if (!existing) {
      const fp = keyFp(l);
      if (fp && fingerprintSet.has(fp)) continue;
      byId.set(l.id, { ...l });
      if (fp) fingerprintSet.add(fp);
      addedFromLocal += 1;
      continue;
    }

    const localTs = l.lastUsedAt || 0;
    const remoteTs = existing.lastUsedAt || 0;
    const winner = localTs > remoteTs ? l : existing;
    const loser = localTs > remoteTs ? existing : l;
    // Never lose a populated apiKey when merging non-secret metadata over a local record
    const preservedKey = winner.apiKey?.trim() || loser.apiKey?.trim() || '';

    if (
      existing.label !== l.label ||
      existing.enabled !== l.enabled ||
      existing.defaultModel !== l.defaultModel
    ) {
      conflicts.push({
        id: `conf_rt_${l.id}_${Date.now()}`,
        category: 'keyPools',
        recordId: l.id,
        label: winner.label || winner.providerId,
        reason: 'Route settings modified on both devices — merged cleanly while preserving keys.',
        localUpdatedAt: localTs,
        remoteUpdatedAt: remoteTs,
        resolution: 'merged',
        createdAt: Date.now(),
      });
    }

    byId.set(l.id, {
      ...loser,
      ...winner,
      apiKey: preservedKey,
    });
  }

  const localIds = new Set((local.entries || []).map((e) => e.id));
  const addedFromRemote = (remote.entries || []).filter((e) => !localIds.has(e.id)).length;

  const mergedEntries = Array.from(byId.values())
    .sort((a, b) => (a.priorityOrder ?? 0) - (b.priorityOrder ?? 0))
    .map((e, idx) => ({ ...e, priorityOrder: idx }));

  return {
    merged: {
      ...remote,
      ...local,
      entries: mergedEntries,
      providerCatalogs: {
        ...(remote.providerCatalogs || {}),
        ...(local.providerCatalogs || {}),
      },
      modelHealthCache: {
        ...(remote.modelHealthCache || {}),
        ...(local.modelHealthCache || {}),
      },
      activeEntryId:
        mergedEntries.find((e) => e.id === local.activeEntryId && e.enabled)?.id ||
        mergedEntries.find((e) => e.id === remote.activeEntryId && e.enabled)?.id ||
        mergedEntries.find((e) => e.enabled)?.id,
    },
    conflicts,
    addedFromRemote,
    addedFromLocal,
  };
}

/**
 * Merge Phase 8 MemoryEntry arrays preserving version history, soft-deletes,
 * and higher version/updatedAt timestamps.
 */
export function mergeMemoriesUnion(
  local: MemoryEntry[],
  remote: MemoryEntry[]
): MergeResult<MemoryEntry[]> {
  const byId = new Map<string, MemoryEntry>();
  const conflicts: SyncConflictRecord[] = [];
  let addedFromLocal = 0;

  for (const r of remote) {
    byId.set(r.id, r);
  }
  for (const l of local) {
    const r = byId.get(l.id);
    if (!r) {
      byId.set(l.id, l);
      addedFromLocal += 1;
      continue;
    }
    if (r.contentHash === l.contentHash && Boolean(r.deletedAt) === Boolean(l.deletedAt)) {
      byId.set(l.id, (r.version || 1) >= (l.version || 1) ? r : l);
      continue;
    }
    const localWins =
      (l.version || 1) > (r.version || 1) ||
      ((l.version || 1) === (r.version || 1) && (l.updatedAt || 0) >= (r.updatedAt || 0));
    conflicts.push({
      id: `conf_mem_${l.id}_${Date.now()}`,
      category: 'memories',
      recordId: l.id,
      label: l.title || r.title,
      reason: 'Memory edited on two devices — kept higher version.',
      localUpdatedAt: l.updatedAt || 0,
      remoteUpdatedAt: r.updatedAt || 0,
      resolution: localWins ? 'local_kept' : 'remote_kept',
      createdAt: Date.now(),
    });
    byId.set(l.id, localWins ? l : r);
  }

  const localIds = new Set(local.map((m) => m.id));
  const addedFromRemote = remote.filter((m) => !localIds.has(m.id)).length;

  return {
    merged: Array.from(byId.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
    conflicts,
    addedFromRemote,
    addedFromLocal,
  };
}

/**
 * Merge PromptTemplate arrays by ID keeping higher version or newer updatedAt.
 */
export function mergePromptsUnion(
  local: PromptTemplate[],
  remote: PromptTemplate[]
): MergeResult<PromptTemplate[]> {
  const byId = new Map<string, PromptTemplate>();
  const conflicts: SyncConflictRecord[] = [];
  let addedFromLocal = 0;

  for (const r of remote) byId.set(r.id, r);
  for (const l of local) {
    const r = byId.get(l.id);
    if (!r) {
      byId.set(l.id, l);
      addedFromLocal += 1;
      continue;
    }
    if (r.body === l.body && r.title === l.title && r.category === l.category) {
      byId.set(l.id, r.version >= l.version ? r : l);
      continue;
    }
    const localWins = l.version > r.version || (l.version === r.version && l.updatedAt >= r.updatedAt);
    conflicts.push({
      id: `conf_pr_${l.id}_${Date.now()}`,
      category: 'prompts',
      recordId: l.id,
      label: l.title,
      reason: 'Prompt edited on multiple devices — kept newest version.',
      localUpdatedAt: l.updatedAt,
      remoteUpdatedAt: r.updatedAt,
      resolution: localWins ? 'local_kept' : 'remote_kept',
      createdAt: Date.now(),
    });
    byId.set(l.id, localWins ? l : r);
  }

  const localIds = new Set(local.map((p) => p.id));
  const addedFromRemote = remote.filter((p) => !localIds.has(p.id)).length;

  return {
    merged: Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt),
    conflicts,
    addedFromRemote,
    addedFromLocal,
  };
}

/**
 * Safe union merge of ExtensionPersistedState keeping this device's local librarySources
 * and explicit trust lists intact while importing synced skills, agents, commands,
 * hooks, MCP servers, plugins, and marketplaces (untrusted until reviewed locally).
 */
export function mergeExtensionsFromCloud(
  local: ExtensionPersistedState,
  remoteSanitized: Partial<ExtensionPersistedState>
): ExtensionPersistedState {
  const mergeById = <T extends { id: string }>(loc: T[], rem: T[] | undefined): T[] => {
    const map = new Map<string, T>();
    for (const r of rem || []) map.set(r.id, r);
    for (const l of loc || []) map.set(l.id, l);
    return Array.from(map.values());
  };

  // Re-sanitize remote data defensively so trust flags / paths can never sneak in
  const safeRemote = sanitizeExtensionsForCloudSync({
    ...local,
    ...remoteSanitized,
    importedSkills: Array.isArray(remoteSanitized.importedSkills) ? remoteSanitized.importedSkills : [],
    importedAgents: Array.isArray(remoteSanitized.importedAgents) ? remoteSanitized.importedAgents : [],
    importedCommands: Array.isArray(remoteSanitized.importedCommands) ? remoteSanitized.importedCommands : [],
    importedHooks: Array.isArray(remoteSanitized.importedHooks) ? remoteSanitized.importedHooks : [],
    importedMcpServers: Array.isArray(remoteSanitized.importedMcpServers) ? remoteSanitized.importedMcpServers : [],
    importedPlugins: Array.isArray(remoteSanitized.importedPlugins) ? remoteSanitized.importedPlugins : [],
    importedMarketplaces: Array.isArray(remoteSanitized.importedMarketplaces) ? remoteSanitized.importedMarketplaces : [],
  }) as unknown as Partial<ExtensionPersistedState>;

  const localTrustedMcp = new Set(local.trustedMcpIds || []);
  const localTrustedPlugins = new Set(local.trustedPluginIds || []);

  const mergedMcp = mergeById(local.importedMcpServers || [], safeRemote.importedMcpServers).map((s) => ({
    ...s,
    trusted: localTrustedMcp.has(s.id) && Boolean(s.trusted),
    status: localTrustedMcp.has(s.id) && s.trusted ? s.status : ('untrusted' as const),
  }));

  const mergedPlugins = mergeById(local.importedPlugins || [], safeRemote.importedPlugins).map((p) => ({
    ...p,
    trusted: localTrustedPlugins.has(p.id) && Boolean(p.trusted),
    active: localTrustedPlugins.has(p.id) && Boolean(p.active),
    lifecycleStatus:
      localTrustedPlugins.has(p.id) && p.trusted ? p.lifecycleStatus : ('untrusted' as const),
  }));

  return {
    ...local,
    // Always preserve this device's own local librarySources and managed dir
    librarySources: local.librarySources,
    managedLibraryDir: local.managedLibraryDir,
    importedSkills: mergeById(local.importedSkills || [], safeRemote.importedSkills),
    importedAgents: mergeById(local.importedAgents || [], safeRemote.importedAgents),
    importedCommands: mergeById(local.importedCommands || [], safeRemote.importedCommands),
    importedHooks: mergeById(local.importedHooks || [], safeRemote.importedHooks),
    importedMcpServers: mergedMcp,
    importedPlugins: mergedPlugins,
    importedMarketplaces: mergeById(local.importedMarketplaces || [], safeRemote.importedMarketplaces),
    excludedSkillIds: Array.from(new Set([...(local.excludedSkillIds || []), ...(safeRemote.excludedSkillIds || [])])),
    disabledAgentIds: Array.from(new Set([...(local.disabledAgentIds || []), ...(safeRemote.disabledAgentIds || [])])),
    disabledCommandIds: Array.from(new Set([...(local.disabledCommandIds || []), ...(safeRemote.disabledCommandIds || [])])),
    disabledHookIds: Array.from(new Set([...(local.disabledHookIds || []), ...(safeRemote.disabledHookIds || [])])),
    // Never overwrite local trust decisions from cloud!
    trustedHookIds: local.trustedHookIds || [],
    trustedMcpIds: local.trustedMcpIds || [],
    trustedPluginIds: local.trustedPluginIds || [],
    activePluginIds: local.activePluginIds || [],
  };
}

/**
 * Union-merges Phase 18/19 Brain sync payloads across devices:
 *   - Re-validates every remote custom profile (never imports unsafe manifests)
 *   - Union-merges project-specific profile preferences
 *   - Picks newer defaultConfig without transferring secrets, approval tokens, or local paths
 */
export function mergeBrainSyncPayloads(
  local: BrainSyncPayload,
  remote: BrainSyncPayload
): MergeResult<BrainSyncPayload> {
  const conflicts: SyncConflictRecord[] = [];
  const profileMap = new Map<string, BrainProfileManifest>();
  let addedFromRemote = 0;
  let addedFromLocal = 0;

  for (const cp of local.customProfiles || []) {
    const check = validateBrainProfileManifest(cp);
    if (check.valid && check.manifest) {
      profileMap.set(check.manifest.id, check.manifest);
    }
  }

  const localProfileIds = new Set(profileMap.keys());
  for (const cp of remote.customProfiles || []) {
    const check = validateBrainProfileManifest(cp);
    if (!check.valid || !check.manifest) {
      conflicts.push({
        id: `conf_brain_sec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        category: 'brain',
        recordId: String((cp as { id?: string })?.id || 'invalid'),
        label: 'Rejected remote custom Brain profile',
        reason: [...check.securityViolations, ...check.errors].join('; ') || 'Manifest failed validation.',
        localUpdatedAt: local.exportedAt,
        remoteUpdatedAt: remote.exportedAt,
        resolution: 'local_kept',
        createdAt: Date.now(),
      });
      continue;
    }
    const existing = profileMap.get(check.manifest.id);
    if (!existing) {
      profileMap.set(check.manifest.id, check.manifest);
      addedFromRemote += 1;
    } else if ((check.manifest.updatedAt || 0) > (existing.updatedAt || 0)) {
      profileMap.set(check.manifest.id, check.manifest);
    }
  }

  for (const id of localProfileIds) {
    if (!(remote.customProfiles || []).some((p) => p.id === id)) {
      addedFromLocal += 1;
    }
  }

  const mergedProjectPrefs = {
    ...(remote.projectPreferences || {}),
    ...(local.projectPreferences || {}),
  };

  const localTs = local.defaultConfig.updatedAt || local.exportedAt || 0;
  const remoteTs = remote.defaultConfig.updatedAt || remote.exportedAt || 0;
  const defaultConfig =
    remoteTs > localTs
      ? {
          ...remote.defaultConfig,
          preferredProvider: local.defaultConfig.preferredProvider || remote.defaultConfig.preferredProvider,
          preferredModel: local.defaultConfig.preferredModel || remote.defaultConfig.preferredModel,
        }
      : { ...local.defaultConfig };

  if (
    local.defaultConfig.behaviorProfileId !== remote.defaultConfig.behaviorProfileId &&
    Math.abs(localTs - remoteTs) < 60_000
  ) {
    conflicts.push({
      id: `conf_brain_def_${Date.now()}`,
      category: 'brain',
      recordId: 'defaultConfig',
      label: 'Brain default style conflict',
      reason: `Local "${local.defaultConfig.behaviorProfileId}" vs remote "${remote.defaultConfig.behaviorProfileId}" — kept newer (${remoteTs > localTs ? 'remote' : 'local'}).`,
      localUpdatedAt: localTs,
      remoteUpdatedAt: remoteTs,
      resolution: remoteTs > localTs ? 'remote_kept' : 'local_kept',
      createdAt: Date.now(),
    });
  }

  return {
    merged: {
      version: 1,
      exportedAt: Math.max(local.exportedAt, remote.exportedAt),
      defaultConfig,
      projectPreferences: mergedProjectPrefs,
      customProfiles: Array.from(profileMap.values()),
      secretsIncluded: false,
      approvalTokensIncluded: false,
    },
    conflicts,
    addedFromRemote,
    addedFromLocal,
  };
}
