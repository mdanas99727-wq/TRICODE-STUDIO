import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Lock,
  LogOut,
  Menu,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { StudioSidebar, STUDIO_NAV_ITEMS } from './components/shell/StudioSidebar';
import {
  AiRouterConfig,
  AppMode,
  AutoCliRunLog,
  AutoCliTabBadge,
  BridgeConfig,
  ChatThread,
  ComparisonRun,
  GeminiKeyPoolConfig,
  McpServerDef,
  PromptTemplate,
  ProviderConfig,
  ProviderId,
  ProviderStatus,
  RouterProviderId,
  TerminalSession,
  WorkspaceProject,
} from './shared/types';
import {
  DEFAULT_BRIDGE_CONFIG,
  DEFAULT_PROVIDERS,
  DEFAULT_WORKSPACE,
  SEEDED_PROMPTS,
} from './lib/defaults';
import {
  auth,
  collection,
  db,
  doc,
  getDocs,
  handleFirestoreError,
  limit,
  onAuthStateChanged,
  OperationType,
  query,
  reloadCurrentUser,
  sendPasswordResetForAccount,
  sendVerificationToCurrentUser,
  setDoc,
  signInWithGoogle,
  signInWithPassword,
  signOutUser,
  testConnection,
  User,
  where,
} from './lib/firebase';
import {
  DEFAULT_USER_PERMISSIONS,
  LORD_EMAIL,
  canAccessFeature,
  evaluateAccountAccessState,
  formatAccountAuthError,
  getAppUserRecord,
  getFirstAllowedMode,
  getLordLockRecord,
  isLinkAccountRoute,
  isModeAllowed,
  normalizeEmail,
  subscribeAppUserRecord,
  type AccountAccessState,
  type UserPermissions,
} from './lib/accountControl';
import {
  CredentialPersistenceMode,
  decryptLegacyDeviceBlobForMigration,
  decryptLocalPassphraseBundle,
  encryptLocalPassphraseBundle,
  isLegacyDeviceEncryptedBlob,
  isPassphraseLocalEnvelope,
  MIN_VAULT_PASSPHRASE_LENGTH,
  sanitizeBridgeConfigForStorage,
  sanitizeMcpServerForStorage,
  StoredLocalSecretEnvelope,
} from './lib/crypto';
import { dispatchProviderRequest } from './lib/llmClient';
import { AuthGate } from './components/AuthGate';
import { LinkAccountMigrationView } from './components/LinkAccountMigrationView';
import { ClaudeCodeTerminal } from './components/ClaudeCodeTerminal';
import { AutomaticCliView } from './components/AutomaticCliView';
import { AnimeStudioView } from './components/AnimeStudioView';
import { ProjectsWorkspaceView } from './components/ProjectsWorkspaceView';
import type { ChatThreadsUpdater } from './components/MultiAIChat';
import { ModelSwitcher } from './components/ModelSwitcher';
import { ToastHost, ToastItem } from './components/ToastHost';
import { ErrorBoundary } from './components/ErrorBoundary';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { redactSecrets, safeParseJson, safeStorageGet, safeStorageSet } from './lib/security';
import { installGlobalErrorHooks, recordDiagnostic } from './lib/diagnostics';
import { mergeIncomingChats, sanitizeChatForFirestore } from './lib/chatState';
import { bridgeVerifyHealth } from './lib/bridgeClient';
import {
  buildMigrationSummary,
  CloudBackupRecord,
  CloudDeviceRecord,
  CloudKeyPoolMetaRecord,
  CloudSyncState,
  createCloudBackup,
  DEFAULT_SYNC_CATEGORIES,
  deleteAllUserCloudData,
  encryptAndSyncVaultSecrets,
  fetchAndDecryptVaultSecrets,
  fetchCloudRecordCounts,
  fetchVaultStatus,
  flushOfflineQueue,
  getCurrentDeviceIdentity,
  listCloudBackups,
  loadOfflineQueue,
  mergeAiRoutersUnion,
  mergeExtensionsFromCloud,
  mergeGeminiPoolsUnion,
  mergeMemoriesUnion,
  mergePromptsUnion,
  MigrationSummary,
  pushExtensionsToCloud,
  pushKeyPoolMetadata,
  pushMemoriesToCloud,
  pushPromptsToCloud,
  pushProviderSettings,
  pushTaskHistoryToCloud,
  pushWorkspacesToCloud,
  recordSyncCategoryState,
  registerOrTouchDevice,
  revokeDeviceRecord,
  sanitizeWorkspaceForCloudSync,
  startAccountLiveSync,
  SyncCategoryKey,
  SyncCategoryToggles,
  SyncConflictRecord,
  VaultStatusInfo,
} from './lib/sync';
import { loadExtensionState, saveExtensionState } from './lib/extensions/extensionStore';
import { loadMemoryStore, saveMemoryStore } from './lib/extensions/memoryStore';
import {
  getUnifiedRuntimeSnapshot,
  setActiveAnimeProjectInRuntime,
  setActiveUniversalProjectInRuntime,
  subscribeUnifiedRuntime,
  syncAnimeProjectsInRuntime,
  syncCustomDomainPacksInRuntime,
  syncUniversalProjectsInRuntime,
  type UnifiedRuntimeSnapshot,
} from './lib/extensions/unifiedRuntime';
import { loadActiveAnimeProjectId, loadAnimeProjects } from './lib/anime/animeStore';
import {
  loadActiveUniversalProjectId,
  loadCustomDomainPacks,
  loadUniversalProjects,
} from './lib/projects/projectStore';
import { mergeUniversalProjects } from './lib/projects/projectEngine';

const MultiAIChat = React.lazy(() =>
  import('./components/MultiAIChat').then((m) => ({ default: m.MultiAIChat }))
);
const CompareArena = React.lazy(() =>
  import('./components/CompareArena').then((m) => ({ default: m.CompareArena }))
);
const PromptLibrary = React.lazy(() =>
  import('./components/PromptLibrary').then((m) => ({ default: m.PromptLibrary }))
);
const SettingsView = React.lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const LocalFolderModal = React.lazy(() =>
  import('./components/LocalFolderModal').then((m) => ({ default: m.LocalFolderModal }))
);
const CommandPalette = React.lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);

function TabLoadingFallback({ label }: { label: string }) {
  return (
    <div
      className="flex h-full items-center justify-center bg-tc-canvas p-6"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center gap-3">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-tc-border-strong border-t-tc-accent" />
        <span className="font-mono text-xs text-tc-muted">Loading {label}…</span>
      </div>
    </div>
  );
}
import { BrandMark } from './components/ui/BrandMark';
import { ThemeToggle } from './components/ui/ThemeToggle';
import { useTheme } from './lib/theme';
import {
  DEFAULT_GEMINI_POOL,
  formatCooldownRemaining,
  getAvailableAlternateGeminiModels,
  getEarliestModelCooldown,
  getPoolSummary,
  migrateLegacyGeminiKey,
} from './lib/geminiKeyPool';
import {
  clearGlobalGeminiPoolCredentials,
  setGlobalGeminiPool,
  subscribeGeminiFailover,
  subscribeGeminiPool,
} from './lib/geminiPoolStore';
import {
  createDefaultAiRouter,
  extractGeminiPoolFromRouter,
  getRouterStatusSummary,
  migrateGeminiPoolToRouter,
  normalizeRouterPriorities,
  resetAllRouterCooldowns,
} from './lib/aiRouter';
import {
  clearGlobalAiRouterCredentials,
  setCachedProviderFreeCatalog,
  setGlobalAiRouter,
  subscribeAiRouter,
  subscribeRouterFailover,
} from './lib/aiRouterStore';
import {
  autoHealRouterEntries,
  FREE_CATALOG_TTL_MS,
  syncProviderFreeCatalog,
} from './lib/freeCatalogEngine';
import { PortalPopover } from './components/PortalPopover';
import { sanitizeStaleAutoCliRuns } from './lib/autoCliEngine';

const LS_KEYS = {
  workspaces: 'tricode_workspaces_v1',
  chats: 'tricode_chats_v1',
  runs: 'tricode_runs_v1',
  prompts: 'tricode_prompts_v1',
  sessions: 'tricode_sessions_v1',
  providersMeta: 'tricode_providers_meta_v1',
  activeSelection: 'tricode_active_selection_v1',
  encryptedKeys: 'tricode_encrypted_byok_v1',
  mcp: 'tricode_mcp_v1',
  bridge: 'tricode_bridge_v1',
  autoCliRuns: 'tricode_auto_cli_runs_v1',
};

function makeEmptySession(workspaceId: string, label = 'Main Session', provider: ProviderId = 'gemini', model = 'gemini-helium'): TerminalSession {
  return {
    id: `sess_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    workspaceId,
    label,
    provider,
    model,
    goal: '',
    entries: [],
    todos: [],
    planMarkdown: '',
    checkpoints: [],
    allowRules: ['Bash(ls *)', 'Bash(cat *)', 'Bash(node *)'],
    askRules: [],
    denyRules: ['Read(secrets/**)'],
    permissionMode: 'default',
    engine: 'tricode',
    totalInputTokens: 0,
    totalOutputTokens: 0,
    updatedAt: Date.now(),
  };
}

function makeStarterChat(): ChatThread {
  return {
    id: 'chat_starter_1',
    title: 'Quick Scratchpad',
    provider: 'gemini',
    model: 'gemini-helium',
    systemPrompt: 'You are a concise senior software engineer. Provide working, idiomatic code with minimal fluff.',
    messages: [],
    updatedAt: Date.now(),
  };
}

function loadJson<T>(key: string, fallback: T): T {
  return safeStorageGet<T>(key, fallback);
}

function StudioApp() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [localAccess, setLocalAccess] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('autostart') === '1';
  });
  const [isLinkRoute, setIsLinkRoute] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return isLinkAccountRoute(window.location);
  });
  const [authError, setAuthError] = useState<string | null>(null);
  const [accountAccessState, setAccountAccessState] = useState<AccountAccessState | null>(null);
  const [accountPermissions, setAccountPermissions] = useState<UserPermissions>({ ...DEFAULT_USER_PERMISSIONS });
  const accountAccessStateRef = useRef<AccountAccessState | null>(null);
  accountAccessStateRef.current = accountAccessState;
  const accountPermissionsRef = useRef<UserPermissions>({ ...DEFAULT_USER_PERMISSIONS });
  accountPermissionsRef.current = accountPermissions;
  const userRecordUnsubRef = useRef<(() => void) | null>(null);
  const [verifyEmailBusy, setVerifyEmailBusy] = useState(false);
  const [geminiReady, setGeminiReady] = useState(false);

  useEffect(() => {
    const syncRoute = () => setIsLinkRoute(isLinkAccountRoute(window.location));
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
    };
  }, []);

  const [mode, setMode] = useState<AppMode>('projects');
  const [highlightProvider, setHighlightProvider] = useState<ProviderId | undefined>(undefined);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('tricode_sidebar_collapsed_v1') === '1';
    } catch {
      return false;
    }
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const { theme, setTheme, toggleTheme } = useTheme();

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('tricode_sidebar_collapsed_v1', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  // One-time cleanup of obsolete native Codex client preferences (Phase 27 removal).
  // Intentionally leaves all unrelated workspaces, chats, sessions, and provider data intact.
  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem('tricode_codex_prefs_v1');
      }
    } catch {
      // ignore storage access errors
    }
  }, []);

  const [providers, setProviders] = useState<ProviderConfig[]>(() => {
    const savedMeta = loadJson<Partial<ProviderConfig>[]>(LS_KEYS.providersMeta, []);
    const staleModels = new Set(['claude-sonnet-4-20250514', 'claude-opus-4-20250514', 'claude-3-5-haiku-20241022', 'gpt-4.1-mini']);
    return DEFAULT_PROVIDERS.map((def) => {
      const m = savedMeta.find((x) => x.id === def.id);
      if (!m) return def;
      const merged: ProviderConfig = { ...def, ...m, apiKey: '' };
      if (merged.id === 'freellmapi' && merged.baseUrl === 'http://localhost:3001') {
        merged.baseUrl = 'http://127.0.0.1:31415';
      }
      if (!merged.modelsSynced && staleModels.has(merged.defaultModel)) {
        merged.defaultModel = def.defaultModel;
        merged.models = def.models;
      }
      if ((merged.id === 'freellmapi' || merged.id === 'ollama') && !m.transport) {
        merged.transport = 'bridge';
      }
      return merged;
    });
  });
  const [statuses, setStatuses] = useState<Record<string, ProviderStatus>>({});
  const [geminiPool, setGeminiPool] = useState<GeminiKeyPoolConfig>(DEFAULT_GEMINI_POOL);
  const [aiRouter, setAiRouter] = useState<AiRouterConfig>(() => createDefaultAiRouter());
  const [poolExhaustedBanner, setPoolExhaustedBanner] = useState<{
    message: string;
    modelId?: string;
    isOverload?: boolean;
    source?: 'gemini' | 'router';
    filterProviderId?: RouterProviderId;
    earliestResetMs?: number;
  } | null>(null);
  const [bannerSwitchOpen, setBannerSwitchOpen] = useState(false);
  const bannerSwitchRef = useRef<HTMLButtonElement | null>(null);
  const [brainOverride, setBrainOverride] = useState<{
    provider: ProviderId;
    model: string;
    nonce: number;
  } | null>(null);
  const [pipelineLaunch, setPipelineLaunch] = useState<{
    templateId: string;
    nonce: number;
  } | null>(null);
  const [unifiedSnap, setUnifiedSnap] = useState<UnifiedRuntimeSnapshot>(() => getUnifiedRuntimeSnapshot());
  useEffect(() => {
    const initialProjects = loadAnimeProjects();
    if (initialProjects.length > 0) {
      syncAnimeProjectsInRuntime(initialProjects);
      const activeId = loadActiveAnimeProjectId();
      if (activeId) {
        setActiveAnimeProjectInRuntime(activeId);
      }
    }
    const initialUniversal = loadUniversalProjects();
    if (initialUniversal.length > 0) {
      syncUniversalProjectsInRuntime(initialUniversal);
      const activeUnivId = loadActiveUniversalProjectId();
      if (activeUnivId) {
        setActiveUniversalProjectInRuntime(activeUnivId);
      }
    }
    const initialCustomPacks = loadCustomDomainPacks();
    if (initialCustomPacks.length > 0) {
      syncCustomDomainPacksInRuntime(initialCustomPacks);
    }
    return subscribeUnifiedRuntime((next) => setUnifiedSnap(next));
  }, []);
  const [bannerNowMs, setBannerNowMs] = useState(() => Date.now());
  const [syncKeysOptIn, setSyncKeysOptIn] = useState(false);
  const [syncState, setSyncState] = useState<CloudSyncState>('signed_out');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(true);
  const [syncCategories, setSyncCategories] = useState<SyncCategoryToggles>(() => ({
    ...DEFAULT_SYNC_CATEGORIES,
  }));
  const [vaultStatus, setVaultStatus] = useState<VaultStatusInfo | null>(null);
  // Kept strictly in React memory for the current session — never written to localStorage
  const [vaultPassphrase, setVaultPassphrase] = useState<string>('');
  const vaultPassphraseRef = useRef<string>('');
  vaultPassphraseRef.current = vaultPassphrase;
  const [credentialPersistenceMode, setCredentialPersistenceMode] =
    useState<CredentialPersistenceMode>('session_only');
  const [legacyLocalVaultDetected, setLegacyLocalVaultDetected] = useState(false);
  const [legacyMigrationPendingConfirm, setLegacyMigrationPendingConfirm] = useState(false);
  const [localPassphraseNeedsUnlock, setLocalPassphraseNeedsUnlock] = useState(false);
  const [localVaultError, setLocalVaultError] = useState<string | null>(null);
  const wasSignedInRef = useRef<boolean>(false);
  const [needsPassphraseUnlock, setNeedsPassphraseUnlock] = useState(false);
  const [devices, setDevices] = useState<CloudDeviceRecord[]>([]);
  const currentDevice = useMemo(() => getCurrentDeviceIdentity(), []);
  const [keyPoolMeta, setKeyPoolMeta] = useState<CloudKeyPoolMetaRecord[]>([]);
  const [syncConflicts, setSyncConflicts] = useState<SyncConflictRecord[]>([]);
  const [backups, setBackups] = useState<CloudBackupRecord[]>([]);
  const [migrationSummary, setMigrationSummary] = useState<MigrationSummary | null>(null);
  const [offlineQueueCount, setOfflineQueueCount] = useState<number>(() => loadOfflineQueue().length);
  const liveSyncUnsubRef = useRef<(() => void) | null>(null);
  const syncRevisionRef = useRef<number>(1);
  const [bridge, setBridge] = useState<BridgeConfig>(() => ({
    ...DEFAULT_BRIDGE_CONFIG,
    ...loadJson<Partial<BridgeConfig>>(LS_KEYS.bridge, {}),
    token: '',
    connected: false,
  }));
  const [mcpServers, setMcpServers] = useState<McpServerDef[]>(() =>
    loadJson<McpServerDef[]>(LS_KEYS.mcp, []).map((srv) =>
      sanitizeMcpServerForStorage(srv as unknown as Record<string, unknown>) as unknown as McpServerDef
    )
  );

  const [workspaces, setWorkspaces] = useState<WorkspaceProject[]>(() =>
    loadJson<WorkspaceProject[]>(LS_KEYS.workspaces, [DEFAULT_WORKSPACE])
  );
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(
    () => loadJson<WorkspaceProject[]>(LS_KEYS.workspaces, [DEFAULT_WORKSPACE])[0]?.id || DEFAULT_WORKSPACE.id
  );
  const [sessions, setSessions] = useState<TerminalSession[]>(() => {
    const saved = loadJson<TerminalSession[]>(LS_KEYS.sessions, []);
    return saved.length > 0 ? saved : [makeEmptySession(DEFAULT_WORKSPACE.id)];
  });
  const [activeSessionId, setActiveSessionId] = useState<string>(
    () => loadJson<TerminalSession[]>(LS_KEYS.sessions, [])[0]?.id || ''
  );

  const [chats, setChats] = useState<ChatThread[]>(() => {
    const saved = loadJson<ChatThread[]>(LS_KEYS.chats, []);
    return saved.length > 0 ? saved : [makeStarterChat()];
  });
  const [activeChatId, setActiveChatId] = useState<string>(
    () => loadJson<ChatThread[]>(LS_KEYS.chats, [])[0]?.id || 'chat_starter_1'
  );
  const [runs, setRuns] = useState<ComparisonRun[]>(() =>
    loadJson<ComparisonRun[]>(LS_KEYS.runs, [])
  );
  const [prompts, setPrompts] = useState<PromptTemplate[]>(() =>
    loadJson<PromptTemplate[]>(LS_KEYS.prompts, SEEDED_PROMPTS)
  );
  const [autoCliRuns, setAutoCliRuns] = useState<AutoCliRunLog[]>(() =>
    sanitizeStaleAutoCliRuns(loadJson<AutoCliRunLog[]>(LS_KEYS.autoCliRuns, []))
  );
  const [autoCliBadge, setAutoCliBadge] = useState<AutoCliTabBadge>({
    status: 'idle',
    cycle: 0,
    maxCycles: 5,
    waitingApproval: false,
    unseenDone: false,
  });
  const [autoCliSessions, setAutoCliSessions] = useState<Record<string, TerminalSession>>({});
  const streamingChatThreadIdRef = useRef<string | null>(null);
  const activeChatIdRef = useRef<string>(activeChatId);
  activeChatIdRef.current = activeChatId;

  const [activeProviderId, setActiveProviderId] = useState<ProviderId>(() => {
    const saved = loadJson<{ provider?: ProviderId; model?: string }>(LS_KEYS.activeSelection, {});
    return saved.provider || 'gemini';
  });
  const [activeModel, setActiveModel] = useState<string>(() => {
    const saved = loadJson<{ provider?: ProviderId; model?: string }>(LS_KEYS.activeSelection, {});
    return saved.model || 'gemini-helium';
  });
  const [syncingProviderId, setSyncingProviderId] = useState<ProviderId | null>(null);
  const autoSyncedBridgeRef = useRef(false);
  const autoReconnectBridgeRef = useRef(false);
  const modelSyncInFlightRef = useRef<Set<ProviderId>>(new Set());
  const modelSyncLastAtRef = useRef<Record<string, number>>({});
  const [pendingTerminalSnippet, setPendingTerminalSnippet] = useState<string | null>(null);
  const [prefillChatPrompt, setPrefillChatPrompt] = useState<string | null>(null);
  const [prefillArenaPrompt, setPrefillArenaPrompt] = useState<string | null>(null);
  const [localFolderModal, setLocalFolderModal] = useState<{
    open: boolean;
    mode: 'workspace' | 'add-dir';
  }>({ open: false, mode: 'workspace' });
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
        return;
      }
      if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const el = e.target as HTMLElement | null;
        const tag = el?.tagName?.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || el?.isContentEditable) {
          return;
        }
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const toast = useCallback((message: string, kind: ToastItem['kind'] = 'info') => {
    const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, message, kind }]);
    setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== id)), 4200);
  }, []);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0],
    [workspaces, activeWorkspaceId]
  );

  const workspaceSessions = useMemo(
    () => sessions.filter((s) => s.workspaceId === activeWorkspace.id),
    [sessions, activeWorkspace.id]
  );

  const activeSession = useMemo(() => {
    const found = sessions.find((s) => s.id === activeSessionId);
    if (found && found.workspaceId === activeWorkspace.id) return found;
    if (workspaceSessions.length > 0) return workspaceSessions[0];
    return makeEmptySession(activeWorkspace.id, 'Main Session', activeProviderId, activeModel);
  }, [sessions, activeSessionId, activeWorkspace.id, workspaceSessions, activeProviderId, activeModel]);

  const activeAutoCliSession = useMemo(() => {
    const existing = autoCliSessions[activeWorkspace.id];
    if (existing) return existing;
    return {
      ...makeEmptySession(activeWorkspace.id, 'Automatic CLI', activeProviderId, activeModel),
      id: `sess_autocli_${activeWorkspace.id}`,
    };
  }, [autoCliSessions, activeWorkspace.id, activeProviderId, activeModel]);

  const handleUpdateAutoCliSession = useCallback((next: TerminalSession) => {
    setAutoCliSessions((prev) => ({ ...prev, [next.workspaceId]: next }));
  }, []);

  // Install global error & unhandledrejection hooks (ignores ResizeObserver noise, redacts secrets)
  useEffect(() => installGlobalErrorHooks(), []);

  // Initial server health check + Firebase connection test (Gemini NEVER uses owner env key)
  useEffect(() => {
    testConnection();
    fetch('/api/health').catch(() => {});
  }, []);

  // Shared secret-bundle hydrator used by passphrase unlock and non-destructive legacy migration
  const applyHydratedSecretBundle = useCallback((data: Record<string, unknown>) => {
    const legacyGem = typeof data.gemini === 'string' ? data.gemini : undefined;
    const storedPool =
      data.geminiPool && typeof data.geminiPool === 'object'
        ? (data.geminiPool as GeminiKeyPoolConfig)
        : null;
    const storedRouter =
      data.aiRouter && typeof data.aiRouter === 'object'
        ? (data.aiRouter as AiRouterConfig)
        : null;
    const migratedPool = migrateLegacyGeminiKey(legacyGem, storedPool);
    const rawMigratedRouter = migrateGeminiPoolToRouter(migratedPool, storedRouter, legacyGem);
    const normalizedRouter: AiRouterConfig = {
      ...rawMigratedRouter,
      entries: normalizeRouterPriorities(rawMigratedRouter.entries),
    };
    const healed = autoHealRouterEntries(normalizedRouter);
    const migratedRouter = healed.config;
    const syncedPool = extractGeminiPoolFromRouter(migratedRouter);
    aiRouterRef.current = migratedRouter;
    geminiPoolRef.current = syncedPool;
    setAiRouter(migratedRouter);
    setGeminiPool(syncedPool);
    setGlobalAiRouter(migratedRouter, true, false);
    setGlobalGeminiPool(syncedPool, true);

    const activeKey =
      migratedPool.keys.find((k) => k.id === migratedPool.activeKeyId && k.enabled)?.apiKey ||
      migratedPool.keys.find((k) => k.enabled)?.apiKey ||
      legacyGem ||
      '';

    setProviders((prev) =>
      prev.map((p) => {
        if (p.id === 'gemini') return { ...p, apiKey: activeKey };
        const val = data[p.id];
        return typeof val === 'string' && val ? { ...p, apiKey: val } : p;
      })
    );
  }, []);

  // Load local encrypted BYOK bundle on mount (NEVER uses weak salt encryption for new writes).
  // - Passphrase v2 bundle: waits for user passphrase unlock (never bypassed).
  // - Pre-Phase-29.2 legacy blob: read-only migration into session memory; preserves ciphertext intact.
  useEffect(() => {
    const raw = localStorage.getItem(LS_KEYS.encryptedKeys);
    if (!raw) {
      setCredentialPersistenceMode('session_only');
      return;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (isPassphraseLocalEnvelope(parsed)) {
        setCredentialPersistenceMode('passphrase_encrypted');
        setLocalPassphraseNeedsUnlock(true);
        setLegacyLocalVaultDetected(false);
        return;
      }
      if (isLegacyDeviceEncryptedBlob(parsed)) {
        setLegacyLocalVaultDetected(true);
        setCredentialPersistenceMode('session_only');
      }
      if (localStorage.getItem('tricode_encrypted_keys_legacy_backup_v1')) {
        setLegacyMigrationPendingConfirm(true);
      }
    } catch {
      // Preserve raw storage untouched on corrupt JSON
    }
  }, []);

  const handleLoadLegacyLocalVault = useCallback(async () => {
    const raw =
      localStorage.getItem(LS_KEYS.encryptedKeys) ||
      localStorage.getItem('tricode_encrypted_keys_legacy_backup_v1');
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!isLegacyDeviceEncryptedBlob(parsed)) return;
      const plain = await decryptLegacyDeviceBlobForMigration(parsed.ciphertext, parsed.iv);
      if (!plain) {
        toast('Could not decrypt legacy browser-local vault blob (missing or mismatched legacy salt).', 'error');
        return;
      }
      const data = JSON.parse(plain) as Record<string, unknown>;
      applyHydratedSecretBundle(data);
      toast('Legacy keys loaded into session memory only. Set a 12+ character Vault Passphrase or Server Vault to re-encrypt securely.', 'info');
    } catch {
      toast('Legacy vault data could not be parsed; preserved untouched.', 'error');
    }
  }, [applyHydratedSecretBundle, toast]);

  const handleConfirmLegacyMigration = useCallback(() => {
    try {
      localStorage.removeItem('tricode_encrypted_keys_legacy_backup_v1');
    } catch {
      // Ignore storage errors
    }
    setLegacyMigrationPendingConfirm(false);
    setLegacyLocalVaultDetected(false);
    toast('Legacy vault backup removed after confirmed migration.', 'success');
  }, [toast]);

  // Keep global pool store synced into React state + show subtle failover toasts & exhausted banner
  useEffect(() => {
    const unsubPool = subscribeGeminiPool((next) => {
      if (next === geminiPoolRef.current) return;
      geminiPoolRef.current = next;
      setGeminiPool(next);
      const summary = getPoolSummary(next);
      const activeKey =
        next.keys.find((k) => k.id === summary.activeKeyId)?.apiKey ||
        next.keys.find((k) => k.enabled)?.apiKey ||
        '';
      setProviders((prev) => {
        const cur = prev.find((p) => p.id === 'gemini')?.apiKey || '';
        if (cur === activeKey) return prev;
        return prev.map((p) => (p.id === 'gemini' ? { ...p, apiKey: activeKey } : p));
      });
      persistProvidersRef.current?.(providersRef.current, syncKeysOptInRef.current, next, aiRouterRef.current);
    });
    const unsubFailover = subscribeGeminiFailover((ev) => {
      if (ev.exhaustedAll) {
        setPoolExhaustedBanner({
          message: ev.reason,
          modelId: ev.modelId,
          isOverload: ev.isOverload,
          source: 'gemini',
        });
        toast(ev.reason, 'error');
      } else {
        toast(ev.reason, 'info');
      }
    });
    const unsubRouter = subscribeAiRouter((nextRt) => {
      if (nextRt === aiRouterRef.current) return;
      aiRouterRef.current = nextRt;
      setAiRouter(nextRt);
      const synced = extractGeminiPoolFromRouter(nextRt);
      geminiPoolRef.current = synced;
      setGeminiPool(synced);
      const summary = getPoolSummary(synced);
      const activeKey =
        synced.keys.find((k) => k.id === summary.activeKeyId)?.apiKey ||
        synced.keys.find((k) => k.enabled)?.apiKey ||
        '';
      const curGeminiKey = providersRef.current.find((p) => p.id === 'gemini')?.apiKey || '';
      const nextProviders =
        curGeminiKey === activeKey
          ? providersRef.current
          : providersRef.current.map((p) => (p.id === 'gemini' ? { ...p, apiKey: activeKey } : p));
      if (nextProviders !== providersRef.current) {
        providersRef.current = nextProviders;
        setProviders(nextProviders);
      }
      persistProvidersRef.current?.(nextProviders, syncKeysOptInRef.current, synced, nextRt);
    });
    const unsubRouterFailover = subscribeRouterFailover((ev) => {
      if (ev.exhaustedAll) {
        const filterPid = ev.fromProviderId !== 'router' && ev.fromProviderId !== 'freellmapi' && ev.fromProviderId !== 'ollama'
          ? ev.fromProviderId
          : undefined;
        setPoolExhaustedBanner({
          message: ev.reason,
          modelId: ev.modelId,
          isOverload: ev.isOverload,
          source: 'router',
          filterProviderId: filterPid,
          earliestResetMs: ev.earliestResetMs,
        });
        toast(ev.reason, 'error');
      } else {
        toast(ev.reason, 'info');
      }
    });
    return () => {
      unsubPool();
      unsubFailover();
      unsubRouter();
      unsubRouterFailover();
    };
  }, [toast]);

  // Background deduplicated free-catalog sync when stale (6h TTL) and tab is visible
  const catalogSyncStartedRef = useRef(false);
  useEffect(() => {
    if (catalogSyncStartedRef.current) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const entries = aiRouter.entries.filter((e) => e.enabled);
    if (entries.length === 0) return;

    const nowMs = Date.now();
    const providerIds = Array.from(new Set(entries.map((e) => e.providerId))).filter(
      (pid) => pid !== 'custom'
    );
    const staleProviders = providerIds.filter((pid) => {
      const cat = aiRouter.providerCatalogs?.[pid];
      return !cat || cat.source !== 'live' || nowMs - cat.fetchedAt >= FREE_CATALOG_TTL_MS;
    });
    if (staleProviders.length === 0) return;

    catalogSyncStartedRef.current = true;
    let cancelled = false;
    (async () => {
      for (const pid of staleProviders) {
        if (cancelled) return;
        const seed =
          aiRouterRef.current.entries.find((e) => e.providerId === pid && e.enabled && e.apiKey?.trim()) ||
          aiRouterRef.current.entries.find((e) => e.providerId === pid && e.enabled);
        const catalog = await syncProviderFreeCatalog(pid, seed, {
          existingCatalog: aiRouterRef.current.providerCatalogs?.[pid],
          healthCache: aiRouterRef.current.modelHealthCache,
        });
        if (cancelled) return;
        setCachedProviderFreeCatalog(catalog);
        if (catalog.source === 'live') {
          const cur = aiRouterRef.current;
          const next: AiRouterConfig = {
            ...cur,
            providerCatalogs: {
              ...(cur.providerCatalogs || {}),
              [pid]: catalog,
            },
          };
          aiRouterRef.current = next;
          setAiRouter(next);
          setGlobalAiRouter(next, false, false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [aiRouter.entries.length, aiRouter.providerCatalogs]);

  // Shared live cooldown selector for the top amber banner (always matches llmClient error card)
  const bannerTargetModel =
    poolExhaustedBanner?.modelId || (activeProviderId === 'gemini' ? activeModel : undefined);
  const bannerCooldownStatus = useMemo(() => {
    if (!poolExhaustedBanner) return null;
    if (poolExhaustedBanner.source === 'router') {
      const rtSummary = getRouterStatusSummary(aiRouter, {
        nowMs: bannerNowMs,
        filterProviderId: poolExhaustedBanner.filterProviderId,
        targetModelId: poolExhaustedBanner.modelId,
      });
      return {
        usable: rtSummary.readyCount,
        earliestResetMs: rtSummary.earliestResetMs ?? poolExhaustedBanner.earliestResetMs,
      };
    }
    return getEarliestModelCooldown(geminiPool, bannerTargetModel, bannerNowMs);
  }, [poolExhaustedBanner, geminiPool, aiRouter, bannerTargetModel, bannerNowMs]);

  // Auto-dismiss banner when the active/banner model becomes usable again
  useEffect(() => {
    if (poolExhaustedBanner && bannerCooldownStatus && bannerCooldownStatus.usable > 0) {
      setPoolExhaustedBanner(null);
      setBannerSwitchOpen(false);
    }
  }, [poolExhaustedBanner, bannerCooldownStatus]);

  // Tick exhausted banner countdown
  useEffect(() => {
    if (!poolExhaustedBanner || !bannerCooldownStatus?.earliestResetMs) return;
    const t = setInterval(() => setBannerNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [poolExhaustedBanner, bannerCooldownStatus?.earliestResetMs]);

  // Derive Gemini readiness strictly from the current user's own API key pool
  const hasOwnGeminiKey = useMemo(() => {
    if (geminiPool.keys.some((k) => k.enabled && k.apiKey.trim())) return true;
    return Boolean(providers.find((p) => p.id === 'gemini')?.apiKey?.trim());
  }, [geminiPool, providers]);
  useEffect(() => {
    setGeminiReady(hasOwnGeminiKey);
  }, [hasOwnGeminiKey]);

  // Apply decrypted cloud secrets payload via union-merge (never silently deletes keys)
  const applyDecryptedCloudSecrets = useCallback((decrypted: Record<string, unknown>) => {
    const cloudPool =
      decrypted.geminiPool && typeof decrypted.geminiPool === 'object'
        ? (decrypted.geminiPool as GeminiKeyPoolConfig)
        : null;
    const cloudRouter =
      decrypted.aiRouter && typeof decrypted.aiRouter === 'object'
        ? (decrypted.aiRouter as AiRouterConfig)
        : null;

    if (cloudRouter) {
      const mergedRt = mergeAiRoutersUnion(aiRouterRef.current, cloudRouter);
      const normalizedRt: AiRouterConfig = {
        ...mergedRt.merged,
        entries: normalizeRouterPriorities(mergedRt.merged.entries),
      };
      aiRouterRef.current = normalizedRt;
      setAiRouter(normalizedRt);
      setGlobalAiRouter(normalizedRt, true, false);
      if (mergedRt.conflicts.length > 0) {
        setSyncConflicts((prev) => [...mergedRt.conflicts, ...prev].slice(0, 40));
      }
      const syncedPool = extractGeminiPoolFromRouter(normalizedRt);
      geminiPoolRef.current = syncedPool;
      setGeminiPool(syncedPool);
      setGlobalGeminiPool(syncedPool, true);
      const activeGemKey =
        syncedPool.keys.find((k) => k.id === syncedPool.activeKeyId && k.enabled)?.apiKey ||
        syncedPool.keys.find((k) => k.enabled)?.apiKey ||
        '';
      setProviders((prev) =>
        prev.map((p) => {
          if (p.id === 'gemini' && activeGemKey) return { ...p, apiKey: activeGemKey };
          const val = decrypted[p.id];
          return typeof val === 'string' && val.trim() ? { ...p, apiKey: val } : p;
        })
      );
    } else if (cloudPool) {
      const mergedPool = mergeGeminiPoolsUnion(geminiPoolRef.current, cloudPool);
      geminiPoolRef.current = mergedPool.merged;
      setGeminiPool(mergedPool.merged);
      setGlobalGeminiPool(mergedPool.merged, true);
      if (mergedPool.conflicts.length > 0) {
        setSyncConflicts((prev) => [...mergedPool.conflicts, ...prev].slice(0, 40));
      }
    }
  }, []);

  // Scrub decrypted credentials from runtime JS memory on sign-out without deleting stored ciphertext or cloud data
  const scrubDecryptedRuntimeCredentials = useCallback(() => {
    if (encryptTimerRef.current) {
      window.clearTimeout(encryptTimerRef.current);
      encryptTimerRef.current = null;
    }
    setVaultPassphrase('');
    vaultPassphraseRef.current = '';
    const emptyPool: GeminiKeyPoolConfig = { ...DEFAULT_GEMINI_POOL, keys: [] };
    const emptyRouter = createDefaultAiRouter();
    geminiPoolRef.current = emptyPool;
    aiRouterRef.current = emptyRouter;
    setGeminiPool(emptyPool);
    setAiRouter(emptyRouter);
    clearGlobalAiRouterCredentials(false);
    clearGlobalGeminiPoolCredentials(false);
    setPoolExhaustedBanner(null);
    setProviders((prev) => prev.map((p) => ({ ...p, apiKey: '' })));
    setStatuses({});
    setLocalVaultError(null);
    // Reflect locked passphrase bundle if one exists on this device; otherwise session-only
    try {
      const raw = localStorage.getItem(LS_KEYS.encryptedKeys);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      if (isPassphraseLocalEnvelope(parsed)) {
        setLocalPassphraseNeedsUnlock(true);
        setCredentialPersistenceMode('passphrase_encrypted');
      } else {
        setCredentialPersistenceMode('session_only');
      }
    } catch {
      setCredentialPersistenceMode('session_only');
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    scrubDecryptedRuntimeCredentials();
    await signOutUser();
  }, [scrubDecryptedRuntimeCredentials]);

  // Auth listener, device registry, initial vault check & real-time Firestore sync
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (u) => {
      // Tear down previous listeners cleanly (never deletes cloud data!)
      if (liveSyncUnsubRef.current) {
        liveSyncUnsubRef.current();
        liveSyncUnsubRef.current = null;
      }
      if (userRecordUnsubRef.current) {
        userRecordUnsubRef.current();
        userRecordUnsubRef.current = null;
      }

      setUser(u);
      setAuthReady(true);
      if (!u) {
        accountAccessStateRef.current = null;
        accountPermissionsRef.current = { ...DEFAULT_USER_PERMISSIONS };
        setAccountAccessState(null);
        setAccountPermissions({ ...DEFAULT_USER_PERMISSIONS });
        setSyncState('signed_out');
        setSyncError(null);
        setDevices([]);
        setBackups([]);
        setNeedsPassphraseUnlock(false);
        setMigrationSummary(null);
        setVaultPassphrase('');
        vaultPassphraseRef.current = '';
        if (wasSignedInRef.current) {
          wasSignedInRef.current = false;
          scrubDecryptedRuntimeCredentials();
        }
        return;
      }
      wasSignedInRef.current = true;

      // Fail-closed LORD / USER allowlist & status gate BEFORE touching cloud data or Vault
      let resolvedAccessState: AccountAccessState = 'pending_approval';
      let resolvedPermissions: UserPermissions = { ...DEFAULT_USER_PERMISSIONS };
      try {
        const isLordEmail = normalizeEmail(u.email || '') === LORD_EMAIL;
        let lockedLordUid: string | null = null;
        let managedRecord = null;
        if (isLordEmail) {
          const lockRec = await getLordLockRecord();
          lockedLordUid = lockRec?.lordUid || null;
        } else {
          managedRecord = await getAppUserRecord(u.uid).catch(() => null);
        }
        const evaluated = evaluateAccountAccessState({
          uid: u.uid,
          email: u.email,
          emailVerified: u.emailVerified,
          lockedLordUid,
          managedRecord,
        });
        resolvedAccessState = evaluated.state;
        resolvedPermissions = evaluated.permissions;
        accountAccessStateRef.current = evaluated.state;
        accountPermissionsRef.current = evaluated.permissions;
        setAccountAccessState(evaluated.state);
        setAccountPermissions(evaluated.permissions);
        if (evaluated.state !== 'lord' && evaluated.state !== 'user') {
          setSyncState('signed_out');
          scrubDecryptedRuntimeCredentials();
          return;
        }
      } catch {
        // Fail closed for non-LORD accounts if allowlist check cannot complete
        if (normalizeEmail(u.email || '') !== LORD_EMAIL || !u.emailVerified) {
          accountAccessStateRef.current = 'pending_approval';
          setAccountAccessState('pending_approval');
          setSyncState('signed_out');
          scrubDecryptedRuntimeCredentials();
          return;
        }
        resolvedAccessState = 'lord';
        accountAccessStateRef.current = 'lord';
        setAccountAccessState('lord');
      }

      // Redirect away immediately if current mode is disallowed for this USER
      setMode((cur) =>
        isModeAllowed(cur, resolvedAccessState, resolvedPermissions)
          ? cur
          : (getFirstAllowedMode(resolvedAccessState, resolvedPermissions) as AppMode)
      );

      // Live allowlist/permission listener for non-LORD accounts
      if (resolvedAccessState === 'user') {
        userRecordUnsubRef.current = subscribeAppUserRecord(
          u.uid,
          (liveRec) => {
            const nextEval = evaluateAccountAccessState({
              uid: u.uid,
              email: u.email,
              emailVerified: u.emailVerified,
              lockedLordUid: null,
              managedRecord: liveRec,
            });
            accountAccessStateRef.current = nextEval.state;
            accountPermissionsRef.current = nextEval.permissions;
            setAccountAccessState(nextEval.state);
            setAccountPermissions(nextEval.permissions);

            if (nextEval.state !== 'user') {
              if (liveSyncUnsubRef.current) {
                liveSyncUnsubRef.current();
                liveSyncUnsubRef.current = null;
              }
              setSyncState('signed_out');
              setNeedsPassphraseUnlock(false);
              scrubDecryptedRuntimeCredentials();
              return;
            }

            if (!nextEval.permissions.canUseCloudSync && liveSyncUnsubRef.current) {
              liveSyncUnsubRef.current();
              liveSyncUnsubRef.current = null;
              setSyncState('signed_out');
              setSyncKeysOptIn(false);
            }
            if (!nextEval.permissions.canUseVault) {
              setSyncKeysOptIn(false);
              setNeedsPassphraseUnlock(false);
            }
            setMode((cur) => {
              if (isModeAllowed(cur, nextEval.state, nextEval.permissions)) return cur;
              const fallback = getFirstAllowedMode(nextEval.state, nextEval.permissions) as AppMode;
              toast('That workspace was disabled by your administrator.', 'info');
              return fallback;
            });
          },
          () => {
            // Keep existing evaluated state on transient listener hiccup; rules remain authoritative
          }
        );
      }

      const canSyncNow = canAccessFeature(resolvedAccessState, resolvedPermissions, 'canUseCloudSync');
      const canVaultNow = canAccessFeature(resolvedAccessState, resolvedPermissions, 'canUseVault');
      if (!canVaultNow) {
        setSyncKeysOptIn(false);
        setNeedsPassphraseUnlock(false);
      }
      if (!canSyncNow) {
        setSyncState('signed_out');
        setSyncError(null);
        setDevices([]);
        setBackups([]);
        setMigrationSummary(null);
        return;
      }

      setSyncState(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'syncing');
      setSyncError(null);

      try {
        const [vStatus, devRes] = await Promise.all([
          fetchVaultStatus(),
          registerOrTouchDevice(u.uid),
        ]);
        setVaultStatus(vStatus);

        if (devRes.revoked) {
          setSyncState('revoked');
          setSyncError('This device has been revoked from your account. Sign out or re-authorize from an active device.');
          return;
        }

        // Save/update user profile metadata (strict schema keys)
        await setDoc(
          doc(db, 'users', u.uid),
          {
            uid: u.uid,
            email: u.email || '',
            displayName: u.displayName || '',
            photoURL: u.photoURL || '',
            defaultProvider: activeProviderId,
            defaultModel: activeModel,
            syncKeysOptIn,
            autoSyncEnabled,
            syncCategoriesJson: JSON.stringify(syncCategories),
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );

        // Flush any queued offline non-secret writes
        const flushed = await flushOfflineQueue(u.uid);
        setOfflineQueueCount(flushed.remaining);

        // Load cloud counts for first-login migration reconciliation summary
        const cloudInfo = await fetchCloudRecordCounts(u.uid);
        const summary = buildMigrationSummary({
          geminiPool: geminiPoolRef.current,
          aiRouter: aiRouterRef.current,
          memories: loadMemoryStore(),
          extensions: loadExtensionState(),
          prompts,
          chats,
          workspaces,
          cloudSecretExists: cloudInfo.cloudSecretExists,
          cloudRecordCounts: cloudInfo.counts,
        });
        if (summary.hasLocalData) {
          setMigrationSummary(summary);
        }

        // Load backups
        const bkpList = await listCloudBackups(u.uid).catch(() => []);
        setBackups(bkpList);

        // Attempt fetching/decrypting cloud vault secrets if verified AND Vault permission allowed
        if (u.emailVerified && canVaultNow && cloudInfo.cloudSecretExists) {
          const vaultRes = await fetchAndDecryptVaultSecrets({
            uid: u.uid,
            passphrase: vaultPassphraseRef.current || undefined,
          });
          if (vaultRes.needsPassphrase) {
            setNeedsPassphraseUnlock(true);
          } else if (vaultRes.decrypted) {
            setNeedsPassphraseUnlock(false);
            if (vaultRes.encryptionMode === 'server-envelope-v1') {
              setCredentialPersistenceMode('server_vault');
            } else if (vaultRes.encryptionMode === 'client-passphrase-v1') {
              setCredentialPersistenceMode('passphrase_encrypted');
            }
            applyDecryptedCloudSecrets(vaultRes.decrypted);
          } else if (vaultRes.error) {
            setSyncError(vaultRes.error);
          }
        }

        // Attach live cross-device Firestore listeners
        liveSyncUnsubRef.current = startAccountLiveSync(u.uid, {
          onDeviceRevoked: () => {
            if (liveSyncUnsubRef.current) {
              liveSyncUnsubRef.current();
              liveSyncUnsubRef.current = null;
            }
            setSyncState('revoked');
            setSyncError('This device was revoked from another session.');
          },
          onDevices: (list) => setDevices(list),
          onKeyPoolMeta: (list) => setKeyPoolMeta(list),
          onUniversalProjects: (remoteProjects) => {
            const current = getUnifiedRuntimeSnapshot().universalProjects;
            const merged = mergeUniversalProjects(current, remoteProjects);
            syncUniversalProjectsInRuntime(merged.merged, true, u.uid);
          },
          onCustomDomainPacks: (remotePacks) => {
            const current = getUnifiedRuntimeSnapshot().customDomainPacks;
            const byId = new Map(current.map((p) => [p.id, p]));
            for (const rp of remotePacks) {
              if (!byId.has(rp.id)) byId.set(rp.id, rp);
            }
            syncCustomDomainPacksInRuntime(Array.from(byId.values()), true, u.uid);
          },
          onProviderSettings: (data) => {
            if (Array.isArray(data.providers) && data.providers.length > 0) {
              setProviders((prev) =>
                prev.map((p) => {
                  const remote = data.providers?.find((r) => r.id === p.id);
                  if (!remote) return p;
                  return {
                    ...p,
                    defaultModel: typeof remote.defaultModel === 'string' ? remote.defaultModel : p.defaultModel,
                    models: Array.isArray(remote.models) ? (remote.models as string[]) : p.models,
                    enabled: typeof remote.enabled === 'boolean' ? remote.enabled : p.enabled,
                  };
                })
              );
            }
          },
          onMemories: (remoteEntries) => {
            const local = loadMemoryStore();
            const merged = mergeMemoriesUnion(local, remoteEntries);
            saveMemoryStore(merged.merged);
            if (merged.conflicts.length > 0) {
              setSyncConflicts((prev) => [...merged.conflicts, ...prev].slice(0, 40));
            }
          },
          onExtensions: (remoteExt) => {
            const local = loadExtensionState();
            const merged = mergeExtensionsFromCloud(local, remoteExt);
            saveExtensionState(merged);
          },
          onPrompts: (remotePrompts) => {
            setPrompts((prev) => {
              const merged = mergePromptsUnion(prev, remotePrompts);
              if (merged.conflicts.length > 0) {
                setSyncConflicts((c) => [...merged.conflicts, ...c].slice(0, 40));
              }
              return merged.merged;
            });
          },
          onChats: (remoteChats) => {
            setChats((prev) => {
              const merged = mergeIncomingChats(prev, remoteChats, streamingChatThreadIdRef.current);
              if (!merged.some((t) => t.id === activeChatIdRef.current) && merged[0]) {
                setActiveChatId(merged[0].id);
              }
              return merged;
            });
          },
          onComparisons: (remoteRuns) => {
            setRuns((prev) => {
              const byId = new Map(prev.map((r) => [r.id, r]));
              for (const r of remoteRuns) {
                if (!byId.has(r.id)) byId.set(r.id, r);
              }
              return Array.from(byId.values()).slice(0, 30);
            });
          },
          onSecretUpdated: () => {
            if (
              u.emailVerified &&
              canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseVault')
            ) {
              void fetchAndDecryptVaultSecrets({
                uid: u.uid,
                passphrase: vaultPassphraseRef.current || undefined,
              }).then((v) => {
                if (v.needsPassphrase) setNeedsPassphraseUnlock(true);
                else if (v.decrypted) {
                  setNeedsPassphraseUnlock(false);
                  applyDecryptedCloudSecrets(v.decrypted);
                }
              });
            }
          },
          onSyncError: (msg) => {
            setSyncError(redactSecrets(msg));
            setSyncState('error');
          },
        });

        setLastSyncedAt(Date.now());
        setSyncState('synced');
      } catch (err) {
        const msg = redactSecrets(err);
        setSyncError(msg);
        setSyncState(
          typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error'
        );
        recordDiagnostic({
          level: 'warn',
          source: 'firestore.hydration',
          message: `Firestore sync setup skipped: ${msg}`,
        });
        console.warn('Firestore sync setup skipped:', msg);
      }
    });

    const onOnline = () => {
      const curUser = auth.currentUser;
      if (
        curUser &&
        canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync')
      ) {
        void flushOfflineQueue(curUser.uid).then((r) => {
          setOfflineQueueCount(r.remaining);
          if (r.remaining === 0) setSyncState('synced');
        });
      }
    };
    const onOffline = () => {
      if (
        auth.currentUser &&
        canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync')
      ) {
        setSyncState('offline');
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      unsub();
      if (liveSyncUnsubRef.current) {
        liveSyncUnsubRef.current();
        liveSyncUnsubRef.current = null;
      }
      if (userRecordUnsubRef.current) {
        userRecordUnsubRef.current();
        userRecordUnsubRef.current = null;
      }
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist local caches cleanly (NEVER persist local disk file contents, gracefully trim on QuotaExceededError)
  useEffect(() => {
    const sanitized = workspaces.map((w) =>
      w.source === 'local' ? { ...w, files: {} } : w
    );
    const res = safeStorageSet(LS_KEYS.workspaces, sanitized);
    if (!res.ok) {
      recordDiagnostic({ level: 'warn', source: 'storage.workspaces', message: res.error || 'Write failed' });
    }
  }, [workspaces]);
  useEffect(() => {
    const sliced = sessions.slice(0, 15);
    const res = safeStorageSet(LS_KEYS.sessions, sliced, {
      onQuotaTrim: () => JSON.stringify(sliced.slice(0, 5)),
    });
    if (!res.ok || res.trimmed) {
      recordDiagnostic({
        level: 'warn',
        source: 'storage.sessions',
        message: res.trimmed ? 'Trimmed cached sessions to recover from storage quota.' : (res.error || 'Write failed'),
      });
    }
  }, [sessions]);
  useEffect(() => {
    const sliced = chats.slice(0, 30);
    const res = safeStorageSet(LS_KEYS.chats, sliced, {
      onQuotaTrim: () => JSON.stringify(sliced.slice(0, 10)),
    });
    if (!res.ok || res.trimmed) {
      recordDiagnostic({
        level: 'warn',
        source: 'storage.chats',
        message: res.trimmed ? 'Trimmed cached chats to recover from storage quota.' : (res.error || 'Write failed'),
      });
    }
  }, [chats]);
  useEffect(() => {
    const sliced = runs.slice(0, 30);
    const res = safeStorageSet(LS_KEYS.runs, sliced, {
      onQuotaTrim: () => JSON.stringify(sliced.slice(0, 8)),
    });
    if (!res.ok || res.trimmed) {
      recordDiagnostic({
        level: 'warn',
        source: 'storage.runs',
        message: res.trimmed ? 'Trimmed comparison history to recover from storage quota.' : (res.error || 'Write failed'),
      });
    }
  }, [runs]);
  useEffect(() => {
    safeStorageSet(LS_KEYS.prompts, prompts);
  }, [prompts]);
  useEffect(() => {
    const sliced = autoCliRuns.slice(0, 20);
    const res = safeStorageSet(LS_KEYS.autoCliRuns, sliced, {
      onQuotaTrim: () => JSON.stringify(sliced.slice(0, 6)),
    });
    if (!res.ok || res.trimmed) {
      recordDiagnostic({
        level: 'warn',
        source: 'storage.autoCliRuns',
        message: res.trimmed ? 'Trimmed Automatic CLI run logs to recover from storage quota.' : (res.error || 'Write failed'),
      });
    }
  }, [autoCliRuns]);
  useEffect(() => {
    safeStorageSet(
      LS_KEYS.mcp,
      mcpServers.map((srv) => sanitizeMcpServerForStorage(srv as unknown as Record<string, unknown>))
    );
  }, [mcpServers]);
  useEffect(() => {
    safeStorageSet(LS_KEYS.bridge, sanitizeBridgeConfigForStorage(bridge));
  }, [bridge]);
  useEffect(() => {
    safeStorageSet(LS_KEYS.activeSelection, { provider: activeProviderId, model: activeModel });
    if (
      user?.emailVerified &&
      canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync')
    ) {
      setDoc(
        doc(db, 'users', user.uid),
        {
          defaultProvider: activeProviderId,
          defaultModel: activeModel,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      ).catch(() => {});
    }
  }, [activeProviderId, activeModel, user]);

  // Debounced encrypted BYOK key + Gemini Key Pool persistence
  const encryptTimerRef = useRef<number | null>(null);
  const providersRef = useRef<ProviderConfig[]>(providers);
  providersRef.current = providers;
  const syncKeysOptInRef = useRef<boolean>(syncKeysOptIn);
  syncKeysOptInRef.current = syncKeysOptIn;
  const geminiPoolRef = useRef<GeminiKeyPoolConfig>(geminiPool);
  geminiPoolRef.current = geminiPool;
  const aiRouterRef = useRef<AiRouterConfig>(aiRouter);
  aiRouterRef.current = aiRouter;
  const persistProvidersRef = useRef<
    ((nextProviders: ProviderConfig[], optInSync: boolean, nextPool?: GeminiKeyPoolConfig, nextRouter?: AiRouterConfig) => void) | null
  >(null);

  const persistProviders = (
    nextProviders: ProviderConfig[],
    optInSync: boolean,
    nextPool: GeminiKeyPoolConfig = geminiPoolRef.current,
    nextRouter: AiRouterConfig = aiRouterRef.current
  ) => {
    // Non-sensitive metadata (no secrets)
    const meta = nextProviders.map(({ apiKey: _omit, ...rest }) => rest);
    safeStorageSet(LS_KEYS.providersMeta, meta);

    if (encryptTimerRef.current) window.clearTimeout(encryptTimerRef.current);
    encryptTimerRef.current = window.setTimeout(async () => {
      const secretPayload: Record<string, unknown> = {
        geminiPool: nextPool,
        aiRouter: nextRouter,
      };
      for (const p of nextProviders) {
        if (p.apiKey) secretPayload[p.id] = p.apiKey;
      }

      const activePassphrase = vaultPassphraseRef.current.trim();
      const canUsePassphrase = activePassphrase.length >= MIN_VAULT_PASSPHRASE_LENGTH;
      const syncAllowed = canAccessFeature(
        accountAccessStateRef.current,
        accountPermissionsRef.current,
        'canUseCloudSync'
      );
      const vaultAllowed = canAccessFeature(
        accountAccessStateRef.current,
        accountPermissionsRef.current,
        'canUseVault'
      );
      const canUseServerVault = Boolean(
        optInSync &&
          user?.emailVerified &&
          syncAllowed &&
          vaultAllowed &&
          syncState !== 'revoked' &&
          vaultStatus?.persistentMasterKey
      );

      // Durable local persistence requires a genuine user passphrase.
      // NEVER silently fall back to encryption using a salt stored alongside ciphertext.
      if (canUsePassphrase) {
        try {
          const enc: StoredLocalSecretEnvelope = await encryptLocalPassphraseBundle(
            JSON.stringify(secretPayload),
            activePassphrase
          );
          const existingRaw = localStorage.getItem(LS_KEYS.encryptedKeys);
          let preservedLegacyBackup = false;
          if (existingRaw) {
            try {
              const existingParsed = JSON.parse(existingRaw) as unknown;
              if (isLegacyDeviceEncryptedBlob(existingParsed)) {
                localStorage.setItem('tricode_encrypted_keys_legacy_backup_v1', existingRaw);
                preservedLegacyBackup = true;
              }
            } catch {
              // Ignore malformed existing value
            }
          }
          const saveRes = safeStorageSet(LS_KEYS.encryptedKeys, enc);
          if (!saveRes.ok) {
            recordDiagnostic({
              level: 'warn',
              source: 'storage.encryptedKeys',
              message: saveRes.error || 'Failed to save passphrase-encrypted key bundle.',
            });
          } else {
            if (preservedLegacyBackup) {
              setLegacyMigrationPendingConfirm(true);
            }
            setLegacyLocalVaultDetected(false);
            setLocalPassphraseNeedsUnlock(false);
            setCredentialPersistenceMode('passphrase_encrypted');
          }
        } catch (err) {
          recordDiagnostic({
            level: 'warn',
            source: 'storage.encryptedKeys',
            message: redactSecrets(err),
          });
        }
      } else if (!canUseServerVault) {
        // No passphrase and no authenticated server Vault: keep keys strictly in runtime memory.
        // Never overwrite or delete existing stored ciphertext automatically.
        setCredentialPersistenceMode('session_only');
      }

      if (optInSync && user?.emailVerified && syncAllowed && vaultAllowed && syncState !== 'revoked') {
        if (!canUsePassphrase && !vaultStatus?.persistentMasterKey) {
          setSyncError(
            'Server Vault master key is not configured. Set a Vault Passphrase for durable encrypted sync, or keep keys session-only.'
          );
          setSyncState('error');
          if (!canUsePassphrase) setCredentialPersistenceMode('session_only');
          return;
        }
        try {
          setSyncState('syncing');
          const res = await encryptAndSyncVaultSecrets({
            uid: user.uid,
            payload: secretPayload,
            passphrase: canUsePassphrase ? activePassphrase : undefined,
            version: syncRevisionRef.current++,
          });
          if (res.ok) {
            await pushKeyPoolMetadata(user.uid, nextRouter, nextPool, syncRevisionRef.current);
            await pushProviderSettings(user.uid, nextProviders, nextRouter, syncRevisionRef.current);
            setCredentialPersistenceMode(
              res.encryptionMode === 'client-passphrase-v1' ? 'passphrase_encrypted' : 'server_vault'
            );
            setLastSyncedAt(Date.now());
            setSyncError(null);
            setSyncState('synced');
          } else {
            // Failed Vault encryption NEVER falls back to insecure local storage
            if (!canUsePassphrase) setCredentialPersistenceMode('session_only');
            setSyncError(res.error || 'Vault encryption failed.');
            setSyncState('error');
          }
        } catch (err) {
          if (!canUsePassphrase) setCredentialPersistenceMode('session_only');
          setSyncError(redactSecrets(err));
          setSyncState('error');
          handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}/secrets/byok`);
        }
      }
    }, 800);
  };
  persistProvidersRef.current = persistProviders;

  const handleUpdateAiRouter = useCallback(
    (next: AiRouterConfig) => {
      const normalized: AiRouterConfig = {
        ...next,
        entries: normalizeRouterPriorities(next.entries),
      };
      aiRouterRef.current = normalized;
      setAiRouter(normalized);
      const syncedPool = extractGeminiPoolFromRouter(normalized);
      geminiPoolRef.current = syncedPool;
      setGeminiPool(syncedPool);
      setGlobalAiRouter(normalized, true, false);
      setGlobalGeminiPool(syncedPool, true);
      const summary = getPoolSummary(syncedPool);
      const activeKey =
        syncedPool.keys.find((k) => k.id === summary.activeKeyId)?.apiKey ||
        syncedPool.keys.find((k) => k.enabled)?.apiKey ||
        '';
      if (summary.usable > 0 || normalized.entries.some((e) => e.enabled && (e.status === 'ready' || e.status === 'untested'))) {
        setPoolExhaustedBanner(null);
      }
      setProviders((prev) => {
        const updated = prev.map((p) => (p.id === 'gemini' ? { ...p, apiKey: activeKey } : p));
        persistProviders(updated, syncKeysOptInRef.current, syncedPool, normalized);
        return updated;
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user]
  );

  const handleUpdateGeminiPool = useCallback(
    (next: GeminiKeyPoolConfig) => {
      const rawNextRouter = migrateGeminiPoolToRouter(
        next,
        {
          ...aiRouterRef.current,
          entries: aiRouterRef.current.entries.filter((e) => e.providerId !== 'gemini'),
        }
      );
      const nextRouter: AiRouterConfig = {
        ...rawNextRouter,
        entries: normalizeRouterPriorities(rawNextRouter.entries),
      };
      aiRouterRef.current = nextRouter;
      geminiPoolRef.current = next;
      setAiRouter(nextRouter);
      setGeminiPool(next);
      setGlobalAiRouter(nextRouter, true, false);
      setGlobalGeminiPool(next, true);
      const summary = getPoolSummary(next);
      const activeKey =
        next.keys.find((k) => k.id === summary.activeKeyId)?.apiKey ||
        next.keys.find((k) => k.enabled)?.apiKey ||
        '';
      if (summary.usable > 0) {
        setPoolExhaustedBanner(null);
      }
      setProviders((prev) => {
        const updated = prev.map((p) => (p.id === 'gemini' ? { ...p, apiKey: activeKey } : p));
        persistProviders(updated, syncKeysOptInRef.current, next, nextRouter);
        return updated;
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user]
  );

  const handleClearAllKeys = useCallback(() => {
    const emptyPool: GeminiKeyPoolConfig = { ...DEFAULT_GEMINI_POOL };
    const emptyRouter = createDefaultAiRouter();
    geminiPoolRef.current = emptyPool;
    aiRouterRef.current = emptyRouter;
    setGeminiPool(emptyPool);
    setAiRouter(emptyRouter);
    setGlobalAiRouter(emptyRouter, true, false);
    setGlobalGeminiPool(emptyPool, true);
    setPoolExhaustedBanner(null);
    setProviders((prev) => {
      const wiped = prev.map((p) => ({ ...p, apiKey: '' }));
      persistProviders(wiped, syncKeysOptInRef.current, emptyPool, emptyRouter);
      return wiped;
    });
    setStatuses({});
    toast('Cleared all stored API keys and AI Router routes.', 'info');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast, user]);

  const handleExportSettings = useCallback(() => {
    const exportData = {
      exportedAt: new Date().toISOString(),
      app: 'TriCode Studio',
      activeProviderId,
      activeModel,
      providers: providers.map(({ apiKey: _secret, ...rest }) => rest),
      geminiPoolMeta: {
        strategy: geminiPool.strategy,
        autoFallbackToFreeLlm: geminiPool.autoFallbackToFreeLlm,
        keyCount: geminiPool.keys.length,
        labels: geminiPool.keys.map((k) => ({
          label: k.label,
          projectTag: k.projectTag,
          enabled: k.enabled,
          priorityOrder: k.priorityOrder,
        })),
      },
      bridge: { url: bridge.url, cwd: bridge.cwd, enabled: bridge.enabled },
      promptsCount: prompts.length,
    };
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tricode-studio-settings-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast('Exported app settings (no API keys included).', 'success');
  }, [activeProviderId, activeModel, providers, geminiPool, bridge, prompts.length, toast]);

  const handleUpdateProvider = useCallback((id: ProviderId, patch: Partial<ProviderConfig>) => {
    setProviders((prev) => {
      const next = prev.map((p) => (p.id === id ? { ...p, ...patch } : p));
      persistProviders(next, syncKeysOptIn);
      return next;
    });
    if (id === activeProviderId && patch.defaultModel) {
      setActiveModel(patch.defaultModel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProviderId, syncKeysOptIn]);

  const handleSelectProviderModel = useCallback((pid: ProviderId, model: string) => {
    setActiveProviderId(pid);
    setActiveModel(model);
  }, []);

  const handleSyncProviderModels = useCallback(
    async (pid: ProviderId, silent = false) => {
      const target = providers.find((p) => p.id === pid);
      if (!target) return;
      if (modelSyncInFlightRef.current.has(pid)) return;
      const lastAt = modelSyncLastAtRef.current[pid] || 0;
      if (silent && Date.now() - lastAt < 15_000) return;

      modelSyncInFlightRef.current.add(pid);
      setSyncingProviderId(pid);
      try {
        const result = await dispatchProviderRequest('models', target, undefined, { bridge });
        modelSyncLastAtRef.current[pid] = Date.now();
        if (!result.ok) {
          setStatuses((prev) => ({
            ...prev,
            [pid]: {
              id: pid,
              configured: pid === 'gemini' ? Boolean(target.apiKey?.trim()) : !target.requiresKey || Boolean(target.apiKey),
              healthy: false,
              transportUsed: result.transportUsed,
              error: result.error || 'Failed to sync models',
              diagnostic: result.diagnostic,
              checkedAt: Date.now(),
            },
          }));
          if (!silent) toast(`${target.label}: ${result.error || 'Failed to sync models'}`, 'error');
          return;
        }
        handleUpdateProvider(pid, {
          models: result.models,
          modelCatalog: result.catalog,
          modelsSynced: true,
          modelsSyncedAt: Date.now(),
          defaultModel:
            pid === 'freellmapi'
              ? target.defaultModel || 'auto'
              : result.models.includes(target.defaultModel)
              ? target.defaultModel
              : result.models[0] || target.defaultModel,
        });
        setStatuses((prev) => ({
          ...prev,
          [pid]: {
            id: pid,
            configured: true,
            healthy: true,
            modelCount: result.models.length,
            transportUsed: result.transportUsed,
            checkedAt: Date.now(),
          },
        }));
        if (!silent) {
          toast(`Synced ${result.models.length} models from ${target.label}`, 'success');
        }
      } finally {
        modelSyncInFlightRef.current.delete(pid);
        setSyncingProviderId(null);
      }
    },
    [providers, bridge, handleUpdateProvider, toast]
  );

  const handleRetryBridge = useCallback(
    async (silent = false): Promise<boolean> => {
      if (!bridge.url.trim() || !bridge.token.trim()) {
        if (!silent) {
          toast('Configure the Local Companion Bridge URL and pairing token in Settings first.', 'info');
        }
        return false;
      }
      const claudeConfigDir = providers.find((p) => p.id === 'claude')?.claudeConfigDir;
      const result = await bridgeVerifyHealth(bridge, claudeConfigDir);
      if (result.connected) {
        setBridge((prev) => ({
          ...prev,
          enabled: true,
          connected: true,
          os: result.os ?? prev.os,
          cwd: result.cwd || prev.cwd,
          nodeVersion: result.nodeVersion ?? prev.nodeVersion,
          approvedRoots: result.approvedRoots ?? prev.approvedRoots,
          claudeCliAvailable: result.claudeCliAvailable,
          claudeVersion: result.claudeVersion,
          claudeError: result.claudeError,
          claudeAuthStatus: result.claudeAuthStatus,
          claudeAuthEmail: result.claudeAuthEmail,
          claudeAuthMethod: result.claudeAuthMethod,
          claudeUsesCustomBaseUrl: result.claudeUsesCustomBaseUrl,
          claudeCustomBaseOrigin: result.claudeCustomBaseOrigin,
        }));
        if (!silent) toast('Local Companion Bridge connected.', 'success');
        return true;
      }
      setBridge((prev) => ({ ...prev, connected: false }));
      if (!silent) {
        toast(result.error || 'Could not reach Local Companion Bridge.', 'error');
      }
      return false;
    },
    [bridge, providers, toast]
  );

  // Silent startup reconnect when a saved Bridge URL + pairing token are present
  useEffect(() => {
    if (autoReconnectBridgeRef.current) return;
    autoReconnectBridgeRef.current = true;
    if (bridge.enabled !== false && bridge.url.trim() && bridge.token.trim()) {
      void handleRetryBridge(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Automatically sync FreeLLMAPI /v1/models once the Local Companion Bridge connects
  useEffect(() => {
    if (bridge.connected && !autoSyncedBridgeRef.current) {
      autoSyncedBridgeRef.current = true;
      const freeProv = providers.find((p) => p.id === 'freellmapi');
      if (freeProv && freeProv.transport === 'bridge') {
        handleSyncProviderModels('freellmapi', true);
      }
    } else if (!bridge.connected) {
      autoSyncedBridgeRef.current = false;
    }
  }, [bridge.connected, providers, handleSyncProviderModels]);

  const handleUpdateWorkspace = (next: WorkspaceProject) => {
    setWorkspaces((prev) => prev.map((w) => (w.id === next.id ? next : w)));
    if (
      user?.emailVerified &&
      canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync') &&
      syncCategories.workspaces &&
      syncState !== 'revoked'
    ) {
      const sanitized = sanitizeWorkspaceForCloudSync(next, user.uid, syncRevisionRef.current++);
      setDoc(doc(db, 'users', user.uid, 'workspaces', sanitized.id), sanitized).catch(() => {});
    }
  };

  const handleOpenLocalFolderSelected = (folderPath: string) => {
    const clean = folderPath.trim();
    if (!clean) return;
    if (localFolderModal.mode === 'add-dir') {
      const cur = activeWorkspace.addDirs || [];
      if (!cur.some((d) => d.toLowerCase() === clean.toLowerCase())) {
        handleUpdateWorkspace({
          ...activeWorkspace,
          addDirs: [...cur, clean],
          updatedAt: Date.now(),
        });
        toast(`Attached --add-dir: ${clean}`, 'success');
      } else {
        toast(`Already attached: ${clean}`, 'info');
      }
      return;
    }

    const existing = workspaces.find(
      (w) => w.source === 'local' && w.localPath?.toLowerCase() === clean.toLowerCase()
    );
    if (existing) {
      setActiveWorkspaceId(existing.id);
      if (isModeAllowed('terminal', accountAccessStateRef.current, accountPermissionsRef.current)) {
        setMode('terminal');
      }
      toast(`Switched to local folder ${existing.name}`, 'info');
      return;
    }

    const folderName = clean.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || clean;
    const id = `ws_local_${Date.now()}`;
    const ws: WorkspaceProject = {
      id,
      name: folderName,
      description: `Local folder on disk: ${clean}`,
      source: 'local',
      localPath: clean,
      addDirs: [],
      files: {},
      gitCommits: [],
      gitStaged: [],
      updatedAt: Date.now(),
    };
    setWorkspaces((prev) => [...prev, ws]);
    setActiveWorkspaceId(id);
    const s = makeEmptySession(id, 'Main Session', activeProviderId, activeModel);
    setSessions((prev) => [s, ...prev]);
    setActiveSessionId(s.id);
    if (isModeAllowed('terminal', accountAccessStateRef.current, accountPermissionsRef.current)) {
      setMode('terminal');
    }
    if (
      user?.emailVerified &&
      canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync') &&
      syncCategories.workspaces &&
      syncState !== 'revoked'
    ) {
      const sanitized = sanitizeWorkspaceForCloudSync(ws, user.uid, syncRevisionRef.current++);
      setDoc(doc(db, 'users', user.uid, 'workspaces', sanitized.id), sanitized).catch(() => {});
    }
    toast(`Opened local folder: ${clean}`, 'success');
  };

  const handleUpdateSession = (next: TerminalSession) => {
    setSessions((prev) => {
      const exists = prev.some((s) => s.id === next.id);
      return exists ? prev.map((s) => (s.id === next.id ? next : s)) : [next, ...prev];
    });
    setActiveSessionId(next.id);
  };

  const handleUpdateChats = useCallback(
    (updater: ChatThreadsUpdater) => {
      setChats((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        const targetId = streamingChatThreadIdRef.current || activeChatIdRef.current;
        const active = next.find((c) => c.id === targetId) || next[0];
        if (
          user?.emailVerified &&
          active &&
          canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync')
        ) {
          const payload = sanitizeChatForFirestore(active, user.uid);
          setDoc(doc(db, 'users', user.uid, 'chats', active.id), payload).catch((err) => {
            const msg = redactSecrets(err);
            recordDiagnostic({
              level: 'warn',
              source: 'firestore.chatSync',
              message: `Firestore chat sync failed (kept locally): ${msg}`,
            });
            console.warn('Firestore chat sync failed (kept locally):', msg);
          });
        }
        return next;
      });
    },
    [user]
  );

  const handleSaveAutoCliRunLog = useCallback(
    (log: AutoCliRunLog) => {
      setAutoCliRuns((prev) => {
        const exists = prev.some((r) => r.id === log.id);
        const next = exists ? prev.map((r) => (r.id === log.id ? log : r)) : [log, ...prev].slice(0, 20);
        if (
          user?.emailVerified &&
          canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync') &&
          syncCategories.history &&
          syncState !== 'revoked'
        ) {
          void pushTaskHistoryToCloud(user.uid, [log]).catch(() => {});
        }
        return next;
      });
    },
    [user, syncCategories.history, syncState]
  );

  const handleSaveComparisonRun = (run: ComparisonRun) => {
    setRuns((prev) => {
      const exists = prev.some((r) => r.id === run.id);
      return exists ? prev.map((r) => (r.id === run.id ? run : r)) : [run, ...prev];
    });
    if (
      user?.emailVerified &&
      canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync')
    ) {
      setDoc(doc(db, 'users', user.uid, 'comparisons', run.id), {
        id: run.id,
        ownerId: user.uid,
        prompt: run.prompt.slice(0, 16000),
        winnerModel: run.winnerModel || '',
        winnerProvider: run.winnerProvider || '',
        columnsJson: JSON.stringify(run.columns).slice(0, 440000),
        synthesis: (run.synthesis || '').slice(0, 32000),
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
    }
  };

  const handleUpdatePrompts = (next: PromptTemplate[]) => {
    setPrompts(next);
    if (
      user?.emailVerified &&
      canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync') &&
      next[0]
    ) {
      const p = next[0];
      setDoc(doc(db, 'users', user.uid, 'prompts', p.id), {
        id: p.id,
        ownerId: user.uid,
        title: p.title.slice(0, 160),
        category: p.category.slice(0, 80),
        body: p.body.slice(0, 24000),
        version: p.version,
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
    }
  };

  const handleCreateWorkspace = () => {
    const id = `ws_${Date.now()}`;
    const ws: WorkspaceProject = {
      ...DEFAULT_WORKSPACE,
      id,
      name: `project-${workspaces.length + 1}`,
      description: 'New virtual project workspace',
      files: {
        'CLAUDE.md': `# Project Memory — project-${workspaces.length + 1}\n\nDescribe conventions and test commands here.\n`,
        'index.html': DEFAULT_WORKSPACE.files['index.html'],
        'app.js': '// Start building here\nconsole.log("Hello from TriCode Studio");\n',
      },
      gitCommits: [],
      gitStaged: [],
      updatedAt: Date.now(),
    };
    setWorkspaces((prev) => [...prev, ws]);
    setActiveWorkspaceId(id);
    const s = makeEmptySession(id, 'Main Session', activeProviderId, activeModel);
    setSessions((prev) => [s, ...prev]);
    setActiveSessionId(s.id);
    toast(`Created workspace "${ws.name}"`, 'success');
  };

  // Phase 9 Manual Sync Now / Full Account Push
  const handleCloudSyncNow = useCallback(
    async (opts?: { includeSecrets?: boolean; passphraseOverride?: string }) => {
      if (!user) return;
      if (!canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync')) {
        toast('Cloud Sync is disabled for this account by the administrator.', 'error');
        return;
      }
      if (!user.emailVerified) {
        setSyncError('Verify your Google email address before syncing changes to the cloud.');
        setSyncState('error');
        return;
      }
      if (syncState === 'revoked') return;

      const vaultAllowed = canAccessFeature(
        accountAccessStateRef.current,
        accountPermissionsRef.current,
        'canUseVault'
      );
      const useKeys = vaultAllowed && (opts?.includeSecrets ?? (syncKeysOptIn || syncCategories.keys));
      const effectivePass = opts?.passphraseOverride ?? vaultPassphraseRef.current;

      setSyncState('syncing');
      setSyncError(null);
      try {
        const rev = syncRevisionRef.current++;
        const flushed = await flushOfflineQueue(user.uid);
        setOfflineQueueCount(flushed.remaining);

        if (syncCategories.providers) {
          await pushProviderSettings(user.uid, providersRef.current, aiRouterRef.current, rev);
          await recordSyncCategoryState(user.uid, 'providers', rev, providersRef.current.length);
        }

        if (useKeys) {
          const secretPayload: Record<string, unknown> = {
            geminiPool: geminiPoolRef.current,
            aiRouter: aiRouterRef.current,
          };
          for (const p of providersRef.current) {
            if (p.apiKey) secretPayload[p.id] = p.apiKey;
          }
          const encRes = await encryptAndSyncVaultSecrets({
            uid: user.uid,
            payload: secretPayload,
            passphrase: effectivePass || undefined,
            version: rev,
          });
          if (!encRes.ok) {
            throw new Error(encRes.error || 'Encrypted vault upload failed.');
          }
          setCredentialPersistenceMode(
            encRes.encryptionMode === 'client-passphrase-v1' ? 'passphrase_encrypted' : 'server_vault'
          );
          const kpCount = await pushKeyPoolMetadata(user.uid, aiRouterRef.current, geminiPoolRef.current, rev);
          await recordSyncCategoryState(user.uid, 'keys', rev, kpCount);
        }

        if (syncCategories.memories) {
          const mems = loadMemoryStore();
          const mCount = await pushMemoriesToCloud(user.uid, mems);
          await recordSyncCategoryState(user.uid, 'memories', rev, mCount);
        }

        if (syncCategories.extensions) {
          await pushExtensionsToCloud(user.uid, loadExtensionState(), rev);
          await recordSyncCategoryState(user.uid, 'extensions', rev, 1);
        }

        if (syncCategories.prompts) {
          const pCount = await pushPromptsToCloud(user.uid, prompts);
          await recordSyncCategoryState(user.uid, 'prompts', rev, pCount);
        }

        if (syncCategories.workspaces) {
          const wCount = await pushWorkspacesToCloud(user.uid, workspaces);
          await recordSyncCategoryState(user.uid, 'workspaces', rev, wCount);
        }

        if (syncCategories.history && autoCliRuns.length > 0) {
          const hCount = await pushTaskHistoryToCloud(user.uid, autoCliRuns);
          await recordSyncCategoryState(user.uid, 'history', rev, hCount);
        }

        setLastSyncedAt(Date.now());
        setSyncState('synced');
        toast('Account synced to cloud.', 'success');
      } catch (err) {
        const msg = redactSecrets(err);
        setSyncError(msg);
        setSyncState(
          typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error'
        );
        toast(`Sync failed: ${msg}`, 'error');
      }
    },
    [user, syncState, syncKeysOptIn, syncCategories, prompts, workspaces, autoCliRuns, toast]
  );

  const handleUnlockLocalPassphrase = useCallback(
    async (passphrase: string) => {
      const raw = localStorage.getItem(LS_KEYS.encryptedKeys);
      if (!raw) {
        setLocalPassphraseNeedsUnlock(false);
        return;
      }
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!isPassphraseLocalEnvelope(parsed)) {
          setLocalPassphraseNeedsUnlock(false);
          return;
        }
        const plain = await decryptLocalPassphraseBundle(parsed, passphrase);
        if (!plain) {
          setLocalVaultError('Incorrect local Vault Passphrase. Existing encrypted data was kept untouched.');
          toast('Incorrect passphrase.', 'error');
          return;
        }
        const data = JSON.parse(plain) as Record<string, unknown>;
        setVaultPassphrase(passphrase);
        vaultPassphraseRef.current = passphrase;
        setLocalPassphraseNeedsUnlock(false);
        setLocalVaultError(null);
        setCredentialPersistenceMode('passphrase_encrypted');
        applyHydratedSecretBundle(data);
        toast('Local passphrase-protected keys unlocked.', 'success');
      } catch {
        setLocalVaultError('Could not read local encrypted bundle. Existing data was preserved.');
        toast('Could not unlock local keys.', 'error');
      }
    },
    [applyHydratedSecretBundle, toast]
  );

  const handleUnlockCloudVault = useCallback(
    async (passphrase: string) => {
      if (!user) return;
      if (
        !canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync') ||
        !canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseVault')
      ) {
        toast('Cloud Key Vault is disabled for this account by the administrator.', 'error');
        return;
      }
      const res = await fetchAndDecryptVaultSecrets({ uid: user.uid, passphrase });
      if (res.decrypted) {
        setVaultPassphrase(passphrase);
        vaultPassphraseRef.current = passphrase;
        setNeedsPassphraseUnlock(false);
        setSyncError(null);
        setCredentialPersistenceMode(
          res.encryptionMode === 'client-passphrase-v1' ? 'passphrase_encrypted' : 'server_vault'
        );
        applyDecryptedCloudSecrets(res.decrypted);
        toast('Cloud API key vault unlocked and merged.', 'success');
      } else {
        setSyncError(res.error || 'Could not unlock vault with that passphrase.');
        toast(res.error || 'Incorrect passphrase.', 'error');
      }
    },
    [user, applyDecryptedCloudSecrets, toast]
  );

  const handleRevokeDevice = useCallback(
    async (deviceId: string) => {
      if (!user) return;
      if (!canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync')) {
        toast('Cloud Sync is disabled for this account by the administrator.', 'error');
        return;
      }
      await revokeDeviceRecord(user.uid, deviceId);
      setDevices((prev) =>
        prev.map((d) =>
          d.id === deviceId ? { ...d, status: 'revoked', revokedAt: new Date().toISOString() } : d
        )
      );
      toast('Device revoked.', 'info');
    },
    [user, toast]
  );

  const handleCreateBackup = useCallback(
    async (label: string) => {
      if (!user) return;
      if (!canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync')) {
        toast('Cloud Sync is disabled for this account by the administrator.', 'error');
        return;
      }
      const bkp = await createCloudBackup({
        uid: user.uid,
        label,
        providers: providersRef.current,
        router: aiRouterRef.current,
        memories: loadMemoryStore(),
        prompts,
        extensions: loadExtensionState(),
      });
      setBackups((prev) => [bkp, ...prev].slice(0, 20));
      toast(`Created snapshot "${label}".`, 'success');
    },
    [user, prompts, toast]
  );

  const handleRestoreBackup = useCallback(
    async (backup: CloudBackupRecord) => {
      if (!canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync')) {
        toast('Cloud Sync is disabled for this account by the administrator.', 'error');
        return;
      }
      try {
        const parsed = JSON.parse(backup.summaryJson) as {
          memories?: Parameters<typeof saveMemoryStore>[0];
          prompts?: PromptTemplate[];
          extensions?: Parameters<typeof mergeExtensionsFromCloud>[1];
        };
        if (Array.isArray(parsed.memories)) {
          const mergedMem = mergeMemoriesUnion(loadMemoryStore(), parsed.memories);
          saveMemoryStore(mergedMem.merged);
        }
        if (Array.isArray(parsed.prompts)) {
          setPrompts((prev) => mergePromptsUnion(prev, parsed.prompts || []).merged);
        }
        if (parsed.extensions) {
          saveExtensionState(mergeExtensionsFromCloud(loadExtensionState(), parsed.extensions));
        }
        toast(`Restored snapshot "${backup.label}".`, 'success');
      } catch {
        toast('Snapshot payload could not be parsed.', 'error');
      }
    },
    [toast]
  );

  const handleDeleteCloudData = useCallback(async () => {
    if (!user) return;
    if (!canAccessFeature(accountAccessStateRef.current, accountPermissionsRef.current, 'canUseCloudSync')) {
      toast('Cloud Sync is disabled for this account by the administrator.', 'error');
      return;
    }
    try {
      await deleteAllUserCloudData(user.uid);
      setDevices([]);
      setKeyPoolMeta([]);
      setBackups([]);
      setSyncConflicts([]);
      setLastSyncedAt(null);
      setSyncState('pending');
      toast('Deleted all cloud-synced records (local browser data kept).', 'info');
    } catch (err) {
      toast(`Failed to delete cloud data: ${redactSecrets(err)}`, 'error');
    }
  }, [user, toast]);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(formatAccountAuthError(err));
    }
  };

  const handlePasswordSignIn = async (email: string, password: string) => {
    setAuthError(null);
    try {
      await signInWithPassword(email, password);
    } catch (err) {
      const msg = formatAccountAuthError(err);
      setAuthError(msg);
      throw new Error(msg);
    }
  };

  const handlePasswordReset = async (email: string) => {
    await sendPasswordResetForAccount(email);
  };

  const openSettingsFor = (pid?: ProviderId) => {
    setHighlightProvider(pid);
    setMode('settings');
  };

  const activeProviderStatus = statuses[activeProviderId];

  if (!authReady) {
    return (
      <div className="tc-hero-ambient flex h-screen flex-col items-center justify-center gap-3 text-xs font-mono text-tc-muted">
        <BrandMark size={36} />
        <span>Initializing TriCode Studio…</span>
      </div>
    );
  }

  if (isLinkRoute) {
    return (
      <LinkAccountMigrationView
        currentUser={user}
        onUserUpdated={(u) => setUser(u)}
        onExitToLogin={async (signOutFirst) => {
          if (signOutFirst) {
            await handleSignOut();
          }
          window.history.replaceState({}, '', '/');
          setIsLinkRoute(false);
        }}
        onContinueToStudio={() => {
          window.history.replaceState({}, '', '/');
          setIsLinkRoute(false);
        }}
        onToast={toast}
      />
    );
  }

  if (!user && !localAccess) {
    return (
      <AuthGate
        onPasswordSignIn={handlePasswordSignIn}
        onPasswordReset={handlePasswordReset}
        geminiReady={geminiReady}
        authError={authError}
      />
    );
  }

  if (
    user &&
    accountAccessState &&
    accountAccessState !== 'lord' &&
    accountAccessState !== 'user'
  ) {
    const gateCopy: Record<string, { title: string; body: string }> = {
      unverified_email: {
        title: 'Verify Your Email Address',
        body: `Your account (${user.email || 'unknown'}) must verify its email address before accessing TriCode Studio.`,
      },
      pending_approval: {
        title: 'Account Pending Administrator Approval',
        body: `Your account (${user.email || user.uid}) is not yet approved in the TriCode allowlist. Ask LORD to approve your UID: ${user.uid}.`,
      },
      suspended: {
        title: 'Account Suspended',
        body: 'This account has been suspended by the LORD administrator. Contact LORD to request reactivation.',
      },
      removed: {
        title: 'Account Disabled',
        body: 'Access for this account has been removed by the LORD administrator.',
      },
      lord_uid_mismatch: {
        title: 'Unauthorized Administrator UID',
        body: 'LORD administrator privileges are immutably locked to the original verified Firebase UID. Access denied.',
      },
    };
    const info = gateCopy[accountAccessState] || gateCopy.pending_approval;
    return (
      <div className="tc-hero-ambient flex min-h-screen items-center justify-center bg-tc-canvas p-5 text-tc-text">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-tc-border-strong bg-tc-panel p-6 tc-shadow-lg">
          <div className="space-y-1">
            <h1 className="font-display text-lg font-semibold text-tc-text">{info.title}</h1>
            <p className="text-[13px] leading-relaxed text-tc-muted">{info.body}</p>
          </div>
          {accountAccessState === 'unverified_email' && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5 text-[10.5px]">
                <span className="rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 font-mono text-amber-700 dark:text-amber-300">
                  Email: {user.emailVerified ? 'Verified' : 'Unverified'}
                </span>
                <span
                  className={`rounded border px-2 py-0.5 font-mono ${
                    user.providerData.some((p) => p.providerId === 'google.com')
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-tc-border text-tc-subtle'
                  }`}
                >
                  Google: {user.providerData.some((p) => p.providerId === 'google.com') ? 'Linked' : 'Not linked'}
                </span>
                <span
                  className={`rounded border px-2 py-0.5 font-mono ${
                    user.providerData.some((p) => p.providerId === 'password')
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  Password: {user.providerData.some((p) => p.providerId === 'password') ? 'Linked' : 'Not linked'}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={verifyEmailBusy}
                  onClick={async () => {
                    setVerifyEmailBusy(true);
                    try {
                      await sendVerificationToCurrentUser();
                      toast('Verification email sent. Open the link in your inbox, then click Refresh.', 'success');
                    } catch (err) {
                      toast(formatAccountAuthError(err), 'error');
                    } finally {
                      setVerifyEmailBusy(false);
                    }
                  }}
                  className="tc-accent-gradient rounded-lg px-3.5 py-2 text-xs font-semibold text-white disabled:opacity-60"
                >
                  Send Verification Email
                </button>
                <button
                  type="button"
                  disabled={verifyEmailBusy}
                  onClick={async () => {
                    setVerifyEmailBusy(true);
                    try {
                      const refreshed = await reloadCurrentUser();
                      if (refreshed) {
                        setUser(refreshed);
                        if (refreshed.emailVerified) {
                          window.location.reload();
                        } else {
                          const hasPw = refreshed.providerData.some((p) => p.providerId === 'password');
                          toast(
                            `Email is still unverified. Password provider: ${hasPw ? 'Linked' : 'Not linked'}. Check your inbox and try again.`,
                            'info'
                          );
                        }
                      }
                    } catch (err) {
                      toast(formatAccountAuthError(err), 'error');
                    } finally {
                      setVerifyEmailBusy(false);
                    }
                  }}
                  className="rounded-lg border border-tc-border-strong bg-tc-surface px-3.5 py-2 text-xs font-medium text-tc-text disabled:opacity-60"
                >
                  I&apos;ve Verified — Refresh
                </button>
              </div>
            </div>
          )}
          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="rounded-lg border border-tc-border-strong bg-tc-surface px-4 py-2 text-xs font-medium text-tc-text hover:bg-tc-elevated"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  const cloudSyncPermitted =
    !user || canAccessFeature(accountAccessState, accountPermissions, 'canUseCloudSync');
  const vaultPermitted =
    !user || canAccessFeature(accountAccessState, accountPermissions, 'canUseVault');
  const cloudSyncDisabled = Boolean(user && !cloudSyncPermitted);
  const vaultDisabled = Boolean(user && !vaultPermitted);

  const allowedModes: Partial<Record<AppMode, boolean>> = {
    projects: isModeAllowed('projects', accountAccessState, accountPermissions),
    terminal: isModeAllowed('terminal', accountAccessState, accountPermissions),
    'auto-cli': isModeAllowed('auto-cli', accountAccessState, accountPermissions),
    'anime-studio': isModeAllowed('anime-studio', accountAccessState, accountPermissions),
    chat: isModeAllowed('chat', accountAccessState, accountPermissions),
    arena: isModeAllowed('arena', accountAccessState, accountPermissions),
    library: isModeAllowed('library', accountAccessState, accountPermissions),
    settings: isModeAllowed('settings', accountAccessState, accountPermissions),
  };

  const navigateToMode = (target: AppMode) => {
    if (!isModeAllowed(target, accountAccessStateRef.current, accountPermissionsRef.current)) {
      toast('This feature is disabled for your account by the LORD administrator.', 'error');
      return;
    }
    setMode(target);
  };

  const renderDisabledFeature = (featureLabel: string) => (
    <div className="flex h-full items-center justify-center bg-tc-canvas p-6">
      <div className="w-full max-w-md space-y-3 rounded-2xl border border-tc-border-strong bg-tc-panel p-6 text-center tc-shadow-md">
        <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300">
          <Lock className="h-5 w-5" />
        </div>
        <h2 className="font-display text-base font-semibold text-tc-text">
          {featureLabel} Disabled by Administrator
        </h2>
        <p className="text-[12.5px] leading-relaxed text-tc-muted">
          Your account does not currently have permission to use {featureLabel}. Ask the LORD administrator to enable this feature if you need access.
        </p>
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setMode(getFirstAllowedMode(accountAccessState, accountPermissions) as AppMode)}
            className="rounded-lg border border-tc-border-strong bg-tc-surface px-4 py-1.5 text-xs font-medium text-tc-text hover:bg-tc-elevated"
          >
            Return to Allowed Workspace
          </button>
        </div>
      </div>
    </div>
  );

  const activeNavItem = STUDIO_NAV_ITEMS.find((it) => it.id === mode) || STUDIO_NAV_ITEMS[0];
  const ActiveNavIcon = activeNavItem.Icon;

  return (
    <div className="flex h-screen overflow-hidden bg-tc-canvas text-tc-text">
      {/* Primary Vertical Navigation Sidebar (Collapsible on desktop, drawer on mobile) */}
      <StudioSidebar
        mode={mode}
        onSelectMode={navigateToMode}
        allowedModes={allowedModes}
        cloudSyncDisabled={cloudSyncDisabled}
        collapsed={sidebarCollapsed}
        onToggleCollapse={toggleSidebarCollapsed}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        workspaces={workspaces}
        activeWorkspace={activeWorkspace}
        onSelectWorkspace={setActiveWorkspaceId}
        onOpenLocalFolder={() => setLocalFolderModal({ open: true, mode: 'workspace' })}
        onCreateWorkspace={handleCreateWorkspace}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onOpenCloudSync={() => {
          setMode('settings');
          setTimeout(() => {
            document.getElementById('cloud-sync-dashboard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 120);
        }}
        onOpenAccounts={() => setMode('settings')}
        syncState={syncState}
        lastSyncedAt={lastSyncedAt}
        autoCliBadge={autoCliBadge}
        theme={theme}
        onToggleTheme={toggleTheme}
        userLabel={user?.displayName || null}
        userEmail={user?.email || null}
        onSignIn={handleGoogleSignIn}
        onSignOut={() => void handleSignOut()}
      />

      {/* Right Column: Slim Contextual Header + Main Canvas */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="tc-chrome-bar flex h-12 shrink-0 items-center justify-between gap-3 px-3 sm:px-4 z-20">
          {/* Left: Mobile drawer trigger + Breadcrumb */}
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="flex md:hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-tc-border bg-tc-surface text-tc-text-2 transition-colors hover:bg-tc-hover hover:text-tc-text"
            >
              <Menu className="h-4 w-4" />
            </button>

            <div className="flex md:hidden shrink-0 items-center gap-2">
              <BrandMark size={20} />
            </div>

            <div className="flex min-w-0 items-center gap-2 text-[13px]">
              <ActiveNavIcon className="hidden md:block h-4 w-4 shrink-0 text-tc-accent-text" />
              <span className="truncate font-semibold tracking-tight text-tc-text">
                {activeNavItem.label}
              </span>
              {mode === 'projects' ? (
                <span className="hidden sm:inline truncate max-w-[220px] font-mono text-[11px] text-tc-subtle">
                  · workspace: {activeWorkspace.name}
                </span>
              ) : (
                <>
                  <span aria-hidden="true" className="hidden sm:inline text-tc-subtle">/</span>
                  <span className="hidden sm:inline truncate max-w-[180px] font-mono text-[11px] text-tc-muted">
                    {activeWorkspace.name}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Right: Active Global Model + Mobile Utility Actions */}
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              className="flex md:hidden h-8 w-8 items-center justify-center rounded-lg border border-tc-border bg-tc-surface text-tc-muted transition-colors hover:text-tc-text"
              aria-label="Open command palette"
              title="Command palette (Ctrl+K)"
            >
              <Search className="h-3.5 w-3.5" />
            </button>

            <div className="hidden sm:block shrink-0">
              <ModelSwitcher
                providers={providers}
                statuses={statuses}
                bridge={bridge}
                activeProviderId={activeProviderId}
                activeModel={activeModel}
                onSelect={handleSelectProviderModel}
                onSyncProvider={(pid) => handleSyncProviderModels(pid)}
                syncingProviderId={syncingProviderId}
                onOpenSettings={openSettingsFor}
                latencyMs={activeProviderStatus?.latencyMs}
                placement="bottom-end"
                ariaLabel="Switch global active model"
              />
            </div>

            <div className="flex md:hidden items-center gap-1.5">
              <ThemeToggle theme={theme} onToggle={toggleTheme} />
              {user ? (
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  aria-label="Sign out"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-tc-border bg-tc-surface text-tc-muted hover:text-tc-text"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  className="tc-accent-gradient rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-white whitespace-nowrap"
                >
                  Sign in
                </button>
              )}
            </div>
          </div>
        </header>

      {/* All-Keys-Exhausted Gemini Pool Banner (scoped to active model via shared selector) */}
      {poolExhaustedBanner && (() => {
        const earliestReset = bannerCooldownStatus?.earliestResetMs;
        const geminiModels = providers.find((p) => p.id === 'gemini')?.models || [];
        const altGeminiModels = getAvailableAlternateGeminiModels(
          geminiPool,
          bannerTargetModel || activeModel,
          geminiModels,
          bannerNowMs
        );
        const applyGeminiSwitch = (modelId: string, scope: 'brain' | 'executor' | 'both') => {
          if (scope === 'executor' || scope === 'both') {
            handleSelectProviderModel('gemini', modelId);
          }
          if (scope === 'brain' || scope === 'both') {
            setBrainOverride({ provider: 'gemini', model: modelId, nonce: Date.now() });
          }
          setBannerSwitchOpen(false);
          setPoolExhaustedBanner(null);
          const scopeLabel =
            scope === 'both' ? 'Brain & Executor' : scope === 'brain' ? 'Brain' : 'Executor';
          toast(`Switched ${scopeLabel} to gemini:${modelId}.`, 'success');
        };

        return (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/[0.08] px-3 py-1.5 text-xs text-amber-800 dark:text-amber-100">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
              <span className="truncate">{poolExhaustedBanner.message}</span>
              {earliestReset && earliestReset > bannerNowMs && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-500/30 bg-tc-inset px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-amber-800 dark:text-amber-200">
                  <Clock className="h-2.5 w-2.5" />
                  {formatCooldownRemaining(earliestReset, bannerNowMs)}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {altGeminiModels.length > 0 && (
                <div className="relative">
                  <button
                    ref={bannerSwitchRef}
                    type="button"
                    onClick={() => setBannerSwitchOpen((v) => !v)}
                    className="inline-flex items-center gap-1 rounded border border-sky-400/45 bg-sky-500/15 px-2 py-0.5 text-[10.5px] font-medium text-sky-800 dark:text-sky-100 hover:bg-sky-500/25"
                  >
                    Switch to another Gemini model
                  </button>
                  <PortalPopover
                    open={bannerSwitchOpen}
                    anchorRef={bannerSwitchRef}
                    onClose={() => setBannerSwitchOpen(false)}
                    placement="bottom-start"
                    zIndex={60}
                  >
                    <div className="w-72 max-w-[calc(100vw-24px)] rounded-md border border-tc-border bg-tc-surface p-2 shadow-xl space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-tc-muted">
                        <span>Ready Gemini Models</span>
                        <button
                          type="button"
                          onClick={() => setBannerSwitchOpen(false)}
                          className="text-tc-subtle hover:text-tc-text-2"
                          aria-label="Close model picker"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                      {altGeminiModels.slice(0, 6).map((m) => (
                        <div
                          key={m}
                          className="flex items-center justify-between gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1"
                        >
                          <span className="truncate font-mono text-[10.5px] text-tc-text">{m}</span>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => applyGeminiSwitch(m, 'brain')}
                              className="rounded border border-tc-border bg-tc-elevated px-1.5 py-0.5 text-[9.5px] text-tc-text-2 hover:border-sky-400/50"
                            >
                              Brain
                            </button>
                            <button
                              type="button"
                              onClick={() => applyGeminiSwitch(m, 'executor')}
                              className="rounded border border-tc-border bg-tc-elevated px-1.5 py-0.5 text-[9.5px] text-tc-text-2 hover:border-emerald-400/50"
                            >
                              Executor
                            </button>
                            <button
                              type="button"
                              onClick={() => applyGeminiSwitch(m, 'both')}
                              className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
                            >
                              Both
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </PortalPopover>
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  handleUpdateAiRouter(resetAllRouterCooldowns(aiRouterRef.current));
                  setPoolExhaustedBanner(null);
                  setBannerSwitchOpen(false);
                  toast('Reset all AI Router & Gemini key cooldowns — ready to retry.', 'info');
                }}
                className="inline-flex items-center gap-1 rounded border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 dark:text-amber-100 hover:bg-amber-500/25"
              >
                <RefreshCw className="h-2.5 w-2.5" />
                Reset key cooldowns
              </button>
              <button
                type="button"
                onClick={() => {
                  handleSelectProviderModel('freellmapi', 'auto');
                  setPoolExhaustedBanner(null);
                  setBannerSwitchOpen(false);
                  toast('Switched to FreeLLMAPI (auto).', 'info');
                }}
                className="rounded border border-tc-border-strong bg-tc-surface px-2 py-0.5 text-[10.5px] font-medium text-tc-text-2 hover:border-tc-border-strong"
              >
                Switch to FreeLLMAPI
              </button>
              <button
                type="button"
                onClick={() => {
                  setPoolExhaustedBanner(null);
                  setBannerSwitchOpen(false);
                }}
                className="rounded p-0.5 text-amber-700 dark:text-amber-300/70 hover:text-amber-100"
                aria-label="Dismiss banner"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        );
      })()}

      {/* Main Content Area (Claude Code & Automatic CLI stay mounted via CSS hidden so active loops survive tab switches) */}
      <main className="flex-1 min-h-0 overflow-hidden">
        <div className={mode === 'terminal' ? 'h-full' : 'hidden'}>
          {allowedModes.terminal ? (
            <ErrorBoundary scope="Claude Code" inline>
              <ClaudeCodeTerminal
                workspace={activeWorkspace}
                workspaces={workspaces}
                onSelectWorkspace={(wid) => setActiveWorkspaceId(wid)}
                onOpenLocalFolder={(m = 'workspace') => setLocalFolderModal({ open: true, mode: m })}
                onUpdateWorkspace={handleUpdateWorkspace}
                providers={providers}
                statuses={statuses}
                activeProviderId={activeProviderId}
                activeModel={activeModel}
                onSelectProviderModel={handleSelectProviderModel}
                onSyncProvider={(pid) => handleSyncProviderModels(pid)}
                syncingProviderId={syncingProviderId}
                onOpenSettings={openSettingsFor}
                session={activeSession}
                sessions={workspaceSessions.length > 0 ? workspaceSessions : [activeSession]}
                onUpdateSession={handleUpdateSession}
                onNewSession={(label) => {
                  const s = makeEmptySession(activeWorkspace.id, label, activeProviderId, activeModel);
                  setSessions((prev) => [s, ...prev]);
                  setActiveSessionId(s.id);
                }}
                onSwitchSession={(sid) => setActiveSessionId(sid)}
                onForkSession={() => {
                  const fork: TerminalSession = {
                    ...activeSession,
                    id: `sess_fork_${Date.now()}`,
                    label: `${activeSession.label} (fork)`,
                    entries: [...activeSession.entries],
                    todos: [...activeSession.todos],
                    checkpoints: [...activeSession.checkpoints],
                    updatedAt: Date.now(),
                  };
                  setSessions((prev) => [fork, ...prev]);
                  setActiveSessionId(fork.id);
                }}
                bridge={bridge}
                onRetryBridge={() => handleRetryBridge(false)}
                onApprovedRootsChange={(roots) =>
                  setBridge((prev) => ({ ...prev, approvedRoots: roots }))
                }
                mcpServers={mcpServers}
                onUpdateMcpServers={setMcpServers}
                pendingSnippet={pendingTerminalSnippet}
                onClearPendingSnippet={() => setPendingTerminalSnippet(null)}
                onToast={toast}
              />
            </ErrorBoundary>
          ) : mode === 'terminal' ? (
            renderDisabledFeature('Terminal')
          ) : null}
        </div>

        <div className={mode === 'auto-cli' ? 'h-full' : 'hidden'}>
          {allowedModes['auto-cli'] ? (
            <ErrorBoundary scope="Automatic CLI" inline>
            <AutomaticCliView
              workspace={activeWorkspace}
              workspaces={workspaces}
              onSelectWorkspace={(wid) => setActiveWorkspaceId(wid)}
              onOpenLocalFolder={(m = 'workspace') => setLocalFolderModal({ open: true, mode: m })}
              onUpdateWorkspace={handleUpdateWorkspace}
              providers={providers}
              statuses={statuses}
              activeProviderId={activeProviderId}
              activeModel={activeModel}
              onSelectProviderModel={handleSelectProviderModel}
              onSyncProvider={(pid) => handleSyncProviderModels(pid)}
              syncingProviderId={syncingProviderId}
              onOpenSettings={openSettingsFor}
              session={activeAutoCliSession}
              sessions={[activeAutoCliSession]}
              onUpdateSession={handleUpdateAutoCliSession}
              onNewSession={(label) => {
                handleUpdateAutoCliSession({
                  ...makeEmptySession(
                    activeWorkspace.id,
                    label || 'Automatic CLI',
                    activeProviderId,
                    activeModel
                  ),
                  id: `sess_autocli_${activeWorkspace.id}`,
                });
              }}
              onSwitchSession={() => {}}
              onForkSession={() => {}}
              bridge={bridge}
              userSignedIn={Boolean(user)}
              mcpServers={mcpServers}
              onUpdateMcpServers={setMcpServers}
              runLogs={autoCliRuns}
              onSaveRunLog={handleSaveAutoCliRunLog}
              isActiveTab={mode === 'auto-cli'}
              onTabBadgeChange={setAutoCliBadge}
              externalBrainModelOverride={brainOverride}
              externalPipelineLaunch={pipelineLaunch}
              onToast={toast}
            />
          </ErrorBoundary>
          ) : mode === 'auto-cli' ? (
            renderDisabledFeature('Auto CLI')
          ) : null}
        </div>

        <div className={mode === 'anime-studio' ? 'h-full' : 'hidden'}>
          {allowedModes['anime-studio'] ? (
            <ErrorBoundary scope="Anime Studio" inline>
              <AnimeStudioView
                unifiedSnap={unifiedSnap}
                localWorkspacePath={activeWorkspace.localPath}
                onLaunchPipelineTemplate={(templateId) => {
                  if (!isModeAllowed('auto-cli', accountAccessStateRef.current, accountPermissionsRef.current)) {
                    toast('Auto CLI is disabled for your account by the LORD administrator.', 'error');
                    return;
                  }
                  setPipelineLaunch({ templateId, nonce: Date.now() });
                  navigateToMode('auto-cli');
                }}
                onToast={toast}
              />
            </ErrorBoundary>
          ) : mode === 'anime-studio' ? (
            renderDisabledFeature('Anime Studio')
          ) : null}
        </div>

        <div className={mode === 'projects' ? 'h-full' : 'hidden'}>
          {allowedModes.projects ? (
            <ErrorBoundary scope="Projects Workspace" inline>
              <ProjectsWorkspaceView
                unifiedSnap={unifiedSnap}
                userId={user?.uid}
                localWorkspacePath={activeWorkspace.localPath}
                workspaces={workspaces}
                activeWorkspace={activeWorkspace}
                onSelectWorkspace={(id) => setActiveWorkspaceId(id)}
                onOpenTerminal={() => navigateToMode('terminal')}
                onOpenLocalFolder={() => setLocalFolderModal({ open: true, mode: 'workspace' })}
                onLaunchPipelineTemplate={(templateId) => {
                  if (!isModeAllowed('auto-cli', accountAccessStateRef.current, accountPermissionsRef.current)) {
                    toast('Auto CLI is disabled for your account by the LORD administrator.', 'error');
                    return;
                  }
                  setPipelineLaunch({ templateId, nonce: Date.now() });
                  navigateToMode('auto-cli');
                }}
                onOpenAnimeStudio={() => navigateToMode('anime-studio')}
                onToast={toast}
              />
            </ErrorBoundary>
          ) : mode === 'projects' ? (
            renderDisabledFeature('Projects')
          ) : null}
        </div>

        {mode === 'chat' && (
          <ErrorBoundary scope="Multi-AI Chat" inline>
            <React.Suspense fallback={<TabLoadingFallback label="Multi-AI Chat" />}>
              <MultiAIChat
                providers={providers}
                statuses={statuses}
                threads={chats}
                activeThreadId={activeChatId}
                onSelectThread={setActiveChatId}
                onUpdateThreads={handleUpdateChats}
                onStreamingThreadChange={(tid) => {
                  streamingChatThreadIdRef.current = tid;
                }}
                onSyncProvider={(pid) => handleSyncProviderModels(pid)}
                syncingProviderId={syncingProviderId}
                onOpenSettings={openSettingsFor}
                onSendCodeToTerminal={(code, lang) => {
                  if (!isModeAllowed('terminal', accountAccessStateRef.current, accountPermissionsRef.current)) {
                    toast('Terminal is disabled for your account by the LORD administrator.', 'error');
                    return;
                  }
                  setPendingTerminalSnippet(`Apply or review this ${lang || ''} snippet:\n\`\`\`${lang || ''}\n${code}\n\`\`\``);
                  navigateToMode('terminal');
                }}
                bridge={bridge}
                prefillPrompt={prefillChatPrompt}
                onClearPrefill={() => setPrefillChatPrompt(null)}
                onToast={toast}
              />
            </React.Suspense>
          </ErrorBoundary>
        )}

        {mode === 'arena' &&
          (allowedModes.arena ? (
            <ErrorBoundary scope="Compare Arena" inline>
              <React.Suspense fallback={<TabLoadingFallback label="Compare Arena" />}>
                <CompareArena
                  providers={providers}
                  statuses={statuses}
                  runs={runs}
                  onSaveRun={handleSaveComparisonRun}
                  onSyncProvider={(pid) => handleSyncProviderModels(pid)}
                  syncingProviderId={syncingProviderId}
                  onOpenSettings={openSettingsFor}
                  onContinueInChat={(text) => {
                    setPrefillChatPrompt(`Continue and refine this solution:\n\n${text.slice(0, 3000)}`);
                    navigateToMode('chat');
                  }}
                  onApplyToWorkspace={(code, lang) => {
                    if (!isModeAllowed('terminal', accountAccessStateRef.current, accountPermissionsRef.current)) {
                      toast('Terminal is disabled for your account by the LORD administrator.', 'error');
                      return;
                    }
                    setPendingTerminalSnippet(`Apply this code to the workspace:\n\`\`\`${lang || ''}\n${code}\n\`\`\``);
                    navigateToMode('terminal');
                  }}
                  bridge={bridge}
                  prefillPrompt={prefillArenaPrompt}
                  onClearPrefill={() => setPrefillArenaPrompt(null)}
                  onToast={toast}
                />
              </React.Suspense>
            </ErrorBoundary>
          ) : (
            renderDisabledFeature('Compare Arena')
          ))}

        {mode === 'library' && (
          <ErrorBoundary scope="Prompt Library" inline>
            <React.Suspense fallback={<TabLoadingFallback label="Prompt Library" />}>
              <PromptLibrary
                prompts={prompts}
                onUpdatePrompts={handleUpdatePrompts}
                onRunInArena={(text) => {
                  if (!isModeAllowed('arena', accountAccessStateRef.current, accountPermissionsRef.current)) {
                    toast('Compare Arena is disabled for your account by the LORD administrator.', 'error');
                    return;
                  }
                  setPrefillArenaPrompt(text);
                  navigateToMode('arena');
                }}
                onRunInChat={(text) => {
                  setPrefillChatPrompt(text);
                  navigateToMode('chat');
                }}
                onRunInTerminal={(text) => {
                  if (!isModeAllowed('terminal', accountAccessStateRef.current, accountPermissionsRef.current)) {
                    toast('Terminal is disabled for your account by the LORD administrator.', 'error');
                    return;
                  }
                  setPendingTerminalSnippet(text);
                  navigateToMode('terminal');
                }}
                providers={providers}
                statuses={statuses}
                bridge={bridge}
                onSyncProvider={(pid) => handleSyncProviderModels(pid)}
                syncingProviderId={syncingProviderId}
                onOpenSettings={openSettingsFor}
                onToast={toast}
              />
            </React.Suspense>
          </ErrorBoundary>
        )}

        {mode === 'settings' && (
          <ErrorBoundary scope="Settings" inline>
            <React.Suspense fallback={<TabLoadingFallback label="Settings" />}>
              <SettingsView
                providers={providers}
                onUpdateProvider={handleUpdateProvider}
                theme={theme}
                onSetTheme={setTheme}
                onToggleTheme={toggleTheme}
                geminiPool={geminiPool}
                onUpdateGeminiPool={handleUpdateGeminiPool}
                aiRouter={aiRouter}
                onUpdateAiRouter={handleUpdateAiRouter}
                onClearAllKeys={handleClearAllKeys}
                onExportSettings={handleExportSettings}
                statuses={statuses}
                onUpdateStatus={(id, st) => setStatuses((prev) => ({ ...prev, [id]: st }))}
                onClearStatusError={(id) =>
                  setStatuses((prev) => {
                    const cur = prev[id];
                    if (!cur || (!cur.error && !cur.diagnostic)) return prev;
                    return { ...prev, [id]: { ...cur, error: undefined, diagnostic: undefined } };
                  })
                }
                bridge={bridge}
                onUpdateBridge={setBridge}
                syncKeysOptIn={syncKeysOptIn}
                onToggleSyncKeys={(val) => {
                  if (val && (cloudSyncDisabled || vaultDisabled)) {
                    toast('Cloud Key Vault sync is disabled for your account by the LORD administrator.', 'error');
                    return;
                  }
                  setSyncKeysOptIn(val);
                  setSyncCategories((prev) => ({ ...prev, keys: val }));
                  persistProviders(providers, val);
                  toast(
                    val
                      ? 'Enabled encrypted multi-device key vault sync.'
                      : 'Disabled cloud key sync (keys stay encrypted in browser only).',
                    'info'
                  );
                }}
                highlightProvider={highlightProvider}
                userEmail={user?.email || null}
                adminAccountProps={
                  user
                    ? {
                        currentUser: user,
                        accessState: accountAccessState,
                        permissions: accountPermissions,
                        onUserUpdated: (updated) => setUser(updated),
                        onToast: toast,
                      }
                    : undefined
                }
                cloudSyncProps={{
                  userEmail: user?.email || null,
                  userUid: user?.uid || null,
                  emailVerified: Boolean(user?.emailVerified),
                  syncState,
                  syncError,
                  lastSyncedAt,
                  autoSyncEnabled: cloudSyncDisabled ? false : autoSyncEnabled,
                  onToggleAutoSync: (val: boolean) => {
                    if (cloudSyncDisabled) {
                      toast('Cloud Sync is disabled for your account by the LORD administrator.', 'error');
                      return;
                    }
                    setAutoSyncEnabled(val);
                  },
                  categories: syncCategories,
                  onToggleCategory: (key: SyncCategoryKey, val: boolean) => {
                    if (cloudSyncDisabled || (key === 'keys' && vaultDisabled)) {
                      toast('That sync category is disabled by your administrator.', 'error');
                      return;
                    }
                    setSyncCategories((prev) => ({ ...prev, [key]: val }));
                    if (key === 'keys') setSyncKeysOptIn(val);
                  },
                  cloudSyncDisabled,
                  vaultDisabled,
                  vaultStatus,
                  vaultPassphraseSet: Boolean(vaultPassphrase),
                  credentialPersistenceMode,
                  legacyLocalVaultDetected,
                  legacyMigrationPendingConfirm,
                  onLoadLegacyLocalVault: handleLoadLegacyLocalVault,
                  onConfirmLegacyMigration: handleConfirmLegacyMigration,
                  localPassphraseNeedsUnlock,
                  localVaultError,
                  onUnlockLocalPassphrase: handleUnlockLocalPassphrase,
                  onSaveVaultPassphrase: (p: string) => {
                    const clean = p.trim();
                    if (clean.length < MIN_VAULT_PASSPHRASE_LENGTH) {
                      toast(`Passphrase must be at least ${MIN_VAULT_PASSPHRASE_LENGTH} characters.`, 'error');
                      return;
                    }
                    setVaultPassphrase(clean);
                    vaultPassphraseRef.current = clean;
                    setLocalVaultError(null);
                    setCredentialPersistenceMode('passphrase_encrypted');
                    persistProviders(providersRef.current, syncKeysOptInRef.current, geminiPoolRef.current, aiRouterRef.current);
                    toast('Vault Passphrase active — keys will be encrypted at rest locally (passphrase stays in session memory).', 'success');
                  },
                  onClearVaultPassphrase: () => {
                    setVaultPassphrase('');
                    vaultPassphraseRef.current = '';
                    setCredentialPersistenceMode(
                      user?.emailVerified && syncKeysOptInRef.current && vaultStatus?.persistentMasterKey
                        ? 'server_vault'
                        : 'session_only'
                    );
                    toast('Cleared Vault Passphrase from session memory. Future unsynced changes stay session-only.', 'info');
                  },
                  needsPassphraseUnlock,
                  onUnlockCloudVault: handleUnlockCloudVault,
                  devices,
                  currentDeviceId: currentDevice.id,
                  onRevokeDevice: handleRevokeDevice,
                  keyPoolMeta,
                  conflicts: syncConflicts,
                  backups,
                  onCreateBackup: handleCreateBackup,
                  onRestoreBackup: handleRestoreBackup,
                  migrationSummary,
                  onConfirmMigrateAll: async (includeSecrets: boolean, pass?: string) => {
                    if (pass) {
                      setVaultPassphrase(pass);
                      vaultPassphraseRef.current = pass;
                    }
                    if (includeSecrets) {
                      setSyncKeysOptIn(true);
                      setSyncCategories((prev) => ({ ...prev, keys: true }));
                    }
                    await handleCloudSyncNow({ includeSecrets, passphraseOverride: pass });
                    setMigrationSummary(null);
                  },
                  onDismissMigration: () => setMigrationSummary(null),
                  onSyncNow: () => handleCloudSyncNow(),
                  onSignIn: handleGoogleSignIn,
                  onDeleteCloudData: handleDeleteCloudData,
                  totalSyncedRecords:
                    prompts.length + chats.length + runs.length + workspaces.length + keyPoolMeta.length,
                  offlineQueueCount,
                }}
                onToast={toast}
              />
            </React.Suspense>
          </ErrorBoundary>
        )}
      </main>
      </div>

      {localFolderModal.open && (
        <React.Suspense fallback={null}>
          <LocalFolderModal
            open={localFolderModal.open}
            mode={localFolderModal.mode}
            bridge={bridge}
            initialPath={activeWorkspace.source === 'local' ? activeWorkspace.localPath : bridge.cwd}
            onClose={() => setLocalFolderModal((prev) => ({ ...prev, open: false }))}
            onSelectFolder={handleOpenLocalFolderSelected}
            onApprovedRootsChange={(roots) =>
              setBridge((prev) => ({ ...prev, approvedRoots: roots }))
            }
            onOpenSettings={() => openSettingsFor(undefined)}
            onToast={(msg, tone) =>
              toast(msg, tone === 'ok' ? 'success' : tone === 'err' ? 'error' : 'info')
            }
          />
        </React.Suspense>
      )}

      {commandPaletteOpen && (
        <React.Suspense fallback={null}>
          <CommandPalette
            open={commandPaletteOpen}
            onClose={() => setCommandPaletteOpen(false)}
            workspaces={workspaces}
            providers={providers}
            allowedModes={allowedModes}
            onSelectMode={navigateToMode}
            onSelectWorkspace={(wid) => {
              setActiveWorkspaceId(wid);
              if (isModeAllowed('terminal', accountAccessStateRef.current, accountPermissionsRef.current)) {
                navigateToMode('terminal');
              }
            }}
            onOpenLocalFolder={() => setLocalFolderModal({ open: true, mode: 'workspace' })}
            onSelectModel={handleSelectProviderModel}
            onRunSlashCommand={(cmd) => {
              if (!isModeAllowed('terminal', accountAccessStateRef.current, accountPermissionsRef.current)) {
                toast('Terminal is disabled for your account by the LORD administrator.', 'error');
                return;
              }
              setPendingTerminalSnippet(cmd);
              navigateToMode('terminal');
            }}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            onOpenDiagnostics={() => {
              setMode('settings');
              setTimeout(() => {
                document.getElementById('diagnostics-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }, 150);
            }}
          />
        </React.Suspense>
      )}

      <KeyboardShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      <ToastHost
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((x) => x.id !== id))}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <StudioApp />
    </ErrorBoundary>
  );
}
