import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  BookOpen,
  CheckCircle2,
  Cpu,
  Download,
  FileDiff,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  Package,
  Play,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Webhook,
  Wrench,
  X,
} from 'lucide-react';
import JSZip from 'jszip';
import {
  AgentRecord,
  BridgeConfig,
  ExtensionScanResult,
  HookExecutionLog,
  HookRecord,
  MarketplaceManifest,
  MarketplacePluginEntry,
  McpServerConfig,
  McpServerDef,
  PluginComponentBundle,
  PluginRecord,
  RuleRecord,
  SkillActivationMode,
  SkillActivationRecord,
  SkillImportMode,
  SkillRecord,
  SkillSourceLibrary,
  SlashCommandRecord,
} from '../shared/types';
import {
  bridgeBrowseDirs,
  bridgeCallMcpTool,
  bridgeCheckDeps,
  bridgeDeleteEntry,
  bridgeDisconnectMcp,
  bridgeGetMcpPrompt,
  bridgeImportCopySkill,
  bridgePluginAction,
  bridgeProbeMcp,
  bridgeReadFile,
  bridgeReadMcpResource,
  bridgeScanExtLibrary,
  bridgeValidateExtPath,
  bridgeWriteFile,
  type BrowseDirEntry,
} from '../lib/bridgeClient';
import {
  ALL_HOOK_EVENTS,
  activatePluginInRuntime,
  applyMcpProbeResult,
  buildDependencyReport,
  buildPluginExportManifest,
  classifySkillLifecycleState,
  clearMcpExecutionLogs,
  clearPluginExecutionLogs,
  computePluginStableId,
  computeSkillDiscoveryStats,
  deactivatePluginInRuntime,
  executeUnifiedMcpTool,
  exportSkillsManifest,
  getUnifiedReadinessSummary,
  getUnifiedRuntimeSnapshot,
  listUnifiedMcpTools,
  loadExtensionState,
  markDuplicateSkills,
  mergeAndDeduplicateAgents,
  mergeAndDeduplicateCommands,
  mergeAndDeduplicateHooks,
  mergeAndDeduplicateMcpServers,
  mergeAndDeduplicatePlugins,
  normalizeHookRecords,
  normalizeMcpServerConfig,
  normalizePluginRecord,
  normalizeSlug,
  parseAgentRecord,
  parseCommandRecord,
  parseHooksFromSettingsJson,
  parseMarketplaceManifestJson,
  parseMcpJsonConfig,
  parsePluginManifestJson,
  parseRuleRecord,
  parseSkillRecord,
  recordPluginLogInRuntime,
  resetSkillPreferences,
  saveExtensionState,
  setPluginEnabledInRuntime,
  setPluginTrustInRuntime,
  subscribeUnifiedRuntime,
  updateMcpServerInRuntime,
  updateUnifiedRuntime,
  validateCommandArguments,
  validateHookRecord,
  validateMcpServerConfig,
  validatePluginArchiveEntries,
  validatePluginRecord,
  type ExtensionLibrarySource,
  type LocalBinaryStatus,
  type UnifiedRuntimeSnapshot,
} from '../lib/extensions';
import { MemoryManagerPanel } from './MemoryManagerPanel';
import { SkillAuditPanel } from './SkillAuditPanel';
import { SkillDetailPanel } from './SkillDetailPanel';

export type ExtensionSubTab =
  | 'skills'
  | 'commands'
  | 'agents'
  | 'hooks'
  | 'rules'
  | 'mcp'
  | 'plugins';

export interface NativeRuntimeSnapshot {
  skills: SkillRecord[];
  agents: AgentRecord[];
  commands: SlashCommandRecord[];
  hooks: HookRecord[];
  mcpServers: McpServerConfig[];
  plugins?: PluginRecord[];
  marketplaces?: MarketplaceManifest[];
  rules: RuleRecord[];
  skillActivationMode?: SkillActivationMode;
  maxSkillsPerTask?: number;
  excludedSkillIds?: string[];
  disabledAgentIds?: string[];
  disabledCommandIds?: string[];
  disabledHookIds?: string[];
  trustedHookIds?: string[];
  disabledMcpIds?: string[];
  trustedMcpIds?: string[];
  trustedPluginIds?: string[];
  enabledPluginIds?: string[];
  activePluginIds?: string[];
  binaryStatuses?: Record<string, LocalBinaryStatus>;
}

interface ExtensionsPaneProps {
  workspaceId?: string;
  bridge: BridgeConfig;
  isLocalWorkspace: boolean;
  localRoot?: string;
  scan: ExtensionScanResult | null;
  scanning: boolean;
  onRescan: () => void;
  onInsertPrompt: (text: string) => void;
  onOpenFileInEditor: (path: string, content: string) => void;
  outputStyle: string;
  onChangeOutputStyle: (style: string) => void;
  systemPromptAppend: string;
  onChangeSystemPromptAppend: (val: string) => void;
  activePluginDirs: string[];
  onTogglePluginDir: (dir: string) => void;
  mcpServers: McpServerDef[];
  skillActivations?: SkillActivationRecord[];
  hookLogs?: HookExecutionLog[];
  onClearHookLogs?: () => void;
  onActivateSkillManual?: (skill: SkillRecord) => void;
  onReleaseSkill?: (skillId: string) => void;
  onSyncNativeRuntime?: (snapshot: NativeRuntimeSnapshot) => void;
  onRetryBridge?: () => Promise<boolean> | void;
  onOpenBridgeSettings?: () => void;
  onApprovedRootsChange?: (roots: string[]) => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const SOURCE_OPTIONS: Array<{ value: 'all' | SkillSourceLibrary; label: string }> = [
  { value: 'all', label: 'All Sources' },
  { value: 'claude-project', label: 'Workspace' },
  { value: 'claude-global', label: 'Global Claude' },
  { value: 'hermes', label: 'Hermes' },
  { value: 'custom', label: 'Custom' },
  { value: 'imported', label: 'Imported' },
];

export const ExtensionsPane: React.FC<ExtensionsPaneProps> = ({
  workspaceId,
  bridge,
  isLocalWorkspace,
  localRoot,
  scan,
  scanning,
  onRescan,
  onInsertPrompt,
  onOpenFileInEditor,
  outputStyle,
  onChangeOutputStyle,
  systemPromptAppend,
  onChangeSystemPromptAppend,
  activePluginDirs,
  onTogglePluginDir,
  mcpServers,
  skillActivations = [],
  hookLogs = [],
  onClearHookLogs,
  onActivateSkillManual,
  onReleaseSkill,
  onSyncNativeRuntime,
  onRetryBridge,
  onOpenBridgeSettings,
  onApprovedRootsChange,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<ExtensionSubTab>('skills');
  const [extState, setExtState] = useState(() => loadExtensionState());

  // Discovered native records from deep recursive scans
  const [discoveredSkills, setDiscoveredSkills] = useState<SkillRecord[]>(() => extState.importedSkills);
  const [dirsSeen, setDirsSeen] = useState(0);
  const [skillFilesRawCount, setSkillFilesRawCount] = useState(0);
  const [nativeAgents, setNativeAgents] = useState<AgentRecord[]>(() => extState.importedAgents || []);
  const [nativeCommands, setNativeCommands] = useState<SlashCommandRecord[]>([]);
  const [nativeHooks, setNativeHooks] = useState<HookRecord[]>([]);
  const [nativeRules, setNativeRules] = useState<RuleRecord[]>([]);
  const [nativeMcp, setNativeMcp] = useState<McpServerConfig[]>([]);
  const [nativePlugins, setNativePlugins] = useState<PluginRecord[]>([]);
  const [nativeMarketplaces, setNativeMarketplaces] = useState<MarketplaceManifest[]>([]);
  const [unifiedSnap, setUnifiedSnap] = useState<UnifiedRuntimeSnapshot>(() => getUnifiedRuntimeSnapshot());
  const [showImportAgent, setShowImportAgent] = useState(false);
  const [importAgentDraft, setImportAgentDraft] = useState('');
  const [showAgentHistory, setShowAgentHistory] = useState(false);
  const [cmdSearch, setCmdSearch] = useState('');
  const [showImportCommand, setShowImportCommand] = useState(false);
  const [importCommandDraft, setImportCommandDraft] = useState('');
  const [editingCommandId, setEditingCommandId] = useState<string | null>(null);
  const [selectedCommandId, setSelectedCommandId] = useState<string | null>(null);
  const [showCommandHistory, setShowCommandHistory] = useState(false);

  useEffect(() => {
    return subscribeUnifiedRuntime((next) => setUnifiedSnap(next));
  }, []);

  // Library source UI (user-configurable paths only — zero hardcoded personal paths)
  const [showAddSource, setShowAddSource] = useState(false);
  const [newSourceLabel, setNewSourceLabel] = useState('');
  const [newSourcePath, setNewSourcePath] = useState('');
  const [newSourceKind, setNewSourceKind] = useState<SkillSourceLibrary>('hermes');
  const [validatingPath, setValidatingPath] = useState(false);
  const [pathValidationMsg, setPathValidationMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browsePath, setBrowsePath] = useState('');
  const [browseParent, setBrowseParent] = useState('');
  const [browseEntries, setBrowseEntries] = useState<BrowseDirEntry[]>([]);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [retryingBridge, setRetryingBridge] = useState(false);

  // Deep Scan progress, cancellation & resume failed
  const [deepScanning, setDeepScanning] = useState(false);
  const scanAbortRef = React.useRef<AbortController | null>(null);
  const [scanProgress, setScanProgress] = useState<{
    active: boolean;
    canceled?: boolean;
    currentSource: string;
    completedSources: number;
    totalSources: number;
    dirsSeen: number;
    skillFilesFound: number;
    parsedOk: number;
    errors: number;
    failedSources: Array<{ path: string; kind: SkillSourceLibrary; label: string; id?: string; error: string }>;
    symlinkSkipped?: number;
    inaccessibleCount?: number;
    completedAt?: number;
  } | null>(null);

  // Skill browsing, selection, audit & detail inspector
  const [sourceFilter, setSourceFilter] = useState<'all' | SkillSourceLibrary>('all');
  const [compatFilter, setCompatFilter] = useState<
    'all' | 'available' | 'active' | 'blocked' | 'disabled' | 'enabled' | 'imported' | 'local-tools' | 'mcp' | 'issues' | 'broken-refs'
  >('all');
  const [skillSearch, setSkillSearch] = useState('');
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [checkedSkillIds, setCheckedSkillIds] = useState<Set<string>>(() => new Set());
  const [importModeChoice, setImportModeChoice] = useState<SkillImportMode>('reference');
  const [showAuditPanel, setShowAuditPanel] = useState(false);
  const [showActivationHistory, setShowActivationHistory] = useState(false);

  // Local binary dependencies
  const [binaryStatuses, setBinaryStatuses] = useState<Record<string, LocalBinaryStatus>>({});
  const [checkingDeps, setCheckingDeps] = useState(false);

  // Legacy creator states (preserved)
  const [newSkillName, setNewSkillName] = useState('');
  const [newAgentName, setNewAgentName] = useState('');
  const [newPluginName, setNewPluginName] = useState('');
  const [pluginTarget, setPluginTarget] = useState('');
  const [pluginScope, setPluginScope] = useState<'project' | 'user' | 'local'>('project');
  const [pluginOutput, setPluginOutput] = useState('');
  const [marketplaceTarget, setMarketplaceTarget] = useState('');
  const [pluginSearch, setPluginSearch] = useState('');
  const [pluginStatusFilter, setPluginStatusFilter] = useState<'all' | 'active' | 'enabled' | 'untrusted' | 'partial' | 'error'>('all');
  const [showImportPlugin, setShowImportPlugin] = useState(false);
  const [importPluginDraft, setImportPluginDraft] = useState('{\n  "manifest": {\n    "name": "sample-plugin",\n    "version": "1.0.0",\n    "description": "Imported sample plugin bundle"\n  },\n  "skills": [\n    {\n      "name": "sample-helper",\n      "relativePath": "skills/sample-helper/SKILL.md",\n      "rawContent": "---\\nname: sample-helper\\ndescription: Helper skill from sample-plugin\\n---\\n\\nUse this skill for sample tasks."\n    }\n  ]\n}');
  const [importPluginScope, setImportPluginScope] = useState<PluginRecord['scope']>('custom');
  const [importPluginLabel, setImportPluginLabel] = useState('Imported plugin.json');
  const [importPluginFeedback, setImportPluginFeedback] = useState<string | null>(null);
  const [showMarketplaces, setShowMarketplaces] = useState(false);
  const [importMarketplaceDraft, setImportMarketplaceDraft] = useState('{\n  "name": "sample-marketplace",\n  "owner": { "name": "Example Org" },\n  "metadata": { "description": "Local plugin catalog", "version": "1.0.0" },\n  "plugins": [\n    { "name": "alpha-tools", "source": "./plugins/alpha-tools", "description": "Sample local plugin entry" }\n  ]\n}');
  const [importMarketplaceFeedback, setImportMarketplaceFeedback] = useState<string | null>(null);
  const [showPluginLogs, setShowPluginLogs] = useState(false);
  const [expandedPluginId, setExpandedPluginId] = useState<string | null>(null);
  const [pluginValidationById, setPluginValidationById] = useState<Record<string, { ok: boolean; messages: string[]; compatStatus: string }>>({});
  const pluginZipInputRef = React.useRef<HTMLInputElement | null>(null);
  const [editingHooksJson, setEditingHooksJson] = useState(false);
  const [hooksDraft, setHooksDraft] = useState('{\n  "hooks": {}\n}');
  const [showImportHooksJson, setShowImportHooksJson] = useState(false);
  const [importHooksDraft, setImportHooksDraft] = useState('{\n  "hooks": {\n    "PreToolUse": [\n      {\n        "matcher": "Bash",\n        "hooks": [\n          {\n            "type": "command",\n            "command": "node -e \\"process.exit(0)\\"",\n            "timeout": 10\n          }\n        ]\n      }\n    ]\n  }\n}');
  const [importHooksScope, setImportHooksScope] = useState<'project' | 'local' | 'user' | 'plugin'>('project');
  const [importHooksLabel, setImportHooksLabel] = useState('Imported settings.json');
  const [importHooksFeedback, setImportHooksFeedback] = useState<string | null>(null);
  const [hookEventFilter, setHookEventFilter] = useState<string>('all');
  const [hookSearch, setHookSearch] = useState('');
  const [expandedHookId, setExpandedHookId] = useState<string | null>(null);
  const [hookValidationById, setHookValidationById] = useState<Record<string, { ok: boolean; messages: string[] }>>({});
  const [showHookLogPanel, setShowHookLogPanel] = useState(false);
  const [probingMcpId, setProbingMcpId] = useState<string | null>(null);
  const [mcpSearch, setMcpSearch] = useState('');
  const [mcpStatusFilter, setMcpStatusFilter] = useState<string>('all');
  const [showImportMcpJson, setShowImportMcpJson] = useState(false);
  const [importMcpDraft, setImportMcpDraft] = useState('{\n  "mcpServers": {\n    "example-docs": {\n      "type": "http",\n      "url": "https://mcp.example.com/mcp",\n      "headers": {\n        "Authorization": "Bearer REPLACE_ME"\n      }\n    }\n  }\n}');
  const [importMcpScope, setImportMcpScope] = useState<'project' | 'user' | 'plugin' | 'custom'>('project');
  const [importMcpLabel, setImportMcpLabel] = useState('Imported .mcp.json');
  const [importMcpFeedback, setImportMcpFeedback] = useState<string | null>(null);
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [newMcpName, setNewMcpName] = useState('');
  const [newMcpTransport, setNewMcpTransport] = useState<'stdio' | 'http' | 'sse'>('http');
  const [newMcpCommandOrUrl, setNewMcpCommandOrUrl] = useState('');
  const [newMcpArgs, setNewMcpArgs] = useState('');
  const [newMcpScope, setNewMcpScope] = useState<'project' | 'user' | 'plugin' | 'custom'>('custom');
  const [showMcpTools, setShowMcpTools] = useState(false);
  const [showMcpLogs, setShowMcpLogs] = useState(false);
  const [expandedMcpId, setExpandedMcpId] = useState<string | null>(null);
  const [mcpValidationById, setMcpValidationById] = useState<Record<string, { ok: boolean; messages: string[] }>>({});
  const [mcpTestToolKey, setMcpTestToolKey] = useState<string | null>(null);
  const [mcpTestArgsDraft, setMcpTestArgsDraft] = useState('{}');
  const [mcpTestResult, setMcpTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingMcpTool, setTestingMcpTool] = useState(false);
  const [mcpResourcePreview, setMcpResourcePreview] = useState<Record<string, string>>({});
  const [mcpPromptPreview, setMcpPromptPreview] = useState<Record<string, string>>({});

  const canWriteLocal = Boolean(isLocalWorkspace && localRoot && bridge.connected);

  // Persist state helper
  const updateExtState = (updater: (prev: typeof extState) => typeof extState) => {
    setExtState((prev) => {
      const next = updater(prev);
      saveExtensionState(next);
      return next;
    });
  };

  // Merge legacy /claude-ext/scan output with deep recursive scan records
  const mergedSkills = useMemo(() => {
    const byId = new Map<string, SkillRecord>();
    for (const s of discoveredSkills) {
      const enabled = extState.enabledSkillIds[s.id] ?? s.enabled;
      const importMode = extState.skillImportModes[s.id] ?? s.importMode;
      byId.set(s.id, { ...s, enabled, importMode });
    }
    // Include any imported skills from persisted state not yet in discovered
    for (const s of extState.importedSkills) {
      if (!byId.has(s.id)) {
        const enabled = extState.enabledSkillIds[s.id] ?? s.enabled;
        byId.set(s.id, { ...s, enabled, imported: true });
      }
    }
    // Also surface legacy /claude-ext/scan skills if no deep scan hit them
    const knownPaths = new Set(Array.from(byId.values()).map((s) => s.filePath.replace(/\\/g, '/').toLowerCase()));
    for (const legacy of scan?.skills || []) {
      const lp = legacy.filePath.replace(/\\/g, '/').toLowerCase();
      if (knownPaths.has(lp)) continue;
      const rec = parseSkillRecord(
        {
          dirPath: legacy.path,
          filePath: legacy.filePath,
          relativePath: legacy.filePath,
          rawContent: legacy.body || `---\nname: ${legacy.name}\ndescription: ${legacy.description}\n---\n`,
          contentHash: `${legacy.name}_${legacy.filePath}`,
          scripts: [],
          references: [],
          assets: [],
        },
        legacy.scope === 'user' ? 'claude-global' : legacy.scope === 'plugin' ? 'plugin' : 'claude-project',
        legacy.scope
      );
      rec.enabled = extState.enabledSkillIds[rec.id] ?? false;
      byId.set(rec.id, rec);
    }
    return markDuplicateSkills(Array.from(byId.values()));
  }, [discoveredSkills, extState, scan]);

  const mergedHooks = useMemo(() => {
    const fromScan = normalizeHookRecords(
      (scan?.hooks || []).map((h) => ({ ...h, type: 'command', commandOrUrl: h.command })),
      new Set(extState.disabledHookIds),
      new Set(extState.trustedHookIds)
    );
    const combined: HookRecord[] = [
      ...(extState.importedHooks || []),
      ...nativeHooks,
      ...fromScan,
    ];
    return mergeAndDeduplicateHooks(
      combined,
      extState.disabledHookIds,
      extState.trustedHookIds
    );
  }, [extState.importedHooks, nativeHooks, scan, extState.disabledHookIds, extState.trustedHookIds]);

  const mergedAgents = useMemo(() => {
    const fromScan: AgentRecord[] = (scan?.agents || []).map((a) =>
      parseAgentRecord({
        filePath: a.path,
        relativePath: a.name,
        rawContent: `---\nname: ${a.name}\ndescription: ${a.description}\n${a.tools ? `tools: ${a.tools}\n` : ''}${a.model ? `model: ${a.model}\n` : ''}---\n`,
        scope: a.scope,
        pluginName: a.pluginName,
      })
    );
    const combined = [
      ...(extState.importedAgents || []),
      ...nativeAgents,
      ...fromScan,
    ];
    const availableSkillNames = new Set(
      mergedSkills.records.filter((s) => s.enabled && !s.inaccessible).map((s) => normalizeSlug(s.name))
    );
    const connectedMcpSet = new Set(
      nativeMcp.filter((m) => m.status === 'connected').map((m) => m.name)
    );
    return mergeAndDeduplicateAgents(combined, extState.disabledAgentIds, {
      includeNative: true,
      availableSkillNames,
      connectedMcpServers: connectedMcpSet,
    });
  }, [nativeAgents, extState.importedAgents, scan, extState.disabledAgentIds, mergedSkills.records, nativeMcp]);

  const mergedCommands = useMemo(() => {
    const fromScan = (scan?.commands || []).map((c) =>
      parseCommandRecord({
        filePath: c.path,
        relativePath: c.name,
        rawContent: `---\nname: ${c.name}\ndescription: ${c.description}\n---\n`,
        scope: c.scope,
      })
    );
    const combined = [
      ...(extState.importedCommands || []),
      ...nativeCommands,
      ...fromScan,
    ];
    return mergeAndDeduplicateCommands(combined, extState.disabledCommandIds, {
      includeNative: true,
      skills: mergedSkills.records,
    });
  }, [extState.importedCommands, nativeCommands, scan, extState.disabledCommandIds, mergedSkills.records]);

  const mergedRules = useMemo(() => {
    if (nativeRules.length > 0) return nativeRules;
    return (scan?.rules || []).map((r) =>
      parseRuleRecord({
        filePath: r.path,
        relativePath: r.name,
        rawContent: '',
        layer: r.kind === 'claude-md' ? (r.scope === 'user' ? 'global-claude' : 'project-claude') : (r.scope === 'user' ? 'user-rule' : 'project-rule'),
        scope: r.scope,
      })
    );
  }, [nativeRules, scan]);

  const mergedMcp = useMemo(() => {
    const combined: McpServerConfig[] = [
      ...(extState.importedMcpServers || []),
      ...nativeMcp,
      ...(scan?.mcpServers || []).map((m) =>
        normalizeMcpServerConfig({
          name: m.name,
          transport: m.transport,
          command: m.transport === 'stdio' ? m.commandOrUrl : undefined,
          url: m.transport !== 'stdio' ? m.commandOrUrl : undefined,
          envVarNames: m.envRedacted || [],
          source: m.source,
          scope: 'project',
          trusted: false,
        })
      ),
      ...mcpServers.map((m) =>
        normalizeMcpServerConfig({
          name: m.name,
          transport: m.transport,
          command: m.transport === 'stdio' ? m.url : undefined,
          url: m.transport !== 'stdio' ? m.url : undefined,
          envVarNames: [],
          source: 'studio-config',
          scope: 'custom',
          trusted: false,
        })
      ),
    ];
    return mergeAndDeduplicateMcpServers(combined, extState.disabledMcpIds, extState.trustedMcpIds);
  }, [extState.importedMcpServers, nativeMcp, scan, mcpServers, extState.trustedMcpIds, extState.disabledMcpIds]);

  const mergedPlugins = useMemo(() => {
    const scanNormalized: PluginRecord[] = (scan?.plugins || []).map((p) => {
      const scope: PluginRecord['scope'] =
        p.scope === 'user' ? 'user' : p.scope === 'project' ? 'project' : 'cli';
      return normalizePluginRecord({
        id: p.id || computePluginStableId(p.name, scope, p.path || p.marketplace),
        name: p.name,
        scope,
        path: p.path,
        source: p.path || p.marketplace || 'scan',
        sourceType: p.path ? 'local-dir' : 'cli',
        marketplace: p.marketplace,
        hasSkills: p.hasSkills,
        hasAgents: p.hasAgents,
        hasHooks: p.hasHooks,
        installed: true,
        trusted: false,
        enabled: false,
        active: false,
      });
    });
    const combined: PluginRecord[] = [
      ...(extState.importedPlugins || []),
      ...nativePlugins,
      ...scanNormalized,
    ];
    return mergeAndDeduplicatePlugins(combined, {
      trustedPluginIds: extState.trustedPluginIds,
      enabledPluginIds: extState.enabledPluginIds,
      activePluginIds: extState.activePluginIds,
      binaryStatuses,
    });
  }, [
    extState.importedPlugins,
    nativePlugins,
    scan,
    extState.trustedPluginIds,
    extState.enabledPluginIds,
    extState.activePluginIds,
    binaryStatuses,
  ]);

  const mergedMarketplaces = useMemo(() => {
    const byId = new Map<string, MarketplaceManifest>();
    for (const m of [...(extState.importedMarketplaces || []), ...nativeMarketplaces]) {
      byId.set(m.id, m);
    }
    return Array.from(byId.values());
  }, [extState.importedMarketplaces, nativeMarketplaces]);

  // Sync live state to shared unified runtime (ClaudeCodeTerminal + Automatic CLI)
  useEffect(() => {
    onSyncNativeRuntime?.({
      skills: mergedSkills.records,
      agents: mergedAgents,
      commands: mergedCommands,
      hooks: mergedHooks,
      mcpServers: mergedMcp,
      plugins: mergedPlugins,
      marketplaces: mergedMarketplaces,
      rules: mergedRules,
      skillActivationMode: extState.skillActivationMode,
      maxSkillsPerTask: extState.maxSkillsPerTask,
      excludedSkillIds: extState.excludedSkillIds,
      disabledAgentIds: extState.disabledAgentIds,
      disabledCommandIds: extState.disabledCommandIds,
      disabledHookIds: extState.disabledHookIds,
      trustedHookIds: extState.trustedHookIds,
      disabledMcpIds: extState.disabledMcpIds,
      trustedMcpIds: extState.trustedMcpIds,
      trustedPluginIds: extState.trustedPluginIds,
      enabledPluginIds: extState.enabledPluginIds,
      activePluginIds: extState.activePluginIds,
      binaryStatuses,
    });
  }, [
    mergedSkills.records,
    mergedAgents,
    mergedCommands,
    mergedHooks,
    mergedMcp,
    mergedPlugins,
    mergedMarketplaces,
    mergedRules,
    extState.skillActivationMode,
    extState.maxSkillsPerTask,
    extState.excludedSkillIds,
    extState.disabledAgentIds,
    extState.disabledCommandIds,
    extState.disabledHookIds,
    extState.trustedHookIds,
    extState.disabledMcpIds,
    extState.trustedMcpIds,
    extState.trustedPluginIds,
    extState.enabledPluginIds,
    extState.activePluginIds,
    binaryStatuses,
  ]);

  const readiness = useMemo(() => getUnifiedReadinessSummary(unifiedSnap), [unifiedSnap]);

  const connectedMcpNames = useMemo(
    () => mergedMcp.filter((m) => m.status === 'connected').map((m) => m.name),
    [mergedMcp]
  );

  const excludedSkillIdSet = useMemo(
    () => new Set(extState.excludedSkillIds),
    [extState.excludedSkillIds]
  );

  const activeSkillIdSet = useMemo(
    () => new Set(skillActivations.filter((a) => a.active).map((a) => a.skillId)),
    [skillActivations]
  );

  const lifecycleBySkillId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof classifySkillLifecycleState>>();
    for (const s of mergedSkills.records) {
      map.set(
        s.id,
        classifySkillLifecycleState(s, {
          mode: extState.skillActivationMode,
          excludedIds: excludedSkillIdSet,
          activeIds: activeSkillIdSet,
          binaryStatuses,
          connectedMcpServers: connectedMcpNames,
        })
      );
    }
    return map;
  }, [mergedSkills.records, extState.skillActivationMode, excludedSkillIdSet, activeSkillIdSet, binaryStatuses, connectedMcpNames]);

  const discoveryStats = useMemo(
    () =>
      computeSkillDiscoveryStats(mergedSkills.records, {
        scannedRoots: Math.max(1, (localRoot ? 1 : 0) + extState.librarySources.filter((s) => s.enabled).length),
        directoriesSeen: dirsSeen,
        skillFilesFound: Math.max(skillFilesRawCount, mergedSkills.records.length),
        duplicateFilesFound: mergedSkills.duplicateCount,
      }),
    [mergedSkills, dirsSeen, skillFilesRawCount, localRoot, extState.librarySources]
  );

  const lifecycleCounts = useMemo(() => {
    let available = 0;
    let active = 0;
    let blocked = 0;
    let disabled = 0;
    for (const val of lifecycleBySkillId.values()) {
      if (val.state === 'available') available++;
      else if (val.state === 'active') active++;
      else if (val.state === 'blocked') blocked++;
      else if (val.state === 'disabled') disabled++;
    }
    return { available, active, blocked, disabled };
  }, [lifecycleBySkillId]);

  const depReport = useMemo(
    () => buildDependencyReport(mergedSkills.records, binaryStatuses, connectedMcpNames),
    [mergedSkills.records, binaryStatuses, connectedMcpNames]
  );

  const filteredSkills = useMemo(() => {
    const q = skillSearch.trim().toLowerCase();
    return mergedSkills.records.filter((s) => {
      if (sourceFilter === 'imported' && !s.imported) return false;
      if (sourceFilter !== 'all' && sourceFilter !== 'imported' && s.sourceLibrary !== sourceFilter) return false;
      const lc = lifecycleBySkillId.get(s.id)?.state;
      if (compatFilter === 'available' && lc !== 'available' && lc !== 'active') return false;
      if (compatFilter === 'active' && lc !== 'active') return false;
      if (compatFilter === 'blocked' && lc !== 'blocked') return false;
      if (compatFilter === 'disabled' && lc !== 'disabled') return false;
      if (compatFilter === 'enabled' && !s.enabled && lc !== 'available' && lc !== 'active') return false;
      if (compatFilter === 'imported' && !s.imported) return false;
      if (compatFilter === 'local-tools' && s.compatStatus !== 'requires-local-tools') return false;
      if (compatFilter === 'mcp' && s.compatStatus !== 'requires-mcp') return false;
      if (compatFilter === 'broken-refs' && (s.brokenReferences || []).length === 0) return false;
      if (compatFilter === 'issues' && s.compatStatus !== 'error' && s.compatStatus !== 'incompatible' && s.parseErrors.length === 0 && !s.inaccessible && (s.brokenReferences || []).length === 0) return false;
      if (q) {
        const hay = `${s.name} ${s.slug} ${s.description} ${s.category || ''} ${s.relativePath} ${(s.frontmatter.tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [mergedSkills.records, sourceFilter, compatFilter, skillSearch, lifecycleBySkillId]);

  const selectedSkill = useMemo(
    () => mergedSkills.records.find((s) => s.id === selectedSkillId) || null,
    [mergedSkills.records, selectedSkillId]
  );

  const normalizePathKey = (p: string) =>
    p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

  const handleBrowseLibraryDir = async (dirPath = '') => {
    if (!bridge.connected) {
      onToast('Connect the Local Companion Bridge to browse local folders.', 'info');
      return;
    }
    setBrowseOpen(true);
    setBrowseLoading(true);
    try {
      const data = await bridgeBrowseDirs(bridge, dirPath);
      setBrowsePath(data.currentPath || '');
      setBrowseParent(data.parentPath || '');
      setBrowseEntries(data.entries || []);
      if (data.approvedRoots) onApprovedRootsChange?.(data.approvedRoots);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to browse folder.', 'error');
    } finally {
      setBrowseLoading(false);
    }
  };

  const handleCancelDeepScan = () => {
    scanAbortRef.current?.abort();
  };

  // Run deep recursive scan across workspace root + all configured library sources (with progress, cancel, resume)
  const runDeepLibraryScan = async (
    specificSource?: ExtensionLibrarySource,
    overrideTargets?: Array<{ path: string; kind: SkillSourceLibrary; label: string; id?: string }>
  ) => {
    if (!bridge.connected) {
      onToast('Connect the Local Companion Bridge to recursively scan extension libraries.', 'info');
      return;
    }
    const targets: Array<{ path: string; kind: SkillSourceLibrary; label: string; id?: string }> = [];
    if (overrideTargets && overrideTargets.length > 0) {
      targets.push(...overrideTargets);
    } else if (specificSource) {
      targets.push({ path: specificSource.path, kind: specificSource.kind, label: specificSource.label, id: specificSource.id });
    } else {
      if (localRoot) {
        targets.push({ path: localRoot, kind: 'claude-project', label: 'Workspace' });
      }
      for (const s of extState.librarySources) {
        if (s.enabled) targets.push({ path: s.path, kind: s.kind, label: s.label, id: s.id });
      }
    }
    if (targets.length === 0) {
      onToast('Add a library folder (or open a local workspace) first.', 'info');
      return;
    }

    const controller = new AbortController();
    scanAbortRef.current = controller;
    setDeepScanning(true);

    let totalDirs = 0;
    let totalSkillFiles = 0;
    let totalParsed = 0;
    let totalErrors = 0;
    let totalSymlinksSkipped = 0;
    let totalInaccessible = 0;
    const failedSources: Array<{ path: string; kind: SkillSourceLibrary; label: string; id?: string; error: string }> = [];
    const allSkills: SkillRecord[] = [];
    const allAgents: AgentRecord[] = [];
    const allCommands: SlashCommandRecord[] = [];
    const allHooks: HookRecord[] = [];
    const allRules: RuleRecord[] = [];
    const allMcp: McpServerConfig[] = [];
    const allPlugins: PluginRecord[] = [];
    const allMarketplaces: MarketplaceManifest[] = [];
    const updatedSourceCounts = new Map<string, number>();
    const isPartial = Boolean(specificSource || (overrideTargets && overrideTargets.length > 0));

    setScanProgress({
      active: true,
      currentSource: targets[0].label,
      completedSources: 0,
      totalSources: targets.length,
      dirsSeen: 0,
      skillFilesFound: 0,
      parsedOk: 0,
      errors: 0,
      failedSources: [],
    });

    try {
      for (let i = 0; i < targets.length; i++) {
        if (controller.signal.aborted) break;
        const t = targets[i];
        setScanProgress({
          active: true,
          currentSource: t.label,
          completedSources: i,
          totalSources: targets.length,
          dirsSeen: totalDirs,
          skillFilesFound: totalSkillFiles,
          parsedOk: totalParsed,
          errors: totalErrors,
          failedSources,
          symlinkSkipped: totalSymlinksSkipped,
          inaccessibleCount: totalInaccessible,
        });
        try {
          const res = await bridgeScanExtLibrary(
            bridge,
            {
              root: t.path,
              sourceLibrary: t.kind,
              maxDepth: 10,
              maxFiles: 2500,
            },
            { signal: controller.signal, timeoutMs: 60000 }
          );
          totalDirs += res.directoriesSeen;
          totalSkillFiles += res.skillFiles.length;
          totalSymlinksSkipped += res.symlinkSkippedCount || 0;
          totalInaccessible += res.inaccessibleCount || 0;
          if (t.id) updatedSourceCounts.set(t.id, res.skillFiles.length);

          for (const sf of res.skillFiles) {
            const rec = parseSkillRecord(sf, t.kind, t.label, {
              imported: extState.importedSkills.some(
                (imp) => normalizePathKey(imp.filePath) === normalizePathKey(sf.filePath)
              ),
              enabled: false,
              sourceRoot: res.root || t.path,
            });
            allSkills.push(rec);
            if (rec.inaccessible || rec.parseErrors.length > 0) totalErrors++;
            else totalParsed++;
          }
          for (const af of res.agentFiles) {
            allAgents.push(
              parseAgentRecord({
                filePath: af.filePath,
                relativePath: af.relativePath,
                rawContent: af.rawContent,
                scope: t.kind === 'claude-global' ? 'user' : t.kind === 'claude-project' ? 'project' : 'library',
              })
            );
          }
          for (const cf of res.commandFiles) {
            allCommands.push(
              parseCommandRecord({
                filePath: cf.filePath,
                relativePath: cf.relativePath,
                rawContent: cf.rawContent,
                scope: t.kind === 'claude-global' ? 'user' : 'project',
                sourceLabel: t.label,
                mtimeMs: cf.mtimeMs,
              })
            );
          }
          allHooks.push(
            ...normalizeHookRecords(
              res.hooks,
              new Set(extState.disabledHookIds),
              new Set(extState.trustedHookIds)
            )
          );
          for (const rf of res.ruleFiles) {
            allRules.push(
              parseRuleRecord({
                filePath: rf.filePath,
                relativePath: rf.relativePath,
                rawContent: rf.rawContent,
                layer: rf.layer,
                scope: t.kind === 'claude-global' ? 'user' : 'project',
              })
            );
          }
          for (const mc of res.mcpServers) {
            allMcp.push(normalizeMcpServerConfig(mc));
          }
          for (const pl of res.plugins) {
            allPlugins.push(
              normalizePluginRecord({
                ...pl,
                id: pl.id || computePluginStableId(pl.name, pl.scope, pl.path || t.path),
                source: pl.path || t.path,
                sourceType: pl.path ? 'local-dir' : 'manual',
                installed: true,
                enabled: false,
                trusted: false,
                active: false,
              })
            );
          }
          for (const mk of res.marketplaces || []) {
            const parsedMk = parseMarketplaceManifestJson(JSON.stringify(mk.raw || {}), {
              sourcePath: mk.sourcePath,
            });
            if (parsedMk.marketplace) allMarketplaces.push(parsedMk.marketplace);
          }
        } catch (err) {
          if (controller.signal.aborted) break;
          const msg = err instanceof Error ? err.message : 'Scan error';
          totalErrors++;
          failedSources.push({ ...t, error: msg });
          onToast(`Scan skipped "${t.label}": ${msg}`, 'error');
        }
      }

      const targetRootKeys = new Set(targets.map((t) => normalizePathKey(t.path)));
      if (isPartial) {
        setDiscoveredSkills((prev) => [
          ...prev.filter((s) => {
            const dk = normalizePathKey(s.sourceRoot || s.dirPath);
            for (const tk of targetRootKeys) {
              if (dk === tk || dk.startsWith(tk + '/')) return false;
            }
            return true;
          }),
          ...allSkills,
        ]);
      } else {
        setDiscoveredSkills(allSkills);
        setNativeAgents(allAgents);
        setNativeCommands(allCommands);
        setNativeHooks(allHooks);
        setNativeRules(allRules);
        setNativeMcp(allMcp);
        setNativePlugins(allPlugins);
        setNativeMarketplaces(allMarketplaces);
      }

      setDirsSeen((prev) => (isPartial ? prev + totalDirs : totalDirs));
      setSkillFilesRawCount((prev) => (isPartial ? Math.max(prev, allSkills.length) : totalSkillFiles));

      if (updatedSourceCounts.size > 0) {
        updateExtState((prev) => ({
          ...prev,
          librarySources: prev.librarySources.map((s) =>
            updatedSourceCounts.has(s.id)
              ? { ...s, lastScannedAt: Date.now(), lastSkillCount: updatedSourceCounts.get(s.id) }
              : s
          ),
        }));
      }

      const canceled = controller.signal.aborted;
      setScanProgress({
        active: false,
        canceled,
        currentSource: canceled ? 'Canceled' : failedSources.length > 0 ? 'Completed with errors' : 'Completed',
        completedSources: targets.length - failedSources.length,
        totalSources: targets.length,
        dirsSeen: totalDirs,
        skillFilesFound: totalSkillFiles,
        parsedOk: totalParsed,
        errors: totalErrors,
        failedSources,
        symlinkSkipped: totalSymlinksSkipped,
        inaccessibleCount: totalInaccessible,
        completedAt: Date.now(),
      });

      if (canceled) {
        onToast(`Scan canceled after discovering ${allSkills.length} SKILL.md file(s).`, 'info');
      } else if (failedSources.length > 0) {
        onToast(
          `Scanned ${allSkills.length} SKILL.md file(s); ${failedSources.length} source(s) failed — click Resume Failed to retry.`,
          'error'
        );
      } else {
        onToast(`Discovered ${allSkills.length} SKILL.md file(s) across ${totalDirs} directories.`, 'success');
      }
      if (!canceled) onRescan();
    } finally {
      scanAbortRef.current = null;
      setDeepScanning(false);
    }
  };

  const handleAddLibrarySource = async () => {
    const cleanPath = newSourcePath.trim();
    if (!cleanPath) {
      onToast('Enter or browse to a local skills folder path.', 'info');
      return;
    }
    setPathValidationMsg(null);
    let resolvedPath = cleanPath;

    if (bridge.connected) {
      setValidatingPath(true);
      try {
        // Validate exists, isDirectory, readable, not system root, and approve into approved-roots.json
        const check = await bridgeValidateExtPath(bridge, cleanPath, true);
        if (!check.ok) {
          setPathValidationMsg({ ok: false, text: check.error || 'Folder validation failed.' });
          onToast(check.error || 'Folder validation failed.', 'error');
          return;
        }
        resolvedPath = check.resolvedPath || cleanPath;
        if (Array.isArray((check as { approvedRoots?: string[] }).approvedRoots)) {
          onApprovedRootsChange?.((check as { approvedRoots?: string[] }).approvedRoots!);
        }
        const est = check.skillCountEstimate ? ` (~${check.skillCountEstimate} top-level skill(s))` : '';
        setPathValidationMsg({ ok: true, text: `Approved & verified${est}` });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not validate folder.';
        setPathValidationMsg({ ok: false, text: msg });
        onToast(msg, 'error');
        return;
      } finally {
        setValidatingPath(false);
      }
    }

    const label = newSourceLabel.trim() || newSourceKind.toUpperCase();
    const existsAlready = extState.librarySources.some(
      (s) => normalizePathKey(s.path) === normalizePathKey(resolvedPath)
    );
    if (existsAlready) {
      onToast('That library folder is already in your configured list.', 'info');
      return;
    }
    const src: ExtensionLibrarySource = {
      id: `src_${Date.now()}`,
      label,
      path: resolvedPath,
      kind: newSourceKind,
      enabled: true,
    };
    updateExtState((prev) => ({
      ...prev,
      librarySources: [...prev.librarySources, src],
    }));
    setNewSourceLabel('');
    setNewSourcePath('');
    setBrowseOpen(false);
    setShowAddSource(false);
    onToast(
      bridge.connected
        ? `Added & approved "${label}". Click Deep Scan to discover all SKILL.md files.`
        : `Saved "${label}". Connect Companion Bridge to validate and run Deep Scan.`,
      bridge.connected ? 'success' : 'info'
    );
  };

  const handleToggleSkillEnabled = (skill: SkillRecord) => {
    const nextEnabled = !skill.enabled;
    updateExtState((prev) => ({
      ...prev,
      enabledSkillIds: { ...prev.enabledSkillIds, [skill.id]: nextEnabled },
    }));
  };

  const handleToggleExcludeSkill = (skill: SkillRecord) => {
    const isExcluded = excludedSkillIdSet.has(skill.id);
    updateExtState((prev) => ({
      ...prev,
      excludedSkillIds: isExcluded
        ? prev.excludedSkillIds.filter((id) => id !== skill.id)
        : [...prev.excludedSkillIds, skill.id],
    }));
    onToast(
      isExcluded
        ? `"${skill.name}" is available for automatic routing again.`
        : `"${skill.name}" excluded from automatic skill activation.`,
      'info'
    );
  };

  const handleSetActivationMode = (nextMode: SkillActivationMode) => {
    updateExtState((prev) => ({ ...prev, skillActivationMode: nextMode }));
    onToast(`Skill routing mode: ${nextMode}.`, 'info');
  };

  const handleSetMaxSkills = (val: number) => {
    const clamped = Math.min(Math.max(Math.round(val), 1), 8);
    updateExtState((prev) => ({ ...prev, maxSkillsPerTask: clamped }));
  };

  const handleResetSkillPrefs = () => {
    updateExtState((prev) => resetSkillPreferences(prev));
    onToast('Reset skill routing preferences (Automatic, max 3/task, exclusions cleared).', 'success');
  };

  const handleToggleCheckSkill = (skillId: string) => {
    setCheckedSkillIds((prev) => {
      const next = new Set(prev);
      if (next.has(skillId)) next.delete(skillId);
      else next.add(skillId);
      return next;
    });
  };

  const handleImportSkill = async (skill: SkillRecord, mode: SkillImportMode) => {
    if (mode === 'copy') {
      if (!canWriteLocal || !localRoot) {
        onToast('Open a local workspace root via Companion Bridge to copy skills safely.', 'info');
        return;
      }
      try {
        const res = await bridgeImportCopySkill(bridge, {
          sourceRoot: skill.dirPath,
          destRoot: localRoot,
          sourceDir: '.',
          slug: skill.slug,
        });
        const importedRec: SkillRecord = {
          ...skill,
          imported: true,
          importMode: 'copy',
          importedAt: Date.now(),
          filePath: res.skillFile,
          dirPath: res.copiedTo,
          enabled: false, // Never auto-enable on import
        };
        updateExtState((prev) => ({
          ...prev,
          importedSkills: [importedRec, ...prev.importedSkills.filter((x) => x.id !== skill.id)],
          skillImportModes: { ...prev.skillImportModes, [skill.id]: 'copy' },
          enabledSkillIds: { ...prev.enabledSkillIds, [skill.id]: false },
        }));
        const filesNote = res.filesCopied !== undefined ? ` (${res.filesCopied} file(s))` : '';
        onToast(`Copied "${skill.name}" to .tricode/skills/${skill.slug}${filesNote} — disabled until you enable.`, 'success');
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Copy import failed', 'error');
      }
      return;
    }
    // Reference import (preserves original file untouched; never auto-enables)
    const importedRec: SkillRecord = {
      ...skill,
      imported: true,
      importMode: 'reference',
      importedAt: Date.now(),
      enabled: skill.enabled,
    };
    updateExtState((prev) => ({
      ...prev,
      importedSkills: [importedRec, ...prev.importedSkills.filter((x) => x.id !== skill.id)],
      skillImportModes: { ...prev.skillImportModes, [skill.id]: 'reference' },
    }));
    onToast(`Imported "${skill.name}" as reference (original untouched).`, 'success');
  };

  const handleBatchImport = (targetList?: SkillRecord[]) => {
    const selectedFromChecks =
      checkedSkillIds.size > 0
        ? mergedSkills.records.filter((s) => checkedSkillIds.has(s.id))
        : [];
    const list = targetList ?? (selectedFromChecks.length > 0 ? selectedFromChecks : filteredSkills);
    if (list.length === 0) return;
    const validOnly = list.filter((s) => !s.inaccessible);
    const added: SkillRecord[] = validOnly.map((s) => ({
      ...s,
      imported: true,
      importMode: 'reference',
      importedAt: Date.now(),
      enabled: extState.enabledSkillIds[s.id] ?? false, // Never auto-enable batch imports
    }));
    updateExtState((prev) => {
      const map = new Map(prev.importedSkills.map((x) => [x.id, x]));
      const modes = { ...prev.skillImportModes };
      for (const item of added) {
        map.set(item.id, item);
        modes[item.id] = 'reference';
      }
      return { ...prev, importedSkills: Array.from(map.values()), skillImportModes: modes };
    });
    if (checkedSkillIds.size > 0) setCheckedSkillIds(new Set());
    onToast(
      `Imported ${added.length} skill(s) as references${validOnly.length < list.length ? ` (skipped ${list.length - validOnly.length} inaccessible)` : ''} without auto-enabling.`,
      'success'
    );
  };

  const handleExportSkills = (managedOnly = false) => {
    const list = managedOnly ? mergedSkills.records.filter((s) => s.imported) : mergedSkills.records;
    if (list.length === 0) {
      onToast(managedOnly ? 'No imported/managed skills to export yet.' : 'No skills to export yet.', 'info');
      return;
    }
    const json = exportSkillsManifest(list);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = managedOnly ? 'tricode-managed-skills.json' : 'tricode-skills-export.json';
    a.click();
    URL.revokeObjectURL(url);
    onToast(`Exported ${list.length} skill record(s) (secrets excluded).`, 'success');
  };

  const handleCheckDeps = async () => {
    if (!bridge.connected) {
      onToast('Connect the Local Companion Bridge to check local binaries (Blender, FFmpeg, Python, Node).', 'info');
      return;
    }
    setCheckingDeps(true);
    try {
      const statuses = await bridgeCheckDeps(bridge);
      setBinaryStatuses(statuses);
      const avail = Object.entries(statuses).filter(([, v]) => v.available).map(([k]) => k);
      onToast(`Checked local tools: ${avail.join(', ') || 'none found'}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Dependency check failed', 'error');
    } finally {
      setCheckingDeps(false);
    }
  };

  const handleProbeMcp = async (srv: McpServerConfig) => {
    if (!srv.trusted) {
      onToast(`Click "Trust" on MCP server "${srv.name}" before connecting.`, 'info');
      return;
    }
    if (!srv.enabled) {
      onToast(`Enable MCP server "${srv.name}" before connecting.`, 'info');
      return;
    }
    if (!bridge.connected) {
      onToast('Connect the Local Companion Bridge to establish live MCP sessions.', 'info');
      return;
    }
    setProbingMcpId(srv.id);
    try {
      const res = await bridgeProbeMcp(bridge, {
        serverId: srv.id,
        trusted: true,
        transport: srv.transport,
        command: srv.command,
        args: srv.args,
        url: srv.url,
        root: localRoot,
      });
      const updated = applyMcpProbeResult(srv, res);
      setNativeMcp((prev) =>
        prev.some((x) => x.id === srv.id) ? prev.map((x) => (x.id === srv.id ? updated : x)) : [...prev, updated]
      );
      updateMcpServerInRuntime(updated);
      onToast(
        res.ok
          ? `MCP "${srv.name}" connected (${updated.tools.length} tool(s), ${updated.resources.length} resource(s), ${updated.prompts.length} prompt(s)).`
          : `MCP "${srv.name}": ${res.error || 'failed'}`,
        res.ok ? 'success' : 'error'
      );
    } finally {
      setProbingMcpId(null);
    }
  };

  const handleDisconnectMcp = async (srv: McpServerConfig) => {
    if (bridge.connected) {
      await bridgeDisconnectMcp(bridge, { serverId: srv.id, command: srv.command }).catch(() => undefined);
    }
    const updated: McpServerConfig = {
      ...srv,
      status: srv.trusted ? 'disconnected' : 'untrusted',
      healthStatus: undefined,
      sessionId: undefined,
    };
    setNativeMcp((prev) =>
      prev.some((x) => x.id === srv.id) ? prev.map((x) => (x.id === srv.id ? updated : x)) : [...prev, updated]
    );
    updateMcpServerInRuntime(updated);
    onToast(`Disconnected MCP server "${srv.name}".`, 'info');
  };

  const handleImportMcpJson = () => {
    const parsed = parseMcpJsonConfig(importMcpDraft, {
      source: importMcpLabel.trim() || 'Imported .mcp.json',
      scope: importMcpScope,
      imported: true,
    });
    if (parsed.servers.length === 0) {
      setImportMcpFeedback(parsed.errors[0] || 'No MCP servers found in JSON.');
      return;
    }
    updateExtState((prev) => {
      const existingIds = new Set((prev.importedMcpServers || []).map((s) => s.id));
      const fresh = parsed.servers.filter((s) => !existingIds.has(s.id));
      return {
        ...prev,
        importedMcpServers: [...(prev.importedMcpServers || []), ...fresh],
      };
    });
    const note = parsed.redactedKeys.length > 0 ? ` Secret keys redacted: ${parsed.redactedKeys.join(', ')}.` : '';
    const errNote = parsed.errors.length > 0 ? ` (${parsed.errors.length} skipped)` : '';
    setImportMcpFeedback(`Imported ${parsed.servers.length} server(s) as Untrusted.${note}${errNote}`);
    onToast(`Imported ${parsed.servers.length} MCP server(s) as Untrusted.`, 'success');
  };

  const handleAddMcpServer = () => {
    const name = newMcpName.trim();
    const target = newMcpCommandOrUrl.trim();
    if (!name || !target) {
      onToast('Enter both a server name and command or URL.', 'info');
      return;
    }
    const args = newMcpTransport === 'stdio' ? newMcpArgs.trim().split(/\s+/).filter(Boolean) : undefined;
    const srv = normalizeMcpServerConfig({
      name,
      transport: newMcpTransport,
      command: newMcpTransport === 'stdio' ? target : undefined,
      args,
      url: newMcpTransport !== 'stdio' ? target : undefined,
      source: 'studio-config',
      scope: newMcpScope,
      trusted: false,
      imported: true,
      importedAt: Date.now(),
    });
    updateExtState((prev) => ({
      ...prev,
      importedMcpServers: [...(prev.importedMcpServers || []).filter((s) => s.id !== srv.id), srv],
    }));
    setNewMcpName('');
    setNewMcpCommandOrUrl('');
    setNewMcpArgs('');
    setShowAddMcp(false);
    onToast(`Added MCP server "${srv.name}" as Untrusted. Click Trust before connecting.`, 'success');
  };

  const handleExportMcpJson = () => {
    const mcpServersObj: Record<string, Record<string, unknown>> = {};
    for (const s of mergedMcp) {
      mcpServersObj[s.name] = {
        type: s.transport,
        ...(s.command ? { command: s.command } : {}),
        ...(s.args?.length ? { args: s.args } : {}),
        ...(s.cwd ? { cwd: s.cwd } : {}),
        ...(s.url ? { url: s.url } : {}),
        ...(s.envVarNames.length > 0 ? { env: Object.fromEntries(s.envVarNames.map((k) => [k, '[REDACTED]'])) } : {}),
        ...(s.headersRedacted?.length ? { headers: Object.fromEntries(s.headersRedacted.map((k) => [k, '[REDACTED]'])) } : {}),
        ...(s.unknownKeys || {}),
      };
    }
    const blob = new Blob([JSON.stringify({ mcpServers: mcpServersObj }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tricode-mcp-sanitized.json';
    a.click();
    URL.revokeObjectURL(url);
    onToast('Exported sanitized MCP configuration (credential values stripped).', 'success');
  };

  const handleValidateMcp = (srv: McpServerConfig) => {
    const res = validateMcpServerConfig(srv);
    const messages = res.errors || [];
    setMcpValidationById((prev) => ({
      ...prev,
      [srv.id]: {
        ok: res.valid,
        messages: messages.length > 0 ? messages : [`Configuration valid (${res.compatStatus}).`],
      },
    }));
    setExpandedMcpId(srv.id);
    onToast(res.valid ? `MCP "${srv.name}" passed validation.` : `MCP "${srv.name}" has validation issues.`, res.valid ? 'success' : 'error');
  };

  const handleDeleteImportedMcp = (srv: McpServerConfig) => {
    updateExtState((prev) => ({
      ...prev,
      importedMcpServers: (prev.importedMcpServers || []).filter((s) => s.id !== srv.id),
      trustedMcpIds: prev.trustedMcpIds.filter((id) => id !== srv.id),
      disabledMcpIds: prev.disabledMcpIds.filter((id) => id !== srv.id),
    }));
    setNativeMcp((prev) => prev.filter((s) => s.id !== srv.id));
    onToast(`Removed imported MCP copy "${srv.name}". Original files were not modified.`, 'info');
  };

  const handleTestMcpTool = async (qualifiedName: string) => {
    let parsedArgs: Record<string, unknown> = {};
    try {
      const val = JSON.parse(mcpTestArgsDraft || '{}');
      if (val && typeof val === 'object' && !Array.isArray(val)) parsedArgs = val as Record<string, unknown>;
    } catch {
      setMcpTestResult({ ok: false, text: 'Arguments must be valid JSON object.' });
      return;
    }
    setTestingMcpTool(true);
    setMcpTestResult(null);
    try {
      const res = await executeUnifiedMcpTool({
        origin: 'terminal',
        qualifiedToolName: qualifiedName,
        args: parsedArgs,
        transport: {
          callTool: async (server, toolName, toolArgs, signal) => {
            if (bridge.connected) {
              return bridgeCallMcpTool(
                bridge,
                {
                  serverId: server.id,
                  trusted: server.trusted,
                  transport: server.transport,
                  command: server.command,
                  argsList: server.args,
                  url: server.url,
                  sessionId: server.sessionId,
                  root: localRoot || bridge.cwd,
                  toolName,
                  args: toolArgs,
                },
                signal
              );
            }
            if (server.transport === 'stdio' || !server.url) {
              return { ok: false, isError: true, error: 'Connect Local Companion Bridge to invoke this MCP server.' };
            }
            const r = await fetch('/api/mcp/call', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ trusted: server.trusted, url: server.url, toolName, args: toolArgs, sessionId: server.sessionId }),
              signal,
            });
            const data = await r.json().catch(() => ({ ok: false, isError: true, error: 'Invalid response' }));
            return {
              ok: Boolean(data.ok),
              isError: Boolean(data.isError ?? !data.ok),
              content: data.content,
              structuredContent: data.structuredContent,
              error: data.error,
            };
          },
        },
      });
      setMcpTestResult({ ok: res.ok, text: res.output || res.log.error || res.log.status });
    } finally {
      setTestingMcpTool(false);
    }
  };

  const handleInspectMcpResource = async (srv: McpServerConfig, uri: string) => {
    if (!bridge.connected) {
      onToast('Connect the Local Companion Bridge to read MCP resources.', 'info');
      return;
    }
    const res = await bridgeReadMcpResource(bridge, {
      serverId: srv.id,
      trusted: srv.trusted,
      transport: srv.transport,
      url: srv.url,
      sessionId: srv.sessionId,
      uri,
    });
    const text = res.ok
      ? (res.contents || []).map((c) => c.text || `[${c.mimeType || 'binary'}] ${c.uri}`).join('\n') || '(empty resource)'
      : `Error: ${res.error || 'failed'}`;
    setMcpResourcePreview((prev) => ({ ...prev, [`${srv.id}:${uri}`]: text.slice(0, 600) }));
  };

  const handleInspectMcpPrompt = async (srv: McpServerConfig, name: string) => {
    if (!bridge.connected) {
      onToast('Connect the Local Companion Bridge to inspect MCP prompts.', 'info');
      return;
    }
    const res = await bridgeGetMcpPrompt(bridge, {
      serverId: srv.id,
      trusted: srv.trusted,
      transport: srv.transport,
      url: srv.url,
      sessionId: srv.sessionId,
      name,
    });
    const text = res.ok
      ? (res.messages || []).map((m) => `${m.role}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`).join('\n') || res.description || '(empty prompt)'
      : `Error: ${res.error || 'failed'}`;
    setMcpPromptPreview((prev) => ({ ...prev, [`${srv.id}:${name}`]: text.slice(0, 600) }));
  };

  // Legacy creator & CLI plugin handlers (preserved verbatim)
  const handleCreateSkill = async () => {
    const clean = newSkillName.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    if (!clean) return;
    if (!canWriteLocal || !localRoot) {
      onToast('Open a local folder via Companion Bridge to create .claude/skills files.', 'info');
      return;
    }
    const relPath = `.claude/skills/${clean}/SKILL.md`;
    const starter = `---\nname: ${clean}\ndescription: Describe when Claude should invoke ${clean}.\n---\n\n# ${clean}\n\nInstructions for the agent go here.\n`;
    try {
      await bridgeWriteFile(bridge, relPath, starter, localRoot);
      setNewSkillName('');
      onOpenFileInEditor(relPath, starter);
      onRescan();
      onToast(`Created ${relPath}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to create skill', 'error');
    }
  };

  const handleDeleteSkill = async (skill: SkillRecord) => {
    if (!canWriteLocal || !localRoot) return;
    if (!skill.dirPath.startsWith(localRoot)) {
      onToast('Original external library skills are never deleted by TriCode Studio.', 'info');
      return;
    }
    const rel = skill.dirPath.slice(localRoot.length).replace(/^[\\/]+/, '').replace(/\\/g, '/');
    try {
      await bridgeDeleteEntry(bridge, rel, localRoot);
      onRescan();
      onToast(`Deleted ${skill.name}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed', 'error');
    }
  };

  const handleCreateAgent = async () => {
    const clean = newAgentName.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    if (!clean) return;
    if (!canWriteLocal || !localRoot) {
      onToast('Open a local folder via Companion Bridge to create .claude/agents files.', 'info');
      return;
    }
    const relPath = `.claude/agents/${clean}.md`;
    const starter = `---\nname: ${clean}\ndescription: Specialized subagent for ${clean} tasks.\ntools: Read, Grep, Glob\nmodel: inherit\n---\n\nYou are the ${clean} subagent. Focus strictly on this role and report concise findings.\n`;
    try {
      await bridgeWriteFile(bridge, relPath, starter, localRoot);
      setNewAgentName('');
      onOpenFileInEditor(relPath, starter);
      onRescan();
      onToast(`Created ${relPath}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to create agent', 'error');
    }
  };

  const handleScaffoldPlugin = async () => {
    const clean = newPluginName.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    if (!clean) return;
    if (!canWriteLocal || !localRoot) {
      onToast('Open a local folder via Companion Bridge to scaffold a plugin.', 'info');
      return;
    }
    const manifestPath = `.claude/plugins/${clean}/.claude-plugin/plugin.json`;
    const manifest = JSON.stringify({ name: clean, version: '0.1.0', description: `${clean} plugin for Claude Code & TriCode Studio` }, null, 2);
    const skillPath = `.claude/plugins/${clean}/skills/${clean}/SKILL.md`;
    const skill = `---\nname: ${clean}\ndescription: Starter skill bundled in ${clean} plugin.\n---\n\n# ${clean}\n`;
    try {
      await bridgeWriteFile(bridge, manifestPath, manifest, localRoot);
      await bridgeWriteFile(bridge, skillPath, skill, localRoot);
      setNewPluginName('');
      onOpenFileInEditor(manifestPath, manifest);
      onRescan();
      onToast(`Scaffolded plugin .claude/plugins/${clean}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to scaffold plugin', 'error');
    }
  };

  const runPluginCmd = async (
    action: 'list' | 'validate' | 'enable' | 'disable' | 'install' | 'uninstall' | 'update' | 'marketplace',
    extra?: { target?: string; subAction?: 'list' | 'add' | 'remove' | 'update' }
  ) => {
    if (!bridge.connected) {
      onToast('Connect the Local Companion Bridge to run claude plugin commands.', 'info');
      return;
    }
    setPluginOutput(`Running claude plugin ${action}...`);
    const res = await bridgePluginAction(bridge, { action, scope: pluginScope, ...extra });
    setPluginOutput(res.ok ? res.stdout || 'OK' : `Error: ${res.error || res.stdout || 'failed'}`);
    onToast(res.ok ? `Plugin ${action} succeeded` : `Plugin ${action} failed`, res.ok ? 'success' : 'error');
    if (res.ok) onRescan();
  };

  const handleImportPluginJson = () => {
    const label = importPluginLabel.trim() || 'Imported plugin.json';
    const parsed = parsePluginManifestJson(importPluginDraft, {
      scope: importPluginScope,
      source: label,
      sourceType: 'manual',
      imported: true,
    });
    if (!parsed.plugin) {
      const msg = parsed.errors.join(' ') || 'Failed to parse plugin JSON.';
      setImportPluginFeedback(msg);
      onToast(msg, 'error');
      return;
    }
    const plugin = parsed.plugin;
    updateExtState((prev) => ({
      ...prev,
      importedPlugins: [plugin, ...(prev.importedPlugins || []).filter((x) => x.id !== plugin.id)],
      trustedPluginIds: prev.trustedPluginIds.filter((id) => id !== plugin.id),
      enabledPluginIds: prev.enabledPluginIds.filter((id) => id !== plugin.id),
      activePluginIds: (prev.activePluginIds || []).filter((id) => id !== plugin.id),
    }));
    recordPluginLogInRuntime({
      id: `plglog_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      pluginId: plugin.id,
      pluginName: plugin.name,
      pluginVersion: plugin.version,
      action: 'import',
      origin: 'terminal',
      status: plugin.compatStatus === 'invalid' ? 'error' : 'ok',
      detail: `Imported as untrusted/inactive (sk:${plugin.skillCount} cmd:${plugin.commandCount} ag:${plugin.agentCount} hk:${plugin.hookCount} mcp:${plugin.mcpCount})`,
      timestamp: Date.now(),
    });
    const note = parsed.errors.length
      ? `Imported "${plugin.name}" with validation errors: ${parsed.errors.join('; ')}`
      : `Imported "${plugin.name}" as Untrusted / Inactive. Review details, Trust, enable, then Activate.`;
    setImportPluginFeedback(note);
    onToast(note, parsed.errors.length ? 'error' : 'success');
  };

  const handleImportPluginZip = async (file: File) => {
    try {
      const zip = await JSZip.loadAsync(file);
      const entryList: Array<{ name: string; size?: number; isSymlink?: boolean }> = [];
      zip.forEach((relPath, zipObj) => {
        if (zipObj.dir) return;
        const internal = zipObj as unknown as { _data?: { uncompressedSize?: number }; unixPermissions?: number | null };
        const isSymlink = typeof internal.unixPermissions === 'number' && (internal.unixPermissions & 0o170000) === 0o120000;
        entryList.push({ name: relPath, size: internal._data?.uncompressedSize || 0, isSymlink });
      });
      const safety = validatePluginArchiveEntries(entryList);
      if (!safety.ok) {
        const msg = `Archive rejected: ${safety.errors.slice(0, 3).join('; ')}`;
        setImportPluginFeedback(msg);
        onToast(msg, 'error');
        return;
      }

      const fileNames = entryList.map((e) => e.name.replace(/\\/g, '/'));
      const manifestEntry =
        fileNames.find((n) => /(^|\/)\.claude-plugin\/plugin\.json$/i.test(n)) ||
        fileNames.find((n) => /(^|\/)plugin\.json$/i.test(n));
      if (!manifestEntry) {
        const msg = 'No .claude-plugin/plugin.json or plugin.json found inside archive.';
        setImportPluginFeedback(msg);
        onToast(msg, 'error');
        return;
      }
      const prefix = manifestEntry
        .replace(/\.claude-plugin\/plugin\.json$/i, '')
        .replace(/plugin\.json$/i, '');

      const manifestText = await zip.file(manifestEntry)!.async('string');
      let manifestRaw: Record<string, unknown>;
      try {
        manifestRaw = JSON.parse(manifestText) as Record<string, unknown>;
      } catch {
        setImportPluginFeedback('Invalid JSON in archive plugin.json.');
        onToast('Invalid JSON in archive plugin.json.', 'error');
        return;
      }

      const bundle: PluginComponentBundle = { skills: [], commands: [], agents: [] };
      for (const name of fileNames) {
        if (prefix && !name.startsWith(prefix)) continue;
        const rel = prefix ? name.slice(prefix.length) : name;
        const zf = zip.file(name);
        if (!zf) continue;
        const skillMatch = rel.match(/^skills\/([^/]+)\/SKILL\.md$/i);
        if (skillMatch) {
          bundle.skills!.push({ name: skillMatch[1], relativePath: rel, rawContent: await zf.async('string') });
          continue;
        }
        const cmdMatch = rel.match(/^commands\/(.+)\.md$/i);
        if (cmdMatch) {
          bundle.commands!.push({ name: cmdMatch[1].replace(/\//g, ':'), relativePath: rel, rawContent: await zf.async('string') });
          continue;
        }
        const agMatch = rel.match(/^agents\/(.+)\.md$/i);
        if (agMatch) {
          bundle.agents!.push({ name: agMatch[1].replace(/\//g, '-'), relativePath: rel, rawContent: await zf.async('string') });
          continue;
        }
        if (/^hooks\/hooks\.json$/i.test(rel)) {
          try {
            bundle.hooksJson = JSON.parse(await zf.async('string')) as Record<string, unknown>;
          } catch {
            // ignore malformed hooks json; reported during validation
          }
          continue;
        }
        if (/^\.mcp\.json$/i.test(rel)) {
          try {
            bundle.mcpJson = JSON.parse(await zf.async('string')) as Record<string, unknown>;
          } catch {
            // ignore malformed mcp json
          }
        }
      }

      const pName = typeof manifestRaw.name === 'string' && manifestRaw.name.trim()
        ? manifestRaw.name.trim()
        : file.name.replace(/\.zip$/i, '');
      const source = `archive:${file.name}`;
      const plugin = normalizePluginRecord({
        id: computePluginStableId(pName, importPluginScope, source),
        name: pName,
        scope: importPluginScope,
        source,
        sourceType: 'archive',
        manifestRaw,
        bundle,
        installed: true,
        trusted: false,
        enabled: false,
        active: false,
        managedCopy: true,
        imported: true,
        importedAt: Date.now(),
      });

      updateExtState((prev) => ({
        ...prev,
        importedPlugins: [plugin, ...(prev.importedPlugins || []).filter((x) => x.id !== plugin.id)],
        trustedPluginIds: prev.trustedPluginIds.filter((id) => id !== plugin.id),
        enabledPluginIds: prev.enabledPluginIds.filter((id) => id !== plugin.id),
        activePluginIds: (prev.activePluginIds || []).filter((id) => id !== plugin.id),
      }));
      recordPluginLogInRuntime({
        id: `plglog_zip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        pluginId: plugin.id,
        pluginName: plugin.name,
        pluginVersion: plugin.version,
        action: 'import',
        origin: 'terminal',
        status: 'ok',
        detail: `Imported archive ${file.name} as untrusted/inactive (sk:${plugin.skillCount} cmd:${plugin.commandCount} ag:${plugin.agentCount} hk:${plugin.hookCount} mcp:${plugin.mcpCount})`,
        timestamp: Date.now(),
      });
      const msg = `Imported archive "${plugin.name}" safely (Untrusted / Inactive).`;
      setImportPluginFeedback(msg);
      onToast(msg, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to read ZIP archive.';
      setImportPluginFeedback(msg);
      onToast(msg, 'error');
    }
  };

  const handleImportMarketplaceJson = () => {
    const parsed = parseMarketplaceManifestJson(importMarketplaceDraft, { sourcePath: 'manual:marketplace.json' });
    if (!parsed.marketplace) {
      const msg = parsed.errors.join(' ') || 'Invalid marketplace.json.';
      setImportMarketplaceFeedback(msg);
      onToast(msg, 'error');
      return;
    }
    const mk = parsed.marketplace;
    updateExtState((prev) => ({
      ...prev,
      importedMarketplaces: [mk, ...(prev.importedMarketplaces || []).filter((x) => x.id !== mk.id)],
    }));
    const msg = `Loaded marketplace "${mk.name}" (${mk.plugins.length} listing${mk.plugins.length === 1 ? '' : 's'}). Nothing was installed or activated automatically.`;
    setImportMarketplaceFeedback(msg);
    onToast(msg, parsed.errors.length ? 'info' : 'success');
  };

  const handleRegisterMarketplaceListing = (entry: MarketplacePluginEntry, marketplaceName: string) => {
    const sourceStr = typeof entry.source === 'string' ? entry.source : JSON.stringify(entry.source);
    const id = computePluginStableId(entry.name, 'marketplace', `${marketplaceName}:${sourceStr}`);
    const rec = normalizePluginRecord({
      id,
      name: entry.name,
      scope: 'marketplace',
      source: sourceStr,
      sourceType: 'marketplace',
      marketplace: marketplaceName,
      manifestRaw: {
        name: entry.name,
        ...(entry.version ? { version: entry.version } : {}),
        ...(entry.description ? { description: entry.description } : {}),
        ...(entry.author ? { author: entry.author } : {}),
        ...(entry.homepage ? { homepage: entry.homepage } : {}),
        ...(entry.repository ? { repository: entry.repository } : {}),
        ...(entry.license ? { license: entry.license } : {}),
      },
      installed: false,
      trusted: false,
      enabled: false,
      active: false,
      imported: true,
      importedAt: Date.now(),
    });
    updateExtState((prev) => ({
      ...prev,
      importedPlugins: [rec, ...(prev.importedPlugins || []).filter((x) => x.id !== rec.id)],
    }));
    onToast(`Registered "${entry.name}" listing as Untrusted / Not installed. Use Bridge or bundle/ZIP import to load its files.`, 'info');
  };

  const handleTogglePluginTrust = (p: PluginRecord) => {
    const nextTrust = !p.trusted;
    updateExtState((prev) => ({
      ...prev,
      trustedPluginIds: nextTrust
        ? Array.from(new Set([...prev.trustedPluginIds, p.id]))
        : prev.trustedPluginIds.filter((id) => id !== p.id),
      activePluginIds: nextTrust ? prev.activePluginIds || [] : (prev.activePluginIds || []).filter((id) => id !== p.id),
    }));
    setPluginTrustInRuntime(p.id, nextTrust, 'terminal');
    onToast(nextTrust ? `Trusted plugin "${p.name}". Enable and Activate to register components.` : `Revoked trust for "${p.name}" (deactivated).`, 'info');
  };

  const handleTogglePluginEnabled = (p: PluginRecord) => {
    const nextEnabled = !p.enabled;
    updateExtState((prev) => ({
      ...prev,
      enabledPluginIds: nextEnabled
        ? Array.from(new Set([...prev.enabledPluginIds, p.id]))
        : prev.enabledPluginIds.filter((id) => id !== p.id),
      activePluginIds: nextEnabled ? prev.activePluginIds || [] : (prev.activePluginIds || []).filter((id) => id !== p.id),
    }));
    setPluginEnabledInRuntime(p.id, nextEnabled, 'terminal');
    onToast(nextEnabled ? `Enabled plugin "${p.name}".` : `Disabled plugin "${p.name}" (deactivated).`, 'info');
  };

  const handleTogglePluginActive = (p: PluginRecord) => {
    if (p.active) {
      updateExtState((prev) => ({
        ...prev,
        activePluginIds: (prev.activePluginIds || []).filter((id) => id !== p.id),
      }));
      deactivatePluginInRuntime(p.id, 'terminal');
      onToast(`Deactivated "${p.name}" and unregistered its plugin components.`, 'info');
      return;
    }
    if (!p.trusted) {
      onToast(`Trust "${p.name}" before activating.`, 'error');
      return;
    }
    if (!p.enabled) {
      onToast(`Enable "${p.name}" before activating.`, 'error');
      return;
    }
    if (p.compatStatus === 'invalid') {
      onToast(`Cannot activate invalid plugin "${p.name}". Fix validation errors first.`, 'error');
      return;
    }
    const res = activatePluginInRuntime(p.id, 'terminal');
    if (res.ok) {
      updateExtState((prev) => ({
        ...prev,
        activePluginIds: Array.from(new Set([...(prev.activePluginIds || []), p.id])),
      }));
      onToast(`${p.name}: ${res.reason || 'Activated'} (hooks/MCP remain untrusted until individually approved).`, 'success');
    } else {
      onToast(res.reason || `Failed to activate "${p.name}".`, 'error');
    }
  };

  const handleValidatePlugin = (p: PluginRecord) => {
    const val = validatePluginRecord(p, { binaryStatuses });
    const messages = [
      ...val.errors.map((e) => `Error: ${e}`),
      ...val.warnings.map((w) => `Warning: ${w}`),
      ...val.unsupportedFeatures.map((u) => `Unsupported: ${u}`),
      ...val.executableWarnings.map((x) => `Security: ${x}`),
    ];
    if (messages.length === 0) messages.push('Manifest valid (compatible).');
    setPluginValidationById((prev) => ({
      ...prev,
      [p.id]: { ok: val.valid, messages, compatStatus: val.compatStatus },
    }));
    recordPluginLogInRuntime({
      id: `plglog_val_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      pluginId: p.id,
      pluginName: p.name,
      pluginVersion: p.version,
      action: 'validate',
      origin: 'terminal',
      status: val.valid ? 'ok' : 'error',
      detail: `${val.compatStatus}${val.errors.length ? ` — ${val.errors[0]}` : ''}`,
      timestamp: Date.now(),
    });
    onToast(val.valid ? `${p.name}: ${val.compatStatus}` : `${p.name}: validation failed`, val.valid ? 'success' : 'error');
  };

  const handleExportPlugin = (p: PluginRecord) => {
    const json = buildPluginExportManifest(p);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${normalizeSlug(p.name)}.plugin.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onToast(`Exported sanitized manifest for "${p.name}".`, 'success');
  };

  const handleRemoveImportedPlugin = (p: PluginRecord) => {
    if (p.active) deactivatePluginInRuntime(p.id, 'terminal');
    updateExtState((prev) => ({
      ...prev,
      importedPlugins: (prev.importedPlugins || []).filter((x) => x.id !== p.id),
      trustedPluginIds: prev.trustedPluginIds.filter((id) => id !== p.id),
      enabledPluginIds: prev.enabledPluginIds.filter((id) => id !== p.id),
      activePluginIds: (prev.activePluginIds || []).filter((id) => id !== p.id),
    }));
    onToast(`Removed imported copy of "${p.name}" (original source files untouched).`, 'info');
  };

  const handleClearPluginLogs = () => {
    clearPluginExecutionLogs();
    updateUnifiedRuntime(() => ({ pluginLogs: [] }));
    onToast('Cleared shared plugin execution logs.', 'info');
  };

  const handleOpenHooksEditor = async () => {
    if (!canWriteLocal || !localRoot) {
      onToast('Open a local folder via Companion Bridge to edit .claude/settings.local.json', 'info');
      return;
    }
    try {
      const existing = await bridgeReadFile(bridge, '.claude/settings.local.json', localRoot);
      setHooksDraft(existing);
    } catch {
      setHooksDraft('{\n  "hooks": {}\n}');
    }
    setEditingHooksJson(true);
  };

  const handleSaveHooksJson = async () => {
    if (!canWriteLocal || !localRoot) return;
    try {
      JSON.parse(hooksDraft);
    } catch {
      onToast('Invalid JSON in hooks editor.', 'error');
      return;
    }
    try {
      await bridgeWriteFile(bridge, '.claude/settings.local.json', hooksDraft, localRoot);
      setEditingHooksJson(false);
      onRescan();
      onToast('Saved .claude/settings.local.json hooks', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save hooks', 'error');
    }
  };

  const tabs: Array<{ id: ExtensionSubTab; label: string; icon: React.ReactNode; count?: number }> = [
    { id: 'skills', label: 'Skills', icon: <Sparkles className="h-3 w-3" />, count: discoveryStats.uniqueSkillRecords },
    { id: 'commands', label: 'Cmds', icon: <Terminal className="h-3 w-3" />, count: mergedCommands.length },
    { id: 'agents', label: 'Agents', icon: <Bot className="h-3 w-3" />, count: mergedAgents.length },
    { id: 'hooks', label: 'Hooks', icon: <Webhook className="h-3 w-3" />, count: mergedHooks.length },
    { id: 'rules', label: 'Rules', icon: <BookOpen className="h-3 w-3" />, count: mergedRules.length },
    { id: 'mcp', label: 'MCP', icon: <Cpu className="h-3 w-3" />, count: mergedMcp.length },
    { id: 'plugins', label: 'Plugins', icon: <Package className="h-3 w-3" />, count: mergedPlugins.length },
  ];

  const compatBadgeClass = (status: SkillRecord['compatStatus']) => {
    switch (status) {
      case 'compatible': return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
      case 'partial': return 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30';
      case 'requires-local-tools': return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';
      case 'requires-mcp': return 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30';
      default: return 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30';
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-tc-panel text-tc-text-2">
      {/* Header */}
      <div className="flex items-center justify-between gap-1.5 border-b border-tc-border px-2.5 py-2">
        <div className="min-w-0">
          <div className="truncate text-[10.5px] font-semibold uppercase tracking-wider text-tc-text-2">
            Extensions
          </div>
          <div className="flex items-center gap-1 text-[9.5px]">
            <span
              className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                bridge.connected ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
            <span className={bridge.connected ? 'truncate text-emerald-700 dark:text-emerald-300/90' : 'truncate text-tc-muted'}>
              {bridge.connected
                ? `Connected (${bridge.os || 'local'})`
                : 'Bridge offline'}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {deepScanning ? (
            <button
              type="button"
              onClick={handleCancelDeepScan}
              className="flex items-center gap-1 whitespace-nowrap rounded border border-red-500/40 bg-red-500/15 px-1.5 py-1 text-[10px] font-medium text-red-800 dark:text-red-200 hover:bg-red-500/25"
              title="Cancel ongoing library scan"
            >
              <Square className="h-2.5 w-2.5" />
              <span>Cancel</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void runDeepLibraryScan()}
              disabled={!bridge.connected}
              className="flex items-center gap-1 whitespace-nowrap rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
              title="Recursive scan across Workspace + configured Hermes / Claude libraries"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Deep Scan</span>
            </button>
          )}
          <button
            type="button"
            onClick={onRescan}
            disabled={scanning || !canWriteLocal}
            className="rounded border border-tc-border bg-tc-surface p-1 text-tc-muted hover:border-tc-border-strong hover:text-tc-text disabled:opacity-40"
            title="Quick rescan .claude extensions"
            aria-label="Quick rescan .claude extensions"
          >
            <RefreshCw className={`h-3 w-3 ${scanning ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Inline Bridge disconnected helper bar */}
      {!bridge.connected && (
        <div className="flex items-center justify-between gap-1.5 border-b border-amber-500/20 bg-amber-500/5 px-2.5 py-1.5 text-[9.5px] text-amber-800 dark:text-amber-200">
          <span className="whitespace-nowrap">
            {bridge.token ? 'Bridge offline' : 'Token needed'}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {onRetryBridge && (
              <button
                type="button"
                disabled={retryingBridge}
                onClick={async () => {
                  setRetryingBridge(true);
                  try {
                    await onRetryBridge();
                  } finally {
                    setRetryingBridge(false);
                  }
                }}
                className="rounded border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-medium text-amber-800 dark:text-amber-100 hover:bg-amber-500/25 disabled:opacity-50"
              >
                {retryingBridge ? 'Checking…' : 'Retry'}
              </button>
            )}
            {onOpenBridgeSettings && (
              <button
                type="button"
                onClick={onOpenBridgeSettings}
                className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-[9px] text-tc-text-2 hover:border-tc-border-strong"
              >
                Bridge Setup
              </button>
            )}
          </div>
        </div>
      )}

      {/* Sub-tabs (all 6 original + Commands) */}
      <div className="grid grid-cols-4 gap-1 border-b border-tc-border p-1.5">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`flex items-center justify-center gap-1 rounded px-1 py-1 text-[10px] font-medium transition ${
              subTab === t.id
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 ring-1 ring-emerald-500/30'
                : 'text-tc-muted hover:bg-tc-elevated hover:text-tc-text-2'
            }`}
          >
            {t.icon}
            <span>{t.label}</span>
            {t.count !== undefined && t.count > 0 && (
              <span className="rounded bg-tc-inset px-1 text-[9px] text-tc-muted">{t.count}</span>
            )}
          </button>
        ))}
      </div>

      {/* Unified Runtime Readiness Summary Strip (shared across Terminal & Automatic CLI) */}
      <div
        className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-tc-border bg-tc-panel px-2.5 py-1 font-mono text-[8.5px] text-tc-muted"
        title="Shared runtime state synced identically with Claude Code Terminal and Automatic CLI"
      >
        <span>
          Sk:<strong className="ml-0.5 text-tc-text-2">{readiness.skillsAvailable}</strong>
          {readiness.skillsActive > 0 ? <span className="text-emerald-700 dark:text-emerald-300">/{readiness.skillsActive}act</span> : ''}
        </span>
        <span>
          Ag:<strong className="ml-0.5 text-tc-text-2">{readiness.agentsAvailable}</strong>
          {readiness.agentsExecuting > 0 ? <span className="text-sky-700 dark:text-sky-300">/{readiness.agentsExecuting}run</span> : ''}
        </span>
        <span>Cmd:<strong className="ml-0.5 text-tc-text-2">{readiness.commandsRegistered}</strong></span>
        <span>Hk:<strong className="ml-0.5 text-tc-text-2">{readiness.hooksEnabled}</strong></span>
        <span>MCP:<strong className="ml-0.5 text-tc-text-2">{readiness.mcpConnected}/{readiness.mcpTotal}</strong></span>
        {readiness.missingDepsCount > 0 && (
          <span className="text-amber-700 dark:text-amber-300">Miss:{readiness.missingDepsCount}</span>
        )}
      </div>

      {/* Active skill activations banner & inspectable history */}
      {skillActivations.length > 0 && (
        <div className="border-b border-emerald-500/20 bg-emerald-500/5 px-2 py-1 text-[9.5px]">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex flex-wrap items-center gap-1">
              <span className="font-medium text-emerald-700 dark:text-emerald-300">
                {activeSkillIdSet.size > 0 ? 'Active:' : 'Skills:'}
              </span>
              {skillActivations
                .filter((a) => a.active)
                .slice(0, 4)
                .map((a) => (
                  <span
                    key={a.skillId}
                    className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-tc-surface px-1.5 py-0.5 text-emerald-800 dark:text-emerald-200"
                    title={a.selectionReason || a.reason}
                  >
                    {a.skillName}
                    <button
                      type="button"
                      onClick={() => onReleaseSkill?.(a.skillId)}
                      className="text-emerald-700 dark:text-emerald-400 hover:text-white"
                      title="Release active skill from context"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ))}
            </div>
            <button
              type="button"
              onClick={() => setShowActivationHistory((v) => !v)}
              className="shrink-0 rounded border border-emerald-500/30 px-1 py-0.5 text-[8.5px] text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/15"
            >
              {showActivationHistory ? 'Hide' : `Log (${skillActivations.length})`}
            </button>
          </div>
          {showActivationHistory && (
            <div className="mt-1.5 max-h-32 space-y-1 overflow-y-auto border-t border-emerald-500/15 pt-1">
              {skillActivations.slice(0, 15).map((a, idx) => (
                <div
                  key={`${a.skillId}_${a.activatedAt}_${idx}`}
                  className="rounded border border-tc-border bg-tc-surface px-1.5 py-1 text-[8.5px]"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate font-medium text-emerald-800 dark:text-emerald-200">
                      {a.skillName}
                      {a.stage ? ` · ${a.stage}` : ''}
                    </span>
                    <span className="shrink-0 text-tc-subtle">
                      {a.reason}{a.active ? ' · active' : ''}
                    </span>
                  </div>
                  {a.selectionReason && <div className="text-tc-muted">{a.selectionReason}</div>}
                  {a.matchedTerms && a.matchedTerms.length > 0 && (
                    <div className="text-tc-subtle">matched: {a.matchedTerms.join(', ')}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Content */}
      <div className="min-h-0 flex-1 overflow-y-auto p-2 text-[11px]">
        {/* ================= SKILLS ================= */}
        {subTab === 'skills' && (
          <div className="space-y-2.5">
            {/* Automatic Skill Router Mode Bar */}
            <div className="space-y-1.5 rounded border border-emerald-500/25 bg-tc-surface p-2 text-[9px]">
              <div className="flex items-center justify-between gap-1">
                <span className="font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                  Auto Skills
                </span>
                <span className="text-tc-muted">
                  {lifecycleCounts.available + lifecycleCounts.active} avail
                  {lifecycleCounts.blocked > 0 ? ` · ${lifecycleCounts.blocked} blk` : ''}
                  {extState.excludedSkillIds.length > 0 ? ` · ${extState.excludedSkillIds.length} excl` : ''}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1" role="group" aria-label="Skill activation mode">
                {(['automatic', 'manual', 'disabled'] as SkillActivationMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => handleSetActivationMode(m)}
                    className={`rounded border py-0.5 text-[9px] font-medium capitalize transition ${
                      extState.skillActivationMode === m
                        ? m === 'automatic'
                          ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-800 dark:text-emerald-200'
                          : m === 'manual'
                          ? 'border-sky-500/50 bg-sky-500/20 text-sky-800 dark:text-sky-200'
                          : 'border-red-500/40 bg-red-500/15 text-red-800 dark:text-red-200'
                        : 'border-tc-border bg-tc-surface text-tc-muted hover:text-tc-text-2'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between gap-1.5">
                <label className="flex items-center gap-1 text-tc-muted">
                  <span>Max/task</span>
                  <select
                    value={extState.maxSkillsPerTask}
                    onChange={(e) => handleSetMaxSkills(Number(e.target.value))}
                    className="rounded border border-tc-border bg-tc-surface px-1 py-0.5 text-[9px] text-tc-text-2"
                    aria-label="Maximum skills per task"
                  >
                    {[1, 2, 3, 4, 5, 6].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  onClick={handleResetSkillPrefs}
                  className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-[8.5px] text-tc-muted hover:border-tc-border-strong hover:text-tc-text-2"
                  title="Reset mode to Automatic, max 3/task, and clear exclusions"
                >
                  Reset
                </button>
              </div>
            </div>
            {/* Deep Scan Progress / Completion / Resume Bar */}
            {scanProgress && (
              <div className="space-y-1 rounded border border-tc-border bg-tc-surface p-2 text-[9px]">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate font-medium text-tc-text-2">
                    {scanProgress.active
                      ? `Scanning: ${scanProgress.currentSource} (${scanProgress.completedSources + 1}/${scanProgress.totalSources})`
                      : scanProgress.canceled
                      ? 'Scan canceled'
                      : scanProgress.failedSources.length > 0
                      ? `Finished with ${scanProgress.failedSources.length} failed source(s)`
                      : 'Deep Scan completed'}
                  </span>
                  {scanProgress.failedSources.length > 0 && !deepScanning && (
                    <button
                      type="button"
                      onClick={() => void runDeepLibraryScan(undefined, scanProgress.failedSources)}
                      className="shrink-0 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[8.5px] font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/25"
                    >
                      Resume Failed
                    </button>
                  )}
                </div>
                <div className="h-1 w-full overflow-hidden rounded bg-tc-elevated">
                  <div
                    className={`h-full transition-all ${
                      scanProgress.failedSources.length > 0
                        ? 'bg-amber-400'
                        : scanProgress.canceled
                        ? 'bg-zinc-500'
                        : 'bg-emerald-400'
                    }`}
                    style={{
                      width: `${
                        scanProgress.totalSources > 0
                          ? Math.round(
                              ((scanProgress.active ? scanProgress.completedSources + 0.5 : scanProgress.completedSources) /
                                scanProgress.totalSources) *
                                100
                            )
                          : 0
                      }%`,
                    }}
                  />
                </div>
                <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-tc-muted">
                  <span>{scanProgress.dirsSeen} dirs</span>
                  <span className="text-emerald-700 dark:text-emerald-300">{scanProgress.skillFilesFound} SKILL.md</span>
                  <span>{scanProgress.parsedOk} parsed</span>
                  {scanProgress.errors > 0 && <span className="text-red-700 dark:text-red-300">{scanProgress.errors} errors</span>}
                  {Boolean(scanProgress.symlinkSkipped) && (
                    <span className="text-amber-700 dark:text-amber-300">{scanProgress.symlinkSkipped} symlinks skipped</span>
                  )}
                </div>
              </div>
            )}

            {/* Discovery Stats Dashboard (distinct: dirs / SKILL.md / uniq names / uniq hashes) */}
            <div className="grid grid-cols-4 gap-1 rounded border border-tc-border bg-tc-surface p-1.5 text-center text-[9px]">
              <div>
                <div className="font-semibold text-tc-text-2">{discoveryStats.skillDirectories}</div>
                <div className="whitespace-nowrap text-tc-subtle">dirs</div>
              </div>
              <div>
                <div className="font-semibold text-emerald-700 dark:text-emerald-300">{discoveryStats.skillFilesFound}</div>
                <div className="whitespace-nowrap text-tc-subtle">SKILL.md</div>
              </div>
              <div>
                <div className="font-semibold text-sky-700 dark:text-sky-300">{discoveryStats.uniqueSkillNames}</div>
                <div className="whitespace-nowrap text-tc-subtle">names</div>
              </div>
              <div>
                <div className="font-semibold text-violet-700 dark:text-violet-300">{discoveryStats.uniqueContentHashes}</div>
                <div className="whitespace-nowrap text-tc-subtle">hashes</div>
              </div>
              <div>
                <div className="font-semibold text-tc-text-2">{discoveryStats.parsedOk}</div>
                <div className="text-tc-subtle">parsed</div>
              </div>
              <div>
                <div className="font-semibold text-amber-700 dark:text-amber-300">{discoveryStats.duplicateFilesFound}</div>
                <div className="text-tc-subtle">dupes</div>
              </div>
              <div>
                <div className="font-semibold text-emerald-800 dark:text-emerald-200">{discoveryStats.importedCount}</div>
                <div className="text-tc-subtle">imported</div>
              </div>
              <div>
                <div className="font-semibold text-red-700 dark:text-red-300">
                  {discoveryStats.parseErrors + discoveryStats.inaccessibleFiles + discoveryStats.brokenReferenceFiles}
                </div>
                <div className="text-tc-subtle">issues</div>
              </div>
            </div>

            {/* Configurable Library Sources (NO hardcoded personal paths) */}
            <div className="rounded border border-tc-border bg-tc-surface p-2">
              <div className="mb-1.5 flex items-center justify-between gap-1">
                <span className="whitespace-nowrap text-[10px] font-semibold uppercase tracking-wide text-tc-muted">
                  Libs ({extState.librarySources.length})
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setShowAuditPanel((v) => !v)}
                    className={`flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[9px] ${
                      showAuditPanel
                        ? 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                        : 'border-tc-border text-tc-text-2 hover:border-sky-500/40'
                    }`}
                    title="Reconcile live scan against an existing audit inventory (e.g. 111-record JSON)"
                  >
                    <FileDiff className="h-2.5 w-2.5" />
                    <span>Audit</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCheckDeps()}
                    disabled={checkingDeps}
                    className="flex items-center gap-0.5 rounded border border-tc-border px-1.5 py-0.5 text-[9px] text-tc-text-2 hover:border-amber-500/40"
                    title="Check local binaries (Blender, FFmpeg, Python, Node, yt-dlp, whisper)"
                  >
                    <Wrench className="h-2.5 w-2.5" />
                    <span>{checkingDeps ? '...' : 'Deps'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddSource((v) => !v);
                      setPathValidationMsg(null);
                    }}
                    className="flex items-center gap-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
                  >
                    <FolderPlus className="h-2.5 w-2.5" />
                    <span>Add</span>
                  </button>
                </div>
              </div>

              {showAddSource && (
                <div className="mb-2 space-y-1.5 rounded border border-tc-border bg-tc-panel p-1.5">
                  <input
                    value={newSourceLabel}
                    onChange={(e) => setNewSourceLabel(e.target.value)}
                    placeholder="Label (e.g. Hermes Library)"
                    className="w-full rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10px] text-tc-text-2 outline-none focus:border-emerald-500/40"
                  />
                  <div className="flex gap-1">
                    <input
                      value={newSourcePath}
                      onChange={(e) => {
                        setNewSourcePath(e.target.value);
                        setPathValidationMsg(null);
                      }}
                      placeholder="Local skills folder path"
                      className="min-w-0 flex-1 rounded border border-tc-border bg-tc-surface px-2 py-1 font-mono text-[10px] text-tc-text-2 outline-none focus:border-emerald-500/40"
                    />
                    <button
                      type="button"
                      onClick={() => void handleBrowseLibraryDir(newSourcePath.trim())}
                      disabled={!bridge.connected}
                      className="flex shrink-0 items-center gap-0.5 rounded border border-tc-border bg-tc-surface px-1.5 py-1 text-[9px] text-tc-text-2 hover:border-emerald-500/40 disabled:opacity-40"
                      title="Browse local folders via Companion Bridge"
                    >
                      <FolderOpen className="h-3 w-3" />
                      <span>Browse</span>
                    </button>
                  </div>

                  {browseOpen && (
                    <div className="max-h-36 space-y-0.5 overflow-y-auto rounded border border-tc-border bg-tc-panel p-1 text-[9px]">
                      <div className="flex items-center justify-between gap-1 border-b border-tc-border pb-1">
                        <span className="truncate font-mono text-tc-muted">{browsePath || 'Drives / Home'}</span>
                        <div className="flex shrink-0 gap-1">
                          {browseParent && (
                            <button
                              type="button"
                              onClick={() => void handleBrowseLibraryDir(browseParent)}
                              className="rounded border border-tc-border px-1 text-tc-text-2"
                            >
                              Up
                            </button>
                          )}
                          {browsePath && (
                            <button
                              type="button"
                              onClick={() => {
                                setNewSourcePath(browsePath);
                                setBrowseOpen(false);
                              }}
                              className="rounded bg-emerald-600/80 px-1 text-white"
                            >
                              Use
                            </button>
                          )}
                          <button type="button" onClick={() => setBrowseOpen(false)} className="text-tc-subtle hover:text-white">
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      {browseLoading ? (
                        <div className="py-2 text-center text-tc-subtle">Loading folders…</div>
                      ) : (
                        browseEntries.map((ent) => (
                          <button
                            key={ent.path}
                            type="button"
                            disabled={ent.blocked}
                            onClick={() => void handleBrowseLibraryDir(ent.path)}
                            className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-tc-text-2 hover:bg-tc-elevated disabled:opacity-35"
                          >
                            <FolderOpen className="h-2.5 w-2.5 shrink-0 text-amber-700 dark:text-amber-400/80" />
                            <span className="truncate">{ent.name}</span>
                          </button>
                        ))
                      )}
                    </div>
                  )}

                  {pathValidationMsg && (
                    <div className={`text-[9px] ${pathValidationMsg.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}>
                      {pathValidationMsg.text}
                    </div>
                  )}

                  <div className="flex items-center gap-1">
                    <select
                      value={newSourceKind}
                      onChange={(e) => setNewSourceKind(e.target.value as SkillSourceLibrary)}
                      className="flex-1 rounded border border-tc-border bg-tc-surface px-1.5 py-1 text-[10px] text-tc-text-2"
                    >
                      <option value="hermes">Hermes Skills</option>
                      <option value="claude-global">Global Claude</option>
                      <option value="claude-project">Project Claude</option>
                      <option value="custom">Custom Folder</option>
                    </select>
                    <button
                      type="button"
                      disabled={validatingPath}
                      onClick={() => void handleAddLibrarySource()}
                      className="rounded bg-emerald-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {validatingPath ? 'Checking…' : bridge.connected ? 'Validate & Add' : 'Save'}
                    </button>
                  </div>
                </div>
              )}

              {extState.librarySources.length === 0 ? (
                <div className="text-[10px] text-tc-subtle">
                  No external libraries configured. Add your Hermes or Global Claude skills path (must also be approved in Companion Bridge).
                </div>
              ) : (
                <div className="space-y-1">
                  {extState.librarySources.map((src) => (
                    <div key={src.id} className="flex items-center justify-between gap-1 rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[10px]">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-tc-text-2">{src.label} <span className="text-[9px] text-tc-subtle">({src.kind})</span></div>
                        <div className="truncate font-mono text-[9px] text-tc-subtle">{src.path}</div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {src.lastSkillCount !== undefined && (
                          <span className="rounded bg-tc-elevated px-1 text-[9px] text-emerald-700 dark:text-emerald-300">{src.lastSkillCount}</span>
                        )}
                        <button
                          type="button"
                          onClick={() => void runDeepLibraryScan(src)}
                          className="text-tc-muted hover:text-emerald-300"
                          title="Scan this source"
                        >
                          <RefreshCw className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateExtState((prev) => ({
                              ...prev,
                              librarySources: prev.librarySources.filter((x) => x.id !== src.id),
                            }))
                          }
                          className="text-tc-subtle hover:text-red-400"
                          title="Remove source"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {Object.keys(binaryStatuses).length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1 border-t border-tc-border pt-1.5">
                  {Object.entries(binaryStatuses).map(([name, st]) => (
                    <span
                      key={name}
                      title={st.version || st.detail || ''}
                      className={`rounded border px-1 py-0.5 text-[9px] ${
                        st.available
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-tc-border bg-tc-elevated/40 text-tc-subtle'
                      }`}
                    >
                      {name}: {st.available ? 'OK' : 'missing'}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Audit Reconciliation Drawer */}
            {showAuditPanel && (
              <SkillAuditPanel
                skills={mergedSkills.records}
                inventoryLabel={extState.auditInventoryLabel || ''}
                inventoryText={extState.auditInventoryJson || ''}
                onSaveInventory={(label, rawText) =>
                  updateExtState((prev) => ({
                    ...prev,
                    auditInventoryLabel: label,
                    auditInventoryJson: rawText,
                  }))
                }
                onClearInventory={() =>
                  updateExtState((prev) => ({
                    ...prev,
                    auditInventoryLabel: undefined,
                    auditInventoryJson: undefined,
                  }))
                }
                onSelectSkill={(id) => setSelectedSkillId(id)}
                onToast={onToast}
                onClose={() => setShowAuditPanel(false)}
              />
            )}

            {/* Source / Compat Filters + Search */}
            <div className="space-y-1.5">
              <div className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1">
                <Search className="h-3 w-3 shrink-0 text-tc-subtle" />
                <input
                  value={skillSearch}
                  onChange={(e) => setSkillSearch(e.target.value)}
                  placeholder="Search skills, categories, tags..."
                  className="w-full bg-transparent text-[10px] text-tc-text-2 outline-none placeholder:text-tc-subtle"
                />
              </div>
              <div className="flex gap-1">
                <select
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value as 'all' | SkillSourceLibrary)}
                  className="flex-1 rounded border border-tc-border bg-tc-surface px-1.5 py-1 text-[10px] text-tc-text-2"
                  aria-label="Filter skills by source"
                >
                  {SOURCE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                <select
                  value={compatFilter}
                  onChange={(e) => setCompatFilter(e.target.value as typeof compatFilter)}
                  className="flex-1 rounded border border-tc-border bg-tc-surface px-1.5 py-1 text-[10px] text-tc-text-2"
                  aria-label="Filter skills by status"
                >
                  <option value="all">All Status</option>
                  <option value="available">Available (Auto)</option>
                  <option value="active">Active Now</option>
                  <option value="blocked">Blocked</option>
                  <option value="disabled">Excluded / Disabled</option>
                  <option value="imported">Imported</option>
                  <option value="local-tools">Needs Local Tools</option>
                  <option value="mcp">Needs MCP</option>
                  <option value="broken-refs">Broken Refs</option>
                  <option value="issues">Issues / Errors</option>
                </select>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-1 text-[9px]">
                <span className="text-tc-subtle">
                  {filteredSkills.length} shown{checkedSkillIds.size > 0 ? ` · ${checkedSkillIds.size} selected` : ''}
                </span>
                <div className="flex flex-wrap gap-1">
                  {checkedSkillIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setCheckedSkillIds(new Set())}
                      className="rounded border border-tc-border px-1 py-0.5 text-tc-muted hover:text-tc-text-2"
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleBatchImport()}
                    disabled={filteredSkills.length === 0 && checkedSkillIds.size === 0}
                    className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-tc-text-2 hover:border-emerald-500/40 disabled:opacity-40"
                    title="Import selected (or visible) skills as references without auto-enabling"
                  >
                    {checkedSkillIds.size > 0 ? `Import Selected (${checkedSkillIds.size})` : 'Batch Import'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportSkills(false)}
                    disabled={mergedSkills.records.length === 0}
                    className="flex items-center gap-0.5 rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-tc-text-2 hover:border-sky-500/40 disabled:opacity-40"
                    title="Export skill catalog JSON (secrets excluded)"
                  >
                    <Download className="h-2.5 w-2.5" />
                    <span>Export</span>
                  </button>
                </div>
              </div>
            </div>

            {/* New Skill Creator */}
            <div className="flex gap-1">
              <input
                value={newSkillName}
                onChange={(e) => setNewSkillName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleCreateSkill()}
                placeholder="new-skill-name"
                className="min-w-0 flex-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text-2 outline-none focus:border-emerald-500/50"
              />
              <button
                type="button"
                onClick={() => void handleCreateSkill()}
                className="flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/15 px-2 py-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25"
              >
                <FilePlus2 className="h-3 w-3" />
                <span>New</span>
              </button>
            </div>

            {/* Selected Skill Detail Panel */}
            {selectedSkill && (
              <SkillDetailPanel
                skill={selectedSkill}
                bridge={bridge}
                isActive={activeSkillIdSet.has(selectedSkill.id)}
                activationMode={extState.skillActivationMode}
                isExcluded={excludedSkillIdSet.has(selectedSkill.id)}
                onToggleExcluded={handleToggleExcludeSkill}
                activationInfo={skillActivations.find((a) => a.skillId === selectedSkill.id) || null}
                binaryStatuses={binaryStatuses}
                connectedMcpNames={connectedMcpNames}
                importModeChoice={importModeChoice}
                onChangeImportMode={setImportModeChoice}
                onImport={(sk, mode) => void handleImportSkill(sk, mode)}
                onToggleEnabled={handleToggleSkillEnabled}
                onActivateManual={onActivateSkillManual}
                onRelease={onReleaseSkill}
                onInsertSlash={(slug) => onInsertPrompt(`/${slug} `)}
                onCheckDeps={() => void handleCheckDeps()}
                onClose={() => setSelectedSkillId(null)}
                onToast={onToast}
              />
            )}

            {/* Skills List */}
            <div className="space-y-1">
              {filteredSkills.length === 0 ? (
                <div className="rounded border border-dashed border-tc-border p-3 text-center text-[10px] text-tc-subtle">
                  No skills match current filters. Add a library source and click <strong className="text-tc-text-2">Deep Scan</strong>.
                </div>
              ) : (
                filteredSkills.slice(0, 200).map((s) => {
                  const lc = lifecycleBySkillId.get(s.id) || { state: 'available' as const, reason: '' };
                  const isExcl = excludedSkillIdSet.has(s.id);
                  const stateBadge =
                    lc.state === 'active'
                      ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-800 dark:text-emerald-200'
                      : lc.state === 'available'
                      ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300/90'
                      : lc.state === 'blocked'
                      ? 'border-orange-500/35 bg-orange-500/10 text-orange-800 dark:text-orange-200'
                      : 'border-tc-border bg-tc-surface text-tc-muted';
                  return (
                  <div
                    key={s.id}
                    onClick={() => setSelectedSkillId(s.id)}
                    className={`cursor-pointer rounded border p-2 transition ${
                      selectedSkillId === s.id
                        ? 'border-emerald-500/50 bg-tc-elevated'
                        : 'border-tc-border bg-tc-surface hover:border-tc-border-strong'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-1.5">
                        <input
                          type="checkbox"
                          checked={checkedSkillIds.has(s.id)}
                          onChange={() => handleToggleCheckSkill(s.id)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Select skill ${s.name}`}
                          className="mt-0.5 h-3 w-3 shrink-0 accent-emerald-500"
                        />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-emerald-700 dark:text-emerald-300">/{s.slug}</div>
                          <div className="truncate text-[9px] text-tc-subtle">
                            {s.sourceLibrary}{s.category ? ` · ${s.category}` : ''}{s.scripts.length ? ` · ${s.scripts.length} script` : ''}{(s.brokenReferences || []).length ? ` · ${s.brokenReferences!.length} broken ref` : ''}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                        {extState.skillActivationMode === 'automatic' ? (
                          <button
                            type="button"
                            onClick={() => handleToggleExcludeSkill(s)}
                            title={isExcl ? 'Include this skill in automatic routing' : 'Exclude this skill from automatic routing'}
                            className={`rounded border px-1.5 py-0.5 text-[9px] ${
                              isExcl
                                ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200 hover:text-white'
                                : 'border-tc-border text-tc-muted hover:border-amber-500/35 hover:text-amber-200'
                            }`}
                          >
                            {isExcl ? 'Incl' : 'Excl'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleToggleSkillEnabled(s)}
                            className={`rounded border px-1.5 py-0.5 text-[9px] ${
                              s.enabled
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'border-tc-border text-tc-subtle hover:text-tc-text-2'
                            }`}
                          >
                            {s.enabled ? 'ON' : 'OFF'}
                          </button>
                        )}
                        {localRoot && s.dirPath.startsWith(localRoot) && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteSkill(s)}
                            className="rounded border border-tc-border p-0.5 text-tc-subtle hover:text-red-400"
                            title="Delete workspace skill"
                          >
                            <Trash2 className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    {s.description && <div className="mt-1 line-clamp-2 text-[10px] text-tc-muted">{s.description}</div>}
                    <div className="mt-1 flex flex-wrap gap-1 text-[8px]">
                      <span className={`rounded border px-1 ${stateBadge}`} title={lc.reason}>{lc.state === 'disabled' && isExcl ? 'excluded' : lc.state}</span>
                      <span className={`rounded border px-1 ${compatBadgeClass(s.compatStatus)}`}>{s.compatStatus}</span>
                      {s.duplicateOfId && <span className="rounded border border-amber-500/30 px-1 text-amber-700 dark:text-amber-300">dup</span>}
                      {s.imported && <span className="rounded border border-sky-500/30 px-1 text-sky-700 dark:text-sky-300">imported</span>}
                    </div>
                  </div>
                  );
                })
              )}
              {filteredSkills.length > 200 && (
                <div className="text-center text-[9px] text-tc-subtle">
                  Showing first 200 of {filteredSkills.length} skills — narrow with search or source filter.
                </div>
              )}
            </div>

            {depReport.missingTools.length > 0 && (
              <div className="rounded border border-amber-500/30 bg-amber-500/5 p-2 text-[10px] text-amber-800 dark:text-amber-200">
                Missing local tools for enabled skills: {depReport.missingTools.join(', ')}
              </div>
            )}
          </div>
        )}

        {/* ================= COMMANDS ================= */}
        {subTab === 'commands' && (() => {
          const filteredCommands = mergedCommands.filter((c) => {
            const q = cmdSearch.trim().toLowerCase();
            if (!q) return true;
            return (
              c.command.toLowerCase().includes(q) ||
              c.description.toLowerCase().includes(q) ||
              c.scope.toLowerCase().includes(q) ||
              (c.namespace || '').toLowerCase().includes(q)
            );
          });
          const countNative = mergedCommands.filter((c) => c.scope === 'native').length;
          const countCustom = mergedCommands.filter(
            (c) => c.scope === 'project' || c.scope === 'user' || c.scope === 'plugin' || c.imported
          ).length;
          const countSkills = mergedCommands.filter((c) => c.scope === 'skill').length;
          const countBroken = mergedCommands.filter(
            (c) => (c.brokenReferences && c.brokenReferences.length > 0) || c.compatStatus === 'partial' || c.compatStatus === 'invalid'
          ).length;
          const countDisabled = mergedCommands.filter((c) => !c.enabled).length;
          const cmdExecs = unifiedSnap.commandExecutions || [];

          const handleSaveImportedCommand = () => {
            const raw = importCommandDraft.trim();
            if (!raw) return;
            const parsed = parseCommandRecord({
              filePath: editingCommandId
                ? (extState.importedCommands.find((x) => x.id === editingCommandId)?.sourcePath || `tricode://imported/commands/${Date.now()}.md`)
                : `tricode://imported/commands/${Date.now()}.md`,
              relativePath: `imported-${Date.now()}.md`,
              rawContent: raw,
              scope: 'user',
              sourceLabel: 'Imported',
              imported: true,
              importedAt: Date.now(),
              enabled: true,
            });
            const nextCmd: SlashCommandRecord = editingCommandId
              ? { ...parsed, id: editingCommandId }
              : parsed;
            updateExtState((prev) => ({
              ...prev,
              importedCommands: [
                nextCmd,
                ...(prev.importedCommands || []).filter(
                  (x) => x.id !== nextCmd.id && x.command.toLowerCase() !== nextCmd.command.toLowerCase()
                ),
              ],
            }));
            setShowImportCommand(false);
            setImportCommandDraft('');
            setEditingCommandId(null);
            onToast(`Saved command ${nextCmd.command} (shared across Terminal & Auto CLI)`, 'success');
          };

          const handleExportCommands = () => {
            const manifest = {
              exportedAt: new Date().toISOString(),
              total: mergedCommands.length,
              commands: mergedCommands.map((c) => ({
                id: c.id,
                command: c.command,
                namespace: c.namespace,
                description: c.description,
                scope: c.scope,
                argumentHint: c.argumentHint,
                linkedAgentName: c.linkedAgentName,
                allowedTools: c.allowedTools,
                disableModelInvocation: c.disableModelInvocation,
                userInvocable: c.userInvocable,
                compatStatus: c.compatStatus,
                enabled: c.enabled,
              })),
            };
            const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'tricode-commands-manifest.json';
            a.click();
            URL.revokeObjectURL(a.href);
            onToast(`Exported ${mergedCommands.length} commands.`, 'success');
          };

          return (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1 font-mono text-[9px] text-tc-muted">
                <span>Total: <strong className="text-tc-text-2">{mergedCommands.length}</strong></span>
                <span>· Native: <strong className="text-sky-700 dark:text-sky-300">{countNative}</strong></span>
                <span>· Custom: <strong className="text-emerald-700 dark:text-emerald-300">{countCustom}</strong></span>
                <span>· Skill: <strong className="text-violet-700 dark:text-violet-300">{countSkills}</strong></span>
                {countBroken > 0 && <span>· Warn: <strong className="text-amber-700 dark:text-amber-300">{countBroken}</strong></span>}
                {countDisabled > 0 && <span>· Off: <strong className="text-tc-subtle">{countDisabled}</strong></span>}
              </div>

              <div className="space-y-1">
                <input
                  value={cmdSearch}
                  onChange={(e) => setCmdSearch(e.target.value)}
                  placeholder="Filter /commands..."
                  className="w-full rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] text-tc-text-2 outline-none focus:border-sky-500/50"
                />
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingCommandId(null);
                      setShowImportCommand((v) => !v);
                    }}
                    className="flex-1 rounded border border-sky-500/35 bg-sky-500/12 px-1.5 py-1 text-[9.5px] text-sky-800 dark:text-sky-200 hover:bg-sky-500/20"
                    title="Import Claude Code slash command (.md)"
                  >
                    Import
                  </button>
                  <button
                    type="button"
                    onClick={handleExportCommands}
                    className="flex-1 rounded border border-tc-border bg-tc-surface px-1.5 py-1 text-[9.5px] text-tc-text-2 hover:border-tc-border-strong"
                    title="Export command inventory JSON"
                  >
                    Export
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCommandHistory((v) => !v)}
                    className={`flex-1 rounded border px-1.5 py-1 text-[9.5px] ${
                      showCommandHistory
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                        : 'border-tc-border bg-tc-surface text-tc-text-2'
                    }`}
                    title="Cross-mode command execution history"
                  >
                    Log ({cmdExecs.length})
                  </button>
                </div>
              </div>

              {showImportCommand && (
                <div className="space-y-1.5 rounded border border-sky-500/30 bg-sky-500/5 p-2">
                  <div className="text-[9.5px] font-medium text-sky-800 dark:text-sky-200">
                    {editingCommandId ? 'Edit managed command copy (.md)' : 'Import slash command (.md with optional YAML frontmatter)'}
                  </div>
                  <textarea
                    rows={5}
                    value={importCommandDraft}
                    onChange={(e) => setImportCommandDraft(e.target.value)}
                    placeholder={'---\nname: audit-api\ndescription: Audit API endpoints for safety\nargument-hint: <target-dir>\nallowed-tools: Read, Grep\n---\nInspect $ARGUMENTS for validation and auth gaps.'}
                    className="w-full rounded border border-tc-border bg-tc-panel p-1.5 font-mono text-[10px] text-tc-text-2 outline-none focus:border-sky-500/50"
                  />
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setShowImportCommand(false);
                        setImportCommandDraft('');
                        setEditingCommandId(null);
                      }}
                      className="rounded border border-tc-border px-2 py-0.5 text-[9.5px] text-tc-muted"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveImportedCommand}
                      className="rounded border border-sky-500/40 bg-sky-500/20 px-2 py-0.5 text-[9.5px] font-medium text-sky-800 dark:text-sky-100"
                    >
                      Save Command
                    </button>
                  </div>
                </div>
              )}

              {showCommandHistory && (
                <div className="space-y-1 rounded border border-tc-border bg-tc-panel p-2">
                  <div className="text-[9px] font-mono uppercase tracking-wider text-tc-subtle">
                    Shared Command Executions (Terminal & Auto CLI)
                  </div>
                  {cmdExecs.length === 0 ? (
                    <div className="text-[10px] text-tc-subtle">No command executions recorded yet.</div>
                  ) : (
                    cmdExecs.slice(0, 10).map((ex) => (
                      <div key={ex.id} className="flex items-center justify-between gap-2 text-[9.5px]">
                        <span className="truncate font-mono text-tc-text-2">
                          {ex.commandName}
                          <span className="ml-1 text-tc-subtle">[{ex.origin}]</span>
                        </span>
                        <span className="shrink-0 font-mono text-tc-muted">{ex.status}</span>
                      </div>
                    ))
                  )}
                </div>
              )}

              {filteredCommands.length === 0 ? (
                <div className="rounded border border-dashed border-tc-border p-3 text-center text-[10px] text-tc-subtle">
                  No matching slash commands. Clear the filter, <strong>Import</strong> a `.md` command, or run <strong>Deep Scan</strong>.
                </div>
              ) : (
                filteredCommands.map((cmd) => {
                  const isExpanded = selectedCommandId === cmd.id;
                  const compatColor =
                    cmd.compatStatus === 'invalid' || cmd.compatStatus === 'incompatible'
                      ? 'border-rose-500/40 text-rose-700 dark:text-rose-300'
                      : cmd.compatStatus === 'partial'
                      ? 'border-amber-500/40 text-amber-700 dark:text-amber-300'
                      : 'border-emerald-500/35 text-emerald-700 dark:text-emerald-300';
                  return (
                    <div key={cmd.id} className="rounded border border-tc-border bg-tc-surface p-2">
                      <div className="flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedCommandId(isExpanded ? null : cmd.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-1.5 truncate">
                            <span className="font-mono font-medium text-sky-700 dark:text-sky-300">{cmd.command}</span>
                            {cmd.argumentHint && <span className="truncate text-[9px] text-tc-subtle">{cmd.argumentHint}</span>}
                          </div>
                          <div className="flex flex-wrap items-center gap-1 text-[9px] text-tc-subtle">
                            <span>{cmd.scope}{cmd.namespace ? ` · ${cmd.namespace}` : ''}</span>
                            {cmd.imported && <span className="text-sky-700 dark:text-sky-400">· imported</span>}
                            {cmd.disableModelInvocation && <span className="text-amber-700 dark:text-amber-300">· user-only</span>}
                            {cmd.linkedAgentName && <span className="text-violet-700 dark:text-violet-300">· @{cmd.linkedAgentName}</span>}
                            {cmd.compatStatus && (
                              <span className={`rounded border px-1 text-[8.5px] ${compatColor}`}>
                                {cmd.compatStatus}
                              </span>
                            )}
                          </div>
                        </button>
                        <div className="flex shrink-0 gap-1">
                          <button
                            type="button"
                            onClick={() => onInsertPrompt(`${cmd.command} `)}
                            className="rounded border border-tc-border px-1.5 py-0.5 text-[9px] text-tc-text-2 hover:border-sky-500/40"
                          >
                            Insert
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateExtState((prev) => ({
                                ...prev,
                                disabledCommandIds: prev.disabledCommandIds.includes(cmd.id)
                                  ? prev.disabledCommandIds.filter((x) => x !== cmd.id)
                                  : [...prev.disabledCommandIds, cmd.id],
                              }))
                            }
                            className={`rounded border px-1.5 py-0.5 text-[9px] ${
                              cmd.enabled ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-300' : 'border-tc-border text-tc-subtle'
                            }`}
                          >
                            {cmd.enabled ? 'ON' : 'OFF'}
                          </button>
                        </div>
                      </div>
                      {cmd.description && <div className="mt-1 text-[10px] text-tc-muted">{cmd.description}</div>}
                      {isExpanded && (
                        <div className="mt-2 space-y-1.5 border-t border-tc-border pt-1.5 text-[9.5px] text-tc-muted">
                          {cmd.sourcePath && (
                            <div className="truncate font-mono text-[9px] text-tc-subtle">
                              Source: {cmd.sourcePath}
                            </div>
                          )}
                          {cmd.allowedTools && cmd.allowedTools.length > 0 && (
                            <div>Tools: <span className="font-mono text-tc-text-2">{cmd.allowedTools.join(', ')}</span></div>
                          )}
                          {cmd.supportingFiles && cmd.supportingFiles.length > 0 && (
                            <div>Refs: <span className="font-mono text-tc-text-2">{cmd.supportingFiles.join(', ')}</span></div>
                          )}
                          {cmd.brokenReferences && cmd.brokenReferences.length > 0 && (
                            <div className="text-amber-700 dark:text-amber-300">Broken/Unsafe refs: {cmd.brokenReferences.join(', ')}</div>
                          )}
                          {cmd.shellSnippets && cmd.shellSnippets.length > 0 && (
                            <div className="text-amber-700 dark:text-amber-300">
                              Shell snippets detected ({cmd.shellSnippets.length}) — never auto-executed during import.
                            </div>
                          )}
                          {cmd.compatNotes && cmd.compatNotes.length > 0 && (
                            <div className="text-tc-muted">Notes: {cmd.compatNotes.join(' · ')}</div>
                          )}
                          {cmd.unknownKeys && Object.keys(cmd.unknownKeys).length > 0 && (
                            <div className="font-mono text-[9px] text-tc-subtle">
                              Preserved frontmatter keys: {Object.keys(cmd.unknownKeys).join(', ')}
                            </div>
                          )}
                          {cmd.body && (
                            <pre className="max-h-28 overflow-y-auto whitespace-pre-wrap rounded border border-tc-border bg-tc-panel p-1.5 font-mono text-[9.5px] text-tc-text-2">
                              {cmd.body}
                            </pre>
                          )}
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                const check = validateCommandArguments(cmd, '');
                                onToast(
                                  cmd.compatStatus === 'invalid'
                                    ? `${cmd.command} is invalid: ${(cmd.compatNotes || []).join(' ')}`
                                    : check.valid
                                    ? `${cmd.command} validated cleanly (${cmd.compatStatus || 'compatible'}).`
                                    : check.errors.join(' '),
                                  cmd.compatStatus === 'invalid' ? 'error' : 'success'
                                );
                              }}
                              className="rounded border border-tc-border px-1.5 py-0.5 text-[9px] text-tc-text-2 hover:border-emerald-500/40"
                            >
                              Validate
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const fm = [
                                  '---',
                                  `name: ${cmd.name}`,
                                  cmd.description ? `description: ${cmd.description}` : '',
                                  cmd.argumentHint ? `argument-hint: ${cmd.argumentHint}` : '',
                                  cmd.linkedAgentName ? `agent: ${cmd.linkedAgentName}` : '',
                                  cmd.allowedTools?.length ? `allowed-tools: ${cmd.allowedTools.join(', ')}` : '',
                                  cmd.disableModelInvocation ? 'disable-model-invocation: true' : '',
                                  '---',
                                  cmd.body || '',
                                ]
                                  .filter((l) => l !== '')
                                  .join('\n');
                                setImportCommandDraft(fm);
                                setEditingCommandId(cmd.imported ? cmd.id : null);
                                setShowImportCommand(true);
                              }}
                              className="rounded border border-tc-border px-1.5 py-0.5 text-[9px] text-tc-text-2 hover:border-sky-500/40"
                            >
                              {cmd.imported ? 'Edit' : 'Edit Copy'}
                            </button>
                            {cmd.imported && (
                              <button
                                type="button"
                                onClick={() => {
                                  updateExtState((prev) => ({
                                    ...prev,
                                    importedCommands: (prev.importedCommands || []).filter((x) => x.id !== cmd.id),
                                  }));
                                  setSelectedCommandId(null);
                                  onToast(`Deleted imported command ${cmd.command}.`, 'info');
                                }}
                                className="rounded border border-rose-500/35 px-1.5 py-0.5 text-[9px] text-rose-700 dark:text-rose-300 hover:bg-rose-500/10"
                              >
                                Delete
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          );
        })()}

        {/* ================= AGENTS ================= */}
        {subTab === 'agents' && (
          <div className="space-y-2">
            <div className="flex gap-1">
              <input
                value={newAgentName}
                onChange={(e) => setNewAgentName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleCreateAgent()}
                placeholder="new-subagent"
                className="min-w-0 flex-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text-2 outline-none focus:border-emerald-500/50"
              />
              <button
                type="button"
                onClick={() => void handleCreateAgent()}
                className="flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/15 px-2 py-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-300"
              >
                <FilePlus2 className="h-3 w-3" />
                <span>New</span>
              </button>
              <button
                type="button"
                onClick={() => setShowImportAgent((v) => !v)}
                className="rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10px] text-tc-text-2 hover:border-sky-500/40"
                title="Import Claude Code agent markdown (.md) into shared runtime"
              >
                Import
              </button>
            </div>

            {showImportAgent && (
              <div className="space-y-1.5 rounded border border-sky-500/30 bg-sky-500/5 p-2">
                <div className="text-[9.5px] font-medium text-sky-800 dark:text-sky-200">
                  Paste agent definition (.md with optional YAML frontmatter)
                </div>
                <textarea
                  rows={5}
                  value={importAgentDraft}
                  onChange={(e) => setImportAgentDraft(e.target.value)}
                  placeholder={'---\nname: db-auditor\ndescription: Audit SQL queries\ntools: Read, Grep\n---\nInspect queries for injection risks.'}
                  className="w-full rounded border border-tc-border bg-tc-panel p-1.5 font-mono text-[10px] text-tc-text-2 outline-none focus:border-sky-500/50"
                />
                <div className="flex justify-end gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setShowImportAgent(false);
                      setImportAgentDraft('');
                    }}
                    className="rounded border border-tc-border px-2 py-0.5 text-[9.5px] text-tc-muted"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const raw = importAgentDraft.trim();
                      if (!raw) return;
                      const parsed = parseAgentRecord({
                        filePath: `tricode://imported/agents/${Date.now()}.md`,
                        relativePath: `imported-${Date.now()}.md`,
                        rawContent: raw,
                        scope: 'user',
                        enabled: true,
                      });
                      const importedRec: AgentRecord = {
                        ...parsed,
                        sourceLabel: 'Imported',
                        imported: true,
                        importedAt: Date.now(),
                      };
                      updateExtState((prev) => ({
                        ...prev,
                        importedAgents: [
                          importedRec,
                          ...(prev.importedAgents || []).filter(
                            (x) => normalizeSlug(x.name) !== normalizeSlug(importedRec.name)
                          ),
                        ],
                      }));
                      setShowImportAgent(false);
                      setImportAgentDraft('');
                      onToast(`Imported agent @agent-${importedRec.name} (shared across Terminal & Auto CLI)`, 'success');
                    }}
                    className="rounded border border-sky-500/40 bg-sky-500/20 px-2 py-0.5 text-[9.5px] font-medium text-sky-800 dark:text-sky-200"
                  >
                    Save Agent
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 text-[9px] text-tc-subtle">
              <span>Shared across Terminal &amp; Auto CLI (no privilege escalation).</span>
              <button
                type="button"
                onClick={() => setShowAgentHistory((v) => !v)}
                className="shrink-0 rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[8.5px] text-tc-text-2 hover:border-emerald-500/40"
              >
                Log ({unifiedSnap.executionHistory.length})
              </button>
            </div>

            {showAgentHistory && (
              <div className="max-h-40 space-y-1 overflow-y-auto rounded border border-tc-border bg-tc-panel p-1.5">
                {unifiedSnap.executionHistory.length === 0 ? (
                  <div className="p-2 text-center text-[9.5px] text-tc-subtle">
                    No runtime events recorded yet.
                  </div>
                ) : (
                  unifiedSnap.executionHistory.slice(0, 20).map((h) => (
                    <div key={h.id} className="rounded border border-tc-border bg-tc-surface px-1.5 py-1 text-[9px]">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-medium text-tc-text-2">{h.title}</span>
                        <span className="shrink-0 font-mono text-[8px] text-tc-muted">
                          {h.origin} · {h.status}
                        </span>
                      </div>
                      {h.detail && <div className="truncate text-[8.5px] text-tc-subtle">{h.detail}</div>}
                    </div>
                  ))
                )}
              </div>
            )}

            {mergedAgents.length === 0 ? (
              <div className="rounded border border-dashed border-tc-border p-3 text-center text-[10px] text-tc-subtle">
                No subagents available.
              </div>
            ) : (
              mergedAgents.map((a) => {
                const isRunning = unifiedSnap.agentExecutions.some(
                  (e) => e.agentId === a.id && e.status === 'running'
                );
                return (
                  <div key={a.id} className="rounded border border-tc-border bg-tc-surface p-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-sky-700 dark:text-sky-300">@agent-{a.name}</span>
                          {isRunning && (
                            <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1 text-[8px] text-sky-800 dark:text-sky-200">
                              running
                            </span>
                          )}
                        </div>
                        <div className="text-[9px] text-tc-subtle">
                          {a.scope}
                          {a.model ? ` · model: ${a.model}` : ''}
                          {a.permissionMode ? ` · ${a.permissionMode}` : ''}
                          {a.dependencyStatus && a.dependencyStatus !== 'ready' ? ` · ${a.dependencyStatus}` : ''}
                        </div>
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <button
                          type="button"
                          onClick={() => onInsertPrompt(`@agent-${a.name} `)}
                          className="rounded border border-tc-border px-1.5 py-0.5 text-[9px] text-tc-text-2 hover:border-sky-500/40"
                        >
                          Invoke
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateExtState((prev) => ({
                              ...prev,
                              disabledAgentIds: prev.disabledAgentIds.includes(a.id)
                                ? prev.disabledAgentIds.filter((x) => x !== a.id)
                                : [...prev.disabledAgentIds, a.id],
                            }))
                          }
                          className={`rounded border px-1.5 py-0.5 text-[9px] ${
                            a.enabled ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-300' : 'border-tc-border text-tc-subtle'
                          }`}
                        >
                          {a.enabled ? 'ON' : 'OFF'}
                        </button>
                      </div>
                    </div>
                    {a.description && <div className="mt-1 text-[10px] text-tc-muted">{a.description}</div>}
                    {a.tools && <div className="mt-1 text-[9px] text-emerald-700 dark:text-emerald-300/80">Tools: {a.tools.join(', ')}</div>}
                    {a.disallowedTools && <div className="text-[9px] text-red-700 dark:text-red-300/80">Denied: {a.disallowedTools.join(', ')}</div>}
                    {a.missingDependencies && a.missingDependencies.length > 0 && (
                      <div className="text-[9px] text-amber-700 dark:text-amber-300/85">Missing: {a.missingDependencies.join(', ')}</div>
                    )}
                    {a.unknownKeys.length > 0 && <div className="text-[9px] text-sky-700 dark:text-sky-300/70">Preserved keys: {a.unknownKeys.join(', ')}</div>}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* ================= HOOKS ================= */}
        {subTab === 'hooks' && (() => {
          const hookStats = {
            total: mergedHooks.length,
            user: mergedHooks.filter((h) => h.scope === 'user').length,
            project: mergedHooks.filter((h) => h.scope === 'project' || h.scope === 'local').length,
            plugin: mergedHooks.filter((h) => h.scope === 'plugin').length,
            enabled: mergedHooks.filter((h) => h.enabled).length,
            disabled: mergedHooks.filter((h) => !h.enabled).length,
            trusted: mergedHooks.filter((h) => h.trusted === true).length,
            awaitingTrust: mergedHooks.filter((h) => h.trusted !== true).length,
            unsupported: mergedHooks.filter((h) => !h.supported || h.compatStatus === 'unsupported').length,
            invalid: mergedHooks.filter((h) => (h.validationErrors?.length || 0) > 0 || h.compatStatus === 'invalid').length,
            failures: hookLogs.filter((l) => l.status === 'error' || l.status === 'timeout' || l.status === 'blocked' || l.status === 'denied').length,
          };

          const filteredHooks = mergedHooks.filter((h) => {
            if (hookEventFilter !== 'all' && h.event !== hookEventFilter) return false;
            if (hookSearch.trim()) {
              const q = hookSearch.trim().toLowerCase();
              const hay = `${h.event} ${h.matcher || ''} ${h.commandOrUrl} ${h.sourcePath} ${h.sourceLabel || ''} ${h.scope}`.toLowerCase();
              if (!hay.includes(q)) return false;
            }
            return true;
          });

          const handleImportHooks = () => {
            const parsed = parseHooksFromSettingsJson(importHooksDraft, {
              scope: importHooksScope,
              sourcePath: importHooksScope === 'user' ? 'imported/user-settings.json' : importHooksScope === 'local' ? 'imported/settings.local.json' : importHooksScope === 'plugin' ? 'imported/plugin-hooks.json' : 'imported/settings.json',
              sourceLabel: importHooksLabel.trim() || 'Imported JSON',
              disabledIds: new Set(extState.disabledHookIds),
              trustedIds: new Set(), // NEVER auto-trust imported hooks
              imported: true,
            });
            if (parsed.errors.length > 0 && parsed.hooks.length === 0) {
              setImportHooksFeedback(`Import failed: ${parsed.errors[0]}`);
              return;
            }
            if (parsed.hooks.length === 0) {
              setImportHooksFeedback('No hooks found under "hooks" in the provided JSON.');
              return;
            }
            const safeHooks = parsed.hooks.map((h) => ({ ...h, trusted: false, imported: true, importedAt: Date.now() }));
            updateExtState((prev) => {
              const existingIds = new Set((prev.importedHooks || []).map((x) => x.id));
              const merged = [...(prev.importedHooks || [])];
              for (const sh of safeHooks) {
                if (existingIds.has(sh.id)) {
                  const idx = merged.findIndex((x) => x.id === sh.id);
                  if (idx >= 0) merged[idx] = sh;
                } else {
                  merged.push(sh);
                }
              }
              return {
                ...prev,
                importedHooks: merged,
                trustedHookIds: (prev.trustedHookIds || []).filter((id) => !safeHooks.some((sh) => sh.id === id)),
              };
            });
            const note = parsed.redactedEnvKeys.length > 0
              ? ` Redacted env keys: ${parsed.redactedEnvKeys.join(', ')}.`
              : '';
            setImportHooksFeedback(
              `Imported ${safeHooks.length} hook${safeHooks.length === 1 ? '' : 's'} (awaiting trust — never auto-run).${note}`
            );
            setShowImportHooksJson(false);
          };

          const handleExportHooks = () => {
            const payload = {
              exportedAt: new Date().toISOString(),
              note: 'TriCode Studio shared hook manifest (secret env values stripped; trust states excluded).',
              hooks: mergedHooks.map((h) => ({
                id: h.id,
                event: h.event,
                matcher: h.matcher,
                type: h.type,
                commandOrUrl: h.commandOrUrl,
                scope: h.scope,
                sourcePath: h.sourcePath,
                timeoutMs: h.timeoutMs,
                failurePolicy: h.failurePolicy,
                enabled: h.enabled,
                supported: h.supported,
                envVarNames: h.envVarNames || [],
                unknownKeys: h.unknownKeys || [],
              })),
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'tricode-hooks-manifest.json';
            a.click();
            URL.revokeObjectURL(url);
          };

          const handleValidateHook = (h: HookRecord) => {
            const res = validateHookRecord(h);
            const messages: string[] = [];
            if (res.compatStatus === 'compatible' && res.validationErrors.length === 0) {
              messages.push('Valid configuration.');
            } else {
              messages.push(`Status: ${res.compatStatus}.`);
            }
            messages.push(...res.validationErrors);
            if (h.trusted !== true) messages.push('Awaiting explicit user trust before execution.');
            setHookValidationById((prev) => ({
              ...prev,
              [h.id]: { ok: res.compatStatus === 'compatible' && res.validationErrors.length === 0, messages },
            }));
          };

          const handleEditCopyHook = (h: HookRecord) => {
            const snippet = {
              hooks: {
                [h.event]: [
                  {
                    ...(h.matcher ? { matcher: h.matcher } : {}),
                    hooks: [
                      {
                        type: h.type,
                        ...(h.type === 'http' ? { url: h.commandOrUrl } : { command: h.commandOrUrl }),
                        ...(h.timeoutMs ? { timeout: Math.round(h.timeoutMs / 1000) } : {}),
                      },
                    ],
                  },
                ],
              },
            };
            setImportHooksScope(h.scope === 'user' || h.scope === 'local' || h.scope === 'plugin' ? h.scope : 'project');
            setImportHooksLabel(`Copy of ${h.event}`);
            setImportHooksDraft(JSON.stringify(snippet, null, 2));
            setShowImportHooksJson(true);
            setImportHooksFeedback('Editing an isolated copy — original settings file is never modified.');
          };

          return (
            <div className="space-y-2">
              {/* Header + Actions */}
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[10px] text-tc-muted">Shared lifecycle hooks (Terminal &amp; Auto CLI).</span>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setShowImportHooksJson((v) => !v);
                      setImportHooksFeedback(null);
                    }}
                    className="flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-800 dark:text-amber-200 hover:bg-amber-500/20"
                  >
                    <FilePlus2 className="h-2.5 w-2.5" />
                    Import
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOpenHooksEditor()}
                    className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
                  >
                    Edit JSON
                  </button>
                  <button
                    type="button"
                    onClick={handleExportHooks}
                    className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-[10px] text-tc-text-2 hover:border-tc-border-strong"
                  >
                    <Download className="h-2.5 w-2.5" />
                    Export
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowHookLogPanel((v) => !v)}
                    className={`rounded border px-2 py-0.5 text-[10px] ${
                      showHookLogPanel
                        ? 'border-indigo-500/40 bg-indigo-500/15 text-indigo-800 dark:text-indigo-200'
                        : 'border-tc-border bg-tc-surface text-tc-text-2 hover:border-tc-border-strong'
                    }`}
                  >
                    Log ({hookLogs.length})
                  </button>
                </div>
              </div>

              {/* Overview Counters */}
              <div className="grid grid-cols-4 gap-1 rounded border border-tc-border bg-tc-surface p-1.5 text-[9px] text-tc-muted">
                <div>Total: <strong className="text-tc-text">{hookStats.total}</strong></div>
                <div>User: <strong className="text-tc-text-2">{hookStats.user}</strong></div>
                <div>Proj/Loc: <strong className="text-tc-text-2">{hookStats.project}</strong></div>
                <div>Plugin: <strong className="text-tc-text-2">{hookStats.plugin}</strong></div>
                <div>ON: <strong className="text-emerald-700 dark:text-emerald-300">{hookStats.enabled}</strong></div>
                <div>OFF: <strong className="text-tc-muted">{hookStats.disabled}</strong></div>
                <div>Trusted: <strong className="text-emerald-700 dark:text-emerald-300">{hookStats.trusted}</strong></div>
                <div>Await: <strong className="text-amber-700 dark:text-amber-300">{hookStats.awaitingTrust}</strong></div>
                {hookStats.unsupported > 0 && <div>Unsupp: <strong className="text-amber-700 dark:text-amber-300">{hookStats.unsupported}</strong></div>}
                {hookStats.invalid > 0 && <div>Invalid: <strong className="text-red-700 dark:text-red-300">{hookStats.invalid}</strong></div>}
                {hookStats.failures > 0 && <div>Fail: <strong className="text-red-700 dark:text-red-300">{hookStats.failures}</strong></div>}
              </div>

              {/* Stacked Filter + Search (matches Cmds tab) */}
              <div className="space-y-1">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-tc-subtle" />
                  <input
                    type="text"
                    value={hookSearch}
                    onChange={(e) => setHookSearch(e.target.value)}
                    placeholder="Filter hooks by event, matcher, command, source..."
                    className="w-full rounded border border-tc-border bg-tc-panel py-1 pl-6 pr-6 text-[10px] text-tc-text-2 placeholder-zinc-500 outline-none focus:border-amber-500/40"
                  />
                  {hookSearch && (
                    <button
                      type="button"
                      onClick={() => setHookSearch('')}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-tc-subtle hover:text-tc-text-2"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <select
                  value={hookEventFilter}
                  onChange={(e) => setHookEventFilter(e.target.value)}
                  className="w-full rounded border border-tc-border bg-tc-panel px-2 py-1 text-[10px] text-tc-text-2 outline-none focus:border-amber-500/40"
                >
                  <option value="all">All Lifecycle Events ({ALL_HOOK_EVENTS.length})</option>
                  {ALL_HOOK_EVENTS.map((ev) => (
                    <option key={ev} value={ev}>
                      {ev} ({mergedHooks.filter((h) => h.event === ev).length})
                    </option>
                  ))}
                </select>
              </div>

              {importHooksFeedback && (
                <div className="flex items-start justify-between gap-2 rounded border border-amber-500/30 bg-amber-500/10 p-1.5 text-[9px] text-amber-800 dark:text-amber-200">
                  <span>{importHooksFeedback}</span>
                  <button type="button" onClick={() => setImportHooksFeedback(null)} className="text-amber-700 dark:text-amber-300 hover:text-white">
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              )}

              {/* Import JSON Drawer */}
              {showImportHooksJson && (
                <div className="space-y-1.5 rounded border border-amber-500/30 bg-tc-surface p-2">
                  <div className="flex items-center justify-between text-[10px] font-medium text-amber-800 dark:text-amber-200">
                    <span>Import Claude Code Hooks JSON (never auto-trusted)</span>
                    <button type="button" onClick={() => setShowImportHooksJson(false)} className="text-tc-muted hover:text-tc-text-2">
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <select
                      value={importHooksScope}
                      onChange={(e) => setImportHooksScope(e.target.value as 'project' | 'local' | 'user' | 'plugin')}
                      className="rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[10px] text-tc-text-2 outline-none"
                    >
                      <option value="project">Project scope</option>
                      <option value="local">Local scope</option>
                      <option value="user">User scope</option>
                      <option value="plugin">Plugin scope</option>
                    </select>
                    <input
                      type="text"
                      value={importHooksLabel}
                      onChange={(e) => setImportHooksLabel(e.target.value)}
                      placeholder="Source label"
                      className="rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[10px] text-tc-text-2 outline-none"
                    />
                  </div>
                  <textarea
                    value={importHooksDraft}
                    onChange={(e) => setImportHooksDraft(e.target.value)}
                    rows={8}
                    className="w-full rounded border border-tc-border bg-tc-panel p-1.5 font-mono text-[10px] text-tc-text-2 outline-none"
                  />
                  <div className="flex items-center gap-1">
                    <button type="button" onClick={handleImportHooks} className="rounded bg-amber-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-amber-500">
                      Import Untrusted
                    </button>
                    <button type="button" onClick={() => setShowImportHooksJson(false)} className="rounded border border-tc-border px-2 py-1 text-[10px] text-tc-muted">
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {/* Local settings.local.json Editor */}
              {editingHooksJson && (
                <div className="space-y-1.5 rounded border border-emerald-500/30 bg-tc-surface p-2">
                  <textarea
                    value={hooksDraft}
                    onChange={(e) => setHooksDraft(e.target.value)}
                    rows={8}
                    className="w-full rounded border border-tc-border bg-tc-panel p-1.5 font-mono text-[10px] text-tc-text-2 outline-none"
                  />
                  <div className="flex gap-1">
                    <button type="button" onClick={() => void handleSaveHooksJson()} className="rounded bg-emerald-600 px-2 py-1 text-[10px] font-medium text-white">
                      Save
                    </button>
                    <button type="button" onClick={() => setEditingHooksJson(false)} className="rounded border border-tc-border px-2 py-1 text-[10px] text-tc-muted">
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {/* Cross-Mode Execution Log Panel */}
              {showHookLogPanel && (
                <div className="space-y-1 rounded border border-indigo-500/25 bg-tc-panel p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase text-indigo-700 dark:text-indigo-300">Shared Execution History ({hookLogs.length})</span>
                    {hookLogs.length > 0 && (
                      <button type="button" onClick={onClearHookLogs} className="text-[9px] text-tc-subtle hover:text-tc-text-2">
                        Clear
                      </button>
                    )}
                  </div>
                  {hookLogs.length === 0 ? (
                    <div className="text-[9px] text-tc-subtle">No hook executions recorded yet.</div>
                  ) : (
                    hookLogs.slice(0, 20).map((log) => (
                      <div key={log.id} className="rounded border border-tc-border bg-tc-panel p-1.5 text-[9px]">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="font-medium text-tc-text-2">
                            {log.event} ·{' '}
                            <span
                              className={
                                log.status === 'ok'
                                  ? 'text-emerald-700 dark:text-emerald-300'
                                  : log.status === 'blocked' || log.status === 'denied' || log.status === 'error'
                                  ? 'text-red-700 dark:text-red-300'
                                  : 'text-amber-700 dark:text-amber-300'
                              }
                            >
                              {log.status}
                            </span>
                          </span>
                          <span className="text-tc-subtle">
                            {log.origin ? `${log.origin} · ` : ''}
                            {typeof log.exitCode === 'number' ? `exit ${log.exitCode} · ` : ''}
                            {log.durationMs}ms
                          </span>
                        </div>
                        {log.reason && <div className="mt-0.5 text-amber-800 dark:text-amber-200">{log.reason}</div>}
                        {log.stdout && (
                          <div className="mt-0.5 truncate font-mono text-[8px] text-tc-muted">out: {log.stdout}</div>
                        )}
                        {log.stderr && (
                          <div className="mt-0.5 truncate font-mono text-[8px] text-red-700 dark:text-red-300/80">err: {log.stderr}</div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* Hooks List */}
              {filteredHooks.length === 0 ? (
                <div className="rounded border border-dashed border-tc-border p-3 text-center text-[10px] text-tc-subtle">
                  {mergedHooks.length === 0
                    ? 'No hooks configured yet. Use Import to load a Claude Code settings JSON hook safely, or rescan a local workspace.'
                    : 'No hooks match the current filter.'}
                </div>
              ) : (
                filteredHooks.map((h) => {
                  const isExpanded = expandedHookId === h.id;
                  const isTrusted = h.trusted === true;
                  const isImported = Boolean(h.imported) || (extState.importedHooks || []).some((x) => x.id === h.id);
                  const valInfo = hookValidationById[h.id];
                  return (
                    <div key={h.id} className="rounded border border-tc-border bg-tc-surface p-2">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => setExpandedHookId(isExpanded ? null : h.id)}
                          className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-left"
                        >
                          <span className="font-medium text-amber-700 dark:text-amber-300">{h.event}</span>
                          {h.matcher && <span className="rounded bg-tc-elevated px-1 text-[9px] text-tc-text-2">{h.matcher}</span>}
                          <span className="rounded border border-tc-border px-1 text-[8px] uppercase text-tc-muted">{h.scope}</span>
                          <span className="rounded border border-tc-border px-1 text-[8px] text-tc-muted">{h.type}</span>
                          {!h.supported && (
                            <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1 text-[8px] text-amber-700 dark:text-amber-300">unsupported</span>
                          )}
                          {(h.validationErrors?.length || 0) > 0 && (
                            <span className="rounded border border-red-500/40 bg-red-500/10 px-1 text-[8px] text-red-700 dark:text-red-300">invalid</span>
                          )}
                          {h.conflictWarning && (
                            <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1 text-[8px] text-amber-800 dark:text-amber-200">conflict</span>
                          )}
                        </button>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              updateExtState((prev) => ({
                                ...prev,
                                trustedHookIds: (prev.trustedHookIds || []).includes(h.id)
                                  ? (prev.trustedHookIds || []).filter((x) => x !== h.id)
                                  : [...(prev.trustedHookIds || []), h.id],
                              }))
                            }
                            title={isTrusted ? 'Click to revoke execution trust' : 'Click to trust this hook for execution'}
                            className={`flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[9px] ${
                              isTrusted
                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {isTrusted ? <Shield className="h-2.5 w-2.5" /> : <ShieldAlert className="h-2.5 w-2.5" />}
                            {isTrusted ? 'Trusted' : 'Untrusted'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateExtState((prev) => ({
                                ...prev,
                                disabledHookIds: prev.disabledHookIds.includes(h.id)
                                  ? prev.disabledHookIds.filter((x) => x !== h.id)
                                  : [...prev.disabledHookIds, h.id],
                              }))
                            }
                            className={`rounded border px-1.5 py-0.5 text-[9px] ${
                              h.enabled ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-300' : 'border-tc-border text-tc-subtle'
                            }`}
                          >
                            {h.enabled ? 'ON' : 'OFF'}
                          </button>
                        </div>
                      </div>

                      <div className="mt-1 break-all font-mono text-[9px] text-tc-text-2">{h.commandOrUrl}</div>

                      {!h.supported && h.unsupportedReason && (
                        <div className="mt-1 flex items-center gap-1 text-[9px] text-amber-700 dark:text-amber-300">
                          <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                          <span>{h.unsupportedReason}</span>
                        </div>
                      )}
                      {h.conflictWarning && (
                        <div className="mt-1 text-[9px] text-amber-800 dark:text-amber-200">{h.conflictWarning}</div>
                      )}
                      {valInfo && (
                        <div className={`mt-1 flex items-start gap-1 text-[9px] ${valInfo.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-800 dark:text-amber-200'}`}>
                          {valInfo.ok ? <CheckCircle2 className="mt-0.5 h-2.5 w-2.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-2.5 w-2.5 shrink-0" />}
                          <span>{valInfo.messages.join(' ')}</span>
                        </div>
                      )}

                      {isExpanded && (
                        <div className="mt-2 space-y-1 border-t border-tc-border pt-1.5 text-[9px] text-tc-muted">
                          <div>Source: <span className="font-mono text-tc-text-2">{h.sourcePath}</span>{h.sourceLabel ? ` (${h.sourceLabel})` : ''}</div>
                          <div>Timeout: <span className="text-tc-text-2">{h.timeoutMs}ms</span> · Policy: <span className="text-tc-text-2">{h.failurePolicy || 'optional'}</span>{h.async ? ' · async' : ''}</div>
                          <div>Executions: <span className="text-tc-text-2">{h.executionCount || 0}</span>{h.lastStatus ? ` · Last: ${h.lastStatus}` : ''}</div>
                          {h.envVarNames && h.envVarNames.length > 0 && (
                            <div>Env Keys (values redacted): <span className="font-mono text-amber-800 dark:text-amber-200">{h.envVarNames.join(', ')}</span></div>
                          )}
                          {h.unknownKeys && Object.keys(h.unknownKeys).length > 0 && (
                            <div>Preserved Unknown Keys: <span className="font-mono text-tc-text-2">{Object.keys(h.unknownKeys).join(', ')}</span></div>
                          )}
                          {h.validationErrors && h.validationErrors.length > 0 && (
                            <div className="text-red-700 dark:text-red-300">Errors: {h.validationErrors.join(' | ')}</div>
                          )}
                          <div className="flex flex-wrap items-center gap-1 pt-1">
                            <button
                              type="button"
                              onClick={() => handleValidateHook(h)}
                              className="rounded border border-tc-border bg-tc-elevated px-1.5 py-0.5 text-[9px] text-tc-text-2 hover:border-emerald-500/40"
                            >
                              Validate
                            </button>
                            <button
                              type="button"
                              onClick={() => handleEditCopyHook(h)}
                              className="rounded border border-tc-border bg-tc-elevated px-1.5 py-0.5 text-[9px] text-tc-text-2 hover:border-amber-500/40"
                            >
                              Edit Copy
                            </button>
                            {isImported && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateExtState((prev) => ({
                                    ...prev,
                                    importedHooks: (prev.importedHooks || []).filter((x) => x.id !== h.id),
                                    trustedHookIds: (prev.trustedHookIds || []).filter((x) => x !== h.id),
                                    disabledHookIds: prev.disabledHookIds.filter((x) => x !== h.id),
                                  }))
                                }
                                className="flex items-center gap-0.5 rounded border border-red-500/30 bg-red-500/10 px-1.5 py-0.5 text-[9px] text-red-700 dark:text-red-300 hover:bg-red-500/20"
                              >
                                <Trash2 className="h-2.5 w-2.5" />
                                Delete
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {scan && scan.redactedEnvKeys.length > 0 && (
                <div className="rounded border border-amber-500/20 bg-amber-500/5 p-2 text-[9px] text-amber-800 dark:text-amber-200">
                  <div className="mb-1 flex items-center gap-1 font-medium">
                    <ShieldAlert className="h-3 w-3" />
                    <span>Redacted Settings Env Keys ({scan.redactedEnvKeys.length})</span>
                  </div>
                  <div className="font-mono text-tc-muted">{scan.redactedEnvKeys.join(', ')}</div>
                </div>
              )}
            </div>
          );
        })()}

        {/* ================= RULES & UNIFIED MEMORY ================= */}
        {subTab === 'rules' && (
          <MemoryManagerPanel
            workspaceId={workspaceId}
            unifiedSnap={unifiedSnap}
            mergedRules={mergedRules}
            outputStyle={outputStyle}
            onChangeOutputStyle={onChangeOutputStyle}
            systemPromptAppend={systemPromptAppend}
            onChangeSystemPromptAppend={onChangeSystemPromptAppend}
            onInsertPrompt={onInsertPrompt}
            onToast={onToast}
          />
        )}

        {/* ================= MCP ================= */}
        {subTab === 'mcp' && (() => {
          const allTools = listUnifiedMcpTools(undefined, unifiedSnap);
          const mcpCounts = {
            total: mergedMcp.length,
            trusted: mergedMcp.filter((m) => m.trusted).length,
            untrusted: mergedMcp.filter((m) => !m.trusted).length,
            connected: mergedMcp.filter((m) => m.enabled && m.trusted && m.status === 'connected').length,
            disconnected: mergedMcp.filter((m) => m.status === 'disconnected').length,
            failed: mergedMcp.filter((m) => m.status === 'error' || m.status === 'failed' || m.status === 'auth_required').length,
            disabled: mergedMcp.filter((m) => !m.enabled).length,
            unsupported: mergedMcp.filter((m) => m.status === 'unsupported').length,
            tools: allTools.length,
          };
          const q = mcpSearch.trim().toLowerCase();
          const visibleMcp = mergedMcp.filter((m) => {
            if (mcpStatusFilter === 'trusted' && !m.trusted) return false;
            if (mcpStatusFilter === 'untrusted' && m.trusted) return false;
            if (mcpStatusFilter === 'connected' && m.status !== 'connected') return false;
            if (mcpStatusFilter === 'disabled' && m.enabled) return false;
            if (mcpStatusFilter === 'failed' && m.status !== 'error' && m.status !== 'failed' && m.status !== 'auth_required') return false;
            if (q && !`${m.name} ${m.transport} ${m.source} ${m.url || ''} ${m.command || ''}`.toLowerCase().includes(q)) return false;
            return true;
          });
          return (
            <div className="space-y-2">
              <div className="text-[9px] text-tc-subtle">
                One shared MCP registry powers both <strong>Claude Code Terminal</strong> and <strong>Automatic CLI</strong>. Servers always require explicit <strong>Trust</strong> before connecting; credential values are never stored or shown.
              </div>

              {/* KPI Overview Strip */}
              <div className="grid grid-cols-3 gap-1 rounded border border-tc-border bg-tc-surface p-1.5 text-[9px]">
                <div className="text-tc-muted">Total: <strong className="text-tc-text-2">{mcpCounts.total}</strong></div>
                <div className="text-tc-muted">Trusted: <strong className="text-emerald-700 dark:text-emerald-300">{mcpCounts.trusted}</strong></div>
                <div className="text-tc-muted">Untrusted: <strong className="text-amber-700 dark:text-amber-300">{mcpCounts.untrusted}</strong></div>
                <div className="text-tc-muted">Connected: <strong className="text-emerald-700 dark:text-emerald-300">{mcpCounts.connected}</strong></div>
                <div className="text-tc-muted">Failed: <strong className="text-red-700 dark:text-red-300">{mcpCounts.failed}</strong></div>
                <div className="text-tc-muted">Tools: <strong className="text-sky-700 dark:text-sky-300">{mcpCounts.tools}</strong></div>
                <div className="text-tc-muted">Disconn: <strong className="text-tc-text-2">{mcpCounts.disconnected}</strong></div>
                <div className="text-tc-muted">Disabled: <strong className="text-tc-muted">{mcpCounts.disabled}</strong></div>
                <div className="text-tc-muted">Unsupp: <strong className="text-orange-700 dark:text-orange-300">{mcpCounts.unsupported}</strong></div>
              </div>

              {/* Search & Status Filter (stacked compactly) */}
              <div className="space-y-1">
                <div className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1">
                  <Search className="h-3 w-3 shrink-0 text-tc-subtle" />
                  <input
                    value={mcpSearch}
                    onChange={(e) => setMcpSearch(e.target.value)}
                    placeholder="Filter MCP servers by name, transport, source..."
                    className="min-w-0 flex-1 bg-transparent text-[10px] text-tc-text-2 outline-none placeholder:text-tc-subtle"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <select
                    value={mcpStatusFilter}
                    onChange={(e) => setMcpStatusFilter(e.target.value)}
                    className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-[9px] text-tc-text-2 outline-none"
                  >
                    <option value="all">All ({mcpCounts.total})</option>
                    <option value="connected">Connected ({mcpCounts.connected})</option>
                    <option value="trusted">Trusted ({mcpCounts.trusted})</option>
                    <option value="untrusted">Untrusted ({mcpCounts.untrusted})</option>
                    <option value="failed">Failed ({mcpCounts.failed})</option>
                    <option value="disabled">Disabled ({mcpCounts.disabled})</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => { setShowImportMcpJson((v) => !v); setShowAddMcp(false); }}
                    className="flex items-center gap-0.5 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[9px] text-amber-700 dark:text-amber-300 hover:bg-amber-500/20"
                  >
                    <FilePlus2 className="h-2.5 w-2.5" />
                    <span>Import</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => { setShowAddMcp((v) => !v); setShowImportMcpJson(false); }}
                    className="flex items-center gap-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
                  >
                    <span>+ Add</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportMcpJson}
                    disabled={mergedMcp.length === 0}
                    className="flex items-center gap-0.5 rounded border border-tc-border px-1.5 py-0.5 text-[9px] text-tc-text-2 hover:bg-tc-elevated disabled:opacity-40"
                  >
                    <Download className="h-2.5 w-2.5" />
                    <span>Export</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowMcpTools((v) => !v)}
                    className={`rounded border px-1.5 py-0.5 text-[9px] ${showMcpTools ? 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300' : 'border-tc-border text-tc-text-2'}`}
                  >
                    Tools ({allTools.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowMcpLogs((v) => !v)}
                    className={`rounded border px-1.5 py-0.5 text-[9px] ${showMcpLogs ? 'border-violet-500/40 bg-violet-500/15 text-violet-700 dark:text-violet-300' : 'border-tc-border text-tc-text-2'}`}
                  >
                    Log ({unifiedSnap.mcpLogs.length})
                  </button>
                </div>
              </div>

              {/* Import .mcp.json Drawer */}
              {showImportMcpJson && (
                <div className="space-y-1.5 rounded border border-amber-500/30 bg-tc-surface p-2">
                  <div className="flex items-center justify-between text-[10px] font-medium text-amber-700 dark:text-amber-300">
                    <span>Import MCP Config (.mcp.json)</span>
                    <button type="button" onClick={() => setShowImportMcpJson(false)} className="text-tc-subtle hover:text-tc-text-2">
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    <input
                      value={importMcpLabel}
                      onChange={(e) => setImportMcpLabel(e.target.value)}
                      placeholder="Source label"
                      className="min-w-0 flex-1 rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-[9px] text-tc-text-2 outline-none"
                    />
                    <select
                      value={importMcpScope}
                      onChange={(e) => setImportMcpScope(e.target.value as 'project' | 'user' | 'plugin' | 'custom')}
                      className="rounded border border-tc-border bg-tc-surface px-1 py-0.5 text-[9px] text-tc-text-2 outline-none"
                    >
                      <option value="project">project</option>
                      <option value="user">user</option>
                      <option value="plugin">plugin</option>
                      <option value="custom">custom</option>
                    </select>
                  </div>
                  <textarea
                    value={importMcpDraft}
                    onChange={(e) => setImportMcpDraft(e.target.value)}
                    rows={6}
                    className="w-full rounded border border-tc-border bg-tc-panel p-1.5 font-mono text-[9px] text-tc-text-2 outline-none"
                  />
                  {importMcpFeedback && (
                    <div className="text-[9px] text-amber-800 dark:text-amber-200">{importMcpFeedback}</div>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="text-[8px] text-tc-subtle">Env &amp; header values stripped automatically</span>
                    <button
                      type="button"
                      onClick={handleImportMcpJson}
                      className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[9px] font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/25"
                    >
                      Import Untrusted
                    </button>
                  </div>
                </div>
              )}

              {/* Add MCP Server Form */}
              {showAddMcp && (
                <div className="space-y-1.5 rounded border border-emerald-500/30 bg-tc-surface p-2">
                  <div className="flex items-center justify-between text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                    <span>Add MCP Server</span>
                    <button type="button" onClick={() => setShowAddMcp(false)} className="text-tc-subtle hover:text-tc-text-2">
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                  <div className="flex gap-1">
                    <input
                      value={newMcpName}
                      onChange={(e) => setNewMcpName(e.target.value)}
                      placeholder="server-name"
                      className="min-w-0 flex-1 rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-[9px] text-tc-text-2 outline-none"
                    />
                    <select
                      value={newMcpTransport}
                      onChange={(e) => setNewMcpTransport(e.target.value as 'stdio' | 'http' | 'sse')}
                      className="rounded border border-tc-border bg-tc-surface px-1 py-0.5 text-[9px] text-tc-text-2 outline-none"
                    >
                      <option value="http">http</option>
                      <option value="stdio">stdio</option>
                      <option value="sse">sse (legacy)</option>
                    </select>
                    <select
                      value={newMcpScope}
                      onChange={(e) => setNewMcpScope(e.target.value as 'project' | 'user' | 'plugin' | 'custom')}
                      className="rounded border border-tc-border bg-tc-surface px-1 py-0.5 text-[9px] text-tc-text-2 outline-none"
                    >
                      <option value="custom">custom</option>
                      <option value="project">project</option>
                      <option value="user">user</option>
                    </select>
                  </div>
                  <input
                    value={newMcpCommandOrUrl}
                    onChange={(e) => setNewMcpCommandOrUrl(e.target.value)}
                    placeholder={newMcpTransport === 'stdio' ? 'Command (e.g. npx)' : 'https://mcp.example.com/mcp'}
                    className="w-full rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9px] text-tc-text-2 outline-none"
                  />
                  {newMcpTransport === 'stdio' && (
                    <input
                      value={newMcpArgs}
                      onChange={(e) => setNewMcpArgs(e.target.value)}
                      placeholder="Args (e.g. -y @modelcontextprotocol/server-filesystem .)"
                      className="w-full rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9px] text-tc-text-2 outline-none"
                    />
                  )}
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleAddMcpServer}
                      className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[9px] text-emerald-800 dark:text-emerald-200"
                    >
                      Add as Untrusted
                    </button>
                  </div>
                </div>
              )}

              {/* Connected Tool Explorer */}
              {showMcpTools && (
                <div className="space-y-1.5 rounded border border-sky-500/30 bg-tc-surface p-2">
                  <div className="text-[10px] font-medium text-sky-700 dark:text-sky-300">MCP Tool Explorer ({allTools.length})</div>
                  {allTools.length === 0 ? (
                    <div className="text-[9px] text-tc-subtle">No connected MCP tools yet. Trust and connect a server to inspect its tools.</div>
                  ) : (
                    allTools.map((t) => (
                      <div key={t.qualifiedName} className="rounded border border-tc-border bg-tc-surface p-1.5 text-[9px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-mono text-sky-800 dark:text-sky-200">{t.qualifiedName}</span>
                          <button
                            type="button"
                            onClick={() => {
                              setMcpTestToolKey(mcpTestToolKey === t.qualifiedName ? null : t.qualifiedName);
                              setMcpTestArgsDraft('{}');
                              setMcpTestResult(null);
                            }}
                            className="rounded border border-sky-500/30 px-1 py-0.5 text-[8px] text-sky-700 dark:text-sky-300"
                          >
                            Test Tool
                          </button>
                        </div>
                        <div className="text-tc-muted">{t.serverName} · {t.description || 'No description'}</div>
                        {t.requiredFields && t.requiredFields.length > 0 && (
                          <div className="text-[8px] text-amber-700 dark:text-amber-300/80">required: {t.requiredFields.join(', ')}</div>
                        )}
                        {t.permissionHint && (
                          <div className="text-[8px] text-tc-subtle">permission: {t.permissionHint}</div>
                        )}
                        {mcpTestToolKey === t.qualifiedName && (
                          <div className="mt-1 space-y-1 border-t border-tc-border pt-1">
                            <textarea
                              value={mcpTestArgsDraft}
                              onChange={(e) => setMcpTestArgsDraft(e.target.value)}
                              rows={3}
                              className="w-full rounded border border-tc-border bg-tc-panel p-1 font-mono text-[9px] text-tc-text-2 outline-none"
                            />
                            <button
                              type="button"
                              disabled={testingMcpTool}
                              onClick={() => void handleTestMcpTool(t.qualifiedName)}
                              className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[9px] text-emerald-800 dark:text-emerald-200 disabled:opacity-40"
                            >
                              {testingMcpTool ? 'Running…' : 'Run Confirmed Call'}
                            </button>
                            {mcpTestResult && (
                              <pre className={`max-h-28 overflow-auto whitespace-pre-wrap rounded p-1 font-mono text-[8px] ${mcpTestResult.ok ? 'bg-emerald-500/30 text-emerald-800 dark:text-emerald-200' : 'bg-red-500/30 text-red-800 dark:text-red-200'}`}>
                                {mcpTestResult.text}
                              </pre>
                            )}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* Shared Execution Log */}
              {showMcpLogs && (
                <div className="space-y-1 rounded border border-violet-500/30 bg-tc-surface p-2">
                  <div className="flex items-center justify-between text-[10px] font-medium text-violet-700 dark:text-violet-300">
                    <span>Shared MCP Execution Log ({unifiedSnap.mcpLogs.length})</span>
                    {unifiedSnap.mcpLogs.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          clearMcpExecutionLogs();
                          updateUnifiedRuntime(() => ({ mcpLogs: [] }));
                          onToast('Cleared persisted MCP logs.', 'info');
                        }}
                        className="text-[8px] text-tc-muted hover:text-tc-text-2"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  {unifiedSnap.mcpLogs.length === 0 ? (
                    <div className="text-[9px] text-tc-subtle">No MCP calls executed yet.</div>
                  ) : (
                    unifiedSnap.mcpLogs.slice(0, 25).map((l) => (
                      <div key={l.id} className="rounded border border-tc-border bg-tc-surface p-1.5 text-[9px]">
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate font-mono text-tc-text-2">{l.serverName}.{l.toolName}</span>
                          <span className="text-[8px] text-tc-muted">{l.origin} · {l.status} · {l.durationMs}ms</span>
                        </div>
                        {(l.error || l.resultSummary) && (
                          <div className={`mt-0.5 truncate text-[8px] ${l.error ? 'text-red-700 dark:text-red-300' : 'text-emerald-700 dark:text-emerald-300/80'}`}>
                            {l.error || l.resultSummary}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* Server Cards */}
              {visibleMcp.length === 0 ? (
                <div className="rounded border border-dashed border-tc-border p-3 text-center text-[10px] text-tc-subtle">
                  {mergedMcp.length === 0
                    ? <>No MCP servers registered. Import <code className="text-tc-text-2">.mcp.json</code> or click <strong>+ Add</strong>.</>
                    : 'No MCP servers match the current filter.'}
                </div>
              ) : (
                visibleMcp.map((m) => {
                  const isExpanded = expandedMcpId === m.id;
                  const validation = mcpValidationById[m.id];
                  const isConnected = m.status === 'connected';
                  return (
                    <div key={m.id} className={`rounded border bg-tc-surface p-2 ${!m.enabled ? 'border-tc-border opacity-65' : 'border-tc-border'}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => setExpandedMcpId(isExpanded ? null : m.id)}
                            className="text-left font-medium text-emerald-700 dark:text-emerald-300 hover:underline"
                          >
                            {m.name}
                          </button>
                          <div className="text-[9px] text-tc-subtle">
                            {m.transport} · {m.scope} · {m.source}{m.authMethod ? ` · auth:${m.authMethod}` : ''}
                          </div>
                        </div>
                        <span className={`shrink-0 rounded border px-1 py-0.5 text-[8px] ${
                          m.status === 'connected'
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : m.status === 'untrusted'
                            ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                            : m.status === 'error' || m.status === 'failed' || m.status === 'auth_required'
                            ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                            : m.status === 'unsupported'
                            ? 'border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-300'
                            : 'border-tc-border text-tc-muted'
                        }`}>
                          {m.status}
                        </span>
                      </div>
                      <div className="mt-1 break-all font-mono text-[9px] text-tc-muted">
                        {m.url || [m.command, ...(m.args || [])].filter(Boolean).join(' ')}
                      </div>
                      {m.conflictWarning && (
                        <div className="mt-1 text-[9px] text-amber-700 dark:text-amber-300">Conflict: {m.conflictWarning}</div>
                      )}
                      {m.validationErrors && m.validationErrors.length > 0 && (
                        <div className="mt-1 text-[9px] text-orange-700 dark:text-orange-300">{m.validationErrors.join(' · ')}</div>
                      )}
                      {m.envVarNames.length > 0 && (
                        <div className="mt-1 text-[9px] text-amber-700 dark:text-amber-300/80">
                          Env keys (redacted): {m.envVarNames.join(', ')}
                        </div>
                      )}
                      {m.headersRedacted && m.headersRedacted.length > 0 && (
                        <div className="mt-0.5 text-[9px] text-amber-700 dark:text-amber-300/80">
                          Header keys (redacted): {m.headersRedacted.join(', ')}
                        </div>
                      )}
                      {m.lastError && (
                        <div className="mt-1 text-[9px] text-red-700 dark:text-red-300">{m.lastError}</div>
                      )}
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            updateExtState((prev) => ({
                              ...prev,
                              trustedMcpIds: prev.trustedMcpIds.includes(m.id)
                                ? prev.trustedMcpIds.filter((x) => x !== m.id)
                                : [...prev.trustedMcpIds, m.id],
                            }))
                          }
                          className={`flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[9px] ${
                            m.trusted ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'border-amber-500/30 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          <Shield className="h-2.5 w-2.5" />
                          <span>{m.trusted ? 'Trusted' : 'Trust'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateExtState((prev) => ({
                              ...prev,
                              disabledMcpIds: prev.disabledMcpIds.includes(m.id)
                                ? prev.disabledMcpIds.filter((x) => x !== m.id)
                                : [...prev.disabledMcpIds, m.id],
                            }))
                          }
                          className={`rounded border px-1.5 py-0.5 text-[9px] ${
                            m.enabled ? 'border-emerald-500/30 text-emerald-700 dark:text-emerald-300' : 'border-tc-border text-tc-muted'
                          }`}
                        >
                          {m.enabled ? 'ON' : 'OFF'}
                        </button>
                        {isConnected ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleDisconnectMcp(m)}
                              className="flex items-center gap-0.5 rounded border border-red-500/30 bg-red-500/10 px-1.5 py-0.5 text-[9px] text-red-700 dark:text-red-300"
                            >
                              <Square className="h-2.5 w-2.5" />
                              <span>Disconnect</span>
                            </button>
                            <button
                              type="button"
                              disabled={probingMcpId === m.id}
                              onClick={() => void handleProbeMcp(m)}
                              className="rounded border border-sky-500/30 px-1.5 py-0.5 text-[9px] text-sky-700 dark:text-sky-300 disabled:opacity-40"
                            >
                              {probingMcpId === m.id ? 'Reconnecting…' : 'Reconnect'}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={!m.trusted || !m.enabled || probingMcpId === m.id}
                            onClick={() => void handleProbeMcp(m)}
                            className="flex items-center gap-0.5 rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[9px] text-sky-700 dark:text-sky-300 disabled:opacity-40"
                          >
                            <Play className="h-2.5 w-2.5" />
                            <span>{probingMcpId === m.id ? 'Connecting…' : 'Connect'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleValidateMcp(m)}
                          className="rounded border border-tc-border px-1.5 py-0.5 text-[9px] text-tc-text-2 hover:bg-tc-elevated"
                        >
                          Validate
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedMcpId(isExpanded ? null : m.id)}
                          className="rounded border border-tc-border px-1.5 py-0.5 text-[9px] text-tc-muted hover:text-tc-text-2"
                        >
                          {isExpanded ? 'Hide' : 'Details'}
                        </button>
                        {m.imported && (
                          <button
                            type="button"
                            onClick={() => handleDeleteImportedMcp(m)}
                            className="rounded border border-red-500/20 px-1.5 py-0.5 text-[9px] text-red-700 dark:text-red-300/80 hover:bg-red-500/10"
                            title="Delete imported copy only"
                          >
                            <Trash2 className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                      {isExpanded && (
                        <div className="mt-2 space-y-1.5 border-t border-tc-border pt-1.5 text-[9px]">
                          {(m.protocolVersion || m.serverVersion) && (
                            <div className="text-tc-muted">
                              Protocol: <span className="text-tc-text-2">{m.protocolVersion || 'n/a'}</span>
                              {m.serverVersion ? <> · Server: <span className="text-tc-text-2">{m.serverVersion}</span></> : null}
                            </div>
                          )}
                          {m.capabilities && Object.keys(m.capabilities).length > 0 && (
                            <div className="text-tc-muted">Capabilities: <span className="font-mono text-tc-text-2">{Object.keys(m.capabilities).join(', ')}</span></div>
                          )}
                          {m.unknownKeys && Object.keys(m.unknownKeys).length > 0 && (
                            <div className="text-tc-muted">Preserved unknown fields: <span className="font-mono text-tc-text-2">{Object.keys(m.unknownKeys).join(', ')}</span></div>
                          )}
                          {validation && (
                            <div className={`rounded border p-1 ${validation.ok ? 'border-emerald-500/30 bg-emerald-500/20 text-emerald-800 dark:text-emerald-200' : 'border-red-500/30 bg-red-500/20 text-red-800 dark:text-red-200'}`}>
                              {validation.messages.join(' · ')}
                            </div>
                          )}
                          {m.tools.length > 0 && (
                            <div>
                              <div className="font-medium text-emerald-800 dark:text-emerald-200">Tools ({m.tools.length})</div>
                              {m.tools.map((t) => (
                                <div key={t.qualifiedName} className="ml-1 font-mono text-[8px] text-tc-text-2">
                                  • {t.name}{t.requiredFields?.length ? ` (req: ${t.requiredFields.join(', ')})` : ''}
                                </div>
                              ))}
                            </div>
                          )}
                          {(m.resources.length > 0 || (m.resourceTemplates?.length || 0) > 0) && (
                            <div>
                              <div className="font-medium text-sky-800 dark:text-sky-200">Resources ({m.resources.length + (m.resourceTemplates?.length || 0)})</div>
                              {m.resources.map((r) => (
                                <div key={r.uri} className="ml-1 space-y-0.5 text-[8px] text-tc-text-2">
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="truncate font-mono">{r.name}: {r.uri}</span>
                                    <button type="button" onClick={() => void handleInspectMcpResource(m, r.uri)} className="text-sky-700 dark:text-sky-300 hover:underline">Read</button>
                                  </div>
                                  {mcpResourcePreview[`${m.id}:${r.uri}`] && (
                                    <pre className="max-h-20 overflow-auto whitespace-pre-wrap rounded bg-tc-panel p-1 text-tc-text-2">{mcpResourcePreview[`${m.id}:${r.uri}`]}</pre>
                                  )}
                                </div>
                              ))}
                              {(m.resourceTemplates || []).map((rt) => (
                                <div key={rt.uriTemplate || rt.uri} className="ml-1 font-mono text-[8px] text-tc-muted">
                                  template: {rt.uriTemplate || rt.uri}
                                </div>
                              ))}
                            </div>
                          )}
                          {m.prompts.length > 0 && (
                            <div>
                              <div className="font-medium text-violet-800 dark:text-violet-200">Prompts ({m.prompts.length})</div>
                              {m.prompts.map((p) => (
                                <div key={p.name} className="ml-1 space-y-0.5 text-[8px] text-tc-text-2">
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="truncate font-mono">{p.name}</span>
                                    <button type="button" onClick={() => void handleInspectMcpPrompt(m, p.name)} className="text-violet-700 dark:text-violet-300 hover:underline">Inspect</button>
                                  </div>
                                  {mcpPromptPreview[`${m.id}:${p.name}`] && (
                                    <pre className="max-h-20 overflow-auto whitespace-pre-wrap rounded bg-tc-panel p-1 text-tc-text-2">{mcpPromptPreview[`${m.id}:${p.name}`]}</pre>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          );
        })()}

        {/* ================= PLUGINS ================= */}
        {subTab === 'plugins' && (() => {
          const totalCount = mergedPlugins.length;
          const installedCount = mergedPlugins.filter((p) => p.installed).length;
          const enabledCount = mergedPlugins.filter((p) => p.enabled).length;
          const activeCount = mergedPlugins.filter((p) => p.active && p.enabled && p.trusted).length;
          const untrustedCount = mergedPlugins.filter((p) => !p.trusted).length;
          const partialCount = mergedPlugins.filter((p) => p.compatStatus === 'partial').length;
          const errorCount = mergedPlugins.filter((p) => p.compatStatus === 'invalid' || p.lifecycleStatus === 'error').length;

          const q = pluginSearch.trim().toLowerCase();
          const filteredPlugins = mergedPlugins.filter((p) => {
            if (pluginStatusFilter === 'active' && !p.active) return false;
            if (pluginStatusFilter === 'enabled' && !p.enabled) return false;
            if (pluginStatusFilter === 'untrusted' && p.trusted) return false;
            if (pluginStatusFilter === 'partial' && p.compatStatus !== 'partial') return false;
            if (pluginStatusFilter === 'error' && p.compatStatus !== 'invalid' && p.lifecycleStatus !== 'error') return false;
            if (!q) return true;
            return (
              p.name.toLowerCase().includes(q) ||
              (p.description || '').toLowerCase().includes(q) ||
              (p.scope || '').toLowerCase().includes(q) ||
              (p.source || '').toLowerCase().includes(q) ||
              (p.marketplace || '').toLowerCase().includes(q)
            );
          });

          const pluginLogs = unifiedSnap.pluginLogs || [];

          return (
            <div className="space-y-2.5">
              {/* KPI overview strip (balanced 4 + 3 rows for narrow sidebar) */}
              <div className="space-y-1">
                <div className="grid grid-cols-4 gap-1 text-center">
                  <div className="rounded border border-tc-border bg-tc-surface px-0.5 py-1">
                    <div className="text-[11px] font-semibold text-tc-text-2">{totalCount}</div>
                    <div className="text-[8px] uppercase text-tc-subtle">Total</div>
                  </div>
                  <div className="rounded border border-tc-border bg-tc-surface px-0.5 py-1">
                    <div className="text-[11px] font-semibold text-sky-700 dark:text-sky-300">{installedCount}</div>
                    <div className="text-[8px] uppercase text-tc-subtle">Inst.</div>
                  </div>
                  <div className="rounded border border-tc-border bg-tc-surface px-0.5 py-1">
                    <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">{enabledCount}</div>
                    <div className="text-[8px] uppercase text-tc-subtle">On</div>
                  </div>
                  <div className="rounded border border-tc-border bg-tc-surface px-0.5 py-1">
                    <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">{activeCount}</div>
                    <div className="text-[8px] uppercase text-tc-subtle">Active</div>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1 text-center">
                  <div className="rounded border border-tc-border bg-tc-surface px-0.5 py-1">
                    <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">{untrustedCount}</div>
                    <div className="text-[8px] uppercase text-tc-subtle">Untrusted</div>
                  </div>
                  <div className="rounded border border-tc-border bg-tc-surface px-0.5 py-1">
                    <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">{partialCount}</div>
                    <div className="text-[8px] uppercase text-tc-subtle">Partial</div>
                  </div>
                  <div className="rounded border border-tc-border bg-tc-surface px-0.5 py-1">
                    <div className="text-[11px] font-semibold text-rose-700 dark:text-rose-400">{errorCount}</div>
                    <div className="text-[8px] uppercase text-tc-subtle">Errors</div>
                  </div>
                </div>
              </div>

              {/* Search, filter & drawer toggles */}
              <div className="flex flex-wrap items-center gap-1">
                <div className="relative min-w-[120px] flex-1">
                  <Search className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-tc-subtle" />
                  <input
                    value={pluginSearch}
                    onChange={(e) => setPluginSearch(e.target.value)}
                    placeholder="Filter plugins..."
                    aria-label="Filter plugins"
                    className="w-full rounded border border-tc-border bg-tc-surface py-1 pl-6 pr-2 text-[10px] text-tc-text-2 outline-none"
                  />
                </div>
                <select
                  value={pluginStatusFilter}
                  onChange={(e) => setPluginStatusFilter(e.target.value as typeof pluginStatusFilter)}
                  aria-label="Filter plugins by status"
                  className="rounded border border-tc-border bg-tc-surface px-1.5 py-1 text-[10px] text-tc-text-2"
                >
                  <option value="all">All</option>
                  <option value="active">Active</option>
                  <option value="enabled">Enabled</option>
                  <option value="untrusted">Untrusted</option>
                  <option value="partial">Partial</option>
                  <option value="error">Errors</option>
                </select>
                <button
                  type="button"
                  onClick={() => setShowImportPlugin((v) => !v)}
                  className={`rounded border px-2 py-1 text-[9px] ${
                    showImportPlugin ? 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300' : 'border-tc-border bg-tc-elevated text-tc-text-2'
                  }`}
                >
                  Import
                </button>
                <button
                  type="button"
                  onClick={() => setShowMarketplaces((v) => !v)}
                  className={`rounded border px-2 py-1 text-[9px] ${
                    showMarketplaces ? 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300' : 'border-tc-border bg-tc-elevated text-tc-text-2'
                  }`}
                >
                  Marketplaces ({mergedMarketplaces.length})
                </button>
                <button
                  type="button"
                  onClick={() => setShowPluginLogs((v) => !v)}
                  className={`rounded border px-2 py-1 text-[9px] ${
                    showPluginLogs ? 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300' : 'border-tc-border bg-tc-elevated text-tc-text-2'
                  }`}
                >
                  Log ({pluginLogs.length})
                </button>
              </div>

              {/* Import Plugin Drawer (JSON / Bundle / ZIP) */}
              {showImportPlugin && (
                <div className="space-y-1.5 rounded border border-sky-500/30 bg-tc-surface p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-300">Import Plugin (Always Untrusted)</span>
                    <button
                      type="button"
                      aria-label="Close import drawer"
                      onClick={() => setShowImportPlugin(false)}
                      className="text-tc-subtle hover:text-tc-text-2"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <input
                      value={importPluginLabel}
                      onChange={(e) => setImportPluginLabel(e.target.value)}
                      placeholder="Source label"
                      className="min-w-0 flex-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10px] text-tc-text-2 outline-none"
                    />
                    <select
                      value={importPluginScope}
                      onChange={(e) => setImportPluginScope(e.target.value as PluginRecord['scope'])}
                      aria-label="Plugin import scope"
                      className="rounded border border-tc-border bg-tc-surface px-1.5 py-1 text-[10px] text-tc-text-2"
                    >
                      <option value="custom">custom</option>
                      <option value="project">project</option>
                      <option value="local">local</option>
                      <option value="user">user</option>
                      <option value="marketplace">marketplace</option>
                    </select>
                  </div>
                  <textarea
                    value={importPluginDraft}
                    onChange={(e) => setImportPluginDraft(e.target.value)}
                    rows={6}
                    aria-label="Plugin manifest or bundle JSON"
                    className="w-full rounded border border-tc-border bg-tc-panel p-1.5 font-mono text-[9px] text-tc-text-2 outline-none"
                  />
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={handleImportPluginJson}
                      className="rounded border border-emerald-500/30 bg-emerald-500/15 px-2 py-1 text-[9px] text-emerald-700 dark:text-emerald-300"
                    >
                      Import JSON / Bundle
                    </button>
                    <input
                      ref={pluginZipInputRef}
                      type="file"
                      accept=".zip"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleImportPluginZip(f);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => pluginZipInputRef.current?.click()}
                      className="rounded border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-[9px] text-sky-700 dark:text-sky-300"
                    >
                      Import .ZIP Archive
                    </button>
                    <span className="text-[8px] text-tc-subtle">Zip-slip, symlinks & oversized archives blocked</span>
                  </div>
                  {importPluginFeedback && (
                    <div className="rounded border border-tc-border bg-tc-panel px-2 py-1 text-[9px] text-tc-text-2">
                      {importPluginFeedback}
                    </div>
                  )}
                </div>
              )}

              {/* Marketplaces Drawer */}
              {showMarketplaces && (
                <div className="space-y-1.5 rounded border border-tc-border bg-tc-surface p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-tc-text-2">
                      Marketplace Catalogs ({mergedMarketplaces.length})
                    </span>
                    <button
                      type="button"
                      aria-label="Close marketplaces drawer"
                      onClick={() => setShowMarketplaces(false)}
                      className="text-tc-subtle hover:text-tc-text-2"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                  <div className="text-[9px] text-tc-subtle">
                    Load a local or pasted <code className="text-tc-muted">.claude-plugin/marketplace.json</code>. Listings never auto-install or auto-activate.
                  </div>
                  <textarea
                    value={importMarketplaceDraft}
                    onChange={(e) => setImportMarketplaceDraft(e.target.value)}
                    rows={5}
                    aria-label="Marketplace JSON"
                    className="w-full rounded border border-tc-border bg-tc-panel p-1.5 font-mono text-[9px] text-tc-text-2 outline-none"
                  />
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleImportMarketplaceJson}
                      className="rounded border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-[9px] text-sky-700 dark:text-sky-300"
                    >
                      Load Marketplace JSON
                    </button>
                  </div>
                  {importMarketplaceFeedback && (
                    <div className="rounded border border-tc-border bg-tc-panel px-2 py-1 text-[9px] text-tc-text-2">
                      {importMarketplaceFeedback}
                    </div>
                  )}
                  {mergedMarketplaces.map((mk) => (
                    <div key={mk.id} className="space-y-1 rounded border border-tc-border bg-tc-panel p-1.5">
                      <div className="flex items-center justify-between text-[10px]">
                        <span className="font-medium text-tc-text-2">
                          {mk.name}{mk.version ? ` v${mk.version}` : ''}
                        </span>
                        <span className="text-[9px] text-tc-subtle">{mk.plugins.length} listings</span>
                      </div>
                      {mk.owner?.name && <div className="text-[9px] text-tc-subtle">Owner: {mk.owner.name}</div>}
                      {mk.description && <div className="text-[9px] text-tc-muted">{mk.description}</div>}
                      <div className="space-y-1 pt-0.5">
                        {mk.plugins.map((entry) => (
                          <div key={`${mk.id}:${entry.name}`} className="flex items-start justify-between gap-2 rounded border border-tc-border bg-tc-surface p-1.5">
                            <div className="min-w-0">
                              <div className="text-[9px] font-medium text-tc-text-2">
                                {entry.name} <span className="text-tc-subtle">({entry.sourceKind} · {entry.compatStatus})</span>
                              </div>
                              {entry.description && <div className="text-[8px] text-tc-muted">{entry.description}</div>}
                              {entry.warnings.length > 0 && (
                                <div className="text-[8px] text-amber-700 dark:text-amber-300">{entry.warnings.join(' ')}</div>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => handleRegisterMarketplaceListing(entry, mk.name)}
                              className="shrink-0 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[8px] text-amber-700 dark:text-amber-300"
                            >
                              Stage Untrusted
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Shared Plugin Execution Log */}
              {showPluginLogs && (
                <div className="space-y-1.5 rounded border border-tc-border bg-tc-surface p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-tc-text-2">
                      Shared Plugin Log ({pluginLogs.length})
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={handleClearPluginLogs}
                        className="rounded border border-tc-border px-1.5 py-0.5 text-[8px] text-tc-muted hover:text-tc-text-2"
                      >
                        Clear
                      </button>
                      <button
                        type="button"
                        aria-label="Close plugin log"
                        onClick={() => setShowPluginLogs(false)}
                        className="text-tc-subtle hover:text-tc-text-2"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  {pluginLogs.length === 0 ? (
                    <div className="text-[9px] text-tc-subtle">No plugin events recorded yet.</div>
                  ) : (
                    <div className="max-h-40 space-y-1 overflow-auto">
                      {pluginLogs.map((l) => (
                        <div key={l.id} className="rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[9px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-tc-text-2">
                              {l.pluginName} · <span className="text-sky-700 dark:text-sky-300">{l.action}</span>
                            </span>
                            <span className={l.status === 'ok' ? 'text-emerald-700 dark:text-emerald-400' : l.status === 'blocked' ? 'text-amber-700 dark:text-amber-400' : 'text-rose-700 dark:text-rose-400'}>
                              {l.status} · {l.origin}
                            </span>
                          </div>
                          {l.detail && <div className="text-[8px] text-tc-muted">{l.detail}</div>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Scaffold Local Plugin (preserved) */}
              <div className="space-y-1.5 rounded border border-tc-border bg-tc-surface p-2">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-tc-muted">Scaffold Local Plugin</div>
                <div className="flex gap-1">
                  <input
                    value={newPluginName}
                    onChange={(e) => setNewPluginName(e.target.value)}
                    placeholder="my-plugin"
                    className="min-w-0 flex-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text-2 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleScaffoldPlugin()}
                    className="flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/15 px-2 py-1 text-[10px] text-emerald-700 dark:text-emerald-300"
                  >
                    <FolderPlus className="h-3 w-3" />
                    <span>Create</span>
                  </button>
                </div>
              </div>

              {/* Plugin Registry Cards */}
              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-tc-muted">
                  Plugins ({filteredPlugins.length}/{mergedPlugins.length})
                </div>
                {filteredPlugins.length === 0 ? (
                  <div className="rounded border border-dashed border-tc-border p-2.5 text-center text-[10px] text-tc-subtle">
                    {mergedPlugins.length === 0
                      ? 'No plugins discovered or imported yet. Run Deep Scan or click Import.'
                      : 'No plugins match the current filter.'}
                  </div>
                ) : (
                  filteredPlugins.map((p) => {
                    const isActiveDir = Boolean(p.path && activePluginDirs.includes(p.path));
                    const isExpanded = expandedPluginId === p.id;
                    const val = pluginValidationById[p.id];
                    const canActivate = p.trusted && p.enabled && p.compatStatus !== 'invalid';
                    const pLogs = pluginLogs.filter((l) => l.pluginId === p.id).slice(0, 6);
                    const unknownKeys = p.manifest?.unknownKeys ? Object.keys(p.manifest.unknownKeys) : [];
                    return (
                      <div key={p.id} className="space-y-1.5 rounded border border-tc-border bg-tc-surface p-2">
                        <div className="space-y-1.5">
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1 font-medium text-tc-text-2">
                              <span className="truncate text-[11px]">{p.name}</span>
                              {p.compatStatus === 'compatible' ? (
                                <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-700 dark:text-emerald-400" />
                              ) : p.compatStatus === 'invalid' ? (
                                <AlertTriangle className="h-3 w-3 shrink-0 text-rose-700 dark:text-rose-400" />
                              ) : (
                                <AlertTriangle className="h-3 w-3 shrink-0 text-amber-700 dark:text-amber-400" />
                              )}
                              <span
                                className={`rounded border px-1 py-0 text-[8px] uppercase ${
                                  p.lifecycleStatus === 'active'
                                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                    : p.lifecycleStatus === 'error'
                                    ? 'border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                    : p.lifecycleStatus === 'untrusted'
                                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                    : 'border-tc-border text-tc-muted'
                                }`}
                              >
                                {p.lifecycleStatus || (p.trusted ? (p.enabled ? 'enabled' : 'disabled') : 'untrusted')}
                              </span>
                              {p.compatStatus && (
                                <span className="rounded border border-tc-border px-1 py-0 text-[8px] text-tc-muted">
                                  {p.compatStatus}
                                </span>
                              )}
                            </div>
                            <div className="text-[9px] text-tc-subtle">
                              {p.scope}
                              {p.version ? ` · v${p.version}` : ''}
                              {p.author ? ` · ${p.author}` : ''}
                              {p.marketplace ? ` · mkt:${p.marketplace}` : ''}
                              {!p.installed ? ' · not installed' : ''}
                            </div>
                            <div className="text-[9px] text-tc-muted">
                              {p.skillCount} skills · {p.commandCount} cmds · {p.agentCount} agents · {p.hookCount} hooks · {p.mcpCount} mcp
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              aria-label={`${p.trusted ? 'Untrust' : 'Trust'} plugin ${p.name}`}
                              onClick={() => handleTogglePluginTrust(p)}
                              className={`rounded border px-1.5 py-0.5 text-[9px] ${
                                p.trusted ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-300' : 'border-amber-500/30 text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {p.trusted ? 'Trusted' : 'Trust'}
                            </button>
                            <button
                              type="button"
                              aria-label={`${p.enabled ? 'Disable' : 'Enable'} plugin ${p.name}`}
                              onClick={() => handleTogglePluginEnabled(p)}
                              className={`rounded border px-1.5 py-0.5 text-[9px] ${
                                p.enabled ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'border-tc-border text-tc-muted'
                              }`}
                            >
                              {p.enabled ? 'ON' : 'OFF'}
                            </button>
                            <button
                              type="button"
                              aria-label={`${p.active ? 'Deactivate' : 'Activate'} plugin ${p.name}`}
                              disabled={!p.active && !canActivate}
                              onClick={() => handleTogglePluginActive(p)}
                              className={`rounded border px-1.5 py-0.5 text-[9px] ${
                                p.active
                                  ? 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                  : canActivate
                                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                  : 'cursor-not-allowed border-tc-border text-tc-subtle'
                              }`}
                            >
                              {p.active ? 'Deactivate' : 'Activate'}
                            </button>
                            {p.path && (
                              <button
                                type="button"
                                onClick={() => onTogglePluginDir(p.path!)}
                                className={`rounded border px-1.5 py-0.5 text-[9px] ${
                                  isActiveDir ? 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300' : 'border-tc-border text-tc-muted'
                                }`}
                                title="Include via --plugin-dir in Claude CLI"
                              >
                                CLI
                              </button>
                            )}
                          </div>
                        </div>

                        {p.description && <div className="text-[10px] text-tc-muted">{p.description}</div>}

                        {p.conflictWarning && (
                          <div className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-1 text-[9px] text-amber-700 dark:text-amber-300">
                            {p.conflictWarning}
                          </div>
                        )}
                        {(p.executableWarnings || []).length > 0 && (
                          <div className="rounded border border-amber-500/20 bg-amber-500/5 px-1.5 py-1 text-[9px] text-amber-700 dark:text-amber-300">
                            <ShieldAlert className="mr-1 inline h-3 w-3" />
                            {p.executableWarnings!.join(' ')}
                          </div>
                        )}
                        {(p.validationErrors || []).length > 0 && (
                          <div className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-1 text-[9px] text-rose-700 dark:text-rose-300">
                            {p.validationErrors!.join(' ')}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          <button
                            type="button"
                            onClick={() => handleValidatePlugin(p)}
                            className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[9px] text-sky-700 dark:text-sky-300"
                          >
                            Validate
                          </button>
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            onClick={() => setExpandedPluginId(isExpanded ? null : p.id)}
                            className="rounded border border-tc-border bg-tc-elevated px-1.5 py-0.5 text-[9px] text-tc-text-2"
                          >
                            {isExpanded ? 'Hide Details' : 'Details'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportPlugin(p)}
                            className="flex items-center gap-0.5 rounded border border-tc-border bg-tc-elevated px-1.5 py-0.5 text-[9px] text-tc-text-2"
                          >
                            <Download className="h-2.5 w-2.5" />
                            <span>Export</span>
                          </button>
                          {p.imported && (
                            <button
                              type="button"
                              aria-label={`Remove imported plugin ${p.name}`}
                              onClick={() => handleRemoveImportedPlugin(p)}
                              className="flex items-center gap-0.5 rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[9px] text-rose-700 dark:text-rose-300"
                            >
                              <Trash2 className="h-2.5 w-2.5" />
                              <span>Remove</span>
                            </button>
                          )}
                        </div>

                        {val && (
                          <div className={`rounded border px-1.5 py-1 text-[9px] ${val.ok ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'}`}>
                            {val.messages.join(' · ')}
                          </div>
                        )}

                        {isExpanded && (
                          <div className="space-y-1.5 rounded border border-tc-border bg-tc-panel p-2 text-[9px] text-tc-text-2">
                            <div><span className="text-tc-subtle">Source:</span> {p.source || p.path || 'manual'} ({p.sourceType || 'manual'})</div>
                            <div><span className="text-tc-subtle">Stable ID:</span> <code className="text-tc-muted">{p.id}</code></div>
                            {(p.requestedPermissions || []).length > 0 && (
                              <div><span className="text-tc-subtle">Permissions:</span> {p.requestedPermissions!.join(', ')}</div>
                            )}
                            {(p.dependencies || []).length > 0 && (
                              <div>
                                <span className="text-tc-subtle">Dependencies:</span>{' '}
                                {p.dependencies!.map((d) => `${d} (${p.dependencyStatus?.[d] || 'unknown'})`).join(', ')}
                              </div>
                            )}
                            {(p.unsupportedFeatures || []).length > 0 && (
                              <div className="text-amber-700 dark:text-amber-300"><span className="text-tc-subtle">Unsupported:</span> {p.unsupportedFeatures!.join('; ')}</div>
                            )}
                            {unknownKeys.length > 0 && (
                              <div><span className="text-tc-subtle">Preserved unknown fields:</span> {unknownKeys.join(', ')}</div>
                            )}
                            {p.registeredComponentIds && p.active && (
                              <div className="rounded border border-emerald-500/20 bg-emerald-500/5 px-1.5 py-1 text-emerald-700 dark:text-emerald-300">
                                Registered in shared runtime: {p.registeredComponentIds.skills.length} skills,{' '}
                                {p.registeredComponentIds.commands.length} cmds, {p.registeredComponentIds.agents.length} agents,{' '}
                                {p.registeredComponentIds.hooks.length} hooks (untrusted), {p.registeredComponentIds.mcpServers.length} MCP (untrusted)
                              </div>
                            )}
                            {pLogs.length > 0 && (
                              <div className="space-y-0.5">
                                <div className="text-tc-subtle">Recent plugin events:</div>
                                {pLogs.map((l) => (
                                  <div key={l.id} className="text-[8px] text-tc-muted">
                                    [{l.origin}] {l.action} ({l.status}){l.detail ? ` — ${l.detail}` : ''}
                                  </div>
                                ))}
                              </div>
                            )}
                            {p.manifest?.raw && (
                              <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded bg-tc-canvas p-1.5 font-mono text-[8px] text-tc-muted">
                                {JSON.stringify(p.manifest.raw, null, 2)}
                              </pre>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {/* Existing CLI Plugin Manager (preserved) */}
              <div className="space-y-1.5 rounded border border-tc-border bg-tc-surface p-2">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-tc-muted">Claude CLI Plugin Actions</div>
                <div className="flex gap-1">
                  <input
                    value={pluginTarget}
                    onChange={(e) => setPluginTarget(e.target.value)}
                    placeholder="plugin@marketplace or path"
                    className="min-w-0 flex-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10px] text-tc-text-2 outline-none"
                  />
                  <select
                    value={pluginScope}
                    onChange={(e) => setPluginScope(e.target.value as 'project' | 'user' | 'local')}
                    className="rounded border border-tc-border bg-tc-surface px-1 text-[10px] text-tc-text-2"
                  >
                    <option value="project">project</option>
                    <option value="user">user</option>
                    <option value="local">local</option>
                  </select>
                </div>
                <div className="grid grid-cols-3 gap-1 text-[9px]">
                  <button type="button" onClick={() => void runPluginCmd('list')} className="rounded border border-tc-border bg-tc-elevated py-1 hover:border-tc-border-strong">List</button>
                  <button type="button" onClick={() => void runPluginCmd('install', { target: pluginTarget })} className="rounded border border-emerald-500/30 bg-emerald-500/10 py-1 text-emerald-700 dark:text-emerald-300">Install</button>
                  <button type="button" onClick={() => void runPluginCmd('validate', { target: pluginTarget })} className="rounded border border-sky-500/30 bg-sky-500/10 py-1 text-sky-700 dark:text-sky-300">Validate</button>
                  <button type="button" onClick={() => void runPluginCmd('enable', { target: pluginTarget })} className="rounded border border-tc-border bg-tc-elevated py-1">Enable</button>
                  <button type="button" onClick={() => void runPluginCmd('disable', { target: pluginTarget })} className="rounded border border-tc-border bg-tc-elevated py-1">Disable</button>
                  <button type="button" onClick={() => void runPluginCmd('update', { target: pluginTarget })} className="rounded border border-tc-border bg-tc-elevated py-1">Update</button>
                </div>
                <div className="flex gap-1 pt-1">
                  <input
                    value={marketplaceTarget}
                    onChange={(e) => setMarketplaceTarget(e.target.value)}
                    placeholder="marketplace repo/name"
                    className="min-w-0 flex-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10px] text-tc-text-2 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void runPluginCmd('marketplace', { subAction: 'add', target: marketplaceTarget })}
                    className="rounded border border-tc-border bg-tc-elevated px-2 py-1 text-[9px] text-tc-text-2"
                  >
                    + Mkt
                  </button>
                </div>
                {pluginOutput && (
                  <pre className="max-h-24 overflow-auto whitespace-pre-wrap rounded bg-tc-panel p-1.5 font-mono text-[9px] text-tc-muted">
                    {pluginOutput}
                  </pre>
                )}
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
};
