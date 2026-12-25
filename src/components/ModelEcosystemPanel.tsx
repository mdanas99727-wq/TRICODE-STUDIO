/**
 * Phase 21 — Local-First AI Ecosystem, Hardware Fit & Open-Source Model Library Panel.
 *
 * Shows:
 *   - Connected local runtimes (Ollama, LM Studio, llama.cpp, FreeLLMAPI) with real probes.
 *   - Actual detected host hardware (CPU, RAM, disk, local backends) without assuming CUDA.
 *   - Curated open-source model catalog with REAL licenses, commercial-use flags,
 *     quantization, RAM/VRAM/disk estimates, and explicit approval note before downloads.
 *   - Optional live Hugging Face Hub model search.
 *   - Independent Brain style pairing preview (Local Model + Runtime · Style: Claude-Inspired).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Brain,
  CheckCircle2,
  Cpu,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type { BridgeConfig, ProviderConfig, ProviderStatus } from '../shared/types';
import {
  bindFoundationModelToBrainStyle,
  buildHardwareProfileFromBridgeResources,
  buildUnifiedModelRegistry,
  evaluateModelHardwareFit,
  filterCatalogByCategory,
  formatCostCategoryLabel,
  routeModelForRole,
  type BrainLocalModelBinding,
  type HardwareFitLevel,
  type HardwareProfile,
  type LocalRuntimeId,
  type LocalRuntimeProbeResult,
  type MagpieDiscoveredModel,
  type ModelCategory,
  type ModelTaskRole,
} from '../lib/localAi';
import { attachOptionalBearerAuthHeader } from '../lib/authHeaderProvider';
import { bridgeGetResources } from '../lib/bridgeClient';
import { safeReadJson } from '../lib/security';

export interface ModelEcosystemPanelProps {
  providers: ProviderConfig[];
  statuses: Record<string, ProviderStatus>;
  bridge?: BridgeConfig;
  magpieModels?: MagpieDiscoveredModel[];
  onToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

const RUNTIME_CARDS: Array<{ id: LocalRuntimeId; label: string; defaultUrl: string }> = [
  { id: 'ollama', label: 'Ollama', defaultUrl: 'http://127.0.0.1:11434' },
  { id: 'lm_studio', label: 'LM Studio', defaultUrl: 'http://127.0.0.1:1234' },
  { id: 'llamacpp', label: 'llama.cpp Server', defaultUrl: 'http://127.0.0.1:8080' },
  { id: 'freellmapi', label: 'FreeLLMAPI', defaultUrl: 'http://127.0.0.1:31415' },
];

const MODEL_CATEGORIES: Array<{ id: 'all' | ModelCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'coding', label: 'Coding' },
  { id: 'general_reasoning', label: 'Reasoning' },
  { id: 'research', label: 'Research' },
  { id: 'multimodal', label: 'Multimodal' },
  { id: 'vision', label: 'Vision' },
  { id: 'embeddings', label: 'Embeddings' },
  { id: 'classification', label: 'Classification' },
  { id: 'lightweight', label: 'Lightweight' },
];

const FIT_BADGE: Record<HardwareFitLevel, { label: string; cls: string }> = {
  recommended: { label: 'Recommended', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' },
  fits_tight: { label: 'Fits Tight', cls: 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200' },
  cpu_offload_slow: { label: 'CPU Offload', cls: 'border-orange-500/40 bg-orange-500/10 text-orange-800 dark:text-orange-200' },
  insufficient_memory: { label: 'Too Large (RAM)', cls: 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300' },
  insufficient_disk: { label: 'Low Disk', cls: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300' },
};

const ROLES: ModelTaskRole[] = ['router', 'planner', 'coder', 'researcher', 'vision', 'reviewer', 'verifier', 'embeddings'];

export const ModelEcosystemPanel: React.FC<ModelEcosystemPanelProps> = ({
  providers,
  statuses,
  bridge,
  magpieModels = [],
  onToast,
}) => {
  const [hardware, setHardware] = useState<HardwareProfile | null>(null);
  const [hardwareNote, setHardwareNote] = useState<string | null>(null);
  const [loadingHw, setLoadingHw] = useState(false);
  const [runtimeProbes, setRuntimeProbes] = useState<Record<string, LocalRuntimeProbeResult>>({});
  const [probingRuntime, setProbingRuntime] = useState<string | null>(null);
  const [activeCat, setActiveCat] = useState<'all' | ModelCategory>('all');
  const [previewStyle, setPreviewStyle] = useState<BrainLocalModelBinding['brainStyleId']>('claude');
  const [hfQuery, setHfQuery] = useState('');
  const [hfBusy, setHfBusy] = useState(false);
  const [hfError, setHfError] = useState<string | undefined>();
  const [hfResults, setHfResults] = useState<Array<{ id: string; downloads: number; licenseId: string; pipelineTag: string; url: string }>>([]);

  const detectLocalPcHardware = useCallback(async (showToast = false) => {
    if (!bridge?.enabled) {
      setHardwareNote('Local Companion Bridge is not connected. Connect the bridge to inspect your computer hardware — cloud/server host specs are never substituted automatically.');
      if (showToast) onToast('Connect the Local Companion Bridge to measure your own PC hardware.', 'info');
      return;
    }
    setLoadingHw(true);
    try {
      const res = await bridgeGetResources(bridge);
      if (res.ok) {
        setHardware(buildHardwareProfileFromBridgeResources(res));
        setHardwareNote(null);
        if (showToast) onToast('Detected local computer hardware via Companion Bridge.', 'success');
      } else {
        setHardwareNote(res.error || 'Companion Bridge did not report local hardware resources.');
        if (showToast) onToast(res.error || 'Could not read hardware from Companion Bridge.', 'error');
      }
    } catch {
      setHardwareNote('Could not reach Local Companion Bridge for hardware inspection.');
      if (showToast) onToast('Could not read hardware from Companion Bridge.', 'error');
    } finally {
      setLoadingHw(false);
    }
  }, [bridge, onToast]);

  const inspectServerHostHardware = useCallback(async (showToast = true) => {
    setLoadingHw(true);
    try {
      const headers = await attachOptionalBearerAuthHeader({});
      const res = await fetch('/api/local-ai/hardware', { headers });
      const parsed = await safeReadJson<{ ok?: boolean; source?: string; hardware?: HardwareProfile; error?: string }>(res);
      if (res.ok && parsed.data?.ok && parsed.data.hardware) {
        setHardware({ ...parsed.data.hardware, source: 'server_host' });
        setHardwareNote('Showing TriCode server-host measurements (not your local Windows/client computer unless self-hosted on the same machine).');
        if (showToast) onToast('Inspected server-host hardware (admin authorized).', 'info');
      } else {
        const msg =
          res.status === 401 || res.status === 403
            ? 'Server-host hardware inspection requires a verified administrator account. Connect the Local Companion Bridge to measure your own PC.'
            : parsed.data?.error || 'Could not inspect server-host hardware.';
        setHardwareNote(msg);
        if (showToast) onToast(msg, 'info');
      }
    } catch {
      setHardwareNote('Could not reach server-host hardware inspection endpoint.');
      if (showToast) onToast('Could not reach server-host hardware inspection endpoint.', 'error');
    } finally {
      setLoadingHw(false);
    }
  }, [onToast]);

  useEffect(() => {
    if (bridge?.enabled) {
      void detectLocalPcHardware(false);
    } else {
      setHardwareNote('Connect the Local Companion Bridge to measure your own PC RAM, CPU, and disk for local model fit. Server-host specs are never silently substituted.');
    }
  }, [bridge?.enabled, detectLocalPcHardware]);

  const probeRuntime = async (runtimeId: LocalRuntimeId, defaultUrl: string) => {
    setProbingRuntime(runtimeId);
    try {
      const res = await fetch('/api/local-ai/runtime/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runtime: runtimeId, baseUrl: defaultUrl }),
      });
      const parsed = await safeReadJson<LocalRuntimeProbeResult>(res);
      if (parsed.data) {
        setRuntimeProbes((prev) => ({ ...prev, [runtimeId]: parsed.data! }));
        onToast(
          parsed.data.reachable
            ? `${runtimeId} online (${parsed.data.models.length} model(s) found).`
            : parsed.data.error || `${runtimeId} is not running locally.`,
          parsed.data.reachable ? 'success' : 'info'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : `Failed to probe ${runtimeId}.`, 'error');
    } finally {
      setProbingRuntime(null);
    }
  };

  const searchHuggingFace = async () => {
    const q = hfQuery.trim() || 'qwen coder gguf';
    setHfBusy(true);
    setHfError(undefined);
    try {
      const res = await fetch(`/api/local-ai/huggingface/search?q=${encodeURIComponent(q)}&limit=6`);
      const parsed = await safeReadJson<{
        ok?: boolean;
        models?: Array<{ id: string; downloads: number; licenseId: string; pipelineTag: string; url: string }>;
        error?: string;
      }>(res);
      if (!res.ok || !parsed.data?.ok) {
        setHfResults([]);
        setHfError(parsed.data?.error || `Hugging Face search returned HTTP ${res.status}.`);
        return;
      }
      setHfResults(parsed.data.models || []);
    } catch (err) {
      setHfResults([]);
      setHfError(err instanceof Error ? err.message : 'Hugging Face search failed.');
    } finally {
      setHfBusy(false);
    }
  };

  const unifiedRegistry = useMemo(
    () =>
      buildUnifiedModelRegistry({
        providers,
        statuses,
        magpieModels,
        localRuntimeProbes: Object.values(runtimeProbes),
      }),
    [providers, statuses, magpieModels, runtimeProbes]
  );

  const catalogEntries = useMemo(() => filterCatalogByCategory(activeCat), [activeCat]);

  const sampleLocalBinding = useMemo(() => {
    const localOrFirst =
      unifiedRegistry.find((m) => m.pricingCategory === 'local_free' && m.available) ||
      unifiedRegistry.find((m) => m.id.toLowerCase().includes('qwen')) || {
        id: 'qwen2.5-coder:7b',
        displayName: 'Local Qwen 2.5 Coder 7B',
        provider: 'ollama',
        runtime: 'magpie',
        pricingCategory: 'local_free' as const,
      };
    return bindFoundationModelToBrainStyle(localOrFirst, previewStyle);
  }, [unifiedRegistry, previewStyle]);

  return (
    <section
      data-testid="model-ecosystem-panel"
      className="rounded-xl border border-tc-border bg-tc-panel p-4 sm:p-5 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Cpu className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
            <h2 className="text-sm font-semibold text-tc-text">
              Local-First AI & Open-Source Model Ecosystem
            </h2>
            <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-700 dark:text-emerald-300">
              ZERO-COST FIRST
            </span>
          </div>
          <p className="text-xs text-tc-muted">
            Detect local runtimes, match open-source models to your actual hardware, review real licenses before downloading, and pair any local model independently with any Brain thinking style.
          </p>
        </div>
        <div className="flex flex-wrap shrink-0 gap-2">
          <button
            type="button"
            onClick={() => void detectLocalPcHardware(true)}
            disabled={loadingHw}
            className="flex shrink-0 items-center justify-center gap-1.5 rounded border border-tc-border bg-tc-surface px-3 py-1.5 text-xs text-tc-text-2 hover:border-emerald-500/50 disabled:opacity-50"
          >
            {loadingHw ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            <span>Detect Local PC (Bridge)</span>
          </button>
          <button
            type="button"
            onClick={() => void inspectServerHostHardware(true)}
            disabled={loadingHw}
            className="flex shrink-0 items-center justify-center gap-1.5 rounded border border-tc-border bg-tc-surface px-3 py-1.5 text-xs text-tc-text-2 hover:border-sky-500/50 disabled:opacity-50"
          >
            <Server className="h-3.5 w-3.5 text-sky-700 dark:text-sky-400" />
            <span>Inspect Server Host (Admin)</span>
          </button>
        </div>
      </div>

      {/* Explicit measurement source note */}
      {hardwareNote && (
        <div
          data-testid="hardware-source-note"
          className="rounded border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200/90"
        >
          {hardwareNote}
        </div>
      )}

      {/* Hardware Profile */}
      {hardware && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
            <span className="text-tc-subtle">Measurement source:</span>
            <span
              data-testid="hardware-source-badge"
              className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                hardware.source === 'companion_bridge'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-sky-500/40 bg-sky-500/10 text-sky-800 dark:text-sky-200'
              }`}
            >
              {hardware.source === 'companion_bridge'
                ? 'Local Companion Bridge (Your PC)'
                : hardware.source === 'server_host'
                ? 'Server Host (Admin Inspection)'
                : 'Browser Estimate'}
            </span>
          </div>
          <div data-testid="hardware-profile-summary" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded border border-tc-border bg-tc-canvas px-3 py-2">
              <div className="font-mono text-[9.5px] uppercase text-tc-subtle">
                {hardware.source === 'companion_bridge' ? 'Local PC CPU' : 'Server CPU'}
              </div>
              <div className="truncate text-xs font-semibold text-tc-text">{hardware.cpuCores} cores · {hardware.arch}</div>
            </div>
            <div className="rounded border border-tc-border bg-tc-canvas px-3 py-2">
              <div className="font-mono text-[9.5px] uppercase text-tc-subtle">System RAM</div>
              <div className="font-mono text-xs font-semibold text-tc-text">
                {hardware.freeRamGb.toFixed(1)} / {hardware.totalRamGb.toFixed(1)} GB free
              </div>
            </div>
            <div className="rounded border border-tc-border bg-tc-canvas px-3 py-2">
              <div className="font-mono text-[9.5px] uppercase text-tc-subtle">Free Disk</div>
              <div className="font-mono text-xs font-semibold text-tc-text">
                {hardware.diskFreeGb !== undefined ? `${hardware.diskFreeGb.toFixed(1)} GB` : 'Unknown'}
              </div>
            </div>
            <div className="rounded border border-tc-border bg-tc-canvas px-3 py-2">
              <div className="font-mono text-[9.5px] uppercase text-tc-subtle">Safe Concurrency</div>
              <div className="font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                {hardware.recommendedMaxConcurrentLargeModels} large model(s)
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Connected Local Runtimes */}
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-tc-text-2">
          <Server className="h-3.5 w-3.5 text-sky-700 dark:text-sky-400" />
          <span>Local Inference Runtimes</span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {RUNTIME_CARDS.map((rt) => {
            const p = runtimeProbes[rt.id];
            const isBusy = probingRuntime === rt.id;
            return (
              <div
                key={rt.id}
                data-testid={`runtime-card-${rt.id}`}
                className="rounded-lg border border-tc-border bg-tc-canvas p-3 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-tc-text">{rt.label}</span>
                  {p ? (
                    p.reachable ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-tc-subtle" />
                    )
                  ) : null}
                </div>
                <div className="font-mono text-[10px] text-tc-muted break-all">{rt.defaultUrl}</div>
                <div className="text-[10.5px] text-tc-muted">
                  {p
                    ? p.reachable
                      ? `Online · ${p.models.length} model(s)`
                      : 'Offline / not running'
                    : 'Not probed yet'}
                </div>
                <button
                  type="button"
                  onClick={() => void probeRuntime(rt.id, rt.defaultUrl)}
                  disabled={isBusy}
                  className="flex w-full items-center justify-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] text-tc-text-2 hover:border-sky-500/50 disabled:opacity-50"
                >
                  {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3 text-sky-700 dark:text-sky-400" />}
                  <span>Probe Runtime</span>
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Independent Brain Style + Local Model Pairing */}
      <div className="rounded-lg border border-violet-500/20 bg-violet-500/5 p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-violet-800 dark:text-violet-200">
            <Brain className="h-3.5 w-3.5 text-violet-700 dark:text-violet-400" />
            <span>Independent Brain Style & Local Model Pairing</span>
          </div>
          <div className="flex flex-wrap gap-1">
            {(['gpt', 'gemini', 'claude', 'tricode'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setPreviewStyle(st)}
                className={`rounded border px-2 py-0.5 font-mono text-[10px] ${
                  previewStyle === st
                    ? 'border-violet-400/60 bg-violet-500/25 text-violet-800 dark:text-violet-100'
                    : 'border-tc-border bg-tc-canvas text-tc-muted hover:text-tc-text-2'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>
        <div className="text-[11px] text-tc-text-2 font-mono break-words">
          {sampleLocalBinding.displayLabel}
        </div>
        <p className="text-[10.5px] text-tc-muted">
          Thinking style is strictly separate from the served model identity. Selecting Claude-Inspired on a local Qwen model never mislabels the model as Claude.
        </p>
      </div>

      {/* Open-Source Model Catalog */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-tc-text-2">
            <HardDrive className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
            <span>Open-Source Model Library (Actual Licenses & Hardware Fit)</span>
          </div>
          <span className="text-[10px] text-tc-subtle">Large weights never auto-download without approval.</span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {MODEL_CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setActiveCat(c.id)}
              className={`rounded border px-2 py-1 text-[10.5px] ${
                activeCat === c.id
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                  : 'border-tc-border bg-tc-canvas text-tc-muted hover:text-tc-text-2'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="divide-y divide-tc-border rounded border border-tc-border bg-tc-canvas">
          {catalogEntries.map((m) => {
            const fit = hardware ? evaluateModelHardwareFit(m, hardware) : null;
            const fitBadge = fit ? FIT_BADGE[fit.fit] : null;
            return (
              <div key={m.id} className="p-3 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-tc-text">{m.displayName}</span>
                  <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9.5px] text-tc-text-2">
                    {m.parameterSizeB}B · {m.recommendedQuant}
                  </span>
                  <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-sky-800 dark:text-sky-200">
                    {m.licenseId}
                  </span>
                  {fitBadge && (
                    <span className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${fitBadge.cls}`}>
                      {fitBadge.label}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] text-tc-muted">
                  <span>RAM: <span className="font-mono text-tc-text-2">~{m.estimatedRamGb} GB</span></span>
                  <span>Disk: <span className="font-mono text-tc-text-2">~{m.estimatedDiskGb} GB</span></span>
                  <span>Context: <span className="font-mono text-tc-text-2">{m.contextWindow.toLocaleString()}</span></span>
                  <span>Modalities: <span className="font-mono text-tc-text-2">{m.modalities.join(', ')}</span></span>
                  <span>Runtimes: <span className="font-mono text-tc-text-2">{m.runtimes.join(', ')}</span></span>
                </div>
                <p className="text-[10.5px] text-tc-subtle">
                  {m.licenseNote} {fit ? `· ${fit.reason}` : ''}
                </p>
              </div>
            );
          })}
        </div>
      </div>

      {/* Specialized Role Routing Summary */}
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-tc-text-2">
          <Sparkles className="h-3.5 w-3.5 text-amber-700 dark:text-amber-400" />
          <span>Free-Only Adaptive Role Routing ({unifiedRegistry.length} unique models indexed)</span>
        </div>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
          {ROLES.map((role) => {
            const pick = routeModelForRole(unifiedRegistry, role);
            return (
              <div key={role} className="rounded border border-tc-border bg-tc-canvas px-2.5 py-2 text-[10.5px]">
                <div className="font-mono uppercase text-tc-subtle">{role}</div>
                <div className="truncate font-medium text-tc-text-2">
                  {pick.selected ? `${pick.selected.displayName}` : 'No free model connected'}
                </div>
                <div className="font-mono text-[9.5px] text-tc-subtle">
                  {pick.selected
                    ? `${pick.selected.runtime} · ${formatCostCategoryLabel(pick.selected.pricingCategory)}`
                    : pick.blockedPaidCount > 0
                    ? `${pick.blockedPaidCount} paid model(s) blocked`
                    : 'Connect Ollama/Magpie'}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Optional Live Hugging Face Search */}
      <div className="space-y-2 rounded-lg border border-tc-border bg-tc-canvas p-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="flex flex-1 items-center gap-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-tc-muted" />
            <input
              type="text"
              value={hfQuery}
              onChange={(e) => setHfQuery(e.target.value)}
              placeholder="Search Hugging Face open-source models (e.g. qwen coder gguf)"
              className="min-w-0 flex-1 bg-transparent text-xs text-tc-text placeholder:text-tc-subtle focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => void searchHuggingFace()}
            disabled={hfBusy}
            className="flex shrink-0 items-center justify-center gap-1 rounded border border-tc-border bg-tc-surface px-3 py-1 text-[11px] text-tc-text-2 hover:border-emerald-500/50 disabled:opacity-50"
          >
            {hfBusy && <Loader2 className="h-3 w-3 animate-spin" />}
            <span>Search Hub</span>
          </button>
        </div>
        {hfError && <p className="text-[10.5px] text-amber-700 dark:text-amber-300">{hfError}</p>}
        {hfResults.length > 0 && (
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {hfResults.map((r) => (
              <a
                key={r.id}
                href={r.url}
                target="_blank"
                rel="noreferrer"
                className="rounded border border-tc-border bg-tc-surface px-2.5 py-2 text-[10.5px] hover:border-emerald-500/40"
              >
                <div className="truncate font-mono font-medium text-tc-text">{r.id}</div>
                <div className="text-tc-muted">
                  License: <span className="font-mono text-sky-700 dark:text-sky-300">{r.licenseId}</span> · {r.downloads.toLocaleString()} downloads
                </div>
              </a>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
