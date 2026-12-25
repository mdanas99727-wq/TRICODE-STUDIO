import React, { useEffect, useMemo, useState } from 'react';
import {
  Columns2,
  ExternalLink,
  Loader2,
  MessageSquareCode,
  Plus,
  Search,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  AiRouterConfig,
  BridgeConfig,
  GeminiKeyPoolConfig,
  PromptTemplate,
  ProviderConfig,
  ProviderId,
  ProviderStatus,
} from '../shared/types';
import { DEFAULT_BRIDGE_CONFIG, DEFAULT_PROVIDERS } from '../lib/defaults';
import { streamLLM } from '../lib/llmClient';
import { extractTemplateVariables, interpolateTemplate } from '../lib/terminalTools';
import {
  getFreeProviderBadge,
  launchFreeWebPrompt,
  pickDefaultFreeProvider,
} from '../lib/webLauncher';
import { getRouterStatusSummary } from '../lib/aiRouter';
import { getGlobalAiRouter, subscribeAiRouter } from '../lib/aiRouterStore';
import { getGlobalGeminiPool, subscribeGeminiPool } from '../lib/geminiPoolStore';
import { ModelSwitcher } from './ModelSwitcher';
import { GeminiByokBanner } from './GeminiByokBanner';

const FREE_GEN_PROVIDERS: ProviderId[] = ['router', 'gemini', 'freellmapi', 'ollama'];

interface PromptLibraryProps {
  prompts: PromptTemplate[];
  onUpdatePrompts: (next: PromptTemplate[]) => void;
  onRunInArena: (text: string) => void;
  onRunInChat: (text: string) => void;
  onRunInTerminal: (text: string) => void;
  providers?: ProviderConfig[];
  statuses?: Record<string, ProviderStatus>;
  bridge?: BridgeConfig;
  onSyncProvider?: (providerId: ProviderId) => Promise<void> | void;
  syncingProviderId?: ProviderId | null;
  onOpenSettings?: (providerId?: ProviderId) => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

export const PromptLibrary: React.FC<PromptLibraryProps> = ({
  prompts,
  onUpdatePrompts,
  onRunInArena,
  onRunInChat,
  onRunInTerminal,
  providers = DEFAULT_PROVIDERS,
  statuses = {},
  bridge = DEFAULT_BRIDGE_CONFIG,
  onSyncProvider,
  syncingProviderId,
  onOpenSettings,
  onToast,
}) => {
  const [routerState, setRouterState] = useState<AiRouterConfig>(() => getGlobalAiRouter());
  const [poolState, setPoolState] = useState<GeminiKeyPoolConfig>(() => getGlobalGeminiPool());

  useEffect(() => {
    const unsubRt = subscribeAiRouter(setRouterState);
    const unsubPool = subscribeGeminiPool(setPoolState);
    return () => {
      unsubRt();
      unsubPool();
    };
  }, []);

  const routerReadyCount = useMemo(() => getRouterStatusSummary(routerState).readyCount, [routerState]);
  const geminiPoolCount = poolState.keys.filter((k) => k.enabled).length;
  const geminiHasKey = Boolean(providers.find((p) => p.id === 'gemini')?.apiKey?.trim() || geminiPoolCount > 0);

  const defaultFree = useMemo(
    () =>
      pickDefaultFreeProvider(providers, undefined, undefined, {
        bridgeConnected: bridge.connected,
        routerReadyCount,
        geminiPoolCount,
      }),
    [providers, bridge.connected, routerReadyCount, geminiPoolCount]
  );

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [activeId, setActiveId] = useState<string>(prompts[0]?.id || '');
  const [varValues, setVarValues] = useState<Record<string, string>>({});
  const [genProviderId, setGenProviderId] = useState<ProviderId>(defaultFree.provider.id);
  const [genModel, setGenModel] = useState<string>(defaultFree.model);
  const [goalInput, setGoalInput] = useState('');
  const [generating, setGenerating] = useState(false);

  const activeGen = useMemo(
    () =>
      pickDefaultFreeProvider(providers, genProviderId, genModel, {
        bridgeConnected: bridge.connected,
        routerReadyCount,
        geminiPoolCount,
      }),
    [providers, genProviderId, genModel, bridge.connected, routerReadyCount, geminiPoolCount]
  );
  const claudeProv = useMemo(
    () => providers.find((p) => p.id === 'claude'),
    [providers]
  );

  const categories = useMemo(
    () => ['All', ...Array.from(new Set(prompts.map((p) => p.category)))],
    [prompts]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return prompts.filter((p) => {
      if (category !== 'All' && p.category !== category) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.body.toLowerCase().includes(q)
      );
    });
  }, [prompts, search, category]);

  const active = useMemo(
    () => prompts.find((p) => p.id === activeId) || filtered[0] || null,
    [prompts, activeId, filtered]
  );

  const variables = useMemo(
    () => (active ? extractTemplateVariables(active.body) : []),
    [active]
  );

  const compiled = useMemo(
    () => (active ? interpolateTemplate(active.body, varValues) : ''),
    [active, varValues]
  );

  const handleCreate = () => {
    const next: PromptTemplate = {
      id: `prompt_${Date.now()}`,
      title: 'Untitled Prompt Template',
      category: 'General',
      version: 1,
      updatedAt: Date.now(),
      body: 'Review {{target}} and provide concise recommendations for {{goal}}.',
    };
    onUpdatePrompts([next, ...prompts]);
    setActiveId(next.id);
    onToast('Created new prompt template.', 'success');
  };

  const patchActive = (patch: Partial<PromptTemplate>) => {
    if (!active) return;
    onUpdatePrompts(
      prompts.map((p) =>
        p.id === active.id
          ? {
              ...p,
              ...patch,
              version: patch.body !== undefined ? p.version + 1 : p.version,
              updatedAt: Date.now(),
            }
          : p
      )
    );
  };

  const handleOpenInFreeWeb = async (brand: 'ChatGPT' | 'Claude') => {
    const text = compiled.trim();
    if (!text) {
      onToast('Prompt template is empty.', 'info');
      return;
    }
    const res = await launchFreeWebPrompt({
      brand,
      prompt: text,
      tryClaudePrefill: Boolean(claudeProv?.tryClaudePrefill),
      asPopup: false,
    });
    onToast(res.toastMessage, res.toastKind);
  };

  const handleGeneratePrompt = async (mode: 'generate' | 'enhance') => {
    if (generating) return;
    if (mode === 'generate' && !goalInput.trim()) {
      onToast('Describe what prompt you want to generate first.', 'info');
      return;
    }
    if (mode === 'enhance' && !active) return;

    setGenerating(true);
    const instruction =
      mode === 'generate'
        ? `Create a reusable, crisp prompt template for an AI coding assistant to accomplish: "${goalInput.trim()}". Use {{variable_name}} placeholders for key inputs. Output ONLY the prompt template text with no surrounding markdown code fences or commentary.`
        : `Improve and tighten this prompt template for maximum clarity, specificity, and output quality while keeping its {{variable}} placeholders intact. Output ONLY the improved prompt text with no commentary.\n\n---\n${active!.body}`;

    let text = '';
    try {
      await streamLLM(
        activeGen.provider,
        {
          model: activeGen.model,
          messages: [{ role: 'user', content: instruction }],
        },
        {
          onEvent: (ev) => {
            if (ev.type === 'text') text += ev.delta;
            if (ev.type === 'error') {
              onToast(`Prompt Generator (${activeGen.provider.id}): ${ev.message}`, 'error');
            }
          },
        },
        { bridge }
      );
      const cleaned = text.trim();
      if (!cleaned) return;
      if (mode === 'generate') {
        const created: PromptTemplate = {
          id: `prompt_${Date.now()}`,
          title: goalInput.trim().slice(0, 56),
          category: 'Generated',
          version: 1,
          updatedAt: Date.now(),
          body: cleaned,
        };
        onUpdatePrompts([created, ...prompts]);
        setActiveId(created.id);
        setGoalInput('');
        onToast(`Generated prompt with ${getFreeProviderBadge(activeGen.provider.id)}.`, 'success');
      } else {
        patchActive({ body: cleaned });
        onToast(`Enhanced prompt with ${getFreeProviderBadge(activeGen.provider.id)}.`, 'success');
      }
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 bg-tc-canvas">
      {/* List Sidebar */}
      <aside className="w-72 shrink-0 border-r border-tc-border bg-tc-panel flex flex-col">
        <div className="border-b border-tc-border p-3 space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-tc-text">Prompt Library</h2>
            <button
              type="button"
              onClick={handleCreate}
              className="flex items-center gap-1 rounded bg-emerald-500 px-2 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400"
            >
              <Plus className="h-3 w-3" />
              <span>New</span>
            </button>
          </div>
          <div className="relative">
            <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-tc-subtle" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search templates…"
              aria-label="Search prompt library"
              className="w-full rounded border border-tc-border bg-tc-canvas py-1.5 pl-8 pr-2.5 text-xs text-tc-text outline-none focus:border-emerald-500"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`rounded px-2 py-0.5 text-[10px] font-medium transition-colors ${
                  category === cat
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'text-tc-muted hover:bg-tc-elevated hover:text-tc-text-2'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-auto p-2 space-y-1">
          {filtered.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setActiveId(p.id);
                setVarValues({});
              }}
              className={`w-full rounded-md border px-3 py-2.5 text-left transition-colors ${
                active?.id === p.id
                  ? 'border-emerald-500/40 bg-tc-surface text-tc-text'
                  : 'border-transparent text-tc-muted hover:bg-tc-surface hover:text-tc-text-2'
              }`}
            >
              <div className="truncate text-xs font-medium">{p.title}</div>
              <div className="mt-1 flex items-center gap-1.5 text-[10px] text-tc-subtle">
                <span>{p.category}</span>
                <span>·</span>
                <span className="font-mono">v{p.version}</span>
              </div>
            </button>
          ))}
        </div>
      </aside>

      {/* Template Editor, Free Generator & Variable Chips */}
      <div className="flex-1 min-w-0 overflow-auto p-6">
        <div className="mx-auto max-w-3xl space-y-5">
          {/* Free Prompt Generator Bar */}
          <div className="rounded-md border border-tc-border bg-tc-panel p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-tc-text-2">
                <Sparkles className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                <span>Free Prompt Generator &amp; Enhancer</span>
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-medium ${
                    activeGen.provider.id === 'gemini' && !geminiHasKey
                      ? 'border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-200'
                      : 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {getFreeProviderBadge(
                    activeGen.provider.id,
                    activeGen.provider.id === 'gemini' ? geminiHasKey : undefined
                  )}
                </span>
              </div>
              <ModelSwitcher
                providers={providers}
                statuses={statuses}
                bridge={bridge}
                activeProviderId={activeGen.provider.id}
                activeModel={activeGen.model}
                allowedProviders={FREE_GEN_PROVIDERS}
                onSelect={(pid, m) => {
                  setGenProviderId(pid);
                  setGenModel(m);
                }}
                onSyncProvider={onSyncProvider}
                syncingProviderId={syncingProviderId}
                onOpenSettings={onOpenSettings}
                placement="bottom-end"
                compact
                ariaLabel="Select free prompt generator model"
              />
            </div>

            {activeGen.provider.id === 'gemini' && !geminiHasKey && onOpenSettings && (
              <GeminiByokBanner
                compact
                onOpenSettings={onOpenSettings}
                onSwitchToFreeLlm={() => {
                  setGenProviderId('freellmapi');
                  setGenModel('auto');
                }}
              />
            )}

            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
              <input
                type="text"
                value={goalInput}
                onChange={(e) => setGoalInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleGeneratePrompt('generate');
                  }
                }}
                placeholder="Describe a task to draft a reusable {{variable}} prompt template…"
                aria-label="Prompt generator goal"
                className="min-w-0 flex-1 rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text placeholder:text-tc-subtle outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={() => handleGeneratePrompt('generate')}
                disabled={generating || !goalInput.trim()}
                className="flex items-center gap-1.5 rounded bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-40 whitespace-nowrap"
              >
                {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                <span>Generate</span>
              </button>
              <button
                type="button"
                onClick={() => handleGeneratePrompt('enhance')}
                disabled={generating || !active}
                className="flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40 whitespace-nowrap"
              >
                {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                <span>Enhance Active</span>
              </button>
            </div>
          </div>

          {!active ? (
            <div className="flex h-48 items-center justify-center text-xs text-tc-subtle">
              Select or create a prompt template.
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-1 min-w-[200px] gap-2">
                  <input
                    value={active.title}
                    onChange={(e) => patchActive({ title: e.target.value })}
                    aria-label="Template title"
                    className="flex-1 rounded border border-tc-border bg-tc-surface px-3 py-1.5 text-sm font-semibold text-tc-text outline-none focus:border-emerald-500"
                  />
                  <input
                    value={active.category}
                    onChange={(e) => patchActive({ category: e.target.value })}
                    aria-label="Template category"
                    className="w-32 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-xs text-tc-text-2 outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const rest = prompts.filter((x) => x.id !== active.id);
                    onUpdatePrompts(rest);
                    setActiveId(rest[0]?.id || '');
                  }}
                  className="flex items-center gap-1 rounded border border-red-500/30 px-2.5 py-1.5 text-xs text-red-700 dark:text-red-300 hover:bg-red-500/10"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-[11px] text-tc-muted">
                  <span>
                    Template Body (use <code className="text-emerald-700 dark:text-emerald-400">{'{{variable}}'}</code> placeholders)
                  </span>
                  <span className="font-mono text-tc-subtle">v{active.version}</span>
                </div>
                <textarea
                  rows={9}
                  value={active.body}
                  onChange={(e) => patchActive({ body: e.target.value })}
                  aria-label="Template body"
                  className="w-full rounded-md border border-tc-border bg-tc-panel p-3 font-mono text-xs leading-relaxed text-tc-text outline-none focus:border-emerald-500"
                />
              </div>

              {variables.length > 0 && (
                <div className="rounded-md border border-tc-border bg-tc-surface p-4 space-y-3">
                  <h3 className="text-xs font-semibold text-tc-text-2">Fill Template Variables</h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {variables.map((v) => (
                      <label key={v} className="block text-[11px]">
                        <span className="mb-1 block font-mono text-emerald-700 dark:text-emerald-400">{`{{${v}}}`}</span>
                        <input
                          value={varValues[v] || ''}
                          onChange={(e) =>
                            setVarValues((prev) => ({ ...prev, [v]: e.target.value }))
                          }
                          placeholder={`Value for ${v}`}
                          className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text outline-none focus:border-emerald-500"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 border-t border-tc-border pt-4">
                <button
                  type="button"
                  onClick={() => onRunInArena(compiled)}
                  className="flex items-center gap-1.5 rounded-md bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
                >
                  <Columns2 className="h-3.5 w-3.5" />
                  <span>Run in Compare Arena</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenInFreeWeb('ChatGPT')}
                  className="flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/20"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Open in ChatGPT (Free)</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenInFreeWeb('Claude')}
                  className="flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/20"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Open in Claude (Free)</span>
                </button>
                <button
                  type="button"
                  onClick={() => onRunInChat(compiled)}
                  className="flex items-center gap-1.5 rounded-md border border-tc-border bg-tc-surface px-3 py-2 text-xs font-medium text-tc-text-2 hover:border-tc-border-strong"
                >
                  <MessageSquareCode className="h-3.5 w-3.5" />
                  <span>Run in Chat</span>
                </button>
                <button
                  type="button"
                  onClick={() => onRunInTerminal(compiled)}
                  className="flex items-center gap-1.5 rounded-md border border-tc-border bg-tc-surface px-3 py-2 text-xs font-medium text-tc-text-2 hover:border-tc-border-strong"
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>Run in Claude Code</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
