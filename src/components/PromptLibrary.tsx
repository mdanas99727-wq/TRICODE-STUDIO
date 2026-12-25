import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Columns2,
  Copy,
  ExternalLink,
  Loader2,
  MessageSquareCode,
  Plus,
  Search,
  Sparkles,
  Star,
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
import { safeStorageGet, safeStorageSet } from '../lib/security';
import { ModelSwitcher } from './ModelSwitcher';
import { GeminiByokBanner } from './GeminiByokBanner';

const FREE_GEN_PROVIDERS: ProviderId[] = ['router', 'gemini', 'freellmapi', 'ollama'];
const FAVORITES_LS_KEY = 'tricode_prompt_favorites_v1';

function loadFavoriteIds(): string[] {
  const parsed = safeStorageGet<unknown>(FAVORITES_LS_KEY, []);
  return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
}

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
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() => loadFavoriteIds());
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const unsubRt = subscribeAiRouter(setRouterState);
    const unsubPool = subscribeGeminiPool(setPoolState);
    return () => {
      unsubRt();
      unsubPool();
    };
  }, []);

  const toggleFavorite = (id: string) => {
    setFavoriteIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      safeStorageSet(FAVORITES_LS_KEY, next);
      return next;
    });
  };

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
    () => ['All', 'Favorites', ...Array.from(new Set(prompts.map((p) => p.category)))],
    [prompts]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return prompts.filter((p) => {
      if (category === 'Favorites' && !favoriteIds.includes(p.id)) return false;
      if (category !== 'All' && category !== 'Favorites' && p.category !== category) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.body.toLowerCase().includes(q)
      );
    });
  }, [prompts, search, category, favoriteIds]);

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
    setVarValues({});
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

  const handleCopyPreview = async () => {
    try {
      await navigator.clipboard.writeText(compiled);
      setCopied(true);
      onToast('Copied rendered prompt to clipboard.', 'success');
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      onToast('Could not access clipboard.', 'error');
    }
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
    <div className="flex h-full min-h-0 flex-col md:flex-row bg-tc-canvas text-tc-text overflow-y-auto md:overflow-hidden">
      {/* Searchable Template Gallery Rail */}
      <aside className="w-full md:w-[292px] shrink-0 border-b md:border-b-0 md:border-r border-tc-border bg-tc-panel flex flex-col max-h-[300px] md:max-h-none">
        <div className="border-b border-tc-border-subtle p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-[15px] font-semibold tracking-tight text-tc-text">
                Prompt Studio
              </h2>
              <p className="text-[11px] text-tc-subtle tabular-nums">
                {prompts.length} templates · {favoriteIds.length} starred
              </p>
            </div>
            <button
              type="button"
              onClick={handleCreate}
              className="tc-accent-gradient flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold text-white transition-all hover:brightness-110 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New</span>
            </button>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-tc-subtle" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search templates…"
              aria-label="Search prompt library"
              className="w-full rounded-lg border border-tc-border bg-tc-surface py-1.5 pl-8 pr-2.5 text-[12px] text-tc-text placeholder:text-tc-subtle outline-none transition-colors focus:border-tc-accent"
            />
          </div>
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  category === cat
                    ? 'bg-tc-accent-soft text-tc-accent-text'
                    : 'text-tc-muted hover:bg-tc-hover hover:text-tc-text'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
          {filtered.length === 0 ? (
            <div className="rounded-xl border border-tc-border-subtle bg-tc-inset px-3 py-6 text-center text-[12px] text-tc-subtle">
              No templates match this filter.
            </div>
          ) : (
            filtered.map((p) => {
              const isFav = favoriteIds.includes(p.id);
              const isActive = active?.id === p.id;
              return (
                <div
                  key={p.id}
                  className={`group flex items-start gap-2 rounded-xl border p-3 transition-all ${
                    isActive
                      ? 'border-tc-accent/40 bg-tc-surface tc-shadow-sm'
                      : 'border-transparent hover:border-tc-border hover:bg-tc-surface/70'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveId(p.id);
                      setVarValues({});
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate text-[12.5px] font-semibold text-tc-text">
                      {p.title}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] text-tc-subtle">
                      <span>{p.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">v{p.version}</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleFavorite(p.id)}
                    aria-label={isFav ? `Remove ${p.title} from favorites` : `Star ${p.title}`}
                    className={`rounded p-1 transition-colors shrink-0 ${
                      isFav ? 'text-amber-500' : 'text-tc-subtle opacity-40 hover:opacity-100 hover:text-amber-500'
                    }`}
                  >
                    <Star className={`h-3.5 w-3.5 ${isFav ? 'fill-current' : ''}`} />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Template Editor, AI Enhancer, Variables & Live Preview */}
      <div className="flex-1 min-w-0 md:overflow-y-auto p-5 sm:p-7">
        <div className="mx-auto max-w-4xl space-y-6">
          {/* Prompt Generator & Enhancer Bar */}
          <div className="tc-atelier-plate rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-[12.5px] font-semibold text-tc-text">
                <Sparkles className="h-3.5 w-3.5 text-tc-accent-text" />
                <span>Draft or Enhance Template</span>
                <span className="font-mono text-[10.5px] font-normal text-tc-subtle">
                  · {getFreeProviderBadge(activeGen.provider.id, activeGen.provider.id === 'gemini' ? geminiHasKey : undefined)}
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

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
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
                placeholder="Describe a task to draft a reusable {{variable}} prompt…"
                aria-label="Prompt generator goal"
                className="min-w-0 flex-1 rounded-lg border border-tc-border bg-tc-surface px-3 py-2 text-[12.5px] text-tc-text placeholder:text-tc-subtle outline-none focus:border-tc-accent"
              />
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleGeneratePrompt('generate')}
                  disabled={generating || !goalInput.trim()}
                  className="tc-accent-gradient flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-[12px] font-semibold text-white hover:brightness-110 disabled:opacity-40 whitespace-nowrap"
                >
                  {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  <span>Generate</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleGeneratePrompt('enhance')}
                  disabled={generating || !active}
                  className="flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg border border-tc-border-strong bg-tc-surface px-3.5 py-2 text-[12px] font-medium text-tc-text hover:border-tc-accent/50 disabled:opacity-40 whitespace-nowrap"
                >
                  <span>Enhance Active</span>
                </button>
              </div>
            </div>
          </div>

          {!active ? (
            <div className="flex h-48 items-center justify-center rounded-2xl border border-tc-border-subtle bg-tc-panel text-[13px] text-tc-subtle">
              Select or create a prompt template to start editing.
            </div>
          ) : (
            <div className="space-y-5">
              {/* Template Title & Category Row */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-1 min-w-[220px] flex-wrap sm:flex-nowrap gap-2">
                  <input
                    value={active.title}
                    onChange={(e) => patchActive({ title: e.target.value })}
                    aria-label="Template title"
                    className="font-display flex-1 min-w-[160px] rounded-xl border border-tc-border bg-tc-surface px-3.5 py-2 text-[15px] font-semibold text-tc-text outline-none focus:border-tc-accent"
                  />
                  <input
                    value={active.category}
                    onChange={(e) => patchActive({ category: e.target.value })}
                    aria-label="Template category"
                    className="w-36 rounded-xl border border-tc-border bg-tc-surface px-3 py-2 text-[12px] text-tc-text-2 outline-none focus:border-tc-accent"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => toggleFavorite(active.id)}
                    className="flex items-center gap-1.5 rounded-xl border border-tc-border bg-tc-surface px-3 py-2 text-[12px] text-tc-text-2 hover:border-tc-border-strong"
                  >
                    <Star className={`h-3.5 w-3.5 ${favoriteIds.includes(active.id) ? 'fill-amber-500 text-amber-500' : 'text-tc-subtle'}`} />
                    <span>{favoriteIds.includes(active.id) ? 'Starred' : 'Star'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const rest = prompts.filter((x) => x.id !== active.id);
                      onUpdatePrompts(rest);
                      setActiveId(rest[0]?.id || '');
                    }}
                    className="flex items-center gap-1 rounded-xl border border-red-500/30 px-3 py-2 text-[12px] text-red-700 dark:text-red-300 hover:bg-red-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>

              {/* Editor + Live Interpolated Preview Split */}
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11.5px] text-tc-muted">
                    <span>
                      Template Body (<code className="font-mono text-tc-accent-text">{'{{variable}}'}</code>)
                    </span>
                    <span className="font-mono tabular-nums text-tc-subtle">v{active.version}</span>
                  </div>
                  <textarea
                    rows={7}
                    value={active.body}
                    onChange={(e) => patchActive({ body: e.target.value })}
                    aria-label="Template body"
                    className="w-full rounded-xl border border-tc-border bg-tc-panel p-3.5 font-mono text-[12px] leading-relaxed text-tc-text outline-none transition-colors focus:border-tc-accent"
                  />
                </div>

                <div className="flex flex-col space-y-2">
                  <div className="flex items-center justify-between text-[11.5px] text-tc-muted">
                    <span>Live Preview</span>
                    <button
                      type="button"
                      onClick={handleCopyPreview}
                      className="inline-flex items-center gap-1 font-medium text-tc-accent-text hover:underline"
                    >
                      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      <span>{copied ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <div className="flex-1 min-h-[218px] rounded-xl border border-tc-border bg-tc-inset p-3.5 font-mono text-[12px] leading-relaxed text-tc-text-2 whitespace-pre-wrap overflow-y-auto">
                    {compiled || <span className="text-tc-subtle">Preview appears here as you edit…</span>}
                  </div>
                </div>
              </div>

              {variables.length > 0 && (
                <div className="tc-atelier-plate rounded-2xl p-4 space-y-3">
                  <h3 className="text-[12.5px] font-semibold text-tc-text">Template Variables</h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {variables.map((v) => (
                      <label key={v} className="block text-[11.5px]">
                        <span className="mb-1 block font-mono text-tc-accent-text">{`{{${v}}}`}</span>
                        <input
                          value={varValues[v] || ''}
                          onChange={(e) =>
                            setVarValues((prev) => ({ ...prev, [v]: e.target.value }))
                          }
                          placeholder={`Value for ${v}`}
                          className="w-full rounded-lg border border-tc-border bg-tc-surface px-3 py-1.5 text-[12px] text-tc-text outline-none focus:border-tc-accent"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* Clear Usage Actions */}
              <div className="flex flex-wrap items-center gap-2 border-t border-tc-border-subtle pt-4">
                <button
                  type="button"
                  onClick={() => onRunInArena(compiled)}
                  className="tc-accent-gradient flex items-center gap-1.5 rounded-xl px-4 py-2 text-[12px] font-semibold text-white hover:brightness-110"
                >
                  <Columns2 className="h-3.5 w-3.5" />
                  <span>Run in Compare Arena</span>
                </button>
                <button
                  type="button"
                  onClick={() => onRunInChat(compiled)}
                  className="flex items-center gap-1.5 rounded-xl border border-tc-border-strong bg-tc-surface px-3.5 py-2 text-[12px] font-medium text-tc-text hover:bg-tc-elevated"
                >
                  <MessageSquareCode className="h-3.5 w-3.5 text-tc-accent-text" />
                  <span>Open in Chat</span>
                </button>
                <button
                  type="button"
                  onClick={() => onRunInTerminal(compiled)}
                  className="flex items-center gap-1.5 rounded-xl border border-tc-border-strong bg-tc-surface px-3.5 py-2 text-[12px] font-medium text-tc-text hover:bg-tc-elevated"
                >
                  <Terminal className="h-3.5 w-3.5 text-tc-violet-text" />
                  <span>Send to Terminal</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenInFreeWeb('ChatGPT')}
                  className="flex items-center gap-1.5 rounded-xl border border-tc-border bg-tc-panel px-3 py-2 text-[12px] text-tc-muted hover:border-tc-border-strong hover:text-tc-text"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>ChatGPT Web</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenInFreeWeb('Claude')}
                  className="flex items-center gap-1.5 rounded-xl border border-tc-border bg-tc-panel px-3 py-2 text-[12px] text-tc-muted hover:border-tc-border-strong hover:text-tc-text"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Claude Web</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
