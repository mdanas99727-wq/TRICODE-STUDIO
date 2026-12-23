/**
 * Browser-safe persistence store for Native Claude Code & Hermes Extensions.
 *
 * Separates:
 * - Library source paths (user-configurable; ZERO hardcoded personal paths)
 * - Imported skill definitions & metadata (NO raw credentials)
 * - Runtime toggle states (enabled/disabled/trusted for skills, agents, commands, hooks, mcp, plugins)
 * - Optional hook, MCP, and plugin execution history ring buffers
 */

import type {
  AgentRecord,
  HookExecutionLog,
  HookRecord,
  MarketplaceManifest,
  McpExecutionLog,
  McpServerConfig,
  PluginExecutionLog,
  PluginRecord,
  SkillActivationMode,
  SkillImportMode,
  SkillRecord,
  SkillSourceLibrary,
  SlashCommandRecord,
} from '../../shared/types.js';

export interface ExtensionLibrarySource {
  id: string;
  label: string;
  path: string;
  kind: SkillSourceLibrary;
  enabled: boolean;
  lastScannedAt?: number;
  lastSkillCount?: number;
}

export interface ExtensionPersistedState {
  version: 1;
  librarySources: ExtensionLibrarySource[];
  importedSkills: SkillRecord[];
  /** Imported or user-created agent definitions shared across Terminal and Automatic CLI. */
  importedAgents: AgentRecord[];
  /** Imported or user-created slash command definitions shared across Terminal and Automatic CLI. */
  importedCommands: SlashCommandRecord[];
  /** Imported hook definitions shared across Terminal and Automatic CLI (never auto-trusted). */
  importedHooks: HookRecord[];
  /** Imported or user-added MCP server definitions (credential values stripped, never auto-trusted). */
  importedMcpServers: McpServerConfig[];
  /** Imported plugin definitions (always reloaded untrusted & inactive). */
  importedPlugins: PluginRecord[];
  /** Discovered or imported marketplace manifests. */
  importedMarketplaces: MarketplaceManifest[];
  /** Global skill discovery/activation mode. Defaults to 'automatic'. */
  skillActivationMode: SkillActivationMode;
  /** Maximum number of skills automatically activated per task (default 3). */
  maxSkillsPerTask: number;
  /** Explicitly excluded skill IDs — always take priority over automatic selection. */
  excludedSkillIds: string[];
  enabledSkillIds: Record<string, boolean>;
  skillImportModes: Record<string, SkillImportMode>;
  disabledAgentIds: string[];
  disabledCommandIds: string[];
  disabledHookIds: string[];
  trustedHookIds: string[];
  trustedMcpIds: string[];
  disabledMcpIds: string[];
  trustedPluginIds: string[];
  enabledPluginIds: string[];
  activePluginIds: string[];
  managedLibraryDir?: string;
  auditInventoryLabel?: string;
  auditInventoryJson?: string;
}

const STORAGE_KEY = 'tricode_native_extensions_v1';
const LOGS_KEY = 'tricode_extension_hook_logs_v1';
const MCP_LOGS_KEY = 'tricode_extension_mcp_logs_v1';
const PLUGIN_LOGS_KEY = 'tricode_extension_plugin_logs_v1';

export const DEFAULT_SKILL_ACTIVATION_MODE: SkillActivationMode = 'automatic';
export const DEFAULT_MAX_SKILLS_PER_TASK = 3;

export function createEmptyExtensionState(): ExtensionPersistedState {
  return {
    version: 1,
    librarySources: [],
    importedSkills: [],
    importedAgents: [],
    importedCommands: [],
    importedHooks: [],
    importedMcpServers: [],
    importedPlugins: [],
    importedMarketplaces: [],
    skillActivationMode: DEFAULT_SKILL_ACTIVATION_MODE,
    maxSkillsPerTask: DEFAULT_MAX_SKILLS_PER_TASK,
    excludedSkillIds: [],
    enabledSkillIds: {},
    skillImportModes: {},
    disabledAgentIds: [],
    disabledCommandIds: [],
    disabledHookIds: [],
    trustedHookIds: [],
    trustedMcpIds: [],
    disabledMcpIds: [],
    trustedPluginIds: [],
    enabledPluginIds: [],
    activePluginIds: [],
  };
}

export function resetSkillPreferences(state: ExtensionPersistedState): ExtensionPersistedState {
  return {
    ...state,
    skillActivationMode: DEFAULT_SKILL_ACTIVATION_MODE,
    maxSkillsPerTask: DEFAULT_MAX_SKILLS_PER_TASK,
    excludedSkillIds: [],
    enabledSkillIds: {},
  };
}

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadExtensionState(): ExtensionPersistedState {
  const storage = getStorage();
  if (!storage) return createEmptyExtensionState();
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return createEmptyExtensionState();
    const parsed = JSON.parse(raw) as Partial<ExtensionPersistedState>;
    const validMode: SkillActivationMode =
      parsed.skillActivationMode === 'manual' || parsed.skillActivationMode === 'disabled'
        ? parsed.skillActivationMode
        : 'automatic';
    const rawMax = Number(parsed.maxSkillsPerTask);
    const maxSkillsPerTask = Number.isFinite(rawMax)
      ? Math.min(Math.max(Math.round(rawMax), 1), 8)
      : DEFAULT_MAX_SKILLS_PER_TASK;
    return {
      ...createEmptyExtensionState(),
      ...parsed,
      version: 1,
      skillActivationMode: validMode,
      maxSkillsPerTask,
      excludedSkillIds: Array.isArray(parsed.excludedSkillIds)
        ? parsed.excludedSkillIds.map(String)
        : [],
      librarySources: Array.isArray(parsed.librarySources) ? parsed.librarySources : [],
      importedSkills: Array.isArray(parsed.importedSkills) ? parsed.importedSkills : [],
      importedAgents: Array.isArray(parsed.importedAgents) ? parsed.importedAgents : [],
      importedCommands: Array.isArray(parsed.importedCommands) ? parsed.importedCommands : [],
      importedHooks: Array.isArray(parsed.importedHooks) ? parsed.importedHooks : [],
      importedMcpServers: Array.isArray(parsed.importedMcpServers)
        ? parsed.importedMcpServers.map((s) => ({ ...s, trusted: false, status: 'untrusted' as const }))
        : [],
      importedPlugins: Array.isArray(parsed.importedPlugins)
        ? parsed.importedPlugins.map((p) => ({
            ...p,
            trusted: false,
            active: false,
            lifecycleStatus: 'untrusted' as const,
          }))
        : [],
      importedMarketplaces: Array.isArray(parsed.importedMarketplaces) ? parsed.importedMarketplaces : [],
      enabledSkillIds:
        parsed.enabledSkillIds && typeof parsed.enabledSkillIds === 'object'
          ? parsed.enabledSkillIds
          : {},
      skillImportModes:
        parsed.skillImportModes && typeof parsed.skillImportModes === 'object'
          ? parsed.skillImportModes
          : {},
      disabledAgentIds: Array.isArray(parsed.disabledAgentIds) ? parsed.disabledAgentIds : [],
      disabledCommandIds: Array.isArray(parsed.disabledCommandIds) ? parsed.disabledCommandIds : [],
      disabledHookIds: Array.isArray(parsed.disabledHookIds) ? parsed.disabledHookIds : [],
      trustedHookIds: Array.isArray(parsed.trustedHookIds) ? parsed.trustedHookIds : [],
      trustedMcpIds: Array.isArray(parsed.trustedMcpIds) ? parsed.trustedMcpIds : [],
      disabledMcpIds: Array.isArray(parsed.disabledMcpIds) ? parsed.disabledMcpIds : [],
      trustedPluginIds: Array.isArray(parsed.trustedPluginIds) ? parsed.trustedPluginIds : [],
      enabledPluginIds: Array.isArray(parsed.enabledPluginIds) ? parsed.enabledPluginIds : [],
      activePluginIds: Array.isArray(parsed.activePluginIds) ? parsed.activePluginIds : [],
    };
  } catch {
    return createEmptyExtensionState();
  }
}

export function saveExtensionState(state: ExtensionPersistedState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors cleanly — runtime state remains active in memory.
  }
}

export function loadHookExecutionLogs(): HookExecutionLog[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(LOGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 100) : [];
  } catch {
    return [];
  }
}

export function appendHookExecutionLogs(newLogs: HookExecutionLog[]): HookExecutionLog[] {
  const existing = loadHookExecutionLogs();
  const merged = [...newLogs, ...existing].slice(0, 100);
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(LOGS_KEY, JSON.stringify(merged));
    } catch {
      // ignore quota error
    }
  }
  return merged;
}

export function clearHookExecutionLogs(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(LOGS_KEY);
  } catch {
    // ignore
  }
}

export function loadMcpExecutionLogs(): McpExecutionLog[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(MCP_LOGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 120) : [];
  } catch {
    return [];
  }
}

export function appendMcpExecutionLogs(newLogs: McpExecutionLog[]): McpExecutionLog[] {
  const existing = loadMcpExecutionLogs();
  const seen = new Set<string>();
  const merged: McpExecutionLog[] = [];
  for (const log of [...newLogs, ...existing]) {
    if (seen.has(log.id)) continue;
    seen.add(log.id);
    merged.push(log);
    if (merged.length >= 120) break;
  }
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(MCP_LOGS_KEY, JSON.stringify(merged));
    } catch {
      // ignore quota error
    }
  }
  return merged;
}

export function clearMcpExecutionLogs(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(MCP_LOGS_KEY);
  } catch {
    // ignore
  }
}

export function loadPluginExecutionLogs(): PluginExecutionLog[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(PLUGIN_LOGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 120) : [];
  } catch {
    return [];
  }
}

export function appendPluginExecutionLogs(newLogs: PluginExecutionLog[]): PluginExecutionLog[] {
  const existing = loadPluginExecutionLogs();
  const seen = new Set<string>();
  const merged: PluginExecutionLog[] = [];
  for (const log of [...newLogs, ...existing]) {
    if (seen.has(log.id)) continue;
    seen.add(log.id);
    merged.push(log);
    if (merged.length >= 120) break;
  }
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(PLUGIN_LOGS_KEY, JSON.stringify(merged));
    } catch {
      // ignore quota error
    }
  }
  return merged;
}

export function clearPluginExecutionLogs(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(PLUGIN_LOGS_KEY);
  } catch {
    // ignore
  }
}
