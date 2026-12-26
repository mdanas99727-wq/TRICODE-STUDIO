import React from 'react';
import {
  BookMarked,
  Cloud,
  CloudOff,
  Columns2,
  Film,
  FolderKanban,
  FolderOpen,
  Lock,
  LogOut,
  MessageSquareCode,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Terminal,
  UserCheck,
  Workflow,
  X,
} from 'lucide-react';
import { AppMode, WorkspaceProject } from '../../shared/types';
import { BrandMark } from '../ui/BrandMark';
import { ThemeToggle } from '../ui/ThemeToggle';
import type { ThemeMode } from '../../lib/theme';

export interface AutoCliBadgeState {
  status: string;
  cycle: number;
  maxCycles: number;
  waitingApproval: boolean;
  isStalled?: boolean;
  unseenDone: boolean;
}

export interface StudioNavItem {
  id: AppMode;
  label: string;
  Icon: React.ElementType;
  group: 'studio' | 'explore' | 'system';
}

export const STUDIO_NAV_ITEMS: StudioNavItem[] = [
  { id: 'projects', label: 'Projects', Icon: FolderKanban, group: 'studio' },
  { id: 'terminal', label: 'Terminal', Icon: Terminal, group: 'studio' },
  { id: 'auto-cli', label: 'Auto CLI', Icon: Workflow, group: 'studio' },
  { id: 'anime-studio', label: 'Anime', Icon: Film, group: 'studio' },
  { id: 'chat', label: 'Chat', Icon: MessageSquareCode, group: 'explore' },
  { id: 'arena', label: 'Arena', Icon: Columns2, group: 'explore' },
  { id: 'library', label: 'Prompts', Icon: BookMarked, group: 'explore' },
  { id: 'settings', label: 'Settings', Icon: Settings, group: 'system' },
];

const GROUP_LABELS: Record<'studio' | 'explore' | 'system', string> = {
  studio: 'Studio',
  explore: 'Explore',
  system: 'System',
};

interface StudioSidebarProps {
  mode: AppMode;
  onSelectMode: (mode: AppMode) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  workspaces: WorkspaceProject[];
  activeWorkspace: WorkspaceProject;
  onSelectWorkspace: (id: string) => void;
  onOpenLocalFolder: () => void;
  onCreateWorkspace: () => void;
  onOpenCommandPalette: () => void;
  onOpenCloudSync: () => void;
  onOpenAccounts: () => void;
  syncState: string;
  lastSyncedAt?: number | null;
  autoCliBadge: AutoCliBadgeState;
  theme: ThemeMode;
  onToggleTheme: () => void;
  userLabel?: string | null;
  userEmail?: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
  allowedModes?: Partial<Record<AppMode, boolean>>;
  cloudSyncDisabled?: boolean;
}

export const StudioSidebar: React.FC<StudioSidebarProps> = ({
  mode,
  onSelectMode,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  workspaces,
  activeWorkspace,
  onSelectWorkspace,
  onOpenLocalFolder,
  onCreateWorkspace,
  onOpenCommandPalette,
  onOpenCloudSync,
  onOpenAccounts,
  syncState,
  lastSyncedAt,
  autoCliBadge,
  theme,
  onToggleTheme,
  userLabel,
  userEmail,
  onSignIn,
  onSignOut,
  allowedModes,
  cloudSyncDisabled = false,
}) => {
  const renderNavContent = (isCompact: boolean, isMobileDrawer: boolean) => {
    const groups: Array<'studio' | 'explore' | 'system'> = ['studio', 'explore', 'system'];

    const syncLabel =
      cloudSyncDisabled
        ? 'Sync off'
        : syncState === 'synced'
        ? 'Synced'
        : syncState === 'syncing'
        ? 'Syncing'
        : syncState === 'offline'
        ? 'Offline'
        : syncState === 'revoked'
        ? 'Revoked'
        : syncState === 'error'
        ? 'Error'
        : 'Local';

    const syncColorClass =
      syncState === 'synced'
        ? 'text-emerald-700 dark:text-emerald-300'
        : syncState === 'syncing'
        ? 'text-cyan-700 dark:text-cyan-300'
        : syncState === 'error' || syncState === 'revoked'
        ? 'text-red-700 dark:text-red-300'
        : syncState === 'offline'
        ? 'text-amber-700 dark:text-amber-300'
        : 'text-tc-muted';

    return (
      <div className="flex h-full flex-col bg-tc-chrome text-tc-text">
        {/* Brand Row */}
        <div
          className={`flex h-12 shrink-0 items-center border-b border-tc-border-subtle ${
            isCompact ? 'justify-center px-2' : 'justify-between px-3'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              onSelectMode(allowedModes?.projects === false ? 'chat' : 'projects');
              if (isMobileDrawer) onCloseMobile();
            }}
            className="flex min-w-0 items-center gap-2.5 text-left focus-visible:outline-none"
            title="TriCode Studio"
          >
            <BrandMark size={22} />
            {!isCompact && (
              <span className="font-display truncate text-[14px] font-semibold tracking-tight text-tc-text whitespace-nowrap">
                TriCode Studio
              </span>
            )}
          </button>

          {isMobileDrawer ? (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation menu"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-tc-muted transition-colors hover:bg-tc-hover hover:text-tc-text"
            >
              <X className="h-4 w-4" />
            </button>
          ) : !isCompact ? (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              className="flex h-6 w-6 items-center justify-center rounded-md text-tc-subtle transition-colors hover:bg-tc-hover hover:text-tc-text"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        {/* Workspace Switcher + Expand trigger when collapsed */}
        <div className={`shrink-0 space-y-2 border-b border-tc-border-subtle ${isCompact ? 'p-2' : 'p-2.5'}`}>
          {isCompact && !isMobileDrawer ? (
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleCollapse}
                aria-label="Expand sidebar"
                title="Expand sidebar"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-tc-muted transition-colors hover:bg-tc-hover hover:text-tc-text"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  onOpenCommandPalette();
                  if (isMobileDrawer) onCloseMobile();
                }}
                aria-label="Open command palette"
                title="Command palette (Ctrl+K)"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-tc-border bg-tc-panel text-tc-muted transition-colors hover:border-tc-border-strong hover:text-tc-text"
              >
                <Search className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-1 rounded-lg border border-tc-border bg-tc-panel px-2 py-1.5 transition-colors hover:border-tc-border-strong">
                <div className="flex min-w-0 max-w-[145px] shrink-0 flex-1 items-center gap-1.5 overflow-hidden">
                  <span
                    className={`shrink-0 font-mono text-[8.5px] font-semibold uppercase tracking-wide ${
                      activeWorkspace.source === 'local'
                        ? 'text-tc-accent-text'
                        : 'text-tc-subtle'
                    }`}
                    title={
                      activeWorkspace.source === 'local'
                        ? `Real disk folder: ${activeWorkspace.localPath}`
                        : 'In-browser virtual workspace'
                    }
                  >
                    {activeWorkspace.source === 'local' ? 'LOC' : 'VRT'}
                  </span>
                  <select
                    aria-label="Switch workspace project"
                    value={activeWorkspace.id}
                    onChange={(e) => onSelectWorkspace(e.target.value)}
                    className="min-w-0 flex-1 truncate bg-transparent font-mono text-[11px] font-medium text-tc-text outline-none max-w-[110px]"
                  >
                    {workspaces.map((w) => (
                      <option key={w.id} value={w.id} className="bg-tc-surface text-tc-text">
                        {w.source === 'local' ? `[Local] ${w.name}` : w.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      onOpenLocalFolder();
                      if (isMobileDrawer) onCloseMobile();
                    }}
                    className="rounded p-1 text-tc-muted transition-colors hover:bg-tc-hover hover:text-tc-accent-text"
                    aria-label="Open local folder"
                    title="Open Local Folder (Windows / Bridge)"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onCreateWorkspace();
                      if (isMobileDrawer) onCloseMobile();
                    }}
                    className="rounded p-1 text-tc-muted transition-colors hover:bg-tc-hover hover:text-tc-accent-text"
                    aria-label="Create new virtual workspace"
                    title="New virtual workspace"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  onOpenCommandPalette();
                  if (isMobileDrawer) onCloseMobile();
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg border border-tc-border-subtle bg-tc-inset px-2.5 py-1.5 text-[11.5px] text-tc-muted transition-colors hover:border-tc-border-strong hover:bg-tc-surface hover:text-tc-text"
                title="Open Command Palette (Ctrl+K)"
                aria-label="Open command palette"
              >
                <span className="flex items-center gap-2 truncate">
                  <Search className="h-3.5 w-3.5 shrink-0 text-tc-subtle" />
                  <span className="truncate">Search commands…</span>
                </span>
                <kbd className="tc-keycap shrink-0">⌘K</kbd>
              </button>
            </>
          )}
        </div>

        {/* Grouped Vertical Navigation */}
        <nav
          aria-label="Studio modes"
          className="flex-1 overflow-y-auto px-2 py-2.5 space-y-4"
        >
          {groups.map((group) => {
            const items = STUDIO_NAV_ITEMS.filter((it) => it.group === group);
            return (
              <div key={group} className="space-y-0.5">
                {!isCompact && (
                  <div className="px-2.5 pb-1 text-[10px] font-medium tracking-wide text-tc-subtle">
                    {GROUP_LABELS[group]}
                  </div>
                )}
                {items.map(({ id, label, Icon }) => {
                  const active = mode === id;
                  const locked = allowedModes?.[id] === false;
                  const autoBusy =
                    !locked &&
                    id === 'auto-cli' &&
                    (autoCliBadge.status === 'generating_prompt' ||
                      autoCliBadge.status === 'running_cli' ||
                      autoCliBadge.status === 'reviewing');
                  const autoApproval = !locked && id === 'auto-cli' && autoCliBadge.waitingApproval;
                  const autoStalled = !locked && id === 'auto-cli' && Boolean(autoCliBadge.isStalled);
                  const autoPausedErr = !locked && id === 'auto-cli' && autoCliBadge.status === 'paused_error';
                  const autoUnseenDone = !locked && id === 'auto-cli' && autoCliBadge.unseenDone;

                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={locked}
                      onClick={() => {
                        if (locked) return;
                        onSelectMode(id);
                        if (isMobileDrawer) onCloseMobile();
                      }}
                      title={
                        locked
                          ? `${label} — disabled by administrator`
                          : isCompact
                          ? label
                          : undefined
                      }
                      aria-current={active ? 'page' : undefined}
                      aria-disabled={locked || undefined}
                      className={`group relative flex w-full items-center gap-2.5 rounded-lg text-[12.5px] font-medium transition-all ${
                        isCompact ? 'justify-center p-2' : 'px-2.5 py-1.5'
                      } ${
                        locked
                          ? 'opacity-45 cursor-not-allowed text-tc-subtle'
                          : active
                          ? 'bg-tc-accent-soft text-tc-text'
                          : 'text-tc-muted hover:bg-tc-hover/70 hover:text-tc-text'
                      }`}
                    >
                      <Icon
                        className={`h-4 w-4 shrink-0 transition-colors ${
                          locked
                            ? 'text-tc-subtle'
                            : active
                            ? 'text-tc-accent-text'
                            : 'text-tc-subtle group-hover:text-tc-text-2'
                        }`}
                      />
                      {!isCompact && (
                        <>
                          <span className="truncate whitespace-nowrap">{label}</span>
                          <span className="ml-auto shrink-0">
                            {locked ? (
                              <Lock className="h-3 w-3 text-tc-subtle" aria-hidden="true" />
                            ) : autoPausedErr ? (
                              <span className="inline-flex items-center gap-1 font-mono text-[9.5px] text-red-700 dark:text-red-300">
                                <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                                Paused
                              </span>
                            ) : autoStalled ? (
                              <span className="inline-flex items-center gap-1 font-mono text-[9.5px] text-amber-700 dark:text-amber-300">
                                <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
                                Stalled
                              </span>
                            ) : autoApproval ? (
                              <span className="inline-flex items-center gap-1 font-mono text-[9.5px] text-amber-700 dark:text-amber-300">
                                <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-ping" />
                                Review
                              </span>
                            ) : autoBusy ? (
                              <span className="inline-flex items-center gap-1 font-mono text-[9.5px] tabular-nums text-cyan-700 dark:text-cyan-300">
                                <span className="h-1.5 w-1.5 rounded-full bg-cyan-500 animate-pulse" />
                                {Math.max(1, autoCliBadge.cycle)}/{autoCliBadge.maxCycles}
                              </span>
                            ) : autoUnseenDone ? (
                              <span className="inline-flex items-center gap-1 font-mono text-[9.5px] text-emerald-700 dark:text-emerald-300">
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                Done
                              </span>
                            ) : null}
                          </span>
                        </>
                      )}
                      {isCompact && (autoPausedErr || autoStalled || autoApproval || autoBusy || autoUnseenDone) && (
                        <span
                          aria-hidden="true"
                          className={`absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full ${
                            autoPausedErr
                              ? 'bg-red-500'
                              : autoStalled || autoApproval
                              ? 'bg-amber-500 animate-pulse'
                              : autoBusy
                              ? 'bg-cyan-500 animate-pulse'
                              : 'bg-emerald-500'
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        {/* Bottom Utility Dock: Sync, Accounts, Theme, Profile */}
        <div className={`shrink-0 border-t border-tc-border-subtle ${isCompact ? 'p-2 space-y-1.5' : 'p-2.5 space-y-1.5'}`}>
          {!isCompact ? (
            <>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    onOpenCloudSync();
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  aria-label="Cloud sync status"
                  title={
                    syncState === 'synced'
                      ? `Cloud Synced${lastSyncedAt ? ` · ${new Date(lastSyncedAt).toLocaleTimeString()}` : ''}`
                      : syncState === 'syncing'
                      ? 'Syncing account data…'
                      : syncState === 'offline'
                      ? 'Offline — changes queued safely'
                      : 'Open Cloud Sync & Accounts'
                  }
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-[11px] font-medium transition-colors hover:bg-tc-hover"
                >
                  {syncState === 'offline' || syncState === 'signed_out' ? (
                    <CloudOff className={`h-3.5 w-3.5 shrink-0 ${syncColorClass}`} />
                  ) : syncState === 'syncing' ? (
                    <RefreshCw className={`h-3.5 w-3.5 shrink-0 animate-spin ${syncColorClass}`} />
                  ) : (
                    <Cloud className={`h-3.5 w-3.5 shrink-0 ${syncColorClass}`} />
                  )}
                  <span className={`truncate ${syncColorClass}`}>{syncLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onOpenAccounts();
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] text-tc-muted transition-colors hover:bg-tc-hover hover:text-tc-text"
                  title="Open Connected Accounts Hub"
                >
                  <UserCheck className="h-3.5 w-3.5 shrink-0 text-tc-accent-text" />
                  <span>Keys</span>
                </button>
                <ThemeToggle theme={theme} onToggle={onToggleTheme} />
              </div>

              {userLabel || userEmail ? (
                <button
                  type="button"
                  onClick={onSignOut}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border border-tc-border-subtle bg-tc-panel px-2.5 py-1.5 text-[11.5px] text-tc-text-2 transition-colors hover:border-tc-border-strong hover:text-tc-text"
                  title={`Signed in as ${userEmail || userLabel}. Click to sign out.`}
                >
                  <span className="truncate font-medium">{userLabel || userEmail}</span>
                  <LogOut className="h-3.5 w-3.5 shrink-0 text-tc-subtle" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onSignIn();
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  className="tc-accent-gradient flex w-full items-center justify-center rounded-lg px-3 py-1.5 text-[11.5px] font-semibold text-white transition-all hover:brightness-110 active:scale-[0.99] whitespace-nowrap"
                >
                  Sign in with Google
                </button>
              )}
            </>
          ) : (
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={onOpenCloudSync}
                aria-label="Cloud sync status"
                title={`Sync: ${syncLabel}`}
                className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-tc-hover ${syncColorClass}`}
              >
                {syncState === 'offline' || syncState === 'signed_out' ? (
                  <CloudOff className="h-4 w-4" />
                ) : syncState === 'syncing' ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Cloud className="h-4 w-4" />
                )}
              </button>
              <ThemeToggle theme={theme} onToggle={onToggleTheme} />
              {userLabel || userEmail ? (
                <button
                  type="button"
                  onClick={onSignOut}
                  aria-label="Sign out"
                  title={`Sign out (${userEmail || userLabel})`}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-tc-muted transition-colors hover:bg-tc-hover hover:text-tc-text"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              ) : null}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Desktop Collapsible Vertical Sidebar */}
      <aside
        className={`hidden md:flex shrink-0 flex-col border-r border-tc-border transition-[width] duration-200 ease-out ${
          collapsed ? 'w-[60px]' : 'w-[228px]'
        }`}
      >
        {renderNavContent(collapsed, false)}
      </aside>

      {/* Mobile Sliding Navigation Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden" role="dialog" aria-modal="true" aria-label="Studio navigation">
          <button
            type="button"
            aria-label="Close navigation backdrop"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-black/55 backdrop-blur-[2px]"
          />
          <aside className="tc-drawer-in relative z-10 flex h-full w-[268px] max-w-[84vw] flex-col border-r border-tc-border tc-shadow-lg">
            {renderNavContent(false, true)}
          </aside>
        </div>
      )}
    </>
  );
};
