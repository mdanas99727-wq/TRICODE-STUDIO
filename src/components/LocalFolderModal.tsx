import React, { useEffect, useState } from 'react';
import {
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Lock,
  ArrowUp,
  RefreshCw,
  X,
  CheckCircle2,
  AlertTriangle,
  Settings,
} from 'lucide-react';
import { BridgeConfig } from '../shared/types';
import {
  BrowseDirEntry,
  bridgeApproveRoot,
  bridgeBrowseDirs,
  bridgeMkdir,
} from '../lib/bridgeClient';

interface LocalFolderModalProps {
  open: boolean;
  mode: 'workspace' | 'add-dir';
  bridge: BridgeConfig;
  initialPath?: string;
  onClose: () => void;
  onSelectFolder: (folderPath: string) => Promise<void> | void;
  onApprovedRootsChange?: (roots: string[]) => void;
  onOpenSettings: () => void;
  onToast: (msg: string, tone?: 'ok' | 'err' | 'info') => void;
}

export const LocalFolderModal: React.FC<LocalFolderModalProps> = ({
  open,
  mode,
  bridge,
  initialPath,
  onClose,
  onSelectFolder,
  onApprovedRootsChange,
  onOpenSettings,
  onToast,
}) => {
  const [currentPath, setCurrentPath] = useState('');
  const [parentPath, setParentPath] = useState('');
  const [inputPath, setInputPath] = useState('');
  const [entries, setEntries] = useState<BrowseDirEntry[]>([]);
  const [approvedRoots, setApprovedRoots] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadDir = async (targetPath: string) => {
    if (!bridge.connected) return;
    setLoading(true);
    setError('');
    try {
      const data = await bridgeBrowseDirs(bridge, targetPath);
      setCurrentPath(data.currentPath || '');
      setParentPath(data.parentPath || '');
      setInputPath(data.currentPath || targetPath || data.defaultCwd || '');
      setEntries(data.entries || []);
      setApprovedRoots(data.approvedRoots || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to browse folder.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setError('');
    setShowNewFolder(false);
    setNewFolderName('');
    if (bridge.connected) {
      const seed = initialPath || bridge.cwd || '';
      setInputPath(seed);
      void loadDir(seed);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, bridge.connected, bridge.url]);

  if (!open) return null;

  const handleGoPath = (e?: React.FormEvent) => {
    e?.preventDefault();
    void loadDir(inputPath.trim());
  };

  const handleCreateFolder = async () => {
    const cleanName = newFolderName.trim();
    if (!cleanName) return;
    if (!currentPath) {
      setError('Navigate into a drive or folder before creating a subfolder.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const sep = currentPath.includes('\\') ? '\\' : '/';
      const base = currentPath.endsWith(sep) ? currentPath.slice(0, -1) : currentPath;
      const fullNewPath = `${base}${sep}${cleanName}`;
      await bridgeMkdir(bridge, fullNewPath);
      setNewFolderName('');
      setShowNewFolder(false);
      onToast(`Created folder: ${cleanName}`, 'ok');
      await loadDir(currentPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create folder.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleApproveAndSelect = async (folderToUse?: string) => {
    const target = (folderToUse ?? inputPath ?? currentPath).trim();
    if (!target) {
      setError('Enter or select a valid folder path.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const res = await bridgeApproveRoot(bridge, target, true);
      onApprovedRootsChange?.(res.roots || []);
      await onSelectFolder(res.root || target);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open folder.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'add-dir' ? 'Attach Additional Directory (--add-dir)' : 'Open Local Folder'}
    >
      <div className="w-full max-w-2xl rounded-lg border border-tc-border bg-tc-canvas shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        <div className="flex items-center justify-between border-b border-tc-border px-4 py-3 bg-tc-surface/70">
          <div className="flex items-center gap-2 min-w-0">
            <FolderOpen className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-tc-text truncate">
                {mode === 'add-dir'
                  ? 'Attach Additional Directory (--add-dir)'
                  : 'Open Local Folder (Windows / Bridge)'}
              </h2>
              <p className="text-[11px] text-tc-muted truncate">
                {mode === 'add-dir'
                  ? 'Grant Claude Code and the agent access to another local folder alongside your workspace.'
                  : 'Browse drives via companion-bridge.mjs or paste any project folder path. Files stay on your PC.'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-tc-muted hover:text-tc-text rounded hover:bg-tc-elevated"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!bridge.connected ? (
          <div className="p-6 flex flex-col items-center text-center gap-3">
            <AlertTriangle className="w-7 h-7 text-amber-700 dark:text-amber-400" />
            <div className="text-sm font-medium text-tc-text">
              Local Companion Bridge is not connected
            </div>
            <p className="text-xs text-tc-muted max-w-md">
              To browse and edit real folders on your Windows 11 PC, start{' '}
              <code className="font-mono text-tc-text-2">companion-bridge.mjs</code> and click
              Connect &amp; Verify in Settings.
            </p>
            <button
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
              className="mt-1 inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
            >
              <Settings className="w-3.5 h-3.5" /> Open Bridge Settings
            </button>
          </div>
        ) : (
          <>
            <form
              onSubmit={handleGoPath}
              className="flex items-center gap-2 border-b border-tc-border px-4 py-2.5 bg-tc-surface/40"
            >
              <button
                type="button"
                onClick={() => void loadDir('')}
                className="px-2 py-1 text-[11px] rounded border border-tc-border bg-tc-surface text-tc-text-2 hover:text-tc-text hover:bg-tc-elevated flex items-center gap-1 shrink-0"
                title="Show drives / roots"
              >
                <HardDrive className="w-3 h-3" /> Drives
              </button>
              <button
                type="button"
                disabled={!currentPath}
                onClick={() => void loadDir(parentPath)}
                className="p-1.5 rounded border border-tc-border bg-tc-surface text-tc-text-2 hover:text-tc-text hover:bg-tc-elevated disabled:opacity-40 shrink-0"
                title="Parent folder"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <input
                type="text"
                value={inputPath}
                onChange={(e) => setInputPath(e.target.value)}
                placeholder="C:\TriCodeWorkspace or C:\Projects\my-app"
                className="flex-1 min-w-0 rounded border border-tc-border bg-tc-canvas px-2.5 py-1 text-xs font-mono text-tc-text focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={loading}
                className="px-2.5 py-1 text-xs rounded border border-tc-border bg-tc-elevated text-tc-text-2 hover:bg-tc-hover shrink-0"
              >
                Go
              </button>
              <button
                type="button"
                onClick={() => void loadDir(currentPath)}
                disabled={loading}
                className="p-1.5 rounded border border-tc-border bg-tc-surface text-tc-text-2 hover:text-tc-text hover:bg-tc-elevated shrink-0"
                title="Refresh folder"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => setShowNewFolder((v) => !v)}
                disabled={!currentPath}
                className="px-2 py-1 text-[11px] rounded border border-tc-border bg-tc-surface text-emerald-700 dark:text-emerald-300 hover:bg-tc-elevated disabled:opacity-40 inline-flex items-center gap-1 shrink-0"
              >
                <FolderPlus className="w-3 h-3" /> New Folder
              </button>
            </form>

            {showNewFolder && (
              <div className="flex items-center gap-2 border-b border-tc-border px-4 py-2 bg-emerald-500/20">
                <span className="text-[11px] text-emerald-700 dark:text-emerald-300 shrink-0">Create in current dir:</span>
                <input
                  type="text"
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleCreateFolder();
                    } else if (e.key === 'Escape') {
                      setShowNewFolder(false);
                    }
                  }}
                  placeholder="my-project"
                  className="flex-1 rounded border border-emerald-700/60 bg-tc-canvas px-2 py-1 text-xs font-mono text-tc-text focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={submitting || !newFolderName.trim()}
                  onClick={() => void handleCreateFolder()}
                  className="rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  Create
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewFolder(false)}
                  className="px-2 py-1 text-xs text-tc-muted hover:text-tc-text-2"
                >
                  Cancel
                </button>
              </div>
            )}

            {error && (
              <div className="mx-4 mt-3 rounded border border-red-800/70 bg-red-500/40 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex-1 overflow-y-auto px-4 py-3 space-y-1 min-h-[240px]">
              {loading && entries.length === 0 ? (
                <div className="py-10 text-center text-xs text-tc-subtle">
                  Loading directories from bridge...
                </div>
              ) : entries.length === 0 ? (
                <div className="py-10 text-center text-xs text-tc-subtle">
                  No subfolders inside <span className="font-mono text-tc-text-2">{currentPath || 'root'}</span>.
                  You can open this folder directly or click <strong className="text-tc-text-2">New Folder</strong>.
                </div>
              ) : (
                entries.map((entry) => {
                  const isApproved = approvedRoots.some(
                    (r) => r.toLowerCase() === entry.path.toLowerCase()
                  );
                  return (
                    <div
                      key={entry.path}
                      className={`group flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-xs ${
                        entry.blocked
                          ? 'border-red-900/50 bg-red-500/20 text-tc-subtle'
                          : 'border-tc-border/80 bg-tc-surface/40 text-tc-text-2 hover:border-tc-border-strong hover:bg-tc-surface'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void loadDir(entry.path)}
                        className="flex items-center gap-2 flex-1 min-w-0 text-left"
                      >
                        {entry.isDrive ? (
                          <HardDrive className="w-3.5 h-3.5 text-sky-700 dark:text-sky-400 shrink-0" />
                        ) : entry.blocked ? (
                          <Lock className="w-3.5 h-3.5 text-red-700 dark:text-red-400 shrink-0" />
                        ) : (
                          <Folder className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
                        )}
                        <span className="font-mono truncate">{entry.name}</span>
                        {entry.blocked && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/12 text-red-700 dark:text-red-300 border border-red-800/60 shrink-0">
                            OS Blocked
                          </span>
                        )}
                        {isApproved && !entry.blocked && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/70 text-emerald-700 dark:text-emerald-300 border border-emerald-800/60 shrink-0">
                            Approved
                          </span>
                        )}
                      </button>
                      {!entry.blocked && !entry.isDrive && (
                        <button
                          type="button"
                          onClick={() => void handleApproveAndSelect(entry.path)}
                          className="opacity-0 group-hover:opacity-100 rounded border border-emerald-700/70 bg-emerald-500/60 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/70 shrink-0 transition-opacity"
                        >
                          Select
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {approvedRoots.length > 0 && (
              <div className="border-t border-tc-border/80 bg-tc-surface/30 px-4 py-2">
                <div className="text-[10px] uppercase tracking-wider text-tc-subtle mb-1">
                  Approved Roots ({approvedRoots.length})
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-16 overflow-y-auto">
                  {approvedRoots.map((root) => (
                    <button
                      key={root}
                      type="button"
                      onClick={() => {
                        setInputPath(root);
                        void loadDir(root);
                      }}
                      className="rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-[11px] font-mono text-tc-text-2 hover:border-emerald-600 hover:text-emerald-300"
                    >
                      {root}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-3 border-t border-tc-border bg-tc-surface/70 px-4 py-3">
              <div className="text-[11px] text-tc-muted truncate font-mono">
                Target: <span className="text-tc-text-2">{inputPath || currentPath || '(none)'}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded border border-tc-border px-3 py-1.5 text-xs text-tc-text-2 hover:bg-tc-elevated"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={submitting || !(inputPath || currentPath).trim()}
                  onClick={() => void handleApproveAndSelect()}
                  className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {submitting
                    ? 'Approving...'
                    : mode === 'add-dir'
                    ? 'Approve & Attach --add-dir'
                    : 'Approve & Open Folder'}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
