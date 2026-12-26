import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookMarked,
  Columns2,
  Cpu,
  FolderOpen,
  Keyboard,
  MessageSquareCode,
  Search,
  Settings,
  Terminal,
  UserCheck,
  Workflow,
  X,
} from 'lucide-react';
import { AppMode, ProviderConfig, ProviderId, WorkspaceProject } from '../shared/types';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  workspaces: WorkspaceProject[];
  providers: ProviderConfig[];
  onSelectMode: (mode: AppMode) => void;
  onSelectWorkspace: (workspaceId: string) => void;
  onOpenLocalFolder: () => void;
  onSelectModel: (providerId: ProviderId, model: string) => void;
  onRunSlashCommand: (cmd: string) => void;
  onOpenShortcuts?: () => void;
  onOpenDiagnostics?: () => void;
  allowedModes?: Partial<Record<AppMode, boolean>>;
}

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  Icon: React.ElementType;
  action: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  workspaces,
  providers,
  onSelectMode,
  onSelectWorkspace,
  onOpenLocalFolder,
  onSelectModel,
  onRunSlashCommand,
  onOpenShortcuts,
  onOpenDiagnostics,
  allowedModes,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const canNav = (m: AppMode) => allowedModes?.[m] !== false;
    const navItems: Array<{ id: string; mode: AppMode; label: string; Icon: React.ElementType }> = [
      { id: 'mode_terminal', mode: 'terminal', label: 'Claude Code Terminal', Icon: Terminal },
      { id: 'mode_auto_cli', mode: 'auto-cli', label: 'Automatic CLI (Brain ↔ CLI Loop)', Icon: Workflow },
      { id: 'mode_chat', mode: 'chat', label: 'Multi-AI Chat', Icon: MessageSquareCode },
      { id: 'mode_arena', mode: 'arena', label: 'Compare Arena (Live)', Icon: Columns2 },
      { id: 'mode_library', mode: 'library', label: 'Prompt Library', Icon: BookMarked },
      { id: 'mode_settings', mode: 'settings', label: 'Settings & Connected Accounts', Icon: UserCheck },
    ];
    const slashItems = canNav('terminal')
      ? [
          { cmd: '/init', desc: 'Initialize CLAUDE.md memory file' },
          { cmd: '/plan', desc: 'Switch to read-only Plan mode' },
          { cmd: '/skills', desc: 'Open Skills manager' },
          { cmd: '/plugin', desc: 'Open Plugins & Marketplaces manager' },
          { cmd: '/reload-plugins', desc: 'Rescan local plugins, skills, agents & hooks' },
          { cmd: '/agents', desc: 'Open Subagents manager' },
          { cmd: '/hooks', desc: 'Open Hooks viewer & safe editor' },
          { cmd: '/status', desc: 'Show workspace & extension status' },
          { cmd: '/review', desc: 'Run code review' },
        ].map((c) => ({
          id: `cmd_${c.cmd}`,
          group: 'Slash Commands',
          label: c.cmd,
          hint: c.desc,
          Icon: Settings,
          action: () => {
            onSelectMode('terminal');
            onRunSlashCommand(c.cmd);
          },
        }))
      : [];

    const out: PaletteItem[] = [
      ...navItems
        .filter((it) => canNav(it.mode))
        .map((it) => ({
          id: it.id,
          group: 'Navigate',
          label: it.label,
          hint: 'Tab',
          Icon: it.Icon,
          action: () => onSelectMode(it.mode),
        })),
      ...(onOpenDiagnostics
        ? [{ id: 'act_diagnostics', group: 'Tools', label: 'Diagnostics (Recent Errors & Health)', hint: 'Log', Icon: Activity, action: onOpenDiagnostics }]
        : []),
      ...(onOpenShortcuts
        ? [{ id: 'act_shortcuts', group: 'Help', label: 'Keyboard Shortcuts', hint: '?', Icon: Keyboard, action: onOpenShortcuts }]
        : []),
      { id: 'act_local_folder', group: 'Workspace', label: 'Open Local Folder (Windows / Bridge)', hint: 'Browse', Icon: FolderOpen, action: onOpenLocalFolder },
      ...workspaces.map((w) => ({
        id: `ws_${w.id}`,
        group: 'Workspace',
        label: w.source === 'local' ? `[Local] ${w.name}` : w.name,
        hint: w.localPath || 'virtual',
        Icon: FolderOpen,
        action: () => onSelectWorkspace(w.id),
      })),
      ...providers.flatMap((p) =>
        (p.models || []).slice(0, 6).map((m) => ({
          id: `mod_${p.id}_${m}`,
          group: 'Models',
          label: `${p.id}:${m}`,
          hint: p.label,
          Icon: Cpu,
          action: () => onSelectModel(p.id, m),
        }))
      ),
      ...slashItems,
    ];

    const q = query.trim().toLowerCase();
    if (!q) return out.slice(0, 24);
    return out
      .filter(
        (it) =>
          it.label.toLowerCase().includes(q) ||
          it.group.toLowerCase().includes(q) ||
          (it.hint || '').toLowerCase().includes(q)
      )
      .slice(0, 24);
  }, [query, workspaces, providers, allowedModes, onSelectMode, onSelectWorkspace, onOpenLocalFolder, onSelectModel, onRunSlashCommand, onOpenShortcuts, onOpenDiagnostics]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 px-4 pt-[12vh] backdrop-blur-[3px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="tc-animate-in w-full max-w-xl overflow-hidden rounded-2xl border border-tc-border-strong bg-tc-surface tc-shadow-lg">
        <div className="flex items-center gap-3 border-b border-tc-border px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-tc-accent-text" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === 'Enter' && items[selectedIdx]) {
                e.preventDefault();
                items[selectedIdx].action();
                onClose();
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              }
            }}
            placeholder="Jump to workspace, folder, model, view, or /command…"
            aria-label="Command palette search"
            className="flex-1 bg-transparent text-sm text-tc-text placeholder:text-tc-muted outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-tc-muted transition-colors hover:bg-tc-hover hover:text-tc-text"
            aria-label="Close command palette"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[55vh] space-y-0.5 overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-tc-muted">No matches for &ldquo;{query}&rdquo;</div>
          ) : (
            items.map((item, idx) => {
              const Icon = item.Icon;
              const active = idx === selectedIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => {
                    item.action();
                    onClose();
                  }}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                    active
                      ? 'bg-tc-accent-soft text-tc-text'
                      : 'text-tc-text-2 hover:bg-tc-hover'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-tc-accent-text' : 'text-tc-muted'}`} />
                  <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{item.label}</span>
                  <span className={`shrink-0 text-[10.5px] ${active ? 'text-tc-accent-text' : 'text-tc-subtle'}`}>
                    {item.group}
                  </span>
                </button>
              );
            })
          )}
        </div>
        <div className="flex items-center justify-between border-t border-tc-border bg-tc-inset px-4 py-2 font-mono text-[10px] text-tc-muted">
          <span>↑↓ navigate · Enter select · Esc close</span>
          <span>Ctrl+K / Cmd+K</span>
        </div>
      </div>
    </div>
  );
};
