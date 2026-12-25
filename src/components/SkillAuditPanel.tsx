import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileDiff,
  FolderSearch,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { AuditInventoryRecord, AuditReconciliationResult, SkillRecord } from '../shared/types';
import {
  exportReconciliationReport,
  parseAuditInventoryText,
  reconcileSkillsWithAudit,
} from '../lib/extensions';

interface SkillAuditPanelProps {
  skills: SkillRecord[];
  inventoryLabel: string;
  inventoryText: string;
  onSaveInventory: (label: string, rawText: string) => void;
  onClearInventory: () => void;
  onSelectSkill: (skillId: string) => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
  onClose: () => void;
}

type AuditSectionKey =
  | 'matching'
  | 'newFiles'
  | 'missingFiles'
  | 'changedFiles'
  | 'duplicateGroups'
  | 'pathDifferences'
  | 'invalid';

export const SkillAuditPanel: React.FC<SkillAuditPanelProps> = ({
  skills,
  inventoryLabel,
  inventoryText,
  onSaveInventory,
  onClearInventory,
  onSelectSkill,
  onToast,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState(inventoryText);
  const [showPaste, setShowPaste] = useState(!inventoryText);
  const [activeSection, setActiveSection] = useState<AuditSectionKey>('missingFiles');

  const parsed = useMemo(() => parseAuditInventoryText(inventoryText), [inventoryText]);
  const reconciliation: AuditReconciliationResult | null = useMemo(() => {
    if (!inventoryText.trim()) return null;
    return reconcileSkillsWithAudit(skills, parsed.records, parsed.invalid);
  }, [skills, inventoryText, parsed]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      onSaveInventory(file.name, text);
      setDraft(text);
      setShowPaste(false);
      onToast(`Loaded audit inventory "${file.name}".`, 'success');
    } catch {
      onToast('Could not read audit inventory file.', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleApplyPaste = () => {
    if (!draft.trim()) {
      onToast('Paste an audit JSON or newline-separated SKILL.md path list first.', 'info');
      return;
    }
    const check = parseAuditInventoryText(draft);
    if (check.records.length === 0 && check.invalid.length > 0) {
      onToast(check.invalid[0].reason, 'error');
      return;
    }
    onSaveInventory('Pasted Inventory', draft);
    setShowPaste(false);
    onToast(`Loaded ${check.records.length} audit record(s) for reconciliation.`, 'success');
  };

  const handleExportReport = () => {
    if (!reconciliation) return;
    const json = exportReconciliationReport(reconciliation);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tricode-skill-audit-reconciliation.json';
    a.click();
    URL.revokeObjectURL(url);
    onToast('Exported audit reconciliation report.', 'success');
  };

  const sectionButtons: Array<{ key: AuditSectionKey; label: string; count: number; color: string }> = reconciliation
    ? [
        { key: 'matching', label: 'Match', count: reconciliation.matching.length, color: 'text-emerald-700 dark:text-emerald-300' },
        { key: 'newFiles', label: 'New', count: reconciliation.newFiles.length, color: 'text-sky-700 dark:text-sky-300' },
        { key: 'missingFiles', label: 'Missing', count: reconciliation.missingFiles.length, color: 'text-amber-700 dark:text-amber-300' },
        { key: 'changedFiles', label: 'Changed', count: reconciliation.changedFiles.length, color: 'text-orange-700 dark:text-orange-300' },
        { key: 'duplicateGroups', label: 'Dupes', count: reconciliation.duplicateGroups.length, color: 'text-violet-700 dark:text-violet-300' },
        { key: 'pathDifferences', label: 'Moved', count: reconciliation.pathDifferences.length, color: 'text-cyan-700 dark:text-cyan-300' },
        {
          key: 'invalid',
          label: 'Invalid',
          count: reconciliation.invalidAuditRecords.length + reconciliation.invalidLiveRecords.length,
          color: 'text-red-700 dark:text-red-300',
        },
      ]
    : [];

  return (
    <div className="space-y-2 rounded border border-sky-500/30 bg-tc-surface p-2">
      <div className="flex items-center justify-between gap-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <FileDiff className="h-3.5 w-3.5 shrink-0 text-sky-700 dark:text-sky-400" />
          <div className="min-w-0">
            <div className="truncate text-[10px] font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-300">
              Audit Reconciliation
            </div>
            <div className="truncate text-[9px] text-tc-subtle">
              {inventoryLabel || 'Load your 111-record audit JSON or path list'}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {reconciliation && (
            <button
              type="button"
              onClick={handleExportReport}
              className="rounded border border-tc-border bg-tc-surface p-1 text-tc-text-2 hover:border-sky-500/40"
              title="Export reconciliation report JSON"
              aria-label="Export reconciliation report JSON"
            >
              <Download className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="text-tc-subtle hover:text-tc-text-2"
            aria-label="Close audit panel"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center gap-1 text-[9px]">
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,.txt,.csv"
          className="hidden"
          onChange={(e) => void handleFileChange(e)}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center gap-1 rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20"
        >
          <Upload className="h-2.5 w-2.5" />
          <span>Load JSON/TXT</span>
        </button>
        <button
          type="button"
          onClick={() => setShowPaste((v) => !v)}
          className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 text-tc-text-2 hover:border-tc-border-strong"
        >
          {showPaste ? 'Hide Paste' : 'Paste List'}
        </button>
        {inventoryText && (
          <button
            type="button"
            onClick={() => {
              onClearInventory();
              setDraft('');
              setShowPaste(true);
            }}
            className="ml-auto flex items-center gap-0.5 rounded border border-red-500/30 px-1.5 py-0.5 text-red-700 dark:text-red-300 hover:bg-red-500/10"
          >
            <Trash2 className="h-2.5 w-2.5" />
            <span>Clear</span>
          </button>
        )}
      </div>

      {showPaste && (
        <div className="space-y-1">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={4}
            placeholder='Paste audit JSON ({ "records": [...] } or [...]) or one SKILL.md path per line'
            className="w-full rounded border border-tc-border bg-tc-panel p-1.5 font-mono text-[9px] text-tc-text-2 outline-none focus:border-sky-500/40"
          />
          <button
            type="button"
            onClick={handleApplyPaste}
            className="rounded bg-sky-600 px-2 py-0.5 text-[9px] font-medium text-white hover:bg-sky-500"
          >
            Reconcile Against Live Scan
          </button>
        </div>
      )}

      {/* Distinction breakdown */}
      {reconciliation && (
        <>
          <div className="grid grid-cols-3 gap-1 rounded border border-tc-border bg-tc-panel p-1.5 text-center text-[9px]">
            <div>
              <div className="font-semibold text-tc-text-2">{reconciliation.auditTotal}</div>
              <div className="text-tc-subtle">audit rows</div>
            </div>
            <div>
              <div className="font-semibold text-emerald-700 dark:text-emerald-300">{reconciliation.liveSummary.skillFiles}</div>
              <div className="text-tc-subtle">SKILL.md files</div>
            </div>
            <div>
              <div className="font-semibold text-tc-text-2">{reconciliation.liveSummary.skillDirectories}</div>
              <div className="text-tc-subtle">skill dirs</div>
            </div>
            <div>
              <div className="font-semibold text-sky-700 dark:text-sky-300">{reconciliation.liveSummary.uniqueSkillNames}</div>
              <div className="text-tc-subtle">uniq names</div>
            </div>
            <div>
              <div className="font-semibold text-violet-700 dark:text-violet-300">{reconciliation.liveSummary.uniqueContentHashes}</div>
              <div className="text-tc-subtle">uniq hashes</div>
            </div>
            <div>
              <div className="font-semibold text-amber-700 dark:text-amber-300">{reconciliation.liveSummary.importedRecords}</div>
              <div className="text-tc-subtle">imported</div>
            </div>
          </div>

          <div className="flex flex-wrap gap-1">
            {sectionButtons.map((sec) => (
              <button
                key={sec.key}
                type="button"
                onClick={() => setActiveSection(sec.key)}
                className={`rounded border px-1.5 py-0.5 text-[9px] ${
                  activeSection === sec.key
                    ? 'border-sky-500/40 bg-sky-500/15 text-white'
                    : 'border-tc-border bg-tc-surface text-tc-muted hover:text-tc-text-2'
                }`}
              >
                {sec.label} <span className={`font-semibold ${sec.color}`}>{sec.count}</span>
              </button>
            ))}
          </div>

          <div className="max-h-40 space-y-1 overflow-y-auto rounded border border-tc-border bg-tc-panel p-1.5 text-[9px]">
            {activeSection === 'matching' &&
              (reconciliation.matching.length === 0 ? (
                <div className="text-tc-subtle">No exact path matches yet. Run Deep Scan first.</div>
              ) : (
                reconciliation.matching.slice(0, 60).map((m, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => onSelectSkill(m.liveSkill.id)}
                    className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-tc-elevated"
                  >
                    <CheckCircle2 className="h-2.5 w-2.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                    <span className="truncate font-mono text-tc-text-2">{m.liveSkill.relativePath}</span>
                  </button>
                ))
              ))}

            {activeSection === 'newFiles' &&
              (reconciliation.newFiles.length === 0 ? (
                <div className="text-tc-subtle">No new files beyond audit inventory.</div>
              ) : (
                reconciliation.newFiles.slice(0, 60).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onSelectSkill(s.id)}
                    className="flex w-full items-center justify-between gap-1 rounded px-1 py-0.5 text-left hover:bg-tc-elevated"
                  >
                    <span className="truncate font-mono text-sky-700 dark:text-sky-300">{s.relativePath}</span>
                    <span className="shrink-0 text-tc-subtle">{s.name}</span>
                  </button>
                ))
              ))}

            {activeSection === 'missingFiles' &&
              (reconciliation.missingFiles.length === 0 ? (
                <div className="text-emerald-700 dark:text-emerald-300">All audit records matched live files.</div>
              ) : (
                reconciliation.missingFiles.slice(0, 60).map((r: AuditInventoryRecord, i) => (
                  <div key={i} className="flex items-center gap-1 px-1 py-0.5 text-amber-800 dark:text-amber-200">
                    <FolderSearch className="h-2.5 w-2.5 shrink-0 text-amber-700 dark:text-amber-400" />
                    <span className="truncate font-mono">{r.relativePath || r.path || r.name}</span>
                  </div>
                ))
              ))}

            {activeSection === 'changedFiles' &&
              (reconciliation.changedFiles.length === 0 ? (
                <div className="text-tc-subtle">No hash changes detected.</div>
              ) : (
                reconciliation.changedFiles.slice(0, 60).map((c, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => onSelectSkill(c.liveSkill.id)}
                    className="w-full rounded px-1 py-0.5 text-left hover:bg-tc-elevated"
                  >
                    <div className="truncate font-mono text-orange-700 dark:text-orange-300">{c.liveSkill.relativePath}</div>
                    <div className="font-mono text-[8px] text-tc-subtle">
                      audit:{c.auditHash.slice(0, 10)} → live:{c.liveHash.slice(0, 10)}
                    </div>
                  </button>
                ))
              ))}

            {activeSection === 'duplicateGroups' &&
              (reconciliation.duplicateGroups.length === 0 ? (
                <div className="text-tc-subtle">No duplicate content hashes found.</div>
              ) : (
                reconciliation.duplicateGroups.slice(0, 40).map((g) => (
                  <div key={g.hash} className="rounded border border-violet-500/20 bg-violet-500/5 p-1">
                    <div className="font-mono text-[8px] text-violet-700 dark:text-violet-300">
                      SHA: {g.hash.slice(0, 16)} ({g.skills.length} files)
                    </div>
                    {g.skills.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => onSelectSkill(s.id)}
                        className="block w-full truncate text-left font-mono text-[8px] text-tc-text-2 hover:text-white"
                      >
                        • {s.relativePath}
                      </button>
                    ))}
                  </div>
                ))
              ))}

            {activeSection === 'pathDifferences' &&
              (reconciliation.pathDifferences.length === 0 ? (
                <div className="text-tc-subtle">No moved/renamed paths detected.</div>
              ) : (
                reconciliation.pathDifferences.slice(0, 60).map((d, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => onSelectSkill(d.liveSkill.id)}
                    className="w-full rounded px-1 py-0.5 text-left hover:bg-tc-elevated"
                  >
                    <div className="truncate text-cyan-700 dark:text-cyan-300">
                      [{d.reason}] {d.auditRecord.relativePath || d.auditRecord.path || d.auditRecord.name}
                    </div>
                    <div className="truncate font-mono text-[8px] text-tc-muted">→ {d.liveSkill.relativePath}</div>
                  </button>
                ))
              ))}

            {activeSection === 'invalid' &&
              (reconciliation.invalidAuditRecords.length === 0 && reconciliation.invalidLiveRecords.length === 0 ? (
                <div className="text-emerald-700 dark:text-emerald-300">No invalid records found.</div>
              ) : (
                <>
                  {reconciliation.invalidAuditRecords.slice(0, 30).map((inv, i) => (
                    <div key={`a_${i}`} className="flex items-start gap-1 text-red-700 dark:text-red-300">
                      <AlertTriangle className="mt-0.5 h-2.5 w-2.5 shrink-0" />
                      <span>Audit #{inv.index}: {inv.reason}</span>
                    </div>
                  ))}
                  {reconciliation.invalidLiveRecords.slice(0, 30).map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => onSelectSkill(s.id)}
                      className="flex w-full items-start gap-1 text-left text-amber-700 dark:text-amber-300 hover:text-white"
                    >
                      <AlertTriangle className="mt-0.5 h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">{s.relativePath}: {s.scanError || s.parseErrors[0] || 'parse error'}</span>
                    </button>
                  ))}
                </>
              ))}
          </div>
        </>
      )}
    </div>
  );
};
