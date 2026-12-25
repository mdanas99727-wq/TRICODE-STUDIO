import React, { useState } from 'react';
import { Columns2, Loader2, MessageSquareCode, ShieldCheck, Terminal, Workflow } from 'lucide-react';
import { BrandMark } from './ui/BrandMark';
import { ThemeToggle } from './ui/ThemeToggle';
import { useTheme } from '../lib/theme';

interface AuthGateProps {
  onGoogleSignIn: () => Promise<void>;
  onContinueLocal: () => void;
  geminiReady: boolean;
  authError?: string | null;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  onGoogleSignIn,
  onContinueLocal,
  geminiReady,
  authError,
}) => {
  const [signingIn, setSigningIn] = useState(false);
  const { theme, toggleTheme } = useTheme();

  const handleSignIn = async () => {
    setSigningIn(true);
    try {
      await onGoogleSignIn();
    } finally {
      setSigningIn(false);
    }
  };

  return (
    <div className="tc-hero-ambient flex min-h-screen flex-col text-tc-text">
      <div className="flex items-center justify-between px-6 py-4">
        <div className="flex items-center gap-2.5">
          <BrandMark size={26} />
          <span className="text-sm font-bold tracking-tight text-tc-text">TriCode Studio</span>
        </div>
        <ThemeToggle theme={theme} onToggle={toggleTheme} />
      </div>

      <main className="flex flex-1 items-center justify-center px-6 pb-16 pt-6">
        <div className="tc-animate-in w-full max-w-5xl">
          <div className="grid items-center gap-12 lg:grid-cols-[1.15fr_0.85fr]">
            <div>
              <p className="mb-3 text-xs font-semibold tracking-wide text-tc-accent-text">
                Multi-AI Command Workbench
              </p>
              <h1 className="text-4xl font-bold tracking-tight text-tc-text sm:text-5xl [text-wrap:balance] leading-[1.08]">
                Build faster across <span className="tc-accent-text-gradient">every model</span> in one studio.
              </h1>
              <p className="mt-4 max-w-xl text-[15px] leading-relaxed text-tc-muted">
                Unify Gemini, Claude, OpenAI, FreeLLMAPI, and local Ollama models inside a precision coding workspace with diffs, permission gates, checkpoints, and an optional local companion bridge.
              </p>

              <div className="mt-9 grid gap-5 border-t border-tc-border pt-7 sm:grid-cols-2">
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-tc-border bg-tc-surface text-tc-accent-text">
                    <Terminal className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-tc-text">Claude Code Terminal</h2>
                    <p className="mt-0.5 text-xs leading-relaxed text-tc-muted">
                      Multi-turn tool loops, inline diffs, Plan / Ask / Auto-Edit modes, and checkpoints.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-tc-border bg-tc-surface text-tc-violet-text">
                    <Workflow className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-tc-text">Automatic CLI</h2>
                    <p className="mt-0.5 text-xs leading-relaxed text-tc-muted">
                      Structured Brain-to-CLI execution cycles with approvals and review loops.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-tc-border bg-tc-surface text-tc-accent-text">
                    <MessageSquareCode className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-tc-text">Multi-AI Chat</h2>
                    <p className="mt-0.5 text-xs leading-relaxed text-tc-muted">
                      Live SSE streaming, image attachments, forkable turns, and send-to-terminal code blocks.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-tc-border bg-tc-surface text-tc-violet-text">
                    <Columns2 className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-tc-text">Compare Arena</h2>
                    <p className="mt-0.5 text-xs leading-relaxed text-tc-muted">
                      Benchmark Gemini, Claude, GPT, and FreeLLMAPI side by side with synthesis judging.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-tc-border bg-tc-surface p-7 tc-shadow-lg">
              <div className="mb-5">
                <h2 className="text-lg font-semibold tracking-tight text-tc-text">Enter your workspace</h2>
                <p className="mt-1 text-xs leading-relaxed text-tc-muted">
                  Sync projects, chat threads, votes, and prompt templates to your Google account, or continue strictly locally.
                </p>
              </div>

              <div className="space-y-3">
                <button
                  type="button"
                  onClick={handleSignIn}
                  disabled={signingIn}
                  className="tc-accent-gradient flex w-full items-center justify-center gap-2.5 rounded-xl px-4 py-2.5 text-sm font-semibold text-white transition-all hover:brightness-110 active:scale-[0.99] disabled:opacity-60 tc-shadow-sm"
                >
                  {signingIn ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#ffffff"
                        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
                      />
                      <path
                        fill="#e2e8f0"
                        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                      />
                      <path
                        fill="#cbd5e1"
                        d="M5.84 14.09a6.97 6.97 0 0 1 0-4.18V7.07H2.18a11 11 0 0 0 0 9.86l3.66-2.84z"
                      />
                      <path
                        fill="#ffffff"
                        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                      />
                    </svg>
                  )}
                  <span>{signingIn ? 'Opening Google Sign-In…' : 'Sign in with Google'}</span>
                </button>

                <button
                  type="button"
                  onClick={onContinueLocal}
                  className="flex w-full items-center justify-center rounded-xl border border-tc-border bg-tc-inset px-4 py-2.5 text-xs font-medium text-tc-text-2 transition-colors hover:border-tc-border-strong hover:bg-tc-elevated hover:text-tc-text"
                >
                  Continue Locally (Bring Your Own Key / FreeLLMAPI)
                </button>
              </div>

              {authError && (
                <div className="mt-4 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  {authError}
                </div>
              )}

              <div className="mt-6 flex items-start gap-2.5 rounded-xl border border-tc-border bg-tc-inset p-3.5 text-[11px] leading-relaxed text-tc-muted">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-tc-accent-text" />
                <span>
                  <strong className="font-semibold text-tc-text">TriCode App Login:</strong> Google Sign-In only saves your own workspaces, chats, votes, and prompt library. <strong className="font-semibold text-tc-text">Model Access</strong> is separate—every visitor connects their own Free Tier Gemini key, FreeLLMAPI gateway, Ollama, or API/CLI key.
                </span>
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-tc-border-subtle pt-3 text-[11px] text-tc-muted">
                <span>Gemini Access</span>
                <span className={geminiReady ? 'font-medium text-emerald-600 dark:text-emerald-400' : 'font-medium text-amber-600 dark:text-amber-300'}>
                  {geminiReady ? 'Own Key Ready' : 'Free Tier BYOK Required'}
                </span>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
