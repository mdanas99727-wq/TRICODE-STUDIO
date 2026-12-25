import React from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

export interface ToastItem {
  id: string;
  message: string;
  kind?: 'info' | 'success' | 'error';
}

interface ToastHostProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export const ToastHost: React.FC<ToastHostProps> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;
  const visible = toasts.slice(-3);
  return (
    <div
      className="pointer-events-none fixed bottom-4 right-4 z-[60] flex flex-col gap-2"
      aria-live="polite"
    >
      {visible.map((t) => {
        const Icon =
          t.kind === 'success' ? CheckCircle2 : t.kind === 'error' ? AlertTriangle : Info;
        const styleClass =
          t.kind === 'success'
            ? 'border-emerald-500/35 text-emerald-700 dark:text-emerald-200'
            : t.kind === 'error'
            ? 'border-red-500/35 text-red-700 dark:text-red-200'
            : 'border-tc-border-strong text-tc-text';
        const iconClass =
          t.kind === 'success'
            ? 'text-emerald-600 dark:text-emerald-400'
            : t.kind === 'error'
            ? 'text-red-600 dark:text-red-400'
            : 'text-tc-accent-text';
        return (
          <div
            key={t.id}
            role={t.kind === 'error' ? 'alert' : 'status'}
            className={`tc-toast-in pointer-events-auto flex max-w-sm items-start gap-2.5 rounded-xl border bg-tc-surface px-3.5 py-2.5 text-xs tc-shadow-md ${styleClass}`}
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconClass}`} />
            <span className="flex-1 leading-snug text-tc-text">{t.message}</span>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="rounded-md p-0.5 text-tc-muted transition-colors hover:bg-tc-hover hover:text-tc-text"
              aria-label="Dismiss notification"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
