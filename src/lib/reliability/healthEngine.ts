/**
 * Phase 15 — Unified System Health Engine.
 *
 * Strictly honest health classification:
 * - Never displays 'healthy' merely because a component exists.
 * - Distinguishes live connectivity probes from cached/stale states.
 */

import type {
  ComponentHealthReport,
  ComponentHealthState,
  SystemComponentId,
  SystemHealthSnapshot,
} from './types.js';

export const DEFAULT_STALE_PROBE_MS = 5 * 60_000;

export interface SystemHealthInputs {
  now?: number;
  staleAfterMs?: number;
  appOnline?: boolean;
  authSignedIn: boolean;
  authExpired?: boolean;
  cloudDbConfigured: boolean;
  cloudDbReachable?: boolean;
  cloudDbCheckedAt?: number;
  cloudSyncPendingWrites?: number;
  cloudSyncConflictCount?: number;
  cloudSyncLastSyncedAt?: number;
  cloudSyncError?: string;
  vaultConfigured?: boolean;
  vaultCheckedAt?: number;
  vaultLiveVerified?: boolean;
  providersConfiguredCount: number;
  providersConnectedCount: number;
  providersDegradedCount?: number;
  providersAuthFailedCount?: number;
  providersLastCheckedAt?: number;
  bridgeConnected: boolean;
  bridgeLastHeartbeatAt?: number;
  bridgeError?: string;
  localToolsDiscoveredCount: number;
  localToolsAvailableCount: number;
  mcpTotalCount: number;
  mcpTrustedConnectedCount: number;
  mcpErrorCount?: number;
  pluginsInstalledCount: number;
  pluginsActiveCount: number;
  pluginsBlockedCount?: number;
  executionEngineReady: boolean;
  activeJobsCount?: number;
  recoveryRequiredJobsCount?: number;
  pipelineRunsCount: number;
  pipelineFailedCount?: number;
  memoryEntryCount: number;
  memoryStorageOk: boolean;
  projectsCount: number;
  projectStorageOk: boolean;
  operatorPlansCount: number;
  operatorActiveCount: number;
  operatorPendingApprovals: number;
}

function makeReport(
  id: SystemComponentId,
  label: string,
  state: ComponentHealthState,
  detail: string,
  now: number,
  opts?: {
    liveVerified?: boolean;
    cachedOnly?: boolean;
    stale?: boolean;
    checkedAt?: number;
    latencyMs?: number;
    warnings?: string[];
  }
): ComponentHealthReport {
  return {
    id,
    label,
    state,
    detail,
    liveVerified: Boolean(opts?.liveVerified),
    cachedOnly: Boolean(opts?.cachedOnly),
    stale: Boolean(opts?.stale),
    checkedAt: opts?.checkedAt ?? now,
    latencyMs: opts?.latencyMs,
    warnings: opts?.warnings ?? [],
  };
}

function isStale(ts: number | undefined, now: number, maxAgeMs: number): boolean {
  if (!ts) return false;
  return now - ts > maxAgeMs;
}

export function evaluateSystemHealth(input: SystemHealthInputs): SystemHealthSnapshot {
  const now = input.now ?? Date.now();
  const staleMs = input.staleAfterMs ?? DEFAULT_STALE_PROBE_MS;
  const online = input.appOnline !== false;

  const components: ComponentHealthReport[] = [];

  // 1. Application
  components.push(
    makeReport(
      'application',
      'Application Runtime',
      online ? 'healthy' : 'degraded',
      online
        ? 'Frontend runtime active and network online.'
        : 'Browser reports offline; cloud & remote provider calls unavailable.',
      now,
      { liveVerified: true }
    )
  );

  // 2. Authentication
  components.push(
    makeReport(
      'authentication',
      'Authentication',
      input.authExpired
        ? 'auth_required'
        : input.authSignedIn
        ? 'healthy'
        : 'auth_required',
      input.authExpired
        ? 'Session token expired; sign in again to resume cloud sync and vault access.'
        : input.authSignedIn
        ? 'Authenticated session active.'
        : 'Running in local-only mode (not signed in).',
      now,
      { liveVerified: input.authSignedIn && !input.authExpired }
    )
  );

  // 3. Cloud Database (Firestore)
  if (!input.cloudDbConfigured) {
    components.push(
      makeReport('cloud_database', 'Cloud Database', 'unconfigured', 'Cloud database config missing.', now)
    );
  } else if (!input.authSignedIn) {
    components.push(
      makeReport('cloud_database', 'Cloud Database', 'auth_required', 'Sign in required for Firestore access.', now)
    );
  } else if (input.cloudDbReachable === undefined) {
    components.push(
      makeReport('cloud_database', 'Cloud Database', 'unknown', 'No live Firestore probe completed yet.', now, {
        cachedOnly: true,
      })
    );
  } else {
    const stale = isStale(input.cloudDbCheckedAt, now, staleMs);
    components.push(
      makeReport(
        'cloud_database',
        'Cloud Database',
        !input.cloudDbReachable ? 'unavailable' : stale ? 'degraded' : 'healthy',
        !input.cloudDbReachable
          ? 'Firestore unreachable.'
          : stale
          ? 'Last Firestore check is stale; re-probe recommended.'
          : 'Firestore reachable and verified.',
        now,
        {
          liveVerified: !stale && input.cloudDbReachable,
          cachedOnly: stale,
          stale,
          checkedAt: input.cloudDbCheckedAt ?? now,
        }
      )
    );
  }

  // 4. Cloud Sync
  const pendingWrites = input.cloudSyncPendingWrites ?? 0;
  const conflicts = input.cloudSyncConflictCount ?? 0;
  if (!input.authSignedIn) {
    components.push(
      makeReport('cloud_sync', 'Cloud Sync', 'auth_required', 'Account sign-in required for multi-device sync.', now)
    );
  } else if (input.cloudSyncError) {
    components.push(
      makeReport('cloud_sync', 'Cloud Sync', 'degraded', `Sync error: ${input.cloudSyncError}`, now, {
        warnings: pendingWrites > 0 ? [`${pendingWrites} offline write(s) queued.`] : [],
      })
    );
  } else if (conflicts > 0 || pendingWrites > 0 || !online) {
    components.push(
      makeReport(
        'cloud_sync',
        'Cloud Sync',
        'degraded',
        `${pendingWrites} queued write(s), ${conflicts} conflict(s) pending review.`,
        now,
        { liveVerified: online && Boolean(input.cloudSyncLastSyncedAt) }
      )
    );
  } else if (!input.cloudSyncLastSyncedAt) {
    components.push(
      makeReport('cloud_sync', 'Cloud Sync', 'unknown', 'Signed in, awaiting first completed sync.', now, {
        cachedOnly: true,
      })
    );
  } else {
    components.push(
      makeReport('cloud_sync', 'Cloud Sync', 'healthy', 'Synchronized with zero conflicts or pending writes.', now, {
        liveVerified: true,
        checkedAt: input.cloudSyncLastSyncedAt,
      })
    );
  }

  // 5. Vault
  if (input.vaultConfigured === undefined) {
    components.push(
      makeReport('vault', 'Secure Key Vault', 'unknown', 'Vault status has not been checked from the server yet.', now, {
        cachedOnly: true,
      })
    );
  } else if (!input.vaultConfigured) {
    components.push(
      makeReport('vault', 'Secure Key Vault', 'unconfigured', 'Server vault master key is not configured.', now, {
        liveVerified: true,
      })
    );
  } else if (!input.authSignedIn) {
    components.push(
      makeReport('vault', 'Secure Key Vault', 'auth_required', 'Vault master key configured; sign in required for live round-trip.', now, {
        liveVerified: Boolean(input.vaultLiveVerified),
      })
    );
  } else {
    const stale = isStale(input.vaultCheckedAt, now, staleMs);
    components.push(
      makeReport(
        'vault',
        'Secure Key Vault',
        stale ? 'unknown' : 'healthy',
        stale
          ? 'Vault status check is stale; live verification pending.'
          : 'Server vault configured and accessible.',
        now,
        {
          liveVerified: Boolean(input.vaultLiveVerified) && !stale,
          cachedOnly: !input.vaultLiveVerified || stale,
          stale,
          checkedAt: input.vaultCheckedAt ?? now,
        }
      )
    );
  }

  // 6. Providers
  if (input.providersConfiguredCount === 0) {
    components.push(
      makeReport('providers', 'AI Providers', 'unconfigured', 'No AI providers configured yet.', now)
    );
  } else if ((input.providersAuthFailedCount ?? 0) > 0 && input.providersConnectedCount === 0) {
    components.push(
      makeReport('providers', 'AI Providers', 'auth_required', `${input.providersAuthFailedCount} provider(s) failed authentication.`, now)
    );
  } else if (input.providersConnectedCount === 0) {
    components.push(
      makeReport(
        'providers',
        'AI Providers',
        'unavailable',
        `${input.providersConfiguredCount} configured, 0 currently verified connected.`,
        now,
        { cachedOnly: !input.providersLastCheckedAt }
      )
    );
  } else {
    const stale = isStale(input.providersLastCheckedAt, now, staleMs);
    const degraded = (input.providersDegradedCount ?? 0) > 0 || (input.providersAuthFailedCount ?? 0) > 0 || stale;
    components.push(
      makeReport(
        'providers',
        'AI Providers',
        degraded ? 'degraded' : 'healthy',
        `${input.providersConnectedCount}/${input.providersConfiguredCount} configured provider(s) connected${stale ? ' (probe stale)' : ''}.`,
        now,
        {
          liveVerified: Boolean(input.providersLastCheckedAt) && !stale,
          cachedOnly: stale || !input.providersLastCheckedAt,
          stale,
          checkedAt: input.providersLastCheckedAt ?? now,
        }
      )
    );
  }

  // 7. Companion Bridge
  const bridgeStale = isStale(input.bridgeLastHeartbeatAt, now, staleMs);
  components.push(
    makeReport(
      'companion_bridge',
      'Companion Bridge',
      input.bridgeConnected ? (bridgeStale ? 'degraded' : 'healthy') : 'unavailable',
      input.bridgeConnected
        ? bridgeStale
          ? 'Bridge connected earlier, heartbeat stale.'
          : 'Windows Companion Bridge connected with active heartbeat.'
        : input.bridgeError || 'Companion Bridge disconnected (local execution unavailable).',
      now,
      {
        liveVerified: input.bridgeConnected && !bridgeStale,
        cachedOnly: input.bridgeConnected && bridgeStale,
        stale: bridgeStale,
        checkedAt: input.bridgeLastHeartbeatAt ?? now,
      }
    )
  );

  // 8. Local Tools
  components.push(
    makeReport(
      'local_tools',
      'Local Toolchain',
      !input.bridgeConnected
        ? 'unavailable'
        : input.localToolsDiscoveredCount === 0
        ? 'unknown'
        : input.localToolsAvailableCount > 0
        ? 'healthy'
        : 'degraded',
      !input.bridgeConnected
        ? 'Bridge disconnected; local tools cannot be verified.'
        : input.localToolsDiscoveredCount === 0
        ? 'Bridge connected; run discovery to probe local tools.'
        : `${input.localToolsAvailableCount}/${input.localToolsDiscoveredCount} discovered tool(s) available.`,
      now,
      { liveVerified: input.bridgeConnected && input.localToolsDiscoveredCount > 0 }
    )
  );

  // 9. MCP Servers
  components.push(
    makeReport(
      'mcp_servers',
      'MCP Servers',
      input.mcpTotalCount === 0
        ? 'unconfigured'
        : (input.mcpErrorCount ?? 0) > 0 && input.mcpTrustedConnectedCount === 0
        ? 'unavailable'
        : input.mcpTrustedConnectedCount > 0
        ? (input.mcpErrorCount ?? 0) > 0
          ? 'degraded'
          : 'healthy'
        : 'permission_denied',
      input.mcpTotalCount === 0
        ? 'No MCP servers configured.'
        : `${input.mcpTrustedConnectedCount}/${input.mcpTotalCount} server(s) trusted & connected.`,
      now,
      { liveVerified: input.mcpTrustedConnectedCount > 0 }
    )
  );

  // 10. Plugins
  components.push(
    makeReport(
      'plugins',
      'Plugins Runtime',
      input.pluginsInstalledCount === 0
        ? 'unconfigured'
        : (input.pluginsBlockedCount ?? 0) > 0
        ? 'degraded'
        : input.pluginsActiveCount > 0
        ? 'healthy'
        : 'unknown',
      input.pluginsInstalledCount === 0
        ? 'No plugins installed.'
        : `${input.pluginsActiveCount}/${input.pluginsInstalledCount} plugin(s) active${(input.pluginsBlockedCount ?? 0) > 0 ? `, ${input.pluginsBlockedCount} blocked` : ''}.`,
      now,
      { liveVerified: input.pluginsActiveCount > 0 }
    )
  );

  // 11. Execution Engine
  const recoveryCount = input.recoveryRequiredJobsCount ?? 0;
  components.push(
    makeReport(
      'execution_engine',
      'Unified Execution Engine',
      recoveryCount > 0 ? 'degraded' : input.executionEngineReady ? 'healthy' : 'unavailable',
      recoveryCount > 0
        ? `${recoveryCount} interrupted job(s) require recovery review.`
        : `Ready (${input.activeJobsCount ?? 0} active job(s)).`,
      now,
      { liveVerified: input.executionEngineReady }
    )
  );

  // 12. Pipeline Engine
  components.push(
    makeReport(
      'pipeline_engine',
      'Production Pipeline Engine',
      (input.pipelineFailedCount ?? 0) > 0
        ? 'degraded'
        : input.pipelineRunsCount === 0
        ? 'unconfigured'
        : input.bridgeConnected
        ? 'healthy'
        : 'degraded',
      input.pipelineRunsCount === 0
        ? 'No pipeline runs recorded yet.'
        : `${input.pipelineRunsCount} run(s) tracked${(input.pipelineFailedCount ?? 0) > 0 ? `, ${input.pipelineFailedCount} failed` : ''}${!input.bridgeConnected ? ' (Bridge offline)' : ''}.`,
      now,
      { liveVerified: input.pipelineRunsCount > 0 && input.bridgeConnected }
    )
  );

  // 13. Memory Persistence
  components.push(
    makeReport(
      'memory_persistence',
      'Memory & Context Engine',
      input.memoryStorageOk ? 'healthy' : 'unavailable',
      input.memoryStorageOk
        ? `Local memory store accessible (${input.memoryEntryCount} entries).`
        : 'Memory storage reported read/write failure.',
      now,
      { liveVerified: input.memoryStorageOk }
    )
  );

  // 14. Project Storage
  components.push(
    makeReport(
      'project_storage',
      'Universal Project Storage',
      input.projectStorageOk ? 'healthy' : 'unavailable',
      input.projectStorageOk
        ? `Project store accessible (${input.projectsCount} project(s)).`
        : 'Project storage reported read/write failure.',
      now,
      { liveVerified: input.projectStorageOk }
    )
  );

  // 15. Operator Execution
  components.push(
    makeReport(
      'operator_execution',
      'AI Operator & Mission Control',
      input.operatorPendingApprovals > 0
        ? 'degraded'
        : input.operatorPlansCount === 0
        ? 'unconfigured'
        : 'healthy',
      input.operatorPlansCount === 0
        ? 'No operator plans created yet.'
        : `${input.operatorPlansCount} plan(s), ${input.operatorActiveCount} active, ${input.operatorPendingApprovals} awaiting approval.`,
      now,
      { liveVerified: input.operatorPlansCount > 0 }
    )
  );

  const counts: Record<ComponentHealthState, number> = {
    healthy: 0,
    degraded: 0,
    unavailable: 0,
    unconfigured: 0,
    auth_required: 0,
    permission_denied: 0,
    unknown: 0,
  };
  for (const c of components) counts[c.state] += 1;

  const overall: ComponentHealthState =
    counts.unavailable > 0 || counts.permission_denied > 0
      ? 'degraded'
      : counts.degraded > 0
      ? 'degraded'
      : counts.healthy > 0 && counts.auth_required === 0 && counts.unknown === 0
      ? 'healthy'
      : counts.healthy > 0
      ? 'degraded'
      : 'unknown';

  return {
    overall,
    checkedAt: now,
    components,
    counts,
    summary: `${counts.healthy} healthy, ${counts.degraded} degraded, ${counts.unavailable} unavailable, ${counts.auth_required} auth required, ${counts.unconfigured} unconfigured, ${counts.unknown} unknown.`,
  };
}
