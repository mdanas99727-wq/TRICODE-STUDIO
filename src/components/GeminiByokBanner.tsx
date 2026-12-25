import React from 'react';
import { ExternalLink, KeyRound, PlugZap, Sparkles } from 'lucide-react';
import { ProviderId } from '../shared/types';

interface GeminiByokBannerProps {
  compact?: boolean;
  message?: string;
  onOpenSettings: (providerId?: ProviderId) => void;
  onSwitchToFreeLlm?: () => void;
  freeLlmReady?: boolean;
}

export const GeminiByokBanner: React.FC<GeminiByokBannerProps> = ({
  compact = false,
  message,
  onOpenSettings,
  onSwitchToFreeLlm,
  freeLlmReady = false,
}) => {
  if (compact) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/[0.07] px-3 py-2 text-[11px] text-amber-800 dark:text-amber-100">
        <div className="flex min-w-0 items-center gap-2">
          <KeyRound className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
          <span className="truncate">
            {message || 'Connect Your Own Key / Free Gateway — paste your own free Gemini key (owner key is disabled).'}
          </span>
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <a
            href="https://aistudio.google.com"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25 whitespace-nowrap"
          >
            <ExternalLink className="h-3 w-3" />
            <span>Get Free Gemini API Key</span>
          </a>
          <button
            type="button"
            onClick={() => onOpenSettings('gemini')}
            className="rounded bg-amber-500 px-2 py-0.5 text-[10.5px] font-semibold text-zinc-950 hover:bg-amber-400 whitespace-nowrap"
          >
            Connected Accounts
          </button>
          {onSwitchToFreeLlm && (
            <button
              type="button"
              onClick={onSwitchToFreeLlm}
              className="rounded border border-tc-border-strong bg-tc-surface px-2 py-0.5 text-[10.5px] text-tc-text-2 hover:border-emerald-500/40 whitespace-nowrap"
            >
              {freeLlmReady ? 'Switch to FreeLLMAPI' : 'Use FreeLLMAPI'}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-amber-500/30 bg-tc-surface p-4 text-left space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-emerald-500/35 bg-emerald-500/10">
            <Sparkles className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
          </div>
          <div>
            <h3 className="text-xs font-semibold text-tc-text">
              Connect Your Own Key / Free Gateway
            </h3>
            <p className="mt-0.5 text-[11px] leading-relaxed text-tc-muted">
              {message ||
                "The app owner's Gemini key is disabled so every visitor uses their own quota. Bring your own Free Tier Gemini key or connect FreeLLMAPI / Ollama locally."}
            </p>
          </div>
        </div>
        <span className="shrink-0 rounded border border-emerald-500/35 bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-700 dark:text-emerald-300">
          Free · No Card
        </span>
      </div>

      <div className="grid gap-1.5 rounded border border-tc-border bg-tc-canvas px-3 py-2 text-[10.5px] text-tc-text-2 sm:grid-cols-3">
        <div>
          <span className="font-mono text-emerald-700 dark:text-emerald-400">1.</span> Open AI Studio
        </div>
        <div>
          <span className="font-mono text-emerald-700 dark:text-emerald-400">2.</span> Go to API Keys
        </div>
        <div>
          <span className="font-mono text-emerald-700 dark:text-emerald-400">3.</span> Create Free Tier key &amp; paste here
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <a
          href="https://aistudio.google.com"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3 py-1.5 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400 whitespace-nowrap"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          <span>Get Free Gemini API Key</span>
        </a>
        <button
          type="button"
          onClick={() => onOpenSettings('gemini')}
          className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/12 px-3 py-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/20 whitespace-nowrap"
        >
          <KeyRound className="h-3.5 w-3.5" />
          <span>Paste Key in Connected Accounts</span>
        </button>
        {onSwitchToFreeLlm && (
          <button
            type="button"
            onClick={onSwitchToFreeLlm}
            className="inline-flex items-center gap-1.5 rounded-md border border-tc-border bg-tc-surface px-3 py-1.5 text-[11px] font-medium text-tc-text-2 hover:border-emerald-500/40 whitespace-nowrap"
          >
            <PlugZap className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
            <span>{freeLlmReady ? 'Run on FreeLLMAPI' : 'Set up FreeLLMAPI (127.0.0.1:31415)'}</span>
          </button>
        )}
      </div>
    </div>
  );
};
