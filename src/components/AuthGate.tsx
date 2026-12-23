import React, { useState } from 'react';
import { Columns2, Loader2, MessageSquareCode, ShieldCheck, Terminal } from 'lucide-react';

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

  const handleSignIn = async () => {
    setSigningIn(true);
    try {
      await onGoogleSignIn();
    } finally {
      setSigningIn(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#09090b] px-6 py-12 text-zinc-100">
      <div className="w-full max-w-4xl">
        <div className="grid gap-10 md:grid-cols-[1.1fr_0.9fr] md:items-center">
          <div>
            <p className="mb-3 text-xs font-medium tracking-wide text-emerald-400">
              Unified Multi-AI Coding Workspace
            </p>
            <h1 className="text-3xl font-bold tracking-tight text-zinc-50 sm:text-4xl [text-wrap:balance]">
              TriCode Studio
            </h1>
            <p className="mt-4 max-w-lg text-sm leading-relaxed text-zinc-400">
              One dense developer workbench combining Gemini, Claude, GPT, FreeLLMAPI, and local Ollama models—anchored by an interactive agentic coding terminal with diffs, permission gates, checkpoints, and an optional Windows companion bridge.
            </p>

            <div className="mt-8 space-y-4 border-t border-[#26262e] pt-6">
              <div className="flex items-start gap-3">
                <Terminal className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                <div>
                  <h2 className="text-sm font-semibold text-zinc-100">Claude Code Terminal</h2>
                  <p className="text-xs text-zinc-400">
                    Multi-turn tool loop, inline diffs, Plan / Ask / Auto-Edit modes, slash commands, virtual shell, and checkpoints.
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <MessageSquareCode className="mt-0.5 h-4 w-4 shrink-0 text-zinc-300" />
                <div>
                  <h2 className="text-sm font-semibold text-zinc-100">Multi-AI Chat</h2>
                  <p className="text-xs text-zinc-400">
                    Live SSE streaming, image attachments, forkable turns, and one-click send code to workspace.
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Columns2 className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <div>
                  <h2 className="text-sm font-semibold text-zinc-100">Compare Arena</h2>
                  <p className="text-xs text-zinc-400">
                    Run Gemini, Claude, GPT, and FreeLLMAPI side by side with latency telemetry, synthesis judging, and win-rate voting.
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-[#26262e] bg-[#111116] p-6">
            <h2 className="text-base font-semibold text-zinc-100">Sign in to your workspace</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              Sync projects, chat history, comparison votes, and prompt templates securely to your Google account.
            </p>

            <div className="mt-5 space-y-3">
              <button
                type="button"
                onClick={handleSignIn}
                disabled={signingIn}
                className="flex w-full items-center justify-center gap-2.5 rounded-md bg-zinc-50 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition-colors hover:bg-zinc-200 disabled:opacity-60"
              >
                {signingIn ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.84 14.09a6.97 6.97 0 0 1 0-4.18V7.07H2.18a11 11 0 0 0 0 9.86l3.66-2.84z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                    />
                  </svg>
                )}
                <span>{signingIn ? 'Opening Google Sign-In…' : 'Sign in with Google'}</span>
              </button>

              <button
                type="button"
                onClick={onContinueLocal}
                className="flex w-full items-center justify-center rounded-md border border-[#2f2f39] bg-[#18181f] px-4 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-500 hover:bg-[#1f1f28]"
              >
                Continue Locally (Bring Your Own Key / FreeLLMAPI)
              </button>
            </div>

            {authError && (
              <div className="mt-4 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {authError}
              </div>
            )}

            <div className="mt-5 flex items-start gap-2 rounded-md border border-[#26262e] bg-[#0c0c10] p-3 text-[11px] leading-relaxed text-zinc-400">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>
                <strong>TriCode App Login:</strong> Google Sign-In only saves your own workspaces, chats, votes, and prompt library. <strong>Model Access</strong> is separate—every visitor connects their own Free Tier Gemini key, FreeLLMAPI gateway, Ollama, or paid CLI/API key.
              </span>
            </div>

            <div className="mt-4 flex items-center justify-between text-[11px] text-zinc-500">
              <span>Gemini Access</span>
              <span className={geminiReady ? 'text-emerald-400' : 'text-amber-300'}>
                {geminiReady ? 'Own Key Ready' : 'Free Tier BYOK Required'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
