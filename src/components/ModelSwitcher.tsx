import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  RefreshCw,
  Search,
  Settings,
  Wrench,
  X,
} from 'lucide-react';
import {
  AiRouterConfig,
  BridgeConfig,
  GeminiKeyPoolConfig,
  ModelCatalogEntry,
  ProviderConfig,
  ProviderId,
  ProviderStatus,
  RouterProviderId,
} from '../shared/types';
import { getAuthModeBadge, isProviderReady, sanitizeApiKey } from '../lib/urlUtils';
import {
  getFreeWebDefaultLabel,
  getFreeWebDefaultModelId,
  isFreeWebProvider,
} from '../lib/webLauncher';
import { PortalPopover } from './PortalPopover';
import { getPoolSummary } from '../lib/geminiKeyPool';
import { getGlobalGeminiPool, subscribeGeminiPool } from '../lib/geminiPoolStore';
import {
  extractGeminiPoolFromRouter,
  formatRouterModelValue,
  getRouterStatusSummary,
  parseRouterTarget,
} from '../lib/aiRouter';
import {
  getCachedProviderFreeCatalog,
  getCachedRouterModels,
  getGlobalAiRouter,
  setCachedProviderFreeCatalog,
  setCachedRouterModels,
  subscribeAiRouter,
  updateGlobalAiRouter,
} from '../lib/aiRouterStore';
import { getRouterPreset } from '../lib/routerProviders';
import {
  isFreeOnlyLockEnabled,
  isModelAllowedUnderFreeLock,
  normalizeHealthKey,
  syncProviderFreeCatalog,
} from '../lib/freeCatalogEngine';
import { fetchRouterEntryModels } from '../lib/llmClient';

export interface ModelSwitcherSharedProps {
  providers: ProviderConfig[];
  statuses?: Record<string, ProviderStatus>;
  bridge: BridgeConfig;
  activeProviderId: ProviderId;
  activeModel: string;
  onSelect: (providerId: ProviderId, model: string) => void;
  onSyncProvider?: (providerId: ProviderId) => Promise<void> | void;
  syncingProviderId?: ProviderId | null;
  onOpenSettings?: (providerId: ProviderId) => void;
  allowedProviders?: ProviderId[];
}

export interface ModelSwitcherProps extends ModelSwitcherSharedProps {
  placement?: 'bottom-end' | 'bottom-start' | 'top-start' | 'top-end';
  compact?: boolean;
  labelPrefix?: string;
  latencyMs?: number;
  singleProviderOnly?: ProviderId;
  defaultOpen?: boolean;
  className?: string;
  buttonClassName?: string;
  ariaLabel?: string;
}

const ORDERED_PROVIDER_IDS: ProviderId[] = ['router', 'gemini', 'freellmapi', 'ollama', 'claude', 'openai'];

function formatContextWindow(tokens?: number): string | null {
  if (!tokens || tokens <= 0) return null;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  if (tokens % 1024 === 0 && tokens >= 1024) return `${tokens / 1024}k`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return String(tokens);
}

export function getProviderDotState(
  p: ProviderConfig,
  status: ProviderStatus | undefined,
  bridge: BridgeConfig,
  pool?: GeminiKeyPoolConfig,
  modelId?: string,
  router?: AiRouterConfig
): { tone: 'green' | 'amber' | 'gray'; label: string } {
  if (p.id === 'router') {
    const rt = router ?? getGlobalAiRouter();
    const st = getRouterStatusSummary(rt);
    if (st.enabledCount === 0) {
      return rt.autoFallbackToFreeLlm || rt.autoFallbackToOllama
        ? { tone: 'amber', label: 'Fallback only' }
        : { tone: 'amber', label: 'No routes yet' };
    }
    if (st.readyCount === 0) return { tone: 'gray', label: st.summaryPill };
    return {
      tone: st.readyCount < st.enabledCount ? 'amber' : 'green',
      label: st.summaryPill,
    };
  }
  if (p.id === 'gemini') {
    if (pool && pool.keys.length > 0) {
      const summary = getPoolSummary(pool, Date.now(), modelId);
      if (summary.enabled === 0) return { tone: 'amber', label: 'All keys disabled' };
      if (summary.usable === 0) return { tone: 'gray', label: summary.badgeText };
      return {
        tone: summary.usable < summary.enabled ? 'amber' : 'green',
        label: summary.activeKeyNumber ? `Key #${summary.activeKeyNumber} · ${summary.badgeText}` : summary.badgeText,
      };
    }
    const hasKey = Boolean(sanitizeApiKey(p.apiKey));
    if (!hasKey) return { tone: 'amber', label: 'Not Connected (Needs Own Key)' };
    if (status?.healthy === false) return { tone: 'gray', label: 'Key invalid / unreachable' };
    if (status?.healthy) return { tone: 'green', label: 'Own Key Verified' };
    return { tone: 'green', label: 'Own Key' };
  }
  if (isFreeWebProvider(p)) {
    return { tone: 'green', label: 'Free Web (Launch & Paste)' };
  }
  if (p.id === 'freellmapi' || p.id === 'ollama') {
    if (status?.healthy === false && status.error) {
      const errLow = status.error.toLowerCase();
      if (/\b401\b|\b403\b|api key.*missing|api key.*rejected|authentication/i.test(errLow)) {
        return { tone: 'amber', label: 'Auth error' };
      }
      if (/\b404\b|not found/i.test(errLow)) {
        return { tone: 'amber', label: 'URL / 404' };
      }
      if (/cloud preview|server proxy cannot reach|loopback/i.test(errLow)) {
        return { tone: 'amber', label: 'Local / Bridge' };
      }
      return { tone: 'gray', label: 'Unreachable' };
    }
    if (status?.healthy || (p.modelsSynced && p.models.length > (p.id === 'freellmapi' ? 1 : 0))) {
      return { tone: 'green', label: 'Connected' };
    }
    if (!bridge.connected && p.transport === 'bridge') {
      return { tone: 'amber', label: 'Connect bridge' };
    }
    return { tone: 'amber', label: 'Click Sync Models' };
  }
  if (p.id === 'claude') {
    if (p.authMode === 'claude-cli') {
      if (bridge.connected && bridge.claudeCliAvailable) return { tone: 'green', label: 'CLI ready' };
      if (bridge.connected && !bridge.claudeCliAvailable) return { tone: 'gray', label: 'CLI missing' };
      return { tone: 'amber', label: 'Connect bridge' };
    }
    if (status?.healthy === false && status.error) return { tone: 'gray', label: 'Unreachable' };
    if (sanitizeApiKey(p.apiKey)) return { tone: 'green', label: 'Key configured' };
    return { tone: 'amber', label: 'Needs key' };
  }
  if (p.id === 'openai') {
    if (p.authMode === 'chatgpt-pkce') {
      return p.pkce?.connected
        ? { tone: 'green', label: 'PKCE connected' }
        : { tone: 'amber', label: 'Sign in needed' };
    }
    if (status?.healthy === false && status.error) return { tone: 'gray', label: 'Unreachable' };
    if (sanitizeApiKey(p.apiKey)) return { tone: 'green', label: 'Key configured' };
    return { tone: 'amber', label: 'Needs key' };
  }
  return isProviderReady(p, bridge.connected)
    ? { tone: 'green', label: 'Ready' }
    : { tone: 'amber', label: 'Configure' };
}

function buildSectionCatalog(p: ProviderConfig): ModelCatalogEntry[] {
  if (isFreeWebProvider(p)) {
    const webId = getFreeWebDefaultModelId(p.id);
    const webLabel = `${getFreeWebDefaultLabel(p.id)} (Launch & Paste)`;
    const extras = (p.models || []).filter((id) => id && id !== webId);
    return [
      { id: webId, label: webLabel, available: true },
      ...extras.map((id) => ({ id, available: true })),
    ];
  }

  if (p.modelCatalog && p.modelCatalog.length > 0) {
    if (p.id === 'freellmapi') {
      const existingAuto = p.modelCatalog.find((c) => c.id === 'auto');
      const rest = p.modelCatalog.filter((c) => c.id !== 'auto');
      const autoEntry: ModelCatalogEntry = existingAuto
        ? { ...existingAuto, contextWindow: undefined, label: existingAuto.label || 'Auto Router (provider-managed)' }
        : { id: 'auto', label: 'Auto Router (provider-managed)', available: true, contextWindow: undefined };
      return [autoEntry, ...rest];
    }
    return p.modelCatalog;
  }

  const ids = Array.from(
    new Set([
      ...(p.id === 'freellmapi' ? ['auto'] : []),
      ...(p.models || []),
      ...(p.defaultModel ? [p.defaultModel] : []),
    ])
  ).filter(Boolean);

  return ids.map((id) => ({
    id,
    label: p.id === 'freellmapi' && id === 'auto' ? 'Auto Router' : undefined,
    available:
      p.id === 'gemini'
        ? Boolean(sanitizeApiKey(p.apiKey))
        : p.id === 'freellmapi' && id === 'auto'
        ? true
        : undefined,
  }));
}

function shortProviderLabel(p: ProviderConfig): string {
  switch (p.id) {
    case 'router':
      return 'AI Router · Auto';
    case 'gemini':
      return 'Gemini (Google)';
    case 'freellmapi':
      return 'FreeLLMAPI';
    case 'ollama':
      return 'Ollama (Local)';
    case 'claude':
      return 'Claude';
    case 'openai':
      return 'GPT / OpenAI';
    default:
      return p.label;
  }
}

export interface ModelSwitcherPanelProps extends ModelSwitcherSharedProps {
  singleProviderOnly?: ProviderId;
  initialShowUnavailable?: boolean;
  onClose?: () => void;
  title?: string;
}

export const ModelSwitcherPanel: React.FC<ModelSwitcherPanelProps> = ({
  providers,
  statuses = {},
  bridge,
  activeProviderId,
  activeModel,
  onSelect,
  onSyncProvider,
  syncingProviderId,
  onOpenSettings,
  allowedProviders,
  singleProviderOnly,
  initialShowUnavailable = false,
  onClose,
  title = 'All Models',
}) => {
  const [query, setQuery] = useState('');
  const [showUnavailable, setShowUnavailable] = useState(initialShowUnavailable);
  const [customProvider, setCustomProvider] = useState<ProviderId>(singleProviderOnly || activeProviderId);
  const [customModel, setCustomModel] = useState('');
  const [poolState, setPoolState] = useState<GeminiKeyPoolConfig>(() => getGlobalGeminiPool());
  const [routerState, setRouterState] = useState<AiRouterConfig>(() => getGlobalAiRouter());
  const [flyoutProvider, setFlyoutProvider] = useState<RouterProviderId | null>(null);
  const [flyoutAnchorRect, setFlyoutAnchorRect] = useState<{ top: number; right: number; left: number } | null>(null);
  const [flyoutQuery, setFlyoutQuery] = useState('');
  const [flyoutCustomModel, setFlyoutCustomModel] = useState('');
  const [syncingFlyoutProvider, setSyncingFlyoutProvider] = useState<RouterProviderId | null>(null);
  const [flyoutCacheTick, setFlyoutCacheTick] = useState(0);
  const [flyoutError, setFlyoutError] = useState<string | null>(null);
  const [isNarrowScreen, setIsNarrowScreen] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 720
  );
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const flyoutHoverTimerRef = useRef<number | null>(null);

  useEffect(() => {
    searchRef.current?.focus();
    const unsubGem = subscribeGeminiPool(setPoolState);
    const unsubRt = subscribeAiRouter(setRouterState);
    const handleResize = () => {
      setIsNarrowScreen(window.innerWidth < 720);
    };
    window.addEventListener('resize', handleResize);
    return () => {
      unsubGem();
      unsubRt();
      window.removeEventListener('resize', handleResize);
      if (flyoutHoverTimerRef.current) window.clearTimeout(flyoutHoverTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (flyoutProvider && !routerState.entries.some((e) => e.enabled && e.providerId === flyoutProvider)) {
      setFlyoutProvider(null);
    }
  }, [flyoutProvider, routerState.entries]);

  const effectiveGeminiPool = useMemo(() => {
    const hasRouterGemini = routerState.entries.some((e) => e.providerId === 'gemini');
    return hasRouterGemini ? extractGeminiPoolFromRouter(routerState) : poolState;
  }, [routerState, poolState]);

  const parsedActiveRouter = useMemo(
    () => (activeProviderId === 'router' ? parseRouterTarget(activeModel) : null),
    [activeProviderId, activeModel]
  );

  const openFlyoutFor = useCallback((pid: RouterProviderId, rowEl?: HTMLElement | null) => {
    if (flyoutHoverTimerRef.current) {
      window.clearTimeout(flyoutHoverTimerRef.current);
      flyoutHoverTimerRef.current = null;
    }
    setFlyoutProvider((prev) => {
      if (prev !== pid) {
        setFlyoutQuery('');
        setFlyoutCustomModel('');
        setFlyoutError(null);
      }
      return pid;
    });
    const rectSource = panelRef.current || rowEl;
    if (rectSource) {
      const r = rectSource.getBoundingClientRect();
      const rowTop = rowEl ? rowEl.getBoundingClientRect().top : r.top;
      setFlyoutAnchorRect({ top: Math.max(12, Math.min(rowTop - 16, window.innerHeight - 360)), right: r.right, left: r.left });
    }
  }, []);

  const scheduleCloseFlyout = useCallback(() => {
    if (flyoutHoverTimerRef.current) window.clearTimeout(flyoutHoverTimerRef.current);
    flyoutHoverTimerRef.current = window.setTimeout(() => {
      setFlyoutProvider(null);
    }, 180);
  }, []);

  const cancelCloseFlyout = useCallback(() => {
    if (flyoutHoverTimerRef.current) {
      window.clearTimeout(flyoutHoverTimerRef.current);
      flyoutHoverTimerRef.current = null;
    }
  }, []);

  const handleRefreshFlyoutModels = useCallback(
    async (pid: RouterProviderId) => {
      const candidate =
        routerState.entries.find((e) => e.providerId === pid && e.enabled && e.apiKey?.trim()) ||
        routerState.entries.find((e) => e.providerId === pid && e.enabled);
      if (!candidate && pid !== 'openrouter' && pid !== 'kilo') {
        setFlyoutError(`No enabled key found for ${getRouterPreset(pid).shortName}.`);
        return;
      }
      setSyncingFlyoutProvider(pid);
      setFlyoutError(null);
      try {
        if (pid !== 'custom') {
          const catalog = await syncProviderFreeCatalog(pid, candidate, {
            existingCatalog: routerState.providerCatalogs?.[pid],
            healthCache: routerState.modelHealthCache,
            force: true,
          });
          setCachedProviderFreeCatalog(catalog);
          updateGlobalAiRouter(
            (prev) => ({
              ...prev,
              providerCatalogs: {
                ...(prev.providerCatalogs || {}),
                [pid]: catalog,
              },
            }),
            true,
            false
          );
          if (catalog.lastError) {
            setFlyoutError(`Using cached list: ${catalog.lastError}`);
          }
          setFlyoutCacheTick((t) => t + 1);
          return;
        }
        if (!candidate) return;
        const res = await fetchRouterEntryModels(candidate, { bridge });
        if (!res.ok) {
          setFlyoutError(res.error || 'Could not fetch models.');
          return;
        }
        if (res.models.length > 0) {
          setCachedRouterModels(pid, res.models);
          setFlyoutCacheTick((t) => t + 1);
        } else {
          setFlyoutError('Provider returned an empty model list.');
        }
      } finally {
        setSyncingFlyoutProvider(null);
      }
    },
    [routerState.entries, routerState.providerCatalogs, routerState.modelHealthCache, bridge]
  );

  const freeOnlyLock = isFreeOnlyLockEnabled(routerState);

  const flyoutData = useMemo(() => {
    if (!flyoutProvider) return null;
    const preset = getRouterPreset(flyoutProvider);
    const poolSummary = getRouterStatusSummary(routerState, { filterProviderId: flyoutProvider });
    const liveCatalog =
      routerState.providerCatalogs?.[flyoutProvider] || getCachedProviderFreeCatalog(flyoutProvider);
    const catalogMetaById = new Map(
      (liveCatalog?.models || []).map((m) => [m.id, m])
    );
    const routeModels = routerState.entries
      .filter((e) => e.providerId === flyoutProvider)
      .flatMap((e) => [e.defaultModel, ...(e.models || [])]);
    const cachedModels = getCachedRouterModels(flyoutProvider);
    void flyoutCacheTick;
    const rawAllModels = Array.from(
      new Set([
        ...(liveCatalog?.models.map((m) => m.id) || []),
        ...preset.suggestedModels,
        ...cachedModels,
        ...routeModels,
      ].map((m) => (m || '').trim()).filter((m) => Boolean(m) && m.toLowerCase() !== 'auto'))
    );
    let paidHiddenCount = liveCatalog?.paidBlockedCount || 0;
    const allowedModels = freeOnlyLock
      ? rawAllModels.filter((m) => {
          const check = isModelAllowedUnderFreeLock(flyoutProvider, m, {
            catalog: liveCatalog,
            healthCache: routerState.modelHealthCache,
            entry: routerState.entries.find((e) => e.providerId === flyoutProvider),
            allowCuratedFallback: true,
          });
          if (!check.allowed) {
            paidHiddenCount++;
            return false;
          }
          return true;
        })
      : rawAllModels;
    const fq = flyoutQuery.trim().toLowerCase();
    const filteredModels = fq ? allowedModels.filter((m) => m.toLowerCase().includes(fq)) : allowedModels;
    return { preset, poolSummary, allModels: allowedModels, filteredModels, catalogMetaById, paidHiddenCount };
  }, [flyoutProvider, routerState, flyoutQuery, flyoutCacheTick, freeOnlyLock]);

  const orderedProviders = useMemo(() => {
    const base = singleProviderOnly
      ? providers.filter((p) => p.id === singleProviderOnly)
      : [
          ...ORDERED_PROVIDER_IDS.map((id) => providers.find((p) => p.id === id)).filter(
            (x): x is ProviderConfig => Boolean(x)
          ),
          ...providers.filter((p) => !ORDERED_PROVIDER_IDS.includes(p.id)),
        ];
    return allowedProviders ? base.filter((p) => allowedProviders.includes(p.id)) : base;
  }, [providers, singleProviderOnly, allowedProviders]);

  const q = query.trim().toLowerCase();

  const totalUnavailableCount = useMemo(() => {
    let count = 0;
    for (const p of orderedProviders) {
      for (const entry of buildSectionCatalog(p)) {
        if (entry.available === false) count++;
      }
    }
    return count;
  }, [orderedProviders]);

  const applyCustomModel = (e: React.FormEvent) => {
    e.preventDefault();
    const id = customModel.trim() || query.trim();
    if (!id) return;
    onSelect(customProvider, id);
    setCustomModel('');
    onClose?.();
  };

  const renderFlyoutBody = () => {
    if (!flyoutProvider || !flyoutData) return null;
    const { preset, poolSummary, filteredModels } = flyoutData;
    const isAutoPoolSelected =
      parsedActiveRouter?.mode === 'provider' && parsedActiveRouter.filterProviderId === flyoutProvider;
    const isSyncing = syncingFlyoutProvider === flyoutProvider;

    return (
      <div className="flex h-full flex-col">
        <div className="border-b border-tc-border bg-tc-surface p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {isNarrowScreen && (
                <button
                  type="button"
                  onClick={() => setFlyoutProvider(null)}
                  className="rounded p-0.5 text-tc-muted hover:bg-tc-elevated hover:text-tc-text"
                  aria-label="Back to providers"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                </button>
              )}
              <span className="truncate text-[11px] font-semibold text-tc-text">
                {preset.shortName} Pool · {poolSummary.readyCount}/{poolSummary.enabledCount} ready
              </span>
            </div>
            <button
              type="button"
              onClick={() => handleRefreshFlyoutModels(flyoutProvider)}
              disabled={isSyncing}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-[10px] text-tc-text-2 hover:border-emerald-500/50 disabled:opacity-50"
            >
              {isSyncing ? <Loader2 className="h-2.5 w-2.5 animate-spin text-emerald-700 dark:text-emerald-400" /> : <RefreshCw className="h-2.5 w-2.5 text-emerald-700 dark:text-emerald-400" />}
              <span>Refresh</span>
            </button>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-tc-subtle" />
            <input
              type="text"
              value={flyoutQuery}
              onChange={(e) => setFlyoutQuery(e.target.value)}
              placeholder={`Search ${preset.shortName} models…`}
              aria-label={`Search ${preset.shortName} models`}
              className="w-full rounded border border-tc-border bg-tc-canvas py-1 pl-7 pr-2 font-mono text-[10.5px] text-tc-text placeholder:text-tc-subtle focus:border-emerald-500 focus:outline-none"
            />
          </div>
          {flyoutError && (
            <div className="rounded border border-red-500/30 bg-red-500/10 px-2 py-1 text-[10px] text-red-800 dark:text-red-200">
              {flyoutError}
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1.5 space-y-0.5">
          {/* Pinned Auto (Best Free) */}
          <button
            type="button"
            onClick={() => {
              onSelect('router', flyoutProvider);
              onClose?.();
            }}
            className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left transition-colors ${
              isAutoPoolSelected
                ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                : 'border border-sky-500/20 bg-sky-500/[0.06] text-sky-800 dark:text-sky-100 hover:bg-sky-500/12'
            }`}
          >
            <div className="min-w-0">
              <div className="font-mono text-[11px] font-medium">
                {freeOnlyLock ? 'Auto (Best Free)' : 'Auto / Pool Default'}
              </div>
              <div className="text-[9.5px] text-tc-muted">
                Rotate across all {poolSummary.enabledCount} {preset.shortName} key{poolSummary.enabledCount === 1 ? '' : 's'}
              </div>
            </div>
            {isAutoPoolSelected && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />}
          </button>

          <div className="flex items-center justify-between gap-1 px-2 pt-2 pb-1">
            <span className="font-mono text-[9px] uppercase tracking-wider text-tc-subtle">
              {freeOnlyLock ? `Verified Free (${filteredModels.length})` : `Specific Models (${filteredModels.length})`}
            </span>
            {freeOnlyLock && flyoutData.paidHiddenCount > 0 && (
              <span className="font-mono text-[8.5px] text-amber-700 dark:text-amber-300/80">
                {flyoutData.paidHiddenCount} paid hidden
              </span>
            )}
          </div>

          {filteredModels.length === 0 ? (
            <div className="px-2 py-3 text-center text-[10.5px] text-tc-subtle">
              No models match "{flyoutQuery}".
            </div>
          ) : (
            filteredModels.slice(0, 120).map((mId) => {
              const targetVal = formatRouterModelValue(flyoutProvider, mId);
              const selected =
                parsedActiveRouter?.mode === 'provider-model' &&
                parsedActiveRouter.filterProviderId === flyoutProvider &&
                parsedActiveRouter.pinnedModelId === mId;
              const mSum = getRouterStatusSummary(routerState, {
                filterProviderId: flyoutProvider,
                targetModelId: mId,
              });
              const meta = flyoutData.catalogMetaById.get(mId);
              const health = routerState.modelHealthCache?.[normalizeHealthKey(flyoutProvider, mId)];
              return (
                <button
                  key={mId}
                  type="button"
                  onClick={() => {
                    onSelect('router', targetVal);
                    onClose?.();
                  }}
                  className={`flex w-full items-center gap-1 rounded px-2 py-1.5 text-left transition-colors ${
                    selected
                      ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                      : 'text-tc-text-2 hover:bg-tc-surface'
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-[10.5px]">{mId}</span>
                  {(meta?.verifiedFree || freeOnlyLock) && (
                    <span className="shrink-0 rounded border border-emerald-500/30 bg-emerald-500/10 px-1 py-0.2 font-mono text-[8px] text-emerald-700 dark:text-emerald-300">
                      Free
                    </span>
                  )}
                  {meta?.supportsTools && (
                    <span
                      className="inline-flex shrink-0 items-center rounded border border-sky-500/30 bg-sky-500/10 px-1 py-0.2 font-mono text-[8px] text-sky-700 dark:text-sky-300"
                      title="Supports tool calling"
                    >
                      Tools
                    </span>
                  )}
                  {health?.ewmaLatencyMs !== undefined && (
                    <span className="shrink-0 font-mono text-[8.5px] text-tc-muted tabular-nums">
                      {health.ewmaLatencyMs}ms
                    </span>
                  )}
                  <span
                    className={`shrink-0 rounded border px-1 py-0.2 font-mono text-[8.5px] tabular-nums ${
                      mSum.readyCount === 0
                        ? 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300'
                        : mSum.readyCount < mSum.enabledCount
                        ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    {mSum.readyCount}/{mSum.enabledCount}
                  </span>
                  {selected && <Check className="h-3 w-3 shrink-0 text-emerald-700 dark:text-emerald-400" />}
                </button>
              );
            })
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = flyoutCustomModel.trim();
            if (!trimmed) return;
            onSelect('router', formatRouterModelValue(flyoutProvider, trimmed));
            setFlyoutCustomModel('');
            onClose?.();
          }}
          className="border-t border-tc-border bg-tc-surface p-2 flex items-center gap-1.5"
        >
          <input
            type="text"
            value={flyoutCustomModel}
            onChange={(e) => setFlyoutCustomModel(e.target.value)}
            placeholder="Custom model ID…"
            aria-label="Custom specific model ID"
            className="min-w-0 flex-1 rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[10.5px] text-tc-text placeholder:text-tc-subtle focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!flyoutCustomModel.trim()}
            className="rounded bg-emerald-500 px-2.5 py-1 text-[10.5px] font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-40 whitespace-nowrap"
          >
            Use
          </button>
        </form>
      </div>
    );
  };

  const renderDesktopFlyout = () => {
    if (!flyoutProvider || !flyoutData || isNarrowScreen || !flyoutAnchorRect || typeof document === 'undefined') {
      return null;
    }
    const flyoutWidth = 300;
    const gap = 8;
    const margin = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const fitsRight = flyoutAnchorRect.right + gap + flyoutWidth <= vw - margin;
    const left = fitsRight
      ? flyoutAnchorRect.right + gap
      : Math.max(margin, flyoutAnchorRect.left - gap - flyoutWidth);
    const maxHeight = Math.min(400, vh - margin * 2);
    const top = Math.max(margin, Math.min(flyoutAnchorRect.top, vh - margin - maxHeight));

    return createPortal(
      <div
        data-portal-popover-child="true"
        onMouseEnter={cancelCloseFlyout}
        onMouseLeave={scheduleCloseFlyout}
        style={{
          position: 'fixed',
          top: `${Math.round(top)}px`,
          left: `${Math.round(left)}px`,
          width: `${flyoutWidth}px`,
          maxHeight: `${Math.round(maxHeight)}px`,
          zIndex: 60,
        }}
        className="flex flex-col overflow-hidden rounded-lg border border-tc-border bg-tc-panel shadow-2xl"
        role="region"
        aria-label={`${flyoutData.preset.shortName} specific models`}
      >
        {renderFlyoutBody()}
      </div>,
      document.body
    );
  };

  // Narrow-screen drill-down inside panel
  if (isNarrowScreen && flyoutProvider && flyoutData) {
    return (
      <div
        ref={panelRef}
        className="flex w-[360px] max-w-[calc(100vw-24px)] max-h-[420px] flex-col overflow-hidden rounded-lg border border-tc-border bg-tc-panel shadow-2xl"
        role="dialog"
        aria-label="Model switcher"
      >
        {renderFlyoutBody()}
      </div>
    );
  }

  return (
    <div
      ref={panelRef}
      className="flex w-[360px] max-w-[calc(100vw-24px)] max-h-[420px] flex-col overflow-hidden rounded-lg border border-tc-border bg-tc-panel shadow-2xl"
      role="dialog"
      aria-label="Model switcher"
    >
      {/* Header & Search */}
      <div className="border-b border-tc-border bg-tc-surface p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold tracking-wide text-tc-text-2">{title}</span>
          <div className="flex items-center gap-1.5">
            {onSyncProvider && (
              <button
                type="button"
                onClick={() => onSyncProvider('freellmapi')}
                disabled={syncingProviderId === 'freellmapi'}
                className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-[10px] font-medium text-tc-text-2 hover:border-emerald-500/50 disabled:opacity-50"
                title="Sync FreeLLMAPI /v1/models"
              >
                {syncingProviderId === 'freellmapi' ? (
                  <Loader2 className="h-2.5 w-2.5 animate-spin text-emerald-700 dark:text-emerald-400" />
                ) : (
                  <RefreshCw className="h-2.5 w-2.5 text-emerald-700 dark:text-emerald-400" />
                )}
                <span>Sync FreeLLMAPI</span>
              </button>
            )}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close model switcher"
                className="rounded p-0.5 text-tc-subtle hover:bg-tc-elevated hover:text-tc-text-2"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-tc-subtle" />
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models or providers…"
            aria-label="Search models"
            className="w-full rounded border border-tc-border bg-tc-canvas py-1.5 pl-8 pr-2.5 font-mono text-[11px] text-tc-text placeholder:text-tc-subtle focus:border-emerald-500 focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowUnavailable((v) => !v)}
            aria-pressed={showUnavailable}
            className={`shrink-0 whitespace-nowrap rounded border px-2 py-0.5 text-[10px] font-medium transition-colors ${
              showUnavailable
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                : 'border-tc-border bg-tc-surface text-tc-muted hover:text-tc-text-2'
            }`}
          >
            Show unavailable / needsKey models
            {totalUnavailableCount > 0 ? ` (${totalUnavailableCount})` : ''}
          </button>
          <span className="font-mono text-[10px] text-tc-subtle truncate">
            {activeProviderId}:{activeModel}
          </span>
        </div>
      </div>

      {/* Grouped Provider Sections */}
      <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-tc-border">
        {orderedProviders.map((p) => {
          const dot = getProviderDotState(
            p,
            statuses[p.id],
            bridge,
            effectiveGeminiPool,
            p.id === 'gemini' && activeProviderId === 'gemini' ? activeModel : undefined,
            routerState
          );
          const dotCls =
            dot.tone === 'green'
              ? 'bg-emerald-400'
              : dot.tone === 'amber'
              ? 'bg-amber-400'
              : 'bg-zinc-500';
          const badge = getAuthModeBadge(p);
          const allEntries =
            p.id === 'router'
              ? [
                  { id: 'auto', label: 'Failover across all enabled routes', available: true },
                  ...Array.from(new Set(routerState.entries.filter((e) => e.enabled).map((e) => e.providerId))).map((pid) => ({
                    id: pid,
                    label: `${pid} pool only`,
                    available: true,
                  })),
                ]
              : buildSectionCatalog(p);
          const unavailableInSection = allEntries.filter((e) => e.available === false).length;
          const visibleEntries = allEntries.filter((entry) => {
            if (!showUnavailable && entry.available === false) return false;
            if (!q) return true;
            return (
              entry.id.toLowerCase().includes(q) ||
              (entry.label || '').toLowerCase().includes(q) ||
              p.id.toLowerCase().includes(q) ||
              shortProviderLabel(p).toLowerCase().includes(q)
            );
          });

          const isFreeWeb = isFreeWebProvider(p);
          const canSync =
            !isFreeWeb &&
            (p.id === 'freellmapi' || p.id === 'ollama' || p.id === 'openai' || p.id === 'claude');
          const isSyncing = syncingProviderId === p.id;
          const needsAction = dot.tone !== 'green';
          const needsSettings =
            !isFreeWeb &&
            ((p.id === 'gemini' && !sanitizeApiKey(p.apiKey)) ||
              (p.id === 'claude' && p.authMode !== 'claude-cli' && !sanitizeApiKey(p.apiKey)) ||
              (p.id === 'claude' && p.authMode === 'claude-cli' && !bridge.connected) ||
              (p.id === 'openai' && p.authMode === 'chatgpt-pkce' && !p.pkce?.connected) ||
              (p.id === 'openai' && p.authMode !== 'chatgpt-pkce' && !sanitizeApiKey(p.apiKey)) ||
              ((p.id === 'freellmapi' || p.id === 'ollama') && !bridge.connected && p.transport === 'bridge'));

          return (
            <section key={p.id} className="p-2" data-provider-section={p.id}>
              <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotCls}`} title={dot.label} />
                  <span className="truncate text-[11px] font-semibold text-tc-text-2">
                    {shortProviderLabel(p)}
                  </span>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] tabular-nums ${
                      dot.tone === 'amber'
                        ? 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                        : dot.tone === 'green'
                        ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'border-tc-border bg-tc-surface text-tc-text-2'
                    }`}
                  >
                    {p.id === 'router'
                      ? getRouterStatusSummary(routerState).summaryPill
                      : p.id === 'gemini'
                      ? effectiveGeminiPool.keys.length > 0
                        ? getPoolSummary(
                            effectiveGeminiPool,
                            Date.now(),
                            activeProviderId === 'gemini' ? activeModel : undefined
                          ).badgeText.replace(/^Gemini\s*·\s*/, '')
                        : sanitizeApiKey(p.apiKey)
                        ? 'Own Key'
                        : 'Not Connected'
                      : badge}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {canSync && onSyncProvider && (
                    <button
                      type="button"
                      onClick={() => onSyncProvider(p.id)}
                      disabled={isSyncing}
                      className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-[9.5px] text-tc-text-2 hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-50"
                      title={`Sync ${shortProviderLabel(p)} /v1/models`}
                    >
                      {isSyncing ? (
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-2.5 w-2.5" />
                      )}
                      <span>Sync</span>
                    </button>
                  )}
                  {onOpenSettings && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenSettings(p.id);
                        onClose?.();
                      }}
                      className="flex items-center gap-0.5 rounded px-1 py-0.5 text-[9.5px] text-tc-muted hover:bg-tc-elevated hover:text-tc-text-2"
                      title={`Open Settings → ${shortProviderLabel(p)}`}
                    >
                      <Settings className="h-2.5 w-2.5" />
                    </button>
                  )}
                </div>
              </div>

              {p.id === 'router' && (
                <div className="mb-1.5 flex items-center justify-between gap-1.5 px-1">
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[9px] font-medium ${
                      freeOnlyLock
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                    }`}
                  >
                    {freeOnlyLock ? 'Free-Only ON' : 'Free-Only OFF'}
                  </span>
                  <select
                    aria-label="Auto-Routing Profile"
                    value={
                      routerState.mode === 'balanced' ||
                      routerState.mode === 'fastest' ||
                      routerState.mode === 'coding' ||
                      routerState.mode === 'failover'
                        ? routerState.mode
                        : routerState.autoRoutingProfile || 'balanced'
                    }
                    onChange={(e) => {
                      const nextProfile = e.target.value as 'balanced' | 'fastest' | 'coding' | 'failover';
                      updateGlobalAiRouter(
                        (prev) => ({
                          ...prev,
                          mode: nextProfile,
                          autoRoutingProfile: nextProfile,
                        }),
                        true,
                        false
                      );
                    }}
                    className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-[9.5px] text-tc-text-2 outline-none focus:border-emerald-500"
                  >
                    <option value="balanced">Balanced Free</option>
                    <option value="fastest">Fastest Free</option>
                    <option value="coding">Coding & Tools</option>
                    <option value="failover">Failover Order</option>
                  </select>
                </div>
              )}

              {needsAction && (
                <div className="mb-1.5 flex items-center justify-between gap-2 rounded border border-amber-500/20 bg-amber-500/[0.06] px-2 py-1 text-[10px] text-amber-800 dark:text-amber-200/90">
                  <span className="truncate">{dot.label}</span>
                  {needsSettings && onOpenSettings ? (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenSettings(p.id);
                        onClose?.();
                      }}
                      className="shrink-0 font-medium text-amber-700 dark:text-amber-300 hover:underline"
                    >
                      Open Settings → {p.id === 'freellmapi' ? 'FreeLLMAPI' : shortProviderLabel(p).split(' ')[0]}
                    </button>
                  ) : canSync && onSyncProvider ? (
                    <button
                      type="button"
                      onClick={() => onSyncProvider(p.id)}
                      disabled={isSyncing}
                      className="shrink-0 font-medium text-emerald-700 dark:text-emerald-300 hover:underline"
                    >
                      Sync Models
                    </button>
                  ) : null}
                </div>
              )}

              {visibleEntries.length === 0 ? (
                <div className="px-2 py-1 text-[10.5px] text-tc-subtle">
                  {q
                    ? 'No matching models in this section.'
                    : unavailableInSection > 0
                    ? `${unavailableInSection} unavailable/needsKey hidden — toggle above to inspect.`
                    : p.id === 'claude' && p.authMode === 'claude-cli'
                    ? 'Uses your local default Claude Code CLI model (or enter custom ID below).'
                    : 'No models synced yet — click Sync or enter a custom ID below.'}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {visibleEntries.slice(0, 80).map((entry) => {
                    const isRouterProviderRow = p.id === 'router' && entry.id !== 'auto';
                    const routerPid = isRouterProviderRow ? (entry.id as RouterProviderId) : null;
                    const routerRowSummary = routerPid
                      ? getRouterStatusSummary(routerState, { filterProviderId: routerPid })
                      : null;
                    const selected =
                      p.id === 'router'
                        ? entry.id === 'auto'
                          ? parsedActiveRouter?.mode === 'auto'
                          : parsedActiveRouter?.filterProviderId === routerPid
                        : activeProviderId === p.id && activeModel === entry.id;
                    const isFlyoutOpen = Boolean(routerPid && flyoutProvider === routerPid);
                    const ctxLabel =
                      p.id === 'freellmapi' && entry.id === 'auto'
                        ? 'Auto'
                        : formatContextWindow(entry.contextWindow);
                    const isUnavailable = entry.available === false;
                    return (
                      <button
                        key={`${p.id}:${entry.id}`}
                        type="button"
                        onMouseEnter={
                          routerPid && !isNarrowScreen
                            ? (e) => openFlyoutFor(routerPid, e.currentTarget)
                            : undefined
                        }
                        onMouseLeave={
                          routerPid && !isNarrowScreen ? scheduleCloseFlyout : undefined
                        }
                        onClick={(e) => {
                          if (routerPid) {
                            openFlyoutFor(routerPid, e.currentTarget);
                            return;
                          }
                          onSelect(p.id, entry.id);
                          onClose?.();
                        }}
                        className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left transition-colors ${
                          selected || isFlyoutOpen
                            ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                            : isUnavailable
                            ? 'text-tc-subtle hover:bg-tc-surface hover:text-tc-text-2'
                            : 'text-tc-text-2 hover:bg-tc-surface'
                        }`}
                      >
                        <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                          {routerPid ? getRouterPreset(routerPid).shortName : entry.id}
                          {entry.label && entry.label !== entry.id && !routerPid && (
                            <span className="ml-1.5 font-sans text-[10px] text-tc-subtle">
                              {entry.label}
                            </span>
                          )}
                          {routerPid &&
                            parsedActiveRouter?.mode === 'provider-model' &&
                            parsedActiveRouter.filterProviderId === routerPid && (
                              <span className="ml-1.5 font-mono text-[9.5px] text-emerald-700 dark:text-emerald-300/90">
                                {parsedActiveRouter.pinnedModelId}
                              </span>
                            )}
                        </span>
                        {routerRowSummary && (
                          <span
                            className={`shrink-0 rounded border px-1 py-0.2 font-mono text-[9px] tabular-nums ${
                              routerRowSummary.readyCount === 0
                                ? 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300'
                                : routerRowSummary.readyCount < routerRowSummary.enabledCount
                                ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            }`}
                          >
                            {routerRowSummary.readyCount}/{routerRowSummary.enabledCount}
                          </span>
                        )}
                        {entry.supportsTools && (
                          <span
                            className="inline-flex shrink-0 items-center gap-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-1 py-0.5 font-mono text-[9px] text-emerald-700 dark:text-emerald-300"
                            title="Supports tool calling"
                          >
                            <Wrench className="h-2 w-2" />
                            tools
                          </span>
                        )}
                        {ctxLabel && (
                          <span className="shrink-0 rounded border border-tc-border bg-tc-surface px-1 py-0.5 font-mono text-[9px] text-tc-muted">
                            {ctxLabel}
                          </span>
                        )}
                        {isUnavailable && (
                          <span className="shrink-0 rounded border border-amber-500/30 bg-amber-500/10 px-1 py-0.5 font-mono text-[9px] text-amber-700 dark:text-amber-300">
                            {entry.unavailableReason || entry.executionStatus || 'needsKey'}
                          </span>
                        )}
                        {selected && !routerPid && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />}
                        {routerPid && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-tc-muted" />}
                      </button>
                    );
                  })}
                </div>
              )}

              {p.id === 'claude' && p.authMode === 'claude-cli' && visibleEntries.length === 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onSelect('claude', 'claude-cli');
                    onClose?.();
                  }}
                  className={`mt-0.5 flex w-full items-center justify-between rounded px-2 py-1.5 text-left font-mono text-[11px] ${
                    activeProviderId === 'claude' && activeModel === 'claude-cli'
                      ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                      : 'text-tc-text-2 hover:bg-tc-surface'
                  }`}
                >
                  <span>claude-cli (default local CLI)</span>
                  {activeProviderId === 'claude' && activeModel === 'claude-cli' && (
                    <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                  )}
                </button>
              )}
            </section>
          );
        })}
      </div>

      {/* Custom model ID input */}
      <form
        onSubmit={applyCustomModel}
        className="border-t border-tc-border bg-tc-surface p-2 space-y-1.5"
      >
        <div className="flex items-center justify-between text-[10px] text-tc-muted">
          <span>Use custom model ID</span>
          {!singleProviderOnly && (
            <select
              aria-label="Custom model provider"
              value={customProvider}
              onChange={(e) => setCustomProvider(e.target.value as ProviderId)}
              className="rounded border border-tc-border bg-tc-canvas px-1.5 py-0.5 font-mono text-[10px] text-tc-text-2 outline-none"
            >
              {orderedProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={customModel}
            onChange={(e) => setCustomModel(e.target.value)}
            placeholder={query.trim() ? `Use "${query.trim()}"` : 'e.g. qwen3:8b or gpt-5'}
            aria-label="Custom model ID input"
            className="min-w-0 flex-1 rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[11px] text-tc-text placeholder:text-tc-subtle focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!customModel.trim() && !query.trim()}
            className="rounded bg-emerald-500 px-2.5 py-1 text-[10.5px] font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-40 whitespace-nowrap"
          >
            Use ID
          </button>
        </div>
      </form>
      {renderDesktopFlyout()}
    </div>
  );
};

export const ModelSwitcher: React.FC<ModelSwitcherProps> = ({
  providers,
  statuses = {},
  bridge,
  activeProviderId,
  activeModel,
  onSelect,
  onSyncProvider,
  syncingProviderId,
  onOpenSettings,
  placement = 'bottom-end',
  compact = false,
  labelPrefix,
  latencyMs,
  allowedProviders,
  singleProviderOnly,
  defaultOpen = false,
  className = '',
  buttonClassName = '',
  ariaLabel = 'Switch active model',
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const [poolState, setPoolState] = useState<GeminiKeyPoolConfig>(() => getGlobalGeminiPool());
  const [routerState, setRouterState] = useState<AiRouterConfig>(() => getGlobalAiRouter());
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const unsubGem = subscribeGeminiPool(setPoolState);
    const unsubRt = subscribeAiRouter(setRouterState);
    return () => {
      unsubGem();
      unsubRt();
    };
  }, []);

  const effectiveGeminiPool = useMemo(() => {
    const hasRouterGemini = routerState.entries.some((e) => e.providerId === 'gemini');
    return hasRouterGemini ? extractGeminiPoolFromRouter(routerState) : poolState;
  }, [routerState, poolState]);

  const activeProv = providers.find((p) => p.id === activeProviderId) || providers[0];
  const activeIsFreeWeb = isFreeWebProvider(activeProv);
  const dot = activeProv
    ? getProviderDotState(
        activeProv,
        statuses[activeProv.id],
        bridge,
        effectiveGeminiPool,
        activeProviderId === 'gemini' ? activeModel : undefined,
        routerState
      )
    : { tone: 'gray' as const, label: 'Unknown' };
  const geminiPoolChip =
    activeProviderId === 'gemini' && effectiveGeminiPool.keys.length > 0
      ? getPoolSummary(effectiveGeminiPool, Date.now(), activeModel)
      : null;
  const routerChip = useMemo(() => {
    if (activeProviderId !== 'router') return null;
    const parsed = parseRouterTarget(activeModel);
    return getRouterStatusSummary(routerState, {
      filterProviderId: parsed.filterProviderId,
      targetModelId: parsed.pinnedModelId,
    });
  }, [activeProviderId, activeModel, routerState]);
  const dotCls =
    dot.tone === 'green' ? 'bg-emerald-400' : dot.tone === 'amber' ? 'bg-amber-400' : 'bg-zinc-500';

  const displayLabel = labelPrefix
    ? `${labelPrefix}${activeModel || activeProv?.defaultModel || 'select'}`
    : `${activeProviderId}:${activeModel || activeProv?.defaultModel || 'select'}`;

  return (
    <div className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={`${shortProviderLabel(activeProv)} — ${dot.label} (click to switch model)`}
        className={
          buttonClassName ||
          `flex items-center gap-1.5 rounded border border-tc-border bg-tc-surface font-mono text-tc-text-2 transition-colors hover:border-emerald-500/50 hover:text-tc-text whitespace-nowrap ${
            compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
          }`
        }
      >
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotCls}`} />
        <span className="max-w-[140px] xl:max-w-[210px] truncate">{displayLabel}</span>
        {routerChip && routerChip.enabledCount > 0 && !compact && (
          <span
            className={`hidden xl:inline-flex shrink-0 items-center rounded border px-1 py-0.2 font-mono text-[9px] tabular-nums ${
              routerChip.readyCount === 0
                ? 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300'
                : routerChip.readyCount < routerChip.enabledCount
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            }`}
            title={`AI Router: ${routerChip.summaryPill}`}
          >
            {routerChip.readyCount}/{routerChip.enabledCount}
          </span>
        )}
        {geminiPoolChip && !compact && (
          <span
            className={`hidden xl:inline-flex shrink-0 items-center rounded border px-1 py-0.2 font-mono text-[9px] tabular-nums ${
              geminiPoolChip.usable === 0
                ? 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300'
                : geminiPoolChip.usable < geminiPoolChip.enabled
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            }`}
            title={`Gemini Key Pool: ${geminiPoolChip.badgeText}`}
          >
            {geminiPoolChip.usable}/{geminiPoolChip.enabled}
          </span>
        )}
        {activeIsFreeWeb && (
          <span className="shrink-0 rounded border border-amber-500/40 bg-amber-500/15 px-1 py-0.2 text-[9px] text-amber-800 dark:text-amber-200">
            Free Web
          </span>
        )}
        {latencyMs !== undefined && (
          <span className="text-tc-subtle tabular-nums">{latencyMs}ms</span>
        )}
        <ChevronDown className={`${compact ? 'h-2.5 w-2.5' : 'h-3 w-3'} shrink-0 text-tc-muted`} />
      </button>

      <PortalPopover
        open={open}
        anchorRef={triggerRef}
        onClose={() => setOpen(false)}
        placement={placement}
        className="flex flex-col"
      >
        <ModelSwitcherPanel
          providers={providers}
          statuses={statuses}
          bridge={bridge}
          activeProviderId={activeProviderId}
          activeModel={activeModel}
          onSelect={onSelect}
          onSyncProvider={onSyncProvider}
          syncingProviderId={syncingProviderId}
          onOpenSettings={onOpenSettings}
          allowedProviders={allowedProviders}
          singleProviderOnly={singleProviderOnly}
          onClose={() => setOpen(false)}
        />
      </PortalPopover>
    </div>
  );
};
