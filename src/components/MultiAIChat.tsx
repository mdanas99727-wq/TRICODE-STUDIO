import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ClipboardPaste,
  ExternalLink,
  GitFork,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Plus,
  RefreshCw,
  Send,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  BridgeConfig,
  ChatAttachment,
  ChatMessage,
  ChatThread,
  NormalizedMessage,
  ProviderConfig,
  ProviderId,
  ProviderStatus,
} from '../shared/types';
import { streamLLM } from '../lib/llmClient';
import { estimateTokens } from '../lib/terminalTools';
import { getAuthModeBadge, isProviderReady } from '../lib/urlUtils';
import {
  getFreeWebBrand,
  getFreeWebDefaultLabel,
  isFreeWebProvider,
  launchFreeWebPrompt,
  readClipboardSafely,
} from '../lib/webLauncher';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ModelSwitcher } from './ModelSwitcher';
import { GeminiByokBanner } from './GeminiByokBanner';
import {
  computeChatScrollDecision,
  patchChatThreadById,
} from '../lib/chatState';
import { sanitizeChatHistoryForApi } from '../lib/openAiCompat';
import { parseRouterTarget } from '../lib/aiRouter';
import { getRouterPreset, ROUTER_PROVIDER_MAP } from '../lib/routerProviders';

export type ChatThreadsUpdater =
  | ChatThread[]
  | ((prev: ChatThread[]) => ChatThread[]);

interface MultiAIChatProps {
  providers: ProviderConfig[];
  statuses?: Record<string, ProviderStatus>;
  threads: ChatThread[];
  activeThreadId: string;
  onSelectThread: (id: string) => void;
  onUpdateThreads: (next: ChatThreadsUpdater) => void;
  onStreamingThreadChange?: (threadId: string | null) => void;
  onSyncProvider?: (providerId: ProviderId) => Promise<void> | void;
  syncingProviderId?: ProviderId | null;
  onOpenSettings: (providerId?: ProviderId) => void;
  onSendCodeToTerminal: (code: string, lang?: string) => void;
  bridge: BridgeConfig;
  prefillPrompt?: string | null;
  onClearPrefill?: () => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const SYSTEM_PRESETS = [
  { label: 'Coding Assistant', value: 'You are a concise senior software engineer. Provide working, idiomatic code with minimal fluff.' },
  { label: 'Debugger', value: 'Identify the root cause first, explain briefly, then show the smallest possible fix.' },
  { label: 'Architect', value: 'Compare tradeoffs objectively across performance, maintainability, cost, and failure modes.' },
  { label: 'Plain', value: '' },
];

export const MultiAIChat: React.FC<MultiAIChatProps> = ({
  providers,
  statuses = {},
  threads,
  activeThreadId,
  onSelectThread,
  onUpdateThreads,
  onStreamingThreadChange,
  onSyncProvider,
  syncingProviderId,
  onOpenSettings,
  onSendCodeToTerminal,
  bridge,
  prefillPrompt,
  onClearPrefill,
  onToast,
}) => {
  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) || threads[0],
    [threads, activeThreadId]
  );
  const [input, setInput] = useState(prefillPrompt || '');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [temperature, setTemperature] = useState(0.7);
  const [maxTokens, setMaxTokens] = useState(2048);
  const [isStreaming, setIsStreaming] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [showParams, setShowParams] = useState(false);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [sidePopupMode, setSidePopupMode] = useState(false);
  const [pasteDraft, setPasteDraft] = useState('');
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [waitInfo, setWaitInfo] = useState<{
    messageId: string;
    startedAt: number;
    elapsedSec: number;
    routeLabel: string;
    isRetrying: boolean;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamingThreadIdRef = useRef<string | null>(null);
  const threadsRef = useRef<ChatThread[]>(threads);
  threadsRef.current = threads;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const pasteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesInnerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef<boolean>(true);
  const prevThreadIdRef = useRef<string | null>(null);
  const prevMsgCountRef = useRef<number>(0);

  const jumpToBottomInstant = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stickToBottomRef.current = true;
    setShowJumpToLatest(false);
  }, []);

  const handleMessagesScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const decision = computeChatScrollDecision(stickToBottomRef.current, {
      type: 'user_scroll',
      metrics: {
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
        clientHeight: el.clientHeight,
      },
    });
    stickToBottomRef.current = decision.stickToBottom;
    setShowJumpToLatest(!decision.stickToBottom);
  }, []);

  // Live 1s elapsed timer while waiting for first token (TTFT)
  useEffect(() => {
    if (!waitInfo) return;
    const id = window.setInterval(() => {
      setWaitInfo((prev) =>
        prev
          ? {
              ...prev,
              elapsedSec: Math.max(0, Math.floor((Date.now() - prev.startedAt) / 1000)),
            }
          : null
      );
    }, 1000);
    return () => window.clearInterval(id);
  }, [waitInfo !== null]);

  const activeMsgCount = activeThread?.messages.length || 0;
  const lastMsg = activeMsgCount > 0 ? activeThread!.messages[activeMsgCount - 1] : undefined;
  const lastMsgKey = `${lastMsg?.id || ''}:${lastMsg?.content.length || 0}:${lastMsg?.thinking?.length || 0}:${lastMsg?.error ? 1 : 0}`;

  // Instant bottom jump on tab mount, thread switch, or initial Firestore messages load
  useLayoutEffect(() => {
    if (!activeThread) return;
    const threadChanged = prevThreadIdRef.current !== activeThread.id;
    const initialMessagesArrived = prevMsgCountRef.current === 0 && activeMsgCount > 0;
    prevThreadIdRef.current = activeThread.id;
    prevMsgCountRef.current = activeMsgCount;

    if (threadChanged || initialMessagesArrived) {
      const eventType = threadChanged ? 'thread_switch' : 'initial_messages_load';
      const decision = computeChatScrollDecision(stickToBottomRef.current, { type: eventType });
      stickToBottomRef.current = decision.stickToBottom;
      setShowJumpToLatest(false);
      jumpToBottomInstant();

      // Re-jump once images/markdown finish initial layout (only while stickToBottom stays true)
      let rafId = 0;
      const runRafJump = () => {
        if (stickToBottomRef.current && scrollContainerRef.current) {
          scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
        }
      };
      rafId = window.requestAnimationFrame(runRafJump);
      let ro: ResizeObserver | null = null;
      const inner = messagesInnerRef.current;
      if (typeof ResizeObserver !== 'undefined' && inner) {
        ro = new ResizeObserver(runRafJump);
        ro.observe(inner);
      }
      const stopTimer = window.setTimeout(() => {
        ro?.disconnect();
      }, 650);

      return () => {
        window.cancelAnimationFrame(rafId);
        window.clearTimeout(stopTimer);
        ro?.disconnect();
      };
    }
  }, [activeThread?.id, activeMsgCount, jumpToBottomInstant]);

  // Smart auto-follow during sends/streaming (only when user hasn't scrolled >120px up)
  useLayoutEffect(() => {
    const decision = computeChatScrollDecision(stickToBottomRef.current, {
      type: 'streaming_update',
    });
    if (decision.jumpToBottom && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
    }
  }, [activeMsgCount, lastMsgKey, isStreaming]);

  React.useEffect(() => {
    if (prefillPrompt) {
      setInput(prefillPrompt);
      onClearPrefill?.();
    }
  }, [prefillPrompt, onClearPrefill]);

  React.useEffect(() => {
    return () => {
      abortRef.current?.abort();
      streamingThreadIdRef.current = null;
      onStreamingThreadChange?.(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeProvider = useMemo(
    () => providers.find((p) => p.id === activeThread?.provider) || providers[0],
    [providers, activeThread?.provider]
  );

  const isFreeWeb = isFreeWebProvider(activeProvider);
  const freeWebBrand = getFreeWebBrand(activeProvider.id);
  const isConfigured = isProviderReady(activeProvider, bridge.connected);
  const authBadge = getAuthModeBadge(activeProvider);
  const composerProviderName =
    activeProvider.id === 'gemini' ? 'Gemini (Own Key)' : activeProvider.label;
  const parsedRouterThread = useMemo(
    () => (activeProvider.id === 'router' ? parseRouterTarget(activeThread?.model) : null),
    [activeProvider.id, activeThread?.model]
  );
  const composerPlaceholder = useMemo(() => {
    if (!activeThread) return 'Message…';
    if (activeProvider.id === 'router' && parsedRouterThread) {
      if (parsedRouterThread.mode === 'provider' && parsedRouterThread.filterProviderId) {
        const pName = getRouterPreset(parsedRouterThread.filterProviderId).shortName;
        return `Message ${pName} pool (this chat)…`;
      }
      if (
        parsedRouterThread.mode === 'provider-model' &&
        parsedRouterThread.filterProviderId &&
        parsedRouterThread.pinnedModelId
      ) {
        const pName = getRouterPreset(parsedRouterThread.filterProviderId).shortName;
        return `Message ${pName} · ${parsedRouterThread.pinnedModelId} (this chat)…`;
      }
      return 'Message AI Router (all free pools)…';
    }
    return `Message ${composerProviderName} (${activeThread.model})…`;
  }, [activeProvider.id, activeThread, composerProviderName, parsedRouterThread]);

  const patchThread = (id: string, fn: (t: ChatThread) => ChatThread) => {
    threadsRef.current = patchChatThreadById(threadsRef.current, id, fn);
    onUpdateThreads((prev) => patchChatThreadById(prev, id, fn));
  };

  const applyPastedReply = (rawText: string, targetMsgId?: string) => {
    if (!activeThread) return;
    const text = rawText.trim();
    if (!text) return;
    const outToks = estimateTokens(text);
    const label = getFreeWebDefaultLabel(activeProvider.id);

    patchThread(activeThread.id, (t) => {
      const targetId =
        targetMsgId ||
        (() => {
          const last = t.messages[t.messages.length - 1];
          return last && last.role === 'assistant' && !last.content.trim() ? last.id : undefined;
        })();

      if (targetId) {
        return {
          ...t,
          messages: t.messages.map((m) =>
            m.id === targetId
              ? {
                  ...m,
                  content: rawText,
                  outputTokens: outToks,
                  provider: activeProvider.id,
                  model: t.model || label,
                  authBadge: 'Free Web',
                }
              : m
          ),
          updatedAt: Date.now(),
        };
      }

      const replyMsg: ChatMessage = {
        id: `cm_a_${Date.now()}`,
        role: 'assistant',
        content: rawText,
        timestamp: Date.now(),
        provider: activeProvider.id,
        model: t.model || label,
        authBadge: 'Free Web',
        outputTokens: outToks,
      };
      return {
        ...t,
        messages: [...t.messages, replyMsg],
        updatedAt: Date.now(),
      };
    });
    setPasteDraft('');
    onToast(`Saved ${label} reply (${outToks} tok est.) to chat thread.`, 'success');
  };

  const handleWebLaunch = async (overrideText?: string) => {
    if (!freeWebBrand || !activeThread) return;
    const lastUser = [...activeThread.messages].reverse().find((m) => m.role === 'user')?.content || '';
    const promptToSend = (overrideText ?? input.trim()) || lastUser;
    if (!promptToSend.trim()) {
      onToast('Type a prompt first before launching.', 'info');
      return;
    }
    const res = await launchFreeWebPrompt({
      brand: freeWebBrand,
      prompt: promptToSend,
      tryClaudePrefill: Boolean(activeProvider.tryClaudePrefill),
      asPopup: sidePopupMode,
    });
    onToast(res.toastMessage, res.toastKind);
  };

  const handlePasteReplyFromClipboard = async (targetMsgId?: string) => {
    const clip = await readClipboardSafely();
    if (clip === null) {
      pasteInputRef.current?.focus();
      onToast('Clipboard read blocked — press Ctrl+V in the Paste Reply box.', 'info');
      return;
    }
    if (!clip.trim()) {
      pasteInputRef.current?.focus();
      onToast('Clipboard is empty — copy a reply from the browser tab first.', 'info');
      return;
    }
    applyPastedReply(clip, targetMsgId);
  };

  const handleCreateThread = () => {
    const gemHasKey = Boolean(providers.find((p) => p.id === 'gemini')?.apiKey?.trim());
    const freeReady = Boolean(bridge.connected || providers.find((p) => p.id === 'freellmapi')?.modelsSynced);
    const fallbackProv: ProviderId = gemHasKey ? 'gemini' : freeReady ? 'freellmapi' : activeThread?.provider || 'freellmapi';
    const fallbackModel = fallbackProv === 'freellmapi' ? 'auto' : activeThread?.model || 'gemini-helium';
    const newThread: ChatThread = {
      id: `chat_${Date.now()}`,
      title: 'New Chat',
      provider: activeThread?.provider || fallbackProv,
      model: activeThread?.model || fallbackModel,
      systemPrompt: SYSTEM_PRESETS[0].value,
      messages: [],
      updatedAt: Date.now(),
    };
    onUpdateThreads((prev) => [newThread, ...prev]);
    onSelectThread(newThread.id);
  };

  const handleFileAttach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    const next: ChatAttachment[] = [];
    for (const f of files) {
      if (f.size > 4 * 1024 * 1024) {
        onToast(`${f.name} exceeds 4MB limit.`, 'error');
        continue;
      }
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.readAsDataURL(f);
      });
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      next.push({ name: f.name, mimeType: f.type || 'image/png', base64, size: f.size });
    }
    setAttachments((prev) => [...prev, ...next]);
    e.target.value = '';
  };

  const sendMessage = async (textOverride?: string, baseMessages?: ChatMessage[]) => {
    if (!activeThread || isStreaming) return;
    const text = (textOverride ?? input).trim();
    if (!text && attachments.length === 0) return;

    if (!isConfigured) {
      onToast(`Configure ${activeProvider.label} in Settings first.`, 'error');
      return;
    }

    const userMsg: ChatMessage = {
      id: `cm_u_${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: Date.now(),
      attachments: attachments.length ? attachments : undefined,
    };
    const prior = baseMessages ?? activeThread.messages;
    const assistantId = `cm_a_${Date.now()}`;
    const placeholder: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      provider: activeProvider.id,
      model: activeThread.model,
      authBadge,
    };

    const targetThreadId = activeThread.id;
    const targetModel = activeThread.model;
    const targetSystemPrompt = activeThread.systemPrompt || undefined;
    const targetProvider = activeProvider;

    const nextTitle = prior.length === 0 ? text.slice(0, 48) || 'New Chat' : activeThread.title;
    const updatedList = [...prior, userMsg, placeholder];
    patchThread(targetThreadId, (t) => ({
      ...t,
      title: nextTitle,
      messages: updatedList,
      updatedAt: Date.now(),
    }));

    // Force instant scroll to the bottom on Send so both user bubble and streaming bubble are visible
    const sendScroll = computeChatScrollDecision(stickToBottomRef.current, { type: 'send' });
    stickToBottomRef.current = sendScroll.stickToBottom;
    setShowJumpToLatest(false);
    window.requestAnimationFrame(() => jumpToBottomInstant());

    setInput('');
    setAttachments([]);

    if (isFreeWeb && freeWebBrand) {
      await handleWebLaunch(text);
      return;
    }

    const started = Date.now();
    const initialRouteLabel = (() => {
      if (targetProvider.id === 'router') {
        const parsed = parseRouterTarget(targetModel);
        if (parsed.mode === 'provider-model' && parsed.filterProviderId && parsed.pinnedModelId) {
          return `${getRouterPreset(parsed.filterProviderId).shortName} / ${parsed.pinnedModelId}`;
        }
        if (parsed.mode === 'provider' && parsed.filterProviderId) {
          return `${getRouterPreset(parsed.filterProviderId).shortName} pool`;
        }
        return 'AI Router';
      }
      return `${composerProviderName} / ${targetModel}`;
    })();

    setIsStreaming(true);
    setWaitInfo({
      messageId: assistantId,
      startedAt: started,
      elapsedSec: 0,
      routeLabel: initialRouteLabel,
      isRetrying: false,
    });
    streamingThreadIdRef.current = targetThreadId;
    onStreamingThreadChange?.(targetThreadId);

    const controller = new AbortController();
    abortRef.current = controller;
    let ttftMs: number | undefined;
    let content = '';
    let thinking = '';
    let streamError: string | undefined;

    // Strip failed/error-only assistant cards and empty placeholders before sending upstream
    const normalizedHistory: NormalizedMessage[] = sanitizeChatHistoryForApi([...prior, userMsg]);

    try {
      await streamLLM(
        targetProvider,
        {
          model: targetModel,
          systemInstruction: targetSystemPrompt,
          messages: normalizedHistory,
          temperature: targetProvider.id === 'gemini' ? undefined : temperature,
          maxTokens: targetProvider.id === 'gemini' ? undefined : maxTokens,
        },
        {
          signal: controller.signal,
          onEvent: (ev) => {
            if (ev.type === 'meta') {
              const servedLabel = ev.servedByProvider && ev.servedByModel
                ? `${ROUTER_PROVIDER_MAP[ev.servedByProvider as keyof typeof ROUTER_PROVIDER_MAP]?.shortName || ev.servedByProvider} / ${ev.servedByModel}`
                : ev.model
                ? `${ev.provider} / ${ev.model}`
                : undefined;
              if (servedLabel) {
                setWaitInfo((prev) =>
                  prev && prev.messageId === assistantId ? { ...prev, routeLabel: servedLabel } : prev
                );
              }
              patchThread(targetThreadId, (t) => ({
                ...t,
                messages: t.messages.map((m) =>
                  m.id === assistantId
                    ? {
                        ...m,
                        provider: ev.provider,
                        model: ev.model,
                        authBadge: ev.authBadge || m.authBadge,
                      }
                    : m
                ),
              }));
            } else if (ev.type === 'thinking') {
              thinking += ev.delta;
            } else if (ev.type === 'text') {
              if (ttftMs === undefined) {
                ttftMs = Date.now() - started;
                setWaitInfo((prev) => (prev?.messageId === assistantId ? null : prev));
              }
              content += ev.delta;
              patchThread(targetThreadId, (t) => ({
                ...t,
                messages: t.messages.map((m) =>
                  m.id === assistantId ? { ...m, content, thinking, ttftMs } : m
                ),
              }));
            } else if (ev.type === 'error') {
              setWaitInfo((prev) => (prev?.messageId === assistantId ? null : prev));
              streamError =
                ev.hint && ev.hint !== ev.message
                  ? `${ev.message}\n${ev.hint}`
                  : ev.message;
              patchThread(targetThreadId, (t) => ({
                ...t,
                messages: t.messages.map((m) =>
                  m.id === assistantId ? { ...m, error: streamError } : m
                ),
              }));
            }
          },
        },
        {
          bridge,
          onAiRouterAttempt: (info) => {
            setWaitInfo((prev) =>
              prev && prev.messageId === assistantId
                ? {
                    ...prev,
                    routeLabel: `${info.providerLabel} / ${info.model}`,
                    isRetrying: info.attemptIndex > 0,
                  }
                : prev
            );
          },
          onAiRouterFailover: (ev) => {
            const nextLabel = ev.toLabel
              ? `${ev.toLabel}${ev.toModel ? ` / ${ev.toModel}` : ''}`
              : 'next free route';
            setWaitInfo((prev) =>
              prev && prev.messageId === assistantId
                ? { ...prev, routeLabel: nextLabel, isRetrying: true }
                : prev
            );
          },
        }
      );
      const durationMs = Date.now() - started;
      patchThread(targetThreadId, (t) => ({
        ...t,
        messages: t.messages.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content,
                thinking,
                error: streamError ?? m.error,
                durationMs,
                outputTokens: estimateTokens(content),
              }
            : m
        ),
        updatedAt: Date.now(),
      }));
    } catch (err) {
      const isAbort =
        controller.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError');
      const durationMs = Date.now() - started;
      if (!isAbort) {
        const msg = err instanceof Error ? err.message : String(err);
        streamError = msg || 'Streaming request failed.';
        patchThread(targetThreadId, (t) => ({
          ...t,
          messages: t.messages.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content,
                  thinking,
                  error: streamError,
                  durationMs,
                  outputTokens: estimateTokens(content),
                }
              : m
          ),
          updatedAt: Date.now(),
        }));
      } else {
        patchThread(targetThreadId, (t) => ({
          ...t,
          messages: t.messages.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content: content || '(Stopped)',
                  thinking,
                  durationMs,
                  outputTokens: estimateTokens(content),
                }
              : m
          ),
          updatedAt: Date.now(),
        }));
      }
    } finally {
      setIsStreaming(false);
      setWaitInfo(null);
      abortRef.current = null;
      streamingThreadIdRef.current = null;
      onStreamingThreadChange?.(null);
    }
  };

  if (!activeThread) return null;

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-tc-canvas">
      {/* Collapsible Thread Sidebar */}
      {sidebarOpen && (
        <aside className="hidden md:flex w-60 shrink-0 flex-col border-r border-tc-border bg-tc-panel">
          <div className="flex items-center gap-1.5 border-b border-tc-border-subtle p-2.5">
            <button
              type="button"
              onClick={handleCreateThread}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-tc-border bg-tc-surface py-1.5 text-xs font-medium text-tc-text transition-colors hover:border-tc-accent/50"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New Chat</span>
            </button>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              aria-label="Hide chat history"
              title="Hide chat history"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-tc-subtle transition-colors hover:bg-tc-hover hover:text-tc-text"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          </div>
        <div className="flex-1 overflow-auto p-2 space-y-1">
          {threads.map((t) => (
            <div
              key={t.id}
              className={`group flex items-center gap-1 rounded-md px-2.5 py-2 text-xs transition-colors ${
                t.id === activeThread.id
                  ? 'bg-tc-elevated text-tc-text'
                  : 'text-tc-muted hover:bg-tc-surface hover:text-tc-text-2'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelectThread(t.id)}
                className="min-w-0 flex-1 text-left"
              >
                <div className="truncate font-medium">{t.title}</div>
                <div className="mt-0.5 truncate font-mono text-[10px] text-tc-subtle">
                  {t.provider}:{t.model}
                </div>
              </button>
              {threads.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    onUpdateThreads((prev) => {
                      const remaining = prev.filter((x) => x.id !== t.id);
                      if (activeThread.id === t.id && remaining[0]) {
                        onSelectThread(remaining[0].id);
                      }
                      return remaining.length > 0 ? remaining : prev;
                    });
                  }}
                  className="opacity-0 group-hover:opacity-100 text-tc-subtle hover:text-red-400"
                  aria-label={`Delete chat ${t.title}`}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      </aside>
      )}

      {/* Main Chat Area */}
      <div className="flex flex-1 min-w-0 min-h-0 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-tc-border bg-tc-panel px-4 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                aria-label="Show chat history"
                title="Show chat history"
                className="hidden md:flex h-7 w-7 items-center justify-center rounded-lg border border-tc-border bg-tc-surface text-tc-muted transition-colors hover:text-tc-text"
              >
                <PanelLeftOpen className="h-3.5 w-3.5" />
              </button>
            )}
            <ModelSwitcher
              providers={providers}
              statuses={statuses}
              bridge={bridge}
              activeProviderId={activeThread.provider}
              activeModel={activeThread.model}
              onSelect={(pid, m) => patchThread(activeThread.id, (t) => ({ ...t, provider: pid, model: m }))}
              onSyncProvider={onSyncProvider}
              syncingProviderId={syncingProviderId}
              onOpenSettings={onOpenSettings}
              placement="bottom-start"
              ariaLabel="Switch chat model"
            />
            <span
              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] whitespace-nowrap ${
                isFreeWeb
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                  : 'border-tc-border bg-tc-surface text-tc-text-2'
              }`}
            >
              {authBadge}
            </span>
            {!isConfigured && (
              <button
                type="button"
                onClick={() => onOpenSettings(activeProvider.id)}
                className="rounded bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950"
              >
                Configure
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setShowParams((v) => !v)}
            className="rounded border border-tc-border px-2.5 py-1 text-[11px] text-tc-text-2 hover:bg-tc-elevated"
          >
            {showParams ? 'Hide Controls' : 'System & Params'}
          </button>
        </div>

        {showParams && (
          <div className="grid gap-3 border-b border-tc-border bg-tc-surface px-4 py-3 md:grid-cols-[1fr_200px_160px]">
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px] text-tc-muted">
                <span>System Prompt</span>
                <div className="flex gap-1.5">
                  {SYSTEM_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => patchThread(activeThread.id, (t) => ({ ...t, systemPrompt: p.value }))}
                      className="text-[10px] text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                rows={2}
                value={activeThread.systemPrompt}
                onChange={(e) => patchThread(activeThread.id, (t) => ({ ...t, systemPrompt: e.target.value }))}
                className="w-full rounded border border-tc-border bg-tc-canvas p-2 font-mono text-[11px] text-tc-text-2 outline-none"
              />
            </div>
            <label className="text-[11px] text-tc-muted">
              <span>Temperature: {temperature.toFixed(1)}</span>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.1}
                value={temperature}
                onChange={(e) => setTemperature(Number(e.target.value))}
                className="mt-2 w-full accent-emerald-500"
              />
            </label>
            <label className="text-[11px] text-tc-muted">
              <span>Max Tokens</span>
              <input
                type="number"
                min={256}
                max={16384}
                step={256}
                value={maxTokens}
                onChange={(e) => setMaxTokens(Number(e.target.value))}
                className="mt-1.5 w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-xs text-tc-text outline-none"
              />
            </label>
          </div>
        )}

        {/* Messages */}
        <div className="relative flex-1 min-h-0 flex flex-col">
          <div
            ref={scrollContainerRef}
            onScroll={handleMessagesScroll}
            className="flex-1 overflow-y-auto px-4 py-5 space-y-4 [overflow-anchor:none]"
          >
            {activeThread.messages.length === 0 ? (
              <div className="mx-auto max-w-xl py-12 text-center space-y-5">
                <div>
                  <h2 className="text-base font-semibold text-tc-text">Multi-AI Chat</h2>
                  <p className="mt-1.5 text-xs text-tc-muted">
                    Fast streaming chat with your own Gemini Free Tier key, FreeLLMAPI, Ollama, or paid Claude / OpenAI. Any code block can be sent straight to the Claude Code Terminal.
                  </p>
                </div>
                {!isConfigured && activeProvider.id === 'gemini' && (
                  <GeminiByokBanner
                    onOpenSettings={onOpenSettings}
                    freeLlmReady={Boolean(
                      bridge.connected || providers.find((p) => p.id === 'freellmapi')?.modelsSynced
                    )}
                    onSwitchToFreeLlm={() => {
                      patchThread(activeThread.id, (t) => ({
                        ...t,
                        provider: 'freellmapi',
                        model: 'auto',
                      }));
                      onToast('Switched chat to freellmapi:auto', 'info');
                    }}
                  />
                )}
              </div>
            ) : (
              <div ref={messagesInnerRef} className="mx-auto max-w-3xl space-y-6">
                {activeThread.messages.map((m, idx) => (
                <div
                  key={m.id}
                  className={
                    m.role === 'user'
                      ? 'ml-auto max-w-[88%] rounded-2xl rounded-br-sm border border-tc-border bg-tc-surface px-4 py-3 tc-shadow-sm'
                      : 'border-b border-tc-border-subtle pb-5'
                  }
                >
                  <div className="mb-2 flex items-center justify-between text-[11px] text-tc-subtle">
                    <div className="flex items-center gap-2">
                      <span className={`font-mono font-medium ${m.role === 'assistant' ? 'text-tc-accent-text' : 'text-tc-text-2'}`}>
                        {m.role === 'user' ? 'You' : `${m.provider || activeThread.provider}:${m.model || activeThread.model}`}
                      </span>
                      {m.role === 'assistant' && m.authBadge && (
                        <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9px] text-tc-muted">
                          {m.authBadge}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 font-mono text-[10px]">
                      {m.ttftMs !== undefined && <span className="tabular-nums">TTFT {m.ttftMs}ms</span>}
                      {m.durationMs !== undefined && <span className="tabular-nums">{(m.durationMs / 1000).toFixed(1)}s</span>}
                      {m.role === 'user' && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingMsgId(m.id);
                            setEditingText(m.content);
                          }}
                          className="text-tc-subtle hover:text-tc-text-2"
                        >
                          Edit & Fork
                        </button>
                      )}
                      {m.role === 'assistant' && idx === activeThread.messages.length - 1 && !isStreaming && (
                        <button
                          type="button"
                          onClick={() => {
                            const prevUser = activeThread.messages[idx - 1];
                            if (prevUser?.role === 'user') {
                              sendMessage(prevUser.content, activeThread.messages.slice(0, idx - 1));
                            }
                          }}
                          className="flex items-center gap-1 text-tc-muted hover:text-emerald-400"
                        >
                          <RefreshCw className="h-3 w-3" />
                          <span>Regenerate</span>
                        </button>
                      )}
                      {m.role === 'assistant' && (
                        <button
                          type="button"
                          onClick={() => {
                            const forked: ChatThread = {
                              ...activeThread,
                              id: `chat_fork_${Date.now()}`,
                              title: `${activeThread.title} (fork)`,
                              messages: activeThread.messages.slice(0, idx + 1),
                              updatedAt: Date.now(),
                            };
                            onUpdateThreads((prev) => [forked, ...prev]);
                            onSelectThread(forked.id);
                            onToast('Forked chat thread.', 'success');
                          }}
                          className="flex items-center gap-1 text-tc-muted hover:text-tc-text-2"
                        >
                          <GitFork className="h-3 w-3" />
                          <span>Fork</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {editingMsgId === m.id ? (
                    <div className="space-y-2">
                      <textarea
                        rows={3}
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value)}
                        className="w-full rounded border border-tc-border bg-tc-canvas p-2 font-mono text-xs text-tc-text"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingMsgId(null);
                            sendMessage(editingText, activeThread.messages.slice(0, idx));
                          }}
                          className="rounded bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950"
                        >
                          Save & Re-run
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingMsgId(null)}
                          className="rounded border border-tc-border px-2.5 py-1 text-[11px] text-tc-text-2"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : m.error ? (
                    (() => {
                      const raw = String(m.error);
                      const isGetClient = /getClient/i.test(raw);
                      const isQuota = /429|quota|rate limit|overloaded|exhausted/i.test(raw);
                      const isAuth = /401|403|api key|unauthorized|byok|invalid.*key/i.test(raw);
                      const isTimeout = /timeout|timed out|deadline|abort/i.test(raw);
                      const title = isGetClient
                        ? 'Provider SDK client binding error'
                        : isQuota
                        ? 'Provider rate limit or temporary overload'
                        : isAuth
                        ? 'Authentication or API key required'
                        : isTimeout
                        ? 'Upstream request timed out'
                        : 'Request failed';
                      const hint = isGetClient
                        ? 'This is commonly a persisted response from an older server build prior to the bound Gemini interactions guard. Retry to verify against the current runtime.'
                        : isQuota
                        ? 'Wait for the cooldown window or switch this turn to an alternate provider.'
                        : isAuth
                        ? 'Verify your provider credentials in Settings or switch to a configured model.'
                        : isTimeout
                        ? 'The upstream model did not finish within the request window. Retry or choose a faster model.'
                        : 'Inspect the preserved technical details below, then retry or switch providers.';
                      return (
                        <div className="tc-diagnostic-surface space-y-3 rounded-xl p-3.5">
                          <div>
                            <div className="text-[12.5px] font-semibold text-red-700 dark:text-red-300">
                              {title}
                            </div>
                            <p className="mt-1 text-[12px] leading-relaxed text-tc-text-2">
                              {hint}
                            </p>
                          </div>
                          <details className="rounded-lg border border-tc-border-subtle bg-tc-inset/80 px-3 py-2">
                            <summary className="cursor-pointer font-mono text-[10.5px] text-tc-muted hover:text-tc-text">
                              Technical details
                            </summary>
                            <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-red-800 dark:text-red-200/95">
                              {raw}
                            </pre>
                          </details>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                const prevUser = activeThread.messages[idx - 1];
                                if (prevUser?.role === 'user') {
                                  sendMessage(prevUser.content, activeThread.messages.slice(0, idx - 1));
                                }
                              }}
                              className="rounded-lg border border-red-400/40 bg-red-500/15 px-2.5 py-1 text-[11px] font-medium text-red-800 dark:text-red-100 hover:bg-red-500/25 transition-colors"
                            >
                              Retry
                            </button>
                            {(m.provider || activeThread.provider) === 'router' &&
                              parsedRouterThread &&
                              parsedRouterThread.mode !== 'auto' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    patchThread(activeThread.id, (t) => ({
                                      ...t,
                                      provider: 'router',
                                      model: 'auto',
                                    }));
                                    onToast('Switched chat to router:auto', 'info');
                                  }}
                                  className="rounded-lg border border-amber-400/40 bg-amber-500/12 px-2.5 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/20 transition-colors"
                                >
                                  Use router:auto
                                </button>
                              )}
                            {(m.provider || activeThread.provider) !== 'freellmapi' && (
                              <button
                                type="button"
                                onClick={() => {
                                  patchThread(activeThread.id, (t) => ({
                                    ...t,
                                    provider: 'freellmapi',
                                    model: 'auto',
                                  }));
                                  onToast('Switched chat to freellmapi:auto', 'info');
                                }}
                                className="rounded-lg border border-tc-border-strong bg-tc-surface px-2.5 py-1 text-[11px] font-medium text-tc-text-2 hover:border-tc-accent/50 hover:text-tc-accent-text transition-colors"
                              >
                                Switch to FreeLLMAPI
                              </button>
                            )}
                            {Boolean(providers.find((p) => p.id === 'gemini')?.apiKey?.trim()) &&
                              (m.provider || activeThread.provider) !== 'gemini' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    patchThread(activeThread.id, (t) => ({
                                      ...t,
                                      provider: 'gemini',
                                      model: 'gemini-helium',
                                    }));
                                    onToast('Switched chat to gemini:gemini-helium', 'info');
                                  }}
                                  className="rounded-lg border border-tc-border-strong bg-tc-surface px-2.5 py-1 text-[11px] font-medium text-tc-text-2 hover:border-tc-accent/50 hover:text-tc-accent-text transition-colors"
                                >
                                  Switch to Own Gemini
                                </button>
                              )}
                          </div>
                        </div>
                      );
                    })()
                  ) : m.role === 'assistant' && !m.content.trim() && m.authBadge === 'Free Web' ? (
                    <div className="space-y-2 rounded border border-dashed border-amber-500/35 bg-amber-500/[0.04] p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-800 dark:text-amber-200/90">
                        <span>Waiting for pasted reply from {getFreeWebDefaultLabel(m.provider || activeProvider.id)}…</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleWebLaunch(activeThread.messages[idx - 1]?.content)}
                            className="flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10.5px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
                          >
                            <ExternalLink className="h-3 w-3" />
                            <span>Copy &amp; Open {getFreeWebBrand(m.provider || activeProvider.id) || 'Web'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePasteReplyFromClipboard(m.id)}
                            className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[10.5px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25"
                          >
                            <ClipboardPaste className="h-3 w-3" />
                            <span>Paste from Clipboard</span>
                          </button>
                        </div>
                      </div>
                      <textarea
                        rows={3}
                        value={pasteDraft}
                        onChange={(e) => setPasteDraft(e.target.value)}
                        onPaste={(e) => {
                          const pasted = e.clipboardData.getData('text');
                          if (pasted.trim()) {
                            e.preventDefault();
                            applyPastedReply(pasted, m.id);
                          }
                        }}
                        placeholder="Or click here and press Ctrl+V to paste directly…"
                        className="w-full rounded border border-tc-border bg-tc-canvas p-2 text-xs text-tc-text placeholder:text-tc-subtle outline-none focus:border-emerald-500"
                      />
                    </div>
                  ) : m.role === 'assistant' && !m.content && isStreaming && waitInfo?.messageId === m.id ? (
                    <div className="flex items-center gap-2.5 py-1 text-xs text-tc-muted">
                      <span className="inline-block h-2 w-2 rounded-full bg-tc-accent animate-pulse" />
                      <span className="font-mono text-[11px] tabular-nums">
                        {waitInfo.isRetrying
                          ? `Retrying via ${waitInfo.routeLabel}… ${waitInfo.elapsedSec}s`
                          : `Waiting for ${waitInfo.routeLabel}… ${waitInfo.elapsedSec}s`}
                      </span>
                    </div>
                  ) : (
                    <MarkdownRenderer content={m.content || (isStreaming ? '…' : '')} onSendCodeToTerminal={onSendCodeToTerminal} />
                  )}

                  {m.attachments && m.attachments.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {m.attachments.map((att, i) => (
                        <span key={i} className="rounded bg-tc-elevated px-2 py-0.5 font-mono text-[10px] text-tc-text-2">
                          {att.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              </div>
            )}
          </div>
          {showJumpToLatest && activeThread.messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const decision = computeChatScrollDecision(stickToBottomRef.current, {
                  type: 'jump_to_latest',
                });
                stickToBottomRef.current = decision.stickToBottom;
                jumpToBottomInstant();
              }}
              aria-label="Jump to latest messages"
              className="absolute bottom-3 right-5 z-10 flex items-center gap-1.5 rounded-full border border-tc-border-strong bg-tc-surface/95 px-3.5 py-1.5 text-[11px] font-medium text-tc-text tc-shadow-md backdrop-blur transition-all hover:border-tc-accent/60 hover:bg-tc-elevated"
            >
              {isStreaming && (
                <span className="inline-block h-1.5 w-1.5 rounded-full bg-tc-accent animate-pulse" />
              )}
              <span>Jump to latest</span>
              <ArrowDown className="h-3.5 w-3.5 text-tc-accent-text" />
            </button>
          )}
        </div>

        {/* Composer */}
        <div className="border-t border-tc-border bg-tc-panel p-3">
          {!isConfigured && activeProvider.id === 'gemini' && activeThread.messages.length > 0 && (
            <div className="mx-auto mb-2 max-w-3xl">
              <GeminiByokBanner
                compact
                onOpenSettings={onOpenSettings}
                freeLlmReady={Boolean(
                  bridge.connected || providers.find((p) => p.id === 'freellmapi')?.modelsSynced
                )}
                onSwitchToFreeLlm={() => {
                  patchThread(activeThread.id, (t) => ({
                    ...t,
                    provider: 'freellmapi',
                    model: 'auto',
                  }));
                  onToast('Switched chat to freellmapi:auto', 'info');
                }}
              />
            </div>
          )}
          {isFreeWeb && freeWebBrand && (
            <div className="mx-auto mb-2 max-w-3xl rounded-md border border-amber-500/30 bg-amber-500/[0.06] p-2.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-amber-800 dark:text-amber-200">
                  <strong>{freeWebBrand} Free Web Mode</strong> — zero API keys. Launch your prompt, then paste the reply back here to format &amp; save it.
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1 text-[10.5px] text-tc-text-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sidePopupMode}
                      onChange={(e) => setSidePopupMode(e.target.checked)}
                      className="accent-emerald-500"
                    />
                    <span>Side popup</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => handleWebLaunch()}
                    className="flex items-center gap-1 rounded bg-emerald-500 px-2.5 py-1 text-[10.5px] font-semibold text-zinc-950 hover:bg-emerald-400"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span>Copy &amp; Open {freeWebBrand}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePasteReplyFromClipboard()}
                    className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[10.5px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/25"
                  >
                    <ClipboardPaste className="h-3 w-3" />
                    <span>Paste Reply</span>
                  </button>
                </div>
              </div>
              <textarea
                ref={pasteInputRef}
                rows={1}
                value={pasteDraft}
                onChange={(e) => setPasteDraft(e.target.value)}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text');
                  if (pasted.trim()) {
                    e.preventDefault();
                    applyPastedReply(pasted);
                  }
                }}
                placeholder={`Paste ${freeWebBrand} reply here (Ctrl+V auto-formats & saves)…`}
                aria-label={`Paste ${freeWebBrand} reply`}
                className="w-full resize-none rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11px] text-tc-text placeholder:text-tc-subtle outline-none focus:border-sky-500"
              />
            </div>
          )}
          {attachments.length > 0 && (
            <div className="mx-auto mb-2 flex max-w-3xl flex-wrap gap-1.5">
              {attachments.map((a, i) => (
                <span key={i} className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-0.5 font-mono text-[10px] text-tc-text-2">
                  {a.name}
                  <button
                    type="button"
                    onClick={() => setAttachments((p) => p.filter((_, idx) => idx !== i))}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="mx-auto flex max-w-3xl items-end gap-2.5 rounded-2xl border border-tc-border bg-tc-surface px-3.5 py-2.5 tc-shadow-sm transition-colors focus-within:border-tc-accent/65">
            <input ref={fileRef} type="file" accept="image/*" multiple onChange={handleFileAttach} className="hidden" />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="mb-0.5 rounded-lg p-1.5 text-tc-muted transition-colors hover:bg-tc-hover hover:text-tc-accent-text"
              aria-label="Attach image"
            >
              <Paperclip className="h-4 w-4" />
            </button>
            <textarea
              rows={Math.min(5, Math.max(1, input.split('\n').length))}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendMessage();
                }
              }}
              placeholder={composerPlaceholder}
              aria-label="Chat message input"
              className="flex-1 resize-none bg-transparent py-1 text-[13px] leading-relaxed text-tc-text placeholder:text-tc-subtle outline-none"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="flex items-center gap-1.5 rounded-xl bg-red-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-red-500"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => sendMessage()}
                disabled={!input.trim() && attachments.length === 0}
                className="tc-accent-gradient flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white transition-all hover:brightness-110 active:scale-[0.98] disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
                <span>Send</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
