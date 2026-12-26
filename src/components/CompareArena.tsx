import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  CheckCircle2,
  ClipboardPaste,
  Crown,
  ExternalLink,
  GitCompare,
  Plus,
  Play,
  RotateCcw,
  Scale,
  Send,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import {
  AiRouterConfig,
  ArenaColumnResult,
  BridgeConfig,
  ComparisonRun,
  GeminiKeyPoolConfig,
  ProviderConfig,
  ProviderId,
  ProviderStatus,
  RouterProviderId,
} from '../shared/types';
import { streamLLM } from '../lib/llmClient';
import { estimateCostUsd, estimateTokens } from '../lib/terminalTools';
import { getAuthModeBadge, isProviderReady } from '../lib/urlUtils';
import {
  getFreeProviderBadge,
  getFreeWebBrand,
  getFreeWebDefaultLabel,
  getFreeWebDefaultModelId,
  isColumnAnswered,
  launchFreeWebPrompt,
  pickDefaultFreeProvider,
  readClipboardSafely,
} from '../lib/webLauncher';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ModelSwitcher } from './ModelSwitcher';
import { GeminiByokBanner } from './GeminiByokBanner';
import { PortalPopover } from './PortalPopover';
import { getRouterStatusSummary, parseRouterTarget } from '../lib/aiRouter';
import { getGlobalAiRouter, subscribeAiRouter } from '../lib/aiRouterStore';
import { getGlobalGeminiPool, subscribeGeminiPool } from '../lib/geminiPoolStore';
import { getRouterPreset } from '../lib/routerProviders';

const FREE_JUDGE_PROVIDERS: ProviderId[] = ['router', 'gemini', 'freellmapi', 'ollama'];

interface ArenaSlot {
  id: string;
  provider: ProviderId;
  model?: string;
  manualWeb?: boolean;
}

interface CompareArenaProps {
  providers: ProviderConfig[];
  statuses?: Record<string, ProviderStatus>;
  runs: ComparisonRun[];
  onSaveRun: (run: ComparisonRun) => void;
  onSyncProvider?: (providerId: ProviderId) => Promise<void> | void;
  syncingProviderId?: ProviderId | null;
  onOpenSettings: (providerId?: ProviderId) => void;
  onContinueInChat: (text: string) => void;
  onApplyToWorkspace: (code: string, lang?: string) => void;
  bridge: BridgeConfig;
  prefillPrompt?: string | null;
  onClearPrefill?: () => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

export const CompareArena: React.FC<CompareArenaProps> = ({
  providers,
  statuses = {},
  runs,
  onSaveRun,
  onSyncProvider,
  syncingProviderId,
  onOpenSettings,
  onContinueInChat,
  onApplyToWorkspace,
  bridge,
  prefillPrompt,
  onClearPrefill,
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

  const routerSummary = useMemo(() => getRouterStatusSummary(routerState), [routerState]);
  const routerReadyCount = routerSummary.readyCount;
  const connectedRouterProviders = useMemo(() => {
    return Array.from(
      new Set(routerState.entries.filter((e) => e.enabled).map((e) => e.providerId))
    ) as RouterProviderId[];
  }, [routerState.entries]);

  const geminiPoolCount = poolState.keys.filter((k) => k.enabled).length;
  const geminiHasKey = Boolean(providers.find((p) => p.id === 'gemini')?.apiKey?.trim() || geminiPoolCount > 0);
  const freeLlmProv = providers.find((p) => p.id === 'freellmapi');
  const freeLlmReady = Boolean(
    freeLlmProv && (freeLlmProv.modelsSynced || (bridge.connected && freeLlmProv.transport === 'bridge'))
  );

  const defaultJudge = useMemo(
    () =>
      pickDefaultFreeProvider(providers, undefined, undefined, {
        bridgeConnected: bridge.connected,
        routerReadyCount,
        geminiPoolCount,
      }),
    [providers, bridge.connected, routerReadyCount, geminiPoolCount]
  );

  const initialSlots = useMemo<ArenaSlot[]>(() => {
    const routerProv = providers.find((p) => p.id === 'router');
    const gem = providers.find((p) => p.id === 'gemini');
    const free = providers.find((p) => p.id === 'freellmapi');
    const claude = providers.find((p) => p.id === 'claude');
    const ollama = providers.find((p) => p.id === 'ollama');
    const openai = providers.find((p) => p.id === 'openai');

    const candidates: Array<{ slot: ArenaSlot; ready: boolean }> = [
      ...(routerProv
        ? [
            {
              slot: { id: 'slot_router', provider: 'router' as ProviderId, model: 'auto' },
              ready: routerReadyCount > 0,
            },
          ]
        : []),
      {
        slot: { id: 'slot_freellmapi', provider: 'freellmapi', model: free?.defaultModel || 'auto' },
        ready: Boolean(free && (free.modelsSynced || (bridge.connected && free.transport === 'bridge'))),
      },
      {
        slot: { id: 'slot_gemini', provider: 'gemini', model: gem?.defaultModel || 'gemini-helium' },
        ready: Boolean(gem?.apiKey?.trim() || geminiPoolCount > 0),
      },
      {
        slot: { id: 'slot_ollama', provider: 'ollama', model: ollama?.defaultModel || '' },
        ready: Boolean(ollama && (ollama.modelsSynced || (bridge.connected && ollama.transport === 'bridge'))),
      },
      {
        slot: {
          id: 'slot_claude',
          provider: 'claude',
          model: claude?.authMode === 'claude-cli' ? 'claude-cli' : claude?.defaultModel || '',
        },
        ready: Boolean(
          claude &&
            ((claude.authMode === 'claude-cli' && bridge.connected && bridge.claudeCliAvailable) ||
              (claude.authMode === 'api-key' && claude.apiKey?.trim()))
        ),
      },
      ...(openai && openai.authMode !== 'free-web'
        ? [
            {
              slot: { id: 'slot_openai', provider: 'openai' as ProviderId, model: openai.defaultModel || '' },
              ready: Boolean(openai.pkce?.connected || openai.apiKey?.trim()),
            },
          ]
        : []),
    ];

    // Put actually-connected live providers first, keeping up to 4 columns.
    const sorted = [...candidates].sort((a, b) => Number(b.ready) - Number(a.ready));
    return sorted.slice(0, 4).map((c) => c.slot);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [prompt, setPrompt] = useState(prefillPrompt || '');
  const [slots, setSlots] = useState<ArenaSlot[]>(initialSlots);
  const [columns, setColumns] = useState<ArenaColumnResult[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [unifiedScroll, setUnifiedScroll] = useState(false);
  const [diffHighlight, setDiffHighlight] = useState(false);
  const [showManualMenu, setShowManualMenu] = useState(false);
  const [judgeProviderId, setJudgeProviderId] = useState<ProviderId>(defaultJudge.provider.id);
  const [judgeModel, setJudgeModel] = useState<string>(defaultJudge.model);
  const [synthesis, setSynthesis] = useState('');
  const [judging, setJudging] = useState(false);
  const [winnerId, setWinnerId] = useState<string | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRefs = useRef<Array<HTMLDivElement | null>>([]);
  const pasteRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const addColBtnRef = useRef<HTMLButtonElement | null>(null);
  const syncingRef = useRef(false);

  React.useEffect(() => {
    if (prefillPrompt) {
      setPrompt(prefillPrompt);
      onClearPrefill?.();
    }
  }, [prefillPrompt, onClearPrefill]);

  const activeJudge = useMemo(
    () =>
      pickDefaultFreeProvider(providers, judgeProviderId, judgeModel, {
        bridgeConnected: bridge.connected,
        routerReadyCount,
        geminiPoolCount,
      }),
    [providers, judgeProviderId, judgeModel, bridge.connected, routerReadyCount, geminiPoolCount]
  );

  const winRates = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const r of runs) {
      if (r.winnerProvider) {
        counts[r.winnerProvider] = (counts[r.winnerProvider] || 0) + 1;
      }
    }
    return counts;
  }, [runs]);

  const answeredColumns = useMemo(() => columns.filter(isColumnAnswered), [columns]);

  // Precompute shared lines across answered columns when diff highlight is enabled
  const sharedLineSet = useMemo(() => {
    if (!diffHighlight || answeredColumns.length < 2) return new Set<string>();
    const counts = new Map<string, number>();
    for (const col of answeredColumns) {
      const uniqueLines = new Set(
        col.content
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.length > 3)
      );
      for (const l of uniqueLines) {
        counts.set(l, (counts.get(l) || 0) + 1);
      }
    }
    const shared = new Set<string>();
    for (const [line, cnt] of counts.entries()) {
      if (cnt >= 2) shared.add(line);
    }
    return shared;
  }, [diffHighlight, answeredColumns]);

  const getClaudeBadge = (p: ProviderConfig) => {
    if (p.authMode === 'claude-cli') {
      return bridge.claudeUsesCustomBaseUrl
        ? `CLI · ${bridge.claudeCustomBaseOrigin || 'custom base'}`
        : 'CLI · Anthropic Account';
    }
    return getAuthModeBadge(p);
  };

  const persistCurrentRun = (
    nextCols: ArenaColumnResult[],
    extra?: Partial<Pick<ComparisonRun, 'winnerColumnId' | 'winnerModel' | 'winnerProvider' | 'synthesis'>>
  ) => {
    if (!activeRunId) return;
    const winCol = extra?.winnerColumnId
      ? nextCols.find((c) => c.id === extra.winnerColumnId)
      : winnerId
      ? nextCols.find((c) => c.id === winnerId)
      : undefined;
    onSaveRun({
      id: activeRunId,
      prompt: prompt.trim(),
      columns: nextCols,
      winnerColumnId: extra?.winnerColumnId ?? winCol?.id,
      winnerModel: extra?.winnerModel ?? (winCol?.webLabel || winCol?.model),
      winnerProvider: extra?.winnerProvider ?? winCol?.provider,
      synthesis: extra?.synthesis ?? synthesis,
      createdAt: Date.now(),
    });
  };

  const addLiveSlot = (pid: ProviderId, explicitModel?: string) => {
    if (slots.length >= 5) {
      onToast('Maximum 5 Arena columns side-by-side.', 'info');
      return;
    }
    const p = providers.find((x) => x.id === pid);
    setSlots((prev) => [
      ...prev,
      {
        id: `slot_${pid}_${Date.now().toString(36).slice(-4)}`,
        provider: pid,
        model: explicitModel ?? (pid === 'freellmapi' || pid === 'router' ? 'auto' : p?.defaultModel || ''),
      },
    ]);
  };

  const addManualWebSlot = (pid: 'claude' | 'openai') => {
    setShowManualMenu(false);
    if (slots.length >= 5) {
      onToast('Remove a column first to add a manual web tab.', 'info');
      return;
    }
    const newId = `web_${pid}_${Date.now().toString(36).slice(-4)}`;
    setSlots((prev) => [
      ...prev,
      {
        id: newId,
        provider: pid,
        model: getFreeWebDefaultModelId(pid),
        manualWeb: true,
      },
    ]);
    onToast(`Added optional manual ${getFreeWebDefaultLabel(pid)} tab.`, 'info');
  };

  const removeSlot = (id: string) => {
    if (slots.length <= 2) {
      onToast('Keep at least 2 Arena columns to compare.', 'info');
      return;
    }
    setSlots((prev) => prev.filter((s) => s.id !== id));
    setColumns((prev) => prev.filter((c) => c.id !== id));
  };

  const patchColumn = (colId: string, fn: (col: ArenaColumnResult) => ArenaColumnResult, persist = false) => {
    setColumns((prev) => {
      const next = prev.map((c) => (c.id === colId ? fn(c) : c));
      if (persist && activeRunId) {
        onSaveRun({
          id: activeRunId,
          prompt: prompt.trim(),
          columns: next,
          winnerColumnId: winnerId || undefined,
          synthesis,
          createdAt: Date.now(),
        });
      }
      return next;
    });
  };

  const handleLaunchWebColumn = async (p: ProviderConfig, colId: string) => {
    const brand = getFreeWebBrand(p.id);
    if (!brand) return;
    if (!prompt.trim()) {
      onToast('Enter a prompt first before launching.', 'info');
      return;
    }
    const result = await launchFreeWebPrompt({
      brand,
      prompt,
      tryClaudePrefill: Boolean(p.tryClaudePrefill),
      asPopup: false,
    });
    patchColumn(colId, (c) => ({ ...c, webLaunched: true }), true);
    onToast(result.toastMessage, result.toastKind);
  };

  const handlePasteFromClipboard = async (col: ArenaColumnResult) => {
    const text = await readClipboardSafely();
    if (text === null) {
      pasteRefs.current[col.id]?.focus();
      onToast('Clipboard read blocked — press Ctrl+V inside the box.', 'info');
      return;
    }
    if (!text.trim()) {
      onToast('Clipboard is empty.', 'info');
      return;
    }
    const outToks = estimateTokens(text);
    patchColumn(
      col.id,
      (c) => ({
        ...c,
        content: text,
        outputTokens: outToks,
        pastedAt: Date.now(),
        isFree: true,
        estimatedCost: 0,
      }),
      true
    );
    onToast(`Pasted reply (${outToks} tok est.)`, 'success');
  };

  const handleRunArena = async () => {
    if (!prompt.trim() || isRunning) return;
    setIsRunning(true);
    setSynthesis('');
    setWinnerId(null);
    const runId = `cmp_${Date.now()}`;
    setActiveRunId(runId);

    const controller = new AbortController();
    abortRef.current = controller;

    const initialCols: ArenaColumnResult[] = slots.map((slot) => {
      const p = providers.find((x) => x.id === slot.provider)!;
      if (slot.manualWeb) {
        return {
          id: slot.id,
          provider: p.id,
          model: getFreeWebDefaultModelId(p.id),
          webLabel: getFreeWebDefaultLabel(p.id),
          authBadge: 'Manual Web',
          status: 'web_sync',
          content: '',
          isFree: true,
          estimatedCost: 0,
          servedBy: getFreeWebDefaultLabel(p.id),
        };
      }
      const claudeCliReady = p.id === 'claude' && p.authMode === 'claude-cli' && bridge.connected && bridge.claudeCliAvailable !== false;
      const chosenModel =
        (slot.model ?? p.defaultModel).trim() || (p.id === 'freellmapi' || p.id === 'router' ? 'auto' : '');
      let liveReady = claudeCliReady || (p.authMode !== 'free-web' && isProviderReady(p, bridge.connected));
      if (p.id === 'gemini') {
        liveReady = geminiHasKey;
      } else if (p.id === 'router') {
        const parsedTarget = parseRouterTarget(chosenModel);
        const st = getRouterStatusSummary(routerState, {
          filterProviderId: parsedTarget.filterProviderId,
          targetModelId: parsedTarget.pinnedModelId,
        });
        liveReady = st.readyCount > 0 || routerState.autoFallbackToFreeLlm || routerState.autoFallbackToOllama;
      }
      // FreeLLMAPI Auto Router delegates to backend gateway providers whose pricing cannot be guaranteed $0.
      const isFreeProvider = p.id === 'ollama' || Boolean(p.freeTier && p.id !== 'freellmapi');
      const parsedRouterBadge =
        p.id === 'router' ? parseRouterTarget(chosenModel) : null;
      const routerBadgeLabel =
        parsedRouterBadge?.filterProviderId
          ? getRouterPreset(parsedRouterBadge.filterProviderId).shortName
          : 'AI Router';
      return {
        id: slot.id,
        provider: p.id,
        model: chosenModel,
        authBadge:
          p.id === 'router'
            ? routerBadgeLabel
            : p.id === 'claude'
            ? getClaudeBadge(p)
            : getAuthModeBadge(p),
        status: liveReady ? 'streaming' : 'unconfigured',
        content: '',
        isFree: isFreeProvider,
      };
    });
    setColumns(initialCols);

    const finalCols = [...initialCols];

    await Promise.all(
      initialCols.map(async (col, idx) => {
        if (col.status === 'unconfigured' || col.status === 'web_sync') return;
        const p = providers.find((x) => x.id === col.provider)!;
        const started = Date.now();
        let ttftMs: number | undefined;
        let text = '';
        let servedBy = `${p.id}:${col.model}`;
        let hadError = false;
        let outToksReported: number | undefined;

        try {
          await streamLLM(
            p,
            {
              model: col.model,
              messages: [{ role: 'user', content: prompt.trim() }],
            },
            {
              signal: controller.signal,
              onEvent: (ev) => {
                if (ev.type === 'meta') {
                  servedBy =
                    ev.servedByProvider && ev.servedByModel
                      ? `${ev.servedByProvider} / ${ev.servedByModel}`
                      : `${ev.provider} / ${ev.model}`;
                } else if (ev.type === 'text') {
                  if (ttftMs === undefined) ttftMs = Date.now() - started;
                  text += ev.delta;
                  const elapsedSec = Math.max(0.1, (Date.now() - started) / 1000);
                  finalCols[idx] = {
                    ...finalCols[idx],
                    content: text,
                    ttftMs,
                    servedBy,
                    outputTokens: outToksReported ?? estimateTokens(text),
                    durationMs: elapsedSec * 1000,
                  };
                  setColumns([...finalCols]);
                } else if (ev.type === 'usage') {
                  if (ev.outputTokens) outToksReported = ev.outputTokens;
                } else if (ev.type === 'error') {
                  hadError = true;
                  finalCols[idx] = {
                    ...finalCols[idx],
                    status: 'error',
                    error: ev.hint ? `${ev.message}\n${ev.hint}` : ev.message,
                  };
                  setColumns([...finalCols]);
                }
              },
            },
            { bridge }
          );
          const durationMs = Date.now() - started;
          const outToks = outToksReported ?? estimateTokens(text);
          const cost = estimateCostUsd(p.id, estimateTokens(prompt), outToks);
          if (!hadError) {
            finalCols[idx] = {
              ...finalCols[idx],
              status: 'done',
              durationMs,
              outputTokens: outToks,
              servedBy,
              estimatedCost: cost.amount,
              isFree: cost.isFree,
            };
          }
          setColumns([...finalCols]);
        } catch (err) {
          finalCols[idx] = {
            ...finalCols[idx],
            status: 'error',
            error: err instanceof Error ? err.message : String(err),
          };
          setColumns([...finalCols]);
        }
      })
    );

    setIsRunning(false);
    abortRef.current = null;
    onSaveRun({
      id: runId,
      prompt: prompt.trim(),
      columns: finalCols,
      createdAt: Date.now(),
    });
  };

  const handleSynthesize = async () => {
    if (answeredColumns.length < 2) {
      onToast('Need at least 2 live answers to run Judge Synthesis.', 'info');
      return;
    }
    const judge = activeJudge.provider;
    const chosenJudgeModel = activeJudge.model;
    setJudging(true);
    setSynthesis('');
    const judgePrompt = `Compare the following model responses to the prompt:\n"${prompt}"\n\n${answeredColumns
      .map((c) => `### ${c.webLabel || `${c.provider}:${c.model}`}\n${c.content.slice(0, 3000)}`)
      .join('\n\n')}\n\nOutput:\n1. Key agreements\n2. Key divergences or factual/code differences\n3. Winner pick with 2-sentence justification across accuracy, completeness, and clarity.`;

    let text = '';
    try {
      await streamLLM(
        judge,
        { model: chosenJudgeModel, messages: [{ role: 'user', content: judgePrompt }] },
        {
          onEvent: (ev) => {
            if (ev.type === 'text') {
              text += ev.delta;
              setSynthesis(text);
            } else if (ev.type === 'error') {
              onToast(`Judge (${judge.id}): ${ev.message}`, 'error');
            }
          },
        },
        { bridge }
      );
      if (text) {
        persistCurrentRun(columns, { synthesis: text });
      }
    } finally {
      setJudging(false);
    }
  };

  const handleVoteWinner = (col: ArenaColumnResult) => {
    setWinnerId(col.id);
    const label = col.webLabel || col.model;
    persistCurrentRun(columns, {
      winnerColumnId: col.id,
      winnerModel: label,
      winnerProvider: col.provider,
    });
    onToast(`Voted ${label} (${col.provider}) as winner.`, 'success');
  };

  const handleSyncScroll = (sourceIdx: number) => {
    if (!unifiedScroll || syncingRef.current) return;
    const src = scrollRefs.current[sourceIdx];
    if (!src) return;
    syncingRef.current = true;
    const ratio = src.scrollTop / Math.max(1, src.scrollHeight - src.clientHeight);
    scrollRefs.current.forEach((el, i) => {
      if (el && i !== sourceIdx) {
        el.scrollTop = ratio * Math.max(0, el.scrollHeight - el.clientHeight);
      }
    });
    requestAnimationFrame(() => {
      syncingRef.current = false;
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-tc-canvas">
      {/* Prompt & Column Controls */}
      <div className="border-b border-tc-border bg-tc-panel p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {slots.map((slot) => {
              const p = providers.find((x) => x.id === slot.provider);
              if (!p) return null;
              const currentModel = slot.manualWeb
                ? getFreeWebDefaultModelId(slot.provider)
                : slot.model ?? (p.defaultModel || (p.id === 'freellmapi' ? 'auto' : ''));
              return (
                <div
                  key={slot.id}
                  className="flex items-center gap-1 rounded-md border border-tc-border bg-tc-surface px-1.5 py-0.5"
                >
                  {slot.manualWeb ? (
                    <span className="px-1.5 text-[10.5px] font-medium text-amber-800 dark:text-amber-200 whitespace-nowrap">
                      {getFreeWebDefaultLabel(slot.provider)}
                    </span>
                  ) : (
                    <ModelSwitcher
                      providers={providers}
                      statuses={statuses}
                      bridge={bridge}
                      activeProviderId={slot.provider}
                      activeModel={currentModel}
                      singleProviderOnly={slot.provider === 'router' ? undefined : slot.provider}
                      onSelect={(prov, m) =>
                        setSlots((prev) =>
                          prev.map((s) => (s.id === slot.id ? { ...s, provider: prov, model: m } : s))
                        )
                      }
                      onSyncProvider={onSyncProvider}
                      syncingProviderId={syncingProviderId}
                      onOpenSettings={onOpenSettings}
                      placement="bottom-start"
                      compact
                      ariaLabel={`${p.label} arena model`}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => removeSlot(slot.id)}
                    className="rounded p-0.5 text-tc-subtle hover:bg-tc-elevated hover:text-tc-text-2"
                    title="Remove column"
                    aria-label={`Remove ${p.label} column`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}

            {/* Add live column */}
            <div className="relative">
              <button
                ref={addColBtnRef}
                type="button"
                onClick={() => setShowManualMenu((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={showManualMenu}
                className="flex items-center gap-1 rounded-md border border-tc-border bg-tc-surface px-2 py-1 text-[11px] font-medium text-tc-text-2 hover:border-emerald-500/40 hover:text-emerald-300 whitespace-nowrap"
              >
                <Plus className="h-3 w-3" />
                <span>Add Column</span>
              </button>
              <PortalPopover
                open={showManualMenu}
                anchorRef={addColBtnRef}
                onClose={() => setShowManualMenu(false)}
                placement="bottom-start"
                zIndex={55}
              >
                <div
                  role="menu"
                  aria-label="Add comparison column"
                  className="w-64 max-w-[calc(100vw-24px)] overflow-y-auto rounded-md border border-tc-border bg-tc-surface p-1 shadow-2xl"
                  style={{ maxHeight: 'inherit' }}
                >
                  <div className="px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-tc-subtle">
                    AI Router Pools
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowManualMenu(false);
                      addLiveSlot('router', 'auto');
                    }}
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11px] text-sky-800 dark:text-sky-200 hover:bg-tc-inset"
                  >
                    <span>AI Router · Auto</span>
                    <span className="font-mono text-[9px] text-emerald-700 dark:text-emerald-400 tabular-nums">
                      {routerSummary.readyCount}/{routerSummary.enabledCount}
                    </span>
                  </button>
                  {!connectedRouterProviders.includes('nvidia') && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowManualMenu(false);
                        addLiveSlot('router', 'nvidia');
                      }}
                      className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11px] text-lime-800 dark:text-lime-200 hover:bg-tc-inset"
                    >
                      <span>AI Router · NVIDIA NIM</span>
                      <span className="font-mono text-[9px] text-amber-700 dark:text-amber-300">
                        Connect key
                      </span>
                    </button>
                  )}
                  {connectedRouterProviders.map((pid) => {
                    const preset = getRouterPreset(pid);
                    const pSum = getRouterStatusSummary(routerState, { filterProviderId: pid });
                    return (
                      <button
                        key={`router:${pid}`}
                        type="button"
                        onClick={() => {
                          setShowManualMenu(false);
                          addLiveSlot('router', pid);
                        }}
                        className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11px] text-tc-text-2 hover:bg-tc-inset"
                      >
                        <span>AI Router · {preset.shortName}</span>
                        <span
                          className={`font-mono text-[9px] tabular-nums ${
                            pSum.readyCount === 0 ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {pSum.readyCount}/{pSum.enabledCount}
                        </span>
                      </button>
                    );
                  })}
                  <div className="my-1 border-t border-tc-border" />
                  <div className="px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-tc-subtle">
                    Live Auto-Streaming
                  </div>
                  {(['gemini', 'freellmapi', 'claude', 'openai', 'ollama'] as ProviderId[]).map((pid) => (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => {
                        setShowManualMenu(false);
                        addLiveSlot(pid);
                      }}
                      className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11px] text-tc-text-2 hover:bg-tc-inset"
                    >
                      <span>
                        {pid === 'gemini'
                          ? 'Gemini (Own Key)'
                          : providers.find((x) => x.id === pid)?.label || pid}
                      </span>
                      <span className="font-mono text-[9px] text-emerald-700 dark:text-emerald-400">Live</span>
                    </button>
                  ))}
                  <div className="my-1 border-t border-tc-border" />
                  <div className="px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-tc-subtle">
                    Optional Manual Web Tab
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowManualMenu(false);
                      addManualWebSlot('claude');
                    }}
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11px] text-amber-800 dark:text-amber-200 hover:bg-tc-inset"
                  >
                    <span>+ Add Manual Web Tab (Claude)</span>
                    <ExternalLink className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowManualMenu(false);
                      addManualWebSlot('openai');
                    }}
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11px] text-amber-800 dark:text-amber-200 hover:bg-tc-inset"
                  >
                    <span>+ Add Manual Web Tab (ChatGPT)</span>
                    <ExternalLink className="h-3 w-3" />
                  </button>
                </div>
              </PortalPopover>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-tc-muted">
            <button
              type="button"
              onClick={() => setDiffHighlight((v) => !v)}
              className={`flex items-center gap-1 rounded border px-2 py-1 text-[10.5px] transition-colors whitespace-nowrap ${
                diffHighlight
                  ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-800 dark:text-cyan-200'
                  : 'border-tc-border bg-tc-surface text-tc-muted hover:text-tc-text-2'
              }`}
              title="Highlight unique vs shared lines across answers"
            >
              <GitCompare className="h-3 w-3" />
              <span>Diff Highlight</span>
            </button>
            <label className="flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={unifiedScroll}
                onChange={(e) => setUnifiedScroll(e.target.checked)}
                className="accent-emerald-500"
              />
              <span>Sync scroll</span>
            </label>
            <div className="flex items-center gap-1.5">
              <ModelSwitcher
                providers={providers}
                statuses={statuses}
                bridge={bridge}
                activeProviderId={activeJudge.provider.id}
                activeModel={activeJudge.model}
                allowedProviders={FREE_JUDGE_PROVIDERS}
                onSelect={(pid, m) => {
                  setJudgeProviderId(pid);
                  setJudgeModel(m);
                }}
                onSyncProvider={onSyncProvider}
                syncingProviderId={syncingProviderId}
                onOpenSettings={onOpenSettings}
                placement="bottom-end"
                compact
                labelPrefix="Judge: "
                ariaLabel="Select free Judge model"
              />
              <button
                type="button"
                onClick={handleSynthesize}
                disabled={judging || answeredColumns.length < 2}
                className="flex items-center gap-1.5 rounded border border-violet-500/40 bg-violet-500/12 px-2.5 py-1 text-[11px] font-medium text-violet-800 dark:text-violet-200 hover:bg-violet-500/20 disabled:opacity-40 whitespace-nowrap"
              >
                <Scale className="h-3.5 w-3.5 text-violet-700 dark:text-violet-300" />
                <span>{judging ? 'Synthesizing…' : 'Judge'}</span>
                <span className="font-mono text-[9px] text-emerald-700 dark:text-emerald-300">
                  {getFreeProviderBadge(activeJudge.provider.id, activeJudge.provider.id === 'gemini' ? geminiHasKey : undefined)}
                </span>
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-end gap-2">
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                handleRunArena();
              }
            }}
            placeholder="Send one prompt to stream live side-by-side across Gemini, FreeLLMAPI, Local Claude CLI, and Ollama/OpenAI (Ctrl+Enter)…"
            aria-label="Compare Arena prompt input"
            className="flex-1 resize-none rounded-xl border border-tc-border bg-tc-surface px-3.5 py-2.5 text-xs text-tc-text placeholder:text-tc-subtle outline-none transition-colors focus:border-tc-accent/65 tc-shadow-sm"
          />
          {isRunning ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="flex items-center gap-1.5 rounded-xl bg-red-500 px-4 py-2.5 text-xs font-semibold text-white"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleRunArena}
              disabled={!prompt.trim()}
              className="tc-accent-gradient flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold text-white transition-all hover:brightness-110 disabled:opacity-40 whitespace-nowrap tc-shadow-sm"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Compare Live</span>
            </button>
          )}
        </div>

        {Object.keys(winRates).length > 0 && (
          <div className="flex flex-wrap items-center gap-3 text-[10px] font-mono text-tc-subtle">
            <span>Wins:</span>
            {Object.entries(winRates).map(([prov, count]) => (
              <span key={prov} className="text-tc-text-2 tabular-nums">
                {prov}: {count}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Side-by-side Live Columns */}
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
        {columns.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <p className="font-mono text-[11px] text-tc-violet-text">Side-by-Side Evaluation</p>
            <h2 className="font-display mt-1.5 text-2xl font-semibold tracking-tight text-tc-text">Live Compare Arena</h2>
            <p className="mt-2 max-w-lg text-[13px] text-tc-muted leading-relaxed">
              Streams real responses side-by-side across your connected{' '}
              <span className="text-tc-accent-text font-medium">FreeLLMAPI (auto)</span>,{' '}
              <span className="text-tc-accent-text font-medium">Own Gemini Key</span>,{' '}
              <span className="text-tc-accent-text font-medium">Ollama</span>, and optional{' '}
              <span className="text-amber-800 dark:text-amber-200 font-medium">Claude CLI / OpenAI</span> with zero copy-paste required.
            </p>
            {!geminiHasKey && !freeLlmReady && routerReadyCount === 0 && (
              <div className="mt-5 w-full max-w-xl">
                <GeminiByokBanner
                  onOpenSettings={onOpenSettings}
                  onSwitchToFreeLlm={() => onOpenSettings('freellmapi')}
                  freeLlmReady={freeLlmReady}
                />
              </div>
            )}
            <div className="mt-6 flex flex-wrap justify-center gap-2 text-[11.5px]">
              {[
                'Compare React 19 useOptimistic vs manual rollback pattern',
                'Write a fast Python retry decorator with jitter',
                'Design a secure Node.js path-jail helper for Windows & Linux',
              ].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setPrompt(sample)}
                  className="tc-card-lift rounded-xl border border-tc-border bg-tc-surface px-3.5 py-2 text-tc-text-2 hover:border-tc-accent/45 hover:text-tc-text"
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div
            className="grid flex-1 min-h-0 divide-x divide-tc-border overflow-x-auto"
            style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(260px, 1fr))` }}
          >
            {columns.map((col, idx) => {
              const p = providers.find((x) => x.id === col.provider);
              const isWinner = winnerId === col.id;
              const isWebSync = col.status === 'web_sync';
              const brand = getFreeWebBrand(col.provider);
              const answered = isColumnAnswered(col);
              const tokPerSec =
                col.durationMs && col.outputTokens
                  ? (col.outputTokens / Math.max(0.1, col.durationMs / 1000)).toFixed(1)
                  : null;
              return (
                <div
                  key={col.id}
                  className={`flex min-h-0 flex-col transition-shadow ${
                    isWinner
                      ? 'bg-amber-500/[0.03] ring-1 ring-inset ring-amber-400/50 shadow-[0_0_24px_rgba(251,191,36,0.12)]'
                      : 'bg-tc-canvas'
                  }`}
                >
                  <div className="flex items-center justify-between border-b border-tc-border bg-tc-panel px-3 py-2 text-[11px]">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        {isWinner && <Crown className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />}
                        <span className="truncate font-semibold text-tc-text">
                          {isWebSync ? col.webLabel || getFreeWebDefaultLabel(col.provider) : p?.label || col.provider}
                        </span>
                        {col.authBadge && (
                          <span
                            className={`shrink-0 rounded border px-1 py-0.5 font-mono text-[9px] ${
                              isWebSync
                                ? 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                                : 'border-tc-border bg-tc-surface text-tc-text-2'
                            }`}
                          >
                            {col.authBadge}
                          </span>
                        )}
                      </div>
                      <div className="truncate font-mono text-[10px] text-tc-subtle">
                        {isWebSync ? 'optional manual web tab' : col.servedBy || col.model || 'default'}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 font-mono text-[10px] ${
                        col.status === 'done' || (isWebSync && col.content.trim())
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : col.status === 'error'
                          ? 'text-red-700 dark:text-red-400'
                          : col.status === 'unconfigured' || isWebSync
                          ? 'text-amber-700 dark:text-amber-300'
                          : 'text-cyan-700 dark:text-cyan-400'
                      }`}
                    >
                      {col.status === 'streaming' ? 'streaming ●' : isWebSync ? 'manual' : col.status}
                    </span>
                  </div>

                  <div
                    ref={(el) => {
                      scrollRefs.current[idx] = el;
                    }}
                    onScroll={() => handleSyncScroll(idx)}
                    className="flex-1 overflow-y-auto p-3 space-y-3"
                  >
                    {isWebSync && p && brand ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleLaunchWebColumn(p, col.id)}
                            className="flex flex-1 items-center justify-center gap-1.5 rounded bg-emerald-500 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400 whitespace-nowrap"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            <span>Open {brand}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePasteFromClipboard(col)}
                            className="flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/12 px-2.5 py-1.5 text-[11px] text-cyan-800 dark:text-cyan-200 hover:bg-cyan-500/20"
                          >
                            <ClipboardPaste className="h-3.5 w-3.5" />
                            <span>Paste</span>
                          </button>
                          {col.content && (
                            <button
                              type="button"
                              onClick={() =>
                                patchColumn(col.id, (c) => ({ ...c, content: '', outputTokens: 0 }), true)
                              }
                              className="rounded border border-tc-border p-1.5 text-tc-muted hover:text-red-300"
                              title="Clear"
                            >
                              <RotateCcw className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                        {col.content.trim() ? (
                          <MarkdownRenderer content={col.content} onSendCodeToTerminal={onApplyToWorkspace} />
                        ) : (
                          <textarea
                            ref={(el) => {
                              pasteRefs.current[col.id] = el;
                            }}
                            rows={6}
                            value={col.content}
                            onChange={(e) => {
                              const val = e.target.value;
                              patchColumn(
                                col.id,
                                (c) => ({
                                  ...c,
                                  content: val,
                                  outputTokens: estimateTokens(val),
                                  pastedAt: val.trim() ? Date.now() : undefined,
                                }),
                                true
                              );
                            }}
                            placeholder={`Optional: paste ${brand} reply here…`}
                            className="w-full rounded-md border border-dashed border-tc-border-strong bg-tc-panel p-2.5 text-xs text-tc-text placeholder:text-tc-subtle outline-none focus:border-emerald-500"
                          />
                        )}
                      </div>
                    ) : col.status === 'unconfigured' ? (
                      <div className="flex h-full flex-col items-center justify-center text-center space-y-2.5 p-4">
                        <span className="rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 font-mono text-[9.5px] text-amber-800 dark:text-amber-200">
                          Connect to enable
                        </span>
                        <p className="text-xs text-tc-muted">
                          {p?.id === 'gemini'
                            ? 'Paste your own Free Tier Gemini API key (owner key disabled).'
                            : p?.id === 'claude' && p?.authMode === 'claude-cli'
                            ? 'Connect Companion Bridge & paid Claude Pro/Max/Ultra CLI.'
                            : `${p?.label || col.provider} needs an account connection or API key.`}
                        </p>
                        <div className="flex flex-wrap justify-center gap-1.5">
                          {p?.id === 'gemini' && (
                            <a
                              href="https://aistudio.google.com"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[10.5px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
                            >
                              Get Free Key
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenSettings(col.provider)}
                            className="rounded border border-amber-500/40 bg-amber-500/12 px-3 py-1 text-[10.5px] font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/20"
                          >
                            Connect in Accounts
                          </button>
                        </div>
                      </div>
                    ) : col.status === 'error' ? (
                      <div className="space-y-2 rounded border border-red-500/30 bg-red-500/10 p-2.5">
                        <pre className="whitespace-pre-wrap font-mono text-[11px] text-red-800 dark:text-red-200">
                          {col.error}
                        </pre>
                        <button
                          type="button"
                          onClick={() => onOpenSettings(col.provider)}
                          className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-200"
                        >
                          Open Settings
                        </button>
                      </div>
                    ) : diffHighlight && answeredColumns.length >= 2 && col.content ? (
                      <div className="space-y-0.5 font-mono text-[11.5px] leading-relaxed">
                        {col.content.split(/\r?\n/).map((line, lineIdx) => {
                          const trimmed = line.trim();
                          const isShared = trimmed.length > 3 && sharedLineSet.has(trimmed);
                          return (
                            <div
                              key={lineIdx}
                              className={`rounded px-1.5 whitespace-pre-wrap ${
                                !trimmed
                                  ? 'h-2'
                                  : isShared
                                  ? 'text-tc-muted'
                                  : 'bg-cyan-500/10 text-cyan-800 dark:text-cyan-100 border-l-2 border-cyan-400/60'
                              }`}
                            >
                              {line}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <MarkdownRenderer
                        content={col.content || (col.status === 'streaming' ? 'Streaming…' : '')}
                        onSendCodeToTerminal={onApplyToWorkspace}
                      />
                    )}
                  </div>

                  {/* Telemetry footer */}
                  <div className="border-t border-tc-border bg-tc-panel px-3 py-2 space-y-2">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10px] text-tc-subtle tabular-nums">
                      <span>TTFT {col.ttftMs !== undefined ? `${col.ttftMs}ms` : '—'}</span>
                      <span>·</span>
                      <span>{col.durationMs !== undefined ? `${(col.durationMs / 1000).toFixed(1)}s` : '—'}</span>
                      <span>·</span>
                      <span>{col.outputTokens ?? 0} tok</span>
                      {tokPerSec && (
                        <>
                          <span>·</span>
                          <span className="text-cyan-700 dark:text-cyan-400">{tokPerSec} tok/s</span>
                        </>
                      )}
                      <span className="ml-auto text-emerald-700 dark:text-emerald-400">
                        {col.isFree
                          ? '$0 Free'
                          : col.estimatedCost !== undefined
                          ? `$${col.estimatedCost.toFixed(4)}`
                          : '—'}
                      </span>
                    </div>

                    {answered && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleVoteWinner(col)}
                          className={`flex items-center gap-1 rounded px-2 py-1 text-[10px] font-medium transition-colors ${
                            isWinner
                              ? 'bg-amber-400 text-zinc-950'
                              : 'border border-tc-border text-tc-text-2 hover:border-amber-400/50'
                          }`}
                        >
                          {isWinner ? <CheckCircle2 className="h-3 w-3" /> : <Award className="h-3 w-3" />}
                          <span>{isWinner ? 'Winner' : 'Vote'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onContinueInChat(col.content)}
                          className="flex items-center gap-1 rounded border border-tc-border px-2 py-1 text-[10px] text-tc-text-2 hover:bg-tc-inset"
                        >
                          <Send className="h-3 w-3" />
                          <span>Chat</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onApplyToWorkspace(col.content)}
                          className="flex items-center gap-1 rounded border border-tc-border px-2 py-1 text-[10px] text-tc-text-2 hover:bg-tc-inset"
                        >
                          <Terminal className="h-3 w-3" />
                          <span>Apply</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Judge / Synthesis drawer */}
        {synthesis && (
          <div className="max-h-52 overflow-y-auto border-t border-violet-500/35 bg-tc-surface px-4 py-3">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-xs font-semibold text-violet-800 dark:text-violet-200">
              <div className="flex items-center gap-2">
                <Scale className="h-3.5 w-3.5 text-violet-700 dark:text-violet-400" />
                <span>Judge Synthesis</span>
                <span className="font-mono text-[9px] text-emerald-700 dark:text-emerald-300">
                  {getFreeProviderBadge(activeJudge.provider.id)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSynthesis('')}
                className="text-tc-subtle hover:text-tc-text-2"
                aria-label="Close synthesis drawer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <MarkdownRenderer content={synthesis} onSendCodeToTerminal={onApplyToWorkspace} />
          </div>
        )}
      </div>
    </div>
  );
};
