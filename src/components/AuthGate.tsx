import React, { useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BookMarked,
  Bot,
  Check,
  Columns2,
  Cpu,
  FileCode2,
  Film,
  FolderKanban,
  GitBranch,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  MessageSquareCode,
  PlugZap,
  ShieldCheck,
  Terminal,
  Workflow,
} from 'lucide-react';
import { BrandMark } from './ui/BrandMark';
import { ThemeToggle } from './ui/ThemeToggle';
import { useTheme } from '../lib/theme';
import heroObsidianImg from '../assets/images/atelier_hero_obsidian_1798211929662.jpg';
import animeFrameImg from '../assets/images/atelier_anime_frame_1798211928732.jpg';

import { LORD_USERNAME, resolveLoginEmail } from '../lib/accountControlCore';

interface AuthGateProps {
  onGoogleSignIn: () => Promise<void>;
  onPasswordSignIn?: (email: string, password: string) => Promise<void>;
  onPasswordReset?: (email: string) => Promise<void>;
  onContinueLocal: () => void;
  geminiReady: boolean;
  authError?: string | null;
}

type ShowcaseId = 'projects' | 'chat' | 'terminal' | 'autocli' | 'arena' | 'anime';

const SHOWCASE_TABS: Array<{
  id: ShowcaseId;
  label: string;
  caption: string;
  Icon: React.ElementType;
}> = [
  { id: 'projects', label: 'Projects', caption: 'Universal hub & domain packs', Icon: FolderKanban },
  { id: 'chat', label: 'Multi-AI Chat', caption: 'Forkable streaming threads', Icon: MessageSquareCode },
  { id: 'terminal', label: 'Terminal', caption: 'Focus, Split & Full IDE', Icon: Terminal },
  { id: 'autocli', label: 'Auto CLI', caption: 'Planned agent cycles', Icon: Workflow },
  { id: 'arena', label: 'Compare Arena', caption: 'Parallel model evaluation', Icon: Columns2 },
  { id: 'anime', label: 'Anime Studio', caption: 'Story bible & storyboards', Icon: Film },
];

const WORKFLOW_STEPS = [
  {
    index: '01',
    stage: 'Plan',
    title: 'Scope inside Universal Projects',
    detail: 'Pick one of 14 domain packs—engineering, web apps, AI automation, design, video, or anime—with milestones, tasks, and shared docs.',
  },
  {
    index: '02',
    stage: 'Build',
    title: 'Code with live diffs & gates',
    detail: 'Work in Focus, Split, or Full IDE layouts inside the Terminal with virtual files or a connected local folder via Companion Bridge.',
  },
  {
    index: '03',
    stage: 'Orchestrate',
    title: 'Run structured Auto CLI loops',
    detail: 'Pair a reasoning Brain with CLI execution across approval checkpoints, live output streams, and recoverable timelines.',
  },
  {
    index: '04',
    stage: 'Compare',
    title: 'Evaluate models side by side',
    detail: 'Send the same prompt to Gemini, Claude, OpenAI, FreeLLMAPI, or local Ollama in Compare Arena before committing to an approach.',
  },
  {
    index: '05',
    stage: 'Create',
    title: 'Ship prompts & productions',
    detail: 'Curate parameterized prompt templates, connect generic MCP tools and custom agents, and direct scenes inside Anime Studio.',
  },
];

const PROVIDERS = [
  {
    name: 'Google Gemini',
    role: 'Cloud API · BYOK key pool',
    detail: 'Bring your own Free Tier key with multi-key rotation, cooldown tracking, and model-level overload handling.',
  },
  {
    name: 'Anthropic Claude',
    role: 'Local CLI & API compatible',
    detail: 'Pair your local Claude Code CLI through the Companion Bridge or configure compatible endpoints for streaming workflows.',
  },
  {
    name: 'FreeLLMAPI',
    role: 'Multi-provider gateway',
    detail: 'Route requests across free-tier compatible catalogs with health tracking and automatic failover controls.',
  },
  {
    name: 'Ollama',
    role: 'Local offline runtime',
    detail: 'Connect directly to local Ollama instances for private experimentation with zero external API billing.',
  },
  {
    name: 'OpenAI API',
    role: 'Standard API key',
    detail: 'Connect standard OpenAI API credentials and OpenAI-compatible custom endpoints for chat, coding, and Arena comparisons.',
  },
];

export const AuthGate: React.FC<AuthGateProps> = ({
  onGoogleSignIn,
  onPasswordSignIn,
  onPasswordReset,
  onContinueLocal,
  geminiReady,
  authError,
}) => {
  const [signingIn, setSigningIn] = useState(false);
  const [activeShowcase, setActiveShowcase] = useState<ShowcaseId>('terminal');
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginMode, setLoginMode] = useState<'password' | 'reset'>('password');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const { theme, toggleTheme } = useTheme();

  const handleSignIn = async () => {
    setLocalError(null);
    setSigningIn(true);
    try {
      await onGoogleSignIn();
    } finally {
      setSigningIn(false);
    }
  };

  const openLoginModal = (mode: 'password' | 'reset' = 'password') => {
    setLocalError(null);
    setResetNotice(null);
    setLoginMode(mode);
    setLoginOpen(true);
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setResetNotice(null);
    const resolved = resolveLoginEmail(identifier);
    if (!resolved.ok) {
      setLocalError(resolved.error);
      return;
    }
    if (!password) {
      setLocalError('Enter your password.');
      return;
    }
    if (!onPasswordSignIn) {
      setLocalError('Password sign-in is not configured.');
      return;
    }
    setSigningIn(true);
    try {
      await onPasswordSignIn(resolved.email, password);
      setPassword('');
      setLoginOpen(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Invalid email address or password.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setResetNotice(null);
    const resolved = resolveLoginEmail(identifier);
    if (!resolved.ok) {
      setLocalError(resolved.error);
      return;
    }
    if (!onPasswordReset) {
      setLocalError('Password recovery is not configured.');
      return;
    }
    setSigningIn(true);
    try {
      await onPasswordReset(resolved.email);
      setResetNotice(
        'If an eligible password account matches that identifier, Firebase has sent a password-reset email link. Check your inbox and spam folder.'
      );
    } catch {
      // Keep enumeration-safe generic message unless network explicitly failed
      setResetNotice(
        'If an eligible password account matches that identifier, Firebase has sent a password-reset email link. Check your inbox and spam folder.'
      );
    } finally {
      setSigningIn(false);
    }
  };

  const scrollTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const currentTab = SHOWCASE_TABS.find((t) => t.id === activeShowcase) ?? SHOWCASE_TABS[0];

  return (
    <div className="flex min-h-screen flex-col bg-tc-canvas text-tc-text">
      {/* Clean 3-Zone Editorial Top Bar */}
      <header className="tc-obsidian-glass sticky top-0 z-40 border-b border-tc-border-subtle">
        <div className="mx-auto flex h-15 max-w-7xl items-center justify-between gap-8 px-5 sm:px-8">
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="flex shrink-0 items-center gap-2.5 text-left whitespace-nowrap focus-visible:outline-none"
          >
            <BrandMark size={24} />
            <span className="font-display text-[15px] font-semibold tracking-tight text-tc-text whitespace-nowrap">
              TriCode Studio
            </span>
          </button>

          <nav
            className="hidden md:flex items-center gap-7 text-[13px] font-medium text-tc-muted"
            aria-label="Product navigation"
          >
            {[
              { id: 'showcase', label: 'Showcase' },
              { id: 'workflow', label: 'Workflow' },
              { id: 'providers', label: 'Providers' },
              { id: 'capabilities', label: 'Capabilities' },
              { id: 'privacy', label: 'Privacy' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => scrollTo(item.id)}
                className="whitespace-nowrap transition-colors hover:text-tc-text"
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex shrink-0 items-center gap-2.5">
            <ThemeToggle theme={theme} onToggle={toggleTheme} />
            <button
              type="button"
              onClick={() => openLoginModal('password')}
              disabled={signingIn}
              className="tc-accent-gradient rounded-lg px-4 py-1.5 text-[12.5px] font-semibold text-white transition-all hover:brightness-110 active:scale-[0.99] disabled:opacity-60 whitespace-nowrap"
            >
              {signingIn ? 'Opening…' : 'Sign in'}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* A. CINEMATIC HERO */}
        <section className="relative overflow-hidden border-b border-tc-border-subtle">
          {/* Architectural Obsidian Backdrop (subtle in light mode, rich in dark mode) */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
            <img
              src={heroObsidianImg}
              alt=""
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover object-center opacity-[0.14] dark:opacity-[0.58] scale-[1.02] transition-opacity duration-300"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-tc-canvas/80 via-tc-canvas/65 to-tc-canvas dark:from-[#07090e]/70 dark:via-[#07090e]/55 dark:to-[#07090e]" />
            <div className="absolute inset-0 bg-[radial-gradient(ellipse_62%_48%_at_50%_18%,rgba(34,211,238,0.10),transparent_72%)] dark:bg-[radial-gradient(ellipse_62%_48%_at_50%_18%,rgba(34,211,238,0.14),transparent_72%)]" />
          </div>

          <div className="relative mx-auto max-w-7xl px-5 pt-16 pb-14 sm:px-8 sm:pt-22 sm:pb-16 lg:pt-24">
            <div className="mx-auto max-w-4xl text-center">
              <p className="tc-animate-in font-mono text-[11.5px] tracking-wide text-tc-accent-text">
                Obsidian Atelier · Multi-Provider Development Workbench
              </p>

              <h1 className="tc-animate-in font-display mx-auto mt-5 max-w-4xl text-[clamp(2.4rem,5.2vw,4.35rem)] font-semibold leading-[1.04] tracking-[-0.035em] text-tc-text [text-wrap:balance]">
                Plan, build, and direct across{' '}
                <span className="tc-accent-text-gradient">every AI model</span> you trust.
              </h1>

              <p className="tc-animate-in mx-auto mt-6 max-w-2xl text-[15.5px] sm:text-[17px] leading-[1.6] text-tc-muted [text-wrap:balance]">
                A cohesive desktop-grade studio combining Universal Projects, an adaptive coding Terminal, forkable Multi-AI Chat, Auto CLI orchestration, Compare Arena, and Anime Studio—under one calm obsidian interface.
              </p>

              <div className="tc-animate-in mt-9 flex flex-col sm:flex-row items-center justify-center gap-3.5">
                <button
                  type="button"
                  onClick={() => openLoginModal('password')}
                  disabled={signingIn}
                  className="tc-accent-gradient flex w-full sm:w-auto items-center justify-center gap-2 rounded-xl px-6 py-3 text-[13.5px] font-semibold text-white transition-all hover:brightness-110 active:scale-[0.99] disabled:opacity-60 tc-shadow-md whitespace-nowrap"
                >
                  <KeyRound className="h-4 w-4 shrink-0" />
                  <span>Private Sign in</span>
                </button>

                <button
                  type="button"
                  onClick={handleSignIn}
                  disabled={signingIn}
                  className="flex w-full sm:w-auto items-center justify-center gap-2.5 rounded-xl border border-tc-border-strong bg-tc-surface/95 px-5 py-3 text-[13.5px] font-medium text-tc-text transition-colors hover:bg-tc-elevated disabled:opacity-60 whitespace-nowrap"
                >
                  {signingIn ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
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
                  className="flex w-full sm:w-auto items-center justify-center gap-2 rounded-xl border border-tc-border-strong bg-tc-surface/95 px-5 py-3 text-[13.5px] font-medium text-tc-text transition-colors hover:bg-tc-elevated whitespace-nowrap"
                >
                  <span>Open Studio Locally</span>
                  <ArrowRight className="h-4 w-4 text-tc-muted" />
                </button>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[12px] text-tc-subtle">
                <span>Cloud sync optional</span>
                <span aria-hidden="true">·</span>
                <span>Virtual workspace included</span>
                <span aria-hidden="true">·</span>
                <span>
                  Gemini key:{' '}
                  <span className={geminiReady ? 'font-medium text-emerald-700 dark:text-emerald-400' : 'font-medium text-amber-700 dark:text-amber-300'}>
                    {geminiReady ? 'configured' : 'bring your own Free Tier key'}
                  </span>
                </span>
              </div>

              {authError && (
                <div className="mx-auto mt-5 max-w-lg rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-2.5 text-[12.5px] text-red-700 dark:text-red-300">
                  {authError}
                </div>
              )}
            </div>

            {/* B. INTERACTIVE 6-WORKSPACE PRODUCT SHOWCASE */}
            <div id="showcase" className="mx-auto mt-14 max-w-6xl scroll-mt-20">
              <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-semibold text-tc-text">
                    Six connected workspaces
                  </h2>
                  <p className="mt-0.5 text-[12.5px] text-tc-muted">
                    {currentTab.caption} · Illustrative interface preview with sample records
                  </p>
                </div>

                <div
                  role="tablist"
                  aria-label="Workspace previews"
                  className="flex flex-wrap items-center gap-1 rounded-xl border border-tc-border bg-tc-panel/90 p-1"
                >
                  {SHOWCASE_TABS.map(({ id, label, Icon }) => {
                    const active = activeShowcase === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setActiveShowcase(id)}
                        className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-all whitespace-nowrap ${
                          active
                            ? 'bg-tc-surface text-tc-text tc-shadow-sm'
                            : 'text-tc-muted hover:text-tc-text'
                        }`}
                      >
                        <Icon className={`h-3.5 w-3.5 ${active ? 'text-tc-accent-text' : 'text-tc-subtle'}`} />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="tc-atelier-stage overflow-hidden rounded-2xl">
                {/* Application Window Chrome */}
                <div className="flex h-10 items-center justify-between border-b border-tc-border bg-tc-chrome px-4 text-[11.5px]">
                  <div className="flex items-center gap-2 min-w-0">
                    <BrandMark size={16} />
                    <span className="font-display font-semibold text-tc-text whitespace-nowrap">TriCode Studio</span>
                    <span aria-hidden="true" className="text-tc-subtle">/</span>
                    <span className="font-mono text-tc-accent-text truncate">{currentTab.label}</span>
                    <span aria-hidden="true" className="hidden sm:inline text-tc-subtle">/</span>
                    <span className="hidden sm:inline font-mono text-tc-subtle truncate">tricode-demo-app</span>
                  </div>
                  <div className="hidden sm:flex items-center gap-2 font-mono text-[10.5px] text-tc-subtle shrink-0">
                    <kbd className="tc-keycap">⌘K</kbd>
                    <span>Command Palette</span>
                  </div>
                </div>

                {/* Interior Mirror */}
                <div className="grid min-h-[400px] md:grid-cols-[196px_minmax(0,1fr)] bg-tc-canvas">
                  <div className="hidden md:flex flex-col border-r border-tc-border bg-tc-chrome p-3 space-y-4">
                    <div className="flex items-center justify-between rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1.5 font-mono text-[10.5px] text-tc-text-2">
                      <span className="truncate">tricode-demo-app</span>
                      <span className="text-tc-subtle text-[9px]">VRT</span>
                    </div>
                    <div className="space-y-0.5 text-[11.5px]">
                      <div className="px-2 pb-1 text-[10px] text-tc-subtle">Studio</div>
                      {[
                        { id: 'projects' as ShowcaseId, label: 'Projects', Icon: FolderKanban },
                        { id: 'terminal' as ShowcaseId, label: 'Terminal', Icon: Terminal },
                        { id: 'autocli' as ShowcaseId, label: 'Auto CLI', Icon: Workflow },
                        { id: 'anime' as ShowcaseId, label: 'Anime Studio', Icon: Film },
                      ].map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setActiveShowcase(item.id)}
                          className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                            activeShowcase === item.id
                              ? 'bg-tc-accent-soft text-tc-text font-medium'
                              : 'text-tc-muted hover:bg-tc-hover/60 hover:text-tc-text'
                          }`}
                        >
                          <item.Icon className={`h-3.5 w-3.5 ${activeShowcase === item.id ? 'text-tc-accent-text' : 'text-tc-subtle'}`} />
                          <span>{item.label}</span>
                        </button>
                      ))}
                      <div className="px-2 pt-3 pb-1 text-[10px] text-tc-subtle">Explore</div>
                      {[
                        { id: 'chat' as ShowcaseId, label: 'Multi-AI Chat', Icon: MessageSquareCode },
                        { id: 'arena' as ShowcaseId, label: 'Compare Arena', Icon: Columns2 },
                      ].map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setActiveShowcase(item.id)}
                          className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                            activeShowcase === item.id
                              ? 'bg-tc-accent-soft text-tc-text font-medium'
                              : 'text-tc-muted hover:bg-tc-hover/60 hover:text-tc-text'
                          }`}
                        >
                          <item.Icon className={`h-3.5 w-3.5 ${activeShowcase === item.id ? 'text-tc-accent-text' : 'text-tc-subtle'}`} />
                          <span>{item.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Active Preview Body */}
                  <div key={activeShowcase} className="tc-stage-swap p-5 sm:p-6">
                    {activeShowcase === 'terminal' && (
                      <div className="grid gap-4 lg:grid-cols-[1.35fr_0.65fr] h-full">
                        <div className="space-y-3">
                          <div className="flex items-center justify-between text-[11px] font-mono text-tc-subtle">
                            <span>Layout: Split · Ask mode</span>
                            <span>checkpoint_04 saved</span>
                          </div>
                          <div className="tc-atelier-plate rounded-xl p-4">
                            <div className="text-[11px] font-mono text-tc-accent-text">Prompt</div>
                            <p className="mt-1.5 text-[13px] leading-relaxed text-tc-text">
                              Validate workspace paths canonically before reading or patching files, and show the unified diff for review.
                            </p>
                          </div>
                          <div className="overflow-hidden rounded-xl border border-tc-border bg-tc-inset">
                            <div className="flex items-center justify-between border-b border-tc-border-subtle px-3.5 py-2 font-mono text-[11px] text-tc-muted">
                              <span>src/lib/workspaceGuard.ts</span>
                              <span className="tabular-nums text-emerald-700 dark:text-emerald-400">+4 −1</span>
                            </div>
                            <pre className="overflow-x-auto p-3.5 font-mono text-[11.5px] leading-[1.65] text-tc-text-2">
                              <span className="block text-red-600 dark:text-red-400/90">- if (target.startsWith(root)) return target;</span>
                              <span className="block text-emerald-700 dark:text-emerald-400">+ const resolved = path.resolve(root, target);</span>
                              <span className="block text-emerald-700 dark:text-emerald-400">+ if (!isInsideRoot(resolved, canonicalRoot)) &#123;</span>
                              <span className="block text-emerald-700 dark:text-emerald-400">+   throw new Error(&apos;Outside approved workspace&apos;);</span>
                              <span className="block text-emerald-700 dark:text-emerald-400">+ &#125;</span>
                            </pre>
                          </div>
                        </div>
                        <div className="flex flex-col gap-3 rounded-xl border border-tc-border bg-tc-panel p-4">
                          <div className="text-[12px] font-semibold text-tc-text">Execution Activity</div>
                          {[
                            { label: 'Read workspace root policy', meta: 'fs.read' },
                            { label: 'Prepared unified patch preview', meta: 'diff' },
                            { label: 'Waiting for edit approval', meta: 'Ask gate' },
                          ].map((row) => (
                            <div key={row.label} className="flex items-start justify-between gap-2 border-t border-tc-border-subtle pt-2.5 text-[11.5px]">
                              <span className="text-tc-text-2">{row.label}</span>
                              <span className="shrink-0 font-mono text-[10px] text-tc-subtle">{row.meta}</span>
                            </div>
                          ))}
                          <div className="mt-auto rounded-lg border border-tc-border-subtle bg-tc-inset px-3 py-2 font-mono text-[10.5px] text-tc-muted">
                            Switch instantly between Focus, Split, and Full IDE presets.
                          </div>
                        </div>
                      </div>
                    )}

                    {activeShowcase === 'projects' && (
                      <div className="space-y-5">
                        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-tc-border-subtle pb-4">
                          <div>
                            <div className="text-[11px] font-mono text-tc-accent-text">Active Coding Workspace</div>
                            <div className="mt-0.5 text-[15px] font-semibold text-tc-text">tricode-demo-app</div>
                            <div className="mt-0.5 text-[12px] text-tc-muted">Virtual filesystem · src/App.tsx · package.json · CLAUDE.md</div>
                          </div>
                          <span className="rounded-lg border border-tc-border-strong bg-tc-surface px-3 py-1.5 text-[12px] font-medium text-tc-text">
                            Open in Terminal
                          </span>
                        </div>
                        <div className="grid gap-3 sm:grid-cols-3">
                          {[
                            { name: 'Software Development', stages: 'Plan → Code → Test → Review → Release', category: 'Engineering' },
                            { name: 'AI & Automation', stages: 'Scope → Prototype → Evaluate → Harden', category: 'Engineering' },
                            { name: 'Anime Production', stages: 'Story → Assets → Storyboard → Blender', category: 'Media' },
                          ].map((pack) => (
                            <div key={pack.name} className="tc-atelier-plate rounded-xl p-4 space-y-2">
                              <div className="text-[11px] text-tc-subtle">{pack.category}</div>
                              <div className="text-[13.5px] font-semibold text-tc-text">{pack.name}</div>
                              <div className="font-mono text-[10.5px] text-tc-accent-text leading-relaxed">{pack.stages}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeShowcase === 'chat' && (
                      <div className="mx-auto max-w-2xl space-y-5">
                        <div className="ml-auto max-w-md rounded-2xl rounded-br-sm border border-tc-border bg-tc-surface px-4 py-3 text-[13px] leading-relaxed text-tc-text">
                          How should we prevent stale async streams from overwriting newer edits across browser tabs?
                        </div>
                        <div className="space-y-3 border-t border-tc-border-subtle pt-4">
                          <div className="flex items-center justify-between text-[11px] font-mono text-tc-subtle">
                            <span className="text-tc-text-2">Assistant · Streaming</span>
                            <span>Fork turn · Send to Terminal</span>
                          </div>
                          <p className="text-[13.5px] leading-[1.7] text-tc-text-2">
                            Attach a monotonic revision counter to every save envelope and reject incoming patches whose base revision trails the current document snapshot. Keep conflict recovery explicit instead of silently overwriting local state.
                          </p>
                          <pre className="overflow-x-auto rounded-xl border border-tc-border bg-tc-inset p-3.5 font-mono text-[11.5px] text-tc-accent-text">
                            {'if (patch.baseRev < doc.rev) return { applied: false, reason: "stale" };'}
                          </pre>
                        </div>
                      </div>
                    )}

                    {activeShowcase === 'autocli' && (
                      <div className="mx-auto max-w-3xl space-y-4">
                        <div className="flex items-center justify-between border-b border-tc-border-subtle pb-3">
                          <div className="text-[13px] font-semibold text-tc-text">Orchestration Cycle Stages</div>
                          <div className="font-mono text-[11px] text-tc-subtle">Human-in-the-loop checkpoints</div>
                        </div>
                        <div className="grid gap-3 sm:grid-cols-4">
                          {[
                            { num: '01', name: 'Brain Plan', note: 'Generates next scoped prompt' },
                            { num: '02', name: 'Approval Gate', note: 'Review or edit before running' },
                            { num: '03', name: 'CLI Execute', note: 'Streams real workspace output' },
                            { num: '04', name: 'Result Review', note: 'Inspect summary & next cycle' },
                          ].map((st, idx) => (
                            <div
                              key={st.num}
                              className={`rounded-xl border p-3.5 space-y-2 ${
                                idx === 1 ? 'border-tc-accent/45 bg-tc-surface' : 'border-tc-border bg-tc-panel'
                              }`}
                            >
                              <div className="font-mono text-[11px] tabular-nums text-tc-accent-text">{st.num}</div>
                              <div className="text-[12.5px] font-semibold text-tc-text">{st.name}</div>
                              <div className="text-[11.5px] text-tc-muted leading-snug">{st.note}</div>
                            </div>
                          ))}
                        </div>
                        <div className="rounded-xl border border-tc-border bg-tc-inset px-4 py-3 font-mono text-[11px] text-tc-muted">
                          Supports resume, pause on error, stalled detection, and full cycle timeline history.
                        </div>
                      </div>
                    )}

                    {activeShowcase === 'arena' && (
                      <div className="space-y-4">
                        <div className="rounded-xl border border-tc-border bg-tc-panel px-4 py-2.5 text-[12.5px] text-tc-text-2">
                          Compare prompt: <span className="font-medium text-tc-text">&ldquo;Design a safe optimistic undo queue for a collaborative editor.&rdquo;</span>
                        </div>
                        <div className="grid gap-3 md:grid-cols-3">
                          {[
                            { provider: 'Gemini', sub: 'BYOK key pool', note: 'Focuses on immutable operation logs and bounded snapshot checkpoints.' },
                            { provider: 'Claude', sub: 'Local CLI / API', note: 'Calls out inverse-operation drift and suggests property-based tests.' },
                            { provider: 'Ollama', sub: 'Local offline', note: 'Proposes a lightweight local ring buffer with zero external dependencies.' },
                          ].map((col, idx) => (
                            <div
                              key={col.provider}
                              className={`rounded-xl border p-4 space-y-2 ${
                                idx === 0 ? 'border-tc-accent/40 bg-tc-surface' : 'border-tc-border bg-tc-panel'
                              }`}
                            >
                              <div className="flex items-baseline justify-between gap-2">
                                <span className="text-[13px] font-semibold text-tc-text">{col.provider}</span>
                                <span className="font-mono text-[10px] text-tc-subtle">{col.sub}</span>
                              </div>
                              <p className="text-[12px] leading-relaxed text-tc-muted">{col.note}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeShowcase === 'anime' && (
                      <div className="grid gap-4 lg:grid-cols-[1.25fr_0.75fr] items-stretch">
                        <div className="relative overflow-hidden rounded-xl border border-tc-border bg-tc-inset min-h-[240px]">
                          <img
                            src={animeFrameImg}
                            alt="Twilight rooftop anime production storyboard background preview"
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
                          <div className="absolute bottom-3 left-4 right-4 flex items-end justify-between text-white">
                            <div>
                              <div className="font-mono text-[10px] text-cyan-200/90">Scene 04 · Establishing Shot</div>
                              <div className="text-[14px] font-semibold">Rooftop Horizon — Dusk Lighting Pass</div>
                            </div>
                            <span className="font-mono text-[10.5px] text-white/80">16:9</span>
                          </div>
                        </div>
                        <div className="flex flex-col justify-between gap-3 rounded-xl border border-tc-border bg-tc-panel p-4">
                          <div className="space-y-2.5">
                            <div className="text-[12.5px] font-semibold text-tc-text">Production Canon</div>
                            {[
                              'Story Bible & episode beats',
                              'Character visual reference sheets',
                              'Continuity checks & shot lists',
                              'Blender & pipeline handoff assets',
                            ].map((item) => (
                              <div key={item} className="flex items-start gap-2 text-[12px] text-tc-muted">
                                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-tc-violet-text" />
                                <span>{item}</span>
                              </div>
                            ))}
                          </div>
                          <div className="border-t border-tc-border-subtle pt-3 text-[11px] font-mono text-tc-subtle">
                            Links directly with Universal Projects
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* C. WORKFLOW STORY */}
        <section id="workflow" className="mx-auto max-w-7xl px-5 py-20 sm:px-8 sm:py-24 scroll-mt-16">
          <div className="max-w-4xl">
            <p className="font-mono text-[11.5px] text-tc-accent-text">Workflow</p>
            <h2 className="font-display mt-2 text-3xl sm:text-4xl font-semibold tracking-tight text-tc-text [text-wrap:balance]">
              Plan → Build → Orchestrate → Compare → Create.
            </h2>
            <p className="mt-3 text-[15px] leading-relaxed text-tc-muted">
              Every step passes context forward without forcing you to copy code between browser tabs, terminals, and notes.
            </p>
          </div>

          <div className="mt-12 grid gap-px overflow-hidden rounded-2xl border border-tc-border bg-tc-border md:grid-cols-5">
            {WORKFLOW_STEPS.map((item) => (
              <div key={item.index} className="flex flex-col justify-between bg-tc-panel p-6 transition-colors hover:bg-tc-surface">
                <div>
                  <div className="flex items-baseline justify-between">
                    <span className="font-mono text-[11px] tabular-nums text-tc-accent-text">{item.index}.</span>
                    <span className="text-[11px] font-medium text-tc-subtle">{item.stage}</span>
                  </div>
                  <h3 className="font-display mt-4 text-[16px] font-semibold leading-snug text-tc-text">
                    {item.title}
                  </h3>
                  <p className="mt-2.5 text-[12.5px] leading-relaxed text-tc-muted">
                    {item.detail}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <div className="mx-auto max-w-7xl px-5 sm:px-8"><div className="tc-atelier-rule" /></div>

        {/* D. PROVIDER ECOSYSTEM */}
        <section id="providers" className="mx-auto max-w-7xl px-5 py-20 sm:px-8 sm:py-24 scroll-mt-16">
          <div className="grid gap-10 lg:grid-cols-[0.85fr_1.15fr] items-start">
            <div className="lg:sticky lg:top-24">
              <p className="font-mono text-[11.5px] text-tc-violet-text">Provider Ecosystem</p>
              <h2 className="font-display mt-2 text-3xl sm:text-4xl font-semibold tracking-tight text-tc-text [text-wrap:balance]">
                Bring your own models, keys, and local runtimes.
              </h2>
              <p className="mt-3 text-[15px] leading-relaxed text-tc-muted">
                TriCode Studio does not lock you to a single vendor. Configure cloud APIs, multi-key rotation, gateways, or offline local models from one settings console.
              </p>
            </div>

            <div className="divide-y divide-tc-border-subtle border-y border-tc-border">
              {PROVIDERS.map((provider) => (
                <div key={provider.name} className="grid gap-2 py-5 sm:grid-cols-[200px_1fr] sm:items-baseline">
                  <div>
                    <div className="font-display text-[16px] font-semibold text-tc-text">{provider.name}</div>
                    <div className="mt-0.5 text-[12px] text-tc-subtle">{provider.role}</div>
                  </div>
                  <p className="text-[13.5px] leading-relaxed text-tc-muted">{provider.detail}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <div className="mx-auto max-w-7xl px-5 sm:px-8"><div className="tc-atelier-rule" /></div>

        {/* E. CAPABILITY SHOWCASE */}
        <section id="capabilities" className="mx-auto max-w-7xl px-5 py-20 sm:px-8 sm:py-24 scroll-mt-16">
          <div className="max-w-2xl">
            <p className="font-mono text-[11.5px] text-tc-accent-text">Capabilities</p>
            <h2 className="font-display mt-2 text-3xl sm:text-4xl font-semibold tracking-tight text-tc-text [text-wrap:balance]">
              Built as an instrument for serious daily work.
            </h2>
          </div>

          <div className="mt-12 grid gap-4 md:grid-cols-12">
            <div className="tc-atelier-plate tc-card-lift rounded-2xl p-7 md:col-span-7">
              <FileCode2 className="h-5 w-5 text-tc-accent-text" />
              <h3 className="font-display mt-5 text-xl font-semibold text-tc-text">
                Terminal, Editor &amp; Live Inspector
              </h3>
              <p className="mt-2 max-w-xl text-[14px] leading-relaxed text-tc-muted">
                Choose between Focus, Split, and Full IDE layouts. Inspect files in a collapsible tree, review unified inline diffs before edits land, manage session plans and checkpoints, and connect real local directories through the optional Companion Bridge.
              </p>
              <div className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-[12px] font-mono text-tc-subtle">
                <span>Focus / Split / Full IDE</span>
                <span>Plan · Ask · Auto-Edit</span>
                <span>Checkpoints</span>
              </div>
            </div>

            <div className="tc-atelier-plate tc-card-lift rounded-2xl p-7 md:col-span-5">
              <Layers className="h-5 w-5 text-tc-violet-text" />
              <h3 className="font-display mt-5 text-xl font-semibold text-tc-text">
                Projects &amp; Domain Packs
              </h3>
              <p className="mt-2 text-[14px] leading-relaxed text-tc-muted">
                Organize tasks, docs, decisions, assets, and deliverables across 14 built-in packs—plus custom JSON domain packs you can create, export, or import.
              </p>
            </div>

            <div className="tc-atelier-plate tc-card-lift rounded-2xl p-7 md:col-span-4">
              <PlugZap className="h-5 w-5 text-tc-accent-text" />
              <h3 className="font-display mt-5 text-lg font-semibold text-tc-text">
                Generic MCP &amp; Plugins
              </h3>
              <p className="mt-2 text-[13.5px] leading-relaxed text-tc-muted">
                Attach HTTP or bridge-backed stdio MCP servers, inspect declared tools, and manage extension trust states explicitly.
              </p>
            </div>

            <div className="tc-atelier-plate tc-card-lift rounded-2xl p-7 md:col-span-4">
              <Bot className="h-5 w-5 text-tc-violet-text" />
              <h3 className="font-display mt-5 text-lg font-semibold text-tc-text">
                Skills &amp; Custom Agents
              </h3>
              <p className="mt-2 text-[13.5px] leading-relaxed text-tc-muted">
                Activate reusable engineering skills, route specialized agents across project contexts, and keep project memory inspectable.
              </p>
            </div>

            <div className="tc-atelier-plate tc-card-lift rounded-2xl p-7 md:col-span-4">
              <BookMarked className="h-5 w-5 text-tc-accent-text" />
              <h3 className="font-display mt-5 text-lg font-semibold text-tc-text">
                Prompt Studio
              </h3>
              <p className="mt-2 text-[13.5px] leading-relaxed text-tc-muted">
                Searchable template library with categories, favorites, variable extraction, live preview, and one-click launch into Chat or Terminal.
              </p>
            </div>

            <div className="tc-atelier-plate tc-card-lift rounded-2xl p-7 md:col-span-6">
              <GitBranch className="h-5 w-5 text-tc-accent-text" />
              <h3 className="font-display mt-5 text-lg font-semibold text-tc-text">
                Forkable Multi-AI Chat &amp; Diagnostics
              </h3>
              <p className="mt-2 text-[13.5px] leading-relaxed text-tc-muted">
                Stream markdown responses with syntax blocks, fork threads from earlier messages, send snippets to Terminal, and inspect structured error cards with preserved technical details.
              </p>
            </div>

            <div className="tc-atelier-plate tc-card-lift rounded-2xl p-7 md:col-span-6">
              <Cpu className="h-5 w-5 text-tc-violet-text" />
              <h3 className="font-display mt-5 text-lg font-semibold text-tc-text">
                Anime &amp; Media Production Tools
              </h3>
              <p className="mt-2 text-[13.5px] leading-relaxed text-tc-muted">
                Structured Story Bible, character visual canon, continuity tracking, storyboard frames, and Blender/FFmpeg workflow handoff connected to your projects.
              </p>
            </div>
          </div>
        </section>

        <div className="mx-auto max-w-7xl px-5 sm:px-8"><div className="tc-atelier-rule" /></div>

        {/* F. PRIVACY & CONTROL (Verified behavior only) */}
        <section id="privacy" className="mx-auto max-w-7xl px-5 py-20 sm:px-8 sm:py-24 scroll-mt-16">
          <div className="grid gap-12 lg:grid-cols-[0.9fr_1.1fr] items-start">
            <div>
              <p className="font-mono text-[11.5px] text-tc-accent-text">Privacy &amp; Control</p>
              <h2 className="font-display mt-2 text-3xl sm:text-4xl font-semibold tracking-tight text-tc-text [text-wrap:balance]">
                Honest separation between your data and your models.
              </h2>
              <p className="mt-3 text-[15px] leading-relaxed text-tc-muted">
                We only document behavior built directly into the application—no vague compliance badges or invented guarantees.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              {[
                {
                  Icon: KeyRound,
                  title: 'Separate account & key access',
                  body: 'Google Sign-In is used for syncing your workspaces, chats, comparisons, prompts, and projects. API keys remain separately configured by you.',
                },
                {
                  Icon: Lock,
                  title: 'Masked credential display',
                  body: 'Configured keys are stored separately from workspace files and masked in settings views rather than printed in plain text.',
                },
                {
                  Icon: ShieldCheck,
                  title: 'Explicit tool permissions',
                  body: 'Terminal sessions honor Plan, Ask, and Auto-Edit permission modes alongside allow/ask/deny rules before mutating files or running shell commands.',
                },
                {
                  Icon: Terminal,
                  title: 'Local mode without sign-in',
                  body: 'Continue locally with the built-in virtual workspace stored in your browser, or connect an approved folder via the local Companion Bridge.',
                },
              ].map(({ Icon, title, body }) => (
                <div key={title} className="tc-atelier-plate rounded-2xl p-6">
                  <Icon className="h-4.5 w-4.5 text-tc-accent-text" />
                  <h3 className="mt-3.5 text-[14.5px] font-semibold text-tc-text">{title}</h3>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-tc-muted">{body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* G. FINAL CONVERSION & PROFESSIONAL FOOTER */}
        <section className="mx-auto max-w-7xl px-5 pb-20 sm:px-8">
          <div className="tc-hero-ambient flex flex-col items-start justify-between gap-8 rounded-3xl border border-tc-border-strong p-8 sm:p-12 lg:flex-row lg:items-center tc-shadow-md">
            <div className="max-w-xl">
              <h2 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-tc-text [text-wrap:balance]">
                Enter the studio when you are ready to build.
              </h2>
              <p className="mt-2.5 text-[14.5px] leading-relaxed text-tc-muted">
                Sign in with Google to sync your work across sessions, or open immediately with the local virtual workspace.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row w-full sm:w-auto shrink-0 gap-3">
              <button
                type="button"
                onClick={handleSignIn}
                disabled={signingIn}
                className="tc-accent-gradient flex items-center justify-center gap-2 rounded-xl px-6 py-3 text-[13.5px] font-semibold text-white transition-all hover:brightness-110 disabled:opacity-60 whitespace-nowrap"
              >
                {signingIn && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{signingIn ? 'Opening…' : 'Sign in with Google'}</span>
              </button>
              <button
                type="button"
                onClick={onContinueLocal}
                className="flex items-center justify-center gap-2 rounded-xl border border-tc-border-strong bg-tc-surface px-6 py-3 text-[13.5px] font-medium text-tc-text transition-colors hover:bg-tc-elevated whitespace-nowrap"
              >
                <span>Continue Locally</span>
                <ArrowUpRight className="h-4 w-4 text-tc-muted" />
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-tc-border-subtle bg-tc-chrome/60">
        <div className="mx-auto grid max-w-7xl gap-8 px-5 py-12 sm:px-8 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
          <div>
            <div className="flex items-center gap-2.5">
              <BrandMark size={22} />
              <span className="font-display text-[14.5px] font-semibold text-tc-text">TriCode Studio</span>
            </div>
            <p className="mt-3 max-w-xs text-[12.5px] leading-relaxed text-tc-muted">
              Obsidian Atelier multi-provider AI development workbench for coding, orchestration, comparison, and creative production.
            </p>
          </div>

          <div className="space-y-2 text-[12.5px]">
            <div className="font-medium text-tc-text">Explore</div>
            <button type="button" onClick={() => scrollTo('showcase')} className="block text-tc-muted hover:text-tc-text">Showcase</button>
            <button type="button" onClick={() => scrollTo('workflow')} className="block text-tc-muted hover:text-tc-text">Workflow</button>
            <button type="button" onClick={() => scrollTo('capabilities')} className="block text-tc-muted hover:text-tc-text">Capabilities</button>
          </div>

          <div className="space-y-2 text-[12.5px]">
            <div className="font-medium text-tc-text">Architecture</div>
            <button type="button" onClick={() => scrollTo('providers')} className="block text-tc-muted hover:text-tc-text">Providers</button>
            <button type="button" onClick={() => scrollTo('privacy')} className="block text-tc-muted hover:text-tc-text">Privacy &amp; Control</button>
          </div>

          <div className="space-y-2 text-[12.5px]">
            <div className="font-medium text-tc-text">Access</div>
            <button type="button" onClick={handleSignIn} disabled={signingIn} className="block text-tc-muted hover:text-tc-text">Sign in with Google</button>
            <button type="button" onClick={onContinueLocal} className="block text-tc-muted hover:text-tc-text">Continue Locally</button>
          </div>
        </div>
        <div className="border-t border-tc-border-subtle px-5 py-4 text-center text-[12px] text-tc-subtle">
          TriCode Studio · Multi-Provider AI Workbench
        </div>
      </footer>

      {loginOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="private-login-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !signingIn) setLoginOpen(false);
          }}
        >
          <div className="w-full max-w-md rounded-2xl border border-tc-border-strong bg-tc-panel p-6 tc-shadow-lg">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <BrandMark size={24} />
                <div>
                  <h2 id="private-login-title" className="font-display text-base font-semibold text-tc-text">
                    {loginMode === 'password' ? 'Private Workspace Sign In' : 'Reset Account Password'}
                  </h2>
                  <p className="text-[11.5px] text-tc-muted">
                    {loginMode === 'password'
                      ? 'Public sign-up is disabled. Authorized accounts only.'
                      : 'Firebase sends a secure single-use reset link to your email.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLoginOpen(false)}
                disabled={signingIn}
                className="rounded-lg border border-tc-border px-2 py-1 text-xs text-tc-muted hover:text-tc-text"
              >
                Close
              </button>
            </div>

            {loginMode === 'password' ? (
              <form onSubmit={handlePasswordSubmit} className="mt-5 space-y-3.5">
                <div className="space-y-1">
                  <label htmlFor="tc-login-identifier" className="block text-[11.5px] font-medium text-tc-text-2">
                    Email address (or {LORD_USERNAME})
                  </label>
                  <input
                    id="tc-login-identifier"
                    type="text"
                    autoComplete="username"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder={`${LORD_USERNAME} or assigned user@example.com`}
                    className="w-full rounded-lg border border-tc-border bg-tc-surface px-3 py-2 text-[13px] text-tc-text placeholder:text-tc-subtle focus:border-tc-accent focus:outline-none"
                    required
                  />
                  <p className="text-[10.5px] leading-snug text-tc-subtle">
                    Managed <span className="font-mono">USER</span> accounts sign in with their assigned email address (no public username lookup, preserving email-enumeration privacy).
                  </p>
                </div>
                <div className="space-y-1">
                  <label htmlFor="tc-login-password" className="block text-[11.5px] font-medium text-tc-text-2">
                    Password
                  </label>
                  <input
                    id="tc-login-password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="12+ character password"
                    className="w-full rounded-lg border border-tc-border bg-tc-surface px-3 py-2 text-[13px] text-tc-text placeholder:text-tc-subtle focus:border-tc-accent focus:outline-none"
                    required
                  />
                </div>

                {(localError || authError) && (
                  <div className="rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-[12px] text-red-700 dark:text-red-300">
                    {localError || authError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={signingIn}
                  className="tc-accent-gradient flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[13px] font-semibold text-white transition-all hover:brightness-110 disabled:opacity-60"
                >
                  {signingIn && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>{signingIn ? 'Signing in…' : 'Sign in with Password'}</span>
                </button>

                <div className="flex items-center justify-between pt-1 text-[11.5px]">
                  <button
                    type="button"
                    onClick={() => {
                      setLocalError(null);
                      setResetNotice(null);
                      setLoginMode('reset');
                    }}
                    className="text-tc-accent-text hover:underline"
                  >
                    Forgot password?
                  </button>
                  <span className="text-tc-subtle">Email enumeration protected</span>
                </div>

                <div className="relative py-2">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-tc-border-subtle" />
                  </div>
                  <div className="relative flex justify-center">
                    <span className="bg-tc-panel px-2.5 text-[10.5px] text-tc-subtle">
                      Google Sign-In remains available during linking verification
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleSignIn}
                  disabled={signingIn}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-tc-border-strong bg-tc-surface px-4 py-2.5 text-[12.5px] font-medium text-tc-text transition-colors hover:bg-tc-elevated disabled:opacity-60"
                >
                  <ShieldCheck className="h-4 w-4 text-tc-accent-text" />
                  <span>Sign in with Google</span>
                </button>
              </form>
            ) : (
              <form onSubmit={handleResetSubmit} className="mt-5 space-y-3.5">
                <div className="space-y-1">
                  <label htmlFor="tc-reset-identifier" className="block text-[11.5px] font-medium text-tc-text-2">
                    Email address (or {LORD_USERNAME})
                  </label>
                  <input
                    id="tc-reset-identifier"
                    type="text"
                    autoComplete="username"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder={`${LORD_USERNAME} or assigned user@example.com`}
                    className="w-full rounded-lg border border-tc-border bg-tc-surface px-3 py-2 text-[13px] text-tc-text placeholder:text-tc-subtle focus:border-tc-accent focus:outline-none"
                    required
                  />
                  <p className="text-[10.5px] leading-snug text-tc-subtle">
                    Enter your assigned account email (or <span className="font-mono">{LORD_USERNAME}</span> for the administrator account).
                  </p>
                </div>

                {localError && (
                  <div className="rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-[12px] text-red-700 dark:text-red-300">
                    {localError}
                  </div>
                )}

                {resetNotice && (
                  <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-700 dark:text-emerald-300">
                    {resetNotice}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={signingIn}
                  className="tc-accent-gradient flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[13px] font-semibold text-white transition-all hover:brightness-110 disabled:opacity-60"
                >
                  {signingIn && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>Send Reset Link</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setLocalError(null);
                    setResetNotice(null);
                    setLoginMode('password');
                  }}
                  className="w-full rounded-lg border border-tc-border px-3 py-2 text-[12px] text-tc-muted hover:text-tc-text"
                >
                  Back to Sign In
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
