import React, { useEffect, useMemo, useState } from 'react';
import { Activity, Check, Copy, Search, Trash2 } from 'lucide-react';
import {
  clearDiagnostics,
  DiagnosticEvent,
  DiagnosticLevel,
  formatDiagnosticsText,
  getDiagnostics,
  MAX_DIAGNOSTIC_EVENTS,
  subscribeDiagnostics,
} from '../lib/diagnostics';
import { getGlobalGeminiPool } from '../lib/geminiPoolStore';

interface DiagnosticsPanelProps {
  onToast?: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

export const DiagnosticsPanel: React.FC<DiagnosticsPanelProps> = ({ onToast }) => {
  const [events, setEvents] = useState<readonly DiagnosticEvent[]>(() => getDiagnostics());
  const [levelFilter, setLevelFilter] = useState<'all' | DiagnosticLevel>('all');
  const [search, setSearch] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setEvents(getDiagnostics());
    return subscribeDiagnostics(() => setEvents(getDiagnostics()));
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...events]
      .reverse()
      .filter((ev) => {
        if (levelFilter !== 'all' && ev.level !== levelFilter) return false;
        if (!q) return true;
        return (
          ev.source.toLowerCase().includes(q) ||
          ev.message.toLowerCase().includes(q) ||
          (ev.provider || '').toLowerCase().includes(q) ||
          (ev.model || '').toLowerCase().includes(q) ||
          String(ev.status || '').includes(q)
        );
      });
  }, [events, levelFilter, search]);

  const handleCopy = async () => {
    const poolKeys = getGlobalGeminiPool().keys.map((k) => k.apiKey);
    const text = formatDiagnosticsText(filtered, poolKeys);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      onToast?.('Copied sanitized diagnostics (all keys scrubbed).', 'success');
    } catch {
      onToast?.('Could not access clipboard.', 'error');
    }
  };

  return (
    <section
      id="diagnostics-panel"
      className="rounded-lg border border-tc-border bg-tc-panel p-5 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
          <h2 className="text-sm font-semibold text-tc-text">Diagnostics</h2>
          <span className="font-mono text-[10px] tabular-nums text-tc-subtle">
            {events.length}/{MAX_DIAGNOSTIC_EVENTS} events · in-memory only
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded border border-tc-border-strong bg-tc-surface px-2.5 py-1 text-[11px] font-medium text-tc-text-2 hover:border-emerald-500/40"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-700 dark:text-emerald-400" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Copied' : 'Copy Sanitized Diagnostics'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              clearDiagnostics();
              onToast?.('Cleared diagnostics log.', 'info');
            }}
            disabled={events.length === 0}
            className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[11px] text-tc-muted hover:text-tc-text disabled:opacity-40"
          >
            <Trash2 className="h-3 w-3" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      <p className="text-[11px] text-tc-muted">
        Captures recent provider failures, bridge errors, stream timeouts, and uncaught browser errors (last {MAX_DIAGNOSTIC_EVENTS} events). API keys, Bearer tokens, and pairing secrets are automatically redacted before display or copy.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1 rounded border border-tc-border bg-tc-canvas p-0.5 text-[10.5px]">
          {(['all', 'error', 'warn', 'info'] as const).map((lvl) => (
            <button
              key={lvl}
              type="button"
              onClick={() => setLevelFilter(lvl)}
              className={`rounded px-2 py-0.5 capitalize transition-colors ${
                levelFilter === lvl
                  ? 'bg-tc-elevated text-tc-text font-medium'
                  : 'text-tc-subtle hover:text-tc-text-2'
              }`}
            >
              {lvl}
            </button>
          ))}
        </div>
        <div className="relative flex-1 min-w-[180px]">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-tc-subtle" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by tab, provider, model, HTTP status…"
            className="w-full rounded border border-tc-border bg-tc-canvas py-1 pl-7 pr-2.5 text-[11px] text-tc-text-2 placeholder:text-tc-subtle outline-none focus:border-emerald-500/50"
          />
        </div>
      </div>

      <div className="max-h-72 overflow-y-auto rounded-md border border-tc-border bg-tc-canvas divide-y divide-tc-border font-mono text-[10.5px]">
        {filtered.length === 0 ? (
          <div className="px-4 py-8 text-center text-tc-subtle">
            No matching diagnostic events yet.
          </div>
        ) : (
          filtered.map((ev) => (
            <div key={ev.id} className="px-3 py-2 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2 text-[10px]">
                <span className="tabular-nums text-tc-subtle">
                  {new Date(ev.timestamp).toLocaleTimeString()}
                </span>
                <span
                  className={`uppercase font-semibold ${
                    ev.level === 'error'
                      ? 'text-red-700 dark:text-red-400'
                      : ev.level === 'warn'
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-sky-700 dark:text-sky-400'
                  }`}
                >
                  {ev.level}
                </span>
                <span className="text-tc-text-2">[{ev.source}]</span>
                {(ev.provider || ev.model) && (
                  <span className="text-emerald-700 dark:text-emerald-300">
                    {ev.provider || '?'}:{ev.model || '?'}
                  </span>
                )}
                {ev.status !== undefined && (
                  <span className="text-amber-800 dark:text-amber-200 tabular-nums">HTTP {ev.status}</span>
                )}
                {ev.elapsedMs !== undefined && (
                  <span className="text-tc-subtle tabular-nums">{ev.elapsedMs}ms</span>
                )}
              </div>
              <div className="text-tc-text-2 break-words leading-relaxed">{ev.message}</div>
            </div>
          ))
        )}
      </div>
    </section>
  );
};
