import React, { useState } from 'react';
import {
  Shield,
  ShieldAlert,
  ShieldCheck,
  Plus,
  Trash2,
  X,
  Save,
  AlertTriangle,
} from 'lucide-react';
import { PermissionMode } from '../shared/types';
import { PERMISSION_MODES } from '../lib/permissions';

interface PermissionsModalProps {
  open: boolean;
  onClose: () => void;
  permissionMode: PermissionMode;
  onChangeMode: (mode: PermissionMode) => void;
  allowRules: string[];
  askRules: string[];
  denyRules: string[];
  includeRiskyInCycle: boolean;
  onToggleIncludeRisky: (val: boolean) => void;
  onSaveSessionRules: (rules: {
    allowRules: string[];
    askRules: string[];
    denyRules: string[];
  }) => void;
  isLocalWorkspace: boolean;
  localRoot?: string;
  bridgeConnected: boolean;
  onSaveProjectLocalSettings?: (rules: {
    allowRules: string[];
    askRules: string[];
    denyRules: string[];
  }) => Promise<void>;
}

const RULE_EXAMPLES = [
  'Read',
  'Edit',
  'Write',
  'Bash(git status *)',
  'Bash(npm test *)',
  'Bash(rm *)',
];

export const PermissionsModal: React.FC<PermissionsModalProps> = ({
  open,
  onClose,
  permissionMode,
  onChangeMode,
  allowRules,
  askRules,
  denyRules,
  includeRiskyInCycle,
  onToggleIncludeRisky,
  onSaveSessionRules,
  isLocalWorkspace,
  localRoot,
  bridgeConnected,
  onSaveProjectLocalSettings,
}) => {
  const [activeList, setActiveList] = useState<'allow' | 'ask' | 'deny'>('allow');
  const [newRule, setNewRule] = useState('');
  const [draftAllow, setDraftAllow] = useState<string[]>(allowRules);
  const [draftAsk, setDraftAsk] = useState<string[]>(askRules);
  const [draftDeny, setDraftDeny] = useState<string[]>(denyRules);
  const [savingDisk, setSavingDisk] = useState(false);

  React.useEffect(() => {
    if (open) {
      setDraftAllow(allowRules);
      setDraftAsk(askRules);
      setDraftDeny(denyRules);
      setNewRule('');
    }
  }, [open, allowRules, askRules, denyRules]);

  if (!open) return null;

  const listMap = {
    allow: { items: draftAllow, set: setDraftAllow, label: 'Allow', tone: 'text-emerald-700 dark:text-emerald-300 border-emerald-800/70 bg-emerald-500/30' },
    ask: { items: draftAsk, set: setDraftAsk, label: 'Ask', tone: 'text-amber-700 dark:text-amber-300 border-amber-800/70 bg-amber-500/30' },
    deny: { items: draftDeny, set: setDraftDeny, label: 'Deny', tone: 'text-red-700 dark:text-red-300 border-red-800/70 bg-red-500/30' },
  };

  const addRule = (ruleText?: string) => {
    const clean = (ruleText ?? newRule).trim();
    if (!clean) return;
    const target = listMap[activeList];
    if (!target.items.includes(clean)) {
      target.set([...target.items, clean]);
    }
    if (!ruleText) setNewRule('');
  };

  const removeRule = (kind: 'allow' | 'ask' | 'deny', rule: string) => {
    const target = listMap[kind];
    target.set(target.items.filter((r) => r !== rule));
  };

  const handleSaveSession = () => {
    onSaveSessionRules({
      allowRules: draftAllow,
      askRules: draftAsk,
      denyRules: draftDeny,
    });
    onClose();
  };

  const handleSaveToDisk = async () => {
    if (!onSaveProjectLocalSettings) return;
    setSavingDisk(true);
    try {
      await onSaveProjectLocalSettings({
        allowRules: draftAllow,
        askRules: draftAsk,
        denyRules: draftDeny,
      });
      onSaveSessionRules({
        allowRules: draftAllow,
        askRules: draftAsk,
        denyRules: draftDeny,
      });
      onClose();
    } finally {
      setSavingDisk(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Permissions & Rules"
    >
      <div className="w-full max-w-2xl rounded-lg border border-tc-border bg-tc-canvas shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="flex items-center justify-between border-b border-tc-border px-4 py-3 bg-tc-surface/70">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
            <div>
              <h2 className="text-sm font-semibold text-tc-text">
                Permission Modes &amp; Rules
              </h2>
              <p className="text-[11px] text-tc-muted">
                Precedence: <span className="text-red-700 dark:text-red-300">Deny</span> &gt;{' '}
                <span className="text-amber-700 dark:text-amber-300">Ask</span> &gt;{' '}
                <span className="text-emerald-700 dark:text-emerald-300">Allow</span> (Bypass overrides prompts)
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-tc-muted hover:text-tc-text rounded hover:bg-tc-elevated"
            aria-label="Close permissions modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Active Mode Selector */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] uppercase tracking-wider text-tc-muted font-semibold">
                Active Mode
              </h3>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-tc-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeRiskyInCycle}
                  onChange={(e) => onToggleIncludeRisky(e.target.checked)}
                  className="rounded border-tc-border bg-tc-surface"
                />
                Include <code className="font-mono text-amber-700 dark:text-amber-300">auto</code> &amp;{' '}
                <code className="font-mono text-red-700 dark:text-red-300">bypassPermissions</code> in Shift+Tab cycle
              </label>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {PERMISSION_MODES.map((m) => {
                const active = permissionMode === m.id;
                const borderTone = active
                  ? m.tone === 'red'
                    ? 'border-red-500 bg-red-500/50 text-red-800 dark:text-red-200'
                    : m.tone === 'amber'
                    ? 'border-amber-500 bg-amber-500/40 text-amber-800 dark:text-amber-200'
                    : m.tone === 'sky'
                    ? 'border-sky-500 bg-sky-500/40 text-sky-800 dark:text-sky-200'
                    : 'border-emerald-500 bg-emerald-500/40 text-emerald-800 dark:text-emerald-200'
                  : 'border-tc-border bg-tc-surface/50 text-tc-text-2 hover:border-tc-border';
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onChangeMode(m.id)}
                    title={m.note || m.description}
                    className={`rounded border p-2 text-left transition-colors ${borderTone}`}
                  >
                    <div className="text-xs font-semibold flex items-center justify-between gap-1">
                      <span>{m.label}</span>
                      <code className="text-[10px] font-mono opacity-75">{m.id}</code>
                    </div>
                    <p className="mt-1 text-[10px] leading-snug text-tc-muted">{m.description}</p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Rule Tabs & Input */}
          <section className="space-y-2.5 border-t border-tc-border pt-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface p-0.5">
                {(['allow', 'ask', 'deny'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setActiveList(k)}
                    className={`rounded px-2.5 py-1 text-xs font-medium capitalize ${
                      activeList === k
                        ? k === 'allow'
                          ? 'bg-emerald-500/70 text-emerald-800 dark:text-emerald-200'
                          : k === 'ask'
                          ? 'bg-amber-500/70 text-amber-800 dark:text-amber-200'
                          : 'bg-red-500/70 text-red-800 dark:text-red-200'
                        : 'text-tc-muted hover:text-tc-text-2'
                    }`}
                  >
                    {k} ({listMap[k].items.length})
                  </button>
                ))}
              </div>
              <span className="text-[10px] text-tc-subtle">
                Use space before wildcard: <code className="font-mono text-tc-text-2">Bash(git status *)</code>
              </span>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newRule}
                onChange={(e) => setNewRule(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addRule();
                  }
                }}
                placeholder="e.g. Bash(git status *) or Edit(src/*)"
                className="flex-1 rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs font-mono text-tc-text focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => addRule()}
                className="inline-flex items-center gap-1 rounded bg-tc-elevated border border-tc-border px-3 py-1.5 text-xs text-tc-text hover:bg-tc-hover"
              >
                <Plus className="w-3.5 h-3.5" /> Add to {activeList}
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {RULE_EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => addRule(ex)}
                  className="rounded border border-tc-border bg-tc-surface px-2 py-0.5 text-[10px] font-mono text-tc-muted hover:border-tc-border-strong hover:text-tc-text-2"
                >
                  + {ex}
                </button>
              ))}
            </div>

            <div className="space-y-1.5 max-h-44 overflow-y-auto rounded border border-tc-border bg-tc-surface/40 p-2.5">
              {listMap[activeList].items.length === 0 ? (
                <div className="py-4 text-center text-xs text-tc-subtle">
                  No {activeList} rules configured.
                </div>
              ) : (
                listMap[activeList].items.map((rule) => (
                  <div
                    key={rule}
                    className={`flex items-center justify-between gap-2 rounded border px-2.5 py-1 text-xs font-mono ${listMap[activeList].tone}`}
                  >
                    <span className="truncate">{rule}</span>
                    <button
                      type="button"
                      onClick={() => removeRule(activeList, rule)}
                      className="text-tc-muted hover:text-red-300"
                      aria-label={`Remove ${rule}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>

          <div className="rounded border border-amber-800/60 bg-amber-500/30 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700 dark:text-amber-400" />
            <span>
              When saving rules to <code className="font-mono">.claude/settings.local.json</code>,
              do <strong>not</strong> store <code className="font-mono">auto</code> or{' '}
              <code className="font-mono">bypassPermissions</code> as{' '}
              <code className="font-mono">defaultMode</code> in project settings files — Claude
              Code ignores those values there. TriCode only writes{' '}
              <code className="font-mono">permissions.allow / ask / deny</code>.
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-tc-border bg-tc-surface/70 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-tc-border px-3 py-1.5 text-xs text-tc-text-2 hover:bg-tc-elevated"
          >
            Cancel
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={
                !isLocalWorkspace || !bridgeConnected || !onSaveProjectLocalSettings || savingDisk
              }
              title={
                !isLocalWorkspace
                  ? 'Open a local folder via Companion Bridge to write .claude/settings.local.json'
                  : localRoot
              }
              onClick={() => void handleSaveToDisk()}
              className="inline-flex items-center gap-1.5 rounded border border-emerald-700 bg-emerald-500/60 px-3 py-1.5 text-xs font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/60 disabled:opacity-40"
            >
              <Save className="w-3.5 h-3.5" />
              {savingDisk ? 'Saving...' : 'Save to .claude/settings.local.json'}
            </button>
            <button
              type="button"
              onClick={handleSaveSession}
              className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
            >
              <ShieldCheck className="w-3.5 h-3.5" /> Save for this session
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface BypassConfirmModalProps {
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const BypassConfirmModal: React.FC<BypassConfirmModalProps> = ({
  open,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Confirm Bypass Permissions Mode"
    >
      <div className="w-full max-w-md rounded-lg border border-red-600 bg-tc-canvas shadow-2xl overflow-hidden">
        <div className="flex items-center gap-2 border-b border-red-900/70 bg-red-500/60 px-4 py-3">
          <ShieldAlert className="w-5 h-5 text-red-700 dark:text-red-400 shrink-0" />
          <h2 className="text-sm font-semibold text-red-800 dark:text-red-200">
            Enable Bypass Permissions Mode?
          </h2>
        </div>
        <div className="p-4 space-y-3 text-xs text-tc-text-2 leading-relaxed">
          <p>
            <code className="font-mono text-red-700 dark:text-red-300">bypassPermissions</code> is equivalent to{' '}
            <code className="font-mono text-red-700 dark:text-red-300">--dangerously-skip-permissions</code>.
          </p>
          <p>
            It skips <strong>all</strong> tool confirmation prompts — including file edits inside
            protected paths (<code className="font-mono">.git</code>,{' '}
            <code className="font-mono">.claude</code>) and arbitrary shell commands.
          </p>
          <p className="rounded border border-red-900/60 bg-red-500/30 p-2.5 text-red-800 dark:text-red-200">
            Only enable this on backed-up repositories, disposable workspaces, or isolated
            containers. Do not store it as <code>defaultMode</code> in project settings.
          </p>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-tc-border bg-tc-surface/60 px-4 py-3">
          <button
            type="button"
            onClick={onCancel}
            className="rounded border border-tc-border px-3 py-1.5 text-xs text-tc-text-2 hover:bg-tc-elevated"
          >
            Stay Safe (Cancel)
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500"
          >
            I Understand, Enable Bypass
          </button>
        </div>
      </div>
    </div>
  );
};
