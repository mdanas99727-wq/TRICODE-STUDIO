import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  Code2,
  Eye,
  GitCompare,
  Play,
  RefreshCw,
  Save,
  Square,
  TerminalSquare,
  X,
} from 'lucide-react';
import { PermissionMode, TerminalTodo } from '../shared/types';
import { buildPreviewHtml, inferLanguage } from '../lib/defaults';
import { buildUnifiedDiff } from '../lib/terminalTools';

export type InspectorTab = 'editor' | 'diff' | 'plan' | 'preview' | 'shell';

interface TerminalInspectorProps {
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  files: Record<string, string>;
  baselineFiles: Record<string, string>;
  openTabs: string[];
  activeFile: string | null;
  onSelectFile: (path: string) => void;
  onCloseTab: (path: string) => void;
  onSaveFile: (path: string, content: string) => void;
  todos: TerminalTodo[];
  planMarkdown: string;
  onApprovePlan?: () => void;
  onApprovePlanWithMode?: (mode: PermissionMode) => void;
  onKeepPlanning?: () => void;
  isLocalWorkspace?: boolean;
  localGitStatus?: string;
  localGitDiff?: string;
  onRefreshLocalGit?: () => void;
  readOnlyPaths?: string[];
  shellLogs: Array<{ id: string; command: string; stdout: string; stderr: string; exitCode: number; timestamp: number }>;
  onRunShellQuick?: (cmd: string) => void;
}

export const TerminalInspector: React.FC<TerminalInspectorProps> = ({
  activeTab,
  onTabChange,
  files,
  baselineFiles,
  openTabs,
  activeFile,
  onSelectFile,
  onCloseTab,
  onSaveFile,
  todos,
  planMarkdown,
  onApprovePlan,
  onApprovePlanWithMode,
  onKeepPlanning,
  isLocalWorkspace,
  localGitStatus,
  localGitDiff,
  onRefreshLocalGit,
  readOnlyPaths = [],
  shellLogs,
  onRunShellQuick,
}) => {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [previewKey, setPreviewKey] = useState(0);
  const [quickCmd, setQuickCmd] = useState('');

  const currentContent = activeFile
    ? drafts[activeFile] !== undefined
      ? drafts[activeFile]
      : files[activeFile] ?? ''
    : '';

  const isDirty = Boolean(
    activeFile && drafts[activeFile] !== undefined && drafts[activeFile] !== (files[activeFile] ?? '')
  );

  const lineCount = useMemo(() => currentContent.split('\n').length, [currentContent]);

  const diffs = useMemo(() => {
    const allPaths = Array.from(new Set([...Object.keys(baselineFiles), ...Object.keys(files)])).sort();
    return allPaths
      .filter((p) => (baselineFiles[p] ?? '') !== (files[p] ?? ''))
      .map((p) => ({
        path: p,
        patch: buildUnifiedDiff(p, baselineFiles[p] ?? '', files[p] ?? ''),
        isNew: !(p in baselineFiles),
        isDeleted: !(p in files),
      }));
  }, [baselineFiles, files]);

  const previewFrameRef = useRef<HTMLIFrameElement | null>(null);
  const previewHtml = useMemo(() => buildPreviewHtml(files), [files]);

  useEffect(() => {
    if (activeTab !== 'preview') return;
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== previewFrameRef.current?.contentWindow) return;
      if (ev.data && (ev.data as { type?: string }).type === 'tricode-preview-ready') {
        previewFrameRef.current?.contentWindow?.postMessage(
          { type: 'tricode-preview-html', html: previewHtml },
          '*'
        );
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [activeTab, previewHtml, previewKey]);

  const handleSave = () => {
    if (!activeFile) return;
    onSaveFile(activeFile, currentContent);
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[activeFile];
      return next;
    });
  };

  const tabBtn = (id: InspectorTab, label: string, Icon: React.ElementType, count?: number) => (
    <button
      type="button"
      onClick={() => onTabChange(id)}
      title={label}
      className={`flex items-center gap-1 border-b-2 px-2.5 py-2 text-[10.5px] font-medium transition-colors whitespace-nowrap shrink-0 ${
        activeTab === id
          ? 'border-emerald-500 text-tc-text bg-tc-surface'
          : 'border-transparent text-tc-muted hover:text-tc-text-2 hover:bg-tc-inset'
      }`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span>{label}</span>
      {count !== undefined && count > 0 && (
        <span className="font-mono text-[9.5px] text-emerald-700 dark:text-emerald-400 tabular-nums">{count}</span>
      )}
    </button>
  );

  return (
    <div className="flex h-full min-w-0 flex-col bg-tc-panel border-l border-tc-border">
      <div className="flex min-w-0 items-center justify-start overflow-x-auto overflow-y-hidden border-b border-tc-border bg-tc-canvas scrollbar-thin">
        {tabBtn('editor', 'Code Editor', Code2)}
        {tabBtn('diff', 'Live Diff', GitCompare, diffs.length)}
        {tabBtn('plan', 'Plan & Tasks', CheckSquare, todos.length)}
        {tabBtn('preview', 'Live Preview', Eye)}
        {tabBtn('shell', 'Raw Shell', TerminalSquare, shellLogs.length)}
      </div>

      <div className="flex-1 overflow-hidden">
        {activeTab === 'editor' && (
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between border-b border-tc-border bg-tc-surface">
              <div className="flex items-center overflow-x-auto">
                {openTabs.length === 0 ? (
                  <span className="px-3 py-1.5 text-[11px] text-tc-subtle">No files open</span>
                ) : (
                  openTabs.map((p) => {
                    const name = p.split('/').pop() || p;
                    const dirty = drafts[p] !== undefined && drafts[p] !== (files[p] ?? '');
                    return (
                      <div
                        key={p}
                        className={`flex items-center gap-1.5 border-r border-tc-border px-2.5 py-1.5 text-[11px] ${
                          activeFile === p ? 'bg-tc-panel text-tc-text' : 'text-tc-muted hover:bg-tc-surface'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectFile(p)}
                          className="font-mono whitespace-nowrap"
                        >
                          {name}
                          {dirty ? ' *' : ''}
                        </button>
                        <button
                          type="button"
                          onClick={() => onCloseTab(p)}
                          className="text-tc-subtle hover:text-tc-text-2"
                          aria-label={`Close ${name}`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
              {activeFile && (
                <div className="flex items-center gap-2 px-2 shrink-0">
                  <span className="text-[10px] font-mono text-tc-subtle">
                    {inferLanguage(activeFile)}
                  </span>
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={!isDirty}
                    className="flex items-center gap-1 rounded border border-tc-border bg-tc-elevated px-2 py-1 text-[11px] font-medium text-tc-text-2 transition-colors hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-40 whitespace-nowrap"
                  >
                    <Save className="h-3 w-3" />
                    <span>Save</span>
                  </button>
                </div>
              )}
            </div>

            {activeFile ? (
              <div className="relative flex flex-1 overflow-auto bg-tc-panel font-mono text-[12px] leading-[1.6]">
                <div
                  className="select-none border-r border-tc-border bg-tc-panel px-2.5 py-3 text-right text-[11px] text-tc-subtle tabular-nums"
                  aria-hidden="true"
                >
                  {Array.from({ length: Math.max(1, lineCount) }).map((_, i) => (
                    <div key={i} className="leading-[1.6]">
                      {i + 1}
                    </div>
                  ))}
                </div>
                <textarea
                  value={currentContent}
                  onChange={(e) =>
                    setDrafts((prev) => ({ ...prev, [activeFile]: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                      e.preventDefault();
                      handleSave();
                    }
                  }}
                  readOnly={Boolean(activeFile && readOnlyPaths.includes(activeFile))}
                  spellCheck={false}
                  aria-label={`Code editor for ${activeFile}`}
                  className={`min-h-full flex-1 resize-none bg-transparent p-3 outline-none leading-[1.6] font-mono whitespace-pre [font-variant-ligatures:none] ${
                    activeFile && readOnlyPaths.includes(activeFile) ? 'text-amber-800 dark:text-amber-200/85' : 'text-tc-text-2'
                  }`}
                />
              </div>
            ) : (
              <div className="flex h-full items-center justify-center p-6 text-center text-xs text-tc-subtle">
                Select a file from the explorer to inspect or edit code.
              </div>
            )}
          </div>
        )}

        {activeTab === 'diff' && (
          <div className="h-full overflow-auto p-3 space-y-4">
            {isLocalWorkspace && (
              <div className="rounded-md border border-tc-border bg-tc-panel overflow-hidden">
                <div className="flex items-center justify-between border-b border-tc-border bg-tc-surface px-3 py-1.5 text-[11px] font-mono">
                  <span className="text-emerald-700 dark:text-emerald-300">Local Git Status &amp; Diff</span>
                  {onRefreshLocalGit && (
                    <button
                      type="button"
                      onClick={onRefreshLocalGit}
                      className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-[10px] text-tc-text-2 hover:bg-tc-elevated"
                    >
                      <RefreshCw className="h-2.5 w-2.5" /> Refresh git
                    </button>
                  )}
                </div>
                <pre className="max-h-40 overflow-auto p-2.5 text-[11px] font-mono text-tc-text-2 whitespace-pre-wrap">
                  {localGitStatus?.trim() || 'Clean working tree (or click Refresh git).'}
                </pre>
                {localGitDiff?.trim() && (
                  <pre className="max-h-72 overflow-auto border-t border-tc-border p-2 text-[11px] font-mono leading-relaxed">
                    {localGitDiff.split('\n').map((line, i) => {
                      let cls = 'text-tc-muted';
                      if (line.startsWith('+') && !line.startsWith('+++')) cls = 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
                      else if (line.startsWith('-') && !line.startsWith('---')) cls = 'bg-red-500/12 text-red-700 dark:text-red-300';
                      else if (line.startsWith('@@')) cls = 'text-sky-700 dark:text-sky-400';
                      return (
                        <div key={i} className={`px-2 ${cls}`}>
                          {line || ' '}
                        </div>
                      );
                    })}
                  </pre>
                )}
              </div>
            )}
            {diffs.length === 0 ? (
              !isLocalWorkspace && (
                <div className="flex h-full flex-col items-center justify-center text-center text-xs text-tc-subtle">
                  <GitCompare className="mb-2 h-6 w-6 text-tc-subtle" />
                  <p>No file changes relative to session baseline.</p>
                  <p className="mt-1 text-[11px] text-tc-subtle">
                    Edits made by the agent or in the Code Editor will appear here.
                  </p>
                </div>
              )
            ) : (
              <div className="space-y-4">
                {diffs.map((d) => (
                  <div key={d.path} className="overflow-hidden rounded-md border border-tc-border bg-tc-panel">
                    <div className="flex items-center justify-between border-b border-tc-border bg-tc-surface px-3 py-1.5 text-[11px] font-mono">
                      <span className="text-tc-text-2">{d.path}</span>
                      <span className={d.isNew ? 'text-emerald-700 dark:text-emerald-400' : d.isDeleted ? 'text-red-700 dark:text-red-400' : 'text-amber-700 dark:text-amber-400'}>
                        {d.isNew ? 'added' : d.isDeleted ? 'deleted' : 'modified'}
                      </span>
                    </div>
                    <pre className="overflow-x-auto p-2 text-[11px] font-mono leading-relaxed">
                      {d.patch.split('\n').map((line, i) => {
                        let cls = 'text-tc-muted';
                        if (line.startsWith('+') && !line.startsWith('+++')) cls = 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
                        else if (line.startsWith('-') && !line.startsWith('---')) cls = 'bg-red-500/12 text-red-700 dark:text-red-300';
                        else if (line.startsWith('@@')) cls = 'text-sky-700 dark:text-sky-400';
                        return (
                          <div key={i} className={`px-2 ${cls}`}>
                            {line || ' '}
                          </div>
                        );
                      })}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'plan' && (
          <div className="h-full overflow-auto p-4 space-y-5">
            <div>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-tc-text-2">Session Task List</h3>
                <span className="font-mono text-[11px] text-tc-subtle tabular-nums">
                  {todos.filter((t) => t.status === 'completed').length}/{todos.length} done
                </span>
              </div>
              {todos.length === 0 ? (
                <p className="rounded-md border border-tc-border bg-tc-surface p-3 text-xs text-tc-subtle">
                  Tasks created by the agent via <code className="text-tc-text-2">TodoWrite</code> will update live here.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {todos.map((t) => (
                    <li
                      key={t.id}
                      className="flex items-start gap-2 rounded-md border border-tc-border bg-tc-surface px-2.5 py-2 text-xs"
                    >
                      {t.status === 'completed' ? (
                        <CheckSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                      ) : (
                        <Square
                          className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                            t.status === 'in_progress' ? 'text-amber-700 dark:text-amber-400' : 'text-tc-subtle'
                          }`}
                        />
                      )}
                      <span
                        className={
                          t.status === 'completed'
                            ? 'text-tc-subtle line-through'
                            : 'text-tc-text-2'
                        }
                      >
                        {t.content}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <div className="mb-2 space-y-2">
                <h3 className="text-xs font-semibold text-tc-text-2">Implementation Plan</h3>
                {planMarkdown && (onApprovePlanWithMode || onApprovePlan) && (
                  <div className="flex flex-wrap gap-1.5">
                    {onApprovePlanWithMode ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onApprovePlanWithMode('auto')}
                          className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[10px] font-semibold text-amber-800 dark:text-amber-200 hover:bg-amber-500/25"
                        >
                          Approve → Auto
                        </button>
                        <button
                          type="button"
                          onClick={() => onApprovePlanWithMode('acceptEdits')}
                          className="rounded bg-emerald-500 px-2 py-1 text-[10px] font-semibold text-zinc-950 hover:bg-emerald-400"
                        >
                          Approve → Accept edits
                        </button>
                        <button
                          type="button"
                          onClick={() => onApprovePlanWithMode('default')}
                          className="rounded border border-tc-border-strong bg-tc-elevated px-2 py-1 text-[10px] font-medium text-tc-text hover:bg-tc-hover"
                        >
                          Approve → Manual
                        </button>
                        {onKeepPlanning && (
                          <button
                            type="button"
                            onClick={onKeepPlanning}
                            className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[10px] text-sky-700 dark:text-sky-300 hover:bg-sky-500/20"
                          >
                            Keep planning
                          </button>
                        )}
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={onApprovePlan}
                        className="rounded bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400"
                      >
                        Approve &amp; Execute
                      </button>
                    )}
                  </div>
                )}
              </div>
              {planMarkdown ? (
                <pre className="whitespace-pre-wrap rounded-md border border-tc-border bg-tc-panel p-3 font-mono text-[11px] leading-relaxed text-tc-text-2">
                  {planMarkdown}
                </pre>
              ) : (
                <p className="rounded-md border border-tc-border bg-tc-surface p-3 text-xs text-tc-subtle">
                  Run <code className="text-emerald-700 dark:text-emerald-400">/plan &lt;task&gt;</code> in the terminal to draft a read-only plan before allowing edits.
                </p>
              )}
            </div>
          </div>
        )}

        {activeTab === 'preview' && (
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between border-b border-tc-border bg-tc-surface px-3 py-1.5 text-[11px] text-tc-muted">
              <span>Sandboxed Preview · index.html</span>
              <button
                type="button"
                onClick={() => setPreviewKey((k) => k + 1)}
                className="flex items-center gap-1 rounded px-2 py-0.5 text-tc-text-2 hover:bg-tc-elevated"
              >
                <RefreshCw className="h-3 w-3" />
                <span>Reload</span>
              </button>
            </div>
            <iframe
              ref={previewFrameRef}
              key={previewKey}
              title="Virtual Workspace Live Preview"
              sandbox="allow-scripts"
              src="/sandbox-preview"
              className="w-full flex-1 bg-tc-canvas"
            />
          </div>
        )}

        {activeTab === 'shell' && (
          <div className="flex h-full flex-col bg-tc-canvas">
            <div className="flex-1 overflow-auto p-3 font-mono text-[11px] space-y-3">
              {shellLogs.length === 0 ? (
                <p className="text-tc-subtle">
                  Commands run via <code className="text-tc-text-2">!command</code> or agent <code className="text-tc-text-2">Bash</code> tool appear here.
                </p>
              ) : (
                shellLogs.map((log) => (
                  <div key={log.id} className="border-b border-tc-border pb-2.5">
                    <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
                      <span>$ {log.command}</span>
                      <span className={log.exitCode === 0 ? 'text-tc-subtle' : 'text-red-700 dark:text-red-400'}>
                        exit {log.exitCode}
                      </span>
                    </div>
                    {log.stdout && (
                      <pre className="mt-1 whitespace-pre-wrap text-tc-text-2">{log.stdout}</pre>
                    )}
                    {log.stderr && (
                      <pre className="mt-1 whitespace-pre-wrap text-red-700 dark:text-red-400">{log.stderr}</pre>
                    )}
                  </div>
                ))
              )}
            </div>
            {onRunShellQuick && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!quickCmd.trim()) return;
                  onRunShellQuick(quickCmd.trim());
                  setQuickCmd('');
                }}
                className="flex items-center gap-2 border-t border-tc-border bg-tc-panel px-3 py-2"
              >
                <span className="font-mono text-xs text-emerald-700 dark:text-emerald-400">$</span>
                <input
                  value={quickCmd}
                  onChange={(e) => setQuickCmd(e.target.value)}
                  placeholder="ls, cat app.js, node utils.js, git status..."
                  aria-label="Quick shell command"
                  className="flex-1 bg-transparent font-mono text-xs text-tc-text placeholder:text-tc-subtle outline-none"
                />
                <button
                  type="submit"
                  className="flex items-center gap-1 rounded bg-tc-elevated px-2 py-1 text-[11px] text-tc-text-2 hover:bg-tc-elevated"
                >
                  <Play className="h-3 w-3" />
                  <span>Run</span>
                </button>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
