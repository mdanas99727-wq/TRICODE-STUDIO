/**
 * Phase 23–24 — Final Verification Center & Interactive Verification Runner.
 *
 * Mounted inside Mission Control (`Automatic CLI → Mission Control`).
 * - Strictly preserves FINAL_VERIFICATION_REGISTRY as an immutable baseline.
 * - Stores session-only outcomes, redacted evidence notes, optional checksums,
 *   and explicit manual authorizations in an isolated localStorage overlay.
 * - Keeps the Dry-Run Preview available as a separate planning view.
 * - Never executes Windows UIA, filesystem edits, deployments, paid API calls,
 *   or credential operations automatically.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  FileCode2,
  FileJson,
  FileText,
  Layers,
  ListChecks,
  Lock,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  Sparkles,
  StepForward,
  X,
  XCircle,
} from 'lucide-react';
import type { BridgeConfig, ProviderConfig, ProviderStatus } from '../shared/types';
import {
  authorizeManualCheck,
  buildCrossPhaseIntegrationMatrix,
  buildVerificationPackagePayload,
  computeSequenceEligibilityCounts,
  enrichVerificationItem,
  exportEvidenceManifestJson,
  exportVerificationHtml,
  exportVerificationJson,
  exportVerificationMarkdown,
  getFinalPolicyAndSafeguardsSummary,
  groupVerificationRegistry,
  listOperatorEvents,
  loadVerificationSessionDraft,
  prepareNextEligibleCheck,
  recordSequenceCheckResult,
  resetVerificationSessionDraft,
  saveVerificationSessionDraft,
  startVerificationSession,
  subscribeOperatorEvents,
  type IntegrationHonestStatus,
  type OperatorStreamEvent,
  type VerificationRegistryItem,
  type VerificationSequenceSession,
} from '../lib/operator/index';
import { BRIDGE_VERSION } from '../lib/companionTemplate';

type CenterTab = 'checklist' | 'sequencer' | 'matrix' | 'events' | 'safeguards';
type SequencerSubView = 'runner' | 'preview';

interface FinalVerificationCenterProps {
  registry: readonly VerificationRegistryItem[];
  bridge: BridgeConfig;
  providers: ProviderConfig[];
  statuses: Record<string, ProviderStatus>;
  userSignedIn?: boolean;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const MATRIX_STATUS_STYLE: Record<IntegrationHonestStatus, string> = {
  verified: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  operational: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  connected: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  configured: 'border-indigo-500/35 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
  implemented: 'border-tc-border-strong/60 bg-tc-elevated/70 text-tc-text-2',
  pending_verification: 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200',
  unconfigured: 'border-tc-border bg-tc-surface text-tc-muted',
  unavailable: 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300',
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

function stepBadge(step: {
  eligibility: 'safe_read_only' | 'interactive_guided' | 'manual_authorized_only';
  actionState: string;
}): { label: string; cls: string } {
  if (step.actionState === 'passed_session') {
    return {
      label: 'session passed',
      cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    };
  }
  if (step.actionState === 'failed_session') {
    return {
      label: 'session failed',
      cls: 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300',
    };
  }
  if (step.actionState === 'skipped_manual') {
    return {
      label: 'skipped',
      cls: 'border-tc-border-strong bg-tc-elevated/80 text-tc-text-2',
    };
  }
  if (step.actionState === 'authorized_pending') {
    return {
      label: 'authorized · pending evidence',
      cls: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-800 dark:text-cyan-200',
    };
  }
  if (step.eligibility === 'manual_authorized_only') {
    return {
      label: 'manual auth required',
      cls: 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200',
    };
  }
  if (step.eligibility === 'safe_read_only') {
    return {
      label: 'safe read-only',
      cls: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200',
    };
  }
  return {
    label: 'interactive guided',
    cls: 'border-sky-500/35 bg-sky-500/10 text-sky-800 dark:text-sky-200',
  };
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
  const [sequencerView, setSequencerView] = useState<SequencerSubView>('runner');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [events, setEvents] = useState<OperatorStreamEvent[]>(() => listOperatorEvents({ limit: 80 }));
  const [milestonesOnly, setMilestonesOnly] = useState(false);

  // Isolated session overlay state (never mutates baseline registry prop)
  const [session, setSession] = useState<VerificationSequenceSession>(() =>
    loadVerificationSessionDraft(registry)
  );
  const [selectedStepId, setSelectedStepId] = useState<string | null>(
    () => loadVerificationSessionDraft(registry).steps[0]?.itemId || null
  );
  const [evidenceNote, setEvidenceNote] = useState('');
  const [artifactChecksum, setArtifactChecksum] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [authDialogStepId, setAuthDialogStepId] = useState<string | null>(null);
  const [authConfirmed, setAuthConfirmed] = useState(false);

  // Persist only the isolated sanitized overlay draft when changed
  useEffect(() => {
    saveVerificationSessionDraft(session);
  }, [session]);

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
    () => Object.values(statuses).filter((s) => s.healthy === true).length,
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
  const groups = useMemo(() => groupVerificationRegistry(registry, session), [registry, session]);
  const seqCounts = useMemo(() => computeSequenceEligibilityCounts(session.steps), [session.steps]);

  const counts = useMemo(() => {
    const total = registry.length;
    const pending = registry.filter((i) => i.status === 'pending' || i.status === 'deferred').length;
    const reportedPassed = registry.filter((i) => i.status === 'reported_passed').length;
    const verified = registry.filter((i) => i.status === 'verified').length;
    return { total, pending, reportedPassed, verified };
  }, [registry]);

  const selectedStep = useMemo(
    () => session.steps.find((s) => s.itemId === selectedStepId) || session.steps[0] || null,
    [session.steps, selectedStepId]
  );

  const selectedEnriched = useMemo(() => {
    if (!selectedStep) return null;
    const raw = registry.find((r) => r.id === selectedStep.itemId);
    return raw ? enrichVerificationItem(raw, session) : null;
  }, [registry, selectedStep, session]);

  const authDialogStep = useMemo(
    () => (authDialogStepId ? session.steps.find((s) => s.itemId === authDialogStepId) || null : null),
    [session.steps, authDialogStepId]
  );

  const isSelectedManualLocked = Boolean(
    selectedStep?.requiresManualAuthorization &&
      !(selectedStep.itemId in session.authorizedIds)
  );

  const visibleEvents = useMemo(() => {
    const list = milestonesOnly ? events.filter((e) => e.milestone) : events;
    return list.slice().reverse();
  }, [events, milestonesOnly]);

  const selectStep = (itemId: string) => {
    setSelectedStepId(itemId);
    setFormError(null);
    const existing = session.results[itemId];
    setEvidenceNote(existing?.evidenceNote || '');
    setArtifactChecksum(existing?.artifactChecksum || '');
  };

  const handleStartSession = () => {
    const next = startVerificationSession(session);
    setSession(next);
    const firstEligible = prepareNextEligibleCheck(next) || next.steps[0];
    if (firstEligible) selectStep(firstEligible.itemId);
    setSequencerView('runner');
    onToast('Interactive verification session started. Baseline registry remains untouched.', 'info');
  };

  const handleNextEligible = () => {
    const next = prepareNextEligibleCheck(session);
    if (!next) {
      onToast(
        'No unrecorded guided or authorized steps remain. Authorize a locked step or review skipped items.',
        'info'
      );
      return;
    }
    selectStep(next.itemId);
    setSequencerView('runner');
    onToast(`Selected next eligible step: ${next.phase} — ${next.title}`, 'info');
  };

  const handleRunSafeProbes = () => {
    // Strictly zero automated probes execute unless verified eligible checks exist.
    if (seqCounts.safeReadOnly === 0) {
      onToast(
        '0 pending checks qualify for automatic execution; all 59 require real-world or human evidence.',
        'info'
      );
    }
  };

  const openManualAuthDialog = (itemId: string) => {
    setAuthDialogStepId(itemId);
    setAuthConfirmed(false);
    setFormError(null);
  };

  const confirmManualAuthorization = () => {
    if (!authDialogStepId || !authConfirmed) return;
    try {
      const next = authorizeManualCheck(session, authDialogStepId);
      setSession(next);
      setAuthDialogStepId(null);
      setAuthConfirmed(false);
      onToast(
        'Manual authorization recorded. Execute the check yourself and enter real evidence to record Passed or Failed.',
        'info'
      );
    } catch (err) {
      setFormError((err as Error).message);
    }
  };

  const handleRecordOutcome = (outcome: 'passed' | 'failed' | 'skipped') => {
    if (!selectedStep) return;
    setFormError(null);
    try {
      const next = recordSequenceCheckResult(
        session,
        selectedStep.itemId,
        outcome,
        evidenceNote,
        { artifactChecksum: artifactChecksum || null }
      );
      setSession(next);
      if (outcome === 'skipped') {
        onToast(`Skipped ${selectedStep.itemId} for this session (no evidence invented).`, 'info');
      } else {
        onToast(
          `Recorded session ${outcome} for ${selectedStep.itemId}. Baseline registry remains unchanged.`,
          'success'
        );
      }
      const following = prepareNextEligibleCheck(next);
      if (following) {
        setSelectedStepId(following.itemId);
        const existing = next.results[following.itemId];
        setEvidenceNote(existing?.evidenceNote || '');
        setArtifactChecksum(existing?.artifactChecksum || '');
      }
    } catch (err) {
      const msg = (err as Error).message;
      setFormError(msg);
      onToast(msg, 'error');
    }
  };

  const handleResetSession = () => {
    const fresh = resetVerificationSessionDraft(registry);
    setSession(fresh);
    setSelectedStepId(fresh.steps[0]?.itemId || null);
    setEvidenceNote('');
    setArtifactChecksum('');
    setFormError(null);
    setAuthDialogStepId(null);
    setAuthConfirmed(false);
    onToast('Session draft cleared. Baseline registry and Phase 10 reported pass are intact.', 'info');
  };

  const handleExport = (kind: 'md' | 'json' | 'html' | 'manifest') => {
    const payload = buildVerificationPackagePayload({
      registry,
      integrationMatrix,
      policySummary,
      bridgeVersion: BRIDGE_VERSION,
      session,
    });
    const stamp = new Date().toISOString().slice(0, 10);
    if (kind === 'md') {
      downloadTextBlob(
        exportVerificationMarkdown(payload),
        `tricode-final-verification-${stamp}.md`,
        'text/markdown;charset=utf-8'
      );
      onToast('Exported Final Verification Markdown checklist (with session overlay).', 'success');
    } else if (kind === 'json') {
      downloadTextBlob(
        exportVerificationJson(payload),
        `tricode-final-verification-${stamp}.json`,
        'application/json;charset=utf-8'
      );
      onToast('Exported Final Verification JSON package (with session overlay).', 'success');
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
      label: 'Verification Sequencer',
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

  const sessionTotalRecorded =
    seqCounts.passedSession + seqCounts.failedSession + seqCounts.skippedSession;

  return (
    <section
      aria-label="Final Verification Center"
      className="rounded-lg border border-amber-500/30 bg-tc-panel"
    >
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-amber-500/20 p-3 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
            <h3 className="text-xs font-semibold text-amber-800 dark:text-amber-100">
              Final Verification Center (Phases 9–23)
            </h3>
            <span className="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-800 dark:text-amber-200">
              {counts.pending} baseline pending
            </span>
            <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
              {counts.reportedPassed} reported passed
            </span>
            {sessionTotalRecorded > 0 && (
              <span className="rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-800 dark:text-sky-200">
                {sessionTotalRecorded} session recorded
              </span>
            )}
          </div>
          <p className="text-[11px] text-tc-muted">
            Baseline statuses stay immutable. Session outcomes are saved in an isolated browser
            draft overlay and never auto-mark deferred checks verified. Bridge target: v
            {BRIDGE_VERSION}.
          </p>
        </div>

        {/* 1-click Exports */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => handleExport('md')}
            className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] font-medium text-tc-text-2 transition hover:border-amber-500/40 hover:text-amber-100"
          >
            <FileText className="h-3 w-3" /> MD
          </button>
          <button
            type="button"
            onClick={() => handleExport('json')}
            className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] font-medium text-tc-text-2 transition hover:border-amber-500/40 hover:text-amber-100"
          >
            <FileJson className="h-3 w-3" /> JSON
          </button>
          <button
            type="button"
            onClick={() => handleExport('html')}
            className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] font-medium text-tc-text-2 transition hover:border-amber-500/40 hover:text-amber-100"
          >
            <FileCode2 className="h-3 w-3" /> HTML
          </button>
          <button
            type="button"
            onClick={() => handleExport('manifest')}
            className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] font-medium text-tc-text-2 transition hover:border-amber-500/40 hover:text-amber-100"
          >
            <Download className="h-3 w-3" /> Manifest
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-tc-border bg-tc-panel px-2 py-1.5">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition ${
                active
                  ? 'border border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-100'
                  : 'border border-transparent text-tc-muted hover:bg-tc-surface hover:text-tc-text-2'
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
                  className="overflow-hidden rounded-md border border-tc-border bg-tc-panel"
                >
                  <button
                    type="button"
                    onClick={() => toggleGroup(sec.group.id)}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-tc-surface"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-[11.5px] font-semibold text-tc-text">
                        <span>
                          {sec.group.order}. {sec.group.label}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[10.5px] text-tc-muted">{sec.group.description}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="font-mono text-[10px] text-amber-800 dark:text-amber-200">
                        {sec.pendingCount} pending
                      </span>
                      {sec.passedCount > 0 && (
                        <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                          {sec.passedCount} passed
                        </span>
                      )}
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 text-tc-muted" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-tc-muted" />
                      )}
                    </div>
                  </button>
                  {isOpen && (
                    <div className="grid gap-2 border-t border-tc-border p-2.5 md:grid-cols-2">
                      {sec.items.map((item) => {
                        const isPassed =
                          item.baselineStatus === 'reported_passed' || item.baselineStatus === 'verified';
                        return (
                          <div
                            key={item.id}
                            className={`rounded border p-2.5 text-[10.5px] ${
                              isPassed
                                ? 'border-emerald-500/30 bg-tc-surface'
                                : 'border-tc-border bg-tc-surface'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="font-semibold text-tc-text">
                                {item.phase}: {item.title}
                              </span>
                              <span
                                className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                                  isPassed
                                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                    : 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                                }`}
                              >
                                {isPassed ? (
                                  <CheckCircle2 className="h-2.5 w-2.5" />
                                ) : (
                                  <AlertTriangle className="h-2.5 w-2.5" />
                                )}
                                {item.baselineStatus.replace(/_/g, ' ')}
                              </span>
                            </div>
                            <p className="mt-1 text-tc-text-2">{item.detail}</p>
                            {item.sessionStatus && (
                              <div className="mt-1.5 rounded border border-sky-500/25 bg-sky-500/10 px-2 py-1 text-[10px] text-sky-800 dark:text-sky-100">
                                Session draft: <strong>{item.sessionStatus}</strong>
                                {item.evidenceNote ? ` — ${item.evidenceNote}` : ''}
                              </div>
                            )}
                            <div className="mt-2 space-y-1 border-t border-tc-border pt-1.5 text-[10px] text-tc-muted">
                              <div>
                                <span className="text-tc-subtle">Eligibility:</span>{' '}
                                {item.automationEligibility.replace(/_/g, ' ')}
                              </div>
                              <div>
                                <span className="text-tc-subtle">Target:</span> {item.requiredTarget}
                              </div>
                              <div>
                                <span className="text-tc-subtle">Prerequisites:</span>{' '}
                                {item.prerequisites.join(' ')}
                              </div>
                              <div>
                                <span className="text-tc-subtle">Expected:</span>{' '}
                                {item.expectedResult}
                              </div>
                              <div>
                                <span className="text-tc-subtle">Evidence:</span>{' '}
                                {item.evidenceToCapture.join('; ')}
                              </div>
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[9.5px] text-tc-subtle">
                              <span>{item.id}</span>
                              {item.requiresManualAuthorization && (
                                <span className="text-amber-700 dark:text-amber-300">· manual auth required</span>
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
            {/* Toolbar */}
            <div className="flex flex-col gap-2 rounded border border-tc-border bg-tc-panel p-2.5 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSequencerView('runner')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10.5px] font-medium ${
                    sequencerView === 'runner'
                      ? 'border border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-100'
                      : 'border border-tc-border text-tc-muted hover:text-tc-text-2'
                  }`}
                >
                  <Play className="h-3 w-3" /> Interactive Runner
                </button>
                <button
                  type="button"
                  onClick={() => setSequencerView('preview')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10.5px] font-medium ${
                    sequencerView === 'preview'
                      ? 'border border-sky-500/40 bg-sky-500/15 text-sky-800 dark:text-sky-100'
                      : 'border border-tc-border text-tc-muted hover:text-tc-text-2'
                  }`}
                >
                  <Eye className="h-3 w-3" /> Dry-Run Preview
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleStartSession}
                  className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[10.5px] font-medium text-emerald-800 dark:text-emerald-200 transition hover:bg-emerald-500/25"
                >
                  <Play className="h-3 w-3" /> {session.started ? 'Resume Session' : 'Start Session'}
                </button>
                <button
                  type="button"
                  onClick={handleNextEligible}
                  className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[10.5px] font-medium text-sky-800 dark:text-sky-200 transition hover:bg-sky-500/25"
                >
                  <StepForward className="h-3 w-3" /> Next Eligible Step
                </button>
                <button
                  type="button"
                  onClick={handleRunSafeProbes}
                  disabled={seqCounts.safeReadOnly === 0}
                  title="No deferred real-world check qualifies for automatic completion without Windows, live providers, or human inspection."
                  className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[10.5px] font-medium text-tc-text-2 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Sparkles className="h-3 w-3" /> Run Safe Read-Only Checks ({seqCounts.safeReadOnly})
                </button>
                <button
                  type="button"
                  onClick={handleResetSession}
                  className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[10.5px] font-medium text-tc-text-2 transition hover:border-rose-500/40 hover:text-rose-200"
                >
                  <RotateCcw className="h-3 w-3" /> Reset Session Draft
                </button>
              </div>
            </div>

            {/* KPI Cards — derived strictly from step.eligibility so counts ALWAYS match badges */}
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <div className="rounded border border-tc-border bg-tc-surface p-2.5">
                <div className="text-[10px] text-tc-muted">Queued Pending Steps</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-tc-text">
                  {seqCounts.total}
                </div>
              </div>
              <div className="rounded border border-tc-border bg-tc-surface p-2.5">
                <div className="text-[10px] text-tc-muted">Safe / Read-Only</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                  {seqCounts.safeReadOnly}
                </div>
              </div>
              <div className="rounded border border-tc-border bg-tc-surface p-2.5">
                <div className="text-[10px] text-tc-muted">Interactive Guided</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-sky-700 dark:text-sky-300">
                  {seqCounts.interactiveGuided}
                </div>
              </div>
              <div className="rounded border border-tc-border bg-tc-surface p-2.5">
                <div className="text-[10px] text-tc-muted">Manual Auth Required</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-amber-700 dark:text-amber-300">
                  {seqCounts.manualAuthorizedOnly}
                </div>
              </div>
            </div>

            {sequencerView === 'preview' ? (
              <div className="space-y-2.5">
                <div className="rounded border border-sky-500/30 bg-sky-500/10 p-2.5 text-[11px] text-sky-800 dark:text-sky-100">
                  <strong>Non-destructive dry-run planning view.</strong> Shows all{' '}
                  {seqCounts.total} pending checks in execution order with explicit per-check
                  eligibility metadata. Click any item to inspect or open it in the Interactive
                  Runner.
                </div>
                <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
                  {session.steps.map((step, idx) => {
                    const badge = stepBadge(step);
                    return (
                      <button
                        key={step.itemId}
                        type="button"
                        onClick={() => {
                          selectStep(step.itemId);
                          setSequencerView('runner');
                        }}
                        className="flex w-full flex-col gap-1 rounded border border-tc-border bg-tc-panel px-2.5 py-2 text-left text-[10.5px] transition hover:border-amber-500/40 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <span className="font-mono text-tc-subtle">#{idx + 1}</span>{' '}
                          <span className="font-semibold text-tc-text">
                            {step.phase}: {step.title}
                          </span>
                          <p className="text-[10px] text-tc-muted">{step.classificationReason}</p>
                        </div>
                        <span
                          className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="grid gap-3 lg:grid-cols-12">
                {/* Selectable Step Queue */}
                <div className="max-h-[460px] space-y-1.5 overflow-y-auto pr-1 lg:col-span-5">
                  {session.steps.map((step, idx) => {
                    const isSelected = selectedStep?.itemId === step.itemId;
                    const badge = stepBadge(step);
                    return (
                      <button
                        key={step.itemId}
                        type="button"
                        onClick={() => selectStep(step.itemId)}
                        className={`flex w-full flex-col gap-1 rounded border px-2.5 py-2 text-left text-[10.5px] transition ${
                          isSelected
                            ? 'border-amber-500/60 bg-amber-500/10'
                            : 'border-tc-border bg-tc-panel hover:border-tc-border-strong/60'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-semibold text-tc-text">
                            <span className="font-mono text-tc-subtle">#{idx + 1}</span>{' '}
                            {step.phase}: {step.title}
                          </span>
                          <span
                            className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <div className="font-mono text-[9.5px] text-tc-subtle">{step.itemId}</div>
                      </button>
                    );
                  })}
                </div>

                {/* Selected Check Detail & Action Panel */}
                <div className="rounded-md border border-tc-border bg-tc-panel p-3 lg:col-span-7">
                  {!selectedStep || !selectedEnriched ? (
                    <p className="text-xs text-tc-muted">
                      Select any queued check on the left to inspect its procedure and record
                      session evidence.
                    </p>
                  ) : (
                    <div className="space-y-3 text-[11px]">
                      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-tc-border pb-2.5">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h4 className="text-xs font-semibold text-tc-text">
                              {selectedEnriched.phase}: {selectedEnriched.objective}
                            </h4>
                          </div>
                          <p className="mt-0.5 font-mono text-[10px] text-tc-subtle">
                            {selectedEnriched.id} · Group: {selectedEnriched.groupLabel}
                          </p>
                        </div>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${stepBadge(selectedStep).cls}`}
                        >
                          {stepBadge(selectedStep).label}
                        </span>
                      </div>

                      <div className="grid gap-2 text-[10.5px] sm:grid-cols-2">
                        <div className="rounded border border-tc-border bg-tc-surface p-2">
                          <div className="text-[10px] text-tc-subtle">Baseline Status (immutable)</div>
                          <div className="mt-0.5 font-mono font-medium text-amber-800 dark:text-amber-200">
                            {selectedEnriched.baselineStatus}
                          </div>
                        </div>
                        <div className="rounded border border-tc-border bg-tc-surface p-2">
                          <div className="text-[10px] text-tc-subtle">Session Overlay Status</div>
                          <div className="mt-0.5 font-mono font-medium text-sky-800 dark:text-sky-200">
                            {selectedEnriched.sessionStatus ?? 'not recorded'}
                          </div>
                        </div>
                      </div>

                      <div className="space-y-1.5 text-[10.5px] text-tc-text-2">
                        <div>
                          <span className="font-semibold text-tc-text-2">Target:</span>{' '}
                          {selectedEnriched.requiredTarget}
                        </div>
                        <div>
                          <span className="font-semibold text-tc-text-2">Prerequisites:</span>
                          <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-tc-muted">
                            {selectedEnriched.prerequisites.map((p) => (
                              <li key={p}>{p}</li>
                            ))}
                          </ul>
                        </div>
                        <div>
                          <span className="font-semibold text-tc-text-2">Procedure:</span>
                          <ol className="mt-0.5 list-decimal space-y-0.5 pl-4 text-tc-muted">
                            {selectedEnriched.procedure.map((p) => (
                              <li key={p}>{p}</li>
                            ))}
                          </ol>
                        </div>
                        <div>
                          <span className="font-semibold text-tc-text-2">Expected Result:</span>{' '}
                          <span className="text-tc-muted">{selectedEnriched.expectedResult}</span>
                        </div>
                        <div>
                          <span className="font-semibold text-tc-text-2">Safety Precautions:</span>
                          <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-amber-800 dark:text-amber-200/80">
                            {selectedEnriched.safetyPrecautions.map((s) => (
                              <li key={s}>{s}</li>
                            ))}
                          </ul>
                        </div>
                        <div>
                          <span className="font-semibold text-tc-text-2">Required Evidence:</span>{' '}
                          <span className="text-tc-muted">
                            {selectedEnriched.evidenceToCapture.join('; ')}
                          </span>
                        </div>
                        <div className="text-[10px] text-tc-subtle">
                          Classification: {selectedEnriched.classificationReason}
                        </div>
                      </div>

                      {/* Manual Authorization Gate */}
                      {selectedStep.requiresManualAuthorization && (
                        <div
                          className={`rounded border p-2.5 text-[10.5px] ${
                            isSelectedManualLocked
                              ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-100'
                              : 'border-cyan-500/35 bg-cyan-500/10 text-cyan-800 dark:text-cyan-100'
                          }`}
                        >
                          {isSelectedManualLocked ? (
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                              <div className="flex items-start gap-2">
                                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
                                <span>
                                  <strong>Locked — Manual Authorization Required.</strong> Passing
                                  or failing this check stays blocked until you explicitly confirm
                                  authorization. Authorization alone does not mark it passed.
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => openManualAuthDialog(selectedStep.itemId)}
                                className="shrink-0 rounded border border-amber-400/50 bg-amber-500/20 px-2.5 py-1 text-[10.5px] font-medium text-amber-800 dark:text-amber-100 transition hover:bg-amber-500/30"
                              >
                                Request Authorization
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-cyan-700 dark:text-cyan-300" />
                              <span>
                                Authorized at{' '}
                                {new Date(session.authorizedIds[selectedStep.itemId]).toLocaleString()}.
                                Run the check externally and record real sanitized evidence below.
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Evidence Recording Form */}
                      <div className="space-y-2 border-t border-tc-border pt-2.5">
                        <label className="block space-y-1">
                          <span className="text-[10.5px] font-medium text-tc-text-2">
                            Sanitized Evidence Note (required for Passed / Failed; secrets redacted)
                          </span>
                          <textarea
                            rows={2}
                            value={evidenceNote}
                            onChange={(e) => {
                              setEvidenceNote(e.target.value);
                              setFormError(null);
                            }}
                            placeholder="Enter timestamped observation or sanitized output summary (never paste API keys or Bridge tokens)..."
                            className="w-full rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px] text-tc-text placeholder:text-tc-subtle focus:border-amber-500/50 focus:outline-none"
                          />
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[10.5px] font-medium text-tc-text-2">
                            Optional Artifact Checksum (SHA-256)
                          </span>
                          <input
                            type="text"
                            value={artifactChecksum}
                            onChange={(e) => setArtifactChecksum(e.target.value)}
                            placeholder="Optional checksum for exported artifact or screenshot"
                            className="w-full rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[11px] font-mono text-tc-text placeholder:text-tc-subtle focus:border-amber-500/50 focus:outline-none"
                          />
                        </label>

                        {formError && (
                          <div
                            role="alert"
                            className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[10.5px] text-rose-800 dark:text-rose-200"
                          >
                            {formError}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => handleRecordOutcome('passed')}
                            disabled={isSelectedManualLocked}
                            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-[10.5px] font-medium text-emerald-800 dark:text-emerald-200 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Mark Passed (Session)
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRecordOutcome('failed')}
                            disabled={isSelectedManualLocked}
                            className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2.5 py-1.5 text-[10.5px] font-medium text-rose-800 dark:text-rose-200 transition hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <XCircle className="h-3.5 w-3.5" /> Mark Failed (Session)
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRecordOutcome('skipped')}
                            className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[10.5px] font-medium text-tc-text-2 transition hover:border-tc-border-strong"
                          >
                            <SkipForward className="h-3.5 w-3.5" /> Skip Step
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'matrix' && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-[10.5px]">
              <thead>
                <tr className="border-b border-tc-border text-[10px] uppercase tracking-wider text-tc-muted">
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
                    className="border-b border-tc-border align-top hover:bg-tc-surface"
                  >
                    <td className="px-2 py-2 font-medium text-tc-text">
                      <div>{row.component}</div>
                      <div className="mt-0.5 text-[10px] font-normal text-tc-subtle">
                        {row.permissionScope}
                      </div>
                    </td>
                    <td className="px-2 py-2 font-mono text-[10px] text-tc-muted">{row.phase}</td>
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
                    <td className="px-2 py-2 font-mono text-[10px] text-tc-muted">
                      {row.verificationLayer.replace(/_/g, ' ')}
                    </td>
                    <td className="px-2 py-2 text-tc-muted">{row.knownLimitations}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {activeTab === 'events' && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-tc-muted">
                Ordered, deduplicated, secret-redacted stream covering all 16 Operator lifecycle
                event categories (bounded ring buffer, max 400).
              </p>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[10.5px] text-tc-text-2">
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
              <div className="rounded border border-dashed border-tc-border bg-tc-panel p-4 text-center text-[11px] text-tc-muted">
                No Operator events emitted yet in this session. Events stream live when tasks,
                pipelines, or desktop actions run.
              </div>
            ) : (
              <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {visibleEvents.map((ev) => (
                  <div
                    key={ev.eventId}
                    className="rounded border border-tc-border bg-tc-panel px-2.5 py-2 text-[10.5px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[10px] text-tc-text-2">
                        #{ev.seq} · {ev.eventType.replace(/_/g, ' ')} · {ev.component}
                      </span>
                      <span className="font-mono text-[9.5px] text-tc-muted">
                        {ev.status} · {new Date(ev.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="mt-0.5 text-tc-muted">{ev.details}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'safeguards' && (
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded border border-tc-border bg-tc-panel p-3">
              <h4 className="mb-2 text-[11.5px] font-semibold text-tc-text">
                Active Security &amp; Free-Only Guarantees
              </h4>
              <ul className="space-y-1.5 text-[11px] text-tc-text-2">
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                  <span>Free-Only default routing enforced ({policySummary.freeOnlyDefaultEnforced ? 'yes' : 'no'})</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                  <span>Zero silent paid fallback ({policySummary.noSilentPaidFallback ? 'yes' : 'no'})</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                  <span>
                    Card-required providers disabled:{' '}
                    {policySummary.cardRequiredProvidersDisabledByDefault.join(', ')}
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                  <span>Firestore rules &amp; VAULT_MASTER_KEY preserved untouched</span>
                </li>
                <li className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                  <span>Bridge tokens strictly device-local; LTON assets protected</span>
                </li>
              </ul>
            </div>

            <div className="rounded border border-tc-border bg-tc-panel p-3">
              <h4 className="mb-2 text-[11.5px] font-semibold text-tc-text">
                Pre-Verification Backup Guidance
              </h4>
              <ul className="list-disc space-y-1.5 pl-4 text-[11px] text-tc-text-2">
                {policySummary.backupGuidance.map((tip) => (
                  <li key={tip}>{tip}</li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </div>

      {/* Manual Authorization Dialog (In-app modal — no window.confirm) */}
      {authDialogStep && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="manual-auth-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-md rounded-lg border border-amber-500/40 bg-tc-panel p-4 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-amber-700 dark:text-amber-400" />
                <h4
                  id="manual-auth-dialog-title"
                  className="text-sm font-semibold text-amber-800 dark:text-amber-100"
                >
                  Confirm Manual Authorization
                </h4>
              </div>
              <button
                type="button"
                aria-label="Close authorization dialog"
                onClick={() => {
                  setAuthDialogStepId(null);
                  setAuthConfirmed(false);
                }}
                className="rounded p-1 text-tc-muted hover:bg-tc-elevated hover:text-tc-text-2"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 space-y-2 text-[11.5px] text-tc-text-2">
              <p className="font-medium text-tc-text">
                {authDialogStep.phase}: {authDialogStep.title}
              </p>
              <p className="text-tc-muted">{authDialogStep.classificationReason}</p>
              <p className="rounded border border-amber-500/25 bg-amber-500/10 p-2 text-[11px] text-amber-800 dark:text-amber-100">
                Authorizing only unlocks this step for manual execution and evidence recording. It
                does <strong>not</strong> run anything automatically and does <strong>not</strong>{' '}
                mark the check passed.
              </p>
              <label className="flex cursor-pointer items-start gap-2 pt-1 text-[11px] text-tc-text-2">
                <input
                  type="checkbox"
                  checked={authConfirmed}
                  onChange={(e) => setAuthConfirmed(e.target.checked)}
                  className="mt-0.5 accent-amber-400"
                />
                <span>
                  I understand this operation requires manual approval, backups are preserved, and I
                  will supply real sanitized evidence after running it.
                </span>
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setAuthDialogStepId(null);
                  setAuthConfirmed(false);
                }}
                className="rounded border border-tc-border bg-tc-elevated px-3 py-1.5 text-[11px] text-tc-text-2 hover:border-tc-border-strong"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!authConfirmed}
                onClick={confirmManualAuthorization}
                className="rounded border border-amber-400/50 bg-amber-500/20 px-3 py-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-100 hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-45"
              >
                Authorize Step
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
