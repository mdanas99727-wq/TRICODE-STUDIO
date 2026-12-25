import React, { useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  Check,
  Columns2,
  Film,
  FolderKanban,
  Loader2,
  MessageSquareCode,
  PlugZap,
  ShieldCheck,
  Terminal,
  Workflow,
} from 'lucide-react';
import { BrandMark } from './ui/BrandMark';
import { ThemeToggle } from './ui/ThemeToggle';
import { useTheme } from '../lib/theme';

interface AuthGateProps {
  onGoogleSignIn: () => Promise<void>;
  onContinueLocal: () => void;
  geminiReady: boolean;
  authError?: string | null;
}

type ShowcaseTab = 'terminal' | 'chat' | 'arena' | 'autocli';

const SHOWCASE_TABS: Array<{ id: ShowcaseTab; label: string; Icon: React.ElementType }> = [
  { id: 'terminal', label: 'Agentic Terminal', Icon: Terminal },
  { id: 'chat', label: 'Multi-AI Chat', Icon: MessageSquareCode },
  { id: 'arena', label: 'Compare Arena', Icon: Columns2 },
  { id: 'autocli', label: 'Automatic CLI', Icon: Workflow },
];

export const AuthGate: React.FC<AuthGateProps> = ({
  onGoogleSignIn,
  onContinueLocal,
  geminiReady,
  authError,
}) => {
  const [signingIn, setSigningIn] = useState(false);
  const [activeShowcase, setActiveShowcase] = useState<ShowcaseTab>('terminal');
  const { theme, toggleTheme } = useTheme();

  const handleSignIn = async () => {
    setSigningIn(true);
    try {
      await onGoogleSignIn();
    } finally {
      setSigningIn(false);
    }
  };

  const scrollTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="tc-studio-hero flex min-h-screen flex-col text-tc-text">
      {/* Clean 3-Zone Top Bar */}
      <header className="tc-obsidian-glass sticky top-0 z-30 border-b border-tc-border-subtle">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-8 px-5 sm:px-6">
          <div className="flex shrink-0 items-center gap-2.5">
            <BrandMark size={24} />
            <span className="text-[14px] font-bold tracking-tight text-tc-text whitespace-nowrap">
              TriCode Studio
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-7 text-[13px] font-medium text-tc-muted" aria-label="Welcome navigation">
            <button
              type="button"
              onClick={() => scrollTo('showcase')}
              className="whitespace-nowrap transition-colors hover:text-tc-text"
            >
              Workspaces
            </button>
            <button
              type="button"
              onClick={() => scrollTo('capabilities')}
              className="whitespace-nowrap transition-colors hover:text-tc-text"
            >
              Capabilities
            </button>
            <button
              type="button"
              onClick={() => scrollTo('access')}
              className="whitespace-nowrap transition-colors hover:text-tc-text"
            >
              Access
            </button>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <ThemeToggle theme={theme} onToggle={toggleTheme} />
            <button
              type="button"
              onClick={handleSignIn}
              disabled={signingIn}
              className="tc-accent-gradient rounded-lg px-3.5 py-1.5 text-[12px] font-semibold text-white transition-all hover:brightness-110 disabled:opacity-60 whitespace-nowrap"
            >
              {signingIn ? 'Opening…' : 'Sign in'}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Centered Cinematic Hero */}
        <section className="mx-auto max-w-5xl px-5 pt-14 pb-10 sm:px-6 sm:pt-20 sm:pb-12 text-center">
          <p className="tc-animate-in text-[12px] font-medium tracking-wide text-tc-accent-text">
            Multi-AI Development Studio
          </p>
          <h1 className="tc-animate-in mx-auto mt-4 max-w-3xl text-4xl font-bold tracking-[-0.03em] text-tc-text sm:text-5xl lg:text-[58px] leading-[1.06] [text-wrap:balance]">
            One obsidian studio for <span className="tc-accent-text-gradient">every model</span> you build with.
          </h1>
          <p className="tc-animate-in mx-auto mt-5 max-w-2xl text-[15px] sm:text-[16px] leading-relaxed text-tc-muted [text-wrap:balance]">
            Move seamlessly between Gemini, Claude, OpenAI, FreeLLMAPI, and local Ollama inside a single workspace with inline diffs, permission gates, checkpoints, and optional local bridge access.
          </p>

          <div className="tc-animate-in mt-8 flex flex-col sm:flex-row items-center justify-center gap-3">
            <button
              type="button"
              onClick={handleSignIn}
              disabled={signingIn}
              className="tc-accent-gradient flex w-full sm:w-auto items-center justify-center gap-2.5 rounded-xl px-5 py-2.5 text-[13px] font-semibold text-white transition-all hover:brightness-110 active:scale-[0.99] disabled:opacity-60 tc-shadow-md whitespace-nowrap"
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
              className="flex w-full sm:w-auto items-center justify-center gap-2 rounded-xl border border-tc-border-strong bg-tc-surface px-5 py-2.5 text-[13px] font-medium text-tc-text transition-colors hover:bg-tc-elevated whitespace-nowrap"
            >
              <span>Continue Locally</span>
              <ArrowRight className="h-3.5 w-3.5 text-tc-muted" />
            </button>
          </div>

          <p className="mt-4 text-[12px] text-tc-subtle">
            <span>Google Sign-In syncs workspaces &amp; chats</span>
            <span aria-hidden="true" className="mx-2">·</span>
            <span>
              Gemini access:{' '}
              <span className={geminiReady ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-amber-700 dark:text-amber-300 font-medium'}>
                {geminiReady ? 'Own key ready' : 'Free Tier BYOK required'}
              </span>
            </span>
          </p>

          {authError && (
            <div className="mx-auto mt-4 max-w-lg rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
              {authError}
            </div>
          )}
        </section>

        {/* Interactive Product Showcase Stage */}
        <section id="showcase" className="mx-auto max-w-6xl px-5 pb-20 sm:px-6">
          <div className="mb-4 flex flex-wrap items-center justify-center gap-1 rounded-xl border border-tc-border bg-tc-panel p-1 w-fit mx-auto">
            {SHOWCASE_TABS.map(({ id, label, Icon }) => {
              const active = activeShowcase === id;
              return (
                <button
                  key={id}
                  type="button"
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

          <div className="tc-showcase-frame overflow-hidden rounded-2xl">
            {/* Simulated Studio Window Chrome */}
            <div className="flex h-10 items-center justify-between border-b border-tc-border bg-tc-chrome px-4 text-[11px]">
              <div className="flex items-center gap-2 text-tc-muted">
                <BrandMark size={16} />
                <span className="font-medium text-tc-text">TriCode Studio</span>
                <span aria-hidden="true" className="text-tc-subtle">/</span>
                <span className="font-mono text-tc-muted">
                  {activeShowcase === 'terminal'
                    ? 'Terminal'
                    : activeShowcase === 'chat'
                    ? 'Chat'
                    : activeShowcase === 'arena'
                    ? 'Arena'
                    : 'Auto CLI'}
                </span>
              </div>
              <div className="hidden sm:flex items-center gap-2 font-mono text-[10px] text-tc-subtle">
                <span>Press</span>
                <kbd className="tc-keycap">⌘K</kbd>
                <span>to jump anywhere</span>
              </div>
            </div>

            {/* Real App-Structure Preview Layout */}
            <div className="grid min-h-[340px] md:grid-cols-[190px_1fr] bg-tc-canvas">
              {/* Left Vertical Rail Mirror */}
              <div className="hidden md:flex flex-col border-r border-tc-border bg-tc-chrome p-3 space-y-4">
                <div className="rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1.5 font-mono text-[10.5px] text-tc-text-2">
                  tricode-workspace
                </div>
                <div className="space-y-0.5 text-[11.5px]">
                  <div className="px-2 pb-1 text-[10px] text-tc-subtle">Studio</div>
                  {[
                    { label: 'Projects', active: false, Icon: FolderKanban },
                    { label: 'Terminal', active: activeShowcase === 'terminal', Icon: Terminal },
                    { label: 'Auto CLI', active: activeShowcase === 'autocli', Icon: Workflow },
                    { label: 'Anime', active: false, Icon: Film },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className={`flex items-center gap-2 rounded-md px-2 py-1 ${
                        item.active ? 'bg-tc-accent-soft text-tc-text font-medium' : 'text-tc-muted'
                      }`}
                    >
                      <item.Icon className={`h-3.5 w-3.5 ${item.active ? 'text-tc-accent-text' : 'text-tc-subtle'}`} />
                      <span>{item.label}</span>
                    </div>
                  ))}
                  <div className="px-2 pt-3 pb-1 text-[10px] text-tc-subtle">Explore</div>
                  {[
                    { label: 'Chat', active: activeShowcase === 'chat', Icon: MessageSquareCode },
                    { label: 'Arena', active: activeShowcase === 'arena', Icon: Columns2 },
                    { label: 'Prompts', active: false, Icon: BookMarked },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className={`flex items-center gap-2 rounded-md px-2 py-1 ${
                        item.active ? 'bg-tc-accent-soft text-tc-text font-medium' : 'text-tc-muted'
                      }`}
                    >
                      <item.Icon className={`h-3.5 w-3.5 ${item.active ? 'text-tc-accent-text' : 'text-tc-subtle'}`} />
                      <span>{item.label}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Dynamic Preview Canvas */}
              <div className="tc-animate-in p-5 sm:p-6 text-left" key={activeShowcase}>
                {activeShowcase === 'terminal' && (
                  <div className="grid gap-4 lg:grid-cols-[1.25fr_0.75fr]">
                    <div className="space-y-3">
                      <div className="rounded-xl border border-tc-border bg-tc-surface p-3.5">
                        <div className="flex items-center justify-between text-[11px] text-tc-subtle">
                          <span className="font-mono text-tc-accent-text">Prompt</span>
                          <span className="font-mono">Ask mode · checkpoint saved</span>
                        </div>
                        <p className="mt-1.5 font-mono text-[12px] text-tc-text">
                          Refactor auth middleware to validate workspace paths against approved roots before streaming.
                        </p>
                      </div>
                      <div className="overflow-hidden rounded-xl border border-tc-border bg-tc-panel">
                        <div className="flex items-center justify-between border-b border-tc-border-subtle px-3.5 py-2 font-mono text-[10.5px] text-tc-muted">
                          <span>src/lib/workspaceGuard.ts</span>
                          <span className="text-emerald-700 dark:text-emerald-400">+12 -3</span>
                        </div>
                        <pre className="overflow-x-auto p-3.5 font-mono text-[11px] leading-relaxed text-tc-text-2">
                          <span className="block text-red-600 dark:text-red-400/85">- if (targetPath.startsWith(root)) return targetPath;</span>
                          <span className="block text-emerald-700 dark:text-emerald-400">+ const resolved = path.resolve(root, targetPath);</span>
                          <span className="block text-emerald-700 dark:text-emerald-400">+ if (!isWithinRoot(resolved, canonicalRoot)) throw new Error('Denied');</span>
                          <span className="block text-emerald-700 dark:text-emerald-400">+ return resolved;</span>
                        </pre>
                      </div>
                    </div>
                    <div className="space-y-2.5 rounded-xl border border-tc-border bg-tc-panel p-4">
                      <div className="text-[12px] font-semibold text-tc-text">Execution Steps</div>
                      {[
                        'Read workspace boundary policy',
                        'Patch canonical path validation',
                        'Preview unified diff for approval',
                      ].map((step) => (
                        <div key={step} className="flex items-start gap-2 text-[11.5px] text-tc-muted">
                          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-tc-accent-text" />
                          <span>{step}</span>
                        </div>
                      ))}
                      <div className="mt-4 pt-3 border-t border-tc-border-subtle text-[11px] text-tc-subtle font-mono">
                        Tool calls require permission in Ask mode
                      </div>
                    </div>
                  </div>
                )}

                {activeShowcase === 'chat' && (
                  <div className="mx-auto max-w-2xl space-y-4">
                    <div className="ml-auto max-w-md rounded-2xl rounded-br-sm border border-tc-border bg-tc-surface px-4 py-2.5 text-[12.5px] text-tc-text">
                      Compare optimistic updates vs rollback closures for a multi-tab editor.
                    </div>
                    <div className="space-y-2.5 border-t border-tc-border-subtle pt-4">
                      <div className="flex items-center justify-between text-[11px] font-mono text-tc-subtle">
                        <span className="text-tc-text-2">gemini:gemini-helium</span>
                        <span>Forkable turn · SSE streaming</span>
                      </div>
                      <p className="text-[13px] leading-relaxed text-tc-text-2">
                        Prefer immutable snapshot patches with a per-request revision token so an older response never overwrites newer edits made in another tab.
                      </p>
                      <div className="overflow-hidden rounded-xl border border-tc-border bg-tc-panel">
                        <div className="flex items-center justify-between border-b border-tc-border-subtle px-3 py-1.5 font-mono text-[10px] text-tc-muted">
                          <span>typescript</span>
                          <span className="text-tc-accent-text">Send to Terminal</span>
                        </div>
                        <pre className="p-3 font-mono text-[11px] text-tc-text-2">
                          {'if (incoming.rev < current.rev) return current;'}
                        </pre>
                      </div>
                    </div>
                  </div>
                )}

                {activeShowcase === 'arena' && (
                  <div className="grid gap-3 md:grid-cols-3">
                    {[
                      { name: 'Gemini', model: 'gemini-helium', note: 'Clear trade-off breakdown with concise rollback snippet.' },
                      { name: 'Claude Code', model: 'Local CLI', note: 'Highlights stale closure hazards and adds unit-test sketch.' },
                      { name: 'FreeLLMAPI', model: 'auto router', note: 'Fast local gateway draft ready for synthesis comparison.' },
                    ].map((col, idx) => (
                      <div
                        key={col.name}
                        className={`rounded-xl border p-3.5 space-y-2 ${
                          idx === 0 ? 'border-tc-accent/45 bg-tc-surface' : 'border-tc-border bg-tc-panel'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-semibold text-tc-text">{col.name}</span>
                          <span className="font-mono text-[10px] text-tc-subtle">{col.model}</span>
                        </div>
                        <p className="text-[12px] leading-relaxed text-tc-muted">{col.note}</p>
                      </div>
                    ))}
                    <div className="md:col-span-3 flex items-center justify-between rounded-xl border border-tc-border bg-tc-surface px-4 py-2.5 text-[11.5px] text-tc-muted">
                      <span>Side-by-side diff highlighting and optional synthesis judge</span>
                      <span className="font-mono text-tc-violet-text">Multi-model Arena</span>
                    </div>
                  </div>
                )}

                {activeShowcase === 'autocli' && (
                  <div className="space-y-3 max-w-2xl mx-auto">
                    {[
                      { step: '01', title: 'Brain plans next task', detail: 'Reads workspace context and drafts structured instructions.' },
                      { step: '02', title: 'Approval gate pauses for review', detail: 'Inspect proposed edits and approve or steer the cycle.' },
                      { step: '03', title: 'Executor applies changes & verifies', detail: 'Streams terminal output with checkpoints and rollback.' },
                    ].map((row) => (
                      <div key={row.step} className="flex items-start gap-3.5 rounded-xl border border-tc-border bg-tc-surface p-3.5">
                        <span className="font-mono text-[11px] font-semibold text-tc-accent-text tabular-nums">{row.step}</span>
                        <div>
                          <div className="text-[12.5px] font-semibold text-tc-text">{row.title}</div>
                          <div className="mt-0.5 text-[12px] text-tc-muted">{row.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities Bento Band */}
        <section id="capabilities" className="mx-auto max-w-6xl border-t border-tc-border-subtle px-5 py-16 sm:px-6">
          <div className="max-w-xl">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-tc-text [text-wrap:balance]">
              Built for real engineering workflows, not prompt demos.
            </h2>
            <p className="mt-2.5 text-[14px] leading-relaxed text-tc-muted">
              Every workspace shares your connected providers, command palette, memories, and project context.
            </p>
          </div>

          <div className="mt-10 grid gap-4 md:grid-cols-3">
            <div className="tc-card-lift rounded-2xl border border-tc-border bg-tc-panel p-6 md:col-span-2">
              <Terminal className="h-5 w-5 text-tc-accent-text" />
              <h3 className="mt-4 text-[16px] font-semibold text-tc-text">Adaptive Terminal &amp; Live Inspector</h3>
              <p className="mt-1.5 max-w-lg text-[13px] leading-relaxed text-tc-muted">
                Run multi-turn coding loops with resizable file explorer, inline unified diffs, Plan / Ask / Auto-Edit modes, checkpoints, and optional local companion bridge execution.
              </p>
            </div>
            <div className="tc-card-lift rounded-2xl border border-tc-border bg-tc-panel p-6">
              <FolderKanban className="h-5 w-5 text-tc-violet-text" />
              <h3 className="mt-4 text-[16px] font-semibold text-tc-text">Universal Projects</h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-tc-muted">
                Organize software, web apps, AI automation, design, and anime production using shared tasks, assets, docs, and domain packs.
              </p>
            </div>
            <div className="tc-card-lift rounded-2xl border border-tc-border bg-tc-panel p-6">
              <PlugZap className="h-5 w-5 text-tc-accent-text" />
              <h3 className="mt-4 text-[16px] font-semibold text-tc-text">MCP, Skills &amp; Plugins</h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-tc-muted">
                Extend workspaces with generic MCP servers, reusable skills, custom agents, and curated prompt templates.
              </p>
            </div>
            <div className="tc-card-lift rounded-2xl border border-tc-border bg-tc-panel p-6 md:col-span-2">
              <Columns2 className="h-5 w-5 text-tc-violet-text" />
              <h3 className="mt-4 text-[16px] font-semibold text-tc-text">Chat, Arena &amp; Anime Production</h3>
              <p className="mt-1.5 max-w-lg text-[13px] leading-relaxed text-tc-muted">
                Stream conversations with forkable turns, compare Gemini, Claude, OpenAI, FreeLLMAPI, and Ollama side by side, or manage storyboards inside Anime Studio.
              </p>
            </div>
          </div>
        </section>

        {/* Honest Access & Local-First Section */}
        <section id="access" className="mx-auto max-w-6xl border-t border-tc-border-subtle px-5 py-16 sm:px-6">
          <div className="grid gap-6 rounded-2xl border border-tc-border bg-tc-panel p-7 sm:p-9 lg:grid-cols-[1.2fr_0.8fr] items-center">
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-[12px] font-medium text-tc-accent-text">
                <ShieldCheck className="h-4 w-4" />
                <span>Clear separation of account &amp; model access</span>
              </div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-tc-text">
                Your workspaces, your keys, your choice of local or cloud.
              </h2>
              <p className="text-[13.5px] leading-relaxed text-tc-muted">
                Google Sign-In only stores your own projects, chat threads, comparison runs, and prompt library. Model access stays completely separate—connect your own Free Tier Gemini key, FreeLLMAPI gateway, Ollama instance, OpenAI API key, or local Claude CLI.
              </p>
            </div>
            <div className="flex flex-col gap-3">
              <button
                type="button"
                onClick={handleSignIn}
                disabled={signingIn}
                className="tc-accent-gradient flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[13px] font-semibold text-white transition-all hover:brightness-110 disabled:opacity-60"
              >
                {signingIn && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{signingIn ? 'Opening Google Sign-In…' : 'Sign in with Google'}</span>
              </button>
              <button
                type="button"
                onClick={onContinueLocal}
                className="flex w-full items-center justify-center rounded-xl border border-tc-border-strong bg-tc-surface px-4 py-2.5 text-[12.5px] font-medium text-tc-text transition-colors hover:bg-tc-elevated"
              >
                Continue Locally Without Signing In
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-tc-border-subtle px-5 py-6 text-center text-[12px] text-tc-subtle">
        TriCode Studio · Multi-AI Development Workbench
      </footer>
    </div>
  );
};
