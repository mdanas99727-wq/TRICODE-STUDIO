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
    const out: PaletteItem[] = [
      { id: 'mode_terminal', group: 'Navigate', label: 'Claude Code Terminal', hint: 'Tab', Icon: Terminal, action: () => onSelectMode('terminal') },
      { id: 'mode_auto_cli', group: 'Navigate', label: 'Automatic CLI (Brain ↔ CLI Loop)', hint: 'Tab', Icon: Workflow, action: () => onSelectMode('auto-cli') },
      { id: 'mode_chat', group: 'Navigate', label: 'Multi-AI Chat', hint: 'Tab', Icon: MessageSquareCode, action: () => onSelectMode('chat') },
      { id: 'mode_arena', group: 'Navigate', label: 'Compare Arena (Live)', hint: 'Tab', Icon: Columns2, action: () => onSelectMode('arena') },
      { id: 'mode_library', group: 'Navigate', label: 'Prompt Library', hint: 'Tab', Icon: BookMarked, action: () => onSelectMode('library') },
      { id: 'mode_settings', group: 'Navigate', label: 'Settings & Connected Accounts', hint: 'Tab', Icon: UserCheck, action: () => onSelectMode('settings') },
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
      ...[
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
      })),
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
  }, [query, workspaces, providers, onSelectMode, onSelectWorkspace, onOpenLocalFolder, onSelectModel, onRunSlashCommand, onOpenShortcuts, onOpenDiagnostics]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 pt-[12vh] px-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl overflow-hidden rounded-xl border border-white/[0.12] bg-[#0f1014] shadow-[0_24px_80px_rgba(0,0,0,0.65)]">
        <div className="flex items-center gap-2.5 border-b border-white/[0.08] px-3.5 py-2.5">
          <Search className="h-4 w-4 text-zinc-400 shrink-0" />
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
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && items[selectedIdx]) {
                e.preventDefault();
                items[selectedIdx].action();
                onClose();
              }
            }}
            placeholder="Jump to workspace, local folder, model, tab, skill, or /command…"
            aria-label="Command palette search"
            className="flex-1 bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200"
            aria-label="Close command palette"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-1.5 space-y-0.5">
          {items.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-zinc-500">No matches for &ldquo;{query}&rdquo;</div>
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
                  className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-xs transition-colors ${
                    active ? 'bg-emerald-500/14 text-emerald-100' : 'text-zinc-300 hover:bg-white/[0.04]'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-emerald-400' : 'text-zinc-500'}`} />
                  <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{item.label}</span>
                  <span className="shrink-0 text-[10px] text-zinc-500">{item.group}</span>
                </button>
              );
            })
          )}
        </div>
        <div className="flex items-center justify-between border-t border-white/[0.07] bg-[#09090b] px-3 py-1.5 font-mono text-[10px] text-zinc-500">
          <span>↑↓ navigate · Enter select · Esc close</span>
          <span>Ctrl+K / Cmd+K</span>
        </div>
      </div>
    </div>
  );
};
