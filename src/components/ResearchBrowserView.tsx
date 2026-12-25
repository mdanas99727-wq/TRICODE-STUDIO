/**
 * Phase 16 — Universal Web Research, Browser Automation & Web Interaction Workspace.
 *
 * Mounted inside Automatic CLI (`Orchestrator | Mission Control | Pipelines | Research`)
 * and backed by the shared `unifiedRuntime` so Claude Code Terminal and Automatic CLI
 * share identical research sessions, verified sources, device-local browser sessions,
 * and transfer ledger.
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardCopy,
  Download,
  ExternalLink,
  FileWarning,
  Globe,
  Link2,
  Lock,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { BridgeConfig } from '../shared/types';
import {
  deleteWebResearchInRuntime,
  removeBrowserSessionInRuntime,
  upsertBrowserSessionInRuntime,
  upsertWebResearchInRuntime,
  upsertWebSourceInRuntime,
  upsertWebTransferInRuntime,
  type UnifiedRuntimeSnapshot,
} from '../lib/extensions/unifiedRuntime';
import {
  buildDocumentationIntelligence,
  buildUnifiedWebToolRegistry,
  classifyWebActionRisk,
  closeBrowserSession,
  createBrowserSession,
  createResearchSession,
  createSourceRecord,
  detectSourceConflicts,
  formatBibliography,
  generateSearchQueries,
  handleBrowserAuthChallenge,
  inspectHtmlMetadataAndAccessibility,
  recordBrowserAction,
  registerAuthorizedUpload,
  registerValidatedDownload,
  screenUntrustedWebContent,
  selectBestBrowserBackend,
  synthesizeResearchReport,
  validateSafeWebUrl,
  wrapUntrustedWebContent,
  type BrowserActionRecord,
  type DocIntelligenceEntry,
  type WebCitationStyle,
  type WebResearchSession,
  type WebTestReport,
} from '../lib/web/index';

type InternalTab = 'research' | 'sources' | 'inspector' | 'browser' | 'transfers' | 'tools';

interface ResearchBrowserViewProps {
  unifiedSnap: UnifiedRuntimeSnapshot;
  bridge: BridgeConfig;
  initialObjective?: string;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const RELIABILITY_BADGE: Record<string, string> = {
  official_docs: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200',
  primary_source: 'border-sky-500/40 bg-sky-500/15 text-sky-800 dark:text-sky-200',
  reputable_secondary: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-800 dark:text-indigo-200',
  unverified_self_claim: 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200',
  unknown: 'border-tc-border bg-tc-elevated/70 text-tc-text-2',
};

const RISK_BADGE: Record<string, string> = {
  read_only: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200',
  reversible: 'border-sky-500/35 bg-sky-500/10 text-sky-800 dark:text-sky-200',
  external_side_effect: 'border-rose-500/40 bg-rose-500/15 text-rose-800 dark:text-rose-200',
};

const TOOL_STATUS_BADGE: Record<string, string> = {
  available: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200',
  permission_required: 'border-amber-500/35 bg-amber-500/15 text-amber-800 dark:text-amber-200',
  unconfigured: 'border-tc-border-strong bg-tc-elevated/80 text-tc-text-2',
  unavailable: 'border-rose-500/35 bg-rose-500/10 text-rose-800 dark:text-rose-200',
};

const CITATION_STYLES: Array<{ value: WebCitationStyle; label: string }> = [
  { value: 'markdown_links', label: 'Markdown Links' },
  { value: 'apa', label: 'APA' },
  { value: 'mla', label: 'MLA' },
  { value: 'inline', label: 'Inline' },
];

export const ResearchBrowserView: React.FC<ResearchBrowserViewProps> = ({
  unifiedSnap,
  bridge,
  initialObjective = '',
  onToast,
}) => {
  const [tab, setTab] = useState<InternalTab>('research');

  // Research tab state
  const [objective, setObjective] = useState(initialObjective);
  const [citationStyle, setCitationStyle] = useState<WebCitationStyle>('markdown_links');
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    unifiedSnap.webResearchSessions[0]?.id ?? null
  );

  // Sources tab state
  const [srcUrl, setSrcUrl] = useState('');
  const [srcTitle, setSrcTitle] = useState('');
  const [srcAuthor, setSrcAuthor] = useState('');
  const [srcClaims, setSrcClaims] = useState('');
  const [srcSelfDesc, setSrcSelfDesc] = useState(false);

  // Page Inspector tab state
  const [inspectUrl, setInspectUrl] = useState('');
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectResult, setInspectResult] = useState<{
    url: string;
    status: number;
    contentType: string;
    content: string;
    screenedFlags: string[];
    fencedText: string;
    testReport: WebTestReport;
    docIntel?: DocIntelligenceEntry;
  } | null>(null);
  const [docLibraryName, setDocLibraryName] = useState('');
  const [docLibraryVersion, setDocLibraryVersion] = useState('');

  // Browser tab state
  const [browserInitialUrl, setBrowserInitialUrl] = useState('');
  const [browserAccountLabel, setBrowserAccountLabel] = useState('');
  const [activeBrowserId, setActiveBrowserId] = useState<string | null>(
    unifiedSnap.browserSessions[0]?.id ?? null
  );
  const [actionType, setActionType] = useState<BrowserActionRecord['action']>('navigate');
  const [actionTarget, setActionTarget] = useState('');
  const [locatorStrategy, setLocatorStrategy] = useState<NonNullable<BrowserActionRecord['locatorStrategy']>>('role');
  const [postStateConfirmed, setPostStateConfirmed] = useState(false);
  const [resultingUrl, setResultingUrl] = useState('');

  // Transfers tab state
  const [dlUrl, setDlUrl] = useState('');
  const [dlFilename, setDlFilename] = useState('');
  const [dlMime, setDlMime] = useState('application/pdf');
  const [dlSizeMb, setDlSizeMb] = useState('1.5');
  const [ulDest, setUlDest] = useState('');
  const [ulName, setUlName] = useState('');
  const [ulMime, setUlMime] = useState('image/png');
  const [ulSizeMb, setUlSizeMb] = useState('1.0');
  const [ulIsDir, setUlIsDir] = useState(false);
  const [ulApproved, setUlApproved] = useState(false);

  const webTools = useMemo(
    () =>
      buildUnifiedWebToolRegistry({
        webfetchEndpointAvailable: true,
        mcpServers: unifiedSnap.mcpServers,
        localTools: unifiedSnap.localTools,
        bridgeConnected: unifiedSnap.localDevice.bridgeConnected,
      }),
    [unifiedSnap.mcpServers, unifiedSnap.localTools, unifiedSnap.localDevice.bridgeConnected]
  );

  const backendInfo = useMemo(
    () =>
      selectBestBrowserBackend({
        mcpServers: unifiedSnap.mcpServers,
        localTools: unifiedSnap.localTools,
        bridgeConnected: unifiedSnap.localDevice.bridgeConnected,
        webfetchAvailable: true,
      }),
    [unifiedSnap.mcpServers, unifiedSnap.localTools, unifiedSnap.localDevice.bridgeConnected]
  );

  const availableToolsCount = webTools.filter((t) => t.available).length;
  const activeSession: WebResearchSession | undefined =
    unifiedSnap.webResearchSessions.find((s) => s.id === selectedSessionId) ||
    unifiedSnap.webResearchSessions[0];
  const activeBrowser =
    unifiedSnap.browserSessions.find((s) => s.id === activeBrowserId) ||
    unifiedSnap.browserSessions[0];
  const sourceConflicts = useMemo(
    () => detectSourceConflicts(unifiedSnap.webSources),
    [unifiedSnap.webSources]
  );
  const previewQueries = useMemo(() => generateSearchQueries(objective), [objective]);
  const draftActionRisk = useMemo(
    () => classifyWebActionRisk(actionType, actionTarget),
    [actionType, actionTarget]
  );

  const handleCreateResearchSession = () => {
    const trimmed = objective.trim();
    if (!trimmed) {
      onToast('Enter a research objective first.', 'error');
      return;
    }
    const created = createResearchSession({
      objective: trimmed,
      projectId: unifiedSnap.activeUniversalProjectId,
      origin: 'research-ui',
      citationStyle,
    });
    upsertWebResearchInRuntime(created);
    setSelectedSessionId(created.id);
    setObjective('');
    onToast('Created research session draft (zero fabricated sources).', 'success');
  };

  const handleToggleSourceOnSession = (session: WebResearchSession, sourceId: string) => {
    const exists = session.sourceIds.includes(sourceId);
    const updated: WebResearchSession = {
      ...session,
      sourceIds: exists
        ? session.sourceIds.filter((id) => id !== sourceId)
        : [...session.sourceIds, sourceId],
      updatedAt: Date.now(),
    };
    upsertWebResearchInRuntime(updated);
  };

  const handleSynthesize = (session: WebResearchSession) => {
    const next = synthesizeResearchReport(session, unifiedSnap.webSources);
    upsertWebResearchInRuntime(next);
    onToast(
      next.status === 'completed'
        ? `Synthesized report across ${next.sourceIds.length} source(s).`
        : 'Report paused: attach at least one inspected source first.',
      next.status === 'completed' ? 'success' : 'info'
    );
  };

  const handleCopyMarkdown = (md: string) => {
    navigator.clipboard?.writeText(md).then(
      () => onToast('Copied research report Markdown.', 'success'),
      () => onToast('Clipboard unavailable in this browser context.', 'error')
    );
  };

  const handleAddSource = () => {
    const created = createSourceRecord({
      url: srcUrl,
      title: srcTitle,
      author: srcAuthor || undefined,
      projectId: unifiedSnap.activeUniversalProjectId,
      claims: srcClaims
        .split('\n')
        .map((c) => c.trim())
        .filter(Boolean),
      isSelfDescription: srcSelfDesc,
    });
    if (!created.ok || !created.source) {
      onToast(created.error || 'Could not add source.', 'error');
      return;
    }
    upsertWebSourceInRuntime(created.source);
    setSrcUrl('');
    setSrcTitle('');
    setSrcAuthor('');
    setSrcClaims('');
    setSrcSelfDesc(false);
    onToast(
      created.source.reliability === 'unverified_self_claim'
        ? 'Source saved and flagged as unverified self-claim.'
        : 'Source saved to shared registry.',
      'success'
    );
  };

  const handleInspectUrl = async () => {
    setInspectError(null);
    const check = validateSafeWebUrl(inspectUrl);
    if (!check.ok || !check.normalized) {
      setInspectError(check.error || 'Invalid URL.');
      return;
    }
    setInspectLoading(true);
    try {
      const res = await fetch('/api/webfetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: check.normalized }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setInspectError(data?.error || `Fetch failed (HTTP ${res.status}).`);
        return;
      }
      const rawContent = String(data.content || '');
      const screened = screenUntrustedWebContent(rawContent);
      const fencedText = wrapUntrustedWebContent(check.normalized, rawContent);
      const testReport = inspectHtmlMetadataAndAccessibility({
        url: check.normalized,
        html: rawContent,
        httpStatus: Number(data.status || res.status),
        projectId: unifiedSnap.activeUniversalProjectId,
      });
      const docIntel = docLibraryName.trim()
        ? buildDocumentationIntelligence({
            library: docLibraryName,
            version: docLibraryVersion || undefined,
            sourceUrl: check.normalized,
            content: screened.sanitizedText,
          })
        : undefined;
      setInspectResult({
        url: check.normalized,
        status: Number(data.status || res.status),
        contentType: String(data.contentType || 'unknown'),
        content: screened.sanitizedText,
        screenedFlags: screened.flags,
        fencedText,
        testReport,
        docIntel,
      });
      onToast(
        screened.injectionDetected
          ? `Fetched with security warnings: ${screened.flags.join(', ')}`
          : `Inspected ${check.normalized} (HTTP ${data.status || res.status}).`,
        screened.injectionDetected ? 'info' : 'success'
      );
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'Network error calling /api/webfetch.');
    } finally {
      setInspectLoading(false);
    }
  };

  const handleSaveInspectedAsSource = () => {
    if (!inspectResult) return;
    const created = createSourceRecord({
      url: inspectResult.url,
      title: inspectResult.testReport.metadata.title || new URL(inspectResult.url).hostname,
      projectId: unifiedSnap.activeUniversalProjectId,
      contentSnippet: inspectResult.content.slice(0, 600),
      claims: inspectResult.docIntel?.deprecatedMentions?.slice(0, 3),
    });
    if (!created.ok || !created.source) {
      onToast(created.error || 'Could not save inspected source.', 'error');
      return;
    }
    upsertWebSourceInRuntime(created.source);
    if (activeSession) {
      handleToggleSourceOnSession(activeSession, created.source.id);
    }
    onToast('Saved inspected page as verified source.', 'success');
  };

  const handleCreateBrowserSession = () => {
    const sess = createBrowserSession({
      backend: backendInfo.backend,
      projectId: unifiedSnap.activeUniversalProjectId,
      accountLabel: browserAccountLabel || undefined,
      initialUrl: browserInitialUrl || undefined,
    });
    upsertBrowserSessionInRuntime(sess);
    setActiveBrowserId(sess.id);
    setBrowserInitialUrl('');
    onToast(
      backendInfo.backend === 'webfetch_readonly'
        ? 'Created read-only session (no interactive browser backend connected).'
        : `Created device-local browser session (${backendInfo.backend}).`,
      'info'
    );
  };

  const handleRecordAction = (userApproved = false) => {
    if (!activeBrowser) return;
    const { session, record } = recordBrowserAction(activeBrowser, {
      action: actionType,
      target: actionTarget || undefined,
      locatorStrategy,
      userApproved,
      postStateConfirmed,
      resultingUrl: resultingUrl.trim() || undefined,
    });
    upsertBrowserSessionInRuntime(session);
    if (record.status === 'paused') {
      onToast('Action paused pending explicit user approval (external side effect).', 'info');
    } else if (record.status === 'executed_unverified') {
      onToast('Recorded as executed_unverified until destination state confirms.', 'info');
    } else if (record.status === 'verified') {
      onToast('Action confirmed and verified against destination state.', 'success');
    }
    setActionTarget('');
    setPostStateConfirmed(false);
    setResultingUrl('');
  };

  const handleApprovePausedAction = (action: BrowserActionRecord, approved: boolean) => {
    if (!activeBrowser) return;
    if (!approved) {
      const updated = {
        ...activeBrowser,
        status: 'active' as const,
        actions: activeBrowser.actions.map((a) =>
          a.id === action.id
            ? { ...a, approvalStatus: 'rejected' as const, status: 'failed' as const, error: 'Rejected by user.' }
            : a
        ),
        updatedAt: Date.now(),
      };
      upsertBrowserSessionInRuntime(updated);
      onToast('Rejected side-effect action.', 'info');
      return;
    }
    const { session } = recordBrowserAction(activeBrowser, {
      action: action.action,
      target: action.target,
      locatorStrategy: action.locatorStrategy,
      userApproved: true,
      postStateConfirmed: false,
      verificationNote: 'Approved by user; awaiting destination page confirmation.',
    });
    upsertBrowserSessionInRuntime(session);
    onToast('Approved action (still requires post-action confirmation before verified).', 'success');
  };

  const handleValidateDownload = () => {
    const sizeBytes = Math.max(0, Math.round(Number(dlSizeMb || 0) * 1024 * 1024));
    const rec = registerValidatedDownload({
      url: dlUrl,
      filename: dlFilename,
      mimeType: dlMime,
      sizeBytes,
      projectId: unifiedSnap.activeUniversalProjectId,
    });
    upsertWebTransferInRuntime(rec);
    onToast(
      rec.status === 'validated'
        ? `Download validated: ${rec.safeFilename}`
        : `Download blocked: ${rec.reason}`,
      rec.status === 'validated' ? 'success' : 'error'
    );
  };

  const handleValidateUpload = () => {
    const sizeBytes = Math.max(0, Math.round(Number(ulSizeMb || 0) * 1024 * 1024));
    const rec = registerAuthorizedUpload({
      destinationUrl: ulDest,
      filePathOrName: ulName,
      mimeType: ulMime,
      sizeBytes,
      isDirectory: ulIsDir,
      userApproved: ulApproved,
      projectId: unifiedSnap.activeUniversalProjectId,
    });
    upsertWebTransferInRuntime(rec);
    onToast(
      rec.status === 'validated'
        ? `Upload authorized: ${rec.safeFilename}`
        : rec.status === 'pending_approval'
        ? 'Upload requires explicit approval checkbox.'
        : `Upload blocked: ${rec.reason}`,
      rec.status === 'validated' ? 'success' : rec.status === 'pending_approval' ? 'info' : 'error'
    );
  };

  const tabs: Array<{ id: InternalTab; label: string; icon: React.ReactNode; count?: number }> = [
    { id: 'research', label: 'Research', icon: <Search className="h-3.5 w-3.5" />, count: unifiedSnap.webResearchSessions.length || undefined },
    { id: 'sources', label: 'Sources', icon: <BookOpen className="h-3.5 w-3.5" />, count: unifiedSnap.webSources.length || undefined },
    { id: 'inspector', label: 'Page Inspector', icon: <Globe className="h-3.5 w-3.5" /> },
    { id: 'browser', label: 'Browser', icon: <Monitor className="h-3.5 w-3.5" />, count: unifiedSnap.browserSessions.length || undefined },
    { id: 'transfers', label: 'Transfers', icon: <Download className="h-3.5 w-3.5" />, count: unifiedSnap.webTransfers.length || undefined },
    { id: 'tools', label: 'Web Tools', icon: <Wrench className="h-3.5 w-3.5" />, count: availableToolsCount },
  ];

  return (
    <div className="flex h-full w-full flex-col bg-tc-canvas text-tc-text overflow-hidden">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-tc-border bg-tc-panel px-4 py-2.5 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-7 w-7 items-center justify-center rounded border border-sky-500/35 bg-sky-500/15 text-sky-700 dark:text-sky-300">
            <Globe className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-[13px] font-semibold tracking-tight text-tc-text truncate">
              Research &amp; Browser Engine
            </h2>
            <p className="text-[10.5px] text-tc-muted truncate">
              Shared across Terminal &amp; Automatic CLI · SSRF-guarded · Zero fabricated citations
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-[10.5px] font-mono tabular-nums">
          <span className="rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-tc-text-2">
            {availableToolsCount}/{webTools.length} tools ready
          </span>
          <span
            className={`rounded border px-2 py-0.5 ${
              backendInfo.backend === 'mcp_browser' || backendInfo.backend === 'windows_bridge_browser'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
            }`}
            title={backendInfo.reason}
          >
            browser: {backendInfo.backend}
          </span>
          {!bridge.url && (
            <span className="hidden sm:inline rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-tc-muted">
              Bridge disconnected
            </span>
          )}
        </div>
      </div>

      {/* Internal Tab Switcher */}
      <div
        role="tablist"
        aria-label="Research and browser sections"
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
                ? 'border-sky-500/40 bg-sky-500/15 text-sky-800 dark:text-sky-200'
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

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        {/* TAB 1: RESEARCH */}
        {tab === 'research' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 flex flex-col gap-3">
              <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-semibold text-tc-text-2">New Research Session</span>
                  <span className="text-[10px] font-mono text-tc-subtle">9-stage workflow</span>
                </div>
                <textarea
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  rows={3}
                  placeholder="Example: Compare Blender 4.2 vs 4.3 Cycles rendering changes from official docs..."
                  className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-2 text-[12px] text-tc-text placeholder:text-tc-subtle focus:border-sky-500/50 focus:outline-none"
                />
                {previewQueries.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] uppercase tracking-wider text-tc-subtle">Generated Query Plan</div>
                    <div className="flex flex-wrap gap-1">
                      {previewQueries.map((q) => (
                        <span
                          key={q}
                          className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-[10.5px] text-tc-text-2"
                        >
                          {q}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <select
                    value={citationStyle}
                    onChange={(e) => setCitationStyle(e.target.value as WebCitationStyle)}
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text-2 focus:border-sky-500/50 focus:outline-none"
                  >
                    {CITATION_STYLES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleCreateResearchSession}
                    className="ml-auto flex items-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Create Session</span>
                  </button>
                </div>
              </div>

              <div className="rounded border border-tc-border bg-tc-panel p-3 space-y-2">
                <div className="text-[11px] font-semibold text-tc-text-2">
                  Saved Sessions ({unifiedSnap.webResearchSessions.length})
                </div>
                {unifiedSnap.webResearchSessions.length === 0 ? (
                  <p className="text-[11px] text-tc-subtle py-3">
                    No research sessions yet. Create one above to generate queries, attach verified sources, and synthesize a cited report.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {unifiedSnap.webResearchSessions.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSelectedSessionId(s.id)}
                        className={`w-full rounded border px-2.5 py-2 text-left transition-colors ${
                          activeSession?.id === s.id
                            ? 'border-sky-500/45 bg-sky-500/10'
                            : 'border-tc-border bg-tc-surface hover:border-tc-border'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11.5px] font-medium text-tc-text truncate">
                            {s.objective}
                          </span>
                          <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9.5px] text-tc-text-2">
                            {s.status}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-2 font-mono text-[10px] text-tc-subtle tabular-nums">
                          <span>stage: {s.currentStage}</span>
                          <span>·</span>
                          <span>{s.sourceIds.length} source(s)</span>
                          {s.conflicts.length > 0 && (
                            <span className="text-amber-700 dark:text-amber-300">· {s.conflicts.length} conflict(s)</span>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-7">
              {!activeSession ? (
                <div className="flex h-full min-h-[260px] items-center justify-center rounded border border-dashed border-tc-border bg-tc-panel p-6 text-center">
                  <div className="max-w-sm space-y-1.5">
                    <BookOpen className="mx-auto h-6 w-6 text-tc-subtle" />
                    <div className="text-[12px] font-medium text-tc-text-2">Select or create a research session</div>
                    <p className="text-[11px] text-tc-subtle">
                      Every report cleanly separates source-backed facts from engine interpretation and flags missing evidence or conflicts.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="rounded border border-tc-border bg-tc-panel p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-[13px] font-semibold text-tc-text">{activeSession.objective}</h3>
                      <div className="mt-0.5 font-mono text-[10px] text-tc-subtle">
                        id: {activeSession.id} · corr: {activeSession.correlationId} · style: {activeSession.citationStyle}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleSynthesize(activeSession)}
                        className="flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>Synthesize</span>
                      </button>
                      {activeSession.reportMarkdown && (
                        <button
                          type="button"
                          onClick={() => handleCopyMarkdown(activeSession.reportMarkdown)}
                          className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text-2 hover:border-tc-border-strong"
                        >
                          <ClipboardCopy className="h-3 w-3" />
                          <span>Copy MD</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          deleteWebResearchInRuntime(activeSession.id);
                          setSelectedSessionId(null);
                          onToast('Deleted research session.', 'info');
                        }}
                        className="rounded border border-rose-500/30 bg-rose-500/10 p-1 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20"
                        aria-label="Delete research session"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Attach Sources */}
                  <div className="space-y-1.5 border-t border-tc-border pt-2.5">
                    <div className="text-[10.5px] font-semibold text-tc-text-2">
                      Attach Inspected Sources ({activeSession.sourceIds.length} attached)
                    </div>
                    {unifiedSnap.webSources.length === 0 ? (
                      <p className="text-[11px] text-tc-subtle">
                        No sources saved yet. Use the <span className="text-sky-700 dark:text-sky-300">Page Inspector</span> or <span className="text-sky-700 dark:text-sky-300">Sources</span> tab to add real URLs.
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {unifiedSnap.webSources.map((src) => {
                          const attached = activeSession.sourceIds.includes(src.id);
                          return (
                            <button
                              key={src.id}
                              type="button"
                              onClick={() => handleToggleSourceOnSession(activeSession, src.id)}
                              className={`rounded border px-2 py-1 text-[10.5px] transition-colors ${
                                attached
                                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-800 dark:text-sky-200'
                                  : 'border-tc-border bg-tc-surface text-tc-muted hover:text-tc-text-2'
                              }`}
                            >
                              {attached ? '✓ ' : '+ '}
                              {src.title.slice(0, 32)}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Editable notes */}
                  <div className="space-y-1">
                    <label className="text-[10.5px] font-semibold text-tc-text-2">Research Notes</label>
                    <textarea
                      value={activeSession.notes}
                      onChange={(e) =>
                        upsertWebResearchInRuntime({
                          ...activeSession,
                          notes: e.target.value,
                          updatedAt: Date.now(),
                        })
                      }
                      rows={2}
                      placeholder="Add human review notes, open questions, or verification reminders..."
                      className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text placeholder:text-tc-subtle focus:border-sky-500/50 focus:outline-none"
                    />
                  </div>

                  {/* Missing info / conflicts */}
                  {activeSession.missingInformation.length > 0 && (
                    <div className="rounded border border-amber-500/35 bg-amber-500/10 p-2.5 space-y-1">
                      <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-amber-800 dark:text-amber-200">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        <span>Missing Information / Warnings</span>
                      </div>
                      <ul className="list-disc pl-4 text-[11px] text-amber-800 dark:text-amber-100/90 space-y-0.5">
                        {activeSession.missingInformation.map((m, i) => (
                          <li key={i}>{m}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Report preview */}
                  <div className="space-y-1">
                    <div className="text-[10.5px] font-semibold text-tc-text-2">Synthesized Report (Markdown)</div>
                    <pre className="max-h-[300px] overflow-y-auto whitespace-pre-wrap rounded border border-tc-border bg-tc-canvas p-3 font-mono text-[10.5px] leading-relaxed text-tc-text-2">
                      {activeSession.reportMarkdown || 'Click "Synthesize" to generate a strictly source-backed report.'}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: SOURCES */}
        {tab === 'sources' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 space-y-3">
              <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
                <div className="text-[11.5px] font-semibold text-tc-text-2">Add Verified Source URL</div>
                <input
                  value={srcUrl}
                  onChange={(e) => setSrcUrl(e.target.value)}
                  placeholder="https://docs.example.com/guide"
                  className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text placeholder:text-tc-subtle focus:border-sky-500/50 focus:outline-none"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={srcTitle}
                    onChange={(e) => setSrcTitle(e.target.value)}
                    placeholder="Source title"
                    className="rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text placeholder:text-tc-subtle focus:border-sky-500/50 focus:outline-none"
                  />
                  <input
                    value={srcAuthor}
                    onChange={(e) => setSrcAuthor(e.target.value)}
                    placeholder="Author (optional)"
                    className="rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text placeholder:text-tc-subtle focus:border-sky-500/50 focus:outline-none"
                  />
                </div>
                <textarea
                  value={srcClaims}
                  onChange={(e) => setSrcClaims(e.target.value)}
                  rows={3}
                  placeholder="Key factual claims (one per line)..."
                  className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text placeholder:text-tc-subtle focus:border-sky-500/50 focus:outline-none"
                />
                <label className="flex items-center gap-2 text-[11px] text-tc-text-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={srcSelfDesc}
                    onChange={(e) => setSrcSelfDesc(e.target.checked)}
                    className="rounded border-tc-border-strong bg-tc-surface"
                  />
                  <span>Self-description claim (flags as unverified_self_claim)</span>
                </label>
                <button
                  type="button"
                  onClick={handleAddSource}
                  className="w-full flex items-center justify-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  <span>Save Source</span>
                </button>
              </div>

              {sourceConflicts.length > 0 && (
                <div className="rounded border border-amber-500/40 bg-amber-500/10 p-3 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-800 dark:text-amber-200">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span>Detected Claim Conflicts ({sourceConflicts.length})</span>
                  </div>
                  {sourceConflicts.map((c) => (
                    <div key={c.id} className="rounded border border-amber-500/25 bg-tc-canvas/60 p-2 text-[10.5px] text-amber-800 dark:text-amber-100/90 space-y-0.5">
                      <div className="font-semibold">Topic: {c.topic}</div>
                      <div>A: {c.claimA}</div>
                      <div>B: {c.claimB}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-7 space-y-3">
              <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-semibold text-tc-text-2">
                    Source Registry ({unifiedSnap.webSources.length})
                  </span>
                  <select
                    value={citationStyle}
                    onChange={(e) => setCitationStyle(e.target.value as WebCitationStyle)}
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1 text-[10.5px] text-tc-text-2"
                  >
                    {CITATION_STYLES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                {unifiedSnap.webSources.length === 0 ? (
                  <p className="text-[11px] text-tc-subtle py-4">No sources recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {unifiedSnap.webSources.map((src) => (
                      <div key={src.id} className="rounded border border-tc-border bg-tc-surface p-2.5 space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[12px] font-medium text-tc-text truncate">{src.title}</div>
                            <a
                              href={src.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 font-mono text-[10px] text-sky-700 dark:text-sky-400 hover:underline truncate max-w-full"
                            >
                              <span className="truncate">{src.url}</span>
                              <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                            </a>
                          </div>
                          <span className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${RELIABILITY_BADGE[src.reliability] || RELIABILITY_BADGE.unknown}`}>
                            {src.reliability}
                          </span>
                        </div>
                        <div className="text-[10.5px] text-tc-muted">
                          {src.reliabilityNote}
                          {src.publishedDate && <span className="ml-2 font-mono text-tc-subtle">date: {src.publishedDate}</span>}
                        </div>
                        {src.injectionFlags.length > 0 && (
                          <div className="flex items-center gap-1 text-[10px] text-rose-700 dark:text-rose-300">
                            <ShieldAlert className="h-3 w-3" />
                            <span>Injection flags: {src.injectionFlags.join(', ')}</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {unifiedSnap.webSources.length > 0 && (
                  <div className="pt-2 border-t border-tc-border space-y-1">
                    <div className="text-[10px] uppercase tracking-wider text-tc-subtle">
                      Formatted Bibliography ({citationStyle})
                    </div>
                    <pre className="whitespace-pre-wrap rounded border border-tc-border bg-tc-canvas p-2.5 font-mono text-[10px] text-tc-text-2">
                      {formatBibliography(unifiedSnap.webSources, citationStyle)}
                    </pre>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: PAGE INSPECTOR (Live /api/webfetch) */}
        {tab === 'inspector' && (
          <div className="space-y-4">
            <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11.5px] font-semibold text-tc-text-2">
                  Live SSRF-Guarded Page Inspector (<span className="font-mono text-sky-700 dark:text-sky-300">POST /api/webfetch</span>)
                </div>
                <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-800 dark:text-emerald-200">
                  read_only · untrusted-fenced
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
                <input
                  value={inspectUrl}
                  onChange={(e) => setInspectUrl(e.target.value)}
                  placeholder="https://example.com"
                  className="md:col-span-6 rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle focus:border-sky-500/50 focus:outline-none"
                />
                <input
                  value={docLibraryName}
                  onChange={(e) => setDocLibraryName(e.target.value)}
                  placeholder="Optional library (docs audit)"
                  className="md:col-span-2 rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text placeholder:text-tc-subtle"
                />
                <input
                  value={docLibraryVersion}
                  onChange={(e) => setDocLibraryVersion(e.target.value)}
                  placeholder="Version"
                  className="md:col-span-2 rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text placeholder:text-tc-subtle"
                />
                <button
                  type="button"
                  disabled={inspectLoading}
                  onClick={handleInspectUrl}
                  className="md:col-span-2 flex items-center justify-center gap-1.5 rounded border border-sky-500/45 bg-sky-500/15 px-3 py-1.5 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
                >
                  <Globe className="h-3.5 w-3.5" />
                  <span>{inspectLoading ? 'Fetching...' : 'Inspect URL'}</span>
                </button>
              </div>
              {inspectError && (
                <div className="flex items-center gap-2 rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-800 dark:text-rose-200">
                  <XCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>{inspectError}</span>
                </div>
              )}
            </div>

            {inspectResult && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-7 space-y-3">
                  <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-mono text-[10.5px]">
                        <span className="rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 text-emerald-800 dark:text-emerald-200">
                          HTTP {inspectResult.status}
                        </span>
                        <span className="text-tc-muted">{inspectResult.contentType}</span>
                      </div>
                      <button
                        type="button"
                        onClick={handleSaveInspectedAsSource}
                        className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[10.5px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25"
                      >
                        <Plus className="h-3 w-3" />
                        <span>Save as Source</span>
                      </button>
                    </div>
                    {inspectResult.screenedFlags.length > 0 && (
                      <div className="flex items-center gap-2 rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-800 dark:text-rose-200">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          Prompt-injection patterns detected and fenced: {inspectResult.screenedFlags.join(', ')}
                        </span>
                      </div>
                    )}
                    <pre className="max-h-[340px] overflow-y-auto whitespace-pre-wrap rounded border border-tc-border bg-tc-canvas p-3 font-mono text-[10.5px] leading-relaxed text-tc-text-2">
                      {inspectResult.fencedText.slice(0, 6000)}
                    </pre>
                  </div>
                </div>
                <div className="lg:col-span-5 space-y-3">
                  <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2">
                    <div className="text-[11.5px] font-semibold text-tc-text-2">
                      Site Inspection Checks (safe fixtures only)
                    </div>
                    <div className="space-y-1.5">
                      {inspectResult.testReport.checks.map((chk) => (
                        <div key={chk.id} className="flex items-start justify-between gap-2 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[10.5px]">
                          <div>
                            <div className="font-mono text-tc-text-2">{chk.category}</div>
                            <div className="text-tc-muted">{chk.detail}</div>
                          </div>
                          <span
                            className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                              chk.status === 'passed'
                                ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                                : chk.status === 'warning'
                                ? 'border-amber-500/35 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                                : chk.status === 'failed'
                                ? 'border-rose-500/35 bg-rose-500/15 text-rose-800 dark:text-rose-200'
                                : 'border-tc-border bg-tc-surface text-tc-muted'
                            }`}
                          >
                            {chk.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  {inspectResult.docIntel && (
                    <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-1.5">
                      <div className="text-[11.5px] font-semibold text-tc-text-2">
                        Documentation Intelligence: {inspectResult.docIntel.library}
                        {inspectResult.docIntel.version ? ` v${inspectResult.docIntel.version}` : ''}
                      </div>
                      <div className="text-[10.5px] text-tc-muted">
                        Official docs: {inspectResult.docIntel.isOfficialDocs ? 'Yes' : 'No (verify source)'} · {inspectResult.docIntel.releaseNotesSummary}
                      </div>
                      {inspectResult.docIntel.deprecatedMentions.length > 0 && (
                        <ul className="list-disc pl-4 text-[10.5px] text-amber-800 dark:text-amber-200 space-y-0.5">
                          {inspectResult.docIntel.deprecatedMentions.map((m, i) => (
                            <li key={i}>{m}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 4: BROWSER */}
        {tab === 'browser' && (
          <div className="space-y-4">
            <div className="rounded border border-amber-500/30 bg-amber-500/10 p-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-800 dark:text-amber-100">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 text-amber-700 dark:text-amber-300 shrink-0" />
                <span>
                  Backend: <strong className="font-mono">{backendInfo.backend}</strong> — {backendInfo.reason}
                  {' '}Browser cookies and session tokens are strictly device-local and never extracted or cloud-synced.
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-5 space-y-3">
                <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
                  <div className="text-[11.5px] font-semibold text-tc-text-2">New Device-Local Session</div>
                  <input
                    value={browserInitialUrl}
                    onChange={(e) => setBrowserInitialUrl(e.target.value)}
                    placeholder="Initial public URL (optional)"
                    className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text placeholder:text-tc-subtle"
                  />
                  <input
                    value={browserAccountLabel}
                    onChange={(e) => setBrowserAccountLabel(e.target.value)}
                    placeholder="Account label only (never passwords/tokens)"
                    className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text placeholder:text-tc-subtle"
                  />
                  <button
                    type="button"
                    onClick={handleCreateBrowserSession}
                    className="w-full flex items-center justify-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25"
                  >
                    <Monitor className="h-3.5 w-3.5" />
                    <span>Create Session</span>
                  </button>
                </div>

                <div className="rounded border border-tc-border bg-tc-panel p-3 space-y-2">
                  <div className="text-[11px] font-semibold text-tc-text-2">
                    Sessions ({unifiedSnap.browserSessions.length})
                  </div>
                  {unifiedSnap.browserSessions.length === 0 ? (
                    <p className="text-[11px] text-tc-subtle">No active browser sessions.</p>
                  ) : (
                    unifiedSnap.browserSessions.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setActiveBrowserId(s.id)}
                        className={`w-full rounded border px-2.5 py-2 text-left ${
                          activeBrowser?.id === s.id
                            ? 'border-sky-500/45 bg-sky-500/10'
                            : 'border-tc-border bg-tc-surface'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-mono text-tc-text-2 truncate">{s.backend}</span>
                          <span className="rounded border border-tc-border px-1.5 py-0.5 font-mono text-[9.5px] text-tc-text-2">
                            {s.status}
                          </span>
                        </div>
                        <div className="mt-1 font-mono text-[10px] text-tc-subtle truncate">
                          auth: {s.authState} · {s.actions.length} action(s)
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </div>

              <div className="lg:col-span-7">
                {!activeBrowser ? (
                  <div className="flex min-h-[220px] items-center justify-center rounded border border-dashed border-tc-border bg-tc-panel p-6 text-[11.5px] text-tc-subtle">
                    Select or create a browser session to plan guarded actions and review verification states.
                  </div>
                ) : (
                  <div className="rounded border border-tc-border bg-tc-panel p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[12.5px] font-semibold text-tc-text">
                          Session {activeBrowser.id}
                        </div>
                        <div className="font-mono text-[10px] text-tc-subtle">
                          status: {activeBrowser.status} · auth: {activeBrowser.authState} · device-local only
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            upsertBrowserSessionInRuntime(handleBrowserAuthChallenge(activeBrowser, 'captcha'));
                            onToast('Paused session for CAPTCHA challenge (never bypassed).', 'info');
                          }}
                          className="rounded border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-800 dark:text-amber-200"
                        >
                          Pause CAPTCHA
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            upsertBrowserSessionInRuntime(handleBrowserAuthChallenge(activeBrowser, 'mfa'));
                            onToast('Paused session for MFA verification.', 'info');
                          }}
                          className="rounded border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-800 dark:text-amber-200"
                        >
                          Pause MFA
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            upsertBrowserSessionInRuntime(handleBrowserAuthChallenge(activeBrowser, 'expired'));
                            onToast('Paused session: authentication expired.', 'info');
                          }}
                          className="rounded border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-800 dark:text-rose-200"
                        >
                          Auth Expired
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            upsertBrowserSessionInRuntime(closeBrowserSession(activeBrowser));
                            onToast('Session closed.', 'info');
                          }}
                          className="rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10px] text-tc-text-2"
                        >
                          Close
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            removeBrowserSessionInRuntime(activeBrowser.id);
                            setActiveBrowserId(null);
                          }}
                          className="rounded border border-rose-500/30 bg-rose-500/10 p-1 text-rose-700 dark:text-rose-300"
                          aria-label="Remove browser session"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {/* Action Composer */}
                    <div className="rounded border border-tc-border bg-tc-surface p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-tc-text-2">Action Guard Composer</span>
                        <span className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${RISK_BADGE[draftActionRisk]}`}>
                          risk: {draftActionRisk}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <select
                          value={actionType}
                          onChange={(e) => setActionType(e.target.value as BrowserActionRecord['action'])}
                          className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                        >
                          <option value="navigate">navigate (read_only)</option>
                          <option value="screenshot">screenshot (read_only)</option>
                          <option value="click">click (reversible)</option>
                          <option value="type">type (reversible)</option>
                          <option value="fill_form">fill_form (reversible)</option>
                          <option value="submit_form">submit_form (side effect)</option>
                          <option value="send_message">send_message (side effect)</option>
                          <option value="publish">publish (side effect)</option>
                          <option value="delete">delete (side effect)</option>
                          <option value="upload">upload (side effect)</option>
                        </select>
                        <select
                          value={locatorStrategy}
                          onChange={(e) => setLocatorStrategy(e.target.value as NonNullable<BrowserActionRecord['locatorStrategy']>)}
                          className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                        >
                          <option value="role">role locator (preferred)</option>
                          <option value="label">label locator (preferred)</option>
                          <option value="text">text locator</option>
                          <option value="css">css selector</option>
                          <option value="coordinate">coordinate (fragile)</option>
                        </select>
                        <input
                          value={actionTarget}
                          onChange={(e) => setActionTarget(e.target.value)}
                          placeholder="Target button / field / URL"
                          className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text placeholder:text-tc-subtle"
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-1.5 text-[10.5px] text-tc-text-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={postStateConfirmed}
                            onChange={(e) => setPostStateConfirmed(e.target.checked)}
                          />
                          <span>Destination page state confirmed</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => handleRecordAction(false)}
                          className="rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25"
                        >
                          Evaluate &amp; Record Action
                        </button>
                      </div>
                    </div>

                    {/* Action History */}
                    <div className="space-y-1.5">
                      <div className="text-[10.5px] font-semibold text-tc-text-2">
                        Action Log ({activeBrowser.actions.length})
                      </div>
                      {activeBrowser.actions.length === 0 ? (
                        <p className="text-[11px] text-tc-subtle">No actions recorded yet.</p>
                      ) : (
                        activeBrowser.actions.slice().reverse().map((act) => (
                          <div key={act.id} className="rounded border border-tc-border bg-tc-surface p-2.5 text-[10.5px] space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono text-tc-text">
                                {act.action} {act.target ? `→ ${act.target}` : ''}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <span className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${RISK_BADGE[act.riskLevel]}`}>
                                  {act.riskLevel}
                                </span>
                                <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9.5px] text-tc-text-2">
                                  {act.status}
                                </span>
                              </div>
                            </div>
                            {act.verificationNote && (
                              <div className="text-tc-muted">{act.verificationNote}</div>
                            )}
                            {act.status === 'paused' && act.approvalStatus === 'pending_approval' && (
                              <div className="flex items-center gap-2 pt-1">
                                <button
                                  type="button"
                                  onClick={() => handleApprovePausedAction(act, true)}
                                  className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-800 dark:text-emerald-200"
                                >
                                  Approve Side Effect
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleApprovePausedAction(act, false)}
                                  className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-800 dark:text-rose-200"
                                >
                                  Reject
                                </button>
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: TRANSFERS */}
        {tab === 'transfers' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Download Validator */}
              <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-tc-text-2">
                  <Download className="h-3.5 w-3.5 text-sky-700 dark:text-sky-300" />
                  <span>Controlled Download Validator (max 25 MB, blocks executables)</span>
                </div>
                <input
                  value={dlUrl}
                  onChange={(e) => setDlUrl(e.target.value)}
                  placeholder="https://example.com/spec.pdf"
                  className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text"
                />
                <div className="grid grid-cols-3 gap-2">
                  <input
                    value={dlFilename}
                    onChange={(e) => setDlFilename(e.target.value)}
                    placeholder="spec.pdf"
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                  />
                  <input
                    value={dlMime}
                    onChange={(e) => setDlMime(e.target.value)}
                    placeholder="application/pdf"
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                  />
                  <input
                    value={dlSizeMb}
                    onChange={(e) => setDlSizeMb(e.target.value)}
                    placeholder="MB"
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleValidateDownload}
                  className="rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25"
                >
                  Validate Download
                </button>
              </div>

              {/* Upload Validator */}
              <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-tc-text-2">
                  <Upload className="h-3.5 w-3.5 text-amber-700 dark:text-amber-300" />
                  <span>Authorized Upload Guard (max 20 MB, blocks folders)</span>
                </div>
                <input
                  value={ulDest}
                  onChange={(e) => setUlDest(e.target.value)}
                  placeholder="https://example.com/upload"
                  className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11.5px] text-tc-text"
                />
                <div className="grid grid-cols-3 gap-2">
                  <input
                    value={ulName}
                    onChange={(e) => setUlName(e.target.value)}
                    placeholder="asset.png"
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                  />
                  <input
                    value={ulMime}
                    onChange={(e) => setUlMime(e.target.value)}
                    placeholder="image/png"
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                  />
                  <input
                    value={ulSizeMb}
                    onChange={(e) => setUlSizeMb(e.target.value)}
                    placeholder="MB"
                    className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-[11px] text-tc-text"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-4 text-[10.5px] text-tc-text-2">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={ulIsDir} onChange={(e) => setUlIsDir(e.target.checked)} />
                    <span>Folder</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={ulApproved} onChange={(e) => setUlApproved(e.target.checked)} />
                    <span>Explicit user approval</span>
                  </label>
                  <button
                    type="button"
                    onClick={handleValidateUpload}
                    className="ml-auto rounded border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/25"
                  >
                    Validate Upload
                  </button>
                </div>
              </div>
            </div>

            {/* Transfer Ledger */}
            <div className="rounded border border-tc-border bg-tc-panel p-3.5 space-y-2">
              <div className="text-[11.5px] font-semibold text-tc-text-2">
                Transfer Ledger ({unifiedSnap.webTransfers.length})
              </div>
              {unifiedSnap.webTransfers.length === 0 ? (
                <p className="text-[11px] text-tc-subtle">No transfer validations recorded yet.</p>
              ) : (
                <div className="space-y-1.5">
                  {unifiedSnap.webTransfers.map((trf) => (
                    <div key={trf.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-tc-border bg-tc-surface px-3 py-2 text-[11px]">
                      <div className="min-w-0">
                        <div className="font-mono text-tc-text truncate">
                          [{trf.direction}] {trf.safeFilename} ({(trf.sizeBytes / 1024 / 1024).toFixed(2)} MB)
                        </div>
                        <div className="text-[10px] text-tc-muted truncate">
                          {trf.urlOrDestination} {trf.reason ? `· ${trf.reason}` : ''}
                        </div>
                      </div>
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                          trf.status === 'validated'
                            ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                            : trf.status === 'pending_approval'
                            ? 'border-amber-500/35 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                            : 'border-rose-500/35 bg-rose-500/15 text-rose-800 dark:text-rose-200'
                        }`}
                      >
                        {trf.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 6: WEB TOOLS REGISTRY */}
        {tab === 'tools' && (
          <div className="rounded border border-tc-border bg-tc-panel overflow-hidden">
            <div className="flex items-center justify-between border-b border-tc-border px-4 py-2.5">
              <div className="flex items-center gap-2 text-[11.5px] font-semibold text-tc-text-2">
                <ShieldCheck className="h-4 w-4 text-emerald-700 dark:text-emerald-300" />
                <span>Authoritative Web Tool Registry ({availableToolsCount}/{webTools.length} available)</span>
              </div>
              <span className="text-[10px] font-mono text-tc-subtle">Strictly honest availability</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[11px]">
                <thead className="border-b border-tc-border bg-tc-surface text-[10px] uppercase tracking-wider text-tc-subtle">
                  <tr>
                    <th className="px-3 py-2">Tool</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Environment</th>
                    <th className="px-3 py-2">Risk</th>
                    <th className="px-3 py-2">Permission</th>
                    <th className="px-3 py-2">Provenance / Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-tc-border">
                  {webTools.map((tool) => (
                    <tr key={tool.id} className="hover:bg-tc-surface/60">
                      <td className="px-3 py-2.5">
                        <div className="font-mono text-tc-text">{tool.id}</div>
                        <div className="text-[10px] text-tc-muted">{tool.name}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${TOOL_STATUS_BADGE[tool.status] || TOOL_STATUS_BADGE.unavailable}`}>
                          {tool.available ? <CheckCircle2 className="h-2.5 w-2.5" /> : <FileWarning className="h-2.5 w-2.5" />}
                          {tool.status}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[10px] text-tc-text-2">{tool.environment}</td>
                      <td className="px-3 py-2.5">
                        <span className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${RISK_BADGE[tool.riskLevel]}`}>
                          {tool.riskLevel}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[10px] text-tc-text-2">{tool.permissionRequired}</td>
                      <td className="px-3 py-2.5 text-[10.5px] text-tc-muted max-w-[300px]">
                        <div>{tool.provenance}</div>
                        {tool.unavailableReason && tool.unavailableReason !== tool.provenance && (
                          <div className="text-amber-700 dark:text-amber-300/90 mt-0.5">{tool.unavailableReason}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
