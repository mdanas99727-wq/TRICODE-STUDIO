import React from 'react';
import { AlertTriangle, Check, Copy, RefreshCw } from 'lucide-react';
import { scrubPoolSecrets } from '../lib/geminiKeyPool';
import { getGlobalGeminiPool } from '../lib/geminiPoolStore';
import { redactSecrets } from '../lib/security';
import { formatDiagnosticsText, getDiagnostics, recordDiagnostic } from '../lib/diagnostics';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  scope?: string;
  inline?: boolean;
  onReset?: () => void;
}

interface State {
  hasError: boolean;
  message: string;
  stack: string;
  copied: boolean;
}

function scrubAll(raw: string): string {
  return redactSecrets(scrubPoolSecrets(raw, getGlobalGeminiPool()));
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, State> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '', stack: '', copied: false };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    const rawMsg = error?.message || 'Unexpected rendering error.';
    return {
      hasError: true,
      message: scrubAll(rawMsg),
      stack: scrubAll(error?.stack || ''),
      copied: false,
    };
  }

  componentDidCatch(error: Error) {
    const safeMsg = scrubAll(error?.message || String(error));
    recordDiagnostic({
      level: 'error',
      source: this.props.scope ? `boundary:${this.props.scope}` : 'boundary:app',
      message: safeMsg,
    });
    console.error(`TriCode Studio [${this.props.scope || 'app'}] boundary caught:`, safeMsg);
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: '', stack: '', copied: false });
    this.props.onReset?.();
  };

  private handleCopy = async () => {
    const poolKeys = getGlobalGeminiPool().keys.map((k) => k.apiKey);
    const diagLog = formatDiagnosticsText(getDiagnostics(), poolKeys);
    const details = scrubAll(
      `Tab: ${this.props.scope || 'App'}\nError: ${this.state.message}\n\n${this.state.stack}\n\n--- Recent Diagnostics ---\n${diagLog}`.trim()
    );
    try {
      await navigator.clipboard.writeText(details);
      this.setState({ copied: true });
      setTimeout(() => this.setState({ copied: false }), 1800);
    } catch {
      // Clipboard blocked in some contexts
    }
  };

  render() {
    if (this.state.hasError) {
      const containerClass = this.props.inline
        ? 'flex h-full min-h-[360px] w-full items-center justify-center bg-tc-canvas p-6 text-tc-text'
        : 'flex min-h-screen items-center justify-center bg-tc-canvas p-6 text-tc-text';

      return (
        <div className={containerClass}>
          <div className="w-full max-w-lg rounded-xl border border-red-500/25 bg-tc-panel p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400">
                <AlertTriangle className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0 flex-1">
                <h1 className="text-sm font-semibold text-tc-text">
                  {this.props.scope ? `${this.props.scope} encountered an error` : 'Something went wrong'}
                </h1>
                <p className="mt-1 text-xs text-tc-muted">
                  The rest of TriCode Studio is still intact. You can reload this tab or copy sanitized diagnostics (all API keys and tokens are automatically scrubbed).
                </p>
              </div>
            </div>

            <div className="mt-4 max-h-36 overflow-y-auto rounded-lg border border-tc-border bg-tc-canvas p-3 font-mono text-[11px] leading-relaxed text-red-700 dark:text-red-300 break-words">
              {this.state.message}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={this.props.inline ? this.handleReset : () => window.location.reload()}
                className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-zinc-200"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {this.props.inline ? 'Reload Tab' : 'Reload Studio'}
              </button>
              <button
                type="button"
                onClick={this.handleCopy}
                className="inline-flex items-center gap-1.5 rounded-md border border-tc-border-strong bg-tc-surface px-3 py-1.5 text-xs font-medium text-tc-text-2 transition hover:border-tc-border-strong hover:bg-tc-elevated"
              >
                {this.state.copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                    Copied Diagnostics
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy Sanitized Diagnostics
                  </>
                )}
              </button>
              {this.props.inline && (
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="ml-auto text-xs text-tc-muted transition hover:text-tc-text-2"
                >
                  Reload full app
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
