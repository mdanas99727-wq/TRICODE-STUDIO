import { redactSecrets } from './security';

export type DiagnosticLevel = 'info' | 'warn' | 'error';

export interface DiagnosticEvent {
  id: string;
  timestamp: number;
  level: DiagnosticLevel;
  source: string;
  provider?: string;
  model?: string;
  status?: number;
  elapsedMs?: number;
  message: string;
}

export const MAX_DIAGNOSTIC_EVENTS = 100;

let buffer: DiagnosticEvent[] = [];
const listeners = new Set<() => void>();
let hooksInstalled = false;

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber render errors
    }
  }
}

export function isHarmlessBrowserNoise(message: string): boolean {
  return /ResizeObserver loop (limit exceeded|completed with undelivered notifications)/i.test(
    String(message || '')
  );
}

export function recordDiagnostic(
  input: Omit<DiagnosticEvent, 'id' | 'timestamp'>,
  extraSecrets?: readonly (string | undefined | null)[]
): DiagnosticEvent {
  const entry: DiagnosticEvent = {
    id: `diag_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    level: input.level,
    source: redactSecrets(input.source || 'app', extraSecrets).slice(0, 64),
    provider: input.provider ? String(input.provider).slice(0, 32) : undefined,
    model: input.model ? redactSecrets(input.model, extraSecrets).slice(0, 80) : undefined,
    status: typeof input.status === 'number' ? input.status : undefined,
    elapsedMs: typeof input.elapsedMs === 'number' ? Math.max(0, Math.round(input.elapsedMs)) : undefined,
    message: redactSecrets(input.message, extraSecrets).slice(0, 600),
  };

  buffer = [...buffer.slice(-(MAX_DIAGNOSTIC_EVENTS - 1)), entry];
  notify();
  return entry;
}

export function getDiagnostics(): readonly DiagnosticEvent[] {
  return buffer;
}

export function clearDiagnostics(): void {
  buffer = [];
  notify();
}

export function subscribeDiagnostics(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function formatDiagnosticsText(
  events: readonly DiagnosticEvent[] = buffer,
  extraSecrets?: readonly (string | undefined | null)[]
): string {
  if (events.length === 0) return 'No diagnostic events recorded.';
  const lines = events.map((ev) => {
    const ts = new Date(ev.timestamp).toISOString();
    const parts = [ts, ev.level.toUpperCase(), `[${ev.source}]`];
    if (ev.provider || ev.model) {
      parts.push(`${ev.provider || '?'}:${ev.model || '?'}`);
    }
    if (ev.status !== undefined) parts.push(`HTTP ${ev.status}`);
    if (ev.elapsedMs !== undefined) parts.push(`${ev.elapsedMs}ms`);
    parts.push('-', ev.message);
    return parts.join(' ');
  });
  return redactSecrets(lines.join('\n'), extraSecrets);
}

/**
 * Installs global window error & unhandledrejection hooks once.
 * Ignores benign ResizeObserver loop notifications and always redacts secrets.
 */
export function installGlobalErrorHooks(): () => void {
  if (typeof window === 'undefined' || hooksInstalled) return () => {};
  hooksInstalled = true;

  const onError = (ev: ErrorEvent) => {
    const msg = ev.message || ev.error?.message || 'Unknown window error';
    if (isHarmlessBrowserNoise(msg)) return;
    recordDiagnostic({
      level: 'error',
      source: 'window.error',
      message: msg,
    });
  };

  const onRejection = (ev: PromiseRejectionEvent) => {
    const reason = ev.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || 'Unhandled promise rejection');
    if (isHarmlessBrowserNoise(msg)) return;
    recordDiagnostic({
      level: 'error',
      source: 'unhandledrejection',
      message: msg,
    });
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    hooksInstalled = false;
  };
}
