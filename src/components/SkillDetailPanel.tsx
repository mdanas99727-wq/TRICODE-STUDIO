import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileCode2,
  ShieldAlert,
  Wrench,
  X,
} from 'lucide-react';
import type { BridgeConfig, SkillActivationMode, SkillActivationRecord, SkillImportMode, SkillRecord } from '../shared/types';
import { bridgeReadExtResource } from '../lib/bridgeClient';
import { classifySkillLifecycleState, computeSkillReadiness, type LocalBinaryStatus } from '../lib/extensions';

interface SkillDetailPanelProps {
  skill: SkillRecord;
  bridge: BridgeConfig;
  isActive: boolean;
  activationMode?: SkillActivationMode;
  isExcluded?: boolean;
  onToggleExcluded?: (skill: SkillRecord) => void;
  activationInfo?: SkillActivationRecord | null;
  binaryStatuses: Record<string, LocalBinaryStatus>;
  connectedMcpNames: string[];
  importModeChoice: SkillImportMode;
  onChangeImportMode: (mode: SkillImportMode) => void;
  onImport: (skill: SkillRecord, mode: SkillImportMode) => void;
  onToggleEnabled: (skill: SkillRecord) => void;
  onActivateManual?: (skill: SkillRecord) => void;
  onRelease?: (skillId: string) => void;
  onInsertSlash: (slug: string) => void;
  onCheckDeps: () => void;
  onClose: () => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

export const SkillDetailPanel: React.FC<SkillDetailPanelProps> = ({
  skill,
  bridge,
  isActive,
  activationMode = 'automatic',
  isExcluded = false,
  onToggleExcluded,
  activationInfo,
  binaryStatuses,
  connectedMcpNames,
  importModeChoice,
  onChangeImportMode,
  onImport,
  onToggleEnabled,
  onActivateManual,
  onRelease,
  onInsertSlash,
  onCheckDeps,
  onClose,
  onToast,
}) => {
  const [showFullBody, setShowFullBody] = useState(false);
  const [showFrontmatter, setShowFrontmatter] = useState(false);
  const [resourcePreview, setResourcePreview] = useState<{ path: string; content: string } | null>(null);
  const [loadingResource, setLoadingResource] = useState(false);

  const readiness = computeSkillReadiness(skill, binaryStatuses, connectedMcpNames);
  const lifecycle = classifySkillLifecycleState(skill, {
    mode: activationMode,
    excludedIds: isExcluded ? [skill.id] : [],
    activeIds: isActive ? [skill.id] : [],
    binaryStatuses,
    connectedMcpServers: connectedMcpNames,
  });
  const fullHash = skill.sha256 || skill.contentHash;
  const fullText = skill.body || '';
  const isBodyLong = fullText.length > 1800;

  const compatBadgeClass = (status: SkillRecord['compatStatus']) => {
    switch (status) {
      case 'compatible':
        return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
      case 'partial':
        return 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30';
      case 'requires-local-tools':
        return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';
      case 'requires-mcp':
        return 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30';
      default:
        return 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30';
    }
  };

  const readinessBadgeClass = (status: typeof readiness.status) => {
    switch (status) {
      case 'verified':
        return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200';
      case 'needs-verification':
        return 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200';
      case 'missing-deps':
      case 'missing-mcp':
        return 'border-orange-500/30 bg-orange-500/10 text-orange-800 dark:text-orange-200';
      default:
        return 'border-red-500/30 bg-red-500/10 text-red-800 dark:text-red-200';
    }
  };

  const handleOpenResource = async (relPath: string) => {
    if (!bridge.connected) {
      onToast('Connect the Local Companion Bridge to inspect companion resource files.', 'info');
      return;
    }
    setLoadingResource(true);
    try {
      const res = await bridgeReadExtResource(bridge, skill.dirPath, relPath);
      setResourcePreview({ path: relPath, content: res.content });
    } catch (err) {
      onToast(err instanceof Error ? err.message : `Failed to read ${relPath}`, 'error');
    } finally {
      setLoadingResource(false);
    }
  };

  const handleCopyPath = async (val: string, label: string) => {
    try {
      await navigator.clipboard.writeText(val);
      onToast(`Copied ${label}.`, 'success');
    } catch {
      onToast('Clipboard copy blocked by browser.', 'info');
    }
  };

  return (
    <div className="space-y-2 rounded border border-emerald-500/35 bg-tc-surface p-2">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[12px] font-semibold text-emerald-700 dark:text-emerald-300">{skill.name}</div>
          <div className="flex items-center gap-1 truncate font-mono text-[9px] text-tc-muted" title={skill.filePath}>
            <span className="truncate">{skill.relativePath}</span>
            <button
              type="button"
              onClick={() => void handleCopyPath(skill.filePath, 'skill path')}
              className="shrink-0 text-tc-subtle hover:text-tc-text-2"
              title="Copy full original path"
              aria-label="Copy full original path"
            >
              <Copy className="h-2.5 w-2.5" />
            </button>
          </div>
          <div className="truncate text-[9px] text-tc-subtle">
            Source: {skill.sourceLabel} ({skill.sourceLibrary}) · Scope: {skill.scope}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-tc-subtle hover:text-tc-text-2"
          aria-label="Close skill details"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {skill.description && <p className="text-[10px] leading-snug text-tc-text-2">{skill.description}</p>}

      {/* Classification Badges */}
      <div className="flex flex-wrap gap-1 text-[9px]">
        <span className={`rounded border px-1 py-0.5 ${compatBadgeClass(skill.compatStatus)}`}>
          {skill.compatStatus}
        </span>
        <span className={`rounded border px-1 py-0.5 ${readinessBadgeClass(readiness.status)}`} title={readiness.detail}>
          {readiness.status === 'verified' ? 'verified' : readiness.status}
        </span>
        <span className="rounded border border-tc-border px-1 py-0.5 text-tc-muted">
          {skill.inaccessible ? 'scan: error' : skill.parseErrors.length ? 'scan: warn' : 'scan: ok'}
        </span>
        <span className="rounded border border-tc-border px-1 py-0.5 text-tc-text-2">
          {skill.imported ? `imported (${skill.importMode || 'ref'})` : 'not imported'}
        </span>
        {skill.duplicateOfId && (
          <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1 py-0.5 text-amber-700 dark:text-amber-300">
            duplicate hash
          </span>
        )}
      </div>

      {/* Original Path & SHA-256 */}
      <div className="space-y-0.5 rounded border border-tc-border bg-tc-panel p-1.5 font-mono text-[8.5px] text-tc-muted">
        <div className="break-all">
          <span className="text-tc-subtle">Path: </span>
          {skill.filePath}
        </div>
        <div className="flex items-center justify-between gap-1">
          <span className="truncate" title={fullHash}>
            <span className="text-tc-subtle">SHA-256: </span>
            {fullHash.slice(0, 24)}{fullHash.length > 24 ? '…' : ''}
          </span>
          <button
            type="button"
            onClick={() => void handleCopyPath(fullHash, 'SHA-256')}
            className="shrink-0 text-tc-subtle hover:text-tc-text-2"
            title="Copy full hash"
            aria-label="Copy full hash"
          >
            <Copy className="h-2.5 w-2.5" />
          </button>
        </div>
      </div>

      {/* Broken references warning */}
      {(skill.brokenReferences || []).length > 0 && (
        <div className="rounded border border-amber-500/30 bg-amber-500/10 p-1.5 text-[9px] text-amber-800 dark:text-amber-200">
          <div className="flex items-center gap-1 font-medium">
            <AlertTriangle className="h-3 w-3 shrink-0" />
            <span>Broken resource reference(s) ({skill.brokenReferences!.length})</span>
          </div>
          <div className="mt-0.5 font-mono text-[8.5px] text-amber-700 dark:text-amber-300/90">
            {skill.brokenReferences!.join(', ')}
          </div>
        </div>
      )}

      {/* Supporting resources, scripts, dependencies, MCP, env keys */}
      {(skill.scripts.length > 0 ||
        skill.references.length > 0 ||
        skill.assets.length > 0 ||
        skill.externalTools.length > 0 ||
        skill.envVarNames.length > 0 ||
        skill.mcpDependencies.length > 0) && (
        <div className="space-y-1 rounded border border-tc-border bg-tc-panel p-1.5 text-[9px]">
          {skill.scripts.length > 0 && (
            <div>
              <span className="text-tc-subtle">Scripts (read-only preview): </span>
              <div className="mt-0.5 flex flex-wrap gap-1">
                {skill.scripts.map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => void handleOpenResource(sc)}
                    className="inline-flex items-center gap-0.5 rounded border border-amber-500/30 bg-amber-500/10 px-1 py-0.5 font-mono text-[8.5px] text-amber-800 dark:text-amber-200 hover:bg-amber-500/20"
                  >
                    <FileCode2 className="h-2.5 w-2.5" />
                    <span>{sc}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {skill.references.length > 0 && (
            <div>
              <span className="text-tc-subtle">References: </span>
              <div className="mt-0.5 flex flex-wrap gap-1">
                {skill.references.map((rf) => (
                  <button
                    key={rf}
                    type="button"
                    onClick={() => void handleOpenResource(rf)}
                    className="rounded border border-tc-border bg-tc-surface px-1 py-0.5 font-mono text-[8.5px] text-tc-text-2 hover:border-sky-500/40"
                  >
                    {rf}
                  </button>
                ))}
              </div>
            </div>
          )}
          {skill.assets.length > 0 && (
            <div>
              <span className="text-tc-subtle">Assets: </span>
              <span className="font-mono text-tc-muted">{skill.assets.join(', ')}</span>
            </div>
          )}
          {skill.externalTools.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-tc-subtle">Tools:</span>
              {skill.externalTools.map((t) => {
                const st = binaryStatuses[t] ?? binaryStatuses[t.toLowerCase()];
                return (
                  <span
                    key={t}
                    className={`rounded border px-1 py-0.5 text-[8.5px] ${
                      st?.available === true
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : st?.available === false
                        ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                        : 'border-tc-border text-sky-700 dark:text-sky-300'
                    }`}
                  >
                    {t}{st ? (st.available ? ' ✓' : ' ✗') : ''}
                  </span>
                );
              })}
              {Object.keys(binaryStatuses).length === 0 && (
                <button
                  type="button"
                  onClick={onCheckDeps}
                  className="inline-flex items-center gap-0.5 rounded border border-tc-border px-1 py-0.5 text-[8px] text-tc-text-2 hover:border-amber-500/40"
                >
                  <Wrench className="h-2.5 w-2.5" />
                  <span>Verify</span>
                </button>
              )}
            </div>
          )}
          {skill.mcpDependencies.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-tc-subtle">MCP:</span>
              {skill.mcpDependencies.map((m) => {
                const ok = connectedMcpNames.some((c) => c.toLowerCase() === m.toLowerCase());
                return (
                  <span
                    key={m}
                    className={`rounded border px-1 py-0.5 text-[8.5px] ${
                      ok ? 'border-emerald-500/30 text-emerald-700 dark:text-emerald-300' : 'border-violet-500/30 text-violet-700 dark:text-violet-300'
                    }`}
                  >
                    {m}{ok ? ' ✓' : ' (disconnected)'}
                  </span>
                );
              })}
            </div>
          )}
          {skill.envVarNames.length > 0 && (
            <div className="flex items-start gap-1 text-red-800 dark:text-red-200">
              <ShieldAlert className="mt-0.5 h-2.5 w-2.5 shrink-0 text-red-700 dark:text-red-400" />
              <span>Env keys (names only): <span className="font-mono">{skill.envVarNames.join(', ')}</span></span>
            </div>
          )}
        </div>
      )}

      {loadingResource && <div className="text-[9px] text-tc-muted">Loading resource preview…</div>}
      {resourcePreview && (
        <div className="rounded border border-sky-500/30 bg-tc-panel p-1.5">
          <div className="mb-1 flex items-center justify-between text-[9px] text-sky-700 dark:text-sky-300">
            <span className="truncate font-mono">{resourcePreview.path}</span>
            <button type="button" onClick={() => setResourcePreview(null)} className="text-tc-subtle hover:text-white">
              <X className="h-3 w-3" />
            </button>
          </div>
          <pre className="max-h-36 overflow-auto whitespace-pre-wrap font-mono text-[8.5px] text-tc-text-2">
            {resourcePreview.content.slice(0, 6000)}
          </pre>
        </div>
      )}

      {/* Compatibility Notes */}
      {skill.compatNotes.length > 0 && (
        <ul className="space-y-0.5 text-[9px] text-tc-muted">
          {skill.compatNotes.map((n, i) => (
            <li key={i}>• {n}</li>
          ))}
        </ul>
      )}

      {/* Readiness Detail */}
      <div className="flex items-center gap-1 text-[9px] text-tc-muted">
        {readiness.status === 'verified' ? (
          <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-700 dark:text-emerald-400" />
        ) : (
          <AlertTriangle className="h-3 w-3 shrink-0 text-amber-700 dark:text-amber-400" />
        )}
        <span>{lifecycle.state.toUpperCase()} — {readiness.detail}</span>
      </div>

      {/* Why selected / activation info */}
      {activationInfo && (
        <div className="space-y-0.5 rounded border border-emerald-500/25 bg-emerald-500/5 p-1.5 text-[8.5px] text-emerald-800 dark:text-emerald-200/90">
          <div className="font-semibold text-emerald-700 dark:text-emerald-300">
            Last activation: {activationInfo.reason}
            {activationInfo.stage ? ` · ${activationInfo.stage}` : ''}
            {activationInfo.priorityOrder ? ` · #${activationInfo.priorityOrder}` : ''}
            {activationInfo.active ? ' (active)' : ' (released)'}
          </div>
          {activationInfo.selectionReason && (
            <div className="text-tc-text-2">Why selected: {activationInfo.selectionReason}</div>
          )}
          {activationInfo.matchedTerms && activationInfo.matchedTerms.length > 0 && (
            <div className="text-tc-muted">Matched: {activationInfo.matchedTerms.join(', ')}</div>
          )}
          {activationInfo.conflictNotes && activationInfo.conflictNotes.length > 0 && (
            <div className="text-amber-700 dark:text-amber-300">Conflicts: {activationInfo.conflictNotes.join(' | ')}</div>
          )}
        </div>
      )}

      {/* Import mode + Lifecycle actions */}
      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        <select
          value={importModeChoice}
          onChange={(e) => onChangeImportMode(e.target.value as SkillImportMode)}
          className="rounded border border-tc-border bg-tc-surface px-1 py-0.5 text-[9px] text-tc-text-2"
          aria-label="Skill import mode"
        >
          <option value="reference">Reference (no copy)</option>
          <option value="copy">Copy to .tricode/skills</option>
        </select>
        <button
          type="button"
          onClick={() => onImport(skill, importModeChoice)}
          className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[9px] text-sky-700 dark:text-sky-300 hover:bg-sky-500/20"
        >
          {skill.imported ? 'Re-Import' : 'Import'}
        </button>
        {activationMode === 'automatic' && onToggleExcluded ? (
          <button
            type="button"
            onClick={() => onToggleExcluded(skill)}
            className={`rounded border px-1.5 py-0.5 text-[9px] font-medium ${
              isExcluded
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
            }`}
          >
            {isExcluded ? 'Include in Auto' : 'Exclude'}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onToggleEnabled(skill)}
            className={`rounded border px-1.5 py-0.5 text-[9px] font-medium ${
              skill.enabled
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'border-tc-border bg-tc-surface text-tc-text-2'
            }`}
          >
            {skill.enabled ? 'Disable' : 'Enable'}
          </button>
        )}
        {isActive ? (
          <button
            type="button"
            onClick={() => onRelease?.(skill.id)}
            className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[9px] text-amber-700 dark:text-amber-300"
          >
            Release
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onActivateManual?.(skill)}
            className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] text-emerald-700 dark:text-emerald-300"
          >
            Activate
          </button>
        )}
        <button
          type="button"
          onClick={() => onInsertSlash(skill.slug)}
          className="rounded border border-tc-border px-1.5 py-0.5 text-[9px] text-tc-text-2 hover:border-tc-border-strong"
        >
          Insert /
        </button>
      </div>

      {/* Frontmatter toggle */}
      {Object.keys(skill.frontmatter.raw || {}).length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowFrontmatter((v) => !v)}
            className="text-[9px] text-sky-700 dark:text-sky-300 hover:underline"
          >
            {showFrontmatter ? 'Hide Frontmatter' : `Show Frontmatter (${Object.keys(skill.frontmatter.raw).length} keys)`}
          </button>
          {showFrontmatter && (
            <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded border border-tc-border bg-tc-canvas p-1.5 font-mono text-[8.5px] text-sky-800 dark:text-sky-200/90">
              {JSON.stringify(skill.frontmatter.raw, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* Full SKILL.md content */}
      {fullText && (
        <div>
          <div className="mb-0.5 flex items-center justify-between text-[9px] text-tc-subtle">
            <span>SKILL.md ({fullText.length} chars)</span>
            {isBodyLong && (
              <button
                type="button"
                onClick={() => setShowFullBody((v) => !v)}
                className="text-emerald-700 dark:text-emerald-300 hover:underline"
              >
                {showFullBody ? 'Collapse' : 'Show Full'}
              </button>
            )}
          </div>
          <pre className={`${showFullBody ? 'max-h-96' : 'max-h-40'} overflow-auto whitespace-pre-wrap rounded border border-tc-border bg-tc-canvas p-1.5 font-mono text-[9px] text-tc-text-2`}>
            {showFullBody ? fullText : fullText.slice(0, 1800) + (isBodyLong ? '\n… (click "Show Full" to inspect all instructions)' : '')}
          </pre>
        </div>
      )}
    </div>
  );
};
