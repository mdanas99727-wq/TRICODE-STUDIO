import React, { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS: Array<{ title: string; items: Array<{ keys: string[]; label: string }> }> = [
  {
    title: 'Global Navigation',
    items: [
      { keys: ['Ctrl', 'K'], label: 'Open Command Palette / Search' },
      { keys: ['?'], label: 'Open Keyboard Shortcuts' },
      { keys: ['Esc'], label: 'Close active modal or popover' },
    ],
  },
  {
    title: 'Claude Code Terminal',
    items: [
      { keys: ['Enter'], label: 'Send prompt or command' },
      { keys: ['Shift', 'Enter'], label: 'Insert newline' },
      { keys: ['Shift', 'Tab'], label: 'Cycle permission mode' },
      { keys: ['Esc', 'Esc'], label: 'Interrupt streaming turn' },
      { keys: ['/'], label: 'Open slash command menu (/model, /plan, /compact)' },
    ],
  },
  {
    title: 'Automatic CLI & Chat',
    items: [
      { keys: ['Ctrl', 'Enter'], label: 'Submit prompt in Multi-AI Chat / Arena' },
      { keys: ['Shift', 'Enter'], label: 'Newline in goal or prompt editor' },
    ],
  },
];

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({ open, onClose }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-xl border border-tc-border-strong bg-tc-panel p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-tc-border pb-3">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
            <h2 id="shortcuts-modal-title" className="text-sm font-semibold text-tc-text">
              Keyboard Shortcuts
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-tc-subtle transition hover:bg-tc-inset hover:text-tc-text-2"
            aria-label="Close shortcuts modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 max-h-[65vh] space-y-5 overflow-y-auto pr-1">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title}>
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-tc-subtle">
                {group.title}
              </h3>
              <div className="space-y-1.5">
                {group.items.map((item) => (
                  <div
                    key={item.label}
                    className="flex items-center justify-between gap-4 rounded-lg border border-tc-border bg-tc-surface px-3 py-2"
                  >
                    <span className="text-xs text-tc-text-2">{item.label}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      {item.keys.map((k, idx) => (
                        <React.Fragment key={`${item.label}-${idx}`}>
                          {idx > 0 && <span className="text-[10px] text-tc-subtle">+</span>}
                          <kbd className="rounded border border-tc-border-strong bg-tc-canvas px-1.5 py-0.5 font-mono text-[10px] font-medium text-tc-text-2">
                            {k}
                          </kbd>
                        </React.Fragment>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-4 flex items-center justify-between border-t border-tc-border pt-3 text-[11px] text-tc-subtle">
          <span>Tip: Press ? anywhere outside text inputs to toggle this guide.</span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-tc-border bg-tc-surface px-3 py-1 text-xs font-medium text-tc-text-2 transition hover:bg-tc-elevated"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
