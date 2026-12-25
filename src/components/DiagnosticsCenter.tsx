import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Cpu,
  Database,
  Download,
  FileJson,
  RefreshCw,
  ShieldCheck,
  Workflow,
} from 'lucide-react';
import type { BridgeConfig, ProviderConfig, ProviderStatus } from '../shared/types';
import type { CloudSyncPanelProps } from './CloudSyncPanel';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import {
  getUnifiedRuntimeSnapshot,
  recoverInterruptedJobsInRuntime,
  setSystemHealthSnapshotInRuntime,
  subscribeUnifiedRuntime,
  UnifiedRuntimeSnapshot,
} from '../lib/extensions/unifiedRuntime';
import {
  buildDiagnosticsReport,
  ComponentHealthState,
  createInitialProviderHealth,
  evaluateSystemHealth,
  getObservabilitySpans,
  ObservabilitySpan,
  runDataIntegrityCheck,
  subscribeObservability,
  summarizeQueue,
} from '../lib/reliability';
import { loadOfflineQueue } from '../lib/sync';
import { getGlobalGeminiPool } from '../lib/geminiPoolStore';
import { sanitizeFilename } from '../lib/security';

type DiagnosticsTab = 'overview' | 'providers' | 'execution' | 'storage' | 'security' | 'reports';

export interface DiagnosticsCenterProps {
  providers: ProviderConfig[];
  statuses: Record<string, ProviderStatus>;
  bridge: BridgeConfig;
  userEmail?: string | null;
  cloudSyncProps?: CloudSyncPanelProps;
  onToast?: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

function stateBadgeClass(state: ComponentHealthState): string {
  switch (state) {
    case 'healthy':
      return 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
    case 'degraded':
      return 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200';
    case 'unavailable':
    case 'permission_denied':
      return 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300';
    case 'auth_required':
      return 'border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300';
    case 'unconfigured':
      return 'border-tc-border bg-tc-inset text-tc-muted';
    default:
      return 'border-tc-border bg-tc-inset text-tc-muted';
  }
}

export const DiagnosticsCenter: React.FC<DiagnosticsCenterProps> = ({
  providers,
  statuses,
  bridge,
  userEmail,
  cloudSyncProps,
  onToast,
}) => {
  const [tab, setTab] = useState<DiagnosticsTab>('overview');
  const [snap, setSnap] = useState<UnifiedRuntimeSnapshot>(() => getUnifiedRuntimeSnapshot());
  const [spans, setSpans] = useState<readonly ObservabilitySpan[]>(() => getObservabilitySpans());
  const [checkedTick, setCheckedTick] = useState<number>(() => Date.now());
  const [copiedReport, setCopiedReport] = useState(false);

  useEffect(() => {
    setSnap(getUnifiedRuntimeSnapshot());
    const unsubRt = subscribeUnifiedRuntime(setSnap);
    const unsubObs = subscribeObservability(() => setSpans(getObservabilitySpans()));
    return () => {
      unsubRt();
      unsubObs();
    };
  }, []);

  const offlineQueueCount = useMemo(() => {
    void checkedTick;
    return loadOfflineQueue().length;
  }, [checkedTick]);

  const providerHealthList = useMemo(() => {
    return providers.map((p) => {
      const runtimeRecord = snap.providerHealth[p.id];
      const st = statuses[p.id];
      const configured = Boolean(st?.configured);
      if (runtimeRecord) {
        return {
          ...runtimeRecord,
          configured,
          model: runtimeRecord.model || p.defaultModel,
        };
      }
      const base = createInitialProviderHealth(p.id, configured);
      return {
        ...base,
        model: p.defaultModel,
        authState: configured
          ? st?.healthy === false
            ? ('auth_required' as const)
            : ('unknown' as const)
          : ('unconfigured' as const),
        connectivity: configured
          ? st?.healthy === false
            ? ('unavailable' as const)
            : ('connected' as const)
          : ('unknown' as const),
        lastError: st?.error,
        lastCheckedAt: st?.checkedAt || 0,
      };
    });
  }, [providers, statuses, snap.providerHealth]);

  const health = useMemo(() => {
    const authSignedIn = Boolean(userEmail || cloudSyncProps?.userEmail);
    const providersConfiguredCount = providerHealthList.filter((p) => p.configured).length;
    const providersConnectedCount = providerHealthList.filter((p) => p.connectivity === 'connected').length;
    const providersDegradedCount = providerHealthList.filter((p) => p.connectivity === 'degraded').length;
    const providersAuthFailedCount = providerHealthList.filter((p) => p.authState === 'auth_required').length;
    const mcpTrustedConnectedCount = snap.mcpServers.filter((m) => m.trusted && m.status === 'connected').length;
    const mcpErrorCount = snap.mcpServers.filter((m) => m.status === 'error').length;
    const pluginsActiveCount = snap.plugins.filter((p) => p.enabled && p.trusted && p.lifecycleStatus === 'active').length;
    const pluginsBlockedCount = snap.plugins.filter(
      (p) => p.lifecycleStatus === 'error' || p.lifecycleStatus === 'incompatible' || !p.trusted
    ).length;

    return evaluateSystemHealth({
      now: checkedTick,
      appOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
      authSignedIn,
      cloudDbConfigured: true,
      cloudDbReachable: cloudSyncProps?.lastSyncedAt ? true : undefined,
      cloudDbCheckedAt: cloudSyncProps?.lastSyncedAt ?? undefined,
      cloudSyncPendingWrites: offlineQueueCount,
      cloudSyncConflictCount: cloudSyncProps?.conflicts?.length ?? 0,
      cloudSyncLastSyncedAt: cloudSyncProps?.lastSyncedAt ?? undefined,
      cloudSyncError: cloudSyncProps?.syncError ?? undefined,
      vaultConfigured: cloudSyncProps?.vaultStatus?.persistentMasterKey,
      vaultCheckedAt: cloudSyncProps?.vaultStatus ? checkedTick : undefined,
      vaultLiveVerified: Boolean(cloudSyncProps?.vaultStatus?.ok && authSignedIn),
      providersConfiguredCount,
      providersConnectedCount,
      providersDegradedCount,
      providersAuthFailedCount,
      bridgeConnected: bridge.connected,
      bridgeLastHeartbeatAt: bridge.connected ? checkedTick : undefined,
      localToolsDiscoveredCount: snap.localTools.length,
      localToolsAvailableCount: snap.localTools.filter((t) => t.status === 'installed_verified').length,
      mcpTotalCount: snap.mcpServers.length,
      mcpTrustedConnectedCount,
      mcpErrorCount,
      pluginsInstalledCount: snap.plugins.length,
      pluginsActiveCount,
      pluginsBlockedCount,
      executionEngineReady: true,
      activeJobsCount: snap.executionQueue.filter((j) => j.status === 'running' || j.status === 'pending').length,
      recoveryRequiredJobsCount: snap.executionQueue.filter((j) => j.status === 'recovery_required').length,
      pipelineRunsCount: snap.pipelineRuns.length,
      pipelineFailedCount: snap.pipelineRuns.filter((r) => r.status === 'failed').length,
      memoryEntryCount: snap.memoryEntries.filter((m) => !m.deletedAt).length,
      memoryStorageOk: true,
      projectsCount: snap.universalProjects.filter((p) => !p.deletedAt).length,
      projectStorageOk: true,
      operatorPlansCount: snap.operatorPlans.length,
      operatorActiveCount: snap.operatorPlans.filter((p) => p.status === 'running').length,
      operatorPendingApprovals: snap.operatorPlans.reduce(
        (acc, p) => acc + p.approvalRequests.filter((a) => a.status === 'pending').length,
        0
      ),
    });
  }, [checkedTick, userEmail, cloudSyncProps, offlineQueueCount, providerHealthList, snap, bridge]);

  const integrity = useMemo(() => {
    void checkedTick;
    return runDataIntegrityCheck({
      memory: snap.memoryEntries,
      projects: snap.universalProjects,
      domain_packs: snap.customDomainPacks,
      extensions: snap.plugins,
      pipeline_runs: snap.pipelineRuns,
      operator_plans: snap.operatorPlans,
      execution_history: snap.executionQueue,
    });
  }, [checkedTick, snap]);

  const queueSummary = useMemo(() => summarizeQueue(snap.executionQueue), [snap.executionQueue]);

  const security = useMemo(() => {
    const trustedMcpCount = snap.mcpServers.filter((m) => m.trusted).length;
    const untrustedMcpBlocked = snap.mcpServers.length - trustedMcpCount;
    const trustedPluginCount = snap.plugins.filter((p) => p.trusted).length;
    const untrustedPluginBlocked = snap.plugins.length - trustedPluginCount;
    const warnings: string[] = [];
    if (!(userEmail || cloudSyncProps?.userEmail)) {
      warnings.push('Running in local-only mode; sign in for cloud sync and vault access.');
    }
    if (!cloudSyncProps?.vaultStatus?.persistentMasterKey) {
      warnings.push('Vault master key status unconfirmed in this browser session.');
    }
    if (untrustedMcpBlocked > 0) {
      warnings.push(`${untrustedMcpBlocked} untrusted MCP server(s) remain blocked by policy.`);
    }
    if (untrustedPluginBlocked > 0) {
      warnings.push(`${untrustedPluginBlocked} untrusted plugin(s) remain blocked by policy.`);
    }
    return {
      authSignedIn: Boolean(userEmail || cloudSyncProps?.userEmail),
      vaultConfigured: Boolean(cloudSyncProps?.vaultStatus?.persistentMasterKey),
      trustedMcpCount,
      untrustedMcpBlocked,
      trustedPluginCount,
      untrustedPluginBlocked,
      secretRedactionActive: true,
      permissionEngineEnforced: true as const,
      recoveryBypassAllowed: false as const,
      warnings,
    };
  }, [snap.mcpServers, snap.plugins, userEmail, cloudSyncProps]);

  const syncStatus = useMemo(
    () => ({
      online: typeof navigator === 'undefined' ? true : navigator.onLine,
      pendingOfflineWrites: offlineQueueCount,
      conflictCount: cloudSyncProps?.conflicts?.length ?? 0,
      dedupedEvents: 0,
      consecutiveFailures: cloudSyncProps?.syncError ? 1 : 0,
      lastSyncedAt: cloudSyncProps?.lastSyncedAt ?? undefined,
      lastError: cloudSyncProps?.syncError ?? undefined,
    }),
    [offlineQueueCount, cloudSyncProps]
  );

  const report = useMemo(() => {
    const poolKeys = getGlobalGeminiPool().keys.map((k) => k.apiKey);
    return buildDiagnosticsReport({
      health,
      providers: providerHealthList,
      queue: snap.executionQueue,
      recentTraces: spans,
      storageIntegrity: integrity,
      syncStatus,
      security,
      verificationRegistry: snap.verificationRegistry,
      extraSecrets: poolKeys,
    });
  }, [health, providerHealthList, snap.executionQueue, snap.verificationRegistry, spans, integrity, syncStatus, security]);

  const handleRefresh = () => {
    const now = Date.now();
    setCheckedTick(now);
    setSystemHealthSnapshotInRuntime(health);
    onToast?.('Refreshed system health & diagnostics snapshot.', 'info');
  };

  const handleRecoverStale = () => {
    const ids = recoverInterruptedJobsInRuntime(true, cloudSyncProps?.userUid ?? undefined, {
      forceAllRunning: false,
    });
    setCheckedTick(Date.now());
    onToast?.(
      ids.length > 0
        ? `Moved ${ids.length} stale job(s) to recovery_required.`
        : 'No stale running leases found.',
      ids.length > 0 ? 'info' : 'success'
    );
  };

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 1800);
      onToast?.('Copied sanitized diagnostics report (all secrets scrubbed).', 'success');
    } catch {
      onToast?.('Could not access clipboard.', 'error');
    }
  };

  const handleDownloadReport = () => {
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = sanitizeFilename(`tricode-diagnostics-${new Date().toISOString().slice(0, 10)}.json`);
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onToast?.('Exported sanitized diagnostics JSON report.', 'success');
  };

  const tabs: Array<{ id: DiagnosticsTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'System Overview', icon: <Activity className="h-3.5 w-3.5" /> },
    { id: 'providers', label: 'Providers', icon: <Cpu className="h-3.5 w-3.5" /> },
    { id: 'execution', label: 'Execution', icon: <Workflow className="h-3.5 w-3.5" /> },
    { id: 'storage', label: 'Storage', icon: <Database className="h-3.5 w-3.5" /> },
    { id: 'security', label: 'Security', icon: <ShieldCheck className="h-3.5 w-3.5" /> },
    { id: 'reports', label: 'Reports', icon: <FileJson className="h-3.5 w-3.5" /> },
  ];

  return (
    <section
      id="diagnostics-center"
      className="rounded-xl border border-tc-border bg-tc-panel p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
          <h2 className="text-sm font-semibold text-tc-text">Diagnostics Center</h2>
          <span
            className={`rounded border px-2 py-0.5 font-mono text-[10px] uppercase ${stateBadgeClass(
              health.overall
            )}`}
          >
            {health.overall}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRecoverStale}
            className="inline-flex items-center gap-1 rounded-md border border-tc-border-strong bg-tc-surface px-2.5 py-1 text-[11px] font-medium text-tc-text-2 hover:border-amber-500/40"
          >
            Check Stale Jobs
          </button>
          <button
            type="button"
            onClick={handleRefresh}
            className="inline-flex items-center gap-1.5 rounded-md border border-tc-border-strong bg-tc-surface px-2.5 py-1 text-[11px] font-medium text-tc-text-2 hover:border-emerald-500/40"
          >
            <RefreshCw className="h-3 w-3" />
            <span>Refresh Health</span>
          </button>
        </div>
      </div>

      <p className="text-[11px] text-tc-muted">
        {health.summary} Real-world Windows, cloud vault round-trip, and multi-device checks remain tracked in the Final Verification Registry ({report.verificationSummary.pending} pending, {report.verificationSummary.reportedPassed} reported passed).
      </p>

      <div role="tablist" aria-label="Diagnostics sections" className="flex flex-wrap gap-1 border-b border-tc-border pb-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition ${
              tab === t.id
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                : 'border-transparent bg-transparent text-tc-muted hover:bg-tc-inset hover:text-tc-text-2'
            }`}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {health.components.map((comp) => (
            <div
              key={comp.id}
              className="rounded-lg border border-tc-border bg-tc-canvas p-3 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-tc-text">{comp.label}</span>
                <span
                  className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9.5px] uppercase ${stateBadgeClass(
                    comp.state
                  )}`}
                >
                  {comp.state.replace(/_/g, ' ')}
                </span>
              </div>
              <p className="text-[11px] leading-relaxed text-tc-muted">{comp.detail}</p>
              <div className="flex items-center gap-2 font-mono text-[9.5px] text-tc-subtle">
                <span>{comp.liveVerified ? 'live signal' : comp.cachedOnly ? 'cached/unprobed' : 'policy state'}</span>
                {comp.stale && <span className="text-amber-700 dark:text-amber-300">· stale</span>}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'providers' && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {providerHealthList.map((p) => (
            <div
              key={p.providerId}
              className="rounded-lg border border-tc-border bg-tc-canvas p-3 space-y-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-tc-text">{p.providerId}</span>
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] uppercase ${stateBadgeClass(
                    p.connectivity === 'connected'
                      ? 'healthy'
                      : p.connectivity === 'degraded'
                      ? 'degraded'
                      : p.authState === 'auth_required'
                      ? 'auth_required'
                      : p.configured
                      ? 'unavailable'
                      : 'unconfigured'
                  )}`}
                >
                  {p.configured ? p.connectivity : 'unconfigured'}
                </span>
              </div>
              <div className="text-[11px] text-tc-muted">
                Model: <span className="font-mono text-tc-text-2">{p.model || 'not set'}</span> · Auth:{' '}
                <span className="text-tc-text-2">{p.authState.replace(/_/g, ' ')}</span>
              </div>
              <div className="text-[10.5px] text-tc-subtle">
                Execution verified:{' '}
                {p.lastExecutionSucceeded === true
                  ? 'yes'
                  : p.lastExecutionSucceeded === false
                  ? 'failed'
                  : 'not yet run'}
                {p.consecutiveFailures > 0 ? ` · ${p.consecutiveFailures} failure(s)` : ''}
              </div>
              {p.lastError && <div className="text-[10.5px] text-amber-700 dark:text-amber-300 break-words">{p.lastError}</div>}
            </div>
          ))}
        </div>
      )}

      {tab === 'execution' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(['pending', 'running', 'recovery_required', 'failed', 'blocked', 'paused', 'completed', 'cancelled'] as const).map(
              (status) => (
                <div
                  key={status}
                  className="rounded-lg border border-tc-border bg-tc-canvas px-3 py-2"
                >
                  <div className="font-mono text-[10px] uppercase text-tc-subtle">{status.replace(/_/g, ' ')}</div>
                  <div className="text-base font-semibold tabular-nums text-tc-text">{queueSummary[status]}</div>
                </div>
              )
            )}
          </div>

          <div className="rounded-lg border border-tc-border bg-tc-canvas p-3 space-y-2">
            <div className="flex items-center justify-between text-xs font-medium text-tc-text-2">
              <span>Recent Correlation Traces</span>
              <span className="font-mono text-[10px] text-tc-subtle">{spans.length} span(s)</span>
            </div>
            {spans.length === 0 ? (
              <p className="text-[11px] text-tc-subtle">No traced execution spans recorded yet.</p>
            ) : (
              <div className="max-h-48 overflow-y-auto divide-y divide-tc-border font-mono text-[10.5px]">
                {[...spans]
                  .reverse()
                  .slice(0, 20)
                  .map((s) => (
                    <div key={s.operationId} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                      <span className="text-tc-text-2">
                        {s.component}:{s.stage}
                      </span>
                      <span className="text-tc-subtle">{s.correlationId}</span>
                      <span className="text-emerald-700 dark:text-emerald-300">{s.status}</span>
                    </div>
                  ))}
              </div>
            )}
          </div>

          <DiagnosticsPanel onToast={onToast} />
        </div>
      )}

      {tab === 'storage' && (
        <div className="space-y-3">
          <div className="grid gap-2.5 sm:grid-cols-3">
            <div className="rounded-lg border border-tc-border bg-tc-canvas p-3">
              <div className="text-[10.5px] uppercase text-tc-subtle">Data Integrity</div>
              <div className={`mt-1 text-sm font-semibold ${integrity.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}>
                {integrity.ok ? 'Healthy' : 'Issues Detected'}
              </div>
              <div className="mt-0.5 text-[10.5px] text-tc-muted">{integrity.issues.length} issue(s) found</div>
            </div>
            <div className="rounded-lg border border-tc-border bg-tc-canvas p-3">
              <div className="text-[10.5px] uppercase text-tc-subtle">Offline Sync Queue</div>
              <div className="mt-1 text-sm font-semibold tabular-nums text-tc-text">{offlineQueueCount} queued</div>
              <div className="mt-0.5 text-[10.5px] text-tc-muted">
                {syncStatus.conflictCount} conflict(s) pending
              </div>
            </div>
            <div className="rounded-lg border border-tc-border bg-tc-canvas p-3">
              <div className="text-[10.5px] uppercase text-tc-subtle">Local Records Indexed</div>
              <div className="mt-1 text-sm font-semibold tabular-nums text-tc-text">
                {Object.values(integrity.counts).reduce((a, b) => a + (b ?? 0), 0)} total
              </div>
              <div className="mt-0.5 text-[10.5px] text-tc-muted">Media assets remain local</div>
            </div>
          </div>

          {integrity.issues.length > 0 && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-1 text-[11px] text-amber-800 dark:text-amber-200">
              {integrity.issues.map((iss) => (
                <div key={iss.id}>
                  • [{iss.entity}] {iss.detail}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'security' && (
        <div className="space-y-3">
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 text-[11px]">
            <div className="rounded-lg border border-tc-border bg-tc-canvas p-3">
              <div className="text-tc-subtle">Authentication</div>
              <div className="mt-1 font-semibold text-tc-text">
                {security.authSignedIn ? 'Signed In' : 'Local-only (Not signed in)'}
              </div>
            </div>
            <div className="rounded-lg border border-tc-border bg-tc-canvas p-3">
              <div className="text-tc-subtle">Key Vault</div>
              <div className="mt-1 font-semibold text-tc-text">
                {security.vaultConfigured ? 'Persistent Master Key Configured' : 'Status Unconfirmed'}
              </div>
            </div>
            <div className="rounded-lg border border-tc-border bg-tc-canvas p-3">
              <div className="text-tc-subtle">Secret Redaction</div>
              <div className="mt-1 font-semibold text-emerald-700 dark:text-emerald-300">Active (keys, JWT, PEM, bridge tokens)</div>
            </div>
            <div className="rounded-lg border border-tc-border bg-tc-canvas p-3">
              <div className="text-tc-subtle">MCP Trust Policy</div>
              <div className="mt-1 font-semibold text-tc-text">
                {security.trustedMcpCount} trusted · {security.untrustedMcpBlocked} blocked
              </div>
            </div>
            <div className="rounded-lg border border-tc-border bg-tc-canvas p-3">
              <div className="text-tc-subtle">Plugin Trust Policy</div>
              <div className="mt-1 font-semibold text-tc-text">
                {security.trustedPluginCount} trusted · {security.untrustedPluginBlocked} blocked
              </div>
            </div>
            <div className="rounded-lg border border-tc-border bg-tc-canvas p-3">
              <div className="text-tc-subtle">Recovery Permission Guard</div>
              <div className="mt-1 font-semibold text-emerald-700 dark:text-emerald-300">Enforced (no bypass allowed)</div>
            </div>
          </div>

          {security.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-1 text-[11px] text-amber-800 dark:text-amber-200">
              {security.warnings.map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'reports' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyReport}
              className="inline-flex items-center gap-1.5 rounded-md border border-tc-border-strong bg-tc-surface px-3 py-1.5 text-[11px] font-medium text-tc-text-2 hover:border-emerald-500/40"
            >
              {copiedReport ? <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copiedReport ? 'Copied JSON' : 'Copy Sanitized Report'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadReport}
              className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/15"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export JSON Report</span>
            </button>
          </div>
          <p className="text-[11px] text-tc-muted">
            Includes System Health, Provider Reliability, Queue Summary, Recent Correlation Traces, Integrity Check, Sync Status, Security Posture, and Final Verification Registry summary. Zero credentials or master keys are exported.
          </p>
          <pre className="max-h-72 overflow-auto rounded-lg border border-tc-border bg-tc-canvas p-3 font-mono text-[10.5px] leading-relaxed text-tc-text-2">
            {JSON.stringify(report, null, 2)}
          </pre>
        </div>
      )}
    </section>
  );
};
