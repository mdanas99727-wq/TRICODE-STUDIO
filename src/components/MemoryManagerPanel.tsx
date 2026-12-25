import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  Download,
  FileText,
  History,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  MemoryCategory,
  MemoryEntry,
  MemoryScope,
  RuleRecord,
} from '../shared/types';
import {
  addMemoryInRuntime,
  buildUnifiedOrchestratorContext,
  compactCurrentSessionInRuntime,
  deleteMemoryInRuntime,
  detectMemoryConflicts,
  exportMemoriesToClaudeMarkdown,
  exportMemoryBundleFromRuntime,
  extractMemoryCandidatesInRuntime,
  importClaudeMemoryInRuntime,
  importMemoryBundleIntoRuntime,
  mergeMemoryDuplicatesInRuntime,
  rebuildMemoryIndexInRuntime,
  restoreMemoryInRuntime,
  resumeSessionInRuntime,
  reviewMemoryCandidateInRuntime,
  saveSessionSnapshotInRuntime,
  setMemorySettingsInRuntime,
  togglePinMemoryInRuntime,
  updateMemoryInRuntime,
  type UnifiedRuntimeSnapshot,
} from '../lib/extensions';

type MemorySubTab = 'overview' | 'explorer' | 'context' | 'sessions' | 'claudemd';

interface MemoryManagerPanelProps {
  workspaceId?: string;
  unifiedSnap: UnifiedRuntimeSnapshot;
  mergedRules: RuleRecord[];
  outputStyle: string;
  onChangeOutputStyle: (style: string) => void;
  systemPromptAppend: string;
  onChangeSystemPromptAppend: (val: string) => void;
  onInsertPrompt?: (text: string) => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const SCOPE_OPTIONS: MemoryScope[] = ['project', 'user', 'session', 'task', 'knowledge'];
const CATEGORY_OPTIONS: MemoryCategory[] = [
  'architecture',
  'decision',
  'convention',
  'preference',
  'instruction',
  'workflow',
  'dependency',
  'constraint',
  'bug-fix',
  'environment',
  'file-role',
  'objective',
  'completed',
  'outstanding',
  'test-result',
  'error',
  'general',
];

function triggerDownload(filename: string, text: string, mime = 'application/json') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const MemoryManagerPanel: React.FC<MemoryManagerPanelProps> = ({
  workspaceId,
  unifiedSnap,
  mergedRules,
  outputStyle,
  onChangeOutputStyle,
  systemPromptAppend,
  onChangeSystemPromptAppend,
  onInsertPrompt,
  onToast,
}) => {
  const [tab, setTab] = useState<MemorySubTab>('overview');
  const [search, setSearch] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | MemoryScope>('all');
  const [statusFilter, setStatusFilter] = useState<'active' | 'candidate' | 'archived' | 'deleted' | 'all'>('active');

  // Add / Edit form
  const [showAdd, setShowAdd] = useState(false);
  const [draftScope, setDraftScope] = useState<MemoryScope>('project');
  const [draftCategory, setDraftCategory] = useState<MemoryCategory>('architecture');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [draftPinned, setDraftPinned] = useState(false);

  const [editingEntry, setEditingEntry] = useState<MemoryEntry | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [historyEntryId, setHistoryEntryId] = useState<string | null>(null);

  // Quick extraction box
  const [extractDraft, setExtractDraft] = useState('');

  // Context Inspector query
  const [inspectorQuery, setInspectorQuery] = useState('Continue current architecture and tasks');

  // Session snapshot form
  const [sessTitle, setSessTitle] = useState('');
  const [sessObjective, setSessObjective] = useState('');
  const [sessNotes, setSessNotes] = useState('');
  const [sessFiles, setSessFiles] = useState('');

  // Claude.md paste import
  const [claudePastePath, setClaudePastePath] = useState('CLAUDE.md');
  const [claudePasteBody, setClaudePasteBody] = useState('');
  const [claudePasteScope, setClaudePasteScope] = useState<'project' | 'user'>('project');

  // Audit log visibility
  const [showAudit, setShowAudit] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveWorkspaceId = workspaceId ?? unifiedSnap.activeWorkspaceId;

  const scopedEntries = useMemo(() => {
    return unifiedSnap.memoryEntries.filter(
      (e) =>
        !e.ownerNamespace &&
        (e.scope === 'user' || e.scope === 'knowledge' || !effectiveWorkspaceId || !e.workspaceId || e.workspaceId === effectiveWorkspaceId)
    );
  }, [unifiedSnap.memoryEntries, effectiveWorkspaceId]);

  const conflicts = useMemo(
    () => detectMemoryConflicts(unifiedSnap.memoryEntries, effectiveWorkspaceId),
    [unifiedSnap.memoryEntries, effectiveWorkspaceId]
  );

  const stats = useMemo(() => {
    const alive = scopedEntries.filter((e) => !e.deletedAt);
    const verified = alive.filter((e) => e.verificationStatus === 'verified' || e.verificationStatus === 'unverified');
    const candidates = alive.filter((e) => e.verificationStatus === 'candidate');
    const pinned = alive.filter((e) => e.pinned);
    const deleted = scopedEntries.filter((e) => Boolean(e.deletedAt));
    const sessions = unifiedSnap.memorySessions.filter(
      (s) => !effectiveWorkspaceId || s.workspaceId === effectiveWorkspaceId
    );
    return {
      total: verified.length,
      candidates: candidates.length,
      pinned: pinned.length,
      conflicts: conflicts.length,
      deleted: deleted.length,
      sessions: sessions.length,
      duplicates: conflicts.filter((c) => c.kind === 'duplicate').length,
    };
  }, [scopedEntries, conflicts, unifiedSnap.memorySessions, effectiveWorkspaceId]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scopedEntries
      .filter((e) => {
        if (scopeFilter !== 'all' && e.scope !== scopeFilter) return false;
        if (statusFilter === 'deleted') return Boolean(e.deletedAt);
        if (e.deletedAt) return false;
        if (statusFilter === 'active') return e.verificationStatus === 'verified' || e.verificationStatus === 'unverified';
        if (statusFilter === 'candidate') return e.verificationStatus === 'candidate';
        if (statusFilter === 'archived') return e.verificationStatus === 'archived' || e.verificationStatus === 'rejected';
        return true;
      })
      .filter((e) => {
        if (!q) return true;
        return (
          e.title.toLowerCase().includes(q) ||
          e.content.toLowerCase().includes(q) ||
          e.category.toLowerCase().includes(q) ||
          e.tags.some((t) => t.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  }, [scopedEntries, search, scopeFilter, statusFilter]);

  const liveContext = useMemo(() => {
    return buildUnifiedOrchestratorContext({
      goal: inspectorQuery || 'Inspect unified memory context',
      snapshot: unifiedSnap,
      workspaceId: effectiveWorkspaceId,
      origin: 'terminal',
      recordTrace: false,
    });
  }, [inspectorQuery, unifiedSnap, effectiveWorkspaceId]);

  const workspaceSessions = useMemo(
    () =>
      unifiedSnap.memorySessions.filter(
        (s) => !effectiveWorkspaceId || s.workspaceId === effectiveWorkspaceId
      ),
    [unifiedSnap.memorySessions, effectiveWorkspaceId]
  );

  const handleAddMemory = () => {
    if (!draftTitle.trim() || !draftContent.trim()) {
      onToast('Title and content are required.', 'error');
      return;
    }
    const created = addMemoryInRuntime({
      scope: draftScope,
      workspaceId: draftScope === 'project' || draftScope === 'session' || draftScope === 'task' ? effectiveWorkspaceId : undefined,
      category: draftCategory,
      title: draftTitle,
      content: draftContent,
      tags: draftTags.split(',').map((t) => t.trim()).filter(Boolean),
      pinned: draftPinned,
      source: 'manual',
      origin: 'user',
    });
    setDraftTitle('');
    setDraftContent('');
    setDraftTags('');
    setDraftPinned(false);
    setShowAdd(false);
    if (created.redactedSecrets) {
      onToast('Memory saved (secret pattern redacted automatically).', 'info');
    } else if (created.injectionFlagged) {
      onToast('Memory quarantined as candidate (prompt injection neutralized).', 'info');
    } else {
      onToast(`Saved ${created.scope} memory: ${created.title}`, 'success');
    }
  };

  const handleSaveEdit = () => {
    if (!editingEntry) return;
    const res = updateMemoryInRuntime(
      editingEntry.id,
      { title: editTitle, content: editContent },
      { expectedVersion: editingEntry.version, updatedBy: 'user', reason: 'Manual edit in Memory Manager' }
    );
    if (!res.ok) {
      onToast(res.error || 'Failed to update memory (version conflict).', 'error');
      return;
    }
    setEditingEntry(null);
    onToast(`Updated to v${res.entry?.version}`, 'success');
  };

  const handleExtract = () => {
    if (!extractDraft.trim()) return;
    const res = extractMemoryCandidatesInRuntime({
      text: extractDraft,
      origin: 'terminal',
      workspaceId: effectiveWorkspaceId,
    });
    setExtractDraft('');
    if (res.added === 0) {
      onToast('No new durable memory candidates detected.', 'info');
    } else {
      onToast(`Extracted ${res.added} candidate(s) (${res.autoApproved} auto-approved).`, 'success');
      setStatusFilter(res.autoApproved === res.added ? 'active' : 'candidate');
      setTab('explorer');
    }
  };

  const handleExportBundle = () => {
    const bundle = exportMemoryBundleFromRuntime(effectiveWorkspaceId);
    triggerDownload(`tricode-memory-${effectiveWorkspaceId || 'all'}.json`, JSON.stringify(bundle, null, 2));
    onToast(`Exported ${bundle.entries.length} memory entr(ies).`, 'success');
  };

  const handleImportBundleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const res = importMemoryBundleIntoRuntime(text, effectiveWorkspaceId);
    e.target.value = '';
    if (!res.ok) {
      onToast(res.error || 'Import failed.', 'error');
      return;
    }
    onToast(
      `Imported ${res.importedCount} entr(ies), skipped ${res.skippedDuplicates} dup(s), redacted ${res.redactedCount}.`,
      'success'
    );
  };

  const handleSaveSession = () => {
    const id = `sess_${Date.now()}`;
    const saved = saveSessionSnapshotInRuntime({
      id,
      workspaceId: effectiveWorkspaceId || 'default-workspace',
      title: sessTitle.trim() || `Session ${new Date().toLocaleTimeString()}`,
      origin: 'terminal',
      objective: sessObjective.trim() || 'Ongoing project task',
      activeFiles: sessFiles.split(',').map((s) => s.trim()).filter(Boolean),
      recentNotes: sessNotes.split('\n').map((s) => s.trim()).filter(Boolean),
    });
    setSessTitle('');
    setSessObjective('');
    setSessNotes('');
    setSessFiles('');
    onToast(`Saved session snapshot: ${saved.title}`, 'success');
  };

  const handleCompactNow = () => {
    const latest = workspaceSessions[0];
    const compacted = compactCurrentSessionInRuntime({
      sessionId: latest?.id,
      workspaceId: effectiveWorkspaceId || 'default-workspace',
      title: sessTitle.trim() || latest?.title || 'Compacted Task Session',
      origin: 'terminal',
      objective: sessObjective.trim() || latest?.objective || 'Continue current workspace task',
      notes: sessNotes.trim()
        ? sessNotes.split('\n').map((s) => s.trim()).filter(Boolean)
        : latest?.recentNotes || [],
      modifiedFiles: sessFiles.trim()
        ? sessFiles.split(',').map((s) => s.trim()).filter(Boolean)
        : latest?.activeFiles || [],
    });
    onToast(`Compacted "${compacted.title}" for session recovery.`, 'success');
  };

  const handleImportClaudeMd = () => {
    if (!claudePasteBody.trim()) {
      onToast('Paste CLAUDE.md, rule, or MEMORY.md content first.', 'error');
      return;
    }
    const res = importClaudeMemoryInRuntime({
      filePath: claudePastePath.trim() || 'CLAUDE.md',
      relativePath: claudePastePath.trim() || 'CLAUDE.md',
      rawContent: claudePasteBody,
      workspaceId: claudePasteScope === 'project' ? effectiveWorkspaceId : undefined,
      scope: claudePasteScope,
    });
    setClaudePasteBody('');
    onToast(
      `Imported ${res.importedCount} ${res.layer} entr(ies)${res.redactedCount ? `, ${res.redactedCount} redacted` : ''}${res.injectionFlaggedCount ? `, ${res.injectionFlaggedCount} flagged` : ''}.`,
      'success'
    );
  };

  const handleExportClaudeMd = () => {
    const md = exportMemoriesToClaudeMarkdown(
      scopedEntries.filter((e) => e.scope === 'project' || e.scope === 'user'),
      'CLAUDE.md'
    );
    triggerDownload('CLAUDE.md', md, 'text/markdown');
    onToast('Exported verified memories to CLAUDE.md.', 'success');
  };

  const trace = liveContext.contextTrace;
  const budgetPct = Math.min(100, Math.round((trace.memoryUsedTokens / Math.max(1, trace.memoryBudgetTokens)) * 100));

  return (
    <div className="space-y-2.5 text-[10px] text-tc-text-2">
      {/* Compact 3+2 sub-tab bar tailored for ~240px sidebar (zero label truncation) */}
      <div className="space-y-1 rounded border border-tc-border bg-tc-panel p-1">
        <div className="grid grid-cols-3 gap-1">
          {(
            [
              ['overview', 'Overview'],
              ['explorer', `Explore (${stats.total})`],
              ['context', 'Context'],
            ] as Array<[MemorySubTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`rounded px-1.5 py-1 text-[9.5px] font-medium whitespace-nowrap transition ${
                tab === id
                  ? 'bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 ring-1 ring-emerald-500/40'
                  : 'text-tc-muted hover:bg-tc-elevated hover:text-tc-text-2'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-1">
          {(
            [
              ['sessions', `Sessions (${stats.sessions})`],
              ['claudemd', 'CLAUDE.md'],
            ] as Array<[MemorySubTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`rounded px-1.5 py-1 text-[9.5px] font-medium whitespace-nowrap transition ${
                tab === id
                  ? 'bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 ring-1 ring-emerald-500/40'
                  : 'text-tc-muted hover:bg-tc-elevated hover:text-tc-text-2'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* ================= OVERVIEW ================= */}
      {tab === 'overview' && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-1.5">
            <div className="rounded border border-tc-border bg-tc-surface p-2">
              <div className="text-[9px] uppercase tracking-wider text-tc-subtle">Memories</div>
              <div className="mt-0.5 text-sm font-semibold text-tc-text">{stats.total}</div>
              <div className="text-[9px] text-emerald-700 dark:text-emerald-300">{stats.pinned} pinned</div>
            </div>
            <div className="rounded border border-tc-border bg-tc-surface p-2">
              <div className="text-[9px] uppercase tracking-wider text-tc-subtle">Pending</div>
              <div className="mt-0.5 text-sm font-semibold text-amber-800 dark:text-amber-200">{stats.candidates}</div>
              <div className="text-[9px] text-tc-subtle">{stats.conflicts} conflict(s)</div>
            </div>
            <div className="rounded border border-tc-border bg-tc-surface p-2">
              <div className="text-[9px] uppercase tracking-wider text-tc-subtle">Retrieval</div>
              <div className="mt-0.5 font-mono text-[10px] font-semibold text-sky-700 dark:text-sky-300">{trace.retrievalMode}</div>
              <div className="text-[9px] text-tc-subtle whitespace-nowrap">no embeddings</div>
            </div>
            <div className="rounded border border-tc-border bg-tc-surface p-2">
              <div className="text-[9px] uppercase tracking-wider text-tc-subtle">Sessions</div>
              <div className="mt-0.5 text-sm font-semibold text-tc-text">{stats.sessions}</div>
              <div className="text-[9px] text-tc-subtle">{stats.deleted} deleted</div>
            </div>
          </div>

          {/* Scope indicator */}
          <div className="rounded border border-tc-border bg-tc-surface p-2 space-y-1.5">
            <div className="flex items-center justify-between text-[9.5px]">
              <span className="text-tc-muted">Workspace Scope</span>
              <span className="truncate font-mono text-tc-text-2 max-w-[115px]">{effectiveWorkspaceId || 'global'}</span>
            </div>
            <label className="flex items-center justify-between gap-2 text-[9.5px]">
              <span className="text-tc-text-2">Auto-extract memories</span>
              <input
                type="checkbox"
                checked={unifiedSnap.memoryAutoExtract}
                onChange={(e) => setMemorySettingsInRuntime({ autoExtract: e.target.checked })}
                className="accent-emerald-500"
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-[9.5px]">
              <span className="text-tc-text-2">Auto-approve low-risk facts</span>
              <input
                type="checkbox"
                checked={unifiedSnap.memoryAutoApproveLowRisk}
                onChange={(e) => setMemorySettingsInRuntime({ autoApproveLowRisk: e.target.checked })}
                className="accent-emerald-500"
              />
            </label>
          </div>

          {/* Quick Extraction */}
          <div className="rounded border border-tc-border bg-tc-surface p-2 space-y-1.5">
            <div className="flex items-center gap-1 text-[9.5px] font-medium text-tc-text-2">
              <Sparkles className="h-3 w-3 text-emerald-700 dark:text-emerald-400" />
              Extract Candidate Memories
            </div>
            <textarea
              value={extractDraft}
              onChange={(e) => setExtractDraft(e.target.value)}
              rows={2}
              placeholder="Paste notes or decisions to extract..."
              className="w-full rounded border border-tc-border bg-tc-panel p-1.5 text-[10px] text-tc-text-2 outline-none focus:border-emerald-500/40"
            />
            <button
              type="button"
              onClick={handleExtract}
              className="w-full rounded border border-emerald-500/35 bg-emerald-500/15 py-1 text-[9.5px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
            >
              Extract to Review Queue
            </button>
          </div>

          {/* Quick Actions */}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                const r = rebuildMemoryIndexInRuntime();
                onToast(`Reindexed ${r.total} memories (${r.conflicts} conflict(s)).`, 'success');
              }}
              className="flex items-center justify-center gap-1 rounded border border-tc-border bg-tc-surface py-1 text-[9.5px] text-tc-text-2 hover:border-tc-border-strong"
            >
              <RefreshCw className="h-3 w-3" /> Reindex
            </button>
            <button
              type="button"
              onClick={() => {
                const n = mergeMemoryDuplicatesInRuntime(effectiveWorkspaceId);
                onToast(n > 0 ? `Merged ${n} duplicate(s).` : 'No duplicates found.', n > 0 ? 'success' : 'info');
              }}
              className="flex items-center justify-center gap-1 rounded border border-tc-border bg-tc-surface py-1 text-[9.5px] text-tc-text-2 hover:border-tc-border-strong"
            >
              Merge ({stats.duplicates})
            </button>
            <button
              type="button"
              onClick={handleExportBundle}
              className="flex items-center justify-center gap-1 rounded border border-tc-border bg-tc-surface py-1 text-[9.5px] text-tc-text-2 hover:border-tc-border-strong"
            >
              <Download className="h-3 w-3" /> Export
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center justify-center gap-1 rounded border border-tc-border bg-tc-surface py-1 text-[9.5px] text-tc-text-2 hover:border-tc-border-strong"
            >
              <Upload className="h-3 w-3" /> Import
            </button>
            <input ref={fileInputRef} type="file" accept=".json" className="hidden" onChange={handleImportBundleFile} />
          </div>

          {conflicts.length > 0 && (
            <div className="rounded border border-amber-500/35 bg-amber-500/10 p-2 space-y-1">
              <div className="flex items-center gap-1 text-[9.5px] font-medium text-amber-800 dark:text-amber-200">
                <AlertTriangle className="h-3 w-3" /> {conflicts.length} Memory Conflict(s)
              </div>
              {conflicts.slice(0, 3).map((c) => (
                <div key={c.id} className="text-[9px] text-amber-800 dark:text-amber-100/80">
                  [{c.kind}] {c.reason}
                </div>
              ))}
            </div>
          )}

          {/* Audit toggle */}
          <button
            type="button"
            onClick={() => setShowAudit((v) => !v)}
            className="flex w-full items-center justify-between rounded border border-tc-border bg-tc-surface px-2 py-1 text-[9.5px] text-tc-muted hover:text-tc-text-2"
          >
            <span className="flex items-center gap-1">
              <History className="h-3 w-3" /> Audit Log ({unifiedSnap.memoryAuditLog.length})
            </span>
            <span>{showAudit ? 'Hide' : 'Show'}</span>
          </button>
          {showAudit && (
            <div className="max-h-36 overflow-y-auto rounded border border-tc-border bg-tc-panel p-1.5 space-y-1">
              {unifiedSnap.memoryAuditLog.length === 0 ? (
                <div className="text-[9px] text-tc-subtle">No audit events recorded yet.</div>
              ) : (
                unifiedSnap.memoryAuditLog.slice(0, 20).map((a) => (
                  <div key={a.id} className="border-b border-tc-border pb-1 last:border-b-0">
                    <div className="flex items-center justify-between text-[8.5px] text-tc-subtle">
                      <span className="font-mono uppercase text-emerald-700 dark:text-emerald-300">{a.action}</span>
                      <span>{a.origin}</span>
                    </div>
                    <div className="text-[9px] text-tc-text-2">{a.detail}</div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* ================= EXPLORER ================= */}
      {tab === 'explorer' && (
        <div className="space-y-2">
          <div className="flex items-center gap-1">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-1.5 top-1.5 h-3 w-3 text-tc-subtle" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search memories..."
                className="w-full rounded border border-tc-border bg-tc-panel py-1 pl-6 pr-2 text-[10px] text-tc-text-2 outline-none focus:border-emerald-500/40"
              />
            </div>
            <button
              type="button"
              onClick={() => setShowAdd((v) => !v)}
              className="rounded border border-emerald-500/40 bg-emerald-500/15 p-1 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
              title="Add memory"
            >
              {showAdd ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1">
            <select
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value as 'all' | MemoryScope)}
              className="rounded border border-tc-border bg-tc-surface px-1.5 py-1 text-[9.5px] text-tc-text-2"
            >
              <option value="all">All scopes</option>
              {SCOPE_OPTIONS.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              className="rounded border border-tc-border bg-tc-surface px-1.5 py-1 text-[9.5px] text-tc-text-2"
            >
              <option value="active">Active ({stats.total})</option>
              <option value="candidate">Candidates ({stats.candidates})</option>
              <option value="archived">Archived/Rejected</option>
              <option value="deleted">Deleted ({stats.deleted})</option>
              <option value="all">All statuses</option>
            </select>
          </div>

          {showAdd && (
            <div className="space-y-1.5 rounded border border-emerald-500/35 bg-tc-surface p-2">
              <div className="text-[9.5px] font-semibold text-emerald-800 dark:text-emerald-200">New Memory Entry</div>
              <div className="grid grid-cols-2 gap-1">
                <select
                  value={draftScope}
                  onChange={(e) => setDraftScope(e.target.value as MemoryScope)}
                  className="rounded border border-tc-border bg-tc-panel px-1 py-1 text-[9.5px] text-tc-text-2"
                >
                  {SCOPE_OPTIONS.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <select
                  value={draftCategory}
                  onChange={(e) => setDraftCategory(e.target.value as MemoryCategory)}
                  className="rounded border border-tc-border bg-tc-panel px-1 py-1 text-[9.5px] text-tc-text-2"
                >
                  {CATEGORY_OPTIONS.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <input
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="Memory title..."
                className="w-full rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[10px] text-tc-text-2 outline-none focus:border-emerald-500/40"
              />
              <textarea
                value={draftContent}
                onChange={(e) => setDraftContent(e.target.value)}
                rows={3}
                placeholder="Durable instruction, architecture decision, or preference..."
                className="w-full rounded border border-tc-border bg-tc-panel p-1.5 text-[10px] text-tc-text-2 outline-none focus:border-emerald-500/40"
              />
              <input
                value={draftTags}
                onChange={(e) => setDraftTags(e.target.value)}
                placeholder="Tags (comma-separated)"
                className="w-full rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[9.5px] text-tc-text-2"
              />
              <label className="flex items-center gap-1.5 text-[9.5px] text-tc-text-2">
                <input
                  type="checkbox"
                  checked={draftPinned}
                  onChange={(e) => setDraftPinned(e.target.checked)}
                  className="accent-emerald-500"
                />
                Pin into every context assembly
              </label>
              <button
                type="button"
                onClick={handleAddMemory}
                className="w-full rounded bg-emerald-500/25 py-1 text-[10px] font-medium text-emerald-800 dark:text-emerald-100 hover:bg-emerald-500/35"
              >
                Save Memory
              </button>
            </div>
          )}

          {editingEntry && (
            <div className="space-y-1.5 rounded border border-sky-500/35 bg-tc-surface p-2">
              <div className="flex items-center justify-between text-[9.5px] text-sky-800 dark:text-sky-200">
                <span>Edit v{editingEntry.version}</span>
                <button type="button" onClick={() => setEditingEntry(null)} className="text-tc-muted hover:text-tc-text-2">
                  <X className="h-3 w-3" />
                </button>
              </div>
              <input
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="w-full rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[10px] text-tc-text-2"
              />
              <textarea
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
                rows={3}
                className="w-full rounded border border-tc-border bg-tc-panel p-1.5 text-[10px] text-tc-text-2"
              />
              <button
                type="button"
                onClick={handleSaveEdit}
                className="w-full rounded bg-sky-500/25 py-1 text-[10px] font-medium text-sky-800 dark:text-sky-100 hover:bg-sky-500/35"
              >
                Save Version {editingEntry.version + 1}
              </button>
            </div>
          )}

          {filteredEntries.length === 0 ? (
            <div className="rounded border border-dashed border-tc-border p-3 text-center text-[9.5px] text-tc-subtle">
              No matching memory entries.
            </div>
          ) : (
            <div className="space-y-1.5">
              {filteredEntries.map((e) => (
                <div key={e.id} className="rounded border border-tc-border bg-tc-surface p-2 space-y-1">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="rounded bg-tc-elevated px-1 text-[8.5px] font-mono text-sky-700 dark:text-sky-300">{e.scope}</span>
                    <span className="rounded bg-tc-elevated px-1 text-[8.5px] text-tc-muted">{e.category}</span>
                    <span className="text-[8.5px] text-tc-subtle">v{e.version}</span>
                    {e.pinned && <span className="text-[8.5px] text-amber-700 dark:text-amber-300">★ pinned</span>}
                    {e.verificationStatus === 'candidate' && (
                      <span className="rounded bg-amber-500/20 px-1 text-[8.5px] text-amber-800 dark:text-amber-200">candidate</span>
                    )}
                    {e.redactedSecrets && (
                      <span className="rounded bg-rose-500/20 px-1 text-[8.5px] text-rose-800 dark:text-rose-200">redacted</span>
                    )}
                    {e.injectionFlagged && (
                      <span className="flex items-center gap-0.5 rounded bg-rose-500/20 px-1 text-[8.5px] text-rose-800 dark:text-rose-200">
                        <ShieldAlert className="h-2.5 w-2.5" /> guarded
                      </span>
                    )}
                  </div>
                  <div className="font-medium text-tc-text break-words">{e.title}</div>
                  <div className="text-[9.5px] text-tc-muted whitespace-pre-wrap break-words line-clamp-3">
                    {e.content}
                  </div>
                  <div className="text-[8.5px] text-tc-subtle">
                    {e.source} · conf {Math.round(e.confidence * 100)}%
                  </div>

                  {/* Actions */}
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {e.deletedAt ? (
                      <button
                        type="button"
                        onClick={() => {
                          restoreMemoryInRuntime(e.id);
                          onToast(`Restored "${e.title}"`, 'success');
                        }}
                        className="flex items-center gap-0.5 rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 text-[9px] text-emerald-800 dark:text-emerald-200"
                      >
                        <RotateCcw className="h-2.5 w-2.5" /> Restore
                      </button>
                    ) : (
                      <>
                        {e.verificationStatus === 'candidate' && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                reviewMemoryCandidateInRuntime(e.id, 'approve');
                                onToast(`Approved "${e.title}"`, 'success');
                              }}
                              className="flex items-center gap-0.5 rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 text-[9px] text-emerald-800 dark:text-emerald-200"
                            >
                              <Check className="h-2.5 w-2.5" /> Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => reviewMemoryCandidateInRuntime(e.id, 'reject')}
                              className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[9px] text-rose-800 dark:text-rose-200"
                            >
                              Reject
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => togglePinMemoryInRuntime(e.id)}
                          className="rounded border border-tc-border bg-tc-elevated p-0.5 text-tc-text-2 hover:text-amber-300"
                          title={e.pinned ? 'Unpin' : 'Pin'}
                        >
                          {e.pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingEntry(e);
                            setEditTitle(e.title);
                            setEditContent(e.content);
                          }}
                          className="rounded border border-tc-border bg-tc-elevated px-1.5 py-0.5 text-[9px] text-tc-text-2 hover:text-sky-200"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => reviewMemoryCandidateInRuntime(e.id, 'archive')}
                          className="rounded border border-tc-border bg-tc-elevated p-0.5 text-tc-muted hover:text-tc-text-2"
                          title="Archive"
                        >
                          <Archive className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setHistoryEntryId(historyEntryId === e.id ? null : e.id)}
                          className="rounded border border-tc-border bg-tc-elevated p-0.5 text-tc-muted hover:text-tc-text-2"
                          title="Version history"
                        >
                          <History className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            deleteMemoryInRuntime(e.id);
                            onToast(`Soft-deleted "${e.title}"`, 'info');
                          }}
                          className="rounded border border-tc-border bg-tc-elevated p-0.5 text-tc-muted hover:text-rose-300"
                          title="Delete"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </>
                    )}
                  </div>

                  {historyEntryId === e.id && (
                    <div className="mt-1 rounded border border-tc-border bg-tc-panel p-1.5 space-y-1">
                      <div className="text-[8.5px] font-semibold text-tc-muted">
                        History ({e.history.length} prior version(s))
                      </div>
                      {e.history.length === 0 ? (
                        <div className="text-[8.5px] text-tc-subtle">Original version (v1).</div>
                      ) : (
                        e.history.map((h) => (
                          <div key={h.version} className="border-t border-tc-border pt-1 text-[8.5px] text-tc-muted">
                            <span className="font-mono text-sky-700 dark:text-sky-300">v{h.version}</span> · {h.title}
                            {h.reason && <span className="text-tc-subtle"> ({h.reason})</span>}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ================= CONTEXT INSPECTOR ================= */}
      {tab === 'context' && (
        <div className="space-y-2">
          <div className="rounded border border-tc-border bg-tc-surface p-2 space-y-1.5">
            <label className="text-[9.5px] font-medium text-tc-text-2">Test Context Query</label>
            <input
              value={inspectorQuery}
              onChange={(e) => setInspectorQuery(e.target.value)}
              className="w-full rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[10px] text-tc-text-2 outline-none focus:border-emerald-500/40"
            />
            <div className="flex items-center justify-between text-[9px] text-tc-muted">
              <span>Mode: <strong className="font-mono text-sky-700 dark:text-sky-300">{trace.retrievalMode}</strong></span>
              <span>Dedup: {trace.deduplicatedCount}</span>
            </div>
            <div>
              <div className="flex items-center justify-between text-[9px] text-tc-muted">
                <span>Memory Budget</span>
                <span className="font-mono text-tc-text-2">
                  {trace.memoryUsedTokens}/{trace.memoryBudgetTokens} tok
                </span>
              </div>
              <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded bg-tc-elevated">
                <div className="h-full bg-emerald-500/70" style={{ width: `${budgetPct}%` }} />
              </div>
            </div>
            <div className="text-[9px] text-tc-subtle">
              Total used: {trace.totalUsedTokens} / {trace.totalBudgetTokens} tok (reserve {trace.responseReserveTokens})
            </div>
          </div>

          {trace.injectionWarnings.length > 0 && (
            <div className="rounded border border-rose-500/35 bg-rose-500/10 p-2 space-y-0.5">
              <div className="text-[9.5px] font-medium text-rose-800 dark:text-rose-200">Injection Warnings</div>
              {trace.injectionWarnings.map((w, i) => (
                <div key={i} className="text-[9px] text-rose-800 dark:text-rose-100/80">{w}</div>
              ))}
            </div>
          )}

          <div className="rounded border border-tc-border bg-tc-surface p-2 space-y-1">
            <div className="text-[9.5px] font-medium text-emerald-700 dark:text-emerald-300">Included ({trace.included.length})</div>
            {trace.included.map((item) => (
              <div key={item.id} className="border-t border-tc-border pt-1 text-[9px]">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate font-medium text-tc-text-2">{item.label}</span>
                  <span className="shrink-0 font-mono text-tc-muted">{item.tokens}t</span>
                </div>
                <div className="text-[8.5px] text-tc-subtle">
                  p{item.priority} · {item.reason}
                </div>
              </div>
            ))}
          </div>

          {trace.omitted.length > 0 && (
            <div className="rounded border border-tc-border bg-tc-surface p-2 space-y-1">
              <div className="text-[9.5px] font-medium text-amber-700 dark:text-amber-300">Omitted ({trace.omitted.length})</div>
              {trace.omitted.map((item) => (
                <div key={item.id} className="border-t border-tc-border pt-1 text-[9px]">
                  <div className="font-medium text-tc-text-2">{item.label}</div>
                  <div className="text-[8.5px] text-tc-subtle">{item.reason}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ================= SESSIONS & COMPACTION ================= */}
      {tab === 'sessions' && (
        <div className="space-y-2">
          <div className="rounded border border-tc-border bg-tc-surface p-2 space-y-1.5">
            <div className="text-[9.5px] font-medium text-tc-text-2">Save / Compact Session</div>
            <input
              value={sessTitle}
              onChange={(e) => setSessTitle(e.target.value)}
              placeholder="Session title..."
              className="w-full rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[10px] text-tc-text-2"
            />
            <input
              value={sessObjective}
              onChange={(e) => setSessObjective(e.target.value)}
              placeholder="Current objective..."
              className="w-full rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[10px] text-tc-text-2"
            />
            <input
              value={sessFiles}
              onChange={(e) => setSessFiles(e.target.value)}
              placeholder="Active files (comma-separated)"
              className="w-full rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[9.5px] text-tc-text-2"
            />
            <textarea
              value={sessNotes}
              onChange={(e) => setSessNotes(e.target.value)}
              rows={2}
              placeholder="Progress notes (one per line, e.g. 'Completed auth', 'TODO: add tests')"
              className="w-full rounded border border-tc-border bg-tc-panel p-1.5 text-[9.5px] text-tc-text-2"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={handleSaveSession}
                className="rounded border border-tc-border bg-tc-surface py-1 text-[9.5px] text-tc-text-2 hover:border-tc-border-strong"
              >
                Save Snapshot
              </button>
              <button
                type="button"
                onClick={handleCompactNow}
                className="rounded border border-emerald-500/35 bg-emerald-500/15 py-1 text-[9.5px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
              >
                Compact Now
              </button>
            </div>
          </div>

          {workspaceSessions.length === 0 ? (
            <div className="rounded border border-dashed border-tc-border p-3 text-center text-[9.5px] text-tc-subtle">
              No saved sessions yet.
            </div>
          ) : (
            workspaceSessions.map((s) => (
              <div key={s.id} className="rounded border border-tc-border bg-tc-surface p-2 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate font-medium text-tc-text">{s.title}</span>
                  <span className="rounded bg-tc-elevated px-1 font-mono text-[8.5px] text-sky-700 dark:text-sky-300">{s.origin}</span>
                </div>
                <div className="text-[9px] text-tc-muted">Objective: {s.objective}</div>
                {s.summary && (
                  <div className="space-y-0.5 rounded bg-tc-panel p-1.5 text-[8.5px] text-tc-muted">
                    <div>Completed: {s.summary.completedSteps.length} · Pending: {s.summary.outstandingTasks.length}</div>
                    {s.summary.decisions.length > 0 && <div>Decisions: {s.summary.decisions.length}</div>}
                    {s.summary.modifiedFiles.length > 0 && (
                      <div className="truncate">Files: {s.summary.modifiedFiles.join(', ')}</div>
                    )}
                  </div>
                )}
                <div className="flex gap-1 pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      const resumed = resumeSessionInRuntime(s.id, 'terminal');
                      if (resumed) {
                        onToast(`Resumed "${resumed.title}" in shared runtime.`, 'success');
                        if (onInsertPrompt) {
                          onInsertPrompt(`Resume task: ${resumed.objective}`);
                        }
                      }
                    }}
                    className="rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[9px] text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
                  >
                    Resume
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      compactCurrentSessionInRuntime({ sessionId: s.id, origin: s.origin });
                      onToast(`Compacted "${s.title}".`, 'success');
                    }}
                    className="rounded border border-tc-border bg-tc-elevated px-2 py-0.5 text-[9px] text-tc-text-2"
                  >
                    Compact
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* ================= CLAUDE.MD & RULES ================= */}
      {tab === 'claudemd' && (
        <div className="space-y-2">
          <div className="space-y-1.5 rounded border border-tc-border bg-tc-surface p-2">
            <label className="text-[9.5px] font-medium text-tc-muted">Output Style</label>
            <select
              value={outputStyle}
              onChange={(e) => onChangeOutputStyle(e.target.value)}
              className="w-full rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10px] text-tc-text-2"
            >
              <option value="default">Default (concise engineer)</option>
              <option value="explanatory">Explanatory</option>
              <option value="learning">Learning / guided</option>
            </select>
            <label className="block pt-1 text-[9.5px] font-medium text-tc-muted">Append System Prompt</label>
            <textarea
              value={systemPromptAppend}
              onChange={(e) => onChangeSystemPromptAppend(e.target.value)}
              rows={2}
              placeholder="Extra rules applied to every turn..."
              className="w-full rounded border border-tc-border bg-tc-surface p-1.5 text-[10px] text-tc-text-2 outline-none focus:border-emerald-500/40"
            />
          </div>

          <div className="space-y-1.5 rounded border border-tc-border bg-tc-surface p-2">
            <div className="flex items-center gap-1 text-[9.5px] font-medium text-tc-text-2">
              <FileText className="h-3 w-3 text-sky-700 dark:text-sky-300" /> Import CLAUDE.md / MEMORY.md
            </div>
            <div className="grid grid-cols-2 gap-1">
              <input
                value={claudePastePath}
                onChange={(e) => setClaudePastePath(e.target.value)}
                placeholder="CLAUDE.md"
                className="rounded border border-tc-border bg-tc-panel px-1.5 py-1 text-[9.5px] text-tc-text-2"
              />
              <select
                value={claudePasteScope}
                onChange={(e) => setClaudePasteScope(e.target.value as 'project' | 'user')}
                className="rounded border border-tc-border bg-tc-panel px-1 py-1 text-[9.5px] text-tc-text-2"
              >
                <option value="project">Project scope</option>
                <option value="user">User/Global</option>
              </select>
            </div>
            <textarea
              value={claudePasteBody}
              onChange={(e) => setClaudePasteBody(e.target.value)}
              rows={3}
              placeholder="Paste Markdown instructions (secrets redacted, injection screened)..."
              className="w-full rounded border border-tc-border bg-tc-panel p-1.5 text-[9.5px] text-tc-text-2"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={handleImportClaudeMd}
                className="rounded border border-emerald-500/35 bg-emerald-500/15 py-1 text-[9.5px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
              >
                Import to Memory
              </button>
              <button
                type="button"
                onClick={handleExportClaudeMd}
                className="rounded border border-tc-border bg-tc-surface py-1 text-[9.5px] text-tc-text-2 hover:border-tc-border-strong"
              >
                Export CLAUDE.md
              </button>
            </div>
          </div>

          <div className="text-[9px] text-tc-subtle">
            Priority: global CLAUDE.md → user rules → project CLAUDE.md → path-scoped rules → nested CLAUDE.md → MEMORY.md.
          </div>

          {mergedRules.length === 0 ? (
            <div className="rounded border border-dashed border-tc-border p-3 text-center text-[9.5px] text-tc-subtle">
              No CLAUDE.md, .claude/rules/*.md, or MEMORY.md files discovered.
            </div>
          ) : (
            [...mergedRules]
              .sort((a, b) => a.priority - b.priority)
              .map((r) => (
                <div key={r.id} className="rounded border border-tc-border bg-tc-surface p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-tc-text-2">{r.name}</span>
                    <span className="shrink-0 rounded bg-tc-elevated px-1 text-[8.5px] text-sky-700 dark:text-sky-300">{r.layer}</span>
                  </div>
                  {r.paths && <div className="mt-0.5 text-[8.5px] text-amber-700 dark:text-amber-300">paths: {r.paths.join(', ')}</div>}
                  <div className="mt-0.5 flex items-center justify-between text-[8.5px] text-tc-subtle">
                    <span>{r.charCount} chars</span>
                    {r.content && (
                      <button
                        type="button"
                        onClick={() => {
                          const res = importClaudeMemoryInRuntime({
                            filePath: r.filePath,
                            relativePath: r.relativePath,
                            rawContent: r.content || '',
                            workspaceId: r.scope === 'project' ? effectiveWorkspaceId : undefined,
                            scope: r.scope,
                          });
                          onToast(`Synced ${res.importedCount} entr(ies) from ${r.name}.`, 'success');
                        }}
                        className="text-emerald-700 dark:text-emerald-300 hover:underline"
                      >
                        Sync to Memory
                      </button>
                    )}
                  </div>
                </div>
              ))
          )}
        </div>
      )}
    </div>
  );
};
