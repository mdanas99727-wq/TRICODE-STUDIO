/**
 * Phase 21 — Dedicated Magpie Connections Extension (Settings → Extensions → Magpie Connections).
 *
 * Implements the genuine protocol verified from https://github.com/yetone/magpie.git (MIT):
 *   - GET /api/hello      -> { "name": "magpie", "version": "..." }
 *   - GET /v1/models      -> unified model catalog with capabilities & pricing
 *   - GET /v1/magpie/quotas -> optional quota summary
 *   - Local default: http://127.0.0.1:3425 (remote endpoints require https:// & optional Bearer key)
 *
 * Never reports connected merely because an endpoint URL was entered.
 * Never writes auth tokens to localStorage or sessionStorage.
 */

import React, { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Plug,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Unplug,
  XCircle,
} from 'lucide-react';
import {
  formatCostCategoryLabel,
  MAGPIE_DEFAULT_LOCAL_URL,
  MAGPIE_LICENSE,
  MAGPIE_REPO_URL,
  type MagpieDiscoveredModel,
  type MagpieDiscoveryResult,
  type MagpieHelloResult,
  type MagpieQuotaInfo,
} from '../lib/localAi';
import {
  deletePersonalIntegrationSecret,
  savePersonalIntegrationSecret,
} from '../lib/integrations/personalVault';
import { auth } from '../lib/firebase';
import { safeReadJson } from '../lib/security';

export interface MagpieConnectionsPanelProps {
  userSignedIn: boolean;
  onModelsDiscovered?: (models: MagpieDiscoveredModel[]) => void;
  onSelectDefaultModel?: (model: MagpieDiscoveredModel) => void;
  onToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

const COST_BADGE: Record<MagpieDiscoveredModel['pricingCategory'], string> = {
  local_free: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  free_remote_tier: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200',
  limited_free_tier: 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200',
  paid_disabled: 'border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300',
  unknown_not_verified: 'border-tc-border bg-tc-surface text-tc-text-2',
};

export const MagpieConnectionsPanel: React.FC<MagpieConnectionsPanelProps> = ({
  userSignedIn,
  onModelsDiscovered,
  onSelectDefaultModel,
  onToast,
}) => {
  const [endpoint, setEndpoint] = useState(MAGPIE_DEFAULT_LOCAL_URL);
  const [label, setLabel] = useState('Local Magpie Gateway');
  const [gatewayToken, setGatewayToken] = useState('');
  const [allowAuthorizedLan, setAllowAuthorizedLan] = useState(false);

  const [busy, setBusy] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [magpieVersion, setMagpieVersion] = useState<string | undefined>();
  const [lastConnectedAt, setLastConnectedAt] = useState<number | undefined>();
  const [lastError, setLastError] = useState<string | undefined>();
  const [models, setModels] = useState<MagpieDiscoveredModel[]>([]);
  const [defaultModelId, setDefaultModelId] = useState<string | undefined>();
  const [quotas, setQuotas] = useState<MagpieQuotaInfo | undefined>();
  const [expandedModelId, setExpandedModelId] = useState<string | null>(null);
  const [configModelId, setConfigModelId] = useState<string | null>(null);
  const [modelNotes, setModelNotes] = useState<Record<string, { role?: string; temperature?: string }>>({});
  const [showRemovedNotice, setShowRemovedNotice] = useState(false);

  const runProbe = async (action: 'connect' | 'test' | 'discover' | 'refresh') => {
    setBusy(action);
    setShowRemovedNotice(false);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (gatewayToken.trim()) headers['x-gateway-token'] = gatewayToken.trim();
      const discover = action !== 'test';
      const res = await fetch('/api/local-ai/magpie/probe', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          baseUrl: endpoint.trim(),
          discover,
          includeQuotas: action === 'connect' || action === 'refresh',
          allowAuthorizedLan,
        }),
      });
      const parsed = await safeReadJson<{
        ok?: boolean;
        hello?: MagpieHelloResult;
        discovery?: MagpieDiscoveryResult;
        quotas?: MagpieQuotaInfo;
        error?: string;
      }>(res);
      const hello = parsed.data?.hello;
      if (!res.ok || !hello?.ok || !hello.isMagpie) {
        setConnected(false);
        setMagpieVersion(undefined);
        const msg = hello?.error || parsed.data?.error || `Could not verify Magpie at ${endpoint.trim()}.`;
        setLastError(msg);
        onToast(msg, 'error');
        return;
      }

      setConnected(true);
      setMagpieVersion(hello.version);
      setLastConnectedAt(hello.checkedAt);
      setLastError(undefined);

      if (parsed.data?.discovery) {
        if (parsed.data.discovery.ok) {
          const found = parsed.data.discovery.models;
          setModels(found);
          onModelsDiscovered?.(found);
          if (!defaultModelId) {
            const firstFree = found.find((m) => m.pricingCategory === 'local_free' || m.pricingCategory === 'free_remote_tier');
            if (firstFree) setDefaultModelId(firstFree.id);
          }
          onToast(
            `Connected to Magpie${hello.version ? ` v${hello.version}` : ''} (${found.length} model(s) discovered).`,
            'success'
          );
        } else {
          setLastError(parsed.data.discovery.error);
          onToast(parsed.data.discovery.error || 'Magpie connected, but model discovery failed.', 'info');
        }
      } else {
        onToast(`Magpie gateway verified${hello.version ? ` (v${hello.version})` : ''}.`, 'success');
      }

      if (parsed.data?.quotas) setQuotas(parsed.data.quotas);

      // Save remote auth token only to Phase 9 Vault when signed in & user clicked Connect
      if (action === 'connect' && gatewayToken.trim() && userSignedIn && auth.currentUser?.uid) {
        const saved = await savePersonalIntegrationSecret(auth.currentUser.uid, 'magpie', gatewayToken.trim());
        if (saved.ok) onToast('Magpie gateway token saved encrypted in your Key Vault.', 'info');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Magpie probe failed.';
      setConnected(false);
      setLastError(msg);
      onToast(msg, 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = () => {
    setConnected(false);
    setMagpieVersion(undefined);
    setLastError(undefined);
    onToast('Disconnected from Magpie gateway (local config preserved).', 'info');
  };

  const handleRemoveConnection = async () => {
    setConnected(false);
    setMagpieVersion(undefined);
    setModels([]);
    setDefaultModelId(undefined);
    setQuotas(undefined);
    setLastError(undefined);
    setGatewayToken('');
    setEndpoint(MAGPIE_DEFAULT_LOCAL_URL);
    setShowRemovedNotice(true);
    onModelsDiscovered?.([]);
    if (userSignedIn && auth.currentUser?.uid) {
      try {
        await deletePersonalIntegrationSecret(auth.currentUser.uid, 'magpie');
      } catch {
        // Ignore if not saved
      }
    }
    onToast('Removed Magpie connection settings and cleared in-memory token.', 'info');
  };

  const activeModel = models.find((m) => m.id === defaultModelId);

  return (
    <section
      id="magpie-connections"
      data-testid="magpie-connections-panel"
      className="rounded-xl border border-violet-500/25 bg-tc-panel p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Plug className="h-4 w-4 shrink-0 text-violet-700 dark:text-violet-400" />
            <h2 className="text-sm font-semibold text-tc-text">
              Magpie Connections
            </h2>
            <span className="rounded border border-violet-500/35 bg-violet-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-violet-800 dark:text-violet-200">
              EXTENSION · {MAGPIE_LICENSE}
            </span>
            <span
              data-testid="magpie-status-badge"
              className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                connected
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : lastError
                  ? 'border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300'
                  : 'border-tc-border bg-tc-surface text-tc-muted'
              }`}
            >
              {connected ? `Connected${magpieVersion ? ` v${magpieVersion}` : ''}` : lastError ? 'Connection Failed' : 'Disconnected'}
            </span>
          </div>
          <p className="text-xs text-tc-muted">
            First-class adapter for{' '}
            <a href={MAGPIE_REPO_URL} target="_blank" rel="noreferrer" className="text-violet-700 dark:text-violet-300 hover:underline">
              yetone/magpie
            </a>
            . Uses real <span className="font-mono text-tc-text-2">GET /api/hello</span> identity verification and{' '}
            <span className="font-mono text-tc-text-2">GET /v1/models</span> discovery — never marks connected just because a URL is entered.
          </p>
        </div>
      </div>

      {/* Connection Form */}
      <div className="grid grid-cols-1 items-end gap-3 md:grid-cols-3">
        <div className="space-y-1">
          <label className="text-[10.5px] font-medium text-tc-muted">Connection Label</label>
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Local Magpie Gateway"
            className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text focus:border-violet-500/60 focus:outline-none"
          />
        </div>
        <div className="space-y-1">
          <label className="text-[10.5px] font-medium text-tc-muted">Gateway Endpoint URL</label>
          <input
            type="text"
            data-testid="magpie-endpoint-input"
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
            placeholder={MAGPIE_DEFAULT_LOCAL_URL}
            className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text focus:border-violet-500/60 focus:outline-none"
          />
        </div>
        <div className="space-y-1">
          <label className="text-[10.5px] font-medium text-tc-muted">
            Optional Gateway Token <span className="text-tc-subtle">(remote/shared only)</span>
          </label>
          <input
            type="password"
            autoComplete="off"
            value={gatewayToken}
            onChange={(e) => setGatewayToken(e.target.value)}
            placeholder={userSignedIn ? 'Encrypted in Vault on Connect' : 'Tab memory only'}
            className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text placeholder:text-tc-subtle focus:border-violet-500/60 focus:outline-none"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-tc-muted">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={allowAuthorizedLan}
            onChange={(e) => setAllowAuthorizedLan(e.target.checked)}
            className="rounded border-tc-border-strong bg-tc-surface text-violet-500"
          />
          <span>Explicitly allow authorized private LAN endpoint (metadata endpoints always blocked)</span>
        </label>
        <span className="font-mono text-[10px] text-tc-subtle">
          Protocols: OpenAI Chat · Responses · Anthropic · Gemini
        </span>
      </div>

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="magpie-connect-btn"
          onClick={() => void runProbe('connect')}
          disabled={busy !== null}
          className="flex items-center gap-1.5 rounded border border-violet-500/50 bg-violet-500/20 px-3 py-1.5 text-xs font-medium text-violet-800 dark:text-violet-100 hover:bg-violet-500/30 disabled:opacity-50"
        >
          {busy === 'connect' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plug className="h-3.5 w-3.5" />}
          <span>Connect</span>
        </button>
        <button
          type="button"
          data-testid="magpie-test-btn"
          onClick={() => void runProbe('test')}
          disabled={busy !== null}
          className="flex items-center gap-1.5 rounded border border-tc-border bg-tc-surface px-3 py-1.5 text-xs text-tc-text-2 hover:border-violet-500/50 disabled:opacity-50"
        >
          {busy === 'test' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5 text-violet-700 dark:text-violet-400" />}
          <span>Test Connection</span>
        </button>
        <button
          type="button"
          data-testid="magpie-discover-btn"
          onClick={() => void runProbe('discover')}
          disabled={busy !== null}
          className="flex items-center gap-1.5 rounded border border-tc-border bg-tc-surface px-3 py-1.5 text-xs text-tc-text-2 hover:border-violet-500/50 disabled:opacity-50"
        >
          {busy === 'discover' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5 text-sky-700 dark:text-sky-400" />}
          <span>Discover Models</span>
        </button>
        <button
          type="button"
          onClick={() => void runProbe('refresh')}
          disabled={busy !== null}
          className="flex items-center gap-1.5 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-xs text-tc-text-2 hover:border-violet-500/50 disabled:opacity-50"
        >
          {busy === 'refresh' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          <span>Refresh Models</span>
        </button>
        {connected && (
          <button
            type="button"
            onClick={handleDisconnect}
            className="flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-200 hover:bg-amber-500/20"
          >
            <Unplug className="h-3.5 w-3.5" />
            <span>Disconnect</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => void handleRemoveConnection()}
          className="flex items-center gap-1.5 rounded border border-red-500/35 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-800 dark:text-red-200 hover:bg-red-500/20"
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>Remove Connection</span>
        </button>
      </div>

      {/* Dashboard Summary */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded border border-tc-border bg-tc-canvas px-3 py-2">
          <div className="font-mono text-[9.5px] uppercase text-tc-subtle">Version</div>
          <div className="font-mono text-xs font-semibold text-tc-text">{magpieVersion || '—'}</div>
        </div>
        <div className="rounded border border-tc-border bg-tc-canvas px-3 py-2">
          <div className="font-mono text-[9.5px] uppercase text-tc-subtle">Discovered Models</div>
          <div className="font-mono text-xs font-semibold text-tc-text">{models.length}</div>
        </div>
        <div className="rounded border border-tc-border bg-tc-canvas px-3 py-2">
          <div className="font-mono text-[9.5px] uppercase text-tc-subtle">Active Default</div>
          <div className="truncate font-mono text-xs font-semibold text-violet-700 dark:text-violet-300">
            {activeModel?.displayName || defaultModelId || 'None'}
          </div>
        </div>
        <div className="rounded border border-tc-border bg-tc-canvas px-3 py-2">
          <div className="font-mono text-[9.5px] uppercase text-tc-subtle">Last Verified</div>
          <div className="font-mono text-xs font-semibold text-tc-text-2">
            {lastConnectedAt ? new Date(lastConnectedAt).toLocaleTimeString() : 'Never'}
          </div>
        </div>
      </div>

      {lastError && (
        <div
          data-testid="magpie-error-banner"
          className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11px] text-red-800 dark:text-red-200"
        >
          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-700 dark:text-red-400" />
          <span>{lastError}</span>
        </div>
      )}

      {showRemovedNotice && (
        <div className="rounded-lg border border-tc-border bg-tc-canvas px-3 py-2 text-[11px] text-tc-muted">
          Magpie connection cleared. Start Magpie locally (<span className="font-mono text-tc-text-2">http://127.0.0.1:3425</span>) and click Connect whenever ready.
        </div>
      )}

      {quotas?.ok && quotas.rawSummary && (
        <div className="rounded border border-violet-500/20 bg-violet-500/5 px-3 py-2 text-[10.5px] text-violet-800 dark:text-violet-200">
          <span className="font-mono font-semibold">Magpie Quotas:</span>{' '}
          <span className="font-mono text-tc-text-2 break-all">{quotas.rawSummary.slice(0, 220)}</span>
        </div>
      )}

      {/* Discovered Models List */}
      {models.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-tc-text-2">
            <Server className="h-3.5 w-3.5 text-violet-700 dark:text-violet-400" />
            <span>Discovered Magpie Models ({models.length})</span>
          </div>
          <div className="divide-y divide-tc-border rounded border border-tc-border bg-tc-canvas">
            {models.map((m) => {
              const isDefault = m.id === defaultModelId;
              const isExpanded = expandedModelId === m.id;
              const isConfig = configModelId === m.id;
              const paidBlocked = m.pricingCategory === 'paid_disabled';

              return (
                <div key={m.id} className="p-3 space-y-2">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-tc-text">{m.displayName}</span>
                        <span className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${COST_BADGE[m.pricingCategory]}`}>
                          {formatCostCategoryLabel(m.pricingCategory)}
                        </span>
                        <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9.5px] text-tc-muted">
                          {m.executionLocation}
                        </span>
                        {isDefault && (
                          <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-700 dark:text-emerald-300">
                            Default
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] text-tc-muted">
                        <span>ID: <span className="font-mono text-tc-text-2">{m.id}</span></span>
                        <span>Provider: <span className="font-mono text-tc-text-2">{m.provider}</span></span>
                        {m.contextWindow && (
                          <span>Context: <span className="font-mono text-tc-text-2">{m.contextWindow.toLocaleString()}</span></span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={paidBlocked}
                        onClick={() => {
                          setDefaultModelId(m.id);
                          onSelectDefaultModel?.(m);
                          onToast(`Selected "${m.displayName}" via Magpie as default.`, 'success');
                        }}
                        className="flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10.5px] text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        <span>{isDefault ? 'Selected' : 'Set Default'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfigModelId(isConfig ? null : m.id)}
                        className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] text-tc-text-2 hover:border-violet-500/40"
                      >
                        <SlidersHorizontal className="h-3 w-3" />
                        <span>Configure</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandedModelId(isExpanded ? null : m.id)}
                        className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] text-tc-muted hover:text-tc-text-2"
                      >
                        <span>Details</span>
                        {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                      </button>
                    </div>
                  </div>

                  {isConfig && (
                    <div className="grid grid-cols-1 gap-2 rounded border border-violet-500/20 bg-tc-surface p-2.5 sm:grid-cols-2">
                      <input
                        type="text"
                        placeholder="Preferred Brain role (e.g. coder, planner)"
                        value={modelNotes[m.id]?.role || ''}
                        onChange={(e) =>
                          setModelNotes((prev) => ({
                            ...prev,
                            [m.id]: { ...prev[m.id], role: e.target.value },
                          }))
                        }
                        className="rounded border border-tc-border bg-tc-canvas px-2 py-1 text-[11px] text-tc-text"
                      />
                      <input
                        type="text"
                        placeholder="Temperature override (optional, e.g. 0.2)"
                        value={modelNotes[m.id]?.temperature || ''}
                        onChange={(e) =>
                          setModelNotes((prev) => ({
                            ...prev,
                            [m.id]: { ...prev[m.id], temperature: e.target.value },
                          }))
                        }
                        className="rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[11px] text-tc-text"
                      />
                    </div>
                  )}

                  {isExpanded && (
                    <div className="rounded border border-tc-border bg-tc-surface p-2.5 text-[10.5px] text-tc-text-2 space-y-1">
                      <p>{m.pricingNote}</p>
                      <p className="text-tc-muted">
                        Modalities: <span className="font-mono text-tc-text-2">{m.modalities.join(', ')}</span> ·
                        Tools: <span className="font-mono text-tc-text-2">{m.supportsToolCalling ? 'yes' : 'no'}</span> ·
                        Structured: <span className="font-mono text-tc-text-2">{m.supportsStructuredOutput ? 'yes' : 'no'}</span> ·
                        Reasoning: <span className="font-mono text-tc-text-2">{m.supportsReasoning ? 'yes' : 'no'}</span>
                      </p>
                      {m.nativeEndpoints && (
                        <p className="text-tc-muted">
                          Endpoints: <span className="font-mono text-tc-text-2">{m.nativeEndpoints.join(', ')}</span>
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};
