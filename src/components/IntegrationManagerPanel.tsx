/**
 * Phase 20 — Unified Integration Manager Panel (Free-Only & Single-Integration BYOK).
 *
 * Allows configuring, applying, testing, and removing ONE integration at a time:
 *   - Works completely with ZERO API keys configured.
 *   - Every search & deployment integration is independently optional.
 *   - Credit-card-required providers (Brave Search) are DISABLED by default.
 *   - Personal BYOK keys save strictly to the signed-in account's encrypted
 *     Phase 9 Key Vault (users/{uid}/secrets/integration_{providerId}).
 *   - When signed out, keys stay strictly in tab memory (NEVER localStorage/sessionStorage).
 *   - Clearly labels Account-Specific BYOK vs Administrator-Managed Shared Server keys.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Cpu,
  Globe,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  Monitor,
  Plug,
  RefreshCw,
  Rocket,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { BridgeConfig, McpServerConfig, ProviderConfig, ProviderStatus } from '../shared/types';
import {
  buildUnifiedIntegrationRegistry,
  groupIntegrationsByCategory,
  summarizeIntegrationCounts,
  type IntegrationCategory,
  type IntegrationConnectionStatus,
  type IntegrationUsageStatus,
  type IntegrationVerificationSnapshot,
  type ServerIntegrationsStatus,
  type UnifiedIntegrationRecord,
} from '../lib/integrations';
import {
  deletePersonalIntegrationSecret,
  listPersonalIntegrationSecretMeta,
  loadPersonalIntegrationSecret,
  mergeSingleIntegrationCredential,
  savePersonalIntegrationSecret,
  type PersonalIntegrationKeyMeta,
} from '../lib/integrations/personalVault';
import { auth, testConnection as testFirestoreConnection } from '../lib/firebase';
import { safeReadJson } from '../lib/security';

export interface IntegrationManagerPanelProps {
  providers: ProviderConfig[];
  statuses: Record<string, ProviderStatus>;
  bridge: BridgeConfig;
  mcpServers?: McpServerConfig[];
  userSignedIn: boolean;
  onToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

const CATEGORY_META: Array<{
  id: IntegrationCategory;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'ai_providers', label: 'AI Providers', Icon: Cpu },
  { id: 'web_search', label: 'Web Search', Icon: Search },
  { id: 'browser_automation', label: 'Browser Automation', Icon: Monitor },
  { id: 'deployment', label: 'Deployment & CI/CD', Icon: Rocket },
  { id: 'cloud_storage', label: 'Cloud Storage & Vault', Icon: Cloud },
  { id: 'mcp_services', label: 'MCP Services', Icon: Plug },
  { id: 'other', label: 'Other Services', Icon: Layers },
];

const STATUS_BADGE: Record<IntegrationConnectionStatus, { label: string; cls: string }> = {
  verified: { label: 'Verified', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' },
  connected: { label: 'Connected', cls: 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300' },
  configured_untested: { label: 'Configured (Untested)', cls: 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300' },
  auth_required: { label: 'Auth Required', cls: 'border-orange-500/40 bg-orange-500/15 text-orange-700 dark:text-orange-300' },
  unconfigured: { label: 'Unconfigured', cls: 'border-tc-border bg-tc-surface text-tc-muted' },
  unavailable: { label: 'Disabled / Off', cls: 'border-tc-border bg-tc-surface/70 text-tc-subtle' },
  failed: { label: 'Failed', cls: 'border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300' },
};

const USAGE_LABEL: Record<IntegrationUsageStatus, { label: string; cls: string }> = {
  ready_free: { label: 'Ready (Free)', cls: 'text-emerald-700 dark:text-emerald-300' },
  ready_byok: { label: 'Ready (BYOK)', cls: 'text-sky-700 dark:text-sky-300' },
  ready_shared: { label: 'Ready (Shared)', cls: 'text-amber-700 dark:text-amber-300' },
  verified: { label: 'Verified OK', cls: 'text-emerald-700 dark:text-emerald-300' },
  quota_exhausted: { label: 'Quota Exhausted', cls: 'text-red-700 dark:text-red-300' },
  disabled_requires_card: { label: 'Disabled (Card Req.)', cls: 'text-rose-700 dark:text-rose-300' },
  not_configured: { label: 'Not Configured', cls: 'text-tc-muted' },
  auth_required: { label: 'Auth Required', cls: 'text-orange-700 dark:text-orange-300' },
  error: { label: 'Error', cls: 'text-red-700 dark:text-red-300' },
};

const PRICING_BADGE: Record<UnifiedIntegrationRecord['pricingTier'], { label: string; cls: string }> = {
  built_in_free: { label: 'Built-in Free', cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
  free_no_card: { label: 'Free · No Card', cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
  self_hosted_free: { label: 'Free · Local', cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
  byok_user_account: { label: 'BYOK Account', cls: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300' },
  credit_card_required: { label: 'Card Required', cls: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300' },
};

const OWNERSHIP_LABEL: Record<UnifiedIntegrationRecord['credentialOwnership'], string> = {
  account_byok: 'Account-Specific BYOK (Private)',
  admin_shared_server: 'Admin-Managed Shared Server',
  device_local: 'Device Local',
  none: 'No Credentials Needed',
};

async function buildAuthHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...(extra || {}) };
  if (auth.currentUser) {
    try {
      const token = await auth.currentUser.getIdToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    } catch {
      // Leave unauthenticated if token fetch fails; server verifies strictly if supplied
    }
  }
  return headers;
}

export const IntegrationManagerPanel: React.FC<IntegrationManagerPanelProps> = ({
  providers,
  statuses,
  bridge,
  mcpServers = [],
  userSignedIn,
  onToast,
}) => {
  const [serverStatus, setServerStatus] = useState<ServerIntegrationsStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [activeCategory, setActiveCategory] = useState<'all' | IntegrationCategory>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftKey, setDraftKey] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [verifications, setVerifications] = useState<Record<string, IntegrationVerificationSnapshot>>({});
  const [firestoreConnected, setFirestoreConnected] = useState<boolean | null>(null);
  const [vaultConfigured, setVaultConfigured] = useState<boolean | null>(null);

  // Metadata ONLY from signed-in account's Phase 9 encrypted Key Vault (never plaintext!)
  const [vaultMeta, setVaultMeta] = useState<Record<string, PersonalIntegrationKeyMeta>>({});
  // Ephemeral tab-memory BYOK keys ONLY (never written to localStorage/sessionStorage!)
  const [sessionKeys, setSessionKeys] = useState<Record<string, string>>({});
  // Explicit opt-in flags for credit-card-required providers (default EMPTY = disabled)
  const [optedInCardProviders, setOptedInCardProviders] = useState<Record<string, boolean>>({});

  const refreshServerStatus = useCallback(async (showToast = false) => {
    setLoadingStatus(true);
    try {
      const headers = await buildAuthHeaders();
      const [intRes, vaultRes] = await Promise.all([
        fetch('/api/integrations/status', { headers }),
        fetch('/api/vault/status'),
      ]);
      if (intRes.ok) {
        const parsed = await safeReadJson<ServerIntegrationsStatus>(intRes);
        if (parsed.data?.ok) setServerStatus(parsed.data);
      }
      if (vaultRes.ok) {
        const parsed = await safeReadJson<{ configured?: boolean }>(vaultRes);
        setVaultConfigured(Boolean(parsed.data?.configured));
      }
      if (showToast) onToast('Refreshed free-only integration & quota status.', 'info');
    } catch {
      if (showToast) onToast('Could not reach local integration status route.', 'error');
    } finally {
      setLoadingStatus(false);
    }
  }, [onToast]);

  const refreshPersonalVaultMeta = useCallback(async () => {
    const uid = auth.currentUser?.uid;
    if (!userSignedIn || !uid) {
      setVaultMeta({});
      return;
    }
    try {
      const meta = await listPersonalIntegrationSecretMeta(uid);
      setVaultMeta(meta);
    } catch {
      // Keep UI functional even if Firestore is offline
    }
  }, [userSignedIn]);

  useEffect(() => {
    void refreshServerStatus(false);
  }, [refreshServerStatus]);

  useEffect(() => {
    void refreshPersonalVaultMeta();
  }, [refreshPersonalVaultMeta]);

  const personalVaultProviders = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const k of Object.keys(vaultMeta)) map[k] = true;
    for (const k of Object.keys(sessionKeys)) map[k] = true;
    return map;
  }, [vaultMeta, sessionKeys]);

  const records = useMemo(
    () =>
      buildUnifiedIntegrationRegistry({
        providers,
        statuses,
        bridge,
        mcpServers,
        serverStatus,
        verifications,
        firestoreConnected,
        vaultConfigured,
        userSignedIn,
        personalVaultProviders,
        optedInCardProviders,
      }),
    [
      providers,
      statuses,
      bridge,
      mcpServers,
      serverStatus,
      verifications,
      firestoreConnected,
      vaultConfigured,
      userSignedIn,
      personalVaultProviders,
      optedInCardProviders,
    ]
  );

  const grouped = useMemo(() => groupIntegrationsByCategory(records), [records]);
  const counts = useMemo(() => summarizeIntegrationCounts(records), [records]);

  const openConfigureSingle = (rec: UnifiedIntegrationRecord) => {
    if (editingId === rec.id) {
      setEditingId(null);
      setDraftKey('');
      return;
    }
    setEditingId(rec.id);
    setDraftKey('');
  };

  /**
   * Applies & saves ONLY the selected single integration — NEVER demands other keys
   * and NEVER overwrites any existing saved credential.
   */
  const handleApplySingle = async (rec: UnifiedIntegrationRecord) => {
    const trimmed = draftKey.trim();
    if (!trimmed) {
      onToast(`Enter a key or token for ${rec.name} before clicking Apply.`, 'info');
      return;
    }
    setSavingId(rec.id);
    try {
      const uid = auth.currentUser?.uid;
      if (userSignedIn && uid) {
        const res = await savePersonalIntegrationSecret(uid, rec.provider, trimmed);
        if (!res.ok || !res.meta) {
          onToast(res.error || `Failed to save ${rec.name} key in Vault.`, 'error');
          return;
        }
        setVaultMeta((prev) => ({ ...prev, [rec.provider]: res.meta! }));
        // Keep session memory clear when persisted in encrypted Vault
        setSessionKeys((prev) => mergeSingleIntegrationCredential(prev, rec.provider, null));
        onToast(`Saved ${rec.name} privately to your encrypted Key Vault.`, 'success');
      } else {
        // Signed out: strictly ephemeral tab memory (NEVER localStorage or sessionStorage)
        setSessionKeys((prev) => mergeSingleIntegrationCredential(prev, rec.provider, trimmed));
        onToast(
          `${rec.name} key applied for this tab session only (sign in to save encrypted in Key Vault).`,
          'info'
        );
      }
      setDraftKey('');
      setEditingId(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : `Could not save ${rec.name} key.`, 'error');
    } finally {
      setSavingId(null);
    }
  };

  const handleRemoveSingle = async (rec: UnifiedIntegrationRecord) => {
    setSavingId(rec.id);
    try {
      const uid = auth.currentUser?.uid;
      if (userSignedIn && uid && vaultMeta[rec.provider]) {
        await deletePersonalIntegrationSecret(uid, rec.provider);
        setVaultMeta((prev) => {
          const next = { ...prev };
          delete next[rec.provider];
          return next;
        });
      }
      setSessionKeys((prev) => mergeSingleIntegrationCredential(prev, rec.provider, null));
      setVerifications((prev) => {
        const next = { ...prev };
        delete next[rec.id];
        return next;
      });
      onToast(`Removed personal key for ${rec.name}. Other integrations untouched.`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : `Failed to remove ${rec.name} key.`, 'error');
    } finally {
      setSavingId(null);
    }
  };

  const resolvePersonalKeyForSingleCall = async (providerId: string): Promise<string | undefined> => {
    if (sessionKeys[providerId]) return sessionKeys[providerId];
    const uid = auth.currentUser?.uid;
    if (userSignedIn && uid && vaultMeta[providerId]) {
      const loaded = await loadPersonalIntegrationSecret(uid, providerId);
      if (loaded.ok && loaded.key) return loaded.key;
    }
    return undefined;
  };

  const runLiveTest = async (rec: UnifiedIntegrationRecord) => {
    setTestingId(rec.id);
    const now = Date.now();
    try {
      if (rec.category === 'web_search') {
        if (rec.requiresCreditCard && !optedInCardProviders[rec.provider]) {
          const msg = `${rec.name} requires a credit card and is disabled under Free-Only policy.`;
          setVerifications((prev) => ({
            ...prev,
            [rec.id]: { status: 'unavailable', authStatus: 'missing_credentials', checkedAt: now, detail: msg },
          }));
          onToast(msg, 'info');
          return;
        }
        const envReady =
          rec.provider === 'firecrawl'
            ? Boolean(serverStatus?.envConfigured.firecrawl)
            : rec.provider === 'brave'
            ? Boolean(serverStatus?.envConfigured.braveSearch)
            : rec.provider === 'tavily'
            ? Boolean(serverStatus?.envConfigured.tavily)
            : false;
        const personalKey = await resolvePersonalKeyForSingleCall(rec.provider);
        if (!envReady && !personalKey) {
          const msg = `Optional provider "${rec.name}" is not configured. Configure its key individually if you want to use it.`;
          setVerifications((prev) => ({
            ...prev,
            [rec.id]: {
              status: 'unconfigured',
              authStatus: 'missing_credentials',
              checkedAt: now,
              detail: msg,
            },
          }));
          onToast(msg, 'info');
          return;
        }
        const headers = await buildAuthHeaders({
          'Content-Type': 'application/json',
          ...(personalKey ? { 'x-search-api-key': personalKey } : {}),
        });
        const res = await fetch('/api/integrations/search', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            query: 'TriCode integration health check',
            provider: rec.provider,
            allowCardRequiredProvider: Boolean(optedInCardProviders[rec.provider]),
            limit: 1,
          }),
        });
        const parsed = await safeReadJson<{
          ok?: boolean;
          results?: unknown[];
          credentialSource?: string;
          sharedQuotaRemaining?: number;
          sharedQuotaLimit?: number;
          error?: string;
          unconfigured?: boolean;
          quotaExhausted?: boolean;
        }>(res);
        const ok = Boolean(res.ok && parsed.data?.ok);
        const srcTag =
          parsed.data?.credentialSource === 'personal_byok'
            ? 'private BYOK key'
            : parsed.data?.credentialSource === 'admin_shared_server'
            ? 'admin-shared server key'
            : 'provider';
        setVerifications((prev) => ({
          ...prev,
          [rec.id]: {
            status: ok ? 'verified' : parsed.data?.unconfigured ? 'unconfigured' : 'failed',
            authStatus: ok ? 'authenticated' : parsed.data?.unconfigured ? 'missing_credentials' : 'failed',
            checkedAt: now,
            detail: ok
              ? `Verified via ${srcTag} (${parsed.data?.results?.length || 0} result(s)).`
              : parsed.data?.error || `HTTP ${res.status}`,
            error: ok ? undefined : parsed.data?.error || `HTTP ${res.status}`,
          },
        }));
        void refreshServerStatus(false);
        onToast(ok ? `${rec.name} verified via ${srcTag}.` : parsed.data?.error || `${rec.name} check failed.`, ok ? 'success' : 'error');
      } else if (rec.category === 'deployment') {
        const personalTok = await resolvePersonalKeyForSingleCall(rec.provider);
        const headers = await buildAuthHeaders({
          'Content-Type': 'application/json',
          ...(personalTok ? { 'x-provider-token': personalTok } : {}),
        });
        const res = await fetch('/api/integrations/deploy/check', {
          method: 'POST',
          headers,
          body: JSON.stringify({ target: rec.provider }),
        });
        const parsed = await safeReadJson<{
          ok?: boolean;
          authenticated?: boolean;
          connectionStatus?: IntegrationConnectionStatus;
          authStatus?: IntegrationVerificationSnapshot['authStatus'];
          detail?: string;
          error?: string;
        }>(res);
        setVerifications((prev) => ({
          ...prev,
          [rec.id]: {
            status: parsed.data?.connectionStatus || 'failed',
            authStatus: parsed.data?.authStatus || 'failed',
            checkedAt: now,
            detail: parsed.data?.detail || `HTTP ${res.status}`,
            error: parsed.data?.ok ? undefined : parsed.data?.error || parsed.data?.detail,
          },
        }));
        onToast(parsed.data?.detail || `${rec.name} checked.`, parsed.data?.authenticated ? 'success' : 'info');
      } else if (rec.id === 'browser:webfetch') {
        const res = await fetch('/api/integrations/browser/probe', { method: 'POST' });
        const ok = res.ok;
        setVerifications((prev) => ({
          ...prev,
          [rec.id]: {
            status: ok ? 'verified' : 'failed',
            authStatus: 'not_required',
            checkedAt: now,
            detail: ok ? 'Built-in free /api/webfetch probe succeeded.' : 'Browser probe unreachable.',
          },
        }));
        onToast(ok ? 'WebFetch backend verified (free, no key needed).' : 'WebFetch probe failed.', ok ? 'success' : 'error');
      } else if (rec.id === 'cloud:firestore') {
        const ok = await testFirestoreConnection();
        setFirestoreConnected(ok);
        setVerifications((prev) => ({
          ...prev,
          [rec.id]: {
            status: ok ? 'connected' : 'failed',
            authStatus: userSignedIn ? 'authenticated' : 'missing_credentials',
            checkedAt: now,
            detail: ok ? 'Firestore endpoint reachable.' : 'Firestore client appears offline.',
            error: ok ? undefined : 'Client offline',
          },
        }));
        onToast(ok ? 'Firestore reachable.' : 'Firestore check failed.', ok ? 'success' : 'error');
      } else if (rec.id === 'cloud:key_vault') {
        const res = await fetch('/api/vault/status');
        const parsed = await safeReadJson<{ configured?: boolean; error?: string }>(res);
        const ok = Boolean(res.ok && parsed.data?.configured);
        setVaultConfigured(ok);
        setVerifications((prev) => ({
          ...prev,
          [rec.id]: {
            status: ok ? 'verified' : 'unconfigured',
            authStatus: ok ? 'authenticated' : 'missing_credentials',
            checkedAt: now,
            detail: ok
              ? 'AES-256-GCM envelope vault active (isolates every account by UID; never exposes keys).'
              : 'VAULT_MASTER_KEY not configured on server.',
            error: ok ? undefined : parsed.data?.error,
          },
        }));
        onToast(ok ? 'Secure Key Vault verified.' : 'Vault master key is not configured on server.', ok ? 'success' : 'info');
      } else if (rec.category === 'ai_providers') {
        onToast(`Use the "${rec.name}" card above to configure your personal BYOK key.`, 'info');
      } else {
        await refreshServerStatus(true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setVerifications((prev) => ({
        ...prev,
        [rec.id]: { status: 'failed', authStatus: 'failed', checkedAt: now, detail: msg, error: msg },
      }));
      onToast(msg, 'error');
    } finally {
      setTestingId(null);
    }
  };

  const visibleCategories = activeCategory === 'all' ? CATEGORY_META : CATEGORY_META.filter((c) => c.id === activeCategory);
  const sharedUsage = serverStatus?.sharedServerUsage;

  return (
    <section
      data-testid="integration-manager-panel"
      className="rounded-xl border border-tc-border bg-tc-panel p-4 sm:p-5 space-y-4"
    >
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Globe className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
            <h2 className="text-sm font-semibold text-tc-text">
              Unified Integration Manager
            </h2>
            <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-700 dark:text-emerald-300">
              FREE-ONLY DEFAULT
            </span>
          </div>
          <p className="text-xs text-tc-muted">
            Configure one optional integration at a time — zero API keys are required to use TriCode Studio. Personal keys encrypt into your own Phase 9 Key Vault (never browser storage).
          </p>
        </div>
        <button
          type="button"
          data-testid="integration-refresh-btn"
          onClick={() => void refreshServerStatus(true)}
          disabled={loadingStatus}
          className="flex shrink-0 items-center justify-center gap-1.5 rounded border border-tc-border bg-tc-surface px-3 py-1.5 text-xs text-tc-text-2 hover:border-sky-500/50 disabled:opacity-50"
        >
          {loadingStatus ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          <span>Refresh Status</span>
        </button>
      </div>

      {/* Free-Only Policy Notice */}
      <div
        data-testid="free-only-policy-banner"
        className="flex flex-col gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2.5 text-[11px] text-emerald-800 dark:text-emerald-100/90 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex items-start gap-2">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
          <span>
            <strong>No credit card or paid fallback:</strong> Credit-card-required providers (such as Brave Search) stay disabled by default. When a free quota finishes, TriCode Studio stops and reports it.
          </span>
        </div>
        {sharedUsage && (
          <span className="shrink-0 font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
            Shared search quota: {sharedUsage.usedToday}/{sharedUsage.dailyLimitPerAccount} today
          </span>
        )}
      </div>

      {/* Summary Counts */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
        <div className="rounded border border-tc-border bg-tc-canvas px-3 py-2">
          <div className="font-mono text-[9.5px] uppercase text-tc-subtle">Total</div>
          <div className="font-mono text-sm font-semibold text-tc-text">{counts.total}</div>
        </div>
        <div className="rounded border border-emerald-500/20 bg-emerald-500/5 px-3 py-2">
          <div className="font-mono text-[9.5px] uppercase text-emerald-700 dark:text-emerald-400/80">Verified</div>
          <div className="font-mono text-sm font-semibold text-emerald-700 dark:text-emerald-300">{counts.verified}</div>
        </div>
        <div className="rounded border border-sky-500/20 bg-sky-500/5 px-3 py-2">
          <div className="font-mono text-[9.5px] uppercase text-sky-700 dark:text-sky-400/80">Connected</div>
          <div className="font-mono text-sm font-semibold text-sky-700 dark:text-sky-300">{counts.connected}</div>
        </div>
        <div className="rounded border border-amber-500/20 bg-amber-500/5 px-3 py-2">
          <div className="font-mono text-[9.5px] uppercase text-amber-700 dark:text-amber-400/80">Untested</div>
          <div className="font-mono text-sm font-semibold text-amber-700 dark:text-amber-300">{counts.configuredUntested}</div>
        </div>
        <div className="rounded border border-tc-border bg-tc-canvas px-3 py-2">
          <div className="font-mono text-[9.5px] uppercase text-tc-subtle">Unconfigured</div>
          <div className="font-mono text-sm font-semibold text-tc-text-2">{counts.unconfigured}</div>
        </div>
        <div className="rounded border border-rose-500/20 bg-rose-500/5 px-3 py-2">
          <div className="font-mono text-[9.5px] uppercase text-rose-700 dark:text-rose-400/80">Card Disabled</div>
          <div className="font-mono text-sm font-semibold text-rose-700 dark:text-rose-300">{counts.disabledByPolicy}</div>
        </div>
      </div>

      {/* Category Filter */}
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setActiveCategory('all')}
          className={`rounded border px-2.5 py-1 text-[11px] transition-colors ${
            activeCategory === 'all'
              ? 'border-sky-500/50 bg-sky-500/15 text-sky-800 dark:text-sky-100'
              : 'border-tc-border bg-tc-canvas text-tc-muted hover:text-tc-text-2'
          }`}
        >
          All ({counts.total})
        </button>
        {CATEGORY_META.map(({ id, label }) => {
          const count = grouped[id].length;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveCategory(id)}
              className={`rounded border px-2.5 py-1 text-[11px] transition-colors ${
                activeCategory === id
                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-800 dark:text-sky-100'
                  : 'border-tc-border bg-tc-canvas text-tc-muted hover:text-tc-text-2'
              }`}
            >
              {label} ({count})
            </button>
          );
        })}
      </div>

      {/* Grouped Integration Rows */}
      <div className="space-y-4">
        {visibleCategories.map(({ id, label, Icon }) => {
          const list = grouped[id];
          if (list.length === 0 && id === 'mcp_services') {
            return (
              <div key={id} className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-tc-text-2">
                  <Icon className="h-3.5 w-3.5 text-tc-muted" />
                  <span>{label}</span>
                </div>
                <div className="rounded border border-tc-border bg-tc-canvas px-3 py-2.5 text-[11px] text-tc-subtle">
                  No MCP servers registered yet. Optionally import a trusted local MCP server in Terminal → Extensions.
                </div>
              </div>
            );
          }
          if (list.length === 0) return null;

          return (
            <div key={id} className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-tc-text-2">
                <Icon className="h-3.5 w-3.5 text-sky-700 dark:text-sky-400" />
                <span>{label}</span>
              </div>
              <div className="divide-y divide-tc-border rounded border border-tc-border bg-tc-canvas">
                {list.map((rec) => {
                  const badge = STATUS_BADGE[rec.connectionStatus];
                  const priceBadge = PRICING_BADGE[rec.pricingTier];
                  const usageBadge = USAGE_LABEL[rec.usageStatus];
                  const isExpanded = expandedId === rec.id;
                  const isEditing = editingId === rec.id;
                  const isTesting = testingId === rec.id;
                  const isSaving = savingId === rec.id;
                  const hasVaultMeta = Boolean(vaultMeta[rec.provider]);
                  const hasSessionKey = Boolean(sessionKeys[rec.provider]);
                  const hasPersonalKey = hasVaultMeta || hasSessionKey;

                  return (
                    <div
                      key={rec.id}
                      data-testid={`integration-row-${rec.provider}`}
                      className="p-3 space-y-2.5"
                    >
                      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-start lg:justify-between">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-semibold text-tc-text">{rec.name}</span>
                            <span className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${badge.cls}`}>
                              {badge.label}
                            </span>
                            <span className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${priceBadge.cls}`}>
                              {priceBadge.label}
                            </span>
                            <span className="rounded border border-tc-border/80 bg-tc-surface px-1.5 py-0.5 font-mono text-[9.5px] text-tc-muted">
                              Optional
                            </span>
                            {rec.cliInstalled && rec.cliTool && (
                              <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-700 dark:text-emerald-300">
                                CLI: {rec.cliTool}
                              </span>
                            )}
                          </div>

                          <div className="text-[11px] text-tc-text-2/90 leading-snug">
                            {rec.freeQuotaSummary}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-tc-muted">
                            <span>
                              Key:{' '}
                              <span className="font-mono text-tc-text-2">
                                {rec.apiKeyRequired ? 'Required' : 'Not Required'}
                              </span>
                            </span>
                            <span>
                              Ownership:{' '}
                              <span className="font-mono text-tc-text-2">
                                {OWNERSHIP_LABEL[rec.credentialOwnership]}
                              </span>
                            </span>
                            <span>
                              Usage:{' '}
                              <span className={`font-mono ${usageBadge.cls}`}>
                                {usageBadge.label}
                              </span>
                            </span>
                            {hasVaultMeta && (
                              <span className="font-mono text-emerald-700 dark:text-emerald-300">
                                Vault: {vaultMeta[rec.provider].maskedPreview}
                              </span>
                            )}
                            {hasSessionKey && !hasVaultMeta && (
                              <span className="font-mono text-amber-700 dark:text-amber-300">
                                Tab-memory key active (not stored)
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          {rec.requiresCreditCard && (
                            <button
                              type="button"
                              onClick={() =>
                                setOptedInCardProviders((prev) => ({
                                  ...prev,
                                  [rec.provider]: !prev[rec.provider],
                                }))
                              }
                              className={`flex items-center gap-1 rounded border px-2 py-1 text-[10.5px] ${
                                optedInCardProviders[rec.provider]
                                  ? 'border-rose-500/50 bg-rose-500/15 text-rose-800 dark:text-rose-200'
                                  : 'border-tc-border bg-tc-surface text-tc-text-2 hover:border-rose-500/40'
                              }`}
                            >
                              <ShieldAlert className="h-3 w-3" />
                              <span>{optedInCardProviders[rec.provider] ? 'Disable' : 'Enable (Card)'}</span>
                            </button>
                          )}

                          {rec.supportsPersonalKeyInput && (
                            <button
                              type="button"
                              data-testid={`configure-btn-${rec.provider}`}
                              onClick={() => openConfigureSingle(rec)}
                              className={`flex items-center gap-1 rounded border px-2.5 py-1 text-[10.5px] ${
                                isEditing
                                  ? 'border-sky-500/60 bg-sky-500/15 text-sky-800 dark:text-sky-100'
                                  : 'border-tc-border bg-tc-surface text-tc-text-2 hover:border-sky-500/50'
                              }`}
                            >
                              <KeyRound className="h-3 w-3 text-sky-700 dark:text-sky-400" />
                              <span>{isEditing ? 'Close' : hasPersonalKey ? 'Update Key' : 'Configure'}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => void runLiveTest(rec)}
                            disabled={isTesting}
                            className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[10.5px] text-tc-text-2 hover:border-sky-500/50 disabled:opacity-50"
                          >
                            {isTesting ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : rec.connectionStatus === 'verified' ? (
                              <CheckCircle2 className="h-3 w-3 text-emerald-700 dark:text-emerald-400" />
                            ) : rec.connectionStatus === 'failed' ? (
                              <XCircle className="h-3 w-3 text-red-700 dark:text-red-400" />
                            ) : (
                              <ShieldCheck className="h-3 w-3 text-sky-700 dark:text-sky-400" />
                            )}
                            <span>Test Connection</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setExpandedId(isExpanded ? null : rec.id)}
                            className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] text-tc-muted hover:text-tc-text-2"
                          >
                            <span>Details</span>
                            {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                          </button>
                        </div>
                      </div>

                      {/* Single-Integration Configure & Apply Form */}
                      {isEditing && rec.supportsPersonalKeyInput && (
                        <div
                          data-testid={`single-config-form-${rec.provider}`}
                          className="rounded-lg border border-sky-500/25 bg-tc-surface p-3 space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="font-medium text-sky-800 dark:text-sky-200">
                              Configure <strong>{rec.name}</strong> only (all other integrations stay untouched)
                            </span>
                            <span className="font-mono text-[10px] text-tc-muted">
                              {userSignedIn ? 'Saves encrypted to your Key Vault' : 'Tab memory only (sign in to save encrypted)'}
                            </span>
                          </div>
                          {rec.requiresCreditCard && (
                            <div className="rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[10.5px] text-rose-800 dark:text-rose-200">
                              Warning: {rec.name} requires a credit card on file with the provider. Free alternatives with no credit card are Tavily and Firecrawl.
                            </div>
                          )}
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <input
                              type="password"
                              autoComplete="off"
                              spellCheck={false}
                              data-testid={`key-input-${rec.provider}`}
                              value={draftKey}
                              onChange={(e) => setDraftKey(e.target.value)}
                              placeholder={`Optional personal ${rec.requiredCredentialNames[0] || 'API key'}`}
                              className="min-w-0 flex-1 rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text placeholder:text-tc-subtle focus:border-sky-500/60 focus:outline-none"
                            />
                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                data-testid={`apply-btn-${rec.provider}`}
                                onClick={() => void handleApplySingle(rec)}
                                disabled={isSaving || !draftKey.trim()}
                                className="flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-45"
                              >
                                {isSaving && <Loader2 className="h-3 w-3 animate-spin" />}
                                <span>Apply</span>
                              </button>
                              {hasPersonalKey && (
                                <button
                                  type="button"
                                  data-testid={`remove-btn-${rec.provider}`}
                                  onClick={() => void handleRemoveSingle(rec)}
                                  disabled={isSaving}
                                  className="flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-800 dark:text-red-200 hover:bg-red-500/20 disabled:opacity-45"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>Remove</span>
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      )}

                      {rec.lastError && !isExpanded && (
                        <div className="text-[10.5px] text-red-700 dark:text-red-300">{rec.lastError}</div>
                      )}

                      {isExpanded && (
                        <div className="rounded border border-tc-border bg-tc-surface p-2.5 text-[10.5px] text-tc-text-2 space-y-1.5">
                          {rec.note && <p className="text-tc-text-2">{rec.note}</p>}
                          {rec.requiredCredentialNames.length > 0 && (
                            <p className="text-tc-muted">
                              Credential Name: <span className="font-mono text-tc-text-2">{rec.requiredCredentialNames.join(', ')}</span>
                            </p>
                          )}
                          <p className="text-tc-muted">
                            Server Shared Key:{' '}
                            <span className="font-mono text-tc-text-2">
                              {rec.serverSharedConfigured ? 'Present (admin-managed)' : 'Not set'}
                            </span>
                          </p>
                          <p className="text-tc-muted">
                            Personal Account Key:{' '}
                            <span className="font-mono text-tc-text-2">
                              {hasVaultMeta
                                ? `Saved encrypted (${vaultMeta[rec.provider].maskedPreview})`
                                : hasSessionKey
                                ? 'Tab memory only (cleared on reload)'
                                : 'Not set'}
                            </span>
                          </p>
                          <p className="text-tc-muted">
                            Capabilities: <span className="font-mono text-tc-text-2">{rec.capabilities.join(', ')}</span>
                          </p>
                          {rec.docsUrl && (
                            <p>
                              <a
                                href={rec.docsUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-sky-700 dark:text-sky-400 hover:underline break-all"
                              >
                                {rec.docsUrl}
                              </a>
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
