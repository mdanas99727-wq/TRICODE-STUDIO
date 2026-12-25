import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  FolderCheck,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Square,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { BridgeConfig } from '../shared/types';
import {
  bridgeCancelProcess,
  bridgeDiscoverTools,
  bridgeHeartbeat,
  bridgeListProcesses,
  createBridgeLocalTransport,
} from '../lib/bridgeClient';
import {
  getLocalToolStatusLabel,
  getToolAdapter,
  loadDeviceToolConfig,
  mergeDiscoveryIntoRegistry,
  runToolQuickTest,
  saveDeviceToolConfig,
  type LocalPermissionProfile,
  type LocalToolRecord,
  type LocalToolStatus,
} from '../lib/local';
import {
  getUnifiedRuntimeSnapshot,
  setLocalDeviceStateInRuntime,
  setLocalPermissionProfileInRuntime,
  setLocalProcessesInRuntime,
  setTrustedWorkspacesInRuntime,
  subscribeUnifiedRuntime,
  syncLocalToolsInRuntime,
  updateDeviceToolConfigInRuntime,
  upsertLocalExecutionInRuntime,
  type UnifiedRuntimeSnapshot,
} from '../lib/extensions/unifiedRuntime';
import { getOrCreateDeviceIdentity } from '../lib/sync/deviceIdentity';

type PanelTab = 'device' | 'tools' | 'processes' | 'config';

interface LocalToolsPanelProps {
  bridge: BridgeConfig;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const STATUS_TEXT_CLASS: Record<LocalToolStatus, string> = {
  installed_verified: 'text-emerald-700 dark:text-emerald-400',
  installed_unverified: 'text-amber-700 dark:text-amber-300',
  not_installed: 'text-tc-subtle',
  unavailable: 'text-tc-subtle',
  permission_denied: 'text-red-700 dark:text-red-400',
  version_incompatible: 'text-amber-700 dark:text-amber-400',
  bridge_disconnected: 'text-tc-subtle',
};

const PROFILE_OPTIONS: Array<{ id: LocalPermissionProfile; label: string; desc: string }> = [
  {
    id: 'restricted',
    label: 'Restricted',
    desc: 'Read-only version/status probes only. Blocks all mutating local execution.',
  },
  {
    id: 'confirm_prompt',
    label: 'Confirm Prompt',
    desc: 'Safe read-only checks run immediately; mutating/render/git actions require confirmation.',
  },
  {
    id: 'trusted_workspace',
    label: 'Trusted Workspace',
    desc: 'Allows scoped workspace actions only inside explicitly trusted folders. Secret/system/LTON guards stay active.',
  },
];

function formatUptime(sec: number | undefined): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec)) return '—';
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m ${sec % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export const LocalToolsPanel: React.FC<LocalToolsPanelProps> = ({ bridge, onToast }) => {
  const deviceIdentity = useMemo(() => getOrCreateDeviceIdentity(), []);
  const [tab, setTab] = useState<PanelTab>('device');
  const [snap, setSnap] = useState<UnifiedRuntimeSnapshot>(() => getUnifiedRuntimeSnapshot());
  const [checkingHeartbeat, setCheckingHeartbeat] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [testingToolId, setTestingToolId] = useState<string | null>(null);
  const [cancellingProcId, setCancellingProcId] = useState<string | null>(null);
  const [probeBlenderCaps, setProbeBlenderCaps] = useState(false);
  const [newTrustedPath, setNewTrustedPath] = useState('');
  const [overrideDrafts, setOverrideDrafts] = useState<Record<string, string>>({});

  useEffect(() => subscribeUnifiedRuntime(setSnap), []);

  // Load device-isolated toolchain config on mount
  useEffect(() => {
    const loaded = loadDeviceToolConfig(deviceIdentity.id);
    setLocalDeviceStateInRuntime({ deviceId: deviceIdentity.id });
    updateDeviceToolConfigInRuntime(loaded);
    setOverrideDrafts(loaded.overrides || {});
  }, [deviceIdentity.id]);

  // Reflect Bridge connection changes from parent Settings state
  useEffect(() => {
    setLocalDeviceStateInRuntime({
      bridgeConnected: Boolean(bridge.connected),
      os: bridge.os || snap.localDevice.os,
      cwd: bridge.cwd || snap.localDevice.cwd,
      nodeVersion: bridge.nodeVersion || snap.localDevice.nodeVersion,
      approvedRoots: bridge.approvedRoots || snap.localDevice.approvedRoots,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge.connected, bridge.os, bridge.cwd, bridge.nodeVersion]);

  const persistConfig = useCallback(
    (patch: Partial<typeof snap.deviceToolConfig>) => {
      const next = { ...getUnifiedRuntimeSnapshot().deviceToolConfig, ...patch, deviceId: deviceIdentity.id, updatedAt: Date.now() };
      updateDeviceToolConfigInRuntime(next);
      saveDeviceToolConfig(next);
    },
    [deviceIdentity.id]
  );

  const handleRefreshHeartbeat = async () => {
    setCheckingHeartbeat(true);
    try {
      const hb = await bridgeHeartbeat(bridge);
      if (hb.ok) {
        setLocalDeviceStateInRuntime({
          bridgeConnected: true,
          bridgeVersion: hb.bridgeVersion,
          deviceName: hb.deviceName,
          os: hb.os,
          arch: hb.arch,
          uptimeSec: hb.uptimeSec,
          activeProcessCount: hb.activeProcessCount || 0,
          lastHeartbeatAt: hb.timestamp || Date.now(),
          lastError: undefined,
        });
        const procRes = await bridgeListProcesses(bridge);
        if (procRes.ok) {
          setLocalProcessesInRuntime(procRes.processes);
        }
        onToast(`Bridge v${hb.bridgeVersion || '?'} heartbeat OK (${hb.deviceName || 'local'})`, 'success');
      } else {
        setLocalDeviceStateInRuntime({
          bridgeConnected: false,
          lastError: hb.error || 'Bridge heartbeat failed.',
        });
        onToast(hb.error || 'Bridge is unreachable. Start companion-bridge.mjs locally.', 'error');
      }
    } finally {
      setCheckingHeartbeat(false);
    }
  };

  const handleDiscoverTools = async (toolIds?: string[]) => {
    if (!bridge.connected && !snap.localDevice.bridgeConnected) {
      // Allow attempting discovery directly in case user started Bridge after page load
    }
    setDiscovering(true);
    try {
      const res = await bridgeDiscoverTools(bridge, {
        root: bridge.cwd || snap.deviceToolConfig.defaultCwd,
        overrides: snap.deviceToolConfig.overrides,
        probeBlenderCapabilities: probeBlenderCaps,
        toolIds,
      });
      if (!res.ok) {
        setLocalDeviceStateInRuntime({
          lastError: res.error || 'Discovery failed.',
          ...(res.error?.includes('fetch') ? { bridgeConnected: false } : {}),
        });
        onToast(res.error || 'Local tool discovery failed. Ensure Companion Bridge v3 is running.', 'error');
        return;
      }
      setLocalDeviceStateInRuntime({
        bridgeConnected: true,
        bridgeVersion: res.bridgeVersion,
        deviceName: res.deviceName,
        os: res.os,
        arch: res.arch,
        lastDiscoveryAt: res.checkedAt || Date.now(),
        lastError: undefined,
      });
      const merged = mergeDiscoveryIntoRegistry(res.tools, undefined, res.checkedAt || Date.now());
      syncLocalToolsInRuntime(merged, res.pythonVenvs || [], res.checkedAt || Date.now());
      const verifiedCount = merged.filter((t) => t.status === 'installed_verified').length;
      onToast(`Discovered ${verifiedCount}/${merged.length} verified local tools on ${res.deviceName || 'device'}.`, 'success');
    } finally {
      setDiscovering(false);
    }
  };

  const handleQuickTest = async (tool: LocalToolRecord) => {
    setTestingToolId(tool.id);
    try {
      const latest = getUnifiedRuntimeSnapshot();
      const transport = createBridgeLocalTransport(bridge);
      const outcome = await runToolQuickTest({
        toolId: tool.id,
        origin: 'auto-cli',
        context: {
          bridgeConnected: latest.localDevice.bridgeConnected || bridge.connected,
          tools: latest.localTools,
          approvedRoots: latest.localDevice.approvedRoots.length ? latest.localDevice.approvedRoots : bridge.approvedRoots || [],
          trustedWorkspaces: latest.deviceToolConfig.trustedWorkspaces,
          permissionProfile: latest.deviceToolConfig.permissionProfile,
          permissionMode: latest.permissionMode,
          overrides: latest.deviceToolConfig.overrides,
          onRecord: upsertLocalExecutionInRuntime,
        },
        transport,
      });
      if (outcome.ok) {
        onToast(`${tool.name} quick test passed (${outcome.record.durationMs ?? 0}ms).`, 'success');
      } else {
        onToast(outcome.error || `${tool.name} quick test failed.`, 'error');
      }
    } finally {
      setTestingToolId(null);
    }
  };

  const handleCancelProcess = async (processId: string) => {
    setCancellingProcId(processId);
    try {
      const res = await bridgeCancelProcess(bridge, processId);
      if (res.ok) {
        const listRes = await bridgeListProcesses(bridge);
        if (listRes.ok) setLocalProcessesInRuntime(listRes.processes);
        onToast(res.cancelled ? 'Process cancelled.' : 'Process already finished.', 'info');
      } else {
        onToast(res.error || 'Failed to cancel process.', 'error');
      }
    } finally {
      setCancellingProcId(null);
    }
  };

  const handleAddTrustedWorkspace = (rawPath: string) => {
    const clean = rawPath.trim();
    if (!clean) return;
    const current = snap.deviceToolConfig.trustedWorkspaces;
    if (current.some((w) => w.toLowerCase() === clean.toLowerCase())) {
      onToast('Workspace is already trusted.', 'info');
      return;
    }
    const next = [...current, clean];
    setTrustedWorkspacesInRuntime(next);
    persistConfig({ trustedWorkspaces: next });
    setNewTrustedPath('');
    onToast('Added trusted workspace for this device only.', 'success');
  };

  const handleRemoveTrustedWorkspace = (target: string) => {
    const next = snap.deviceToolConfig.trustedWorkspaces.filter((w) => w !== target);
    setTrustedWorkspacesInRuntime(next);
    persistConfig({ trustedWorkspaces: next });
  };

  const handleSaveOverride = (toolId: string) => {
    const val = (overrideDrafts[toolId] || '').trim();
    const nextOverrides = { ...snap.deviceToolConfig.overrides };
    if (val) nextOverrides[toolId] = val;
    else delete nextOverrides[toolId];
    persistConfig({ overrides: nextOverrides });
    onToast(val ? `Saved local path override for ${toolId}.` : `Cleared override for ${toolId}.`, 'info');
  };

  const verifiedCount = snap.localTools.filter((t) => t.status === 'installed_verified').length;
  const missingCount = snap.localTools.filter((t) => t.status === 'not_installed' || t.status === 'unavailable').length;
  const isConnected = snap.localDevice.bridgeConnected || bridge.connected;
  const approvedRoots = snap.localDevice.approvedRoots.length ? snap.localDevice.approvedRoots : bridge.approvedRoots || [];

  const tabs: Array<{ id: PanelTab; label: string; icon: React.ReactNode }> = [
    { id: 'device', label: 'Device & Bridge', icon: <Activity className="h-3.5 w-3.5" /> },
    { id: 'tools', label: `Discovered Tools (${verifiedCount})`, icon: <Wrench className="h-3.5 w-3.5" /> },
    { id: 'processes', label: `Processes & History (${snap.localProcesses.length})`, icon: <Play className="h-3.5 w-3.5" /> },
    { id: 'config', label: 'Config & Permissions', icon: <Shield className="h-3.5 w-3.5" /> },
  ];

  return (
    <section className="rounded-lg border border-tc-border bg-tc-panel p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Wrench className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
            <h2 className="text-sm font-semibold text-tc-text">
              Local Execution &amp; Toolchain Engine
            </h2>
            <span className={`font-mono text-[10.5px] ${isConnected ? 'text-emerald-700 dark:text-emerald-400' : 'text-tc-subtle'}`}>
              {isConnected
                ? `Bridge v${snap.localDevice.bridgeVersion || '?'} · ${snap.localDevice.deviceName || deviceIdentity.name}`
                : 'Bridge disconnected — device-local tools offline'}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-tc-muted">
            Shared runtime used identically by Claude Code Terminal and Automatic CLI. Device paths, venvs, and tokens never sync to the cloud.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRefreshHeartbeat}
            disabled={checkingHeartbeat}
            className="inline-flex items-center gap-1.5 rounded border border-tc-border bg-tc-surface px-3 py-1.5 text-xs font-medium text-tc-text-2 hover:border-emerald-500/40 disabled:opacity-50"
          >
            {checkingHeartbeat ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            <span>Heartbeat</span>
          </button>
          <button
            type="button"
            onClick={() => handleDiscoverTools()}
            disabled={discovering}
            className="inline-flex items-center gap-1.5 rounded bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            {discovering ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
            <span>Discover Local Tools</span>
          </button>
        </div>
      </div>

      {/* Tab Navigation */}
      <div role="tablist" aria-label="Local toolchain sections" className="flex flex-wrap gap-1 border-b border-tc-border pb-2">
        {tabs.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                  : 'text-tc-muted hover:text-tc-text-2 border border-transparent'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: Device & Bridge */}
      {tab === 'device' && (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 border-b border-tc-border pb-3 font-mono tabular-nums">
            <div>
              <div className="text-[10px] uppercase tracking-wide text-tc-subtle">Device ID</div>
              <div className="mt-0.5 truncate text-tc-text-2">{deviceIdentity.id}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wide text-tc-subtle">Host / OS</div>
              <div className="mt-0.5 text-tc-text-2">
                {isConnected ? `${snap.localDevice.os || bridge.os || '?'} (${snap.localDevice.arch || '—'})` : 'Offline'}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wide text-tc-subtle">Uptime</div>
              <div className="mt-0.5 text-tc-text-2">{isConnected ? formatUptime(snap.localDevice.uptimeSec) : '—'}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wide text-tc-subtle">Tools Ready</div>
              <div className="mt-0.5 text-tc-text-2">
                {isConnected ? `${verifiedCount} verified · ${missingCount} missing` : 'Unchecked (offline)'}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-tc-text-2">Approved Bridge Roots (Device-Local)</div>
            {approvedRoots.length === 0 ? (
              <p className="text-[11px] text-tc-subtle">
                No approved roots reported yet. Start <code className="font-mono text-tc-muted">companion-bridge.mjs</code> on your computer and run Heartbeat.
              </p>
            ) : (
              <ul className="divide-y divide-tc-border rounded border border-tc-border bg-tc-canvas font-mono text-[11px] text-tc-text-2">
                {approvedRoots.map((root) => {
                  const isTrusted = snap.deviceToolConfig.trustedWorkspaces.some((w) => w.toLowerCase() === root.toLowerCase());
                  return (
                    <li key={root} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <span className="truncate">{root}</span>
                      <span className={isTrusted ? 'text-emerald-700 dark:text-emerald-400 text-[10px]' : 'text-tc-subtle text-[10px]'}>
                        {isTrusted ? 'Trusted workspace' : 'Approved root (prompt required)'}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {snap.localDevice.lastError && (
            <div className="rounded border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
              {snap.localDevice.lastError}
            </div>
          )}

          <div className="rounded border border-tc-border bg-tc-canvas px-3 py-2.5 text-[11px] text-tc-muted space-y-1">
            <div className="font-medium text-tc-text-2">Pending Phase 9 User Verification (Preserved)</div>
            <p>
              Server <code className="font-mono text-tc-text-2">VAULT_MASTER_KEY</code> is configured, but these two checks still require your signed-in session and a second device:
              (1) Authenticated live fake-credential encrypt/decrypt round-trip, and (2) real two-device vault unlock verification.
            </p>
          </div>
        </div>
      )}

      {/* TAB 2: Discovered Tools */}
      {tab === 'tools' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-tc-muted">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={probeBlenderCaps}
                onChange={(e) => setProbeBlenderCaps(e.target.checked)}
                className="accent-emerald-500"
              />
              <span>Probe Blender render devices on discovery (safe CPU fallback, never assumes CUDA)</span>
            </label>
            <span className="font-mono text-[10.5px] text-tc-subtle">
              {snap.localDevice.lastDiscoveryAt
                ? `Last scan: ${new Date(snap.localDevice.lastDiscoveryAt).toLocaleTimeString()}`
                : 'Not scanned in this session'}
            </span>
          </div>

          <div className="divide-y divide-tc-border rounded border border-tc-border bg-tc-canvas">
            {snap.localTools.map((tool) => {
              const adapter = getToolAdapter(tool.id);
              const canQuickTest = Boolean(isConnected && tool.installed && adapter?.spec.supportsQuickTest);
              return (
                <div key={tool.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-xs">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-tc-text">{tool.name}</span>
                      <span className={`font-mono text-[10.5px] ${STATUS_TEXT_CLASS[tool.status]}`}>
                        {getLocalToolStatusLabel(tool.status)}
                      </span>
                      {tool.version && (
                        <span className="font-mono tabular-nums text-[10.5px] text-tc-text-2">
                          v{tool.version}
                        </span>
                      )}
                      {tool.source !== 'missing' && (
                        <span className="font-mono text-[10px] text-tc-subtle">[{tool.source}]</span>
                      )}
                    </div>
                    <div className="truncate font-mono text-[10.5px] text-tc-subtle">
                      {tool.executablePath || tool.error || tool.description}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleDiscoverTools([tool.id])}
                      disabled={discovering}
                      aria-label={`Recheck ${tool.name}`}
                      className="rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] text-tc-text-2 hover:border-emerald-500/40 disabled:opacity-40"
                    >
                      Check
                    </button>
                    {canQuickTest && (
                      <button
                        type="button"
                        onClick={() => handleQuickTest(tool)}
                        disabled={testingToolId === tool.id}
                        aria-label={`Run safe quick test for ${tool.name}`}
                        className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10.5px] text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
                      >
                        {testingToolId === tool.id && <Loader2 className="h-3 w-3 animate-spin" />}
                        <span>Test</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {snap.localPythonVenvs.length > 0 && (
            <div className="space-y-1.5 text-[11px]">
              <div className="font-medium text-tc-text-2">Detected Python Virtual Environments</div>
              <ul className="divide-y divide-tc-border rounded border border-tc-border bg-tc-canvas font-mono text-tc-text-2">
                {snap.localPythonVenvs.map((v) => (
                  <li key={v.path} className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <span>{v.name}</span>
                    <span className="truncate text-tc-subtle">{v.executablePath}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Processes & History */}
      {tab === 'processes' && (
        <div className="space-y-4 text-xs">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-medium text-tc-text-2">Active Local Processes</span>
              <span className="font-mono tabular-nums text-[10.5px] text-tc-subtle">
                {snap.localProcesses.length} running
              </span>
            </div>
            {snap.localProcesses.length === 0 ? (
              <div className="rounded border border-tc-border bg-tc-canvas px-3 py-3 text-[11px] text-tc-subtle">
                No active local tool processes running right now.
              </div>
            ) : (
              <div className="divide-y divide-tc-border rounded border border-tc-border bg-tc-canvas">
                {snap.localProcesses.map((proc) => (
                  <div key={proc.processId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-[11px] text-tc-text">
                        {proc.toolId} · PID {proc.pid}
                      </div>
                      <div className="truncate font-mono text-[10.5px] text-tc-subtle">{proc.command}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCancelProcess(proc.processId)}
                      disabled={cancellingProcId === proc.processId}
                      className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-[10.5px] text-red-700 dark:text-red-300 hover:bg-red-500/20 disabled:opacity-40"
                    >
                      <Square className="h-3 w-3" />
                      <span>Cancel</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="font-medium text-tc-text-2">Local Execution History (Terminal + Automatic CLI)</div>
            {snap.localExecutions.length === 0 ? (
              <div className="rounded border border-tc-border bg-tc-canvas px-3 py-3 text-[11px] text-tc-subtle">
                No local tool executions recorded yet.
              </div>
            ) : (
              <div className="divide-y divide-tc-border rounded border border-tc-border bg-tc-canvas">
                {snap.localExecutions.slice(0, 20).map((ex) => (
                  <div key={ex.id} className="px-3 py-2 space-y-0.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                        <span className="text-tc-text">{ex.toolId}:{ex.action}</span>
                        <span className="text-tc-subtle">[{ex.origin}]</span>
                        <span
                          className={
                            ex.status === 'ok'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : ex.status === 'blocked' || ex.status === 'needs_confirmation'
                              ? 'text-amber-700 dark:text-amber-300'
                              : 'text-red-700 dark:text-red-400'
                          }
                        >
                          {ex.status}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-[10px] text-tc-subtle">
                        {typeof ex.exitCode === 'number' ? `exit ${ex.exitCode} · ` : ''}
                        {ex.durationMs ?? 0}ms
                      </span>
                    </div>
                    <div className="truncate font-mono text-[10.5px] text-tc-subtle">
                      {ex.error || ex.stdoutPreview || ex.commandPreview}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Config & Permissions */}
      {tab === 'config' && (
        <div className="space-y-4 text-xs">
          <div className="space-y-2">
            <div className="font-medium text-tc-text-2">Local Execution Permission Profile</div>
            <div className="grid gap-2 sm:grid-cols-3">
              {PROFILE_OPTIONS.map((opt) => {
                const active = snap.deviceToolConfig.permissionProfile === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setLocalPermissionProfileInRuntime(opt.id);
                      persistConfig({ permissionProfile: opt.id });
                      onToast(`Local execution profile set to ${opt.label}.`, 'info');
                    }}
                    className={`rounded border p-2.5 text-left transition-colors ${
                      active
                        ? 'border-emerald-500/50 bg-emerald-500/10 text-tc-text'
                        : 'border-tc-border bg-tc-canvas text-tc-muted hover:border-tc-border-strong'
                    }`}
                  >
                    <div className="font-medium">{opt.label}</div>
                    <p className="mt-1 text-[10.5px] leading-snug text-tc-muted">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-1.5 font-medium text-tc-text-2">
              <FolderCheck className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
              <span>Trusted Workspaces (This Device Only)</span>
            </div>
            <div className="flex gap-2">
              <input
                value={newTrustedPath}
                onChange={(e) => setNewTrustedPath(e.target.value)}
                placeholder="C:\Users\you\Projects\my-app"
                aria-label="Trusted workspace folder path"
                className="flex-1 rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-[11px] text-tc-text"
              />
              <button
                type="button"
                onClick={() => handleAddTrustedWorkspace(newTrustedPath)}
                className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add</span>
              </button>
            </div>
            {snap.deviceToolConfig.trustedWorkspaces.length === 0 ? (
              <p className="text-[11px] text-tc-subtle">
                No trusted workspaces configured. Mutating local actions will prompt for confirmation.
              </p>
            ) : (
              <ul className="divide-y divide-tc-border rounded border border-tc-border bg-tc-canvas font-mono text-[11px] text-tc-text-2">
                {snap.deviceToolConfig.trustedWorkspaces.map((ws) => (
                  <li key={ws} className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <span className="truncate">{ws}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveTrustedWorkspace(ws)}
                      aria-label={`Remove trusted workspace ${ws}`}
                      className="text-tc-subtle hover:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-2">
            <div className="font-medium text-tc-text-2">Executable Path Overrides (Device-Local)</div>
            <div className="grid gap-2 sm:grid-cols-2">
              {(['blender', 'ffmpeg', 'ffprobe', 'python', 'node', 'git'] as const).map((toolId) => (
                <div key={toolId} className="flex items-center gap-1.5">
                  <label htmlFor={`override-${toolId}`} className="w-16 font-mono text-[11px] text-tc-muted capitalize">
                    {toolId}
                  </label>
                  <input
                    id={`override-${toolId}`}
                    value={overrideDrafts[toolId] ?? snap.deviceToolConfig.overrides[toolId] ?? ''}
                    onChange={(e) => setOverrideDrafts((prev) => ({ ...prev, [toolId]: e.target.value }))}
                    placeholder="Auto-discover"
                    className="flex-1 rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[11px] text-tc-text"
                  />
                  <button
                    type="button"
                    onClick={() => handleSaveOverride(toolId)}
                    className="rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] text-tc-text-2 hover:border-emerald-500/40"
                  >
                    Save
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
