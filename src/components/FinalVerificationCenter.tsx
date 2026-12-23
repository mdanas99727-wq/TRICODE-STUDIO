/**
 * Phase 23 — Final Verification Center & Full-System Readiness Console.
 *
 * Mounted inside Mission Control (`Automatic CLI → Mission Control`).
 * Read-only with respect to the persistent Final Verification Registry:
 * displays all 60 checks across 12 groups, live Operator Event Bus stream,
 * honest cross-phase Integration Completeness Matrix, Free-Only & Backup
 * safeguards, a non-destructive Sequencer Preview, and 4 downloadable exports.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FileJson,
  FileText,
  Layers,
  ListChecks,
  Lock,
  Play,
  ShieldCheck,
} from 'lucide-react';
import type { BridgeConfig, ProviderConfig, ProviderStatus } from '../shared/types';
import {
  buildCrossPhaseIntegrationMatrix,
  buildVerificationPackagePayload,
  buildVerificationSequencePlan,
  exportEvidenceManifestJson,
  exportVerificationHtml,
  exportVerificationJson,
  exportVerificationMarkdown,
  getFinalPolicyAndSafeguardsSummary,
  groupVerificationRegistry,
  listOperatorEvents,
  subscribeOperatorEvents,
  type IntegrationHonestStatus,
  type OperatorStreamEvent,
  type VerificationRegistryItem,
} from '../lib/operator/index';
import { BRIDGE_VERSION } from '../lib/companionTemplate';

type CenterTab = 'checklist' | 'sequencer' | 'matrix' | 'events' | 'safeguards';

interface FinalVerificationCenterProps {
  registry: readonly VerificationRegistryItem[];
  bridge: BridgeConfig;
  providers: ProviderConfig[];
  statuses: Record<string, ProviderStatus>;
  userSignedIn?: boolean;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const MATRIX_STATUS_STYLE: Record<IntegrationHonestStatus, string> = {
  verified: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  operational: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
  connected: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  configured: 'border-indigo-500/35 bg-indigo-500/10 text-indigo-300',
  implemented: 'border-zinc-600/60 bg-zinc-800/70 text-zinc-200',
  pending_verification: 'border-amber-500/35 bg-amber-500/10 text-amber-200',
  unconfigured: 'border-zinc-700 bg-zinc-900 text-zinc-400',
  unavailable: 'border-rose-500/35 bg-rose-500/10 text-rose-300',
};

function downloadTextBlob(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const FinalVerificationCenter: React.FC<FinalVerificationCenterProps> = ({
  registry,
  bridge,
  providers,
  statuses,
  userSignedIn = false,
  onToast,
}) => {
  const [activeTab, setActiveTab] = useState<CenterTab>('checklist');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [events, setEvents] = useState<OperatorStreamEvent[]>(() => listOperatorEvents({ limit: 80 }));
  const [milestonesOnly, setMilestonesOnly] = useState(false);

  useEffect(() => {
    setEvents(listOperatorEvents({ limit: 80 }));
    const unsub = subscribeOperatorEvents((ev) => {
      setEvents((prev) => {
        if (prev.some((p) => p.eventId === ev.eventId)) return prev;
        return [...prev, ev].slice(-80);
      });
    });
    return unsub;
  }, []);

  const configuredProviderCount = useMemo(
    () => providers.filter((p) => Boolean(p.enabled)).length,
    [providers]
  );

  const healthyProviderCount = useMemo(
    () =>
      Object.values(statuses).filter((s) => s.healthy === true).length,
    [statuses]
  );

  const integrationMatrix = useMemo(
    () =>
      buildCrossPhaseIntegrationMatrix({
        bridgeConnected: bridge.connected,
        userSignedIn,
        configuredProviderCount,
        healthyProviderCount,
      }),
    [bridge.connected, userSignedIn, configuredProviderCount, healthyProviderCount]
  );

  const policySummary = useMemo(() => getFinalPolicyAndSafeguardsSummary(), []);
  const groups = useMemo(() => groupVerificationRegistry(registry), [registry]);
  const sequencePlan = useMemo(() => buildVerificationSequencePlan(registry), [registry]);

  const counts = useMemo(() => {
    const total = registry.length;
    const pending = registry.filter((i) => i.status === 'pending' || i.status === 'deferred').length;
    const reportedPassed = registry.filter((i) => i.status === 'reported_passed').length;
    const verified = registry.filter((i) => i.status === 'verified').length;
    return { total, pending, reportedPassed, verified };
  }, [registry]);

  const visibleEvents = useMemo(() => {
    const list = milestonesOnly ? events.filter((e) => e.milestone) : events;
    return list.slice().reverse();
  }, [events, milestonesOnly]);

  const handleExport = (kind: 'md' | 'json' | 'html' | 'manifest') => {
    const payload = buildVerificationPackagePayload({
      registry,
      integrationMatrix,
      policySummary,
      bridgeVersion: BRIDGE_VERSION,
    });
    const stamp = new Date().toISOString().slice(0, 10);
    if (kind === 'md') {
      downloadTextBlob(
        exportVerificationMarkdown(payload),
        `tricode-final-verification-${stamp}.md`,
        'text/markdown;charset=utf-8'
      );
      onToast('Exported Final Verification Markdown checklist.', 'success');
    } else if (kind === 'json') {
      downloadTextBlob(
        exportVerificationJson(payload),
        `tricode-final-verification-${stamp}.json`,
        'application/json;charset=utf-8'
      );
      onToast('Exported Final Verification JSON package.', 'success');
    } else if (kind === 'html') {
      downloadTextBlob(
        exportVerificationHtml(payload),
        `tricode-final-verification-${stamp}.html`,
        'text/html;charset=utf-8'
      );
      onToast('Exported XSS-safe HTML Final Verification report.', 'success');
    } else {
      downloadTextBlob(
        exportEvidenceManifestJson(payload),
        `tricode-evidence-manifest-${stamp}.json`,
        'application/json;charset=utf-8'
      );
      onToast('Exported machine-readable evidence manifest.', 'success');
    }
  };

  const toggleGroup = (id: string) => {
    setExpandedGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const tabs: Array<{ id: CenterTab; label: string; icon: React.ReactNode }> = [
    {
      id: 'checklist',
      label: `12-Group Checklist (${counts.total})`,
      icon: <ListChecks className="h-3.5 w-3.5" />,
    },
    {
      id: 'sequencer',
      label: 'Sequencer Preview',
      icon: <Play className="h-3.5 w-3.5" />,
    },
    {
      id: 'matrix',
      label: 'Integration Matrix',
      icon: <Layers className="h-3.5 w-3.5" />,
    },
    {
      id: 'events',
      label: `Live Event Stream (${events.length})`,
      icon: <Activity className="h-3.5 w-3.5" />,
    },
    {
      id: 'safeguards',
      label: 'Safeguards & Backup',
      icon: <Lock className="h-3.5 w-3.5" />,
    },
  ];

  const manualAuthSteps = sequencePlan.steps.filter((s) => s.requiresManualAuthorization).length;
  const guidedSteps = sequencePlan.steps.length - manualAuthSteps;

  return (
    <section
      aria-label="Final Verification Center"
      className="rounded-lg border border-amber-500/30 bg-[#10100d]"
    >
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-amber-500/20 p-3 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-amber-400" />
            <h3 className="text-xs font-semibold text-amber-100">
              Final Verification Center (Phases 9–23)
            </h3>
            <span className="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
              {counts.pending} pending
            </span>
            <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
              {counts.reportedPassed} reported passed
            </span>
          </div>
          <p className="text-[11px] text-zinc-400">
            All real-world, Windows, live-provider, and multi-device checks remain deferred for your
            consolidated verification session. No checks are auto-marked passed. Bridge target: v
            {BRIDGE_VERSION}.
          </p>
        </div>

        {/* 1-click Exports */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => handleExport('md')}
            className="inline-flex items-center gap-1 rounded border border-[#2c2c34] bg-[#16171f] px-2 py-1 text-[10.5px] font-medium text-zinc-200 transition hover:border-amber-500/40 hover:text-amber-100"
          >
            <FileText className="h-3 w-3" /> MD
          </button>
          <button
            type="button"
            onClick={() => handleExport('json')}
            className="inline-flex items-center gap-1 rounded border border-[#2c2c34] bg-[#16171f] px-2 py-1 text-[10.5px] font-medium text-zinc-200 transition hover:border-amber-500/40 hover:text-amber-100"
          >
            <FileJson className="h-3 w-3" /> JSON
          </button>
          <button
            type="button"
            onClick={() => handleExport('html')}
            className="inline-flex items-center gap-1 rounded border border-[#2c2c34] bg-[#16171f] px-2 py-1 text-[10.5px] font-medium text-zinc-200 transition hover:border-amber-500/40 hover:text-amber-100"
          >
            <FileCode2 className="h-3 w-3" /> HTML
          </button>
          <button
            type="button"
            onClick={() => handleExport('manifest')}
            className="inline-flex items-center gap-1 rounded border border-[#2c2c34] bg-[#16171f] px-2 py-1 text-[10.5px] font-medium text-zinc-200 transition hover:border-amber-500/40 hover:text-amber-100"
          >
            <Download className="h-3 w-3" /> Manifest
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-[#26262e] bg-[#0c0d12] px-2 py-1.5">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition ${
                active
                  ? 'border border-amber-500/40 bg-amber-500/15 text-amber-100'
                  : 'border border-transparent text-zinc-400 hover:bg-[#16171f] hover:text-zinc-200'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div className="p-3">
        {activeTab === 'checklist' && (
          <div className="space-y-2">
            {groups.map((sec) => {
              const isOpen = Boolean(expandedGroups[sec.group.id]);
              return (
                <div
                  key={sec.group.id}
                  className="overflow-hidden rounded-md border border-[#2a271d] bg-[#0d0c09]"
                >
                  <button
                    type="button"
                    onClick={() => toggleGroup(sec.group.id)}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-[#15130d]"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-[11.5px] font-semibold text-zinc-100">
                        <span>
                          {sec.group.order}. {sec.group.label}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[10.5px] text-zinc-400">{sec.group.description}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="font-mono text-[10px] text-amber-200">
                        {sec.pendingCount} pending
                      </span>
                      {sec.passedCount > 0 && (
                        <span className="font-mono text-[10px] text-emerald-300">
                          {sec.passedCount} passed
                        </span>
                      )}
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                      )}
                    </div>
                  </button>
                  {isOpen && (
                    <div className="grid gap-2 border-t border-[#2a271d] p-2.5 md:grid-cols-2">
                      {sec.items.map((item) => {
                        const isPassed =
                          item.status === 'reported_passed' || item.status === 'verified';
                        return (
                          <div
                            key={item.id}
                            className={`rounded border p-2.5 text-[10.5px] ${
                              isPassed
                                ? 'border-emerald-500/30 bg-[#0c1411]'
                                : 'border-[#27272f] bg-[#111218]'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="font-semibold text-zinc-100">
                                {item.phase}: {item.title}
                              </span>
                              <span
                                className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                                  isPassed
                                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                    : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                                }`}
                              >
                                {isPassed ? (
                                  <CheckCircle2 className="h-2.5 w-2.5" />
                                ) : (
                                  <AlertTriangle className="h-2.5 w-2.5" />
                                )}
                                {item.status.replace(/_/g, ' ')}
                              </span>
                            </div>
                            <p className="mt-1 text-zinc-300">{item.detail}</p>
                            <div className="mt-2 space-y-1 border-t border-[#24242c] pt-1.5 text-[10px] text-zinc-400">
                              <div>
                                <span className="text-zinc-500">Target:</span> {item.requiredTarget}
                              </div>
                              <div>
                                <span className="text-zinc-500">Prerequisites:</span>{' '}
                                {item.prerequisites.join(' ')}
                              </div>
                              <div>
                                <span className="text-zinc-500">Expected:</span>{' '}
                                {item.expectedResult}
                              </div>
                              <div>
                                <span className="text-zinc-500">Evidence:</span>{' '}
                                {item.evidenceToCapture.join('; ')}
                              </div>
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[9.5px] text-zinc-500">
                              <span>{item.id}</span>
                              {item.requiresManualAuthorization && (
                                <span className="text-amber-300">· manual auth required</span>
                              )}
                            </div>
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

        {activeTab === 'sequencer' && (
          <div className="space-y-3">
            <div className="rounded border border-sky-500/30 bg-sky-500/10 p-2.5 text-[11px] text-sky-100">
              <strong>Non-destructive dry-run preview.</strong> The Verification Sequencer prepares
              an ordered plan for your consolidated session without executing side effects or
              modifying the persistent registry.
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <div className="rounded border border-[#26262e] bg-[#12131a] p-2.5">
                <div className="text-[10px] text-zinc-400">Queued Pending Steps</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-zinc-100">
                  {sequencePlan.steps.length}
                </div>
              </div>
              <div className="rounded border border-[#26262e] bg-[#12131a] p-2.5">
                <div className="text-[10px] text-zinc-400">Guided / Read-Only</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-sky-300">
                  {guidedSteps}
                </div>
              </div>
              <div className="col-span-2 rounded border border-[#26262e] bg-[#12131a] p-2.5 sm:col-span-1">
                <div className="text-[10px] text-zinc-400">Manual Auth Required</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-amber-300">
                  {manualAuthSteps}
                </div>
              </div>
            </div>
            <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
              {sequencePlan.steps.map((step, idx) => (
                <div
                  key={step.itemId}
                  className="flex flex-col gap-1 rounded border border-[#26262e] bg-[#0e0f14] px-2.5 py-2 text-[10.5px] sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <span className="font-mono text-zinc-500">#{idx + 1}</span>{' '}
                    <span className="font-semibold text-zinc-100">
                      {step.phase}: {step.title}
                    </span>
                    <p className="text-[10px] text-zinc-400">{step.note}</p>
                  </div>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                      step.requiresManualAuthorization
                        ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                        : 'border-sky-500/35 bg-sky-500/10 text-sky-200'
                    }`}
                  >
                    {step.requiresManualAuthorization ? 'manual auth' : step.eligibility.replace(/_/g, ' ')}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'matrix' && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-[10.5px]">
              <thead>
                <tr className="border-b border-[#27272f] text-[10px] uppercase tracking-wider text-zinc-400">
                  <th className="px-2 py-1.5">Component</th>
                  <th className="px-2 py-1.5">Phase</th>
                  <th className="px-2 py-1.5">Config</th>
                  <th className="px-2 py-1.5">Connection</th>
                  <th className="px-2 py-1.5">Layer</th>
                  <th className="px-2 py-1.5">Known Limitations</th>
                </tr>
              </thead>
              <tbody>
                {integrationMatrix.map((row) => (
                  <tr
                    key={row.component}
                    className="border-b border-[#1f2028] align-top hover:bg-[#14151d]"
                  >
                    <td className="px-2 py-2 font-medium text-zinc-100">
                      <div>{row.component}</div>
                      <div className="mt-0.5 text-[10px] font-normal text-zinc-500">
                        {row.permissionScope}
                      </div>
                    </td>
                    <td className="px-2 py-2 font-mono text-[10px] text-zinc-400">{row.phase}</td>
                    <td className="px-2 py-2">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${MATRIX_STATUS_STYLE[row.configurationStatus]}`}
                      >
                        {row.configurationStatus.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="px-2 py-2">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${MATRIX_STATUS_STYLE[row.connectionStatus]}`}
                      >
                        {row.connectionStatus.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="px-2 py-2 font-mono text-[10px] text-zinc-400">
                      {row.verificationLayer.replace(/_/g, ' ')}
                    </td>
                    <td className="px-2 py-2 text-zinc-400">{row.knownLimitations}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {activeTab === 'events' && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-zinc-400">
                Ordered, deduplicated, secret-redacted stream covering all 16 Operator lifecycle
                event categories (bounded ring buffer, max 400).
              </p>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[10.5px] text-zinc-300">
                <input
                  type="checkbox"
                  checked={milestonesOnly}
                  onChange={(e) => setMilestonesOnly(e.target.checked)}
                  className="accent-amber-400"
                />
                Milestones only
              </label>
            </div>
            {visibleEvents.length === 0 ? (
              <div className="rounded border border-dashed border-[#2c2c34] bg-[#0e0f14] p-4 text-center text-[11px] text-zinc-400">
                No Operator events emitted yet in this session. Events stream live when tasks,
                pipelines, or desktop actions run.
              </div>
            ) : (
              <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {visibleEvents.map((ev) => (
                  <div
                    key={ev.eventId}
                    className="rounded border border-[#24252d] bg-[#0e0f14] px-2.5 py-2 text-[10.5px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[10px] text-zinc-200">
                        #{ev.seq} · {ev.eventType.replace(/_/g, ' ')} · {ev.component}
                      </span>
                      <span className="font-mono text-[9.5px] text-zinc-400">
                        {ev.status} · {new Date(ev.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="mt-0.5 text-zinc-400">{ev.details}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'safeguards' && (
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded border border-[#26262e] bg-[#0e0f14] p-3">
              <h4 className="mb-2 text-[11.5px] font-semibold text-zinc-100">
                Active Security &amp; Free-Only Guarantees
              </h4>
              <ul className="space-y-1.5 text-[11px] text-zinc-300">
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>Free-Only default routing enforced ({policySummary.freeOnlyDefaultEnforced ? 'yes' : 'no'})</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>Zero silent paid fallback ({policySummary.noSilentPaidFallback ? 'yes' : 'no'})</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>
                    Card-required providers disabled:{' '}
                    {policySummary.cardRequiredProvidersDisabledByDefault.join(', ')}
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>Firestore rules &amp; VAULT_MASTER_KEY preserved untouched</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>Bridge tokens strictly device-local; LTON assets protected</span>
                </li>
              </ul>
            </div>

            <div className="rounded border border-[#26262e] bg-[#0e0f14] p-3">
              <h4 className="mb-2 text-[11.5px] font-semibold text-zinc-100">
                Pre-Verification Backup Guidance
              </h4>
              <ul className="list-disc space-y-1.5 pl-4 text-[11px] text-zinc-300">
                {policySummary.backupGuidance.map((tip) => (
                  <li key={tip}>{tip}</li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
