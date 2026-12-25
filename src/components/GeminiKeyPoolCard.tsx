import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Layers,
  Loader2,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  GeminiKeyEntry,
  GeminiKeyPoolConfig,
  GeminiRotationStrategy,
  ProviderConfig,
} from '../shared/types';
import {
  bulkParseGeminiKeys,
  classifyGeminiKeyError,
  clearSharedModelOverload,
  createGeminiKeyEntry,
  detectDuplicateProjectTags,
  formatCooldownRemaining,
  getPacificDayKey,
  getPoolSummary,
  markKeyFailure,
  markKeySuccess,
  maskGeminiKey,
  normalizeKeyPriorities,
  resetAllKeyCooldowns,
} from '../lib/geminiKeyPool';
import { dispatchProviderRequest } from '../lib/llmClient';
import { sanitizeApiKey } from '../lib/urlUtils';
import { GeminiModelOverloadBanner } from './GeminiModelOverloadBanner';

interface GeminiKeyPoolCardProps {
  geminiProvider: ProviderConfig;
  pool: GeminiKeyPoolConfig;
  onChangePool: (next: GeminiKeyPoolConfig) => void;
  onUpdateProviderModels?: (models: string[]) => void;
  onToast?: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

export const GeminiKeyPoolCard: React.FC<GeminiKeyPoolCardProps> = ({
  geminiProvider,
  pool,
  onChangePool,
  onUpdateProviderModels,
  onToast,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showAddForm, setShowAddForm] = useState(pool.keys.length === 0);
  const [showBulkImport, setShowBulkImport] = useState(false);
  const [newKeyValue, setNewKeyValue] = useState('');
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [newKeyProject, setNewKeyProject] = useState('');
  const [showNewKeySecret, setShowNewKeySecret] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const [testingAll, setTestingAll] = useState(false);
  const [testAllProgress, setTestAllProgress] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editProject, setEditProject] = useState('');

  // Keep cooldown countdowns ticking smoothly when any key has a global or per-model cooldown
  const hasActiveCooldown = pool.keys.some(
    (k) =>
      ((k.health === 'cooldown' || k.health === 'daily_exhausted') && k.cooldownUntil && k.cooldownUntil > nowMs) ||
      Boolean(
        k.modelCooldowns &&
          Object.values(k.modelCooldowns).some((mc) => mc && mc.cooldownUntil > nowMs)
      )
  );
  useEffect(() => {
    if (!hasActiveCooldown) return;
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [hasActiveCooldown]);

  const summary = useMemo(() => getPoolSummary(pool, nowMs), [pool, nowMs]);
  const duplicateProjects = useMemo(() => detectDuplicateProjectTags(pool.keys), [pool.keys]);
  const orderedKeys = useMemo(() => normalizeKeyPriorities(pool.keys), [pool.keys]);
  const todayKey = getPacificDayKey(nowMs);

  const handleAddKey = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = sanitizeApiKey(newKeyValue);
    if (!clean) {
      onToast?.('Paste a Gemini API key first.', 'error');
      return;
    }
    if (pool.keys.some((k) => sanitizeApiKey(k.apiKey) === clean)) {
      onToast?.('That key is already in your pool.', 'info');
      return;
    }
    const entry = createGeminiKeyEntry(clean, {
      label: newKeyLabel.trim() || `Key #${pool.keys.length + 1}`,
      projectTag: newKeyProject.trim() || undefined,
      priorityOrder: pool.keys.length,
    });
    const nextKeys = normalizeKeyPriorities([...pool.keys, entry]);
    onChangePool({
      ...pool,
      keys: nextKeys,
      activeKeyId: pool.activeKeyId || entry.id,
    });
    setNewKeyValue('');
    setNewKeyLabel('');
    setNewKeyProject('');
    setShowNewKeySecret(false);
    setShowAddForm(false);
    onToast?.(`Added ${entry.label} (${maskGeminiKey(clean)}).`, 'success');
  };

  const handleBulkImport = () => {
    const { added, duplicates, ignored } = bulkParseGeminiKeys(bulkText, pool.keys);
    if (added.length === 0) {
      onToast?.(
        duplicates > 0
          ? `No new keys added (${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped).`
          : 'No valid keys found. Paste one key per line.',
        'info'
      );
      return;
    }
    const nextKeys = normalizeKeyPriorities([...pool.keys, ...added]);
    onChangePool({
      ...pool,
      keys: nextKeys,
      activeKeyId: pool.activeKeyId || nextKeys[0]?.id,
    });
    setBulkText('');
    setShowBulkImport(false);
    onToast?.(
      `Imported ${added.length} key${added.length === 1 ? '' : 's'}${duplicates ? ` (${duplicates} duplicate skipped)` : ''}${ignored ? ` (${ignored} ignored)` : ''}.`,
      'success'
    );
  };

  const moveKey = (id: string, direction: -1 | 1) => {
    const idx = orderedKeys.findIndex((k) => k.id === id);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= orderedKeys.length) return;
    const swapped = [...orderedKeys];
    const tmp = swapped[idx];
    swapped[idx] = swapped[targetIdx];
    swapped[targetIdx] = tmp;
    onChangePool({
      ...pool,
      keys: swapped.map((k, i) => ({ ...k, priorityOrder: i })),
    });
  };

  const toggleEnabled = (id: string) => {
    onChangePool({
      ...pool,
      keys: pool.keys.map((k) => (k.id === id ? { ...k, enabled: !k.enabled } : k)),
    });
  };

  const removeKey = (id: string) => {
    const remaining = normalizeKeyPriorities(pool.keys.filter((k) => k.id !== id));
    onChangePool({
      ...pool,
      keys: remaining,
      activeKeyId: pool.activeKeyId === id ? remaining[0]?.id : pool.activeKeyId,
    });
    onToast?.('Removed Gemini key from pool.', 'info');
  };

  const resetSingleKey = (id: string) => {
    onChangePool({
      ...pool,
      keys: pool.keys.map((k) =>
        k.id === id
          ? {
              ...k,
              health: 'untested',
              cooldownUntil: undefined,
              lastError: undefined,
              lastStatus: undefined,
              failCount: 0,
            }
          : k
      ),
    });
    onToast?.('Reset key status & cooldown.', 'info');
  };

  const startEdit = (entry: GeminiKeyEntry) => {
    setEditingId(entry.id);
    setEditLabel(entry.label);
    setEditProject(entry.projectTag || '');
  };

  const saveEdit = (id: string) => {
    onChangePool({
      ...pool,
      keys: pool.keys.map((k) =>
        k.id === id
          ? {
              ...k,
              label: editLabel.trim() || k.label,
              projectTag: editProject.trim() || undefined,
            }
          : k
      ),
    });
    setEditingId(null);
  };

  const testSingleKey = async (
    entry: GeminiKeyEntry,
    basePool: GeminiKeyPoolConfig = pool
  ): Promise<GeminiKeyPoolConfig> => {
    setTestingKeyId(entry.id);
    try {
      const res = await dispatchProviderRequest(
        'test',
        {
          ...geminiProvider,
          apiKey: entry.apiKey,
        },
        undefined
      );
      if (res.ok) {
        if (res.models && res.models.length > 0) {
          onUpdateProviderModels?.(res.models);
        }
        return markKeySuccess(basePool, entry.id, Date.now(), false);
      }
      const cls = classifyGeminiKeyError({
        status: res.status,
        message: res.error || res.diagnostic || 'Key test failed',
        priorFailCount: entry.failCount,
      });
      return markKeyFailure(basePool, entry.id, cls, res.error || res.diagnostic || 'Failed', res.status);
    } finally {
      setTestingKeyId(null);
    }
  };

  const handleTestOne = async (entry: GeminiKeyEntry) => {
    const updated = await testSingleKey(entry, pool);
    onChangePool(updated);
    const updatedEntry = updated.keys.find((k) => k.id === entry.id);
    if (updatedEntry?.health === 'healthy') {
      onToast?.(`${entry.label} is healthy.`, 'success');
    } else {
      onToast?.(`${entry.label}: ${updatedEntry?.lastError || 'Check key status.'}`, 'error');
    }
  };

  const handleTestAll = async () => {
    const enabled = orderedKeys.filter((k) => k.enabled);
    if (enabled.length === 0) {
      onToast?.('Enable at least one key to test.', 'info');
      return;
    }
    setTestingAll(true);
    let currentPool = pool;
    let healthyCount = 0;
    try {
      for (let i = 0; i < enabled.length; i++) {
        const key = enabled[i];
        setTestAllProgress(`Testing ${i + 1}/${enabled.length} (${key.label})…`);
        currentPool = await testSingleKey(key, currentPool);
        onChangePool(currentPool);
        const post = currentPool.keys.find((k) => k.id === key.id);
        if (post?.health === 'healthy') healthyCount++;
        if (i < enabled.length - 1) {
          await new Promise((r) => setTimeout(r, 450));
        }
      }
      onToast?.(`Tested ${enabled.length} key${enabled.length === 1 ? '' : 's'}: ${healthyCount} healthy.`, healthyCount > 0 ? 'success' : 'error');
    } finally {
      setTestingAll(false);
      setTestAllProgress('');
    }
  };

  const renderStatusPill = (entry: GeminiKeyEntry) => {
    if (!entry.enabled) {
      return (
        <span className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-elevated/60 px-2 py-0.5 text-[10px] font-medium text-tc-subtle">
          <Power className="h-2.5 w-2.5" />
          Disabled
        </span>
      );
    }
    switch (entry.health) {
      case 'healthy':
        return (
          <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-2.5 w-2.5" />
            Healthy
          </span>
        );
      case 'cooldown':
        return (
          <span className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums text-amber-700 dark:text-amber-300">
            <Clock className="h-2.5 w-2.5" />
            Cooldown · {formatCooldownRemaining(entry.cooldownUntil, nowMs)}
          </span>
        );
      case 'daily_exhausted':
        return (
          <span className="inline-flex items-center gap-1 rounded border border-orange-500/30 bg-orange-500/10 px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums text-orange-700 dark:text-orange-300">
            <Clock className="h-2.5 w-2.5" />
            Daily Limit · {formatCooldownRemaining(entry.cooldownUntil, nowMs)}
          </span>
        );
      case 'invalid':
        return (
          <span className="inline-flex items-center gap-1 rounded border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[10px] font-medium text-red-700 dark:text-red-300">
            <AlertCircle className="h-2.5 w-2.5" />
            Invalid 401
          </span>
        );
      case 'needs_verification':
        return (
          <span className="inline-flex items-center gap-1 rounded border border-yellow-500/30 bg-yellow-500/10 px-2 py-0.5 text-[10px] font-medium text-yellow-700 dark:text-yellow-300">
            <AlertTriangle className="h-2.5 w-2.5" />
            Verify 403
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-[10px] font-medium text-tc-muted">
            Untested
          </span>
        );
    }
  };

  return (
    <div className="rounded-xl border border-emerald-500/25 bg-tc-panel p-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
              <Sparkles className="h-3.5 w-3.5" />
            </span>
            <h3 className="text-sm font-semibold text-tc-text">Gemini Key Pool</h3>
            <span className="rounded border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
              Free · Own Key Pool
            </span>
            <span className="rounded border border-tc-border bg-tc-surface px-2 py-0.5 font-mono text-[10px] tabular-nums text-tc-text-2">
              {summary.badgeText}
            </span>
          </div>
          <p className="mt-1.5 text-xs text-tc-muted">
            Add one or more personal Gemini API keys from different Google Cloud projects for automatic failover on rate limits (429), daily quota exhaustion, or auth errors. Keys are AES-GCM encrypted and sent strictly one-per-request via <code className="rounded bg-tc-inset px-1 font-mono text-[10px] text-tc-text-2">x-gemini-api-key</code>.
          </p>
        </div>

        <a
          href="https://aistudio.google.com/apikey"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 transition hover:bg-emerald-500/20"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          Get Free Key in AI Studio
        </a>
      </div>

      {/* Honest Quota Info Callout */}
      <div className="mt-3.5 flex items-start gap-2 rounded-lg border border-tc-border bg-tc-surface px-3 py-2 text-[11px] leading-relaxed text-tc-muted">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700 dark:text-sky-400" />
        <div>
          <strong className="font-medium text-tc-text-2">Per-project quota tip:</strong> Google enforces RPM/TPM/RPD limits per Google Cloud <span className="text-tc-text-2">project</span> (not per key). Multiple keys from the same project share the same limit. Daily quotas reset at <span className="text-tc-text-2">midnight Pacific Time</span>. Newly created keys in AI Studio may take ~1 minute to activate.
        </div>
      </div>

      {/* Shared Model-Level Overload Banners (keys remain healthy) */}
      {pool.sharedModelOverloads && Object.values(pool.sharedModelOverloads).length > 0 && (
        <div className="mt-3 space-y-2">
          {Object.values(pool.sharedModelOverloads).map((entry) => (
            <GeminiModelOverloadBanner
              key={entry.modelId}
              pool={pool}
              modelId={entry.modelId}
              onClearCooldown={() => {
                onChangePool(clearSharedModelOverload(pool, entry.modelId));
                onToast?.(`Cleared overload pause for ${entry.modelId} (no test request was sent).`, 'info');
              }}
            />
          ))}
        </div>
      )}

      {/* Controls Bar */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5 border-b border-tc-border pb-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setShowAddForm((v) => !v);
              setShowBulkImport(false);
            }}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Gemini Key
          </button>
          <button
            type="button"
            onClick={() => {
              setShowBulkImport((v) => !v);
              setShowAddForm(false);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-tc-border bg-tc-surface px-2.5 py-1.5 text-xs font-medium text-tc-text-2 transition hover:border-tc-border-strong hover:text-tc-text"
          >
            <Upload className="h-3.5 w-3.5" />
            Bulk Import
          </button>
          {orderedKeys.length > 0 && (
            <>
              <button
                type="button"
                onClick={handleTestAll}
                disabled={testingAll || testingKeyId !== null}
                className="inline-flex items-center gap-1.5 rounded-md border border-tc-border bg-tc-surface px-2.5 py-1.5 text-xs font-medium text-tc-text-2 transition hover:border-tc-border-strong disabled:opacity-50"
              >
                {testingAll ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-700 dark:text-emerald-400" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                {testingAll ? testAllProgress || 'Testing…' : 'Test All Keys'}
              </button>
              <button
                type="button"
                onClick={() => {
                  onChangePool(resetAllKeyCooldowns(pool));
                  onToast?.('All Gemini key cooldowns reset.', 'info');
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-tc-border bg-transparent px-2.5 py-1.5 text-xs font-medium text-tc-muted transition hover:border-tc-border-strong hover:text-tc-text-2"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Cooldowns
              </button>
            </>
          )}
        </div>

        {/* Strategy Selector */}
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-tc-subtle">Rotation:</span>
          <div className="inline-flex rounded-md border border-tc-border bg-tc-canvas p-0.5">
            {(
              [
                { id: 'failover', label: 'Failover Order' },
                { id: 'round-robin', label: 'Round-Robin' },
              ] as Array<{ id: GeminiRotationStrategy; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangePool({ ...pool, strategy: opt.id })}
                className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
                  pool.strategy === opt.id
                    ? 'bg-tc-elevated text-tc-text'
                    : 'text-tc-subtle hover:text-tc-text-2'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Add Key Form */}
      {showAddForm && (
        <form
          onSubmit={handleAddKey}
          className="mt-3.5 rounded-lg border border-emerald-500/20 bg-tc-canvas p-3.5 space-y-3"
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-tc-muted">
                Label (optional)
              </label>
              <input
                type="text"
                value={newKeyLabel}
                onChange={(e) => setNewKeyLabel(e.target.value)}
                placeholder={`Key #${pool.keys.length + 1} (e.g. Personal Free)`}
                className="w-full rounded-md border border-tc-border bg-tc-surface px-2.5 py-1.5 text-xs text-tc-text placeholder-zinc-600 focus:border-emerald-500/50 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-tc-muted">
                Project Tag (optional)
              </label>
              <input
                type="text"
                value={newKeyProject}
                onChange={(e) => setNewKeyProject(e.target.value)}
                placeholder="e.g. project-alpha"
                className="w-full rounded-md border border-tc-border bg-tc-surface px-2.5 py-1.5 text-xs text-tc-text placeholder-zinc-600 focus:border-emerald-500/50 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-tc-muted">
              Gemini API Key
            </label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <input
                  type={showNewKeySecret ? 'text' : 'password'}
                  value={newKeyValue}
                  onChange={(e) => setNewKeyValue(e.target.value)}
                  placeholder="Paste your Gemini API key"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full rounded-md border border-tc-border bg-tc-surface py-1.5 pl-2.5 pr-9 font-mono text-xs text-tc-text placeholder-zinc-600 focus:border-emerald-500/50 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowNewKeySecret((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-tc-subtle hover:text-tc-text-2"
                  aria-label={showNewKeySecret ? 'Hide key' : 'Show key'}
                >
                  {showNewKeySecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <button
                type="submit"
                className="shrink-0 rounded-md bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
              >
                Save Key
              </button>
            </div>
            <p className="mt-1 text-[10px] text-tc-subtle">
              Accepts any valid Google AI Studio key format (no strict prefix restriction).
            </p>
          </div>
        </form>
      )}

      {/* Bulk Import Drawer */}
      {showBulkImport && (
        <div className="mt-3.5 rounded-lg border border-tc-border bg-tc-canvas p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-tc-text-2">Bulk Import Keys</span>
            <span className="text-[10px] text-tc-subtle">One key per line · duplicates auto-skipped</span>
          </div>
          <textarea
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            rows={4}
            placeholder="Paste your Gemini API keys, one per line..."
            className="w-full rounded-md border border-tc-border bg-tc-surface p-2.5 font-mono text-xs text-tc-text placeholder-zinc-600 focus:border-emerald-500/50 focus:outline-none"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowBulkImport(false)}
              className="rounded-md border border-tc-border px-3 py-1 text-xs text-tc-muted hover:text-tc-text-2"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleBulkImport}
              className="rounded-md bg-zinc-100 px-3 py-1 text-xs font-semibold text-zinc-950 hover:bg-zinc-200"
            >
              Import Keys
            </button>
          </div>
        </div>
      )}

      {/* Key Pool List */}
      <div className="mt-4 space-y-2">
        {orderedKeys.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-tc-border bg-tc-canvas/60 px-4 py-8 text-center">
            <KeyRound className="h-6 w-6 text-tc-subtle" />
            <p className="mt-2 text-xs font-medium text-tc-text-2">No Gemini API keys added yet</p>
            <p className="mt-1 max-w-sm text-[11px] text-tc-subtle">
              Add your own free key from Google AI Studio to unlock Gemini across Claude Code, Automatic CLI, Multi-AI Chat, Compare Arena, and Prompt Library.
            </p>
            <button
              type="button"
              onClick={() => setShowAddForm(true)}
              className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Your First Key
            </button>
          </div>
        ) : (
          orderedKeys.map((entry, idx) => {
            const isDupProject = Boolean(
              entry.projectTag && duplicateProjects.has(entry.projectTag.trim().toLowerCase())
            );
            const isActive = pool.activeKeyId === entry.id || summary.activeKeyId === entry.id;
            const reqCount = entry.requestsDayKey === todayKey ? entry.requestsToday : 0;
            const isTesting = testingKeyId === entry.id;

            return (
              <div
                key={entry.id}
                className={`rounded-lg border p-3 transition ${
                  entry.enabled
                    ? isActive
                      ? 'border-emerald-500/30 bg-tc-surface'
                      : 'border-tc-border bg-tc-surface/70'
                    : 'border-tc-border bg-tc-panel opacity-65'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {/* Left: Priority + Label + Masked Key + Status */}
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <div className="flex flex-col">
                      <button
                        type="button"
                        onClick={() => moveKey(entry.id, -1)}
                        disabled={idx === 0}
                        className="rounded p-0.5 text-tc-subtle hover:bg-tc-inset hover:text-tc-text-2 disabled:opacity-25"
                        title="Move higher priority"
                        aria-label="Move key up"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveKey(entry.id, 1)}
                        disabled={idx === orderedKeys.length - 1}
                        className="rounded p-0.5 text-tc-subtle hover:bg-tc-inset hover:text-tc-text-2 disabled:opacity-25"
                        title="Move lower priority"
                        aria-label="Move key down"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                    </div>

                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-tc-border bg-tc-canvas font-mono text-[11px] font-semibold tabular-nums text-tc-text-2">
                      #{idx + 1}
                    </span>

                    {editingId === entry.id ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <input
                          type="text"
                          value={editLabel}
                          onChange={(e) => setEditLabel(e.target.value)}
                          className="w-36 rounded border border-tc-border-strong bg-tc-canvas px-2 py-0.5 text-xs text-tc-text focus:outline-none"
                          placeholder="Label"
                        />
                        <input
                          type="text"
                          value={editProject}
                          onChange={(e) => setEditProject(e.target.value)}
                          className="w-28 rounded border border-tc-border-strong bg-tc-canvas px-2 py-0.5 text-xs text-tc-text focus:outline-none"
                          placeholder="Project tag"
                        />
                        <button
                          type="button"
                          onClick={() => saveEdit(entry.id)}
                          className="rounded bg-emerald-500 px-2 py-0.5 text-[10px] font-semibold text-zinc-950"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="text-[10px] text-tc-subtle hover:text-tc-text-2"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => startEdit(entry)}
                        className="group flex items-center gap-1.5 text-left"
                        title="Click to edit label or project tag"
                      >
                        <span className="text-xs font-semibold text-tc-text group-hover:text-emerald-300">
                          {entry.label}
                        </span>
                        {entry.projectTag && (
                          <span
                            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                              isDupProject
                                ? 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                : 'border-tc-border bg-tc-canvas text-tc-muted'
                            }`}
                          >
                            <Layers className="h-2.5 w-2.5" />
                            {entry.projectTag}
                          </span>
                        )}
                      </button>
                    )}

                    <code className="rounded bg-tc-canvas px-1.5 py-0.5 font-mono text-[10px] text-tc-muted">
                      {maskGeminiKey(entry.apiKey)}
                    </code>

                    {renderStatusPill(entry)}

                    {isActive && entry.enabled && (
                      <span className="rounded border border-emerald-500/20 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                        Active
                      </span>
                    )}

                    <span className="font-mono text-[10px] tabular-nums text-tc-subtle">
                      {reqCount} req today
                    </span>
                  </div>

                  {/* Right: Actions */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleTestOne(entry)}
                      disabled={isTesting || testingAll}
                      className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-canvas px-2 py-1 text-[11px] text-tc-text-2 transition hover:border-tc-border-strong hover:text-tc-text disabled:opacity-40"
                    >
                      {isTesting ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}
                      Test
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleEnabled(entry.id)}
                      className="rounded border border-tc-border bg-tc-canvas p-1 text-tc-muted transition hover:border-tc-border-strong hover:text-tc-text"
                      title={entry.enabled ? 'Disable key' : 'Enable key'}
                      aria-label={entry.enabled ? 'Disable key' : 'Enable key'}
                    >
                      <Power className={`h-3.5 w-3.5 ${entry.enabled ? 'text-emerald-700 dark:text-emerald-400' : 'text-tc-subtle'}`} />
                    </button>
                    {(entry.health !== 'healthy' && entry.health !== 'untested') && (
                      <button
                        type="button"
                        onClick={() => resetSingleKey(entry.id)}
                        className="rounded border border-tc-border bg-tc-canvas p-1 text-tc-muted transition hover:border-tc-border-strong hover:text-tc-text"
                        title="Reset status & cooldown"
                        aria-label="Reset key status"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => removeKey(entry.id)}
                      className="rounded border border-tc-border bg-tc-canvas p-1 text-tc-subtle transition hover:border-red-500/40 hover:text-red-400"
                      title="Remove key"
                      aria-label="Remove key"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Duplicate project tag warning */}
                {isDupProject && (
                  <p className="mt-1.5 flex items-center gap-1.5 text-[10px] text-amber-700 dark:text-amber-300/90">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    Shares project tag &ldquo;{entry.projectTag}&rdquo; with another key — Google Cloud applies quotas per project, so both may hit 429 together.
                  </p>
                )}

                {/* Last error note */}
                {entry.lastError && entry.health !== 'healthy' && (
                  <p className="mt-1.5 rounded border border-red-500/15 bg-red-500/[0.06] px-2 py-1 font-mono text-[10px] text-red-700 dark:text-red-300 break-words">
                    {entry.lastError}
                    {entry.health === 'needs_verification' && (
                      <>
                        {' '}
                        <a
                          href="https://aistudio.google.com"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline hover:text-red-200"
                        >
                          Open AI Studio
                        </a>
                      </>
                    )}
                  </p>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Opt-in FreeLLMAPI Fallback Toggle (Default OFF) */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-tc-border bg-tc-canvas px-3.5 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-tc-text-2">
            Auto-fallback to FreeLLMAPI if all Gemini keys are exhausted
          </div>
          <p className="text-[11px] text-tc-subtle">
            Off by default so models never switch silently. When enabled, exhausted pools gracefully hand off to your connected FreeLLMAPI provider with a clear badge.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={pool.autoFallbackToFreeLlm}
          onClick={() =>
            onChangePool({ ...pool, autoFallbackToFreeLlm: !pool.autoFallbackToFreeLlm })
          }
          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition ${
            pool.autoFallbackToFreeLlm
              ? 'border-emerald-500/60 bg-emerald-500'
              : 'border-tc-border-strong bg-tc-elevated'
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition ${
              pool.autoFallbackToFreeLlm ? 'translate-x-4' : 'translate-x-0.5'
            }`}
          />
        </button>
      </div>
    </div>
  );
};
