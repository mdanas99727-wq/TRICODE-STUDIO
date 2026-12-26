import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  Info,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import {
  AiRouterConfig,
  AutoRoutingProfile,
  BridgeConfig,
  RouterKeyEntry,
  RouterProviderId,
  RouterRoutingMode,
} from '../shared/types';
import { IndependentCatalogPanel } from './IndependentCatalogPanel';
import {
  createRouterEntry,
  detectDuplicateRouterTags,
  formatRouterEntryStatusPill,
  getRouterStatusSummary,
  markRouterEntryFailure,
  markRouterEntrySuccess,
  normalizeRouterPriorities,
  resetAllRouterCooldowns,
  setModelForRouterGroup,
  classifyRouterError,
} from '../lib/aiRouter';
import {
  getCachedProviderFreeCatalog,
  getCachedRouterModels,
  setCachedProviderFreeCatalog,
  setCachedRouterModels,
} from '../lib/aiRouterStore';
import {
  CLOUDFLARE_10000_HINT,
  filterActiveChatModels,
  getRouterPreset,
  isOpenRouterPaidModelSlug,
  isRetiredNvidiaModel,
  isValidCloudflareAccountId,
  pickPreferredChatModel,
  ROUTER_PROVIDER_PRESETS,
} from '../lib/routerProviders';
import {
  autoHealRouterEntries,
  detectProviderFromKeyPrefix,
  isFreeOnlyLockEnabled,
  isModelAllowedUnderFreeLock,
  listQuarantinedModels,
  recordModelHealthFailure,
  recordModelHealthSuccess,
  syncProviderFreeCatalog,
  unquarantineModel,
} from '../lib/freeCatalogEngine';
import { fetchRouterEntryModels, testRouterEntry } from '../lib/llmClient';
import { maskGeminiKey } from '../lib/geminiKeyPool';
import { isSafeExternalUrl } from '../lib/security';
import { sanitizeApiKey } from '../lib/urlUtils';
import {
  CredentialPersistenceMode,
  describeCredentialPersistenceMode,
} from '../lib/crypto';

interface AiRouterCardProps {
  router: AiRouterConfig;
  onChangeRouter: (next: AiRouterConfig) => void;
  bridge: BridgeConfig;
  credentialPersistenceMode?: CredentialPersistenceMode;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const PROVIDER_BADGE_CLASS: Record<RouterProviderId, string> = {
  gemini: 'border-sky-500/40 bg-sky-500/10 text-sky-800 dark:text-sky-200',
  nvidia: 'border-lime-500/40 bg-lime-500/10 text-lime-800 dark:text-lime-200',
  kilo: 'border-violet-500/40 bg-violet-500/10 text-violet-800 dark:text-violet-200',
  openrouter: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-800 dark:text-indigo-200',
  groq: 'border-orange-500/40 bg-orange-500/10 text-orange-800 dark:text-orange-200',
  cohere: 'border-teal-500/40 bg-teal-500/10 text-teal-800 dark:text-teal-200',
  cloudflare: 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200',
  zai: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-800 dark:text-cyan-200',
  mistral: 'border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-200',
  siliconflow: 'border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-800 dark:text-fuchsia-200',
  ovh: 'border-blue-500/40 bg-blue-500/10 text-blue-800 dark:text-blue-200',
  aihorde: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200',
  pollinations: 'border-pink-500/40 bg-pink-500/10 text-pink-800 dark:text-pink-200',
  requesty: 'border-purple-500/40 bg-purple-500/10 text-purple-800 dark:text-purple-200',
  typhoon: 'border-sky-500/40 bg-sky-500/10 text-sky-800 dark:text-sky-200',
  routeway: 'border-lime-500/40 bg-lime-500/10 text-lime-800 dark:text-lime-200',
  voidai: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-800 dark:text-indigo-200',
  modelscope: 'border-violet-500/40 bg-violet-500/10 text-violet-800 dark:text-violet-200',
  sealion: 'border-teal-500/40 bg-teal-500/10 text-teal-800 dark:text-teal-200',
  llm7: 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200',
  custom: 'border-tc-border-strong/40 bg-zinc-500/10 text-tc-text-2',
};

const COMPACT_BAR = (used: number, limit?: number, label?: string) => {
  if (!limit || limit <= 0) return null;
  const pct = Math.min(100, Math.round((used / limit) * 100));
  const barColor = pct >= 90 ? 'bg-red-400' : pct >= 70 ? 'bg-amber-400' : 'bg-emerald-400';
  return (
    <div className="min-w-[88px] flex-1 space-y-0.5">
      <div className="flex items-center justify-between text-[9.5px] font-mono text-tc-muted tabular-nums">
        <span>{label}</span>
        <span>
          {used}/{limit}
        </span>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-tc-elevated">
        <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
};

export const AiRouterCard: React.FC<AiRouterCardProps> = ({
  router,
  onChangeRouter,
  bridge,
  credentialPersistenceMode = 'session_only',
  onToast,
}) => {
  const persistenceMeta = describeCredentialPersistenceMode(credentialPersistenceMode);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkProvider, setBulkProvider] = useState<RouterProviderId>('gemini');
  const [bulkAutoDetect, setBulkAutoDetect] = useState(true);
  const [bulkText, setBulkText] = useState('');
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testingGroup, setTestingGroup] = useState<RouterProviderId | null>(null);
  const [fetchingGroupModels, setFetchingGroupModels] = useState<RouterProviderId | null>(null);
  const [testingAll, setTestingAll] = useState(false);
  const [syncingCatalogs, setSyncingCatalogs] = useState(false);
  const [verifyingNvidia, setVerifyingNvidia] = useState(false);
  const [freeLockModalOpen, setFreeLockModalOpen] = useState(false);
  const [quarantineOpen, setQuarantineOpen] = useState(false);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [editingModelId, setEditingModelId] = useState<string | null>(null);
  const [editingModelDraft, setEditingModelDraft] = useState('');
  const [groupModelDrafts, setGroupModelDrafts] = useState<Record<string, string>>({});
  const [groupModelCustomId, setGroupModelCustomId] = useState<RouterProviderId | null>(null);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editKeyDraft, setEditKeyDraft] = useState('');
  const [editKeyReveal, setEditKeyReveal] = useState(false);
  const [editAccountIdDraft, setEditAccountIdDraft] = useState('');
  const [editBaseUrlDraft, setEditBaseUrlDraft] = useState('');
  const [providerFilter, setProviderFilter] = useState<RouterProviderId | 'all'>('all');
  const [routeSearch, setRouteSearch] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  // Keep a live ref so async test callbacks never clobber concurrent updates with stale closures
  const routerRef = useRef<AiRouterConfig>(router);
  routerRef.current = router;

  // Add Provider modal state
  const [presetSearch, setPresetSearch] = useState('');
  const [selectedPresetId, setSelectedPresetId] = useState<RouterProviderId>('nvidia');
  const [draftLabel, setDraftLabel] = useState('');
  const [draftKey, setDraftKey] = useState('');
  const [draftAccountId, setDraftAccountId] = useState('');
  const [draftBaseUrl, setDraftBaseUrl] = useState('');
  const [draftModelMode, setDraftModelMode] = useState<'auto' | 'pinned'>('auto');
  const [draftIsFreeLocal, setDraftIsFreeLocal] = useState(false);
  const [draftModel, setDraftModel] = useState('');
  const [draftOrgTag, setDraftOrgTag] = useState('');
  const [draftRpm, setDraftRpm] = useState('');
  const [draftRpd, setDraftRpd] = useState('');
  const [draftMonthly, setDraftMonthly] = useState('');
  const [draftSupportsTools, setDraftSupportsTools] = useState(true);
  const [draftModelsList, setDraftModelsList] = useState<string[]>([]);
  const [fetchingDraftModels, setFetchingDraftModels] = useState(false);

  const selectedPreset = useMemo(() => getRouterPreset(selectedPresetId), [selectedPresetId]);
  const freeOnlyLock = isFreeOnlyLockEnabled(router);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  const summary = useMemo(() => getRouterStatusSummary(router, { nowMs }), [router, nowMs]);
  const duplicateTags = useMemo(() => detectDuplicateRouterTags(router.entries), [router.entries]);
  const orderedEntries = useMemo(() => normalizeRouterPriorities(router.entries), [router.entries]);
  const quarantinedModels = useMemo(
    () => listQuarantinedModels(router.modelHealthCache, freeOnlyLock, nowMs),
    [router.modelHealthCache, freeOnlyLock, nowMs]
  );

  const latestCatalogSyncTs = useMemo(() => {
    const cats = Object.values(router.providerCatalogs || {}).filter((c) => c && c.source === 'live');
    if (cats.length === 0) return 0;
    return Math.max(...cats.map((c) => c.fetchedAt));
  }, [router.providerCatalogs]);

  const entryProviders = useMemo(() => {
    const seen = new Set<RouterProviderId>();
    for (const e of orderedEntries) seen.add(e.providerId);
    return Array.from(seen);
  }, [orderedEntries]);

  const hasGeminiRoutes = entryProviders.includes('gemini');

  const filteredGroups = useMemo(() => {
    const q = routeSearch.trim().toLowerCase();
    const visible = orderedEntries
      .map((entry, globalIndex) => ({ entry, globalIndex }))
      .filter(({ entry }) => {
        if (providerFilter !== 'all' && entry.providerId !== providerFilter) return false;
        if (!q) return true;
        const preset = getRouterPreset(entry.providerId);
        return (
          entry.label.toLowerCase().includes(q) ||
          (entry.defaultModel || '').toLowerCase().includes(q) ||
          (entry.orgOrProjectTag || '').toLowerCase().includes(q) ||
          entry.providerId.toLowerCase().includes(q) ||
          preset.name.toLowerCase().includes(q)
        );
      });

    const grouped = new Map<RouterProviderId, Array<{ entry: RouterKeyEntry; globalIndex: number }>>();
    for (const item of visible) {
      const list = grouped.get(item.entry.providerId) || [];
      list.push(item);
      grouped.set(item.entry.providerId, list);
    }
    return Array.from(grouped.entries()).map(([providerId, items]) => ({
      providerId,
      preset: getRouterPreset(providerId),
      items,
      groupSummary: getRouterStatusSummary(router, { nowMs, filterProviderId: providerId }),
    }));
  }, [orderedEntries, providerFilter, routeSearch, router, nowMs]);

  const filteredPresets = useMemo(() => {
    const q = presetSearch.trim().toLowerCase();
    if (!q) return ROUTER_PROVIDER_PRESETS;
    return ROUTER_PROVIDER_PRESETS.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.limitBadge.toLowerCase().includes(q)
    );
  }, [presetSearch]);

  const openAddModal = (initialId: RouterProviderId = 'nvidia') => {
    const preset = getRouterPreset(initialId);
    setSelectedPresetId(initialId);
    setDraftLabel(`${preset.shortName} #${router.entries.filter((e) => e.providerId === initialId).length + 1}`);
    setDraftKey('');
    setDraftAccountId('');
    setDraftBaseUrl('');
    setDraftModelMode('auto');
    setDraftIsFreeLocal(false);
    setDraftModel(preset.defaultModel);
    setDraftOrgTag('');
    setDraftRpm(preset.defaultRpmLimit ? String(preset.defaultRpmLimit) : '');
    setDraftRpd(preset.defaultRpdLimit ? String(preset.defaultRpdLimit) : '');
    setDraftMonthly(preset.defaultMonthlyLimit ? String(preset.defaultMonthlyLimit) : '');
    setDraftSupportsTools(preset.supportsToolsDefault);
    setDraftModelsList([...preset.suggestedModels]);
    setPresetSearch('');
    setAddModalOpen(true);
  };

  const selectPreset = (pid: RouterProviderId) => {
    const preset = getRouterPreset(pid);
    setSelectedPresetId(pid);
    setDraftLabel(`${preset.shortName} #${router.entries.filter((e) => e.providerId === pid).length + 1}`);
    setDraftModelMode('auto');
    setDraftIsFreeLocal(false);
    setDraftModel(preset.defaultModel);
    setDraftRpm(preset.defaultRpmLimit ? String(preset.defaultRpmLimit) : '');
    setDraftRpd(preset.defaultRpdLimit ? String(preset.defaultRpdLimit) : '');
    setDraftMonthly(preset.defaultMonthlyLimit ? String(preset.defaultMonthlyLimit) : '');
    setDraftSupportsTools(preset.supportsToolsDefault);
    setDraftModelsList([...preset.suggestedModels]);
  };

  const handleFetchDraftModels = async () => {
    setFetchingDraftModels(true);
    try {
      const tempEntry = createRouterEntry(selectedPresetId, draftKey, {
        label: draftLabel,
        accountId: draftAccountId,
        baseUrl: draftBaseUrl,
        defaultModel: draftModel,
      });
      const res = await fetchRouterEntryModels(tempEntry, { bridge });
      if (!res.ok) {
        onToast(`Could not fetch models: ${res.error || 'Failed'}`, 'error');
        return;
      }
      if (res.models.length > 0) {
        setDraftModelsList(res.models);
        setCachedRouterModels(selectedPresetId, res.models);
        const preferred = pickPreferredChatModel(selectedPresetId, res.models, draftModel);
        if (preferred) {
          setDraftModel(preferred);
        }
        onToast(`Loaded ${res.models.length} models from ${selectedPreset.shortName}.`, 'success');
      } else {
        onToast(`No models returned by ${selectedPreset.shortName}.`, 'info');
      }
    } finally {
      setFetchingDraftModels(false);
    }
  };

  const handleSaveNewEntry = () => {
    if (selectedPresetId === 'cloudflare' && !isValidCloudflareAccountId(draftAccountId)) {
      onToast('Cloudflare Workers AI requires a valid 32-character lowercase hex Account ID.', 'error');
      return;
    }
    if (selectedPresetId === 'custom' && !draftBaseUrl.trim()) {
      onToast('Enter a Base URL for your custom OpenAI-compatible endpoint.', 'error');
      return;
    }
    if (selectedPresetId !== 'custom' && !draftKey.trim()) {
      onToast(`Enter your ${selectedPreset.shortName} API key.`, 'error');
      return;
    }

    const cur = routerRef.current;
    const entry = createRouterEntry(selectedPresetId, draftKey, {
      label: draftLabel.trim() || `${selectedPreset.shortName} Key`,
      accountId: draftAccountId.trim() || undefined,
      baseUrl: draftBaseUrl.trim() || undefined,
      modelMode: draftModelMode,
      isFreeLocal: selectedPresetId === 'custom' ? draftIsFreeLocal : undefined,
      defaultModel:
        draftModelMode === 'pinned'
          ? draftModel.trim() || selectedPreset.defaultModel
          : selectedPreset.defaultModel,
      models: draftModelsList.length > 0 ? draftModelsList : [...selectedPreset.suggestedModels],
      orgOrProjectTag: draftOrgTag.trim() || undefined,
      supportsTools: draftSupportsTools,
      rpmLimit: draftRpm ? Number(draftRpm) || undefined : undefined,
      rpdLimit: draftRpd ? Number(draftRpd) || undefined : undefined,
      monthlyLimit: draftMonthly ? Number(draftMonthly) || undefined : undefined,
      priorityOrder: cur.entries.length,
    });

    onChangeRouter({
      ...cur,
      entries: normalizeRouterPriorities([...cur.entries, entry]),
      activeEntryId: cur.activeEntryId || entry.id,
    });
    setAddModalOpen(false);
    onToast(
      `Added ${selectedPreset.shortName} (${entry.label}) in ${draftModelMode === 'auto' ? 'Auto Verified-Free' : 'Pinned'} mode.`,
      'success'
    );
  };

  const handleBulkImport = () => {
    const existingAll = router.entries;
    const existingSecrets = new Set(
      existingAll.map((e) => `${e.providerId}:${sanitizeApiKey(e.apiKey)}`)
    );
    const lines = bulkText.split(/\r?\n/);
    const nextEntries: RouterKeyEntry[] = [];
    let duplicates = 0;
    let ignored = 0;
    const addedCounts = new Map<RouterProviderId, number>();

    for (const rawLine of lines) {
      const cleaned = sanitizeApiKey(rawLine);
      if (!cleaned || cleaned.length < 10) {
        if (rawLine.trim()) ignored++;
        continue;
      }
      const detected = bulkAutoDetect ? detectProviderFromKeyPrefix(cleaned) : null;
      const targetProvider: RouterProviderId = detected || bulkProvider;
      const dedupeKey = `${targetProvider}:${cleaned}`;
      if (existingSecrets.has(dedupeKey)) {
        duplicates++;
        continue;
      }
      existingSecrets.add(dedupeKey);
      const preset = getRouterPreset(targetProvider);
      const existingCount =
        existingAll.filter((e) => e.providerId === targetProvider).length +
        (addedCounts.get(targetProvider) || 0);
      addedCounts.set(targetProvider, (addedCounts.get(targetProvider) || 0) + 1);
      nextEntries.push(
        createRouterEntry(targetProvider, cleaned, {
          label: `${preset.shortName} #${existingCount + 1}`,
          modelMode: 'auto',
          priorityOrder: existingAll.length + nextEntries.length,
        })
      );
    }

    if (nextEntries.length === 0) {
      onToast(
        duplicates > 0
          ? `All ${duplicates} pasted keys already exist.`
          : `No valid keys found (${ignored} blank/short lines ignored).`,
        'info'
      );
      return;
    }

    onChangeRouter({
      ...router,
      entries: normalizeRouterPriorities([...router.entries, ...nextEntries]),
    });
    const summaryParts = Array.from(addedCounts.entries()).map(
      ([pid, count]) => `${count} ${getRouterPreset(pid).shortName}`
    );
    setBulkText('');
    setBulkOpen(false);
    onToast(
      `Imported ${summaryParts.join(', ')} (Auto Verified-Free)${duplicates ? ` · ${duplicates} duplicate skipped` : ''}.`,
      'success'
    );
  };

  const updateEntry = (id: string, patch: Partial<RouterKeyEntry>) => {
    const cur = routerRef.current;
    onChangeRouter({
      ...cur,
      entries: normalizeRouterPriorities(cur.entries.map((e) => (e.id === id ? { ...e, ...patch } : e))),
    });
  };

  const deleteEntry = (id: string) => {
    const cur = routerRef.current;
    const next = normalizeRouterPriorities(cur.entries.filter((e) => e.id !== id));
    onChangeRouter({
      ...cur,
      entries: next,
      activeEntryId: cur.activeEntryId === id ? next[0]?.id : cur.activeEntryId,
    });
  };

  const moveEntry = (idx: number, dir: -1 | 1) => {
    const next = [...orderedEntries];
    const swapIdx = idx + dir;
    if (swapIdx < 0 || swapIdx >= next.length) return;
    [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
    onChangeRouter({
      ...routerRef.current,
      entries: next.map((e, i) => ({ ...e, priorityOrder: i })),
    });
  };

  const applyTestOutcome = (
    target: AiRouterConfig,
    entry: RouterKeyEntry,
    res: Awaited<ReturnType<typeof testRouterEntry>>
  ): { next: AiRouterConfig; ok: boolean } => {
    if (res.ok) {
      return {
        ok: true,
        next: markRouterEntrySuccess(target, entry.id, {
          nowMs: Date.now(),
          modelId: entry.defaultModel,
          routedVia: res.transportUsed,
          rateHeaders: res.rateHeaders,
        }),
      };
    }
    const cls = classifyRouterError({
      providerId: entry.providerId,
      status: res.status,
      message: res.error,
    });
    return {
      ok: false,
      next: markRouterEntryFailure(target, entry.id, cls, res.error || 'Test failed', res.status, {
        nowMs: Date.now(),
        modelId: entry.defaultModel,
        rateHeaders: res.rateHeaders,
        isTestProbe: true,
      }),
    };
  };

  const handleTestSingle = async (entry: RouterKeyEntry) => {
    setTestingId(entry.id);
    try {
      const res = await testRouterEntry(entry, { bridge, probeMode: 'catalog' });
      const { next, ok } = applyTestOutcome(routerRef.current, entry, res);
      routerRef.current = next;
      onChangeRouter(next);
      if (ok) {
        onToast(`${entry.label} ready (${res.latencyMs}ms via ${res.transportUsed}).`, 'success');
      } else {
        onToast(`${entry.label}: ${res.error || 'Test failed'}`, 'error');
      }
    } finally {
      setTestingId(null);
    }
  };

  const handleTestGroup = async (providerId: RouterProviderId) => {
    const enabled = orderedEntries.filter((e) => e.providerId === providerId && e.enabled);
    if (enabled.length === 0) return;
    setTestingGroup(providerId);
    let passed = 0;
    try {
      for (const entry of enabled) {
        // Quota-safe validation: zero POST spam during bulk/group testing!
        const res = await testRouterEntry(entry, { bridge, probeMode: 'catalog' });
        const { next, ok } = applyTestOutcome(routerRef.current, entry, res);
        if (ok) passed++;
        routerRef.current = next;
        onChangeRouter(next);
      }
      const preset = getRouterPreset(providerId);
      onToast(
        `Verified ${enabled.length} ${preset.shortName} route${enabled.length === 1 ? '' : 's'} (zero-cost check): ${passed} ready.`,
        passed > 0 ? 'success' : 'error'
      );
    } finally {
      setTestingGroup(null);
    }
  };

  const handleSyncAllCatalogs = async () => {
    const enabled = orderedEntries.filter((e) => e.enabled && e.providerId !== 'custom');
    const providers = Array.from(new Set(enabled.map((e) => e.providerId)));
    if (providers.length === 0) {
      providers.push('openrouter', 'kilo');
    }
    setSyncingCatalogs(true);
    let syncedCount = 0;
    try {
      let nextRouter = routerRef.current;
      for (const pid of providers) {
        const seed =
          nextRouter.entries.find((e) => e.providerId === pid && e.enabled && sanitizeApiKey(e.apiKey)) ||
          nextRouter.entries.find((e) => e.providerId === pid && e.enabled);
        const catalog = await syncProviderFreeCatalog(pid, seed, {
          existingCatalog: nextRouter.providerCatalogs?.[pid],
          healthCache: nextRouter.modelHealthCache,
          force: true,
        });
        setCachedProviderFreeCatalog(catalog);
        if (catalog.source === 'live') syncedCount++;
        nextRouter = {
          ...nextRouter,
          providerCatalogs: {
            ...(nextRouter.providerCatalogs || {}),
            [pid]: catalog,
          },
        };
      }
      const healed = autoHealRouterEntries(nextRouter);
      routerRef.current = healed.config;
      onChangeRouter(healed.config);
      onToast(
        `Synced ${syncedCount}/${providers.length} live free catalogs.${healed.healedCount > 0 ? ` Auto-healed ${healed.healedCount} route${healed.healedCount === 1 ? '' : 's'}.` : ''}`,
        syncedCount > 0 ? 'success' : 'info'
      );
    } finally {
      setSyncingCatalogs(false);
    }
  };

  const handleVerifyNvidiaModelsPaced = async () => {
    const nvEntries = orderedEntries.filter((e) => e.providerId === 'nvidia' && e.enabled && sanitizeApiKey(e.apiKey));
    if (nvEntries.length === 0) {
      onToast('Add an enabled NVIDIA NIM key first.', 'info');
      return;
    }
    const seed = nvEntries[0];
    const preset = getRouterPreset('nvidia');
    const liveCat = routerRef.current.providerCatalogs?.nvidia || getCachedProviderFreeCatalog('nvidia');
    const candidates = Array.from(
      new Set([
        ...preset.suggestedModels,
        ...(liveCat?.models.map((m) => m.id) || []),
      ])
    )
      .filter((m) => m && !isRetiredNvidiaModel(m))
      .slice(0, 5);

    setVerifyingNvidia(true);
    try {
      let verifiedModel: string | null = null;
      let nextHealth = { ...(routerRef.current.modelHealthCache || {}) };
      for (let i = 0; i < candidates.length; i++) {
        const modelId = candidates[i];
        const res = await testRouterEntry(
          { ...seed, defaultModel: modelId },
          { bridge, probeMode: 'inference' }
        );
        if (res.ok) {
          verifiedModel = modelId;
          nextHealth = recordModelHealthSuccess(nextHealth, 'nvidia', modelId, {
            latencyMs: res.latencyMs,
            nowMs: Date.now(),
          });
          break;
        }
        nextHealth = recordModelHealthFailure(
          nextHealth,
          'nvidia',
          modelId,
          res.status,
          res.error || 'Probe failed',
          Date.now()
        );
        if (i < candidates.length - 1) {
          await new Promise((r) => setTimeout(r, 800));
        }
      }
      let nextRouter: AiRouterConfig = {
        ...routerRef.current,
        modelHealthCache: nextHealth,
      };
      if (verifiedModel) {
        nextRouter = setModelForRouterGroup(nextRouter, 'nvidia', verifiedModel);
        onToast(`Verified ${verifiedModel} — shared across all ${nvEntries.length} NVIDIA keys.`, 'success');
      } else {
        onToast('No candidate NVIDIA model passed the paced check. Quarantined failing models.', 'error');
      }
      routerRef.current = nextRouter;
      onChangeRouter(nextRouter);
    } finally {
      setVerifyingNvidia(false);
    }
  };

  const handleSetModelForGroup = (providerId: RouterProviderId, modelId: string) => {
    const cleanModel = modelId.trim();
    const preset = getRouterPreset(providerId);
    if (!cleanModel) {
      onToast(`Select or enter a model ID for ${preset.shortName}.`, 'info');
      return;
    }
    const next = setModelForRouterGroup(routerRef.current, providerId, cleanModel);
    routerRef.current = next;
    onChangeRouter(next);
    setGroupModelDrafts((prev) => ({ ...prev, [providerId]: cleanModel }));
    setGroupModelCustomId(null);
    const count = next.entries.filter((e) => e.providerId === providerId).length;
    onToast(`Switched ${count} ${preset.shortName} route${count === 1 ? '' : 's'} to ${cleanModel}.`, 'success');
  };

  const handleFetchGroupModels = async (providerId: RouterProviderId) => {
    const preset = getRouterPreset(providerId);
    const groupEntries = orderedEntries.filter((e) => e.providerId === providerId && e.enabled);
    const seed = groupEntries.find((e) => sanitizeApiKey(e.apiKey)) || groupEntries[0];
    if (!seed) {
      onToast(`Add an enabled ${preset.shortName} route first to fetch models.`, 'info');
      return;
    }
    setFetchingGroupModels(providerId);
    try {
      const res = await fetchRouterEntryModels(seed, { bridge });
      if (!res.ok) {
        onToast(`Could not fetch ${preset.shortName} models: ${res.error || 'Failed'}`, 'error');
        return;
      }
      const activeList = filterActiveChatModels(providerId, res.models);
      const models = activeList.length > 0 ? activeList : res.models;
      if (models.length === 0) {
        onToast(`No active models returned by ${preset.shortName}.`, 'info');
        return;
      }
      setCachedRouterModels(providerId, models);
      const cur = routerRef.current;
      const next: AiRouterConfig = {
        ...cur,
        entries: cur.entries.map((e) =>
          e.providerId === providerId
            ? { ...e, models: Array.from(new Set([...models, ...(e.models || [])])) }
            : e
        ),
      };
      routerRef.current = next;
      onChangeRouter(next);
      const preferred = pickPreferredChatModel(providerId, models, groupModelDrafts[providerId]);
      if (preferred) {
        setGroupModelDrafts((prev) => ({ ...prev, [providerId]: preferred }));
      }
      onToast(`Loaded ${models.length} active ${preset.shortName} model${models.length === 1 ? '' : 's'}.`, 'success');
    } finally {
      setFetchingGroupModels(null);
    }
  };

  const openInlineEdit = (entry: RouterKeyEntry) => {
    if (editingEntryId === entry.id) {
      setEditingEntryId(null);
      return;
    }
    setEditingEntryId(entry.id);
    setEditKeyDraft(entry.apiKey || '');
    setEditKeyReveal(false);
    setEditAccountIdDraft(entry.accountId || '');
    setEditBaseUrlDraft(entry.baseUrl || '');
  };

  const handleSaveInlineEdit = (entry: RouterKeyEntry) => {
    const preset = getRouterPreset(entry.providerId);
    const cleanedKey = sanitizeApiKey(editKeyDraft);
    if (entry.providerId !== 'custom' && !cleanedKey) {
      onToast(`API key for ${preset.shortName} cannot be empty.`, 'error');
      return;
    }
    if (entry.providerId === 'cloudflare' && !isValidCloudflareAccountId(editAccountIdDraft)) {
      onToast('Cloudflare Account ID must be a 32-character lowercase hex string.', 'error');
      return;
    }
    if (entry.providerId === 'custom' && !editBaseUrlDraft.trim()) {
      onToast('Base URL is required for Custom endpoints.', 'error');
      return;
    }

    const patch: Partial<RouterKeyEntry> = {
      apiKey: cleanedKey,
      maskedKey: cleanedKey ? maskGeminiKey(cleanedKey) : '(no key)',
      status: 'untested',
      lastError: undefined,
      lastStatus: undefined,
      cooldownUntil: undefined,
      failCount: 0,
    };
    if (entry.providerId === 'cloudflare') {
      patch.accountId = editAccountIdDraft.trim().toLowerCase();
    }
    if (entry.providerId === 'custom') {
      patch.baseUrl = editBaseUrlDraft.trim();
    }
    updateEntry(entry.id, patch);
    setEditingEntryId(null);
    onToast(`Updated ${entry.label}. Click Test to verify.`, 'success');
  };

  const handleTestAll = async () => {
    const enabled = orderedEntries.filter((e) => e.enabled);
    if (enabled.length === 0) return;
    setTestingAll(true);
    let passed = 0;
    try {
      for (const entry of enabled) {
        const res = await testRouterEntry(entry, { bridge, probeMode: 'catalog' });
        const { next, ok } = applyTestOutcome(routerRef.current, entry, res);
        if (ok) passed++;
        routerRef.current = next;
        onChangeRouter(next);
      }
      onToast(`Verified ${enabled.length} route${enabled.length === 1 ? '' : 's'} (zero-cost check): ${passed} ready.`, passed > 0 ? 'success' : 'error');
    } finally {
      setTestingAll(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-sky-500/25 bg-tc-panel p-3.5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <Shield className="h-4 w-4 text-sky-700 dark:text-sky-400" />
            <h3 className="text-sm font-semibold text-tc-text">AI Router</h3>
          </div>
          <button
            type="button"
            onClick={() => {
              if (freeOnlyLock) {
                setFreeLockModalOpen(true);
              } else {
                const healed = autoHealRouterEntries({ ...router, freeOnlyLock: true });
                onChangeRouter(healed.config);
                onToast('Free-Only Lock turned ON — paid/unverified models are blocked.', 'success');
              }
            }}
            aria-label="Toggle Free-Only Lock"
            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10.5px] font-medium transition-colors ${
              freeOnlyLock
                ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25'
                : 'border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-200 hover:bg-amber-500/25'
            }`}
          >
            {freeOnlyLock ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
            <span>Free-Only Lock: {freeOnlyLock ? 'ON' : 'OFF'}</span>
          </button>
          <span
            className={`rounded border px-2 py-0.5 font-mono text-[10.5px] tabular-nums ${
              summary.enabledCount === 0
                ? 'border-tc-border bg-tc-surface text-tc-muted'
                : summary.readyCount === 0
                ? 'border-red-500/40 bg-red-500/15 text-red-800 dark:text-red-200'
                : summary.readyCount < summary.enabledCount
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            }`}
          >
            {summary.summaryPill}
          </span>
          <span
            title={`${persistenceMeta.description} Note: once decrypted in browser memory, same-origin malicious JavaScript could access it.`}
            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px] ${
              persistenceMeta.tone === 'success'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : persistenceMeta.tone === 'info'
                ? 'border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                : 'border-tc-border bg-tc-surface text-tc-muted'
            }`}
          >
            <Lock className="h-2.5 w-2.5" />
            {persistenceMeta.label}
          </span>
          {latestCatalogSyncTs > 0 && (
            <span className="font-mono text-[9.5px] text-tc-subtle tabular-nums">
              Catalog synced {Math.max(1, Math.round((nowMs - latestCatalogSyncTs) / 60_000))}m ago
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <select
            aria-label="Auto-Routing Profile"
            value={router.mode}
            onChange={(e) => {
              const nextMode = e.target.value as RouterRoutingMode;
              const profile: AutoRoutingProfile | undefined =
                nextMode === 'balanced' || nextMode === 'fastest' || nextMode === 'coding' || nextMode === 'failover'
                  ? nextMode
                  : router.autoRoutingProfile;
              onChangeRouter({
                ...router,
                mode: nextMode,
                autoRoutingProfile: profile,
              });
            }}
            className="rounded border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text-2 outline-none focus:border-sky-500"
          >
            <option value="balanced">Balanced Free</option>
            <option value="fastest">Fastest Free</option>
            <option value="coding">Coding & Tools</option>
            <option value="failover">Failover Order</option>
            <option value="round-robin">Round-Robin</option>
            <option value="lowest-usage">Lowest Usage %</option>
          </select>

          <button
            type="button"
            onClick={handleSyncAllCatalogs}
            disabled={syncingCatalogs}
            className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/20 disabled:opacity-40"
          >
            {syncingCatalogs ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
            Sync Now
          </button>

          <button
            type="button"
            onClick={() => openAddModal('nvidia')}
            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Provider / Key
          </button>

          <button
            type="button"
            onClick={() => setBulkOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text-2 hover:border-sky-500/40"
          >
            <Upload className="h-3 w-3" />
            Bulk Import
          </button>

          <button
            type="button"
            onClick={handleTestAll}
            disabled={testingAll || orderedEntries.length === 0}
            className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text-2 hover:border-sky-500/40 disabled:opacity-40"
          >
            {testingAll ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
            Test All
          </button>

          <button
            type="button"
            onClick={() => {
              onChangeRouter(resetAllRouterCooldowns(router));
              onToast('Cleared all AI Router cooldown timers.', 'info');
            }}
            disabled={orderedEntries.length === 0}
            className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text-2 hover:border-amber-500/40 disabled:opacity-40"
          >
            <RotateCcw className="h-3 w-3" />
            Reset Cooldowns
          </button>
        </div>
      </div>

      {/* Auto-Heal Summary Banner */}
      {router.autoHealNotice && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-emerald-500/30 bg-emerald-500/[0.08] px-2.5 py-1.5 text-[11px] text-emerald-800 dark:text-emerald-200">
          <span className="inline-flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-300" />
            {router.autoHealNotice}
          </span>
          <button
            type="button"
            onClick={() => onChangeRouter({ ...router, autoHealNotice: undefined })}
            aria-label="Dismiss auto-heal notice"
            className="rounded p-0.5 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Gentle Dismissible Gemini Free Tier Info Badge */}
      {hasGeminiRoutes && !router.geminiFreeTierNoticeDismissed && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-sky-500/25 bg-sky-500/[0.06] px-2.5 py-1.5 text-[10.5px] text-sky-800 dark:text-sky-200/90">
          <span className="inline-flex items-center gap-1.5">
            <Info className="h-3.5 w-3.5 shrink-0 text-sky-700 dark:text-sky-300" />
            Gemini Free Tier quota is enforced per Google Cloud project — multiple keys in the same project share quota.
          </span>
          <button
            type="button"
            onClick={() => onChangeRouter({ ...router, geminiFreeTierNoticeDismissed: true })}
            aria-label="Dismiss Gemini Free Tier info"
            className="rounded p-0.5 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Collapsible Auto-Quarantined Models Pill */}
      {quarantinedModels.length > 0 && (
        <div className="rounded border border-amber-500/25 bg-amber-500/[0.05]">
          <button
            type="button"
            onClick={() => setQuarantineOpen((v) => !v)}
            className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[10.5px] text-amber-800 dark:text-amber-200"
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              {quarantineOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              Auto-Quarantined Models ({quarantinedModels.length})
            </span>
            <span className="font-mono text-[9.5px] text-amber-700 dark:text-amber-300/75">
              402 paid · 410 retired · 404 missing
            </span>
          </button>
          {quarantineOpen && (
            <div className="space-y-1 border-t border-amber-500/20 px-2.5 py-2">
              {quarantinedModels.map((rec) => (
                <div
                  key={`${rec.providerId}:${rec.modelId}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10px]"
                >
                  <div className="min-w-0 flex items-center gap-1.5">
                    <span className="font-mono text-tc-text-2 truncate">
                      {rec.providerId}:{rec.modelId}
                    </span>
                    <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1 py-0.2 font-mono text-[8.5px] text-amber-800 dark:text-amber-200">
                      {rec.reason === 'paid_402'
                        ? '402 Paid-blocked'
                        : rec.reason === 'retired_410'
                        ? '410 Retired'
                        : rec.reason === 'degraded_outage'
                        ? 'Degraded outage (30m)'
                        : '404 Not found'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onChangeRouter({
                        ...router,
                        modelHealthCache: unquarantineModel(
                          router.modelHealthCache,
                          rec.providerId,
                          rec.modelId
                        ),
                      });
                      onToast(`Un-quarantined ${rec.providerId}:${rec.modelId}.`, 'info');
                    }}
                    className="rounded border border-tc-border-strong bg-tc-elevated px-1.5 py-0.5 text-[9.5px] text-tc-text-2 hover:border-sky-500/50"
                  >
                    Un-quarantine
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Independent Provider & Capability Catalog Browser */}
      <IndependentCatalogPanel
        router={router}
        onSelectProviderToAdd={(pid) => openAddModal(pid)}
      />

      {/* Bulk Import Panel */}
      {bulkOpen && (
        <div className="space-y-2 rounded border border-tc-border bg-tc-surface p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-tc-text-2">
              <span>Bulk paste API keys (one per line):</span>
              <label className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] text-emerald-700 dark:text-emerald-300">
                <input
                  type="checkbox"
                  checked={bulkAutoDetect}
                  onChange={(e) => setBulkAutoDetect(e.target.checked)}
                  className="h-3 w-3 accent-emerald-500"
                />
                Auto-detect from key prefix
              </label>
              <span className="text-tc-subtle">fallback:</span>
              <select
                aria-label="Bulk import fallback provider"
                value={bulkProvider}
                onChange={(e) => setBulkProvider(e.target.value as RouterProviderId)}
                className="rounded border border-tc-border bg-tc-panel px-1.5 py-0.5 font-mono text-[10.5px] text-tc-text"
              >
                {ROUTER_PROVIDER_PRESETS.filter((p) => p.id !== 'custom').map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.shortName}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" onClick={() => setBulkOpen(false)} className="text-tc-subtle hover:text-tc-text-2">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <textarea
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            rows={3}
            placeholder="Paste keys (nvapi-, sk-or-, gsk_, AIza, or unprefixed) — one per line…"
            className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-[11px] text-tc-text focus:border-sky-500 focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={handleBulkImport}
              className="rounded bg-emerald-500 px-3 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400"
            >
              Import Keys (Auto Free)
            </button>
          </div>
        </div>
      )}

      {/* Provider Filter Chips & Search */}
      {orderedEntries.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-tc-border bg-tc-surface p-2">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setProviderFilter('all')}
              className={`rounded border px-2 py-0.5 text-[10.5px] font-medium transition-colors tabular-nums ${
                providerFilter === 'all'
                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-800 dark:text-sky-200'
                  : 'border-tc-border bg-tc-surface text-tc-muted hover:text-tc-text-2'
              }`}
            >
              All ({summary.readyCount}/{summary.enabledCount})
            </button>
            {entryProviders.map((pid) => {
              const pPreset = getRouterPreset(pid);
              const pSum = getRouterStatusSummary(router, { nowMs, filterProviderId: pid });
              const active = providerFilter === pid;
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() => setProviderFilter(active ? 'all' : pid)}
                  className={`rounded border px-2 py-0.5 text-[10.5px] font-medium transition-colors tabular-nums ${
                    active
                      ? 'border-sky-500/50 bg-sky-500/15 text-sky-800 dark:text-sky-200'
                      : 'border-tc-border bg-tc-surface text-tc-muted hover:text-tc-text-2'
                  }`}
                >
                  {pPreset.shortName} ({pSum.readyCount}/{pSum.enabledCount})
                </button>
              );
            })}
          </div>
          <div className="relative min-w-[170px] flex-1 sm:flex-initial">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-tc-subtle" />
            <input
              type="text"
              value={routeSearch}
              onChange={(e) => setRouteSearch(e.target.value)}
              placeholder="Search routes, models, tags…"
              aria-label="Filter AI Router routes"
              className="w-full rounded border border-tc-border bg-tc-canvas py-1 pl-6 pr-2 text-[11px] text-tc-text placeholder:text-tc-subtle focus:border-sky-500 focus:outline-none"
            />
          </div>
        </div>
      )}

      {/* Route Cards (Collapsible Provider Groups) */}
      {orderedEntries.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded border border-dashed border-tc-border bg-tc-surface py-6 text-center">
          <p className="text-xs text-tc-muted">
            No routes configured yet. Add Gemini, NVIDIA NIM, Kilo, OpenRouter, Groq, Cohere, Cloudflare AI, Z.AI, Mistral, SiliconFlow, or a Custom OpenAI-compatible key.
          </p>
          <button
            type="button"
            onClick={() => openAddModal('gemini')}
            className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25"
          >
            <Plus className="h-3.5 w-3.5" />
            Add First Route
          </button>
        </div>
      ) : filteredGroups.length === 0 ? (
        <div className="rounded border border-dashed border-tc-border bg-tc-surface py-5 text-center text-xs text-tc-muted">
          No routes match your current filter.
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredGroups.map(({ providerId, preset: groupPreset, items, groupSummary }) => {
            const isCollapsed = Boolean(collapsedGroups[providerId]);
            const isGroupTesting = testingGroup === providerId;
            const isGroupFetching = fetchingGroupModels === providerId;
            const cachedCatalog = getCachedRouterModels(providerId);
            const liveFreeCatalog =
              router.providerCatalogs?.[providerId] || getCachedProviderFreeCatalog(providerId);
            const rawGroupModels = Array.from(
              new Set([
                ...(liveFreeCatalog?.models.map((m) => m.id) || []),
                ...groupPreset.suggestedModels,
                ...cachedCatalog,
                ...items.flatMap(({ entry }) => entry.models || []),
              ])
            ).filter(Boolean);
            const baseGroupModels =
              providerId === 'nvidia'
                ? filterActiveChatModels('nvidia', rawGroupModels)
                : rawGroupModels;
            const groupModels = freeOnlyLock
              ? baseGroupModels.filter(
                  (m) =>
                    isModelAllowedUnderFreeLock(providerId, m, {
                      catalog: liveFreeCatalog,
                      healthCache: router.modelHealthCache,
                      entry: items[0]?.entry,
                      allowCuratedFallback: true,
                    }).allowed
                )
              : baseGroupModels;
            const paidHiddenInGroup =
              freeOnlyLock
                ? Math.max(liveFreeCatalog?.paidBlockedCount || 0, baseGroupModels.length - groupModels.length)
                : 0;
            const selectedGroupModel =
              groupModelDrafts[providerId] ||
              groupModels[0] ||
              groupPreset.defaultModel ||
              '';
            const retiredNvidiaCount =
              providerId === 'nvidia'
                ? items.filter(({ entry }) => isRetiredNvidiaModel(entry.defaultModel)).length
                : 0;

            return (
              <div
                key={providerId}
                className="overflow-hidden rounded-md border border-tc-border bg-tc-surface"
                data-router-group={providerId}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-tc-border bg-tc-surface px-2.5 py-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedGroups((prev) => ({ ...prev, [providerId]: !prev[providerId] }))
                    }
                    className="flex min-w-0 items-center gap-1.5 text-left"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-tc-muted" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-tc-muted" />
                    )}
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${PROVIDER_BADGE_CLASS[providerId]}`}>
                      {groupPreset.shortName}
                    </span>
                    {groupPreset.name !== groupPreset.shortName && (
                      <span className="text-[11px] font-medium text-tc-text-2 truncate">
                        {groupPreset.name}
                      </span>
                    )}
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                        groupSummary.readyCount === 0
                          ? 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300'
                          : groupSummary.readyCount < groupSummary.enabledCount
                          ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                          : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {groupSummary.readyCount}/{groupSummary.enabledCount} ready
                    </span>
                  </button>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {groupModelCustomId === providerId ? (
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          autoFocus
                          value={groupModelDrafts[providerId] || ''}
                          onChange={(e) =>
                            setGroupModelDrafts((prev) => ({ ...prev, [providerId]: e.target.value }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              handleSetModelForGroup(providerId, groupModelDrafts[providerId] || '');
                            } else if (e.key === 'Escape') {
                              setGroupModelCustomId(null);
                            }
                          }}
                          placeholder="model-id"
                          aria-label={`Custom model ID for ${groupPreset.shortName} group`}
                          className="w-40 rounded border border-sky-500/60 bg-tc-canvas px-1.5 py-0.5 font-mono text-[10px] text-tc-text focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleSetModelForGroup(providerId, groupModelDrafts[providerId] || '')
                          }
                          className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25"
                        >
                          Apply
                        </button>
                        <button
                          type="button"
                          onClick={() => setGroupModelCustomId(null)}
                          aria-label="Cancel custom group model"
                          className="rounded p-0.5 text-tc-subtle hover:text-tc-text-2"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <select
                          aria-label={`Set model for ${groupPreset.shortName} group`}
                          value={selectedGroupModel}
                          onChange={(e) => {
                            if (e.target.value === '__custom__') {
                              setGroupModelCustomId(providerId);
                              return;
                            }
                            setGroupModelDrafts((prev) => ({ ...prev, [providerId]: e.target.value }));
                          }}
                          className="max-w-[260px] rounded border border-tc-border bg-tc-panel px-1.5 py-0.5 font-mono text-[10px] text-tc-text-2 hover:border-sky-500/50 focus:border-sky-500 focus:outline-none"
                        >
                          {groupModels.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                          <option value="__custom__">Custom model ID…</option>
                        </select>
                        <button
                          type="button"
                          onClick={() => handleSetModelForGroup(providerId, selectedGroupModel)}
                          className="rounded border border-tc-border bg-tc-elevated px-2 py-0.5 text-[10px] font-medium text-tc-text-2 hover:border-sky-500/50"
                        >
                          Set Model for Group
                        </button>
                      </div>
                    )}

                    {paidHiddenInGroup > 0 && (
                      <span className="rounded border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-amber-800 dark:text-amber-200/90">
                        {paidHiddenInGroup} paid hidden by Free-Only Lock
                      </span>
                    )}

                    {providerId === 'nvidia' && (
                      <button
                        type="button"
                        onClick={handleVerifyNvidiaModelsPaced}
                        disabled={verifyingNvidia || testingAll || groupSummary.enabledCount === 0}
                        title="Test 1 model candidate at a time with backoff and share the working model across all NVIDIA keys"
                        className="inline-flex items-center gap-1 rounded border border-lime-500/40 bg-lime-500/10 px-2 py-0.5 text-[10px] text-lime-800 dark:text-lime-200 hover:bg-lime-500/20 disabled:opacity-40"
                      >
                        {verifyingNvidia ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : 'Verify NVIDIA Models'}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleFetchGroupModels(providerId)}
                      disabled={isGroupFetching || testingAll || groupSummary.enabledCount === 0}
                      title={`Fetch active models from ${groupPreset.shortName}`}
                      className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-elevated px-2 py-0.5 text-[10px] text-tc-text-2 hover:border-sky-500/50 disabled:opacity-40"
                    >
                      {isGroupFetching ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : 'Fetch Models'}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleTestGroup(providerId)}
                      disabled={isGroupTesting || testingAll || groupSummary.enabledCount === 0}
                      className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-elevated px-2 py-0.5 text-[10px] text-tc-text-2 hover:border-sky-500/50 disabled:opacity-40"
                    >
                      {isGroupTesting ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <RefreshCw className="h-2.5 w-2.5" />}
                      Test Group
                    </button>
                  </div>
                </div>

                {!isCollapsed && retiredNvidiaCount > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/[0.08] px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
                    <span className="inline-flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-300" />
                      {retiredNvidiaCount} NVIDIA route{retiredNvidiaCount === 1 ? ' uses' : 's use'} a retired model (410 EOL).
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        handleSetModelForGroup('nvidia', 'nvidia/nemotron-3.5-super-vl-120b-a12b')
                      }
                      className="rounded border border-amber-400/50 bg-amber-500/20 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 dark:text-amber-100 hover:bg-amber-500/30"
                    >
                      Migrate to nvidia/nemotron-3.5-super-vl-120b-a12b
                    </button>
                  </div>
                )}

                {!isCollapsed && (
                  <div className="space-y-2 p-2">
                    {items.map(({ entry, globalIndex }) => {
                      const preset = getRouterPreset(entry.providerId);
                      const pill = formatRouterEntryStatusPill(entry, nowMs);
                      const tagKey = entry.orgOrProjectTag ? `${entry.providerId}:${entry.orgOrProjectTag.toLowerCase()}` : '';
                      const hasDupTag = tagKey && duplicateTags.has(tagKey);
                      const revealed = Boolean(revealedIds[entry.id]);
                      const isEditingThis = editingEntryId === entry.id;
                      const isOpenRouterPaid =
                        entry.providerId === 'openrouter' && isOpenRouterPaidModelSlug(entry.defaultModel);
                      const showCf10000Hint =
                        entry.providerId === 'cloudflare' &&
                        /\b10000\b/.test(entry.lastError || '') &&
                        !(entry.lastError || '').includes('Workers AI Read');

                      const rawModelChoices = Array.from(
                        new Set([
                          ...(entry.defaultModel ? [entry.defaultModel] : []),
                          ...preset.suggestedModels,
                          ...cachedCatalog,
                          ...(entry.models || []),
                        ])
                      ).filter(Boolean);
                      const modelChoices =
                        entry.providerId === 'nvidia'
                          ? rawModelChoices.filter(
                              (m) => m === entry.defaultModel || !isRetiredNvidiaModel(m)
                            )
                          : rawModelChoices;

                      const pillCls =
                        pill.tone === 'green'
                          ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : pill.tone === 'amber'
                          ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                          : pill.tone === 'red'
                          ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                          : 'border-tc-border bg-tc-elevated/70 text-tc-muted';

                      return (
                        <div
                          key={entry.id}
                          className={`rounded-md border p-2.5 transition-colors ${
                            entry.enabled ? 'border-tc-border bg-tc-surface' : 'border-tc-border bg-tc-panel opacity-65'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <div className="flex items-center gap-0.5">
                                <button
                                  type="button"
                                  onClick={() => moveEntry(globalIndex, -1)}
                                  disabled={globalIndex === 0}
                                  aria-label="Move route up"
                                  className="rounded p-0.5 text-tc-subtle hover:bg-tc-elevated hover:text-tc-text-2 disabled:opacity-25"
                                >
                                  <ArrowUp className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => moveEntry(globalIndex, 1)}
                                  disabled={globalIndex === orderedEntries.length - 1}
                                  aria-label="Move route down"
                                  className="rounded p-0.5 text-tc-subtle hover:bg-tc-elevated hover:text-tc-text-2 disabled:opacity-25"
                                >
                                  <ArrowDown className="h-3 w-3" />
                                </button>
                              </div>

                              <span className="font-mono text-[10px] text-tc-subtle tabular-nums">#{globalIndex + 1}</span>
                              <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${PROVIDER_BADGE_CLASS[entry.providerId]}`}>
                                {preset.shortName}
                              </span>

                              <input
                                type="text"
                                value={entry.label}
                                onChange={(e) => updateEntry(entry.id, { label: e.target.value })}
                                aria-label="Route label"
                                className="w-28 sm:w-36 rounded border border-transparent bg-transparent px-1 py-0.5 text-[11.5px] font-medium text-tc-text hover:border-tc-border focus:border-sky-500 focus:bg-tc-canvas focus:outline-none"
                              />

                              {editingModelId === entry.id ? (
                                <input
                                  type="text"
                                  autoFocus
                                  value={editingModelDraft}
                                  onChange={(e) => setEditingModelDraft(e.target.value)}
                                  onBlur={() => {
                                    const trimmed = editingModelDraft.trim();
                                    if (trimmed && trimmed !== entry.defaultModel) {
                                      updateEntry(entry.id, { defaultModel: trimmed });
                                    }
                                    setEditingModelId(null);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.currentTarget.blur();
                                    } else if (e.key === 'Escape') {
                                      setEditingModelDraft(entry.defaultModel || '');
                                      setEditingModelId(null);
                                    }
                                  }}
                                  aria-label="Custom route model ID"
                                  className="w-48 rounded border border-sky-500/60 bg-tc-canvas px-1.5 py-0.5 font-mono text-[10.5px] text-tc-text focus:outline-none"
                                />
                              ) : (
                                <select
                                  aria-label={`Model for ${entry.label}`}
                                  value={entry.defaultModel || modelChoices[0] || ''}
                                  onChange={(e) => {
                                    if (e.target.value === '__custom__') {
                                      setEditingModelDraft(entry.defaultModel || '');
                                      setEditingModelId(entry.id);
                                      return;
                                    }
                                    updateEntry(entry.id, { defaultModel: e.target.value });
                                  }}
                                  className="max-w-[210px] rounded border border-tc-border bg-tc-panel px-1.5 py-0.5 font-mono text-[10px] text-tc-text-2 hover:border-sky-500/50 focus:border-sky-500 focus:outline-none"
                                >
                                  {modelChoices.map((m) => (
                                    <option key={m} value={m}>
                                      {entry.providerId === 'nvidia' && isRetiredNvidiaModel(m)
                                        ? `${m} (retired)`
                                        : m}
                                    </option>
                                  ))}
                                  <option value="__custom__">Custom model ID…</option>
                                </select>
                              )}

                              <span className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-panel px-1.5 py-0.5 font-mono text-[10px] text-tc-muted">
                                {revealed ? entry.apiKey || '(none)' : entry.maskedKey}
                                {entry.apiKey && (
                                  <button
                                    type="button"
                                    onClick={() => setRevealedIds((p) => ({ ...p, [entry.id]: !p[entry.id] }))}
                                    className="text-tc-subtle hover:text-tc-text-2"
                                    aria-label={revealed ? 'Mask key' : 'Reveal key'}
                                  >
                                    {revealed ? <EyeOff className="h-2.5 w-2.5" /> : <Eye className="h-2.5 w-2.5" />}
                                  </button>
                                )}
                              </span>

                              <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${pillCls}`}>
                                {pill.label}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => updateEntry(entry.id, { supportsTools: entry.supportsTools === false })}
                                title="Prefer this route when tool calling is active"
                                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${
                                  entry.supportsTools !== false
                                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                    : 'border-tc-border bg-tc-surface text-tc-subtle'
                                }`}
                              >
                                <Wrench className="h-2.5 w-2.5" />
                                Tools OK
                              </button>

                              <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-tc-border bg-tc-elevated px-1.5 py-0.5 text-[10px] text-tc-text-2">
                                <input
                                  type="checkbox"
                                  checked={entry.enabled}
                                  onChange={(e) => updateEntry(entry.id, { enabled: e.target.checked })}
                                  className="h-3 w-3 accent-emerald-500"
                                />
                                Enabled
                              </label>

                              <button
                                type="button"
                                onClick={() => openInlineEdit(entry)}
                                aria-label={`Edit ${entry.label}`}
                                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] ${
                                  isEditingThis
                                    ? 'border-sky-500/60 bg-sky-500/15 text-sky-800 dark:text-sky-200'
                                    : 'border-tc-border bg-tc-elevated text-tc-text-2 hover:border-sky-500/50'
                                }`}
                              >
                                <Pencil className="h-2.5 w-2.5" />
                                Edit
                              </button>

                              <button
                                type="button"
                                onClick={() => handleTestSingle(entry)}
                                disabled={testingId === entry.id || testingAll || isGroupTesting}
                                className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-elevated px-2 py-0.5 text-[10px] text-tc-text-2 hover:border-sky-500/50 disabled:opacity-50"
                              >
                                {testingId === entry.id ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : 'Test'}
                              </button>

                              <button
                                type="button"
                                onClick={() => deleteEntry(entry.id)}
                                aria-label={`Remove ${entry.label}`}
                                className="rounded p-1 text-tc-subtle hover:bg-red-500/10 hover:text-red-300"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>

                          {/* Usage Bars & Live Rate-Limit Headers */}
                          {(entry.rpdLimit ||
                            entry.rpmLimit ||
                            entry.monthlyLimit ||
                            entry.rateHeaders?.remainingRequests !== undefined ||
                            entry.rateHeaders?.freeModelDailyLimit !== undefined ||
                            entry.requestsToday > 0) && (
                            <div className="mt-2 flex flex-wrap items-center gap-3">
                              {COMPACT_BAR(entry.requestsToday, entry.rpdLimit, 'Today')}
                              {COMPACT_BAR(entry.requestsThisMinute, entry.rpmLimit, 'Min')}
                              {COMPACT_BAR(entry.requestsThisMonth, entry.monthlyLimit, 'Month')}
                              {!entry.rpdLimit && !entry.monthlyLimit && (
                                <span className="font-mono text-[10px] text-tc-subtle tabular-nums">
                                  Today: {entry.requestsToday} req
                                </span>
                              )}
                              {entry.rateHeaders?.freeModelDailyLimit !== undefined && (
                                <span className="rounded border border-indigo-500/35 bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-indigo-800 dark:text-indigo-200 tabular-nums">
                                  Free daily: {entry.rateHeaders.freeModelDailyUsed ?? 0}/{entry.rateHeaders.freeModelDailyLimit}
                                </span>
                              )}
                              {entry.rateHeaders?.remainingRequests !== undefined && (
                                <span className="rounded border border-orange-500/30 bg-orange-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-orange-800 dark:text-orange-200 tabular-nums">
                                  Remaining: {entry.rateHeaders.remainingRequests}
                                  {entry.rateHeaders.limitRequests ? `/${entry.rateHeaders.limitRequests}` : ''} req
                                  {entry.rateHeaders.remainingTokens !== undefined ? ` · ${entry.rateHeaders.remainingTokens} tok` : ''}
                                </span>
                              )}
                              {entry.routedVia && (
                                <span className="font-mono text-[9.5px] text-tc-subtle">via {entry.routedVia}</span>
                              )}
                            </div>
                          )}

                          {isEditingThis && (
                            <div className="mt-2 space-y-2 rounded border border-sky-500/30 bg-tc-panel p-2.5">
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                <label className="block space-y-1 text-[10.5px] text-tc-text-2">
                                  <span>
                                    API Key {preset.keyPrefixHint ? `(${preset.keyPrefixHint})` : ''}
                                  </span>
                                  <div className="flex items-center gap-1">
                                    <input
                                      type={editKeyReveal ? 'text' : 'password'}
                                      value={editKeyDraft}
                                      onChange={(e) => setEditKeyDraft(e.target.value)}
                                      placeholder={preset.keyPrefixHint || 'Paste API key…'}
                                      aria-label={`API Key for ${entry.label}`}
                                      className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[11px] text-tc-text focus:border-sky-500 focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => setEditKeyReveal((v) => !v)}
                                      aria-label={editKeyReveal ? 'Hide key' : 'Show key'}
                                      className="rounded border border-tc-border bg-tc-surface p-1 text-tc-muted hover:text-tc-text-2"
                                    >
                                      {editKeyReveal ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                                    </button>
                                  </div>
                                </label>

                                {entry.providerId === 'cloudflare' && (
                                  <label className="block space-y-1 text-[10.5px] text-tc-text-2">
                                    <span>Cloudflare Account ID (32-char hex)</span>
                                    <input
                                      type="text"
                                      value={editAccountIdDraft}
                                      onChange={(e) => setEditAccountIdDraft(e.target.value)}
                                      placeholder="0123456789abcdef0123456789abcdef"
                                      aria-label={`Cloudflare Account ID for ${entry.label}`}
                                      className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[11px] text-tc-text focus:border-sky-500 focus:outline-none"
                                    />
                                  </label>
                                )}

                                {entry.providerId === 'custom' && (
                                  <label className="block space-y-1 text-[10.5px] text-tc-text-2">
                                    <span>Base URL</span>
                                    <input
                                      type="text"
                                      value={editBaseUrlDraft}
                                      onChange={(e) => setEditBaseUrlDraft(e.target.value)}
                                      placeholder="https://api.example.com/v1"
                                      aria-label={`Base URL for ${entry.label}`}
                                      className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[11px] text-tc-text focus:border-sky-500 focus:outline-none"
                                    />
                                  </label>
                                )}
                              </div>
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setEditingEntryId(null)}
                                  className="rounded border border-tc-border px-2 py-0.5 text-[10.5px] text-tc-text-2 hover:bg-tc-elevated"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleSaveInlineEdit(entry)}
                                  className="rounded bg-emerald-500 px-2.5 py-0.5 text-[10.5px] font-semibold text-zinc-950 hover:bg-emerald-400"
                                >
                                  Save Key
                                </button>
                              </div>
                            </div>
                          )}

                          {isOpenRouterPaid && (
                            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/25 bg-amber-500/[0.06] px-2 py-1 text-[10px] text-amber-800 dark:text-amber-200">
                              <span className="inline-flex items-center gap-1">
                                <AlertTriangle className="h-3 w-3 shrink-0 text-amber-700 dark:text-amber-300" />
                                Paid OpenRouter model slug (<span className="font-mono">{entry.defaultModel}</span>) — may fail without credits.
                              </span>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateEntry(entry.id, { defaultModel: `${entry.defaultModel}:free` })
                                  }
                                  className="rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-amber-800 dark:text-amber-100 hover:bg-amber-500/25"
                                >
                                  Switch to :free
                                </button>
                                <button
                                  type="button"
                                  onClick={() => updateEntry(entry.id, { defaultModel: 'openrouter/free' })}
                                  className="rounded border border-indigo-400/40 bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-indigo-800 dark:text-indigo-100 hover:bg-indigo-500/25"
                                >
                                  openrouter/free
                                </button>
                              </div>
                            </div>
                          )}

                          {hasDupTag && (
                            <div className="mt-1.5 flex items-center gap-1 text-[10px] text-amber-700 dark:text-amber-300">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              Duplicate org/project tag "{entry.orgOrProjectTag}" — keys in the same org/project may share quota.
                            </div>
                          )}

                          {entry.lastError && (
                            <div className="mt-1.5 rounded border border-red-500/20 bg-red-500/[0.06] px-2 py-1 font-mono text-[10px] text-red-800 dark:text-red-200/90 break-words">
                              {entry.lastError}
                              {entry.lastStatus === 403 && preset.forbiddenHint403 && (
                                <div className="mt-0.5 font-sans text-amber-800 dark:text-amber-200/90">{preset.forbiddenHint403}</div>
                              )}
                              {showCf10000Hint && (
                                <div className="mt-0.5 font-sans text-amber-800 dark:text-amber-200/90">{CLOUDFLARE_10000_HINT}</div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Optional Local Final Fallback Toggles + Privacy Notice */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-tc-border pt-2.5">
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-tc-text-2">
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={router.autoFallbackToFreeLlm}
              onChange={(e) => onChangeRouter({ ...router, autoFallbackToFreeLlm: e.target.checked })}
              className="h-3.5 w-3.5 accent-emerald-500"
            />
            <span>Fallback to FreeLLMAPI (127.0.0.1:31415)</span>
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={router.autoFallbackToOllama}
              onChange={(e) => onChangeRouter({ ...router, autoFallbackToOllama: e.target.checked })}
              className="h-3.5 w-3.5 accent-emerald-500"
            />
            <span>Fallback to Ollama Local (11434)</span>
          </label>
        </div>
        <span className="text-[10.5px] text-tc-subtle">
          Keys stay session-only in memory unless a Vault Passphrase or Server Vault is configured; only the single active key is sent per request. Free/trial tiers may log prompts — avoid pasting secrets.
        </span>
      </div>

      {/* Add Provider / Key Modal */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-xs" role="dialog" aria-modal="true" aria-label="Add Provider to AI Router">
          <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-tc-border-strong bg-tc-panel shadow-2xl">
            <div className="flex items-center justify-between border-b border-tc-border px-4 py-3">
              <div>
                <h4 className="text-sm font-semibold text-tc-text">Add Provider / Key to AI Router</h4>
                <p className="text-[11px] text-tc-muted">Choose a verified free-tier preset or add a custom OpenAI-compatible endpoint.</p>
              </div>
              <button type="button" onClick={() => setAddModalOpen(false)} className="rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-12 overflow-y-auto">
              {/* Left: Preset Picker */}
              <div className="border-b md:border-b-0 md:border-r border-tc-border p-3 md:col-span-5 space-y-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-tc-subtle" />
                  <input
                    type="text"
                    value={presetSearch}
                    onChange={(e) => setPresetSearch(e.target.value)}
                    placeholder="Search providers…"
                    className="w-full rounded border border-tc-border bg-tc-canvas py-1.5 pl-8 pr-2 text-xs text-tc-text placeholder:text-tc-subtle focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <div className="max-h-72 md:max-h-[380px] space-y-1 overflow-y-auto pr-0.5">
                  {filteredPresets.map((p) => {
                    const active = p.id === selectedPresetId;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => selectPreset(p.id)}
                        className={`w-full rounded border px-2.5 py-2 text-left transition-colors ${
                          active
                            ? 'border-sky-500/50 bg-sky-500/12 text-tc-text'
                            : 'border-tc-border bg-tc-surface text-tc-text-2 hover:border-tc-border-strong'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-xs font-medium">{p.name}</span>
                          {active && <Check className="h-3.5 w-3.5 shrink-0 text-sky-700 dark:text-sky-400" />}
                        </div>
                        <div className="mt-0.5 text-[10px] text-tc-muted">{p.limitBadge}</div>
                        {p.privacyBadge && (
                          <div className="mt-1 inline-block rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[9.5px] text-amber-800 dark:text-amber-200">
                            {p.privacyBadge}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Right: Form */}
              <div className="p-4 md:col-span-7 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-tc-text">{selectedPreset.name}</div>
                    <div className="text-[11px] text-tc-muted">{selectedPreset.limitBadge}</div>
                  </div>
                  {selectedPreset.signupUrl && isSafeExternalUrl(selectedPreset.signupUrl) && (
                    <a
                      href={selectedPreset.signupUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/20"
                    >
                      Get Free Key
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>

                {selectedPreset.note && (
                  <p className="rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px] text-tc-text-2">
                    {selectedPreset.note}
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="space-y-1 text-[11px] text-tc-text-2">
                    <span>Label</span>
                    <input
                      type="text"
                      value={draftLabel}
                      onChange={(e) => setDraftLabel(e.target.value)}
                      className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text focus:border-sky-500 focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1 text-[11px] text-tc-text-2">
                    <span>Org / Project Tag (optional)</span>
                    <input
                      type="text"
                      value={draftOrgTag}
                      onChange={(e) => setDraftOrgTag(e.target.value)}
                      placeholder="e.g. personal-org"
                      className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text focus:border-sky-500 focus:outline-none"
                    />
                  </label>
                </div>

                {selectedPreset.requiresBaseUrl && (
                  <label className="block space-y-1 text-[11px] text-tc-text-2">
                    <span>Base URL (HTTPS direct or loopback via Companion Bridge)</span>
                    <input
                      type="text"
                      value={draftBaseUrl}
                      onChange={(e) => setDraftBaseUrl(e.target.value)}
                      placeholder="https://api.example.com/v1 or http://127.0.0.1:8080/v1"
                      className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text focus:border-sky-500 focus:outline-none"
                    />
                  </label>
                )}

                {selectedPreset.requiresAccountId && (
                  <label className="block space-y-1 text-[11px] text-tc-text-2">
                    <span>Cloudflare Account ID (32-char lowercase hex)</span>
                    <input
                      type="text"
                      value={draftAccountId}
                      onChange={(e) => setDraftAccountId(e.target.value)}
                      placeholder="e.g. 0123456789abcdef0123456789abcdef"
                      className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text focus:border-sky-500 focus:outline-none"
                    />
                  </label>
                )}

                <label className="block space-y-1 text-[11px] text-tc-text-2">
                  <span>API Key {selectedPreset.keyPrefixHint ? `(${selectedPreset.keyPrefixHint})` : ''}</span>
                  <input
                    type="password"
                    value={draftKey}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraftKey(val);
                      const detected = detectProviderFromKeyPrefix(val);
                      if (detected && detected !== selectedPresetId && selectedPresetId !== 'custom') {
                        selectPreset(detected);
                        setDraftKey(val);
                      }
                    }}
                    placeholder={selectedPreset.keyPrefixHint || 'Paste API key (auto-detects nvapi-, sk-or-, gsk_, AIza)…'}
                    className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text focus:border-sky-500 focus:outline-none"
                  />
                </label>

                {selectedPresetId === 'custom' && (
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-emerald-800 dark:text-emerald-200">
                    <input
                      type="checkbox"
                      checked={draftIsFreeLocal}
                      onChange={(e) => setDraftIsFreeLocal(e.target.checked)}
                      className="h-3.5 w-3.5 accent-emerald-500"
                    />
                    <span>This endpoint is free / local (allow under Free-Only Lock)</span>
                  </label>
                )}

                <div className="space-y-1.5 text-[11px] text-tc-text-2">
                  <div className="flex items-center justify-between">
                    <span>Model Mode</span>
                    <button
                      type="button"
                      onClick={handleFetchDraftModels}
                      disabled={fetchingDraftModels}
                      className="inline-flex items-center gap-1 text-[10.5px] font-medium text-sky-700 dark:text-sky-300 hover:underline disabled:opacity-50"
                    >
                      {fetchingDraftModels ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                      Fetch Models
                    </button>
                  </div>
                  <select
                    aria-label="New route model mode"
                    value={draftModelMode}
                    onChange={(e) => setDraftModelMode(e.target.value as 'auto' | 'pinned')}
                    className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text focus:border-sky-500 focus:outline-none"
                  >
                    <option value="auto">Auto (Best Verified Free Model)</option>
                    <option value="pinned">Pin specific model ID</option>
                  </select>
                  {draftModelMode === 'pinned' && (
                    <>
                      <input
                        type="text"
                        value={draftModel}
                        onChange={(e) => setDraftModel(e.target.value)}
                        list="ai-router-model-suggestions"
                        placeholder={selectedPreset.defaultModel || 'Enter model ID'}
                        className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text focus:border-sky-500 focus:outline-none"
                      />
                      <datalist id="ai-router-model-suggestions">
                        {draftModelsList.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                    </>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1 text-[10.5px] text-tc-muted">
                    <span>RPM Limit</span>
                    <input
                      type="number"
                      min={0}
                      value={draftRpm}
                      onChange={(e) => setDraftRpm(e.target.value)}
                      className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-xs text-tc-text"
                    />
                  </label>
                  <label className="space-y-1 text-[10.5px] text-tc-muted">
                    <span>RPD Limit</span>
                    <input
                      type="number"
                      min={0}
                      value={draftRpd}
                      onChange={(e) => setDraftRpd(e.target.value)}
                      className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-xs text-tc-text"
                    />
                  </label>
                  <label className="space-y-1 text-[10.5px] text-tc-muted">
                    <span>Monthly Cap</span>
                    <input
                      type="number"
                      min={0}
                      value={draftMonthly}
                      onChange={(e) => setDraftMonthly(e.target.value)}
                      className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-xs text-tc-text"
                    />
                  </label>
                </div>

                <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-tc-text-2">
                  <input
                    type="checkbox"
                    checked={draftSupportsTools}
                    onChange={(e) => setDraftSupportsTools(e.target.checked)}
                    className="h-3.5 w-3.5 accent-emerald-500"
                  />
                  <span>Supports tool calling (preferred when tools are active)</span>
                </label>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-tc-border px-4 py-2.5">
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="rounded border border-tc-border px-3 py-1.5 text-xs text-tc-text-2 hover:bg-tc-elevated"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveNewEntry}
                className="rounded bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
              >
                Save Route
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal for turning Free-Only Lock OFF */}
      {freeLockModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Disable Free-Only Lock confirmation"
        >
          <div className="w-full max-w-md rounded-xl border border-amber-500/40 bg-tc-surface p-4 shadow-2xl space-y-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400 mt-0.5" />
              <div className="space-y-1">
                <h4 className="text-sm font-semibold text-tc-text">Turn Free-Only Lock OFF?</h4>
                <p className="text-xs text-tc-text-2 leading-relaxed">
                  Disabling Free-Only Lock allows paid and unverified-price models in AI Router. Providers with billing enabled may charge your account.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setFreeLockModalOpen(false)}
                className="rounded border border-tc-border px-3 py-1.5 text-xs text-tc-text-2 hover:bg-tc-elevated"
              >
                Keep Free-Only ON
              </button>
              <button
                type="button"
                onClick={() => {
                  setFreeLockModalOpen(false);
                  onChangeRouter({ ...router, freeOnlyLock: false });
                  onToast('Free-Only Lock turned OFF. Paid models are now unlocked.', 'info');
                }}
                className="rounded border border-amber-500/50 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-100 hover:bg-amber-500/30"
              >
                Yes, Turn OFF
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
