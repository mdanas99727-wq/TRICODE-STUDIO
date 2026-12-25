import React, { useMemo, useState } from 'react';
import {
  Ban,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Layers,
  Lock,
  Plus,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { AiRouterConfig, RouterProviderId } from '../shared/types';
import {
  ALL_PROVIDER_CATALOG_ENTRIES,
  CATALOG_VERIFICATION_DATE,
  CapabilityCategory,
  getCatalogCounts,
  PROVIDER_CONNECTION_STATE_LABELS,
  ProviderCatalogEntry,
  ProviderConnectionState,
} from '../lib/providerCatalog';
import { isFreeOnlyLockEnabled } from '../lib/freeCatalogEngine';

interface IndependentCatalogPanelProps {
  router: AiRouterConfig;
  onSelectProviderToAdd: (providerId: RouterProviderId) => void;
}

const CATEGORY_TABS: Array<{ id: 'all' | CapabilityCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'inference', label: 'Inference' },
  { id: 'search_research', label: 'Search & Research' },
  { id: 'audio_speech', label: 'Audio & Speech' },
  { id: 'image_vision', label: 'Image & Vision' },
  { id: 'excluded', label: 'Excluded / Paid' },
];

function deriveConnectionState(
  entry: ProviderCatalogEntry,
  router: AiRouterConfig
): ProviderConnectionState {
  if (entry.category === 'excluded' || entry.executionStatus === 'excluded') {
    return 'paid_excluded';
  }
  if (entry.executionStatus === 'catalog_only') {
    return 'unsupported';
  }
  if (!entry.freeEligibility.allowedUnderFreeLock && isFreeOnlyLockEnabled(router)) {
    return 'paid_excluded';
  }
  if (!entry.routerProviderId) return 'not_configured';
  const keys = router.entries.filter((e) => e.providerId === entry.routerProviderId && e.enabled);
  if (keys.length === 0) return 'not_configured';
  if (keys.some((k) => k.status === 'ready' && k.lastUsedAt)) return 'request_verified';
  const cat = router.providerCatalogs?.[entry.routerProviderId];
  if (cat && cat.source === 'live' && cat.models.length > 0) return 'model_discovered';
  if (keys.some((k) => k.status === 'ready')) return 'authenticated';
  if (keys.some((k) => k.status === 'cooldown')) return 'rate_limited';
  if (keys.some((k) => k.status === 'daily_exhausted' || k.status === 'monthly_exhausted' || k.status === 'exhausted_402')) {
    return 'quota_exhausted';
  }
  if (keys.some((k) => k.status === 'error' || k.status === 'invalid')) return 'temporarily_unavailable';
  return 'configured';
}

const TONE_CLASS: Record<'neutral' | 'info' | 'success' | 'warn' | 'danger', string> = {
  neutral: 'border-tc-border bg-tc-elevated text-tc-muted',
  info: 'border-sky-500/35 bg-sky-500/10 text-sky-800 dark:text-sky-200',
  success: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200',
  warn: 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200',
  danger: 'border-red-500/35 bg-red-500/10 text-red-800 dark:text-red-200',
};

export const IndependentCatalogPanel: React.FC<IndependentCatalogPanelProps> = ({
  router,
  onSelectProviderToAdd,
}) => {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<'all' | CapabilityCategory>('all');
  const [query, setQuery] = useState('');
  const [freeOnlyFilter, setFreeOnlyFilter] = useState(true);

  const counts = useMemo(() => getCatalogCounts(), []);
  const freeLockOn = isFreeOnlyLockEnabled(router);

  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ALL_PROVIDER_CATALOG_ENTRIES.filter((entry) => {
      if (category !== 'all' && entry.category !== category) return false;
      if (freeOnlyFilter && category !== 'excluded' && !entry.freeEligibility.allowedUnderFreeLock) {
        return false;
      }
      if (!q) return true;
      const hay = [
        entry.name,
        entry.shortName,
        entry.id,
        entry.category,
        entry.freeEligibility.quotaSummary,
        ...entry.capabilities,
        ...entry.models.map((m) => `${m.displayName} ${m.id} ${m.family}`),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [category, query, freeOnlyFilter]);

  return (
    <div className="rounded-lg border border-tc-border bg-tc-surface">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-tc-elevated/60"
      >
        <div className="flex min-w-0 items-center gap-2">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-tc-muted" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-tc-muted" />
          )}
          <Layers className="h-3.5 w-3.5 shrink-0 text-cyan-700 dark:text-cyan-300" />
          <span className="truncate text-[11.5px] font-semibold text-tc-text">
            Independent Provider &amp; Capability Catalog
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2 font-mono text-[9.5px] text-tc-muted tabular-nums">
          <span>{counts.integratedCount} integrated</span>
          <span>·</span>
          <span>{counts.serverSearchCount} search API</span>
          <span>·</span>
          <span>{counts.catalogOnlyCount} catalog only</span>
          <span>·</span>
          <span>{counts.excludedCount} excluded</span>
        </div>
      </button>

      {open && (
        <div className="space-y-3 border-t border-tc-border p-3">
          {/* Honesty & Isolation Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-cyan-500/25 bg-cyan-500/[0.06] px-2.5 py-1.5 text-[10.5px] text-cyan-900 dark:text-cyan-100">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-cyan-700 dark:text-cyan-300" />
              Zero FreeLLMAPI keys imported. Keys entered here stay local BYOK in your browser unless saved to your encrypted Vault.
            </span>
            <span className="font-mono text-[9.5px] text-cyan-700 dark:text-cyan-300">
              Verified {CATALOG_VERIFICATION_DATE}
            </span>
          </div>

          {/* Tabs + Search + Free-Only Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {CATEGORY_TABS.map((tab) => {
                const active = category === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCategory(tab.id)}
                    className={`rounded border px-2 py-1 text-[10.5px] font-medium transition-colors ${
                      active
                        ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-800 dark:text-cyan-200'
                        : 'border-tc-border bg-tc-panel text-tc-muted hover:text-tc-text'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-tc-border bg-tc-panel px-2 py-1 text-[10.5px] text-tc-text-2">
                <input
                  type="checkbox"
                  checked={freeOnlyFilter}
                  onChange={(e) => setFreeOnlyFilter(e.target.checked)}
                  className="h-3 w-3 accent-emerald-500"
                />
                <Lock className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                <span>Free-only</span>
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-tc-subtle" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search providers, models, capabilities…"
                  aria-label="Search independent provider catalog"
                  className="w-48 rounded border border-tc-border bg-tc-canvas py-1 pl-6 pr-2 text-[11px] text-tc-text placeholder:text-tc-subtle focus:border-cyan-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Catalog Grid */}
          {filteredEntries.length === 0 ? (
            <div className="rounded border border-tc-border bg-tc-panel px-3 py-6 text-center text-[11.5px] text-tc-muted">
              No providers match the current filter.
            </div>
          ) : (
            <div className="grid gap-2 md:grid-cols-2">
              {filteredEntries.map((entry) => {
                const state = deriveConnectionState(entry, router);
                const stateMeta = PROVIDER_CONNECTION_STATE_LABELS[state];
                const isExcluded = entry.category === 'excluded' || entry.executionStatus === 'excluded';
                const isCatalogOnly = entry.executionStatus === 'catalog_only';
                const isServerSearch = entry.executionStatus === 'server_search_endpoint';
                const canAddInference =
                  Boolean(entry.routerProviderId) &&
                  entry.category === 'inference' &&
                  entry.executionStatus === 'integrated' &&
                  (!freeLockOn || entry.freeEligibility.allowedUnderFreeLock);
                const executionBadge = isExcluded
                  ? { label: 'Excluded', tone: 'danger' as const }
                  : isServerSearch
                  ? { label: 'Search API (/api/integrations/search)', tone: 'info' as const }
                  : isCatalogOnly
                  ? { label: 'Catalog only', tone: 'warn' as const }
                  : { label: 'Integrated', tone: 'success' as const };
                return (
                  <div
                    key={entry.id}
                    className={`flex flex-col justify-between gap-2 rounded-md border p-2.5 ${
                      isExcluded
                        ? 'border-red-500/25 bg-red-500/[0.03]'
                        : 'border-tc-border bg-tc-panel'
                    }`}
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[11.5px] font-semibold text-tc-text">
                              {entry.name}
                            </span>
                            {isExcluded && <Ban className="h-3 w-3 shrink-0 text-red-500" />}
                          </div>
                          <div className="mt-0.5 font-mono text-[9.5px] text-tc-subtle">
                            {isExcluded
                              ? 'Excluded from Free-Only Router'
                              : isServerSearch
                              ? 'Server search endpoint (non-chat)'
                              : isCatalogOnly && entry.category === 'inference'
                              ? 'Inference · Catalog only (unverified quota)'
                              : isCatalogOnly && entry.adapterType === 'search_api'
                              ? 'Search/Research · Catalog only (no adapter yet)'
                              : isCatalogOnly && entry.adapterType === 'audio_api'
                              ? 'Audio/Speech · Catalog only (no adapter yet)'
                              : isCatalogOnly && entry.adapterType === 'vision_api'
                              ? 'Vision/Video · Catalog only (no adapter yet)'
                              : entry.adapterType === 'gemini_native'
                              ? 'Inference · Native Gemini'
                              : 'Inference · OpenAI-compatible'}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] font-medium ${TONE_CLASS[isCatalogOnly || isServerSearch ? executionBadge.tone : stateMeta.tone]}`}
                        >
                          {isCatalogOnly || isServerSearch ? executionBadge.label : stateMeta.label}
                        </span>
                      </div>

                      <p className="text-[10.5px] leading-snug text-tc-text-2">
                        {entry.freeEligibility.quotaSummary}
                      </p>

                      <div className="flex flex-wrap gap-1">
                        {entry.capabilities.slice(0, 4).map((cap) => (
                          <span
                            key={cap}
                            className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9px] text-tc-muted"
                          >
                            {cap}
                          </span>
                        ))}
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[9px] ${
                            entry.freeEligibility.cardRequired
                              ? 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300'
                              : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {entry.freeEligibility.cardRequired ? 'Card required' : 'No card'}
                        </span>
                        {entry.supportsAnonymous && (
                          <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[9px] text-sky-700 dark:text-sky-300">
                            Keyless option
                          </span>
                        )}
                      </div>

                      {entry.privacyNotice && (
                        <p className="text-[10px] text-amber-700 dark:text-amber-300/90">
                          {entry.privacyNotice}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-tc-border/60 pt-2">
                      <div className="flex items-center gap-2.5 text-[10px]">
                        <a
                          href={entry.docsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-tc-muted hover:text-tc-text"
                        >
                          Docs <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                        {entry.keySignupUrl && !isExcluded && !isCatalogOnly && (
                          <a
                            href={entry.keySignupUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-0.5 text-cyan-700 dark:text-cyan-300 hover:underline"
                          >
                            Get key <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        )}
                      </div>

                      {canAddInference && entry.routerProviderId && (
                        <button
                          type="button"
                          onClick={() => onSelectProviderToAdd(entry.routerProviderId!)}
                          className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/20"
                        >
                          <Plus className="h-2.5 w-2.5" />
                          {entry.requiresKey ? 'Add key' : 'Add route'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
