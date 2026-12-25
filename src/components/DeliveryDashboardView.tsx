/**
 * Phase 17 — Universal Delivery & Deployment Dashboard.
 *
 * Mounted as the 5th sub-tab inside Automatic CLI (`Orchestrator | Mission Control | Pipelines | Research | Delivery`).
 * All displayed statuses originate strictly from shared `unifiedRuntime` state,
 * honest local toolchain detection, and honest provider configuration status.
 */

import React, { useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  Box,
  CheckCircle2,
  ClipboardCopy,
  CloudUpload,
  FileWarning,
  Hammer,
  Lock,
  Package,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Tag,
  XCircle,
} from 'lucide-react';
import type { BridgeConfig } from '../shared/types';
import {
  appendDeliveryActivityInRuntime,
  upsertBuildConfigInRuntime,
  upsertDeliverableInRuntime,
  upsertDeploymentEnvInRuntime,
  upsertDeploymentInRuntime,
  upsertReleaseInRuntime,
  type UnifiedRuntimeSnapshot,
} from '../lib/extensions/unifiedRuntime';
import {
  approveDeliverable,
  approveRelease,
  archiveDeliverable,
  buildDeploymentAdapterRegistry,
  buildUnifiedBuildAdapterRegistry,
  createBuildConfig,
  createDeliverable,
  createDeploymentEnvConfig,
  createReleaseRecord,
  evaluateDeploymentApproval,
  generateSafeCiWorkflowTemplate,
  getDomainDeliveryWorkflow,
  inspectCiWorkflowSecurity,
  markDeliverableDelivered,
  markReleasePublished,
  prepareDeployment,
  recoverArchivedDeliverable,
  requestDeploymentRollback,
  transitionDeploymentStatus,
  validateDeliverable,
  type BuildTargetKind,
  type DeliverableCategory,
  type DeploymentEnvironmentKind,
  type DeploymentTargetKind,
  type ReleaseRecord,
} from '../lib/delivery/index';

type DeliveryTab = 'overview' | 'builds' | 'deployments' | 'releases' | 'deliverables' | 'activity';

interface DeliveryDashboardViewProps {
  unifiedSnap: UnifiedRuntimeSnapshot;
  bridge: BridgeConfig;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const VALIDATION_BADGE: Record<string, string> = {
  verified: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200',
  validating: 'border-sky-500/40 bg-sky-500/15 text-sky-800 dark:text-sky-200',
  unvalidated: 'border-tc-border bg-tc-elevated/70 text-tc-text-2',
  failed: 'border-rose-500/40 bg-rose-500/15 text-rose-800 dark:text-rose-200',
};

const DEPLOY_STATUS_BADGE: Record<string, string> = {
  verified: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200',
  deployed_unverified: 'border-sky-500/40 bg-sky-500/15 text-sky-800 dark:text-sky-200',
  awaiting_approval: 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200',
  preparing: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-800 dark:text-indigo-200',
  deploying: 'border-sky-500/40 bg-sky-500/15 text-sky-800 dark:text-sky-200',
  rolled_back: 'border-tc-border-strong bg-tc-elevated text-tc-text-2',
  failed: 'border-rose-500/40 bg-rose-500/15 text-rose-800 dark:text-rose-200',
  planned: 'border-tc-border bg-tc-surface text-tc-text-2',
  cancelled: 'border-tc-border bg-tc-surface text-tc-muted',
};

const DELIVERABLE_CATEGORIES: DeliverableCategory[] = [
  'web_app',
  'mobile_app',
  'desktop_app',
  'backend_service',
  'video',
  'anime_episode',
  'audio',
  'subtitles',
  'graphic_design',
  'asset_3d',
  'blender_package',
  'animation_sequence',
  'report',
  'documentation',
  'dataset_export',
  'campaign_package',
  'custom',
];

export const DeliveryDashboardView: React.FC<DeliveryDashboardViewProps> = ({
  unifiedSnap,
  bridge,
  onToast,
}) => {
  const [tab, setTab] = useState<DeliveryTab>('overview');

  // Deliverable creation
  const [dlvName, setDlvName] = useState('');
  const [dlvCategory, setDlvCategory] = useState<DeliverableCategory>('web_app');
  const [dlvFormat, setDlvFormat] = useState('zip');
  const [dlvVersion, setDlvVersion] = useState('1.0.0');
  const [dlvLocation, setDlvLocation] = useState('');
  const [dlvSearch, setDlvSearch] = useState('');
  const [dlvFilter, setDlvFilter] = useState<'active' | 'archived' | 'all'>('active');

  // Build config creation
  const [buildName, setBuildName] = useState('');
  const [buildTarget, setBuildTarget] = useState<BuildTargetKind>('web_static');
  const [buildCmd, setBuildCmd] = useState('npm run build');
  const [buildOutDir, setBuildOutDir] = useState('dist');
  const [buildEnv, setBuildEnv] = useState<DeploymentEnvironmentKind>('staging');

  // CI/CD inspection
  const [ciYaml, setCiYaml] = useState('');

  // Deployment & Env creation
  const [depTarget, setDepTarget] = useState<DeploymentTargetKind>('vercel');
  const [depEnv, setDepEnv] = useState<DeploymentEnvironmentKind>('staging');
  const [depVersion, setDepVersion] = useState('1.0.0');
  const [depOverwrite, setDepOverwrite] = useState(false);
  const [depPublic, setDepPublic] = useState(false);
  const [envVarsText, setEnvVarsText] = useState('');

  // Release creation
  const [relVersion, setRelVersion] = useState('1.0.0');
  const [relTitle, setRelTitle] = useState('');
  const [relKind, setRelKind] = useState<ReleaseRecord['kind']>('web');
  const [relNotes, setRelNotes] = useState('');
  const [selectedRelDeliverables, setSelectedRelDeliverables] = useState<string[]>([]);

  const activeProjectId = unifiedSnap.activeUniversalProjectId || 'default_project';
  const activeProject = unifiedSnap.universalProjects.find((p) => !p.deletedAt && p.id === unifiedSnap.activeUniversalProjectId);
  const domainWorkflow = useMemo(
    () => getDomainDeliveryWorkflow(activeProject?.domainId || 'web-app-dev'),
    [activeProject?.domainId]
  );

  const buildAdapters = useMemo(
    () =>
      buildUnifiedBuildAdapterRegistry({
        localTools: unifiedSnap.localTools,
        bridgeConnected: unifiedSnap.localDevice.bridgeConnected,
        hostOs: unifiedSnap.localDevice.os?.toLowerCase().includes('win')
          ? 'windows'
          : unifiedSnap.localDevice.os?.toLowerCase().includes('mac')
          ? 'macos'
          : unifiedSnap.localDevice.os?.toLowerCase().includes('linux')
          ? 'linux'
          : 'browser',
      }),
    [unifiedSnap.localTools, unifiedSnap.localDevice.bridgeConnected, unifiedSnap.localDevice.os]
  );

  const deployAdapters = useMemo(() => buildDeploymentAdapterRegistry(), []);
  const readyBuildCount = buildAdapters.filter((a) => a.available).length;
  const readyDeployCount = deployAdapters.filter((a) => a.available).length;

  const totalDeliverables = unifiedSnap.deliverables.filter((d) => !d.archivedAt).length;
  const activeBuilds = unifiedSnap.buildRuns.filter((r) => r.status === 'queued' || r.status === 'running' || r.status === 'validating').length;
  const succeededBuilds = unifiedSnap.buildRuns.filter((r) => r.status === 'succeeded').length;
  const pendingApprovals =
    unifiedSnap.deployments.filter((d) => d.status === 'awaiting_approval' && d.approvalStatus === 'pending').length +
    unifiedSnap.deliverables.filter((d) => d.approvalStatus === 'pending_approval').length +
    unifiedSnap.releases.filter((r) => r.approvalStatus === 'pending_approval').length;
  const activeDeployments = unifiedSnap.deployments.filter(
    (d) => d.status === 'preparing' || d.status === 'deploying' || d.status === 'deployed_unverified' || d.status === 'verified'
  ).length;
  const failedDeployments = unifiedSnap.deployments.filter((d) => d.status === 'failed').length;

  const filteredDeliverables = useMemo(() => {
    const q = dlvSearch.trim().toLowerCase();
    return unifiedSnap.deliverables.filter((d) => {
      if (dlvFilter === 'active' && d.archivedAt) return false;
      if (dlvFilter === 'archived' && !d.archivedAt) return false;
      if (!q) return true;
      return `${d.name} ${d.category} ${d.format} ${d.version}`.toLowerCase().includes(q);
    });
  }, [unifiedSnap.deliverables, dlvSearch, dlvFilter]);

  const ciCheck = useMemo(() => {
    if (!ciYaml.trim()) return null;
    return inspectCiWorkflowSecurity('github_actions', ciYaml);
  }, [ciYaml]);

  const handleCreateDeliverable = () => {
    if (!dlvName.trim() || !dlvLocation.trim()) {
      onToast('Provide a deliverable name and output location.', 'error');
      return;
    }
    const dlv = createDeliverable({
      projectId: activeProjectId,
      name: dlvName,
      category: dlvCategory,
      version: dlvVersion || '1.0.0',
      format: dlvFormat || 'bin',
      locationKind: /^https?:\/\//i.test(dlvLocation.trim()) ? 'url' : 'local',
      locationRef: dlvLocation,
    });
    upsertDeliverableInRuntime(dlv);
    appendDeliveryActivityInRuntime({
      projectId: activeProjectId,
      kind: 'deliverable',
      status: 'info',
      message: `Registered deliverable "${dlv.name}" (v${dlv.version}, unvalidated).`,
    });
    setDlvName('');
    setDlvLocation('');
    onToast('Deliverable registered (run Validate before approving or delivering).', 'success');
  };

  const handleCreateBuildConfig = () => {
    if (!buildName.trim()) {
      onToast('Enter a build configuration name.', 'error');
      return;
    }
    const adapter = buildAdapters.find((a) => a.id === buildTarget);
    const cfg = createBuildConfig({
      projectId: activeProjectId,
      name: buildName,
      target: buildTarget,
      commandPreview: buildCmd,
      outputDir: buildOutDir,
      expectedFormat: adapter?.outputFormats[0] || 'zip',
      envName: buildEnv,
    });
    upsertBuildConfigInRuntime(cfg);
    appendDeliveryActivityInRuntime({
      projectId: activeProjectId,
      kind: 'build',
      status: adapter?.available ? 'info' : 'warning',
      message: `Saved build config "${cfg.name}" (${cfg.target}${adapter?.available ? '' : ' — toolchain currently unavailable'}).`,
    });
    setBuildName('');
    onToast(
      adapter?.available
        ? 'Build configuration saved.'
        : 'Build config saved (toolchain not yet verified on connected device).',
      'info'
    );
  };

  const handleSaveEnvConfig = () => {
    const names = envVarsText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const res = createDeploymentEnvConfig({
      projectId: activeProjectId,
      environment: depEnv,
      target: depTarget,
      envVarNames: names,
      secretStorageMode: 'vault',
    });
    if (!res.config) return;
    upsertDeploymentEnvInRuntime(res.config);
    setEnvVarsText('');
    if (res.rejectedEntries.length > 0) {
      onToast(`Saved names only. Rejected raw values/invalid entries: ${res.rejectedEntries.join(', ')}`, 'error');
    } else {
      onToast(`Saved ${res.config.envVarNames.length} env variable name(s) for ${depEnv} (no secret values stored).`, 'success');
    }
  };

  const handlePrepareDeployment = () => {
    const adapter = deployAdapters.find((a) => a.id === depTarget);
    const dep = prepareDeployment({
      projectId: activeProjectId,
      target: depTarget,
      environment: depEnv,
      version: depVersion || '1.0.0',
      overwritesExisting: depOverwrite,
      publicPublish: depPublic,
      deliverableIds: unifiedSnap.deliverables
        .filter((d) => d.validationStatus === 'verified' && !d.archivedAt)
        .map((d) => d.id)
        .slice(0, 10),
    });
    upsertDeploymentInRuntime(dep);
    appendDeliveryActivityInRuntime({
      projectId: activeProjectId,
      kind: 'deployment',
      status: dep.status === 'awaiting_approval' ? 'warning' : 'info',
      correlationId: dep.correlationId,
      message: `Prepared ${dep.environment} deployment to ${dep.target} v${dep.version} (${adapter?.available ? 'adapter ready' : 'provider unconfigured'}).`,
    });
    onToast(
      adapter?.available
        ? `Deployment prepared (${dep.status}).`
        : `Deployment plan saved (${dep.status}). ${adapter?.name || dep.target} credentials are not configured yet.`,
      'info'
    );
  };

  const handleCreateRelease = () => {
    if (!relTitle.trim()) {
      onToast('Enter a release title.', 'error');
      return;
    }
    const chosen = unifiedSnap.deliverables.filter((d) => selectedRelDeliverables.includes(d.id));
    const res = createReleaseRecord({
      projectId: activeProjectId,
      version: relVersion || '1.0.0',
      kind: relKind,
      title: relTitle,
      releaseNotes: relNotes,
      deliverables: chosen,
      deploymentIds: unifiedSnap.deployments.filter((d) => d.status === 'verified').map((d) => d.id).slice(0, 5),
    });
    if (!res.ok || !res.release) {
      onToast(res.error || 'Could not create release.', 'error');
      return;
    }
    upsertReleaseInRuntime(res.release);
    appendDeliveryActivityInRuntime({
      projectId: activeProjectId,
      kind: 'release',
      status: 'success',
      message: `Created release ${res.release.version} — ${res.release.title}.`,
    });
    setRelTitle('');
    setRelNotes('');
    setSelectedRelDeliverables([]);
    onToast(`Release ${res.release.version} created.`, 'success');
  };

  const tabs: Array<{ id: DeliveryTab; label: string; icon: React.ReactNode; count?: number }> = [
    { id: 'overview', label: 'Overview', icon: <Package className="h-3.5 w-3.5" /> },
    { id: 'builds', label: 'Builds', icon: <Hammer className="h-3.5 w-3.5" />, count: readyBuildCount },
    { id: 'deployments', label: 'Deployments', icon: <CloudUpload className="h-3.5 w-3.5" />, count: unifiedSnap.deployments.length || undefined },
    { id: 'releases', label: 'Releases', icon: <Tag className="h-3.5 w-3.5" />, count: unifiedSnap.releases.length || undefined },
    { id: 'deliverables', label: 'Deliverables', icon: <Box className="h-3.5 w-3.5" />, count: totalDeliverables || undefined },
    { id: 'activity', label: 'Activity', icon: <Activity className="h-3.5 w-3.5" />, count: unifiedSnap.deliveryActivity.length || undefined },
  ];

  return (
    <div className="flex h-full w-full flex-col bg-tc-canvas text-tc-text overflow-hidden">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-tc-border bg-tc-panel px-4 py-2.5 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-7 w-7 items-center justify-center rounded border border-emerald-500/35 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
            <Package className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-[13px] font-semibold tracking-tight text-tc-text truncate">
              Delivery &amp; Deployment Engine
            </h2>
            <p className="text-[10.5px] text-tc-muted truncate">
              Domain workflow ({activeProject?.name || 'default'}): {domainWorkflow.stages.join(' → ')}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 font-mono text-[10.5px] tabular-nums">
          <span className="rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-tc-text-2">
            {readyBuildCount}/{buildAdapters.length} build targets
          </span>
          <span
            className={`rounded border px-2 py-0.5 ${
              readyDeployCount > 0
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
            }`}
          >
            {readyDeployCount}/{deployAdapters.length} providers ready
          </span>
          {!bridge.url && (
            <span className="hidden sm:inline rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-tc-muted">
              Bridge disconnected
            </span>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Delivery and deployment sections"
        className="flex items-center gap-1 overflow-x-auto border-b border-tc-border bg-tc-panel px-3 py-1.5 shrink-0"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              tab === t.id
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                : 'border-transparent text-tc-muted hover:bg-tc-surface hover:text-tc-text-2'
            }`}
          >
            {t.icon}
            <span>{t.label}</span>
            {t.count !== undefined && (
              <span className="rounded bg-tc-elevated px-1 font-mono text-[9.5px] text-tc-text-2 tabular-nums">
                {t.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        {/* TAB 1: OVERVIEW */}
        {tab === 'overview' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {[
                { label: 'Deliverables', value: totalDeliverables, cls: 'text-tc-text' },
                { label: 'Active Builds', value: activeBuilds, cls: 'text-sky-700 dark:text-sky-300' },
                { label: 'Succeeded Builds', value: succeededBuilds, cls: 'text-emerald-700 dark:text-emerald-300' },
                { label: 'Pending Approvals', value: pendingApprovals, cls: pendingApprovals > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-tc-text-2' },
                { label: 'Active Deployments', value: activeDeployments, cls: 'text-sky-700 dark:text-sky-300' },
                { label: 'Failed Deployments', value: failedDeployments, cls: failedDeployments > 0 ? 'text-rose-700 dark:text-rose-300' : 'text-tc-text-2' },
              ].map((kpi) => (
                <div key={kpi.label} className="rounded border border-tc-border bg-tc-panel p-3">
                  <div className="text-[10px] uppercase tracking-wider text-tc-subtle">{kpi.label}</div>
                  <div className={`mt-1 font-mono text-[20px] font-semibold tabular-nums ${kpi.cls}`}>{kpi.value}</div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-semibold text-tc-text-2">Deployment Provider Readiness</span>
                  <span className="text-[10px] font-mono text-tc-subtle">Strictly honest status</span>
                </div>
                <div className="space-y-1.5">
                  {deployAdapters.map((a) => (
                    <div key={a.id} className="flex items-center justify-between rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px]">
                      <div>
                        <div className="font-medium text-tc-text">{a.name}</div>
                        <div className="text-[10px] text-tc-subtle">
                          {a.supportsRollback ? 'Rollback supported' : 'No native rollback'} · Secrets: {a.requiredSecretNames.join(', ')}
                        </div>
                      </div>
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                          a.status === 'ready'
                            ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                            : a.status === 'auth_required'
                            ? 'border-amber-500/35 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                            : 'border-tc-border bg-tc-surface text-tc-text-2'
                        }`}
                      >
                        {a.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2">
                <div className="text-[11.5px] font-semibold text-tc-text-2">Recent Releases ({unifiedSnap.releases.length})</div>
                {unifiedSnap.releases.length === 0 ? (
                  <p className="text-[11px] text-tc-subtle py-4">
                    No releases created yet. Validate deliverables first, then associate them with a release in the Releases tab.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {unifiedSnap.releases.slice(0, 6).map((r) => (
                      <div key={r.id} className="flex items-center justify-between rounded border border-tc-border bg-tc-surface px-2.5 py-2 text-[11px]">
                        <div>
                          <div className="font-medium text-tc-text">v{r.version} — {r.title}</div>
                          <div className="text-[10px] text-tc-subtle">
                            {r.deliverableIds.length} verified deliverable(s) · approval: {r.approvalStatus}
                          </div>
                        </div>
                        <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9.5px] text-tc-text-2">
                          {r.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: BUILDS & CI/CD */}
        {tab === 'builds' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-5 rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
                <div className="text-[11.5px] font-semibold text-tc-text-2">New Build Configuration</div>
                <input
                  value={buildName}
                  onChange={(e) => setBuildName(e.target.value)}
                  placeholder="Build config name (e.g. Web Production Bundle)"
                  className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text"
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={buildTarget}
                    onChange={(e) => setBuildTarget(e.target.value as BuildTargetKind)}
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                  >
                    {buildAdapters.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} {a.available ? '✓' : '(unavailable)'}
                      </option>
                    ))}
                  </select>
                  <select
                    value={buildEnv}
                    onChange={(e) => setBuildEnv(e.target.value as DeploymentEnvironmentKind)}
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                  >
                    <option value="development">development</option>
                    <option value="testing">testing</option>
                    <option value="staging">staging</option>
                    <option value="production">production</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={buildCmd}
                    onChange={(e) => setBuildCmd(e.target.value)}
                    placeholder="npm run build"
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 font-mono text-[11px] text-tc-text"
                  />
                  <input
                    value={buildOutDir}
                    onChange={(e) => setBuildOutDir(e.target.value)}
                    placeholder="dist"
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 font-mono text-[11px] text-tc-text"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleCreateBuildConfig}
                  className="w-full flex items-center justify-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Save Build Configuration</span>
                </button>

                {unifiedSnap.buildConfigs.length > 0 && (
                  <div className="pt-2 border-t border-tc-border space-y-1.5">
                    <div className="text-[10.5px] font-semibold text-tc-text-2">Saved Configs ({unifiedSnap.buildConfigs.length})</div>
                    {unifiedSnap.buildConfigs.map((cfg) => (
                      <div key={cfg.id} className="rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[10.5px]">
                        <div className="font-medium text-tc-text">{cfg.name} ({cfg.envName})</div>
                        <div className="font-mono text-tc-muted">{cfg.target} → {cfg.outputDir}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* CI/CD Security Inspector */}
              <div className="lg:col-span-7 rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11.5px] font-semibold text-tc-text-2">CI/CD Workflow Security Inspector</div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCiYaml(generateSafeCiWorkflowTemplate({ provider: 'github_actions' }))}
                      className="rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10px] text-tc-text-2 hover:border-tc-border-strong"
                    >
                      Load GitHub Actions
                    </button>
                    <button
                      type="button"
                      onClick={() => setCiYaml(generateSafeCiWorkflowTemplate({ provider: 'gitlab_ci' }))}
                      className="rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10px] text-tc-text-2 hover:border-tc-border-strong"
                    >
                      Load GitLab CI
                    </button>
                  </div>
                </div>
                <textarea
                  value={ciYaml}
                  onChange={(e) => setCiYaml(e.target.value)}
                  rows={6}
                  placeholder="Paste workflow YAML or load a secret-free template above to audit security..."
                  className="w-full rounded border border-tc-border bg-tc-canvas p-2.5 font-mono text-[10.5px] text-tc-text placeholder:text-tc-subtle"
                />
                {ciCheck && (
                  <div
                    className={`rounded border p-2.5 text-[11px] space-y-1 ${
                      ciCheck.safeToRun
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-100'
                        : 'border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-100'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold">
                      {ciCheck.safeToRun ? <ShieldCheck className="h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
                      <span>{ciCheck.summary}</span>
                    </div>
                    {ciCheck.findings.map((f, i) => (
                      <div key={i} className="text-[10.5px]">
                        [{f.severity}] {f.rule}: {f.detail}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Build Adapters Table */}
            <div className="rounded border border-tc-border bg-tc-panel overflow-hidden">
              <div className="border-b border-tc-border px-4 py-2 text-[11.5px] font-semibold text-tc-text-2">
                Build &amp; Packaging Adapter Registry ({readyBuildCount}/{buildAdapters.length} available)
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="border-b border-tc-border bg-tc-surface text-[10px] uppercase tracking-wider text-tc-subtle">
                    <tr>
                      <th className="px-3 py-2">Target</th>
                      <th className="px-3 py-2">Group</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Formats</th>
                      <th className="px-3 py-2">Note / Required Tools</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-tc-border">
                    {buildAdapters.map((a) => (
                      <tr key={a.id} className="hover:bg-tc-surface/60">
                        <td className="px-3 py-2">
                          <div className="font-mono text-tc-text">{a.id}</div>
                          <div className="text-[10px] text-tc-muted">{a.name}</div>
                        </td>
                        <td className="px-3 py-2 font-mono text-[10px] text-tc-text-2">{a.group}</td>
                        <td className="px-3 py-2">
                          <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${a.available ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200' : 'border-tc-border bg-tc-surface text-tc-muted'}`}>
                            {a.available ? <CheckCircle2 className="h-2.5 w-2.5" /> : <FileWarning className="h-2.5 w-2.5" />}
                            {a.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono text-[10px] text-tc-text-2">{a.outputFormats.join(', ')}</td>
                        <td className="px-3 py-2 text-[10.5px] text-tc-muted">
                          {a.unavailableReason || (a.requiredTools.length ? `Requires: ${a.requiredTools.join(', ')}` : 'Built-in / browser-ready')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: DEPLOYMENTS */}
        {tab === 'deployments' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 space-y-3">
              <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
                <div className="text-[11.5px] font-semibold text-tc-text-2">Prepare Safe Deployment</div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={depTarget}
                    onChange={(e) => setDepTarget(e.target.value as DeploymentTargetKind)}
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                  >
                    {deployAdapters.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.status})
                      </option>
                    ))}
                  </select>
                  <select
                    value={depEnv}
                    onChange={(e) => setDepEnv(e.target.value as DeploymentEnvironmentKind)}
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                  >
                    <option value="development">development</option>
                    <option value="testing">testing</option>
                    <option value="staging">staging</option>
                    <option value="production">production</option>
                  </select>
                </div>
                <input
                  value={depVersion}
                  onChange={(e) => setDepVersion(e.target.value)}
                  placeholder="Version (e.g. 1.0.0)"
                  className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-[11.5px] text-tc-text"
                />
                <div className="flex flex-wrap gap-4 text-[10.5px] text-tc-text-2">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={depOverwrite} onChange={(e) => setDepOverwrite(e.target.checked)} />
                    <span>Overwrites existing</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={depPublic} onChange={(e) => setDepPublic(e.target.checked)} />
                    <span>Public publish</span>
                  </label>
                </div>
                <button
                  type="button"
                  onClick={handlePrepareDeployment}
                  className="w-full flex items-center justify-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25"
                >
                  <CloudUpload className="h-3.5 w-3.5" />
                  <span>Prepare Deployment</span>
                </button>
              </div>

              <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-tc-text-2">
                  <Lock className="h-3.5 w-3.5 text-amber-700 dark:text-amber-300" />
                  <span>Environment Variable Names (no secrets!)</span>
                </div>
                <textarea
                  value={envVarsText}
                  onChange={(e) => setEnvVarsText(e.target.value)}
                  rows={2}
                  placeholder="API_BASE_URL, PUBLIC_SITE_URL (KEY=VALUE rejected)"
                  className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-[10.5px] text-tc-text"
                />
                <button
                  type="button"
                  onClick={handleSaveEnvConfig}
                  className="rounded border border-tc-border bg-tc-surface px-3 py-1 text-[11px] text-tc-text-2 hover:border-tc-border-strong"
                >
                  Save Env Names for {depEnv}
                </button>
                {unifiedSnap.deploymentEnvs.length > 0 && (
                  <div className="space-y-1 pt-1">
                    {unifiedSnap.deploymentEnvs.slice(0, 4).map((e) => (
                      <div key={e.id} className="rounded border border-tc-border bg-tc-surface px-2 py-1 font-mono text-[10px] text-tc-muted">
                        {e.target}/{e.environment}: [{e.envVarNames.join(', ') || 'none'}]
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-7 rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
              <div className="text-[11.5px] font-semibold text-tc-text-2">
                Deployment Records ({unifiedSnap.deployments.length})
              </div>
              {unifiedSnap.deployments.length === 0 ? (
                <p className="text-[11px] text-tc-subtle py-4">
                  No deployments prepared yet. Note: staging approvals never authorize production deployments.
                </p>
              ) : (
                <div className="space-y-2">
                  {unifiedSnap.deployments.map((dep) => {
                    const adapter = deployAdapters.find((a) => a.id === dep.target)!;
                    return (
                      <div key={dep.id} className="rounded border border-tc-border bg-tc-surface p-3 space-y-1.5 text-[11px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-tc-text">
                            {dep.target} · {dep.environment} · v{dep.version}
                          </span>
                          <span className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${DEPLOY_STATUS_BADGE[dep.status] || DEPLOY_STATUS_BADGE.planned}`}>
                            {dep.status}
                          </span>
                        </div>
                        <div className="font-mono text-[10px] text-tc-subtle">
                          approval: {dep.approvalStatus} · corr: {dep.correlationId}
                          {dep.deploymentUrl ? ` · ${dep.deploymentUrl}` : ''}
                        </div>
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {dep.status === 'awaiting_approval' && dep.approvalStatus === 'pending' && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  const gate = evaluateDeploymentApproval({
                                    environment: dep.environment,
                                    publicPublish: dep.publicPublish,
                                    overwritesExisting: dep.overwritesExisting,
                                    userApproved: true,
                                    approvedEnvironment: dep.environment,
                                  });
                                  if (!gate.allowed) {
                                    onToast(gate.reason, 'error');
                                    return;
                                  }
                                  const updated = transitionDeploymentStatus(dep, 'preparing', {
                                    approvalStatus: 'approved',
                                    approvedEnvironment: dep.environment,
                                  });
                                  upsertDeploymentInRuntime(updated);
                                  appendDeliveryActivityInRuntime({
                                    projectId: dep.projectId,
                                    kind: 'approval',
                                    status: 'success',
                                    correlationId: dep.correlationId,
                                    message: `Approved ${dep.environment} deployment to ${dep.target} v${dep.version}.`,
                                  });
                                  onToast(`Approved strictly for ${dep.environment}.`, 'success');
                                }}
                                className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-800 dark:text-emerald-200"
                              >
                                Approve ({dep.environment})
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  upsertDeploymentInRuntime(
                                    transitionDeploymentStatus(dep, 'cancelled', { approvalStatus: 'rejected' })
                                  );
                                  onToast('Deployment rejected.', 'info');
                                }}
                                className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-800 dark:text-rose-200"
                              >
                                Reject
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              const { deployment, rollback } = requestDeploymentRollback({
                                deployment: dep,
                                adapter,
                                previousDeployment: unifiedSnap.deployments.find((p) => p.id === dep.previousDeploymentId),
                              });
                              upsertDeploymentInRuntime(deployment);
                              onToast(rollback.detail, rollback.status === 'verified' ? 'success' : 'info');
                            }}
                            className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-[10px] text-tc-text-2"
                          >
                            <RotateCcw className="h-2.5 w-2.5" />
                            <span>Rollback</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: RELEASES */}
        {tab === 'releases' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
              <div className="text-[11.5px] font-semibold text-tc-text-2">Create Release</div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={relVersion}
                  onChange={(e) => setRelVersion(e.target.value)}
                  placeholder="1.0.0"
                  className="rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-[11.5px] text-tc-text"
                />
                <select
                  value={relKind}
                  onChange={(e) => setRelKind(e.target.value as ReleaseRecord['kind'])}
                  className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                >
                  <option value="software">software</option>
                  <option value="web">web</option>
                  <option value="creative">creative</option>
                  <option value="document">document</option>
                  <option value="custom">custom</option>
                </select>
              </div>
              <input
                value={relTitle}
                onChange={(e) => setRelTitle(e.target.value)}
                placeholder="Release title"
                className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text"
              />
              <textarea
                value={relNotes}
                onChange={(e) => setRelNotes(e.target.value)}
                rows={3}
                placeholder="Release notes / changelog highlights..."
                className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text"
              />
              {unifiedSnap.deliverables.filter((d) => d.validationStatus === 'verified').length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-tc-subtle">Attach Verified Deliverables</div>
                  <div className="flex flex-wrap gap-1.5">
                    {unifiedSnap.deliverables
                      .filter((d) => d.validationStatus === 'verified')
                      .map((d) => {
                        const checked = selectedRelDeliverables.includes(d.id);
                        return (
                          <button
                            key={d.id}
                            type="button"
                            onClick={() =>
                              setSelectedRelDeliverables((prev) =>
                                checked ? prev.filter((id) => id !== d.id) : [...prev, d.id]
                              )
                            }
                            className={`rounded border px-2 py-0.5 text-[10.5px] ${
                              checked
                                ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                                : 'border-tc-border bg-tc-surface text-tc-muted'
                            }`}
                          >
                            {checked ? '✓ ' : '+ '}
                            {d.name}
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}
              <button
                type="button"
                onClick={handleCreateRelease}
                className="w-full rounded border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
              >
                Create Release
              </button>
            </div>

            <div className="lg:col-span-7 rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
              <div className="text-[11.5px] font-semibold text-tc-text-2">
                Release History ({unifiedSnap.releases.length})
              </div>
              {unifiedSnap.releases.length === 0 ? (
                <p className="text-[11px] text-tc-subtle py-4">No releases recorded yet.</p>
              ) : (
                <div className="space-y-2.5">
                  {unifiedSnap.releases.map((r) => (
                    <div key={r.id} className="rounded border border-tc-border bg-tc-surface p-3 space-y-2 text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-tc-text">v{r.version} — {r.title}</div>
                        <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9.5px] text-tc-text-2">
                          {r.status} · {r.approvalStatus}
                        </span>
                      </div>
                      {r.gitTagHint && (
                        <div className="flex items-center justify-between rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[10px] text-tc-text-2">
                          <span className="truncate">{r.gitTagHint}</span>
                          <button
                            type="button"
                            onClick={() => navigator.clipboard?.writeText(r.gitTagHint || '').then(() => onToast('Copied git tag command.', 'success'))}
                            className="ml-2 text-tc-muted hover:text-tc-text-2"
                            aria-label="Copy git tag command"
                          >
                            <ClipboardCopy className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                      <div className="flex gap-1.5">
                        {r.approvalStatus !== 'approved' && (
                          <button
                            type="button"
                            onClick={() => {
                              upsertReleaseInRuntime(approveRelease(r, true));
                              onToast(`Approved release v${r.version}.`, 'success');
                            }}
                            className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-800 dark:text-emerald-200"
                          >
                            Approve Release
                          </button>
                        )}
                        {r.status !== 'published' && (
                          <button
                            type="button"
                            onClick={() => {
                              const pub = markReleasePublished(r);
                              if (!pub.ok) {
                                onToast(pub.error || 'Cannot publish release yet.', 'error');
                                return;
                              }
                              upsertReleaseInRuntime(pub.release);
                              onToast(`Marked release v${r.version} published.`, 'success');
                            }}
                            className="rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] text-sky-800 dark:text-sky-200"
                          >
                            Publish
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 5: DELIVERABLES LIBRARY */}
        {tab === 'deliverables' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-4 rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
              <div className="text-[11.5px] font-semibold text-tc-text-2">Register Deliverable</div>
              <input
                value={dlvName}
                onChange={(e) => setDlvName(e.target.value)}
                placeholder="Deliverable name"
                className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={dlvCategory}
                  onChange={(e) => setDlvCategory(e.target.value as DeliverableCategory)}
                  className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                >
                  {DELIVERABLE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                <input
                  value={dlvFormat}
                  onChange={(e) => setDlvFormat(e.target.value)}
                  placeholder="zip / mp4 / apk"
                  className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 font-mono text-[11px] text-tc-text"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input
                  value={dlvVersion}
                  onChange={(e) => setDlvVersion(e.target.value)}
                  placeholder="1.0.0"
                  className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 font-mono text-[11px] text-tc-text"
                />
                <input
                  value={dlvLocation}
                  onChange={(e) => setDlvLocation(e.target.value)}
                  placeholder="dist/app.zip or https://..."
                  className="col-span-2 rounded border border-tc-border bg-tc-canvas px-2 py-1.5 font-mono text-[11px] text-tc-text"
                />
              </div>
              <button
                type="button"
                onClick={handleCreateDeliverable}
                className="w-full flex items-center justify-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Register Deliverable</span>
              </button>
            </div>

            <div className="lg:col-span-8 rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <input
                  value={dlvSearch}
                  onChange={(e) => setDlvSearch(e.target.value)}
                  placeholder="Filter deliverables..."
                  className="flex-1 min-w-[160px] rounded border border-tc-border bg-tc-canvas px-2.5 py-1 text-[11px] text-tc-text"
                />
                <select
                  value={dlvFilter}
                  onChange={(e) => setDlvFilter(e.target.value as 'active' | 'archived' | 'all')}
                  className="rounded border border-tc-border bg-tc-canvas px-2 py-1 text-[11px] text-tc-text-2"
                >
                  <option value="active">Active</option>
                  <option value="archived">Archived</option>
                  <option value="all">All</option>
                </select>
              </div>
              {filteredDeliverables.length === 0 ? (
                <p className="text-[11px] text-tc-subtle py-4">No deliverables match the current filter.</p>
              ) : (
                <div className="space-y-2">
                  {filteredDeliverables.map((d) => (
                    <div key={d.id} className="rounded border border-tc-border bg-tc-surface p-3 space-y-1.5 text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-medium text-tc-text">
                          {d.name} <span className="font-mono text-[10px] text-tc-muted">v{d.version} · .{d.format}</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${VALIDATION_BADGE[d.validationStatus]}`}>
                            {d.validationStatus}
                          </span>
                          <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9.5px] text-tc-text-2">
                            {d.deliveryStatus}
                          </span>
                        </div>
                      </div>
                      <div className="font-mono text-[10px] text-tc-subtle truncate">
                        {d.locationRef} {d.checksumSha256 ? `· sha256:${d.checksumSha256.slice(0, 12)}…` : ''}
                      </div>
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {d.validationStatus !== 'verified' && !d.archivedAt && (
                          <button
                            type="button"
                            onClick={() => {
                              const checked = validateDeliverable(d, {
                                actualContentForChecksum: `${d.id}|${d.locationRef}|${d.version}`,
                              });
                              upsertDeliverableInRuntime(checked);
                              onToast(checked.validationDetail || 'Validation finished.', checked.validationStatus === 'verified' ? 'success' : 'error');
                            }}
                            className="rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] text-sky-800 dark:text-sky-200"
                          >
                            Validate
                          </button>
                        )}
                        {d.validationStatus === 'verified' && d.approvalStatus !== 'approved' && !d.archivedAt && (
                          <button
                            type="button"
                            onClick={() => {
                              const res = approveDeliverable(d, 'approved');
                              if (res.ok) upsertDeliverableInRuntime(res.deliverable);
                              onToast(res.ok ? 'Deliverable approved.' : res.error || 'Error', res.ok ? 'success' : 'error');
                            }}
                            className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-800 dark:text-emerald-200"
                          >
                            Approve
                          </button>
                        )}
                        {d.approvalStatus === 'approved' && d.deliveryStatus !== 'delivered' && !d.archivedAt && (
                          <button
                            type="button"
                            onClick={() => {
                              const res = markDeliverableDelivered(d);
                              if (res.ok) upsertDeliverableInRuntime(res.deliverable);
                              onToast(res.ok ? 'Marked delivered.' : res.error || 'Error', res.ok ? 'success' : 'error');
                            }}
                            className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-800 dark:text-emerald-200"
                          >
                            Deliver
                          </button>
                        )}
                        {!d.archivedAt ? (
                          <button
                            type="button"
                            onClick={() => {
                              upsertDeliverableInRuntime(archiveDeliverable(d));
                              onToast('Archived deliverable.', 'info');
                            }}
                            className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-[10px] text-tc-text-2"
                          >
                            <Archive className="h-2.5 w-2.5" />
                            <span>Archive</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              upsertDeliverableInRuntime(recoverArchivedDeliverable(d));
                              onToast('Recovered deliverable.', 'success');
                            }}
                            className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] text-sky-800 dark:text-sky-200"
                          >
                            <RotateCcw className="h-2.5 w-2.5" />
                            <span>Recover</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 6: ACTIVITY */}
        {tab === 'activity' && (
          <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2">
            <div className="text-[11.5px] font-semibold text-tc-text-2">
              Delivery, Build &amp; Deployment Activity ({unifiedSnap.deliveryActivity.length})
            </div>
            {unifiedSnap.deliveryActivity.length === 0 ? (
              <p className="text-[11px] text-tc-subtle py-4">No delivery events logged yet.</p>
            ) : (
              <div className="space-y-1.5">
                {unifiedSnap.deliveryActivity.map((ev) => (
                  <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-tc-border bg-tc-surface px-3 py-2 text-[11px]">
                    <div className="flex items-center gap-2 min-w-0">
                      {ev.status === 'success' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                      ) : ev.status === 'error' ? (
                        <XCircle className="h-3.5 w-3.5 text-rose-700 dark:text-rose-400 shrink-0" />
                      ) : (
                        <Activity className="h-3.5 w-3.5 text-sky-700 dark:text-sky-400 shrink-0" />
                      )}
                      <span className="font-mono text-[10px] text-tc-subtle">[{ev.kind}]</span>
                      <span className="text-tc-text-2 truncate">{ev.message}</span>
                    </div>
                    <span className="font-mono text-[10px] text-tc-subtle tabular-nums">
                      {new Date(ev.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
